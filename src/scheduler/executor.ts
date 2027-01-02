import { getDb } from "../db/client.ts";
import { getLog } from "../logging.ts";
import { pickPrimaryModel } from "../ai/result-parser.ts";
import { StreamParser, type StreamProgressCallback } from "../ai/stream-parser.ts";
import { answerStop, type AnswerStop } from "../ai/answer-stop.ts";
import { resolveAgentCwd } from "../ai/agent-cwd.ts";
import { assertHaikuCliAvailable, type HaikuCliFallback } from "../ai/haiku-cli-unavailable.ts";
import { buildInlineMcpConfig, gmailServerKeys, loadRawMcpServers, mergedBotSettings, unreadableBotConfigs } from "../ai/mcp-config-utils.ts";
import { attachToolSpans } from "../core/tool-spans.ts";
import type { ClaudeResult, ToolCall } from "../types.ts";
import type { Tracer } from "../tracing/index.ts";
import { ModelTimeoutError } from "../ai/connectors/openai-compat-errors.ts";
import { endGroupOnAbort } from "../utils/run-proc.ts";
import { loggedError } from "../observability/logged-error.ts";

const log = getLog("scheduler", "executor");

export interface HaikuResult {
  result: string;
  inputTokens: number;
  outputTokens: number;
  model: string;
  /**
   * The backend that ACTUALLY produced this result — `"cli"` for every
   * `spawnHaiku` path (including the router's error/no-auth fallback to CLI),
   * `"anthropic"`/`"copilot"`/`"vertex"` for the non-CLI backends. Lets a traced caller
   * stamp the honest backend on its span (the router resolves cli/anthropic/
   * copilot but callers otherwise couldn't tell which one ran, so router-backed
   * spans rendered blank-backend rows). Typed inline (not `HaikuBackend` from
   * `../ai/haiku-direct.ts`) to avoid an import cycle — that module imports this.
   */
  backend?: "cli" | "anthropic" | "copilot" | "vertex";
  /**
   * Tool calls the run made.
   *
   * ⚠️ `undefined` vs `[]` is load-bearing on the **`spawnHaiku` (CLI) path only**:
   * there, `[]` means "the stream parser saw the whole run and it called nothing"
   * and `undefined` means "the parser never saw the run" (`parseLegacyHaikuOutput`).
   * The email watcher's Gmail liveness predicate depends on that distinction.
   *
   * It does NOT hold for `HaikuResult`s from the ROUTER: `callHaikuDirect` /
   * `callHaikuViaCopilot` (`src/ai/haiku-direct.ts`) never set this field, so on the
   * non-CLI backends `undefined` just means "not the CLI". Any future
   * tool-liveness check routed through `callHaikuWithFallback` would be silently
   * 100% inert there — and would pass its unit tests, since mocks return `undefined`
   * too. Check `backend === "cli"` before reading this as evidence of anything.
   */
  toolCalls?: ToolCall[];
  /** Number of assistant turns (from the CLI result event). Undefined for direct-SDK backends. */
  numTurns?: number;
  /** Total cost in USD (from the CLI result event). Undefined for direct-SDK backends. */
  costUsd?: number;
  /**
   * Whether the answer came to its own end or was cut at the token limit. Every backend sets it. On the CLI
   * `cut` means that `result` holds only the last piece; an answer it gave up throws (`endedCut`).
   */
  stop?: AnswerStop;
}

/**
 * Optional telemetry seams threaded into a `spawnHaiku` call so a Haiku-driven
 * agent (the email/x/anthropic watchers) surfaces its tool use like the chat
 * connector does:
 *  - `onProgress` fills the `/agents` Running card's tool mini-log live.
 *  - `tracer` receives tool child spans (under its root span) so the traces
 *    waterfall + `getToolUsageStats` pick them up.
 *  - `captureToolOutputs` mirrors `config.tracingCaptureToolOutputs`.
 * All optional — a `spawnHaiku` call with none behaves exactly as before.
 */
