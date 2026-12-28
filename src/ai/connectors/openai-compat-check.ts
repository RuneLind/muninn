import type { Config } from "../../config.ts";
import type { BotConfig } from "../../bots/config.ts";
import { withTimeLimit } from "./openai-compat-auth.ts";
import { buildInitialMessages, requestBody, requestSettings } from "./openai-compat.ts";
import { doStreamRequest, type StreamResult } from "./openai-compat-stream.ts";
import type { LoadedTools } from "./openai-compat-tools.ts";

/** The model replied, but with nothing a turn could use. `message` is fixed text; `cause` says what came instead. */
export class NoAnswerError extends Error {}

/** The service refused a token that a turn would replace and try again with. The token is dropped; `cause` is the refusal. */
export class TokenRefusedError extends Error {}

/**
 * The first request of a chat turn, sent once: no retry, no second request, no
 * tool run. `timeoutMs` covers the login and the request. Resolves to a sentence
 * on what the answer was; rejects with the request's own error, or with a
 * {@link NoAnswerError} or a {@link TokenRefusedError}.
 */
export async function askOnce(
  prompt: string,
  config: Config,
  botConfig: BotConfig,
  systemPrompt: string,
  tools: LoadedTools,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<string> {
  const settings = requestSettings(config, botConfig);
  if (settings.maxToolTurns < 1) throw new NoAnswerError("The limit on a turn's model requests is 0 or below, so a chat turn never asks the model.");
  const stop = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  const { openaiTools, toolServerMap, failedServers } = tools;
  const mustAnswer = settings.maxToolTurns === 1 && openaiTools.length > 0;
  const body = requestBody(settings, buildInitialMessages(prompt, systemPrompt, failedServers), openaiTools, mustAnswer);
  const headers = await withTimeLimit(settings.authorizer, stop, timeoutMs).headers();
  const result = await doStreamRequest(settings.url, headers, body, timeoutMs, settings.model, botConfig, undefined, stop).catch((err) => {
    if (settings.authorizer.refreshAfterFailure(err)) throw new TokenRefusedError("the token was refused and dropped", { cause: err });
    throw err;
  });

  const problem = result.toolCalls.length > 0 ? callProblem(result, toolServerMap, mustAnswer) : textProblem(result);
  if (problem) {
    const { stopReason, streamError, toolCalls, resultText } = result;
    throw new NoAnswerError(problem, { cause: JSON.stringify({ stopReason, streamError, toolCalls, text: resultText.slice(0, 200) }) });
  }
  const broke = brokeOff(result);
  return result.toolCalls.length > 0
    ? `The model answered with a tool call; no tool was run.${broke && ` ${broke}; a chat turn runs the tool and goes on.`}`
    : `The model answered.${broke && ` ${broke}; a chat turn shows the text so far as the whole answer.`}`;
}

/** What ended an answer that had begun. A turn reads none of the three. */
function brokeOff({ stopReason, streamError }: StreamResult): string {
  if (streamError) return "The service then sent an error";
  if (stopReason === "length") return "It stopped at its token limit";
  return stopReason === "content_filter" ? "The service's content filter then stopped it" : "";
}

function callProblem({ toolCalls }: StreamResult, offered: Map<string, string>, mustAnswer: boolean): string | null {
  if (mustAnswer) return "The model called a tool where the turn's last request must be an answer.";
  if (toolCalls.some((tc) => !offered.has(tc.name))) return "The model called a tool it was not offered.";
  return toolCalls.every((tc) => isJsonObject(tc.arguments)) ? null : "The model called a tool with arguments that cannot be read.";
}

function textProblem({ answerText, resultText, stopReason, streamError }: StreamResult): string | null {
  if (answerText) return null;
  if (streamError) return "The service sent an error instead of an answer.";
  if (stopReason === "length") return "The model stopped at its token limit before it answered.";
  if (stopReason === "content_filter") return "The service's content filter stopped the answer.";
  return resultText.trim() ? "The model reasoned and gave no answer." : "The model answered with no text.";
}

function isJsonObject(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}
