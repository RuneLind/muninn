/** The words of the lines from an open area: where they stand, what they give way to, and what a press on them is. */
import { describe, expect, test } from "bun:test";
import { linedAnswer } from "./map-fixture.ts";
import { underHand } from "./map-hand.ts";
import { layoutOf, type Layout } from "./map-layout.ts";
import { onLine } from "./map-lines.ts";
import { mapModel, type Box, type MapPlace } from "./map-model.ts";
import { namesOf } from "./map-names.ts";
import { areaOf } from "./map-state.ts";
import { project, radiusOf } from "./map-view.ts";
import { drag, fakeBrowser, letters, moved, rest, seen, wheel, type FakeBrowser } from "./map-walk-fixture.ts";

const WIDE = layoutOf(1440, 851), PHONE = layoutOf(390, 795, true), SCREENS = { 390: PHONE, 820: layoutOf(820, 1131, true), 1440: WIDE, 1920: layoutOf(1920, 1031) };
const valley = mapModel(await linedAnswer());

describe("the words of the lines", () => {
  const bald = mapModel({ ...valley.answer, areas: valley.answer.areas.map((a) => ({ ...a, joined: [] })) });
  const STANDS = [["card", (b: FakeBrowser) => b], ["dragged", (b: FakeBrowser) => (drag(b, -150, 60), b)], ["further out", (b: FakeBrowser) => (wheel(b, 0.86, 4), b)]] as const;
  /** Each line of the open area with its way over the screen and its words, if it has them. */
  const lines = (b: FakeBrowser) => {
    const at = project(b.painted.view, b.keeper.layout().rest), area = areaOf(valley, b.keeper.state())!;
    return area.lines.map((line) => {
      const [from, to] = [line.from.at, line.to.at].map((s): [number, number] => [at.x(s), at.y(s)]) as [[number, number], [number, number]];
      return { line, from, way: Array.from({ length: 801 }, (_, i) => onLine(from, to, i / 800)), name: b.painted.shown.names.find((n) => "line" in n.of && n.of.line === line) };
    });
  };
  const open = (layout: Layout, id: string) => {
    const b = fakeBrowser(valley, layout, { address: "", kept: null }, () => {});
    b.act({ do: "area", id, from: "map", quiet: true });
    rest(b);
    return b;
  };

  test("they say how many and where to, touch their own line and lie on no other, and most lines in sight have them", () => {
    for (const [width, layout] of Object.entries(SCREENS)) for (const [how, does] of STANDS) {
      let inSight = 0, told = 0;
      for (const area of valley.areas.filter((_, i) => i % 3 === 0)) {
        const b = does(open(layout, area.id));
        rest(b);
        const all = lines(b), { w, h } = b.keeper.layout().rest, covered = b.covered();
        for (const { line, from, way, name } of all) {
          const free = way.filter(([x, y]) => Math.hypot(x - from[0], y - from[1]) > 50 && x > 60 && x < w - 60 && y > 30 && y < h - 30 && !covered.some((c) => x > c[0] - 60 && x < c[2] + 60 && y > c[1] - 20 && y < c[3] + 20));
          if (free.length > 80) inSight++;
          if (!name) continue;
          if (free.length > 80) told++;
          const [l, t, r, bottom] = name.box, spot = project(b.painted.view, b.keeper.layout().rest), [sx, sy] = [spot.x(name.anchor!), spot.y(name.anchor!)];
          expect({ area: area.id, in: l >= 4 && t >= 4 && r <= w - 4 && bottom <= h - 4 }).toEqual({ area: area.id, in: true });
          const dots = valley.pages.filter((p) => { const size = p.kind === "source" ? 0 : radiusOf(p, spot.zoom), x = spot.x(p.at), y = spot.y(p.at); return size >= 4.5 && x + size > l && x - size < r && y + size > t && y - size < bottom; });
          // On a phone there is not always room beside the dots.
          if (how === "card" && Number(width) > 800) expect({ area: area.id, dots: dots.map((p) => p.path) }).toEqual({ area: area.id, dots: [] });
          if (how === "card") expect(Math.hypot(sx - from[0], sy - from[1])).toBeGreaterThan(50);
          const wide: Box = [name.box[0] - 8, name.box[1] - 8, name.box[2] + 8, name.box[3] + 8], through = (o: readonly (readonly [number, number])[], [l, t, r, bottom]: Box) => o.some(([x, y]) => x > l && x < r && y > t && y < bottom);
          expect({ width, how, area: area.id, text: name.lines.join(" "), own: through(way, wide), other: all.filter((o) => o.line !== line && through(o.way, name.box)).map((o) => o.line.to.id) }).toEqual({ width, how, area: area.id, text: `${line.pairs} to ${line.to.name}`, own: true, other: [] });
        }
      }
      expect({ width, how, enough: inSight > 15 && told / inSight > (Number(width) < 800 ? 0.3 : 0.7) }).toEqual({ width, how, enough: true });
    }
  });

  test("they take no area's name away: as many areas have theirs as on the same map without lines", () => {
    let areas = 0;
    for (const layout of Object.values(SCREENS)) for (const id of ["a0", "a5", "a12", "a19"]) for (const zoom of [0.5, 0.9, 1.7, 2.4]) {
      const [x, y] = valley.areas.find((a) => a.id === id)!.at, address = `#at=${x.toFixed(4)}%2C${y.toFixed(4)}%2C${zoom}&area=${id}`;
      const told = (map: typeof valley) => { const b = fakeBrowser(map, layout, { address, kept: null }, () => {}); rest(b); return b.painted.shown.names.flatMap((n) => ("area" in n.of ? [`${n.key} ${n.box.map(Math.round)}`] : [])); };
      const names = told(valley);
      expect({ id, zoom, names }).toEqual({ id, zoom, names: told(bald) });
      areas += names.length;
    }
    expect(areas).toBeGreaterThan(200);
  });

  test("a press anywhere on them is a press on that line, whatever page lies under the letters", () => {
    let pressed = 0;
    for (const [layout, by] of [[PHONE, "finger"], [SCREENS[820], "finger"], [layoutOf(1180, 735, true), "finger"], [WIDE, "mouse"]] as const) for (const area of valley.areas) {
      const b = open(layout, area.id), at = project(b.painted.view, layout.rest), all = b.painted.shown.names;
      for (const n of all) if ("line" in n.of) for (let i = 0; i < 8; i++) for (let j = 0; j < 3; j++) {
        const on = underHand(valley.pages, all, at, [n.box[0] + ((i + 0.5) / 8) * (n.box[2] - n.box[0]), n.box[1] + ((j + 0.5) / 3) * (n.box[3] - n.box[1])], by);
        expect({ area: area.id, key: n.key, i, j, on: on === n.of }).toEqual({ area: area.id, key: n.key, i, j, on: true });
        pressed++;
      }
    }
    expect(pressed).toBeGreaterThan(5000);
  });

  test("a place one goes to from the card has its name before them, and after a reload too: no fewer have it than on the same map without lines", () => {
    const has = (b: FakeBrowser, p: MapPlace) => b.painted.shown.names.some((n) => n.key === `place:${p.id}` || n.key === `page:${p.namesake?.path}` || (p.name === p.inArea.name && n.key === `area:${p.inArea.id}`));
    let named = 0;
    for (const { id } of valley.places.filter((p, i) => !p.inArea.single && i % 3 === 0)) {
      const [lined, without] = [valley, bald].map((map) => {
        const place = map.places.find((p) => p.id === id)!, b = fakeBrowser(map, PHONE, { address: "", kept: null }, () => {});
        b.act({ do: "area", id: place.area, from: "map", quiet: true });
        rest(b);
        b.act({ do: "place", id });
        rest(b);
        const then = has(b, place);
        b.reload();
        rest(b);
        return [then, has(b, place)];
      });
      expect({ id, lined: lined!.map((v, i) => v || !without![i]) }).toEqual({ id, lined: [true, true] });
      if (lined![0]) named++;
    }
    expect(named).toBeGreaterThan(24);
  });

  test("a place one presses on the map itself keeps its name too, also in an area that is not the open one", () => {
    let pressed = 0, other = 0;
    for (const area of valley.areas.filter((_, i) => i % 2 === 0)) for (const { of } of open(PHONE, area.id).painted.shown.names) {
      if (!("place" in of)) continue;
      const b = open(PHONE, area.id);
      b.act({ do: "place", id: of.place.id });
      rest(b);
      expect({ area: area.id, place: of.place.id, named: b.painted.shown.names.some((n) => n.key === `place:${of.place.id}` || n.key === `page:${of.place.namesake?.path}`) }).toEqual({ area: area.id, place: of.place.id, named: true });
      pressed++;
      if (of.place.inArea !== area) other++;
    }
    expect([pressed > 20, other > 5]).toEqual([true, true]);
  });

  test("they stay where they are on the land while the map moves, and go before the names of places and pages when it gets narrow", () => {
    let all = 0, stayed = 0, first = 0, later = 0;
    for (const area of valley.areas) {
      const b = open(WIDE, area.id), words = () => b.painted.shown.names.filter((n) => "line" in n.of), was = words(), before = seen(b);
      const kinds = b.painted.shown.names.map(({ of }) => ("area" in of ? 0 : "line" in of ? 1 : 2));
      expect({ area: area.id, kinds }).toEqual({ area: area.id, kinds: kinds.toSorted() });
      b.keeper.press();
      b.keeper.drag(6, 4);
      b.wait(16);
      all += was.length;
      stayed += words().filter((n) => was.some((w) => w.key === n.key)).length;
      expect(moved(before, seen(b))).toEqual([]);
      b.keeper.release();
      // Coming from another area, and to the same view at once: what stood there takes no more than a few of them.
      const c = open(WIDE, valley.areas[(area.index + 9) % valley.areas.length]!.id);
      c.act({ do: "area", id: area.id, from: "map", quiet: true });
      rest(c);
      first += was.length;
      later += c.painted.shown.names.filter((n) => "line" in n.of).length;
    }
    expect(all).toBeGreaterThan(100);
    expect(stayed / all).toBeGreaterThan(0.97);
    expect(later).toBeGreaterThanOrEqual(first - 2);
  });

  test("with nothing open no place comes before the others: each view is as the names' own rules have it", () => {
    for (const area of valley.areas) for (const zoom of [1.2, 1.5, 1.9]) {
      const b = fakeBrowser(valley, PHONE, { address: `#at=${area.at[0].toFixed(4)}%2C${area.at[1].toFixed(4)}%2C${zoom}`, kept: null }, () => {}), { view, numbers, names } = b.painted.shown;
      const own = namesOf({ map: valley, view, frame: PHONE.rest, measure: letters, covered: b.covered(), chosen: null, hits: null, named: [], lines: [], place: null, numbers, moves: false, before: null });
      expect({ area: area.id, zoom, names: names.map((n) => `${n.key} ${n.box}`) }).toEqual({ area: area.id, zoom, names: own.names.map((n) => `${n.key} ${n.box}`) });
    }
  });

  test("with a card on another area, or none, its words are gone at once", () => {
    const b = open(WIDE, "a7"), words = () => b.painted.shown.names.flatMap((n) => ("line" in n.of ? [n.of.line.from.id] : []));
    expect(new Set(words())).toEqual(new Set(["a7"]));
    b.act({ do: "area", id: "a8", from: "map", quiet: true });
    b.wait(16);
    expect(words()).toEqual([]);
    rest(b);
    expect(new Set(words())).toEqual(new Set(["a8"]));
    b.act({ do: "close" });
    b.wait(16);
    expect(words()).toEqual([]);
  });
});
