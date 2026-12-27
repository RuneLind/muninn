/**
 * Reads of the /chat page that fail, are slow or never answer after a lost
 * connection, and the notices about them (`page-catch-up-db.test.ts`).
 *
 * Its own process: it mocks the embedding module.
 */
import { expect, mock, test } from "bun:test";
import { chatState } from "./state.ts";
import { conversation, openThread, plainThread, setupChatPage, sleep, startTurn, until } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

test("a connection that keeps dropping while the read is slow has one read out, then sends the one it owes", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  const before = page.reads().length;
  page.holdReads = true;
  for (let i = 0; i < 4; i++) {
    page.drop();
    await page.reconnected(page.sockets.length + 1);
    await sleep(10);
  }
  expect(page.reads().length).toBe(before + 1);
  page.holdReads = false;
  page.heldReads[0]!();
  await until("the owed read", () => page.reads().length === before + 2);
  await sleep(40);
  expect(page.reads().length).toBe(before + 2);
});

test("a catch-up read that fails is tried again; when it keeps failing the page says what is missing", async () => {
  const t = await plainThread();
  let failures = 0;
  const page = await openThread(t.id, { answer: (c) => (failures > 0 && c.url.includes("/messages?thread=") ? (failures--, new Response("no", { status: 502 })) : undefined) });
  await (await startTurn("chat", t.id, "One")).end("First.");
  await until("live", () => page.bubbles().length === 2);
  const gap = async (question: string, answer: string, fails: number) => {
    const turn = await startTurn("chat", t.id, question);
    page.serverUp = false;
    page.drop();
    await turn.end(answer);
    failures = fails;
    page.serverUp = true;
  };
  await gap("Two", "Second.", 2);
  await until("the second answer", () => page.bubbles().length === 4);
  expect(!!page.$("#chatTransientError")).toBe(false);
  await gap("Three", "Third.", 4);
  await until("the notice", () => page.$("#chatTransientError") !== null);
  expect(page.thinking()).toBe(false);
  page.drop();
  await until("the third answer", () => page.bubbles().length === 6);
  expect(!!page.$("#chatTransientError")).toBe(false);
  // Only the page's own notice goes with a good read.
  await gap("Four", "Fourth.", 4);
  await until("the notice", () => page.$("#chatTransientError") !== null);
  chatState.publishTransientError(await conversation(), "Something else.", t.id);
  await until("the new one", () => page.$("#chatTransientError")!.textContent === "Something else.");
  page.drop();
  await until("the fourth answer", () => page.bubbles().length === 8);
  expect(page.$("#chatTransientError")!.textContent).toBe("Something else.");
});

test("each connection that comes back has its own four tries", async () => {
  const t = await plainThread();
  let failing = false;
  const page = await openThread(t.id, { answer: (c) => (failing && c.url.includes("/messages?thread=") ? new Response("no", { status: 502 }) : undefined) });
  failing = true;
  for (let outage = 1; outage <= 2; outage++) {
    const n = page.reads().length;
    page.drop();
    await until("the fourth try", () => page.reads().length === n + 4);
    await sleep(120);
    expect(page.reads().length).toBe(n + 4);
  }
});

for (const by of ["the thread is opened", "the page catches up"] as const) {
  test(`a new error notice survives the read that is out while ${by}, also in place of an older one`, async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const conv = await conversation();
    const notice = () => page.$("#chatTransientError")?.textContent;
    chatState.publishTransientError(conv, "The older one.", t.id);
    await until("the older one", () => notice() === "The older one.");
    page.holdReads = true;
    if (by === "the thread is opened") page.pickThread(t.id);
    else page.drop();
    await until("the read is out", () => page.heldReads.length === 1 && page.sockets.at(-1)!.open);
    chatState.publishTransientError(conv, "The new one.", t.id);
    await until("the new one", () => notice() === "The new one.");
    page.heldReads[0]!();
    await sleep(30);
    expect(notice()).toBe("The new one.");
  });
}

test("a read the lost connection took with it is given up after a minute, and the next one is sent", async () => {
  const t = await plainThread();
  let hangs = 0;
  const page = await openThread(t.id, { answer: (c) => (hangs > 0 && c.url.includes("/messages?thread=") ? (hangs--, "hang") : undefined) });
  hangs = 1;
  const turn = await startTurn("chat", t.id, "One?");
  page.serverUp = false;
  page.drop();
  await turn.end("First.");
  page.serverUp = true;
  await until("the answer", () => page.bubbles().length === 2);
  expect(page.limits).toEqual([60_000]);
});
