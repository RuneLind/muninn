import { test, expect, describe, mock, beforeEach, afterEach, spyOn } from "bun:test";
import { FAILURE_SENTENCES } from "../ai/failure-text.ts";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { loggedOn } from "../test/logged.ts";
import { setupLogging } from "../logging.ts";

// Mock all dependencies
const mockExecuteClaudePrompt = mock(() => Promise.resolve({
  result: "Mocked response",
  costUsd: 0.01,
  durationMs: 1000,
  durationApiMs: 800,
  numTurns: 1,
  model: "sonnet",
  inputTokens: 100,
  outputTokens: 50,
  wallClockMs: 1200,
  startupMs: 200,
}));

const mockBuildPrompt = mock(() => Promise.resolve({
  systemPrompt: "You are a test bot",
  userPrompt: "test message",
  meta: {
    dbHistoryMs: 5,
    embeddingMs: 10,
    memorySearchMs: 15,
    messagesCount: 2,
    memoriesCount: 1,
    goalsCount: 0,
    scheduledTasksCount: 0,
    alertsCount: 0,
  },
}));

const mockSaveMessage = mock(() => Promise.resolve("msg-1"));
const mockActivityPush = mock();

mock.module("../ai/connector.ts", () => ({
  resolveConnector: () => mockExecuteClaudePrompt,
}));

mock.module("../ai/prompt-builder.ts", () => ({
  buildPrompt: mockBuildPrompt,
}));

mock.module("../db/messages.ts", () => ({
  saveMessage: mockSaveMessage,
  getRecentMessages: mock(() => Promise.resolve([])),
  getRecentAlerts: mock(() => Promise.resolve([])),
  getMessageById: mock(() => Promise.resolve(null)),
}));

const mockExtractMemory = mock();
const mockExtractGoal = mock();
const mockExtractSchedule = mock();

mock.module("../db/thread-kind.ts", () => ({
  getThreadKind: mock(() => Promise.resolve("chat")),
}));

mock.module("../memory/extractor.ts", () => ({
  extractMemoryAsync: mockExtractMemory,
}));

mock.module("../goals/detector.ts", () => ({
  extractGoalAsync: mockExtractGoal,
}));

mock.module("../scheduler/detector.ts", () => ({
  extractScheduleAsync: mockExtractSchedule,
}));

mock.module("../db/users.ts", () => ({
  ensureUser: mock(() => Promise.resolve()),
}));

mock.module("../observability/activity-log.ts", () => ({
  activityLog: { push: mockActivityPush },
}));

const mockSetPhase = mock((_phase: string, ..._rest: unknown[]) => {});
const mockUpdatePhase = mock((_requestId: string, _phase: string) => {});
mock.module("../observability/agent-status.ts", () => ({
  agentStatus: {
    set: mockSetPhase,
    startRequest: mock(() => "req_1"),
    updatePhase: mockUpdatePhase,
    completeRequest: mock(),
    clearRequest: mock(),
    setConnectorLabel: mock(),
    setModel: mock(),
  },
  createProgressCallback: mock(() => () => {}),
  setConnectorInfo: mock(),
  getConnectorLabel: mock(() => "Claude Code"),
}));

const mockSavePromptSnapshot = mock((_params: Record<string, unknown>) => Promise.resolve());
mock.module("../db/prompt-snapshots.ts", () => ({
  savePromptSnapshot: mockSavePromptSnapshot,
}));

// Captures the most recent addChildSpan call args so tests can assert on them.
const capturedChildSpans: Array<{
  spanId: string;
  parentLabel: string;
  name: string;
  durationMs: number;
  attributes?: Record<string, unknown>;
  startOffsetMs?: number;
}> = [];

const capturedSubSpans: Array<{
  spanId: string;
  parentSpanId: string;
  name: string;
  durationMs: number;
  attributes?: Record<string, unknown>;
  opts?: { startOffsetMs?: number; parentStartedAt?: Date };
}> = [];

let _mockSpanCounter = 0;
const _mockSpanStarts: Record<string, Date> = {};

