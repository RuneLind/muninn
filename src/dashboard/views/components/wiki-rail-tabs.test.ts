/**
 * The rail's tabs (plan `muninn-wiki-rail-tabs`, PR 1): in effort mode
 * `buildRail` draws one of three lists (Efforts, Latest, Earlier); outside it,
 * and under a query or a Jira filter (D14), exactly today's list. One fixture
 * wiki with a work map, through `railInputFor` and `railEffortIndex` as the
 * reader assembles it.
 */

import { describe, expect, test } from "bun:test";
import { railInputFor, type RailViewer, type RailWikiFacts } from "./wiki-rail-input.ts";
import { buildRail, latestDayLabel, LATEST_ROWS_STEP, type RailEntry, type RailModel } from "./wiki-recents.ts";
import { orderRailEfforts, parseRailTab, railEffortIndex, railTabLabel, type RailEffort, type RailTab } from "./wiki-effort-rail.ts";
import { DEFAULT_ACTIVITY_WEIGHTS } from "./wiki-activity-rank.ts";
import { railElsewhereHtml, railTabRowHtml } from "./wiki-rail-tabs-view.ts";
import type { AnyWorkMap } from "../../../wiki/work-map/join.ts";
import type { WikiFilters, WikiListing } from "./wiki-filter.ts";

const NOW = Date.UTC(2026, 11, 19, 12, 0);
const DAY = 86_400_000;
const RUN = NOW - 12 * 3_600_000;

function page(over: Partial<WikiListing> & { relPath: string }): WikiListing {
  return {
    name: over.relPath.slice(over.relPath.lastIndexOf("/") + 1).replace(/\.[^.]+$/, ""),
    title: over.relPath,
    type: "note",
    domain: "ai",
    tags: [],
    aliases: [],
    linkCount: 0,
    backlinkCount: 0,
    ...over,
  } as WikiListing;
}
const aged = (relPath: string, days: number, over: Partial<WikiListing> = {}) =>
  page({ relPath, gitCreatedMs: NOW - 400 * DAY, gitTouchedMs: NOW - days * DAY, ...over });

const INERT: WikiFilters = { q: "", domain: "", folder: "", type: "", tag: "", status: "", followups: "", waiting: "", project: "", jira: "" };

const FILLER = Array.from({ length: 65 }, (_, i) => aged(`notes/filler-${String(i).padStart(2, "0")}.md`, 50 + i));
const PAGES: WikiListing[] = [
  aged("plans/alpha.mdx", 1, { type: "plan" }),
  aged("plans/alpha-notes.md", 10),
  aged("plans/sub.mdx", 2, { type: "plan" }),
  aged("plans/gamma.mdx", 3, { type: "plan" }),
  aged("plans/delta.mdx", 5, { type: "plan" }),
  aged("plans/eps.mdx", 6, { type: "plan" }),
  aged("plans/beta.mdx", 40, { type: "plan", project: "beta" }),
  aged("archive/old-1.mdx", 45, { series: "old", seriesLabel: "Old work", plan_status: "shipped" }),
  aged("archive/old-2.mdx", 46, { series: "old", plan_status: "shipped" }),
  page({ relPath: "notes/fresh.md", gitCreatedMs: NOW - 2 * 3_600_000, gitTouchedMs: NOW - 2 * 3_600_000 }),
  aged("log.md", 0.1),
  aged("index.md", 0.2),
  ...FILLER,
];

const effort = (id: string, state: string, pages: string[], parent?: string) => ({
  id, name: id.toUpperCase(), aliases: [], oneLine: "", state, pages: pages.map((p) => ({ id: p, role: "plan" })),
  why: "", confidence: 1, next: "", related: [], daily: [], ...(parent ? { parent } : {}),
});
const MAP = {
  version: 1, wiki: "w", runAtMs: RUN, model: "m",
  coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
  summary: "", needsYou: [], themes: [], loose: [],
  efforts: [
    effort("beta", "quiet", ["plans/beta.mdx"]),
    effort("alpha", "active", ["plans/alpha.mdx", "plans/alpha-notes.md"]),
    effort("alpha-sub", "active", ["plans/sub.mdx"], "alpha"),
    effort("gamma", "active", ["plans/gamma.mdx"]),
    effort("delta", "active", ["plans/delta.mdx"]),
    effort("eps", "blocked", ["plans/eps.mdx"]),
  ],
} as unknown as AnyWorkMap;

