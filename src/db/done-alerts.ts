/** Which alerts their owner has marked as done (`done_alerts`, migration 103). */
import { getDb } from "./client.ts";

/** One alert: `held:<id>` of `held_alerts`, or `sent:<message id>:<place in the message>`. */
export type AlertRef = `held:${number}` | `sent:${string}:${number}`;

/** Null for anything that is not written as an {@link AlertRef}. */
export function alertRefOf(raw: unknown): AlertRef | null {
  return typeof raw === "string" && /^(?:held:\d{1,15}|sent:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:\d{1,4})$/.test(raw) ? (raw as AlertRef) : null;
}

/** Mark one alert of this owner as done, or take the mark back. False when the owner has no such held alert
 *  or message; whether the message has an alert at that place is not looked at. Safe to repeat. */
export async function setAlertDone(botName: string, userId: string, ref: AlertRef, done: boolean): Promise<boolean> {
  const sql = getDb();
  const [kind, id, place] = ref.split(":") as [string, string, string | undefined];
  const held = kind === "held";
  const owned = held
    ? sql`SELECT id FROM held_alerts WHERE id = ${id} AND bot_name = ${botName} AND user_id = ${userId}`
    : sql`SELECT id FROM messages WHERE id = ${id} AND bot_name = ${botName} AND user_id = ${userId} AND role = 'assistant' AND source LIKE 'watcher:%'`;
  if (!done) {
    await (held
      ? sql`DELETE FROM done_alerts WHERE held_id IN (${owned})`
      : sql`DELETE FROM done_alerts WHERE message_id IN (${owned}) AND place = ${Number(place)}`);
    return (await owned).length > 0;
  }
  // The lock waits for a delete that is under way, which then leaves nothing to mark. The update changes
  // nothing: it makes a repeated mark return its row too.
  const rows = held
    ? await sql`INSERT INTO done_alerts (held_id) SELECT o.id FROM (${owned} FOR KEY SHARE) o ON CONFLICT (held_id) DO UPDATE SET done_at = done_alerts.done_at RETURNING 1`
    : await sql`INSERT INTO done_alerts (message_id, place) SELECT o.id, ${Number(place)}::int FROM (${owned} FOR KEY SHARE) o ON CONFLICT (message_id, place) DO UPDATE SET done_at = done_alerts.done_at RETURNING 1`;
  return rows.length > 0;
}

/** Those marked as done among the owner's alerts from `from` up to `to`. */
export async function listDoneAlerts(botName: string, userId: string, from: number, to: number): Promise<AlertRef[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT 'held:' || h.id AS ref FROM done_alerts d JOIN held_alerts h ON h.id = d.held_id
    WHERE h.bot_name = ${botName} AND h.user_id = ${userId} AND h.queued_at >= ${new Date(from)} AND h.queued_at < ${new Date(to)}
    UNION ALL
    SELECT 'sent:' || m.id || ':' || d.place FROM done_alerts d JOIN messages m ON m.id = d.message_id
    WHERE m.bot_name = ${botName} AND m.user_id = ${userId} AND m.created_at >= ${new Date(from)} AND m.created_at < ${new Date(to)}
  `;
  return rows.map((r) => r.ref as AlertRef);
}
