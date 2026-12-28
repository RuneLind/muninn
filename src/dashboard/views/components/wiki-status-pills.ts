/// <reference lib="dom" />
/**
 * The page list's row markers: the `plan_status` pill (the rail and the effort
 * page) and the open-follow-ups flag (the rail and the article head's chips
 * row, `wiki-meta-chips.ts`). Importing it runs nothing.
 */
import { escHtml as esc } from "./escape.ts";
import { frameWords } from "./wiki-frame-words.ts";
import { pageFollowups, type WikiListing } from "./wiki-filter.ts";

/** A colored `plan_status` pill — the ONE spelling for the page list. The article
 *  head shows the state on its status line instead (header PR 2, D10). Empty
 *  string for a page without one. */
export function statusPillHtml(p: WikiListing): string {
  if (!p.plan_status) return "";
  // `status_note` arrives UNESCAPED from the server (free prose, no validator) —
  // esc() before it reaches this attribute sink.
  const note = [p.status_date, p.status_note].filter(Boolean).join(" — ");
  const title = note ? ` title="${esc(note)}"` : "";
  return `<span class="wiki-status plan-${esc(p.plan_status)}"${title}>${esc(frameWords().state(p.plan_status))}</span>`;
}

/** The open-follow-ups marker — deliberately separate from the status pill so the
 *  two axes stay distinguishable, and independent of `plan_status` (a page can
 *  declare follow-ups without a status). */
export function followupFlagHtml(p: WikiListing): string {
  return pageFollowups(p) === "open"
    ? `<span class="wiki-followup-flag" title="${frameWords().followups}">⚑</span>`
    : "";
}
