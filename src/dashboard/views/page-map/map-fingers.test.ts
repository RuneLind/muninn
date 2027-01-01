/** What the mouse and the fingers mean, on a page made of nothing but what they meet. */
import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { listenToHands, type Hand } from "./map-fingers.ts";
import type { Press } from "./map-hand.ts";
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";

/** As the page is joined: what lies over the map is in `#map`, and the header is not. */
const PAGE = `<header><a id="header" href="#h">Wiki</a><button id="menu">Menu</button></header><main id="map"><canvas id="canvas"></canvas>
  <section><button id="row">A row</button></section><div><button id="number">1</button></div><div><button id="zoom">+</button></div>
  <aside><button id="close">×</button><a id="link" href="#l">Open</a><details><summary id="fold">All</summary></details><p id="text">Words</p></aside></main>`;
const PANELS = ["close", "link", "fold", "text", "row", "number", "zoom"], OUTSIDE = ["header", "menu"];
type Did = Press["did"];
type Pointer = "mouse" | "touch" | "pen";

function hands(under: (at: MapSpot) => Did) {
  const window = new Window(), { document } = window;
  document.body.innerHTML = PAGE;
  const el = (id: string) => document.getElementById(id)! as unknown as HTMLElement, canvas = el("canvas");
  canvas.setPointerCapture = () => {};
  const did: string[] = [], came: string[] = [];
  let own = true;
  const hand: Hand = {
    press: () => {}, release: () => {}, point: () => {}, push: () => void did.push("push"),
    drag: (x, y) => void did.push(`drag ${x},${y}`), zoom: (f) => void did.push(`zoom ${f.toFixed(2)}`),
    tap: (at) => (did.push(`tap ${at}`), under(at)), twice: () => void did.push("twice"),
  };
  listenToHands(canvas, el("map"), hand, window as unknown as EventTarget);
  document.addEventListener("click", (e) => {
    came.push((e.target as unknown as HTMLElement).id);
    own = !e.defaultPrevented;
    e.preventDefault();
  });
  let now = 1000;
  /** True when nobody took the browser's own doing away. */
  const send = (type: string, more: object, on = canvas) => on.dispatchEvent(Object.defineProperty(Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), { pointerId: 1, buttons: 1, button: 0, detail: 1, ...more }), "timeStamp", { value: now }) as unknown as Event);
  /** Down, over these points, and up at the last. `count`: which click of a double one the browser says it is. */
  const press = (pointerType: Pointer, way: MapSpot[], count = 1) => {
    const at = ([clientX, clientY]: MapSpot) => ({ clientX, clientY, pointerType });
    send("pointerdown", at(way[0]!));
    // The map gets the focus from each press of the mouse.
    if (pointerType === "mouse") expect(send("mousedown", { ...at(way[0]!), detail: count })).toBe(true);
    for (const to of way.slice(1)) send("pointermove", at(to));
    send("pointerup", at(way.at(-1)!));
    if (pointerType === "mouse") send("click", { ...at(way.at(-1)!), detail: count });
  };
  /** A press on something over or beside the map: whether the click comes to it and the browser does its own with it, as to follow a link, and whether it gets the focus. */
  const pressOn = (id: string, by: Pointer, [clientX, clientY]: MapSpot, { hold = 0, count = 1, ends = "click" }: { hold?: number; count?: number; ends?: "click" | "cancel" | "outside" | "right" | "never" } = {}) => {
    const at = { clientX, clientY, pointerType: by, detail: count, ...(ends === "right" && { button: 2, buttons: 2 }) }, on = el(id), before = came.length;
    send("pointerdown", at, on);
    const down = () => send("mousedown", at, on);
    let focus = by === "mouse" ? down() : true;
    now += hold;
    if (ends === "cancel") send("pointercancel", at, on);
    if (ends === "outside") send("click", at, el("map"));
    if (ends === "right") for (const type of ["pointerup", "contextmenu", "auxclick"]) focus = send(type, at, on) && focus;
    if (ends === "click") {
      send("pointerup", at, on);
      if (by !== "mouse") focus = down();
      if (!send("click", at, on) && came.length === before) own = false;
    }
    const click = came.length > before && came.at(-1) === id;
    expect(own || ends !== "click").toBe(click || ends !== "click");
    return { click, focus };
  };
  /** Enter on it: a click with no pointer, here where the first press was. */
  const key = (id: string) => { const before = came.length; send("click", { clientX: 50, clientY: 50, detail: 0 }, el(id)); return came.length > before; };
  return { did, press, send, pressOn, key, wait: (ms: number) => void (now += ms) };
}

