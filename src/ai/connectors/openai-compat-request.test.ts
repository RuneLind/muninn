import { afterAll, beforeAll, afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executePrompt, toolLimitNotice } from "./openai-compat.ts";
import { retryClock } from "./openai-compat-retry.ts";
import { answerStep, finishChunk, startFakeUpstream, type UpstreamStep } from "../../test/fake-openai-upstream.ts";
import { disconnectAll, disconnectServer } from "../mcp-tool-caller.ts";
import type { Config } from "../../config.ts";
import type { BotConfig } from "../../bots/config.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { loggedOn } from "../../test/logged.ts";

/**
 * The WIRING, driven end to end: a real `executePrompt` against a real HTTP
 * server, over a real socket.
 *
 * `openai-compat-auth.test.ts` proves the authorizer in isolation, and that is
 * not the same claim. A review measured the gap: mutating the connector so it
 * never retries a 401 — the exact regression this feature exists to prevent —
 * left every other test in the repo green. Nothing called `executePrompt` on an
 * endpoint that answers 401, so the retry could have been deleted outright.
 *
 * The server binds port 0 and the URL is read back off it, so this file can
 * never collide with a parallel spec or the developer's own dev server.
 */

/** Everything `executePrompt` reads off `Config`; it takes no DB. */
const config = { claudeModel: "fallback-model", claudeTimeoutMs: 30_000 } as Config;

/** A directory with no `.mcp.json`, so the bot loads zero tools and the model
 *  cannot ask for any — this file is about the request path, not the tool loop. */
let botDir: string;
let server: ReturnType<typeof Bun.serve>;
let base: string;

/** Per-request script the current case wants the fake endpoint to follow. */
type Mode = "ok" | "unauthorized-once" | "unauthorized-always" | "forbidden" | "empty-then-ok" | "call-ping" | "always-ping";
let mode: Mode = "ok";
/** In "always-ping": what the server does with a request that says `tool_choice: "none"`. */
let onToolChoiceNone: "answer" | "text-and-call" | "reasoning-and-call" | "call" | "empty" = "answer";
/** Each request's `tool_choice` (`null` when absent) and last message, in order. */
let sentEnd: { toolChoice: unknown; role: string; content: string }[] = [];
/** Every request the server saw, in order. */
let seen: { authorization: string | null; contentType: string | null }[] = [];
/** Whether each request body carried a `tools` key, in order. */
let sentTools: boolean[] = [];
/** The system message of each request body, in order (`null` when there is none). */
let sentSystem: (string | null)[] = [];
/** The content of each request's last `tool` message, in order (`null` when there is none). */
let sentToolResult: (string | null)[] = [];
/** The `function` of the `ping` call the "call-ping" mode streams. */
let pingFunction: { name: string; arguments?: string } = { name: "ping", arguments: "{}" };
/** Runs when the model has the tools, before the "call-ping" mode streams its call. */
let beforeCall: (() => Promise<void>) | undefined;
/** The arguments of each request's last assistant tool call, in order (`null` when there is none). */
let sentCallArgs: (string | null)[] = [];
/** The `extra_content` the "call-ping" mode puts on its tool call; none when undefined. */
let pingExtra: unknown = undefined;
/** Whether each request's last assistant tool call has an `extra_content` key, and its value (`null` when there is no call). */
let sentCallExtra: ({ has: boolean; value: unknown } | null)[] = [];

function sse(...chunks: unknown[]): Response {
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
}

const answer = (text: string) => sse({
  model: "served-model",
  choices: [{ delta: { content: text }, finish_reason: "stop" }],
  usage: { prompt_tokens: 7, completion_tokens: 3 },
});

