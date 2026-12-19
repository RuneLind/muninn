/**
 * Earlier work in the rail's tabs (plan `muninn-wiki-rail-tabs`, PR 2): who
 * claims a page, the Earlier tab's efforts, «Earlier in this effort» under a
 * living one, the folds' keys and budget, and that no rail outside the tabs
 * reads the list. One invented wiki, joined as the reader joins it.
 */

import { describe, expect, test } from "bun:test";
import { railInputFor, type RailViewer, type RailWikiFacts } from "./wiki-rail-input.ts";
import { buildRail, capFolds, EARLIER_FOLDS_MAX, EFFORT_FOLDS_MAX, FOLDS_MAX, FOLDS_READ_MAX, toggleFold, type RailEntry, type RailModel } from "./wiki-recents.ts";
import { earlierFoldKeys, earlierInFoldKeys, orderRailEfforts, railEarlierOf, railEffortIndex, type RailEffort } from "./wiki-effort-rail.ts";
import { DEFAULT_ACTIVITY_WEIGHTS } from "./wiki-activity-rank.ts";
import { earlierInHtml, effortHeadingHtml, railEffortById, railEffortOfPage, setRailEarlierEfforts, setRailEfforts } from "./wiki-effort-heading.ts";
import { effortPopoverHtml } from "./wiki-effort-popover.ts";
import { railEarlierErrorHtml, railEffortChipHtml } from "./wiki-rail-tabs-view.ts";
import type { EarlierList } from "../../../wiki/work-map/earlier.ts";
import type { AnyWorkMap } from "../../../wiki/work-map/join.ts";
import type { WikiFilters, WikiListing } from "./wiki-filter.ts";

const NOW = Date.UTC(2026, 11, 19, 12, 0);
const DAY = 86_400_000;
const RUN = NOW - 12 * 3_600_000;
const aged = (relPath: string, days: number, over: Partial<WikiListing> = {}): WikiListing =>
  ({
    relPath, name: relPath.slice(relPath.lastIndexOf("/") + 1).replace(/\.[^.]+$/, ""), title: relPath, type: "plan", domain: "ai",
    tags: [], aliases: [], linkCount: 0, backlinkCount: 0, gitCreatedMs: NOW - 400 * DAY, gitTouchedMs: NOW - days * DAY, ...over,
  }) as WikiListing;

const PAGES: WikiListing[] = [
  aged("plans/shed.mdx", 1),
  aged("plans/shed/notes.md", 2),
  aged("plans/shed/held.md", 60),
  aged("plans/rake.mdx", 50),
  aged("plans/rake-report.md", 49),
  aged("plans/fence.mdx", 4),
  // The earlier effort pond: a plan, four derived pages and one in its folder.
  aged("plans/pond.mdx", 80, { workedMs: NOW - 81 * DAY }),
  ...Array.from({ length: 9 }, (_, i) => aged(`plans/pond-${i}.md`, 82 + i)),
  aged("plans/pond/log.md", 90),
  aged("plans/fish.mdx", 70),
  aged("plans/moss.mdx", 95),
  aged("plans/retired.mdx", 96, { culled: true }),
  // A series of five: two in pond's entry, one in the living shed's, two free.
  ...["pond-0", "pond-1"].map((n) => aged(`archive/${n}.md`, 100, { series: "water", seriesLabel: "Water work", plan_status: "shipped" })),
  aged("archive/water-shed.md", 101, { series: "water", plan_status: "shipped" }),
  aged("archive/water-a.md", 102, { series: "water", plan_status: "shipped" }),
  aged("archive/water-b.md", 103, { series: "water", plan_status: "shipped" }),
  // Written after the run, in an entry.
  aged("plans/late.mdx", 0.1),
  aged("notes/loose.md", 0.1),
];

const living = (id: string, pages: string[], over: object = {}) => ({
  id, name: id.toUpperCase(), aliases: [], oneLine: "", state: "active", pages: pages.map((p) => ({ id: p, role: "plan" })), why: "", confidence: 1, next: "", related: [], daily: [], ...over,
});
const MAP = {
  version: 1, wiki: "garden", runAtMs: RUN, model: "m",
  coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
  summary: "", needsYou: [], themes: [], loose: [],
  efforts: [living("shed", ["plans/shed.mdx"]), living("fence", ["plans/fence.mdx"]), living("empty", ["plans/none.mdx"])],
} as unknown as AnyWorkMap;

