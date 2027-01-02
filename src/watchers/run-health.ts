/**
 * WATCHER-RUN health — did the run itself get anywhere?
 *
 * WHY THIS EXISTS. `source-health.ts` tracks the sub-sources *inside* a run, which
 * only helps a checker that RETURNS. A checker that THROWS never reaches its
 * recorder, and until now the entire consequence of a throw was one `log.error`
 * line plus a red child span on `/traces` — neither of which anyone sees unless
 * they go looking on purpose.
 *
 * The email watcher is the case that forced it. #434 turned its silent wrong
 * answers (`[]` from a run that never reached Gmail) into loud throws, and the day
 * of organic ticks that followed failed 7 times out of 12 — with the user told
 * nothing, because "loud in the logs" is not loud to a person. That is the same
 * shape as the six-day dead `llms.txt` leg that motivated source-health, one level
 * up: an indicator that stays green because every indicator we render is about
 * something narrower than what broke.
 *
 * Deliberately reuses source-health's `recordOutcome` fold, its nag bucket and its
 * alert-id convention, so the runner's existing `lastNotifiedIds` dedup collapses
 * the hourly repeats with no new bookkeeping — and so the two health surfaces
 * cannot drift into two different definitions of "unhealthy".
 *
 * Stored under its OWN snapshot key. `source:health` is a map the per-source
 * recorder REBUILDS from the sources configured this run, dropping anything it did
 * not mark (a de-configured source must not linger with a frozen chip). A run-level
 * entry written into that map would be deleted by the next anthropic/x run — or,
 * written the other way round, would delete that run's per-source chips.
 *
 * EVERY DB SEAM IS INJECTABLE, and that is not style. A `mock.module` test of this
 * file invalidates `db/*` for its whole `bun test` process; the first
 * cut did exactly that and silently broke six of `x.test.ts`'s assertions. Passing
 * the seams as parameters is the same call `runner.ts` makes for `WatcherCheckers`,
 * for the same reason.
 */
import type { Api } from "grammy";
import type { Watcher, WatcherAlert } from "../types.ts";
import { getWatcherById, getWatcherSnapshot, setWatcherSnapshot } from "../db/watchers.ts";
import { getUserSettings } from "../db/user-settings.ts";
import { saveMessage } from "../db/messages.ts";
import { getActiveThreadId } from "../db/threads.ts";
import { sendTelegramMarkdown } from "../bot/telegram-send.ts";
import { activityLog } from "../observability/activity-log.ts";
import { knownTimeZone, shortDateTime } from "./digest-slots.ts";
import { formatAlerts } from "./format-alerts.ts";
import { inQuietHours } from "./quiet-hours.ts";
import { setTimeOf } from "./schedule.ts";
import { MAX_ATTEMPTS, readSendError } from "./send-error.ts";
import {
  recordOutcome,
  healthLevel,
  isSourceHealthMap,
  HEALTH_ALERT_SOURCE,
  HEALTH_ESCALATE_AFTER,
  HEALTH_RE_ESCALATE_EVERY,
  type HealthLevel,
  type SourceHealth,
  type SourceOutcome,
} from "./source-health.ts";
import { getLog } from "../logging.ts";

const log = getLog("watchers", "run-health");

/** Snapshot key holding one watcher's RUN-level health record. */
export const RUN_HEALTH_KEY = "run:health";
/**
 * Map key inside that snapshot. The value is stored as a one-entry map rather than
 * a bare record so it is shaped exactly like `source:health` — the dashboard reads
 * both through the same guard and renders both as chips.
 *
 * Namespaced rather than a bare `run`, because the dashboard spreads the two maps
 * into one chip list and `healthAlertId` keys on this string: a per-source key that
 * ever happened to be called `run` would both hide the run chip and let a source
 * escalation suppress a run escalation through the shared `lastNotifiedIds` window.
 */
export const RUN_HEALTH_ENTRY = "watcher:run";

/**
 * A watcher this slow gets ONE failure's grace, not three.
 *
 * `HEALTH_ESCALATE_AFTER` is a RUN count — a sane bound at source-health's cadence
 * and nonsense at this one. Three runs is ~3h on the hourly email row but **three
 * weeks** on the five weekly rows (both digests, both gardeners, and the linter),
 * after which the nag bucket would wait 24 more weeks. source-health's own docstring calls out that
 * exact "~24 WEEKS on the weekly one" arithmetic as the bug it fixed for alert IDs;
 * inheriting the threshold wholesale imports it one level up.
 */
export const SLOW_WATCHER_INTERVAL_MS = 24 * 3_600_000;

