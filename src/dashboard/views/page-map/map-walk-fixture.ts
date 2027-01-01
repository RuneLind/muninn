/** The keeper with a browser made of values: what the walks and the table drive. No DOM. */
import type { Kept, Scrolls } from "./map-address.ts";
import { focusAfter, type Key } from "./map-focus.ts";
import { createKeeper, type Keeper } from "./map-keeper.ts";
import { middleOf, type Layout } from "./map-layout.ts";
import type { Box, MapModel } from "./map-model.ts";
import type { DrawnName } from "./map-names.ts";
import { createPictures, type Pictures, type Shown } from "./map-picture.ts";
import { cardShown, foundIn, listsShown, pageOf, type MapEvent } from "./map-state.ts";
import type { Used } from "./map-used.ts";
import { project, type View } from "./map-view.ts";

/** About as wide as the letters are, and always the same. */
export const letters = (font: string, text: string) => text.length * Number(/([\d.]+)px/.exec(font)![1]) * 0.55;

interface Step {
  address: string;
  kept: Kept | null;
}

/** A picture of the map, and whether the map rested. */
export interface Painted {
  view: View;
  rests: boolean;
  shown: Shown;
}

/** `see` is told of each picture, and the one before; without it none has names. */
export function fakeBrowser(map: MapModel, layout: Layout, first: Step = { address: "", kept: null }, see: ((now: Painted, was: Painted | null) => void) | null = null) {
  let now = 1000, focus: Key | null = "page", used: Used = "mouse", scrolls: Scrolls = {}, steps: Step[] = [structuredClone(first)], at = 0, writes = 0, calm = false, refuses = false, cardHigh = 400;
  let keeper: Keeper, pictures: Pictures, stale = true, painted: Painted | null = null;
  /** As the page does it: a picture only when something said that the last one is stale. */
  const paint = () => {
    if (!stale) return;
    stale = false;
    const was = painted;
    painted = { view: keeper.camera.view(), rests: keeper.rests(), shown: (see ? pictures.next(covered()) : null)! };
    see?.(painted, was);
  };
  /** The panels lie where the layout has them. */
  const covered = (): Box[] => {
    const { side, card, zoom, folded, rest } = keeper.layout(), box = (l: number, t: number, w: number, h: number): Box => [l, t, l + w, t + h], lists = listsShown(keeper.state(), folded);
    return [
      ...(seen("box") ? [lists ? box(side.left, side.top, side.openW, side.high) : box(side.left, side.top, side.w, folded ? sideHigh() : side.high)] : []),
      ...(seen("zoom") ? [box(zoom.left ?? rest.w - zoom.right! - 200, rest.h - zoom.bottom - 44, 200, 44)] : []),
      ...(cardShown(keeper.state(), folded) ? [box(card.left, card.top, card.w, card.fixed ? card.high : Math.min(card.high, cardHigh))] : []),
    ];
  };
  const sideHigh = () => (foundIn(map, keeper.state()) ? 330 : 60);
  /** What of the page can be seen: said from the state, as the panels are drawn from it. */
  const seen = (key: Key): boolean => {
    const s = keeper.state(), { folded } = keeper.layout(), [place, ...rest] = key.split(":"), id = rest.join(":");
    const lists = folded ? listsShown(s, true) : true, found = foundIn(map, s), card = cardShown(s, folded);
    switch (place) {
      case "page":
        return false;
      case "map":
        return !(folded && lists && keeper.layout().side.openW * 2 > keeper.layout().rest.w);
      case "box":
      case "lists":
        return (place === "box" || folded) && !(keeper.layout().name === "low" && card);
      case "zoom":
        return !(folded && lists) && !(card && keeper.layout().name !== "wide");
      case "new":
      case "areas":
        return lists && !found && s.list === place;
      case "hits":
        return !!found && !(folded && card) && (id === "" || found.pages.slice(0, s.all ? undefined : 30 - found.areas.length).some((p) => p.path === id) || found.areas.some((a) => a.id === id));
      case "card":
        return card && (id === "" || id === "close" || (id === "fold" ? !!s.open && "area" in s.open : true));
      default:
        return true;
    }
  };
  /** Safari refuses to write the history more than 100 times in ten seconds. */
  const may = () => {
    if (refuses) throw new DOMException("Attempt to use history.replaceState() more than 100 times per 10 seconds", "SecurityError");
  };
  const boot = () => {
    keeper = createKeeper(map, layout, {
      now: () => now, calm: () => calm, show: () => void (stale = true), draw: () => void (stale = true), sideHigh,
      focused: () => focus, used: () => used,
      focus: (asked) => void (focus = focusAfter({ ...asked, used, seen }) ?? focus),
      scrolls: () => scrolls, scrollTo: (to) => void (scrolls = to),
      push: (address, kept) => {
        may();
        steps = [...steps.slice(0, ++at), structuredClone({ address, kept })];
      },
      replace: (address, kept) => {
        may();
        writes++;
        steps[at] = structuredClone({ address, kept });
      },
    });
    pictures = createPictures(map, keeper, letters);
    keeper.start(steps[at]!.address, steps[at]!.kept);
    stale = true;
    paint();
  };
  boot();
  return {
    get keeper() { return keeper; },
    get steps() { return steps; },
    get at() { return at; },
    /** What one sees on the map. */
    get painted() { return painted!; },
    get focus() { return focus; },
    set focus(key: Key | null) { focus = key; },
    set used(it: Used) { used = it; },
    get writes() { return writes; },
    set calm(is: boolean) { calm = is; },
    set refuses(it: boolean) { refuses = it; },
    seen,
    scroll: (to: Scrolls) => void (scrolls = to),
    /** The time goes on, a picture at a time. */
    wait(ms: number) {
      for (const end = now + ms; now < end; ) {
        const more = keeper.tick((now += Math.min(16, end - now)));
        paint();
        // The page asks for no more pictures then, so the rest would not come.
        if (!more && !keeper.rests() && !keeper.camera.held()) throw new Error("The time stands still before the map rests");
      }
    },
    /** The time goes on with no picture, as in a hidden tab, and then there is one. */
    sleep(ms: number) {
      keeper.tick((now += ms));
      paint();
    },
    act(e: MapEvent) { keeper.act(e); },
    covered,
    /** As when the mouse passes a dot, or a text comes into the card. */
    redraw() {
      stale = true;
      paint();
    },
    /** A late text makes the card higher. */
    set cardHigh(px: number) {
      cardHigh = px;
      stale = true;
    },
    go(by: number) {
      if (!steps[at + by]) return false;
      at += by;
      keeper.back(steps[at]!.address, structuredClone(steps[at]!.kept));
      return true;
    },
    /** The page is left and comes back: only the steps are kept. `has`: what has the focus when the map has come. */
    reload(has: Key | null = "page") {
      keeper.flush();
      focus = has;
      painted = null;
      boot();
    },
    resize(to: Layout) {
      layout = to;
      keeper.size(to);
    },
    now: () => now,
    page: () => pageOf(map, keeper.state()),
  };
}
export type FakeBrowser = ReturnType<typeof fakeBrowser>;