const entry = (id: string, pages: string[], over: Partial<EarlierList["entries"][number]> = {}) => ({
  id, name: `${id} work`, state: "shipped" as const, oneLine: `The ${id} is done. More text.`, pages: pages.map((p) => ({ id: p, role: "report" as const, source: "map" as const })), ...over,
});
const LIST: EarlierList = {
  version: 1,
  entries: [
    entry("moss", ["plans/moss.mdx"], { parent: "nowhere" }),
    entry("pond", ["plans/pond.mdx", ...Array.from({ length: 9 }, (_, i) => `plans/pond-${i}.md`), "archive/pond-0.md", "archive/pond-1.md", "plans/retired.mdx", "plans/deleted.mdx"]),
    entry("fish", ["plans/fish.mdx"], { parent: "pond" }),
    entry("shed", ["plans/shed/held.md", "plans/rake.mdx", "plans/rake-report.md", "archive/water-shed.md", "plans/late.mdx", "plans/shed.mdx"]),
    entry("empty", ["plans/fence.mdx"]),
    entry("ghost", ["plans/deleted.mdx"]),
    entry("hidden", ["plans/retired.mdx"]),
  ],
  edges: [
    { id: "pond", from: [["plans/pond-0.md", "plans/pond.mdx"], ["plans/pond-1.md", "plans/deleted.mdx"], ["plans/pond-2.md", "plans/shed.mdx"]] },
    { id: "shed", from: [["plans/rake-report.md", "plans/rake.mdx"]] },
  ],
};

const FACTS: RailWikiFacts = {
  allPages: PAGES, projects: {}, activityWeights: DEFAULT_ACTIVITY_WEIGHTS, workedGate: null, work: null,
  efforts: railEffortIndex(MAP, PAGES, NOW, { folders: true }),
  mapRunAtMs: RUN,
  earlier: railEarlierOf(MAP, PAGES, NOW, LIST),
};
const INERT: WikiFilters = { q: "", domain: "", folder: "", type: "", tag: "", status: "", followups: "", waiting: "", project: "", jira: "" };
const VIEWER: RailViewer = { mode: "updated", now: NOW, filters: INERT, showRetired: false, familiesOn: false, effortsOn: true, pins: [], openFolds: [], tab: "earlier" };
const rail = (over: Partial<RailViewer> = {}, facts: Partial<RailWikiFacts> = {}): RailModel =>
  buildRail(railInputFor({ ...FACTS, ...facts }, { ...VIEWER, ...over, filters: { ...INERT, ...(over.filters ?? {}) } }));
const of = <K extends RailEntry["kind"]>(m: RailModel, kind: K) => m.entries.filter((e): e is Extract<RailEntry, { kind: K }> => e.kind === kind);
const rels = (m: RailModel) => of(m, "row").map((e) => e.page.relPath);
const head = (m: RailModel, id: string) => of(m, "effort").find((e) => e.effort.id === id)!;
const none = { earlier: null };

describe("who claims a page", () => {
  test("a living effort, then an entry, then the folder of a page either holds", () => {
    const e = FACTS.earlier!;
    const holder = (rel: string) => [e.efforts.get(rel) && `in ${e.efforts.get(rel)!.id}`, e.within.get(rel) && `within ${e.within.get(rel)!.id}`, e.earlier.get(rel) && `earlier ${e.earlier.get(rel)!.id}`].filter(Boolean).join();
    expect(Object.fromEntries(["plans/shed.mdx", "plans/shed/notes.md", "plans/shed/held.md", "plans/fence.mdx", "plans/pond.mdx", "plans/pond/log.md", "archive/pond-0.md", "archive/water-a.md"].map((r) => [r, holder(r)]))).toEqual({
      "plans/shed.mdx": "in shed",
      "plans/shed/notes.md": "in shed",
      // Today's folder rule gives it to shed; the entry claims first.
      "plans/shed/held.md": "within shed",
      "plans/fence.mdx": "in fence",
      "plans/pond.mdx": "earlier pond",
      "plans/pond/log.md": "earlier pond",
      "archive/pond-0.md": "earlier pond",
      "archive/water-a.md": "",
    });
    expect(FACTS.efforts!.get("plans/shed/held.md")?.id).toBe("shed");
  });

  test("a folder page that declares another earlier effort stays out of the folder's", () => {
    const pages = PAGES.map((p) => (p.relPath === "plans/pond/log.md" ? { ...p, effort: "moss" } : p));
    expect(railEarlierOf(MAP, pages, NOW, LIST).earlier.has("plans/pond/log.md")).toBe(false);
  });

  test("a page in an entry is in no series and not under «Not in an effort yet»", () => {
    const m = rail({ tab: "efforts" });
    expect(of(m, "row").filter((r) => r.section === "unplaced").map((r) => r.page.relPath)).toEqual(["notes/loose.md"]);
    expect(of(rail({ tab: "efforts" }, none), "row").filter((r) => r.section === "unplaced").map((r) => r.page.relPath)).toEqual(["notes/loose.md", "plans/late.mdx"]);
  });
});

