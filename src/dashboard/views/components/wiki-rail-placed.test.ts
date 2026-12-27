/**
 * The rail's tabs on a placed list (plan `muninn-wiki-rail-tabs`, PR 3): no
 * shelf and no series at an effort's foot, where every other rail keeps both,
 * and the Earlier tab's chips. One invented wiki, joined as the reader joins it.
 */

import { describe, expect, test } from "bun:test";
import { railInputFor, type RailViewer, type RailWikiFacts } from "./wiki-rail-input.ts";
import { buildRail, type RailEntry, type RailModel } from "./wiki-recents.ts";
import { parseEarlierChip, railEarlierOf, railEffortIndex, type EarlierChip } from "./wiki-effort-rail.ts";
import { DEFAULT_ACTIVITY_WEIGHTS } from "./wiki-activity-rank.ts";
import { railEarlierChipsHtml, railElsewhereHtml } from "./wiki-rail-tabs-view.ts";
import type { EarlierList } from "../../../wiki/work-map/earlier.ts";
import type { AnyWorkMap } from "../../../wiki/work-map/join.ts";
import type { WikiFilters, WikiListing } from "./wiki-filter.ts";

const NOW = new Date(2026, 11, 19, 13, 0).getTime();
const DAY = 86_400_000;
const RUN = NOW - 12 * 3_600_000;
const aged = (relPath: string, days: number, over: Partial<WikiListing> = {}): WikiListing =>
  ({
    relPath, name: relPath.slice(relPath.lastIndexOf("/") + 1).replace(/\.[^.]+$/, ""), title: relPath, type: "plan", domain: "ai",
    tags: [], aliases: [], linkCount: 0, backlinkCount: 0, gitCreatedMs: NOW - 400 * DAY, gitTouchedMs: NOW - days * DAY, ...over,
  }) as WikiListing;

const PAGES: WikiListing[] = [
  // shed lives, and holds two of the three pages of «tools»: 67 %.
  aged("plans/shed.mdx", 1, { series: "tools" }),
  aged("plans/rake.mdx", 2, { series: "tools" }),
  aged("plans/hoe.mdx", 60, { series: "tools" }),
  // Four earlier efforts. pond: shipped. fish, its sub-effort: a plan in flight.
  aged("plans/pond.mdx", 80, { plan_status: "shipped", series: "water" }),
  aged("archive/pond-report.md", 79),
  aged("plans/fish.mdx", 90, { plan_status: "in-flight" }),
  // moss: no plan, one open ✋. fern: proposed long ago, so parked.
  aged("blogs/moss.md", 85, { movesYou: 2 }),
  aged("plans/fern.mdx", 100, { plan_status: "proposed" }),
  // In no effort: three work pages, and the kinds that are not listed.
  aged("plans/loose.mdx", 30),
  aged("Archive/old-report.md", 40, { series: "water" }),
  aged("blogs/story.md", 20),
  aged("blogs/story-figure.html", 20, { parent: "blogs/story.md", pairedBy: "folder" as never }),
  aged("plans/gone.mdx", 50, { culled: true }),
  aged("plans/index.md", 10),
  aged("projects/guide.md", 15),
];

const living = (id: string, pages: string[]) => ({
  id, name: id.toUpperCase(), aliases: [], oneLine: "", state: "active", pages: pages.map((p) => ({ id: p, role: "plan" })), why: "", confidence: 1, next: "", related: [], daily: [],
});
const MAP = {
  version: 1, wiki: "garden", runAtMs: RUN, model: "m",
  coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
  summary: "", needsYou: [], themes: [], loose: [],
  efforts: [living("shed", ["plans/shed.mdx", "plans/rake.mdx"])],
} as unknown as AnyWorkMap;
const entry = (id: string, pages: string[], over: Partial<EarlierList["entries"][number]> = {}) => ({
  id, name: `${id} work`, state: "quiet" as const, oneLine: "", pages: pages.map((p) => ({ id: p, role: "plan" as const, source: "series" as const })), ...over,
});
/** As stored before the script ran, and the same entries with its mark. */
const PLAIN: EarlierList = {
  version: 1,
  entries: [
    // Its stored word says active; its pages say it is finished.
    entry("pond", ["plans/pond.mdx", "archive/pond-report.md"], { state: "active" }),
    entry("fish", ["plans/fish.mdx"], { parent: "pond", state: "shipped" }),
    entry("moss", ["blogs/moss.md"]),
    entry("fern", ["plans/fern.mdx"]),
  ],
  edges: [],
};
const PLACED: EarlierList = { ...PLAIN, placed: "2026-12-19" };

