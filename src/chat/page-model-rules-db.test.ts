/**
 * The model selector of the served /chat page (`src/test/chat-page.ts`): what
 * the page may say and show when it did not see everything that happened to a
 * thread's model: an answer that was lost, a message sent before the choice was
 * accepted, another tab.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import * as threadsDb from "../db/threads.ts";
import { BOT, BOT2, USER, autoAnswer, openPage, setupChatPage, until, wikiThread, type Call } from "../test/chat-page.ts";
import { OVERTAKEN, REFUSED, REFUSED_SENT, STAMP_REFUSED, STAMP_UNKNOWN, UNKNOWN, dropdown, isListRead, isPatch, isPut, isRowRead, makeModels, newThread, notice, pageModels, patches, runsOn, setUp, setupChatModels, threadWriteFails } from "../test/chat-models.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();
setupChatModels();

const puts = (m: { page: { calls: Call[] } }) => m.page.calls.filter(isPut).length;
const failed = () => Response.json({ error: "down" }, { status: 502 });

describe("the row decides", () => {
  test("another tab gave the thread a model: a message neither changes it nor hides it", async () => {
    const m = await setUp({ remembered: "Alpha" });
    await m.setRow("Gamma");
    await m.send("Hello");
    expect(patches(m.page).map((c) => c.body)).toEqual([{ connectorId: m.id.Alpha, onlyIfEmpty: true }]);
    await m.ends({ row: "Gamma", remembered: ["", "Alpha"] });
  });

  test("a pick that was done but whose answer was lost: it counts as accepted", async () => {
    const m = await setUp({ own: "Alpha" });
    m.page.loseAnswer = isPatch;
    m.pick("Beta");
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
    expect(m.page.calls.filter(isRowRead).length).toBe(1);
  });

  test("a pick alone, accepted or refused: the thread is not read", async () => {
    const m = await setUp({ own: "Alpha" });
    m.pick("Beta");
    await m.page.quiet();
    await m.remove("Gamma");
    m.pick("Gamma");
    await m.page.quiet();
    expect(m.page.calls.filter(isRowRead)).toEqual([]);
    await m.ends({ row: "Beta", notice: REFUSED, remembered: ["Beta", "Beta"] });
  });

  test("the read has a time limit, and the page can be used while it is out", async () => {
    const m = await setUp({ own: "Alpha", answer: (c) => (isRowRead(c) ? "hang" : undefined) });
    threadWriteFails();
    m.pick("Beta");
    await until("the read is out", () => m.page.calls.some(isRowRead));
    expect(dropdown(m.page).disabled).toBe(false);
    await m.page.quiet();
    expect(m.page.limits).toEqual([10_000]);
    await m.ends({ row: "Alpha", notice: UNKNOWN, remembered: ["", ""] });
  });

  test("a read that is overtaken by a new pick changes nothing", async () => {
    const m = await setUp({ own: "Alpha" });
    m.page.holdAnswer = isRowRead;
    m.page.loseAnswer = (c) => isPatch(c) && c.body!.connectorId === m.id.Beta;
    m.pick("Beta");
    await until("the read is answered", () => m.page.heldAnswers.length === 1);
    m.page.holdAnswer = null;
    m.pick("Gamma");
    await m.page.quiet(1);
    expect(m.shown()).toEqual(runsOn("Gamma"));
    const rowReads = m.page.calls.filter(isRowRead).length;
    expect(rowReads).toBe(2);
    await m.deliver();
    await m.ends({ row: "Gamma", remembered: ["Gamma", "Gamma"] });
  });

  test("a read that failed: the write of the next message tells instead", async () => {
    const m = await setUp({ remembered: "Alpha", answer: (c) => (isRowRead(c) ? failed() : undefined) });
    m.page.loseAnswer = isPatch;
    m.pick("Beta");
    await m.page.quiet();
    expect(m.shown()).toEqual({ dropdown: "Alpha", chip: "", inspector: "alpha", notice: UNKNOWN });
    m.page.loseAnswer = null;
    expect(await m.turn("Hello")).toBe("beta");
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("two messages at once fill a thread whose earlier pick of the default was accepted: nothing is said of that pick", async () => {
    const m = await setUp({ own: "Beta" });
    m.pick("");
    await m.page.quiet();
    m.page.pickThread(m.other.id);
    m.pick("Alpha");
    await m.page.quiet();
    m.page.pickThread(m.thread.id);
    m.page.send("One");
    m.page.send("Two");
    await until("both are out", () => patches(m.page).length === 4);
    await m.ends({ row: "Alpha", remembered: ["Alpha", "Alpha"] });
  });

  test("the default is picked while a message's write is out, which fills the thread after it: the thread says so", async () => {
    const m = await setUp({ remembered: "Alpha", hold: ["Alpha"] });
    m.page.send("Hello");
    await m.out("Alpha");
    m.pick("");
    await m.page.quiet(1);
    expect(m.shown()).toMatchObject({ dropdown: "", notice: "" });
    await m.release("Alpha");
    expect(m.shown()).toEqual(runsOn("Alpha", OVERTAKEN));
    m.pick("");
    await m.ends({ row: "", remembered: ["", ""] });
  });

  test("the same, and the row cannot be read: the model may not have been changed", async () => {
    const m = await setUp({ remembered: "Alpha", hold: ["Alpha"], answer: (c) => (isRowRead(c) ? failed() : undefined) });
    m.page.send("Hello");
    await m.out("Alpha");
    m.pick("");
    await m.release("Alpha");
    expect(m.shown().notice).toBe(UNKNOWN);
  });
});

describe("a pick is remembered once, whichever answer says it stands", () => {
  test("the message's write, the pick's own and the read after both", async () => {
    const m = await setUp({ hold: ["Beta"] });
    m.pick("Beta");
    m.page.send("Hello");
    await m.out("Beta", 2);
    m.held.reverse();
    await m.release("Beta");
    expect(await m.remembered()).toEqual(["Beta", "Beta"]);
    await m.release("Beta");
    await m.page.quiet();
    expect(puts(m)).toBe(1);
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("two picks at two bots, answered in turn: each for its own", async () => {
    const m = await setUp({ own: "Alpha", hold: ["Beta"] });
    await threadsDb.switchThread(USER, BOT2, "main");
    m.pick("Beta");
    await m.toBot(BOT2);
    m.pick("Gamma");
    await m.page.quiet(1);
    await m.release("Beta");
    expect([await m.remembered(), await m.remembered(BOT2)]).toEqual([["Beta", "Beta"], ["Gamma", "Gamma"]]);
  });
});

/** A page with no thread open, and then one made with «+ New Thread» while a pick is out. */
async function pickThenThread(opts: { deleted?: boolean; lost?: boolean } = {}) {
  autoAnswer.on = true;
  const id = await makeModels();
  const go: (() => void)[] = [];
  const page = await openPage({ storage: { "muninn-skip-extractions": "1" }, answer: (c) => (go.length < 1 && isPut(c) ? new Promise<undefined>((r) => go.push(() => r(undefined))) : undefined) });
  await until("the empty list", () => page.$("#threadList")!.textContent === "No threads");
  if (opts.deleted) await getDb()`DELETE FROM connectors WHERE id = ${id.Beta}`;
  if (opts.lost) page.loseAnswer = isPut;
  page.choose("#connectorDropdown", id.Beta);
  await until("the pick is out", () => go.length === 1);
  newThread(page, "fresh");
  await until("the thread is open", () => !!page.$(".thread-item.active"));
  await page.quiet(1);
  return { ...pageModels(page, id), page, go: () => go[0]!() };
}

