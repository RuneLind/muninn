/** What ends or changes a flight, and what the address has when the browser will not write it. */
import { describe, expect, test } from "bun:test";
import { LONE, TWINS } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import { harbourAnswer } from "./map-fixture.ts";
import { layoutOf } from "./map-layout.ts";
import { mapModel } from "./map-model.ts";
import type { MapEvent } from "./map-state.ts";
import { project, UNIT, type View } from "./map-view.ts";
import { fakeBrowser, type FakeBrowser } from "./map-walk-fixture.ts";

const map = mapModel(await harbourAnswer()), wide = layoutOf(1440, 851);
const FLY: Record<string, MapEvent> = {
  area: { do: "area", id: "a3", from: "map", quiet: true },
  place: { do: "place", id: "a0-1" },
  page: { do: "page", path: LONE, from: "new:x", near: true },
};
const view = (b: FakeBrowser): View => b.keeper.camera.view();
const off = (a: View, b: View) => Math.hypot(a.x - b.x, a.y - b.y) * b.k + Math.abs(a.k / b.k - 1) * 100;
const press = (b: FakeBrowser, ms = 0) => { b.keeper.press(); b.wait(ms); b.keeper.release(); };
/** Where the map ends with nothing done on the way. */
const goalOf = (e: MapEvent) => { const b = fakeBrowser(map, wide); b.act(e); b.wait(3000); return view(b); };

describe("what does not move the map does not touch a flight", () => {
  for (const [name, e] of Object.entries(FLY)) test(`the second press of a double one on ${name === "area" ? "an" : "a"} ${name}: one step, and the map ends at the goal`, () => {
    for (const between of [16, 120, 300]) {
      const b = fakeBrowser(map, wide);
      press(b);
      b.act(e);
      b.wait(between);
      press(b, 80);
      b.act(e);
      b.wait(3000);
      expect({ between, steps: b.at, near: off(view(b), goalOf(e)) < 0.2 }).toEqual({ between, steps: 1, near: true });
      b.go(-1);
      expect(b.keeper.camera.place()).toBe("whole");
    }
  });

  test("a press that comes to nothing holds the map still, and it then goes on to its goal and is written so", () => {
    const b = fakeBrowser(map, wide);
    b.act(FLY.page!);
    b.wait(300);
    b.keeper.press();
    const held = view(b);
    b.wait(2000);
    expect([view(b), b.keeper.camera.moving()]).toEqual([held, false]);
    b.keeper.release();
    b.wait(16);
    // From where it was held, not with a jump.
    expect(off(view(b), held)).toBeLessThan(off(goalOf(FLY.page!), held) / 5);
    b.wait(3000);
    expect(off(view(b), goalOf(FLY.page!))).toBeLessThan(0.2);
    b.reload();
    expect(off(view(b), goalOf(FLY.page!))).toBeLessThan(0.2);
  });

  test("a drag ends it, and the address has where it stopped", () => {
    const b = fakeBrowser(map, wide);
    b.act(FLY.page!);
    b.wait(300);
    b.keeper.press();
    const held = view(b);
    b.keeper.drag(6, 0);
    b.keeper.release();
    b.wait(3000);
    expect([(held.x - view(b).x) * held.k, view(b).k / held.k].map((n) => Math.round(n * 100) / 100)).toEqual([6, 1]);
    const stopped = view(b);
    b.reload();
    expect(off(view(b), stopped)).toBeLessThan(0.2);
  });

  test("a wheel or a drag of nothing leaves the whole map whole, the address as it was, and a flight on its way", () => {
    for (const nothing of [(b: FakeBrowser) => b.keeper.zoom(1, [900, 300]), (b: FakeBrowser) => b.keeper.drag(0, 0)]) {
      const b = fakeBrowser(map, wide);
      nothing(b);
      expect([b.keeper.camera.place(), b.keeper.state().at]).toEqual(["whole", "whole"]);
      b.wait(1000);
      expect([b.steps[0]!.address, b.writes]).toEqual(["", 0]);
      b.act({ do: "type", text: "lantern" });
      nothing(b);
      b.wait(400);
      expect(b.keeper.camera.moving()).toBe(true);
      b.act(FLY.page!);
      b.wait(200);
      nothing(b);
      b.wait(3000);
      expect(off(view(b), goalOf(FLY.page!))).toBeLessThan(0.2);
    }
    // At the closest there is no more to zoom.
    const b = fakeBrowser(map, wide, { address: "#at=0.1%2C0.1%2C26", kept: null });
    b.wait(1000);
    const { writes } = b;
    b.keeper.zoom(1.3, [900, 300]);
    b.wait(1000);
    expect(b.writes).toBe(writes);
  });
});

