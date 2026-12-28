/**
 * The served /chat page (`src/test/chat-page.ts`) when an ordinary message meets a dead connection or an
 * error: its text comes back with a notice, unless the server has the message all the same.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import { createChatRoutes } from "./routes.ts";
import { BOT, USER, bot, modelTurns, openThread, plainThread, setupChatPage, sleep, stored, until, type Call, type Page } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

const PERHAPS = "The server did not answer, so the message may not have been sent. Look for it in the thread before you send it again.";
const NOT = "The message was not sent.";
const SKIP = { storage: { "muninn-skip-extractions": "1" } };
const isSend = (c: Call) => c.method === "POST" && c.url.endsWith("/messages");
const isRead = (c: Call) => c.method === "GET" && c.url.includes("/messages?thread=");
const cut = (): never => { throw new TypeError("fetch failed"); };
const state = (page: Page) => ({ box: page.box().value, notice: page.$("#chatTransientError")?.textContent ?? page.$("#chatRefusal")!.textContent, said: page.bubbles() });
const back = (page: Page) => until("the text is back", () => page.box().value !== "");
const kept = { box: "Hello?", said: [] as string[] };

describe("the server never got it", () => {
  test("no connection at all: the text is back, and nobody can say whether it arrived", async () => {
    let down = false;
    const page = await openThread((await plainThread()).id, { ...SKIP, answer: (c) => (down && (isSend(c) || isRead(c)) ? cut() : undefined) });
    down = true;
    page.send("Hello?");
    await back(page);
    expect(state(page)).toEqual({ ...kept, notice: PERHAPS });
  });

  test("the thread can be read and lacks it, twice: the same, for the server may still be at work on it", async () => {
    const page = await openThread((await plainThread()).id, { ...SKIP, answer: (c) => (isSend(c) ? cut() : undefined) });
    const before = page.reads().length;
    page.send("Hello?");
    await back(page);
    expect([page.reads().length - before, state(page)]).toEqual([2, { ...kept, notice: PERHAPS }]);
  });

  test("a 500: the text is back, and it was not sent", async () => {
    const page = await openThread((await plainThread()).id, { ...SKIP, answer: (c) => (isSend(c) ? new Response("Internal Server Error", { status: 500 }) : undefined) });
    page.send("Hello?");
    await back(page);
    expect(state(page)).toEqual({ ...kept, notice: NOT });
  });

  for (const [name, unread] of [["is refused", () => new Response("no", { status: 500 })], ["is cut", cut]] as const) {
    test(`a 500, and a read of the thread ${name} too: nobody can say`, async () => {
      let down = false;
      const page = await openThread((await plainThread()).id, { ...SKIP, answer: (c) => (!down ? undefined : isSend(c) ? new Response("no", { status: 500 }) : isRead(c) ? unread() : undefined) });
      down = true;
      page.send("Hello?");
      await back(page);
      expect(state(page)).toEqual({ ...kept, notice: PERHAPS });
    });
  }

  test("a proxy's 502 says nothing about the server behind it", async () => {
    const page = await openThread((await plainThread()).id, { ...SKIP, answer: (c) => (isSend(c) ? new Response("<html>", { status: 502 }) : undefined) });
    page.send("Hello?");
    await back(page);
    expect(state(page)).toEqual({ ...kept, notice: PERHAPS });
  });

  for (const status of [404, 503]) {
    test(`the server's own ${status} with a reason is believed at once`, async () => {
      const page = await openThread((await plainThread()).id, { ...SKIP, answer: (c) => (isSend(c) ? Response.json({ error: "no such bot" }, { status }) : undefined) });
      const before = page.reads().length;
      page.send("Hello?");
      await back(page);
      expect([page.reads().length - before, state(page)]).toEqual([0, { ...kept, notice: "The message was not sent: no such bot." }]);
    });
  }
});

describe("the server has it, and only its answer was lost", () => {
  for (const [name, lost] of [["the connection is cut", cut], ["a 500 comes in its place", () => new Response("no", { status: 500 })]] as const) {
    test(`${name}: the message stands in the thread, once, and nothing says that it was not sent`, async () => {
      const t = await plainThread();
      const page = await openThread(t.id, SKIP);
      // The socket went too, so only a read can show the message.
      page.holdFrame = () => true;
      page.instead = (c) => (isSend(c) ? lost() : undefined);
      page.send("Hello?");
      await until("the turn", () => modelTurns.length === 1);
      await until("the message is shown", () => page.bubbles().length > 0);
      await sleep(40);
      expect(state(page)).toEqual({ box: "", notice: "", said: ["Hello?"] });
      expect(await stored(t.id, "user")).toBe(1);
    });
  }

  test("its row comes after the first look: the second finds it", async () => {
    const t = await plainThread();
    let id: unknown;
    const page = await openThread(t.id, { ...SKIP, answer: (c) => (isSend(c) ? ((id = c.body!.messageId), cut()) : undefined) });
    const before = page.reads().length;
    page.holdReads = true;
    page.send("Hello?");
    await until("the first look, which lacks it", () => page.heldReads.length === 1);
    page.holdReads = false;
    await getDb()`INSERT INTO messages (id, user_id, bot_name, role, content, platform, thread_id) VALUES (${id as string}, ${USER}, ${BOT}, 'user', 'Hello?', 'web', ${t.id})`;
    page.heldReads[0]!();
    await until("the message is shown", () => page.bubbles().length > 0);
    await sleep(40);
    expect(state(page)).toEqual({ box: "", notice: "", said: ["Hello?"] });
    expect(page.reads().length - before).toBe(3);
  });

  test("the reader has gone to another thread: that one is left alone", async () => {
    const [t, other] = [await plainThread("here"), await plainThread("other")];
    const page = await openThread(t.id, SKIP);
    page.holdAnswer = isSend;
    page.instead = (c) => (isSend(c) ? new Response("no", { status: 500 }) : undefined);
    page.send("Hello?");
    await until("the answer is held", () => page.heldAnswers.length === 1);
    page.pickThread(other.id);
    page.heldAnswers[0]!();
    await until("the other thread is drawn", () => page.bubbles().length === 0);
    await sleep(60);
    expect(state(page)).toEqual({ box: "", notice: "", said: [] });
    expect(page.reads().filter((c) => c.url.endsWith(other.id))).toHaveLength(1);
    page.pickThread(t.id);
    await until("it is there", () => page.bubbles().length === 1);
    expect(state(page)).toEqual({ box: "", notice: "", said: ["Hello?"] });
  });
});

test("the reader has gone to another thread: the text waits in the box of its own, with the notice", async () => {
  const [t, other] = [await plainThread("here"), await plainThread("other")];
  const page = await openThread(t.id, { ...SKIP, answer: (c) => (isSend(c) ? cut() : undefined) });
  page.send("Hello?");
  page.pickThread(other.id);
  await until("the looks are over", () => page.reads().filter((c) => c.url.endsWith(t.id)).length === 3);
  await sleep(30);
  expect(state(page)).toEqual({ box: "", notice: "", said: [] });
  page.pickThread(t.id);
  await sleep(30);
  expect(state(page)).toEqual({ ...kept, notice: PERHAPS });
});

test("what was typed since stays, after the text that came back", async () => {
  const page = await openThread((await plainThread()).id, { ...SKIP, answer: (c) => (isSend(c) ? cut() : undefined) });
  page.send("Hello?");
  page.box().value = "half a thought";
  await until("the text is back", () => page.box().value.includes("Hello?"));
  expect(page.box().value).toBe("Hello?\nhalf a thought");
});

test("the same words sent twice and the second lost: the first in the thread is not taken for it", async () => {
  let n = 0;
  const page = await openThread((await plainThread()).id, { ...SKIP, answer: (c) => (isSend(c) && ++n === 2 ? cut() : undefined) });
  page.send("Hello?");
  page.send("Hello?");
  await back(page);
  expect(state(page)).toEqual({ box: "Hello?", notice: PERHAPS, said: ["Hello?"] });
});

test("an id that is none is not used: the message is stored all the same", async () => {
  const t = await plainThread();
  const page = await openThread(t.id, SKIP);
  const conv = page.reads()[0]!.url.split("/")[3]!;
  const send = (messageId: unknown) => createChatRoutes([bot], { profile: "default", claudeModel: "m", claudeTimeoutMs: 20_000 } as never, {})
    .request(`/conversations/${conv}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Hello?", threadId: t.id, skipExtractions: true, messageId }) });
  const own = crypto.randomUUID();
  for (const id of [own, "x'; --", 7]) expect((await send(id)).status).toBe(202);
  await until("all are stored", async () => (await stored(t.id, "user")) === 3);
  const rows = await getDb()`SELECT id FROM messages WHERE thread_id = ${t.id} AND role = 'user'`;
  expect(rows.filter((r) => r.id === own)).toHaveLength(1);
});
