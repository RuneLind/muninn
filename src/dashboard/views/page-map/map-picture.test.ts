/**
 * What one sees on the map while it moves and when it rests: what each thing one
 * can do may do to the names that stand, and that what moved is always drawn.
 */
import { describe, expect, test } from "bun:test";
import { HUB, LONE } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import { crowdedAnswer, harbourAnswer } from "./map-fixture.ts";
import { answerAreas } from "./map-find.ts";
import { HAND_RESTS_MS } from "./map-keeper.ts";
import { layoutOf, middleOf, type Layout } from "./map-layout.ts";
import { underHand } from "./map-hand.ts";
import { mapModel, type Box, type MapPlace } from "./map-model.ts";
import type { DrawnName } from "./map-names.ts";
import { onLine } from "./map-lines.ts";
import { asGood } from "./map-rest.ts";
import { createPictures, type Shown } from "./map-picture.ts";
import { areaOf, foundIn } from "./map-state.ts";
import { project, radiusOf, UNIT, type Projection } from "./map-view.ts";
import { fakeBrowser, letters, type FakeBrowser } from "./map-walk-fixture.ts";

const map = mapModel(await harbourAnswer());
const WIDE = layoutOf(1440, 851), PHONE = layoutOf(390, 795, true);
const open = (layout = WIDE, address = "") => {
  const b = fakeBrowser(map, layout, { address, kept: null }, () => {});
  b.wait(1500);
  return b;
};
/** Each name that is drawn, and where its middle is from its own spot on the land. */
const seen = (b: FakeBrowser) => {
  const at = project(b.painted.view, b.keeper.layout().rest);
  return new Map(b.painted.shown.names.map((n: DrawnName) => {
    const [x, y] = "page" in n.of ? n.of.page.at : "area" in n.of ? n.of.area.at : "line" in n.of ? n.anchor! : n.of.place.at;
    return [n.key, [(n.box[0] + n.box[2]) / 2 - at.x([x, y]), (n.box[1] + n.box[3]) / 2 - at.y([x, y])]] as const;
  }));
};
type Seen = ReturnType<typeof seen>;
const moved = (was: Seen, now: Seen) => [...now].filter(([key, [x, y]]) => was.has(key) && Math.hypot(x - was.get(key)![0]!, y - was.get(key)![1]!) > 0.01).map(([key]) => key);
const added = (was: Seen, now: Seen) => [...now.keys()].filter((key) => !was.has(key));
/** What is gone, but for a number that gave way to the area's name. */
const gone = (was: Seen, now: Seen) => [...was.keys()].filter((key) => !now.has(key) && !(key.startsWith("number:") && now.has(key.replace("number", "area"))));

/** The names that went to another spot with nothing near their old one: no name and no panel. */
function taken(b: FakeBrowser, was: readonly DrawnName[]): string[] {
  const now = b.painted.shown.names, after = new Map(now.map((n) => [n.key, n]));
  const near = (n: DrawnName, o: { key?: string; box: Box }) => o.key !== n.key && o.box[0] < n.box[2] + 20 && o.box[2] > n.box[0] - 20 && o.box[1] < n.box[3] + 20 && o.box[3] > n.box[1] - 20;
  return was.filter((n) => {
    const m = after.get(n.key);
    return m && !("page" in n.of) && (m.spot !== n.spot || m.form !== n.form) && ![...now, ...b.covered().map((box) => ({ box }))].some((o) => near(n, o));
  }).map((n) => n.key);
}

/**
 * All the ways to come to a rest. Each is done on a map that has not room for
 * every name, at four widths, and every picture on the way is looked at.
 */
