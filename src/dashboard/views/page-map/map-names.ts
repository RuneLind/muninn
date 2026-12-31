/**
 * The names on the map: which are drawn, and where. They are placed one at a
 * time, the most important first, and never on top of another or on another
 * area's land. A name that was drawn keeps its spot while there is room, or it
 * would jump at each step of the zoom. No DOM: the letters are measured by the
 * caller.
 */
import { insideRings } from "../../../wiki/work-map/page-map-land.ts";
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import type { Box, MapArea, MapModel, MapPage, MapPlace } from "./map-model.ts";
import { project, radiusOf, type Frame, type View } from "./map-view.ts";

export const SANS = `-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`;
const SERIF = `ui-serif, "New York", Georgia, serif`;

/** Where the names of areas give way to those of places, and where the pages get theirs. */
const PLACES_FROM = 1.45, PAGES_FROM = 2.1, AREAS_TO = 2.7;
/** Below this an area with no room for its name has a number, which the list under the map explains. */
const NUMBERS_TO = 1.2;
/** The most hits that get their title on the map, and the most titles in all. */
const HITS_NAMED = 14, TITLES_MOST = 260;
/** What a new name needs on each side beyond what a drawn one keeps, in pixels. */
const NEW_NEEDS = 2;
/** The same for a name that takes over from its number, or the two would change places at each step. */
const NAME_NEEDS = 6;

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
  /** The number that stands for an area's name. */
  number?: number;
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
  /** A card is open: then there is no list of numbers. */
  cardOpen: boolean;
  /** The names of the picture before, by key. */
  before: ReadonlyMap<string, DrawnName>;
}

