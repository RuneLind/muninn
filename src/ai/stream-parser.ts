import type { ClaudeResult, ToolCall } from "../types.ts";
import { ModelCallError } from "./connectors/openai-compat-errors.ts";
import { truncateOutput } from "./truncate-output.ts";
import { recoverOversizedClaudeCliToolResult } from "./huginn-trace.ts";
import { processMcpToolResult, fetchHuginnTrace } from "./huginn-trace-pointer.ts";
import { captureKnowledgeToolCitations } from "../research/thread-citations.ts";
import { currentActiveTurn, type ActiveTurnBinding } from "../hivemind/active-turn.ts";

/**
 * Parses NDJSON lines from Claude CLI `--output-format stream-json`.
 *
 * Extracts: final text result, usage/cost, model, tool calls with timing.
 *
 * Expected event flow (without --include-partial-messages):
 *   system    → session init
 *   assistant → content blocks (text + tool_use)
 *   user      → tool_result blocks
 *   assistant → next turn text
 *   result    → final summary
 *
 * Tool timing is computed from timestamps recorded when lines are parsed.
 * For accurate timing, feed lines as they arrive (not all at once after process exits).
 */

/**
 * `id` on the two tool variants is the connector's own tool-call id (Claude CLI
 * `tool_use.id`, Copilot `toolCallId`, openai-compat `tool_call.id`) — the SAME
 * value that lands on {@link ToolCall.id}. It is what makes a `tool_start` and its
 * `tool_end` pairable by a consumer that only ever sees the progress channel (the
 * fact-check claim fan-out rebuilds tool child spans from these events when the
 * claim times out and the connector never returns a `toolCalls` array). Pairing by
 * `displayName` instead would mis-attribute durations whenever two same-named
 * tools are in flight at once — routine for parallel WebFetch calls.
 */
export type StreamProgressEvent =
  /** `subagent`: from an agent working beside the answer, whose text it does not touch. */
  | { type: "tool_start"; id: string; name: string; displayName: string; input?: string; subagent?: true }
  | { type: "tool_end"; id: string; name: string; displayName: string; outputSize?: number } & Pick<ToolCall, "isError" | "offered">
  | { type: "text" }
  /** `reasoning`: the model's thinking, shown live and no part of the answer. */
  | { type: "text_delta"; text: string; reasoning?: true; subagent?: true }
  /** A new message: text that no `text_whole` or `tool_start` has finished is replaced by what comes. */
  | { type: "text_restart" }
  /** This text is finished, and stands for the deltas since the last finished one. */
  | { type: "text_whole"; text: string }
  | { type: "intent"; text: string }
  /** The turn waits before it asks the model service again. */
  | { type: "waiting"; text: string }
  | { type: "usage_progress"; inputTokens: number; outputTokens: number; model?: string; turn?: number };

export type StreamProgressCallback = ((event: StreamProgressEvent) => void) & {
  /** Set by a reader that puts no `text_delta` in front of a person, so an answer
   *  that breaks halfway can be asked for again. Unset: the text was seen. */
  textUnseen?: boolean;
};

/**
 * Claude's text, for the CLI and the SDK alike. Claude Code sends each whole
 * block of a message as an `assistant` event. When a stream breaks it asks again
 * from the start, or without a stream: then that event is all there is, under a
 * new message id (CLI 2.1.353). An event with `error` holds an API error's text.
 */
export function reportClaudeText(event: any, onProgress?: StreamProgressCallback): void {
  const inner = event.event;
  if (inner?.type === "content_block_delta" && inner.delta?.type === "text_delta" && typeof inner.delta.text === "string") {
    onProgress?.({ type: "text_delta", text: inner.delta.text, ...ofSubagent(event) });
  } else if (event.parent_tool_use_id || event.error) {
    return;
  } else if (inner?.type === "message_start" || inner?.type === "message_stop") {
    onProgress?.({ type: "text_restart" });
  } else if (event.type === "assistant") {
    const text = event.message.content.map((b: any) => (b.type === "text" ? b.text : "")).join("");
    if (text) onProgress?.({ type: "text_whole", text });
  }
}

/** The mark a progress event carries when a subagent sent it; Claude and Copilot each name the sender. */
export const ofSubagent = (event: any): { subagent?: true } => (event.parent_tool_use_id || event.agentId ? { subagent: true } : {});

/** The tools of Claude Code's `init` event. It lists `Task` where the model is offered, and calls,
 *  `Agent`; either name runs the same tool (CLI 2.1.358, Agent SDK 0.3.352). */