const INDEX = railEffortIndex(MAP, PAGES, NOW, { folders: true });
const FACTS: RailWikiFacts = {
  allPages: PAGES,
  projects: { beta: 1 },
  activityWeights: DEFAULT_ACTIVITY_WEIGHTS,
  workedGate: null,
  work: null,
  efforts: INDEX,
  mapRunAtMs: RUN,
};
const VIEWER: RailViewer = {
  mode: "updated",
  now: NOW,
  filters: INERT,
  showRetired: false,
  familiesOn: false,
  effortsOn: true,
  pins: [],
  openFolds: [],
};

const rail = (over: Partial<RailViewer> = {}, facts: Partial<RailWikiFacts> = {}): RailModel =>
  buildRail(railInputFor({ ...FACTS, ...facts }, { ...VIEWER, ...over, filters: { ...INERT, ...(over.filters ?? {}) } }));
const of = <K extends RailEntry["kind"]>(m: RailModel, kind: K) => m.entries.filter((e): e is Extract<RailEntry, { kind: K }> => e.kind === kind);
const rels = (m: RailModel, section?: string) => of(m, "row").filter((e) => !section || e.section === section).map((e) => e.page.relPath);

describe("the Efforts tab", () => {
  const m = rail({ tab: "efforts" });
  const heads = of(m, "effort");

  test("lists every effort with a page, not only those Activity ranks, newest work first", () => {
    expect(heads.map((e) => e.effort.id)).toEqual(["alpha", "alpha-sub", "gamma", "delta", "eps", "beta"]);
    expect(m.tabs).toEqual({ tab: "efforts", efforts: 6, earlier: 1, themes: false });
  });

  test("a sub-effort sits right under its parent, marked for the indent", () => {
    expect(heads.find((e) => e.effort.id === "alpha-sub")?.sub).toBe(true);
    expect(heads.filter((e) => e.sub).length).toBe(1);
    expect(heads[1]!.effort.parent).toBe("alpha");
  });

  test("the first three moving efforts start open; a stored close keeps one closed", () => {
    expect(heads.filter((e) => !e.folded).map((e) => e.effort.id)).toEqual(["alpha", "alpha-sub", "gamma"]);
    const closed = of(rail({ tab: "efforts", openFolds: ["closed:effort:gamma"] }), "effort");
    expect(closed.filter((e) => !e.folded).map((e) => e.effort.id)).toEqual(["alpha", "alpha-sub"]);
  });

  test("no Pick up, no Activity, no Other pages: the head, the folds and «Not in an effort yet»", () => {
    expect(m.entries[0]).toMatchObject({ kind: "tab-head", tab: "efforts", label: "6 efforts" });
    expect(of(m, "pickup")).toEqual([]);
    expect(of(m, "header").map((h) => h.label)).toEqual(["Not in an effort yet"]);
    expect(rels(m, "unplaced")).toEqual(["notes/fresh.md"]);
  });

  test("the count is every page of the list, a closed heading's included", () => {
    // 7 effort pages + the fresh page; the closed delta, eps and beta folds draw no row.
    expect(m.shown).toBe(8);
    expect(rels(m).length).toBeLessThan(8);
  });

  test("pinned rows head the list; the pinned page is a ghost in its open fold", () => {
    const p = rail({ tab: "efforts", pins: ["plans/alpha-notes.md", "notes/filler-00.md"] });
    expect(p.entries[1]).toMatchObject({ kind: "header", label: "Pinned" });
    expect(rels(p, "pinned")).toEqual(["plans/alpha-notes.md", "notes/filler-00.md"]);
    expect(of(p, "ghost").map((g) => g.page.relPath)).toEqual(["plans/alpha-notes.md"]);
    expect(p.shown).toBe(9);
  });

  test("facets narrow it: an effort with no page left is hidden", () => {
    const f = rail({ tab: "efforts", filters: { ...INERT, project: "beta" } });
    expect(of(f, "effort").map((e) => e.effort.id)).toEqual(["beta"]);
    expect(f.tabs?.efforts).toBe(1);
  });

  test("the open page in a closed fold forces it open, and no pointer line is drawn", () => {
    const o = rail({ tab: "efforts", openRelPath: "plans/beta.mdx" });
    expect(of(o, "effort").find((e) => e.effort.id === "beta")).toMatchObject({ folded: false, forcedOpen: true });
    expect(of(o, "elsewhere")).toEqual([]);
  });
});

