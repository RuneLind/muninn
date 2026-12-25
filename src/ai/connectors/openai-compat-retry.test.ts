import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { configure, reset } from "@logtape/logtape";
import { executePrompt } from "./openai-compat.ts";
import { createAuthorizer } from "./openai-compat-auth.ts";
import { loggedErrorBody, OpenAiCompatHttpError, parseRetryAfter } from "./openai-compat-errors.ts";
import { MAX_REQUESTS_PER_ROUND, retryClock, TURN_WAIT_MAX_MS, TurnRetry } from "./openai-compat-retry.ts";
import { classifyFailure } from "../failure.ts";
import { vertexTokens } from "../vertex-access.ts";
import * as articleJobs from "../../article/state.ts";
import { summarizeArticle } from "../../article/summarizer.ts";
import { ShownText } from "../../core/shown-text.ts";
import { buildProgressCallback } from "../../core/progress-callbacks.ts";
import * as citations from "../../db/research-citations.ts";
import { createProgressCallback } from "../../observability/agent-status.ts";
import { streamResearchAnswer, type AnswerEvent } from "../../research/ask.ts";
import { silentTracer } from "../../test/one-shot-drive.ts";
import { BLANK_SUMMARY_ERROR } from "../../utils/summary-parser.ts";
import * as research from "../research-knowledge.ts";
import type { StreamProgressCallback, StreamProgressEvent } from "../stream-parser.ts";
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

/** No `toolsDisabled`: most of these need the tool loop. */
const bot = (over: Partial<BotConfig> = {}) =>
  ({ name: "retry-bot", dir: "/nonexistent", baseUrl: upstream.baseUrl, model: "m", ...over }) as BotConfig;

