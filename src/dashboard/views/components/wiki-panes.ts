/**
 * The /wiki reader's pane toggles — the rules, DOM-free so they are unit-testable.
 * The DOM half (`wiki-pane-toggle.ts`) applies them as classes on `.wiki-layout`.
 *
 * Two independent states:
 *  - `rightCollapsed` — the Connections/Ask pane folds to a 40px icon strip
 *    (`.right-collapsed`). Persisted: hiding it is a preference, and re-hiding
 *    it on every reload is the chore the rail width already solved (PR #501).
 *  - `focus` — both side panes go (`.focus-mode`), the article takes the whole
 *    viewport. NOT persisted: it is a reading mode for one sitting, and a
 *    reload with no rail and no pane is a "where did everything go" moment; the
 *    strip's ⤢ and F bring it back in one act. Focus survives in-page navigation
 *    (a wikilink is a pushState, not a load) on purpose — the Atlas tab's
 *    restore-on-open rule would be the wrong one here, since following a link is
 *    the reading it was entered for.
 */

/** localStorage key. Versioned so a future shape change can start clean. */
export const PANES_KEY = "muninn.wiki.panes.v1";

/** Width of the collapsed strip's grid column; the CSS reads it interpolated. */
export const STRIP_WIDTH = 40;

/** Read the stored preference. Anything but the exact literal `collapsed` is
 *  "open"; the writer stores that literal or removes the key. */
export function parseStoredRightCollapsed(raw: string | null | undefined): boolean {
  return raw === "collapsed";
}

export type PaneKeyAction = "toggle-right" | "toggle-focus" | "exit-focus";

/** What the reader's single-key shortcuts read off a keydown. */
export interface ReaderKeyEvent {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  /** Tag name of the event target, upper- or lower-case. */
  targetTag?: string | null;
  /** Whether the target sits inside an editable region or a dialog. */
  targetEditable?: boolean;
  targetInDialog?: boolean;
}

export type PaneKeyEvent = ReaderKeyEvent;

/**
 * Is a single-key shortcut refused for this keydown? A modifier (⌘F is the
 * browser's find, ⌘G its find-next), key repeat, a modal dialog, and a typing
 * target — an input, a textarea, a select, contenteditable — where the key is
 * a character. The one ladder the reader's single keys, the /summaries rail and
 * the arrow keys of the page for a day share. The last two inject it with
 * `.toString()`, so it reads only its argument.
 */
export function readerKeyRefused(e: ReaderKeyEvent): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.targetInDialog) return true;
  const tag = (e.targetTag || "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || !!e.targetEditable;
}

/** What counts as an open modal or menu, anywhere on the page. Exported for
 *  the scripts that inject `modalOpen` with `.toString()`: the header's, the
 *  /summaries page's and the page for a day's. */
export const MODAL_SELECTOR = '[aria-modal="true"], dialog[open], [role="dialog"], [role="menu"]';

/**
 * Is a modal dialog or a menu open anywhere on the page — not only around the
 * focused element? The reader's one menu, the series ★ popover
 * (`role="menu"`), leaves focus on its opener or on its own input, and the
 * `g` key's ancestor test matches `[aria-modal]` and `dialog`, never a menu — so
 * with focus on the opener, only this page-wide check sees it open. "Open" is
 * "rendered": a closed menu or dialog kept in the DOM with `hidden` or
 * `display: none` has no client rects.
 */
export function modalOpen(root: Pick<ParentNode, "querySelectorAll">): boolean {
  return Array.prototype.some.call(root.querySelectorAll(MODAL_SELECTOR), (el: Element) => el.getClientRects().length > 0);
}

/** Is the header's menu, «More ▾» or a phone's «Menu» (native `<details>`), open? It carries no
 *  `role="menu"`, so {@link modalOpen} does not see it. */
export function navMenuOpen(root: Pick<ParentNode, "querySelector">): boolean {
  return !!root.querySelector("details.nav-dropdown[open]");
}

/** Close it. A focus inside goes to its button, which is still there to have it back. */
export function closeNavMenu(root: Pick<Document, "querySelectorAll" | "activeElement">): void {
  root.querySelectorAll<HTMLDetailsElement>("details.nav-dropdown[open]").forEach((d) => {
    if (d.contains(root.activeElement)) d.querySelector("summary")!.focus();
    d.open = false;
  });
}

/**
 * The {@link ReaderKeyEvent} of a real keydown, shared by the graph-card keys,
 * the find palette's `/`, the /summaries rail and the page for a day. `targetInDialog` is a dialog
 * around the target, or {@link modalOpen} anywhere on the page. The pane
 * toggles (`wiki-pane-toggle.ts`) still build their own literal, whose dialog
 * test is the target's ancestors only. The /summaries rail and the page for a
 * day inject this with `.toString()`, so it reads only the event, `document` and
 * `modalOpen`, which those scripts declare beside it.
 */
export function readerKeyEventOf(e: KeyboardEvent): ReaderKeyEvent & { shiftKey: boolean } {
  const t = e.target as HTMLElement | null;
  return {
    key: e.key,
    ctrlKey: e.ctrlKey,
    metaKey: e.metaKey,
    altKey: e.altKey,
    shiftKey: e.shiftKey,
    repeat: e.repeat,
    targetTag: t?.tagName ?? null,
    targetEditable: !!t?.isContentEditable,
    targetInDialog: !!t?.closest?.('[aria-modal="true"], dialog[open]') || modalOpen(document),
  };
}

/** `h` (or `H` under Caps Lock, never with Shift) goes to the wiki's start
 *  view, as the breadcrumb's wiki crumb does; refused where every reader key is. */
export function homeKeyGoes(e: ReaderKeyEvent & { shiftKey?: boolean }): boolean {
  if (readerKeyRefused(e) || e.shiftKey) return false;
  return e.key === "h" || e.key === "H";
}

/**
 * Which action a keydown maps to, or null. `]` toggles the right pane, `F`
 * toggles focus, `Escape` leaves focus. Every one of them is refused while the
 * reader is typing (an input, a textarea, contenteditable — `]` and `f` are
 * letters there), with a modifier held (⌘F is the browser's find), on key
 * repeat, and inside a modal dialog — the Share and Discuss dialogs are
 * `aria-modal`, and `f` on one of their buttons collapsed the reader behind the
 * scrim (measured in review).
 */
export function paneKeyAction(e: PaneKeyEvent): PaneKeyAction | null {
  if (readerKeyRefused(e)) return null;
  if (e.key === "]") return "toggle-right";
  if (e.key === "f" || e.key === "F") return "toggle-focus";
  if (e.key === "Escape") return "exit-focus";
  return null;
}
