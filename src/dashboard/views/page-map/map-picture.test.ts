/**
 * What one sees on the map while it moves and when it rests: what each thing one
 * can do may do to the names that stand, and that what moved is always drawn.
 */
import { describe, expect, test } from "bun:test";
import { HUB, LONE } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import { harbourAnswer } from "./map-fixture.ts";
import { answerAreas } from "./map-find.ts";
import { HAND_RESTS_MS } from "./map-keeper.ts";
import { layoutOf } from "./map-layout.ts";
import { mapModel } from "./map-model.ts";
import type { DrawnName } from "./map-names.ts";
import { foundIn } from "./map-state.ts";
import { project } from "./map-view.ts";
import { fakeBrowser, type FakeBrowser } from "./map-walk-fixture.ts";

const map = mapModel(await harbourAnswer());
const WIDE = layoutOf(1440, 851), PHONE = layoutOf(390, 795, true);
const open = (layout = WIDE, address = "") => {
  const b = fakeBrowser(map, layout, { address, kept: null }, true);
  b.wait(1500);
  return b;
};
/** Each name that is drawn, and where its middle is from its own spot on the land. */
const seen = (b: FakeBrowser) => {
  const at = project(b.painted.view, b.keeper.layout().rest);
  return new Map(b.painted.shown!.names.map((n: DrawnName) => {
    const [x, y] = "page" in n.of ? n.of.page.at : "area" in n.of ? n.of.area.at : n.of.place.at;
    return [n.key, [(n.box[0] + n.box[2]) / 2 - at.x([x, y]), (n.box[1] + n.box[3]) / 2 - at.y([x, y])]] as const;
  }));
};
type Seen = ReturnType<typeof seen>;
const moved = (was: Seen, now: Seen) => [...now].filter(([key, [x, y]]) => was.has(key) && Math.hypot(x - was.get(key)![0]!, y - was.get(key)![1]!) > 0.01).map(([key]) => key);
const added = (was: Seen, now: Seen) => [...now.keys()].filter((key) => !was.has(key));
/** What is gone, but for a number that gave way to the area's name. */
const gone = (was: Seen, now: Seen) => [...was.keys()].filter((key) => !now.has(key) && !(key.startsWith("number:") && now.has(key.replace("number", "area"))));

/** The names that went to another spot with nothing near their old one. */
function taken(b: FakeBrowser, was: readonly DrawnName[]): string[] {
  const now = b.painted.shown!.names, after = new Map(now.map((n) => [n.key, n]));
  const near = (n: DrawnName, o: DrawnName) => o.key !== n.key && o.box[0] < n.box[2] + 20 && o.box[2] > n.box[0] - 20 && o.box[1] < n.box[3] + 20 && o.box[3] > n.box[1] - 20;
  return was.filter((n) => {
    const m = after.get(n.key);
    return m && !("page" in n.of) && (m.spot !== n.spot || m.form !== n.form) && !now.some((o) => near(n, o));
  }).map((n) => n.key);
}

/** What moves the map, in steps with a picture after each. */
const MOVES: Record<string, { steps: number; does: (b: FakeBrowser, i: number) => void; ends?: (b: FakeBrowser) => void; zooms?: true }> = {
  "a drag": { steps: 40, does: (b, i) => { if (!i) b.keeper.press(); b.keeper.drag(-7, 2); }, ends: (b) => b.keeper.release() },
  "the arrow keys": { steps: 8, does: (b) => b.keeper.nudge(45, 0) },
  "a glide": { steps: 30, does: (b, i) => void (i || b.keeper.push([1.2, 0.3])) },
  "the wheel": { steps: 25, does: (b) => b.keeper.zoom(1.03, [700, 300]), zooms: true },
  "the wheel outwards": { steps: 14, does: (b) => b.keeper.zoom(0.97, [700, 300]), zooms: true },
  "the zoom button": { steps: 14, does: (b, i) => void (i || b.keeper.zoomTo(1.4)), zooms: true },
  "a flight to an area": { steps: 42, does: (b, i) => void (i || b.act({ do: "area", id: "a3", from: "map", quiet: true })), zooms: true },
  "a flight to a page": { steps: 42, does: (b, i) => void (i || b.act({ do: "page", path: LONE, from: "new:x", near: true })), zooms: true },
  "a flight to the hits": { steps: 42, does: (b, i) => void (i || (b.act({ do: "type", text: "lantern" }), b.wait(345))), zooms: true },
  "a flight to the whole map": { steps: 42, does: (b, i) => void (i || b.act({ do: "whole" })), zooms: true },
};
const FROM = ["#at=0%2C0%2C1.2", "#at=-0.24%2C-0.02%2C1.9", "#at=0.1%2C0.1%2C4"];