export interface HaikuTelemetry {
  onProgress?: StreamProgressCallback;
  tracer?: Tracer;
  captureToolOutputs?: boolean;
  /**
   * Fired once per `spawnHaiku` call with the run's final token usage. A checker
   * that makes MULTIPLE spawnHaiku calls (x/anthropic gate + digest) sums across
   * invocations here so the runner can stamp the total onto the `watcher:<type>`
   * span + the `/agents` Running card. Optional — absent for a `spawnHaiku` call
   * outside the watcher runner.
   */
  onUsage?: (usage: HaikuUsage) => void;
  /**
   * Fired once when a `spawnHaiku` call FAILS (timeout, nonzero exit, stream/parse
   * error) — the counterpart to `onUsage`, which only fires on success. Lets the
   * watcher runner distinguish "made no model call" from "attempted a model call
   * that failed" on the `watcher:<type>` span (checkers swallow gate/digest errors,
   * so the span otherwise finishes `ok` with no telemetry either way). Fired
   * BEFORE the error is rethrown; the throw is still the caller's to handle.
   */
  onModelError?: (message: string) => void;
}

/** Final token usage for one Haiku call, delivered to {@link HaikuTelemetry.onUsage}. */
export interface HaikuUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  numTurns?: number;
  costUsd?: number;
}

/** What a Haiku spawn may call: nothing, or the email watcher's read-only Gmail. */
export type HaikuToolSurface = "none" | "gmail-read";

export const HAIKU_TIMEOUT_MS = 60_000;

export const DEFAULT_MODEL = "claude-haiku-5-5";

/**
 * Output ceiling for a router one-shot on the non-CLI backends (the CLI has no
 * such knob). The decomposer / memory / goal / schedule extractors all emit
 * small JSON blobs and the two prose paths a short paragraph — 4096 is
 * comfortable headroom without inviting runaway outputs. Thinking counts inside it, so
 * a caller that asks for a long list passes its own `maxTokens` (and `timeoutMs`).
 *
 * Here rather than in `haiku-direct.ts` because BOTH the router and the Vertex
 * backend need it, and the Vertex backend is imported BY the router: a constant
 * exported from the router and read by its own import would be an import cycle
 * for a number.
 */
export const HAIKU_DEFAULT_MAX_TOKENS = 4096;

/**
 * Parse Haiku stdout as JSON, throwing a descriptive error (including a stdout
 * preview) on failure. Mirrors the email watcher's slice(0,300) preview so an
 * unparseable Haiku response surfaces a useful message instead of a bare
 * "Watcher failed" (the X watcher at watchers/x.ts still uses a bare JSON.parse).
 */
export function parseHaikuJson(stdout: string): any {
  try {
    return JSON.parse(stdout);
  } catch (err) {
    throw new Error(
      `Failed to parse Haiku JSON output: ${err instanceof Error ? err.message : String(err)} — stdout: ${stdout.slice(0, 300)}`,
    );
  }
}

export interface SpawnHaikuOptions extends HaikuTelemetry {
  source: string;
  entrypoint?: string;
  /**
   * Bot folder this call needs TOOLS from. Its `.mcp.json`'s Gmail server is
   * passed as `--mcp-config`, and the Gmail reads its `.claude/settings*.json`
   * allow (minus what they deny) as a filtered `--settings` — it is NOT the
   * process cwd.
   *
   * Callers used to hand `bots/<name>/` in as the cwd, which bought THREE things
   * from the CLI implicitly: MCP server discovery, tool permissions, and the bot's
   * CLAUDE.md persona. It also bought a fourth nobody wanted — the CLI walks parent
   * dirs for CLAUDE.md, and bot folders live INSIDE the checkout, so every call
   * also loaded muninn's ~39 KB CLAUDE.md + CLAUDE.local.md (measured 33 900
   * cache_creation tokens on a real email-watcher-shaped run, $0.070/call) and
   * filed its transcript into the developer's own project folder. The three wanted
   * things are now requested by name — MCP + permissions via this field, persona
   * via {@link system} — and the spawn runs in the agent home like every other
   * muninn-spawned agent. Same shape, same prompt, measured on the argv this
   * function emitted before the tool fence (all three servers, the bot's full
   * settings): 8 577 cache_creation, $0.0199. Not re-measured on the fenced argv.
   *
   * Read ONLY together with `toolSurface: "gmail-read"` (today: the email
   * watcher). Without that opt-in the spawn is tool-less whatever this says.
   */
  botDir?: string;
  /**
   * The tools this spawn may use. Absent means `"none"`: `--tools ""` and no
   * MCP server, so a prompt carrying third-party text has nothing to call.
   * `"gmail-read"` is the email watcher's surface — see {@link buildHaikuArgs}.
   */
  toolSurface?: HaikuToolSurface;
  botName?: string;
  timeoutMs?: number;
  model?: string;
  /** Max output tokens for every non-CLI backend (anthropic, vertex — where it is
   *  also the ceiling a thinking model's reasoning is spent from). Ignored by the
   *  CLI spawn, which has no such knob. */
  maxTokens?: number;
  /**
   * System prompt (bot persona) — `--system-prompt` on the CLI path, `system` on
   * anthropic, `systemMessage` on copilot, a leading `system` message on vertex.
   * Honored by EVERY backend since the
   * cwd change above: the CLI used to get the persona for free by running inside
   * the bot folder (so passing it here would have double-injected), and it no
   * longer does.
   *
   * Only the prose callers (goal + task reminders) set it. Extraction/JSON callers
   * deliberately do not — their prompts are self-contained format contracts, and
   * they have always run persona-less on the non-CLI backends, so this
   * makes the CLI match rather than diverge.
   */
  system?: string;
  /**
   * Set by the Haiku ROUTER when it fell through to the CLI: which backend it
   * tried and why. Read only by the `nais` refusal, so that a pod's error names
   * the missing credential instead of the missing binary. A direct caller
   * (the watchers) passes nothing.
   */
  cliFallback?: HaikuCliFallback;
  /** Ends the call, on every backend. With it the CLI spawn leads its own
   *  process group, and the call settles only when that is gone. */
  signal?: AbortSignal;
}

