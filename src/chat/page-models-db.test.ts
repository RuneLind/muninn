/**
 * The model selector of the served /chat page (`src/test/chat-page.ts`): what
 * the dropdown, the thread's chip, the inspector, the notice and the remembered
 * model say once the server has answered a choice, or has not.
 *
 * Its own process: it mocks the embedding module.
 */
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { getDb } from "../db/client.ts";
import * as preferencesDb from "../db/chat-preferences.ts";
import { Hono } from "hono";
import type { Config } from "../config.ts";
import { createConnector } from "../db/connectors.ts";
import * as threadsDb from "../db/threads.ts";
import { createChatRoutes } from "./routes.ts";
import { BOT, BOT2, USER, openPage, openThread, plainThread, setupChatPage, stored, until, wikiThread, type Call, type Page, type PageOptions } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();
const spies: { mockRestore: () => void }[] = [];
afterEach(() => { for (const s of spies.splice(0)) s.mockRestore(); });

const NAMES = ["Alpha", "Beta", "Gamma"] as const;
type Name = (typeof NAMES)[number];
/** The bot's own model in the inspector (`setupChatPage`). */
const DEFAULT = "m";

const REFUSED = "The model was not changed: the server did not accept the choice.";
const UNKNOWN = "The model may not have been changed: the server gave no clear answer. Reload the page to see which one it is.";
const STAMP_REFUSED = "The server did not accept the remembered model, so this thread answers with the bot’s default.";
const STAMP_UNKNOWN = "The server gave no clear answer about the remembered model, so this thread may answer with the bot’s default. The next message tries it again.";

/** The next write of a thread's model fails in the database. */
const threadWriteFails = () => void spies.push(spyOn(threadsDb, "updateThreadConnector").mockRejectedValueOnce(new Error("connection lost")));
const isPatch = (c: Call) => c.method === "PATCH" && c.url.endsWith("/connector");
const patches = (page: Page) => page.calls.filter(isPatch);
const sends = (page: Page) => page.calls.filter((c) => c.method === "POST" && c.url.endsWith("/messages")).length;
const dropdown = (page: Page) => page.$("#connectorDropdown") as unknown as HTMLSelectElement;

async function makeModels() {
  await getDb()`DELETE FROM connectors`;
  const id = {} as Record<Name, string>;
  for (const n of NAMES) id[n] = (await createConnector({ name: n, connectorType: "claude-cli", model: n.toLowerCase() })).id;
  return id;
}

/**
 * A page on a thread. `own` is the thread's model, `remembered` the user's for
 * the bot. A request for the model of a thread that names one in `hold` reaches
 * the server when the test calls `release`; `answer` stands in for the server.
 */
