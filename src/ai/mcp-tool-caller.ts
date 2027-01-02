import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { join } from "node:path";
import { mcpUrl, resolveBotCwd } from "./mcp-config-utils.ts";
import { mcpTarget, withMcpServer } from "./mcp-short-lived.ts";
import { LOG_CODES, loggedError } from "../observability/logged-error.ts";
import { getLog } from "../logging.ts";

const log = getLog("ai", "mcp");

export interface McpServerConfig {
  type?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
}

interface McpConfig {
  mcpServers: Record<string, McpServerConfig>;
}

interface ActiveConnection {
  client: Client;
  transport: Transport;
  tools: ToolInfo[];
  serverName: string;
  botName: string;
  config: McpServerConfig;
  botDir?: string;
}

export interface ToolInfo {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

const toToolInfo = (t: Awaited<ReturnType<Client["listTools"]>>["tools"][number]): ToolInfo =>
  ({ name: t.name, description: t.description, inputSchema: t.inputSchema as Record<string, unknown> });

const CONNECT_TIMEOUT_MS = 30_000;
const CALL_TIMEOUT_MS = 120_000;

const connections = new Map<string, ActiveConnection>();
/** One in-flight reconnect per key, replacing the dead client `from`. */
const reconnects = new Map<string, { from: Client; promise: Promise<ActiveConnection> }>();
/** Bumped by every disconnect: a reconnect started under an older value must not store its connection. */
const disconnectEpochs = new Map<string, number>();
/** Clients this module closed to replace them: their pending calls may retry on the replacement. */
const replacedClients = new WeakSet<Client>();

/** Marks the MCP SDK's own timeout for the log. A server can answer -32001 for something else; the
 *  SDK's is known by the `timeout` beside it. */
function markTimeout(e: unknown): never {
  const timedOut = e instanceof McpError && e.code === ErrorCode.RequestTimeout && (e.data as { timeout?: unknown } | undefined)?.timeout !== undefined;
  throw timedOut ? Object.assign(e, { [LOG_CODES]: ["timed_out"] }) : e;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(Object.assign(new Error(`${label} timed out after ${ms}ms`), { code: "timed_out" })), ms),
    ),
  ]);
}

function connectionKey(bot: string, server: string): string {
  return `${bot}:${server}`;
}

export async function loadMcpConfig(botDir: string): Promise<McpConfig | null> {
  const configPath = join(botDir, ".mcp.json");
  const file = Bun.file(configPath);
  if (!(await file.exists())) return null;
  try {
    return JSON.parse(await file.text());
  } catch (e) {
    log.error("Failed to parse .mcp.json at {path}: {error}", {
      path: configPath,
      error: loggedError(e, String(e)),
    });
    return null;
  }
}

export async function connectToServer(
  botName: string,
  serverName: string,
  serverConfig: McpServerConfig,
  botDir?: string,
  opts?: { connectTimeoutMs?: number },
): Promise<{ tools: ToolInfo[]; serverInfo?: { name: string; version: string } }> {
  const key = connectionKey(botName, serverName);

  // Reuse existing connection
  const existing = connections.get(key);
  if (existing) {
    return { tools: existing.tools };
  }

  const { conn, serverVersion } = await openConnection(botName, serverName, serverConfig, botDir, opts);
  connections.set(key, conn);
  return {
    tools: conn.tools,
    serverInfo: serverVersion
      ? { name: serverVersion.name, version: serverVersion.version }
      : undefined,
  };
}

