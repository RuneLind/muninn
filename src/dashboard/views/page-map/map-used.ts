/** What a person used last, and what was pressed: the same in every browser. */

/** `finger`: a pen too, which also brings up a keyboard on the screen. */
export type Used = "keys" | "mouse" | "finger";

/** Held together with another key, or for a command of the browser's, they say nothing of how one gets about. */
const ASIDE = ["Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock", "Fn"];
/** What a keyboard on the screen seldom has: the rest, typed in a field after a tap, may come from one. */
const REAL = /^(Tab|Escape|Arrow\w+|Home|End|Page\w+)$/;

/** `page` hears all of it; `root` has the word in `data-used`, and the page's style marks the focus only after the keys. */
export function watchUse(page: EventTarget, root: HTMLElement, first: Used): void {
  const say = (used: Used) => void (root.dataset.used = used);
  say(first);
  page.addEventListener("keydown", (e) => {
    const { key, metaKey, ctrlKey, altKey } = e as KeyboardEvent;
    // Tab gets about whatever is held with it: in Safari, Alt+Tab is the way to the buttons.
    if (key !== "Tab" && (metaKey || ctrlKey || altKey || ASIDE.includes(key))) return;
    if (usedLast(root) === "finger" && (e.target as Element).tagName === "INPUT" && !REAL.test(key)) return;
    say("keys");
  }, true);
  page.addEventListener("pointerdown", (e) => say((e as PointerEvent).pointerType === "mouse" ? "mouse" : "finger"), true);
  // Safari gives a clicked button no focus. Before anything comes of the click it has it, as in the other browsers.
  root.addEventListener("click", (e) => {
    const pressed = (e.target as Element).closest<HTMLElement>("button, a, summary");
    if (pressed && pressed !== document.activeElement) pressed.focus({ preventScroll: true });
  }, true);
}
/** For the focus, and for the step that is written: a row that has the focus again on a new page is marked as it was then. */
export const usedLast = (root: HTMLElement): Used => root.dataset.used as Used;
