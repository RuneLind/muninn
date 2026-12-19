import { test, expect, describe, beforeEach, afterEach, mock, spyOn } from "bun:test";
import { configure, reset } from "@logtape/logtape";
import type { Tracer } from "../tracing/index.ts";
import type { Platform } from "../types.ts";
import type { LogProps } from "./message-processor.ts";
import { handleProcessError, lastCompletedPhase } from "./process-error.ts";
import * as messages from "../db/messages.ts";
import { AnswerInterruptedError, OpenAiCompatHttpError } from "../ai/connectors/openai-compat-errors.ts";
import { FAILURE_SENTENCES } from "../ai/failure-text.ts";
import { activityLog } from "../observability/activity-log.ts";
import { agentStatus } from "../observability/agent-status.ts";

interface TracerOpts {
  totalMs?: number;
  summary?: Record<string, number>;
}

function recordingTracer(opts: TracerOpts = {}) {
  const errored: unknown[] = [];
  const tracer: Pick<Tracer, "error" | "totalMs" | "summary"> = {
    error(err) { errored.push(err); },
    totalMs() { return opts.totalMs ?? 0; },
    summary() { return opts.summary ?? {}; },
  };
  return { tracer: tracer as Tracer, errored };
}

const baseProps = {
  botName: "testbot",
  userId: "U1",
  username: "alice",
  platform: "slack_dm",
} satisfies LogProps;

function callParams(over: Partial<Parameters<typeof handleProcessError>[0]> = {}) {
  return {
    error: new Error("boom"),
    tracer: recordingTracer().tracer,
    externalTracer: false,
    platform: "slack_dm" as Platform,
    say: mock(async (_: string) => {}),
    userId: "U1",
    username: "alice",
    botName: "testbot",
    logProps: baseProps,
    fromModel: true,
    answerStored: false,
    ...over,
  };
}

describe("handleProcessError", () => {
  let activitySpy: ReturnType<typeof spyOn>;
  let clearSpy: ReturnType<typeof spyOn>;
  let setSpy: ReturnType<typeof spyOn>;
  let saveSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    activitySpy = spyOn(activityLog, "push");
    clearSpy = spyOn(agentStatus, "clearRequest");
    setSpy = spyOn(agentStatus, "set");
    saveSpy = spyOn(messages, "saveMessage").mockImplementation(async () => "m1");
  });

  afterEach(() => {
    activitySpy.mockRestore();
    clearSpy.mockRestore();
    setSpy.mockRestore();
    saveSpy.mockRestore();
  });

  test("clears the active request and resets agent status to idle", async () => {
    await handleProcessError(callParams());
    expect(clearSpy).toHaveBeenCalledTimes(1);
    // The owner is on the idle call, not just the global slot: the phase pill is
    // per-user, so a failed turn that cleared only the global one would leave
    // the owner's pill lit on whatever phase threw.
    expect(setSpy).toHaveBeenCalledWith("idle", undefined, undefined, { userId: "U1" });
  });

  test("clears only the failed request when a requestId is given", async () => {
    await handleProcessError(callParams({ requestId: "req_42" }));
    expect(clearSpy).toHaveBeenCalledWith("req_42");
  });

  test("calls tracer.error with the original Error when externalTracer is false", async () => {
    const { tracer, errored } = recordingTracer();
    const err = new Error("boom");
    await handleProcessError(callParams({ error: err, tracer }));
    expect(errored).toEqual([err]);
  });

  test("stringifies non-Error throwables before passing to tracer.error", async () => {
    const { tracer, errored } = recordingTracer();
    await handleProcessError(callParams({ error: "plain string", tracer }));
    expect(errored).toEqual(["plain string"]);
  });

  test("skips tracer.error when caller owns the tracer lifecycle", async () => {
    const { tracer, errored } = recordingTracer();
    await handleProcessError(callParams({ tracer, externalTracer: true }));
    expect(errored).toEqual([]);
  });

  test("records the error in the activity feed with caller identity", async () => {
    await handleProcessError(callParams({ error: new Error("disk full") }));
    expect(activitySpy).toHaveBeenCalledTimes(1);
    expect(activitySpy).toHaveBeenCalledWith("error", "disk full", {
      userId: "U1",
      username: "alice",
      botName: "testbot",
    });
  });

  test("the log holds the whole error, a JSON body's braces included, and the kind", async () => {
    const lines: string[] = [];
    await configure({
      sinks: { memory: (r) => void lines.push(r.message.map(String).join("")) },
      loggers: [{ category: "muninn", sinks: ["memory"] }, { category: ["logtape", "meta"], sinks: [] }],
      reset: true,
    });
    try {
      await handleProcessError(callParams({ error: new OpenAiCompatHttpError(429, '{"error":{"code":429}}') }));
    } finally {
      await reset();
    }
    expect(lines.join("\n")).toContain('API error 429: {"error":{"code":429}}');
    expect(lines.join("\n")).toContain("kind: busy");
  });

  describe("user-facing error message", () => {
    test.each<Platform>(["telegram", "slack_dm", "web"])("%s gets the kind's sentence and nothing of the error", async (platform) => {
      const say = mock(async (_: string) => {});
      await handleProcessError(callParams({
        error: new Error("<script>oops"),
        platform,
        say,
      }));
      expect(say).toHaveBeenCalledTimes(1);
      expect(say.mock.calls[0]![0]).toContain("Something went wrong. Try again.");
      expect(say.mock.calls[0]![0]).not.toContain("oops");
    });

    test("an error from outside the model call is never blamed on the model service", async () => {
      const say = mock(async (_: string) => {});
      const error = new Error("password authentication failed for user \"muninn\"");
      await handleProcessError(callParams({ error, say, fromModel: false }));
      await handleProcessError(callParams({ error, say, fromModel: true }));
      expect(say.mock.calls.map(([m]) => m)).toEqual([FAILURE_SENTENCES.other.en, FAILURE_SENTENCES.login.en]);
    });

    test("a half-written channel post in the kept text is not shown as an answer", async () => {
      const say = mock(async (_: string) => {});
      const error = new AnswerInterruptedError('Poster nå.\n<slack-post channel="#x">\nHalv', new Error("closed"));
      await handleProcessError(callParams({ error, say }));
      expect(say.mock.calls[0]![0]).toBe(`Poster nå.\n\n${FAILURE_SENTENCES.interrupted.en}`);
    });

    test("the sentence is sent even when it cannot be stored", async () => {
      saveSpy.mockImplementation(async () => { throw new Error("db down"); });
      const say = mock(async (_: string) => {});
      await handleProcessError(callParams({ say }));
      expect(say).toHaveBeenCalledTimes(1);
    });

    test("swallows say() rejections so the cleanup path still resolves", async () => {
      const say = mock(async (_: string) => { throw new Error("send failed"); });
      await expect(
        handleProcessError(callParams({ platform: "telegram", say })),
      ).resolves.toBeUndefined();
    });
  });
});

describe("lastCompletedPhase", () => {

  test("returns the last key with a defined duration in insertion order", () => {
    const summary: Record<string, number | undefined> = {};
    summary.prompt_build = 12;
    summary.claude = 340;
    summary.db_save_response = 4;
    expect(lastCompletedPhase(summary)).toBe("db_save_response");
  });

  test("skips trailing undefined entries when finding the last completed phase", () => {
    const summary: Record<string, number | undefined> = {};
    summary.prompt_build = 12;
    summary.claude = 340;
    summary.db_save_response = undefined;
    summary.send = undefined;
    expect(lastCompletedPhase(summary)).toBe("claude");
  });
});
