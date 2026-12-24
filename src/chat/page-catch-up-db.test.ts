/**
 * What the reader of /chat sees after a lost connection, in the served page
 * (`src/test/chat-page.ts`). `page-live-db.test.ts` has a read and a live message
 * that cross, `thread-read-merge.test.ts` the merge itself as a table.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import { chatState } from "./state.ts";
import { BOT, USER, bot, conversation, modelTurns, openPage, openThread, order, plainThread, setupChatPage, sleep, startTurn, stored, until, wikiThread, type Page } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

/** The page is cut off; what `gap` does reaches it by the catch-up read only, which is held. */
async function missed(page: Page, gap: () => Promise<void>): Promise<() => Promise<void>> {
  page.serverUp = false;
  page.drop();
  await gap();
  page.holdReads = true;
  page.serverUp = true;
  const n = page.heldReads.length;
  await until("the catch-up read is held", () => page.heldReads.length > n);
  page.holdReads = false;
  return async () => { page.heldReads.at(-1)!(); await sleep(30); };
}

for (const kind of ["chat", "wiki"] as const) {
  const thread = () => (kind === "chat" ? plainThread() : wikiThread());

  describe(`a ${kind} thread`, () => {
    test("the connection drops during a turn and the turn ends: the answer is there once, and nothing says Thinking", async () => {
      const t = await thread();
      const page = await openThread(t.id);
      const turn = await startTurn(kind, t.id, "When does it open?");
      await turn.delta("At ");
      page.serverUp = false;
      page.drop();
      await turn.end("At six.");
      page.serverUp = true;
      await until("connected again", () => page.sockets.at(-1)!.open);
      await until("the answer", () => page.bubbles().length === 2);
      await sleep(30);
      expect(page.bubbles()).toEqual(["When does it open?", expect.stringContaining("At six.")]);
      expect(page.thinking()).toBe(false);
      expect(!!page.$(".msg-streaming")).toBe(false);
      expect(page.all(".msg-bot .msg-feedback").length).toBe(1);
    });

    test("the connection drops and comes back while the turn runs: the answer comes once", async () => {
      const t = await thread();
      const page = await openThread(t.id);
      const turn = await startTurn(kind, t.id, "When does it open?");
      await turn.delta("At ");
      page.drop();
      await page.reconnected(2);
      await sleep(30);
      expect(page.thinking()).toBe(kind === "chat");
      await turn.delta("half ");
      expect(page.$(".msg-streaming")!.textContent).toBe("At half");
      await turn.end("At six.");
      await until("the answer", () => page.bubbles().length === 2);
      await sleep(30);
      expect(page.bubbles().length).toBe(2);
      expect(!!page.$(".msg-streaming")).toBe(false);
      expect(page.thinking()).toBe(false);
    });

    for (const by of ["opening the thread", "a reconnect"] as const) {
      /** The page with a turn running on the thread, and a read of the thread about to start. */
      const readStarts = async (page: Page, threadId: string) => {
        const n = page.reads().length;
        if (by === "opening the thread") page.pickThread(threadId);
        else {
          page.drop();
          await page.reconnected(page.sockets.length + 1);
        }
        await until("the read is sent", () => page.reads().length > n);
      };

      test(`${by}: a read taken before the answer was stored lands after it: the answer stays, once`, async () => {
        const t = await thread();
        const page = await openThread(t.id);
        const turn = await startTurn(kind, t.id, "When does it open?");
        page.holdReads = true;
        await readStarts(page, t.id);
        await until("the read is held", () => page.heldReads.length === 1);
        page.holdReads = false;
        await turn.end("At six.");
        await until("the live answer", () => page.bubbles().at(-1)!.includes("At six."));
        page.heldReads[0]!();
        await sleep(50);
        expect(page.bubbles()).toEqual(["When does it open?", expect.stringContaining("At six.")]);
        expect(page.thinking()).toBe(false);
      });

      test(`${by}: a read that holds the answer lands before the live event: the answer is there once`, async () => {
        const t = await thread();
        const page = await openThread(t.id);
        const turn = await startTurn(kind, t.id, "When does it open?");
        page.holdFrame = (e) => e.type === "message" || (page.heldFrames.length > 0 && e.type !== "snapshot");
        await turn.end("At six.");
        await until("the live answer is held", () => page.heldFrames.length > 0);
        const n = page.reads().length;
        const convId = await chatState.botConversationId(USER, BOT);
        if (by === "opening the thread") page.pickThread(t.id);
        else {
          const late = chatState.getConversation(convId)!.messages.at(-1)!;
          page.heldFrames = [];
          page.holdFrame = null;
          page.drop();
          await page.reconnected(2);
          await until("the catch-up drew it", () => page.bubbles().length === 2);
          // The new connection was up before the event was published.
          page.heldFrames = [() => chatState.addMessage(convId, late)];
        }
        await until("a read", () => page.reads().length > n);
        await until("the read drew it", () => page.bubbles().length === 2);
        page.holdFrame = null;
        for (const f of page.heldFrames) f();
        await sleep(30);
        expect(page.bubbles()).toEqual(["When does it open?", expect.stringContaining("At six.")]);
        expect(page.thinking()).toBe(false);
      });
    }
  });
}

