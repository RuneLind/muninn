/**
 * `.efforts.json` (plan `muninn-wiki-rail-tabs`, slice 5): the strict schema
 * against the cases file the publisher shares, the build from a map and a
 * placed earlier list, the days (an Oslo day, kept by a writer with no worked
 * times), `writeEffortsFile` on a real directory, and the route body joined as
 * the pod's browser joins it.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, statSync } from "node:fs";
import { readFile, rm, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { testTempDir } from "../../test/temp-dir.ts";
import { isWikiWriteArtifact } from "../lockfile.ts";
import { EARLIER_COPY_FILE, EARLIER_FILE, readFileState, serializeEarlierList, type EarlierList } from "./earlier.ts";
import { buildEffortsFile, EFFORTS_FILE, effortsFileSchema, effortsGetBody, parseEffortsFile, serializeEffortsFile } from "./efforts-file.ts";
import { osloDay } from "./ids.ts";
import { joinWorkMap } from "./join.ts";
import { WORK_MAP_VERSION, type WorkMap } from "./schema.ts";
import { WORK_MAP_FILE, writeEffortsFile } from "./write.ts";

const CASES = JSON.parse(await Bun.file(path.join(import.meta.dir, "efforts-file.cases.json")).text()) as {
  $comment: string[];
  version: number;
  parse: { name: string; file?: unknown; text?: string; parses: boolean; refusedAt?: string }[];
  built: { name: string; group: string; kind?: "fjern"; input: Record<string, unknown>; output?: unknown; copyKept?: boolean }[];
  check: { name: string; group: string; input: { file: unknown }; refusedBy: string | null }[];
};

const parses = (v: unknown) => parseEffortsFile(typeof v === "string" ? v : JSON.stringify(v)) !== null;

/** Where the schema refuses a text, in the file's `refusedAt` form: the key
 *  path joined with dots, ending in the key for an unknown key, `""` for the
 *  root, `(json)` for no JSON. Empty when the text parses. */
function refusedAt(text: string): string[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return ["(json)"];
  }
  const r = effortsFileSchema.safeParse(value);
  if (r.success) return [];
  return r.error.issues.flatMap((i) => (i.code === "unrecognized_keys" ? i.keys.map((k) => [...i.path, k].join(".")) : [i.path.join(".")]));
}

const count = <T>(xs: T[], f: (x: T) => unknown) => xs.filter(f).length;

