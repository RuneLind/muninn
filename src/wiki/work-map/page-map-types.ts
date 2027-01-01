/**
 * The page map as the server sends it to its page: the addresses and the
 * answers. Imports nothing, so the browser's code can take it as it is.
 */

/** `?wiki=`; without it the wiki that `/wiki` opens. Answers a {@link PageMapAnswer}. */
export const PAGE_MAP_PATH = "/api/wiki/page-map";
/** `?wiki=&relPath=`. Answers a {@link PageMapCard}. */
export const PAGE_MAP_CARD_PATH = "/api/wiki/page-map/card";
/** A JSON POST of a {@link PageMapOpened}, at most 4 KB; answers 204, or 404 for a wiki with no map. */
export const PAGE_MAP_OPENED_PATH = "/api/wiki/page-map/opened";

/** `x`, then `y`, which grows upwards. */
export type MapSpot = [number, number];
/** `x, y, x, y, …`, from the last point back to the first. A ring inside another is a hole (even-odd). */
export type MapRing = number[];

export type PageMapKind = "source" | "concept" | "entity" | "analysis";

export interface PageMapPage {
  /** The page's path in the wiki, as the reader and the card take it. */
  path: string;
  title: string;
  /** Its other names. */
  names: string[];
  tags: string[];
  kind: PageMapKind;
  /** The day it was written, `YYYY-MM-DD`. */
  day: string;
  at: MapSpot;
  /** `id` of its {@link PageMapArea}. */
  area: string;
  /** `id` of its {@link PageMapPlace}. */
  place: string;
  /** How many other pages on the map link to it. */
  links: number;
}

interface PageMapName {
  id: string;
  name: string;
  /** Where the name is drawn. */
  at: MapSpot;
  /** Who gave the name: `claude`, a `page` or a `theme`. */
  by: string;
  /** The `path` of the page the name comes from; left out when that page is not in {@link PageMapAnswer.pages}, and for a theme. */
  ref?: string;
  /** How many pages it has, and how many of them are new. */
  count: number;
  newCount: number;
}

export interface PageMapArea extends PageMapName {
  /** A shorter name, for a small screen. */
  short?: string;
  hue: number;
  /** Its land, and the two higher steps, where more pages stand. */
  land: [low: MapRing[], middle: MapRing[], high: MapRing[]];
  /** Paths of its most linked subjects, people and products, the most linked first; at most five. */
  subjects: string[];
  /** The other areas its pages link with, and how many pairs of pages do: the most first. A pair counts once, whichever of the two has the link. */
  joined: { area: string; pairs: number }[];
}

export interface PageMapPlace extends PageMapName {
  area: string;
}

/** Areas and places in the file's order; one with no page left is not here. */
export interface PageMapAnswer {
  wiki: string;
  /** A page is new when its day is this one or later: the last 14 days, today among them. */
  newSince: string;
  /** How many of the pages are new. */
  newCount: number;
  /** Pages in the wiki with no place yet. A night gives them one, on a machine that places pages; one the model gives nothing for keeps waiting. */
  waiting: number;
  /** The newest day among the pages in the map's file, also those gone from the wiki; null when the file has none. */
  lastPlaced: string | null;
  /** The names of the areas and places, and how many of them Claude gave. */
  names: { total: number; claude: number };
  coast: MapRing[];
  areas: PageMapArea[];
  places: PageMapPlace[];
  pages: PageMapPage[];
}

/** What the two GETs say with a status that is not 200. */
export interface PageMapError {
  error: string;
  /** With 503: the wiki is still being read for the first time, so the same question can soon be answered. */
  loading?: true;
}

export interface PageMapCard {
  path: string;
  /** The page's first sentence, at most 260 letters; empty when it has none. */
  first: string;
  /** A slide of the page's own video, for `/api/frames/<src>/<id>/<second>.jpg`. */
  picture?: { src: string; id: string; second: number };
}

export interface PageMapOpened {
  wiki: string;
}