async function setUp(opts: { own?: Name; remembered?: Name; hold?: Name[]; answer?: PageOptions["answer"]; page?: PageOptions; search?: string } = {}) {
  const id = await makeModels();
  const nameOf = (connectorId: unknown) => NAMES.find((n) => id[n] === connectorId) ?? "";
  const remember = (botName: string, n: Name, userId = USER) => getDb()`INSERT INTO chat_preferences (user_id, bot_name, preferred_connector_id) VALUES (${userId}, ${botName}, ${id[n]})`;
  const other = await threadsDb.switchThread(USER, BOT, "other");
  const thread = await plainThread();
  if (opts.own) await getDb()`UPDATE threads SET connector_id = ${id[opts.own]} WHERE id = ${thread.id}`;
  if (opts.remembered) await remember(BOT, opts.remembered);
  const held: { name: string; go: () => void }[] = [];
  const pageOpts: PageOptions = { ...opts.page, answer: (c) => {
    const name = isPatch(c) ? nameOf(c.body!.connectorId) : "";
    if (!opts.hold?.includes(name as Name)) return opts.answer?.(c);
    return new Promise<Response | undefined>((r) => held.push({ name, go: () => r(opts.answer?.(c) as Response | undefined) }));
  } };
  // Not by a link: opening a linked thread sends the remembered model at once.
  const page = await (opts.search ? openThread(thread.id, pageOpts, opts.search) : openPage(pageOpts));
  await until("a thread is open", () => !!page.$(".thread-item.active"));
  if (!opts.search) page.pickThread(thread.id);
  await page.quiet();
  const m = {
    page, thread, other, id, remember, held,
    pick: (n: Name | "") => page.choose("#connectorDropdown", n ? id[n] : ""),
    /** The model is deleted from the database while the page still offers it. */
    remove: (n: Name) => getDb()`DELETE FROM connectors WHERE id = ${id[n]}`,
    async out(n: Name, times = 1) { await until(`${n} is out`, () => held.filter((h) => h.name === n).length === times); },
    /** Lets the oldest held request for the model through. */
    async release(n: Name) {
      await m.out(n, Math.max(1, held.filter((h) => h.name === n).length));
      held.splice(held.findIndex((h) => h.name === n), 1)[0]!.go();
      await page.quiet(held.length);
    },
    toBot: async (bot: string) => {
      page.$(`.bot-pill[data-bot="${bot}"]`)!.click();
      await until("the bot's thread", () => !!page.$(".thread-item.active"));
      await page.quiet(held.length);
    },
    shown: () => ({
      dropdown: nameOf(dropdown(page).value),
      chip: page.$(".thread-item.active .thread-chip:not(.count)")?.textContent ?? "",
      inspector: page.$("#inspectorContent .ins-info-value-mono")!.textContent,
      notice: notice(page),
    }),
    threadHas: async (threadId = thread.id) => nameOf((await threadsDb.getThreadById(threadId))!.connectorId),
    /** In this browser, and on the server. */
    remembered: async (bot = BOT) => [
      nameOf(page.storage.getItem(`muninn-connector-${bot}`)),
      nameOf((await preferencesDb.getChatPreferences(USER, bot)).preferredConnectorId),
    ],
    async send(text: string) {
      const n = sends(page);
      page.send(text);
      await until("sent", () => sends(page) > n);
      await page.quiet(held.length);
    },
  };
  return m;
}
const notice = (page: Page) => page.$("#chatModelNotice:not([hidden])")?.textContent ?? "";
/** The four places when the thread runs on this model. */
const runsOn = (n: Name, text = "") => ({ dropdown: n, chip: n, inspector: n.toLowerCase(), notice: text });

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
      expect(await m.threadHas()).toBe(text ? "Alpha" : "Beta");
      expect(m.shown()).toEqual(runsOn(text ? "Alpha" : "Beta", text));
      expect(dropdown(m.page).disabled).toBe(false);
      expect(await m.remembered()).toEqual(text ? ["", ""] : ["Beta", "Beta"]);
    });
  }

  test("only the route's own refusals are one, and only its own yes is a yes", async () => {
    const json = (status: number, body: object = { error: "no" }) => () => Response.json(body, { status });
    const page = (status: number) => () => new Response("<html>Log in</html>", { status, headers: { "content-type": "text/html" } });
    const answers: [what: string, answer: () => Response, notice: string][] = [
      ["403", json(403), REFUSED], ["404", json(404), REFUSED], ["409", json(409), REFUSED],
      ["401", json(401), UNKNOWN], ["408", json(408), UNKNOWN], ["429", json(429), UNKNOWN],
      ["a login page", page(200), UNKNOWN], ["a proxy's own 404 page", page(404), UNKNOWN], ["200 without a word on it", json(200, {}), UNKNOWN],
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
    expect(await m.remembered()).toEqual(["Beta", "Beta"]);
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
    expect(m.shown()).toEqual(runsOn("Gamma"));
    expect(await m.threadHas()).toBe("Gamma");
  });

  test("refused: the next message in that thread takes the notice away", async () => {
    const m = await setUp({ own: "Alpha" });
    await m.remove("Beta");
    m.pick("Beta");
    await m.page.quiet();
    await m.send("Hello");
    expect(m.shown()).toEqual(runsOn("Alpha"));
  });

  test("not known: a message changes nothing about that, so the notice stays", async () => {
    const m = await setUp({ own: "Alpha" });
    threadWriteFails();
    m.pick("Beta");
    await m.page.quiet();
    await m.send("Hello");
    expect(m.shown()).toEqual(runsOn("Alpha", UNKNOWN));
  });

  test("the bot's default", async () => {
    const m = await setUp({ own: "Alpha", remembered: "Alpha" });
    m.pick("");
    await m.page.quiet();
    expect(await m.threadHas()).toBe("");
    expect(m.shown()).toEqual({ dropdown: "", chip: "", inspector: DEFAULT, notice: "" });
    expect(await m.remembered()).toEqual(["", ""]);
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
  });

  test("accepted, in another thread: that one shows what is remembered now", async () => {
    const m = await setUp({ own: "Alpha", hold: ["Beta"] });
    m.pick("Beta");
    m.page.pickThread(m.other.id);
    await m.release("Beta");
    expect(m.shown()).toEqual({ dropdown: "Beta", chip: "", inspector: "beta", notice: "" });
    m.page.pickThread(m.thread.id);
    expect(m.shown()).toEqual(runsOn("Beta"));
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
      expect(await m.remembered()).toEqual(accepted ? ["Beta", "Beta"] : ["", ""]);
      await m.toBot(BOT);
      m.page.pickThread(m.thread.id);
      expect(m.shown()).toEqual(accepted ? runsOn("Beta") : runsOn("Alpha", REFUSED));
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
      expect(m.shown().dropdown).toBe(accepted ? "Beta" : "");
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
  });
});

