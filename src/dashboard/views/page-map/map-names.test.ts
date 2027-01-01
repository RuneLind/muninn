import { expect, test } from "bun:test";
import { insideRings } from "../../../wiki/work-map/page-map-land.ts";
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import { HUB, LONE } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import { findOnMap } from "./map-find.ts";
import { harbourAnswer } from "./map-fixture.ts";
import { layoutOf, numbersRoom, type NumbersRoom } from "./map-layout.ts";
import { onLine, wayOf } from "./map-lines.ts";
import { mapModel, type Box, type MapArea } from "./map-model.ts";
import { isClose, namesOf, wrap, type Before, type DrawnName, type Laid, type NamesAsked } from "./map-names.ts";
import { hold, limitsOf, project, radiusOf, restingFrame, UNIT, wholeMap, type View } from "./map-view.ts";

const map = mapModel(await harbourAnswer());
/** About as wide as the letters are, and always the same. */
const measure = (font: string, text: string) => text.length * Number(/([\d.]+)px/.exec(font)![1]) * 0.55;
const SCREENS = [[1440, 850], [820, 1130], [390, 796]] as const;
/** Where the review found names under the list of numbers. */
const NARROW = [[375, 551], [390, 795], [844, 341], [1000, 651], [1440, 851]] as const;
const ZOOMS = [0.4, 0.7, 0.9, 1, 1.3, 1.5, 1.9, 2.2, 2.6, 2.8, 3.5, 5, 7.5, 10, 14, 20, 26];
type Screen = readonly [number, number];
const roomFor = ([w, h]: Screen, searching = false) => numbersRoom(layoutOf(w, h, w < 900), { card: false, searching });

const picture = (view: View, screen: Screen, more: Partial<NamesAsked> = {}) =>
  namesOf({ map, view, frame: layoutOf(screen[0], screen[1], screen[0] < 900).rest, measure, covered: [], chosen: null, hits: null, named: [], lines: [], place: null, numbers: roomFor(screen), moves: false, before: null, ...more });
const names = (...a: Parameters<typeof picture>) => picture(...a).names;
/** What the next picture has to know of this one. */
const after = (laid: Laid, view: View, first = false): Before => ({ ...laid, view, first });
const only = (laid: Laid, ...keys: string[]): Laid => ({ ...laid, names: laid.names.filter((n) => keys.includes(n.key)) });
const crosses = (a: Box, b: Box) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

/** The box around each area's land: most letters are outside most of them. */
const around = map.areas.map((a) => { const all = a.land[0].flat(), xs = all.filter((_, i) => i % 2 === 0), ys = all.filter((_, i) => i % 2); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const; });
const onLand = (a: MapArea, [x, y]: MapSpot) => { const [l, t, r, b] = around[a.index]!; return x >= l && x <= r && y >= t && y <= b && insideRings(a.land[0], [x, y]); };

/** Has the name more than this part of its letters, or a third, on land that is not its own? Asked of the coast lines themselves. */
function abroad(n: DrawnName, at: ReturnType<typeof project>, most = 1 / 3): boolean {
  const own = "area" in n.of ? n.of.area : "place" in n.of ? n.of.place.inArea : null;
  if (!own) return false;
  let all = 0, off = 0;
  n.lines.forEach((text, i) => {
    const w = measure(n.font, text), from = (n.box[0] + n.box[2] - w) / 2;
    [...text].forEach((c, j) => {
      if (c === " ") return;
      const spot = at.spot(from + ((j + 0.5) * w) / text.length, n.box[1] + (i + 0.5) * n.line);
      all++;
      if (map.areas.some((a) => a !== own && onLand(a, spot))) off++;
    });
  });
  return off > all * most + 1e-9;
}
/** Pairs of names on top of each other, names with too much on others' land or under the numbers' list, and numbers it has no room for. */
function faults(l: readonly DrawnName[], view: View, screen: Screen, room: NumbersRoom | null = roomFor(screen)) {
  const at = project(view, layoutOf(screen[0], screen[1], screen[0] < 900).rest), numbers = l.filter((n) => n.number !== undefined);
  return {
    over: l.flatMap((a, i) => l.slice(i + 1).filter((b) => crosses(a.box, b.box)).map((b) => `${a.key} ${b.key}`)),
    abroad: l.filter((n) => abroad(n, at)).map((n) => n.key),
    under: numbers.length && room ? l.filter((n) => crosses(n.box, room.box)).map((n) => n.key) : [],
    untold: Math.max(0, numbers.length - (room ? room.columns * room.rows : 0)),
  };
}
const NONE = { over: [], abroad: [], under: [], untold: 0 };
const looks = (screen: Screen, of: (view: View) => void, places = 24) => {
  for (const zoom of ZOOMS) for (let i = 0; i < places; i++) {
    const [x, y] = map.pages[(i * 97) % map.pages.length]!.at;
    of({ x, y, k: zoom * UNIT });
  }
};

