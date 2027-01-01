/** The server's answer, ready to draw: pages, areas and places that know each other. No DOM. */
import type { MapRing, MapSpot, PageMapAnswer, PageMapArea, PageMapPage, PageMapPlace } from "../../../wiki/work-map/page-map-types.ts";
import { foldText as fold } from "../components/wiki-find.ts";
import { groundOf, type Ground } from "./map-ground.ts";
import { LINES_MOST, type MapLine } from "./map-lines.ts";

/** Left, top, right and bottom: on the screen in pixels, on the map in its units. */
export type Box = [number, number, number, number];

export interface MapPage extends PageMapPage {
  inArea: MapArea;
  inPlace: MapPlace;
  /** Its mark before the zoom, in pixels: larger the more pages link to it. */
  size: number;
  fresh: boolean;
  /** The words of its title, and those with its other names and tags. */
  titleWords: string[];
  words: ReadonlySet<string>;
}

interface Named {
  pages: MapPage[];
  /** The page the name was taken from, when it has the same title: then the name is written once. */
  namesake: MapPage | null;
}
export interface MapArea extends PageMapArea, Named {
  index: number;
  /** Its number, always the same: its place in the answer's list. */
  number: number;
  /** The words of its name and its short one. */
  words: ReadonlySet<string>;
  /** The box around its land. */
  reach: Box;
  /** It has one place only, and so a name for that would say nothing more. */
  single: boolean;
  /** To the areas it has most links with, the most first: drawn when it is open. */
  lines: MapLine[];
}
export interface MapPlace extends PageMapPlace, Named {
  index: number;
  inArea: MapArea;
}

export interface MapModel {
  answer: PageMapAnswer;
  pages: MapPage[];
  areas: MapArea[];
  places: MapPlace[];
  byPath: ReadonlyMap<string, MapPage>;
  /** The box around the coast. */
  reach: Box;
  ground: Ground;
}

/** The words of a text, without capitals and accents: «Søvn» is «sovn». */
export const wordsOf = (text: string): string[] => fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
export const pathKey = (path: string): string => path.normalize("NFC");

export function boxAround(rings: readonly MapRing[]): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of rings) for (let i = 0; i < r.length; i += 2) grow(box, [r[i]!, r[i + 1]!]);
  return box;
}

export function boxOfSpots(spots: readonly MapSpot[]): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of spots) grow(box, s);
  return box;
}

function grow(box: Box, [x, y]: MapSpot): void {
  box[0] = Math.min(box[0], x);
  box[1] = Math.min(box[1], y);
  box[2] = Math.max(box[2], x);
  box[3] = Math.max(box[3], y);
}

export function mapModel(answer: PageMapAnswer): MapModel {
  const areas = answer.areas.map((a, index): MapArea => ({ ...a, index, number: index + 1, words: new Set([...wordsOf(a.name), ...wordsOf(a.short ?? "")]), reach: boxAround(a.land[0]), single: answer.places.filter((p) => p.area === a.id).length < 2, pages: [], namesake: null, lines: [] }));
  const areaOf = new Map(areas.map((a) => [a.id, a]));
  for (const from of areas) from.lines = from.joined.slice(0, LINES_MOST).map(({ area, pairs }) => ({ from, to: areaOf.get(area)!, pairs }));
  const places = answer.places.map((p, index): MapPlace => ({ ...p, index, inArea: areaOf.get(p.area)!, pages: [], namesake: null }));
  const placeOf = new Map(places.map((p) => [p.id, p]));
  const pages = answer.pages.map((p): MapPage => {
    const titleWords = wordsOf(p.title);
    const page: MapPage = {
      ...p,
      inArea: areaOf.get(p.area)!,
      inPlace: placeOf.get(p.place)!,
      size: p.kind === "source" ? 1.35 : 1.9 + Math.min(7, 0.42 * Math.sqrt(p.links)),
      fresh: p.day >= answer.newSince,
      titleWords,
      words: new Set([...titleWords, ...p.names.flatMap(wordsOf), ...p.tags.flatMap(wordsOf)]),
    };
    page.inArea.pages.push(page);
    page.inPlace.pages.push(page);
    return page;
  });
  const byPath = new Map(pages.map((p) => [pathKey(p.path), p]));
  for (const named of [...areas, ...places]) {
    const page = named.by === "page" && named.ref ? byPath.get(pathKey(named.ref)) : undefined;
    if (page && fold(page.title) === fold(named.name)) named.namesake = page;
  }
  const reach: Box = answer.coast.length ? boxAround(answer.coast) : pages.length ? boxOfSpots(pages.map((p) => p.at)) : [0, 0, 1, 1];
  return { answer, pages, areas, places, byPath, reach, ground: groundOf(areas.map((a) => a.land[0]), reach) };
}
