import { expect, test } from "bun:test";
import { insideRings } from "../../../wiki/work-map/page-map-land.ts";
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import { HUB, LONE } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import { findOnMap } from "./map-find.ts";
import { harbourAnswer } from "./map-fixture.ts";
import { layoutOf, numbersRoom, type NumbersRoom } from "./map-layout.ts";
import { mapModel, type Box, type MapArea } from "./map-model.ts";
import { isClose, namesOf, wrap, type DrawnName, type NamesAsked, type NamesMemory } from "./map-names.ts";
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
  namesOf({ map, view, frame: layoutOf(screen[0], screen[1], screen[0] < 900).rest, measure, covered: [], chosen: null, hits: null, named: [], numbers: roomFor(screen), flies: false, memory: null, ...more });
const names = (...a: Parameters<typeof picture>) => picture(...a).names;
const crosses = (a: Box, b: Box) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

/** The box around each area's land: most letters are outside most of them. */
const around = map.areas.map((a) => { const all = a.land[0].flat(), xs = all.filter((_, i) => i % 2 === 0), ys = all.filter((_, i) => i % 2); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const; });
const onLand = (a: MapArea, [x, y]: MapSpot) => { const [l, t, r, b] = around[a.index]!; return x >= l && x <= r && y >= t && y <= b && insideRings(a.land[0], [x, y]); };

/** Has the name more than a third of its letters on land that is not its own? Asked of the coast lines themselves. */
function abroad(n: DrawnName, at: ReturnType<typeof project>): boolean {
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
  return off > all / 3;
}
/** Pairs of names on top of each other, names with too much on others' land or under the numbers' list, and numbers it has no room for. */
function faults(l: DrawnName[], view: View, screen: Screen, room: NumbersRoom | null = roomFor(screen)) {
  const at = project(view, layoutOf(screen[0], screen[1], screen[0] < 900).rest), numbers = l.filter((n) => n.number !== undefined);
  return {
    over: l.flatMap((a, i) => l.slice(i + 1).filter((b) => crosses(a.box, b.box)).map((b) => `${a.key} ${b.key}`)),
    abroad: l.filter((n) => abroad(n, at)).map((n) => n.key),
    under: numbers.length && room ? l.filter((n) => crosses(n.box, room.box)).map((n) => n.key) : [],
    untold: Math.max(0, numbers.length - (room ? room.columns * room.rows : 0)),
  };
}
const NONE = { over: [], abroad: [], under: [], untold: 0 };
const looks = (screen: Screen, of: (view: View, more: Partial<NamesAsked>) => void, more: Partial<NamesAsked> = {}) => {
  for (const zoom of ZOOMS) for (let i = 0; i < 24; i++) {
    const [x, y] = map.pages[(i * 97) % map.pages.length]!.at;
    of({ x, y, k: zoom * UNIT }, more);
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
  });
  expect(drawn).toBeGreaterThan(1500);
});

