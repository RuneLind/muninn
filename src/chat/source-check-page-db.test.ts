/**
 * What the chat page shows of a check when its events and the thread reads
 * cross, fail or come late (`src/test/checked-chat.ts`).
 *
 * Its own process: it mocks the embedding module.
 */
import { expect, mock, spyOn, test } from "bun:test";
import * as checksDb from "../db/answer-source-checks.ts";
import { getDb } from "../db/client.ts";
import { BOT, conversation, cutOff, openPage, openThread, plainThread, sleep, until, type Page } from "../test/chat-page.ts";
import { answerRows, ask, checks, ended, hold, LOANS_SIGNS, model, notes, read, rows, setupCheckedChat, shows, signs, states } from "../test/checked-chat.ts";
import { LIBRARY, LOANS, LOANS_MARKS } from "../test/library-wiki.ts";
import { chatState } from "./state.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupCheckedChat();

/** A page whose first thread read the server has answered, and which has not got it yet. */
async function pageWithHeldRead(threadId: string): Promise<Page> {
  const page = await openPage({ url: `http://localhost/chat?bot=${BOT}&thread=${threadId}` });
  page.holdReads = true;
  await until("the read is held", () => page.heldReads.length === 1 && page.sockets[0]?.open === true);
  return page;
}

test("a result that could not be stored reads as not checked, on a page that was open, on one whose read was on its way, and on a new one", async () => {
  const spy = spyOn(checksDb, "insertAnswerSourceCheck").mockRejectedValue(Object.assign(new Error("Three weeks"), { code: "57P01" }));
  try {
    const thread = await plainThread();
    const open = await openThread(thread.id);
    const release = hold("places");
    await ask(LOANS.question, thread.id);
    await shows(open, "running");
    const late = await pageWithHeldRead(thread.id);
    release();
    await ended();
    const [message] = await answerRows(thread.id);
    expect(checks().at(-1)).toEqual({ type: "source_check", conversationId: await conversation(), threadId: thread.id, messageId: message!.id, state: "none" });
    late.heldReads.shift()!();
    await until("the held read is drawn", () => notes(late).length === 1);
    expect((await read(thread.id)).at(-1)!.sourceCheck).toEqual({ state: "none" });
    for (const page of [open, late, await openThread(thread.id)]) expect(notes(page)).toEqual(["none"]);
  } finally {
    spy.mockRestore();
  }
});

test("a new page whose read of the marks failed has the answer with its rooms and no line", async () => {
  const thread = await plainThread();
  await ask(LOANS.question, thread.id);
  await ended();
  const { sourceCheck, ...answer } = (await read(thread.id)).at(-1)!;
  expect(sourceCheck?.state).toBe("done");
  const marksRead = spyOn(checksDb, "getAnswerSourceMarks").mockRejectedValue(new Error("connection lost"));
  try {
    expect((await read(thread.id)).at(-1)!).toEqual(answer);
    const page = await openThread(thread.id);
    expect([notes(page), signs(page)]).toEqual([[], LOANS_SIGNS.map(() => "")]);
  } finally {
    marksRead.mockRestore();
  }
});

test("an open page whose read of the marks failed keeps what it knows, also of an answer it has from reads only", async () => {
  const other = await plainThread("other");
  const thread = await plainThread();
  const page = await openThread(thread.id);
  const release = hold("places");
  await ask(LOANS.question, thread.id);
  await shows(page, "running");
  const marksRead = spyOn(checksDb, "getAnswerSourceMarks");
  const landing = async (act: () => unknown, on = page) => {
    const landed = on.landed;
    await act();
    await until("the read has landed", () => on.landed > landed);
    await sleep(30);
  };
  try {
    marksRead.mockRejectedValueOnce(new Error("connection lost"));
    await landing(() => cutOff(page, async () => {
      release();
      await ended();
    }));
    expect(marksRead).toHaveBeenCalledTimes(1);
    expect(notes(page)).toEqual(["running"]);
    await landing(() => cutOff(page, async () => {}));
    expect(notes(page)).toEqual(["done"]);

    // As when the server has let go of the messages of a conversation long unused.
    chatState.getConversation(await conversation())!.messages.length = 0;
    const later = await openThread(thread.id);
    await landing(() => later.pickThread(other.id), later);
    expect(notes(later)).toEqual([]);
    marksRead.mockRejectedValueOnce(new Error("connection lost"));
    await landing(() => later.pickThread(thread.id), later);
    expect([notes(later), signs(later)]).toEqual([["done"], LOANS_SIGNS]);
  } finally {
    marksRead.mockRestore();
  }
});

