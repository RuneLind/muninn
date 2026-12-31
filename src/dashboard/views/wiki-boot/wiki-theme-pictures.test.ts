/**
 * The start page's card for a wiki with themes while its pictures, a new map
 * and repaints come and go (`wiki-theme-pictures.ts` with the start cards).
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
let asked: { url: string; answer: (r: Response) => void; fail: (e: Error) => void }[] = [];
let mapAsks = 0;
let holdMap: Promise<void> | null = null;

const card = () => document.getElementById("wikiWorkCard")!;
const theme = (id: string) => card().querySelector<HTMLElement>(`.wiki-wm-theme[data-effort-id="${id}"]`)!;
const img = (id: string) => theme(id).querySelector("img");
/** What each theme has: its picture's address, `room` for one, or nothing. */
const shown = () => Object.fromEntries(themes.map((id) => [id, theme(id).classList.contains("wiki-th-pictured") ? (img(id)?.getAttribute("src") ?? "room") : null]));
const answer = async (nth: number, pictures: unknown) => (asked[nth]!.answer(json({ pictures })), await settle());
/** The start page is drawn anew, as when the reader comes back to it. */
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
    if (url.startsWith("/api/wiki/theme-facts")) return new Promise<Response>((answer, fail) => asked.push({ url, answer, fail }));
    if (!url.startsWith("/api/wiki/work-map?")) return json({}, 404);
    mapAsks++;
    const map = { ...fixtureThemeMap({ efforts: themes.map(themeOf) }), runAtMs: run };
    await holdMap;
    return json({ wiki, map, organizable: false });
  }) as typeof fetch;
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
  asked = [];
  mapAsks = 0;
  holdMap = null;
});

test("the pictures are asked for with the map, once; each theme keeps room until the answer, and one without gives it back", async () => {
  let give = () => {};
  holdMap = new Promise((done) => (give = done));
  await open();
  expect([mapAsks, asked.map((a) => a.url)]).toEqual([1, [`/api/wiki/theme-facts?wiki=${wiki}`]]);
  give();
  await settle();
  expect(shown()).toEqual({ kites: "room", sails: "room" });
  await answer(0, { kites: pic("a"), sails: null });
  expect(shown()).toEqual({ kites: address("a"), sails: null });
  expect(img("kites")!.getAttribute("alt")).toBe("");
  expect(asked).toHaveLength(1);
});

test("a repaint keeps the room while the answer is out, asks for nothing and puts the same picture back", async () => {
  await open();
  repaint();
  expect(shown()).toEqual({ kites: "room", sails: "room" });
  await answer(0, { kites: pic("a"), sails: null });
  const was = img("kites")!;
  repaint();
  expect(img("kites") === was).toBe(true);
  expect(shown()).toEqual({ kites: address("a"), sails: null });
  await open();
  expect(img("kites") === was).toBe(true);
  expect(asked).toHaveLength(1);
});

for (const [how, fail] of [["an error", () => asked[0]!.answer(json({ error: "no" }, 500))], ["no answer", () => asked[0]!.fail(new Error("gone"))]] as const) {
  test(`with ${how} the card stands without pictures, and says nothing of it`, async () => {
    await open();
    const text = card().textContent;
    fail();
    await settle();
    expect(shown()).toEqual({ kites: null, sails: null });
    expect(card().textContent).toBe(text);
  });
}

test("a new map asks again, and says so; what stands stays until the answer, and after one that fails", async () => {
  await open();
  await answer(0, { kites: pic("a"), sails: null });
  const was = img("kites")!;
  themes = ["winds", "kites", "sails"];
  await newMap();
  expect(asked.map((a) => a.url)).toEqual([`/api/wiki/theme-facts?wiki=${wiki}`, `/api/wiki/theme-facts?wiki=${wiki}&again=1`]);
  expect(shown()).toEqual({ winds: "room", kites: address("a"), sails: null });
  asked[1]!.answer(json({}, 500));
  await settle();
  expect(shown()).toEqual({ winds: null, kites: address("a"), sails: null });
  await newMap();
  await answer(2, { winds: pic("w"), kites: pic("b", 9), sails: null });
  expect(shown()).toEqual({ winds: address("w"), kites: address("b", 9), sails: null });
  // The same element, so a press on it that is under way goes on.
  expect(img("kites") === was).toBe(true);
});

test("an answer that comes after a newer one changes nothing", async () => {
  await open();
  await newMap();
  await answer(1, { kites: pic("new"), sails: pic("s") });
  await answer(0, { kites: pic("old"), sails: null });
  expect(shown()).toEqual({ kites: address("new"), sails: address("s") });
});

test("an answer for a wiki the reader has left does not land on the next one", async () => {
  await open();
  wiki = `demo-${++wikis}`;
  await newMap();
  expect(asked[1]!.url).toBe(`/api/wiki/theme-facts?wiki=${wiki}`);
  await answer(0, { kites: pic("left"), sails: pic("left") });
  expect(shown()).toEqual({ kites: "room", sails: "room" });
  await answer(1, { kites: pic("here"), sails: null });
  expect(shown()).toEqual({ kites: address("here"), sails: null });
});

test("an answer that comes while an article is open is there when the reader comes back", async () => {
  await open();
  document.getElementById("articleWrap")!.innerHTML = "<article>Text.</article>";
  await answer(0, { kites: pic("a"), sails: null });
  await open();
  expect(shown()).toEqual({ kites: address("a"), sails: null });
  expect(asked).toHaveLength(1);
});

test("a picture that cannot be shown leaves its theme without one", async () => {
  await open();
  await answer(0, { kites: pic("a"), sails: pic("b") });
  img("kites")!.dispatchEvent(new Event("error"));
  expect(shown()).toEqual({ kites: null, sails: address("b") });
  repaint();
  expect(shown()).toEqual({ kites: null, sails: address("b") });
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

test("a fold with sources stays open through a repaint, and a fold that closes takes the focus from what was in it", async () => {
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
  fold().querySelector("a")!.focus();
  press();
  expect(document.activeElement === fold().querySelector("summary")).toBe(true);
  repaint();
  expect(fold().open).toBe(false);
});
