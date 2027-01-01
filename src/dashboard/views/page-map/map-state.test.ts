import { describe, expect, test } from "bun:test";
import { HUB, LONE, TWINS } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import { readAddress, writeAddress } from "./map-address.ts";
import { harbourAnswer } from "./map-fixture.ts";
import { focusAfter } from "./map-focus.ts";
import { layoutOf, middleOf } from "./map-layout.ts";
import { mapModel } from "./map-model.ts";
import { cardShown, foundIn, isFree, next, same, START, type MapEvent, type MapState } from "./map-state.ts";
import { project, UNIT, wholeMap } from "./map-view.ts";
import { fakeBrowser } from "./map-walk-fixture.ts";
import { hitsHtml } from "./map-lists.ts";

const map = mapModel(await harbourAnswer());
const wide = layoutOf(1440, 851), phone = layoutOf(390, 795, true);

/** The kinds of state there are, each with what is open and the search. */
const KINDS: Record<string, MapState> = {
  nothing: START,
  page: { ...START, open: { page: LONE }, from: "new:x" },
  area: { ...START, open: { area: "a3" }, from: "areas:a3", fold: true },
  search: { ...START, find: "lantern", all: true },
  "search and card": { ...START, find: "lantern", open: { page: LONE }, from: "hits:x" },
  "phone with lists": { ...START, lists: true },
};
const EVENTS: Record<string, MapEvent> = {
  page: { do: "page", path: HUB, from: "map", quiet: true },
  area: { do: "area", id: "a5", from: "map", quiet: true },
  place: { do: "place", id: "a0-1" },
  nearer: { do: "nearer", spot: [0, 0], at: [100, 100] },
  close: { do: "close" },
  escape: { do: "escape" },
  type: { do: "type", text: "quay" },
  clear: { do: "type", text: "" },
  lists: { do: "lists" },
  list: { do: "list", list: "areas" },
  all: { do: "all" },
  whole: { do: "whole" },
  stands: { do: "stands", at: { x: 0, y: 0, k: 800 } },
  size: { do: "size" },
};
/** What follows, in a word: what is open and searched, `step` for Back, and where the map goes. */
const told = (kind: string, event: string) => {
  const folded = kind.startsWith("phone"), was = KINDS[kind]!, o = next(map, folded, was, EVENTS[event]!), s = o.state;
  return [
    s.open ? ("page" in s.open ? (s.open.page === LONE ? "card" : "new card") : s.open.area === "a3" ? "card" : "new card") : "",
    s.find && (s.find === was.find ? "search" : "new search"), s.lists ? "lists" : "", s.list === "areas" ? "areas" : "",
    o.step && !same(was, { ...s, at: o.aim ? { x: 9, y: 9, k: 9 } : s.at }) ? "step" : "", o.aim ? `to ${o.aim.to}` : "", o.later ? "waits" : "",
  ].filter(Boolean).join(", ");
};

test("each thing one can do, in each kind of state", () => {
  const rows = Object.keys(EVENTS).map((e) => [e, ...Object.keys(KINDS).map((k) => told(k, e))]);
  expect(rows).toEqual([
    //          nothing                     page                              area                              search                              search and card                     phone with lists
    ["page",    "new card, step, to page",  "new card, step, to page",        "new card, step, to page",        "new card, search, step, to page",  "new card, search, step, to page",  "new card, step, to page"],
    ["area",    "new card, step, to box",   "new card, step, to box",         "new card, step, to box",         "new card, step, to box",           "new card, step, to box",           "new card, step, to box"],
    ["place",   "step, to box",             "card, step, to box",             "card, step, to box",             "search, step, to box",             "card, search, step, to box",       "lists, step, to box"],
    ["nearer",  "step, to spot",            "card, step, to spot",            "card, step, to spot",            "search, step, to spot",            "card, search, step, to spot",      "lists, step, to spot"],
    ["close",   "",                         "step",                           "step",                           "search",                           "search, step",                     "lists"],
    ["escape",  "",                         "step",                           "step",                           "step",                             "search, step",                     "step"],
    ["type",    "new search, step, waits",  "new search, step, waits",        "new search, step, waits",        "new search, waits",                "new search, step, waits",          "new search, step, waits"],
    ["clear",   "",                         "card",                           "card",                           "step",                             "card, step",                       "lists"],
    ["lists",   "",                         "card",                           "card",                           "search",                           "card, search",                     "step"],
    ["list",    "areas",                    "card, areas",                    "card, areas",                    "search, areas",                    "card, search, areas",              "lists, areas"],
    ["all",     "",                         "card",                           "card",                           "search",                           "card, search",                     "lists"],
    ["whole",   "step, to whole",           "card, step, to free",            "card, step, to free",            "search, step, to free",            "card, search, step, to free",      "lists, step, to whole"],
    ["stands",  "",                         "card",                           "card",                           "search",                           "card, search",                     "lists"],
    ["size",    "",                         "card",                           "card",                           "search",                           "card, search",                     "lists"],
  ]);
});

