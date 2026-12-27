import { waitingText } from "../failure-text.ts";
import type { StreamProgressCallback } from "../stream-parser.ts";
import { requestWithRefresh, type RequestAuthorizer } from "./openai-compat-auth.ts";
import { AnswerInterruptedError, ModelConnectionError, ModelTimeoutError, OpenAiCompatHttpError } from "./openai-compat-errors.ts";
import type { StreamResult } from "./openai-compat-stream.ts";
import { getLog } from "../../logging.ts";
import { loggedError } from "../../observability/logged-error.ts";

const log = getLog("ai", "openai-compat");

/** The wait after request 1, 2 and 3 of a round; each is shortened by up to half
 *  at random, so that turns that failed together do not come back together. */
const BACKOFF_MS: readonly number[] = [1_000, 2_000, 4_000];
/** How often one round of a turn may ask the model, whatever went wrong. */
export const MAX_REQUESTS_PER_ROUND = BACKOFF_MS.length + 1;
/** All waits of one turn together. A wait that does not fit is not begun: coming
 *  back sooner than the server asked is refused again. */
export const TURN_WAIT_MAX_MS = 15_000;
/** From here the person is told of the wait. */
const SAY_WAIT_MS = 2_000;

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

/** 429, 5xx and a lost connection. `AnswerInterruptedError`: part of the text had
 *  arrived, so it is asked again only when nobody saw that. */
function retryable(err: unknown, textSeen: boolean): boolean {
  if (err instanceof OpenAiCompatHttpError) return err.status === 429 || err.status >= 500;
  if (err instanceof AnswerInterruptedError) return !textSeen;
  return err instanceof ModelConnectionError;
}

/** `dice`: 0 to 1, how much of the shortened half is waited. */
const waitAfter = (failure: unknown, backoffMs: number, dice: number): number =>
  (failure instanceof OpenAiCompatHttpError ? failure.retryAfterMs : 0) + Math.round(backoffMs * (0.5 + dice / 2));

/** Whether a turn that shows its text asks again when its first request ends in `err`. For the self-check. */
export const asksAgain = (err: unknown): boolean =>
  retryable(err, true) && waitAfter(err, BACKOFF_MS[0]!, 1) <= TURN_WAIT_MAX_MS;

/**
 * Sends the requests of one turn, and is the only place that asks again. Its tool
 * calls run only after a stream has ended, so none can run twice.
 */
export class TurnRetry {
  #waitedMs = 0;

  constructor(
    private readonly botName: string,
    private readonly timeoutMs: number,
    private readonly onProgress?: StreamProgressCallback,
  ) {}

  /** One round: up to `MAX_REQUESTS_PER_ROUND` requests, with one new login among
   *  them. Without an answer it ends in its last failure; with nothing but empty
   *  answers, in the last of them. `signal` is the time limit of the whole round,
   *  its waits too. */
  async round(
    authorizer: RequestAuthorizer,
    send: (headers: Record<string, string>) => Promise<StreamResult>,
    signal: AbortSignal,
  ): Promise<StreamResult> {
    let requests = 0;
    let refreshed = false;
    const once: RequestAuthorizer = {
      headers: () => authorizer.headers(),
      refreshAfterFailure: (err) =>
        !refreshed && requests < MAX_REQUESTS_PER_ROUND && (refreshed = authorizer.refreshAfterFailure(err)),
    };

    let failure: unknown;
    for (;;) {
      let empty: StreamResult | undefined;
      try {
        const result = await requestWithRefresh(once, (headers) => {
          if (requests++) this.onProgress?.({ type: "text_restart" });
          return send(headers);
        });
        if (result.resultText.trim() || result.toolCalls.length > 0) return result;
        empty = result;
      } catch (err) {
        if (!retryable(err, !!this.onProgress && !this.onProgress.textUnseen)) throw err;
        failure = err;
      }
      if (await this.#wait(requests, empty ? undefined : failure, signal)) continue;
      if (failure) throw failure;
      if (signal.aborted) throw new ModelTimeoutError(this.timeoutMs);
      return empty!;
    }
  }

  /** Waits before the next request; false when there is to be none. */
  async #wait(requests: number, failure: unknown, signal: AbortSignal): Promise<boolean> {
    const backoffMs = BACKOFF_MS[requests - 1];
    if (backoffMs === undefined || signal.aborted) return false;
    const waitMs = waitAfter(failure, backoffMs, retryClock.random());
    if (this.#waitedMs + waitMs > TURN_WAIT_MAX_MS) return false;
    this.#waitedMs += waitMs;
    log.warn("Model request failed ({request} of at most {max}), the next in {waitMs}ms: {error}", {
      botName: this.botName,
      request: requests,
      max: MAX_REQUESTS_PER_ROUND,
      waitMs,
      error: failure ? loggedError(failure, (failure as Error).message) : "empty answer",
    });
    if (waitMs > SAY_WAIT_MS) this.onProgress?.({ type: "waiting", text: waitingText() });
    return retryClock.sleep(waitMs, signal).then(() => true, () => false);
  }
}
