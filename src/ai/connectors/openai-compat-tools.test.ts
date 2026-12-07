import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { configure, reset as resetLogging, type LogRecord } from "@logtape/logtape";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadToolsForBot, failedServersNotice, parseFailedRetryMs, retryFailedServersNow, sanitizeToolSchema, __testing } from "./openai-compat-tools.ts";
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
});

/** A zod-derived MCP tool schema, the shape yggdrasil's `tools/list` returns. */
function zodSchema(): Record<string, unknown> {
  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    type: "object",
    additionalProperties: false,
    properties: {
      repo: { type: "string", description: "Repo name" },
      opts: { type: "object", additionalProperties: false, $schema: "x", properties: { depth: { type: "number" } } },
      kinds: { type: "array", items: { $schema: "x", type: "string", enum: ["a", "b"] } },
      pair: { type: "array", items: [{ $schema: "x", type: "string" }, { type: "number", additionalProperties: true }] },
      either: { anyOf: [{ $schema: "x", type: "string" }, { type: "null" }] },
      one: { oneOf: [{ $schema: "x", type: "string" }] },
      all: { allOf: [{ $schema: "x", type: "string" }] },
      $schema: { type: "string", description: "a parameter that happens to be called $schema" },
    },
    $defs: { Node: { $schema: "x", type: "object" } },
    required: ["repo"],
  };
}

describe("sanitizeToolSchema", () => {
  const s = sanitizeToolSchema(zodSchema()) as any;

  test("drops $schema and additionalProperties at the top level", () => {
    expect(s.$schema).toBeUndefined();
    expect(s.additionalProperties).toBeUndefined();
    expect(s.type).toBe("object");
    expect(s.required).toEqual(["repo"]);
  });

  test("drops them in nested properties", () => {
    expect(s.properties.opts.$schema).toBeUndefined();
    expect(s.properties.opts.additionalProperties).toBeUndefined();
    expect(s.properties.opts.properties.depth).toEqual({ type: "number" });
  });

  test("drops them under items, as one schema or a tuple", () => {
    expect(s.properties.kinds.items).toEqual({ type: "string", enum: ["a", "b"] });
    expect(s.properties.pair.items).toEqual([{ type: "string" }, { type: "number" }]);
  });

  test("drops them under anyOf, oneOf, allOf and $defs", () => {
    expect(s.properties.either.anyOf).toEqual([{ type: "string" }, { type: "null" }]);
    expect(s.properties.one.oneOf).toEqual([{ type: "string" }]);
    expect(s.properties.all.allOf).toEqual([{ type: "string" }]);
    expect(s.$defs.Node).toEqual({ type: "object" });
  });

  test("keeps a parameter named $schema: properties keys are names, not keywords", () => {
    expect(s.properties.$schema).toEqual({ type: "string", description: "a parameter that happens to be called $schema" });
  });

  test("leaves the input untouched", () => {
    const input = zodSchema();
    sanitizeToolSchema(input);
    expect(input).toEqual(zodSchema());
  });
});

describe("sanitizeToolSchema — every subschema position", () => {
  const bad = () => ({ $schema: "x", additionalProperties: false, type: "string" });
  const clean = { type: "string" };

  test.each([
    ["not"], ["if"], ["then"], ["else"], ["contains"], ["propertyNames"], ["additionalItems"],
    ["unevaluatedItems"], ["unevaluatedProperties"], ["contentSchema"],
  ])("single subschema under %s", (key) => {
    expect(sanitizeToolSchema({ [key]: bad() })).toEqual({ [key]: clean });
  });

  test.each([["prefixItems"], ["anyOf"], ["oneOf"], ["allOf"], ["items"]])("subschema list under %s", (key) => {
    expect(sanitizeToolSchema({ [key]: [bad(), bad()] })).toEqual({ [key]: [clean, clean] });
  });

  test.each([["patternProperties"], ["dependentSchemas"], ["$defs"], ["definitions"], ["dependencies"]])(
    "subschema map under %s",
    (key) => {
      expect(sanitizeToolSchema({ [key]: { a: bad(), $schema: bad() } })).toEqual({ [key]: { a: clean, $schema: clean } });
    },
  );

  test("dependencies keeps a property-name array as it is", () => {
    expect(sanitizeToolSchema({ dependencies: { a: ["b"] } })).toEqual({ dependencies: { a: ["b"] } });
  });

  test("nested positions compose: not → if → then → prefixItems", () => {
    const s = sanitizeToolSchema({ not: { if: bad(), then: { prefixItems: [bad()] } } });
    expect(s).toEqual({ not: { if: clean, then: { prefixItems: [clean] } } });
  });
});

