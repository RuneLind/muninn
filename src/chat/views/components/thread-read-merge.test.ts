import { describe, expect, test } from "bun:test";
import { THREAD_READ_LIMIT, threadReadMergeScript, type MergeMessage } from "./thread-read-merge.ts";

/** The function the PAGE runs: the emitted script, evaluated as the browser does. */
const mergeThreadRead = new Function(`${threadReadMergeScript()}; return mergeThreadRead;`)() as typeof import("./thread-read-merge.ts").mergeThreadRead;

/** Rows by name; a row's time is its place, times ten. */
const rowsOf = (names: string) => names.split(" ").filter(Boolean).map((id, i): MergeMessage => ({ id, timestamp: (i + 1) * 10 }));
type Live = Partial<MergeMessage> & { id: string; running?: true };
const lives = (list: Live[]) => list.map(({ running: _, ...l }): MergeMessage => ({ timestamp: 15, seq: 1, ...l }));

/** The read was sent after live message 5. */
const SENT = 5;

/** A read that holds as many rows as one can. */
const FULL = Array.from({ length: THREAD_READ_LIMIT }, (_, i) => `r${i}`).join(" ");

/** What the read holds × what came live, before and after the read was sent, and
 *  the order the server told of them in. A row it does not name is another writer's. */
const TABLE: [state: string, read: string, live: Live[], server: string, shown: string][] = [
  ["in the read, live before it", "q a", [{ id: "q" }, { id: "a", seq: 2 }], "q a", "q a"],
  ["in the read, live after it was sent", "q a", [{ id: "a", seq: 6 }], "q a", "q a"],
  ["not in the read, live after it was sent", "q", [{ id: "a", seq: 6, timestamp: 1 }], "a", "q a"],
  ["the same, and the read is empty", "", [{ id: "q", seq: 6 }, { id: "a", seq: 7 }], "q a", "q a"],
  ["after it was sent, before one the read does hold", "q a2", [{ id: "failed", seq: 6, unstored: true }, { id: "a2", seq: 7 }], "failed a2", "q failed a2"],
  ["stored, live before the read: deleted", "q", [{ id: "gone" }], "q gone", "q"],
  ["stored and deleted, the thread empty since", "", [{ id: "gone" }], "gone", ""],
  ["never stored, live before the read", "q1 q2 a2", [{ id: "failed", unstored: true }], "q1 failed q2 a2", "q1 failed q2 a2"],
  ["the same, with a server clock behind and one ahead of the database's", "q1 q2 a2", [{ id: "late", timestamp: 999, unstored: true }, { id: "early", seq: 2, timestamp: 1, unstored: true }], "q1 late q2 early a2", "q1 late q2 early a2"],
  ["two in a row never stored", "q1 q2", [{ id: "f1", unstored: true }, { id: "f2", seq: 2, unstored: true }], "q1 f1 f2 q2", "q1 f1 f2 q2"],
  ["never stored, the one before it deleted or newer than the read: under the one before that", "q1 a1 q2", [{ id: "failed", timestamp: 1, unstored: true }], "q1 a1 gone failed q2", "q1 a1 failed q2"],
  ["never stored, older than the rest of its thread", "q1 a1", [{ id: "failed", timestamp: 99, unstored: true }], "failed q1 a1", "failed q1 a1"],
  ["never stored, below another writer's rows that are older", "q1 a1 t1 t2 t3", [{ id: "failed", timestamp: 45, unstored: true }], "q1 a1 failed", "q1 a1 t1 t2 failed t3"],
  ["the same, with one the server had after it among them", "q1 t1 q2 t2", [{ id: "failed", timestamp: 45, unstored: true }], "q1 failed q2", "q1 t1 failed q2 t2"],
  ["never stored, where the server told of no row", "t1 t2", [{ id: "failed", timestamp: 15, unstored: true }], "failed", "t1 failed t2"],
  ["an answer never stored, its question stored after a later answer", "q1 a1 q2", [{ id: "failed", turnId: "q2", timestamp: 1, unstored: true }], "q1 q2 a1 failed", "q1 a1 q2 failed"],
  ["the same, and more came after that", "q1 a1 q3 a3 q2", [{ id: "failed", turnId: "q2", unstored: true }], "q1 q2 a1 failed q3 a3", "q1 a1 q3 a3 q2 failed"],
  ["never stored, below the late question of another turn", "q1 a1 t1 q2 t2", [{ id: "failed", unstored: true }], "q1 q2 a1 failed", "q1 a1 t1 q2 failed t2"],
  ["the same, with one the server had after it between them", "q1 a1 q3 q2", [{ id: "failed", unstored: true }], "q1 q2 a1 failed q3", "q1 a1 failed q3 q2"],
  ["never stored, live after the read was sent, which was taken later still", "q1 t1 t2", [{ id: "failed", seq: 6, timestamp: 25, unstored: true }], "q1 failed", "q1 t1 failed t2"],
  ["the same, its row not stored yet", "q1 t1 t2", [{ id: "q2", seq: 6, timestamp: 25 }], "q1 q2", "q1 t1 t2 q2"],
  ["never stored, below a late row the server had before it, also when one it had after it stands above that", "q3 q1", [{ id: "u2", unstored: true }], "q1 u2 q3", "q3 q1 u2"],
  ["never stored, older than the window of a full read", FULL, [{ id: "failed", timestamp: 5, unstored: true }], "gone failed", FULL],
  ["the same, with a server clock ahead", FULL, [{ id: "failed", timestamp: 1e6, unstored: true }], "gone failed r0", FULL],
  ["never stored, in the window of a full read", FULL, [{ id: "failed", timestamp: 1e6, unstored: true }], "gone failed", `${FULL} failed`],
  ["the same, live after the read was sent, above another writer's newest row", FULL, [{ id: "failed", seq: 6, timestamp: 1995, unstored: true }], "r198 failed", FULL.replace("r199", "failed r199")],
  ["never stored, at the very time of another writer's row: below it", "q1 t1 t2", [{ id: "failed", timestamp: 20, unstored: true }], "q1 failed", "q1 t1 failed t2"],
  ["the question of a running turn, older than the window of a full read", FULL, [{ id: "q", timestamp: 5, running: true }], "q", FULL],
  ["never stored, nothing else in the thread", "", [{ id: "failed", unstored: true }], "failed", "failed"],
  ["the question of a running turn, its row not stored yet", "q1", [{ id: "q2", running: true }], "q1 q2", "q1 q2"],
  ["the same, with another writer's row, whatever the clocks say", "q1 t1", [{ id: "q2", timestamp: 1, running: true }], "q1 q2", "q1 t1 q2"],
  ["the same, live after a full read was sent", FULL, [{ id: "q2", seq: 6, timestamp: 1, running: true }], "q2", `${FULL} q2`],
  ["the same, brought by a snapshot, which numbers nothing", "q1", [{ id: "q2", seq: undefined, running: true }, { id: "gone", seq: undefined }], "q1 q2 gone", "q1 q2"],
  ["two equal messages sent twice", "again again2", [{ id: "again" }, { id: "again2", seq: 6 }], "again again2", "again again2"],
];

const placesOf = (server: string) => new Map(server.split(" ").map((id, i) => [id, i + 1]));
const ids = (list: MergeMessage[]) => list.map((m) => m.id).join(" ");

describe("a thread read merged with the live messages", () => {
  for (const [state, read, live, server, shown] of TABLE) {
    test(state, () => {
      const rows = rowsOf(read);
      expect(ids(mergeThreadRead(rows, lives(live), SENT, Object.fromEntries(live.filter((l) => l.running).map((l) => [l.id, ""])), placesOf(server)))).toBe(shown);
      expect(rows).toEqual(rowsOf(read));
    });
  }
});