test("two equal messages that were sent twice both stay, live and after a reconnect", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  for (let i = 0; i < 2; i++) await (await startTurn("chat", t.id, "Again?")).end("Yes.");
  await until("both live", () => page.bubbles().length === 4);
  page.drop();
  await page.reconnected(2);
  await until("the catch-up read", () => page.reads().length === 2);
  await sleep(30);
  expect(page.bubbles()).toEqual(["Again?", "Yes.", "Again?", "Yes."]);
});

test("an answer whose controls were lost with the connection gets them from the read", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  page.holdFrame = (e) => e.type === "response_meta";
  await (await startTurn("chat", t.id, "One?")).end("First.");
  await until("the meta is on its way", () => page.heldFrames.length === 1 && page.bubbles().length === 2);
  expect(page.all(".msg-bot .msg-feedback").length).toBe(0);
  page.drop();
  await until("the controls", () => page.all(".msg-bot .msg-feedback").length === 1);
});

test("a wiki turn that ends without an answer in the gap leaves no half answer", async () => {
  const t = await wikiThread();
  const page = await openThread(t.id);
  const turn = await startTurn("wiki", t.id, "When does it open?");
  await turn.delta("At ");
  expect(!!page.$(".msg-streaming")).toBe(true);
  page.drop();
  await getDb()`UPDATE wiki_discuss_turns SET end_state = 'error', finished_at = now() WHERE thread_id = ${t.id}`;
  await page.reconnected(2);
  await until("the half answer is gone", () => page.$(".msg-streaming") === null);
  expect(page.bubbles()).toEqual(["When does it open?"]);
});

