/**
 * One MCP connection that opens, does its work and leaves nothing behind: no
 * process, no session. The self-check's two ways to an MCP server use it
 * (`pingMcpServer`, `listServerTools`); a turn's connections are the pool's
 * (`mcp-tool-caller.ts`) and are never touched here.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { ConnectorType } from "../bots/config.ts";
import { runsOn } from "../utils/abort.ts";
import { trackProcessGroup } from "../utils/run-proc.ts";
import { mcpUrl, resolveBotCwd, type RawMcpServerEntry } from "./mcp-config-utils.ts";

/** How long each step of a close waits: the end of stdin, SIGTERM, a late session id, the DELETE. */
const CLOSE_STEP_MS = 2_000;
let closeStepMs = CLOSE_STEP_MS;

type StdioTarget = { command: string; args: string[]; env: Record<string, string>; cwd: string };
/** `orSse`: SSE is tried where HTTP is refused. */
type HttpTarget = { url: URL; sse: boolean; orSse: boolean; headers: Record<string, string> };
export type McpTarget = StdioTarget | HttpTarget;

/** `${NAME}` and `${NAME:-default}`; a name with no value and no default stays as written. */
const fillIn = (text: string) =>
  text.replace(/\$\{([^}:]+)(?::-([^}]*))?\}/g, (all, name: string, fallback?: string) => process.env[name] ?? fallback ?? all);
const fillInAll = (map: Record<string, string> | undefined) =>
  Object.fromEntries(Object.entries(map ?? {}).map(([k, v]) => [k, fillIn(v)]));

const validHeader = (name: string, value: string): boolean => {
  try {
    return !!new Headers([[name, value]]);
  } catch {
    return false;
  }
};

/** `fetch` would quote the whole value, which can hold a key, and so can a name that is not valid: `x-key: <key>`. */
function checkHeaders(headers: Record<string, string>, type: string | undefined): void {
  for (const [name, value] of Object.entries(headers)) {
    if (!validHeader(name, "")) throw new Error(`invalid header name for ${type}`);
    if (!validHeader(name, value)) throw new Error(`invalid header ${name} for ${type}`);
  }
}

/**
 * How a bot's connector reaches a `.mcp.json` entry. The Claude ones (measured
 * with CLI 2.1.353 and the Agent SDK) fill in variables and start every stdio
 * server in the bot folder, and go from HTTP to SSE ({@link refusesHttp}, 2.1.358 and the SDK's 2.1.352);
 * the CLI alone knows `streamable-http`, which the other connectors' own code
 * drops. `openai-compat` sends no headers and speaks Streamable HTTP to `sse`
 * entries too. Throws on an entry with no url or command, or a url or header that is not valid.
 */
export function mcpTarget(raw: RawMcpServerEntry, botDir: string, connector: ConnectorType = "claude-cli"): McpTarget {
  const claude = connector === "claude-cli" || connector === "claude-sdk";
  const entry = claude
    ? { ...raw, url: raw.url && fillIn(raw.url), command: raw.command && fillIn(raw.command), args: raw.args?.map(fillIn), env: fillInAll(raw.env), headers: fillInAll(raw.headers) }
    : raw;
  const http = entry.type === "http" || (connector === "claude-cli" && entry.type === "streamable-http");
  if (http || entry.type === "sse") {
    const bare = connector === "openai-compat";
    const headers = bare ? {} : entry.headers ?? {};
    const url = mcpUrl(entry);
    checkHeaders(headers, entry.type);
    return { url, sse: !http && !bare, orSse: http && claude, headers };
  }
  if (!entry.command) throw new Error("missing command");
  return {
    command: entry.command, args: entry.args ?? [],
    env: { ...process.env, HUGINN_TRACE_DEFAULT: "1", ...entry.env } as Record<string, string>,
    cwd: claude ? botDir : resolveBotCwd(entry.cwd, botDir),
  };
}

/**
 * Linux: whether all that is left of a process group is dead and not collected.
 * In the image muninn is process 1 with no init, and collects no orphans, so
 * such a group answers signals for good.
 */
