/**
 * An open theme page while its facts, a new map and another theme come and go
 * (`wiki-theme-live.ts` with the effort controller). Invented wiki only.
 *
 * Own process: it installs happy-dom's globals and mocks the rail controller,
 * so it is alone in its `bun test` link.
 */
import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { fixtureTheme, fixtureThemeMap } from "../../../test/theme-map-fixture.ts";
import type { EffortDeps } from "../components/wiki-effort-controller.ts";

type Ctl = typeof import("../components/wiki-effort-controller.ts");
type State = typeof import("../components/wiki-shell-state.ts");
let ctl: Ctl;
let state: State;

const g = globalThis as unknown as Record<string, unknown>;
const IGNORE = new Set(["constructor", "undefined", "NaN", "global", "globalThis", "console"]);
const saved = new Map<string, PropertyDescriptor | undefined>();
const realFetch = globalThis.fetch;
const bunSetTimeout = globalThis.setTimeout;
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => bunSetTimeout(r, 0));
};

const DAY = 86_400_000;
const NOW = Date.now();
const day = (ago: number) => new Date(NOW - ago * DAY).toISOString().slice(0, 10);
const PAGES = [
  { relPath: "sources/kite-a.md", name: "kite-a", title: "Kite A", type: "source", created: day(2) },
  { relPath: "sources/kite-b.md", name: "kite-b", title: "Kite B", type: "source", created: day(40) },
  { relPath: "sources/sail-a.md", name: "sail-a", title: "Sail A", type: "source", created: day(2) },
  { relPath: "sources/kite-c.md", name: "kite-c", title: "Kite C", type: "source", created: day(1) },
];
const themeOf = (id: string, ...names: string[]) => fixtureTheme(id, { name: id, pages: names.map((n) => ({ id: `sources/${n}.md`, role: "source" as const })) });
const mapWith = (runAtMs: number, ...kites: string[]) => ({ ...fixtureThemeMap({ efforts: [themeOf("kites", ...kites), themeOf("sails", "sail-a")] }), runAtMs });

/** Each facts GET, held until the test answers it; a map GET is answered at once. */
let asked: { url: string; answer: (r: Response) => void }[] = [];
let map: unknown;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const slides = { src: "youtube", id: "aaaaaaaaaaa", seconds: [5, 60], best: 60 };
const found = (...names: string[]) => json({ sources: names.map((n) => ({ relPath: `sources/${n}.md`, found: `Found in ${n}.`, from: "verdict", slides })) });

const wrap = () => document.getElementById("articleWrap")!;
const words = () => [...wrap().querySelectorAll(".wiki-tf-found")].map((p) => p.textContent);
const titles = () => [...wrap().querySelectorAll(".wiki-ef-sources a[data-relpath]")].map((a) => a.textContent);
const marked = () => [...wrap().querySelectorAll(".wiki-tf-new")].map((n) => n.closest("li")!.querySelector("a")!.textContent);
const weeks = (label: string) => [...wrap().querySelectorAll<HTMLElement>("[data-tf-weeks]")].find((b) => b.textContent === label)!;
const failed = () => wrap().textContent.includes("could not be loaded");

let wiki = "";
const deps: EffortDeps = {
  WIKI: () => wiki,
  allPages: () => PAGES as never,
  filters: { q: "", domain: "", folder: "", type: "", tag: "", status: "", followups: "", waiting: "", project: "", jira: "" } as EffortDeps["filters"],
  workMapThemes: () => true,
  withWiki: (u) => `${u}${u.includes("?") ? "&" : "?"}wiki=${wiki}`,
  pageUrlByRelPath: (rel) => `/wiki?wiki=${wiki}&relPath=${encodeURIComponent(rel)}`,
  currentStartUrl: () => `/wiki?wiki=${wiki}`,
  applyPendingPages: () => {},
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
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = String(input);
    if (!url.startsWith("/api/wiki/theme-facts")) return Promise.resolve(json({ wiki, map }));
    return new Promise<Response>((answer) => asked.push({ url, answer }));
  }) as typeof fetch;
  const rail = await import("../components/wiki-rail-controller.ts");
  mock.module("../components/wiki-rail-controller.ts", () => ({ ...rail, renderList: () => {} }));
  state = await import("../components/wiki-shell-state.ts");
  ctl = await import("../components/wiki-effort-controller.ts");
  ctl.initEffort(deps);
});