const factsOf = (list: EarlierList | null, pages = PAGES): RailWikiFacts => ({
  allPages: pages, projects: {}, activityWeights: DEFAULT_ACTIVITY_WEIGHTS, workedGate: null, work: null,
  efforts: railEffortIndex(MAP, pages, NOW, { folders: true }),
  mapRunAtMs: RUN,
  earlier: list && railEarlierOf(MAP, pages, NOW, list),
});
const INERT: WikiFilters = { q: "", domain: "", folder: "", type: "", tag: "", status: "", followups: "", waiting: "", project: "", jira: "" };
const VIEWER: RailViewer = { mode: "updated", now: NOW, filters: INERT, showRetired: false, familiesOn: false, effortsOn: true, pins: [], openFolds: ["effort:shed"], tab: "earlier", movesPersonal: true };
const rail = (over: Partial<RailViewer> = {}, facts = factsOf(PLACED)): RailModel => buildRail(railInputFor(facts, { ...VIEWER, ...over }));
const chip = (earlierChip: EarlierChip, over: Partial<RailViewer> = {}, facts?: RailWikiFacts) => rail({ earlierChip, ...over }, facts);
const of = <K extends RailEntry["kind"]>(m: RailModel, kind: K) => m.entries.filter((e): e is Extract<RailEntry, { kind: K }> => e.kind === kind);
const rels = (m: RailModel) => of(m, "row").map((e) => e.page.relPath);
const heads = (m: RailModel) => of(m, "effort").map((e) => e.effort.id);