/**
 * Every condition warned about below is PERMANENT (a bad path, a broken JSON
 * edit) while the callers are watcher ticks, so an unthrottled warn repeats at
 * tick rate forever. Same shape as `agent-cwd.ts`'s: one warn per distinct
 * value, with a cap, and a clear rather than a stop-admitting rule — a full set
 * that kept warning for every NEW key would reinstate the flood it prevents.
 */
const warnedSpawnPaths = new Set<string>();
const WARNED_SPAWN_MAX = 64;

function warnOnce(key: string, message: string, props: Record<string, unknown>): void {
  if (warnedSpawnPaths.has(key)) return;
  if (warnedSpawnPaths.size >= WARNED_SPAWN_MAX) warnedSpawnPaths.clear();
  warnedSpawnPaths.add(key);
  log.warn(message, props);
}

/** Test seam: the warn set is process-lifetime, which would make the SECOND test
 *  asserting a warn silently pass on zero warns. */
export function _resetSpawnWarningsForTests(): void {
  warnedSpawnPaths.clear();
}

/**
 * The `claude -p` argv for one Haiku spawn. Exported + pure so the flag policy is
 * pinned by a test rather than only by the shape of a live subprocess — the four
 * decisions here (persona delivery, MCP surface, tool permissions, MCP fencing)
 * are each invisible from the outside until a watcher quietly stops working or a
 * bill arrives.
 *
 * It fails closed: without `toolSurface: "gmail-read"` the spawn gets `--tools ""`
 * and no MCP server. The Gmail surface still needs `--settings`: without an allow
 * entry an `mcp__*` call is denied (measured: `list_email_labels` returned "77"
 * with the bot's settings and "Permission needed" without them).
 */