async function run(steps: UpstreamStep[], over: Partial<BotConfig> = {}, reader: Pick<StreamProgressCallback, "textUnseen"> = {}) {
  upstream.script(...steps);
  const events: StreamProgressEvent[] = [];
  const kept = new ShownText();
  const onProgress: StreamProgressCallback = Object.assign((e: StreamProgressEvent) => void events.push(e), reader);
  const out = await executePrompt(PROMPT, config, bot(over), "Du er en bot.", kept.follow(onProgress)).then(
    (result) => ({ result, error: undefined }),
    (error: unknown) => ({ result: undefined, error }),
  );
  return {
    ...out,
    shown: events.flatMap((e) => (e.type === "text_delta" ? [e.text] : [])),
    waiting: events.flatMap((e) => (e.type === "waiting" ? [e.text] : [])),
    toolStarts: events.filter((e) => e.type === "tool_start").length,
    events,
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

  test("Retry-After: 50 turns told the same wait come back after it, spread out", async () => {
    let turn = 0;
    retryClock.random = () => turn / 50;
    for (; turn < 50; turn++) {
      const r = await run([{ ...BUSY, headers: { "Retry-After": "2" } }, answerStep("Oslo")]);
      expect(r.result?.result).toBe("Oslo");
    }
    expect(Math.min(...waits)).toBeGreaterThanOrEqual(2_000);
    expect(new Set(waits).size).toBe(50);
    expect(Math.max(...waits) - Math.min(...waits)).toBeGreaterThanOrEqual(450);
  });

  test("a Retry-After longer than the turn may wait is not waited for", async () => {
    const tooLong = await run([{ ...BUSY, headers: { "Retry-After": String(TURN_WAIT_MAX_MS / 1000) } }, answerStep("Oslo")]);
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
    expect(TURN_WAIT_MAX_MS).toBeLessThan(18_000);
    expect(waits).toEqual([10_000]);
    expect(r.requests).toBe(3);
    expect(classifyFailure(r.error)).toBe("busy");
  });

  test("the waits of all rounds add up", async () => {
    const asking: UpstreamStep = { ...BUSY, headers: { "Retry-After": "5" } };
    const tool: UpstreamStep = { chunks: [toolCallChunk("lookup")] };
    const r = await run([asking, tool, asking, tool, asking, answerStep("Oslo")]);
    expect([waits, r.requests, classifyFailure(r.error)]).toEqual([[6_000, 6_000], 5, "busy"]);
  });

  // `empty`: a whole stream with no answer in it.
  const empty: UpstreamStep = { chunks: [finishChunk("stop")] };
  const down: UpstreamStep = { status: 503 };
  const drop: UpstreamStep = { drop: true };
  test.each<[string, UpstreamStep[], string]>([
    ["empty answers", [empty], "an empty answer"],
    ["an empty answer, then 503", [empty, down], "down"],
    ["503, then empty answers", [down, down, empty], "down"],
    ["empty answers and 429 in turn", [empty, BUSY, empty, BUSY, empty, BUSY], "busy"],
    ["a lost connection, 503, an empty answer, 429", [drop, down, empty, BUSY], "busy"],
  ])("one round never asks more than four times: %s", async (_, steps, end) => {
    const r = await run(steps);
    expect(r.requests).toBe(4);
    expect(MAX_REQUESTS_PER_ROUND).toBe(4);
    expect(waits).toEqual([1_000, 2_000, 4_000]);
    expect(r.error ? classifyFailure(r.error) : `an empty answer${r.result!.result}`).toBe(end);
  });

  test("the wait for an empty answer takes from the same budget", async () => {
    const asked: UpstreamStep = { ...BUSY, headers: { "Retry-After": "8" } };
    const r = await run([asked, empty, empty, empty]);
    expect(waits).toEqual([9_000, 2_000, 4_000]);
    expect(waits.reduce((a, b) => a + b)).toBe(TURN_WAIT_MAX_MS);
    expect([r.requests, classifyFailure(r.error)]).toEqual([4, "busy"]);
    waits = [];
    const over = await run([empty, { ...asked, headers: { "Retry-After": "13" } }, answerStep("Oslo")]);
    expect([over.requests, waits, classifyFailure(over.error)]).toEqual([2, [1_000], "busy"]);
  });

  test("the rounds of one turn are counted apart", async () => {
    const r = await run([down, down, down, { chunks: [toolCallChunk("lookup")] }, down, down, answerStep("Oslo")]);
    expect(r.result?.result).toBe("Oslo");
    expect(r.requests).toBe(7);
  });

  test("the person is told of a wait longer than two seconds, and of no shorter one", async () => {
    expect((await run([down, down, answerStep("Oslo")])).waiting).toEqual([]);
    expect((await run([down])).waiting).toEqual(["Waiting for the model service..."]);
    process.env.MUNINN_PROFILE = "nais";
    try {
      expect((await run([down])).waiting).toEqual(["Venter på modelltjenesten..."]);
    } finally {
      delete process.env.MUNINN_PROFILE;
    }
  });

  test.each([400, 403, 404])("a %i is not retried", async (status) => {
    const r = await run([{ status, body: "no" }, answerStep("Oslo")]);
    expect(r.requests).toBe(1);
    expect(waits).toEqual([]);
    expect((r.error as Error).message).toContain(String(status));
  });
});

test("a call without a name is still dropped in a run that has tools", async () => {
  const step: UpstreamStep = { chunks: [textChunk("Oslo"), { choices: [{ delta: { tool_calls: [{ id: "c1", function: { arguments: "{}" } }] } }] }] };
  const r = await run([step]);
  expect([r.result?.result, r.requests, r.toolStarts]).toEqual(["Oslo", 1, 0]);
});

test("the kind is read from more of the error body than the log keeps", async () => {
  upstream.script({ status: 400, body: JSON.stringify({ error: { message: `${"x".repeat(1_000)} the prompt is too long for this model` } }) });
  const error = await executePrompt("why do I see «the prompt is too long for this model»", config, bot()).catch((e) => e);
  expect((error as Error).message).not.toContain("too long");
  expect(classifyFailure(error)).toBe("too_long");
});