beforeAll(() => {
  botDir = testTempDirSync(join(tmpdir(), "muninn-oc-test-"));
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as { messages?: { role: string; content: string }[]; tool_choice?: unknown };
      const last = body.messages!.at(-1)!;
      sentEnd.push({ toolChoice: body.tool_choice ?? null, role: last.role, content: last.content });
      sentTools.push("tools" in body);
      sentSystem.push(body.messages?.find((m) => m.role === "system")?.content ?? null);
      sentToolResult.push(body.messages?.findLast((m) => m.role === "tool")?.content ?? null);
      const call = (body.messages as { tool_calls?: { function: { arguments: string }; extra_content?: unknown }[] }[] | undefined)
        ?.findLast((m) => m.tool_calls)?.tool_calls?.[0];
      sentCallArgs.push(call?.function.arguments ?? null);
      sentCallExtra.push(call ? { has: "extra_content" in call, value: call.extra_content } : null);
      seen.push({
        authorization: req.headers.get("authorization"),
        contentType: req.headers.get("content-type"),
      });
      const n = seen.length;
      switch (mode) {
        case "unauthorized-once":
          return n === 1 ? new Response("UNAUTHENTICATED", { status: 401 }) : answer("after refresh");
        case "unauthorized-always":
          return new Response("UNAUTHENTICATED", { status: 401 });
        case "forbidden":
          return new Response("PERMISSION_DENIED", { status: 403 });
        case "call-ping":
          await beforeCall?.();
          // Ask for `ping` on the user's message, answer once the result is back.
          return body.messages?.at(-1)?.role === "user"
            ? sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: pingFunction, ...(pingExtra === undefined ? {} : { extra_content: pingExtra }) }] }, finish_reason: "tool_calls" }] })
            : answer("done");
        case "always-ping": {
          const calls = { tool_calls: [{ index: 0, id: `c${n}`, type: "function", function: pingFunction }] };
          const none = body.tool_choice === "none";
          if (none && onToolChoiceNone === "answer") return answer("svar");
          if (none && onToolChoiceNone === "empty") return sse({ choices: [{ delta: {}, finish_reason: "stop" }] });
          const text = none && onToolChoiceNone === "text-and-call" ? { content: "Jeg slår opp mer." }
            : none && onToolChoiceNone === "reasoning-and-call" ? { reasoning_content: "I should ping once more" } : {};
          return sse({ choices: [{ delta: { ...text, ...calls }, finish_reason: "tool_calls" }] });
        }
        case "empty-then-ok":
          return n === 1 ? sse({ model: "served-model", choices: [{ delta: {} }] }) : answer("second try");
        default:
          return answer("hello world");
      }
    },
  });
  base = `http://127.0.0.1:${server.port}/v1`;
});

