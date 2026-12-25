/**
 * The box on a wiki's first page over a happy-dom page: what it sends, what it
 * keeps when the page is drawn again, and how it asks the bot.
 *
 * Own process: it installs happy-dom's globals, so it is alone in its `bun test` link.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { START_QUESTION_MAX } from "../../../bots/start-page.ts";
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
let sent: unknown[] = [];
const made: Reply = { status: 202, body: { threadId: "t-1" } };
/** The answer to a question sent to the bot; it fails as a request does when it throws. */
let taken: (signal: AbortSignal) => Reply | Promise<Reply> = () => made;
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
    expect([init.method, new Headers(init.headers).get("content-type")]).toEqual(["POST", "application/json"]);
    const body = JSON.parse(String(init.body));
    const search = url === "/api/wiki/start-search";
    if (!search) expect(url).toBe("/chat/questions");
    (search ? asked : sent).push(body);
    const answer = await (search ? reply(body.q) : taken(init.signal!));
    return { status: answer.status, ok: answer.status < 300, json: async () => (answer.body === "" ? JSON.parse("") : answer.body) };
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
  sent = [];
  reply = () => ready("Late fee");
  taken = () => made;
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

test.each(["010190 12345", "call 12.34.56", "1 2 3 4 5 6", "123-456", "123\u2013456", "1\u00a02\u202f3456", "١٢٣٤٥٦", "01/01/90/12345"])("«%s» never leaves the browser", async (text) => {
  type("late fee");
  await sleep(PAUSE);
  type(text);
  submit();
  await sleep(PAUSE);
  expect([asked.length, sent, titles()]).toEqual([1, [], []]);
  expect(notice()).toContain("Not sent: this could be");
});

test.each<[text: string, held: boolean]>([
  // Six digits, with only spaces, dots or dashes between.
  ["01.12.2026", true],
  ["120 000 kr", true],
  ["010190/12345", true],
  // Eleven digits with no letter between, whatever else is there.
  ["01/01/90/12345", true],
  ["01,01,90,12345", true],
  ["0101_90_123_45", true],
  ["01019|0123|45", true],
  ["01019·0123·45", true],
  ["01019(012)345", true],
  ["born 01/01/90, no. 12345?", false],
  ["01/01/90/1234", false],
  ["§§ 2-1, 2-5, 2-8", false],
  ["fra 2023 til 2024", false],
  ["2023/2024", false],
  ["1. desember 2026", false],
  ["12 345 books", false],
  ["§ 12-3 and 45", false],
])("the number rules on «%s»: held back %p", (text, held) => {
  expect(model.hasLongNumber(text)).toBe(held);
});

/** The box again, in one language, with or without a bot. */
function redraw(lang: "no" | "en", bot: string | null): void {
  mod.__forgetStartBoxForTest();
  g.__WIKI_START__ = { ...BOX, bot };
  lens.adoptRailListing(undefined, lang, null);
  draw();
}

test.each<["no" | "en", string | null, string]>([
  ["no", "ola", "Fant ingen side som passer. Skriv flere ord, eller spør boten."],
  ["no", null, "Fant ingen side som passer. Skriv flere ord."],
  ["en", "ola", "No page fits. Write more words, or ask the bot."],
  ["en", null, "No page fits. Write more words."],
])("no pages (%s, bot %p): the text claims nothing about which words the pages have", async (lang, bot, text) => {
  redraw(lang, bot);
  reply = () => ready();
  type("the");
  await sleep(PAUSE);
  expect([$(".wiki-ask-none").textContent, $("[data-found]").textContent]).toEqual([text, text]);
});

test.each<["no" | "en", string]>([
  ["no", "Du er logget ut. Last siden på nytt for å logge inn."],
  ["en", "You are logged out. Load the page again to log in."],
])("logged out (%s): the search says so, and keeps the text", async (lang, text) => {
  redraw(lang, "ola");
  reply = () => ({ status: 401, body: {} });
  type("late fee");
  await sleep(PAUSE);
  expect([notice(), titles(), input().value]).toEqual([text, [], "late fee"]);
});