describe("the Latest tab", () => {
  const m = rail({ tab: "latest" });

  test("every page in the sort's order, 60 rows and then «Show more», Bookkeeping at the foot", () => {
    const rows = rels(m, "latest");
    expect(rows.length).toBe(LATEST_ROWS_STEP);
    expect(rows.slice(0, 4)).toEqual(["notes/fresh.md", "plans/alpha.mdx", "plans/sub.mdx", "plans/gamma.mdx"]);
    expect(of(m, "latest-more")).toEqual([{ kind: "latest-more", section: "latest", hidden: 15, step: 15 }]);
    expect(of(m, "header")).toMatchObject([{ label: "Bookkeeping", section: "meta", count: 2, folded: true }]);
    expect(m.shown).toBe(PAGES.length);
    expect(rels(rail({ tab: "latest", latestLimit: 120 }), "latest").length).toBe(75);
  });

  test("day labels under a date sort, none under Title", () => {
    // Dates from local-time constructors around a local `now`, so the labels
    // hold in every time zone the suite runs in.
    const now = new Date(2026, 11, 19, 15).getTime();
    const at = (y: number, mo: number, d: number, h: number) => new Date(y, mo, d, h).getTime();
    const local = [
      page({ relPath: "plans/today.md", gitCreatedMs: at(2026, 0, 1, 12), gitTouchedMs: at(2026, 11, 19, 9) }),
      page({ relPath: "plans/yesterday.md", gitCreatedMs: at(2026, 0, 1, 12), gitTouchedMs: at(2026, 11, 18, 12) }),
      page({ relPath: "plans/week.md", gitCreatedMs: at(2026, 0, 1, 12), gitTouchedMs: at(2026, 11, 15, 12) }),
      page({ relPath: "plans/month.md", gitCreatedMs: at(2026, 0, 1, 12), gitTouchedMs: at(2026, 11, 3, 12) }),
      page({ relPath: "plans/nov.md", gitCreatedMs: at(2026, 0, 1, 12), gitTouchedMs: at(2026, 10, 20, 12) }),
    ];
    const map = { ...(MAP as object), runAtMs: now - 3_600_000, efforts: [effort("today", "active", ["plans/today.md"])] } as unknown as AnyWorkMap;
    const facts = { allPages: local, efforts: railEffortIndex(map, local, now, { folders: true }), mapRunAtMs: now - 3_600_000 };
    const dated = rail({ tab: "latest", now }, facts);
    expect(of(dated, "day").map((d) => d.label)).toEqual(["Today", "Yesterday", "This week", "Earlier this month", "November 2026"]);
    expect(of(rail({ tab: "latest", mode: "title", now }, facts), "day")).toEqual([]);
  });

  test("a row names its effort in a chip; a page in no effort has none", () => {
    const rows = of(m, "row");
    expect(rows.find((r) => r.page.relPath === "plans/sub.mdx")?.effortChip?.id).toBe("alpha-sub");
    expect(rows.find((r) => r.page.relPath === "notes/fresh.md")?.effortChip).toBeUndefined();
  });

  test("the open page beyond the cut is drawn too", () => {
    const o = rail({ tab: "latest", openRelPath: "notes/filler-64.md" });
    expect(rels(o, "latest")).toContain("notes/filler-64.md");
    expect(of(o, "elsewhere")).toEqual([]);
  });
});

describe("the Earlier tab", () => {
  test("today's shelf by its own rules, without its own header; the count is its pages", () => {
    const m = rail({ tab: "earlier", openFolds: ["section:earlier-work"] });
    expect(m.entries[0]).toMatchObject({ kind: "tab-head", label: "1 series" });
    expect(of(m, "shelf")).toMatchObject([{ series: 1, folded: false }]);
    expect(of(m, "header")).toEqual([]);
    expect(m.shown).toBe(2);
  });
});