const SCREENS = { 390: layoutOf(390, 795, true), 820: layoutOf(820, 1131, true), 1440: WIDE, 1920: layoutOf(1920, 1031) };
/** Its pages link only inside their own area, so the lines are made up: to eight others, near and far. */
const crowd = await crowdedAnswer(), valley = mapModel({ ...crowd, areas: crowd.areas.map((a, i, all) => ({ ...a, joined: [1, 3, 4, 7, 11, 16, 20, 23].map((by, n) => ({ area: all[(i + by) % all.length]!.id, pairs: 900 - n * 110 })) })) }), pageNear = (a: number) => valley.areas[a]!.pages[6]!;
const drag = (b: FakeBrowser, dx: number, dy: number, steps = 7) => {
  b.keeper.press();
  for (let i = 0; i < steps; i++) {
    b.keeper.drag(dx / steps, dy / steps);
    b.wait(16);
  }
  b.keeper.release();
};
const middle = (b: FakeBrowser) => middleOf(b.keeper.room());
const rest = (b: FakeBrowser) => {
  for (let ms = 0; !b.keeper.rests() && ms < 4000; ms += 16) b.wait(16);
  // A search goes to its hits a little later.
  b.wait(16);
};
const wheel = (b: FakeBrowser, by: number, steps: number) => {
  for (let i = 0; i < steps; i++) {
    b.keeper.zoom(by, middle(b));
    b.wait(16);
  }
};
const button = (b: FakeBrowser, by: number, times: number, rests = false) => {
  for (let i = 0; i < times; i++) {
    b.keeper.zoomTo(by);
    b.wait(48);
    if (rests) rest(b);
  }
};
/** The button «−». */
const FAR = 1 / 1.6;
const FROM = ["#at=0%2C0%2C1.2", "#at=-0.24%2C-0.02%2C1.9", "#at=0.1%2C0.1%2C4"];
const WAYS: Record<string, { from?: number[]; does: (b: FakeBrowser, dice: () => number) => void }> = {
  "1. the first picture": { from: [0.5, 0.9, 1.4, 2, 2.6, 4], does: () => {} },
  "2. a drag": { does: (b) => drag(b, -170, 60) },
  "2. a long drag, with a rest on the way": { does: (b) => { for (const dx of [-240, -240, 150]) { drag(b, dx, -90); rest(b); } } },
  "2. a drag that would leave an area with neither": { from: [1.1], does: (b) => { const out = () => { for (let i = 0; i < 3; i++) { b.keeper.zoom(0.8, [410, 565]); b.wait(16); } rest(b); }; out(); for (const [dx, dy] of [[27, 129], [-245, -109]] as const) { drag(b, dx, dy, 5); rest(b); } out(); drag(b, 170, 24, 5); } },
  "2. a drag with a glide, and the arrow keys": { from: [1.3], does: (b) => { drag(b, 120, 40, 3); b.keeper.push([1.2, 0.3]); rest(b); for (let i = 0; i < 3; i++) { b.keeper.nudge(90, 0); b.wait(32); } } },
  "3. one step of the wheel, in and out": { does: (b) => { wheel(b, 1.1, 1); rest(b); wheel(b, 0.9, 1); } },
  "3. the wheel, out to the limit": { from: [1, 1.7], does: (b) => wheel(b, 0.86, 14) },
  "3. the wheel, in from the limit": { from: [0.3], does: (b) => wheel(b, 1.16, 13) },
  "3. the wheel, in a little from far out, with a rest after each step": { from: [0.4], does: (b) => { for (let i = 0; i < 4; i++) { wheel(b, 1.1, 1); rest(b); } } },
  "3. the wheel, out and in again with no rest": { from: [0.9, 1.3], does: (b) => { wheel(b, 0.86, 8); wheel(b, 1 / 0.86, 8); } },
  "3. the button «−», out to the limit": { from: [0.9, 1.8], does: (b) => button(b, FAR, 4) },
  "3. the button «−» with a rest after each, and «+» again": { from: [1.8], does: (b) => { button(b, FAR, 4, true); button(b, 1.6, 4, true); } },
  "3. two fingers that also move the map": { does: (b) => { for (const by of [0.9, 1.1]) { b.keeper.press(); for (let i = 0; i < 8; i++) { b.keeper.zoom(by, [200 + i * 4, 400]); b.keeper.drag(5, 3); b.wait(16); } b.keeper.release(); rest(b); } } },
  "4. zoom and drag mixed, twenty times": { from: [1.1], does: (b, dice) => { for (let i = 0; i < 20; i++) { if (dice() < 0.5) drag(b, dice() * 400 - 200, dice() * 300 - 150, 3); else wheel(b, b.painted.view.k > 2.2 * UNIT ? 0.8 : b.painted.view.k < 0.6 * UNIT || dice() < 0.5 ? 1.22 : 0.82, 3); rest(b); } } },
  "5. a flight to the whole map": { from: [1.3, 4], does: (b) => b.act({ do: "whole" }) },
  "5. a flight to an area": { does: (b) => b.act({ do: "area", id: "a7", from: "map", quiet: true }) },
  "5. a flight to a page": { does: (b) => b.act({ do: "page", path: pageNear(12).path, from: "new:x", near: true }) },
  "5. an area, moved and seen from further out, then the one a line leads to, and closed": { from: [1.3, 4], does: (b) => { b.act({ do: "area", id: "a7", from: "map", quiet: true }); rest(b); drag(b, -160, 50); rest(b); wheel(b, 0.86, 5); rest(b); b.act({ do: "area", id: valley.areas[7]!.lines[1]!.to.id, from: "map", quiet: true }); b.wait(200); drag(b, 40, 40, 3); rest(b); b.act({ do: "whole" }); rest(b); b.act({ do: "close" }); } },
  "6. a search that opens, goes to its hits, changes and closes": { from: [1.3], does: (b) => { for (const text of ["saddle", "saddle 3", "bridges", ""]) { b.act({ do: "type", text }); b.wait(400); rest(b); } } },
  "7. a card that opens, gets another size and closes": { from: [0.8, 1.7], does: (b) => { b.act({ do: "page", path: pageNear(9).path, from: "map", quiet: true }); rest(b); b.cardHigh = 640; b.wait(16); b.cardHigh = 400; b.act({ do: "close" }); } },
  "8. the lists, and so no list of numbers": { does: (b) => { for (let i = 0; i < 2; i++) { b.act({ do: "lists" }); rest(b); drag(b, 60, 40, 2); rest(b); } } },
  "9. another window, a turned phone and back": { does: (b) => { const was = b.keeper.layout(), { w, h } = was.rest; for (const to of [layoutOf(h, w, was.coarse), layoutOf(w * 0.9, h * 0.94, was.coarse), was]) { b.resize(to); b.wait(16); rest(b); } } },
  "10. past the limits for places, titles and the near view": { from: [1.3], does: (b) => { for (const by of [1.15, 1.45, 1.35, 1 / 1.1, 1.1, 1 / 1.4, 1 / 1.5, 1 / 1.1]) { wheel(b, by, 1); rest(b); } } },
  "11. less motion": { does: (b) => { b.calm = true; b.act({ do: "area", id: "a7", from: "map", quiet: true }); rest(b); button(b, FAR, 3); rest(b); b.act({ do: "whole" }); } },
  "11. less motion, turned on in a flight": { does: (b) => { b.act({ do: "area", id: "a20", from: "map", quiet: true }); b.wait(100); b.calm = true; button(b, FAR, 2); } },
  "12. a hidden tab shown again": { does: (b) => { wheel(b, 0.86, 5); b.calm = true; b.act({ do: "area", id: "a7", from: "map", quiet: true }); b.sleep(4000); b.calm = false; rest(b); b.act({ do: "whole" }); b.wait(100); b.sleep(4000); } },
};