describe("the shelf and a series at an effort's foot", () => {
  const shelf = (m: RailModel) => of(m, "shelf").length;
  const hosted = (m: RailModel) => of(m, "group").filter((g) => g.inEffort).map((g) => g.group.label);

  test("with the mark, neither is drawn in any tab, and the tab counts efforts alone", () => {
    expect(shelf(rail())).toBe(0);
    expect(hosted(rail({ tab: "efforts" }))).toEqual([]);
    for (const tab of ["efforts", "latest", "earlier"] as const) expect(of(rail({ tab }), "group")).toEqual([]);
    expect(rail().tabs!.earlier).toBe(4);
    expect(rail().entries[0]).toMatchObject({ label: "4 earlier efforts" });
  });

  test("with no mark, and with a list that could not be read, both stay and there are no chips", () => {
    for (const facts of [factsOf(PLAIN), { ...factsOf(null), earlierError: true }]) {
      expect(shelf(rail({}, facts))).toBe(1);
      expect(hosted(rail({ tab: "efforts" }, facts))).toEqual(["tools"]);
      expect(of(rail({}, facts), "earlier-chips")).toEqual([]);
      // A chip left on from before the list lost its mark hides nothing.
      expect(chip("none", {}, facts)).toEqual(rail({}, facts));
    }
  });

  test("the one list outside the tabs is the same with and without the mark: a Jira filter, «group by effort» off, a query", () => {
    // Enough recent pages that Activity does not rank the two series.
    const fresh = Array.from({ length: 12 }, (_, i) => aged(`plans/new-${i}.mdx`, 0.5, { gitCreatedMs: NOW - DAY, series: undefined }));
    const pages = [...PAGES, ...fresh].map((p) => ({ ...p, jira: ["ABC-1"] })) as WikiListing[];
    for (const over of [{ filters: { ...INERT, jira: "ABC-1" } }, { effortsOn: false }, { filters: { ...INERT, q: "pond" } }] as Partial<RailViewer>[]) {
      const marked = rail(over, factsOf(PLACED, pages));
      expect(marked.tabs).toBeUndefined();
      expect(marked).toEqual(rail(over, factsOf(null, pages)));
      if (!over.filters?.q) expect(shelf(marked)).toBe(1);
    }
  });

  test("buildRail itself draws the shelf when it draws no tab, whatever it was handed", () => {
    const input = railInputFor(factsOf(PLACED), VIEWER);
    expect(shelf(buildRail({ ...input, expandAll: true }))).toBe(1);
  });

  test("a mark on a list with no entry: no shelf, and the tab says so", () => {
    const m = rail({}, factsOf({ version: 1, placed: "2026-12-19", entries: [], edges: [] }));
    expect(shelf(m)).toBe(0);
    expect(m.entries[0]).toMatchObject({ label: "0 earlier efforts" });
  });

  test("with no mark, a retired page of a living effort stays in its series, not in the effort's fold", () => {
    const pages = PAGES.map((p) => (p.relPath === "plans/rake.mdx" ? { ...p, series: "rakes", culled: true } : p));
    const m = rail({ showRetired: true, openFolds: ["series:rakes"] }, factsOf(PLAIN, pages));
    expect(of(m, "group").map((g) => g.group.label)).toContain("rakes");
  });

  test("the newest-plan dots are those of the list before the rule placed a page, in every tab, though entries hold every series whole", () => {
    const over: Record<string, Partial<WikiListing>> = {
      "blogs/moss.md": { series: "heath" },
      "plans/fern.mdx": { series: "heath" },
      "plans/shed.mdx": { plan_status: "in-flight" },
      "plans/rake.mdx": { plan_status: "in-flight", series: "twigs" },
    };
    const pages = [
      // The map's own entries hold all of «heath», and shed all of «twigs»:
      // neither had a dot, and neither gets one.
      ...PAGES.map((p) => ({ ...p, ...over[p.relPath] }) as WikiListing),
      aged("plans/bee.mdx", 70, { series: "bees", plan_status: "in-flight" }),
      aged("archive/bee-report.md", 69, { series: "bees" }),
      // In the living shed's folder, so shed's before the rule gave the series an
      // entry: no dot then, and none now.
      aged("plans/shed/x.md", 55, { series: "yard" }),
      aged("plans/shed/y.md", 54, { series: "yard", plan_status: "in-flight" }),
    ];
    const entries = PLAIN.entries.map((e) => ({ ...e, pages: e.pages.map((p) => ({ ...p, source: "map" as const })) }));
    const before: EarlierList = { ...PLAIN, entries };
    const by = (source: "series" | "declared", id: string) => ({ id, role: "report" as const, source });
    const after: EarlierList = {
      ...PLACED,
      entries: [
        ...entries.map((e) => (e.id === "pond" ? { ...e, pages: [...e.pages, by("declared", "Archive/old-report.md")] } : e)),
        entry("shed", ["plans/hoe.mdx"]),
        entry("bees", ["plans/bee.mdx", "archive/bee-report.md"], { series: "bees" }),
        entry("yard", ["plans/shed/x.md", "plans/shed/y.md"], { series: "yard" }),
      ],
    };
    const openFolds = ["effort:shed", ...["pond", "bees", "moss", "fern", "yard"].map((id) => `earlier:${id}`)];
    const rows = (tab: "efforts" | "latest" | "earlier", list: EarlierList) => of(rail({ tab, openFolds }, factsOf(list, pages)), "row");
    const dots = (tab: "efforts" | "latest" | "earlier", list: EarlierList) => rows(tab, list).filter((r) => r.latest).map((r) => r.page.relPath).sort();
    expect(dots("latest", before)).toEqual(["plans/bee.mdx", "plans/pond.mdx", "plans/shed.mdx"]);
    expect(dots("latest", after)).toEqual(dots("latest", before));
    expect(dots("efforts", after)).toEqual(["plans/shed.mdx"]);
    expect(dots("earlier", after)).toEqual(["plans/bee.mdx", "plans/pond.mdx"]);
    // The dots' series are read for the dots alone.
    for (const tab of ["efforts", "latest", "earlier"] as const) {
      const m = rail({ tab, openFolds }, factsOf(after, pages));
      expect([shelf(m), of(m, "group").length]).toEqual([0, 0]);
      expect(m.tabs!.earlier).toBe(6);
      expect(new Set(rels(m)).size).toBe(rels(m).length);
    }
    expect(of(rail({}, factsOf(after, pages)), "earlier-chips")[0]!.counts).toEqual({ all: 6, open: 4, finished: 2, none: 2 });
  });
});

