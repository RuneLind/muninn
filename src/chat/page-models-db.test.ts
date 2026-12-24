/**
 * The model selector of the served /chat page (`src/test/chat-page.ts`): what
 * dropdown, chip, notice and remembered model say once the server has answered.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import { createConnector } from "../db/connectors.ts";
import { getThreadById, switchThread } from "../db/threads.ts";
import { BOT, BOT2, USER, openThread, plainThread, setupChatPage, sleep, until, type Call, type Page, type PageOptions } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

type Name = "Alpha" | "Beta" | "Gamma";
/** What happens to a pick: the server takes it, refuses it, or its answer is lost before or after it was taken. */
type Fate = "accepted" | "refused" | "lost, taken" | "lost, not taken" | "an error, taken";

/** A page on a thread with Alpha; each pick's request waits until the test settles it with its fate. */
async function setUp(opts: { fates: Partial<Record<Name | "", Fate>>; own?: Name | null; page?: PageOptions } ) {
  await getDb()`DELETE FROM connectors`;
  const id = {} as Record<Name, string>;
  for (const name of ["Alpha", "Beta", "Gamma"] as const) id[name] = (await createConnector({ name, connectorType: "claude-cli", model: name.toLowerCase() })).id;
  const nameOf = (connectorId: unknown) => (Object.keys(id) as Name[]).find((n) => id[n] === connectorId) ?? "";
  const thread = await plainThread();
  const own = opts.own === undefined ? "Alpha" : opts.own;
  await getDb()`UPDATE threads SET connector_id = ${own ? id[own] : null} WHERE id = ${thread.id}`;
  const held: (() => void)[] = [];
  let holding = true;
  const page = await openThread(thread.id, { ...opts.page, answer: (c: Call) => {
    const given = opts.page?.answer?.(c);
    if (given || c.method !== "PATCH" || !c.url.endsWith("/connector")) return given;
    const fate = opts.fates[nameOf(c.body!.connectorId)] ?? "accepted";
    return (async () => {
      if (holding) await new Promise<void>((r) => held.push(r));
      if (fate === "refused") return Response.json({ error: "no such connector" }, { status: 400 });
      if (fate === "accepted" || fate.endsWith(", taken")) await getDb()`UPDATE threads SET connector_id = ${(c.body!.connectorId as string) || null} WHERE id = ${c.url.split("/")[3]!}`;
      if (fate === "accepted") return Response.json({ ok: true });
      if (fate === "an error, taken") return new Response("bad gateway", { status: 502 });
      throw new TypeError("network");
    })();
  } });
  const dropdown = () => page.$("#connectorDropdown") as unknown as HTMLSelectElement;
  return {
    page, thread, id, held,
    pick: (name: Name | "") => page.pickModel(name ? id[name] : ""),
    /** Lets every request go; with several out, the last one first when `lastFirst`. */
    async settle(lastFirst = false) {
      await sleep(20);
      holding = false;
      for (const go of lastFirst ? held.splice(0).reverse() : held.splice(0)) { go(); await sleep(10); }
      await sleep(50);
    },
    shown: () => ({
      dropdown: nameOf(dropdown().value),
      chip: page.$(`.thread-item[data-id="${thread.id}"] .thread-chip:not(.count)`)?.textContent ?? "",
      notice: page.$("#connectorNotice")!.hidden ? "" : page.$("#connectorNotice")!.textContent!,
    }),
    threadHas: async (threadId = thread.id) => nameOf((await getThreadById(threadId))!.connectorId),
    /** In this browser, and on the server (null: never written). */
    remembered: async (bot = BOT, user = USER) => [
      nameOf(page.storage.getItem(`muninn-connector-${bot}`)),
      nameOf(((await getDb()`SELECT preferred_connector_id AS connector_id FROM chat_preferences WHERE user_id = ${user} AND bot_name = ${bot}`) as unknown as { connector_id: string }[])[0]?.connector_id),
    ],
  };
}

const REFUSED = "The model was not changed: the server did not accept it.";

