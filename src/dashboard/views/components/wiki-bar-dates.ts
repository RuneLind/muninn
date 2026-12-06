/**
 * The top bar's dates (`renderBreadcrumb`): every slot `pageHeaderDates` gives,
 * for All and an explainer, and the one date Overview shows whether «Mer» is
 * open or closed (D8 in mimir `plans/muninn-wiki-page-header-more`). Pure: html out.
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

/** Every date slot, as one span: created, worked, updated, no session, touched. */
export function barDatesHtml(dates: WikiHeaderDates): string {
  const noSessionTitle = dates.ledgerReadDay ? ledgerReadTitle(dates.ledgerReadDay) : NO_SESSION_TITLE;
  const changedTitle = dates.ledgerReadDay ? ledgerReadTitle(dates.ledgerReadDay) : CHANGED_SINCE_TITLE;
  const slots: string[] = [];
  if (dates.created) slots.push("created " + esc(dates.created));
  if (dates.worked) {
    slots.push(`<span class="wiki-bc-worked" title="${esc(WORKED_SLOT_TITLE)}">worked ${esc(dates.worked)}</span>`);
  }
  if (dates.updated) {
    slots.push(
      dates.changedSince
        ? `<span class="wiki-bc-changed" title="${esc(changedTitle)}">updated ${esc(dates.updated)}</span>`
        : dates.noSession
          ? `<span class="wiki-bc-fallback" title="${esc(noSessionTitle)}">updated ${esc(dates.updated)}</span>`
          : "updated " + esc(dates.updated),
    );
  }
  if (dates.noSession) {
    slots.push(
      `<span class="wiki-bc-nosession" title="${esc(noSessionTitle)}">` +
        (dates.ledgerReadDay ? `ledger read ${esc(dates.ledgerReadDay)}` : "no session") +
        "</span>",
    );
  }
  // State T/T0 (D15): the window holds only touches or pass markers for this
  // page, so the dates above are not focused work — the mark names the touch.
  if (dates.touched) {
    slots.push(`<span class="wiki-bc-touched" title="${esc(touchedLine(dates.touched))}">touched ${esc(dates.touched.label)}</span>`);
  }
  return slots.length ? `<span class="${BAR_DATE_CLASS}">` + slots.join(" · ") + "</span>" : "";
}

/** Overview's one date: «worked 1 day ago» (marked «touched» on a
 *  touched-only page, D15), else touched, else updated, else created, with
 *  every slot in its title. Empty when the page has no date, and when it has
 *  no worked day but the status line already shows a date (`statusLineDated`:
 *  the frontmatter `updated`), so Overview never shows two different
 *  «updated» days. One text element: the first-screen measure counts each. */
export function barOneDateHtml(
  dates: WikiHeaderDates,
  lang: QuestionLanguage,
  now: Date,
  statusLineDated = false,
): string {
  const w = BAR_DATE_WORDS[lang];
  // State T/T0 (D15): the window holds only touches, so the worked day shows
  // marked «touched», as the rail and All's slots show it; with no worked day
  // a touch, like an update, gives way to a dated status line.
  const pick = dates.worked
    ? dates.touched
      ? { word: w.touched, day: dates.worked, cls: "" }
      : { word: w.worked, day: dates.worked, cls: " wiki-bc-worked" }
    : statusLineDated
      ? null
      : dates.touched
        ? { word: w.touched, day: dates.touched.label, cls: "" }
        : dates.updated
          ? { word: w.updated, day: dates.updated, cls: "" }
          : dates.created
            ? { word: w.created, day: dates.created, cls: "" }
            : null;
  if (!pick) return "";
  const all = [
    dates.created && `created ${dates.created}`,
    dates.worked && `worked ${dates.worked}`,
    dates.updated && `updated ${dates.updated}`,
    dates.touched && `touched ${dates.touched.label}`,
  ].filter(Boolean).join(" · ");
  return (
    `<span class="${BAR_DATE_ONE_CLASS}${pick.cls}" title="${esc(all)}">` +
    `${esc(pick.word)} ${esc(relativeDayWords(pick.day, lang, now))}</span>`
  );
}
