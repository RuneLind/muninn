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
  /** The message before it in its thread (`ChatMessage.after`). */
  after?: string;
  /** Its place in the arrival order; absent on one a snapshot brought. */
  seq?: number;
}

/**
 * The read's rows, in the read's order, with the live messages it does not hold.
 *
 * - Arrived after the read was sent (`seq > sentSeq`): the read can have been
 *   taken before it was stored. In front of the first row that arrived after
 *   it, else last.
 * - Earlier, with a row: that row is deleted, or older than the read's window.
 *   Left out.
 * - Earlier, never stored, or the question of a turn in `running`, whose row can
 *   have come after the read: after the message it came after. Its time decides
 *   only when that one is gone, since rows carry the database's clock and live
 *   messages the server's; older than the first row of a full read, it has
 *   left the window.
 */
export function mergeThreadRead<M extends MergeMessage>(rows: M[], live: M[], sentSeq: number, running: Record<string, unknown>): M[] {
  const held = new Set(rows.map((r) => r.id));
  const merged = rows.slice();
  const indexOf = (id?: string) => merged.findIndex((m) => m.id === id);
  for (const l of live) {
    if (held.has(l.id)) continue;
    let at: number;
    if ((l.seq ?? 0) > sentSeq) {
      const next = live.find((x) => x.seq! > l.seq! && held.has(x.id));
      at = next ? indexOf(next.id) : merged.length;
    } else {
      if (!l.unstored && !(l.id in running)) continue;
      at = indexOf(l.after) + 1;
      if (at === 0) {
        if (rows.length >= THREAD_READ_LIMIT && l.timestamp < rows[0]!.timestamp) continue;
        at = merged.findIndex((m) => m.timestamp > l.timestamp);
        if (at === -1) at = merged.length;
      }
    }
    merged.splice(at, 0, l);
  }
  return merged;
}

/** The rule and the limit as browser JS for the chat page's inline script. */
export function threadReadMergeScript(): string {
  return `var THREAD_READ_LIMIT = ${THREAD_READ_LIMIT}; ${mergeThreadRead.toString()}`;
}
