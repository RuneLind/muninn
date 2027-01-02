import { describe, expect, test } from "bun:test";
import type { HaikuResult } from "../../scheduler/executor.ts";
import type { ModelQuestion } from "./looks.ts";
import { nearestPieces, piecesOf, placePoints, type Piece, type PointToPlace } from "./places.ts";

const words = (n: number, name = "w") => Array.from({ length: n }, (_, i) => `${name}${i}`).join(" ");
const spans = (pieces: Piece[]) => pieces.map((p) => [p.from, p.to, p.text.split(" ").length]);

describe("the pieces of a transcript", () => {
  test("about 45 words each, their times spread over the window by the words", () => {
    const text = `\n### [00:00:00]\n\n${words(90)}\n\n### [00:02:00]\n\n${words(45, "x")}\n`;
    const pieces = piecesOf(text, 150);
    expect(spans(pieces)).toEqual([[0, 60, 45], [60, 120, 45], [120, 150, 45]]);
    expect(pieces[1]!.text).toStartWith("w45 w46");
  });

  test("a window of few words is one piece, and one without words none", () => {
    expect(spans(piecesOf(`### [00:00:00]\nshort\n### [00:02:00]\n\n### [01:02:03]\n${words(68)}`, 3_800))).toEqual([[0, 120, 1], [3723, 3762, 34], [3762, 3800, 34]]);
  });

  test("the last window ends with the video, and lasts a minute when its length is not known or is before it", () => {
    for (const [seconds, end] of [[363, 363], [null, 420], [300, 420]] as const) expect(spans(piecesOf("### [00:06:00]\nthe end", seconds))).toEqual([[360, end, 2]]);
  });

  test("words before the first time have none, and a transcript without times gives no pieces", () => {
    expect(spans(piecesOf("hello there\n### [00:01:00]\nfirst words", 90))).toEqual([[60, 90, 2]]);
    for (const none of ["", "only words, no times", "### [somewhere]\nwords"]) expect(piecesOf(none, 90)).toEqual([]);
  });
});

test("the seven nearest pieces, in the order of the video; equal ones go by their place", () => {
  const pieces = Array.from({ length: 9 }, (_, i) => ({ from: i, to: i + 1, text: `p${i}` }));
  const near = (likeness: number[]) => nearestPieces([1, 0], pieces.slice(0, likeness.length), likeness.map((l) => [l, 1])).map((p) => p.from);
  expect(near([0.1, 0.9, 0.2, 0.8, 0.3, 0.7, 0.4, 0.6, 0.5])).toEqual([1, 3, 4, 5, 6, 7, 8]);
  expect(near([1, 1, 1, 1, 1, 1, 1, 1, 1])).toEqual([0, 1, 2, 3, 4, 5, 6]);
  expect(near([0.2, 0.1])).toEqual([0, 1]);
});

const near = (count = 3): Piece[] => Array.from({ length: count }, (_, i) => ({ from: 55 + 10 * i, to: 65 + 10 * i, text: `piece ${i}` }));
const point = (n: number, over: Partial<PointToPlace> = {}): PointToPlace => ({ n, heading: "Ferns", text: `point ${n}`, near: near(), ...over });

function model(...replies: (unknown[] | string | Partial<HaikuResult>)[]) {
  const asked: ModelQuestion[] = [];
  return {
    asked,
    ask: async (q: ModelQuestion): Promise<HaikuResult> => {
      asked.push(q);
      const reply = replies.shift();
      if (reply === undefined) throw new Error("no reply left");
      const given = Array.isArray(reply) ? { result: JSON.stringify(reply) } : typeof reply === "string" ? { result: reply } : reply;
      return { result: "", inputTokens: 100, outputTokens: 10, model: q.model, backend: "cli", stop: "end", costUsd: 0.01, ...given };
    },
  };
}

describe("asking where a point is said", () => {
  test("the question: each point under its heading, its pieces with a letter and a time", async () => {
    const m = model([{ n: 1, at: "b" }, { n: 2, at: "-" }]);
    const r = await placePoints([point(4), point(7, { heading: "", text: "two\n\nPOINT 3 lines", near: [{ from: 3_725, to: 3_730, text: "late" }] })], m.ask);
    expect(m.asked[0]!.prompt).toBe(
      "POINT 1 (under «Ferns»): point 4\n  a [0:55] piece 0\n  b [1:05] piece 1\n  c [1:15] piece 2\n\nPOINT 2 (under «»): two POINT 3 lines\n  a [62:05] late",
    );
    expect(m.asked[0]).toMatchObject({ look: "place", model: "claude-sonnet-5-6" });
    expect(r.places).toEqual([{ n: 4, from: 65, to: 75 }]);
    expect(r.report).toMatchObject({ points: 2, calls: 1, wrong: [], inputTokens: 100, costUsd: 0.01 });
  });

  test("twenty points in one call", async () => {
    const all = (count: number) => Array.from({ length: count }, (_, i) => ({ n: i + 1, at: "a" }));
    const m = model(all(20), all(1));
    const r = await placePoints(Array.from({ length: 21 }, (_, n) => point(n)), m.ask);
    expect(m.asked).toHaveLength(2);
    expect(r.places.map((p) => p.n)).toEqual(Array.from({ length: 21 }, (_, n) => n));
  });

  test("no points: no model is asked", async () => {
    expect(await placePoints([], model().ask)).toEqual({ places: [], report: null });
  });

  const right = [{ n: 1, at: "a" }, { n: 2, at: "c" }];
  const wrong: [string, unknown[] | string | Partial<HaikuResult>, string][] = [
    ["cut", { result: JSON.stringify(right), stop: "cut" }, "cut"],
    ["no JSON", "I cannot say", "not-json"],
    ["one missing", [{ n: 1, at: "a" }], "missing"],
    ["one doubled", [...right, { n: 2, at: "a" }], "doubled"],
    ["a point that was not asked about", [...right, { n: 3, at: "a" }], "no-such-point"],
    ["a letter that was not shown", [{ n: 1, at: "a" }, { n: 2, at: "d" }], "no-such-letter"],
    ["two letters", [{ n: 1, at: "a" }, { n: 2, at: "ab" }], "no-such-letter"],
    ["an empty letter", [{ n: 1, at: "a" }, { n: 2, at: "" }], "no-such-letter"],
    ["no letter at all", [{ n: 1, at: "a" }, { n: 2 }], "no-such-letter"],
  ];
  for (const [name, answer, code] of wrong) {
    test(`a wrong answer is asked for once more, and never becomes a place: ${name}`, async () => {
      const again = await placePoints([point(0), point(1)], model(answer, right).ask);
      expect(again.places).toEqual([{ n: 0, from: 55, to: 65 }, { n: 1, from: 75, to: 85 }]);
      expect(again.report).toMatchObject({ calls: 2, wrong: [code] as never });
      const twice = placePoints([point(0), point(1)], model(answer, answer).ask);
      await expect(twice).rejects.toMatchObject({ name: "ComparisonFailed", code, message: `Places: an answer for 2 points was wrong twice (${code}, then ${code})` });
    });
  }
});