describe("a catch-up leaves alone", () => {
  test("a draft in the box, the thread the reader is in, and a thread they have left", async () => {
    const [left, here] = [await plainThread("left"), await plainThread("here")];
    const page = await openThread(left.id);
    const turn = await startTurn("chat", left.id, "For the left one");
    page.serverUp = false;
    page.drop();
    await turn.end("LEFT-ANSWER");
    page.holdReads = true;
    page.serverUp = true;
    await until("the catch-up read is held", () => page.heldReads.length === 1);
    page.holdReads = false;
    page.pickThread(here.id);
    page.box().value = "half a thought";
    await sleep(20);
    page.heldReads[0]!();
    await sleep(30);
    expect(page.$(".thread-item.active")!.dataset.id).toBe(here.id);
    expect(page.$("#chatMessages")!.textContent).not.toContain("LEFT-ANSWER");
    page.drop();
    await until("again", () => page.sockets.at(-1)!.open);
    await sleep(30);
    expect(page.box().value).toBe("half a thought");
    expect(page.$(".thread-item.active")!.dataset.id).toBe(here.id);
  });

  test("a pending spec review; and a spec that landed in the gap opens the review", async () => {
    const t = await plainThread("research");
    await getDb()`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, created_at) VALUES
      (${USER}, ${BOT}, 'user', ${"<!-- research:jira -->\n# TEST-1 A task"}, 'web', ${t.id}, now() - interval '2 minutes'),
      (${USER}, ${BOT}, 'assistant', 'The analysis', 'web', ${t.id}, now() - interval '1 minute')`;
    (bot as { prompts?: Record<string, string> }).prompts = { specDomain: "Draft the domain spec" };
    const page = await openThread(t.id);
    await until("the buttons", () => page.all(".research-actions button").some((b) => b.textContent!.includes("Generate Spec")));
    (page.all(".research-actions button").find((b) => b.textContent!.includes("Generate Spec")) as unknown as { onclick: () => void }).onclick();
    await until("the turn", () => modelTurns.length === 1);
    page.serverUp = false;
    page.drop();
    modelTurns[0]!.say("The spec");
    modelTurns[0]!.end();
    await until("stored", async () => (await stored(t.id, "assistant")) === 2);
    page.serverUp = true;
    const review = () => page.all(".research-actions button").some((b) => b.textContent!.includes("Approve Spec"));
    await until("the review", review);
    const sockets = page.sockets.length;
    page.drop();
    await page.reconnected(sockets + 1);
    await sleep(50);
    expect(review()).toBe(true);
  });
});

test("a connection that keeps dropping while the read is slow has one read out, then sends the one it owes", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  const before = page.reads().length;
  page.holdReads = true;
  for (let i = 0; i < 4; i++) {
    page.drop();
    await page.reconnected(page.sockets.length + 1);
    await sleep(10);
  }
  expect(page.reads().length).toBe(before + 1);
  page.holdReads = false;
  page.heldReads[0]!();
  await until("the owed read", () => page.reads().length === before + 2);
  await sleep(40);
  expect(page.reads().length).toBe(before + 2);
});

test("a catch-up read that fails is tried again; when it keeps failing the page says what is missing", async () => {
  const t = await plainThread();
  let failures = 0;
  const page = await openThread(t.id, { answer: (c) => (failures > 0 && c.url.includes("/messages?thread=") ? (failures--, new Response("no", { status: 502 })) : undefined) });
  await (await startTurn("chat", t.id, "One")).end("First.");
  await until("live", () => page.bubbles().length === 2);
  const gap = async (question: string, answer: string, fails: number) => {
    const turn = await startTurn("chat", t.id, question);
    page.serverUp = false;
    page.drop();
    await turn.end(answer);
    failures = fails;
    page.serverUp = true;
  };
  await gap("Two", "Second.", 2);
  await until("the second answer", () => page.bubbles().length === 4);
  expect(!!page.$("#chatTransientError")).toBe(false);
  await gap("Three", "Third.", 4);
  await until("the notice", () => page.$("#chatTransientError") !== null);
  expect(page.thinking()).toBe(false);
  page.drop();
  await until("the third answer", () => page.bubbles().length === 6);
  expect(!!page.$("#chatTransientError")).toBe(false);
  // Only the page's own notice goes with a good read.
  await gap("Four", "Fourth.", 4);
  await until("the notice", () => page.$("#chatTransientError") !== null);
  chatState.publishTransientError(await conversation(), "Something else.", t.id);
  await until("the new one", () => page.$("#chatTransientError")!.textContent === "Something else.");
  page.drop();
  await until("the fourth answer", () => page.bubbles().length === 8);
  expect(page.$("#chatTransientError")!.textContent).toBe("Something else.");
});

