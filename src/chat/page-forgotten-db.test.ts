/**
 * The served /chat page (`src/test/chat-page.ts`) when the server no longer knows
 * its conversation: it restarted before the user's first stored message.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { chatState } from "./state.ts";
import { BOT, USER, modelTurns, openPage, openThread, plainThread, setupChatPage, sleep, startTurn, stored, until, wikiThread, type Call, type Page } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

const sends = (page: Page) => page.calls.filter((c) => c.method === "POST" && c.url.endsWith("/messages")).length;
const remakes = (page: Page) => page.calls.filter((c) => c.method === "POST" && c.url === "/chat/conversations").length;

describe("a server that restarted and no longer knows the conversation", () => {
  test("a turn the restart took leaves no Thinking", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    await startTurn("chat", t.id, "Are you there?");
    expect(page.thinking()).toBe(true);
    page.drop();
    chatState.clear();
    await page.reconnected(2);
    await until("the status is gone", () => !page.thinking());
    expect(page.bubbles()).toEqual(["Are you there?"]);
  });

  test("the page makes it again and sends the message once", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    chatState.clear();
    page.drop();
    await page.reconnected(2);
    await until("the catch-up has made it again", () => chatState.getConversations().length === 1);
    chatState.clear(); // and the send meets the same 404
    page.send("Are you there?");
    await until("the turn", () => modelTurns.length === 1);
    modelTurns[0]!.say("Yes.");
    modelTurns[0]!.end();
    await until("the answer", () => page.bubbles().length === 2);
    expect(page.bubbles()).toEqual(["Are you there?", "Yes."]);
    expect(await stored(t.id, "user")).toBe(1);
    expect(page.box().value).toBe("");
  });

  test("a thread the reader has left meanwhile is not read again", async () => {
    const [t, other] = [await plainThread("here"), await plainThread("other")];
    const page = await openThread(t.id);
    const readsOf = (id: string) => page.reads().filter((c) => c.url.endsWith(id)).length;
    chatState.clear();
    page.holdAnswer = (c) => c.method === "POST" && c.url === "/chat/conversations";
    const before = readsOf(t.id);
    page.pickThread(t.id);
    await until("its answer is held", () => page.heldAnswers.length === 1);
    page.pickThread(other.id);
    page.heldAnswers[0]!();
    await sleep(30);
    expect([readsOf(t.id) - before, readsOf(other.id)]).toEqual([1, 1]);
  });

  test("something else has made it again since: the message is sent all the same, once", async () => {
    const t = await plainThread();
    let first = true;
    const page = await openThread(t.id, { answer: (c) => {
      if (!first || c.method !== "POST" || !c.url.endsWith("/messages")) return undefined;
      first = false;
      return Response.json({ error: "Conversation not found" }, { status: 404 });
    } });
    page.send("Are you there?");
    await until("the turn", () => modelTurns.length === 1);
    await sleep(30);
    expect([page.bubbles(), page.box().value, await stored(t.id, "user")]).toEqual([["Are you there?"], "", 1]);
  });

  test("two messages sent at once both arrive, once each", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    chatState.clear();
    page.send("One?");
    page.send("Two?");
    await until("both turns", () => modelTurns.length === 2);
    await until("both on screen", () => page.bubbles().length === 2);
    expect(page.bubbles().sort()).toEqual(["One?", "Two?"]);
    expect(await stored(t.id, "user")).toBe(2);
  });

  test("a second refusal gives the text back with a notice: a thread that is not the user's is refused in the same words", async () => {
    const t = await plainThread();
    const page = await openThread(t.id, { answer: (c) => (c.method === "POST" && c.url.endsWith("/messages") ? Response.json({ error: "Conversation not found" }, { status: 404 }) : undefined) });
    page.send("Hello");
    await until("the text is back", () => page.box().value === "Hello");
    expect(page.$("#chatTransientError")!.textContent).toBe("The message was not sent: Conversation not found.");
    expect(sends(page)).toBe(2);
  });

  test("when that fails too, each text is back in the box of its own thread, with the reason there", async () => {
    const [t, other] = [await plainThread("here"), await plainThread("other")];
    let down = false;
    let answered = () => {};
    const page = await openThread(t.id, { answer: (c) => {
      if (!down || c.method !== "POST" || c.url !== "/chat/conversations") return undefined;
      return new Promise((r) => { const was = answered; answered = () => { was(); r(new Response("no", { status: 500 })); }; });
    } });
    chatState.clear();
    down = true;
    page.send("Are you there?");
    page.send("Hello?");
    await until("both are made again", () => remakes(page) === 3);
    page.pickThread(other.id);
    page.box().value = "half a thought";
    answered();
    await sleep(30);
    expect(page.box().value).toBe("half a thought");
    page.box().value = "";
    page.pickThread(t.id);
    expect(page.box().value).toBe("Are you there?\nHello?");
    expect(page.$("#chatRefusal")!.textContent).toContain("The message was not sent: the server restarted");
  });

  test("in the thread it was sent from, the reason stands in the thread", async () => {
    const t = await plainThread();
    let down = false;
    const page = await openThread(t.id, { answer: (c) => (down && c.method === "POST" && c.url === "/chat/conversations" ? new Response("no", { status: 500 }) : undefined) });
    chatState.clear();
    down = true;
    page.send("Are you there?");
    await until("the text is back", () => page.box().value === "Are you there?");
    const reason = "The message was not sent: the server restarted, and the conversation could not be opened again.";
    expect(page.$("#chatTransientError")!.textContent).toBe(reason);
    // It stands for as long as the message is unsent.
    down = false;
    const landed = page.landed;
    page.pickThread(t.id);
    await until("a read", () => page.landed > landed);
    await sleep(30);
    expect(page.$("#chatTransientError")?.textContent).toBe(reason);
  });
});

describe("a send refused for another reason is refused once, as before", () => {
  /** What the send answers on a plain and on a wiki thread, and what the page then shows. */
  const refusals: [name: string, kind: "chat" | "wiki", status: number, error: string, box: string, notice: string | undefined][] = [
    ["an unknown bot", "chat", 404, 'Bot "gone" not found', "Hello", 'The message was not sent: Bot "gone" not found.'],
    ["an unknown wiki", "wiki", 404, "Unknown wiki", "Hello", "Unknown wiki"],
    ["a server error", "chat", 500, "down", "Hello", "The message was not sent."],
  ];
  for (const [name, kind, status, error, box, notice] of refusals) {
    test(name, async () => {
      const t = kind === "chat" ? await plainThread() : await wikiThread();
      const page = await openThread(t.id, { answer: (c) => (c.method === "POST" && c.url.endsWith("/messages") ? Response.json({ error }, { status }) : undefined) });
      const before = remakes(page);
      page.send("Hello");
      await until("sent", () => sends(page) === 1);
      await sleep(30);
      expect([sends(page), remakes(page) - before]).toEqual([1, 0]);
      expect(page.box().value).toBe(box);
      expect(page.$("#chatTransientError")?.textContent).toBe(notice);
    });
  }
});