export function claudeOfferedTools(tools: string[]): Set<string> {
  return new Set(tools.flatMap((name) => (name === "Task" || name === "Agent" ? ["Task", "Agent"] : [name])));
}

interface TimestampedLine {
  line: string;
  timestamp: number; // performance.now()
}

interface PendingToolCall {
  id: string;
  name: string;
  input: unknown;
  /** Timestamp when the assistant message containing this tool_use was received */
  startTimestamp: number;
  /** Tool result, populated when the matching user → tool_result arrives */
  output?: string;
  /** Parsed Huginn search trace, peeled off the raw output before truncation. */
  searchTrace?: unknown;
  /** Phase 2 trace channel: pointer URL to fetch trace from after the loop. */
  searchTracePointer?: string;
  /**
   * Eagerly-started fetch for {@link searchTracePointer}. Huginn's trace store
   * has a short TTL — kicking the fetch off here (instead of after the entire
   * claude session ends in message-processor.ts) keeps it well within the
   * window even for sessions that run for many minutes.
   */
  searchTraceFetch?: Promise<unknown | null>;
  /** Whether the matching `tool_result` carried `is_error: true`; unset until it came. */
  isError?: boolean;
}

/** How much longer than the try before it a try may take and still count as failing the same way. */
const RETRY_SLACK_MS = 1_000;

/**
 * The HTTP error Claude Code is retrying, which it can do past the caller's
 * time limit. It says `api_retry` when a try has failed and nothing when the
 * next one starts, or is accepted and hangs (CLI 2.1.353). So the status counts
 * through the announced wait and about as long as the failed try took.
 */
export class RetriedStatus {
  private status?: number;
  private until = 0;
  /** When the try under way began. */
  private began = performance.now();

  read(event: { type?: string; subtype?: string; error_status?: number | null; retry_delay_ms?: number }): void {
    const now = performance.now();
    if (event.subtype === "api_retry") {
      const took = now - this.began;
      this.status = event.error_status ?? undefined;
      this.began = now + (event.retry_delay_ms ?? 0);
      this.until = this.began + took + RETRY_SLACK_MS;
    } else if (event.type === "stream_event") {
      this.status = undefined;
      this.began = now;
    }
  }

  get current(): number | undefined {
    return performance.now() < this.until ? this.status : undefined;
  }
}

export class StreamParser {
  private resultText = "";
  private costUsd = 0;
  private durationMs = 0;
  private durationApiMs = 0;
  private numTurns = 1;
  private model = "unknown";
  private inputTokens = 0;
  private outputTokens = 0;
  private cacheReadTokens = 0;
  private cacheCreationTokens = 0;
  /** Last assistant turn's input tokens — actual context window consumption.
   *  Result event reports cumulative across all turns; this tracks per-turn. */
  private lastTurnInputTokens = 0;
  private toolCalls: ToolCall[] = [];
  private pendingTools: PendingToolCall[] = [];
  /** The tools the `init` event listed. */
  private offeredTools?: Set<string>;
  private hasResult = false;
  private stopReason?: string;
  /** The CLI went on by itself after an answer that was cut at its token limit. */
  private wentOnAfterCut = false;
  /** The CLI's word for the API error it wrote as an assistant message. */
  private errorReason?: string;
  /** Reference timestamp (performance.now()) for computing tool startOffsetMs */
  private refTimestamp: number;
  private onProgress?: StreamProgressCallback;
  private botName?: string;
  /** The turn this parser's stream belongs to, captured at construction. */
  private turn: ActiveTurnBinding | null;

  /**
   * @param referenceTimestamp - performance.now() at CLI spawn time, used to compute tool startOffsetMs
   * @param onProgress - optional callback fired when tool events or text are detected
   */
  /**
   * `botName` is optional and used for one thing only: filing huginn `knowledge`
   * search results into `research_citations` against the chat turn in flight, so
   * the claude-cli connector is not the one path a thread's retrieval is
   * invisible from. A parser constructed without it parses identically.
   */
  constructor(
    referenceTimestamp: number = performance.now(),
    onProgress?: StreamProgressCallback,
    botName?: string,
  ) {
    this.refTimestamp = referenceTimestamp;
    this.onProgress = onProgress;
    this.botName = botName;
    // Captured at construction — the parser is built inside the turn's own
    // async chain, while its `feed` calls are driven by a stdout read loop.
    // Same rule as the SDK connectors; see `research/thread-citations.ts`.
    this.turn = currentActiveTurn();
  }

  /**
   * Parse a single NDJSON line with its arrival timestamp.
   * Lines that fail to parse are silently ignored.
   */
  parseLine(line: string, timestamp?: number): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    let event: any;
    try {
      event = JSON.parse(trimmed);
    } catch {
      return; // Malformed JSON — skip
    }

