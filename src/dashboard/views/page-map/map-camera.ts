/**
 * The one owner of where the map stands: the view, the flight to a goal and the
 * glide after a push. The time is passed in. Every goal goes through the same
 * limits before the flight starts, so where it ends the next small move changes
 * nothing, and nothing flies while a finger or the button is down. No DOM.
 */
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import { middleOf, type Frame, type Layout } from "./map-layout.ts";
import type { Box } from "./map-model.ts";
import type { Aim, Place } from "./map-state.ts";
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
  /** Where an aim leads in the room that is left; null when the map can stay. */
  goal(aim: Aim, room: Frame): { at: Place; ms: number } | null;
  /** Off it goes, or at once with `ms` 0. Refused while it is held. */
  fly(to: { at: Place; ms: number }, now: number): void;
  press(): void;
  release(): void;
  stop(): void;
  drag(dx: number, dy: number): void;
  /** At once, about a point of the screen: the wheel and two fingers. */
  zoom(factor: number, at: MapSpot): void;
  /** The zoom buttons and a double click: from where it was going. */
  zoomTo(factor: number, about: MapSpot): { at: Place; ms: number };
  /** Let go in a quick push, in pixels for each millisecond. */
  push(speed: MapSpot, now: number): void;
  tick(now: number): boolean;
  sees(spot: MapSpot, room: Frame): boolean;
}

export function createCamera(reach: Box, first: Layout): Camera {
  let layout = first, whole = wholeMap(reach, layout.rest), limits = limitsOf(reach, layout);
  let view = whole, stands: Place = "whole", held = false;
  let flight: { from: View; to: View; began: number; ms: number } | null = null;
  let glide: { speed: MapSpot; then: number } | null = null;

  const viewOf = (at: Place) => (at === "whole" ? whole : at);
  const kept = (at: Place): Place => (at === "whole" ? at : settled(at, limits));
  const stop = () => {
    // Stopped on its way: it stands where it is, and not where it was going.
    if (flight || glide) {
      // A long flight goes out further than one can zoom by hand.
      view = hold(view, limits);
      stands = settled(view, limits);
    }
    flight = glide = null;
  };
  const move = (to: View) => {
    stop();
    view = hold(to, limits);
    stands = settled(view, limits);
  };
  const sees = (spot: MapSpot, r: Frame, v = view) => {
    const at = project(v, layout.rest), x = at.x(spot), y = at.y(spot);
    return x > r.left + 20 && x < r.w - r.right - 40 && y > r.top + 10 && y < r.h - r.bottom - 20;
  };

  return {
    view: () => view,
    place: () => stands,
    whole: () => whole,
    limits: () => limits,
    moving: () => flight !== null || glide !== null,
    held: () => held,
    size(l) {
      layout = l;
      whole = wholeMap(reach, l.rest);
      limits = limitsOf(reach, l);
      flight = glide = null;
      stands = kept(stands);
      view = viewOf(stands);
    },
    stand(at) {
      flight = glide = null;
      stands = kept(at);
      view = viewOf(stands);
    },
    goal(aim, room) {
      const { rest } = layout, from = viewOf(stands);
      switch (aim.to) {
        case "whole":
          return { at: middleOf(room).every((v, i) => v === middleOf(rest)[i]) ? "whole" : kept(wholeMap(reach, rest, room)), ms: TIMES.far };
        case "box":
          return { at: kept(fit(pad(aim.box, aim.room), rest, room, aim.most)), ms: TIMES.far };
        case "spot":
          return { at: kept(viewWith(aim.spot, aim.at, from.k * aim.factor, rest)), ms: TIMES.spot };
        case "page":
          if (sees(aim.page.at, room, from) && !(aim.near && from.k < CLOSE_LOOK)) return null;
          return { at: kept(viewWith(aim.page.at, middleOf(room), aim.near ? Math.max(from.k, CLOSE_LOOK) : from.k, rest)), ms: aim.near ? TIMES.near : TIMES.page };
      }
    },
    fly({ at, ms }, now) {
      if (held) return;
      const to = viewOf(kept(at));
      glide = null;
      stands = kept(at);
      flight = ms > 0 ? { from: view, to, began: now, ms } : null;
      if (!flight) view = to;
    },
    press() {
      stop();
      held = true;
    },
    release() {
      held = false;
    },
    stop,
    drag(dx, dy) {
      if (dx || dy) move({ x: view.x - dx / view.k, y: view.y + dy / view.k, k: view.k });
    },
    zoom: (factor, at) => move(zoomAt(view, layout.rest, factor, at, limits)),
    zoomTo: (factor, about) => ({ at: zoomAt(viewOf(stands), layout.rest, factor, about, limits), ms: TIMES.zoom }),
    push(speed, now) {
      if (!held && Math.hypot(...speed) > 0.15) glide = { speed, then: now };
    },
    tick(now) {
      if (flight) {
        const u = Math.min(1, Math.max(0, now - flight.began) / flight.ms);
        view = between(flight.from, flight.to, u, layout.rest.w);
        if (u >= 1) flight = null;
      } else if (glide) {
        const { speed: [vx, vy] } = glide, ms = Math.max(0, Math.min(40, now - glide.then));
        view = hold({ x: view.x - (vx * ms) / view.k, y: view.y + (vy * ms) / view.k, k: view.k }, limits);
        stands = settled(view, limits);
        const speed: MapSpot = [vx * 0.994 ** ms, vy * 0.994 ** ms];
        glide = Math.hypot(...speed) > 0.02 ? { speed, then: now } : null;
      }
      return flight !== null || glide !== null;
    },
    sees,
  };
}
