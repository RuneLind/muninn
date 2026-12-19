import type { Config } from "../../config.ts";
import type { BotConfig } from "../../bots/config.ts";
import type { ClaudeExecResult } from "../executor.ts";
import type { StreamProgressCallback } from "../stream-parser.ts";
import { abbreviateInput, formatToolDisplayName, isReportIntentTool, extractIntentText } from "../stream-parser.ts";
import type { ToolCall } from "../../types.ts";
import { recordToolSpan } from "./tool-span.ts";
import { callTool } from "../mcp-tool-caller.ts";
import { preflightMcpForRequest } from "../mcp-status.ts";
import { getLog } from "../../logging.ts";
import { doStreamRequest, type StreamResult } from "./openai-compat-stream.ts";
import { loadToolsForBot, failedServersNotice, type OpenAITool } from "./openai-compat-tools.ts";
import { createAuthorizer, requestWithRefresh } from "./openai-compat-auth.ts";
import { optionalEnvInt } from "../../config.ts";
import { currentActiveTurn } from "../../hivemind/active-turn.ts";
import { refuseFencedSurface, refuseMcpToolsSurface } from "../tool-surface.ts";

const log = getLog("ai", "openai-compat");

const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 2000;
const DEFAULT_MAX_TOOL_TURNS = 50;
/** Requests left, the answer included, when the model is told to finish its lookups. */
const WRAP_UP_REQUESTS_LEFT = 5;
/** The whole answer when the last request brought no answer (`model-bench/spec.ts` matches it). */
const EXCEEDED_ANSWER = "(Exceeded maximum tool call turns)";

type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string }; extra_content?: unknown }> }
  | { role: "tool"; tool_call_id: string; content: string };

/** Where and how a bot's requests are sent, for a turn and for the self-check's
 *  one request (`openai-compat-check.ts`). Throws on an endpoint that is missing
 *  or must not be called. */
export function requestSettings(config: Config, botConfig: BotConfig) {
  const baseUrl = botConfig.baseUrl;
  if (!baseUrl) {
    throw new Error(
      `openai-compat connector requires "baseUrl" in config.json for bot "${botConfig.name}"`,
    );
  }
  return {
    model: botConfig.model ?? config.claudeModel,
    url: `${baseUrl.replace(/\/+$/, "")}/chat/completions`,
    // For thinking models (Qwen3 etc.), max_tokens covers both thinking + answer.
    maxTokens: botConfig.thinkingMaxTokens && botConfig.thinkingMaxTokens > 0
      ? botConfig.thinkingMaxTokens
      : 8192,
    maxToolTurns: optionalEnvInt("OPENAI_COMPAT_MAX_TOOL_TURNS", DEFAULT_MAX_TOOL_TURNS),
    // Resolved once per turn (it can refuse the endpoint outright), consulted
    // before every request: a Vertex access token expires inside a long thread.
    authorizer: createAuthorizer(baseUrl, botConfig.name),
  };
}

/** The body of one request. `isLastRequest`: the model may not call a tool. */
export function requestBody(
  { model, maxTokens }: { model: string; maxTokens: number },
  messages: ChatMessage[],
  tools: OpenAITool[],
  isLastRequest: boolean,
): Record<string, unknown> {
  return {
    model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: maxTokens,
    ...(tools.length > 0 ? { tools } : {}),
    ...(isLastRequest ? { tool_choice: "none" } : {}),
  };
}

// ── Main entry point ─────────────────────────────────────────────