    const ts = timestamp ?? performance.now();
    const type = event.type;

    if (type === "assistant") {
      this.handleAssistant(event, ts);
    } else if (type === "user") {
      this.handleUser(event, ts);
    } else if (type === "result") {
      this.handleResult(event);
    } else if (type === "stream_event") {
      reportClaudeText(event, this.onProgress);
    } else if (type === "system" && event.subtype === "init" && Array.isArray(event.tools)) {
      this.offeredTools = claudeOfferedTools(event.tools);
    }
    // Of the "system" type, `init` is read above and the retries here; the rest is ignored
    this.retries.read(event);
  }

  private retries = new RetriedStatus();

  /** See {@link RetriedStatus}. */
  get retriedStatus(): number | undefined {
    return this.retries.current;
  }

  /** Parse all lines from completed stdout (no real-time timestamps). */
  parseAll(stdout: string): void {
    for (const line of stdout.split("\n")) {
      if (line.trim()) this.parseLine(line);
    }
  }

  private handleAssistant(event: any, timestamp: number): void {
    if (typeof event.error === "string") this.errorReason = event.error;
    const content = event.message?.content;
    if (!Array.isArray(content)) return;
    reportClaudeText(event, this.onProgress);

    // Extract model from assistant message
    if (event.message?.model) {
      this.model = event.message.model;
    }

    // Per-turn usage — track the most recent assistant turn so we can report
    // actual context-window consumption (vs the cumulative result.usage).
    const usage = event.message?.usage;
    if (usage) {
      this.lastTurnInputTokens =
        (usage.input_tokens ?? 0) +
        (usage.cache_creation_input_tokens ?? 0) +
        (usage.cache_read_input_tokens ?? 0);
      // Accumulate output_tokens across turns so the live progress reflects
      // total spend so far (the result event reports the same totals at end).
      this.outputTokens += usage.output_tokens ?? 0;
      this.onProgress?.({
        type: "usage_progress",
        inputTokens: this.lastTurnInputTokens,
        outputTokens: this.outputTokens,
        model: this.model !== "unknown" ? this.model : undefined,
      });
    }

    let hasToolUse = false;
    for (const block of content) {
      if (block.type === "text" && typeof block.text === "string") {
        // Accumulate text (last assistant text block is the final answer)
        this.resultText = block.text;
      } else if (block.type === "tool_use") {
        hasToolUse = true;
        const displayName = formatToolDisplayName(block.name);
        this.pendingTools.push({
          id: block.id,
          name: block.name,
          input: block.input,
          startTimestamp: timestamp,
        });
        // Surface report_intent calls as inline intent bubbles in chat, in
        // addition to keeping them as a regular tool span in the waterfall.
        if (isReportIntentTool(block.name)) {
          const intentText = extractIntentText(block.input);
          if (intentText) this.onProgress?.({ type: "intent", text: intentText });
        }
        this.onProgress?.({ type: "tool_start", id: block.id, name: block.name, displayName, input: abbreviateInput(block.input), ...ofSubagent(event) });
      }
    }

    // Fire text event if assistant responded with text and no tool calls
    if (!hasToolUse && this.resultText && this.onProgress) {
      this.onProgress({ type: "text" });
    }
  }

  private handleUser(event: any, timestamp: number): void {
    // Claude CLI emits each tool_result in its own user event for parallel
    // tool calls, so resolve each match inline rather than batch-flushing.
    const content = event.message?.content;
    if (!Array.isArray(content)) return;

    for (const block of content) {
      // The CLI's own words (2.1.358). It takes a second turn for other reasons too, with other words.
      if (block?.type === "text" && String(block.text).startsWith("Output token limit hit.")) this.wentOnAfterCut = true;
      if (block?.type !== "tool_result") continue;
      const useId = block.tool_use_id;
      if (typeof useId !== "string") continue;
      const idx = this.pendingTools.findIndex((p) => p.id === useId);
      if (idx === -1) continue;
      const pending = this.pendingTools[idx]!;
      pending.isError = block.is_error === true;
      // Peel the Huginn trace channel BEFORE truncateOutput — the trailing
      // fence (or pointer line) sits at end-of-string and would otherwise
      // fall past the 16 KB cap. processMcpToolResult also kicks off
      // pointer-mode fetches eagerly so the trace store's short TTL stays warm.
      const raw = extractToolResultContent(block);
      if (typeof raw === "string") {
        const processed = processMcpToolResult(raw);
        // Which text the citation capture reads. Normally the cleaned result —
        // but on the divert branch below that is the CLI's pointer stub, whose
        // hits are all on disk, so the recovered body replaces it. ONE call
        // either way: capturing twice for one tool result would file every hit
        // in it twice.
        let citationText = processed.cleanedText;
        if (processed.searchTrace !== undefined || processed.searchTracePointer !== undefined) {
          pending.output = truncateOutput(processed.cleanedText);
          pending.searchTrace = processed.searchTrace;
          pending.searchTracePointer = processed.searchTracePointer;
          pending.searchTraceFetch = processed.searchTraceFetch;
        } else {
          // CLI redirected an oversized tool result to a tempfile — recover
          // the trace from disk so the model doesn't re-pull it on next Read.
          const recovery = recoverOversizedClaudeCliToolResult(raw);
          if (recovery !== null) {
            pending.output = truncateOutput(raw);
            if (recovery.text !== null) citationText = recovery.text;
            if (recovery.trace !== null) pending.searchTrace = recovery.trace;
            if (recovery.tracePointer !== null) {
              pending.searchTracePointer = recovery.tracePointer;
              pending.searchTraceFetch = fetchHuginnTrace(recovery.tracePointer);
            }
          } else {
            pending.output = truncateOutput(processed.cleanedText);
          }
        }
        // After the branch, before `truncateOutput`'s result is all we keep:
        // the capture always sees the FULL text, which `truncateOutput` cuts
        // mid-block. Fire-and-forget and total by construction — see
        // `research/thread-citations.ts`.
        captureKnowledgeToolCitations(this.botName, pending.name, citationText, this.turn);
      } else {
        pending.output = truncateOutput(raw);
      }
      this.pendingTools.splice(idx, 1);
      this.pushResolved(pending, timestamp);
    }
  }

  private pushResolved(pending: PendingToolCall, endTimestamp: number, unterminated = false): void {
    const durationMs = Math.max(0, Math.round(endTimestamp - pending.startTimestamp));
    const startOffsetMs = Math.max(0, Math.round(pending.startTimestamp - this.refTimestamp));
    const displayName = formatToolDisplayName(pending.name);
    const ended = { isError: pending.isError, offered: this.offeredTools?.has(pending.name) };
    this.toolCalls.push({
      id: pending.id,
      name: pending.name,
      displayName,
      durationMs,
      startOffsetMs,
      input: abbreviateInput(pending.input),
      output: pending.output,
      searchTrace: pending.searchTrace,
      searchTracePointer: pending.searchTracePointer,
      searchTraceFetch: pending.searchTraceFetch,
      ...ended,
      ...(unterminated ? { unterminated: true } : {}),
    });
    this.onProgress?.({
      type: "tool_end",
      id: pending.id,
      name: pending.name,
      displayName,
      outputSize: pending.output ? pending.output.length : undefined,
      ...ended,
    });
  }

  /** Final-flush safety net for tools that never received a matching tool_result.
   *  Flagged `unterminated`: the call has no result, so nothing may read it as a success. */
  private drainPendingTools(endTimestamp: number): void {
    for (const pending of this.pendingTools) {
      this.pushResolved(pending, endTimestamp, true);
    }
    this.pendingTools = [];
  }

  private handleResult(event: any): void {
    this.hasResult = true;

    if (typeof event.result === "string") {
      this.resultText = event.result;
    }
    if (event.is_error) {
      throw new ModelCallError(`Claude error: ${event.result ?? "unknown error"}`, event.api_error_status ?? undefined, this.errorReason);
    }

    this.costUsd = event.total_cost_usd ?? event.cost_usd ?? 0;
    this.durationMs = event.duration_ms ?? 0;
    this.durationApiMs = event.duration_api_ms ?? 0;
    this.numTurns = event.num_turns ?? 1;
    if (typeof event.stop_reason === "string") this.stopReason = event.stop_reason;

    if (event.usage) {
      this.cacheReadTokens = event.usage.cache_read_input_tokens ?? 0;
      this.cacheCreationTokens = event.usage.cache_creation_input_tokens ?? 0;
      this.inputTokens =
        (event.usage.input_tokens ?? 0) +
        this.cacheCreationTokens +
        this.cacheReadTokens;
      this.outputTokens = event.usage.output_tokens ?? 0;
    }

    // Model from result if not already set
    if (event.model && this.model === "unknown") {
      this.model = event.model;
    }

    this.drainPendingTools(performance.now());
  }

  /** Get the parsed result. Throws if no result event was received. */
  getResult(): ClaudeResult {
    if (!this.hasResult) {
      throw new Error("No result event in stream-json output");
    }

    return {
      result: this.resultText,
      costUsd: this.costUsd,
      durationMs: this.durationMs,
      durationApiMs: this.durationApiMs,
      numTurns: this.numTurns,
      model: this.model,
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      contextTokens: this.lastTurnInputTokens || undefined,
      cacheReadTokens: this.cacheReadTokens || undefined,
      cacheCreationTokens: this.cacheCreationTokens || undefined,
      toolCalls: this.toolCalls.length > 0 ? this.toolCalls : undefined,
      stopReason: this.wentOnAfterCut ? "max_tokens" : this.stopReason,
    };
  }

  /** Whether a result event has been received */
  get complete(): boolean {
    return this.hasResult;
  }
}

