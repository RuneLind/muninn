/**
 * Whose land is where, on a grid: the names ask it for each letter, and to ask
 * the coast lines themselves takes too long for a picture. No DOM.
 */
import type { MapRing, MapSpot } from "../../../wiki/work-map/page-map-types.ts";

export interface Ground {
  /** The index of the area whose land it is; -1 on the sea. */
  at(x: number, y: number): number;
  /** Spots spread over an area's land with land of its own all around, for its number. */
  spots(area: number): readonly MapSpot[];
}

/** Cells along the longer side. */
const CELLS = 900;
/** How far apart an area's spots are, and how much of its own land each has on all sides, in map units. */
const APART = 0.05, CLEAR = 0.02;

export function groundOf(lands: readonly (readonly MapRing[])[], [x0, y0, x1, y1]: readonly [number, number, number, number]): Ground {
  const cell = Math.max(x1 - x0, y1 - y0, 0.01) / CELLS, w = Math.ceil((x1 - x0) / cell) + 1, h = Math.ceil((y1 - y0) / cell) + 1;
  const owner = new Int16Array(w * h).fill(-1);
  lands.forEach((rings, area) => {
    // The crossings of each row's middle, two and two: inside is between them (even-odd).
    const rows: number[][] = [];
    for (const r of rings) for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      let [ax, ay, bx, by] = [r[j]!, r[j + 1]!, r[i]!, r[i + 1]!];
      if (ay > by) [ax, ay, bx, by] = [bx, by, ax, ay];
      for (let row = Math.max(0, Math.ceil((ay - y0) / cell - 0.5)); row < h && y0 + (row + 0.5) * cell < by; row++) (rows[row] ??= []).push(ax + ((y0 + (row + 0.5) * cell - ay) / (by - ay)) * (bx - ax));
    }
    rows.forEach((xs, row) => {
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const from = Math.max(0, Math.ceil((xs[i]! - x0) / cell - 0.5)), to = Math.min(w, Math.ceil((xs[i + 1]! - x0) / cell - 0.5));
        if (to > from) owner.fill(area, row * w + from, row * w + to);
      }
    });
  });
  const at = (x: number, y: number) => {
    const i = Math.floor((x - x0) / cell), j = Math.floor((y - y0) / cell);
    return i < 0 || j < 0 || i >= w || j >= h ? -1 : owner[j * w + i]!;
  };
  const spots: MapSpot[][] = lands.map(() => []);
  for (let y = y0; y <= y1; y += APART) for (let x = x0; x <= x1; x += APART) {
    const area = at(x, y);
    if (area >= 0 && at(x - CLEAR, y) === area && at(x + CLEAR, y) === area && at(x, y - CLEAR) === area && at(x, y + CLEAR) === area) spots[area]!.push([x, y]);
  }
  return { at, spots: (area) => spots[area]! };
}
