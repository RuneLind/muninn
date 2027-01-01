/**
 * The self-check's work ends: at an item's deadline and at muninn's stop, on
 * each connector, with real child processes. And what a failed call on a Claude
 * connector is called: `claude-sdk` runs the SDK's own Claude Code against a
 * fake API, `claude-cli` a script that prints what CLI 2.1.353 printed there.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { vertexTokens } from "../ai/vertex-access.ts";
import { callHaikuWithFallback } from "../ai/haiku-direct.ts";
import { executeOneShot } from "../ai/one-shot.ts";
import { __resetMcpShortLivedForTest } from "../ai/mcp-short-lived.ts";
import type { Config } from "../config.ts";
import { openPostgres } from "../../db/postgres-connection.ts";
import { setupTestDb } from "../test/setup-db.ts";
import { TEST_DATABASE_URL } from "../test/test-db-url.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { killLiveProcessGroups } from "../utils/run-proc.ts";
import { __resetSelfCheckForTest, selfCheck, stopSelfCheck, type SelfCheckItem, type SelfCheckResult } from "./self-check.ts";

setupTestDb();

const PROVIDER_TEXT = "ring leverandøren";
/** Each model request, by model id, and the ones whose client is gone. */
const calls: string[] = [];
const dropped: string[] = [];
let helperMs = 0;
/** The chat model of an `ok-*` bot answers 500. */
let broken = false;
/** The Google token comes when this does. */
let token: Promise<void> | undefined;

const apiError = (type: string, status: number) => Response.json({ type: "error", error: { type, message: PROVIDER_TEXT } }, { status });
/** The Messages API as the SDK's Claude Code meets it, by the model id. */
function messagesAnswer(model: string): Response | null {
  if (model.includes("denied")) return apiError("authentication_error", 401);
  if (model.includes("forbidden")) return apiError("permission_error", 403);
  if (model.includes("missing")) return apiError("not_found_error", 404);
  if (model.includes("wrapped")) return apiError("api_error", 200);
  if (model.includes("stumbles") && calls.filter((c) => c === model).length === 1) return apiError("overloaded_error", 529);
  return null; // hangs
}

