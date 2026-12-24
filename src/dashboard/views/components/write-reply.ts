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

/** Reads after a lost reply: a restart takes some seconds, and only a read that answers settles it. */
export const LOST_REPLY_READS = 6;
export const LOST_REPLY_WAIT_MS = 5_000;