describe("what adds to a flight adds to its goal", () => {
  const zoomed = () => { const b = fakeBrowser(map, wide); for (let i = 0; i < 3; i++) b.keeper.zoomTo(1.4); return b; };
  test("three times + and an arrow at once: three steps of zoom and one move, and the same the other way", () => {
    for (const between of [0, 30, 80, 150]) {
      const plain = zoomed(), b = zoomed();
      plain.wait(3000);
      b.wait(between);
      b.keeper.nudge(-90, 0);
      b.wait(3000);
      const [a, c] = [view(plain), view(b)];
      expect({ between, zoom: Math.round((c.k / a.k) * 1000), move: Math.round((c.x - a.x) * c.k), up: Math.abs(Math.round((c.y - a.y) * c.k)) }).toEqual({ between, zoom: 1000, move: 90, up: 0 });
      expect(c.k / b.keeper.camera.whole().k).toBeCloseTo(1.4 ** 3, 3);
      expect(b.steps[0]!.address).toContain("at=");
    }
    const first = fakeBrowser(map, wide), { k, x } = view(first);
    first.keeper.nudge(-90, 0);
    expect((view(first).x - x) * k).toBeCloseTo(90, 1);
    for (let i = 0; i < 3; i++) first.keeper.zoomTo(1.4);
    first.wait(3000);
    expect(view(first).k / k).toBeCloseTo(1.4 ** 3, 3);
  });
  test("an arrow held down does not hold the zoom back", () => {
    const b = zoomed();
    for (let i = 0; i < 12; i++) { b.keeper.nudge(-9, 0); b.wait(33); }
    expect(b.keeper.camera.moving()).toBe(false);
    expect(view(b).k / b.keeper.camera.whole().k).toBeCloseTo(1.4 ** 3, 3);
  });
});

describe("what points at something in the picture counts from what one sees", () => {
  const at: [number, number] = [900, 300];
  const DO: Record<string, [number, (b: FakeBrowser) => void]> = {
    "«nearer»": [2.6, (b) => b.act({ do: "nearer", spot: project(view(b), wide.rest).spot(...at), at })],
    "a double click on nothing": [2, (b) => b.keeper.zoomTo(2, at)],
  };
  for (const [name, [by, does]] of Object.entries(DO)) test(`${name} during a flight outwards goes in, and the spot stays under the hand`, () => {
    for (const ms of [100, 200, 300]) {
      const b = fakeBrowser(map, wide, { address: "#at=0.1%2C0.1%2C8", kept: null });
      b.act({ do: "whole" });
      b.wait(ms);
      press(b, 60);
      const seen = view(b), spot = project(seen, wide.rest).spot(...at);
      does(b);
      b.wait(3000);
      const now = project(view(b), wide.rest);
      expect({ ms, by: Math.round((view(b).k / seen.k) * 100) / 100, off: Math.round(Math.hypot(now.x(spot) - at[0], now.y(spot) - at[1])) }).toEqual({ ms, by, off: 0 });
    }
  });
});

describe("a press on nothing", () => {
  test("closes the card, but one that held a flight does no more than that: the card stays and the map goes on to it", () => {
    for (const rested of [0, 2000]) {
      const b = fakeBrowser(map, wide);
      b.act(FLY.area!);
      b.wait(300);
      press(b, rested);
      b.keeper.beside();
      b.wait(3000);
      expect([b.keeper.state().open, off(view(b), goalOf(FLY.area!)) < 0.2, b.at]).toEqual([{ area: "a3" }, true, 1]);
      press(b, rested);
      b.keeper.beside();
      expect([b.keeper.state().open, b.at]).toEqual([null, 2]);
      b.wait(1000);
      const { writes } = b;
      b.keeper.beside();
      b.wait(1000);
      expect([b.at, b.writes]).toEqual([2, writes]);
    }
  });
});

