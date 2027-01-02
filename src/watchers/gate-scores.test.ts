import { test, expect, describe } from "bun:test";
import { parseGateScores } from "./gate-scores.ts";

describe("parseGateScores", () => {
  test("an empty list means nothing worth showing", () => {
    expect(parseGateScores("[]", 3)).toEqual([]);
  });

  test("one usable entry is enough; the others are dropped or left to indexScoresByN", () => {
    const answer = JSON.stringify([{ n: 2, score: 0.8, why: "new" }, { n: "x", score: 1 }, { n: 9, score: 0.7 }, null]);
    expect(parseGateScores(answer, 3)).toEqual([{ n: 2, score: 0.8, why: "new" }, { n: 9, score: 0.7, why: "" }]);
  });

  test("throws when no entry scores a candidate, so the caller does not read it as nothing", () => {
    for (const entries of [
      [{ id: 1, rating: 0.9 }], // other field names
      [{ n: 1, score: "high" }],
      [{ n: 0, score: 0.9 }, { n: 4, score: 0.9 }], // numbers outside the list
      [null, "SKIP"],
    ]) {
      expect(() => parseGateScores(JSON.stringify(entries), 3)).toThrow(`gate returned ${entries.length} entries and none scores a candidate (1-3)`);
    }
  });

  test("throws on an answer with no list, as before", () => {
    expect(() => parseGateScores('{"n":1,"score":0.9}', 3)).toThrow("gate did not return a JSON array");
    expect(() => parseGateScores("nothing today", 3)).toThrow();
  });
});
