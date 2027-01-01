/** The one rule for the focus: after each change it is on something one can see. No DOM. */

/**
 * What can have the focus: `map`, `box` (the search), `lists` (the button),
 * `card` (its heading), `card:text` (what is under it, when one clicks there),
 * and a row or a button by its place and what it opens
 * (`new:<path>`, `areas:<id>`, `hits:<path>`, `card:<path>`, `numbers:<id>`…).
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
  /** What had the focus before the change; null when nothing on the map's page had it. */
  had: Key | null;
  /** It goes here whatever had it. */
  go: Key | null;
  /** It goes here when what had it is gone: most often what opened the thing that closed. */
  back: Key | null;
  /** It is there, and no panel lies over it. */
  seen(key: Key): boolean;
}

/** Null when the focus is nowhere on the map's page and should stay so. */
export function focusAfter({ had, go, back, seen }: FocusAsked): Key | null {
  if (go && seen(go)) return go;
  if (had === null) return null;
  return [had, back, ...standIns(back), ...standIns(had), "lists", "box", "map"].find((k): k is Key => !!k && seen(k)) ?? "map";
}