test("each connection that comes back has its own four tries", async () => {
  const t = await plainThread();
  let failing = false;
  const page = await openThread(t.id, { answer: (c) => (failing && c.url.includes("/messages?thread=") ? new Response("no", { status: 502 }) : undefined) });
  failing = true;
  for (let outage = 1; outage <= 2; outage++) {
    const n = page.reads().length;
    page.drop();
    await until("the fourth try", () => page.reads().length === n + 4);
    await sleep(120);
    expect(page.reads().length).toBe(n + 4);
  }
});

describe("a missing message goes where the read has it", () => {
  test("a question missed in the gap stands above what its running turn already shows", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    await (await startTurn("chat", t.id, "One?")).end("First.");
    let turn!: Awaited<ReturnType<typeof startTurn>>;
    const land = await missed(page, async () => { turn = await startTurn("chat", t.id, "Two?"); });
    const conv = await conversation();
    const id = Object.keys(chatState.getConversation(conv)!.threadStatus![t.id]!)[0]!;
    chatState.publishToolStatus(conv, "Searching", t.id, "search", "Search", id);
    chatState.publishTextDelta(conv, "Let me look. ", t.id, id);
    chatState.publishStreamClear(conv, t.id, id);
    chatState.publishToolStatus(conv, "Reading", t.id, "read", "Read", id);
    chatState.publishTextDelta(conv, "Found", t.id, id);
    chatState.setStatus(conv, "Writing", t.id, id);
    await sleep(20);
    await land();
    expect(order(page)).toEqual(["One?", "First.", "Two?", "(tools)", "Let me look.", "(tools)", "~Found", "(dots)"]);
    await turn.end("Second.");
    await until("the answer", () => page.bubbles().length === 4);
    expect(order(page)).toEqual(["One?", "First.", "Two?", "(tools)", "(tools)", expect.stringContaining("Second.")]);
  });

  test("a missed answer ends its own turn's view; the text of the turn after it stays", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const first = await startTurn("chat", t.id, "One?");
    await first.delta("Half of ");
    let second!: Awaited<ReturnType<typeof startTurn>>;
    const land = await missed(page, async () => {
      await first.end("one.");
      second = await startTurn("chat", t.id, "Two?");
    });
    await second.delta("Text of ");
    await land();
    expect(order(page)).toEqual(["One?", "Half of one.", "Two?", "~Text of", "(dots)"]);
    await second.end("two.");
    await until("the answer", () => page.bubbles().length === 4);
    expect(order(page)).toEqual(["One?", "Half of one.", "Two?", "Text of two."]);
  });
});

test("messages that came live in another order than the server stored them take the server's after a catch-up", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  const rows = await getDb()`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, created_at) VALUES
    (${USER}, ${BOT}, 'assistant', 'Stored first', 'web', ${t.id}, now() - interval '2 minutes'),
    (${USER}, ${BOT}, 'assistant', 'Stored last', 'web', ${t.id}, now() - interval '1 minute') RETURNING id, content`;
  const conv = await conversation();
  for (const r of [rows[1]!, rows[0]!]) chatState.appendBotMessage(conv, r.content, t.id, { messageId: r.id });
  await until("live", () => page.bubbles().length === 2);
  expect(page.bubbles()).toEqual(["Stored last", "Stored first"]);
  page.drop();
  await until("the server's order", () => page.bubbles()[0] === "Stored first");
  expect(page.bubbles()).toEqual(["Stored first", "Stored last"]);
});

test("a turn that ends before the page's first socket opens leaves no Thinking", async () => {
  const t = await plainThread();
  await openThread(t.id); // another tab: the server knows the conversation
  const turn = await startTurn("chat", t.id, "One?");
  const page = await openPage({ storage: { "muninn-selected-bot": BOT }, serverDown: true });
  await until("the thread is read", () => page.bubbles().length === 1 && page.thinking());
  await turn.end("First.");
  page.serverUp = true;
  await until("the answer", () => page.bubbles().length === 2);
  expect(page.thinking()).toBe(false);
});

