/**
 * The question from a wiki's first page in the served /chat page
 * (`src/test/chat-page.ts`): sent once in a new conversation, and the example
 * buttons of an empty one.
 *
 * Its own process: it mocks the embedding module.
 */
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { START_QUESTION_KEY } from "../bots/start-page.ts";
import { getDb } from "../db/client.ts";
import { BOT, USER, bot, openPage, plainThread, setupChatPage, sleep, until, type Call, type Page, type PageOptions } from "../test/chat-page.ts";
import { readStartQuestion, startQuestionScript, startThreadName } from "./views/components/start-question.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();
const EXAMPLES = ["When is a book lost?", "What does the van bring?"];
beforeEach(() => void (bot.startPage = { wiki: "library", folders: ["concepts"], heading: "Ask", examples: EXAMPLES }));
afterEach(() => {
  bot.startPage = undefined;
  bot.welcome = undefined;
});

const Q = "Where does the zeppelin land?";
const left = (over: object = {}) => new Map([[START_QUESTION_KEY, JSON.stringify({ bot: BOT, q: Q, at: Date.now(), ...over })]]);
const asked = async () => (await getDb()`SELECT thread_id FROM messages WHERE role = 'user' AND content = ${Q}`).map((r) => r.thread_id as string);
const threadRows = () => getDb()`SELECT id, name, description FROM threads WHERE user_id = ${USER} AND bot_name = ${BOT}`;
/** The page once its first thread is open and nothing more is under way. */
const settled = async (opts: PageOptions) => {
  await plainThread("main");
  const page = await openPage({ url: "http://localhost/chat", ...opts });
  await until("a thread is open", () => !page.box().disabled && page.landed > 0);
  await sleep(60);
  return page;
};

test("sent once to that bot in a new conversation, whose row holds no word of it; a reload sends nothing", async () => {
  const session = left();
  const page = await settled({ session });
  await until("the question is stored", async () => (await asked()).length === 1);
  await until("it is on the screen", () => page.bubbles().includes(Q));
  await until("the tab has let go of it", () => session.size === 0);
  const rows = await threadRows();
  const made = rows.find((r) => r.name !== "main")!;
  expect(await asked()).toEqual([made.id]);
  expect(page.$(".thread-item.active")!.getAttribute("data-id")).toBe(made.id);
  expect(made.name).toMatch(/^\d\d:\d\d, \d{1,2} [a-z]{3} · from the wiki [a-z]{5}$/);
  expect(made.description).toBeNull();
  for (const word of ["where", "zeppelin", "land"]) expect(JSON.stringify(rows)).not.toContain(word);

  const again = await settled({ session });
  expect(again.calls.filter((c) => c.method === "POST" && c.url.endsWith("/messages"))).toEqual([]);
  expect(await asked()).toHaveLength(1);
});

test("the same question twice within a minute gives two conversations", async () => {
  for (const n of [1, 2]) {
    await settled({ session: left() });
    await until(`question ${n}`, async () => (await asked()).length === n);
  }
  expect(new Set(await asked()).size).toBe(2);
  expect(await threadRows()).toHaveLength(3);
});

test.each([
  ["a minute old", { at: Date.now() - 60_000 }],
  ["from a clock ahead", { at: Date.now() + 60_000 }],
  ["with no time", { at: undefined }],
  ["empty", { q: "  " }],
])("a question %s is dropped and removed", async (_, over) => {
  const session = left(over);
  const page = await settled({ session });
  expect([session.size, await asked(), (await threadRows()).length, page.box().value]).toEqual([0, [], 1, ""]);
});

test("a question for a bot that is not here is not sent, and the text is kept in the box", async () => {
  const page = await settled({ session: left({ bot: "nobody" }) });
  await until("told", () => !page.$("#chatLinkNotice")!.hidden);
  expect([await asked(), page.box().value, page.$("#chatLinkNotice")!.textContent]).toEqual([[], Q, "Your question was not sent: the bot it was for is not here."]);
});

