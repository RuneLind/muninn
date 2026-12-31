/// <reference lib="dom" />
/** What lands late may change a page's heights; what the reader looks at stays where it is on the screen. */

interface Holding {
  /** The control a press is under way on. */
  pressed: string;
  /** What a reader can be looking at, in the page's order. */
  parts: string;
  /** What to hold for an element that is in use: not one that the change may take away. */
  partOf: (used: Element) => Element;
  /** Set the empty space above what may change, and at the page's end: `12px`, or `""` for none. */
  above: (px: string) => void;
  below: (px: string) => void;
}

/** What the reader is most likely looking at: the control that is pressed or has the focus, or the selected words; else the page's end when the
 *  pane is scrolled to it; else the first part that is not above the pane's edge. */
function lookedAt(wrap: HTMLElement, { pressed, parts, partOf }: Holding): Element | null {
  const { top, bottom } = wrap.getBoundingClientRect();
  const inView = (el: Element) => el.getBoundingClientRect().bottom > top && el.getBoundingClientRect().top < bottom;
  const selection = getSelection();
  const from = selection?.isCollapsed === false ? selection.anchorNode : null;
  const selected = from instanceof Element ? from : from?.parentElement;
  const used = [wrap.querySelector(pressed), document.activeElement, selected].find((el) => el && el !== wrap && wrap.contains(el) && inView(el));
  if (used) return partOf(used);
  const all = [...wrap.querySelectorAll(parts)];
  const atEnd = wrap.scrollTop > 0 && wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 1;
  return (atEnd ? all.at(-1) : all.find(inView)) ?? null;
}

/** Runs `change`, and scrolls the pane so that what the reader looks at did not move. */
export function holdPlace(wrap: HTMLElement, change: () => void, holding: Holding): void {
  const held = lookedAt(wrap, holding);
  const at = held?.getBoundingClientRect().top ?? 0;
  change();
  holding.above("");
  holding.below("");
  if (!held) return;
  const moved = () => held.getBoundingClientRect().top - at;
  const back = () => {
    if (moved()) wrap.scrollTop += moved();
  };
  back();
  // The change took more height away than the pane can scroll: the rest of it goes where it shows least.
  const rest = moved();
  if (Math.abs(rest) <= 1) return;
  if (rest > 0) holding.below(`${rest}px`);
  else holding.above(`${-rest}px`);
  back();
}
