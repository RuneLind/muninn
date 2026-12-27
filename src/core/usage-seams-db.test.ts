/**
 * What `/usage` counts, from the writers' side: each connector's tool payloads
 * through its own parser and the real span writer, and failed turns through
 * `processMessage`, then the report.
 *
 * The payloads are what the real runtimes sent on 2026-12-27 (Claude CLI 2.1.358,
 * the bundled Agent SDK and the Copilot runtime, each against a scripted model
 * service with a server of two tools), cut to the fields the parsers read.
 *
 * Its own `bun test` link: it calls `mock.module` on both SDKs and on the
 * embeddings (root `CLAUDE.md`, Testing).
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupTestDb } from "../test/setup-db.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { finishChunk, answerStep, startFakeUpstream, type FakeUpstream } from "../test/fake-openai-upstream.ts";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import type { ToolCall } from "../types.ts";

let sdkEvents: unknown[] = [];
let copilotEvents: unknown[] = [];
mock.module("@anthropic-ai/claude-agent-sdk", () => ({ query: () => (async function* () { yield* sdkEvents; })() }));
mock.module("@github/copilot-sdk", () => ({
  approveAll: () => ({ kind: "approved" }),
  CopilotClient: class {
    async start() {}
    async stop() {}
    async listModels() { return []; }
    async deleteSession() {}
    async createSession() {
      const handlers: ((e: unknown) => void)[] = [];
      return {
        sessionId: "s",
        on: (h: (e: unknown) => void) => { handlers.push(h); return () => {}; },
        sendAndWait: async () => { for (const e of copilotEvents) for (const h of handlers) h(e); return { data: { content: "ok" } }; },
        abort: async () => {}, disconnect: async () => {},
      };
    }
  },
}));
mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

const { getDb } = await import("../db/client.ts");
const { createThread } = await import("../db/threads.ts");
const { getToolOutcomes, getTurnsPerDay } = await import("../db/usage-report.ts");
const { Tracer } = await import("../tracing/index.ts");
const { attachToolSpans } = await import("./tool-spans.ts");
const { processMessage } = await import("./message-processor.ts");
const { StreamParser } = await import("../ai/stream-parser.ts");
const { disconnectAll } = await import("../ai/mcp-tool-caller.ts");
const claudeSdk = await import("../ai/connectors/claude-sdk.ts");
const copilotSdk = await import("../ai/connectors/copilot-sdk.ts");
const openaiCompat = await import("../ai/connectors/openai-compat.ts");
const { pairToolEvents } = await import("../dashboard/routes/factcheck-sse.ts");

setupTestDb();

const INVENTED = "sak for Ola Nordmann";
const LONG = "the backend is down. ".repeat(1000); // over the 16 KB a stored result may have
const config = { claudeModel: "m", claudeTimeoutMs: 20_000, knowledgeApiUrl: "http://127.0.0.1:1" } as unknown as Config;
let upstream: FakeUpstream;
let toolDir: string;
const bot = (name: string, over: Partial<BotConfig> = {}): BotConfig =>
  ({ name, dir: "/nonexistent", persona: "p", telegramAllowedUserIds: [], slackAllowedUserIds: [], ...over }) as BotConfig;

beforeAll(() => {
  upstream = startFakeUpstream();
  toolDir = testTempDirSync(join(tmpdir(), "usage-seams-"));
  const mcp = (sub: string) => JSON.stringify(Bun.resolveSync(`@modelcontextprotocol/sdk/${sub}`, import.meta.dir));
  writeFileSync(join(toolDir, "server.ts"), [
    `import { McpServer } from ${mcp("server/mcp.js")};`,
    `import { StdioServerTransport } from ${mcp("server/stdio.js")};`,
    `const s = new McpServer({ name: "stub", version: "1" });`,
    `s.tool("good", async () => ({ content: [{ type: "text", text: "fine" }] }));`,
    `s.tool("bad", async () => ({ isError: true, content: [{ type: "text", text: "the backend is down" }] }));`,
    `await s.connect(new StdioServerTransport());`,
  ].join("\n"));
  writeFileSync(join(toolDir, ".mcp.json"), JSON.stringify({ mcpServers: { stub: { command: process.execPath, args: [join(toolDir, "server.ts")] } } }));
});
afterAll(async () => {
  upstream.stop();
  await disconnectAll();
});

/** The Claude stream of one turn. The CLI and the Agent SDK send the same events. */
function claudeEvents(calls: [name: string, content: unknown, isError?: true][]): Record<string, unknown>[] {
  return [
    { type: "system", subtype: "init", model: "m", tools: ["Read", "mcp__stub__bad", "mcp__stub__good"], mcp_servers: [{ name: "stub", status: "connected" }] },
    { type: "assistant", message: { model: "m", content: calls.map(([name], i) => ({ type: "tool_use", id: `t${i}`, name, input: {} })) } },
    ...calls.map(([, content, isError], i) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: `t${i}`, content, ...(isError && { is_error: true }) }] } })),
    { type: "result", subtype: "success", is_error: false, result: "done" },
  ];
}
const CLAUDE_CALLS: Parameters<typeof claudeEvents>[0] = [
  ["mcp__stub__good", [{ type: "text", text: "fine" }]],
  ["mcp__stub__bad", "the backend is down\n\nThis tool's input schema was not in your prompt when you called it.", true],
  ["mcp__stub__bad", [{ type: "text", text: LONG }], true],
  ["Read", "File does not exist. Note: your current working directory is /x.", true],
  [INVENTED, `<tool_use_error>Error: No such tool available: ${INVENTED}</tool_use_error>`, true],
];

