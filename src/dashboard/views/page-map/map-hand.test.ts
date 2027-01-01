import { expect, test } from "bun:test";
import { HUB, LONE, TWINS } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import { harbourAnswer } from "./map-fixture.ts";
import { underHand, type By } from "./map-hand.ts";
import { layoutOf, middleOf } from "./map-layout.ts";
import { mapModel, type Box } from "./map-model.ts";
import type { DrawnName } from "./map-names.ts";
import { project, UNIT } from "./map-view.ts";

const map = mapModel(await harbourAnswer()), { rest } = layoutOf(1440, 851), [mx, my] = middleOf(rest);
const page = (path: string) => map.byPath.get(path)!;
const box: Box = [mx - 60, my - 10, mx + 60, my + 10];
const name = (of: DrawnName["of"], more: Partial<DrawnName> = {}) => ({ key: "k", of, box, ...more }) as DrawnName;
/** What is under a point so far from the page's middle, with the page in the middle of the map. */
const at = (path: string, zoom: number, dx: number, by: By, names: DrawnName[] = []) => {
  const [x, y] = page(path).at, what = underHand(map.pages, names, project({ x, y, k: zoom * UNIT }, rest), [mx + dx, my], by);
  return what === null || what === "nearer" ? what : "page" in what ? what.page.path : "area" in what ? "area" : "line" in what ? `to ${what.line.to.id}` : "place";
};

test("a page is under a mouse within 8 pixels, and under a finger within 20", () => {
  for (const [dx, mouse, finger] of [[0, LONE, LONE], [7.5, LONE, LONE], [12, null, LONE], [19, null, LONE], [22, null, null]] as const) expect({ dx, mouse: at(LONE, 3, dx, "mouse"), finger: at(LONE, 3, dx, "finger") }).toEqual({ dx, mouse, finger });
  expect([at(TWINS[0], 4, 2, "finger"), at(TWINS[0], 4, 0, "mouse")]).toEqual(["nearer", TWINS[0]]);
});

test("under a name of an area or a place the page's middle wins close by, and the name far out", () => {
  for (const [of, word] of [[{ area: map.areas[3]! }, "area"], [{ place: map.places[0]! }, "place"]] as const) {
    const names = [name(of)];
    for (const by of ["mouse", "finger"] as const) expect([at(LONE, 1.5, 0, by, names), at(LONE, 1.7, 0, by, names), at(LONE, 1.7, 40, by, names), at(LONE, 1.7, 90, by, names)]).toEqual([word, LONE, word, null]);
  }
});

test("a page's title is that page, but for another page whose middle is right under the hand", () => {
  const names = [name({ page: page(HUB) })];
  expect([at(LONE, 3, 0, "mouse", names), at(LONE, 3, 6, "mouse", names), at(LONE, 3, 6, "finger", names), at(LONE, 3, 14, "finger", names)]).toEqual([LONE, HUB, LONE, HUB]);
});

test("the words of a line lead to the area it goes to, also over the middle of a page, far out and close by", () => {
  const line = map.areas[0]!.lines[2]!, names = [name({ line })], to = `to ${line.to.id}`;
  for (const zoom of [1, 3]) expect([at(LONE, zoom, 0, "mouse", names), at(LONE, zoom, 6, "mouse", names), at(LONE, zoom, 14, "finger", names), at(LONE, zoom, 50, "mouse", names), at(LONE, zoom, 70, "mouse", names)]).toEqual([to, to, to, to, null]);
});

test("a finger between the words of a line and an area's number: the words have 2 pixels around them, and the number the rest of its slack", () => {
  const line = map.areas[0]!.lines[2]!, beside: Box = [mx + 64, my - 10, mx + 84, my + 10], names = [name({ area: map.areas[3]! }, { number: 4, box: beside }), name({ line })];
  expect([50, 61.5, 63, 74].map((dx) => at(LONE, 1, dx, "finger", names))).toEqual([`to ${line.to.id}`, `to ${line.to.id}`, "area", "area"]);
});

test("a number is small, so a finger has slack beside it", () => {
  const names = [name({ area: map.areas[3]! }, { number: 4 })];
  expect([at(LONE, 1, 70, "finger", names), at(LONE, 1, 70, "mouse", names), at(LONE, 1, 61, "mouse", names)]).toEqual(["area", null, "area"]);
});
