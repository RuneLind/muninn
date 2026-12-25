/**
 * An answer has the same HTML in the places that make it: the live
 * answer, the thread read after a reload, the first load from the database and
 * the bubble that fills while the bot writes. A wiki page's thread has its own live answer.
 *
 * Its own process: it mocks the embedding module.
 */
import { expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { saveMessage } from "../db/messages.ts";
import { formatAnswerHtml, SOURCE_SLOT_HTML } from "../web/answer-html.ts";
import { ChatState, chatState } from "./state.ts";
import { webFormatClientScript } from "./views/components/web-format-client.ts";
import { ANSWERS } from "../test/bot-answers.ts";
import { bot, BOT, conversation, newestTurn, openThread, plainThread, setupChatPage, startTurn, until, USER, wikiThread } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

test("twenty answers have the same HTML live, reloaded, first loaded and while they are written", async () => {
  expect(ANSWERS).toHaveLength(20);
  const thread = await plainThread();
  const page = await openThread(thread.id);
  const conv = await conversation();
  const document = new Window({ settings: { disableJavaScriptEvaluation: true } }).document;
  const browser: { sanitizeHtml?: (html: string, web: boolean) => string } = {};
  new Function("globalThis", "document", await webFormatClientScript())(browser, document);

  const written: string[] = [];
  for (const [i, answer] of ANSWERS.entries()) {
    const turn = await startTurn("chat", thread.id, `Question ${i}`);
    await turn.delta(answer);
    await until("the text is on the page", () => (page.$(".msg-streaming")?.innerHTML ?? "") !== "");
    written.push(page.$(".msg-streaming")!.innerHTML);
    await turn.end("");
  }

  const expected = ANSWERS.map((answer) => formatAnswerHtml(answer));
  const live = chatState.getConversation(conv)!.messages.filter((m) => m.sender === "bot").map((m) => m.text);
  expect(live).toEqual(expected);

  const { createChatRoutes } = await import("./routes.ts");
  const res = await createChatRoutes([], {} as never, {}).request(`/conversations/${conv}/messages?thread=${thread.id}`);
  const read = (await res.json()) as { messages: { sender: string; text: string }[] };
  expect(read.messages.filter((m) => m.sender === "bot").map((m) => m.text)).toEqual(expected);

  const fresh = new ChatState();
  await fresh.hydrateFromDb();
  expect(fresh.getConversation(conv)!.messages.filter((m) => m.sender === "bot").map((m) => m.text)).toEqual(expected);

  // The page cleans every answer's HTML before it shows it, the server's too.
  expect(written).toEqual(expected.map((html) => browser.sanitizeHtml!(html, true)));
}, 60_000);

test("code that is not closed holds a formula back in the bubble that fills, not in the text that is kept", async () => {
  const thread = await plainThread();
  const page = await openThread(thread.id);
  const conv = await conversation();
  const turn = await startTurn("chat", thread.id, "Question");
  await turn.delta("Write `a $3 \\times 4$");
  await until("the text is on the page", () => (page.$(".msg-streaming")?.innerHTML ?? "") !== "");
  expect(page.$(".msg-streaming")!.textContent).toBe("Write `a $3 \\times 4$");
  chatState.publishStreamClear(conv, thread.id, await newestTurn(thread.id));
  await until("the text is kept", () => page.$(".msg-intermediate") !== null);
  expect(page.$(".msg-intermediate")!.textContent).toBe("Write `a 3 × 4");
  await turn.end("");
}, 60_000);

test("a bot whose answers are checked: the bubble that fills has the finished answer's rooms, and none on a wiki page's thread", async () => {
  const text = "You may keep a book for three weeks.\n\n- A film is lent for one week.";
  const html = formatAnswerHtml(text, { sourceSlots: true });
  expect(html.split(SOURCE_SLOT_HTML)).toHaveLength(3);
  bot.answerSources = { tools: ["library_read"] };
  try {
    const thread = await plainThread();
    const page = await openThread(thread.id);
    const turn = await startTurn("chat", thread.id, "Question");
    await turn.delta(text);
    const shown = async (bubble: string) => {
      await until("the text is on the page", () => (page.$(bubble)?.innerHTML ?? "") !== "");
      return page.$(bubble)!.innerHTML;
    };
    expect(await shown(".msg-streaming")).toBe(html);
    chatState.publishStreamClear(await conversation(), thread.id, await newestTurn(thread.id));
    expect(await shown(".msg-intermediate")).toBe(html);
    await turn.end("");
    expect(await shown(".msg-bot .msg-body")).toBe(html);

    const wiki = await wikiThread();
    const wikiPage = await openThread(wiki.id);
    const discuss = await startTurn("wiki", wiki.id, "Question");
    await discuss.delta(text);
    await until("the text is on the page", () => (wikiPage.$(".msg-streaming")?.innerHTML ?? "") !== "");
    expect(wikiPage.$(".msg-streaming")!.innerHTML).toBe(formatAnswerHtml(text));
    await discuss.end(text);
  } finally {
    delete bot.answerSources;
  }
}, 60_000);

test("an answer on a wiki page's thread has that HTML too, live and after a reload", async () => {
  const thread = await wikiThread();
  const page = await openThread(thread.id);
  const conv = await conversation();
  for (const [i, answer] of ANSWERS.entries()) await (await startTurn("wiki", thread.id, `Question ${i}`)).end(answer);
  const shown = (p: typeof page) => p.all(".msg-bot .msg-body").map((e) => e.innerHTML);
  await until("the answers are on the page", () => shown(page).length === ANSWERS.length);

  expect(chatState.getConversation(conv)!.messages.filter((m) => m.sender === "bot").map((m) => m.text)).toEqual(ANSWERS.map((answer) => formatAnswerHtml(answer)));
  expect(shown(page)).toEqual(shown(await openThread(thread.id)));
}, 60_000);

test("the welcome text and a peer's message have no line break beside a heading, and their formulas as written", async () => {
  const text = "Ask about the library.\n\n## Prices\n\nA box is $3 \\times 4$.";
  const html = "Ask about the library.<h3>Prices</h3>A box is $3 \\times 4$.";
  const thread = await plainThread();
  bot.welcome = text;
  try {
    expect((await openThread(thread.id)).$(".chat-welcome")!.innerHTML).toBe(html);
  } finally {
    delete bot.welcome;
  }
  await saveMessage({ userId: USER, botName: BOT, role: "peer", content: text, platform: "web", threadId: thread.id, fromPeerId: "peer-1" });
  expect((await openThread(thread.id)).$(".msg-peer .msg-body")!.innerHTML).toBe(html);
}, 60_000);
