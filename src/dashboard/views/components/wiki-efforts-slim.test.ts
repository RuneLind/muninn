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
 *
 * The guard at the end renders every view a slim marker can draw and reads
 * every text they print, tooltips and spoken names included, against the one
 * list of what a slim view may never say (`SLIM_NEVER`, `src/test/slim-texts.ts`).
 */

import { describe, expect, test } from "bun:test";
import { effortsGetBody, parseEffortsFile, type EffortsFile } from "../../../wiki/work-map/efforts-file.ts";
import { frameWords } from "./wiki-frame-words.ts";
import { SLIM_NEVER, slimNeverIn, slimNeverInHtml, visibleText, withoutEarlierDay } from "../../../test/slim-texts.ts";
import { osloDay } from "../../../wiki/work-map/ids.ts";
import { DEFAULT_ACTIVITY_WEIGHTS } from "./wiki-activity-rank.ts";
import { effortConnStatusHtml, effortStatusHtml, effortView } from "./wiki-effort-page.ts";
import { effortPopoverHtml, effortPopoverLabel } from "./wiki-effort-popover.ts";
import { railLensControlsHtml } from "./wiki-rail-lens-view.ts";
import { railDayLabelHtml, railEarlierChipsHtml, railEarlierErrorHtml, railElsewhereHtml, railLatestMoreHtml, railPreviewLineHtml, railTabHeadHtml, railTabRowHtml } from "./wiki-rail-tabs-view.ts";
import { earlierInHtml, effortHeadingHtml } from "./wiki-effort-heading.ts";
import { railEarlierOf, railEffortIndex } from "./wiki-effort-rail.ts";
import type { WikiFilters, WikiListing } from "./wiki-filter.ts";
import { headCardHtml, type HeadCardInput } from "./wiki-head-card.ts";
import { railInputFor, type RailViewer, type RailWikiFacts } from "./wiki-rail-input.ts";
import { buildRail, type RailEntry, type RailModel } from "./wiki-recents.ts";
import { LINKS_NOT_ASKED, type ProvenancePayload } from "../../../wiki/provenance.ts";

const RUN = Date.UTC(2026, 11, 18, 5, 0);
const NOW = Date.UTC(2026, 11, 20, 12, 0);

/** A file body as the publisher uploads it, read by the pod's own strict parse. */
const parsed = (raw: unknown): EffortsFile => {
  const file = parseEffortsFile(JSON.stringify(raw));
  if (!file) throw new Error("fixture does not parse as an effort file");
  return file;
};

const FILE: EffortsFile = parsed({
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
});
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
  const ages = slimNeverInHtml;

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
    const full = headings(false).map(visibleText).join(" ");
    expect(full).toContain(" 22h ");
    expect(full).toContain("22h ago");
  });

  test("the head card and the effort page print no age from an upload time", () => {
    const card = headCardHtml({ ...headInput(true), pages, page: pages[1]! });
    expect(ages(card)).toEqual([]);
    const view = effortView({ ...effortInput("harbour", true), map: body.map, earlier: body.earlier, pages });
    expect(ages(view.article + view.connections)).toEqual([]);
  });
});

const madeUp = slimNeverInHtml;
/** What the same view prints without the flag, as visible text. */
const shown = (html: string) => visibleText(html);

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
    const full = headCardHtml(headInput(false));
    for (const text of ["0 commits", "0 sessions", "Work map from", "Activity, last 28 days"]) expect(shown(full)).toContain(text);
    expect(full).toContain("wiki-hc-spark");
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
    for (const text of ["confidence 0%", "No theme", "in no theme", "Related efforts (0)", "From the work map organized", "Activity, last 28 days"]) {
      expect(shown(full.article + full.connections)).toContain(text);
    }
  });

  test("an earlier effort: «earlier» and the file's day", () => {
    const view = effortView(effortInput("pier", true));
    expect(view.article).toContain("<h1>Pier work</h1>");
    expect(view.article).toContain("last worked on 2026-03-02");
    expect(madeUp(withoutEarlierDay(view.article + view.connections, "2026-03-02"))).toEqual([]);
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
      expect(madeUp(withoutEarlierDay(v.article + v.connections, v === harbour || v === lighthouse ? undefined : "2026-03-02"))).toEqual([]);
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
    expect(shown(full.article)).toContain("organize run");
  });
});

