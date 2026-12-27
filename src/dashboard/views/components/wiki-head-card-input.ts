/// <reference lib="dom" />
/**
 * The head card's input, built from the reader's state outside the shell, so
 * `wiki-browser.ts`'s `seriesStripHtml` stays one call (D2–D4 in mimir
 * `plans/muninn-wiki-effort-line-and-page-chain`): the wiki's language, the
 * open page's provenance answer, the fold state per lens and the lens on screen.
 *
 * The provenance answer is held here, keyed by the page's relPath and the view
 * it landed in: the article controller hands each answer over
 * ({@link holdHeadCost}) and the card reads it only while that view is live and
 * that page is the one asked about, so one page's cost never paints on
 * another's card.
 */

import type { ProvenancePayload } from "../../../wiki/provenance.ts";
import type { AnyWorkMap } from "../../../wiki/work-map/join.ts";
import type { WikiListing } from "./wiki-filter.ts";
import { storedHeadFold, type HeadCardInput } from "./wiki-head-card.ts";
import { lensOf } from "./wiki-lens.ts";
import { normalizeRel } from "./wiki-nav.ts";
import { viewIsLive, viewToken } from "./wiki-pane-view.ts";
import { railLanguage } from "./wiki-rail-lens.ts";
import { seriesEditBtnHtml } from "./wiki-series-menu.ts";
import { getWorkMapSlim } from "./wiki-shell-state.ts";
import { workMapSettledSet } from "./wiki-start-cards.ts";

/** The last provenance answer for the open page, or null (none, a failed load). */
let held: { relPath: string; view: number; p: ProvenancePayload | null } | null = null;

/** Keep `p` as `relPath`'s answer in the current view. */
export function holdHeadCost(relPath: string, p: ProvenancePayload | null): void {
  held = { relPath: normalizeRel(relPath), view: viewToken(), p };
}

/** The held answer for `relPath`, or null when it is another page's or from
 *  a view that is no longer on screen. */
export function heldHeadCost(relPath: string): ProvenancePayload | null {
  return held && held.relPath === normalizeRel(relPath) && viewIsLive(held.view) ? held.p : null;
}

/** What the shell knows: the page, the listing, the clock, the cached map,
 *  the reader URL builder and whether «edit series» may be offered. */
export interface HeadCardShell {
  page: WikiListing;
  pages: readonly WikiListing[];
  now: number;
  map: AnyWorkMap | null;
  hrefFor: (rel: string) => string;
  editable: boolean;
}

/** The whole `HeadCardInput` for `s.page`. */
export function headCardInput({ editable, ...s }: HeadCardShell): HeadCardInput {
  const lang = railLanguage();
  return {
    ...s,
    doneFor: () => (s.map ? workMapSettledSet(s.map) : new Set()),
    editHtml: editable ? seriesEditBtnHtml(s.page.relPath, lang) : "",
    lang,
    cost: heldHeadCost(s.page.relPath),
    fold: storedHeadFold(),
    slim: getWorkMapSlim(),
    // The lens on screen, for a repaint. A new page's head is built while the
    // page before is on screen: `wireAbout` and `applyHeaderLens` set its line
    // right in the same task (D3).
    lens: typeof document === "undefined" ? null : lensOf(document.querySelector("#articleWrap .wiki-article")),
  };
}
