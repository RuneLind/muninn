/**
 * The land under a page map: where pages stand close there is land, and each
 * piece of it belongs to the area with most pages near. Pure. The formulas and
 * limits are those of the drawing the first map came from.
 */
import type { MapRing, MapSpot } from "./page-map-types.ts";

/** The side of a grid cell, in map units. */
const CELL = 0.005;
/** Water around the outermost pages; more than a page's land reaches. */
const MARGIN = 0.16;
/** How far a page counts: for the coast, for who owns the land, for its height. */
const SPREAD = { coast: 0.032, area: 0.045, height: 0.05 };
/** The coast stands where the soft count of pages per square unit passes this. */
const LAND_FROM = 52;
/** A lake smaller than this is a gap between pages, and is filled. */
export const LAKE_MIN = 0.012;
/** Smaller pieces of an area's land, and of its heights, are not drawn. */
const PIECE_MIN = [0.0008, 0.0012, 0.0012] as const;
/** The share of the pages that stand below each height. */
const HEIGHT_SHARES = [0.45, 0.8] as const;
/** The least distance between two points of a ring. */
const STEP = 0.007;

/** Values on `w` × `h` cells of the grid, the first at column `x`, row `y`. Outside it is nothing. */
interface Field {
  x: number;
  y: number;
  w: number;
  h: number;
  v: Float32Array;
}

export interface LandPage {
  at: MapSpot;
  area: string;
}

export interface Land {
  coast: MapRing[];
  /** By area: its land, and its two heights. */
  areas: Map<string, [MapRing[], MapRing[], MapRing[]]>;
  /** Where a name stands: `at` while that is on the area's own land, else where its pages stand closest on it. */
  nameSpot(at: MapSpot, area: string, pages: readonly LandPage[], spread: number): MapSpot;
}

const breathe = () => new Promise<void>((r) => setImmediate(r));

/** Is the spot inside the rings? */
export function insideRings(rings: readonly MapRing[], [x, y]: MapSpot): boolean {
  let inside = false;
  for (const r of rings) {
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      const [ay, by] = [r[i + 1]!, r[j + 1]!];
      if (ay > y !== by > y && x < r[i]! + ((y - ay) / (by - ay)) * (r[j]! - r[i]!)) inside = !inside;
    }
  }
  return inside;
}

const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

/** Does the ring cross itself? */
export function crossesItself(r: MapRing): boolean {
  const n = r.length / 2;
  const at = (i: number) => [r[2 * (i % n)]!, r[2 * (i % n) + 1]!] as const;
  for (let i = 0; i < n; i++) {
    const [ax, ay] = at(i);
    const [bx, by] = at(i + 1);
    const [left, right, low, high] = [Math.min(ax, bx), Math.max(ax, bx), Math.min(ay, by), Math.max(ay, by)];
    for (let j = i + 2; j < n; j++) {
      const [cx, cy] = at(j);
      const [dx, dy] = at(j + 1);
      if ((cx < left && dx < left) || (cx > right && dx > right) || (cy < low && dy < low) || (cy > high && dy > high)) continue;
      if (cross(ax, ay, bx, by, cx, cy) * cross(ax, ay, bx, by, dx, dy) < 0 && cross(cx, cy, dx, dy, ax, ay) * cross(cx, cy, dx, dy, bx, by) < 0) return true;
    }
  }
  return false;
}

/** The line with at least `step` between its points, as a ring. */
function thin(line: readonly MapSpot[], step: number): MapRing {
  const kept = [line[0]!];
  for (const p of line) if (Math.hypot(p[0] - kept.at(-1)![0], p[1] - kept.at(-1)![1]) > step) kept.push(p);
  return kept.flatMap(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);
}

/** The value a share of the sorted numbers lie below, between two of them when it falls there. */
function quantile(sorted: readonly number[], share: number): number {
  const at = (sorted.length - 1) * share;
  const low = Math.floor(at);
  return sorted[low]! + (at - low) * ((sorted[low + 1] ?? sorted[low]!) - sorted[low]!);
}

// The loops over every cell are functions of their own: inside `drawLand` they ran several times slower.

/** Spread each value of a field up and down its column by the bell. */
function spreadUpAndDown(from: Float32Array, w: number, h: number, bell: Float64Array): Float32Array {
  const to = new Float32Array(from.length);
  const reach = (bell.length - 1) / 2;
  for (let k = 0; k < from.length; k++) {
    const v = from[k]!;
    if (v === 0) continue;
    const r = Math.floor(k / w);
    const last = Math.min(reach, h - 1 - r);
    for (let q = Math.max(-reach, -r); q <= last; q++) to[k + q * w]! += v * bell[q + reach]!;
  }
  return to;
}

/** Keep the two highest values seen in each cell of a row. */
function keepHighest(best: Float32Array, second: Float32Array, at: number, from: Float32Array, start: number, length: number): void {
  for (let i = 0; i < length; i++) {
    const v = from[start + i]!;
    const top = best[at + i]!;
    if (v > top) {
      second[at + i] = top;
      best[at + i] = v;
    } else if (v > second[at + i]!) second[at + i] = v;
  }
}

