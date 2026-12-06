import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { configure, reset as resetLogging, type LogRecord } from "@logtape/logtape";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadToolsForBot, failedServersNotice, parseFailedRetryMs, retryFailedServersNow, __testing } from "./openai-compat-tools.ts";
import { buildInitialMessages } from "./openai-compat.ts";
import { connectToServer, disconnectAll, isConnected } from "../mcp-tool-caller.ts";
import type { BotConfig } from "../../bots/config.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";

/** Per-server cache of failed MCP loads, driven through an injected clock and
 *  connect function, so no process is spawned and nothing sleeps. */

let clock = 0;
/** Servers that fail when connected; anything else answers with one tool. */
let failing = new Set<string>();
let connects: string[] = [];
/** Servers holding a live connection, as `isConnected` reports them. */
let connected = new Set<string>();

function botWith(servers: string[], name = `tools-test-${crypto.randomUUID()}`): BotConfig {
  const dir = testTempDirSync(join(tmpdir(), "muninn-oc-tools-"));
  const mcpServers = Object.fromEntries(servers.map((s) => [s, { command: "unused" }]));
  writeFileSync(join(dir, ".mcp.json"), JSON.stringify({ mcpServers }));
  return {
    name, dir, persona: "", telegramAllowedUserIds: [], slackAllowedUserIds: [],
    connector: "openai-compat",
  } as BotConfig;
}

beforeEach(() => {
  clock = 1_000_000;
  failing = new Set();
  connects = [];
  connected = new Set();
  __testing.reset();
  __testing.setClock(() => clock);
  __testing.setIsConnected((_bot, server) => connected.has(server));
  __testing.setConnect(async (_bot, server) => {
    connects.push(server);
    if (failing.has(server)) throw new Error("Connection closed");
    connected.add(server);
    return { tools: [{ name: `${server}_tool`, inputSchema: { type: "object" } }] };
  });
});
afterEach(() => {
  __testing.reset();
  delete process.env.MCP_FAILED_SERVER_RETRY_MS;
});

const toolNames = (r: Awaited<ReturnType<typeof loadToolsForBot>>) =>
  r.openaiTools.map((t) => t.function.name);

describe("loadToolsForBot — failed servers", () => {
  test("a fresh failure is reported, and the healthy server next to it keeps its tools", async () => {
    failing.add("wiki-sok");
    const r = await loadToolsForBot(botWith(["wiki-sok", "jira"]));
    expect(r.failedServers).toEqual(["wiki-sok"]);
    expect(toolNames(r)).toEqual(["jira_tool"]);
    expect(r.toolServerMap.get("jira_tool")).toBe("jira");
  });

  test("a cached failure is still reported, and nothing is spawned again inside the interval", async () => {
    failing.add("wiki-sok");
    const bot = botWith(["wiki-sok", "jira"]);
    await loadToolsForBot(bot);
    clock += 5 * 60_000 - 1;
    const r = await loadToolsForBot(bot);
    expect(r.failedServers).toEqual(["wiki-sok"]);
    expect(toolNames(r)).toEqual(["jira_tool"]);
    expect(connects).toEqual(["wiki-sok", "jira"]);
  });

  test("after the interval only the failed server is spawned again, and a success clears it", async () => {
    failing.add("wiki-sok");
    const bot = botWith(["wiki-sok", "jira"]);
    await loadToolsForBot(bot);
    clock += 5 * 60_000;
    failing.clear();
    const r = await loadToolsForBot(bot);
    expect(connects).toEqual(["wiki-sok", "jira", "wiki-sok"]);
    expect(r.failedServers).toEqual([]);
    expect(toolNames(r)).toEqual(["wiki-sok_tool", "jira_tool"]);
    // Loaded now: never connected again, whatever the clock says.
    clock += 60 * 60_000;
    await loadToolsForBot(bot);
    expect(connects).toHaveLength(3);
  });

  test("a retry that fails again restarts the interval from the new failure", async () => {
    failing.add("wiki-sok");
    const bot = botWith(["wiki-sok"]);
    await loadToolsForBot(bot);
    clock += 5 * 60_000;
    await loadToolsForBot(bot);
    clock += 5 * 60_000 - 1;
    await loadToolsForBot(bot);
    expect(connects).toEqual(["wiki-sok", "wiki-sok"]);
  });

  test("MCP_FAILED_SERVER_RETRY_MS overrides the interval", async () => {
    process.env.MCP_FAILED_SERVER_RETRY_MS = "1000";
    failing.add("wiki-sok");
    const bot = botWith(["wiki-sok"]);
    await loadToolsForBot(bot);
    clock += 1000;
    await loadToolsForBot(bot);
    expect(connects).toEqual(["wiki-sok", "wiki-sok"]);
  });

  test("concurrent turns for one bot share a single connect of the failing server", async () => {
    failing.add("wiki-sok");
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    __testing.setConnect(async (_bot, server) => {
      connects.push(server);
      await gate;
      throw new Error("timed out");
    });
    const bot = botWith(["wiki-sok"]);
    const turns = [loadToolsForBot(bot), loadToolsForBot(bot), loadToolsForBot(bot)];
    release();
    const results = await Promise.all(turns);
    expect(connects).toEqual(["wiki-sok"]);
    for (const r of results) expect(r.failedServers).toEqual(["wiki-sok"]);
  });

  test("all servers loaded: no failed servers, and connected once", async () => {
    const bot = botWith(["a", "b"]);
    const r1 = await loadToolsForBot(bot);
    const r2 = await loadToolsForBot(bot);
    expect(r1.failedServers).toEqual([]);
    expect(toolNames(r2)).toEqual(["a_tool", "b_tool"]);
    expect(connects).toEqual(["a", "b"]);
  });
});