test.each([...SCREENS, ...NARROW])("no name is on top of another, on others' land with more than a third of its letters, or under the list of numbers, at %i × %i", (w, h) => {
  let drawn = 0;
  const hits = findOnMap(map, "lantern").pages;
  looks([w, h], (view) => {
    const l = names(view, [w, h]), room = roomFor([w, h], true);
    drawn += l.length;
    expect({ view, ...faults(l, view, [w, h]) }).toEqual({ view, ...NONE });
    expect({ view, ...faults(names(view, [w, h], { hits, numbers: room }), view, [w, h], room) }).toEqual({ view, ...NONE });
  }, 12);
  expect(drawn).toBeGreaterThan(700);
});

test("an area whose land is in sight and large enough to press has its name or its number, also in a search", () => {
  let asked = 0;
  for (const screen of [...SCREENS, [375, 551], [1000, 651]] as Screen[]) for (const search of [false, true]) for (const zoom of [0.4, 0.55, 0.8, 1, 1.3, 1.8]) for (const [x, y] of [[-0.24, -0.02], [0.3, 0.2], [-0.5, -0.3]]) {
    const layout = layoutOf(screen[0], screen[1], screen[0] < 900), { rest } = layout, view = hold({ x: x!, y: y!, k: zoom * UNIT }, limitsOf(map.reach, layout)), room = roomFor(screen, search);
    const l = names(view, screen, { hits: search ? findOnMap(map, "lantern").pages : null, numbers: room }), at = project(view, rest);
    // A low phone has no list of numbers in a search.
    if (!room || l.filter((n) => n.number !== undefined).length === room.columns * room.rows) continue;
    const told = new Set(l.flatMap((n) => ("area" in n.of ? [n.of.area.id] : [])));
    for (const a of map.areas) {
      // A round of 44 pixels of its own land, clear of the panels' room.
      const clear = map.ground.spots(a.index).some((s) => {
        const px = at.x(s), py = at.y(s);
        return px > rest.left + 30 && px < rest.w - rest.right - 30 && py > rest.top + 30 && py < Math.min(rest.h, room!.box[1]) - 30 && Array.from({ length: 12 }, (_, i) => at.spot(px + 22 * Math.cos(i), py + 22 * Math.sin(i))).every((q) => insideRings(a.land[0], q));
      });
      if (!clear) continue;
      asked++;
      expect({ screen, search, zoom, x, area: a.name, told: told.has(a.id) }).toEqual({ screen, search, zoom, x, area: a.name, told: true });
    }
  }
  expect(asked).toBeGreaterThan(400);
});

test("an area's number is always the same, and its place in the answer's list", () => {
  const seen = new Map<string, Set<number>>();
  for (const screen of [...SCREENS, ...NARROW]) looks(screen, (view) => {
    for (const n of names(view, screen)) if (n.number !== undefined && "area" in n.of) seen.set(n.of.area.id, (seen.get(n.of.area.id) ?? new Set()).add(n.number));
  }, 6);
  expect(seen.size).toBeGreaterThan(5);
  for (const [id, numbers] of seen) expect([id, ...numbers]).toEqual([id, map.answer.areas.findIndex((a) => a.id === id) + 1]);
});

test("no name is under a panel, or on a page that is chosen", () => {
  const chosen = map.byPath.get(HUB)!, panel: Box = [16, 16, 320, 834];
  for (const zoom of ZOOMS) {
    const view = { x: chosen.at[0] - 0.3 / zoom, y: chosen.at[1], k: zoom * UNIT }, l = names(view, [1440, 850], { chosen, covered: [panel] });
    const at = project(view, restingFrame(1440, 850)), [x, y] = [at.x(chosen.at), at.y(chosen.at)];
    expect(l.filter((n) => crosses(n.box, panel) || crosses(n.box, [x - 3, y - 3, x + 3, y + 3])).map((n) => n.key)).toEqual([]);
    expect(l[0]!.key).toBe(`page:${HUB}`);
  }
});

