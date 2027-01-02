import { test, expect, describe, beforeEach, mock } from "bun:test";
import type { BotConfig } from "../bots/config.ts";
import type { ScheduledTask } from "../types.ts";

// --- Module mocks (registered before the dynamic import below) ---
// Run in an ISOLATED `bun test src/scheduler/task-executor.test.ts` process (see
// the test/test:handlers scripts) so these mock.module registrations can't leak
// into the large shared test process.

// Fake Tracer that records span lifecycle. `end` throws on an unstarted label,
// mirroring the real Timing.end — so the briefing's `claudeStarted` guard is
// genuinely exercised (an unguarded end after a build-prompt throw would blow up
// the fallback path).
interface FakeSpan { label: string; attrs?: any; ended?: boolean; endAttrs?: any; endStatus?: string }
class FakeTracer {
  static instances: FakeTracer[] = [];
  static reset() { FakeTracer.instances = []; }
  name: string;
  opts: any;
  traceId: string;
  spans: FakeSpan[] = [];
  finished?: { status: string; attrs?: any };
  errored?: unknown;
  constructor(name: string, opts: any = {}) {
    this.name = name;
    this.opts = opts;
    this.traceId = opts?.traceId ?? "trace-fake";
    FakeTracer.instances.push(this);
  }
  start(label: string, attrs?: any): string {
    this.spans.push({ label, attrs });
    return `span-${label}`;
  }
  end(label: string, attrs?: any, status: string = "ok"): number {
    const span = [...this.spans].reverse().find((s) => s.label === label && !s.ended);
    if (!span) throw new Error(`No active mark for "${label}"`);
    span.ended = true;
    span.endAttrs = attrs;
    span.endStatus = status;
    return 1;
  }
  finish(status: string, attrs?: any): void {
    this.finished = { status, attrs };
  }
  error(err: unknown): void {
    this.finished = { status: "error", attrs: { error: String(err) } };
    this.errored = err;
  }
  get context() {
    return { traceId: this.traceId, parentId: "root" };
  }
  span(label: string): FakeSpan | undefined {
    return this.spans.find((s) => s.label === label);
  }
}
mock.module("../tracing/index.ts", () => ({ Tracer: FakeTracer }));

const attachToolSpansCalls: Array<{ tracer: unknown; toolCalls: unknown; capture: boolean }> = [];
mock.module("../core/tool-spans.ts", () => ({
  attachToolSpans: mock(async (tracer: unknown, toolCalls: unknown, capture: boolean) => {
    attachToolSpansCalls.push({ tracer, toolCalls, capture });
  }),
}));

// Connector — configurable result/throw.
let connectorResult: any = {
  result: "briefing body",
  model: "claude-sonnet-test",
  inputTokens: 100,
  outputTokens: 20,
  numTurns: 2,
  costUsd: 0.01,
  toolCalls: [{ id: "t1", name: "mcp__x__y", displayName: "y (x)", durationMs: 5 }],
};
let connectorThrows = false;
mock.module("../ai/connector.ts", () => ({
  resolveConnector: () => async () => {
    if (connectorThrows) throw new Error("connector boom");
    return connectorResult;
  },
}));

// briefing-prompt — configurable throw.
let buildPromptThrows = false;
mock.module("./briefing-prompt.ts", () => ({
  buildBriefingPrompt: mock(async () => {
    if (buildPromptThrows) throw new Error("prompt build boom");
    return {
      systemPrompt: "sys",
      userPrompt: "user",
      meta: { buildMs: 1, memoriesCount: 0, goalsCount: 0, scheduledTasksCount: 0, alertsCount: 0 },
    };
  }),
}));

// Haiku router — reminder/custom tasks now route through
// `callHaikuMessageWithFallback` (the connector-aware seam), not the raw
// `spawnHaiku`-backed `callHaiku` (since deleted). The mock records the opts it receives (tracer +
// routing fields) and returns text + usage (incl. the real `backend`) the task
// stamps onto its span.
let haikuMessageUsage: any = { model: "claude-haiku-test", inputTokens: 50, outputTokens: 10, numTurns: 1, backend: "cli" };
let haikuReturnsUsage = true;
const callHaikuMsgCalls: Array<{ prompt: string; fallback: string; opts: any }> = [];
mock.module("../ai/haiku-direct.ts", () => ({
  callHaikuMessageWithFallback: mock(async (prompt: string, fallback: string, opts: any) => {
    callHaikuMsgCalls.push({ prompt, fallback, opts });
    return { text: "haiku text", usage: haikuReturnsUsage ? haikuMessageUsage : null };
  }),
  backendConnector: (b: string) => (b === "cli" ? "claude-cli" : b),
}));