export async function executePrompt(
  prompt: string,
  config: Config,
  botConfig: BotConfig,
  systemPrompt?: string,
  onProgress?: StreamProgressCallback,
): Promise<ClaudeExecResult> {
  refuseFencedSurface("openai-compat", botConfig.toolSurface);
  refuseMcpToolsSurface("openai-compat", botConfig.toolSurface);
  // The turn this call belongs to, CAPTURED HERE rather than read at the point
  // of use. This line runs inside the turn's own async chain, so it is exact;
  // a read from inside a tool-result handler is not, on any connector with a
  // shared long-lived transport (see `research/thread-citations.ts`).
  const activeTurn = currentActiveTurn();
  const wallStart = performance.now();
  const timeoutMs = botConfig.timeoutMs ?? config.claudeTimeoutMs;
  const settings = requestSettings(config, botConfig);
  const { model, url, maxToolTurns, authorizer } = settings;

  // Safe to re-send: `doStreamRequest` throws on a non-2xx BEFORE reading the
  // body, so a refused request has emitted no `text_delta` to replay. It nests
  // inside the empty-response retry loop below, so the ceiling on requests per
  // TURN is `MAX_RETRIES + 1` × 2 = 8 — reachable only against a server that
  // both 401s and returns empty streams, which is neither Vertex nor LM Studio.
  const requestWithAuth = (body: Record<string, unknown>): Promise<StreamResult> =>
    requestWithRefresh(authorizer, (headers) =>
      doStreamRequest(url, headers, body, timeoutMs, model, botConfig, onProgress));

  // Pre-flight: warn if a *critical* MCP server is down (cached probe).
  if (!botConfig.toolsDisabled) await preflightMcpForRequest(botConfig, onProgress);

  // Load MCP tools for this bot (cached per bot NAME after first call, so a
  // tool-less call must bypass the cache rather than share its key).
  const { openaiTools, toolServerMap, failedServers } = botConfig.toolsDisabled
    ? { openaiTools: [], toolServerMap: new Map<string, string>(), failedServers: [] }
    : await loadToolsForBot(botConfig);

  const messages = buildInitialMessages(prompt, systemPrompt, failedServers);

  // Tracking
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let lastTurnInputTokens = 0;
  let totalApiMs = 0;
  let reportedModel = model;
  let turnCount = 0;
  const trackedToolCalls: ToolCall[] = [];

  // ── Agent loop: send → tool_calls? → execute → send again ──
  for (let turn = 0; turn < maxToolTurns; turn++) {
    turnCount++;
    // The last request may not call tools, so a long search ends in an answer
    // and not in EXCEEDED_ANSWER. `turn > 0`: a limit of 1 leaves the prompt as it is.
    const requestsLeft = maxToolTurns - turn;
    const isLastRequest = requestsLeft === 1 && openaiTools.length > 0;
    if (turn > 0 && openaiTools.length > 0 && (isLastRequest || requestsLeft === WRAP_UP_REQUESTS_LEFT)) {
      // Its own `user` message: at the end of the last tool result, gemini-4-neon
      // ignored `tool_choice: "none"` and called a tool in 8 of 8 runs (0 of 8 this way).
      messages.push({ role: "user", content: toolLimitNotice(requestsLeft) });
      log.warn("Tool limit near: {left} of {max} requests left", {
        botName: botConfig.name,
        left: requestsLeft,
        max: maxToolTurns,
      });
    }

    const body = requestBody(settings, messages, openaiTools, isLastRequest);

    // Retry loop for empty responses from LM Studio
    let streamResult: StreamResult | null = null;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      streamResult = await requestWithAuth(body);

      const hasContent = streamResult.resultText.trim() || streamResult.toolCalls.length > 0;
      if (hasContent || attempt === MAX_RETRIES) {
        if (attempt > 0 && hasContent) {
          log.info("Succeeded on attempt {attempt}", {
            botName: botConfig.name,
            attempt: attempt + 1,
          });
        }
        break;
      }

      log.warn(
        "Empty response from server (attempt {attempt}/{max}, retrying in {delay}ms)",
        {
          botName: botConfig.name,
          attempt: attempt + 1,
          max: MAX_RETRIES + 1,
          delay: RETRY_DELAY_MS,
        },
      );
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    }

    lastTurnInputTokens = streamResult!.inputTokens;
    totalInputTokens += lastTurnInputTokens;
    totalOutputTokens += streamResult!.outputTokens;
    totalApiMs += streamResult!.apiMs;
    if (streamResult!.reportedModel !== model) {
      reportedModel = streamResult!.reportedModel;
    }
    onProgress?.({
      type: "usage_progress",
      inputTokens: lastTurnInputTokens,
      outputTokens: totalOutputTokens,
      model: reportedModel || undefined,
    });

    // No tool calls → we have the final answer
    if (streamResult!.toolCalls.length === 0) {
      const wallClockMs = performance.now() - wallStart;
      log.info(
        "Completed in {durationMs}ms ({turns} turns, model: {model}, in: {inputTokens}, out: {outputTokens})",
        {
          botName: botConfig.name,
          durationMs: Math.round(wallClockMs),
          turns: turnCount,
          model: reportedModel,
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
        },
      );

      return {
        result: isLastRequest && !streamResult!.resultText.trim() ? EXCEEDED_ANSWER : streamResult!.resultText,
        costUsd: 0,
        durationMs: Math.round(wallClockMs),
        durationApiMs: Math.round(totalApiMs),
        wallClockMs,
        numTurns: turnCount,
        model: reportedModel,
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        contextTokens: lastTurnInputTokens || undefined,
        toolCalls: trackedToolCalls.length > 0 ? trackedToolCalls : undefined,
      };
    }

    // The server ignored `tool_choice`. No request is left to read a result, and
    // text beside a call is narration or reasoning, not an answer.
    if (isLastRequest) break;

    // Model wants to call tools — add assistant message with tool_calls
    messages.push({
      role: "assistant",
      content: streamResult!.resultText || null,
      tool_calls: streamResult!.toolCalls.map((tc) => ({
        id: tc.id,
        type: "function" as const,
        function: { name: tc.name, arguments: tc.arguments },
        ...(tc.extraContent !== undefined ? { extra_content: tc.extraContent } : {}),
      })),
    });

    // Execute each tool call against MCP servers
    for (const tc of streamResult!.toolCalls) {
      const toolStart = performance.now();
      const displayName = formatToolDisplayName(tc.name);
      // Align input abbreviation with the SDK connectors: parse the model's raw
      // arguments string into the object form the SDKs pass, then run the shared
      // `abbreviateInput` (stream-parser.ts — the tool-timing seam). Falls back
      // to the raw string on unparseable args (essentially never — the tool
      // executor JSON-parses the same string below).
      const input = abbreviateInput(safeParseArgs(tc.arguments));

      // Surface report_intent calls as inline intent bubbles in chat, in
      // addition to keeping them as a regular tool span in the waterfall.
      if (isReportIntentTool(tc.name)) {
        const intentText = extractIntentText(tc.arguments);
        if (intentText) onProgress?.({ type: "intent", text: intentText });
      }
      onProgress?.({ type: "tool_start", id: tc.id, name: tc.name, displayName, input });

      let rawResult: unknown;
      try {
        const serverName = toolServerMap.get(tc.name);
        if (!serverName) {
          rawResult = { error: `Unknown tool: ${tc.name}` };
          log.warn("Model called unknown tool {tool}", {
            botName: botConfig.name,
            tool: tc.name,
          });
        } else {
          const args = JSON.parse(tc.arguments);
          rawResult = await callTool(botConfig.name, serverName, tc.name, args);
        }
      } catch (e) {
        rawResult = { error: e instanceof Error ? e.message : String(e) };
        log.warn("Tool call {tool} failed: {error}", {
          botName: botConfig.name,
          tool: tc.name,
          error: e instanceof Error ? e.message : String(e),
        });
      }

      // Shared completion tail — same span shape + tool_end event as the SDK
      // connectors. `cleanedText` loops back into messages.push below (feeding
      // the inner payload, not the full envelope, saves thousands of tokens per
      // tool call on small-context local models like qwen3).
      const { toolCall, toolEndEvent, cleanedText } = recordToolSpan({
        id: tc.id,
        name: tc.name,
        input,
        rawResult,
        startMs: toolStart,
        endMs: performance.now(),
        wallStart,
        botName: botConfig.name,
        turn: activeTurn,
      });
      const toolDurationMs = toolCall.durationMs;

      onProgress?.(toolEndEvent);
      trackedToolCalls.push(toolCall);

      // Add tool result to conversation
      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: cleanedText,
      });

      log.info("Tool {tool} completed in {ms}ms", {
        botName: botConfig.name,
        tool: tc.name,
        ms: toolDurationMs,
      });
    }
  }

  // The last request still brought tool calls.
  log.warn("Exceeded max tool turns ({max})", {
    botName: botConfig.name,
    max: maxToolTurns,
  });
  const wallClockMs = performance.now() - wallStart;
  return {
    result: EXCEEDED_ANSWER,
    costUsd: 0,
    durationMs: Math.round(wallClockMs),
    durationApiMs: Math.round(totalApiMs),
    wallClockMs,
    numTurns: turnCount,
    model: reportedModel,
    inputTokens: totalInputTokens,
    outputTokens: totalOutputTokens,
    contextTokens: lastTurnInputTokens || undefined,
    toolCalls: trackedToolCalls.length > 0 ? trackedToolCalls : undefined,
  };
}

