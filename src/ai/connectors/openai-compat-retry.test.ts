import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { configure, reset } from "@logtape/logtape";
import { executePrompt } from "./openai-compat.ts";
import { parseRetryAfter, withoutPromptText } from "./openai-compat-errors.ts";
import { retryClock, RETRY_AFTER_MAX_MS, RETRY_TURN_WAIT_MAX_MS, TurnRetry } from "./openai-compat-retry.ts";
import { classifyFailure } from "../failure.ts";
import { ShownText } from "../../core/shown-text.ts";
import type { StreamProgressEvent } from "../stream-parser.ts";
import type { BotConfig } from "../../bots/config.ts";
import type { Config } from "../../config.ts";
import { answerStep, finishChunk, startFakeUpstream, textChunk, toolCallChunk, type FakeUpstream, type UpstreamStep } from "../../test/fake-openai-upstream.ts";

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
  const kept = new ShownText();
  const out = await executePrompt(PROMPT, config, bot(over), "Du er en bot.", kept.follow((e) => void events.push(e))).then(
    (result) => ({ result, error: undefined }),
    (error: unknown) => ({ result: undefined, error }),
  );
  return {
    ...out,
    shown: events.flatMap((e) => (e.type === "text_delta" ? [e.text] : [])),
    toolStarts: events.filter((e) => e.type === "tool_start").length,
    requests: upstream.requests.length,
    /** What the turn keeps of the answer when it fails. */
    kept: kept.text(),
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

test("the kind is read from the whole error body, before the prompt and the rest of it are taken out", async () => {
  upstream.script({ status: 400, body: JSON.stringify({ error: { message: `${"x".repeat(5_000)} the prompt is too long for this model` } }) });
  const error = await executePrompt("why do I see «the prompt is too long for this model»", config, bot()).catch((e) => e);
  expect((error as Error).message).not.toContain("too long");
  expect(classifyFailure(error)).toBe("too_long");
});

describe("a stream that breaks", () => {
  test("after half the text: no retry, and what was shown is kept", async () => {
    const r = await run([{ chunks: [textChunk("Hovedstaden "), textChunk("er")], end: "cut" }, answerStep("Oslo")]);
    expect(r.requests).toBe(1);
    expect(r.shown.join("")).toBe("Hovedstaden er");
    expect(r.kept).toBe("Hovedstaden er");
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
    expect(r.kept).toBe("Vent.");
  });

  test("a <think> tag that arrives in two pieces hides its reasoning too, and text about the tag is kept", async () => {
    const split = await run([{ chunks: [textChunk("<th"), textChunk("ink>hemmelig</th"), textChunk("ink>Vent.")], end: "cut" }]);
    expect(split.kept).toBe("Vent.");
    const about = await run([{ chunks: [textChunk("Merket <"), textChunk("think> er")], end: "cut" }]);
    expect(about.kept).toBe("Merket <think> er");
  });

  test("a stream that hangs after text ends as a timeout that keeps the text", async () => {
    const r = await run([{ chunks: [textChunk("Hovedstaden")], end: "hang" }], { timeoutMs: 100 });
    expect(classifyFailure(r.error)).toBe("timeout");
    expect(r.kept).toBe("Hovedstaden");
    expect(r.requests).toBe(1);
  });
});

describe("how a stream ends", () => {
  const think = { choices: [{ delta: { reasoning: "Jeg må slå opp" } }] };
  const ARRIVED = {
    nothing: [],
    "reasoning only": [think],
    text: [textChunk("Det er ")],
    "half a tool call": [toolCallChunk("lookup", '{"q":')],
    "a whole tool call": [toolCallChunk("lookup", '{"q":1}')],
  };
  type Arrived = keyof typeof ARRIVED;
  type Mark = "finish_reason stop" | "[DONE]" | "null finish_reason" | "no mark, known to send one" | "no mark";
  type End = "clean" | "broken";
  let models = 0;

  /** The turn's outcome in one line. The second request gets a whole answer. */
  async function outcome(chunks: unknown[], mark: Mark, end: End): Promise<string> {
    // What a server is known to send is kept per model, so each case has its own.
    const model = `model-${++models}`;
    if (mark === "no mark, known to send one") await run([{ chunks: [textChunk("før"), finishChunk("stop")] }], { model });
    waits = [];
    const marks = mark === "finish_reason stop" ? [finishChunk("stop")] : mark === "null finish_reason" ? [finishChunk(null)] : [];
    const done = mark === "[DONE]";
    const step: UpstreamStep = { chunks: [...chunks, ...marks], end: end === "clean" ? (done ? "done" : "clean") : done ? "done-cut" : "cut" };
    const later = globalThis.setTimeout;
    // The wait before an empty answer is asked for again.
    globalThis.setTimeout = ((fn: () => void, ms?: number) => later(fn, ms === 2_000 ? 0 : ms)) as typeof setTimeout;
    const r = await run([step, answerStep("Oslo")], { model }).finally(() => void (globalThis.setTimeout = later));
    if (r.error) return `${classifyFailure(r.error)}: ${JSON.stringify(r.kept)}`;
    if (r.toolStarts) return "the tool runs";
    if (r.requests === 1) return `answer: ${JSON.stringify(r.result!.result)}`;
    return waits.length ? "sent again" : "empty, asked again";
  }

  const ended: Record<Arrived, string> = {
    nothing: "empty, asked again",
    "reasoning only": 'answer: "Jeg må slå opp"',
    text: 'answer: "Det er"',
    "half a tool call": "the tool runs",
    "a whole tool call": "the tool runs",
  };
  const cut: Record<Arrived, string> = {
    nothing: "sent again",
    "reasoning only": 'interrupted: ""',
    text: 'interrupted: "Det er"',
    "half a tool call": "sent again",
    "a whole tool call": "sent again",
  };
  const TABLE: [Mark, End, Record<Arrived, string>][] = [
    ["finish_reason stop", "clean", ended],
    ["finish_reason stop", "broken", ended],
    ["[DONE]", "clean", ended],
    ["[DONE]", "broken", ended],
    ["null finish_reason", "clean", cut],
    ["null finish_reason", "broken", cut],
    ["no mark, known to send one", "clean", cut],
    ["no mark, known to send one", "broken", cut],
    ["no mark", "clean", { ...ended, "half a tool call": "sent again" }],
    ["no mark", "broken", cut],
  ];
  const cases = TABLE.flatMap(([mark, end, by]) => (Object.keys(ARRIVED) as Arrived[]).map((arrived) => [mark, end, arrived, by[arrived]] as const));
  test.each(cases)("%s, %s end, %s: %s", async (mark, end, arrived, expected) => {
    expect(await outcome(ARRIVED[arrived], mark, end)).toBe(expected);
  });

  test("a tool call with no arguments is whole, also from a server that sends no mark", async () => {
    expect(await outcome([toolCallChunk("lookup", "")], "no mark", "clean")).toBe("the tool runs");
  });

  test("a call half sent beside shown text fails the turn with that text", async () => {
    expect(await outcome([textChunk("Jeg slår opp."), ...ARRIVED["half a tool call"]], "no mark", "clean")).toBe('interrupted: "Jeg slår opp."');
  });

  test("reasoning in a closed <think> block is no start of an answer; text after it is", async () => {
    const closed = textChunk("<think>Jeg må slå opp</think>\n");
    expect(await outcome([closed], "no mark", "broken")).toBe('interrupted: ""');
    expect(await outcome([closed, textChunk("Det er ")], "no mark", "broken")).toBe('interrupted: "Det er"');
    expect(await outcome([think, textChunk("Det er ")], "no mark", "broken")).toBe('interrupted: "Det er"');
  });

  test("a server that never closes a finished stream still gives its answer, at the time limit", async () => {
    const r = await run([{ chunks: [textChunk("Oslo"), finishChunk("stop")], end: "hang" }], { timeoutMs: 100 });
    expect(r.result?.result).toBe("Oslo");
  });

  // Their own failure kinds come later; until then a clean end is an answer and a broken one a cut.
  test.each([["length", finishChunk("length")], ["content_filter", finishChunk("content_filter")], ["error event", { error: { message: "x" } }]])(
    "%s: handled as before", async (_name, chunk) => {
      const text = [textChunk("Det er "), chunk];
      const half = [...ARRIVED["half a tool call"], chunk];
      for (const mark of ["[DONE]", "no mark, known to send one"] as const) {
        expect(await outcome(text, mark, "clean")).toBe('answer: "Det er"');
        expect(await outcome(half, mark, "clean")).toBe("the tool runs");
        expect(await outcome(text, mark, "broken")).toBe('interrupted: "Det er"');
        expect(await outcome(half, mark, "broken")).toBe("sent again");
      }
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