export function buildHaikuArgs(opts: {
  prompt: string;
  model: string;
  system?: string;
  botDir?: string;
  toolSurface?: HaikuToolSurface;
}): string[] {
  // `stream-json` + `--verbose` (required together with `-p`) makes the CLI emit
  // NDJSON tool_use / tool_result events, so `StreamParser` can surface the
  // agent's tool calls — the same wire format the chat connector consumes. A
  // missing final `result` event (a known CLI bug) drops us to the legacy
  // single-JSON parse, mirroring src/ai/executor.ts.
  const args = [
    "claude",
    "-p",
    opts.prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--model",
    opts.model,
  ];

  // The persona the bot-dir cwd used to supply implicitly via CLAUDE.md.
  if (opts.system) args.push("--system-prompt", opts.system);

  const gmail = opts.toolSurface === "gmail-read" && opts.botDir ? gmailReadSurface(opts.botDir) : null;
  if (opts.toolSurface === "gmail-read" && !opts.botDir) {
    warnOnce("gmail-read:no-botDir",
      "toolSurface \"gmail-read\" without a botDir — this spawn runs with NO tools, and a Gmail check " +
        "answers from nothing.",
      {});
  }

  if (!gmail) {
    // Fail closed: no built-in tool and no MCP server. `--strict-mcp-config` with
    // no `--mcp-config` also keeps the developer's `~/.claude.json` servers out.
    args.push("--tools", "", "--strict-mcp-config");
    return args;
  }

  // The email surface. Gmail's server runs through an unpinned `npx -y`, so it can
  // gain tools; `dontAsk` denies every tool the filtered settings do not allow,
  // instead of handing it to the user-scope `defaultMode: auto` classifier. The
  // user-scope allow entries (`Bash`, `Read(...)`, `WebSearch`,
  // `WebFetch(domain:…)`, `mcp__serena__*`) still pre-approve under `dontAsk` —
  // harmless only because `--tools ToolSearch` removes those built-ins and
  // `--strict-mcp-config` keeps other servers off, so the flags ship together. `ToolSearch` stays because the
  // Gmail tools are deferred and load through it.
  args.push("--tools", "ToolSearch", "--permission-mode", "dontAsk", "--settings", gmail.settings);
  // Second line: the write tools known today, removed from the surface outright.
  args.push("--disallowedTools", gmail.disallowed.join(","));
  args.push("--strict-mcp-config");
  // `--mcp-config` is variadic: it stops at the next `-`-prefixed token, so a
  // following FLAG is safe, but a bare positional would be swallowed as a second
  // config. Keeping it last means nobody has to re-derive that.
  args.push("--mcp-config", gmail.mcpConfig);
  return args;
}

/** The read-only Gmail tools the email watcher's spawn may call. */
export const GMAIL_READ_TOOLS = ["search_emails", "read_email", "list_email_labels"] as const;

/**
 * Gmail tools that write, send or delete, as named by
 * `@gongrzhe/server-gmail-autoauth-mcp` today. `--disallowedTools` removes them
 * from the surface; a tool the server adds later is denied by `dontAsk` instead.
 */
export const GMAIL_WRITE_TOOLS = [
  "send_email", "draft_email", "modify_email", "delete_email",
  "batch_modify_emails", "batch_delete_emails",
  "create_label", "update_label", "delete_label", "get_or_create_label",
  "create_filter", "delete_filter", "create_filter_from_template",
  "download_attachment",
] as const;

/**
 * The bot's Gmail servers only (`.mcp.json` keys containing "gmail", the same
 * rule the liveness predicate uses), and settings that allow only the read tools
 * the bot itself allows and does not deny, plus `ToolSearch`, and keep the bot's
 * deny rules for those servers. `null` when the bot has no Gmail
 * server, so the caller falls back to the tool-less spawn.
 */
function gmailReadSurface(botDir: string): { mcpConfig: string; settings: string; disallowed: string[] } | null {
  const keys = gmailServerKeys(loadRawMcpServers(botDir));
  const mcpConfig = keys.length > 0 ? buildInlineMcpConfig(botDir, keys) : null;
  const botSettings = mergedBotSettings(botDir);

  if (!mcpConfig) {
    warnOnce(`mcp:${botDir}`,
      "No Gmail server in a usable .mcp.json under {botDir} — this spawn asked for Gmail and will run with NO " +
        "tools. The email watcher fails such a bot before spawning (missingGmailServerMessage, src/watchers/email.ts).",
      { botDir });
  }
  if (!botSettings) {
    warnOnce(`settings:${botDir}`,
      "No readable .claude/settings.json or settings.local.json under {botDir} — this spawn's Gmail calls " +
        "will be DENIED (the denial is reported to the model, not thrown, so the caller sees an empty result).",
      { botDir });
  }
  // Corruption, reported separately from absence: a broken `settings.json` next to
  // a healthy `settings.local.json` still yields a non-null merge.
  const broken = unreadableBotConfigs(botDir);
  if (broken.length > 0) {
    warnOnce(`broken:${broken.join(",")}`,
      "Unparseable bot config under {botDir}: {files} — it is being IGNORED, so this spawn silently " +
        "loses the MCP servers or tool permissions that file was carrying.",
      { botDir, files: broken.join(", ") });
  }
  if (!mcpConfig) return null;

  const perms = botSettings?.permissions as { allow?: unknown; deny?: unknown } | undefined;
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const botAllow = new Set(list(perms?.allow));
  const botDeny = new Set(list(perms?.deny));
  const covers = (rules: Set<string>, key: string, name: string) =>
    rules.has(name) || rules.has(`mcp__${key}`) || rules.has(`mcp__${key}__*`);
  const allow = ["ToolSearch"];
  for (const key of keys) {
    for (const tool of GMAIL_READ_TOOLS) {
      const name = `mcp__${key}__${tool}`;
      // A bot's deny beats its allow, as it did when the spawn ran in the bot dir.
      if (covers(botAllow, key, name) && !covers(botDeny, key, name)) allow.push(name);
    }
  }
  // Carried too, because deny wins across scopes: a user-scope allow naming the
  // server must not re-grant a read the bot itself denies.
  const deny = [...botDeny].filter((rule) => keys.some((key) => rule === `mcp__${key}` || rule.startsWith(`mcp__${key}__`)));
  const disallowed = keys.flatMap((key) => GMAIL_WRITE_TOOLS.map((tool) => `mcp__${key}__${tool}`));
  return {
    mcpConfig,
    settings: JSON.stringify({ permissions: { allow, ...(deny.length > 0 ? { deny } : {}), defaultMode: "dontAsk" } }),
    disallowed,
  };
}

