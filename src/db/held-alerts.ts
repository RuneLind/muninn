/**
 * The queue of watcher alerts waiting for a digest (`held_alerts`, migration 099).
 * A row is held, claimed by one tick, then sent, failed or released. Every write
 * after the claim names the claim it belongs to, see {@link ownedRows}.
 */
import { createHash } from "node:crypto";
import type { Watcher, WatcherAlert } from "../types.ts";
import type postgres from "postgres";
import { assertRetentionWindow, deleteInBatches, type BatchedDeleteOption } from "./batched-delete.ts";
import { getDb } from "./client.ts";

/** How a sent row was shown. `line`: the message told it, on a line of its own or, for a failed test
 *  run, on the one they share. `more`: only counted in "+N more". `repeat`: another row of the digest
 *  or an earlier line has the same link, or tells the same story when `oncePerStory` is on. */
export type AlertPlacement = "line" | "more" | "repeat";

/** A row and the claim its caller took on it. */
export interface AlertClaim {
  id: number;
  claimedAt: number; // epoch ms
}

export interface ClaimedAlert extends AlertClaim {
  botName: string;
  userId: string;
  watcherId: string | null;
  watcherType: string;
  watcherName: string;
  alertId: string;
  sender: string | null;
  subject: string | null;
  headline: string | null;
  url: string | null; // an http(s) address, see webAddress
  score: number | null;
  urgency: string;
  body: string;
  queuedAt: number; // epoch ms
  attempts: number;
}

/** What a watcher hands over; a post of its own also has a headline, a link and a score. */
export type AlertToHold = Pick<WatcherAlert, "id" | "summary" | "urgency" | "sender" | "subject"> & {
  headline?: string | null;
  url?: string | null;
  score?: number | null;
};

/** Hold one run's alerts in one transaction, and say for each one, in the order given, whether it
 *  was held now or was there already. A mail alert is JSON from a model that nothing has checked,
 *  so every field may be missing or of another type: that costs the field, never the batch. */
export async function holdAlerts(
  watcher: Pick<Watcher, "id" | "botName" | "userId" | "type" | "name">,
  alerts: readonly AlertToHold[],
): Promise<{ alertId: string; held: boolean }[]> {
  if (alerts.length === 0) return [];
  const sql = getDb();
  const hashById = new Map<string, string>();
  const rows = alerts.map((alert) => {
    const a: Partial<Record<keyof AlertToHold, unknown>> = alert ?? {};
    const content = {
      sender: text(a.sender) || null,
      subject: text(a.subject) || null,
      headline: text(a.headline) || null,
      url: webAddress(text(a.url)),
      score: Number.isFinite(a.score) ? (a.score as number) : null,
      urgency: text(a.urgency) || "low",
      body: text(a.summary),
    };
    const hash = sha256(JSON.stringify([a.id, content]));
    const own = typeof a.id === "number" ? String(a.id) : text(a.id);
    let alertId = own.trim() === "" ? `sha256:${hash}` : own.length <= MAX_ALERT_ID ? own : `sha256:${sha256(own)}`;
    // Another alert of this run under the same id keeps its own row.
    const first = hashById.get(alertId);
    if (first === undefined) hashById.set(alertId, hash);
    else if (first !== hash) alertId += `#${hash}`;
    return {
      bot_name: watcher.botName,
      user_id: watcher.userId,
      watcher_id: watcher.id,
      watcher_type: watcher.type,
      watcher_name: watcher.name,
      alert_id: alertId,
      ...content,
    };
  });
  const added = await sql.begin(async (tx) => {
    // Two holds of the same alerts in different orders would deadlock on the unique key.
    const [found] = await tx`SELECT 1 FROM watchers WHERE id = ${watcher.id} FOR UPDATE`;
    if (!found) throw new Error(`watcher ${watcher.name} is gone: its alerts cannot be held`);
    // This process's clock, which the digest slots are read from, never the database's: a few seconds
    // between them would move an alert across a slot. Read after the wait for the lock.
    const queued = rows.map((r) => ({ ...r, queued_at: new Date() }));
    return tx`INSERT INTO held_alerts ${tx(queued)} ON CONFLICT (watcher_id, alert_id) DO NOTHING RETURNING alert_id`;
  });
  const held = new Set(added.map((r) => r.alert_id as string));
  return rows.map((r) => ({ alertId: r.alert_id, held: held.delete(r.alert_id) }));
}

