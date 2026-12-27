/** The ways a model call fails, as types: the retry, the authorizer and the
 *  user's sentence decide on the class and the status before any text. */
import { resolveServingProfile } from "../../config.ts";
import { LOG_CODES, OWN_WORDS, shortCode } from "../../observability/logged-error.ts";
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
    /** See `loggedErrorBody`: it goes into the message, so into every log. */
    readonly bodyHead: string,
    /** The server's `Retry-After`, in ms. */
    readonly retryAfterMs = 0,
    /** Read from the body itself, of which `bodyHead` is only a part. */
    readonly failure?: Failure,
    /** Read from the body itself too. */
    readonly codes = errorCodes(bodyHead),
  ) {
    super(`OpenAI-compat API error ${status}: ${bodyHead}`);
    this.name = "OpenAiCompatHttpError";
  }
  get [LOG_CODES](): unknown[] {
    return this.codes.split(" ");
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
    /** Read from a text that `message` no longer holds. */
    readonly failure?: Failure,
  ) {
    super(message);
    this.name = "ModelCallError";
  }
  get [LOG_CODES](): unknown[] {
    return [this.reason];
  }
}

/** A call that failed on the shared instance, as muninn's own words: what is known of the
 *  error without its text (`withoutProviderText`). */
export class WithheldCallError extends ModelCallError {
  get [OWN_WORDS](): true {
    return true;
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
  constructor(
    timeoutMs: number,
    who = "OpenAI-compat request",
    /** The HTTP error the client was retrying when the time ran out; not one a later try got past. */
    readonly status?: number,
  ) {
    super(`${who} timed out after ${timeoutMs}ms${status ? `, retrying HTTP ${status}` : ""}`);
    this.name = "ModelTimeoutError";
  }
  get [OWN_WORDS](): true {
    return true;
  }
}

/** The stream ended early after some of its text had arrived. The text itself is
 *  kept by `ShownText` (`src/core/shown-text.ts`), not here: this is logged. */
export class AnswerInterruptedError extends Error {
  constructor(shownChars: number, cause: Error) {
    super(`The answer stopped after ${shownChars} characters: ${cause.message}`, { cause });
    this.name = "AnswerInterruptedError";
  }
}

/** `Retry-After` in ms, from seconds or an HTTP date; 0 for anything else. */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number {
  const seconds = Number(value);
  return Math.max(0, (Number.isNaN(seconds) ? Date.parse(value!) - now : seconds * 1000) || 0);
}

/** The `error` of a JSON error body, or undefined when it is not JSON. */
export function parsedErrorBody(body: string): any {
  try {
    const parsed = JSON.parse(body);
    const top = Array.isArray(parsed) ? parsed[0] : parsed; // Google sends a list
    return top?.error ?? top;
  } catch {
    return undefined;
  }
}

/** The code, status and type of a JSON error body. */
export function errorCodes(body: string): string {
  const error = parsedErrorBody(body);
  return [error?.code, error?.status, error?.type].map(shortCode).filter(Boolean).join(" ");
}

/** What may be logged of an error body. Its text can quote the prompt, so the
 *  shared instance logs its code, status and type only. */
export function loggedErrorBody(body: string): string {
  return resolveServingProfile() === "nais" ? errorCodes(body) : body.slice(0, 500);
}