/** The areas whose middle is well in sight with neither name nor number. */
function bare(at: Projection, { rest: f }: Layout, covered: readonly Box[], { names, numbers }: Shown): string[] {
  const told = new Set(names.flatMap((n) => ("area" in n.of ? [n.of.area] : []))), over = numbers ? [...covered, numbers.box] : covered;
  return at.zoom >= 2.7 ? [] : valley.areas.filter((a) => {
    const x = at.x(a.at), y = at.y(a.at);
    return !told.has(a) && x > f.left + 45 && x < f.w - 50 && y > 50 && y < f.h - 50 && !over.some((b) => x > b[0] - 45 && x < b[2] + 45 && y > b[1] - 45 && y < b[3] + 45);
  }).map((a) => a.id);
}
const named = ({ names }: Shown) => names.filter((n) => "area" in n.of && n.number === undefined).length;
const spots = ({ names }: Shown) => names.map((n) => `${n.key} ${n.box.map((v) => v.toFixed(2))}`);
const crosses = (a: Box, b: Box) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

describe("while the map moves nothing comes and nothing jumps, and when it rests it is as good as the same view come to directly", () => {
  for (const [name, { from = [0.9, 1.7], does }] of Object.entries(WAYS)) test(name, () => {
    const faults: string[] = [], seed = { n: 11 }, dice = () => (seed.n = (seed.n * 16_807) % 2_147_483_647) / 2_147_483_647;
    let rests = 0, moving = 0, asked = 0, shown = 0;
    for (const [width, layout] of Object.entries(SCREENS)) for (const [i, zoom] of from.entries()) {
      const area = valley.areas[(i * 5 + 3) % 26]!, say = (what: string, of: readonly string[]) => void (of.length && faults.push(`${width} from ${zoom}, picture ${rests + moving}: ${what} ${of.join(", ")}`));
      // After a change of zoom since the last rest it has about as many names of areas too.
      let zoomed = true, stood: number | null = null, opened = "";
      let b: FakeBrowser | null = null;
      b = fakeBrowser(valley, layout, { address: `#at=${area.at.map((v) => v.toFixed(4)).join("%2C")}%2C${zoom}`, kept: null }, (now, was) => {
        // The first picture is looked at when it is drawn again.
        if (!b) return;
        const { keeper } = b, { names, numbers } = now.shown;
        const at = project(now.view, keeper.layout().rest), covered = b.covered(), old = new Map(was?.shown.names.map((n) => [n.key, n])), state = keeper.state();
        const jumped = names.filter((n) => { const o = old.get(n.key); return o && (o.spot !== n.spot || o.form !== n.form || o.push !== n.push || String(o.anchor) !== String(n.anchor)); }).map((n) => n.key);
        zoomed ||= stood === null || Math.abs(now.view.k / stood - 1) > 0.002;
        say("under a panel:", names.filter((n) => covered.some((c) => crosses(c, n.box)) || (numbers && names.some((m) => m.number !== undefined) && crosses(numbers.box, n.box))).map((n) => n.key));
        if (at.zoom >= 2.7 && !state.find) say("names of areas close by:", names.filter((n) => "area" in n.of).map((n) => n.key));
        say("both name and number:", names.filter((n) => n.number !== undefined && names.some((m) => m.key === n.key.replace("number", "area"))).map((n) => n.key));
        say("words of a line that is not drawn:", names.filter((n) => "line" in n.of && !areaOf(valley, state)?.lines.includes(n.of.line)).map((n) => n.key));
        say("on each other:", names.flatMap((n, j) => names.slice(j + 1).filter((m) => crosses(n.box, m.box)).map((m) => `${n.key} and ${m.key}`)));
        if (!now.rests) {
          moving++;
          say("came:", names.filter((n) => !old.has(n.key)).map((n) => n.key));
          return say("jumped:", jumped);
        }
        rests++;
        const direct = createPictures(valley, keeper, letters).next(covered), [here, there] = [now.shown, direct].map((s) => bare(at, keeper.layout(), covered, s)) as [string[], string[]];
        if (here.length > there.length) say(`neither name nor number (${there.length} directly):`, here);
        if (zoomed && named(now.shown) < named(direct) - 1) say("names of areas:", [`${named(now.shown)}, and ${named(direct)} directly`]);
        asked += named(direct);
        shown += named(now.shown);
        // After a drag alone, and at the end of the way to the whole map, what stands stays.
        const open = JSON.stringify([state.open, state.find, state.lists, keeper.layout(), covered]);
        if (open === opened && !zoomed && !name.endsWith("with neither")) say("moved after a drag:", jumped);
        if (state.at === "whole" && !state.open && !state.find) expect(spots(now.shown)).toEqual(spots(direct));
        // The line that says where one is, and no step that had no picture of its own.
        expect([now.shown.where, was!.rests || was!.view === now.view || name.startsWith("12.")]).toEqual([direct.where, true]);
        if (name.endsWith("to the whole map")) say("moved at the end:", jumped);
        opened = open;
        [zoomed, stood] = [false, now.view.k];
      });
      b.redraw();
      does(b, dice);
      rest(b);
      // 13. The same rest drawn again.
      const last = spots(b.painted.shown);
      b.redraw();
      expect(spots(b.painted.shown)).toEqual(last);
    }
    expect(faults).toEqual([]);
    expect([rests > 7, asked > 40, shown / asked > 0.95, moving > 0 || /^(1|7|8|9|11)\. /.test(name)]).toEqual([true, true, true, true]);
  });

  test("after a drag straight up, down or to a side each name that stood is at the same spot of its land, and what is missing comes", () => {
    let come = 0;
    for (const [dx, dy] of [[0, -150], [0, 150], [150, 0]] as const) {
      const b = open(WIDE, FROM[1]);
      drag(b, dx, dy);
      const was = seen(b);
      rest(b);
      expect([dx, dy, was.size > 5, moved(was, seen(b))]).toEqual([dx, dy, true, []]);
      come += added(was, seen(b)).length;
    }
    expect(come).toBeGreaterThan(0);
  });

  test("away and back to the very same view with the button down all the time: all the names are there again", () => {
    const b = fakeBrowser(valley, WIDE, { address: "#at=0%2C0%2C1.2", kept: null }, () => {});
    b.wait(500);
    const { view, shown } = b.painted, was = spots(shown);
    b.keeper.press();
    for (const dx of [-256, -256, 256, 256]) {
      b.keeper.drag(dx, 0);
      b.wait(16);
    }
    // Some of them went on the way, and the hand that lies still brings none back.
    expect([b.painted.view, b.painted.shown.names.length < was.length - 3]).toEqual([view, true]);
    b.keeper.release();
    rest(b);
    expect(spots(b.painted.shown)).toEqual(was);
  });

  test("a button that is down and a hand that is still add nothing, and the steps of a wheel are one movement", () => {
    const b = open(WIDE, FROM[2]);
    b.keeper.press();
    for (let i = 0; i < 60; i++) b.keeper.drag(5, 0);
    b.wait(16);
    const was = seen(b);
    b.wait(2000);
    expect([...seen(b)]).toEqual([...was]);
    b.keeper.release();
    b.wait(32);
    expect(added(was, seen(b)).length).toBeGreaterThan(0);

    b.keeper.push([1, 0]);
    expect(b.keeper.rests()).toBe(false);
    b.wait(2000);

    // In a flight that waits under the hand there is nothing to draw.
    b.act({ do: "area", id: "a3", from: "map", quiet: true });
    b.wait(300);
    expect(b.keeper.tick(b.now() + 16)).toBe(true);
    b.keeper.press();
    expect(b.keeper.tick(b.now() + 32)).toBe(false);
    b.keeper.release();
    b.wait(1500);

    for (let i = 0; i < 20; i++) {
      b.keeper.zoom(1.02, [700, 300]);
      b.wait(HAND_RESTS_MS - 40);
      expect(b.keeper.rests()).toBe(false);
    }
    b.wait(80);
    expect(b.keeper.rests()).toBe(true);
  });
});