/** Which of these alert ids this watcher has handed over, whatever became of the rows since. */
export async function listHeldAlertIds(watcherId: string, alertIds: readonly string[]): Promise<Set<string>> {
  if (alertIds.length === 0) return new Set();
  const rows = await getDb()`
    SELECT alert_id FROM held_alerts WHERE watcher_id = ${watcherId} AND alert_id = ANY(${alertIds as string[]}::text[])
  `;
  return new Set(rows.map((r) => r.alert_id as string));
}

/** A longer id is replaced: the unique key is an index, and Postgres refuses an entry over 2,704 bytes. */
const MAX_ALERT_ID = 500;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Postgres refuses a NUL in text, and stores half a surrogate pair as U+FFFD; in JSON it refuses both. */
export const text = (v: unknown) => (typeof v === "string" ? v.replaceAll("\0", "").toWellFormed() : "");

/** An http(s) address as the parser writes it, or null. Stored that way, so the digest, its
 *  repeats and the links listed that day all mean the address that was checked. */
function webAddress(url: string): string | null {
  const parsed = URL.canParse(url) ? new URL(url) : null;
  return parsed && /^https?:$/.test(parsed.protocol) && parsed.href.length <= MAX_URL ? parsed.href : null;
}

/** Nothing else limits the size of a message's source: Telegram counts visible characters only. */
const MAX_URL = 2000;

