/**
 * A failed chat turn against the REAL test database and a scripted model
 * service: what the open tab shows, what a reload reads back, and what the
 * next turn sends to the model.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configure, reset } from "@logtape/logtape";
import type { Context } from "grammy";
import { Hono } from "hono";
import { testTempDirSync } from "../test/temp-dir.ts";
import { setupTestDb } from "../test/setup-db.ts";
import { getDb } from "../db/client.ts";
import { deleteThreadById, switchThread } from "../db/threads.ts";
import { countMessagesByRoleInWindow, getRecentMessages, getSimMessages } from "../db/messages.ts";
import { cleanupOldMessages } from "../db/chat-text-retention.ts";
import { registerDataRoutes } from "../dashboard/routes/data-routes.ts";
import { ChatState, chatState } from "./state.ts";
import { createChatRoutes } from "./routes.ts";
import { processChatMessage } from "./processor.ts";
import { processMessage } from "../core/message-processor.ts";
import { createMessageHandler } from "../bot/handler.ts";
import { retryClock } from "../ai/connectors/openai-compat-retry.ts";
import { FAILURE_SENTENCES } from "../ai/failure-text.ts";
import { activityLog } from "../observability/activity-log.ts";
import { answerStep, finishChunk, startFakeUpstream, textChunk, toolCallChunk, type FakeUpstream, type UpstreamStep } from "../test/fake-openai-upstream.ts";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import type { Platform } from "../types.ts";

// The local embedding model crashes Bun at exit and is not downloaded in CI;
// this mock is why the file runs in a process of its own.
mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupTestDb();

const USER = "kari";
const real = { ...retryClock };
const config = { profile: "nais", claudeModel: "m", claudeTimeoutMs: 20_000, knowledgeApiUrl: "http://127.0.0.1:1" } as unknown as Config;
/** What the provider says about itself, none of which a user may read. */
const PROVIDER_JSON = JSON.stringify({ error: { code: 429, message: "Quota exceeded for projects/secret-project", status: "RESOURCE_EXHAUSTED" } });

let upstream: FakeUpstream;
let bot: BotConfig;
/** Every log line of the test, as the file sink gets it. */
let logged: string[] = [];
beforeAll(async () => {
  await configure({
    sinks: { memory: (r) => void logged.push(JSON.stringify([r.message, r.properties])) },
    loggers: [{ category: "muninn", sinks: ["memory"], lowestLevel: "info" }, { category: ["logtape", "meta"], sinks: [] }],
  });
  upstream = startFakeUpstream();
  bot = { name: "ivar", dir: "/nonexistent", persona: "Du er Ivar.", telegramAllowedUserIds: [], slackAllowedUserIds: [], connector: "openai-compat", baseUrl: upstream.baseUrl, model: "m", toolsDisabled: true } as BotConfig;
});
afterAll(async () => {
  upstream.stop();
  await reset();
});
const profile = process.env.MUNINN_PROFILE;
beforeEach(() => {
  logged = [];
  process.env.MUNINN_PROFILE = "nais";
  retryClock.sleep = async () => {};
});
afterAll(() => {
  if (profile === undefined) delete process.env.MUNINN_PROFILE;
  else process.env.MUNINN_PROFILE = profile;
});
afterEach(() => void Object.assign(retryClock, real));

/** One web turn; returns the conversation and the thread. */
async function webTurn(question: string, steps: UpstreamStep[]) {
  const thread = await switchThread(USER, "ivar", "arbeid");
  const conv = await chatState.findOrCreateBotConversation({ botName: "ivar", userId: USER });
  conv.messages = [];
  upstream.script(...steps);
  await processChatMessage(conv.id, question, bot, config, thread.id, undefined, undefined, true);
  return { conv, thread, live: conv.messages.map((m) => m.text) };
}

const listed = async (convId: string, threadId: string) => {
  const app = new Hono();
  app.route("/chat", createChatRoutes([bot], config, {}));
  const res = await app.request(`/chat/conversations/${convId}/messages?thread=${threadId}`);
  return ((await res.json()) as { messages: { id: string; sender: string; text: string; traceId: string | null; failure?: boolean }[] }).messages;
};