describe("efforts-file.cases.json", () => {
  // Exact counts, sets and key order, on purpose: a new copy from the publisher
  // fails here until someone has read the new cases. Then re-count and update
  // these numbers, the title, and the 87 and the 2 further down.
  test("holds 29 parse, 36 built and 11 check cases, in the groups, kinds and rules it names", () => {
    expect(Object.keys(CASES)).toEqual(["$comment", "version", "parse", "built", "check"]);
    expect(CASES.version).toBe(1);

    expect(CASES.parse.length).toBe(29);
    expect(count(CASES.parse, (c) => c.parses)).toBe(4);
    expect(count(CASES.parse, (c) => c.text !== undefined)).toBe(2);
    // refusedAt is on every refused case and on no other.
    expect(CASES.parse.filter((c) => (typeof c.refusedAt === "string") === c.parses).map((c) => c.name)).toEqual([]);

    expect(CASES.built.length).toBe(36);
    expect(count(CASES.built, (c) => c.group === "core")).toBe(27);
    expect(count(CASES.built, (c) => c.group === "o2-step-3")).toBe(9);
    expect(new Set(CASES.built.map((c) => c.kind))).toEqual(new Set([undefined, "fjern"]));
    expect(count(CASES.built, (c) => c.kind === "fjern")).toBe(6);
    // copyKept: one --fjern case whose bucket copy does not parse; it has no output.
    const kept = CASES.built.filter((c) => "copyKept" in c);
    expect(kept.map((c) => [c.kind, c.copyKept, "output" in c, typeof c.input.bucketCopyText])).toEqual([["fjern", true, false, "string"]]);
    expect(count(CASES.built, (c) => !("output" in c))).toBe(1);
    // A page whose own object name has a scanner finding is a built-file case.
    expect(CASES.built.some((c) => Array.isArray(c.input.scannerFindings) && (c.input.scannerFindings as unknown[]).length > 0)).toBe(true);

    expect(CASES.check.length).toBe(11);
    expect(count(CASES.check, (c) => c.group === "core")).toBe(9);
    expect(count(CASES.check, (c) => c.group === "o2-step-3")).toBe(2);
    expect(new Set([...CASES.built, ...CASES.check].map((c) => c.group))).toEqual(new Set(["core", "o2-step-3"]));
    expect(new Set(CASES.check.map((c) => c.refusedBy))).toEqual(new Set([null, "page-in-set", "reference-in-file", "group-has-page", "edge-in-group", "known-to-bucket"]));
  });

  for (const c of CASES.parse) {
    test(`parse: ${c.name} → ${c.parses ? "parses" : `refused at ${JSON.stringify(c.refusedAt)}`}`, () => {
      const text = c.text ?? JSON.stringify(c.file);
      expect(parses(text)).toBe(c.parses);
      // The set of paths: two issues at one path are still one refusal there.
      expect([...new Set(refusedAt(text))]).toEqual(c.parses ? [] : [c.refusedAt!]);
    });
  }

  test("every built file, every local file and copy of a built case, and every check file parses", () => {
    const refused: string[] = [];
    let checked = 0;
    for (const c of CASES.built) {
      for (const [what, v] of [["output", c.output], ["local", c.input.local], ["bucketCopy", c.input.bucketCopy]] as const) {
        if (v === null || v === undefined) continue;
        checked++;
        if (!parses(v)) refused.push(`${c.name}: ${what}`);
      }
    }
    for (const c of CASES.check) {
      checked++;
      if (!parses(c.input.file)) refused.push(`${c.name}: file`);
    }
    expect(refused).toEqual([]);
    // 76 files of the built cases and 11 check files: every case is in the loops.
    expect(checked).toBe(87);
  });

  test("a bucket copy given as text is one that does not parse", () => {
    const texts = CASES.built.flatMap((c) => (typeof c.input.bucketCopyText === "string" ? [c.input.bucketCopyText] : []));
    expect(texts.length).toBe(2);
    for (const t of texts) expect(parses(t)).toBe(false);
  });
});

// ── The build ─────────────────────────────────────────────────────────────

