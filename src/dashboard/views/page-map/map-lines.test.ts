import { expect, test } from "bun:test";
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import { goesThrough, onLine, pullOf, wayOf, wordSpots } from "./map-lines.ts";

const A: MapSpot = [100, 100], B: MapSpot = [500, 400];
const far = ([x, y]: MapSpot, [a, b]: MapSpot) => Math.hypot(x - a, y - b);

test("a line goes from end to end, and the way back bends to the other side", () => {
  const way = wayOf(A, B), [mx, my] = [300, 250];
  expect([way[0], way.at(-1)]).toEqual([A, B]);
  // Half of what it is pulled: 500 px long, 12 % to the side.
  expect(far(onLine(A, B, 0.5), [mx, my])).toBeCloseTo(30, 6);
  const [x, y] = pullOf(A, B), [u, v] = pullOf(B, A);
  expect([(x + u) / 2, (y + v) / 2].map(Math.round)).toEqual([mx, my]);
});

test("a box is on the way also when it lies between two of its spots, and not when it is beside it", () => {
  const long = wayOf([-40_000, 300], [40_000, 300]), [x, y] = long[120]!, [next] = long[121]!;
  expect(next - x).toBeGreaterThan(300);
  const box = (cx: number, cy: number) => [cx - 20, cy - 8, cx + 20, cy + 8] as const;
  expect([goesThrough(long, [...box(x + 150, y)]), goesThrough(long, [...box(x + 150, y + 40)]), goesThrough(long, [...box(x + 150, y - 40)])]).toEqual([true, false, false]);
  // Aslant, with the box in the corner that the piece leaves empty.
  expect([goesThrough([[0, 0], [400, 300]], [...box(200, 150)]), goesThrough([[0, 0], [400, 300]], [...box(330, 60)]), goesThrough([[0, 0], [400, 300]], [...box(70, 240)])]).toEqual([true, false, false]);
  const way = wayOf(A, B), [mx, my] = onLine(A, B, 0.5);
  expect([goesThrough(way, [...box(mx, my)]), goesThrough(way, [...box(mx + 60, my - 60)]), goesThrough(way, [...box(560, 440)])]).toEqual([true, false, false]);
});

test("the words' spots are a little past the middle of what is in sight, and never where all the lines begin", () => {
  const way = wayOf(A, B), part = (s: MapSpot) => far(A, s) / far(A, B), all = wordSpots(way, () => true);
  expect(all.length).toBe(24);
  expect(part(all[0]!)).toBeGreaterThan(0.58);
  expect(part(all[0]!)).toBeLessThan(0.72);
  expect(Math.min(...all.map((s) => far(A, s)))).toBeGreaterThan(50);
  const near = wordSpots(way, (x) => x < 300);
  expect([near.length, near.every(([x]) => x < 300), part(near[0]!) < 0.45]).toEqual([24, true, true]);
  expect([wordSpots(way, () => false), wordSpots(wayOf(A, [130, 120]), () => true)]).toEqual([[], []]);
});