/** The owners with a claimable row queued before `before`; empty means nothing is due. */
export async function listOwnersWithDueAlerts(botName: string, before: number): Promise<string[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT DISTINCT user_id FROM held_alerts WHERE bot_name = ${botName} AND ${claimable(before)} ORDER BY user_id
  `;
  return rows.map((r) => r.user_id as string);
}

/** Take every claimable row queued before `before`, oldest first. A second caller waits
 *  for the row lock, then sees `claimed_at` set and leaves the row: one of them gets the whole digest. */
export async function claimHeldAlerts(botName: string, userId: string, before: number): Promise<ClaimedAlert[]> {
  const sql = getDb();
  // The database clock, never the caller's slot time: a row claimed twice for one slot gets two claims.
  const rows = await sql`
    WITH due AS (
      SELECT id FROM held_alerts
      WHERE bot_name = ${botName} AND user_id = ${userId} AND ${claimable(before)}
      ORDER BY id FOR UPDATE
    ), claimed AS (
      UPDATE held_alerts h SET claimed_at = date_trunc('milliseconds', now())
      FROM due WHERE h.id = due.id
      RETURNING h.*
    )
    SELECT * FROM claimed ORDER BY queued_at, id
  `;
  return rows.map(rowToClaimed);
}

/** Give a claim back after a failed send. `attempts` grows only when `countAttempt` is set. */
export async function releaseHeldAlerts(
  claims: readonly AlertClaim[],
  opts: { error: string; countAttempt: boolean; retryAt?: number | null },
): Promise<number> {
  if (claims.length === 0) return 0;
  const sql = getDb();
  const res = await sql`
    WITH mine AS (${ownedRows(claims, sql`h.sent_at IS NULL`)})
    UPDATE held_alerts h SET claimed_at = NULL, last_error = ${text(opts.error)},
      retry_at = ${opts.retryAt == null ? null : new Date(opts.retryAt)},
      attempts = h.attempts + ${opts.countAttempt ? 1 : 0}
    FROM mine WHERE h.id = mine.id
  `;
  return res.count;
}

/** Close the rows a digest covered, each with its placement. `agoMs` is how long ago it was sent:
 *  a link counts as listed on the day of the send, not of a late write. */
export async function markHeldAlertsSent(rows: readonly (AlertClaim & { placement: AlertPlacement })[], agoMs = 0): Promise<number> {
  if (rows.length === 0) return 0;
  const sql = getDb();
  const res = await sql`
    WITH mine AS (${ownedRows(rows, sql`h.sent_at IS NULL`, rows.map((r) => r.placement))})
    UPDATE held_alerts h SET sent_at = now() - make_interval(secs => ${agoMs / 1000}), placement = mine.placement
    FROM mine WHERE h.id = mine.id
  `;
  return res.count;
}

/** Point sent rows at the stored digest message. Call it after {@link markHeldAlertsSent}. */
export async function linkHeldAlertsToMessage(claims: readonly AlertClaim[], messageId: string): Promise<number> {
  if (claims.length === 0) return 0;
  const sql = getDb();
  const res = await sql`
    WITH mine AS (${ownedRows(claims, sql`h.sent_at IS NOT NULL AND h.message_id IS NULL`)})
    UPDATE held_alerts h SET message_id = ${messageId}
    FROM mine WHERE h.id = mine.id
  `;
  return res.count;
}

/** Give up on rows the caller still holds after a refused send, which counts as their last
 *  attempt. No claim stays on them: one on a failed row means a send that never reported back. */
export async function markHeldAlertsFailed(claims: readonly AlertClaim[], error: string): Promise<number> {
  if (claims.length === 0) return 0;
  const sql = getDb();
  const res = await sql`
    WITH mine AS (${ownedRows(claims, sql`h.sent_at IS NULL`)})
    UPDATE held_alerts h SET failed_at = date_trunc('milliseconds', now()), claimed_at = NULL,
      attempts = h.attempts + 1, last_error = ${text(error)}
    FROM mine WHERE h.id = mine.id
  `;
  return res.count;
}

/** Give up on rows claimed over `maxAgeMs` ago, by the database clock, whose send never reported
 *  back. They keep their claim and are not released: the digest may have reached the phone, and a
 *  second one would repeat it. */
export async function failStaleHeldAlerts(botName: string, maxAgeMs: number): Promise<number> {
  const sql = getDb();
  const res = await sql`
    WITH stale AS (
      SELECT id FROM held_alerts
      WHERE bot_name = ${botName} AND claimed_at < now() - make_interval(secs => ${maxAgeMs / 1000})
        AND sent_at IS NULL AND failed_at IS NULL
      ORDER BY id FOR UPDATE
    )
    UPDATE held_alerts h SET failed_at = date_trunc('milliseconds', now()),
      last_error = 'claimed, but the send never reported back'
    FROM stale WHERE h.id = stale.id
  `;
  return res.count;
}

/** The links shown as a line of their own in a digest sent at or after `since`. */
export async function listAlertUrlsListedSince(botName: string, userId: string, since: number): Promise<Set<string>> {
  const sql = getDb();
  const rows = await sql`
    SELECT DISTINCT url FROM held_alerts
    WHERE bot_name = ${botName} AND user_id = ${userId} AND placement = 'line' AND url IS NOT NULL
      AND sent_at >= ${new Date(since)}
  `;
  return new Set(rows.map((r) => r.url as string));
}

/** The X posts shown as a line in a digest sent at or after `since`. The link is asked for because
 *  the index holds only rows with one; every X post has one. */
export async function listPostsListedSince(botName: string, userId: string, since: number): Promise<{ headline: string | null; url: string }[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT headline, url FROM held_alerts
    WHERE bot_name = ${botName} AND user_id = ${userId} AND placement = 'line' AND url IS NOT NULL
      AND sent_at >= ${new Date(since)} AND watcher_type = 'x'
    ORDER BY sent_at, id
  `;
  return rows.map((r) => ({ headline: r.headline as string | null, url: r.url as string }));
}

/** A row whatever became of it. `placement` is null until it is sent. */
export interface QueuedAlert extends ClaimedAlert {
  placement: AlertPlacement | null;
}

