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
let view: typeof import("../components/wiki-pane-view.ts");

const g = globalThis as unknown as Record<string, unknown>;
const saved = new Map<string, PropertyDescriptor | undefined>();
const realFetch = globalThis.fetch;
/** The box's own clock: only {@link sleep} moves it, so a pause takes no time here. */
let now = 0;
const timers = new Map<number, { at: number; run: () => void }>();
/** Moves the clock, and lets each thing that falls due finish before the next. */
const sleep = async (ms: number) => {
  for (const end = now + ms; ; ) {
    await Bun.sleep(1);
    const [id, next] = [...timers].sort((a, b) => a[1].at - b[1].at)[0] ?? [];
    if (!next || next.at > end) return void (now = end);
    timers.delete(id!);
    now = next.at;
    next.run();
  }
};
/** Bun's own, taken before happy-dom's: a body is read as in a browser. */
const RealResponse = Response;

const BOX: WikiStartBox = { heading: "What about the library?", note: "No names", examples: ["due date", "late fee"], bot: "ola" };
/** A body that is a text is sent as it is, as HTML. */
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
const deps = { wiki: "library", hrefOf: (rel: string) => `/wiki?wiki=library&relPath=${encodeURIComponent(rel)}`, go: (url: string) => void went.push(url), home: () => draw() };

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
  let id = 0;
  const own = { setTimeout: (run: () => void, ms = 0) => (timers.set(++id, { at: now + ms, run }), id), clearTimeout: (n: number) => void timers.delete(n) };
  for (const [key, value] of Object.entries(own)) {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    expect([init.method, new Headers(init.headers).get("content-type")]).toEqual(["POST", "application/json"]);
    const body = JSON.parse(String(init.body));
    const search = url === "/api/wiki/start-search";
    if (!search) expect(url).toBe("/chat/questions");
    (search ? asked : sent).push(body);
    const answer = await (search ? reply(body.q) : taken(init.signal!));
    const html = typeof answer.body === "string";
    return new RealResponse(html ? (answer.body as string) : JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": html ? "text/html" : "application/json" } });
  }) as unknown as typeof fetch;
  mod = await import("../components/wiki-start-box.ts");
  model = await import("../components/wiki-start-box-model.ts");
  lens = await import("../components/wiki-rail-lens.ts");
  view = await import("../components/wiki-pane-view.ts");
});
afterAll(() => {
  globalThis.fetch = realFetch;
  for (const [key, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete g[key];
  }
});
beforeEach(() => {
  timers.clear();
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

test("a box that has left the page asks no more, and asks again when it is back", async () => {
  reply = () => ({ status: 200, body: { state: "building" } });
  type("late fee");
  await sleep(PAUSE);
  document.getElementById("articleWrap")!.innerHTML = "another page";
  await sleep(5000);
  expect(asked.length).toBe(1);
  // Back again, while the search still is not ready and then when it is.
  draw();
  expect(notice()).toContain("getting ready");
  await sleep(1100);
  expect(asked.length).toBe(4);
  document.getElementById("articleWrap")!.innerHTML = "another page";
  await sleep(5000);
  reply = () => ready("Late fee");
  draw();
  await sleep(10);
  draw();
  await sleep(5000);
  expect([asked.length, titles(), notice()]).toEqual([5, ["Late fee"], ""]);
  // The box in the wiki's language takes over: the old one asks no more.
  reply = () => ({ status: 200, body: { state: "building" } });
  type("late fees");
  await sleep(PAUSE);
  lens.adoptRailListing(undefined, "no", null);
  draw();
  const before = asked.length;
  await sleep(5 * 500 + PAUSE);
  expect(asked.length - before).toBe(6);
});

test("a search that never gets ready: after half a minute the box says that it does not work, and a new text starts over", async () => {
  reply = () => ({ status: 200, body: { state: "building" } });
  type("late fee");
  await sleep(PAUSE + 29_000);
  expect(notice()).toContain("getting ready");
  await sleep(2000);
  expect(notice()).toBe("The search does not work right now. Try again in a while.");
  const before = asked.length;
  await sleep(60_000);
  expect(asked.length).toBe(before);
  type("late fees");
  await sleep(PAUSE);
  expect(notice()).toContain("getting ready");
});

test.each(["010190 12345", "call 12.34.56", "1 2 3 4 5 6", "123-456", "123\u2013456", "1\u00a02\u202f3456", "١٢٣٤٥٦", "31/12/39/50057"])("«%s» never leaves the browser", async (text) => {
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
  // An identity number, whatever signs stand in it.
  ["31/12/39/50057", true],
  ["31,12,39,50057", true],
  ["3112_39_500_57", true],
  ["31123|9500|57", true],
  ["31123·9500·57", true],
  ["31123(950)057", true],
  ["born 31/12/39, no. 50057?", false],
  ["31/12/39/5005", false],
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
  ["no", "ola", "Fant ingen side som passer. Prøv andre ord, eller spør boten."],
  ["no", null, "Fant ingen side som passer. Prøv andre ord."],
  ["en", "ola", "No page fits. Try other words, or ask the bot."],
  ["en", null, "No page fits. Try other words."],
])("no pages (%s, bot %p): the text claims nothing about the pages' words or how many were typed", async (lang, bot, text) => {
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
  reply = () => ready("Late fee");
  type("late fee");
  await sleep(PAUSE);
  reply = () => ({ status: 503, body: {} });
  type("something more");
  await sleep(PAUSE);
  expect([titles(), notice()]).toEqual([[], expect.stringContaining("does not work")]);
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

/** False when the box took the key. */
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
  await sleep(2);
};

test("«Ask the bot» sends the question once, closed while it waits, and opens its conversation", async () => {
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
  answer({ status: 202, body: { threadId: "t/1" } });
  await sleep(10);
  // Nothing was searched either: the pages would have come over the line.
  expect([sent, asked, went]).toEqual([[{ bot: "ola", text: "how long is a loan?" }], [], ["/chat?bot=ola&thread=t%2F1"]]);
  expect(sessionStorage.length + localStorage.length).toBe(0);
});

test("a search that answers while the question is sent does not take the line's place", async () => {
  let pages!: (r: Reply) => void;
  let answer!: (r: Reply) => void;
  reply = () => new Promise((r) => (pages = r));
  type("How long is a loan?");
  await sleep(PAUSE);
  taken = () => new Promise((r) => (answer = r));
  submit();
  pages(ready("Late fee"));
  await sleep(10);
  expect([asked.length, notice(), titles()]).toEqual([1, "Sending the question to the bot.", []]);
  answer(made);
  await sleep(10);
  expect([notice(), titles()]).toEqual(["The question is sent. Open the chat", []]);
});

test.each(["", "   "])("nothing is typed («%s»): the button puts the reader in the field and sends nothing", async (text) => {
  type(text);
  $<HTMLButtonElement>("form button").focus();
  submit();
  await sleep(PAUSE);
  expect([sent, asked, notice(), closed()]).toEqual([[], [], "", [false, false]]);
  expect(document.activeElement === input()).toBe(true);
});

test("a text that is both too long and has a long number: the number is what the box tells of", async () => {
  type(`${"a ".repeat(START_QUESTION_MAX)}01.12.2026`);
  submit();
  await sleep(PAUSE);
  expect([notice(), sent, asked]).toEqual([expect.stringContaining("identity number"), [], []]);
});

test("Escape takes the notice about a number, and Enter brings it back", async () => {
  type("due 01.12.2026");
  const line = notice();
  expect(line).toContain("identity number");
  expect([escape(), notice()]).toEqual([false, ""]);
  submit();
  await sleep(PAUSE);
  expect([notice(), sent, asked]).toEqual([line, [], []]);
});

test("Escape with nothing to take goes on to the page; from a page that was found it comes back to the field", async () => {
  let reached = 0;
  const onKey = () => void reached++;
  document.addEventListener("keydown", onKey);
  try {
    expect([escape(), reached]).toEqual([true, 1]);
    type("late fee");
    await sleep(PAUSE);
    const link = $<HTMLAnchorElement>(".wiki-ask-hit");
    link.focus();
    expect(link.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))).toBe(false);
    expect([reached, titles(), document.activeElement === input()]).toEqual([1, [], true]);
  } finally {
    document.removeEventListener("keydown", onKey);
  }
});

const fail = (status: number, body: unknown = {}) => () => ({ status, body });
/** As a browser does when the control that has the focus closes; happy-dom keeps it there. */
const focusNowhere = () => {
  const other = document.body.appendChild(document.createElement("button"));
  other.focus();
  other.remove();
  expect(document.activeElement === document.body).toBe(true);
};
test.each<[where: string, focus: () => HTMLElement, back: boolean]>([
  ["in the field", input, true],
  ["on the button", () => $("form button"), true],
  ["on another thing on the page", () => document.getElementById("areas")!.appendChild(document.createElement("button")), false],
])("the focus was %s when a question fails", async (_, find, back) => {
  let answer!: (r: Reply) => void;
  taken = () => new Promise((r) => (answer = r));
  type("How long is a loan?");
  const at = find();
  at.focus();
  submit();
  if (at.matches(":disabled")) focusNowhere();
  expect(document.activeElement === at).toBe(!back);
  answer({ status: 503, body: { code: "not_sent" } });
  await sleep(10);
  expect([document.activeElement === input(), document.activeElement === at && at !== input()]).toEqual([back, !back]);
});

const PAGE = "<!doctype html><title>Proxy</title>";
const STOPPED = "Linje 1: fødselsnummer. Teksten ble stoppet, og ingenting er lagret eller sendt.";
type Line = readonly [no: string, en: string, link?: string];
const SENT: Line = ["Spørsmålet er sendt.", "The question is sent.", "/chat?bot=ola&thread=t-1"];
const UNSURE: Line = ["Det er ikke sikkert at spørsmålet ble sendt. Se i chatten før du sender det på nytt.", "The question may not have been sent. Look in the chat before you send it again.", "/chat?bot=ola"];
const NOT_SENT: Line = ["Spørsmålet ble ikke sendt. Prøv igjen.", "The question was not sent. Try again."];
const LOGGED_OUT: Line = ["Du er logget ut. Last siden på nytt for å logge inn.", "You are logged out. Load the page again to log in."];
const SCANNER: Line = [STOPPED, STOPPED];
const QUESTION = "How long is a loan?";

/** Each answer to the question: what the box says, and whether it sends the reader to the chat. */
test.each<[string, typeof taken, Line]>([
  ["202 with a conversation", () => made, SENT],
  ["202 with a conversation and its person", fail(202, { threadId: "t-1", userId: "kari nes" }), [SENT[0], SENT[1], `${SENT[2]}&user=kari+nes`]],
  ["202 with nothing in it", fail(202), UNSURE],
  ["202 with an empty id", fail(202, { threadId: "" }), UNSURE],
  ["202 with a blank id", fail(202, { threadId: " " }), UNSURE],
  ["202 with a number for an id", fail(202, { threadId: 7 }), UNSURE],
  ["202 with null", fail(202, null), UNSURE],
  ["202 that cannot be read", fail(202, ""), UNSURE],
  ["200 with a login page", fail(200, PAGE), UNSURE],
  // A code is a «no» only in an answer that is one.
  ["200 with a code", fail(200, { code: "not_sent" }), UNSURE],
  ["202 with a code", fail(202, { code: "not_sent" }), UNSURE],
  ["200 with a conversation", fail(200, { threadId: "t-1" }), UNSURE],
  ["401", fail(401), LOGGED_OUT],
  ["401 with a login page", fail(401, PAGE), LOGGED_OUT],
  ["422, the scanner stopped it", fail(422, { code: "scanner_refused", error: STOPPED }), SCANNER],
  ["413, the scanner says it is too long", fail(413, { code: "text_too_long", error: STOPPED }), SCANNER],
  ["503, the scanner cannot run", fail(503, { code: "scanner_unavailable", error: STOPPED }), SCANNER],
  ["422, the scanner stopped it and gives no text", fail(422, { code: "scanner_refused" }), NOT_SENT],
  ["503, the scanner cannot run and gives an empty text", fail(503, { code: "scanner_unavailable", error: "" }), NOT_SENT],
  ["404, the bot is not here", fail(404, { code: "no_bot", error: "Bot not found" }), ["Spørsmålet ble ikke sendt: boten er ikke her.", "The question was not sent: the bot is not here."]],
  ["409, the bot has no user", fail(409, { code: "no_user" }), ["Spørsmålet ble ikke sendt: boten har ingen bruker her.", "The question was not sent: the bot has no user here."]],
  ["400, the bot's model cannot run", fail(400, { code: "connector_unavailable", error: "x" }), ["Spørsmålet ble ikke sendt: botens modell kan ikke brukes her. Velg en annen i chatten, eller si fra til en administrator.", "The question was not sent: the bot's model cannot be used here. Choose another one in the chat, or tell an administrator."]],
  ["503, it could not be stored", fail(503, { code: "not_sent", error: "The question was not sent." }), NOT_SENT],
  ["500 without a code", fail(500), UNSURE],
  ["500 as a page", fail(500, "Internal Server Error"), UNSURE],
  ["502 as a page", fail(502, PAGE), UNSURE],
  ["503 as a page", fail(503, PAGE), UNSURE],
  ["503 with a proxy's own number", fail(503, { code: 503, message: "no healthy upstream" }), UNSURE],
  ["504 as a page", fail(504, PAGE), UNSURE],
  ["413 as a page", fail(413, PAGE), UNSURE],
  ["404 as a page", fail(404, PAGE), UNSURE],
  ["the network fails", () => { throw new TypeError("fetch failed"); }, UNSURE],
])("%s: the box says how it went, open again, with the focus", async (_, answer, [no, en, link]) => {
  const isSent = en === SENT[1];
  for (const [lang, text] of [["no", no], ["en", en]] as const) {
    redraw(lang, "ola");
    went = [];
    await ask(answer);
    const a = $<HTMLAnchorElement>(".wiki-ask-notice a");
    expect(notice()).toBe(link ? `${text} ${lang === "no" ? "Åpne chatten" : "Open the chat"}` : text);
    expect(a?.getAttribute("href") ?? undefined).toBe(link);
    expect($(".wiki-ask-notice").getAttribute("lang")).toBe(text === STOPPED ? "nb" : null);
    expect([closed(), input().value, document.activeElement === input()]).toEqual([[false, false], isSent ? "" : QUESTION, true]);
    expect(went).toEqual(isSent ? [link!] : []);
    type("How long is a loan now?");
    expect([notice(), $(".wiki-ask-notice").getAttribute("lang")]).toEqual(["", null]);
    escape(); // or its search would come in the next test
  }
});

test("sent, and the chat does not open: the box works, a second press sends nothing, and a new question is sent", async () => {
  type(QUESTION);
  await sleep(PAUSE);
  expect(titles()).toEqual(["Late fee"]);
  await ask(() => made);
  // The pages were for the question that is gone.
  expect([titles(), $(".wiki-ask-examples").hidden, $("[data-found]").textContent]).toEqual([[], false, ""]);
  submit();
  await sleep(10);
  expect([sent.length, went.length]).toEqual([1, 1]);
  draw();
  // Back, with the page from the browser's memory, changes nothing.
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  expect([notice(), closed(), input().value]).toEqual(["The question is sent. Open the chat", [false, false], ""]);
  await ask(() => made, "And a longer one?");
  expect([sent.length, went.length]).toEqual([2, 2]);
});

test.each<[string, typeof taken, string]>([
  ["sent", () => made, `${SENT[1]} Open the chat`],
  ["not sent", fail(503, { code: "not_sent" }), NOT_SENT[1]],
  ["perhaps sent", fail(504, PAGE), `${UNSURE[1]} Open the chat`],
  ["logged out", fail(401), LOGGED_OUT[1]],
  ["stopped by the scanner", fail(422, { code: "scanner_refused", error: STOPPED }), STOPPED],
])("Escape never takes the line that says how the sending went: %s", async (_, answer, line) => {
  await ask(answer, "due date");
  const [kept, links] = [input().value, $(".wiki-ask-notice").children.length];
  /** Searches with no pause. */
  const example = async () => {
    $("[data-example]").click();
    await sleep(10);
  };
  const state = () => [notice(), $(".wiki-ask-notice").children.length, input().value, titles().length];
  // Nothing of the search shows: the key is the browser's, which can stop the way to the chat with it.
  expect([escape(), escape(), state()]).toEqual([true, true, [line, links, kept, 0]]);
  // Pages found before it was sent, with the line over them.
  await example();
  expect([notice(), titles()]).toEqual(["", ["Late fee"]]);
  submit();
  await sleep(2);
  expect(state()).toEqual([line, links, kept, kept ? 1 : 0]);
  expect([escape(), state()]).toEqual([!kept, [line, links, kept, 0]]);
  expect([escape(), state(), $("[data-found]").textContent]).toEqual([true, [line, links, kept, 0], ""]);
  // Typing ends it, and what the search says is taken as before, also in the same words.
  reply = () => ({ status: 401, body: {} });
  type("");
  expect(notice()).toBe("");
  await example();
  expect(notice()).toBe(LOGGED_OUT[1]);
  expect([escape(), notice(), input().value]).toEqual([false, "", "due date"]);
});

test.each<[string, Reply, string]>([
  ["sent", made, `${SENT[1]} Open the chat`],
  ["not sent", { status: 503, body: { code: "not_sent" } }, NOT_SENT[1]],
  ["perhaps sent", { status: 504, body: PAGE }, `${UNSURE[1]} Open the chat`],
])("the browser is on its way to another page when the answer comes: the box says it and does not go to the chat, %s", async (_, answer, line) => {
  let come!: (r: Reply) => void;
  const slow = () => new Promise<Reply>((r) => (come = r));
  const leave = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  // One that began before the question was sent is not the reader's last word.
  leave();
  await ask(slow);
  expect(leave()).toBe(true); // no «Leave the page?»
  come(answer);
  await sleep(10);
  expect([went, notice(), closed(), note()?.childNodes.length]).toEqual([[], line, [false, false], 0]);
  // The other page never came, and the next question goes to the chat as before.
  await ask(() => made, "And a longer one?");
  expect([went, sent.length]).toEqual([["/chat?bot=ola&thread=t-1"], 2]);
});

test("the box listens for the way out only while it sends", async () => {
  const [add, remove] = [window.addEventListener, window.removeEventListener];
  const on = new Set<unknown>();
  window.addEventListener = ((type: string, fn: never) => (type === "beforeunload" && on.add(fn), add.call(window, type, fn))) as typeof add;
  window.removeEventListener = ((type: string, fn: never) => (type === "beforeunload" && on.delete(fn), remove.call(window, type, fn))) as typeof remove;
  try {
    const seen: number[] = [];
    for (const answer of [() => made, fail(503, { code: "not_sent" }), () => { throw new TypeError("fetch failed"); }]) {
      type(QUESTION);
      seen.push(on.size);
      await ask(() => (seen.push(on.size), answer()));
      seen.push(on.size);
    }
    expect(seen).toEqual([0, 1, 0, 0, 1, 0, 0, 1, 0]);
  } finally {
    window.addEventListener = add;
    window.removeEventListener = remove;
  }
});

const note = () => document.querySelector("#articleWrap + [role=status]");
const noteButton = (text: string) => [...note()!.querySelectorAll("button")].find((b) => b.textContent === text)!;
/** Asks, opens a page meanwhile, and lets the answer come. */
const askAndLeave = async (answer: Reply) => {
  let come!: (r: Reply) => void;
  await ask(() => new Promise((r) => (come = r)));
  document.getElementById("articleWrap")!.innerHTML = '<a href="#" id="inPage">A page</a>';
  document.getElementById("inPage")!.focus();
  come(answer);
  await sleep(10);
};

test.each<[string, Reply, Line, nb: boolean]>([
  ["sent", made, SENT, false],
  ["not sent", { status: 503, body: { code: "not_sent" } }, NOT_SENT, false],
  ["perhaps sent", { status: 504, body: PAGE }, UNSURE, false],
  ["stopped by the scanner", { status: 422, body: { code: "scanner_refused", error: STOPPED } }, SCANNER, true],
])("on a page opened meanwhile the reader stays and is told: %s", async (_, answer, [no, en, link], nb) => {
  for (const [lang, text] of [["no", no], ["en", en]] as const) {
    redraw(lang, "ola");
    const before = note()?.childNodes.length;
    await askAndLeave(answer);
    const isSent = link === SENT[2];
    const w = lang === "no" ? { chat: "Åpne chatten", back: "Til spørsmålet", close: "Lukk" } : { chat: "Open the chat", back: "Back to the question", close: "Close" };
    expect(went).toEqual([]);
    expect(document.activeElement!.id).toBe("inPage");
    // There before it has a text, or a screen reader may not say it.
    expect(before).toBe(0);
    expect([...note()!.children].map((c) => c.textContent)).toEqual([text, ...(link ? [w.chat] : []), ...(isSent ? [] : [w.back]), w.close]);
    expect(note()!.querySelector("a")?.getAttribute("href") ?? undefined).toBe(link);
    expect(note()!.firstElementChild!.getAttribute("lang")).toBe(nb ? "nb" : null);
    const inBox = link ? `${text} ${w.chat}` : text;
    if (isSent) {
      noteButton(w.close).click();
      expect(note()!.childNodes.length).toBe(0);
      draw();
    } else {
      noteButton(w.back).click();
      expect(document.activeElement === input()).toBe(true);
    }
    // Back on the first page the box says it, and only the box.
    expect([notice(), note()!.childNodes.length, input().value, closed()]).toEqual([inBox, 0, isSent ? "" : QUESTION, [false, false]]);
  }
});

test.each<[string, Reply, string]>([
  ["sent", made, "The question is sent."],
  ["not sent", { status: 503, body: { code: "not_sent" } }, "The question was not sent. Try again."],
])("a page is on its way when the answer comes: the reader is not pulled back to the box or away from it, %s", async (_, answer, text) => {
  let come!: (r: Reply) => void;
  await ask(() => new Promise((r) => (come = r)));
  view.beginPageEntry("concepts/Late fee.md");
  focusNowhere();
  come(answer);
  await sleep(10);
  view.enterView("start");
  expect([went, note()?.firstElementChild?.textContent, document.activeElement === input()]).toEqual([[], text, false]);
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
    expect([limits, notice()]).toEqual([[30_000], `${UNSURE[1]} Open the chat`]);
    await ask(() => made);
    expect([sent.length, went.length]).toEqual([2, 1]);
  } finally {
    AbortSignal.timeout = real;
  }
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