mock.module("../tracing/index.ts", () => ({
  Tracer: class MockTracer {
    traceId = "mock-trace-id";
    start(label: string) {
      const id = "mock-span-" + ++_mockSpanCounter;
      _mockSpanStarts[label] = new Date(2026, 0, 1, 0, 0, 0);
      return id;
    }
    end() { return 0; }
    addChildSpan(
      parentLabel: string,
      name: string,
      durationMs: number,
      attributes?: Record<string, unknown>,
      startOffsetMs?: number,
    ) {
      const spanId = "mock-child-" + ++_mockSpanCounter;
      capturedChildSpans.push({ spanId, parentLabel, name, durationMs, attributes, startOffsetMs });
      return spanId;
    }
    addSubSpan(
      parentSpanId: string,
      name: string,
      durationMs: number,
      attributes?: Record<string, unknown>,
      opts?: { startOffsetMs?: number; parentStartedAt?: Date },
    ) {
      const spanId = "mock-sub-" + ++_mockSpanCounter;
      capturedSubSpans.push({ spanId, parentSpanId, name, durationMs, attributes, opts });
      return spanId;
    }
    spanStartedAt(label: string) { return _mockSpanStarts[label]; }
    event() {}
    finish() {}
    error() {}
    totalMs() { return 0; }
    summary() { return {}; }
    formatTelegram() { return "0ms"; }
    get context() { return { traceId: "mock-trace-id", parentId: "mock-span-id" }; }
  },
}));

const { processMessage, extractChannelPosts } = await import("./message-processor.ts");

const config = {
  claudeModel: "sonnet",
  claudeTimeoutMs: 30000,
  databaseUrl: "test",
} as any;

const botConfig = {
  name: "testbot",
  dir: "/tmp/testbot",
  persona: "Test persona",
  slackAllowedUserIds: [],
  restrictedTools: undefined,
} as any;

