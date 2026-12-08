/**
 * The work-thread grouping model (`wiki-work-groups.ts`), over synthetic
 * threads and evidence. The preference parser has its own file.
 */

import { describe, expect, test } from "bun:test";
import {
  groupWorkThreads,
  orderWorkUnits,
  projectSessionCards,
  projectWorkGroups,
  readWorkEvidence,
  workGroupingInstant,
  workSessionCards,
  workUnitsFromThreads,
  type WorkGrouping,
  type WorkStopAvailability,
  type WorkGroupingInput,
} from "./wiki-work-groups.ts";
import type { WorkGroupEvidenceToggles } from "./wiki-work-group-prefs.ts";
import { openThreadCards, railInputFor } from "./wiki-rail-input.ts";
import type { RailThreadCard } from "./wiki-recents.ts";
import { DEFAULT_ACTIVITY_WEIGHTS } from "./wiki-activity-rank.ts";
import { threadScore } from "../../../wiki/work-focus.ts";
import type { WikiFilters, WikiListing } from "./wiki-filter.ts";
import { WORK_EVIDENCE_VERSION, type IndexWork, type WorkContribution, type WorkEvidence, type WorkThread } from "../../../wiki/work-focus.ts";

const NOW = Date.UTC(2026, 9, 17, 20, 0);
const HOUR = 3_600_000;
const ALL: WorkGroupEvidenceToggles = { series: true, related: true, issue: true };
const NONE: WorkGroupEvidenceToggles = { series: false, related: false, issue: false };
const INERT: WikiFilters = { q: "", domain: "", folder: "", type: "", tag: "", status: "", followups: "", waiting: "", project: "", jira: "" };

interface PageSpec {
  /** Focus edits of the page's one event: the knob for a thread's score. */
  edits?: number;
  series?: string;
  seriesLabel?: string;
  project?: string;
  backlinkCount?: number;
  movesYou?: number;
  title?: string;
  /** When the page's one focus event happened. Default `NOW - 2h`. */
  atMs?: number;
}

function page(relPath: string, s: PageSpec = {}): WikiListing {
  const edits = s.edits ?? 3;
  const at = s.atMs ?? NOW - 2 * HOUR;
  return {
    relPath,
    name: relPath.slice(relPath.lastIndexOf("/") + 1).replace(/\.[^.]+$/, ""),
    title: s.title ?? relPath,
    type: "plan",
    domain: "ai",
    tags: [],
    aliases: [],
    linkCount: 0,
    backlinkCount: s.backlinkCount ?? 0,
    gitCreatedMs: NOW - 40 * 24 * HOUR,
    ...(s.series ? { series: s.series } : {}),
    ...(s.seriesLabel ? { seriesLabel: s.seriesLabel } : {}),
    ...(s.project ? { project: s.project } : {}),
    ...(s.movesYou ? { movesYou: s.movesYou } : {}),
    work: { sinceMs: NOW - 8 * 24 * HOUR, state: "F", focusMs: at, events: [[at, edits, "focus"]] },
  } as WikiListing;
}

let sessionSeq = 0;
function thread(key: string, pages: string[], over: Partial<WorkThread> = {}): WorkThread {
  sessionSeq++;
  return {
    key,
    pages,
    touched: [],
    sessions: [{ id: `s${sessionSeq}`, provider: "claude", first: NOW - 5 * HOUR, last: NOW - 2 * HOUR, title: `session ${sessionSeq}` }],
    ...over,
  };
}

interface EvidenceSpec {
  related?: [string, string][];
  issues?: [string, string, string][];
  relationsReasons?: WorkEvidence["relations"]["reasons"];
  contributionsReasons?: WorkEvidence["contributions"]["reasons"];
  cut?: string[];
  rows?: WorkContribution[];
}

/** Evidence the way `buildWorkEvidence` derives it: series and projects off
 *  the focus pages' listing fields. */
function evidenceFor(pages: readonly WikiListing[], threads: readonly WorkThread[], spec: EvidenceSpec = {}): WorkEvidence {
  const focus = new Set(threads.flatMap((t) => t.pages));
  const series: Record<string, string> = {};
  const projects: Record<string, string> = {};
  for (const p of pages) {
    if (!focus.has(p.relPath)) continue;
    if (p.series) series[p.relPath] = p.series.trim().toLowerCase();
    if (p.project) projects[p.relPath] = p.project;
  }
  const relReasons = spec.relationsReasons ?? [];
  const conReasons = spec.contributionsReasons ?? [];
  return {
    version: WORK_EVIDENCE_VERSION,
    threads: { candidates: threads.length, shipped: threads.length },
    relations: {
      complete: relReasons.length === 0,
      reasons: relReasons,
      series,
      projects,
      related: spec.related ?? [],
      issues: spec.issues ?? [],
      ambiguousIssues: [],
      relatedSkipped: { skipped: 0, ambiguous: 0 },
    },
    contributions: { complete: conReasons.length === 0, reasons: conReasons, cut: spec.cut ?? [], rows: spec.rows ?? [] },
  };
}

