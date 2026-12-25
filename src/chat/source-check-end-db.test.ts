/**
 * How the line of a running check ends when nobody told the page of the check's
 * end: the served page (`src/test/chat-page.ts`), the real thread reads and
 * tables, a clock the test moves. T is the moment the check's time is up.
 * `source-checks-db.test.ts` has the check itself.
 *
 * Its own process: it mocks the embedding module.
 */
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { SOURCE_CHECK_LIMIT_MS } from "../answer-sources/limits.ts";
import * as checksDb from "../db/answer-source-checks.ts";
import { getDb } from "../db/client.ts";
import { saveMessage } from "../db/messages.ts";
import { BOT, conversation, cutOff, openThread, plainThread, setupChatPage, USER, type Page, type PageOptions } from "../test/chat-page.ts";
import { answerClaims, formatAnswerHtml } from "../web/answer-html.ts";
import { chatState } from "./state.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage(() => ({ answerSources: { tools: ["library_read"] } }));

/** From the answer to T, in seconds: what the check may use, and its result's way here. */
const LIMIT = SOURCE_CHECK_LIMIT_MS / 1000 + 5;
const TEXT = "The desk is open until eight in the evening.";
const CHECKING = "Checking the answer against the wiki …";
const CHECKED = "Checked against the wiki. What has no mark is not checked.";
const FAILED = "Could not check the answer against the wiki.";
const OTHER = "Not checked against the wiki: the answer also uses other sources.";
const NOT = "Not checked against the wiki.";

/** What a thread read gets for an answer; nothing is the server's own. */
let reads: () => ReturnType<NonNullable<PageOptions["answer"]>> = () => undefined;
let threadList: typeof reads = () => undefined;
const down = () => new Response("down", { status: 503 });
const noNetwork = () => Promise.reject(new TypeError("fetch failed"));
let marksRead: ReturnType<typeof spyOn> | undefined;
const marksUnreadable = () => void (marksRead = spyOn(checksDb, "getAnswerSourceMarks").mockRejectedValue(new Error("connection lost")));
beforeEach(() => void (reads = threadList = () => undefined));
afterEach(() => {
  marksRead?.mockRestore();
  marksRead = undefined;
});

const open = (threadId: string) => openThread(threadId, { stoppedClock: true, answer: (c) => (c.url.includes("/messages?thread=") ? reads() : c.url.startsWith(`/chat/threads/${USER}/`) ? threadList() : undefined) });
/** An answer comes live, and its check begins. */
async function answer(page: Page, threadId: string | null): Promise<string> {
  const conv = await conversation();
  const id = await saveMessage({ userId: USER, botName: BOT, role: "assistant", content: TEXT, platform: "web", ...(threadId ? { threadId } : {}) });
  chatState.appendBotMessage(conv, formatAnswerHtml(TEXT, { sourceSlots: true }), threadId, { messageId: id });
  chatState.publishSourceCheck(conv, { messageId: id, state: "running" }, threadId);
  await page.settled();
  return id;
}
type End = "done" | "failed" | "left_out" | "none";
/** The check ends on the server; with `lost`, its event gets no further than the page's door. */
async function end(page: Page, id: string, threadId: string | null, state: End, lost = true): Promise<void> {
  if (state !== "none") {
    const claims = answerClaims(TEXT).map((c, n) => ({ n, text: c.text, mark: "none" }));
    await checksDb.insertAnswerSourceCheck({ messageId: id, questionId: null, earlierId: null, state, reason: state === "left_out" ? "other_source" : state === "failed" ? "model" : null, claims: state === "done" ? claims : null, model: "m", ms: 1, claimsVersion: 1 });
  }
  if (lost) page.holdFrame = (e) => e.type === "source_check";
  chatState.publishSourceCheck(await conversation(), { messageId: id, state: state === "left_out" ? "left-out" : state, marks: state === "done" ? [{ mark: "none" }] : undefined }, threadId);
  page.holdFrame = null;
}
/** Every line on the screen, also in what stands there until a read lands. */
const lines = (page: Page) => page.all("#chatMessages .msg-source-note").map((n) => n.firstChild!.textContent);

