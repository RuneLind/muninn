import { expect, test } from "bun:test";
import { insideRings } from "../../../wiki/work-map/page-map-land.ts";
import { HUB } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import { harbourAnswer } from "./map-fixture.ts";
import { mapModel, type Box } from "./map-model.ts";
import { namesOf, wrap, type DrawnName, type NamesAsked } from "./map-names.ts";
import { hold, project, restingFrame, UNIT, wholeMap, type View } from "./map-view.ts";

const map = mapModel(await harbourAnswer());
/** About as wide as the letters are, and always the same. */
const measure = (font: string, text: string) => text.length * Number(/([\d.]+)px/.exec(font)![1]) * 0.55;
const SCREENS = [[1440, 850], [820, 1130], [390, 796]] as const;
const ZOOMS = [0.4, 0.7, 0.9, 1, 1.3, 1.5, 1.9, 2.2, 2.6, 2.8, 3.5, 5, 7.5, 10, 14, 20, 26];

const names = (view: View, [w, h]: readonly [number, number], more: Partial<NamesAsked> = {}) =>
  namesOf({ map, view, frame: restingFrame(w, h), measure, covered: [], chosen: null, hits: null, cardOpen: false, before: new Map(), ...more });
const crosses = (a: Box, b: Box) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
const keyed = (l: DrawnName[]) => new Map(l.map((n) => [n.key, n]));

/** Pairs of names on top of each other, and lines of a name with their middle on land that is not its own. */
function faults(l: DrawnName[], view: View, [w, h]: readonly [number, number]) {
  const at = project(view, restingFrame(w, h));
  const over = l.flatMap((a, i) => l.slice(i + 1).filter((b) => crosses(a.box, b.box)).map((b) => `${a.key} ${b.key}`));
  const abroad = l.filter((n) => {
    const own = "area" in n.of ? n.of.area : "place" in n.of ? n.of.place.inArea : null;
    return own && n.lines.some((_, i) => map.areas.some((a) => a !== own && insideRings(a.land[0], at.spot((n.box[0] + n.box[2]) / 2, n.box[1] + (i + 0.5) * n.line))));
  });
  return { over, abroad: abroad.map((n) => n.key) };
}

test("no name is on top of another or on another area's land, at any zoom and place", () => {
  let drawn = 0;
  for (const screen of SCREENS) for (const zoom of ZOOMS) for (let i = 0; i < 24; i++) {
    const [x, y] = map.pages[(i * 97) % map.pages.length]!.at, view = { x, y, k: zoom * UNIT }, l = names(view, screen);
    drawn += l.length;
    expect({ screen, zoom, i, ...faults(l, view, screen) }).toEqual({ screen, zoom, i, over: [], abroad: [] });
  }
  expect(drawn).toBeGreaterThan(8000);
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
function run(screen: readonly [number, number], memory: boolean) {
  const [w, h] = screen, whole = wholeMap(map.reach, restingFrame(w, h)), [x, y] = map.byPath.get(HUB)!.at;
  const way: View[] = [];
  for (let k = whole.k; k < 6 * UNIT; k *= 1.03) {
    const u = Math.min(1, (k - whole.k) / UNIT);
    way.push({ x: whole.x + (x - whole.x) * u, y: whole.y + (y - whole.y) * u, k });
  }
  way.push(...way.toReversed());
  for (let i = 0; i < 60; i++) way.push(hold({ x: way.at(-1)!.x + 9 / UNIT, y: way.at(-1)!.y + 4 / UNIT, k: whole.k }, map.reach));
  let before = new Map<string, DrawnName>(), last = new Map<string, DrawnName>(), jumps = 0, blinks = 0, drawn = 0;
  for (const view of way) {
    const l = names(view, screen, memory ? { before } : {});
    for (const n of l) {
      const was = before.get(n.key);
      if (was ? was.spot !== n.spot || was.form !== n.form : last.has(n.key)) was ? jumps++ : blinks++;
    }
    expect(faults(l, view, screen)).toEqual({ over: [], abroad: [] });
    drawn += l.length;
    last = before;
    before = keyed(l);
  }
  return { jumps: jumps / drawn, blinks: blinks / drawn };
}

test.each(SCREENS)("a name keeps its spot from picture to picture on a screen of %i pixels", (w, h) => {
  const kept = run([w, h], true), free = run([w, h], false);
  // Measured: up to 0.05 of the names move at a step on a phone and 0.003 come back at once; twice as many move with no memory.
  expect(kept.jumps).toBeLessThan(0.055);
  expect(kept.jumps).toBeLessThan(free.jumps * 0.75);
  expect(kept.blinks).toBeLessThan(0.004);
});

test("standing still, nothing moves", () => {
  for (const screen of SCREENS) for (const zoom of ZOOMS) {
    const view = { x: 0.05, y: 0.02, k: zoom * UNIT }, first = names(view, screen), again = names(view, screen, { before: keyed(first) });
    expect(again.filter((n) => first.some((f) => f.key === n.key && (f.box[0] !== n.box[0] || f.box[1] !== n.box[1])))).toEqual([]);
    expect(first.filter((f) => !again.some((n) => n.key === f.key)).map((n) => n.key)).toEqual([]);
  }
});

test("on the whole map each area has its name or a number of its own, and no number with a card open", () => {
  for (const screen of [...SCREENS, [320, 560]] as const) {
    const view = wholeMap(map.reach, restingFrame(screen[0], screen[1])), l = names(view, screen), told = l.filter((n) => "area" in n.of);
    expect(new Set(told.map((n) => "area" in n.of && n.of.area.id)).size).toBe(map.areas.length);
    const numbers = told.flatMap((n) => n.number ?? []);
    expect(new Set(numbers).size).toBe(numbers.length);
    expect(names(view, screen, { cardOpen: true }).filter((n) => n.number)).toEqual([]);
  }
  const phone = names(wholeMap(map.reach, restingFrame(320, 560)), [320, 560]);
  expect(phone.some((n) => n.number)).toBe(true);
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
  const hits = map.pages.filter((p) => p.words.has("lantern")), [x, y] = hits[0]!.at;
  const titled = names({ x, y, k: 3 * UNIT }, [1440, 850], { hits }).filter((n) => "page" in n.of);
  expect(titled.length).toBeGreaterThan(0);
  expect(titled.filter((n) => "page" in n.of && !hits.includes(n.of.page))).toEqual([]);
});

test("a name is broken in lines of about the same length, and cut when it is too long", () => {
  expect(wrap("The old town hall and its archives", 20, 3)).toEqual(["The old town hall", "and its archives"]);
  expect(wrap("Bread", 12, 3)).toEqual(["Bread"]);
  expect(wrap("One, two, three, four, five, six, seven", 10, 2)).toEqual(["One, two,", "three…"]);
});
