import { existsSync } from "node:fs";
import { join } from "node:path";
import type { BotConfig } from "../../bots/config.ts";
import {
  loadMcpConfig,
  connectToServer,
  disconnectServer,
  isConnected as isServerConnected,
  listServerTools,
  type McpServerConfig,
  type ToolInfo,
} from "../mcp-tool-caller.ts";
import { getLog } from "../../logging.ts";
import { loggedError } from "../../observability/logged-error.ts";

const log = getLog("ai", "openai-compat");

export interface OpenAITool {
  type: "function";
  function: { name: string; description?: string; parameters?: Record<string, unknown> };
}

export interface LoadedTools {
  openaiTools: OpenAITool[];
  toolServerMap: Map<string, string>;
  /** Configured `.mcp.json` servers whose tools are NOT in this turn's list:
   *  a fresh failure, or a cached one still inside its retry interval. */
  failedServers: string[];
}

/** How long a failed server stays failed before the next spawn: one 30 s
 *  connect timeout per interval at most. */
const DEFAULT_FAILED_RETRY_MS = 5 * 60_000;
/** Floor for `MCP_FAILED_SERVER_RETRY_MS`: `0` would respawn a failing server
 *  every turn, the storm the interval exists to stop. */
const MIN_FAILED_RETRY_MS = 1000;

/**
 * Per bot and server; the state × event table is in PR #939's body. A server
 * is usable only when `loaded` AND its connection is held: one whose connection
 * is gone counts as failed until `loadedAt` + the retry interval, so a server
 * that dies right after loading is spawned at most once per interval.
 */
type ServerState =
  | { kind: "loaded"; tools: ToolInfo[]; loadedAt: number }
  | { kind: "failed"; failedAt: number };

interface BotEntry {
  /** Server names in `.mcp.json` order, from the last config read. */
  servers: string[];
  state: Map<string, ServerState>;
}

type ConnectFn = (
  botName: string,
  serverName: string,
  serverConfig: McpServerConfig,
  botDir: string,
) => Promise<{ tools: ToolInfo[] }>;

const botCache = new Map<string, BotEntry>();
/** One refresh per bot at a time: a concurrent turn awaits the running one
 *  instead of spawning the same servers again. */
const refreshing = new Map<string, Promise<void>>();
/** Bumped by {@link retryFailedServersNow}. A refresh that started under an
 *  older value writes its failures as due at once, so a retry asked for while a
 *  connect is in flight is not overwritten by that connect's failure. */
const generation = new Map<string, number>();

let now: () => number = () => Date.now();
let connect: ConnectFn = connectToServer;
let isConnected: (botName: string, serverName: string) => boolean = isServerConnected;

/** Test hooks: an injectable clock, connect and connection check, and a reset. */
export const __testing = {
  setClock(fn: () => number) { now = fn; },
  setConnect(fn: ConnectFn) { connect = fn; },
  setIsConnected(fn: (botName: string, serverName: string) => boolean) { isConnected = fn; },
  reset() {
    botCache.clear();
    refreshing.clear();
    generation.clear();
    retryParsed = null;
    now = () => Date.now();
    connect = connectToServer;
    isConnected = isServerConnected;
  },
};

/** Digits only, at least {@link MIN_FAILED_RETRY_MS}; anything else is the
 *  default plus a warning. Never throws: this runs on a turn's failure path. */
export function parseFailedRetryMs(raw: string | undefined): { ms: number; warning: string | null } {
  const value = raw?.trim() ?? "";
  if (!value) return { ms: DEFAULT_FAILED_RETRY_MS, warning: null };
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n)) {
    return {
      ms: DEFAULT_FAILED_RETRY_MS,
      warning: `MCP_FAILED_SERVER_RETRY_MS="${raw}" is not a whole number of milliseconds; using ${DEFAULT_FAILED_RETRY_MS}`,
    };
  }
  if (n < MIN_FAILED_RETRY_MS) {
    return {
      ms: MIN_FAILED_RETRY_MS,
      warning: `MCP_FAILED_SERVER_RETRY_MS="${raw}" is below ${MIN_FAILED_RETRY_MS}; using ${MIN_FAILED_RETRY_MS}`,
    };
  }
  return { ms: n, warning: null };
}

