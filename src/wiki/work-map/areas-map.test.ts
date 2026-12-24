/**
 * The `areas` kind (plan `muninn-fag-wiki-areas`, P3): the config, the rules
 * ported from the prototype, the run through `POST /api/wiki/work-map/refresh`,
 * `GET /api/wiki/areas`, and one test pinning that an areas map is no work map
 * to any work surface while a themes map keeps its handling. Synthetic
 * fixtures only: invented wikis, efforts, issues and people.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Config } from "../../config.ts";
import { registerWikiAreasRoute, registerWikiWorkMapRoutes } from "../../dashboard/routes/wiki-work-map.ts";
import { fixtureThemeMap } from "../../test/theme-map-fixture.ts";
import { SleepyMac } from "../../test/sleepy-mac.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { watchAwake } from "../../utils/slept.ts";
import type { CrossWikiTarget } from "../cross-wiki.ts";
import { clearCrossWikiAliasMemo } from "../cross-wiki-targets.ts";
import { triageScope } from "../decision-triage/scope.ts";
import { buildAreasMap, fagPathsIn, inAreasWindow, sourcesJiraKeys, type AreasInputs } from "./areas-build.ts";
import { areasConfigFromReaderText, jiraBrowseUrlFromReaderText, parseAreasConfig } from "./areas-config.ts";
import { parseAreasMap, type AreasMap } from "./areas-schema.ts";
import { dryRunDeps } from "./dry-run.ts";
import { workMapKindFromReaderText, workSurfaceRunAt } from "./kind.ts";
import { __resetWorkMapListingCacheForTest, workMapListingField } from "./listing.ts";
import { startWorkMapLoop, stopWorkMapLoop, workMapDue } from "./loop.ts";
import { previousMapOf, readMapFile } from "./map-file.ts";
import { __resetWorkMapRunsForTest, startWorkMapRun, type WorkMapRunDeps } from "./run.ts";
import type { WorkMap } from "./schema.ts";
import type { WorkMapAttempt, WorkMapState } from "./state.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-30T12:00:00Z");

afterEach(() => {
  __resetWorkMapRunsForTest();
  __resetWorkMapListingCacheForTest();
  clearCrossWikiAliasMemo();
});

// ── fixtures ────────────────────────────────────────────────────────────────

const AREAS_BLOCK = {
  workWiki: "code",
  folders: ["topics", "people"],
  areas: [
    { id: "alpha", name: "Alpha things", tags: ["alpha"], words: ["apple", "avocado"] },
    { id: "beta", name: "Beta things", tags: ["beta"], words: ["banana"] },
    { id: "gamma", name: "Gamma things", tags: ["gamma"], words: ["grape"] },
  ],
  fallback: "gamma",
  wholeWiki: ["upkeep", "no-such-effort"],
  catchAllEpics: ["BAU", "backlog"],
  jira: { projectKey: "PROJ", epicTypes: ["Epic"], doneStatuses: ["Done"] },
  logJoin: { stopWords: ["generically"], minTokenLength: 8, prefixTrim: 3, tokenScore: 3, titleKeyScore: 3, bodyKeysScore: 1, bodyKeysMin: 2, minScore: 2 },
};

function config(over: Record<string, unknown> = {}) {
  const parsed = parseAreasConfig({ ...AREAS_BLOCK, ...over });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.config;
}

const page = (fm: string, body = "") => `---\n${fm}\n---\n\n${body}\n`;

const FAG_PAGES: Record<string, string> = {
  // area: beats the tags.
  "topics/Apple pie.md": page('title: "Apple pie"\ntags: [beta]\narea: alpha\nsources:\n  jira:\n    - {key: "PROJ-101", summary: "Bake it"}\n    - {key: "PROJ-150", summary: "Old open one"}'),
  // An unknown area: falls to the rules; tags in configured order (alpha before beta).
  "topics/Mixed.md": page('title: "Mixed"\ntags: [beta, alpha]\narea: nowhere\nsources:\n  jira:\n    - {key: "PROJ-102", summary: "x, see PROJ-103 too"}'),
  // Title words, no tags.
  "topics/Banana split.md": page('title: "Banana split"\ntags: [misc]\nsources:\n  jira:\n    - {key: "PROJ-102", summary: "x"}\n    - {key: "PROJ-160", summary: "closed"}'),
  // The fallback.
  "people/Somebody.md": page('title: "Somebody"\ntags: [person]\nsources:\n  jira:\n    - {key: "PROJ-120", summary: "x"}'),
  // Not in a configured folder: never an area page.
  "elsewhere/Avocado.md": page('title: "Avocado"'),
};

const issueFile = (key: string, fields: Record<string, string>) =>
  page(
    [
      `issue_key: ${key}`,
      `summary: "${fields.summary ?? key}"`,
      `status: ${fields.status ?? "In progress"}`,
      `issue_type: ${fields.type ?? "Story"}`,
      `assignee: ${fields.assignee ?? "Unassigned"}`,
      `reporter: ${fields.reporter ?? "Rita Reporter"}`,
      ...(fields.epic ? [`epic_link: "${fields.epic}"`, `epic_summary: "${fields.epicSummary ?? ""}"`] : []),
      `updated: "${fields.updated ?? "2026-11-20T10:00:00.000+0200"}"`,
    ].join("\n"),
  );

const JIRA: Record<string, string> = {
  // An epic and its issue; the epic is cited by an alpha page through PROJ-101's page.
  "PROJ-100.md": issueFile("PROJ-100", { summary: "Fruit epic", type: "Epic", status: "Open", updated: "2026-11-01T09:00:00.000+0100" }),
  "PROJ-101.md": issueFile("PROJ-101", { summary: "Bake the pie", epic: "PROJ-100", epicSummary: "Fruit epic", assignee: "Ann Assignee", updated: "2026-11-28T23:30:00.000+0200" }),
  // Cited by one beta page (Banana split) and one alpha page (Mixed): a tie, to alpha (configured order).
  "PROJ-102.md": issueFile("PROJ-102", { summary: "Shared one", epic: "PROJ-900", epicSummary: "Team BAU 2026", assignee: "Bob Builder" }),
  // In a catch-all epic, no page cites it: placed by its summary words.
  "PROJ-104.md": issueFile("PROJ-104", { summary: "Peel the banana", epic: "PROJ-900", epicSummary: "Team BAU 2026" }),
  // No epic, no page, no words: no area.
  "PROJ-105.md": issueFile("PROJ-105", { summary: "Something else" }),
  // Outside the 60-day window but open: only in pageJira.
  "PROJ-150.md": issueFile("PROJ-150", { summary: "Old open one", updated: "2026-06-01T08:00:00.000+0200" }),
  // Done: never in pageJira.
  "PROJ-160.md": issueFile("PROJ-160", { summary: "closed", status: "Done" }),
  // The fallback page's issue.
  "PROJ-120.md": issueFile("PROJ-120", { summary: "Who is who", assignee: "Cy Coder", reporter: "Unassigned" }),
  "PROJ-900.md": issueFile("PROJ-900", { summary: "Team BAU 2026", type: "Epic", updated: "2026-01-01T08:00:00.000+0100" }),
};

function workMap(over: Partial<WorkMap> = {}): WorkMap {
  const effort = (id: string, name: string, pages: string[], aliases: string[] = []) => ({
    id,
    name,
    aliases,
    oneLine: `${name} in one line.`,
    state: "active" as const,
    pages: pages.map((p) => ({ id: p, role: "plan" as const })),
    why: "",
    confidence: 1,
    next: "",
    related: [],
    daily: [],
  });
  return {
    version: 1,
    wiki: "code",
    runAtMs: NOW - DAY,
    model: "m",
    coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 14, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
    summary: "",
    needsYou: [],
    themes: [],
    efforts: [
      effort("pie-work", "Croissant laminating", ["plans/pie.mdx"]),
      // Ties pie-work in the log join (both score 3 on «croissant»): pie-work comes first.
      effort("pastry-twin", "Croissant twin", ["plans/twin.mdx"]),
      effort("upkeep", "Housekeeping sweep", []),
    ],
    retired: [{ id: "old-thing", name: "Bananarama retired", lastActive: 0 }],
    loose: [],
    ...over,
  };
}

const WORK_PAGES: Record<string, string> = {
  "plans/pie.mdx": page('title: "Pie plan PROJ-101"\nsister: fagwiki/topics/Apple pie.md'),
  // A path with a space, in a markdown link, into the fag wiki; and one into a
  // folder that is no area folder (no link).
  "plans/twin.mdx": page('title: "Twin"', "See [it](../fagwiki/people/Somebody.md) and `fagwiki/elsewhere/Avocado.md`."),
};

const LOG = [
  "# Log",
  "",
  "## [2026-11-25] update | Croissant notes",
  "Touched [[Apple pie]] and [[Banana split]].",
  "",
  "## [2026-11-24] update | Housekeeping sweep of many pages",
  "Touched [[Somebody]].",
  "",
  "## [2026-11-23] ingest | Grape harvest",
  "Touched [[Somebody]].",
  "",
  // Outside the 45-day window.
  "## [2026-09-01] update | Croissant laminating long ago",
  "Touched [[Apple pie]].",
].join("\n");

const fagTarget = (pages: readonly string[]): CrossWikiTarget => ({
  wiki: "fag",
  spellings: ["fagwiki"],
  page: (rel) => (pages.includes(rel) ? { relPath: rel, title: rel } : undefined),
});

function inputs(over: Partial<AreasInputs> = {}): AreasInputs {
  const cfg = config();
  const pages = Object.entries(FAG_PAGES)
    .filter(([rel]) => cfg.folders.includes(rel.split("/")[0]!))
    .map(([relPath, text]) => ({ relPath, text }));
  return {
    config: cfg,
    nowMs: NOW,
    pages,
    logText: LOG,
    workMap: workMap(),
    workPages: new Map(Object.entries(WORK_PAGES)),
    jira: Object.values(JIRA),
    targets: [fagTarget(pages.map((p) => p.relPath))],
    ...over,
  };
}

const area = (map: AreasMap, id: string) => map.areas.find((a) => a.id === id)!;

// ── config ──────────────────────────────────────────────────────────────────

describe("the areas config", () => {
  test("a .wiki-reader.json with a leading BOM parses, for the kind and the areas block alike; no source here spells the BOM as a raw character", () => {
    const text = `\uFEFF${JSON.stringify({ workMap: { kind: "areas" }, areas: AREAS_BLOCK })}`;
    expect(workMapKindFromReaderText(text)).toEqual({ ok: true, kind: "areas" });
    const parsed = areasConfigFromReaderText(text);
    expect(parsed.ok && parsed.config.areas.map((a) => a.id)).toEqual(["alpha", "beta", "gamma"]);
    const raw = readdirSync(import.meta.dir).filter((n) => n.endsWith(".ts") && readFileSync(path.join(import.meta.dir, n), "utf8").includes("\uFEFF"));
    expect(raw).toEqual([]);
  });

  test("parses the block, folds tags, compiles the catch-all patterns", () => {
    const c = config();
    expect(c.areas.map((a) => a.id)).toEqual(["alpha", "beta", "gamma"]);
    expect(c.catchAllEpics!.test("team bau")).toBe(true);
    expect(c.jira.keyRe.source).toBe("(?<![\\p{L}\\p{N}_-])PROJ-\\d{2,5}(?![\\p{L}\\p{N}_]|-\\d)");
  });

  test("refuses, naming the problem: no block, a missing field, a fallback no area has, a duplicate id, a bad pattern", () => {
    expect(areasConfigFromReaderText(null)).toMatchObject({ ok: false });
    expect(areasConfigFromReaderText(JSON.stringify({ workMap: { kind: "areas" } }))).toEqual({ ok: false, reason: ".wiki-reader.json has no areas block" });
    const { logJoin: _l, ...noJoin } = AREAS_BLOCK;
    expect(parseAreasConfig(noJoin)).toMatchObject({ ok: false, reason: expect.stringContaining("areas.logJoin") });
    expect(parseAreasConfig({ ...AREAS_BLOCK, fallback: "zeta" })).toMatchObject({ ok: false, reason: expect.stringContaining("fallback zeta") });
    expect(parseAreasConfig({ ...AREAS_BLOCK, areas: [...AREAS_BLOCK.areas, AREAS_BLOCK.areas[0]] })).toMatchObject({ ok: false, reason: expect.stringContaining("alpha is listed twice") });
    expect(parseAreasConfig({ ...AREAS_BLOCK, catchAllEpics: ["("] })).toMatchObject({ ok: false, reason: expect.stringContaining("catchAllEpics") });
  });

  test("jira.browseUrl (P4b): a path gets one trailing slash, a query or fragment form is kept as written; absent is null; the GET's reader takes it from the text", () => {
    const jira = (browseUrl?: unknown) => parseAreasConfig({ ...AREAS_BLOCK, jira: { ...AREAS_BLOCK.jira, ...(browseUrl === undefined ? {} : { browseUrl }) } });
    const url = (browseUrl: string) => {
      const r = jira(browseUrl);
      if (!r.ok) throw new Error(r.reason);
      return r.config.jira.browseUrl;
    };
    expect(config().jira.browseUrl).toBeNull();
    expect(url("https://jira.example.test/browse")).toBe("https://jira.example.test/browse/");
    expect(url("https://jira.example.test/browse/")).toBe("https://jira.example.test/browse/");
    expect(url("https://jira.example.test/browse//")).toBe("https://jira.example.test/browse/");
    // A key appends to a query or fragment form as written, never after a slash.
    expect(url("https://jira.example.test/secure/Browse?key=")).toBe("https://jira.example.test/secure/Browse?key=");
    expect(url("https://jira.example.test/issues?")).toBe("https://jira.example.test/issues?");
    expect(url("https://jira.example.test/app#")).toBe("https://jira.example.test/app#");
    const text = (browseUrl?: string) => JSON.stringify({ workMap: { kind: "areas" }, areas: { ...AREAS_BLOCK, jira: { ...AREAS_BLOCK.jira, ...(browseUrl ? { browseUrl } : {}) } } });
    expect(jiraBrowseUrlFromReaderText(text("http://jira.example.test/browse/"))).toBe("http://jira.example.test/browse/");
    expect(jiraBrowseUrlFromReaderText(text("https://jira.example.test/secure/Browse?key="))).toBe("https://jira.example.test/secure/Browse?key=");
    expect(jiraBrowseUrlFromReaderText(text())).toBeNull();
    expect(jiraBrowseUrlFromReaderText(null)).toBeNull();
    expect(jiraBrowseUrlFromReaderText("{ not json")).toBeNull();
  });

  test("jira.browseUrl (P4b): a value that is no http(s) URL is dropped with a warning; the rest of the block still parses", () => {
    const jira = (browseUrl: unknown) => parseAreasConfig({ ...AREAS_BLOCK, jira: { ...AREAS_BLOCK.jira, browseUrl } });
    for (const bad of ["javascript:alert(1)", "ftp://jira.example.test/browse", "not a url", "jira.example.test/browse", 42]) {
      const r = jira(bad);
      if (!r.ok) throw new Error(`${String(bad)} refused the block: ${r.reason}`);
      expect(r.config.jira.browseUrl).toBeNull();
      expect(r.config.jira.projectKey).toBe("PROJ");
      expect(r.config.warnings).toEqual([expect.stringContaining("areas.jira.browseUrl")]);
    }
    expect(config().warnings).toEqual([]);
    const text = JSON.stringify({ workMap: { kind: "areas" }, areas: { ...AREAS_BLOCK, jira: { ...AREAS_BLOCK.jira, browseUrl: "jira.example.test/browse" } } });
    expect(jiraBrowseUrlFromReaderText(text)).toBeNull();
    // Whitespace-only trims to "", which is no http(s) URL: dropped with the same warning.
    const blank = jira("   ");
    if (!blank.ok) throw new Error(blank.reason);
    expect(blank.config.jira.browseUrl).toBeNull();
    expect(blank.config.warnings).toEqual([expect.stringContaining("areas.jira.browseUrl")]);
  });

  test("jira.browseUrl (fix round 2): a non-string is dropped with the warning, never coerced; an http(s) prefix that no URL parser accepts is dropped too", () => {
    const jira = (browseUrl: unknown) => parseAreasConfig({ ...AREAS_BLOCK, jira: { ...AREAS_BLOCK.jira, browseUrl } });
    // Each would pass the scheme check if coerced to a string (`String(["https://…"])` is the URL itself).
    const nonStrings: unknown[] = [["https://jira.example.test/browse"], { toString: () => "https://jira.example.test/browse" }, true, 7];
    // Each passes `^https?://` but `URL.canParse` refuses it.
    const unparsable = ["https://", "http://exa mple.test/", "https://[bad"];
    for (const bad of [...nonStrings, ...unparsable]) {
      const r = jira(bad);
      if (!r.ok) throw new Error(`${String(bad)} refused the block: ${r.reason}`);
      expect(r.config.jira.browseUrl).toBeNull();
      expect(r.config.warnings).toEqual([expect.stringContaining("areas.jira.browseUrl")]);
    }
    const text = JSON.stringify({ workMap: { kind: "areas" }, areas: { ...AREAS_BLOCK, jira: { ...AREAS_BLOCK.jira, browseUrl: ["https://jira.example.test/browse"] } } });
    expect(jiraBrowseUrlFromReaderText(text)).toBeNull();
  });

  test("jira.browseUrl (F2 on #970): surrounding whitespace is trimmed before the URL is checked and stored", () => {
    const url = (browseUrl: string) => {
      const r = parseAreasConfig({ ...AREAS_BLOCK, jira: { ...AREAS_BLOCK.jira, browseUrl } });
      if (!r.ok) throw new Error(r.reason);
      expect(r.config.warnings).toEqual([]);
      return r.config.jira.browseUrl;
    };
    // The link the controller builds: the stored URL plus the key.
    const link = url("https://jira.example.test/browse ") + encodeURIComponent("DEMO-1");
    expect(link).toBe("https://jira.example.test/browse/DEMO-1");
    expect(link).not.toContain("%20");
    expect(url("  https://jira.example.test/browse/\n")).toBe("https://jira.example.test/browse/");
    // A trailing `=` under the whitespace still keeps the form as written.
    expect(url("https://jira.example.test/secure/Browse?key= ")).toBe("https://jira.example.test/secure/Browse?key=");
  });

  test("folders: a trailing slash is dropped; a duplicate, `..`, an absolute path or an empty segment refuses", () => {
    expect(config({ folders: ["topics/", "people//"] }).folders).toEqual(["topics", "people"]);
    expect(parseAreasConfig({ ...AREAS_BLOCK, folders: ["topics", "people", "topics"] })).toMatchObject({ ok: false, reason: expect.stringContaining("folder topics is listed twice") });
    // A duplicate once the slash is dropped.
    expect(parseAreasConfig({ ...AREAS_BLOCK, folders: ["topics", "topics/"] })).toMatchObject({ ok: false, reason: expect.stringContaining("folder topics is listed twice") });
    // macOS folds case and Unicode form, so these name one folder there.
    expect(parseAreasConfig({ ...AREAS_BLOCK, folders: ["topics", "Topics"] })).toMatchObject({ ok: false, reason: expect.stringContaining("folder Topics is listed twice") });
    expect(parseAreasConfig({ ...AREAS_BLOCK, folders: ["caf\u00e9", "cafe\u0301"] })).toMatchObject({ ok: false, reason: expect.stringContaining("is listed twice") });
    for (const bad of ["../topics", "topics/../people", "/topics", "./topics", "a//b", "/", "a\\b"]) {
      expect(parseAreasConfig({ ...AREAS_BLOCK, folders: ["people", bad] })).toMatchObject({ ok: false, reason: expect.stringContaining(`areas.folders: ${bad} is not a folder inside the wiki`) });
    }
  });
});

// ── the rules ───────────────────────────────────────────────────────────────

describe("buildAreasMap", () => {
  test("a page's area: area: frontmatter, else tags in configured order, else title words, else the fallback", () => {
    const { map, warnings } = buildAreasMap(inputs());
    expect(area(map, "alpha").pages).toEqual(["topics/Apple pie.md", "topics/Mixed.md"]);
    expect(area(map, "beta").pages).toEqual(["topics/Banana split.md"]);
    expect(area(map, "gamma").pages).toEqual(["people/Somebody.md"]);
    expect(warnings).toContain("topics/Mixed.md: area: nowhere is not a configured area; placed by the rules.");
  });

  test("a majority tie goes to the area first in configured order, whichever page cites first", () => {
    // PROJ-102 is cited by Mixed (alpha) and Banana split (beta). Put beta's page first.
    const base = inputs();
    const pages = [...base.pages].sort((a, b) => (a.relPath === "topics/Banana split.md" ? -1 : b.relPath === "topics/Banana split.md" ? 1 : 0));
    const { map } = buildAreasMap({ ...base, pages });
    expect(area(map, "alpha").issues.map((i) => i.key)).toContain("PROJ-102");
    expect(area(map, "beta").issues.map((i) => i.key)).not.toContain("PROJ-102");
  });

  test("a catch-all epic is never a group; its issues join by their own pages, else their summary words (D7)", () => {
    const { map } = buildAreasMap(inputs());
    const epics = map.areas.flatMap((a) => a.epics.map((e) => e.key));
    expect(epics).toEqual(["PROJ-100"]);
    // PROJ-104 by its words; PROJ-160 (done, still in the window) by its page.
    expect(area(map, "beta").issues.map((i) => i.key)).toEqual(["PROJ-104", "PROJ-160"]);
    // No epic, no page, no words: in no area.
    expect(map.areas.flatMap((a) => a.issues.map((i) => i.key))).not.toContain("PROJ-105");
  });

  test("an epic: its area from the pages citing it or its issues, its window issues, the efforts sharing a key", () => {
    const { map } = buildAreasMap(inputs());
    expect(area(map, "alpha").epics).toEqual([
      {
        key: "PROJ-100",
        summary: "Fruit epic",
        status: "Open",
        efforts: ["pie-work"],
        issues: [{ key: "PROJ-101", summary: "Bake the pie", status: "In progress", assignee: "Ann Assignee", reporter: "Rita Reporter", updated: "2026-11-28T21:30:00Z" }],
      },
    ]);
  });

  test("efforts: sister, path, Jira key and log links through the matcher; area by majority; Whole wiki apart (D6)", () => {
    const { map, warnings } = buildAreasMap(inputs());
    const pie = area(map, "alpha").efforts.find((e) => e.id === "pie-work")!;
    expect(pie.pages).toEqual([
      { relPath: "topics/Apple pie.md", via: ["sister", "path", "jira:PROJ-101"] },
      { relPath: "topics/Banana split.md", via: ["log"] },
    ]);
    // The twin reaches Somebody by a markdown-link path; Avocado's folder is no area folder.
    expect(area(map, "gamma").efforts.map((e) => [e.id, e.pages])).toEqual([["pastry-twin", [{ relPath: "people/Somebody.md", via: ["path"] }]]]);
    // A retired effort with no links takes its name's words.
    expect(area(map, "beta").efforts.map((e) => [e.id, e.state])).toEqual([["old-thing", "retired"]]);
    expect(map.wholeWiki.map((e) => e.id)).toEqual(["upkeep"]);
    expect(map.areas.flatMap((a) => a.efforts.map((e) => e.id))).not.toContain("upkeep");
    expect(warnings).toContain("The «Whole wiki» effort no-such-effort is in neither efforts nor retired of code's work map.");
    expect(map.warnings).toEqual(warnings);
  });

  test("the log: a 45-day window, a score tie to the effort first in the work map, Whole wiki entries no content change", () => {
    const { map } = buildAreasMap(inputs());
    const all = map.areas.flatMap((a) => a.log.map((l) => [a.id, l.title, l.effort ?? null]));
    expect(all).toEqual([
      ["alpha", "Croissant notes", "pie-work"],
      ["gamma", "Grape harvest", null],
    ]);
  });

  test("the log window counts back from the work map's runAtMs, with no upper end: 49 days before the run, 39 before a 10-day-old work map, is in", () => {
    const old = `${LOG}\n\n## [2026-10-12] update | Grape juice\nTouched [[Somebody]].`;
    const { map } = buildAreasMap(inputs({ logText: old, workMap: workMap({ runAtMs: NOW - 10 * DAY }) }));
    expect(area(map, "gamma").log.map((l) => l.title)).toEqual(["Grape harvest", "Grape juice"]);
    expect(map.runAtMs).toBe(NOW);
  });

  test("the windows have no upper end: an issue and a log entry dated after a 10-day-old work map's runAtMs are kept", () => {
    const after = new Date(NOW - 3 * DAY).toISOString();
    const log = `${LOG}\n\n## [${after.slice(0, 10)}] update | Grape jam\nTouched [[Somebody]].`;
    const jira = [...Object.values(JIRA), issueFile("PROJ-171", { summary: "Grape soda", updated: after })];
    const { map } = buildAreasMap(inputs({ logText: log, jira, workMap: workMap({ runAtMs: NOW - 10 * DAY }) }));
    expect(area(map, "gamma").log.map((l) => l.title)).toContain("Grape jam");
    expect(area(map, "gamma").issues.map((i) => i.key)).toContain("PROJ-171");
    expect(map.windows).toEqual({ logDays: 45, jiraDays: 60 });
  });

  test("Jira: the 60-day set, Unassigned dropped, UTC dates, the snapshot date, open issues per page whatever their age", () => {
    const { map } = buildAreasMap(inputs());
    expect(area(map, "gamma").issues).toEqual([{ key: "PROJ-120", summary: "Who is who", status: "In progress", assignee: "Cy Coder", updated: "2026-11-20T08:00:00Z" }]);
    expect(area(map, "gamma").people).toEqual(["Cy Coder"]);
    expect(area(map, "beta").people).toEqual(["Rita Reporter"]);
    expect(map.snapshotAt).toBe("2026-11-28T21:30:00Z");
    expect(map.pageJira["topics/Apple pie.md"]!.map((i) => i.key)).toEqual(["PROJ-101", "PROJ-150"]);
    expect(map.pageJira["topics/Banana split.md"]!.map((i) => i.key)).toEqual(["PROJ-102"]);
    // A key in a summary counts, as the prototype read the block (PROJ-103 has no snapshot file).
    expect(map.pageJira["topics/Mixed.md"]!.map((i) => i.key)).toEqual(["PROJ-102"]);
    expect(sourcesJiraKeys(FAG_PAGES["topics/Mixed.md"]!, /PROJ-\d{2,5}/g)).toEqual(["PROJ-102", "PROJ-103"]);
  });

  test("unplaced: the window's issues no area fits, newest first, none of them an area's issue; in this fixture the two lists together hold every issue in the window (P4b)", () => {
    const { map } = buildAreasMap(inputs());
    // PROJ-105: no epic, page or words. PROJ-100: the epic's own issue, which no page cites and whose summary has no area word.
    expect(map.unplaced!.map((i) => i.key)).toEqual(["PROJ-105", "PROJ-100"]);
    const placed = map.areas.flatMap((a) => a.issues.map((i) => i.key));
    expect(placed.filter((k) => map.unplaced!.some((i) => i.key === k))).toEqual([]);
    // Every dated issue at most 60 days before the work map's run, and no other.
    expect([...placed, ...map.unplaced!.map((i) => i.key)].sort()).toEqual(["PROJ-100", "PROJ-101", "PROJ-102", "PROJ-104", "PROJ-105", "PROJ-120", "PROJ-160"]);
  });

  test("unplaced: an issue an area draws under one of its epics is not unplaced; a catch-all epic's or an unplaced epic's child still is (P4b)", () => {
    const base = inputs();
    const { map } = buildAreasMap({
      ...base,
      jira: [
        ...base.jira,
        // In the alpha epic PROJ-100; no page cites it and its summary has no area word.
        issueFile("PROJ-106", { summary: "Something quiet", epic: "PROJ-100", epicSummary: "Fruit epic" }),
        // In the catch-all epic (D7): placed by its own rules, which fit none.
        issueFile("PROJ-107", { summary: "Something routine", epic: "PROJ-900", epicSummary: "Team BAU 2026" }),
        // In an epic no area holds.
        issueFile("PROJ-110", { summary: "Loose epic", type: "Epic" }),
        issueFile("PROJ-108", { summary: "Something loose", epic: "PROJ-110", epicSummary: "Loose epic" }),
      ],
    });
    expect(area(map, "alpha").epics.find((e) => e.key === "PROJ-100")!.issues.map((i) => i.key)).toContain("PROJ-106");
    // The area's own issues are unchanged: PROJ-106 is drawn under the epic, not counted in the area.
    expect(area(map, "alpha").issues.map((i) => i.key)).not.toContain("PROJ-106");
    const unplaced = map.unplaced!.map((i) => i.key);
    expect(unplaced).not.toContain("PROJ-106");
    expect(unplaced).toContain("PROJ-107");
    expect(unplaced).toContain("PROJ-108");
    // No issue an area pane draws, in its issues or under its epics, is unplaced.
    const drawn = map.areas.flatMap((a) => [...a.issues, ...a.epics.flatMap((e) => e.issues)].map((i) => i.key));
    expect(drawn.filter((k) => unplaced.includes(k))).toEqual([]);
  });

  test("the schema reads a map with `unplaced`, and one written before it (the field absent), alike (P4b)", () => {
    const { map } = buildAreasMap(inputs());
    expect(parseAreasMap(JSON.stringify(map))!.unplaced!.map((i) => i.key)).toEqual(["PROJ-105", "PROJ-100"]);
    const { unplaced: _u, ...old } = map;
    const read = parseAreasMap(JSON.stringify(old));
    expect(read).not.toBeNull();
    expect(read!.unplaced).toBeUndefined();
    expect(read!.areas).toEqual(map.areas);
    // A malformed field is still a mismatch, not a silent drop.
    expect(parseAreasMap(JSON.stringify({ ...map, unplaced: [{ key: 1 }] }))).toBeNull();
  });

  test("the stored map: parses back, no Jira offset, no href, no fag wiki name, work wiki and its date", () => {
    const { map } = buildAreasMap(inputs());
    const text = JSON.stringify(map);
    expect(parseAreasMap(text)).toEqual(map);
    expect(text).not.toMatch(/[+-]\d{4}"/);
    expect(text).not.toContain("href");
    expect(text).not.toContain("/wiki?");
    expect(text).not.toContain('"fag"');
    expect(map.workWiki).toEqual({ name: "code", runAtMs: NOW - DAY });
    expect(map.runAtMs).toBe(NOW);
  });

  test("fagPathsIn reads a path only through the matcher, never by substring", () => {
    const target = fagTarget(["topics/Apple pie.md"]);
    expect(fagPathsIn("see `fagwiki/topics/Apple pie.md` now", [target])).toEqual(["topics/Apple pie.md"]);
    expect(fagPathsIn("see notfagwiki/topics/Apple pie.md", [target])).toEqual([]);
    expect(fagPathsIn("see fagwiki/topics/Nope.md", [target])).toEqual([]);
  });

  test("fagPathsIn starts a path after a delimiter: emphasis, a code span, brackets, a file URL, a list", () => {
    const target = fagTarget(["concepts/a.md", "concepts/b.md"]);
    const paths = (text: string) => fagPathsIn(text, [target]);
    expect(paths("**fagwiki/concepts/a.md**")).toEqual(["concepts/a.md"]);
    expect(paths("path=fagwiki/concepts/a.md")).toEqual(["concepts/a.md"]);
    expect(paths("file:///home/u/src/fagwiki/concepts/a.md")).toEqual(["concepts/a.md"]);
    expect(paths("fagwiki/concepts/a.md,fagwiki/concepts/b.md")).toEqual(["concepts/a.md", "concepts/b.md"]);
    expect(paths("fagwiki/concepts/a.md;fagwiki/concepts/b.md")).toEqual(["concepts/a.md", "concepts/b.md"]);
    // A path character before the spelling makes it another directory: no substring match.
    expect(paths("my_fagwiki/concepts/a.md")).toEqual([]);
    expect(paths("x-fagwiki/concepts/a.md")).toEqual([]);
    expect(paths("x.fagwiki/concepts/a.md")).toEqual([]);
    // A root tail still needs the text before it to name the root.
    const tailed: CrossWikiTarget = { ...target, rootTail: { tail: "fagwiki", root: "/home/u/src/fagwiki" } };
    expect(fagPathsIn("file:///home/u/src/fagwiki/concepts/a.md", [tailed])).toEqual(["concepts/a.md"]);
    expect(fagPathsIn("file:///home/other/fagwiki/concepts/a.md", [tailed])).toEqual([]);
  });

  // The two root-tail shapes the registry builds: a multi-segment tail (five
  // wikis) and a one-segment `wiki` tail (two wikis, as on the pod), which is
  // where a false match costs most (D8).
  const ROOT = "/home/u/src/fag-repo/wiki";
  const tailTargets = (pages: readonly string[], root = ROOT): [string, CrossWikiTarget][] => [
    ["multi", { ...fagTarget(pages), spellings: ["fag-repo/wiki"], rootTail: { tail: "fag-repo/wiki", root } }],
    ["one", { ...fagTarget(pages), spellings: ["wiki"], rootTail: { tail: "wiki", root } }],
  ];
  const DELIMS = [" ", "\t", "\n", '"', "'", "`", "(", ")", "[", "]", "{", "}", "<", ">", "*", ",", ";", "=", "|"];
  const NOT_DELIMS = [":", "@", "+", "%", "&", "#", "!", "$", "?", "_", "~"];

  test("fagPathsIn: a spelling glued to a character that is no delimiter never matches (either tail shape)", () => {
    for (const [shape, target] of tailTargets(["concepts/a.md", "CLAUDE.md"])) {
      const paths = (text: string) => [shape, text, fagPathsIn(text, [target])];
      const tail = shape === "multi" ? "fag-repo/wiki" : "wiki";
      for (const text of [
        `my+${tail}/concepts/a.md`,
        `my@${tail}/concepts/a.md`,
        `not%${tail}/concepts/a.md`,
        `muninn:${tail}/CLAUDE.md`,
        `repo+${tail}/CLAUDE.md`,
        `\`@${tail}/CLAUDE.md\``,
        `C++${tail}/concepts/a.md`,
        `x:${tail}/concepts/a.md`,
        `Kilde:${tail}/concepts/a.md`,
        `_${tail}/concepts/a.md_`,
        `__${tail}/concepts/a.md`,
        ...NOT_DELIMS.map((c) => `x${c}${tail}/concepts/a.md`),
      ]) {
        expect(paths(text)).toEqual([shape, text, []]);
      }
    }
  });

  test("fagPathsIn: every delimiter starts a token (either tail shape)", () => {
    for (const [shape, target] of tailTargets(["concepts/a.md", "concepts/b.md"])) {
      const paths = (text: string) => [shape, text, fagPathsIn(text, [target])];
      const tail = shape === "multi" ? "fag-repo/wiki" : "wiki";
      const a = ["concepts/a.md"];
      for (const d of DELIMS) expect(paths(`x${d}${tail}/concepts/a.md`)).toEqual([shape, `x${d}${tail}/concepts/a.md`, a]);
      for (const text of [`**${tail}/concepts/a.md**`, `\`${tail}/concepts/a.md\``, `(${tail}/concepts/a.md)`, `p=${tail}/concepts/a.md`]) {
        expect(paths(text)).toEqual([shape, text, a]);
      }
      expect(paths(`x;${tail}/concepts/b.md`)).toEqual([shape, `x;${tail}/concepts/b.md`, ["concepts/b.md"]]);
      expect(paths(`${tail}/concepts/a.md,${tail}/concepts/b.md`)).toEqual([shape, `${tail}/concepts/a.md,${tail}/concepts/b.md`, ["concepts/a.md", "concepts/b.md"]]);
      expect(paths(`file://${ROOT}/concepts/a.md`)).toEqual([shape, `file://${ROOT}/concepts/a.md`, a]);
      expect(paths(`<file://${ROOT}/concepts/a.md>`)).toEqual([shape, `<file://${ROOT}/concepts/a.md>`, a]);
    }
  });

  test("fagPathsIn: a root holding @ + & # % or a digit, ~ or combining mark resolves when written in full", () => {
    for (const odd of ["Drive-u@x.no", "a+b", "R&D", "no#1", "100%", "u2~x", "Cafe\u0301"]) {
      const root = `/Users/u/Library/${odd}/fag-repo/wiki`;
      const multi = tailTargets(["concepts/a.md"], root)[0]![1];
      expect([odd, fagPathsIn(`see ${root}/concepts/a.md`, [multi])]).toEqual([odd, ["concepts/a.md"]]);
      // Another root ending in the same tail is still no match.
      expect([odd, fagPathsIn(`see /Users/u/Other/${odd}/fag-repo/wiki/concepts/a.md`, [multi])]).toEqual([odd, []]);
    }
  });

  test("configured words with capitals or another normal form match a title (case and NFC folded)", () => {
    const cfg = config({
      areas: [
        { id: "alpha", name: "Alpha", tags: ["Ålpha".normalize("NFD")], words: ["EØS"] },
        { id: "gamma", name: "Gamma", tags: [], words: ["Grape"] },
      ],
      fallback: "gamma",
      logJoin: { ...AREAS_BLOCK.logJoin, stopWords: ["Générique".normalize("NFD")] },
    });
    expect(cfg.areas[0]!.words).toEqual(["eøs"]);
    expect(cfg.areas[0]!.tags).toEqual(["ålpha"]);
    expect([...cfg.logJoin.stopWords]).toEqual(["générique"]);
    const pages = [
      { relPath: "topics/EØS-regler.md", text: page('title: "EØS-regler"') },
      { relPath: "topics/Tagged.md", text: page('title: "Tagged"\ntags: [ÅLPHA]') },
    ];
    const { map } = buildAreasMap(inputs({ config: cfg, pages, targets: [fagTarget(pages.map((p) => p.relPath))] }));
    expect(area(map, "alpha").pages).toEqual(["topics/EØS-regler.md", "topics/Tagged.md"]);
  });

  test("the log join folds an effort's name and the entry title alike (an NFD name meets an NFC title)", () => {
    const base = workMap();
    const names: Record<string, string> = { "pie-work": "Sénsibilité drive", "pastry-twin": "Réglementation work".normalize("NFD") };
    const efforts = base.efforts.map((e) => (names[e.id] ? { ...e, name: names[e.id]! } : e));
    const logText = [
      "# Log",
      "",
      "## [2026-11-25] update | RÉGLEMENTATION notes",
      "Touched [[Somebody]].",
      "",
      `## [2026-11-24] update | ${"SÉNSIBILITÉ notes".normalize("NFD")}`,
      "Touched [[Somebody]].",
    ].join("\n");
    const { map } = buildAreasMap(inputs({ workMap: { ...base, efforts }, logText }));
    expect(map.areas.flatMap((a) => a.log.map((l) => l.effort ?? null))).toEqual(["pastry-twin", "pie-work"]);
    // A [[link]] finds its page whatever the normal form either is written in.
    const pages = [{ relPath: "people/Café.md", text: page('title: "Café"') }];
    const linked = buildAreasMap(inputs({ pages, logText: `# Log\n\n## [2026-11-25] update | x\nTouched [[${"CAFÉ".normalize("NFD")}]].` })).map;
    expect(area(linked, "gamma").log.map((l) => l.pages)).toEqual([["people/Café.md"]]);
  });

  test("a [[link]] finds its page by a title or a stem in another case or normal form, each folded", () => {
    const pages = [{ relPath: "people/Kafe-Side.md", text: page('title: "Café"') }];
    const logText = ["# Log", "", "## [2026-11-25] update | x", "Touched [[kafe-side]].", "", "## [2026-11-24] update | y", "Touched [[café]]."].join("\n");
    const { map } = buildAreasMap(inputs({ pages, logText, targets: [fagTarget(pages.map((p) => p.relPath))] }));
    expect(area(map, "gamma").log.map((l) => l.pages)).toEqual([["people/Kafe-Side.md"], ["people/Kafe-Side.md"]]);
  });

  test("an NFD, capitalised page tag, page title, effort name, issue summary and epic summary each find their area", () => {
    const cfg = config({
      areas: [
        { id: "alpha", name: "Alpha", tags: ["kafé"], words: ["apple"] },
        { id: "beta", name: "Beta", tags: [], words: ["crème"] },
        { id: "gamma", name: "Gamma", tags: [], words: ["grape"] },
      ],
      fallback: "gamma",
    });
    const nfd = (s: string) => s.normalize("NFD");
    const pages = [
      { relPath: "topics/Tagged.md", text: page(`title: "Tagged"\ntags: [${nfd("KAFÉ")}]`) },
      { relPath: "topics/Titled.md", text: page(`title: "${nfd("CRÈME notes")}"`) },
    ];
    const base = workMap();
    const efforts = [...base.efforts, { ...base.efforts[0]!, id: "creme-work", name: nfd("CRÈME drive"), aliases: [], pages: [] }];
    const jira = [
      issueFile("PROJ-130", { summary: nfd("Whip the CRÈME") }),
      issueFile("PROJ-131", { summary: "Plain words", epic: "PROJ-132", epicSummary: nfd("CRÈME epic") }),
    ];
    const { map } = buildAreasMap(inputs({ config: cfg, pages, jira, workMap: { ...base, efforts }, targets: [fagTarget(pages.map((p) => p.relPath))] }));
    expect(area(map, "alpha").pages).toEqual(["topics/Tagged.md"]);
    expect(area(map, "beta").pages).toEqual(["topics/Titled.md"]);
    expect(area(map, "beta").efforts.map((e) => e.id)).toEqual(["creme-work"]);
    expect(area(map, "beta").issues.map((i) => i.key).sort()).toEqual(["PROJ-130", "PROJ-131"]);
    expect(area(map, "beta").epics.map((e) => e.key)).toEqual(["PROJ-132"]);
  });

  test("a Whole wiki effort sharing an epic's key is never in that epic's efforts (D6)", () => {
    const base = workMap();
    const efforts = base.efforts.map((e) => (e.id === "upkeep" ? { ...e, pages: [{ id: "plans/upkeep.mdx", role: "plan" as const }] } : e));
    const workPages = new Map(Object.entries({ ...WORK_PAGES, "plans/upkeep.mdx": page('title: "Upkeep PROJ-101"') }));
    const { map } = buildAreasMap(inputs({ workMap: { ...base, efforts }, workPages }));
    expect(map.areas.flatMap((a) => a.epics.flatMap((e) => e.efforts))).toEqual(["pie-work"]);
    expect(map.wholeWiki.map((e) => e.id)).toEqual(["upkeep"]);
  });
});

// ── the windows count calendar days (D14, P4c) ──────────────────────────────

describe("the build's windows count Europe/Oslo calendar days, as the reader does (D14)", () => {
  /** Which of these issues (by `updated`) and log entries (by heading date)
   *  the build keeps for a work map run at `runAt`. */
  const keep = (runAt: string, updated: readonly string[], dates: readonly string[]) => {
    const jira = updated.map((u, k) => issueFile(`PROJ-${2000 + k}`, { summary: `Item ${k}`, updated: u }));
    const logText = ["# Log", ...dates.map((d, k) => `\n## [${d}] update | Grape juice ${k}\nTouched [[Somebody]].`)].join("\n");
    const { map } = buildAreasMap(inputs({ jira, logText, workMap: workMap({ runAtMs: Date.parse(runAt) }) }));
    const keys = new Set([...map.areas.flatMap((a) => a.issues), ...(map.unplaced ?? [])].map((i) => i.key));
    const titles = new Set(map.areas.flatMap((a) => a.log.map((l) => l.title)));
    return {
      issues: updated.map((_, k) => keys.has(`PROJ-${2000 + k}`)),
      log: dates.map((_, k) => titles.has(`Grape juice ${k}`)),
    };
  };

  // [run, its oldest Jira day's 00:30, the day before's 23:30, the log's oldest day, the day before]
  test.each([
    ["winter", "2026-12-31T23:30:00+01:00", "2026-11-01T00:30:00+01:00", "2026-10-31T23:30:00+01:00", "2026-11-16", "2026-11-15"],
    ["across the spring DST change", "2026-04-30T23:30:00+02:00", "2026-03-01T00:30:00+01:00", "2026-02-28T23:30:00+01:00", "2026-03-16", "2026-03-15"],
    ["across the autumn DST change", "2026-11-30T23:30:00+01:00", "2026-10-01T00:30:00+02:00", "2026-09-30T23:30:00+02:00", "2026-10-16", "2026-10-15"],
    // 00:30 in Oslo is the day before in UTC: the Oslo day is the anchor.
    ["a run just after Oslo midnight", "2027-01-01T00:30:00+01:00", "2026-11-02T00:30:00+01:00", "2026-11-01T23:30:00+01:00", "2026-11-17", "2026-11-16"],
  ] as const)("%s: the oldest calendar day of the 60-day Jira and 45-day log windows is in, the day before is out", (_, runAt, jiraIn, jiraOut, logIn, logOut) => {
    expect(keep(runAt, [jiraIn, jiraOut], [logIn, logOut])).toEqual({ issues: [true, false], log: [true, false] });
  });

  test("an impossible log date is in no window; a real one beside it is", () => {
    expect(keep("2026-03-10T12:00:00+01:00", [], ["2026-02-30", "2026-02-28"]).log).toEqual([false, true]);
  });

  test("the build and the reader's issueInWindow / logInWindow agree on every pair around the boundary, the reader run in Europe/Oslo", () => {
    const H = 3_600_000;
    const anchors = [
      "2026-12-31T23:30:00+01:00",
      "2027-01-01T00:30:00+01:00",
      "2026-04-30T23:30:00+02:00",
      "2026-05-01T00:10:00+02:00",
      "2026-03-29T03:30:00+02:00", // the spring DST day
      "2026-10-25T02:30:00+01:00", // the autumn DST day
    ];
    const cases = anchors.map((runAt) => {
      const a = Date.parse(runAt);
      // Every hour from 61 days and a day back to 59 days back.
      const updated = Array.from({ length: 3 * 24 + 1 }, (_, h) => new Date(a - (59 * 24 + h) * H).toISOString());
      const dates = Array.from({ length: 5 }, (_, d) => new Date(a - (43 + d) * 24 * H).toISOString().slice(0, 10));
      return { runAt, anchor: a, updated, dates: [...dates, "2026-02-30"], build: keep(runAt, updated, [...dates, "2026-02-30"]) };
    });
    const PROBE = `
      const { issueInWindow, logInWindow } = await import(process.env.AREAS_MODULE);
      const cases = JSON.parse(process.env.AREAS_CASES);
      console.log(JSON.stringify({
        offset: new Date(Date.parse("2026-06-01T12:00:00Z")).getTimezoneOffset(),
        verdicts: cases.map((c) => ({
          issues: c.updated.map((u) => issueInWindow({ updated: u }, c.anchor, 60)),
          log: c.dates.map((d) => logInWindow({ date: d, kind: "update" }, c.anchor, 45)),
        })),
      }));
    `;
    // A child process: TZ cannot be set and restored inside this one.
    const out = Bun.spawnSync([process.execPath, "-e", PROBE], {
      cwd: import.meta.dir,
      env: { ...process.env, TZ: "Europe/Oslo", AREAS_MODULE: path.join(import.meta.dir, "../../dashboard/views/components/wiki-areas.ts"), AREAS_CASES: JSON.stringify(cases) },
    });
    expect(out.stderr.toString()).toBe("");
    const reader = JSON.parse(out.stdout.toString());
    expect(reader.offset).toBe(-120);
    expect(reader.verdicts).toEqual(cases.map((c) => c.build));
    // Both verdicts occur in every case, so the pairs straddle the boundary.
    for (const c of cases) expect(new Set(c.build.issues).size + new Set(c.build.log).size).toBe(4);
    // inAreasWindow is the rule the build and scripts/areas-dry-run.ts's jira30 read.
    expect(cases.map((c) => ({ issues: c.updated.map((u) => inAreasWindow(u, c.anchor, 60)), log: c.dates.map((d) => inAreasWindow(d, c.anchor, 45)) }))).toEqual(cases.map((c) => c.build));
  });
});

