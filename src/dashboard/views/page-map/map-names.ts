/**
 * The names on the map: which are drawn, and where. They are placed one at a
 * time, the most important first, never on top of another, and with at most a
 * third of the letters on another area's land. The words of a line stand on any. What was there before keeps its
 * spot on the land or goes away; unless the map moves, what is missing is added
 * where there is room. Which picture is shown at rest is said in `map-rest.ts`.
 * No DOM: the letters are measured by the caller.
 */
import { insideRings } from "../../../wiki/work-map/page-map-land.ts";
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import type { NumbersRoom } from "./map-layout.ts";
import { goesThrough, wayOf, wordSpots, type MapLine } from "./map-lines.ts";
import type { Box, MapArea, MapModel, MapPage, MapPlace } from "./map-model.ts";
import { project, radiusOf, type Frame, type View } from "./map-view.ts";

export const SANS = `-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`;
const SERIF = `ui-serif, "New York", Georgia, serif`;

/** Where the names of areas give way to those of places, and where the pages get theirs. */
const PLACES_FROM = 1.45, PAGES_FROM = 2.1, AREAS_TO = 2.7;
/** The part of a name's letters that may stand on another area's land: for a new spot, and to keep one. */
const ABROAD_NEW = 0.3, ABROAD = 1 / 3;
/** The most hits that get their title on the map, and the most titles in all. */
const HITS_NAMED = 14, TITLES_MOST = 260;
/** How near the side of the screen a name is pushed in to, and how far outside its own spot can be before the push gives way. */
const EDGE = 6, OUT_LEFT = 30, OUT_RIGHT = 10;
/** An area whose middle is this far inside what is free is well in sight. */
const WELL_IN = 40;

export type NameOf = { page: MapPage } | { area: MapArea } | { place: MapPlace } | { line: MapLine };

export interface DrawnName {
  key: string;
  of: NameOf;
  lines: string[];
  font: string;
  /** The height of a line. */
  line: number;
  /** The letters' box. */
  box: Box;
  centred: boolean;
  /** Whose ink it has; the text's own for the chosen page and for hits. */
  ink: MapArea | null;
  /** The number that stands for an area's name. */
  number?: number;
  /** The spot of the map that a number, or the words of a line, is placed from. */
  anchor?: MapSpot;
  /** Which of its forms and spots it has. */
  form: number;
  spot: number;
  /** How far to the right of that spot it is: pushed in from the side of the screen when it was placed. */
  push?: number;
}

export interface NamesAsked {
  map: MapModel;
  view: View;
  frame: Frame;
  measure(font: string, text: string): number;
  /** What lies over the map: the panels. */
  covered: readonly Box[];
  chosen: MapPage | null;
  hits: readonly MapPage[] | null;
  /** The areas that the line over the hits names: their names go before the titles of the hits. */
  named: readonly MapArea[];
  /** The lines from the open area: each has its words where there is room, after the names of areas and before those of places and pages. */
  lines: readonly MapLine[];
  /** With an area open, the place that one looks at: named before the words of the lines. */
  place: MapPlace | null;
  /** Room for the list that explains the numbers; without it there are none. */
  numbers: NumbersRoom | null;
  /** The map moves: nothing is added. */
  moves: boolean;
  /** The picture before; null to come to the view directly. */
  before: Before | null;
}

/** The names of one picture. */
export interface Laid {
  /** The most important first. */
  names: readonly DrawnName[];
  bands: Bands;
  /** How many areas well in sight have neither a name nor a number, and how many areas have their name. */
  bare: number;
  named: number;
}
export interface Before extends Pick<Laid, "names" | "bands"> {
  view: View;
  /** What is open or found has its name before those that stand. */
  first: boolean;
}
interface Bands {
  places: boolean;
  pages: boolean;
}

