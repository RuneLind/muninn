/// <reference lib="dom" />
/**
 * A selector that finds the focused control again after a pane repaint: the
 * `data-focus-key` `withFocusKeys` (`wiki-effort-page.ts`) gives each `<a>`,
 * `<button>`, `<summary>` and `[tabindex]` element; other focusable tags
 * (`<input>`, `<select>`, `<textarea>`) get none. Shared by the effort page and
 * the area pane; a leaf, so neither controller imports the other.
 */
export function focusKeySelector(el: Element | null): string | null {
  const key = el instanceof HTMLElement ? el.getAttribute("data-focus-key") : null;
  return key === null ? null : `[data-focus-key="${CSS.escape(key)}"]`;
}

/** Run `paint`; when it replaced the focused control, focus the same one in the
 *  new markup: the same tag and attributes, and as many like it before it. An id
 *  and `aria-` attributes may be counted anew by the paint, so they are not compared. */
export function keepingFocus(paint: () => void): void {
  const at = document.activeElement;
  if (!at || at === document.body) return paint();
  const key = (el: Element) => Array.from(el.attributes, (a) => (/^(id|aria-.*)$/.test(a.name) ? "" : `${a.name}=${a.value}`)).join("\n");
  const was = key(at);
  const like = () => Array.from(document.querySelectorAll<HTMLElement>(at.tagName)).filter((el) => key(el) === was);
  const nth = like().indexOf(at as HTMLElement);
  paint();
  if (!at.isConnected) like()[nth]?.focus({ preventScroll: true });
}