describe("the chips", () => {
  const counts = (m: RailModel) => of(m, "earlier-chips")[0]!.counts;

  test("under the head, All on by default; each with its count, none of which a chip changes", () => {
    const m = rail();
    expect(m.entries.slice(0, 2).map((e) => e.kind)).toEqual(["tab-head", "earlier-chips"]);
    expect(of(m, "earlier-chips")[0]!.on).toBe("all");
    for (const c of ["all", "open", "finished", "none"] as const) {
      expect(counts(chip(c))).toEqual({ all: 4, open: 2, finished: 2, none: 4 });
      expect(chip(c).tabs!.earlier).toBe(4);
    }
    expect(of(rail({ tab: "efforts" }), "earlier-chips")).toEqual([]);
    expect(of(rail({ tab: "latest" }), "earlier-chips")).toEqual([]);
  });

  test("an open end by the shelf's rule, not by the stored word; ✋ counts where the rail shows it", () => {
    expect(heads(chip("open"))).toEqual(["moss", "fish"]);
    expect(heads(chip("finished"))).toEqual(["pond", "fern"]);
    expect(chip("open").entries[0]).toMatchObject({ label: "2 open ends" });
    expect(chip("finished").entries[0]).toMatchObject({ label: "2 finished" });
    expect(heads(chip("open", { movesPersonal: false }))).toEqual(["fish"]);
    expect(chip("open", { movesPersonal: false }).entries[0]).toMatchObject({ label: "1 open end" });
  });

  test("all an effort's pages decide it, also those the facets hide", () => {
    const pages = PAGES.map((p) => (p.relPath === "plans/pond.mdx" ? { ...p, plan_status: "blocked" } : p)) as WikiListing[];
    const m = chip("open", { filters: { ...INERT, folder: "archive" } }, factsOf(PLACED, pages));
    expect(heads(m)).toEqual(["pond"]);
    expect(rels(chip("open", { filters: { ...INERT, folder: "archive" }, openFolds: ["earlier:pond"] }, factsOf(PLACED, pages)))).toEqual(["archive/pond-report.md"]);
  });

  test("a sub-effort whose parent the chip hides is top-level, in its own place", () => {
    // Under All fish sits under pond, above moss; alone it is older than moss.
    expect(of(rail(), "effort").map((e) => [e.effort.id, !!e.sub])).toEqual([["pond", false], ["fish", true], ["moss", false], ["fern", false]]);
    expect(of(chip("open"), "effort").map((e) => [e.effort.id, !!e.sub])).toEqual([["moss", false], ["fish", false]]);
  });

  test("the count is the pages of the efforts the chip keeps", () => {
    expect([rail().shown, chip("open").shown, chip("finished").shown, chip("none").shown]).toEqual([5, 2, 3, 5]);
  });

  test("«Not in an effort»: work pages no effort and no entry holds, newest first, with Latest's day labels", () => {
    const m = chip("none");
    expect(heads(m)).toEqual([]);
    // Not listed: the attachment (under its parent's row), the retired page,
    // Bookkeeping, and the reference page in projects/.
    expect(rels(m)).toEqual(["blogs/story.md", "plans/loose.mdx", "Archive/old-report.md", "plans/hoe.mdx"]);
    expect(of(m, "row")[0]!.children!.map((c) => c.relPath)).toEqual(["blogs/story-figure.html"]);
    expect(of(m, "day").length).toBeGreaterThan(1);
    expect(m.entries[0]).toMatchObject({ label: "4 pages in no effort" });
    expect(rels(chip("none", { showRetired: true }))).toEqual(rels(m));
    // Newest first whatever the sort, and labels with it.
    for (const mode of ["title", "backlinks"] as const) {
      expect(rels(chip("none", { mode }))).toEqual(rels(m));
      expect(of(chip("none", { mode }), "day").length).toBeGreaterThan(1);
    }
    expect(rels(chip("none", { pins: ["plans/loose.mdx"] }))).toEqual(rels(m));
    expect(rels(chip("none", { filters: { ...INERT, folder: "blogs" } }))).toEqual(["blogs/story.md"]);
  });

  test("its rows are Latest's: a cut with «Show more», the open page past it drawn", () => {
    const cut = chip("none", { latestLimit: 2 });
    expect(rels(cut)).toHaveLength(2);
    expect(of(cut, "latest-more")[0]).toMatchObject({ hidden: 2, step: 2 });
    expect(cut.shown).toBe(5);
    expect(rels(chip("none", { latestLimit: 2, openRelPath: "plans/hoe.mdx" }))).toContain("plans/hoe.mdx");
    // A child the reader is on opens its parent's group, pinned or not.
    for (const pins of [[], ["blogs/story-figure.html"]]) {
      expect(rels(chip("none", { openRelPath: "blogs/story-figure.html", pins }))).toContain("blogs/story-figure.html");
    }
  });

  test("an attachment an earlier effort holds is not drawn under its parent in no effort", () => {
    const pages = [...PAGES, aged("plans/loose-figure.md", 31, { parent: "plans/loose.mdx" })];
    const list = { ...PLACED, entries: [...PLACED.entries, entry("art", ["plans/loose-figure.md"])] };
    const m = chip("none", { openFolds: ["plans/loose.mdx"] }, factsOf(list, pages));
    expect(rels(m)).toContain("plans/loose.mdx");
    expect(rels(m)).not.toContain("plans/loose-figure.md");
    expect(m.shown).toBe(5);
  });

  test("the markup: a group of buttons, the one on pressed, and a stored name read back", () => {
    const html = railEarlierChipsHtml(of(chip("open"), "earlier-chips")[0]!);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).toContain('data-rail-earlier-chip="open" aria-pressed="true"');
    expect(html).toContain('Not in an effort<span class="wiki-rail-tab-n">4</span>');
    expect(["open", "none", "x", null].map(parseEarlierChip)).toEqual(["open", "none", "all", "all"]);
  });
});

