/**
 * What the reader of /chat sees of a wiki turn whose muninn process died, in
 * the served page (`src/test/chat-page.ts`): the new process never had the half
 * answer, so the question stands alone until the turn is closed; its stored
 * «(unfinished)» message then comes with no reload.
 *
 * Its own process: it mocks the embedding module.
 */
import { afterEach, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import { getOrCreateWikiThread } from "../db/threads.ts";
import { closeAbandonedDiscussTurns, finishDiscussTurn, startDiscussTurn, storeDiscussAssistantMessage } from "../db/wiki-discuss-turns.ts";
import { startDiscussTurnSweep, stopDiscussTurnSweep } from "../wiki/discuss-engine.ts";
import { chatState } from "./state.ts";
import { __forgetMirroredTurnsForTest, chatWikiMirror, publishAbandonedTurns } from "./wiki-mirror.ts";
import { BOT, USER, conversation, openThread, setupChatPage, sleep, startTurn, until, wikiThread, type Page } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();
afterEach(() => stopDiscussTurnSweep());

const noHeartbeat = (threadId: string) =>
  getDb()`UPDATE wiki_discuss_turns SET heartbeat_at = now() - interval '10 minutes' WHERE thread_id = ${threadId}`;

/** A turn's row and its question's, with nothing told to /chat. */
const ask = (threadId: string, question: string) =>
  startDiscussTurn({
    discussionId: threadId, threadId, wiki: "harbour", relPath: "notes/harbour.md", pageHash: "h", selection: null, question, location: null,
    userMessage: { userId: USER, botName: BOT, content: question }, botName: BOT, connector: "claude-sdk", model: null, surface: null,
  }, { staleRunningMs: 60_000 });

/** muninn restarts, and the page connects again while the turn still counts as running. */
async function restart(page: Page): Promise<void> {
  page.serverUp = false;
  page.drop();
  __forgetMirroredTurnsForTest();
  chatState.clear();
  await chatState.hydrateFromDb();
  page.serverUp = true;
  const n = page.reads().length;
  await until("connected again", () => page.sockets.at(-1)!.open);
  await until("the catch-up read", () => page.reads().length > n);
  await sleep(30);
}

test("the sweep that closes the turn shows its message on the open page", async () => {
  const t = await wikiThread();
  const page = await openThread(t.id);
  await (await startTurn("wiki", t.id, "When does it open?")).delta("At half ");
  await restart(page);
  expect(page.bubbles()).toEqual(["When does it open?"]);
  await noHeartbeat(t.id);
  startDiscussTurnSweep(publishAbandonedTurns);
  await until("the unfinished message", () => page.bubbles().length === 2);
  expect(page.bubbles()).toEqual(["When does it open?", expect.stringContaining("(unfinished)")]);
  expect(page.$(".msg-streaming")).toBeNull();
  // A reconnect reads the same message again.
  await restart(page);
  expect(page.bubbles().length).toBe(2);
});

test("a new question that closes the turn shows its message above itself", async () => {
  const t = await wikiThread();
  const page = await openThread(t.id);
  await (await startTurn("wiki", t.id, "When does it open?")).delta("At half ");
  await restart(page);
  await noHeartbeat(t.id);
  const started = await ask(t.id, "And in winter?");
  const mirror = await chatWikiMirror()({ userId: USER, botName: BOT, threadId: t.id });
  await mirror.abandoned!(started.abandoned!);
  mirror.userMessage({ id: started.userMessageId!, text: "And in winter?", createdAt: Date.now() });
  await until("the new question", () => page.bubbles().length === 3);
  expect(page.bubbles()).toEqual(["When does it open?", expect.stringContaining("(unfinished)"), "And in winter?"]);
  expect(page.$(".msg-streaming")).toBeNull();
});

test("a turn this process still runs is left alone: its own answer comes, once", async () => {
  const t = await wikiThread();
  const page = await openThread(t.id);
  const turn = await startTurn("wiki", t.id, "When does it open?");
  await turn.delta("At ");
  await noHeartbeat(t.id);
  await publishAbandonedTurns(await closeAbandonedDiscussTurns(60_000));
  await sleep(30);
  expect(page.$(".msg-streaming")!.textContent).toBe("At");
  await turn.end("At six.");
  await until("the answer", () => page.bubbles().length === 2);
  await sleep(30);
  expect(page.bubbles()).toEqual(["When does it open?", expect.stringContaining("At six.")]);
});

test("a turn whose answer was shown but whose row stayed running adds no second bubble", async () => {
  const t = await wikiThread();
  const page = await openThread(t.id);
  const mirror = await chatWikiMirror()({ userId: USER, botName: BOT, threadId: t.id });
  const started = await ask(t.id, "When?");
  mirror.userMessage({ id: started.userMessageId!, text: "When?", createdAt: Date.now() });
  mirror.answer({ id: await storeDiscussAssistantMessage(started.id, "At six."), text: "At six.", model: null, endState: "done" });
  await until("the answer", () => page.bubbles().length === 2);
  await noHeartbeat(t.id);
  await publishAbandonedTurns(await closeAbandonedDiscussTurns(60_000));
  await sleep(30);
  expect(page.bubbles().length).toBe(2);
});

test("a failed end that could not be stored was shown: its closed row adds no second message", async () => {
  const t = await wikiThread();
  const page = await openThread(t.id);
  const mirror = await chatWikiMirror()({ userId: USER, botName: BOT, threadId: t.id });
  const started = await ask(t.id, "When?");
  mirror.userMessage({ id: started.userMessageId!, text: "When?", createdAt: Date.now() });
  mirror.answer({ id: null, text: "At\n\n(unfinished)", model: null, endState: "error" });
  await until("the failed end", () => page.bubbles().length === 2);
  await noHeartbeat(t.id);
  await publishAbandonedTurns(await closeAbandonedDiscussTurns(60_000));
  await sleep(30);
  expect(page.bubbles().length).toBe(2);
});

test("a message loaded with the conversation after a restart is not told again", async () => {
  const t = await wikiThread();
  const page = await openThread(t.id);
  await startTurn("wiki", t.id, "When does it open?");
  await noHeartbeat(t.id);
  const ids = await closeAbandonedDiscussTurns(60_000);
  await restart(page);
  expect(page.bubbles().length).toBe(2);
  await publishAbandonedTurns(ids);
  await sleep(30);
  expect(page.bubbles().length).toBe(2);
  expect(chatState.getConversation(await conversation())!.messages.length).toBe(2);
});

test("a newer question on another thread does not hold the message back", async () => {
  const t = await wikiThread();
  const page = await openThread(t.id);
  await startTurn("wiki", t.id, "When does it open?");
  await restart(page);
  const other = await getOrCreateWikiThread(USER, BOT, "harbour", "notes/other.md", () => "Other page");
  await (await startTurn("wiki", other.id, "Elsewhere?")).end("Yes.");
  await startTurn("wiki", other.id, "And there?");
  await noHeartbeat(t.id);
  await publishAbandonedTurns(await closeAbandonedDiscussTurns(60_000));
  await until("the unfinished message", () => page.bubbles().length === 2);
});

test("a turn of another process, whose question this one never heard of, gets its message", async () => {
  const t = await wikiThread();
  await (await startTurn("wiki", t.id, "When does it open?")).end("At six.");
  await ask(t.id, "And in winter?");
  const page = await openThread(t.id);
  await until("the read", () => page.bubbles().length === 3);
  await noHeartbeat(t.id);
  await publishAbandonedTurns(await closeAbandonedDiscussTurns(60_000));
  await until("the unfinished message", () => page.bubbles().length === 4);
  expect(page.bubbles().at(-1)).toContain("(unfinished)");
});

test("messages trimmed from memory: the message comes, but not below a newer question", async () => {
  const t = await wikiThread();
  const page = await openThread(t.id);
  await startTurn("wiki", t.id, "When does it open?");
  await restart(page);
  await noHeartbeat(t.id);
  const ids = await closeAbandonedDiscussTurns(60_000);
  const held = chatState.getConversation(await conversation())!;
  held.messages = [];
  await publishAbandonedTurns(ids);
  await until("the unfinished message", () => page.bubbles().length === 2);
  held.messages = [];
  await startTurn("wiki", t.id, "And in winter?");
  await publishAbandonedTurns(ids);
  await sleep(30);
  expect(page.bubbles().at(-1)).toBe("And in winter?");
  expect(held.messages.length).toBe(1);
});

test("a question asked between the close and the telling: the closed turn's message never stands below it", async () => {
  const t = await wikiThread();
  const page = await openThread(t.id);
  await startTurn("wiki", t.id, "When does it open?");
  await restart(page);
  await noHeartbeat(t.id);
  const ids = await closeAbandonedDiscussTurns(60_000);
  await (await startTurn("wiki", t.id, "And in winter?")).delta("At ");
  await publishAbandonedTurns(ids);
  await sleep(30);
  expect(page.bubbles()).toEqual(["When does it open?", "And in winter?"]);
  expect(page.$(".msg-streaming")!.textContent).toBe("At");
});

test("a turn that came back before it was told, and one in a conversation not in memory, publish nothing", async () => {
  const t = await wikiThread();
  await startTurn("wiki", t.id, "When does it open?");
  __forgetMirroredTurnsForTest();
  await noHeartbeat(t.id);
  const ids = await closeAbandonedDiscussTurns(60_000);
  expect(ids.length).toBe(1);
  const told: string[] = [];
  const stop = chatState.subscribe((e) => told.push(e.type));
  await finishDiscussTurn(ids[0]!, { endState: "done", answer: "At six." });
  await publishAbandonedTurns(ids);
  await getDb()`UPDATE wiki_discuss_turns SET end_state = 'abandoned' WHERE id = ${ids[0]!}`;
  const conv = chatState.getConversation(await conversation())!;
  chatState.clear();
  await publishAbandonedTurns(ids);
  expect(told).toEqual([]);
  expect(conv.messages.length).toBe(1);
  stop();
});