/** Parsed once per distinct env value, so an invalid value warns once. */
let retryParsed: { raw: string | undefined; ms: number } | null = null;

function retryMs(): number {
  const raw = process.env.MCP_FAILED_SERVER_RETRY_MS;
  if (retryParsed && retryParsed.raw === raw) return retryParsed.ms;
  const { ms, warning } = parseFailedRetryMs(raw);
  if (warning) log.warn(warning);
  retryParsed = { raw, ms };
  return ms;
}

/** Its tools can be offered: loaded, and the connection is still held. */
function isUsable(botName: string, serverName: string, state: ServerState | undefined): boolean {
  return state?.kind === "loaded" && isConnected(botName, serverName);
}

/** Never loaded, failed past its interval, or loaded but its connection gone
 *  (child exit, dashboard disconnect) and its last load an interval old. */
function isDue(botName: string, serverName: string, state: ServerState | undefined): boolean {
  if (!state) return true;
  if (isUsable(botName, serverName, state)) return false;
  const since = state.kind === "loaded" ? state.loadedAt : state.failedAt;
  return now() - since >= retryMs();
}

export async function loadToolsForBot(botConfig: BotConfig): Promise<LoadedTools> {
  const cached = botCache.get(botConfig.name);
  if (!cached || cached.servers.some((s) => isDue(botConfig.name, s, cached.state.get(s)))) {
    let pending = refreshing.get(botConfig.name);
    if (!pending) {
      pending = refresh(botConfig, cached).finally(() => refreshing.delete(botConfig.name));
      refreshing.set(botConfig.name, pending);
    }
    await pending;
  }
  return offeredTools(botCache.get(botConfig.name)!, (name, state) => isUsable(botConfig.name, name, state));
}

/** The tool list of a request, in `.mcp.json` order. */
function offeredTools(entry: BotEntry, usable: (serverName: string, state: ServerState | undefined) => boolean): LoadedTools {
  const openaiTools: OpenAITool[] = [];
  const toolServerMap = new Map<string, string>();
  const failedServers: string[] = [];
  for (const name of entry.servers) {
    const state = entry.state.get(name);
    if (state?.kind !== "loaded" || !usable(name, state)) {
      failedServers.push(name);
      continue;
    }
    for (const tool of state.tools) {
      openaiTools.push(mcpToolToOpenAI(tool));
      toolServerMap.set(tool.name, name);
    }
  }
  return { openaiTools, toolServerMap, failedServers };
}

/**
 * The same list for the self-check, which must leave no trace: a server a turn
 * has connected gives its held tools, any other is asked on a connection of its
 * own. Nothing is stored, or a server that is down during a check would be held
 * failed for the next turns too. Null when `.mcp.json` cannot be read; rejects,
 * and logs nothing, once `stop` has aborted.
 */
export async function loadToolsForCheck(botConfig: BotConfig, timeoutMs: number, stop?: AbortSignal): Promise<LoadedTools | null> {
  const { name: botName, dir } = botConfig;
  const cached = botCache.get(botName);
  const held = (name: string) => isUsable(botName, name, cached?.state.get(name));
  if (cached?.servers.every(held)) return offeredTools(cached, held);
  const config = await loadMcpConfig(dir);
  if (!config && existsSync(join(dir, ".mcp.json"))) return null;
  const servers = config?.mcpServers ?? {};
  const entry: BotEntry = { servers: Object.keys(servers), state: new Map() };
  await Promise.all(entry.servers.map(async (name) => {
    if (held(name)) {
      entry.state.set(name, cached!.state.get(name)!);
      return;
    }
    try {
      entry.state.set(name, { kind: "loaded", tools: await listServerTools(servers[name]!, dir, timeoutMs, stop), loadedAt: now() });
    } catch (e) {
      stop?.throwIfAborted();
      log.warn("MCP server {server} gave no tools for the self-check: {error}", { botName, server: name, error: loggedError(e, String(e)) });
    }
  }));
  return offeredTools(entry, () => true);
}

