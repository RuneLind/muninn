/**
 * What a thread shows once a read of it lands, and which user the page opens as.
 *
 * A read and the live `message` events are two views of one list, and either can
 * be ahead. A bubble's id is its row's id (`ChatState.appendBotMessage`), so one
 * rule covers opening a thread, a deep link that sends at once, and the catch-up
 * after a lost connection.
 *
 * {@link threadReadMergeScript} emits the functions themselves into the page, as
 * `ws-retry.ts` does.
 */

export interface MergeMessage {
  id: string;
  timestamp: number;
  /** The server never stored it (`ChatMessage.unstored`). */
  unstored?: boolean;
}

/** A message that came as a live event. */
export interface LiveMessage<M extends MergeMessage> {
  msg: M;
  /** Its place in the arrival order. */
  seq: number;
  /** The newest message of the thread the page knew when it came. */
  after: string | null;
  /** The question of a turn that runs: shown before its row is stored. */
  running?: boolean;
}

/**
 * The read's rows, in the read's order, with the live messages it does not hold.
 *
 * - Arrived after the read was sent (`seq > sentSeq`): the read can have been
 *   taken before it was stored. In front of the first row that arrived after
 *   it, else last.
 * - Earlier, with a row: that row is deleted, or older than the read's window.
 *   Left out.
 * - Earlier, never stored (or its turn has just begun): after the message it came after. Its time decides
 *   only when that one is gone, since rows carry the database's clock and live
 *   messages the server's; older than the first row, it has left the window.
 */
export function mergeThreadRead<M extends MergeMessage>(rows: M[], live: LiveMessage<M>[], sentSeq: number): M[] {
  const held = new Set(rows.map((r) => r.id));
  const merged = rows.slice();
  const indexOf = (id: string | null) => merged.findIndex((m) => m.id === id);
  for (const l of live) {
    if (held.has(l.msg.id)) continue;
    let at: number;
    if (l.seq > sentSeq) {
      const next = live.find((x) => x.seq > l.seq && held.has(x.msg.id));
      at = next ? indexOf(next.msg.id) : merged.length;
    } else {
      if (!l.msg.unstored && !l.running) continue;
      at = indexOf(l.after) + 1;
      if (at === 0) {
        if (rows.length > 0 && l.msg.timestamp < rows[0]!.timestamp) continue;
        at = merged.findIndex((m) => m.timestamp > l.msg.timestamp);
        if (at === -1) at = merged.length;
      }
    }
    merged.splice(at, 0, l.msg);
  }
  return merged;
}

/** Auth off: the stored or linked user if the list has it, else the database's
 *  default if the list has it, else the first. */
export function pickChatUser<U extends { id: string }>(users: U[], storedId: string | null, defaultId: string | null): U | undefined {
  return users.find((u) => u.id === storedId) ?? users.find((u) => u.id === defaultId) ?? users[0];
}

/** The two rules as browser JS for the chat page's inline script. */
export function threadReadMergeScript(): string {
  return `
  ${mergeThreadRead.toString()}
  ${pickChatUser.toString()}
`;
}
