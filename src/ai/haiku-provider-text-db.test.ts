/**
 * What is written of a provider's error on `nais`, where its text can quote the
 * user's question: the short helper calls on every backend, through each of
 * their callers, and the chat connectors that run on an SDK.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { configure, reset } from "@logtape/logtape";
import { setupTestDb } from "../test/setup-db.ts";
import { getDb } from "../db/client.ts";
import { saveGoal } from "../db/goals.ts";
import { activityLog } from "../observability/activity-log.ts";
import { Tracer } from "../tracing/index.ts";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import { ModelCallError, ModelTimeoutError } from "./connectors/openai-compat-errors.ts";

const QUESTION = "Hva med saken til Ola Nordmann?";
const QUOTE = `Cannot handle: ${QUESTION}`;

let sdkError: Error = new Error(QUOTE);
const executePrompt = async () => { throw sdkError; };
const real = { ...(await import("./connectors/copilot-sdk.ts")) };
// Both SDKs start a subprocess; these mocks are why the file runs in a process of its own.
mock.module("./connectors/claude-sdk.ts", () => ({ executePrompt }));
mock.module("./connectors/copilot-sdk.ts", () => ({
  ...real,
  executePrompt,
  getCopilotClient: async () => ({
    listModels: async () => [],
    createSession: async () => ({ sessionId: "s", on: () => () => {}, sendAndWait: executePrompt }),
    deleteSession: async () => {},
  }),
}));

const { callHaikuMessageWithFallback, callHaikuWithFallback, resetAnthropicClient } = await import("./haiku-direct.ts");
const { resolveConnector } = await import("./connector.ts");
const { classifyFailure } = await import("./failure.ts");
const { decomposeQuestion } = await import("./knowledge-decomposer.ts");
const { extractMemoryAsync } = await import("../memory/extractor.ts");
const { extractGoalAsync } = await import("../goals/detector.ts");
const { extractScheduleAsync } = await import("../scheduler/detector.ts");
const { refreshInterestProfile } = await import("../profile/generator.ts");
const { classifyReengageRole } = await import("../hivemind/devloop-classifier.ts");
const { groundTakeaway } = await import("../summaries/takeaway-check.ts");
const { checkClaimsAgainstTranscript } = await import("../summaries/transcript-check.ts");
const { routedStaleModel } = await import("../wiki/stale-confirm.ts");
const { buildGardenerSeams } = await import("../watchers/wiki-gardener.ts");
const { defaultDiscoverServices } = await import("../youtube/discover-deps.ts");

setupTestDb();

type Backend = "vertex" | "anthropic" | "copilot";
const ENV = { MUNINN_PROFILE: "nais", VERTEX_PROJECT_ID: "proj", VERTEX_REGION: "europe-north1", ANTHROPIC_API_KEY: "sk-test" };
const NAMES = [...Object.keys(ENV), "HAIKU_BACKEND", "HAIKU_DIRECT_ENABLED", "ANTHROPIC_VERTEX_PROJECT_ID", "CLOUD_ML_REGION"];
const saved = NAMES.map((name) => [name, process.env[name]] as const);
const realFetch = globalThis.fetch;
let logged: string[] = [];
let status = 400;
/** What Vertex does instead of refusing the request. */
let vertexAnswer: (() => Response) | undefined;

beforeAll(() => configure({
  sinks: { memory: (r) => void logged.push(Bun.inspect([r.message, r.properties], { depth: 10 })) },
  loggers: [{ category: "muninn", sinks: ["memory"], lowestLevel: "debug" }, { category: ["logtape", "meta"], sinks: [] }],
}));
afterAll(() => reset());
beforeEach(() => {
  logged = [];
  status = 400;
  vertexAnswer = undefined;
  sdkError = new Error(QUOTE);
  resetAnthropicClient();
  for (const name of NAMES) delete process.env[name];
  Object.assign(process.env, ENV);
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("metadata.google.internal")) return Response.json({ access_token: "t", expires_in: 3600 });
    if (url.includes("aiplatform") && vertexAnswer) return vertexAnswer();
    if (url.includes("aiplatform")) return Response.json({ error: { code: status, message: QUOTE, status: "INVALID_ARGUMENT" } }, { status });
    if (url.includes("anthropic.com")) return Response.json({ type: "error", error: { type: "invalid_request_error", message: QUOTE } }, { status });
    throw new Error(`unexpected request to ${url}`);
  }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const [name, value] of saved) if (value === undefined) delete process.env[name]; else process.env[name] = value;
});

