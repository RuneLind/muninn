import Anthropic from "@anthropic-ai/sdk";
import type { CopilotClient } from "@github/copilot-sdk";
import { getLog } from "../logging.ts";
import {
  DEFAULT_MODEL,
  HAIKU_DEFAULT_MAX_TOKENS,
  HAIKU_TIMEOUT_MS,
  spawnHaiku,
  trackUsage,
  type HaikuResult,
  type SpawnHaikuOptions,
} from "../scheduler/executor.ts";
import type { ConnectorType } from "../bots/config.ts";
import { getRoleOverride } from "../db/role-overrides.ts";
import type { HaikuCliFallback } from "./haiku-cli-unavailable.ts";
import { callHaikuViaVertex, resolveVertexHaikuTarget } from "./haiku-vertex.ts";
import { resolveCopilotModelId } from "./connectors/copilot-model-id.ts";
import { resolveAgentCwd } from "./agent-cwd.ts";
import { ModelTimeoutError } from "./connectors/openai-compat-errors.ts";
import { allEnded, runsOn, untilAborted } from "../utils/abort.ts";
import { showsNothing } from "../bot/telegram-format.ts";
import { withoutProviderText } from "./failure.ts";
import { answerStop } from "./answer-stop.ts";
import { loggedError } from "../observability/logged-error.ts";

// The refusal every path here ends at, re-exported so a caller catching it does
// not have to know that `spawnHaiku` — not this router — is what throws it.
export { HaikuCliUnavailableError } from "./haiku-cli-unavailable.ts";

const log = getLog("ai", "haiku-router");

// Copilot's model registry uses dotted ids ("claude-haiku-4.5") rather than
// Anthropic's full date-suffixed form ("claude-haiku-4-5-20251001"). Verified
// 2026-05-17 via `client.listModels()` — see scripts/smoke-haiku-copilot.ts.
// Sending an unknown id silently substitutes Copilot's default model. ⚠️ On
// 2026-10-07 the catalog listed no Haiku model at all, so this id already falls
// through to that default; left as a follow-up.
const COPILOT_HAIKU_MODEL = "claude-haiku-4.5";

export type HaikuBackend = "cli" | "anthropic" | "copilot" | "vertex";

// A Claude Code OAuth token is served for Claude Haiku 5.5 only when the first
// system block is the Claude Code identity: without it the API answers 429
// (measured 2026-10-07; Haiku 4.5 did not check). An API key needs no block.
const CLAUDE_CODE_IDENTITY = "You are Claude Code, Anthropic's official CLI for Claude.";

// Haiku 5.5 thinks by default at effort `medium`. Measured 2026-10-07 on the
// decomposer prompt: medium 1.5–2.0s with a thinking block, `low` 0.9–1.1s with
// none (Haiku 4.5: 0.9–1.5s). The default Haiku calls are a latency tier, so they
// run at `low`; a caller that names its own model (the Sonnet fact-checks) keeps
// that model's default effort.
const HAIKU_EFFORT = "low";

/** The `system` field for {@link callHaikuDirect}: the caller's persona, with
 *  the Claude Code identity block first when the client authenticates by OAuth. */
function haikuSystemField(
  authSource: "api-key" | "oauth" | null,
  system: string | undefined,
): string | Anthropic.TextBlockParam[] | undefined {
  if (authSource !== "oauth") return system;
  const blocks: Anthropic.TextBlockParam[] = [{ type: "text", text: CLAUDE_CODE_IDENTITY }];
  if (system) blocks.push({ type: "text", text: system });
  return blocks;
}

/**
 * Map a Haiku-router {@link HaikuBackend} to the connector vocabulary the trace
 * read side speaks: `cli` → `"claude-cli"` (spawnHaiku IS the Claude CLI), and
 * `anthropic`/`copilot`/`vertex` pass through unchanged. Stamped as a span's `connector`
 * attr so a claude-cli bot's router-backed rows read `"claude-cli"` — the SAME
 * value the briefing `claude` child + watcher spans stamp — instead of the bare
 * `"cli"`. The /traces walk collapses DISTINCT connector values, so unifying the
 * vocabulary stops a tick that carries both a briefing and a reminder from
 * rendering a spurious "Mixed". Both the waterfall `backendDisplay` and the
 * traces-list `connectorLabel` render `claude-cli` → "Claude Code".
 */