test("when the new conversation cannot be made, the text is kept in the box", async () => {
  const page = await settled({ session: left(), answer: (c) => (c.method === "POST" && c.url === "/chat/threads" ? new Response("{}", { status: 500 }) : undefined) });
  await until("told", () => !page.$("#chatLinkNotice")!.hidden);
  expect([await asked(), page.box().value]).toEqual([[], Q]);
});

const fail = (method: string, url: string, body = "{}", status = 500) => (c: Call) => (c.method === method && c.url === url ? new Response(body, { status }) : undefined);
/** What the notices over the messages say. */
const told = (page: Page) => page.all(".sim-chat [role=status]").filter((e) => !e.hidden).map((e) => e.textContent).join(" ");
const sends = (page: Page) => page.calls.filter((c) => c.method === "POST" && c.url.endsWith("/messages"));
const HTML_Q = 'Is <b>this</b> <img src=x onerror="alert(1)">\nlost?';

test.each([
  ["the bot's conversation cannot be made", fail("POST", "/chat/conversations"), "a new conversation could not be started"],
  ["nobody knows who the person is", fail("GET", "/chat/me"), "a new conversation could not be started"],
  ["the bots cannot be read", fail("GET", "/chat/bots"), "found no bot"],
  ["there is no bot", fail("GET", "/chat/bots", '{"bots":[],"connectors":[]}', 200), "found no bot"],
])("when %s, the box cannot be used, and the notice holds the question as text", async (_, answer, why) => {
  const session = left({ q: HTML_Q });
  const page = await openPage({ url: "http://localhost/chat", session, answer });
  await until("the question is on the page", () => told(page).includes(HTML_Q));
  await sleep(60);
  expect([page.box().disabled, page.box().value, session.size]).toEqual([true, "", 0]);
  expect(told(page)).toContain("Your question was not sent");
  expect(told(page)).toContain(why);
  expect(page.all(".sim-chat b, .sim-chat img")).toHaveLength(0);
  expect(sends(page)).toEqual([]);
});

test("a question for a bot that is not here is in the notice when no other bot's box can be used either", async () => {
  const page = await openPage({ url: "http://localhost/chat", session: left({ bot: "nobody" }), answer: fail("POST", "/chat/conversations") });
  await until("told", () => told(page).includes("not sent") && told(page).includes(Q));
  expect(told(page)).toContain("the bot it was for is not here");
});

test("the notice stays when the page works again, sends nothing, and goes when it is closed", async () => {
  await plainThread("main");
  let down = true;
  const page = await openPage({ url: "http://localhost/chat", session: left(), answer: (c) => (down ? fail("POST", "/chat/conversations")(c) : undefined) });
  await until("told", () => told(page).includes("not sent") && told(page).includes(Q));
  down = false;
  page.$("#threadListRetry")!.click();
  await until("a thread is open", () => !page.box().disabled && page.landed > 0);
  await sleep(60);
  expect([told(page).includes(Q), page.box().value, sends(page), await asked()]).toEqual([true, "", [], []]);
  page.$(".sim-chat [role=status]:not([hidden]) button")!.click();
  expect(told(page)).toBe("");
});

test("what somebody wrote meanwhile stays in the box, and the question is in the notice", async () => {
  await plainThread("main");
  const page: Page = await openPage({ url: "http://localhost/chat", session: left(), answer: (c) => {
    if (c.method !== "POST" || c.url !== "/chat/threads") return undefined;
    page.box().value = "My own words";
    return new Response("{}", { status: 500 });
  } });
  await until("told", () => told(page).includes("not sent"));
  expect(page.box().value).toBe("My own words");
  expect(told(page)).toContain(Q);
});

test("refused while another conversation is open: the question is in the notice, not left for later", async () => {
  const other = (await plainThread("other")).id;
  await plainThread("main");
  let refuse = () => {};
  const page = await openPage({ url: "http://localhost/chat", session: left(), answer: (c) => (c.method === "POST" && c.url.endsWith("/messages")
    ? new Promise((r) => (refuse = () => r(new Response('{"error":"no"}', { status: 500 }))))
    : undefined) });
  await until("it is on its way", () => sends(page).length === 1);
  const own = page.$(".thread-item.active")!.getAttribute("data-id")!;
  page.pickThread(other);
  refuse();
  await until("told", () => told(page).includes("not sent: no."));
  expect(told(page)).toContain(Q);
  expect(page.box().value).toBe("");
  page.pickThread(own);
  await sleep(60);
  expect([page.box().value, sends(page).length, await asked()]).toEqual(["", 1, []]);
});

