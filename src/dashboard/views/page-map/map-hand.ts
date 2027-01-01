/** What is under the hand on the map, and which press is the second half of another. The sign beside a page, the hand cursor and each press ask here, so they never disagree. No DOM. */
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import type { MapPage } from "./map-model.ts";
import type { DrawnName } from "./map-names.ts";
import { tapped, type Projection } from "./map-view.ts";

export type By = "mouse" | "finger";

/** A press on the map that was let go: where, when, by what, and what came of it. */
export interface Press {
  at: MapSpot;
  then: number;
  by: By;
  did: "opened" | "closed" | null;
}
const near = (a: Press, at: MapSpot, now: number, { ms, px }: { ms: number; px: number }) => now - a.then < ms && Math.hypot(at[0] - a.at[0], at[1] - a.at[1]) < px;
/** Two taps so near each other in time and place are one double tap. */
export const isDouble = (first: Press | null, at: MapSpot, now: number): boolean => first !== null && near(first, at, now, { ms: 300, px: 30 });
/** From letting go to letting go. Windows lets a double click take 500 ms from press to press. A press that begins half a second after the first was let go is over the limit when it is held for 30 ms, and under it when it is held for no time. Two taps have no such setting. */
const SECOND = { mouse: { ms: 520, px: 10 }, finger: { ms: 450, px: 30 } };
/** A click on a panel that the first press has brought up under the hand: the second half of a double press on the map. The first grows old by itself, so nothing has to end this. */
export const isSecondHalf = (first: Press | null, at: MapSpot, now: number): boolean => first !== null && first.did !== null && near(first, at, now, SECOND[first.by]);

/** What a press here opens, or `nearer` where a finger cannot tell the pages apart; null when there is nothing. */
export function underHand(pages: readonly MapPage[], names: readonly DrawnName[], at: Projection, [x, y]: MapSpot, by: By): DrawnName["of"] | "nearer" | null {
  const isOn = ({ box: b }: DrawnName, more: number) => x >= b[0] - more && x <= b[2] + more && y >= b[1] - more && y <= b[3] + more;
  // The words of a line come before all: they lie over pages that one cannot see to aim at, and within a finger's reach of an area's number.
  const words = names.find((n) => "line" in n.of && isOn(n, 2));
  if (words) return words.of;
  const name = names.find((n) => isOn(n, n.number !== undefined && by === "finger" ? 13 : 2))?.of;
  // Far out the names of areas come first, close by the pages.
  if (name && !("page" in name) && at.zoom < 1.6) return name;
  const hit = tapped(pages, at, x, y, by);
  // A page's title gives way only to a page whose middle is right under the hand.
  if (name && "page" in name && !(hit && hit !== "nearer" && hit.off < (by === "mouse" ? 5 : 10))) return name;
  return hit === "nearer" ? hit : hit ? { page: hit.page } : (name ?? null);
}
