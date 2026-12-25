/**
 * What belongs to a message in the served /chat page (`src/test/chat-page.ts`):
 * its place, its tools, its buttons, also when its row is stored late or never.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import { chatState } from "./state.ts";
import { processChatMessage } from "./processor.ts";
import type { Config } from "../config.ts";
import { BOT, USER, bot, conversation, cutOff, holdInserts, modelTurns, newestTurn, openThread, order, plainThread, setupChatPage, sleep, startTurn, stored, until, type Page } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

const row = (threadId: string, role: string, content: string, minutesAgo: number, source: string | null = null) =>
  getDb()`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, source, created_at)
    VALUES (${USER}, ${BOT}, ${role}, ${content}, 'web', ${threadId}, ${source}, now() - make_interval(mins => ${minutesAgo})) RETURNING id`;
const read = async (page: Page, threadId: string) => {
  const n = page.reads().length;
  page.pickThread(threadId);
  await until("read", () => page.reads().length === n + 1 && page.landed === n + 1);
  await sleep(20);
};
const caughtUp = async (page: Page, gap: () => Promise<unknown>) => {
  const n = page.landed;
  await cutOff(page, gap);
  await until("caught up", () => page.landed === n + 1);
  await sleep(20);
};
const buttons = (page: Page) => page.all(".research-actions button").map((b) => b.textContent!);
const click = (page: Page, text: string) => (page.all(".research-actions button").find((b) => b.textContent!.includes(text)) as unknown as { onclick: () => void }).onclick();

describe("a question whose row is stored late", () => {
  for (const from of ["another thread", "the same thread"] as const) {
    test(`stays when its turn ends before the read lands that was sent from ${from}`, async () => {
      const [t, other] = [await plainThread("one"), await plainThread("other")];
      const page = await openThread(from === "another thread" ? other.id : t.id);
      const release = await holdInserts();
      const starts = startTurn("chat", t.id, "One?");
      await until("the question is out", () => Object.keys(chatState.getConversations()[0]?.threadStatus ?? {}).length === 1);
      await sleep(10);
      page.holdReads = true;
      page.pickThread(t.id);
      await until("the read is taken", () => page.heldReads.length === 1);
      await release();
      await (await starts).end("First.");
      page.heldReads[0]!();
      await sleep(30);
      expect(order(page)).toEqual(["One?", "First."]);
    });
  }

  test("is there though the page was cut off when it was asked, with no read more than the catch-up's", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const reads = page.reads().length;
    let release!: () => Promise<void>;
    let starts!: ReturnType<typeof startTurn>;
    await caughtUp(page, async () => {
      release = await holdInserts();
      starts = startTurn("chat", t.id, "One?");
      await until("the question is out", () => Object.keys(chatState.getConversations()[0]!.threadStatus ?? {}).length === 1);
    });
    expect(order(page)).toEqual(["One?", "(dots)"]);
    await release();
    await (await starts).end("First.");
    await until("the answer", () => page.bubbles().length === 2);
    expect(order(page)).toEqual(["One?", "First."]);
    expect(page.reads().length).toBe(reads + 1);
  });

  test("and never stored at all, it stays under its thread when that is opened again, also in another tab", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const conv = await conversation();
    await getDb()`ALTER TABLE messages ADD CONSTRAINT refuse_it CHECK (content <> 'Unsaved?')`;
    try {
      await processChatMessage(conv, "Unsaved?", bot, { profile: "default", claudeModel: "m", claudeTimeoutMs: 20_000 } as unknown as Config, t.id, undefined, undefined, true);
    } finally {
      await getDb()`ALTER TABLE messages DROP CONSTRAINT refuse_it`;
    }
    await until("the failure", () => page.bubbles().length === 2);
    const shown = page.bubbles();
    expect(shown[0]).toBe("Unsaved?");
    await read(page, t.id);
    expect(page.bubbles()).toEqual(shown);
    expect((await openThread(t.id)).bubbles()).toEqual(shown);
  });
});

test("a turn that breaks before it stores anything leaves its question and the failure, also when the thread is opened again", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  const setStatus = chatState.setStatus;
  chatState.setStatus = (...args) => { chatState.setStatus = setStatus; throw new Error(`broken: ${args[1]}`); };
  page.send("One?");
  await until("the failure", () => page.bubbles().length === 2);
  const shown = page.bubbles();
  await read(page, t.id);
  expect(page.bubbles()).toEqual(shown);
  expect(await stored(t.id, "user")).toBe(0);
});

describe("a message that was never stored stands after what came before it", () => {
  test("also when the page had not read that yet: the thread was not open", async () => {
    const [t, other] = [await plainThread("one"), await plainThread("other")];
    const page = await openThread(t.id);
    await (await startTurn("chat", t.id, "One?")).end("First.");
    await read(page, other.id);
    await caughtUp(page, async () => (await startTurn("chat", t.id, "Two?")).end("Second."));
    chatState.appendBotMessage(await conversation(), "It went wrong.", t.id, { failure: true });
    await sleep(20);
    await read(page, t.id);
    expect(page.bubbles()).toEqual(["One?", "First.", "Two?", "Second.", "It went wrong."]);
  });

  test("also when it came before the catch-up read got through, with a database clock that is ahead", async () => {
    const t = await plainThread();
    let fails = 0;
    const page = await openThread(t.id, { answer: (c) => (fails > 0 && c.url.includes("/messages?thread=") ? (fails--, new Response("no", { status: 502 })) : undefined) });
    await (await startTurn("chat", t.id, "One?")).end("First.");
    await cutOff(page, async () => { await (await startTurn("chat", t.id, "Two?")).end("Second."); fails = 1; });
    await until("the first read failed", () => fails === 0);
    await age(t.id, -1);
    chatState.appendBotMessage(await conversation(), "It went wrong.", t.id, { failure: true });
    await until("caught up", () => page.bubbles().length === 5);
    expect(page.bubbles()).toEqual(["One?", "First.", "Two?", "Second.", "It went wrong."]);
  });
});

/** Runs `gap` while the database refuses to store a message with this text. */
const refusing = async (text: string, gap: () => Promise<unknown>) => {
  await getDb().unsafe(`ALTER TABLE messages ADD CONSTRAINT refuse_it CHECK (content <> '${text}')`);
  try { await gap(); } finally { await getDb()`ALTER TABLE messages DROP CONSTRAINT refuse_it`; }
};
/** Moves every row of the thread back in time. */
const age = (threadId: string, minutes: number) => getDb()`UPDATE messages SET created_at = created_at - make_interval(mins => ${minutes}) WHERE thread_id = ${threadId}`;