const RUN = Date.UTC(2026, 0, 1, 6, 0, 0);
const effort = (id: string, pages: WorkMap["efforts"][number]["pages"], over: Partial<WorkMap["efforts"][number]> = {}): WorkMap["efforts"][number] => ({
  id, name: `${id} work`, aliases: ["an alias"], oneLine: "one line ⟦plans/x.mdx⟧", state: "active", pages,
  why: "why", confidence: 0.8, next: "next step", related: [{ id: "other", why: "because" }],
  daily: [{ day: "2025-12-30", commits: 3, sessions: 1 }], ...over,
});
const MAP: WorkMap = {
  version: WORK_MAP_VERSION, wiki: "w", runAtMs: RUN, model: "m",
  coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 14, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
  summary: "summary", needsYou: [{ title: "t", kind: "decision", why: "", action: "", pages: [], effort: "beta" }], themes: [{ name: "Theme", efforts: ["beta"] }],
  efforts: [
    effort("beta", [{ id: "plans/beta.mdx", role: "plan" }, { id: "plans/beta-a.mdx", role: "report", derivedFrom: "plans/beta.mdx" }], { parent: "alpha" }),
    effort("alpha", [{ id: "plans/alpha.mdx", role: "plan" }]),
    // A second effort with a used id is left out, as the join leaves it out.
    effort("alpha", [{ id: "plans/dupe.mdx", role: "plan" }]),
  ],
  loose: [],
};
const LIST: EarlierList = {
  version: 1,
  placed: "2026-01-02",
  entries: [
    { id: "gamma", name: "Gamma work", state: "shipped", oneLine: "old line", series: "gamma", pages: [{ id: "archive/gamma.mdx", role: "plan", source: "map" }, { id: "archive/gamma-b.mdx", role: "report", source: "series" }, { id: "archive/gone.mdx", role: "report", source: "map" }] },
    { id: "beta", name: "Beta work", state: "active", oneLine: "", pages: [{ id: "plans/old-beta.mdx", role: "report", source: "map" }] },
  ],
  edges: [
    // Both in the entry: kept. A source in another effort, or a page that left the entry: left out.
    { id: "gamma", from: [["archive/gamma-b.mdx", "archive/gamma.mdx"], ["archive/gamma.mdx", "plans/alpha.mdx"], ["plans/left.mdx", "archive/gamma.mdx"]] },
    // A living effort's map edges with no entry page: no record.
    { id: "alpha", from: [["plans/x.mdx", "plans/alpha.mdx"]] },
    { id: "beta", from: [["plans/beta-a.mdx", "plans/beta.mdx"]] },
  ],
};
// 23:30 UTC on 2025-11-19 is 00:30 on 2025-11-20 in Oslo.
const NEAR_MIDNIGHT = Date.UTC(2025, 10, 19, 23, 30);
const PAGES = [
  { relPath: "archive/gamma.mdx", gitTouchedMs: Date.UTC(2025, 9, 1, 12) },
  { relPath: "archive/gamma-b.mdx", gitTouchedMs: Date.UTC(2025, 9, 2, 12), workedMs: NEAR_MIDNIGHT },
  { relPath: "plans/old-beta.mdx", gitTouchedMs: Date.UTC(2025, 8, 30, 22, 30) },
];