/** A way to write a name: its lines, its letters, and the empty space it wants around it. */
interface Form {
  lines: string[];
  font: string;
  line: number;
  w: number;
  h: number;
  /** The middle of each letter, from the middle of its line. */
  letters: readonly (readonly number[])[];
  space: number;
}
/** From the name's own place on the screen to the left and the top of its box. */
type Spots = readonly MapSpot[];

export const crosses = (a: Box, b: Box): boolean => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
const wider = (b: Box, by: number): Box => [b[0] - by, b[1] - by, b[2] + by, b[3] + by];

/** In widths and heights of the name, from the middle outwards. */
const AROUND: Spots = [
  [0, 0], [0, 0.2], [0, -0.2], [0, 0.4], [0, -0.4], [0.25, 0], [-0.25, 0], [0.12, 0.3], [-0.12, 0.3], [0.12, -0.3], [-0.12, -0.3],
  [0, 0.8], [0, -0.8], [0.25, 0.45], [-0.25, 0.45], [0.25, -0.45], [-0.25, -0.45], [0.35, 0.3], [-0.35, 0.3], [0.35, -0.3], [-0.35, -0.3], [0.45, 0], [-0.45, 0],
];
/** For the words of a line: on it first, and then over, under and beside it. */
const AT_LINE: Spots = [[-0.5, -0.5], [-0.3, -0.5], [-0.7, -0.5], [-0.5, -1.2], [-0.5, 0.2], [-0.1, -0.5], [-0.9, -0.5], [-0.1, -1.1], [-0.9, -1.1], [-0.1, 0.1], [-0.9, 0.1]];
/** For a number, in pixels, nearest the middle of its area first. */
const NEAR: Spots = Array.from({ length: 21 * 21 }, (_, i): MapSpot => [((i % 21) - 10) * 3, (Math.floor(i / 21) - 10) * 3]).sort((a, b) => Math.hypot(...a) - Math.hypot(...b));

const NUMBER_SIZE = 18;

/** A limit of the zoom has slack downwards, so that a small move around it changes nothing. */
const isPast = (zoom: number, limit: number, was = false): boolean => zoom >= (was ? limit * 0.94 : limit);
/** So near that the areas have no names: then a line says where one is. The line has slack while the map moves. */
export const isClose = (zoom: number, was: boolean): boolean => isPast(zoom, AREAS_TO, was);