export function backendConnector(backend: HaikuBackend): string {
  return backend === "cli" ? "claude-cli" : backend;
}

export interface HaikuRouterOptions extends SpawnHaikuOptions {
  /** Explicit backend override (top-priority in resolution). */
  backend?: HaikuBackend;
  /** Per-bot override from `BotConfig.haikuBackend`. See `resolveBackend` for priority. */
  haikuBackend?: HaikuBackend;
  /** Bot's main connector — selects the connector-derived fallback. */
  connector?: ConnectorType;
  /**
   * Epoch ms by which the WHOLE call, CLI fallback included, must be done.
   * Without it each attempt gets `timeoutMs`, so a backend attempt plus its
   * CLI fallback can take twice it. With it, a backend attempt gets
   * `min(timeoutMs, half the time left)`, enforced by an abort signal (the
   * Anthropic SDK stops its retries on it) and a race, so a hung backend
   * cannot eat the fallback's half; the CLI then gets `min(timeoutMs, what
   * is left)`, all of it when no backend was tried, and a CLI start past the
   * deadline throws instead.
   */
  deadlineAt?: number;
  /** Under `deadlineAt`, the backend attempt may take all the time left. The
   *  CLI fallback then runs only after a failure that came before that. */
  backendMayUseAll?: boolean;
}

let cachedAnthropic: Anthropic | null = null;
let cachedAuthSource: "api-key" | "oauth" | null = null;

export function isHaikuDirectEnabled(): boolean {
  const flag = process.env.HAIKU_DIRECT_ENABLED;
  return flag === "1" || flag === "true";
}

export function hasHaikuDirectAuth(): boolean {
  return !!(process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_CODE_OAUTH_TOKEN);
}

function parseHaikuBackendValue(raw: string | undefined): HaikuBackend | null {
  const v = raw?.trim().toLowerCase();
  if (v === "cli" || v === "anthropic" || v === "copilot" || v === "vertex") return v;
  return null;
}

function parseHaikuBackendEnv(): HaikuBackend | null {
  return parseHaikuBackendValue(process.env.HAIKU_BACKEND);
}

/** DB override (edited from /models) for the process-wide Haiku backend. Beats
 *  the HAIKU_BACKEND env var; read from the sync in-memory snapshot. */
function parseHaikuBackendOverride(): HaikuBackend | null {
  return parseHaikuBackendValue(getRoleOverride("HAIKU_BACKEND"));
}

export interface BackendResolutionInput {
  backend?: HaikuBackend;
  haikuBackend?: HaikuBackend;
  connector?: ConnectorType;
}

export interface BackendResolution {
  backend: HaikuBackend;
  /** Which precedence rule won — surfaced by the startup diagnostic. */
  reason: string;
}

/** A stable id for each precedence level, for keying + UI mapping. */
export type BackendChainSource =
  | "explicit"
  | "override"
  | "env"
  | "config"
  | "legacy"
  | "connector"
  | "default";

/** One precedence level in the backend-resolution chain. `value` is what the
 *  level contributes (null when the level is inactive/unset/invalid — e.g. an
 *  invalid `HAIKU_BACKEND` env value parses to null and the chain falls through
 *  exactly as the old short-circuit did). Exactly one link has `wins: true`. */
export interface BackendChainLink {
  source: BackendChainSource;
  reason: string;
  value: HaikuBackend | null;
  wins: boolean;
}

/**
 * Non-short-circuiting enumerator over EVERY precedence level (top wins).
 * The single source of truth for backend precedence — `resolveBackendWithReason`
 * (and thus `resolveBackend` + the startup diagnostic + the /models "why" chain)
 * all derive from `chain.find(c => c.wins)`, so the order lives in exactly one
 * place. Levels, top to bottom:
 *   1. explicit opts.backend
 *   2. HAIKU_BACKEND DB override (edited from /models) — hot, beats env
 *   3. HAIKU_BACKEND env (cli|anthropic|copilot|vertex) — debug knob
 *   4. opts.haikuBackend (per-bot config from `BotConfig.haikuBackend`)
 *   5. legacy HAIKU_DIRECT_ENABLED=1 → anthropic
 *   6. opts.connector === "copilot-sdk" → copilot
 *   7. floor → cli (always contributes, so a winner is guaranteed)
 *
 * `vertex` has NO connector-derived level, deliberately. The connector that
 * would imply it is `openai-compat`, which is equally the local-Ollama shape —
 * telling the two apart needs the bot's `baseUrl`, which no caller passes here.
 * Deriving it from the connector alone would send an Ollama bot's extractions to
 * Google. It is reached through the levels above instead, and on the profile
 * that must not leak (`MUNINN_PROFILE=nais`) forgetting to set one is not a
 * silent leak but a refusal: the floor is the Claude CLI, which that image does
 * not ship, and neither of the other two backends has a credential there.
 *
 * Invalid-enum fall-through is preserved by reusing `parseHaikuBackendOverride`
 * / `parseHaikuBackendEnv` (both return null on an unrecognised value).
 */
