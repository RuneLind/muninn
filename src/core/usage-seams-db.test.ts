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
/** The Copilot session's own tool list: SDK 1.0.34's, with the stub's two tools. */
const COPILOT_TOOLS = ["bash", "read_bash", "stop_bash", "list_bash", "view", "create", "edit", "web_fetch", "semantic_code_search", "skill", "run_dynamic_workflow", "dynamic_workflows_manage", "sql", "read_agent", "list_agents", "write_agent", "grep", "glob", "task", "stub-bad", "stub-good"];
let copilotList = async (): Promise<{ tools: { name: string }[] | null }> => ({ tools: COPILOT_TOOLS.map((name) => ({ name })) });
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
        rpc: { tools: { getCurrentMetadata: () => copilotList() } },
        // The real runtime calls the model after the list is updated, so the answer to a read is there before a call.
        sendAndWait: async () => {
          for (const e of copilotEvents) { for (const h of handlers) h(e); if ((e as { type: string }).type === "session.tools_updated") await Bun.sleep(1); }
          return { data: { content: "ok" } };
        },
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
    `s.tool("nothing", async () => ({ content: [] }));`,
    `await s.connect(new StdioServerTransport());`,
  ].join("\n"));
  writeFileSync(join(toolDir, ".mcp.json"), JSON.stringify({ mcpServers: { stub: { command: process.execPath, args: [join(toolDir, "server.ts")] } } }));
});
afterAll(async () => {
  upstream.stop();
  await disconnectAll();
});