/** Connect and list tools without storing the connection. */
async function openConnection(
  botName: string,
  serverName: string,
  serverConfig: McpServerConfig,
  botDir?: string,
  opts?: { connectTimeoutMs?: number },
): Promise<{ conn: ActiveConnection; serverVersion: ReturnType<Client["getServerVersion"]> }> {
  const key = connectionKey(botName, serverName);
  log.info("Connecting to MCP server {server} for bot {bot}", {
    botName,
    server: serverName,
    bot: botName,
  });

  const isRemote = serverConfig.type === "http" || serverConfig.type === "sse";
  let transport: Transport;

  if (isRemote) {
    if (!serverConfig.url) throw new Error(`MCP server ${serverName} has type ${serverConfig.type} but no url`);
    transport = new StreamableHTTPClientTransport(mcpUrl(serverConfig));
  } else {
    if (!serverConfig.command) throw new Error(`MCP server ${serverName} has no command`);
    // botDir is optional in this caller (dashboard MCP debug) — fall back to cwd as-is when absent.
    const cwd = botDir ? resolveBotCwd(serverConfig.cwd, botDir) : serverConfig.cwd;
    transport = new StdioClientTransport({
      command: serverConfig.command,
      args: serverConfig.args,
      env: {
        ...process.env,
        // Huginn MCP adapters embed a search trace when this is set. Non-Huginn
        // servers ignore unknown env vars, so it's safe to set unconditionally.
        HUGINN_TRACE_DEFAULT: "1",
        ...serverConfig.env,
      } as Record<string, string>,
      cwd,
      stderr: "pipe",
    });
  }

  const client = new Client(
    { name: "muninn-mcp-debug", version: "1.0.0" },
    { capabilities: {} },
  );

  // A child that dies, or a dashboard disconnect, closes the transport: drop the
  // entry so `isConnected` says so and the next turn reconnects. Only this
  // client's entry: a newer connection may already hold the key.
  client.onclose = () => {
    if (connections.get(key)?.client === client) connections.delete(key);
  };

  const timeoutMs = opts?.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  let rawTools: Awaited<ReturnType<Client["listTools"]>>["tools"];
  try {
    await withTimeout(client.connect(transport), timeoutMs, "MCP connect");
    ({ tools: rawTools } = await withTimeout(client.listTools(), timeoutMs, "MCP listTools"));
  } catch (e) {
    // A timed-out connect or a failed listTools leaves the child running:
    // close it, or every retry adds another orphan process.
    try {
      await client.close();
    } catch {
      // the child may already be gone
    }
    throw e;
  }
  const tools = rawTools.map(toToolInfo);

  log.info("Connected to {server} — {count} tools available", {
    botName,
    server: serverName,
    count: tools.length,
  });

  return {
    conn: { client, transport, tools, serverName, botName, config: serverConfig, botDir },
    serverVersion: client.getServerVersion(),
  };
}

/** A server's tools, read on a connection of its own that the pool never holds, as `openai-compat` reaches it. */
export async function listServerTools(serverConfig: McpServerConfig, botDir: string, timeoutMs: number, stop?: AbortSignal): Promise<ToolInfo[]> {
  return withMcpServer(mcpTarget(serverConfig, botDir, "openai-compat"), timeoutMs, async (client) =>
    (await client.listTools()).tools.map(toToolInfo), stop);
}

/** Whether a live connection for this bot and server is held. */
export function isConnected(botName: string, serverName: string): boolean {
  return connections.has(connectionKey(botName, serverName));
}

export async function callTool(
  botName: string,
  serverName: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const key = connectionKey(botName, serverName);
  const conn = connections.get(key);
  if (!conn) {
    throw Object.assign(new Error(`Not connected to ${serverName} for bot ${botName}`), { code: "not_connected" });
  }

  log.info("Calling tool {tool} on {server}", {
    botName,
    tool: toolName,
    server: serverName,
  });

  const call = (client: Client) =>
    withTimeout(client.callTool({ name: toolName, arguments: args }), CALL_TIMEOUT_MS, `Tool call ${toolName}`).catch(markTimeout);

  try {
    return await call(conn.client);
  } catch (e) {
    if (!isDeadHttpSession(conn, e) && !wasReplaced(conn, e)) throw e;
    // The server no longer knows our session (a restarted pod), or another call
    // already replaced this client for that reason: retry once on the new session.
    // The call is re-sent, so a tool with side effects may run twice.
    log.warn("MCP session on {server} is gone ({error}), retrying once on a new session", {
      botName,
      server: serverName,
      error: loggedError(e, String(e)),
    });
    const fresh = await reconnect(key, conn);
    return await call(fresh.client);
  }
}