describe("the guard: every view a slim marker draws says nothing the file cannot back", () => {
  // Every kind of effort in one file: a living effort with children, a
  // sub-effort, one whose page moved to another, one whose page left the
  // listing, an earlier effort with a day and one without, and a living
  // effort with «Earlier in this effort» pages.
  const file = parsed({
    version: 1,
    runAtMs: RUN,
    placed: "2026-12-10",
    efforts: [
      { id: "harbour", name: "Harbour work", state: "active", pages: [{ id: "plans/harbour-b.mdx", role: "report", derivedFrom: "plans/harbour.mdx" }, { id: "plans/harbour.mdx", role: "plan" }] },
      { id: "lighthouse", name: "Lighthouse work", state: "quiet", parent: "harbour", pages: [{ id: "plans/lighthouse.mdx", role: "plan" }] },
      { id: "skiff", name: "Skiff work", state: "cooling", pages: [{ id: "plans/skiff.mdx", role: "plan" }] },
      { id: "dock", name: "Dock work", state: "blocked", parent: "lighthouse", pages: [{ id: "plans/dock.mdx", role: "plan" }, { id: "plans/dock-gone.mdx", role: "report" }] },
    ],
    earlier: {
      entries: [
        { id: "harbour", name: "Harbour work", state: "active", lastWork: "2026-02-01", pages: [{ id: "archive/harbour-old.mdx", role: "plan", source: "map" }] },
        { id: "jetty", name: "Jetty work", state: "quiet", pages: [{ id: "archive/jetty.mdx", role: "plan", source: "series" }] },
        { id: "pier", name: "Pier work", state: "shipped", lastWork: "2026-03-02", pages: [{ id: "archive/pier-b.mdx", role: "report", source: "map" }, { id: "archive/pier.mdx", role: "plan", source: "map" }] },
      ],
      edges: [{ id: "pier", from: [["archive/pier-b.mdx", "archive/pier.mdx"]] }],
    },
  });
  const body = effortsGetBody("pod", file, NOW - 3_600_000);
  // Uploaded 22 hours ago, so an age would print; skiff's page names harbour in its own `effort:`.
  // A series across an effort and no effort: the effort card's series part, and
  // on the loose page the series card with «continue at» and «Live part».
  const SERIES: Record<string, Partial<WikiListing>> = {
    "plans/harbour.mdx": { series: "harbour-line", seriesLabel: "Harbour line", plan_status: "active" },
    "plans/loose.mdx": { series: "harbour-line", plan_status: "proposed" },
    "plans/dock.mdx": { series: "harbour-line", plan_status: "proposed" },
  };
  const pages = [
    ...PAGES,
    pod("plans/skiff.mdx", { effort: "harbour" } as Partial<WikiListing>),
    pod("plans/dock.mdx"),
    pod("archive/harbour-old.mdx"),
    pod("archive/jetty.mdx", { plan_status: "proposed" }),
  ].map((p) => ({ ...p, ...SERIES[p.relPath], mtimeMs: NOW - 22 * 3_600_000 }));
  const facts: RailWikiFacts = {
    ...FACTS, allPages: pages, efforts: railEffortIndex(body.map, pages, NOW, { folders: true }), mapRunAtMs: body.map.runAtMs,
    earlier: railEarlierOf(body.map, pages, NOW, body.earlier), slim: true,
  };
  const ids = [...body.map.efforts.map((e) => e.id), ...body.earlier.entries.map((e) => e.id), "held-back"];
  const living = new Set(body.map.efforts.map((e) => e.id));
  const lastWorkOf = (id: string) => body.earlier.entries.find((e) => e.id === id)?.lastWork;
  // A priced cost, so the head card's cost line renders.
  const COST: ProvenancePayload = {
    sessions: [], ghosts: [], handoffs: [], stampable: false, links: LINKS_NOT_ASKED, jira: [], prs: [], merges: [],
    totalCost: 3, costedSessions: 2,
    ledger: { asked: true, reachable: true, partial: false, configured: true },
    mergesLedger: { asked: false, reachable: false, partial: false, truncated: false },
  };
  COST.sessions = ["a", "b"].map((id) => ({
    ref: `claude-code:${id}`, provider: "claude-code", id, title: null, host: null, first: null, last: null, cost: 1.5,
    messages: null, model: null, delegatedCost: null, missing: false, unresolved: false, invalid: false,
  }) as ProvenancePayload["sessions"][number]);

  /** Every view, labelled, as the reader's HTML. */
  const views = (): [string, string][] => {
    const out: [string, string][] = [];
    for (const id of ids) {
      const v = effortView({ ...effortInput(id, true), map: body.map, earlier: body.earlier, pages });
      // An earlier effort's page may print its own day, the file's `lastWork`: that one span only.
      out.push([`effort page ${id}`, living.has(id) ? v.article + v.connections : withoutEarlierDay(v.article + v.connections, lastWorkOf(id))]);
    }
    for (const page of pages) {
      for (const lang of ["en", "no"] as const) {
        for (const lens of ["overview", "all", null] as const) {
          out.push([`head card ${page.relPath} ${lang} ${lens}`, headCardHtml({ ...headInput(true), map: body.map, cost: COST, pages, page, lang, lens })]);
        }
      }
    }
    for (const tab of ["efforts", "latest", "earlier"] as const) {
      for (const earlierChip of ["all", "open", "finished", "none"] as const) {
        for (const lens of ["overview", "all"] as const) {
          const m = buildRail(railInputFor(facts, {
            ...VIEWER, tab, earlierChip, lens, openRelPath: "archive/jetty.mdx",
            openFolds: ["effort:harbour", "effort:lighthouse", "effort:dock", "earlier:pier", "earlier:jetty", "within:harbour"],
          }));
          const at = `rail ${tab} ${earlierChip} ${lens}`;
          if (m.tabs) out.push([`${at} tab row`, railTabRowHtml(m.tabs)]);
          for (const lang of ["en", "no"] as const) out.push([`${at} lens controls ${lang}`, railLensControlsHtml(lens, lang, false)]);
          for (const e of m.entries) {
            const html =
              e.kind === "tab-head" ? railTabHeadHtml(e, true, railLensControlsHtml(lens, "en", false))
              : e.kind === "earlier-chips" ? railEarlierChipsHtml(e)
              : e.kind === "elsewhere" ? railElsewhereHtml(e, false)
              : e.kind === "day" ? railDayLabelHtml(e)
              : e.kind === "latest-more" ? railLatestMoreHtml(e)
              : e.kind === "earlier-error" ? railEarlierErrorHtml(e)
              : e.kind === "preview-line" ? railPreviewLineHtml(e)
              : e.kind === "earlier-in" ? earlierInHtml(e, "")
              : e.kind === "effort"
                ? effortHeadingHtml(e, NOW, new Set(), { href: "/x", forcedWhy: "", slim: true, ...(lens === "overview" ? { summary: "" } : {}) }) +
                  `<div role="dialog" aria-label="${effortPopoverLabel(e.effort)}">${effortPopoverHtml(e.effort, "/x", (s) => s)}</div>`
                : null;
            if (html !== null) out.push([`${at} ${e.kind} ${"effort" in e ? (e.effort?.id ?? "") : ""}`, html]);
          }
        }
      }
    }
    for (const kind of ["loading", "no-map", "error", "unreadable"] as const) {
      out.push([`status ${kind}`, effortStatusHtml({ wiki: "pod", startHref: "/wiki", id: "harbour", slim: true }, kind, kind === "error" ? "HTTP 500" : "")]);
      out.push([`status connections ${kind}`, effortConnStatusHtml({ slim: true }, kind)]);
    }
    return out;
  };

  test("the views cover every kind of effort, both card languages and the rail's own entries", () => {
    const all = views();
    const text = (label: string) => all.filter(([l]) => l.startsWith(label)).map(([, h]) => h).join("");
    expect(text("effort page harbour")).toContain("Sub-efforts");
    expect(text("effort page harbour")).toContain("Earlier in this effort");
    expect(text("effort page lighthouse")).toContain('data-effort-link="harbour"');
    expect(text("effort page skiff")).toContain("Moved to another effort");
    expect(text("effort page dock")).toContain("no longer in the wiki");
    // The pier's own day is taken out before reading; everything else is read.
    expect(text("effort page pier")).toContain("<h1>Pier work</h1>");
    expect(text("effort page pier")).not.toContain("last worked on");
    expect(text("effort page jetty")).toContain("<h1>Jetty work</h1>");
    expect(text("effort page held-back")).toContain("not among the published efforts");
    expect(text("head card plans/harbour.mdx no")).toContain("ARBEIDET");
    // Every living effort's card, the blocked sub-sub-effort whose second page is gone included.
    for (const id of ["harbour", "lighthouse", "dock"]) expect(text("head card")).toContain(`data-effort="${id}"`);
    expect(text("head card plans/dock.mdx en")).toContain("effort-blocked");
    // The series: the effort card's part with «continue at», the series card with «Live part».
    for (const lang of ["en", "no"]) expect(text(`head card plans/harbour.mdx ${lang}`)).toContain("wiki-hc-series");
    expect(text("head card plans/harbour.mdx en")).toContain("continue at");
    expect(text("head card plans/loose.mdx en")).toContain("not part of an effort");
    expect(text("head card plans/loose.mdx en")).toContain("Live part:");
    expect(text("head card plans/loose.mdx no")).toContain("Levende del:");
    // The cost line, in both languages.
    expect(text("head card plans/harbour.mdx en")).toContain("wiki-hc-cost-text");
    expect(text("head card plans/harbour.mdx no")).toContain("økter skrev siden");
    expect(all.some(([l]) => l.endsWith("lens controls no"))).toBe(true);
    expect(text("rail efforts all all effort harbour")).toContain('aria-label="Summary: Harbour work"');
    expect(text("status loading")).toContain("Loading the published efforts");
    const kinds = new Set(all.map(([l]) => l.split(" ").slice(4, 5)[0]));
    for (const kind of ["tab-head", "earlier-chips", "effort", "earlier-in", "elsewhere", "day"]) expect(kinds).toContain(kind);
    // A slim map has no retired list, so the retired view is out of its reach.
    expect(body.map.retired).toBeUndefined();
  });

  // OPEN, not decided in this guard: each is a text the slim file does not
  // hold, but the pod does, so whether a slim view may print it is a design
  // question. Only the named span, only the named pattern; anything else in it is read.
  const OPEN: { view: RegExp; span: RegExp; pattern: RegExp; why: string }[] = [
    {
      view: /^head card /, span: /<span class="wiki-hc-cost">.*?<\/span><\/span>/, pattern: SLIM_NEVER[3]!,
      why: "the cost line names the sessions that wrote the page, from the provenance ledger",
    },
    {
      view: /^rail latest |^rail earlier none /, span: /<div class="wiki-list-day"[^>]*>[^<]*<\/div>/g, pattern: SLIM_NEVER[13]!,
      why: "the Latest tab's day label says «Today»/«Yesterday» from the listing's upload day",
    },
  ];
  /** What `html` prints from SLIM_NEVER, an OPEN case's pattern left out inside its span only. */
  const found = (label: string, html: string): string[] => {
    const open = OPEN.filter((o) => o.view.test(label));
    let rest = html;
    const inSpans: string[] = [];
    for (const o of open) {
      rest = rest.replace(o.span, (span) => {
        inSpans.push(...slimNeverInHtml(span).filter((re) => re !== String(o.pattern)));
        return "";
      });
    }
    return [...slimNeverInHtml(rest), ...inSpans];
  };

  test("no view prints a text from SLIM_NEVER", () => {
    const hits = views().flatMap(([label, html]) => found(label, html).map((re) => `${label}: ${re}`));
    expect(hits).toEqual([]);
  });

  test("an OPEN case lets only its own pattern through, inside its span", () => {
    const cost = (text: string) => `<span class="wiki-hc-cost"><span class="wiki-hc-cost-text">${text}</span></span>`;
    expect(found("head card x", cost("$3.00 · 2 of 2 sessions priced"))).toEqual([]);
    expect(found("head card x", cost("$3.00 · 2 sessions from the work map"))).toEqual([String(SLIM_NEVER[0])]);
    expect(found("head card x", `${cost("$3.00")}<p>2 sessions</p>`)).toEqual([String(SLIM_NEVER[3])]);
    expect(found("effort page x", cost("$3.00 · 2 sessions"))).toEqual([String(SLIM_NEVER[3])]);
  });

  test("the day labels' OPEN case covers the day label only: an age anywhere else in those views is read", () => {
    const day = '<div class="wiki-list-day" data-section="latest">Today</div>';
    expect(found("rail latest all overview day ", day)).toEqual([]);
    expect(found("rail latest all overview tab-head ", '<div class="wiki-rail-tab-head">Latest · updated today</div>' + day)).toEqual([String(SLIM_NEVER[13])]);
    expect(found("rail earlier none all effort harbour", `${day}<a class="wiki-ef-heading">Harbour work · blocked for 81 days, updated today</a>`)).toEqual([String(SLIM_NEVER[13])]);
  });

  // True in one state only, so not in SLIM_NEVER: the marker exists only when
  // the file parses, so after a failed or unreadable GET efforts ARE published.
  const SAYS_NONE_PUBLISHED = /no published efforts|ingen publiserte/i;
  const FAILED_STATE = /^status (connections )?(error|unreadable)$/;

  test("a failed or unreadable GET never says the wiki has no published efforts", () => {
    const failed = views().filter(([label]) => FAILED_STATE.test(label));
    expect(failed.map(([label]) => label).sort()).toEqual(["status connections error", "status connections unreadable", "status error", "status unreadable"]);
    expect(failed.filter(([, html]) => SAYS_NONE_PUBLISHED.test(visibleText(html))).map(([label]) => label)).toEqual([]);
    const text = (label: string) => visibleText(views().find(([l]) => l === label)![1]);
    expect(text("status unreadable")).toContain("The published efforts can’t be read here.");
    expect(text("status error")).toContain("Couldn’t load the published efforts: HTTP 500");
  });

  test("with no file at all (`map: null`, no `mapError`) both panes still say none are published", () => {
    const text = (label: string) => visibleText(views().find(([l]) => l === label)![1]);
    expect(text("status no-map")).toContain("This wiki has no published efforts, so it has no effort pages.");
    expect(text("status connections no-map")).toContain("No published efforts.");
  });

  test("each OPEN case is still printed, so the list holds no dead exception", () => {
    for (const o of OPEN) {
      const hit = views().filter(([label, html]) => o.view.test(label) && (html.match(o.span) ?? []).some((span) => o.pattern.test(visibleText(span))));
      expect(hit.length).toBeGreaterThan(0);
    }
  });

  // A sparkline or an activity strip can say it all with a tooltip-less mark.
  test("no view draws the activity strip or the sparkline", () => {
    const drawn = views().flatMap(([label, html]) => ["wiki-ef-strip", "wiki-hc-spark"].filter((c) => html.includes(c)).map((c) => `${label}: ${c}`));
    expect(drawn).toEqual([]);
  });
});

