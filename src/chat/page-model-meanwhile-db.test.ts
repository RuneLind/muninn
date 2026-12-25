/**
 * The model selector of the served /chat page (`src/test/chat-page.ts`): a
 * message sent while the choice of a model is still out, most of all one that
 * was made with no thread open.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import * as threadsDb from "../db/threads.ts";
import { BOT, BOT2, USER, autoAnswer, openPage, setupChatPage, until, type PageOptions } from "../test/chat-page.ts";
import { REFUSED, REFUSED_SENT, STAMP_REFUSED, STAMP_UNKNOWN, UNKNOWN, dropdown, isListRead, isPatch, isPut, isRowRead, makeModels, newThread, notice, pageModels, patches, setUp, setupChatModels, threadWriteFails } from "../test/chat-models.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();
setupChatModels();

const failed = () => Response.json({ error: "down" }, { status: 502 });

/** A page with no thread open, and then one made with «+ New Thread» while a pick is out. `failing`: the server does not store it. */
async function pickThenThread(opts: { deleted?: boolean; failing?: boolean } = {}) {
  autoAnswer.on = true;
  const id = await makeModels();
  const go: (() => void)[] = [];
  const later: { answer?: PageOptions["answer"] } = {};
  const page = await openPage({ storage: { "muninn-skip-extractions": "1" }, answer: (c) => (go.length < 1 && isPut(c) ? new Promise<Response | undefined>((r) => go.push(() => r(opts.failing ? failed() : undefined))) : later.answer?.(c)) });
  await until("the empty list", () => page.$("#threadList")!.textContent === "No threads");
  if (opts.deleted) await getDb()`DELETE FROM connectors WHERE id = ${id.Beta}`;
  page.choose("#connectorDropdown", id.Beta);
  await until("the pick is out", () => go.length === 1);
  newThread(page, "fresh");
  await until("the thread is open", () => !!page.$(".thread-item.active"));
  await page.quiet(1);
  return { ...pageModels(page, id), page, id, later, go: () => go[0]!() };
}