/**
 * Low-level Haiku spawn: runs Claude Haiku and returns result + token usage.
 * All async Haiku calls should use this to get token tracking.
 *
 * The spawn ALWAYS runs in muninn's agent home ({@link resolveAgentCwd}), never
 * in a bot folder — see {@link SpawnHaikuOptions.botDir} for what replaced the
 * old bot-dir cwd and why.
 */
export async function spawnHaiku(
  prompt: string,
  opts: SpawnHaikuOptions,
): Promise<HaikuResult> {
  const {
    source,
    entrypoint = "jarvis-scheduler",
    botDir,
    toolSurface,
    botName,
    timeoutMs = HAIKU_TIMEOUT_MS,
    model,
    system,
    onProgress,
    tracer,
    captureToolOutputs,
    onUsage,
    onModelError,
    signal,
  } = opts;
  // The ONE door into the Claude CLI, so this is where a profile without one
  // refuses — before the spawn, and for the router and the direct callers
  // alike. See `src/ai/haiku-cli-unavailable.ts`.
  assertHaikuCliAvailable(botName ?? "haiku", opts.cliFallback);

  const effectiveModel = model || DEFAULT_MODEL;
  const wallStart = performance.now();

  signal?.throwIfAborted();
  const proc = Bun.spawn(
    buildHaikuArgs({ prompt, model: effectiveModel, system, botDir, toolSurface }),
    {
      // Always muninn's own agent home: never a bot folder, never the inherited
      // repo root. See SpawnHaikuOptions.botDir.
      cwd: resolveAgentCwd(botName),
      env: {
        ...process.env,
        CLAUDE_CODE_ENTRYPOINT: entrypoint,
      },
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      ...(signal ? { detached: true } : {}),
    },
  );
  const group = signal && endGroupOnAbort(proc.pid, proc.exited, signal);
  const parser = new StreamParser(wallStart, onProgress);

  let timeoutTimer: ReturnType<typeof setTimeout>;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutTimer = setTimeout(() => {
      // ELAPSED, not just the configured budget. A timer set for 60s can fire far
      // later than 60s after it was armed: macOS suspends the process on laptop
      // sleep, and on wake every overdue timer fires at once. Reporting only the
      // configured number made 2026-08-13 16:03 — the machine slept 18s into the
      // run and woke 16.8 min later — indistinguishable in the log from a real 60s
      // timeout, and it cost a diagnosis. The tell was elsewhere (`duration_ms`
      // 20 711 on a "60000ms" timeout, because the monotonic clock does not advance
      // across Darwin sleep); it belongs in the message itself.
      const elapsedMs = Math.round(performance.now() - wallStart);
      log.error("Haiku process timed out after {elapsedMs}ms (budget {timeoutMs}ms) — killing PID {pid}", { botName: botName ?? "haiku", elapsedMs, timeoutMs, pid: proc.pid });
      proc.kill();
      reject(signal ? new ModelTimeoutError(timeoutMs, "Haiku", parser.retriedStatus) : new Error(`Haiku timed out after ${elapsedMs}ms (budget ${timeoutMs}ms)`));
    }, timeoutMs);
  });

  // Drain stderr eagerly so a chatty child can't block on a full stderr pipe
  // while we read stdout.
  const stderrPromise = new Response(proc.stderr).text().catch(() => "");

  const resultPromise = (async (): Promise<HaikuResult> => {
    // Read stdout line-by-line so tool progress callbacks + tool timing are live.
    const { result: streamed, rawLines } = await readAndParseHaikuStream(
      proc.stdout, wallStart, onProgress, botName, parser,
    );
    const exitCode = await proc.exited;
    signal?.throwIfAborted();

    if (exitCode !== 0) {
      const stderr = await stderrPromise;
      throw new Error(`Claude Haiku exited with code ${exitCode}: ${stderr}`);
    }

    const haiku = streamed
      ? claudeResultToHaiku(streamed, effectiveModel)
      // Fallback: stream parser didn't complete (known CLI bug — missing result
      // event, or the CLI degraded to a single legacy JSON blob). Recover the
      // result/tokens from the raw output via the legacy parser.
      : parseLegacyHaikuOutput(rawLines.join("\n"), effectiveModel);

    if (!streamed) {
      log.warn("Haiku stream parser incomplete, falling back to legacy JSON parse ({lineCount} lines)", {
        botName: botName ?? "haiku", lineCount: rawLines.length,
      });
    }

    // Track usage async — don't block the caller. Thread the telemetry Tracer's
    // trace id so the row ties back to the request trace (NULL without telemetry).
    trackUsage(source, haiku.model, haiku.inputTokens, haiku.outputTokens, botName, tracer?.traceId);

    // Hand the final usage to the runner's accumulator so multi-call checkers
    // (x/anthropic) can sum tokens across invocations for the span + Running card.
    onUsage?.({
      model: haiku.model,
      inputTokens: haiku.inputTokens,
      outputTokens: haiku.outputTokens,
      numTurns: haiku.numTurns,
      costUsd: haiku.costUsd,
    });

    // Emit tool child spans under the tracer's root span (the `watcher:<type>`
    // span) so the waterfall + getToolUsageStats pick them up. attachToolSpans'
    // "claude" parent label is absent here, so it falls back to the root span.
    if (tracer && haiku.toolCalls && haiku.toolCalls.length > 0) {
      await attachToolSpans(tracer, haiku.toolCalls, captureToolOutputs ?? false);
    }

    return haiku;
  })();

  try {
    return await Promise.race([resultPromise, timeoutPromise]);
  } catch (err) {
    onModelError?.(err instanceof Error ? err.message : String(err));
    throw err;
  } finally {
    clearTimeout(timeoutTimer!);
    await group?.end();
  }
}