afterAll(async () => {
  server.stop(true);
  await disconnectAll(); // the MCP children the tool cases spawned
});
afterEach(() => {
  onToolChoiceNone = "answer";
  sentEnd = []; seen = []; sentTools = []; sentSystem = []; sentToolResult = []; sentCallArgs = []; sentCallExtra = [];
  pingFunction = { name: "ping", arguments: "{}" };
  pingExtra = undefined;
  beforeCall = undefined;
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A distinct bot NAME per case: `loadToolsForBot` caches on it. */
let botCounter = 0;

/** Run `body` without the pauses between the connector's requests; they go into `waits`. */
let waits: number[] = [];
async function withoutRetryPause<T>(body: () => Promise<T>): Promise<T> {
  const real = { ...retryClock };
  waits = [];
  Object.assign(retryClock, { random: () => 1, sleep: async (ms: number) => void waits.push(ms) });
  try {
    return await body();
  } finally {
    Object.assign(retryClock, real);
  }
}
function bot(overrides: Partial<BotConfig> = {}): BotConfig {
  return {
    name: `oc-test-${++botCounter}`,
    dir: botDir,
    persona: "",
    telegramAllowedUserIds: [],
    slackAllowedUserIds: [],
    connector: "openai-compat",
    model: "requested-model",
    baseUrl: base,
    timeoutMs: 30_000,
    ...overrides,
  };
}

async function run(b: BotConfig) {
  const deltas: string[] = [];
  const result = await executePrompt("hei", config, b, "du er en assistent", (e) => {
    if (e.type === "text_delta") deltas.push(e.text);
  });
  return { result, deltas };
}

describe("executePrompt over a real socket — static key path", () => {
  const previousKey = process.env.OPENAI_API_KEY;
  afterEach(() => {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  });

  test("sends the key, answers, and makes exactly one request", async () => {
    mode = "ok";
    process.env.OPENAI_API_KEY = "sk-local";
    const { result, deltas } = await run(bot());
    expect(result.result).toBe("hello world");
    expect(deltas).toEqual(["hello world"]);
    expect(seen).toEqual([{ authorization: "Bearer sk-local", contentType: "application/json" }]);
  });

  test("with no key set, sends no Authorization at all — and still answers", async () => {
    mode = "ok";
    delete process.env.OPENAI_API_KEY;
    const { result } = await run(bot());
    expect(result.result).toBe("hello world");
    expect(seen).toEqual([{ authorization: null, contentType: "application/json" }]);
  });

  test("a 401 on the static path is NOT retried — a wrong key is a wrong key", async () => {
    mode = "unauthorized-once";
    process.env.OPENAI_API_KEY = "sk-wrong";
    await expect(run(bot())).rejects.toThrow(/401/);
    expect(seen).toHaveLength(1);
  });

  test("the empty-response retry loop still works (the LM Studio path)", async () => {
    mode = "empty-then-ok";
    delete process.env.OPENAI_API_KEY;
    const { result } = await withoutRetryPause(() => run(bot()));
    expect(result.result).toBe("second try");
    expect(seen).toHaveLength(2);
  });
});

describe("executePrompt over a real socket — Vertex credential path", () => {
  /**
   * The connector picks its credential from the baseUrl HOST, so the test server
   * has to be addressed as a Vertex one. `Bun.serve` cannot own that hostname,
   * so two addresses are redirected at the last moment and everything else — the
   * connector, the authorizer, the token provider, `fetchFromMetadataServer` —
   * is the real code.
   *
   * The METADATA server is answered rather than refused, deliberately: left to
   * fall through, the provider shells out to `gcloud`, which passed on the
   * developer's laptop and would have failed on a CI runner that has neither
   * gcloud nor a metadata server. Each answer carries a new token, which is also
   * what makes "the retry used a fresh credential" checkable.
   */
  function withVertexHost<T>(body: () => Promise<T>, to: () => string = () => base): Promise<T> {
    const realFetch = globalThis.fetch;
    const vertexBase =
      "https://europe-north1-aiplatform.googleapis.com/v1/projects/p/locations/europe-north1/endpoints/openapi";
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("metadata.google.internal")) {
        return Promise.resolve(Response.json({ access_token: `metadata-token-${++minted}`, expires_in: 3600 }));
      }
      if (url.startsWith("https://europe-north1-aiplatform.googleapis.com")) {
        return realFetch(url.replace(vertexBase, to()), init);
      }
      return realFetch(input as RequestInfo, init);
    }) as typeof fetch;
    return body().finally(() => { globalThis.fetch = realFetch; });
  }
  let minted = 0;

  const vertexBot = () => bot({
    baseUrl: "https://europe-north1-aiplatform.googleapis.com/v1/projects/p/locations/europe-north1/endpoints/openapi",
    model: "google/gemini-2.5-flash",
  });

  test("a 401 is retried once with a FRESH token, and the answer streams exactly once", async () => {
    mode = "unauthorized-once";
    const { result, deltas } = await withVertexHost(() => run(vertexBot()));
    expect(result.result).toBe("after refresh");
    // The refused request emitted nothing — no replay of the first attempt.
    expect(deltas).toEqual(["after refresh"]);
    expect(seen).toHaveLength(2);
    // The retry must carry a DIFFERENT credential, or the retry is pointless —
    // and both must be the ones the credential source actually minted.
    expect(seen[0]!.authorization).toMatch(/^Bearer metadata-token-\d+$/);
    expect(seen[1]!.authorization).toMatch(/^Bearer metadata-token-\d+$/);
    expect(seen[1]!.authorization).not.toBe(seen[0]!.authorization);
  });

  test("a persistent 401 stops at two requests — it does not loop", async () => {
    mode = "unauthorized-always";
    await expect(withVertexHost(() => run(vertexBot()))).rejects.toThrow(/401/);
    expect(seen).toHaveLength(2);
  });

  const expired: UpstreamStep = { status: 401 };
  const down: UpstreamStep = { status: 503 };
  const empty: UpstreamStep = { chunks: [finishChunk("stop")] };
  test.each<[string, UpstreamStep[], string, number, number[]]>([
    ["401, 503, 401: refreshed once", [expired, down, expired], "401", 3, [2_000]],
    ["401, then 503 for ever", [expired, down], "503", 4, [2_000, 4_000]],
    ["401, then empty answers", [expired, empty], "", 4, [2_000, 4_000]],
    ["401 and 503 in turn", [expired, down, expired, down, expired, down], "401", 3, [2_000]],
    ["empty, 401, empty, an answer", [empty, expired, empty, answerStep("Oslo")], "Oslo", 4, [1_000, 4_000]],
    ["503 three times, then 401: the limit is reached", [down, down, down, expired], "401", 4, [1_000, 2_000, 4_000]],
  ])("in one round, %s", async (_, steps, end, requests, waited) => {
    const upstream = startFakeUpstream();
    try {
      upstream.script(...steps);
      const outcome = await withoutRetryPause(() => withVertexHost(() => run(vertexBot()), () => upstream.baseUrl))
        .then((r) => r.result.result, (e: Error) => e.message);
      expect([end ? outcome.includes(end) : outcome === "", upstream.requests.length, waits]).toEqual([true, requests, waited]);
    } finally {
      upstream.stop();
    }
  });

  test("a 403 is not retried", async () => {
    mode = "forbidden";
    await expect(withVertexHost(() => run(vertexBot()))).rejects.toThrow(/403/);
    expect(seen).toHaveLength(1);
  });

  test("a `global` Vertex baseUrl fails the turn before a single request is made", async () => {
    mode = "ok";
    await expect(withVertexHost(() => run(bot({
      baseUrl: "https://europe-north1-aiplatform.googleapis.com/v1/projects/p/locations/global/endpoints/openapi",
    })))).rejects.toThrow(/global/);
    expect(seen).toHaveLength(0);
  });
});

