/**
 * The one owner of where the map stands: the view, the flight to a goal and the
 * glide after a push. The time is passed in. Every goal goes through the same
 * limits before the flight starts, so where it ends the next small move changes
 * nothing. Nothing flies while a finger or the button is down: a flight waits,
 * and only what moves the map ends it. Each new view goes through `set`, which
 * says that the picture is stale, so nothing can move the map unseen. No DOM.
 */
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import { middleOf, type Frame, type Layout } from "./map-layout.ts";
import type { Box } from "./map-model.ts";
import { isFree, type Aim, type Place } from "./map-state.ts";
import { between, fit, hold, limitsOf, pad, project, settled, UNIT, viewWith, wholeMap, zoomAt, type Limits, type View } from "./map-view.ts";

const CLOSE_LOOK = 3 * UNIT;
const TIMES = { page: 450, near: 700, spot: 350, far: 700, zoom: 260 };

export interface Camera {
  view(): View;
  /** Where it stands, or where it is on its way to. */
  place(): Place;
  whole(): View;
  limits(): Limits;
  moving(): boolean;
  /** A finger or the button is down. */
  held(): boolean;
  size(layout: Layout): void;
  /** At once, as a step back or a reload does. */
  stand(at: Place): void;
  /** Something was opened and the map stays: then it is an ordinary view, not the whole map in the free room. */
  stay(): void;
  /** Where an aim leads in the room that is left; null when the map can stay. */
  goal(aim: Aim, room: Frame): { at: Place; ms: number } | null;
  /** Off it goes, or at once with `ms` 0. Refused while it is held, and no flight to where the map already stands. */
  fly(to: { at: Place; ms: number }, now: number): void;
  press(now: number): void;
  release(now: number): void;
  /** By hand, at once. False when the map stays where it is: then a flight goes on too. */
  drag(dx: number, dy: number): boolean;
  /** About a point of the screen: the wheel and two fingers. */
  zoom(factor: number, at: MapSpot): boolean;
  /** The arrow keys: as `drag`, but during a flight its goal moves. */
  nudge(dx: number, dy: number): boolean;
  /** The zoom buttons: from where it was going. `seen`: from where one sees it, as a double click, which points at something. */
  zoomTo(factor: number, about: MapSpot, seen: boolean): { at: Place; ms: number };
  /** Let go in a quick push, in pixels for each millisecond. */
  push(speed: MapSpot, now: number): void;
  tick(now: number): boolean;
  sees(spot: MapSpot, room: Frame): boolean;
}

/** Less than so many pixels apart: a zoom by 1 comes back with the last digit changed, and a goal is rounded as the address is. */
const alike = (a: View, b: View, px: number) => Math.hypot(a.x - b.x, a.y - b.y) * b.k < px && Math.abs(a.k / b.k - 1) * 1000 < px;
const SAME = 1e-6, ROUNDED = 0.2;

