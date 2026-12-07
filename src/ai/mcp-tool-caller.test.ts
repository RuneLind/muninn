import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callTool, connectToServer, disconnectServer, isConnected } from "./mcp-tool-caller.ts";
import { testTempDirSync } from "../test/temp-dir.ts";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("a timed-out connect closes the child it spawned", async () => {
  // A child that never answers `initialize`, and records its pid.
  const dir = testTempDirSync(join(tmpdir(), "muninn-mcp-caller-"));
  const pidFile = join(dir, "pid");
  const config = { command: "/bin/sh", args: ["-c", `echo $$ > ${pidFile}; exec sleep 30`] };

  await expect(
    connectToServer(`caller-test-${crypto.randomUUID()}`, "mute", config, dir, { connectTimeoutMs: 500 }),
  ).rejects.toThrow(/MCP connect timed out/);

  const pid = Number(readFileSync(pidFile, "utf8").trim());
  expect(pid).toBeGreaterThan(0);
  expect(alive(pid)).toBe(false);
}, 10_000);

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
  // A child that keeps running after stdin EOF, so `close()` waits out its 2 s + 2 s kill timers.
  const dir = testTempDirSync(join(tmpdir(), "muninn-mcp-caller-"));
  const pidFile = join(dir, "pids");
  const mcp = (sub: string) => JSON.stringify(Bun.resolveSync(`@modelcontextprotocol/sdk/${sub}`, import.meta.dir));
  writeFileSync(join(dir, "server.ts"), [
    `import { appendFileSync } from "node:fs";`,
    `import { McpServer } from ${mcp("server/mcp.js")};`,
    `import { StdioServerTransport } from ${mcp("server/stdio.js")};`,
    `appendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");`,
    `setInterval(() => {}, 1000);`,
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
  await closing;
  // The old client's close does not remove the new entry.
  expect(isConnected(bot, "t")).toBe(true);
  expect(await pidOf()).toBe(pids()[1]!);
  await disconnectServer(bot, "t");
}, 20_000);

// An in-process Streamable HTTP MCP server with one transport per session. A
// request naming a session it does not hold gets `unknownStatus`, as a restarted
// pod answers; `failToolCalls` answers that status to every `tools/call`.
async function httpMcpServer(opts: { port?: number; unknownStatus: number; failToolCalls?: boolean }) {
  const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
  const { WebStandardStreamableHTTPServerTransport } = await import(
    "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
  );
  const sessions = new Map<string, InstanceType<typeof WebStandardStreamableHTTPServerTransport>>();
  const stats = { initializes: 0, toolCalls: 0 };
  const unknown = () =>
    Response.json(
      { jsonrpc: "2.0", error: { code: -32001, message: "Session not found" }, id: null },
      { status: opts.unknownStatus },
    );
  const server = Bun.serve({
    port: opts.port ?? 0,
    async fetch(req) {
      const sid = req.headers.get("mcp-session-id");
      const body = req.method === "POST" ? await req.clone().json() : undefined;
      if (body?.method === "tools/call") {
        stats.toolCalls++;
        if (opts.failToolCalls) return unknown();
      }
      if (sid) {
        const transport = sessions.get(sid);
        return transport ? transport.handleRequest(req) : unknown();
      }
      if (body?.method !== "initialize") return unknown();
      stats.initializes++;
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

for (const status of [404, 400]) {
  test(`an http server that answers ${status} for a restarted session gets one reconnect and the call succeeds`, async () => {
    const first = await httpMcpServer({ unknownStatus: status });
    const bot = `caller-test-${crypto.randomUUID()}`;
    await connectToServer(bot, "t", { type: "http", url: first.url });
    expect(await callTool(bot, "t", "ping", {})).toMatchObject(pong);
    expect(first.stats.initializes).toBe(1);

    // The new process on the same port holds none of the old sessions.
    const port = first.server.port;
    await first.server.stop(true);
    const second = await httpMcpServer({ port, unknownStatus: status });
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

test("an http server that keeps answering 404 fails the call after exactly one reconnect", async () => {
  const srv = await httpMcpServer({ unknownStatus: 404, failToolCalls: true });
  const bot = `caller-test-${crypto.randomUUID()}`;
  try {
    await connectToServer(bot, "t", { type: "http", url: srv.url });
    await expect(callTool(bot, "t", "ping", {})).rejects.toThrow(/Streamable HTTP error/);
    expect(srv.stats.initializes).toBe(2);
    expect(srv.stats.toolCalls).toBe(2);
  } finally {
    await disconnectServer(bot, "t");
    await srv.server.stop(true);
  }
}, 15_000);
