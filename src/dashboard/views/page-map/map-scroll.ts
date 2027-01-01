/** How far each list and the card are scrolled, also while the card waits for its text and its picture. No DOM. */
import type { Scrolls } from "./map-address.ts";

/** Something that scrolls. Told to go further than it can, it goes as far as it can. */
export interface Scroller {
  name: string;
  scrollTop: number;
  /** All it will hold is there. */
  whole: boolean;
}

export function scrollMemory(seen: () => Scroller[]) {
  // What is hidden keeps its place here.
  let kept: Scrolls = {};
  /** Where those that are not whole were left. One that stands elsewhere now was moved by hand. */
  const left = new Map<string, number>();
  const give = (e: Scroller) => {
    e.scrollTop = kept[e.name] ?? 0;
    if (e.whole) left.delete(e.name);
    else left.set(e.name, e.scrollTop);
  };
  /** Where each stands, or should when it is whole. Read it before anything in them changes: the browser moves them too. */
  const read = (): Scrolls => {
    for (const e of seen()) {
      const was = left.get(e.name);
      if (was !== undefined && Math.abs(e.scrollTop - was) <= 1) continue;
      left.delete(e.name);
      kept[e.name] = Math.round(e.scrollTop);
    }
    return { ...kept };
  };
  return {
    read,
    /** These have come into sight. */
    give: (names: readonly string[]) => seen().forEach((e) => names.includes(e.name) && give(e)),
    /** Something in them has changed. */
    settle: () => seen().forEach((e) => left.has(e.name) && give(e)),
    set(to: Scrolls): void {
      kept = { ...to };
      left.clear();
      seen().forEach(give);
    },
    /** From its top the next time. */
    forget(name: string): void {
      delete kept[name];
      left.delete(name);
    },
    /** One has pressed something in it, so it stays where it is. */
    stay(name: string): void {
      left.delete(name);
      read();
    },
  };
}