/** One pick of Beta, or of the bot default, on a thread with Alpha. */
const ONE: [pick: Name | "", fate: Fate, has: Name | "", notice: string][] = [
  ["Beta", "accepted", "Beta", ""],
  ["Beta", "refused", "Alpha", REFUSED],
  ["Beta", "lost, taken", "Beta", ""],
  ["Beta", "lost, not taken", "Alpha", REFUSED],
  ["Beta", "an error, taken", "Beta", ""],
  ["", "accepted", "", ""],
  ["", "refused", "Alpha", REFUSED],
];
describe("one model pick", () => {
  for (const [pick, fate, has, notice] of ONE) {
    test(`${pick || "Bot default"}, ${fate}`, async () => {
      const m = await setUp({ fates: { [pick]: fate } });
      m.pick(pick);
      expect(m.shown()).toEqual({ dropdown: pick, chip: "Alpha", notice: "" });
      await m.settle();
      expect(await m.threadHas()).toBe(has);
      expect(m.shown()).toEqual({ dropdown: has, chip: has, notice });
      expect(await m.remembered()).toEqual(notice ? ["", ""] : [has, has]);
    });
  }

  test("one that is taken after one that was refused: the refusal's notice is gone", async () => {
    const m = await setUp({ fates: { Beta: "refused" } });
    m.pick("Beta");
    await m.settle();
    expect(m.shown().notice).toBe(REFUSED);
    m.pick("Gamma");
    await sleep(50);
    expect(m.shown()).toEqual({ dropdown: "Gamma", chip: "Gamma", notice: "" });
  });

  test("a server that answers neither the pick nor what the thread has: the page says it does not know", async () => {
    const m = await setUp({ fates: { Beta: "lost, not taken" }, page: { answer: (c) => (c.method === "GET" && /^\/chat\/threads\/[^/]+$/.test(c.url) ? new Response("no", { status: 502 }) : undefined) } });
    m.pick("Beta");
    await m.settle();
    expect(m.shown()).toEqual({ dropdown: "Alpha", chip: "Alpha", notice: "The server did not answer: the model may not have changed." });
  });

  test("a pick that hangs is given up, and the message sent behind it goes out", async () => {
    const m = await setUp({ fates: {}, page: { answer: (c) => (c.method === "PATCH" ? "hang" : undefined) } });
    m.pick("Beta");
    m.page.send("Hello");
    await until("sent", () => m.page.calls.some((c) => c.method === "POST" && c.url.endsWith("/messages")));
    expect(m.page.limits).toEqual([10_000]);
    expect(m.shown()).toEqual({ dropdown: "Alpha", chip: "Alpha", notice: REFUSED });
  });
});

describe("two quick picks: Beta, then Gamma", () => {
  for (const beta of ["accepted", "refused"] as const) {
    for (const gamma of ["accepted", "refused"] as const) {
      for (const lastFirst of [false, true]) {
        test(`Beta ${beta}, Gamma ${gamma}, ${lastFirst ? "Gamma" : "Beta"} answered first`, async () => {
          const m = await setUp({ fates: { Beta: beta, Gamma: gamma } });
          m.pick("Beta");
          m.pick("Gamma");
          expect(m.shown().dropdown).toBe("Gamma");
          await m.settle(lastFirst);
          const has = gamma === "accepted" ? "Gamma" : beta === "accepted" ? "Beta" : "Alpha";
          expect(await m.threadHas()).toBe(has);
          expect(m.shown()).toEqual({ dropdown: has, chip: has, notice: gamma === "refused" ? REFUSED : "" });
          expect(await m.remembered()).toEqual(has === "Alpha" ? ["", ""] : [has, has]);
        });
      }
    }
  }

  test("a refusal of the first says nothing while the second is on its way", async () => {
    const m = await setUp({ fates: { Beta: "refused" } });
    m.pick("Beta");
    m.pick("Gamma");
    await until("the first is out", () => m.held.length === 1);
    m.held.shift()!();
    await until("the second is out", () => m.held.length === 1);
    expect(m.shown()).toEqual({ dropdown: "Gamma", chip: "Alpha", notice: "" });
    await m.settle();
  });
});