export function onlyZombies(group: number, proc = "/proc"): boolean {
  let found = false;
  try {
    for (const pid of readdirSync(proc)) {
      if (!/^\d+$/.test(pid)) continue;
      let stat = "";
      try {
        stat = readFileSync(`${proc}/${pid}/stat`, "utf8");
      } catch {
        continue; // it ended meanwhile
      }
      // `pid (name) state parent group …`, and the name may hold anything.
      const [state, , pgrp] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (Number(pgrp) !== group) continue;
      if (state !== "Z" && state !== "X") return false;
      found = true;
    }
  } catch {
    return false; // no /proc here
  }
  return found;
}

async function settledWithin(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work.catch(() => {}), new Promise((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
}

/**
 * The SDK's stdio transport starts the server in muninn's own process group and
 * signals only the direct child, so the server behind `npx`, `uv run` or `sh -c`
 * lives on. This one starts a group and ends all of it.
 */
class GroupStdioTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  private child?: ChildProcess;
  /** The server's process group, until it is known to be empty: its number may then be given to another. */
  private group?: number;
  private untrack = () => {};
  private readonly buffer = new ReadBuffer();

  constructor(private readonly target: StdioTarget) {}

  start(): Promise<void> {
    const { command, args, env, cwd } = this.target;
    const child = spawn(command, args, { env, cwd, stdio: ["pipe", "pipe", "ignore"], detached: true });
    this.child = child;
    this.group = child.pid;
    if (child.pid !== undefined) this.untrack = trackProcessGroup(child.pid);
    child.stdin!.on("error", (err) => this.onerror?.(err));
    child.stdout!.on("data", (chunk: Buffer) => this.read(chunk));
    child.on("exit", () => this.signal(0));
    child.on("close", () => this.onclose?.());
    child.on("error", (err) => this.onerror?.(err));
    return new Promise((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
  }

  private read(chunk: Buffer): void {
    try {
      this.buffer.append(chunk);
    } catch (err) {
      this.onerror?.(err as Error);
      return;
    }
    for (;;) {
      try {
        const message = this.buffer.readMessage();
        if (!message) return;
        this.onmessage?.(message);
      } catch (err) {
        this.onerror?.(err as Error); // a line that is not a message
      }
    }
  }

  async send(message: JSONRPCMessage): Promise<void> {
    this.child!.stdin!.write(serializeMessage(message));
  }

  /** Signal the group (0 only looks). False, and the group forgotten, when nobody alive is left in it. */
  private signal(sig: NodeJS.Signals | 0): boolean {
    if (this.group === undefined) return false;
    try {
      process.kill(-this.group, sig);
      if (!onlyZombies(this.group)) return true;
    } catch (err) {
      // macOS: the last ones are dead and not yet collected, so the number is still taken.
      if ((err as { code?: string }).code === "EPERM") return true;
    }
    this.group = undefined;
    this.untrack();
    return false;
  }

  private async gone(): Promise<boolean> {
    for (const end = performance.now() + closeStepMs; this.signal(0);) {
      if (performance.now() > end) return false;
      await Bun.sleep(20);
    }
    return true;
  }

  /** The end of stdin, then SIGTERM, then SIGKILL, until no process of the group is left. */
  async close(): Promise<void> {
    this.child?.stdin?.end();
    if (await this.gone()) return;
    this.signal("SIGTERM");
    if (await this.gone()) return;
    this.signal("SIGKILL");
    await this.gone();
  }
}

function openTransport(target: McpTarget): Transport {
  if ("command" in target) return new GroupStdioTransport(target);
  const requestInit = { headers: target.headers };
  return target.sse ? new SSEClientTransport(target.url, { requestInit }) : new StreamableHTTPClientTransport(target.url, { requestInit });
}

/** Ends the session with the protocol's DELETE: closing the client only drops the connection. */
async function endSession(target: HttpTarget, transport: StreamableHTTPClientTransport, connected: Promise<void>): Promise<void> {
  // The time ran out before the first answer: wait for it, since it names the session.
  if (!transport.sessionId) await settledWithin(connected, closeStepMs);
  if (!transport.sessionId) return;
  // Not `terminateSession`, which does nothing once the client has closed itself.
  const headers = new Headers(target.headers);
  headers.set("mcp-session-id", transport.sessionId);
  if (transport.protocolVersion) headers.set("mcp-protocol-version", transport.protocolVersion);
  const res = await fetch(target.url, { method: "DELETE", headers, redirect: "manual", signal: AbortSignal.timeout(closeStepMs) });
  await res.body?.cancel();
}

/** The connections open or closing now: what ends each one's work, and its finished close. */
const live = new Map<() => void, Promise<void>>();
let stopping = false;

type Use<T> = (client: Client, limit: (ms: number) => void) => Promise<T>;

/** The answers after which Claude Code tries SSE: every 4xx but these three (21 of the statuses 400 to 503 measured). */
function refusesHttp(err: unknown): boolean {
  const { code } = err as { code?: unknown };
  return typeof code === "number" && code >= 400 && code < 500 && ![401, 403, 429].includes(code);
}

/**
 * Connect, run `use`, close. Rejects when `timeoutMs` has passed; `use` may ask
 * for a new limit from now. `signal` ends it too. The close is not awaited: it
 * can take some seconds, and is noted under `signal` (`runsOn`).
 */
export async function withMcpServer<T>(target: McpTarget, timeoutMs: number, use: Use<T>, signal?: AbortSignal): Promise<T> {
  const start = performance.now();
  let connected = false;
  const used: Use<T> = (client, limit) => {
    connected = true;
    return use(client, limit);
  };
  try {
    return await onConnection(target, timeoutMs, used, signal);
  } catch (err) {
    if (connected || !("url" in target) || !target.orSse || !refusesHttp(err)) throw err;
    const left = Math.round(timeoutMs - (performance.now() - start));
    return await onConnection({ ...target, sse: true }, left, used, signal).catch((sseErr) => {
      throw connected ? sseErr : err;
    });
  }
}

async function onConnection<T>(target: McpTarget, timeoutMs: number, use: Use<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  if (stopping) throw new Error("muninn is shutting down");
  const client = new Client({ name: "muninn-self-check", version: "1.0.0" }, { capabilities: {} });
  const transport = openTransport(target);
  const ended = Promise.withResolvers<never>();
  const closed = Promise.withResolvers<void>();
  const stop = () => ended.reject(new Error("muninn is shutting down"));
  let over = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => ended.reject(new Error(`MCP server timed out after ${ms}ms`)), ms);
  };
  const onAbort = () => ended.reject(signal!.reason);
  signal?.addEventListener("abort", onAbort, { once: true });
  live.set(stop, closed.promise);
  runsOn(signal, closed.promise);
  limit(timeoutMs);
  const connected = client.connect(transport);
  // `endSession` may wait for a connect that came too late: nothing is asked on it.
  const work = connected.then(() => (over ? ended.promise : use(client, limit)));
  work.catch(() => {}); // it rejects again when the close cuts it off
  try {
    return await Promise.race([work, ended.promise]);
  } finally {
    over = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    void (async () => {
      if (transport instanceof StreamableHTTPClientTransport) await endSession(target as HttpTarget, transport, connected).catch(() => {});
      await transport.close().catch(() => {});
      live.delete(stop);
      closed.resolve();
    })();
  }
}

/** For shutdown: ends every connection above, opens no new one, and resolves when they are closed. */
export async function stopMcpShortLived(): Promise<void> {
  stopping = true;
  const closing = [...live.values()];
  for (const stop of live.keys()) stop();
  await Promise.all(closing);
}

/** Test-only: connections may be opened again after a stop, with another close step if given. */
export function __resetMcpShortLivedForTest(stepMs = CLOSE_STEP_MS): void {
  stopping = false;
  closeStepMs = stepMs;
}
