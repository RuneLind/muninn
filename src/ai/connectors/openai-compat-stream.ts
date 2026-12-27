import type { BotConfig } from "../../bots/config.ts";
import type { StreamProgressCallback } from "../stream-parser.ts";
import { getLog } from "../../logging.ts";
import { httpFailure } from "../failure.ts";
import {
  AnswerInterruptedError,
  errorCodes,
  loggedErrorBody,
  ModelConnectionError,
  ModelTimeoutError,
  OpenAiCompatHttpError,
  parseRetryAfter,
} from "./openai-compat-errors.ts";
import { loggedError } from "../../observability/logged-error.ts";

const log = getLog("ai", "openai-compat");

interface ParsedToolCall {
  id: string;
  name: string;
  arguments: string;
  /** Provider data on the call, sent back unchanged with it. Gemini 3 and later put the
   *  thought signature here and answer 400 when a tool call comes back without it. */
  extraContent?: unknown;
}

export { OpenAiCompatHttpError };

export interface StreamResult {
  resultText: string;
  /** The text without any reasoning: empty when the model only reasoned. */
  answerText: string;
  stopReason?: string;
  /** An error the service put in the stream after answering 200. */
  streamError?: string;
  toolCalls: ParsedToolCall[];
  /** The reply held a tool call, also one without a name, which `toolCalls` leaves out. */
  calledTool: boolean;
  inputTokens: number;
  outputTokens: number;
  reportedModel: string;
  apiMs: number;
}