test("a minute-old question stays silent when nothing can be sent either", async () => {
  const page = await openPage({ url: "http://localhost/chat", session: left({ at: Date.now() - 60_000 }), answer: fail("GET", "/chat/bots") });
  await until("the bots were asked for", () => page.calls.some((c) => c.url === "/chat/bots"));
  await sleep(60);
  expect([told(page), page.box().value]).toEqual(["", ""]);
});

test("an address alone never makes the page send", async () => {
  const words = `q=${encodeURIComponent(Q)}&question=x&text=x&at=${Date.now()}&${START_QUESTION_KEY}=${encodeURIComponent(left().get(START_QUESTION_KEY)!)}`;
  for (const url of [`http://localhost/chat?${words}`, `http://localhost/chat?bot=${BOT}&${words}`, `http://localhost/chat#${words}`]) {
    const page = await settled({ url });
    expect(page.calls.filter((c) => c.method === "POST" && (c.url.endsWith("/messages") || c.url === "/chat/threads"))).toEqual([]);
  }
  expect(await asked()).toEqual([]);
});

test("a link to a thread wins over a question in the tab, which is not sent but said", async () => {
  const session = left();
  const page = await settled({ url: `http://localhost/chat?bot=${BOT}`, session });
  expect([session.size, await asked(), page.box().value]).toEqual([0, [], ""]);
  expect(told(page)).toContain(Q);
});

test("an empty chat shows the examples under the welcome; a press fills the box and sends nothing", async () => {
  bot.welcome = "Hello from the library.";
  const page = await settled({});
  const buttons = page.all(".chat-welcome .chat-examples button") as HTMLButtonElement[];
  expect(buttons.map((b) => b.textContent)).toEqual(EXAMPLES);
  expect(page.$(".chat-welcome")!.textContent).toStartWith("Hello from the library.");
  for (const b of buttons) b.click();
  expect(page.box().value).toBe(EXAMPLES[1]!);
  page.box().value = "My own words";
  buttons[0]!.click();
  expect(page.box().value).toBe(`My own words\n${EXAMPLES[0]}`);
  buttons[0]!.click();
  expect(page.box().value).toBe(`My own words\n${EXAMPLES[0]}`);
  buttons[1]!.click();
  expect(page.box().value).toBe(`My own words\n${EXAMPLES[0]}\n${EXAMPLES[1]}`);
  expect(page.calls.filter((c) => c.url.endsWith("/messages") && c.method === "POST")).toEqual([]);
});

test("examples without a welcome show, and neither shows nothing", async () => {
  expect((await settled({})).all(".chat-welcome button")).toHaveLength(2);
  bot.startPage = undefined;
  expect((await settled({})).all(".chat-welcome")).toHaveLength(0);
});

test("the name in both languages, at most 50 characters", () => {
  const at = new Date(2026, 11, 25, 8, 14);
  const random = new Uint8Array([0, 1, 2, 3, 255]);
  expect(startThreadName(at, "nb", random)).toBe("08.14, 25. des · fra wikien bcdfm");
  expect(startThreadName(at, "en", random)).toBe("08:14, 25 dec · from the wiki bcdfm");
  expect(startQuestionScript("nb")).toContain("Prøv:");
});

test("a browser that blocks storage gives no question and no error", () => {
  const blocked = { getItem: () => { throw new Error("denied"); }, removeItem: () => {} };
  expect(readStartQuestion(blocked, START_QUESTION_KEY, 0, 1)).toBeNull();
});

test("the whole name of a conversation shows on hover in the list", async () => {
  await plainThread('late "fees" & loans');
  const page = await openPage({ url: "http://localhost/chat" });
  await until("it is listed", () => page.all(".thread-item-name").length === 1);
  expect(page.$(".thread-item-name")!.title).toBe('late "fees" & loans');
});

