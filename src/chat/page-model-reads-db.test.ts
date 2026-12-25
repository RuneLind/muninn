/**
 * The model selector of the served /chat page (`src/test/chat-page.ts`): a
 * list, a remembered model or a conversation read at the wrong moment, where
 * the keyboard and the messages stand, and which model is remembered.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import * as preferencesDb from "../db/chat-preferences.ts";
import { createConnector } from "../db/connectors.ts";
import * as threadsDb from "../db/threads.ts";
import { BOT, BOT2, USER, autoAnswer, openPage, plainThread, setupChatPage, until, type Call } from "../test/chat-page.ts";
import { REFUSED, dropdown, isListRead, isPreferenceRead, isPut, makeModels, newThread, notice, pageModels, setUp, setupChatModels } from "../test/chat-models.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();
setupChatModels();

describe("a read of something else at the wrong moment", () => {
  const creating = (c: Call) => c.method === "POST" && c.url === "/chat/threads";
  /** A thread is being created, its window is closed, and the bot is clicked again. */
  async function slowThread() {
    let create!: () => void;
    const m = await setUp({ own: "Beta", remembered: "Alpha", answer: (c) => (creating(c) ? new Promise<undefined>((r) => (create = () => r(undefined))) : undefined) });
    newThread(m.page, "fresh");
    await until("it is being created", () => !!create);
    m.page.$("#threadModalCancel")!.click();
    m.page.holdAnswer = isPreferenceRead;
    m.page.$(`.bot-pill[data-bot="${BOT}"]`)!.click();
    await until("the preference is read", () => m.page.heldAnswers.length === 1);
    return { ...m, create };
  }

  test("a thread is created while the bot is being opened again: it is in the list, and the page works", async () => {
    const m = await slowThread();
    m.create();
    await m.page.quiet(1);
    await m.deliver();
    expect(m.page.all(".thread-item-name").map((e) => e.textContent).sort()).toEqual(["fresh", "other", "work"]);
    m.page.pickThread(m.thread.id);
    await m.ends({ row: "Beta", remembered: ["", "Alpha"] });
  });

  test("the same when the socket has brought the conversation back by then: the dropdown is not left disabled", async () => {
    const m = await slowThread();
    m.page.drop();
    await m.page.reconnected(2);
    await m.page.quiet(2);
    m.create();
    await until("the new thread is open", () => !!m.page.$(".thread-item.active"));
    await m.page.quiet(1);
    await m.deliver();
    await m.ends({ row: "", shows: "Alpha", remembered: ["", "Alpha"] });
  });

  for (const when of ["while the remembered model is read", "just before, and is still being saved"] as const) {
    test(`a pick is accepted ${when}: it wins over what was read`, async () => {
      let save: (() => void) | undefined;
      const saving = when.startsWith("just");
      const m = await setUp({ own: "Alpha", remembered: "Alpha", hold: ["Beta"], answer: (c) => (saving && isPut(c) ? new Promise<undefined>((r) => (save = () => r(undefined))) : undefined) });
      await threadsDb.switchThread(USER, BOT2, "main");
      m.pick("Beta");
      await m.toBot(BOT2);
      if (saving) {
        m.held.splice(0)[0]!.go();
        await until("it is being saved", () => !!save);
      }
      m.page.holdAnswer = isPreferenceRead;
      m.page.$(`.bot-pill[data-bot="${BOT}"]`)!.click();
      await until("it is read", () => m.page.heldAnswers.length === 1);
      if (!saving) {
        m.held.splice(0)[0]!.go();
        await m.page.quiet(1);
      }
      save?.();
      m.page.holdAnswer = null;
      m.page.heldAnswers.splice(0).forEach((go) => go());
      await until("a thread", () => !!m.page.$(".thread-item.active"));
      m.page.pickThread(m.other.id);
      await m.ends({ row: "", shows: "Beta", remembered: ["Beta", "Beta"] });
    });
  }

  for (const last of ["first", "second"]) {
    test(`two bots clicked in turn, the ${last} one's remembered model answered last: the second keeps its own`, async () => {
      const m = await setUp({ remembered: "Alpha" });
      await threadsDb.switchThread(USER, BOT2, "main");
      await m.remember(BOT2, "Gamma");
      m.page.holdAnswer = (c) => c.method === "GET" && c.url.startsWith("/chat/preferences/");
      for (const [n, botName] of [BOT, BOT2].entries()) {
        m.page.$(`.bot-pill[data-bot="${botName}"]`)!.click();
        await until("it is read", () => m.page.heldAnswers.length === n + 1);
      }
      if (last === "first") m.page.heldAnswers.reverse();
      m.page.heldAnswers.shift()!();
      await m.page.quiet(1);
      expect(dropdown(m.page).disabled).toBe(last === "second");
      await m.deliver();
      await until("a thread", () => !!m.page.$(".thread-item.active"));
      expect([m.shown().dropdown, dropdown(m.page).disabled]).toEqual(["Gamma", false]);
    });
  }

  test("a pick at another bot is accepted while this one's remembered model is read: it is not used here", async () => {
    const m = await setUp({ own: "Alpha", hold: ["Beta"] });
    await threadsDb.switchThread(USER, BOT2, "main");
    await m.remember(BOT2, "Gamma");
    m.pick("Beta");
    await m.out("Beta");
    m.page.holdAnswer = (c) => c.url === `/chat/preferences/${USER}/${BOT2}`;
    m.page.$(`.bot-pill[data-bot="${BOT2}"]`)!.click();
    await until("it is read", () => m.page.heldAnswers.length === 1);
    await m.release("Beta");
    await m.deliver();
    await until("a thread", () => !!m.page.$(".thread-item.active"));
    expect(m.shown().dropdown).toBe("Gamma");
    expect([await m.remembered(), await m.remembered(BOT2)]).toEqual([["Beta", "Beta"], ["", "Gamma"]]);
  });

  test("a list of threads read before a pick was accepted, and answered after: the thread keeps the pick", async () => {
    const m = await setUp({ own: "Alpha", hold: ["Beta"] });
    m.pick("Beta");
    await m.out("Beta");
    m.page.holdAnswer = isListRead;
    newThread(m.page, "fresh");
    await until("the list is read", () => m.page.heldAnswers.length === 1);
    await m.release("Beta");
    await m.deliver();
    m.page.pickThread(m.thread.id);
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("the keyboard focus does not come back in another thread", async () => {
    const m = await setUp({ own: "Alpha", hold: ["Beta"] });
    dropdown(m.page).focus();
    m.pick("Beta");
    // What a browser does to a disabled element's focus.
    m.page.box().focus();
    m.page.box().blur();
    m.page.pickThread(m.other.id);
    await m.release("Beta");
    expect(m.page.$(":focus")?.id).not.toBe("connectorDropdown");
    m.page.pickThread(m.thread.id);
    expect(m.page.$(":focus")?.id).not.toBe("connectorDropdown");
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("a notice comes and goes: a reader at the end of the messages stays there, one further up stays put", async () => {
    const m = await setUp({ own: "Alpha" });
    const list = m.page.$("#chatMessages")!;
    // happy-dom lays nothing out: 1000 px of messages in 400 px, 40 of them the notice's.
    Object.defineProperty(list, "scrollHeight", { value: 1000 });
    Object.defineProperty(list, "clientHeight", { get: () => (notice(m.page) ? 360 : 400) });
    let top = 600;
    Object.defineProperty(list, "scrollTop", { get: () => top, set: (v: number) => { top = Math.min(v, 1000 - list.clientHeight); } });
    await m.remove("Beta");
    m.pick("Beta");
    await m.page.quiet();
    expect([m.shown().notice, top]).toEqual([REFUSED, 640]);
    m.pick("Gamma");
    await m.page.quiet();
    expect([m.shown().notice, top]).toEqual(["", 600]);
    top = 100;
    m.pick("Beta");
    await m.page.quiet();
    expect([m.shown().notice, top]).toEqual([REFUSED, 100]);
    await m.ends({ row: "Gamma", notice: REFUSED, remembered: ["Gamma", "Gamma"] });
  });
});

describe("the remembered model", () => {
  test("this browser's copy names a model that is gone: it is dropped, and not sent to the server", async () => {
    const id = await makeModels();
    await plainThread();
    const gone = "00000000-0000-4000-8000-000000000000";
    const page = await openPage({ storage: { [`muninn-connector-${BOT}`]: gone } });
    await until("a thread", () => !!page.$(".thread-item.active"));
    await page.quiet();
    expect([dropdown(page).value, page.calls.filter(isPut)]).toEqual(["", []]);
    expect(Object.values(id)).not.toContain(gone);
  });

  test("the server names a model made after the page was loaded: the bot's default, in the dropdown and for a message", async () => {
    const m = await setUp();
    const late = await createConnector({ name: "Late", connectorType: "openai-compat", model: "late" });
    await preferencesDb.setPreferredConnector(USER, BOT, late.id);
    await m.toBot(BOT);
    m.page.pickThread(m.thread.id);
    await m.page.quiet();
    expect(m.shown().inspector).toBe("m");
    expect(dropdown(m.page).selectedIndex).toBe(0);
    expect(await m.turn()).toBe("m");
  });

  test("the server has none: this browser's copy is used and stored there", async () => {
    const id = await makeModels();
    await plainThread();
    autoAnswer.on = true;
    const page = await openPage({ storage: { [`muninn-connector-${BOT}`]: id.Beta, "muninn-skip-extractions": "1" } });
    await until("a thread", () => !!page.$(".thread-item.active"));
    await pageModels(page, id).ends({ row: "", shows: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("a failed read is no «none is stored»: this browser's copy does not replace what is", async () => {
    const id = await makeModels();
    await plainThread();
    await preferencesDb.setPreferredConnector(USER, BOT, id.Alpha);
    await getDb()`ALTER TABLE chat_preferences RENAME COLUMN preferred_connector_id TO away`;
    const page = await openPage({ storage: { [`muninn-connector-${BOT}`]: id.Beta } }).finally(async () => {
      await Bun.sleep(300);
      await getDb()`ALTER TABLE chat_preferences RENAME COLUMN away TO preferred_connector_id`;
    });
    await until("a thread", () => !!page.$(".thread-item.active"));
    await page.quiet();
    expect([dropdown(page).value, page.calls.filter(isPut)]).toEqual([id.Beta, []]);
    expect((await preferencesDb.getChatPreferences(USER, BOT)).preferredConnectorId).toBe(id.Alpha);
  });

  test("a server with no models: there is no selector", async () => {
    await getDb()`DELETE FROM connectors`;
    await plainThread();
    const page = await openPage();
    await until("a thread", () => !!page.$(".thread-item.active"));
    await page.quiet();
    expect(page.$("#connectorSelector")!.style.display).toBe("none");
  });

  test("on a thread from the wiki reader it is not used, but a pick made there is, also by the message sent with it", async () => {
    const m = await setUp({ remembered: "Alpha", search: "&src=wiki", hold: ["Beta"] });
    m.pick("Beta");
    m.page.send("Hello");
    await m.out("Beta", 2);
    await m.release("Beta");
    await m.release("Beta");
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });
});
