/** What the mouse and the fingers mean, on a canvas made of nothing but its events. */
import { expect, test } from "bun:test";
import { listenToHands, type Hand } from "./map-fingers.ts";
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";

function hands(under: (at: MapSpot) => boolean) {
  const did: string[] = [], canvas = Object.assign(new EventTarget(), {
    getBoundingClientRect: () => ({ left: 0, top: 0 }), setPointerCapture() {}, focus() {}, classList: { add() {}, remove() {} },
  }) as unknown as HTMLElement;
  const hand: Hand = {
    press: () => {}, release: () => {}, point: () => {}, push: () => void did.push("push"),
    drag: (x, y) => void did.push(`drag ${x},${y}`), zoom: (f) => void did.push(`zoom ${f.toFixed(2)}`),
    tap: (at) => (did.push(`tap ${at}`), under(at)), twice: () => void did.push("twice"),
  };
  const root = new EventTarget() as unknown as HTMLElement;
  listenToHands(canvas, root, hand);
  const send = (type: string, more: object) => canvas.dispatchEvent(Object.assign(new Event(type), { pointerId: 1, buttons: 1, button: 0, ...more }));
  /** Down, over these points, and up at the last. `count`: which click of a double one the browser says it is. */
  const press = (pointerType: "mouse" | "touch", way: MapSpot[], count = 1) => {
    const at = ([clientX, clientY]: MapSpot) => ({ clientX, clientY, pointerType });
    send("pointerdown", at(way[0]!));
    if (pointerType === "mouse") send("mousedown", { detail: count });
    for (const to of way.slice(1)) send("pointermove", at(to));
    send("pointerup", at(way.at(-1)!));
    if (pointerType === "mouse" && count === 2) send("dblclick", at(way.at(-1)!));
  };
  return { did, press, send, elsewhere: () => root.dispatchEvent(new Event("pointerdown")) };
}

for (const by of ["mouse", "touch"] as const) {
  test(`a double press by ${by} on something is one press, and on nothing it zooms`, () => {
    const on = hands(() => true), beside = hands(() => false);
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
  const h = hands(([x]) => x > 60);
  h.press("touch", [[50, 50]]);
  h.press("touch", [[64, 50]]);
  expect(h.did).toEqual(["tap 50,50", "tap 64,50"]);
});
test("two presses far from each other are two", () => {
  const h = hands(() => true);
  h.press("touch", [[50, 50]]);
  h.press("touch", [[150, 50]]);
  h.press("mouse", [[50, 50]]);
  h.press("mouse", [[150, 50]]);
  expect(h.did).toHaveLength(4);
});
test("a hand that shakes while it presses moves nothing, and a drag has all of its way", () => {
  const h = hands(() => true);
  h.press("mouse", [[50, 50], [51, 50], [52, 51]]);
  h.press("touch", [[150, 50], [154, 50], [156, 53]]);
  expect(h.did).toEqual(["tap 52,51", "tap 156,53"]);
  h.did.length = 0;
  h.press("mouse", [[50, 50], [52, 50], [60, 50], [70, 55]]);
  expect(h.did).toEqual(["drag 10,0", "drag 10,5", "push"]);
});
test("a press beside the map between two makes them two", () => {
  const h = hands(() => true);
  h.press("touch", [[50, 50]]);
  h.elsewhere();
  h.press("touch", [[50, 50]]);
  expect(h.did).toHaveLength(2);
});
test("a drag between two presses makes them two", () => {
  const h = hands(() => true);
  h.press("touch", [[50, 50]]);
  h.press("touch", [[50, 50], [90, 50], [50, 50]]);
  h.press("touch", [[50, 50]]);
  expect(h.did.filter((d) => d.startsWith("tap"))).toHaveLength(2);
});
test("a sideways wheel is a zoom of nothing", () => {
  const h = hands(() => false);
  h.send("wheel", { deltaX: 120, deltaY: 0, clientX: 5, clientY: 5 });
  expect(h.did.filter((d) => d !== "zoom 1.00")).toEqual([]);
});