/** The way in, out again and across, a small step at a time, with a rest now and then. */
function run(screen: Screen) {
  const [w, h] = screen, layout = layoutOf(w, h, w < 900), whole = wholeMap(map.reach, layout.rest), limits = limitsOf(map.reach, layout), [x, y] = map.byPath.get(HUB)!.at;
  const way: View[] = [];
  for (let k = whole.k; k < 6 * UNIT; k *= 1.03) {
    const u = Math.min(1, (k - whole.k) / UNIT);
    way.push({ x: whole.x + (x - whole.x) * u, y: whole.y + (y - whole.y) * u, k });
  }
  way.push(...way.toReversed());
  for (let i = 0; i < 60; i++) way.push(hold({ x: way.at(-1)!.x + 9 / UNIT, y: way.at(-1)!.y + 4 / UNIT, k: whole.k }, limits));
  let before = after(picture(way[0]!, screen), way[0]!);
  const o = { added: 0, respotted: 0, shifted: 0, gone: 0, untold: 0, drawn: 0 };
  for (const [i, view] of way.entries()) {
    const was = new Map(before.names.map((n) => [n.key, n])), p = picture(view, screen, { before, moves: true });
    for (const n of p.names) {
      const old = was.get(n.key);
      if (!old) o.added++;
      else if (old.spot !== n.spot || old.form !== n.form || old.push !== n.push) o.respotted++;
    }
    expect(faults(p.names, view, screen)).toEqual(NONE);
    before = after(p, view);
    o.drawn += p.names.length;
    if (i % 12) continue;
    const r = picture(view, screen, { before }), now = new Map(r.names.map((n) => [n.key, n]));
    expect(faults(r.names, view, screen)).toEqual(NONE);
    for (const n of p.names) {
      const m = now.get(n.key);
      // A number that gives way to the name, or to an area with more land in sight.
      if (!m) n.number === undefined && o.gone++;
      else if (m.form === n.form && (m.box[0] !== n.box[0] || m.box[1] !== n.box[1])) o.shifted++;
    }
    o.untold += untold(r.names, view, screen).length;
    before = after(r, view);
  }
  return o;
}
/** The areas whose middle is well in sight and that have neither a name nor a number. */
function untold(l: readonly DrawnName[], view: View, screen: Screen, room = roomFor(screen)!): string[] {
  const { rest } = layoutOf(screen[0], screen[1], screen[0] < 900), at = project(view, rest), told = new Set(l.flatMap((n) => ("area" in n.of ? [n.of.area.id] : [])));
  return at.zoom >= 2.5 ? [] : map.areas.filter((a) => {
    const x = at.x(a.at), y = at.y(a.at);
    return !told.has(a.id) && x > rest.left + 45 && x < rest.w - 50 && y > 50 && y < Math.min(rest.h, room.box[1]) - 45;
  }).map((a) => a.id);
}

test.each(SCREENS)("on the way in and out nothing is added and nothing finds another spot, and a rest adds and takes nothing else away, on a screen of %i pixels", (w, h) => {
  const o = run([w, h]);
  expect({ ...o, drawn: o.drawn > 1000 }).toEqual({ added: 0, respotted: 0, shifted: 0, gone: 0, untold: 0, drawn: true });
});

test.each(SCREENS)("moved a pixel at a time the map takes its names, titles and numbers with it, out over the side too, and at rest they stand still, on a screen of %i pixels", (w, h) => {
  const seen = { area: 0, place: 0, page: 0, number: 0 }, jumps: string[] = [], hits = findOnMap(map, "lantern").pages;
  let out = 0;
  const keep = (names: readonly DrawnName[], before: Before, dx: number, dy: number, zoom: number, search: boolean) => {
    const last = new Map(before.names.map((n) => [n.key, n]));
    for (const n of names) {
      const was = last.get(n.key);
      if (!was) continue;
      seen[n.key.split(":")[0] as keyof typeof seen]++;
      if (n.box[0] < 0 || n.box[2] > w) out++;
      if (Math.hypot(n.box[0] - was.box[0] - dx, n.box[1] - was.box[1] - dy) > 0.01) jumps.push(`${n.key} at ${zoom}${search ? " in a search" : ""}: ${was.box.map(Math.round)} to ${n.box.map(Math.round)}`);
    }
  };
  for (const [zoom, search] of [[0.9, false], [1.8, true], [3, false], [3, true], [7, false]] as const) for (const area of map.areas.slice(0, 2)) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1]] as const) {
    const more = { hits: search ? hits : null, named: search ? [area] : [], numbers: roomFor([w, h], search) };
    let view = { x: area.at[0], y: area.at[1], k: zoom * UNIT }, before = after(picture(view, [w, h], more), view);
    for (let i = 1; i < (zoom > 2 ? 60 : w / 2 + 90); i++) {
      // From here to the side the same happens in each step: one in ten of them.
      const by = zoom < 2 && i > 30 && i < w / 2 - 60 ? 10 : 1;
      i += by - 1;
      view = { x: view.x - (dx * by) / view.k, y: view.y + (dy * by) / view.k, k: view.k };
      const p = picture(view, [w, h], { ...more, before, moves: true });
      keep(p.names, before, dx * by, dy * by, zoom, search);
      before = after(p, view);
    }
    const rest = picture(view, [w, h], { ...more, before });
    keep(rest.names, before, 0, 0, zoom, search);
    expect({ zoom, search, area: area.id, dx, dy, untold: untold(rest.names, view, [w, h], more.numbers!) }).toEqual({ zoom, search, area: area.id, dx, dy, untold: [] });
  }
  expect(jumps).toEqual([]);
  expect(Object.entries(seen).filter(([, n]) => n < 100)).toEqual([]);
  expect(out).toBeGreaterThan(50);
});

