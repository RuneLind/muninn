/**
 * Connections' *Moved with* section (D10, stale check PR 1): the pages
 * committed together with the open page in non-sweep commits over 28 days,
 * as `/api/wiki/page` answers them (`stale.ts`'s `movedWith`). Pure and
 * DOM-free, so a test can load it without DOM globals.
 */
import { escHtml as esc } from "./escape.ts";
import { frameWords } from "./wiki-frame-words.ts";
import { connItemHtml } from "./wiki-cull-view.ts";
import type { WikiListing } from "./wiki-filter.ts";

/** A row of the page payload's `movedWith`: a listing plus its commit count. */
export type MovedWithListing = WikiListing & { movedN: number };

/** The section, or "" when there is nothing to show (no git, an older server,
 *  or no shared commit). Each row is a {@link connItemHtml} row — clickable
 *  by `data-relpath`, culled pages marked — with its ×N count. */
export function movedWithSectionHtml(items: readonly MovedWithListing[] | undefined, titleOf: (p: WikiListing) => string): string {
  if (!items?.length) return "";
  let html = `<div class="wiki-conn-section wiki-moved-with"><div class="wiki-conn-title" title="${esc(frameWords().movedWithTitle)}">${frameWords().movedWith} (${items.length})</div>`;
  for (const p of items) {
    const n = p.movedN;
    html += connItemHtml(p, titleOf(p), `<span class="wiki-moved-n" title="${frameWords().sharedCommits(n)}">×${n}</span>`);
  }
  return html + "</div>";
}
