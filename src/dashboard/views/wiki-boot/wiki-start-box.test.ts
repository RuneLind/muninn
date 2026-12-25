/**
 * The box on a wiki's first page over a happy-dom page: what it sends, what it
 * keeps when the page is drawn again, and what it hands to the chat.
 *
 * Own process: it installs happy-dom's globals, so it is alone in its `bun test` link.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { START_QUESTION_KEY } from "../../../bots/start-page.ts";
import type { WikiStartBox } from "../components/wiki-start-box-model.ts";

let mod: typeof import("../components/wiki-start-box.ts");
let model: typeof import("../components/wiki-start-box-model.ts");
let lens: typeof import("../components/wiki-rail-lens.ts");

const g = globalThis as unknown as Record<string, unknown>;
const saved = new Map<string, PropertyDescriptor | undefined>();
const realFetch = globalThis.fetch;
const sleep = Bun.sleep;

const BOX: WikiStartBox = { heading: "What about the library?", note: "No names", examples: ["due date", "late fee"], bot: "ola" };
type Reply = { status: number; body: unknown };
const hit = (title: string) => ({ relPath: `concepts/${title}.md`, title, heading: "Amounts", html: `a <mark>${title}</mark>` });
const ready = (...titles: string[]): Reply => ({ status: 200, body: { state: "ready", pages: titles.map(hit) } });
let asked: { wiki: string; q: string }[] = [];
let reply: (q: string) => Reply | Promise<Reply> = () => ready("Late fee");
let went: string[] = [];
const deps = { wiki: "library", hrefOf: (rel: string) => `/wiki?wiki=library&relPath=${encodeURIComponent(rel)}`, go: (url: string) => void went.push(url) };

/** The first page as `renderStart` draws it. */
function draw(): void {
  const back = mod.holdStartBox(deps);
  document.getElementById("articleWrap")!.innerHTML = '<div class="wiki-start"><div class="wiki-article-head"><h1>Wiki</h1></div><div id="areas"></div></div>';
  back();
}
const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(`#wikiStartBox ${sel}`)!;
const input = () => $<HTMLInputElement>("input");
const type = (text: string) => {
  input().value = text;
  input().dispatchEvent(new Event("input", { bubbles: true }));
};
const submit = () => $("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
const titles = () => [...document.querySelectorAll("#wikiStartBox .wiki-ask-hit b")].map((b) => b.textContent);
const notice = () => $(".wiki-ask-notice").textContent;
const PAUSE = 170;

beforeAll(async () => {
  const win = new GlobalWindow({ url: "http://localhost:3011/wiki?wiki=library" });
  for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(win))) {
    if (["constructor", "undefined", "NaN", "global", "globalThis", "console"].includes(key)) continue;
    const cur = Object.getOwnPropertyDescriptor(globalThis, key);
    if (cur && "value" in desc && cur.value === desc.value) continue;
    saved.set(key, cur);
    Object.defineProperty(globalThis, key, { ...("value" in desc && desc.value === win ? { ...desc, value: globalThis } : desc), configurable: true });
  }
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    expect([url, init.method]).toEqual(["/api/wiki/start-search", "POST"]);
    const sent = JSON.parse(String(init.body));
    asked.push(sent);
    const { status, body } = await reply(sent.q);
    return { status, ok: status === 200, json: async () => body };
  }) as unknown as typeof fetch;
  mod = await import("../components/wiki-start-box.ts");
  model = await import("../components/wiki-start-box-model.ts");
  lens = await import("../components/wiki-rail-lens.ts");
});
afterAll(() => {
  globalThis.fetch = realFetch;
  for (const [key, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete g[key];
  }
});
beforeEach(() => {
  mod.__forgetStartBoxForTest();
  lens.resetRailLensForTest();
  asked = [];
  went = [];
  reply = () => ready("Late fee");
  sessionStorage.clear();
  g.__WIKI_START__ = BOX;
  document.body.innerHTML = '<div id="articleWrap"></div>';
  draw();
});

test("no box on a wiki no bot names", () => {
  mod.__forgetStartBoxForTest();
  g.__WIKI_START__ = null;
  draw();
  expect(document.getElementById("wikiStartBox")).toBeNull();
});

test("a labelled form right under the heading, and the pages are links", async () => {
  expect(document.getElementById("wikiStartBox")!.previousElementSibling!.className).toBe("wiki-article-head");
  expect(document.querySelector('label[for="startBoxInput"]')!.textContent).toBe(BOX.heading);
  expect(input().getAttribute("aria-describedby")).toBe($(".wiki-ask-note").id);
  type("late fee");
  await sleep(PAUSE);
  const link = $<HTMLAnchorElement>(".wiki-ask-hit");
  expect([link.getAttribute("href"), link.dataset.relpath]).toEqual(["/wiki?wiki=library&relPath=concepts%2FLate%20fee.md", "concepts/Late fee.md"]);
  expect($("[data-found]").textContent).toBe("1 page found: Late fee");
  expect($(".wiki-ask-examples").hidden).toBe(true);
});

test("one request after the last key, not one for each", async () => {
  for (const text of ["la", "late", "late fee"]) {
    type(text);
    await sleep(20);
  }
  await sleep(PAUSE);
  expect(asked).toEqual([{ wiki: "library", q: "late fee" }]);
});

test("an answer that comes after a newer question is dropped", async () => {
  let late!: (r: Reply) => void;
  reply = (q) => (q === "old" ? new Promise((r) => (late = r)) : ready("New"));
  type("old");
  await sleep(PAUSE);
  type("new");
  await sleep(PAUSE);
  late(ready("Old"));
  await sleep(10);
  expect([asked.length, titles()]).toEqual([2, ["New"]]);
});

test("while the search is being built the box says so, and asks again", async () => {
  let built = false;
  reply = () => (built ? ready("Late fee") : { status: 200, body: { state: "building" } });
  type("late fee");
  await sleep(PAUSE);
  expect(notice()).toContain("getting ready");
  built = true;
  await sleep(550);
  expect([titles(), notice()]).toEqual([["Late fee"], ""]);
});

test.each(["010190 12345", "call 12.34.56", "1 2 3 4 5 6", "123-456", "123\u2013456", "1\u00a02\u202f3456", "١٢٣٤٥٦"])("«%s» never leaves the browser", async (text) => {
  type("late fee");
  await sleep(PAUSE);
  type(text);
  await sleep(PAUSE);
  submit();
  await sleep(PAUSE);
  expect([asked.length, went, sessionStorage.length, titles()]).toEqual([1, [], 0, []]);
  expect(notice()).toContain("six digits");
});

test("five digits, or two years, are asked", () => {
  for (const text of ["12 345 books", "from 2023 to 2024", "§ 12-3 and 45"]) expect(model.hasLongNumber(text)).toBe(false);
});

test("a refused text and a search that fails each get their own line, and no old pages", async () => {
  type("late fee");
  await sleep(PAUSE);
  reply = () => ({ status: 422, body: { code: "scanner_refused" } });
  type("something else");
  await sleep(PAUSE);
  expect([titles(), notice()]).toEqual([[], expect.stringContaining("identity number")]);
  reply = () => ({ status: 503, body: {} });
  type("something more");
  await sleep(PAUSE);
  expect(notice()).toContain("does not work");
});

test("drawn again: the text, the pages, the caret and the focus stay, and nothing is asked again", async () => {
  type("late fee");
  await sleep(PAUSE);
  input().focus();
  input().setSelectionRange(2, 4);
  draw();
  expect([input().value, titles(), document.activeElement === input()]).toEqual(["late fee", ["Late fee"], true]);
  expect([input().selectionStart, input().selectionEnd, asked.length]).toEqual([2, 4, 1]);
  // Focus somewhere else is not pulled into the box.
  input().blur();
  draw();
  expect(document.activeElement === input()).toBe(false);
});

test("Escape clears the results, keeps the text, and drops an answer on its way", async () => {
  let answer!: (r: Reply) => void;
  type("late fee");
  await sleep(PAUSE);
  reply = () => new Promise((r) => (answer = r));
  type("late fees");
  await sleep(PAUSE);
  let reached = false;
  document.addEventListener("keydown", () => (reached = true), { once: true });
  input().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  answer(ready("Late fee"));
  await sleep(10);
  expect([titles(), input().value, $(".wiki-ask-examples").hidden, reached]).toEqual([[], "late fees", false, false]);
});

const escape = () => input().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

test("Escape before anything shows: the question is not sent", async () => {
  type("late fee");
  await sleep(20);
  escape();
  await sleep(PAUSE);
  expect([asked, titles(), input().value]).toEqual([[], [], "late fee"]);
});

test("Escape while the first answer is on its way: the pages do not show, and the next key asks again", async () => {
  let answer!: (r: Reply) => void;
  reply = () => new Promise((r) => (answer = r));
  type("late fee");
  await sleep(PAUSE);
  escape();
  answer(ready("Late fee"));
  await sleep(10);
  expect([asked.length, titles(), notice()]).toEqual([1, [], ""]);
  reply = () => ready("Late fee");
  type("late fees");
  await sleep(PAUSE);
  expect(titles()).toEqual(["Late fee"]);
});

test("an example fills the box and searches", async () => {
  $("[data-example]").click();
  await sleep(20);
  expect([input().value, asked]).toEqual(["due date", [{ wiki: "library", q: "due date" }]]);
});

test("«Ask the bot» leaves the question for the chat and never in the address", () => {
  type("  how long is a loan?  ");
  submit();
  expect(went).toEqual(["/chat"]);
  const left = JSON.parse(sessionStorage.getItem(START_QUESTION_KEY)!);
  expect([left.bot, left.q, Math.abs(Date.now() - left.at) < 2000]).toEqual(["ola", "how long is a loan?", true]);
});

test("with no chat for the viewer the box only searches", async () => {
  mod.__forgetStartBoxForTest();
  g.__WIKI_START__ = { ...BOX, bot: null };
  draw();
  expect($("form button").textContent).toBe("Search");
  type("late fee");
  submit();
  await sleep(20);
  expect([went, sessionStorage.length, asked.length, titles()]).toEqual([[], 0, 1, ["Late fee"]]);
});

test("the words follow the wiki's language, and a change of it keeps what is typed", () => {
  type("late fee");
  lens.adoptRailListing(undefined, "no", null);
  draw();
  expect([$("form button").textContent, input().value]).toEqual(["Spør boten", "late fee"]);
});
