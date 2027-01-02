/**
 * What the reader of /chat sees after a lost connection, in the served page
 * (`src/test/chat-page.ts`): the answer of a turn it cut into. Its neighbours:
 * `page-catch-up-places-db` (what it leaves alone, and where a missed message
 * goes), `page-catch-up-fails-db` (reads that fail, hang or cross) and
 * `page-running-answer-db` (a running answer, whole). `page-live-db.test.ts` has a
 * read and a live message that cross, `thread-read-merge.test.ts` the merge itself.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import { chatState } from "./state.ts";
import { BOT, USER, bot, conversation, cutOff, openPage, openThread, plainThread, setupChatPage, sleep, startTurn, stored, until, wikiThread, type Page } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

for (const kind of ["chat", "wiki"] as const) {
  const thread = () => (kind === "chat" ? plainThread() : wikiThread());

  describe(`a ${kind} thread`, () => {
    test("the connection drops during a turn and the turn ends: the answer is there once, and nothing says Thinking", async () => {
      const t = await thread();
      const page = await openThread(t.id);
      const turn = await startTurn(kind, t.id, "When does it open?");
      await turn.delta("At ");
      page.serverUp = false;
      page.drop();
      await turn.end("At six.");
      page.serverUp = true;
      await until("connected again", () => page.sockets.at(-1)!.open);
      await until("the answer", () => page.bubbles().length === 2);
      await sleep(30);
      expect(page.bubbles()).toEqual(["When does it open?", expect.stringContaining("At six.")]);
      expect(page.thinking()).toBe(false);
      expect(!!page.$(".msg-streaming")).toBe(false);
      expect(page.all(".msg-bot .msg-feedback").length).toBe(1);
    });

    test("the connection drops and comes back while the turn runs: the answer comes once", async () => {
      const t = await thread();
      const page = await openThread(t.id);
      const turn = await startTurn(kind, t.id, "When does it open?");
      await turn.delta("At ");
      page.drop();
      await page.reconnected(2);
      await sleep(30);
      expect(page.thinking()).toBe(kind === "chat");
      await turn.delta("half ");
      expect(page.$(".msg-streaming")!.textContent).toBe("At half");
      await turn.end("At six.");
      await until("the answer", () => page.bubbles().length === 2);
      await sleep(30);
      expect(page.bubbles().length).toBe(2);
      expect(!!page.$(".msg-streaming")).toBe(false);
      expect(page.thinking()).toBe(false);
    });

    for (const by of ["opening the thread", "a reconnect"] as const) {
      /** The page with a turn running on the thread, and a read of the thread about to start. */
      const readStarts = async (page: Page, threadId: string) => {
        const n = page.reads().length;
        if (by === "opening the thread") page.pickThread(threadId);
        else {
          page.drop();
          await page.reconnected(page.sockets.length + 1);
        }
        await until("the read is sent", () => page.reads().length > n);
      };

      test(`${by}: a read taken before the answer was stored lands after it: the answer stays, once`, async () => {
        const t = await thread();
        const page = await openThread(t.id);
        const turn = await startTurn(kind, t.id, "When does it open?");
        page.holdReads = true;
        await readStarts(page, t.id);
        await until("the read is held", () => page.heldReads.length === 1);
        page.holdReads = false;
        await turn.end("At six.");
        await until("the live answer", () => page.bubbles().at(-1)!.includes("At six."));
        page.heldReads[0]!();
        await sleep(50);
        expect(page.bubbles()).toEqual(["When does it open?", expect.stringContaining("At six.")]);
        expect(page.thinking()).toBe(false);
      });

      test(`${by}: a read that holds the answer lands before the live event: the answer is there once`, async () => {
        const t = await thread();
        const page = await openThread(t.id);
        const turn = await startTurn(kind, t.id, "When does it open?");
        page.holdFrame = (e) => e.type === "message" || (page.heldFrames.length > 0 && e.type !== "snapshot");
        await turn.end("At six.");
        await until("the live answer is held", () => page.heldFrames.length > 0);
        const n = page.reads().length;
        const convId = await chatState.botConversationId(USER, BOT);
        if (by === "opening the thread") page.pickThread(t.id);
        else {
          const late = chatState.getConversation(convId)!.messages.at(-1)!;
          page.heldFrames = [];
          page.holdFrame = null;
          page.drop();
          await page.reconnected(2);
          await until("the catch-up drew it", () => page.bubbles().length === 2);
          // The new connection was up before the event was published.
          page.heldFrames = [() => chatState.addMessage(convId, late)];
        }
        await until("a read", () => page.reads().length > n);
        await until("the read drew it", () => page.bubbles().length === 2);
        page.holdFrame = null;
        for (const f of page.heldFrames) f();
        await sleep(30);
        expect(page.bubbles()).toEqual(["When does it open?", expect.stringContaining("At six.")]);
        expect(page.thinking()).toBe(false);
      });
    }
  });
}

test("two equal messages that were sent twice both stay, live and after a reconnect", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  for (let i = 0; i < 2; i++) await (await startTurn("chat", t.id, "Again?")).end("Yes.");
  await until("both live", () => page.bubbles().length === 4);
  page.drop();
  await page.reconnected(2);
  await until("the catch-up read", () => page.reads().length === 2);
  await sleep(30);
  expect(page.bubbles()).toEqual(["Again?", "Yes.", "Again?", "Yes."]);
});

test("an answer whose controls were lost with the connection gets them from the read", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  page.holdFrame = (e) => e.type === "response_meta";
  await (await startTurn("chat", t.id, "One?")).end("First.");
  await until("the meta is on its way", () => page.heldFrames.length === 1 && page.bubbles().length === 2);
  expect(page.all(".msg-bot .msg-feedback").length).toBe(0);
  page.drop();
  await until("the controls", () => page.all(".msg-bot .msg-feedback").length === 1);
});

test("a wiki turn that ends without an answer in the gap leaves no half answer", async () => {
  const t = await wikiThread();
  const page = await openThread(t.id);
  const turn = await startTurn("wiki", t.id, "When does it open?");
  await turn.delta("At ");
  expect(!!page.$(".msg-streaming")).toBe(true);
  // The page reads the thread once after the gap, so the turn has to be over before it connects again.
  await cutOff(page, () => getDb()`UPDATE wiki_discuss_turns SET end_state = 'error', finished_at = now() WHERE thread_id = ${t.id}`);
  await until("the half answer is gone", () => page.$(".msg-streaming") === null);
  expect(page.bubbles()).toEqual(["When does it open?"]);
});

test("a turn that ends before the page's first socket opens leaves no Thinking", async () => {
  const t = await plainThread();
  await openThread(t.id); // another tab: the server knows the conversation
  const turn = await startTurn("chat", t.id, "One?");
  const page = await openPage({ storage: { "muninn-selected-bot": BOT }, serverDown: true });
  await until("the thread is read", () => page.bubbles().length === 1 && page.thinking());
  await turn.end("First.");
  page.serverUp = true;
  await until("the answer", () => page.bubbles().length === 2);
  expect(page.thinking()).toBe(false);
});
