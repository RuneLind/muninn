import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callTool, connectToServer, disconnectAll, disconnectServer, isConnected } from "./mcp-tool-caller.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { loggedOn } from "../test/logged.ts";
import { loggedError } from "../observability/logged-error.ts";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("a timed-out connect closes the child it spawned", async () => {
  // A child that never answers `initialize`, ends with its stdin, and records its pid.
  const dir = testTempDirSync(join(tmpdir(), "muninn-mcp-caller-"));
  const pidFile = join(dir, "pid");
  const config = { command: "/bin/sh", args: ["-c", `echo $$ > ${pidFile}; exec cat >/dev/null`] };

  await expect(
    connectToServer(`caller-test-${crypto.randomUUID()}`, "mute", config, dir, { connectTimeoutMs: 300 }),
  ).rejects.toMatchObject({ message: "MCP connect timed out after 300ms", code: "timed_out" });

  const pid = Number(readFileSync(pidFile, "utf8").trim());
  expect(pid).toBeGreaterThan(0);
  expect(alive(pid)).toBe(false);
}, 10_000);

test.each(["http", "sse"])("an %s address that is not valid is refused without the address", async (type) => {
  for (const url of ["http://mcp.test:nokkelen/a", "mcp.test/a?key=nokkelen"]) {
    const err = await connectToServer(`caller-test-${crypto.randomUUID()}`, "t", { type, url }).catch((e) => e);
    expect(err.message).toBe(`invalid url for ${type}`);
    expect(err.cause).toBeUndefined();
    expect(Bun.inspect(err) + err.stack).not.toMatch(/nokkelen|mcp\.test/);
  }
});

test("a connection whose child dies, or that is disconnected, is no longer reported connected", async () => {
  const dir = testTempDirSync(join(tmpdir(), "muninn-mcp-caller-"));
  const pidFile = join(dir, "pid");
  const mcp = (sub: string) => JSON.stringify(Bun.resolveSync(`@modelcontextprotocol/sdk/${sub}`, import.meta.dir));
  writeFileSync(join(dir, "server.ts"), [
    `import { writeFileSync } from "node:fs";`,
    `import { McpServer } from ${mcp("server/mcp.js")};`,
    `import { StdioServerTransport } from ${mcp("server/stdio.js")};`,
    `writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
    `const s = new McpServer({ name: "t", version: "1" });`,
    `s.tool("ping", async () => ({ content: [{ type: "text", text: "pong" }] }));`,
    `await s.connect(new StdioServerTransport());`,
  ].join("\n"));
  const config = { command: process.execPath, args: [join(dir, "server.ts")] };
  const bot = `caller-test-${crypto.randomUUID()}`;

  await connectToServer(bot, "t", config, dir);
  expect(isConnected(bot, "t")).toBe(true);
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  process.kill(pid, "SIGKILL");
  for (let i = 0; i < 200 && isConnected(bot, "t"); i++) await Bun.sleep(10);
  expect(isConnected(bot, "t")).toBe(false);

  await connectToServer(bot, "t", config, dir);
  expect(isConnected(bot, "t")).toBe(true);
  await disconnectServer(bot, "t");
  expect(isConnected(bot, "t")).toBe(false);
}, 15_000);

test("an older connection closing does not remove a newer one under the same key", async () => {
  // Two concurrent connects both spawn; the later one holds the key, the other is orphaned.
  const dir = testTempDirSync(join(tmpdir(), "muninn-mcp-caller-"));
  const pidFile = join(dir, "pids");
  const mcp = (sub: string) => JSON.stringify(Bun.resolveSync(`@modelcontextprotocol/sdk/${sub}`, import.meta.dir));
  writeFileSync(join(dir, "server.ts"), [
    `import { appendFileSync } from "node:fs";`,
    `import { McpServer } from ${mcp("server/mcp.js")};`,
    `import { StdioServerTransport } from ${mcp("server/stdio.js")};`,
    `appendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");`,
    `const s = new McpServer({ name: "t", version: "1" });`,
    `s.tool("pid", async () => ({ content: [{ type: "text", text: String(process.pid) }] }));`,
    `await s.connect(new StdioServerTransport());`,
  ].join("\n"));
  const config = { command: process.execPath, args: [join(dir, "server.ts")] };
  const bot = `caller-test-${crypto.randomUUID()}`;

  await Promise.all([connectToServer(bot, "t", config, dir), connectToServer(bot, "t", config, dir)]);
  const pids = readFileSync(pidFile, "utf8").trim().split("\n").map(Number);
  expect(pids).toHaveLength(2);
  const pidOf = async () =>
    Number(((await callTool(bot, "t", "pid", {})) as { content: { text: string }[] }).content[0]!.text);
  const live = await pidOf();
  const orphan = pids.find((p) => p !== live)!;
  process.kill(orphan, "SIGKILL");
  while (alive(orphan)) await Bun.sleep(10);
  await Bun.sleep(200);
  expect(isConnected(bot, "t")).toBe(true);
  expect(await pidOf()).toBe(live);
  await disconnectServer(bot, "t");
}, 15_000);