test("a name comes with at most three in ten of its letters on others' land, and stays with a third", () => {
  let between = 0, came = 0;
  looks([1440, 850], (view) => {
    if (view.k > 2.6 * UNIT) return;
    const at = project(view, restingFrame(1440, 850)), fresh = picture(view, [1440, 850]);
    for (const n of fresh.names) if (!("page" in n.of) && n.number === undefined) {
      came++;
      expect([view, n.key, abroad(n, at, 0.3)]).toEqual([view, n.key, false]);
      // It stood in each of its spots, a little further out.
      for (let spot = 0; spot < 23; spot++) {
        const [m] = names(view, [1440, 850], { before: after({ ...fresh, names: [{ ...n, spot, push: 0 }] }, { ...view, k: view.k * 0.999 }), moves: true, numbers: null });
        if (m && abroad(m, at, 0.3)) between++;
      }
    }
  }, 3);
  expect([came > 100, between > 0]).toEqual([true, true]);
});

test("when the list of numbers is full, the area with the least land in sight gives way to one that is well in sight", () => {
  // Letters so wide that no name has room, and a list with room for two numbers.
  const screen = [1440, 850] as const, sides: Box[] = [[0, 0, 1, 850], [1439, 0, 1440, 850]], full = { ...roomFor(screen)!, box: [0, 840, 10, 850] as Box, columns: 2, rows: 1 };
  const whole = wholeMap(map.reach, restingFrame(...screen)), told = (view: View, more: Partial<NamesAsked>) => picture(view, screen, { covered: sides, measure: () => 5000, numbers: full, ...more });
  const size = new Map(map.areas.map((a) => [a.id, map.ground.spots(a.index).length])), ids = (p: ReturnType<typeof picture>) => p.names.flatMap((n) => (n.number !== undefined && "area" in n.of ? [n.of.area.id] : []));
  const all = told(whole, { numbers: { ...full, rows: 20 } }), small = all.names.filter((n) => n.number !== undefined).sort((a, b) => size.get(a.key.slice(7))! - size.get(b.key.slice(7))!).slice(0, 2);
  const p = told(whole, { before: after({ ...all, names: small }, whole) });
  expect(ids(all).length).toBeGreaterThan(3);
  expect(ids(p)).toHaveLength(2);
  expect(Math.min(...ids(p).map((id) => size.get(id)!))).toBeGreaterThan(Math.max(...small.map((n) => size.get(n.key.slice(7))!)));
});

test("a number does not give way to one for which there is no room either", () => {
  // The titles of an area's own pages lie over all of its land.
  const area = map.areas.find((a) => a.id === "a6")!, view = { x: area.at[0], y: area.at[1], k: 0.7 * UNIT }, far = (p: { at: MapSpot }) => Math.hypot(p.at[0] - area.at[0], p.at[1] - area.at[1]);
  const serif = (font: string, text: string) => (font.includes("Georgia") ? 5000 : text.length * 7), ask = (rows: number, more: Partial<NamesAsked>) => names(view, [1440, 850], { measure: serif, numbers: { ...roomFor([1440, 850])!, box: [0, 840, 10, 850], columns: 2, rows }, ...more }).filter((n) => n.number !== undefined);
  const two = ask(20, {}).filter((n) => !("area" in n.of && n.of.area === area)).slice(-2), hits = area.pages.toSorted((p, q) => far(p) - far(q)).slice(0, 14);
  expect(ask(1, { hits, before: after({ ...picture(view, [1440, 850]), names: two }, view) })).toHaveLength(2);
});

test("the name of an area whose middle is near the side of the screen stands whole inside it", () => {
  const [area] = map.areas as [MapArea];
  for (const px of [12, 378]) {
    const at = project({ x: 0, y: 0, k: UNIT }, restingFrame(390, 796)), n = names({ x: area.at[0] - at.spot(px, 0)[0], y: area.at[1], k: UNIT }, [390, 796]).find((m) => m.key === "area:a0")!;
    expect([px, n.box[0] >= 6, n.box[2] <= 384]).toEqual([px, true, true]);
  }
});