describe("the open page and the line that names its tab (D15)", () => {
  const line = (m: RailModel) => of(m, "elsewhere").map((e) => [e.page.relPath, e.tab]);

  test("a chip that hides its effort: the line names this tab, and under All the effort is open", () => {
    const at = { openRelPath: "plans/fish.mdx" };
    expect(line(chip("finished", at))).toEqual([["plans/fish.mdx", "earlier"]]);
    expect(rels(chip("finished", at))).toEqual([]);
    expect(line(chip("none", at))).toEqual([["plans/fish.mdx", "earlier"]]);
    expect(railElsewhereHtml(of(chip("none", at), "elsewhere")[0]!, false)).toContain('data-rail-tab-go="earlier"');
    for (const c of ["all", "open"] as const) {
      expect(line(chip(c, at))).toEqual([]);
      expect(rels(chip(c, at))).toEqual(["plans/fish.mdx"]);
    }
  });

  test("a page in no effort: Latest holds it, but for the chip that lists it", () => {
    const at = { openRelPath: "plans/loose.mdx" };
    for (const c of ["all", "open", "finished"] as const) expect(line(chip(c, at))).toEqual([["plans/loose.mdx", "latest"]]);
    expect(line(chip("none", at))).toEqual([]);
    expect(line(rail({ ...at, tab: "efforts" }))).toEqual([["plans/loose.mdx", "latest"]]);
  });

  test("a page of a living effort: the Efforts tab, under any chip", () => {
    for (const c of ["all", "open", "none"] as const) expect(line(chip(c, { openRelPath: "plans/shed.mdx" }))).toEqual([["plans/shed.mdx", "efforts"]]);
  });
});
