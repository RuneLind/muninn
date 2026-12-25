/**
 * The model selector of the served /chat page (`src/test/chat-page.ts`): what
 * the dropdown, the thread's chip, the inspector, the notice and the remembered
 * model say once the server has answered a choice, or has not.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import { createConnector } from "../db/connectors.ts";
import { getThreadById, switchThread } from "../db/threads.ts";
import { BOT, BOT2, USER, openPage, openThread, plainThread, setupChatPage, stored, until, type Call, type Page, type PageOptions } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

const NAMES = ["Alpha", "Beta", "Gamma"] as const;
type Name = (typeof NAMES)[number];
type Fate = "accepted" | "refused" | "error" | "hang";
/** The bot's own model in the inspector (`setupChatPage`). */
const DEFAULT = "m";

const REFUSED = "The model was not changed: the server did not accept the choice.";
const UNKNOWN = "The model may not have been changed: the server gave no clear answer.";
const STAMP_REFUSED = "The server did not accept the remembered model, so this thread answers with the bot’s default.";
const STAMP_UNKNOWN = "The server gave no clear answer about the model, so this thread may answer with the bot’s default.";

/**
 * A page on a thread. `own` is the thread's model, `remembered` the user's for
 * the bot, `fates` what happens to a model sent for a thread, a list for one
 * sent more than once. A model in `hold`
 * is answered when the test calls `release`.
 */
async function setUp(opts: { own?: Name; remembered?: Name; fates?: Partial<Record<Name, Fate | Fate[]>>; hold?: Name[]; page?: PageOptions; search?: string } = {}) {
  await getDb()`DELETE FROM connectors`;
  const id = {} as Record<Name, string>;
  for (const n of NAMES) id[n] = (await createConnector({ name: n, connectorType: "claude-cli", model: n.toLowerCase() })).id;
  const nameOf = (connectorId: unknown) => NAMES.find((n) => id[n] === connectorId) ?? "";
  const remember = (botName: string, n: Name) => getDb()`INSERT INTO chat_preferences (user_id, bot_name, preferred_connector_id) VALUES (${USER}, ${botName}, ${id[n]})`;
  const setModel = (threadId: string, n: Name) => getDb()`UPDATE threads SET connector_id = ${id[n]} WHERE id = ${threadId}`;
  const other = await switchThread(USER, BOT, "other");
  const thread = await plainThread();
  if (opts.own) await setModel(thread.id, opts.own);
  if (opts.remembered) await remember(BOT, opts.remembered);
  const held: Partial<Record<Name, () => void>> = {};
  const pageOpts: PageOptions = { ...opts.page, answer: (c: Call) => {
    const given = opts.page?.answer?.(c);
    if (given || c.method !== "PATCH" || !c.url.endsWith("/connector")) return given;
    const name = nameOf(c.body!.connectorId) as Name;
    const fates = opts.fates?.[name];
    const fate = Array.isArray(fates) ? fates.shift() : fates;
    const answer = () => (fate === "refused" ? Response.json({ error: "no such connector" }, { status: 400 }) : fate === "error" ? new Response("bad gateway", { status: 502 }) : undefined);
    if (opts.hold?.includes(name)) return new Promise<Response | undefined>((r) => { held[name] = () => r(answer()); });
    return fate === "hang" ? "hang" : answer();
  } };
  // Not by a link: opening a linked thread sends the remembered model at once.
  const page = await (opts.search ? openThread(thread.id, pageOpts, opts.search) : openPage(pageOpts));
  await until("a thread is open", () => !!page.$(".thread-item.active"));
  if (!opts.search) page.pickThread(thread.id);
  await page.quiet();
  return {
    page, thread, other, id, remember, held,
    pick: (n: Name | "") => page.choose("#connectorDropdown", n ? id[n] : ""),
    async release(n: Name) {
      await until(`${n} is out`, () => !!held[n]);
      held[n]!();
      delete held[n];
      await page.quiet(Object.keys(held).length);
    },
    shown: () => ({
      dropdown: nameOf((page.$("#connectorDropdown") as unknown as HTMLSelectElement).value),
      chip: page.$(".thread-item.active .thread-chip:not(.count)")?.textContent ?? "",
      inspector: page.$("#inspectorContent .ins-info-value-mono")!.textContent,
      notice: page.$("#chatTransientError")?.textContent ?? "",
    }),
    threadHas: async (threadId = thread.id) => nameOf((await getThreadById(threadId))!.connectorId),
    /** In this browser, and on the server. */
    remembered: async (bot = BOT) => [
      nameOf(page.storage.getItem(`muninn-connector-${bot}`)),
      nameOf(((await getDb()`SELECT preferred_connector_id AS id FROM chat_preferences WHERE user_id = ${USER} AND bot_name = ${bot}`) as unknown as { id: string }[])[0]?.id),
    ],
  };
}
const patches = (page: Page) => page.calls.filter((c) => c.method === "PATCH" && c.url.endsWith("/connector"));
const sends = (page: Page) => page.calls.filter((c) => c.method === "POST" && c.url.endsWith("/messages")).length;
const send = async (page: Page, text: string) => {
  const n = sends(page);
  page.send(text);
  await until("sent", () => sends(page) > n);
  await page.quiet();
};

