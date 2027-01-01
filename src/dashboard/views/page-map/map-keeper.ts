/**
 * Joins the state, the map's view, the steps for Back and the focus: the only
 * place where they change. The browser hands it what was done and a few things
 * to ask it for (`KeeperPorts`), so all of it runs in a test too. No DOM.
 */
import type { MapSpot } from "../../../wiki/work-map/page-map-types.ts";
import { keptOf, readAddress, writeAddress, type Kept, type Scrolls } from "./map-address.ts";
import { createCamera, type Camera } from "./map-camera.ts";
import type { Key } from "./map-focus.ts";
import { middleOf, roomOf, type Frame, type Layout } from "./map-layout.ts";
import type { MapModel } from "./map-model.ts";
import { cardShown, foundIn, next, pageOf, same, START, type Aim, type MapEvent, type MapState, type Place } from "./map-state.ts";
import type { Used } from "./map-used.ts";

export interface KeeperPorts {
  now(): number;
  /** Less motion is asked for, or nobody looks: then the map goes there at once. */
  calm(): boolean;
  /** Draw the lists and the card from the state. */
  show(): void;
  /** The picture of the map is stale. */
  draw(): void;
  /** The height of the panel with the search. */
  sideHigh(): number;
  /** What has the focus. */
  focused(): Key | null;
  used(): Used;
  /** Put the focus by the rule in `map-focus.ts`; `had` is what had it before the change. */
  focus(asked: { had: Key | null; go: Key | null; back: Key | null }): void;
  scrolls(): Scrolls;
  scrollTo(to: Scrolls): void;
  push(address: string, kept: Kept): void;
  replace(address: string, kept: Kept): void;
}

/** The map goes to the hits when the typing has rested this long, and the address is written when the map has. */
export const TYPING_RESTS_MS = 350, ADDRESS_RESTS_MS = 250;
/** After the last step by hand the map rests when this long has gone, so that the steps of a wheel are one movement. */
export const HAND_RESTS_MS = 150;
/** The browser did not take the address (Safari, more than 100 times in ten seconds): ask again after this long. */
const AGAIN_MS = 1000;

interface Write {
  /** A step for Back, or the one that stands there written again. */
  step: boolean;
  address: string;
  kept: Kept;
}

export interface Keeper {
  camera: Camera;
  state(): MapState;
  layout(): Layout;
  /** What the open card and the search leave free. */
  room(): Frame;
  act(e: MapEvent): void;
  /** The hand is up, nothing flies or glides, and the last picture had this view: then what is missing on the map is added, or all of it is laid out afresh (`map-rest.ts`). */
  rests(): boolean;
  /** How many times the map was sent to what was opened or found: that has its name first when the map is there. */
  sent(): number;
  /** A finger or the button goes down, and up. */
  press(): void;
  release(): void;
  drag(dx: number, dy: number): void;
  zoom(factor: number, at: MapSpot): void;
  /** The arrow keys. */
  nudge(dx: number, dy: number): void;
  /** A press on nothing closes the card. One that held a flight does no more than that. */
  beside(): void;
  /** The zoom buttons and keys, about the middle of the room, and a double click about its point. */
  zoomTo(factor: number, about?: MapSpot): void;
  push(speed: MapSpot): void;
  start(address: string, kept: Partial<Kept> | null): void;
  /** Back and Forward. */
  back(address: string, kept: Partial<Kept> | null): void;
  size(layout: Layout): void;
  /** Write the address now: before the page is left. */
  flush(): void;
  /** Something the step remembers has changed: write it when all is quiet. */
  touched(): void;
  /** A moment has gone. True while there is more to come. */
  tick(now: number): boolean;
}

