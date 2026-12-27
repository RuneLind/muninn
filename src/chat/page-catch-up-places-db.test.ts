/**
 * What a catch-up of the /chat page after a lost connection leaves alone, where it
 * puts a missed message, and the inspector after it (`page-catch-up-db.test.ts`).
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import { chatState } from "./state.ts";
import { BOT, USER, bot, conversation, modelTurns, openThread, order, plainThread, setupChatPage, sleep, startTurn, stored, until, type Page } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

/** The page is cut off; what `gap` does reaches it by the catch-up read only, which is held. */
async function missed(page: Page, gap: () => Promise<void>): Promise<() => Promise<void>> {
  page.serverUp = false;
  page.drop();
  await gap();
  page.holdReads = true;
  page.serverUp = true;
  const n = page.heldReads.length;
  await until("the catch-up read is held", () => page.heldReads.length > n);
  page.holdReads = false;
  return async () => { page.heldReads.at(-1)!(); await sleep(30); };
}

describe("a catch-up leaves alone", () => {
  test("a draft in the box, the thread the reader is in, and a thread they have left", async () => {
    const [left, here] = [await plainThread("left"), await plainThread("here")];
    const page = await openThread(left.id);
    const turn = await startTurn("chat", left.id, "For the left one");
    page.serverUp = false;
    page.drop();
    await turn.end("LEFT-ANSWER");
    page.holdReads = true;
    page.serverUp = true;
    await until("the catch-up read is held", () => page.heldReads.length === 1);
    page.holdReads = false;
    page.pickThread(here.id);
    page.box().value = "half a thought";
    await sleep(20);
    page.heldReads[0]!();
    await sleep(30);
    expect(page.$(".thread-item.active")!.dataset.id).toBe(here.id);
    expect(page.$("#chatMessages")!.textContent).not.toContain("LEFT-ANSWER");
    page.drop();
    await until("again", () => page.sockets.at(-1)!.open);
    await sleep(30);
    expect(page.box().value).toBe("half a thought");
    expect(page.$(".thread-item.active")!.dataset.id).toBe(here.id);
  });

  test("a pending spec review; and a spec that landed in the gap opens the review", async () => {
    const t = await plainThread("research");
    await getDb()`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, created_at) VALUES
      (${USER}, ${BOT}, 'user', ${"<!-- research:jira -->\n# TEST-1 A task"}, 'web', ${t.id}, now() - interval '2 minutes'),
      (${USER}, ${BOT}, 'assistant', 'The analysis', 'web', ${t.id}, now() - interval '1 minute')`;
    (bot as { prompts?: Record<string, string> }).prompts = { specDomain: "Draft the domain spec" };
    const page = await openThread(t.id);
    await until("the buttons", () => page.all(".research-actions button").some((b) => b.textContent!.includes("Generate Spec")));
    (page.all(".research-actions button").find((b) => b.textContent!.includes("Generate Spec")) as unknown as { onclick: () => void }).onclick();
    await until("the turn", () => modelTurns.length === 1);
    page.serverUp = false;
    page.drop();
    modelTurns[0]!.say("The spec");
    modelTurns[0]!.end();
    await until("stored", async () => (await stored(t.id, "assistant")) === 2);
    page.serverUp = true;
    const review = () => page.all(".research-actions button").some((b) => b.textContent!.includes("Approve Spec"));
    await until("the review", review);
    const sockets = page.sockets.length;
    page.drop();
    await page.reconnected(sockets + 1);
    await sleep(50);
    expect(review()).toBe(true);
  });
});

describe("a missing message goes where the read has it", () => {
  test("a question missed in the gap stands above what its running turn already shows", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    await (await startTurn("chat", t.id, "One?")).end("First.");
    let turn!: Awaited<ReturnType<typeof startTurn>>;
    const land = await missed(page, async () => { turn = await startTurn("chat", t.id, "Two?"); });
    const conv = await conversation();
    const id = Object.keys(chatState.getConversation(conv)!.threadStatus![t.id]!)[0]!;
    chatState.publishToolStatus(conv, "Searching", t.id, "search", "Search", id);
    chatState.publishTextDelta(conv, "Let me look. ", t.id, id);
    chatState.publishStreamClear(conv, t.id, id);
    chatState.publishToolStatus(conv, "Reading", t.id, "read", "Read", id);
    chatState.publishTextDelta(conv, "Found", t.id, id);
    chatState.setStatus(conv, "Writing", t.id, id);
    await sleep(20);
    await land();
    expect(order(page)).toEqual(["One?", "First.", "Two?", "(tools)", "Let me look.", "(tools)", "~Found"]);
    await turn.end("Second.");
    await until("the answer", () => page.bubbles().length === 4);
    expect(order(page)).toEqual(["One?", "First.", "Two?", "(tools)", "(tools)", expect.stringContaining("Second.")]);
  });

  test("a missed answer ends its own turn's view; the text of the turn after it stays", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const first = await startTurn("chat", t.id, "One?");
    await first.delta("Half of ");
    let second!: Awaited<ReturnType<typeof startTurn>>;
    const land = await missed(page, async () => {
      await first.end("one.");
      second = await startTurn("chat", t.id, "Two?");
    });
    await second.delta("Text of ");
    await land();
    expect(order(page)).toEqual(["One?", "Half of one.", "Two?", "~Text of"]);
    await second.end("two.");
    await until("the answer", () => page.bubbles().length === 4);
    expect(order(page)).toEqual(["One?", "Half of one.", "Two?", "Text of two."]);
  });
});