describe("the remembered model, sent for a thread with none before a message", () => {
  test("accepted: the thread has it", async () => {
    const m = await setUp({ remembered: "Alpha" });
    await m.send("Hello");
    expect(await m.threadHas()).toBe("Alpha");
    expect(m.shown()).toEqual(runsOn("Alpha"));
  });

  test("refused: the thread says it runs on the bot's default for as long as it does, and it is not tried again", async () => {
    const m = await setUp({ remembered: "Alpha" });
    await m.remove("Alpha");
    expect(m.shown().dropdown).toBe("Alpha");
    await m.send("Hello");
    const onDefault = { dropdown: "", chip: "", inspector: DEFAULT, notice: STAMP_REFUSED };
    expect(m.shown()).toEqual(onDefault);
    expect(sends(m.page)).toBe(1);
    await until("it is stored", async () => (await stored(m.thread.id, "user")) > 0);
    await m.send("And again");
    expect(patches(m.page).length).toBe(1);
    expect(m.shown()).toEqual(onDefault);
    // Another thread with none still gets the remembered one.
    m.page.pickThread(m.other.id);
    expect(m.shown()).toMatchObject({ dropdown: "Alpha", notice: "" });
    m.page.pickThread(m.thread.id);
    m.pick("Beta");
    expect(m.shown().notice).toBe("");
    await m.page.quiet();
    expect(m.shown()).toEqual(runsOn("Beta"));
  });

  test("a database error, once: it may, the message is sent once, and the next one saves it", async () => {
    const m = await setUp({ remembered: "Alpha" });
    threadWriteFails();
    await m.send("Hello");
    expect(m.shown()).toEqual({ dropdown: "Alpha", chip: "", inspector: "alpha", notice: STAMP_UNKNOWN });
    await until("it is stored", async () => (await stored(m.thread.id, "user")) > 0);
    expect(sends(m.page)).toBe(1);
    await m.send("And again");
    expect(await m.threadHas()).toBe("Alpha");
    expect(m.shown()).toEqual(runsOn("Alpha"));
  });

  test("no answer in time: it may, and the message is sent", async () => {
    const m = await setUp({ remembered: "Alpha", answer: (c) => (isPatch(c) ? "hang" : undefined) });
    await m.send("Hello");
    expect(m.page.limits).toEqual([10_000]);
    expect(m.shown().notice).toBe(STAMP_UNKNOWN);
    expect(sends(m.page)).toBe(1);
  });

  test("two messages at once, one refused and the other not answered: it stays refused", async () => {
    let n = 0;
    const m = await setUp({ remembered: "Alpha", hold: ["Alpha"], answer: (c) => (isPatch(c) ? Response.json({ error: "no" }, { status: n++ ? 500 : 400 }) : undefined) });
    m.page.send("One");
    m.page.send("Two");
    await m.out("Alpha", 2);
    await m.release("Alpha");
    await m.release("Alpha");
    expect(m.shown()).toMatchObject({ dropdown: "", notice: STAMP_REFUSED });
  });

  test("refused after the reader opened another thread: the notice is with its own", async () => {
    const m = await setUp({ remembered: "Alpha", hold: ["Alpha"] });
    await m.remove("Alpha");
    m.page.send("Hello");
    await m.out("Alpha");
    m.page.pickThread(m.other.id);
    await m.release("Alpha");
    expect(m.shown()).toMatchObject({ dropdown: "Alpha", notice: "" });
    m.page.pickThread(m.thread.id);
    expect(m.shown()).toMatchObject({ dropdown: "", notice: STAMP_REFUSED });
  });

  for (const accepted of [true, false]) {
    test(`${accepted ? "accepted" : "refused"} after a newer pick was accepted: the pick stands, with no notice`, async () => {
      const m = await setUp({ remembered: "Alpha", hold: ["Alpha"], answer: (c) => (isPatch(c) && c.body!.connectorId === m.id.Alpha ? Response.json({ ok: accepted }, { status: accepted ? 200 : 400 }) : undefined) });
      m.page.send("Hello");
      await m.out("Alpha");
      m.pick("Beta");
      await m.page.quiet(1);
      await m.release("Alpha");
      expect(m.shown()).toEqual(runsOn("Beta"));
      await m.send("And again");
      expect(m.shown()).toEqual(runsOn("Beta"));
    });
  }

  test("refused while a pick is out: it says so until the pick is accepted", async () => {
    const m = await setUp({ remembered: "Alpha", hold: ["Alpha", "Beta"] });
    await m.remove("Alpha");
    m.page.send("Hello");
    await m.out("Alpha");
    m.pick("Beta");
    await m.release("Alpha");
    expect(m.shown()).toEqual({ dropdown: "Beta", chip: "", inspector: "beta", notice: STAMP_REFUSED });
    await m.release("Beta");
    expect(m.shown()).toEqual(runsOn("Beta"));
  });

  test("never sent for a thread that has a model of its own", async () => {
    const m = await setUp({ own: "Gamma", remembered: "Alpha" });
    await m.send("Hello");
    expect(patches(m.page)).toEqual([]);
    expect(m.shown()).toEqual(runsOn("Gamma"));
  });

  test("a thread opened from the wiki reader, which runs on the bot's default, shows that", async () => {
    const m = await setUp({ remembered: "Alpha", search: "&src=wiki" });
    const onDefault = { dropdown: "", chip: "", inspector: DEFAULT, notice: "" };
    expect(m.shown()).toEqual(onDefault);
    await m.send("Hello");
    expect(patches(m.page)).toEqual([]);
    expect(m.shown()).toEqual(onDefault);
  });
});