// DB / telegram / observability — inert stubs.
let lastRunUpdates = 0;
mock.module("../db/scheduled-tasks.ts", () => ({ computeNextRun: () => new Date(Date.now() + 3_600_000), updateTaskLastRun: mock(async () => { lastRunUpdates++; }) }));
const savedMessages: Array<{ content: string; source: string }> = [];
mock.module("../db/messages.ts", () => ({ saveMessage: mock(async (m: { content: string; source: string }) => { savedMessages.push(m); return "msg-1"; }) }));
mock.module("../db/threads.ts", () => ({ getActiveThreadId: mock(async () => "thread-1") }));
mock.module("../observability/activity-log.ts", () => ({ activityLog: { push: () => {} } }));
mock.module("../observability/agent-status.ts", () => ({
  agentStatus: {
    set: () => {},
    startRequest: () => "req-1",
    updatePhase: () => {},
    completeRequest: () => {},
    clearRequest: () => {},
  },
  createProgressCallback: () => () => {},
  setConnectorInfo: () => {},
}));

const { runScheduledTasksFromList } = await import("./task-executor.ts");

const botConfig = { name: "jarvis", dir: "/bots/jarvis", persona: "P", connector: "claude-cli" } as unknown as BotConfig;
const config = { claudeModel: "claude-sonnet-cfg", tracingCaptureToolOutputs: false } as any;

// A fake grammy Api — sendMessage optionally throws.
let sendThrows = false;
const api = { sendMessage: mock(async () => { if (sendThrows) throw new Error("telegram boom"); return { message_id: 1 }; }) } as any;

function makeTask(overrides: Partial<ScheduledTask>): ScheduledTask {
  return {
    id: "task-1",
    userId: "u1",
    botName: "jarvis",
    title: "Test task",
    taskType: "briefing",
    prompt: null,
    scheduleHour: 8,
    ...overrides,
  } as unknown as ScheduledTask;
}

const CTX = { traceId: "tick-1", parentId: "root-1" };

beforeEach(() => {
  FakeTracer.reset();
  attachToolSpansCalls.length = 0;
  savedMessages.length = 0;
  lastRunUpdates = 0;
  callHaikuMsgCalls.length = 0;
  connectorThrows = false;
  buildPromptThrows = false;
  sendThrows = false;
  haikuReturnsUsage = true;
  connectorResult = {
    result: "briefing body",
    model: "claude-sonnet-test",
    inputTokens: 100,
    outputTokens: 20,
    numTurns: 2,
    costUsd: 0.01,
    toolCalls: [{ id: "t1", name: "mcp__x__y", displayName: "y (x)", durationMs: 5 }],
  };
  haikuMessageUsage = { model: "claude-haiku-test", inputTokens: 50, outputTokens: 10, numTurns: 1, backend: "cli" };
});

describe("runScheduledTasksFromList — task tracing", () => {

  // Scheduled tasks are TOOL-LESS on every backend, `custom` included. Worth
  // pinning because it is a real capability change: under the old bot-dir spawn
  // cwd a user-authored "check my calendar" prompt could reach the bot's MCP
  // servers on the CLI backend. Restoring that via `botDir` was tried and
  // reverted — it is inert on every configured bot (all three resolve to the
  // `anthropic` Haiku backend, which has no tools parameter at all and ignores
  // `botDir`), and on the one path where it DID activate — the router's CLI
  // fallback after an Anthropic 429 — it started three MCP servers inside the
  // 60s HAIKU_TIMEOUT_MS, turning a slow fallback into a timed-out task.
  test("scheduled tasks are tool-less on every backend, custom included", async () => {
    await runScheduledTasksFromList(api, config, botConfig, [makeTask({ taskType: "custom", prompt: "check my calendar" })], CTX);
    expect(callHaikuMsgCalls[0]!.opts.botDir).toBeUndefined();

    callHaikuMsgCalls.length = 0;
    await runScheduledTasksFromList(api, config, botConfig, [makeTask({ taskType: "reminder", title: "Take a break" })], CTX);
    expect(callHaikuMsgCalls[0]!.opts.botDir).toBeUndefined();
  });

  test("briefing build-prompt throw: claude span never opened, guard avoids ending an unstarted span", async () => {
    buildPromptThrows = true;

    // Must not reject — the briefing catch returns a fallback and the task
    // succeeds. If the claudeStarted guard were missing, tracer.end('claude')
    // would throw ('No active mark') and surface here.
    await runScheduledTasksFromList(api, config, botConfig, [makeTask({ taskType: "briefing" })], CTX);

    const tt = FakeTracer.instances[0]!;
    // No claude span was opened.
    expect(tt.span("claude")).toBeUndefined();
    // Fallback message still sent, task settled ok.
    expect(api.sendMessage).toHaveBeenCalled();
    expect(tt.finished?.status).toBe("ok");
    expect(attachToolSpansCalls.length).toBe(0);
  });
});