describe("a tool call in a run that asked for no tools is an empty reply", () => {
  const reasoning = { choices: [{ delta: { reasoning_content: "I should look up the page first." } }] };
  const call = (...beside: unknown[]): UpstreamStep => ({ chunks: [...beside, toolCallChunk("zebra_find", '{"q":"giraffe"}'), finishChunk("tool_calls")] });
  const nameless = (toolCall: unknown): UpstreamStep => ({ chunks: [textChunk("Let me look that up."), { choices: [{ delta: { tool_calls: [toolCall] } }] }, finishChunk("tool_calls")] });
  const SHAPES: [string, UpstreamStep][] = [
    ["alone", call()],
    ["beside narration", call(textChunk("Let me look that up."))],
    ["beside reasoning", call(reasoning)],
    ["beside both", call(reasoning, textChunk("Let me look that up."))],
    ["without a name, beside narration", nameless({ id: "c1", type: "function", function: { arguments: '{"q":"giraffe"}' } })],
    ["with nothing but arguments, beside narration", nameless({ function: { arguments: '{"q":"giraffe"}' } })],
  ];

  let ingested: { summary: string }[] = [];
  const huginn = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      ingested.push((await req.json()) as { summary: string });
      return Response.json({ file_path: "ai/general/Invented.md", similar: [] });
    },
  });
  afterAll(() => huginn.stop(true));
  const appConfig = { ...config, knowledgeApiUrl: `http://127.0.0.1:${huginn.port}`, tracingEnabled: false } as Config;

  async function capture(...steps: UpstreamStep[]) {
    upstream.script(...steps);
    ingested = [];
    const id = articleJobs.createJob("Invented", "https://example.org/invented", "");
    await summarizeArticle(id, "Invented", "https://example.org/invented", "", "Invented body.", appConfig, bot({ connector: "openai-compat" }));
    return articleJobs.getJob(id)!;
  }

  test.each(SHAPES)("%s, then an answer: the answer is the result, and the call is in no event and no log line", async (_, step) => {
    const r = await run([step, answerStep("Oslo")], { toolsDisabled: true });
    expect(r.result).toMatchObject({ result: "Oslo", numTurns: 1 });
    expect([r.requests, waits]).toEqual([2, [1_000]]);
    expect(r.kept).toBe("Oslo");
    expect(logged.filter((l) => l.includes("called a tool"))).toHaveLength(1);
    expect(JSON.stringify([logged, r.events, r.result])).not.toMatch(/zebra|giraffe/);
  });

  test.each(SHAPES)("%s, every time: an empty text after the last request", async (_, step) => {
    const r = await run([step], { toolsDisabled: true });
    expect(r.result).toMatchObject({ result: "", numTurns: 1 });
    expect(r.result!.toolCalls).toBeUndefined();
    expect([r.requests, r.toolStarts]).toEqual([MAX_REQUESTS_PER_ROUND, 0]);
  });

  test("no request is sent after the time limit", async () => {
    retryClock.sleep = real.sleep;
    const r = await run([call(textChunk("Let me look that up."))], { toolsDisabled: true, timeoutMs: 200 });
    expect(classifyFailure(r.error)).toBe("timeout");
    await Bun.sleep(1_100);
    expect(upstream.requests).toHaveLength(1);
  });

  test.each(SHAPES)("%s, then a summary: a capture saves the summary", async (_, step) => {
    const job = await capture(step, answerStep("CATEGORY: ai/general\n\nSUMMARY:\n- Invented point."));
    expect(job).toMatchObject({ status: "complete", summary: "- Invented point." });
    expect(ingested.map((i) => i.summary)).toEqual(["- Invented point."]);
    expect(upstream.requests).toHaveLength(2);
  });

  test.each(SHAPES)("%s, every time: a capture fails and saves nothing", async (_, step) => {
    expect(await capture(step)).toMatchObject({ status: "error", error: BLANK_SUMMARY_ERROR });
    expect(ingested).toEqual([]);
  });

  /** The events of a research question whose model answers with `steps`, and what is stored of it. */
  async function ask(...steps: UpstreamStep[]) {
    const hit = { collection: "wiki", id: "Oslo.md", title: "Oslo", relevance: 0.9, matchedChunks: [{ content: "Oslo is the capital." }], viaSubQuestion: ["q"] };
    const found = spyOn(research, "researchKnowledge").mockResolvedValue({
      results: [hit],
      decomposition: { subQuestions: ["q"], rationale: "", passthrough: true, haikuMs: 1 },
      subSearches: [{ subQuestion: "q", durationMs: 1, resultCount: 1, lowConfidence: false }],
      traceId: "t",
    });
    const kept = spyOn(citations, "persistResearchCitations").mockResolvedValue(undefined);
    const hangs = steps.some((step) => "end" in step && step.end === "hang");
    const tracer = silentTracer();
    const finish = spyOn(tracer, "finish");
    try {
      upstream.script(...steps);
      const events: AnswerEvent[] = [];
      await streamResearchAnswer({ question: PROMPT, config: appConfig, botConfig: bot({ connector: "openai-compat", ...(hangs && { timeoutMs: 200 }) }), tracer }, (e) => void events.push(e));
      return { events, stored: kept.mock.calls.length, traced: finish.mock.calls.map(([status]) => status) };
    } finally {
      found.mockRestore();
      kept.mockRestore();
    }
  }

  test.each(SHAPES)("%s, then an answer: the research answer is the answer", async (_, step) => {
    const { events, stored, traced } = await ask(step, answerStep("Oslo [1]."));
    expect(events.at(-1)).toMatchObject({ type: "done", answer: "Oslo [1].", cited: [1] });
    expect([stored, traced]).toEqual([1, ["ok"]]);
  });

  test.each(SHAPES)("%s, every time: a research question ends in an error, and nothing is stored as cited", async (_, step) => {
    const { events, stored, traced } = await ask(step);
    expect(events.filter((e) => e.type === "done" || e.type === "error")).toEqual([{ type: "error", message: "Something went wrong. Try again.", noAnswer: true }]);
    expect([stored, traced, upstream.requests.length]).toEqual([0, ["error"], MAX_REQUESTS_PER_ROUND]);
  });

  const NARRATED = call(textChunk("Let me look that up."));
  const NARRATED_CUT = [textChunk("Let me look that up."), toolCallChunk("zebra_find", '{"q":"giraffe"}')];
  const NARRATED_HALF_CALL = [textChunk("Let me look that up."), toolCallChunk("zebra_find", '{"q":')];
  const DOWN: UpstreamStep = { status: 503 };
  const HALF: UpstreamStep = { chunks: [textChunk("Oslo is")], end: "cut" };
  test.each<[string, UpstreamStep[], true | undefined]>([
    ["narration, then a refusal", [NARRATED, { status: 400 }], true],
    ["narration, then an outage", [NARRATED, DOWN], true],
    ["narration three times, then an outage", [NARRATED, NARRATED, NARRATED, DOWN], true],
    ["an outage, then narration until the last try", [DOWN, NARRATED], true],
    ["narration beside a call, and the connection is cut", [{ chunks: NARRATED_CUT, end: "cut" }], true],
    ["narration beside a call that is cut, with a clean end", [{ chunks: NARRATED_HALF_CALL, end: "clean" }], true],
    ["narration beside a call, and the server hangs", [{ chunks: NARRATED_CUT, end: "hang" }], true],
    ["a call that is cut, then half an answer", [{ chunks: NARRATED_CUT, end: "cut" }, HALF], undefined],
    ["narration, then reasoning that is cut, then an outage", [NARRATED, { chunks: [reasoning], end: "cut" }, DOWN], true],
    ["narration, then a blank reply, then a refusal", [NARRATED, { chunks: [textChunk("\n"), finishChunk("stop")] }, { status: 400 }], true],
    ["an empty reply, every time", [{ chunks: [finishChunk("stop")] }], true],
    ["narration, then half an answer", [NARRATED, HALF], undefined],
    ["half an answer", [HALF], undefined],
    ["an outage, and no text", [DOWN], undefined],
  ])("%s: the page takes the text away only when none of it is an answer", async (_, steps, noAnswer) => {
    expect((await ask(...steps)).events.at(-1)).toEqual({ type: "error", message: expect.any(String), ...(noAnswer && { noAnswer }) });
  });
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

