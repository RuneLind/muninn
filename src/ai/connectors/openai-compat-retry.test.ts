import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { configure, reset } from "@logtape/logtape";
import { executePrompt } from "./openai-compat.ts";
import { parseRetryAfter, withoutPromptText, type AnswerInterruptedError } from "./openai-compat-errors.ts";
import { retryClock, RETRY_AFTER_MAX_MS, RETRY_TURN_WAIT_MAX_MS, TurnRetry } from "./openai-compat-retry.ts";
import { classifyFailure } from "../failure.ts";
import type { StreamProgressEvent } from "../stream-parser.ts";
import type { BotConfig } from "../../bots/config.ts";
import type { Config } from "../../config.ts";
import { answerStep, startFakeUpstream, textChunk, toolCallChunk, type FakeUpstream, type UpstreamStep } from "../../test/fake-openai-upstream.ts";

/** A real `executePrompt` over a real socket to a scripted model service. The
 *  waits between retries are recorded instead of slept. */
const config = { claudeModel: "fallback-model", claudeTimeoutMs: 30_000 } as Config;
const PROMPT = "Hva er hovedstaden i Norge?";
const real = { ...retryClock };

let upstream: FakeUpstream;
let waits: number[] = [];
let logged: string[] = [];

beforeAll(async () => {
  upstream = startFakeUpstream();
  await configure({
    sinks: { memory: (r) => void logged.push(JSON.stringify([r.message, r.properties])) },
    loggers: [{ category: "muninn", sinks: ["memory"], lowestLevel: "debug" }, { category: ["logtape", "meta"], sinks: [] }],
  });
});
afterAll(async () => {
  upstream.stop();
  await reset();
});
beforeEach(() => {
  waits = [];
  logged = [];
  retryClock.random = () => 1;
  retryClock.sleep = async (ms) => void waits.push(ms);
});
afterEach(() => void Object.assign(retryClock, real));

const bot = (over: Partial<BotConfig> = {}) =>
  ({ name: "retry-bot", dir: "/nonexistent", baseUrl: upstream.baseUrl, model: "m", toolsDisabled: true, ...over }) as BotConfig;

async function run(steps: UpstreamStep[], over: Partial<BotConfig> = {}) {
  upstream.script(...steps);
  const events: StreamProgressEvent[] = [];
  const out = await executePrompt(PROMPT, config, bot(over), "Du er en bot.", (e) => void events.push(e)).then(
    (result) => ({ result, error: undefined }),
    (error: unknown) => ({ result: undefined, error }),
  );
  return {
    ...out,
    shown: events.flatMap((e) => (e.type === "text_delta" ? [e.text] : [])),
    toolStarts: events.filter((e) => e.type === "tool_start").length,
    requests: upstream.requests.length,
  };
}

const BUSY = { status: 429, body: JSON.stringify({ error: { code: 429, message: "Resource exhausted", status: "RESOURCE_EXHAUSTED" } }) };

describe("a model service that is busy or down", () => {
  test("429 then 200: one retry, the answer shown once, the same bytes sent twice", async () => {
    const r = await run([BUSY, answerStep("Oslo")]);
    expect(r.result?.result).toBe("Oslo");
    expect(r.shown).toEqual(["Oslo"]);
    expect(r.requests).toBe(2);
    expect(waits).toEqual([1_000]);
    expect(upstream.requests[1]!.rawBody).toBe(upstream.requests[0]!.rawBody);
  });

  test("429 with Retry-After waits that long; a longer one than the bound is not waited for", async () => {
    const asked = await run([{ ...BUSY, headers: { "Retry-After": "5" } }, answerStep("Oslo")]);
    expect(asked.result?.result).toBe("Oslo");
    expect(waits).toEqual([5_000]);

    waits = [];
    const tooLong = await run([{ ...BUSY, headers: { "Retry-After": String(RETRY_AFTER_MAX_MS / 1000 + 1) } }, answerStep("Oslo")]);
    expect(classifyFailure(tooLong.error)).toBe("busy");
    expect(tooLong.requests).toBe(1);
    expect(waits).toEqual([]);
  });

  test("503 for ever: four requests, seven seconds of waiting, then `down`", async () => {
    const r = await run([{ status: 503, body: "upstream connect error" }]);
    expect(r.requests).toBe(4);
    expect(waits).toEqual([1_000, 2_000, 4_000]);
    expect(classifyFailure(r.error)).toBe("down");
    expect(r.shown).toEqual([]);
  });

  test("the waits are shortened at random, by half at most", async () => {
    retryClock.random = () => 0;
    await run([{ status: 503 }]);
    expect(waits).toEqual([500, 1_000, 2_000]);
  });

  test("a connection closed before the first byte is retried", async () => {
    const r = await run([{ drop: true }, answerStep("Oslo")]);
    expect(r.result?.result).toBe("Oslo");
    expect(r.requests).toBe(2);
    const down = await run([{ drop: true }]);
    expect(down.requests).toBe(4);
    expect(classifyFailure(down.error)).toBe("down");
  });

  test("the turn's waits share one budget across its requests", async () => {
    const asking = (s: number): UpstreamStep => ({ ...BUSY, headers: { "Retry-After": String(s) } });
    const r = await run([asking(9), { chunks: [toolCallChunk("lookup")] }, asking(9), answerStep("Oslo")]);
    expect(RETRY_TURN_WAIT_MAX_MS).toBeLessThan(18_000);
    expect(waits).toEqual([9_000]);
    expect(r.requests).toBe(3);
    expect(classifyFailure(r.error)).toBe("busy");
  });

  test.each([400, 403, 404])("a %i is not retried", async (status) => {
    const r = await run([{ status, body: "no" }, answerStep("Oslo")]);
    expect(r.requests).toBe(1);
    expect(waits).toEqual([]);
    expect((r.error as Error).message).toContain(String(status));
  });
});

