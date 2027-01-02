/**
 * The self-check through the real dashboard app and the real connectors, with
 * an in-process model service and MCP server behind them. The bots are folders
 * under `MUNINN_BOTS_DIR`; the helper model's Vertex host and the metadata
 * server's token are answered by a `fetch` stub.
 */
import { ModelCallError, OpenAiCompatHttpError } from "../ai/connectors/openai-compat-errors.ts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { Hono } from "hono";
import { executePrompt } from "../ai/connectors/openai-compat.ts";
import { __testing as toolCache, loadToolsForBot } from "../ai/connectors/openai-compat-tools.ts";
import { asksAgain, retryClock } from "../ai/connectors/openai-compat-retry.ts";
import { disconnectAll, isConnected } from "../ai/mcp-tool-caller.ts";
import { __resetMcpShortLivedForTest } from "../ai/mcp-short-lived.ts";
import { vertexTokens } from "../ai/vertex-access.ts";
import type { AuthRole } from "../auth/role.ts";
import { resolveAuthConfig } from "../auth/mode.ts";
import { createZoneMiddleware } from "../auth/zone-middleware.ts";
import { discoverAllBots } from "../bots/config.ts";
import type { Config, MuninnProfile } from "../config.ts";
import { startFakeUpstream, textChunk, type UpstreamStep } from "../test/fake-openai-upstream.ts";
import { setupTestDb } from "../test/setup-db.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { registerBucketMirrorStatus, type BucketMirrorStatus } from "../wiki/bucket-mirror-status.ts";
import { startBootRecord } from "../wiki/step-checks/boot-record.ts";
import { createDashboardRoutes } from "./index.ts";
import {
  __resetSelfCheckForTest, failureSentence, imageTag, migrationOutcome, mirrorOutcome, selfCheckAtBoot, startBootSelfCheck, stopSelfCheck,
  type SelfCheckItem, type SelfCheckResult,
} from "./self-check.ts";

setupTestDb();

// Each of these reaches an error or a config the check reads, and none may reach the answer.
const PROJECT = "geheim-prosjekt-123";
const TOKEN = "geheim-token-456";
const PROVIDER_TEXT = `Publisher model projects/${PROJECT}/locations/x was not found, ring leverandøren`;

// ── The fake services ────────────────────────────────────────────────────────

const calls: string[] = [];
const hung: ReadableStreamDefaultController[] = [];
const hang = () => new Response(new ReadableStream({ start: (c) => void hung.push(c) }));

type ModelRequest = { model: string; max_tokens?: number; tools?: Array<{ function: { name: string } }>; messages: Array<{ role: string; content: string }>; credential?: string | null };
/** Every chat request's body and credential, in order. */
const requests: ModelRequest[] = [];
const call = (name: string, args: string) => ({ delta: { tool_calls: [{ index: 0, id: "c1", function: { name, arguments: args } }] } });
/** What a stream holds instead of the answer «OK», by the model id's first word. */
const STREAMS: Record<string, unknown[]> = {
  empty: [],
  reasons: [{ choices: [{ delta: { reasoning_content: "Brukeren vil ha" } }] }, { choices: [{ delta: {}, finish_reason: "length" }] }, { choices: [{ delta: {}, finish_reason: null }], usage: { prompt_tokens: 1 } }],
  thinks: [{ choices: [{ delta: { content: "<think>Brukeren vil ha" }, finish_reason: "length" }] }],
  thought: [{ choices: [{ delta: { content: "Hm, ett ord.</think>\n" }, finish_reason: "stop" }] }],
  answers: [{ choices: [{ delta: { content: "<think>Ett ord.</think>\nOK" }, finish_reason: "stop" }] }],
  filtered: [{ choices: [{ delta: {}, finish_reason: "content_filter" }] }],
  errors: [{ error: { message: PROVIDER_TEXT } }],
  calls: [{ choices: [call("t0", "")] }, { choices: [{ delta: {}, finish_reason: "tool_calls" }] }],
  half: [{ choices: [call("t0", "{\"a\":")] }],
  listed: [{ choices: [call("t0", "[1]")] }],
  unknown: [{ choices: [call("t9", "{}")] }],
};
/** How a service ends an answer it had begun. */
const BREAKS: Record<string, unknown> = {
  error: { error: { message: PROVIDER_TEXT } }, length: { choices: [{ delta: {}, finish_reason: "length" }] }, filter: { choices: [{ delta: {}, finish_reason: "content_filter" }] },
};
for (const [name, end] of Object.entries(BREAKS)) {
  STREAMS[`text_${name}`] = [{ choices: [{ delta: { content: "Svaret er" } }] }, end];
  STREAMS[`call_${name}`] = [{ choices: [call("t0", "{}")] }, end];
}

/** Answers by model id: `ok-*`, `missing-*` (404), `denied-*` (401), `google-*` (401 on an old token), `hang-*`, {@link STREAMS}, `status-<n>-<Retry-After>`,
 *  and three that refuse a part of the request. */