describe("a message sent while a pick is out", () => {
  test("carries the pick, which is refused: back to the remembered one, which the next message sends", async () => {
    const m = await setUp({ remembered: "Alpha", hold: ["Beta"] });
    await m.remove("Beta");
    m.pick("Beta");
    m.page.send("Hello");
    await m.out("Beta", 2);
    expect(patches(m.page).map((c) => c.body!.connectorId)).toEqual([m.id.Beta, m.id.Beta]);
    // The message's own answer says nothing: the pick's does.
    m.held.reverse();
    await m.release("Beta");
    expect(m.shown()).toEqual({ dropdown: "Beta", chip: "", inspector: "beta", notice: "" });
    await m.release("Beta");
    expect(m.shown()).toEqual({ dropdown: "Alpha", chip: "", inspector: "alpha", notice: REFUSED });
    await m.send("And again");
    expect(await m.threadHas()).toBe("Alpha");
    expect(m.shown()).toEqual(runsOn("Alpha"));
    expect(sends(m.page)).toBe(2);
  });

  test("is accepted with it while the pick gets no answer: the pick counts as accepted", async () => {
    let first = true;
    const m = await setUp({ hold: ["Beta"], answer: (c) => (isPatch(c) && first ? ((first = false), Response.json({}, { status: 502 })) : undefined) });
    m.pick("Beta");
    m.page.send("Hello");
    await m.out("Beta", 2);
    first = false;
    m.held.reverse();
    await m.release("Beta");
    expect(m.shown()).toEqual(runsOn("Beta"));
    expect(dropdown(m.page).disabled).toBe(true);
    first = true;
    await m.release("Beta");
    expect(m.shown()).toEqual(runsOn("Beta"));
    expect(await m.remembered()).toEqual(["Beta", "Beta"]);
  });

  test("in another thread: that one is sent the remembered model", async () => {
    const m = await setUp({ own: "Alpha", remembered: "Gamma", hold: ["Beta"] });
    m.pick("Beta");
    m.page.pickThread(m.other.id);
    await m.send("Hello");
    expect(m.shown()).toEqual(runsOn("Gamma"));
    await m.release("Beta");
    expect(m.shown()).toEqual(runsOn("Gamma"));
  });

  test("on a thread that refused the remembered model: the pick is sent all the same", async () => {
    const m = await setUp({ remembered: "Alpha", hold: ["Beta"] });
    await m.remove("Alpha");
    await m.send("Hello");
    m.pick("Beta");
    m.page.send("And again");
    await m.out("Beta", 2);
    await m.release("Beta");
    await m.release("Beta");
    expect(m.shown()).toEqual(runsOn("Beta"));
  });
});