/** Map a StreamParser `ClaudeResult` into a `HaikuResult`. */
export function claudeResultToHaiku(r: ClaudeResult, effectiveModel: string): HaikuResult {
  return {
    result: r.result,
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    model: r.model && r.model !== "unknown" ? r.model : effectiveModel,
    // spawnHaiku unconditionally spawns `claude -p` — the honest backend is CLI.
    backend: "cli",
    // `??  []` is load-bearing, not tidying. StreamParser collapses "the model
    // called no tools" to `undefined` (`toolCalls.length > 0 ? … : undefined`),
    // which is the SAME value `parseLegacyHaikuOutput` leaves behind when the
    // parser couldn't see the run at all. Those two are opposites: one is a
    // complete observation of zero tools, the other is no observation. Callers
    // that treat a tool-less answer as a failure signal (the email watcher's
    // Gmail liveness predicate) need to tell them apart, so the STREAM path
    // always reports a definite list and `undefined` is reserved for the legacy
    // fallback. Every other consumer guards on `.length > 0` and is unaffected.
    toolCalls: r.toolCalls ?? [],
    numTurns: r.numTurns,
    costUsd: r.costUsd,
    // At its token limit the CLI goes on by itself and then reports `end_turn` (2.1.358):
    // that is what a second turn without a tool is.
    stop: r.numTurns > 1 && !r.toolCalls?.length ? "cut" : answerStop(r.stopReason),
  };
}

/**
 * Legacy single-JSON parse — the pre-stream-json extraction, kept as the
 * fallback for the known CLI bug where the final `result` event goes missing
 * (or the CLI degrades to `--output-format json` output). Preserves the CLI-2.x
 * result-as-object normalization the original spawnHaiku carried.
 */
