/**
 * The areas controller's state (plan `muninn-fag-wiki-areas`, P4, fix round 1)
 * driven for real over a happy-dom page: the rail section and the `?area=`
 * pane, with `GET /api/wiki/areas` held by the test so a background refetch
 * can be answered (or failed) while the map is on screen. Synthetic wikis,
 * areas and issues only.
 *
 *  - A new listing `runAt` (the nightly run, a focus refetch) keeps the last
 *    map drawn, rail and pane, with its open epics, until the new GET answers;
 *    a failed refetch keeps it too, with a calm stale note.
 *  - An areas wiki whose stored map is of another kind says so, and fetches
 *    nothing.
 *  - `?area=` on a wiki that is no areas wiki never says «no map yet».
 *  - P4b: the home's «All areas» slot fills when the GET answers and keeps
 *    focus through a chip; an effort's page list stays open across rail
 *    repaints; `?area=` fills the connections panel; Jira links take only an
 *    http(s) browse URL; «All areas» goes home.
 *
 * Own process: it installs happy-dom's globals, so it is alone in its
 * `bun test` link.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import type { AreasDeps } from "../components/wiki-areas-controller.ts";

type Ctl = typeof import("../components/wiki-areas-controller.ts");
let ctl: Ctl;

const g = globalThis as unknown as Record<string, unknown>;
const IGNORE = new Set(["constructor", "undefined", "NaN", "global", "globalThis", "console"]);
const saved = new Map<string, PropertyDescriptor | undefined>();
const realFetch = globalThis.fetch;
const bunSetTimeout = globalThis.setTimeout;

const DAY = 86_400_000;
const RUN = Date.UTC(2026, 10, 2, 6, 0, 0);
const utc = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

function areasBody(alphaName: string) {
  const i1 = { key: "DEMO-1", summary: "Task one", status: "Done", assignee: "Bo Byte", reporter: "Cy Cache", updated: utc(RUN - 3 * DAY) };
  const i2 = { key: "DEMO-2", summary: "Task two", status: "Open", assignee: "Di Data", reporter: "Cy Cache", updated: utc(RUN - 4 * DAY) };
  return {
    map: {
      version: 1,
      kind: "areas",
      runAtMs: RUN + 3_600_000,
      windows: { logDays: 45, jiraDays: 60 },
      workWiki: { name: "demo-work", runAtMs: RUN },
      snapshotAt: utc(RUN - DAY),
      areas: [
        {
          id: "alpha",
          name: alphaName,
          pages: ["concepts/One.md"],
          efforts: [],
          epics: [{ key: "DEMO-100", summary: "Alpha epic", status: "Open", efforts: [], issues: [i1, i2] }],
          issues: [i1, i2],
          people: ["Bo Byte", "Di Data"],
          log: [],
        },
        { id: "beta", name: "Beta things", pages: [], efforts: [], epics: [], issues: [], people: [], log: [] },
      ],
      wholeWiki: [],
      pageJira: {},
      warnings: [],
    },
    withoutMe: null,
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Each `GET /api/wiki/areas`, held until the test answers it. */
const gets: { url: string; answer: (r: Response) => void }[] = [];

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => bunSetTimeout(r, 0));
};

let wiki = "demo-fag";
/** The listing's pages (P4b tests list one, so page links render). */
let listed: { relPath: string; title: string; name: string }[] = [];
const list = () => document.getElementById("wikiList")!;
const wrap = () => document.getElementById("articleWrap")!;
const renderList = () => {
  list().innerHTML = ctl.areasRailSectionHtml(true);
};
/** What `adoptPagesAndRender` does with a new listing: the rail, then the pane. */
const adopt = (declared: boolean, marker: { runAt?: unknown; kind?: unknown } | undefined) => {
  ctl.setAreasListing(declared, marker);
  renderList();
  ctl.repaintArea();
};

const deps: AreasDeps = {
  WIKI: () => wiki,
  allPages: () => listed as never,
  filters: { q: "", domain: "", folder: "", type: "", tag: "", status: "", followups: "", waiting: "", project: "", jira: "" } as AreasDeps["filters"],
  withWiki: (u) => `${u}?wiki=${encodeURIComponent(wiki)}`,
  pageUrlByRelPath: (rel) => `/wiki?wiki=${wiki}&relPath=${encodeURIComponent(rel)}`,
  currentStartUrl: () => `/wiki?wiki=${wiki}`,
  applyPendingPages: () => {},
  renderList,
  // As the shell reads it: the picker's options (none on most tests' pages).
  registeredWikis: () => {
    const sel = document.getElementById("wikiSelect") as HTMLSelectElement | null;
    return sel ? Array.from(sel.options, (o) => o.value).filter(Boolean) : [];
  },
  goToStart: () => {
    wentHome++;
  },
};
let wentHome = 0;