describe("the open page in another tab (D15)", () => {
  test("names the tab that holds it, the most specific first", () => {
    const fromLatest = rail({ tab: "latest", openRelPath: "plans/gamma.mdx" });
    expect(of(fromLatest, "elsewhere")).toEqual([]);
    const fromEfforts = rail({ tab: "efforts", openRelPath: "archive/old-1.mdx" });
    expect(of(fromEfforts, "elsewhere")).toMatchObject([{ tab: "earlier" }]);
    const fromEarlier = rail({ tab: "earlier", openRelPath: "plans/gamma.mdx" });
    expect(of(fromEarlier, "elsewhere")).toMatchObject([{ tab: "efforts" }]);
    const filler = rail({ tab: "efforts", openRelPath: "notes/filler-03.md" });
    expect(of(filler, "elsewhere")).toMatchObject([{ tab: "latest" }]);
  });

  test("names the page alone when the facets filter it out", () => {
    const m = rail({ tab: "efforts", openRelPath: "plans/gamma.mdx", filters: { ...INERT, project: "beta" } });
    const line = of(m, "elsewhere");
    expect(line).toMatchObject([{ tab: null }]);
    expect(line[0]!.page.relPath).toBe("plans/gamma.mdx");
    expect(railElsewhereHtml(line[0]!, false)).not.toContain("data-rail-tab-go");
  });
});

describe("where the tabs are not drawn", () => {
  test("a query draws today's flat list (D14)", () => {
    const tabbed = rail({ tab: "efforts", filters: { ...INERT, q: "alpha" } });
    const plain = rail({ filters: { ...INERT, q: "alpha" } });
    expect(tabbed).toEqual(plain);
    expect(tabbed.tabs).toBeUndefined();
  });

  test("a Jira filter draws today's list with every fold open (D14)", () => {
    const tabbed = rail({ tab: "latest", filters: { ...INERT, jira: "MELO-1" } });
    expect(tabbed).toEqual(rail({ filters: { ...INERT, jira: "MELO-1" } }));
    expect(tabbed.tabs).toBeUndefined();
  });

  test("buildRail itself draws no tab under a query or with every fold forced open", () => {
    const input = railInputFor(FACTS, { ...VIEWER, tab: "efforts" });
    expect(buildRail(input).tabs).toBeDefined();
    expect(buildRail({ ...input, expandAll: true }).tabs).toBeUndefined();
    expect(buildRail({ ...input, filters: { ...INERT, q: "alpha" } }).tabs).toBeUndefined();
  });

  test("«group by effort» off, no map, or the map not loaded: byte-for-byte today's rail", () => {
    for (const tab of ["efforts", "latest", "earlier"] as const) {
      expect(rail({ tab, effortsOn: false })).toEqual(rail({ effortsOn: false }));
      expect(rail({ tab }, { efforts: null })).toEqual(rail({}, { efforts: null }));
    }
    expect(of(rail({ effortsOn: false }), "tab-head")).toEqual([]);
  });

  test("effort mode with no tab handed in is today's folded Activity", () => {
    const today = rail({});
    expect(today.tabs).toBeUndefined();
    expect(of(today, "header").some((h) => h.label === "Activity")).toBe(true);
  });
});

