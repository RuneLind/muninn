/**
 * An answer has the same HTML in the places that make it: the live
 * answer, the thread read after a reload, the first load from the database and
 * the bubble that fills while the bot writes. A wiki page's thread has its own live answer.
 *
 * Its own process: it mocks the embedding module.
 */
import { expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { formatAnswerHtml } from "../web/answer-html.ts";
import { ChatState, chatState } from "./state.ts";
import { webFormatClientScript } from "./views/components/web-format-client.ts";
import { ANSWERS } from "../test/bot-answers.ts";
import { conversation, openThread, plainThread, setupChatPage, startTurn, until, wikiThread } from "../test/chat-page.ts";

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