describe("executePrompt — toolsDisabled", () => {
  test("sends no tools even when the bot's .mcp.json serves some", async () => {
    // A real stdio MCP server with one tool, so the control arm has something to lose.
    const dir = testTempDirSync(join(tmpdir(), "muninn-oc-mcp-"));
    const mcp = (sub: string) => JSON.stringify(Bun.resolveSync(`@modelcontextprotocol/sdk/${sub}`, import.meta.dir));
    writeFileSync(join(dir, "server.ts"), [
      `import { McpServer } from ${mcp("server/mcp.js")};`,
      `import { StdioServerTransport } from ${mcp("server/stdio.js")};`,
      `const s = new McpServer({ name: "t", version: "1" });`,
      `s.tool("ping", async () => ({ content: [{ type: "text", text: "pong" }] }));`,
      `await s.connect(new StdioServerTransport());`,
    ].join("\n"));
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify({
      mcpServers: { t: { command: process.execPath, args: [join(dir, "server.ts")] } },
    }));
    mode = "ok";

    await run(bot({ dir }));
    await run(bot({ dir, toolsDisabled: true }));
    expect(sentTools).toEqual([true, false]);
  }, 20_000);
});

describe("the declared tool surface, driven from runCaptureOneShot", () => {
  test('"bot" sends the bot\'s tools, "none" sends none, and the fenced shapes send no request', async () => {
    const { driveCapture } = await import("../../test/one-shot-drive.ts");
    const dir = testTempDirSync(join(tmpdir(), "muninn-oc-surface-"));
    const mcp = (sub: string) => JSON.stringify(Bun.resolveSync(`@modelcontextprotocol/sdk/${sub}`, import.meta.dir));
    writeFileSync(join(dir, "server.ts"), [
      `import { McpServer } from ${mcp("server/mcp.js")};`,
      `import { StdioServerTransport } from ${mcp("server/stdio.js")};`,
      `const s = new McpServer({ name: "t", version: "1" });`,
      `s.tool("ping", async () => ({ content: [{ type: "text", text: "pong" }] }));`,
      `await s.connect(new StdioServerTransport());`,
    ].join("\n"));
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify({
      mcpServers: { t: { command: process.execPath, args: [join(dir, "server.ts")] } },
    }));
    mode = "ok";

    await driveCapture(bot({ dir }), "bot");
    await driveCapture(bot({ dir }), "none");
    expect(sentTools).toEqual([true, false]);

    await expect(driveCapture(bot({ dir }), { read: [dir] })).rejects.toThrow(/cannot run a \{ read \}/);
    await expect(driveCapture(bot({ dir }), { web: true })).rejects.toThrow(/cannot run a \{ web \}/);
    await expect(executePrompt("p", config, { ...bot({ dir }), toolSurface: { web: true } }))
      .rejects.toThrow(/openai-compat: the \{ web \} tool surface is not supported/);
    expect(seen).toHaveLength(2);
  }, 20_000);
});