test("a connect while the same key's disconnect is still closing spawns a fresh child", async () => {
  // A child that outlives stdin EOF until its `release` file exists, so the close lasts as long as the test says.
  const dir = testTempDirSync(join(tmpdir(), "muninn-mcp-caller-"));
  const release = join(dir, "release");
  const pidFile = join(dir, "pids");
  const mcp = (sub: string) => JSON.stringify(Bun.resolveSync(`@modelcontextprotocol/sdk/${sub}`, import.meta.dir));
  writeFileSync(join(dir, "server.ts"), [
    `import { appendFileSync, existsSync } from "node:fs";`,
    `import { McpServer } from ${mcp("server/mcp.js")};`,
    `import { StdioServerTransport } from ${mcp("server/stdio.js")};`,
    `appendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");`,
    `setInterval(() => existsSync(${JSON.stringify(release)} + process.pid) && process.exit(), 20);`,
    `const s = new McpServer({ name: "t", version: "1" });`,
    `s.tool("pid", async () => ({ content: [{ type: "text", text: String(process.pid) }] }));`,
    `await s.connect(new StdioServerTransport());`,
  ].join("\n"));
  const config = { command: process.execPath, args: [join(dir, "server.ts")] };
  const bot = `caller-test-${crypto.randomUUID()}`;
  const pids = () => readFileSync(pidFile, "utf8").trim().split("\n").map(Number);
  const pidOf = async () =>
    Number(((await callTool(bot, "t", "pid", {})) as { content: { text: string }[] }).content[0]!.text);

  await connectToServer(bot, "t", config, dir);
  const closing = disconnectServer(bot, "t");
  expect(isConnected(bot, "t")).toBe(false);
  await connectToServer(bot, "t", config, dir);
  expect(pids()).toHaveLength(2);
  expect(await pidOf()).toBe(pids()[1]!);
  writeFileSync(release + pids()[0], "");
  await closing;
  // The old client's close does not remove the new entry.
  expect(isConnected(bot, "t")).toBe(true);
  expect(await pidOf()).toBe(pids()[1]!);
  writeFileSync(release + pids()[1], "");
  await disconnectServer(bot, "t");
}, 20_000);

