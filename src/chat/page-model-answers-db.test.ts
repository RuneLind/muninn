/**
 * The model selector of the served /chat page (`src/test/chat-page.ts`): a
 * refused remembered model, which answers are a refusal, no clear answer, where
 * and how long the notice stands, and the routes. A refused pick:
 * `page-models-db.test.ts`.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, spyOn, test } from "bun:test";
import { Hono } from "hono";
import type { Config } from "../config.ts";
import * as preferencesDb from "../db/chat-preferences.ts";
import { getDb } from "../db/client.ts";
import { createConnector } from "../db/connectors.ts";
import { getOrCreateSlackThread, getThreadById } from "../db/threads.ts";
import { createChatRoutes } from "./routes.ts";
import { BOT, USER, bot, openPage, setupChatPage, until, wikiThread, type Call } from "../test/chat-page.ts";
import { REFUSED, STAMP_REFUSED, UNKNOWN, isPatch, isPut, isRowRead, models, setUp } from "../test/chat-models.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

describe("the remembered model is deleted, then a message", () => {
  test("the thread says so and answers with the bot's default; the next message does not try it again", async () => {
    const m = await setUp({ remembered: "Gamma" });
    await m.remove("Gamma");
    expect(await m.turn()).toBe("m");
    await m.ends({ row: "", notice: STAMP_REFUSED, remembered: ["", ""] });
    expect(m.patches().map((c) => c.body)).toEqual([{ connectorId: m.id.Gamma, onlyIfEmpty: true }]);
    m.pick("Alpha");
    expect(m.notice()).toBe("");
    await m.ends({ row: "Alpha", remembered: ["Alpha", "Alpha"] });
  });

  test("another one is stored by now: the next message sends that", async () => {
    const m = await setUp({ remembered: "Gamma" });
    await preferencesDb.setPreferredConnector(USER, BOT, m.id.Beta);
    await m.remove("Gamma");
    expect(await m.turn()).toBe("m");
    await m.ends({ row: "", shows: "Beta", notice: STAMP_REFUSED, remembered: ["", "Beta"] });
    expect([m.chip(), m.notice()]).toEqual(["Beta", ""]);
  });

  test("the one stored by now is not known to this page: the bot's default", async () => {
    const m = await setUp({ remembered: "Gamma" });
    const { id } = await createConnector({ name: "Delta", connectorType: "openai-compat", model: "delta", baseUrl: bot.baseUrl });
    await preferencesDb.setPreferredConnector(USER, BOT, id);
    await m.remove("Gamma");
    expect(await m.turn()).toBe("m");
    expect((m.page.$("#connectorDropdown") as unknown as HTMLSelectElement).selectedIndex).toBe(0);
    await m.ends({ row: "", notice: STAMP_REFUSED, remembered: ["", ""] });
  });

  test("a pick in the thread is accepted before that refusal comes: nothing is said", async () => {
    const m = await setUp({ remembered: "Gamma" });
    await m.remove("Gamma");
    m.page.holdAnswer = isPatch;
    m.page.send("Hello");
    await until("the refusal is held", () => m.page.heldAnswers.length === 1);
    m.pick("Alpha");
    await until("both are held", () => m.page.heldAnswers.length === 2);
    await m.deliver(1);
    await m.deliver();
    await m.ends({ row: "Alpha", remembered: ["Alpha", "Alpha"] });
  });

  test("only a 400 is told of", async () => {
    let status = 403;
    const m = await setUp({ remembered: "Alpha", page: { answer: (c) => (isPatch(c) && status ? Response.json({ error: "no" }, { status }) : undefined) } });
    for (status of [403, 404, 409]) {
      expect(await m.turn()).toBe("m");
      expect([m.chip(), m.dropdown(), m.notice()]).toEqual(["", "Alpha", ""]);
    }
    status = 0;
    await m.ends({ row: "", shows: "Alpha", remembered: ["", "Alpha"] });
  });

  test("the thread got a model in another tab: it keeps it, and the page shows it", async () => {
    const m = await setUp({ remembered: "Beta" });
    await m.setRow("Alpha");
    expect(await m.turn()).toBe("alpha");
    await m.ends({ row: "Alpha", remembered: ["", "Beta"] });
  });
});

describe("a linked thread the list leaves out has its own model, and another one is remembered", () => {
  /** Opened by its link, which writes the model. */
  async function linked(beforeWrite?: (m: Awaited<ReturnType<typeof setUp>>) => Promise<unknown>) {
    const m = await setUp({ remembered: "Beta" });
    const threadId = await getOrCreateSlackThread(USER, BOT, "C1", "1.1");
    await m.setRow("Alpha", threadId);
    const page = await openPage({ url: `http://localhost/chat?bot=${BOT}&thread=${threadId}`, answer: (c) => (isPatch(c) ? beforeWrite?.(m).then((own) => (own instanceof Response ? own : undefined)) : undefined) });
    await until("it is open", () => !page.box().disabled);
    await page.quiet();
    expect(page.$(".thread-item.active")).toBe(null);
    return { ...m, ...models(page, m.id), page, row: async () => (await getThreadById(threadId))!.connectorId };
  }
  const inspector = (m: { page: Awaited<ReturnType<typeof openPage>> }) => m.page.$("#inspectorContent .ins-info-value-mono")!.textContent;

  test("a message takes the remembered one, and the page shows what answers", async () => {
    const m = await linked();
    for (let i = 0; i < 2; i++) {
      const turn = await m.turn();
      expect([turn, inspector(m), m.dropdown(), await m.row(), m.notice()]).toEqual(["beta", "beta", "Beta", m.id.Beta, ""]);
    }
  });

  test("and that one is deleted: it does not say that the bot's default answers", async () => {
    const m = await linked((m) => m.remove("Beta"));
    expect([await m.turn(), await m.row(), m.notice()]).toEqual(["alpha", m.id.Alpha, REFUSED]);
  });

  test("and a pick is refused by the thread's write alone: it says so", async () => {
    const m = await linked(async () => Response.json({ error: "no" }, { status: 403 }));
    m.pick("Gamma");
    await m.page.quiet();
    expect([await m.row(), m.notice(), await m.remembered()]).toEqual([m.id.Alpha, REFUSED, ["Gamma", "Gamma"]]);
  });
});

