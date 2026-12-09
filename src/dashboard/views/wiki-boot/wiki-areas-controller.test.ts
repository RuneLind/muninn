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
  allPages: () => [],
  filters: { q: "", domain: "", folder: "", type: "", tag: "", status: "", followups: "", waiting: "", project: "", jira: "" } as AreasDeps["filters"],
  withWiki: (u) => `${u}?wiki=${encodeURIComponent(wiki)}`,
  pageUrlByRelPath: (rel) => `/wiki?wiki=${wiki}&relPath=${encodeURIComponent(rel)}`,
  currentStartUrl: () => `/wiki?wiki=${wiki}`,
  applyPendingPages: () => {},
  renderList,
  registeredWikis: () => [],
};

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