// An in-process Streamable HTTP MCP server with one transport per session. A
// request naming a session it does not hold gets `unknownStatus`, as a restarted
// pod answers. `failToolCalls` answers its status and body to the next `times`
// `tools/call`s (every one when `times` is absent); `initDelayMs` holds each
// `initialize` that long; past `maxInitializes`, `initialize` gets 503; the n-th
// unknown-session answer waits `unknownDelaysMs[n]`.
async function httpMcpServer(opts: {
  port?: number;
  unknownStatus: number;
  failToolCalls?: { status: number; body: unknown; times?: number };
  initDelayMs?: number;
  maxInitializes?: number;
  unknownDelaysMs?: number[];
}) {
  const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
  const { WebStandardStreamableHTTPServerTransport } = await import(
    "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
  );
  const sessions = new Map<string, InstanceType<typeof WebStandardStreamableHTTPServerTransport>>();
  const stats = { initializes: 0, toolCalls: 0 };
  let failsLeft = opts.failToolCalls?.times ?? Infinity;
  let unknowns = 0;
  const unknown = async () => {
    const delay = opts.unknownDelaysMs?.[unknowns++];
    if (delay) await Bun.sleep(delay);
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32001, message: "Session not found" }, id: null },
      { status: opts.unknownStatus },
    );
  };
  const server = Bun.serve({
    port: opts.port ?? 0,
    async fetch(req) {
      const sid = req.headers.get("mcp-session-id");
      const body = req.method === "POST" ? await req.clone().json() : undefined;
      if (body?.method === "tools/call") {
        stats.toolCalls++;
        if (opts.failToolCalls && failsLeft > 0) {
          failsLeft--;
          return Response.json(opts.failToolCalls.body, { status: opts.failToolCalls.status });
        }
      }
      if (sid) {
        const transport = sessions.get(sid);
        return transport ? transport.handleRequest(req) : unknown();
      }
      if (body?.method !== "initialize") return unknown();
      stats.initializes++;
      if (opts.maxInitializes !== undefined && stats.initializes > opts.maxInitializes) {
        return new Response("too many initializes", { status: 503 });
      }
      if (opts.initDelayMs) await Bun.sleep(opts.initDelayMs);
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        onsessioninitialized: (id) => void sessions.set(id, transport),
      });
      const mcp = new McpServer({ name: "t", version: "1" });
      mcp.tool("ping", async () => ({ content: [{ type: "text", text: "pong" }] }));
      await mcp.connect(transport);
      return transport.handleRequest(req);
    },
  });
  return { server, stats, url: `http://localhost:${server.port}/mcp` };
}

const pong = { content: [{ type: "text", text: "pong" }] };
const sessionNotFound = { jsonrpc: "2.0", error: { code: -32001, message: "Session not found" }, id: null };

// Connects `bot` to a server, makes one call, then restarts the server on the
// same port with `next` options: the new process holds none of the old sessions.
async function connectThenRestart(
  bot: string,
  next: Omit<Parameters<typeof httpMcpServer>[0], "port">,
  type = "http",
) {
  const first = await httpMcpServer({ unknownStatus: next.unknownStatus });
  await connectToServer(bot, "t", { type, url: first.url });
  expect(await callTool(bot, "t", "ping", {})).toMatchObject(pong);
  expect(first.stats.initializes).toBe(1);
  const port = first.server.port;
  await first.server.stop(true);
  return httpMcpServer({ ...next, port });
}

for (const status of [404, 400]) {
  test(`an http server that answers ${status} for a restarted session gets one reconnect and the call succeeds`, async () => {
    const bot = `caller-test-${crypto.randomUUID()}`;
    const second = await connectThenRestart(bot, { unknownStatus: status });
    try {
      expect(await callTool(bot, "t", "ping", {})).toMatchObject(pong);
      expect(second.stats.initializes).toBe(1);
      expect(second.stats.toolCalls).toBe(2);
      expect(isConnected(bot, "t")).toBe(true);
      expect(await callTool(bot, "t", "ping", {})).toMatchObject(pong);
      expect(second.stats.initializes).toBe(1);
    } finally {
      await disconnectServer(bot, "t");
      await second.server.stop(true);
    }
  }, 15_000);
}

test("yggdrasil's 400 'Server not initialized' body counts as a dead session", async () => {
  const bot = `caller-test-${crypto.randomUUID()}`;
  const second = await connectThenRestart(bot, {
    unknownStatus: 404,
    failToolCalls: {
      status: 400,
      body: { jsonrpc: "2.0", error: { code: -32000, message: "Bad Request: Server not initialized" }, id: null },
      times: 1,
    },
  });
  try {
    expect(await callTool(bot, "t", "ping", {})).toMatchObject(pong);
    expect(second.stats.initializes).toBe(1);
  } finally {
    await disconnectServer(bot, "t");
    await second.server.stop(true);
  }
}, 15_000);