describe("the Earlier tab", () => {
  const m = rail();

  test("the head says both counts, the tab their sum", () => {
    expect(m.entries[0]).toMatchObject({ kind: "tab-head", label: "3 earlier efforts · 1 series" });
    expect(m.tabs).toMatchObject({ earlier: 4, efforts: 2 });
    expect(rail({}, { earlier: railEarlierOf(MAP, PAGES, NOW, { ...LIST, entries: [LIST.entries[0]!] }) }).entries[0]).toMatchObject({ label: "1 earlier effort · 1 series" });
    expect(rail({}, none).entries[0]).toMatchObject({ label: "1 series" });
  });

  test("newest last work first, a sub-effort under its earlier parent, a lost parent makes it top-level, all closed, above the shelf", () => {
    const heads = of(m, "effort");
    // fish was worked on after pond and still sits under it; its day places both.
    expect(heads.map((e) => [e.effort.id, !!e.sub, e.folded])).toEqual([["pond", false, true], ["fish", true, true], ["moss", false, true]]);
    expect(heads.every((e) => e.toggleKey === `earlier:${e.effort.id}` && e.section === "series")).toBe(true);
    expect(m.entries.findIndex((e) => e.kind === "shelf")).toBeGreaterThan(m.entries.lastIndexOf(heads.at(-1)!));
  });

  test("an entry with no listed page is not drawn, nor one whose pages are all retired", () => {
    expect(of(m, "effort").map((e) => e.effort.id)).not.toContain("ghost");
    expect(of(rail({ showRetired: true }), "effort").map((e) => e.effort.id)).not.toContain("hidden");
    expect(head(m, "pond").members.map((p) => p.relPath)).not.toContain("plans/retired.mdx");
  });

  test("the heading's day is the newest worked time, else the newest git touch", () => {
    expect(head(m, "pond").effort.earlier!.lastWorkMs).toBe(NOW - 81 * DAY);
    expect(head(m, "fish").effort.earlier!.lastWorkMs).toBe(NOW - 70 * DAY);
    expect(head(m, "pond").ageMs).toBe(81 * DAY);
  });

  test("open in All: the tree over the 8 newest rows and «+N more»; in Overview 3 flat", () => {
    const all = rail({ openFolds: ["earlier:pond"] });
    const rows = of(all, "row").filter((r) => r.section === "series");
    expect(rows).toHaveLength(8);
    expect(rows.slice(0, 2).map((r) => [r.page.relPath, r.tree?.level, r.role])).toEqual([["plans/pond.mdx", 0, "report"], ["plans/pond-0.md", 1, "report"]]);
    // An edge to a page outside the entry is not drawn.
    expect(rows.find((r) => r.page.relPath === "plans/pond-2.md")!.tree!.level).toBe(0);
    expect(of(all, "more")[0]).toMatchObject({ hidden: 5, toggleKey: "earlier-all:pond" });
    expect(of(rail({ openFolds: ["earlier:pond", "earlier-all:pond"] }), "row")).toHaveLength(13);
    const calm = of(rail({ openFolds: ["earlier:pond"], lens: "overview" }), "row");
    expect(calm).toHaveLength(3);
    expect(calm.every((r) => r.calm && !r.tree)).toBe(true);
  });

  test("the series keeps its own pages; the line names where the others are, and the 40% rule counts no entry page", () => {
    const g = of(rail({ openFolds: ["section:earlier-work"] }), "group")[0]!;
    expect(g.shelf).toBeDefined();
    expect(g.members.map((p) => p.relPath)).toEqual(["archive/water-a.md", "archive/water-b.md"]);
    expect(g.census).toEqual({ shown: 2, total: 5, elsewhere: [{ name: "pond work", n: 2 }, { name: "SHED", n: 1 }] });
    expect(of(rail({ tab: "efforts", openFolds: ["effort:shed"] }), "group")).toEqual([]);
    // Two of five in an earlier effort is 40%: were entries counted, it would host the series.
    expect(of(rail({ openFolds: ["earlier:pond"] }), "group").every((x) => !x.inEffort)).toBe(true);
  });

  test("the count is every page of the tab's list", () => {
    // pond 13 (two archive pages and its folder page in), fish, moss, and the two free series pages.
    expect(m.shown).toBe(17);
  });

  test("the open page forces its effort open past the cut, and only that one", () => {
    const f = rail({ openRelPath: "plans/pond-8.md" });
    expect(head(f, "pond")).toMatchObject({ folded: false, forcedOpen: true });
    expect(rels(f)).toContain("plans/pond-8.md");
    expect(head(f, "moss").folded).toBe(true);
    expect(of(f, "elsewhere")).toEqual([]);
    expect(of(rail({ tab: "efforts", openRelPath: "plans/pond-8.md" }), "elsewhere")[0]).toMatchObject({ tab: "earlier" });
  });

  test("a pinned page is a ghost in its earlier effort", () => {
    const p = rail({ pins: ["plans/moss.mdx"], openFolds: ["earlier:moss"] });
    expect(of(p, "ghost").map((g) => g.page.relPath)).toEqual(["plans/moss.mdx"]);
    expect(head(p, "moss").members).toEqual([]);
  });

  test("a facet narrows it; a list that could not be read is one line at the top, the shelf as before", () => {
    const f = rail({ filters: { ...INERT, folder: "archive" } });
    expect(of(f, "effort").map((e) => [e.effort.id, e.members.length])).toEqual([["pond", 2]]);
    const broken = rail({}, { earlier: null, earlierError: true });
    expect(broken.entries.map((e) => e.kind).slice(0, 3)).toEqual(["tab-head", "earlier-error", "shelf"]);
    expect(of(rail({ tab: "efforts" }, { earlier: null, earlierError: true }), "earlier-error")).toEqual([]);
  });

  test("earlier efforts draw when a facet leaves no living one", () => {
    const pages = PAGES.map((p) => (p.relPath === "plans/moss.mdx" ? { ...p, project: "bog" } : p));
    const facts = { allPages: pages, projects: { bog: 1 }, earlier: railEarlierOf(MAP, pages, NOW, LIST), efforts: railEffortIndex(MAP, pages, NOW, { folders: true }) };
    expect(of(rail({ filters: { ...INERT, project: "bog" } }, facts), "effort").map((e) => e.effort.id)).toEqual(["moss"]);
  });
});

