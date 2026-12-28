import { spawn } from "node:child_process";
import { query, type Options, type SDKMessage, type ThinkingConfig } from "@anthropic-ai/claude-agent-sdk";
import type {
  BetaContentBlock,
  BetaTextBlock,
  BetaToolUseBlock,
  BetaToolResultBlockParam,
} from "@anthropic-ai/sdk/resources/beta/messages/messages.mjs";
import { resolveVertexConfig, type Config } from "../../config.ts";
import type { BotConfig } from "../../bots/config.ts";
import type { ClaudeExecResult } from "../executor.ts";
import {
  abbreviateInput,
  claudeOfferedTools,
  formatToolDisplayName,
  isReportIntentTool,
  extractIntentText,
  ofSubagent,
  reportClaudeText,
  RetriedStatus,
  type StreamProgressCallback,
} from "../stream-parser.ts";
import { hasHaikuDirectAuth } from "../haiku-direct.ts";
import type { ToolCall } from "../../types.ts";
import { recordToolSpan } from "./tool-span.ts";
import { parseMcpConfig } from "./claude-sdk-mcp.ts";
import { preflightMcpForRequest } from "../mcp-status.ts";
import { endGroupOnAbort } from "../../utils/run-proc.ts";
import { ModelCallError, ModelTimeoutError } from "./openai-compat-errors.ts";
import { getLog } from "../../logging.ts";
import { currentActiveTurn } from "../../hivemind/active-turn.ts";
import { resolveFencedAgentCwd } from "../agent-cwd.ts";
import {
  fencedCanUseTool,
  fencedDirs,
  fencedSdkSettings,
  fencedSurface,
  fencedTools,
  isReadSearchSurface,
  readSearchPreToolUseHook,
  refuseMcpToolsSurface,
  type FencedToolSurface,
} from "../tool-surface.ts";

const log = getLog("ai", "claude-sdk");

interface PendingTool {
  name: string;
  startMs: number;
  input?: string;
}

/**
 * Map a bot's `thinkingMaxTokens` to the SDK's `thinking` option — the same
 * budget the claude-cli connector passes as `MAX_THINKING_TOKENS`. The SDK hands
 * it to Claude Code, which applies a budget only on models that take one (Haiku
 * 4.5 and older): on an adaptive-thinking model (Opus/Sonnet 4.6+, the 5.5
 * models included) the budget is dropped, and `{type:"disabled"}` is dropped on
 * a model that rejects it. The thinking control there is `effort`, passed below.
 * `undefined` ⇒ leave the SDK default; `0` ⇒ disabled where the model allows it.
 */
export function resolveThinking(maxTokens: number | undefined): ThinkingConfig | undefined {
  if (maxTokens === undefined) return undefined;
  if (maxTokens === 0) return { type: "disabled" };
  return { type: "enabled", budgetTokens: maxTokens };
}

/**
 * The SDK options for a fenced surface (`{ read }` / `{ web }`): the fixed tool
 * list, no MCP server from any source, no settings files, `default` permission
 * mode (`bypassPermissions` never consults `canUseTool`) and a handler that
 * allows Read only under the dirs and the web tools only on `{ web }` (no allow rule, so WebFetch reaches the handler). The cwd
 * is an empty agent home: in `default` mode a Read inside the working dir skips
 * `canUseTool`, so the bot folder as cwd would leave its config readable.
 * `{ readSearch }` adds a PreToolUse hook running the same check as the
 * handler, because a Grep or Glob whose `path` is a working dir skips the
 * handler too, and its pattern could still climb out.
 */
export function fencedSdkOptions(fence: FencedToolSurface): Partial<Options> {
  const settings = fencedSdkSettings();
  const dirs = fencedDirs(fence);
  return {
    cwd: resolveFencedAgentCwd(),
    permissionMode: "default",
    tools: fencedTools(fence),
    mcpServers: {},
    strictMcpConfig: true,
    settingSources: [],
    ...(dirs ? { additionalDirectories: dirs } : {}),
    canUseTool: fencedCanUseTool(fence),
    ...(isReadSearchSurface(fence) ? { hooks: { PreToolUse: [{ hooks: [readSearchPreToolUseHook(fence.readSearch)] }] } } : {}),
    ...(settings ? { settings } : {}),
  };
}