async function modelAnswer(req: Request, streaming: boolean): Promise<Response> {
  const body = (await req.json()) as ModelRequest;
  const { model } = body;
  calls.push(model);
  if (streaming) requests.push({ ...body, credential: req.headers.get("authorization") });
  const kind = model.split("/").at(-1)!.split("-")[0];
  if (kind === "missing") return Response.json({ error: { message: PROVIDER_TEXT } }, { status: 404 });
  if (kind === "denied") return Response.json({ error: { message: `bad key ${TOKEN}` } }, { status: 401 });
  if (kind === "google" && req.headers.get("authorization") !== `Bearer ${googleToken}`) return Response.json({}, { status: 401 });
  if (kind === "busy") return Response.json({ error: { message: PROVIDER_TEXT } }, { status: 429 });
  if (kind === "hang") return hang();
  if (kind === "slow") await Bun.sleep(500);
  if (kind === "status") {
    const [, status, after] = model.split("-");
    return Response.json({}, { status: Number(status), headers: after ? { "Retry-After": after } : {} });
  }
  const refuses = { limited: (body.max_tokens ?? 0) > 4096, toolless: body.tools !== undefined, systemless: body.messages.some((m) => m.role === "system") };
  if (refuses[kind as keyof typeof refuses]) return Response.json({ error: { message: PROVIDER_TEXT } }, { status: 400 });
  const stream = STREAMS[kind!];
  if (stream && body.messages.at(-1)!.role !== "tool") return new Response([...stream.map((c) => JSON.stringify(c)), "[DONE]"].map((d) => `data: ${d}\n\n`).join(""));
  if (!streaming) return Response.json({ model, choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  return new Response(`data: ${JSON.stringify({ model, choices: [{ delta: { content: "OK" } }] })}\n\ndata: [DONE]\n\n`);
}

/** What the knowledge service says when its server asks for the collections. */
let knowledge: "up" | "slow" | "down" | "hangs" = "up";
let knowledgeDropped = 0;
let mcpUp = true;
async function mcpAnswer(req: Request, tools: number, named?: string): Promise<Response> {
  if (!mcpUp) return new Response("restarting", { status: 503 });
  if (req.method !== "POST") return new Response(null, { status: 405 });
  const msg = (await req.json()) as { id?: number; method: string };
  calls.push(`mcp ${msg.method}`);
  if (msg.id === undefined) return new Response(null, { status: 202 });
  if (msg.method === "tools/call") {
    if (knowledge === "hangs") return hang();
    if (knowledge === "slow") await Bun.sleep(500);
    const text = `- wiki: ${knowledge === "down" ? PROVIDER_TEXT : "10 documents"}`;
    return Response.json({ jsonrpc: "2.0", id: msg.id, result: { isError: knowledge === "down", content: [{ type: "text", text }] } });
  }
  if (named && msg.method === "tools/list") return Response.json({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: named, inputSchema: { type: "object" } }] } });
  const result = msg.method === "initialize"
    ? { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "stub", version: "1" } }
    : { tools: Array.from({ length: tools }, (_, i) => ({ name: `t${i}`, inputSchema: { type: "object", additionalProperties: false, properties: { a: { type: "string" } } } })) };
  return Response.json({ jsonrpc: "2.0", id: msg.id, result });
}

const server = Bun.serve({
  port: 0, hostname: "127.0.0.1", idleTimeout: 0,
  fetch(req) {
    const p = new URL(req.url).pathname;
    if (p === "/v1/chat/completions") return modelAnswer(req, true);
    if (p === "/helper") return modelAnswer(req, false);
    if (p === "/mcp") return mcpAnswer(req, 2);
    if (p === "/mcp-knowledge") return mcpAnswer(req, 1, "list_collections");
    if (p === "/mcp-research") return mcpAnswer(req, 1, "research_knowledge");
    if (p === "/api/collections") req.signal.addEventListener("abort", () => void knowledgeDropped++);
    if (p === "/api/collections") return knowledge === "up" || knowledge === "slow" ? Response.json([]) : knowledge === "hangs" ? hang() : new Response("down", { status: 503 });
    if (p === "/mcp-empty") return mcpAnswer(req, 0);
    if (p === "/mcp-keyed") return req.headers.get("x-key") === "riktig" ? mcpAnswer(req, 1) : new Response("no", { status: 401 });
    if (p === "/mcp-denied") return new Response(`no ${TOKEN}`, { status: 403 });
    if (p === "/mcp-hang") return hang();
    return new Response(null, { status: 404 });
  },
});
const base = `http://127.0.0.1:${server.port}`;
/** A port nothing listens on. */
const closed = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
const refusedUrl = `http://127.0.0.1:${closed.port}/mcp`;
closed.stop(true);

const realFetch = globalThis.fetch;
/** What the metadata server hands out; `google-*` models accept no other. */
let googleToken = TOKEN;

// ── The instance ─────────────────────────────────────────────────────────────

const ENV = ["MUNINN_BOTS_DIR", "MUNINN_PROFILE", "HAIKU_BACKEND", "HAIKU_VERTEX_MODEL", "VERTEX_PROJECT_ID", "VERTEX_REGION", "OPENAI_API_KEY", "NAIS_APP_IMAGE", "OPENAI_COMPAT_MAX_TOOL_TURNS"] as const;
const savedEnv = ENV.map((name) => [name, process.env[name]] as const);

let logs: LogRecord[] = [];
/** The run's own lines; the connectors and the router log theirs too. */
const ownLogs = () => logs.filter((r) => r.category.at(-1) === "self-check");
const logText = (r: LogRecord) => r.message.map(String).join("");

type McpEntry = { type?: string; url?: string; command?: string; args?: string[]; headers?: Record<string, string> };

/** `bots`: name → chat model, MCP servers and other config fields. One bot folder each. */
function instance(bots: Record<string, { model: string; mcp?: Record<string, McpEntry>; config?: object }>, helper = "ok-helper") {
  const dir = testTempDirSync(path.join(tmpdir(), "muninn-self-check-"));
  for (const [name, { model, mcp, config }] of Object.entries(bots)) {
    mkdirSync(path.join(dir, name));
    writeFileSync(path.join(dir, name, "CLAUDE.md"), "# Bot\n");
    writeFileSync(path.join(dir, name, "config.json"), JSON.stringify({ connector: "openai-compat", model, baseUrl: `${base}/v1`, ...config }));
    if (mcp) writeFileSync(path.join(dir, name, ".mcp.json"), JSON.stringify({ mcpServers: mcp }));
  }
  process.env.MUNINN_BOTS_DIR = dir;
  process.env.HAIKU_VERTEX_MODEL = `google/${helper}`;
}

const CONFIG = { dashboardPort: 3010, claudeModel: "sonnet", claudeTimeoutMs: 60_000, profile: "nais", knowledgeApiUrl: base } as Config;

function app(role: AuthRole | null = null, profile: MuninnProfile = "nais"): Hono {
  const outer = new Hono();
  if (role !== null) {
    const auth = resolveAuthConfig({
      MUNINN_AUTH: "local", MUNINN_LOCAL_TOKEN: "a-sufficiently-long-secret", MUNINN_LOCAL_USER: "rune", MUNINN_ADMIN_IDENTS: "A123456",
      MUNINN_ALLOWED_ORIGINS: "https://muninn.example.test",
    });
    outer.use("*", async (c, next) => {
      c.set("role", role);
      await next();
    });
    outer.use("*", createZoneMiddleware(auth, { wikiReadSlice: true }));
  }
  outer.route("/", createDashboardRoutes({ ...CONFIG, profile }));
  return outer;
}

