/**
 * The checks' own queue: full, slow, beside the memory readings and at a
 * shutdown; and what the log says when the database fails (`src/test/checked-chat.ts`).
 *
 * Its own process: it mocks the embedding module.
 */
import { expect, mock, spyOn, test } from "bun:test";
import type { Hono } from "hono";
import { runTrackedExtraction, waitForPendingExtractions } from "../ai/extraction-tracker.ts";
import { sourceCheckQueue } from "../core/source-check.ts";
import * as checksDb from "../db/answer-source-checks.ts";
import { cleanupOldMessages } from "../db/chat-text-retention.ts";
import { getDb } from "../db/client.ts";
import * as messagesDb from "../db/messages.ts";
import { BOT, openThread, plainThread, sleep, until, USER } from "../test/chat-page.ts";
import { answerRows, ask, captureLog, chatApp, checks, checksOver, ended, hold, model, read, rows, setupCheckedChat, shows, states } from "../test/checked-chat.ts";
import { LOANS, ROOMS } from "../test/library-wiki.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupCheckedChat();

test("a full queue: stored and shown as failed, and the answer came as always", async () => {
  const thread = await plainThread();
  const page = await openThread(thread.id);
  const { promise, resolve } = Promise.withResolvers<void>();
  while (sourceCheckQueue.run(() => promise));
  try {
    expect(sourceCheckQueue.stats()).toEqual({ active: 4, queued: 20 });
    await ask(LOANS.question, thread.id);
    await shows(page, "failed");
    expect(states()).toEqual(["running", "failed"]);
    expect(await rows()).toMatchObject([{ state: "failed", reason: "queue", claims: null }]);
    expect((await read(thread.id)).at(-1)!.sourceCheck).toEqual({ state: "failed", reason: "queue" });
    expect(model.requests.map((r) => r.kind)).toEqual(["answer", "answer"]);
  } finally {
    resolve();
  }
});

test.each([
  ["a little left: that is all it gets", 119_500, 1],
  ["nothing left: the model is not asked", 120_000, 0],
])("a check that waited for its turn, with %s", async (_what, waited, asked) => {
  const thread = await plainThread();
  const others = Promise.withResolvers<void>();
  while (sourceCheckQueue.stats().active < 4) sourceCheckQueue.run(() => others.promise);
  hold("places");
  await ask(LOANS.question, thread.id);
  await until("the check waits", () => states().length === 1 && sourceCheckQueue.stats().queued === 1);
  const now = performance.now.bind(performance);
  const clock = spyOn(performance, "now").mockImplementation(() => now() + waited);
  try {
    others.resolve();
    await ended();
    expect(await rows()).toMatchObject([{ state: "failed", reason: "time_up", claims: null }]);
    expect(model.requests.filter((r) => r.kind !== "answer")).toHaveLength(asked);
    // The admins' median leaves a check with 0 ms out.
    if (!asked) expect((await rows())[0]!.ms).toBe(0);
  } finally {
    clock.mockRestore();
  }
});

/** Four checks that wait for the model, so the next one waits for its turn. */
async function fourChecks(): Promise<{ release: () => void }> {
  const release = hold("places");
  const thread = await plainThread("busy");
  for (let n = 1; n <= 4; n++) {
    await ask(LOANS.question, thread.id);
    await until(`${n} checks run`, () => placesAsked().length === n);
  }
  return { release };
}
const placesAsked = () => model.requests.filter((r) => r.kind === "places");

test("four checks at work: a memory reading runs at once", async () => {
  await fourChecks();
  let read = false;
  runTrackedExtraction(async () => void (read = true));
  await sleep(30);
  expect(read).toBe(true);
});

test("four checks at work: a shutdown's wait for the memory readings is over at once", async () => {
  await fourChecks();
  const from = performance.now();
  await waitForPendingExtractions(2_000);
  expect(performance.now() - from).toBeLessThan(500);
});

