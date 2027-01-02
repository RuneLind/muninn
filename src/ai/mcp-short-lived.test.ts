/**
 * The self-check's own MCP connections, through its two callers: the ping and
 * the openai-compat tool list. Real child processes and real sessions, counted
 * before and after.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { configure, type LogRecord, reset } from "@logtape/logtape";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BotConfig, ConnectorType } from "../bots/config.ts";
import { ResearchMcpServer } from "../research/mcp-server.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { allEnded } from "../utils/abort.ts";
import { __testing as toolCache, loadToolsForBot, loadToolsForCheck } from "./connectors/openai-compat-tools.ts";
import type { RawMcpServerEntry } from "./mcp-config-utils.ts";
import { __resetMcpShortLivedForTest, onlyZombies, stopMcpShortLived } from "./mcp-short-lived.ts";
import { pingMcpServer } from "./mcp-status.ts";
import { callTool, disconnectAll } from "./mcp-tool-caller.ts";

const dir = testTempDirSync(join(tmpdir(), "muninn-mcp-short-"));

/** A dead process that is not collected yet still answers a signal; on Linux `/proc` tells. */
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return process.platform !== "linux" || !/\) [ZX] /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
};
/** The pids a stdio server wrote to `file`; `running` filters them. */
const pids = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map(Number) : []);
const running = (file: string) => pids(file).filter(alive).length;
async function until(ok: () => boolean, ms: number): Promise<void> {
  for (const end = performance.now() + ms; !ok() && performance.now() < end;) await Bun.sleep(20);
}

// ── A stdio server behind a wrapper ─────────────────────────────────────────

const mcp = (sub: string) => JSON.stringify(Bun.resolveSync(`@modelcontextprotocol/sdk/${sub}`, import.meta.dir));
writeFileSync(join(dir, "server.ts"), [
  `import { appendFileSync } from "node:fs";`,
  `import { McpServer } from ${mcp("server/mcp.js")};`,
  `import { StdioServerTransport } from ${mcp("server/stdio.js")};`,
  `appendFileSync(process.env.PIDS, process.pid + "\\n");`,
  // As a server with a timer or an open socket: it does not end with its stdin.
  `setInterval(() => {}, 1000);`,
  `process.on("SIGTERM", () => { if (process.env.TRAP) return; appendFileSync(process.env.PIDS + "-term", process.pid + "\\n"); process.exit(); });`,
  `const s = new McpServer({ name: "t", version: "1" });`,
  `s.tool("ping", async () => ({ content: [{ type: "text", text: process.cwd() }] }));`,
  `if (!process.env.MUTE) await s.connect(new StdioServerTransport());`,
].join("\n"));
/** `sh` stays the direct child, as `npx` and `uv run` do; the server is its child. */
const wrapped = (file: string, env: Record<string, string> = {}): RawMcpServerEntry => ({
  command: "/bin/sh", args: ["-c", `echo $$ >> '${file}'; '${process.execPath}' '${join(dir, "server.ts")}'; true`], env: { PIDS: file, ...env },
});

// ── HTTP servers ────────────────────────────────────────────────────────────