export function resolveBackendChain(opts: BackendResolutionInput): BackendChainLink[] {
  const links: Array<Omit<BackendChainLink, "wins">> = [
    { source: "explicit", reason: "explicit override", value: opts.backend || null },
    { source: "override", reason: "HAIKU_BACKEND override", value: parseHaikuBackendOverride() },
    { source: "env", reason: "HAIKU_BACKEND env", value: parseHaikuBackendEnv() },
    { source: "config", reason: "bot config haikuBackend", value: opts.haikuBackend || null },
    { source: "legacy", reason: "legacy HAIKU_DIRECT_ENABLED", value: isHaikuDirectEnabled() ? "anthropic" : null },
    { source: "connector", reason: "connector default (copilot-sdk)", value: opts.connector === "copilot-sdk" ? "copilot" : null },
    { source: "default", reason: "default", value: "cli" },
  ];
  const winnerIdx = links.findIndex((l) => l.value != null);
  return links.map((l, i) => ({ ...l, wins: i === winnerIdx }));
}

/**
 * Resolve the effective Haiku backend + the winning precedence rule. Derived
 * from {@link resolveBackendChain} so ordering has one home. The `default` floor
 * always contributes "cli", so a winner is guaranteed.
 */
export function resolveBackendWithReason(opts: BackendResolutionInput): BackendResolution {
  const winner = resolveBackendChain(opts).find((c) => c.wins);
  if (!winner || winner.value == null) return { backend: "cli", reason: "default" };
  return { backend: winner.value, reason: winner.reason };
}

/** Resolve the effective Haiku backend. See {@link resolveBackendWithReason}. */
export function resolveBackend(opts: BackendResolutionInput): HaikuBackend {
  return resolveBackendWithReason(opts).backend;
}

/**
 * Log the effective Haiku backend for each bot at startup. The 6-level
 * precedence is a recurring "why is my bot on the wrong backend?" puzzle —
 * naming the winning rule per bot makes it answerable from the boot log instead
 * of by reverse-engineering the chain.
 */
export function logResolvedHaikuBackends(
  bots: Array<{ name: string; connector?: ConnectorType; haikuBackend?: HaikuBackend }>,
): void {
  for (const bot of bots) {
    const { backend, reason } = resolveBackendWithReason({
      connector: bot.connector,
      haikuBackend: bot.haikuBackend,
    });
    log.info("{botName} Haiku backend: {backend} ({reason})", { botName: bot.name, backend, reason });
  }
}

function buildAnthropic(): { client: Anthropic; authSource: "api-key" | "oauth" } {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (apiKey) {
    return { client: new Anthropic({ apiKey }), authSource: "api-key" };
  }
  const oauth = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  if (oauth) {
    return { client: new Anthropic({ apiKey: null, authToken: oauth }), authSource: "oauth" };
  }
  throw new Error("haiku-router: neither ANTHROPIC_API_KEY nor CLAUDE_CODE_OAUTH_TOKEN is set");
}

// Client cache is process-lifetime — rotating ANTHROPIC_API_KEY /
// CLAUDE_CODE_OAUTH_TOKEN at runtime requires a process restart.
function getAnthropic(): Anthropic {
  if (cachedAnthropic) return cachedAnthropic;
  const { client, authSource } = buildAnthropic();
  cachedAnthropic = client;
  cachedAuthSource = authSource;
  return client;
}

/** Drop the cached Anthropic client so the next call rebuilds it from current
 *  env. Used both by the production 401 recovery path and by tests. */
export function resetAnthropicClient(): void {
  cachedAnthropic = null;
  cachedAuthSource = null;
}

/** @deprecated test-facing alias for {@link resetAnthropicClient}. */
export const _resetClientForTests = resetAnthropicClient;