const start = (id: string, toolName: string, extra: object = {}) => ({ type: "tool.execution_start", data: { toolCallId: id, toolName, arguments: {}, ...extra } });
const done = (id: string, success: boolean, text: string) => ({
  type: "tool.execution_complete",
  data: { toolCallId: id, success, ...(success ? {} : { error: { message: text, code: "failure" } }), result: { content: text } },
});
const COPILOT_EVENTS = [
  start("c0", "stub-good", { toolTitle: "good", mcpServerName: "stub", mcpToolName: "good" }),
  start("c1", "stub-bad", { toolTitle: "bad", mcpServerName: "stub", mcpToolName: "bad" }),
  start("c2", "stub-bad", { toolTitle: "bad", mcpServerName: "stub", mcpToolName: "bad" }),
  start("c3", "view", { toolTitle: "Viewing file" }),
  start("c4", "sak_for_Ola_Nordmann"),
  done("c4", false, "Tool 'sak_for_Ola_Nordmann' does not exist. Available tools that can be called are bash, view, stub-bad, stub-good."),
  done("c3", false, "Path does not exist"),
  done("c2", false, LONG),
  done("c1", false, "MCP server 'stub': the backend is down"),
  done("c0", true, "fine"),
  { type: "subagent.started", data: { toolCallId: "s1", agentName: "verify", agentDisplayName: "Verify", agentDescription: "d" } },
  { type: "subagent.failed", data: { toolCallId: "s1", agentName: "verify", agentDisplayName: "Verify", error: "down" } },
];

async function openaiCalls(name: string): Promise<ToolCall[]> {
  const names = ["good", "bad", INVENTED];
  upstream.script(
    { chunks: [{ choices: [{ delta: { tool_calls: names.map((n, index) => ({ index, id: `o${index}`, type: "function", function: { name: n, arguments: "{}" } })) } }] }, finishChunk("tool_calls")] },
    answerStep("done"),
  );
  return (await openaiCompat.executePrompt("p", config, bot(name, { dir: toolDir, baseUrl: upstream.baseUrl }), "s")).toolCalls!;
}
function cliCalls(): ToolCall[] {
  const parser = new StreamParser(0);
  for (const e of claudeEvents(CLAUDE_CALLS)) parser.parseLine(JSON.stringify(e), 1);
  return parser.getResult().toolCalls!;
}
async function sdkCalls(): Promise<ToolCall[]> {
  process.env.ANTHROPIC_API_KEY ??= "sk-ant-fake";
  sdkEvents = claudeEvents(CLAUDE_CALLS);
  return (await claudeSdk.executePrompt("p", config, bot("b"))).toolCalls!;
}
async function copilotCalls(): Promise<ToolCall[]> {
  copilotEvents = COPILOT_EVENTS;
  return (await copilotSdk.executePrompt("p", config, bot("b"))).toolCalls!;
}

/** Stores the calls as a chat turn does, and waits for the rows. */
async function store(botName: string, calls: ToolCall[], capture: boolean): Promise<void> {
  const t = new Tracer("web_message", { botName });
  t.start("claude");
  t.end("claude");
  await attachToolSpans(t, calls, capture);
  for (let i = 0; i < 200; i++) {
    const [r] = await getDb()`SELECT count(*)::int AS n FROM traces WHERE trace_id = ${t.traceId} AND attributes ? 'toolName'`;
    if (r!.n === calls.length) return;
    await Bun.sleep(10);
  }
  throw new Error("the spans were not stored");
}
/** Per tool: calls and failed ones. */
const outcomes = async () => Object.fromEntries((await getToolOutcomes(Date.now())).tools.map((t) => [String(t.tool), [t.calls, t.failed]]));

