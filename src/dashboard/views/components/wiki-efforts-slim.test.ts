/**
 * The pod's slim effort file drawn by the reader (plan `muninn-wiki-rail-tabs`,
 * slice 5): the body `GET /api/wiki/efforts` builds (`effortsGetBody`), joined
 * with a pod listing that has upload times and no git or worked time. The rail
 * draws it with no change of its own; the head card and the effort page, on
 * the slim flag, leave out every text that would state activity, confidence,
 * a theme, a related effort or when the map was organized, and the same body
 * without the flag shows that each of those texts would otherwise be there.
 */

import { describe, expect, test } from "bun:test";
import { effortsGetBody, type EffortsFile } from "../../../wiki/work-map/efforts-file.ts";
import { osloDay } from "../../../wiki/work-map/ids.ts";
import { DEFAULT_ACTIVITY_WEIGHTS } from "./wiki-activity-rank.ts";
import { effortView } from "./wiki-effort-page.ts";
import { railEarlierOf, railEffortIndex } from "./wiki-effort-rail.ts";
import type { WikiFilters, WikiListing } from "./wiki-filter.ts";
import { headCardHtml, type HeadCardInput } from "./wiki-head-card.ts";
import { railInputFor, type RailViewer, type RailWikiFacts } from "./wiki-rail-input.ts";
import { buildRail, type RailEntry, type RailModel } from "./wiki-recents.ts";

const RUN = Date.UTC(2026, 11, 18, 5, 0);
const NOW = Date.UTC(2026, 11, 20, 12, 0);

const FILE: EffortsFile = {
  version: 1,
  runAtMs: RUN,
  placed: "2026-12-10",
  efforts: [
    {
      id: "harbour", name: "Harbour work", state: "active",
      pages: [{ id: "plans/harbour-b.mdx", role: "report", derivedFrom: "plans/harbour.mdx" }, { id: "plans/harbour.mdx", role: "plan" }],
    },
    { id: "lighthouse", name: "Lighthouse work", state: "quiet", parent: "harbour", pages: [{ id: "plans/lighthouse.mdx", role: "plan" }] },
  ],
  earlier: {
    entries: [
      {
        id: "pier", name: "Pier work", state: "shipped", lastWork: "2026-03-02",
        pages: [{ id: "archive/pier-b.mdx", role: "report", source: "map" }, { id: "archive/pier.mdx", role: "plan", source: "map" }],
      },
    ],
    edges: [{ id: "pier", from: [["archive/pier-b.mdx", "archive/pier.mdx"]] }],
  },
};
const BODY = effortsGetBody("pod", FILE, NOW - 3_600_000);

/** A page as the pod's mirror lists it: an upload time, no git or worked time. */
const pod = (relPath: string, over: Partial<WikiListing> = {}): WikiListing =>
  ({
    relPath, name: relPath.slice(relPath.lastIndexOf("/") + 1).replace(/\.[^.]+$/, ""), title: relPath, type: "plan", domain: "",
    tags: [], aliases: [], linkCount: 0, backlinkCount: 0, mtimeMs: NOW - 3_600_000, ...over,
  }) as WikiListing;
const PAGES: WikiListing[] = [
  pod("plans/harbour.mdx"),
  pod("plans/harbour-b.mdx"),
  pod("plans/lighthouse.mdx"),
  pod("archive/pier.mdx"),
  pod("archive/pier-b.mdx"),
  // In no effort, uploaded after the run: still not «Not in an effort yet».
  pod("plans/loose.mdx", { mtimeMs: NOW - 60_000 }),
];

const FACTS: RailWikiFacts = {
  allPages: PAGES, projects: {}, activityWeights: DEFAULT_ACTIVITY_WEIGHTS, workedGate: null, work: null,
  efforts: railEffortIndex(BODY.map, PAGES, NOW, { folders: true }),
  mapRunAtMs: BODY.map.runAtMs,
  earlier: railEarlierOf(BODY.map, PAGES, NOW, BODY.earlier),
};
const INERT: WikiFilters = { q: "", domain: "", folder: "", type: "", tag: "", status: "", followups: "", waiting: "", project: "", jira: "" };
const VIEWER: RailViewer = { mode: "updated", now: NOW, filters: INERT, showRetired: false, familiesOn: false, effortsOn: true, pins: [], openFolds: [], tab: "efforts" };
const rail = (over: Partial<RailViewer> = {}): RailModel => buildRail(railInputFor(FACTS, { ...VIEWER, ...over }));
const of = <K extends RailEntry["kind"]>(m: RailModel, kind: K) => m.entries.filter((e): e is Extract<RailEntry, { kind: K }> => e.kind === kind);

