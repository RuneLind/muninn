/**
 * As `source-check-end-db.test.ts`, on a page that opens a thread, never read
 * it, loses its connection, sleeps or has two checks when the time is up.
 *
 * Its own process: it mocks the embedding module.
 */
import { expect, mock, test } from "bun:test";
import { cutOff, plainThread } from "../test/chat-page.ts";
import { answer, atTheEnd, CHECKED, CHECKING, down, end, FAILED, LIMIT, lines, marksReadable, marksUnreadable, noNetwork, open, secondBefore, setupUnheardCheck, wire } from "../test/unheard-check.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupUnheardCheck();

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
  wire.reads = () => "hang";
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
  marksReadable();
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
  marksReadable();
  expect(await atTheEnd(page)).toEqual([CHECKED, CHECKED, CHECKED, 1]);
});

test("the line is gone, and a later connection's read can tell: it comes back", async () => {
  const { page } = await secondBefore((await plainThread()).id);
  wire.reads = down;
  expect((await atTheEnd(page))[2]).toBe("");
  wire.reads = () => undefined;
  await cutOff(page, async () => {});
  await page.pass(2);
  expect([...lines(page), page.$("#chatMessages .src-slot")!.dataset.sign]).toEqual([CHECKED, "?"]);
});

test.each<[string, boolean, [string, string, string]]>([
  ["comes 3 seconds later", true, [CHECKING, CHECKED, CHECKED]],
  ["does not come", false, [CHECKING, "", ""]],
])("the tab sleeps for an hour, wakes with no network, and the connection %s", async (_what, comes, want) => {
  const { page } = await secondBefore((await plainThread()).id);
  wire.reads = noNetwork;
  page.serverUp = false;
  await page.wake(3600);
  page.drop();
  const says = [lines(page).join()];
  await page.pass(3);
  if (comes) {
    wire.reads = () => undefined;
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
  wire.reads = down;
  await page.pass(LIMIT - 1);
  expect(await atTheEnd(page, { 1: () => page.heldFrames.shift()!() })).toEqual([CHECKING, "", "", 4]);
});

test("the time runs out while the reader is 20 px from the end of another thread: that text does not move", async () => {
  const [other, thread] = [await plainThread("other"), await plainThread()];
  const { page } = await secondBefore(thread.id);
  page.pickThread(other.id);
  await page.settled();
  const list = page.$("#chatMessages")!;
  // happy-dom lays nothing out: a list of 900 px in a window of 400 px.
  Object.defineProperties(list, { scrollHeight: { value: 900 }, clientHeight: { value: 400 } });
  list.scrollTop = 480;
  await page.pass(20);
  expect(list.scrollTop).toBe(480);
});

test.each<[string, () => void, [string, string, string, number]]>([
  ["fails too", () => {}, [CHECKING, "", "", 1]],
  ["is answered", () => void (wire.reads = () => undefined), [CHECKED, CHECKED, CHECKED, 1]],
])("the thread's first read failed, the answer came live, and the last read %s", async (_what, reading, want) => {
  const thread = await plainThread();
  const page = await open(thread.id);
  wire.reads = down;
  page.pickThread(thread.id);
  await page.settled();
  expect(page.$("#chatMessages .empty-state")!.textContent).toBe("Failed to load messages");
  await end(page, await answer(page, thread.id), thread.id, "done");
  await page.pass(LIMIT - 1);
  expect(lines(page)).toEqual([CHECKING]);
  reading();
  expect(await atTheEnd(page)).toEqual(want);
});

test("an answer in no thread: nothing to read, and the line goes away", async () => {
  const page = await open((await plainThread()).id);
  wire.threadList = down;
  page.$(".bot-pill")!.click();
  await page.settled();
  expect(page.all(".thread-item")).toHaveLength(0);
  await answer(page, null);
  await page.pass(LIMIT - 1);
  expect(await atTheEnd(page)).toEqual([CHECKING, "", "", 0]);
});

test("two answers are checked at the same time: each line ends by itself", async () => {
  const thread = await plainThread();
  const page = await open(thread.id);
  const first = await answer(page, thread.id);
  await page.pass(5);
  const second = await answer(page, thread.id);
  await end(page, first, thread.id, "done");
  await page.pass(LIMIT - 6);
  wire.reads = () => "hang";
  const both = `${CHECKING} | ${CHECKING}`;
  expect(await atTheEnd(page, { 12: () => end(page, second, thread.id, "failed", false) })).toEqual([both, CHECKING, FAILED, 2]);
});