export function _getAuthSourceForTests(): "api-key" | "oauth" | null {
  return cachedAuthSource;
}

export async function callHaikuDirect(
  prompt: string,
  opts: SpawnHaikuOptions,
): Promise<HaikuResult> {
  const { source, botName, timeoutMs = HAIKU_TIMEOUT_MS, model, maxTokens } = opts;
  const effectiveModel = model || DEFAULT_MODEL;
  const effectiveMaxTokens = maxTokens && maxTokens > 0 ? maxTokens : HAIKU_DEFAULT_MAX_TOKENS;

  const client = getAnthropic();
  // Persona/system prompt for prose paths (goal + task reminders) — the CLI
  // path auto-loads the bot's CLAUDE.md via cwd, so the prose callers pass
  // `system` explicitly to restore that voice on this backend. Absent for
  // extraction/JSON callers (persona is irrelevant there).
  const system = haikuSystemField(cachedAuthSource, opts.system);

  let response;
  try {
    response = await client.messages.create(
      {
        model: effectiveModel,
        max_tokens: effectiveMaxTokens,
        ...(system ? { system } : {}),
        ...(model ? {} : { output_config: { effort: HAIKU_EFFORT } }),
        messages: [{ role: "user", content: prompt }],
      },
      { timeout: timeoutMs, ...(opts.signal ? { signal: opts.signal } : {}) },
    );
  } catch (err) {
    // A rotated/revoked key authenticates the cached client forever otherwise —
    // drop the cache on a 401 so the next call rebuilds from current env.
    if (err instanceof Anthropic.APIError && err.status === 401) {
      log.warn("haiku-router anthropic auth rejected (401), clearing cached client", {
        botName: botName ?? "haiku",
      });
      resetAnthropicClient();
    }
    throw err;
  }

  if (response.stop_reason === "max_tokens") {
    log.warn("haiku-router anthropic response truncated at max_tokens ({maxTokens}) — JSON parse may fail", {
      botName: botName ?? "haiku",
      maxTokens: effectiveMaxTokens,
    });
  }

  const inputTokens = (response.usage.input_tokens ?? 0)
    + (response.usage.cache_creation_input_tokens ?? 0)
    + (response.usage.cache_read_input_tokens ?? 0);
  const outputTokens = response.usage.output_tokens ?? 0;

  let resultText = "";
  for (const block of response.content) {
    if (block.type === "text") {
      resultText += block.text;
    }
  }

  // Thread the telemetry Tracer's trace id so the haiku_usage row ties back to
  // the request trace (NULL without a tracer). Mirrors spawnHaiku's trackUsage
  // call — before this, the anthropic backend (the active HAIKU_DIRECT_ENABLED
  // path) wrote every extractor/decomposer row with a NULL trace_id.
  trackUsage(source, response.model, inputTokens, outputTokens, botName, opts.tracer?.traceId);

  return {
    result: resultText,
    inputTokens,
    outputTokens,
    model: response.model,
    backend: "anthropic",
    stop: answerStop(response.stop_reason),
  };
}

/**
 * An explicit model id in Copilot's dotted catalog form. Copilot serves its
 * default model for an unknown id without an error, so a dash-form
 * `claude-sonnet-5-6` would silently run on another model. Sent as-is when the
 * catalog cannot be listed.
 */
async function copilotCatalogId(cl: CopilotClient, requested: string): Promise<string> {
  try {
    const available = (await cl.listModels()).map((m) => m.id);
    return resolveCopilotModelId(requested, available).id;
  } catch {
    return requested;
  }
}

/**
 * Routes a one-shot Haiku call through the shared CopilotClient singleton.
 * Reuses the same auth surface the bot's main chat uses. Session is lean —
 * no MCP servers, no custom agents — and is deleted in `finally`.
 */