describe("a message with no row stands below what another writer stored in the thread before it", () => {
  /** A web turn, and then a turn of Telegram's, which the chat state never hears of. */
  const withTelegramTurn = async (threadId: string) => {
    await (await startTurn("chat", threadId, "One?")).end("First.");
    await age(threadId, 3);
    await row(threadId, "user", "Telegram?", 2);
    await row(threadId, "assistant", "Telegram.", 1);
  };

  test("a question that could not be stored, after a lost connection and in another tab", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    await withTelegramTurn(t.id);
    await refusing("Unsaved?", async () => {
      await processChatMessage(await conversation(), "Unsaved?", bot, { profile: "default", claudeModel: "m", claudeTimeoutMs: 20_000 } as unknown as Config, t.id, undefined, undefined, true);
    });
    await until("the failure", () => page.bubbles().length === 4);
    const failure = page.bubbles().at(-1)!;
    const shown = ["One?", "First.", "Telegram?", "Telegram.", "Unsaved?", failure];
    await caughtUp(page, async () => {});
    expect(page.bubbles()).toEqual(shown);
    expect((await openThread(t.id)).bubbles()).toEqual(shown);
  });

  test("a question whose row is stored late", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    await withTelegramTurn(t.id);
    const release = await holdInserts();
    const starts = startTurn("chat", t.id, "Two?");
    await until("the question is out", () => page.bubbles().at(-1) === "Two?");
    await caughtUp(page, async () => {});
    expect(order(page)).toEqual(["One?", "First.", "Telegram?", "Telegram.", "Two?", "(dots)"]);
    await release();
    await (await starts).end("Second.");
  });

  test("and above what the server had after it, with a database clock that is behind", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    await withTelegramTurn(t.id);
    chatState.appendBotMessage(await conversation(), "It went wrong.", t.id, { failure: true });
    // The page has dropped the first of these when it reads the thread again.
    for (const [q, a] of [["Two?", "Second."], ["Three?", "Third."]] as const) await (await startTurn("chat", t.id, q)).end(a);
    await getDb()`UPDATE messages SET created_at = created_at - interval '30 seconds' WHERE thread_id = ${t.id} AND content IN ('Two?', 'Second.', 'Three?', 'Third.')`;
    await read(page, t.id);
    const shown = ["One?", "First.", "Telegram?", "Telegram.", "It went wrong.", "Two?", "Second.", "Three?", "Third."];
    expect(page.bubbles()).toEqual(shown);
    // A page that has it all from the snapshot.
    expect((await openThread(t.id)).bubbles()).toEqual(shown);
  });
});

