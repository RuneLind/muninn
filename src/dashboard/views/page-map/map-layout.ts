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

/** `wide`: the card beside the map. `below`: the card under it. `phone`: the lists behind a button. `low`: a phone on its side, or another window that is low and wide. */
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
  /** The height of a row, and the lines of a name that go in it. */
  cell: number;
  lines: number;
}
/** The letters of that list, and what a row has beside its name: the mark and the empty room. */
const NUMBERS_LINE = 1.15, NUMBERS_ROW = 35;
export const numbersFont = (l: Layout): number => (l.name === "low" || l.rest.w < 360 ? 11.5 : 12);

/** A finger needs this much. */
export const FINGER = 44;
const LOW = 480, PHONE = 700, BESIDE = 1000;
/** So much wider than high a low window must be to have the card and the search beside the map. */
const WIDE = 1.25;
/**
 * How an upright phone's height is shared: the search with its hits takes at most `SIDE_MOST`, and the card is no lower than `CARD_LEAST`,
 * so that its link is in sight. What is short of room gives way in this order: the list of numbers (under `LONG` in a search, and it has one row under `SHORT`), the hits, the map.
 */
const SIDE_MOST = 0.55, CARD_LEAST = 180, MAP_LEAST = 44, SHORT = 320, LONG = 740;
/** The three zoom buttons side by side. */
const ZOOM_W = 200;
const CARD_W = 330;

export function layoutOf(w: number, h: number, coarse = false): Layout {
  const button = coarse || w <= PHONE ? FINGER : 36;
  if (h < LOW && w <= BESIDE && w > WIDE * h) {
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
    // Under the search and over the card a third of the height is left for the map, where the card is not too low then.
    const high = Math.max(Math.min(Math.round(h * 0.52), Math.round((h * 2) / 3) - 80), Math.min(CARD_LEAST, h - 80 - MAP_LEAST)), layout: Layout = {
      name: "phone", coarse, folded: true,
      rest: { w, h, left: 8, top: 72, right: 8, bottom: 0 },
      side: { left: 8, top: 8, w: w - 16, high: Math.round(h * SIDE_MOST) - 20, openW: w - 16 },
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
  // The rows of a mouse are high enough for two lines, and the map is as large as if they were not.
  layout.rest.bottom = Math.max(button + 24, h - numbersRoom(layout, NOTHING)!.box[1] + (coarse ? 8 : 0));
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
  const { w, h } = l.rest, pad = 8, lines = (cell: number) => Math.floor(cell / (numbersFont(l) * NUMBERS_LINE));
  if (l.name === "low") {
    if (card || searching) return null;
    const top = 8 + FINGER + 28, bottom = h - 8 - FINGER - 8, cell = l.coarse ? FINGER : 32, rows = Math.floor((bottom - top - pad) / cell);
    return rows < 1 ? null : { box: [8, bottom - rows * cell - pad, 8 + l.side.w, bottom], columns: l.side.w < 300 ? 2 : 3, rows, cell, lines: lines(cell) };
  }
  if (l.name === "phone") {
    if (card || (searching && h < LONG)) return null;
    const bottom = h - 8 - FINGER - 8, cell = l.coarse ? FINGER : 32, rows = h < SHORT ? 1 : searching || h < 600 ? 2 : h < LONG ? 3 : 4;
    return { box: [8, bottom - rows * cell - pad, w - 8, bottom], columns: 3, rows, cell, lines: lines(cell) };
  }
  if (l.name === "below" && card) return null;
  // Beside the zoom buttons where there is room for three names, else above them.
  const from = l.rest.left, cell = l.coarse ? FINGER : 30, beside = w - from - 28 - ZOOM_W, wide = beside >= 3 * 160;
  const right = wide ? from + beside : w - 16, bottom = wide ? h - 16 : h - 16 - (l.coarse ? FINGER : 36) - 8, rows = 2;
  return { box: [from, bottom - rows * cell - pad, right, bottom], columns: Math.max(1, Math.min(5, Math.floor((right - from) / 160))), rows, cell, lines: lines(cell) };
}

/**
 * How the names stand in that room: as many columns as leave each name whole,
 * and no fewer than all of them need. `cut`: what does not fit even so.
 */
export function numbersGrid(room: NumbersRoom, names: readonly string[], measure: (text: string) => number): { columns: number; width: number; cut: ReadonlySet<string> } {
  const wide = room.box[2] - room.box[0] - 10, least = Math.max(1, Math.ceil(names.length / room.rows));
  for (let c = Math.max(room.columns, least); ; c--) {
    const width = Math.floor(wide / c), cut = new Set(names.filter((name) => !fits(name, width - NUMBERS_ROW, room.lines, measure)));
    if (!cut.size || c <= least) return { columns: Math.max(1, Math.min(c, names.length)), width, cut };
  }
}
/** Whether a text goes in so many lines with no word broken. */
function fits(text: string, width: number, lines: number, measure: (text: string) => number): boolean {
  let line = "", count = 1;
  for (const word of text.split(" ")) {
    if (measure(word) > width) return false;
    const longer = line ? `${line} ${word}` : word;
    if (measure(longer) <= width) line = longer;
    else [line, count] = [word, count + 1];
  }
  return count <= lines;
}

/** What is left of the map beside the open card, or under the search on a phone. */
export function roomOf(l: Layout, t: Taken): Frame {
  const { rest } = l;
  if (l.name === "wide") return t.card ? { ...rest, right: CARD_W + 36 } : rest;
  if (l.name === "below") return t.card ? { ...rest, bottom: l.card.high + 28 } : rest;
  if (l.name === "low") return t.card ? { ...rest, left: l.card.w + 20 } : rest;
  if (t.card) return { ...rest, bottom: l.card.high + 20 };
  if (!t.searching) return rest;
  const numbers = numbersRoom(l, t);
  return { ...rest, top: Math.min(rest.h * SIDE_MOST, Math.max(rest.top, (t.sideHigh ?? 0) + 20)), bottom: numbers ? rest.h - numbers.box[1] + 8 : FINGER + 16 };
}

/** Every room there can be on this screen, for the limits of the view. */
export const roomsOf = (l: Layout): Frame[] =>
  [NOTHING, { card: true, searching: false }, { card: false, searching: true, sideHigh: l.rest.h }].map((t) => roomOf(l, t));