/** The message that tells the model how many requests it has left in this turn. */
export function toolLimitNotice(requestsLeft: number): string {
  const answer = "Answer my original request in the language and format it asks for, " +
    "from what you have found, and say what you did not get to check. Do not mention this message.";
  return requestsLeft <= 1
    ? `[Tool status] The tool limit for this turn is reached, so you cannot call more tools. ${answer}`
    : `[Tool status] You have ${requestsLeft - 1} rounds of tool calls left in this turn. ` +
      `Make only the lookups the answer still needs, then stop. ${answer}`;
}

/**
 * The turn's opening messages. A server in `failedServers` adds a notice to the
 * system message so the model does not call or invent its tools; with none, the
 * array is exactly the system prompt and the user prompt.
 */
export function buildInitialMessages(
  prompt: string,
  systemPrompt: string | undefined,
  failedServers: string[],
): ChatMessage[] {
  const notice = failedServersNotice(failedServers);
  const system = notice ? (systemPrompt ? `${systemPrompt}\n\n${notice}` : notice) : systemPrompt;
  const messages: ChatMessage[] = [];
  if (system) messages.push({ role: "system", content: system });
  messages.push({ role: "user", content: prompt });
  return messages;
}

/**
 * Parse a model's raw tool-arguments JSON string into the object form the SDK
 * connectors hand to `abbreviateInput`. Returns the raw string unchanged if it
 * is not valid JSON, so abbreviation still produces *something* on the rare
 * malformed-args path (the tool executor JSON-parses the same string, so a real
 * tool call practically never reaches here with unparseable args).
 */
function safeParseArgs(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