/** What the lines say at T, 10 and 60 seconds later, and how many reads went out from T on. */
async function atTheEnd(page: Page, at: Record<number, () => unknown> = {}): Promise<[string, string, string, number]> {
  const before = page.reads().length;
  const seen: Record<number, string> = {};
  let now = -1;
  for (const second of [...new Set([0, 10, 60, ...Object.keys(at).map(Number)])].toSorted((a, b) => a - b)) {
    await page.pass(second - now);
    now = second;
    await at[second]?.();
    await page.settled();
    seen[second] = lines(page).join(" | ");
  }
  return [seen[0]!, seen[10]!, seen[60]!, page.reads().length - before];
}
/** The answer is there, its check has ended in `state` without the page, and T is a second away. */
async function secondBefore(threadId: string, state: End | "running" = "done"): Promise<{ page: Page; id: string }> {
  const page = await open(threadId);
  const id = await answer(page, threadId);
  expect(lines(page)).toEqual([CHECKING]);
  if (state !== "running") await end(page, id, threadId, state);
  await page.pass(LIMIT - 1);
  expect(lines(page)).toEqual([CHECKING]);
  return { page, id };
}

test.each<[string, End | "running", (() => void) | null, [string, string, string, number]]>([
  ["done", "done", null, [CHECKED, CHECKED, CHECKED, 1]],
  ["failed", "failed", null, [FAILED, FAILED, FAILED, 1]],
  ["left out", "left_out", null, [OTHER, OTHER, OTHER, 1]],
  ["still running", "running", null, [FAILED, FAILED, FAILED, 1]],
  ["with no row", "none", null, [NOT, NOT, NOT, 1]],
  ["done, and its marks cannot be read", "done", marksUnreadable, [CHECKING, "", "", 1]],
  ["still running, and the marks cannot be read", "running", marksUnreadable, [CHECKING, "", "", 1]],
  ["done, and one read is refused", "done", () => refuse(1), [CHECKING, CHECKED, CHECKED, 2]],
  ["done, and two reads are refused", "done", () => refuse(2), [CHECKING, CHECKED, CHECKED, 3]],
  ["done, and three reads are refused", "done", () => refuse(3), [CHECKING, "", CHECKED, 4]],
  ["done, and every read is refused", "done", () => refuse(99), [CHECKING, "", "", 4]],
  ["done, and there is no network", "done", () => void (reads = noNetwork), [CHECKING, "", "", 4]],
  ["done, and the reads hang", "done", () => void (reads = () => "hang"), [CHECKING, "", "", 1]],
])("the check is %s, and its event is lost", async (_what, state, reading, want) => {
  const { page } = await secondBefore((await plainThread()).id, state);
  reading?.();
  expect(await atTheEnd(page)).toEqual(want);
});
function refuse(times: number): void {
  reads = () => (times-- > 0 ? down() : undefined);
}

test.each<[string, End | "running", string]>([["done", "done", CHECKED], ["still running", "running", FAILED]])(
  "the last read answers after 20 seconds that the check is %s: the line is gone by then, and comes back with that", async (_what, state, says) => {
    const { page } = await secondBefore((await plainThread()).id, state);
    page.holdReads = true;
    expect(await atTheEnd(page, { 20: () => page.heldReads.shift()!() })).toEqual([CHECKING, "", says, 1]);
  });

test.each([[5, CHECKED], [30, ""]])("the last read hangs, and the event comes %i seconds after the time: it is drawn", async (second, at10) => {
  const thread = await plainThread();
  const { page, id } = await secondBefore(thread.id, "running");
  reads = () => "hang";
  expect(await atTheEnd(page, { [second]: () => end(page, id, thread.id, "done", false) })).toEqual([CHECKING, at10, CHECKED, 1]);
});

