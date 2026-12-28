/**
 * The rail's lens on screen (plan `muninn-wiki-rail-effort-headings`, D5–D7,
 * D10): the Overview/All switch and the «?» on the ACTIVITY heading, the «?»
 * popover's text, and the calm heading's first summary sentence. HTML strings
 * only; the controller paints them and `wiki-effort-popover.ts` shows the help.
 */

import { escHtml as esc } from "./escape.ts";
import { LENS_LABELS, type StoredLens } from "../../../format/reader-lens.ts";
import { sentenceBreaks } from "../../../format/report-top.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import { osloDay } from "../../../wiki/work-map/ids.ts";

const WORDS = {
  en: {
    group: "Rail lens",
    help: "What Activity shows",
    helpTitle: "About Activity",
    what: "Activity: the pages changed most recently in this wiki.",
    effort: (run: string) => `A heading is an effort: a group of pages the work-map agent made${run ? ` (map of ${run})` : ""}.`,
    theme: (run: string) => `A heading is a theme the theme map found${run ? ` (map of ${run})` : ""}.`,
    derived: "A page drawn under another page was derived from it.",
    moves: "✋ N: items in Needs you.",
    movesTheme: "✋ N: items worth a look.",
    states: "The coloured word is the effort's state: active, cooling, quiet, proposed, blocked or shipped.",
    statesTheme: "The coloured word is the theme's state: new, rising, steady or fading.",
    lens: "Overview is the calmer rail: three pages per effort and few marks. All shows every page and every mark.",
  },
  no: {
    group: "Visning i sidelisten",
    // The heading reads "Activity" in every language (`buildRail`), so the
    // help names it as it is on screen.
    help: "Hva Aktivitet viser",
    helpTitle: "Om Aktivitet",
    what: "Aktivitet: sidene som er endret sist i denne wikien.",
    effort: (run: string) => `En overskrift er en innsats: en gruppe sider som arbeidskart-agenten laget${run ? ` (kart fra ${run})` : ""}.`,
    theme: (run: string) => `En overskrift er et tema som temakartet fant${run ? ` (kart fra ${run})` : ""}.`,
    derived: "En side under en annen side er avledet fra den.",
    moves: "✋ N: punkter som venter på deg.",
    movesTheme: "✋ N: punkter verdt en titt.",
    states: "Det fargede ordet er innsatsens tilstand: aktiv, hviler, stille, foreslått, blokkert eller levert.",
    statesTheme: "Det fargede ordet er temaets tilstand: ny, økende, jevn eller avtagende.",
    lens: "Oversikt er den roligere sidelisten: tre sider per innsats og få merker. Alt viser alle sider og alle merker.",
  },
} as const;

/** The switch and the «?», for the ACTIVITY heading while an effort fold draws. */
export function railLensControlsHtml(lens: StoredLens, lang: QuestionLanguage, helpOpen: boolean): string {
  const w = WORDS[lang];
  const labels = LENS_LABELS[lang];
  const btn = (l: StoredLens) =>
    `<button type="button" class="wiki-rail-lens-btn" data-rail-lens="${l}" aria-pressed="${l === lens ? "true" : "false"}">${esc(labels[l])}</button>`;
  return (
    `<span class="wiki-rail-lens" role="group" aria-label="${esc(w.group)}">${btn("overview")}${btn("all")}</span>` +
    `<button type="button" class="wiki-rail-help" data-rail-help aria-haspopup="dialog" aria-expanded="${helpOpen ? "true" : "false"}"` +
    ` aria-label="${esc(w.help)}" title="${esc(w.help)}">?</button>`
  );
}

/** The «?» popover: what Activity is, what a heading, a page under a page, ✋
 *  and the state words mean, and what Overview is (D7), in the wiki's
 *  language; a themes map in its own words (D10). `runAtMs`: the map's run. */
export function railHelpHtml(lang: QuestionLanguage, themes: boolean, runAtMs: number | null): { html: string; label: string } {
  const w = WORDS[lang];
  const run = runAtMs ? osloDay(runAtMs) : "";
  const lines = [
    w.what,
    themes ? w.theme(run) : w.effort(run),
    ...(themes ? [] : [w.derived]),
    themes ? w.movesTheme : w.moves,
    themes ? w.statesTheme : w.states,
    w.lens,
  ];
  return {
    html: `<div class="wiki-effort-pop-head"><span class="wiki-effort-pop-name">${esc(w.helpTitle)}</span></div>` + lines.map((l) => `<p>${esc(l)}</p>`).join(""),
    label: w.helpTitle,
  };
}

/** The first sentence of a summary, for the calm heading's second line (D3). */
export function firstSummarySentence(text: string): string {
  const t = text.trim();
  const at = sentenceBreaks(t, 1)[0];
  return at ? t.slice(0, at).trim() : t;
}
