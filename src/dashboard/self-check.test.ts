/**
 * The self-check through the real dashboard app and the real connectors, with
 * an in-process model service and MCP server behind them. The bots are folders
 * under `MUNINN_BOTS_DIR`; the helper model's Vertex host and the metadata
 * server's token are answered by a `fetch` stub.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { Hono } from "hono";
import { vertexTokens } from "../ai/vertex-access.ts";
import type { AuthRole } from "../auth/role.ts";
import { resolveAuthConfig } from "../auth/mode.ts";
import { createZoneMiddleware } from "../auth/zone-middleware.ts";
import type { Config, MuninnProfile } from "../config.ts";
import { setupTestDb } from "../test/setup-db.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { registerBucketMirrorStatus, type BucketMirrorStatus } from "../wiki/bucket-mirror-status.ts";
import { createDashboardRoutes } from "./index.ts";
import {
  __resetSelfCheckForTest, failureSentence, imageTag, migrationOutcome, mirrorOutcome, selfCheckAtBoot, startBootSelfCheck,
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

/** Answers by model id: `ok-*`, `missing-*` (404), `denied-*` (401), `hang-*`, `empty-*`. */
async function modelAnswer(req: Request, streaming: boolean): Promise<Response> {
  const { model } = (await req.json()) as { model: string };
  calls.push(model);
  const kind = model.split("/").at(-1)!.split("-")[0];
  if (kind === "missing") return Response.json({ error: { message: PROVIDER_TEXT } }, { status: 404 });
  if (kind === "denied") return Response.json({ error: { message: `bad key ${TOKEN}` } }, { status: 401 });
  if (kind === "hang") return hang();
  if (kind === "empty") return new Response("data: [DONE]\n\n");
  if (!streaming) return Response.json({ model, choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  return new Response(`data: ${JSON.stringify({ model, choices: [{ delta: { content: "OK" } }] })}\n\ndata: [DONE]\n\n`);
}

async function mcpAnswer(req: Request, tools: number): Promise<Response> {
  if (req.method !== "POST") return new Response(null, { status: 405 });
  const msg = (await req.json()) as { id?: number; method: string };
  calls.push(`mcp ${msg.method}`);
  if (msg.id === undefined) return new Response(null, { status: 202 });
  const result = msg.method === "initialize"
    ? { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "stub", version: "1" } }
    : { tools: Array.from({ length: tools }, (_, i) => ({ name: `t${i}`, inputSchema: { type: "object" } })) };
  return Response.json({ jsonrpc: "2.0", id: msg.id, result });
}

const server = Bun.serve({
  port: 0, hostname: "127.0.0.1", idleTimeout: 0,
  fetch(req) {
    const p = new URL(req.url).pathname;
    if (p === "/v1/chat/completions") return modelAnswer(req, true);
    if (p === "/helper") return modelAnswer(req, false);
    if (p === "/mcp") return mcpAnswer(req, 2);
    if (p === "/mcp-empty") return mcpAnswer(req, 0);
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

// ── The instance ─────────────────────────────────────────────────────────────

const ENV = ["MUNINN_BOTS_DIR", "MUNINN_PROFILE", "HAIKU_BACKEND", "HAIKU_VERTEX_MODEL", "VERTEX_PROJECT_ID", "VERTEX_REGION", "OPENAI_API_KEY", "NAIS_APP_IMAGE"] as const;
const savedEnv = ENV.map((name) => [name, process.env[name]] as const);

let logs: LogRecord[] = [];
/** The run's own lines; the connectors and the router log theirs too. */
const ownLogs = () => logs.filter((r) => r.category.at(-1) === "self-check");
const logText = (r: LogRecord) => r.message.map(String).join("");

type McpEntry = { type?: string; url?: string; command?: string; args?: string[] };

/** `bots`: name → chat model and MCP servers. One bot folder each. */
function instance(bots: Record<string, { model: string; mcp?: Record<string, McpEntry> }>, helper = "ok-helper") {
  const dir = testTempDirSync(path.join(tmpdir(), "muninn-self-check-"));
  for (const [name, { model, mcp }] of Object.entries(bots)) {
    mkdirSync(path.join(dir, name));
    writeFileSync(path.join(dir, name, "CLAUDE.md"), "# Bot\n");
    writeFileSync(path.join(dir, name, "config.json"), JSON.stringify({ connector: "openai-compat", model, baseUrl: `${base}/v1` }));
    if (mcp) writeFileSync(path.join(dir, name, ".mcp.json"), JSON.stringify({ mcpServers: mcp }));
  }
  process.env.MUNINN_BOTS_DIR = dir;
  process.env.HAIKU_VERTEX_MODEL = `google/${helper}`;
}

const CONFIG = { dashboardPort: 3010, claudeModel: "sonnet", claudeTimeoutMs: 60_000, profile: "nais" } as Config;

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
    if (url.includes("metadata.google.internal")) return Response.json({ access_token: TOKEN, expires_in: 3600 });
    if (url.includes("aiplatform.googleapis.com")) return realFetch(`${base}/helper`, init);
    return realFetch(input, init);
  }) as typeof fetch;
});
beforeEach(async () => {
  calls.length = 0;
  logs = [];
  process.env.MUNINN_PROFILE = "nais"; // the helper router then has no Claude CLI to fall back to
  process.env.HAIKU_BACKEND = "vertex";
  process.env.VERTEX_PROJECT_ID = PROJECT;
  process.env.VERTEX_REGION = "europe-north1";
  process.env.OPENAI_API_KEY = TOKEN;
  process.env.NAIS_APP_IMAGE = `registry.example/${PROJECT}/muninn:2026.12.19-abc1234`;
  __resetSelfCheckForTest({ modelMs: 600, mcpMs: 400 });
  await configure({
    reset: true,
    sinks: { memory: (r: LogRecord) => void logs.push(r) },
    loggers: [{ category: ["muninn"], sinks: ["memory"], lowestLevel: "info" }, { category: ["logtape"], sinks: [], lowestLevel: "fatal" }],
  });
});
afterEach(async () => {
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
    // The connector asks an empty answer again every 2 s: only the item's own deadline stops it.
    expect(item("chat-model", "taus")).toMatchObject({ status: "failed", detail: "No answer within 0.6 s." });
    expect(item("chat-model", "frisk").status).toBe("ok");
    expect(item("chat-model", "frisk").durationMs).toBeLessThan(400);
    expect(item("mcp-server", "borte/nede")).toMatchObject({ status: "failed", detail: "Could not connect to the service." });
    expect(item("mcp-server", "borte/stengt")).toMatchObject({ status: "failed", detail: expect.stringContaining("(HTTP 403)") });
    expect(item("mcp-server", "borte/henger")).toMatchObject({ status: "failed", detail: expect.stringMatching(/^No answer/) });
    expect(item("mcp-server", "borte/tom")).toMatchObject({ status: "failed", detail: "Connected, but the server lists no tools." });
    expect(item("mcp-server", "borte/feil").status).toBe("failed");
    expect(item("mcp-server", "borte/oppe").status).toBe("ok");
  });

  test("the answer holds no credential, project id, address or provider text; the log has the full error", async () => {
    instance({ borte: { model: "missing-chat", mcp: { stengt: { type: "http", url: `${base}/mcp-denied` }, nede: { type: "http", url: refusedUrl } } }, nektet: { model: "denied-chat" } }, "missing-helper");
    const { text, result } = await check();
    expect(result.ok).toBe(false);
    for (const secret of [PROJECT, TOKEN, "leverandøren", "127.0.0.1", "Reply with", "bad key", tmpdir()]) expect(text, secret).not.toContain(secret);
    const own = ownLogs();
    expect(own.map((r) => r.level)).toEqual(["error"]);
    expect(logText(own[0]!)).toContain("chat-model borte (missing-chat):");
    const errors = own[0]!.properties.errors as Record<string, string>;
    expect(errors["chat-model borte"]).toContain(PROVIDER_TEXT);
    expect(errors["helper-model vertex"]).toContain(PROVIDER_TEXT);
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

  test("an error of no known shape gives the fixed sentence", () => {
    expect(failureSentence("chat-model", new Error(`exploded at ${PROJECT}`), 1)).toBe("The check failed; the log has the error.");
    expect(failureSentence("mcp-server", Object.assign(new Error("x"), { code: 404 }), 1)).toBe("The service answered HTTP 404.");
  });
});

describe("src/index.ts wiring", () => {
  test("the nais profile logs JSON; the boot check starts at top level once the server listens, and shutdown cancels it", () => {
    const text = readFileSync(path.join(import.meta.dir, "../index.ts"), "utf8");
    expect(text).toMatch(/^await setupLogging\(config\.logDir, \{ jsonConsole: config\.profile === "nais" \}\);$/m);
    const start = text.search(/^const cancelBootSelfCheck = startBootSelfCheck\(config\);$/m);
    expect(start).toBeGreaterThan(text.indexOf("= Bun.serve<"));
    expect(text.indexOf("cancelBootSelfCheck();", text.indexOf("async function shutdown()"))).toBeGreaterThan(-1);
  });
});
