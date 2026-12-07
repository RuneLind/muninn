/**
 * The quiet header's twins «+N» list (`twinsHtml`, `wiki-quiet-header.ts`) as a
 * menu: a native `<details>` that also closes on Escape and on a pointer-down
 * outside it. Its own module because those two need document listeners, which
 * `wiki-quiet-header.ts` is pinned never to add (`wiki-render.test.ts`, PR 930:
 * «Mer»'s popover machinery).
 */

/** «+N»'s list closes as a menu does: Escape while it is open (focus back on
 *  its summary) and a pointer-down outside it. The document listeners go at
 *  their first event after a re-render detached the list. On open, a list past
 *  the viewport's right edge shifts left. */
export function wireTwinMenu(root: ParentNode, selector: string): void {
  const more = root.querySelector<HTMLDetailsElement>(selector);
  const menu = more?.querySelector<HTMLElement>(".wiki-sl-twin-menu");
  if (!more || !menu) return;
  const detach = () => {
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("pointerdown", onDown, true);
  };
  const onKey = (e: KeyboardEvent) => {
    if (!more.isConnected) return detach();
    if (e.key !== "Escape" || !more.open) return;
    e.preventDefault(); // the menu takes this Escape: nothing behind it closes too
    e.stopPropagation();
    more.open = false;
    more.querySelector("summary")?.focus();
  };
  const onDown = (e: PointerEvent) => {
    if (!more.isConnected) return detach();
    if (more.open && !more.contains(e.target as Node | null)) more.open = false;
  };
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("pointerdown", onDown, true);
  more.addEventListener("toggle", () => {
    menu.style.left = "";
    if (!more.open) return;
    const over = menu.getBoundingClientRect().right - (document.documentElement.clientWidth - 8);
    if (over > 0) menu.style.left = `${-over}px`;
  });
}