/** Make a bot's unusable servers (failed, or loaded with the connection gone)
 *  due now, so its next turn spawns them instead of waiting out the retry
 *  interval. Also wins over a refresh in flight, the bot's first load included.
 *  For the MCP status refresh and the dashboard connect, which can show a
 *  server healthy while the bot still holds it failed. Returns the servers it
 *  cleared from the cache. */
export function retryFailedServersNow(botName: string): string[] {
  generation.set(botName, (generation.get(botName) ?? 0) + 1);
  const entry = botCache.get(botName);
  if (!entry) return [];
  const cleared: string[] = [];
  for (const [name, state] of entry.state) {
    if (isUsable(botName, name, state)) continue;
    entry.state.delete(name);
    cleared.push(name);
  }
  return cleared;
}

/** Re-read `.mcp.json` and connect every server that is new or due; loaded
 *  servers keep their cached tools. Reading the config here rather than once
 *  means a fixed `.mcp.json` is picked up at the next retry. */
async function refresh(botConfig: BotConfig, previous: BotEntry | undefined): Promise<void> {
  const startGeneration = generation.get(botConfig.name) ?? 0;
  // A retry asked for since this refresh started makes its failures due at once.
  const failedNow = (): ServerState => ({
    kind: "failed",
    failedAt: (generation.get(botConfig.name) ?? 0) === startGeneration ? now() : Number.NEGATIVE_INFINITY,
  });
  const mcpConfig = await loadMcpConfig(botConfig.dir);
  const state = previous?.state ?? new Map<string, ServerState>();
  if (!mcpConfig && previous && previous.servers.length > 0) {
    // A missing or half-written `.mcp.json` must not wipe a known server list:
    // keep it, and fail only the due servers, so they stay in the notice and
    // the config is read again at their next retry.
    const due = previous.servers.filter((name) => isDue(botConfig.name, name, state.get(name)));
    log.warn("Could not read .mcp.json; keeping the last server list, {servers} stay failed (next attempt in {retryMs}ms)", {
      botName: botConfig.name,
      servers: due.join(", "),
      retryMs: retryMs(),
    });
    for (const name of due) state.set(name, failedNow());
    return;
  }
  const servers = mcpConfig?.mcpServers ?? {};
  const names = Object.keys(servers);
  // A server gone from a config that parsed: drop its state and close its
  // child, or a removed or renamed server keeps a process for the life of muninn.
  for (const name of new Set([...(previous?.servers ?? []), ...state.keys()])) {
    if (name in servers) continue;
    state.delete(name);
    disconnectServer(botConfig.name, name).catch((e) => {
      log.warn("Failed to disconnect removed MCP server {server}: {error}", {
        botName: botConfig.name,
        server: name,
        error: loggedError(e),
      });
    });
  }
  await Promise.all(
    names
      .filter((name) => isDue(botConfig.name, name, state.get(name)))
      .map(async (name) => {
        state.set(name, (await connectServer(botConfig, name, servers[name]!)) ?? failedNow());
      }),
  );
  botCache.set(botConfig.name, { servers: names, state });
}

async function connectServer(
  botConfig: BotConfig,
  serverName: string,
  serverConfig: McpServerConfig,
): Promise<ServerState | null> {
  try {
    const { tools } = await connect(botConfig.name, serverName, serverConfig, botConfig.dir);
    log.info("Loaded {count} tools from MCP server {server}", {
      botName: botConfig.name,
      count: tools.length,
      server: serverName,
    });
    return { kind: "loaded", tools, loadedAt: now() };
  } catch (e) {
    log.warn("Failed to connect to MCP server {server}: {error} (next attempt in {retryMs}ms)", {
      botName: botConfig.name,
      server: serverName,
      error: loggedError(e),
      retryMs: retryMs(),
    });
    return null;
  }
}

/**
 * The line appended to the system message when configured tool servers did not
 * load. Without it the model sees only a shorter tool list, and Gemini 2.5 Flash
 * called, printed or invented the missing tools in 2 of 3 measured runs.
 */
export function failedServersNotice(failedServers: string[]): string | null {
  if (failedServers.length === 0) return null;
  const names = failedServers.map((s) => `"${s}"`).join(", ");
  const subject = failedServers.length === 1
    ? `The tool server ${names} failed to load, so its tools are`
    : `The tool servers ${names} failed to load, so their tools are`;
  return `[Tool status] ${subject} unavailable in this turn. ` +
    "Do not call, imitate or invent those tools or their results: write no tool-call text " +
    "and no made-up search results, pages or links. If the user's request needs them, " +
    "tell the user that this capability is unavailable right now.";
}

