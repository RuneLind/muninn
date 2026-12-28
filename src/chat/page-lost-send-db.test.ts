/**
 * The served /chat page (`src/test/chat-page.ts`) when an ordinary message meets a dead connection or an
 * error: its text comes back with a notice, unless the server has the message all the same. And the route,
 * when it gets a message twice. And a question from the wiki's window whose model cannot run here.
 *
 * Its own process: it mocks the embedding module.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import { LOGIN_URL_HINT } from "../auth/zones.ts";
import { createThread, getThreadById, switchThread } from "../db/threads.ts";
import { setPendingMessage } from "./pending-messages.ts";
import { createChatRoutes } from "./routes.ts";
import { chatState } from "./state.ts";
import { BOT, USER, bot, modelTurns, openPage, openThread, plainThread, setupChatPage, sleep, stored, until, type Call, type Page, type PageOptions } from "../test/chat-page.ts";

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
      const page = await openThread(t.id, { ...SKIP, stoppedClock: true });
      // The socket went too, so only a read can show the message.
      page.holdFrame = () => true;
      page.instead = (c) => (isSend(c) ? lost() : undefined);
      page.send("Hello?");
      await until("the turn", () => modelTurns.length === 1);
      await page.pass(2);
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

// Chrome sends a POST again, by itself, when a connection it reuses is reset before the answer.
describe("the server gets the same message twice", () => {
  const routes = () => createChatRoutes([bot], { profile: "default", claudeModel: "m", claudeTimeoutMs: 20_000 } as never, {});
  const talk = async (user: string) => (await chatState.findOrCreateBotConversation({ botName: BOT, userId: user, username: user })).id;
  async function sender(user = USER, threadId?: string) {
    const [conv, thread] = [await talk(user), threadId ?? (await switchThread(user, BOT, "work")).id];
    const app = routes();
    return {
      thread,
      post: async (messageId: string, text = "Hello?") => {
        const res = await app.request(`/conversations/${conv}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, threadId: thread, skipExtractions: true, messageId }) });
        return `${res.status} ${await res.text()}`;
      },
    };
  }
  const OK = '202 {"status":"processing"}';
  const rows = async (thread: string) => (await getDb()`SELECT role, content, source FROM messages WHERE thread_id = ${thread} ORDER BY created_at, role DESC`).map((r) => `${r.role}: ${r.content}${r.source ? ` (${r.source})` : ""}`);
  /** Every turn that was started answers; then what is stored, and what was shown live. */
  async function outcome(thread: string, turns: number, shown: string[]) {
    await until("the model is asked", () => modelTurns.length >= turns);
    await sleep(60);
    for (const m of modelTurns) { m.say("Hi."); m.end(); }
    await until("the answers are stored", async () => (await stored(thread, "assistant")) >= turns);
    await sleep(60);
    return { rows: await rows(thread), shown };
  }
  const listen = () => {
    const shown: string[] = [];
    const stop = chatState.subscribe((e) => void (e.type === "message" && shown.push(`${e.message.sender}: ${e.message.text}`)));
    return { shown, stop };
  };
  const once = { rows: ["user: Hello?", "assistant: Hi."], shown: ["user: Hello?", "bot: Hi."] };

  for (const copies of [2, 5]) {
    test(`${copies} at the same time: one turn, and all are told the same`, async () => {
      const [{ thread, post }, id, live] = [await sender(), crypto.randomUUID(), listen()];
      expect(await Promise.all(Array.from({ length: copies }, () => post(id)))).toEqual(Array(copies).fill(OK));
      expect(await outcome(thread, 1, live.shown)).toEqual(once);
      live.stop();
    });
  }

  test("one after the other, while the turn runs and once it is over; the letters' case does not matter", async () => {
    const [{ thread, post }, id, live] = [await sender(), crypto.randomUUID(), listen()];
    expect([await post(id), await post(id.toUpperCase())]).toEqual([OK, OK]);
    expect(await outcome(thread, 1, live.shown)).toEqual(once);
    expect([await post(id), await post(id)]).toEqual([OK, OK]);
    await sleep(60);
    expect({ rows: await rows(thread), shown: live.shown, turns: modelTurns.length }).toEqual({ ...once, turns: 1 });
    live.stop();
  });

  test("the same id with another text: it is the same message, and the first text stands", async () => {
    const [{ thread, post }, id, live] = [await sender(), crypto.randomUUID(), listen()];
    expect([await post(id), await post(id, "Another?")]).toEqual([OK, OK]);
    expect(await outcome(thread, 1, live.shown)).toEqual(once);
    live.stop();
  });

  for (const when of ["stored", "on its way"] as const) {
    for (const [whose, other] of [["another user's", () => sender("ola")], ["another thread's", async () => sender(USER, (await switchThread(USER, BOT, "other")).id)]] as const) {
      test(`${whose} id, ${when}: the message goes as if it had none, and nobody is told`, async () => {
        const [theirs, id] = [await other(), crypto.randomUUID()];
        const mine = await sender();
        const first = theirs.post(id, "Theirs?");
        if (when === "stored") {
          await outcome(theirs.thread, 1, []);
          modelTurns.length = 0;
        }
        expect([await mine.post(id), await first]).toEqual([OK, OK]);
        await until("both are asked", () => modelTurns.length === (when === "stored" ? 1 : 2));
        for (const m of modelTurns) { m.say("Hi."); m.end(); }
        await until("both are answered", async () => (await stored(theirs.thread, "assistant")) === 1 && (await stored(mine.thread, "assistant")) === 1);
        expect([await rows(mine.thread), await rows(theirs.thread)]).toEqual([once.rows, ["user: Theirs?", "assistant: Hi."]]);
        if (when === "stored") {
          // Not lost either, for want of an id of its own.
          expect(await mine.post(id, "Again?")).toBe(OK);
          await until("that one is stored too", async () => (await stored(mine.thread, "user")) === 2);
        }
      });
    }
  }

  test("an answer's id is no message of the sender's", async () => {
    const [{ thread, post }, id] = [await sender(), crypto.randomUUID()];
    await getDb()`INSERT INTO messages (id, user_id, bot_name, role, content, platform, thread_id, created_at) VALUES (${id}, ${USER}, ${BOT}, 'assistant', 'Before.', 'web', ${thread}, now() - interval '1 hour')`;
    expect(await post(id)).toBe(OK);
    await until("the model is asked", () => modelTurns.length === 1);
    expect(await rows(thread)).toEqual(["assistant: Before.", "user: Hello?"]);
  });

  test("a turn that ended before its question was stored leaves the id free", async () => {
    const [{ thread, post }, id] = [await sender(), crypto.randomUUID()];
    // Postgres takes no NUL in a text.
    expect(await post(id, "Hello\0?")).toBe(OK);
    await sleep(100);
    expect([await post(id), await stored(thread, "user")]).toEqual([OK, 0]);
    await until("it is stored", async () => (await stored(thread, "user")) === 1);
  });

  test("a refused one leaves its id free: sent again, it goes", async () => {
    const [{ thread }, id] = [await sender(), crypto.randomUUID()];
    const conv = await talk(USER);
    const send = (b: typeof bot) => createChatRoutes([b], { profile: "default", claudeModel: "m", claudeTimeoutMs: 20_000 } as never, {})
      .request(`/conversations/${conv}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Hello?", threadId: thread, skipExtractions: true, messageId: id }) });
    expect((await send({ ...bot, name: "none" })).status).toBe(404);
    expect((await send(bot)).status).toBe(202);
    await until("it is stored", async () => (await stored(thread, "user")) === 1);
  });
});

describe("the second look", () => {
  test("the network is gone for the first: the second finds the message", async () => {
    const t = await plainThread();
    const page = await openThread(t.id, { ...SKIP, stoppedClock: true });
    page.holdFrame = () => true;
    let reads = 0;
    page.instead = (c) => (isSend(c) || (isRead(c) && ++reads === 1) ? cut() : undefined);
    page.send("Hello?");
    await until("the turn", () => modelTurns.length === 1);
    await page.pass(2);
    await until("the message is shown", () => page.bubbles().length > 0);
    await sleep(40);
    expect(state(page)).toEqual({ box: "", notice: "", said: ["Hello?"] });
  });

  test("the first lacks it and the second fails after a 500: nobody can say", async () => {
    let reads = 0;
    const page = await openThread((await plainThread()).id, { ...SKIP, answer: (c) => (isSend(c) ? ((reads = 1), new Response("no", { status: 500 })) : isRead(c) && reads && ++reads === 3 ? cut() : undefined) });
    page.send("Hello?");
    await back(page);
    expect([reads, state(page)]).toEqual([3, { ...kept, notice: PERHAPS }]);
  });

  test("while the page looks it says that the message is being sent, and no longer", async () => {
    const page = await openThread((await plainThread()).id, { ...SKIP, stoppedClock: true, answer: (c) => (isSend(c) ? cut() : undefined) });
    const said = () => [page.$("#chatStatus")!.textContent, page.thinking()];
    page.send("Hello?");
    await page.settled();
    expect(said()).toEqual(["Sending...", true]);
    await page.pass(1);
    expect(said()).toEqual(["Sending...", true]);
    await page.pass(1);
    expect([said(), state(page)]).toEqual([["", false], { ...kept, notice: PERHAPS }]);
  });

  test("the turn's own status takes the place of it, and stays when the look is over", async () => {
    const page = await openThread((await plainThread()).id, SKIP);
    page.holdAnswer = isSend;
    page.instead = (c) => (isSend(c) ? new Response("no", { status: 500 }) : undefined);
    page.send("Hello?");
    await until("the model is asked", () => modelTurns.length === 1 && page.heldAnswers.length === 1);
    await sleep(60);
    const status = page.$("#chatStatus")!.textContent;
    expect(["", "Sending..."]).not.toContain(status);
    page.heldAnswers[0]!();
    await sleep(60);
    expect([page.$("#chatStatus")!.textContent, page.thinking()]).toEqual([status, true]);
  });

  test("it comes live during the last look, which fails: it is not given back", async () => {
    let end = () => {};
    let looks = 0;
    let down = false;
    const page = await openThread((await plainThread()).id, { ...SKIP, answer: (c) => (down && isRead(c) ? (++looks === 1 ? cut() : new Promise<Response>((_, no) => { end = () => no(new TypeError("fetch failed")); })) : undefined) });
    down = true;
    page.holdFrame = () => looks < 2;
    page.instead = (c) => (isSend(c) ? cut() : undefined);
    page.send("Hello?");
    await until("the last look", () => looks === 2);
    await until("the turn", () => modelTurns.length === 1);
    for (const f of page.heldFrames.splice(0)) f();
    down = false;
    end();
    await sleep(40);
    expect(state(page)).toEqual({ box: "", notice: "", said: ["Hello?"] });
  });
});

describe("the message shows up after the page has given it back", () => {
  /** The server has the message; the page has it in the box, with the notice. */
  async function givenBack(name = "work", also?: string) {
    const t = await plainThread(name);
    const page = await openThread(t.id, SKIP);
    let down = true;
    page.holdFrame = () => down;
    page.instead = (c) => (down && (isSend(c) || isRead(c)) ? cut() : undefined);
    page.send("Hello?");
    if (also) page.box().value = also;
    await until("the text is back", () => page.box().value.includes("Hello?"));
    expect(page.$("#chatTransientError")!.textContent).toBe(PERHAPS);
    return { t, page, up: () => { down = false; } };
  }

  test("live: the notice goes, and the text goes out of the box", async () => {
    const { page, up } = await givenBack();
    up();
    for (const f of page.heldFrames.splice(0)) f();
    await sleep(20);
    expect(state(page)).toEqual({ box: "", notice: "", said: ["Hello?"] });
  });

  test("the socket comes back and the thread is read: the same", async () => {
    const { page, up } = await givenBack();
    page.heldFrames.length = 0;
    up();
    page.drop();
    await page.reconnected(2);
    await until("the message is shown", () => page.bubbles().length > 0);
    expect(state(page)).toEqual({ box: "", notice: "", said: ["Hello?"] });
  });

  test("the box holds more than what came back: it is left alone, and the notice goes", async () => {
    const { page, up } = await givenBack("work", "half a thought");
    up();
    for (const f of page.heldFrames.splice(0)) f();
    await sleep(20);
    expect(state(page)).toEqual({ box: "Hello?\nhalf a thought", notice: "", said: ["Hello?"] });
  });

  test("another notice has taken its place: that one stays", async () => {
    const { t, page, up } = await givenBack();
    const frames = page.heldFrames.splice(0);
    up();
    chatState.publishTransientError((await chatState.botConversationId(USER, BOT))!, "Something else.", t.id);
    await until("it is said", () => page.$("#chatTransientError")!.textContent === "Something else.");
    for (const f of frames) f();
    await sleep(20);
    expect(state(page)).toEqual({ box: "", notice: "Something else.", said: ["Hello?"] });
  });

  test("two came back and one shows up: the other stays, with its notice", async () => {
    const page = await openThread((await plainThread()).id, SKIP);
    let down = true;
    // Only this test's own two: the turn of the test before can still publish here.
    page.holdFrame = (e) => down && ["First?", "Second?"].includes(e.message?.text ?? "");
    page.instead = (c) => (down && (isSend(c) || isRead(c)) ? cut() : undefined);
    page.send("First?");
    await until("the server has the first", () => page.heldFrames.length > 0);
    const first = page.heldFrames[0]!;
    page.send("Second?");
    await until("both are back", () => page.box().value === "First?\nSecond?");
    down = false;
    first();
    await sleep(20);
    expect(state(page)).toEqual({ box: "Second?", notice: PERHAPS, said: ["First?"] });
  });

  describe("the reader has gone to another thread, and writes there", () => {
    async function waiting() {
      const [t, other] = [await plainThread("here"), await plainThread("other")];
      const page = await openThread(t.id, SKIP);
      let down = true;
      page.holdFrame = () => down;
      page.instead = (c) => (down && (isSend(c) || (isRead(c) && c.url.endsWith(t.id))) ? cut() : undefined);
      page.send("Hello?");
      page.pickThread(other.id);
      await until("the looks are over", () => page.reads().filter((c) => c.url.endsWith(t.id)).length === 3);
      await sleep(30);
      page.box().value = "half a thought";
      return { page, open: () => page.pickThread(t.id), arrive: () => { down = false; for (const f of page.heldFrames.splice(0)) f(); } };
    }

    test("it shows up while the text waits for its thread: it never comes to the box", async () => {
      const { page, open, arrive } = await waiting();
      arrive();
      open();
      await sleep(40);
      expect(state(page)).toEqual({ box: "half a thought", notice: "", said: ["Hello?"] });
    });

    test("it shows up after that: the box is left alone, and the notice above it goes", async () => {
      const { page, open, arrive } = await waiting();
      open();
      await sleep(40);
      expect(state(page)).toEqual({ box: "Hello?\nhalf a thought", notice: PERHAPS, said: [] });
      arrive();
      await sleep(40);
      expect(state(page)).toEqual({ box: "Hello?\nhalf a thought", notice: "", said: ["Hello?"] });
    });
  });
});

describe("the page is loaded again before the message is sent", () => {
  const EXPIRED = () => Response.json({ error: "unauthenticated", mode: "entra", loginUrl: LOGIN_URL_HINT }, { status: 401 });
  const expired: PageOptions = { ...SKIP, answer: (c) => (isSend(c) ? EXPIRED() : undefined) };
  /** The login ran out: the text is back in the box, and the page asks to be loaded again. */
  async function lapsed(threadId: string, opts = expired) {
    const page = await openThread(threadId, opts);
    page.send("Hello?");
    await back(page);
    return page.session();
  }
  const HOUR = 3_600_000;

  test("the login has run out: the text is back in the box of its thread, once, and is not sent", async () => {
    const t = await plainThread();
    const session = await lapsed(t.id);
    const page = await openThread(t.id, { ...SKIP, session });
    expect(state(page)).toEqual({ ...kept, notice: NOT });
    expect(page.calls.filter(isSend)).toEqual([]);
    expect(JSON.stringify(page.session())).not.toContain("Hello?");
    expect((await openThread(t.id, { ...SKIP, session: page.session() })).box().value).toBe("");
  });

  test("another thread is open first: the text waits for its own", async () => {
    const [t, other] = [await plainThread("here"), await plainThread("other")];
    const page = await openThread(other.id, { ...SKIP, session: await lapsed(t.id) });
    expect(state(page)).toEqual({ box: "", notice: "", said: [] });
    page.pickThread(t.id);
    await sleep(30);
    expect(state(page)).toEqual({ ...kept, notice: NOT });
  });

  test("what is typed in the box stays, after the text that came back", async () => {
    const [t, other] = [await plainThread("here"), await plainThread("other")];
    const page = await openThread(other.id, { ...SKIP, session: await lapsed(t.id) });
    page.box().value = "half a thought";
    page.pickThread(t.id);
    await sleep(30);
    expect(page.box().value).toBe("Hello?\nhalf a thought");
  });

  test("somebody else logs in: they do not get it, and it is gone", async () => {
    const t = await plainThread();
    const ola = { mode: "session", userId: "ola", displayName: "Ola", navIdent: null, provider: "entra", role: "user" };
    const page = await openThread(t.id, { ...SKIP, session: await lapsed(t.id), answer: (c) => (c.url === "/chat/me" ? Response.json(ola) : undefined) });
    expect(state(page)).toEqual({ box: "", notice: "", said: [] });
    expect(JSON.stringify(page.session())).not.toContain("Hello?");
  });

  test("with no login, another user picked in the list does not get it either", async () => {
    const t = await plainThread();
    const page = await openThread(t.id, { storage: { ...SKIP.storage, [`muninn-chat-user-${BOT}`]: "ola" }, users: [{ userId: USER, username: "Kari" }, { userId: "ola", username: "Ola" }], session: await lapsed(t.id) });
    expect(page.box().value).toBe("");
  });

  test("an hour later it is gone", async () => {
    const t = await plainThread();
    const session = await lapsed(t.id);
    const [key, value] = Object.entries(session).find(([, v]) => v.includes("Hello?"))!;
    const aged = (ms: number) => ({ ...session, [key]: JSON.stringify((JSON.parse(value) as { at: number }[]).map((k) => ({ ...k, at: k.at - ms }))) });
    expect((await openThread(t.id, { ...SKIP, session: aged(HOUR - 60_000) })).box().value).toBe("Hello?");
    expect((await openThread(t.id, { ...SKIP, session: aged(HOUR + 1000) })).box().value).toBe("");
    // Also when no thread is opened.
    const page = await openPage({ ...SKIP, session: aged(HOUR + 1000), answer: (c) => (c.url === "/chat/me" ? new Response("no", { status: 401 }) : undefined) });
    expect(JSON.stringify(page.session())).not.toContain("Hello?");
  });

  test("kept for another bot: it does not come", async () => {
    const t = await plainThread();
    const session = Object.fromEntries(Object.entries(await lapsed(t.id)).map(([k, v]) => [k, v.replace(`"${BOT}"`, '"liv"')]));
    expect((await openThread(t.id, { ...SKIP, session })).box().value).toBe("");
  });

  test("the page's own message, still on its way, is not taken for one from before", async () => {
    const [t, other] = [await plainThread("here"), await plainThread("other")];
    const page = await openThread(t.id, SKIP);
    page.holdAnswer = isSend;
    page.holdFrame = () => true;
    page.send("Hello?");
    await until("the answer is held", () => page.heldAnswers.length === 1);
    page.pickThread(other.id);
    page.pickThread(t.id);
    expect(page.box().value).toBe("");
  });

  test("a browser that refuses storage: the page works, and the text is in the box until it is loaded again", async () => {
    const t = await plainThread();
    const page = await openThread(t.id, { ...expired, noSession: true });
    page.send("Hello?");
    await back(page);
    expect(state(page)).toEqual({ ...kept, notice: "The message was not sent: unauthenticated." });
  });

  test("something else in the storage is no text", async () => {
    const t = await plainThread();
    const key = Object.entries(await lapsed(t.id)).find(([, v]) => v.includes("Hello?"))![0];
    for (const junk of ["{", "7", '{"a":1}', "[null]"]) expect(state(await openThread(t.id, { ...SKIP, session: { [key]: junk } }))).toEqual({ box: "", notice: "", said: [] });
  });

  test("the text was sent after all, from the box: it does not come back", async () => {
    const t = await plainThread();
    let out = true;
    const page = await openThread(t.id, { ...SKIP, answer: (c) => (isSend(c) && out ? EXPIRED() : undefined) });
    page.send("Hello?");
    await back(page);
    out = false;
    page.send("Hello?");
    await until("it is sent", () => page.bubbles().length === 1);
    await sleep(30);
    expect(JSON.stringify(page.session())).not.toContain("Hello?");
  });

  test("nothing is kept of a message that was sent, or refused for another reason", async () => {
    for (const answer of [undefined, () => Response.json({ error: "no such bot" }, { status: 404 }), () => Response.json({ error: "unauthenticated", mode: "local", loginUrl: "/?muninn_token=X" }, { status: 401 })]) {
      const page = await openThread((await plainThread()).id, { ...SKIP, answer: (c) => (isSend(c) ? answer?.() : undefined) });
      page.send("Hello?");
      await until("it is over", () => page.box().value !== "" || page.bubbles().length > 0);
      await sleep(30);
      expect(JSON.stringify(page.session())).not.toContain("Hello?");
    }
  });

  test("while the page looks for a lost message: the text is back, and may have been sent", async () => {
    const t = await plainThread();
    const page = await openThread(t.id, { ...SKIP, stoppedClock: true, answer: (c) => (isSend(c) ? cut() : undefined) });
    page.send("Hello?");
    await page.settled();
    expect(state(await openThread(t.id, { ...SKIP, session: page.session() }))).toEqual({ ...kept, notice: PERHAPS });
  });

  test("the same, and the server has it: the thread shows it, and the box is empty", async () => {
    const t = await plainThread();
    const page = await openThread(t.id, SKIP);
    page.holdAnswer = isSend;
    page.holdFrame = () => true;
    page.send("Hello?");
    await until("the answer is held", () => page.heldAnswers.length === 1);
    await until("the turn", () => modelTurns.length === 1);
    expect(JSON.stringify(page.session())).toContain("Hello?");
    const again = await openThread(t.id, { ...SKIP, session: page.session() });
    await until("the message is shown", () => again.bubbles().length > 0);
    await sleep(30);
    expect(state(again)).toEqual({ box: "", notice: "", said: ["Hello?"] });
  });
});

describe("a question from the wiki's window, and a model that cannot run here", () => {
  const profile = process.env.MUNINN_PROFILE;
  let runs = "";
  beforeEach(async () => {
    process.env.MUNINN_PROFILE = "nais";
    const [row] = await getDb()`INSERT INTO connectors (name, connector_type, model, base_url) VALUES ('Runs', 'openai-compat', 'm', ${bot.baseUrl!}) RETURNING id`;
    runs = row!.id as string;
  });
  afterEach(() => {
    bot.connector = "openai-compat";
    if (profile === undefined) delete process.env.MUNINN_PROFILE;
    else process.env.MUNINN_PROFILE = profile;
  });
  /** As the wiki's window leaves it: a new thread, the question on its way, and the link to both. */
  const fromWiki = async (connectorId?: string) => {
    const { id } = await createThread(USER, BOT, "wiki question", undefined, connectorId);
    setPendingMessage(id, "Hello?");
    const page = await openPage({ ...SKIP, url: `http://localhost/chat?bot=${BOT}&thread=${id}&user=${USER}&src=wiki` });
    await back(page);
    return { id, page };
  };
  const menu = (page: Page) => page.$("#connectorDropdown") as unknown as HTMLSelectElement;
  const chosen = (page: Page) => [...menu(page).options].find((o) => o.value === menu(page).value)!;

  test("the picked one: the chat says so with the text in the box, and nothing is stored", async () => {
    const [dead] = await getDb()`INSERT INTO connectors (name, connector_type) VALUES ('Dead', 'claude-cli') RETURNING id`;
    const { id, page } = await fromWiki(dead!.id as string);
    expect(state(page)).toEqual({ ...kept, notice: "Modellen Dead kan ikke brukes her. Velg en annen modell øverst i listen over samtaler, eller start en ny samtale." });
    expect(chosen(page).textContent).toBe("Dead (cannot be used here)");
    expect(await stored(id, "user")).toBe(0);
  });

  test("the bot's own, with another one kept for the bot: the menu shows the bot's own, and the other can be chosen", async () => {
    bot.connector = "claude-cli";
    await getDb()`INSERT INTO chat_preferences (user_id, bot_name, preferred_connector_id) VALUES (${USER}, ${BOT}, ${runs})`;
    const { id, page } = await fromWiki();
    expect([menu(page).value, chosen(page).textContent, chosen(page).disabled]).toEqual(["", "claude-cli \u00b7 m (cannot be used here)", true]);
    expect(state(page)).toEqual({ ...kept, notice: "Standardmodellen kan ikke brukes her. Velg en annen modell i chatten, øverst i listen over samtaler, eller start en ny samtale der." });
    page.choose("#connectorDropdown", runs);
    await until("the thread has it", async () => (await getThreadById(id))!.connectorId === runs);
    page.send("Hello?");
    await until("the turn", () => modelTurns.length === 1);
    expect(state(page)).toMatchObject({ box: "", notice: "" });
  });
});
