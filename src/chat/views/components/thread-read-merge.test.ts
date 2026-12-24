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

/** What the read holds × what came live, before and after the read was sent. */
const TABLE: [state: string, read: string, live: Live[], shown: string][] = [
  ["in the read, live before it", "q a", [{ id: "q" }, { id: "a", seq: 2 }], "q a"],
  ["in the read, live after it was sent", "q a", [{ id: "a", seq: 6 }], "q a"],
  ["not in the read, live after it was sent", "q", [{ id: "a", seq: 6, timestamp: 1 }], "q a"],
  ["the same, and the read is empty", "", [{ id: "q", seq: 6 }, { id: "a", seq: 7 }], "q a"],
  ["after it was sent, before one the read does hold", "q a2", [{ id: "failed", seq: 6, unstored: true }, { id: "a2", seq: 7 }], "q failed a2"],
  ["stored, live before the read: deleted", "q", [{ id: "gone", after: "q" }], "q"],
  ["stored and deleted, the thread empty since", "", [{ id: "gone" }], ""],
  ["never stored, live before the read", "q1 q2 a2", [{ id: "failed", after: "q1", unstored: true }], "q1 failed q2 a2"],
  ["the same, with a server clock behind and one ahead of the database's", "q1 q2 a2", [{ id: "early", after: "q2", timestamp: 1, unstored: true }, { id: "late", seq: 2, after: "q1", timestamp: 999, unstored: true }], "q1 late q2 early a2"],
  ["two in a row never stored", "q1 q2", [{ id: "f1", after: "q1", unstored: true }, { id: "f2", seq: 2, after: "f1", unstored: true }], "q1 f1 f2 q2"],
  ["never stored, the one before it deleted: by time", "q1 q2", [{ id: "failed", after: "gone", timestamp: 15, unstored: true }], "q1 failed q2"],
  ["the same, newest of all", "q1 q2", [{ id: "failed", after: "gone", timestamp: 99, unstored: true }], "q1 q2 failed"],
  ["never stored, older than the rest of its thread", "q1 a1", [{ id: "failed", timestamp: 5, unstored: true }], "failed q1 a1"],
  ["never stored, older than the window of a full read", FULL, [{ id: "failed", after: "gone", timestamp: 5, unstored: true }], FULL],
  ["never stored, in the window of a full read", FULL, [{ id: "failed", after: "gone", timestamp: 1e6, unstored: true }], `${FULL} failed`],
  ["never stored, nothing else in the thread", "", [{ id: "failed", unstored: true }], "failed"],
  ["the question of a running turn, its row not stored yet", "q1", [{ id: "q2", after: "q1", running: true }], "q1 q2"],
  ["the same, brought by a snapshot, which numbers nothing", "q1", [{ id: "q2", seq: undefined, after: "q1", running: true }, { id: "gone", seq: undefined, after: "q1" }], "q1 q2"],
  ["two equal messages sent twice", "again again2", [{ id: "again" }, { id: "again2", seq: 6 }], "again again2"],
];

describe("a thread read merged with the live messages", () => {
  for (const [state, read, live, shown] of TABLE) {
    test(state, () => {
      const rows = rowsOf(read);
      expect(mergeThreadRead(rows, lives(live), SENT, Object.fromEntries(live.filter((l) => l.running).map((l) => [l.id, ""]))).map((m) => m.id).join(" ")).toBe(shown);
      expect(rows).toEqual(rowsOf(read));
    });
  }
});
