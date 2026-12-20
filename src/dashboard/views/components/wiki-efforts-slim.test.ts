/**
 * The pod's slim effort file drawn by the reader (plan `muninn-wiki-rail-tabs`,
 * slice 5): the body `GET /api/wiki/efforts` builds (`effortsGetBody`), joined
 * with a pod listing that has upload times and no git or worked time. The rail
 * draws it as on the laptop except that, on the slim flag, an earlier effort's
 * open-or-finished state is dated by its file day and no effort heading prints
 * an age; the head card and the effort page, on the flag, leave out every text
 * that would state activity, confidence, a theme, a related effort or an
 * organize run (the effort page rendered for a living effort, an earlier one,
 * one with «Earlier in this effort» pages and one with moved pages), and the
 * same body without the flag shows that each of those texts would otherwise
 * be there.
 */

import { describe, expect, test } from "bun:test";
import { effortsGetBody, type EffortsFile } from "../../../wiki/work-map/efforts-file.ts";
import { osloDay } from "../../../wiki/work-map/ids.ts";
import { DEFAULT_ACTIVITY_WEIGHTS } from "./wiki-activity-rank.ts";
import { effortView } from "./wiki-effort-page.ts";
import { earlierInHtml, effortHeadingHtml } from "./wiki-effort-heading.ts";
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