describe("«last worked on» is read everywhere but the earlier page's own day", () => {
  const SAID = "<p>Last worked on 2026-12-19.</p>";

  test("a living effort's page and a head card printing it are caught", () => {
    const living = effortView(effortInput("harbour", true));
    expect(slimNeverInHtml(living.connections + SAID)).not.toEqual([]);
    expect(slimNeverInHtml(headCardHtml(headInput(true)) + SAID)).not.toEqual([]);
  });

  test("an earlier effort's page with the entry's own `lastWork` passes", () => {
    const pier = effortView(effortInput("pier", true));
    expect(pier.article).toContain("last worked on 2026-03-02");
    expect(slimNeverInHtml(withoutEarlierDay(pier.article + pier.connections, "2026-03-02"))).toEqual([]);
    // The same span in Norwegian words is taken out alike.
    const no = pier.article.replace(frameWords("en").lastWorkedOn("2026-03-02"), frameWords("no").lastWorkedOn("2026-03-02"));
    expect(slimNeverInHtml(withoutEarlierDay(no, "2026-03-02"))).toEqual([]);
    expect(slimNeverInHtml(withoutEarlierDay(no, "2026-03-03"))).not.toEqual([]);
  });

  test("an earlier effort's page printing another day than the entry's `lastWork` is caught", () => {
    const pier = effortView(effortInput("pier", true));
    expect(slimNeverInHtml(withoutEarlierDay(pier.article, "2026-03-03"))).not.toEqual([]);
    expect(slimNeverInHtml(withoutEarlierDay(pier.article, undefined))).not.toEqual([]);
    // The same words anywhere else on the page stay read.
    expect(slimNeverInHtml(withoutEarlierDay(pier.article + SAID.replace("2026-12-19", "2026-03-02"), "2026-03-02"))).not.toEqual([]);
    // Only the page's one span: a second with the same words is read.
    const twice = pier.article + '<span class="wiki-ef-meta" data-effort-last-active>last worked on 2026-03-02</span>';
    expect(slimNeverInHtml(withoutEarlierDay(twice, "2026-03-02"))).not.toEqual([]);
  });
});