describe("a pick in the dropdown, on a thread that runs on Alpha", () => {
  for (const [fate, notice] of [["accepted", ""], ["refused", REFUSED], ["error", UNKNOWN], ["hang", UNKNOWN]] as const) {
    test(fate, async () => {
      const m = await setUp({ own: "Alpha", fates: { Beta: fate } });
      m.pick("Beta");
      expect(m.shown()).toEqual({ dropdown: "Beta", chip: "Alpha", inspector: "beta", notice: "" });
      await m.page.quiet();
      expect(m.page.limits).toEqual(fate === "hang" ? [10_000] : []);
      const has = fate === "accepted" ? "Beta" : "Alpha";
      expect(await m.threadHas()).toBe(has);
      expect(m.shown()).toEqual({ dropdown: has, chip: has, inspector: has.toLowerCase(), notice });
      expect(await m.remembered()).toEqual(fate === "accepted" ? ["Beta", "Beta"] : ["", ""]);
    });
  }

  test("nothing is remembered before the thread has accepted it", async () => {
    const m = await setUp({ own: "Alpha", hold: ["Beta"] });
    m.pick("Beta");
    await until("it is out", () => !!m.held.Beta);
    await m.page.quiet(1);
    expect(await m.remembered()).toEqual(["", ""]);
    await m.release("Beta");
    expect(await m.remembered()).toEqual(["Beta", "Beta"]);
  });

  test("a model deleted while the page was open", async () => {
    const m = await setUp({ own: "Alpha" });
    await getDb()`DELETE FROM connectors WHERE id = ${m.id.Beta}`;
    m.pick("Beta");
    await until("the refusal", () => m.shown().notice !== "");
    expect(m.shown()).toEqual({ dropdown: "Alpha", chip: "Alpha", inspector: "alpha", notice: REFUSED });
    expect(await m.remembered()).toEqual(["", ""]);
  });

  test("refused, on a thread with no model: back to the remembered one", async () => {
    const m = await setUp({ remembered: "Alpha", fates: { Beta: "refused" } });
    m.pick("Beta");
    await m.page.quiet();
    expect(m.shown()).toEqual({ dropdown: "Alpha", chip: "", inspector: "alpha", notice: REFUSED });
  });

  test("the bot's default", async () => {
    const m = await setUp({ own: "Alpha" });
    m.pick("");
    await m.page.quiet();
    expect(await m.threadHas()).toBe("");
    expect(m.shown()).toEqual({ dropdown: "", chip: "", inspector: DEFAULT, notice: "" });
  });
});

