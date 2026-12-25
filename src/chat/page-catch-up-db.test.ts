/**
 * What the reader of /chat sees after a lost connection, in the served page
 * (`src/test/chat-page.ts`). `page-live-db.test.ts` has a read and a live message
 * that cross, `thread-read-merge.test.ts` the merge itself as a table.
 *
 * Its own process: it mocks the embedding module.
 */
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import { chatState } from "./state.ts";
import { BOT, USER, bot, conversation, cutOff, modelTurns, newestTurn, openPage, openThread, order, plainThread, setupChatPage, sleep, startTurn, stored, until, wikiThread, type Page, type Turn } from "../test/chat-page.ts";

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
    expect(order(page)).toEqual(["One?", "First.", "Two?", "(tools)", "Let me look.", "(tools)", "~Found"]);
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
    expect(order(page)).toEqual(["One?", "Half of one.", "Two?", "~Text of"]);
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

describe("a page that shows a running answer shows all of it", () => {
  const written = (page: Page) => page.all(".msg-streaming").map((b) => b.textContent!.trim());
  const shows = (page: Page, text: string) => until(`the page shows «${text}», not «${written(page).join(" | ")}»`, () => written(page).join(" | ") === text);
  // A page makes the conversation when it opens; here the turn is there first.
  beforeEach(async () => void (await chatState.findOrCreateBotConversation({ botName: BOT, userId: USER })));

  for (const kind of ["chat", "wiki"] as const) {
    /** Each way a page comes to a turn that has already written, with what was written before the page was there. */
    const WAYS: Record<string, (threadId: string, ask: () => Promise<Turn>) => Promise<{ page: Page; turn: Turn }>> = {
      "it opens in the middle": async (threadId, ask) => {
        const turn = await ask();
        await turn.delta("One ");
        await turn.delta("two ");
        return { page: await openThread(threadId), turn };
      },
      "its connection comes back": async (threadId, ask) => {
        const page = await openThread(threadId);
        const turn = await ask();
        await turn.delta("One ");
        const n = page.landed;
        await cutOff(page, () => turn.delta("two "));
        await until("the catch-up", () => page.landed > n);
        return { page, turn };
      },
      "its connection comes back and no read lands": async (threadId, ask) => {
        let fails = false;
        const page = await openThread(threadId, { answer: (c) => (fails && c.url.includes("/messages?thread=") ? new Response("no", { status: 502 }) : undefined) });
        const turn = await ask();
        await turn.delta("One ");
        fails = true;
        const n = page.landed;
        await cutOff(page, () => turn.delta("two "));
        await until("the failed read", () => page.landed > n);
        return { page, turn };
      },
      "the reader opens the thread": async (threadId, ask) => {
        const page = await openThread((await plainThread("elsewhere")).id);
        await until("both are listed", () => page.all(".thread-item").length === 2);
        const turn = await ask();
        await turn.delta("One ");
        await turn.delta("two ");
        expect(written(page)).toEqual([]);
        page.pickThread(threadId);
        await until("it is open", () => page.reads().length === 2 && page.landed === 2 && page.all("[data-stale]").length === 0);
        return { page, turn };
      },
    };
    for (const [way, come] of Object.entries(WAYS)) {
      if (kind === "wiki" && way.endsWith("no read lands")) continue; // no read, so nothing says that its turn runs
      test(`${kind}: ${way}`, async () => {
        const t = await (kind === "chat" ? plainThread() : wikiThread());
        const { page, turn } = await come(t.id, () => startTurn(kind, t.id, "How many?"));
        await shows(page, "One two");
        await turn.delta("three ");
        await shows(page, "One two three");
        await turn.end("four.");
        await until("the answer", () => page.bubbles().at(-1)!.includes("four."));
        await sleep(30);
        expect([page.bubbles().filter((b) => b.includes("four.")).length, written(page)]).toEqual([1, []]);
      });
    }
  }

  test("two turns at once: each text under its own question, and the first to end takes its own", async () => {
    const t = await plainThread();
    const [one, two] = [await startTurn("chat", t.id, "One?"), await startTurn("chat", t.id, "Two?")];
    await one.delta("Text of one");
    await two.delta("Text of two");
    const page = await openThread(t.id);
    await shows(page, "Text of one | Text of two");
    expect(order(page)).toEqual(["One?", "~Text of one", "Two?", "~Text of two"]);
    await one.end(".");
    await until("the first answer", () => page.bubbles().length === 3);
    expect(written(page)).toEqual(["Text of two"]);
    await two.end(".");
  });

  test("a tool call in the gap: its text is an earlier one, and what comes after it stands alone", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const turn = await startTurn("chat", t.id, "How many?");
    await turn.delta("Let me lo");
    const [conv, id] = [await conversation(), await newestTurn(t.id)];
    const n = page.landed;
    await cutOff(page, async () => {
      await turn.delta("ok.");
      chatState.publishStreamClear(conv, t.id, id);
      chatState.publishToolStatus(conv, "Counting", t.id, "count", "Count", id);
    });
    await until("the catch-up", () => page.landed > n && order(page).at(-1) === "(dots)");
    expect(order(page)).toEqual(["How many?", "(dots)"]);
    await turn.delta("Four");
    await shows(page, "Four");
    expect(order(page)).toEqual(["How many?", "~Four"]);
    await turn.end(".");
  });

  test("its copy keeps no text of a turn that has answered, or ended without an answer", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const conv = await conversation();
    for (const [id, end] of [["q1", () => chatState.appendBotMessage(conv, "Four.", t.id, { turnId: "q1" })], ["q2", () => chatState.setStatus(conv, "", t.id, "q2")]] as const) {
      chatState.setStatus(conv, "Writing", t.id, id);
      chatState.publishTextDelta(conv, "One", t.id, id);
      expect(page.keptText()).toEqual(["One"]);
      end();
      expect(page.keptText()).toEqual([]);
    }
  });

  test("what a wiki turn that ended with no answer left behind is not drawn", async () => {
    const t = await wikiThread();
    const turn = await startTurn("wiki", t.id, "How many?");
    await turn.delta("One ");
    await getDb()`UPDATE wiki_discuss_turns SET end_state = 'error', finished_at = now() WHERE thread_id = ${t.id}`;
    expect(written(await openThread(t.id))).toEqual([]);
  });

  test("an answer over HTTP that is older than what the socket has told brings no old text back", async () => {
    const t = await plainThread();
    const turn = await startTurn("chat", t.id, "How many?");
    await turn.delta("One ");
    const page = await openPage({ storage: { "muninn-selected-bot": BOT }, serverDown: true });
    page.holdAnswer = (c) => c.method === "POST" && c.url === "/chat/conversations";
    await until("the page asks for its conversation", () => page.heldAnswers.length === 1);
    page.serverUp = true;
    await until("connected", () => page.sockets.at(-1)!.open);
    chatState.publishStreamClear(await conversation(), t.id, await newestTurn(t.id));
    page.heldAnswers[0]!();
    await until("the thread is read", () => page.landed > 0 && page.bubbles().includes("How many?"));
    await sleep(30);
    expect(written(page)).toEqual([]);
    await turn.delta("Two");
    await shows(page, "Two");
    await turn.end(".");
  });
});