const no = { error: "no" };
const html = (status: number) => new Response("<p>no</p>", { status });
describe("what counts as a refusal", () => {
  const cases: [what: string, answer: () => Response, says: string][] = [
    ...[400, 403, 404, 409].map((status) => [`${status} from the route`, () => Response.json(no, { status }), REFUSED] as [string, () => Response, string]),
    ["403 from a proxy", () => html(403), UNKNOWN],
    ["404 that names no error", () => Response.json({}, { status: 404 }), UNKNOWN],
    ["422", () => Response.json(no, { status: 422 }), UNKNOWN],
    ["500", () => Response.json(no, { status: 500 }), UNKNOWN],
    ["200 with a page", () => html(200), UNKNOWN],
    ["200 that does not name the model", () => Response.json({ ok: true }), UNKNOWN],
    ["200 that is not ok", () => Response.json({ connectorId: null }), UNKNOWN],
  ];
  test("each answer to a pick", async () => {
    let answer = cases[0]![1];
    const m = await setUp({ own: "Alpha", page: { answer: (c) => (isPatch(c) ? answer() : undefined) } });
    for (const [what, given, says] of cases) {
      answer = given;
      const reads = m.page.calls.filter(isRowRead).length;
      m.pick("Beta");
      await m.page.quiet();
      expect([what, m.chip(), m.dropdown(), m.notice(), m.page.calls.filter(isRowRead).length - reads]).toEqual([what, "Alpha", "Alpha", says, says === UNKNOWN ? 1 : 0]);
    }
  });
});