/**
 * How often this watcher can ACTUALLY run — which is not `intervalMs` whenever
 * `config.hour` is set, because `isScheduledTimeDue` then gates it to once a day.
 * `X Daily Digest` carries `interval_ms: 300000` AND `config.hour: 12`: reading the
 * column alone gives it a 3-run (=3-day) escalation threshold and a 24h staleness
 * window that paints its FIRST failure red — the two exact defects the threshold and
 * the `lastOkAt` seed exist to prevent, surviving on the one row where the column
 * lies about the cadence.
 */
export function effectiveCadenceMs(w: { intervalMs: number; config?: unknown }): number {
  return setTimeOf(w) ? Math.max(w.intervalMs, SLOW_WATCHER_INTERVAL_MS) : w.intervalMs;
}

export function runEscalateAfter(cadenceMs: number): number {
  return cadenceMs >= SLOW_WATCHER_INTERVAL_MS ? 1 : HEALTH_ESCALATE_AFTER;
}

export interface RunHealthDeps {
  getSnapshot: (watcherId: string, key: string) => Promise<unknown | null>;
  setSnapshot: (watcherId: string, key: string, value: unknown) => Promise<void>;
}

const DEFAULT_HEALTH_DEPS: RunHealthDeps = {
  getSnapshot: getWatcherSnapshot,
  setSnapshot: setWatcherSnapshot,
};

function isSourceHealth(v: unknown): v is SourceHealth {
  return !!v && typeof v === "object" && typeof (v as SourceHealth).outcome === "string";
}

/** One watcher's stored run-health record, or undefined when it has none. Throws when it cannot be read. */
async function readRunHealth(watcherId: string, deps: RunHealthDeps = DEFAULT_HEALTH_DEPS): Promise<SourceHealth | undefined> {
  const snap = await deps.getSnapshot(watcherId, RUN_HEALTH_KEY);
  const entry = (snap as Record<string, unknown> | null)?.[RUN_HEALTH_ENTRY];
  return isSourceHealth(entry) ? entry : undefined;
}