test.each<["no" | "en", string]>([
  ["no", "Ikke sendt: tallet kan være et fødselsnummer. Ta det bort, eller skriv dato slik: 1. desember."],
  ["en", "Not sent: this could be an identity number. Take it out, or write the date as 1 December."],
])("a long number (%s): the notice says why, and a way out", (lang, text) => {
  redraw(lang, "ola");
  type("frist 01.12.2026");
  expect(notice()).toBe(text);
});

test.each<["no" | "en", string]>([
  ["no", "Teksten er på 301 tegn, og grensen er 300. Derfor blir den ikke sendt. Gjør den kortere."],
  ["en", "The text is 301 characters long, and the limit is 300. So it is not sent. Make it shorter."],
])("a text over the limit (%s) is kept whole and not sent, and the notice goes when it fits", async (lang, text) => {
  redraw(lang, "ola");
  // Counted as the server counts: an emoji is one character.
  const fits = "😀" + "a".repeat(START_QUESTION_MAX - 1);
  type(fits + "?");
  submit();
  await sleep(PAUSE);
  expect([asked, sent, input().value, notice()]).toEqual([[], [], fits + "?", text]);
  type(`  ${fits}  `);
  expect(notice()).toBe("");
  await sleep(PAUSE);
  expect(asked.map((a) => a.q)).toEqual([fits]);
  submit();
  expect(sent).toEqual([{ bot: "ola", text: fits }]);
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

const closed = () => [input().disabled, $<HTMLButtonElement>("form button").disabled];
/** Types a question, asks the bot, and lets the answer come. */
const ask = async (answer: typeof taken, question = "How long is a loan?") => {
  taken = answer;
  type(question);
  input().focus();
  submit();
  await sleep(10);
};

test.each([
  [{ threadId: "t/1" }, "/chat?bot=ola&thread=t%2F1"],
  [{ threadId: "t-1", userId: "kari nes" }, "/chat?bot=ola&thread=t-1&user=kari+nes"],
])("«Ask the bot» sends the question once, closed while it waits, and opens its conversation: %p", async (body, url) => {
  let answer!: (r: Reply) => void;
  await ask(() => new Promise((r) => (answer = r)), "  how long is a loan?  ");
  expect([closed(), notice(), went]).toEqual([[true, true], "Sending the question to the bot.", []]);
  expect($(".wiki-ask-notice").getAttribute("role")).toBe("status");
  submit();
  $("[data-example]").click();
  escape();
  lens.adoptRailListing(undefined, "no", null);
  draw(); // in another language: not a second, open box
  await sleep(PAUSE);
  expect([closed(), notice(), input().value.trim()]).toEqual([[true, true], "Sending the question to the bot.", "how long is a loan?"]);
  answer({ status: 202, body });
  await sleep(10);
  // Nothing was searched either: the pages would have come over the line.
  expect([sent, asked, went]).toEqual([[{ bot: "ola", text: "how long is a loan?" }], [], [url]]);
  expect(sessionStorage.length + localStorage.length).toBe(0);
});

const fail = (status: number, body: unknown = {}) => () => ({ status, body });
const STOPPED = "Linje 1: fødselsnummer. Teksten ble stoppet, og ingenting er lagret eller sendt.";
const UNSURE_NO = "Det er ikke sikkert at spørsmålet ble sendt. Se i chatten før du sender det på nytt.";
const UNSURE_EN = "The question may not have been sent. Look in the chat before you send it again.";
test.each<[string, typeof taken, no: string, en: string, chat?: boolean]>([
  ["the scanner stopped it", fail(422, { code: "scanner_refused", error: STOPPED }), STOPPED, STOPPED],
  ["the scanner cannot run", fail(503, { code: "scanner_unavailable", error: STOPPED }), STOPPED, STOPPED],
  ["logged out", fail(401), "Du er logget ut. Last siden på nytt for å logge inn.", "You are logged out. Load the page again to log in."],
  ["the bot is not here", fail(404, { code: "no_bot", error: "Bot not found" }), "Spørsmålet ble ikke sendt: boten er ikke her.", "The question was not sent: the bot is not here."],
  ["the bot has no user", fail(409, { code: "no_user" }), "Spørsmålet ble ikke sendt: boten har ingen bruker her.", "The question was not sent: the bot has no user here."],
  ["the server could not store it", fail(503, { code: "not_sent", error: "The question was not sent." }), "Spørsmålet ble ikke sendt. Prøv igjen.", "The question was not sent. Try again."],
  ["the server fails", fail(500), "Spørsmålet ble ikke sendt. Prøv igjen.", "The question was not sent. Try again."],
  ["a no that cannot be read", fail(403, ""), "Spørsmålet ble ikke sendt. Prøv igjen.", "The question was not sent. Try again."],
  ["the network fails", () => { throw new TypeError("fetch failed"); }, UNSURE_NO, UNSURE_EN, true],
  ["a proxy got no answer", fail(504, ""), UNSURE_NO, UNSURE_EN, true],
  ["a yes that cannot be read", fail(202, ""), UNSURE_NO, UNSURE_EN, true],
])("%s: the box says so, open again with the question and the focus", async (_, answer, no, en, chat = false) => {
  for (const [lang, text] of [["no", no], ["en", en]] as const) {
    redraw(lang, "ola");
    await ask(answer);
    const link = $<HTMLAnchorElement>(".wiki-ask-notice a");
    expect(notice()).toBe(chat ? `${text} ${lang === "no" ? "Åpne chatten" : "Open the chat"}` : text);
    expect(link?.getAttribute("href") ?? null).toBe(chat ? "/chat?bot=ola" : null);
    expect($(".wiki-ask-notice").getAttribute("lang")).toBe(text === STOPPED ? "nb" : null);
    expect([closed(), input().value, document.activeElement === input(), went]).toEqual([[false, false], "How long is a loan?", true, []]);
    type("How long is a loan now?");
    expect([notice(), $(".wiki-ask-notice").getAttribute("lang")]).toEqual(["", null]);
    escape(); // or its search would come in the next test
  }
});

test("the person this browser's chat is set to for the bot goes with the question, and with no storage it is sent all the same", async () => {
  localStorage.setItem("muninn-chat-user-ola", "per");
  localStorage.setItem("muninn-chat-user-other", "kari");
  await ask(() => made);
  localStorage.clear();
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => { throw new Error("refused"); } });
  try {
    mod.__forgetStartBoxForTest();
    draw();
    await ask(() => made);
  } finally {
    Object.defineProperty(globalThis, "localStorage", storage);
  }
  expect(sent).toEqual([{ bot: "ola", text: "How long is a loan?", userId: "per" }, { bot: "ola", text: "How long is a loan?" }]);
});

