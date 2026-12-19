import { ModelConnectionError, OpenAiCompatHttpError } from "./openai-compat-errors.ts";
import { getLog } from "../../logging.ts";

const log = getLog("ai", "openai-compat");

/**
 * Waits before retry 1, 2 and 3 of a request, each shortened by up to half at
 * random so turns that failed together do not come back together. At most 7 s:
 * long enough for a short burst of 429s, short enough for somebody watching.
 */
export const RETRY_BACKOFF_MS: readonly number[] = [1_000, 2_000, 4_000];
/** A server that asks for a longer wait than this gets no retry: coming back
 *  sooner is refused again, and waiting longer looks like a hang. */
export const RETRY_AFTER_MAX_MS = 10_000;
/** All waits of one turn together, however many requests its tool calls make. */
export const RETRY_TURN_WAIT_MAX_MS = 15_000;

/** The clock and the dice, replaced by tests. */
export const retryClock = {
  random: (): number => Math.random(),
  /** Rejects as soon as `signal` aborts. */
  sleep: (ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        reject(signal!.reason);
      };
      if (signal?.aborted) return reject(signal.reason);
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", stop);
        resolve();
      }, ms);
      signal?.addEventListener("abort", stop, { once: true });
    }),
};

/** 429, 5xx and a lost connection. A stream that broke after text was shown is
 *  an `AnswerInterruptedError`, so it is never sent again. */
function retryable(err: unknown): boolean {
  if (err instanceof OpenAiCompatHttpError) return err.status === 429 || err.status >= 500;
  return err instanceof ModelConnectionError;
}

/**
 * Sends a turn's requests, again when the service is busy or down. One per turn:
 * it holds the turn's wait budget. Safe to resend, because a failed request has
 * shown nothing, and its tool calls run only after its stream has ended.
 */
export class TurnRetry {
  #waitedMs = 0;

  constructor(private readonly botName: string) {}

  /** `signal` stops a wait at once; the failure that caused the wait is then thrown. */
  async run<T>(send: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    for (let retry = 0; ; retry++) {
      try {
        return await send();
      } catch (err) {
        const backoffMs = RETRY_BACKOFF_MS[retry];
        if (backoffMs === undefined || signal?.aborted || !retryable(err)) throw err;
        const askedMs = err instanceof OpenAiCompatHttpError ? err.retryAfterMs ?? 0 : 0;
        const waitMs = Math.max(askedMs, Math.round(backoffMs * (0.5 + retryClock.random() / 2)));
        if (askedMs > RETRY_AFTER_MAX_MS || this.#waitedMs + waitMs > RETRY_TURN_WAIT_MAX_MS) throw err;
        this.#waitedMs += waitMs;
        log.warn("Model request failed, retry {retry} of {max} in {waitMs}ms: {error}", {
          botName: this.botName,
          retry: retry + 1,
          max: RETRY_BACKOFF_MS.length,
          waitMs,
          error: (err as Error).message,
        });
        try {
          await retryClock.sleep(waitMs, signal);
        } catch {
          throw err;
        }
      }
    }
  }
}
