import type { Api } from "grammy";
import type { BotConfig } from "../bots/config.ts";
import type { Watcher, WatcherAlert, WatcherType } from "../types.ts";
import { addNotifiedIds, getWatchersDueNow, updateWatcherLastRun, markWatcherSuccess, recordNotifiedIds } from "../db/watchers.ts";
import { inQuietHours, isQuietHours } from "./quiet-hours.ts";
import { isScheduledTimeDue, osloSlotMs, setTimeOf } from "./schedule.ts";
import { computeWatcherTimeoutMs, TICK_TIMEOUT_MS } from "./timeout.ts";
import { checkEmail, type WatcherCheckResult } from "./email.ts";
import { checkNews } from "./news.ts";
import { checkX } from "./x.ts";
import { checkAnthropic } from "./anthropic.ts";
import { checkWikiGardener } from "./wiki-gardener.ts";
import { checkWikiLinter } from "./wiki-linter.ts";
import { checkWikiCommitter } from "./wiki-committer.ts";
import { checkConsolidationGardener } from "./consolidation-gardener.ts";
import { checkYouTubeDiscovery } from "./youtube-discovery.ts";
import { shouldSkipWikiDraftingRun } from "./wiki-drafting.ts";
import { markRunHealth, handleWatcherFailure, retryFailureAlerts, DEFAULT_NOTIFY_DEPS, type RetryStep } from "./run-health.ts";
import { HEALTH_ALERT_SOURCE } from "./source-health.ts";
import { alertRoute, digestSlots, itemMode } from "./alert-route.ts";
import { X_ITEM_ID_PREFIX } from "./digest-items.ts";
import { holdAlerts } from "../db/held-alerts.ts";
// Moved to a leaf module so `run-health.ts` can format an escalation without
// importing this file (and with it every checker). Re-exported: `runner.ts` has
// been its import site since it was written.
import { formatAlerts } from "./format-alerts.ts";
export { formatAlerts };
import { isWikiReadonly, WIKI_READONLY_REASON } from "../wiki/readonly.ts";
import { activityLog } from "../observability/activity-log.ts";
import { agentStatus, getConnectorLabel, createProgressCallback } from "../observability/agent-status.ts";
import { DEFAULT_MODEL, type HaikuTelemetry, type HaikuUsage } from "../scheduler/executor.ts";
import { loadConfig } from "../config.ts";
import { saveMessage } from "../db/messages.ts";
import { getActiveThreadId } from "../db/threads.ts";
import { getUserSettings } from "../db/user-settings.ts";
import { sendTelegramMarkdown } from "../bot/telegram-send.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { getSlackApp } from "../slack/registry.ts";
import { makePostToChannel } from "../slack/cache.ts";
import { Tracer, type TraceContext } from "../tracing/index.ts";
import { getLog } from "../logging.ts";

const log = getLog("watchers");

/** Injected so `finishWatcherRun`'s watermark write has a unit-test seam. */
export interface FinishRunDeps {
  updateWatcherLastRun: typeof updateWatcherLastRun;
  markWatcherSuccess: typeof markWatcherSuccess;
}
const DEFAULT_FINISH_DEPS: FinishRunDeps = { updateWatcherLastRun, markWatcherSuccess };

/**
 * Close out a DELIVERED run: advance the cadence, and record the coverage
 * watermark if the checker claimed one.
 *
 * A function with injected deps rather than two statements inline, because the
 * watermark half is otherwise the single line that makes this whole feature
 * exist — delete it and `last_success_at` stays NULL forever, the email checker
 * takes the date-only query on every tick, and the change is inert with `tsc`
 * and the entire suite green. That is this repo's named recurring defect, and
 * `runWatchers` has no other seam a unit test can reach (`runner.test.ts`
 * deliberately avoids `mock.module` in its chunk).
 *
 * Callers must only reach this AFTER the alerts are out: the watermark says
 * "everything in that window has been dealt with", and the next query steps over
 * everything older.
 *
 * The write is non-fatal — the alerts are already delivered, so failing the run
 * over a bookkeeping UPDATE would turn a degraded state into a broken one. That
 * matters most on a box running this before `bun run db:migrate` applied 069:
 * no column, so every call throws, and swallowing degrades the email checker to
 * the pre-PR date-only query rather than breaking it. It is also why the write
 * is NOT folded into `updateWatcherLastRun`, which every watcher of every type
 * calls on every outcome — folded in, an unmigrated box threw on all three of
 * its call sites, `last_run_at` never advanced, and every enabled watcher was
 * re-dispatched on every 60s tick.
 */
/**
 * The watermark a completed run may record.
 *
 * `quietHoursSuppressed` is a RUN-EXEMPT type whose user-facing send was
 * deliberately skipped (`wiki-committer` today). Coverage must not be claimed
 * there: the checker ran, but the alerts did not go out, so `finishWatcherRun`'s
 * "only after the alerts are out" contract is not met. Inert while only the
 * email checker claims coverage and email is not exempt — but it is the one live
 * path that would otherwise re-open the deliver-then-record ordering the moment a
 * coverage-claiming checker joins QUIET_HOURS_RUN_EXEMPT.
 */
export function coverageToRecord(coveredFrom: Date | null, quietHoursSuppressed: boolean): Date | null {
  return quietHoursSuppressed ? null : coveredFrom;
}

export async function finishWatcherRun(
  watcherId: string,
  notifiedIds: string[],
  coveredFrom: Date | null,
  deps: FinishRunDeps = DEFAULT_FINISH_DEPS,
): Promise<void> {
  await deps.updateWatcherLastRun(watcherId, notifiedIds);
  if (!coveredFrom) return;
  try {
    await deps.markWatcherSuccess(watcherId, coveredFrom);
  } catch (err) {
    log.warn(
      "Could not record watcher success watermark ({error}) — the email checker's next tick falls back to " +
        "the date-only Gmail query (the whole day's unread pile). If this says the last_success_at column " +
        "is missing, migration 069 has not been applied to this database.",
      { watcherId, error: err instanceof Error ? err.message : String(err) },
    );
  }
}

/** Running token/cost totals across a checker's (possibly multiple) spawnHaiku
 *  calls — x/anthropic make a gate + a digest/capture call per run, so the
 *  runner sums them here before stamping the total onto the `watcher:<type>`
 *  span + the `/agents` card. `model` reflects the LAST call; `costUsd` stays
 *  `undefined` until a call reports one (direct-SDK Haiku backends never do),
 *  so a real summed `0` is distinguishable from "no cost seen". */
export interface WatcherUsageAcc {
  inputTokens: number;
  outputTokens: number;
  numTurns: number;
  calls: number;
  /** Failed spawnHaiku attempts (timeout / exit / parse) — fired via
   *  `onModelError`, the failure counterpart to `calls` (which only counts
   *  successes). Lets the span record "attempted a model call that failed"
   *  even though checkers swallow gate/digest errors and finish `ok`. */
  errors: number;
  model: string | undefined;
  costUsd: number | undefined;
}