describe("a pick that is answered late", () => {
  for (const beta of ["accepted", "refused"] as const) {
    test(`${beta}, after a newer one was accepted: the newer one stands`, async () => {
      const m = await setUp({ own: "Alpha", hold: ["Beta"], fates: { Beta: beta === "refused" ? "refused" : "accepted" } });
      m.pick("Beta");
      await until("Beta is out", () => !!m.held.Beta);
      m.pick("Gamma");
      await m.page.quiet(1);
      await m.release("Beta");
      expect(m.shown()).toEqual({ dropdown: "Gamma", chip: "Gamma", inspector: "gamma", notice: "" });
      expect(await m.remembered()).toEqual(["Gamma", "Gamma"]);
    });
  }

  for (const beta of ["accepted", "refused"] as const) {
    test(`${beta}, while a newer one is still out: the page still shows the newer one`, async () => {
      const m = await setUp({ own: "Alpha", hold: ["Beta", "Gamma"], fates: { Beta: beta } });
      m.pick("Beta");
      m.pick("Gamma");
      await m.release("Beta");
      expect(m.shown()).toEqual({ dropdown: "Gamma", chip: beta === "accepted" ? "Beta" : "Alpha", inspector: "gamma", notice: "" });
      m.page.pickThread(m.other.id);
      expect(m.shown().dropdown).toBe("Gamma");
      m.page.pickThread(m.thread.id);
      await m.release("Gamma");
      expect(m.shown()).toEqual({ dropdown: "Gamma", chip: "Gamma", inspector: "gamma", notice: "" });
    });
  }

  test("accepted, after a newer one was refused: dropdown and chip agree", async () => {
    const m = await setUp({ own: "Alpha", hold: ["Beta"], fates: { Gamma: "refused" } });
    m.pick("Beta");
    await until("Beta is out", () => !!m.held.Beta);
    m.pick("Gamma");
    await until("Gamma's refusal", () => m.shown().notice === REFUSED);
    expect(m.shown().dropdown).toBe("Alpha");
    await m.release("Beta");
    expect(m.shown()).toMatchObject({ dropdown: "Beta", chip: "Beta", inspector: "beta" });
    expect(await m.remembered()).toEqual(["Beta", "Beta"]);
  });

  test("back to the model the thread shows, while another is out: the last pick is the one it runs on", async () => {
    const m = await setUp({ own: "Alpha" });
    m.pick("Beta");
    m.pick("Alpha");
    await m.page.quiet();
    expect(patches(m.page).map((c) => c.body!.connectorId)).toEqual([m.id.Beta, m.id.Alpha]);
    expect(m.shown()).toEqual({ dropdown: "Alpha", chip: "Alpha", inspector: "alpha", notice: "" });
  });

  for (const fate of ["accepted", "refused"] as const) {
    test(`${fate}, after the reader opened another thread: that one shows its own`, async () => {
      const m = await setUp({ own: "Alpha", hold: ["Beta"], fates: { Beta: fate } });
      m.pick("Beta");
      m.page.pickThread(m.other.id);
      await m.release("Beta");
      // It has no model of its own: what is remembered, else the bot's default.
      const next = fate === "accepted" ? "Beta" : "";
      expect(m.shown()).toEqual({ dropdown: next, chip: "", inspector: next ? "beta" : DEFAULT, notice: "" });
      m.page.pickThread(m.thread.id);
      const has = fate === "accepted" ? "Beta" : "Alpha";
      expect(m.shown()).toMatchObject({ dropdown: has, chip: has });
    });

    test(`${fate}, after a bot switch: nothing of it there, and it is remembered for its own bot only when accepted`, async () => {
      const m = await setUp({ own: "Alpha", hold: ["Beta"], fates: { Beta: fate } });
      const there = await switchThread(USER, BOT2, "main");
      await m.remember(BOT2, "Gamma");
      m.pick("Beta");
      m.page.$(`.bot-pill[data-bot="${BOT2}"]`)!.click();
      await until("the other bot's thread", () => m.page.$(".thread-item.active")?.dataset.id === there.id);
      await m.release("Beta");
      expect(m.shown()).toEqual({ dropdown: "Gamma", chip: "", inspector: "gamma", notice: "" });
      expect(await m.remembered(BOT2)).toEqual(["", "Gamma"]);
      expect(await m.remembered()).toEqual(fate === "accepted" ? ["Beta", "Beta"] : ["", ""]);
    });
  }

  test("still out after a bot switch: the other bot's thread shows what it runs on all the same", async () => {
    const m = await setUp({ own: "Alpha", hold: ["Beta"], fates: { Gamma: "refused" } });
    const there = await switchThread(USER, BOT2, "main");
    await m.remember(BOT2, "Gamma");
    m.pick("Beta");
    m.page.$(`.bot-pill[data-bot="${BOT2}"]`)!.click();
    await until("the other bot's thread", () => m.page.$(".thread-item.active")?.dataset.id === there.id);
    m.page.send("Hello");
    await until("the refusal", () => m.shown().notice === STAMP_REFUSED);
    expect(m.shown().dropdown).toBe("");
  });

  for (const fate of ["accepted", "refused"] as const) {
    test(`${fate}, after a switch to another user: that one's remembered model stays`, async () => {
      const m = await setUp({ own: "Alpha", hold: ["Beta"], fates: { Beta: fate }, page: { users: [{ userId: USER, username: "Kari" }, { userId: "olav", username: "Olav" }], storage: { [`muninn-chat-user-${BOT}`]: USER } } });
      const his = await switchThread("olav", BOT, "main");
      await getDb()`INSERT INTO chat_preferences (user_id, bot_name, preferred_connector_id) VALUES ('olav', ${BOT}, ${m.id.Gamma})`;
      m.pick("Beta");
      m.page.choose("#userSelector", "olav");
      await until("his thread", () => m.page.$(".thread-item.active")?.dataset.id === his.id);
      await m.release("Beta");
      expect(m.shown()).toEqual({ dropdown: "Gamma", chip: "", inspector: "gamma", notice: "" });
    });
  }
});