describe("the reader is elsewhere when the pick is answered", () => {
  for (const fate of ["accepted", "refused"] as const) {
    test(`in another thread, ${fate}: that thread shows its own model and no notice, and this one has its own when it is opened again`, async () => {
      const m = await setUp({ fates: { Beta: fate } });
      const other = await switchThread(USER, BOT, "other");
      await getDb()`UPDATE threads SET connector_id = ${m.id.Gamma} WHERE id = ${other.id}`;
      (m.page.$(`.bot-pill[data-bot="${BOT}"]`) as unknown as HTMLElement).click();
      await until("both are listed", () => m.page.all(".thread-item").length === 2);
      m.page.pickThread(m.thread.id);
      m.pick("Beta");
      m.page.pickThread(other.id);
      await m.settle();
      expect(m.shown().dropdown).toBe("Gamma");
      expect(m.shown().notice).toBe("");
      m.page.pickThread(m.thread.id);
      const has = fate === "accepted" ? "Beta" : "Alpha";
      expect(m.shown()).toEqual({ dropdown: has, chip: has, notice: fate === "accepted" ? "" : REFUSED });
      expect(await m.remembered()).toEqual(fate === "accepted" ? ["Beta", "Beta"] : ["", ""]);
    });

    test(`with another bot, ${fate}: nothing of it shows there, and it is remembered for the bot it was made with`, async () => {
      const m = await setUp({ fates: { Beta: fate } });
      const there = await switchThread(USER, BOT2, "main");
      m.pick("Beta");
      (m.page.$(`.bot-pill[data-bot="${BOT2}"]`) as unknown as HTMLElement).click();
      await m.settle();
      await until("the other bot's thread", () => m.page.$(".thread-item.active")?.dataset.id === there.id);
      expect(m.shown()).toEqual({ dropdown: "", chip: "", notice: "" });
      expect(await m.remembered(BOT2)).toEqual(["", ""]);
      expect(await m.remembered()).toEqual(fate === "accepted" ? ["Beta", "Beta"] : ["", ""]);
      m.page.send("Hello");
      await until("sent", () => m.page.calls.some((c) => c.method === "POST" && c.url.endsWith("/messages")));
      expect(await m.threadHas(there.id)).toBe("");
    });

    test(`as another user, ${fate}: nothing of it shows there, and it is remembered for the user who made it`, async () => {
      const m = await setUp({ fates: { Beta: fate }, page: { users: [{ userId: USER, username: "Kari" }, { userId: "olav", username: "Olav" }], storage: { [`muninn-chat-user-${BOT}`]: USER } } });
      await switchThread("olav", BOT, "main");
      m.pick("Beta");
      const users = m.page.$("#userSelector") as unknown as HTMLSelectElement;
      users.value = "olav";
      m.page.changed(users);
      await m.settle();
      await until("the other user's thread", () => m.page.$(".thread-item.active") !== null && m.page.$(".thread-item.active")!.dataset.id !== m.thread.id);
      expect(m.shown().notice).toBe("");
      expect((await m.remembered())[1]).toBe(fate === "accepted" ? "Beta" : "");
    });
  }

  test("in the same bot, listed again: a thread with no model of its own shows the one just remembered", async () => {
    const m = await setUp({ fates: {} });
    const other = await switchThread(USER, BOT, "other");
    m.pick("Beta");
    (m.page.$(`.bot-pill[data-bot="${BOT}"]`) as unknown as HTMLElement).click();
    await m.settle();
    await until("both are listed", () => m.page.all(".thread-item").length === 2);
    m.page.pickThread(other.id);
    expect(m.shown().dropdown).toBe("Beta");
  });

  test("a thread list that was read before the pick was taken does not put the old model back", async () => {
    let hold: Promise<void> | undefined;
    const m = await setUp({ fates: {}, page: { late: (c) => (c.url.startsWith("/chat/threads/" + USER) ? hold : undefined) } });
    m.pick("Beta");
    await until("the pick is out", () => m.held.length === 1);
    let land = () => {};
    hold = new Promise((r) => { land = () => { hold = undefined; r(); }; });
    const lists = () => m.page.calls.filter((c) => c.url.startsWith("/chat/threads/" + USER)).length;
    const n = lists();
    // A new thread lists them again, with the old one's pick still out.
    (m.page.$("#threadModalName") as unknown as HTMLInputElement).value = "new";
    (m.page.$("#threadModalSave") as unknown as { onclick: () => void }).onclick();
    await until("the list is read", () => lists() === n + 1);
    await sleep(20);
    await m.settle();
    land();
    await until("read again", () => lists() === n + 2);
    await until("listed", () => m.shown().chip === "Beta");
    m.page.pickThread(m.thread.id);
    expect(m.shown()).toEqual({ dropdown: "Beta", chip: "Beta", notice: "" });
  });
});

describe("the remembered model before a send", () => {
  const remembers = (id: () => string): PageOptions => ({ answer: (c) => (c.method === "GET" && c.url === `/chat/preferences/${USER}/${BOT}` ? Response.json({ connectorId: id() }) : undefined) });
  const sent = (page: Page) => page.calls.findIndex((c) => c.method === "POST" && c.url.endsWith("/messages"));
  for (const [fate, notice] of [
    ["refused", "The model could not be set on this thread: it answers with the bot default."],
    ["lost, not taken", "The model could not be set on this thread: it answers with the bot default."],
    ["accepted", ""],
    ["lost, taken", ""],
  ] as const) {
    test(`${fate}: ${notice ? "the page says so, and the dropdown names the bot default" : "the thread has it"}`, async () => {
      let alpha = "";
      const m = await setUp({ fates: { Alpha: fate }, own: null, page: remembers(() => alpha) });
      alpha = m.id.Alpha;
      (m.page.$(`.bot-pill[data-bot="${BOT}"]`) as unknown as HTMLElement).click();
      await until("remembered", () => m.shown().dropdown === "Alpha" && !m.page.box().disabled);
      m.page.send("Hello");
      await m.settle();
      await until("sent", () => sent(m.page) > -1);
      const has = notice ? "" : "Alpha";
      expect(await m.threadHas()).toBe(has);
      expect(m.shown()).toEqual({ dropdown: has, chip: has, notice });
    });
  }

  test("a message sent right after a pick goes out once the thread has it, and the older remembered model is not put on", async () => {
    let alpha = "";
    const m = await setUp({ fates: {}, page: remembers(() => alpha) });
    alpha = m.id.Alpha;
    (m.page.$(`.bot-pill[data-bot="${BOT}"]`) as unknown as HTMLElement).click();
    await until("listed again", () => m.shown().dropdown === "Alpha" && !m.page.box().disabled);
    m.pick("");
    m.page.send("Hello");
    await sleep(20);
    expect(sent(m.page)).toBe(-1);
    await m.settle();
    await until("sent", () => sent(m.page) > -1);
    expect(await m.threadHas()).toBe("");
    expect(m.page.calls.filter((c) => c.method === "PATCH").length).toBe(1);
  });
});
