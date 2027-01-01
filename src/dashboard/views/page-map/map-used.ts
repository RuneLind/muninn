/** What a person used last, the keys or a pointer, and what was pressed: the same in every browser. */

/** Held together with another key, or for a command of the browser's, they say nothing of how one gets about. */
const ASIDE = ["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn"];

/** `page` hears all of it; `root` has `data-keys` while the keys were used last, and the page's style marks the focus only then. */
export function watchUse(page: EventTarget, root: HTMLElement, keys: boolean): void {
  const say = (is: boolean) => void root.toggleAttribute("data-keys", is);
  say(keys);
  page.addEventListener("keydown", (e) => {
    const { key, metaKey, ctrlKey, altKey } = e as KeyboardEvent;
    if (!metaKey && !ctrlKey && !altKey && !ASIDE.includes(key)) say(true);
  }, true);
  page.addEventListener("pointerdown", () => say(false), true);
  // Safari gives a clicked button no focus. Before anything comes of the click it has it, as in the other browsers.
  root.addEventListener("click", (e) => {
    const pressed = (e.target as Element).closest<HTMLElement>("button, a, summary");
    if (pressed && pressed !== document.activeElement) pressed.focus({ preventScroll: true });
  }, true);
}
/** For the step that is written: it shows the focus again on a new page as it was. */
export const usesKeys = (root: HTMLElement): boolean => root.hasAttribute("data-keys");