describe("a flight to where the map already stands", () => {
  const AGAIN: Record<string, [MapEvent[], (b: FakeBrowser) => void]> = {
    whole: [[], (b) => b.act({ do: "whole" })], "whole with a card": [[FLY.area!, { do: "whole" }], (b) => b.act({ do: "whole" })],
    area: [[FLY.area!], (b) => b.act(FLY.area!)], place: [[FLY.area!, FLY.place!], (b) => b.act(FLY.place!)], page: [[FLY.page!], (b) => b.act(FLY.page!)],
    hits: [[{ do: "type", text: "lantern" }], (b) => { b.act({ do: "type", text: "lantern" }); b.wait(360); }],
  };
  for (const [name, [first, again]] of Object.entries(AGAIN)) test(`is none: ${name}`, () => {
    const b = fakeBrowser(map, wide, { address: "", kept: null }, () => {});
    for (const e of first) { b.act(e); b.wait(3000); }
    const { view, shown } = b.painted, sent = b.keeper.sent();
    again(b);
    expect([b.keeper.camera.moving(), b.keeper.rests(), b.keeper.sent()]).toEqual([false, true, sent]);
    b.wait(1000);
    // The same picture, with all of its names.
    expect([b.painted.view, b.painted.rests, b.painted.shown.names.map((n) => n.key)]).toEqual([view, true, shown.names.map((n) => n.key)]);
  });
  test("is none for a zoom at the closest, also where a drag has left the map between two rounded places", () => {
    const b = fakeBrowser(map, wide, { address: "#at=0.1%2C0.1%2C26", kept: null });
    b.keeper.drag(3.3, 1.7);
    b.wait(1000);
    b.keeper.zoomTo(1.6);
    expect(b.keeper.camera.moving()).toBe(false);
    b.wait(1000);
    expect(b.keeper.rests()).toBe(true);
  });
  test("but a little way off it flies, and with less motion it is there at once; each counts as sent there", () => {
    const b = fakeBrowser(map, wide);
    b.act(FLY.area!);
    b.wait(3000);
    for (const calm of [false, true]) {
      b.calm = calm;
      b.keeper.drag(8, 0);
      const sent = b.keeper.sent();
      b.act(FLY.area!);
      expect({ calm, flies: b.keeper.camera.moving(), sent: b.keeper.sent() - sent }).toEqual({ calm, flies: !calm, sent: 1 });
      b.wait(calm ? 16 : 3000);
      expect(off(view(b), goalOf(FLY.area!))).toBeLessThan(0.2);
    }
  });
  test("and one that is on its way goes on when its goal is asked for again", () => {
    const b = fakeBrowser(map, wide);
    b.act(FLY.area!);
    b.wait(500);
    b.act(FLY.area!);
    b.wait(210);
    expect([b.keeper.camera.moving(), off(view(b), goalOf(FLY.area!)) < 0.2]).toEqual([false, true]);
  });
  test("so a press on nothing closes the card whenever nothing moves, and not when it holds a flight", () => {
    const card = () => { const b = fakeBrowser(map, wide); b.act(FLY.area!); b.wait(3000); return b; };
    const states: Record<string, [(b: FakeBrowser) => void, boolean]> = {
      still: [() => {}, true], flying: [(b) => { b.act({ do: "whole" }); b.wait(150); }, false],
      "sent to where it stands": [(b) => { b.act(FLY.area!); b.wait(150); }, true], "whole twice": [(b) => { b.act({ do: "whole" }); b.wait(3000); b.act({ do: "whole" }); b.wait(150); }, true],
      gliding: [(b) => { b.keeper.press(); b.keeper.drag(20, 0); b.keeper.release(); b.keeper.push([1, 0]); b.wait(50); }, true],
      "just turned the wheel": [(b) => b.keeper.zoom(1.3, [700, 400]), true], "just pressed +": [(b) => { b.keeper.zoomTo(1.6); b.wait(100); }, false], "pressed + a moment ago": [(b) => { b.keeper.zoomTo(1.6); b.wait(300); }, true],
      "less motion": [(b) => { b.calm = true; b.act({ do: "whole" }); b.wait(16); }, true],
    };
    for (const [name, [before, closes]] of Object.entries(states)) {
      const b = card();
      before(b);
      press(b, 60);
      b.keeper.beside();
      expect({ name, closed: b.keeper.state().open === null }).toEqual({ name, closed: closes });
      b.wait(2000);
      expect({ name, rests: b.keeper.rests() }).toEqual({ name, rests: true });
    }
  });
});

describe("a finger that is down", () => {
  test("and a second one: the flight that waits goes on from where it was held, with no jump", () => {
    const b = fakeBrowser(map, wide);
    b.act(FLY.page!);
    b.wait(250);
    b.keeper.press();
    const held = view(b);
    b.wait(400);
    b.keeper.press();
    b.wait(400);
    b.keeper.release();
    b.wait(16);
    expect([view(b) === held, off(view(b), held) < off(goalOf(FLY.page!), held) / 5]).toEqual([false, true]);
    b.wait(3000);
    expect(off(view(b), goalOf(FLY.page!))).toBeLessThan(0.2);
  });
  test("holds back the flight to the hits, and the address", () => {
    const b = fakeBrowser(map, wide);
    b.keeper.press();
    b.keeper.drag(20, 0);
    b.act({ do: "type", text: "lantern" });
    const { writes } = b, held = view(b);
    b.wait(2000);
    expect([view(b), b.writes, b.keeper.camera.moving()]).toEqual([held, writes, false]);
    b.keeper.release();
    b.wait(16);
    expect(b.keeper.camera.moving()).toBe(true);
    b.wait(3000);
    expect(b.writes).toBeGreaterThan(writes);
  });
});

