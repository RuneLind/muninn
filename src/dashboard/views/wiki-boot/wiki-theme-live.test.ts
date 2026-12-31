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
const bunClearTimeout = globalThis.clearTimeout;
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
  { relPath: "sources/kite-d.md", name: "kite-d", title: "Kite D", type: "source", created: day(20) },
];
const themeOf = (id: string, ...names: string[]) => fixtureTheme(id, { name: id, pages: names.map((n) => ({ id: `sources/${n}.md`, role: "source" as const })) });
const mapWith = (runAtMs: number, ...kites: string[]) => ({ ...fixtureThemeMap({ efforts: [themeOf("kites", ...kites), themeOf("sails", "sail-a")] }), runAtMs });

/** Each facts GET, held until the test answers it; a map GET is answered at once, or held in `heldMaps`. */
let asked: { url: string; answer: (r: Response) => void; fail: (why: Error) => void }[] = [];
let map: unknown;
let stories: unknown;
let heldMaps: (() => void)[] | null = null;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const slides = { src: "youtube", id: "aaaaaaaaaaa", seconds: [5, 60], best: 60 };
const factsOf = (names: string[], text = "Found in") => names.map((n) => ({ relPath: `sources/${n}.md`, found: `${text} ${n}.`, from: "verdict", slides }));
const found = (...names: string[]) => json({ sources: factsOf(names), standIns: 0 });

const wrap = () => document.getElementById("articleWrap")!;
const words = () => [...wrap().querySelectorAll(".wiki-tf-found")].map((p) => p.textContent);
const titles = () => [...wrap().querySelectorAll(".wiki-ef-sources a[data-relpath]")].map((a) => a.textContent);
const marked = () => [...wrap().querySelectorAll(".wiki-tf-new")].map((n) => n.closest("li")!.querySelector("a")!.textContent);
const weeks = (label: string) => [...wrap().querySelectorAll<HTMLElement>("[data-tf-weeks]")].find((b) => b.textContent === label)!;
const failed = () => wrap().textContent.includes("could not be loaded");

const rows = () => [...wrap().querySelectorAll<HTMLElement>(".wiki-tf-row")];
const waits = () => rows().map((row) => row.classList.contains("wiki-tf-waits"));
const note = () => wrap().querySelector(".wiki-tf-note:not(.wiki-tf-hidden)")?.textContent ?? "";
/** What a screen reader is told: the status lines outside the pane, which no redraw replaces. */
const lines = () => [...document.querySelectorAll("[role=status]")].filter((el) => !wrap().contains(el));
const heard = () => lines().map((el) => el.textContent).join("|");
const KEY = "muninn.wiki.themeSources.v1";
const stored = () => (JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, Record<string, string[]>>)[wiki];
const store = (lists: Record<string, string[]>) => localStorage.setItem(KEY, JSON.stringify({ [wiki]: lists }));
const src = (...names: string[]) => names.map((n) => `sources/${n}.md`);

let wiki = "";
let pages = PAGES;
const deps: EffortDeps = {
  WIKI: () => wiki,
  allPages: () => pages as never,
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
    if (!url.startsWith("/api/wiki/theme-facts")) {
      const answer = json({ wiki, map, ...(stories ? { stories, storiesAt } : {}) }); // the file as it is when it is asked for
      return heldMaps ? new Promise<Response>((r) => heldMaps!.push(() => r(answer))) : Promise.resolve(answer);
    }
    return new Promise<Response>((answer, fail) => asked.push({ url, answer, fail }));
  }) as typeof fetch;
  const rail = await import("../components/wiki-rail-controller.ts");
  mock.module("../components/wiki-rail-controller.ts", () => ({ ...rail, renderList: () => {} }));
  state = await import("../components/wiki-shell-state.ts");
  ctl = await import("../components/wiki-effort-controller.ts");
  ctl.initEffort(deps);
});