describe("«Earlier in this effort»", () => {
  test("a closed sub-fold at the foot of the open effort, its pages not among the effort's own", () => {
    const m = rail({ tab: "efforts" });
    const sub = of(m, "earlier-in")[0]!;
    expect(sub).toMatchObject({ folded: true, toggleKey: "earlier-in:shed", section: "efforts" });
    expect(sub.members.map((p) => p.relPath)).toEqual(["plans/late.mdx", "plans/rake-report.md", "plans/rake.mdx", "plans/shed/held.md", "archive/water-shed.md"]);
    expect(head(m, "shed").members.map((p) => p.relPath)).toEqual(["plans/shed.mdx", "plans/shed/notes.md"]);
    const at = m.entries.indexOf(sub);
    expect(m.entries.slice(0, at).filter((e) => e.kind === "row").map((e) => (e as { page: WikiListing }).page.relPath)).toEqual(["plans/shed.mdx", "plans/shed/notes.md"]);
  });

  test("open: the entry's own tree and roles, every entry marked one step in", () => {
    const m = rail({ tab: "efforts", openFolds: ["earlier-in:shed"] });
    const rows = of(m, "row").filter((r) => r.inEarlier);
    expect(rows.map((r) => [r.page.relPath, r.tree!.level])).toEqual([["plans/late.mdx", 0], ["plans/rake.mdx", 0], ["plans/rake-report.md", 1], ["plans/shed/held.md", 0], ["archive/water-shed.md", 0]]);
    expect(rows.every((r) => r.role === "report")).toBe(true);
    expect(of(rail({ tab: "efforts", openFolds: ["earlier-in:shed"], lens: "overview" }), "row").filter((r) => r.inEarlier)).toHaveLength(3);
  });

  test("the open page opens the effort and the sub-fold; another page in the effort opens the effort alone", () => {
    const m = rail({ tab: "efforts", openRelPath: "plans/rake.mdx", openFolds: ["closed:effort:shed"] });
    expect(head(m, "shed")).toMatchObject({ folded: false, forcedOpen: true });
    expect(of(m, "earlier-in")[0]).toMatchObject({ folded: false, forcedOpen: true });
    expect(of(rail({ tab: "efforts", openRelPath: "plans/shed.mdx" }), "earlier-in")[0]!.folded).toBe(true);
  });

  test("a living effort whose own pages are gone keeps a heading for its earlier ones", () => {
    const pages = PAGES.filter((p) => p.relPath !== "plans/fence.mdx");
    const map = { ...MAP, efforts: [living("shed", ["plans/shed.mdx"]), living("fence", ["plans/fence.mdx"])] } as unknown as AnyWorkMap;
    const list: EarlierList = { version: 1, entries: [entry("fence", ["plans/moss.mdx"])], edges: [] };
    const m = rail({ tab: "efforts", openFolds: ["effort:fence"] }, { allPages: pages, efforts: railEffortIndex(map, pages, NOW, { folders: true }), earlier: railEarlierOf(map, pages, NOW, list) });
    expect(head(m, "fence")).toMatchObject({ members: [], ageMs: 95 * DAY });
    expect(of(m, "earlier-in").map((e) => e.members.map((p) => p.relPath))).toEqual([["plans/moss.mdx"]]);
  });

  test("a page is drawn once over the three lists", () => {
    const open = ["earlier-in:shed", "earlier-in-all:shed", "earlier:pond", "earlier-all:pond", "earlier:fish", "earlier:moss", "section:earlier-work", "series:water"];
    const all = [...rels(rail({ tab: "efforts", openFolds: open })), ...rels(rail({ openFolds: open }))];
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBe(PAGES.length - 1); // the retired page is in neither
  });
});