test.each<[string, () => void, [string, string, string, number]]>([
  ["fails too", () => {}, [CHECKING, "", "", 1]],
  ["is answered", () => void (reads = () => undefined), [CHECKED, CHECKED, CHECKED, 1]],
])("the thread's first read failed, the answer came live, and the last read %s", async (_what, reading, want) => {
  const thread = await plainThread();
  const page = await open(thread.id);
  reads = down;
  page.pickThread(thread.id);
  await page.settled();
  expect(page.$("#chatMessages .empty-state")!.textContent).toBe("Failed to load messages");
  await end(page, await answer(page, thread.id), thread.id, "done");
  await page.pass(LIMIT - 1);
  expect(lines(page)).toEqual([CHECKING]);
  reading();
  expect(await atTheEnd(page)).toEqual(want);
});

test.each<[string, () => void, string]>([["can be read", () => {}, CHECKED], ["cannot be read", marksUnreadable, ""]])(
  "another thread is open when the time is up: no read for it, and when it is opened the marks %s", async (_what, reading, says) => {
    const [other, thread] = [await plainThread("other"), await plainThread()];
    const { page } = await secondBefore(thread.id);
    page.pickThread(other.id);
    await page.settled();
    expect(await atTheEnd(page)).toEqual(["", "", "", 0]);
    reading();
    page.pickThread(thread.id);
    await page.settled();
    expect([page.bubbles().length, lines(page).join()]).toEqual([1, says]);
  });

test.each([["another thread"], ["the same thread"]])("%s is being opened and its read hangs: the line on the answer still on the screen goes away", async (which) => {
  const [other, thread] = [await plainThread("other"), await plainThread()];
  const { page } = await secondBefore(thread.id);
  reads = () => "hang";
  page.pickThread(which === "another thread" ? other.id : thread.id);
  await page.settled();
  expect(await atTheEnd(page)).toEqual([CHECKING, "", "", 1]);
});

test("the event comes while the thread is opened again: the answer still on the screen says so", async () => {
  const thread = await plainThread();
  const { page, id } = await secondBefore(thread.id, "running");
  page.holdReads = true;
  page.pickThread(thread.id);
  await page.settled();
  await end(page, id, thread.id, "done", false);
  expect(lines(page)).toEqual([CHECKED]);
  page.heldReads.shift()!();
  await page.settled();
  expect([page.bubbles().length, ...lines(page)]).toEqual([1, CHECKED]);
});

test("an answer in no thread: nothing to read, and the line goes away", async () => {
  const page = await open((await plainThread()).id);
  threadList = down;
  page.$(".bot-pill")!.click();
  await page.settled();
  expect(page.all(".thread-item")).toHaveLength(0);
  await answer(page, null);
  await page.pass(LIMIT - 1);
  expect(await atTheEnd(page)).toEqual([CHECKING, "", "", 0]);
});

test("the server forgot the conversation: the last read makes it again and says that the answer is not checked", async () => {
  const { page } = await secondBefore((await plainThread()).id, "none");
  chatState.clear();
  expect(await atTheEnd(page)).toEqual([NOT, NOT, NOT, 2]);
});

test.each([
  ["after a lost connection", "the check runs"], ["after a lost connection", "nothing of it"],
  ["when the thread is opened again", "the check runs"], ["when the thread is opened again", "nothing of it"],
])("a read sent before the time was up, %s, says %s: the one after it decides", async (why, says) => {
  const thread = await plainThread();
  const page = await open(thread.id);
  const id = await answer(page, thread.id);
  await page.pass(LIMIT - 5);
  if (says === "nothing of it") marksUnreadable();
  page.holdReads = true;
  if (why === "after a lost connection") await cutOff(page, async () => {});
  else page.pickThread(thread.id);
  // A new connection comes after 2 seconds.
  await page.pass(3);
  expect([page.reads().length, page.heldReads.length]).toEqual([2, 1]);
  await page.pass(3);
  expect([page.reads().length, ...lines(page)]).toEqual([2, CHECKING]);
  marksRead?.mockRestore();
  await end(page, id, thread.id, "done");
  page.heldReads.shift()!();
  await page.settled();
  // It has landed, and the next one is out.
  expect([page.heldReads.length, ...lines(page)]).toEqual([1, CHECKING]);
  const line = page.$(".msg-source-note");
  page.heldReads.shift()!();
  await page.settled();
  expect(lines(page)).toEqual([CHECKED]);
  // The line was there all the time.
  expect(page.$(".msg-source-note") === line).toBe(true);
});