export function namesOf(asked: NamesAsked): Laid {
  const { map, view, frame, chosen, hits, named, before } = asked;
  const old = new Map(before?.names.map((n) => [n.key, n])), adds = !asked.moves, first = !before || before.first;
  const sameZoom = before?.view.k === view.k;
  const at = project(view, frame);
  const zoom = at.zoom;
  const past = (limit: number, was: boolean | undefined) => isPast(zoom, limit, was);
  const bands: Bands = { places: past(PLACES_FROM, before?.bands.places), pages: past(PAGES_FROM, before?.bands.pages) }, close = isClose(zoom, false);
  const drawn = new Map<string, DrawnName>();
  const numbers = close ? null : asked.numbers;
  const taken: Box[] = [...asked.covered, ...(numbers ? [numbers.box] : [])];
  const rings: Box[] = [];
  /** Only what was there before, where it was. */
  let standing = false;

  const free = (box: Box) => !taken.some((t) => crosses(box, t));
  const offScreen = (b: Box) => b[2] < frame.left - 20 || b[0] > frame.w || b[3] < 0 || b[1] > frame.h;

  // Also a little outside the screen, where the end of a name may be.
  const inView = map.areas.filter((a) => at.x([a.reach[2], 0]) > -300 && at.x([a.reach[0], 0]) < frame.w + 300 && at.y([0, a.reach[1]]) > -100 && at.y([0, a.reach[3]]) < frame.h + 100);
  const foreign = (area: MapArea, spot: MapSpot): boolean => {
    const owner = map.ground.sure(spot[0], spot[1]);
    return owner === null ? inView.some((a) => a !== area && onLand(a, spot)) : owner >= 0 && owner !== area.index;
  };
  /** The part of a name's letters that stand on another area's land. */
  const abroad = (area: MapArea, b: Box, f: Form): number => {
    let letters = 0, off = 0;
    f.lines.forEach((text, i) => {
      const middle = (b[0] + b[2]) / 2, y = b[1] + (i + 0.5) * f.line;
      f.letters[i]!.forEach((x, c) => {
        if (text[c] === " ") return;
        letters++;
        if (foreign(area, at.spot(middle + x, y))) off++;
      });
    });
    return off / letters;
  };

  const add = (key: string, of: NameOf, anchor: MapSpot, forms: readonly Form[], spots: (f: Form) => Spots, o: { ink: MapArea | null; centred?: boolean; home?: MapArea; overRings?: boolean }): boolean => {
    if (drawn.has(key)) return true;
    const [ax, ay] = [at.x(anchor), at.y(anchor)];
    /** A new name of an area or a place is pushed in from the side of the screen, and less again for each pixel its spot is too far out. */
    const held = Math.max(frame.left - OUT_LEFT, Math.min(frame.w + OUT_RIGHT, ax));
    const pushed = (f: Form, by: number): number => {
      if ("page" in of) return 0;
      const own = held + by, push = Math.max(EDGE, Math.min(frame.w - f.w - EDGE, own)) - own;
      return Math.sign(push) * Math.max(0, Math.abs(push) - Math.abs(ax - held));
    };
    const all = forms.map(spots);
    const put = (form: number, spot: number, overRings: boolean, push = pushed(forms[form]!, all[form]![spot]?.[0] ?? 0), stood = false): boolean => {
      const f = forms[form]!, s = all[form]![spot];
      if (!s) return false;
      const x = ax + s[0] + push, y = ay + s[1], box: Box = [x, y, x + f.w, y + f.h];
      const room = wider(box, f.space);
      if (offScreen(box) || ("page" in of && (box[0] < 4 || box[2] > frame.w - 4)) || !free(room)) return false;
      if (!overRings && rings.some((r) => crosses(room, r))) return false;
      // At the same zoom it has the same letters on the same land.
      if (o.home && !(stood && sameZoom) && abroad(o.home, box, f) > (stood ? ABROAD : ABROAD_NEW)) return false;
      taken.push(room);
      drawn.set(key, { key, of, lines: f.lines, font: f.font, line: f.line, box, centred: o.centred ?? false, ink: o.ink, form, spot, push });
      return true;
    };
    const had = old.get(key);
    if (had && forms[had.form] && put(had.form, had.spot, true, had.push, true)) return true;
    if (standing) return false;
    for (let form = 0; form < forms.length; form++) {
      // First clear of the large rings, but not far off for that; a name that must be there may lie over one.
      const spots = all[form]!.length, near = "page" in of ? spots : Math.min(spots, 7);
      for (let spot = 0; spot < near; spot++) if (put(form, spot, false)) return true;
      if (o.overRings !== false) for (let spot = 0; spot < spots; spot++) if (put(form, spot, true)) return true;
    }
    return false;
  };

  const form = (text: string, font: (size: number) => string, size: number, wide: number, most: number, space: number): Form => {
    const lines = wrap(text, wide, most), f = font(size), line = size * 1.16, widths = lines.map((l) => asked.measure(f, l));
    return { lines, font: f, line, w: Math.max(...widths), h: line * lines.length, letters: lines.map((l) => lettersOf(asked.measure, f, l)), space };
  };
  const serif = (size: number) => `700 ${size}px ${SERIF}`;
  const sans = (weight: number) => (size: number) => `${weight} ${size}px ${SANS}`;
  const centred = (f: Form): Spots => AROUND.map(([x, y]) => [(x - 0.5) * f.w, (y - 0.5) * f.h]);

  const namesakes = new Set([...map.areas, ...map.places].map((n) => n.namesake).filter((p) => p !== null));
  const written = (n: MapArea | MapPlace) => n.namesake !== null && drawn.has(`page:${n.namesake.path}`);

  // ── Each kind of name: whether it may be there now, and how it is written ──
  const title = (page: MapPage, strong: boolean) => {
    if (!close && !strong && namesakes.has(page)) return;
    const [x, y] = [at.x(page.at), at.y(page.at)];
    if (x < frame.left - 60 || x > frame.w + 20 || y < -20 || y > frame.h + 20) return;
    // The page a place is named after has the place's letters.
    const big = close && page.inPlace.namesake === page;
    const subject = page.kind !== "source";
    const wide = zoom > 7 || strong;
    const f = form(page.title, big ? serif : sans(strong || subject ? 600 : 400), big ? 16 : strong ? 14 : subject ? 13 : 12, wide ? 34 : 27, wide ? 3 : 2, 2);
    const gap = radiusOf(page, zoom) + 5;
    const beside: Spots = [[gap, -f.h / 2], [-f.w - gap, -f.h / 2], [-f.w / 2, gap], [-f.w / 2, -f.h - gap]];
    add(`page:${page.path}`, { page }, page.at, [f], () => beside, { ink: strong ? null : page.inArea, overRings: strong || big });
  };
  const best = new Set(zoom > 0.5 ? hits?.slice(0, HITS_NAMED) : []);
  // One whose title is the name of an area that is already there has it once.
  const hitTitle = (p: MapPage) => void ((p.inArea.namesake === p && drawn.has(`area:${p.inArea.id}`)) || title(p, true));
  const least = zoom > 13 ? -1 : 520 / zoom ** 2.25;
  /** How much a page's title is worth its room; null when it has none. One that had its title keeps it a little longer. */
  const worth = (page: MapPage): number | null => {
    const had = old.has(`page:${page.path}`), w = (page.links + (page.fresh ? 14 : 0)) * (had ? 1.3 : 1);
    return bands.pages && !hits && w >= least ? w + (had ? 12 : 0) : null;
  };
  const small = zoom < 0.8;
  const asName = (area: MapArea): boolean => {
    const size = (small ? 9.5 : 13) + (small ? 5 : 12) * Math.sqrt(Math.min(area.count, 400) / 240);
    const whole = (text: string, part: number, space: number) => form(text, serif, Math.round(size * part * 10) / 10, small ? 12 : 15, 3, space);
    const forms = [whole(area.name, 1, 4), whole(area.name, 0.84, 2), ...(area.short ? [whole(area.short, 0.84, 2)] : [])];
    return written(area) || add(`area:${area.id}`, { area }, area.at, forms, centred, { ink: area, centred: true, home: area });
  };
  const placeName = (place: MapPlace) => {
    const area = drawn.has(`area:${place.inArea.id}`);
    if (!bands.places || written(place) || ((area || !close) && place.inArea.single) || (area && place.name === place.inArea.name)) return;
    if (close && place.namesake) return title(place.namesake, false);
    const f = close ? form(place.name, serif, 16, 17, 3, 4) : form(place.name, sans(600), 13, 17, 3, 4);
    add(`place:${place.id}`, { place }, place.at, [f], centred, { ink: place.inArea, centred: true, home: place.inArea });
  };

  // ── The numbers ──
  const most = numbers ? numbers.columns * numbers.rows : 0, half = NUMBER_SIZE / 2;
  const told = () => [...drawn.values()].filter((n) => n.number !== undefined);
  /** Whether what is so near a spot is clear of the sides and the panels. */
  const clear = (s: MapSpot, by: number) => {
    const x = at.x(s), y = at.y(s), box: Box = [x - by, y - by, x + by, y + by];
    return x > frame.left + by && x < frame.w - by - 4 && y > by + 4 && y < frame.h - by - 4 && !asked.covered.some((c) => crosses(c, box)) && !(numbers && crosses(numbers.box, box));
  };
  const isBare = (area: MapArea) => !drawn.has(`area:${area.id}`) && !drawn.has(`number:${area.id}`) && !written(area);
  /** Where an area's number can be placed from: the parts of its land that are in sight. */
  const anchors = new Map<MapArea, MapSpot[]>();
  const anchorsOf = (area: MapArea): MapSpot[] => {
    let some = anchors.get(area);
    if (!some) {
      const [ax, ay] = [at.x(area.at), at.y(area.at)];
      some = [area.at, ...map.ground.spots(area.index).toSorted((a, b) => Math.hypot(at.x(a) - ax, at.y(a) - ay) - Math.hypot(at.x(b) - ax, at.y(b) - ay))].filter((s) => clear(s, half));
      anchors.set(area, some);
    }
    return some;
  };
  const asNumber = (area: MapArea, more = 0): boolean => {
    const key = `number:${area.id}`;
    if (drawn.has(key)) return true;
    if (told().length >= most + more) return false;
    const put = (anchor: MapSpot, spot: number, overRings: boolean): boolean => {
      const [dx, dy] = NEAR[spot]!, x = at.x(anchor) + dx, y = at.y(anchor) + dy, box: Box = [x - half, y - half, x + half, y + half];
      if (x < half || y < half || x > frame.w - half || y > frame.h - half || !free(box) || !onLand(area, at.spot(x, y)) || (!overRings && rings.some((r) => crosses(box, r)))) return false;
      taken.push(box);
      drawn.set(key, { key, of: { area }, lines: [String(area.number)], font: `700 11px ${SANS}`, line: NUMBER_SIZE, box, centred: true, ink: area, number: area.number, anchor, form: 0, spot });
      return true;
    };
    const had = old.get(key);
    if (had?.anchor && put(had.anchor, had.spot, true)) return true;
    if (standing) return false;
    const some = anchorsOf(area).slice(0, 14);
    for (const overRings of [false, true]) for (const [i, anchor] of some.entries()) {
      const tries = i ? 25 : NEAR.length;
      for (let spot = 0; spot < tries; spot++) if (put(anchor, spot, overRings)) return true;
    }
    return false;
  };
  /** Takes a number away, and gives a way to put it back. */
  const without = (n: DrawnName): (() => void) => {
    const own = taken.findIndex((t) => t.every((v, i) => v === n.box[i])), [box] = taken.splice(own, 1);
    drawn.delete(n.key);
    return () => void (taken.push(box!), drawn.set(n.key, n));
  };

  // ── The words of the lines ──
  const ways = new Map(asked.lines.map((l) => [l, wayOf([at.x(l.from.at), at.y(l.from.at)], [at.x(l.to.at), at.y(l.to.at)])]));
  /** On another line they would be read as that one's. */
  const isOnOther = (line: MapLine, box: Box) => asked.lines.some((l) => l !== line && goesThrough(ways.get(l)!, box));
  const lineWords = (line: MapLine) => {
    const key = `line:${line.from.id}:${line.to.id}`, words = (name: string) => form(`${line.pairs.toLocaleString("en")} to ${name}`, sans(600), 12, 22, 3, 3);
    const forms = [words(line.to.name), ...(line.to.short ? [words(line.to.short)] : [])];
    const put = (anchor: MapSpot, form: number, spot: number, overRings: boolean): boolean => {
      const f = forms[form], [dx, dy] = AT_LINE[spot]!;
      if (!f) return false;
      const x = at.x(anchor) + dx * f.w, y = at.y(anchor) + dy * f.h, box: Box = [x, y, x + f.w, y + f.h], room = wider(box, f.space);
      if (x < 4 || y < 4 || box[2] > frame.w - 4 || box[3] > frame.h - 4 || !free(room) || isOnOther(line, box) || (!overRings && rings.some((r) => crosses(room, r)))) return false;
      taken.push(room);
      drawn.set(key, { key, of: { line }, lines: f.lines, font: f.font, line: f.line, box, centred: true, ink: null, anchor, form, spot });
      return true;
    };
    const had = old.get(key);
    if (drawn.has(key) || (had?.anchor && put(had.anchor, had.form, had.spot, true)) || standing) return;
    const seen = (x: number, y: number) => x > 12 && x < frame.w - 12 && y > 12 && y < frame.h - 12 && free([x, y, x, y]);
    const some = wordSpots(ways.get(line)!, seen).map(([x, y]) => at.spot(x, y));
    for (const overRings of [false, true]) for (let form = 0; form < forms.length; form++) for (let spot = 0; spot < AT_LINE.length; spot++) for (const anchor of some) if (put(anchor, form, spot, overRings)) return;
  };

  const stand = (some: (of: NameOf) => boolean = () => true) => {
    standing = true;
    for (const { of, number } of old.values()) {
      if (!some(of)) continue;
      if ("place" in of) placeName(of.place);
      else if ("line" in of) asked.lines.includes(of.line) && lineWords(of.line);
      else if ("area" in of) number !== undefined ? asNumber(of.area) : (!close || named.includes(of.area)) && asName(of.area);
      else if (of.page === chosen) title(chosen, true);
      else if (best.has(of.page)) hitTitle(of.page);
      else if (worth(of.page) !== null || (close && bands.places && of.page.inPlace.namesake === of.page)) title(of.page, false);
    }
    standing = false;
  };

  for (const p of map.pages) {
    const r = p.kind === "source" ? 0 : radiusOf(p, zoom);
    if (r < 4.5) continue;
    const [x, y] = [at.x(p.at), at.y(p.at)];
    if (x > -r && x < frame.w + r && y > -r && y < frame.h + r) rings.push([x - r, y - r, x + r, y + r]);
  }
  if (hits) for (const p of hits) {
    const [x, y] = [at.x(p.at), at.y(p.at)];
    rings.push([x - 4, y - 4, x + 4, y + 4]);
  }
  if (chosen) {
    // No other name may cover the page one looks at.
    const r = radiusOf(chosen, zoom) + 3, [x, y] = [at.x(chosen.at), at.y(chosen.at)];
    taken.push([x - r, y - r, x + r, y + r]);
  }
  // What was just opened or found comes before what stands; else nothing does.
  if (!adds || !first) stand();
  if (adds) {
    if (chosen) title(chosen, true);
    if (close) {
      for (const area of named) asName(area);
      for (const p of best) hitTitle(p);
      if (asked.place) placeName(asked.place);
      for (const line of asked.lines) lineWords(line);
      if (first) stand();
    } else {
      // The words of the lines come between the names of areas and what stands of the others.
      const isArea = (of: NameOf) => "area" in of, apart = asked.lines.length > 0;
      const largest = [...map.areas].sort((a, b) => b.count - a.count || a.index - b.index);
      const [takenBefore, drawnBefore] = [[...taken], [...drawn]];
      const squeezed = new Set<MapArea>();
      // An area left with neither a name nor a number gets its number first, and the new names go around it.
      for (let turn = 0; turn < 9; turn++) {
        taken.splice(0, taken.length, ...takenBefore);
        drawn.clear();
        for (const [key, n] of drawnBefore) drawn.set(key, n);
        for (const area of named) asName(area);
        for (const area of largest) if (squeezed.has(area) && !asNumber(area)) asName(area);
        for (const p of best) hitTitle(p);
        if (first) stand(apart ? isArea : undefined);
        const had = squeezed.size;
        for (const area of largest) {
          const held = drawn.get(`number:${area.id}`);
          if (held) {
            const back = without(held);
            if (!asName(area)) back();
          } else if (!asName(area) && most > 0 && !asNumber(area) && anchorsOf(area).length) squeezed.add(area);
        }
        if (squeezed.size === had) break;
      }
      // The list of numbers is full: the one with the least land in sight gives way, first among those whose middle is not well in sight.
      if (most > 0) for (const area of largest) {
        if (!isBare(area) || !clear(area.at, WELL_IN)) continue;
        const size = (n: DrawnName) => ("area" in n.of ? (clear(n.of.area.at, WELL_IN) ? 1e6 : 0) + anchorsOf(n.of.area).length : 0);
        const [last] = told().sort((a, b) => size(a) - size(b));
        if (last && told().length >= most && size(last) < 1e6 + anchorsOf(area).length && asNumber(area, 1)) without(last);
      }
      if (asked.place) placeName(asked.place);
      for (const line of asked.lines) lineWords(line);
      if (first && apart) stand((of) => !isArea(of));
    }
    for (const place of [...map.places].sort((a, b) => b.count - a.count || a.index - b.index)) placeName(place);
    const some = map.pages.flatMap((page) => {
      // Where it is first: most pages are out of sight.
      const [x, y] = [at.x(page.at), at.y(page.at)], w = x > frame.left - 40 && x < frame.w && y > 0 && y < frame.h ? worth(page) : null;
      return w === null ? [] : [{ page, w }];
    });
    for (const p of some.sort((a, b) => b.w - a.w).slice(0, TITLES_MOST)) title(p.page, false);
  }
  const weight = ({ of, number }: DrawnName): [number, number] =>
    "page" in of ? [of.page === chosen ? 0 : best.has(of.page) ? 3 : 5, of.page.links] : "place" in of ? [4, of.place.count] : "line" in of ? [3, of.line.pairs] : [number === undefined ? 1 : 2, of.area.count];
  // In this order they are kept when they come closer to each other.
  const names = adds ? [...drawn.values()].map((n) => ({ n, w: weight(n) })).sort((a, b) => a.w[0] - b.w[0] || b.w[1] - a.w[1]).map(({ n }) => n) : [...drawn.values()];
  return {
    names, bands,
    bare: close ? 0 : map.areas.filter((a) => isBare(a) && clear(a.at, WELL_IN)).length,
    named: names.filter((n) => "area" in n.of && n.number === undefined).length,
  };
}

