/**
 * A page of /chat that shows a running answer shows all of it, however it came to
 * the turn (`page-catch-up-db.test.ts` has the ends of turns).
 *
 * Its own process: it mocks the embedding module.
 */
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import { chatState } from "./state.ts";
import { BOT, USER, bot, conversation, cutOff, newestTurn, openPage, openThread, order, plainThread, setupChatPage, sleep, startTurn, until, wikiThread, type Page, type Turn } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

describe("a page that shows a running answer shows all of it", () => {
  const written = (page: Page) => page.all(".msg-streaming").map((b) => b.textContent!.trim());
  const shows = (page: Page, text: string) => until(`the page shows «${text}», not «${written(page).join(" | ")}»`, () => written(page).join(" | ") === text);
  // A page makes the conversation when it opens; here the turn is there first.
  beforeEach(async () => void (await chatState.findOrCreateBotConversation({ botName: BOT, userId: USER })));

  for (const kind of ["chat", "wiki"] as const) {
    /** Each way a page comes to a turn that has already written, with what was written before the page was there. */
    const WAYS: Record<string, (threadId: string, ask: () => Promise<Turn>) => Promise<{ page: Page; turn: Turn }>> = {
      "it opens in the middle": async (threadId, ask) => {
        const turn = await ask();
        await turn.delta("One ");
        await turn.delta("two ");
        return { page: await openThread(threadId), turn };
      },
      "its connection comes back": async (threadId, ask) => {
        const page = await openThread(threadId);
        const turn = await ask();
        await turn.delta("One ");
        const n = page.landed;
        await cutOff(page, () => turn.delta("two "));
        await until("the catch-up", () => page.landed > n);
        return { page, turn };
      },
      "its connection comes back and no read lands": async (threadId, ask) => {
        let fails = false;
        const page = await openThread(threadId, { answer: (c) => (fails && c.url.includes("/messages?thread=") ? new Response("no", { status: 502 }) : undefined) });
        const turn = await ask();
        await turn.delta("One ");
        fails = true;
        const n = page.landed;
        await cutOff(page, () => turn.delta("two "));
        await until("the failed read", () => page.landed > n);
        return { page, turn };
      },
      "the reader opens the thread": async (threadId, ask) => {
        const page = await openThread((await plainThread("elsewhere")).id);
        await until("both are listed", () => page.all(".thread-item").length === 2);
        const turn = await ask();
        await turn.delta("One ");
        await turn.delta("two ");
        expect(written(page)).toEqual([]);
        page.pickThread(threadId);
        await until("it is open", () => page.reads().length === 2 && page.landed === 2 && page.all("[data-stale]").length === 0);
        return { page, turn };
      },
    };
    for (const [way, come] of Object.entries(WAYS)) {
      if (kind === "wiki" && way.endsWith("no read lands")) continue; // no read, so nothing says that its turn runs
      test(`${kind}: ${way}`, async () => {
        const t = await (kind === "chat" ? plainThread() : wikiThread());
        const { page, turn } = await come(t.id, () => startTurn(kind, t.id, "How many?"));
        await shows(page, "One two");
        await turn.delta("three ");
        await shows(page, "One two three");
        await turn.end("four.");
        await until("the answer", () => page.bubbles().at(-1)!.includes("four."));
        await sleep(30);
        expect([page.bubbles().filter((b) => b.includes("four.")).length, written(page)]).toEqual([1, []]);
      });
    }
  }

  test("two turns at once: each text under its own question, and the first to end takes its own", async () => {
    const t = await plainThread();
    const [one, two] = [await startTurn("chat", t.id, "One?"), await startTurn("chat", t.id, "Two?")];
    await one.delta("Text of one");
    await two.delta("Text of two");
    const page = await openThread(t.id);
    await shows(page, "Text of one | Text of two");
    expect(order(page)).toEqual(["One?", "~Text of one", "Two?", "~Text of two"]);
    await one.end(".");
    await until("the first answer", () => page.bubbles().length === 3);
    expect(written(page)).toEqual(["Text of two"]);
    await two.end(".");
  });

  test("a tool call in the gap: its text is an earlier one, and what comes after it stands alone", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const turn = await startTurn("chat", t.id, "How many?");
    await turn.delta("Let me lo");
    const [conv, id] = [await conversation(), await newestTurn(t.id)];
    const n = page.landed;
    await cutOff(page, async () => {
      await turn.delta("ok.");
      chatState.publishStreamClear(conv, t.id, id);
      chatState.publishToolStatus(conv, "Counting", t.id, "count", "Count", id);
    });
    await until("the catch-up", () => page.landed > n && order(page).at(-1) === "(dots)");
    expect(order(page)).toEqual(["How many?", "(dots)"]);
    await turn.delta("Four");
    await shows(page, "Four");
    expect(order(page)).toEqual(["How many?", "~Four"]);
    await turn.end(".");
  });

  test("its copy keeps no text of a turn that has answered, or ended without an answer", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const conv = await conversation();
    for (const [id, end] of [["q1", () => chatState.appendBotMessage(conv, "Four.", t.id, { turnId: "q1" })], ["q2", () => chatState.setStatus(conv, "", t.id, "q2")]] as const) {
      chatState.setStatus(conv, "Writing", t.id, id);
      chatState.publishTextDelta(conv, "One", t.id, id);
      expect(page.keptText()).toEqual(["One"]);
      end();
      expect(page.keptText()).toEqual([]);
    }
  });

  test("what a wiki turn that ended with no answer left behind is not drawn", async () => {
    const t = await wikiThread();
    const turn = await startTurn("wiki", t.id, "How many?");
    await turn.delta("One ");
    await getDb()`UPDATE wiki_discuss_turns SET end_state = 'error', finished_at = now() WHERE thread_id = ${t.id}`;
    expect(written(await openThread(t.id))).toEqual([]);
  });

  test("an answer over HTTP that is older than what the socket has told brings no old text back", async () => {
    const t = await plainThread();
    const turn = await startTurn("chat", t.id, "How many?");
    await turn.delta("One ");
    const page = await openPage({ storage: { "muninn-selected-bot": BOT }, serverDown: true });
    page.holdAnswer = (c) => c.method === "POST" && c.url === "/chat/conversations";
    await until("the page asks for its conversation", () => page.heldAnswers.length === 1);
    page.serverUp = true;
    await until("connected", () => page.sockets.at(-1)!.open);
    chatState.publishStreamClear(await conversation(), t.id, await newestTurn(t.id));
    page.heldAnswers[0]!();
    await until("the thread is read", () => page.landed > 0 && page.bubbles().includes("How many?"));
    await sleep(30);
    expect(written(page)).toEqual([]);
    await turn.delta("Two");
    await shows(page, "Two");
    await turn.end(".");
  });
});