test("a name that lost its spot goes away while the map moves, and finds another when it rests or when something was opened", () => {
  const view = wholeMap(map.reach, restingFrame(1440, 850)), first = picture(view, [1440, 850]), area = first.names.find((n) => n.key === "area:a0")!, [l, t, , b] = area.box;
  // A panel over its first letter, and a name that only was there before.
  const before = after(only(first, area.key), view), more: Partial<NamesAsked> = { covered: [[l - 2, t, l + 2, b]], before }, ids = (o: Partial<NamesAsked>, v = view) => names(v, [1440, 850], { ...more, ...o }).map((n) => n.key);
  expect([ids({ moves: true }), ids({ moves: true }, { ...view, k: view.k * 1.01 }), ids({ moves: true, before: { ...before, first: true } })]).toEqual([[], [], []]);
  expect([ids({}), ids({ before: { ...before, first: true } }), ids({ numbers: null })].map((l) => l.includes(area.key))).toEqual([true, true, true]);
});

test("what was closed or opened beside them leaves the names that stand where they are, and those that matter most come first in the picture", () => {
  let stood = 0;
  looks([1440, 850], (view) => {
    let here = view, before = after(picture(view, [1440, 850]), view);
    for (let i = 1; i <= 8; i++) {
      here = { ...view, x: view.x + (40 * i) / view.k };
      before = after(picture(here, [1440, 850], { before, moves: true }), here);
    }
    const was = new Map(before.names.map((n) => [n.key, n])), { names: now } = picture(here, [1440, 850], { before: { ...before, first: true } });
    for (const n of now) {
      const old = was.get(n.key);
      if (!old || old.form !== n.form) continue;
      stood++;
      expect(n.box).toEqual(old.box);
    }
    const order = now.map((n) => ("area" in n.of ? (n.number === undefined ? 0 : 1) : "place" in n.of ? 2 : 3)), areas = now.flatMap((n) => ("area" in n.of && n.number === undefined ? [n.of.area.count] : []));
    expect([order, areas]).toEqual([[...order].sort(), [...areas].sort((a, b) => b - a)]);
  }, 14);
  expect(stood).toBeGreaterThan(200);
});

test("close by, a title that stands does not give way to the name of a place that comes", () => {
  let stood = 0;
  looks([1440, 850], (view) => {
    if (view.k < 3 * UNIT || view.k > 8 * UNIT) return;
    // First with letters so wide that no place has its name, and then with names that go in, over many titles if they may.
    const wide = (times: number) => (font: string, text: string) => measure(font, text) * (font.startsWith("700 16px") ? times : 1), laid = picture(view, [1440, 850], { measure: wide(99) }), titles = laid.names.filter((n) => "page" in n.of), now = new Map(names(view, [1440, 850], { measure: wide(2.5), before: after({ ...laid, names: titles }, view, true) }).map((n) => [n.key, n]));
    for (const n of titles) expect([n.key, now.get(n.key)?.box]).toEqual([n.key, n.box]);
    stood += titles.length;
  });
  expect(stood).toBeGreaterThan(100);
});

test("the area that the answer names has its name before the titles of the hits, close by too", () => {
  let asked = 0, without = 0;
  for (const screen of [...SCREENS, [844, 341]] as Screen[]) for (const area of map.areas) for (const zoom of [0.9, 1.3, 1.8, 2.5, 3.4]) {
    // So many around its middle that their titles fill it.
    const view = { x: area.at[0], y: area.at[1], k: zoom * UNIT }, hits = area.pages.toSorted((p, q) => Math.hypot(p.at[0] - view.x, p.at[1] - view.y) - Math.hypot(q.at[0] - view.x, q.at[1] - view.y)), numbers = roomFor(screen, true);
    const told = (named: MapArea[]) => names(view, screen, { hits, named, numbers }), l = told([area]);
    expect({ screen, area: area.name, zoom, named: l.some((n) => n.key === `area:${area.id}`), ...faults(l, view, screen, numbers) }).toEqual({ screen, area: area.name, zoom, named: true, ...NONE });
    expect(l.filter((n) => n.lines.join(" ") === area.name)).toHaveLength(1);
    asked++;
    if (!told([]).some((n) => n.key === `area:${area.id}`)) without++;
  }
  expect(without).toBeGreaterThan(asked / 3);
});