describe("the reader's own age words are caught in both languages", () => {
  // `relativeDayWords`, `statusAgeWords` (src/format/quiet-header.ts) and the chips' `ageText`.
  for (const t of ["Sist aktiv for 3 dager siden", "Oppdatert i går", "i dag", "fra i dag", "Blokkert i 81 dager", "Updated yesterday", "today"]) {
    test(t, () => expect(slimNeverIn(t)).not.toEqual([]));
  }
});

describe("SLIM_NEVER matches what it names, Norwegian words included", () => {
  // [pattern index, must match, must not match]
  const samples: [number, string[], string[]][] = [
    [0, ["the work map", "Work-map from", "arbeidskart", "from the map"], ["a mapping"]],
    [1, ["organized", "Organiser"], []],
    [2, ["the last run", "nightly"], ["running"]],
    [3, [
      "3 sessions", "2 commits", "1 session", "3 økter", "ØKTER", "økt", "Økt 4",
      "økten", "økta", "øktene", "de 3 øktene", "øktreferanse", "arbeidsøkter", "kodeøkt", "3 ØKTER", "en agentøkt", "ikke en økt-id",
    ], ["tøkt", "committee", "søkt", "forsøkt", "besøkt", "undersøkt", "oppsøkt", "ansøkt", "kostnadene økte"]],
    [4, ["confidence 0%"], []],
    [5, ["No theme"], []],
    [6, ["Related efforts (0)"], []],
    [7, ["Your work card"], []],
    [8, ["worked on it", "jobbet", "Last worked on 2026-12-19", "last worked 2026-12-19", "sist jobbet 19.12"], ["networked", "working"]],
    [9, ["Activity, last 28 days", "Aktivitet, siste 28 dager", "no activity", "active today", "active 3 d ago"], []],
    [10, ["3 d ago", "just now", "22h", "newest page"], ["2026-03-02", "4 pages"]],
    [11, ["0 commits", "0 økter", "0 days", "(0)"], ["0 pages"]],
    [12, ["i dag", "Oppdatert i går", "Sist aktiv for 3 dager siden", "Blokkert i 81 dager", "fra i dag", "I DAG"], ["fri dag", "i dagene", "på siden", "4 dager", "i 2026"]],
    [13, ["today", "Updated yesterday", "for 81 days", "since today"], ["todays", "4 days"]],
  ];

  test("every pattern has samples", () => {
    expect(samples.map(([i]) => i)).toEqual(SLIM_NEVER.map((_, i) => i));
  });

  for (const [i, hit, miss] of samples) {
    test(`${SLIM_NEVER[i]}`, () => {
      const re = SLIM_NEVER[i]!;
      expect(hit.filter((t) => !re.test(t))).toEqual([]);
      expect(miss.filter((t) => re.test(t))).toEqual([]);
      for (const t of hit) expect(slimNeverIn(t)).toContain(String(re));
    });
  }
});