describe("a stream that breaks after text nobody saw", () => {
  const half: UpstreamStep = { chunks: [textChunk("Hovedstaden "), textChunk("er")], end: "cut" };
  const unseen = { textUnseen: true } as const;

  test("is sent again, and the answer is whole", async () => {
    const r = await run([half, answerStep("Oslo")], {}, unseen);
    expect(r.result?.result).toBe("Oslo");
    expect(r.requests).toBe(2);
    expect(r.kept).toBe("Oslo");
  });

  test("ends as a cut-off answer with the last try's text, once", async () => {
    const r = await run([half], {}, unseen);
    expect(r.requests).toBe(4);
    expect(classifyFailure(r.error)).toBe("interrupted");
    expect(r.kept).toBe("Hovedstaden er");
  });

  const withReasoning: UpstreamStep = { chunks: [{ choices: [{ delta: { reasoning: "Jeg må slå opp i det store leksikonet" } }] }, textChunk("Hoved")], end: "cut" };
  test("keeps the text when no later try brings any, and drops only the broken round's", async () => {
    expect((await run([half, { status: 503 }], {}, unseen)).kept).toBe("Hovedstaden er");
    const rounds = await run([{ chunks: [textChunk("Jeg slår opp."), toolCallChunk("lookup")] }, withReasoning, { status: 503 }, half], {}, unseen);
    expect(rounds.kept).toBe("Jeg slår opp.\n\nHovedstaden er");
  });

  test("leaves nothing when a later try brings only a tool call, and stays when one brings a blank line or <think>", async () => {
    const tool: UpstreamStep = { chunks: [toolCallChunk("lookup")] };
    expect((await run([half, tool, { status: 503 }], {}, unseen)).kept).toBe("");
    for (const blank of [["\n"], ["<th", "ink>hm"]]) {
      expect((await run([half, { chunks: blank.map(textChunk), end: "cut" }], {}, unseen)).kept).toBe("Hovedstaden er");
    }
  });

  test("is not sent again past the time limit", async () => {
    const r = await run([{ chunks: [textChunk("Hovedstaden")], end: "hang" }, answerStep("Oslo")], { timeoutMs: 100 }, unseen);
    expect([r.requests, classifyFailure(r.error), r.kept]).toEqual([1, "timeout", "Hovedstaden"]);
  });

  test("who sees the text: only a turn with a live view does", async () => {
    const noop = () => {};
    const readers: [string, StreamProgressCallback | undefined, number][] = [
      ["no callback", undefined, 2],
      ["a scheduled task", createProgressCallback("none", "running_task"), 2],
      ["nothing but the dashboard", buildProgressCallback({}, "none"), 2],
      ["Telegram", buildProgressCallback({ onToolStatus: noop }, "none"), 2],
      ["Slack", buildProgressCallback({ setStatus: async () => {} }, "none"), 2],
      ["the web chat", buildProgressCallback({ onTextDelta: noop, setStatus: async () => {} }, "none"), 1],
      ["any other callback", noop, 1],
    ];
    for (const [who, onProgress, requests] of readers) {
      for (const callback of onProgress ? [onProgress, new ShownText().follow(onProgress)] : [undefined]) {
        upstream.script(half, answerStep("Oslo"));
        await executePrompt(PROMPT, config, bot(), undefined, callback).catch(() => {});
        expect([who, upstream.requests.length]).toEqual([who, requests]);
      }
    }
  });
});

