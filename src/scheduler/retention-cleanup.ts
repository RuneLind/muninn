import type { Config } from "../config.ts";
import { cleanupOldTraces } from "../db/traces.ts";
import { cleanupOldSnapshots } from "../db/prompt-snapshots.ts";
import { cleanupThreadCitations } from "../db/research-citations.ts";
import { clearOldSearchQuestions, harvestSearchSignals } from "../db/search-signals.ts";
import { cleanupOldHeldAlerts, HELD_ALERT_RETENTION_DAYS } from "../db/held-alerts.ts";
import { cleanupOldStaleVerdicts, STALE_VERDICT_RETENTION_DAYS } from "../db/wiki-stale-verdicts.ts";
import { cleanupOldJiraDrafts, cleanupOldMessageActivity, cleanupOldMessages } from "../db/chat-text-retention.ts";
import { forgetTextBefore } from "../db/chat-text-holders.ts";
import { BatchedDeleteError } from "../db/batched-delete.ts";
import { getLog } from "../logging.ts";
import { createLoop, settleWithin, type LoopHandle } from "../utils/loop.ts";
import { loggedError } from "../observability/logged-error.ts";

const log = getLog("scheduler", "retention");

export const RETENTION_CLEANUP_INTERVAL_MS = 3_600_000;
/** The first run comes this long after boot, so a pod that restarts more often
 *  than hourly still cleans. */
export const RETENTION_CLEANUP_FIRST_DELAY_MS = 60_000;
/** Postgres `statement_timeout` for each cleanup statement, lock waits included:
 *  a statement blocked on a lock throws and frees its pooled connection. */
export const RETENTION_CLEANUP_STATEMENT_TIMEOUT_MS = 5 * 60_000;
const BOUND = { statementTimeoutMs: RETENTION_CLEANUP_STATEMENT_TIMEOUT_MS };
/** How long shutdown waits for a run in flight before closing the pool anyway
 *  (`closeDb`'s timeout then terminates a statement still blocked). It overlaps
 *  shutdown's waits for ticks and extractions, which return at once when nothing
 *  is pending (always so for ticks on a pod with no Telegram bot), so it can add
 *  up to 5 s to shutdown. */
export const RETENTION_CLEANUP_STOP_WAIT_MS = 5_000;

export type RetentionCleanupConfig = Pick<
  Config,
  | "schedulerEnabled"
  | "tracingRetentionDays"
  | "promptSnapshotsRetentionDays"
  | "promptSnapshotsCaptureRetentionDays"
  | "chatTextRetention"
>;

export interface RetentionCleanupDeps {
  harvestSearchSignals: typeof harvestSearchSignals;
  cleanupOldTraces: typeof cleanupOldTraces;
  cleanupOldSnapshots: typeof cleanupOldSnapshots;
  cleanupThreadCitations: typeof cleanupThreadCitations;
  cleanupOldStaleVerdicts: typeof cleanupOldStaleVerdicts;
  cleanupOldHeldAlerts: typeof cleanupOldHeldAlerts;
  cleanupOldMessages: typeof cleanupOldMessages;
  cleanupOldMessageActivity: typeof cleanupOldMessageActivity;
  cleanupOldJiraDrafts: typeof cleanupOldJiraDrafts;
  clearOldSearchQuestions: typeof clearOldSearchQuestions;
}

const realDeps: RetentionCleanupDeps = {
  harvestSearchSignals,
  cleanupOldTraces,
  cleanupOldSnapshots,
  cleanupThreadCitations,
  cleanupOldStaleVerdicts,
  cleanupOldHeldAlerts,
  cleanupOldMessages,
  cleanupOldMessageActivity,
  cleanupOldJiraDrafts,
  clearOldSearchQuestions,
};

/** A held row is a copy of text in `messages`, so it never outlives a shorter chat window. */
export const heldAlertDays = (config: Pick<RetentionCleanupConfig, "chatTextRetention">) => Math.min(HELD_ALERT_RETENTION_DAYS, config.chatTextRetention.days ?? HELD_ALERT_RETENTION_DAYS);