describe("no clear answer", () => {
  test("to a pick the server has made: the thread's row says so, and nothing is said", async () => {
    const m = await setUp({ own: "Alpha" });
    m.page.loseAnswer = isPatch;
    m.pick("Beta");
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("and the row has a third model: the page shows that one, also when it was made in another tab", async () => {
    const m = await setUp({ own: "Alpha", page: { answer: (c) => (isPatch(c) ? html(502) : undefined) } });
    const { id } = await createConnector({ name: "Delta", connectorType: "openai-compat", model: "delta", baseUrl: bot.baseUrl });
    await getDb()`UPDATE threads SET connector_id = ${id} WHERE id = ${m.thread.id}`;
    m.pick("Beta");
    await m.page.quiet();
    expect([m.chip(), m.notice()]).toEqual(["Delta", UNKNOWN]);
    await m.setRow("Gamma");
    m.pick("Beta");
    await m.ends({ row: "Gamma", notice: UNKNOWN, remembered: ["Beta", "Beta"] });
  });

  test("and the row cannot be read, or is gone: the label stays", async () => {
    let status = 404;
    const m = await setUp({ own: "Alpha", page: { answer: (c) => (isPatch(c) || isRowRead(c) ? html(status) : undefined) } });
    m.pick("Beta");
    await m.page.quiet();
    expect([m.chip(), m.dropdown(), m.notice()]).toEqual(["Alpha", "Alpha", UNKNOWN]);
    status = 502;
    m.pick("Beta");
    await m.ends({ row: "Alpha", notice: UNKNOWN, remembered: ["Beta", "Beta"] });
  });

  test("a later pick is made while the row is read: that one tells", async () => {
    const m = await setUp({ own: "Alpha" });
    m.page.loseAnswer = (c) => isPatch(c) && c.body!.connectorId === m.id.Beta;
    m.page.holdAnswer = isRowRead;
    m.pick("Beta");
    await until("the read is held", () => m.page.heldAnswers.length === 1);
    m.pick("Gamma");
    await m.settled();
    await m.deliver();
    await m.ends({ row: "Gamma", remembered: ["Gamma", "Gamma"] });
  });

  /** Beta is picked and made, its answer lost, and the read that answers Beta is held. */
  async function reading() {
    const m: Awaited<ReturnType<typeof setUp>> = await setUp({ own: "Alpha" });
    m.page.loseAnswer = (c) => isPatch(c) && c.body!.connectorId === m.id.Beta;
    m.page.holdAnswer = isRowRead;
    m.pick("Beta");
    await until("the read is held", () => m.page.heldAnswers.length === 1);
    return m;
  }

  test("two later picks are accepted while the row is read, the last one the thread's old model: it shows that one", async () => {
    const m = await reading();
    for (const n of ["Gamma", "Alpha"] as const) {
      m.pick(n);
      await m.settled();
      expect(m.chip()).toBe(n);
    }
    await m.deliver();
    m.page.pickThread(m.other.id);
    await m.page.quiet();
    m.page.pickThread(m.thread.id);
    await m.ends({ row: "Alpha", remembered: ["Alpha", "Alpha"] });
  });

  test("a later pick is accepted while the row is read, and one after it refused: it shows the accepted one", async () => {
    const m = await reading();
    m.pick("Gamma");
    await m.settled();
    await m.remove("Alpha");
    m.pick("Alpha");
    await m.settled();
    expect([m.chip(), m.notice()]).toEqual(["Gamma", REFUSED]);
    await m.deliver();
    await m.ends({ row: "Gamma", notice: REFUSED, remembered: ["", "Gamma"] });
  });

  test("a later pick is refused while the row is read: it still shows what the row has", async () => {
    const m = await reading();
    await m.remove("Gamma");
    m.pick("Gamma");
    await m.settled();
    expect([m.chip(), m.notice()]).toEqual(["Alpha", REFUSED]);
    await m.deliver();
    await m.ends({ row: "Beta", notice: REFUSED, remembered: ["", "Beta"] });
  });

  test("the list of threads is read again while the row is read: the list's label stays", async () => {
    const m = await reading();
    await m.setRow("Gamma");
    await m.toBot(BOT);
    m.page.pickThread(m.thread.id);
    await m.settled();
    expect(m.chip()).toBe("Gamma");
    await m.deliver();
    await m.ends({ row: "Gamma", remembered: ["Beta", "Beta"] });
  });

  for (const first of [0, 1]) {
    test(`to two picks the server has made, read ${first + 1} answered first: the thread shows the later one`, async () => {
      const m = await reading();
      m.page.loseAnswer = isPatch;
      m.pick("Gamma");
      await until("both reads are held", () => m.page.heldAnswers.length === 2);
      await m.deliver(first);
      await m.deliver();
      await m.ends({ row: "Gamma", remembered: ["Gamma", "Gamma"] });
    });
  }

  test("an earlier pick is answered while the row is read: as after any two answers out of order, that one shows until the list is read again", async () => {
    const m = await setUp({ own: "Alpha" });
    m.page.loseAnswer = (c) => isPatch(c) && c.body!.connectorId === m.id.Beta;
    m.page.holdAnswer = (c) => isRowRead(c) || c === m.patches()[0];
    m.pick("Gamma");
    await until("the first is held", () => m.page.heldAnswers.length === 1);
    m.pick("Beta");
    await until("the read is held", () => m.page.heldAnswers.length === 2);
    await m.deliver(0);
    await m.deliver();
    expect([m.chip(), m.dropdown()]).toEqual(["Gamma", "Gamma"]);
    await m.toBot(BOT);
    m.page.pickThread(m.thread.id);
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  for (const then of ["is refused", "is the thread's old model"]) {
    test(`to a pick the server has made, and a later pick ${then}: the thread shows the one it has`, async () => {
      const lost = async (c: Call) => {
        await getDb()`UPDATE threads SET connector_id = ${c.body!.connectorId as string} WHERE id = ${m.thread.id}`;
        return html(502);
      };
      const m: Awaited<ReturnType<typeof setUp>> = await setUp({ own: "Alpha", page: { answer: (c) => (isPatch(c) && c.body!.connectorId === m.id.Beta ? lost(c) as Promise<undefined | Response> : undefined) } });
      await m.remove("Gamma");
      m.page.holdAnswer = isPatch;
      m.pick("Beta");
      await until("the first is held", () => m.page.heldAnswers.length === 1);
      m.pick(then === "is refused" ? "Gamma" : "Alpha");
      if (then === "is refused") await until("both are held", () => m.page.heldAnswers.length === 2);
      await m.settled();
      await m.deliver(0);
      expect(m.chip()).toBe("Beta");
      await m.deliver();
      if (then === "is refused") await m.ends({ row: "Beta", notice: REFUSED, remembered: ["", "Beta"] });
      else expect([m.chip(), m.notice(), await m.turn()]).toEqual(["Beta", "", "beta"]);
    });
  }

  test("to the write before a message: nothing is said, and the next message tries again", async () => {
    let down = true;
    const m = await setUp({ remembered: "Alpha", page: { answer: (c) => (isPatch(c) && down ? html(502) : undefined) } });
    expect(await m.turn()).toBe("m");
    expect([m.chip(), m.notice(), m.page.calls.some(isRowRead)]).toEqual(["", "", false]);
    down = false;
    await m.ends({ row: "", shows: "Alpha", remembered: ["", "Alpha"] });
    expect(m.patches().length).toBe(2);
  });
});

test("a stored preference that cannot be read: this browser's copy is used and not written over it", async () => {
  const read = spyOn(preferencesDb, "getChatPreferences").mockRejectedValue(new Error("connection lost"));
  const m = await setUp({ remembered: "Beta" });
  m.page.storage.setItem(`muninn-connector-${BOT}`, m.id.Alpha);
  await m.toBot(BOT);
  m.page.pickThread(m.thread.id);
  await m.page.quiet();
  read.mockRestore();
  await m.ends({ row: "", shows: "Alpha", remembered: ["Alpha", "Beta"] });
  expect(m.page.calls.filter(isPut)).toEqual([]);
});

test("the notice stands in its own thread only, one at a time, until the thread takes a model", async () => {
  let refuse = true;
  const m = await setUp({ own: "Alpha", page: { answer: (c) => (isPatch(c) && refuse ? Response.json(no, { status: 400 }) : undefined) } });
  const open = async (id: string) => { m.page.pickThread(id); await m.page.quiet(); return m.notice(); };
  m.pick("Beta");
  await m.page.quiet();
  expect([m.notice(), await open(m.other.id), await open(m.thread.id)]).toEqual([REFUSED, "", REFUSED]);
  await open(m.other.id);
  m.pick("Gamma");
  await m.page.quiet();
  expect([m.notice(), await open(m.thread.id)]).toEqual([REFUSED, ""]);
  await open(m.other.id);
  refuse = false;
  m.page.holdAnswer = isPatch;
  m.pick("Beta");
  expect(m.notice()).toBe("");
  await m.deliver();
  await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
});

describe("the list of threads is read again", () => {
  /** The bot is clicked again, and the thread opened. */
  const readAgain = async (m: Awaited<ReturnType<typeof setUp>>) => { await m.toBot(BOT); m.page.pickThread(m.thread.id); await m.page.quiet(); };

  for (const n of ["Beta", ""] as const) {
    test(`and the thread has ${n || "the bot's default"} after no clear answer to that pick: nothing is said`, async () => {
      const m = await setUp({ own: "Alpha", page: { answer: (c) => (isRowRead(c) ? html(502) : undefined) } });
      m.page.loseAnswer = isPatch;
      m.pick(n);
      await m.page.quiet();
      expect([m.chip(), m.notice()]).toEqual(["Alpha", UNKNOWN]);
      m.page.loseAnswer = null;
      await readAgain(m);
      await m.ends({ row: n, remembered: [n, n] });
    });
  }

  test("and the thread got a model elsewhere: it does not say that the bot's default answers", async () => {
    const m = await setUp({ remembered: "Gamma" });
    await m.remove("Gamma");
    await m.turn();
    await readAgain(m);
    expect(m.notice()).toBe(STAMP_REFUSED);
    await m.setRow("Alpha");
    await readAgain(m);
    await m.ends({ row: "Alpha", remembered: ["", ""] });
  });

  test("and the thread got the refused model elsewhere: nothing is said; another one: it still is", async () => {
    const m = await setUp({ own: "Alpha", page: { answer: (c) => (isPatch(c) ? Response.json(no, { status: 403 }) : undefined) } });
    m.pick("Beta");
    await m.page.quiet();
    await m.setRow("Gamma");
    await readAgain(m);
    expect([m.chip(), m.notice()]).toEqual(["Gamma", REFUSED]);
    await m.setRow("Beta");
    await readAgain(m);
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });
});

test("the thread route: `null` clears the model, an empty value of another kind is a 400 that changes nothing", async () => {
  const m = await setUp({ own: "Alpha" });
  const app = new Hono().route("/chat", createChatRoutes([bot], {} as Config, {}));
  const write = async (connectorId: unknown) => {
    const res = await app.request(`/chat/threads/${m.thread.id}/connector`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ connectorId }) });
    return [connectorId, res.status, (await getThreadById(m.thread.id))!.connectorId ?? null];
  };
  const got = [await write(""), await write(0), await write(false)];
  expect(got).toEqual([["", 400, m.id.Alpha], [0, 400, m.id.Alpha], [false, 400, m.id.Alpha]]);
  expect(await write(null)).toEqual([null, 200, null]);
});

test("the routes: a model that is gone, a wiki thread, an `onlyIfEmpty` that is no boolean, a read that fails", async () => {
  const m = await setUp({ own: "Alpha", remembered: "Alpha" });
  const app = new Hono().route("/chat", createChatRoutes([bot], {} as Config, {}));
  const write = async (method: string, url: string, body: unknown) => {
    const res = await app.request(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return [res.status, await res.json()];
  };
  const thread = `/chat/threads/${m.thread.id}/connector`;
  await m.remove("Gamma");
  for (const onlyIfEmpty of [null, "true", 1, {}]) {
    expect(await write("PATCH", thread, { connectorId: m.id.Beta, onlyIfEmpty })).toEqual([400, { error: "onlyIfEmpty must be a boolean" }]);
  }
  expect((await getThreadById(m.thread.id))!.connectorId).toBe(m.id.Alpha);
  expect(await write("PATCH", thread, { connectorId: m.id.Gamma })).toEqual([400, { error: "No such connector" }]);
  expect(await write("PATCH", thread, { connectorId: m.id.Beta, onlyIfEmpty: true })).toEqual([200, { ok: true, connectorId: m.id.Alpha }]);
  expect(await write("PATCH", thread, { connectorId: m.id.Beta, onlyIfEmpty: false })).toEqual([200, { ok: true, connectorId: m.id.Beta }]);
  expect((await write("PATCH", `/chat/threads/${(await wikiThread()).id}/connector`, { connectorId: m.id.Beta }))[0]).toBe(409);
  expect(await write("PUT", `/chat/preferences/${USER}/${BOT}/connector`, { connectorId: m.id.Gamma })).toEqual([400, { error: "No such connector" }]);
  const read = spyOn(preferencesDb, "getChatPreferences").mockRejectedValue(new Error("connection lost"));
  expect((await app.request(`/chat/preferences/${USER}/${BOT}`)).status).toBe(500);
  read.mockRestore();
  await getDb()`ALTER TABLE threads RENAME TO threads_gone`;
  const failed = await write("PATCH", thread, { connectorId: null }).finally(() => getDb()`ALTER TABLE threads_gone RENAME TO threads`);
  expect(failed[0]).toBe(500);
});
