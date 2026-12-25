/**
 * The model selector of the served /chat page (`src/test/chat-page.ts`): what a
 * pick does while its answers are out, and when the server refuses it.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { setPreferredConnector } from "../db/chat-preferences.ts";
import { getDb } from "../db/client.ts";
import { BOT, BOT2, USER, openPage, setupChatPage, sleep, until, wikiThread, type Call } from "../test/chat-page.ts";
import { REFUSED, isPatch, isPreferenceRead, isPut, models, setUp } from "../test/chat-models.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

const isWrite = (c: Call) => isPatch(c) || isPut(c);
const isListRead = (c: Call) => c.url === `/chat/threads/${USER}/${BOT}`;

describe("a pick counts at once, also while its answers are out", () => {
  test("«+ New Thread» suggests it", async () => {
    const m = await setUp({ remembered: "Beta" });
    m.page.holdAnswer = isWrite;
    m.pick("Alpha");
    await until("both answers are held", () => m.page.heldAnswers.length === 2);
    expect(await m.newThread("fresh")).toBe("Alpha");
    await m.deliver();
    await m.ends({ row: "Alpha", remembered: ["Alpha", "Alpha"] });
  });

  test("a pick at each of two bots: back at the first, a message asks for the first", async () => {
    const m = await setUp();
    m.page.holdAnswer = isWrite;
    m.pick("Alpha");
    await until("both answers are held", () => m.page.heldAnswers.length === 2);
    await m.toBot(BOT2);
    m.pick("Beta");
    await until("all answers are held", () => m.page.heldAnswers.length === 4);
    await m.toBot(BOT);
    m.page.pickThread(m.other.id);
    await m.settled();
    expect(m.dropdown()).toBe("Alpha");
    await m.deliver();
    expect(await m.remembered(BOT2)).toEqual(["Beta", "Beta"]);
    await m.ends({ row: "", shows: "Alpha", remembered: ["Alpha", "Alpha"] });
  });

  test("a pick in each of two threads, answered in reverse order: the later one is remembered", async () => {
    const m = await setUp();
    m.page.holdAnswer = isPatch;
    m.pick("Alpha");
    await until("the first is held", () => m.page.heldAnswers.length === 1);
    m.page.pickThread(m.other.id);
    await m.settled();
    m.pick("Beta");
    await until("both answers are held", () => m.page.heldAnswers.length === 2);
    await m.deliver(1);
    await m.deliver();
    expect([m.chip(m.thread.id), m.chip(m.other.id)]).toEqual(["Alpha", "Beta"]);
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("the answer to an earlier pick, there or in another thread, leaves the dropdown at the one that is out", async () => {
    const m = await setUp({ own: "Gamma" });
    m.page.holdAnswer = isPatch;
    m.page.pickThread(m.other.id);
    m.pick("Alpha");
    await until("the first is held", () => m.page.heldAnswers.length === 1);
    m.page.pickThread(m.thread.id);
    for (const [n, held] of [["Alpha", 2], ["Beta", 3]] as const) {
      m.pick(n);
      await until(`${n} is held`, () => m.page.heldAnswers.length === held);
      await m.settled();
    }
    await m.deliver(0);
    expect([m.chip(m.other.id), m.chip(), m.dropdown()]).toEqual(["Alpha", "Gamma", "Beta"]);
    await m.deliver(0);
    expect([m.chip(), m.dropdown()]).toEqual(["Alpha", "Beta"]);
    await m.deliver();
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("the page is loaded again before the server has the pick", async () => {
    const m = await setUp({ page: { answer: (c) => (isWrite(c) ? new Promise(() => {}) : undefined) } });
    m.pick("Alpha");
    const page = await openPage({ storage: { [`muninn-connector-${BOT}`]: m.page.storage.getItem(`muninn-connector-${BOT}`)! } });
    await until("a thread is open", () => !!page.$(".thread-item.active"));
    await models(page, m.id).ends({ row: "", shows: "Alpha", remembered: ["Alpha", "Alpha"] });
  });

  test("a message sent right after it in an empty thread asks for it", async () => {
    const m = await setUp({ remembered: "Beta" });
    m.page.holdAnswer = (c) => isPut(c) || c === m.patches()[0];
    m.pick("Alpha");
    expect(await m.turn()).toBe("alpha");
    await m.deliver();
    await m.ends({ row: "Alpha", remembered: ["Alpha", "Alpha"] });
  });
});

describe("a refused pick", () => {
  test("in a thread with its own model: the thread keeps it, and says so there", async () => {
    const m = await setUp({ own: "Alpha", remembered: "Beta" });
    await m.remove("Gamma");
    m.page.holdAnswer = isWrite;
    m.pick("Gamma");
    await until("both answers are held", () => m.page.heldAnswers.length === 2);
    expect([m.chip(), m.dropdown(), m.notice()]).toEqual(["Alpha", "Gamma", ""]);
    await m.deliver();
    await m.ends({ row: "Alpha", notice: REFUSED, remembered: ["", "Beta"] });
    expect(await m.newThread("fresh")).toBe("Beta");
    expect(m.notice()).toBe("");
  });

  for (const first of ["PUT", "PATCH"]) {
    test(`in an empty thread, the ${first} answered first: the stored preference is back`, async () => {
      const m = await setUp({ remembered: "Beta" });
      await m.remove("Gamma");
      m.page.holdAnswer = (c) => isWrite(c) && c.method !== first;
      m.pick("Gamma");
      await until("the other answer is held", () => m.page.heldAnswers.length === 1);
      await m.settled();
      expect([m.dropdown(), m.notice()]).toEqual(["Beta", first === "PATCH" ? REFUSED : ""]);
      await m.deliver();
      await m.ends({ row: "", shows: "Beta", notice: REFUSED, remembered: ["", "Beta"] });
      expect(m.notice()).toBe("");  // the message's own write was accepted
    });
  }

  test("the thread was deleted in another tab: it says so, and the pick is still remembered", async () => {
    const m = await setUp({ own: "Alpha" });
    await getDb()`DELETE FROM threads WHERE id = ${m.thread.id}`;
    m.pick("Beta");
    await m.page.quiet();
    expect([m.chip(), m.dropdown(), m.notice(), await m.remembered()]).toEqual(["Alpha", "Alpha", REFUSED, ["Beta", "Beta"]]);
  });

  for (const preference of ["is stored", "fails", "never answers"]) {
    test(`in an empty thread, by the thread's write, and the preference's ${preference}: each refusal is told at once`, async () => {
      let status = 0;
      const put = () => (preference === "fails" ? Response.json({ error: "no" }, { status: 500 }) : preference === "is stored" ? undefined : "hang" as const);
      const m = await setUp({ remembered: "Alpha", page: { answer: (c) => (isPut(c) ? put() : isPatch(c) ? Response.json({ error: "no" }, { status }) : undefined) } });
      for (const [refusal, n] of [[403, "Beta"], [409, "Gamma"], [404, "Beta"]] as const) {
        status = refusal;
        m.pick(n);
        expect(m.notice()).toBe("");
        await until(`the ${refusal} is told`, () => m.notice() === REFUSED);
        expect([refusal, m.chip(), m.dropdown()]).toEqual([refusal, "", n]);
      }
    });
  }

  test("in an empty thread, and each write of the thread after it: the sentence stays until one is accepted", async () => {
    let refuse = true;
    const m = await setUp({ page: { answer: (c) => (isPatch(c) && refuse ? Response.json({ error: "no" }, { status: 403 }) : undefined) } });
    m.pick("Beta");
    await m.page.quiet();
    expect([await m.turn(), m.notice()]).toEqual(["m", REFUSED]);
    refuse = false;
    expect([await m.turn(), m.chip(), m.notice()]).toEqual(["beta", "Beta", ""]);
  });

  for (const own of ["", "Alpha"] as const) {
    test(`by the thread's write alone, ${own ? "with a model of its own" : "in an empty thread"}, and another bot is open by then: it says so back there`, async () => {
      const m = await setUp({ own: own || undefined, page: { answer: (c) => (isPatch(c) ? Response.json({ error: "no" }, { status: 403 }) : undefined) } });
      m.page.holdAnswer = isPatch;
      m.pick("Beta");
      await until("the refusal is held", () => m.page.heldAnswers.length === 1);
      await m.toBot(BOT2);
      await m.deliver();
      expect(m.notice()).toBe("");
      await m.toBot(BOT);
      m.page.pickThread(m.thread.id);
      await m.page.quiet();
      expect([m.chip(), m.dropdown(), m.notice(), await m.remembered()]).toEqual([own, own || "Beta", REFUSED, ["Beta", "Beta"]]);
    });
  }

  test("the read of the stored preference does not blank the choice, and a pick made meanwhile wins", async () => {
    const m = await setUp({ remembered: "Beta" });
    await m.remove("Gamma");
    m.page.holdAnswer = isPreferenceRead;
    m.pick("Gamma");
    await until("each refusal has the preference read", () => m.page.heldAnswers.length === 2);
    expect(m.dropdown()).toBe("Gamma");
    m.pick("Alpha");
    await m.deliver();
    await m.ends({ row: "Alpha", remembered: ["Alpha", "Alpha"] });
    expect(await m.newThread("fresh")).toBe("Alpha");
  });

  for (const by of ["bot", "user"]) {
    test(`of another ${by} by now, which remembers the same model: that one keeps it`, async () => {
      const users = [{ userId: USER, username: "Kari" }, { userId: "anna", username: "Anna" }];
      const m = await setUp({ remembered: "Beta", page: { users, answer: (c) => (isPut(c) && c.url.includes(`/${USER}/${BOT}/`) ? Response.json({ error: "no" }, { status: 403 }) : undefined) } });
      await setPreferredConnector(by === "user" ? "anna" : USER, by === "user" ? BOT : BOT2, m.id.Gamma);
      m.page.holdAnswer = isPut;
      m.pick("Gamma");
      if (by === "bot") await m.toBot(BOT2);
      else m.page.choose("#userSelector", "anna");
      await sleep(30);
      await m.settled();
      expect(m.dropdown()).toBe("Gamma");
      await m.deliver();
      expect(m.dropdown()).toBe("Gamma");
    });
  }

  test("of another bot by now: its copy goes, and nothing is said or changed here", async () => {
    const m = await setUp({ remembered: "Beta" });
    await m.remove("Gamma");
    m.page.holdAnswer = isWrite;
    m.pick("Gamma");
    await until("both answers are held", () => m.page.heldAnswers.length === 2);
    await m.toBot(BOT2);
    m.pick("Alpha");
    await m.deliver();
    expect([m.dropdown(), m.notice(), await m.remembered()]).toEqual(["Alpha", "", ["", "Beta"]]);
    await m.toBot(BOT);
    m.page.pickThread(m.thread.id);
    await m.ends({ row: "", shows: "Beta", notice: REFUSED, remembered: ["", "Beta"] });
  });

  for (const later of ["before", "after"]) {
    test(`a later pick in the thread is accepted ${later} the refusal: nothing is said`, async () => {
      const m = await setUp();
      await m.remove("Gamma");
      m.page.holdAnswer = isPatch;
      m.pick("Gamma");
      await until("the first is held", () => m.page.heldAnswers.length === 1);
      await m.settled();
      m.pick("Beta");
      await until("both answers are held", () => m.page.heldAnswers.length === 2);
      await m.deliver(later === "before" ? 1 : 0);
      expect([m.dropdown(), m.notice()]).toEqual(["Beta", ""]);
      await m.deliver();
      await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
    });
  }

  test("a later pick in the thread was accepted, and one was made in another thread since: nothing is said", async () => {
    const m = await setUp({ own: "Alpha" });
    await m.remove("Gamma");
    m.page.holdAnswer = (c) => isPatch(c) && c.body!.connectorId === m.id.Gamma;
    m.pick("Gamma");
    await until("the first is held", () => m.page.heldAnswers.length === 1);
    await m.settled();
    m.pick("Beta");
    await m.settled();
    m.page.pickThread(m.other.id);
    m.pick("Alpha");
    await m.settled();
    await m.deliver();
    expect([m.chip(), m.notice()]).toEqual(["Alpha", ""]);
    m.page.pickThread(m.thread.id);
    await m.ends({ row: "Beta", remembered: ["Alpha", "Alpha"] });
  });

  test("a refusal in another thread meanwhile does not bring an earlier pick back", async () => {
    const m = await setUp();
    await m.remove("Gamma");
    m.page.holdAnswer = isPatch;
    const steps: [string, "Gamma" | "Beta"][] = [[m.other.id, "Gamma"], [m.thread.id, "Gamma"], [m.thread.id, "Beta"]];
    for (const [i, [threadId, n]] of steps.entries()) {
      m.page.pickThread(threadId);
      m.pick(n);
      await until("it is held", () => m.page.heldAnswers.length === i + 1);
      await m.settled();
    }
    for (const which of [0, 1, 0]) await m.deliver(which);
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("an earlier pick in the thread is accepted after the refusal: the thread has that one", async () => {
    const m = await setUp({ own: "Alpha" });
    await m.remove("Gamma");
    m.page.holdAnswer = (c) => isPatch(c) && c.body!.connectorId === m.id.Beta;
    m.pick("Beta");
    m.pick("Gamma");
    await until("the refusal", () => m.notice() === REFUSED);
    await m.deliver();
    await m.ends({ row: "Beta", remembered: ["", "Beta"] });
  });
});

describe("a refused pick made with no thread open", () => {
  /** Its bot is opened again, and the list of threads is still out. */
  async function picked(n: "Gamma" | "" = "Gamma") {
    const m = await setUp({ remembered: "Beta", page: { users: [{ userId: USER, username: "Kari" }, { userId: "anna", username: "Anna" }], answer: (c) => (isPut(c) && !c.body!.connectorId ? Response.json({ error: "no" }, { status: 403 }) : undefined) } });
    await m.remove("Gamma");
    const wiki = await wikiThread();
    m.page.holdAnswer = (c) => isListRead(c) || isPut(c);
    m.page.$(`.bot-pill[data-bot="${BOT}"]`)!.click();
    await until("the list is held", () => m.page.heldAnswers.length === 1);
    m.pick(n);
    await until("the write is held", () => m.page.heldAnswers.length === 2);
    return { ...m, wiki };
  }

  test("the thread that is open by then says so", async () => {
    const m = await picked();
    await m.deliver(0);
    expect([!!m.page.$(".thread-item.active"), m.notice()]).toEqual([true, ""]);
    await m.deliver();
    await m.ends({ row: "", shows: "Beta", notice: REFUSED, remembered: ["", "Beta"] });
  });

  test("also when it was the bot's default, in a thread without a model", async () => {
    const m = await picked("");
    await m.deliver(0);
    await m.deliver();
    await m.ends({ row: "", shows: "Beta", notice: REFUSED, remembered: ["", "Beta"] });
  });

  test("said with none open, then a thread is opened and deleted: it does not come back", async () => {
    const m = await picked();
    await m.deliver(1);
    expect(m.notice()).toBe(REFUSED);
    await m.deliver();
    m.page.$(".thread-item.active .thread-item-delete")!.click();
    await m.page.quiet();
    expect([!!m.page.$(".thread-item.active"), m.notice()]).toEqual([false, ""]);
  });

  for (const next of ["a thread", "the bot"]) {
    test(`with none open by then the empty view says so, until ${next} is opened`, async () => {
      const m = await picked();
      await m.deliver(1);
      expect([!!m.page.$(".thread-item.active"), m.notice(), m.dropdown()]).toEqual([false, REFUSED, "Beta"]);
      if (next === "the bot") m.page.$(`.bot-pill[data-bot="${BOT}"]`)!.click();
      else await m.deliver();
      expect(m.notice()).toBe("");
    });
  }

  test("a wiki thread never says so", async () => {
    const m = await picked();
    await m.deliver(0);
    m.page.pickThread(m.wiki.id);
    await m.deliver();
    expect([m.page.$(".thread-item.active")!.dataset.id, m.notice()]).toEqual([m.wiki.id, ""]);
  });

  for (const then of ["another bot is opened", "another user is picked", "another model is picked"]) {
    test(`${then} before the refusal: nothing is said`, async () => {
      const m = await picked();
      m.page.holdAnswer = isPut;
      await m.deliver(0);
      if (then.includes("bot")) await m.toBot(BOT2);
      else if (then.includes("user")) m.page.choose("#userSelector", "anna");
      else m.pick("Alpha");
      await sleep(30);
      await m.settled();
      await m.deliver();
      expect(m.notice()).toBe("");
    });
  }
});