describe("loadToolsForBot — an unreadable .mcp.json at a retry", () => {
  test("keeps the known servers and their tools, fails the due one again, and picks up the fixed file at the next retry", async () => {
    failing.add("bad");
    const bot = botWith(["good", "bad"]);
    await loadToolsForBot(bot);
    // Half-written at the moment the retry is due.
    writeFileSync(join(bot.dir, ".mcp.json"), '{ "mcpServers": { "good": ');
    clock += 5 * 60_000;
    const r1 = await loadToolsForBot(bot);
    expect(toolNames(r1)).toEqual(["good_tool"]);
    expect(r1.failedServers).toEqual(["bad"]);
    expect(connects).toEqual(["good", "bad"]);
    // The unreadable read restarted the interval: fixing the file now is not
    // seen until the next retry.
    failing.clear();
    writeFileSync(join(bot.dir, ".mcp.json"), JSON.stringify({ mcpServers: { good: { command: "x" }, bad: { command: "x" } } }));
    clock += 5 * 60_000 - 1;
    expect((await loadToolsForBot(bot)).failedServers).toEqual(["bad"]);
    clock += 1;
    const r2 = await loadToolsForBot(bot);
    expect(toolNames(r2)).toEqual(["good_tool", "bad_tool"]);
    expect(r2.failedServers).toEqual([]);
  });

  test("a missing .mcp.json at a retry also keeps the known servers", async () => {
    failing.add("bad");
    const bot = botWith(["good", "bad"]);
    await loadToolsForBot(bot);
    rmSync(join(bot.dir, ".mcp.json"));
    clock += 5 * 60_000;
    const r = await loadToolsForBot(bot);
    expect(toolNames(r)).toEqual(["good_tool"]);
    expect(r.failedServers).toEqual(["bad"]);
  });

  test("a retry asked for while that read is in flight makes the failure due at once", async () => {
    failing.add("bad");
    const bot = botWith(["good", "bad"]);
    await loadToolsForBot(bot);
    writeFileSync(join(bot.dir, ".mcp.json"), "{");
    clock += 5 * 60_000;
    failing.clear();
    const turn = loadToolsForBot(bot); // refresh started, awaiting the config read
    retryFailedServersNow(bot.name);
    expect((await turn).failedServers).toEqual(["bad"]);
    writeFileSync(join(bot.dir, ".mcp.json"), JSON.stringify({ mcpServers: { good: { command: "x" }, bad: { command: "x" } } }));
    clock += 1000;
    const r = await loadToolsForBot(bot);
    expect(r.failedServers).toEqual([]);
    expect(toolNames(r)).toEqual(["good_tool", "bad_tool"]);
  });

  test("a first load with no readable config has no tools and no notice", async () => {
    const bot = botWith([]);
    writeFileSync(join(bot.dir, ".mcp.json"), "{");
    const r = await loadToolsForBot(bot);
    expect(r.openaiTools).toEqual([]);
    expect(r.failedServers).toEqual([]);
  });
});