describe("executePrompt — a loaded MCP server whose child dies between turns", () => {
  test("inside the retry interval of its load it is failed with the notice; after it, the next turn reconnects; a failed reconnect keeps the notice", async () => {
    const dir = testTempDirSync(join(tmpdir(), "muninn-oc-killed-"));
    const pidFile = join(dir, "pids");
    const mcp = (sub: string) => JSON.stringify(Bun.resolveSync(`@modelcontextprotocol/sdk/${sub}`, import.meta.dir));
    writeFileSync(join(dir, "server.ts"), [
      `import { appendFileSync } from "node:fs";`,
      `import { McpServer } from ${mcp("server/mcp.js")};`,
      `import { StdioServerTransport } from ${mcp("server/stdio.js")};`,
      `appendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");`,
      `const s = new McpServer({ name: "t", version: "1" });`,
      `s.tool("ping", async () => ({ content: [{ type: "text", text: "pong" }] }));`,
      `await s.connect(new StdioServerTransport());`,
    ].join("\n"));
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify({
      mcpServers: { t: { command: process.execPath, args: [join(dir, "server.ts")] } },
    }));
    const pids = () => readFileSync(pidFile, "utf8").trim().split("\n").map(Number);
    const killLast = async () => {
      const pid = pids().at(-1)!;
      process.kill(pid, "SIGKILL");
      while (alive(pid)) await Bun.sleep(10);
      await Bun.sleep(200); // let the client see its stdio close
    };
    mode = "call-ping";
    const b = bot({ dir });
    // A tool result goes through the Huginn trace parser, which calls loadConfig.
    const prevDb = process.env.DATABASE_URL;
    process.env.DATABASE_URL ??= "postgresql://x@127.0.0.1:5432/x";
    process.env.MCP_FAILED_SERVER_RETRY_MS = "2000";
    try {
      await run(b);
      expect(sentToolResult).toEqual([null, expect.stringContaining("pong")]);

      // Died well inside 2 s of its load: no respawn, no tools, the notice.
      await killLast();
      let n = sentSystem.length;
      await run(b);
      expect(pids()).toHaveLength(1);
      expect(sentTools[n]).toBe(false);
      expect(sentSystem[n]).toContain('"t" failed to load');

      await Bun.sleep(2000);
      n = sentSystem.length;
      await run(b);
      expect(pids()).toHaveLength(2);
      expect(sentToolResult.slice(n)).toEqual([null, expect.stringContaining("pong")]);
      expect(sentSystem[n]).toBe("du er en assistent");

      await killLast();
      writeFileSync(join(dir, "server.ts"), "process.exit(1);\n");
      await Bun.sleep(2000);
      n = sentSystem.length;
      await run(b);
      expect(sentTools[n]).toBe(false);
      expect(sentSystem[n]).toContain('"t" failed to load');
    } finally {
      if (prevDb === undefined) delete process.env.DATABASE_URL;
      delete process.env.MCP_FAILED_SERVER_RETRY_MS;
    }
  }, 30_000);
});

