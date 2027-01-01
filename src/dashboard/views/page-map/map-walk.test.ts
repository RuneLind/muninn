import { describe, expect, test } from "bun:test";
import { TWINS } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import { readAddress, writeAddress } from "./map-address.ts";
import { harbourAnswer } from "./map-fixture.ts";
import { layoutOf } from "./map-layout.ts";
import { mapModel } from "./map-model.ts";
import { isFree, same, type MapEvent, type MapState } from "./map-state.ts";
import { settled, wholeMap } from "./map-view.ts";
import { fakeBrowser, type FakeBrowser } from "./map-walk-fixture.ts";

const map = mapModel(await harbourAnswer());
const SCREENS = { laptop: layoutOf(1440, 851), tablet: layoutOf(820, 1051, true), phone: layoutOf(390, 795, true), side: layoutOf(844, 341, true) };
const WORDS = ["l", "la", "lantern", "quay", "bread", "boats", "nothing at all", "øya", "the", " ", ""];

function dice(seed: number) {
  const rnd = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  return { rnd, one: <T,>(of: readonly T[]): T => of[Math.floor(rnd() * of.length)]! };
}

/** One thing a person does, with the focus where their press puts it. Steps and moves by hand in about equal parts. */
function doOne(b: FakeBrowser, { rnd, one }: ReturnType<typeof dice>, resize: boolean): string {
  const s = b.keeper.state(), press = (key: string, e: MapEvent) => {
    // A press on something that is not there cannot be done.
    if (!b.seen(key)) return `no ${key}`;
    b.focus = key;
    b.act(e);
    return JSON.stringify(e);
  };
  const page = one(map.pages).path, area = one(map.areas).id;
  const does: (() => string)[] = [
    () => press("map", { do: "page", path: page, from: "map", quiet: true }),
    () => press("map", { do: "area", id: area, from: "map", quiet: true }),
    () => press(`new:${page}`, { do: "page", path: page, from: `new:${page}`, near: true }),
    () => press(`areas:${area}`, { do: "area", id: area, from: `areas:${area}` }),
    () => press(`hits:${page}`, { do: "page", path: page, from: `hits:${page}`, near: true }),
    () => press(`card:${page}`, { do: "page", path: page, from: `card:${page}` }),
    () => press("map", { do: "place", id: one(map.places).id }),
    () => press("map", { do: "nearer", spot: one(map.pages).at, at: [rnd() * 390, rnd() * 340] }),
    () => press("card:close", { do: "close" }),
    () => press(b.focus ?? "map", { do: "escape" }),
    () => press("box", { do: "type", text: one(WORDS) }),
    () => press("box", { do: "type", text: s.find + one(["a", "e", "n"]) }),
    () => press("lists", { do: "lists" }),
    () => press("tab:new", { do: "list", list: one(["new", "areas"] as const) }),
    () => press("hits:", { do: "all" }),
    () => press("card:fold", { do: "fold", open: !s.fold }),
    () => press("zoom:whole", { do: "whole" }),
    () => (b.seen("zoom:in") ? (b.focus = "zoom:in", b.keeper.zoomTo(one([1.6, 0.625])), "zoom button") : "no zoom"),
    () => (b.keeper.zoom(one([1.3, 0.7, 3, 0.2]), [rnd() * 390, rnd() * 340]), "wheel"),
    () => (b.keeper.zoom(1, [rnd() * 390, rnd() * 340]), "sideways"),
    () => (b.focus = b.seen("map") ? "map" : b.focus, b.keeper.nudge(...one<[number, number]>([[90, 0], [0, -90]])), "arrow"),
    () => (b.focus = b.seen("map") ? "map" : b.focus, b.keeper.press(), b.wait(one([16, 200])), b.keeper.release(), "press"),
    () => {
      if (b.seen("map")) b.focus = "map";
      b.keeper.press();
      for (let i = 0; i < 4; i++) { b.keeper.drag(rnd() * 80 - 40, rnd() * 80 - 40); b.wait(16); }
      if (rnd() < 0.3) press("zoom:whole", { do: "whole" });
      expect(b.keeper.camera.moving()).toBe(false);
      b.wait(500);
      expect(b.keeper.camera.moving()).toBe(false);
      b.keeper.release();
      if (rnd() < 0.5) b.keeper.push([rnd() * 2 - 1, rnd() * 2 - 1]);
      return "drag";
    },
  ];
  if (resize) does.push(() => (b.resize(one(Object.values(SCREENS))), "size"));
  const did = one(does)();
  b.wait(one([0, 16, 100, 400, 900]));
  return did;
}