const spread = new WeakMap<NamesAsked["measure"], Map<string, number[]>>();
/** Where the middle of each letter is, from the middle of the line. */
function lettersOf(measure: NamesAsked["measure"], font: string, text: string): number[] {
  let known = spread.get(measure);
  if (!known) spread.set(measure, (known = new Map()));
  const key = `${font}\n${text}`;
  let at = known.get(key);
  if (!at) {
    const ends = Array.from({ length: text.length + 1 }, (_, i) => (i ? measure(font, text.slice(0, i)) : 0)), half = ends.at(-1)! / 2;
    known.set(key, (at = Array.from({ length: text.length }, (_, i) => (ends[i]! + ends[i + 1]!) / 2 - half)));
  }
  return at;
}

/** Is the spot on the area's land? The box first: most areas are far away. */
export const onLand = (area: MapArea, spot: MapSpot): boolean =>
  spot[0] >= area.reach[0] && spot[0] <= area.reach[2] && spot[1] >= area.reach[1] && spot[1] <= area.reach[3] && insideRings(area.land[0], spot);

const wrapped = new Map<string, string[]>();
/** The text in lines of about the same length, cut with «…» when it is too long for `most` lines of `wide` letters. */
export function wrap(text: string, wide: number, most: number): string[] {
  const key = `${wide} ${most} ${text}`;
  let lines = wrapped.get(key);
  if (!lines) {
    lines = broken(text, wide, most);
    for (let w = wide - 1; lines.length > 1 && w > 4; w--) {
      const next = broken(text, w, most);
      if (next.length > lines.length || next.some((l) => l.length > w || l.endsWith("…"))) break;
      lines = next;
    }
    wrapped.set(key, lines);
  }
  return lines;
}

function broken(text: string, wide: number, most: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(" ")) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + 1 + word.length <= wide) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  if (lines.length <= most) return lines;
  return [...lines.slice(0, most - 1), `${lines[most - 1]!.replace(/[\s,:;(–—-]+$/, "")}…`];
}