test("no address is written while the hand drags, and a flight that waits gives way to what one opens meanwhile", () => {
  const b = fakeBrowser(map, wide);
  b.keeper.press();
  b.keeper.drag(20, 0);
  b.wait(2000);
  expect(b.writes).toBe(0);
  b.keeper.release();
  b.wait(500);
  expect(b.writes).toBe(1);
  b.act(FLY.page!);
  b.wait(200);
  b.keeper.press();
  const held = view(b);
  b.act(FLY.area!);
  b.keeper.release();
  b.wait(3000);
  expect(off(view(b), held)).toBeLessThan(0.2);
});

describe("less motion", () => {
  test("is respected by flights, by the zoom buttons and by the glide", () => {
    const b = fakeBrowser(map, wide);
    b.calm = true;
    b.act(FLY.page!);
    expect([b.keeper.camera.moving(), off(view(b), goalOf(FLY.page!)) < 0.2]).toEqual([false, true]);
    b.keeper.zoomTo(1.4);
    expect([b.keeper.camera.moving(), Math.round(view(b).k / UNIT * 10)]).toEqual([false, 42]);
    b.keeper.push([1, 0]);
    expect(b.keeper.camera.moving()).toBe(false);
  });
});

test("a push glides on, slower and slower, and a press stops it", () => {
  const b = fakeBrowser(map, wide, { address: "#at=0%2C0%2C4", kept: null }), ways: number[] = [];
  b.keeper.push([1, 0]);
  for (let i = 0; i < 6; i++) { const { x, k } = view(b); b.wait(96); ways.push((x - view(b).x) * k); }
  for (let i = 1; i < ways.length; i++) expect(ways[i]!).toBeLessThan(ways[i - 1]! * 0.8);
  expect(ways[0]).toBeGreaterThan(40);
  b.wait(3000);
  expect(b.keeper.camera.moving()).toBe(false);
  // A picture that comes late does not throw the map far.
  b.keeper.push([1, 0]);
  const { x, k } = view(b);
  b.keeper.tick(b.now() + 5000);
  expect((x - view(b).x) * k).toBeLessThan(41);
  press(b);
  const at = view(b);
  b.wait(500);
  expect(view(b)).toEqual(at);
});

describe("when the browser refuses to write the address", () => {
  test("what one does still happens, and each step is there when it can be written again", () => {
    const b = fakeBrowser(map, wide), [one, two] = TWINS;
    b.refuses = true;
    b.act({ do: "area", id: "a3", from: "map", quiet: true });
    b.wait(900);
    b.act({ do: "page", path: one, from: "map", quiet: true });
    b.keeper.zoom(1.3, [700, 400]);
    b.act({ do: "page", path: two, from: "map", quiet: true });
    expect(b.page()?.path).toBe(two);
    b.wait(4000);
    expect(b.steps).toHaveLength(1);
    const { writes } = b;
    b.refuses = false;
    b.wait(4000);
    expect(b.at).toBe(3);
    // Asking again has not heaped them up.
    expect(b.writes - writes).toBeLessThan(3);
    const open = [b.keeper.state().open];
    while (b.go(-1)) open.push(b.keeper.state().open);
    expect(open).toEqual([{ page: two }, { page: one }, { area: "a3" }, null]);
    // And nothing is left over from it.
    b.wait(1000);
    expect([b.at, b.steps.length]).toEqual([0, 4]);
  });

  test("Back takes away what was never written, and leaving the page does not break", () => {
    const b = fakeBrowser(map, wide);
    b.act({ do: "area", id: "a3", from: "map", quiet: true });
    b.wait(2000);
    b.refuses = true;
    b.act({ do: "page", path: LONE, from: "map", quiet: true });
    b.keeper.flush();
    b.refuses = false;
    b.go(-1);
    b.keeper.drag(20, 0);
    b.wait(4000);
    expect([b.keeper.state().open, b.at, b.steps.length]).toEqual([null, 0, 2]);
  });

  test("the whole map asked for again and again writes nothing new", () => {
    const b = fakeBrowser(map, wide);
    for (let i = 0; i < 120; i++) { b.act({ do: "whole" }); b.wait(33); }
    expect(b.writes).toBeLessThan(2);
  });
});