describe("the rail on a slim map, unchanged", () => {
  test("the Efforts tab lists both living efforts, the sub-effort under its parent, with the tree", () => {
    const m = rail({ openFolds: ["effort:harbour"] });
    expect(of(m, "effort").map((e) => [e.effort.id, !!e.sub])).toEqual([["harbour", false], ["lighthouse", true]]);
    const rows = of(m, "row").filter((r) => r.page.relPath.startsWith("plans/harbour"));
    expect(rows.map((r) => [r.page.relPath, r.tree?.level])).toEqual([["plans/harbour.mdx", 0], ["plans/harbour-b.mdx", 1]]);
    expect(m.tabs).toMatchObject({ efforts: 2 });
  });

  test("«Not in an effort yet» is never drawn: no page is newer than the run without git times", () => {
    for (const tab of ["efforts", "latest", "earlier"] as const) {
      expect(of(rail({ tab }), "row").filter((r) => r.section === "unplaced")).toEqual([]);
    }
  });

  test("the Earlier tab: the earlier effort with its file day, the chips' counts, the loose page under «Not in an effort»", () => {
    const m = rail({ tab: "earlier" });
    const pier = of(m, "effort").find((e) => e.effort.id === "pier")!;
    expect(osloDay(pier.effort.earlier!.lastWorkMs)).toBe("2026-03-02");
    expect(of(m, "earlier-chips")[0]!.counts).toMatchObject({ all: 1, none: 1 });
    expect(m.entries[0]).toMatchObject({ kind: "tab-head" });
    const none = rail({ tab: "earlier", earlierChip: "none" });
    expect(of(none, "row").map((r) => r.page.relPath)).toEqual(["plans/loose.mdx"]);
    // The pier's tree is drawn from the file's pair.
    const open = of(rail({ tab: "earlier", openFolds: ["earlier:pier"] }), "row").filter((r) => r.page.relPath.startsWith("archive/"));
    expect(open.map((r) => [r.page.relPath, r.tree?.level])).toEqual([["archive/pier.mdx", 0], ["archive/pier-b.mdx", 1]]);
  });
});

/** Every text the head card or the effort page would print as fact from an empty field. */
const MADE_UP = [/commit/i, /session/i, /confidence/i, /No theme/, /in no theme/, /Related efforts/, /organized/, /Work map from/, /active \d+ d ago|active today|active yesterday/, /wiki-ef-strip/, /wiki-hc-spark/, /last worked/];
const madeUp = (html: string) => MADE_UP.filter((re) => re.test(html)).map(String);

const headInput = (slim: boolean): HeadCardInput => ({
  page: PAGES[1]!, pages: PAGES, now: NOW, map: BODY.map, doneFor: () => new Set(), hrefFor: (r) => `/wiki?relPath=${r}`, editHtml: "",
  lang: "en", cost: null, fold: { overview: false, all: true }, lens: "all", slim,
});

describe("the head card on a slim map", () => {
  test("the name, the state word and the pages; no activity and no run time", () => {
    const html = headCardHtml(headInput(true));
    expect(html).toContain("Harbour work");
    expect(html).toContain("effort-active");
    expect(html).toContain('data-series-go="plans/harbour.mdx"');
    expect(madeUp(html)).toEqual([]);
  });

  test("the same map without the flag prints them, so the flag is what leaves them out", () => {
    expect(madeUp(headCardHtml(headInput(false)))).toEqual(expect.arrayContaining(["/commit/i", "/session/i", "/Work map from/", "/wiki-ef-strip/", "/wiki-hc-spark/"]));
  });
});

const effortInput = (id: string, slim: boolean) => ({
  map: BODY.map, earlier: BODY.earlier, pages: PAGES, id, wiki: "pod", startHref: "/wiki?wiki=pod",
  hrefFor: (r: string) => `/wiki?relPath=${r}`, effortHref: (x: string) => `/wiki?effort=${x}`, now: NOW, slim,
});

describe("the effort page on a slim map", () => {
  test("a living effort: name, state, pages as a tree; no theme, confidence, activity, related efforts or run time", () => {
    const view = effortView(effortInput("harbour", true));
    expect(view.article).toContain("<h1>Harbour work</h1>");
    expect(view.article).toContain("wm-state-active");
    expect(view.article).toContain('data-depth="1"');
    expect(madeUp(view.article)).toEqual([]);
    expect(madeUp(view.connections)).toEqual([]);
    const full = effortView(effortInput("harbour", false));
    expect(madeUp(full.article + full.connections)).toEqual(expect.arrayContaining(["/confidence/i", "/No theme/", "/in no theme/", "/Related efforts/", "/organized/", "/wiki-ef-strip/"]));
  });

  test("an earlier effort: «earlier» and the file's day", () => {
    const view = effortView(effortInput("pier", true));
    expect(view.article).toContain("<h1>Pier work</h1>");
    expect(view.article).toContain("last worked on 2026-03-02");
    expect(madeUp(view.article.replace("last worked on 2026-03-02", ""))).toEqual([]);
  });

  test("an id the file does not hold: no «Your work card» on the read slice", () => {
    const view = effortView(effortInput("held-back", true));
    expect(view.article).not.toContain("Your work card");
    expect(effortView(effortInput("held-back", false)).article).toContain("Your work card");
  });
});