describe("loadToolsForBot — MCP_FAILED_SERVER_RETRY_MS values", () => {
  test("a non-number does not fail the turn and the interval is the default", async () => {
    process.env.MCP_FAILED_SERVER_RETRY_MS = "abc";
    failing.add("wiki-sok");
    const bot = botWith(["wiki-sok", "jira"]);
    expect((await loadToolsForBot(bot)).failedServers).toEqual(["wiki-sok"]);
    clock += 5 * 60_000 - 1;
    const r = await loadToolsForBot(bot);
    expect(toolNames(r)).toEqual(["jira_tool"]);
    expect(connects).toEqual(["wiki-sok", "jira"]);
    clock += 1;
    await loadToolsForBot(bot);
    expect(connects).toEqual(["wiki-sok", "jira", "wiki-sok"]);
  });

  test("`5m` is not read as 5 ms: the interval is the default", async () => {
    process.env.MCP_FAILED_SERVER_RETRY_MS = "5m";
    failing.add("wiki-sok");
    const bot = botWith(["wiki-sok"]);
    await loadToolsForBot(bot);
    clock += 5 * 60_000 - 1;
    await loadToolsForBot(bot);
    expect(connects).toEqual(["wiki-sok"]);
    clock += 1;
    await loadToolsForBot(bot);
    expect(connects).toEqual(["wiki-sok", "wiki-sok"]);
  });

  test("`0` is raised to the 1000 ms floor, not a respawn every turn", async () => {
    process.env.MCP_FAILED_SERVER_RETRY_MS = "0";
    failing.add("wiki-sok");
    const bot = botWith(["wiki-sok"]);
    await loadToolsForBot(bot);
    await loadToolsForBot(bot);
    clock += 999;
    await loadToolsForBot(bot);
    expect(connects).toEqual(["wiki-sok"]);
    clock += 1;
    await loadToolsForBot(bot);
    expect(connects).toEqual(["wiki-sok", "wiki-sok"]);
  });

  test("a change to the value at runtime takes effect at the next turn", async () => {
    process.env.MCP_FAILED_SERVER_RETRY_MS = "1000";
    failing.add("wiki-sok");
    const bot = botWith(["wiki-sok"]);
    await loadToolsForBot(bot);
    process.env.MCP_FAILED_SERVER_RETRY_MS = "60000";
    clock += 1000;
    await loadToolsForBot(bot);
    expect(connects).toEqual(["wiki-sok"]);
    clock += 59_000;
    await loadToolsForBot(bot);
    expect(connects).toEqual(["wiki-sok", "wiki-sok"]);
  });

  test("an invalid value warns once across several turns", async () => {
    const records: LogRecord[] = [];
    await configure({
      sinks: { capture: (r: LogRecord) => records.push(r) },
      loggers: [
        { category: ["muninn"], sinks: ["capture"], lowestLevel: "debug" },
        { category: ["logtape", "meta"], sinks: [], lowestLevel: "warning" },
      ],
      reset: true,
    });
    try {
      process.env.MCP_FAILED_SERVER_RETRY_MS = "abc";
      failing.add("wiki-sok");
      const bot = botWith(["wiki-sok"]);
      for (let i = 0; i < 4; i++) {
        await loadToolsForBot(bot);
        clock += 60_000;
      }
      const warnings = records.filter((r) => r.level === "warning" && r.message.join("").includes('MCP_FAILED_SERVER_RETRY_MS="abc"'));
      expect(warnings).toHaveLength(1);
    } finally {
      await resetLogging();
    }
  });

  test("parseFailedRetryMs: digits only, floor 1000, else the default with a warning", () => {
    expect(parseFailedRetryMs(undefined)).toEqual({ ms: 300_000, warning: null });
    expect(parseFailedRetryMs("")).toEqual({ ms: 300_000, warning: null });
    expect(parseFailedRetryMs("2500")).toEqual({ ms: 2500, warning: null });
    for (const bad of ["abc", "5m", "-5", "1e3", "2.5", "99999999999999999999"]) {
      const r = parseFailedRetryMs(bad);
      expect(r.ms).toBe(300_000);
      expect(r.warning).toContain("not a whole number");
    }
    expect(parseFailedRetryMs("0").ms).toBe(1000);
    expect(parseFailedRetryMs("999").warning).toContain("below 1000");
  });
});

