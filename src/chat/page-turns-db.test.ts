/**
 * What belongs to a turn in the served /chat page (`src/test/chat-page.ts`), of
 * two in one thread and on a wiki thread, and what a thread shows as it opens.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { Hono } from "hono";
import { getDb } from "../db/client.ts";
import { chatState } from "./state.ts";
import { chatWikiMirror } from "./wiki-mirror.ts";
import { createChatRoutes } from "./routes.ts";
import type { Config } from "../config.ts";
import { BOT, USER, bot, conversation, cutOff, newestTurn, openThread, order, plainThread, setupChatPage, sleep, startTurn, until, wikiThread, type Page } from "../test/chat-page.ts";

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
describe("two turns in one thread", () => {
  /** Both running, by the ids of their questions. */
  const both = async (page: Page, threadId: string) => {
    const turns = [await startTurn("chat", threadId, "One?"), await startTurn("chat", threadId, "Two?")] as const;
    const conv = await conversation();
    const ids = Object.keys(chatState.getConversation(conv)!.threadStatus![threadId]!) as [string, string];
    await until("both", () => page.bubbles().length === 2);
    return { turns, conv, ids };
  };
  const lines = (page: Page) => page.all(".tool-activity").map((e) => [e.classList.contains("collapsed"), [...e.querySelectorAll(".msg-intent, .msg-tool-status")].map((x) => x.textContent)]);

  test("each has its plan, its tools and its text under its own question, and the text of one is set aside without the other's", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const { turns, conv, ids: [q1, q2] } = await both(page, t.id);
    chatState.publishIntent(conv, "Plan one", t.id, q1);
    chatState.publishIntent(conv, "Plan two", t.id, q2);
    chatState.publishToolStatus(conv, "Tool one", t.id, "a", "A", q1);
    chatState.publishTextDelta(conv, "Text one", t.id, q1);
    chatState.publishTextDelta(conv, "Text two", t.id, q2);
    await sleep(20);
    chatState.publishStreamClear(conv, t.id, q2);
    chatState.publishToolStatus(conv, "Tool two", t.id, "b", "B", q2);
    await sleep(20);
    expect(lines(page)).toEqual([[false, ["Plan one", "Tool one"]], [true, ["Plan two"]], [false, ["Tool two"]]]);
    expect(order(page)).toEqual(["One?", "(tools)", "~Text one", "Two?", "(tools)", "Text two", "(tools)"]);
    for (const turn of turns) await turn.end(".");
  });

  test("the text of a turn that was set aside is not drawn again as streaming text", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const turn = await startTurn("chat", t.id, "One?");
    const [conv, id] = [await conversation(), await newestTurn(t.id)];
    chatState.publishTextDelta(conv, "```\nlet a;\n```", t.id, id);
    chatState.publishStreamClear(conv, t.id, id);
    await until("set aside", () => page.$(".msg-intermediate") !== null);
    const html = page.$(".msg-intermediate")!.innerHTML;
    await sleep(20);
    expect(page.$(".msg-intermediate")!.innerHTML).toBe(html);
    expect(html).toContain("fence-copy");
    await turn.end(".");
  });

  test("the header shows the newest status of the two", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const { turns, conv, ids: [q1] } = await both(page, t.id);
    chatState.setStatus(conv, "Reading", t.id, q1);
    await until("the first turn's", () => page.$("#chatStatus")!.textContent === "Reading");
    await caughtUp(page, async () => {});
    expect([page.$("#chatStatus")!.textContent, page.$("#inspectorStatus")!.textContent]).toEqual(["Reading", "Reading"]);
    for (const turn of turns) await turn.end(".");
  });

  test("in the inspector neither clears nor mixes the other's tools and tokens", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const inspector = () => page.$("#insLastResponse")!.textContent!;
    const metas: unknown[] = [];
    const stop = chatState.subscribe((e) => { if (e.type === "response_meta") metas.push(e.turnId); });
    const one = await startTurn("chat", t.id, "One?");
    const [conv, q1] = [await conversation(), await newestTurn(t.id)];
    chatState.publishToolStatus(conv, "x", t.id, "read_tide", "read_tide", q1);
    await until("the first tool", () => inspector().includes("read_tide"));
    const two = await startTurn("chat", t.id, "Two?");
    const q2 = await newestTurn(t.id);
    chatState.publishToolStatus(conv, "x", t.id, "read_harbour", "read_harbour", q2);
    chatState.publishUsageProgress(conv, { inputTokens: 5, outputTokens: 777 }, t.id, q2);
    await until("the second turn's", () => inspector().includes("777"));
    expect(inspector()).not.toContain("read_tide");
    chatState.publishToolEnd(conv, { name: "read_tide", displayName: "read_tide", tokensEstimate: 55 }, t.id, q1);
    await until("the first turn's", () => inspector().includes("read_tide"));
    expect(inspector()).toContain("55");
    expect(inspector()).not.toContain("777");
    await two.end(".");
    chatState.publishUsageProgress(conv, { inputTokens: 5, outputTokens: 888 }, t.id, q1);
    await until("its tokens beside its tool", () => inspector().includes("888"));
    expect(inspector()).toContain("read_tide");
    await one.end(".");
    await until("both metas", () => metas.length === 2);
    stop();
    expect(metas).toEqual([q2, q1]);
  });
});