test("an area named after a page that is found too has its name once, and where there is no room for it its number", () => {
  const { answer } = map, hub = map.byPath.get(HUB)!, own = mapModel({ ...answer, areas: answer.areas.map((a) => (a.id === "a0" ? { ...a, name: hub.title, short: undefined, by: "page" as const, ref: HUB } : a)) });
  const page = own.byPath.get(HUB)!, [area] = own.areas as [MapArea], ask = (zoom: number, more: Partial<NamesAsked> = {}) => names({ x: area.at[0], y: area.at[1], k: zoom * UNIT }, [1440, 850], { map: own, hits: [page], named: [area], ...more });
  for (const zoom of [1, 2, 3.4]) expect(ask(zoom).filter((n) => n.lines.join(" ") === hub.title).map((n) => n.key)).toEqual(["area:a0"]);
  const twin = mapModel({ ...answer, places: answer.places.map((p) => (p.id === "a0-1" ? { ...p, name: map.areas[0]!.name } : p)) }), called = (named: MapArea[]) => ask(3.4, { map: twin, hits: [twin.byPath.get(LONE)!], named }).filter((n) => n.lines.join(" ") === twin.areas[0]!.name).map((n) => n.key);
  expect([called([]), called([twin.areas[0]!])]).toEqual([["place:a0-1"], ["area:a0"]]);
  // An area's only place says nothing more than the area does.
  const apart = mapModel({ ...answer, places: answer.places.map((p) => (p.area === "a4" ? { ...p, at: [p.at[0], p.at[1] - 0.05] } : p)) }), bread = apart.areas[4]!, view = { x: bread.at[0], y: bread.at[1], k: 3.4 * UNIT };
  expect([[], [bread]].map((named) => names(view, [1440, 850], { map: apart, hits: [], named }).filter((n) => "area" in n.of || ("place" in n.of && n.of.place.inArea === bread)).map((n) => n.key))).toEqual([["place:a4-0"], ["area:a4"]]);
  // Strips of panels so close that only a number goes between them.
  const strips = Array.from({ length: 40 }, (_, i): Box => [0, i * 24, 1440, i * 24 + 3]);
  expect(ask(1, { covered: strips, numbers: { ...roomFor([1440, 850])!, box: [0, 840, 10, 850] } }).filter((n) => "area" in n.of && n.of.area === area).map((n) => n.key)).toEqual(["number:a0"]);
});

test("the page that is open has its title again when it was out of sight", () => {
  const chosen = map.byPath.get(HUB)!, view = looking(HUB, 1.2), laid = picture(view, [1440, 850], { chosen }), key = `page:${HUB}`, without = { ...laid, names: laid.names.filter((n) => n.key !== key) };
  expect(names(view, [1440, 850], { chosen, before: after(without, view) })[0]!.key).toBe(key);
});

test("an area that has its number has not its name too, also when it is named in a search", () => {
  const [area] = map.areas as [MapArea], view = { x: area.at[0], y: area.at[1], k: UNIT }, laid = picture(view, [1440, 850]), number = { ...laid.names.find((n) => n.key === `area:${area.id}`)!, key: `number:${area.id}`, number: 1, anchor: [area.at[0], area.at[1] + 0.09] as MapSpot, spot: 0 };
  expect(names(view, [1440, 850], { named: [area], hits: [], before: after({ ...laid, names: [number] }, view, true) }).filter((n) => "area" in n.of && n.of.area === area).map((n) => n.key)).toEqual([`area:${area.id}`]);
});

test("on the whole map each area has its name or its number, and no number where no list explains it", () => {
  for (const screen of [...SCREENS, [320, 560]] as Screen[]) {
    const view = wholeMap(map.reach, layoutOf(screen[0], screen[1], screen[0] < 900).rest), told = names(view, screen).filter((n) => "area" in n.of);
    expect(new Set(told.map((n) => "area" in n.of && n.of.area.id)).size).toBe(map.areas.length);
    expect(names(view, screen, { numbers: null }).filter((n) => n.number)).toEqual([]);
  }
  expect(names(wholeMap(map.reach, restingFrame(320, 560)), [320, 560]).some((n) => n.number)).toBe(true);
});

test("close by, the places take over from the areas and the pages get their titles", () => {
  const [x, y] = map.byPath.get(HUB)!.at, kinds = (zoom: number) => new Set(names({ x, y, k: zoom * UNIT }, [1440, 850]).map((n) => n.key.split(":")[0]));
  expect([...kinds(1)]).toEqual(["area"]);
  expect(kinds(2)).toEqual(new Set(["area", "place"]));
  expect(kinds(4)).toEqual(new Set(["place", "page"]));
  // At the closest every page in sight that has room has its title, also one nobody links to.
  expect(names({ x, y, k: 26 * UNIT }, [1440, 850]).some((n) => "page" in n.of && n.of.page.links === 0)).toBe(true);
});

test("the best of the hits have their titles, and the other pages none", () => {
  const hits = findOnMap(map, "lantern").pages, [x, y] = hits[0]!.at;
  const titled = names({ x, y, k: 3 * UNIT }, [1440, 850], { hits }).filter((n) => "page" in n.of);
  expect(titled.length).toBeGreaterThan(0);
  expect(titled.filter((n) => "page" in n.of && !hits.includes(n.of.page))).toEqual([]);
});