describe("the rail on a slim map, as on the laptop", () => {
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

describe("the Earlier tab's chips on a slim map date an earlier effort by its file day", () => {
  // Every plan of the entry is proposed, uploaded an hour ago: only its
  // `lastWork` can tell a parked effort from an open one.
  const JETTY = [pod("plans/jetty.mdx", { plan_status: "proposed" }), pod("plans/jetty-b.mdx", { plan_status: "proposed" })];
  const factsWith = (lastWork: string | undefined, slim: boolean): RailWikiFacts => {
    const body = effortsGetBody("pod", {
      ...FILE,
      earlier: {
        entries: [{ id: "jetty", name: "Jetty work", state: "quiet", ...(lastWork ? { lastWork } : {}), pages: [{ id: "plans/jetty.mdx", role: "plan", source: "map" }, { id: "plans/jetty-b.mdx", role: "plan", source: "map" }] }],
        edges: [],
      },
    }, NOW - 3_600_000);
    const pages = [...PAGES, ...JETTY];
    return {
      ...FACTS, allPages: pages, efforts: railEffortIndex(body.map, pages, NOW, { folders: true }), mapRunAtMs: body.map.runAtMs,
      earlier: railEarlierOf(body.map, pages, NOW, body.earlier), ...(slim ? { slim: true } : {}),
    };
  };
  const chips = (f: RailWikiFacts) => of(buildRail(railInputFor(f, { ...VIEWER, tab: "earlier" })), "earlier-chips")[0]!.counts;

  test("last worked more than 60 days back: parked, so finished", () => {
    expect(chips(factsWith("2026-09-01", true))).toMatchObject({ all: 1, open: 0, finished: 1 });
  });

  test("last worked recently: proposed, so an open end", () => {
    expect(chips(factsWith("2026-12-01", true))).toMatchObject({ all: 1, open: 1, finished: 0 });
  });

  test("no `lastWork` in the file: parked, so finished, never an open end from an upload time", () => {
    expect(chips(factsWith(undefined, true))).toMatchObject({ all: 1, open: 0, finished: 1 });
  });

  test("without the slim flag the listing's times decide, as on the laptop", () => {
    expect(chips(factsWith("2026-09-01", false))).toMatchObject({ all: 1, open: 1, finished: 0 });
  });
});

describe("effort headings on a slim map print no age", () => {
  // harbour also holds an earlier page, so its open fold draws «Earlier in this effort».
  const body = effortsGetBody("pod", {
    ...FILE,
    earlier: { ...FILE.earlier, entries: [...FILE.earlier.entries, { id: "harbour", name: "Harbour work", state: "active", lastWork: "2026-02-01", pages: [{ id: "archive/harbour-old.mdx", role: "plan", source: "map" }] }] },
  }, NOW - 3_600_000);
  // Uploaded 22 hours ago: an age a heading would print as «22h».
  const pages = [...PAGES, pod("archive/harbour-old.mdx")].map((p) => ({ ...p, mtimeMs: NOW - 22 * 3_600_000 }));
  const facts: RailWikiFacts = {
    ...FACTS, allPages: pages, efforts: railEffortIndex(body.map, pages, NOW, { folders: true }),
    earlier: railEarlierOf(body.map, pages, NOW, body.earlier), slim: true,
  };
  const headings = (slim: boolean): string[] =>
    (["efforts", "earlier", "latest"] as const).flatMap((tab) =>
      buildRail(railInputFor(facts, { ...VIEWER, tab, openFolds: ["effort:harbour", "earlier:pier", "within:harbour"] })).entries.flatMap((e) =>
        e.kind === "effort"
          ? [effortHeadingHtml(e, NOW, new Set(), { href: "/x", forcedWhy: "", ...(slim ? { slim: true } : {}) }), effortHeadingHtml(e, NOW, new Set(), { href: "/x", forcedWhy: "", summary: "", ...(slim ? { slim: true } : {}) })]
          : e.kind === "earlier-in"
            ? [earlierInHtml(e, "")]
            : [],
      ),
    );
  const AGE = [/wiki-effort-age/, /\b22h\b/, /\bago\b/, /just now/, /newest (earlier |pinned )?page/];
  const ages = (html: string) => AGE.filter((re) => re.test(html)).map(String);

  test("the Efforts tab's effort and sub-effort, «Earlier in this effort» and the Earlier tab's effort, in both lenses", () => {
    const html = headings(true);
    expect(html.filter((h) => h.includes('data-effort="harbour"')).length).toBeGreaterThan(0);
    expect(html.filter((h) => h.includes('data-effort="lighthouse"')).length).toBeGreaterThan(0);
    expect(html.filter((h) => h.includes('data-effort="pier"')).length).toBeGreaterThan(0);
    expect(html.some((h) => h.includes("data-earlier-in"))).toBe(true);
    expect(html.flatMap(ages)).toEqual([]);
    // The earlier effort keeps the day its file holds.
    expect(html.find((h) => h.includes('data-effort="pier"'))).toContain("2026-03-02");
  });

  test("the same headings without the flag print the upload age, so the flag is what leaves it out", () => {
    expect(headings(false).flatMap(ages)).toEqual(expect.arrayContaining(["/wiki-effort-age/", "/\\b22h\\b/"]));
  });

  test("the head card and the effort page print no age from an upload time", () => {
    const card = headCardHtml({ ...headInput(true), pages, page: pages[1]! });
    expect(ages(card)).toEqual([]);
    const view = effortView({ ...effortInput("harbour", true), map: body.map, earlier: body.earlier, pages });
    expect(ages(view.article + view.connections)).toEqual([]);
  });
});

/** Every text the head card or the effort page would print as fact from an
 *  empty field. `organi[sz]e` and «the run» are any statement about an
 *  organize run. */
const MADE_UP = [/commit/i, /session/i, /confidence/i, /No theme/, /in no theme/, /Related efforts/, /organi[sz]e/i, /\bthe (last |nightly )?run\b/i, /Work map from/, /active \d+ d ago|active today|active yesterday/, /wiki-ef-strip/, /wiki-hc-spark/, /last worked/];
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
    expect(madeUp(full.article + full.connections)).toEqual(expect.arrayContaining(["/confidence/i", "/No theme/", "/in no theme/", "/Related efforts/", "/organi[sz]e/i", "/wiki-ef-strip/"]));
  });

  test("an earlier effort: «earlier» and the file's day", () => {
    const view = effortView(effortInput("pier", true));
    expect(view.article).toContain("<h1>Pier work</h1>");
    expect(view.article).toContain("last worked on 2026-03-02");
    expect(madeUp(view.article.replace("last worked on 2026-03-02", ""))).toEqual([]);
  });

  // harbour holds an earlier page; lighthouse's page now names harbour in its
  // own `effort:`, so lighthouse shows it as moved.
  const withEarlierAndMoved = () => {
    const body = effortsGetBody("pod", {
      ...FILE,
      earlier: { ...FILE.earlier, entries: [...FILE.earlier.entries, { id: "harbour", name: "Harbour work", state: "active", lastWork: "2026-02-01", pages: [{ id: "archive/harbour-old.mdx", role: "plan", source: "map" }] }] },
    }, NOW - 3_600_000);
    const pages = [...PAGES.filter((p) => p.relPath !== "plans/lighthouse.mdx"), pod("plans/lighthouse.mdx", { effort: "harbour" } as Partial<WikiListing>), pod("archive/harbour-old.mdx")];
    return (id: string, slim: boolean) => effortView({ ...effortInput(id, slim), map: body.map, earlier: body.earlier, pages });
  };

  test("every kind of effort states no organize run: living, earlier, with earlier pages, with moved pages", () => {
    const view = withEarlierAndMoved();
    const harbour = view("harbour", true);
    expect(harbour.article).toContain("Earlier in this effort");
    expect(harbour.article).toContain("Older pages of this effort.");
    const lighthouse = view("lighthouse", true);
    expect(lighthouse.article).toContain("Moved to another effort");
    expect(lighthouse.article).toContain("These pages name another effort in their own <code>effort:</code>.");
    expect(lighthouse.article).toContain("Every page of this effort moved to another effort.");
    for (const v of [harbour, lighthouse, effortView(effortInput("harbour", true)), effortView(effortInput("pier", true))]) {
      expect(madeUp((v.article + v.connections).replace("last worked on 2026-03-02", ""))).toEqual([]);
    }
  });

  test("the same efforts without the flag keep the laptop's texts word for word", () => {
    const view = withEarlierAndMoved();
    expect(view("harbour", false).article).toContain("Older pages of this effort; the last organize run did not place them.");
    expect(view("lighthouse", false).article).toContain("These pages name another effort in their own <code>effort:</code> since the last organize run.");
    expect(view("lighthouse", false).article).toContain("Every page of this effort moved to another effort since the run.");
  });

  test("an id the file does not hold: no «Your work card» on the read slice", () => {
    const view = effortView(effortInput("held-back", true));
    expect(view.article).not.toContain("Your work card");
    expect(effortView(effortInput("held-back", false)).article).toContain("Your work card");
  });

  test("an id the file does not hold: only that it is not published, and the way back; no organize run", () => {
    const view = effortView(effortInput("held-back", true));
    expect(view.article).toContain("This effort is not among the published efforts.");
    expect(view.article).toContain('>Back to the overview</a>');
    expect(madeUp(view.article + view.connections)).toEqual([]);
    expect(view.connections).not.toContain("no longer in the map");
    // The laptop's text, word for word.
    const full = effortView(effortInput("held-back", false));
    expect(full.article).toContain("This effort is no longer in the map. A later organize run dropped or renamed it.");
    expect(full.connections).toContain("This effort is no longer in the map.");
    expect(madeUp(full.article)).toContain("/organi[sz]e/i");
  });
});