/**
 * Format MCP tool name into a readable display name.
 * "mcp__gmail__search_emails" → "search_emails (gmail)"
 * "mcp__claude_ai_Context7__query-docs" → "query-docs (claude_ai_Context7)"
 * "Read" → "Read"
 *
 * MCP tool names follow the pattern: mcp__<server>__<tool>
 * where server name can contain underscores (e.g. claude_ai_Context7).
 * We split on the FIRST and LAST double-underscore to get server and tool.
 */
export function formatToolDisplayName(name: string): string {
  if (!name.startsWith("mcp__")) return name;
  const withoutPrefix = name.slice(5); // remove "mcp__"
  const lastDoubleUnderscore = withoutPrefix.lastIndexOf("__");
  if (lastDoubleUnderscore === -1) return name;
  const server = withoutPrefix.slice(0, lastDoubleUnderscore);
  const tool = withoutPrefix.slice(lastDoubleUnderscore + 2);
  return `${tool} (${server})`;
}

/**
 * Whether `called`, a tool's name as a connector reports it, is the tool `own`
 * on some server: `own` (openai-compat), `mcp__<server>__own` (both Claude
 * connectors) or `<server>-own` (Copilot). A server's name can hold «-» and
 * «__» itself, so it is `own` that is looked for, at the end.
 */
