/**
 * The start page's card for a wiki with themes: the map and its pictures land
 * together, and a repaint draws what stands (`wiki-theme-pictures.ts` with the
 * start cards). The second a map waits is a timer that the test lets run out.
 * Invented wiki only.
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
const pic = (id: string, second = 5) => ({ src: "youtube", id, second });
const address = (id: string, second = 5) => `/api/frames/youtube/${id}/${second}.jpg`;

let wiki = "";
let run = 0;
let themes: string[] = [];
let needs: unknown[] | undefined;
let asked: { url: string; answer: (r: Response) => void; fail: (e: Error) => void }[] = [];
let mapAsks = 0;
let holdMap: Promise<void> | null = null;
/** The timers for the map's wait and for the ↻ poll, by their length. */
let timers = new Map<number, () => void>();

const card = () => document.getElementById("wikiWorkCard")!;
const theme = (id: string) => card().querySelector<HTMLElement>(`.wiki-wm-theme[data-effort-id="${id}"]`)!;
const img = (id: string) => theme(id).querySelector("img");
const drawn = () => card().querySelector(".wiki-wm-theme") !== null;
/** Each theme's picture, or null for a theme without one. */
const shown = () => Object.fromEntries(themes.map((id) => [id, img(id)?.getAttribute("src") ?? null]));
const answer = async (nth: number, pictures: unknown) => (asked[nth]!.answer(json({ pictures })), await settle());
const runOut = async (ms: number) => (timers.get(ms)!(), await settle());
const WAIT = 1_000;
const POLL = 5_000;
/** The start page is drawn anew: the reader comes back to it, or (`stood`) presses one of its tabs. */
async function open(stood = false): Promise<void> {
  document.body.innerHTML = '<div id="articleWrap"><div class="wiki-start"><h1>Wiki</h1><div id="wikiWorkCard"></div><div id="wikiWhatsNew"></div></div></div>';
  cards.mountStartCards(stood);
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
    if (url.startsWith("/api/wiki/theme-facts")) return new Promise<Response>((answer, fail) => asked.push({ url, answer, fail }));
    if (url.startsWith("/api/wiki/work-map/refresh")) return json({ startedAt: Date.now() }, 202);
    if (!url.startsWith("/api/wiki/work-map?")) return json({}, 404);
    mapAsks++;
    const map = { ...fixtureThemeMap({ efforts: themes.map(themeOf), ...(needs ? { needsYou: needs as never } : {}) }), runAtMs: run };
    await holdMap;
    return json({ wiki, map, organizable: true });
  }) as typeof fetch;
  globalThis.setTimeout = ((fn: () => void, ms = 0) => (ms === WAIT || ms === POLL ? (timers.set(ms, fn), 0) : bunSetTimeout(fn, ms))) as unknown as typeof setTimeout;
  cards = await import("../components/wiki-start-cards.ts");
  cards.initStartCards({
    withWiki: (url) => `${url}${url.includes("?") ? "&" : "?"}wiki=${wiki}`,
    resolvePageName: () => null,
    workMapRunAt: () => run || null,
    workMapThemes: () => true,
    pages: () => PAGES,
    effortHref: (id) => `/wiki?wiki=${wiki}&effort=${id}`,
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

let wikis = 0;
beforeEach(() => {
  // The last test's card leaves; this one's wiki is its own.
  run = 0;
  document.body.innerHTML = '<div id="wikiWorkCard"></div>';
  cards.mountStartCards();
  wiki = `demo-${++wikis}`;
  run = Date.now() - 3_600_000;
  themes = ["kites", "sails"];
  needs = undefined;
  asked = [];
  timers = new Map();
  mapAsks = 0;
  holdMap = null;
});

test("the map and its pictures are asked for at once, and the card is drawn when both are here", async () => {
  let give = () => {};
  holdMap = new Promise((done) => (give = done));
  await open();
  expect([mapAsks, asked.map((a) => a.url)]).toEqual([1, [`/api/wiki/theme-facts?wiki=${wiki}`]]);
  give();
  await settle();
  expect([drawn(), card().style.display]).toEqual([false, "none"]);
  await answer(0, { kites: pic("a"), sails: null });
  expect(shown()).toEqual({ kites: address("a"), sails: null });
  expect([card().style.display, asked.length]).toEqual(["", 1]);
});

test("pictures that take longer than the wait are left out, and change nothing when they come; the reader who comes back has them", async () => {
  await open();
  expect(drawn()).toBe(false);
  await runOut(WAIT);
  expect(shown()).toEqual({ kites: null, sails: null });
  const stands = card().innerHTML;
  await answer(0, { kites: pic("a"), sails: null });
  expect(card().innerHTML).toBe(stands);
  repaint();
  await open(true);
  expect(shown()).toEqual({ kites: null, sails: null });
  await open();
  expect(shown()).toEqual({ kites: address("a"), sails: null });
  expect([asked.length, mapAsks]).toEqual([1, 2]);
});

for (const [how, fail] of [["an error", (nth: number) => asked[nth]!.answer(json({ error: "no" }, 500))], ["no answer", (nth: number) => asked[nth]!.fail(new Error("gone"))]] as const) {
  test(`with ${how} the card is drawn at once without pictures; it asks again when the reader comes back, and says so`, async () => {
    let give = () => {};
    holdMap = new Promise((done) => (give = done));
    await open();
    fail(0);
    await settle();
    give();
    await settle();
    expect([shown(), asked.length]).toEqual([{ kites: null, sails: null }, 1]);
    repaint();
    card().querySelector<HTMLElement>("#wikiWorkMapRefresh")!.click();
    await settle();
    await runOut(POLL);
    await open(true);
    expect([drawn(), asked.length]).toEqual([true, 1]);
    await open();
    expect([drawn(), card().style.display, asked[1]!.url]).toEqual([false, "none", `/api/wiki/theme-facts?wiki=${wiki}&again=1`]);
    await answer(1, { kites: pic("a"), sails: null });
    expect(shown()).toEqual({ kites: address("a"), sails: null });
  });
}

test("a viewer who may see no slides is not asked for again", async () => {
  await open();
  await answer(0, {});
  await open();
  expect([drawn(), asked.length]).toEqual([true, 1]);
});

test("a repaint and a return put the same pictures back, and ask for nothing", async () => {
  await open();
  await answer(0, { kites: pic("a"), sails: null });
  const was = img("kites")!;
  repaint();
  expect(img("kites") === was).toBe(true);
  await open();
  expect(img("kites") === was).toBe(true);
  expect([asked.length, mapAsks]).toEqual([1, 1]);
});

test("a newer map lands with its own pictures; until then the card stands as it was", async () => {
  await open();
  await answer(0, { kites: pic("a"), sails: null });
  const stands = card().innerHTML;
  themes = ["winds", "kites", "sails"];
  await newMap();
  expect(asked[1]!.url).toBe(`/api/wiki/theme-facts?wiki=${wiki}&again=1`);
  expect(card().innerHTML).toBe(stands);
  await answer(1, { winds: pic("w"), kites: pic("a"), sails: null });
  expect(shown()).toEqual({ winds: address("w"), kites: address("a"), sails: null });
  await newMap();
  asked[2]!.answer(json({}, 500));
  await settle();
  expect(shown()).toEqual({ winds: null, kites: null, sails: null });
});

test("a map that the ↻ poll brings lands with its pictures too, and a poll that brings the same one asks for none", async () => {
  await open();
  await answer(0, { kites: pic("a"), sails: null });
  card().querySelector<HTMLElement>("#wikiWorkMapRefresh")!.click();
  await settle();
  await runOut(POLL);
  expect([asked.length, shown().kites]).toEqual([1, address("a")]);
  run += 60_000;
  themes = ["winds", "kites"];
  await runOut(POLL);
  expect([asked.length, theme("winds") === null]).toEqual([2, true]);
  await answer(1, { winds: pic("w"), kites: pic("a") });
  expect(shown()).toEqual({ winds: address("w"), kites: address("a") });
});

test("an answer for a wiki the reader has left does not land on the next one", async () => {
  await open();
  wiki = `demo-${++wikis}`;
  const same = run;
  run = 0;
  cards.mountStartCards();
  run = same;
  await open();
  expect(asked[1]!.url).toBe(`/api/wiki/theme-facts?wiki=${wiki}`);
  await answer(0, { kites: pic("left"), sails: pic("left") });
  expect(drawn()).toBe(false);
  await answer(1, { kites: pic("here"), sails: null });
  expect(shown()).toEqual({ kites: address("here"), sails: null });
});

test("a file that does not load keeps its box, with nothing in it; a newer map tries it again", async () => {
  await open();
  await answer(0, { kites: pic("a"), sails: pic("b") });
  const [gone, good] = [img("kites")!, img("sails")!];
  Object.defineProperty(good, "naturalWidth", { value: 1280 });
  gone.dispatchEvent(new Event("error"));
  repaint();
  expect([img("kites") === gone, gone.style.visibility, theme("kites").querySelector(".wiki-th-pic") !== null]).toEqual([true, "hidden", true]);
  await newMap();
  await answer(1, { kites: pic("a"), sails: pic("b") });
  expect([img("kites") === gone, img("kites")!.style.visibility, img("sails") === good]).toEqual([false, "", true]);
});

test("a newer map waits for a press on the card, and the ✓ that is pressed ticks off the item it stands at", async () => {
  const item = (title: string) => ({ title, kind: "gap", why: "", action: "", pages: [], hubs: [], count: 1 });
  needs = [item("One"), item("Two")];
  await open();
  await answer(0, {});
  const done = card().querySelector<HTMLElement>('[data-wm-done="0"]')!;
  done.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  needs = [item("Zero"), item("One"), item("Two")];
  await newMap();
  await answer(1, {});
  expect(done.isConnected).toBe(true);
  done.dispatchEvent(new Event("pointerup", { bubbles: true }));
  done.click();
  await settle();
  expect([...card().querySelectorAll(".wiki-wm-need-title")].map((e) => e.textContent)).toEqual(["Zero", "Two"]);
});

test("an item that is open stays open through a repaint, and its button keeps the focus", async () => {
  await open();
  await answer(0, {});
  const button = () => card().querySelector<HTMLElement>(".wiki-th-open")!;
  const rest = () => document.getElementById(button().getAttribute("aria-controls")!)!;
  expect([button().getAttribute("aria-expanded"), rest().hidden]).toEqual(["false", true]);
  button().focus();
  button().click();
  expect([button().getAttribute("aria-expanded"), rest().hidden, document.activeElement === button()]).toEqual(["true", false, true]);
  await newMap();
  await answer(1, {});
  expect([button().getAttribute("aria-expanded"), document.activeElement === button()]).toEqual(["true", true]);
  button().click();
  expect([button().getAttribute("aria-expanded"), rest().hidden, document.activeElement === button()]).toEqual(["false", true, true]);
});

test("a fold with sources stays open through a repaint, and a fold that closes takes the focus from what was in it", async () => {
  await open();
  await answer(0, {});
  const fold = () => theme("kites").querySelector<HTMLDetailsElement>("details")!;
  // The click, then the browser's own toggle; happy-dom's `click()` does them the other way round.
  const press = () => {
    fold().querySelector("summary")!.dispatchEvent(Object.assign(new Event("click", { bubbles: true }), { detail: 1 }));
    fold().open = !fold().open;
  };
  press();
  repaint();
  expect(fold().open).toBe(true);
  fold().querySelector("a")!.focus();
  press();
  expect(document.activeElement === fold().querySelector("summary")).toBe(true);
  repaint();
  expect(fold().open).toBe(false);
});