test("a name is broken in lines of about the same length, and cut when it is too long", () => {
  expect(wrap("The old town hall and its archives", 20, 3)).toEqual(["The old town hall", "and its archives"]);
  expect(wrap("Bread", 12, 3)).toEqual(["Bread"]);
  expect(wrap("One, two, three, four, five, six, seven", 10, 2)).toEqual(["One, two,", "three…"]);
});

const looking = (path: string, zoom: number): View => ({ x: map.byPath.get(path)!.at[0], y: map.byPath.get(path)!.at[1], k: zoom * UNIT });

test("a name stands clear of the large rings where it can", () => {
  let over = 0, all = 0;
  looks([1440, 850], (view) => {
    const at = project(view, restingFrame(1440, 850)), rings = map.pages.filter((p) => p.kind !== "source" && radiusOf(p, at.zoom) >= 4.5).map((p): Box => { const r = radiusOf(p, at.zoom), x = at.x(p.at), y = at.y(p.at); return [x - r, y - r, x + r, y + r]; });
    for (const n of names(view, [1440, 850])) if (!("page" in n.of)) {
      all++;
      if (rings.some((r) => crosses(r, n.box))) over++;
    }
  });
  // Without that it is 0.146 of them.
  expect(over / all).toBeLessThan(0.13);
});

test("at most fourteen hits have their title, and close by many pages have theirs", () => {
  const hits = findOnMap(map, "the").pages, titled = (l: readonly DrawnName[]) => l.filter((n) => "page" in n.of).length;
  let most = 0, many = 0;
  looks([1440, 850], (view) => {
    most = Math.max(most, titled(names(view, [1440, 850], { hits })));
    many = Math.max(many, titled(names(view, [1440, 850])));
  }, 8);
  expect(most).toBeLessThanOrEqual(14);
  expect(most).toBeGreaterThan(6);
  expect(many).toBeGreaterThan(20);
});

test("a name that is also a page's title is written once, whoever has it", () => {
  const { answer } = map, hub = map.byPath.get(HUB)!, by = { name: hub.title, short: undefined, by: "page" as const, ref: HUB, at: [hub.at[0] + 0.12, hub.at[1] + 0.05] as [number, number] };
  for (const what of ["areas", "places"] as const) {
    const own = mapModel({ ...answer, [what]: answer[what].map((x) => (x.id === (what === "areas" ? hub.inArea.id : hub.inPlace.id) ? { ...x, ...by } : x)) }), page = own.byPath.get(HUB)!;
    expect((what === "areas" ? page.inArea : page.inPlace).namesake).toBe(page);
    let seen = 0;
    for (const zoom of [0.9, 1.3, 1.5, 1.6, 1.7, 1.8, 1.9, 2, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6]) for (const chosen of [null, page]) {
      const same = names({ x: page.at[0], y: page.at[1], k: zoom * UNIT }, [1440, 850], { map: own, chosen }).filter((n) => n.lines.join(" ") === hub.title);
      seen += same.length;
      expect({ what, zoom, chosen: chosen !== null, times: same.length > 1 }).toEqual({ what, zoom, chosen: chosen !== null, times: false });
      if (chosen) expect(same.map((n) => n.key)).toEqual([`page:${HUB}`]);
    }
    expect(seen).toBeGreaterThan(7);
  }
});

test("close by no area is told to have neither name nor number, and when the map goes out a title stays a little past the limit for a new one", () => {
  const view = looking(HUB, 6), nearer = { ...view, k: 6.4 * UNIT }, near = picture(nearer, [1440, 850]), titles = (l: readonly DrawnName[]) => new Set(l.flatMap((n) => ("page" in n.of ? [n.key] : []))), now = titles(names(view, [1440, 850])), least = 520 / 6 ** 2.25;
  expect(near.bare).toBe(0);
  const kept = names(view, [1440, 850], { before: after(near, nearer), moves: true }).filter((n) => "page" in n.of && n.of.page.links + (n.of.page.fresh ? 14 : 0) < least);
  expect([kept.length > 0, kept.some((n) => now.has(n.key))]).toEqual([true, false]);
});

test("the places keep their names a little past the limit for new ones, and so do the titles", () => {
  for (const [kind, limit] of [["place", 1.45], ["page", 2.1]] as const) {
    const some = (times: number, before: boolean) => map.areas.reduce((sum, a) => {
      const at = (times: number) => ({ x: a.at[0], y: a.at[1], k: limit * times * UNIT });
      return sum + names(at(times), [1440, 850], { before: before ? after(picture(at(1.01), [1440, 850]), at(1.01)) : null }).filter((n) => kind in n.of).length;
    }, 0);
    expect([some(0.99, false), some(0.99, true) > 0, some(0.93, true)]).toEqual([0, true, 0]);
  }
});