/** Each name that is drawn, and where its middle is from its own spot on the land. */
export const seen = (b: FakeBrowser) => {
  const at = project(b.painted.view, b.keeper.layout().rest);
  return new Map(b.painted.shown.names.map((n: DrawnName) => {
    const [x, y] = "page" in n.of ? n.of.page.at : "area" in n.of ? n.of.area.at : "line" in n.of ? n.anchor! : n.of.place.at;
    return [n.key, [(n.box[0] + n.box[2]) / 2 - at.x([x, y]), (n.box[1] + n.box[3]) / 2 - at.y([x, y])]] as const;
  }));
};
export type Seen = ReturnType<typeof seen>;
export const moved = (was: Seen, now: Seen) => [...now].filter(([key, [x, y]]) => was.has(key) && Math.hypot(x - was.get(key)![0]!, y - was.get(key)![1]!) > 0.01).map(([key]) => key);

export const drag = (b: FakeBrowser, dx: number, dy: number, steps = 7) => {
  b.keeper.press();
  for (let i = 0; i < steps; i++) {
    b.keeper.drag(dx / steps, dy / steps);
    b.wait(16);
  }
  b.keeper.release();
};
export const middle = (b: FakeBrowser) => middleOf(b.keeper.room());
export const rest = (b: FakeBrowser) => {
  for (let ms = 0; !b.keeper.rests() && ms < 4000; ms += 16) b.wait(16);
  // A search goes to its hits a little later.
  b.wait(16);
};
export const wheel = (b: FakeBrowser, by: number, steps: number) => {
  for (let i = 0; i < steps; i++) {
    b.keeper.zoom(by, middle(b));
    b.wait(16);
  }
};