test("a restart in the middle: the answer reads as not checked", async () => {
  const thread = await plainThread();
  const release = hold("places");
  await ask(LOANS.question, thread.id);
  await until("the check runs", () => states().length === 1);
  const page = await openThread(thread.id);
  expect(notes(page)).toEqual(["running"]);
  // What a new process has: the rows, and no memory of the check.
  await cutOff(page, async () => {
    chatState.clear();
    await chatState.hydrateFromDb(new Set([BOT]));
  });
  await page.reconnected(2);
  await shows(page, "none");
  expect((await read(thread.id)).at(-1)!.sourceCheck).toEqual({ state: "none" });
  release();
});

test("an event that comes while the connection is down is in the read that follows", async () => {
  const thread = await plainThread();
  const page = await openThread(thread.id);
  const release = hold("places");
  await ask(LOANS.question, thread.id);
  await shows(page, "running");
  await cutOff(page, async () => {
    release();
    await ended();
  });
  await shows(page, "done");
  expect(signs(page)).toEqual(LOANS_SIGNS);
});

test("a read taken before the check began does not undo what the event said", async () => {
  const thread = await plainThread();
  await ask(LOANS.question, thread.id);
  await ended();
  await getDb()`DELETE FROM answer_source_checks`;
  const page = await pageWithHeldRead(thread.id);
  const [message] = await answerRows(thread.id);
  const place = { wiki: LIBRARY, relPath: "x.md", title: "Loans", heading: "", missing: [], around: { before: "", sentence: "A sentence.", after: "", moreBefore: false, moreAfter: false } };
  const claims = LOANS_MARKS.map(() => ({ text: "A claim.", place }));
  chatState.publishSourceCheck(await conversation(), { messageId: message!.id as string, state: "done", marks: LOANS_MARKS, claims }, thread.id);
  page.heldReads.shift()!();
  await shows(page, "done");
  expect(signs(page)).toEqual(LOANS_SIGNS);
});

test("a read taken while the check ran does not undo its end", async () => {
  const thread = await plainThread();
  const release = hold("places");
  await ask(LOANS.question, thread.id);
  await until("the check runs", () => states().length === 1);
  const page = await pageWithHeldRead(thread.id);
  release();
  await ended();
  page.heldReads.shift()!();
  await shows(page, "done");
  expect(signs(page)).toEqual(LOANS_SIGNS);
});

/** The states the first note goes through from now on, and how often its text is written. */
function watchNote(page: Page): { states: () => string[]; writes: () => number } {
  const note = page.$(".msg-source-note")!;
  const seen: MutationRecord[] = [];
  const { MutationObserver } = note.ownerDocument.defaultView as unknown as typeof globalThis;
  new MutationObserver((records) => void seen.push(...records)).observe(note, { attributes: true, attributeOldValue: true, childList: true, characterData: true, subtree: true });
  return {
    states: () => seen.filter((r) => r.attributeName === "data-state").map((r) => r.oldValue!),
    writes: () => seen.filter((r) => r.type !== "attributes").length,
  };
}

test("the page stops waiting a little after the check's own limit, stays with that on later reads, and draws a result that comes later", async () => {
  const thread = await plainThread();
  const page = await openThread(thread.id, { stoppedClock: true });
  const release = hold("places");
  await ask(LOANS.question, thread.id);
  await shows(page, "running");
  // The check may use 120 seconds, and its result has to get here too.
  await page.pass(124);
  expect(notes(page)).toEqual(["running"]);
  await page.pass(1);
  expect(notes(page)).toEqual(["failed"]);

  const note = watchNote(page);
  for (const socket of [2, 3]) {
    const landed = page.landed;
    await cutOff(page, async () => {});
    // A new connection comes after 2 seconds.
    await page.pass(3);
    await page.reconnected(socket);
    await page.settled();
    expect(page.landed).toBeGreaterThan(landed);
  }
  expect(notes(page)).toEqual(["failed"]);
  expect(note.states()).not.toContain("running");
  expect(note.writes()).toBe(0);

  release();
  await shows(page, "done");
  expect(signs(page)).toEqual(LOANS_SIGNS);
});

test("a page opened when the check's time is over says so at once", async () => {
  const thread = await plainThread();
  hold("places");
  await ask(LOANS.question, thread.id);
  await until("the check runs", () => states().length === 1);
  const since = spyOn(chatState, "runningSourceCheck").mockImplementation(() => ({ since: Date.now() - 130_000 }));
  try {
    const page = await openThread(thread.id);
    expect(notes(page)).toEqual(["failed"]);
    // A note gets the role only while it says «running».
    expect(page.$(".msg-source-note")!.getAttribute("role")).toBeNull();
  } finally {
    since.mockRestore();
  }
});

