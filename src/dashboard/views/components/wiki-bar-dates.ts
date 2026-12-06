/**
 * The top bar's dates (`renderBreadcrumb`), on row 1 after the trail in every
 * lens: every slot `pageHeaderDates` gives, or the one date (D8 in mimir
 * `plans/muninn-wiki-page-header-more`), as `placeBarRow1` in
 * `wiki-quiet-header.ts` measures what fits. Pure: html out.
 */

import { escHtml as esc } from "./escape.ts";
import { touchedLine, type WikiHeaderDates } from "../../../wiki/core/wiki-filter.ts";
import { BAR_DATE_WORDS, relativeDayWords } from "../../../format/quiet-header.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";

const CHANGED_SINCE_TITLE =
  "Changed after the last session by something the ledger does not record: a hand edit, a script, a lint or sync commit";
const ledgerReadTitle = (day: string) =>
  `The session ledger was last read ${day}; this page changed after that, so whether a session wrote it is not known yet.`;
const NO_SESSION_TITLE =
  "No agent session write is recorded for this page (bulk passes are not counted). The date is the file's own.";
const WORKED_SLOT_TITLE = "The day an agent session last wrote this page (claude-usage's session ledger)";

export const BAR_DATE_CLASS = "wiki-bc-date";
export const BAR_DATE_ONE_CLASS = "wiki-bc-date-one";

/** Every date slot, as one span, on row 1 after the trail where the bar is
 *  wide (header follow-up): created, worked, updated, no session, touched,
 *  each day in few characters (`relativeDayWords`), every day as written in
 *  the span's title. A page created on its worked day reads «created & worked
 *  <day>». A plain slot is text, not an element: the first-screen measure
 *  counts each element that holds text. */
export function barDatesHtml(dates: WikiHeaderDates, lang: QuestionLanguage, now: Date): string {
  const w = BAR_DATE_WORDS[lang];
  const day = (d: string) => esc(relativeDayWords(d, lang, now));
  const noSessionTitle = dates.ledgerReadDay ? ledgerReadTitle(dates.ledgerReadDay) : NO_SESSION_TITLE;
  const changedTitle = dates.ledgerReadDay ? ledgerReadTitle(dates.ledgerReadDay) : CHANGED_SINCE_TITLE;
  const slots: string[] = [];
  if (dates.created) slots.push(`${esc(w.created)} ${day(dates.created)}`);
  if (dates.worked) {
    const word = dates.createdSameDay ? w.createdWorked : w.worked;
    slots.push(`<span class="wiki-bc-worked" title="${esc(WORKED_SLOT_TITLE)}">${esc(word)} ${day(dates.worked)}</span>`);
  }
  if (dates.updated) {
    const text = `${esc(w.updated)} ${day(dates.updated)}`;
    slots.push(
      dates.changedSince
        ? `<span class="wiki-bc-changed" title="${esc(changedTitle)}">${text}</span>`
        : dates.noSession
          ? `<span class="wiki-bc-fallback" title="${esc(noSessionTitle)}">${text}</span>`
          : text,
    );
  }
  if (dates.noSession) {
    slots.push(
      `<span class="wiki-bc-nosession" title="${esc(noSessionTitle)}">` +
        (dates.ledgerReadDay ? `${esc(w.ledgerRead)} ${day(dates.ledgerReadDay)}` : esc(w.noSession)) +
        "</span>",
    );
  }
  // State T/T0 (D15): the window holds only touches or pass markers for this
  // page, so the dates above are not focused work — the mark names the touch.
  if (dates.touched) {
    slots.push(`<span class="wiki-bc-touched" title="${esc(touchedLine(dates.touched))}">${esc(w.touched)} ${day(dates.touched.label)}</span>`);
  }
  return slots.length ? `<span class="${BAR_DATE_CLASS}" title="${esc(datesTitle(dates, lang))}">` + slots.join(" · ") + "</span>" : "";
}

/** Every day as written, in the wiki's language: the dates' hover text. The
 *  touch's explanation (`touchedLine`) is English, as the rail's is. */
function datesTitle(dates: WikiHeaderDates, lang: QuestionLanguage): string {
  const w = BAR_DATE_WORDS[lang];
  return [
    dates.created && `${w.created} ${dates.created}`,
    dates.worked && `${dates.createdSameDay ? w.createdWorked : w.worked} ${dates.worked}`,
    dates.updated && `${w.updated} ${dates.updated}`,
    dates.touched && touchedLine(dates.touched),
  ].filter(Boolean).join(" · ");
}

/** D8's one date, where row 1 has no room for every slot (`placeBarRow1`): «worked today», else updated,
 *  else created, with a dotted mark on a touched-only page (D15, as the rail
 *  marks it), with every slot in its title. Empty when the page has no date.
 *  One text element: the first-screen measure counts each. */
export function barOneDateHtml(dates: WikiHeaderDates, lang: QuestionLanguage, now: Date): string {
  const w = BAR_DATE_WORDS[lang];
  // The rail's rule (`workedChip`, D15): the page's real date — worked, else
  // updated, else created — never the touch's own day. A touch (state T/T0)
  // is a dotted mark, and the title names it; the word stays the date's own.
  const pick = dates.worked
    ? { word: dates.createdSameDay ? w.createdWorked : w.worked, day: dates.worked, cls: " wiki-bc-worked" }
    : dates.updated
      ? { word: w.updated, day: dates.updated, cls: "" }
      : dates.created
        ? { word: w.created, day: dates.created, cls: "" }
        : null;
  if (!pick) return "";
  if (dates.touched) pick.cls += " wiki-bc-date-touched";
  return (
    `<span class="${BAR_DATE_ONE_CLASS}${pick.cls}" title="${esc(datesTitle(dates, lang))}">` +
    `${esc(pick.word)} ${esc(relativeDayWords(pick.day, lang, now))}</span>`
  );
}