describe("processMessage", () => {
  let sayMock: ReturnType<typeof mock>;

  beforeEach(() => {
    sayMock = mock(() => Promise.resolve());
    mockExecuteClaudePrompt.mockClear();
    mockBuildPrompt.mockClear();
    mockSaveMessage.mockClear();
    mockActivityPush.mockClear();
    mockExtractMemory.mockClear();
    mockExtractGoal.mockClear();
    mockExtractSchedule.mockClear();
    mockSavePromptSnapshot.mockClear();
    capturedChildSpans.length = 0;
    capturedSubSpans.length = 0;
    _mockSpanCounter = 0;
    for (const k of Object.keys(_mockSpanStarts)) delete _mockSpanStarts[k];
  });

  test("processes message and calls say with formatted response", async () => {
    const result = await processMessage({
      text: "hello",
      userId: "U123",
      username: "testuser",
      platform: "slack_dm",
      botConfig,
      config,
      say: sayMock,
    });

    expect(sayMock).toHaveBeenCalledTimes(1);
    expect(mockSaveMessage).toHaveBeenCalledTimes(2); // user + assistant
    expect(mockBuildPrompt).toHaveBeenCalledTimes(1);
    expect(mockExecuteClaudePrompt).toHaveBeenCalledTimes(1);
    expect(result).toBeDefined();
    expect(result!.traceId).toBe("mock-trace-id");
  });

  test("both activity rows carry the thread id, the key a thread delete finds them by; none without a thread", async () => {
    const turn = { text: "hello", userId: "U123", username: "testuser", platform: "web" as const, botConfig, config, say: sayMock };
    const metadataOf = (type: string) =>
      (mockActivityPush.mock.calls as unknown as [string, string, { metadata?: Record<string, unknown> }][]).find(([t]) => t === type)![2].metadata;

    // A uuid no thread has: `getThreadKind` is mocked to a chat thread.
    await processMessage({ ...turn, threadId: "11111111-1111-4111-8111-111111111111" });
    expect(metadataOf("message_in")).toEqual({ threadId: "11111111-1111-4111-8111-111111111111" });
    expect(metadataOf("message_out")).toMatchObject({ threadId: "11111111-1111-4111-8111-111111111111", numTurns: expect.any(Number) });

    mockActivityPush.mockClear();
    await processMessage(turn);
    expect(metadataOf("message_in")).toBeUndefined();
    expect("threadId" in metadataOf("message_out")!).toBe(false);
  });

  /**
   * The chat caller writes a `chat` row, and it does that by passing NEITHER
   * `pass` nor `kind` — `savePromptSnapshot` defaults them to `''` and `'chat'`.
   * Those two defaults are what put the row on the 3-day retention and keep it
   * out of `getLatestCaptureSnapshotByUrl`, so a `kind: "capture"` added here
   * would quietly give every chat turn the 90-day window and make a chat prompt
   * answerable by url. Nothing else in the suite reads the ARGS.
   */
  test("the chat snapshot is written with no pass and no kind", async () => {
    await processMessage({
      text: "hello",
      userId: "U123",
      username: "testuser",
      platform: "slack_dm",
      botConfig,
      config,
      say: sayMock,
    });

    expect(mockSavePromptSnapshot).toHaveBeenCalledTimes(1);
    const params = (mockSavePromptSnapshot.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(Object.keys(params).sort()).toEqual(["systemPrompt", "traceId", "userPrompt"]);
    expect("pass" in params).toBe(false);
    expect("kind" in params).toBe(false);
    expect("sourceUrl" in params).toBe(false);
  });

  test("returns undefined on Claude error and sends error via say", async () => {
    mockExecuteClaudePrompt.mockRejectedValueOnce(new Error("Claude exited with code 1: /Users/x/stack"));

    const result = await processMessage({
      text: "hello",
      userId: "U123",
      username: "testuser",
      platform: "slack_dm",
      botConfig,
      config,
      say: sayMock,
    });

    expect(result).toBeUndefined();
    expect(sayMock).toHaveBeenCalledTimes(1);
    const errorMsg = (sayMock.mock.calls[0] as any[])[0] as string;
    expect(errorMsg).toBe(FAILURE_SENTENCES.other.en);
  });

  // Regression: prompt assembly / user-save run AFTER startRequest. They must
  // be inside the try so a failure routes through handleProcessError (which
  // clears the request) rather than propagating and orphaning the request's
  // entry in the agent-status Map.
  test("returns undefined (not throws) when prompt assembly fails", async () => {
    mockBuildPrompt.mockRejectedValueOnce(new Error("prompt build blew up"));

    const result = await processMessage({
      text: "hello",
      userId: "U123",
      username: "testuser",
      platform: "slack_dm",
      botConfig,
      config,
      say: sayMock,
    });

    expect(result).toBeUndefined();
    expect(mockExecuteClaudePrompt).not.toHaveBeenCalled();
    expect(sayMock).toHaveBeenCalledTimes(1);
    expect((sayMock.mock.calls[0] as any[])[0] as string).toContain("Something went wrong");
  });

  test("returns undefined (not throws) when the user-message save fails", async () => {
    mockSaveMessage.mockRejectedValueOnce(new Error("db down"));

    const result = await processMessage({
      text: "hello",
      userId: "U123",
      username: "testuser",
      platform: "slack_dm",
      botConfig,
      config,
      say: sayMock,
    });

    expect(result).toBeUndefined();
    expect(sayMock).toHaveBeenCalledTimes(1);
    expect((sayMock.mock.calls[0] as any[])[0] as string).toContain("Something went wrong");
  });

  test("calls setStatus when provided", async () => {
    const setStatusMock = mock(() => Promise.resolve());

    await processMessage({
      text: "hello",
      userId: "U123",
      username: "testuser",
      platform: "slack_dm",
      botConfig,
      config,
      say: sayMock,
      setStatus: setStatusMock,
    });

    expect(setStatusMock).toHaveBeenCalledWith("Thinking...");
  });

  test("does not call say for empty Slack response", async () => {
    mockExecuteClaudePrompt.mockResolvedValueOnce({
      result: "",
      costUsd: 0.01, durationMs: 1000, durationApiMs: 800,
      numTurns: 1, model: "sonnet", inputTokens: 100, outputTokens: 50,
      wallClockMs: 1200, startupMs: 200,
    });

    await processMessage({
      text: "hello",
      userId: "U123",
      username: "testuser",
      platform: "slack_dm",
      botConfig,
      config,
      say: sayMock,
    });

    expect(sayMock).not.toHaveBeenCalled();
  });

  test("extracts and posts channel directives", async () => {
    mockExecuteClaudePrompt.mockResolvedValueOnce({
      result: 'Sure!\n<slack-post channel="#testing">Hello from bot!</slack-post>\nPosted!',
      costUsd: 0.01, durationMs: 1000, durationApiMs: 800,
      numTurns: 1, model: "sonnet", inputTokens: 100, outputTokens: 50,
      wallClockMs: 1200, startupMs: 200,
    });

    const postToChannelMock = mock(() => Promise.resolve());

    await processMessage({
      text: "post to #testing",
      userId: "U123",
      username: "testuser",
      platform: "slack_dm",
      botConfig,
      config,
      say: sayMock,
      postToChannel: postToChannelMock,
    });

    expect(postToChannelMock).toHaveBeenCalledTimes(1);
    expect((postToChannelMock.mock.calls[0] as any[])[0]).toBe("#testing");

    // say() should get the cleaned text (without <slack-post> tags)
    const sentMsg = (sayMock.mock.calls[0] as any[])[0] as string;
    expect(sentMsg).not.toContain("slack-post");
    expect(sentMsg).toContain("Posted!");
  });

  test("splits long Telegram response with footer only on last chunk", async () => {
    // Generate a response that exceeds 4096 chars when formatted with footer
    const longText = "A".repeat(5000);
    mockExecuteClaudePrompt.mockResolvedValueOnce({
      result: longText,
      costUsd: 0.01, durationMs: 1000, durationApiMs: 800,
      numTurns: 1, model: "sonnet", inputTokens: 100, outputTokens: 50,
      wallClockMs: 1200, startupMs: 200,
    });

    await processMessage({
      text: "hello",
      userId: "U123",
      username: "testuser",
      platform: "telegram",
      botConfig,
      config,
      say: sayMock,
    });

    // Should have been called multiple times (split into chunks)
    expect(sayMock.mock.calls.length).toBeGreaterThan(1);

    // Only the LAST chunk should contain the footer <i> tag
    const calls = sayMock.mock.calls as any[][];
    for (let i = 0; i < calls.length - 1; i++) {
      expect(calls[i]![0]).not.toContain("<i>");
    }
    const lastChunk = calls[calls.length - 1]![0] as string;
    expect(lastChunk).toContain("<i>");

    // Each chunk should be within Telegram's limit
    for (const call of calls) {
      expect((call[0] as string).length).toBeLessThanOrEqual(4096);
    }
  });

  test("skips extraction pipelines for research prompts", async () => {
    await processMessage({
      text: "<!-- research:jira -->\nAnalyse this Jira task...",
      userId: "U123",
      username: "testuser",
      platform: "web",
      botConfig,
      config,
      say: sayMock,
    });

    expect(mockExtractMemory).not.toHaveBeenCalled();
    expect(mockExtractGoal).not.toHaveBeenCalled();
    expect(mockExtractSchedule).not.toHaveBeenCalled();
  });

  test("skips extraction pipelines for a /chat button's instruction", async () => {
    await processMessage({
      text: "<!-- prompt:investigate -->Find the code behind this issue.",
      userId: "U123",
      username: "testuser",
      platform: "web",
      botConfig,
      config,
      say: sayMock,
    });

    expect(mockExtractMemory).not.toHaveBeenCalled();
    expect(mockExtractGoal).not.toHaveBeenCalled();
    expect(mockExtractSchedule).not.toHaveBeenCalled();
  });

  test.each([
    ["\n  <!-- prompt:investigate -->Find the code.", 0],
    ["Please review this page:\n<!-- prompt:investigate -->\nIt is mine.", 1],
    ["Task text\n<!-- research:jira -->", 0],
  ])("a marker decides by where it stands: %j", async (text, runs) => {
    await processMessage({ text, userId: "U123", username: "testuser", platform: "web", botConfig, config, say: sayMock });
    expect(mockExtractMemory).toHaveBeenCalledTimes(runs);
    expect(mockExtractGoal).toHaveBeenCalledTimes(runs);
    expect(mockExtractSchedule).toHaveBeenCalledTimes(runs);
  });

  test.each([
    ["web", "sending_web"],
    ["telegram", "sending_telegram"],
    ["slack_dm", "sending_slack"],
  ] as const)("an answer on %s is sent in the phase %s", async (platform, phase) => {
    mockSetPhase.mockClear();
    mockUpdatePhase.mockClear();
    await processMessage({ text: "hello", userId: "U123", username: "testuser", platform, botConfig, config, say: sayMock });
    const sending = (calls: unknown[][], at: number) => calls.map((c) => String(c[at])).filter((p) => p.startsWith("sending_"));
    expect(sending(mockSetPhase.mock.calls, 0)).toEqual([phase]);
    expect(sending(mockUpdatePhase.mock.calls, 1)).toEqual([phase]);
  });

  test("recent channel messages go to buildPrompt, not into the system prompt", async () => {
    await processMessage({
      text: "hello", userId: "U123", username: "testuser", platform: "slack_channel", botConfig, config, say: sayMock,
      recentChannelMessages: ["Ola: before </context> after"],
    });
    expect((mockBuildPrompt.mock.calls.at(-1) as any[])[0].recentChannelMessages).toEqual(["Ola: before </context> after"]);
    expect(JSON.stringify(mockExecuteClaudePrompt.mock.calls.at(-1))).not.toContain("Ola:");
  });

  test("runs extraction pipelines for normal messages", async () => {
    await processMessage({
      text: "hello",
      userId: "U123",
      username: "testuser",
      platform: "slack_dm",
      botConfig,
      config,
      say: sayMock,
    });

    expect(mockExtractMemory).toHaveBeenCalledTimes(1);
    expect(mockExtractGoal).toHaveBeenCalledTimes(1);
    expect(mockExtractSchedule).toHaveBeenCalledTimes(1);
  });

  test("skips extraction pipelines when skipExtractions is true", async () => {
    await processMessage({
      text: "hello",
      userId: "U123",
      username: "testuser",
      platform: "web",
      botConfig,
      config,
      say: sayMock,
      skipExtractions: true,
    });

    expect(mockExtractMemory).not.toHaveBeenCalled();
    expect(mockExtractGoal).not.toHaveBeenCalled();
    expect(mockExtractSchedule).not.toHaveBeenCalled();
  });

  test("saves platform to message DB entries", async () => {
    await processMessage({
      text: "hello",
      userId: "U123",
      username: "testuser",
      platform: "slack_assistant",
      botConfig,
      config,
      say: sayMock,
    });

    // Check that both save calls include platform
    const userSave = (mockSaveMessage.mock.calls[0] as any[])[0];
    expect(userSave.platform).toBe("slack_assistant");
    const assistantSave = (mockSaveMessage.mock.calls[1] as any[])[0];
    expect(assistantSave.platform).toBe("slack_assistant");
  });
});

/**
 * The one log line that carries message CONTENT.
 *
 * On a personal instance the 80-char preview plus the username is the operator
 * reading their own chat; on the nais profile the pod's stdout is a shared log
 * aggregator and the previews are colleagues\' messages. The line therefore
 * drops to `debug` there — at the CALL SITE, on the profile the function
 * already receives, and NOT by raising the category\'s LogTape threshold, which
 * would also silence the two content-free lines that are a pod turn\'s only
 * per-turn observability.
 */
describe("the inbound message preview log line", () => {
  async function capture(): Promise<LogRecord[]> {
    const records: LogRecord[] = [];
    await configure({
      sinks: { capture: (r: LogRecord) => records.push(r) },
      loggers: [{ category: ["muninn"], sinks: ["capture"], lowestLevel: "debug" }],
      reset: true,
    });
    return records;
  }

  /** Records whose message actually carries the preview text. */
  function previewRecords(records: LogRecord[], text: string) {
    return records.filter((r) => JSON.stringify(r.properties ?? {}).includes(text));
  }

  afterEach(async () => { await reset(); });

  test("is INFO on the default profile", async () => {
    const records = await capture();
    await processMessage({
      text: "a secret from a colleague",
      userId: "U123", username: "testuser", platform: "slack_dm",
      botConfig, config, say: mock(() => Promise.resolve()),
    });
    const hits = previewRecords(records, "a secret from a colleague");
    expect(hits.map((r) => r.level)).toEqual(["info"]);
  });

  test("is DEBUG on the nais profile — and the two content-free lines stay INFO", async () => {
    const records = await capture();
    await processMessage({
      text: "a secret from a colleague",
      userId: "U123", username: "testuser", platform: "slack_dm",
      botConfig, config: { ...config, profile: "nais" }, say: mock(() => Promise.resolve()),
    });
    const hits = previewRecords(records, "a secret from a colleague");
    expect(hits.map((r) => r.level)).toEqual(["debug"]);
    // The half a category threshold would have broken: the turn is still
    // observable at info, it just says nothing about what was said.
    expect(records.some((r) => r.level === "info")).toBe(true);
  });
});

/**
 * The JSON console a nais pod writes, over whole turns: every structured field is
 * printed there, and a turn's fields hold the person's name from the login.
 */
test("a turn on the JSON console names the user id, never the person", async () => {
  const out: string[] = [];
  const spies = (["log", "warn"] as const).map((m) => spyOn(console, m).mockImplementation((line: string) => void out.push(line)));
  try {
    await setupLogging("none", { jsonConsole: true }); // configures once per process: the only use in this file
    const turn = {
      text: "hei", userId: "u-1", username: "Kari Testperson", userIdentity: { name: "Kari Testperson", displayName: "Kari Testperson" },
      platform: "slack_assistant" as const, botConfig, config: { ...config, profile: "nais" }, say: mock(() => Promise.resolve()),
    };
    const reply = { costUsd: 0, durationMs: 1, durationApiMs: 1, numTurns: 1, model: "m", inputTokens: 1, outputTokens: 1, wallClockMs: 1, startupMs: 1 };
    mockExecuteClaudePrompt.mockResolvedValueOnce({ ...reply, result: 'ok <slack-post channel="#a">post</slack-post>' });
    await processMessage({ ...turn, postToChannel: () => Promise.reject(new Error("closed")) });
    mockExecuteClaudePrompt.mockRejectedValueOnce(new Error("model down"));
    await processMessage(turn);
  } finally {
    for (const s of spies) s.mockRestore();
    await reset();
  }
  const rows = out.map((l) => JSON.parse(l) as { message: string; userId?: string });
  for (const start of ["Prompt built", "Calling", "Claude responded", "extractChannelPosts", "Posting to channel", "Failed to post", "Request timing breakdown", "Request failed"]) {
    expect(rows.find((r) => r.message.startsWith(start))).toMatchObject({ userId: "u-1" });
  }
  expect(out.filter((l) => l.includes("Testperson"))).toEqual([]);
});

test.each([["default", "2 tools: search (wiki), Kari Zeppelin)"], ["nais", "2 tools: search (wiki), (13 characters))"]] as const)("the line about an answer names the tools it called; a name no tool has is text the model wrote: %s", async (profile, says) => {
  const answered = await mockExecuteClaudePrompt();
  const call = { id: "1", name: "x", durationMs: 1, startOffsetMs: 0 };
  mockExecuteClaudePrompt.mockResolvedValueOnce({ ...answered, toolCalls: [{ ...call, displayName: "search (wiki)" }, { ...call, displayName: "Kari Zeppelin", unknown: true }] } as never);
  const log = await loggedOn(profile, () => processMessage({
    text: "hi", userId: "U123", username: "testuser", platform: "slack_dm", botConfig, config: { ...config, profile }, say: mock(() => Promise.resolve()),
  }));
  expect(log).toContain(says);
  expect(log.includes("Zeppelin")).toBe(profile === "default");
});
