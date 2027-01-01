/** The mouse, the fingers and the wheel on the map: what they mean, and nothing of what comes of it. */
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import { isDouble, isSecondHalf, type By, type Press } from "./map-hand.ts";

/** A click or a tap moves less than this. */
const STILL = { mouse: 4, finger: 10 };

export interface Hand {
  press(): void;
  release(): void;
  drag(dx: number, dy: number): void;
  zoom(factor: number, at: MapSpot): void;
  /** Let go in a quick push, in pixels for each millisecond. */
  push(speed: MapSpot): void;
  /** What came of it: null when there was nothing to open or to close. */
  tap(at: MapSpot, by: By): Press["did"];
  /** A double press on nothing. */
  twice(at: MapSpot): void;
  /** The mouse is over the map with no button down; null when it left, or a button went down. */
  point(at: MapSpot | null): void;
}

/** `page` hears a click before anything in it does. */
export function listenToHands(canvas: HTMLElement, root: HTMLElement, hand: Hand, page: EventTarget = window): void {
  const fingers = new Map<number, MapSpot>();
  let tapped: Press | null = null, clicks = 1, from: MapSpot = [0, 0], moved = 0, pinch: { apart: number; middle: MapSpot } | null = null, speed: MapSpot = [0, 0], last = 0;
  const pointOf = (e: { clientX: number; clientY: number }): MapSpot => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const byOf = (e: PointerEvent): By => (e.pointerType === "mouse" ? "mouse" : "finger");
  /** How far apart two fingers are, and what is between them. */
  const grip = () => {
    if (fingers.size !== 2) return null;
    const [a, b] = [...fingers.values()] as [MapSpot, MapSpot];
    return { apart: Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])), middle: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as MapSpot };
  };
  const lift = (id: number): MapSpot | null => {
    const at = fingers.get(id);
    if (!at) return null;
    fingers.delete(id);
    pinch = grip();
    if (fingers.size) return null;
    canvas.classList.remove("pm-drag");
    hand.release();
    return at;
  };

  canvas.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    hand.point(null);
    if (e.pointerType !== "mouse") canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, (from = pointOf(e)));
    moved = fingers.size > 1 ? Infinity : 0;
    pinch = grip();
    speed = [0, 0];
    canvas.classList.add("pm-drag");
    hand.press();
  });
  /** On the card, a list or a button over the map. */
  const onPanel = (e: Event) => e.target !== canvas && root.contains(e.target as Node);
  // No focus, and no word of the card marked.
  root.addEventListener("mousedown", (e) => {
    if (onPanel(e) && !e.button && isSecondHalf(tapped, pointOf(e), e.timeStamp)) e.preventDefault();
  });
  page.addEventListener("click", (event) => {
    const e = event as MouseEvent;
    if (!onPanel(e)) return;
    // A click with no pointer is a key's.
    if (e.detail && isSecondHalf(tapped, pointOf(e), e.timeStamp)) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
    // After a click on a panel the next press is a first one.
    tapped = null;
  }, true);
  // The browser knows how quick a double click is on this machine.
  canvas.addEventListener("mousedown", (e) => void (clicks = e.detail));
  canvas.addEventListener("pointermove", (e) => {
    const to = pointOf(e), mouse = e.pointerType === "mouse", least = STILL[byOf(e)];
    // The browser kept the letting go to itself, as with the menu of a right click.
    if (mouse && !e.buttons) lift(e.pointerId);
    const was = fingers.get(e.pointerId);
    if (!was) return void (mouse && hand.point(to));
    fingers.set(e.pointerId, to);
    if (fingers.size === 1) {
      const dx = to[0] - was[0], dy = to[1] - was[1], now = performance.now(), time = Math.max(8, now - last);
      const still = moved < least;
      moved += Math.hypot(dx, dy);
      speed = [dx / time, dy / time];
      last = now;
      // A press that shakes is no drag. When it becomes one, it has all of its way.
      if (still && moved >= least) hand.drag(to[0] - from[0], to[1] - from[1]);
      else if (!still) hand.drag(dx, dy);
    } else {
      const next = grip();
      if (pinch && next) {
        hand.drag(next.middle[0] - pinch.middle[0], next.middle[1] - pinch.middle[1]);
        hand.zoom(next.apart / pinch.apart, next.middle);
      }
      pinch = next;
    }
  });
  canvas.addEventListener("pointerup", (e) => {
    const at = lift(e.pointerId), by = byOf(e);
    if (!at) return;
    if (moved < STILL[by]) {
      const now = e.timeStamp, again = by === "mouse" ? tapped !== null && clicks > 1 : isDouble(tapped, at, now);
      // What the first press opened has moved the map, so the second would hit something else.
      const did = again && tapped!.did === "opened" ? "opened" : hand.tap(at, by);
      if (again && did !== "opened") hand.twice(at);
      tapped = again && did !== "opened" ? null : { at, then: now, by, did };
      return;
    }
    tapped = null;
    if (moved !== Infinity && performance.now() - last < 60) hand.push(speed);
  });
  for (const type of ["pointercancel", "lostpointercapture"] as const) canvas.addEventListener(type, (e) => lift(e.pointerId));
  canvas.addEventListener("pointerleave", () => hand.point(null));
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    hand.zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : e.deltaMode ? 0.05 : 0.0022)), pointOf(e));
  }, { passive: false });
  // Else the browser sends a click after the tap, to what the tap has just opened under the finger.
  canvas.addEventListener("touchend", (e) => e.preventDefault(), { passive: false });
  // Safari sends a pinch on a trackpad as events of its own, and else it zooms the whole page. With fingers on the glass the pointers have it.
  let scale = 1;
  for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
    root.addEventListener(type, (e) => {
      e.preventDefault();
      const g = e as unknown as { scale: number; clientX: number; clientY: number };
      if (type === "gesturechange" && !fingers.size) hand.zoom(g.scale / scale, pointOf(g));
      scale = type === "gesturechange" ? g.scale : 1;
    });
  }
}