// Architecture review 2026-12-07, F19: a briefing went out as ONE unsplit HTML send
// with no plain fallback, so Telegram refused a long one and saveMessage never ran.
describe("runScheduledTasksFromList — the Telegram send", () => {
  const longBriefing = "**Good morning!**\n" + Array.from({ length: 60 }, (_, i) => `- **Item ${i}:** a briefing line with enough words in it to matter today, number ${i}.`).join("\n");
  const fakeApi = (fail: (n: number, opts: unknown) => Error | undefined = () => undefined) => {
    const calls: { text: string; opts: unknown }[] = [];
    const api = {
      sendMessage: async (_chat: string, text: string, opts?: unknown) => {
        const err = fail(calls.length + 1, opts);
        calls.push({ text, opts });
        if (err) throw err;
        return {};
      },
    };
    return { api: api as any, calls };
  };

  test("a long briefing goes out as several chunks and is saved once", async () => {
    connectorResult = { ...connectorResult, result: longBriefing };
    const { api: a, calls } = fakeApi();
    await runScheduledTasksFromList(a, config, botConfig, [makeTask({ taskType: "briefing" })], CTX);
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.at(-1)!.text).toContain("number 59.");
    expect(savedMessages).toEqual([expect.objectContaining({ content: longBriefing, source: "task:briefing" })]);
    expect(FakeTracer.instances[0]!.finished?.status).toBe("ok");
    expect(lastRunUpdates).toBe(1);
  });

  test("an HTML rejection falls back to plain text and the run still saves", async () => {
    connectorResult = { ...connectorResult, result: "**Brief** with `code`" };
    const { api: a, calls } = fakeApi((_n, opts) => ((opts as any)?.parse_mode === "HTML" ? new Error("Bad Request: can't parse entities: x") : undefined));
    await runScheduledTasksFromList(a, config, botConfig, [makeTask({ taskType: "briefing" })], CTX);
    expect(calls.map((c) => c.text)).toEqual(["<b>Brief</b> with <code>code</code>", "Brief with code"]);
    expect(calls[1]!.opts).toBeUndefined();
    expect(savedMessages).toHaveLength(1);
  });

  test("a first-message failure still settles the span as error and advances the schedule", async () => {
    const { api: a } = fakeApi(() => new Error("Network request for 'sendMessage' failed!"));
    await runScheduledTasksFromList(a, config, botConfig, [makeTask({ taskType: "briefing" })], CTX);
    expect(FakeTracer.instances[0]!.finished?.status).toBe("error");
    expect(savedMessages).toHaveLength(0);
    expect(lastRunUpdates).toBe(1);
  });

  // Fix round 1 of #949: a result that renders to nothing made no API call and read as
  // sent: saved as "" and settled ok. On main Telegram 400'd the empty text.
  test("a result that renders empty (---) settles error and saves nothing", async () => {
    connectorResult = { ...connectorResult, result: "---" };
    const { api: a, calls } = fakeApi();
    await runScheduledTasksFromList(a, config, botConfig, [makeTask({ taskType: "briefing" })], CTX);
    expect(calls).toHaveLength(0);
    expect(savedMessages).toHaveLength(0);
    expect(FakeTracer.instances[0]!.finished?.status).toBe("error");
    expect(FakeTracer.instances[0]!.finished?.attrs?.error).toContain("nothing to send");
  });

  test.each(["", "   ", "\u200b", "```\n```"])("a blank briefing (%j) sends the ready text, and its trace keeps the tokens and the fault", async (text) => {
    connectorResult = { ...connectorResult, result: text };
    const { api: a, calls } = fakeApi();
    await runScheduledTasksFromList(a, config, botConfig, [makeTask({ taskType: "briefing" })], CTX);
    expect(calls.map((c) => c.text)).toEqual([expect.stringContaining("I wasn't able to generate your full briefing")]);
    expect(savedMessages).toHaveLength(1);
    const tt = FakeTracer.instances[0]!;
    expect(tt.span("claude")).toMatchObject({ endStatus: "error", endAttrs: { inputTokens: 100, outputTokens: 20, costUsd: 0.01, error: "the model gave a blank answer" } });
    expect(tt.finished).toMatchObject({ status: "ok", attrs: { inputTokens: 100, outputTokens: 20, costUsd: 0.01 } });
    expect(attachToolSpansCalls).toHaveLength(1);
  });
});
