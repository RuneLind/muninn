/**
 * The queue of watcher alerts waiting for a digest (`held_alerts`, migration 099).
 * A row is held, claimed by one tick, then sent, failed or released. Every write
 * after the claim names the claim it belongs to, see {@link ownedRows}.
 */
import type { Watcher, WatcherAlert } from "../types.ts";
import { getDb } from "./client.ts";

/** How a sent row was shown: its own line, part of "+N more", or a link already listed. */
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
  url: string | null;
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

/** Hold one run's alerts in one statement. An alert already held is skipped; returns how many rows were added. */
export async function holdAlerts(
  watcher: Pick<Watcher, "id" | "botName" | "userId" | "type" | "name">,
  alerts: readonly AlertToHold[],
): Promise<number> {
  if (alerts.length === 0) return 0;
  const sql = getDb();
  const rows = alerts.map((a) => ({
    bot_name: watcher.botName,
    user_id: watcher.userId,
    watcher_id: watcher.id,
    watcher_type: watcher.type,
    watcher_name: watcher.name,
    alert_id: a.id,
    sender: a.sender ?? null,
    subject: a.subject ?? null,
    headline: a.headline ?? null,
    url: a.url ?? null,
    score: a.score ?? null,
    urgency: a.urgency ?? "low", // mail alerts are model-written JSON
    body: a.summary ?? "",
  }));
  const res = await sql`INSERT INTO held_alerts ${sql(rows)} ON CONFLICT (watcher_id, alert_id) DO NOTHING`;
  return res.count;
}

/** The owners with a claimable row queued before `before`; empty means nothing is due. */
export async function listOwnersWithDueAlerts(botName: string, before: number): Promise<string[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT DISTINCT user_id FROM held_alerts WHERE bot_name = ${botName} AND ${claimable(before)} ORDER BY user_id
  `;
  return rows.map((r) => r.user_id as string);
}

/** Take every claimable row queued before `before`, oldest first. A second caller waits
 *  for the row lock, then sees `claimed_at` set and leaves the row. */
export async function claimHeldAlerts(botName: string, userId: string, before: number): Promise<ClaimedAlert[]> {
  const sql = getDb();
  // The database clock, never the caller's slot time: a row claimed twice for one slot gets two claims.
  const rows = await sql`
    WITH claimed AS (
      UPDATE held_alerts SET claimed_at = date_trunc('milliseconds', now())
      WHERE bot_name = ${botName} AND user_id = ${userId} AND ${claimable(before)}
      RETURNING *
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
    UPDATE held_alerts h SET claimed_at = NULL, last_error = ${opts.error},
      retry_at = ${opts.retryAt == null ? null : new Date(opts.retryAt)},
      attempts = h.attempts + ${opts.countAttempt ? 1 : 0}
    ${ownedRows(claims)} AND h.sent_at IS NULL
  `;
  return res.count;
}

/** Close the rows a digest covered, each with its placement. */
export async function markHeldAlertsSent(rows: readonly (AlertClaim & { placement: AlertPlacement })[]): Promise<number> {
  if (rows.length === 0) return 0;
  const sql = getDb();
  const res = await sql`
    UPDATE held_alerts h SET sent_at = now(), placement = c.placement
    ${ownedRows(rows, rows.map((r) => r.placement))} AND h.sent_at IS NULL
  `;
  return res.count;
}

/** Point sent rows at the stored digest message. Call it after {@link markHeldAlertsSent}. */
export async function linkHeldAlertsToMessage(claims: readonly AlertClaim[], messageId: string): Promise<number> {
  if (claims.length === 0) return 0;
  const sql = getDb();
  const res = await sql`
    UPDATE held_alerts h SET message_id = ${messageId}
    ${ownedRows(claims)} AND h.sent_at IS NOT NULL AND h.message_id IS NULL
  `;
  return res.count;
}

/** Give up on rows the caller still holds. */
export async function markHeldAlertsFailed(claims: readonly AlertClaim[], error: string): Promise<number> {
  if (claims.length === 0) return 0;
  const sql = getDb();
  const res = await sql`
    UPDATE held_alerts h SET failed_at = now(), last_error = ${error}
    ${ownedRows(claims)} AND h.sent_at IS NULL
  `;
  return res.count;
}

/** Give up on rows claimed before `claimedBefore` whose send never reported back. They are
 *  not released: the digest may have reached the phone, and a second one would repeat it. */
export async function failStaleHeldAlerts(botName: string, claimedBefore: number): Promise<number> {
  const sql = getDb();
  const res = await sql`
    UPDATE held_alerts SET failed_at = now(), last_error = 'claimed, but the send never reported back'
    WHERE bot_name = ${botName} AND claimed_at < ${new Date(claimedBefore)} AND sent_at IS NULL AND failed_at IS NULL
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

function claimable(before: number) {
  return getDb()`queued_at < ${new Date(before)} AND claimed_at IS NULL AND sent_at IS NULL AND failed_at IS NULL
    AND (retry_at IS NULL OR retry_at <= now())`;
}

/** `FROM … WHERE` for the rows (`h`) still under the caller's own claim and not failed
 *  meanwhile; `c.placement` is set when `placements` are passed. */
function ownedRows(claims: readonly AlertClaim[], placements: readonly AlertPlacement[] = []) {
  const ids = claims.map((c) => c.id);
  const at = claims.map((c) => new Date(c.claimedAt).toISOString());
  return getDb()`
    FROM unnest(${ids}::bigint[], ${at}::text[], ${placements as AlertPlacement[]}::text[]) AS c(id, claimed_at, placement)
    WHERE h.id = c.id AND h.claimed_at = c.claimed_at::timestamptz AND h.failed_at IS NULL`;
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
