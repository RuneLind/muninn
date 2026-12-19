/** The ways a model call fails, as types: the retry, the authorizer and the
 *  user's sentence decide on the class and the status before any text. */
import type { Failure } from "../failure-text.ts";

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
  constructor(
    readonly status: number,
    readonly bodyHead: string,
    /** The server's `Retry-After`, in ms. */
    readonly retryAfterMs?: number,
    /** Read from the whole body, of which `bodyHead` is only a part. */
    readonly failure?: Failure,
  ) {
    super(`OpenAI-compat API error ${status}: ${bodyHead}`);
    this.name = "OpenAiCompatHttpError";
  }
}

/** An error the Claude CLI or an SDK reported, with what it said beside the text. */
export class ModelCallError extends Error {
  constructor(
    message: string,
    /** The API's HTTP status. */
    readonly status?: number,
    /** Claude's `error` word or Copilot's `errorType`. */
    readonly reason?: string,
  ) {
    super(message);
    this.name = "ModelCallError";
  }
}

/** No answer arrived: the connection was refused, reset or closed. */
export class ModelConnectionError extends Error {
  constructor(cause: unknown) {
    super(`OpenAI-compat connection failed: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = "ModelConnectionError";
  }
}

export class ModelTimeoutError extends Error {
  constructor(timeoutMs: number, who = "OpenAI-compat request") {
    super(`${who} timed out after ${timeoutMs}ms`);
    this.name = "ModelTimeoutError";
  }
}

/** The stream ended early after some of it had been shown. The text itself is
 *  kept by `ShownText` (`src/core/shown-text.ts`), not here: this is logged. */
export class AnswerInterruptedError extends Error {
  constructor(shownChars: number, cause: Error) {
    super(`The answer stopped after ${shownChars} characters: ${cause.message}`, { cause });
    this.name = "AnswerInterruptedError";
  }
}

/** `Retry-After` in ms, from seconds or an HTTP date. */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | undefined {
  if (!value?.trim()) return undefined;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  return Number.isNaN(ms) ? undefined : Math.max(0, ms);
}

/** Shortest run shared with the prompt that counts as a quote of it. */
const QUOTE_MIN = 16;
/** How much of an error body is searched; the message keeps its first 500 characters. */
const ERROR_BODY_MAX = 4000;

/**
 * An error body with the parts it quotes from the request's messages taken out,
 * since the message ends up in the log and the trace. A shorter message is
 * matched whole, so a one-line question is caught too.
 */
export function withoutPromptText(errorBody: string, messages: unknown): string {
  const body = errorBody.slice(0, ERROR_BODY_MAX);
  const texts = (Array.isArray(messages) ? messages : [])
    .map((m: { content?: unknown }) => m?.content)
    .filter((c): c is string => typeof c === "string" && c.trim().length >= 4)
    // The body is JSON, so it quotes a line break or a quote mark escaped.
    .flatMap((c) => [c, JSON.stringify(c).slice(1, -1)]);
  let out = "";
  for (let i = 0; i < body.length;) {
    let quoted = 0;
    for (const text of texts) {
      let n = Math.min(QUOTE_MIN, text.length);
      if (!text.includes(body.slice(i, i + n)) || i + n > body.length) continue;
      while (i + n < body.length && text.includes(body.slice(i, i + n + 1))) n++;
      quoted = Math.max(quoted, n);
    }
    if (quoted > 0) {
      out += "[prompt text]";
      i += quoted;
    } else out += body[i++];
  }
  return out;
}