// ── the run, the POST and the GET ───────────────────────────────────────────

function writeTree(root: string, files: Record<string, string>) {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
}

function realWikis(opts: { readerConfig?: unknown; jira?: boolean; workRunAtMs?: number; jiraExtra?: Record<string, string> } = {}) {
  const tmp = testTempDirSync(path.join(tmpdir(), "areas-run-"));
  const fagRoot = path.join(tmp, "fagwiki");
  const codeRoot = path.join(tmp, "codewiki");
  const jiraDir = path.join(tmp, "jira");
  writeTree(fagRoot, { ...FAG_PAGES, "log.md": LOG, ".wiki-reader.json": JSON.stringify(opts.readerConfig ?? { workMap: { kind: "areas" }, areas: AREAS_BLOCK }) });
  writeTree(codeRoot, { ...WORK_PAGES, ".work-map.json": JSON.stringify(workMap(opts.workRunAtMs === undefined ? {} : { runAtMs: opts.workRunAtMs })) });
  if (opts.jira !== false) writeTree(jiraDir, { ...JIRA, ...opts.jiraExtra });
  const recorded: WorkMapAttempt[] = [];
  const deps: WorkMapRunDeps = {
    config: { workMapWikis: ["code", "fag"], workMapModel: "m", schedulerEnabled: true, profile: "default", jiraSnapshotDir: jiraDir },
    now: () => NOW,
    registry: () => [
      { name: "fag", root: fagRoot, source: "extra" },
      { name: "code", root: codeRoot, source: "extra" },
    ],
    isReadonly: () => false,
    isReadonlyRoot: () => false,
    inputs: {
      urlConfigured: false,
      ledger: async () => ({ ok: false, reason: "not used" }),
      sessions: async () => ({ memo: null, timedOut: false }),
      rebuildIndex: async () => null,
    },
    readText: async (abs) => {
      try {
        return await Bun.file(abs).text();
      } catch {
        return null;
      }
    },
    exists: (abs) => Bun.file(abs).exists(),
    model: async () => {
      throw new Error("an areas run never calls the model");
    },
    commit: null,
    state: {
      read: async () => null,
      record: async (_w, a) => {
        recorded.push(a);
        return { wiki: "fag", attempts: recorded };
      },
    },
  };
  return { tmp, fagRoot, codeRoot, jiraDir, deps, recorded };
}