test("no answer in 30 seconds: nobody knows, and the next press sends again", async () => {
  const limit = new AbortController();
  const real = AbortSignal.timeout;
  const limits: number[] = [];
  AbortSignal.timeout = (ms) => (limits.push(ms), limit.signal);
  try {
    await ask((signal) => new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason))));
    expect(closed()).toEqual([true, true]);
    limit.abort();
    await sleep(10);
    expect([limits, notice()]).toEqual([[30_000], `${UNSURE_EN} Open the chat`]);
    await ask(() => made);
    expect([sent.length, went.length]).toEqual([2, 1]);
  } finally {
    AbortSignal.timeout = real;
  }
});

test("Back from the chat, with the page from the browser's memory: an empty, open box that asks again", async () => {
  const shown = (persisted: boolean) => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
  await ask(() => made);
  shown(false);
  expect(closed()).toEqual([true, true]);
  shown(true);
  expect([closed(), notice(), input().value]).toEqual([[false, false], "", ""]);
  // Asked again, it is closed again: one page shown from memory opens it once.
  await ask(() => new Promise(() => {}));
  shown(true);
  expect([closed(), sent.length]).toEqual([[true, true], 2]);
});

test("with no chat for the viewer the box only searches", async () => {
  mod.__forgetStartBoxForTest();
  g.__WIKI_START__ = { ...BOX, bot: null };
  draw();
  expect($("form button").textContent).toBe("Search");
  type("late fee");
  submit();
  await sleep(20);
  expect([sent, asked.length, titles()]).toEqual([[], 1, ["Late fee"]]);
});

test("the words follow the wiki's language, and a change of it keeps what is typed", () => {
  type("late fee");
  lens.adoptRailListing(undefined, "no", null);
  draw();
  expect([$("form button").textContent, input().value]).toEqual(["Spør boten", "late fee"]);
});
