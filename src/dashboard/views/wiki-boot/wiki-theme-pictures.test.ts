/**
 * The start page's card for a wiki with themes, in the page: the pictures that
 * came with its map, what a repaint keeps, and the one question that tells of
 * an opening. Invented wiki only.
 *
 * Own process: it installs happy-dom's globals, so it is alone in its
 * `bun test` link.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { fixtureTheme, fixtureThemeMap } from "../../../test/theme-map-fixture.ts";

type Cards = typeof import("../components/wiki-start-cards.ts");
let cards: Cards;

const g = globalThis as unknown as Record<string, unknown>;
const IGNORE = new Set(["constructor", "undefined", "NaN", "global", "globalThis", "console"]);
const saved = new Map<string, PropertyDescriptor | undefined>();
const realFetch = globalThis.fetch;
const bunSetTimeout = globalThis.setTimeout;
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => bunSetTimeout(r, 0));
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const PAGES = ["kites", "sails", "winds"].map((id) => ({ relPath: `sources/${id}.md`, title: id }));
const themeOf = (id: string) => fixtureTheme(id, { pages: [{ id: `sources/${id}.md`, role: "source" }] });
const pic = (id: string) => ({ src: "youtube", id, second: 5 });
const address = (id: string) => `/api/frames/youtube/${id}/5.jpg`;
const WORK_MAP = { version: 1, model: "m", coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 14, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] }, summary: "", needsYou: [], themes: [], efforts: [], retired: [], loose: [] };

let run = 0;
let workMap = false;
let themes: string[] = [];
let pictures: Record<string, unknown> = {};
/** What the card asked for, without the wiki. */
let asked: string[] = [];
const openings = () => asked.filter((url) => url.startsWith("/api/wiki/theme-facts"));
/** The ↻ poll's timer. */
let poll = () => {};

const card = () => document.getElementById("wikiWorkCard")!;
const theme = (id: string) => card().querySelector<HTMLElement>(`.wiki-wm-theme[data-effort-id="${id}"]`)!;
const img = (id: string) => theme(id).querySelector("img");
/** Each theme's picture, or null for a theme without one. */
const shown = () => Object.fromEntries(themes.map((id) => [id, img(id)?.getAttribute("src") ?? null]));
/** The start page is drawn anew: the reader comes to it, or back. */
async function open(): Promise<void> {
  document.body.innerHTML = '<div id="articleWrap"><div class="wiki-start"><h1>Wiki</h1><div id="wikiWorkCard"></div><div id="wikiWhatsNew"></div></div></div>';
  cards.mountStartCards();
  await settle();
}
/** The night's map lands, and the listing tells of it. */
async function newMap(): Promise<void> {
  run += 60_000;
  cards.refreshWorkCardFromListing();
  await settle();
}
/** A repaint that asks for nothing new: an item is ticked, and put back. */
const repaint = () => {
  card().querySelector<HTMLElement>("[data-wm-done]")!.click();
  card().querySelector<HTMLElement>("#wikiWorkMapRestore")!.click();
};

beforeAll(async () => {
  const win = new GlobalWindow({ url: "http://localhost:3011/wiki?wiki=demo" });
  for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(win))) {
    if (IGNORE.has(key)) continue;
    const cur = Object.getOwnPropertyDescriptor(globalThis, key);
    if (cur && "value" in desc && cur.value === desc.value) continue;
    saved.set(key, cur);
    const next = "value" in desc && desc.value === win ? { ...desc, value: globalThis } : desc;
    Object.defineProperty(globalThis, key, { ...next, configurable: true });
  }
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    asked.push(url.replace(/[?&]wiki=demo$/, ""));
    if (url.startsWith("/api/wiki/theme-facts")) return json({});
    if (url.startsWith("/api/wiki/work-map/refresh")) return json({ startedAt: Date.now() }, 202);
    if (!url.startsWith("/api/wiki/work-map?")) return json({}, 404);
    if (workMap) return json({ map: { ...WORK_MAP, wiki: "demo", runAtMs: run }, organizable: true });
    return json({ map: { ...fixtureThemeMap({ efforts: themes.map(themeOf) }), runAtMs: run }, pictures, organizable: true });
  }) as typeof fetch;
  globalThis.setTimeout = ((fn: () => void, ms = 0) => (ms === 5_000 ? ((poll = fn), 0) : bunSetTimeout(fn, ms))) as unknown as typeof setTimeout;
  cards = await import("../components/wiki-start-cards.ts");
  cards.initStartCards({
    withWiki: (url) => `${url}${url.includes("?") ? "&" : "?"}wiki=demo`,
    resolvePageName: () => null,
    workMapRunAt: () => run || null,
    pages: () => PAGES,
    effortHref: (id) => `/wiki?wiki=demo&effort=${id}`,
  });
  document.addEventListener("click", (e) => void cards.handleWorkCardClick(e.target as Element));
});