describe("while the map moves a name keeps its spot or goes away, and when it rests what stands stays", () => {
  for (const [name, { steps, does, ends, zooms }] of Object.entries(MOVES)) test(name, () => {
    let kept = 0, came = 0;
    for (const layout of [WIDE, PHONE]) for (const address of FROM) {
      const b = open(layout, address);
      let was = seen(b);
      for (let i = 0; i < steps; i++) {
        does(b, i);
        // What was typed has changed the names before the map goes there.
        if (name === "a flight to the hits" && !i) was = seen(b);
        b.wait(16);
        const now = seen(b);
        expect({ address, i, drawn: b.painted.view === b.keeper.camera.view(), rests: b.keeper.rests(), added: added(was, now) }).toEqual({ address, i, drawn: true, rests: false, added: [] });
        // In a zoom a title goes out from its dot as the dot grows, and letters change their size at some limits: on the spot they have.
        if (!zooms) expect({ address, i, moved: moved(was, now) }).toEqual({ address, i, moved: [] });
        was = now;
      }
      ends?.(b);
      let last = b.painted.shown!.names, view = b.painted.view;
      for (let ms = 0; !b.keeper.rests() && ms < 3000; ms += 16) {
        [was, last, view] = [seen(b), b.painted.shown!.names, b.painted.view];
        b.wait(16);
      }
      const now = seen(b);
      // What was found has its title first when the map has come to it, and a name can lose its room to that.
      const found = name === "a flight to the hits";
      expect({ address, rests: b.keeper.rests(), moved: found ? taken(b, last) : moved(was, now), gone: found ? [] : gone(was, now) }).toEqual({ address, rests: true, moved: [], gone: [] });
      // The rest comes a picture after the last step, which has taken away what lost its room.
      expect(b.painted.view).toBe(view);
      if (name === "a flight to the whole map") expect(b.painted.shown!.names).toEqual(open(layout).painted.shown!.names);
      kept += was.size;
      came += added(was, now).length;
      b.wait(1000);
      expect([...seen(b)]).toEqual([...now]);
    }
    // No name of an area is left close by a page.
    expect([kept > 0 || name === "a flight to a page", came > 0]).toEqual([true, true]);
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

    for (let i = 0; i < 20; i++) {
      b.keeper.zoom(1.02, [700, 300]);
      b.wait(HAND_RESTS_MS - 40);
      expect(b.keeper.rests()).toBe(false);
    }
    b.wait(80);
    expect(b.keeper.rests()).toBe(true);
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
      const was = b.painted.shown!.names;
      does(b);
      b.wait(16);
      expect({ name, rests: b.keeper.rests(), taken: taken(b, was) }).toEqual({ name, rests: true, taken: [] });
      if (name === "a card opens") expect(b.painted.shown!.names[0]!.key).toBe(`page:${HUB}`);
      if (name === "a search begins") expect(b.painted.shown!.names.some((n) => "page" in n.of && n.ink === null)).toBe(true);
    }
  });

  test("close by, no name is under the line that says where one is, and with a card open there is no such line", () => {
    const { where: [l, t] } = WIDE;
    let under = 0;
    for (const p of map.pages.slice(0, 60)) {
      const b = open(WIDE, `#at=${p.at.map((v) => v.toFixed(4)).join("%2C")}%2C6`), names = () => b.painted.shown!.names.filter((n) => n.box[0] < l + 340 && n.box[2] > l && n.box[1] < t + 32 && n.box[3] > t);
      expect([b.painted.shown!.where, names().map((n) => n.key)]).toEqual([true, []]);
      b.act({ do: "page", path: p.path, from: "map", quiet: true });
      b.wait(16);
      expect(b.painted.shown!.where).toBe(false);
      under += names().length;
    }
    expect(under).toBeGreaterThan(0);
  });

  test("when the map has come to the hits about as many have their title as when one comes there directly", () => {
    let came = 0, direct = 0;
    for (const layout of [WIDE, PHONE]) for (const word of ["lantern", "the", "harbour"]) for (const area of map.areas) for (const zoom of [1.8, 4]) {
      const titled = (b: FakeBrowser) => b.painted.shown!.names.filter((n) => "page" in n.of && n.ink === null).length, b = open(layout, `#at=${area.at.map((v) => v.toFixed(4)).join("%2C")}%2C${zoom}`);
      b.act({ do: "type", text: word });
      b.wait(1800);
      came += titled(b);
      direct += titled(open(layout, b.steps[b.at]!.address));
    }
    expect([direct > 100, came / direct > 0.95]).toEqual([true, true]);
  });

  test("the area that the answer names has its name when the map has come to the hits, from wherever one began", () => {
    let asked = 0;
    for (const word of ["lantern", "rope", "the", "bread", "harbour", "tide"]) for (const area of map.areas) for (const zoom of [1, 1.8]) {
      const b = open(WIDE, `#at=${area.at.map((v) => v.toFixed(4)).join("%2C")}%2C${zoom}`);
      b.act({ do: "type", text: word });
      const found = foundIn(map, b.keeper.state());
      if (!found) continue;
      b.wait(1500);
      for (const named of answerAreas(found)) {
        asked++;
        expect([word, area.id, zoom, b.painted.shown!.names.some((n) => n.key === `area:${named.id}`)]).toEqual([word, area.id, zoom, true]);
      }
    }
    expect(asked).toBeGreaterThan(20);
  });

  test("what was opened or found has its name when the map has come to it, whatever stands there", () => {
    for (const zoom of [1.2, 1.8, 4]) for (const path of [HUB, LONE]) {
      const b = open(WIDE, here(zoom));
      b.act({ do: "page", path, from: "new:x", near: true });
      b.wait(1500);
      expect(b.painted.shown!.names[0]!.key).toBe(`page:${path}`);
      b.act({ do: "close" });
      b.act({ do: "type", text: "lantern" });
      b.wait(1500);
      expect(b.painted.shown!.names.filter((n) => "page" in n.of && n.ink === null).length).toBeGreaterThan(3);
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
