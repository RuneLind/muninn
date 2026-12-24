/**
 * What a thread shows once a read of it lands.
 *
 * A read and the live `message` events are two views of one list, and either can
 * be ahead. A bubble's id is its row's id (`ChatState.appendBotMessage`), so one
 * rule covers opening a thread, a deep link that sends at once, and the catch-up
 * after a lost connection.
 *
 * {@link threadReadMergeScript} emits the function itself into the page, as
 * `ws-retry.ts` does.
 */

/** The most rows one thread read answers with, the newest ones. */
export const THREAD_READ_LIMIT = 200;

export interface MergeMessage {
  id: string;
  timestamp: number;
  /** The server never stored it (`ChatMessage.unstored`). */
  unstored?: boolean;
  /** On an answer: its question's id. */
  turnId?: string;
  /** Its place in the arrival order; absent on one a snapshot brought. */
  seq?: number;
}

/**
 * The read's rows, in the read's order, with the live messages it does not hold.
 *
 * Which of those belong in the list:
 * - Arrived after the read was sent (`seq > sentSeq`), never stored, or the
 *   question of a turn in `running`: the read can have been taken before its row.
 * - Any other had a row: it is deleted, or older than the read's window.
 *
 * Where one stands (`places`: the server's order, a number for each message its
 * snapshots and live events told of, also when the page no longer holds it):
 * - After the nearest message the server had before it, and never above its own
 *   question, whose row can be stored late.
 * - Then past the rows below, up to the first one the server had after it: past
 *   each one the server had before it, and past those the page has no number for.
 *
 * Those are another writer's, or web rows the server dropped from memory before
 * the page connected. One never stored stands among them by time, in every read
 * and every tab, so it can stand wrong when the database's clock is off from the
 * server's. One whose row is still to come stands below them all, but a running
 * question from before a full read goes by time too: its row can be older than that read.
 */
export function mergeThreadRead<M extends MergeMessage>(
  rows: M[], live: M[], sentSeq: number, running: Record<string, unknown>, places: Map<string, number>,
): M[] {
  const held = new Set(rows.map((r) => r.id));
  const full = rows.length >= THREAD_READ_LIMIT;
  const merged = rows.slice();
  for (const l of live) {
    const late = (l.seq ?? 0) > sentSeq;
    if (held.has(l.id) || !(late || l.unstored || l.id in running)) continue;
    const mine = places.get(l.id)!;
    let at = 0;
    let nearest = 0;
    merged.forEach((m, i) => {
      const p = places.get(m.id) ?? 0;
      if (p < mine && p > nearest) [nearest, at] = [p, i + 1];
    });
    at = Math.max(at, merged.findIndex((m) => m.id === l.turnId) + 1);
    const byTime = l.unstored || (full && !late);
    for (let i = at; i < merged.length; i++) {
      const m = merged[i]!;
      const p = places.get(m.id);
      if (p! > mine) break;
      if (p === undefined && byTime && m.timestamp > l.timestamp) continue;
      at = i + 1;
    }
    // Above the first row of a full read: it has left the window.
    if (at > 0 || !full) merged.splice(at, 0, l);
  }
  return merged;
}

/** The rule and the limit as browser JS for the chat page's inline script. */
export function threadReadMergeScript(): string {
  return `var THREAD_READ_LIMIT = ${THREAD_READ_LIMIT}; ${mergeThreadRead.toString()}`;
}
