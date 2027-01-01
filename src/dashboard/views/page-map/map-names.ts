/**
 * The names on the map: which are drawn, and where. They are placed one at a
 * time, the most important first, never on top of another, and with at most a
 * third of the letters on another area's land. A name that was drawn keeps its
 * spot while there is room. When the map is moved and the room is gone the name
 * goes away: in another spot it would jump. No DOM: the letters are measured by
 * the caller.
 */
import { insideRings } from "../../../wiki/work-map/page-map-land.ts";
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import type { NumbersRoom } from "./map-layout.ts";
import type { Box, MapArea, MapModel, MapPage, MapPlace } from "./map-model.ts";
import { project, radiusOf, type Frame, type View } from "./map-view.ts";

export const SANS = `-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`;
const SERIF = `ui-serif, "New York", Georgia, serif`;

/** Where the names of areas give way to those of places, and where the pages get theirs. */
const PLACES_FROM = 1.45, PAGES_FROM = 2.1, AREAS_TO = 2.7;
/** A name that is gone, and a kind of name whose limit was passed, comes back only when the zoom has changed this much, or the map has moved this far. */
const BACK_AFTER = Math.log(1.12), BACK_MOVED = 60;
/** The part of a name's letters that may stand on another area's land: for a new spot, and to keep one. */
const ABROAD_NEW = 0.3, ABROAD = 1 / 3;
/** The most hits that get their title on the map, and the most titles in all. */
const HITS_NAMED = 14, TITLES_MOST = 260;
/** What a new name needs on each side beyond what a drawn one keeps, in pixels. */
const NEW_NEEDS = 2;
/** The same for a name that takes over from its number, or the two would change places at each step. */
const NAME_NEEDS = 6;
/** How near the side of the screen a name is pushed in to, and how far outside its own spot can be before the push gives way. */
const EDGE = 6, OUT_LEFT = 30, OUT_RIGHT = 10;

export type NameOf = { page: MapPage } | { area: MapArea } | { place: MapPlace };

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
  /** The number that stands for an area's name, and the spot of the map it is placed from. */
  number?: number;
  anchor?: MapSpot;
  /** Which of its forms and spots it has. */
  form: number;
  spot: number;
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
  /** Room for the list that explains the numbers; without it there are none. */
  numbers: NumbersRoom | null;
  /** The map is on its way: a name without room finds another spot, so that it ends with as many as there is room for. */
  flies: boolean;
  /** From the picture before; null for the first. */
  memory: NamesMemory | null;
}