const config = { tracingEnabled: true } as unknown as Config;
const exchange = { userId: "kari", botName: "ivar", userMessage: QUESTION, assistantResponse: "Vet ikke." };
const TAKEAWAY = `# A\n\nBody text about ${QUESTION}\n\n> 💬 **Takeaway:** It is so.`;
const trace = () => ({ traceId: crypto.randomUUID(), parentId: crypto.randomUUID() });

/** Every caller of the helper calls that can be driven alone. The routes (fact
 *  check, remember, find links) call the router itself, the last row. */
const CALLERS: [string, (bot: BotConfig, tracer: Tracer) => unknown][] = [
  ["decomposer", (bot, tracer) => decomposeQuestion({ question: QUESTION, botName: bot.name, haikuBackend: bot.haikuBackend, tracer })],
  ["memory extractor", (bot) => extractMemoryAsync({ ...exchange, haikuBackend: bot.haikuBackend }, config, trace())],
  ["goal extractor", (bot) => extractGoalAsync({ ...exchange, haikuBackend: bot.haikuBackend }, config, trace())],
  ["schedule extractor", (bot) => extractScheduleAsync({ ...exchange, haikuBackend: bot.haikuBackend }, config, trace())],
  ["interest profile", async (bot) => {
    await saveGoal({ userId: "kari", botName: bot.name, title: "Et mål", description: null, deadline: null, tags: [] } as never);
    return refreshInterestProfile("kari", bot.name, { haikuBackend: bot.haikuBackend } as never);
  }],
  ["reminder message", (bot, tracer) => callHaikuMessageWithFallback(QUESTION, "Husk målet.", { source: "checkin", botName: bot.name, haikuBackend: bot.haikuBackend, tracer })],
  ["dev loop classifier", (bot, tracer) => classifyReengageRole({ orchestrateMessage: QUESTION } as never, { botName: bot.name, haikuBackend: bot.haikuBackend, tracer } as never)],
  ["takeaway check", (bot, tracer) => groundTakeaway(TAKEAWAY, { botName: bot.name, haikuBackend: bot.haikuBackend, tracer })],
  ["transcript check", (bot) => checkClaimsAgainstTranscript([{ index: 1, title: QUESTION }], QUESTION, { botName: bot.name, haikuBackend: bot.haikuBackend })],
  ["stale check", (bot, tracer) => routedStaleModel(QUESTION, { bot, deadlineAt: Date.now() + 20_000, source: "stale", tracer })],
  ["gardener", (bot, tracer) => buildGardenerSeams({ botConfig: bot, config, apiUrl: "http://127.0.0.1:1", wikiDir: "/nonexistent", tracer } as never).callCluster(QUESTION)],
  ["YouTube discovery", (bot, tracer) => defaultDiscoverServices("http://127.0.0.1:1").queriesCall(QUESTION, bot, tracer)],
  ["the router", (bot, tracer) => callHaikuWithFallback(QUESTION, { source: "factcheck-extract", botName: bot.name, haikuBackend: bot.haikuBackend, tracer })],
];
const REASONS: Record<Backend, string> = {
  vertex: "vertex call failed: OpenAiCompatHttpError 400 INVALID_ARGUMENT src/ai/haiku-vertex.ts:",
  anthropic: "anthropic call failed: BadRequestError 400",
  copilot: "copilot call failed: Error src/ai/",
};