describe("the words of the lines", () => {
  const bald = mapModel({ ...valley.answer, areas: valley.answer.areas.map((a) => ({ ...a, joined: [] })) });
  const STANDS = [["card", (b: FakeBrowser) => b], ["dragged", (b: FakeBrowser) => (drag(b, -150, 60), b)], ["further out", (b: FakeBrowser) => (wheel(b, 0.86, 4), b)]] as const;
  /** Each line of the open area with its way over the screen and its words, if it has them. */
  const lines = (b: FakeBrowser) => {
    const at = project(b.painted.view, b.keeper.layout().rest), area = areaOf(valley, b.keeper.state())!;
    return area.lines.map((line) => {
      const [from, to] = [line.from.at, line.to.at].map((s): [number, number] => [at.x(s), at.y(s)]) as [[number, number], [number, number]];
      return { line, from, way: Array.from({ length: 2001 }, (_, i) => onLine(from, to, i / 2000)), name: b.painted.shown.names.find((n) => "line" in n.of && n.of.line === line) };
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
      for (const area of valley.areas.filter((_, i) => i % 2 === 0)) {
        const b = does(open(layout, area.id));
        rest(b);
        const all = lines(b), { w, h } = b.keeper.layout().rest, covered = b.covered();
        for (const { line, from, way, name } of all) {
          const free = way.filter(([x, y]) => Math.hypot(x - from[0], y - from[1]) > 50 && x > 60 && x < w - 60 && y > 30 && y < h - 30 && !covered.some((c) => x > c[0] - 60 && x < c[2] + 60 && y > c[1] - 20 && y < c[3] + 20));
          if (free.length > 200) inSight++;
          if (!name) continue;
          if (free.length > 200) told++;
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
    for (const [layout, by] of [[PHONE, "finger"], [SCREENS[820], "finger"], [WIDE, "mouse"]] as const) for (const area of valley.areas) {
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
    for (const { id } of valley.places.filter((p, i) => !p.inArea.single && i % 2 === 0)) {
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
    expect(named).toBeGreaterThan(35);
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

describe("when something opens or closes at rest, a name finds another spot only when its own was taken", () => {
  const at = map.byPath.get(HUB)!.at, here = (zoom: number) => `#at=${at.map((v) => v.toFixed(4)).join("%2C")}%2C${zoom}`;
  const DO: Record<string, (b: FakeBrowser) => void> = {
    "a card opens": (b) => b.act({ do: "page", path: HUB, from: "map", quiet: true }),
    "a card closes": (b) => b.act({ do: "close" }),
    "a search begins": (b) => b.act({ do: "type", text: "lantern" }),
    "a search is cleared": (b) => b.act({ do: "type", text: "" }),
    "the window gets smaller": (b) => b.resize(layoutOf(1400, 830)),
  };
  for (const zoom of [1.2, 1.8, 4]) test(`at zoom ${zoom}`, () => {
    const b = open(WIDE, here(zoom));
    for (const [name, does] of Object.entries(DO)) {
      const was = b.painted.shown.names;
      does(b);
      b.wait(16);
      expect({ name, rests: b.keeper.rests(), taken: taken(b, was) }).toEqual({ name, rests: true, taken: [] });
      if (name === "a card opens") expect(b.painted.shown.names[0]!.key).toBe(`page:${HUB}`);
      if (name === "a search begins") expect(b.painted.shown.names.some((n) => "page" in n.of && n.ink === null)).toBe(true);
    }
  });

  test("where a card lies as the one before, the page one goes on to has its name first", () => {
    const b = open(PHONE, here(4)), next = map.pages.find((p) => p.path !== HUB && Math.hypot(p.at[0] - at[0], p.at[1] - at[1]) < 0.06)!;
    for (const path of [HUB, next.path]) {
      b.act({ do: "page", path, from: "map", quiet: true });
      b.wait(1000);
      expect(b.painted.shown.names[0]!.key).toBe(`page:${path}`);
    }
  });

  test("what stands stays after a zoom too, when it is as good as what one comes to directly", () => {
    const b = open(WIDE, FROM[0]);
    let moves = 0;
    drag(b, 200, 90);
    b.wait(400);
    for (const by of [1.05, 1.05, 0.95, 0.95]) {
      b.keeper.zoom(by, [700, 300]);
      b.wait(16);
      const was = new Map(b.painted.shown.names.map((n) => [n.key, n]));
      b.wait(400);
      const direct = new Map(createPictures(map, b.keeper, letters).next(b.covered()).names.map((n) => [n.key, n]));
      for (const n of b.painted.shown.names) {
        expect([n.key, was.get(n.key)?.spot ?? n.spot]).toEqual([n.key, n.spot]);
        if (direct.get(n.key) && direct.get(n.key)!.spot !== n.spot) moves++;
      }
    }
    expect(moves).toBeGreaterThan(0);
    const laid = (bare: number, named: number) => ({ bare, named });
    expect([[laid(0, 9), laid(0, 10), true], [laid(0, 8), laid(0, 10), true], [laid(0, 8), laid(0, 10), false], [laid(1, 12), laid(0, 10), false], [laid(1, 10), laid(1, 10), true], [laid(0, 12), laid(1, 10), true]].map(([a, d, zoomed]) => asGood(a as never, d as never, zoomed as boolean))).toEqual([true, false, true, false, true, true]);
  });

  test("when the map has gone out and in again it has about as many names of areas as directly, though the zoom is the same", () => {
    const a = valley.areas[18]!, b = fakeBrowser(valley, PHONE, { address: `#at=${a.at[0].toFixed(4)}%2C${a.at[1].toFixed(4)}%2C0.8`, kept: null }, () => {});
    for (const by of [0.8, 0.8, 1.25, 1.25]) {
      b.keeper.zoom(by, [285, 397.5]);
      b.wait(16);
      b.keeper.press();
      for (const ms of [16, 100]) {
        b.keeper.drag(30, 0);
        b.wait(ms);
      }
      b.keeper.release();
    }
    b.wait(300);
    const named = (s: Shown) => s.names.filter((n) => "area" in n.of && n.number === undefined).length;
    expect(named(b.painted.shown)).toBeGreaterThanOrEqual(named(createPictures(valley, b.keeper, letters).next(b.covered())) - 1);
  });

  test("while the map goes out the line that says where one is stays a little past its limit, and at rest the areas have their names", () => {
    const b = open(WIDE, "#at=0%2C0%2C2.75"), areas = () => b.painted.shown.names.filter((n) => "area" in n.of).length;
    b.keeper.zoom(0.96, [700, 400]);
    b.wait(16);
    expect([b.painted.shown.where, areas()]).toEqual([true, 0]);
    b.wait(400);
    expect([b.painted.shown.where, areas() > 0]).toEqual([false, true]);
  });

  test("close by, no name is under the line that says where one is, and with a card open there is no such line", () => {
    const { where: [l, t] } = WIDE;
    let under = 0;
    for (const p of map.pages.slice(0, 60)) {
      const b = open(WIDE, `#at=${p.at.map((v) => v.toFixed(4)).join("%2C")}%2C6`), names = () => b.painted.shown.names.filter((n) => n.box[0] < l + 340 && n.box[2] > l && n.box[1] < t + 32 && n.box[3] > t);
      expect([b.painted.shown.where, names().map((n) => n.key)]).toEqual([true, []]);
      b.act({ do: "page", path: p.path, from: "map", quiet: true });
      b.wait(16);
      expect(b.painted.shown.where).toBe(false);
      under += names().length;
    }
    expect(under).toBeGreaterThan(0);
  });

  test("when the map has come to the hits about as many have their title as when one comes there directly", () => {
    let came = 0, direct = 0;
    for (const layout of [WIDE, PHONE]) for (const word of ["lantern", "the", "harbour"]) for (const area of map.areas.slice(0, 3)) for (const zoom of [1.8, 4]) {
      const titled = (b: FakeBrowser) => b.painted.shown.names.filter((n) => "page" in n.of && n.ink === null).length, b = open(layout, `#at=${area.at.map((v) => v.toFixed(4)).join("%2C")}%2C${zoom}`);
      b.act({ do: "type", text: word });
      b.wait(1800);
      came += titled(b);
      direct += titled(open(layout, b.steps[b.at]!.address));
    }
    expect([direct > 50, came / direct > 0.95]).toEqual([true, true]);
  });

  test("the area that the answer names has its name when the map has come to the hits, from wherever one began", () => {
    let asked = 0;
    for (const word of ["lantern", "rope", "the", "bread", "harbour", "tide"]) for (const area of map.areas.slice(0, 3)) for (const zoom of [1, 1.8]) {
      const b = open(WIDE, `#at=${area.at.map((v) => v.toFixed(4)).join("%2C")}%2C${zoom}`);
      b.act({ do: "type", text: word });
      const found = foundIn(map, b.keeper.state());
      if (!found) continue;
      b.wait(1500);
      for (const named of answerAreas(found)) {
        asked++;
        expect([word, area.id, zoom, b.painted.shown.names.some((n) => n.key === `area:${named.id}`)]).toEqual([word, area.id, zoom, true]);
      }
    }
    expect(asked).toBeGreaterThan(8);
  });

  test("what was opened or found has its name when the map has come to it, whatever stands there", () => {
    for (const zoom of [1.2, 1.8, 4]) for (const path of [HUB, LONE]) {
      const b = open(WIDE, here(zoom));
      b.act({ do: "page", path, from: "new:x", near: true });
      b.wait(1500);
      expect(b.painted.shown.names[0]!.key).toBe(`page:${path}`);
      b.act({ do: "close" });
      b.act({ do: "type", text: "lantern" });
      b.wait(1500);
      expect(b.painted.shown.names.filter((n) => "page" in n.of && n.ink === null).length).toBeGreaterThan(3);
    }
  });
});

describe("what moved is drawn", () => {
  const DO: Record<string, (b: FakeBrowser) => void> = {
    "a search": (b) => b.act({ do: "type", text: "lantern" }),
    "a page": (b) => b.act({ do: "page", path: LONE, from: "new:x", near: true }),
    "the zoom button": (b) => b.keeper.zoomTo(1.4),
    "an arrow key": (b) => b.keeper.nudge(90, 0),
    "the wheel": (b) => b.keeper.zoom(1.3, [700, 300]),
    "a push": (b) => b.keeper.push([1, 0]),
    "the whole map": (b) => b.act({ do: "whole" }),
    "another size": (b) => b.resize(PHONE),
  };
  for (const [name, does] of Object.entries(DO)) test(`${name}, with less motion, with a hidden tab and without either`, () => {
    for (const how of ["motion", "calm", "hidden"] as const) {
      const b = open(WIDE, FROM[1]), from = b.keeper.camera.view();
      b.calm = how !== "motion";
      does(b);
      // Nobody draws a hidden tab: one picture comes when it is shown again.
      how === "hidden" ? b.sleep(5000) : b.wait(3000);
      expect({ how, drawn: b.painted.view === b.keeper.camera.view(), moved: b.keeper.camera.view() !== from }).toEqual({ how, drawn: true, moved: name !== "a push" || how === "motion" });
    }
  });

  test("Back and Forward", () => {
    for (const calm of [false, true]) {
      const b = open();
      b.calm = calm;
      b.act({ do: "page", path: LONE, from: "new:x", near: true });
      b.wait(1500);
      for (const by of [-1, 1]) {
        b.go(by);
        b.wait(16);
        expect(b.painted.view).toBe(b.keeper.camera.view());
      }
    }
  });
});