describe("executePrompt — a tool call that streams no arguments", () => {
  test("an empty, blank or missing arguments string runs the tool with {} and is echoed back as {}", async () => {
    const dir = testTempDirSync(join(tmpdir(), "muninn-oc-noargs-"));
    const mcp = (sub: string) => JSON.stringify(Bun.resolveSync(`@modelcontextprotocol/sdk/${sub}`, import.meta.dir));
    writeFileSync(join(dir, "server.ts"), [
      `import { McpServer } from ${mcp("server/mcp.js")};`,
      `import { StdioServerTransport } from ${mcp("server/stdio.js")};`,
      `const s = new McpServer({ name: "t", version: "1" });`,
      `s.tool("ping", async () => ({ content: [{ type: "text", text: "pong" }] }));`,
      `await s.connect(new StdioServerTransport());`,
    ].join("\n"));
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify({
      mcpServers: { t: { command: process.execPath, args: [join(dir, "server.ts")] } },
    }));
    mode = "call-ping";
    const b = bot({ dir });
    const prevDb = process.env.DATABASE_URL;
    process.env.DATABASE_URL ??= "postgresql://x@127.0.0.1:5432/x";
    try {
      for (const fn of [{ name: "ping", arguments: "" }, { name: "ping", arguments: "  " }, { name: "ping" }]) {
        pingFunction = fn;
        const n = sentToolResult.length;
        await run(b);
        expect(sentToolResult.slice(n)).toEqual([null, expect.stringContaining("pong")]);
        expect(sentCallArgs.slice(n)).toEqual([null, "{}"]);
      }
      // Arguments that are not JSON: the parser's error quotes them.
      pingFunction = { name: "ping", arguments: '{"sak": Nordmann}' };
      expect(await loggedOn("default", () => run(b))).toContain("Nordmann");
      const log = await loggedOn("nais", () => run(b));
      expect(log).toContain("Tool call ping failed: SyntaxError src/ai/connectors/openai-compat.ts:");
      expect(log).not.toContain("Nordmann");
      // A name no tool has: the model wrote it, as it did the arguments.
      pingFunction = { name: "Kari_Nordmann", arguments: "{}" };
      const there = await loggedOn("default", () => run(b));
      expect(there).toContain("Model called unknown tool Kari_Nordmann ");
      expect(there).toContain("Tool Kari_Nordmann completed in ");
      let calls: unknown;
      const shared = await loggedOn("nais", async () => void (calls = (await run(b)).result.toolCalls));
      expect(shared).toContain("Model called unknown tool (13 characters) ");
      expect(shared).toContain("Tool (13 characters) completed in ");
      expect(shared).not.toContain("Nordmann");
      expect(calls).toEqual([expect.objectContaining({ name: "Kari_Nordmann", unknown: true })]);
      pingFunction = { name: "ping", arguments: "{}" };
      expect(await loggedOn("nais", async () => void (calls = (await run(b)).result.toolCalls))).toContain("Tool ping completed in ");
      expect(calls).toEqual([expect.not.objectContaining({ unknown: true })]);
    } finally {
      if (prevDb === undefined) delete process.env.DATABASE_URL;
    }
  }, 20_000);
});

describe("executePrompt — on nais, a tool call that fails because of its server", () => {
  /** A bot with a server whose `ping` runs `then`. */
  const setup = (then: string) => {
    const dir = testTempDirSync(join(tmpdir(), "muninn-oc-lost-"));
    const mcp = (sub: string) => JSON.stringify(Bun.resolveSync(`@modelcontextprotocol/sdk/${sub}`, import.meta.dir));
    writeFileSync(join(dir, "server.ts"), [
      `import { McpServer } from ${mcp("server/mcp.js")};`,
      `import { StdioServerTransport } from ${mcp("server/stdio.js")};`,
      `const s = new McpServer({ name: "t", version: "1" });`,
      `s.tool("ping", async () => { ${then} });`,
      `await s.connect(new StdioServerTransport());`,
    ].join("\n"));
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { t: { command: process.execPath, args: [join(dir, "server.ts")] } } }));
    mode = "call-ping";
    pingFunction = { name: "ping", arguments: '{"sak":"Nordmann"}' };
    return bot({ dir });
  };
  const line = async (b: BotConfig) => {
    const prevDb = process.env.DATABASE_URL;
    process.env.DATABASE_URL ??= "postgresql://x@127.0.0.1:5432/x";
    try {
      const log = await loggedOn("nais", () => executePrompt("Hva med Nordmann?", config, b, "du er en assistent"));
      expect(log).not.toContain("Nordmann");
      return log.match(/Tool call ping failed: (.*?) \{/)?.[1];
    } finally {
      if (prevDb === undefined) delete process.env.DATABASE_URL;
    }
  };

  test("one that gives no answer in time", async () => {
    const real = globalThis.setTimeout;
    // The MCP SDK gives a call 60 s; from the model's call on, that is no time.
    beforeCall = async () => void (globalThis.setTimeout = ((fn: () => void, ms?: number) => real(fn, ms === 60_000 ? 50 : ms)) as never);
    try {
      expect(await line(setup("await new Promise(() => {});"))).toBe("McpError -32001 timed_out");
    } finally {
      globalThis.setTimeout = real;
    }
  }, 15_000);

  test("one whose server dies during the call", async () => {
    expect(await line(setup("process.exit(1);"))).toBe("McpError -32000");
  }, 15_000);

  test("one whose server is no longer connected", async () => {
    const b = setup("return { content: [] };");
    beforeCall = () => disconnectServer(b.name, "t");
    expect(await line(b)).toMatch(/^Error not_connected src\/ai\/mcp-tool-caller\.ts:\d+$/);
  }, 15_000);
});

