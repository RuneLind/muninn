/**
 * The `/agents` identity on a goal run's trace root, on both goal paths.
 *
 * Runs in its own `bun test` process (its own link in the `test` and `test:handlers`
 * chains): `mock.module` on the DB and Haiku modules would leak into every other
 * file sharing the process. `src/test/mock-isolation.test.ts` pins that placement.
 */
import { test, expect, describe, beforeEach, mock } from "bun:test";
import type { Api } from "grammy";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import type { Goal } from "../types.ts";

class FakeTracer {
  static instances: FakeTracer[] = [];
  traceId = `trace-${FakeTracer.instances.length}`;
  finished: Array<{ status: string; attrs?: Record<string, unknown> }> = [];
  constructor(readonly name: string) {
    FakeTracer.instances.push(this);
  }
  finish(status: string, attrs?: Record<string, unknown>) {
    this.finished.push({ status, attrs });
  }
}
mock.module("../tracing/index.ts", () => ({ Tracer: FakeTracer }));

let sendThrows = false;
const completed: Array<Record<string, unknown>> = [];
const usage = { model: "claude-haiku-test", inputTokens: 5, outputTokens: 2, backend: "cli" };
let haikuText = "reminder text";
mock.module("../ai/haiku-direct.ts", () => ({
  callHaikuMessageWithFallback: async () => ({ text: haikuText, usage }),
  backendConnector: (b: string) => b,
}));
let marked = 0;
mock.module("../db/goals.ts", () => ({
  updateGoalReminderSentAt: async () => { marked++; },
  updateGoalCheckedAt: async () => { marked++; },
}));
const saved: Array<{ content: string }> = [];
mock.module("../db/messages.ts", () => ({ saveMessage: async (m: { content: string }) => { saved.push(m); return "m"; } }));
mock.module("../db/threads.ts", () => ({ getActiveThreadId: async () => "t" }));
mock.module("../observability/activity-log.ts", () => ({ activityLog: { push: () => {} } }));
mock.module("../observability/agent-status.ts", () => ({
  agentStatus: {
    set: () => {},
    startRequest: () => "req-1",
    updatePhase: () => {},
    completeRequest: (_id: string, meta: Record<string, unknown>) => void completed.push(meta),
    clearRequest: () => {},
  },
  setConnectorInfo: () => {},
}));

const { runGoalRemindersFromList, runGoalCheckinsFromList } = await import("./goal-runner.ts");

const api = {
  sendMessage: async () => {
    if (sendThrows) throw new Error("send boom");
    return {};
  },
} as unknown as Api;
const config = { claudeModel: "sonnet" } as Config;
const bot = { name: "jarvis", connector: "claude-cli" } as BotConfig;
let goals = 0;
let goal: Goal;
const newGoal = () => ({ id: `g${++goals}`, userId: "u1", title: "Ship it", description: "", status: "active", tags: [] }) as unknown as Goal;

const paths = [
  ["reminder", runGoalRemindersFromList, "Goal reminder: Ship it"],
  ["check-in", runGoalCheckinsFromList, "Goal check-in: Ship it"],
] as const;

// Architecture review 2026-12-07, F19: one unsplit HTML send with no plain fallback,
// so a long or malformed reminder was refused and retried (one Haiku call) every tick.
const recordingApi = (fail: (opts: unknown) => Error | undefined = () => undefined) => {
  const calls: { text: string; opts: unknown }[] = [];
  const a = {
    sendMessage: async (_chat: string, text: string, opts?: unknown) => {
      calls.push({ text, opts });
      const err = fail(opts);
      if (err) throw err;
      return {};
    },
  } as unknown as Api;
  return { a, calls };
};

describe.each(paths)("goal %s", (_label, run, name) => {
  beforeEach(() => {
    FakeTracer.instances = [];
    completed.length = 0;
    saved.length = 0;
    sendThrows = false;
    haikuText = "reminder text";
    marked = 0;
    goal = newGoal(); // the runner remembers a goal whose send failed
  });

  test("the finished root carries the run's identity and spend", async () => {
    await run(api, config, bot, [goal]);
    expect(FakeTracer.instances[0]!.finished).toHaveLength(1);
    expect(FakeTracer.instances[0]!.finished[0]).toMatchObject({
      status: "ok",
      attrs: { agentKind: "scheduled_task", agentName: name, model: "claude-haiku-test", inputTokens: 5 },
    });
    // The ring row names this root, which is what keeps it from being listed twice.
    expect(completed[0]).toMatchObject({ traceId: FakeTracer.instances[0]!.traceId });
  });

  test("a failed run still leaves a stamped error root: it has no ring row", async () => {
    sendThrows = true;
    await run(api, config, bot, [goal]);
    expect(completed).toEqual([]);
    expect(FakeTracer.instances[0]!.finished).toEqual([
      {
        status: "error",
        attrs: {
          connector: "cli",
          model: "claude-haiku-test",
          inputTokens: 5,
          outputTokens: 2,
          error: "send boom",
          agentKind: "scheduled_task",
          agentName: name,
        },
      },
    ]);
  });

  test("a long message goes out as several chunks and is saved once", async () => {
    haikuText = Array.from({ length: 60 }, (_, i) => `- **Point ${i}:** a reminder line with enough words in it to matter, number ${i}.`).join("\n");
    const { a, calls } = recordingApi();
    await run(a, config, bot, [goal]);
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.at(-1)!.text).toContain("number 59.");
    expect(saved).toEqual([expect.objectContaining({ content: haikuText })]);
    expect(FakeTracer.instances[0]!.finished[0]!.status).toBe("ok");
  });

  test("an HTML rejection falls back to plain text and still saves", async () => {
    haikuText = "**Ship** it `now`";
    const { a, calls } = recordingApi((opts) => ((opts as { parse_mode?: string })?.parse_mode === "HTML" ? new Error("Bad Request: can't parse entities") : undefined));
    await run(a, config, bot, [goal]);
    expect(calls.map((c) => c.text)).toEqual(["<b>Ship</b> it <code>now</code>", "Ship it now"]);
    expect(saved).toHaveLength(1);
  });

  // Fix round 1 of #949: a text that renders to nothing made no API call and read as
  // sent, so the goal was marked and never retried. On main Telegram 400'd the empty text.
  test.each(["", "   ", "---"])("a model text that renders empty (%p) is not marked sent", async (text) => {
    haikuText = text;
    const { a, calls } = recordingApi();
    await run(a, config, bot, [goal]);
    expect(calls).toHaveLength(0);
    expect(marked).toBe(0);
    expect(saved).toHaveLength(0);
    expect(FakeTracer.instances[0]!.finished[0]).toMatchObject({ status: "error", attrs: { error: expect.stringContaining("nothing to send") } });
  });
});

test("two stale goals where the first always fails: the second is sent, and the same list tries the first no more", async () => {
  const [first, second] = [newGoal(), newGoal()];
  first.userId = "u-refused";
  haikuText = "text";
  const chats: string[] = [];
  const a = {
    sendMessage: async (chat: string) => {
      chats.push(chat);
      if (chat === "u-refused") throw new Error("invented refusal");
      return {};
    },
  } as unknown as Api;
  await runGoalCheckinsFromList(a, config, bot, [first, second]);
  await runGoalCheckinsFromList(a, config, bot, [first]);
  expect(chats).toEqual(["u-refused", "u1"]);
});
