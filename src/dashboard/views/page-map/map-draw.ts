/** One picture of the map on a canvas: the land, the pages' marks and the names. It reads no element but the canvas it is given. */
import type { MapRing, MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import type { Box, MapArea, MapModel, MapPage } from "./map-model.ts";
import { pullOf, thicknessOf } from "./map-lines.ts";
import { crosses, SANS, wrap, type DrawnName } from "./map-names.ts";
import { middleOf, project, radiusOf, type Frame, type Projection, type View } from "./map-view.ts";

export interface MapInks {
  page: string;
  text: string;
  /** The land under the areas, seen where a small piece has none. */
  ground: string;
  fresh: string;
  glow: string;
  areas: { fill: [string, string, string]; edge: string; mark: string; name: string }[];
}

/** How much of the ink a page from one source has: a little of the land shows through. */
export const SOURCE_ALPHA = 0.72;
/** The lines let the land show through too. */
const LINE_ALPHA = 0.5;

/** An area's colours from its hue: the same in the two dark looks, and in the two light ones. */
export const areaInks = (hue: number, dark: boolean): MapInks["areas"][number] =>
  dark
    ? { fill: [`oklch(0.275 0.028 ${hue})`, `oklch(0.32 0.042 ${hue})`, `oklch(0.37 0.058 ${hue})`], edge: `oklch(0.5 0.05 ${hue})`, mark: `oklch(0.74 0.085 ${hue})`, name: `oklch(0.9 0.05 ${hue})` }
    : { fill: [`oklch(0.905 0.032 ${hue})`, `oklch(0.868 0.05 ${hue})`, `oklch(0.825 0.068 ${hue})`], edge: `oklch(0.7 0.055 ${hue})`, mark: `oklch(0.5 0.095 ${hue})`, name: `oklch(0.33 0.075 ${hue})` };

/** What is new: the same colours in the lists (`--pm-new`, `--pm-glow`). */
export const freshInks = (dark: boolean): Pick<MapInks, "fresh" | "glow"> =>
  dark ? { fresh: "oklch(0.83 0.16 72)", glow: "oklch(0.8 0.16 72 / .2)" } : { fresh: "oklch(0.62 0.2 38)", glow: "oklch(0.7 0.19 45 / .24)" };

export interface MapPaths {
  coast: Path2D;
  areas: Path2D[][];
}
const pathOf = (rings: readonly MapRing[]): Path2D => {
  const p = new Path2D();
  for (const r of rings) {
    for (let i = 0; i < r.length; i += 2) i ? p.lineTo(r[i]!, r[i + 1]!) : p.moveTo(r[i]!, r[i + 1]!);
    p.closePath();
  }
  return p;
};
export const mapPaths = (map: MapModel): MapPaths => ({ coast: pathOf(map.answer.coast), areas: map.areas.map((a) => a.land.map(pathOf)) });

export interface Picture {
  map: MapModel;
  paths: MapPaths;
  inks: MapInks;
  view: View;
  frame: Frame;
  /** Pixels of the screen for one of the page's. */
  dense: number;
  names: readonly DrawnName[];
  chosen: MapPage | null;
  /** The open area: the others' land is faint, and its lines are drawn. */
  area: MapArea | null;
  hits: ReadonlySet<MapPage> | null;
  hover: MapPage | null;
  /** All that lies over the map, for the sign at `hover`. */
  covered: readonly Box[];
  /** The map is moved with the keys: then a cross shows the middle of what is free, where Enter opens the nearest page. */
  cross: MapSpot | null;
}

export function drawMap(cx: CanvasRenderingContext2D, p: Picture): void {
  const { map, inks, view, frame, dense, hits } = p;
  const at = project(view, frame), [mx, my] = middleOf(frame), near = at.zoom;
  cx.setTransform(1, 0, 0, 1, 0, 0);
  cx.globalAlpha = 1;
  cx.fillStyle = inks.page;
  cx.fillRect(0, 0, frame.w * dense + 1, frame.h * dense + 1);
  drawLand(cx, p, mx, my);

  cx.setTransform(dense, 0, 0, dense, 0, 0);
  if (p.area) drawLines(cx, p.area, at, inks);
  const inSight = map.pages.filter((q) => {
    const x = at.x(q.at), y = at.y(q.at);
    return x > -30 && x < frame.w + 30 && y > -30 && y < frame.h + 30;
  });
  // The larger marks last, so a subject with many links is never under a small dot.
  inSight.sort((a, b) => a.size - b.size);
  const dot = (q: MapPage, r: number) => {
    cx.beginPath();
    cx.arc(at.x(q.at), at.y(q.at), r, 0, 7);
  };
  if (!hits) {
    cx.fillStyle = inks.glow;
    for (const q of inSight) if (q.fresh) {
      dot(q, radiusOf(q, near) * 1.4 + Math.min(4.5, 3.2 * near + 0.6));
      cx.fill();
    }
  }
  for (const q of inSight) {
    if (hits?.has(q)) continue;
    const r = radiusOf(q, near), fresh = q.fresh && !hits, ink = fresh ? inks.fresh : inks.areas[q.inArea.index]!.mark;
    if (q.kind === "source") {
      cx.globalAlpha = hits ? 0.22 : fresh ? 1 : SOURCE_ALPHA;
      cx.fillStyle = ink;
      dot(q, fresh ? r + 0.7 : r);
      cx.fill();
    } else {
      cx.globalAlpha = hits ? 0.22 : 1;
      cx.fillStyle = inks.page;
      cx.strokeStyle = ink;
      cx.lineWidth = Math.max(1.2, r * 0.32);
      dot(q, r);
      cx.fill();
      cx.stroke();
    }
  }
  cx.globalAlpha = 1;
  if (hits) {
    cx.fillStyle = inks.text;
    cx.strokeStyle = inks.page;
    cx.lineWidth = 1.6;
    for (const q of inSight) if (hits.has(q)) {
      dot(q, Math.max(radiusOf(q, near), 3) + 0.8);
      cx.fill();
      cx.stroke();
    }
  }
  cx.strokeStyle = inks.text;
  for (const [q, w] of [[p.hover, 1.5], [p.chosen, 2.5]] as const) if (q) {
    cx.lineWidth = w;
    dot(q, radiusOf(q, near) + 4);
    cx.stroke();
  }
  for (const n of p.names) drawName(cx, n, inks);
  if (p.hover && p.hover !== p.chosen && !p.names.some((n) => "page" in n.of && n.of.page === p.hover)) drawSign(cx, p.hover, at.x(p.hover.at), at.y(p.hover.at), frame, p.covered, inks);
  if (p.cross) {
    cx.strokeStyle = inks.text;
    cx.lineWidth = 1.5;
    cx.beginPath();
    const [x, y] = p.cross;
    cx.moveTo(x - 9, y);
    cx.lineTo(x + 9, y);
    cx.moveTo(x, y - 9);
    cx.lineTo(x, y + 9);
    cx.stroke();
  }
}

/** Under the pages' marks, so that none is hidden. */
function drawLines(cx: CanvasRenderingContext2D, area: MapArea, at: Projection, inks: MapInks): void {
  cx.strokeStyle = inks.text;
  cx.globalAlpha = LINE_ALPHA;
  for (const { from, to, pairs } of area.lines) {
    const a: MapSpot = [at.x(from.at), at.y(from.at)], b: MapSpot = [at.x(to.at), at.y(to.at)];
    cx.lineWidth = thicknessOf(pairs);
    cx.beginPath();
    cx.moveTo(...a);
    cx.quadraticCurveTo(...pullOf(a, b), ...b);
    cx.stroke();
  }
  cx.globalAlpha = 1;
}

function drawLand(cx: CanvasRenderingContext2D, { paths, inks, view, dense, area, hits }: Picture, mx: number, my: number): void {
  const k = view.k * dense, px = 1 / view.k;
  cx.setTransform(k, 0, 0, -k, (mx - view.x * view.k) * dense, (my + view.y * view.k) * dense);
  cx.lineJoin = "round";
  cx.strokeStyle = inks.text;
  for (const [w, alpha] of [[18, 0.035], [9, 0.05]] as const) {
    cx.globalAlpha = alpha;
    cx.lineWidth = w * px;
    cx.stroke(paths.coast);
  }
  cx.globalAlpha = 1;
  cx.fillStyle = inks.ground;
  cx.fill(paths.coast, "evenodd");
  paths.areas.forEach((heights, i) => {
    const own = inks.areas[i]!;
    cx.globalAlpha = area && area.index !== i ? 0.45 : 1;
    heights.forEach((h, step) => {
      cx.fillStyle = own.fill[step]!;
      cx.fill(h, "evenodd");
    });
    cx.globalAlpha = 0.55;
    cx.lineWidth = px;
    cx.strokeStyle = own.edge;
    cx.stroke(heights[0]!);
  });
  if (hits) {
    cx.globalAlpha = 0.35;
    cx.fillStyle = inks.page;
    cx.fill(paths.coast, "evenodd");
  }
  cx.globalAlpha = 0.45;
  cx.lineWidth = 1.2 * px;
  cx.strokeStyle = inks.text;
  cx.stroke(paths.coast);
  cx.globalAlpha = 1;
}

function drawName(cx: CanvasRenderingContext2D, n: DrawnName, inks: MapInks): void {
  const ink = n.ink ? inks.areas[n.ink.index]!.name : inks.text, middle = (n.box[0] + n.box[2]) / 2;
  cx.font = n.font;
  cx.textBaseline = "middle";
  cx.textAlign = n.centred ? "center" : "left";
  cx.lineJoin = "round";
  if (n.number !== undefined) return drawNumber(cx, n, inks);
  n.lines.forEach((text, i) => {
    const x = n.centred ? middle : n.box[0], y = n.box[1] + (i + 0.5) * n.line;
    cx.globalAlpha = 0.8;
    cx.lineWidth = 3.5;
    cx.strokeStyle = inks.page;
    cx.strokeText(text, x, y);
    cx.globalAlpha = 1;
    cx.fillStyle = ink;
    cx.fillText(text, x, y);
  });
}

/** An area's number: the same round mark as in the lists (`.pm-no`). */
function drawNumber(cx: CanvasRenderingContext2D, n: DrawnName, inks: MapInks): void {
  const x = (n.box[0] + n.box[2]) / 2, y = (n.box[1] + n.box[3]) / 2;
  cx.beginPath();
  cx.arc(x, y, (n.box[2] - n.box[0]) / 2, 0, 7);
  cx.fillStyle = inks.areas[n.ink!.index]!.mark;
  cx.fill();
  cx.lineWidth = 1.5;
  cx.strokeStyle = inks.page;
  cx.stroke();
  cx.fillStyle = inks.page;
  cx.fillText(n.lines[0]!, x, y + 0.5);
}

/** The title of the page under the pointer, on a sign over the map, so the names around it stay where they are. Above to the right, above to the left or the same below: the first that is in the window and under no panel, or none. */
function drawSign(cx: CanvasRenderingContext2D, page: MapPage, px: number, py: number, frame: Frame, covered: readonly Box[], inks: MapInks): void {
  const lines = wrap(page.title, 34, 3);
  cx.font = `600 13px ${SANS}`;
  const w = Math.max(...lines.map((l) => cx.measureText(l).width)) + 16, h = lines.length * 16 + 10;
  const places = [py - h - 8, py + 8].flatMap((y) => [px + 12, px - 12 - w].map((x) => [Math.max(4, Math.min(frame.w - w - 4, x)), y] as const));
  const free = places.find(([x, y]) => y >= 4 && y + h <= frame.h - 4 && !covered.some((c) => crosses(c, [x, y, x + w, y + h])));
  if (!free) return;
  const [x, y] = free;
  cx.fillStyle = inks.text;
  cx.beginPath();
  cx.roundRect(x, y, w, h, 6);
  cx.fill();
  cx.fillStyle = inks.page;
  cx.textAlign = "left";
  cx.textBaseline = "middle";
  lines.forEach((l, i) => cx.fillText(l, x + 8, y + 13 + i * 16));
}
