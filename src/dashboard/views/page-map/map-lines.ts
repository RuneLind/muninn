/** The lines from the open area to those it has most links with: how they bend, how thick they are, and where on one its words may stand. All in the screen's pixels. No DOM. */
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import type { Box, MapArea } from "./map-model.ts";

export const LINES_MOST = 6;

export interface MapLine {
  from: MapArea;
  to: MapArea;
  /** How many pairs of pages link across. */
  pairs: number;
}

/** How far to the side of the straight way a line is pulled, as a part of its length: so two that go the same way part. */
const BEND = 0.12;
export const pullOf = ([ax, ay]: MapSpot, [bx, by]: MapSpot): MapSpot => [(ax + bx) / 2 + (by - ay) * BEND, (ay + by) / 2 - (bx - ax) * BEND];
/** The spot `u` of the way along the line, as the canvas bends it. */
export function onLine(a: MapSpot, b: MapSpot, u: number): MapSpot {
  const [px, py] = pullOf(a, b), v = 1 - u;
  return [v * v * a[0] + 2 * v * u * px + u * u * b[0], v * v * a[1] + 2 * v * u * py + u * u * b[1]];
}
export const thicknessOf = (pairs: number): number => Math.max(1, Math.min(9, Math.sqrt(pairs) * 0.55));

const STEPS = 240;
/** The spots along a line, from its start to its end. */
export const wayOf = (a: MapSpot, b: MapSpot): MapSpot[] => Array.from({ length: STEPS + 1 }, (_, i) => onLine(a, b, i / STEPS));

/** Does the way go through the box? Close by there is much between two spots, so the pieces are looked at and not the spots. */
export function goesThrough(way: readonly MapSpot[], box: Box): boolean {
  for (let i = 1; i < way.length; i++) if (cuts(way[i - 1]!, way[i]!, box)) return true;
  return false;
}
function cuts([ax, ay]: MapSpot, [bx, by]: MapSpot, [l, t, r, b]: Box): boolean {
  if (Math.max(ax, bx) < l || Math.min(ax, bx) > r || Math.max(ay, by) < t || Math.min(ay, by) > b) return false;
  // Across it: not all four corners on the same side.
  const side = (x: number, y: number) => Math.sign((bx - ax) * (y - ay) - (by - ay) * (x - ax)), one = side(l, t);
  return one === 0 || [side(r, t), side(l, b), side(r, b)].some((s) => s !== one);
}

/** So near its start all the lines lie together, and words there would belong to none of them. */
const TOGETHER = 50, TRIED = 24;
/** Spots for the words of a line, the best first: on the part of it that is in sight (`seen`), a little past the middle of that. */
export function wordSpots(way: readonly MapSpot[], seen: (x: number, y: number) => boolean): MapSpot[] {
  const [ax, ay] = way[0]!, some = way.filter(([x, y]) => Math.hypot(x - ax, y - ay) > TOGETHER && seen(x, y));
  const best = 0.6 * (some.length - 1), step = Math.max(1, some.length / TRIED);
  return Array.from({ length: Math.min(TRIED, some.length) }, (_, i) => Math.floor(i * step)).sort((i, j) => Math.abs(i - best) - Math.abs(j - best)).map((i) => some[i]!);
}