describe("what is easy to lose", () => {
  const facts = (pages: WikiListing[], list: EarlierList = LIST): Partial<RailWikiFacts> => ({ allPages: pages, efforts: railEffortIndex(MAP, pages, NOW, { folders: true }), earlier: railEarlierOf(MAP, pages, NOW, list) });
  const change = (over: Record<string, Partial<WikiListing>>) => PAGES.map((p) => ({ ...p, ...over[p.relPath] }));

  test("the order is by the day shown: a lint stamp on an old page does not lift its effort", () => {
    const pages = change({ "plans/moss.mdx": { workedMs: NOW - 94 * DAY, gitTouchedMs: NOW - DAY } });
    expect(of(rail({}, facts(pages)), "effort").map((e) => e.effort.id)).toEqual(["pond", "fish", "moss"]);
  });

  test("a living effort's place is its own work's: a fresh page in its entry does not lift it", () => {
    const effort = (id: string) => ({ id, name: id }) as unknown as RailEffort;
    const [x, z, y] = [effort("x"), effort("z"), effort("y")];
    const pages = [aged("x.md", 10), aged("z.md", 5), aged("x-old.md", 1), aged("y-old.md", 7)];
    const order = orderRailEfforts(new Map([["x.md", x], ["z.md", z]]), pages, (p) => NOW - p.gitTouchedMs!, new Map([["x-old.md", effort("x")], ["y-old.md", y]]));
    expect(order.map((e) => e.id)).toEqual(["z", "y", "x"]);
    expect(order[2]).toBe(x);
  });

  test("the Efforts tab counts the pages under a closed «Earlier in this effort»", () => {
    // shed 2 and its 5 earlier pages, fence, and the loose note.
    expect(rail({ tab: "efforts" }).shown).toBe(9);
    expect(rail({ tab: "efforts" }, none).shown).toBe(6);
  });

  test("a folder page hangs under the page its folder is named after, in an earlier effort too", () => {
    const tree = (m: RailModel, rel: string) => of(m, "row").find((r) => r.page.relPath === rel)!.tree!.level;
    expect(tree(rail({ openFolds: ["earlier:pond", "earlier-all:pond"] }), "plans/pond/log.md")).toBe(1);
    expect(tree(rail({ tab: "efforts" }), "plans/shed/notes.md")).toBe(1);
  });

  test("Overview marks an earlier heading calm, as it does a living one", () => {
    expect(head(rail({ lens: "overview" }), "pond").calm).toBe(true);
    expect(head(rail(), "pond").calm).toBeUndefined();
  });

  test("a pinned page of «Earlier in this effort» is a ghost there", () => {
    const m = rail({ tab: "efforts", pins: ["plans/rake.mdx"], openFolds: ["earlier-in:shed"] });
    expect(of(m, "ghost").map((g) => [g.page.relPath, g.inEarlier])).toEqual([["plans/rake.mdx", true]]);
    expect(of(m, "earlier-in")[0]!.ghosts!.map((p) => p.relPath)).toEqual(["plans/rake.mdx"]);
  });

  test("the open page of a living effort is drawn past the cut", () => {
    const map = { ...MAP, efforts: [living("pond", ["plans/pond.mdx", ...Array.from({ length: 9 }, (_, i) => `plans/pond-${i}.md`)])] } as unknown as AnyWorkMap;
    const m = rail({ tab: "efforts", openRelPath: "plans/pond-8.md" }, { efforts: railEffortIndex(map, PAGES, NOW, { folders: true }), earlier: null });
    expect(rels(m)).toContain("plans/pond-8.md");
    expect(rels(m)).not.toContain("plans/pond-7.md");
  });

  test("«Show retired»: a retired page an entry holds is in no effort, and stays in its series", () => {
    const pages = change({ "archive/pond-0.md": { culled: true } });
    const m = rail({ showRetired: true, openFolds: ["earlier:pond", "earlier-all:pond", "section:earlier-work", "series:water"] }, facts(pages));
    expect(head(m, "pond").members.map((p) => p.relPath)).not.toContain("archive/pond-0.md");
    expect(of(m, "group")[0]!.members.map((p) => p.relPath)).toEqual(["archive/pond-0.md", "archive/water-a.md", "archive/water-b.md"]);
  });

  test("the series' line names the earlier holders also when a facet leaves no living effort", () => {
    const pages = PAGES.map((p) => (p.series ? { ...p, project: "bog" } : p)).map((p) => (p.relPath === "archive/water-shed.md" ? { ...p, project: undefined } : p)) as WikiListing[];
    const m = rail({ filters: { ...INERT, project: "bog" }, openFolds: ["section:earlier-work"] }, { ...facts(pages), projects: { bog: 4 } });
    expect(of(m, "effort").map((e) => e.effort.id)).toEqual(["pond"]);
    expect(of(m, "group")[0]!.census?.elsewhere).toEqual([{ name: "pond work", n: 2 }]);
  });

  test("an attachment an entry holds is its own row there, not under its parent", () => {
    const pages = change({ "plans/pond-0.md": { parent: "plans/fence.mdx" }, "plans/rake-report.md": { parent: "plans/fence.mdx" } });
    // `plans/fence.mdx`: the attachments of that page, opened.
    const open = ["effort:fence", "earlier-in:shed", "earlier:pond", "earlier-all:pond", "plans/fence.mdx"];
    const efforts = rail({ tab: "efforts", openFolds: open }, facts(pages));
    expect(of(efforts, "row").filter((r) => r.inEarlier).map((r) => r.page.relPath)).toContain("plans/rake-report.md");
    const past = rail({ openFolds: open }, facts(pages));
    expect(rels(past).filter((r) => r === "plans/pond-0.md")).toHaveLength(1);
    const all = [...rels(efforts), ...rels(past)];
    expect(new Set(all).size).toBe(all.length);
    // Nor does it date its parent: the fence's row keeps its own signal.
    const fence = (pp: WikiListing[]) => of(rail({ tab: "efforts", openFolds: open }, facts(pp)), "row").find((r) => r.page.relPath === "plans/fence.mdx")!.activity;
    expect(fence(change({ "plans/late.mdx": { parent: "plans/fence.mdx" } }))).toEqual(fence(PAGES));
  });
});