test("on nais, what a server says when it has forgotten the session is not logged", async () => {
  const srv = await httpMcpServer({ unknownStatus: 404, failToolCalls: { status: 404, body: { detail: "Ola Nordmann" }, times: 1 } });
  const bot = `caller-test-${crypto.randomUUID()}`;
  try {
    await connectToServer(bot, "t", { type: "http", url: srv.url });
    const log = await loggedOn("nais", () => callTool(bot, "t", "ping", {}));
    expect(log).toContain("MCP session on t is gone (StreamableHTTPError 404)");
    expect(log).not.toContain("Nordmann");
  } finally {
    await disconnectServer(bot, "t");
    await srv.server.stop(true);
  }
}, 15_000);

test.each([
  [-32001, undefined],
  [-32000, { timeout: 1 }],
])("a server's own %i answer is not called a timeout or a lost connection", async (code, data) => {
  // The call is the client's third request, after `initialize` and `tools/list`.
  const srv = await httpMcpServer({ unknownStatus: 404, failToolCalls: { status: 200, body: { jsonrpc: "2.0", id: 2, error: { code, message: "Ola Nordmann", data } }, times: 1 } });
  const bot = `caller-test-${crypto.randomUUID()}`;
  try {
    await connectToServer(bot, "t", { type: "http", url: srv.url });
    const e = await callTool(bot, "t", "ping", {}).catch((err: unknown) => err);
    let said = "";
    await loggedOn("nais", () => void (said = loggedError(e)));
    expect(said).toBe(`McpError ${code}`);
  } finally {
    await disconnectServer(bot, "t");
    await srv.server.stop(true);
  }
}, 15_000);

test("an http server that keeps answering 404 fails the call after exactly one reconnect", async () => {
  // `maxInitializes` makes a retry loop fail at its third connect instead of spinning.
  const srv = await httpMcpServer({
    unknownStatus: 404,
    failToolCalls: { status: 404, body: sessionNotFound },
    maxInitializes: 2,
  });
  const bot = `caller-test-${crypto.randomUUID()}`;
  try {
    await connectToServer(bot, "t", { type: "http", url: srv.url });
    await expect(callTool(bot, "t", "ping", {})).rejects.toThrow(/Streamable HTTP error.*Session not found/);
    expect(srv.stats.initializes).toBe(2);
    expect(srv.stats.toolCalls).toBe(2);
  } finally {
    await disconnectServer(bot, "t");
    await srv.server.stop(true);
  }
}, 5_000);

// A live session's error that is not "session gone": the call fails, the session stays.
for (const [status, body] of [
  [400, { jsonrpc: "2.0", error: { code: -32700, message: "Parse error: Invalid JSON" }, id: null }],
  [500, { jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null }],
  [502, sessionNotFound],
] as const) {
  test(`a live http session answering ${status} ${JSON.stringify(body.error.message)} is not reconnected`, async () => {
    const srv = await httpMcpServer({ unknownStatus: 404, failToolCalls: { status, body, times: 1 } });
    const bot = `caller-test-${crypto.randomUUID()}`;
    try {
      await connectToServer(bot, "t", { type: "http", url: srv.url });
      await expect(callTool(bot, "t", "ping", {})).rejects.toThrow(new RegExp(`Streamable HTTP error`));
      expect(srv.stats.initializes).toBe(1);
      expect(srv.stats.toolCalls).toBe(1);
      expect(isConnected(bot, "t")).toBe(true);
      expect(await callTool(bot, "t", "ping", {})).toMatchObject(pong);
      expect(srv.stats.initializes).toBe(1);
    } finally {
      await disconnectServer(bot, "t");
      await srv.server.stop(true);
    }
  }, 10_000);
}