function work(pages: readonly WikiListing[], threads: WorkThread[], spec?: EvidenceSpec): IndexWork {
  return { asOfMs: NOW - HOUR, sinceMs: NOW - 8 * 24 * HOUR, threads, evidence: evidenceFor(pages, threads, spec) };
}

function run(w: IndexWork | null, allPages: WikiListing[], over: Partial<WorkGroupingInput> = {}): WorkGrouping {
  return groupWorkThreads({ work: w, allPages, now: NOW, stop: "related", toggles: ALL, ...over });
}

/** The cards as `[foldKey, child keys]` — the membership a test compares. */
const shape = (g: WorkGrouping) => g.groups.map((x) => [x.foldKey, x.children.map((c) => c.key)]);
const childKeys = (g: WorkGrouping) => g.groups.map((x) => x.children.map((c) => c.key));

// ── A fixture with one witness per kind ─────────────────────────────────────
//
// Scores descend a > b > c > d > e (edits 40, 30, 20, 10, 5). `a` anchors.
//  - b shares series `alpha` with a
//  - c has a related: entry to a
//  - d names an issue a owns
//  - e shares only a project with a

function kinds() {
  const pages = [
    page("plans/a.md", { edits: 40, series: "alpha", seriesLabel: "Alpha work", project: "muninn", title: "A plan — long" }),
    page("plans/b.md", { edits: 30, series: "Alpha", project: "other" }),
    page("plans/c.md", { edits: 20, project: "other" }),
    page("plans/d.md", { edits: 10 }),
    page("plans/e.md", { edits: 5, project: "muninn" }),
  ];
  const threads = ["a", "b", "c", "d", "e"].map((k) => thread(`plans/${k}.md`, [`plans/${k}.md`]));
  const w = work(pages, threads, {
    related: [["plans/c.md", "plans/a.md"]],
    issues: [["KEY-1", "plans/a.md", "plans/d.md"]],
  });
  return { pages, threads, w };
}