describe("an effort drawn only for its earlier pages", () => {
  // fence's own page is gone from the wiki; its entry holds two that are not.
  const pages = PAGES.filter((p) => p.relPath !== "plans/fence.mdx");
  const list: EarlierList = { version: 1, entries: [entry("fence", ["plans/moss.mdx", "archive/water-a.md"]), LIST.entries[1]!], edges: [] };
  const facts: Partial<RailWikiFacts> = { allPages: pages, efforts: railEffortIndex(MAP, pages, NOW, { folders: true }), earlier: railEarlierOf(MAP, pages, NOW, list) };
  const heading = (m: RailModel, id: string, summary?: string) => effortHeadingHtml(head(m, id), NOW, new Set(), { href: "/x", forcedWhy: "", summary });
  const title = (html: string) => /title="(Open or close[^"]*)"/.exec(html)![1];
  const text = (html: string) => /<small[^>]*>(.*)<\/small>/.exec(html)![1]!.replace(/<[^>]+>/g, "");

  test("every heading both tabs draw answers its ⓘ", () => {
    // As `renderList` sets them.
    setRailEfforts(facts.efforts as Map<string, RailEffort>);
    setRailEarlierEfforts(facts.earlier!.earlier, facts.earlier!.within);
    const ids = (["efforts", "earlier"] as const).flatMap((tab) => of(rail({ tab }, facts), "effort").map((e) => e.effort.id));
    expect(ids).toEqual(["shed", "fence", "pond"]);
    expect(ids.map((id) => railEffortById(id)?.id)).toEqual(ids);
    expect(railEffortById("fence")!.name).toBe("FENCE");
    setRailEfforts(null);
    setRailEarlierEfforts(null, null);
    expect(railEffortById("fence")).toBeNull();
  });

  test("a page's effort is the entry that holds it, before the living effort whose folder it is in", () => {
    const held: EarlierList = { version: 1, entries: [entry("hen", ["plans/shed/held.md"])], edges: [] };
    const { earlier, within } = railEarlierOf(MAP, PAGES, NOW, held);
    setRailEfforts(FACTS.efforts as Map<string, RailEffort>);
    setRailEarlierEfforts(earlier, within);
    expect(["plans/shed/held.md", "plans/shed/notes.md", "notes/loose.md"].map((p) => railEffortOfPage(p)?.id)).toEqual(["hen", "shed", undefined]);
    setRailEfforts(null);
    setRailEarlierEfforts(null, null);
  });

  test("its heading says how many earlier pages it holds", () => {
    const html = heading(rail({ tab: "efforts" }, facts), "fence");
    expect(text(html)).toStartWith("active · 2 earlier pages");
    expect(text(html)).not.toContain("0 pages");
    const one = rail({ tab: "efforts", filters: { ...INERT, folder: "plans" } }, facts);
    expect(text(heading(one, "fence"))).toStartWith("active · 1 earlier page");
    expect(text(heading(one, "fence"))).not.toContain("1 earlier pages");
  });

  test("its age is the newest earlier page's, by name: a relative age, or past 99 days the day", () => {
    const m = rail({ tab: "efforts" }, facts);
    expect(title(heading(m, "fence"))).toBe("Open or close: FENCE · newest earlier page 95d ago");
    const old = rail({ tab: "efforts", filters: { ...INERT, folder: "archive" } }, facts);
    expect(title(heading(old, "fence"))).toBe("Open or close: FENCE · newest earlier page on 2026-09-08");
    const pinned = rail({ tab: "efforts", pins: ["plans/moss.mdx", "archive/water-a.md"] }, facts);
    expect(title(heading(pinned, "fence"))).toBe("Open or close: FENCE · newest earlier page 95d ago");
  });

  test("its age is the newest earlier page's when only that one is pinned", () => {
    const m = rail({ tab: "efforts", pins: ["plans/moss.mdx"] }, facts);
    expect(title(heading(m, "fence"))).toBe("Open or close: FENCE · newest earlier page 95d ago");
  });

  test("an earlier page touched this minute is «just now»", () => {
    const entry = { ...head(rail({ tab: "efforts" }, facts), "fence"), ageMs: 0 };
    expect(title(effortHeadingHtml(entry, NOW, new Set(), { href: "/x", forcedWhy: "" }))).toBe("Open or close: FENCE · newest earlier page just now");
  });

  test("the same when a facet hides its own pages, and when its earlier pages are pinned", () => {
    const typed = PAGES.map((p) => (p.relPath === "plans/rake.mdx" ? { ...p, type: "report" } : p));
    const m = rail({ tab: "efforts", filters: { ...INERT, type: "report" } }, { allPages: typed, efforts: railEffortIndex(MAP, typed, NOW, { folders: true }), earlier: railEarlierOf(MAP, typed, NOW, LIST) });
    expect(text(heading(m, "shed"))).toStartWith("active · 1 earlier page");
    const pinned = rail({ tab: "efforts", pins: ["plans/moss.mdx", "archive/water-a.md"] }, facts);
    expect(text(heading(pinned, "fence"))).toStartWith("active · 2 earlier pages");
  });

  test("an effort with pages of its own, or only pinned ones, reads as before", () => {
    const own = heading(rail({ tab: "efforts" }), "shed");
    expect(text(own)).toStartWith("active · 2 pages");
    expect(title(own)).toBe("Open or close: SHED · newest page drawn here 1d ago");
    const ghosts = heading(rail({ tab: "efforts", pins: ["plans/shed.mdx", "plans/shed/notes.md"] }), "shed");
    expect(text(ghosts)).toStartWith("active · 2 pages");
    expect(title(ghosts)).toBe("Open or close: SHED · newest pinned page drawn here 1d ago");
  });
});