test("an sse-typed server answering 404 for a restarted session is not retried", async () => {
  // `type: "sse"` rides the same Streamable HTTP transport here, so the same harness serves it.
  const bot = `caller-test-${crypto.randomUUID()}`;
  const second = await connectThenRestart(bot, { unknownStatus: 404 }, "sse");
  try {
    await expect(callTool(bot, "t", "ping", {})).rejects.toThrow(/Streamable HTTP error/);
    expect(second.stats.initializes).toBe(0);
    expect(second.stats.toolCalls).toBe(1);
  } finally {
    await disconnectServer(bot, "t");
    await second.server.stop(true);
  }
}, 10_000);

test("three concurrent calls after a restart all succeed on one new session", async () => {
  const bot = `caller-test-${crypto.randomUUID()}`;
  const second = await connectThenRestart(bot, { unknownStatus: 404 });
  try {
    const results = await Promise.allSettled([1, 2, 3].map(() => callTool(bot, "t", "ping", {})));
    expect(results.map((r) => (r.status === "fulfilled" ? "ok" : String(r.reason)))).toEqual(["ok", "ok", "ok"]);
    expect(second.stats.initializes).toBe(1);
    expect(isConnected(bot, "t")).toBe(true);
  } finally {
    await disconnectServer(bot, "t");
    await second.server.stop(true);
  }
}, 15_000);

test("a call still waiting on the old client when the reconnect closes it retries on the new session", async () => {
  // The second call's 404 is held until after the first call's reconnect has
  // swapped in the new session and closed the old client under it.
  const bot = `caller-test-${crypto.randomUUID()}`;
  const second = await connectThenRestart(bot, { unknownStatus: 404, unknownDelaysMs: [0, 300] });
  try {
    let results: PromiseSettledResult<unknown>[] = [];
    const log = await loggedOn("default", async () => {
      results = await Promise.allSettled([1, 2].map(() => callTool(bot, "t", "ping", {})));
    });
    expect(results.map((r) => (r.status === "fulfilled" ? "ok" : String(r.reason)))).toEqual(["ok", "ok"]);
    expect(log).toContain("MCP session on t is gone (McpError: MCP error -32000: Connection closed), retrying once");
    expect(second.stats.initializes).toBe(1);
  } finally {
    await disconnectServer(bot, "t");
    await second.server.stop(true);
  }
}, 15_000);

test("a call started while another call's reconnect is in flight succeeds on the same new session", async () => {
  const bot = `caller-test-${crypto.randomUUID()}`;
  const second = await connectThenRestart(bot, { unknownStatus: 404, initDelayMs: 100 });
  try {
    const firstCall = callTool(bot, "t", "ping", {});
    while (second.stats.initializes === 0) await Bun.sleep(1);
    await Bun.sleep(1);
    const connectedMidReconnect = isConnected(bot, "t");
    const secondCall = callTool(bot, "t", "ping", {});
    const results = await Promise.allSettled([firstCall, secondCall]);
    expect(results.map((r) => (r.status === "fulfilled" ? "ok" : String(r.reason)))).toEqual(["ok", "ok"]);
    expect(connectedMidReconnect).toBe(true);
    expect(second.stats.initializes).toBe(1);
  } finally {
    await disconnectServer(bot, "t");
    await second.server.stop(true);
  }
}, 15_000);

test("a disconnect during a reconnect wins: the call fails and the server stays disconnected", async () => {
  const bot = `caller-test-${crypto.randomUUID()}`;
  const second = await connectThenRestart(bot, { unknownStatus: 404, initDelayMs: 100 });
  try {
    const call = callTool(bot, "t", "ping", {});
    while (second.stats.initializes === 0) await Bun.sleep(1);
    await Bun.sleep(60);
    await disconnectServer(bot, "t");
    await expect(call).rejects.toThrow(/disconnected/);
    expect(isConnected(bot, "t")).toBe(false);
  } finally {
    await disconnectServer(bot, "t");
    await second.server.stop(true);
  }
}, 15_000);