describe("executePrompt — Gemini's thought signature on a tool call", () => {
  // Gemini 3 and later on Vertex's OpenAI-compatible endpoint answer 400
  // "Function call is missing a thought_signature" when the assistant tool call
  // sent back lacks the `extra_content` the model streamed with it.
  test("the tool call's extra_content is sent back unchanged, and none is added when the model sent none", async () => {
    const dir = testTempDirSync(join(tmpdir(), "muninn-oc-signature-"));
    const mcp = (sub: string) => JSON.stringify(Bun.resolveSync(`@modelcontextprotocol/sdk/${sub}`, import.meta.dir));
    writeFileSync(join(dir, "server.ts"), [
      `import { McpServer } from ${mcp("server/mcp.js")};`,
      `import { StdioServerTransport } from ${mcp("server/stdio.js")};`,
      `const s = new McpServer({ name: "t", version: "1" });`,
      `s.tool("ping", async () => ({ content: [{ type: "text", text: "pong" }] }));`,
      `await s.connect(new StdioServerTransport());`,
    ].join("\n"));
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify({
      mcpServers: { t: { command: process.execPath, args: [join(dir, "server.ts")] } },
    }));
    mode = "call-ping";
    const b = bot({ dir });
    const prevDb = process.env.DATABASE_URL;
    process.env.DATABASE_URL ??= "postgresql://x@127.0.0.1:5432/x";
    try {
      pingExtra = { google: { thought_signature: "c2lnbmF0dXJl" } };
      await run(b);
      expect(sentCallExtra).toEqual([null, { has: true, value: { google: { thought_signature: "c2lnbmF0dXJl" } } }]);

      pingExtra = undefined;
      const n = sentCallExtra.length;
      await run(b);
      expect(sentCallExtra.slice(n)).toEqual([null, { has: false, value: undefined }]);
    } finally {
      if (prevDb === undefined) delete process.env.DATABASE_URL;
    }
  }, 20_000);
});