export function isToolNamed(called: string, own: string): boolean {
  if (called === own || called.endsWith(`__${own}`)) return true;
  return !called.startsWith("mcp__") && called.endsWith(`-${own}`);
}

/**
 * True when a tool name represents the conventional "report_intent" tool, in
 * any connector's form. The connectors use it to show the model's
 * plan as an inline intent bubble in chat.
 */
export function isReportIntentTool(name: string): boolean {
  return isToolNamed(name, "report_intent");
}

/**
 * Extract the human-readable intent text from a `report_intent` tool call's
 * arguments. Accepts a parsed object (Claude CLI / Copilot SDK) or a JSON
 * string (OpenAI-compat). Returns undefined if no recognizable text field is
 * found, in which case callers should not emit an intent event.
 */
export function extractIntentText(args: unknown): string | undefined {
  let obj: unknown = args;
  if (typeof obj === "string") {
    try {
      obj = JSON.parse(obj);
    } catch {
      return undefined;
    }
  }
  if (obj == null || typeof obj !== "object") return undefined;
  const rec = obj as Record<string, unknown>;
  const text = rec.intent ?? rec.description ?? rec.text;
  return typeof text === "string" ? text : undefined;
}

/** Abbreviate tool input to max 500 chars. Shared by stream-parser and the
 *  SDK connectors so the wire format of `ToolCall.input` stays consistent. */
export function abbreviateInput(input: unknown): string | undefined {
  if (input == null) return undefined;
  const json = JSON.stringify(input);
  if (json.length <= 500) return json;
  return json.slice(0, 497) + "...";
}

/**
 * Normalize a Claude CLI `tool_result` block into a plain string for storage.
 *
 * The `content` field can be:
 *   - a string (the common case)
 *   - an array of content blocks: `[{type: "text", text: "..."}, ...]`
 *   - null / undefined when the tool produced nothing useful
 *
 * Non-text blocks (images, etc.) are represented by a short placeholder since
 * we only store textual results for benchmarking.
 */
function extractToolResultContent(block: { content?: unknown }): unknown {
  const raw = block.content;
  if (raw == null) return undefined;
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) {
    const parts: string[] = [];
    for (const part of raw) {
      if (typeof part === "string") {
        parts.push(part);
      } else if (part && typeof part === "object") {
        const p = part as { type?: string; text?: string };
        if (p.type === "text" && typeof p.text === "string") {
          parts.push(p.text);
        } else if (p.type) {
          parts.push(`[${p.type}]`);
        }
      }
    }
    return parts.join("\n");
  }
  return raw; // fall through — will be JSON-stringified by truncateOutput
}

