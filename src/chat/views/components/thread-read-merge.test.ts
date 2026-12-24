import { describe, expect, test } from "bun:test";
import { threadReadMergeScript, type LiveMessage, type MergeMessage } from "./thread-read-merge.ts";

/** The functions the PAGE runs: the emitted script, evaluated as the browser does. */
const { mergeThreadRead, pickChatUser } = new Function(
  `${threadReadMergeScript()}; return { mergeThreadRead: mergeThreadRead, pickChatUser: pickChatUser };`,
)() as typeof import("./thread-read-merge.ts");

/** Rows by name; a row's time is its place, times ten. */
const rowsOf = (names: string) => names.split(" ").filter(Boolean).map((id, i): MergeMessage => ({ id, timestamp: (i + 1) * 10 }));
type Live = Partial<Omit<LiveMessage<MergeMessage>, "msg">> & { id: string; at?: number; unstored?: boolean };
const lives = (list: Live[]) => list.map((l): LiveMessage<MergeMessage> => ({
  msg: { id: l.id, timestamp: l.at ?? 15, ...(l.unstored ? { unstored: true } : {}) }, seq: l.seq ?? 1, after: l.after ?? null, ...(l.running ? { running: true } : {}),
}));

/** The read was sent after live message 5. */
const SENT = 5;

/** What the read holds × what came live, before and after the read was sent. */
const TABLE: [state: string, read: string, live: Live[], shown: string][] = [
  ["in the read, live before it", "q a", [{ id: "q" }, { id: "a", seq: 2 }], "q a"],
  ["in the read, live after it was sent", "q a", [{ id: "a", seq: 6 }], "q a"],
  ["not in the read, live after it was sent", "q", [{ id: "a", seq: 6, at: 1 }], "q a"],
  ["the same, and the read is empty", "", [{ id: "q", seq: 6 }, { id: "a", seq: 7 }], "q a"],
  ["after it was sent, before one the read does hold", "q a2", [{ id: "failed", seq: 6, unstored: true }, { id: "a2", seq: 7 }], "q failed a2"],
  ["stored, live before the read: deleted", "q", [{ id: "gone", after: "q" }], "q"],
  ["stored and deleted, the thread empty since", "", [{ id: "gone" }], ""],
  ["never stored, live before the read", "q1 q2 a2", [{ id: "failed", after: "q1", unstored: true }], "q1 failed q2 a2"],
  ["the same, with a server clock behind and one ahead of the database's", "q1 q2 a2", [{ id: "early", after: "q2", at: 1, unstored: true }, { id: "late", seq: 2, after: "q1", at: 999, unstored: true }], "q1 late q2 early a2"],
  ["two in a row never stored", "q1 q2", [{ id: "f1", after: "q1", unstored: true }, { id: "f2", seq: 2, after: "f1", unstored: true }], "q1 f1 f2 q2"],
  ["never stored, the one before it deleted: by time", "q1 q2", [{ id: "failed", after: "gone", at: 15, unstored: true }], "q1 failed q2"],
  ["the same, newest of all", "q1 q2", [{ id: "failed", after: "gone", at: 99, unstored: true }], "q1 q2 failed"],
  ["never stored, older than the read's window", "q8 q9", [{ id: "failed", after: "q1", at: 5, unstored: true }], "q8 q9"],
  ["never stored, nothing else in the thread", "", [{ id: "failed", unstored: true }], "failed"],
  ["the question of a running turn, its row not stored yet", "q1", [{ id: "q2", after: "q1", running: true }], "q1 q2"],
  ["two equal messages sent twice", "again again2", [{ id: "again" }, { id: "again2", seq: 6 }], "again again2"],
];

describe("a thread read merged with the live messages", () => {
  for (const [state, read, live, shown] of TABLE) {
    test(state, () => {
      const rows = rowsOf(read);
      expect(mergeThreadRead(rows, lives(live), SENT).map((m) => m.id).join(" ")).toBe(shown);
      expect(rows).toEqual(rowsOf(read));
    });
  }
});

describe("the user the page opens as", () => {
  const users = [{ id: "anna" }, { id: "kari" }, { id: "olav" }];
  test("the stored user, else the default, else the first; an id not in the list counts as none", () => {
    expect(pickChatUser(users, "olav", "kari")?.id).toBe("olav");
    expect(pickChatUser(users, "gone", "kari")?.id).toBe("kari");
    expect(pickChatUser(users, null, "gone")?.id).toBe("anna");
    expect(pickChatUser([], "olav", "kari")).toBeUndefined();
  });
});
