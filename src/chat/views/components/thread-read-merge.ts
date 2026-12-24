/**
 * What a thread shows once a read of it lands, and which user the page opens as.
 *
 * A read and the live `message` events are two views of one list, and either can
 * be ahead: the read can be taken before a message was stored and land after its
 * event, or hold a row whose event comes later. A bubble's id is its row's id
 * (`ChatState.appendBotMessage`), so one rule covers opening a thread, a deep
 * link that sends at once, and the catch-up after a lost connection.
 *
 * {@link threadReadMergeScript} emits the functions themselves into the page, as
 * `ws-retry.ts` does.
 */

export interface MergeMessage {
  id: string;
  timestamp: number;
}

/** A message that came as a live event, with its place in the arrival order. */
export interface LiveMessage<M extends MergeMessage> {
  msg: M;
  seq: number;
}

/**
 * The read's rows, with the live messages it does not hold.
 *
 * One that arrived after the read was sent (`seq > sentSeq`) goes last. An older
 * one was never stored, or not yet, and goes in by its time, except one older
 * than the read's first row: that has left the read's window or was swept.
 */
export function mergeThreadRead<M extends MergeMessage>(rows: M[], live: LiveMessage<M>[], sentSeq: number): M[] {
  const held = new Set(rows.map((r) => r.id));
  const merged = rows.slice();
  const last: M[] = [];
  for (const l of live) {
    if (held.has(l.msg.id)) continue;
    if (l.seq > sentSeq) {
      last.push(l.msg);
      continue;
    }
    if (rows.length > 0 && l.msg.timestamp < rows[0]!.timestamp) continue;
    const at = merged.findIndex((m) => m.timestamp > l.msg.timestamp);
    merged.splice(at === -1 ? merged.length : at, 0, l.msg);
  }
  return merged.concat(last);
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