test("a turn that failed has no room for marks, no row, no event and no note, live and on a read", async () => {
  model.fail = () => 400;
  const thread = await plainThread();
  const page = await openThread(thread.id);
  await ask(LOANS.question, thread.id);
  await until("the failure is shown", () => page.all(".msg-bot").length === 1);
  const again = await openThread(thread.id);
  for (const p of [page, again]) expect([p.all(".src-slot").length, p.all(".msg-source-note").length]).toEqual([0, 0]);
  expect(states()).toEqual([]);
  expect(await rows()).toHaveLength(0);
  const failed = (await read(thread.id)).at(-1)!;
  expect([failed.failure, failed.sourceCheck, failed.text.includes("src-slot")]).toEqual([true, undefined, false]);
  // Nor when somebody tells the page of a check on it.
  chatState.publishSourceCheck(await conversation(), { messageId: failed.id, state: "none" }, thread.id);
  expect(notes(again)).toEqual([]);
});

test("a read taken before the check began does not undo that it runs", async () => {
  const thread = await plainThread();
  await ask(LOANS.question, thread.id);
  await ended();
  await getDb()`DELETE FROM answer_source_checks`;
  const page = await pageWithHeldRead(thread.id);
  const [message] = await answerRows(thread.id);
  chatState.publishSourceCheck(await conversation(), { messageId: message!.id as string, state: "running" }, thread.id);
  page.heldReads.shift()!();
  await shows(page, "running");
  await sleep(30);
  expect(notes(page)).toEqual(["running"]);
});

test("an event that the check runs, which comes after a read said how it ended, changes nothing", async () => {
  const thread = await plainThread();
  await ask(LOANS.question, thread.id);
  await ended();
  const page = await openThread(thread.id);
  const [message] = await answerRows(thread.id);
  chatState.publishSourceCheck(await conversation(), { messageId: message!.id as string, state: "running" }, thread.id);
  await sleep(30);
  expect([notes(page), signs(page)]).toEqual([["done"], LOANS_SIGNS]);
});

test.each([["one fewer", LOANS_MARKS.slice(1)], ["one more", [...LOANS_MARKS, { mark: "red" as const }]], ["none", undefined]])(
  "marks that are not as many as the answer's rooms, %s: none is drawn, and the answer reads as not checked", async (_what, marks) => {
    const thread = await plainThread();
    const page = await openThread(thread.id);
    hold("places");
    await ask(LOANS.question, thread.id);
    await shows(page, "running");
    chatState.publishSourceCheck(await conversation(), { messageId: checks()[0]!.messageId, state: "done", marks }, thread.id);
    expect([notes(page), signs(page)]).toEqual([["none"], LOANS_SIGNS.map(() => "")]);
  });

test.each([["20 px from the end", 480, 480], ["at the end", 500, 500], ["far from the end", 100, 100]])(
  "the marks come to a reader %s: the text does not move", async (_what, from, to) => {
    const thread = await plainThread();
    const page = await openThread(thread.id);
    const release = hold("places");
    await ask(LOANS.question, thread.id);
    await shows(page, "running");
    await until("the turn is over", () => !page.thinking());
    await sleep(5); // the frame the last words asked for, which goes to the end of the list
    const list = page.$("#chatMessages")!;
    // happy-dom lays nothing out: a list of 900 px in a window of 400 px.
    Object.defineProperties(list, { scrollHeight: { value: 900 }, clientHeight: { value: 400 } });
    list.scrollTop = from;
    release();
    await shows(page, "done");
    expect(list.scrollTop).toBe(to);
  });

test("a line that makes the list higher comes to a reader at the end: they are taken along", async () => {
  const thread = await plainThread();
  await ask(LOANS.question, thread.id);
  await ended();
  await getDb()`DELETE FROM answer_source_checks`;
  const page = await openThread(thread.id);
  page.$(".msg-source-note")!.remove();
  const list = page.$("#chatMessages")!;
  Object.defineProperties(list, { scrollHeight: { get: () => 900 + 30 * notes(page).length }, clientHeight: { value: 400 } });
  list.scrollTop = 500;
  const [message] = await answerRows(thread.id);
  chatState.publishSourceCheck(await conversation(), { messageId: message!.id as string, state: "running" }, thread.id);
  await shows(page, "running");
  expect(list.scrollTop).toBe(930);
});