export function newWatcherUsage(): WatcherUsageAcc {
  return { inputTokens: 0, outputTokens: 0, numTurns: 0, calls: 0, errors: 0, model: undefined, costUsd: undefined };
}

/** Fold one `spawnHaiku` call's usage into the accumulator (mutates in place). */
export function accumulateWatcherUsage(acc: WatcherUsageAcc, u: HaikuUsage): void {
  acc.inputTokens += u.inputTokens;
  acc.outputTokens += u.outputTokens;
  if (u.numTurns != null) acc.numTurns += u.numTurns;
  // Only a reported cost advances the sum, so all-undefined calls leave costUsd
  // undefined (⇒ dash on /agents) while a genuine 0 stays 0 (⇒ $0.00).
  if (u.costUsd != null) acc.costUsd = (acc.costUsd ?? 0) + u.costUsd;
  acc.model = u.model;
  acc.calls++;
}

// IDs + content hashes share this rolling array. Sized so the anthropic Weekly
// digest's dedup window survives two busy runs: each can track up to
// DIGEST_MAX_TIER1 (12 feeds × 20) + 1 Tier-2/digest ids ≈ 241, and its
// lookbackDays (16) spans two 7-day runs — at 400, ~82 of the older run's ids
// were evicted and could re-surface as duplicates.
const MAX_NOTIFIED_IDS = 600;

// Watcher types whose checker's side effect is NOT a user notification — the
// `wiki-committer` sweeps a git commit, not a Telegram ping. Quiet hours must not
// suppress the RUN itself (an hour-9 sweeper would never fire under the common
// overnight 22–08 window); only the user-facing ALERT send is suppressed during
// quiet hours (see `runWatchers`). Mirrors `dedupContentHash`'s per-type list.
const QUIET_HOURS_RUN_EXEMPT: ReadonlySet<Watcher["type"]> = new Set(["wiki-committer"]);

/** True when a watcher type still RUNS during the owner's quiet hours (its side
 *  effect isn't a notification) — its user-facing alert send is suppressed
 *  instead of the whole run being skipped. */
export function isQuietHoursRunExempt(type: Watcher["type"]): boolean {
  return QUIET_HOURS_RUN_EXEMPT.has(type);
}

/**
 * True when a row with a set hour meets its owner's quiet hours and can start later instead. It is
 * then left alone, not marked as run: a weekly row marked at 23:00 lost its week. It starts the next
 * time its hour has passed outside the quiet hours.
 *
 * Not when every start from its hour to midnight is quiet too. Waiting would never end and nothing
 * would show it, so that row is skipped and marked as before, which leaves a trace each time.
 */
export async function waitsOutQuietHours(w: Watcher, now: number): Promise<boolean> {
  const at = setTimeOf(w);
  if (!at || isQuietHoursRunExempt(w.type)) return false;
  const settings = await getUserSettings(w.userId);
  if (!inQuietHours(settings, new Date(now))) return false;
  for (let hour = at.hour; hour < 24; hour++) {
    if (!inQuietHours(settings, new Date(osloSlotMs(now, hour, hour === at.hour ? at.minute : 0, 0)))) return true;
  }
  return false;
}

/**
 * Per-watcher safety-net timeout — see `./timeout.ts` for the rationale and the
 * formula. Re-exported here only for backwards compatibility with this module's
 * long-standing import site: **new importers should take it from `./timeout.ts`
 * directly** (as `checkX` does — importing it from here would close a
 * `runner → x → runner` cycle). `TICK_TIMEOUT_MS` and `WATCHER_TIMEOUT_MARGIN_MS`
 * live there too and are deliberately NOT re-exported here.
 */
export { computeWatcherTimeoutMs };

// ── In-flight checker guard (concurrent-duplicate prevention) ────────────────
//
// The scheduler tick races `runWatchers` against TICK_TIMEOUT_MS (10 min) and
// releases `tickRunning` when the RACE settles — but an orphaned checker (a
// 20-min gardener, a wedged MCP subprocess) keeps running past that. Because
// `force_next_run`/`last_run_at` only change at run END, the next tick re-selects
// the same watcher and would dispatch a CONCURRENT duplicate. This module-level
// guard skips the duplicate dispatch until both the RAW `runChecker(...)` promise
// has settled (NOT the timeout-raced one — that would release while the orphan
// still runs) and the run has made its last write: a run still sending has not
// recorded its alerts, so a second one would send them again.

interface InFlightEntry {
  startedAt: number;
  token: number;
  /** Set when the checker settles while its run goes on to send and record. */
  settledAt?: number;
}
/** How long the part of a run after its checker may hold the slot: longer than the 500 s
 *  after which grammY gives up an unanswered call. A run that posts to Slack can outlive it:
 *  that client retries for 15 to 30 minutes per channel. */
const RUN_TAIL_MAX_MS = TICK_TIMEOUT_MS;
const checkerInFlight = new Map<string, InFlightEntry>();
let checkerTokenSeq = 0;

/** Test-only: clear the in-flight guard between cases. */
export function __resetCheckerGuardForTest(): void {
  checkerInFlight.clear();
  checkerTokenSeq = 0;
}

/**
 * Try to claim the in-flight slot for a watcher's checker. Returns a `token`
 * (pass to {@link releaseChecker} when checker and run are both done) plus a
 * `forced` flag, or `null` when a live dispatch already holds the slot (caller
 * must skip). A slot older than 2× the watcher timeout, or one whose checker
 * settled {@link RUN_TAIL_MAX_MS} ago, is force-reclaimed with `forced: true` — an
 * escape hatch for a checker (wedged MCP subprocess), send or write that never
 * settles and would otherwise park that watcher until restart. The reclaim mints a
 * fresh token, so the stale run's late release (old token) becomes a no-op and
 * can't free the new dispatch's slot.
 */
export function claimChecker(
  watcherId: string,
  timeoutMs: number,
  now: number = Date.now(),
): { token: number; forced: boolean } | null {
  const existing = checkerInFlight.get(watcherId);
  const held = existing && (existing.settledAt === undefined
    ? now - existing.startedAt < 2 * timeoutMs
    : now - existing.settledAt < RUN_TAIL_MAX_MS);
  if (held) return null;
  const token = ++checkerTokenSeq;
  checkerInFlight.set(watcherId, { startedAt: now, token });
  return { token, forced: !!existing };
}

/** The checker is done and its run goes on: the slot's age counts from here, under
 *  {@link RUN_TAIL_MAX_MS}. Like {@link releaseChecker}, a no-op for a stale token. */
export function markCheckerSettled(watcherId: string, token: number, now: number = Date.now()): void {
  const cur = checkerInFlight.get(watcherId);
  if (cur && cur.token === token) cur.settledAt = now;
}

/** Release the in-flight slot, but only if `token` still owns it (a stale
 *  orphan's late release is a no-op after a force-reclaim). */
export function releaseChecker(watcherId: string, token: number): void {
  const cur = checkerInFlight.get(watcherId);
  if (cur && cur.token === token) checkerInFlight.delete(watcherId);
}

