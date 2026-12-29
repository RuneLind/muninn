/**
 * How the line of a running check ends when nobody told the page of the check's
 * end (`src/test/unheard-check.ts`), on a page that has the thread open.
 *
 * Its own process: it mocks the embedding module.
 */
import { expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { getDb } from "../db/client.ts";
import { saveMessage } from "../db/messages.ts";
import { BOT, conversation, plainThread, USER } from "../test/chat-page.ts";
import { answer, atTheEnd, CHECKED, CHECKING, end, FAILED, LIMIT, lines, marksUnreadable, noNetwork, NOT, open, OTHER, refuse, secondBefore, setupUnheardCheck, wire, type End } from "../test/unheard-check.ts";
import { chatState } from "./state.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupUnheardCheck();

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
  ["done, and there is no network", "done", () => void (wire.reads = noNetwork), [CHECKING, "", "", 4]],
  ["done, and the reads hang", "done", () => void (wire.reads = () => "hang"), [CHECKING, "", "", 1]],
])("the check is %s, and its event is lost", async (_what, state, reading, want) => {
  const { page } = await secondBefore((await plainThread()).id, state);
  reading?.();
  expect(await atTheEnd(page)).toEqual(want);
});

test.each<[string, End | "running", string]>([["done", "done", CHECKED], ["still running", "running", FAILED]])(
  "the last read answers after 20 seconds that the check is %s: the line is gone by then, and comes back with that", async (_what, state, says) => {
    const { page } = await secondBefore((await plainThread()).id, state);
    page.holdReads = true;
    expect(await atTheEnd(page, { 20: () => page.heldReads.shift()!() })).toEqual([CHECKING, "", says, 1]);
  });

test.each([[5, CHECKED], [30, ""]])("the last read hangs, and the event comes %i seconds after the time: it is drawn", async (second, at10) => {
  const thread = await plainThread();
  const { page, id } = await secondBefore(thread.id, "running");
  wire.reads = () => "hang";
  expect(await atTheEnd(page, { [second]: () => end(page, id, thread.id, "done", false) })).toEqual([CHECKING, at10, CHECKED, 1]);
});

test("the page is told of the end in time: it reads the thread no more", async () => {
  const thread = await plainThread();
  const { page, id } = await secondBefore(thread.id, "running");
  await end(page, id, thread.id, "done", false);
  expect(await atTheEnd(page)).toEqual([CHECKED, CHECKED, CHECKED, 0]);
});

test("the server forgot the conversation: the last read makes it again and says that the answer is not checked", async () => {
  const { page } = await secondBefore((await plainThread()).id, "none");
  chatState.clear();
  expect(await atTheEnd(page)).toEqual([NOT, NOT, NOT, 2]);
});

test("the answer is deleted while it is checked, and its event is lost: the line goes away", async () => {
  const { page } = await secondBefore((await plainThread()).id, "none");
  await getDb()`DELETE FROM messages`;
  expect(await atTheEnd(page)).toEqual([CHECKING, "", "", 1]);
});

test("beside an unchecked answer, one whose end nobody told: the source panel does not call it unchecked", async () => {
  const thread = await plainThread();
  await saveMessage({ userId: USER, botName: BOT, role: "assistant", content: "Yes.", platform: "web", threadId: thread.id });
  const page = await open(thread.id);
  const panel = () => page.$("#inspectorSources .src-head")!.textContent!;
  expect(panel()).toContain("The answers so far are not checked against the wiki.");
  await answer(page, thread.id);
  wire.reads = noNetwork;
  await page.pass(LIMIT);
  await page.pass(60);
  expect(lines(page)).toEqual([NOT]);
  expect(panel()).toContain("The places in the wiki that the answers rest on will be shown here.");
});

test("the line stands for the whole ten seconds after the last read went out", async () => {
  const { page } = await secondBefore((await plainThread()).id);
  wire.reads = () => "hang";
  await page.pass(10);
  expect(lines(page)).toEqual([CHECKING]);
  await page.pass(1);
  expect(lines(page)).toEqual([]);
});

test("a page that is opened while the check runs counts from when the check began", async () => {
  const thread = await plainThread();
  await answer(await open(thread.id), thread.id);
  const since = spyOn(chatState, "runningSourceCheck").mockImplementation(() => ({ since: Date.now() - 100_000 }));
  try {
    const page = await open(thread.id);
    await page.pass(LIMIT - 101);
    expect(lines(page)).toEqual([CHECKING]);
    await page.pass(2);
    expect(lines(page)).toEqual([FAILED]);
  } finally {
    since.mockRestore();
  }
});

test("a step that is told while a thread's opening read is out: the page still counts from when the check began", async () => {
  const thread = await plainThread();
  const first = await open(thread.id);
  setSystemTime(new Date(Date.now() - 100_000));
  const id = await answer(first, thread.id).finally(() => setSystemTime());
  const page = await open((await plainThread("another")).id);
  page.holdReads = true;
  page.pickThread(thread.id);
  await page.settled();
  expect(page.heldReads).toHaveLength(1);
  chatState.publishSourceCheck(await conversation(), { messageId: id, state: "running", step: 2 }, thread.id);
  // The server's own count goes on too.
  expect(Date.now() - chatState.runningSourceCheck(id)!.since).toBeWithin(100_000, 110_000);
  page.holdReads = false;
  page.heldReads.shift()!();
  await page.settled();
  await page.pass(LIMIT - 110);
  expect(lines(page)).toEqual([expect.stringContaining("step 2 of 2")]);
  await page.pass(11);
  expect(lines(page)).toEqual([FAILED]);
});

test("the panel's heading has the focus, as in a drawer opened with the keyboard: a new step and the end leave it there", async () => {
  const thread = await plainThread();
  const page = await open(thread.id);
  const id = await answer(page, thread.id);
  const heading = () => page.$("#inspectorSources h3")!;
  heading().tabIndex = -1;
  heading().focus();
  chatState.publishSourceCheck(await conversation(), { messageId: id, state: "running", step: 1 }, thread.id);
  await page.settled();
  expect(page.$("#inspectorSources")!.textContent).toContain("step 1 of 2");
  // A browser gives a heading the focus only with this.
  expect(heading().getAttribute("tabindex")).toBe("-1");
  expect(heading().ownerDocument.activeElement === heading()).toBe(true);
  await end(page, id, thread.id, "failed", false);
  await page.settled();
  expect(page.$("#inspectorSources")!.textContent).toContain(FAILED);
  expect(heading().ownerDocument.activeElement === heading()).toBe(true);
});
