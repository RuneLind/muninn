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
