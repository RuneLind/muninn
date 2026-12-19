/** Which kind of failure an error from a model call is. The user reads the
 *  kind's sentence (`failure-text.ts`); the error itself goes to log and trace. */
import { GcpCredentialError } from "../gcp/access-token.ts";
import {
  AnswerInterruptedError,
  ModelConnectionError,
  ModelTimeoutError,
  OpenAiCompatHttpError,
} from "./connectors/openai-compat-errors.ts";
import type { FailureKind } from "./failure-text.ts";

const TOO_LONG_RE = /prompt is too long|context[ _](?:length|window)|maximum context|token count.*exceeds|too many (?:input )?tokens/i;

/** For the connectors whose SDK or CLI gives only a message. First match wins. */
const MESSAGE_KINDS: readonly (readonly [RegExp, FailureKind])[] = [
  [TOO_LONG_RE, "too_long"],
  [/timed out after/i, "timeout"],
  [/rate.?limit|overloaded|too many requests|\b(?:429|529)\b/i, "busy"],
  [/authenticat|unauthorized|not logged in|invalid api key|\b401\b/i, "login"],
  [/service unavailable|internal server error|bad gateway|\b50[0234]\b|ECONNRE(?:SET|FUSED)/i, "down"],
];

export function classifyFailure(error: unknown): FailureKind {
  if (error instanceof AnswerInterruptedError) return error.cause instanceof ModelTimeoutError ? "timeout" : "interrupted";
  if (error instanceof ModelTimeoutError) return "timeout";
  if (error instanceof ModelConnectionError) return "down";
  if (error instanceof GcpCredentialError) return "login";
  if (error instanceof OpenAiCompatHttpError) {
    const { status } = error;
    if (status === 429) return "busy";
    if (status === 401 || status === 403) return "login";
    if (status >= 500) return "down";
    return status === 413 || TOO_LONG_RE.test(error.bodyHead) ? "too_long" : "other";
  }
  const message = error instanceof Error ? error.message : String(error);
  return MESSAGE_KINDS.find(([re]) => re.test(message))?.[1] ?? "other";
}
