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
import { BOT, USER, bot, openPage, plainThread, setupChatPage, sleep, until, type PageOptions } from "../test/chat-page.ts";
import { startQuestionScript, startThreadName, takeStartQuestion } from "./views/components/start-question.ts";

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
  expect(session.size).toBe(0);
  const rows = await threadRows();
  const made = rows.find((r) => r.name !== "main")!;
  expect(await asked()).toEqual([made.id]);
  expect(page.$(".thread-item.active")!.getAttribute("data-id")).toBe(made.id);
  expect(made.name).toMatch(/^from the wiki \d{1,2} [a-z]{3} \d\d:\d\d [a-z]{5}$/);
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

test("an address alone never makes the page send", async () => {
  const words = `q=${encodeURIComponent(Q)}&question=x&text=x&at=${Date.now()}&${START_QUESTION_KEY}=${encodeURIComponent(left().get(START_QUESTION_KEY)!)}`;
  for (const url of [`http://localhost/chat?${words}`, `http://localhost/chat?bot=${BOT}&${words}`, `http://localhost/chat#${words}`]) {
    const page = await settled({ url });
    expect(page.calls.filter((c) => c.method === "POST" && (c.url.endsWith("/messages") || c.url === "/chat/threads"))).toEqual([]);
  }
  expect(await asked()).toEqual([]);
});

test("a link to a thread wins over a question in the tab, which is gone", async () => {
  const session = left();
  await settled({ url: `http://localhost/chat?bot=${BOT}`, session });
  expect([session.size, await asked()]).toEqual([0, []]);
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
  expect(startThreadName(at, "nb", random)).toBe("fra wikien 25. des 08.14 bcdfm");
  expect(startThreadName(at, "en", random)).toBe("from the wiki 25 dec 08:14 bcdfm");
  expect(startQuestionScript("nb")).toContain("Prøv:");
});

test("a browser that blocks storage gives no question and no error", () => {
  const blocked = { getItem: () => { throw new Error("denied"); }, removeItem: () => {} };
  expect(takeStartQuestion(blocked, START_QUESTION_KEY, 0, 1)).toBeNull();
});
