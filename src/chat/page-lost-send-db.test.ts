/**
 * The served /chat page (`src/test/chat-page.ts`) when an ordinary message meets a dead connection or an
 * error: its text comes back with a notice, unless the server has the message all the same. A message that is
 * sent again is in `page-send-again-db.test.ts`.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import { saveMessage } from "../db/messages.ts";
import { createChatRoutes } from "./routes.ts";
import { chatState } from "./state.ts";
import { BOT, USER, bot, modelTurns, openThread, plainThread, setupChatPage, sleep, startTurn, stored, until, wikiThread, type Call, type Page } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

const PERHAPS = "The server did not answer, so the message may not have been sent. Look for it in the thread before you send it again.";
const NOT = "The message was not sent.";
const NO_BOT = "The message was not sent: no such bot.";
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
      expect([page.reads().length - before, state(page)]).toEqual([0, { ...kept, notice: NO_BOT }]);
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

  for (const last of ["First?", "Second?"]) {
    test(`two come back, «${last}» last, and the first shows up: the other stays, with what was said of it`, async () => {
      const page = await openThread((await plainThread()).id, SKIP);
      let down = true;
      // Only this test's own two: the turn of the test before can still publish here.
      page.holdFrame = (e) => down && ["First?", "Second?"].includes(e.message?.text ?? "");
      page.holdAnswer = isSend;
      page.instead = (c) => (!down ? undefined : isRead(c) ? cut() : !isSend(c) ? undefined
        : c.body!.text === "First?" ? new Response("<html>", { status: 502 }) : Response.json({ error: "no such bot" }, { status: 404 }));
      page.send("First?");
      await until("the first is on its way", () => page.heldAnswers.length === 1 && page.heldFrames.length > 0);
      const first = page.heldFrames[0]!;
      page.send("Second?");
      await until("both are on their way", () => page.heldAnswers.length === 2);
      for (const text of last === "First?" ? ["Second?", "First?"] : ["First?", "Second?"]) {
        page.heldAnswers[text === "First?" ? 0 : 1]!();
        await until(`${text} is back`, () => page.box().value.includes(text));
      }
      expect(state(page)).toEqual({ box: "First?\nSecond?", notice: last === "First?" ? PERHAPS : NO_BOT, said: [] });
      down = false;
      first();
      await sleep(20);
      expect(state(page)).toEqual({ box: "Second?", notice: NO_BOT, said: ["First?"] });
    });
  }

  test("two come back and a read has both: nothing is left to say", async () => {
    const { page, up } = await givenBack();
    page.box().value = "";
    page.send("Once more?");
    await until("that one is back too", () => page.box().value.includes("Once more?"));
    page.heldFrames.length = 0;
    up();
    page.drop();
    await page.reconnected(2);
    await until("both are shown", () => page.bubbles().length === 2);
    expect(state(page)).toEqual({ box: "", notice: "", said: ["Hello?", "Once more?"] });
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

describe("the notice that the thread could not be read takes the place of an unsent message's", () => {
  /** The server never got «Hello?», and then four reads failed; so will `more`. */
  async function outage(more = 0) {
    let failing = 0, sendsFail = true;
    const [t, other] = [await plainThread("here"), await plainThread("other")];
    const page = await openThread(t.id, { ...SKIP, answer: (c) => (sendsFail && isSend(c) ? cut() : failing > 0 && isRead(c) ? (failing--, new Response("no", { status: 502 })) : undefined) });
    page.send("Hello?");
    await back(page);
    const readsFail = async () => {
      failing = 4 + more;
      page.drop();
      await until("the notice of the reads", () => state(page).notice.startsWith("What came while the connection was down"));
    };
    await readsFail();
    return { t, other, page, readsFail, sendsWork: () => { sendsFail = false; } };
  }

  for (const [how, read] of [["the page catches up", (page: Page) => page.drop()], ["the reader selects the thread again", (page: Page, id: string) => page.pickThread(id)]] as const) {
    test(`${how}: the message's own is back`, async () => {
      const { t, page } = await outage();
      const landed = page.landed;
      read(page, t.id);
      await until("a read", () => page.landed > landed);
      await sleep(30);
      expect(state(page)).toEqual({ ...kept, notice: PERHAPS });
    });
  }

  test("the reader selects the thread again while nothing can be read: the message's own is there, and stays when it can", async () => {
    const { t, page } = await outage(1);
    page.pickThread(t.id);
    await until("the read has failed", () => page.$("#chatMessages .empty-state")?.textContent === "Failed to load messages");
    expect(state(page)).toEqual({ ...kept, notice: PERHAPS });
    const landed = page.landed;
    page.pickThread(t.id);
    await until("a read", () => page.landed > landed);
    await sleep(30);
    expect(state(page)).toEqual({ ...kept, notice: PERHAPS });
    expect(page.$("#chatMessages .empty-state")?.textContent ?? "").not.toBe("Failed to load messages");
  });

  test("a later notice stands: it is not pushed away", async () => {
    const { t, page } = await outage();
    chatState.publishTransientError((await chatState.botConversationId(USER, BOT))!, "Something else.", t.id);
    await until("it is said", () => state(page).notice === "Something else.");
    const landed = page.landed;
    page.drop();
    await until("a read", () => page.landed > landed);
    await (await startTurn("chat", t.id, "From another window")).end("An answer.");
    await until("live", () => page.bubbles().length === 2);
    expect(state(page).notice).toBe("Something else.");
  });

  test("the thread is deleted: a message elsewhere does not bring it back", async () => {
    const { t, other, page } = await outage();
    page.$(`.thread-item-delete[data-delete-id="${t.id}"]`)!.click();
    await until("no thread is open", () => page.$(".chat-title")!.textContent === "Select a thread");
    await startTurn("chat", other.id, "From another window");
    await until("live", () => page.bubbles().length > 0);
    expect(!!page.$("#chatTransientError")).toBe(false);
  });

  test("the message has been sent since: it stays away", async () => {
    const { page, readsFail, sendsWork } = await outage();
    sendsWork();
    page.send("Hello?");
    await until("the message is shown", () => page.bubbles().length > 0);
    await readsFail();
    const landed = page.landed;
    page.drop();
    await until("a read", () => page.landed > landed);
    await sleep(30);
    expect(state(page).notice).toBe("");
  });

  test("the reader has been in another thread: it stays away, as every notice does", async () => {
    const { t, other, page } = await outage();
    page.drop();
    await until("the message's own is back", () => state(page).notice === PERHAPS);
    for (const id of [other.id, t.id]) {
      const landed = page.landed;
      page.pickThread(id);
      await until("a read", () => page.landed > landed);
      await sleep(30);
      expect(state(page).notice).toBe("");
    }
  });
});

