/**
 * Where the panels lie and how much of the map they leave free, for a drawing
 * of a given size. One place for it: the page's style only gives the look, so
 * the drawing and the panels cannot disagree. No DOM.
 */
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import type { Box } from "./map-model.ts";

/** The drawing's size, and how much of each side the page's own panels take. */
export interface Frame {
  w: number;
  h: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}
export const middleOf = (f: Frame): MapSpot => [(f.left + f.w - f.right) / 2, (f.top + f.h - f.bottom) / 2];

/** `wide`: the card beside the map. `below`: the card under it. `phone`: the lists behind a button. `low`: a phone on its side, or a very low window. */
export type LayoutName = "wide" | "below" | "phone" | "low";

export interface Layout {
  name: LayoutName;
  coarse: boolean;
  /** The lists are behind the button «Lists». */
  folded: boolean;
  /** What is free with nothing open. */
  rest: Frame;
  side: { left: number; top: number; w: number; high: number; openW: number };
  card: { left: number; top: number; w: number; high: number; /** It has this height whatever it holds, so it never grows upwards under the hand. */ fixed: boolean };
  /** The line that says where one is, and the zoom buttons (from the right, or the left on a low window). */
  where: MapSpot;
  zoom: { left?: number; right?: number; bottom: number };
}

/** Room for the list that says what the numbers on the map are. */
export interface NumbersRoom {
  box: Box;
  columns: number;
  rows: number;
  /** The height of a row. */
  cell: number;
}

/** A finger needs this much. */
export const FINGER = 44;
const LOW = 480, PHONE = 700, BESIDE = 1000;
/** The three zoom buttons side by side. */
const ZOOM_W = 200;
const CARD_W = 330;

export function layoutOf(w: number, h: number, coarse = false): Layout {
  const button = coarse || w <= PHONE ? FINGER : 36;
  if (h < LOW && w <= BESIDE) {
    const side = w >= 800 ? 300 : Math.min(236, Math.round(w * 0.4)), card = Math.min(320, Math.round(w * 0.5));
    return {
      name: "low", coarse, folded: true,
      rest: { w, h, left: side + 20, top: 8, right: 8, bottom: 8 },
      side: { left: 8, top: 8, w: side, high: h - 8 - FINGER - 24, openW: Math.min(360, w - 16) },
      card: { left: 8, top: 8, w: card, high: h - 16, fixed: true },
      where: [side + 20, 8],
      zoom: { left: 8, bottom: 8 },
    };
  }
  if (w <= PHONE) {
    const high = Math.round(h * 0.52), layout: Layout = {
      name: "phone", coarse, folded: true,
      rest: { w, h, left: 8, top: 72, right: 8, bottom: 0 },
      side: { left: 8, top: 8, w: w - 16, high: h - 16, openW: w - 16 },
      card: { left: 8, top: h - 8 - high, w: w - 16, high, fixed: true },
      where: [8, 72],
      zoom: { right: 8, bottom: 8 },
    };
    layout.rest.bottom = h - numbersRoom(layout, NOTHING)!.box[1] + 8;
    return layout;
  }
  const side = w > 1100 ? 304 : 260, left = side + 32, below = w <= BESIDE;
  const layout: Layout = {
    name: below ? "below" : "wide", coarse, folded: false,
    rest: { w, h, left, top: 24, right: 24, bottom: 0 },
    side: { left: 16, top: 16, w: side, high: h - 32, openW: side },
    card: { left: 0, top: 0, w: 0, high: 0, fixed: below },
    where: [left, 16],
    zoom: { right: 16, bottom: 16 },
  };
  layout.rest.bottom = Math.max(button + 24, h - numbersRoom(layout, NOTHING)!.box[1] + 8);
  if (below) {
    const high = Math.round(h * 0.44);
    layout.card = { left, top: h - 16 - high, w: w - left - 16, high, fixed: true };
  } else layout.card = { left: w - 16 - CARD_W, top: 16, w: CARD_W, high: h - 16 - layout.rest.bottom, fixed: false };
  return layout;
}

/** What is open, as far as it takes room. `sideHigh` is the height of the panel with the search. */
export interface Taken {
  card: boolean;
  searching: boolean;
  sideHigh?: number;
}
const NOTHING: Taken = { card: false, searching: false };

/** Null where there is no room for it: then the map has no numbers. */
export function numbersRoom(l: Layout, { card, searching }: Taken): NumbersRoom | null {
  const { w, h } = l.rest, pad = 8;
  if (l.name === "low") {
    if (card || searching) return null;
    const top = 8 + FINGER + 28, bottom = h - 8 - FINGER - 8, cell = l.coarse ? FINGER : 32, rows = Math.floor((bottom - top - pad) / cell);
    return rows < 1 ? null : { box: [8, bottom - rows * cell - pad, 8 + l.side.w, bottom], columns: l.side.w < 300 ? 2 : 3, rows, cell };
  }
  if (l.name === "phone") {
    if (card) return null;
    const bottom = h - 8 - FINGER - 8, cell = l.coarse ? FINGER : 32, rows = searching || h < 600 ? 2 : h < 740 ? 3 : 4;
    return { box: [8, bottom - rows * cell - pad, w - 8, bottom], columns: 3, rows, cell };
  }
  if (l.name === "below" && card) return null;
  // Beside the zoom buttons where there is room for three names, else above them.
  const from = l.rest.left, cell = l.coarse ? FINGER : 26, beside = w - from - 28 - ZOOM_W, wide = beside >= 3 * 160;
  const right = wide ? from + beside : w - 16, bottom = wide ? h - 16 : h - 16 - (l.coarse ? FINGER : 36) - 8, rows = 2;
  return { box: [from, bottom - rows * cell - pad, right, bottom], columns: Math.max(1, Math.min(5, Math.floor((right - from) / 160))), rows, cell };
}

/** What is left of the map beside the open card, or under the search on a phone. */
export function roomOf(l: Layout, t: Taken): Frame {
  const { rest } = l;
  if (l.name === "wide") return t.card ? { ...rest, right: CARD_W + 36 } : rest;
  if (l.name === "below") return t.card ? { ...rest, bottom: l.card.high + 28 } : rest;
  if (l.name === "low") return t.card ? { ...rest, left: l.card.w + 20 } : rest;
  if (t.card) return { ...rest, bottom: l.card.high + 20 };
  if (!t.searching) return rest;
  return { ...rest, top: Math.min(rest.h * SIDE_MOST, Math.max(rest.top, (t.sideHigh ?? 0) + 20)), bottom: rest.h - numbersRoom(l, t)!.box[1] + 8 };
}
/** On a phone the search with its hits takes at most this much. */
const SIDE_MOST = 0.55;

/** Every room there can be on this screen, for the limits of the view. */
export const roomsOf = (l: Layout): Frame[] =>
  [NOTHING, { card: true, searching: false }, { card: false, searching: true, sideHigh: l.rest.h }].map((t) => roomOf(l, t));