describe("buildEffortsFile", () => {
  test("the map and the list without prose, in id and path order, edges inside their entry only", () => {
    const file = buildEffortsFile(MAP, LIST, PAGES, { worked: true, previous: null });
    expect(file).toEqual({
      version: 1,
      runAtMs: RUN,
      placed: "2026-01-02",
      efforts: [
        { id: "alpha", name: "alpha work", state: "active", pages: [{ id: "plans/alpha.mdx", role: "plan" }] },
        { id: "beta", name: "beta work", state: "active", parent: "alpha", pages: [{ id: "plans/beta-a.mdx", role: "report", derivedFrom: "plans/beta.mdx" }, { id: "plans/beta.mdx", role: "plan" }] },
      ],
      earlier: {
        entries: [
          { id: "beta", name: "Beta work", state: "active", lastWork: "2025-10-01", pages: [{ id: "plans/old-beta.mdx", role: "report", source: "map" }] },
          {
            id: "gamma", name: "Gamma work", state: "shipped", lastWork: "2025-11-20",
            pages: [{ id: "archive/gamma-b.mdx", role: "report", source: "series" }, { id: "archive/gamma.mdx", role: "plan", source: "map" }, { id: "archive/gone.mdx", role: "report", source: "map" }],
          },
        ],
        edges: [{ id: "gamma", from: [["archive/gamma-b.mdx", "archive/gamma.mdx"]] }],
      },
    });
    // The text holds no prose, activity, confidence, theme or needs-you.
    const text = serializeEffortsFile(file);
    for (const word of ["one line", "next step", "why", "because", "an alias", "confidence", "daily", "Theme", "old line", "\"series\":"]) expect(text).not.toContain(word);
    expect(parseEffortsFile(text)).toEqual(file);
  });

  test("lastWork is the Oslo day of the newest worked time, a time near midnight UTC included; git when none was worked on", () => {
    const file = buildEffortsFile(MAP, LIST, PAGES, { worked: true, previous: null });
    const gamma = file.earlier.entries.find((e) => e.id === "gamma")!;
    expect(new Date(NEAR_MIDNIGHT).toISOString().slice(0, 10)).toBe("2025-11-19");
    expect(gamma.lastWork).toBe("2025-11-20");
    // plans/old-beta.mdx: git only, 22:30 UTC on 2025-09-30 is 00:30 on 2025-10-01 in Oslo.
    expect(file.earlier.entries.find((e) => e.id === "beta")!.lastWork).toBe("2025-10-01");
  });

  test("a writer with no worked times keeps the days the file has and gives a new entry its git day", () => {
    const previous = buildEffortsFile(MAP, LIST, PAGES, { worked: true, previous: null });
    const list: EarlierList = { ...LIST, entries: [...LIST.entries, { id: "delta", name: "Delta", state: "quiet", oneLine: "", pages: [{ id: "archive/delta.mdx", role: "report", source: "map" }] }] };
    const pages = [...PAGES, { relPath: "archive/delta.mdx", gitTouchedMs: Date.UTC(2025, 5, 30, 23, 15), workedMs: Date.UTC(2025, 6, 9, 12) }];
    const file = buildEffortsFile(MAP, list, pages, { worked: false, previous });
    const days = Object.fromEntries(file.earlier.entries.map((e) => [e.id, e.lastWork]));
    // gamma keeps the worked day, though its git day is 2025-10-02; delta takes
    // its git day (23:15 UTC on 2025-06-30 is 2025-07-01 in Oslo), not the worked one.
    expect(days).toEqual({ beta: "2025-10-01", gamma: "2025-11-20", delta: "2025-07-01" });
    // With worked times again, the day follows them.
    expect(buildEffortsFile(MAP, list, pages, { worked: true, previous: file }).earlier.entries.find((e) => e.id === "delta")!.lastWork).toBe("2025-07-09");
  });

  test("an entry with no dated page has no lastWork; a list with no mark is refused", () => {
    const file = buildEffortsFile(MAP, LIST, [], { worked: true, previous: null });
    expect(file.earlier.entries.every((e) => e.lastWork === undefined)).toBe(true);
    expect(parseEffortsFile(serializeEffortsFile(file))).not.toBeNull();
    expect(() => buildEffortsFile(MAP, { ...LIST, placed: undefined }, PAGES, { worked: true, previous: null })).toThrow();
  });

  test("the same map, list and days give the same bytes, whatever order they came in", () => {
    const a = serializeEffortsFile(buildEffortsFile(MAP, LIST, PAGES, { worked: true, previous: null }));
    const shuffled: EarlierList = { ...LIST, entries: [...LIST.entries].reverse().map((e) => ({ ...e, pages: [...e.pages].reverse() })), edges: [...LIST.edges].reverse() };
    const map = { ...MAP, efforts: [MAP.efforts[1]!, MAP.efforts[0]!, MAP.efforts[2]!].map((e) => ({ ...e, pages: [...e.pages].reverse() })) };
    expect(serializeEffortsFile(buildEffortsFile(map, shuffled, [...PAGES].reverse(), { worked: true, previous: null }))).toBe(a);
    // Several edges records, each with several pairs, in two arrival orders.
    const entry = (id: string): EarlierList["entries"][number] => ({
      id, name: id, state: "shipped", oneLine: "",
      pages: ["a", "b", "c", "d"].map((p) => ({ id: `archive/${id}-${p}.mdx`, role: "report" as const, source: "map" as const })),
    });
    const pairs = (id: string): [string, string][] => ["b", "c", "d"].map((p) => [`archive/${id}-${p}.mdx`, `archive/${id}-a.mdx`]);
    const many: EarlierList = { ...LIST, entries: ["eta", "theta", "zeta"].map(entry), edges: ["eta", "theta", "zeta"].map((id) => ({ id, from: pairs(id) })) };
    const manyMixed: EarlierList = {
      ...many,
      edges: [many.edges[2]!, many.edges[0]!, many.edges[1]!].map((r, i) => ({ ...r, from: i === 1 ? [r.from[1]!, r.from[2]!, r.from[0]!] : [...r.from].reverse() })),
    };
    const sorted = buildEffortsFile(MAP, many, PAGES, { worked: true, previous: null });
    expect(sorted.earlier.edges.map((r) => [r.id, r.from.map(([page]) => page.slice(-6))])).toEqual(
      ["eta", "theta", "zeta"].map((id) => [id, ["-b.mdx", "-c.mdx", "-d.mdx"]]),
    );
    expect(serializeEffortsFile(buildEffortsFile(MAP, manyMixed, PAGES, { worked: true, previous: null }))).toBe(serializeEffortsFile(sorted));
  });
});