test("what is not on the map changes nothing", () => {
  for (const e of [{ do: "page", path: "gone.md", from: "map" }, { do: "area", id: "gone", from: "map" }, { do: "place", id: "gone" }] as MapEvent[]) expect(next(map, false, KINDS.page!, e)).toMatchObject({ state: KINDS.page!, step: false, aim: null });
});

test("an area's own row and number close it again, and a press on its name does not", () => {
  for (const [from, open] of [["areas:a3", null], ["numbers:a3", null], ["map", { area: "a3" }]] as const) expect(next(map, false, KINDS.area!, { do: "area", id: "a3", from }).state.open).toEqual(open);
});

test("on a phone the lists take the place of what was found, and what is found that of the lists", () => {
  expect(next(map, true, KINDS.search!, { do: "lists" }).state).toMatchObject({ lists: true, find: "", all: false });
  expect(next(map, true, { ...KINDS.page!, lists: true }, { do: "type", text: "quay" }).state).toMatchObject({ lists: false, open: null });
  // The card is under the open lists, and there again when they close.
  const over = next(map, true, KINDS.page!, { do: "lists" }).state;
  expect([cardShown(over, true), cardShown(next(map, true, over, { do: "escape" }).state, true)]).toEqual([false, true]);
  // A wide window has no such lists.
  expect(next(map, false, { ...START, lists: true }, { do: "size" }).state.lists).toBe(false);
});

test("a card opened from a card remembers what opened the first", () => {
  const s = next(map, false, KINDS.page!, { do: "page", path: HUB, from: `card:${HUB}` });
  expect(s.state.from).toBe("new:x");
  expect(next(map, false, s.state, { do: "close" }).back).toBe("new:x");
});

