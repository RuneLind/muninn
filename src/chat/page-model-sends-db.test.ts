/**
 * The model selector of the served /chat page (`src/test/chat-page.ts`): what a
 * message does to the model of its thread, how the remembered model is read,
 * and the routes behind both.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, spyOn, test } from "bun:test";
import { Hono } from "hono";
import type { Config } from "../config.ts";
import * as preferencesDb from "../db/chat-preferences.ts";
import { BOT, USER, openPage, plainThread, setupChatPage, stored, until, wikiThread } from "../test/chat-page.ts";
import { DEFAULT, REFUSED_SENT, STAMP_REFUSED, STAMP_UNKNOWN, dropdown, isPatch, isPreferenceRead, makeModels, patches, runsOn, sends, setUp, setupChatModels, spied, threadWriteFails } from "../test/chat-models.ts";
import { createChatRoutes } from "./routes.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();
setupChatModels();

describe("the remembered model, sent for a thread with none before a message", () => {
  test("accepted: the thread has it", async () => {
    const m = await setUp({ remembered: "Alpha" });
    await m.send("Hello");
    await m.ends({ row: "Alpha", remembered: ["", "Alpha"] });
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
    expect(m.shown()).toEqual(onDefault);
    m.pick("Beta");
    expect(m.shown().notice).toBe("");
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("a database error, once: it may, the message is sent once, and the next one saves it", async () => {
    const m = await setUp({ remembered: "Alpha" });
    threadWriteFails();
    await m.send("Hello");
    expect(m.shown()).toEqual({ dropdown: "Alpha", chip: "", inspector: "alpha", notice: STAMP_UNKNOWN });
    await until("it is stored", async () => (await stored(m.thread.id, "user")) > 0);
    expect(sends(m.page)).toBe(1);
    await m.ends({ row: "", shows: "Alpha", notice: STAMP_UNKNOWN, remembered: ["", "Alpha"] });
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
    const m = await setUp({ remembered: "Alpha", hold: ["Alpha"], answer: (c) => (isPatch(c) && n++ ? Response.json({ error: "no" }, { status: 500 }) : undefined) });
    await m.remove("Alpha");
    m.page.send("One");
    m.page.send("Two");
    await m.out("Alpha", 2);
    await m.release("Alpha");
    await m.release("Alpha");
    await m.ends({ row: "", notice: STAMP_REFUSED, remembered: ["", ""] });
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
    await m.ends({ row: "", notice: STAMP_REFUSED, remembered: ["", ""] });
  });

  for (const accepted of [true, false]) {
    test(`${accepted ? "accepted" : "refused"} after a newer pick was accepted: the pick stands, with no notice`, async () => {
      // Accepted reaches the server after the pick. Refused was before it, and only the answer is late.
      const m = await setUp({ remembered: "Alpha", hold: accepted ? ["Alpha"] : [] });
      if (!accepted) await m.remove("Alpha");
      m.page.holdAnswer = accepted ? null : (c) => isPatch(c) && c.body!.connectorId === m.id.Alpha;
      m.page.send("Hello");
      await until("it is out", () => m.held.length + m.page.heldAnswers.length === 1);
      m.pick("Beta");
      await m.page.quiet(1);
      if (accepted) await m.release("Alpha");
      else await m.deliver();
      expect(patches(m.page).length).toBe(2);
      await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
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
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("never sent for a thread that has a model of its own", async () => {
    const m = await setUp({ own: "Gamma", remembered: "Alpha" });
    await m.send("Hello");
    expect(patches(m.page)).toEqual([]);
    await m.ends({ row: "Gamma", remembered: ["", "Alpha"] });
  });

  test("a thread opened from the wiki reader, which runs on the bot's default, shows that", async () => {
    const m = await setUp({ remembered: "Alpha", search: "&src=wiki" });
    const onDefault = { dropdown: "", chip: "", inspector: DEFAULT, notice: "" };
    expect(m.shown()).toEqual(onDefault);
    await m.send("Hello");
    await m.ends({ row: "", remembered: ["", "Alpha"] });
    expect(patches(m.page)).toEqual([]);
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
    await m.ends({ row: "", shows: "Alpha", notice: REFUSED_SENT, remembered: ["", "Alpha"] });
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
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });

  test("in another thread: that one is sent the remembered model", async () => {
    const m = await setUp({ own: "Alpha", remembered: "Gamma", hold: ["Beta"] });
    m.pick("Beta");
    m.page.pickThread(m.other.id);
    await m.send("Hello");
    expect(m.shown()).toEqual(runsOn("Gamma"));
    await m.release("Beta");
    await m.ends({ row: "Gamma", remembered: ["Beta", "Beta"] });
    m.page.pickThread(m.thread.id);
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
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
    await m.ends({ row: "Beta", remembered: ["Beta", "Beta"] });
  });
});

describe("the remembered model is read", () => {
  test("while it is, the dropdown cannot be used", async () => {
    const id = await makeModels();
    await plainThread();
    let go!: () => void;
    const page = await openPage({ answer: (c) => (isPreferenceRead(c) ? new Promise<undefined>((r) => (go = () => r(undefined))) : undefined) });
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
    const page = await openPage({ storage: { [`muninn-connector-${BOT}`]: id.Beta }, answer: (c) => (isPreferenceRead(c) ? "hang" : undefined) });
    await until("a thread", () => !!page.$(".thread-item.active"));
    await page.quiet();
    expect(page.limits).toEqual([10_000]);
    expect([dropdown(page).value, dropdown(page).disabled]).toEqual([id.Beta, false]);
    expect((await preferencesDb.getChatPreferences(USER, BOT)).preferredConnectorId).toBe(id.Alpha);
  });
});

describe("the routes: a refusal is 400 or 409, a failure 500", () => {
  const app = () => new Hono().route("/chat", createChatRoutes([], {} as Config, {}));
  const write = async (method: string, url: string, connectorId: string | null, more: object = {}) => {
    const res = await app().request(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ connectorId, ...more }) });
    return [res.status, await res.json()] as [number, unknown];
  };
  const GONE = "00000000-0000-4000-8000-000000000000";

  test("a thread's model", async () => {
    const url = `/chat/threads/${(await plainThread()).id}/connector`;
    expect(await write("PATCH", url, GONE)).toEqual([400, { error: "No such connector" }]);
    expect((await write("PATCH", `/chat/threads/${(await wikiThread()).id}/connector`, null))[0]).toBe(409);
    threadWriteFails();
    expect(await write("PATCH", url, null)).toEqual([500, { error: "Failed to update the thread's connector" }]);
    expect(await write("PATCH", url, null)).toEqual([200, { ok: true, connectorId: null }]);
    const { Alpha, Beta } = await makeModels();
    const fill = { onlyIfEmpty: true };
    expect(await write("PATCH", url, Alpha, fill)).toEqual([200, { ok: true, connectorId: Alpha }]);
    expect(await write("PATCH", url, Beta, fill)).toEqual([200, { ok: true, connectorId: Alpha }]);
    expect(await write("PATCH", url, Beta)).toEqual([200, { ok: true, connectorId: Beta }]);
    expect(await write("PATCH", url, null)).toEqual([200, { ok: true, connectorId: null }]);
    expect(await write("PATCH", url, GONE, fill)).toEqual([400, { error: "No such connector" }]);
    expect((await write("PATCH", `/chat/threads/${GONE}/connector`, Alpha, fill))[0]).toBe(404);
  });

  test("the remembered model", async () => {
    const url = `/chat/preferences/${USER}/${BOT}/connector`;
    expect(await write("PUT", url, GONE)).toEqual([400, { error: "No such connector" }]);
    spied(spyOn(preferencesDb, "setPreferredConnector")).mockRejectedValueOnce(new Error("connection lost"));
    expect(await write("PUT", url, null)).toEqual([500, { error: "Failed to save preferences" }]);
    expect(await write("PUT", url, null)).toEqual([200, { ok: true }]);
  });

  test("a remembered model that cannot be read", async () => {
    spied(spyOn(preferencesDb, "getChatPreferences")).mockRejectedValueOnce(new Error("connection lost"));
    const read = async () => { const res = await app().request(`/chat/preferences/${USER}/${BOT}`); return [res.status, await res.json()]; };
    expect(await read()).toEqual([500, { connectorId: null, error: "Failed to fetch chat preferences" }]);
    expect(await read()).toEqual([200, { connectorId: null }]);
  });

  test("a bot's default user that cannot be read", async () => {
    spied(spyOn(preferencesDb, "getBotDefaultUser")).mockRejectedValueOnce(new Error("connection lost"));
    const read = async () => { const res = await app().request(`/chat/bot-preferences/${BOT}/default-user`); return [res.status, await res.json()]; };
    expect(await read()).toEqual([500, { userId: null, error: "Failed to fetch default user" }]);
    expect(await read()).toEqual([200, { userId: null }]);
  });
});
