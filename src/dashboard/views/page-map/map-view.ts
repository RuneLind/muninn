/** What is where on the screen: the view, its zoom, and the page nearest to a tap. No DOM. */
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import type { Box, MapPage } from "./map-model.ts";

/** Pixels for one map unit at zoom 1, where the whole map fills a laptop's screen. */
export const UNIT = 390;
const ZOOM_MAX = 26;

/** The spot in the middle, and pixels for one map unit. */
export interface View {
  x: number;
  y: number;
  k: number;
}

/** The drawing's size, and how much of each side the page's own panels take. */
export interface Frame {
  w: number;
  h: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const isPhone = (w: number): boolean => w <= 700;
/** A narrow tablet has its card below the map, not beside it. */
export const cardBelow = (w: number): boolean => w <= 1000;

/** The sides with nothing open. They follow only the size, so an opened card never moves the map. */
export function restingFrame(w: number, h: number): Frame {
  if (isPhone(w)) return { w, h, left: 8, right: 8, top: 72, bottom: 190 };
  return { w, h, left: w > 1100 ? 336 : 292, right: 24, top: 24, bottom: 66 };
}

export const middleOf = (f: Frame): MapSpot => [(f.left + f.w - f.right) / 2, (f.top + f.h - f.bottom) / 2];

export interface Projection {
  x(spot: MapSpot): number;
  y(spot: MapSpot): number;
  spot(px: number, py: number): MapSpot;
  zoom: number;
}
export function project(v: View, f: Frame): Projection {
  const [mx, my] = middleOf(f);
  return {
    x: (s) => mx + (s[0] - v.x) * v.k,
    y: (s) => my - (s[1] - v.y) * v.k,
    spot: (px, py) => [v.x + (px - mx) / v.k, v.y - (py - my) / v.k],
    zoom: v.k / UNIT,
  };
}

/** The view that shows `box` in the middle of what `room` leaves free. */
export function fit(box: Box, rest: Frame, room: Frame = rest, zoomMost = 6): View {
  const wide = Math.max(40, room.w - room.left - room.right), high = Math.max(40, room.h - room.top - room.bottom);
  const k = Math.min(0.94 * Math.min(wide / Math.max(box[2] - box[0], 0.01), high / Math.max(box[3] - box[1], 0.01)), zoomMost * UNIT);
  return viewWith([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2], middleOf(room), k, rest);
}

/** The view at `k` that has `spot` at a point of the screen. */
export function viewWith(spot: MapSpot, [px, py]: MapSpot, k: number, rest: Frame): View {
  const [mx, my] = middleOf(rest);
  return { x: spot[0] - (px - mx) / k, y: spot[1] + (py - my) / k, k };
}

export const pad = (b: Box, by: number): Box => [b[0] - by, b[1] - by, b[2] + by, b[3] + by];
export const wholeMap = (reach: Box, rest: Frame): View => fit(pad(reach, 0.02), rest);

/** The zoom kept between a little further out than the whole map and close enough to tell two pages apart. */
export const limitZoom = (k: number, whole: View): number => Math.max(whole.k * 0.8, Math.min(k, ZOOM_MAX * UNIT));
/** The middle never leaves the map. */
export const hold = (v: View, reach: Box): View => ({ k: v.k, x: Math.max(reach[0], Math.min(reach[2], v.x)), y: Math.max(reach[1], Math.min(reach[3], v.y)) });

/** Zoom by a factor, with what is under the point staying there. */
export function zoomAt(v: View, f: Frame, factor: number, at: MapSpot, reach: Box, whole: View): View {
  return hold(viewWith(project(v, f).spot(...at), at, limitZoom(v.k * factor, whole), f), reach);
}

/** Far apart it goes out a little first and then in, so one sees where the trip leads. `u` runs from 0 to 1. */
export function between(from: View, to: View, u: number, w: number): View {
  if (u >= 1) return to;
  const e = u < 0.5 ? 4 * u ** 3 : 1 - (-2 * u + 2) ** 3 / 2;
  const far = (Math.hypot(to.x - from.x, to.y - from.y) * Math.min(from.k, to.k)) / Math.max(w, 1);
  const dip = Math.min(0.75, Math.max(0, far - 0.4) * 0.5) * Math.sin(Math.PI * e);
  return { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, k: Math.exp(Math.log(from.k) * (1 - e) + Math.log(to.k) * e - dip) };
}

/** A page's mark on the screen. */
export const radiusOf = (p: MapPage, zoom: number): number => p.size * Math.max(0.5, Math.min(3.2, 0.5 + 0.42 * zoom));

/** The page whose middle is nearest to the point, among those within reach of it. */
export function nearest(pages: readonly MapPage[], at: Projection, px: number, py: number, reach: number): { page: MapPage; off: number } | null {
  let best: { page: MapPage; off: number } | null = null;
  for (const page of pages) {
    const off = Math.hypot(at.x(page.at) - px, at.y(page.at) - py);
    if (off < (best?.off ?? Infinity) && off < Math.max(reach, radiusOf(page, at.zoom) + 5)) best = { page, off };
  }
  return best;
}

const REACH = { finger: 20, mouse: 8 };
/** What a tap or a click beside no name means: a page, or «go nearer» where a finger cannot tell the pages apart. */
export function tapped(pages: readonly MapPage[], at: Projection, px: number, py: number, by: keyof typeof REACH): { page: MapPage; off: number } | "nearer" | null {
  const hit = nearest(pages, at, px, py, REACH[by]);
  if (!hit || by === "mouse" || at.zoom >= ZOOM_MAX * 0.99) return hit;
  const crowded = pages.some((q) => q !== hit.page && Math.hypot(at.x(q.at) - px, at.y(q.at) - py) < hit.off + 6);
  return crowded ? "nearer" : hit;
}

/** The pages that stand nearest to this one. */
export function neighbours(pages: readonly MapPage[], page: MapPage, count = 5): MapPage[] {
  return pages
    .filter((p) => p !== page)
    .map((p) => ({ p, d: Math.hypot(p.at[0] - page.at[0], p.at[1] - page.at[1]) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, count)
    .map(({ p }) => p);
}