describe("a message sent while a pick is out", () => {
  test("made with no thread open: the message runs on the pick", async () => {
    const m = await pickThenThread();
    expect(m.shown().dropdown).toBe("Beta");
    expect(await m.turn("Hello")).toBe("beta");
    m.go();
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("made with no thread open, and only the message's write is done: the pick counts as accepted, and is stored", async () => {
    const m = await pickThenThread({ failing: true });
    expect(await m.turn("Hello")).toBe("beta");
    m.go();
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("the same, with the message's write answered last: «may not have been changed» goes", async () => {
    const m = await pickThenThread({ failing: true });
    m.page.holdAnswer = isPatch;
    m.page.send("Hello");
    await until("the write is done", () => m.page.heldAnswers.length === 1);
    m.go();
    await m.page.quiet(1);
    expect(m.shown().notice).toBe(UNKNOWN);
    m.page.holdAnswer = null;
    m.page.heldAnswers.splice(0).forEach((go) => go());
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("the same, with the answer to the message's write lost: the thread is read, and the pick counts as accepted", async () => {
    const m = await pickThenThread({ failing: true });
    m.page.loseAnswer = isPatch;
    m.page.send("Hello");
    await m.page.quiet(1);
    m.page.loseAnswer = null;
    m.go();
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("the same, but another tab gave the thread a model: the message's write does not say that the pick stands", async () => {
    const m = await pickThenThread({ failing: true });
    await getDb()`UPDATE threads SET connector_id = ${m.id.Gamma}`;
    m.page.send("Hello");
    await m.page.quiet(1);
    m.go();
    await m.ends({ row: "Gamma", notice: UNKNOWN, remembered: ["", ""] });
  });

  for (const accepted of [false, true]) {
    test(`made with no thread open and ${accepted ? "accepted" : "refused"}, and then the message's write is refused: the thread says ${accepted ? "that of the remembered model" : "that the message ran on the default"}`, async () => {
      const m = await pickThenThread({ deleted: !accepted });
      let write!: () => void;
      m.later.answer = (c) => (isPatch(c) ? new Promise<undefined>((r) => (write = () => r(undefined))) : undefined);
      m.page.send("Hello");
      await until("the write is out", () => !!write);
      m.go();
      await m.page.quiet(1);
      expect(m.shown().notice).toBe(accepted ? "" : REFUSED);
      await getDb()`DELETE FROM connectors WHERE id = ${m.id.Beta}`;
      m.later.answer = undefined;
      write();
      await m.ends({ row: "", notice: accepted ? STAMP_REFUSED : REFUSED_SENT, remembered: [accepted ? "Beta" : "", ""] });
    });
  }

  test("only the message's write fails: nothing is said while the pick is still out", async () => {
    const m = await setUp({ remembered: "Alpha", hold: ["Beta"] });
    m.pick("Beta");
    m.page.send("Hello");
    await m.out("Beta", 2);
    m.held.reverse();
    m.page.loseAnswer = isPatch;
    await m.release("Beta");
    expect(m.shown().notice).toBe("");
    m.page.loseAnswer = null;
    await m.release("Beta");
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("the remembered model is not answered for a thread that another tab has given one: nothing is said of the remembered one", async () => {
    let failing = false;
    const m = await setUp({ remembered: "Alpha", hold: ["Alpha"], answer: (c) => (failing && (isPatch(c) || isRowRead(c)) ? failed() : undefined) });
    m.page.send("Hello");
    await m.out("Alpha");
    await m.setRow("Gamma");
    newThread(m.page, "fresh");
    await until("the new thread is open", () => m.page.$(".thread-item.active .thread-item-name")?.textContent === "fresh");
    await m.page.quiet(1);
    failing = true;
    await m.release("Alpha");
    failing = false;
    m.page.pickThread(m.thread.id);
    await m.ends({ row: "Gamma", remembered: ["", "Alpha"] });
  });

  test("made with no thread open and refused while the reader is at another bot: the thread of the message says so", async () => {
    const m = await pickThenThread({ deleted: true });
    await threadsDb.switchThread(USER, BOT2, "main");
    expect(await m.turn("Hello")).toBe("m");
    const to = async (botName: string) => {
      m.page.$(`.bot-pill[data-bot="${botName}"]`)!.click();
      await until("the bot's thread", () => !!m.page.$(".thread-item.active"));
    };
    await to(BOT2);
    m.go();
    await m.page.quiet();
    expect(m.shown().notice).toBe("");
    await to(BOT);
    await m.ends({ row: "", notice: REFUSED_SENT, remembered: ["", ""] });
  });

  test("made with no thread open, and then another bot is opened: its thread neither shows nor sends it", async () => {
    const m = await pickThenThread();
    await threadsDb.switchThread(USER, BOT2, "main");
    m.page.$(`.bot-pill[data-bot="${BOT2}"]`)!.click();
    await until("the bot's thread", () => !!m.page.$(".thread-item.active"));
    await m.page.quiet(1);
    expect(m.shown().dropdown).toBe("");
    m.page.send("Hello");
    await m.page.quiet(1);
    expect(patches(m.page)).toEqual([]);
    m.go();
  });

  test("made with no thread open, and then a thread from the wiki reader opens: it stays on the bot's default", async () => {
    autoAnswer.on = true;
    const id = await makeModels();
    const thread = await threadsDb.switchThread(USER, BOT, "work");
    const go: (() => void)[] = [];
    const page = await openPage({ url: `http://localhost/chat?bot=${BOT}&thread=${thread.id}&src=wiki`, storage: { "muninn-skip-extractions": "1" }, answer: (c) => (isListRead(c) || (go.length === 1 && isPut(c)) ? new Promise<undefined>((r) => go.push(() => r(undefined))) : undefined) });
    await until("the list is asked for", () => go.length === 1);
    const m = pageModels(page, id);
    page.choose("#connectorDropdown", id.Beta);
    await until("the pick is out", () => go.length === 2);
    go[0]!();
    await until("the thread is open", () => !!page.$(".thread-item.active"));
    await page.quiet(1);
    expect(m.shown().dropdown).toBe("");
    expect(await m.turn("Hello")).toBe("m");
    go[1]!();
    await page.quiet();
    expect([m.shown(), await m.threadHas(), await m.remembered()]).toEqual([{ dropdown: "", chip: "", inspector: "m", notice: "" }, "", ["Beta", "Beta"]]);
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