describe("loadToolsForBot — a loaded server whose connection is gone", () => {
  test("inside the interval of its load it is failed with the notice and not respawned; after it, reconnected", async () => {
    const bot = botWith(["alpha", "beta"]);
    await loadToolsForBot(bot);
    connected.delete("alpha"); // the child died, or the dashboard disconnected it
    clock += 5 * 60_000 - 1;
    const r1 = await loadToolsForBot(bot);
    expect(connects).toEqual(["alpha", "beta"]);
    expect(toolNames(r1)).toEqual(["beta_tool"]);
    expect(r1.failedServers).toEqual(["alpha"]);
    clock += 1;
    const r2 = await loadToolsForBot(bot);
    expect(connects).toEqual(["alpha", "beta", "alpha"]);
    expect(toolNames(r2)).toEqual(["alpha_tool", "beta_tool"]);
    expect(r2.failedServers).toEqual([]);
  });

  test("found gone after a healthy run longer than the interval: reconnected at once", async () => {
    const bot = botWith(["alpha"]);
    await loadToolsForBot(bot);
    clock += 60 * 60_000;
    connected.delete("alpha");
    const r = await loadToolsForBot(bot);
    expect(connects).toEqual(["alpha", "alpha"]);
    expect(toolNames(r)).toEqual(["alpha_tool"]);
  });

  test("a failed reconnect drops its tools and names it in the notice", async () => {
    const bot = botWith(["alpha", "beta"]);
    await loadToolsForBot(bot);
    connected.delete("alpha");
    failing.add("alpha");
    clock += 5 * 60_000;
    const r = await loadToolsForBot(bot);
    expect(connects).toEqual(["alpha", "beta", "alpha"]);
    expect(toolNames(r)).toEqual(["beta_tool"]);
    expect(r.failedServers).toEqual(["alpha"]);
  });

  describe("with a real child that exits right after tools/list", () => {
    afterEach(() => disconnectAll());

    test("is spawned once in four turns, and turns 2-4 carry the notice and none of its tools", async () => {
      __testing.setConnect(connectToServer);
      __testing.setIsConnected(isConnected);
      __testing.setClock(() => Date.now());
      const dir = testTempDirSync(join(tmpdir(), "muninn-oc-tools-oneshot-"));
      const spawns = join(dir, "spawns");
      writeFileSync(spawns, "");
      writeFileSync(join(dir, "oneshot.ts"), ONESHOT_SERVER);
      writeFileSync(join(dir, ".mcp.json"), JSON.stringify({
        mcpServers: { o: { command: process.execPath, args: [join(dir, "oneshot.ts")], env: { SPAWNS: spawns } } },
      }));
      const bot = { name: `tools-oneshot-${crypto.randomUUID()}`, dir, connector: "openai-compat" } as BotConfig;
      const later: Awaited<ReturnType<typeof loadToolsForBot>>[] = [];
      for (let i = 0; i < 4; i++) {
        const r = await loadToolsForBot(bot);
        if (i > 0) later.push(r);
        await Bun.sleep(300);
      }
      expect(readFileSync(spawns, "utf8").trim().split("\n")).toHaveLength(1);
      for (const r of later) {
        expect(r.failedServers).toEqual(["o"]);
        expect(r.openaiTools).toEqual([]);
      }
    }, 20_000);
  });
});

/** An MCP stdio server that answers `initialize` and `tools/list`, then exits. */
const ONESHOT_SERVER = `
import { appendFileSync } from "node:fs";
appendFileSync(process.env.SPAWNS, process.pid + "\\n");
let buf = "";
process.stdin.on("data", (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.method === "initialize") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "o", version: "1" } } }) + "\\n");
    } else if (m.method === "tools/list") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "ping", inputSchema: { type: "object" } }] } }) + "\\n", () => process.exit(0));
    }
  }
});
`;

