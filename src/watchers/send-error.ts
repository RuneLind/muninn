/** What Telegram's answer to a failed send says about the next try. The one rule for digests and failure alerts. */
import { GrammyError, HttpError } from "grammy";

/** Refusals by Telegram, or errors of our own, before a message is given up. */
export const MAX_ATTEMPTS = 5;

export interface SendAnswer {
  counts: boolean;
  /** Epoch ms, when Telegram asked for a wait. */
  retryAt: number | null;
}

/** No answer, 429 and 5xx say nothing about the message, so they are retried without limit. */
export function readSendError(err: unknown, answeredAt: number): SendAnswer {
  if (err instanceof HttpError) return { counts: false, retryAt: null };
  if (!(err instanceof GrammyError)) return { counts: true, retryAt: null };
  const wait = err.parameters?.retry_after;
  return { counts: err.error_code !== 429 && err.error_code < 500, retryAt: wait ? answeredAt + wait * 1000 : null };
}
