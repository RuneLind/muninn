/**
 * What the next picture shows, asked of the keeper: the names and what goes
 * with them. It alone remembers the picture before. No DOM: what lies over the
 * map and how wide a text is are handed in.
 */
import { answerAreas } from "./map-find.ts";
import type { Keeper } from "./map-keeper.ts";
import { numbersRoom, type NumbersRoom } from "./map-layout.ts";
import type { Box, MapModel, MapPage } from "./map-model.ts";
import { isClose, namesOf, type DrawnName, type NamesAsked, type NamesMemory } from "./map-names.ts";
import { cardShown, foundIn, listsShown, pageOf } from "./map-state.ts";
import { UNIT, type View } from "./map-view.ts";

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
  /** Something was opened, closed or typed, or what lies over the map has another size. */
  changed(): void;
  next(covered: readonly Box[]): Shown;
}

export function createPictures(map: MapModel, keeper: Keeper, measure: NamesAsked["measure"]): Pictures {
  let memory: NamesMemory | null = null, close = false;
  return {
    changed: () => void (memory &&= { ...memory, changed: true }),
    next(covered) {
      const { camera } = keeper, s = keeper.state(), layout = keeper.layout(), view = camera.view(), found = foundIn(map, s), hits = found?.pages ?? null;
      const open = cardShown(s, layout.folded), lists = listsShown(s, layout.folded), { where, rest } = layout;
      close = isClose(view.k / UNIT, close);
      // The line that says where one is changes its length with every step, so it has a fixed place.
      const over: readonly Box[] = close && !s.open ? [...covered, [where[0], where[1], Math.min(rest.w - 8, where[0] + 340), where[1] + 32]] : covered;
      const numbers = lists ? null : numbersRoom(layout, { card: open, searching: found !== null }), chosen = pageOf(map, s);
      const now = namesOf({
        map, view, frame: rest, measure, covered: over, chosen, hits, named: found ? answerAreas(found) : [], numbers, memory,
        moves: !keeper.rests(), whole: s.at === "whole" && !open && !found ? camera.whole() : null,
      });
      memory = now.memory;
      return { view, names: now.names, chosen, hits, numbers, lists, where: close && !open && !lists && !(layout.folded && found) };
    },
  };
}
