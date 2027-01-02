import { describe, expect, test } from "bun:test";
import { partsToPlay, type PlacedPoint } from "./play-parts.ts";

const at = (from: number, to: number, verdict: PlacedPoint["verdict"] = "new"): PlacedPoint => ({ n: from, from, to, verdict });
const parts = (points: PlacedPoint[], seconds = 600) => {
  const r = partsToPlay(points, seconds);
  return [r.kind, r.parts.map((p) => [p.from, p.to]), r.partSeconds];
};

describe("the parts to play", () => {
  test("in the order of the video, whatever the order of the summary", () => {
    expect(parts([at(300, 320), at(10, 30)])).toEqual(["new", [[10, 30], [300, 320]], 40]);
  });

  test("less than 12 seconds apart are one, and 12 are not", () => {
    expect(parts([at(10, 30), at(41, 50)])).toEqual(["new", [[10, 50]], 40]);
    expect(parts([at(10, 30), at(42, 50)])).toEqual(["new", [[10, 30], [42, 50]], 28]);
  });

  test("one inside another, or the same twice, is counted once", () => {
    expect(parts([at(10, 60), at(20, 30), at(65, 70), at(10, 60)])).toEqual(["new", [[10, 70]], 60]);
  });

  test("what the reader had, has in part, or what only opens a list, is not among the new", () => {
    expect(parts([at(0, 9, "had"), at(20, 30), at(50, 60, "part"), at(80, 90, "opens")])).toEqual(["new", [[20, 30]], 10]);
  });

  test("a point without a verdict counts as new, as in the counts", () => {
    expect(parts([at(20, 30, null), at(50, 60, "part")])).toEqual(["new", [[20, 30]], 10]);
  });

  test("nothing all new: what is new in part, and it says so", () => {
    expect(parts([at(0, 9, "had"), at(50, 60, "part")])).toEqual(["part", [[50, 60]], 10]);
  });

  test("neither: nothing to play", () => {
    for (const points of [[], [at(0, 9, "had"), at(20, 30, "opens")]]) expect(parts(points)).toEqual([null, [], 0]);
  });

  test("the last part ends with the video, and one that begins after its end is none", () => {
    expect(parts([at(590, 630)])).toEqual(["new", [[590, 600]], 10]);
    expect(parts([at(590, 600)])).toEqual(["new", [[590, 600]], 10]);
    expect(parts([at(600, 630), at(50, 60, "part")])).toEqual(["part", [[50, 60]], 10]);
  });

  test("the points handed in are left as they were", () => {
    const points = [at(10, 30), at(35, 50)];
    partsToPlay(points, 40);
    expect(points).toEqual([at(10, 30), at(35, 50)]);
  });
});
