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
  const root = new EventTarget() as unknown as HTMLElement, page = new EventTarget();
  listenToHands(canvas, root, hand, page);
  let now = 1000;
  const event = (type: string, more: object) => Object.defineProperty(Object.assign(new Event(type, { cancelable: true }), { pointerId: 1, buttons: 1, button: 0, ...more }), "timeStamp", { value: now });
  const send = (type: string, more: object) => canvas.dispatchEvent(event(type, more));
  /** Down, over these points, and up at the last. `count`: which click of a double one the browser says it is. */
  const press = (pointerType: "mouse" | "touch", way: MapSpot[], count = 1) => {
    const at = ([clientX, clientY]: MapSpot) => ({ clientX, clientY, pointerType });
    send("pointerdown", at(way[0]!));
    if (pointerType === "mouse") send("mousedown", { detail: count });
    for (const to of way.slice(1)) send("pointermove", at(to));
    send("pointerup", at(way.at(-1)!));
    if (pointerType === "mouse" && count === 2) send("dblclick", at(way.at(-1)!));
  };
  /** A press on a panel. True when it comes through to what lies there. `detail`: 0 for a key. */
  const onPanel = (pointerType: "mouse" | "touch", [clientX, clientY]: MapSpot, detail = 1, clicks = true) => {
    const at = { clientX, clientY, pointerType, detail };
    if (detail) root.dispatchEvent(event("pointerdown", at));
    if (!clicks) return null;
    const focus = !detail || root.dispatchEvent(event("mousedown", at)), click = page.dispatchEvent(event("click", at));
    expect(focus).toBe(click);
    return click;
  };
  return { did, press, send, onPanel, wait: (ms: number) => void (now += ms), elsewhere: () => root.dispatchEvent(new Event("pointerdown")) };
}

test("the second half of a double press does nothing on the card that has come up under it, and a press one means is never lost", () => {
  for (const [what, by, ms, dx, there, through] of [
    ["a double click", "mouse", 90, 1, true, false], ["a slow double click", "mouse", 400, 0, true, false], ["a double tap", "touch", 150, 18, true, false],
    ["half a second later", "mouse", 500, 0, true, true], ["half a second later", "touch", 500, 0, true, true],
    ["a button beside the dot", "mouse", 90, 14, true, true], ["a button beside the dot", "touch", 150, 40, true, true], ["nothing was opened", "mouse", 90, 0, false, true],
  ] as const) {
    const h = hands(() => there);
    h.press(by, [[50, 50]]);
    h.wait(ms);
    expect({ what, by, through: h.onPanel(by, [50 + dx, 50]) }).toEqual({ what, by, through });
    // The next one is soon after, and in another spot: it is its own.
    h.wait(40);
    expect(h.onPanel(by, [150, 50])).toBe(true);
  }
  // Two quick ones on panels, as a row and then ×, or + and +.
  const h = hands(() => true);
  expect([h.onPanel("mouse", [50, 50]), h.onPanel("mouse", [50, 50], 2), h.onPanel("touch", [50, 50])]).toEqual([true, true, true]);
  // However long one goes on, the card is not deaf.
  h.press("mouse", [[50, 50]]);
  expect([1, 2, 3, 4, 5].map(() => (h.wait(150), h.onPanel("mouse", [50, 50], 2)))).toEqual([false, false, true, true, true]);
  // A press that became no click leaves nothing for a key.
  h.press("touch", [[50, 50]]);
  h.onPanel("touch", [50, 50], 1, false);
  expect(h.onPanel("touch", [50, 50], 0)).toBe(true);
});
test("two taps are one double tap within 300 ms, and else two", () => {
  for (const [ms, on, beside] of [[260, 1, "twice"], [340, 2, "tap 50,50"]] as const) {
    const [h, n] = [hands(() => true), hands(() => false)];
    for (const one of [h, n]) { one.press("touch", [[50, 50]]); one.wait(ms); one.press("touch", [[50, 50]]); }
    expect([ms, h.did.length, n.did.at(-1)]).toEqual([ms, on, beside]);
  }
});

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