describe("executePrompt — a model that never stops calling tools", () => {
  const saved = { limit: process.env.OPENAI_COMPAT_MAX_TOOL_TURNS, db: process.env.DATABASE_URL };
  let dir: string;
  beforeAll(() => {
    process.env.DATABASE_URL ??= "postgresql://x@127.0.0.1:5432/x";
    dir = testTempDirSync(join(tmpdir(), "muninn-oc-limit-"));
    const mcp = (sub: string) => JSON.stringify(Bun.resolveSync(`@modelcontextprotocol/sdk/${sub}`, import.meta.dir));
    writeFileSync(join(dir, "server.ts"), [
      `import { McpServer } from ${mcp("server/mcp.js")};`,
      `import { StdioServerTransport } from ${mcp("server/stdio.js")};`,
      `const s = new McpServer({ name: "t", version: "1" });`,
      `s.tool("ping", async () => ({ content: [{ type: "text", text: "pong" }] }));`,
      `await s.connect(new StdioServerTransport());`,
    ].join("\n"));
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify({
      mcpServers: { t: { command: process.execPath, args: [join(dir, "server.ts")] } },
    }));
  });
  afterAll(() => {
    if (saved.limit === undefined) delete process.env.OPENAI_COMPAT_MAX_TOOL_TURNS;
    else process.env.OPENAI_COMPAT_MAX_TOOL_TURNS = saved.limit;
    if (saved.db === undefined) delete process.env.DATABASE_URL;
  });
  const runWithLimit = (limit: number, b = bot({ dir })) => {
    mode = "always-ping";
    process.env.OPENAI_COMPAT_MAX_TOOL_TURNS = String(limit);
    return run(b);
  };

  test("is told with 5 requests left, and its last request may not call tools, so the turn ends in an answer", async () => {
    const { result } = await runWithLimit(7);
    expect(result.result).toBe("svar");
    expect(result.numTurns).toBe(7);
    expect(result.toolCalls).toHaveLength(6);
    expect(sentEnd.map((e) => e.toolChoice)).toEqual([null, null, null, null, null, null, "none"]);
    // Its own `user` message: at the end of a tool result, gemini-4-neon still called a tool.
    expect(sentEnd.map((e) => e.role)).toEqual(["user", "tool", "user", "tool", "tool", "tool", "user"]);
    expect(sentEnd.map((e) => e.content.includes("[Tool status]"))).toEqual([false, false, true, false, false, false, true]);
    expect(sentEnd[2]!.content).toBe(toolLimitNotice(5));
    expect(sentEnd[2]!.content).toContain("You have 4 rounds of tool calls left");
    expect(sentEnd[6]!.content).toBe(toolLimitNotice(1));
    expect(sentEnd[6]!.content).toContain("you cannot call more tools");
    // The tools stay declared: the history holds calls to them.
    expect(sentTools.every(Boolean)).toBe(true);
  }, 20_000);

  test("a server that sends calls on the last request anyway: no call runs, and the text beside them is no answer", async () => {
    for (const shape of ["text-and-call", "reasoning-and-call", "call"] as const) {
      onToolChoiceNone = shape;
      const { result } = await runWithLimit(3);
      expect([shape, result.result]).toEqual([shape, "(Exceeded maximum tool call turns)"]);
      expect(result.toolCalls).toHaveLength(2);
      expect(result.numTurns).toBe(3);
    }
  }, 20_000);

  test("a run without tools has one round, whatever the limit of tool rounds is, and runs no call", async () => {
    const { result } = await withoutRetryPause(() => runWithLimit(7, bot({ dir, toolsDisabled: true })));
    expect(result).toMatchObject({ result: "", numTurns: 1 });
    expect(result.toolCalls).toBeUndefined();
    expect(sentTools).toEqual([false, false, false, false]);
    expect(new Set(sentEnd.map((e) => e.content))).toEqual(new Set(["hei"]));
  }, 20_000);

  test("a chat turn whose tools did not load still gets its answer after a call", async () => {
    mode = "call-ping";
    const { result } = await run(bot());
    expect(result.result).toBe("done");
    expect(sentTools).toEqual([false, false]);
  }, 20_000);

  test("an empty last response is reported as the limit, not as an empty answer", async () => {
    onToolChoiceNone = "empty";
    const { result } = await withoutRetryPause(() => runWithLimit(2));
    expect(result.result).toBe("(Exceeded maximum tool call turns)");
  }, 20_000);

  test("a limit of 1 sends the prompt unchanged and no tools may be called", async () => {
    const { result } = await runWithLimit(1);
    expect(result.result).toBe("svar");
    expect(sentEnd).toEqual([{ toolChoice: "none", role: "user", content: "hei" }]);
  }, 20_000);

  test("a bot without tools sends no tool_choice", async () => {
    process.env.OPENAI_COMPAT_MAX_TOOL_TURNS = "1";
    mode = "ok";
    const { result } = await run(bot());
    expect(result.result).toBe("hello world");
    expect(sentEnd[0]!.toolChoice).toBeNull();
  });
});