/** Rows the committed batches of a failed batched delete removed. */
const deletedBefore = (err: unknown): number => (err instanceof BatchedDeleteError ? err.deleted : 0);

/** One cleanup pass. Never rejects: each failure is logged. `shouldStop` (shutdown)
 *  skips the steps not yet started and ends a delete between its batches. */
export async function runRetentionCleanup(
  config: RetentionCleanupConfig,
  deps: RetentionCleanupDeps = realDeps,
  shouldStop: () => boolean = () => false,
): Promise<void> {
  const deleteOpts = { ...BOUND, shouldStop };
  // Harvest BEFORE the trace delete: the search quality attrs live only in trace
  // JSONB. Own try-block, so a harvest failure never blocks the deletes.
  try {
    const harvested = await deps.harvestSearchSignals(BOUND);
    if (harvested > 0) log.info("Harvested {count} search signals", { count: harvested });
  } catch (err) {
    log.error("Search-signal harvest failed: {error}", { error: loggedError(err) });
  }
  if (shouldStop()) return;
  try {
    const deleted = await deps.cleanupOldTraces(config.tracingRetentionDays, deleteOpts);
    if (deleted > 0) log.info("Cleaned up {count} old traces", { count: deleted });
  } catch (err) {
    log.error("Trace cleanup failed after {count} rows: {error}", { count: deletedBefore(err), error: loggedError(err) });
  }
  if (shouldStop()) return;
  try {
    const deletedSnapshots = await deps.cleanupOldSnapshots({
      chatDays: config.promptSnapshotsRetentionDays,
      captureDays: config.promptSnapshotsCaptureRetentionDays,
    }, deleteOpts);
    if (deletedSnapshots > 0) log.info("Cleaned up {count} old prompt snapshots", { count: deletedSnapshots });
  } catch (err) {
    log.error("Prompt snapshot cleanup failed after {count} rows: {error}", { count: deletedBefore(err), error: loggedError(err) });
  }
  if (shouldStop()) return;
  try {
    // The chat half of `research_citations`, same window as the traces.
    const deletedCitations = await deps.cleanupThreadCitations(config.tracingRetentionDays, deleteOpts);
    if (deletedCitations > 0) log.info("Cleaned up {count} old thread citations", { count: deletedCitations });
  } catch (err) {
    log.error("Thread citation cleanup failed after {count} rows: {error}", { count: deletedBefore(err), error: loggedError(err) });
  }
  if (shouldStop()) return;
  try {
    // The Stale check's verdicts (D22): 90 days, fixed.
    const deletedVerdicts = await deps.cleanupOldStaleVerdicts(STALE_VERDICT_RETENTION_DAYS, deleteOpts);
    if (deletedVerdicts > 0) log.info("Cleaned up {count} old stale verdicts", { count: deletedVerdicts });
  } catch (err) {
    log.error("Stale verdict cleanup failed after {count} rows: {error}", { count: deletedBefore(err), error: loggedError(err) });
  }
  if (shouldStop()) return;
  try {
    const deletedAlerts = await deps.cleanupOldHeldAlerts(heldAlertDays(config), deleteOpts);
    if (deletedAlerts > 0) log.info("Cleaned up {count} old held alerts", { count: deletedAlerts });
  } catch (err) {
    log.error("Held alert cleanup failed after {count} rows: {error}", { count: deletedBefore(err), error: loggedError(err) });
  }
  // Chat text goes only on an instance that set a window.
  const chatDays = config.chatTextRetention.days;
  if (chatDays === null) return;
  forgetTextBefore(Date.now() - chatDays * 86_400_000);
  for (const [what, cleanup] of [
    ["messages", deps.cleanupOldMessages],
    ["message activity rows", deps.cleanupOldMessageActivity],
    ["Jira drafts", deps.cleanupOldJiraDrafts],
    ["search questions", deps.clearOldSearchQuestions],
  ] as const) {
    if (shouldStop()) return;
    try {
      const deleted = await cleanup(chatDays, deleteOpts);
      if (deleted > 0) log.info("Cleaned up {count} old {what}", { count: deleted, what });
    } catch (err) {
      log.error("Cleanup of old {what} failed after {count} rows: {error}", { what, count: deletedBefore(err), error: loggedError(err) });
    }
  }
}