describe("which notice is kept when the thread is selected again", () => {
  const chatThread = () => plainThread("here");
  const peerThread = () => plainThread("peer:lab/ada");
  const no = (status: number, error: string) => () => Response.json({ error }, { status });
  async function lost(thread: () => Promise<{ id: string }>, text: string, answer: () => Response, notice: string) {
    const t = await thread();
    const page = await openThread(t.id, { ...SKIP, answer: (c) => (isSend(c) ? answer() : undefined) });
    page.send(text);
    await back(page);
    await until("it is said", () => state(page).notice === notice);
    return { t, page };
  }
  async function selectAgain(page: Page, id: string) {
    const landed = page.landed;
    page.pickThread(id);
    await until("a read", () => page.landed > landed);
    await sleep(30);
    return state(page).notice;
  }

  // The message has the id the page gave it: the page sees it when it comes.
  for (const [what, thread, text, answer, notice] of [
    ["a message in a chat thread was refused", chatThread, "Hello?", no(404, "no such bot"), NO_BOT],
    ["no answer to a quote in a chat thread", chatThread, "> Hello?", cut, PERHAPS],
    ["no answer to a message to the bot in a peer's thread", peerThread, "Hello?", cut, PERHAPS],
  ] as const) {
    test(`${what}: kept`, async () => {
      const { t, page } = await lost(thread, text, answer, notice);
      expect(await selectAgain(page, t.id)).toBe(notice);
    });
  }

  // The server stored it under another id, and nothing tells the page. A refusal is no proof: a browser can send a
  // request twice by itself, and the second can be refused after the first was stored.
  for (const [what, answer, notice] of [
    ["no answer", cut, "The message was not sent: the server did not answer."],
    ["a refusal", no(409, "A turn is running."), "A turn is running."],
  ] as const) {
    test(`${what} in a page's Discuss thread, which had the message: not kept`, async () => {
      const { t, page } = await lost(wikiThread, "Hello?", answer, notice);
      await (await startTurn("wiki", t.id, "Hello?")).end("The answer.");
      await until("live", () => page.bubbles().length === 2);
      expect(await selectAgain(page, t.id)).toBe("");
    });
  }

  for (const [what, text, answer, notice] of [
    ["no answer", "> ada Hello?", cut, PERHAPS],
    ["no answer, with a space first", "  > ada Hello?", cut, PERHAPS],
    ["a refusal", "> ada Hello?", no(503, "no such peer"), "The message was not sent: no such peer."],
  ] as const) {
    test(`${what} to a message to a peer, which had it: not kept`, async () => {
      const { t, page } = await lost(peerThread, text, answer, notice);
      const id = await saveMessage({ userId: USER, botName: BOT, username: "ada", role: "user", content: "Hello?", platform: "web", threadId: t.id });
      chatState.addMessage((await chatState.botConversationId(USER, BOT))!, { id, timestamp: Date.now(), sender: "user", text: "Hello?", threadId: t.id });
      await until("live", () => page.bubbles().length === 1);
      expect(await selectAgain(page, t.id)).toBe("");
    });
  }

  test("a page's Discuss thread refused it, and is closed elsewhere: the read-only thread does not say why", async () => {
    const { t, page } = await lost(wikiThread, "Hello?", no(409, "A turn is running."), "A turn is running.");
    chatState.publishTransientError((await chatState.botConversationId(USER, BOT))!, "Closed.", t.id, "closed");
    await until("read-only", () => page.box().disabled);
    await sleep(60);
    expect(state(page).notice).toBe("");
  });
});