describe("a pick with no thread open: what is remembered decides", () => {
  const isPut = (c: Call) => c.method === "PUT" && c.url.endsWith("/connector");
  for (const [what, text] of [["accepted", ""], ["of a model that is deleted", REFUSED], ["that fails in the database", UNKNOWN]] as const) {
    test(what, async () => {
      const beta = (await makeModels()).Beta;
      const page = await openPage();
      await until("the empty list", () => page.$("#threadList")!.textContent === "No threads");
      if (text === REFUSED) await getDb()`DELETE FROM connectors WHERE id = ${beta}`;
      if (text === UNKNOWN) spies.push(spyOn(preferencesDb, "setPreferredConnector").mockRejectedValueOnce(new Error("connection lost")));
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

describe("the remembered model is read", () => {
  const isRead = (c: Call) => c.method === "GET" && c.url === `/chat/preferences/${USER}/${BOT}`;

  test("while it is, the dropdown cannot be used", async () => {
    const id = await makeModels();
    await plainThread();
    let go!: () => void;
    const page = await openPage({ answer: (c) => (isRead(c) ? new Promise<undefined>((r) => (go = () => r(undefined))) : undefined) });
    await until("it is asked for", () => !!go);
    expect(dropdown(page).disabled).toBe(true);
    await preferencesDb.setPreferredConnector(USER, BOT, id.Alpha);
    go();
    await until("a thread", () => !!page.$(".thread-item.active"));
    expect([dropdown(page).value, dropdown(page).disabled]).toEqual([id.Alpha, false]);
  });

  test("no answer in time: this browser's copy is used, and does not replace the one that could not be read", async () => {
    const id = await makeModels();
    await plainThread();
    await preferencesDb.setPreferredConnector(USER, BOT, id.Alpha);
    const page = await openPage({ storage: { [`muninn-connector-${BOT}`]: id.Beta }, answer: (c) => (isRead(c) ? "hang" : undefined) });
    await until("a thread", () => !!page.$(".thread-item.active"));
    await page.quiet();
    expect(page.limits).toEqual([10_000]);
    expect([dropdown(page).value, dropdown(page).disabled]).toEqual([id.Beta, false]);
    expect((await preferencesDb.getChatPreferences(USER, BOT)).preferredConnectorId).toBe(id.Alpha);
  });
});

describe("the routes: a refusal is 400 or 409, a failure 500", () => {
  const app = () => new Hono().route("/chat", createChatRoutes([], {} as Config, {}));
  const write = async (method: string, url: string, connectorId: string | null) => {
    const res = await app().request(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ connectorId }) });
    return [res.status, await res.json()] as [number, unknown];
  };
  const GONE = "00000000-0000-4000-8000-000000000000";

  test("a thread's model", async () => {
    const url = `/chat/threads/${(await plainThread()).id}/connector`;
    expect(await write("PATCH", url, GONE)).toEqual([400, { error: "No such connector" }]);
    expect((await write("PATCH", `/chat/threads/${(await wikiThread()).id}/connector`, null))[0]).toBe(409);
    threadWriteFails();
    expect(await write("PATCH", url, null)).toEqual([500, { error: "Failed to update the thread's connector" }]);
    expect(await write("PATCH", url, null)).toEqual([200, { ok: true }]);
  });

  test("the remembered model", async () => {
    const url = `/chat/preferences/${USER}/${BOT}/connector`;
    expect(await write("PUT", url, GONE)).toEqual([400, { error: "No such connector" }]);
    spies.push(spyOn(preferencesDb, "setPreferredConnector").mockRejectedValueOnce(new Error("connection lost")));
    expect(await write("PUT", url, null)).toEqual([500, { error: "Failed to save preferences" }]);
    expect(await write("PUT", url, null)).toEqual([200, { ok: true }]);
  });

  test("a bot's default user that cannot be read", async () => {
    spies.push(spyOn(preferencesDb, "getBotDefaultUser").mockRejectedValueOnce(new Error("connection lost")));
    const read = async () => { const res = await app().request(`/chat/bot-preferences/${BOT}/default-user`); return [res.status, await res.json()]; };
    expect(await read()).toEqual([500, { userId: null, error: "Failed to fetch default user" }]);
    expect(await read()).toEqual([200, { userId: null }]);
  });
});