describe("the default connection check", () => {
  // Every test in this file swaps the check, and `__testing.reset()` restores the
  // real one, so only a fresh module shows the default it was loaded with.
  test("a fresh module reports a server whose connect never held a connection as failed", () => {
    const dir = testTempDirSync(join(tmpdir(), "muninn-oc-tools-default-"));
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { s: { command: "unused" } } }));
    const script = [
      `import { loadToolsForBot, __testing } from ${JSON.stringify(join(import.meta.dir, "openai-compat-tools.ts"))};`,
      `__testing.setConnect(async () => ({ tools: [{ name: "s_tool", inputSchema: { type: "object" } }] }));`,
      `const r = await loadToolsForBot({ name: "default-check", dir: ${JSON.stringify(dir)} });`,
      `console.log(JSON.stringify(r.failedServers));`,
    ].join("\n");
    const p = Bun.spawnSync([process.execPath, "-e", script], { cwd: join(import.meta.dir, "../../.."), stderr: "pipe" });
    expect(p.exitCode).toBe(0);
    expect(p.stdout.toString().trim().split("\n").at(-1)).toBe('["s"]');
  }, 20_000);
});

describe("retryFailedServersNow while a refresh is in flight", () => {
  /** `slow` hangs until released, then fails; once `fixed`, it connects. */
  let fixed = false;
  let gate: Promise<void>;
  let release!: () => void;
  const newGate = () => { gate = new Promise<void>((r) => { release = r; }); };
  beforeEach(() => {
    fixed = false;
    newGate();
    __testing.setConnect(async (_bot, server) => {
      connects.push(server);
      if (!fixed) {
        await gate;
        throw new Error("MCP connect timed out");
      }
      connected.add(server);
      return { tools: [{ name: `${server}_tool`, inputSchema: { type: "object" } }] };
    });
  });
  const inFlight = async (n: number) => {
    while (connects.length < n) await Bun.sleep(1);
  };

  test("on the bot's first load: the next turn connects the fixed server", async () => {
    const bot = botWith(["slow"]);
    const turn = loadToolsForBot(bot);
    await inFlight(1);
    retryFailedServersNow(bot.name); // operator fixed it and clicked refresh
    fixed = true;
    release();
    expect((await turn).failedServers).toEqual(["slow"]);
    clock += 60_000;
    const r = await loadToolsForBot(bot);
    expect(connects).toEqual(["slow", "slow"]);
    expect(toolNames(r)).toEqual(["slow_tool"]);
  });

  test("during a retry of a cached failure: the in-flight failure does not restart the interval", async () => {
    const bot = botWith(["slow", "ok"]);
    const first = loadToolsForBot(bot);
    await inFlight(2);
    release();
    await first; // both failed
    newGate();
    clock += 5 * 60_000;
    const turn = loadToolsForBot(bot);
    await inFlight(4);
    retryFailedServersNow(bot.name);
    fixed = true;
    release();
    expect((await turn).failedServers).toEqual(["slow", "ok"]);
    clock += 60_000;
    const r = await loadToolsForBot(bot);
    expect(connects).toHaveLength(6);
    expect(toolNames(r)).toEqual(["slow_tool", "ok_tool"]);
    expect(r.failedServers).toEqual([]);
  });

  test("also makes a loaded server whose connection is gone due at once", async () => {
    fixed = true;
    const bot = botWith(["alpha"]);
    await loadToolsForBot(bot);
    connected.delete("alpha");
    expect(retryFailedServersNow(bot.name)).toEqual(["alpha"]);
    const r = await loadToolsForBot(bot);
    expect(connects).toEqual(["alpha", "alpha"]);
    expect(toolNames(r)).toEqual(["alpha_tool"]);
  });

  test("a failure in a refresh that started after the retry restarts the interval as usual", async () => {
    failing.add("slow");
    __testing.setConnect(async (_bot, server) => {
      connects.push(server);
      throw new Error("Connection closed");
    });
    const bot = botWith(["slow"]);
    await loadToolsForBot(bot);
    retryFailedServersNow(bot.name);
    await loadToolsForBot(bot); // due at once: spawned, fails again
    clock += 60_000;
    await loadToolsForBot(bot);
    expect(connects).toEqual(["slow", "slow"]);
  });
});