const server = Bun.serve({
  port: 0, hostname: "127.0.0.1", idleTimeout: 0,
  async fetch(req) {
    if (req.method !== "POST") return new Response(null, { status: 404 });
    const { model } = (await req.json()) as { model: string };
    calls.push(model);
    req.signal.addEventListener("abort", () => void dropped.push(model));
    if (req.url.includes("/helper")) {
      await Bun.sleep(helperMs);
      return Response.json({ model, choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    }
    const answer = req.url.includes("/claude/") ? messagesAnswer(model) : broken ? new Response(null, { status: 500 }) : model.startsWith("ok") ? new Response(`data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n`) : null;
    return answer ?? new Promise<Response>(() => {});
  },
});
const base = `http://127.0.0.1:${server.port}`;
const realFetch = globalThis.fetch;
const tokenAnswer = () => Response.json({ access_token: "t", expires_in: 3600 });

const ENV = ["PATH", "MUNINN_BOTS_DIR", "MUNINN_PROFILE", "MUNINN_AGENT_CWD", "HAIKU_BACKEND", "HAIKU_VERTEX_MODEL", "VERTEX_PROJECT_ID", "VERTEX_REGION",
  "ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"] as const;
const savedEnv = ENV.map((name) => [name, process.env[name]] as const);

let logs: LogRecord[] = [];
const said = () => logs.map((r) => `${r.level}: ${r.message.map(String).join("")}`);

let bin: string;
/** A `claude` on PATH: writes its pid and its child's to `pids`, then runs `script`. */
function fakeClaude(script: string): void {
  writeFileSync(path.join(bin, "claude"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}
const HANGS = `sleep 60 & echo "$$ $!" >> "$(dirname "$0")/pids"; wait`;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const pids = () => (existsSync(path.join(bin, "pids")) ? readFileSync(path.join(bin, "pids"), "utf8").split(/\s+/).filter(Boolean).map(Number) : []);
const children = () => Bun.spawnSync(["pgrep", "-P", String(process.pid)]).stdout.toString().split("\n").filter(Boolean).map(Number).filter(alive);
async function until(done: () => boolean, ms = 5_000): Promise<void> {
  for (const end = performance.now() + ms; !done() && performance.now() < end;) await Bun.sleep(10);
  expect(done()).toBe(true);
}

function instance(bots: Record<string, { model: string; mcp?: object; config?: object }>): void {
  const dir = testTempDirSync(path.join(tmpdir(), "muninn-self-check-stop-"));
  for (const [name, { model, mcp, config }] of Object.entries(bots)) {
    mkdirSync(path.join(dir, name));
    writeFileSync(path.join(dir, name, "CLAUDE.md"), "# Bot\n");
    writeFileSync(path.join(dir, name, "config.json"), JSON.stringify({ connector: "openai-compat", model, baseUrl: `${base}/v1`, ...config }));
    if (mcp) writeFileSync(path.join(dir, name, ".mcp.json"), JSON.stringify({ mcpServers: mcp }));
  }
  process.env.MUNINN_BOTS_DIR = dir;
}
const CONFIG = { claudeModel: "sonnet", claudeTimeoutMs: 60_000, profile: "nais", knowledgeApiUrl: base } as Config;
const run = () => selfCheck(CONFIG);
const limits = (override: Parameters<typeof __resetSelfCheckForTest>[0]) => {
  __resetSelfCheckForTest(override);
  __resetMcpShortLivedForTest(50); // each step of closing a server that never answers
};
const item = (result: SelfCheckResult, kind: string) => result.items.find((i) => i.kind === kind)!;
const HELD = "Not checked again: a call from an earlier check has not ended.";
/** The item once it is checked again: the last of its work may end a moment after its processes. */
async function checkedAgain(kind: string): Promise<SelfCheckItem> {
  for (const end = performance.now() + 2_000; performance.now() < end; await Bun.sleep(20)) {
    const found = item(await run(), kind);
    if (found.detail !== HELD) return found;
  }
  throw new Error(`${kind} is still held back`);
}
/** A stdio server that starts and never answers. */
const SLOW_START = { treg: { command: "/bin/sleep", args: ["60"] } };

beforeAll(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("metadata.google.internal")) return token ? token.then(tokenAnswer) : tokenAnswer();
    return realFetch(url.includes("aiplatform.googleapis.com") ? `${base}/helper` : input, init);
  }) as typeof fetch;
});
beforeEach(async () => {
  bin = testTempDirSync(path.join(tmpdir(), "muninn-self-check-bin-"));
  const set = {
    PATH: `${bin}:${savedEnv[0]![1]}`, MUNINN_PROFILE: "nais", MUNINN_AGENT_CWD: path.join(bin, "agent"), HAIKU_BACKEND: "vertex", HAIKU_VERTEX_MODEL: "google/helper", VERTEX_PROJECT_ID: "p", VERTEX_REGION: "europe-north1",
    ANTHROPIC_BASE_URL: `${base}/claude`, ANTHROPIC_API_KEY: "fake", CLAUDE_CONFIG_DIR: path.join(bin, "config"), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
  for (const name of ENV) if (name in set) process.env[name] = set[name as keyof typeof set]; else delete process.env[name];
  calls.length = 0;
  dropped.length = 0;
  helperMs = 0;
  broken = false;
  token = undefined;
  logs = [];
  limits({ modelMs: 5_000, mcpMs: 5_000, reuseMs: 0 });
  await configure({
    reset: true, sinks: { memory: (r: LogRecord) => void logs.push(r) },
    loggers: [{ category: ["muninn"], sinks: ["memory"], lowestLevel: "info" }, { category: ["logtape"], sinks: [], lowestLevel: "fatal" }],
  });
});
afterEach(async () => {
  await stopSelfCheck();
  for (const pid of pids()) if (alive(pid)) process.kill(pid, "SIGKILL");
  await reset();
});
afterAll(async () => {
  vertexTokens.invalidate((await vertexTokens.acquire()).generation);
  globalThis.fetch = realFetch;
  for (const [name, value] of savedEnv) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  __resetSelfCheckForTest();
  server.stop(true);
});

describe("after a stop", () => {
  test("openai-compat: a tool server still starting gets no model request after it, and nothing is logged", async () => {
    instance({ alfa: { model: "ok-chat", mcp: SLOW_START } });
    const running = run();
    await until(() => children().length === 2 && calls.length === 1); // the ping's and the tool list's; the helper
    logs = [];
    await stopSelfCheck();
    expect(item(await running, "chat-model")).toMatchObject({ status: "failed", detail: "muninn is shutting down." });
    await Bun.sleep(200);
    expect(calls).toEqual(["google/helper"]);
    expect(said()).toEqual([]);
    await until(() => children().length === 0, 500);
  });

  test("openai-compat, vertex and anthropic: the requests under way are dropped", async () => {
    helperMs = 3_000;
    for (const helper of ["vertex", "anthropic"]) {
      limits({ modelMs: 5_000 });
      calls.length = dropped.length = 0;
      process.env.HAIKU_BACKEND = helper;
      instance({ alfa: { model: "hang-chat" } });
      void run();
      await until(() => calls.length === 2);
      logs = [];
      await stopSelfCheck();
      await until(() => dropped.length === 2, 500);
      await Bun.sleep(50);
      expect(said()).toEqual([]);
      expect(calls).toHaveLength(2);
    }
  });

  test("claude-cli and the cli helper: no `claude` and nothing it started is left, also when muninn kills its groups first", async () => {
    process.env.MUNINN_PROFILE = "default";
    process.env.HAIKU_BACKEND = "cli";
    for (const shutdown of [false, true]) {
      limits({ modelMs: 5_000 });
      fakeClaude(HANGS);
      writeFileSync(path.join(bin, "pids"), "");
      instance({ alfa: { model: "sonnet", config: { connector: "claude-cli" } } });
      const running = run();
      await until(() => pids().length === 4);
      logs = [];
      if (shutdown) killLiveProcessGroups();
      await stopSelfCheck();
      await until(() => !pids().some(alive), 500); // killed; the system may need a moment to clear them
      // Only the two that start a `claude`: a slow database check may be under way too, and is then stopped as they are.
      const ran = await running;
      for (const kind of ["chat-model", "helper-model"] as const) expect(item(ran, kind).detail).toStartWith("muninn is shutting down.");
      expect(said()).toEqual([]);
    }
  });

  test("claude-sdk: the Claude Code process it started is gone", async () => {
    instance({ alfa: { model: "claude-hang", config: { connector: "claude-sdk" } } });
    void run();
    await until(() => calls.includes("claude-hang"));
    const started = children();
    expect(started.length).toBe(1);
    logs = [];
    await stopSelfCheck();
    await until(() => !started.some(alive), 500);
    expect(said()).toEqual([]);
  });

  test("claude-sdk: the stop waits for a Claude Code that does not hear it", async () => {
    instance({ alfa: { model: "claude-hang", config: { connector: "claude-sdk" } } });
    void run();
    await until(() => calls.includes("claude-hang"));
    const [pid] = children();
    process.kill(pid!, "SIGSTOP"); // only SIGKILL reaches it now, 2 s after the stop
    await stopSelfCheck();
    await until(() => !alive(pid!), 200);
  });

  test("vertex: a token that does not come is not waited for, the chat model's and the helper's", async () => {
    const waiting = [
      { model: "google/chat", config: { baseUrl: "https://europe-north1-aiplatform.googleapis.com/v1/projects/p/locations/europe-north1/endpoints/openapi" } },
      { model: "ok-chat" },
    ];
    for (const bot of waiting) {
      vertexTokens.invalidate((await vertexTokens.acquire()).generation);
      process.env.HAIKU_BACKEND = bot.config ? "anthropic" : "vertex";
      limits({ modelMs: 20_000 });
      const late = Promise.withResolvers<void>();
      token = late.promise;
      instance({ alfa: bot });
      void run();
      await Bun.sleep(200);
      const start = performance.now();
      await stopSelfCheck();
      const took = performance.now() - start;
      token = undefined;
      late.resolve();
      expect(took).toBeLessThan(1_000);
    }
  });

  test("a helper backend that was stopped does not start the Claude CLI", async () => {
    process.env.MUNINN_PROFILE = "default";
    helperMs = 3_000;
    fakeClaude(HANGS);
    instance({ alfa: { model: "ok-chat" } });
    void run();
    await until(() => calls.includes("google/helper"));
    await stopSelfCheck();
    await Bun.sleep(200);
    expect(pids()).toEqual([]);
  });
});

describe("after an item's deadline", () => {
  test("openai-compat: the login and the request together have the model's own time, and end with it", async () => {
    limits({ modelMs: 300, mcpMs: 3_000 });
    instance({ alfa: { model: "hang-chat" } });
    const hangs = item(await run(), "chat-model");
    expect(hangs).toMatchObject({ status: "failed", detail: "No answer before the time limit." });
    expect(hangs.durationMs).toBeLessThan(1_000);
    await until(() => dropped.includes("hang-chat"), 500);

    process.env.HAIKU_BACKEND = "anthropic";
    helperMs = 3_000; // the chat model's too, on Vertex
    instance({ alfa: { model: "google/chat", config: { baseUrl: "https://europe-north1-aiplatform.googleapis.com/v1/projects/p/locations/europe-north1/endpoints/openapi" } } });
    for (const tokenMs of [800, 2_500]) {
      vertexTokens.invalidate((await vertexTokens.acquire()).generation);
      limits({ modelMs: 1_000, mcpMs: 3_000 });
      token = Bun.sleep(tokenMs);
      const waits = item(await run(), "chat-model");
      await token;
      token = undefined;
      expect(waits).toMatchObject({ status: "failed", detail: "No answer before the time limit." });
      expect(waits.durationMs).toBeLessThan(1_500);
    }
  });

  test("claude-cli: the whole process group ends, SIGTERM ignored or not, and until then only this item is held back", async () => {
    limits({ modelMs: 500, reuseMs: 0 });
    fakeClaude(`trap '' TERM; ${HANGS}; wait; sleep 60`);
    instance({ alfa: { model: "sonnet", config: { connector: "claude-cli" } } });
    const first = await run();
    expect(item(first, "chat-model")).toMatchObject({ status: "failed", detail: expect.stringMatching(/^No answer/) });
    expect(first.durationMs).toBeLessThan(1_500); // the process has 2 s more
    expect(pids().filter(alive).length).toBeGreaterThan(0);
    const second = await run();
    expect(item(second, "chat-model")).toMatchObject({ status: "failed", detail: HELD, model: "sonnet" });
    expect(item(second, "helper-model").status).toBe("ok");
    expect(calls).toHaveLength(2); // the helper's
    expect(pids()).toHaveLength(2);
    await until(() => pids().filter(alive).length === 0);
    fakeClaude(`echo '{"type":"result","result":"OK","usage":{"input_tokens":1,"output_tokens":1}}'`);
    expect((await checkedAgain("chat-model")).status).toBe("ok");
  });

  test("a tool server that is still being closed holds back its own item, and the chat model that asked for its tools", async () => {
    limits({ modelMs: 2_000, mcpMs: 100, reuseMs: 0 });
    __resetMcpShortLivedForTest(400);
    instance({ alfa: { model: "ok-chat", mcp: SLOW_START } });
    await run();
    expect(children()).toHaveLength(2);
    const second = await run();
    expect(["mcp-server", "chat-model", "helper-model"].map((kind) => item(second, kind).detail)).toEqual([HELD, HELD, "The model answered."]);
    expect(children()).toHaveLength(2);
    await until(() => children().length === 0);
    expect((await checkedAgain("mcp-server")).detail).toStartWith("No answer");
  });

  test("a finished `claude`, the chat connector's and the helper's, leaves nothing it started", async () => {
    process.env.MUNINN_PROFILE = "default";
    process.env.HAIKU_BACKEND = "cli";
    fakeClaude(`sleep 60 >/dev/null 2>&1 & echo $! >> "$(dirname "$0")/pids"; echo '{"type":"result","result":"OK","usage":{"input_tokens":1,"output_tokens":1}}'`);
    instance({ alfa: { model: "sonnet", config: { connector: "claude-cli" } } });
    expect(item(await run(), "chat-model").status).toBe("ok");
    await until(() => pids().length === 2 && !pids().some(alive), 500);
  });
});

test("a stuck item holds back itself and nothing else", async () => {
  limits({ localMs: 300, reuseMs: 0 });
  instance({ alfa: { model: "ok-chat" } });
  const waiting = async () => (await db`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%schema_migrations%'`)[0]!.n as number;
  const { sql: db } = openPostgres(TEST_DATABASE_URL, { max: 2 });
  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const lock = db.begin(async (tx) => {
    await tx`LOCK TABLE schema_migrations IN ACCESS EXCLUSIVE MODE`;
    locked.resolve();
    await release.promise;
  });
  try {
    await locked.promise;
    const first = await run();
    expect([item(first, "chat-model").status, item(first, "migrations").detail]).toEqual(["ok", "No answer within 0.3 s."]);
    broken = true;
    for (let i = 0; i < 3; i++) {
      const later = await run();
      expect([item(later, "chat-model").detail, item(later, "migrations")]).toMatchObject(["The service answered HTTP 500. This was one try; a chat turn tries again after this failure.", { status: "failed", detail: HELD }]);
    }
    expect(await waiting()).toBe(1);
  } finally {
    release.resolve();
    await lock;
    await db.end();
  }
  expect((await checkedAgain("migrations")).status).toBe("ok");
});

describe("the helper model's time", () => {
  test("a helper that needs more than half the item's time is ok", async () => {
    limits({ modelMs: 600 });
    helperMs = 420;
    instance({ alfa: { model: "ok-chat" } });
    expect(item(await run(), "helper-model")).toMatchObject({ status: "ok", detail: "The model answered." });
  });

  test("one that uses it all is a time-out, without a Claude CLI started in the last moment", async () => {
    process.env.MUNINN_PROFILE = "default";
    limits({ modelMs: 500 });
    helperMs = 3_000;
    fakeClaude(HANGS);
    instance({ alfa: { model: "ok-chat" } });
    const result = item(await run(), "helper-model");
    expect(result).toMatchObject({ status: "failed", detail: "No answer before the time limit." });
    await Bun.sleep(100);
    expect(pids()).toEqual([]);
    // Whatever is left of the deadline: a backend that used its time is the answer.
    await expect(callHaikuWithFallback("p", { source: "t", backend: "vertex", timeoutMs: 100, deadlineAt: Date.now() + 5_000, backendMayUseAll: true })).rejects.toThrow("The vertex backend timed out after 100ms");
    expect(pids()).toEqual([]);
  });
});

describe("what a failed call on a Claude connector is called", () => {
  const says = (o: object) => `echo '${JSON.stringify(o)}'`;
  const RETRY = { type: "system", subtype: "api_retry", attempt: 1, max_retries: 10, retry_delay_ms: 100, error_status: 401, error: "authentication_failed" };

  test("a status Claude Code retries is named only while it is still the reason", async () => {
    process.env.MUNINN_PROFILE = "default";
    process.env.HAIKU_BACKEND = "cli";
    limits({ modelMs: 4_000 });
    const scripts = {
      "always-401": `sleep 1.5; ${says(RETRY)}`, // each try takes 1.5 s; the next one is under way when the time is out
      "got-past": `${says({ ...RETRY, retry_delay_ms: 60_000 })}; ${says({ type: "stream_event", event: { type: "message_start" } })}`,
      "then-refused": `${says({ ...RETRY, retry_delay_ms: 0 })}; ${says({ ...RETRY, retry_delay_ms: 60_000, error_status: null })}`,
    };
    // The helper's call comes last: 529, and the next try is accepted and hangs.
    fakeClaude(`case "$*" in\n${Object.entries(scripts).map(([model, script]) => `*${model}*) ${script};;`).join("\n")}\n*) ${says({ ...RETRY, error_status: 529 })};;\nesac\nsleep 60 & echo "$!" >> "$(dirname "$0")/pids"; wait`);
    instance({
      ...Object.fromEntries(Object.keys(scripts).map((model) => [model, { model, config: { connector: "claude-cli" } }])),
      sdk: { model: "claude-stumbles", config: { connector: "claude-sdk" } },
    });
    const { items } = await run();
    const detail = (name: string) => items.find((i) => i.name === name && i.kind !== "mcp-server")!.detail.replace(/ Not tested with .*/, "");
    expect(calls.filter((c) => c === "claude-stumbles")).toHaveLength(2);
    expect(Object.fromEntries([...Object.keys(scripts), "sdk", "cli"].map((name) => [name, detail(name)]))).toEqual({
      "always-401": "The service refused the credential or the caller (HTTP 401).",
      "got-past": "No answer before the time limit.",
      "then-refused": "No answer before the time limit.",
      sdk: "No answer before the time limit.",
      cli: "No answer before the time limit.",
    });
  });

  test("a chat turn's time-out says nothing of the retries", async () => {
    fakeClaude(`${says({ ...RETRY, retry_delay_ms: 60_000 })}; sleep 60`);
    instance({ alfa: { model: "sonnet" } });
    const dir = path.join(process.env.MUNINN_BOTS_DIR!, "alfa");
    const turn = (connector: "claude-cli" | "claude-sdk") =>
      executeOneShot("p", CONFIG, { name: "alfa", dir, connector, model: "claude-denied", persona: "", telegramAllowedUserIds: [], slackAllowedUserIds: [] }, { toolSurface: "none", timeoutMs: 1_500 })
        .then(() => "an answer", (err: Error) => err.message);
    expect(await Promise.all([turn("claude-cli"), turn("claude-sdk")])).toEqual(["Claude timed out after 1500ms", "Claude Agent SDK timed out after 1500ms"]);
    expect(calls.length).toBeGreaterThan(1);
  });

  const line = (o: object) => `echo '${JSON.stringify({ type: "result", subtype: "success", is_error: true, ...o })}'; exit 1`;
  const retry = `${says({ ...RETRY, retry_delay_ms: 2_200 })}; sleep 60`;
  const WRAPPED = "API Error: API returned an empty or malformed response (HTTP 200) — check for a proxy or gateway intercepting the request.";
  const cases = [
    ["denied", "The service refused the credential or the caller (HTTP 401).", retry],
    ["forbidden", "The service refused the credential or the caller (HTTP 403).", line({ api_error_status: 403, result: `API Error: 403 ${PROVIDER_TEXT}` })],
    ["missing", "The service does not offer this model at this endpoint or region (HTTP 404).", line({ api_error_status: 404, result: "There is an issue with the selected model." })],
    ["wrapped", "The service answered HTTP 200, with something else than an answer.", line({ api_error_status: null, result: WRAPPED })],
  ] as const;
  /** One run with a bot per connector given. */
  const details = async (bots: Record<string, string>, modelMs = 10_000) => {
    limits({ modelMs });
    instance(Object.fromEntries(Object.entries(bots).map(([connector, model]) => [connector, { model, config: { connector } }])));
    const { items } = await run();
    return Object.keys(bots).map((name) => items.find((i) => i.kind === "chat-model" && i.name === name)!.detail
      .replace(" Not tested with this connector: the bot's tools and system prompt.", ""));
  };
  for (const profile of ["nais", "default"]) {
    for (const [name, sentence, script] of cases) {
      test(`${name} on ${profile}`, async () => {
        process.env.MUNINN_PROFILE = profile;
        fakeClaude(script);
        // Claude Code retries a 401 for minutes: the item's time runs out first. The script needs less time than the real one.
        const both = { "claude-sdk": `claude-${name}`, "claude-cli": "sonnet" };
        if (name === "denied" && profile === "default") expect(await details({ "claude-cli": "sonnet" }, 1_500)).toEqual([sentence]);
        else expect(await details(both, name === "denied" ? 2_500 : undefined)).toEqual([sentence, sentence]);
      });
    }

    test(`a login that is missing, on ${profile}`, async () => {
      process.env.MUNINN_PROFILE = profile;
      fakeClaude(`echo '{"type":"assistant","error":"authentication_failed","message":{"content":[{"type":"text","text":"Not logged in"}]}}'; ${line({ result: "Not logged in · Please run /login" })}`);
      expect(await details({ "claude-cli": "sonnet" })).toEqual(["The service refused the credential or the caller."]);
    });
  }
});
