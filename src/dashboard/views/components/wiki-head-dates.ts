/// <reference lib="dom" />
/**
 * The article head's meta-row date span and source link, moved out of
 * `wiki-browser.ts` (D9 in mimir `plans/muninn-wiki-effort-line-and-page-chain`).
 *
 * The span reads «<created> · upd <updated>». When the page's worked day (the
 * listing's, `pageHeaderDates(...).worked`) is the day of «upd», the bar above
 * already names that day, so «· upd» is left out and the span's `title` names
 * both days (on a page with no created date the span is then empty, its
 * `title` kept). A page with no worked day keeps the span as it was.
 *
 * The worked gate can land after the head rendered (`workedGate` in
 * `wiki-browser.ts` is set by every listing), so {@link repaintHeadDates}
 * rebuilds the span in place; it carries the language it was built in.
 */
import { escHtml as esc } from "./escape.ts";
import { isSafeLinkHref } from "../../../format/safe-link-href.ts";
import { BAR_DATE_WORDS } from "../../../format/quiet-header.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import type { WikiListing } from "../../../wiki/core/wiki-filter.ts";

export const HEAD_DATES_CLASS = "wiki-dates";
const HEAD_DATES_ATTR = "data-head-dates";

type DatedPage = Pick<WikiListing, "created" | "updated">;

/** The span, or "" on a page with neither date. `worked`: the page's worked
 *  day (`YYYY-MM-DD`), when the listing knows one. */
export function headDatesHtml(m: DatedPage, worked: string | undefined, lang: QuestionLanguage): string {
  if (!m.created && !m.updated) return "";
  const created = m.created || "";
  const upd = m.updated && m.updated !== m.created ? m.updated : "";
  // Same day as the worked day the bar shows: «upd» only repeats it.
  const drop = !!upd && !!worked && upd.slice(0, 10) === worked.slice(0, 10);
  const w = BAR_DATE_WORDS[lang] ?? BAR_DATE_WORDS.en;
  const title = drop ? ` title="${esc(`${w.updated} ${upd} · ${w.worked} ${worked}`)}"` : "";
  return (
    `<span class="${HEAD_DATES_CLASS}" ${HEAD_DATES_ATTR}="${lang}"${title}>` +
    esc(created) +
    (upd && !drop ? " · upd " + esc(upd) : "") +
    `</span>`
  );
}

/** The head's «Open source ↗» link: frontmatter `url:` is any scheme an author
 *  or drafter wrote, so a link only when it is safe. */
export function sourceUrlHtml(m: Pick<WikiListing, "url">): string {
  return m.url && isSafeLinkHref(m.url)
    ? `<a class="wiki-source-url" href="${esc(m.url)}" target="_blank" rel="noopener">Open source ↗</a>`
    : "";
}

/** Rebuild the head's span under `root` for `m` with the worked day now known;
 *  a head without the span (no dates, or no article head) is left alone. */
export function repaintHeadDates(root: ParentNode | null, m: DatedPage, worked: string | undefined): void {
  const span = root?.querySelector<HTMLElement>(`.wiki-article-head .${HEAD_DATES_CLASS}[${HEAD_DATES_ATTR}]`);
  if (!span) return;
  const lang: QuestionLanguage = span.getAttribute(HEAD_DATES_ATTR) === "no" ? "no" : "en";
  const html = headDatesHtml(m, worked, lang);
  if (html && span.outerHTML !== html) span.outerHTML = html;
}