describe("the route's body, joined as the pod's browser joins it", () => {
  test("no prose, no activity; an earlier effort with undated pages takes its lastWork day, read back as the same Oslo day", () => {
    const file = buildEffortsFile(MAP, LIST, PAGES, { worked: true, previous: null });
    const body = effortsGetBody("w", file, 123);
    expect(body.organizable).toBe(false);
    expect(body.earlierAt).toBe(123);
    expect(body.map.efforts.every((e) => e.oneLine === "" && e.why === "" && e.next === "" && e.confidence === 0 && e.daily.length === 0 && e.related.length === 0)).toBe(true);
    expect(body.map.needsYou).toEqual([]);
    expect(body.earlier.entries.every((e) => e.oneLine === "")).toBe(true);
    // The pod's listing: upload times only, no git or worked time.
    const pod = ["plans/alpha.mdx", "plans/beta.mdx", "plans/beta-a.mdx", "archive/gamma.mdx", "archive/gamma-b.mdx", "plans/old-beta.mdx"].map((relPath) => ({ relPath, mtimeMs: RUN + 1 }));
    const joined = joinWorkMap(body.map, pod, RUN + 2, body.earlier);
    const gamma = joined.earlier!.find((e) => e.id === "gamma")!;
    expect(osloDay(gamma.lastWorkMs)).toBe("2025-11-20");
    expect(gamma.pages.find((p) => p.id === "archive/gamma-b.mdx")!.derivedFrom).toBe("archive/gamma.mdx");
    // beta's entry is its «Earlier in this effort»; its map edge is drawn.
    expect(joined.efforts.find((e) => e.id === "beta")!.earlierPages!.map((p) => p.id)).toEqual(["plans/old-beta.mdx"]);
    expect(joined.efforts.find((e) => e.id === "beta")!.pages.find((p) => p.id === "plans/beta-a.mdx")!.derivedFrom).toBe("plans/beta.mdx");
    // A listing with a git time keeps the join's own day.
    const dated = pod.map((p) => (p.relPath === "archive/gamma.mdx" ? { ...p, gitTouchedMs: Date.UTC(2025, 11, 24, 12) } : p));
    expect(osloDay(joinWorkMap(body.map, dated, RUN + 2, body.earlier).earlier!.find((e) => e.id === "gamma")!.lastWorkMs)).toBe("2025-12-24");
  });
});

// ── The write ─────────────────────────────────────────────────────────────

let root = "";
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

const OPEN = { isReadonly: () => false, isReadonlyRoot: () => false };
const write = (pages = PAGES, worked = true) => writeEffortsFile({ wikiDir: root, pages, worked, ...OPEN });
const effortsPath = () => path.join(root, EFFORTS_FILE);

async function wiki(list: EarlierList | null, map: unknown = MAP): Promise<void> {
  root = await testTempDir("muninn-efforts-write-");
  if (map !== null) await writeFile(path.join(root, WORK_MAP_FILE), JSON.stringify(map));
  if (list) await writeFile(path.join(root, EARLIER_FILE), serializeEarlierList(list));
}