const BOTH = { click: true, focus: true }, NONE = { click: false, focus: false };
const BY = ["mouse", "touch", "pen"] as const;
describe("the second half of a double press, on what the first has brought up under the hand", () => {
  test("does nothing on a panel, and outside the map's page each press does what it says", () => {
    for (const by of BY) for (const did of ["opened", "closed", null] as const) for (const id of [...PANELS, ...OUTSIDE]) {
      const h = hands(() => did);
      h.press(by, [[50, 50]]);
      h.wait(90);
      expect({ by, did, id, ...h.pressOn(id, by, [51, 50], { count: 2 }) }).toEqual({ by, did, id, ...(did && PANELS.includes(id) ? NONE : BOTH) });
    }
  });
  test("is one that is soon and near enough", () => {
    for (const [what, by, ms, dx, left] of [
      ["quick", "mouse", 90, 9, true], ["beside", "mouse", 90, 11, false], ["slow", "mouse", 510, 0, true], ["half a second later", "mouse", 530, 0, false],
      ["quick", "touch", 90, 29, true], ["beside", "touch", 90, 31, false], ["slow", "touch", 440, 0, true], ["half a second later", "touch", 460, 0, false],
      ["quick", "pen", 90, 29, true], ["long after", "mouse", 3000, 0, false],
    ] as const) {
      const h = hands(() => "opened");
      h.press(by, [[50, 50]]);
      h.wait(ms);
      expect({ what, by, ...h.pressOn("close", by, [50 + dx, 50], { count: 2 }) }).toEqual({ what, by, ...(left ? NONE : BOTH) });
    }
    // Held so long that it is no double press any more.
    const h = hands(() => "opened");
    h.press("mouse", [[50, 50]]);
    h.wait(300);
    expect(h.pressOn("close", "mouse", [50, 50], { hold: 400, count: 2 }).click).toBe(true);
  });
  test("however it ends, the next press does what it says: at once outside, and on the panels at once in another spot and later in the same", () => {
    for (const by of BY) for (const ends of ["click", "cancel", "outside", "right", "never"] as const) for (const id of [...PANELS, ...OUTSIDE]) {
      const first = () => { const h = hands(() => "opened"); h.press(by, [[50, 50]]); h.wait(90); const half = h.pressOn("close", by, [50, 50], { ends, count: 2 }); return { ...h, half }; };
      // The right button is never a second half.
      expect(first().half.focus).toBe(ends === "right" || (by !== "mouse" && ends !== "click"));
      const at: MapSpot = OUTSIDE.includes(id) ? [50, 50] : [250, 50], soon = first(), later = first(), key = first();
      soon.wait(40);
      later.wait(2000);
      expect({ by, ends, id, soon: soon.pressOn(id, by, at), again: soon.pressOn(id, by, at), later: later.pressOn(id, by, [50, 50]), key: key.key(id) }).toEqual({ by, ends, id, soon: BOTH, again: BOTH, later: BOTH, key: true });
      // And on the map it is a first one.
      const map = first();
      map.wait(400);
      map.press(by, [[50, 50]]);
      expect({ by, ends, taps: map.did }).toEqual({ by, ends, taps: ["tap 50,50", "tap 50,50"] });
    }
  });
  test("only the second is left out: a third at once in the same spot, two quick ones on a panel, and a key between them", () => {
    for (const by of BY) for (const id of PANELS) {
      const h = hands(() => "opened");
      h.press(by, [[50, 50]]);
      h.wait(90);
      h.pressOn(id, by, [50, 50], { count: 2 });
      h.wait(90);
      expect({ by, id, third: h.pressOn(id, by, [50, 50], { count: 3 }), fourth: h.pressOn(id, by, [50, 50], { count: 4 }) }).toEqual({ by, id, third: BOTH, fourth: BOTH });
      h.press(by, [[50, 50]]);
      expect({ by, id, key: h.key(id) }).toEqual({ by, id, key: true });
    }
  });
});
test("a press beside the map between two makes them two", () => {
  for (const by of BY) {
    const h = hands(() => "opened");
    h.press(by, [[50, 50]]);
    h.pressOn("row", by, [200, 50]);
    h.press(by, [[50, 50]], 2);
    expect(h.did).toHaveLength(2);
  }
});
test("two taps are one double tap within 300 ms, and else two", () => {
  for (const [ms, on, beside] of [[260, 1, "twice"], [340, 2, "tap 50,50"]] as const) {
    const [h, n] = [hands(() => "opened"), hands(() => null)];
    for (const one of [h, n]) { one.press("touch", [[50, 50]]); one.wait(ms); one.press("touch", [[50, 50]]); }
    expect([ms, h.did.length, n.did.at(-1)]).toEqual([ms, on, beside]);
  }
});