describe("a helper call's failure on nais, where the provider quotes the question", () => {
  const rows = (Object.keys(REASONS) as Backend[]).flatMap((backend) => CALLERS.map(([name, call]) => [backend, name, call] as const));
  test.each(rows)("%s, %s: nothing of it is written or passed on", async (backend, _, call) => {
    const bot = { name: "ivar", dir: "/nonexistent", persona: "", telegramAllowedUserIds: [], slackAllowedUserIds: [], haikuBackend: backend } as BotConfig;
    const tracer = new Tracer("helper_call", { botName: "ivar" });
    let ended: unknown;
    try {
      ended = await call(bot, tracer);
      tracer.finish("ok");
    } catch (err) {
      ended = err;
      tracer.finish("error", { error: String(err) });
    }
    for (let i = 0; i < 100 && !logged.some((l) => l.includes("falling back to CLI")); i++) await Bun.sleep(5);
    const sql = getDb();
    // The tracer writes without being waited for: go on when the call's own span has its end, up to 3 s.
    for (let i = 0; i < 300 && (await sql`SELECT 1 FROM traces WHERE name = 'helper_call' AND duration_ms IS NOT NULL`).length === 0; i++) await Bun.sleep(10);
    await Bun.sleep(20);
    const stored = [await sql`SELECT * FROM traces`, await sql`SELECT * FROM haiku_usage`, await sql`SELECT * FROM messages`];
    expect(stored[0]!.length).toBeGreaterThan(0);

    const log = logged.join("\n");
    const out = ended instanceof Error ? Bun.inspect(ended, { depth: 10 }) : "";
    expect([log, out, JSON.stringify(activityLog.getRecent(50)), JSON.stringify(stored)].join("\n")).not.toMatch(/Nordmann|Cannot handle/);
    expect(log).toContain(REASONS[backend]);
    if (out) expect(out).toContain(REASONS[backend]);
  });

  test.each(["vertex", "anthropic"] as const)("%s: the status is still on the error", async (haikuBackend) => {
    status = 404;
    const err = await callHaikuWithFallback(QUESTION, { source: "test", haikuBackend }).catch((e) => e);
    expect(err.cause).toMatchObject({ status: 404 });
  });
});

describe("what still tells the operator why, on nais", () => {
  const failure = async (over: object = {}) =>
    (await callHaikuWithFallback(QUESTION, { source: "test", haikuBackend: "vertex", ...over }).catch((e) => e)).reason as string;

  test("Vertex: why there was no text, and that the time ran out", async () => {
    vertexAnswer = () => Response.json({ choices: [{ message: { content: "" }, finish_reason: "length" }] });
    expect(await failure()).toMatch(/^vertex call failed: ModelCallError length src\/ai\/haiku-vertex\.ts:\d+$/);
    vertexAnswer = () => Response.json({ choices: [] });
    expect(await failure()).toMatch(/^vertex call failed: ModelCallError no_text src\/ai\/haiku-vertex\.ts:\d+$/);
    vertexAnswer = () => { throw new DOMException(QUOTE, "TimeoutError"); };
    expect(await failure()).toMatch(/^vertex call failed: ModelCallError TimeoutError src\/ai\/haiku-vertex\.ts:\d+$/);
    vertexAnswer = () => { throw Object.assign(new Error(QUOTE), { code: "ConnectionRefused" }); };
    expect(await failure()).toMatch(/^vertex call failed: ModelCallError ConnectionRefused src\/ai\/haiku-vertex\.ts:\d+$/);
  });

  test("a backend that passed its share of the deadline", async () => {
    vertexAnswer = () => new Promise(() => {}) as never;
    expect(await failure({ deadlineAt: Date.now() + 200 })).toMatch(/^vertex attempt passed its \d+ ms share of the deadline$/);
  });

  test("a failure under a deadline, from the same one place", async () => {
    expect(await failure({ deadlineAt: Date.now() + 20_000 })).toStartWith(REASONS.vertex);
  });
});

describe("a chat connector that runs on an SDK", () => {
  const PLACE = / src\/ai\/haiku-provider-text-db\.test\.ts:\d+$/;
  const call = (connector: "claude-sdk" | "copilot-sdk") =>
    resolveConnector({ name: "ivar", connector } as BotConfig)(QUESTION, config, {} as BotConfig).catch((e) => e);

  test.each(["claude-sdk", "copilot-sdk"] as const)("%s: on nais its error is the class, the status, a one-word reason and the place, its kind kept", async (connector) => {
    sdkError = new ModelCallError(`${QUOTE} prompt is too long`, 400, "invalid_request");
    const err = await call(connector);
    expect([err.message.replace(PLACE, ""), err.status, err.reason, classifyFailure(err)]).toEqual([`${connector} call failed: ModelCallError 400 invalid_request`, 400, "invalid_request", "too_long"]);
    sdkError = new ModelCallError(QUOTE, 429, QUESTION);
    const worded = await call(connector);
    expect([worded.message.replace(PLACE, ""), worded.status, worded.reason]).toEqual([`${connector} call failed: ModelCallError 429`, 429, undefined]);
    sdkError = new ModelTimeoutError(1500, connector);
    expect(await call(connector)).toBe(sdkError);
  });

  test.each(["claude-sdk", "copilot-sdk"] as const)("%s: elsewhere the error is passed on as it came", async (connector) => {
    process.env.MUNINN_PROFILE = "default";
    expect(await call(connector)).toBe(sdkError);
  });
});