describe("the parts", () => {
  test("orderRailEfforts: a parent takes its newest sub-effort's place; a culled page counts for nothing", () => {
    const e = (id: string, parent?: string): RailEffort => ({ id, name: id, state: "active", oneLine: "", needs: [], roles: new Map(), ...(parent ? { parent } : {}) });
    const p = e("p"), k = e("k", "p"), q = e("q"), orphan = e("o", "gone");
    const idx = new Map<string, RailEffort>([["a.md", p], ["b.md", k], ["c.md", q], ["d.md", orphan], ["e.md", q]]);
    const age: Record<string, number> = { "a.md": 50, "b.md": 1, "c.md": 10, "d.md": 5, "e.md": 0 };
    const pages = Object.keys(age).map((r) => page({ relPath: r, ...(r === "e.md" ? { culled: true } : {}) }));
    expect(orderRailEfforts(idx, pages, (x) => age[x.relPath]!).map((x) => x.id)).toEqual(["p", "k", "o", "q"]);
  });

  test("parseRailTab, the labels and the tab row", () => {
    expect(parseRailTab("latest")).toBe("latest");
    expect(parseRailTab("nope")).toBe("efforts");
    expect(railTabLabel("efforts", true)).toBe("Themes");
    const row = railTabRowHtml({ tab: "latest", efforts: 14, earlier: 3, themes: false });
    expect(row).toContain('data-rail-tab="latest" aria-selected="true"');
    expect(row.match(/wiki-rail-tab-n/g)?.length).toBe(2);
  });

  test("latestDayLabel", () => {
    const now = new Date(2026, 11, 19, 15).getTime();
    expect(latestDayLabel(new Date(2026, 11, 19, 1).getTime(), now)).toBe("Today");
    expect(latestDayLabel(new Date(2026, 11, 18, 23).getTime(), now)).toBe("Yesterday");
    expect(latestDayLabel(new Date(2026, 11, 15).getTime(), now)).toBe("This week");
    expect(latestDayLabel(new Date(2026, 11, 1).getTime(), now)).toBe("Earlier this month");
    expect(latestDayLabel(new Date(2026, 9, 1).getTime(), now)).toBe("October 2026");
    expect(latestDayLabel(0, now)).toBe("Undated");
  });

  test("latestDayLabel: «Earlier this month» is this calendar month only; last month's days all read its name", () => {
    const dec19 = new Date(2026, 11, 19, 15).getTime();
    expect(latestDayLabel(new Date(2026, 10, 25, 12).getTime(), dec19)).toBe("November 2026");
    expect(latestDayLabel(new Date(2026, 10, 19, 12).getTime(), dec19)).toBe("November 2026");
    expect(latestDayLabel(new Date(2026, 10, 10, 12).getTime(), dec19)).toBe("November 2026");
    expect(latestDayLabel(new Date(2026, 11, 5, 12).getTime(), dec19)).toBe("Earlier this month");
    const dec2 = new Date(2026, 11, 2, 15).getTime();
    expect(latestDayLabel(new Date(2026, 10, 20, 12).getTime(), dec2)).toBe("November 2026");
    // The same month a year back is that month, not this one.
    expect(latestDayLabel(new Date(2025, 11, 5, 12).getTime(), dec19)).toBe("December 2025");
  });
});

// A themes map's first tab says Themes.
test("a themes map: the first tab is Themes, its head counts themes", () => {
  const THEMES = {
    kind: "themes", version: 1, wiki: "j", runAtMs: RUN, model: "m", summary: "", needsYou: [], loose: [], retired: [],
    efforts: [{ id: "t1", name: "T1", oneLine: "", state: "new", domain: "ai", pages: [{ id: "plans/alpha.mdx", role: "source" }], hubs: [], readFirst: [], takeaway: "", disagreement: "", confidence: 1, related: [], weekly: [], trend: { recent: 1, earlier: 0 } }],
  } as unknown as AnyWorkMap;
  const m = rail({ tab: "efforts" as RailTab }, { efforts: railEffortIndex(THEMES, PAGES, NOW) });
  expect(m.tabs?.themes).toBe(true);
  expect(m.entries[0]).toMatchObject({ kind: "tab-head", label: "1 theme" });
});

test("a themes map with a facet hiding every theme page: still Themes in the tab row and «0 themes» in the head", () => {
  const THEMES = {
    kind: "themes", version: 1, wiki: "j", runAtMs: RUN, model: "m", summary: "", needsYou: [], loose: [], retired: [],
    efforts: [{ id: "t1", name: "T1", oneLine: "", state: "new", domain: "ai", pages: [{ id: "plans/alpha.mdx", role: "source" }], hubs: [], readFirst: [], takeaway: "", disagreement: "", confidence: 1, related: [], weekly: [], trend: { recent: 1, earlier: 0 } }],
  } as unknown as AnyWorkMap;
  const m = rail({ tab: "latest", openRelPath: "plans/alpha.mdx", filters: { ...INERT, project: "beta" } }, { efforts: railEffortIndex(THEMES, PAGES, NOW) });
  expect(m.tabs).toMatchObject({ tab: "latest", efforts: 0, themes: true });
  expect(railTabRowHtml(m.tabs!)).toContain(">Themes<");
  const e = rail({ tab: "efforts", filters: { ...INERT, project: "beta" } }, { efforts: railEffortIndex(THEMES, PAGES, NOW) });
  expect(e.entries[0]).toMatchObject({ kind: "tab-head", label: "0 themes" });
});