/** What one picture has to know of the one before, so that names do not flicker. */
export interface NamesMemory {
  names: ReadonlyMap<string, DrawnName>;
  /** Where the map stood. Null when something was opened or closed since: then the names may find new spots. */
  view: View | null;
  /** Where the map stood when a name went away. */
  lost: ReadonlyMap<string, View>;
  bands: Bands;
}
interface Bands {
  places: boolean;
  pages: boolean;
  /** So near that the areas have no names. */
  close: boolean;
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

const crosses = (a: Box, b: Box): boolean => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
const wider = (b: Box, by: number): Box => [b[0] - by, b[1] - by, b[2] + by, b[3] + by];

/** In widths and heights of the name, from the middle outwards. */
const AROUND: Spots = [
  [0, 0], [0, 0.2], [0, -0.2], [0, 0.4], [0, -0.4], [0.25, 0], [-0.25, 0], [0.12, 0.3], [-0.12, 0.3], [0.12, -0.3], [-0.12, -0.3],
  [0, 0.8], [0, -0.8], [0.25, 0.45], [-0.25, 0.45], [0.25, -0.45], [-0.25, -0.45], [0.35, 0.3], [-0.35, 0.3], [0.35, -0.3], [-0.35, -0.3], [0.45, 0], [-0.45, 0],
];
/** For a number, in pixels, nearest the middle of its area first. */
const NEAR: Spots = Array.from({ length: 21 * 21 }, (_, i): MapSpot => [((i % 21) - 10) * 3, (Math.floor(i / 21) - 10) * 3]).sort((a, b) => Math.hypot(...a) - Math.hypot(...b));

const NUMBER_SIZE = 18;

/** A limit of the zoom has slack downwards, so that a small move around it changes nothing. */
const isPast = (zoom: number, limit: number, was = false): boolean => zoom >= (was ? limit * 0.94 : limit);
/** So near that the areas have no names: then a line says where one is. */
export const isClose = (zoom: number, was: boolean): boolean => isPast(zoom, AREAS_TO, was);

export function namesOf(asked: NamesAsked): { names: DrawnName[]; memory: NamesMemory } {
  const { map, view, frame, memory, chosen, hits, named } = asked;
  const was = memory?.view, before = memory?.names ?? new Map<string, DrawnName>();
  const at = project(view, frame);
  const zoom = at.zoom;
  const past = (limit: number, was: boolean | undefined) => isPast(zoom, limit, was);
  const bands: Bands = { places: past(PLACES_FROM, memory?.bands.places), pages: past(PAGES_FROM, memory?.bands.pages), close: past(AREAS_TO, memory?.bands.close) };
  const drawn = new Map<string, DrawnName>();
  const numbers = bands.close ? null : asked.numbers;
  const taken: Box[] = [...asked.covered, ...(numbers ? [numbers.box] : [])];
  const rings: Box[] = [];

  const isNear = (v: View) => Math.abs(Math.log(view.k / v.k)) < BACK_AFTER && Math.hypot(view.x - v.x, view.y - v.y) * view.k < BACK_MOVED;
  /** It went away a moment ago, about here: not back yet. */
  const gone = (key: string) => {
    const from = memory?.lost.get(key);
    return from !== undefined && isNear(from);
  };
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

  const add = (key: string, of: NameOf, anchor: MapSpot, forms: readonly Form[], spots: (f: Form) => Spots, o: { ink: MapArea | null; centred?: boolean; home?: MapArea; overRings?: boolean }, again = false): boolean => {
    if (drawn.has(key)) return true;
    if (!again && gone(key)) return false;
    const [ax, ay] = [at.x(anchor), at.y(anchor)];
    /** The left of a name. That of an area or a place is pushed in from the side of the screen, and less again for each pixel its spot is too far out. */
    const held = Math.max(frame.left - OUT_LEFT, Math.min(frame.w + OUT_RIGHT, ax));
    const across = (f: Form, by: number) => {
      if ("page" in of) return ax + by;
      const pushed = Math.max(EDGE, Math.min(frame.w - f.w - EDGE, held + by)) - held - by;
      return ax + by + Math.sign(pushed) * Math.max(0, Math.abs(pushed) - Math.abs(ax - held));
    };
    const all = forms.map(spots);
    const put = (form: number, spot: number, more: number, overRings: boolean, most = ABROAD_NEW): boolean => {
      const f = forms[form]!, s = all[form]![spot];
      if (!s) return false;
      const x = across(f, s[0]);
      const box: Box = [x, ay + s[1], x + f.w, ay + s[1] + f.h];
      const room = wider(box, f.space + more);
      if (offScreen(box) || ("page" in of && (box[0] < 4 || box[2] > frame.w - 4)) || !free(room)) return false;
      if (!overRings && rings.some((r) => crosses(room, r))) return false;
      if (o.home && abroad(o.home, box, f) > most) return false;
      taken.push(wider(box, f.space));
      drawn.set(key, { key, of, lines: f.lines, font: f.font, line: f.line, box, centred: o.centred ?? false, ink: o.ink, form, spot });
      return true;
    };
    const old = before.get(key);
    if (old) {
      // A better form only where there is room to spare, so it does not come and go.
      for (let form = 0; form < Math.min(old.form, forms.length); form++) if (put(form, old.spot, 2 * NEW_NEEDS, false)) return true;
      if (old.form < forms.length && put(old.form, old.spot, 0, true, ABROAD)) return true;
      // The map was only moved: in another spot it would jump, so it goes away, as in `gone`.
      if (!again && !asked.flies && !("page" in of) && was && view.k === was.k && isNear(was)) return false;
    }
    const more = old || !before.size ? 0 : before.has(`number:${key.slice(5)}`) ? NAME_NEEDS : NEW_NEEDS;
    for (let form = 0; form < forms.length; form++) {
      // First clear of the large rings, but not far off for that; a name that must be there may lie over one.
      const spots = all[form]!.length, close = "page" in of ? spots : Math.min(spots, 7);
      for (let spot = 0; spot < close; spot++) if (put(form, spot, more, false)) return true;
      if (o.overRings !== false) for (let spot = 0; spot < spots; spot++) if (put(form, spot, more, true)) return true;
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

  const title = (page: MapPage, strong: boolean) => {
    if (!bands.close && !strong && namesakes.has(page)) return;
    const [x, y] = [at.x(page.at), at.y(page.at)];
    if (x < frame.left - 60 || x > frame.w + 20 || y < -20 || y > frame.h + 20) return;
    // The page a place is named after has the place's letters.
    const big = bands.close && page.inPlace.namesake === page;
    const subject = page.kind !== "source";
    const wide = zoom > 7 || strong;
    const f = form(page.title, big ? serif : sans(strong || subject ? 600 : 400), big ? 16 : strong ? 14 : subject ? 13 : 12, wide ? 34 : 27, wide ? 3 : 2, 2);
    const gap = radiusOf(page, zoom) + 5;
    const beside: Spots = [[gap, -f.h / 2], [-f.w - gap, -f.h / 2], [-f.w / 2, gap], [-f.w / 2, -f.h - gap]];
    add(`page:${page.path}`, { page }, page.at, [f], () => beside, { ink: strong ? null : page.inArea, overRings: strong || big }, strong);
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
    title(chosen, true);
    // No other name may cover the page one looks at.
    const r = radiusOf(chosen, zoom) + 3, [x, y] = [at.x(chosen.at), at.y(chosen.at)];
    taken.push([x - r, y - r, x + r, y + r]);
  }
  const hitTitles = () => {
    // One whose title is the name of an area that is already there has it once.
    if (hits && zoom > 0.5) for (const p of hits.slice(0, HITS_NAMED)) if (p.inArea.namesake !== p || !drawn.has(`area:${p.inArea.id}`)) title(p, true);
  };
  const small = zoom < 0.8;
  const asName = (area: MapArea, again = false): boolean => {
    const size = (small ? 9.5 : 13) + (small ? 5 : 12) * Math.sqrt(Math.min(area.count, 400) / 240);
    const whole = (text: string, part: number, space: number) => form(text, serif, Math.round(size * part * 10) / 10, small ? 12 : 15, 3, space);
    const forms = [whole(area.name, 1, 4), whole(area.name, 0.84, 2), ...(area.short ? [whole(area.short, 0.84, 2)] : [])];
    return add(`area:${area.id}`, { area }, area.at, forms, centred, { ink: area, centred: true, home: area }, again);
  };
  if (bands.close) {
    for (const area of named) written(area) || asName(area);
    hitTitles();
  } else {
    const most = numbers ? numbers.columns * numbers.rows : 0, half = NUMBER_SIZE / 2;
    let told = 0;
    /** Where an area's number can be placed from: the parts of its land that are in sight. */
    const anchors = new Map<MapArea, MapSpot[]>();
    const anchorsOf = (area: MapArea): MapSpot[] => {
      let some = anchors.get(area);
      if (!some) {
        const [ax, ay] = [at.x(area.at), at.y(area.at)];
        const clear = (s: MapSpot) => {
          const x = at.x(s), y = at.y(s);
          return x > frame.left + half && x < frame.w - half - 4 && y > half + 4 && y < frame.h - half - 4 && !asked.covered.some((c) => crosses(c, [x - half, y - half, x + half, y + half])) && !(numbers && crosses(numbers.box, [x - half, y - half, x + half, y + half]));
        };
        some = [area.at, ...map.ground.spots(area.index).toSorted((a, b) => Math.hypot(at.x(a) - ax, at.y(a) - ay) - Math.hypot(at.x(b) - ax, at.y(b) - ay))].filter(clear).slice(0, 14);
        anchors.set(area, some);
      }
      return some;
    };
    const asNumber = (area: MapArea): boolean => {
      const key = `number:${area.id}`;
      if (drawn.has(key)) return true;
      if (told >= most) return false;
      const put = (anchor: MapSpot, spot: number, overRings: boolean): boolean => {
        const [dx, dy] = NEAR[spot]!, x = at.x(anchor) + dx, y = at.y(anchor) + dy, box: Box = [x - half, y - half, x + half, y + half];
        if (x < half || y < half || x > frame.w - half || y > frame.h - half || !free(box) || !onLand(area, at.spot(x, y)) || (!overRings && rings.some((r) => crosses(box, r)))) return false;
        taken.push(box);
        drawn.set(key, { key, of: { area }, lines: [String(area.number)], font: `700 11px ${SANS}`, line: NUMBER_SIZE, box, centred: true, ink: area, number: area.number, anchor, form: 0, spot });
        told++;
        return true;
      };
      // At the edge of the screen it would come and go. One that gave way to the name is back when the name goes.
      if (gone(key) && !before.has(`area:${area.id}`)) return false;
      const old = before.get(key);
      if (old?.anchor && put(old.anchor, old.spot, true)) return true;
      const some = anchorsOf(area);
      for (const overRings of [false, true]) for (const [i, anchor] of some.entries()) {
        const tries = i ? 25 : NEAR.length;
        for (let spot = 0; spot < tries; spot++) if (put(anchor, spot, overRings)) return true;
      }
      return false;
    };
    const largest = [...map.areas].sort((a, b) => b.count - a.count || a.index - b.index);
    const [takenBefore, drawnBefore] = [taken.length, [...drawn]];
    // Those that had a number keep its place until there is room for the name.
    const squeezed = new Set(most ? map.areas.filter((a) => before.has(`number:${a.id}`)) : []);
    // An area left with neither a name nor a number gets its number first, and the names go around it.
    for (let turn = 0; turn < 9; turn++) {
      taken.length = takenBefore;
      drawn.clear();
      told = 0;
      for (const [key, n] of drawnBefore) drawn.set(key, n);
      for (const area of named) written(area) || asName(area);
      for (const area of largest) if (squeezed.has(area) && !drawn.has(`area:${area.id}`) && !asNumber(area)) asName(area);
      hitTitles();
      const had = squeezed.size;
      for (const area of largest) {
        const held = drawn.get(`number:${area.id}`);
        if (held) {
          const own = taken.findIndex((t) => t.every((v, i) => v === held.box[i]));
          const [place] = taken.splice(own, 1);
          if (!written(area) && !asName(area)) taken.push(place!);
          else {
            drawn.delete(held.key);
            told--;
          }
          continue;
        }
        if (drawn.has(`area:${area.id}`) || written(area) || asName(area) || (most > 0 && asNumber(area))) continue;
        if (most > 0 && anchorsOf(area).length) squeezed.add(area);
        // With no list of numbers it is told by its name, also when that has just gone.
        else if (!most) asName(area, true);
      }
      if (squeezed.size === had) break;
    }
  }
  if (bands.places) {
    for (const place of [...map.places].sort((a, b) => b.count - a.count || a.index - b.index)) {
      const area = drawn.has(`area:${place.inArea.id}`);
      if (written(place) || ((area || !bands.close) && place.inArea.single) || (area && place.name === place.inArea.name)) continue;
      if (bands.close && place.namesake) {
        title(place.namesake, false);
        continue;
      }
      const f = bands.close ? form(place.name, serif, 16, 17, 3, 4) : form(place.name, sans(600), 13, 17, 3, 4);
      add(`place:${place.id}`, { place }, place.at, [f], centred, { ink: place.inArea, centred: true, home: place.inArea });
    }
  }
  if (bands.pages && !hits) {
    const least = zoom > 13 ? -1 : 520 / zoom ** 2.25;
    const some = map.pages.flatMap((page) => {
      // Where it is first: most pages are out of sight.
      const [x, y] = [at.x(page.at), at.y(page.at)];
      if (!(x > frame.left - 40 && x < frame.w && y > 0 && y < frame.h)) return [];
      // One that had its title keeps it a little longer.
      const had = before.has(`page:${page.path}`), w = (page.links + (page.fresh ? 14 : 0)) * (had ? 1.3 : 1);
      return w >= least ? [{ page, w: w + (had ? 12 : 0) }] : [];
    });
    for (const p of some.sort((a, b) => b.w - a.w).slice(0, TITLES_MOST)) title(p.page, false);
  }
  const lost = new Map([...(memory?.lost ?? [])].filter(([key]) => !drawn.has(key) && gone(key)));
  for (const [key] of before) if (!drawn.has(key) && !lost.has(key)) lost.set(key, view);
  return { names: [...drawn.values()], memory: { names: drawn, view, lost, bands } };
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