async function check(): Promise<{ result: SelfCheckResult; text: string; item: (kind: string, name?: string) => SelfCheckItem }> {
  const res = await app().request("/api/self-check");
  expect(res.status).toBe(200);
  const text = await res.text();
  const result = JSON.parse(text) as SelfCheckResult;
  return {
    result, text,
    item: (kind, name) => result.items.find((i) => i.kind === kind && (name === undefined || i.name === name))!,
  };
}

beforeAll(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("metadata.google.internal")) return Response.json({ access_token: googleToken, expires_in: 3600 });
    if (url.includes("aiplatform.googleapis.com") && String(init?.body).includes('"stream":true')) return realFetch(`${base}/v1/chat/completions`, init);
    if (url.includes("aiplatform.googleapis.com")) return realFetch(`${base}/helper`, init);
    return realFetch(input, init);
  }) as typeof fetch;
});
beforeEach(async () => {
  calls.length = 0;
  requests.length = 0;
  mcpUp = true;
  knowledge = "up";
  toolCache.reset();
  logs = [];
  process.env.MUNINN_PROFILE = "nais"; // the helper router then has no Claude CLI to fall back to
  process.env.HAIKU_BACKEND = "vertex";
  process.env.VERTEX_PROJECT_ID = PROJECT;
  process.env.VERTEX_REGION = "europe-north1";
  process.env.OPENAI_API_KEY = TOKEN;
  delete process.env.OPENAI_COMPAT_MAX_TOOL_TURNS;
  process.env.NAIS_APP_IMAGE = `registry.example/${PROJECT}/muninn:2026.12.19-abc1234`;
  __resetSelfCheckForTest({ modelMs: 600, mcpMs: 400 });
  await configure({
    reset: true,
    sinks: { memory: (r: LogRecord) => void logs.push(r) },
    loggers: [{ category: ["muninn"], sinks: ["memory"], lowestLevel: "info" }, { category: ["logtape"], sinks: [], lowestLevel: "fatal" }],
  });
});
afterEach(async () => {
  await disconnectAll();
  for (const c of hung.splice(0)) try { c.close(); } catch { /* the client is gone */ }
  await reset();
});
afterAll(async () => {
  // The token provider is the process's: drop the fake token.
  vertexTokens.invalidate((await vertexTokens.acquire()).generation);
  globalThis.fetch = realFetch;
  for (const [name, value] of savedEnv) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  __resetSelfCheckForTest();
  server.stop(true);
});