test("a message with no row stands above what another writer stored after it, also when the read was sent before both", async () => {
  const t = await plainThread();
  let sent = () => {};
  let taken: Promise<undefined> | undefined;
  const page = await openThread(t.id, { answer: (c) => (taken && c.url.includes("/messages?thread=") ? (sent(), taken) : undefined) });
  await (await startTurn("chat", t.id, "One?")).end("First.");
  let take!: () => void;
  taken = new Promise((r) => (take = () => r(undefined)));
  const isSent = new Promise<void>((r) => (sent = r));
  page.pickThread(t.id);
  await isSent;
  chatState.appendBotMessage(await conversation(), "It went wrong.", t.id, { failure: true });
  await sleep(20);
  await row(t.id, "assistant", "Alert.", 0, "watcher:x");
  taken = undefined;
  take();
  await until("the read", () => page.bubbles().length === 4);
  const shown = ["One?", "First.", "It went wrong.", "Alert."];
  expect(page.bubbles()).toEqual(shown);
  await read(page, t.id);
  expect(page.bubbles()).toEqual(shown);
  expect((await openThread(t.id)).bubbles()).toEqual(shown);
});

test("the newest message keeps its place when the server drops it from memory, with a database clock that is ahead", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  await (await startTurn("chat", t.id, "One?")).end("First.");
  await until("the answer", () => page.bubbles().length === 2);
  await caughtUp(page, async () => {
    for (let i = 0; i <= 50; i++) chatState.appendBotMessage(chatState.createConversation({ type: "web", botName: BOT, userId: `u${i}`, username: "u" }).id, "Hi.");
    expect(chatState.getConversation(await conversation())!.messages).toEqual([]);
    chatState.appendBotMessage(await conversation(), "It went wrong.", t.id, { failure: true });
    await age(t.id, -1);
  });
  expect(page.bubbles()).toEqual(["One?", "First.", "It went wrong."]);
});

test("a read older than what the page has since does not settle where a message stands", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  await (await startTurn("chat", t.id, "One?")).end("First.");
  page.holdReads = true;
  page.drop();
  await until("the read is taken", () => page.heldReads.length === 1);
  await cutOff(page, async () => {
    await (await startTurn("chat", t.id, "Two?")).end("Second.");
    chatState.appendBotMessage(await conversation(), "It went wrong.", t.id, { failure: true });
  });
  // However many tries it took: only the snapshot of the new connection holds this.
  await until("connected again", () => page.kept().includes("It went wrong."));
  await sleep(20);
  page.holdReads = false;
  page.heldReads[0]!();
  await until("read again", () => page.bubbles().length === 5);
  await sleep(20);
  const shown = ["One?", "First.", "Two?", "Second.", "It went wrong."];
  expect(page.bubbles()).toEqual(shown);
  await read(page, t.id);
  expect(page.bubbles()).toEqual(shown);
});

