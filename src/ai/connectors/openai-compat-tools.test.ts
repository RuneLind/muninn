import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadToolsForBot, failedServersNotice, __testing } from "./openai-compat-tools.ts";
import { buildInitialMessages } from "./openai-compat.ts";
import type { BotConfig } from "../../bots/config.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";

/** Per-server cache of failed MCP loads, driven through an injected clock and
 *  connect function, so no process is spawned and nothing sleeps. */

let clock = 0;
/** Servers that fail when connected; anything else answers with one tool. */
let failing = new Set<string>();
let connects: string[] = [];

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
  __testing.reset();
  __testing.setClock(() => clock);
  __testing.setConnect(async (_bot, server) => {
    connects.push(server);
    if (failing.has(server)) throw new Error("Connection closed");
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