describe("a message sent while a pick is out", () => {
  test("made with no thread open: the message runs on the pick", async () => {
    const m = await pickThenThread();
    expect(m.shown().dropdown).toBe("Beta");
    expect(await m.turn("Hello")).toBe("beta");
    m.go();
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("made with no thread open, and only the message's write is answered: the pick counts as accepted", async () => {
    const m = await pickThenThread({ lost: true });
    expect(await m.turn("Hello")).toBe("beta");
    m.go();
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("made with no thread open and refused: that thread says the message ran on the default", async () => {
    const m = await pickThenThread({ deleted: true });
    expect(await m.turn("Hello")).toBe("m");
    m.go();
    await m.ends({ row: "", notice: REFUSED_SENT, remembered: ["", ""] });
  });

  test("made with no thread open and accepted, but the message's write failed: the next one tries again", async () => {
    const m = await pickThenThread();
    threadWriteFails();
    expect(await m.turn("Hello")).toBe("m");
    await m.page.quiet(1);
    expect(m.shown().notice).toBe("");
    m.go();
    await m.ends({ row: "", shows: "Beta", notice: STAMP_UNKNOWN, remembered: ["Beta", "Beta"] });
  });

  test("refused after the pick itself was: the notice then says that the message ran on the default", async () => {
    const m = await setUp({ hold: ["Beta"] });
    await m.remove("Beta");
    m.pick("Beta");
    m.page.send("Hello");
    await m.out("Beta", 2);
    await m.release("Beta");
    expect(m.shown().notice).toBe(REFUSED);
    await m.release("Beta");
    await m.ends({ row: "", notice: REFUSED_SENT, remembered: ["", ""] });
  });
});

describe("a notice says what is true now", () => {
  const away = async (m: Awaited<ReturnType<typeof setUp>>) => {
    await threadsDb.switchThread(USER, BOT2, "main");
    await m.toBot(BOT2);
    await m.toBot(BOT);
    m.page.pickThread(m.thread.id);
    await m.page.quiet();
  };

  for (const refused of [true, false]) {
    test(`the remembered model was ${refused ? "refused" : "not answered"}, and another tab gives the thread one`, async () => {
      const m = await setUp({ remembered: "Alpha" });
      if (refused) await m.remove("Alpha");
      else threadWriteFails();
      await m.send("Hello");
      expect(m.shown().notice).toBe(refused ? STAMP_REFUSED : STAMP_UNKNOWN);
      await m.setRow("Gamma");
      await away(m);
      await m.ends({ row: "Gamma", remembered: ["", refused ? "" : "Alpha"] });
      // Not only out of sight: the thread is given back to the default.
      await m.setRow("");
      await away(m);
      expect(m.shown().notice).toBe("");
    });
  }

  test("the remembered model was not answered, and then the default is remembered: nothing is left to try", async () => {
    const m = await setUp({ remembered: "Alpha" });
    threadWriteFails();
    await m.send("Hello");
    m.page.pickThread(m.other.id);
    m.pick("");
    await m.page.quiet();
    m.page.pickThread(m.thread.id);
    await m.ends({ row: "", remembered: ["", ""] });
  });

  test("a pick may not have been changed, and the list of threads shows that it was", async () => {
    let failing = true;
    const m = await setUp({ own: "Alpha", answer: (c) => (failing && isRowRead(c) ? failed() : undefined) });
    m.page.loseAnswer = isPatch;
    m.pick("Beta");
    await m.page.quiet();
    expect(m.shown()).toEqual(runsOn("Alpha", UNKNOWN));
    failing = false;
    m.page.loseAnswer = null;
    await away(m);
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("a pick may not have been changed and cannot be read, and the next is refused: still «may»", async () => {
    let failing = true;
    const m = await setUp({ own: "Alpha", answer: (c) => (failing && isRowRead(c) ? failed() : undefined) });
    await m.remove("Gamma");
    m.page.loseAnswer = isPatch;
    m.pick("Beta");
    await m.page.quiet();
    m.page.loseAnswer = null;
    m.pick("Gamma");
    await m.page.quiet();
    expect(m.shown().notice).toBe(UNKNOWN);
    // Once the row is read, the first pick turns out to stand and the second is plainly refused.
    failing = false;
    m.pick("Gamma");
    await m.ends({ row: "Beta", notice: REFUSED, remembered: ["Beta", "Beta"] });
  });

  test("the same with no thread open, where nothing reads it again", async () => {
    const id = await makeModels();
    const page = await openPage();
    await until("the empty list", () => page.$("#threadList")!.textContent === "No threads");
    await getDb()`DELETE FROM connectors WHERE id = ${id.Gamma}`;
    page.loseAnswer = isPut;
    page.choose("#connectorDropdown", id.Beta);
    await page.quiet();
    page.loseAnswer = null;
    page.choose("#connectorDropdown", id.Gamma);
    await page.quiet();
    expect(notice(page)).toBe(UNKNOWN);
    page.choose("#connectorDropdown", id.Alpha);
    await page.quiet();
    page.choose("#connectorDropdown", id.Gamma);
    await page.quiet();
    expect(notice(page)).toBe(REFUSED);
  });

  test("a wiki page's thread gets none, also not of a pick made before it opened", async () => {
    const beta = (await makeModels()).Beta;
    const wiki = await wikiThread();
    const go: (() => void)[] = [];
    const page = await openPage({ answer: (c) => (isListRead(c) || isPut(c) ? new Promise<undefined>((r) => go.push(() => r(undefined))) : undefined) });
    await until("the list is asked for", () => go.length === 1);
    await getDb()`DELETE FROM connectors WHERE id = ${beta}`;
    page.choose("#connectorDropdown", beta);
    await until("the pick is out", () => go.length === 2);
    go[0]!();
    await until("the wiki thread is open", () => page.$(".thread-item.active")?.dataset.id === wiki.id);
    go[1]!();
    await page.quiet();
    expect(notice(page)).toBe("");
  });

  test("the thread was deleted in another tab: nothing is said of its model", async () => {
    const m = await setUp({ remembered: "Alpha" });
    await getDb()`DELETE FROM threads WHERE id = ${m.thread.id}`;
    m.page.send("Hello");
    await until("the write is out", () => patches(m.page).length === 1);
    await m.page.quiet();
    expect(m.shown()).toEqual({ dropdown: "Alpha", chip: "", inspector: "alpha", notice: "" });
  });
});