describe("opening a thread", () => {
  test("shows its own status at once, before its messages are read", async () => {
    const [busy, idle] = [await plainThread("busy"), await plainThread("idle")];
    const page = await openThread(busy.id);
    const turn = await startTurn("chat", busy.id, "One?");
    await until("Thinking", () => page.thinking());
    page.holdReads = true;
    page.pickThread(idle.id);
    expect(page.thinking()).toBe(false);
    page.pickThread(busy.id);
    expect(page.$("#chatStatus")!.textContent).toBe("Thinking...");
    await turn.end(".");
  });

  test("again while its turn writes: the text that comes before the read lands is there after it", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const turn = await startTurn("chat", t.id, "One?");
    await turn.delta("Before. ");
    page.holdReads = true;
    page.pickThread(t.id);
    await turn.delta("After.");
    page.heldReads[0]!();
    await sleep(30);
    expect(order(page)).toEqual(["One?", "~After."]);
    await turn.end(".");
  });

  test("ends the tries of a catch-up of the thread before it", async () => {
    const [t, other] = [await plainThread("one"), await plainThread("other")];
    let fails = false;
    const page = await openThread(t.id, { answer: (c) => (fails && c.url.includes(`thread=${t.id}`) ? new Response("no", { status: 502 }) : undefined) });
    fails = true;
    const n = page.reads().length;
    page.drop();
    await until("the catch-up failed", () => page.reads().length === n + 1);
    await read(page, other.id);
    await sleep(60);
    expect(page.reads().slice(n).map((c) => c.url.includes(other.id))).toEqual([false, true]);
  });
});

test("an answer whose last event was lost gets its model from the read, and keeps the one it has", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  const conv = await conversation();
  const [a] = await row(t.id, "assistant", "First.", 2);
  const [b] = await row(t.id, "assistant", "Second.", 1);
  for (const [r, text] of [[a, "First."], [b, "Second."]] as const) chatState.appendBotMessage(conv, text, t.id, { messageId: r!.id });
  chatState.publishResponseMeta(conv, { threadId: t.id, messageId: b!.id, clientMessageId: b!.id, inputTokens: 1, outputTokens: 1, durationMs: 1, costUsd: 0, model: "said-live", numTurns: 1 });
  await getDb()`UPDATE messages SET model = 'said-by-row' WHERE thread_id = ${t.id}`;
  await until("both", () => page.bubbles().length === 2);
  await caughtUp(page, async () => {});
  expect(page.all(".msg-head-model").map((m) => m.textContent)).toEqual(["said-by-row", "said-live"]);
});