/** Keywords dropped from every schema node. Vertex's OpenAI-compatible endpoint
 *  takes `parameters` in its OpenAPI subset (type, nullable, required, format,
 *  description, properties, items, enum, anyOf, $ref, $defs; "Remaining
 *  attributes are not supported"), and zod-derived MCP schemas carry these two. */
const UNSUPPORTED_SCHEMA_KEYS = new Set(["$schema", "additionalProperties"]);
/** Keywords whose value maps names to subschemas (`dependencies` values may
 *  also be string arrays, which pass through). */
const SCHEMA_MAP_KEYS = new Set([
  "properties", "patternProperties", "$defs", "definitions", "dependentSchemas", "dependencies",
]);
/** Keywords whose value is one subschema. */
const SCHEMA_ONE_KEYS = new Set([
  "not", "if", "then", "else", "contains", "propertyNames", "additionalItems",
  "unevaluatedItems", "unevaluatedProperties", "contentSchema",
]);
/** Keywords whose value is a list of subschemas; `items` may be either form. */
const SCHEMA_LIST_KEYS = new Set(["anyOf", "oneOf", "allOf", "prefixItems"]);

/** A copy of a JSON schema without {@link UNSUPPORTED_SCHEMA_KEYS} in any
 *  subschema, and without an empty `properties` (Gemini has refused OBJECT
 *  types with empty properties); the input is not touched. Map keys under
 *  `properties`, `$defs` and the like are names, so a parameter called
 *  `$schema` survives and `$ref` targets still resolve. */
export function sanitizeToolSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (UNSUPPORTED_SCHEMA_KEYS.has(key)) continue;
    if (key === "properties" && isObject(value) && Object.keys(value).length === 0) continue;
    if (SCHEMA_MAP_KEYS.has(key) && isObject(value)) {
      out[key] = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitizeAny(v)]));
    } else if (SCHEMA_LIST_KEYS.has(key) || SCHEMA_ONE_KEYS.has(key) || key === "items") {
      out[key] = sanitizeAny(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function sanitizeAny(v: unknown): unknown {
  if (Array.isArray(v)) return v.map((x) => (isObject(x) ? sanitizeToolSchema(x) : x));
  return isObject(v) ? sanitizeToolSchema(v) : v;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Top-level keywords that describe a schema without admitting any argument. */
const ANNOTATION_KEYS = new Set([
  "title", "description", "default", "examples", "$comment", "$schema", "$id",
  "deprecated", "readOnly", "writeOnly", "nullable",
]);

/** True for a schema that admits no arguments, decided on the schema as the
 *  server sent it: `type: "object"`, empty `properties`/`patternProperties`/
 *  `required`, `additionalProperties: false`, and annotations. An open
 *  `additionalProperties` (true or a schema) takes arguments, though sanitizing
 *  strips it. */
function isNoArgSchema(s: Record<string, unknown>): boolean {
  return Object.entries(s).every(([k, v]) =>
    ANNOTATION_KEYS.has(k) ||
    (k === "type" && v === "object") ||
    ((k === "properties" || k === "patternProperties") && isObject(v) && Object.keys(v).length === 0) ||
    (k === "required" && Array.isArray(v) && v.length === 0) ||
    (k === "additionalProperties" && v === false));
}

/** A no-argument tool is sent without `parameters`: OpenAI's chat API reads an
 *  omitted `parameters` as an empty parameter list, and Gemini's OpenAI-compatible
 *  endpoint has refused `{type: "object", properties: {}}`. A free-form tool
 *  (`additionalProperties` open) keeps `parameters: {type: "object"}`, which
 *  Gemini may refuse too; no live tool has that shape. */
function mcpToolToOpenAI(tool: ToolInfo): OpenAITool {
  const noArgs = isNoArgSchema(tool.inputSchema);
  const parameters = sanitizeToolSchema(tool.inputSchema);
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      ...(noArgs ? {} : { parameters }),
    },
  };
}