export async function callHaikuViaCopilot(
  prompt: string,
  opts: SpawnHaikuOptions,
): Promise<HaikuResult> {
  // Lazy import: avoids pulling @github/copilot-sdk into bots that never use it.
  const { getCopilotClient, copilotSessionTools } = await import("./connectors/copilot-sdk.ts");
  const { signal } = opts;
  const cl = await untilAborted(getCopilotClient(), signal);
  const model = opts.model ? await copilotCatalogId(cl, opts.model) : COPILOT_HAIKU_MODEL;
  const timeoutMs = opts.timeoutMs ?? HAIKU_TIMEOUT_MS;
  // Tool-less, the way the fenced one-shots are on copilot-sdk: the
  // `builtin:*`/`mcp:*`/`custom:*` exclusions, no MCP server, no custom agent.
  // `copilotSessionTools` reads only `toolsDisabled` and `excludedTools` on that
  // branch, so a stub carries them. The working directory is the agent home, so
  // Copilot never starts in the process cwd (the muninn checkout).
  const workingDirectory = resolveAgentCwd(opts.botName);
  const toolFence = copilotSessionTools({
    name: opts.botName ?? "haiku",
    dir: workingDirectory,
    persona: "",
    telegramAllowedUserIds: [],
    slackAllowedUserIds: [],
    toolsDisabled: true,
  });

  signal?.throwIfAborted();
  const session = await cl.createSession({
    model,
    streaming: false,
    workingDirectory,
    ...toolFence,
    // Persona/system prompt for prose paths — mirrors the chat connector's
    // `systemMessage: { mode: "replace", ... }`. The prose callers (goal + task
    // reminders) pass `system` to restore the bot voice the CLI path gets free
    // via cwd. Absent for extraction/JSON callers ⇒ Copilot's default system.
    ...(opts.system ? { systemMessage: { mode: "replace" as const, content: opts.system } } : {}),
  });

  let inputTokens = 0;
  let outputTokens = 0;
  let reportedModel = model;
  let finishReason: string | undefined;

  const unsubscribe = session.on((event) => {
    if (event.type === "assistant.usage") {
      inputTokens += (event.data.inputTokens ?? 0)
        + (event.data.cacheReadTokens ?? 0)
        + (event.data.cacheWriteTokens ?? 0);
      outputTokens += event.data.outputTokens ?? 0;
      if (event.data.model) reportedModel = event.data.model;
      finishReason = event.data.finishReason;
    }
  });

  const onStop = () => runsOn(signal, session.abort().catch(() => {}));
  signal?.addEventListener("abort", onStop, { once: true });
  try {
    signal?.throwIfAborted();
    const response = await untilAborted(session.sendAndWait({ prompt }, timeoutMs), signal);
    const resultText = response?.data?.content ?? "";
    // The hardcoded COPILOT_HAIKU_MODEL id is what we requested; if Copilot's
    // registry lacks it the request silently runs on Copilot's default. The usage
    // event reports the model actually served — flag a mismatch loudly.
    if (!/haiku/i.test(reportedModel)) {
      log.warn(
        "haiku-router copilot served a non-Haiku model ({model}) — registry id may have changed, extraction is running on the wrong model",
        { botName: opts.botName ?? "haiku", model: reportedModel },
      );
    }
    // Thread the telemetry Tracer's trace id (NULL without a tracer) — same join
    // as callHaikuDirect / spawnHaiku so the copilot backend's rows tie back too.
    trackUsage(opts.source, reportedModel, inputTokens, outputTokens, opts.botName, opts.tracer?.traceId);
    return {
      result: resultText,
      inputTokens,
      outputTokens,
      model: reportedModel,
      backend: "copilot",
      stop: answerStop(finishReason),
    };
  } finally {
    unsubscribe();
    signal?.removeEventListener("abort", onStop);
    // One-shot extraction session — delete permanently (disk state included).
    runsOn(signal, cl.deleteSession(session.sessionId).catch((e: unknown) => {
      // A failed delete leaves the session (and its handler closures) in the
      // singleton client's registry — disconnect releases them, best-effort.
      const released = session.disconnect().catch(() => {});
      log.warn("Failed to delete Copilot Haiku session: {error}", { error: loggedError(e, String(e)) });
      return released;
    }));
  }
}

type HaikuBackendHandler = (prompt: string, opts: HaikuRouterOptions) => Promise<HaikuResult>;

// resolveBackend() picks the key; this maps the non-CLI keys to their
// handler — mirroring resolveConnector()'s registry, so adding a backend is
// additive. The CLI is the universal fallback (not a registry entry) and is
// handled separately below.
const NON_CLI_BACKENDS: Record<Exclude<HaikuBackend, "cli">, HaikuBackendHandler> = {
  anthropic: callHaikuDirect,
  copilot: callHaikuViaCopilot,
  vertex: callHaikuViaVertex,
};

/** The one way to a backend: what it throws is logged by the router and by its
 *  callers, so on `nais` a provider's text stops here. */