test("the inspector and the thread's count follow a catch-up, and an event that comes after it counts once", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  const count = () => page.$(`.thread-item[data-id="${t.id}"]`)!.textContent!.match(/(\d+) msg/)?.[1];
  const turn = await startTurn("chat", t.id, "One?");
  const conv = await conversation();
  chatState.publishToolStatus(conv, "Reading", t.id, "read_harbour", "read_harbour", "x");
  await until("the live tool", () => page.$("#inspectorContent")!.textContent!.includes("read_harbour"));
  expect(count()).toBe("1");
  const land = await missed(page, () => turn.end("First."));
  await land();
  expect(page.$("#inspectorStatus")!.textContent).toBe("idle");
  expect(page.$("#inspectorContent")!.textContent).not.toContain("read_harbour");
  expect(count()).toBe("2");
  chatState.addMessage(conv, chatState.getConversation(conv)!.messages.at(-1)!);
  await sleep(20);
  expect(page.bubbles().length).toBe(2);
  expect(count()).toBe("2");
});

test("the inspector's live tools are the running turn's, also when it began in the gap", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  const inspector = () => page.$("#inspectorContent")!.textContent!;
  const one = await startTurn("chat", t.id, "One?");
  const conv = await conversation();
  chatState.publishToolStatus(conv, "Reading", t.id, "read_harbour", "read_harbour", "x");
  await until("the first tool", () => inspector().includes("read_harbour"));
  const land = await missed(page, async () => { await one.end("First."); await startTurn("chat", t.id, "Two?"); });
  await land();
  chatState.publishToolStatus(conv, "Reading", t.id, "read_tide", "read_tide", "y");
  await until("the second tool", () => inspector().includes("read_tide"));
  expect(inspector()).not.toContain("read_harbour");
});

test("the inspector's last response is the one missed, not the one before it", async () => {
  const t = await plainThread();
  let last = 0;
  const page = await openThread(t.id, { answer: (c) => (c.url.startsWith("/chat/context-usage/") ? Response.json(last ? { inputTokens: 10, outputTokens: last } : {}) : undefined) });
  const output = () => page.$("#insLastResponse")!.textContent!.match(/Output(\d+)/)?.[1];
  const turn = await startTurn("chat", t.id, "One?");
  chatState.publishResponseMeta(await conversation(), { threadId: t.id, inputTokens: 10, outputTokens: 111, durationMs: 5, costUsd: 0, model: "m", numTurns: 1 });
  await until("the live one", () => output() === "111");
  last = 222;
  const land = await missed(page, () => turn.end("First."));
  await land();
  await until("the missed one", () => output() === "222");
});

for (const by of ["the thread is opened", "the page catches up"] as const) {
  test(`a new error notice survives the read that is out while ${by}, also in place of an older one`, async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const conv = await conversation();
    const notice = () => page.$("#chatTransientError")?.textContent;
    chatState.publishTransientError(conv, "The older one.", t.id);
    await until("the older one", () => notice() === "The older one.");
    page.holdReads = true;
    if (by === "the thread is opened") page.pickThread(t.id);
    else page.drop();
    await until("the read is out", () => page.heldReads.length === 1 && page.sockets.at(-1)!.open);
    chatState.publishTransientError(conv, "The new one.", t.id);
    await until("the new one", () => notice() === "The new one.");
    page.heldReads[0]!();
    await sleep(30);
    expect(notice()).toBe("The new one.");
  });
}

test("a read the lost connection took with it is given up after a minute, and the next one is sent", async () => {
  const t = await plainThread();
  let hangs = 0;
  const page = await openThread(t.id, { answer: (c) => (hangs > 0 && c.url.includes("/messages?thread=") ? (hangs--, "hang") : undefined) });
  hangs = 1;
  const turn = await startTurn("chat", t.id, "One?");
  page.serverUp = false;
  page.drop();
  await turn.end("First.");
  page.serverUp = true;
  await until("the answer", () => page.bubbles().length === 2);
  expect(page.limits).toEqual([60_000]);
});