describe("a stream that breaks", () => {
  test("after half the text: no retry, and the error carries what was shown", async () => {
    const r = await run([{ chunks: [textChunk("Hovedstaden "), textChunk("er")], end: "cut" }, answerStep("Oslo")]);
    expect(r.requests).toBe(1);
    expect(r.shown.join("")).toBe("Hovedstaden er");
    expect((r.error as AnswerInterruptedError).partialText).toBe("Hovedstaden er");
    expect(classifyFailure(r.error)).toBe("interrupted");
    expect((r.error as Error).message).not.toContain("Hovedstaden");
  });

  test("on a connection an earlier request used: still one request, and the text once", async () => {
    const r = await run([{ ...BUSY, keepAlive: true }, { chunks: [textChunk("Hovedstaden er")], end: "cut" }, answerStep("Oslo")]);
    expect(r.requests).toBe(2);
    expect(r.shown).toEqual(["Hovedstaden er"]);
    expect(classifyFailure(r.error)).toBe("interrupted");
  });

  test("inside a tool call, before the tool has run: retried, and the tool runs once", async () => {
    const r = await run([
      { chunks: [toolCallChunk("lookup", '{"q":')], end: "cut" },
      { chunks: [toolCallChunk("lookup")] },
      answerStep("Oslo"),
    ]);
    expect(r.result?.result).toBe("Oslo");
    expect(r.requests).toBe(3);
    expect(r.toolStarts).toBe(1);
  });

  test("in the request after a tool ran: only that request is sent again", async () => {
    const r = await run([{ chunks: [toolCallChunk("lookup")] }, { chunks: [], end: "cut" }, answerStep("Oslo")]);
    expect(r.result?.result).toBe("Oslo");
    expect(r.toolStarts).toBe(1);
    expect(upstream.requests[2]!.rawBody).toBe(upstream.requests[1]!.rawBody);
  });

  test("a hidden <think> block cut before its end is not in the kept text", async () => {
    const r = await run([{ chunks: [textChunk("Vent. "), textChunk("<think>hemmelig")], end: "cut" }]);
    expect((r.error as AnswerInterruptedError).partialText).toBe("Vent.");
  });

  test("a stream that hangs after text ends as a timeout that keeps the text", async () => {
    const r = await run([{ chunks: [textChunk("Hovedstaden")], end: "hang" }], { timeoutMs: 100 });
    expect(classifyFailure(r.error)).toBe("timeout");
    expect((r.error as AnswerInterruptedError).partialText).toBe("Hovedstaden");
    expect(r.requests).toBe(1);
  });
});

describe("stopping a wait", () => {
  test("the request's time limit ends a wait at once, and nothing more is sent", async () => {
    retryClock.sleep = real.sleep;
    const started = performance.now();
    const r = await run([{ ...BUSY, headers: { "Retry-After": "9" } }, answerStep("Oslo")], { timeoutMs: 60 });
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(r.requests).toBe(1);
    expect(classifyFailure(r.error)).toBe("busy");
  });

  test("a caller's abort during the wait", async () => {
    retryClock.sleep = real.sleep;
    const abort = new AbortController();
    let sent = 0;
    upstream.script({ status: 503 });
    const { doStreamRequest } = await import("./openai-compat-stream.ts");
    const pending = new TurnRetry("b").run(() => {
      sent++;
      if (sent === 1) setTimeout(() => abort.abort(), 20);
      return doStreamRequest(`${upstream.baseUrl}/chat/completions`, {}, {}, 10_000, "m", bot(), undefined, abort.signal);
    }, abort.signal);
    await expect(pending).rejects.toThrow("503");
    expect(sent).toBe(1);
  });
});

describe("what is sent and what is logged", () => {
  test("an ordinary turn's request body, byte for byte", async () => {
    await run([answerStep("Oslo")]);
    expect(upstream.requests[0]!.rawBody).toBe(
      '{"model":"m","messages":[{"role":"system","content":"Du er en bot."},{"role":"user","content":"Hva er hovedstaden i Norge?"}],' +
        '"stream":true,"stream_options":{"include_usage":true},"max_tokens":8192}',
    );
  });

  test("each retry is logged with the provider's error, and an error that quotes the prompt is logged without it", async () => {
    const quoting = { error: { message: `Cannot handle "${PROMPT}" at index 1` } };
    const r = await run([BUSY, { status: 503, body: JSON.stringify(quoting) }]);
    const all = logged.join("\n") + (r.error as Error).message;
    expect(all).toContain("RESOURCE_EXHAUSTED");
    expect(all).toContain("Cannot handle");
    expect(all).not.toContain("hovedstaden");
  });

  test("the error message drops what it quotes from the prompt, escaped or cut, and keeps the rest", () => {
    const messages = [{ role: "user", content: 'Første linje "sitat"\nandre linje som er lang' }, { role: "user", content: "kort" }];
    expect(withoutPromptText('bad: "linje \\"sitat\\"\\nandre linje" (kort)', messages)).toBe('bad: "[prompt text]" ([prompt text])');
    expect(withoutPromptText("Resource exhausted", messages)).toBe("Resource exhausted");
    expect(withoutPromptText("x", undefined)).toBe("x");
  });

  test("Retry-After: seconds, a date, or nothing usable", () => {
    expect(parseRetryAfter("3")).toBe(3_000);
    expect(parseRetryAfter("Thu, 01 Jan 1970 00:00:09 GMT", 4_000)).toBe(5_000);
    expect(parseRetryAfter("Thu, 01 Jan 1970 00:00:01 GMT", 4_000)).toBe(0);
    expect(parseRetryAfter("soon")).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
  });
});
