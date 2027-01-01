/** The one rule for the focus: after each change it is on something one can see, and it is never taken from what is outside the map. And when Escape is the map's. No DOM. */
import { modalOpen, navMenuOpen } from "../components/wiki-panes.ts";
import { listsShown, type MapState } from "./map-state.ts";
import type { Used } from "./map-used.ts";

/**
 * What can have the focus: `map`, `box` (the search), `lists` (the button),
 * `card` (its heading), `card:text` (what is under it, when one clicks there),
 * and a row or a button by its place and what it opens
 * (`new:<path>`, `areas:<id>`, `hits:<path>`, `card:<path>`, `numbers:<id>`…).
 * `page` is no place: nothing has it, as after a press on plain text.
 */
export type Key = string;

/** What stands in for something that is gone. */
const standIns = (key: Key | null): Key[] => {
  const place = key?.split(":")[0];
  if (place === "card") return ["card"];
  if (place === "map" || place === "numbers") return ["map"];
  return place ? ["lists", "box"] : [];
};

export interface FocusAsked {
  /** What had the focus before the change; null when something outside the map had it, as a menu of the header. */
  had: Key | null;
  /** It goes here whatever on the map had it, or nothing. */
  go: Key | null;
  /** It goes here when what had it is gone: most often what opened the thing that closed. */
  back: Key | null;
  /** What was used last. */
  used: Used;
  /** It is there, and no panel lies over it. */
  seen(key: Key): boolean;
}

/** Null when the focus stays as it is: outside the map, or nowhere with nothing to go back to. */
export function focusAfter({ had, go, back, used, seen: isSeen }: FocusAsked): Key | null {
  if (had === null) return null;
  // The search box brings up a phone's keyboard over the map, so by a finger it only keeps the focus.
  const seen = (key: Key) => !(key === "box" && used === "finger" && had !== "box") && isSeen(key);
  if (go && seen(go)) return go;
  if (had === "page" && !back) return null;
  return [had, back, ...standIns(back), ...standIns(had), "lists", "box", "map"].find((k): k is Key => !!k && seen(k)) ?? "map";
}

/** The key belongs to the letter that is being composed. 229: Safari says it so. */
export const isComposed = (e: Pick<KeyboardEvent, "isComposing" | "keyCode">): boolean => e.isComposing || e.keyCode === 229;

/** Escape closes one thing of the map's, when there is one and nothing else is to have the key: a letter, what took it first, what has the focus outside the map, and a menu or a dialog there. */
export const isForMap = (e: Pick<KeyboardEvent, "key" | "isComposing" | "keyCode" | "defaultPrevented">, focused: Key | null, s: MapState, folded: boolean, page: Pick<ParentNode, "querySelector" | "querySelectorAll">): boolean =>
  e.key === "Escape" && !isComposed(e) && !e.defaultPrevented && focused !== null && (s.open !== null || s.find !== "" || listsShown(s, folded)) && !navMenuOpen(page) && !modalOpen(page);