describe("a wiki thread", () => {
  test("its turn's events name the turn, and an answer that was not stored says so", async () => {
    const t = await wikiThread();
    const page = await openThread(t.id);
    const events: { type: string; turnId?: string; message?: { id: string; unstored?: true; turnId?: string } }[] = [];
    const stop = chatState.subscribe((e) => events.push(e as (typeof events)[number]));
    const mirror = await chatWikiMirror()({ userId: USER, botName: BOT, threadId: t.id });
    mirror.userMessage({ id: "q1", text: "One?", createdAt: Date.now() });
    mirror.tool({ name: "read", displayName: "Read", label: "Read", detail: "a page" } as unknown as Parameters<typeof mirror.tool>[0]);
    mirror.delta("Half");
    mirror.answer({ id: undefined, text: "First.", model: null, endState: "done" } as unknown as Parameters<typeof mirror.answer>[0]);
    stop();
    expect(events.map((e) => [e.type, e.turnId ?? e.message?.turnId])).toEqual([["message", undefined], ["tool_status", "q1"], ["text_delta", "q1"], ["stream_clear", "q1"], ["message", "q1"]]);
    expect(events.at(-1)!.message!.unstored).toBe(true);
    await until("the answer", () => page.bubbles().length === 2);
    expect(page.all(".msg-intermediate, .msg-streaming").length).toBe(0);
  });

  test("a connector that writes on after the answer adds nothing to the turn", async () => {
    const t = await wikiThread();
    const mirror = await chatWikiMirror()({ userId: USER, botName: BOT, threadId: t.id });
    mirror.userMessage({ id: "q1", text: "One?", createdAt: Date.now() });
    mirror.answer({ id: "a1", text: "First.", model: null, endState: "done" });
    const events: string[] = [];
    const stop = chatState.subscribe((e) => events.push(e.type));
    mirror.delta("Late");
    mirror.tool({ name: "read", displayName: "Read", label: "Read", detail: "a page" } as unknown as Parameters<typeof mirror.tool>[0]);
    stop();
    expect(events).toEqual([]);
  });

  test("a catch-up leaves «Continue in Claude Code» under the same answer alone", async () => {
    const t = await wikiThread();
    const page = await openThread(t.id);
    await (await startTurn("wiki", t.id, "One?")).end("First.");
    await until("Continue", () => page.$(".chat-wiki-continue") !== null);
    page.$(".chat-wiki-continue")!.setAttribute("data-same", "1");
    await caughtUp(page, async () => {});
    expect(page.all(".chat-wiki-continue").map((e) => e.getAttribute("data-same"))).toEqual(["1"]);
    await caughtUp(page, async () => (await startTurn("wiki", t.id, "Two?")).end("Second."));
    expect(order(page)).toEqual(["One?", "First.", "Two?", "Second.", expect.stringContaining("Continue in Claude Code")]);
  });

  test("an answer that comes while the catch-up read is out has its Continue", async () => {
    const t = await wikiThread();
    const page = await openThread(t.id);
    const turn = await startTurn("wiki", t.id, "One?");
    const n = page.landed;
    page.holdReads = true;
    page.drop();
    await until("the read is out", () => page.heldReads.length === 1);
    page.holdReads = false;
    await turn.end("First.");
    const shown = () => page.$(".chat-wiki-continue") !== null;
    await until("Continue", shown);
    page.heldReads[0]!(); // it has no answer, and Continue goes with the answer
    await until("both have landed", () => page.landed >= n + 2);
    await until("Continue again", shown);
  });
});

test("the conversation list names the running turns by thread", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  const turn = await startTurn("chat", t.id, "One?");
  const app = new Hono().route("/chat", createChatRoutes([bot], { profile: "default" } as unknown as Config, {}));
  const body = (await (await app.request("/chat/conversations")).json()) as { conversations: { threadStatus?: object }[] };
  expect(body.conversations.map((c) => c.threadStatus)).toEqual([{ [t.id]: { [await newestTurn(t.id)]: "Thinking..." } }]);
  await turn.end(".");
  await until("ended", () => !page.thinking());
});