test("messages that came live in another order than the server stored them take the server's after a catch-up", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  const rows = await getDb()`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, created_at) VALUES
    (${USER}, ${BOT}, 'assistant', 'Stored first', 'web', ${t.id}, now() - interval '2 minutes'),
    (${USER}, ${BOT}, 'assistant', 'Stored last', 'web', ${t.id}, now() - interval '1 minute') RETURNING id, content`;
  const conv = await conversation();
  for (const r of [rows[1]!, rows[0]!]) chatState.appendBotMessage(conv, r.content, t.id, { messageId: r.id });
  await until("live", () => page.bubbles().length === 2);
  expect(page.bubbles()).toEqual(["Stored last", "Stored first"]);
  page.drop();
  await until("the server's order", () => page.bubbles()[0] === "Stored first");
  expect(page.bubbles()).toEqual(["Stored first", "Stored last"]);
});

test("the inspector and the thread's count follow a catch-up, and an event that comes after it counts once", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  const count = () => page.$(`.thread-item[data-id="${t.id}"]`)!.textContent!.match(/(\d+) msg/)?.[1];
  const turn = await startTurn("chat", t.id, "One?");
  const conv = await conversation();
  chatState.publishToolStatus(conv, "Reading", t.id, "read_harbour", "read_harbour", "x");
  await until("the live tool", () => page.$("#inspectorContent")!.textContent!.includes("read_harbour"));
  expect(count()).toBe("1");
  const land = await missed(page, () => turn.end("First."));
  await land();
  expect(page.$("#inspectorStatus")!.textContent).toBe("idle");
  expect(page.$("#inspectorContent")!.textContent).not.toContain("read_harbour");
  expect(count()).toBe("2");
  chatState.addMessage(conv, chatState.getConversation(conv)!.messages.at(-1)!);
  await sleep(20);
  expect(page.bubbles().length).toBe(2);
  expect(count()).toBe("2");
});

test("the inspector's live tools are the running turn's, also when it began in the gap", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  const inspector = () => page.$("#inspectorContent")!.textContent!;
  const one = await startTurn("chat", t.id, "One?");
  const conv = await conversation();
  chatState.publishToolStatus(conv, "Reading", t.id, "read_harbour", "read_harbour", "x");
  await until("the first tool", () => inspector().includes("read_harbour"));
  const land = await missed(page, async () => { await one.end("First."); await startTurn("chat", t.id, "Two?"); });
  await land();
  chatState.publishToolStatus(conv, "Reading", t.id, "read_tide", "read_tide", "y");
  await until("the second tool", () => inspector().includes("read_tide"));
  expect(inspector()).not.toContain("read_harbour");
});

test("the inspector's last response is the one missed, not the one before it", async () => {
  const t = await plainThread();
  let last = 0;
  const page = await openThread(t.id, { answer: (c) => (c.url.startsWith("/chat/context-usage/") ? Response.json(last ? { messageId: `answer ${last}`, inputTokens: 10, outputTokens: last } : {}) : undefined) });
  const output = () => page.$("#insLastResponse")!.textContent!.match(/Output(\d+)/)?.[1];
  const turn = await startTurn("chat", t.id, "One?");
  chatState.publishResponseMeta(await conversation(), { threadId: t.id, messageId: "answer 111", inputTokens: 10, outputTokens: 111, durationMs: 5, costUsd: 0, model: "m", numTurns: 1 });
  await until("the live one", () => output() === "111");
  last = 222;
  const land = await missed(page, () => turn.end("First."));
  await land();
  await until("the missed one", () => output() === "222");
});
