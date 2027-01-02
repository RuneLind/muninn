import { describe, expect, spyOn, test } from "bun:test";
import * as checksDb from "../db/answer-source-checks.ts";
import type { StoredMarks, StoredSourceClaim } from "../db/answer-source-checks.ts";
import { MAX_CHECKED_CLAIMS } from "./limits.ts";
import { shownCheck, shownChecks, shownClaims, shownMarks } from "./shown.ts";

const at = (sentence: string, heading = "Loans", relPath = "concepts/Loans.md"): StoredSourceClaim["place"] =>
  ({ wiki: "library", relPath, title: "Loans", heading, sentence, missing: [], around: {} });
const claim = (n: number, text: string, mark: string, place?: StoredSourceClaim["place"]) => ({ n, text, mark, ...(place ? { place } : {}) });
const marksOf = (claims: unknown) => shownMarks(claims as Parameters<typeof shownMarks>[0]);

describe("shownMarks", () => {
  test("a number is a source: the same sentence gives the same number, full or half", () => {
    expect(marksOf([
      claim(1, "a", "full", at("Three weeks.")),
      claim(2, "b", "full", at("One week.")),
      claim(3, "c", "half", at("Three weeks.")),
      claim(4, "d", "full", at("Three weeks.", "Fees")),
      claim(5, "e", "full", at("Three weeks.", "Loans", "concepts/Rooms.md")),
    ])).toEqual([{ mark: "full", no: 1 }, { mark: "full", no: 2 }, { mark: "half", no: 1 }, { mark: "full", no: 3 }, { mark: "full", no: 4 }]);
  });

  test("the same words in two places of a page are two sources; a check stored without the count means the first", () => {
    const nth = (n: number) => ({ ...at("Three weeks.")!, nth: n });
    expect(marksOf([claim(1, "a", "full", at("Three weeks.")), claim(2, "b", "full", nth(1)), claim(3, "c", "full", nth(0)), claim(4, "d", "half", nth(1))]).map((m) => m.no)).toEqual([1, 2, 1, 2]);
  });
  test("the place that is sent says which one it is, of how many, and on which text of the page", () => {
    const place = { ...at("Three weeks.")!, nth: 0, of: 2, hash: "f1" };
    expect(shownClaims([claim(1, "a", "full", place)] as unknown as Parameters<typeof shownClaims>[0])[0]!.place).toMatchObject({ nth: 0, of: 2, hash: "f1" });
  });

  test("a red one takes no number, and leaves no gap in the row", () => {
    expect(marksOf([
      claim(1, "a", "red", at("Three weeks.")), claim(2, "b", "none"), claim(3, "c", "opens"), claim(4, "d", "unchecked"), claim(5, "e", "full", at("One week.")),
    ])).toEqual([{ mark: "red" }, { mark: "none" }, { mark: "opens" }, { mark: "unchecked" }, { mark: "full", no: 1 }]);
  });
});

describe("shownCheck", () => {
  const ANSWER = "- A book: three weeks\n- A film: one week";
  const done = (...texts: string[]): StoredMarks => ({ state: "done", reason: null, claims: texts.map((t, i) => claim(i + 1, t, "none")) });

  test("no row: never made", () => expect(shownCheck(undefined, ANSWER)).toEqual({ state: "none" }));
  test("the claims are the answer's: its marks", () => {
    expect(shownCheck(done("A book: three weeks", "A film: one week"), ANSWER)).toEqual({
      state: "done", marks: [{ mark: "none" }, { mark: "none" }], claims: [{ text: "A book: three weeks" }, { text: "A film: one week" }],
    });
  });
  test.each([
    ["one fewer", done("A book: three weeks")],
    ["one more", done("A book: three weeks", "A film: one week", "A room")],
    ["another text for one", done("A book: three weeks", "A film: two weeks")],
  ])("the answer is cut into other claims now, %s: not checked", (_what, stored) => expect(shownCheck(stored, ANSWER)).toEqual({ state: "none" }));
  // Stored before a first reply with nothing usable counted as a failed check.
  const unread = (...texts: string[]): StoredMarks => ({ state: "done", reason: null, claims: texts.map((t, i) => claim(i + 1, t, "unchecked")) });
  const LONG = Array.from({ length: MAX_CHECKED_CLAIMS + 2 }, (_, i) => `Rule number ${i + 1}`);
  const LIST = LONG.map((t) => `- ${t}`).join("\n");
  test.each<[string, StoredMarks, string, object]>([
    ["every claim", unread("A book: three weeks", "A film: one week"), ANSWER, { state: "failed", reason: "first_call" }],
    ["every claim, and the answer has other claims now", unread("A book: three weeks", "A film: two weeks"), ANSWER, { state: "none" }],
    ["one claim of two", { ...unread(), claims: [claim(1, "A book: three weeks", "unchecked"), claim(2, "A film: one week", "opens")] }, ANSWER,
      { state: "done", marks: [{ mark: "unchecked" }, { mark: "opens" }], claims: [{ text: "A book: three weeks" }, { text: "A film: one week" }] }],
    ["every claim of more than are checked", unread(...LONG), LIST, { state: "failed", reason: "first_call" }],
    ["all but the last claim that is checked, and those past it", { ...unread(), claims: LONG.map((t, i) => claim(i + 1, t, i === MAX_CHECKED_CLAIMS - 1 ? "none" : "unchecked")) }, LIST,
      { state: "done", marks: LONG.map((_, i) => ({ mark: i === MAX_CHECKED_CLAIMS - 1 ? "none" : "unchecked" })), claims: LONG.map((text) => ({ text })) }],
    ["no claim, as there is none", unread(), "Yes.", { state: "done", marks: [], claims: [] }],
  ])("stored as done and not checked: %s", (_what, stored, content, shown) => expect(shownCheck(stored, content)).toEqual(shown as ReturnType<typeof shownCheck>));
  test("failed and left out keep their reason", () => {
    expect(shownCheck({ state: "failed", reason: "queue", claims: [] }, ANSWER)).toEqual({ state: "failed", reason: "queue" });
    expect(shownCheck({ state: "left_out", reason: "other_source", claims: [] }, ANSWER)).toEqual({ state: "left-out", reason: "other_source" });
  });
});

test("shownChecks: a check that has its row is over, also when the memory still says that it runs", async () => {
  const failed: StoredMarks = { state: "failed", reason: "time_up", claims: [] };
  const stored = spyOn(checksDb, "getAnswerSourceMarks").mockResolvedValue(new Map([["over", failed], ["ended", failed]]));
  try {
    const answers = ["over", "ended", "runs", "never"].map((id) => ({ id, content: "" }));
    const checks = (await shownChecks("kari", answers, (id) => (id === "over" || id === "never" ? undefined : { since: Date.now() - 7_000, step: 2 })))!;
    expect([...checks].map(([id, c]) => [id, c.state])).toEqual([["over", "failed"], ["ended", "failed"], ["runs", "running"], ["never", "none"]]);
    expect(checks.get("runs")!.step).toBe(2);
    expect(checks.get("runs")!.elapsedMs).toBeWithin(7_000, 9_000);
  } finally {
    stored.mockRestore();
  }
});