afterAll(() => {
  globalThis.fetch = realFetch;
  globalThis.setTimeout = bunSetTimeout;
  globalThis.clearTimeout = bunClearTimeout;
  state.setWorkMapRunAt(null);
  for (const [key, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete g[key];
  }
});

/** The page's timers of 35 seconds, for the test to end. */
let late: (() => void)[] = [];
const over = () => {};
/** How many of them run. */
const running = () => late.filter((end) => end !== over).length;
let run = NOW - DAY;
let storiesAt: number | null = null;
let wikis = 0;
beforeEach(() => {
  asked = [];
  late = [];
  heldMaps = null;
  stories = undefined;
  storiesAt = null;
  pages = PAGES;
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    if (ms !== 35_000) return bunSetTimeout(fn, ms);
    const nth = late.length;
    late.push(() => ((late[nth] = over), fn()));
    return { nth };
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((timer?: { nth?: number }) => (timer?.nth === undefined ? bunClearTimeout(timer as never) : (late[timer.nth] = over))) as unknown as typeof clearTimeout;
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
/** The night's map lands without the kites. */
async function kitesLeave() {
  run += 60_000;
  map = { ...fixtureThemeMap({ efforts: [themeOf("sails", "sail-a")] }), runAtMs: run };
  state.setWorkMapRunAt(run);
  ctl.refreshEffortFromListing();
  await settle();
}
/** The listing names other pages, on the same map. */
async function listing(...names: string[]) {
  pages = PAGES.filter(({ name }) => names.includes(name));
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
  expect(asked.map((a) => a.url.includes("again"))).toEqual([false, false, false]);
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

test("a new map keeps the facts, the choice, the slide's own element and focus, and asks again as the same opening", async () => {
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
  expect(asked[1]!.url).toBe(`/api/wiki/theme-facts?id=kites&wiki=${wiki}&again=1`);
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

test("facts go into the rows that stand: nothing is drawn again, and what is used stays", async () => {
  await open("kites", "kite-a", "kite-b");
  const before = [...wrap().querySelectorAll("*")];
  const link = rows()[1]!.querySelector("a")!;
  link.focus();
  const said = factsOf(["kite-a", "kite-b"]);
  said[1]!.found = "Tails < 6 m & a <b>wind</b> do.";
  asked[0]!.answer(json({ sources: said }));
  await settle();
  expect(words()).toEqual(["Found in kite-a.", "Tails < 6 m & a <b>wind</b> do."]);
  expect(before.filter((el) => !el.isConnected).map((el) => el.className)).toEqual([]);
  expect(document.activeElement === link).toBe(true);
});

test("a row keeps room for its facts while they are on their way, and no longer when they fail", async () => {
  await open("kites", "kite-a", "kite-b");
  expect(waits()).toEqual([true, true]);
  asked[0]!.answer(found("kite-a", "kite-b"));
  await settle();
  expect(waits()).toEqual([false, false]);
  await refresh("kite-a", "kite-b", "kite-c");
  expect(titles()[0]).toBe("Kite C");
  expect(waits()).toEqual([true, false, false]);
  asked[1]!.answer(json({}, 500));
  await settle();
  expect(waits()).toEqual([false, false, false]);
});

test("a first answer is used when a refresh was asked for meanwhile, whichever of them comes first", async () => {
  for (const firstLast of [true, false]) {
    wiki += "x";
    asked = [];
    await open("kites", "kite-a");
    await refresh("kite-a", "kite-c");
    const answers = [() => asked[1]!.answer(json({}, 500)), () => asked[0]!.answer(found("kite-a"))];
    if (!firstLast) answers.reverse();
    answers[0]!();
    await settle();
    expect(failed()).toBe(false);
    expect(words()).toEqual(firstLast ? [] : ["Found in kite-a."]);
    answers[1]!();
    await settle();
    expect(failed()).toBe(false);
    expect(words()).toEqual(["Found in kite-a."]);
  }
});

test("summaries that did not answer are told of, and asked for once more while the theme is open", async () => {
  const standIn = (text: string, standIns: number) => json({ sources: factsOf(["kite-a", "kite-b"], text), standIns });
  await open("kites", "kite-a", "kite-b");
  asked[0]!.answer(standIn("Begins", 1));
  await settle();
  expect(note()).toBe("Some saved summaries did not answer. Those sources show how their page begins.");
  expect([asked.length, late.length]).toEqual([1, 1]);
  const shot = wrap().querySelector<HTMLElement>(".wiki-tf-shot")!;
  shot.focus();
  late[0]!();
  expect(asked[1]!.url).toContain("&again=1");
  asked[1]!.answer(standIn("Still begins", 1));
  await settle();
  expect(words()).toEqual(["Still begins kite-a.", "Still begins kite-b."]);
  expect(note()).toContain("did not answer");
  expect(late).toHaveLength(1); // once
  expect(document.activeElement === shot).toBe(true);

  await refresh("kite-a", "kite-b"); // the next map is a new question
  asked[2]!.answer(standIn("Begins", 1));
  await settle();
  expect(late).toHaveLength(2);
  late[1]!();
  asked[3]!.answer(json({ sources: factsOf(["kite-a", "kite-b"]).map((fact) => ({ ...fact, slides: { ...slides, best: 5 } })), standIns: 0 }));
  await settle();
  // Another slide, in the button that stood.
  expect(shot.isConnected && document.activeElement === shot).toBe(true);
  expect(shot.dataset.second).toBe("5");
  expect([...shot.querySelectorAll("img")].map((img) => new URL(img.src).pathname)).toEqual(["/api/frames/youtube/aaaaaaaaaaa/5.jpg"]);
  expect(note()).toBe("");
  expect(words()).toEqual(["Found in kite-a.", "Found in kite-b."]);
});

test("a theme that was left, or has a newer question out, does not ask again", async () => {
  const standIn = () => json({ sources: factsOf(["kite-a"]), standIns: 1 });
  await open("kites", "kite-a");
  asked[0]!.answer(standIn());
  await settle();
  await refresh("kite-a", "kite-c");
  late[0]!();
  expect(asked).toHaveLength(2);
  asked[1]!.answer(standIn());
  await settle();
  await open("kites");
  late[1]!();
  expect(asked).toHaveLength(3); // the opening's own
});

test("the list of a theme is stored at each opening and at no repaint: a tab on an older map takes nothing back", async () => {
  await open("kites", "kite-a", "kite-b");
  expect(stored()).toEqual({ kites: src("kite-a", "kite-b") });
  store({ tides: src("x"), kites: src("kite-c", "kite-a", "kite-b") }); // a newer tab
  weeks("1 week").click();
  expect(stored()).toEqual({ tides: src("x"), kites: src("kite-c", "kite-a", "kite-b") });
  await open("kites");
  expect(stored()).toEqual({ tides: src("x"), kites: src("kite-a", "kite-b", "kite-c") });
});

test("a source that comes while the theme stands open is New, and is not taken for seen until the theme is opened again", async () => {
  await open("kites", "kite-a");
  await refresh("kite-a", "kite-c");
  expect(marked()).toEqual(["Kite C"]);
  expect(stored()).toEqual({ kites: src("kite-a") });
  await open("kites");
  expect(marked()).toEqual(["Kite C"]);
  expect(stored()).toEqual({ kites: src("kite-c", "kite-a") });
});

test("a chosen stretch is told in one line that stood before the choice and outlives each redraw", async () => {
  await open("kites", "kite-a", "kite-b");
  const line = lines()[0];
  expect(heard()).toBe("");
  weeks("2 weeks").click();
  expect(heard()).toBe("2 weeks. Sources 1. 1 older source not shown.");
  weeks("3 weeks").click(); // the same sources, and still an answer to the press
  expect(heard()).toBe("3 weeks. Sources 1. 1 older source not shown.");
  pages = PAGES.map((page) => ({ ...page, title: `${page.title}!` }));
  ctl.refreshEffortFromListing();
  expect(titles()).toEqual(["Kite A!"]);
  expect(heard()).toBe("3 weeks. Sources 1. 1 older source not shown."); // still what is drawn
  await refresh("kite-a", "kite-b", "kite-c");
  expect(heard()).toBe(""); // two sources now, and a new map is no choice
  weeks("All").click();
  expect(heard()).toBe("All. Sources 3");
  await open("sails");
  expect(heard()).toBe("");
  expect(lines().length === 1 && lines()[0] === line).toBe(true);
});

test("a line about facts that did not come is told in the same place, once for each time it comes", async () => {
  await open("kites", "kite-a", "kite-b");
  const line = lines()[0];
  asked[0]!.answer(json({}, 500));
  await settle();
  expect(heard()).toBe("What each source found could not be loaded.");
  expect(note()).toBe(heard());
  expect(wrap().querySelector("[role=status]")).toBeNull(); // not told twice
  weeks("1 week").click();
  expect(note()).toBe("What each source found could not be loaded.");
  expect(heard()).toStartWith("1 week."); // still there, and no news
  pages = PAGES.map((page) => ({ ...page, title: `${page.title}!` }));
  ctl.refreshEffortFromListing(); // drawn again with other titles
  expect(titles()).toEqual(["Kite A!"]);
  expect(heard()).toStartWith("1 week.");
  await refresh("kite-a", "kite-b");
  asked[1]!.answer(json({ sources: factsOf(["kite-a", "kite-b"]), standIns: 1 }));
  await settle();
  expect(heard()).toBe("Some saved summaries did not answer. Those sources show how their page begins.");
  expect(lines().length === 1 && lines()[0] === line).toBe(true);
});

test("focus goes to the Sources heading when the choice of weeks or the row that had it is gone, and stays there", async () => {
  const at = () => `${document.activeElement?.tagName} ${document.activeElement?.textContent}`;
  await open("kites", "kite-a", "kite-b");
  weeks("All").focus();
  await refresh("kite-a", "kite-c"); // all from the last week: nothing to choose
  expect(at()).toBe("H2 Sources 2");
  await refresh("kite-a", "kite-b", "kite-c");
  expect(at()).toBe("H2 Sources 3");
  expect(document.activeElement!.getAttribute("tabindex")).toBe("-1"); // without it no browser gives a heading the focus
  rows()[2]!.querySelector("a")!.focus();
  await refresh("kite-a", "kite-c");
  expect(at()).toBe("H2 Sources 2");
});

test("a question that never reaches the server is told of as one that fails", async () => {
  await open("kites", "kite-a");
  asked[0]!.fail(new TypeError("Failed to fetch"));
  await settle();
  expect(failed()).toBe(true);
  expect(waits()).toEqual([false]);
});

test("the same map asks again when the theme's sources have changed, and only then", async () => {
  await open("kites", "kite-a", "kite-b");
  ctl.refreshEffortFromListing();
  await settle();
  expect(asked).toHaveLength(1);
  pages = PAGES.filter(({ name }) => name !== "kite-b");
  ctl.refreshEffortFromListing();
  await settle();
  expect(titles()).toEqual(["Kite A"]);
  expect(asked).toHaveLength(2);
});

test("a sentence that comes again unchanged is not written again, so a selection in it stays", async () => {
  await open("kites", "kite-a", "kite-b");
  asked[0]!.answer(json({ sources: factsOf(["kite-a", "kite-b"]), standIns: 1 }));
  await settle();
  const texts = () => [...wrap().querySelectorAll(".wiki-tf-found")].map((p) => p.firstChild);
  const before = texts();
  late[0]!();
  const next = factsOf(["kite-a", "kite-b"]);
  next[1]!.found = "Another word of kite-b.";
  asked[1]!.answer(json({ sources: next, standIns: 0 }));
  await settle();
  expect(words()).toEqual(["Found in kite-a.", "Another word of kite-b."]);
  expect(texts().map((node, i) => node === before[i])).toEqual([true, false]);
});

test("another title and another slide go into the slide's own button, and one that is taken away leaves the focus on its source", async () => {
  await open("kites", "kite-a", "kite-b");
  asked[0]!.answer(found("kite-a", "kite-b"));
  await settle();
  const shot = wrap().querySelector<HTMLElement>(".wiki-tf-shot")!;
  shot.focus();
  pages = PAGES.map((page) => ({ ...page, title: `${page.title}!` }));
  ctl.refreshEffortFromListing();
  expect(shot.isConnected && document.activeElement === shot).toBe(true);
  expect([shot.dataset.title, shot.getAttribute("aria-label")]).toEqual(["Kite A!", "Slides from Kite A!"]);
  await refresh("kite-a", "kite-b");
  asked[1]!.answer(json({ sources: factsOf(["kite-a", "kite-b"]).map(({ slides: _, ...fact }) => fact), standIns: 0 }));
  await settle();
  expect(wrap().querySelector(".wiki-tf-shot")).toBeNull();
  expect(document.activeElement === rows()[0]!.querySelector("a")).toBe(true);
});

const withStandIns = (...names: string[]) => json({ sources: factsOf(names), standIns: 1 });

test("stand-ins that a newer question left standing when it failed are asked for once more", async () => {
  await open("kites", "kite-a");
  asked[0]!.answer(withStandIns("kite-a"));
  await settle();
  await refresh("kite-a", "kite-c");
  asked[1]!.answer(json({}, 500));
  await settle();
  expect(note()).toContain("did not answer");
  late.at(-1)!();
  expect(asked).toHaveLength(3);
  asked[2]!.answer(found("kite-a", "kite-c"));
  await settle();
  expect(note()).toBe("");
  expect(running()).toBe(0);
});

test("one timer for all answers, started when the last question is answered, and one more ask for each run and list", async () => {
  await open("kites", "kite-a", "kite-b");
  await listing("kite-a");
  asked[1]!.answer(json({}, 500));
  await settle();
  expect(running()).toBe(0); // no facts yet, and one question is out
  asked[0]!.answer(withStandIns("kite-a", "kite-b"));
  await settle();
  expect(running()).toBe(1);
  late.at(-1)!();
  expect(asked).toHaveLength(3);
  asked[2]!.answer(withStandIns("kite-a"));
  await settle();
  expect(running()).toBe(0); // the one more is used
  await listing("kite-a", "kite-b");
  asked[3]!.answer(withStandIns("kite-a", "kite-b"));
  await settle();
  expect(running()).toBe(1); // another list
  await listing("kite-a");
  expect(running()).toBe(0); // a newer question is out
  asked[4]!.answer(withStandIns("kite-a"));
  await settle();
  expect(asked).toHaveLength(5);
  expect(running()).toBe(0); // the list that has had its one
  await refresh("kite-a");
  await refresh("kite-a");
  asked[5]!.answer(withStandIns("kite-a"));
  await settle();
  expect(running()).toBe(0); // the last question is out
  asked[6]!.answer(json({}, 500));
  await settle();
  expect(running()).toBe(1);
});

test("what was told of a theme is taken back when the theme leaves the map", async () => {
  await open("kites", "kite-a", "kite-b");
  weeks("2 weeks").click();
  expect(heard()).toStartWith("2 weeks.");
  await kitesLeave();
  expect(heard()).toBe("");
  await open("kites", "kite-a", "kite-b");
  asked.at(-1)!.answer(withStandIns("kite-a", "kite-b"));
  await settle();
  expect(heard()).toContain("did not answer");
  await kitesLeave();
  expect(heard()).toBe("");
});

test("focus goes to the page's title when a redraw takes the whole section away, and back to its heading when it returns", async () => {
  const at = () => `${document.activeElement?.tagName} ${document.activeElement?.textContent}`;
  await open("kites", "kite-a", "kite-b");
  rows()[0]!.querySelector("a")!.focus();
  await kitesLeave();
  expect(at()).toBe("H1 kites");
  await refresh("kite-a");
  expect(at()).toBe("H2 Sources 1");
});

test("a redraw gives the Sources heading the focus without a scroll, and takes it from nothing outside the section", async () => {
  const given: [string, unknown][] = [];
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
    given.push([this.tagName, options]);
    focus.call(this, options);
  };
  try {
    await open("kites", "kite-a", "kite-b");
    await refresh("kite-a", "kite-c"); // nothing has the focus
    expect(document.activeElement === document.body).toBe(true);
    const elsewhere = document.body.appendChild(document.createElement("button"));
    elsewhere.focus();
    given.length = 0;
    await refresh("kite-a", "kite-b");
    expect(document.activeElement === elsewhere).toBe(true);
    expect(given).toEqual([]);
    rows()[1]!.querySelector("a")!.focus();
    given.length = 0;
    await refresh("kite-a");
    expect(given).toEqual([["H2", { preventScroll: true }]]);
  } finally {
    HTMLElement.prototype.focus = focus;
  }
});

const turn = (n: number, over: object = {}) => ({ id: `t${n}`, day: day(20 - n), head: `Head ${n}`, text: `Text ${n}.`, sources: ["sources/kite-a.md"], addedAt: NOW, ...over });
const turns = (count: number) => Array.from({ length: count }, (_, i) => turn(i + 1));
/** The kites' story, which the next map brings. */
const tell = (list: object[]) => {
  stories = { kites: { turns: list, at: NOW, model: "m" } };
};
/** A story is saved while the page is open: the listing tells of its time, on the same run. */
async function storySaved(list: object[]) {
  tell(list);
  storiesAt = (storiesAt ?? 0) + 1;
  state.setWorkMapRunAt(run, null, null, false, storiesAt);
  ctl.refreshEffortFromListing();
  await settle();
}
const heads = (which = "") => [...wrap().querySelectorAll<HTMLElement>(`.wiki-tt-turn${which} h3`)].map((h) => h.textContent);
const fold = () => wrap().querySelector<HTMLElement>(".wiki-tt-fold")!;
const shot = (n: number) => wrap().querySelector<HTMLElement>(`[data-turn="t${n}"] .wiki-tf-shot`);
const withTurns = (over: Record<string, object>) => json({ sources: factsOf(["kite-a"]), standIns: 0, turns: Object.fromEntries(Object.entries(over).map(([id, s]) => [id, { ...slides, relPath: "sources/kite-a.md", ...s }])) });

test("a story saved while the page is open shows, its turns are new, and its slides are asked for", async () => {
  await open("kites", "kite-a");
  asked[0]!.answer(found("kite-a"));
  await settle();
  expect(wrap().querySelector(".wiki-tt")).toBeNull();
  await storySaved(turns(2));
  expect(heads()).toEqual(["Head 1", "Head 2"]); // the first story this browser sees: none is new
  expect(asked.map((a) => a.url.includes("again=1"))).toEqual([false, true]);
  asked[1]!.answer(withTurns({ t1: {} }));
  await settle();
  expect([shot(1)?.dataset.second, shot(2)]).toEqual(["60", null]);
  const slide = shot(1)!;
  slide.focus();
  await storySaved(turns(3));
  expect(heads()).toEqual(["Head 1", "Head 2", "Head 3 New"]);
  expect([shot(1) === slide, document.activeElement === slide]).toEqual([true, true]);
});

test("a theme with a story and no listed source asks for its slides, and one without either asks for nothing", async () => {
  await newMap();
  await open("kites");
  expect(asked).toHaveLength(0);
  await storySaved(turns(1));
  expect(titles()).toEqual([]);
  expect(asked).toHaveLength(1);
  asked[0]!.answer(withTurns({ t1: {} }));
  await settle();
  expect(shot(1)?.dataset.second).toBe("60");
});

test("the slide of a turn with two sources is named after the one it is from", async () => {
  tell([turn(1, { sources: ["sources/kite-a.md", "sources/kite-b.md"] })]);
  await open("kites", "kite-a", "kite-b");
  asked[0]!.answer(withTurns({ t1: { relPath: "sources/kite-b.md" } }));
  await settle();
  expect([shot(1)?.dataset.title, shot(1)?.getAttribute("aria-label")]).toEqual(["Kite B", "Slides from Kite B"]);
});

test("a fold the reader opened is open after a redraw, and the turns that stood open are not folded away", async () => {
  tell(turns(8));
  await open("kites", "kite-a");
  expect(heads("[hidden]")).toEqual(["Head 1", "Head 2"]);
  expect([fold().textContent, fold().getAttribute("aria-expanded")]).toEqual(["2 earlier turns", "false"]);
  await storySaved(turns(9));
  expect(heads("[hidden]")).toEqual(["Head 1", "Head 2"]);
  fold().click();
  fold().focus();
  expect([heads("[hidden]"), fold().getAttribute("aria-expanded")]).toEqual([[], "true"]);
  await storySaved(turns(10));
  expect([heads("[hidden]"), fold().getAttribute("aria-expanded"), document.activeElement === fold()]).toEqual([[], "true", true]);
  fold().click();
  expect(heads("[hidden]")).toEqual(["Head 1", "Head 2"]);
  // Another opening starts folded, with the last six.
  await open("sails");
  await open("kites");
  expect(heads("[hidden]")).toHaveLength(4);
});

test("a slide of a turn that is taken away leaves the focus on a source of the turn, and focus in a turn that is gone goes to the heading", async () => {
  tell(turns(2));
  await open("kites", "kite-a");
  asked[0]!.answer(withTurns({ t2: {} }));
  await settle();
  shot(2)!.focus();
  await refresh("kite-a", "kite-b");
  asked[1]!.answer(withTurns({}));
  await settle();
  expect(shot(2)).toBeNull();
  expect(document.activeElement!.closest<HTMLElement>("[data-turn]")?.dataset.turn).toBe("t2");
  await storySaved(turns(1));
  expect(document.activeElement!.textContent).toBe("Where the story turned");
});

test("the reason for no turns opens and closes", async () => {
  stories = { kites: { turns: [], none: "All agree.", at: NOW, model: "m" } };
  await open("kites", "kite-a");
  const why = () => wrap().querySelector<HTMLElement>("#wiki-tt-why")!;
  expect(why().hidden).toBe(true);
  fold().click();
  expect(why().hidden).toBe(false);
  fold().click();
  expect(why().hidden).toBe(true);
});

/** Every control is 20 px high and 100 px below the one before it, in a pane of 600 px. */
async function laidOut(run: () => Promise<void>) {
  const real = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this === wrap()) return { top: 0, bottom: 600, height: 600 } as DOMRect;
    const top = [...wrap().querySelectorAll("[data-focus-key]")].indexOf(this) * 100 - wrap().scrollTop;
    return { top, bottom: top + 20, height: 20 } as DOMRect;
  };
  try {
    await run();
  } finally {
    HTMLElement.prototype.getBoundingClientRect = real;
  }
}
const source = (title: string) => rows().map((row) => row.querySelector<HTMLElement>("a")!).find((a) => a.textContent === title)!;
const topOf = (title: string) => source(title).getBoundingClientRect().top;
/** Scrolls until this source stands 50 px down, the first control in sight. */
const scrollTo = (title: string) => (wrap().scrollTop += topOf(title) - 50);

test("a repaint keeps the control with the focus in place, and not the first one in sight", () =>
  laidOut(async () => {
    await open("kites", "kite-a", "kite-b");
    scrollTo("Kite A");
    source("Kite B").focus();
    tell(turns(3)); // above both
    await refresh("kite-a", "kite-d", "kite-b"); // and one between them
    expect(titles()).toEqual(["Kite A", "Kite D", "Kite B"]);
    expect([topOf("Kite B"), topOf("Kite A")]).toEqual([150, -50]);
  }));

test("a control that has the focus above the pane's edge is not held: the first one in sight is", () =>
  laidOut(async () => {
    await open("kites", "kite-a", "kite-b");
    source("Kite A").focus();
    scrollTo("Kite B");
    expect(topOf("Kite A")).toBe(-50);
    await refresh("kite-a", "kite-d", "kite-b"); // one between them
    expect(document.activeElement === source("Kite A")).toBe(true);
    expect(topOf("Kite B")).toBe(50);
  }));

test("when the control with the focus is gone, a repaint keeps the first one that was in sight and still stands", () =>
  laidOut(async () => {
    await open("kites", "kite-c", "kite-d", "kite-b");
    scrollTo("Kite C");
    source("Kite B").focus();
    tell(turns(3));
    await refresh("kite-c", "kite-a", "kite-d"); // and one after the first in sight
    expect(topOf("Kite C")).toBe(50);
    source("Kite D").focus();
    tell(turns(5));
    await refresh("kite-a"); // the first in sight goes too
    expect(topOf("Kite A")).toBe(150);
  }));

test("a source that the next map also lists under «Read first» keeps its place, with the focus and without", () =>
  laidOut(async () => {
    for (const focused of [true, false]) {
      await open("kites", "kite-c", "kite-d", "kite-b");
      scrollTo("Kite D");
      if (focused) source("Kite D").focus();
      await newMap("kite-c", "kite-d", "kite-b");
      (map as ReturnType<typeof mapWith>).efforts[0]!.readFirst = ["sources/kite-d.md"];
      ctl.refreshEffortFromListing();
      await settle();
      expect(wrap().querySelectorAll(".wiki-ef-readfirst a")).toHaveLength(1);
      expect(topOf("Kite D")).toBe(50);
      expect(document.activeElement === source("Kite D")).toBe(focused);
    }
  }));

test("a page that stands at its top is not scrolled by a story that arrives, also when the control with the focus goes", () =>
  laidOut(async () => {
    await open("kites", "kite-a", "kite-b");
    await storySaved(turns(2));
    expect(wrap().scrollTop).toBe(0);
    source("Kite B").focus();
    tell(turns(4));
    await refresh("kite-a");
    expect(wrap().scrollTop).toBe(0);
    // Also when nothing with a key stands above what arrives.
    const { keepingPlace } = await import("../components/wiki-theme-live.ts");
    wrap().innerHTML = '<a href="#" data-focus-key="old">Old</a>';
    const putBack = keepingPlace(wrap());
    wrap().innerHTML = '<a href="#" data-focus-key="new">New</a><a href="#" data-focus-key="old">Old</a>';
    putBack();
    expect(wrap().scrollTop).toBe(0);
  }));

/** The next map GETs are held, and `n` turns are saved: the page asks for them. */
async function saving(...counts: number[]) {
  heldMaps = [];
  for (const n of counts) await storySaved(turns(n));
  expect(heldMaps).toHaveLength(counts.length);
}
const land = async (nth: number) => (heldMaps![nth]!(), await settle());

test("a map that was asked for before the times moved is not drawn over a newer one, nor before it", async () => {
  tell(turns(1));
  await open("kites", "kite-a");
  await saving(2, 3);
  await land(1);
  expect(heads()).toHaveLength(3);
  await land(0);
  expect(heads()).toHaveLength(3);
  await saving(4, 5);
  await land(0);
  expect(heads()).toHaveLength(3);
  await land(1);
  expect(heads()).toHaveLength(5);
});

test("the map of an opening ends its loading state when the times have moved, and is not drawn once a newer one has", async () => {
  const loading = () => wrap().querySelector("[data-effort-status=loading]") !== null;
  for (const newestFirst of [false, true]) {
    wiki += "x";
    heldMaps = [];
    tell(turns(2));
    await open("kites", "kite-a");
    expect(loading()).toBe(true);
    await storySaved(turns(3));
    expect(loading()).toBe(true);
    await land(newestFirst ? 1 : 0);
    expect(heads()).toHaveLength(newestFirst ? 3 : 2);
    await land(newestFirst ? 0 : 1);
    expect(heads()).toHaveLength(3);
  }
});

test("while an opening loads, only its own map and the newest one are drawn, and none between them", async () => {
  heldMaps = [];
  tell(turns(1));
  await open("kites", "kite-a");
  await storySaved(turns(2));
  await storySaved(turns(3));
  await land(1);
  expect(wrap().querySelector("[data-effort-status=loading]") !== null).toBe(true);
  await land(0);
  expect(heads()).toHaveLength(1);
  await land(2);
  expect(heads()).toHaveLength(3);
});
