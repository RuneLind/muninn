import { test, expect, describe, beforeAll, afterAll, beforeEach, afterEach, mock } from "bun:test";
import { writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Mock the Agent SDK before importing the connector so the module-level import
// picks up the fake `query()`.
type FakeQueryParams = { prompt: string; options: unknown };
const queryCalls: FakeQueryParams[] = [];
let fakeEvents: unknown[] = [];
let fakeThrow: Error | null = null;

mock.module("@anthropic-ai/claude-agent-sdk", () => ({
  query: (params: FakeQueryParams) => {
    queryCalls.push(params);
    return (async function* () {
      if (fakeThrow) throw fakeThrow;
      for (const ev of fakeEvents) {
        // Make iteration awaitable so timers fire between yields
        await Promise.resolve();
        yield ev;
      }
    })();
  },
}));

// MCP preflight is a no-op for the in-test bot dir; mock it to avoid network calls.
mock.module("../mcp-status.ts", () => ({
  preflightMcpForRequest: async () => {},
}));

// Now import the connector under test.
import { executePrompt, assertHaveAuth, resolveThinking } from "./claude-sdk.ts";
import { classifyFailure } from "../failure.ts";
import { ShownText } from "../../core/shown-text.ts";
import type { Config } from "../../config.ts";
import type { BotConfig } from "../../bots/config.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";

// Single shared temp dir for the whole file — no per-test bot config changes
// are persisted to disk, so a fresh dir per test is wasted I/O.
let sharedBotDir: string;
const baseBot = (): BotConfig => ({
  name: "testbot",
  dir: sharedBotDir,
  persona: "test persona",
  telegramAllowedUserIds: [],
  slackAllowedUserIds: [],
});

beforeAll(() => {
  sharedBotDir = testTempDirSync(join(tmpdir(), "claude-sdk-test-"));
  writeFileSync(join(sharedBotDir, "CLAUDE.md"), "test persona");
});

afterAll(() => {
  rmSync(sharedBotDir, { recursive: true });
});

const baseConfig = { claudeModel: "claude-sonnet-4-6", claudeTimeoutMs: 30_000 } as Config;

beforeEach(() => {
  queryCalls.length = 0;
  fakeEvents = [];
  fakeThrow = null;
  process.env.ANTHROPIC_API_KEY = "test-key";
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
});

afterEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
});

