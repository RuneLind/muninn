import type { BotConfig } from "../../bots/config.ts";
import {
  loadMcpConfig,
  connectToServer,
  type McpServerConfig,
  type ToolInfo,
} from "../mcp-tool-caller.ts";
import { optionalEnvInt } from "../../config.ts";
import { getLog } from "../../logging.ts";

const log = getLog("ai", "openai-compat");

export interface OpenAITool {
  type: "function";
  function: { name: string; description?: string; parameters: Record<string, unknown> };
}

export interface LoadedTools {
  openaiTools: OpenAITool[];
  toolServerMap: Map<string, string>;
  /** Configured `.mcp.json` servers whose tools are NOT in this turn's list:
   *  a fresh failure, or a cached one still inside its retry interval. */
  failedServers: string[];
}

/** How long a server that failed to load stays failed before the next spawn.
 *  A broken config does not heal by itself and a hanging one costs the full
 *  connect timeout (30 s) per attempt; 5 min bounds that to one attempt per
 *  interval while a server that comes back is picked up within minutes. */
const DEFAULT_FAILED_RETRY_MS = 5 * 60_000;

type ServerState =
  | { kind: "loaded"; tools: ToolInfo[] }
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

let now: () => number = () => Date.now();
let connect: ConnectFn = connectToServer;

/** Test hooks: an injectable clock and connect function, and a cache reset. */
export const __testing = {
  setClock(fn: () => number) { now = fn; },
  setConnect(fn: ConnectFn) { connect = fn; },
  reset() {
    botCache.clear();
    refreshing.clear();
    now = () => Date.now();
    connect = connectToServer;
  },
};

function retryMs(): number {
  return optionalEnvInt("MCP_FAILED_SERVER_RETRY_MS", DEFAULT_FAILED_RETRY_MS);
}

function isDue(state: ServerState | undefined): boolean {
  if (!state) return true;
  return state.kind === "failed" && now() - state.failedAt >= retryMs();
}

export async function loadToolsForBot(botConfig: BotConfig): Promise<LoadedTools> {
  const cached = botCache.get(botConfig.name);
  if (!cached || cached.servers.some((s) => isDue(cached.state.get(s)))) {
    let pending = refreshing.get(botConfig.name);
    if (!pending) {
      pending = refresh(botConfig, cached).finally(() => refreshing.delete(botConfig.name));
      refreshing.set(botConfig.name, pending);
    }
    await pending;
  }
  const entry = botCache.get(botConfig.name)!;

  const openaiTools: OpenAITool[] = [];
  const toolServerMap = new Map<string, string>();
  const failedServers: string[] = [];
  for (const name of entry.servers) {
    const state = entry.state.get(name);
    if (state?.kind !== "loaded") {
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

/** Re-read `.mcp.json` and connect every server that is new or due for a
 *  retry; loaded servers keep their cached tools. Reading the config here
 *  rather than once means a fixed `.mcp.json` is picked up at the next retry. */
async function refresh(botConfig: BotConfig, previous: BotEntry | undefined): Promise<void> {
  const mcpConfig = await loadMcpConfig(botConfig.dir);
  const servers = mcpConfig?.mcpServers ?? {};
  const state = previous?.state ?? new Map<string, ServerState>();
  const names = Object.keys(servers);
  await Promise.all(
    names
      .filter((name) => isDue(state.get(name)))
      .map(async (name) => {
        state.set(name, await connectServer(botConfig, name, servers[name]!));
      }),
  );
  botCache.set(botConfig.name, { servers: names, state });
}

async function connectServer(
  botConfig: BotConfig,
  serverName: string,
  serverConfig: McpServerConfig,
): Promise<ServerState> {
  try {
    const { tools } = await connect(botConfig.name, serverName, serverConfig, botConfig.dir);
    log.info("Loaded {count} tools from MCP server {server}", {
      botName: botConfig.name,
      count: tools.length,
      server: serverName,
    });
    return { kind: "loaded", tools };
  } catch (e) {
    log.warn("Failed to connect to MCP server {server}: {error} (next attempt in {retryMs}ms)", {
      botName: botConfig.name,
      server: serverName,
      error: e instanceof Error ? e.message : String(e),
      retryMs: retryMs(),
    });
    return { kind: "failed", failedAt: now() };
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

function mcpToolToOpenAI(tool: ToolInfo): OpenAITool {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  };
}