/**
 * Replace `dead` with a new connection to the same server, single-flight per key:
 * concurrent callers whose calls failed on `dead` share one reconnect. The dead
 * entry stays in the map until the new one replaces it, so `isConnected` and new
 * calls never see a gap, and the dead client is closed only after the swap. A
 * disconnect of the key while the reconnect runs wins: the new client is closed
 * and the callers get an error.
 */
function reconnect(key: string, dead: ActiveConnection): Promise<ActiveConnection> {
  const current = connections.get(key);
  // An http entry leaves the map only through a disconnect: do not bring it back.
  if (!current) return Promise.reject(new Error(`MCP server ${dead.serverName} was disconnected`));
  if (current.client !== dead.client) return Promise.resolve(current);
  const inflight = reconnects.get(key);
  if (inflight?.from === dead.client) return inflight.promise;

  const epoch = disconnectEpochs.get(key) ?? 0;
  const promise = (async () => {
    const { conn: fresh } = await openConnection(dead.botName, dead.serverName, dead.config, dead.botDir);
    const now = connections.get(key);
    const disconnected = (disconnectEpochs.get(key) ?? 0) !== epoch;
    if (disconnected) {
      await closeQuietly(fresh.client);
      throw new Error(`MCP server ${dead.serverName} was disconnected during reconnect`);
    }
    // A connection that replaced the dead one meanwhile wins over ours. No path
    // does that today (only a disconnect empties the key); a guard against a leak.
    const winner = now && now.client !== dead.client ? now : fresh;
    if (winner === fresh) connections.set(key, fresh);
    else await closeQuietly(fresh.client);
    replacedClients.add(dead.client);
    await closeQuietly(dead.client);
    return winner;
  })();
  const entry = { from: dead.client, promise };
  reconnects.set(key, entry);
  const clear = () => {
    if (reconnects.get(key) === entry) reconnects.delete(key);
  };
  promise.then(clear, clear);
  return promise;
}

async function closeQuietly(client: Client): Promise<void> {
  try {
    await client.close();
  } catch {
    // already closed
  }
}

/**
 * The server no longer holds our session: a POST answered 404, or 400 with a
 * session-gone body — JSON-RPC -32001 "Session not found" (SDK servers), or the
 * "Server not initialized" a fresh SDK transport without session routing answers.
 * Other 400s (parse error, batch size, protocol version) come from a live session.
 * Only `type: "http"` servers.
 */
function isDeadHttpSession(conn: ActiveConnection, e: unknown): boolean {
  if (conn.config.type !== "http" || !(e instanceof StreamableHTTPError)) return false;
  if (e.code === 404) return true;
  return e.code === 400 && /"code"\s*:\s*-32001\b|Session not found|Server not initialized/.test(e.message);
}

/** A call cut off because another call's reconnect closed this client on purpose. */
function wasReplaced(conn: ActiveConnection, e: unknown): boolean {
  return replacedClients.has(conn.client) && e instanceof McpError && e.code === ErrorCode.ConnectionClosed;
}

export async function disconnectServer(botName: string, serverName: string): Promise<void> {
  const key = connectionKey(botName, serverName);
  disconnectEpochs.set(key, (disconnectEpochs.get(key) ?? 0) + 1);
  const conn = connections.get(key);
  if (!conn) return;

  log.info("Disconnecting from {server}", { botName, server: serverName });

  // Drop the entry before awaiting close: a stdio close can take up to 4 s, and
  // a connect for the same key meanwhile must spawn fresh, not reuse the dying client.
  connections.delete(key);
  try {
    await conn.client.close();
  } catch (e) {
    log.warn("Error closing MCP client for {server}: {error}", {
      server: serverName,
      error: loggedError(e, String(e)),
    });
  }
}

export async function disconnectAll(): Promise<void> {
  // Bump every epoch and drop every entry before the first close: a stdio close
  // can take up to 4 s, and a reconnect started meanwhile must find no entry to replace.
  for (const key of new Set([...connections.keys(), ...reconnects.keys()])) {
    disconnectEpochs.set(key, (disconnectEpochs.get(key) ?? 0) + 1);
  }
  const closing = [...connections.values()];
  connections.clear();
  for (const conn of closing) await closeQuietly(conn.client);
}
