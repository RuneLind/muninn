/// <reference lib="dom" />
/**
 * The article head's meta-row date span and source link, moved out of
 * `wiki-browser.ts` (D9 in mimir `plans/muninn-wiki-effort-line-and-page-chain`).
 *
 * The span reads «<created> · upd <updated>». When the page's worked day (the
 * listing's, `pageHeaderDates(...).worked`) is the day of «upd», the bar above
 * already names that day, so «· upd» is left out and the span's `title` names
 * both days. A page with no worked day keeps the span as it was.
 *
 * The dropped «· upd» stays in the span as a `hidden` child marked
 * `data-head-dropped`, and with no created date left to show the span itself
 * is `hidden`, so the meta row keeps one flex gap (F3 on #964). The HTML
 * export has no bar, so its clean step un-hides both (`unDropHeadDates`).
 *
 * The worked gate can land after the head rendered (`workedGate` in
 * `wiki-browser.ts` is set by every listing), so {@link repaintHeadDates}
 * rebuilds the span in place; it carries the language it was built in.
 */
import { escHtml as esc } from "./escape.ts";
import { frameWords } from "./wiki-frame-words.ts";
import { isSafeLinkHref } from "../../../format/safe-link-href.ts";
import { BAR_DATE_WORDS } from "../../../format/quiet-header.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import type { WikiListing } from "../../../wiki/core/wiki-filter.ts";

export const HEAD_DATES_CLASS = "wiki-dates";
const HEAD_DATES_ATTR = "data-head-dates";
const HEAD_DROPPED_ATTR = "data-head-dropped";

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
  const updHtml = upd ? ` · ${frameWords(lang).updated} ${esc(upd)}` : "";
  return (
    `<span class="${HEAD_DATES_CLASS}" ${HEAD_DATES_ATTR}="${lang}"${drop && !created ? " hidden" : ""}${title}>` +
    esc(created) +
    (drop ? `<span ${HEAD_DROPPED_ATTR} hidden>${updHtml}</span>` : updHtml) +
    `</span>`
  );
}

/** The export's view of the span (no bar beside it): every dropped «upd»
 *  shown again, with its span. Typed by shape: the exporter's root is happy-dom's. */
type Attrs = { removeAttribute(name: string): void };
export function unDropHeadDates(root: { querySelectorAll(sel: string): { forEach(f: (d: Attrs & { parentElement: Attrs | null }) => void): void } }): void {
  root.querySelectorAll(`.${HEAD_DATES_CLASS} [${HEAD_DROPPED_ATTR}]`).forEach((d) => {
    d.removeAttribute("hidden");
    d.removeAttribute(HEAD_DROPPED_ATTR);
    d.parentElement?.removeAttribute("hidden");
  });
}

/** The head's «Open source ↗» link: frontmatter `url:` is any scheme an author
 *  or drafter wrote, so a link only when it is safe. */
export function sourceUrlHtml(m: Pick<WikiListing, "url">): string {
  return m.url && isSafeLinkHref(m.url)
    ? `<a class="wiki-source-url" href="${esc(m.url)}" target="_blank" rel="noopener">${frameWords().openSource}</a>`
    : "";
}

/** Rebuild the head's span under `root` for `m` with the worked day now known;
 *  a head without the span (no dates, or no article head) is left alone. */
export function repaintHeadDates(root: ParentNode | null, m: DatedPage, worked: string | undefined): void {
  const span = root?.querySelector<HTMLElement>(`.wiki-article-head .${HEAD_DATES_CLASS}[${HEAD_DATES_ATTR}]`);
  if (!span) return;
  const lang: QuestionLanguage = span.getAttribute(HEAD_DATES_ATTR) === "no" ? "no" : "en";
  const html = headDatesHtml(m, worked, lang);
  if (!html) return;
  // Compared as the DOM serializes it (bare `hidden` reads back `hidden=""`),
  // so an unchanged span stays in place and a hovered title stays open.
  const parsed = span.ownerDocument.createElement("template");
  parsed.innerHTML = html;
  if (span.outerHTML !== parsed.innerHTML) span.outerHTML = html;
}