afterAll(() => {
  globalThis.fetch = realFetch;
  globalThis.setTimeout = bunSetTimeout;
  for (const [key, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete g[key];
  }
});

beforeEach(async () => {
  // The last test's card leaves, and its map with it.
  run = 0;
  await open();
  run = Date.now() - 3_600_000;
  workMap = false;
  themes = ["kites", "sails"];
  pictures = { kites: pic("a") };
  asked = [];
});

// First: what is counted is the page load, and every test here is in one.
test("the first themes card after the page load is told of once; a wiki without a map and a work map's card tell of nothing", async () => {
  run = 0;
  await open();
  run = Date.now() - 3_600_000;
  workMap = true;
  await open();
  expect([card().querySelector(".wiki-wn-title")?.textContent, openings()]).toEqual(["Your work", []]);
  run = 0;
  await open();
  run = Date.now() - 3_600_000;
  workMap = false;
  await open();
  expect(openings()).toEqual(["/api/wiki/theme-facts"]);
  repaint();
  await newMap();
  await open();
  expect(openings()).toHaveLength(1);
});

test("the card has the pictures its map came with, and no question of its own", async () => {
  await open();
  expect(shown()).toEqual({ kites: address("a"), sails: null });
  expect(asked.filter((url) => url.startsWith("/api/wiki/work-map") && !url.includes("checks"))).toEqual(["/api/wiki/work-map"]);
});

test("a repaint keeps the elements of the pictures", async () => {
  await open();
  const was = img("kites")!;
  asked = [];
  repaint();
  expect([img("kites") === was, asked]).toEqual([true, []]);
});

test("a newer map lands at once with its own pictures, from the listing and from ↻", async () => {
  await open();
  const was = img("kites")!;
  themes = ["winds", "kites", "sails"];
  pictures = { winds: pic("w"), kites: pic("a") };
  await newMap();
  expect([shown(), img("kites") === was]).toEqual([{ winds: address("w"), kites: address("a"), sails: null }, true]);
  card().querySelector<HTMLElement>("#wikiWorkMapRefresh")!.click();
  await settle();
  run += 60_000;
  pictures = { kites: pic("b") };
  poll();
  await settle();
  expect(shown()).toEqual({ winds: null, kites: address("b"), sails: null });
});

test("a file that does not load leaves its box with nothing in it, and the next repaint tries it again", async () => {
  pictures = { kites: pic("a"), sails: pic("b") };
  await open();
  const [gone, good] = [img("kites")!, img("sails")!];
  gone.dispatchEvent(new Event("error"));
  expect([img("kites") === null, theme("kites").querySelector(".wiki-th-pic") !== null]).toEqual([true, true]);
  repaint();
  expect([img("kites")?.getAttribute("src"), img("kites") === gone, img("sails") === good]).toEqual([address("a"), false, true]);
});

test("the desktop's form begins at exactly 440px inside the card", async () => {
  await open();
  card().style.padding = "0 15px 0 17px";
  let width = 472;
  Object.defineProperty(card(), "clientWidth", { get: () => width });
  repaint();
  expect(card().classList.contains("wiki-th-wide")).toBe(true);
  width = 471;
  repaint();
  expect(card().classList.contains("wiki-th-wide")).toBe(false);
});

test("a card that left the page, whose size is then none, does not set the form of the next one", async () => {
  const real = g.ResizeObserver;
  const told: (() => void)[] = [];
  g.ResizeObserver = class { constructor(tell: () => void) { told.push(tell); } observe() {} };
  try {
    await open();
    let width = 900;
    Object.defineProperty(card(), "clientWidth", { get: () => width });
    card().style.padding = "0 16px";
    repaint();
    expect(card().classList.contains("wiki-th-wide")).toBe(true);
    document.body.innerHTML = "";
    width = 0;
    told.at(-1)!();
    await open();
    // Not laid out yet: it has the last form.
    expect(card().classList.contains("wiki-th-wide")).toBe(true);
  } finally {
    g.ResizeObserver = real;
  }
});

test("a work map's card never gets the desktop's form, also not after a themes card that had it", async () => {
  const wide = async () => {
    await open();
    Object.defineProperty(card(), "clientWidth", { value: 900 });
    card().style.padding = "0 16px";
    await newMap();
    return card().classList.contains("wiki-th-wide");
  };
  expect(await wide()).toBe(true);
  run = 0;
  await open();
  run = Date.now() - 3_600_000;
  workMap = true;
  expect([await wide(), card().querySelector(".wiki-wn-title")?.textContent]).toEqual([false, "Your work"]);
});

test("an item that is open stays open through a repaint, and its button keeps the focus", async () => {
  await open();
  const button = () => card().querySelector<HTMLElement>(".wiki-th-open")!;
  const rest = () => document.getElementById(button().getAttribute("aria-controls")!)!;
  expect([button().getAttribute("aria-expanded"), rest().hidden]).toEqual(["false", true]);
  button().focus();
  button().click();
  expect([button().getAttribute("aria-expanded"), rest().hidden, document.activeElement === button()]).toEqual(["true", false, true]);
  await newMap();
  expect([button().getAttribute("aria-expanded"), document.activeElement === button()]).toEqual(["true", true]);
  button().click();
  expect([button().getAttribute("aria-expanded"), rest().hidden, document.activeElement === button()]).toEqual(["false", true, true]);
});

test("a fold with sources stays open or closed through a repaint, as the reader left it", async () => {
  await open();
  const fold = () => theme("kites").querySelector<HTMLDetailsElement>("details")!;
  // The click, then the browser's own toggle; happy-dom's `click()` does them the other way round.
  const press = () => {
    fold().querySelector("summary")!.dispatchEvent(Object.assign(new Event("click", { bubbles: true }), { detail: 1 }));
    fold().open = !fold().open;
  };
  press();
  repaint();
  expect(fold().open).toBe(true);
  press();
  repaint();
  expect(fold().open).toBe(false);
});