async function runBackend(backend: Exclude<HaikuBackend, "cli">, prompt: string, opts: HaikuRouterOptions): Promise<HaikuResult> {
  try {
    return await NON_CLI_BACKENDS[backend](prompt, opts);
  } catch (err) {
    throw withoutProviderText(err, backend);
  }
}

/**
 * Why `backend` cannot run in this process — or null when it can be attempted.
 *
 * The point is to skip the attempt rather than spend one failing call on it, and
 * to hand down a REASON an operator can act on: these are configuration, not
 * outages, so the fallback reason they read (and, on `MUNINN_PROFILE=nais`, the
 * refusal `spawnHaiku` throws) has to say what is wrong.
 *
 * The reason is rendered AS-IS — never a name with a fixed suffix appended. A
 * hardcoded "is not set" is what told an operator whose region was
 * set-but-malformed to go looking for a variable sitting in their `.env`.
 */
function preflightMissing(backend: HaikuBackend): string | null {
  if (backend === "anthropic" && !hasHaikuDirectAuth()) {
    return "no Anthropic auth (ANTHROPIC_API_KEY / CLAUDE_CODE_OAUTH_TOKEN)";
  }
  if (backend === "vertex") {
    const resolved = resolveVertexHaikuTarget();
    if (!resolved.ok) return `no Vertex target: ${resolved.reason}`;
  }
  return null;
}

/** A backend attempt under `deadlineAt`: half the time left at most, aborted
 *  and raced at that point, so the CLI fallback keeps the other half. */