test.each([
  ["with its thread", (threadId: string, app: Hono) => app.request(`/chat/threads/${threadId}`, { method: "DELETE" })],
  ["by the 90-day delete", async (threadId: string) => {
    await getDb()`UPDATE messages SET created_at = now() - interval '91 days' WHERE thread_id = ${threadId}`;
    await cleanupOldMessages(90);
  }],
  ["alone", (threadId: string) => getDb()`DELETE FROM messages WHERE thread_id = ${threadId} AND role = 'assistant'`],
])("an answer deleted %s while its check waits for its turn: the model gets nothing of it", async (_what, remove) => {
  const { release } = await fourChecks();
  const thread = await plainThread("gone");
  await ask(ROOMS.question, thread.id);
  await until("the fifth check waits", () => states().length === 5);
  await remove(thread.id, await chatApp());
  expect(await answerRows(thread.id)).toHaveLength(0);
  release();
  await ended(5);
  expect(model.requests.filter((r) => r.kind !== "answer" && r.prompt.includes(ROOMS.question))).toEqual([]);
  expect(checks().filter((e) => e.threadId === thread.id).map((e) => e.state)).toEqual(["running", "none"]);
  expect(await rows()).toHaveLength(4);
});

/** The database fails in `where` while an answer is checked; the message of a failure can quote a row. */
async function databaseFails(where: "lookup" | "write", code?: string): Promise<{ lines: unknown[]; text: string }> {
  const err = Object.assign(new Error('Failing row contains "Three weeks is the limit for a book"'), code ? { code } : {});
  const failing = where === "lookup" ? spyOn(messagesDb, "getMessageById").mockRejectedValue(err) : spyOn(checksDb, "insertAnswerSourceCheck").mockRejectedValue(err);
  const errors = await captureLog("error");
  try {
    await ask(LOANS.question, (await plainThread()).id);
    await ended();
    await checksOver();
    const { messageId } = checks()[0]!;
    expect(errors.map((e) => [e.properties.botName, e.properties.userId, e.properties.messageId])).toEqual([[BOT, USER, messageId]]);
    return { lines: errors.map((e) => [e.rawMessage, e.properties.code]), text: JSON.stringify(errors) };
  } finally {
    failing.mockRestore();
  }
}

test.each([["57P01", "57P01"], ["no code", "unknown"]])("the answer cannot be looked up when the check's turn comes (%s): the model is not asked, the answer reads as not checked, and the log has the code only", async (code, named) => {
  const { lines, text } = await databaseFails("lookup", code === "no code" ? undefined : code);
  expect(states()).toEqual(["running", "none"]);
  expect(model.requests.filter((r) => r.kind !== "answer")).toEqual([]);
  expect(await rows()).toHaveLength(0);
  expect(lines).toEqual([["Source check not made, its answer could not be looked up: {code}", named]]);
  expect(text).not.toContain("Three weeks");
});

test("the result cannot be written: the log has the code only", async () => {
  const { lines, text } = await databaseFails("write", "23514");
  expect(states()).toEqual(["running", "none"]);
  expect(lines).toEqual([["Source check not stored: {code}", "23514"]]);
  expect(text).not.toContain("Three weeks");
});

// Last: a stopped queue stays stopped.
test("a shutdown: the check that waits never starts, a new answer is not checked, and a result that comes too late leaves no error in the log", async () => {
  const errors = await captureLog("error");
  const stored = spyOn(checksDb, "insertAnswerSourceCheck").mockRejectedValue(Object.assign(new Error("closed"), { code: "CONNECTION_ENDED" }));
  try {
    const { release } = await fourChecks();
    const thread = await plainThread("late");
    await ask(ROOMS.question, thread.id);
    await until("the fifth check waits", () => sourceCheckQueue.stats().queued === 1);
    sourceCheckQueue.stop();
    release();
    await until("the four have ended", () => sourceCheckQueue.stats().active === 0);
    expect(stored).toHaveBeenCalledTimes(4);
    expect(placesAsked()).toHaveLength(4);

    await ask(ROOMS.question, thread.id);
    await ended(5);
    expect(states().slice(5)).toEqual(["none", "none", "none", "none", "none"]);
    expect(placesAsked()).toHaveLength(4);
    expect(stored).toHaveBeenCalledTimes(4);
    expect(errors.map((e) => e.rawMessage)).toEqual([]);
  } finally {
    stored.mockRestore();
  }
});
