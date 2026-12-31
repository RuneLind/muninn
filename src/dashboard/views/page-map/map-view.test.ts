import { expect, test } from "bun:test";
import { HUB, LONE, TWINS } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import { harbourAnswer } from "./map-fixture.ts";
import { mapModel } from "./map-model.ts";
import { between, fit, hold, limitZoom, middleOf, nearest, neighbours, project, restingFrame, tapped, UNIT, viewWith, wholeMap, zoomAt } from "./map-view.ts";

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
  const whole = wholeMap(map.reach, phone), v = { x: 0.1, y: 0.1, k: 2 * UNIT }, at: [number, number] = [120, 300], spot = project(v, phone).spot(...at);
  const next = zoomAt(v, phone, 1.7, at, map.reach, whole);
  expect(near(next.k, 3.4 * UNIT)).toBe(true);
  expect(near(project(next, phone).x(spot), at[0]) && near(project(next, phone).y(spot), at[1])).toBe(true);
  expect(limitZoom(1e9, whole)).toBe(26 * UNIT);
  expect(limitZoom(1, whole)).toBe(whole.k * 0.8);
  expect(hold({ x: 99, y: -99, k: 1 }, map.reach)).toEqual({ x: map.reach[2], y: map.reach[1], k: 1 });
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