describe("the keeper", () => {
  test("a card on the whole map is there after a reload and after Back, and the map has not moved", () => {
    const b = fakeBrowser(map, wide), page = map.pages.find((p) => p.inArea.id === "a0")!;
    b.act({ do: "page", path: page.path, from: "map", quiet: true });
    b.wait(2000);
    expect(b.keeper.camera.place()).toBe("whole");
    expect(b.steps[b.at]!.address).toContain("at=whole");
    b.reload();
    expect([b.page()?.path, b.keeper.camera.view()]).toEqual([page.path, b.keeper.camera.whole()]);
    b.act({ do: "area", id: "a3", from: "map" });
    b.wait(2000);
    b.go(-1);
    expect([b.page()?.path, b.keeper.camera.place()]).toEqual([page.path, "whole"]);
  });

  test("a link with no place flies close, also for an area and a search", () => {
    for (const [address, least] of [[`#page=${encodeURIComponent(LONE)}`, 2.99], ["#area=a4", 1.5], ["#find=lone+buoy", 3.3]] as const) {
      const b = fakeBrowser(map, wide, { address, kept: null });
      expect(b.keeper.camera.moving()).toBe(true);
      b.wait(2000);
      expect(b.keeper.camera.view().k / UNIT).toBeGreaterThan(least);
      expect(b.steps[0]!.address).toContain("at=");
      expect(b.steps).toHaveLength(1);
    }
  });

  test("what is gone from the map is said once and taken out of the address", () => {
    for (const [address, lost] of [["#page=gone.md", "page"], ["#at=0.1%2C0.1%2C2&area=gone", "area"]] as const) {
      const b = fakeBrowser(map, wide, { address, kept: null });
      expect(b.keeper.state()).toMatchObject({ open: null, lost });
      expect(b.steps[0]!.address).not.toContain("gone");
      b.keeper.drag(5, 5);
      b.resize(phone);
      expect(b.keeper.state().lost).toBe(lost);
      b.act({ do: "list", list: "areas" });
      expect(b.keeper.state().lost).toBeNull();
    }
  });

  /** All hits are in the free room, and fill it one way or the other. */
  const atHits = (b: ReturnType<typeof fakeBrowser>, spots: readonly (readonly [number, number])[]) => {
    const at = project(b.keeper.camera.view(), b.keeper.layout().rest), r = b.keeper.room(), xs = spots.map((s) => at.x([...s])), ys = spots.map((s) => at.y([...s]));
    const [l, right, t, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return { inside: l >= r.left && right <= r.w - r.right && t >= r.top && bottom <= r.h - r.bottom, middle: Math.abs(l + right - r.left - r.w + r.right) < 3 && Math.abs(t + bottom - r.top - r.h + r.bottom) < 3 };
  };
  const SIDE = layoutOf(844, 341, true), spotsOf = (find: string) => { const f = foundIn(map, { find })!; return (f.pages.length ? f.pages : f.areas).map((p) => p.at); };
  test("a window that turns with a search open has the hits in its middle again, also after a reload and when it turns back", () => {
    for (const find of ["lantern", "lone buoy", "old town hall"]) for (const [from, to] of [[SIDE, phone], [phone, SIDE], [wide, layoutOf(390, 461, true)]] as const) {
      const b = fakeBrowser(map, from), steps = () => b.at;
      b.act({ do: "type", text: find });
      b.wait(2000);
      expect({ find, ...atHits(b, spotsOf(find)) }).toEqual({ find, inside: true, middle: true });
      const first = b.keeper.camera.place(), before = steps();
      b.reload();
      for (const layout of [to, from]) {
        b.resize(layout);
        b.wait(2000);
        expect({ find, ...atHits(b, spotsOf(find)) }).toEqual({ find, inside: true, middle: true });
      }
      expect([b.keeper.camera.place(), steps()]).toEqual([first, before]);
    }
  });
  test("and stays where one has put it", () => {
    const others: Record<string, (b: ReturnType<typeof fakeBrowser>) => void> = {
      drag: (b) => b.keeper.drag(9, 0), wheel: (b) => b.keeper.zoom(1.2, [300, 200]), arrow: (b) => b.keeper.nudge(9, 0), "zoom button": (b) => b.keeper.zoomTo(1.6),
      place: (b) => b.act({ do: "place", id: "a0-1" }), nearer: (b) => b.act({ do: "nearer", spot: [0, 0], at: [300, 200] }),
      "a card": (b) => { b.act({ do: "page", path: LONE, from: "new:x", near: true }); b.wait(2000); b.act({ do: "close" }); }, "an area": (b) => { b.act({ do: "area", id: "a3", from: "map" }); b.wait(2000); b.act({ do: "close" }); },
      cleared: (b) => b.act({ do: "type", text: "" }),
    };
    for (const [name, other] of Object.entries(others)) {
      const b = fakeBrowser(map, SIDE);
      b.act({ do: "type", text: "lantern" });
      b.wait(2000);
      other(b);
      b.wait(2000);
      expect({ name, hits: b.keeper.state().hits }).toEqual({ name, hits: false });
      const at = b.keeper.camera.place(), k = at === "whole" ? null : at.k;
      b.resize(phone);
      b.wait(2000);
      const now = b.keeper.camera.place();
      expect({ name, same: k === null ? now === "whole" : now !== "whole" && Math.abs(now.k / k - 1) < 1e-3 }).toEqual({ name, same: true });
    }
  });
  /** How far the map is from the whole map in what is free now, in pixels. */
  const offWhole = (b: ReturnType<typeof fakeBrowser>) => {
    const { rest } = b.keeper.layout(), now = b.keeper.camera.view(), to = wholeMap(map.reach, rest, b.keeper.room());
    return Math.round(Math.hypot(now.x - to.x, now.y - to.y) * to.k + Math.abs(now.k / to.k - 1) * rest.w);
  };
  const WHOLE: Record<string, MapEvent> = { search: { do: "type", text: "lantern" }, page: { do: "page", path: LONE, from: "map" }, area: { do: "area", id: "a3", from: "map" } };
  const wholeWith = (over: MapEvent, from = phone) => { const b = fakeBrowser(map, from); b.act(over); b.wait(2000); b.act({ do: "whole" }); b.wait(2000); return b; };
  test("«Whole map» with a search or a card is whole in what is free: turned and back, after a reload, by its address, and when it closes", () => {
    for (const [name, over] of Object.entries(WHOLE)) for (const [from, to] of [[phone, SIDE], [SIDE, phone], [wide, phone], [layoutOf(820, 1051, true), SIDE]] as const) {
      const b = wholeWith(over, from), all = [offWhole(b)], steps = b.at;
      for (const layout of [to, from, to]) { b.resize(layout); b.wait(2000); all.push(offWhole(b)); }
      b.reload();
      all.push(offWhole(b));
      const link = fakeBrowser(map, from, { address: b.steps[b.at]!.address, kept: null });
      all.push(offWhole(link));
      b.resize(from);
      b.wait(2000);
      b.act(name === "search" ? { do: "type", text: "" } : { do: "close" });
      b.wait(2000);
      all.push(offWhole(b));
      b.resize(to);
      b.wait(2000);
      all.push(offWhole(b));
      expect({ name, all, steps: b.at - steps, at: b.keeper.camera.place() }).toEqual({ name, all: all.map(() => 0), steps: 1, at: "whole" });
      b.go(-1);
      expect(offWhole(b)).toBe(0);
    }
  });
  test("a drag, a zoom or another page ends that, and the address has where the map stands", () => {
    const others: Record<string, (b: ReturnType<typeof fakeBrowser>) => void> = {
      drag: (b) => b.keeper.drag(9, 0), wheel: (b) => b.keeper.zoom(1.2, [300, 400]), arrow: (b) => b.keeper.nudge(9, 0), "zoom button": (b) => b.keeper.zoomTo(1.6),
      "a page in sight": (b) => b.act({ do: "page", path: HUB, from: "map", quiet: true }), "a step back": (b) => void b.go(-1),
    };
    for (const over of Object.values(WHOLE)) for (const [name, other] of Object.entries(others)) {
      const b = wholeWith(over);
      expect(b.steps[b.at]!.address).toContain("at=free");
      other(b);
      b.wait(2000);
      const { x, y, k } = b.keeper.camera.view(), { address } = b.steps[b.at]!;
      expect({ name, at: /at=[-\d]/.test(address) }).toEqual({ name, at: true });
      b.reload();
      const again = b.keeper.camera.view();
      expect(Math.hypot(again.x - x, again.y - y) * k).toBeLessThan(0.2);
    }
    // Closed with the keys while a finger holds the map, which then stays.
    const held = wholeWith(WHOLE.page!), was = held.keeper.camera.view();
    held.keeper.press();
    held.act({ do: "escape" });
    held.keeper.release();
    held.wait(2000);
    expect([held.keeper.camera.view().x, held.steps[held.at]!.address.includes("at=free")]).toEqual([was.x, false]);
    // The lists of a phone lie over the card, and it is there again after them.
    const under = wholeWith(WHOLE.page!);
    for (let i = 0; i < 2; i++) { under.act({ do: "lists" }); under.wait(2000); expect(offWhole(under)).toBe(0); }
    // Words that mean it with nothing over the map are the plain whole map.
    const b = fakeBrowser(map, phone, { address: "#at=free&page=gone.md", kept: null });
    expect([b.keeper.camera.place(), b.steps[0]!.address]).toEqual(["whole", ""]);
  });
  test("turned under a finger it waits, and turned while the typing rests it goes once", () => {
    const b = fakeBrowser(map, SIDE);
    b.act({ do: "type", text: "lantern" });
    b.wait(2000);
    b.keeper.press();
    b.resize(phone);
    b.wait(1000);
    expect(b.keeper.camera.moving()).toBe(false);
    b.keeper.release();
    b.wait(2000);
    expect(atHits(b, spotsOf("lantern"))).toEqual({ inside: true, middle: true });
    const c = fakeBrowser(map, SIDE);
    c.act({ do: "type", text: "lone buoy" });
    c.wait(2000);
    c.act({ do: "type", text: "lantern" });
    c.wait(100);
    c.resize(phone);
    c.wait(100);
    expect(c.keeper.camera.moving()).toBe(false);
    c.wait(2000);
    expect(atHits(c, spotsOf("lantern"))).toEqual({ inside: true, middle: true });
    // The lists of a phone take the place of the search.
    c.act({ do: "lists" });
    expect(c.keeper.state().hits).toBe(false);
  });
  test("a link with a search goes where the typing goes, also for words that only an area has", () => {
    for (const find of ["lantern", "lone buoy", "old town hall"]) {
      const typed = fakeBrowser(map, wide), link = fakeBrowser(map, wide, { address: `#find=${encodeURIComponent(find)}`, kept: null });
      typed.act({ do: "type", text: find });
      for (const b of [typed, link]) b.wait(2000);
      expect({ find, at: link.keeper.camera.place() }).toEqual({ find, at: typed.keeper.camera.place() });
      expect(link.keeper.camera.place()).not.toBe("whole");
      link.resize(phone);
      link.wait(2000);
      expect({ find, ...atHits(link, spotsOf(find)) }).toEqual({ find, inside: true, middle: true });
    }
    // «Old town hall» is found in an area's name alone.
    expect(foundIn(map, { find: "old town hall" })!.pages).toHaveLength(0);
  });

  test("the map goes to the hits when the typing rests, and not when one does something else first", () => {
    const typed = () => { const b = fakeBrowser(map, wide); b.act({ do: "type", text: "lantern" }); b.wait(100); return b; };
    const b = typed();
    b.wait(200);
    expect(b.keeper.camera.moving()).toBe(false);
    b.wait(100);
    expect(b.keeper.camera.moving()).toBe(true);
    const others: Record<string, (b: ReturnType<typeof typed>) => void> = {
      wheel: (b) => b.keeper.zoom(1.1, [700, 400]), arrow: (b) => b.keeper.nudge(9, 0), page: (b) => b.act({ do: "page", path: map.pages[3]!.path, from: "map", quiet: true }),
      list: (b) => b.act({ do: "list", list: "areas" }), back: (b) => void b.go(-1),
    };
    for (const [name, other] of Object.entries(others)) {
      const b = typed();
      other(b);
      const at = b.keeper.camera.place();
      b.wait(2000);
      expect({ name, at: b.keeper.camera.place() }).toEqual({ name, at });
    }
  });

  test("a press on nothing while the typing rests changes nothing: the map goes when the hand is up", () => {
    const b = fakeBrowser(map, wide), plain = fakeBrowser(map, wide);
    for (const one of [b, plain]) { one.act({ do: "type", text: "lantern" }); one.wait(100); }
    b.keeper.press();
    b.wait(1000);
    expect([b.keeper.camera.moving(), b.keeper.camera.place()]).toEqual([false, "whole"]);
    b.keeper.release();
    b.keeper.beside();
    for (const one of [b, plain]) one.wait(2000);
    expect(b.keeper.camera.place()).toEqual(plain.keeper.camera.place());
  });

  /** What each picture had, one for each time the map had moved. */
  const views = (b: ReturnType<typeof fakeBrowser>, ms: number) => { const seen = new Set([b.keeper.camera.view()]); for (let t = 0; t < ms; t += 16) { b.wait(16); seen.add(b.keeper.camera.view()); } return seen.size - 1; };
  const LOW = layoutOf(820, 1051, true);
  for (const [name, layout] of Object.entries({ phone, side: SIDE, tablet: LOW, wide })) test(`after «Whole map» the map stands still while one types, and follows when the typing rests, as one flight: ${name}`, () => {
    for (const [first, over] of Object.entries(WHOLE)) for (const word of ["lantern", "zqxwzqxw"]) {
      const b = wholeWith(over, layout), from = b.keeper.camera.view(), at = { layout: name, first, word };
      for (let i = 1; i <= word.length; i++) {
        b.act({ do: "type", text: word.slice(0, i) });
        b.wait(300);
        expect({ ...at, i, still: b.keeper.camera.view() === from, moving: b.keeper.camera.moving() }).toEqual({ ...at, i, still: true, moving: false });
      }
      // One flight, or none: it is not under way again when it has come.
      b.wait(60);
      const flies = b.keeper.camera.moving();
      views(b, 800);
      expect({ ...at, more: views(b, 2000), rests: b.keeper.rests() }).toEqual({ ...at, more: 0, rests: true });
      if (word === "lantern") expect({ ...at, flies, ...atHits(b, spotsOf(word)) }).toEqual({ ...at, flies: true, inside: true, middle: true });
      else expect({ ...at, off: offWhole(b), hits: b.keeper.state().hits, address: b.steps[b.at]!.address.includes("at=free") }).toEqual({ ...at, off: 0, hits: false, address: true });
    }
  });
  test("what one does before the typing rests, and the whole map is whole in what is then free, or where one has put it", () => {
    const others: Record<string, [(b: ReturnType<typeof fakeBrowser>) => void, "whole" | "moved"]> = {
      clear: [(b) => b.act({ do: "type", text: "" }), "whole"], lists: [(b) => b.act({ do: "lists" }), "whole"], "a tab": [(b) => b.act({ do: "list", list: "areas" }), "whole"], whole: [(b) => b.act({ do: "whole" }), "whole"],
      "a press on nothing": [(b) => { b.keeper.press(); b.wait(80); b.keeper.release(); b.keeper.beside(); }, "whole"], "a turn": [(b) => b.resize(SIDE), "whole"], "a reload": [(b) => b.reload(), "whole"],
      drag: [(b) => { b.keeper.press(); b.keeper.drag(40, 0); b.keeper.release(); }, "moved"], zoom: [(b) => b.keeper.zoomTo(1.6), "moved"], wheel: [(b) => b.keeper.zoom(1.3, [200, 300]), "moved"],
    };
    for (const [name, [other, ends]] of Object.entries(others)) for (const calm of [false, true]) {
      const b = wholeWith(WHOLE.search!);
      b.calm = calm;
      b.act({ do: "type", text: "lanternzq" });
      b.wait(100);
      other(b);
      b.wait(3000);
      const { address } = b.steps[b.at]!;
      expect({ name, calm, ends: isFree(b.keeper.camera.place()) || b.keeper.camera.place() === "whole" ? "whole" : "moved", address: /at=[-\d]/.test(address), rests: b.keeper.rests() }).toEqual({ name, calm, ends, address: ends === "moved", rests: true });
      if (ends === "whole") expect({ name, calm, off: offWhole(b) }).toEqual({ name, calm, off: 0 });
      b.go(-1);
      b.wait(1000);
      if (b.keeper.camera.place() === "whole" || isFree(b.keeper.camera.place())) expect({ name, calm, back: offWhole(b) }).toEqual({ name, calm, back: 0 });
    }
  });
  test("clearing the search and closing the card are followed at once, a turn and a reload with no flight", () => {
    for (const [name, over] of Object.entries(WHOLE)) {
      const b = wholeWith(over);
      b.act(name === "search" ? { do: "type", text: "" } : { do: "close" });
      expect({ name, moving: b.keeper.camera.moving() }).toEqual({ name, moving: true });
      const c = wholeWith(over);
      for (const layout of [SIDE, phone]) {
        c.resize(layout);
        expect({ name, moving: c.keeper.camera.moving(), off: offWhole(c), rests: c.keeper.rests() }).toEqual({ name, moving: false, off: 0, rests: true });
      }
      c.reload();
      expect({ name, moving: c.keeper.camera.moving(), off: offWhole(c), views: views(c, 1000) }).toEqual({ name, moving: false, off: 0, views: 0 });
    }
  });

  test("nothing flies under a finger", () => {
    const b = fakeBrowser(map, wide);
    b.keeper.press();
    b.act({ do: "page", path: LONE, from: "new:x", near: true });
    b.keeper.zoomTo(1.6);
    b.keeper.drag(10, 0);
    expect(b.keeper.camera.moving()).toBe(false);
    const { x } = b.keeper.camera.view();
    b.wait(1000);
    expect(b.keeper.camera.view().x).toBe(x);
    expect(b.page()?.path).toBe(LONE);
  });

  test("a flight that is stopped writes where it stopped, and a zoom button during one goes on from its goal", () => {
    const b = fakeBrowser(map, wide);
    b.act({ do: "page", path: LONE, from: "new:x", near: true });
    b.wait(300);
    b.keeper.press();
    b.keeper.drag(5, 0);
    b.keeper.release();
    b.wait(300);
    const stopped = b.keeper.camera.view();
    b.reload();
    const again = b.keeper.camera.view();
    expect(Math.hypot(again.x - stopped.x, again.y - stopped.y) * stopped.k).toBeLessThan(0.2);

    const c = fakeBrowser(map, wide);
    c.act({ do: "page", path: LONE, from: "new:x", near: true });
    c.wait(300);
    c.keeper.zoomTo(1.6);
    c.wait(2000);
    const at = project(c.keeper.camera.view(), wide.rest), [x, y] = middleOf(c.keeper.room()), lone = map.byPath.get(LONE)!.at;
    expect([at.x(lone) - x, at.y(lone) - y].map(Math.round).map(Math.abs)).toEqual([0, 0]);
    expect(at.zoom).toBeCloseTo(4.8, 2);
  });

  test("the whole map with a card or a search is in the room that is left, and else the one it came with", () => {
    for (const layout of [wide, phone]) for (const open of [{ do: "page", path: HUB, from: "map" }, { do: "type", text: "lantern" }] as MapEvent[]) {
      const b = fakeBrowser(map, layout);
      b.act(open);
      b.wait(2000);
      b.act({ do: "whole" });
      b.wait(2000);
      const at = project(b.keeper.camera.view(), layout.rest), r = b.keeper.room(), [l, bottom, right, top] = map.reach;
      expect(at.x([l, 0])).toBeGreaterThanOrEqual(r.left - 1);
      expect(at.x([right, 0])).toBeLessThanOrEqual(r.w - r.right + 1);
      expect(at.y([0, top])).toBeGreaterThanOrEqual(r.top - 1);
      expect(at.y([0, bottom])).toBeLessThanOrEqual(r.h - r.bottom + 1);
      b.act({ do: "escape" });
      b.act({ do: "whole" });
      b.wait(2000);
      expect(b.keeper.camera.view()).toEqual(b.keeper.camera.whole());
    }
  });

  test("turning the phone keeps the open page in sight, and the lists close", () => {
    const b = fakeBrowser(map, phone);
    b.act({ do: "page", path: LONE, from: "new:x", near: true });
    b.wait(2000);
    for (const layout of [layoutOf(844, 341, true), wide, phone]) {
      b.resize(layout);
      b.wait(2000);
      expect(b.keeper.camera.sees(map.byPath.get(LONE)!.at, b.keeper.room())).toBe(true);
    }
    // Also one that stands at the edge of the wide window.
    b.resize(wide);
    b.wait(2000);
    b.act({ do: "page", path: HUB, from: "new:x", near: true });
    b.wait(2000);
    const at = map.byPath.get(HUB)!.at, room = b.keeper.room();
    b.keeper.drag(room.left + 40 - project(b.keeper.camera.view(), wide.rest).x(at), 0);
    expect(project(b.keeper.camera.view(), wide.rest).x(at)).toBeCloseTo(room.left + 40, 0);
    b.resize(phone);
    b.wait(2000);
    expect(b.keeper.camera.sees(at, b.keeper.room())).toBe(true);
    b.act({ do: "lists" });
    b.resize(wide);
    b.resize(phone);
    expect(b.keeper.state().lists).toBe(false);
  });

  test("a step remembers the scroll and the focus of the lists", () => {
    const b = fakeBrowser(map, phone), row = `new:${LONE}`;
    b.act({ do: "lists" });
    b.focus = row;
    b.scroll({ new: 420 });
    b.act({ do: "page", path: LONE, from: row, near: true });
    expect(b.focus).toBe("card");
    b.scroll({ new: 0 });
    b.go(-1);
    b.go(1);
    expect(b.focus).toBe("card");
    b.go(-1);
    expect([b.keeper.state().lists, b.focus, b.steps[b.at]!.kept!.scrolls]).toEqual([true, row, { new: 420 }]);
    b.focus = `read:${LONE}`;
    b.reload();
    expect([b.keeper.state().lists, b.focus]).toEqual([true, `read:${LONE}`]);
  });
});

test("the focus stays, else goes back to what opened it, else to what stands in", () => {
  const seen = (...keys: string[]) => (k: string) => keys.includes(k);
  const none = { go: null, back: null };
  expect(focusAfter({ ...none, had: "box", seen: seen("box", "map") })).toBe("box");
  expect(focusAfter({ ...none, go: "card", had: "box", seen: seen("box", "card") })).toBe("card");
  expect(focusAfter({ had: "card:close", go: null, back: "new:x", seen: seen("new:x", "box", "map") })).toBe("new:x");
  expect(focusAfter({ had: "card:close", go: null, back: "new:x", seen: seen("lists", "box", "map") })).toBe("lists");
  expect(focusAfter({ had: "hits:x", go: null, back: null, seen: seen("box", "map") })).toBe("box");
  expect(focusAfter({ had: "numbers:a", go: null, back: null, seen: seen("box", "map") })).toBe("map");
  expect(focusAfter({ had: "card:x", go: null, back: null, seen: seen("card", "box", "map") })).toBe("card");
  // Nothing on the map had it: it is left where it is.
  expect(focusAfter({ ...none, had: null, back: "map", seen: seen("map") })).toBeNull();
});

describe("the address", () => {
  const back = (s: MapState) => readAddress(map, writeAddress(s), null).state;
  test("there and back, as exact as one can see", () => {
    for (const s of [START, { ...START, at: { x: 0.12345, y: -1.5, k: 2.5 * UNIT }, open: { page: TWINS[0] } }, { ...START, open: { area: "a3" }, list: "areas" }, { ...START, find: "løk & såing #2 100%", at: "whole" }, { ...START, find: "the ferry timetable of a whole winter, by hand" }] as MapState[]) expect(back(s)).toEqual(s);
    expect(writeAddress(START)).toBe("");
    // At the closest zoom a thousandth of the map is ten pixels.
    expect(back({ ...START, at: { x: 0.00004, y: 0, k: 26 * UNIT } }).at).toEqual({ x: 0.00004, y: 0, k: 26 * UNIT });
  });
  test("a broken one is the whole map, and a page wins over an area", () => {
    for (const hash of ["#at=1,2", "#at=,,", "#at=1,2,0", "#at=a,b,c", "#at=1,2,-3", "#%E0%A4%A"]) expect(readAddress(map, hash, null).state.at).toBe("whole");
    expect(readAddress(map, `#page=${LONE}&area=a1`, null).state.open).toEqual({ page: LONE });
  });
  test("a path written with letters in two signs is the same page", () => {
    const path = map.pages.find((p) => p.title.includes("øya"))!.path, odd = mapModel({ ...map.answer, pages: map.answer.pages.map((p) => (p.path === path ? { ...p, path: "sources/r\u00e5.md" } : p)) });
    expect(readAddress(odd, `#page=${encodeURIComponent("sources/ra\u030a.md")}`, null).state.open).toEqual({ page: "sources/r\u00e5.md" });
  });
});

test("one letter is no search", () => expect([foundIn(map, { find: "a" }), foundIn(map, { find: " - - " }), foundIn(map, { find: "bo" }) !== null]).toEqual([null, null, true]));

test("«Show the other N» shows them also when more than thirty areas were found", () => {
  const [area] = map.answer.areas, extra = (n: number) => mapModel({ ...map.answer, areas: [...map.answer.areas, ...Array.from({ length: n }, (_, i) => ({ ...area!, id: `quay${i}`, name: `Quay ${i}`, short: undefined }))] });
  for (const n of [29, 30, 31, 35]) {
    const many = extra(n), s: MapState = { ...START, find: "quay" }, found = foundIn(many, s)!, first = Math.max(0, 30 - n);
    expect([found.areas.length, found.pages.length > 1]).toEqual([n, true]);
    expect(hitsHtml(found, false, new Set()).match(/data-page=/g)?.length ?? 0).toBe(first);
    // The focus goes to the first of those that come.
    const o = next(many, false, s, { do: "all" });
    expect([n, o.state.all, o.go]).toEqual([n, true, `hits:${found.pages[first]!.path}`]);
  }
});

test("a very long search is cut to 200 characters, typed or in a link, and the address and the box have what was looked for", () => {
  const long = Array.from({ length: 5_000 }, (_, i) => `word${i}`).join(" ");
  for (const text of [long, `${"a".repeat(199)}\u{1f6a2} quay`]) {
    const typed = next(map, false, START, { do: "type", text }).state, linked = readAddress(map, `#find=${encodeURIComponent(text)}`, null).state;
    expect([typed.find.length <= 200, typed.find.length > 190, text.startsWith(typed.find), typed.find.isWellFormed()]).toEqual([true, true, true, true]);
    expect(linked.find).toBe(typed.find);
    expect(readAddress(map, writeAddress(typed), null).state.find).toBe(typed.find);
  }
});
