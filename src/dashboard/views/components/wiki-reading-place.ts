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

/** Whether `part` is drawn: what is hidden stands at 0. */
function shows(part: Element | Range): boolean {
  const { top, bottom } = part.getBoundingClientRect();
  return top !== 0 || bottom !== 0;
}

/** The first thing in `el` that reaches below `edge`: a part of its own, or a letter, since a paragraph here is bare text. */
function firstBelow(el: Element, edge: number): Element | Range | null {
  const letter = el.ownerDocument.createRange();
  for (const node of el.childNodes) {
    if (node.nodeType === 1 && (node as Element).getBoundingClientRect().bottom > edge) return node as Element;
    if (node.nodeType !== 3) continue;
    letter.selectNodeContents(node);
    if (letter.getBoundingClientRect().bottom <= edge) continue;
    for (let i = 0; i < node.nodeValue!.length; i++) {
      letter.setStart(node, i);
      letter.setEnd(node, i + 1);
      if (letter.getBoundingClientRect().bottom > edge) return letter;
    }
  }
  return null;
}

/** The part of `article` after `el`, also when `el` is the last one in its fold or box. */
function partAfter(el: Element, article: Element): Element | null {
  let at: Element | null = el;
  while (at && at !== article && !at.nextElementSibling) at = at.parentElement;
  return at && at !== article ? at.nextElementSibling : null;
}

/** Until when {@link goToTop} may be under way. */
let goingUntil = 0;

/** Scroll `wrap` smoothly to its top. Chrome takes at most 1.5 seconds. */
export function goToTop(wrap: HTMLElement): void {
  goingUntil = performance.now() + 2000;
  wrap.scrollTo({ top: 0, behavior: "smooth" });
}

/** Run `paint`, which may put something above the article in `wrap`, make it
 *  taller there or change the size of every part (a switch of lens): what stands at
 *  the pane's top edge stays where it is on the screen, except on the way to the top.
 *  When `paint` hides it, the next part takes its place. */
export function keepingText(wrap: HTMLElement, paint: () => void): void {
  const article = articleIn(wrap);
  const edge = wrap.getBoundingClientRect().top;
  // From the innermost part at the edge and out to the article, each with its top.
  const parts: { part: Element | Range; top: number }[] = [];
  for (let part: Element | Range | null = article && shows(article) ? article : null; part; ) {
    const { top } = part.getBoundingClientRect();
    parts.unshift({ part, top });
    const whole: boolean = !("children" in part) || part.matches("details:not([open])");
    part = whole ? null : firstBelow(part as Element, edge);
  }
  paint();
  let by = 0;
  for (const { part, top } of parts) {
    if (!("children" in part)) {
      if (!part.startContainer.isConnected || !shows(part)) continue;
      by = part.getBoundingClientRect().top - top;
      break;
    }
    if (!part.isConnected) continue;
    let next: Element | null = part;
    while (next && !shows(next)) next = partAfter(next, article!);
    if (next) by = next.getBoundingClientRect().top - (next === part ? top : Math.max(top, edge));
    break;
  }
  // Any write, also of the same place, ends a smooth scroll that is under way.
  if (by && performance.now() > goingUntil) wrap.scrollTop += by;
}

/** Where the last {@link switchingLens} began and ended. */
let lastSwitch: { article: Element | null; from: PaneAt; to: PaneAt } | null = null;
interface PaneAt { top: number; height: number }

/** Run `paint`, which shows the page in another lens, and keep the text in place.
 *  A reader who switches straight back is where they began, also when the part they
 *  read was hidden on the way. */
export function switchingLens(wrap: HTMLElement, paint: () => void): void {
  const at = (): PaneAt => ({ top: wrap.scrollTop, height: wrap.scrollHeight });
  const same = (a: PaneAt, b: PaneAt) => a.top === b.top && a.height === b.height;
  const article = articleIn(wrap);
  const from = at();
  const back = lastSwitch?.article === article && same(lastSwitch.to, from) ? lastSwitch.from : null;
  if (from.top > 0) keepingText(wrap, paint);
  else paint();
  if (back && wrap.scrollHeight === back.height) wrap.scrollTop = back.top;
  lastSwitch = { article, from, to: at() };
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
