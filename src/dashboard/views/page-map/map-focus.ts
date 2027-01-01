/** The one rule for the focus: after each change it is on something one can see. No DOM. */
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
  /** It goes here whatever had it. */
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
  // The search box brings up a phone's keyboard over the map, so by a finger it only keeps the focus.
  const seen = (key: Key) => !(key === "box" && used === "finger" && had !== "box") && isSeen(key);
  if (go && seen(go)) return go;
  if (had === null || (had === "page" && !back)) return null;
  return [had, back, ...standIns(back), ...standIns(had), "lists", "box", "map"].find((k): k is Key => !!k && seen(k)) ?? "map";
}