test("the line that says where one is has slack too", () => {
  expect([isClose(2.6, false), isClose(2.6, true), isClose(2.5, true), isClose(2.7, false)]).toEqual([false, true, false, true]);
});

test("the words of a line have the other area's short name where its name has no room", () => {
  const { answer } = map, own = mapModel({ ...answer, areas: answer.areas.map((a) => (a.id === "a1" ? { ...a, short: "Fish" } : a)) }), [from, to] = own.areas as [MapArea, MapArea];
  const screen = [1440, 850] as const, view = wholeMap(own.reach, layoutOf(...screen).rest), at = project(view, layoutOf(...screen).rest), x = at.x(from.at) + 0.6 * (at.x(to.at) - at.x(from.at));
  const words = (covered: Box[]) => names(view, screen, { map: own, lines: [{ from, to, pairs: 1200 }], covered }).filter((n) => "line" in n.of).map((n) => n.lines.join(" "));
  expect([words([]), words([[0, 0, x - 50, 850], [x + 50, 0, 1440, 850]])]).toEqual([["1,200 to Fish and the evening market"], ["1,200 to Fish"]]);
});

test("where there is room for one only, the place one looks at has its name and not the line that goes there, and the line before a place that only stood there, far out and close by", () => {
  const screen = [1440, 850] as const, { rest } = layoutOf(...screen), [from, to] = map.areas as [MapArea, MapArea], lines = [{ from, to, pairs: 1200 }];
  for (const [zoom, close] of [[1.9, false], [3.5, true]] as const) {
    const view: View = { x: from.at[0], y: from.at[1], k: zoom * UNIT }, at = project(view, rest), [ax, ay] = [at.x(from.at), at.y(from.at)];
    // On the line, 90 px from where it begins: on the area's own land.
    const [x, y] = wayOf([ax, ay], [at.x(to.at), at.y(to.at)]).find((s) => Math.hypot(s[0] - ax, s[1] - ay) > 90)!, place = { ...map.places.find((p) => p.inArea === from)!, name: "Ferries at night", namesake: null, at: at.spot(x, y) };
    const own = { ...map, places: [place] }, covered: Box[] = [[0, 0, 1440, y - 26], [0, y + 26, 1440, 850], [0, 0, x - 85, 850], [x + 85, 0, 1440, 850]];
    const laid = (place: NamesAsked["place"], before: Before | null = null) => picture(view, screen, { map: own, lines, covered, numbers: null, place, before });
    const told = (...a: Parameters<typeof laid>) => laid(...a).names.flatMap((n) => ("line" in n.of ? ["words"] : "place" in n.of ? ["place"] : []));
    expect({ close: isClose(zoom, false), told: [told(null), told(place)] }).toEqual({ close, told: [["words"], ["place"]] });
    // Another thing was opened, and then nothing was.
    expect([true, false].map((opened) => told(null, after(laid(place), view, opened)))).toEqual([["words"], ["place"]]);
    // With a big dot there and no other room they stand on it.
    const big = { ...map.byPath.get(HUB)!, at: place.at };
    expect(radiusOf(big, zoom)).toBeGreaterThan(4.5);
    expect(names(view, screen, { map: { ...map, places: [], pages: [big] }, lines, covered, numbers: null }).filter((n) => "line" in n.of)).toHaveLength(1);
  }
});

test("the words of a line that leaves the window are inside it, at each of the four sides", () => {
  const screen = [1440, 850] as const, { rest } = layoutOf(...screen), [from, to] = map.areas as [MapArea, MapArea], view: View = { x: 0, y: 0, k: 3.5 * UNIT }, at = project(view, rest), k = at.x([1, 0]) - at.x([0, 0]);
  const seen = { left: 0, top: 0, right: 0, bottom: 0 };
  for (let px = 0; px < 40; px += 2) for (const [side, tx, ty] of [["left", px, 400], ["right", 1440 - px, 400], ["top", 700, px], ["bottom", 700, 850 - px]] as const) {
    // Each way the line bends to another side: into the window and not out of it.
    const [a, b] = side === "bottom" ? [to, from] : [from, to], [x, y] = onLine([at.x(a.at), at.y(a.at)], [at.x(b.at), at.y(b.at)], 0.6);
    const moved = { ...view, x: view.x - (tx - x) / k, y: view.y + (ty - y) / k };
    for (const { of, box } of names(moved, screen, { map: { ...map, places: [], pages: [] }, lines: [{ from: a, to: b, pairs: 1200 }], numbers: null })) {
      if (!("line" in of)) continue;
      expect({ side, px, inside: box[0] >= 4 && box[1] >= 4 && box[2] <= 1436 && box[3] <= 846 }).toEqual({ side, px, inside: true });
      seen[side]++;
    }
  }
  expect(Object.entries(seen).filter(([, n]) => n < 6)).toEqual([]);
});