/**
 * Races `work` against a timeout, clearing the timer when either settles. After
 * a timeout the orphaned `work` keeps running (a checker subprocess can't be
 * cancelled), but its late rejection is still observed by this `Promise.race`
 * subscription, so it won't surface as an unhandledRejection.
 */
export function withWatcherTimeout<T>(work: Promise<T>, watcherName: string, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Watcher "${watcherName}" timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Content-based dedup hash, extracted from the summary text itself.
 * Extracts sender name (from "Fra/From: X —" pattern) + proper nouns.
 * These survive Haiku's translation between runs.
 * Prefixed with "h:" to distinguish from message IDs in the shared array.
 */
export function contentHash(alert: WatcherAlert): string | null {
  const text = alert.summary;
  if (!text) return null;

  // Extract sender from summary: "**Fra:** Sender Name — ..." or "From: Sender — ..."
  const senderMatch = text.match(/(?:Fra|From)[:\s*]*\s*(.+?)\s*[—\-–]/i);
  const sender = senderMatch?.[1]?.trim().toLowerCase() ?? "";

  // Extract proper nouns from the rest (after the —)
  const afterDash = text.split(/[—\-–]/).slice(1).join(" ");
  const nouns = extractProperNouns(afterDash);

  const fingerprint = `${sender}|${nouns.join(",")}`;
  if (!sender && nouns.length === 0) return null;
  return `h:${Bun.hash(fingerprint)}`;
}

/**
 * The dedup hash for ONE alert, or null when content-hash dedup must not apply to it.
 *
 * Content-hash dedup exists to catch LLM-resummarized items (email/news/x) whose wording
 * — and thus their alert id/text — drifts between runs. It is wrong wherever the id is
 * already a complete dedup key, because then it only adds false drops and doubles slot
 * use in the `MAX_NOTIFIED_IDS` window:
 * - **anthropic**: ids are stable canonical GitHub URLs, and two distinct commits ("Update
 *   README") fingerprint identically.
 * - **wiki-gardener / consolidation-gardener**: the id is already per-run-unique (it embeds
 *   the persisted proposal ids) while the summary names the same topic/cluster labels every
 *   run — content-hash would false-drop a legitimate weekly notification.
 * - **wiki-linter / wiki-committer**: the id is per-day-stable and the summary repeats
 *   verbatim across runs whenever the underlying counts are unchanged ("Wiki lint: 3
 *   broken links, …" for the linter, "Swept N uncommitted wiki file(s) …" for the
 *   committer), so content-hash would wrongly suppress a recurring report.
 *
 * The last clause is PER-ALERT, not per-type, and that distinction is load-bearing.
 * `HEALTH_ALERT_SOURCE` alerts (`source-health.ts` / `run-health.ts`) all share one prose
 * skeleton — "⚠️ **Watcher health** — `<watcher>` source `<key>` has been **error** … The
 * watcher itself is running fine" — which carries no `Fra|From … —` sender and yields the
 * same proper nouns for every source of a watcher. Measured over real `buildHealthAlerts`
 * output for the X row: four DISTINCT records (two `x:digest` episodes, `x:capture-gate`,
 * `x:author-scores`) → 4 distinct ids but **1 distinct hash**. So on any watcher not in the
 * type list above, the first health escalation stored a hash that silently swallowed every
 * later escalation from a different source — and the 24-run re-escalation nag — until it
 * aged out of the 600-entry window: days, on a row like X, depending on how fast that
 * watcher's ordinary alerts turn the window over (not measured — the eviction rate is a
 * function of live alert volume, not of anything in this file). Their ids are already
 * episode+bucket-stable by construction (`healthAlertId`), so id-dedup is complete and the
 * hash adds nothing but the false drop. The type list is deliberately NOT extended with
 * `x`: `x-digest-${Date.now()}` is per-run unique, so content-hash is the only thing
 * catching a re-summarised identical digest there.
 *
 * An X post handed over as its own alert (`x-item:<post id>`) skips the hash too: its id is a
 * complete key, also when another post names the same people.
 *
 * A mail's hash is always recorded and not always compared, see {@link hashMayDrop}.
 */
export function dedupContentHash(
  watcherType: WatcherType,
  alert: WatcherAlert,
): string | null {
  const skipForType =
    watcherType === "anthropic" ||
    watcherType === "wiki-gardener" ||
    watcherType === "wiki-linter" ||
    watcherType === "wiki-committer" ||
    watcherType === "consolidation-gardener";
  const isXItem = watcherType === "x" && alert.id.startsWith(X_ITEM_ID_PREFIX);
  if (skipForType || isXItem || alert.source === HEALTH_ALERT_SOURCE) return null;
  return contentHash(alert);
}

/**
 * Whether the content hash alone may drop this alert. For a mail it catches one thing, the same mail
 * offered again under a garbled id: two mails from one sender often share a hash. So only a mail
 * whose id the search did not return, never one where that is unknown, and never an urgent one.
 */
function hashMayDrop(watcherType: WatcherType, alert: WatcherAlert): boolean {
  return watcherType !== "email" || (alert.idConfirmed === false && alert.urgency !== "high");
}

/**
 * The runner's dedup filter: drop alerts already notified by id, then by content hash.
 * Extracted so the real filter (not a re-implementation of it) is unit-testable — the
 * per-alert `watcher-health` exemption above is invisible from `contentHash` alone.
 */
export function filterUnseenAlerts(
  watcherType: WatcherType,
  alerts: WatcherAlert[],
  known: ReadonlySet<string>,
  tag: string,
): WatcherAlert[] {
  return alerts.filter((a) => {
    if (known.has(a.id)) {
      log.debug("Dedup: skipped by ID \"{id}\"", { botName: tag, id: a.id });
      return false;
    }
    const hash = dedupContentHash(watcherType, a);
    if (hash && known.has(hash) && hashMayDrop(watcherType, a)) {
      log.info("Dedup: skipped {type} alert by content hash {hash}", { botName: tag, type: watcherType, hash });
      return false;
    }
    log.debug("Dedup: NEW alert id=\"{id}\" hash={hash} — \"{summary}\"", { botName: tag, id: a.id, hash, summary: a.summary.slice(0, 60) });
    return true;
  });
}

/**
 * What ONE run appends to `lastNotifiedIds`: each alert's id, its content hash when
 * `dedupContentHash` yields one, and any `trackingIds` the checker asked to persist.
 *
 * Extracted from `runWatchers` (which no unit test can reach — it needs the DB, the
 * Telegram api and a full `BotConfig`) so the PERSISTENCE half of the health-alert
 * exemption is testable too. Both halves must agree: `filterUnseenAlerts` not dropping a
 * health alert is worth nothing if this one still writes the colliding hash, since the
 * hash written by run 1 is what run 2's filter reads.
 */
export function notifiedEntriesFor(watcherType: WatcherType, alerts: WatcherAlert[]): string[] {
  return alerts.flatMap((a) => {
    const hash = dedupContentHash(watcherType, a);
    const extras = a.trackingIds ?? [];
    return hash ? [a.id, hash, ...extras] : [a.id, ...extras];
  });
}

/** {@link notifiedEntriesFor} without the content hashes. */
function notifiedIdsOnly(alerts: WatcherAlert[]): string[] {
  return alerts.flatMap((a) => [a.id, ...(a.trackingIds ?? [])]);
}

/** By watcher: the ids of alerts that are out and may not be on its row, because a write of them
 *  failed or has no answer yet. The watcher's next run counts them as known. A restart loses them. */
const unwrittenIds = new Map<string, string[]>();

function withUnwrittenIds(watcher: Watcher): Watcher {
  const missing = (unwrittenIds.get(watcher.id) ?? []).filter((id) => !watcher.lastNotifiedIds.includes(id));
  return missing.length === 0 ? watcher : { ...watcher, lastNotifiedIds: [...watcher.lastNotifiedIds, ...missing] };
}

/** Every write of a watcher's ids: `write` gets the newest {@link MAX_NOTIFIED_IDS}, which stay known if it fails. */
async function writeIds(watcherId: string, ids: string[], write: (ids: string[]) => Promise<void>): Promise<void> {
  const newest = ids.slice(-MAX_NOTIFIED_IDS);
  // The ids another run of this watcher could not write: one can start while an older run hangs.
  const others = () => (unwrittenIds.get(watcherId) ?? []).filter((id) => !ids.includes(id));
  unwrittenIds.set(watcherId, [...newest, ...others()]);
  await write(newest);
  unwrittenIds.set(watcherId, others());
}

/** Send the bot's failure alerts that wait, and record them as a run does. */
export function sendWaitingFailureAlerts(api: Api, botName: string): RetryStep {
  return retryFailureAlerts(api, botName, async (watcherId, ids) => {
    // Known until a later run has written them: one under way read the row without them, and
    // its own write takes them off again.
    unwrittenIds.set(watcherId, [...(unwrittenIds.get(watcherId) ?? []), ...ids]);
    try {
      await addNotifiedIds(watcherId, ids);
    } catch (err) {
      log.error("A late failure alert is not recorded yet: {error}", { botName, watcherId, error: err instanceof Error ? err.message : String(err) });
    }
  });
}

/** Extract proper nouns: ALL-CAPS words, mid-sentence capitalized words, long numbers */
export function extractProperNouns(text: string): string[] {
  const words = text.split(/[\s,;:—–\-\(\)\/]+/).filter((w) => w.length > 1);
  const tokens: string[] = [];
  let skippedFirst = false;
  for (const word of words) {
    if (/^[A-ZÆØÅÜ]{2,}$/.test(word)) {
      tokens.push(word.toLowerCase());             // ALL CAPS: AS, AB, NASA
    } else if (/^[A-ZÆØÅÜ][a-zæøåü]{2,}/.test(word)) {
      if (!skippedFirst) { skippedFirst = true; continue; } // Skip sentence-initial cap
      tokens.push(word.toLowerCase());
    } else if (/^\d{3,}$/.test(word)) {
      tokens.push(word);                           // Order IDs, numbers
    }
  }
  return tokens.sort();
}

/**
 * The watchers to start this tick: forced ones, and those whose time has come (schedule.ts) and that
 * the owner's quiet hours do not hold back. Its own function, so the scheduler can ask before it
 * opens a trace and hand the list to `runWatchers`.
 */
export async function getDueWatchers(botName: string): Promise<Watcher[]> {
  const now = Date.now();
  const due = (await getWatchersDueNow(botName)).filter((w) => w.forceNextRun || isScheduledTimeDue(w, now));
  // Settings that cannot be read (a time zone that is none) hold nothing back: the run meets the same
  // fault and records it on its own row. Thrown here, it would stop the whole tick for every owner.
  const held = await Promise.all(due.map((w) => !w.forceNextRun && waitsOutQuietHours(w, now).catch(() => false)));
  return due.filter((_, i) => !held[i]);
}

/**
 * Truthful connector label + model for a watcher run's `/agents` card.
 *
 * The `email`/`x`/`anthropic` checkers all run via `spawnHaiku`, which
 * UNCONDITIONALLY spawns the Claude CLI (`claude -p`) with `config.model ??
 * DEFAULT_MODEL` — it never consults the Haiku router — so the CLI ("Claude
 * Code") label is always correct regardless of the bot's *chat* connector or the
 * `HAIKU_BACKEND` resolution. Stamping the bot's chat connector/model here (the
 * pre-fix behaviour) was an active lie: jarvis chats on `claude-sdk` /
 * `claude-sonnet-5-6` but its email watcher spawns the CLI on Haiku.
 *
 * `wiki-gardener` is genuinely mixed — a Haiku cluster (`callHaikuWithFallback`)
 * plus a bot-connector draft (`executeOneShot` on `botConfig.connector`). The
 * draft is the dominant work, so it's labelled from the bot's own
 * connector/model (matching what `executeOneShot` actually runs).
 *
 * `news` + `wiki-linter` run no model at all — return `null` so no (false) chip
 * is stamped.
 */
export function watcherConnectorInfo(
  watcher: Pick<Watcher, "type" | "config">,
  botConfig: { connector?: string; model?: string },
  botFallbackModel?: string,
): { label: string; model?: string } | null {
  switch (watcher.type) {
    case "email":
    case "x":
    case "anthropic": {
      const model = (watcher.config as { model?: string } | undefined)?.model ?? DEFAULT_MODEL;
      return { label: getConnectorLabel("claude-cli"), model };
    }
    case "wiki-gardener":
    case "consolidation-gardener":
      // Both draft via executeOneShot on the bot's own connector (the dominant
      // work) — label from the bot's connector/model, like wiki-gardener.
      return {
        label: getConnectorLabel(botConfig.connector ?? "claude-cli"),
        model: botConfig.model ?? botFallbackModel,
      };
    case "youtube-discovery":
      // Two `callHaikuWithFallback` calls per seed: the bot's Haiku router picks the
      // backend at call time, so no single connector or model is truthful here.
      return { label: "Haiku router" };
    default:
      // news, wiki-linter, wiki-committer — no AI model runs.
      return null;
  }
}

/**
 * Send an alert as one or more Telegram messages (a weekly X digest outgrew the
 * 4096-char cap, 2026-11-24). A first-message failure throws, so the run's catch
 * retries cleanly; a later one ends the send and the alert counts as delivered.
 * The sender is shared with scheduled tasks and goal reminders.
 */
export const sendAlertToTelegram = sendTelegramMarkdown;

/** `alertsTried`: by watcher, the id of the failure alert that this tick has tried already. */
export async function runWatchers(
  api: Api, botConfig: BotConfig, traceContext?: TraceContext, prefetchedDue?: Watcher[], alertsTried?: ReadonlyMap<string, string>,
): Promise<void> {
  const tag = botConfig.name;
  // Fallback model for the wiki-gardener's bot-connector draft (mirrors every
  // other setConnectorInfo caller passing config.claudeModel). Resolved once per
  // batch; degrades to undefined if config can't load (botConfig.model still wins).
  let botFallbackModel: string | undefined;
  // Whether emitted tool spans capture tool outputs (mirrors the chat path's
  // config.tracingCaptureToolOutputs). Resolved once per batch alongside the
  // fallback model; degrades to false if config can't load.
  let captureToolOutputs = false;
  try {
    const cfg = loadConfig();
    botFallbackModel = cfg.claudeModel;
    captureToolOutputs = !!cfg.tracingCaptureToolOutputs;
  } catch {
    botFallbackModel = undefined;
  }
  const dueWatchers = prefetchedDue ?? (await getDueWatchers(tag));
  if (dueWatchers.length > 0) {
    log.info("Running {count} due watcher(s)", { botName: tag, count: dueWatchers.length });
  }

  // Run all due watchers concurrently. Each carries its own requestId
  // (agent-status is per-request since #168) and its own Tracer, so parallel
  // runs no longer clobber each other's progress; the per-watcher timeout +
  // catch keep one slow or failing watcher from blocking the rest. allSettled
  // because each iteration is self-contained error-wise — one rejection must
  // never skip the others.
  await Promise.allSettled(dueWatchers.map(async (dueWatcher) => {
    const watcher = withUnwrittenIds(dueWatcher);
    const forced = watcher.forceNextRun;
    let wt: Tracer | undefined;
    if (traceContext) {
      wt = new Tracer(`watcher:${watcher.type}`, {
        botName: tag,
        userId: watcher.userId,
        traceId: traceContext.traceId,
        parentId: traceContext.parentId,
        attributes: { watcherName: watcher.name },
      });
    }

    let requestId: string | undefined;
    // True when the owner is in quiet hours AND this watcher type is exempt from
    // the whole-run skip (wiki-committer): the checker runs, but its user-facing
    // Telegram/Slack send is suppressed below.
    let quietHours = false;
    // Accumulate token usage across a checker's spawnHaiku calls. x/anthropic make
    // MULTIPLE calls (gate + digest / capture gate) per run, so sum here; the total
    // is stamped onto the `watcher:<type>` span + the Running card. Declared OUTSIDE
    // the try so the catch can stamp what a failed run already spent — a checker can
    // fail long after its model call succeeded and was billed.
    const usage = newWatcherUsage();
    // The ids to have on the row, also when this run fails: the known ones and what the run is done with.
    // Its held alerts are safe in the queue, and an X or Anthropic digest id is made from the clock,
    // so the next run would queue them again.
    let doneIds = watcher.lastNotifiedIds;
    // The searches' mail count: still true when the send after them fails.
    let mailsFound: number | null = null;
    /** Set when the alerts are out but not saved. The run then fails, at its end. */
    let unsaved: Error | undefined;
    let runEnded = false;
    let releaseSlot: (() => void) | undefined;
    try {
      // Check quiet hours — skip notifications but still mark as run (forced runs bypass)
      if (!forced) {
        const quiet = await isQuietHours(watcher.userId);
        if (quiet) {
          if (!isQuietHoursRunExempt(watcher.type)) {
            // The quiet hours can begin after `getDueWatchers` looked.
            if (!(await waitsOutQuietHours(watcher, Date.now()))) {
              await writeIds(watcher.id, doneIds, (ids) => updateWatcherLastRun(watcher.id, ids));
            }
            wt?.finish("ok", { type: watcher.type, quietHoursSkipped: true });
            return;
          }
          // Exempt type: run the checker (perform its side effect) but suppress
          // the user-facing alert send until quiet hours end.
          quietHours = true;
        }
      }

      // Concurrent-duplicate guard: an earlier tick's checker may still be in
      // flight (it outran the tick timeout, and last_run_at/force_next_run only
      // change at run END). Skip the duplicate dispatch until it settles.
      // KNOWN/ACCEPTED: a force_next_run set MID-run is effectively dropped —
      // the skipped forced dispatch never runs, and the in-flight run's
      // completion clears the flag. Before this guard the same scenario
      // produced a redundant CONCURRENT duplicate instead; the silent drop is
      // the lesser evil, and it's only reachable for a checker or a send that
      // outlives the 10-min scheduler tick.
      const timeoutMs = computeWatcherTimeoutMs(watcher);
      const claim = claimChecker(watcher.id, timeoutMs);
      if (!claim) {
        log.warn("Watcher \"{name}\" still in flight from an earlier tick — skipping duplicate dispatch", {
          botName: tag,
          name: watcher.name,
        });
        wt?.finish("ok", { type: watcher.type, skippedInFlight: true });
        return;
      }
      if (claim.forced) {
        log.error("Watcher \"{name}\": an earlier run never ended (its checker within 2× its timeout, or its sends and writes within 10 minutes) — force-reclaiming the in-flight guard (wedged subprocess/MCP?) and re-dispatching", {
          botName: tag,
          name: watcher.name,
          watcherId: watcher.id,
        });
      }

      if (forced) log.info("Manual trigger: watcher \"{name}\"", { botName: tag, name: watcher.name });
      agentStatus.set("running_watcher", watcher.name);
      requestId = agentStatus.startRequest(botConfig.name, "running_watcher", undefined, {
        kind: "watcher",
        name: watcher.name || watcher.type,
      });
      const cinfo = watcherConnectorInfo(watcher, botConfig, botFallbackModel);
      if (cinfo) {
        agentStatus.setConnectorLabel(requestId, cinfo.label);
        if (cinfo.model) agentStatus.setModel(requestId, cinfo.model);
      }

      // Telemetry seams for the Haiku-driven checkers (email/x/anthropic): the
      // live progress callback fills this run's `/agents` tool mini-log, `wt`
      // receives tool child spans (Gmail MCP calls etc.) under the `watcher:<type>`
      // span, and onUsage sums token usage. News/wiki-linter/wiki-committer/
      // wiki-gardener checkers ignore it (no spawnHaiku).
      const telemetry: HaikuTelemetry = {
        onProgress: createProgressCallback(requestId, "running_watcher"),
        tracer: wt,
        captureToolOutputs,
        onUsage: (u) => accumulateWatcherUsage(usage, u),
        onModelError: () => { usage.errors++; },
      };

      // Key the guard on the RAW checker promise, created BEFORE the timeout wrap —
      // keying the timeout-raced promise would free the slot while an orphaned
      // checker keeps running. The slot is free when the run has ended too.
      const raw = runChecker(watcher, botConfig, telemetry);
      let checkerSettled = false;
      releaseSlot = () => {
        if (checkerSettled && runEnded) releaseChecker(watcher.id, claim.token);
      };
      void raw.catch(() => {}).finally(() => { // the race below reports a rejection
        checkerSettled = true;
        markCheckerSettled(watcher.id, claim.token);
        releaseSlot!();
      });

      // `coveredFrom` is the checker's own claim that it demonstrably covered
      // its query window; it is consumed AFTER delivery below. Destructured from
      // the return value rather than handed in as a mutable out-param, so that
      // dropping it anywhere in the chain is a compile error rather than a
      // silently inert feature.
      const checked = await withWatcherTimeout(
        raw,
        watcher.name,
        timeoutMs,
      );
      const { alerts, coveredFrom } = checked;
      mailsFound = checked.mailsFound;

      // Filter out already-notified: by message ID and by content hash
      const known = new Set(watcher.lastNotifiedIds);
      const newAlerts = filterUnseenAlerts(watcher.type, alerts, known, tag);

      const visibleAlerts = newAlerts.filter((a) => !a.silent);
      const silentAlerts = newAlerts.filter((a) => a.silent);
      if (silentAlerts.length > 0) {
        log.info("Watcher \"{name}\" tracked {count} silent alert(s) without notification", { botName: tag, name: watcher.name, count: silentAlerts.length });
      }

      // Held alerts are stored first: a send that throws below must not cost them their place.
      const digestOn = digestSlots(botConfig) !== null;
      const route = (a: WatcherAlert) => alertRoute(watcher, a, { forced, digestOn });
      let held = visibleAlerts.filter((a) => route(a) === "held");
      if (held.length > 0) {
        try {
          const stored = await holdAlerts(watcher, held);
          log.info("Watcher \"{name}\" held {count} alert(s) for the next digest ({known} already in the queue)", {
            botName: tag, name: watcher.name, count: held.length, known: stored.filter((r) => !r.held).length,
          });
        } catch (holdErr) {
          log.error("Watcher \"{name}\" could not hold {count} alert(s), sending them now: {error}", {
            botName: tag, name: watcher.name, count: held.length, error: holdErr instanceof Error ? holdErr.message : String(holdErr),
          });
          held = [];
        }
      }
      const atOnce = visibleAlerts.filter((a) => !held.includes(a));

      // Slack gets every alert at once, also those whose Telegram side is held
      // (slackBot overrides which bot's Slack connection to use).
      const slackConfig = watcher.config as { slackChannels?: string[]; slackBot?: string };
      // Never throws: Telegram or the queue has these alerts already.
      const mirrorToSlack = async (mirrored: WatcherAlert[]) => {
        if (!slackConfig.slackChannels?.length) return;
        try {
          await sendToSlackChannels(slackConfig.slackBot || tag, formatAlerts(watcher, mirrored), slackConfig.slackChannels);
        } catch (slackErr) {
          log.error("Watcher \"{name}\" could not post {count} alert(s) to Slack: {error}", {
            botName: tag, name: watcher.name, count: mirrored.length, error: slackErr instanceof Error ? slackErr.message : String(slackErr),
          });
        }
      };
      /** Not at the run's end: what comes before that can take minutes or fail. */
      const recordDone = async (entries: string[]) => {
        doneIds = [...watcher.lastNotifiedIds, ...entries];
        try {
          await writeIds(watcher.id, doneIds, (ids) => recordNotifiedIds(watcher.id, ids));
        } catch (recordErr) {
          log.error("Watcher \"{name}\" could not record its alerts yet: {error}", {
            botName: tag, name: watcher.name, error: recordErr instanceof Error ? recordErr.message : String(recordErr),
          });
        }
      };

      let heldOnSlack: Promise<void> | undefined;
      if (held.length > 0) {
        // No content hash: the model rewords a mail between runs, so an unsent one can get a held one's.
        const unsent = new Set(notifiedIdsOnly(atOnce));
        // Now: the send below can take minutes, and the run after one cut there would queue or
        // send the same alerts again.
        await recordDone(notifiedIdsOnly([...held, ...silentAlerts]).filter((e) => !unsent.has(e)));
        // Now, for the same reason. Not awaited before the send: a Slack that does not answer
        // must not hold back an urgent mail.
        if (!quietHours) heldOnSlack = mirrorToSlack(held);
        activityLog.push(
          "system",
          `Watcher "${watcher.name}" held ${held.length} alert(s)`,
          { userId: watcher.userId, botName: tag, metadata: { totalMs: 0, watcherName: watcher.name, watcherId: watcher.id } as any },
        );
      }

      const newEntries = notifiedEntriesFor(watcher.type, newAlerts);
      if (atOnce.length > 0) {
        // Format as markdown (stored in DB), convert to platform format for send
        const markdown = formatAlerts(watcher, atOnce);

        // Stays undefined when nothing was sent, so the row carries no Telegram id.
        let telegramMessageId: number | undefined;
        if (quietHours) {
          // Quiet-hours exempt watcher (wiki-committer): the sweep already ran;
          // suppress the Telegram/Slack ping but still log + persist so the sweep
          // stays auditable. The user sees it in-thread, not as an overnight ping.
          log.info("Watcher \"{name}\" ran during quiet hours — user-facing alert send suppressed, sweep logged", { botName: tag, name: watcher.name });
        } else {
          agentStatus.set("sending_telegram", watcher.name);
          telegramMessageId = await sendAlertToTelegram(api, watcher.userId, markdown, { botName: tag, name: watcher.name }, {
            silent: atOnce.every((a) => route(a) === "now-silent"),
          });
          await recordDone(newEntries); // first: a failure from here on must not send them again
          await heldOnSlack; // so that the two messages keep their order
          await mirrorToSlack(atOnce);
        }

        // Persist markdown in messages so Claude can reference it in conversation.
        // Save to the user's active thread so the alert is visible in context.
        try {
          const threadId = await getActiveThreadId(watcher.userId, tag);
          await saveMessage({
            userId: watcher.userId,
            botName: tag,
            role: "assistant",
            content: markdown,
            source: `watcher:${watcher.type}`,
            platform: "telegram",
            threadId,
            telegramChatId: watcher.userId,
            telegramMessageId,
          });
        } catch (saveErr) {
          if (quietHours) throw saveErr; // nothing was sent: the row is all the user gets
          unsaved = new Error(`The alerts were sent, but not saved: ${saveErr instanceof Error ? saveErr.message : String(saveErr)}`);
        }

        activityLog.push(
          "system",
          `Watcher "${watcher.name}" sent ${atOnce.length} alert(s)`,
          { userId: watcher.userId, botName: tag, metadata: { totalMs: 0, watcherName: watcher.name, watcherId: watcher.id } as any },
        );
        log.info("Watcher \"{name}\" sent {count} alert(s) to user {userId}", { botName: tag, name: watcher.name, count: atOnce.length, userId: watcher.userId });
      }

      await heldOnSlack;

      // Update last_run_at and keep a rolling window of IDs + content hashes.
      // AFTER delivery, deliberately — see `finishWatcherRun`. An earlier cut
      // wrote the watermark inside the checker, before the send: a Telegram 502
      // then left it advanced over alerts that were neither delivered nor
      // recorded in `lastNotifiedIds`, and the next tick's narrower window
      // stepped straight past them. Unread mail is re-offered by nothing else,
      // so that loss is permanent.
      doneIds = [...watcher.lastNotifiedIds, ...newEntries];
      await writeIds(watcher.id, doneIds, (ids) =>
        finishWatcherRun(watcher.id, ids, coverageToRecord(coveredFrom, quietHours)));
      if (unsaved) throw unsaved; // only now: the alerts are out, and the next run must not send them again
      // Token totals from the checker's spawnHaiku call(s) — stamped onto the
      // span (read back into Recent via getRecentAgentTraces off the childless
      // watcher span's OWN attributes) and onto the Running/completed card.
      const usageMeta = usage.calls > 0
        ? {
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            ...(usage.numTurns > 0 ? { numTurns: usage.numTurns } : {}),
            ...(usage.costUsd != null ? { costUsd: usage.costUsd } : {}),
            ...(usage.model ? { model: usage.model } : {}),
            // Usage comes exclusively from spawnHaiku, which is always the
            // Claude CLI — lets the /traces Backend column label the run.
            connector: "claude-cli",
          }
        : {};
      // Model-call legibility: stamp how many model calls the run made (and how
      // many failed) so a blank Backend cell on /traces can honestly read
      // "no model call" / "model call failed" instead of an ambiguous "-".
      // The gardeners run their models OUTSIDE spawnHaiku (executeOneShot /
      // callHaikuWithFallback never fire onUsage/onModelError), so a 0 here
      // would be a lie for them — skip the stamp entirely; their backend
      // surfaces via the walk lateral over their claude child spans instead.
      const modelCallsBlind =
        watcher.type === "wiki-gardener" || watcher.type === "consolidation-gardener";
      const callMeta = modelCallsBlind
        ? {}
        : {
            modelCalls: usage.calls,
            ...(usage.errors > 0 ? { modelErrors: usage.errors } : {}),
          };
      // The run got all the way here, so the watcher itself is healthy — this is
      // what resets a failure streak (and it must be recorded on a run that found
      // NOTHING too, which is the modal case for email/x).
      await markRunHealth(watcher, "ok");
      // `wt` is a child span sharing the scheduler_tick trace id, so the card's
      // trace link opens the whole tick — coarser than chat's per-request link,
      // but the only handle in scope here.
      agentStatus.completeRequest(requestId, { traceId: wt?.traceId, ...usageMeta });
      wt?.finish("ok", { type: watcher.type, alertsFound: alerts.length, alertsSent: atOnce.length, ...(digestOn && { alertsHeld: held.length }), alertsSilent: silentAlerts.length, ...(mailsFound !== null && { mailsFound }), ...usageMeta, ...callMeta, ...(forced && { manualTrigger: true }) });
    } catch (err) {
      if (requestId) agentStatus.clearRequest(requestId);
      // Stamp whatever the run DID spend before it failed. A checker can fail long
      // after its model call succeeded (the email watcher's Gmail liveness predicate
      // throws on a completed, fully-billed spawn), and the success tail is the only
      // place that used to attach tokens — so those runs vanished from the token
      // surfaces on /agents and /traces. The expensive failures are exactly the ones
      // worth seeing: the tick that motivated the predicate burned 445 603 input
      // tokens looping on ToolSearch. `usage.calls === 0` (no model call reached)
      // stamps nothing, keeping the "no model call" badge honest.
      // Mirrors the success tail's shape exactly — including `costUsd` (the Cost
      // column on /agents is the most legible "this failure was expensive" signal)
      // and `connector` (without it /traces resolves a model but no backend, and
      // renders a bare model id where every successful tick says "Claude Code").
      //
      // Only covers a throw AFTER a completed, billed call: `usage.calls` advances
      // in `onUsage`, which fires on a successful result parse. A Haiku TIMEOUT
      // fires `onModelError` instead, so `calls` stays 0 and this stamps nothing —
      // correct (no usage was ever reported) but worth knowing, since timeouts are
      // the most common watcher failure and stay token-less on both surfaces.
      const failedUsage = usage.calls > 0
        ? {
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            ...(usage.numTurns > 0 ? { numTurns: usage.numTurns } : {}),
            ...(usage.costUsd != null ? { costUsd: usage.costUsd } : {}),
            ...(usage.model ? { model: usage.model } : {}),
            connector: "claude-cli",
            modelCalls: usage.calls,
            ...(usage.errors > 0 ? { modelErrors: usage.errors } : {}),
          }
        : {};
      const ownText = err instanceof Error ? err.message : String(err);
      const errText = unsaved && err !== unsaved ? `${unsaved.message}\n${ownText}` : ownText;
      wt?.error(errText, { ...failedUsage, ...(mailsFound !== null && { mailsFound }) });
      log.error("Watcher \"{name}\" ({watcherId}) failed: {error}", { botName: tag, name: watcher.name, watcherId: watcher.id, error: errText });

      // Record the failure, put a row where a human can see it, and escalate if the
      // streak says so. Never throws (the run already failed; the `last_run_at`
      // advance below must still happen), and returns only the ids it actually
      // DELIVERED — folded into the rolling window with the same slice the success
      // path uses, so an escalation the user has been sent is not re-sent hourly
      // for the rest of the episode.
      const deliveredIds = await handleWatcherFailure(api, watcher, tag, errText, quietHours, {
        ...DEFAULT_NOTIFY_DEPS,
        withKnownIds: withUnwrittenIds,
        // Any other run leaves it to the tick's own step, which does not hold the tick.
        sendsWaiting: forced,
        triedId: alertsTried?.get(watcher.id),
      });

      // Still advance lastRunAt on failure to prevent retry storms
      try {
        await writeIds(watcher.id, [...doneIds, ...deliveredIds], (ids) => updateWatcherLastRun(watcher.id, ids));
      } catch (updateErr) {
        log.error("Failed to update watcher last_run_at after error: {error}", { botName: tag, watcherId: watcher.id, error: updateErr instanceof Error ? updateErr.message : String(updateErr) });
      }
    } finally {
      runEnded = true;
      releaseSlot?.();
    }
  }));
  // The per-watcher phase dial (`set("running_watcher")`/`set("sending_telegram")`)
  // races under parallelism (it's a coarse global indicator), so reset to idle
  // once after the whole batch settles rather than per-watcher — otherwise an
  // early finisher would flip the dial to idle while siblings still run.
  if (dueWatchers.length > 0) agentStatus.set("idle");
}

async function sendToSlackChannels(botName: string, markdown: string, channels: string[]): Promise<void> {
  const slackApp = getSlackApp(botName);
  if (!slackApp) {
    log.warn("Watcher wants to post to Slack but no Slack app registered for bot \"{botName}\"", { botName });
    return;
  }
  const postToChannel = makePostToChannel(slackApp.client, botName);
  const mrkdwn = formatSlackMrkdwn(markdown);
  for (const channel of channels) {
    try {
      await postToChannel(channel, mrkdwn);
    } catch (err) {
      log.error("Failed to post to Slack channel \"{channel}\": {error}", { botName, channel, error: err instanceof Error ? err.message : String(err) });
    }
  }
}

/**
 * The checker seam: every type `runChecker` dispatches, injectable.
 *
 * It began life scoped to the four wiki checkers, for the readonly-guard test —
 * whose claim is about which checker a run REACHES, something an empty return
 * value cannot show, since every checker degrades to `[]` on a degraded bot
 * config. A `mock.module` spy would leak across its `bun test`
 * process into the tests beside it, so the seam is a parameter.
 *
 * It now covers ALL EIGHT because the four without a seam had no dispatch
 * coverage at all: a refactor deleted `case "email"` outright and every tick
 * returned `[]` — read by the runner as a quiet inbox, so run-health saw a
 * healthy run and the user would have silently stopped receiving mail alerts,
 * with tsc clean and the full suite green. Deleting the `news`, `x` or
 * `anthropic` case was equally invisible. Every branch now goes through here and
 * has a test asserting which checker it reaches.
 */
export interface WatcherCheckers {
  checkEmail: typeof checkEmail;
  checkNews: typeof checkNews;
  checkX: typeof checkX;
  checkAnthropic: typeof checkAnthropic;
  checkWikiGardener: typeof checkWikiGardener;
  checkWikiLinter: typeof checkWikiLinter;
  checkWikiCommitter: typeof checkWikiCommitter;
  checkConsolidationGardener: typeof checkConsolidationGardener;
  checkYouTubeDiscovery: typeof checkYouTubeDiscovery;
}

export const DEFAULT_WATCHER_CHECKERS: WatcherCheckers = {
  checkEmail,
  checkNews,
  checkX,
  checkAnthropic,
  checkWikiGardener,
  checkWikiLinter,
  checkWikiCommitter,
  checkConsolidationGardener,
  checkYouTubeDiscovery,
};

/**
 * Dispatch one watcher to its checker. Exported (with the checker seam) for the
 * readonly-guard test — it is the single seam where every scheduled checker is
 * invoked, and the one the manual-trigger route's guard did not cover.
 */
export async function runChecker(
  watcher: Watcher,
  botConfig: BotConfig,
  telemetry?: HaikuTelemetry,
  checkers: WatcherCheckers = DEFAULT_WATCHER_CHECKERS,
): Promise<WatcherCheckResult> {
  // The bot folder is no longer a cwd — it is where a checker's MCP servers and
  // tool permissions are declared (`--mcp-config` / `--settings`). Only the email
  // watcher needs them (Gmail), so only it is handed the dir.
  const botName = botConfig.name;
  // A readonly instance must not DRAFT into a wiki. `POST /api/watchers/:id/trigger`
  // already refuses these two types, but the scheduler reaches the same checkers
  // here — so on a readonly box left with SCHEDULER_ENABLED=true the weekly
  // gardeners kept minting proposals (and spending model calls) that only the
  // write owner can ever apply. `wiki-linter` (report-only) and `wiki-committer`
  // (git, deliberately exempt from the flag) stay unguarded.
  if (shouldSkipWikiDraftingRun(watcher.type, isWikiReadonly())) {
    log.info("Skipping {type} watcher \"{name}\" — {reason}", {
      botName,
      type: watcher.type,
      name: watcher.name,
      reason: WIKI_READONLY_REASON,
    });
    return { alerts: [], coveredFrom: null, mailsFound: null };
  }
  // Email is the ONLY type that reports coverage and a mail count, so it is dispatched here rather
  // than in `dispatchChecker` (whose contract is "alerts only"). Extracting that
  // switch is what deleted this branch once: the refactor dropped `case "email"`,
  // every tick returned `[]` through the `default:` warn, and NOTHING caught it —
  // tsc was silent (`checkEmail` merely became unused, and `noUnusedLocals` is
  // off), the suite stayed green, and the runner reads `[]` as a quiet inbox, so
  // run-health saw a healthy run and the user simply stopped getting mail alerts.
  // That is why every branch below now goes through the injected `checkers` seam
  // and has a test asserting WHICH checker a run reaches.
  if (watcher.type === "email") {
    return await checkers.checkEmail(watcher, botConfig.dir, botName, telemetry);
  }
  return { alerts: await dispatchChecker(watcher, botConfig, botName, telemetry, checkers), coveredFrom: null, mailsFound: null };
}

/** The per-type dispatch for every checker that reports alerts only. `email` is
 *  handled by {@link runChecker} itself because it also reports coverage. */
async function dispatchChecker(
  watcher: Watcher,
  botConfig: BotConfig,
  botName: string,
  telemetry: HaikuTelemetry | undefined,
  checkers: WatcherCheckers,
): Promise<WatcherAlert[]> {
  switch (watcher.type) {
    case "news":
      return await checkers.checkNews(watcher);
    case "x":
      return await checkers.checkX(watcher, botName, telemetry, itemMode(watcher, botConfig));
    case "anthropic":
      return await checkers.checkAnthropic(watcher, telemetry, itemMode(watcher, botConfig));
    case "wiki-gardener":
      // The gardener needs the full BotConfig (wikiDir, connector, gardener block)
      // for executeOneShot — passed through instead of re-running bot discovery.
      // Telemetry threads the runner's `watcher:wiki-gardener` span in as the
      // run's tracer, so stage + draft `claude` child spans attach under it (one
      // connected trace) rather than a disconnected self-minted root. The gardener
      // ignores `onProgress`/`onUsage` (no spawnHaiku) — so its watcher span never
      // becomes token-bearing (tokens ride the `wiki_gardener_*` extractor rows).
      return await checkers.checkWikiGardener(watcher, botConfig, telemetry);
    case "wiki-linter":
      // Report-only lint over the bot's wikiDir — needs the full BotConfig for
      // its wikiDir; never writes to the wiki or DB.
      return await checkers.checkWikiLinter(watcher, botConfig);
    case "wiki-committer":
      // Daily sweeper: commits uncommitted wiki-subtree changes on the default
      // branch. Needs the full BotConfig for its wikiDir + wikiAutoCommit.push.
      return await checkers.checkWikiCommitter(watcher, botConfig);
    case "consolidation-gardener":
      // Weekly consolidation: clusters a wiki's OWN pages and drafts synthesis-page
      // proposals into the gate. Threads the runner's `watcher:consolidation-gardener`
      // span through `telemetry.tracer` so each draft's `claude` child span attaches
      // under it (like wiki-gardener). Resolves the wiki + synthesis bot itself from
      // `watcher.config.wiki`.
      return await checkers.checkConsolidationGardener(watcher, botConfig, telemetry);
    case "youtube-discovery":
      // Weekly: the last 7 days' YouTube summaries, each searched as its own
      // discovery run and stored as a Discover shelf. Health alerts only.
      return await checkers.checkYouTubeDiscovery(watcher, botConfig, telemetry);
    default:
      log.warn("Watcher type \"{type}\" not yet implemented", { type: watcher.type });
      return [];
  }
}


