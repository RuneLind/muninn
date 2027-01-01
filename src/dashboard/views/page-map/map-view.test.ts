import { describe, expect, test } from "bun:test";
import { HUB, LONE, TWINS } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import { harbourAnswer } from "./map-fixture.ts";
import { mapModel } from "./map-model.ts";
import { layoutOf, numbersGrid, numbersRoom, roomOf } from "./map-layout.ts";
import { between, fit, hold, limitsOf, limitZoom, middleOf, nearest, neighbours, project, radiusOf, restingFrame, settled, tapped, UNIT, viewWith, wholeMap, zoomAt } from "./map-view.ts";

const map = mapModel(await harbourAnswer());
const page = (path: string) => map.byPath.get(path)!;
const phone = restingFrame(390, 796);
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

test("a spot on the map goes to the screen and back", () => {
  const at = project({ x: 0.2, y: -0.1, k: 800 }, phone), [x, y] = [at.x([0.31, 0.07]), at.y([0.31, 0.07])], [mx, my] = at.spot(x, y);
  expect(near(mx, 0.31) && near(my, 0.07)).toBe(true);
  // Up on the map is up on the screen.
  expect(at.y([0, 1])).toBeLessThan(at.y([0, 0]));
});

test("the whole map is within what the panels leave free", () => {
  for (const [w, h] of [[1440, 850], [820, 1130], [390, 796]] as const) {
    const f = restingFrame(w, h), at = project(wholeMap(map.reach, f), f), [l, b, r, t] = map.reach;
    expect(at.x([l, 0])).toBeGreaterThanOrEqual(f.left);
    expect(at.x([r, 0])).toBeLessThanOrEqual(w - f.right);
    expect(at.y([0, t])).toBeGreaterThanOrEqual(f.top);
    expect(at.y([0, b])).toBeLessThanOrEqual(h - f.bottom);
  }
});

test("what is beside an open card is seen beside it", () => {
  const f = restingFrame(1440, 850), room = { ...f, right: 366 }, at = project(fit([0, 0, 0.2, 0.2], f, room, 4), f);
  expect(near(at.x([0.1, 0.1]), middleOf(room)[0])).toBe(true);
});

test("the spot under the fingers stays there while the map zooms, and the zoom has an end", () => {
  const limits = limitsOf(map.reach, layoutOf(390, 796)), v = { x: 0.1, y: 0.1, k: 2 * UNIT }, at: [number, number] = [120, 300], spot = project(v, phone).spot(...at);
  const next = zoomAt(v, phone, 1.7, at, limits);
  expect(near(next.k, 3.4 * UNIT)).toBe(true);
  expect(near(project(next, phone).x(spot), at[0]) && near(project(next, phone).y(spot), at[1])).toBe(true);
  expect(limitZoom(1e9, limits)).toBe(26 * UNIT);
  expect(limitZoom(1, limits)).toBeLessThanOrEqual(wholeMap(map.reach, phone).k * 0.8);
});

const SIZES = [[1440, 851], [1000, 651], [820, 1051], [390, 795], [375, 551], [844, 341], [667, 326], [640, 350], [568, 270]] as const;

test("a page at the map's edge can stand in the middle of what the card or the search leaves free, and a small move then changes nothing", () => {
  const edges = [0, 1].flatMap((d) => [map.pages.reduce((a, b) => (b.at[d]! < a.at[d]! ? b : a)), map.pages.reduce((a, b) => (b.at[d]! > a.at[d]! ? b : a))]);
  for (const [w, h] of SIZES) {
    const layout = layoutOf(w, h, w < 900), limits = limitsOf(map.reach, layout);
    for (const taken of [{ card: true, searching: false }, { card: false, searching: true, sideHigh: 400 }]) for (const p of edges) for (const zoom of [1, 3, 26]) {
      const middle = middleOf(roomOf(layout, taken)), goal = settled(viewWith(p.at, middle, zoom * UNIT, layout.rest), limits), at = project(goal, layout.rest);
      expect({ w, h, off: Math.hypot(at.x(p.at) - middle[0], at.y(p.at) - middle[1]) < 0.2 }).toEqual({ w, h, off: true });
      expect(settled(goal, limits)).toEqual(goal);
    }
    // Further than that it does not go.
    expect(hold({ x: 99, y: -99, k: UNIT }, limits).x).toBeLessThan(map.reach[2] + 1);
  }
});

