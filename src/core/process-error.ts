import type { Tracer } from "../tracing/index.ts";
import type { Platform } from "../types.ts";
import { activityLog } from "../observability/activity-log.ts";
import { agentStatus } from "../observability/agent-status.ts";
import { saveMessage } from "../db/messages.ts";
import { describeFailure } from "../ai/failure.ts";
import { loggedError } from "../observability/logged-error.ts";
import { failureSentence, type Failure } from "../ai/failure-text.ts";
import type { MuninnProfile } from "../config.ts";
import { getLog } from "../logging.ts";
import { extractChannelPosts, formatForPlatform } from "./response-handler.ts";
import type { LogProps } from "./message-processor.ts";

const log = getLog("core", "process-error");

export interface ProcessErrorParams {
  error: unknown;
  tracer: Tracer;
  /** When true, the caller owns the tracer lifecycle — don't call `tracer.error()`. */
  externalTracer: boolean;
  platform: Platform;
  say: (message: string, opts?: { failure?: boolean; messageId?: string }) => Promise<void>;
  userId: string;
  username: string;
  botName: string;
  logProps: LogProps;
  /** The failed request's id, so only its progress is cleared (not any
   *  concurrent in-flight requests). Omit to clear nothing request-scoped. */
  requestId?: string;
  threadId?: string;
  profile?: MuninnProfile;
  /** The model call itself threw, so the error says what the model service did. */
  fromModel: boolean;
  /** The answer is already stored (the failure came after it), so none is added. */
  answerStored: boolean;
  /** What the turn had shown of its answer (`ShownText`). */
  shownText: string;
}

/**
 * Cleanup + user-facing error reporting after a failed processMessage attempt.
 * Resets dashboard state, finishes the trace (unless caller owns it), logs
 * the failure with the last completed phase and records the error in the
 * activity feed. The user gets one sentence for the kind of failure, below
 * whatever of the answer they had already seen; it is stored as a failure row,
 * so it is there after a reload and in no prompt (`SaveMessageParams.failure`).
 */
export async function handleProcessError(params: ProcessErrorParams): Promise<void> {
  const { error, tracer, externalTracer, platform, say, userId, username, botName, logProps, requestId, threadId, profile } = params;

  agentStatus.clearRequest(requestId);
  // Per-user as well as global: a failed turn must clear the OWNER's phase pill,
  // not just the operator's, or it stays lit on whatever phase threw.
  agentStatus.set("idle", undefined, undefined, { userId });
  if (!externalTracer) {
    tracer.error(error instanceof Error ? error : String(error));
  }

  const errorMessage = error instanceof Error ? error.message : String(error);
  const s = tracer.summary();
  const elapsed = Math.round(tracer.totalMs());
  const lastPhase = lastCompletedPhase(s);

  const failure: Failure = params.fromModel ? describeFailure(error) : { kind: "other" };
  const { kind } = failure;

  // The error is a property, never part of the template: the braces of a JSON
  // error body would be read as placeholders.
  log.error("Request failed after {elapsed}ms (last completed phase: {lastPhase}, kind: {kind}, trace: {traceId})\n  Error: {error}\n  Phases: {phases}", {
    ...logProps,
    elapsed,
    lastPhase,
    kind,
    traceId: tracer.traceId,
    error: loggedError(error),
    phases: Object.entries(s).map(([k, v]) => `${k}=${Math.round(v ?? 0)}ms`).join(", "),
  });
  activityLog.push("error", errorMessage, { userId, username, botName });

  // A channel post in a cut-off answer is not sent, so it is not shown as text
  // either. A stored answer has its own row and may have been sent already.
  const partial = params.answerStored ? "" : extractChannelPosts(params.shownText).cleanText;
  const content = [partial, failureSentence(failure, profile)].filter(Boolean).join("\n\n");
  let messageId: string | undefined;
  if (!params.answerStored) {
    // Refused when the thread was deleted during the turn (its foreign key), which is right.
    messageId = await saveMessage({ userId, botName, username, role: "assistant", content, platform, threadId, traceId: tracer.traceId, failure: kind }).catch((err) => {
      log.warn("Failed to store the failure message: {error}", { ...logProps, error: loggedError(err) });
      return undefined;
    });
  }
  try {
    for (const part of formatForPlatform(content, platform)) await say(part, { failure: true, messageId });
  } catch (err) {
    log.warn("Failed to send the failure message: {error}", { ...logProps, error: loggedError(err) });
  }
}

/** Phases are recorded chronologically, so `.pop()` yields the most recent one. */
export function lastCompletedPhase(summary: Record<string, number | undefined>): string {
  return Object.entries(summary)
    .filter(([, v]) => v != null)
    .map(([k]) => k)
    .pop() ?? "unknown";
}