/**
 * Auth check — the Agent SDK reads ANTHROPIC_API_KEY / CLAUDE_CODE_OAUTH_TOKEN
 * from process.env directly (same surface as `haiku-direct.ts`). Throw early so
 * a misconfigured bot fails with a clear message instead of cryptic SDK errors.
 *
 * **There is a third credential and this used to deny it.** On Vertex the SDK
 * needs NEITHER Anthropic variable: it authenticates with Application Default
 * Credentials — a developer's `gcloud auth application-default login`, a
 * workload-identity metadata server in a GCP-hosted deployment. Measured directly (PR 0,
 * `scripts/smoke-vertex.ts` probe C): with both Anthropic names DELETED from the
 * process and `CLAUDE_CODE_USE_VERTEX=1`, the SDK reports `apiKeySource: "none"`,
 * reaches Vertex and comes back with Vertex's own answer. So the old assert was
 * not a safety net over that path — it was a wrong claim about it, throwing
 * before the SDK ever ran on a perfectly valid credential.
 *
 * `resolveVertexConfig()` is the gate rather than a bare env read because it is
 * the SAME parse `loadConfig` uses, and because a half-configured Vertex (the
 * switch on, no `ANTHROPIC_VERTEX_PROJECT_ID`) should fail HERE with the name
 * that is missing, not later inside the SDK. It keys on `CLAUDE_CODE_USE_VERTEX`
 * — the variable the SDK reads — parsed with the SDK's OWN allowlist
 * (`1`/`true`/`yes`/`on`). Same variable is not enough: an earlier draft
 * inverted a denylist instead, so `CLAUDE_CODE_USE_VERTEX=y` was ON here and OFF
 * to the SDK, and this waiver let a first-party turn run with no credential at
 * all. Copying the consumer's allowlist is the only parse that cannot diverge.
 */
export function assertHaveAuth(): void {
  if (hasHaikuDirectAuth()) return;
  if (resolveVertexConfig().enabled) return;
  throw new Error(
    "claude-sdk: no credential — set ANTHROPIC_API_KEY, or CLAUDE_CODE_OAUTH_TOKEN " +
      "(`claude setup-token`), or CLAUDE_CODE_USE_VERTEX=1 with a Vertex project for " +
      "Application Default Credentials",
  );
}

