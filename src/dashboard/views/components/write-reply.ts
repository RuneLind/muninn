/**
 * What a reply says about a write that was sent. Muninn answers every write with
 * a JSON object, and a refusal carries `error`. Anything else (a proxy's page, a
 * dropped connection, a restart during the save) says nothing about the page: it
 * may have been saved. DOM-free.
 */
export type WriteReply = { kind: "ok" } | { kind: "refused"; error: string } | { kind: "unknown" };

/** `data` is the parsed JSON, null when the body was none; `status` 0 when no reply came. */
export function readWriteReply(status: number, data: unknown): WriteReply {
  if (!data || typeof data !== "object" || Array.isArray(data)) return { kind: "unknown" };
  if (status >= 200 && status < 300) return { kind: "ok" };
  const error = (data as { error?: unknown }).error;
  return typeof error === "string" && error !== "" ? { kind: "refused", error } : { kind: "unknown" };
}

/** The longest a write or the read after it waits: past it, the reply counts as lost. */
export const REPLY_TIMEOUT_MS = 30_000;
/** A restart takes some seconds. */
export const LOST_REPLY_READS = 6;
export const LOST_REPLY_WAIT_MS = 5_000;

/** The reads after a lost reply: one that settles nothing is sent again until {@link LOST_REPLY_READS}
 *  are used, then `over`. Any later good read still settles the write. */
export class LostReplyReads {
  left = 0;
  over = false;

  /** A reply was lost; the surface sends the first read itself. */
  start(): void {
    this.left = LOST_REPLY_READS - 1;
    this.over = false;
  }

  /** A read left a write unsettled. */
  again(read: () => void): void {
    if (this.left-- > 0) setTimeout(read, LOST_REPLY_WAIT_MS);
    else this.over = true;
  }
}