test("the status line says the turn waits, until the answer starts", async () => {
  const statuses: string[] = [];
  const report = buildProgressCallback({ setStatus: async (s) => void statuses.push(s) }, "none");
  upstream.script({ ...BUSY, headers: { "Retry-After": "3" } }, answerStep("Oslo"));
  await executePrompt(PROMPT, config, bot(), undefined, report);
  expect(statuses).toEqual(["Waiting for the model service...", "Writing response..."]);
});

describe("how a stream ends", () => {
  const think = { choices: [{ delta: { reasoning: "Jeg må slå opp" } }] };
  const ARRIVED = {
    nothing: [],
    "reasoning only": [think],
    text: [textChunk("Det er ")],
    "half a tool call": [toolCallChunk("lookup", '{"q":')],
    "a whole tool call": [toolCallChunk("lookup", '{"q":1}')],
    "a whole call, bad JSON": [toolCallChunk("lookup", '{"q": "a "b" c"}')],
  };
  type Arrived = keyof typeof ARRIVED;
  type Mark = "finish_reason stop" | "[DONE]" | "null finish_reason" | "no mark";
  type End = "clean" | "broken";

  /** The turn's outcome in one line. The second request gets a whole answer. */
  async function outcome(chunks: unknown[], mark: Mark, end: End): Promise<string> {
    const marks = mark === "finish_reason stop" ? [finishChunk("stop")] : mark === "null finish_reason" ? [finishChunk(null)] : [];
    const done = mark === "[DONE]";
    const step: UpstreamStep = { chunks: [...chunks, ...marks], end: end === "clean" ? (done ? "done" : "clean") : done ? "done-cut" : "cut" };
    const r = await run([step, answerStep("Oslo")]);
    if (r.error) return `${classifyFailure(r.error)}: ${JSON.stringify(r.kept)}`;
    if (r.toolStarts) return "the tool runs";
    if (r.requests === 1) return `answer: ${JSON.stringify(r.result!.result)}`;
    return "sent again";
  }

  const ended: Record<Arrived, string> = {
    nothing: "sent again",
    "reasoning only": 'answer: "Jeg må slå opp"',
    text: 'answer: "Det er"',
    "half a tool call": "the tool runs",
    "a whole tool call": "the tool runs",
    "a whole call, bad JSON": "the tool runs",
  };
  const cut: Record<Arrived, string> = {
    nothing: "sent again",
    "reasoning only": "sent again",
    text: 'interrupted: "Det er"',
    "half a tool call": "sent again",
    "a whole tool call": "sent again",
    "a whole call, bad JSON": "sent again",
  };
  const TABLE: [Mark, End, Record<Arrived, string>][] = [
    ["finish_reason stop", "clean", ended],
    ["finish_reason stop", "broken", ended],
    ["[DONE]", "clean", ended],
    ["[DONE]", "broken", ended],
    ["no mark", "clean", { ...ended, "half a tool call": "sent again" }],
    ["no mark", "broken", cut],
    ["null finish_reason", "clean", { ...ended, "half a tool call": "sent again" }],
    ["null finish_reason", "broken", cut],
  ];
  const cases = TABLE.flatMap(([mark, end, by]) => (Object.keys(ARRIVED) as Arrived[]).map((arrived) => [mark, end, arrived, by[arrived]] as const));
  test.each(cases)("%s, %s end, %s: %s", async (mark, end, arrived, expected) => {
    expect(await outcome(ARRIVED[arrived], mark, end)).toBe(expected);
  });

  test("a tool call with no arguments is whole, also from a server that sends no mark", async () => {
    expect(await outcome([toolCallChunk("lookup", "")], "no mark", "clean")).toBe("the tool runs");
  });

  test("a second call cut halfway, after a whole first one: neither runs", async () => {
    const second = { choices: [{ delta: { tool_calls: [{ index: 1, id: "c2", type: "function", function: { name: "lookup", arguments: '{"q":' } }] } }] };
    expect(await outcome([toolCallChunk("lookup", '{"q":1}'), second], "no mark", "clean")).toBe("sent again");
  });

  test("a call cut halfway whose arguments begin with white space", async () => {
    expect(await outcome([toolCallChunk("lookup", ' \n{"q":')], "no mark", "clean")).toBe("sent again");
  });

  test("a call half sent beside shown text fails the turn with that text", async () => {
    expect(await outcome([textChunk("Jeg slår opp."), ...ARRIVED["half a tool call"]], "no mark", "clean")).toBe('interrupted: "Jeg slår opp."');
  });

  test("reasoning in a closed <think> block is no start of an answer; text after it is", async () => {
    const closed = textChunk("<think>Jeg må slå opp</think>\n");
    expect(await outcome([closed], "no mark", "broken")).toBe("sent again");
    expect(await outcome([closed, textChunk("Det er ")], "no mark", "broken")).toBe('interrupted: "Det er"');
    expect(await outcome([think, textChunk("Det er ")], "no mark", "broken")).toBe('interrupted: "Det er"');
  });

  test("a server that never closes a finished stream still gives its answer, at the time limit", async () => {
    const r = await run([{ chunks: [textChunk("Oslo"), finishChunk("stop")], end: "hang" }], { timeoutMs: 100 });
    expect(r.result?.result).toBe("Oslo");
  });

  test("one marked answer makes no later one without a mark a failure", async () => {
    await outcome(ARRIVED.text, "finish_reason stop", "clean");
    expect(await outcome(ARRIVED.text, "no mark", "clean")).toBe('answer: "Det er"');
  });

  test.each([["not an object", "Oslo"], ["text after the object", '{"q":1}</tool_call>'], ["a call cut inside a nested object's parent", '{"a":{"b":1},"c":']])(
    "arguments that may be whole go to the tool loop: %s", async (_, args) => {
      expect(await outcome([toolCallChunk("lookup", args)], "no mark", "clean")).toBe("the tool runs");
      expect(upstream.requests).toHaveLength(2);
      expect(upstream.requests[1]!.rawBody).toContain(JSON.stringify(args));
    });

  test("reasoning, a line break and then a cut: the reasoning is not shown as an answer", async () => {
    const down = await run([{ chunks: [think, textChunk("\n")], end: "cut" }]);
    expect([down.requests, classifyFailure(down.error), down.kept]).toEqual([4, "down", ""]);
  });

  // Its own failure kind comes later; until then it says nothing about the end.
  test("an error event changes nothing", async () => {
    const chunks = [textChunk("Det er "), { error: { message: "x" } }];
    expect(await outcome(chunks, "no mark", "clean")).toBe('answer: "Det er"');
    expect(await outcome(chunks, "no mark", "broken")).toBe('interrupted: "Det er"');
  });
});