for (const by of ["mouse", "touch"] as const) {
  test(`a double press by ${by} on something is one press, and on nothing it zooms`, () => {
    const on = hands(() => "opened"), beside = hands(() => null);
    for (const h of [on, beside]) { h.press(by, [[50, 50]]); h.press(by, [[51, 50]], 2); }
    expect(on.did).toEqual(["tap 50,50"]);
    expect(beside.did).toEqual(["tap 50,50", "tap 51,50", "twice"]);
    // One more is still the same press, and on nothing a new one.
    on.press(by, [[50, 50]], 3);
    beside.press(by, [[50, 50]], 3);
    expect([on.did.length, beside.did.at(-1), beside.did.length]).toEqual([1, "tap 50,50", 4]);
  });
}
test("a second press that hits what the first missed opens it", () => {
  for (const first of [null, "closed"] as const) {
    const h = hands(([x]) => (x > 60 ? "opened" : first)), on = hands(() => first);
    for (const one of [h, on]) one.press("touch", [[50, 50]]);
    h.press("touch", [[64, 50]]);
    on.press("touch", [[50, 50]]);
    expect([first, h.did, on.did]).toEqual([first, ["tap 50,50", "tap 64,50"], ["tap 50,50", "tap 50,50", "twice"]]);
  }
});
test("two presses far from each other are two", () => {
  const h = hands(() => "opened");
  h.press("touch", [[50, 50]]);
  h.press("touch", [[150, 50]]);
  h.press("mouse", [[50, 50]]);
  h.press("mouse", [[150, 50]]);
  expect(h.did).toHaveLength(4);
});
test("a hand that shakes while it presses moves nothing, and a drag has all of its way", () => {
  const h = hands(() => "opened");
  h.press("mouse", [[50, 50], [51, 50], [52, 51]]);
  h.press("touch", [[150, 50], [154, 50], [156, 53]]);
  expect(h.did).toEqual(["tap 52,51", "tap 156,53"]);
  h.did.length = 0;
  h.press("mouse", [[50, 50], [52, 50], [60, 50], [70, 55]]);
  expect(h.did).toEqual(["drag 10,0", "drag 10,5", "push"]);
});
test("a drag between two presses makes them two", () => {
  const h = hands(() => "opened");
  h.press("touch", [[50, 50]]);
  h.press("touch", [[50, 50], [90, 50], [50, 50]]);
  h.press("touch", [[50, 50]]);
  expect(h.did.filter((d) => d.startsWith("tap"))).toHaveLength(2);
});
test("a sideways wheel is a zoom of nothing", () => {
  const h = hands(() => null);
  h.send("wheel", { deltaX: 120, deltaY: 0, clientX: 5, clientY: 5 });
  expect(h.did.filter((d) => d !== "zoom 1.00")).toEqual([]);
});
