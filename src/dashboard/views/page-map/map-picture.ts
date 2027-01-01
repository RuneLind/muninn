/**
 * What the next picture shows, asked of the keeper: the names and what goes
 * with them. It alone remembers the picture before. No DOM: what lies over the
 * map and how wide a text is are handed in.
 */
import { answerAreas } from "./map-find.ts";
import type { Keeper } from "./map-keeper.ts";
import { middleOf, numbersRoom, type NumbersRoom } from "./map-layout.ts";
import type { Box, MapArea, MapModel, MapPage, MapPlace } from "./map-model.ts";
import { isClose, type DrawnName, type NamesAsked } from "./map-names.ts";
import { nextNames, type Kept } from "./map-rest.ts";
import { areaOf, cardShown, foundIn, listsShown, pageOf } from "./map-state.ts";
import { project, UNIT, type View } from "./map-view.ts";

export interface Shown {
  view: View;
  names: readonly DrawnName[];
  chosen: MapPage | null;
  hits: readonly MapPage[] | null;
  /** Room for the list that explains the numbers, and whether the lists lie over it. */
  numbers: NumbersRoom | null;
  lists: boolean;
  /** The areas have no names here, so a line says where one is. */
  where: boolean;
}

export interface Pictures {
  next(covered: readonly Box[]): Shown;
}

export function createPictures(map: MapModel, keeper: Keeper, measure: NamesAsked["measure"]): Pictures {
  let kept: Kept | null = null, close = false;
  /** The area's place nearest the middle of the free room. One pressed in the card is there, and is there again after a reload. */
  const inTheMiddle = (area: MapArea): MapPlace | null => {
    const at = project(keeper.camera.view(), keeper.layout().rest), [x, y] = middleOf(keeper.room()), off = (p: MapPlace) => Math.hypot(at.x(p.at) - x, at.y(p.at) - y);
    return map.places.filter((p) => p.inArea === area).reduce<MapPlace | null>((a, b) => (a && off(a) <= off(b) ? a : b), null);
  };
  return {
    next(covered) {
      const { camera } = keeper, s = keeper.state(), layout = keeper.layout(), view = camera.view(), moves = !keeper.rests(), found = foundIn(map, s), hits = found?.pages ?? null;
      const card = cardShown(s, layout.folded), lists = listsShown(s, layout.folded), { where, rest } = layout;
      close = isClose(view.k / UNIT, moves && close);
      // The line that says where one is changes its length with every step, so it has a fixed place.
      const over: readonly Box[] = close && !s.open ? [...covered, [where[0], where[1], Math.min(rest.w - 8, where[0] + 340), where[1] + 32]] : covered;
      const numbers = lists ? null : numbersRoom(layout, { card, searching: found !== null }), chosen = pageOf(map, s), area = areaOf(map, s);
      kept = nextNames({
        map, view, frame: rest, measure, covered: over, chosen, hits, named: found ? answerAreas(found) : [], lines: area?.lines ?? [], place: area && inTheMiddle(area), numbers, moves,
        open: JSON.stringify([keeper.sent(), covered, layout, s.open, found && s.find, lists]), whole: s.at === "whole" && !card && !found ? camera.whole() : null,
      }, kept);
      return { view, names: kept.names, chosen, hits, numbers, lists, where: close && !card && !lists && !(layout.folded && found) };
    },
  };
}