async function backendWithinShare(
  backend: Exclude<HaikuBackend, "cli">,
  prompt: string,
  opts: HaikuRouterOptions,
  deadlineAt: number,
): Promise<HaikuResult> {
  const left = deadlineAt - Date.now();
  const share = Math.min(opts.timeoutMs ?? HAIKU_TIMEOUT_MS, opts.backendMayUseAll ? left : Math.floor(left / 2));
  if (share <= 0) throw new Error(`no time left before the deadline for the ${backend} attempt`);
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const signal = opts.signal ? AbortSignal.any([abort.signal, opts.signal]) : abort.signal;
  const attempt = runBackend(backend, prompt, { ...opts, timeoutMs: share, signal });
  // The race below may leave the attempt running: a Copilot session creation cannot be ended.
  runsOn(opts.signal, attempt.catch(() => {}).then(() => allEnded(signal)));
  try {
    return await Promise.race([
      attempt,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          abort.abort();
          reject(opts.backendMayUseAll
            ? new ModelTimeoutError(share, `The ${backend} backend`)
            : new Error(`${backend} attempt passed its ${share} ms share of the deadline`));
        }, share);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Drop-in replacement for `spawnHaiku` that routes through a backend picked
 * by `resolveBackend()`. Falls back to the CLI subprocess on any error.
 *
 * The returned `HaikuResult.backend` reports the backend that ACTUALLY ran, not
 * the one requested: a NON_CLI handler tags its own result (`"anthropic"`/
 * `"copilot"`/`"vertex"`), and both fallback paths below (no-auth skip, or a thrown
 * NON_CLI handler) return `spawnHaiku`'s result, which is tagged `"cli"`. So a
 * caller can honestly stamp the real backend on its span even after a fallback.
 */
export async function callHaikuWithFallback(
  prompt: string,
  opts: HaikuRouterOptions,
): Promise<HaikuResult> {
  const backend = resolveBackend(opts);
  const botName = opts.botName ?? "haiku";
  opts.signal?.throwIfAborted();
  // WHY this call is about to spawn the CLI — accumulated, not acted on. The
  // refusal itself lives in `spawnHaiku` (one door: the watchers reach it
  // without passing through here), and this is the context
  // that makes its message name the missing CREDENTIAL rather than the missing
  // binary. On the default profile it is read by nothing.
  let cliFallback: HaikuCliFallback | undefined;

  const missingConfig = preflightMissing(backend);
  if (missingConfig) {
    // Unconfigured → skip the attempt entirely rather than failing one call
    // first, and name the variable rather than the symptom.
    cliFallback = { backend, reason: missingConfig };
    log.warn("haiku-router {backend} backend requested but {reason}, falling back to CLI", {
      botName, backend, reason: missingConfig,
    });
  } else if (backend !== "cli") {
    try {
      return opts.deadlineAt === undefined
        ? await runBackend(backend, prompt, opts)
        : await backendWithinShare(backend, prompt, opts, opts.deadlineAt);
    } catch (err) {
      opts.signal?.throwIfAborted();
      if (opts.backendMayUseAll && err instanceof ModelTimeoutError) throw err;
      const message = err instanceof Error ? err.message : String(err);
      cliFallback = { backend, reason: message, cause: err };
      log.warn("haiku-router {backend} failed, falling back to CLI: {error}", { botName, backend, error: loggedError(err, message) });
    }
  }
  let spawnOpts: HaikuRouterOptions = cliFallback ? { ...opts, cliFallback } : opts;
  if (opts.deadlineAt !== undefined) {
    const left = opts.deadlineAt - Date.now();
    if (left <= 0) {
      throw new Error(`haiku-router: deadline passed before the CLI ${cliFallback ? "fallback" : "call"}${cliFallback ? ` (${cliFallback.backend}: ${cliFallback.reason})` : ""}`);
    }
    spawnOpts = { ...spawnOpts, timeoutMs: Math.min(opts.timeoutMs ?? HAIKU_TIMEOUT_MS, left) };
  }
  return spawnHaiku(prompt, spawnOpts);
}

/** Usage/backend for one {@link callHaikuMessageWithFallback} call. `backend` is
 *  the backend that ACTUALLY ran (cli/anthropic/copilot/vertex), which the caller
 *  stamps as the span's `connector` attr — the read side (`connectorLabel`) maps
 *  cli→"Claude Code", anthropic→"Anthropic API", copilot→"Copilot SDK",
 *  vertex→"Vertex AI". */
export interface HaikuMessageUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  backend?: HaikuBackend;
  numTurns?: number;
  costUsd?: number;
}

export interface HaikuMessageResult {
  /** Trimmed model text, or the caller's `fallback` if the whole router chain threw or the answer was blank. */
  text: string;
  /** What the call used, a blank answer's too; `null` when the router threw. */
  usage: HaikuMessageUsage | null;
}

/**
 * Router-backed replacement for the scheduler's old `callHaiku` string-or-fallback
 * wrapper (deleted — this is the only remaining spelling of that contract).
 * Runs a TOOL-LESS Haiku prompt through {@link callHaikuWithFallback} so
 * the backend is picked from the bot's connector/haikuBackend (a claude-sdk /
 * copilot-sdk bot no longer pays a hardcoded `claude -p` cold-start, and an
 * anthropic/copilot Haiku backend actually runs) instead of the old raw
 * `spawnHaiku`, and surfaces the REAL backend + model back to the caller so the
 * trace span stamps the honest connector (not a hardcoded `"claude-cli"`).
 *
 * On ANY error (the router already falls back CLI→…; this catches the case where
 * even the CLI floor throws) it returns the caller's `fallback` text with
 * `usage: null` — byte-identical to that old contract, so the caller's
 * meta stays empty on failure and no connector/model is fabricated. Pass `tracer`
 * to tie the `haiku_usage` row back to the request trace (the backends' own
 * `trackUsage` reads `opts.tracer?.traceId`).
 *
 * A blank answer, one in which Telegram shows nothing, gives the `fallback` too, with its usage: the call was paid.
 */
export async function callHaikuMessageWithFallback(
  prompt: string,
  fallback: string,
  opts: HaikuRouterOptions,
): Promise<HaikuMessageResult> {
  try {
    const haiku = await callHaikuWithFallback(prompt, opts);
    const blank = showsNothing(haiku.result);
    if (blank) log.warn("haiku-router message call gave a blank answer, returning fallback text", { botName: opts.botName ?? "haiku", source: opts.source });
    return {
      text: blank ? fallback : haiku.result.trim(),
      usage: {
        model: haiku.model,
        inputTokens: haiku.inputTokens,
        outputTokens: haiku.outputTokens,
        ...(haiku.backend ? { backend: haiku.backend } : {}),
        ...(haiku.numTurns != null ? { numTurns: haiku.numTurns } : {}),
        ...(haiku.costUsd != null ? { costUsd: haiku.costUsd } : {}),
      },
    };
  } catch (err) {
    log.warn("haiku-router message call failed, returning fallback text: {error}", {
      botName: opts.botName ?? "haiku",
      error: loggedError(err),
    });
    return { text: fallback, usage: null };
  }
}