export function parseLegacyHaikuOutput(stdout: string, effectiveModel: string): HaikuResult {
  const parsed = parseHaikuJson(stdout);

  const inputTokens = parsed.usage
    ? (parsed.usage.input_tokens ?? 0)
      + (parsed.usage.cache_creation_input_tokens ?? 0)
      + (parsed.usage.cache_read_input_tokens ?? 0)
    : 0;
  const outputTokens = parsed.usage?.output_tokens ?? 0;
  const model = parsed.modelUsage
    ? pickPrimaryModel(parsed.modelUsage) ?? effectiveModel
    : effectiveModel;

  // Normalize result to string — CLI 2.x may return an object
  let resultText: string;
  if (typeof parsed.result === "string") {
    resultText = parsed.result;
  } else if (parsed.result?.content) {
    // CLI 2.x object format: { content: [{ type: "text", text: "..." }] }
    const textBlock = parsed.result.content.find((b: any) => b.type === "text");
    resultText = textBlock?.text ?? "";
  } else {
    resultText = String(parsed.result ?? "");
  }

  return {
    result: resultText,
    inputTokens,
    outputTokens,
    model,
    // Legacy fallback is still a `claude -p` spawn — CLI backend.
    backend: "cli",
    numTurns: parsed.num_turns ?? 1,
    costUsd: parsed.total_cost_usd ?? parsed.cost_usd ?? 0,
    // More than one turn: tools, or an answer that was cut. This output does not tell which.
    stop: parsed.num_turns > 1 ? "unknown" : answerStop(parsed.stop_reason),
  };
}

interface HaikuStreamResult {
  /** Parsed result when the stream completed with a `result` event, else null. */
  result: ClaudeResult | null;
  rawLines: string[];
}

/**
 * Read Haiku stdout line-by-line, feeding each NDJSON line to a StreamParser for
 * real-time tool progress + timing. Mirrors src/ai/executor.ts'
 * readAndParseIncrementally: a Claude `is_error` result rethrows immediately, any
 * other parse hiccup drops to the legacy fallback (null result + rawLines).
 */
export async function readAndParseHaikuStream(
  stdout: ReadableStream<Uint8Array>,
  referenceTimestamp: number,
  onProgress: StreamProgressCallback | undefined,
  botName: string | undefined,
  parser = new StreamParser(referenceTimestamp, onProgress),
): Promise<HaikuStreamResult> {
  const rawLines: string[] = [];
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let parseError: Error | null = null;

  const feed = (line: string): void => {
    if (!line.trim()) return;
    rawLines.push(line);
    if (parseError) return;
    try {
      parser.parseLine(line, performance.now());
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("Claude error:")) throw e;
      parseError = e instanceof Error ? e : new Error(String(e));
      log.warn("Haiku stream parser failed, will use legacy fallback: {error}", { botName: botName ?? "haiku", error: loggedError(e, String(e)) });
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineIdx: number;
      while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        feed(line);
      }
    }
  } finally {
    reader.releaseLock();
  }

  // Handle remaining buffer (no trailing newline)
  if (buffer.trim()) feed(buffer);

  if (!parseError && parser.complete) {
    return { result: parser.getResult(), rawLines };
  }
  return { result: null, rawLines };
}

export function trackUsage(
  source: string,
  model: string,
  inputTokens: number,
  outputTokens: number,
  botName?: string,
  traceId?: string,
): void {
  if (inputTokens === 0 && outputTokens === 0) return;

  // The whole body, not just the query's promise. `getDb()` THROWS
  // synchronously when the pool was never opened, so the existing `.catch` only
  // ever covered half the ways this can fail — and the uncovered half throws
  // from inside a backend that has already made its model call, discarding a
  // finished answer because a usage row could not be written. Measured through
  // `scripts/smoke-vertex.ts --probe=haiku`, which drives the shipped router
  // without a database: "Database not initialized" surfaced as the ROUTER
  // failing and falling back to the CLI. Telemetry must not be able to do that.
  try {
    const sql = getDb();
    sql`
      INSERT INTO haiku_usage (source, model, input_tokens, output_tokens, bot_name, trace_id)
      VALUES (${source}, ${model}, ${inputTokens}, ${outputTokens}, ${botName ?? null}, ${traceId ?? null})
    `.catch((err) => {
      log.error("Failed to track Haiku usage: {error}", { botName: botName ?? "haiku", error: loggedError(err) });
    });
  } catch (err) {
    log.error("Failed to track Haiku usage: {error}", { botName: botName ?? "haiku", error: loggedError(err) });
  }
}
