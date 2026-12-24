/**
 * The id /chat makes for a send, so it can tell its own message when the answer
 * to the POST was lost. It comes from the client, so it is never a row id: the
 * row's id is derived from it and the conversation's user, and one user's id
 * cannot meet another's row. Derived, not remembered: a thread read after a
 * server restart still knows the message.
 */
import { createHash } from "node:crypto";

const SEND_ID = /^[\w-]{8,64}$/;
/** The most sends one thread read asks about. */
const SENDS_PER_READ = 20;

/** A send's id, or undefined for a value that is not one. */
export function parseSendId(value: unknown): string | undefined {
  return typeof value === "string" && SEND_ID.test(value) ? value : undefined;
}

/** The id of the row that stores a user's send. */
export function sendRowId(userId: string, sendId: string): string {
  const h = createHash("sha256").update(JSON.stringify([userId, sendId])).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Row id → send id, for the `sends` a thread read asks about (comma-separated). */
export function sendsByRow(userId: string, sends: string | undefined): Map<string, string> {
  const ids = (sends ?? "").split(",").slice(0, SENDS_PER_READ).map(parseSendId).filter((id) => id !== undefined);
  return new Map(ids.map((id) => [sendRowId(userId, id), id]));
}