test("an area whose land is in sight and large enough to press has its name or its number, also in a search", () => {
  let asked = 0;
  for (const screen of [...SCREENS, [375, 551], [1000, 651]] as Screen[]) for (const search of [false, true]) for (const zoom of [0.4, 0.55, 0.8, 1, 1.3, 1.8]) for (const [x, y] of [[-0.24, -0.02], [0.3, 0.2], [-0.5, -0.3]]) {
    const layout = layoutOf(screen[0], screen[1], screen[0] < 900), { rest } = layout, view = hold({ x: x!, y: y!, k: zoom * UNIT }, limitsOf(map.reach, layout)), room = roomFor(screen, search);
    const l = names(view, screen, { hits: search ? findOnMap(map, "lantern").pages : null, numbers: room }), at = project(view, rest);
    if (l.filter((n) => n.number !== undefined).length === room!.columns * room!.rows) continue;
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
  });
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

/** The way in, out again and across, a small step at a time. */
function run(screen: Screen, memory: boolean) {
  const [w, h] = screen, layout = layoutOf(w, h, w < 900), whole = wholeMap(map.reach, layout.rest), limits = limitsOf(map.reach, layout), [x, y] = map.byPath.get(HUB)!.at;
  const way: View[] = [];
  for (let k = whole.k; k < 6 * UNIT; k *= 1.03) {
    const u = Math.min(1, (k - whole.k) / UNIT);
    way.push({ x: whole.x + (x - whole.x) * u, y: whole.y + (y - whole.y) * u, k });
  }
  way.push(...way.toReversed());
  for (let i = 0; i < 60; i++) way.push(hold({ x: way.at(-1)!.x + 9 / UNIT, y: way.at(-1)!.y + 4 / UNIT, k: whole.k }, limits));
  let kept: NamesMemory | null = null, before = new Map<string, DrawnName>(), last = before, jumps = 0, blinks = 0, drawn = 0;
  for (const view of way) {
    const p = picture(view, screen, { memory: memory ? kept : null });
    for (const n of p.names) {
      const was = before.get(n.key);
      if (was ? was.spot !== n.spot || was.form !== n.form : last.has(n.key)) was ? jumps++ : blinks++;
    }
    expect(faults(p.names, view, screen)).toEqual(NONE);
    drawn += p.names.length;
    kept = p.memory;
    last = before;
    before = new Map(p.names.map((n) => [n.key, n]));
  }
  return { jumps: jumps / drawn, blinks: blinks / drawn };
}

test.each(SCREENS)("a name keeps its spot from picture to picture on a screen of %i pixels", (w, h) => {
  const kept = run([w, h], true), free = run([w, h], false);
  expect(kept.jumps).toBeLessThan(0.055);
  expect(kept.jumps).toBeLessThan(free.jumps * 0.75);
  expect(kept.blinks).toBeLessThan(0.004);
});

test("a zoom that swings a little brings no name back twice", () => {
  for (const screen of SCREENS) for (const limit of [1.45, 2.1, 2.7]) for (const [x, y] of map.places.map((p) => p.at)) {
    let memory: NamesMemory | null = null, before = new Set<string>();
    const back = new Map<string, number>(), ever = new Set<string>();
    for (let i = 0; i < 60; i++) {
      const p = picture({ x, y, k: limit * (1 + 0.05 * Math.sin(i / 3)) * UNIT }, screen, { memory });
      const now = new Set(p.names.map((n) => n.key));
      for (const key of now) {
        if (!before.has(key) && ever.has(key)) back.set(key, (back.get(key) ?? 0) + 1);
        ever.add(key);
      }
      memory = p.memory;
      before = now;
    }
    expect({ screen, limit, twice: [...back].filter(([, n]) => n > 1) }).toEqual({ screen, limit, twice: [] });
  }
});

/** How far a name went beside the map. One that is written larger in its place has its middle or a side where it was. */
const went = (n: DrawnName, was: DrawnName, dx: number, dy: number) => {
  const by = (i: number, j: number, d: number) => Math.min(...[n.box[i]! - was.box[i]!, n.box[j]! - was.box[j]!, (n.box[i]! + n.box[j]! - was.box[i]! - was.box[j]!) / 2].map((v) => Math.abs(v - d)));
  return Math.hypot(by(0, 2, dx), by(1, 3, dy));
};

test.each(SCREENS)("moved a pixel at a time the map takes the names of areas and places with it, out over the side too, on a screen of %i pixels", (w, h) => {
  let out = 0, seen = 0;
  const jumps: string[] = [];
  for (const zoom of [0.9, 1.8]) for (const area of map.areas.slice(0, 2)) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1]] as const) {
    let memory: NamesMemory | null = null, last = new Map<string, DrawnName>();
    for (let i = 0; i < w / 2 + 90; i++) {
      const p = picture({ x: area.at[0] - (dx * i) / (zoom * UNIT), y: area.at[1] + (dy * i) / (zoom * UNIT), k: zoom * UNIT }, [w, h], { memory });
      for (const n of p.names) {
        const was = last.get(n.key);
        if (!was || "page" in n.of || n.number !== undefined) continue;
        seen++;
        if (n.box[0] < 0 || n.box[2] > w) out++;
        if (went(n, was, dx, dy) > 4) jumps.push(`${n.key} at ${zoom}: ${was.box.map(Math.round)} to ${n.box.map(Math.round)}`);
      }
      memory = p.memory;
      last = new Map(p.names.map((n) => [n.key, n]));
    }
  }
  expect(jumps).toEqual([]);
  expect(seen).toBeGreaterThan(2_000);
  expect(out).toBeGreaterThan(100);
});

test("the name of an area whose middle is near the side of the screen stands whole inside it", () => {
  const [area] = map.areas as [MapArea];
  for (const px of [12, 378]) {
    const at = project({ x: 0, y: 0, k: UNIT }, restingFrame(390, 796)), n = names({ x: area.at[0] - at.spot(px, 0)[0], y: area.at[1], k: UNIT }, [390, 796]).find((m) => m.key === "area:a0")!;
    expect([px, n.box[0] >= 6, n.box[2] <= 384]).toEqual([px, true, true]);
  }
});