describe("a failed turn", () => {
  test("shows one sentence, and the same sentence after a reload, on every list", async () => {
    const { conv, thread, live } = await webTurn("Hva er status?", [{ status: 429, body: PROVIDER_JSON }]);
    const sentence = FAILURE_SENTENCES.busy.nb;
    expect(live).toHaveLength(2);
    expect(live[1]).toContain(sentence);

    const after = await listed(conv.id, thread.id);
    expect(after.map((m) => [m.sender, m.text])).toEqual([["user", "Hva er status?"], ["bot", live[1]!]]);
    expect(after[1]!.traceId).toBeNull();

    const restarted = new ChatState();
    await restarted.hydrateFromDb();
    const bubble = restarted.getConversations().find((c) => c.userId === USER)!.messages[1]!;
    expect(bubble).toMatchObject({ text: live[1]!, failure: true });

    const dashboard = new Hono();
    registerDataRoutes(dashboard);
    const { messages } = (await (await dashboard.request(`/api/messages/${USER}?bot=ivar&thread=${thread.id}`)).json()) as { messages: { text: string }[] };
    expect(messages.map((m) => m.text)).toEqual(["Hva er status?", sentence]);

    const stored = await getDb()`SELECT role, source, content, trace_id, platform FROM messages WHERE thread_id = ${thread.id} ORDER BY created_at`;
    expect(stored[1]).toMatchObject({ role: "assistant", source: "failure:busy", content: sentence, platform: "web" });
    expect(stored[1]!.trace_id).not.toBeNull();
    expect(JSON.stringify([live, after, messages, stored])).not.toMatch(/secret-project|RESOURCE_EXHAUSTED|Quota/);
  });

  test("is no answer: the list says so, and a vote on it is refused", async () => {
    const { conv, thread } = await webTurn("Hva er status?", [{ status: 429, body: PROVIDER_JSON }]);
    await webTurn("Og nå?", [answerStep("Alt er bra")]);
    const bots = (await listed(conv.id, thread.id)).filter((m) => m.sender === "bot");
    expect(bots.map((m) => m.failure)).toEqual([true, undefined]);

    const app = new Hono();
    app.route("/chat", createChatRoutes([bot], config, {}));
    const vote = (messageId: string, value: number | null) =>
      app.request("/chat/feedback", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messageId, value }) });
    const unknown = await vote(crypto.randomUUID(), 1);
    for (const value of [1, -1, null]) {
      const res = await vote(bots[0]!.id, value);
      expect([res.status, await res.text()]).toEqual([unknown.status, await unknown.clone().text()]);
    }
    expect(unknown.status).toBe(404);
    expect((await vote(bots[1]!.id, 1)).status).toBe(200);
    expect((await getDb()`SELECT message_id FROM message_feedback`).map((r) => r.message_id)).toEqual([bots[1]!.id]);
  });

  describe("an error that quotes the prompt", () => {
    const QUESTION = 'Hva med "saken" til\nOla Nordmann i Ålesund?';
    const inJson = (message: string) => JSON.stringify({ error: { code: 400, message, status: "INVALID_ARGUMENT", type: `bad request: ${QUESTION}` } });
    const escaped = [...QUESTION].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
    /** Every place the failure was written: log, activity, trace, stored row. */
    const written = async (threadId: string) => {
      const [row] = await getDb()`SELECT content, source, trace_id FROM messages WHERE thread_id = ${threadId} AND role = 'assistant'`;
      let spans: { name: string; attributes: { error?: string } }[] = [];
      for (let i = 0; i < 50 && !spans.some((s) => s.attributes?.error); i++) {
        if (i) await Bun.sleep(20);
        spans = await getDb()`SELECT name, attributes FROM traces WHERE trace_id = ${row!.trace_id}`;
      }
      const errorLines = logged.filter((l) => /Request failed|Model request failed/.test(l)).map((l) => (JSON.parse(l) as [unknown, { error: string }])[1].error);
      return {
        log: errorLines,
        activity: activityLog.getRecent(1).map((e) => [e.type, e.text]),
        trace: spans.map((s) => s.attributes?.error).filter(Boolean),
        stored: { source: row!.source as string, content: row!.content as string },
        all: [...logged, JSON.stringify([activityLog.getRecent(1), spans, row])].join("\n"),
      };
    };

    test.each([
      ["plain", `Cannot handle ${QUESTION}`, ""],
      ["JSON-escaped", inJson(`Cannot handle ${QUESTION}`), "400 INVALID_ARGUMENT"],
      ["\\u escapes", inJson("X").replace("X", escaped), "400 INVALID_ARGUMENT"],
      ["tool-call arguments, in Google's list form", `[${inJson(JSON.stringify({ arguments: JSON.stringify({ q: QUESTION }) }))}]`, "400 INVALID_ARGUMENT"],
      ["cut in the middle", inJson(`Cannot handle ${QUESTION}`).slice(0, 70), ""],
    ])("%s: only the status and the short codes are written on nais", async (_, body, codes) => {
      const { thread } = await webTurn(QUESTION, [{ status: 400, body }]);
      const error = `OpenAI-compat API error 400: ${codes}`;
      const w = await written(thread.id);
      expect(w).toMatchObject({ log: [error], activity: [["error", error]], trace: [error], stored: { source: "failure:other", content: FAILURE_SENTENCES.other.nb } });
      expect(w.all).not.toMatch(/Nordmann|lesund|\\u00|Cannot handle|bad request/);
    });

    test("a retry's log line too", async () => {
      const { thread } = await webTurn(QUESTION, [{ status: 503, body: inJson(QUESTION) }]);
      const w = await written(thread.id);
      expect(w.log).toEqual(Array(4).fill("OpenAI-compat API error 503: 400 INVALID_ARGUMENT"));
      expect(w.all).not.toMatch(/Nordmann|\\u00/);
    });

    test("elsewhere the error is logged as it came, its first 500 characters", async () => {
      process.env.MUNINN_PROFILE = "default";
      const body = inJson(`Cannot handle ${QUESTION} ${"x".repeat(600)}`);
      const { thread } = await webTurn(QUESTION, [{ status: 400, body }]);
      const error = `OpenAI-compat API error 400: ${body.slice(0, 500)}`;
      expect(await written(thread.id)).toMatchObject({ log: [error], activity: [["error", error]], trace: [error] });
    });
  });

  test("a cut-off answer keeps its text above the sentence, live and after a reload", async () => {
    const { conv, thread, live } = await webTurn("Forklar", [{ chunks: [textChunk("Det er **to** grunner")], end: "cut" }]);
    expect(live[1]).toContain("<strong>to</strong> grunner");
    expect(live[1]).toContain(FAILURE_SENTENCES.interrupted.nb);
    expect((await listed(conv.id, thread.id))[1]!.text).toBe(live[1]!);
  });

  test.each(["cut", "done-cut"] as const)("a finished answer is stored and sent on when the connection breaks after it (%s)", async (end) => {
    const last = end === "cut" ? [finishChunk("stop")] : [];
    const { thread, live } = await webTurn("Hva er hovedstaden?", [{ chunks: [textChunk("Oslo er hovedstaden."), ...last], end }]);
    expect(live[1]).toContain("Oslo er hovedstaden.");
    expect(live[1]).not.toContain("avbrutt");
    const [, stored] = await getDb()`SELECT source, content FROM messages WHERE thread_id = ${thread.id} ORDER BY created_at`;
    expect(stored).toMatchObject({ source: null, content: "Oslo er hovedstaden." });
    await webTurn("Og nest størst?", [answerStep("Bergen")]);
    expect(upstream.requests[0]!.rawBody).toContain("Oslo er hovedstaden.");
  });

  test("an answer from a server that marks no end is an answer, also after one that did", async () => {
    await webTurn("Hva er hovedstaden?", [answerStep("Oslo")]);
    const { thread } = await webTurn("Og nest størst?", [{ chunks: [textChunk("Bergen")], end: "clean" }]);
    const rows = await getDb()`SELECT source, content FROM messages WHERE thread_id = ${thread.id} AND role = 'assistant' ORDER BY created_at`;
    expect(rows.map((r) => [r.source, r.content])).toEqual([[null, "Oslo"], [null, "Bergen"]]);
  });

  test("half a tool call is neither run nor sent back to the model", async () => {
    const { live } = await webTurn("Slå opp", [{ chunks: [toolCallChunk("lookup", '{"q":')], end: "clean" }, answerStep("Svar")]);
    expect(live[1]).toContain("Svar");
    expect(upstream.requests).toHaveLength(2);
    expect(upstream.requests[1]!.rawBody).toBe(upstream.requests[0]!.rawBody);
  });

  test("reasoning alone is not kept: only the sentence is stored and shown", async () => {
    const { conv, thread, live } = await webTurn("Forklar", [{ chunks: [{ choices: [{ delta: { reasoning: "Brukeren spør om" } }] }], end: "cut" }]);
    const [, stored] = await getDb()`SELECT source, content FROM messages WHERE thread_id = ${thread.id} ORDER BY created_at`;
    expect(stored).toMatchObject({ source: "failure:down", content: FAILURE_SENTENCES.down.nb });
    expect(live[1]).toBe(FAILURE_SENTENCES.down.nb);
    expect((await listed(conv.id, thread.id))[1]!.text).toBe(live[1]!);
  });

  const stored = async (threadId: string) =>
    (await getDb()`SELECT source, content FROM messages WHERE thread_id = ${threadId} AND role = 'assistant' ORDER BY created_at`).map((r) => ({ ...r }));
  /** A model round: reasoning, then text, then a tool call. */
  const round = (text: string): UpstreamStep => ({ chunks: [{ choices: [{ delta: { reasoning: "Jeg må tenke" } }] }, textChunk(text), toolCallChunk("lookup")] });

  test.each<[string, string, UpstreamStep, string]>([
    ["cut off in its last round", "interrupted", { chunks: [{ choices: [{ delta: { reasoning: "Og mer" } }] }, textChunk("Andre del")], end: "cut" }, "Første del av svaret.\n\nMidten.\n\nAndre del\n\n"],
    ["refused in its last round", "busy", { status: 429, body: PROVIDER_JSON }, "Første del av svaret.\n\nMidten.\n\n"],
  ])("a turn %s keeps the text of every round, without reasoning or tool lines", async (_, kind, last, kept) => {
    const { conv, thread, live } = await webTurn("Forklar", [round("Første del av svaret."), round("Midten."), last]);
    expect(await stored(thread.id)).toEqual([{ source: `failure:${kind}`, content: `${kept}${FAILURE_SENTENCES[kind as "busy"].nb}` }]);
    expect(live).toHaveLength(2);
    expect((await listed(conv.id, thread.id))[1]!.text).toBe(live[1]!);
  });

  describe("where nobody sees the half answer", () => {
    /** One Telegram turn: what the person got, and what is stored. */
    async function telegramTurn(steps: UpstreamStep[], over: Partial<BotConfig> = {}) {
      upstream.script(...steps);
      const thread = await switchThread(USER, "ivar", "tg");
      const said: string[] = [];
      await processMessage({
        text: "Forklar", userId: USER, username: USER, platform: "telegram", botConfig: { ...bot, ...over }, config, threadId: thread.id, skipExtractions: true,
        say: async (m) => void said.push(m),
      });
      return { said, stored: await stored(thread.id), requests: upstream.requests.length };
    }
    const failed = (kind: "interrupted" | "busy" | "down" | "timeout", text = "") => {
      const content = [text, FAILURE_SENTENCES[kind].nb].filter(Boolean).join("\n\n");
      return { said: [content], stored: [{ source: `failure:${kind}`, content }] };
    };
    const half: UpstreamStep = { chunks: [textChunk("Det er to gr")], end: "cut" };
    const empty: UpstreamStep = { chunks: [finishChunk("stop")] };
    const toolOnly: UpstreamStep = { chunks: [toolCallChunk("lookup")] };
    const busy: UpstreamStep = { status: 429, body: PROVIDER_JSON };

    test.each<[string, UpstreamStep[], number, ReturnType<typeof failed>]>([
      ["half an answer, then empty ones", [half, empty], 4, failed("interrupted", "Det er to gr")],
      ["503, then empty answers", [{ status: 503 }, empty], 4, failed("down")],
      ["half an answer, then one that only calls a tool, then 429", [half, toolOnly, busy], 6, failed("busy")],
      ["a finished round, half an answer, then 429", [round("Første del."), half, busy], 5, failed("busy", "Første del.\n\nDet er to gr")],
    ])("%s: the person gets the sentence, and the text of the last try", async (_, steps, requests, expected) => {
      expect(await telegramTurn(steps)).toEqual({ ...expected, requests });
    });

    test.each<[string, UpstreamStep[], number, ReturnType<typeof failed>]>([
      ["an empty answer", [empty], 1, failed("timeout")],
      ["half an answer and an empty one", [half, empty], 2, failed("interrupted", "Det er to gr")],
    ])("the time limit ends the wait after %s: a sentence, not silence", async (_, steps, requests, expected) => {
      let wait = 0;
      retryClock.sleep = (ms, signal) => (++wait < requests ? Promise.resolve() : real.sleep(ms, signal));
      expect(await telegramTurn(steps, { timeoutMs: 400 })).toEqual({ ...expected, requests });
    });
  });

  test("a turn that succeeds stores its last round only, with the reasoning quoted", async () => {
    const { thread } = await webTurn("Forklar", [round("Jeg slår opp."), answerStep("Svaret")]);
    expect(await stored(thread.id)).toEqual([{ source: null, content: "Svaret" }]);
  });

  describe("on claude-cli", () => {
    const delta = (text: string) => ({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
    const toolUse = { type: "assistant", message: { model: "m", content: [{ type: "text", text: "Første del." }, { type: "tool_use", id: "t1", name: "Read", input: {} }] } };
    const path = process.env.PATH;
    afterEach(() => void (process.env.PATH = path));

    /** One web turn with a `claude` that prints `lines` and then runs `after`. */
    async function cliTurn(lines: object[], after: string, timeoutMs: number) {
      const dir = testTempDirSync(join(tmpdir(), "fake-claude-"));
      writeFileSync(join(dir, "out.ndjson"), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
      writeFileSync(join(dir, "claude"), `#!/bin/sh\ncat '${dir}/out.ndjson'\n${after}\n`, { mode: 0o755 });
      process.env.PATH = `${dir}:${path}`;
      const thread = await switchThread(USER, "ivar", "cli");
      const conv = await chatState.findOrCreateBotConversation({ botName: "ivar", userId: USER });
      conv.messages = [];
      await processChatMessage(conv.id, "Forklar", { ...bot, dir, connector: "claude-cli", timeoutMs }, config, thread.id, undefined, undefined, true);
      rmSync(dir, { recursive: true, force: true });
      return { live: conv.messages.map((m) => m.text), stored: await stored(thread.id) };
    }

    test("a turn that runs out of time keeps the text shown", async () => {
      const r = await cliTurn([delta("Første "), delta("del."), toolUse, delta("Andre **del**")], "exec sleep 5", 1_500);
      expect(r.stored).toEqual([{ source: "failure:timeout", content: `Første del.\n\nAndre **del**\n\n${FAILURE_SENTENCES.timeout.nb}` }]);
      expect(r.live[1]).toContain("<strong>del</strong>");
      expect(activityLog.getRecent(1)[0]!.text).toBe("Claude timed out after 1500ms");
    });

    test("a message sent again after a break is kept once", async () => {
      const start = { type: "stream_event", event: { type: "message_start", message: {} } };
      const abandoned = { type: "stream_event", event: { type: "message_stop" }, abandoned_blocks: { from_block_index: 0 } };
      const r = await cliTurn([start, delta("Halvt "), abandoned, start, delta("Halvt svar")], "exec sleep 5", 1_500);
      expect(r.stored[0]!.content).toBe(`Halvt svar\n\n${FAILURE_SENTENCES.timeout.nb}`);
    });

    /** The events of CLI 2.1.353 when a stream breaks and it asks once more without streaming. */
    test("a message that came whole, without a stream, replaces its own half and no earlier round", async () => {
      const se = (event: object, over: object = {}) => ({ type: "stream_event", parent_tool_use_id: null, event, ...over });
      const start = (id: string) => se({ type: "message_start", message: { id } });
      const broke = se({ type: "message_stop" }, { abandoned_blocks: { from_block_index: 0 } });
      const whole = (id: string, ...content: object[]) => ({ type: "assistant", parent_tool_use_id: null, message: { id, model: "m", content } });
      const read = (id: string) => ({ type: "tool_use", id, name: "Read", input: {} });
      const error = { type: "assistant", parent_tool_use_id: null, error: "server_error", message: { id: "e", model: "<synthetic>", content: [{ type: "text", text: "API Error: Connection lost" }] } };
      const r = await cliTurn([
        start("m1"), delta("Første ha"), broke, start("m2"), delta("Første ha"), broke,
        whole("w1", { type: "text", text: "Første hele." }), whole("w1", read("t1")),
        start("m3"), delta("Halvt"), broke, whole("w2", read("t2")),
        start("m4"), delta("Siste ha"), broke, error,
      ], "exec sleep 5", 1_500);
      expect(r.stored[0]!.content).toBe(`Første hele.\n\nSiste ha\n\n${FAILURE_SENTENCES.timeout.nb}`);
    });

    const begins = { type: "stream_event", event: { type: "message_start", message: {} } };
    const subagentTool = { type: "assistant", parent_tool_use_id: "a", message: { model: "m", content: [{ type: "tool_use", id: "s", name: "Read", input: {} }] } };
    const whole = { type: "assistant", message: { model: "m", content: [{ type: "text", text: "Svaret er fire." }] } };
    test.each([
      ["its whole block", [delta("er fire."), whole], "Svaret er fire."],
      ["a break and a new try", [delta("er"), begins, delta("Svaret er fi")], "Svaret er fi"],
    ])("a subagent's tool call beside the answer, before %s, keeps the answer once", async (_, then, kept) => {
      const r = await cliTurn([begins, delta("Svaret "), subagentTool, ...then], "exec sleep 5", 1_000);
      expect(r.stored[0]!.content).toBe(`${kept}\n\n${FAILURE_SENTENCES.timeout.nb}`);
    });

    const reported = { type: "result", is_error: true, api_error_status: 400, result: `API Error: 400 {"error":{"message":"prompt is too long: Forklar"}}` };
    test.each([
      ["nais", "a reported error", [{ type: "assistant", error: "invalid_request", message: { content: [] } }, reported], "exit 1", "claude-cli call failed: 400 invalid_request"],
      ["nais", "what it wrote before it died", [], "echo 'prompt is too long: Forklar' >&2; exit 1", "claude-cli call failed: no status"],
      ["default", "a reported error", [reported], "exit 1", `Claude error: ${reported.result}`],
    ])("on %s, %s is logged without the prompt on nais and as it came elsewhere, and its kind is kept", async (profile, _, lines, after, error) => {
      process.env.MUNINN_PROFILE = profile;
      const r = await cliTurn(lines, after, 10_000);
      expect(r.stored).toEqual([{ source: "failure:too_long", content: FAILURE_SENTENCES.too_long.nb }]);
      expect(activityLog.getRecent(1)[0]!.text).toBe(error);
    });

    test("a turn that hits the usage limit keeps the text, and the sentence has the reset time", async () => {
      const r = await cliTurn([delta("Første del."), toolUse, { type: "result", is_error: true, api_error_status: 429, result: "You've hit your limit · resets 3pm (Europe/Oslo)" }], "exit 1", 10_000);
      expect(r.stored).toEqual([{ source: "failure:limit", content: "Første del.\n\nBruksgrensen for modelltjenesten er nådd. Den nullstilles kl. 15.00. Det hjelper ikke å prøve igjen før den nullstilles eller heves." }]);
    });
  });

  test("never reaches the next turn's prompt, the history reads or the autorespond count", async () => {
    const { thread } = await webTurn("Første spørsmål", [{ chunks: [textChunk("Halvt svar")], end: "cut" }]);
    await webTurn("Andre spørsmål", [answerStep("Helt svar")]);
    const sent = upstream.requests[0]!.rawBody;
    expect(sent).toContain("Første spørsmål");
    expect(sent).not.toContain("Halvt svar");
    expect(sent).not.toContain("Svaret ble avbrutt");

    for (const t of [thread.id, undefined]) {
      expect((await getRecentMessages(USER, 20, "ivar", t)).map((m) => m.text)).toEqual(["Første spørsmål", "Andre spørsmål", "Helt svar"]);
    }
    expect((await getRecentMessages(USER, 20)).map((m) => m.text)).not.toContain("Halvt svar");
    expect(await countMessagesByRoleInWindow(thread.id, "assistant", 1)).toBe(1);
  });

  test("stays out of the channel context a Slack conversation's next turn is given", async () => {
    const conv = chatState.createConversation({ type: "slack_channel", botName: "ivar", userId: USER, username: USER, channelName: "#x" });
    for (const step of [{ status: 429, body: PROVIDER_JSON }, answerStep("Svar")]) {
      upstream.script(step);
      await processChatMessage(conv.id, "Spørsmål i kanalen", bot, config, undefined, undefined, undefined, true);
    }
    expect(upstream.requests[0]!.rawBody).toContain("#x");
    expect(upstream.requests[0]!.rawBody).not.toContain(FAILURE_SENTENCES.busy.nb);
  });

  test("goes by age, like any message", async () => {
    await webTurn("Hei", [{ status: 400, body: "nei" }]);
    await getDb()`UPDATE messages SET created_at = now() - interval '91 days' WHERE source = 'failure:other'`;
    await cleanupOldMessages(90);
    expect((await getDb()`SELECT content FROM messages WHERE user_id = ${USER}`).map((r) => r.content)).toEqual(["Hei"]);
  });

  test("on Telegram, a failure before the turn began is told in the same sentence, and logged", async () => {
    const replies: string[] = [];
    const ctx = {
      message: { text: "Hei" }, chat: { id: 1 }, replyWithChatAction: async () => {},
      from: { id: "x\u0000", first_name: "Kari" }, // no thread can be stored for this id
      reply: async (t: string) => void replies.push(t),
    };
    await createMessageHandler(config, bot)(ctx as unknown as Context);
    expect(replies).toEqual([FAILURE_SENTENCES.other.nb]);
    expect(logged.filter((l) => l.includes("Message handling failed") && l.includes("0x00"))).toHaveLength(1);
  });

  test("goes with its thread", async () => {
    const { thread } = await webTurn("Hei", [{ status: 400, body: "nei" }]);
    expect(await getSimMessages(USER, "ivar", "web", 50, thread.id)).toHaveLength(2);
    await deleteThreadById(thread.id);
    expect(await getDb()`SELECT 1 FROM messages WHERE user_id = ${USER}`).toHaveLength(0);
  });

  test("a failure after the answer was stored adds no second message", async () => {
    upstream.script(answerStep("Svaret"));
    const thread = await switchThread(USER, "ivar", "arbeid");
    const said: string[] = [];
    await processMessage({
      text: "Hei", userId: USER, username: USER, platform: "web", botConfig: bot, config, threadId: thread.id, skipExtractions: true,
      say: async (m) => {
        said.push(m);
        if (said.length === 1) throw new Error("fetch failed"); // from a model call this would be `down`
      },
    });
    expect(said).toHaveLength(2);
    expect(said[1]).toBe(FAILURE_SENTENCES.other.nb);
    expect((await getSimMessages(USER, "ivar", "web", 50, thread.id)).map((m) => m.content)).toEqual(["Hei", "Svaret"]);
  });

  test.each<Platform>(["telegram", "slack_dm"])("%s: an answer cut halfway is asked for again, since nobody saw the half", async (platform) => {
    upstream.script({ chunks: [textChunk("Det er **to** gr")], end: "cut" }, answerStep("Det er **to** grunner"));
    const said: string[] = [];
    await processMessage({
      text: "Hei", userId: USER, username: USER, platform, botConfig: bot, config, skipExtractions: true, say: async (m) => void said.push(m), setStatus: async () => {},
    });
    expect(upstream.requests).toHaveLength(2);
    expect(said.map((s) => s.split("\n")[0])).toEqual([`Det er ${platform === "telegram" ? "<b>to</b>" : "*to*"} grunner`]);
  });

  test.each<Platform>(["telegram", "slack_dm"])("%s: the kept text in the platform's format, then the sentence, and no provider text", async (platform) => {
    const said: string[] = [];
    const turn = (steps: UpstreamStep[]) => {
      upstream.script(...steps);
      return processMessage({
        text: "Hei", userId: USER, username: USER, platform, botConfig: bot, config: { ...config, profile: "default" }, skipExtractions: true,
        say: async (m) => void said.push(m),
      });
    };
    await turn([{ chunks: [textChunk("Det er **to** grunner")], end: "cut" }]);
    await turn([{ status: 429, body: PROVIDER_JSON }]);
    expect(said).toEqual([
      `Det er ${platform === "telegram" ? "<b>to</b>" : "*to*"} grunner\n\n${FAILURE_SENTENCES.interrupted.en}`,
      FAILURE_SENTENCES.busy.en,
    ]);
  });
});