export async function executePrompt(
  prompt: string,
  config: Config,
  botConfig: BotConfig,
  systemPrompt?: string,
  onProgress?: StreamProgressCallback,
): Promise<ClaudeExecResult> {
  // The turn this call belongs to, CAPTURED HERE rather than read at the point
  // of use. This line runs inside the turn's own async chain, so it is exact;
  // a read from inside a tool-result handler is not, on any connector with a
  // shared long-lived transport (see `research/thread-citations.ts`).
  const activeTurn = currentActiveTurn();
  refuseMcpToolsSurface("claude-sdk", botConfig.toolSurface);
  assertHaveAuth();
  const wallStart = performance.now();

  const model = botConfig.model ?? config.claudeModel;
  const timeoutMs = botConfig.timeoutMs ?? config.claudeTimeoutMs;

  const fence = fencedSurface(botConfig.toolSurface);
  // Before the timeout timer: it throws when the agent home is degraded.
  const fencedOptions = fence ? fencedSdkOptions(fence) : undefined;
  const mcpServers = fence || botConfig.toolsDisabled ? {} : parseMcpConfig(botConfig.dir);
  const hasMcp = Object.keys(mcpServers).length > 0;
  const thinking = resolveThinking(botConfig.thinkingMaxTokens);

  if (hasMcp) {
    await preflightMcpForRequest(botConfig, onProgress);
  }

  const toolCalls: ToolCall[] = [];
  const pendingTools = new Map<string, PendingTool>();
  let offeredTools: Set<string> | undefined;

  let resultText = "";
  const retries = new RetriedStatus();
  /** When the time ran out: the run ends some time after that. */
  let retriedStatus: number | undefined;
  /** The SDK's word for the API error it wrote as an assistant message. */
  let errorReason: string | undefined;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalCacheCreationTokens = 0;
  let lastTurnInputTokens = 0;
  let reportedModel = model;
  let numTurns = 1;
  let durationMs = 0;
  let durationApiMs = 0;
  let costUsd = 0;

  const abortController = new AbortController();
  const stop = botConfig.abortSignal;
  stop?.throwIfAborted();
  const onStop = () => abortController.abort();
  stop?.addEventListener("abort", onStop, { once: true });
  /** A run that can be stopped starts Claude Code itself, as a process group it can end. */
  let group: ReturnType<typeof endGroupOnAbort> | undefined;
  const startGroup: Options["spawnClaudeCodeProcess"] = ({ command, args, cwd, env }) => {
    const child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "ignore"], detached: true });
    if (child.pid !== undefined) group = endGroupOnAbort(child.pid, new Promise((resolve) => child.once("exit", resolve)), stop!);
    return child;
  };
  let timedOut = false;
  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    if (stop) retriedStatus = retries.current;
    log.error("Claude Agent SDK timed out after {timeoutMs}ms", {
      botName: botConfig.name,
      timeoutMs,
    });
    abortController.abort();
    // The SDK's own abort waits 2 s before it ends the process.
    void group?.end();
  }, timeoutMs);

  const options: Options = {
    abortController,
    // `argv` is the SDK's default; unsaid beside a spawn of one's own it prints a warning.
    ...(stop ? { spawnClaudeCodeProcess: startGroup, settingsDelivery: "argv" as const } : {}),
    model,
    ...(fencedOptions ?? {
      cwd: botConfig.dir,
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
    }),
    // Stream per-token text deltas to the web chat. Without this the SDK only
    // emits the completed `assistant` message at the end of each turn, so the
    // user waits for the whole response before seeing anything.
    includePartialMessages: true,
    // Without a title the SDK (from 0.3.352 at the latest) sends the prompt in
    // a second model request, only to name a session nobody opens.
    title: `muninn ${botConfig.name}`,
    ...(systemPrompt
      ? { systemPrompt }
      : { systemPrompt: { type: "preset", preset: "claude_code" } }),
    settingSources: [],
    ...(thinking ? { thinking } : {}),
    ...(botConfig.effort ? { effort: botConfig.effort } : {}),
    ...(hasMcp ? { mcpServers } : {}),
    // Under bypassPermissions the SDK's `allowedTools` option only suppresses
    // permission prompts — it cannot restrict the surface ("To restrict which
    // tools are available, use the `tools` option instead", sdk.d.ts). So the
    // allow-list maps to `tools` (the built-in base set; MCP tools are fenced
    // via excludedTools → disallowedTools). Empty/unset ⇒ full surface.
    // toolsDisabled is the one way to say `tools: []` (no built-ins at all);
    // strictMcpConfig keeps a project `.mcp.json` from loading beside it.
    ...(fence
      ? {}
      : botConfig.toolsDisabled
        ? { tools: [], strictMcpConfig: true }
        : botConfig.allowedTools?.length ? { tools: botConfig.allowedTools } : {}),
    ...(botConfig.excludedTools?.length ? { disallowedTools: botConfig.excludedTools } : {}),
    // A tool-less or fenced run carries only the prompt it is given.
    // `settingSources: []` does not stop auto memory: in a bot folder inside a git
    // checkout Claude Code loaded the developer's MEMORY.md for that repo into
    // every walkthrough call (measured 2026-10-22, its transcript's AutoMem
    // attachment), and 3 of 5 English sections came back in Norwegian.
    ...(fence || botConfig.toolsDisabled
      ? { settings: { ...(fencedOptions?.settings as Record<string, unknown> | undefined), autoMemoryEnabled: false } }
      : {}),
  };

  const q = query({ prompt, options });

  try {
    for await (const event of q as AsyncGenerator<SDKMessage, void>) {
      handleEvent(event);
    }
  } catch (err) {
    clearTimeout(timeoutTimer);
    if (timedOut) {
      throw new ModelTimeoutError(timeoutMs, "Claude Agent SDK", retriedStatus);
    }
    throw err;
  } finally {
    stop?.removeEventListener("abort", onStop);
    await group?.end();
  }
  clearTimeout(timeoutTimer);

  const wallClockMs = performance.now() - wallStart;

  return {
    result: resultText,
    costUsd,
    durationMs: durationMs || Math.round(wallClockMs),
    durationApiMs: durationApiMs || Math.round(wallClockMs),
    wallClockMs,
    numTurns,
    model: reportedModel,
    inputTokens: totalInputTokens,
    outputTokens: totalOutputTokens,
    contextTokens: lastTurnInputTokens || undefined,
    cacheReadTokens: totalCacheReadTokens || undefined,
    cacheCreationTokens: totalCacheCreationTokens || undefined,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
  };

  function handleEvent(event: SDKMessage): void {
    retries.read(event);
    if (event.type === "system" && event.subtype === "init") {
      if (event.model) reportedModel = event.model;
      if (Array.isArray(event.tools)) offeredTools = claudeOfferedTools(event.tools);
      return;
    }

    if (event.type === "stream_event") {
      reportClaudeText(event, onProgress);
      return;
    }

    if (event.type === "assistant") {
      if (event.error) errorReason = event.error;
      const msg = event.message;
      if (msg.model) reportedModel = msg.model;
      const usage = msg.usage;
      if (usage) {
        lastTurnInputTokens =
          (usage.input_tokens ?? 0) +
          (usage.cache_creation_input_tokens ?? 0) +
          (usage.cache_read_input_tokens ?? 0);
        onProgress?.({
          type: "usage_progress",
          inputTokens: lastTurnInputTokens,
          outputTokens: totalOutputTokens + (usage.output_tokens ?? 0),
          model: reportedModel,
        });
      }

      const content = msg.content as BetaContentBlock[] | undefined;
      if (!Array.isArray(content)) return;
      reportClaudeText(event, onProgress);

      let hasToolUse = false;
      for (const block of content) {
        if (block.type === "text") {
          // Last assistant text block is the final answer; intermediate ones
          // get overwritten when the next turn produces text after tool calls.
          resultText = (block as BetaTextBlock).text;
        } else if (block.type === "tool_use") {
          const t = block as BetaToolUseBlock;
          hasToolUse = true;
          const displayName = formatToolDisplayName(t.name);
          const input = abbreviateInput(t.input);
          pendingTools.set(t.id, { name: t.name, startMs: performance.now(), input });
          if (isReportIntentTool(t.name)) {
            const intentText = extractIntentText(t.input);
            if (intentText) onProgress?.({ type: "intent", text: intentText });
          }
          onProgress?.({ type: "tool_start", id: t.id, name: t.name, displayName, input, ...ofSubagent(event) });
        }
      }

      if (!hasToolUse && resultText) {
        onProgress?.({ type: "text" });
      }
      return;
    }

    if (event.type === "user") {
      const content = event.message?.content as BetaToolResultBlockParam[] | string | undefined;
      if (!Array.isArray(content)) return;

      for (const block of content) {
        if (block.type !== "tool_result") continue;
        const pending = pendingTools.get(block.tool_use_id);
        if (!pending) continue;

        const rawPayload = block.is_error
          ? { error: block.content ?? "tool execution failed" }
          : block.content;
        const { toolCall, toolEndEvent } = recordToolSpan({
          id: block.tool_use_id,
          name: pending.name,
          input: pending.input,
          rawResult: rawPayload,
          isError: block.is_error === true,
          offered: offeredTools?.has(pending.name),
          startMs: pending.startMs,
          endMs: performance.now(),
          wallStart,
          botName: botConfig.name,
          turn: activeTurn,
        });

        toolCalls.push(toolCall);
        pendingTools.delete(block.tool_use_id);
        onProgress?.(toolEndEvent);
      }
      return;
    }

    if (event.type === "result") {
      if (event.subtype === "success") {
        // An API error ends a run with this subtype too; its text is no answer.
        if (event.is_error) {
          throw new ModelCallError(`Claude Agent SDK error: ${event.result}`, event.api_error_status ?? undefined, errorReason);
        }
        if (typeof event.result === "string") resultText = event.result;
      } else {
        // SDKResultError exposes `errors: string[]` — join for a single
        // throwable message, fall back to the subtype tag if empty.
        const errs = event.errors;
        const msg = errs && errs.length > 0 ? errs.join("; ") : event.subtype;
        throw new ModelCallError(`Claude Agent SDK error: ${msg}`, undefined, errorReason);
      }
      numTurns = event.num_turns ?? numTurns;
      durationMs = event.duration_ms ?? 0;
      durationApiMs = event.duration_api_ms ?? 0;
      costUsd = event.total_cost_usd ?? 0;
      const usage = event.usage;
      if (usage) {
        totalCacheReadTokens = usage.cache_read_input_tokens ?? 0;
        totalCacheCreationTokens = usage.cache_creation_input_tokens ?? 0;
        totalInputTokens =
          (usage.input_tokens ?? 0) + totalCacheCreationTokens + totalCacheReadTokens;
        totalOutputTokens = usage.output_tokens ?? 0;
      }
      return;
    }
  }
}
