/**
 * The served /chat page (`src/test/chat-page.ts`) when a thread is opened while
 * messages arrive, and what belongs to one turn or one thread.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { getDb } from "../db/client.ts";
import { chatState } from "./state.ts";
import { processChatMessage } from "./processor.ts";
import { listThreads } from "../db/threads.ts";
import type { Config } from "../config.ts";
import { setPendingMessage } from "./pending-messages.ts";
import { BOT, USER, bot, conversation, modelTurns, openPage, openThread, order, plainThread, setupChatPage, sleep, startTurn, until, type Page } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

test("an answer the read holds goes under its question, which came live while the thread opened", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  page.holdReads = true;
  page.holdFrame = (e) => page.heldFrames.length > 0 || (e.type === "message" && e.message!.sender === "bot");
  page.pickThread(t.id);
  const turn = await startTurn("chat", t.id, "One?");
  await until("the live question", () => page.bubbles().includes("One?"));
  await turn.end("First.");
  // The read on its way holds nothing; the page asks again and that one has both.
  const read = page.pickThread;
  read(t.id);
  chatState.addMessage(await conversation(), { id: crypto.randomUUID(), timestamp: Date.now(), sender: "bot", text: "Last.", threadId: t.id });
  await until("both reads are held", () => page.heldReads.length === 2);
  page.heldReads[1]!();
  await until("the answer", () => page.bubbles().includes("First."));
  page.holdFrame = null;
  for (const f of page.heldFrames) f();
  expect(page.bubbles()).toEqual(["One?", "First.", "Last."]);
});

test("a thread with more messages than one read holds opens without a word of missing ones", async () => {
  const t = await plainThread();
  await getDb()`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, created_at)
    SELECT ${USER}, ${BOT}, 'assistant', 'Row ' || i, 'web', ${t.id}, clock_timestamp() + i * interval '1 microsecond' FROM generate_series(1, 201) i`;
  const page = await openThread(t.id);
  expect([page.bubbles().length, page.bubbles()[0]]).toEqual([200, "Row 2"]);
  expect(page.$("#chatMessages")!.textContent).not.toContain("may be missing");
});

test("an answer and the next question that both come while the thread is read stand below what it holds", async () => {
  const [t, other] = [await plainThread("one"), await plainThread("other")];
  const page = await openThread(other.id);
  const one = await startTurn("chat", t.id, "One?");
  page.holdReads = true;
  page.pickThread(t.id);
  await until("the read is taken", () => page.heldReads.length === 1);
  await one.end("First.");
  const two = await startTurn("chat", t.id, "Two?");
  page.heldReads[0]!();
  await until("drawn", () => page.bubbles().includes("One?"));
  expect(page.bubbles()).toEqual(["One?", "First.", "Two?"]);
  await two.end("Second.");
});

test("a deep link whose waiting message is sent while the thread is still being read: the card stays, once", async () => {
  const t = await plainThread("research");
  setPendingMessage(t.id, "<!-- research:jira -->\n# TEST-1 A task");
  const page = await openPage({ url: `http://localhost/chat?bot=${BOT}&thread=${t.id}` });
  page.holdReads = true;
  await until("the card", () => page.all(".msg-research-card").length === 1 && modelTurns.length === 1);
  await until("the read is held", () => page.heldReads.length === 1);
  page.heldReads[0]!();
  await sleep(50);
  expect(page.all(".msg-research-card").length).toBe(1);
  expect(page.$("#chatMessages")!.textContent).toContain("TEST-1");
  expect(page.thinking()).toBe(true);
});

describe("one thread's status", () => {
  test("is not another's: an idle thread shows no Thinking, also after a reconnect, and the busy one shows it when opened", async () => {
    const [busy, idle] = [await plainThread("busy"), await plainThread("idle")];
    const page = await openThread(idle.id);
    const turn = await startTurn("chat", busy.id, "A long one");
    await sleep(20);
    expect(page.thinking()).toBe(false);
    page.drop();
    await page.reconnected(2);
    await sleep(30);
    expect(page.thinking()).toBe(false);
    page.pickThread(busy.id);
    await until("the busy thread's status", () => page.thinking());
    page.pickThread(idle.id);
    await until("the idle thread's", () => !page.thinking());
    await turn.end("Done.");
  });

  test("an answer missed in the gap takes its half text with it when the next turn has begun", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const first = await startTurn("chat", t.id, "One?");
    await first.delta("Half of ");
    page.serverUp = false;
    page.drop();
    await first.end("one.");
    const second = await startTurn("chat", t.id, "Two?");
    page.serverUp = true;
    await until("the catch-up", () => page.bubbles().length === 3 || page.$(".msg-streaming") === null);
    await second.delta("Text of two");
    expect(page.$(".msg-streaming")!.textContent).toBe("Text of two");
    expect(page.thinking()).toBe(true);
    await second.end(".");
    await until("both answers", () => page.bubbles().length === 4);
    expect(page.bubbles()).toEqual(["One?", expect.stringContaining("one."), "Two?", expect.stringContaining("Text of two")]);
  });

  test("a turn that ends elsewhere leaves the open thread's streaming text whole", async () => {
    const [other, here] = [await plainThread("other"), await plainThread("here")];
    const page = await openThread(here.id);
    const there = await startTurn("chat", other.id, "One");
    const mine = await startTurn("chat", here.id, "Two");
    await mine.delta("First half, ");
    await there.end("Done.");
    await mine.delta("second half");
    expect(page.$(".msg-streaming")!.textContent).toBe("First half, second half");
    await mine.end(".");
  });
});

describe("a live message the read does not hold", () => {
  test("one that was never stored stays in its place when the thread is opened again; a deleted one does not come back", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const conv = await conversation();
    await (await startTurn("chat", t.id, "One?")).end("First.");
    chatState.appendBotMessage(conv, "It went wrong.", t.id, { failure: true });
    await (await startTurn("chat", t.id, "Two?")).end("Second.");
    await until("all live", () => page.bubbles().length === 5);
    const again = async () => {
      const n = page.reads().length;
      page.pickThread(t.id);
      await until("read again", () => page.reads().length === n + 1 && page.all("[data-stale]").length === 0);
      return page.bubbles();
    };
    expect(await again()).toEqual(["One?", "First.", "It went wrong.", "Two?", "Second."]);
    await getDb()`DELETE FROM messages WHERE thread_id = ${t.id} AND content = 'Second.'`;
    expect(await again()).toEqual(["One?", "First.", "It went wrong.", "Two?"]);
  });

  test("one that is never stored stands by the server's order, and by its clock only against a row the server never told of", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const conv = await conversation();
    await (await startTurn("chat", t.id, "One?")).end("First.");
    const unstored = (text: string) => chatState.addMessage(conv, { id: text, timestamp: 1, sender: "bot", text, threadId: t.id, unstored: true });
    // A row whose live event the page never got: the next read brings it.
    await getDb()`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id) VALUES (${USER}, ${BOT}, 'assistant', 'Quiet.', 'web', ${t.id})`;
    page.holdReads = true;
    page.pickThread(t.id);
    await until("the read is out", () => page.heldReads.length === 1);
    unstored("During.");
    page.heldReads[0]!();
    page.holdReads = false;
    await until("drawn", () => page.all("[data-stale]").length === 0);
    await (await startTurn("chat", t.id, "Two?")).end("Second.");
    // The server never told of «Quiet.», so against that row the clock does decide, in both tabs.
    const later = await openThread(t.id);
    unstored("After.");
    await until("live", () => page.bubbles().includes("After.") && later.bubbles().includes("After."));
    for (const p of [page, later]) {
      const n = p.reads().length;
      p.pickThread(t.id);
      await until("read again", () => p.reads().length === n + 1 && p.all("[data-stale]").length === 0);
      expect(p.bubbles()).toEqual(["One?", "First.", "During.", "Quiet.", "Two?", "Second.", "After."]);
    }
  });

  test("a message deleted while it was live only is not brought back", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    await (await startTurn("chat", t.id, "One?")).end("First.");
    await until("live", () => page.bubbles().length === 2);
    await getDb()`DELETE FROM messages WHERE thread_id = ${t.id} AND content = 'First.'`;
    page.pickThread(t.id);
    await until("read again", () => page.reads().length === 2 && page.all("[data-stale]").length === 0);
    expect(page.bubbles()).toEqual(["One?"]);
  });

  test("the question of a turn that has just begun stays though its row is not stored yet", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const conv = await conversation();
    chatState.addMessage(conv, { id: "q1", timestamp: Date.now(), sender: "user", text: "One?", threadId: t.id });
    chatState.setStatus(conv, "Thinking...", t.id, "q1");
    page.pickThread(t.id);
    await until("read again", () => page.reads().length === 2 && page.all("[data-stale]").length === 0);
    expect(order(page)).toEqual(["One?", "(dots)"]);
  });

  test("a turn has its status as soon as its question is out", async () => {
    const t = await plainThread();
    await openThread(t.id);
    const conv = await conversation();
    const turn = processChatMessage(conv, "One?", bot, { profile: "default", claudeModel: "m", claudeTimeoutMs: 20_000 } as unknown as Config, t.id, undefined, undefined, true);
    const asked = chatState.getConversation(conv)!;
    expect(asked.threadStatus![t.id]).toEqual({ [asked.messages[0]!.id]: "Thinking..." });
    await until("the model is asked", () => modelTurns.length === 1);
    modelTurns[0]!.say("Yes.");
    modelTurns[0]!.end();
    await turn;
  });

  test("the parts of one stored failure text on a Slack or Telegram conversation all show", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const conv = chatState.createConversation({ type: "telegram_dm", botName: BOT, userId: USER, username: "Kari" });
    for (const part of ["Part one.", "Part two."]) chatState.appendBotMessage(conv.id, part, t.id, { failure: true, messageId: "row-1" });
    await sleep(20);
    expect(page.bubbles()).toEqual(["Part one.", "Part two."]);
  });
});

test("two turns in one thread: the first to end takes its own text, tools and status only", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  const [one, two] = [await startTurn("chat", t.id, "One?"), await startTurn("chat", t.id, "Two?")];
  await one.delta("Half of ");
  await two.delta("Text of ");
  // An answer takes its text with it, also when the turn's last status is still on its way.
  page.holdFrame = (e) => e.type === "status";
  await one.end("one.");
  await until("the first answer", () => page.bubbles().length === 3);
  expect(page.all(".msg-streaming").map((b) => b.textContent)).toEqual(["Text of"]);
  page.holdFrame = null;
  for (const f of page.heldFrames) f();
  await sleep(20);
  expect(page.$(".msg-streaming")!.textContent).toBe("Text of");
  expect(page.thinking()).toBe(true);
  expect(page.$("#inspectorStatus")!.textContent).not.toBe("idle");
  await two.end("two.");
  await until("the second", () => page.bubbles().length === 4);
  await until("idle", () => !page.thinking());
  expect(page.$("#inspectorStatus")!.textContent).toBe("idle");
  expect(order(page)).toEqual(["One?", "Two?", "Half of one.", "Text of two."]);
});

test("a thread read that fails leaves the live messages on screen, and the next one replaces its note", async () => {
  const t = await plainThread();
  let failing = false;
  const page = await openThread(t.id, { answer: (c) => (failing && c.url.includes("/messages?thread=") ? new Response("no", { status: 502 }) : undefined) });
  failing = true;
  page.holdReads = true;
  page.pickThread(t.id);
  const turn = await startTurn("chat", t.id, "One?");
  await until("live", () => page.bubbles().length === 1 && page.heldReads.length === 1);
  page.heldReads[0]!();
  await until("the note", () => page.$("#chatMessages")!.textContent!.includes("Failed to load messages"));
  expect(page.bubbles()).toEqual(["One?"]);
  page.holdReads = failing = false;
  await turn.end("First.");
  page.drop();
  await until("read again", () => !page.$("#chatMessages")!.textContent!.includes("Failed to load messages"));
  expect(page.bubbles()).toEqual(["One?", "First."]);
});

for (const next of ["another thread", "the same thread"] as const) {
  test(`the tools of an answer that is leaving the screen come too late while ${next} opens: they are not drawn there`, async () => {
    (bot as { showWaterfall?: boolean }).showWaterfall = false;
    try {
      const [a, b] = [await plainThread("a"), await plainThread("b")];
      await getDb()`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, trace_id, created_at) VALUES
        (${USER}, ${BOT}, 'user', 'A?', 'web', ${a.id}, NULL, now() - interval '2 minutes'),
        (${USER}, ${BOT}, 'assistant', 'Of A.', 'web', ${a.id}, ${crypto.randomUUID()}, now() - interval '1 minute'),
        (${USER}, ${BOT}, 'user', 'B?', 'web', ${b.id}, NULL, now())`;
      const page = await openThread(a.id, { answer: (c) => (c.url.startsWith("/api/traces/") ? Response.json({ spans: [{ id: "r", durationMs: 1000 }, { id: "s", parentId: "r", name: "search", attributes: { toolName: "search" } }] }) : undefined) });
      page.holdAnswer = (c) => c.url.startsWith("/api/traces/");
      page.pickThread(a.id);
      await until("the trace is held", () => page.heldAnswers.length === 1);
      page.holdReads = true;
      page.pickThread(next === "another thread" ? b.id : a.id);
      await until("the read is held", () => page.heldReads.length === 1);
      page.holdAnswer = null;
      page.heldAnswers[0]!();
      await sleep(20);
      page.heldReads[0]!();
      const shown = next === "another thread" ? ["B?"] : ["A?", "(tools)", "Of A."];
      await until("the thread is open", () => page.all("[data-stale]").length === 0 && order(page).length >= shown.length);
      await sleep(20);
      expect(order(page)).toEqual(shown);
    } finally {
      delete (bot as { showWaterfall?: boolean }).showWaterfall;
    }
  });
}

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
      await sleep(waits === "owed" ? 30 : 150); // three more tries take 120 ms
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

test("a thread made while the bot is switched, before the page has a conversation: nothing is read for it, and it is in the list once the bot is open", async () => {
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
  await until("the thread is made", async () => (await listThreads(USER, BOT)).some((x) => x.name === "new"));
  await sleep(50);
  const sent = page.calls.length;
  page.heldReads[0]!();
  await sleep(50);
  expect(page.calls.slice(sent).map((c) => c.url).filter((u) => u.includes("/messages"))).toEqual([]);
  expect(page.all(".thread-item").length).toBe(0);
  page.holdReads = false;
  page.holdAnswer = null;
  page.heldAnswers.splice(0).forEach((go) => go());
  await until("the bot is open, with the new thread listed", () => page.all(".thread-item-name").some((e) => e.textContent === "new") && !page.box().disabled);
});