describe("how a tool call ended, from each connector's own payload", () => {
  const claude = { "good (stub)": [1, 0], "bad (stub)": [2, 2], Read: [1, 1], null: [1, 1] };
  const cases: [string, () => ToolCall[] | Promise<ToolCall[]>, Record<string, number[]>][] = [
    ["claude-cli", cliCalls, claude],
    ["claude-sdk", sdkCalls, claude],
    ["copilot-sdk", copilotCalls, { "stub-good": [1, 0], "stub-bad": [2, 2], view: [1, 1], Verify: [1, 1], null: [1, 1] }],
    ["openai-compat", () => openaiCalls("seams"), { good: [1, 0], bad: [1, 1], null: [1, 1] }],
  ];
  for (const [name, calls, expected] of cases) {
    // Without stored results the stamps are all there is.
    test.each([true, false])(`${name}, results stored: %p`, async (capture) => {
      await store("bot1", await calls(), capture);
      expect(await outcomes()).toEqual(expected as never);
    });
  }

  test("calls rebuilt from the progress events of a run that died keep how they ended", async () => {
    const events: { event: never; atMs: number }[] = [];
    const parser = new StreamParser(0, (event) => { if (event.type === "tool_start" || event.type === "tool_end") events.push({ event: event as never, atMs: 1 }); });
    const [init, ask, ...rest] = claudeEvents(CLAUDE_CALLS);
    for (const e of [init, ask, ...rest.slice(0, 2)]) parser.parseLine(JSON.stringify(e), 1);
    await store("bot1", pairToolEvents(events, 0, 2), true);
    // The second `bad`, `Read` and the invented one never ended; `Read` was never confirmed.
    expect(await outcomes()).toEqual({ "good (stub)": [1, 0], "bad (stub)": [2, 2], null: [2, 2] });
  });
});

describe("whose turn failed, through processMessage", () => {
  const DOWN = { status: 400, body: "{}" };
  const seen = async () => (await getTurnsPerDay(Date.now(), 1)).days.map((d) => [d.turns, d.failed])[0];
  const turn = async (threadId: string, who: "person" | "peer" | "auto", ok: boolean) => {
    upstream.script(ok ? answerStep("an answer") : DOWN);
    if (who === "peer") await getDb()`INSERT INTO messages (user_id, bot_name, role, content, thread_id) VALUES ('u1', 'seams', 'peer', 'x', ${threadId})`;
    const tracer = who === "person" ? undefined : new Tracer(who === "peer" ? "hivemind_autorespond" : "devloop_autostep", { botName: "seams", userId: "u1" });
    await processMessage({
      text: "Q", userId: "u1", username: who === "peer" ? "a-peer" : "Name", platform: "web", config, threadId, tracer,
      botConfig: bot("seams", { connector: "openai-compat", baseUrl: upstream.baseUrl, model: "m", toolsDisabled: true }),
      say: async () => {}, skipExtractions: true, skipUserSave: who !== "person",
    });
    tracer?.finish("ok");
    await Bun.sleep(50); // the spans are written without waiting
  };
  /** The same count while the traces are there, and with them deleted. */
  const both = async () => {
    const kept = await seen();
    expect((await getDb()`DELETE FROM traces`).count).toBeGreaterThan(0);
    return [kept, await seen()];
  };
  const thread = async () => (await createThread("u1", "seams", "a")).id;

  test("a person's failed turn counts; one a peer or muninn itself started does not", async () => {
    const id = await thread();
    await turn(id, "auto", false); // no question in the thread at all
    await turn(id, "person", false);
    await turn(id, "person", true);
    await turn(id, "peer", false); // after an answered question
    await turn(id, "auto", false);
    expect(await both()).toEqual([[2, 1], [2, 1]]);
  });

  test("a peer's message between a question and its failure does not hide it", async () => {
    const id = await thread();
    await turn(id, "person", false);
    await getDb()`INSERT INTO messages (user_id, bot_name, role, content, thread_id, created_at)
      SELECT 'u1', 'seams', 'peer', 'x', ${id}, min(created_at) + interval '1 millisecond' FROM messages WHERE thread_id = ${id}`;
    expect(await both()).toEqual([[1, 1], [1, 1]]);
  });
});