describe("stopping a wait", () => {
  test("one time limit covers all the requests of a round", async () => {
    retryClock.sleep = (_, signal) => real.sleep(120, signal);
    const started = performance.now();
    const r = await run([{ chunks: [finishChunk("stop")] }, { chunks: [], end: "hang" }], { timeoutMs: 150 });
    expect(performance.now() - started).toBeLessThan(240);
    expect([r.requests, classifyFailure(r.error)]).toEqual([2, "timeout"]);
  });

  test("the request's time limit ends a wait at once, and nothing more is sent", async () => {
    retryClock.sleep = real.sleep;
    const started = performance.now();
    const r = await run([{ ...BUSY, headers: { "Retry-After": "9" } }, answerStep("Oslo")], { timeoutMs: 60 });
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(r.requests).toBe(1);
    expect(classifyFailure(r.error)).toBe("busy");
  });

  test("a limit that ends the wait after an empty answer is named in the error", async () => {
    retryClock.sleep = real.sleep;
    const r = await run([{ chunks: [finishChunk("stop")] }], { timeoutMs: 60 });
    expect([r.requests, (r.error as Error).message]).toEqual([1, "OpenAI-compat request timed out after 60ms"]);
  });

  test("no wait is begun after the limit, and none is spoken of", async () => {
    const abort = new AbortController();
    const events: string[] = [];
    const pending = new TurnRetry("b", 10_000, (e) => void events.push(e.type)).round(createAuthorizer(upstream.baseUrl, "b"), async () => {
      abort.abort();
      throw new OpenAiCompatHttpError(503, "", 5_000);
    }, abort.signal);
    await expect(pending).rejects.toThrow("503");
    expect([waits, events]).toEqual([[], []]);
  });

  test("a caller's abort during the wait", async () => {
    retryClock.sleep = real.sleep;
    const abort = new AbortController();
    let sent = 0;
    upstream.script({ status: 503 });
    const { doStreamRequest } = await import("./openai-compat-stream.ts");
    const pending = new TurnRetry("b", 10_000).round(createAuthorizer(upstream.baseUrl, "b"), (headers) => {
      sent++;
      if (sent === 1) setTimeout(() => abort.abort(), 20);
      return doStreamRequest(`${upstream.baseUrl}/chat/completions`, headers, {}, 10_000, "m", bot(), undefined, abort.signal);
    }, abort.signal);
    await expect(pending).rejects.toThrow("503");
    expect(sent).toBe(1);
  });
});