describe("writeEffortsFile", () => {
  test("a placed list: written; the same again leaves the bytes and the mtime; no temp file is left", async () => {
    await wiki(LIST);
    expect(await write()).toEqual({ outcome: "written" });
    const text = await readFile(effortsPath(), "utf8");
    expect(parseEffortsFile(text)).toEqual(buildEffortsFile(MAP, LIST, PAGES, { worked: true, previous: null }));
    await utimes(effortsPath(), 1000, 1000);
    const before = statSync(effortsPath()).mtimeMs;
    expect(await write()).toEqual({ outcome: "noop" });
    expect(statSync(effortsPath()).mtimeMs).toBe(before);
    expect(await readFile(effortsPath(), "utf8")).toBe(text);
    expect(readdirSync(root).filter((f) => f.startsWith(".efforts.json."))).toEqual([]);
  });

  test("no mark: nothing is written, and a file that is there is removed", async () => {
    await wiki({ ...LIST, placed: undefined });
    expect(await write()).toEqual({ outcome: "noop" });
    expect(existsSync(effortsPath())).toBe(false);
    await writeFile(effortsPath(), "{}");
    expect(await write()).toEqual({ outcome: "removed" });
    expect(existsSync(effortsPath())).toBe(false);
  });

  test("an areas map, and no map, remove the file; a map that does not parse leaves it", async () => {
    await wiki(LIST, { version: 1, kind: "areas", runAtMs: 1, windows: { logDays: 45, jiraDays: 60 }, workWiki: { name: "w", runAtMs: 1 }, snapshotAt: "2026-01-01T06:00:00Z", areas: [], wholeWiki: [], unplaced: [], pageJira: {}, warnings: [] });
    await writeFile(effortsPath(), "{}");
    expect(await write()).toEqual({ outcome: "removed" });
    await rm(path.join(root, WORK_MAP_FILE));
    await writeFile(effortsPath(), "{}");
    expect(await write()).toEqual({ outcome: "removed" });
    await writeFile(path.join(root, WORK_MAP_FILE), "{ not json");
    await writeFile(effortsPath(), "kept");
    expect((await write()).outcome).toBe("error");
    expect(await readFile(effortsPath(), "utf8")).toBe("kept");
  });

  test("a map that cannot be read (not one that does not parse) keeps the file as it is", async () => {
    await wiki(LIST);
    await writeFile(effortsPath(), "kept");
    const unreadableMap = async (abs: string) =>
      abs.endsWith(WORK_MAP_FILE) ? { kind: "error" as const, reason: "EACCES: permission denied" } : readFileState(abs);
    const out = await writeEffortsFile({ wikiDir: root, pages: PAGES, worked: true, ...OPEN, readFile: unreadableMap });
    expect(out.outcome).toBe("error");
    expect(await readFile(effortsPath(), "utf8")).toBe("kept");
  });

  test("an earlier list that does not parse, with no copy, keeps the file as it is", async () => {
    await wiki(null);
    await writeFile(path.join(root, EARLIER_FILE), "{ not json");
    await writeFile(effortsPath(), "kept");
    expect(existsSync(path.join(root, EARLIER_COPY_FILE))).toBe(false);
    expect((await write()).outcome).toBe("error");
    expect(await readFile(effortsPath(), "utf8")).toBe("kept");
  });

  test("a writer with no worked times keeps the file's days (D37)", async () => {
    await wiki(LIST);
    await write();
    expect((await write(PAGES.map(({ relPath, gitTouchedMs }) => ({ relPath, gitTouchedMs })), false)).outcome).toBe("noop");
    expect(parseEffortsFile(await readFile(effortsPath(), "utf8"))!.earlier.entries.find((e) => e.id === "gamma")!.lastWork).toBe("2025-11-20");
  });

  test("refused on a readonly instance or root, before anything is read", async () => {
    let reads = 0;
    const base = { wikiDir: "/nowhere", pages: [], worked: true, readFile: async () => (reads++, { kind: "missing" as const }) };
    expect((await writeEffortsFile({ ...base, isReadonly: () => true })).outcome).toBe("forbidden");
    expect((await writeEffortsFile({ ...base, isReadonly: () => false, isReadonlyRoot: () => true })).outcome).toBe("forbidden");
    expect(reads).toBe(0);
  });

  test("the temp file's name is a write artifact; the file itself is not", () => {
    expect(isWikiWriteArtifact(".efforts.json.123.0f0e2c1a-5b8e-4c33-9a51-2d8f1e7c9b10.tmp")).toBe(true);
    expect(isWikiWriteArtifact(EFFORTS_FILE)).toBe(false);
  });
});