/** `changed` is told of each new view. */
export function createCamera(reach: Box, first: Layout, changed: () => void = () => {}): Camera {
  let layout = first, whole = wholeMap(reach, layout.rest), limits = limitsOf(reach, layout);
  let view = whole, stands: Place = "whole", held: number | null = null;
  let flight: { from: View; to: View; began: number; ms: number } | null = null;
  let glide: { speed: MapSpot; then: number } | null = null;

  const set = (to: View) => {
    view = to;
    changed();
  };
  const viewOf = (at: Place) => (at === "whole" ? whole : at);
  const kept = (at: Place): Place => (at === "whole" ? at : isFree(at) ? { ...settled(at, limits), free: true } : settled(at, limits));
  const stay = () => {
    if (stands !== "whole" && isFree(stands)) stands = { x: stands.x, y: stands.y, k: stands.k };
  };
  const stop = () => {
    // Stopped on its way: it stands where it is, and not where it was going.
    if (flight || glide) {
      // A long flight goes out further than one can zoom by hand.
      set(hold(view, limits));
      stands = settled(view, limits);
    }
    flight = glide = null;
  };
  const move = (asked: View) => {
    const to = hold(asked, limits);
    if (alike(to, view, SAME)) return false;
    stop();
    set(to);
    stands = settled(view, limits);
    return true;
  };
  const dragged = (v: View, dx: number, dy: number): View => ({ x: v.x - dx / v.k, y: v.y + dy / v.k, k: v.k });
  const sees = (spot: MapSpot, r: Frame, v = view) => {
    const at = project(v, layout.rest), x = at.x(spot), y = at.y(spot);
    return x > r.left + 20 && x < r.w - r.right - 40 && y > r.top + 10 && y < r.h - r.bottom - 20;
  };

  return {
    view: () => view,
    place: () => stands,
    whole: () => whole,
    limits: () => limits,
    moving: () => held === null && (flight !== null || glide !== null),
    held: () => held !== null,
    size(l) {
      layout = l;
      whole = wholeMap(reach, l.rest);
      limits = limitsOf(reach, l);
      flight = glide = null;
      stands = kept(stands);
      set(viewOf(stands));
    },
    stand(at) {
      flight = glide = null;
      stands = kept(at);
      set(viewOf(stands));
    },
    stay,
    goal(aim, room) {
      const { rest } = layout, from = viewOf(stands);
      switch (aim.to) {
        case "whole":
          return { at: "whole", ms: TIMES.far };
        case "free":
          return { at: kept({ ...wholeMap(reach, rest, room), free: true }), ms: TIMES.far };
        case "box":
          return { at: kept(fit(pad(aim.box, aim.room), rest, room, aim.most)), ms: TIMES.far };
        case "spot":
          return { at: kept(viewWith(aim.spot, aim.at, view.k * aim.factor, rest)), ms: TIMES.spot };
        case "page":
          if (sees(aim.page.at, room, from) && !(aim.near && from.k < CLOSE_LOOK)) return null;
          return { at: kept(viewWith(aim.page.at, middleOf(room), aim.near ? Math.max(from.k, CLOSE_LOOK) : from.k, rest)), ms: aim.near ? TIMES.near : TIMES.page };
      }
    },
    fly({ at, ms }, now) {
      if (held !== null) {
        stop();
        return stay();
      }
      glide = null;
      stands = kept(at);
      const to = viewOf(stands);
      // One that is on its way there already goes on.
      if (flight && alike(to, flight.to, SAME)) return;
      flight = ms > 0 && !alike(to, view, ROUNDED) ? { from: view, to, began: now, ms } : null;
      if (!flight && !alike(to, view, SAME)) set(to);
    },
    press(now) {
      glide = null;
      held ??= now;
    },
    release(now) {
      // The time under the finger is not a part of the flight.
      if (flight && held !== null) flight.began += now - held;
      held = null;
    },
    drag: (dx, dy) => move(dragged(view, dx, dy)),
    nudge(dx, dy) {
      if (!flight) return move(dragged(view, dx, dy));
      stands = flight.to = settled(dragged(viewOf(stands), dx, dy), limits);
      return true;
    },
    zoom: (factor, at) => move(zoomAt(view, layout.rest, factor, at, limits)),
    zoomTo: (factor, about, seen) => ({ at: zoomAt(seen ? view : viewOf(stands), layout.rest, factor, about, limits), ms: TIMES.zoom }),
    push(speed, now) {
      if (held === null && Math.hypot(...speed) > 0.15) glide = { speed, then: now };
    },
    tick(now) {
      if (held !== null) return false;
      if (flight) {
        const u = Math.min(1, Math.max(0, now - flight.began) / flight.ms);
        set(between(flight.from, flight.to, u, layout.rest.w));
        if (u >= 1) flight = null;
      } else if (glide) {
        const { speed: [vx, vy] } = glide, ms = Math.max(0, Math.min(40, now - glide.then));
        set(hold({ x: view.x - (vx * ms) / view.k, y: view.y + (vy * ms) / view.k, k: view.k }, limits));
        stands = settled(view, limits);
        const speed: MapSpot = [vx * 0.994 ** ms, vy * 0.994 ** ms];
        glide = Math.hypot(...speed) > 0.02 ? { speed, then: now } : null;
      }
      return flight !== null || glide !== null;
    },
    sees,
  };
}
