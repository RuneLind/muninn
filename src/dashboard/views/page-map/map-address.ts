/**
 * The state in the address and in the step's own memory, there and back. After
 * the `#` stands enough for a reload and a sent link to show the same picture;
 * what only this browser needs is in `history.state`. No DOM.
 */
import { cutSearch } from "./map-find.ts";
import type { Key } from "./map-focus.ts";
import type { MapModel } from "./map-model.ts";
import type { Used } from "./map-used.ts";
import { areaAim, foundIn, hitsAim, isFree, pageOf, START, wholeAim, type Aim, type MapState } from "./map-state.ts";
import { pathKey } from "./map-model.ts";
import { UNIT } from "./map-view.ts";

/** How far each list and the card are scrolled, by name. */
export type Scrolls = Record<string, number>;

/** What a step remembers beside its address. */
export interface Kept {
  hits: boolean;
  lists: boolean;
  all: boolean;
  fold: boolean;
  from: Key | null;
  focus: Key | null;
  /** The focus is marked after the keys, and by a finger it stays out of the search. */
  used: Used;
  scrolls: Scrolls;
}

export const keptOf = ({ hits, lists, all, fold, from }: MapState, focus: Key | null, used: Used, scrolls: Scrolls): Kept => ({ hits, lists, all, fold, from, focus, used, scrolls });

export function writeAddress(s: MapState): string {
  const q = new URLSearchParams(), find = s.find.trim() ? s.find : "";
  // With nothing open the whole map needs no word. Else it does, for a link with no place flies to what it opens.
  if (s.at !== "whole") q.set("at", isFree(s.at) ? "free" : [s.at.x.toFixed(5), s.at.y.toFixed(5), (s.at.k / UNIT).toFixed(4)].map((n) => String(Number(n))).join(","));
  else if (s.open || find) q.set("at", "whole");
  if (s.open) "page" in s.open ? q.set("page", s.open.page) : q.set("area", s.open.area);
  if (find) q.set("find", find);
  if (s.list === "areas") q.set("list", "areas");
  const text = q.toString();
  return text && `#${text}`;
}

const placeOf = (text: string | null): MapState["at"] | null => {
  if (text === "whole") return text;
  const at = (text ?? "").split(",").map((n) => (n.trim() ? Number(n) : NaN)), [x, y, zoom] = at as [number, number, number];
  return at.length === 3 && at.every(Number.isFinite) && zoom > 0 ? { x, y, k: zoom * UNIT } : null;
};

/** The state in an address, and where the map should go when that depends on the room (`at=free`: at once) or is not said: a link from outside. */
export function readAddress(map: MapModel, hash: string, kept: Partial<Kept> | null): { state: MapState; aim: Aim | null } {
  const q = new URLSearchParams(hash.replace(/^#/, "")), path = q.get("page"), id = q.get("area"), at = placeOf(q.get("at"));
  const page = path ? map.byPath.get(pathKey(path)) : undefined, area = path || !id ? undefined : map.areas.find((a) => a.id === id);
  const open: MapState["open"] = page ? { page: page.path } : area ? { area: area.id } : null;
  const state: MapState = {
    ...START,
    open,
    find: cutSearch(q.get("find") ?? ""),
    list: q.get("list") === "areas" ? "areas" : "new",
    at: at ?? "whole",
    hits: kept?.hits === true,
    lists: kept?.lists === true,
    all: kept?.all === true,
    fold: kept?.fold === true && area !== undefined,
    from: open && typeof kept?.from === "string" ? kept.from : null,
    lost: path && !page ? "page" : id && !path && !area ? "area" : null,
  };
  if (at) return { state, aim: null };
  if (q.get("at") === "free") return { state, aim: wholeAim(state) };
  if (page) return { state, aim: { to: "page", page: pageOf(map, state)!, near: true } };
  if (area) return { state, aim: areaAim(area) };
  const aim = hitsAim(foundIn(map, state));
  return { state: { ...state, hits: aim !== null }, aim };
}