describe("the Latest tab's chip", () => {
  test("names the effort that holds the page, and where to open it", () => {
    const chips = Object.fromEntries(of(rail({ tab: "latest" }), "row").map((r) => [r.page.relPath, r.effortChip && railEffortChipHtml(r.effortChip, r.effortChipEarlier)]));
    expect(chips["plans/shed.mdx"]).not.toContain("data-jump-");
    expect(chips["plans/rake.mdx"]).toContain('data-rail-effort-jump="shed" data-jump-within');
    expect(chips["plans/pond.mdx"]).toContain('data-rail-effort-jump="pond" data-jump-tab="earlier"');
    expect(chips["archive/water-a.md"]).toBeUndefined();
  });
});

describe("outside the tabs the list changes nothing", () => {
  test("a query, a Jira filter, effort mode off, no tab, and an empty index", () => {
    const cases: [Partial<RailViewer>, Partial<RailWikiFacts>][] = [
      [{ filters: { ...INERT, q: "pond" } }, {}],
      [{ filters: { ...INERT, jira: "ABC-1" } }, {}],
      [{ effortsOn: false }, {}],
      [{ tab: undefined }, {}],
      [{}, { efforts: null }],
      [{}, { efforts: new Map() }],
    ];
    for (const [viewer, facts] of cases) {
      for (const tab of viewer.tab === undefined && "tab" in viewer ? [undefined] : (["efforts", "latest", "earlier"] as const)) {
        expect(rail({ ...viewer, tab }, facts)).toEqual(rail({ ...viewer, tab }, { ...facts, ...none }));
      }
    }
  });
});