export function createKeeper(map: MapModel, first: Layout, ports: KeeperPorts): Keeper {
  const camera = createCamera(map.reach, first, ports.draw);
  let layout = first, state = START;
  /** When the map follows what was typed, which any other thing one does takes away. It waits for the hand too. */
  let later: number | null = null;
  let write: number | null = null;
  let resting = true, hand = -Infinity;
  /** What the history has not got yet, the oldest first: most often nothing. */
  let unsent: Write[] = [], sent = 0;

  const room = () => roomOf(layout, { card: cardShown(state, layout.folded), searching: foundIn(map, state) !== null, sideHigh: ports.sideHigh() });
  const stands = (hand = false) => void (state = next(map, layout.folded, state, { do: "stands", at: camera.place(), hand }).state);
  const kept = () => keptOf(state, ports.focused(), ports.used(), ports.scrolls());
  const written = (step: boolean): Write => ({ step, address: writeAddress(state), kept: kept() });
  const send = (one: Write) => {
    write = null;
    const last = unsent.at(-1);
    if (last && !one.step) unsent[unsent.length - 1] = { ...one, step: last.step };
    else unsent.push(one);
    try {
      for (let w = unsent[0]; w; w = unsent[0]) {
        (w.step ? ports.push : ports.replace)(w.address, w.kept);
        unsent.shift();
      }
    } catch {
      write = ports.now() + AGAIN_MS;
    }
  };
  const flush = () => send(written(false));
  const rests = () => (write = ports.now() + ADDRESS_RESTS_MS);
  const moved = () => {
    later = null;
    hand = ports.now();
    resting = false;
    stands(true);
    rests();
  };
  const fly = (to: { at: Place; ms: number }) => {
    camera.fly(ports.calm() ? { ...to, ms: 0 } : to, ports.now());
    if (camera.moving()) resting = false;
  };
  const go = (aim: Aim) => {
    const to = camera.goal(aim, room()), was = camera.view();
    if (to) {
      fly(to);
      if (camera.moving() || camera.view() !== was) sent++;
    } else camera.stay();
    stands();
  };
  /** At once: the whole map in another room is the same map. */
  const standAt = (aim: Aim) => {
    camera.stand(camera.goal(aim, room())!.at);
    stands();
  };

  function read(address: string, was: Partial<Kept> | null, focus: () => void): void {
    later = write = null;
    unsent = [];
    const { state: read, aim } = readAddress(map, address, was);
    state = { ...read, lists: layout.folded && read.lists };
    camera.stand(state.at);
    stands();
    ports.show();
    // The room hangs on how high the search is, which is known when it is drawn.
    if (aim?.to === "free" || aim?.to === "whole") standAt(aim);
    // The scroll last: the focus brings its row into sight, and the row may have been left out of it.
    focus();
    ports.scrollTo(was?.scrolls ?? {});
    if (aim) go(aim);
    // What is gone from the map goes from the address, a link from outside gets its place, and another window's place is brought within this one's limits.
    if (writeAddress(state) !== address) flush();
  }

  function act(e: MapEvent): void {
    later = null;
    const was = state, had = ports.focused(), o = next(map, layout.folded, was, e), before = o.step ? written(false) : null;
    state = o.state;
    ports.show();
    if (o.aim) go(o.aim);
    // Before the step is written, for it remembers what has the focus.
    ports.focus({ had, go: o.go, back: o.back });
    if (before && !same(was, state)) {
      send(before);
      send(written(true));
    } else rests();
    if (o.later) later = ports.now() + TYPING_RESTS_MS;
  }

  return {
    camera,
    act,
    room,
    flush,
    touched: () => void rests(),
    state: () => state,
    layout: () => layout,
    rests: () => resting,
    sent: () => sent,
    press: () => camera.press(ports.now()),
    release: () => camera.release(ports.now()),
    drag(dx, dy) {
      if (camera.drag(dx, dy)) moved();
    },
    zoom(factor, at) {
      if (camera.zoom(factor, at)) moved();
    },
    nudge(dx, dy) {
      if (camera.nudge(dx, dy)) moved();
    },
    beside() {
      if (state.open && !camera.moving()) act({ do: "close" });
    },
    zoomTo(factor, about) {
      fly(camera.zoomTo(factor, about ?? middleOf(room()), about !== undefined));
      moved();
    },
    push(speed) {
      if (ports.calm()) return;
      camera.push(speed, ports.now());
      if (camera.moving()) resting = false;
    },
    start(address, was) {
      // Only a row or a button has the focus again, and only when nothing has it: the map may come late.
      read(address, was, () => was?.focus?.includes(":") && ports.focused() === "page" && ports.focus({ had: "page", go: was.focus, back: null }));
    },
    back(address, was) {
      const had = ports.focused();
      read(address, was, () => ports.focus({ had, go: null, back: was?.focus ?? null }));
    },
    size(l) {
      const page = pageOf(map, state), seen = page !== null && cardShown(state, layout.folded) && camera.sees(page.at, room());
      const had = ports.focused();
      layout = l;
      const o = next(map, l.folded, state, { do: "size" });
      state = o.state;
      if (o.later) later = ports.now();
      camera.size(l);
      stands();
      ports.show();
      if (o.aim) standAt(o.aim);
      else if (page && seen) go({ to: "page", page, near: false });
      rests();
      ports.focus({ had, go: null, back: null });
    },
    tick(now) {
      if (later !== null && now >= later && !camera.held()) {
        later = null;
        const o = next(map, layout.folded, state, { do: "hits" });
        state = o.state;
        if (o.aim) go(o.aim);
        rests();
      }
      const { at } = state, view = camera.view();
      camera.tick(now);
      stands();
      if (!resting && view === camera.view() && !camera.moving() && !camera.held() && now >= hand + HAND_RESTS_MS) {
        resting = true;
        ports.draw();
      }
      // It glides on after the last writing.
      if (state.at !== at && write === null) rests();
      if (write !== null && now >= write && !camera.held()) flush();
      return camera.moving() || later !== null || write !== null || (!resting && !camera.held());
    },
  };
}