test("a themes map with a facet hiding every theme page: the line for a pinned open page in Earlier says «in Themes»", () => {
  const THEMES = {
    kind: "themes", version: 1, wiki: "j", runAtMs: RUN, model: "m", summary: "", needsYou: [], loose: [], retired: [],
    efforts: [{ id: "t1", name: "T1", oneLine: "", state: "new", domain: "ai", pages: [{ id: "plans/alpha.mdx", role: "source" }], hubs: [], readFirst: [], takeaway: "", disagreement: "", confidence: 1, related: [], weekly: [], trend: { recent: 1, earlier: 0 } }],
  } as unknown as AnyWorkMap;
  // plans/beta.mdx passes the facet and is pinned, so the Themes tab holds it.
  const m = rail(
    { tab: "earlier", pins: ["plans/beta.mdx"], openRelPath: "plans/beta.mdx", filters: { ...INERT, project: "beta" } },
    { efforts: railEffortIndex(THEMES, PAGES, NOW) },
  );
  const line = of(m, "elsewhere");
  expect(line).toMatchObject([{ tab: "efforts" }]);
  expect(railElsewhereHtml(line[0]!, m.tabs!.themes)).toContain("in Themes →");
});

test("X1 with a tab: an index whose only listed page is culled draws today's list, retired pages hidden or shown", () => {
  const culledPages = PAGES.map((p) => (p.relPath === "plans/alpha.mdx" ? { ...p, culled: true } : p));
  const only = new Map<string, RailEffort>([["plans/alpha.mdx", INDEX.get("plans/alpha.mdx")!]]);
  for (const showRetired of [false, true]) {
    const m = rail({ tab: "efforts", showRetired }, { allPages: culledPages, efforts: only });
    expect([showRetired, m.tabs]).toEqual([showRetired, undefined]);
    expect(m).toEqual(rail({ effortsOn: false, showRetired }, { allPages: culledPages, efforts: only }));
  }
});

test("X1 with a tab: an index in which no effort has a page in the listing draws today's list, no tabs", () => {
  const unlisted = new Map<string, RailEffort>([["plans/unlisted.md", INDEX.get("plans/alpha.mdx")!]]);
  const m = rail({ tab: "efforts" }, { efforts: unlisted });
  expect(m.tabs).toBeUndefined();
  expect(m).toEqual(rail({ effortsOn: false }));
  // A facet that hides every effort page keeps the tabs: «0 efforts».
  const f = rail({ tab: "efforts", filters: { ...INERT, tag: "nothing-has-this" } });
  expect(f.tabs).toMatchObject({ tab: "efforts", efforts: 0 });
  expect(f.entries[0]).toMatchObject({ kind: "tab-head", label: "0 efforts" });
});

// ── An attachment child and a series hosted at an effort's foot (fix round 1) ─
describe("attachments and a hosted series in the tabs", () => {
  const fresh = (relPath: string, hours: number, over: Partial<WikiListing> = {}) =>
    page({ relPath, gitCreatedMs: NOW - hours * 3_600_000, gitTouchedMs: NOW - hours * 3_600_000, ...over });
  const PAGES2: WikiListing[] = [
    aged("plans/gamma.mdx", 3, { type: "plan" }),
    aged("plans/gamma-proto.html", 3.5, { type: "explainer", parent: "plans/gamma.mdx", pairedBy: "suffix" }),
    aged("plans/delta.mdx", 4, { type: "plan", series: "host", seriesLabel: "Host work" }),
    aged("plans/delta-2.mdx", 5, { type: "plan", series: "host" }),
    fresh("notes/host-fresh.md", 5, { series: "host" }),
    fresh("notes/fresh.md", 2),
    fresh("notes/fresh-proto.html", 2, { type: "explainer", parent: "notes/fresh.md", pairedBy: "suffix" }),
    aged("notes/old.md", 60),
  ];
  const MAP2 = {
    ...(MAP as object),
    efforts: [effort("gamma", "active", ["plans/gamma.mdx", "plans/gamma-proto.html"]), effort("delta", "active", ["plans/delta.mdx", "plans/delta-2.mdx"])],
  } as unknown as AnyWorkMap;
  const facts2: Partial<RailWikiFacts> = { allPages: PAGES2, efforts: railEffortIndex(MAP2, PAGES2, NOW, { folders: true }) };

  test("the series two of whose three pages delta holds is drawn at delta's foot", () => {
    const m = rail({ tab: "efforts" }, facts2);
    expect(of(m, "group").filter((g) => g.inEffort).map((g) => `${g.inEffort!.id}:${g.foldKey}`)).toEqual(["delta:series:host"]);
  });

  test("«Not in an effort yet» leaves out a fresh member of a series hosted at an effort's foot", () => {
    const m = rail({ tab: "efforts" }, facts2);
    expect(rels(m, "unplaced")).not.toContain("notes/host-fresh.md");
    // Drawn exactly once, in the hosted series at delta's foot, once that fold is open.
    const open = rail({ tab: "efforts", openFolds: ["series:host"] }, facts2);
    expect(rels(open).filter((r) => r === "notes/host-fresh.md")).toEqual(["notes/host-fresh.md"]);
  });

  test("«Not in an effort yet» leaves out an attachment child: it folds under its parent's row", () => {
    const m = rail({ tab: "efforts" }, facts2);
    expect(rels(m, "unplaced")).not.toContain("notes/fresh-proto.html");
    const parent = of(m, "row").find((r) => r.page.relPath === "notes/fresh.md")!;
    expect(parent.children?.map((c) => c.relPath)).toEqual(["notes/fresh-proto.html"]);
  });

  test("Latest draws an attachment child an effort lists under its parent, once", () => {
    const closed = rail({ tab: "latest" }, facts2);
    const gamma = of(closed, "row").find((r) => r.page.relPath === "plans/gamma.mdx")!;
    expect(gamma.children?.map((c) => c.relPath)).toEqual(["plans/gamma-proto.html"]);
    const opened = rail({ tab: "latest", openFolds: ["plans/gamma.mdx"] }, facts2);
    expect(rels(opened, "latest").filter((r) => r === "plans/gamma-proto.html")).toEqual(["plans/gamma-proto.html"]);
  });
});