describe("fold keys", () => {
  test("their own budget: earlier folds never push out a living effort's or the reader's", () => {
    const many = (n: number, key: (i: number) => string) => Array.from({ length: n }, (_, i) => key(i));
    const list = [...many(200, (i) => earlierFoldKeys(`e${i}`).fold), ...many(10, (i) => earlierInFoldKeys(`e${i}`).all), ...many(60, (i) => `effort:x${i}`), ...many(300, (i) => `plans/p${i}.md`)];
    const kept = capFolds(list);
    expect(kept.filter((k) => k.startsWith("earlier"))).toHaveLength(EARLIER_FOLDS_MAX);
    expect(kept.filter((k) => k.startsWith("effort:"))).toHaveLength(EFFORT_FOLDS_MAX);
    expect(kept.filter((k) => k.startsWith("plans/"))).toHaveLength(FOLDS_MAX);
    expect(FOLDS_READ_MAX).toBeGreaterThanOrEqual(kept.length);
  });

  test("a click opens and closes; «Earlier work»'s own shelf key is not one of them", () => {
    expect(toggleFold([], "earlier:pond")).toEqual(["earlier:pond"]);
    expect(toggleFold(["earlier:pond"], "earlier:pond")).toEqual([]);
    const full = Array.from({ length: EARLIER_FOLDS_MAX }, (_, i) => `earlier:e${i}`);
    expect(capFolds([...full, "section:earlier-work"])).toContain("section:earlier-work");
  });
});

describe("the markup", () => {
  const pond = head(rail(), "pond");
  test("the heading and its popover say «earlier» and the day, never the stored state", () => {
    const day = "earlier · 2026-09-29";
    for (const summary of [undefined, "The pond is done."]) {
      const html = effortHeadingHtml(pond, NOW, new Set(), { href: "/x", forcedWhy: "", summary });
      expect(html).toContain(`wiki-effort-state st-earlier">${day}<`);
      expect(html).not.toContain("st-shipped");
      expect(html).not.toContain("wiki-effort-age");
    }
    expect(effortPopoverHtml(pond.effort, "/x", (s) => s)).toContain(day);
    expect(effortPopoverHtml({ ...pond.effort, earlier: { lastWorkMs: 0 } }, "/x", (s) => s)).toContain(">earlier</span>");
    expect(effortPopoverHtml({ ...pond.effort, earlier: undefined }, "/x", (s) => s)).toContain('st-shipped">shipped</span>');
  });

  test("the sub-fold's row: a page count, a toggle, and inert when the open page holds it open", () => {
    const sub = of(rail({ tab: "efforts" }), "earlier-in")[0]!;
    const html = earlierInHtml(sub, "why");
    expect(html).toContain("Earlier in this effort");
    expect(html).toContain(">5 pages</span>");
    expect(html).toContain('data-fold-key="earlier-in:shed" aria-expanded="false"');
    expect(earlierInHtml({ ...sub, forcedOpen: true, folded: false, members: sub.members.slice(0, 1) }, "why")).toMatch(/disabled title="Open: why · 1 page"/);
  });

  test("the error line says the list is missing, in plain words", () => {
    expect(railEarlierErrorHtml({ kind: "earlier-error", section: "series" })).toContain("could not be read");
  });
});
