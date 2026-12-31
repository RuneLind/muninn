import { expect, test } from "bun:test";
import { insideRings } from "../../../wiki/work-map/page-map-land.ts";
import { HUB } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import { findOnMap } from "./map-find.ts";
import { harbourAnswer } from "./map-fixture.ts";
import { layoutOf, numbersRoom, type NumbersRoom } from "./map-layout.ts";
import { mapModel, type Box } from "./map-model.ts";
import { namesOf, wrap, type DrawnName, type NamesAsked, type NamesMemory } from "./map-names.ts";
import { hold, limitsOf, project, restingFrame, UNIT, wholeMap, type View } from "./map-view.ts";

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
  namesOf({ map, view, frame: layoutOf(screen[0], screen[1], screen[0] < 900).rest, measure, covered: [], chosen: null, hits: null, numbers: roomFor(screen), memory: null, ...more });
const names = (...a: Parameters<typeof picture>) => picture(...a).names;
const crosses = (a: Box, b: Box) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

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
      if (map.areas.some((a) => a !== own && insideRings(a.land[0], spot))) off++;
    });
  });
  // Far out the names go by a grid of the land, which may take one letter wrong.
  return off - (at.zoom > 1.2 ? 0 : 1) > all / 3;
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