beforeAll(async () => {
  const win = new GlobalWindow({ url: "http://localhost:3011/wiki?wiki=demo-fag" });
  for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(win))) {
    if (IGNORE.has(key)) continue;
    const cur = Object.getOwnPropertyDescriptor(globalThis, key);
    if (cur && "value" in desc && cur.value === desc.value) continue;
    saved.set(key, cur);
    const next = "value" in desc && desc.value === win ? { ...desc, value: globalThis } : desc;
    Object.defineProperty(globalThis, key, { ...next, configurable: true });
  }
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = String(input);
    if (!url.startsWith("/api/wiki/areas")) return Promise.resolve(json({}, 404));
    return new Promise<Response>((resolve) => gets.push({ url, answer: resolve }));
  }) as typeof fetch;
  ctl = await import("../components/wiki-areas-controller.ts");
});

afterAll(() => {
  globalThis.fetch = realFetch;
  for (const [key, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete g[key];
  }
});

beforeEach(() => {
  ctl.resetAreasForTest();
  ctl.initAreas(deps);
  gets.length = 0;
  wiki = "demo-fag";
  listed = [];
  document.body.innerHTML = '<div id="wikiList"></div><div id="articleWrap"></div><div id="connBody"></div>';
});

/** Open area alpha on a settled map and expand its epic. */
async function openAlphaWithEpic(): Promise<HTMLDetailsElement> {
  adopt(true, { runAt: RUN + 3_600_000, kind: "areas" });
  ctl.renderArea("alpha");
  expect(gets).toHaveLength(1);
  gets[0]!.answer(json(areasBody("Alpha things")));
  await settle();
  expect(wrap().querySelector("#wikiAreaPage")?.getAttribute("data-area-status")).toBeNull();
  expect(wrap().querySelector("h1")?.textContent).toBe("Alpha things");
  const epic = wrap().querySelector<HTMLDetailsElement>('details[data-area-epic="DEMO-100"]')!;
  expect(epic).not.toBeNull();
  epic.setAttribute("open", "");
  return epic;
}

test("a new runAt keeps the map on screen until the refetch answers, then swaps it with the epic still open", async () => {
  const epic = await openAlphaWithEpic();
  adopt(true, { runAt: RUN + 2 * 3_600_000, kind: "areas" });
  expect(gets).toHaveLength(2);
  // Pending: the rail still draws the cards, the pane still the area.
  expect(list().querySelectorAll("[data-area-link]")).toHaveLength(2);
  expect(list().querySelector('[data-areas-state="loading"]')).toBeNull();
  expect(wrap().querySelector("#wikiAreaPage")?.getAttribute("data-area-status")).toBeNull();
  expect(wrap().querySelector("h1")?.textContent).toBe("Alpha things");
  expect(wrap().querySelector('details[data-area-epic="DEMO-100"]')).toBe(epic);
  expect(epic.hasAttribute("open")).toBe(true);
  // Answered: the new map, the epic still open.
  gets[1]!.answer(json(areasBody("Alpha renamed")));
  await settle();
  expect(wrap().querySelector("h1")?.textContent).toBe("Alpha renamed");
  expect(wrap().querySelector('details[data-area-epic="DEMO-100"]')?.hasAttribute("open")).toBe(true);
  expect(list().querySelector('[data-area-link="alpha"]')?.textContent).toContain("Alpha renamed");
});

test("a failed refetch keeps the last map, rail and pane, with a calm stale note", async () => {
  await openAlphaWithEpic();
  adopt(true, { runAt: RUN + 2 * 3_600_000, kind: "areas" });
  expect(gets).toHaveLength(2);
  gets[1]!.answer(json({ error: "boom" }, 500));
  await settle();
  expect(list().querySelectorAll("[data-area-link]")).toHaveLength(2);
  expect(list().querySelector('[data-areas-state="error"]')).toBeNull();
  expect(list().querySelector("[data-areas-stale]")).not.toBeNull();
  expect(wrap().querySelector("#wikiAreaPage")?.getAttribute("data-area-status")).toBeNull();
  expect(wrap().querySelector("h1")?.textContent).toBe("Alpha things");
  expect(wrap().querySelector('details[data-area-epic="DEMO-100"]')?.hasAttribute("open")).toBe(true);
});

test("an areas wiki whose stored map is a work map says so, fetches nothing, and never says «no map yet»", async () => {
  adopt(true, { runAt: RUN });
  ctl.renderArea("alpha");
  if (gets[0]) gets[0].answer(json({ map: null, withoutMe: null }));
  await settle();
  const note = list().querySelector('[data-areas-state="other-kind"]');
  expect(note?.textContent).toContain("work map");
  expect(list().textContent).not.toContain("No areas map yet");
  expect(wrap().querySelector("#wikiAreaPage")?.getAttribute("data-area-status")).toBe("other-kind");
  expect(wrap().textContent).not.toContain("No areas map yet");
  expect(gets).toHaveLength(0);
});

test("?area= on a work wiki shows a neutral «no areas» pane with a way back, not «no map yet»", async () => {
  wiki = "demo-work";
  adopt(false, { runAt: RUN });
  ctl.renderArea("alpha");
  await settle();
  expect(gets).toHaveLength(0);
  expect(list().innerHTML).toBe("");
  const pane = wrap().querySelector("#wikiAreaPage");
  expect(pane?.getAttribute("data-area-status")).toBe("not-areas");
  expect(wrap().textContent).not.toContain("No areas map yet");
  expect(wrap().textContent).toContain("has no areas");
  expect(wrap().querySelector("a[data-area-back]")?.getAttribute("href")).toBe("/wiki?wiki=demo-work");
});

test("a window chip or «Without me» in the pane keeps keyboard focus through the repaint it causes", async () => {
  adopt(true, { runAt: RUN + 3_600_000, kind: "areas" });
  ctl.renderArea("alpha");
  gets[0]!.answer(json({ ...areasBody("Alpha things"), withoutMe: "Bo Byte" }));
  await settle();
  for (const sel of ['[data-area-window="14"]', "[data-area-without-me]", '[data-area-window="60"]']) {
    const before = wrap().querySelector<HTMLButtonElement>(sel)!;
    before.focus();
    expect(document.activeElement === before).toBe(true);
    expect(ctl.handleAreasClick(before, new MouseEvent("click", { button: 0 }))).toBe(true);
    // The pane was rewritten: a new element, and focus on it, not on <body>.
    const after = wrap().querySelector<HTMLButtonElement>(sel)!;
    expect(after === before).toBe(false);
    expect(after.getAttribute("aria-pressed")).toBe("true");
    // Compared as a name, not the element: a failed element match prints the whole DOM.
    const focused = document.activeElement;
    expect(focused === after ? sel : `${focused?.tagName} ${focused?.getAttribute("data-focus-key") ?? ""}`).toBe(sel);
  }
});

/** The `data-focus-key` the focused element has, or where focus is if not in the pane. */
const focusName = () => {
  const f = document.activeElement;
  return f && wrap().contains(f) ? (f.getAttribute("data-focus-key") ?? f.tagName) : "outside the pane";
};

test("back/forward to another area (renderArea) never puts focus on a control by its key", async () => {
  // Smoke step, not the pin: the unknown-area pane's link opens its area
  // (openArea → renderArea). Focus sat on the link the repaint removes, so this
  // step cannot fail; the chip step below is what this test pins.
  adopt(true, { runAt: RUN + 3_600_000, kind: "areas" });
  ctl.renderArea("gone");
  gets[0]!.answer(json(areasBody("Alpha things")));
  await settle();
  expect(wrap().querySelector("#wikiAreaPage")?.getAttribute("data-area-status")).toBe("unknown");
  const link = wrap().querySelector<HTMLAnchorElement>('a[data-area-link="alpha"]')!;
  link.focus();
  expect(document.activeElement === link).toBe(true);
  expect(ctl.handleAreasClick(link, new MouseEvent("click", { button: 0 }))).toBe(true);
  expect(wrap().querySelector("h1")?.textContent).toBe("Alpha things");
  expect(focusName()).toBe("outside the pane");
  // A window chip focused in alpha, then back/forward to beta (popstate →
  // renderArea): beta's chip has the same key, and focus must not land on it.
  const chip = wrap().querySelector<HTMLButtonElement>('[data-area-window="14"]')!;
  chip.focus();
  ctl.renderArea("beta");
  expect(wrap().querySelector("h1")?.textContent).toBe("Beta things");
  expect(wrap().querySelector(`[data-focus-key="${CSS.escape(chip.getAttribute("data-focus-key")!)}"]`)).not.toBeNull();
  expect(focusName()).toBe("outside the pane");
});

test("an epic's <summary> keeps keyboard focus through a background repaint (a refetched map)", async () => {
  const epic = await openAlphaWithEpic();
  const summary = epic.querySelector("summary")!;
  summary.focus();
  expect(document.activeElement === summary).toBe(true);
  adopt(true, { runAt: RUN + 2 * 3_600_000, kind: "areas" });
  gets[1]!.answer(json(areasBody("Alpha renamed")));
  await settle();
  expect(wrap().querySelector("h1")?.textContent).toBe("Alpha renamed");
  const after = wrap().querySelector('details[data-area-epic="DEMO-100"] > summary')!;
  expect(after === summary).toBe(false);
  expect(document.activeElement === after ? "epic summary" : focusName()).toBe("epic summary");
});

test("a refetch that answers an unreadable map (mapError) keeps the last map with the stale note, not the error state", async () => {
  await openAlphaWithEpic();
  adopt(true, { runAt: RUN + 2 * 3_600_000, kind: "areas" });
  expect(gets).toHaveLength(2);
  gets[1]!.answer(json({ map: null, mapError: true, withoutMe: null }));
  await settle();
  // Compared as a name: a failed element match prints the whole DOM.
  expect(list().querySelector("[data-areas-state]")?.getAttribute("data-areas-state")).toBe("map");
  expect(list().querySelectorAll("[data-area-link]")).toHaveLength(2);
  expect(list().querySelector("[data-areas-stale]")?.textContent).toContain("showing the last map");
  expect(wrap().querySelector("#wikiAreaPage")?.getAttribute("data-area-status")).toBeNull();
  expect(wrap().querySelector("h1")?.textContent).toBe("Alpha things");
});

test("Retry in the stale note refetches, and a good answer replaces the map and removes the note", async () => {
  await openAlphaWithEpic();
  adopt(true, { runAt: RUN + 2 * 3_600_000, kind: "areas" });
  gets[1]!.answer(json({ error: "boom" }, 500));
  await settle();
  const retry = list().querySelector<HTMLButtonElement>("[data-areas-stale] [data-areas-retry]")!;
  expect(retry).not.toBeNull();
  expect(ctl.handleAreasClick(retry, new MouseEvent("click", { button: 0 }))).toBe(true);
  expect(gets).toHaveLength(3);
  gets[2]!.answer(json(areasBody("Alpha renamed")));
  await settle();
  expect(list().querySelector("[data-areas-stale]")).toBeNull();
  expect(list().querySelector('[data-area-link="alpha"]')?.textContent).toContain("Alpha renamed");
  expect(wrap().querySelector("h1")?.textContent).toBe("Alpha renamed");
});

// ── P4b ─────────────────────────────────────────────────────────────────
/** areasBody with an area effort and a «Whole wiki» effort that reach pages. */
function bodyWithPages(extra: Record<string, unknown> = {}) {
  const b = areasBody("Alpha things") as ReturnType<typeof areasBody> & Record<string, unknown>;
  const pages = [{ relPath: "concepts/One.md", via: ["sister", "jira:DEMO-1"] }];
  (b.map.areas[0] as { efforts: unknown[] }).efforts = [{ id: "fx", name: "Fix things", oneLine: "", state: "active", pages }];
  (b.map as { wholeWiki: unknown[] }).wholeWiki = [{ id: "sweep", name: "Sweep", oneLine: "", state: "active", pages }];
  return { ...b, ...extra };
}

test("the home's «All areas» slot loads, fills when the GET answers, and a window chip keeps focus and recounts", async () => {
  adopt(true, { runAt: RUN + 3_600_000, kind: "areas" });
  (await import("../components/wiki-pane-view.ts")).enterView("start");
  wrap().innerHTML = ctl.areasOverviewSlotHtml();
  expect(wrap().querySelector('#wikiAreasOverview [data-areas-state="loading"]')).not.toBeNull();
  gets[0]!.answer(json({ ...areasBody("Alpha things"), map: { ...areasBody("Alpha things").map, unplaced: [{ key: "DEMO-9", summary: "s", status: "Open", updated: utc(RUN - 20 * DAY) }] } }));
  await settle();
  const cell = (row: string, col: string) => wrap().querySelector(`[data-area-row="${row}"] [data-col="${col}"]`)?.textContent;
  expect(cell("alpha", "issues")).toBe("2");
  expect(cell("none", "issues")).toBe("1");
  // The rail marks «All areas» selected while the home's table is on screen.
  renderList();
  expect(list().querySelector("[data-areas-all]")?.getAttribute("aria-current")).toBe("page");
  const chip = wrap().querySelector<HTMLButtonElement>('#wikiAreasOverview [data-area-window="14"]')!;
  chip.focus();
  expect(ctl.handleAreasClick(chip, new MouseEvent("click", { button: 0 }))).toBe(true);
  const after = wrap().querySelector<HTMLButtonElement>('#wikiAreasOverview [data-area-window="14"]')!;
  expect(after === chip).toBe(false);
  expect(after.getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement === after ? "chip" : String(document.activeElement?.getAttribute("data-focus-key"))).toBe("chip");
  // 14 days: DEMO-9 (20 days old) leaves «No area».
  expect(cell("none", "issues")).toBe("0");
  // Opening an area repaints the rail before its pane replaces the home: «All areas» is no longer selected.
  ctl.renderArea("alpha");
  expect(list().querySelector("[data-areas-all]")?.hasAttribute("aria-current")).toBe(false);
  expect(list().querySelector('[data-area-link="alpha"]')?.getAttribute("aria-current")).toBe("page");
});

test("«All areas» in the rail goes home on a plain click, and keeps its href on a modifier click", async () => {
  adopt(true, { runAt: RUN + 3_600_000, kind: "areas" });
  gets[0]!.answer(json(areasBody("Alpha things")));
  await settle();
  const all = list().querySelector<HTMLAnchorElement>("[data-areas-all]")!;
  expect(all.getAttribute("href")).toBe("/wiki?wiki=demo-fag");
  wentHome = 0;
  const plain = new MouseEvent("click", { button: 0, cancelable: true });
  expect(ctl.handleAreasClick(all, plain)).toBe(true);
  expect([wentHome, plain.defaultPrevented]).toEqual([1, true]);
  const meta = new MouseEvent("click", { button: 0, metaKey: true, cancelable: true });
  expect(ctl.handleAreasClick(all, meta)).toBe(true);
  expect([wentHome, meta.defaultPrevented]).toEqual([1, false]);
});

test("an effort's page list stays open, by effort id, across rail and pane repaints", async () => {
  adopt(true, { runAt: RUN + 3_600_000, kind: "areas" });
  ctl.renderArea("alpha");
  gets[0]!.answer(json(bodyWithPages()));
  await settle();
  const toggle = (root: HTMLElement, id: string) => {
    const d = root.querySelector<HTMLDetailsElement>(`details[data-area-pages="${id}"]`)!;
    expect(ctl.handleAreasClick(d.querySelector("summary")!, new MouseEvent("click", { button: 0 }))).toBe(true);
    d.open = !d.open; // what the browser's default action does after the click
  };
  toggle(list(), "sweep");
  toggle(wrap(), "fx");
  renderList();
  ctl.repaintArea();
  adopt(true, { runAt: RUN + 2 * 3_600_000, kind: "areas" });
  gets[1]!.answer(json(bodyWithPages()));
  await settle();
  expect(list().querySelector('details[data-area-pages="sweep"]')?.hasAttribute("open")).toBe(true);
  expect(wrap().querySelector('details[data-area-pages="fx"]')?.hasAttribute("open")).toBe(true);
  // Closed again: stays closed.
  toggle(list(), "sweep");
  renderList();
  expect(list().querySelector('details[data-area-pages="sweep"]')?.hasAttribute("open")).toBe(false);
});

test("?area= fills the connections panel with the area's pages, people and efforts; focus there survives a refetch that rewrites it", async () => {
  listed = [{ relPath: "concepts/One.md", title: "One", name: "One" }];
  adopt(true, { runAt: RUN + 3_600_000, kind: "areas" });
  ctl.renderArea("alpha");
  gets[0]!.answer(json(bodyWithPages()));
  await settle();
  const conn = document.getElementById("connBody")!;
  expect(conn.querySelector('[data-area-conn="pages"]')?.textContent).toContain("Pages in this area (1)");
  expect(Array.from(conn.querySelectorAll(".wiki-area-person"), (e) => e.textContent)).toEqual(["Bo Byte", "Cy Cache", "Di Data"]);
  expect(conn.querySelector('[data-area-conn="efforts"]')?.textContent).toContain("Fix things");
  const link = conn.querySelector<HTMLAnchorElement>('a[data-relpath="concepts/One.md"]')!;
  link.focus();
  const key = link.getAttribute("data-focus-key");
  // The refetched map renames the effort: the panel's markup changes and is rewritten.
  const renamed = bodyWithPages();
  (renamed.map.areas[0] as { efforts: { name: string }[] }).efforts[0]!.name = "Fix more things";
  adopt(true, { runAt: RUN + 2 * 3_600_000, kind: "areas" });
  gets[1]!.answer(json(renamed));
  await settle();
  expect(conn.querySelector('[data-area-conn="efforts"]')?.textContent).toContain("Fix more things");
  const now = document.activeElement;
  expect(now === link).toBe(false);
  expect(now && conn.contains(now) ? now.getAttribute("data-focus-key") : "outside the panel").toBe(key);
  // A status pane (a wiki with no areas) leaves the panel empty.
  wiki = "demo-work";
  adopt(false, { runAt: RUN });
  ctl.renderArea("alpha");
  expect(conn.innerHTML).toBe("");
});

test("Jira links: an http(s) jiraBrowseUrl links every key; any other scheme is ignored", async () => {
  adopt(true, { runAt: RUN + 3_600_000, kind: "areas" });
  ctl.renderArea("alpha");
  gets[0]!.answer(json(bodyWithPages({ jiraBrowseUrl: "https://jira.example.test/browse/" })));
  await settle();
  expect(wrap().querySelector('[data-area-issue="DEMO-1"] a[data-area-jira]')?.getAttribute("href")).toBe("https://jira.example.test/browse/DEMO-1");
  expect(list().querySelector('[data-area-pages="sweep"] a[data-area-jira="DEMO-1"]')?.getAttribute("href")).toBe("https://jira.example.test/browse/DEMO-1");
  adopt(true, { runAt: RUN + 2 * 3_600_000, kind: "areas" });
  gets[1]!.answer(json(bodyWithPages({ jiraBrowseUrl: "javascript:alert(1)//" })));
  await settle();
  expect(wrap().querySelectorAll("a[data-area-jira]")).toHaveLength(0);
  expect(wrap().querySelector('[data-area-issue="DEMO-1"] .wiki-area-key')?.textContent).toBe("DEMO-1");
});

/** The home as `renderStart` draws it: the head, then the «All areas» slot. */
const homeHtml = () => `<div class="wiki-start"><div class="wiki-article-head"><h1>Knowledge Wiki</h1></div>${ctl.areasOverviewSlotHtml()}<div id="wikiWorkCard"></div></div>`;

test("a background repaint that changes nothing keeps the overview's table element, its horizontal scroll and selection", async () => {
  adopt(true, { runAt: RUN + 3_600_000, kind: "areas" });
  (await import("../components/wiki-pane-view.ts")).enterView("start");
  wrap().innerHTML = homeHtml();
  gets[0]!.answer(json(areasBody("Alpha's things")));
  await settle();
  const table = wrap().querySelector("#wikiAreasOverview table")!;
  expect(table).not.toBeNull();
  const scroller = wrap().querySelector<HTMLElement>("#wikiAreasOverview .wiki-areas-ov-scroll")!;
  scroller.scrollLeft = 40;
  // A listing adopt with the same run, and a facet repaint: nothing to change.
  adopt(true, { runAt: RUN + 3_600_000, kind: "areas" });
  ctl.repaintArea();
  expect(wrap().querySelector("#wikiAreasOverview table") === table).toBe(true);
  expect(wrap().querySelector<HTMLElement>("#wikiAreasOverview .wiki-areas-ov-scroll")!.scrollLeft).toBe(40);
  // A real change (a window chip not pressed now; storage keeps an earlier test's) still repaints.
  const chip = wrap().querySelector<HTMLButtonElement>('#wikiAreasOverview [data-area-window]:not([aria-pressed="true"])')!;
  ctl.handleAreasClick(chip, new MouseEvent("click", { button: 0 }));
  expect(wrap().querySelector("#wikiAreasOverview table") === table).toBe(false);
  // The home drawn again from the cached map: its first background repaint keeps that table too.
  wrap().innerHTML = homeHtml();
  const drawn = wrap().querySelector("#wikiAreasOverview table")!;
  ctl.repaintArea();
  expect(wrap().querySelector("#wikiAreasOverview table") === drawn).toBe(true);
});

test("the overview that arrives late stands under the search box, not between the heading and the box", async () => {
  adopt(false, undefined);
  (await import("../components/wiki-pane-view.ts")).enterView("start");
  wrap().innerHTML = homeHtml();
  wrap().querySelector(".wiki-article-head")!.insertAdjacentHTML("afterend", '<section id="wikiStartBox"></section>');
  adopt(false, { runAt: RUN + 3_600_000, kind: "areas" });
  expect([...wrap().querySelector(".wiki-start")!.children].slice(1, 3).map((el) => el.id)).toEqual(["wikiStartBox", "wikiAreasOverview"]);
});

test("a wiki that becomes an areas wiki on a background listing gains the overview on the home, under the head", async () => {
  adopt(false, undefined);
  (await import("../components/wiki-pane-view.ts")).enterView("start");
  wrap().innerHTML = homeHtml();
  expect(wrap().querySelector("#wikiAreasOverview")).toBeNull();
  adopt(false, { runAt: RUN + 3_600_000, kind: "areas" });
  const slot = wrap().querySelector("#wikiAreasOverview");
  expect(slot).not.toBeNull();
  expect(slot!.previousElementSibling?.classList.contains("wiki-article-head")).toBe(true);
  gets[0]!.answer(json(areasBody("Alpha things")));
  await settle();
  expect(wrap().querySelector('#wikiAreasOverview [data-area-row="alpha"] [data-col="issues"]')?.textContent).toBe("2");
  expect(list().querySelector("[data-areas-all]")?.getAttribute("aria-current")).toBe("page");
  // The marker leaves and comes back with the map cached: the table returns at
  // once, and the rail (drawn before the slot) marks «All areas» selected.
  adopt(false, undefined);
  expect(wrap().querySelector("#wikiAreasOverview")).toBeNull();
  adopt(false, { runAt: RUN + 3_600_000, kind: "areas" });
  expect(gets).toHaveLength(1);
  expect(wrap().querySelector('#wikiAreasOverview [data-area-row="alpha"] [data-col="issues"]')?.textContent).toBe("2");
  expect(list().querySelector("[data-areas-all]")?.getAttribute("aria-current")).toBe("page");
});

test("the areas marker arriving while another view is shown adds no overview to it", async () => {
  adopt(false, undefined);
  (await import("../components/wiki-pane-view.ts")).enterView("start");
  wrap().innerHTML = homeHtml();
  // An effort page took the pane; its markup is not the home's (the home's head left in place here to pin the view check).
  (await import("../components/wiki-pane-view.ts")).enterView("effort");
  adopt(false, { runAt: RUN + 3_600_000, kind: "areas" });
  expect(wrap().querySelector("#wikiAreasOverview")).toBeNull();
});

test("on a wiki that is no areas wiki, a repaint on the home inserts no overview and redraws no rail (fix round 2)", async () => {
  let railDraws = 0;
  ctl.initAreas({ ...deps, renderList: () => { railDraws++; renderList(); } });
  adopt(false, undefined);
  (await import("../components/wiki-pane-view.ts")).enterView("start");
  wrap().innerHTML = homeHtml();
  const before = wrap().innerHTML;
  railDraws = 0;
  ctl.repaintArea();
  expect(wrap().querySelector("#wikiAreasOverview")).toBeNull();
  expect(wrap().innerHTML).toBe(before);
  // The insert path's own guard: without it the slot's empty markup is inserted and the rail redrawn for nothing.
  expect(railDraws).toBe(0);
  expect(gets).toHaveLength(0);
});

// ── Fix round 1, batch 3: rail focus inside a «Whole wiki» fold ─────────
/** Two «Whole wiki» efforts that reach the same page by the same key, one of
 *  them through two pages, so `jira:DEMO-1` sits on three rows of the rail. */
function bodyWithRepeatedKeys() {
  const b = bodyWithPages({ jiraBrowseUrl: "https://jira.example.test/browse/" });
  const one = { relPath: "concepts/One.md", via: ["sister", "jira:DEMO-1"] };
  const two = { relPath: "concepts/Two.md", via: ["jira:DEMO-1"] };
  (b.map as { wholeWiki: unknown[] }).wholeWiki = [
    { id: "sweep", name: "Sweep", oneLine: "", state: "active", pages: [one, two] },
    { id: "tidy", name: "Tidy", oneLine: "", state: "active", pages: [one] },
  ];
  return b;
}

/** The real rail's focus steps around this file's own repaint: the focused
 *  control's selector, the swap, then the real `refocusRailControl`. */
async function railRepaintKeepingFocus(): Promise<void> {
  const { railControlSelector, refocusRailControl } = await import("../components/wiki-rail-controller.ts");
  const pressed = document.activeElement;
  const sel = railControlSelector(pressed);
  renderList();
  if (sel && pressed) refocusRailControl(sel, pressed);
}

/** Where focus is: the rail effort and page row it sits in, and its kind. */
const railSpot = () => {
  const f = document.activeElement;
  if (!f || !list().contains(f)) return "outside the rail";
  return `${f.closest("[data-area-whole]")?.getAttribute("data-area-whole")}|${f.closest("[data-area-page]")?.getAttribute("data-area-page")}|${f.getAttribute("data-area-jira") ?? "page link"}`;
};

test("a page link in a «Whole wiki» fold keeps keyboard focus through a rail repaint, in its own effort", async () => {
  listed = [
    { relPath: "concepts/One.md", title: "One", name: "One" },
    { relPath: "concepts/Two.md", title: "Two", name: "Two" },
  ];
  adopt(true, { runAt: RUN + 3_600_000, kind: "areas" });
  gets[0]!.answer(json(bodyWithRepeatedKeys()));
  await settle();
  // The same page in the second effort, not the first.
  const link = list().querySelector<HTMLAnchorElement>('[data-area-whole="tidy"] a.wiki-ef-plink[data-relpath="concepts/One.md"]')!;
  expect(link).not.toBeNull();
  link.focus();
  await railRepaintKeepingFocus();
  expect(document.activeElement === link).toBe(false);
  expect(railSpot()).toBe("tidy|concepts/One.md|page link");
});

test("a Jira key that repeats across rows and efforts keeps focus on the same row's link through a rail repaint", async () => {
  listed = [
    { relPath: "concepts/One.md", title: "One", name: "One" },
    { relPath: "concepts/Two.md", title: "Two", name: "Two" },
  ];
  adopt(true, { runAt: RUN + 3_600_000, kind: "areas" });
  gets[0]!.answer(json(bodyWithRepeatedKeys()));
  await settle();
  expect(list().querySelectorAll('a[data-area-jira="DEMO-1"]')).toHaveLength(3);
  // The second DEMO-1 of «Sweep» (its Two row), then the one in «Tidy».
  for (const [effort, rel] of [
    ["sweep", "concepts/Two.md"],
    ["tidy", "concepts/One.md"],
  ] as const) {
    const key = list().querySelector<HTMLAnchorElement>(`[data-area-whole="${effort}"] [data-area-page="${rel}"] a[data-area-jira="DEMO-1"]`)!;
    key.focus();
    await railRepaintKeepingFocus();
    expect(document.activeElement === key).toBe(false);
    expect(railSpot()).toBe(`${effort}|${rel}|DEMO-1`);
  }
});

// ── The page line (P5), from `GET /api/wiki/page`'s `areas` field ─────────
const pageLine = (over: Record<string, unknown> = {}) => ({
  workWiki: "demo-work",
  efforts: [{ id: "tidy", name: "Tidy up", state: "active" }],
  issues: [{ key: "DEMO-7", summary: "Task seven", status: "Open", assignee: "Bo Byte", reporter: "Cy Cache", updated: utc(Date.now() - DAY) }],
  jiraBrowseUrl: null,
  ...over,
});
const lineFor = (l: unknown) => ctl.pageAreasLineFor(l as never, "en");

test("page line: a missing or malformed areas field draws nothing", () => {
  for (const bad of [undefined, null, "x", {}, pageLine({ efforts: "x" }), pageLine({ issues: { length: 1 } }), pageLine({ efforts: undefined }), pageLine({ issues: null })]) {
    expect(lineFor(bad)).toEqual({ line: "", list: "" });
  }
});

test("page line: an effort links to the work wiki only when the picker offers it, by the picker's spelling", () => {
  const plain = lineFor(pageLine()).line;
  expect(plain).not.toContain("wiki-area-effort-link");
  expect(plain).toContain('<span class="wiki-area-effort-text" data-area-effort="tidy"');
  document.body.insertAdjacentHTML("afterbegin", '<select id="wikiSelect"><option value="">-</option><option value="demo-fag">demo-fag</option><option value="Demo-Work">Demo-Work</option></select>');
  expect(lineFor(pageLine()).line).toContain('<a class="wiki-area-effort-link" href="/wiki?wiki=Demo-Work&amp;effort=tidy" data-area-effort="tidy">Tidy up</a>');
});

test("page line: keys link to Jira only with an http(s) browse URL; a javascript: URL gives plain-text keys", () => {
  const linked = lineFor(pageLine({ jiraBrowseUrl: "https://jira.example.test/browse/" })).list;
  expect(linked).toContain('href="https://jira.example.test/browse/DEMO-7"');
  for (const url of ["javascript:alert(1)//", "data:text/html,x", 42]) {
    const { list: l } = lineFor(pageLine({ jiraBrowseUrl: url }));
    expect(l).toContain('<span class="wiki-area-key">DEMO-7</span>');
    expect(l).not.toContain("data-area-jira");
    expect(l).not.toContain("href=");
  }
});

test("the read slice (P6a): the listing's areas marker alone shows Areas; with no «Without me» in the GET there is no «Uten meg» and nothing is hidden", async () => {
  // A «Without me» left on in this browser, and an issue with no assignee or
  // reporter (the pod's copy drops a person with no alias).
  localStorage.setItem("muninn.wiki.areas.demo-fag", JSON.stringify({ days: 30, withoutMe: true }));
  try {
    const body = areasBody("Alpha things");
    const bare = { key: "DEMO-3", summary: "Task three", status: "Open", updated: utc(RUN - 2 * DAY) };
    body.map.areas[0]!.issues.push(bare as never);
    body.map.areas[0]!.epics[0]!.issues.push(bare as never);
    const { withoutMe: _dropped, ...sliceBody } = body;
    // As the read slice's listing gives it: no `areasWiki`, only the marker.
    adopt(false, { runAt: RUN + 3_600_000, kind: "areas" });
    ctl.renderArea("alpha");
    expect(gets).toHaveLength(1);
    gets[0]!.answer(json(sliceBody));
    await settle();
    expect(list().querySelectorAll("[data-area-link]")).toHaveLength(2);
    expect(wrap().querySelector("h1")?.textContent).toBe("Alpha things");
    expect(document.querySelectorAll("[data-area-without-me]")).toHaveLength(0);
    expect(document.body.textContent).not.toContain("Uten meg");
    expect(document.body.textContent).not.toContain("Without me");
    const epic = wrap().querySelector<HTMLDetailsElement>('details[data-area-epic="DEMO-100"]')!;
    epic.setAttribute("open", "");
    expect(epic.textContent).toContain("DEMO-3");
  } finally {
    localStorage.removeItem("muninn.wiki.areas.demo-fag");
  }
});