test("the event is lost, and the read of the new connection has no word of the check: the line waits for the one at the end of the time", async () => {
  const thread = await plainThread();
  const page = await open(thread.id);
  const id = await answer(page, thread.id);
  marksUnreadable();
  await cutOff(page, () => end(page, id, thread.id, "done"));
  await page.pass(LIMIT - 1);
  expect([page.reads().length, ...lines(page)]).toEqual([2, CHECKING]);
  marksRead!.mockRestore();
  expect(await atTheEnd(page)).toEqual([CHECKED, CHECKED, CHECKED, 1]);
});

test("the line is gone, and a later connection's read can tell: it comes back", async () => {
  const { page } = await secondBefore((await plainThread()).id);
  reads = down;
  expect((await atTheEnd(page))[2]).toBe("");
  reads = () => undefined;
  await cutOff(page, async () => {});
  await page.pass(2);
  expect([...lines(page), page.$("#chatMessages .src-slot")!.dataset.sign]).toEqual([CHECKED, "?"]);
});

test.each<[string, boolean, [string, string, string]]>([
  ["comes 3 seconds later", true, [CHECKING, CHECKED, CHECKED]],
  ["does not come", false, [CHECKING, "", ""]],
])("the tab sleeps for an hour, wakes with no network, and the connection %s", async (_what, comes, want) => {
  const { page } = await secondBefore((await plainThread()).id);
  reads = noNetwork;
  page.serverUp = false;
  await page.wake(3600);
  page.drop();
  const says = [lines(page).join()];
  await page.pass(3);
  if (comes) {
    reads = () => undefined;
    page.serverUp = true;
  }
  await page.pass(7);
  says.push(lines(page).join());
  await page.pass(50);
  says.push(lines(page).join());
  expect(says).toEqual(want);
});

test("the event that the check runs comes after the time was up: that is no word of its end", async () => {
  const thread = await plainThread();
  const page = await open(thread.id);
  page.holdFrame = (e) => e.type === "source_check";
  await answer(page, thread.id);
  page.holdFrame = null;
  // The page knows of the check from a read.
  page.pickThread(thread.id);
  await page.settled();
  expect(lines(page)).toEqual([CHECKING]);
  reads = down;
  await page.pass(LIMIT - 1);
  expect(await atTheEnd(page, { 1: () => page.heldFrames.shift()!() })).toEqual([CHECKING, "", "", 4]);
});

test("two answers are checked at the same time: each line ends by itself", async () => {
  const thread = await plainThread();
  const page = await open(thread.id);
  const first = await answer(page, thread.id);
  await page.pass(5);
  const second = await answer(page, thread.id);
  await end(page, first, thread.id, "done");
  await page.pass(LIMIT - 6);
  reads = () => "hang";
  const both = `${CHECKING} | ${CHECKING}`;
  expect(await atTheEnd(page, { 12: () => end(page, second, thread.id, "failed", false) })).toEqual([both, CHECKING, FAILED, 2]);
});

test("the answer is deleted while it is checked, and its event is lost: the line goes away", async () => {
  const { page } = await secondBefore((await plainThread()).id, "none");
  await getDb()`DELETE FROM messages`;
  expect(await atTheEnd(page)).toEqual([CHECKING, "", "", 1]);
});
