/**
 * What one looks at on the map, in one value, and what each thing one does
 * makes of it. The handlers only name what was done (`MapEvent`); the lists,
 * the card and the map are drawn from the state alone. No DOM.
 */
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import type { Key } from "./map-focus.ts";
import { cutSearch, findOnMap, isSearch, pagesFirst, type Found } from "./map-find.ts";
import { boxOfSpots, pathKey, type Box, type MapArea, type MapModel, type MapPage } from "./map-model.ts";
import type { View } from "./map-view.ts";

/**
 * Where the map stands. `whole` follows the window's size. `free`: the whole map
 * was asked for with a card or a search over it, so it follows what they leave free too.
 */
export type Place = "whole" | (View & { free?: true });

export interface MapState {
  /** The path of the open page, or the id of the open area. */
  open: { page: string } | { area: string } | null;
  /** What stands in the search box. */
  find: string;
  list: "new" | "areas";
  at: Place;
  /** The map went to what the search found, and nobody has moved it since: then it goes there again in a window of another size. */
  hits: boolean;
  /** The lists behind «Lists» are open. Only on a phone. */
  lists: boolean;
  /** All hits are shown, and all pages of the open area. */
  all: boolean;
  fold: boolean;
  /** What opened the card. */
  from: Key | null;
  /** The link one came by asked for something that is no longer on the map. */
  lost: "page" | "area" | null;
}
export const START: MapState = { open: null, find: "", list: "new", at: "whole", hits: false, lists: false, all: false, fold: false, from: null, lost: null };

/** Where the map should go. What it means on the screen depends on the room that is left (`map-camera.ts`). */
export type Aim =
  | { to: "whole" }
  /** The whole map in the room that is left. */
  | { to: "free" }
  /** `near`: close enough to see what stands around it. Else the map moves only when the page is out of sight. */
  | { to: "page"; page: MapPage; near: boolean }
  | { to: "box"; box: Box; most: number; room: number }
  /** Go nearer, with the spot staying at its point of the screen. */
  | { to: "spot"; spot: MapSpot; at: MapSpot; factor: number };

export type MapEvent =
  | { do: "page"; path: string; near?: boolean; from: Key; quiet?: boolean }
  | { do: "area"; id: string; from: Key; quiet?: boolean }
  | { do: "place"; id: string }
  | { do: "nearer"; spot: MapSpot; at: MapSpot }
  | { do: "close" }
  | { do: "escape" }
  | { do: "type"; text: string }
  | { do: "lists" }
  | { do: "list"; list: MapState["list"] }
  | { do: "all" }
  | { do: "fold"; open: boolean }
  | { do: "whole" }
  /** The typing rests: to what the search found, or the whole map to the room that is left now. */
  | { do: "hits" }
  /** Where the map stands now. `hand`: dragged or zoomed there. */
  | { do: "stands"; at: Place; hand?: boolean }
  | { do: "size" };

export interface Outcome {
  state: MapState;
  /** Back takes it away. */
  step: boolean;
  aim: Aim | null;
  /** The map follows (`hits`) when the typing and the hand rest. */
  later: boolean;
  /** The focus goes here (`go`), or here when what had it is gone (`back`). */
  go: Key | null;
  back: Key | null;
}

let last: { map: MapModel; find: string; found: Found | null } | null = null;
/** What the search has found; null when there is none. */
export function foundIn(map: MapModel, { find }: Pick<MapState, "find">): Found | null {
  if (last?.map !== map || last.find !== find) last = { map, find, found: isSearch(find) ? findOnMap(map, find) : null };
  return last.found;
}
export const pageOf = (map: MapModel, s: Pick<MapState, "open">): MapPage | null => (s.open && "page" in s.open ? (map.byPath.get(pathKey(s.open.page)) ?? null) : null);
export const areaOf = (map: MapModel, s: Pick<MapState, "open">): MapArea | null => {
  const { open } = s;
  return open && "area" in open ? (map.areas.find((a) => a.id === open.area) ?? null) : null;
};
/** On a phone the open lists lie over the card. */
export const listsShown = (s: MapState, folded: boolean): boolean => folded && s.lists;
export const cardShown = (s: MapState, folded: boolean): boolean => s.open !== null && !listsShown(s, folded);

const PLACE_PAD = 0.02;
export const areaAim = (area: MapArea): Aim => ({ to: "box", box: area.reach, most: 3, room: PLACE_PAD });
/** Where the hits are: the pages, or the areas when only they have the words. */
export const hitsAim = (f: Found | null): Aim | null => {
  const spots = [...(f?.pages.map((p) => p.at) ?? []), ...(f?.pages.length ? [] : (f?.areas.map((a) => a.at) ?? []))];
  return spots.length ? { to: "box", box: boxOfSpots(spots), most: 3.4, room: 0.03 } : null;
};