afterAll(() => {
  globalThis.fetch = realFetch;
  state.setWorkMapRunAt(null);
  for (const [key, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete g[key];
  }
});

let run = NOW - DAY;
let wikis = 0;
beforeEach(() => {
  asked = [];
  wiki = `demo-${wikis++}`; // its own storage and its own map
  document.body.innerHTML = '<div id="articleWrap"></div><div id="connBody"></div>';
});

/** The night's map lands, with these kites, and the listing tells of it. */
async function newMap(...kites: string[]) {
  run += 60_000;
  map = mapWith(run, ...kites);
  state.setWorkMapRunAt(run);
}
async function open(id: string, ...kites: string[]) {
  if (kites.length) await newMap(...kites);
  ctl.renderEffort(id);
  await settle();
}
async function refresh(...kites: string[]) {
  await newMap(...kites);
  ctl.refreshEffortFromListing();
  await settle();
}

test("the page stands before its facts, and they fill in", async () => {
  await open("kites", "kite-a", "kite-b");
  expect(titles()).toEqual(["Kite A", "Kite B"]);
  expect(asked.map((a) => a.url)).toEqual([`/api/wiki/theme-facts?id=kites&wiki=${wiki}`]);
  expect(words()).toEqual([]);
  asked[0]!.answer(found("kite-a", "kite-b"));
  await settle();
  expect(words()).toEqual(["Found in kite-a.", "Found in kite-b."]);
  expect(wrap().querySelector(".wiki-tf-shot img")?.getAttribute("src")).toContain("/youtube/aaaaaaaaaaa/60.jpg");
  expect(wrap().querySelector(".wiki-tf-shot img")?.getAttribute("loading")).toBe("lazy");
  expect(asked).toHaveLength(1);
});

test("facts of a theme that was left land on no other, also when the reader comes back", async () => {
  await open("kites", "kite-a", "kite-b");
  await open("sails");
  asked[0]!.answer(found("kite-a", "sail-a"));
  await settle();
  expect(words()).toEqual([]);
  await open("kites");
  expect(asked.map((a) => a.url.includes("refresh"))).toEqual([false, false, false]);
  asked[1]!.answer(json({}, 500)); // the sails' late failure is not the kites' either
  await settle();
  expect(failed()).toBe(false);
  asked[2]!.answer(found("kite-a", "kite-b"));
  await settle();
  expect(words()).toHaveLength(2);
});

test("facts that fail are told of once, and a later map asks again", async () => {
  await open("kites", "kite-a");
  asked[0]!.answer(json({ error: "x" }, 500));
  await settle();
  expect(failed()).toBe(true);
  expect(titles()).toEqual(["Kite A"]);
  await refresh("kite-a");
  asked[1]!.answer(found("kite-a"));
  await settle();
  expect(failed()).toBe(false);
  expect(words()).toEqual(["Found in kite-a."]);
});

test("a new map keeps the facts, the choice, the slide's own element and focus, and asks again as a refresh", async () => {
  await open("kites", "kite-a", "kite-b");
  asked[0]!.answer(found("kite-a", "kite-b"));
  await settle();
  weeks("2 weeks").focus();
  weeks("2 weeks").click();
  expect(titles()).toEqual(["Kite A"]);
  expect(document.activeElement).toBe(weeks("2 weeks"));
  expect(weeks("2 weeks").getAttribute("aria-pressed")).toBe("true");
  const shot = wrap().querySelector<HTMLElement>(".wiki-tf-shot")!;
  shot.focus();
  await refresh("kite-a", "kite-b", "kite-c");
  expect(titles()).toEqual(["Kite C", "Kite A"]);
  expect(words()).toEqual(["Found in kite-a."]); // kept while the new ones are asked for
  expect(wrap().querySelector(".wiki-tf-shot")).toBe(shot);
  expect(document.activeElement).toBe(shot);
  expect(asked[1]!.url).toBe(`/api/wiki/theme-facts?id=kites&wiki=${wiki}&refresh=1`);
  asked[1]!.answer(json({}, 500));
  await settle();
  expect(words()).toEqual(["Found in kite-a."]); // a refresh that fails takes nothing away
  expect(failed()).toBe(false);
});

test("of two answers on their way, the one asked for last counts, also when it comes first", async () => {
  await open("kites", "kite-a");
  await refresh("kite-a", "kite-c");
  asked[1]!.answer(found("kite-a", "kite-c"));
  await settle();
  asked[0]!.answer(found("kite-a"));
  await settle();
  expect(words()).toEqual(["Found in kite-c.", "Found in kite-a."]);
});

test("the choice is not remembered to the next opening", async () => {
  await open("kites", "kite-a", "kite-b");
  weeks("1 week").click();
  expect(titles()).toEqual(["Kite A"]);
  await open("sails");
  await open("kites");
  expect(weeks("All").getAttribute("aria-pressed")).toBe("true");
  expect(titles()).toEqual(["Kite A", "Kite B"]);
});

test("a source that came since the theme was last opened says New", async () => {
  await open("kites", "kite-a");
  expect(marked()).toEqual([]);
  sessionStorage.clear(); // another tab, another day
  localStorage.setItem("muninn.wiki.themeSources.v1", JSON.stringify({ [`${wiki}x`]: { kites: ["sources/kite-a.md"] } }));
  wiki += "x";
  await open("kites", "kite-a", "kite-c");
  expect(marked()).toEqual(["Kite C"]);
});