describe("order (D16)", () => {
  test("score first, then the server's index, then key — never key before index", () => {
    // Equal scores; the server shipped z before a.
    const pages = [page("p/z.md"), page("p/a.md")];
    const threads = [thread("p/z.md", ["p/z.md"]), thread("p/a.md", ["p/a.md"])];
    expect(childKeys(run(work(pages, threads), pages, { stop: "threads" }))).toEqual([["p/z.md"], ["p/a.md"]]);
    const byRel = new Map(pages.map((p) => [p.relPath, p]));
    expect(orderWorkUnits(workUnitsFromThreads(threads), byRel, NOW).map((x) => x.unit.key)).toEqual(["p/z.md", "p/a.md"]);
  });

  test("a higher score wins over the index", () => {
    const pages = [page("p/z.md", { edits: 1 }), page("p/a.md", { edits: 9 })];
    const threads = [thread("p/z.md", ["p/z.md"]), thread("p/a.md", ["p/a.md"])];
    expect(childKeys(run(work(pages, threads), pages, { stop: "threads" }))).toEqual([["p/a.md"], ["p/z.md"]]);
  });

  test("the same listing at two instants after asOfMs groups the same", () => {
    const { pages, w } = kinds();
    const a = run(w, pages, { now: NOW });
    const b = run(w, pages, { now: NOW + 3 * 24 * HOUR });
    expect(shape(b)).toEqual(shape(a));
    expect(b.groups.map((x) => x.name)).toEqual(a.groups.map((x) => x.name));
  });

  test("an instant before asOfMs scores at asOfMs", () => {
    expect(workGroupingInstant(NOW - 5 * HOUR, NOW - HOUR)).toBe(NOW - HOUR);
    expect(workGroupingInstant(NOW, NOW - HOUR)).toBe(NOW);
    expect(workGroupingInstant(NOW, undefined)).toBe(NOW);
  });

  test("Threads keeps openThreadCards' order and pin", () => {
    const { pages, w } = kinds();
    const today = openThreadCards(w.threads, pages, INERT, [], "plans/d.md", NOW).map((c) => c.key);
    const g = run(w, pages, { stop: "threads", pin: "plans/d.md" });
    expect(g.groups.map((x) => x.anchorKey)).toEqual(today);
  });
  test("a client clock behind asOfMs: the rail and the model score at asOfMs, in the server's order", () => {
    // At NOW, a's event (NOW+9h) clamps to age 0 and b's larger one wins; at
    // asOfMs, a is 1h old and b 10h, so a wins — the server's order.
    const asOf = NOW + 10 * HOUR;
    const pages = [
      page("p/a.md", { edits: 3, atMs: NOW + 9 * HOUR }),
      page("p/b.md", { edits: 3.3, atMs: NOW }),
      page("p/c1.md", { edits: 1, atMs: NOW + 9 * HOUR, title: "C one" }),
      page("p/c2.md", { edits: 1.1, atMs: NOW, title: "C two" }),
    ];
    // Two sessions on c: a section of one-session threads hides (P2).
    const two = [0, 1].map((i) => ({ id: `c-${i}`, provider: "claude", first: NOW - (5 + i) * HOUR, last: NOW - (2 + i) * HOUR, title: `c ${i}` }));
    const threads = [thread("p/a.md", ["p/a.md"]), thread("p/b.md", ["p/b.md"]), thread("p/c1.md", ["p/c1.md", "p/c2.md"], { sessions: two })];
    const workOf = (rel: string) => pages.find((p) => p.relPath === rel)?.work;
    const scores = (at: number) => threads.map((t) => threadScore(t, workOf, at));
    expect(scores(asOf)[0]!).toBeGreaterThan(scores(asOf)[1]!);
    expect(scores(NOW)[0]!).toBeLessThan(scores(NOW)[1]!);
    const w: IndexWork = { ...work(pages, threads), asOfMs: asOf };
    const input = railInputFor(
      { allPages: pages, projects: {}, activityWeights: DEFAULT_ACTIVITY_WEIGHTS, workedGate: null, work: w },
      { mode: "updated", now: NOW, filters: INERT, showRetired: false, familiesOn: false, pins: [], openFolds: [] },
    );
    const rail = (input.threads as RailThreadCard[]).map((c) => [c.key, c.name, c.focus.map((p) => p.relPath)]);
    expect(rail).toEqual([
      ["p/a.md", "p/a.md", ["p/a.md"]],
      ["p/b.md", "p/b.md", ["p/b.md"]],
      ["p/c1.md", "C one", ["p/c1.md", "p/c2.md"]],
    ]);
    const g = run(w, pages, { stop: "threads" });
    expect(g.groups.map((x) => [x.anchorKey, x.name, x.children[0]!.owned.map((p) => p.relPath)])).toEqual(rail);
  });
});

// ── A malformed evidence part ───────────────────────────────────────────────

/** The kinds fixture with its evidence block edited after `evidenceFor`. */
function edited(edit: (ev: Record<string, any>) => void) {
  const { pages, threads } = kinds();
  const w = work(pages, threads, {
    related: [["plans/c.md", "plans/a.md"]],
    issues: [["KEY-1", "plans/a.md", "plans/d.md"]],
    rows: [[`claude-code:${threads[0]!.sessions[0]!.id}`, "plans/a.md", "plans/a.md", "focus", 3, NOW - 5 * HOUR, NOW - 2 * HOUR]],
  });
  const ev = structuredClone(w.evidence) as unknown as Record<string, any>;
  edit(ev);
  return { pages, clean: w, w: { ...w, evidence: ev as unknown as WorkEvidence } };
}

const UNREADABLE: WorkStopAvailability = { available: false, reasons: ["evidence-unreadable"] };
const splits = (g: WorkGrouping) => g.groups.flatMap((x) => x.children).map((c) => c.sessions);