/** How much stronger than every other area the area is in each cell of a row; below 0 where it is not the strongest. */
function leadOf(to: Float32Array, from: Float32Array, start: number, length: number, best: Float32Array, second: Float32Array, at: number): void {
  for (let i = 0; i < length; i++) {
    const v = from[start + i]!;
    const top = best[at + i]!;
    to[start + i] = (v - (v >= top ? second[at + i]! : top)) / (top + 1e-9);
  }
}

/** The lower of `lead` times `times` and `ground / full - 1`, for a row. */
function lowerOf(to: Float32Array, lead: Float32Array, start: number, length: number, times: number, ground: Float32Array, at: number, full: number): void {
  for (let i = 0; i < length; i++) to[start + i] = Math.min(lead[start + i]! * times, ground[at + i]! / full - 1);
}

/** Corners whose cell has both land and sea among its four, in order. */
function shoreCells(v: Float32Array, w: number): number[] {
  const found: number[] = [];
  for (let c = 0; c < v.length - w - 1; c++) {
    const land = v[c]! > 0;
    if (land !== v[c + 1]! > 0 || land !== v[c + w]! > 0 || land !== v[c + w + 1]! > 0) found.push(c);
  }
  return found;
}

/** Work out the land, a piece at a time so that the server can answer others in between. */
export async function drawLand(pages: readonly LandPage[]): Promise<Land> {
  if (!pages.length) return { coast: [], areas: new Map(), nameSpot: (at) => at };
  const bound = (i: 0 | 1, pick: "min" | "max") => pages.reduce((m, p) => Math[pick](m, p.at[i]), pages[0]!.at[i]);
  const left = bound(0, "min") - MARGIN;
  const bottom = bound(1, "min") - MARGIN;
  const width = Math.ceil((bound(0, "max") + MARGIN - left) / CELL);
  const height = Math.ceil((bound(1, "max") + MARGIN - bottom) / CELL);
  const column = (x: number) => Math.floor((x - left) / CELL);
  const row = (y: number) => Math.floor((y - bottom) / CELL);

  /** Pages per square unit, each page spread out as a bell. */
  const soft = (some: readonly LandPage[], spread: number): Field => {
    const reach = Math.floor((4 * spread) / CELL + 0.5);
    const curve = Float64Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-0.5 * (((i - reach) * CELL) / spread) ** 2));
    const sum = curve.reduce((a, b) => a + b, 0) * CELL;
    const bell = curve.map((v) => v / sum);
    const cells = some.map((p) => [column(p.at[0]), row(p.at[1])] as const);
    const from = (i: 0 | 1) => Math.max(0, cells.reduce((m, c) => Math.min(m, c[i]), Infinity) - reach);
    const to = (i: 0 | 1, most: number) => Math.min(most, cells.reduce((m, c) => Math.max(m, c[i]), 0) + reach + 1);
    const [x, y] = [from(0), from(1)];
    const [w, h] = [to(0, width) - x, to(1, height) - y];
    const rows = new Float32Array(w * h);
    for (const [cx, cy] of cells) {
      const start = (cy - y) * w + cx - x;
      for (let q = Math.max(-reach, x - cx); q <= reach && cx + q < x + w; q++) rows[start + q]! += bell[q + reach]!;
    }
    return { x, y, w, h, v: spreadUpAndDown(rows, w, h, bell) };
  };

  /** Fill the lakes, which are water under `LAKE_MIN`. The sea is never that small: the margin alone is more. */
  const fillLakes = (v: Float32Array) => {
    const seen = new Uint8Array(v.length);
    for (let start = 0; start < v.length; start++) {
      if (seen[start] || v[start]! >= LAND_FROM) continue;
      const lake = [start];
      seen[start] = 1;
      for (let n = 0; n < lake.length; n++) {
        const c = lake[n]!;
        const x = c % width;
        for (const next of [x > 0 ? c - 1 : -1, x < width - 1 ? c + 1 : -1, c - width, c + width]) {
          if (next < 0 || next >= v.length || seen[next] || v[next]! >= LAND_FROM) continue;
          seen[next] = 1;
          lake.push(next);
        }
      }
      if (lake.length * CELL * CELL < LAKE_MIN) for (const c of lake) v[c] = LAND_FROM * 1.02;
    }
  };

  /** The lines around the cells above 0, land on their left side. */
  const rings = (f: Field, least: number): MapRing[] => {
    // A row and a column of sea on every side, so that each line closes.
    const w = f.w + 2;
    const v = new Float32Array(w * (f.h + 2)).fill(-1);
    for (let j = 0; j < f.h; j++) v.set(f.v.subarray(j * f.w, (j + 1) * f.w), (j + 1) * w + 1);
    // A line goes from side to side of the cells: 2c is the side from corner c to the right, 2c + 1 the one up.
    const next = new Int32Array(2 * v.length).fill(-1);
    const starts: number[] = [];
    for (const c of shoreCells(v, w)) {
      const land = [v[c]! > 0, v[c + 1]! > 0, v[c + w + 1]! > 0, v[c + w]! > 0];
      const sides = [2 * c, 2 * (c + 1) + 1, 2 * (c + w), 2 * c + 1];
      const out = [0, 1, 2, 3].filter((s) => land[s] && !land[(s + 1) % 4]);
      const into = [0, 1, 2, 3].filter((s) => !land[s] && land[(s + 1) % 4]);
      for (const s of out) {
        // Two corners of land across from each other stay apart.
        const end = out.length === 1 ? into[0]! : (s + 3) % 4;
        next[sides[s]!] = sides[end]!;
        starts.push(sides[s]!);
      }
    }
    const spot = (side: number): MapSpot => {
      const a = side >> 1;
      const b = side & 1 ? a + w : a + 1;
      const t = v[a]! / (v[a]! - v[b]!);
      return [left + (f.x + (a % w) - 0.5 + (side & 1 ? 0 : t)) * CELL, bottom + (f.y + Math.floor(a / w) - 0.5 + (side & 1 ? t : 0)) * CELL];
    };
    const found: MapRing[] = [];
    for (const start of starts) {
      const line: MapSpot[] = [];
      for (let s = start; next[s]! >= 0; ) {
        line.push(spot(s));
        const then = next[s]!;
        next[s] = -1;
        s = then;
      }
      if (line.length < 7) continue;
      const area = line.reduce((sum, [x, y], i) => sum + x * line[(i + 1) % line.length]![1] - line[(i + 1) % line.length]![0] * y, 0);
      if (Math.abs(area) / 2 < least) continue;
      const thinned = thin(line, STEP);
      // Fewer points can make two sides of a narrow neck cross: 1 of 17,206 rings over made-up maps.
      found.push(crossesItself(thinned) ? thin(line, 0) : thinned);
    }
    return found;
  };

  /** The field on the whole grid. */
  const spreadOut = (f: Field): Float32Array => {
    const v = new Float32Array(width * height);
    for (let j = 0; j < f.h; j++) v.set(f.v.subarray(j * f.w, (j + 1) * f.w), (f.y + j) * width + f.x);
    return v;
  };

  await breathe();
  const ground = spreadOut(soft(pages, SPREAD.coast));
  await breathe();
  fillLakes(ground);
  const coast = rings({ x: 0, y: 0, w: width, h: height, v: ground.map((v) => v / LAND_FROM - 1) }, 0);
  await breathe();

  // The strongest area in each cell, and how strong the next one is.
  const best = new Float32Array(width * height);
  const second = new Float32Array(width * height);
  const strength = new Map<string, Field>();
  for (const [area, own] of Map.groupBy(pages, (p) => p.area)) {
    const f = soft(own, SPREAD.area);
    strength.set(area, f);
    for (let j = 0; j < f.h; j++) keepHighest(best, second, (f.y + j) * width + f.x, f.v, j * f.w, f.w);
  }
  await breathe();

  const tall = spreadOut(soft(pages, SPREAD.height));
  const stand = pages.map((p) => tall[row(p.at[1]) * width + column(p.at[0])]!).sort((a, b) => a - b);
  const heights = HEIGHT_SHARES.map((share) => quantile(stand, share));

  const areas: Land["areas"] = new Map();
  for (const [area, f] of strength) {
    await breathe();
    const lead = new Float32Array(f.v.length);
    for (let j = 0; j < f.h; j++) leadOf(lead, f.v, j * f.w, f.w, best, second, (f.y + j) * width + f.x);
    const step = (times: number, from: Float32Array, full: number): Field => {
      const v = new Float32Array(lead.length);
      for (let j = 0; j < f.h; j++) lowerOf(v, lead, j * f.w, f.w, times, from, (f.y + j) * width + f.x, full);
      return { ...f, v };
    };
    areas.set(area, [rings(step(1, ground, LAND_FROM), PIECE_MIN[0]), rings(step(3, tall, heights[0]!), PIECE_MIN[1]), rings(step(3, tall, heights[1]!), PIECE_MIN[2])]);
  }

  return {
    coast,
    areas,
    nameSpot(at, area, some, spread) {
      const land = areas.get(area)?.[0] ?? [];
      if (insideRings(land, at) || !some.length) return at;
      const f = soft(some, spread);
      const pick = (allowed: (spot: MapSpot) => boolean): MapSpot | null => {
        let most = 0;
        let found: MapSpot | null = null;
        for (let k = 0; k < f.v.length; k++) {
          if (f.v[k]! <= most) continue;
          const at = (from: number, cell: number) => Math.round((from + (cell + 0.5) * CELL) * 10_000) / 10_000;
          const spot: MapSpot = [at(left, f.x + (k % f.w)), at(bottom, f.y + Math.floor(k / f.w))];
          if (allowed(spot)) [most, found] = [f.v[k]!, spot];
        }
        return found;
      };
      return pick((spot) => insideRings(land, spot)) ?? pick(() => true)!;
    },
  };
}