describe("the time limit and the fetch of the access token", () => {
  const VERTEX = "https://europe-north1-aiplatform.googleapis.com/v1/projects/p/locations/europe-north1/endpoints/openapi";
  const realFetch = globalThis.fetch;
  const spawn = spyOn(Bun, "spawn");
  afterAll(() => spawn.mockRestore());
  const forget = async () => vertexTokens.invalidate((await vertexTokens.acquire()).generation);
  /** One entry per call to the metadata server, which answers when the test says. */
  let asked: ((token: string | null) => void)[] = [];
  beforeEach(async () => {
    spawn.mockImplementation(() => { throw new Error("gcloud is not on PATH"); }); // never the real one
    asked = [];
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      if (input.startsWith(VERTEX)) return realFetch(input.replace(VERTEX, upstream.baseUrl), init);
      if (!input.includes("metadata.google.internal")) throw new Error(`unexpected ${input}`);
      const token = await new Promise<string | null>((resolve) => asked.push(resolve));
      return token ? Response.json({ access_token: token, expires_in: 3600 }) : new Response(null, { status: 500 });
    }) as typeof fetch;
    const cleared = forget(); // a token another test file left in the process
    asked.at(0)?.("old");
    await cleared;
    asked = [];
  });
  afterEach(async () => {
    const cleared = forget();
    asked.at(-1)?.("last");
    await cleared;
    globalThis.fetch = realFetch;
  });

  /** A turn and how long it took. */
  const turn = async (timeoutMs: number) => {
    const started = performance.now();
    const outcome = await executePrompt(PROMPT, config, bot({ baseUrl: VERTEX, timeoutMs })).then((r) => r.result, classifyFailure);
    return { outcome, ms: performance.now() - started };
  };
  const sentWith = () => upstream.requests.map((r) => r.authorization);

  test("ends the wait of the turn that ran out, not the fetch another turn shares, whose token is kept", async () => {
    upstream.script(answerStep("Oslo"));
    const late = setTimeout(() => asked[0]!("t1"), 1_200);
    const [short, long] = await Promise.all([turn(60), turn(10_000)]);
    clearTimeout(late);
    expect(short.outcome).toBe("timeout");
    expect(short.ms).toBeLessThan(900);
    expect(long.outcome).toBe("Oslo");
    expect((await turn(10_000)).outcome).toBe("Oslo");
    expect([asked.length, sentWith()]).toEqual([1, ["Bearer t1", "Bearer t1"]]);
  });

  test("a token that comes after its only turn ran out serves the next one; a failed fetch is tried anew", async () => {
    upstream.script(answerStep("Oslo"));
    for (const token of [null, "t2"]) {
      expect((await turn(60)).outcome).toBe("timeout");
      asked.at(-1)!(token);
      await Bun.sleep(5);
    }
    expect((await turn(10_000)).outcome).toBe("Oslo");
    expect([asked.length, sentWith()]).toEqual([2, ["Bearer t2"]]);
  });

  test("covers the new token after a 401 too, and what is left of the limit, not a new one", async () => {
    upstream.script({ status: 401, body: "UNAUTHENTICATED" });
    const pending = turn(1_000);
    await Bun.sleep(400);
    asked[0]!("t1");
    const late = setTimeout(() => asked[1]?.("t2"), 2_500);
    const r = await pending;
    clearTimeout(late);
    expect(r.outcome).toBe("timeout");
    expect(r.ms).toBeLessThan(1_350);
    expect([asked.length, sentWith()]).toEqual([2, ["Bearer t1"]]);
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

  test("each retry is logged with the provider's error", async () => {
    await run([BUSY, answerStep("Oslo")]);
    expect(logged.join("\n")).toContain("Resource exhausted");
  });

  test("on nais an error body is logged as its short codes, whatever holds them", () => {
    process.env.MUNINN_PROFILE = "nais";
    try {
      const body = (o: unknown) => loggedErrorBody(JSON.stringify(o));
      expect(body({ object: "error", message: "a b", type: "BadRequestError", code: 400 })).toBe("400 BadRequestError");
      expect(body({ error: { code: "x".repeat(65), status: ["Ola"], type: "context_length-exceeded.v1" } })).toBe("context_length-exceeded.v1");
      expect(body({ error: { code: "Ola Nordmann", status: "NOT FOUND", type: "t" } })).toBe("t");
      expect([body({ error: "a b" }), body("a b"), body(null), body([]), loggedErrorBody("")]).toEqual(["", "", "", "", ""]);
    } finally {
      delete process.env.MUNINN_PROFILE;
    }
  });

  test.each([
    ["-5", 4, 1_000],
    ["0.5", 4, 1_500],
    ["soon", 4, 1_000],
    ["5 minutes", 4, 1_000],
    ["Sat, 19 Dec 1998 12:00:00 GMT", 4, 1_000],
    ["Sun, 19 Dec 9999 12:00:00 GMT", 1, undefined],
    ["1e308", 1, undefined],
    ["9".repeat(400), 1, undefined],
  ])("Retry-After %p: %i requests, the first wait %p ms", async (value, requests, firstWait) => {
    const r = await run([{ ...BUSY, headers: { "Retry-After": value } }]);
    expect([r.requests, waits[0], classifyFailure(r.error)]).toEqual([requests, firstWait, "busy"]);
  });

  test("Retry-After: seconds, a date, or nothing usable", () => {
    expect(parseRetryAfter("3")).toBe(3_000);
    expect(parseRetryAfter("Thu, 01 Jan 1970 00:00:09 GMT", 4_000)).toBe(5_000);
    expect(parseRetryAfter("Thu, 01 Jan 1970 00:00:01 GMT", 4_000)).toBe(0);
    expect([parseRetryAfter("soon"), parseRetryAfter(" "), parseRetryAfter(null)]).toEqual([0, 0, 0]);
  });
});