/** The same, with undefined for a read that failed too. Never throws. */
export async function loadRunHealth(
  watcherId: string,
  deps: RunHealthDeps = DEFAULT_HEALTH_DEPS,
): Promise<SourceHealth | undefined> {
  try {
    return await readRunHealth(watcherId, deps);
  } catch (err) {
    log.warn("Could not read run health for watcher {watcherId}: {error}", {
      watcherId,
      error: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
}

/**
 * One alert for a watcher whose runs keep failing, or none. PURE — nothing is
 * committed here: the runner only records an id that was sent, and one that was not
 * waits in {@link waitingAlerts}.
 *
 * Says something different from a source-health alert on purpose. That one's
 * closing line is "the watcher itself is running fine"; here the watcher itself is
 * what is not fine, and the user's real question — *am I missing email?* — needs
 * answering explicitly.
 */
/**
 * Stable alert id for one unhealthy EPISODE and nag bucket — source-health's shape
 * (`watcher-health:<watcher>:<key>:<episode>:<bucket>`) with two corrections it
 * cannot make from over there.
 *
 * The BUCKET counts from this watcher's own threshold. `healthAlertId` divides by
 * the shared `HEALTH_ESCALATE_AFTER`, so on a row escalating at 1 the bucket runs
 * -1, -1, 0, 0… — crossing zero at consecutive 3 and firing an undesigned second
 * alert two runs after the first (measured: week 1, week 3, week 27).
 *
 * The EPISODE is `"seed"` for a record whose `lastOkAt` came from the `last_run_at`
 * seed rather than a real `ok` mark. That seed is re-derived from a column the runner
 * ADVANCES on every failure, so if the snapshot write keeps failing the discriminator
 * moves every run, the id is never stable, and `lastNotifiedIds` dedups nothing —
 * measured as one Telegram alert per run under a snapshot-write outage.
 *
 * It reads the flag off the RECORD (`h.seeded`), not from whether THIS call did the
 * seeding: seeding happens only on the run that finds no prior, so a run-local flag
 * flipped the key between run 1 and run 2 and delivered the same episode twice — on
 * every row that escalates at 1, which is eight of the eleven live rows (five weekly,
 * plus the committer and both daily digests).
 *
 * ⚠️ ACCEPTED TRADE, stated because it is not free: while snapshot WRITES are failing
 * nothing persists, `consecutive` is pinned at 1, and the id is therefore constant
 * forever — so after the first delivery a genuinely NEW episode is deduped away for
 * as long as that id sits in the 600-id window. One alert during a Postgres outage
 * beats one per run; it is not the same as being heard about every episode.
 */
export function runHealthAlertId(
  watcherName: string,
  h: SourceHealth,
  escalateAfter: number,
): string {
  const episode = h.lastOkAt == null ? "never" : h.seeded ? "seed" : h.lastOkAt;
  const bucket = Math.floor((h.consecutive - escalateAfter) / HEALTH_RE_ESCALATE_EVERY);
  return `watcher-health:${watcherName}:${RUN_HEALTH_ENTRY}:${episode}:${bucket}`;
}

/** The end of every alert's text. {@link lateSummary} takes it off when it is no longer so. */
const STILL_FAILING = "\nIt is still scheduled and still retrying — but assume anything it watches has gone unreported since then.";

export function buildRunHealthAlert(
  watcherName: string,
  h: SourceHealth,
  now: number,
  escalateAfter: number = HEALTH_ESCALATE_AFTER,
): WatcherAlert[] {
  if (h.outcome === "ok" || h.consecutive < escalateAfter) return [];
  const hours = h.lastOkAt == null ? null : Math.round((now - h.lastOkAt) / 3_600_000);
  // "completed a run", NOT "succeeded": `lastOkAt` is seeded from the row's own
  // `last_run_at` on the first record (see `markRunHealth`), and that column
  // advances on failures too. The weaker claim is the true one for both sources of
  // the timestamp — where "has never succeeded" would be a flat lie on day one
  // about a watcher that has been running for months.
  const since = hours == null ? "has no recorded run before this" : `last completed a run ${hours}h ago`;
  const runs = h.consecutive === 1 ? "1 run" : `${h.consecutive} runs in a row`;
  return [
    {
      id: runHealthAlertId(watcherName, h, escalateAfter),
      source: HEALTH_ALERT_SOURCE,
      sender: "Watcher health",
      subject: `${watcherName}: ${h.consecutive} run(s) failed`,
      summary:
        `⚠️ **Watcher failing** — \`${watcherName}\` has failed **${runs}** ` +
        `and ${since}.` +
        (h.detail ? `\n${h.detail}` : "") +
        STILL_FAILING,
      urgency: "high",
    },
  ];
}

export interface MarkRunHealthResult {
  /** Alerts to deliver — empty on `ok`, and until the streak reaches the threshold. */
  alerts: WatcherAlert[];
  /** The record just written, so a caller can key on `consecutive` without re-reading. */
  health: SourceHealth;
}

/**
 * Fold this run's outcome into the watcher's run-health record, persist it, and
 * return the alerts to deliver.
 *
 * Best-effort by construction: every DB touch is caught, because health is
 * observability and must never break the path it observes — least of all the
 * `catch` block it is called from.
 */
export async function markRunHealth(
  watcher: Pick<Watcher, "id" | "name" | "intervalMs" | "lastRunAt" | "config">,
  outcome: SourceOutcome,
  now: number = Date.now(),
  detail?: string,
  deps: RunHealthDeps = DEFAULT_HEALTH_DEPS,
): Promise<MarkRunHealthResult> {
  let prior = await loadRunHealth(watcher.id, deps);
  // FIRST record: seed `lastOkAt` from the row's own `last_run_at`. Without it the
  // first escalation after deploy says "has never completed a run" about a watcher
  // with months of history — and `healthLevel` reads a null `lastOkAt` as infinite
  // staleness, painting the FIRST failure of a healthy watcher red `stale` rather
  // than amber `warn`. The column is the only evidence that exists before this
  // module has ever run; the alert's wording is chosen to match exactly what it
  // attests (a run completed, not a run succeeded).
  let justSeeded = false;
  if (!prior && watcher.lastRunAt != null) {
    // Only `consecutive` and `lastOkAt` are read back out of this by `recordOutcome`;
    // the `outcome` is inert and deliberately claims nothing (the surrounding comment
    // is explicit that a completed run is not a successful one).
    prior = { outcome: "ok", at: watcher.lastRunAt, consecutive: 0, lastOkAt: watcher.lastRunAt };
    justSeeded = true;
  }
  // Carried forward, and cleared by a real `ok` (which supplies a true `lastOkAt`).
  const stillSeeded = outcome !== "ok" && (justSeeded || prior?.seeded === true);
  const next: SourceHealth = {
    ...recordOutcome(prior, outcome, now, detail),
    ...(stillSeeded ? { seeded: true } : {}),
  };
  const alerts = buildRunHealthAlert(
    watcher.name, next, now, runEscalateAfter(effectiveCadenceMs(watcher)),
  );
  if (alerts.length > 0) {
    log.error("Watcher \"{name}\" has failed {n} consecutive run(s): {detail}", {
      name: watcher.name,
      n: next.consecutive,
      detail: next.detail ?? "no detail",
    });
  }
  try {
    await deps.setSnapshot(watcher.id, RUN_HEALTH_KEY, { [RUN_HEALTH_ENTRY]: next });
  } catch (err) {
    log.error("Failed to persist run health for watcher \"{name}\": {error}", {
      name: watcher.name,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return { alerts, health: next };
}

export interface HealthChip extends SourceHealth {
  key: string;
  level: HealthLevel;
}

/**
 * The chip list `GET /api/watchers` renders: the per-source map and the run-level
 * record merged into one list, run entry FIRST.
 *
 * Pure and here rather than inline in the route, because the route is only reachable
 * with a live Postgres — so every decision in it was mutation-survivable. Measured:
 * reverting the sort, swapping the two spreads, and DELETING the run-health read
 * outright (i.e. removing the chip this whole feature renders) each left the entire
 * suite green.
 *
 * Cadence, not `intervalMs`: `healthLevel`'s staleness window is derived from it, and
 * an hour-gated row's column understates its real period by orders of magnitude —
 * which paints a chip red `stale` on a watcher that ran on schedule this morning.
 */
export function mergeHealthChips(
  runSnap: unknown,
  sourceSnap: unknown,
  watcher: { intervalMs: number; config?: unknown },
  now: number,
): HealthChip[] {
  const merged: Record<string, SourceHealth> = {
    ...(isSourceHealthMap(runSnap) ? runSnap : {}),
    // Source entries win a key collision, which is why the run entry is namespaced —
    // an un-namespaced `run` key could be shadowed by a source of the same name.
    ...(isSourceHealthMap(sourceSnap) ? sourceSnap : {}),
  };
  const cadence = effectiveCadenceMs(watcher);
  return Object.entries(merged)
    .map(([key, h]) => ({ key, ...h, level: healthLevel(h, cadence, now) }))
    // Run health first: it is the one entry that says whether the watcher ran at all,
    // so it must not sort alphabetically into the middle of the per-source chips.
    .sort((a, b) => (a.key === RUN_HEALTH_ENTRY ? -1 : b.key === RUN_HEALTH_ENTRY ? 1 : a.key.localeCompare(b.key)));
}

export interface FailureNotifyDeps extends RunHealthDeps {
  saveMessage: typeof saveMessage;
  getActiveThreadId: typeof getActiveThreadId;
  pushActivity: (type: "error" | "system", text: string, extra: Record<string, unknown>) => void;
  /** The watcher with the ids known right now: a late send may have ended since the run read its row. */
  withKnownIds?: (watcher: Watcher) => Watcher;
  /** This run also sends an alert that waits. Only for a run by hand. */
  sendsWaiting?: boolean;
  /** The id of this watcher's alert that the tick has tried already. This run does not try it again. */
  triedId?: string;
}

export const DEFAULT_NOTIFY_DEPS: FailureNotifyDeps = {
  ...DEFAULT_HEALTH_DEPS,
  saveMessage,
  getActiveThreadId,
  pushActivity: (type, text, extra) => activityLog.push(type, text, extra as never),
};

export type DeliveryOutcome =
  /** Went out to the user on this run. */
  | "sent"
  /** Already delivered on an earlier run — the user HAS been told. */
  | "deduped"
  /** Suppressed by the owner's quiet hours; {@link handleWatcherFailure} keeps it. */
  | "held";

export interface DeliveryResult {
  ids: string[];
  outcome: DeliveryOutcome;
}

/**
 * Deliver a run-health escalation for a watcher whose checker THREW.
 *
 * Separate from the success path's send block rather than shared with it, because
 * the two differ in every way that block is complicated: no content-hash dedup (the
 * id is already episode-stable by construction), no silent alerts, no Slack fan-out
 * (a broken watcher is the owner's problem, not a channel's), and no `alerts.length`
 * bookkeeping to reconcile. Sharing would mean threading four flags through it.
 *
 * Returns the ids it actually DELIVERED, so the caller records only those: an alert
 * suppressed by quiet hours or lost to a Telegram error stays unrecorded and waits for
 * {@link retryFailureAlerts}, which passes `late`.
 *
 * The OUTCOME is returned beside the ids because "sent nothing" has three causes and
 * the caller must treat them differently. Collapsing them into `ids.length === 0`
 * made the steady state of every wedged watcher — the id already delivered, being
 * correctly deduped — report as "escalation not delivered" on every subsequent run:
 * ~23 activity rows a day on the hourly email row, each one claiming the user had not
 * been told when they had.
 */
export async function deliverFailureAlerts(
  api: Api,
  watcher: Watcher,
  tag: string,
  alerts: WatcherAlert[],
  quietHours: boolean,
  deps: FailureNotifyDeps = DEFAULT_NOTIFY_DEPS,
  late = false,
): Promise<DeliveryResult> {
  const known = new Set(watcher.lastNotifiedIds);
  const fresh = alerts.filter((a) => !known.has(a.id));
  if (fresh.length === 0) return { ids: [], outcome: "deduped" };
  // Reachable only for a quiet-hours-RUN-EXEMPT type (today just `wiki-committer`)
  // or a forced manual trigger — every other watcher returns before its checker
  // runs during quiet hours, so its failure path is never entered at all. Kept
  // because the exempt set is a list that grows, and holding is the right behaviour
  // when it does.
  if (quietHours) {
    log.info("Watcher \"{name}\" failure escalation held until quiet hours end", { botName: tag, name: watcher.name });
    return { ids: [], outcome: "held" };
  }

  const markdown = formatAlerts(watcher, fresh);
  const telegramMessageId = await sendTelegramMarkdown(api, watcher.userId, markdown, { botName: tag, name: watcher.name });

  // Persisted like any other proactive message so the bot can answer "why didn't
  // you tell me about X?" with the failure in its own context. Source is
  // `watcher:health`, NOT `watcher:<type>`: it still matches the `watcher:` prefix
  // (so `PROACTIVE_SOURCE_PREFIXES` keeps it out of conversation history and inside
  // the bounded alerts block), but a "Watcher failing" row is no longer
  // indistinguishable from an actual email digest inside that block.
  try {
    const threadId = await deps.getActiveThreadId(watcher.userId, tag);
    await deps.saveMessage({
      userId: watcher.userId,
      botName: tag,
      role: "assistant",
      content: markdown,
      source: "watcher:health",
      platform: "telegram",
      threadId,
      telegramChatId: watcher.userId,
      telegramMessageId,
    });
  } catch (saveErr) {
    // The user has ALREADY been told at this point, so a failed save must not
    // un-record the delivery and re-send the same escalation next hour.
    log.error("Failed to persist watcher failure escalation: {error}", { botName: tag, name: watcher.name, error: saveErr instanceof Error ? saveErr.message : String(saveErr) });
  }

  // Guarded for the same reason the save above is: the user has ALREADY been told,
  // and anything that throws here un-records the delivery and re-sends next run.
  // (Measured with a throwing `pushActivity`: two Telegram messages for one episode.)
  try {
    deps.pushActivity(
      "error",
      `Watcher "${watcher.name}" escalated${late ? " late" : ""}: ${fresh.length} failure alert(s) sent`,
      { userId: watcher.userId, botName: tag, metadata: { totalMs: 0, watcherName: watcher.name, watcherId: watcher.id } },
    );
  } catch (activityErr) {
    log.error("Failed to log watcher failure escalation: {error}", { botName: tag, name: watcher.name, error: activityErr instanceof Error ? activityErr.message : String(activityErr) });
  }
  log.info("Watcher \"{name}\" failure escalation sent{late} to user {userId}", { botName: tag, name: watcher.name, late: late ? " late" : "", userId: watcher.userId });
  return { ids: fresh.map((a) => a.id), outcome: "sent" };
}

/** A failure alert that is not out yet. */
interface WaitingAlert {
  botName: string;
  watcherId: string;
  userId: string;
  name: string;
  alert: WatcherAlert;
  /** The failure the alert is about. */
  failedAt: number;
  tries: number;
  /** The tries that count towards {@link MAX_ATTEMPTS}. */
  refusals: number;
  /** Reads of the watcher's health that failed in a row. */
  unread: number;
  sending: boolean;
}

/** By watcher, so one each. In memory: a restart loses them, and `/status` lists the failure anyway. */
const waitingAlerts = new Map<string, WaitingAlert>();

/** Only this alert: a newer failure may have put its own in its place during the send. */
function forget(waiting: WaitingAlert): void {
  if (waitingAlerts.get(waiting.watcherId) === waiting) waitingAlerts.delete(waiting.watcherId);
}

/** By bot and owner: a wait that Telegram asked for is for the chat, not for the alert it refused. */
const chatWaits = new Map<string, { until: number; awakeUntil: number }>();
const chatKey = (w: { botName: string; userId: string }) => `${w.botName} ${w.userId}`;

/** What is left of the chat's wait, in ms. It is over when either clock says so: one set back must
 *  not make it longer, nor must a sleep, unless the wall clock was ahead when an earlier wait was kept. */
function waitLeft(chat: { botName: string; userId: string }): number {
  const wait = chatWaits.get(chatKey(chat));
  return wait ? Math.min(wait.until - Date.now(), wait.awakeUntil - performance.now()) : 0;
}

function keepWait(chat: { botName: string; userId: string }, ms: number): void {
  // A send that was out meanwhile may bring a shorter one. By each clock the later end counts.
  const { until, awakeUntil } = chatWaits.get(chatKey(chat)) ?? { until: 0, awakeUntil: 0 };
  chatWaits.set(chatKey(chat), { until: Math.max(until, Date.now() + ms), awakeUntil: Math.max(awakeUntil, performance.now() + ms) });
}

type SendResult = DeliveryResult | { ids: string[]; outcome: "failed"; error: string };

/** One send of a waiting alert. Never throws. No answer can mean that Telegram did take it: then it comes twice. */
async function trySend(waiting: WaitingAlert, send: () => Promise<DeliveryResult>): Promise<SendResult> {
  const { botName, name } = waiting;
  waiting.sending = true;
  try {
    const result = await send();
    if (result.outcome !== "held") forget(waiting);
    return result;
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const answeredAt = Date.now();
    const { counts, retryAt } = readSendError(err, answeredAt);
    waiting.tries++;
    if (counts) waiting.refusals++;
    if (retryAt !== null) keepWait(waiting, retryAt - answeredAt);
    if (waiting.refusals >= MAX_ATTEMPTS) {
      forget(waiting);
      log.error("Watcher \"{name}\": failure escalation given up after {count} refusals: {error}", { botName, name, count: waiting.refusals, error });
    } else if (retryAt !== null) {
      log.error("Watcher \"{name}\": failure escalation must wait until {until}: {error}", { botName, name, until: new Date(retryAt).toISOString(), error });
    } else if (waiting.tries % 60 === 1) { // a retry comes every minute
      log.error("Watcher \"{name}\": failure escalation could not be sent, will try again ({tries} tries): {error}", { botName, name, tries: waiting.tries, error });
    }
    return { ids: [], outcome: "failed", error };
  } finally {
    waiting.sending = false;
  }
}

/** The owner's time zone when this alert may be tried now, else null. */
async function dueInZone(waiting: WaitingAlert, botName: string): Promise<string | null> {
  if (waiting.botName !== botName || waiting.sending || waitLeft(waiting) > 0) return null;
  const settings = await getUserSettings(waiting.userId);
  const timezone = knownTimeZone(settings.timezone);
  return inQuietHours({ ...settings, timezone }, new Date()) ? null : timezone;
}

/** Whether {@link retryFailureAlerts} has work now. Without a waiting alert it asks the database nothing. */
export async function hasFailureAlertsDue(botName: string): Promise<boolean> {
  try {
    for (const waiting of waitingAlerts.values()) {
      if ((await dueInZone(waiting, botName)) !== null) return true;
    }
  } catch (err) {
    log.error("Could not read whether a failure escalation may go out, will try again: {error}", { botName, error: err instanceof Error ? err.message : String(err) });
  }
  return false;
}

/** How long a tick waits for its late alerts. An answer normally takes under a second, and grammY waits 500 s for one. */
export const LATE_SEND_WAIT_MS = 5_000;

/** The steps that are not over, each with its bot. */
const stepsOut = new Set<{ botName: string }>();

/** Bots with a late alert still out, for the shutdown: an answer that comes in time is still recorded. */
export function botsSendingLateAlerts(): string[] {
  return [...new Set([...stepsOut].map((s) => s.botName))];
}

/** What one step did, for its span. */
export interface RetryResult {
  alertsSent: number;
  failed: number;
  error?: string;
}

export interface RetryStep {
  /** When the step is over, its last answer included. Never rejects. */
  ended: Promise<RetryResult>;
  /** What the tick waits for, at most {@link LATE_SEND_WAIT_MS}: false when a send is still out. */
  inTime: Promise<boolean>;
  /** The ids of the alerts this step has tried to send, by watcher. It grows until the step is over. */
  tried: ReadonlyMap<string, string>;
}

/**
 * Send the bot's waiting failure alerts. A send that outlasts the tick's wait goes on behind it: its
 * alert stays marked as being sent, so no tick tries it again before it has ended, and no other send
 * starts in this step. `record` gets what went out; it makes the ids known before its first await and
 * must not throw.
 * An alert whose watcher is deleted or switched off is dropped: the owner has dealt with it.
 */
export function retryFailureAlerts(
  api: Api,
  botName: string,
  record: (watcherId: string, ids: string[]) => Promise<void>,
): RetryStep {
  let waited = false;
  const step = { botName };
  stepsOut.add(step);
  const tried = new Map<string, string>();
  const ended = sendWaiting(api, botName, record, () => waited, tried).finally(() => stepsOut.delete(step));
  const inTime = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      waited = true;
      log.warn("A late failure escalation is not over after {seconds} s, the tick goes on without it", { botName, seconds: LATE_SEND_WAIT_MS / 1000 });
      resolve(false);
    }, LATE_SEND_WAIT_MS);
    void ended.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
  return { ended, inTime, tried };
}

async function sendWaiting(
  api: Api, botName: string, record: (watcherId: string, ids: string[]) => Promise<void>, tickWentOn: () => boolean, tried: Map<string, string>,
): Promise<RetryResult> {
  const result: RetryResult = { alertsSent: 0, failed: 0 };
  for (const waiting of [...waitingAlerts.values()]) {
    if (tickWentOn()) break; // the next tick takes the rest
    try {
      const timeZone = await dueInZone(waiting, botName); // again: the sends before it take time
      if (timeZone === null) continue;
      const watcher = await getWatcherById(waiting.watcherId);
      if (!watcher?.enabled) {
        forget(waiting);
        log.info("Watcher \"{name}\" is {state}: its waiting failure escalation is dropped", { botName, name: waiting.name, state: watcher ? "switched off" : "deleted" });
        continue;
      }
      const { alert, failedAt } = waiting; // one failure's text and time, also when a newer one comes now
      const late = { ...alert, summary: await lateSummary(waiting, alert.summary, failedAt, timeZone) };
      const asNamed = { ...watcher, name: waiting.name }; // the text has that name, also after a rename
      // An overlapping tick, a newer failure or a 429 may have come during the reads above.
      if (tickWentOn() || waiting.sending || waitLeft(waiting) > 0 || waitingAlerts.get(waiting.watcherId) !== waiting) continue;
      tried.set(waiting.watcherId, alert.id);
      let recorded: Promise<void> | undefined;
      const sent = await trySend(waiting, async () => {
        const out = await deliverFailureAlerts(api, asNamed, botName, [late], false, DEFAULT_NOTIFY_DEPS, true);
        // Here, so that its id is known before the alert stops waiting.
        if (out.ids.length > 0) recorded = record(waiting.watcherId, out.ids);
        return out;
      });
      if (sent.outcome === "failed") {
        result.failed++;
        result.error = sent.error;
      }
      if (sent.ids.length === 0) continue;
      result.alertsSent++;
      await recorded;
    } catch (err) {
      result.failed++;
      result.error = err instanceof Error ? err.message : String(err);
      log.error("Watcher \"{name}\": its waiting failure escalation could not be tried: {error}", { botName, name: waiting.name, error: result.error });
    }
  }
  return result;
}

/** Failed reads of a watcher's health before its late alert goes out without it. One comes a minute. */
const MAX_UNREAD = 5;

/** The text of a late alert: first when it was written, last what has come since. Throws when that
 *  cannot be read, at most {@link MAX_UNREAD} - 1 times in a row: the alert then waits for the next tick. */
async function lateSummary(waiting: WaitingAlert, summary: string, failedAt: number, timeZone: string): Promise<string> {
  const when = shortDateTime(timeZone);
  const text = `This message is late: it was written on ${when(failedAt)}, when the watcher failed.\n${summary}`;
  let health: SourceHealth | undefined;
  try {
    health = await readRunHealth(waiting.watcherId);
    waiting.unread = 0;
  } catch (err) {
    if (++waiting.unread < MAX_UNREAD) throw err;
    return `${text}\nWhether it has worked again since could not be read.`;
  }
  // A seeded time is that of any run, also a failed one.
  if (!health?.lastOkAt || health.seeded || health.lastOkAt <= failedAt) return text;
  const failing = health.outcome === "ok" ? "" : " Its latest run failed again.";
  return `${text.slice(0, -STILL_FAILING.length)}\nThe watcher has worked again since, on ${when(health.lastOkAt)}.${failing}`;
}

/** Send the alert of a failed run, or leave it waiting. Nothing is awaited between the look at the known
 *  ids and the send, or a late send that ends there would be told twice. */
async function sendOrWait(
  api: Api, watcher: Watcher, tag: string, alert: WatcherAlert, quietHours: boolean, deps: FailureNotifyDeps, now: number,
): Promise<DeliveryResult> {
  if (deps.withKnownIds) watcher = deps.withKnownIds(watcher);
  if (watcher.lastNotifiedIds.includes(alert.id)) return { ids: [], outcome: "deduped" };
  const before = waitingAlerts.get(watcher.id);
  let waiting: WaitingAlert;
  if (before?.alert.id === alert.id) {
    // The same episode: the next try sends the newest text.
    waiting = Object.assign(before, { alert, failedAt: now });
    if (waiting.sending || !deps.sendsWaiting) return { ids: [], outcome: "held" };
  } else {
    waiting = {
      botName: tag, watcherId: watcher.id, userId: watcher.userId, name: watcher.name,
      alert, failedAt: now, tries: 0, refusals: 0, unread: 0, sending: false,
    };
    waitingAlerts.set(watcher.id, waiting);
  }
  // One given up in this tick is new here, and was tried all the same.
  if (deps.triedId === alert.id || waitLeft(waiting) > 0) return { ids: [], outcome: "held" };
  const result = await trySend(waiting, () => deliverFailureAlerts(api, watcher, tag, [alert], quietHours, deps));
  return result.outcome === "failed" ? { ids: [], outcome: "held" } : result;
}

/**
 * The whole failure path in one call, which is what the runner's `catch` makes:
 * record the outcome, put a row where a human can see it, escalate if the streak
 * says so, and hand back the ids the caller must record.
 *
 * It lives here behind injected deps because the runner's catch is otherwise
 * untestable — driving it needs a live DB and a live Telegram `Api`, so every
 * decision it makes would be pinned by nothing. That is exactly the
 * mutation-survivable shape this repo keeps shipping.
 *
 * NEVER THROWS. The run already failed; the caller still has to advance
 * `last_run_at` to prevent a retry storm, and no observability failure may take
 * that away from it.
 */
export async function handleWatcherFailure(
  api: Api,
  watcher: Watcher,
  tag: string,
  errText: string,
  quietHours: boolean,
  deps: FailureNotifyDeps = DEFAULT_NOTIFY_DEPS,
  now: number = Date.now(),
): Promise<string[]> {
  try {
    const { alerts, health } = await markRunHealth(watcher, "error", now, errText, deps);

    let delivered: string[] = [];
    // "Has the user been told about this episode?" — NOT "did something go out this
    // run". A deduped escalation means they were told earlier and the id is doing its
    // job; only a HOLD or a send failure leaves them uninformed.
    let userInformed = false;
    if (alerts.length > 0) {
      const result = await sendOrWait(api, watcher, tag, alerts[0]!, quietHours, deps, now);
      delivered = result.ids;
      userInformed = result.outcome !== "held";
    }

    // The activity row is keyed on whether the user was INFORMED, not on what was
    // due — and not on whether something went out THIS run, which reported every
    // correctly-deduped repeat as an undelivered escalation. Gating it
    // on `alerts.length === 0` was a regression with a nasty shape: past the
    // threshold, a quiet-hours hold or a dead Telegram channel suppressed the row too
    // — so a broken watcher AND a broken notification channel, the state where a
    // fallback surface matters most, showed nothing anywhere but `logs/`. The
    // wiki-committer (the only quiet-hours-exempt type, and the 87-page-loss row) hit
    // that on every failure inside its quiet window.
    //
    // Still deduped for the ordinary case: a continuously wedged watcher writes ONE
    // row per episode rather than one per run — the hourly email row is the worst
    // configured case at 24 rows a day, each fanned as an SSE event to every open
    // dashboard tab. (A FLAPPING watcher does write one per failure: each failure
    // resets the streak, so each is genuinely a new episode.)
    if (!userInformed && alerts.length > 0) {
      // An escalation was due and the user has NOT been told — held by quiet hours, or
      // the send failed. Say so EVERY run, because the channel the dedup relies on is
      // precisely what is not working.
      deps.pushActivity(
        "error",
        `Watcher "${watcher.name}" failed (${health.consecutive} in a row, escalation not delivered): ${errText}`,
        { userId: watcher.userId, botName: tag, metadata: { totalMs: 0, watcherName: watcher.name, watcherId: watcher.id } },
      );
    } else if (!userInformed && health.consecutive === 1) {
      deps.pushActivity(
        "error",
        `Watcher "${watcher.name}" failed: ${errText}`,
        { userId: watcher.userId, botName: tag, metadata: { totalMs: 0, watcherName: watcher.name, watcherId: watcher.id } },
      );
    }
    return delivered;
  } catch (err) {
    log.error("Watcher \"{name}\": failure notification failed: {error}", {
      botName: tag,
      name: watcher.name,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}