describe("loadToolsForBot — a server removed from .mcp.json", () => {
  test("a removed failed server that comes back is connected at once, not after the interval", async () => {
    failing.add("bad");
    const bot = botWith(["a", "b", "bad"]);
    const mcp = (names: string[]) =>
      writeFileSync(join(bot.dir, ".mcp.json"), JSON.stringify({ mcpServers: Object.fromEntries(names.map((n) => [n, { command: "x" }])) }));
    await loadToolsForBot(bot);
    clock += 5 * 60_000;
    await loadToolsForBot(bot); // "bad" fails again: held until +10 min
    mcp(["a", "b"]);
    clock += 60_000;
    connected.delete("a"); // loaded 6 min ago and gone: due, so the config is read again
    expect((await loadToolsForBot(bot)).failedServers).toEqual([]);
    failing.clear();
    mcp(["a", "b", "bad"]);
    clock += 60_000;
    connected.delete("b");
    const r = await loadToolsForBot(bot);
    expect(connects.filter((n) => n === "bad")).toHaveLength(3);
    expect(r.failedServers).toEqual([]);
    expect(toolNames(r)).toEqual(["a_tool", "b_tool", "bad_tool"]);
  });

  describe("with real children", () => {
    afterEach(() => disconnectAll());

    test("its child is closed at the next refresh of a config that parses", async () => {
      __testing.setConnect(connectToServer);
      __testing.setIsConnected(isConnected);
      const dir = testTempDirSync(join(tmpdir(), "muninn-oc-tools-prune-"));
      const mcp = (sub: string) => JSON.stringify(Bun.resolveSync(`@modelcontextprotocol/sdk/${sub}`, import.meta.dir));
      const pidFile = join(dir, "old.pid");
      writeFileSync(join(dir, "server.ts"), [
        `import { writeFileSync } from "node:fs";`,
        `import { McpServer } from ${mcp("server/mcp.js")};`,
        `import { StdioServerTransport } from ${mcp("server/stdio.js")};`,
        `if (process.env.PID_FILE) writeFileSync(process.env.PID_FILE, String(process.pid));`,
        `const s = new McpServer({ name: "t", version: "1" });`,
        `s.tool("ping", async () => ({ content: [{ type: "text", text: "pong" }] }));`,
        `await s.connect(new StdioServerTransport());`,
      ].join("\n"));
      const old = { command: process.execPath, args: [join(dir, "server.ts")], env: { PID_FILE: pidFile } };
      const bad = { command: join(dir, "no-such-binary") };
      writeFileSync(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { old, bad } }));
      const bot = { name: `tools-prune-${crypto.randomUUID()}`, dir, connector: "openai-compat" } as BotConfig;

      const first = await loadToolsForBot(bot);
      expect(first.failedServers).toEqual(["bad"]);
      expect(isConnected(bot.name, "old")).toBe(true);
      const pid = Number(readFileSync(pidFile, "utf8"));
      expect(alive(pid)).toBe(true);

      writeFileSync(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { bad } }));
      clock += 5 * 60_000; // "bad" is due: the config is read again
      const r = await loadToolsForBot(bot);
      expect(r.failedServers).toEqual(["bad"]);
      expect(toolNames(r)).toEqual([]);
      const deadline = Date.now() + 5000;
      while ((isConnected(bot.name, "old") || alive(pid)) && Date.now() < deadline) await Bun.sleep(50);
      expect(isConnected(bot.name, "old")).toBe(false);
      expect(alive(pid)).toBe(false);
    }, 20_000);
  });
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("the model-visible notice", () => {
  test("no failed server: the messages are exactly the system prompt and the user prompt", () => {
    expect(failedServersNotice([])).toBeNull();
    expect(buildInitialMessages("hei", "du er en assistent", [])).toEqual([
      { role: "system", content: "du er en assistent" },
      { role: "user", content: "hei" },
    ]);
    expect(buildInitialMessages("hei", undefined, [])).toEqual([{ role: "user", content: "hei" }]);
  });

  test("a failed server appends a notice naming it to the system message", () => {
    const [system, user] = buildInitialMessages("hei", "du er en assistent", ["wiki-sok"]);
    expect(system!.role).toBe("system");
    const content = system!.content ?? "";
    expect(content.startsWith("du er en assistent\n\n[Tool status] ")).toBe(true);
    expect(content).toContain('"wiki-sok" failed to load');
    expect(content).toContain("Do not call, imitate or invent");
    expect(user).toEqual({ role: "user", content: "hei" });
  });

  test("with no system prompt the notice is the system message; several servers are all named", () => {
    const [system] = buildInitialMessages("hei", undefined, ["a", "b"]);
    expect(system).toEqual({ role: "system", content: failedServersNotice(["a", "b"])! });
    expect(system!.content).toContain('The tool servers "a", "b" failed to load, so their tools are');
  });
});