test("on a low window the whole map fills at least half of the height, and on any it is not under the panels", () => {
  for (const [w, h] of SIZES) {
    const layout = layoutOf(w, h, true), v = wholeMap(map.reach, layout.rest), at = project(v, layout.rest), [l, b, r, t] = map.reach;
    if (h < 480) expect({ w, h, half: at.y([0, b]) - at.y([0, t]) > h / 2 }).toEqual({ w, h, half: true });
    expect(at.x([l, 0])).toBeGreaterThanOrEqual(layout.rest.left);
    expect(at.y([0, b])).toBeLessThanOrEqual(numbersRoom(layout, { card: false, searching: false })!.box[1] < h / 2 ? h : numbersRoom(layout, { card: false, searching: false })!.box[1]);
    expect(at.x([r, 0])).toBeLessThanOrEqual(w);
  }
});

test("the card, the search and the numbers have room of their own at each size", () => {
  for (const [w, h] of SIZES) for (const coarse of [false, true]) {
    const l = layoutOf(w, h, coarse), room = numbersRoom(l, { card: false, searching: false })!;
    expect({ w, h, rows: room.rows > 0, cell: !coarse || room.cell >= 44, inside: room.box[0] >= 0 && room.box[2] <= w && room.box[3] <= h - 8 }).toEqual({ w, h, rows: true, cell: true, inside: true });
    expect(l.card.left + l.card.w).toBeLessThanOrEqual(w - 8);
    expect(l.card.top + l.card.high).toBeLessThanOrEqual(h - 8);
  }
  expect(SIZES.map(([w, h]) => layoutOf(w, h).name)).toEqual(["wide", "below", "below", "phone", "phone", "low", "low", "low", "low"]);
  // The wider of the low windows has room for three names beside each other.
  expect(([[844, 341], [667, 326]] as const).map(([w, h]) => numbersRoom(layoutOf(w, h, true), { card: false, searching: false })!.columns)).toEqual([3, 2]);
});

test("a small upright window has the upright phone's layout: the search over the map, the card under it, and a third of the height between them", () => {
  for (const [w, h] of [[320, 431], [390, 461], [390, 470], [360, 400], [560, 470]] as const) for (const coarse of [false, true]) {
    const l = layoutOf(w, h, coarse), searching = { card: false, searching: true, sideHigh: l.side.high }, found = roomOf(l, searching), rest = l.rest;
    expect({ w, h, name: l.name, search: l.side.w, card: l.card.w }).toEqual({ w, h, name: "phone", search: w - 16, card: w - 16 });
    expect(l.card.top - 72).toBeGreaterThanOrEqual(h / 3 - 1);
    // «Open in the wiki» is in sight under a name of two lines.
    expect(l.card.high).toBeGreaterThan(180);
    // The hits end over the part of the map that is left for them, and that is not a strip.
    expect(l.side.top + l.side.high).toBeLessThanOrEqual(found.top);
    expect(found.h - found.top - found.bottom).toBeGreaterThan(h / 4);
    expect(numbersRoom(l, searching)).toBeNull();
    // Over the zoom buttons.
    expect(found.bottom).toBeGreaterThanOrEqual(8 + 44);
    expect(rest.h - rest.top - rest.bottom).toBeGreaterThan(h / 3);
  }
  // Low and wide, as a phone on its side.
  for (const [w, h] of [[844, 341], [667, 326], [640, 350], [600, 431], [568, 270], [900, 470]] as const) expect({ w, h, name: layoutOf(w, h).name }).toEqual({ w, h, name: "low" });
});

describe("the list of numbers", () => {
  const letters = (text: string) => text.length * 6.5, at = (w: number, h: number, coarse = false) => numbersRoom(layoutOf(w, h, coarse), { card: false, searching: false })!;
  const long = "The weather over the outer islands", names = (n: number) => Array.from({ length: n }, (_, i) => `Boats and ferries ${i}`);
  test("has room for two lines of a name in each row, and a finger's row for three", () => {
    for (const [w, h] of SIZES) for (const coarse of [false, true]) expect(at(w, h, coarse).lines).toBe(coarse ? 3 : 2);
    // And with a mouse the map is as large as when it had room for one.
    expect(layoutOf(1440, 851).rest.bottom).toBe(84);
  });
  test("has fewer columns when a name is long, but never more rows than there is room for", () => {
    const room = at(1440, 851);
    expect(numbersGrid(room, names(5), letters)).toMatchObject({ columns: 5, cut: new Set() });
    expect(numbersGrid(room, [...names(4), long], letters)).toMatchObject({ columns: 5, cut: new Set() });
    const longer = `${long} and the far skerries`, some = numbersGrid(room, [...names(4), longer], letters);
    expect([some.columns, some.cut.size]).toEqual([3, 0]);
    expect(some.width * some.columns).toBeLessThanOrEqual(room.box[2] - room.box[0] - 10);
    // Ten names need all five columns, and then it is said which is cut.
    expect(numbersGrid(room, [...names(9), longer], letters)).toMatchObject({ columns: 5, cut: new Set([longer]) });
    // A word is not broken where fewer columns would hold it.
    expect(numbersGrid(at(320, 431, true), ["Kjøkkengårdsvekst", ...names(2)], letters)).toMatchObject({ columns: 2, cut: new Set() });
    for (const [w, h] of SIZES) for (let n = 1; n <= 12; n++) {
      const room = at(w, h, true), { columns } = numbersGrid(room, Array.from({ length: n }, (_, i) => `${long} ${i}`), letters);
      if (n <= room.columns * room.rows) expect({ w, h, n, rows: Math.ceil(n / columns) <= room.rows, columns: columns <= room.columns }).toEqual({ w, h, n, rows: true, columns: true });
    }
    // One name has the width of its column and no more.
    expect(numbersGrid(room, names(1), letters)).toMatchObject({ columns: 1, width: Math.floor((room.box[2] - room.box[0] - 10) / 5) });
  });
});