/** How the reader leaves a thread, and what holds up the next one. `go` ends with no thread open. */
const LEAVE: [way: string, holds: (url: string, method: string) => boolean, go: (page: Page, threadId: string) => void][] = [
  ["it is deleted", (_, method) => method === "DELETE", (page) => page.heldAnswers.shift()!()],
  ["the bot is switched, with a slow thread list", (url) => url.startsWith(`/chat/threads/${USER}/`), (page) => page.$(".bot-pill")!.click()],
  ["the bot is switched, with a slow user list", (url) => url.startsWith("/api/users"), (page) => page.$(".bot-pill")!.click()],
];
for (const [way, holds, go] of LEAVE) {
  for (const waits of ["owed", "to be tried again"] as const) {
    test(`a catch-up that is ${waits} goes with its thread when ${way}; the next thread gets its own read`, async () => {
      const [t, other] = [await plainThread("here"), await plainThread("other")];
      for (const [id, text] of [[t.id, "Of here"], [other.id, "Of other"]] as const) {
        await getDb()`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id) VALUES (${USER}, ${BOT}, 'user', ${text}, 'web', ${id})`;
      }
      let fails = false;
      const page = await openThread(t.id, { answer: (c) => (fails && c.url.includes("/messages") && c.method === "GET" ? new Response("no", { status: 502 }) : undefined) });
      page.holdAnswer = (c) => holds(c.url, c.method);
      const deleted = way === "it is deleted";
      if (deleted) {
        page.all(".thread-item-delete").find((b) => b.dataset.deleteId === t.id)!.click();
        await until("the server has deleted it", () => page.heldAnswers.length === 1);
      }
      page.holdReads = true;
      fails = waits !== "owed";
      page.drop();
      await until("the catch-up read is held", () => page.heldReads.length === 1);
      if (waits === "owed") {
        page.drop();
        await until("connected again", () => page.sockets.at(-1)!.open);
        await sleep(20);
        go(page, t.id);
        await sleep(20);
      }
      page.holdReads = false;
      page.heldReads[0]!();
      if (waits !== "owed") {
        await sleep(0); // the read has failed, and its next try is two hundredths of a second away
        go(page, t.id);
      }
      const sent = page.calls.length;
      await sleep(200);
      const reads = () => page.calls.slice(sent).filter((c) => c.method === "GET" && /\/chat\/conversations\/.*\/messages/.test(c.url)).map((c) => c.url);
      expect(reads()).toEqual([]);
      expect(page.$("#chatMessages")!.textContent).toBe("Select a thread from the sidebar");
      fails = false;
      page.holdAnswer = null;
      if (deleted) page.pickThread(other.id);
      else for (const answer of page.heldAnswers.splice(0)) answer();
      await until("the next thread", () => page.bubbles().length === 1);
      await sleep(30);
      expect(reads().length).toBe(1);
      expect(page.bubbles()).toEqual(["Of other"]);
    });
  }
}

test("a thread made while the bot is switched opens before the page has a conversation: nothing is read for it", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  page.holdReads = true;
  page.drop();
  await until("the catch-up read is held", () => page.heldReads.length === 1);
  page.drop();
  await until("connected again", () => page.sockets.at(-1)!.open);
  await sleep(20);
  page.$("#newThreadBtn")!.click();
  (page.$("#threadModalName") as HTMLInputElement).value = "new";
  page.holdAnswer = (c) => c.url.startsWith("/api/users");
  page.$(".bot-pill")!.click();
  page.$("#threadModalSave")!.click();
  await until("the new thread is open", () => page.$(".thread-item.active")?.textContent!.includes("new") === true);
  const sent = page.calls.length;
  page.heldReads[0]!();
  await sleep(50);
  expect(page.calls.slice(sent).map((c) => c.url).filter((u) => u.includes("/messages"))).toEqual([]);
});