/** Sessions opened and not deleted, per path, and every request's `x-key`. */
const sessions = new Map<string, Set<string>>();
const keys: Array<string | null> = [];
const asked: string[] = [];
/** How long `/slow` waits with its first answer. */
let slow: () => Promise<unknown> = () => Bun.sleep(250);
const open = (path: string) => sessions.get(path)?.size ?? 0;
let streams = 0;
let opened = 0;
const encoder = new TextEncoder();
const sse = new Map<string, ReadableStreamDefaultController>();
const answer = (msg: { id?: number; method: string }, path: string) => ({
  jsonrpc: "2.0", id: msg.id,
  result: msg.method === "initialize"
    ? { protocolVersion: path === "/old" ? "1999-01-01" : "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "s", version: "1" } }
    : msg.method === "tools/call" ? { content: [] } : { tools: [{ name: "ping", inputSchema: { type: "object" } }] },
});
const stub = Bun.serve({
  port: 0, hostname: "127.0.0.1", idleTimeout: 0,
  async fetch(req) {
    const { pathname: path, searchParams } = new URL(req.url);
    keys.push(req.headers.get("x-key"));
    if (path === "/keyed" && req.headers.get("x-key") !== "riktig") return new Response("no", { status: 401 });
    if (path === "/sse" || path === "/messages") {
      if (req.headers.get("x-key") !== "riktig") return new Response("no", { status: 401 });
      if (req.method === "GET") {
        const id = crypto.randomUUID();
        streams++;
        opened++;
        return new Response(new ReadableStream({
          start(c) {
            sse.set(id, c);
            c.enqueue(encoder.encode(`event: endpoint\ndata: /messages?id=${id}${searchParams.has("mute") ? "&mute" : ""}\n\n`));
          },
          cancel() { streams--; },
        }), { headers: { "content-type": "text/event-stream" } });
      }
      const to = sse.get(searchParams.get("id") ?? "");
      if (!to) {
        await Bun.sleep(Number(searchParams.get("late") ?? 0));
        return new Response("<p>", { status: Number(searchParams.get("refuses") ?? 405), headers: { "content-type": "text/html" } });
      }
      const msg = (await req.json()) as { id?: number; method: string };
      if (searchParams.has("mute") && msg.method === "tools/list") return new Response(null, { status: 202 });
      if (msg.id !== undefined) to.enqueue(encoder.encode(`event: message\ndata: ${JSON.stringify(answer(msg, path))}\n\n`));
      return new Response(null, { status: 202 });
    }
    if (path === "/gone") return new Response("no such page", { status: 404 });
    const held = sessions.get(path) ?? new Set<string>();
    sessions.set(path, held);
    const id = req.headers.get("mcp-session-id");
    if (req.method === "DELETE") return new Response(null, { status: held.delete(id ?? "") ? 200 : 404 });
    if (req.method !== "POST") return new Response(null, { status: 405 });
    const msg = (await req.json()) as { id?: number; method: string };
    asked.push(`${path} ${msg.method}`);
    if (msg.id === undefined) return new Response(null, { status: 202 });
    const headers: Record<string, string> = {};
    if (msg.method === "initialize") {
      headers["mcp-session-id"] = crypto.randomUUID();
      held.add(headers["mcp-session-id"]);
      if (path === "/slow") await slow();
    }
    if (path === "/listless" && msg.method === "tools/list") return new Response("no such page", { status: 404 });
    if (path === "/mute" && msg.method === "tools/list") await Bun.sleep(10_000);
    return Response.json(answer(msg, path), { headers });
  },
});
const url = (path: string) => `http://127.0.0.1:${stub.port}${path}`;
const http = (path: string, rest: RawMcpServerEntry = {}): RawMcpServerEntry => ({ type: "http", url: url(path), ...rest });

const research = new ResearchMcpServer(0);
const researchSessions = async () => ((await (await fetch(`${research.url}/health`)).json()) as { sessions: number }).sessions;

function bot(name: string, servers: Record<string, RawMcpServerEntry>, connector: ConnectorType = "openai-compat"): BotConfig {
  const botDir = testTempDirSync(join(tmpdir(), "muninn-mcp-short-bot-"));
  writeFileSync(join(botDir, ".mcp.json"), JSON.stringify({ mcpServers: servers }));
  return { name, dir: botDir, connector } as BotConfig;
}

/** Longer than `/slow` is late. */
const CLOSE_STEP_MS = 350;
beforeAll(() => {
  __resetMcpShortLivedForTest(CLOSE_STEP_MS);
  research.start();
  research.registerBot({ botName: "alfa", knowledgeApiUrl: "http://127.0.0.1:1" });
});
afterAll(async () => {
  __resetMcpShortLivedForTest();
  await disconnectAll();
  toolCache.reset();
  await research.stop();
  stub.stop(true);
  // Only a failing test leaves any.
  for (const name of readdirSync(dir)) if (name.startsWith("p-")) for (const pid of pids(join(dir, name)).filter(alive)) process.kill(pid, "SIGKILL");
});

describe("a check leaves nothing behind", () => {
  test("the process behind a wrapper ends after three checks, also one that ignores SIGTERM or never answers", async () => {
    const files = { ping: join(dir, "p-ping"), list: join(dir, "p-list"), trap: join(dir, "p-trap"), mute: join(dir, "p-mute") };
    const b = bot("lister", { t: wrapped(files.list) });
    await Promise.all([
      (async () => { for (let i = 0; i < 3; i++) await pingMcpServer(wrapped(files.ping), dir, 8_000); })(),
      (async () => { for (let i = 0; i < 3; i++) expect((await loadToolsForCheck(b, 8_000))!.openaiTools).toHaveLength(1); })(),
      pingMcpServer(wrapped(files.trap, { TRAP: "1" }), dir, 8_000),
      expect(pingMcpServer(wrapped(files.mute, { MUTE: "1" }), dir, 1_000)).rejects.toThrow(/timed out/),
    ]);
    expect([pids(files.ping).length, pids(files.list).length, pids(files.trap).length]).toEqual([6, 6, 2]);
    await until(() => Object.values(files).every((f) => running(f) === 0), 6_000);
    expect(Object.fromEntries(Object.entries(files).map(([k, f]) => [k, running(f)]))).toEqual({ ping: 0, list: 0, trap: 0, mute: 0 });
    expect(pids(`${files.ping}-term`)).toHaveLength(3); // asked to end before it is killed
  }, 20_000);

  test("the product's own research server holds no session after three checks", async () => {
    const entry = { type: "http", url: `${research.url}/mcp/alfa` };
    const b = bot("sesjon", { r: entry });
    expect(await researchSessions()).toBe(0);
    for (let i = 0; i < 3; i++) {
      await pingMcpServer(entry, dir, 5_000);
      expect((await loadToolsForCheck(b, 5_000))!.failedServers).toEqual([]);
    }
    for (let i = 0; i < 50 && (await researchSessions()) > 0; i++) await Bun.sleep(20);
    expect(await researchSessions()).toBe(0);
  }, 10_000);

  test("a session is deleted too when the time runs out, the first answer comes late, or the server's version is refused", async () => {
    await expect(pingMcpServer(http("/mute"), dir, 200)).rejects.toThrow(/timed out/);
    await expect(pingMcpServer(http("/slow"), dir, 100)).rejects.toThrow(/timed out/);
    await expect(pingMcpServer(http("/old"), dir, 2_000)).rejects.toThrow(/protocol version/);
    expect(keys.length).toBeGreaterThan(0);
    await until(() => open("/mute") + open("/slow") + open("/old") === 0, 3_000);
    expect([open("/mute"), open("/slow"), open("/old")]).toEqual([0, 0, 0]);
    expect(asked).not.toContain("/slow tools/list"); // nothing more is asked after the time
  }, 10_000);

  test("a connection a turn holds survives a check and its end", async () => {
    const file = join(dir, "p-turn");
    // Not behind a wrapper: the pool itself ends only its direct child.
    const held: RawMcpServerEntry = { command: process.execPath, args: [join(dir, "server.ts")], env: { PIDS: file } };
    const b = bot("holder", { t: held, h: http("/held") });
    await loadToolsForBot(b);
    expect([running(file), open("/held")]).toEqual([1, 1]);
    await Promise.all(Array.from({ length: 3 }, () => [pingMcpServer(held, b.dir, 8_000), pingMcpServer(http("/held"), b.dir, 2_000), loadToolsForCheck(b, 8_000)]).flat());
    expect(pids(file)).toHaveLength(4);
    await until(() => running(file) === 1 && open("/held") === 1, 6_000);
    expect([running(file), open("/held")]).toEqual([1, 1]);
    expect(await callTool("holder", "t", "ping", {})).toBeDefined();
  }, 20_000);

  test("a process that exits during a check takes the check's child with it", async () => {
    const file = join(dir, "p-exit");
    writeFileSync(join(dir, "exits.ts"), [
      `import { existsSync } from "node:fs";`,
      `import { pingMcpServer } from ${JSON.stringify(join(import.meta.dir, "mcp-status.ts"))};`,
      `pingMcpServer(${JSON.stringify(wrapped(file, { MUTE: "1" }))}, ${JSON.stringify(dir)}, 8000).catch(() => {});`,
      `while (!existsSync(${JSON.stringify(file)}) || (await Bun.file(${JSON.stringify(file)}).text()).trim().split("\\n").length < 2) await Bun.sleep(10);`,
      `process.exit(0);`,
    ].join("\n"));
    const proc = Bun.spawn([process.execPath, join(dir, "exits.ts")], { stdout: "ignore", stderr: "ignore" });
    expect(await proc.exited).toBe(0);
    expect(pids(file)).toHaveLength(2);
    await until(() => running(file) === 0, 1_500);
    expect(running(file)).toBe(0);
  }, 10_000);
});

describe("dead processes that nobody collects", () => {
  test("only a group with nothing but dead processes counts as gone", () => {
    const proc = join(dir, "proc");
    const stat = (pid: string, line: string) => {
      mkdirSync(join(proc, pid), { recursive: true });
      writeFileSync(join(proc, pid, "stat"), line);
    };
    stat("11", "11 (sh) Z 1 10 10 0 -1");
    stat("12", "12 (a) S 1 (b) X 1 50 50 0 -1");
    stat("20", "20 (bun) S 1 20 20 0 -1");
    stat("21", "21 (sh) Z 20 20 20 0 -1");
    stat("self", "30 (x) Z 1 30 30 0 -1");
    mkdirSync(join(proc, "40")); // ended while it was read
    expect([10, 50, 20, 30, 40].map((group) => onlyZombies(group, proc))).toEqual([true, true, false, false, false]);
    expect(onlyZombies(10, join(dir, "none"))).toBe(false);
  });

  // As in the image, where muninn is process 1 and collects nobody's orphans.
  test.if(process.platform === "linux")("a server that leaves one behind is closed at once", async () => {
    const file = join(dir, "p-zombie");
    const script = `use POSIX; if (!fork) { exit 0 } POSIX::setsid(); open(F, ">>", "${file}"); print F "$$\n"; close F; sleep 60`;
    const entry = { command: "/bin/sh", args: ["-c", `echo $$ > '${file}'; perl -e '${script}' > /dev/null & sleep 0.3`] };
    const { signal } = new AbortController();
    await expect(pingMcpServer(entry, dir, 5_000, "claude-cli", 1_000, signal)).rejects.toThrow();
    const start = performance.now();
    await allEnded(signal);
    expect(performance.now() - start).toBeLessThan(CLOSE_STEP_MS);
    expect(() => process.kill(-pids(file)[0]!, 0)).not.toThrow(); // the dead one is still there
  });
});

test("a stop ends what runs, a turn's connection excepted, resolves when all is closed, and opens nothing more", async () => {
  const file = join(dir, "p-stop");
  const b = bot("stopper", { h: http("/kept") });
  await loadToolsForBot(b);
  const first = Promise.withResolvers<void>();
  slow = () => first.promise;
  const pings = [pingMcpServer(wrapped(file, { MUTE: "1" }), dir, 8_000), pingMcpServer(http("/mute"), dir, 8_000), pingMcpServer(http("/slow"), dir, 8_000)];
  const ended = Promise.allSettled(pings);
  await until(() => pids(file).length === 2 && open("/mute") === 1 && open("/slow") === 1, 3_000);
  expect([running(file), open("/mute"), open("/slow")]).toEqual([2, 1, 1]);
  const start = performance.now();
  const stopped = stopMcpShortLived();
  first.resolve();
  try {
    expect((await ended).map((r) => r.status === "rejected" && String(r.reason))).toEqual(Array(3).fill("Error: muninn is shutting down"));
    expect(performance.now() - start).toBeLessThan(500);
    await stopped;
    expect([running(file), open("/mute"), open("/slow")]).toEqual([0, 0, 0]);
    await expect(pingMcpServer(http("/mute"), dir, 1_000)).rejects.toThrow(/shutting down/);
    expect(open("/kept")).toBe(1);
    expect(await callTool("stopper", "h", "ping", {})).toBeDefined();
  } finally {
    __resetMcpShortLivedForTest(CLOSE_STEP_MS);
  }
}, 15_000);

describe("a server is reached as the bot's connector reaches it", () => {
  const ping = (entry: RawMcpServerEntry, connector: ConnectorType | undefined) =>
    pingMcpServer(entry, dir, 2_000, connector).then(() => "ok", (e) => String(e));
  const CONNECTORS = [undefined, "claude-cli", "claude-sdk", "copilot-sdk"] as const;

  test("headers are sent, and openai-compat sends none", async () => {
    const entry = http("/keyed", { headers: { "x-key": "riktig" } });
    for (const c of CONNECTORS) expect(await ping(entry, c), String(c)).toBe("ok");
    expect(await ping(entry, "openai-compat")).toContain("POSTing to endpoint: no");
    const { failedServers } = (await loadToolsForCheck(bot("uten", { k: entry, o: http("/open", { type: "sse" }) }), 2_000))!;
    expect(failedServers).toEqual(["k"]);
    expect(await ping(http("/keyed"), "claude-sdk")).toContain("POSTing to endpoint: no");
    await until(() => open("/keyed") === 0, 1_000);
    expect(open("/keyed")).toBe(0); // the DELETE carries the headers too
  });

  test("`sse` is spoken as SSE, with the headers, and openai-compat speaks HTTP to it", async () => {
    const entry: RawMcpServerEntry = { type: "sse", url: url("/sse"), headers: { "x-key": "riktig" } };
    for (const c of CONNECTORS) expect(await ping(entry, c), String(c)).toBe("ok");
    await until(() => streams === 0, 1_000);
    expect(streams).toBe(0);
    expect(await ping(entry, "openai-compat")).not.toBe("ok");
    expect(await ping({ ...entry, url: url("/open") }, "openai-compat")).toBe("ok");
  });

  test("`http` to a server that speaks only SSE: the Claude connectors go on with SSE, as Claude Code does", async () => {
    const headers = { "x-key": "riktig" };
    const entry = http("/sse", { headers });
    for (const c of CONNECTORS.slice(0, 3)) expect(await ping(entry, c), String(c)).toBe("ok");
    opened = 0;
    for (const c of ["copilot-sdk", "openai-compat"] as const) expect(await ping(entry, c), c).not.toBe("ok");
    for (const status of [200, 401, 403, 429, 500, 503]) expect(await ping(http(`/sse?refuses=${status}`, { headers }), "claude-sdk"), String(status)).toContain("Streamable HTTP error");
    expect(opened).toBe(0);
    for (const status of [400, 404, 410, 499]) expect(await ping(http(`/sse?refuses=${status}`, { headers }), "claude-sdk"), String(status)).toBe("ok");
    // Neither way works: the first answer is the reason. A server that was reached is not tried again.
    expect(await ping(http("/gone"), "claude-cli")).toContain("no such page");
    expect(await ping(http("/listless"), "claude-cli")).toContain("no such page");
    expect(asked.filter((a) => a === "/listless initialize")).toHaveLength(1);
    await until(() => streams === 0, 1_000);
    expect(streams).toBe(0);
  });

  test("both ways together have the one time limit, and the second's own failure is told", async () => {
    const start = performance.now();
    const entry = http("/sse?late=250&mute", { headers: { "x-key": "riktig" } });
    await expect(pingMcpServer(entry, dir, 400, "claude-cli")).rejects.toThrow(/timed out/);
    expect(performance.now() - start).toBeLessThan(600);
  });

  test("`streamable-http` is a type of the Claude CLI's only", async () => {
    const entry = { type: "streamable-http", url: url("/open") };
    expect(await ping(entry, "claude-cli")).toBe("ok");
    expect(await ping({ type: "streamable-http", url: url("/sse"), headers: { "x-key": "riktig" } }, "claude-cli")).toBe("ok");
    for (const c of ["claude-sdk", "copilot-sdk", "openai-compat"] as const) expect(await ping(entry, c), c).toContain("missing command");
    for (const rest of [{ type: "streamableHttp" }, { type: undefined }]) expect(await ping({ ...entry, ...rest }, "claude-cli")).toContain("missing command");
  });

  test("the Claude connectors fill in ${NAME} and ${NAME:-default}; the others send the text as it is", async () => {
    process.env.MCP_SHORT_KEY = "rik";
    try {
      const entry = http("/keyed", { headers: { "x-key": "${MCP_SHORT_KEY}${MCP_SHORT_NONE:-tig}" } });
      for (const c of CONNECTORS.slice(0, 3)) expect(await ping(entry, c), String(c)).toBe("ok");
      keys.length = 0;
      expect(await ping(entry, "copilot-sdk")).toContain("POSTing to endpoint: no");
      expect(keys).toContain("${MCP_SHORT_KEY}${MCP_SHORT_NONE:-tig}");
      const unset = http("/keyed", { headers: { "x-key": "${MCP_SHORT_NONE}" } });
      keys.length = 0;
      await ping(unset, "claude-cli");
      expect(keys).toContain("${MCP_SHORT_NONE}");
    } finally {
      delete process.env.MCP_SHORT_KEY;
    }
  });

  test("an address that is not valid is refused without the address, in the error and in what the check logs", async () => {
    process.env.MCP_SHORT_KEY = "nokkelen";
    const records: LogRecord[] = [];
    await configure({ reset: true, sinks: { test: (r) => records.push(r) }, loggers: [
      { category: ["muninn"], sinks: ["test"], lowestLevel: "debug" }, { category: ["logtape", "meta"], lowestLevel: null },
    ] });
    try {
      const servers: Record<string, RawMcpServerEntry> = {};
      for (const type of ["http", "sse"]) {
        for (const address of ["http://mcp.test:${MCP_SHORT_KEY}/a", "mcp.test/a?key=${MCP_SHORT_KEY}", "http://[mcp.test/a?key=nokkelen"]) {
          servers[`s${Object.keys(servers).length}`] = { type, url: address };
          for (const c of [...CONNECTORS, "openai-compat" as const]) {
            const err = await pingMcpServer({ type, url: address }, dir, 2_000, c).catch((e) => e);
            expect(err.message, `${c} ${address}`).toBe(`invalid url for ${type}`);
            expect(err.cause).toBeUndefined();
            expect(Bun.inspect(err) + err.stack).not.toMatch(/nokkelen|mcp\.test/);
          }
        }
      }
      const { failedServers } = (await loadToolsForCheck(bot("feil", servers), 2_000))!;
      expect(failedServers).toHaveLength(6);
      expect(records.map((r) => r.properties.server).sort()).toEqual(failedServers.sort());
      expect(JSON.stringify(records)).not.toMatch(/nokkelen|mcp\.test/);
    } finally {
      delete process.env.MCP_SHORT_KEY;
      await reset();
    }
  });

  test("a header that is not valid is refused by its name alone, and a name that is not valid without it", async () => {
    process.env.MCP_SHORT_KEY = "nokkelen";
    try {
      const wrong: Array<[headers: Record<string, string>, said: string]> = [
        ...["“${MCP_SHORT_KEY}”", "${MCP_SHORT_KEY}€", "nokkelen\u200b", "nok\nkelen", "nokkelen\r\nx: y"].map((v) => [{ "x-ok": "a", "x-key": v }, "header x-key"] as [Record<string, string>, string]),
        [{ "x-key: nokkelen": "a" }, "header name"],
        [{ "nokkelen€": "“x-key”" }, "header name"],
      ];
      for (const type of ["http", "sse"]) {
        for (const [headers, said] of wrong) {
          const entry = { type, url: url("/open"), headers };
          for (const c of CONNECTORS) {
            const err = await pingMcpServer(entry, dir, 2_000, c).catch((e) => e);
            expect(err.message, `${c} ${JSON.stringify(headers)}`).toBe(`invalid ${said} for ${type}`);
            expect(err.cause).toBeUndefined();
            expect(Bun.inspect(err) + err.stack).not.toMatch(/nok\s*kelen/);
          }
          expect(await ping(entry, "openai-compat")).toBe("ok"); // it sends none
        }
      }
    } finally {
      delete process.env.MCP_SHORT_KEY;
    }
  });

  test("a stdio server's `cwd` is ignored by the Claude connectors and used by the others", async () => {
    const file = join(dir, "p-cwd");
    const entry: RawMcpServerEntry = { ...wrapped(file), cwd: "sub" };
    // `sub` does not exist, so a connector that uses it cannot start the server.
    const results = await Promise.all([...CONNECTORS, "openai-compat" as const].map((c) => pingMcpServer(entry, dir, 5_000, c).then(() => "ok", () => "failed")));
    expect(results).toEqual(["ok", "ok", "ok", "failed", "failed"]);
    await until(() => running(file) === 0, 5_000);
    expect(running(file)).toBe(0);
  }, 15_000);
});
