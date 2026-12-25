/**
 * The model selector of the served /chat page (`src/test/chat-page.ts`): what
 * the dropdown, the thread's chip, the inspector, the notice and the remembered
 * model say once the server has answered a choice, or has not.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, spyOn, test } from "bun:test";
import { getDb } from "../db/client.ts";
import * as preferencesDb from "../db/chat-preferences.ts";
import * as threadsDb from "../db/threads.ts";
import { BOT, BOT2, USER, openPage, plainThread, setupChatPage, until } from "../test/chat-page.ts";
import { DEFAULT, REFUSED, UNKNOWN, dropdown, isPatch, isPut, makeModels, notice, patches, runsOn, setUp, setupChatModels, spied, threadWriteFails } from "../test/chat-models.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();
setupChatModels();

describe("a pick in the dropdown, on a thread that runs on Alpha", () => {
  const cases = [
    ["accepted", "server", ""],
    ["of a model that is deleted", "gone", REFUSED],
    ["that fails in the database", "fails", UNKNOWN],
    ["with no answer in time", "hangs", UNKNOWN],
  ] as const;
  for (const [what, answer, text] of cases) {
    test(what, async () => {
      const m = await setUp({ own: "Alpha", answer: (c) => (answer === "hangs" && isPatch(c) ? "hang" : undefined) });
      if (answer === "gone") await m.remove("Beta");
      if (answer === "fails") threadWriteFails();
      m.pick("Beta");
      expect(m.shown()).toEqual({ dropdown: "Beta", chip: "Alpha", inspector: "beta", notice: "" });
      expect(dropdown(m.page).disabled).toBe(true);
      await m.page.quiet();
      expect(m.page.limits).toEqual(answer === "hangs" ? [10_000] : []);
      const row = text ? "Alpha" : "Beta";
      await m.ends({ row, notice: text, remembered: text ? ["", ""] : ["Beta", "Beta"] });
    });
  }

  test("only the route's own refusals are one, and only its own yes is a yes", async () => {
    const json = (status: number, body: object = { error: "no" }) => () => Response.json(body, { status });
    const page = (status: number) => () => new Response("<html>Log in</html>", { status, headers: { "content-type": "text/html" } });
    const answers: [what: string, answer: () => Response, notice: string][] = [
      ["403", json(403), REFUSED], ["404", json(404), REFUSED], ["409", json(409), REFUSED],
      ["401", json(401), UNKNOWN], ["408", json(408), UNKNOWN], ["429", json(429), UNKNOWN],
      ["a login page", page(200), UNKNOWN], ["a proxy's own 404 page", page(404), UNKNOWN], ["200 without a word on it", json(200, {}), UNKNOWN], ["200 that does not name the model", json(200, { ok: true }), UNKNOWN],
    ];
    let answer!: () => Response;
    const m = await setUp({ own: "Alpha", answer: (c) => (isPatch(c) ? answer() : undefined) });
    for (const [what, given, text] of answers) {
      answer = given;
      m.pick("Beta");
      await m.page.quiet();
      expect([what, m.shown(), dropdown(m.page).disabled, await m.remembered()]).toEqual([what, runsOn("Alpha", text), false, ["", ""]]);
    }
    expect(patches(m.page).length).toBe(answers.length);
    await m.ends({ row: "Alpha", notice: UNKNOWN, remembered: ["", ""] });
  });

  test("nothing is remembered before the thread has accepted it", async () => {
    const m = await setUp({ own: "Alpha", hold: ["Beta"] });
    m.pick("Beta");
    await m.out("Beta");
    await m.page.quiet(1);
    expect(await m.remembered()).toEqual(["", ""]);
    m.page.pickThread(m.other.id);
    expect(m.shown()).toEqual({ dropdown: "", chip: "", inspector: DEFAULT, notice: "" });
    await m.release("Beta");
    await m.ends({ row: "", shows: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("refused, and then an accepted one: no notice is left, and nothing says otherwise", async () => {
    const m = await setUp({ own: "Alpha", hold: ["Gamma"] });
    await m.remove("Beta");
    m.pick("Beta");
    await m.page.quiet();
    expect(m.shown()).toEqual(runsOn("Alpha", REFUSED));
    m.pick("Gamma");
    expect(m.shown().notice).toBe("");
    await m.release("Gamma");
    await m.ends({ row: "Gamma", remembered: ["Gamma", "Gamma"] });
  });

  test("refused: the next message in that thread takes the notice away", async () => {
    const m = await setUp({ own: "Alpha" });
    await m.remove("Beta");
    m.pick("Beta");
    await m.page.quiet();
    await m.send("Hello");
    await m.ends({ row: "Alpha", remembered: ["", ""] });
  });

  test("not known: a message changes nothing about that, so the notice stays", async () => {
    const m = await setUp({ own: "Alpha" });
    threadWriteFails();
    m.pick("Beta");
    await m.page.quiet();
    await m.send("Hello");
    await m.ends({ row: "Alpha", notice: UNKNOWN, remembered: ["", ""] });
  });

  test("the bot's default", async () => {
    const m = await setUp({ own: "Alpha", remembered: "Alpha" });
    m.pick("");
    await m.ends({ row: "", remembered: ["", ""] });
  });

  for (const elsewhere of ["nothing else has it", "the reader has put it in the message box"] as const) {
    test(`the keyboard focus, when ${elsewhere}`, async () => {
      const m = await setUp({ own: "Alpha" });
      dropdown(m.page).focus();
      m.pick("Beta");
      // A browser takes it from a disabled element. Here another element has to.
      m.page.box().focus();
      if (elsewhere === "nothing else has it") m.page.box().blur();
      await m.page.quiet();
      expect(m.page.$(":focus")?.id).toBe(elsewhere === "nothing else has it" ? "connectorDropdown" : "chatInput");
      // It is given back once: later the reader can leave it.
      m.page.box().focus();
      m.page.box().blur();
      m.page.pickThread(m.other.id);
      expect(m.page.$(":focus")?.id).not.toBe("connectorDropdown");
    });
  }

  test("a pick without the focus does not take it", async () => {
    const m = await setUp({ own: "Alpha" });
    m.pick("Beta");
    await m.page.quiet();
    expect(m.page.$(":focus")?.id).not.toBe("connectorDropdown");
  });
});

describe("a pick that is answered while the reader is elsewhere", () => {
  test("refused, in another thread: nothing there, and the notice is there on return", async () => {
    const m = await setUp({ own: "Alpha", hold: ["Beta"] });
    await m.remove("Beta");
    m.pick("Beta");
    m.page.pickThread(m.other.id);
    expect(dropdown(m.page).disabled).toBe(true);
    await m.release("Beta");
    expect(m.shown()).toEqual({ dropdown: "", chip: "", inspector: DEFAULT, notice: "" });
    expect(dropdown(m.page).disabled).toBe(false);
    m.page.pickThread(m.thread.id);
    expect(m.shown()).toEqual(runsOn("Alpha", REFUSED));
    m.page.pickThread(m.other.id);
    expect(m.shown().notice).toBe("");
    m.page.pickThread(m.thread.id);
    await m.ends({ row: "Alpha", notice: REFUSED, remembered: ["", ""] });
  });

  test("accepted, in another thread: that one shows what is remembered now", async () => {
    const m = await setUp({ own: "Alpha", hold: ["Beta"] });
    m.pick("Beta");
    m.page.pickThread(m.other.id);
    await m.release("Beta");
    expect(m.shown()).toEqual({ dropdown: "Beta", chip: "", inspector: "beta", notice: "" });
    m.page.pickThread(m.thread.id);
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  for (const accepted of [true, false]) {
    test(`${accepted ? "accepted" : "refused"}, at another bot: nothing of it there, and it is remembered for its own bot only when accepted`, async () => {
      const m = await setUp({ own: "Alpha", hold: ["Beta"] });
      await threadsDb.switchThread(USER, BOT2, "main");
      await m.remember(BOT2, "Gamma");
      m.pick("Beta");
      await m.toBot(BOT2);
      const there = { dropdown: "Gamma", chip: "", inspector: "gamma", notice: "" };
      expect(m.shown()).toEqual(there);
      expect(dropdown(m.page).disabled).toBe(false);
      if (!accepted) await m.remove("Beta");
      await m.release("Beta");
      expect(m.shown()).toEqual(there);
      expect(await m.remembered(BOT2)).toEqual(["", "Gamma"]);
      await m.toBot(BOT);
      m.page.pickThread(m.thread.id);
      await m.ends(accepted ? { row: "Beta", remembered: ["Beta", "Beta"] } : { row: "Alpha", notice: REFUSED, remembered: ["", ""] });
    });

    test(`${accepted ? "accepted" : "refused"}, after a switch to another bot and back: it counts as if the reader had stayed`, async () => {
      const m = await setUp({ own: "Alpha", hold: ["Beta"] });
      await threadsDb.switchThread(USER, BOT2, "main");
      m.pick("Beta");
      await m.toBot(BOT2);
      await m.toBot(BOT);
      m.page.pickThread(m.thread.id);
      expect(m.shown()).toEqual({ dropdown: "Beta", chip: "Alpha", inspector: "beta", notice: "" });
      expect(dropdown(m.page).disabled).toBe(true);
      if (!accepted) await m.remove("Beta");
      await m.release("Beta");
      expect(m.shown()).toEqual(accepted ? runsOn("Beta") : runsOn("Alpha", REFUSED));
      expect(dropdown(m.page).disabled).toBe(false);
      m.page.pickThread(m.other.id);
      await m.ends({ row: "", shows: accepted ? "Beta" : "", remembered: accepted ? ["Beta", "Beta"] : ["", ""] });
    });
  }

  test("accepted, after a switch to another user: that one's remembered model stays", async () => {
    const m = await setUp({ own: "Alpha", hold: ["Beta"], page: { users: [{ userId: USER, username: "Kari" }, { userId: "olav", username: "Olav" }], storage: { [`muninn-chat-user-${BOT}`]: USER } } });
    const his = await threadsDb.switchThread("olav", BOT, "main");
    await m.remember(BOT, "Gamma", "olav");
    m.pick("Beta");
    m.page.choose("#userSelector", "olav");
    await until("his thread", () => m.page.$(".thread-item.active")?.dataset.id === his.id);
    expect(dropdown(m.page).disabled).toBe(false);
    await m.release("Beta");
    expect(m.shown()).toEqual({ dropdown: "Gamma", chip: "", inspector: "gamma", notice: "" });
    expect((await preferencesDb.getChatPreferences("olav", BOT)).preferredConnectorId).toBe(m.id.Gamma);
    expect((await m.remembered())[1]).toBe("Beta");
  });

  test("a second pick at the other bot is the open one, also when the first is answered", async () => {
    const m = await setUp({ own: "Alpha", hold: ["Beta", "Gamma"] });
    await threadsDb.switchThread(USER, BOT2, "main");
    m.pick("Beta");
    await m.toBot(BOT2);
    m.pick("Gamma");
    await m.out("Gamma");
    await m.release("Beta");
    expect(m.shown()).toEqual({ dropdown: "Gamma", chip: "", inspector: "gamma", notice: "" });
    expect(dropdown(m.page).disabled).toBe(true);
    await m.release("Gamma");
    expect(m.shown()).toEqual(runsOn("Gamma"));
    expect([await m.threadHas(), await m.remembered(BOT2), await m.remembered()]).toEqual(["Gamma", ["Gamma", "Gamma"], ["Beta", "Beta"]]);
  });
});

describe("a pick with no thread open: what is remembered decides", () => {
  for (const [what, text] of [["accepted", ""], ["of a model that is deleted", REFUSED], ["that fails in the database", UNKNOWN]] as const) {
    test(what, async () => {
      const beta = (await makeModels()).Beta;
      const page = await openPage();
      await until("the empty list", () => page.$("#threadList")!.textContent === "No threads");
      if (text === REFUSED) await getDb()`DELETE FROM connectors WHERE id = ${beta}`;
      if (text === UNKNOWN) spied(spyOn(preferencesDb, "setPreferredConnector")).mockRejectedValueOnce(new Error("connection lost"));
      page.choose("#connectorDropdown", beta);
      expect(dropdown(page).disabled).toBe(true);
      await page.quiet();
      expect([dropdown(page).value, dropdown(page).disabled, notice(page)]).toEqual([text ? "" : beta, false, text]);
      expect(page.storage.getItem(`muninn-connector-${BOT}`)).toBe(text ? null : beta);
      expect(page.calls.filter(isPut).length).toBe(1);
      page.$(`.bot-pill[data-bot="${BOT2}"]`)!.click();
      await page.quiet();
      expect(notice(page)).toBe("");
    });
  }

  test("a 200 that is not the route's own yes is none", async () => {
    const beta = (await makeModels()).Beta;
    const page = await openPage({ answer: (c) => (isPut(c) ? Response.json({}) : undefined) });
    await until("the empty list", () => page.$("#threadList")!.textContent === "No threads");
    page.choose("#connectorDropdown", beta);
    await page.quiet();
    expect([dropdown(page).value, notice(page), page.storage.getItem(`muninn-connector-${BOT}`)]).toEqual(["", UNKNOWN, null]);
  });

  test("refused: another pick takes the notice away", async () => {
    const id = await makeModels();
    const page = await openPage();
    await until("the empty list", () => page.$("#threadList")!.textContent === "No threads");
    await getDb()`DELETE FROM connectors WHERE id = ${id.Beta}`;
    page.choose("#connectorDropdown", id.Beta);
    await page.quiet();
    expect(notice(page)).toBe(REFUSED);
    page.choose("#connectorDropdown", id.Gamma);
    expect(notice(page)).toBe("");
    await page.quiet();
    expect([dropdown(page).value, notice(page)]).toEqual([id.Gamma, ""]);
  });

  test("refused after a switch to another bot: nothing is said there", async () => {
    const beta = (await makeModels()).Beta;
    let go!: () => void;
    const page = await openPage({ answer: (c) => (isPut(c) ? new Promise<undefined>((r) => (go = () => r(undefined))) : undefined) });
    await until("the empty list", () => page.$("#threadList")!.textContent === "No threads");
    await getDb()`DELETE FROM connectors WHERE id = ${beta}`;
    page.choose("#connectorDropdown", beta);
    await until("the pick is out", () => !!go);
    page.$(`.bot-pill[data-bot="${BOT2}"]`)!.click();
    await until("the other bot", () => page.$(`.bot-pill[data-bot="${BOT2}"]`)!.classList.contains("active"));
    await page.quiet(1);
    expect(dropdown(page).disabled).toBe(false);
    go();
    await page.quiet();
    expect([dropdown(page).value, notice(page)]).toEqual(["", ""]);
  });

  test("refused once a thread has been opened: it says so there", async () => {
    const beta = (await makeModels()).Beta;
    const t = await plainThread();
    const go: (() => void)[] = [];
    // The list of threads, and then the pick, wait for the test.
    const page = await openPage({ answer: (c) => (c.url.startsWith("/chat/threads/") || isPut(c) ? new Promise<undefined>((r) => go.push(() => r(undefined))) : undefined) });
    await until("the list is asked for", () => go.length === 1);
    await getDb()`DELETE FROM connectors WHERE id = ${beta}`;
    page.choose("#connectorDropdown", beta);
    await until("the pick is out", () => go.length === 2);
    go[0]!();
    await until("the thread is open", () => page.$(".thread-item.active")?.dataset.id === t.id);
    go[1]!();
    await page.quiet();
    expect([dropdown(page).value, notice(page)]).toEqual(["", REFUSED]);
  });

  test("with no user to remember it for: this browser does", async () => {
    const beta = (await makeModels()).Beta;
    const page = await openPage({ users: [] });
    await until("the list", () => page.$("#threadList")!.textContent === "Select a bot" && dropdown(page).options.length > 1 && !dropdown(page).disabled);
    page.choose("#connectorDropdown", beta);
    await page.quiet();
    expect([dropdown(page).value, dropdown(page).disabled, notice(page)]).toEqual([beta, false, ""]);
    expect(page.storage.getItem(`muninn-connector-${BOT}`)).toBe(beta);
    expect(page.calls.filter(isPut)).toEqual([]);
  });
});