export async function doStreamRequest(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  timeoutMs: number,
  model: string,
  botConfig: BotConfig,
  report?: StreamProgressCallback,
  /** Stops the request early; the caller's time limit over all its retries. */
  stop?: AbortSignal,
): Promise<StreamResult> {
  const apiStart = performance.now();
  /** Whether any of the answer's own text has arrived. */
  let hasText = false;
  const onProgress: StreamProgressCallback = (event) => {
    if (event.type === "text_delta" && !event.reasoning && event.text.trim()) hasText = true;
    report?.(event);
  };

  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => {
    log.error("OpenAI-compat request timed out after {timeoutMs}ms", {
      botName: botConfig.name,
      timeoutMs,
    });
    controller.abort();
  }, timeoutMs);

  const signal = stop ? AbortSignal.any([controller.signal, stop]) : controller.signal;
  const brokenBy = (error: unknown): Error => {
    if (controller.signal.aborted || stop?.reason?.name === "TimeoutError") return new ModelTimeoutError(timeoutMs);
    // A TypeError is a request that could not be made (a malformed URL or header), not a lost connection.
    if (stop?.aborted || error instanceof TypeError) return error instanceof Error ? error : new Error(String(error));
    return new ModelConnectionError(error);
  };

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
      // Bun 1.3.10 sends a request again by itself when a reused connection
      // breaks, even halfway through the answer, and joins the second answer
      // to the first. A connection of its own is never sent again.
      keepalive: false,
    });
  } catch (error) {
    clearTimeout(timeoutTimer);
    throw brokenBy(error);
  }

  if (!response.ok) {
    const errorBody = await response.text().catch(() => "");
    clearTimeout(timeoutTimer);
    throw new OpenAiCompatHttpError(
      response.status,
      loggedErrorBody(errorBody),
      parseRetryAfter(response.headers.get("retry-after")),
      httpFailure(response.status, errorBody),
      errorCodes(errorBody),
    );
  }

  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let rawText = "";
  let inputTokens = 0;
  let outputTokens = 0;
  let stopReason: string | undefined;
  let streamError: string | undefined;
  let reportedModel = model;

  // Track <think> blocks (Qwen3 thinking tokens in content)
  let insideThink = false;
  // Accumulate reasoning text for inclusion in result
  let reasoningText = "";
  let reasoningStreamStarted = false;
  let reasoningEnded = false;

  // Track tool calls from the model
  const pendingToolCalls = new Map<number, ParsedToolCall>();
  let calledTool = false;

  // An end mark (a `finish_reason`, or `[DONE]`) means whole, also when the connection breaks after it.
  // No mark and a clean end means whole, except a tool call cut halfway.
  // No mark and a broken connection means cut off.
  let ended = false;
  let open = true;
  let lost: unknown;

  try {
    while (open) {
      try {
        const { done, value } = await reader.read();
        open = !done;
        if (value) buffer += decoder.decode(value, { stream: true });
      } catch (error) {
        open = false;
        lost = error;
      }
      const lines = buffer.split("\n");
      // The last line is whole only when nothing more comes.
      buffer = open ? lines.pop()! : "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") {
          ended = true;
          open = false;
          break;
        }

        let chunk: any;
        try {
          chunk = JSON.parse(data);
        } catch {
          continue;
        }

        if (chunk.model) reportedModel = chunk.model;

        const choice = chunk.choices?.[0];
        const delta = choice?.delta;

        // Text content — handle <think> blocks from Qwen3
        if (delta?.content) {
          rawText += delta.content;

          if (!insideThink) {
            if (delta.content.includes("<think>")) {
              insideThink = true;
              const before = delta.content.split("<think>")[0];
              if (before) onProgress({ type: "text_delta", text: before });
            } else {
              // When visible content arrives after dedicated reasoning, add separator
              if (reasoningStreamStarted && !reasoningEnded && delta.content.trim()) {
                reasoningEnded = true;
                onProgress({ type: "text_delta", text: "\n\n---\n\n", reasoning: true });
              }
              onProgress({ type: "text_delta", text: delta.content });
            }
          }
          if (insideThink && delta.content.includes("</think>")) {
            insideThink = false;
            const after = delta.content.split("</think>").pop()!;
            if (after) {
              // Separator when transitioning from <think> to visible content after reasoning
              if (reasoningStreamStarted && !reasoningEnded) {
                reasoningEnded = true;
                onProgress({ type: "text_delta", text: "\n\n---\n\n", reasoning: true });
              }
              onProgress({ type: "text_delta", text: after });
            }
          }
        }

        // Reasoning tokens via dedicated field (Ollama: "reasoning", others: "reasoning_content")
        const reasoning = delta?.reasoning ?? delta?.reasoning_content;
        if (choice?.finish_reason) ended = true;
        else if (delta?.content || reasoning || delta?.tool_calls?.length) ended = false;
        if (reasoning) {
          reasoningText += reasoning;
          // Stream thinking text in real-time so user sees the model's thought process
          if (!reasoningStreamStarted) {
            reasoningStreamStarted = true;
            onProgress({ type: "text_delta", text: "*Thinking...*\n\n", reasoning: true });
          }
          onProgress({ type: "text_delta", text: reasoning, reasoning: true });
        }

        // Tool calls from the model
        if (delta?.tool_calls) {
          for (const tc of delta.tool_calls) {
            calledTool = true;
            const idx = tc.index ?? 0;
            // null is treated as absent, so it is never echoed back as a field.
            const extraContent: unknown = tc.extra_content ?? undefined;
            if (tc.function?.name || tc.id) {
              const existing = pendingToolCalls.get(idx);
              pendingToolCalls.set(idx, {
                id: tc.id ?? existing?.id ?? `call_${idx}`,
                name: tc.function?.name ?? existing?.name ?? "",
                arguments: (existing?.arguments ?? "") + (tc.function?.arguments ?? ""),
                ...(existing?.extraContent !== undefined ? { extraContent: existing.extraContent } : {}),
              });
            } else if (tc.function?.arguments) {
              const existing = pendingToolCalls.get(idx);
              if (existing) {
                existing.arguments += tc.function.arguments;
              }
            }
            // A later chunk may carry only the call's extra_content.
            const target = pendingToolCalls.get(idx);
            if (target && extraContent !== undefined) target.extraContent = extraContent;
          }
        }

        stopReason = choice?.finish_reason ?? stopReason;
        if (chunk.error) streamError = JSON.stringify(chunk.error).slice(0, 500);
        if (chunk.usage) {
          inputTokens = chunk.usage.prompt_tokens ?? 0;
          outputTokens = chunk.usage.completion_tokens ?? 0;
        }
      }
    }
    if (!ended && (lost || [...pendingToolCalls.values()].some((tc) => isCutOff(tc.arguments)))) {
      throw lost ?? new Error("the stream ended inside a tool call");
    }
    if (lost) log.warn("The connection broke after the answer had ended: {error}", { botName: botConfig.name, error: loggedError(lost, String(lost)) });
  } catch (error) {
    const broken = brokenBy(error);
    if (!hasText) throw broken;
    throw new AnswerInterruptedError(rawText.length + reasoningText.length, broken);
  } finally {
    clearTimeout(timeoutTimer);
    // The server may hold the connection open after `[DONE]`; Bun keeps it on `reader.cancel()`.
    controller.abort();
  }

  const resultText = composeAnswer(rawText, reasoningText);

  // A call to a no-parameters tool may stream no arguments at all; "" would
  // fail JSON.parse in the executor and be echoed back to the model as-is.
  const toolCalls: ParsedToolCall[] = Array.from(pendingToolCalls.values())
    .filter((tc) => tc.name)
    .map((tc) => ({ ...tc, arguments: tc.arguments.trim() || "{}" }));

  const apiMs = performance.now() - apiStart;

  log.info(
    "Stream completed in {durationMs}ms (model: {model}, in: {inputTokens}, out: {outputTokens}, tools: {toolCount})",
    {
      botName: botConfig.name,
      durationMs: Math.round(apiMs),
      model: reportedModel,
      inputTokens,
      outputTokens,
      toolCount: toolCalls.length,
    },
  );

  return { resultText, answerText: withoutReasoning(rawText), stopReason, streamError, toolCalls, calledTool, inputTokens, outputTokens, reportedModel, apiMs };
}

/** Drops `<think>` blocks, one the model never closed, and one opened in the server's prompt template, so that only its end is in the text. */
function withoutReasoning(text: string): string {
  return text.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, "").replace(/^[\s\S]*<\/think>/, "").trim();
}

/** An object with no closing brace anywhere. Other bad JSON may be whole, so the
 *  model gets the parse error and can correct it. */
const isCutOff = (args: string): boolean => /^\s*\{[^}]*$/.test(args);

/** The answer as the user reads it: its text, with any reasoning quoted above. */
function composeAnswer(rawText: string, reasoningText: string): string {
  const resultText = stripThinkBlocks(rawText);

  // Prepend reasoning as a blockquote — works on all platforms (web, Telegram, Slack)
  if (reasoningText.trim() && resultText.trim()) {
    const thinkingQuoted = reasoningText.trim().split("\n").join("\n> ");
    return `> **Thinking**\n> ${thinkingQuoted}\n\n${resultText}`;
  }
  // Model only produced reasoning, no answer — show the thinking as the response
  return resultText.trim() ? resultText : reasoningText.trim();
}

export function stripThinkBlocks(text: string): string {
  const stripped = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  if (!stripped) {
    return text.replace(/<\/?think>/g, "").trim();
  }
  return stripped;
}
