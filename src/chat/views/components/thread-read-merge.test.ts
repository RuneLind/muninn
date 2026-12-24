import { describe, expect, test } from "bun:test";
import { threadReadMergeScript, type LiveMessage, type MergeMessage } from "./thread-read-merge.ts";

/** The functions the PAGE runs: the emitted script, evaluated as the browser does. */
const { mergeThreadRead, pickChatUser } = new Function(
  `${threadReadMergeScript()}; return { mergeThreadRead: mergeThreadRead, pickChatUser: pickChatUser };`,
)() as typeof import("./thread-read-merge.ts");

const m = (id: string, timestamp: number): MergeMessage => ({ id, timestamp });
const live = (id: string, timestamp: number, seq: number): LiveMessage<MergeMessage> => ({ msg: m(id, timestamp), seq });
const ids = (list: MergeMessage[]) => list.map((x) => x.id);

describe("a thread read merged with the live messages", () => {
  test("a live message the read holds is there once, whichever came first", () => {
    expect(ids(mergeThreadRead([m("q", 1), m("a", 2)], [live("q", 1, 1), live("a", 2, 5)], 3))).toEqual(["q", "a"]);
  });

  test("a live message that came after the read was sent goes last, whatever its clock says", () => {
    expect(ids(mergeThreadRead([m("q", 10)], [live("a", 5, 4)], 3))).toEqual(["q", "a"]);
    expect(ids(mergeThreadRead([], [live("q", 1, 1), live("a", 2, 2)], 0))).toEqual(["q", "a"]);
  });

  test("one from before the read that it does not hold (never stored) keeps its place by time", () => {
    expect(ids(mergeThreadRead([m("q1", 1), m("q2", 5), m("a2", 6)], [live("failed", 3, 1)], 9))).toEqual(["q1", "failed", "q2", "a2"]);
    expect(ids(mergeThreadRead([m("q1", 1)], [live("failed", 3, 1)], 9))).toEqual(["q1", "failed"]);
    expect(ids(mergeThreadRead([], [live("failed", 3, 1)], 9))).toEqual(["failed"]);
  });

  test("one from before the read's first row has left the read's window and is dropped", () => {
    expect(ids(mergeThreadRead([m("q9", 9)], [live("q1", 1, 1)], 9))).toEqual(["q9"]);
  });

  test("the rows given are not changed", () => {
    const rows = [m("q1", 1), m("q2", 5)];
    mergeThreadRead(rows, [live("x", 3, 1)], 9);
    expect(ids(rows)).toEqual(["q1", "q2"]);
  });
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