const makes = (c: Call) => c.method === "POST" && c.url === "/chat/threads";
const OLD = "The answer from yesterday.";
/** A person whose last conversation has an answer in it. */
const withOldTalk = async () => {
  const id = (await plainThread("main")).id;
  await getDb()`INSERT INTO messages (user_id, bot_name, thread_id, role, content, platform) VALUES (${USER}, ${BOT}, ${id}, 'assistant', ${OLD}, 'web')`;
  return id;
};
/** What a person sees while the question is on its way: its words, no old conversation, a closed box. */
const waiting = (page: Page) => ({
  line: told(page).includes("on its way") && told(page).includes(HTML_Q),
  html: page.all(".sim-chat b, .sim-chat img").length,
  old: page.bubbles().length, open: page.all(".thread-item.active").length, closed: page.box().disabled,
  invited: page.$(".sim-chat")!.textContent!.includes("Select a thread"),
});
const WAITING = { line: true, html: 0, old: 0, open: 0, closed: true, invited: false };

test("from the first moment until the new conversation is there: the question's words, a closed box, no old conversation", async () => {
  await withOldTalk();
  let make = () => {};
  const page = await openPage({ url: "http://localhost/chat", session: left({ q: HTML_Q }), answer: (c) => (makes(c) ? new Promise((r) => (make = () => r(undefined))) : undefined) });
  expect(waiting(page)).toEqual(WAITING);
  await until("the conversation is asked for", () => page.calls.some(makes));
  await sleep(60);
  expect(waiting(page)).toEqual(WAITING);
  make();
  await until("the question is on the screen", () => page.bubbles().length === 1);
  await until("the line is gone", () => told(page) === "");
  expect([page.box().disabled, sends(page).length, page.all(".thread-item.active").length]).toEqual([false, 1, 1]);
});

test("the line stays in the new conversation until the server has the question", async () => {
  await plainThread("main");
  let take = () => {};
  const page = await openPage({ url: "http://localhost/chat", session: left(), answer: (c) => (c.method === "POST" && c.url.endsWith("/messages") ? new Promise((r) => (take = () => r(undefined))) : undefined) });
  await until("it is sent", () => sends(page).length === 1);
  expect([told(page).includes("on its way"), told(page).includes(Q)]).toEqual([true, true]);
  take();
  await until("the line is gone", () => told(page) === "");
});

test("not sent: the last conversation opens again, with the question in its box", async () => {
  const main = await withOldTalk();
  const page = await openPage({ url: "http://localhost/chat", session: left(), answer: fail("POST", "/chat/threads") });
  await until("the old answer is on the screen", () => page.bubbles().includes(OLD));
  expect([page.$(".thread-item.active")!.getAttribute("data-id"), page.box().value, page.$("#chatStartNotice")!.hidden]).toEqual([main, Q, true]);
});

test("the server never answers: after 30 seconds the question is in the box, and nothing is sent", async () => {
  await plainThread("main");
  const session = left();
  const page = await openPage({ url: "http://localhost/chat", session, answer: (c) => (makes(c) ? "hang" : undefined) });
  await until("the conversation is asked for", () => page.calls.some(makes));
  expect(JSON.parse(session.get(START_QUESTION_KEY) ?? "{}").q).toBe(Q);
  await until("given up", () => page.box().value === Q);
  expect([page.limits, told(page), session.size, sends(page)]).toEqual([[30_000], "Your question was not sent: the server did not answer.", 0, []]);
});

test.each([["GET", "/chat/me"], ["GET", "/chat/bots"], ["GET", `/api/users?bot=${BOT}`], ["POST", "/chat/conversations"]])("no answer to %s %s either: the question is in the notice, and a late answer sends nothing", async (method, url) => {
  await plainThread("main");
  let late = () => {};
  const session = left();
  const page = await openPage({ url: "http://localhost/chat", session, answer: (c) => (c.method === method && c.url === url ? new Promise((r) => (late = () => r(undefined))) : undefined) });
  await until("it is asked for", () => page.calls.some((c) => c.method === method && c.url === url));
  expect(told(page)).toContain("on its way");
  page.passLimits();
  expect([told(page).includes("the server did not answer"), told(page).includes(Q), session.size]).toEqual([true, true, 0]);
  late();
  await until("a thread is open", () => !page.box().disabled);
  await sleep(60);
  expect([sends(page), page.calls.filter(makes), told(page).includes(Q)]).toEqual([[], [], true]);
});