/** The Claude stream of one turn. The CLI and the Agent SDK send the same events. */
function claudeEvents(calls: [name: string, content: unknown, isError?: true][], tools = ["Read", "mcp__stub__bad", "mcp__stub__good"]): Record<string, unknown>[] {
  return [
    { type: "system", subtype: "init", model: "m", tools, mcp_servers: [{ name: "stub", status: "connected" }] },
    { type: "assistant", message: { model: "m", content: calls.map(([name], i) => ({ type: "tool_use", id: `t${i}`, name, input: {} })) } },
    ...calls.map(([, content, isError], i) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: `t${i}`, content, ...(isError && { is_error: true }) }] } })),
    { type: "result", subtype: "success", is_error: false, result: "done" },
  ];
}
type ClaudeCalls = Parameters<typeof claudeEvents>[0];
const CLAUDE_CALLS: ClaudeCalls = [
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
const TOOLS_UPDATED = { type: "session.tools_updated", data: { model: "m" } };
const COPILOT_EVENTS = [
  TOOLS_UPDATED,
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

async function openaiCalls(name: string, names = ["good", "bad", INVENTED]): Promise<ToolCall[]> {
  upstream.script(
    { chunks: [{ choices: [{ delta: { tool_calls: names.map((n, index) => ({ index, id: `o${index}`, type: "function", function: { name: n, arguments: "{}" } })) } }] }, finishChunk("tool_calls")] },
    answerStep("done"),
  );
  return (await openaiCompat.executePrompt("p", config, bot(name, { dir: toolDir, baseUrl: upstream.baseUrl }), "s")).toolCalls!;
}
function cliCalls(calls = CLAUDE_CALLS, tools?: string[]): ToolCall[] {
  const parser = new StreamParser(0);
  for (const e of claudeEvents(calls, tools)) parser.parseLine(JSON.stringify(e), 1);
  return parser.getResult().toolCalls!;
}
async function sdkCalls(calls = CLAUDE_CALLS, tools?: string[]): Promise<ToolCall[]> {
  process.env.ANTHROPIC_API_KEY ??= "sk-ant-fake";
  sdkEvents = claudeEvents(calls, tools);
  return (await claudeSdk.executePrompt("p", config, bot("b"))).toolCalls!;
}
async function copilotCalls(events: unknown[] = COPILOT_EVENTS): Promise<ToolCall[]> {
  copilotEvents = events;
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
    ["claude-cli", () => cliCalls(), claude],
    ["claude-sdk", () => sdkCalls(), claude],
    ["copilot-sdk", () => copilotCalls(), { "stub-good": [1, 0], "stub-bad": [2, 2], view: [1, 1], Verify: [1, 1], null: [1, 1] }],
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

describe("a tool the run was given is named, whatever its runtime calls it", () => {
  const down = "it went wrong";
  const failed = (names: string[]) => names.flatMap((name, i) => [start(`c${i}`, name), done(`c${i}`, false, down)]);
  // The runtime puts neither a server nor a title on a call to these (SDK 1.0.34).
  const OWN = ["task", "skill", "sql", "read_agent", "list_agents", "write_agent"];

  test("copilot-sdk: its own tools, from the session's list", async () => {
    await store("bot1", await copilotCalls([TOOLS_UPDATED, ...failed([...OWN, "sak_for_Ola_Nordmann"])]), true);
    expect(await outcomes()).toEqual({ ...Object.fromEntries(OWN.map((n) => [n, [1, 1]])), null: [1, 1] });
  });

  test("copilot-sdk: a tool that a later update adds or takes away has been the run's", async () => {
    const list = copilotList;
    let tools = ["sql"];
    copilotList = async () => ({ tools: tools.splice(0, 1, "task").map((name) => ({ name })) });
    try {
      const calls = await copilotCalls([TOOLS_UPDATED, ...failed(["sql"]), TOOLS_UPDATED, ...failed(["sql", "task", "skill"])]);
      expect(calls.map((c) => [c.name, c.offered])).toEqual([["sql", true], ["sql", true], ["task", true], ["skill", false]]);
    } finally { copilotList = list; }
  });

  test("copilot-sdk: with no list the run goes on, and a call with a title is still known", async () => {
    const list = copilotList;
    try {
      for (const none of [async () => { throw new Error("no such method"); }, async () => ({ tools: null })]) {
        copilotList = none;
        const calls = await copilotCalls([TOOLS_UPDATED, ...failed(["sql"]), start("t", "view", { toolTitle: "Viewing file" }), done("t", false, down)]);
        expect(calls.map((c) => [c.name, c.offered])).toEqual([["sql", undefined], ["view", true]]);
      }
    } finally { copilotList = list; }
  });

  // Measured on CLI 2.1.358 and the Agent SDK's 2.1.352: `init` lists `Task`, and the model is offered `Agent`.
  for (const [name, run] of [["claude-cli", cliCalls], ["claude-sdk", sdkCalls]] as const) {
    test.each([["Task", "Agent"], ["Agent", "Task"]])(`${name}: init lists %p, the call is %p`, async (listed, called) => {
      const calls = async (init: string) => (await run([[called, down, true], [INVENTED, down, true]], [init, "Read"])).map((c) => c.offered);
      expect([await calls(listed), await calls("Bash")]).toEqual([[true, false], [false, false]]);
    });
  }
});

/** What a tool of huginn, yggdrasil, muninn or the fag wiki answers when it has nothing: tool, words, where they are written. */
const NOTHING: [tool: string, said: string, source: string][] = [
  ["search_knowledge", "No results found for 'kai 4' (low confidence).\n\n*No confident match — try: broader query: \"kai\"*", "huginn knowledge_api_mcp_adapter.py:165"],
  ["list_collections", "No collections loaded.", "huginn knowledge_api_mcp_adapter.py:231"],
  ["list_tags", "No tag data available.", "huginn knowledge_api_mcp_adapter.py:311"],
  ["list_tags", "**harbour**: no tags\n**piers**: no tags", "huginn mcp_adapter/formatting.py:187"],
  ["get_graph_node", "Node 'issue:X-1' not found in graph.", "huginn knowledge_api_mcp_adapter.py:97"],
  ["get_graph_subtree", "Node 'epic:X-1' not found in graph.", "huginn knowledge_api_mcp_adapter.py:97"],
  ["search_harbour", '{\n  "results": [],\n  "bestScore": 0.0,\n  "reranked": true,\n  "noConfidentResults": true\n}', "huginn main/core/search_response_formatter.py:367"],
  ["search_my-harbour-notes", '{\n  "results": [],\n  "bestScore": 0.0,\n  "reranked": false,\n  "retryHints": {\n    "broaderQuery": "kai"\n  }\n}', "the same; the name: huginn multi_collection_search_mcp_adapter.py:66"],
  ["symbol_context", "No symbol found matching: a.B.c", "yggdrasil src/mcp/server.ts:250"],
  ["impact", "No symbol found matching: a.B.c", "yggdrasil src/mcp/server.ts:229"],
  ["search_pattern", "No matches found for pattern: x.*y", "yggdrasil src/mcp/server.ts:670"],
  ["search_pattern", "No indexed repositories found", "yggdrasil src/mcp/server.ts:560"],
  ["list_files", 'No files found in repo "harbour" with the given filters', "yggdrasil src/mcp/server.ts:706"],
  ["search", "[]", "yggdrasil src/mcp/server.ts:352"],
  ["wiki_grep", 'No tracked file in "harbour" has a line matching "x".', "muninn src/research/wiki-tools.ts:76"],
  ["wiki_history", 'No commit in "harbour" added or removed "x".', "muninn src/research/wiki-tools.ts:119"],
  ["wiki_read", 'plans/kai.md (wiki "harbour") is empty: it has no lines.', "muninn src/research/wiki-tools.ts:100"],
  ["wiki_read", "plans/kai.md has 3 line(s); offset 9 is past its end.", "muninn src/research/wiki-tools.ts:101"],
  ["research_knowledge", "# Research summary\n\n1. kai 4\n\nNo results across 1 sub-question.", "muninn src/ai/research-knowledge.ts:335"],
  ["list_peers", "No peers found (scope: namespace, joined namespaces=ns).", "muninn src/hivemind/mcp-server.ts:305"],
  ["ask_peer", "[timed out] No reply within 5 s.", "muninn src/hivemind/mcp-server.ts:358"],
  ["search_tools", "No tools available. No Serena code analysis servers are currently running.", "muninn src/serena/tool-proxy.ts:296"],
  ["fagwiki_sok", "Ingen treff for «kai 4» i fagwikien.", "the fag wiki tool's search"],
];
/** huginn's failures, which it returns as ordinary text (knowledge_api_mcp_adapter.py:94-101, :133, :155-159, :179). */
const HUGINN_DOWN = [
  "Knowledge API server is not running at http://localhost:8321. Start it with: uv run knowledge_api_server.py --collections <name>",
  'API returned 500: {"detail":"x"}', "API returned 502: " + "<p>bad gateway</p>\n".repeat(1000), "Error calling Knowledge API: timed out",
  "Knowledge graph not loaded on the server.", "Collection 'x' is not available. Available: harbour",
];
const UNAVAILABLE = "**Knowledge search is UNAVAILABLE — this is NOT an empty corpus.**\n\nAll 1 sub-search failed — see above.";
const HUGINN_TOOLS = ["search_knowledge", "get_document", "get_notion_page", "list_collections", "list_tags", "get_graph_node", "get_graph_subtree"];

describe("what a result says", () => {
  const block = (text: string) => [{ type: "text", text }];
  const sums = async () => (await getToolOutcomes(Date.now(), 7, 1000)).tools.reduce(([c, f, e, u], t) => [c! + t.calls, f! + t.failed, e! + t.empty, u! + t.unknown], [0, 0, 0, 0]);
  /** One answer of one tool, by the name and in the shape each connector has it. */
  const connectors: [string, (list: [tool: string, said: string][]) => ToolCall[] | Promise<ToolCall[]>][] = [
    ["claude-cli", (l) => cliCalls(l.map(([t, said]) => [`mcp__some_server__${t}`, block(said)]))],
    ["claude-sdk", (l) => sdkCalls(l.map(([t, said]) => [`mcp__some_server__${t}`, block(said)]))],
    ["copilot-sdk", (l) => copilotCalls(l.flatMap(([t, said], i) => [start(`c${i}`, `some-server-${t}`, { mcpServerName: "some-server" }), done(`c${i}`, true, said)]))],
  ];
  /** The answers that are not read as `expected`: calls, failed, empty, unknown. Each has a bot of its own. */
  const misread = async (calls: (typeof connectors)[number][1], list: [tool: string, said: string][], expected: number[]) => {
    const made: ToolCall[][] = [];
    for (const answer of list) made.push(await calls([answer]));
    for (let i = 0; i < made.length; i += 20) await Promise.all(made.slice(i, i + 20).map((c, j) => store(String(i + j), c, true)));
    const read = new Map((await getToolOutcomes(Date.now(), 7, 1000)).tools.map((t) => [t.botName, String([t.calls, t.failed, t.empty, t.unknown])]));
    return list.filter((_, i) => read.get(String(i)) !== String(expected)).map(([tool, said]) => `${tool}: ${said.slice(0, 90)}`);
  };

  for (const [name, calls] of connectors) {
    test(`${name}: every tool's own words for nothing are an empty result`, async () => {
      expect(await misread(calls, NOTHING.map(([t, said]) => [t, said]), [1, 0, 1, 0])).toEqual([]);
    });
    test(`${name}: huginn's failures and a search that reached nothing are failed calls`, async () => {
      const list = HUGINN_TOOLS.flatMap((t) => HUGINN_DOWN.map((said): [string, string] => [t, said]));
      expect(await misread(calls, [...list, ["research_knowledge", `# Research summary\n\n1. kai 4\n\n${UNAVAILABLE}`]], [1, 1, 0, 0])).toEqual([]);
    });
    test(`${name}: a document that quotes one of those sentences is an answer`, async () => {
      const quoted = [...NOTHING.map(([, said]) => said), ...HUGINN_DOWN, UNAVAILABLE, "(mcp__other__tool completed with no output)"].filter((said) => !/^(\[\]|\{)/.test(said));
      const list = quoted.flatMap((said): [string, string][] => [
        ["read_page", said], ["read_page", `${said}\nThat is what the log said.`], // line 1, as a tool without a heading gives it
        ["get_document", `# Harbour notes\n\n${said}`], ["get_document", `# Harbour notes\n${said}\nThat is what the log said.`],
        ["search_knowledge", `## Harbour notes (80.0% relevant)\n\n${said}`], ["search_harbour", `## Harbour notes\n${said}`],
        ["wiki_read", `notes.md (wiki "harbour"), lines 1–2 of 2:\n1  x\n2  ${said}`], ["list_files", `{"files":["a"]}\n${said}`],
        ["research_knowledge", `# Research summary\n\n1. kai 4\n\n## Results (1 unique documents)\n\n### [harbour] Notes\nrelevance: 0.800\n\n${said}\n`],
      ]);
      const named = NOTHING.map(([t, said]): [string, string] => ["read_page", `${t}\n${said}`]); // the tool's name on the line before
      const json: [string, string][] = [["search_harbour", '{\n  "results": [],\n  "graph_answer": "Kai 4 is a pier"\n}'], ["read_page", '{\n  "results": [],\n  "title": "Kai 4"\n}'],
        ["save_note", '{"title":"Kai 4","tags":[]}'], ["list_tags", "**harbour**: no tags\n**piers** (1 tags):\n  kai: 2 docs"]];
      expect(await misread(calls, [...list, ...named, ...json], [1, 0, 0, 0])).toEqual([]);
    });
  }

  test("the search that names pages though the whole text has no hit is an answer", async () => {
    await store("bot1", cliCalls([["mcp__wiki__fagwiki_sok", block("Ingen treff for hele teksten «lang kai». Sider med flest av ordene «lang»:\n\nEn side")]]), true);
    expect(await sums()).toEqual([1, 0, 0, 0]);
  });

  // The real CLI and Agent SDK write «(<tool> completed with no output)» for a result without text (2.1.358).
  const none = (t: string, content?: unknown): ClaudeCalls[number] => [t, content];
  const claudeNone: ClaudeCalls = [none("mcp__stub__good", []), none("mcp__stub__good", block("")), none("mcp__stub__good", "(mcp__stub__good completed with no output)")];
  const cases: [string, () => ToolCall[] | Promise<ToolCall[]>, number][] = [
    ["claude-cli", () => cliCalls(claudeNone), 3],
    ["claude-sdk", () => sdkCalls([none("mcp__stub__good"), none("mcp__stub__good", null), ...claudeNone]), 5],
    ["copilot-sdk", () => copilotCalls([start("c0", "stub-good", { mcpServerName: "stub" }), { type: "tool.execution_complete", data: { toolCallId: "c0", success: true } }, start("c1", "stub-good", { mcpServerName: "stub" }), done("c1", true, "")]), 2],
    ["openai-compat", () => openaiCalls("seams", ["nothing"]), 1],
  ];
  for (const [name, calls, n] of cases) {
    test(`${name}: a call that returned nothing is empty; with results not stored nobody knows`, async () => {
      await store("bot1", await calls(), true);
      expect(await sums()).toEqual([n, 0, n, 0]);
      await getDb()`DELETE FROM traces`;
      await store("bot1", await calls(), false);
      expect(await sums()).toEqual([n, 0, 0, n]);
    });
  }

  test("a subagent's result is not in its span, so nobody knows", async () => {
    await store("bot1", await copilotCalls([{ type: "subagent.started", data: { toolCallId: "s1", agentName: "verify", agentDisplayName: "Verify", agentDescription: "d" } }, { type: "subagent.completed", data: { toolCallId: "s1", agentName: "verify", agentDisplayName: "Verify" } }]), true);
    expect(await sums()).toEqual([1, 0, 0, 1]);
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