test("an open sub-effort's body is marked for the indent, its parent's is not", () => {
  const m = rail({ tab: "efforts", pins: ["plans/sub.mdx"], openFolds: ["effort:alpha-sub"] });
  const at = m.entries.findIndex((e) => e.kind === "effort" && e.effort.id === "alpha-sub");
  const next = m.entries.findIndex((e, i) => i > at && e.kind === "effort");
  const body = m.entries.slice(at + 1, next);
  expect(body.map((e) => e.kind)).toEqual(["ghost"]);
  expect(body.every((e) => "inSub" in e && e.inSub)).toBe(true);
  const parentAt = m.entries.findIndex((e) => e.kind === "effort" && e.effort.id === "alpha");
  expect(m.entries.slice(parentAt + 1, at).some((e) => "inSub" in e && e.inSub)).toBe(false);
  const open = rail({ tab: "efforts" });
  const a2 = open.entries.findIndex((e) => e.kind === "effort" && e.effort.id === "alpha-sub");
  expect(open.entries[a2 + 1]).toMatchObject({ kind: "row", inSub: true });
});

test("an open sub-effort's «+N more», hosted series fold and that fold's rows are marked too", () => {
  // Sub-effort s: ten pages (the All lens shows eight, then «+2 more»), two
  // of them in series hs, whose third page is in no effort: s holds 2 of 3,
  // so hs is drawn at s's foot.
  const sPages = Array.from({ length: 10 }, (_, i) => aged(`plans/s-${i}.md`, 2 + i, i < 2 ? { series: "hs", seriesLabel: "HS work" } : {}));
  const pages = [aged("plans/p.md", 1), ...sPages, aged("archive/hs-out.md", 30, { series: "hs" })];
  const map = {
    ...(MAP as object),
    efforts: [effort("p", "active", ["plans/p.md"]), effort("s", "active", sPages.map((x) => x.relPath), "p")],
  } as unknown as AnyWorkMap;
  const m = rail({ tab: "efforts", openFolds: ["effort:s", "series:hs"] }, { allPages: pages, efforts: railEffortIndex(map, pages, NOW, { folders: true }) });
  const at = m.entries.findIndex((e) => e.kind === "effort" && e.effort.id === "s");
  const body = m.entries.slice(at + 1);
  expect(of({ entries: body, shown: 0 }, "more")).toMatchObject([{ hidden: 2, inSub: true }]);
  expect(of({ entries: body, shown: 0 }, "group")).toMatchObject([{ foldKey: "series:hs", inSub: true }]);
  const member = of({ entries: body, shown: 0 }, "row").find((r) => r.page.relPath === "archive/hs-out.md");
  expect(member).toMatchObject({ inSub: true, member: { kind: "series" } });
  expect(body.every((e) => "inSub" in e && e.inSub)).toBe(true);
});