describe("sanitizeToolSchema — $ref targets survive", () => {
  test.each([["$defs"], ["definitions"]])("#/%s/X still points at a kept, sanitized X", (key) => {
    const s = sanitizeToolSchema({
      $schema: "x",
      type: "object",
      properties: { node: { $ref: `#/${key}/X` } },
      [key]: { X: { $schema: "x", type: "object", additionalProperties: false, properties: { id: { type: "string" } } } },
    }) as any;
    const ref: string = s.properties.node.$ref;
    expect(ref).toBe(`#/${key}/X`);
    const [, section, name] = ref.split("/");
    expect(s[section!][name!]).toEqual({ type: "object", properties: { id: { type: "string" } } });
  });
});

describe("sanitizeToolSchema — empty properties", () => {
  test("drops an empty properties object at the top level and in a nested object", () => {
    const s = sanitizeToolSchema({
      type: "object",
      properties: { meta: { type: "object", properties: {}, description: "free-form" } },
    });
    expect(s).toEqual({ type: "object", properties: { meta: { type: "object", description: "free-form" } } });
    expect(sanitizeToolSchema({ type: "object", properties: {} })).toEqual({ type: "object" });
  });

  test("keeps a parameter named properties whose schema is empty", () => {
    expect(sanitizeToolSchema({ type: "object", properties: { properties: {} } }))
      .toEqual({ type: "object", properties: { properties: {} } });
  });
});

describe("loadToolsForBot — schemas sent to the model", () => {
  test("no tool's parameters carry $schema, and the cached tool keeps it", async () => {
    const inputSchema = zodSchema();
    __testing.setConnect(async (_bot, server) => {
      connected.add(server);
      return { tools: [{ name: `${server}_tool`, inputSchema }] };
    });
    const r = await loadToolsForBot(botWith(["yggdrasil"]));
    const sent = JSON.stringify(r.openaiTools);
    expect(r.openaiTools).toHaveLength(1);
    expect(sent).not.toContain('"$schema":"');
    expect(sent).not.toContain("additionalProperties");
    expect(r.openaiTools[0]!.function.parameters!.required).toEqual(["repo"]);
    expect(inputSchema.$schema).toBe("http://json-schema.org/draft-07/schema#");
  });

  test("a no-argument tool is sent without parameters; a tool with arguments keeps them", async () => {
    __testing.setConnect(async (_bot, server) => {
      connected.add(server);
      return {
        tools: [
          { name: "list_repos", inputSchema: { $schema: "x", type: "object", properties: {}, additionalProperties: false } },
          { name: "list_repos_req", inputSchema: { type: "object", properties: {}, required: [], description: "none" } },
          { name: "search", inputSchema: { type: "object", properties: { q: { type: "string" } } } },
          { name: "open_ended", inputSchema: { type: "object", properties: {}, patternProperties: { "^x": { type: "string" } } } },
        ],
      };
    });
    const r = await loadToolsForBot(botWith(["yggdrasil"]));
    const byName = Object.fromEntries(r.openaiTools.map((t) => [t.function.name, t.function]));
    expect(byName.list_repos).toEqual({ name: "list_repos", description: undefined });
    expect("parameters" in byName.list_repos!).toBe(false);
    expect("parameters" in byName.list_repos_req!).toBe(false);
    expect(byName.search!.parameters).toEqual({ type: "object", properties: { q: { type: "string" } } });
    expect(byName.open_ended!.parameters).toEqual({ type: "object", patternProperties: { "^x": { type: "string" } } });
  });
});

describe("loadToolsForBot — which tools count as taking no arguments", () => {
  /** The function definition sent for one tool with this input schema. */
  async function sentFor(inputSchema: Record<string, unknown>) {
    __testing.setConnect(async (_bot, server) => {
      connected.add(server);
      return { tools: [{ name: "t", inputSchema }] };
    });
    const r = await loadToolsForBot(botWith(["yggdrasil"]));
    return r.openaiTools[0]!.function;
  }

  test("a record or passthrough tool keeps parameters, sent as a bare object", async () => {
    expect((await sentFor({ type: "object", additionalProperties: { type: "number" } })).parameters)
      .toEqual({ type: "object" });
    expect((await sentFor({ type: "object", additionalProperties: true })).parameters)
      .toEqual({ type: "object" });
  });

  test("a non-empty required keeps parameters, even with no properties", async () => {
    expect((await sentFor({ type: "object", required: ["x"] })).parameters)
      .toEqual({ type: "object", required: ["x"] });
  });

  test("a top-level type other than object keeps parameters", async () => {
    expect((await sentFor({ type: "string" })).parameters).toEqual({ type: "string" });
  });

  test("title and other annotations do not count as arguments", async () => {
    expect("parameters" in await sentFor({ type: "object", title: "T", properties: {} })).toBe(false);
    for (const [k, v] of [["default", {}], ["$comment", "c"], ["examples", [{}]], ["nullable", false]] as const) {
      expect("parameters" in await sentFor({ type: "object", properties: {}, [k]: v })).toBe(false);
    }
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

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
