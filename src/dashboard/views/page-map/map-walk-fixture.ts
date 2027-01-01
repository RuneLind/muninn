/** The keeper with a browser made of values: what the walks and the table drive. No DOM. */
import type { Kept, Scrolls } from "./map-address.ts";
import { focusAfter, type Key } from "./map-focus.ts";
import { createKeeper, type Keeper } from "./map-keeper.ts";
import type { Layout } from "./map-layout.ts";
import type { MapModel } from "./map-model.ts";
import { cardShown, foundIn, listsShown, pageOf, type MapEvent } from "./map-state.ts";

interface Step {
  address: string;
  kept: Kept | null;
}

export function fakeBrowser(map: MapModel, layout: Layout, first: Step = { address: "", kept: null }) {
  let now = 1000, focus: Key | null = null, scrolls: Scrolls = {}, steps: Step[] = [structuredClone(first)], at = 0, writes = 0, calm = false, refuses = false;
  let keeper: Keeper;
  /** What of the page can be seen: said from the state, as the panels are drawn from it. */
  const seen = (key: Key): boolean => {
    const s = keeper.state(), { folded } = keeper.layout(), [place, ...rest] = key.split(":"), id = rest.join(":");
    const lists = folded ? listsShown(s, true) : true, found = foundIn(map, s), card = cardShown(s, folded);
    switch (place) {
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
      now: () => now, calm: () => calm, show: () => {}, sideHigh: () => (foundIn(map, keeper.state()) ? 330 : 60),
      focused: () => focus, keys: () => false,
      focus: (asked) => void (focus = focusAfter({ ...asked, seen })),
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
    keeper.start(steps[at]!.address, steps[at]!.kept);
  };
  boot();
  return {
    get keeper() { return keeper; },
    get steps() { return steps; },
    get at() { return at; },
    get focus() { return focus; },
    set focus(key: Key | null) { focus = key; },
    get writes() { return writes; },
    set calm(is: boolean) { calm = is; },
    set refuses(it: boolean) { refuses = it; },
    seen,
    scroll: (to: Scrolls) => void (scrolls = to),
    /** The time goes on, a picture at a time. */
    wait(ms: number) {
      for (const end = now + ms; now < end; ) keeper.tick((now += Math.min(16, end - now)));
    },
    act(e: MapEvent) { keeper.act(e); },
    go(by: number) {
      if (!steps[at + by]) return false;
      at += by;
      keeper.back(steps[at]!.address, structuredClone(steps[at]!.kept));
      return true;
    },
    /** The page is left and comes back: only the steps are kept. */
    reload() {
      keeper.flush();
      focus = null;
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