function appFor(deps: WorkMapRunDeps, owner: string | null = "Ada Tester (T000001)") {
  const app = new Hono();
  const config = { wikiAnswers: { wikis: new Set(), owner } } as unknown as Config;
  registerWikiWorkMapRoutes(app, config, () => deps);
  registerWikiAreasRoute(app, config, false, () => deps);
  return app;
}

describe("the areas run", () => {
  test("POST /api/wiki/work-map/refresh?force=1 runs it with no model call; GET /api/wiki/areas serves the map and «Without me»", async () => {
    const w = realWikis();
    const app = appFor(w.deps);
    const res = await app.request("/api/wiki/work-map/refresh?wiki=fag&force=1", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(202);
    const done = await startWorkMapRun("fag", w.deps).promise;
    expect(done.outcome).toBe("ok");
    expect(w.recorded.map((a) => a.outcome)).toEqual(["ok"]);

    const stored = readMapFile(await Bun.file(path.join(w.fagRoot, ".work-map.json")).text());
    expect(stored?.kind).toBe("areas");
    const got = (await (await app.request("/api/wiki/areas?wiki=fag")).json()) as { map: AreasMap; withoutMe: string };
    expect(Object.keys(got).sort()).toEqual(["jiraBrowseUrl", "map", "withoutMe"]);
    expect(got.withoutMe).toBe("Ada Tester");
    expect(got.map.areas.map((a) => [a.id, a.name])).toEqual([
      ["alpha", "Alpha things"],
      ["beta", "Beta things"],
      ["gamma", "Gamma things"],
    ]);
    // The real matcher, with targets from the whole registry, reaches the same pages as the pure test.
    expect(got.map.areas.find((a) => a.id === "alpha")!.efforts[0]!.pages[0]).toEqual({ relPath: "topics/Apple pie.md", via: ["sister", "path", "jira:PROJ-101"] });
    expect((await (await app.request("/api/wiki/areas?wiki=code")).json()) as unknown).toEqual({ map: null, withoutMe: "Ada Tester", jiraBrowseUrl: null });
    expect((await app.request("/api/wiki/areas")).status).toBe(400);
    expect((await app.request("/api/wiki/areas?wiki=nope")).status).toBe(404);
    expect((await (await appFor(w.deps, null).request("/api/wiki/areas?wiki=fag")).json()) as { withoutMe: unknown }).toMatchObject({ withoutMe: null });
  });

  test("GET /api/wiki/areas serves the configured jira.browseUrl from .wiki-reader.json, never from the map (P4b)", async () => {
    const w = realWikis({ readerConfig: { workMap: { kind: "areas" }, areas: { ...AREAS_BLOCK, jira: { ...AREAS_BLOCK.jira, browseUrl: "https://jira.example.test/browse" } } } });
    expect((await startWorkMapRun("fag", w.deps).promise).outcome).toBe("ok");
    const got = (await (await appFor(w.deps).request("/api/wiki/areas?wiki=fag")).json()) as { jiraBrowseUrl: unknown };
    expect(got.jiraBrowseUrl).toBe("https://jira.example.test/browse/");
    expect(await Bun.file(path.join(w.fagRoot, ".work-map.json")).text()).not.toContain("jira.example.test");
  });

  test("an invalid jira.browseUrl does not stop the run: a map warning names it and the GET serves no URL (P4b)", async () => {
    const w = realWikis({ readerConfig: { workMap: { kind: "areas" }, areas: { ...AREAS_BLOCK, jira: { ...AREAS_BLOCK.jira, browseUrl: "jira.example.test/browse" } } } });
    expect((await startWorkMapRun("fag", w.deps).promise).outcome).toBe("ok");
    const stored = parseAreasMap(await Bun.file(path.join(w.fagRoot, ".work-map.json")).text())!;
    expect(stored.areas.map((a) => a.id)).toEqual(["alpha", "beta", "gamma"]);
    expect(stored.warnings.filter((x) => x.includes("browseUrl"))).toEqual([expect.stringContaining("areas.jira.browseUrl")]);
    const got = (await (await appFor(w.deps).request("/api/wiki/areas?wiki=fag")).json()) as { map: AreasMap | null; jiraBrowseUrl: unknown };
    expect(got.map).not.toBeNull();
    expect(got.jiraBrowseUrl).toBeNull();
  });

  test("refuses before writing: no snapshot folder, no work map, a bad areas block", async () => {
    const noJira = realWikis({ jira: false });
    expect(await startWorkMapRun("fag", { ...noJira.deps, config: { ...noJira.deps.config, jiraSnapshotDir: null } }).promise).toEqual({ outcome: "refused", reason: "WIKI_JIRA_SNAPSHOT_DIR is not set" });
    __resetWorkMapRunsForTest();
    expect(await startWorkMapRun("fag", noJira.deps).promise).toMatchObject({ outcome: "refused", reason: expect.stringContaining("could not be read") });
    __resetWorkMapRunsForTest();
    const bad = realWikis({ readerConfig: { workMap: { kind: "areas" }, areas: { ...AREAS_BLOCK, fallback: "zeta" } } });
    expect(await startWorkMapRun("fag", bad.deps).promise).toMatchObject({ outcome: "refused", reason: expect.stringContaining("fallback zeta") });
    expect(await Bun.file(path.join(bad.fagRoot, ".work-map.json")).exists()).toBe(false);
  });

  test("the windows count back from the work map's runAtMs, not the areas run's clock", async () => {
    // The work wiki's map is 10 days old (a failed or skipped night); the issue is
    // 65 days before the areas run, 55 before the work map: in the 60-day set.
    const w = realWikis({
      workRunAtMs: NOW - 10 * DAY,
      jiraExtra: { "PROJ-170.md": issueFile("PROJ-170", { summary: "Banana bread", epic: "PROJ-900", epicSummary: "Team BAU 2026", updated: new Date(NOW - 65 * DAY).toISOString() }) },
    });
    expect(await startWorkMapRun("fag", w.deps).promise).toMatchObject({ outcome: "ok" });
    const stored = parseAreasMap(await Bun.file(path.join(w.fagRoot, ".work-map.json")).text())!;
    expect(area(stored, "beta").issues.map((i) => i.key)).toContain("PROJ-170");
    // runAtMs is the areas run's own time; the windows count back from workWiki.runAtMs, with no upper end.
    expect(stored.runAtMs).toBe(NOW);
    expect(stored.workWiki.runAtMs).toBe(NOW - 10 * DAY);
  });

  test("a write that does not land records `refused`: no model was called, so the day's gate and the POST's cooldown stay open", async () => {
    const w = realWikis();
    const deps: WorkMapRunDeps = { ...w.deps, write: async () => ({ outcome: "locked", reason: "the wiki's write lock is held" }) };
    const first = await startWorkMapRun("fag", deps).promise;
    expect(first).toMatchObject({ outcome: "refused", reason: expect.stringContaining("the map was not written") });
    await startWorkMapRun("fag", deps).promise;
    expect(w.recorded.map((a) => a.outcome)).toEqual(["refused", "refused"]);
    const state = { wiki: "fag", attempts: [...w.recorded].reverse() };
    expect(workMapDue(state, NOW + 3_600_000, 5)).toEqual({ due: true, why: "due" });
    const res = await appFor({ ...deps, state: { ...deps.state, read: async () => state } }).request("/api/wiki/work-map/refresh?wiki=fag", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(202);
  });

  test("a configured folder that cannot be listed is a warning naming it; no page at all still refuses", async () => {
    const w = realWikis({ readerConfig: { workMap: { kind: "areas" }, areas: { ...AREAS_BLOCK, folders: ["topics", "concpets"] } } });
    expect(await startWorkMapRun("fag", w.deps).promise).toMatchObject({ outcome: "ok" });
    const stored = parseAreasMap(await Bun.file(path.join(w.fagRoot, ".work-map.json")).text())!;
    expect(stored.warnings.filter((x) => x.includes("concpets"))).toEqual(["The area folder concpets could not be listed; its pages are in no area."]);
    __resetWorkMapRunsForTest();
    const none = realWikis({ readerConfig: { workMap: { kind: "areas" }, areas: { ...AREAS_BLOCK, folders: ["concpets"] } } });
    expect(await startWorkMapRun("fag", none.deps).promise).toEqual({ outcome: "refused", reason: "no page in the configured area folders" });
  });

  test("a folder spelled with a trailing slash gives relPaths the matcher resolves", async () => {
    const w = realWikis({ readerConfig: { workMap: { kind: "areas" }, areas: { ...AREAS_BLOCK, folders: ["topics/", "people"] } } });
    expect(await startWorkMapRun("fag", w.deps).promise).toMatchObject({ outcome: "ok" });
    const stored = parseAreasMap(await Bun.file(path.join(w.fagRoot, ".work-map.json")).text())!;
    expect(area(stored, "alpha").pages).toContain("topics/Apple pie.md");
    expect(area(stored, "alpha").efforts[0]!.pages[0]).toEqual({ relPath: "topics/Apple pie.md", via: ["sister", "path", "jira:PROJ-101"] });
  });
});

describe("the loop runs the areas map again once the work wiki has a newer map", () => {
  afterEach(() => stopWorkMapLoop(10));

  /** The real loop over both wikis: `code` answers `outcomes`, and an `ok` writes its map with a new time. */
  async function night(outcomes: ("refused" | "ok")[], hours: number, sleeps: [number, number][] = [], codeAttempts: WorkMapAttempt[] = []) {
    const w = realWikis();
    const mac = new SleepyMac(NOW, sleeps);
    let state: WorkMapState = { wiki: "fag", attempts: [] };
    const fagDeps: WorkMapRunDeps = {
      ...w.deps,
      now: mac.now,
      state: { read: async () => state, record: async (_x, a) => (state = { wiki: "fag", ...(a.outcome === "ok" ? { lastSuccessAt: a.at } : {}), attempts: [a, ...state.attempts] }) },
    };
    const built: number[] = [];
    let codeOkAt: number | undefined;
    startWorkMapLoop(
      { schedulerEnabled: true, workMapWikis: ["code", "fag"], workMapHour: 5, profile: "default" },
      {
        deps: {
          now: mac.now,
          setTimer: mac.setTimer,
          clearTimer: mac.clearTimer,
          awakeFor: watchAwake(mac.clocks),
          registry: w.deps.registry,
          isReadonly: () => false,
          isReadonlyRoot: () => false,
          readState: async (wiki) => (wiki === "fag" ? state : { wiki, attempts: codeAttempts, ...(codeOkAt === undefined ? {} : { lastSuccessAt: codeOkAt }) }),
          run: async (wiki, signal) => {
            if (wiki === "code") {
              if ((outcomes.shift() ?? "refused") === "refused") return { outcome: "refused", reason: "the ledger is cold" };
              codeOkAt = mac.now();
              writeFileSync(path.join(w.codeRoot, ".work-map.json"), JSON.stringify(workMap({ runAtMs: codeOkAt })));
              return { outcome: "ok", map: {} as never, written: true };
            }
            const res = await startWorkMapRun(wiki, fagDeps, signal).promise;
            built.push(parseAreasMap(readFileSync(path.join(w.fagRoot, ".work-map.json"), "utf8"))!.workWiki.runAtMs);
            return res;
          },
        },
      },
    );
    // Real files behind the virtual clock: let each check settle before the next hour.
    for (let i = 1; i <= hours * 60; i++) {
      await mac.runUntil(NOW + i * 60_000);
      if (i % 60 < 5) await Bun.sleep(15);
    }
    return { built, codeOkAt };
  }

  test("refused first, a success an hour later: the areas map is built again from it, once", async () => {
    const { built, codeOkAt } = await night(["refused", "ok"], 4);
    expect(built).toEqual([NOW - DAY, codeOkAt!]);
  });

  test("with no new work map it is built once, as before", async () => {
    const { built } = await night([], 4);
    expect(built).toEqual([NOW - DAY]);
  });

  test("a work wiki that waits for its longer wake: the areas map is built from its new map in that same wake", async () => {
    // One slept run this morning: `code` needs four minutes awake, `fag` two. Asleep again after 40.
    const slept: WorkMapAttempt = { at: NOW - 3_600_000, outcome: "failed", slept: true };
    const { built, codeOkAt } = await night(["ok"], 1, [[NOW + 40 * 60_000, NOW + DAY]], [slept]);
    expect(codeOkAt).toBe(NOW + 4 * 60_000);
    expect(built).toEqual([NOW - DAY, codeOkAt!]);
  });
});

describe("the dry runs build an areas map", () => {
  const REPO = path.resolve(import.meta.dir, "../../..");
  const callModel = async (): Promise<never> => {
    throw new Error("an areas run never calls the model");
  };

  test("dryRunDeps with the registry and the snapshot folder runs the areas kind; --config stands in for the wiki's own block", async () => {
    const w = realWikis();
    const entry = { name: "fag", root: w.fagRoot, source: "extra" as const };
    const base = { entry, registry: w.deps.registry(), jiraSnapshotDir: w.jiraDir, model: "m", profile: "default" as const, now: () => NOW, callModel };
    const out = path.join(w.tmp, "out", "areas.json");
    expect(await startWorkMapRun("fag", dryRunDeps({ ...base, out })).promise).toMatchObject({ outcome: "ok" });
    expect(readMapFile(await Bun.file(out).text())?.kind).toBe("areas");
    expect(await Bun.file(path.join(w.fagRoot, ".work-map.json")).exists()).toBe(false);

    __resetWorkMapRunsForTest();
    const cfg = path.join(w.tmp, "reader.json");
    writeFileSync(cfg, await Bun.file(path.join(w.fagRoot, ".wiki-reader.json")).text());
    rmSync(path.join(w.fagRoot, ".wiki-reader.json"));
    const out2 = path.join(w.tmp, "out", "areas2.json");
    expect(await startWorkMapRun("fag", dryRunDeps({ ...base, out: out2, readerConfig: cfg })).promise).toMatchObject({ outcome: "ok" });
    expect(await Bun.file(out2).text()).toBe(await Bun.file(out).text());
  });

  test("--config's rootAliases reach the cross-wiki targets: an alias-spelled path the wiki's own file does not know links", async () => {
    const w = realWikis();
    writeFileSync(path.join(w.codeRoot, "plans/twin.mdx"), page('title: "Twin"', "See `fag-alias/topics/Banana split.md`."));
    const entry = { name: "fag", root: w.fagRoot, source: "extra" as const };
    const cfg = path.join(w.tmp, "reader.json");
    writeFileSync(cfg, JSON.stringify({ workMap: { kind: "areas" }, areas: AREAS_BLOCK, rootAliases: ["fag-alias"] }));
    const out = path.join(w.tmp, "out", "alias.json");
    const base = { entry, registry: w.deps.registry(), jiraSnapshotDir: w.jiraDir, model: "m", profile: "default" as const, now: () => NOW, callModel };
    expect(await startWorkMapRun("fag", dryRunDeps({ ...base, out, readerConfig: cfg })).promise).toMatchObject({ outcome: "ok" });
    const map = parseAreasMap(await Bun.file(out).text())!;
    // Without the alias the twin effort reaches no area page, so it is in no area at all.
    const twinPages = map.areas.flatMap((a) => a.efforts).filter((e) => e.id === "pastry-twin").flatMap((e) => e.pages);
    expect(twinPages).toContainEqual({ relPath: "topics/Banana split.md", via: ["path"] });
  });

  test("the entry replaces its registry namesake in place: a stale root under the same name never reaches the targets", async () => {
    const w = realWikis();
    // Another root ending in the same folder name: kept beside the real one, it would lengthen the tails.
    const stale = path.join(w.tmp, "stale", "fagwiki");
    mkdirSync(stale, { recursive: true });
    const entry = { name: "fag", root: w.fagRoot, source: "extra" as const };
    const registry = [{ name: "fag", root: stale, source: "extra" as const }, { name: "code", root: w.codeRoot, source: "extra" as const }];
    const out = path.join(w.tmp, "out", "namesake.json");
    const deps = dryRunDeps({ entry, registry, out, jiraSnapshotDir: w.jiraDir, model: "m", profile: "default", now: () => NOW, callModel });
    expect(deps.registry()).toEqual([entry, registry[1]!]);
    expect(await startWorkMapRun("fag", deps).promise).toMatchObject({ outcome: "ok" });
    const map = parseAreasMap(await Bun.file(out).text())!;
    // The plain `fagwiki/...` path spellings still link, as with the real root alone.
    expect(area(map, "gamma").efforts.map((e) => [e.id, e.pages])).toEqual([["pastry-twin", [{ relPath: "people/Somebody.md", via: ["path"] }]]]);
    expect(area(map, "alpha").efforts[0]!.pages[0]).toEqual({ relPath: "topics/Apple pie.md", via: ["sister", "path", "jira:PROJ-101"] });
  });

  test("an unreadable --config refuses as an unreadable config, even with no config in the wiki root", async () => {
    const w = realWikis();
    rmSync(path.join(w.fagRoot, ".wiki-reader.json"));
    const cfg = path.join(w.tmp, "reader.json");
    writeFileSync(cfg, JSON.stringify({ workMap: { kind: "areas" }, areas: AREAS_BLOCK }));
    chmodSync(cfg, 0o000);
    try {
      const entry = { name: "fag", root: w.fagRoot, source: "extra" as const };
      const out = path.join(w.tmp, "out", "unreadable.json");
      const deps = dryRunDeps({ entry, registry: w.deps.registry(), out, readerConfig: cfg, jiraSnapshotDir: w.jiraDir, model: "m", profile: "default", now: () => NOW, callModel, inputs: w.deps.inputs });
      expect(await deps.exists!(path.join(w.fagRoot, ".wiki-reader.json"))).toBe(true);
      expect(await startWorkMapRun("fag", deps).promise).toEqual({ outcome: "refused", reason: ".wiki-reader.json exists but could not be read" });
      expect(await Bun.file(out).exists()).toBe(false);
    } finally {
      chmodSync(cfg, 0o600);
    }
  });

  test("scripts/areas-dry-run.ts refuses a --config with no areas kind, and one with the kind but no areas block", () => {
    const w = realWikis();
    const out = path.join(w.tmp, "areas.json");
    const run = (cfg: unknown) => {
      const file = path.join(w.tmp, "cfg.json");
      writeFileSync(file, JSON.stringify(cfg));
      const r = Bun.spawnSync(["bun", "--no-env-file", "scripts/areas-dry-run.ts", "--wiki", "fag", "--jira", w.jiraDir, "--out", out, "--config", file, `fag=${w.fagRoot}`, `code=${w.codeRoot}`], {
        cwd: REPO,
        stdout: "pipe",
        stderr: "pipe",
      });
      return [r.exitCode, r.stderr.toString()] as const;
    };
    const [noKind, noKindErr] = run({ areas: AREAS_BLOCK });
    expect(noKind).toBe(2);
    expect(noKindErr).toContain('does not declare workMap {"kind": "areas"}');
    const [noBlock, noBlockErr] = run({ workMap: { kind: "areas" } });
    expect(noBlock).toBe(1);
    expect(noBlockErr).toContain("refused: .wiki-reader.json has no areas block");
    expect(existsSync(out)).toBe(false);
  });

  test("scripts/areas-dry-run.ts: the clock is the work map's runAtMs; an unreadable work map is a refusal, not a crash", () => {
    const w = realWikis();
    const out = path.join(w.tmp, "areas.json");
    const run = () =>
      Bun.spawnSync(["bun", "--no-env-file", "scripts/areas-dry-run.ts", "--wiki", "fag", "--jira", w.jiraDir, "--out", out, `fag=${w.fagRoot}`, `code=${w.codeRoot}`], {
        cwd: REPO,
        stdout: "pipe",
        stderr: "pipe",
      });
    const ok = run();
    expect(ok.stderr.toString()).toBe("");
    expect(ok.exitCode).toBe(0);
    const map = parseAreasMap(readFileSync(out, "utf8"))!;
    expect(map.runAtMs).toBe(NOW - DAY);
    expect(map.workWiki.runAtMs).toBe(NOW - DAY);

    writeFileSync(path.join(w.codeRoot, ".work-map.json"), "{ not json");
    const bad = run();
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr.toString()).toContain("refused: code has no readable work map");
    expect(bad.stderr.toString()).not.toContain("SyntaxError");
  });
});

// ── both kinds, every work surface ──────────────────────────────────────────

describe("an areas map is no work map; a themes map keeps its handling", () => {
  test("readMapFile, the listing marker, the client's run time, the GETs, the checks route and the decision triage", async () => {
    const tmp = testTempDirSync(path.join(tmpdir(), "areas-kinds-"));
    const themesMap = fixtureThemeMap();
    const areasMap = buildAreasMap(inputs()).map;
    const roots = { themes: path.join(tmp, "themes"), areas: path.join(tmp, "areas") };
    writeTree(roots.themes, { ".work-map.json": JSON.stringify(themesMap), ".wiki-reader.json": JSON.stringify({ workMap: { kind: "themes" } }) });
    writeTree(roots.areas, { ".work-map.json": JSON.stringify(areasMap), ".wiki-reader.json": JSON.stringify({ workMap: { kind: "areas" }, areas: AREAS_BLOCK }) });

    // The stored kind, and a previous map of another kind reads as none.
    expect(readMapFile(JSON.stringify(themesMap))?.kind).toBe("themes");
    expect(readMapFile(JSON.stringify(areasMap))?.kind).toBe("areas");
    expect(previousMapOf(JSON.stringify(areasMap), "work")).toBeNull();

    // The listing marker carries the kind as a string; the client's work surfaces read areas as none.
    const themesField = (await workMapListingField(roots.themes)).workMap;
    const areasField = (await workMapListingField(roots.areas)).workMap;
    expect(themesField).toEqual({ runAt: themesMap.runAtMs, kind: "themes" });
    expect(areasField).toEqual({ runAt: NOW, kind: "areas" });
    expect(workSurfaceRunAt(themesField)).toBe(themesMap.runAtMs);
    expect(workSurfaceRunAt(areasField)).toBeNull();
    expect(workSurfaceRunAt({ runAt: 5 })).toBe(5);
    expect(workSurfaceRunAt({ runAt: 5, kind: "later-kind" })).toBeNull();
    // A wiki whose reader config declares areas has no work surface, whatever
    // kind its stored map is (a work map left from before the switch).
    expect(workSurfaceRunAt({ runAt: 5 }, true)).toBeNull();
    expect(workSurfaceRunAt(themesField, true)).toBeNull();
    expect(workSurfaceRunAt({ runAt: 5 }, false)).toBe(5);

    // The routes.
    const deps = {
      config: { workMapWikis: [], workMapModel: "m", schedulerEnabled: true, profile: "default" },
      now: () => NOW,
      registry: () => [
        { name: "themes", root: roots.themes, source: "extra" },
        { name: "areas", root: roots.areas, source: "extra" },
      ],
      readText: async (abs: string) => {
        try {
          return await Bun.file(abs).text();
        } catch {
          return null;
        }
      },
      ghCheck: { spawn: () => { throw new Error("never reached"); } },
      isReadonlyRoot: () => false,
      state: { read: async () => null, record: async () => ({ wiki: "x", attempts: [] }) },
    } as unknown as WorkMapRunDeps;
    const app = appFor(deps);
    const workGet = async (wiki: string) => (await (await app.request(`/api/wiki/work-map?wiki=${wiki}`)).json()) as { map: unknown; mapError?: string };
    expect((await workGet("themes")).map).toEqual(themesMap);
    expect(await workGet("areas")).toMatchObject({ map: null });
    expect((await workGet("areas")).mapError).toBeUndefined();
    expect((await app.request("/api/wiki/work-map/checks?wiki=themes")).status).toBe(404);
    expect((await app.request("/api/wiki/work-map/checks?wiki=areas")).status).toBe(404);
    expect(((await (await app.request("/api/wiki/areas?wiki=themes")).json()) as { map: unknown }).map).toBeNull();

    // The decision triage leaves both out, as no fault.
    const scope = await triageScope({
      workMapWikis: ["themes", "areas"],
      answerWikis: new Set(["themes", "areas"]),
      entryOf: (name) => ({ name, root: roots[name as "themes" | "areas"], source: "extra" }),
      isReadonlyRoot: () => false,
    });
    expect(scope.covered).toEqual([]);
    expect(scope.dropped).toEqual([
      { wiki: "themes", fault: false, reason: "a themes map" },
      { wiki: "areas", fault: false, reason: "an areas map" },
    ]);
  });
});

// ── fix round 1: the snapshot's YAML spellings and the key edges ────────────

describe("the Jira snapshot as the snapshot files spell it", () => {
  const raw = (key: string, lines: string[]) => page([`issue_key: ${key}`, "issue_type: Story", ...lines].join("\n"));
  const cited = page('title: "Cherry"\ntags: [alpha]\nsources:\n  jira:\n    - {key: "PROJ-301"}\n    - {key: "PROJ-302"}\n    - {key: "PROJ-303"}');
  const run = (jira: string[]) => {
    const base = inputs();
    return buildAreasMap({ ...base, pages: [...base.pages, { relPath: "topics/Cherry.md", text: cited }], jira }).map;
  };
  const stored = (map: AreasMap, key: string) =>
    [...map.areas.flatMap((a) => a.issues), ...Object.values(map.pageJira).flat()].find((i) => i.key === key);

  test("an unquoted updated with YAML-escaped colons is a date, in the window and the snapshot date", () => {
    const map = run([raw("PROJ-301", ["summary: Cherry stone", "status: Open", "updated: 2026-11-29T16\\:34\\:38.000+0100"])]);
    expect(area(map, "alpha").issues.map((i) => i.key)).toEqual(["PROJ-301"]);
    expect(stored(map, "PROJ-301")!.updated).toBe("2026-11-29T15:34:38Z");
    expect(map.snapshotAt).toBe("2026-11-29T15:34:38Z");
  });

  test("an open cited issue with no readable updated is in pageJira, undated, and in no window", () => {
    const map = run([
      raw("PROJ-302", ["summary: Cherry pit", "status: Open", 'updated: ""']),
      raw("PROJ-303", ["summary: Cherry jam", "status: Open", "updated: soon"]),
    ]);
    const listed = map.pageJira["topics/Cherry.md"] ?? [];
    expect(listed.map((i) => [i.key, i.summary, i.status])).toEqual([
      ["PROJ-302", "Cherry pit", "Open"],
      ["PROJ-303", "Cherry jam", "Open"],
    ]);
    expect(listed.every((i) => !("updated" in i))).toBe(true);
    expect(map.areas.flatMap((a) => a.issues.map((i) => i.key))).toEqual(expect.not.arrayContaining(["PROJ-302", "PROJ-303"]));
    expect(parseAreasMap(JSON.stringify(map))).toEqual(map);
  });

  test("double- and single-quoted scalars are decoded; a LINE SEPARATOR stays inside a plain value", () => {
    const map = run([
      raw("PROJ-301", [
        'summary: "til \\"land\\" hvis \\\\ og \\u00e6"',
        "status: 'Won''t do yet'",
        'assignee: "Ann \\"A\\" Assignee"',
        "reporter: 'Rita O''Reporter'",
        'updated: "2026-11-20T10:00:00.000+0200"',
      ]),
      raw("PROJ-302", ["summary: Cherry\u2028stone sorting", "status: Open", 'updated: "2026-11-21T10:00:00.000+0200"']),
    ]);
    expect(stored(map, "PROJ-301")).toEqual({
      key: "PROJ-301",
      summary: 'til "land" hvis \\ og æ',
      status: "Won't do yet",
      assignee: 'Ann "A" Assignee',
      reporter: "Rita O'Reporter",
      updated: "2026-11-20T08:00:00Z",
    });
    expect(stored(map, "PROJ-302")!.summary).toBe("Cherry\u2028stone sorting");
  });

  test("an epic summary is decoded too", () => {
    const map = run([
      raw("PROJ-301", ["summary: Pick", "status: Open", 'epic_link: "PROJ-390"', 'epic_summary: "Cherry \\"orchard\\" work"', 'updated: "2026-11-20T10:00:00.000+0200"']),
    ]);
    expect(area(map, "alpha").epics.map((e) => [e.key, e.summary])).toEqual([["PROJ-390", 'Cherry "orchard" work']]);
  });

  test("\\xHH and \\UHHHHHHHH are decoded; a \\U past U+10FFFF stays as written and the run goes on", () => {
    const map = run([
      raw("PROJ-301", ['summary: "Cherry \\x41\\x62 \\U0001F352 pick"', "status: Open", 'updated: "2026-11-20T10:00:00.000+0200"']),
      raw("PROJ-302", ['summary: "Cherry \\U00110000 past"', "status: Open", 'updated: "2026-11-21T10:00:00.000+0200"']),
      raw("PROJ-303", ['summary: "Cherry \\U0010FFFF last"', "status: Open", 'updated: "2026-11-22T10:00:00.000+0200"']),
    ]);
    expect(stored(map, "PROJ-301")!.summary).toBe("Cherry Ab \u{1F352} pick");
    expect(stored(map, "PROJ-302")!.summary).toBe("Cherry \\U00110000 past");
    expect(stored(map, "PROJ-303")!.summary).toBe("Cherry \u{10FFFF} last");
    expect(area(map, "alpha").issues.map((i) => i.key)).toEqual(["PROJ-303", "PROJ-302", "PROJ-301"]);
  });
});

describe("the configured key shape has edges", () => {
  test("no match inside a longer key or number; a key next to punctuation still matches", () => {
    const re = config().jira.keyRe;
    const keys = (s: string) => sourcesJiraKeys(page(`sources:\n  jira:\n    - ${s}`), re);
    expect(keys("XPROJ-101")).toEqual([]);
    expect(keys("PROJ-123456")).toEqual([]);
    expect(keys("PROJ_101 PROJ-101a PROJ-1")).toEqual([]);
    expect(keys('{key: "PROJ-101", summary: "(PROJ-102), PROJ-103."}')).toEqual(["PROJ-101", "PROJ-102", "PROJ-103"]);
  });

  test("the log and the work pages read keys with the same edges", () => {
    const base = inputs();
    const log = "## [2026-11-26] update | Cherry XPROJ-101 and PROJ-1010000\nTouched [[Apple pie]].";
    const { map } = buildAreasMap({ ...base, logText: log, workPages: new Map([["plans/pie.mdx", page('title: "Pie plan XPROJ-101"\nsister: fagwiki/topics/Apple pie.md')]]) });
    const pie = map.areas.flatMap((a) => a.efforts).find((e) => e.id === "pie-work")!;
    expect(pie.pages).toEqual([{ relPath: "topics/Apple pie.md", via: ["sister", "path"] }]);
  });

  test("a year-month after the number is no key: PROJ-2026-09 gives none, PROJ-2026 alone gives one", () => {
    const re = config().jira.keyRe;
    const keys = (s: string) => sourcesJiraKeys(page(`sources:\n  jira:\n    - ${s}`), re);
    expect(keys("PROJ-2026-09")).toEqual([]);
    expect(keys("PROJ-2026")).toEqual(["PROJ-2026"]);
  });

  test("the log join reads keys with the same edges: XPROJ-101 and PROJ-1010000 score nothing, in the title or the body", () => {
    // pie-work holds PROJ-101 and PROJ-10100; a body key pair scores minScore alone here.
    const cfg = config({ logJoin: { ...AREAS_BLOCK.logJoin, bodyKeysScore: 2 } });
    const workPages = new Map(Object.entries({ ...WORK_PAGES, "plans/pie.mdx": page('title: "Pie plan PROJ-101 PROJ-10100"\nsister: fagwiki/topics/Apple pie.md') }));
    const entry = (day: number, title: string, body: string) => `## [2026-11-${day}] update | ${title}\n${body} Touched [[Somebody]].`;
    const joined = (a: string, b: string) => {
      const logText = ["# Log", entry(27, `Cherry ${a}`, ""), entry(26, `Cherry ${b}`, ""), entry(25, "Cherry notes", `${a} and ${b}.`)].join("\n\n");
      const { map } = buildAreasMap(inputs({ config: cfg, workPages, logText }));
      return map.areas.flatMap((x) => x.log).map((l) => [l.title, l.effort ?? null]);
    };
    // The control: real keys join each entry to pie-work.
    expect(joined("PROJ-101", "PROJ-10100")).toEqual([
      ["Cherry PROJ-101", "pie-work"],
      ["Cherry PROJ-10100", "pie-work"],
      ["Cherry notes", "pie-work"],
    ]);
    expect(joined("XPROJ-101", "PROJ-1010000")).toEqual([
      ["Cherry XPROJ-101", null],
      ["Cherry PROJ-1010000", null],
      ["Cherry notes", null],
    ]);
  });
});

// ── fix round 2: the cutter's file:// strip and the [[link]] folds ──────────

describe("fagPathsIn's file:// strip and the [[link]] folds", () => {
  test("file:// is stripped only at the token's start: Kilde:file://<root>/concepts/a.md gives none (either tail shape)", () => {
    const root = "/home/u/src/fag-repo/wiki";
    const target = (spelling: string): CrossWikiTarget => ({ ...fagTarget(["concepts/a.md"]), spellings: [spelling], rootTail: { tail: spelling, root } });
    for (const t of [target("fag-repo/wiki"), target("wiki")]) {
      expect(fagPathsIn(`Kilde:file://${root}/concepts/a.md`, [t])).toEqual([]);
      expect(fagPathsIn(`Kilde: file://${root}/concepts/a.md`, [t])).toEqual(["concepts/a.md"]);
    }
  });

  test("an NFD page title or file stem meets an NFC [[link]]: the page's side is NFC-folded too", () => {
    const pages = [
      { relPath: "people/Titled.md", text: page(`title: "${"Café".normalize("NFD")}"`) },
      { relPath: `people/${"Crème-Side".normalize("NFD")}.md`, text: page('title: "Other"') },
    ];
    const logText = ["# Log", "", "## [2026-11-25] update | x", "Touched [[café]].", "", "## [2026-11-24] update | y", "Touched [[crème-side]]."].join("\n");
    const { map } = buildAreasMap(inputs({ pages, logText, targets: [fagTarget(pages.map((p) => p.relPath))] }));
    expect(area(map, "gamma").log.map((l) => l.pages)).toEqual([["people/Titled.md"], [pages[1]!.relPath]]);
  });
});