test.each([
  ["before the conversation is made", (c: Call) => makes(c), false],
  ["after it is made, before the answer", (c: Call) => makes(c), true],
  ["after the question has come, before the answer", (c: Call) => c.method === "POST" && c.url.endsWith("/messages"), true],
])("a reload %s: the question is asked once, in one conversation", async (_, slow, reached) => {
  await plainThread("main");
  const session = left();
  const page = await openPage({ url: "http://localhost/chat", session, answer: (c) => (!reached && slow(c) ? new Promise(() => {}) : undefined) });
  if (reached) page.holdAnswer = slow;
  await until("it waits", () => (reached ? page.heldAnswers.length === 1 : page.calls.some(slow)));
  page.close();
  const again = await openPage({ url: "http://localhost/chat", session });
  await until("the question is on the screen", () => again.bubbles().includes(Q));
  await until("the tab has let go of it", () => session.size === 0);
  await sleep(60);
  expect([(await asked()).length, (await threadRows()).length, told(again), again.box().value]).toEqual([1, 2, "", ""]);
});

test.each([["conversation", makes], ["question", (c: Call) => c.method === "POST" && c.url.endsWith("/messages")]])("a reload that makes the %s's request fail before the page is gone keeps the question", async (_, cut) => {
  await plainThread("main");
  let fails = () => {};
  const session = left();
  const page = await openPage({ url: "http://localhost/chat", session, answer: (c) => (cut(c) ? new Promise((_, no) => (fails = () => no(new TypeError("fetch failed")))) : undefined) });
  await until("it is asked for", () => page.calls.some(cut));
  fails();
  await sleep(0);
  page.close();
  await sleep(40);
  expect(session.size).toBe(1);
});

test("a reload while it is not known whether the question came: said, in its box, and not sent again", async () => {
  await plainThread("main");
  const session = left();
  const page = await openPage({ url: "http://localhost/chat", session, answer: (c) => (c.method === "POST" && c.url.endsWith("/messages") ? new Promise(() => {}) : undefined) });
  await until("it is sent", () => sends(page).length === 1);
  const own = page.$(".thread-item.active")!.getAttribute("data-id");
  page.close();
  const again = await openPage({ url: "http://localhost/chat", session });
  await until("the question is in the box", () => again.box().value === Q);
  expect(told(again)).toContain("may not have been sent");
  expect([again.$(".thread-item.active")!.getAttribute("data-id"), sends(again), session.size, await asked()]).toEqual([own, [], 0, []]);
});

test("no answer to the question itself within 30 seconds: it is back in the box", async () => {
  await plainThread("main");
  const session = left();
  const page = await openPage({ url: "http://localhost/chat", session, answer: (c) => (c.method === "POST" && c.url.endsWith("/messages") ? "hang" : undefined) });
  await until("it is back", () => page.box().value === Q);
  await until("the line is gone and the tab has let go of it", () => told(page) === "" && session.size === 0);
  expect([page.limits, sends(page).length]).toEqual([[30_000], 1]);
});

test("the server's own reason in the notice is marked as English, the rest as the page's language", async () => {
  const other = (await plainThread("other")).id;
  let refuse = () => {};
  const page = await openPage({ url: "http://localhost/chat", session: left(), answer: (c) => (c.method === "POST" && c.url.endsWith("/messages") ? new Promise((r) => (refuse = () => r(new Response('{"error":"no"}', { status: 500 })))) : undefined) });
  await until("it is on its way", () => sends(page).length === 1);
  page.pickThread(other);
  refuse();
  await until("told", () => told(page).includes("not sent: no."));
  const why = page.all("#chatStartNotice [lang]").map((e) => [e.lang, e.textContent]);
  expect(why).toEqual([["en", "The message was not sent: no."]]);
  expect(startQuestionScript("nb")).toContain('el.lang = "nb"');
});