const has = (text: string) => text.trim() !== "";
export const isFree = (at: Place): boolean => at !== "whole" && at.free === true;
export const wholeAim = (s: Pick<MapState, "open" | "find">): Aim => ({ to: s.open || has(s.find) ? "free" : "whole" });
/** The same picture for who looks at it. */
export function same(a: MapState, b: MapState): boolean {
  const of = ({ open, find, list, at, lists, all, fold }: MapState) => JSON.stringify([open, has(find) ? find : "", list, at, lists, all, fold]);
  return of(a) === of(b);
}

/** `folded`: the lists are behind a button (`Layout.folded`). An event that means nothing here gives the same state. */
export function next(map: MapModel, folded: boolean, was: MapState, e: MapEvent): Outcome {
  const s: MapState = was.lost && e.do !== "stands" && e.do !== "size" ? { ...was, lost: null } : was;
  /** Whatever goes or comes over the map: the whole map in the free room follows, and another view stays. */
  const out = (state: Partial<MapState>, more: Partial<Outcome> = {}): Outcome => ({ state: { ...s, ...state }, step: false, aim: isFree(s.at) ? wholeAim({ ...s, ...state }) : null, later: false, go: null, back: null, ...more });
  // A page opened from the card keeps what opened the card first: that is still there when it closes.
  const opener = (from: Key) => (from.startsWith("card") && s.open ? s.from : from);
  switch (e.do) {
    case "page": {
      const page = map.byPath.get(pathKey(e.path));
      if (!page) return out({});
      return out({ open: { page: page.path }, hits: false, lists: false, fold: false, from: opener(e.from) }, { step: true, aim: { to: "page", page, near: e.near === true }, go: e.quiet ? null : "card" });
    }
    case "area": {
      const area = map.areas.find((a) => a.id === e.id);
      if (!area) return out({});
      // Its own row and number are switches.
      if (areaOf(map, s) === area && !listsShown(s, folded) && /^(areas|numbers):/.test(e.from)) return next(map, folded, s, { do: "close" });
      // The search greys out the area's other pages, so it gives way.
      return out({ open: { area: area.id }, hits: false, lists: false, fold: false, find: "", all: false, from: opener(e.from) }, { step: true, aim: areaAim(area), go: e.quiet ? null : "card" });
    }
    case "place": {
      const place = map.places.find((p) => p.id === e.id);
      return place ? out({ hits: false }, { step: true, aim: { to: "box", box: boxOfSpots(place.pages.map((p) => p.at)), most: 4, room: PLACE_PAD } }) : out({});
    }
    case "nearer":
      return out({ hits: false }, { step: true, aim: { to: "spot", spot: e.spot, at: e.at, factor: 2.6 } });
    case "close":
      return s.open ? out({ open: null, fold: false, from: null }, { step: true, back: s.from }) : out({});
    case "escape":
      if (cardShown(s, folded)) return next(map, folded, s, { do: "close" });
      if (has(s.find)) return next(map, folded, s, { do: "type", text: "" });
      return listsShown(s, folded) ? next(map, folded, s, { do: "lists" }) : out({});
    case "type": {
      const find = cutSearch(e.text);
      if (!has(find)) return out({ find: "", hits: false, all: false }, { step: has(s.find), back: "box" });
      // The first letters are a step, and the rest of the word goes with them.
      const step = !has(s.find) || s.open !== null || listsShown(s, folded);
      // While one types the map stands still.
      return out({ find, open: null, from: null, hits: false, fold: false, lists: false, all: false }, { step, aim: null, later: true });
    }
    case "lists":
      if (!folded) return out({});
      // The lists take the place of what was found.
      return s.lists ? out({ lists: false }, { step: true, back: "lists" }) : out({ lists: true, find: "", hits: false, all: false }, { step: true, back: "lists" });
    case "list":
      return out({ list: e.list });
    case "all": {
      const found = foundIn(map, s), hit = found?.pages[pagesFirst(found)];
      return hit ? out({ all: true }, { go: `hits:${hit.path}` }) : out({});
    }
    case "fold":
      return out({ fold: areaOf(map, s) !== null && e.open });
    case "whole":
      return out({ hits: false }, { step: true, aim: wholeAim(s) });
    case "hits": {
      const aim = hitsAim(foundIn(map, s));
      return out({ hits: aim !== null }, aim ? { aim } : {});
    }
    case "stands":
      return out({ at: e.at, hits: s.hits && !e.hand });
    case "size":
      return out({ lists: folded && s.lists }, { later: s.hits });
  }
}