test("a tap six pixels beside a lone page opens it", () => {
  const v = viewWith(page(LONE).at, middleOf(phone), 1.5 * UNIT, phone), at = project(v, phone), [x, y] = [at.x(page(LONE).at), at.y(page(LONE).at)];
  for (const [dx, dy] of [[6, 0], [-6, 0], [0, 6], [0, -6], [-14, 0]] as const) expect(tapped(map.pages, at, x + dx, y + dy, "finger")).toMatchObject({ page: { path: LONE } });
  expect(tapped(map.pages, at, x - 40, y, "finger")).toBeNull();
  // A mouse is steadier, so it must be closer.
  expect(tapped(map.pages, at, x - 14, y, "mouse")).toBeNull();
});

test("a tap in a crowd goes nearer and never opens the wrong page", () => {
  let opened = 0;
  for (const zoom of [0.4, 1, 3, 9, 26]) for (const p of map.pages) {
    const v = { x: p.at[0], y: p.at[1], k: zoom * UNIT }, at = project(v, phone), [px, py] = [at.x(p.at) + 5, at.y(p.at) - 3], hit = tapped(map.pages, at, px, py, "finger");
    if (hit === "nearer") continue;
    // It opened a page: the one that was meant, or one at the closest zoom whose middle is nearer to the finger.
    if (zoom < 26) expect(hit!.page.path).toBe(p.path);
    opened++;
  }
  expect(opened).toBeGreaterThan(400);
  const twins = project({ x: page(TWINS[0]).at[0], y: page(TWINS[0]).at[1], k: 4 * UNIT }, phone);
  expect(tapped(map.pages, twins, middleOf(phone)[0] + 2, middleOf(phone)[1], "finger")).toBe("nearer");
});

test("two pages on one spot can still be opened by a finger at the closest", () => {
  const [a] = TWINS.map(page), twin = { ...a!, at: [a!.at[0] + 1e-5, a!.at[1]] as [number, number] }, both = [a!, twin];
  const at = (zoom: number) => project({ x: a!.at[0], y: a!.at[1], k: zoom * UNIT }, phone), [x, y] = middleOf(phone);
  expect(tapped(both, at(12), x, y, "finger")).toBe("nearer");
  expect(tapped(both, at(26), x, y, "finger")).toMatchObject({ page: { path: TWINS[0] } });
  // A large mark is hit anywhere on it.
  expect(nearest([page(HUB)], project({ x: page(HUB).at[0], y: page(HUB).at[1], k: 12 * UNIT }, phone), x + radiusOf(page(HUB), 12) + 3, y, 1)).not.toBeNull();
});

test("the nearest pages of a card are the nearest", () => {
  const five = neighbours(map.pages, page(LONE)), off = (p: (typeof five)[number]) => Math.hypot(p.at[0] - page(LONE).at[0], p.at[1] - page(LONE).at[1]);
  expect(five).toHaveLength(5);
  const furthest = Math.max(...five.map(off));
  expect(map.pages.filter((p) => p !== page(LONE) && off(p) < furthest)).toHaveLength(4);
  expect(nearest(map.pages, project({ x: 0, y: 0, k: UNIT }, phone), -9999, 0, 8)).toBeNull();
});

test("a flight begins and ends where it should, and a long one goes out on the way", () => {
  const a = { x: -1, y: -0.5, k: 4 * UNIT }, b = { x: page(HUB).at[0], y: page(HUB).at[1], k: 4 * UNIT };
  expect(between(a, b, 1, 390)).toEqual(b);
  expect(between(a, b, 0, 390).k).toBeCloseTo(a.k, 6);
  expect(between(a, b, 0, 390).x).toBe(a.x);
  expect(between(a, b, 0.5, 390).k).toBeLessThan(3 * UNIT);
});
