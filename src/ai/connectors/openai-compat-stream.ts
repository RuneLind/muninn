import type { BotConfig } from "../../bots/config.ts";
import type { StreamProgressCallback } from "../stream-parser.ts";
import { getLog } from "../../logging.ts";
import {
  AnswerInterruptedError,
  ModelConnectionError,
  ModelTimeoutError,
  OpenAiCompatHttpError,
  parseRetryAfter,
  withoutPromptText,
} from "./openai-compat-errors.ts";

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
  toolCalls: ParsedToolCall[];
  inputTokens: number;
  outputTokens: number;
  reportedModel: string;
  apiMs: number;
}

/** The endpoints and models that have marked the end of a stream since this process started. */
const marksItsEnd = new Set<string>();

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
  /** Whether anything has been passed on to show: from then on a break is final. */
  let shown = false;
  const onProgress: StreamProgressCallback = (event) => {
    if (!report) return;
    shown = true;
    report(event);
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
      withoutPromptText(errorBody, body.messages).slice(0, 500),
      parseRetryAfter(response.headers.get("retry-after")),
    );
  }

  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let rawText = "";
  let inputTokens = 0;
  let outputTokens = 0;
  let reportedModel = model;

  // Track <think> blocks (Qwen3 thinking tokens in content)
  let insideThink = false;
  // Accumulate reasoning text for inclusion in result
  let reasoningText = "";
  let reasoningStreamStarted = false;
  let reasoningEnded = false;

  // Track tool calls from the model
  const pendingToolCalls = new Map<number, ParsedToolCall>();

  const endpoint = `${url} ${model}`;
  let finishReason: string | undefined;
  let doneSeen = false;
  let errorSeen = false;
  /** `finish_reason: null` says "not finished"; a server that sends it, or that
   *  ended an earlier stream with a mark, will mark the end of this one too. */
  let markExpected = marksItsEnd.has(endpoint);

  /** Whether the server has sent all it meant to. `unknown`: it gave no sign. */
  const ending = (): "whole" | "cut" | "unknown" => {
    // The service stopped the answer itself. No failure kind of its own yet.
    if (errorSeen || finishReason === "length" || finishReason === "content_filter") return "unknown";
    if (finishReason || doneSeen) return "whole";
    return markExpected || [...pendingToolCalls.values()].some((tc) => isHalfSent(tc.arguments)) ? "cut" : "unknown";
  };

  try {
    while (true) {
      let read: Awaited<ReturnType<typeof reader.read>>;
      try {
        read = await reader.read();
      } catch (error) {
        if (ending() !== "whole") throw error;
        log.warn("The connection broke after the answer had ended: {error}", { botName: botConfig.name, error: String(error) });
        break;
      }
      const { done, value } = read;
      // Some servers leave out the blank line after the last event.
      buffer += done ? "\n\n" : decoder.decode(value, { stream: true });

      let boundary: number;
      while ((boundary = buffer.indexOf("\n\n")) !== -1) {
        const event = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);

        for (const line of event.split("\n")) {
          if (!line.startsWith("data: ")) continue;
          const data = line.slice(6);
          if (data === "[DONE]") {
            doneSeen = true;
            continue;
          }

          let chunk: any;
          try {
            chunk = JSON.parse(data);
          } catch {
            continue;
          }

          if (chunk.model) reportedModel = chunk.model;

          if (chunk.error) errorSeen = true;

          const choice = chunk.choices?.[0];
          if (choice?.finish_reason) finishReason = choice.finish_reason;
          else if (choice?.finish_reason === null) markExpected = true;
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
                  onProgress({ type: "text_delta", text: "\n\n---\n\n" });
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
                  onProgress({ type: "text_delta", text: "\n\n---\n\n" });
                }
                onProgress({ type: "text_delta", text: after });
              }
            }
          }

          // Reasoning tokens via dedicated field (Ollama: "reasoning", others: "reasoning_content")
          const reasoning = delta?.reasoning ?? delta?.reasoning_content;
          if (reasoning) {
            reasoningText += reasoning;
            // Stream thinking text in real-time so user sees the model's thought process
            if (!reasoningStreamStarted) {
              reasoningStreamStarted = true;
              onProgress({ type: "text_delta", text: "*Thinking...*\n\n" });
            }
            onProgress({ type: "text_delta", text: reasoning });
          }

          // Tool calls from the model
          if (delta?.tool_calls) {
            for (const tc of delta.tool_calls) {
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

          if (chunk.usage) {
            inputTokens = chunk.usage.prompt_tokens ?? 0;
            outputTokens = chunk.usage.completion_tokens ?? 0;
          }
        }
      }

      if (done) {
        if (ending() === "cut") throw new Error("the stream ended before the answer did");
        break;
      }
    }
  } catch (error) {
    const broken = brokenBy(error);
    if (!shown) throw broken;
    // Reasoning alone is not the start of an answer, so nothing of it is kept.
    const text = rawText.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, "").trim();
    throw new AnswerInterruptedError(text && composeAnswer(text, reasoningText), broken);
  } finally {
    reader.releaseLock();
    clearTimeout(timeoutTimer);
  }

  if (finishReason || doneSeen) marksItsEnd.add(endpoint);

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

  return { resultText, toolCalls, inputTokens, outputTokens, reportedModel, apiMs };
}

/** Arguments cut before their end: an object is valid JSON only once it is closed.
 *  None at all is a call to a tool without parameters. */
function isHalfSent(args: string): boolean {
  if (!args.trim()) return false;
  try {
    JSON.parse(args);
    return false;
  } catch {
    return true;
  }
}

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