/** All that was queued from `from` up to `to`, oldest first; for every owner when `userId` is null. */
export async function listAlertsQueued(botName: string, userId: string | null, from: number, to: number): Promise<QueuedAlert[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT * FROM held_alerts
    WHERE bot_name = ${botName} AND (${userId}::text IS NULL OR user_id = ${userId})
      AND queued_at >= ${new Date(from)} AND queued_at < ${new Date(to)}
    ORDER BY queued_at, id
  `;
  return rows.map((r) => ({ ...rowToClaimed(r), placement: r.placement }));
}

/** A failed row as its notice describes it. Rows of one failed digest share `failedAt`. */
export interface FailedAlert {
  id: number;
  watcherType: string;
  queuedAt: number; // epoch ms
  failedAt: number; // epoch ms
  lastError: string | null;
  /** The send never reported back, so the digest may be on the phone. */
  unanswered: boolean;
}

/** One caller's hold on an owner's failed rows while it sends their notice. */
export interface NoticeReservation {
  until: number; // epoch ms
  rows: FailedAlert[];
  /** How many other rows this call ended: their notice has had its last attempt. */
  ended: number;
}

/** The owners of failed rows whose notice is still to be sent, and not reserved now. */
export async function listOwnersWithFailedAlerts(botName: string): Promise<string[]> {
  const sql = getDb();
  const rows = await sql`SELECT DISTINCT user_id FROM held_alerts WHERE bot_name = ${botName} AND ${noticeDue()} ORDER BY user_id`;
  return rows.map((r) => r.user_id as string);
}

/** Take an owner's failed rows for `forMs`, so two ticks never both send the notice. A failed row
 *  is never claimable, so `retry_at` is free to hold the reservation. It counts as an attempt until
 *  {@link settleFailureNotice} says otherwise, so a sender that dies each time cannot repeat the
 *  notice for ever: a row that already has `maxAttempts` is ended here instead. */
export async function reserveFailureNotice(botName: string, userId: string, forMs: number, maxAttempts: number): Promise<NoticeReservation> {
  const sql = getDb();
  const taken = await sql`
    WITH due AS (
      SELECT id FROM held_alerts WHERE bot_name = ${botName} AND user_id = ${userId} AND ${noticeDue()} ORDER BY id FOR UPDATE
    )
    UPDATE held_alerts h SET notice_attempts = LEAST(h.notice_attempts + 1, ${maxAttempts}),
      notice_done_at = CASE WHEN h.notice_attempts >= ${maxAttempts} THEN now() END,
      retry_at = date_trunc('milliseconds', now() + make_interval(secs => ${forMs / 1000}))
    FROM due WHERE h.id = due.id
    RETURNING h.*
  `;
  const rows = taken.filter((r) => r.notice_done_at === null);
  return {
    ended: taken.length - rows.length,
    until: rows[0] ? new Date(rows[0].retry_at).getTime() : 0,
    rows: rows.map((r) => ({
      id: Number(r.id),
      watcherType: r.watcher_type as string,
      queuedAt: new Date(r.queued_at).getTime(),
      failedAt: new Date(r.failed_at).getTime(),
      lastError: r.last_error as string | null,
      unanswered: r.claimed_at !== null,
    })),
  };
}

/** Store how a reserved notice went. An attempt that does not count is taken back; one that does
 *  ends the notice for the rows that now have `maxAttempts`. Returns how many rows this call ended. Such
 *  a row keeps its `retry_at`, so a call repeated because its answer was lost returns the same count. */
export async function settleFailureNotice(
  { until, rows }: NoticeReservation,
  outcome: "sent" | { countAttempt: boolean; maxAttempts: number; retryAt: number | null },
): Promise<number> {
  const sql = getDb();
  const sent = outcome === "sent";
  const counted = !sent && outcome.countAttempt;
  const refusedForGood = sql`(${counted} AND h.notice_attempts >= ${sent ? 0 : outcome.maxAttempts})`;
  const settled = await sql`
    WITH mine AS (
      SELECT id FROM held_alerts
      WHERE id = ANY(${rows.map((r) => r.id)}::bigint[]) AND retry_at = ${new Date(until)}
      ORDER BY id FOR UPDATE
    )
    UPDATE held_alerts h SET notice_attempts = h.notice_attempts - ${counted ? 0 : 1},
      retry_at = CASE WHEN ${refusedForGood} THEN h.retry_at ELSE ${sent || outcome.retryAt === null ? null : new Date(outcome.retryAt)} END,
      notice_done_at = CASE WHEN ${sent} OR ${refusedForGood} THEN now() END
    FROM mine WHERE h.id = mine.id
    RETURNING h.notice_done_at
  `;
  return settled.filter((r) => r.notice_done_at !== null).length;
}

export const HELD_ALERT_RETENTION_DAYS = 90;

/** Delete sent and failed rows by when they were queued. An open row is still owed to its owner. */
export async function cleanupOldHeldAlerts(retentionDays: number, opts: BatchedDeleteOption = {}): Promise<number> {
  assertRetentionWindow("cleanupOldHeldAlerts", retentionDays);
  return deleteInBatches(opts, (sql, limit) => sql`
    WITH old AS (
      SELECT id FROM held_alerts
      WHERE queued_at < NOW() - make_interval(days => ${retentionDays}) AND (sent_at IS NOT NULL OR failed_at IS NOT NULL)
      ORDER BY id LIMIT ${limit} FOR UPDATE
    )
    DELETE FROM held_alerts h USING old WHERE h.id = old.id
  `);
}

/** A `retry_at` to come on one failed row, a wait or a reservation, holds back the owner's whole notice.
 *  The row's own is asked for too: after a wait for its lock Postgres reads only the row itself again. */
function noticeDue() {
  return getDb()`failed_at IS NOT NULL AND notice_done_at IS NULL AND (retry_at IS NULL OR retry_at <= now()) AND ${ownerNotWaiting()} AND NOT EXISTS (
    SELECT 1 FROM held_alerts n
    WHERE n.bot_name = held_alerts.bot_name AND n.user_id = held_alerts.user_id
      AND n.failed_at IS NOT NULL AND n.notice_done_at IS NULL AND n.retry_at > now()
  )`;
}

function claimable(before: number) {
  return getDb()`queued_at < ${new Date(before)} AND claimed_at IS NULL AND sent_at IS NULL AND failed_at IS NULL
    AND (retry_at IS NULL OR retry_at <= now()) AND ${ownerNotWaiting()}`;
}

/** Telegram's wait is for the chat, not for the rows it refused: one open row with a `retry_at` to
 *  come holds back all the bot has for that owner. On a failed row it holds back notices only. */
function ownerNotWaiting() {
  return getDb()`NOT EXISTS (
    SELECT 1 FROM held_alerts w
    WHERE w.bot_name = held_alerts.bot_name AND w.user_id = held_alerts.user_id
      AND w.sent_at IS NULL AND w.failed_at IS NULL AND w.retry_at > now()
  )`;
}

/** The rows (`h`) still under the caller's own claim, not failed meanwhile and in `state`, locked in
 *  id order: two writers that lock in different orders deadlock, and a digest that reached the phone
 *  would then look failed. `placement` is set when `placements` are passed. */
function ownedRows(claims: readonly AlertClaim[], state: postgres.PendingQuery<postgres.Row[]>, placements: readonly AlertPlacement[] = []) {
  const ids = claims.map((c) => c.id);
  const at = claims.map((c) => new Date(c.claimedAt).toISOString());
  return getDb()`
    SELECT h.id, c.placement FROM held_alerts h
    JOIN unnest(${ids}::bigint[], ${at}::text[], ${placements as AlertPlacement[]}::text[]) AS c(id, claimed_at, placement)
      ON h.id = c.id AND h.claimed_at = c.claimed_at::timestamptz
    WHERE h.failed_at IS NULL AND ${state}
    ORDER BY h.id FOR UPDATE OF h`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToClaimed(r: any): ClaimedAlert {
  return {
    id: Number(r.id),
    claimedAt: new Date(r.claimed_at).getTime(),
    botName: r.bot_name,
    userId: r.user_id,
    watcherId: r.watcher_id,
    watcherType: r.watcher_type,
    watcherName: r.watcher_name,
    alertId: r.alert_id,
    sender: r.sender,
    subject: r.subject,
    headline: r.headline,
    url: r.url,
    score: r.score,
    urgency: r.urgency,
    body: r.body,
    queuedAt: new Date(r.queued_at).getTime(),
    attempts: r.attempts,
  };
}