export function retentionCleanupBootLine(config: RetentionCleanupConfig): string {
  return (
    `Retention cleanup on (hourly): traces and thread citations ${config.tracingRetentionDays} day(s), ` +
    `chat prompt snapshots ${config.promptSnapshotsRetentionDays}, capture snapshots ${config.promptSnapshotsCaptureRetentionDays}, ` +
    `stale verdicts ${STALE_VERDICT_RETENTION_DAYS}, held alerts ${heldAlertDays(config)}, ` +
    `chat text ${config.chatTextRetention.days ?? "off (kept forever)"}`
  );
}

/** The boot warnings about the chat-text window: set but deleting nothing, or
 *  shorter than a window whose rows quote chat text. Capture snapshots hold
 *  summarized documents, not chat, so their window is not compared. */
export function chatTextRetentionWarnings(config: RetentionCleanupConfig, started: boolean): string[] {
  const { days, refused } = config.chatTextRetention;
  if (refused !== null) {
    return [`CHAT_TEXT_RETENTION_DAYS=${refused} would delete every message, so it is read as off: chat text is kept forever`];
  }
  if (days === null) return [];
  if (!started) return [`CHAT_TEXT_RETENTION_DAYS=${days} deletes nothing: the retention cleanup is off (SCHEDULER_ENABLED=false)`];
  return ([
    ["TRACING_RETENTION_DAYS", config.tracingRetentionDays, "traces and thread citations"],
    ["PROMPT_SNAPSHOTS_RETENTION_DAYS", config.promptSnapshotsRetentionDays, "chat prompt snapshots"],
  ] as const)
    .filter(([, window]) => window > days)
    .map(([name, window, what]) => `${name}=${window} is longer than CHAT_TEXT_RETENTION_DAYS=${days}: ${what} quote chat text and keep it past that window`);
}

/** The current handle; a stopped one stays here so the next start runs after it. */
let loop: LoopHandle | null = null;

/** Start the hourly cleanup (idempotent). Process-wide and on every profile:
 *  the per-bot scheduler tick runs only for a bot with a Telegram token, which
 *  a nais pod does not have. Off with SCHEDULER_ENABLED=false, which the e2e
 *  shared server sets so its seed trace survives. One run at a time, across a
 *  restart too (`createLoop`). `opts` is for tests. */
export function startRetentionCleanup(
  config: RetentionCleanupConfig,
  opts: { deps?: RetentionCleanupDeps; firstDelayMs?: number; intervalMs?: number } = {},
): boolean {
  if (loop && !loop.state().stopped) return true;
  if (!config.schedulerEnabled) return false;
  loop = createLoop({
    name: "Retention cleanup",
    intervalMs: opts.intervalMs ?? RETENTION_CLEANUP_INTERVAL_MS,
    firstDelayMs: opts.firstDelayMs ?? RETENTION_CLEANUP_FIRST_DELAY_MS,
    log,
    after: loop,
    // Each statement is bounded in Postgres, so a run still here an hour on is
    // stuck outside it (a half-open TCP connection, say): this line is the signal.
    onSkip: () => log.warn("Retention cleanup skipped: the previous run is still in flight"),
    run: (signal) => runRetentionCleanup(config, opts.deps, () => signal.aborted),
  });
  loop.start();
  return true;
}

/** Stop the timers and flag a run in flight to stop at its next batch, then wait
 *  (bounded) for it, so shutdown closes the pool after it rather than under it. */
export async function stopRetentionCleanup(waitMs = RETENTION_CLEANUP_STOP_WAIT_MS): Promise<void> {
  if (!loop) return;
  if (!(await settleWithin(loop.stop(), waitMs))) log.warn("Shutdown: timed out waiting for the retention cleanup");
}
