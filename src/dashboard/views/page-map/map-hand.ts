/** What is under the hand on the map, and which press is the second half of another. The sign beside a page, the hand cursor and each press ask here, so they never disagree. No DOM. */
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import type { MapPage } from "./map-model.ts";
import type { DrawnName } from "./map-names.ts";
import { tapped, type Projection } from "./map-view.ts";

export type By = "mouse" | "finger";

/** A press that was let go: where, when and whether it opened something. */
export interface Press {
  at: MapSpot;
  then: number;
  opened: boolean;
}
const near = (a: Press, at: MapSpot, now: number, { ms, px }: { ms: number; px: number }) => now - a.then < ms && Math.hypot(at[0] - a.at[0], at[1] - a.at[1]) < px;
/** Two taps so near each other in time and place are one double tap. */
export const isDouble = (first: Press | null, at: MapSpot, now: number): boolean => first !== null && near(first, at, now, { ms: 300, px: 30 });
/** From letting go to pressing again: a slow double click, which Windows lets take 500 ms from press to press. Half a second later it is a press of its own. */
const SLOW_MS = 450;
/** A press on a panel, where the first one opened something: it was meant for the map, and the panel has come up under the hand. */
export const isLeftOver = (first: Press | null, at: MapSpot, now: number, by: By): boolean => first !== null && first.opened && near(first, at, now, { ms: SLOW_MS, px: by === "mouse" ? 10 : 30 });

/** What a press here opens, or `nearer` where a finger cannot tell the pages apart; null when there is nothing. */
export function underHand(pages: readonly MapPage[], names: readonly DrawnName[], at: Projection, [x, y]: MapSpot, by: By): DrawnName["of"] | "nearer" | null {
  const name = names.find(({ box: b, number }) => {
    const more = number !== undefined && by === "finger" ? 13 : 2;
    return x >= b[0] - more && x <= b[2] + more && y >= b[1] - more && y <= b[3] + more;
  })?.of;
  // Far out the names of areas come first, close by the pages.
  if (name && !("page" in name) && at.zoom < 1.6) return name;
  const hit = tapped(pages, at, x, y, by);
  if (name && "page" in name && !(hit && hit !== "nearer" && hit.off < (by === "mouse" ? 5 : 10))) return name;
  return hit === "nearer" ? hit : hit ? { page: hit.page } : (name ?? null);
}