test("a call that loses a connection this module did not replace is not retried", async () => {
  // The tool kills its own server mid-call: "Connection closed", but not from a reconnect.
  const dir = testTempDirSync(join(tmpdir(), "muninn-mcp-caller-"));
  const pidFile = join(dir, "pids");
  const mcp = (sub: string) => JSON.stringify(Bun.resolveSync(`@modelcontextprotocol/sdk/${sub}`, import.meta.dir));
  writeFileSync(join(dir, "server.ts"), [
    `import { appendFileSync } from "node:fs";`,
    `import { McpServer } from ${mcp("server/mcp.js")};`,
    `import { StdioServerTransport } from ${mcp("server/stdio.js")};`,
    `appendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");`,
    `const s = new McpServer({ name: "t", version: "1" });`,
    `s.tool("die", async () => process.kill(process.pid, "SIGKILL"));`,
    `await s.connect(new StdioServerTransport());`,
  ].join("\n"));
  const bot = `caller-test-${crypto.randomUUID()}`;
  await connectToServer(bot, "t", { command: process.execPath, args: [join(dir, "server.ts")] }, dir);
  await expect(callTool(bot, "t", "die", {})).rejects.toThrow(/^MCP error -32000: Connection closed$/);
  expect(readFileSync(pidFile, "utf8").trim().split("\n")).toHaveLength(1);
  expect(isConnected(bot, "t")).toBe(false);
}, 10_000);

test("a reconnect started while disconnectAll is closing a slow child does not survive it", async () => {
  // The stdio child outlives stdin EOF until `release` exists, 300 ms in. The http
  // server's reconnect takes 800 ms: before the fix it stored its connection after
  // disconnectAll had closed the http key.
  const dir = testTempDirSync(join(tmpdir(), "muninn-mcp-caller-"));
  const release = join(dir, "release");
  const mcp = (sub: string) => JSON.stringify(Bun.resolveSync(`@modelcontextprotocol/sdk/${sub}`, import.meta.dir));
  writeFileSync(join(dir, "server.ts"), [
    `import { existsSync } from "node:fs";`,
    `import { McpServer } from ${mcp("server/mcp.js")};`,
    `import { StdioServerTransport } from ${mcp("server/stdio.js")};`,
    `setInterval(() => existsSync(${JSON.stringify(release)}) && process.exit(), 20);`,
    `const s = new McpServer({ name: "slow", version: "1" });`,
    `s.tool("ping", async () => ({ content: [{ type: "text", text: "pong" }] }));`,
    `await s.connect(new StdioServerTransport());`,
  ].join("\n"));
  const bot = `caller-test-${crypto.randomUUID()}`;
  await connectToServer(bot, "slow", { command: process.execPath, args: [join(dir, "server.ts")] }, dir);
  const second = await connectThenRestart(bot, { unknownStatus: 404, initDelayMs: 800 });
  try {
    const all = disconnectAll();
    const call = Promise.allSettled([callTool(bot, "t", "ping", {})]);
    await Bun.sleep(300);
    writeFileSync(release, "");
    await all;
    expect(isConnected(bot, "t")).toBe(false);
    await call;
    expect(isConnected(bot, "t")).toBe(false);
    expect(isConnected(bot, "slow")).toBe(false);
  } finally {
    await disconnectServer(bot, "t");
    await second.server.stop(true);
  }
}, 15_000);

test("a reconnect already in flight when disconnectAll starts does not store its connection", async () => {
  const bot = `caller-test-${crypto.randomUUID()}`;
  const second = await connectThenRestart(bot, { unknownStatus: 404, initDelayMs: 300 });
  try {
    const call = Promise.allSettled([callTool(bot, "t", "ping", {})]);
    while (second.stats.initializes === 0) await Bun.sleep(1);
    await disconnectAll();
    const [result] = await call;
    expect(result.status === "rejected" && String(result.reason)).toMatch(/disconnected during reconnect/);
    expect(isConnected(bot, "t")).toBe(false);
  } finally {
    await disconnectServer(bot, "t");
    await second.server.stop(true);
  }
}, 10_000);