describe("the remembered model, sent for a thread with none before a message", () => {
  test("accepted: the thread has it", async () => {
    const m = await setUp({ remembered: "Alpha" });
    await send(m.page, "Hello");
    expect(await m.threadHas()).toBe("Alpha");
    expect(m.shown()).toEqual({ dropdown: "Alpha", chip: "Alpha", inspector: "alpha", notice: "" });
  });

  test("refused: the thread says it runs on the bot's default, the message is sent once, and it is not tried again", async () => {
    const m = await setUp({ remembered: "Alpha" });
    await getDb()`DELETE FROM connectors WHERE id = ${m.id.Alpha}`;
    expect(m.shown().dropdown).toBe("Alpha");
    await send(m.page, "Hello");
    expect(m.shown()).toEqual({ dropdown: "", chip: "", inspector: DEFAULT, notice: STAMP_REFUSED });
    expect(sends(m.page)).toBe(1);
    await until("it is stored", async () => (await stored(m.thread.id, "user")) > 0);
    await send(m.page, "And again");
    expect(patches(m.page).length).toBe(1);
    expect(m.shown().dropdown).toBe("");
    // Another thread with none still gets the remembered one.
    m.page.pickThread(m.other.id);
    expect(m.shown().dropdown).toBe("Alpha");
  });

  for (const fate of ["error", "hang"] as const) {
    test(`${fate}: it may, the message is sent once, and the next one tries again`, async () => {
      const m = await setUp({ remembered: "Alpha", fates: { Alpha: fate } });
      await send(m.page, "Hello");
      expect(m.page.limits).toEqual(fate === "hang" ? [10_000] : []);
      expect(m.shown()).toEqual({ dropdown: "Alpha", chip: "", inspector: "alpha", notice: STAMP_UNKNOWN });
      await until("it is stored", async () => (await stored(m.thread.id, "user")) > 0);
      expect(sends(m.page)).toBe(1);
      await send(m.page, "And again");
      expect(patches(m.page).length).toBe(2);
    });
  }

  test("refused after the reader opened another thread: no notice there", async () => {
    const m = await setUp({ remembered: "Alpha", hold: ["Alpha"], fates: { Alpha: "refused" } });
    m.page.send("Hello");
    await until("it is out", () => !!m.held.Alpha);
    m.page.pickThread(m.other.id);
    await m.release("Alpha");
    expect(m.shown()).toMatchObject({ dropdown: "Alpha", notice: "" });
    await until("sent", () => sends(m.page) === 1);
    m.page.pickThread(m.thread.id);
    expect(m.shown().dropdown).toBe("");
  });

  for (const fate of ["refused", "error"] as const) {
    test(`${fate} after a newer pick was accepted: the pick stands, with no notice`, async () => {
      const m = await setUp({ remembered: "Alpha", hold: ["Alpha"], fates: { Alpha: fate } });
      m.page.send("Hello");
      await until("it is out", () => !!m.held.Alpha);
      m.pick("Beta");
      await m.page.quiet(1);
      await m.release("Alpha");
      expect(m.shown()).toEqual({ dropdown: "Beta", chip: "Beta", inspector: "beta", notice: "" });
    });
  }

  test("not known, after the pick it was sent with was accepted: the thread has it, so it says nothing", async () => {
    const m = await setUp({ hold: ["Beta"], fates: { Beta: ["accepted", "error"] } });
    m.pick("Beta");
    await until("the pick is out", () => !!m.held.Beta);
    const pick = m.held.Beta!;
    m.page.send("Hello");
    await until("the message's is out", () => m.held.Beta !== pick);
    pick();
    await until("it is accepted", () => m.shown().chip === "Beta");
    await m.release("Beta");
    expect(m.shown()).toEqual({ dropdown: "Beta", chip: "Beta", inspector: "beta", notice: "" });
  });

  test("refused while a newer pick is still out: it says nothing", async () => {
    const m = await setUp({ remembered: "Alpha", hold: ["Alpha", "Beta"], fates: { Alpha: "refused" } });
    m.page.send("Hello");
    await until("it is out", () => !!m.held.Alpha);
    m.pick("Beta");
    await m.release("Alpha");
    expect(m.shown()).toEqual({ dropdown: "Beta", chip: "", inspector: "beta", notice: "" });
  });

  test("never sent for a thread that has a model of its own", async () => {
    const m = await setUp({ own: "Gamma", remembered: "Alpha" });
    await send(m.page, "Hello");
    expect(patches(m.page)).toEqual([]);
    expect(m.shown().dropdown).toBe("Gamma");
  });

  test("accepted after another thread's pick changed what is remembered: dropdown and chip agree", async () => {
    const m = await setUp({ remembered: "Alpha", hold: ["Alpha"] });
    m.page.send("Hello");
    await until("it is out", () => !!m.held.Alpha);
    m.page.pickThread(m.other.id);
    m.pick("Beta");
    await m.page.quiet(1);
    m.page.pickThread(m.thread.id);
    expect(m.shown().dropdown).toBe("Beta");
    await m.release("Alpha");
    expect(m.shown()).toMatchObject({ dropdown: "Alpha", chip: "Alpha", inspector: "alpha" });
  });

  test("a pick still out is what the next message is sent with", async () => {
    const m = await setUp({ hold: ["Beta"] });
    m.pick("Beta");
    m.page.send("Hello");
    await until("both are out", () => patches(m.page).length === 2);
    expect(patches(m.page).map((c) => c.body!.connectorId)).toEqual([m.id.Beta, m.id.Beta]);
  });

  test("a thread opened from the wiki reader, which runs on the bot's default, shows that", async () => {
    const m = await setUp({ remembered: "Alpha", search: "&src=wiki" });
    expect(m.shown()).toEqual({ dropdown: "", chip: "", inspector: DEFAULT, notice: "" });
    await send(m.page, "Hello");
    expect(patches(m.page)).toEqual([]);
  });
});

describe("a pick with no thread open: what is remembered decides", () => {
  for (const [fate, answer, notice] of [["accepted", undefined, ""], ["refused", 400, REFUSED], ["error", 500, UNKNOWN]] as const) {
    test(fate, async () => {
      await getDb()`DELETE FROM connectors`;
      const beta = (await createConnector({ name: "Beta", connectorType: "claude-cli", model: "beta" })).id;
      const page = await openPage({ answer: (c) => (answer && c.method === "PUT" && c.url.endsWith("/connector") ? Response.json({}, { status: answer }) : undefined) });
      await until("the empty list", () => page.$("#threadList")!.textContent === "No threads");
      page.choose("#connectorDropdown", beta);
      await page.quiet();
      expect((page.$("#connectorDropdown") as unknown as HTMLSelectElement).value).toBe(answer ? "" : beta);
      expect(page.$("#chatTransientError")?.textContent ?? "").toBe(notice);
      expect(page.storage.getItem(`muninn-connector-${BOT}`)).toBe(answer ? null : beta);
      expect(page.calls.filter((c) => c.method === "PUT").length).toBe(1);
    });
  }
});