/** A way to write a name: its lines, its letters, and the empty space it wants around it. */
interface Form {
  lines: string[];
  font: string;
  line: number;
  w: number;
  h: number;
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

export function namesOf(asked: NamesAsked): DrawnName[] {
  const { map, frame, before, chosen, hits } = asked;
  const at = project(asked.view, frame);
  const zoom = at.zoom;
  const drawn = new Map<string, DrawnName>();
  const taken: Box[] = [...asked.covered];
  const rings: Box[] = [];

  const free = (box: Box) => !taken.some((t) => crosses(box, t));
  const offScreen = (b: Box) => b[2] < frame.left - 20 || b[0] > frame.w || b[3] < 0 || b[1] > frame.h;

  /** Where a name's lines are read: none of them on another area's land, and a number on its own. */
  const atHome = (area: MapArea, b: Box, form: Form, strict: boolean) =>
    form.lines.every((_, i) => {
      const spot = at.spot((b[0] + b[2]) / 2, b[1] + (i + 0.5) * form.line);
      return !map.areas.some((a) => a !== area && onLand(a, spot)) && (!strict || onLand(area, spot));
    });

  const add = (key: string, of: NameOf, anchor: MapSpot, forms: readonly Form[], spots: (f: Form) => Spots, o: { ink: MapArea | null; centred?: boolean; home?: MapArea; strict?: boolean; overRings?: boolean; number?: number }): boolean => {
    if (drawn.has(key)) return true;
    const [ax, ay] = [at.x(anchor), at.y(anchor)];
    const inSight = "page" in of ? false : ax > frame.left - 30 && ax < frame.w + 10 && ay > 0 && ay < frame.h;
    const all = forms.map(spots);
    const put = (form: number, spot: number, more: number, overRings: boolean): boolean => {
      const f = forms[form]!, s = all[form]![spot];
      if (!s) return false;
      // The name of an area or a place that is in sight is pushed in from the edge of the screen.
      const x = inSight ? Math.max(6, Math.min(frame.w - f.w - 6, ax + s[0])) : ax + s[0];
      const box: Box = [x, ay + s[1], x + f.w, ay + s[1] + f.h];
      const room = wider(box, f.space + more);
      if (offScreen(box) || ("page" in of && (box[0] < 4 || box[2] > frame.w - 4)) || !free(room)) return false;
      if (!overRings && rings.some((r) => crosses(room, r))) return false;
      if (o.home && !atHome(o.home, box, f, o.strict === true)) return false;
      taken.push(wider(box, f.space));
      drawn.set(key, { key, of, lines: f.lines, font: f.font, line: f.line, box, centred: o.centred ?? false, ink: o.ink, form, spot, ...(o.number === undefined ? {} : { number: o.number }) });
      return true;
    };
    const old = before.get(key);
    if (old) {
      // A better form only where there is room to spare, so it does not come and go.
      for (let form = 0; form < Math.min(old.form, forms.length); form++) if (put(form, old.spot, 2 * NEW_NEEDS, false)) return true;
      if (old.form < forms.length && put(old.form, old.spot, 0, true)) return true;
    }
    const more = old || !before.size || o.number !== undefined ? 0 : before.has(`number:${key.slice(5)}`) ? NAME_NEEDS : NEW_NEEDS;
    for (let form = 0; form < forms.length; form++) {
      // First clear of the large rings, but not far off for that; a name that must be there may lie over one.
      const spots = all[form]!.length, close = "page" in of ? spots : Math.min(spots, 7);
      for (let spot = 0; spot < close; spot++) if (put(form, spot, more, false)) return true;
      if (o.overRings !== false) for (let spot = 0; spot < spots; spot++) if (put(form, spot, more, true)) return true;
    }
    return false;
  };

  const form = (text: string, font: (size: number) => string, size: number, wide: number, most: number, space: number): Form => {
    const lines = wrap(text, wide, most), f = font(size), line = size * 1.16;
    return { lines, font: f, line, w: Math.max(...lines.map((l) => asked.measure(f, l))), h: line * lines.length, space };
  };
  const serif = (size: number) => `700 ${size}px ${SERIF}`;
  const sans = (weight: number) => (size: number) => `${weight} ${size}px ${SANS}`;
  const centred = (f: Form): Spots => AROUND.map(([x, y]) => [(x - 0.5) * f.w, (y - 0.5) * f.h]);

  const namesakes = new Set([...map.areas, ...map.places].map((n) => n.namesake).filter((p) => p !== null));
  const written = (n: MapArea | MapPlace) => n.namesake !== null && drawn.has(`page:${n.namesake.path}`);

  const title = (page: MapPage, strong: boolean) => {
    if (zoom < AREAS_TO && !strong && namesakes.has(page)) return;
    const [x, y] = [at.x(page.at), at.y(page.at)];
    if (x < frame.left - 60 || x > frame.w + 20 || y < -20 || y > frame.h + 20) return;
    // The page a place is named after has the place's letters.
    const big = zoom >= AREAS_TO && page.inPlace.namesake === page;
    const subject = page.kind !== "source";
    const wide = zoom > 7 || strong;
    const f = form(page.title, big ? serif : sans(strong || subject ? 600 : 400), big ? 16 : strong ? 14 : subject ? 13 : 12, wide ? 34 : 27, wide ? 3 : 2, 2);
    const gap = radiusOf(page, zoom) + 5;
    const beside: Spots = [[gap, -f.h / 2], [-f.w - gap, -f.h / 2], [-f.w / 2, gap], [-f.w / 2, -f.h - gap]];
    add(`page:${page.path}`, { page }, page.at, [f], () => beside, { ink: strong ? null : page.inArea, overRings: strong || big });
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
  if (hits && zoom > 0.5) for (const p of hits.slice(0, HITS_NAMED)) title(p, true);

  if (zoom < AREAS_TO) {
    const small = zoom < 0.8, numbered = zoom < NUMBERS_TO && !asked.cardOpen && !hits;
    const asNumber = (area: MapArea): boolean => {
      const number = before.get(`number:${area.id}`)?.number ?? leastFree([...before.values(), ...drawn.values()]);
      const f: Form = { lines: [String(number)], font: sans(700)(11), line: NUMBER_SIZE, w: NUMBER_SIZE, h: NUMBER_SIZE, space: 0 };
      return add(`number:${area.id}`, { area }, area.at, [f], () => NEAR.map(([x, y]) => [x - NUMBER_SIZE / 2, y - NUMBER_SIZE / 2]), { ink: area, centred: true, home: area, strict: true, number });
    };
    const asName = (area: MapArea): boolean => {
      const size = (small ? 9.5 : 13) + (small ? 5 : 12) * Math.sqrt(Math.min(area.count, 400) / 240);
      const whole = (text: string, part: number, space: number) => form(text, serif, Math.round(size * part * 10) / 10, small ? 12 : 15, 3, space);
      const forms = [whole(area.name, 1, 4), whole(area.name, 0.84, 2), ...(area.short ? [whole(area.short, 0.84, 2)] : [])];
      return add(`area:${area.id}`, { area }, area.at, forms, centred, { ink: area, centred: true, home: area });
    };
    const largest = [...map.areas].sort((a, b) => b.count - a.count || a.index - b.index);
    const [takenBefore, drawnBefore] = [taken.length, [...drawn]];
    // Those that had a number keep its place until there is room for the name.
    const squeezed = new Set(numbered ? map.areas.filter((a) => before.has(`number:${a.id}`)) : []);
    // An area left with neither a name nor a number gets its number first, and the names go around it.
    for (let turn = 0; turn < 3; turn++) {
      taken.length = takenBefore;
      drawn.clear();
      for (const [key, n] of drawnBefore) drawn.set(key, n);
      for (const area of squeezed) if (!asNumber(area)) asName(area);
      const had = squeezed.size;
      for (const area of largest) {
        const held = drawn.get(`number:${area.id}`);
        if (held) {
          const own = taken.findIndex((t) => t.every((v, i) => v === held.box[i]));
          const [place] = taken.splice(own, 1);
          if (!written(area) && !asName(area)) taken.push(place!);
          else drawn.delete(held.key);
          continue;
        }
        if (drawn.has(`area:${area.id}`) || written(area) || asName(area) || !numbered || asNumber(area)) continue;
        const [x, y] = [at.x(area.at), at.y(area.at)];
        if (x > frame.left && x < frame.w - frame.right && y > frame.top && y < frame.h - 20) squeezed.add(area);
      }
      if (squeezed.size === had) break;
    }
  }
  if (zoom > PLACES_FROM) {
    for (const place of [...map.places].sort((a, b) => b.count - a.count || a.index - b.index)) {
      if (written(place) || (zoom < AREAS_TO && place.inArea.single)) continue;
      if (zoom >= AREAS_TO && place.namesake) {
        title(place.namesake, false);
        continue;
      }
      const f = zoom >= AREAS_TO ? form(place.name, serif, 16, 17, 3, 4) : form(place.name, sans(600), 13, 17, 3, 4);
      add(`place:${place.id}`, { place }, place.at, [f], centred, { ink: place.inArea, centred: true, home: place.inArea });
    }
  }
  if (zoom > PAGES_FROM && !hits) {
    const least = zoom > 13 ? -1 : 520 / zoom ** 2.25;
    const known = (p: MapPage) => before.has(`page:${p.path}`);
    const worth = (p: MapPage) => (p.links + (p.fresh ? 14 : 0)) * (known(p) ? 1.3 : 1) + (known(p) ? 12 : 0);
    const some = map.pages.filter((p) => {
      const [x, y] = [at.x(p.at), at.y(p.at)];
      return worth(p) - (known(p) ? 12 : 0) >= least && x > frame.left - 40 && x < frame.w && y > 0 && y < frame.h;
    });
    for (const p of some.map((page) => ({ page, w: worth(page) })).sort((a, b) => b.w - a.w).slice(0, TITLES_MOST)) title(p.page, false);
  }
  return [...drawn.values()];
}

/** Is the spot on the area's land? The box first: most areas are far away. */
export const onLand = (area: MapArea, spot: MapSpot): boolean =>
  spot[0] >= area.reach[0] && spot[0] <= area.reach[2] && spot[1] >= area.reach[1] && spot[1] <= area.reach[3] && insideRings(area.land[0], spot);

function leastFree(names: readonly DrawnName[]): number {
  const used = new Set(names.map((n) => n.number));
  let n = 1;
  while (used.has(n)) n++;
  return n;
}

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
