/** What is under the hand on the map. The sign beside a page, the hand cursor and each press ask here, so they never disagree. No DOM. */
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import type { MapPage } from "./map-model.ts";
import type { DrawnName } from "./map-names.ts";
import { tapped, type Projection } from "./map-view.ts";

export type By = "mouse" | "finger";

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