test("a name that lost its spot goes away when the map was moved by hand, and finds another on a flight, at another zoom, far off, when something was opened and where no list tells its number", () => {
  const view = wholeMap(map.reach, restingFrame(1440, 850)), first = picture(view, [1440, 850]), area = first.names.find((n) => n.key === "area:a0")!, [l, t, , b] = area.box;
  // A panel over its first letter, and a name that only was there before.
  const has = (more: Partial<NamesAsked>, v = view) => names(v, [1440, 850], { covered: [[l - 2, t, l + 2, b]], memory: before(first, area.key), ...more }).some((n) => n.key === area.key);
  expect([has({}), has({ flies: true }), has({}, { ...view, k: view.k * 1.01 }), has({ memory: { ...before(first, area.key), view: null } }), has({ memory: { ...before(first, area.key), view: { ...view, x: view.x + 1 } } }), has({ numbers: null })]).toEqual([false, true, true, true, true, true]);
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

test("standing still, nothing moves", () => {
  for (const screen of SCREENS) for (const zoom of ZOOMS) {
    const view = { x: 0.05, y: 0.02, k: zoom * UNIT }, first = picture(view, screen), again = names(view, screen, { memory: first.memory });
    expect(again.filter((n) => first.names.some((f) => f.key === n.key && (f.box[0] !== n.box[0] || f.box[1] !== n.box[1])))).toEqual([]);
    expect(first.names.filter((f) => !again.some((n) => n.key === f.key)).map((n) => n.key)).toEqual([]);
  }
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

/** Panels all around a box, this far from it. */
const slot = ([l, t, r, b]: Box, gap: number): Box[] => [[-9e3, -9e3, 9e3, t - gap], [-9e3, b + gap, 9e3, 9e3], [-9e3, -9e3, l - gap, 9e3], [r + gap, -9e3, 9e3, 9e3]];
/** A picture before this one, with these of its names only. */
const before = (p: ReturnType<typeof picture>, ...keys: string[]): NamesMemory => ({ ...p.memory, names: new Map([...p.memory.names].filter(([k]) => keys.includes(k))), lost: new Map() });
const looking = (path: string, zoom: number): View => ({ x: map.byPath.get(path)!.at[0], y: map.byPath.get(path)!.at[1], k: zoom * UNIT });

test("a new name needs a little more room than one that is there, and one that takes over from its number more still", () => {
  const view = looking(HUB, 6), key = `page:${HUB}`, first = picture(view, [1440, 850]), box = first.memory.names.get(key)!.box, other = [...first.memory.names.keys()].find((k) => k !== key)!;
  const has = (gap: number, memory: NamesMemory | null) => names(view, [1440, 850], { covered: slot(box, gap), memory }).some((n) => n.key === key);
  expect([has(3, null), has(3, before(first, key)), has(3, before(first, other)), has(5, before(first, other))]).toEqual([true, true, false, true]);

  const whole = wholeMap(map.reach, restingFrame(1440, 850)), all = picture(whole, [1440, 850]), area = all.names.find((n) => "area" in n.of && n.number === undefined && n.form === 0 && n.lines.length === 1)!, id = area.key.slice(5);
  const small = picture(whole, [390, 796], { frame: restingFrame(1440, 850) }).names.find((n) => n.number !== undefined)!, number = { ...small, key: `number:${id}` };
  const told = (gap: number, memory: NamesMemory) => names(whole, [1440, 850], { covered: slot(area.box, gap), memory }).filter((n) => n.key.endsWith(`:${id}`)).map((n) => n.key);
  const had = { ...before(all), names: new Map([[number.key, number]]) };
  expect([told(4.5, before(all, area.key)), told(4.5, had).includes(area.key), told(12, had)]).toEqual([[area.key], false, [area.key]]);
});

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
  const hits = findOnMap(map, "the").pages, titled = (l: DrawnName[]) => l.filter((n) => "page" in n.of).length;
  let most = 0, many = 0;
  looks([1440, 850], (view) => {
    most = Math.max(most, titled(names(view, [1440, 850], { hits })));
    many = Math.max(many, titled(names(view, [1440, 850])));
  });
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

test("where no list explains the numbers an area is told by its name, also one that went away a moment ago", () => {
  const view = wholeMap(map.reach, restingFrame(1440, 850)), first = picture(view, [1440, 850], { numbers: null }), key = first.names.find((n) => "area" in n.of)!.key;
  expect(names(view, [1440, 850], { numbers: null, memory: { ...before(first), lost: new Map([[key, view]]) } }).map((n) => n.key)).toContain(key);
});

test("the line that says where one is has slack too", () => {
  expect([isClose(2.6, false), isClose(2.6, true), isClose(2.5, true), isClose(2.7, false)]).toEqual([false, true, false, true]);
});