test("a failure that was never stored stands below its own question, also when that got its row after another answer", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  const conv = await conversation();
  const one = await startTurn("chat", t.id, "One?");
  const q2 = "22222222-2222-4222-8222-222222222222";
  chatState.addMessage(conv, { id: q2, timestamp: Date.now(), sender: "user", text: "Two?", threadId: t.id });
  await one.end("First.");
  await getDb()`INSERT INTO messages (id, user_id, bot_name, role, content, platform, thread_id) VALUES (${q2}, ${USER}, ${BOT}, 'user', 'Two?', 'web', ${t.id})`;
  chatState.appendBotMessage(conv, "Two went wrong.", t.id, { failure: true, turnId: q2 });
  await until("live", () => page.bubbles().length === 4);
  await caughtUp(page, async () => {});
  expect(page.bubbles()).toEqual(["One?", "First.", "Two?", "Two went wrong."]);
});

describe("after a catch-up, what belongs to a message stands with it", () => {
  for (const [what, source, last] of [["a missed spec has its buttons below it", null, "Approve Spec"], ["a missed failure is no spec, so nothing is approved", "failure:other", "Generate Spec"]] as const) {
    test(what, async () => {
      const t = await plainThread("research");
      await row(t.id, "user", "<!-- research:jira -->\n# TEST-1 A task", 2);
      await row(t.id, "assistant", "The analysis", 1);
      (bot as { prompts?: Record<string, string> }).prompts = { specDomain: "Draft the domain spec" };
      const page = await openThread(t.id);
      await until("the buttons", () => buttons(page).some((b) => b.includes("Generate Spec")));
      click(page, "Generate Spec");
      await until("the turn", () => modelTurns.length === 1);
      await caughtUp(page, () => row(t.id, "assistant", "The spec", 0, source));
      await until("the buttons again", () => page.all(".research-actions").length === 1);
      const at = order(page).filter((x) => x !== "(dots)");
      expect(at.at(-2)).toBe("The spec");
      expect(at.at(-1)).toContain(last);
      // And both cards are there once: they stood on screen when the read landed.
      expect([page.all(".msg-prompt-card").length, page.all(".msg-research-card").length]).toEqual([1, 2]);
    });
  }

  test("a question that moves to its place takes its tools with it, and keeps focus and selection", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const conv = await conversation();
    const one = await startTurn("chat", t.id, "One?");
    const q1 = await newestTurn(t.id);
    // Shown before the first answer, stored after it.
    const q2 = "11111111-1111-4111-8111-111111111111";
    chatState.addMessage(conv, { id: q2, timestamp: Date.now(), sender: "user", text: "Two?", threadId: t.id });
    chatState.setStatus(conv, "Reading", t.id, q2);
    chatState.publishToolStatus(conv, "Reading", t.id, "read", "Read", q2);
    chatState.publishToolStatus(conv, "Searching", t.id, "search", "Search", q1);
    await one.end("First.");
    await getDb()`INSERT INTO messages (id, user_id, bot_name, role, content, platform, thread_id) VALUES (${q2}, ${USER}, ${BOT}, 'user', 'Two?', 'web', ${t.id})`;
    await until("live", () => page.bubbles().length === 3);
    expect(order(page)).toEqual(["One?", "(tools)", "Two?", "(tools)", "First.", "(dots)"]);
    const button = page.$(".msg-feedback-btn")!;
    button.focus();
    const doc = button.ownerDocument;
    const text = page.all(".msg-body").find((b) => b.textContent!.includes("First."))!;
    doc.getSelection()!.selectAllChildren(text);
    await caughtUp(page, async () => {});
    expect(order(page)).toEqual(["One?", "(tools)", "First.", "Two?", "(tools)", "(dots)"]);
    expect(doc.activeElement === button).toBe(true);
    expect([doc.getSelection()!.anchorNode === text, doc.getSelection()!.toString().trim()]).toEqual([true, "First."]);
  });

  test("a missed answer has the tools of its turn once, all of them", async () => {
    (bot as { showWaterfall?: boolean }).showWaterfall = false;
    try {
      const t = await plainThread();
      const span = (id: string, name: string) => ({ id, parentId: "r", name, attributes: { toolName: name } });
      const page = await openThread(t.id, { answer: (c) => (c.url.startsWith("/api/traces/") ? Response.json({ spans: [{ id: "r", durationMs: 1000 }, span("a", "search"), span("b", "read")] }) : undefined) });
      const conv = await conversation();
      const [one, two] = [await startTurn("chat", t.id, "One?"), await startTurn("chat", t.id, "Two?")];
      const [q1, q2] = Object.keys(chatState.getConversation(conv)!.threadStatus![t.id]!) as [string, string];
      for (const q of [q1, q2]) chatState.publishToolStatus(conv, "search", t.id, "search", "Search", q);
      await sleep(20);
      await caughtUp(page, () => one.end("First."));
      await until("the trace is read", () => page.calls.some((c) => c.url.startsWith("/api/traces/")));
      await sleep(20);
      const tools = () => page.all(".tool-activity").map((e) => [e.classList.contains("collapsed"), e.querySelectorAll(".msg-tool-status").length]);
      expect(order(page)).toEqual(["One?", "Two?", "(tools)", "(tools)", "First.", "(dots)"]);
      // The second turn's own block still runs.
      expect(tools()).toEqual([[false, 1], [true, 2]]);
      await two.end("Second.");
    } finally {
      delete (bot as { showWaterfall?: boolean }).showWaterfall;
    }
  });

  test("a bubble the read does not hold stays above what is newer", async () => {
    const t = await plainThread();
    await row(t.id, "assistant", "First", 9);
    await row(t.id, "assistant", "Deleted", 8);
    const page = await openThread(t.id);
    await caughtUp(page, async () => {
      await getDb()`DELETE FROM messages WHERE content = 'Deleted'`;
      await row(t.id, "user", "New?", 1);
      await row(t.id, "assistant", "New.", 0);
    });
    expect(order(page)).toEqual(["First", "Deleted", "New?", "New."]);
  });
});