describe("a malformed evidence part", () => {
  test.each([
    ["related: null", (ev: Record<string, any>) => (ev.relations.related = null)],
    ["related: an object", (ev: Record<string, any>) => (ev.relations.related = { x: 1 })],
    ["issues: a short tuple", (ev: Record<string, any>) => (ev.relations.issues = [["KEY-1", "plans/a.md"]])],
    ["related: one bad entry among good ones", (ev: Record<string, any>) => ev.relations.related.push(["plans/a.md", 3])],
    ["series: a non-string value", (ev: Record<string, any>) => (ev.relations.series["plans/a.md"] = 7)],
    ["projects: absent", (ev: Record<string, any>) => delete ev.relations.projects],
    ["complete: not a boolean", (ev: Record<string, any>) => (ev.relations.complete = "yes")],
    ["incomplete with no reason", (ev: Record<string, any>) => (ev.relations.complete = false)],
    ["relations: not an object", (ev: Record<string, any>) => (ev.relations = [])],
    ["related: a three-entry tuple", (ev: Record<string, any>) => ev.relations.related.push(["plans/a.md", "plans/b.md", "plans/c.md"])],
    ["reasons: a non-string reason", (ev: Record<string, any>) => Object.assign(ev.relations, { complete: false, reasons: [3] })],
  ])("relations %s: Threads with evidence-unreadable, Sessions untouched", (_, edit) => {
    const { pages, w } = edited(edit);
    const g = run(w, pages, { toggles: { ...ALL, series: false } });
    expect(g.stop).toBe("threads");
    expect(g.toggles).toEqual({ ...ALL, series: false });
    expect(g.availability.related).toEqual(UNREADABLE);
    expect(g.availability.areas).toEqual(UNREADABLE);
    expect(g.availability.sessions).toEqual({ available: true, reasons: [] });
    expect(run(w, pages, { stop: "sessions" }).sessions.map((c) => c.ref)).toHaveLength(1);
  });

  test.each([
    ["rows: a string", (ev: Record<string, any>) => (ev.contributions.rows = "x")],
    ["a row of six", (ev: Record<string, any>) => ev.contributions.rows[0].pop()],
    ["a row of eight", (ev: Record<string, any>) => ev.contributions.rows[0].push(0)],
    ["a row with a non-numeric time", (ev: Record<string, any>) => (ev.contributions.rows[0][6] = "late")],
    ["a row of an unknown kind", (ev: Record<string, any>) => (ev.contributions.rows[0][3] = "pass")],
    ["a ref without a provider prefix", (ev: Record<string, any>) => (ev.contributions.rows[0][0] = ev.contributions.rows[0][0].replace(":", ""))],
    ["a ref no shipped thread session holds", (ev: Record<string, any>) => (ev.contributions.rows[0][0] = "claude-code:nobody")],
    ["a ref only another thread holds", (ev: Record<string, any>) => (ev.contributions.rows[0][2] = "plans/b.md")],
    ["cut: not an array", (ev: Record<string, any>) => (ev.contributions.cut = "plans/b.md")],
    ["a row of a cut thread", (ev: Record<string, any>) => Object.assign(ev.contributions, { complete: false, reasons: ["contributions-cap"], cut: ["plans/a.md"] })],
    ["a cut without the cap reason", (ev: Record<string, any>) => (ev.contributions.cut = ["plans/b.md"])],
    ["contributions: absent", (ev: Record<string, any>) => delete ev.contributions],
    ["a row with a numeric page", (ev: Record<string, any>) => (ev.contributions.rows[0][1] = 3)],
    ["a row with non-numeric edits", (ev: Record<string, any>) => (ev.contributions.rows[0][4] = "many")],
    ["cut: a non-string entry", (ev: Record<string, any>) => Object.assign(ev.contributions, { complete: false, reasons: ["contributions-cap"], cut: [3] })],
  ])("contributions %s: grouping stays, Sessions and every split unavailable", (_, edit) => {
    const { pages, w } = edited(edit);
    const g = run(w, pages);
    expect(g.stop).toBe("related");
    expect(g.availability.related).toEqual({ available: true, reasons: [] });
    expect(g.availability.sessions).toEqual(UNREADABLE);
    expect(splits(g).every((s) => s.available === false && s.reasons.join() === "evidence-unreadable")).toBe(true);
    const asked = run(w, pages, { stop: "sessions" });
    expect([asked.stop, asked.sessions.length]).toEqual(["threads", 0]);
  });

  test.each([
    ["the threads count block absent", (ev: Record<string, any>) => delete ev.threads],
    ["ambiguousIssues malformed", (ev: Record<string, any>) => (ev.relations.ambiguousIssues = [{ key: "K", owners: [3] }, "x"])],
    ["relatedSkipped malformed", (ev: Record<string, any>) => (ev.relations.relatedSkipped = "x")],
  ])("%s: a field the model never reads changes nothing", (_, edit) => {
    const { pages, w, clean } = edited(edit);
    expect(run(w, pages)).toEqual(run(clean, pages));
    expect(run(w, pages, { stop: "sessions" })).toEqual(run(clean, pages, { stop: "sessions" }));
    expect(run(w, pages).availability.sessions.available).toBe(true);
  });
});