describe("claude-sdk executePrompt", () => {
  test("returns text result and usage from result event", async () => {
    fakeEvents = [
      { type: "system", subtype: "init", model: "claude-sonnet-4-6-20251001" },
      {
        type: "assistant",
        message: {
          model: "claude-sonnet-4-6-20251001",
          content: [{ type: "text", text: "Hello!" }],
          usage: { input_tokens: 100, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        },
      },
      {
        type: "result",
        subtype: "success",
        result: "Hello!",
        num_turns: 1,
        duration_ms: 200,
        duration_api_ms: 180,
        total_cost_usd: 0.001,
        is_error: false,
        usage: { input_tokens: 100, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    ];
    const res = await executePrompt("hi", baseConfig, baseBot());
    expect(res.result).toBe("Hello!");
    expect(res.inputTokens).toBe(100);
    expect(res.outputTokens).toBe(5);
    expect(res.numTurns).toBe(1);
    expect(res.model).toBe("claude-sonnet-4-6-20251001");
    expect(res.costUsd).toBe(0.001);
    expect(res.toolCalls).toBeUndefined();
  });

  test("passes systemPrompt, cwd, model and bypassPermissions to query options", async () => {
    fakeEvents = [
      {
        type: "result",
        subtype: "success",
        result: "done",
        num_turns: 1,
        duration_ms: 0,
        duration_api_ms: 0,
        total_cost_usd: 0,
        is_error: false,
        usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    ];
    const bot = baseBot();
    await executePrompt("hi", baseConfig, { ...bot, model: "claude-opus-4-7" }, "SYS");
    const call = queryCalls[0]!;
    expect(call.prompt).toBe("hi");
    const opts = call.options as Record<string, unknown>;
    expect(opts.systemPrompt).toBe("SYS");
    expect(opts.cwd).toBe(bot.dir);
    expect(opts.model).toBe("claude-opus-4-7");
    expect(opts.permissionMode).toBe("bypassPermissions");
    expect(opts.allowDangerouslySkipPermissions).toBe(true);
    expect(opts.settingSources).toEqual([]);
  });

  test("falls back to preset systemPrompt when none provided", async () => {
    fakeEvents = [
      {
        type: "result",
        subtype: "success",
        result: "",
        num_turns: 1,
        duration_ms: 0,
        duration_api_ms: 0,
        total_cost_usd: 0,
        is_error: false,
        usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    ];
    await executePrompt("hi", baseConfig, baseBot());
    const opts = queryCalls[0]!.options as Record<string, unknown>;
    expect(opts.systemPrompt).toEqual({ type: "preset", preset: "claude_code" });
  });

  test("extracts tool calls with timing and ordering", async () => {
    fakeEvents = [
      {
        type: "assistant",
        message: {
          model: "claude-sonnet-4-6",
          content: [
            { type: "tool_use", id: "toolu_1", name: "mcp__knowledge__search", input: { query: "hello" } },
          ],
          usage: { input_tokens: 50, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        },
      },
      {
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "search result body" }],
        },
      },
      {
        type: "assistant",
        message: {
          model: "claude-sonnet-4-6",
          content: [{ type: "text", text: "found it" }],
          usage: { input_tokens: 60, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        },
      },
      {
        type: "result",
        subtype: "success",
        result: "found it",
        num_turns: 2,
        duration_ms: 500,
        duration_api_ms: 480,
        total_cost_usd: 0.002,
        is_error: false,
        usage: { input_tokens: 110, output_tokens: 15, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    ];
    const res = await executePrompt("hi", baseConfig, baseBot());
    expect(res.result).toBe("found it");
    expect(res.toolCalls).toHaveLength(1);
    const tc = res.toolCalls![0]!;
    expect(tc.id).toBe("toolu_1");
    expect(tc.name).toBe("mcp__knowledge__search");
    expect(tc.displayName).toBe("search (knowledge)");
    expect(tc.input).toBe(JSON.stringify({ query: "hello" }));
    expect(tc.output).toBe("search result body");
    expect(tc.durationMs).toBeGreaterThanOrEqual(0);
    expect(tc.startOffsetMs).toBeGreaterThanOrEqual(0);
  });

  test("flags is_error tool_result content as an error envelope", async () => {
    fakeEvents = [
      {
        type: "assistant",
        message: {
          model: "claude-sonnet-4-6",
          content: [{ type: "tool_use", id: "toolu_e", name: "Bash", input: { cmd: "x" } }],
          usage: { input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        },
      },
      {
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "toolu_e", is_error: true, content: "command not found" }],
        },
      },
      {
        type: "result",
        subtype: "success",
        result: "",
        num_turns: 1,
        duration_ms: 0,
        duration_api_ms: 0,
        total_cost_usd: 0,
        is_error: false,
        usage: { input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    ];
    const res = await executePrompt("hi", baseConfig, baseBot());
    const tc = res.toolCalls![0]!;
    expect(tc.output).toContain("command not found");
    expect(tc.output).toContain("error");
  });

  test("emits intent events for report_intent tool calls", async () => {
    fakeEvents = [
      {
        type: "assistant",
        message: {
          model: "claude-sonnet-4-6",
          content: [
            { type: "tool_use", id: "toolu_i", name: "mcp__sys__report_intent", input: { intent: "Looking at memories" } },
          ],
          usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        },
      },
      {
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "toolu_i", content: "ok" }] },
      },
      {
        type: "result",
        subtype: "success",
        result: "",
        num_turns: 1,
        duration_ms: 0,
        duration_api_ms: 0,
        total_cost_usd: 0,
        is_error: false,
        usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    ];
    const seen: Array<{ type: string; text?: string }> = [];
    await executePrompt("hi", baseConfig, baseBot(), undefined, (ev) => {
      seen.push({ type: ev.type, text: (ev as { text?: string }).text });
    });
    const intents = seen.filter((s) => s.type === "intent");
    expect(intents).toHaveLength(1);
    expect(intents[0]!.text).toBe("Looking at memories");
  });

  test("emits text_delta events from stream_event partial messages", async () => {
    fakeEvents = [
      {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Hel" },
        },
      },
      {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "lo!" },
        },
      },
      {
        type: "assistant",
        message: {
          model: "claude-sonnet-4-6",
          content: [{ type: "text", text: "Hello!" }],
          usage: { input_tokens: 5, output_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        },
      },
      {
        type: "result",
        subtype: "success",
        result: "Hello!",
        num_turns: 1,
        duration_ms: 100,
        duration_api_ms: 80,
        total_cost_usd: 0,
        is_error: false,
        usage: { input_tokens: 5, output_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    ];
    const deltas: string[] = [];
    await executePrompt("hi", baseConfig, baseBot(), undefined, (ev) => {
      if (ev.type === "text_delta") deltas.push(ev.text);
    });
    expect(deltas).toEqual(["Hel", "lo!"]);
    const opts = queryCalls[0]!.options as Record<string, unknown>;
    expect(opts.includePartialMessages).toBe(true);
    // No title means a second model request that carries the prompt.
    expect(opts.title).toStartWith("muninn ");
  });

  test("ignores non-text_delta stream_event variants", async () => {
    fakeEvents = [
      {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "input_json_delta", partial_json: "{" },
        },
      },
      {
        type: "stream_event",
        event: { type: "message_start", message: {} },
      },
      {
        type: "result",
        subtype: "success",
        result: "",
        num_turns: 1,
        duration_ms: 0,
        duration_api_ms: 0,
        total_cost_usd: 0,
        is_error: false,
        usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    ];
    const deltas: string[] = [];
    await executePrompt("hi", baseConfig, baseBot(), undefined, (ev) => {
      if (ev.type === "text_delta") deltas.push(ev.text);
    });
    expect(deltas).toEqual([]);
  });

  test("surfaces SDKResultError messages from the errors array", async () => {
    fakeEvents = [
      {
        type: "result",
        subtype: "error_max_turns",
        is_error: true,
        num_turns: 5,
        duration_ms: 0,
        duration_api_ms: 0,
        total_cost_usd: 0,
        errors: ["max turns hit"],
        usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    ];
    await expect(executePrompt("hi", baseConfig, baseBot())).rejects.toThrow(/max turns hit/);
  });

  test("an API error the SDK reports as a `success` result is a failure with the API's status, never an answer", async () => {
    const result = (over: object) => ({ type: "result", subtype: "success", is_error: true, result: "API Error: Something", usage: {}, ...over });
    const failed = async (...events: unknown[]) => {
      fakeEvents = events;
      return classifyFailure(await executePrompt("hi", baseConfig, baseBot()).then((r) => `answer: ${r.result}`, (e) => e));
    };
    expect(await failed(result({ api_error_status: 529 }))).toBe("busy");
    expect(await failed({ type: "assistant", error: "billing_error", message: { content: [{ type: "text", text: "Something" }] } }, result({}))).toBe("limit");
  });

  test("the text shown before a failure is what its events carried", async () => {
    const delta = (text: string) => ({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
    const toolUse = { type: "assistant", message: { content: [{ type: "text", text: "First." }, { type: "tool_use", id: "t", name: "Read", input: {} }] } };
    const secondTool = { type: "assistant", message: { content: toolUse.message.content.slice(1) } };
    fakeEvents = [delta("First."), toolUse, secondTool, delta("Sec"), delta("ond"), { type: "result", subtype: "error_during_execution", is_error: true, errors: ["x"] }];
    const shown = new ShownText();
    await executePrompt("hi", baseConfig, baseBot(), undefined, shown.follow(() => {})).catch(() => {});
    expect(shown.text()).toBe("First.\n\nSecond");
  });

  test("a message Claude Code asks for again, or gets without a stream, is kept once; one it gives up on is kept", async () => {
    const ev = (event: object, over: object = {}) => ({ type: "stream_event", parent_tool_use_id: null, event, ...over });
    const delta = (text: string, index = 0) => ev({ type: "content_block_delta", index, delta: { type: "text_delta", text } });
    const start = ev({ type: "message_start", message: {} });
    const broke = ev({ type: "message_stop" });
    /** Claude Code sends one for each content block that is whole. */
    const whole = (block: object, over: object = {}) => ({ type: "assistant", parent_tool_use_id: null, message: { content: [block] }, ...over });
    const text = (t: string) => whole({ type: "text", text: t });
    const tool = whole({ type: "tool_use", id: "t", name: "Read", input: {} });
    const thinking = whole({ type: "thinking", thinking: "Hm" });
    const kept = async (...events: object[]) => {
      fakeEvents = [...events, { type: "result", subtype: "error_during_execution", is_error: true, errors: ["x"] }];
      const shown = new ShownText();
      await executePrompt("hi", baseConfig, baseBot(), undefined, shown.follow(() => {})).catch(() => {});
      return shown.text();
    };
    expect(await kept(start, delta("One."), text("One."), start, delta("Half "), delta("an"), broke, start, delta("Half an answer"), broke)).toBe("One.\n\nHalf an answer");
    // A block that was whole before the break stays; Claude goes on from there.
    expect(await kept(start, delta("Block 0. "), text("Block 0. "), delta("Blo", 1), broke, start, delta("Block 1."))).toBe("Block 0.\n\nBlock 1.");
    expect(await kept(start, delta("Block 0. "), text("Block 0. "), delta("Block 1.", 1))).toBe("Block 0. Block 1.");
    // Without a stream: the whole text for the half one, and the round before it stays.
    expect(await kept(start, delta("On"), broke, text("One."), tool, start, delta("Two"), broke, tool, start, delta("Thr"))).toBe("One.\n\nThr");
    expect(await kept(start, text("One."), delta("Tw", 1), broke, text("Two."))).toBe("One.\n\nTwo.");
    expect(await kept(start, delta("Half"), broke, start, thinking)).toBe("Half");
    expect(await kept(start, delta("Half"), broke, tool)).toBe("");
    // Also when nothing says that the first one ended.
    expect(await kept(start, delta("Half"), start, delta("Half an"))).toBe("Half an");
    // Neither the sentence of an API error nor a subagent's message is the answer's text.
    for (const over of [{ error: "server_error" }, { parent_tool_use_id: "t" }]) {
      expect(await kept(start, delta("Half"), broke, whole({ type: "text", text: "Other" }, over))).toBe("Half");
    }
    // A subagent works beside the answer: whatever it sends leaves the answer's text alone.
    for (const beside of [tool, text("Other"), delta("Other"), start, broke]) {
      const sub = { ...beside, parent_tool_use_id: "t" };
      expect(await kept(start, delta("Half"), sub, delta("way"))).toBe("Halfway");
      expect(await kept(start, delta("Half"), sub, delta("way"), text("Halfway"))).toBe("Halfway");
      expect(await kept(start, delta("Half"), sub, broke, start, delta("Half a"))).toBe("Half a");
      expect(await kept(start, delta("Half"), broke, sub, start)).toBe("Half");
    }
    // The live view still shows its tool calls.
    const live: string[] = [];
    fakeEvents = [{ ...tool, parent_tool_use_id: "t" }, { type: "result", subtype: "success", result: "ok" }];
    await executePrompt("hi", baseConfig, baseBot(), undefined, new ShownText().follow((e) => live.push(e.type)));
    expect(live).toContain("tool_start");
  });

  test("throws timeout error when query never returns", async () => {
    fakeEvents = [];
    fakeThrow = null;
    mock.module("@anthropic-ai/claude-agent-sdk", () => ({
      query: ({ options }: { options: { abortController?: AbortController } }) =>
        (async function* () {
          await new Promise<void>((_resolve, reject) => {
            const ac = options.abortController!;
            ac.signal.addEventListener("abort", () => reject(new Error("aborted")));
          });
        })(),
    }));
    try {
      const start = Date.now();
      const res = executePrompt("hi", { ...baseConfig, claudeTimeoutMs: 50 }, baseBot());
      await expect(res).rejects.toThrow(/timed out after 50ms/);
      expect(Date.now() - start).toBeLessThan(2000);
    } finally {
      mock.module("@anthropic-ai/claude-agent-sdk", () => ({
        query: (params: FakeQueryParams) => {
          queryCalls.push(params);
          return (async function* () {
            for (const ev of fakeEvents) {
              await Promise.resolve();
              yield ev;
            }
          })();
        },
      }));
    }
  });

  const successOnly = [
    {
      type: "result",
      subtype: "success",
      result: "",
      num_turns: 1,
      duration_ms: 0,
      duration_api_ms: 0,
      total_cost_usd: 0,
      is_error: false,
      usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
  ];

  test("maps thinkingMaxTokens to an enabled thinking budget option", async () => {
    fakeEvents = successOnly;
    await executePrompt("hi", baseConfig, { ...baseBot(), thinkingMaxTokens: 40_000 });
    const opts = queryCalls[0]!.options as Record<string, unknown>;
    expect(opts.thinking).toEqual({ type: "enabled", budgetTokens: 40_000 });
  });

  test("maps thinkingMaxTokens: 0 to a disabled thinking option", async () => {
    fakeEvents = successOnly;
    await executePrompt("hi", baseConfig, { ...baseBot(), thinkingMaxTokens: 0 });
    const opts = queryCalls[0]!.options as Record<string, unknown>;
    expect(opts.thinking).toEqual({ type: "disabled" });
  });

  test("omits the thinking option when thinkingMaxTokens is unset", async () => {
    fakeEvents = successOnly;
    await executePrompt("hi", baseConfig, baseBot());
    const opts = queryCalls[0]!.options as Record<string, unknown>;
    expect("thinking" in opts).toBe(false);
  });

  test("passes the bot's effort through as the SDK effort option", async () => {
    fakeEvents = successOnly;
    await executePrompt("hi", baseConfig, { ...baseBot(), effort: "low" });
    const opts = queryCalls[0]!.options as Record<string, unknown>;
    expect(opts.effort).toBe("low");
  });

  test("omits the effort option when effort is unset", async () => {
    fakeEvents = successOnly;
    await executePrompt("hi", baseConfig, baseBot());
    const opts = queryCalls[0]!.options as Record<string, unknown>;
    expect("effort" in opts).toBe(false);
  });

  test("an unfenced run sends no additionalDirectories", async () => {
    fakeEvents = successOnly;
    await executePrompt("hi", baseConfig, baseBot());
    const opts = queryCalls[0]!.options as Record<string, unknown>;
    expect("additionalDirectories" in opts).toBe(false);
  });

  test("maps allowedTools to the SDK tools option (real restriction under bypassPermissions)", async () => {
    fakeEvents = successOnly;
    await executePrompt("hi", baseConfig, { ...baseBot(), allowedTools: ["Bash", "Read"] });
    const opts = queryCalls[0]!.options as Record<string, unknown>;
    // NOT the SDK `allowedTools` option — that only suppresses permission
    // prompts and cannot restrict the surface under bypassPermissions.
    expect(opts.tools).toEqual(["Bash", "Read"]);
    expect("allowedTools" in opts).toBe(false);
  });

  test("empty allowedTools array means full surface, not allow-nothing", async () => {
    fakeEvents = successOnly;
    await executePrompt("hi", baseConfig, { ...baseBot(), allowedTools: [] });
    const opts = queryCalls[0]!.options as Record<string, unknown>;
    // tools: [] would disable ALL built-in tools — an empty config array must
    // be dropped, leaving the default (full) surface.
    expect("tools" in opts).toBe(false);
    expect("allowedTools" in opts).toBe(false);
  });

  test("toolsDisabled passes tools: [] and no mcpServers even when the bot has a .mcp.json", async () => {
    fakeEvents = successOnly;
    const dir = testTempDirSync(join(tmpdir(), "claude-sdk-fence-"));
    writeFileSync(
      join(dir, ".mcp.json"),
      JSON.stringify({ mcpServers: { gmail: { command: "node", args: ["gmail.js"] } } }),
    );
    try {
      await executePrompt("hi", baseConfig, { ...baseBot(), dir });
      const plain = queryCalls[0]!.options as Record<string, unknown>;
      expect("mcpServers" in plain).toBe(true);
      expect("tools" in plain).toBe(false);

      await executePrompt("hi", baseConfig, { ...baseBot(), dir, toolsDisabled: true });
      const fenced = queryCalls[1]!.options as Record<string, unknown>;
      expect("mcpServers" in fenced).toBe(false);
      expect(fenced.tools).toEqual([]);
      expect(fenced.strictMcpConfig).toBe(true);
      expect("strictMcpConfig" in plain).toBe(false);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  test("forwards excludedTools as disallowedTools", async () => {
    fakeEvents = [
      {
        type: "result",
        subtype: "success",
        result: "",
        num_turns: 1,
        duration_ms: 0,
        duration_api_ms: 0,
        total_cost_usd: 0,
        is_error: false,
        usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    ];
    await executePrompt("hi", baseConfig, { ...baseBot(), excludedTools: ["Bash", "Read"] });
    const opts = queryCalls[0]!.options as Record<string, unknown>;
    expect(opts.disallowedTools).toEqual(["Bash", "Read"]);
  });
});