test("a catch-up that missed nothing touches nothing on screen", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  await (await startTurn("chat", t.id, "One?")).end("First.");
  await until("the answer", () => page.bubbles().length === 2);
  const list = page.$("#chatMessages")!;
  let touched = 0;
  for (const name of ["insertBefore", "appendChild"] as const) {
    const real = list[name] as (...args: unknown[]) => unknown;
    (list as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => { touched++; return real.apply(list, args); };
  }
  await caughtUp(page, async () => {});
  expect(touched).toBe(0);
  expect(page.bubbles()).toEqual(["One?", "First."]);
});

test("more missed than one read holds: the page says where messages are missing, once", async () => {
  const t = await plainThread();
  for (let i = 1; i <= 3; i++) await row(t.id, "assistant", `Old ${i}`, 90 - i);
  const page = await openThread(t.id);
  const add = (name: string, n: number, minutesAgo: number) => getDb()`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, created_at)
    SELECT ${USER}, ${BOT}, 'assistant', ${name} || g, 'web', ${t.id}, now() - make_interval(mins => ${minutesAgo}) + g * interval '1 millisecond' FROM generate_series(1, ${n}) g`;
  const gaps = () => order(page).flatMap((x, i, all) => (x.startsWith("Messages may be missing here") ? [[all[i - 1], all[i + 1]]] : []));
  // 199 and one that was on screen: the read reaches back to what the page has.
  await caughtUp(page, () => add("A", 199, 60));
  expect(gaps()).toEqual([]);
  await caughtUp(page, () => add("B", 201, 30));
  expect(gaps()).toEqual([["A199", "B2"]]);
  await caughtUp(page, () => add("C", 1, 10));
  expect(gaps()).toEqual([["A199", "B2"]]);
  expect(page.bubbles().at(-1)).toBe("C1");
}, 15_000);

test("the page keeps only the messages a later read can lack", async () => {
  const [t, other] = [await plainThread("one"), await plainThread("never opened")];
  const page = await openThread(t.id);
  const conv = await conversation();
  for (let i = 0; i < 3; i++) await (await startTurn("chat", i % 2 ? t.id : other.id, `Q${i}`)).end(`A${i}`);
  await until("live", () => page.kept().at(-1) === "A2");
  expect(page.kept()).toEqual(["Q2", "A2"]);
  for (let i = 0; i < 250; i++) chatState.appendBotMessage(conv, `Failed ${i}`, other.id, { failure: true });
  await sleep(20);
  expect(page.kept().length).toBe(201);
  expect(page.kept().at(-1)).toBe("Failed 249");
});
