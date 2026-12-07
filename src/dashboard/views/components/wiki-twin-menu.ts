/**
 * The quiet header's twins «+N» list (`twinsHtml`, `wiki-quiet-header.ts`) as a
 * menu: a native `<details>` that also closes on Escape and on a pointer-down
 * outside it. Its own module because those two need document listeners, which
 * `wiki-quiet-header.ts` is pinned never to add (`wiki-render.test.ts`, PR 930:
 * «Mer»'s popover machinery).
 */

import { modalOpen, navMenuOpen } from "./wiki-panes.ts";

/** The listeners of the head wired last: one head is on screen at a time
 *  (both callers render into `#articleWrap`), so the next call drops them. */
let wired: AbortController | null = null;

/** The nearest ancestor that clips `el` sideways (`#articleWrap`, `overflow:
 *  auto`), else the viewport, as [left, right] of its client box. */
function clipBox(el: Element): [number, number] {
  for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
    if (getComputedStyle(a).overflowX === "visible") continue;
    const left = a.getBoundingClientRect().left + a.clientLeft;
    return [left, left + a.clientWidth];
  }
  return [0, document.documentElement.clientWidth];
}

/** «+N»'s list closes as a menu does: Escape while it is open (focus back on
 *  its summary) and a pointer-down outside it. On open, it is capped to the
 *  box that clips it and shifted to lie inside that box, 8 px in from each edge. */
export function wireTwinMenu(root: ParentNode, selector: string): void {
  wired?.abort();
  wired = null;
  const more = root.querySelector<HTMLDetailsElement>(selector);
  const menu = more?.querySelector<HTMLElement>(".wiki-sl-twin-menu");
  if (!more || !menu) return;
  const ctl = (wired = new AbortController());
  const opts = { capture: true, signal: ctl.signal };
  document.addEventListener(
    "keydown",
    (e) => {
      if (!more.isConnected) return ctl.abort();
      if (e.key !== "Escape" || !more.open) return;
      // A dialog or menu in front (the `?` sheet, Share, Discuss, Tools ▾) owns
      // this Escape, and focus stays in it.
      if (modalOpen(document) || navMenuOpen(document)) return;
      // Capture and stop, as the graph card does: the pane keys' bubble
      // listener would otherwise also leave focus mode on this Escape.
      e.preventDefault();
      e.stopPropagation();
      more.open = false;
      more.querySelector("summary")?.focus();
    },
    opts,
  );
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!more.isConnected) return ctl.abort();
      if (more.open && !more.contains(e.target as Node | null)) more.open = false;
    },
    opts,
  );
  more.addEventListener("toggle", () => {
    menu.style.left = "";
    menu.style.maxWidth = "";
    menu.style.minWidth = "";
    if (!more.open) return;
    const [lo, hi] = clipBox(more);
    const cap = Math.min(520, hi - lo - 16);
    menu.style.maxWidth = `${cap}px`;
    if (cap < 240) menu.style.minWidth = `${cap}px`;
    const r = menu.getBoundingClientRect();
    // Left past the right edge, then right of the left edge: the cap fits both.
    const shift = Math.max(Math.min(0, hi - 8 - r.right), lo + 8 - r.left);
    if (shift) menu.style.left = `${shift}px`;
  });
}