describe("GET /api/self-check", () => {
  test("all ok: each item's status, the model asked, the ref, and one info line", async () => {
    instance({ alfa: { model: "ok-chat", mcp: { kunnskap: { type: "http", url: `${base}/mcp` } } }, beta: { model: "ok-chat" } });
    const { result, item } = await check();
    expect(result.items.filter((i) => i.status === "failed")).toEqual([]);
    expect(result).toMatchObject({ ok: true, ref: "2026.12.19-abc1234" });
    expect(item("chat-model", "alfa")).toMatchObject({ status: "ok", model: "ok-chat", detail: "The model answered." });
    expect(item("helper-model")).toMatchObject({ name: "vertex", status: "ok", model: "google/ok-helper", bots: ["alfa", "beta"] });
    expect(item("mcp-server", "alfa/kunnskap")).toMatchObject({ status: "ok", detail: "Connected; 2 tools." });
    expect(item("mcp-server", "beta/-").status).toBe("skipped");
    expect(item("wiki-mirror").status).toBe("skipped");
    expect(item("migrations")).toMatchObject({ status: "ok", applied: item("migrations").shipped });
    // One call per bot's chat model, one for the helper both bots share; no tool is called.
    expect(calls.filter((c) => !c.startsWith("mcp")).sort()).toEqual(["google/ok-helper", "ok-chat", "ok-chat"]);
    expect(calls).not.toContain("mcp tools/call");
    expect(ownLogs().map((r) => r.level)).toEqual(["info"]);
  });

  test("a model or tool server that is missing, refused, refusing or hung fails alone, within the time limit", async () => {
    instance({
      borte: { model: "missing-chat", mcp: {
        nede: { type: "http", url: refusedUrl }, stengt: { type: "http", url: `${base}/mcp-denied` },
        henger: { type: "http", url: `${base}/mcp-hang` }, tom: { type: "http", url: `${base}/mcp-empty` },
        oppe: { type: "http", url: `${base}/mcp` }, feil: { type: "http" },
      } },
      nektet: { model: "denied-chat" }, henger: { model: "hang-chat" }, taus: { model: "empty-chat" }, frisk: { model: "ok-chat" },
    }, "missing-helper");
    const start = performance.now();
    const { result, item } = await check();
    expect(performance.now() - start).toBeLessThan(1_500); // the longest item is 600 ms; one after another would be 2.4 s of hangs and more
    expect(result.ok).toBe(false);
    expect(item("chat-model", "borte")).toMatchObject({ status: "failed", model: "missing-chat", detail: expect.stringContaining("(HTTP 404)") });
    expect(item("helper-model")).toMatchObject({ status: "failed", model: "google/missing-helper", detail: expect.stringContaining("(HTTP 404)") });
    expect(item("chat-model", "nektet")).toMatchObject({ status: "failed", detail: expect.stringContaining("(HTTP 401)") });
    expect(item("chat-model", "henger")).toMatchObject({ status: "failed", detail: expect.stringMatching(/^No answer/) });
    expect(item("chat-model", "taus")).toMatchObject({ status: "failed", detail: "The model answered with no text." });
    expect(item("chat-model", "frisk").status).toBe("ok");
    expect(item("chat-model", "frisk").durationMs).toBeLessThan(400);
    expect(item("mcp-server", "borte/nede")).toMatchObject({ status: "failed", detail: "Could not connect to the service." });
    expect(item("mcp-server", "borte/stengt")).toMatchObject({ status: "failed", detail: expect.stringContaining("(HTTP 403)") });
    expect(item("mcp-server", "borte/henger")).toMatchObject({ status: "failed", detail: expect.stringMatching(/^No answer/) });
    expect(item("mcp-server", "borte/tom")).toMatchObject({ status: "failed", detail: "Connected, but the server lists no tools." });
    expect(item("mcp-server", "borte/feil").status).toBe("failed");
    expect(item("mcp-server", "borte/oppe").status).toBe("ok");
  });

  test("the answer holds no credential, project id, address or provider text; the log has each status, and on nais no text of a model service", async () => {
    instance({ borte: { model: "missing-chat", mcp: { stengt: { type: "http", url: `${base}/mcp-denied` }, nede: { type: "http", url: refusedUrl } } }, nektet: { model: "denied-chat" } }, "missing-helper");
    const { text, result } = await check();
    expect(result.ok).toBe(false);
    for (const secret of [PROJECT, TOKEN, "leverandøren", "127.0.0.1", "Reply with", "bad key", tmpdir()]) expect(text, secret).not.toContain(secret);
    const own = ownLogs();
    expect(own.map((r) => r.level)).toEqual(["error"]);
    expect(logText(own[0]!)).toContain("chat-model borte (missing-chat):");
    const errors = own[0]!.properties.errors as Record<string, string>;
    // The connector and the helper router withhold a provider's text on `nais` (`loggedErrorBody`, `withoutProviderText`).
    expect(errors["chat-model borte"]).toContain("API error 404");
    expect(errors["helper-model vertex"]).toMatch(/vertex call failed: .*\b404\b/);
    expect(JSON.stringify([errors["chat-model borte"], errors["helper-model vertex"]])).not.toContain("leverandøren");
  });

  test("ten requests at once make one model call, and a finished result is reused for a while", async () => {
    __resetSelfCheckForTest({ reuseMs: 200 });
    instance({ alfa: { model: "ok-chat" } });
    const chat = () => calls.filter((c) => c === "ok-chat").length;
    const a = app();
    const all = await Promise.all(Array.from({ length: 10 }, async () => (await a.request("/api/self-check")).json() as Promise<SelfCheckResult>));
    expect(chat()).toBe(1);
    expect(new Set(all.map((r) => r.startedAt)).size).toBe(1);
    await a.request("/api/self-check");
    expect(chat()).toBe(1);
    await Bun.sleep(250);
    await a.request("/api/self-check");
    expect(chat()).toBe(2);
  });

  test("role `user` is refused before a model is called, on both profiles; `admin` is served", async () => {
    instance({ alfa: { model: "ok-chat" } });
    for (const profile of ["nais", "default"] as const) {
      for (const method of ["GET", "HEAD"]) {
        expect((await app("user", profile).request("/api/self-check", { method })).status).toBe(403);
      }
    }
    expect(calls).toEqual([]);
    expect((await app("admin").request("/api/self-check")).status).toBe(200);
    expect(calls).toContain("ok-chat");
  });

  test("a helper backend the router hides behind the Claude CLI is reported as failed", async () => {
    // The `cli` floor stands in: a `claude` on PATH that answers as the real one does.
    const bin = testTempDirSync(path.join(tmpdir(), "muninn-self-check-bin-"));
    writeFileSync(path.join(bin, "claude"), `#!/bin/sh\ntouch '${bin}/ran'\necho '{"type":"result","result":"OK","usage":{"input_tokens":1,"output_tokens":1}}'\n`, { mode: 0o755 });
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}:${savedPath}`;
    process.env.MUNINN_PROFILE = "default";
    __resetSelfCheckForTest({ modelMs: 5_000 });
    try {
      instance({ alfa: { model: "ok-chat" } }, "missing-helper");
      const { item } = await check();
      expect(item("helper-model")).toMatchObject({ name: "vertex", status: "failed", detail: expect.stringContaining("fall back to the Claude CLI") });
      expect(existsSync(path.join(bin, "ran"))).toBe(true);
      expect(existsSync(path.join(bin, "ran"))).toBe(true);
    } finally {
      process.env.PATH = savedPath;
    }
  });

  test("a helper backend that cannot run on this instance says so, without the settings' names", async () => {
    instance({ alfa: { model: "ok-chat" } });
    delete process.env.VERTEX_REGION;
    expect((await check()).item("helper-model")).toMatchObject({ status: "failed", detail: "No helper backend that can run here is configured." });
  });

  test("no bots, and an unreadable .mcp.json, are failures and not an empty ok", async () => {
    instance({});
    expect((await check()).result.ok).toBe(false);
    __resetSelfCheckForTest();
    instance({ alfa: { model: "ok-chat" } });
    writeFileSync(path.join(process.env.MUNINN_BOTS_DIR!, "alfa", ".mcp.json"), "{ half");
    expect((await check()).item("mcp-server", "alfa/-")).toMatchObject({ status: "failed", detail: "The bot's .mcp.json cannot be read." });
  });

  test("a registered mirror is reported without its path, and one that never started is a failure", async () => {
    instance({ alfa: { model: "ok-chat" } });
    const root = path.join(tmpdir(), "hemmelig-rot");
    const status: BucketMirrorStatus = { health: "failing", lastSuccessAt: Date.now() - 3_600_000, consecutiveFailures: 4, failedObjects: 0 };
    const unregister = registerBucketMirrorStatus({ root, status: () => status });
    try {
      const res = await (async () => {
        const outer = new Hono();
        const entry = { bucket: "b", prefix: "", root };
        outer.route("/", createDashboardRoutes({ ...CONFIG, wikiBucketMirrors: { mirrors: [entry, entry], refused: [], intervalMs: 60_000 } } as unknown as Config));
        return (await outer.request("/api/self-check")).text();
      })();
      const items = (JSON.parse(res) as SelfCheckResult).items.filter((i) => i.kind === "wiki-mirror");
      expect(items).toMatchObject([
        { name: "mirror 1", status: "failed", ageMs: expect.any(Number), detail: "The last 4 polls failed; last complete 3600 s ago." },
        { name: "not started", status: "failed", detail: "1 of 2 configured mirrors did not start." },
      ]);
      expect(res).not.toContain("hemmelig-rot");
    } finally {
      unregister();
    }
  });
});

describe("the mcp-server item", () => {
  const items = async (names: string[], collectionsMs = 300) => {
    __resetSelfCheckForTest({ modelMs: 600, mcpMs: 400, collectionsMs });
    instance({ alfa: { model: "ok-chat", mcp: Object.fromEntries(names.map((n) => [n, { type: "http", url: `${base}/mcp-${n}` }])) } });
    const { item, text } = await check();
    return { text, of: names.map((n) => { const { status, detail } = item("mcp-server", `alfa/${n}`); return { status, detail }; }) };
  };

  test("a server whose knowledge service is down fails, with the reason in the log only", async () => {
    const both = ["knowledge", "research"];
    expect((await items(both)).of).toEqual(Array(2).fill({ status: "ok", detail: "Connected; 1 tools." }));
    knowledge = "slow"; // slower than the server's own limit, within the collections'
    expect((await items(["knowledge"], 2_000)).of).toMatchObject([{ status: "ok" }]);
    knowledge = "down";
    const down = await items(both);
    expect(down.of).toEqual([
      { status: "failed", detail: "Connected, but the server cannot list its collections." },
      { status: "failed", detail: "Connected, but the knowledge service behind it does not answer." },
    ]);
    expect(down.text).not.toContain("leverandøren");
    const errors = ownLogs().at(-1)!.properties.errors as Record<string, string>;
    expect(errors["mcp-server alfa/knowledge"]).toContain("leverandøren");
    expect(errors["mcp-server alfa/research"]).toContain("API returned 503");
    knowledge = "hangs";
    const start = performance.now();
    expect((await items(both)).of).toMatchObject([{ status: "failed", detail: expect.stringMatching(/^No answer/) }, { status: "failed" }]);
    expect(performance.now() - start).toBeLessThan(700);
  });

  test("the bot's own connector decides how a server is reached", async () => {
    const bin = testTempDirSync(path.join(tmpdir(), "muninn-self-check-bin-"));
    writeFileSync(path.join(bin, "claude"), `#!/bin/sh\necho '{"type":"result","result":"OK"}'\n`, { mode: 0o755 });
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}:${savedPath}`;
    try {
      const mcp = { nokkel: { type: "http", url: `${base}/mcp-keyed`, headers: { "x-key": "riktig" } }, skjev: { type: "http", url: `${base}/mcp-keyed`, headers: { "x-key": "“riktig”" } } };
      instance({ alfa: { model: "sonnet", mcp, config: { connector: "claude-cli" } }, beta: { model: "ok-chat", mcp } });
      const { item } = await check();
      expect(item("mcp-server", "alfa/nokkel").status).toBe("ok");
      expect(item("mcp-server", "beta/nokkel")).toMatchObject({ status: "failed", detail: expect.stringContaining("(HTTP 401)") });
      // The log line holds the whole error, so it must not quote the value.
      expect((ownLogs().at(-1)!.properties.errors as Record<string, string>)["mcp-server alfa/skjev"]).toBe("Error: invalid header x-key for http");
    } finally {
      process.env.PATH = savedPath;
    }
  });

  test("a stop ends a running check without an error line, and refuses a new one", async () => {
    __resetSelfCheckForTest({ modelMs: 600, mcpMs: 5_000 });
    __resetMcpShortLivedForTest(600); // the close waits this long for a server that never answers
    instance({ alfa: { model: "ok-chat", mcp: { henger: { type: "http", url: `${base}/mcp-hang` } } } });
    const running = check();
    for (let i = 0; i < 100 && hung.length === 0; i++) await Bun.sleep(10);
    const start = performance.now();
    const stopped = stopSelfCheck();
    expect((await running).item("mcp-server", "alfa/henger").status).toBe("failed");
    expect(performance.now() - start).toBeLessThan(400);
    await stopped;
    expect(performance.now() - start).toBeGreaterThan(550); // the close did hang, and only the stop waited for it
    expect(ownLogs()).toEqual([]);
    calls.length = 0;
    expect((await app().request("/api/self-check")).status).toBe(500);
    expect(calls).toEqual([]);
  });
});

test("a stop drops the request to the knowledge service", async () => {
  __resetSelfCheckForTest({ collectionsMs: 5_000 });
  knowledge = "hangs";
  instance({ alfa: { model: "ok-chat", mcp: { research: { type: "http", url: `${base}/mcp-research` } } } });
  const running = check();
  for (let i = 0; i < 200 && hung.length === 0; i++) await Bun.sleep(10);
  const before = knowledgeDropped;
  await stopSelfCheck();
  await running;
  for (let i = 0; i < 50 && knowledgeDropped === before; i++) await Bun.sleep(10);
  expect(knowledgeDropped).toBe(before + 1);
});

describe("the chat-model item", () => {
  const kunnskap = { kunnskap: { type: "http", url: `${base}/mcp` } };
  const ask = async (model: string, rest: { mcp?: Record<string, McpEntry>; config?: object } = { mcp: kunnskap }) => {
    __resetSelfCheckForTest({ modelMs: 2_000, mcpMs: 400 });
    requests.length = 0;
    instance({ alfa: { model, ...rest } });
    return (await check()).item("chat-model");
  };

  test("a token limit the model refuses fails: the bot's own value is sent", async () => {
    expect(await ask("limited-chat", { config: { thinkingMaxTokens: 65_536 } })).toMatchObject({ status: "failed", detail: "The service answered HTTP 400." });
    expect(requests.map((r) => r.max_tokens)).toEqual([65_536]);
    expect((await ask("limited-chat", { config: { thinkingMaxTokens: 1_000 } })).status).toBe("ok");
  });

  test("a model that refuses the bot's tools, or a system message, fails", async () => {
    expect(await ask("toolless-chat")).toMatchObject({ status: "failed", detail: "The service answered HTTP 400." });
    expect(await ask("systemless-chat")).toMatchObject({ status: "failed", detail: "The service answered HTTP 400." });
    expect(calls).not.toContain("mcp tools/call");
  });

  test("the request is the first one a turn sends, with the tools loaded or not", async () => {
    const turn = async () => {
      const [bot] = discoverAllBots();
      await executePrompt(requests[0]!.messages.at(-1)!.content, CONFIG, bot!, bot!.persona);
      return requests[1];
    };
    for (const turns of ["1", undefined]) {
      if (turns) process.env.OPENAI_COMPAT_MAX_TOOL_TURNS = turns; else delete process.env.OPENAI_COMPAT_MAX_TOOL_TURNS;
      toolCache.reset();
      expect(await ask("ok-chat")).toMatchObject({ status: "ok", detail: "The model answered." });
      expect(requests).toHaveLength(1);
      expect(requests[0]!.tools?.map((t) => t.function.name)).toEqual(["t0", "t1"]);
      expect(requests[0]!.credential).toBe(`Bearer ${TOKEN}`);
      expect(requests[0]!).toEqual((await turn())!);
    }
  });

  test("a connection a turn holds is used and kept, and none is left behind otherwise", async () => {
    await ask("ok-chat");
    expect(requests[0]!.tools).toHaveLength(2);
    expect(isConnected("alfa", "kunnskap")).toBe(false);
    await loadToolsForBot(discoverAllBots()[0]!);
    calls.length = 0;
    await ask("ok-chat");
    expect(requests[0]!.tools).toHaveLength(2);
    expect(isConnected("alfa", "kunnskap")).toBe(true);
    expect(calls.filter((c) => c === "mcp initialize")).toHaveLength(1); // the mcp-server item's ping
    // A turn keeps its list while every server is connected, also when `.mcp.json` has changed.
    calls.length = 0;
    await ask("ok-chat", { mcp: { ...kunnskap, ny: { type: "http", url: `${base}/mcp` } } });
    expect(requests[0]!.tools).toHaveLength(2);
    expect(calls.filter((c) => c === "mcp initialize")).toHaveLength(2);
  });

  test("with one server connected and one down, only the one that is down is asked again", async () => {
    const mcp = { ...kunnskap, nede: { type: "http", url: refusedUrl } };
    await ask("ok-chat", { mcp });
    await loadToolsForBot(discoverAllBots()[0]!);
    calls.length = 0;
    expect((await ask("ok-chat", { mcp })).detail).toBe("The model answered. Tools were not sent: nede could not be reached.");
    expect(requests[0]!.tools).toHaveLength(2);
    expect(calls.filter((c) => c === "mcp initialize")).toHaveLength(1); // the mcp-server item's ping
  });

  test("tool servers that cannot be reached are named, and the next turn tries them again", async () => {
    mcpUp = false;
    const mcp = { ...kunnskap, henger: { type: "http", url: `${base}/mcp-hang` }, tom: { type: "http", url: `${base}/mcp-empty` } };
    const note = "Tools were not sent: kunnskap, henger, tom could not be reached.";
    expect(await ask("ok-chat", { mcp })).toMatchObject({ status: "ok", detail: `The model answered. ${note}` });
    expect(await ask("missing-chat", { mcp })).toMatchObject({ status: "failed", detail: expect.stringContaining(`(HTTP 404). ${note}`) });
    mcpUp = true;
    expect(await ask("ok-chat", { mcp })).toMatchObject({ status: "ok", detail: "The model answered. Tools were not sent: henger could not be reached." });
    expect(requests[0]!.tools).toHaveLength(2);
    mcpUp = false;
    await ask("ok-chat");
    mcpUp = true;
    expect((await loadToolsForBot(discoverAllBots()[0]!)).openaiTools).toHaveLength(2);
  });

  test("a Google token the service refuses is dropped, so the next check has a new one", async () => {
    const config = { baseUrl: `https://europe-north1-aiplatform.googleapis.com/v1/projects/${PROJECT}/locations/europe-north1/endpoints/openapi` };
    const old = async () => {
      vertexTokens.invalidate((await vertexTokens.acquire()).generation);
      googleToken = "gammelt";
      await vertexTokens.acquire();
      googleToken = "nytt";
    };
    const refused = "The service refused the credential or the caller (HTTP 401).";
    try {
      await old();
      const checks = [];
      for (let i = 0; i < 2; i++) checks.push({ ...(await ask("google-chat", { config })), sent: requests.map((r) => r.credential) });
      expect(checks.map((c) => [c.status, c.sent])).toEqual([["failed", ["Bearer gammelt"]], ["ok", ["Bearer nytt"]]]);
      expect(checks[0]!.detail).toBe(`${refused} This was one try; a chat turn tries again with a new token.`);
      await old();
      expect(await turn()).toEqual({ answer: "OK", requests: 2 }); // what the sentence says of a turn
      // A static key is not dropped, and a turn does not try it again.
      expect((await ask("denied-chat")).detail).toBe(refused);
    } finally {
      googleToken = TOKEN;
    }
  });

  test("a 429 names the limit, and a full resource name is cut to its last part", async () => {
    expect(await ask(`projects/${PROJECT}/locations/x/publishers/google/models/busy-chat`)).toMatchObject({
      status: "failed", model: "busy-chat", detail: "The service is refusing calls over a rate or quota limit (HTTP 429). This was one try; a chat turn tries again after this failure.",
    });
    expect(JSON.stringify(ownLogs().map(logText))).not.toContain(PROJECT);
  });

  test("an unreadable .mcp.json is said too", async () => {
    instance({ alfa: { model: "ok-chat" } });
    writeFileSync(path.join(process.env.MUNINN_BOTS_DIR!, "alfa", ".mcp.json"), "{ half");
    expect((await check()).item("chat-model")).toMatchObject({ status: "ok", detail: "The model answered. Tools were not sent: the bot's .mcp.json cannot be read." });
  });

  for (const [model, status, detail] of [
    ["answers-chat", "ok", "The model answered."],
    ["calls-chat", "ok", "The model answered with a tool call; no tool was run."],
    ["reasons-chat", "failed", "The model stopped at its token limit before it answered."],
    ["thinks-chat", "failed", "The model stopped at its token limit before it answered."],
    ["thought-chat", "failed", "The model reasoned and gave no answer."],
    ["filtered-chat", "failed", "The service's content filter stopped the answer."],
    ["errors-chat", "failed", "The service sent an error instead of an answer."],
    ["empty-chat", "failed", "The model answered with no text."],
    ["half-chat", "failed", "The model called a tool with arguments that cannot be read."],
    ["listed-chat", "failed", "The model called a tool with arguments that cannot be read."],
    ["unknown-chat", "failed", "The model called a tool it was not offered."],
  ] as const) {
    test(`${model}: ${status}, after one request`, async () => {
      expect(await ask(model)).toMatchObject({ status, detail });
      expect(requests).toHaveLength(1);
      expect(calls).not.toContain("mcp tools/call");
      if (status === "failed") expect(ownLogs()[0]!.properties.errors).toHaveProperty(["chat-model alfa"]);
      if (model === "errors-chat") expect(JSON.stringify(ownLogs()[0]!.properties.errors)).toContain(PROVIDER_TEXT);
    });
  }

  /** What a chat turn on the same bot gives, and how many requests it sent. */
  const turn = async () => {
    const [bot] = discoverAllBots();
    requests.length = 0;
    const answer = await executePrompt("hei", CONFIG, bot!, bot!.persona, () => {}).then((r) => r.result, (err: Error) => err.name);
    return { answer, requests: requests.length };
  };

  for (const [name, what] of [["error", "The service then sent an error"], ["length", "It stopped at its token limit"], ["filter", "The service's content filter then stopped it"]] as const) {
    test(`an answer that began and was ended by ${name}: ok with a note, as a turn uses it`, async () => {
      const text = await ask(`text_${name}-chat`);
      expect(await turn()).toEqual({ answer: "Svaret er", requests: 1 });
      const called = await ask(`call_${name}-chat`);
      expect(await turn()).toEqual({ answer: "OK", requests: 2 });
      expect([text, called].map((i) => [i.status, i.detail])).toEqual([
        ["ok", `The model answered. ${what}; a chat turn shows the text so far as the whole answer.`],
        ["ok", `The model answered with a tool call; no tool was run. ${what}; a chat turn runs the tool and goes on.`],
      ]);
      expect(JSON.stringify([text, called])).not.toContain("leverandøren");
    });
  }

  test("a limit of no requests fails without one, as a turn sends none", async () => {
    for (const limit of ["0", "-1"]) {
      process.env.OPENAI_COMPAT_MAX_TOOL_TURNS = limit;
      const item = await ask("ok-chat");
      expect(requests).toEqual([]);
      expect(await turn()).toEqual({ answer: "(Exceeded maximum tool call turns)", requests: 0 });
      expect(item).toMatchObject({ status: "failed", detail: "The limit on a turn's model requests is 0 or below, so a chat turn never asks the model." });
    }
  });

  test("a failure says that a turn tries again for exactly the ones where it does", async () => {
    const sleep = retryClock.sleep;
    retryClock.sleep = async () => {};
    const upstream = startFakeUpstream();
    const lost: Record<string, UpstreamStep> = { dropped: { drop: true }, broken: { chunks: [], end: "cut" }, cut: { chunks: [textChunk("Svaret er")], end: "cut" } };
    try {
      const said: Record<string, unknown> = {};
      const sent: Record<string, unknown> = {};
      for (const model of ["status-429", "status-429-14", "status-429-15", "status-500", "status-503", "status-400", "status-401", "status-404", "refused", ...Object.keys(lost)]) {
        if (lost[model]) upstream.script(lost[model]);
        const item = await ask(model, lost[model] ? { config: { baseUrl: upstream.baseUrl } } : model === "refused" ? { config: { baseUrl: refusedUrl } } : {});
        expect([model, item.status, requests.length + (lost[model] ? upstream.requests.length : 0)]).toEqual([model, "failed", model === "refused" ? 0 : 1]);
        said[model] = item.detail.endsWith(" This was one try; a chat turn tries again after this failure.");
        logs = [];
        await turn();
        sent[model] = logs.some((r) => logText(r).startsWith("Model request failed"));
      }
      expect(said).toEqual(sent);
      expect(Object.keys(sent).filter((m) => sent[m])).toEqual(["status-429", "status-429-14", "status-500", "status-503", "refused", "dropped", "broken"]);
      // Here the turn's own random part decides, so the item promises nothing.
      expect(asksAgain(new OpenAiCompatHttpError(429, "", 14_400))).toBe(false);
      toolCache.reset(); // the turns above hold an empty list
      expect((await ask("status-503", { mcp: { nede: { type: "http", url: refusedUrl } } })).detail)
        .toBe("The service answered HTTP 503. This was one try; a chat turn tries again after this failure. Tools were not sent: nede could not be reached.");
    } finally {
      upstream.stop();
      retryClock.sleep = sleep;
    }
  });

  test("a slow tool server takes nothing from the model's time", async () => {
    __resetSelfCheckForTest({ modelMs: 800, mcpMs: 400 });
    instance({ alfa: { model: "slow-chat", mcp: { henger: { type: "http", url: `${base}/mcp-hang` } } } });
    expect((await check()).item("chat-model")).toMatchObject({ status: "ok", detail: "The model answered. Tools were not sent: henger could not be reached." });
  });

  test("a tool call is no answer where the turn's only request forbids one", async () => {
    process.env.OPENAI_COMPAT_MAX_TOOL_TURNS = "1";
    expect(await ask("calls-chat")).toMatchObject({ status: "failed", detail: "The model called a tool where the turn's last request must be an answer." });
  });

  test("another connector keeps its normal path, and the item says what was not tested", async () => {
    const bin = testTempDirSync(path.join(tmpdir(), "muninn-self-check-bin-"));
    writeFileSync(path.join(bin, "claude"), `#!/bin/sh\necho '{"type":"result","result":"OK","usage":{"input_tokens":1,"output_tokens":1}}'\n`, { mode: 0o755 });
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}:${savedPath}`;
    try {
      expect(await ask("sonnet", { config: { connector: "claude-cli" } })).toMatchObject({
        status: "ok", detail: "The model answered. Not tested with this connector: the bot's tools and system prompt.",
      });
    } finally {
      process.env.PATH = savedPath;
    }
  });
});

describe("after boot", () => {
  const settled = async () => {
    for (let i = 0; i < 100 && ownLogs().length === 0; i++) await Bun.sleep(20);
  };

  test("all ok is one info line, a failure one error line naming it; the call returns before any work", async () => {
    for (const [model, level, text] of [["ok-chat", "info", "none failed"], ["missing-chat", "error", "chat-model alfa (missing-chat)"]] as const) {
      __resetSelfCheckForTest({ modelMs: 600 });
      logs = [];
      calls.length = 0;
      instance({ alfa: { model } });
      startBootSelfCheck(CONFIG, { env: {}, delayMs: 1 });
      expect(calls).toEqual([]);
      await settled();
      await Bun.sleep(50);
      expect(ownLogs().map((r) => r.level)).toEqual([level]);
      expect(logText(ownLogs()[0]!)).toContain(text);
      expect(ownLogs()[0]!.properties.trigger).toBe("boot");
    }
  });

  test("off on the default profile, with SELF_CHECK_AT_BOOT=0, and once cancelled", async () => {
    instance({ alfa: { model: "ok-chat" } });
    startBootSelfCheck({ ...CONFIG, profile: "default" }, { env: {}, delayMs: 1 });
    startBootSelfCheck(CONFIG, { env: { SELF_CHECK_AT_BOOT: "0" }, delayMs: 1 });
    startBootSelfCheck(CONFIG, { env: {}, delayMs: 30 })();
    await Bun.sleep(100);
    expect(calls).toEqual([]);
  });

  test("a process that has nothing else to do does not wait for it", async () => {
    const child = Bun.spawn([process.execPath, "-e", `(await import(${JSON.stringify(path.join(import.meta.dir, "self-check.ts"))})).startBootSelfCheck({ profile: "nais" }, { env: {} }); console.log("armed")`], { stdout: "pipe", stderr: "ignore" });
    const killer = setTimeout(() => child.kill("SIGKILL"), 10_000);
    const start = performance.now();
    expect(await new Response(child.stdout).text()).toBe("armed\n");
    expect(await child.exited).toBe(0);
    expect(performance.now() - start).toBeLessThan(10_000);
    clearTimeout(killer);
  }, 15_000);

  test("a bots folder that does not exist is an error line", async () => {
    process.env.MUNINN_BOTS_DIR = path.join(tmpdir(), "muninn-no-such-bots-dir");
    startBootSelfCheck(CONFIG, { env: {}, delayMs: 1 });
    await settled();
    expect(ownLogs().map((r) => r.level)).toEqual(["error"]);
  });

  test("SELF_CHECK_AT_BOOT", () => {
    const on = (value: string | undefined, profile: MuninnProfile) => selfCheckAtBoot({ SELF_CHECK_AT_BOOT: value }, profile);
    expect([on(undefined, "nais"), on("", "nais"), on("true", "default"), on(" 1 ", "default")].map((r) => [r.on, r.warning])).toEqual(Array(4).fill([true, null]));
    expect([on(undefined, "default"), on("false", "nais"), on("0", "nais")].map((r) => [r.on, r.warning])).toEqual(Array(3).fill([false, null]));
    expect(on("ja", "nais")).toEqual({ on: true, warning: expect.stringContaining("SELF_CHECK_AT_BOOT") });
    expect(on("ja", "default").on).toBe(false);
  });
});

describe("the verdicts", () => {
  test("migrations: behind, level, and a database newer than the image", () => {
    expect(migrationOutcome(["001", "002"], ["001", "002", "003"])).toMatchObject({ status: "failed", applied: "002", shipped: "003", detail: expect.stringContaining("first 003") });
    expect(migrationOutcome(["001", "003"], ["001", "002", "003"])).toMatchObject({ status: "failed", detail: expect.stringContaining("first 002") });
    expect(migrationOutcome([], ["001"])).toMatchObject({ status: "failed", applied: null });
    expect(migrationOutcome(["001"], ["001"])).toMatchObject({ status: "ok" });
    expect(migrationOutcome(["001", "002"], ["001"])).toMatchObject({ status: "ok", detail: expect.stringContaining("newer than this image") });
    expect(migrationOutcome(["001"], [])).toMatchObject({ status: "failed" });
  });

  test("mirrors: each health, and an `ok` one that stopped polling", () => {
    const now = 10_000_000;
    const of = (health: BucketMirrorStatus["health"], age: number | null, interval = 60_000) =>
      mirrorOutcome({ health, lastSuccessAt: age === null ? null : now - age, consecutiveFailures: 1, failedObjects: 2 }, interval, now).status;
    expect([of("ok", 30_000), of("starting", null), of("degraded", 0), of("failing", 0), of("refused", 0)]).toEqual(["ok", "skipped", "failed", "failed", "failed"]);
    expect([of("ok", 16 * 60_000), of("ok", 14 * 60_000), of("ok", 16 * 60_000, 10 * 60_000)]).toEqual(["failed", "ok", "ok"]);
  });

  test("the image tag, never the registry path", () => {
    expect(imageTag("europe.example.dev/project-x/team/app:2026.1-ab12")).toBe("2026.1-ab12");
    expect(imageTag(`app:v1@sha256:${"a".repeat(64)}`)).toBe("v1");
    for (const none of [undefined, "", "host:5000/app", "app", "app@sha256:abc"]) expect(imageTag(none)).toBeNull();
  });

  test("a limit the service names without a status", () => {
    for (const reason of ["rate_limit", "billing_error"]) {
      expect(failureSentence("chat-model", new ModelCallError("x", undefined, reason), 1)).toBe("The service is refusing calls over a rate or quota limit.");
    }
  });

  test("an error of no known shape gives the fixed sentence", () => {
    expect(failureSentence("chat-model", new Error(`exploded at ${PROJECT}`), 1)).toBe("The check failed; the log has the error.");
    expect(failureSentence("mcp-server", Object.assign(new Error("x"), { code: 404 }), 1)).toBe("The service answered HTTP 404.");
  });
});

describe("the running ref", () => {
  test("a boot record that does not come leaves the ref unknown, within the local limit", async () => {
    delete process.env.NAIS_APP_IMAGE;
    void startBootRecord(".", () => new Promise(() => {}));
    __resetSelfCheckForTest({ modelMs: 600, localMs: 200 });
    instance({ alfa: { model: "ok-chat" } });
    const { result, item } = await check();
    expect(result).toMatchObject({ ok: true, ref: null });
    expect(item("ref")).toMatchObject({ status: "skipped", detail: "This instance does not know which ref it runs." });
    expect(result.durationMs).toBeLessThan(500);
  });
});

describe("src/index.ts wiring", () => {
  test("the nais profile logs JSON; the boot check starts at top level once the server listens, and shutdown cancels it", () => {
    const text = readFileSync(path.join(import.meta.dir, "../index.ts"), "utf8");
    expect(text).toMatch(/^await setupLogging\(config\.logDir, \{ jsonConsole: config\.profile === "nais" \}\);$/m);
    const start = text.search(/^const cancelBootSelfCheck = startBootSelfCheck\(config\);$/m);
    expect(start).toBeGreaterThan(text.indexOf("= Bun.serve<"));
    const shutdown = text.slice(text.indexOf("async function shutdown()"));
    expect(shutdown).toContain("cancelBootSelfCheck();");
    // Awaited before the research server, which holds sessions of a check, stops.
    expect(shutdown).toMatch(/killLiveProcessGroups\(\);\n  const selfCheckStopped = stopSelfCheck\(\);[\s\S]*await selfCheckStopped;[\s\S]*researchMcpServer\.stop\(\)/);
  });
});
