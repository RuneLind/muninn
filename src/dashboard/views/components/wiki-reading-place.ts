/// <reference lib="dom" />
/**
 * Where the reader was on a page: which folds were open and how far down the
 * pane was scrolled. The shell writes it into the page's own history entry as
 * the reader works, and Back/Forward to that entry puts it back. A fresh open
 * or a reload starts from the page as authored (the folds the author left
 * open, scrolled to the top): only a return through history restores.
 *
 * A fold is named by its index among the article's `details.fold`, a peek
 * card's copies left out (a peek sits inside the article and comes and goes),
 * so the place is only good for the same page text: it carries the page hash,
 * and a page edited since is opened as authored.
 */

import { PEEK_CLASS } from "./wiki-ref-dom.ts";

/** The article's own folds, in document order. */
function articleFolds(article: Element): HTMLDetailsElement[] {
  return Array.from(article.querySelectorAll<HTMLDetailsElement>("details.fold")).filter((f) => !f.closest(`.${PEEK_CLASS}`));
}

/** The `history.state` key the place is kept under. */
export const READING_PLACE_KEY = "readingPlace";

export interface ReadingPlace {
  relPath: string;
  /** The page hash it was taken on; null when the server sent none. */
  hash: string | null;
  /** Indexes of the open folds, in document order. */
  folds: number[];
  scrollTop: number;
}

function articleIn(wrap: Element): Element | null {
  return wrap.querySelector(":scope > .wiki-article");
}

/** The place on the page shown in `wrap`; null when it shows no article
 *  (an explainer, an Ask answer, the start page). */
export function snapshotReadingPlace(wrap: Element, relPath: string, hash: string | null): ReadingPlace | null {
  const article = articleIn(wrap);
  if (!article) return null;
  const folds: number[] = [];
  articleFolds(article).forEach((f, i) => {
    if (f.open) folds.push(i);
  });
  return { relPath, hash, folds, scrollTop: Math.max(0, Math.round(wrap.scrollTop)) };
}

/** The place kept in a history state, or null when it holds none or a
 *  malformed one. */
export function readingPlaceIn(state: unknown): ReadingPlace | null {
  if (!state || typeof state !== "object") return null;
  const p = (state as Record<string, unknown>)[READING_PLACE_KEY];
  if (!p || typeof p !== "object") return null;
  const { relPath, hash, folds, scrollTop } = p as Record<string, unknown>;
  if (typeof relPath !== "string" || !(hash === null || typeof hash === "string")) return null;
  if (!Array.isArray(folds) || !folds.every((n) => Number.isInteger(n) && n >= 0)) return null;
  if (typeof scrollTop !== "number" || !Number.isFinite(scrollTop)) return null;
  return { relPath, hash, folds: folds as number[], scrollTop };
}

/** Whether this document was loaded by Back/Forward (a return from another
 *  dashboard page), so boot restores the entry's place as popstate does. */
export function documentCameBack(): boolean {
  const nav = globalThis.performance?.getEntriesByType?.("navigation")?.[0] as PerformanceNavigationTiming | undefined;
  return nav?.type === "back_forward";
}

/** `state` with `place` kept in it, everything else as it was. */
export function withReadingPlace(state: unknown, place: ReadingPlace): Record<string, unknown> {
  const base = state && typeof state === "object" ? (state as Record<string, unknown>) : {};
  return { ...base, [READING_PLACE_KEY]: place };
}

/** Put `place` back on the page in `wrap` when it was taken on this page and
 *  this text: each fold open or closed as it was, and the scroll. False, and
 *  nothing changes, otherwise. */
export function restoreReadingPlace(wrap: HTMLElement, place: ReadingPlace, relPath: string, hash: string | null): boolean {
  if (place.relPath !== relPath || place.hash !== hash) return false;
  const article = articleIn(wrap);
  if (!article) return false;
  const open = new Set(place.folds);
  articleFolds(article).forEach((f, i) => {
    f.open = open.has(i);
  });
  wrap.scrollTop = place.scrollTop;
  return true;
}
