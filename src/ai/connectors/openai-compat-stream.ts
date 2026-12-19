import type { BotConfig } from "../../bots/config.ts";
import type { StreamProgressCallback } from "../stream-parser.ts";
import { getLog } from "../../logging.ts";

const log = getLog("ai", "openai-compat");

interface ParsedToolCall {
  id: string;
  name: string;
  arguments: string;
  /** Provider data on the call, sent back unchanged with it. Gemini 3 and later put the
   *  thought signature here and answer 400 when a tool call comes back without it. */
  extraContent?: unknown;
}

/**
 * An HTTP status the API answered with, carried as a TYPE rather than only
 * inside a message string.
 *
 * The authorizer has to tell an expired credential (401, retry with a fresh
 * token) from an unentitled one (403, do not) — and matching a status out of a
 * formatted English sentence is the kind of check that keeps working until
 * someone rewords the sentence.
 */
export class OpenAiCompatHttpError extends Error {
  constructor(readonly status: number, readonly bodyHead: string) {
    super(`OpenAI-compat API error ${status}: ${bodyHead}`);
    this.name = "OpenAiCompatHttpError";
  }
}

export interface StreamResult {
  resultText: string;
  /** The text without any reasoning: empty when the model only reasoned. */
  answerText: string;
  stopReason?: string;
  /** An error the service put in the stream after answering 200. */
  streamError?: string;
  toolCalls: ParsedToolCall[];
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
  onProgress?: StreamProgressCallback,
): Promise<StreamResult> {
  const apiStart = performance.now();

  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => {
    log.error("OpenAI-compat request timed out after {timeoutMs}ms", {
      botName: botConfig.name,
      timeoutMs,
    });
    controller.abort();
  }, timeoutMs);

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timeoutTimer);
    if (controller.signal.aborted) {
      throw new Error(`OpenAI-compat request timed out after ${timeoutMs}ms`);
    }
    throw error;
  }

  if (!response.ok) {
    clearTimeout(timeoutTimer);
    const errorBody = await response.text();
    throw new OpenAiCompatHttpError(response.status, errorBody.slice(0, 500));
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

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      let boundary: number;
      while ((boundary = buffer.indexOf("\n\n")) !== -1) {
        const event = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);

        for (const line of event.split("\n")) {
          if (!line.startsWith("data: ")) continue;
          const data = line.slice(6);
          if (data === "[DONE]") continue;

          let chunk: any;
          try {
            chunk = JSON.parse(data);
          } catch {
            continue;
          }

          if (chunk.model) reportedModel = chunk.model;

          const delta = chunk.choices?.[0]?.delta;

          // Text content — handle <think> blocks from Qwen3
          if (delta?.content) {
            rawText += delta.content;

            if (!insideThink) {
              if (delta.content.includes("<think>")) {
                insideThink = true;
                const before = delta.content.split("<think>")[0];
                if (before) onProgress?.({ type: "text_delta", text: before });
              } else {
                // When visible content arrives after dedicated reasoning, add separator
                if (reasoningStreamStarted && !reasoningEnded && delta.content.trim()) {
                  reasoningEnded = true;
                  onProgress?.({ type: "text_delta", text: "\n\n---\n\n" });
                }
                onProgress?.({ type: "text_delta", text: delta.content });
              }
            }
            if (insideThink && delta.content.includes("</think>")) {
              insideThink = false;
              const after = delta.content.split("</think>").pop()!;
              if (after) {
                // Separator when transitioning from <think> to visible content after reasoning
                if (reasoningStreamStarted && !reasoningEnded) {
                  reasoningEnded = true;
                  onProgress?.({ type: "text_delta", text: "\n\n---\n\n" });
                }
                onProgress?.({ type: "text_delta", text: after });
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
              onProgress?.({ type: "text_delta", text: "*Thinking...*\n\n" });
            }
            onProgress?.({ type: "text_delta", text: reasoning });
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

          stopReason = chunk.choices?.[0]?.finish_reason ?? stopReason;
          if (chunk.error) streamError = JSON.stringify(chunk.error).slice(0, 500);
          if (chunk.usage) {
            inputTokens = chunk.usage.prompt_tokens ?? 0;
            outputTokens = chunk.usage.completion_tokens ?? 0;
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
    clearTimeout(timeoutTimer);
  }

  let resultText = stripThinkBlocks(rawText);

  // Prepend reasoning as a blockquote — works on all platforms (web, Telegram, Slack)
  if (reasoningText.trim() && resultText.trim()) {
    const thinkingQuoted = reasoningText.trim().split("\n").join("\n> ");
    resultText = `> **Thinking**\n> ${thinkingQuoted}\n\n${resultText}`;
  } else if (reasoningText.trim() && !resultText.trim()) {
    // Model only produced reasoning, no answer — show the thinking as the response
    resultText = reasoningText.trim();
  }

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

  return { resultText, answerText: withoutReasoning(rawText), stopReason, streamError, toolCalls, inputTokens, outputTokens, reportedModel, apiMs };
}

/** Drops `<think>` blocks, one the model never closed, and one opened in the server's prompt template, so that only its end is in the text. */
function withoutReasoning(text: string): string {
  return text.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, "").replace(/^[\s\S]*<\/think>/, "").trim();
}

export function stripThinkBlocks(text: string): string {
  const stripped = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  if (!stripped) {
    return text.replace(/<\/?think>/g, "").trim();
  }
  return stripped;
}
