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
 *
 * A fresh render opens the viewer's own «Oppfølging» lanes and folds a status
 * block's rows after the third (reader calm PR 2), both above most of the page,
 * so the place also keeps each lane's open state and each status block's
 * «Vis alle» state; the shell hands them to the render as an in-place reload
 * does ({@link keptByPlace}), before the scroll is restored.
 */

import { laneOpenState, type LaneOpenState } from "./wiki-report-blocks.ts";
import { statusRowsShown } from "./wiki-lens.ts";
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
  /** Each «Oppfølging» lane's open state, by lane key ({@link laneOpenState});
   *  absent when the page has no lane. */
  lanes?: [string, boolean][];
  /** Each status block's expanded state, by block index ({@link statusRowsShown});
   *  absent when the page has none. */
  statusRows?: boolean[];
}

function articleIn(wrap: Element): Element | null {
  return wrap.querySelector(":scope > .wiki-article");
}

/** Until when {@link goToTop} may be under way. */
let goingUntil = 0;

/** Scroll `wrap` smoothly to its top. Chrome takes at most 1.5 seconds. */
export function goToTop(wrap: HTMLElement): void {
  goingUntil = performance.now() + 2000;
  wrap.scrollTo({ top: 0, behavior: "smooth" });
}

/** Run `paint`, which may put something above the article in `wrap` or make it
 *  taller there: what stands at the pane's top edge stays where it is on the screen,
 *  except on the way to the top. */
export function keepingText(wrap: HTMLElement, paint: () => void): void {
  const article = articleIn(wrap);
  const edge = wrap.getBoundingClientRect().top;
  const at = article && ([...article.children].find((el) => el.getBoundingClientRect().bottom > edge) ?? article);
  const top = at?.getBoundingClientRect().top ?? 0;
  paint();
  const by = at?.isConnected ? at.getBoundingClientRect().top - top : 0;
  // Any write, also of the same place, ends a smooth scroll that is under way.
  if (by && performance.now() > goingUntil) wrap.scrollTop += by;
}

/** Something drawn in the article, and how far below the pane's top it stands. */
interface Held {
  part: Element | Range;
  at: number;
  /** `at` when it was first held. */
  first: number;
}

/** What the last switch of lens held, and where it left the pane. */
let lastHeld: (Held & { article: Element; scroll: number }) | null = null;

function drawn(part: Element | Range): boolean {
  const { width, height } = part.getBoundingClientRect();
  return width > 0 || height > 0;
}

/** The first letter of `el`'s own text on the line at `y`. */
function letterAt(el: Element, y: number): Range | null {
  const range = el.ownerDocument.createRange();
  const reaches = () => {
    const { top, bottom } = range.getBoundingClientRect();
    return top <= y && bottom > y;
  };
  for (const node of el.childNodes) {
    if (node.nodeType !== 3) continue;
    range.selectNodeContents(node);
    if (!reaches()) continue;
    // By halves: a code block can be one text of 20,000 letters.
    let from = 0;
    let to = node.nodeValue!.length - 1;
    while (from < to) {
      const mid = (from + to) >> 1;
      range.setStart(node, from);
      range.setEnd(node, mid + 1);
      if (range.getBoundingClientRect().bottom > y) to = mid;
      else from = mid + 1;
    }
    range.setStart(node, from);
    range.setEnd(node, from + 1);
    if (reaches()) return range;
  }
  return null;
}

/** Whether `el` stays put when the pane scrolls. */
function staysPut(el: Element, article: Element): boolean {
  for (let at: Element | null = el; at && at !== article; at = at.parentElement) {
    if (/sticky|fixed/.test(getComputedStyle(at).position)) return true;
  }
  return false;
}

/** The letters and pictures on the screen from the pane's top and down: the other lens may hide the first. */
function partsOnScreen(wrap: HTMLElement, article: Element): Held[] {
  const pane = wrap.getBoundingClientRect();
  const x = pane.left + pane.width / 2;
  const parts: Held[] = [];
  for (let y = pane.top + 4; y < pane.bottom; y += 12) {
    // Also under a menu or the list of pages, which can lie over the text.
    const el = article.ownerDocument.elementsFromPoint(x, y).find((e) => article.contains(e));
    if (!el || staysPut(el, article)) continue;
    const part = letterAt(el, y) ?? (el.childElementCount || el.textContent?.trim() ? null : el);
    if (!part) continue;
    const at = part.getBoundingClientRect().top - pane.top;
    parts.push({ part, at, first: at });
  }
  return parts;
}

/** Run `paint`, which shows the page in another lens, and keep what stands at the
 *  pane's top where it is. The lenses differ in width and in the size of the letters,
 *  so no browser does. A switch back holds the same letter, so the place never drifts. */
export function switchingLens(wrap: HTMLElement, paint: () => void): void {
  const article = articleIn(wrap);
  const last = lastHeld && lastHeld.article === article ? lastHeld : null;
  const unmoved = last !== null && wrap.scrollTop === last.scroll;
  if (!article || (wrap.scrollTop === 0 && !unmoved)) {
    lastHeld = null;
    paint();
    return;
  }
  const parts = partsOnScreen(wrap, article);
  const below = (part: Element | Range) => part.getBoundingClientRect().top - wrap.getBoundingClientRect().top;
  if (last) {
    // From where it was meant to stand: the pane rounds to whole pixels, which adds up,
    // and at the page's end it could not go far enough.
    const at = last.at - (wrap.scrollTop - last.scroll);
    const near = drawn(last.part) && Math.abs(at - last.first) < 60 && Math.abs(below(last.part) - at) < 2;
    if (unmoved || near) parts.unshift({ ...last, at });
  }
  paint();
  const held = parts.find(({ part }) => drawn(part));
  const by = held ? below(held.part) - held.at : 0;
  if (by && performance.now() > goingUntil) wrap.scrollTop += by;
  // With nothing in common on the screen, the way back still finds the place.
  const keep = held ?? parts[0];
  lastHeld = keep ? { ...keep, article, scroll: wrap.scrollTop } : null;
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
  const lanes = [...laneOpenState(article)];
  const statusRows = statusRowsShown(article);
  return {
    relPath,
    hash,
    folds,
    scrollTop: Math.max(0, Math.round(wrap.scrollTop)),
    ...(lanes.length ? { lanes } : {}),
    ...(statusRows.length ? { statusRows } : {}),
  };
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
  const { lanes, statusRows } = p as Record<string, unknown>;
  const laneOk = (e: unknown) => Array.isArray(e) && e.length === 2 && typeof e[0] === "string" && typeof e[1] === "boolean";
  if (lanes !== undefined && !(Array.isArray(lanes) && lanes.every(laneOk))) return null;
  if (statusRows !== undefined && !(Array.isArray(statusRows) && statusRows.every((b) => typeof b === "boolean"))) return null;
  return {
    relPath,
    hash,
    folds: folds as number[],
    scrollTop,
    ...(lanes ? { lanes: lanes as [string, boolean][] } : {}),
    ...(statusRows ? { statusRows: statusRows as boolean[] } : {}),
  };
}

/** The lane and status-row state `place` hands the render of `relPath` at
 *  `hash`, as an in-place reload hands its own; null when the place is another
 *  page's or another text's (that page opens as authored). */
export function keptByPlace(place: ReadingPlace | null, relPath: string | null, hash: string | null): { lanes?: LaneOpenState; statusRows?: readonly boolean[] } | null {
  if (!place || place.relPath !== relPath || place.hash !== hash) return null;
  return { lanes: new Map(place.lanes ?? []), statusRows: place.statusRows ?? [] };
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