describe("the conversation the server answers with never replaces a newer one the page has", () => {
  const POST = (c: Call) => c.method === "POST" && c.url === "/chat/conversations";
  const notFound = () => Response.json({ error: "Conversation not found" }, { status: 404 });

  for (const socket of ["stays up", "is lost before the answer lands"] as const) {
    test(`two are made at once, the second answer while a turn runs, and it lands after the turn; the connection ${socket}`, async () => {
      const t = await plainThread();
      const page = await openThread(t.id);
      chatState.clear();
      page.holdReads = true;
      page.drop();
      await until("the catch-up's 404 is held", () => page.heldReads.length === 1);
      page.send("One?"); // the first
      await until("the turn", () => modelTurns.length === 1);
      page.holdAnswer = POST;
      page.holdReads = false;
      page.heldReads[0]!(); // the second
      await until("its answer is held", () => page.heldAnswers.length === 1);
      modelTurns[0]!.say("First.");
      modelTurns[0]!.end();
      await until("the turn is over", () => page.bubbles().length === 2 && !page.thinking());
      if (socket !== "stays up") {
        page.serverUp = false;
        page.drop();
      }
      page.heldAnswers[0]!();
      await sleep(50);
      expect(page.thinking()).toBe(false);
      expect(page.kept()).toContain("First.");
      expect(page.bubbles()).toEqual(["One?", "First."]);
    });
  }

  test("a snapshot that lands before the answer to the page's first request stays", async () => {
    const t = await plainThread();
    await openThread(t.id); // another tab: the server knows the conversation
    const turn = await startTurn("chat", t.id, "One?");
    const page = await openPage({ storage: { "muninn-selected-bot": BOT }, serverDown: true });
    page.holdAnswer = POST;
    await until("the answer is held", () => page.heldAnswers.length === 1);
    await turn.end("First.");
    page.serverUp = true;
    await until("the snapshot", () => page.kept().length === 2);
    page.heldAnswers[0]!();
    await until("the thread", () => page.bubbles().length === 2);
    await sleep(30);
    expect(page.thinking()).toBe(false);
    expect(page.kept()).toEqual(["One?", expect.stringContaining("First.")]);
  });

  test("a read refused in the same words for another reason: the snapshot's copy, and what came since, stays", async () => {
    const t = await plainThread();
    let refused = false;
    const page = await openThread(t.id, { answer: (c) => (refused && c.method === "GET" && c.url.includes("/messages?thread=") ? (refused = false, notFound()) : undefined) });
    const turn = await startTurn("chat", t.id, "One?");
    page.drop();
    await until("the snapshot is read", () => page.sockets.at(-1)!.open && page.reads().length === 2 && page.landed === 2);
    page.holdAnswer = POST;
    refused = true;
    page.pickThread(t.id);
    await until("the answer is held", () => page.heldAnswers.length === 1);
    await turn.end("First.");
    page.heldAnswers[0]!();
    await until("the thread", () => page.bubbles().length === 2 && page.all("[data-stale]").length === 0);
    await sleep(30);
    expect(page.thinking()).toBe(false);
    expect(page.kept()).toContainEqual(expect.stringContaining("First."));
  });

  test("the copy from before the restart gives way, also before the page is connected again", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    await startTurn("chat", t.id, "Are you there?");
    page.serverUp = false;
    page.drop();
    chatState.clear();
    const before = remakes(page);
    page.pickThread(t.id);
    await until("it is made again", () => remakes(page) === before + 1 && page.all("[data-stale]").length === 0);
    expect(page.thinking()).toBe(false);
    expect(page.bubbles()).toEqual(["Are you there?"]);
  });

  test("the same when the page is connected, and the news of the new one is late", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    await startTurn("chat", t.id, "Are you there?");
    page.holdFrame = (e) => e.type === "conversation_created";
    chatState.clear();
    const before = remakes(page);
    page.drop();
    await until("it is made again and read", () => remakes(page) === before + 1 && page.landed === page.reads().length && page.heldFrames.length === 1);
    await sleep(30);
    expect(page.thinking()).toBe(false);
  });

  test("of two answers while the page is cut off the first to land stays, until the server's own word", async () => {
    const t = await plainThread();
    let forgets = false;
    const page = await openThread(t.id, { answer: (c) => (forgets && c.method === "GET" && c.url.includes("/messages?thread=") ? (forgets = false, notFound()) : undefined) });
    page.serverUp = false;
    page.drop();
    chatState.clear();
    await chatState.findOrCreateBotConversation({ botName: BOT, userId: USER }); // another tab made it again
    const turn = await startTurn("chat", t.id, "One?");
    page.holdAnswer = POST;
    for (const n of [1, 2]) {
      forgets = true;
      page.pickThread(t.id);
      await until(`answer ${n} is held`, () => page.heldAnswers.length === n);
      if (n === 1) await turn.end("First.");
    }
    page.heldAnswers[1]!();
    await until("the thread", () => page.bubbles().length === 2);
    page.heldAnswers[0]!();
    await sleep(30);
    expect(page.kept()).toEqual(["One?", expect.stringContaining("First.")]);
    expect(page.thinking()).toBe(false);
    await startTurn("chat", t.id, "Two?");
    expect(page.kept()).toHaveLength(2);
    page.holdReads = true; // the snapshot alone
    page.serverUp = true;
    await until("the snapshot", () => page.kept().length === 3);
    expect(page.kept()).toEqual(["One?", expect.stringContaining("First."), "Two?"]);
  });
});