/** It has come to rest: nothing flies, and the address is written. */
function rests(b: FakeBrowser): void {
  b.wait(3000);
  const { keeper } = b, { camera } = keeper, s = keeper.state();
  expect([camera.moving(), keeper.tick(b.now())]).toEqual([false, false]);
  // Where it stands is where the state says, and a small move that comes to nothing changes nothing.
  const view = camera.view(), at = s.at === "whole" ? camera.whole() : s.at;
  expect(Math.hypot(view.x - at.x, view.y - at.y) * view.k + Math.abs(view.k / at.k - 1)).toBeLessThan(0.2);
  if (s.at !== "whole") expect({ ...settled(s.at, camera.limits()), ...(isFree(s.at) && { free: true }) }).toEqual(s.at);
  // The whole map in the free room is that, whatever has come and gone over it since.
  if (isFree(s.at)) {
    const { rest } = keeper.layout(), to = settled(wholeMap(map.reach, rest, keeper.room()), camera.limits());
    expect(Math.hypot(view.x - to.x, view.y - to.y) * view.k + Math.abs(view.k / to.k - 1)).toBeLessThan(0.2);
  }
  expect(b.steps[b.at]!.address).toBe(writeAddress(s));
  const { state: read, aim } = readAddress(map, b.steps[b.at]!.address, b.steps[b.at]!.kept);
  expect(aim?.to === "free").toBe(isFree(s.at));
  expect(same({ ...read, at: aim ? s.at : read.at, lists: read.lists && keeper.layout().folded }, s)).toBe(true);
}

const looks = (s: MapState) => ({ open: s.open, find: s.find.trim() ? s.find : "", list: s.list, at: s.at, lists: s.lists, all: s.all, fold: s.fold });

describe.each(Object.entries(SCREENS))("a walk on a %s", (_, layout) => {
  test("the address says it all, Back shows each state again and Forward too, and the focus is never lost", () => {
    for (let seed = 1; seed <= 24; seed++) {
      const b = fakeBrowser(map, layout), d = dice(seed * 7919), way: string[] = [];
      b.focus = "map";
      const left = [looks(b.keeper.state())];
      for (let i = 0; i < 60; i++) {
        const steps = b.at, was = looks(b.keeper.state());
        // What stood there just before the press is what Back has to show.
        b.keeper.flush();
        way.push(doOne(b, d, false));
        expect({ seed, way: way.slice(-3), focus: b.focus !== null && b.seen(b.focus) }).toEqual({ seed, way: way.slice(-3), focus: true });
        expect(b.at - steps).toBeLessThanOrEqual(1);
        if (b.at > steps && way.at(-1) !== "drag") left[steps] = was;
        rests(b);
        left[b.at] = looks(b.keeper.state());
        if (i % 9 === 0) {
          b.reload();
          expect({ seed, i, s: looks(b.keeper.state()) }).toEqual({ seed, i, s: left[b.at]! });
          b.focus = b.seen("map") ? "map" : "lists";
        }
      }
      expect(b.at).toBeGreaterThan(8);
      const last = b.at;
      for (let i = last - 1; i >= 0; i--) {
        b.go(-1);
        expect({ seed, i, s: looks(b.keeper.state()) }).toEqual({ seed, i, s: left[i]! });
        expect({ seed, i, focus: b.focus !== null && b.seen(b.focus) }).toEqual({ seed, i, focus: true });
        rests(b);
      }
      for (let i = 1; i <= last; i++) {
        b.go(1);
        expect({ seed, i, s: looks(b.keeper.state()) }).toEqual({ seed, i, s: left[i]! });
      }
    }
  });
});

test("a window that changes size on the way leaves no lists half open and nothing outside the limits", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const b = fakeBrowser(map, SCREENS.phone), d = dice(seed * 104_729);
    b.focus = "map";
    for (let i = 0; i < 60; i++) {
      doOne(b, d, true);
      const s = b.keeper.state();
      if (!b.keeper.layout().folded) expect(s.lists).toBe(false);
      expect(b.focus !== null && b.seen(b.focus)).toBe(true);
      rests(b);
      if (d.rnd() < 0.2) b.go(-1);
    }
  }
});

test("quick presses with no rest between them: each step is still there", () => {
  const b = fakeBrowser(map, SCREENS.laptop), [one, two] = TWINS;
  b.act({ do: "area", id: "a3", from: "areas:a3" });
  b.wait(30);
  b.act({ do: "page", path: one, from: "map", quiet: true });
  b.wait(30);
  b.act({ do: "page", path: two, from: "map", quiet: true });
  const seen = [looks(b.keeper.state()).open];
  while (b.go(-1)) seen.push(looks(b.keeper.state()).open);
  expect(seen).toEqual([{ page: two }, { page: one }, { area: "a3" }, null]);
});
