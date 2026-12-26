/** The words, the markup and the CSS of the side panel on a wiki's first page. The behaviour is `wiki-start-side.ts`. */
import { isCalendarDay } from "../../../format/calendar-day.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import type { OpenNotes } from "../../../wiki/open-notes.ts";
import type { QuizOverviewNext } from "../../../wiki/quiz/overview.ts";
import { escHtml as esc } from "./escape.ts";
import { displayTitleOf, isMetaPage, type WikiListing } from "./wiki-filter.ts";

/** At this window width and under, the reader has no side pane. */
export const SIDE_PANE_HIDDEN_MAX = 1100;

/** What the server gives the page (`window.__WIKI_START_SIDE__`); null and false for a viewer outside `fag`. */
export interface WikiStartSide {
  /** The words the notes are found by, also their heading. */
  openNote: string | null;
  /** The wiki has a quiz this viewer settles answers in. */
  quiz: boolean;
}

/** The panel shows when its notes and numbers have come, or after this time without them. */
export const SIDE_WAIT_MS = 400;

/** What stands on the page until the page list comes. */
export const WIKI_LOADING_TEXT = "Loading wiki…";

export const NEWS_DAYS = 5;
export const NEWS_NAMES = 3;
export const NOTE_PAGES = 5;

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const NO = {
  region: "Nytt og ventende",
  news: "Nytt i wikien",
  noNews: "Ingenting nytt å vise.",
  newsLoading: "Henter det som er nytt …",
  newsFailed: "Det som er nytt kunne ikke hentes nå.",
  added: (n: number): string => (n === 1 ? "Ny side" : "Nye sider"),
  changed: "Oppdatert",
  more: (n: number) => `og ${n} til`,
  notes: (n: number, pages: number) => `${count(n, "merknad", "merknader")} på ${count(pages, "side", "sider")}.`,
  notesOn: (n: number) => count(n, "merknad", "merknader"),
  noNotes: "Ingen merknader venter.",
  loading: "Henter merknadene …",
  notesFailed: "Merknadene kunne ikke hentes nå.",
  showRest: (n: number) => `Vis ${count(n, "side", "sider")} til`,
  showFewer: "Vis færre",
  quiz: "Quiz",
  waiting: (n: number) => `${count(n, "svar", "svar")} venter på at fag bekrefter ${n === 1 ? "det" : "dem"}.`,
  picks: (n: number) => `${count(n, "spørsmål", "spørsmål")} trenger at fag velger svaret.`,
  openQuiz: "Åpne oversikten",
  quizLoading: "Henter tallene …",
  noQuiz: "Ingen svar venter på fag.",
  quizFailed: "Tallene kunne ikke hentes nå.",
};
export type StartSideWords = typeof NO;
const EN: StartSideWords = {
  region: "New and waiting",
  news: "What's new",
  noNews: "Nothing new to show.",
  newsLoading: "Fetching what is new …",
  newsFailed: "What is new could not be fetched right now.",
  added: (n) => (n === 1 ? "New page" : "New pages"),
  changed: "Updated",
  more: (n) => `and ${n} more`,
  notes: (n, pages) => `${count(n, "note", "notes")} on ${count(pages, "page", "pages")}.`,
  notesOn: (n) => count(n, "note", "notes"),
  noNotes: "No notes are waiting.",
  loading: "Fetching the notes …",
  notesFailed: "The notes could not be fetched right now.",
  showRest: (n) => `Show ${count(n, "more page", "more pages")}`,
  showFewer: "Show fewer",
  quiz: "Quiz",
  waiting: (n) => `${count(n, "answer waits", "answers wait")} for the experts to confirm ${n === 1 ? "it" : "them"}.`,
  picks: (n) => `${count(n, "question needs", "questions need")} the experts to pick the answer.`,
  openQuiz: "Open the overview",
  quizLoading: "Fetching the numbers …",
  noQuiz: "No answers wait for the experts.",
  quizFailed: "The numbers could not be fetched right now.",
};
export const startSideWords = (lang: QuestionLanguage): StartSideWords => (lang === "no" ? NO : EN);

// ── What is new ───────────────────────────────────────────────────────

export interface NewsDay {
  /** `YYYY-MM-DD`. */
  day: string;
  added: WikiListing[];
  changed: WikiListing[];
}

/** The stamp's day; a day the calendar does not have, or after today, counts as not there. */
const dayOf = (stamp: string | undefined, today: string): string | undefined => {
  const day = /^\d{4}-\d{2}-\d{2}(?!\d)/.exec(stamp ?? "")?.[0];
  return day && isCalendarDay(day) && day <= today ? day : undefined;
};

/** The last days something happened, newest first; on each, the pages most linked to first. */
export function newsDays(pages: readonly WikiListing[], today: string): NewsDay[] {
  const days = new Map<string, NewsDay>();
  for (const page of pages) {
    // The index gives an `.html` page its file's time as both dates: a copied file would be called new.
    // The wiki's own `index` and `log` pages change with every other page.
    if (page.culled || isMetaPage(page) || page.relPath.endsWith(".html")) continue;
    const created = dayOf(page.created, today);
    const day = dayOf(page.updated, today) ?? created;
    if (!day) continue;
    const at = days.get(day) ?? { day, added: [], changed: [] };
    days.set(day, at);
    (created === day ? at.added : at.changed).push(page);
  }
  const best = (a: WikiListing, b: WikiListing) => b.backlinkCount - a.backlinkCount || displayTitleOf(a).localeCompare(displayTitleOf(b), "nb");
  const newest = [...days.values()].sort((a, b) => (a.day < b.day ? 1 : -1)).slice(0, NEWS_DAYS);
  for (const d of newest) {
    d.added.sort(best);
    d.changed.sort(best);
  }
  return newest;
}

/** «13. desember», with the year when it is not this one. */
function dayText(day: string, lang: QuestionLanguage, today: string): string {
  const year = day.slice(0, 4) === today.slice(0, 4) ? undefined : ("numeric" as const);
  const date = new Date(`${day}T12:00:00Z`);
  return new Intl.DateTimeFormat(lang === "no" ? "nb-NO" : "en-GB", { day: "numeric", month: "long", year, timeZone: "UTC" }).format(date);
}

type HrefOf = (relPath: string) => string;
const pageLink = (relPath: string, title: string, hrefOf: HrefOf) =>
  `<a href="${esc(hrefOf(relPath))}" data-relpath="${esc(relPath)}">${esc(title)}</a>`;

export function newsHtml(pages: Fetched<readonly WikiListing[]>, today: string, lang: QuestionLanguage, hrefOf: HrefOf): string {
  const w = startSideWords(lang);
  if (pages === "loading" || pages === "failed") return `<h2>${esc(w.news)}</h2><p>${esc(pages === "loading" ? w.newsLoading : w.newsFailed)}</p>`;
  const names = (kind: "added" | "changed", label: string, list: WikiListing[]) =>
    list.length === 0
      ? ""
      : `<p data-side-item="${kind}">${esc(label)}: ${list.slice(0, NEWS_NAMES).map((p) => pageLink(p.relPath, displayTitleOf(p), hrefOf)).join(", ")}` +
        `${list.length > NEWS_NAMES ? ` ${esc(w.more(list.length - NEWS_NAMES))}` : ""}</p>`;
  const days = newsDays(pages, today);
  if (days.length === 0) return `<h2>${esc(w.news)}</h2><p>${esc(w.noNews)}</p>`;
  return (
    `<h2>${esc(w.news)}</h2><ol>` +
    days
      .map((d) => `<li data-side-item="${d.day}"><time datetime="${d.day}">${esc(dayText(d.day, lang, today))}</time>${names("added", w.added(d.added.length), d.added)}${names("changed", w.changed, d.changed)}</li>`)
      .join("") +
    "</ol>"
  );
}

// ── What waits for the experts ────────────────────────────────────────

/** A GET's answer: not here yet, the body, or not to be had. */
export type Fetched<T> = "loading" | "failed" | T;

/** `late`: they come after the panel was shown. They then take the room of the line that
 *  said so, and unfold when pressed: nothing in the panel or under it moves by itself. */
export function notesHtml(heading: string, notes: Fetched<OpenNotes>, all: boolean, lang: QuestionLanguage, hrefOf: HrefOf, late = false): string {
  const w = startSideWords(lang);
  const head = `<h2>${esc(heading.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase()))}</h2>`;
  const line = (text: string) => `${head}<p${late || notes === "loading" ? " data-side-room" : ""}>${esc(text)}</p>`;
  if (notes === "loading" || notes === "failed") return line(notes === "loading" ? w.loading : w.notesFailed);
  if (notes.notes === 0) return line(w.noNotes);
  const list = (pages: OpenNotes["pages"]) =>
    `<ul class="wiki-side-pages">${pages
      .map(
        (p) =>
          `<li>${pageLink(p.relPath, p.title, hrefOf)}<details data-note-page="${esc(p.relPath)}"><summary>${esc(w.notesOn(p.topics.length))}</summary>` +
          `<ul>${p.topics.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></details></li>`,
      )
      .join("")}</ul>`;
  const rest = notes.pages.slice(NOTE_PAGES);
  // The button stands before the pages it shows: they come where Tab goes next, and it stays where it was pressed.
  const pages =
    list(notes.pages.slice(0, NOTE_PAGES)) +
    (rest.length ? `<button type="button" data-note-rest aria-expanded="${all}">${esc(all ? w.showFewer : w.showRest(rest.length))}</button>${all ? list(rest) : ""}` : "");
  const sum = esc(w.notes(notes.notes, notes.pages.length));
  return late ? `${head}<details data-side-room data-note-page=""><summary>${sum}</summary>${pages}</details>` : `${head}<p>${sum}</p>${pages}`;
}

/** What waits for fag in the quiz. One with an objection or split picks is in neither number: the overview shows it. */
export function quizCounts(questions: readonly { next: QuizOverviewNext }[]): { waiting: number; picks: number } {
  return {
    waiting: questions.filter((q) => q.next === "waiting").length,
    picks: questions.filter((q) => q.next === "no-pick" || q.next === "one-pick").length,
  };
}

/** "" when nothing in the quiz waits for fag. `late` is as in {@link notesHtml}: one paragraph with the same room, whatever it says. */
export function quizHtml(counts: Fetched<{ waiting: number; picks: number }>, href: string, lang: QuestionLanguage, late = false): string {
  const w = startSideWords(lang);
  const lines =
    counts === "loading" ? [w.quizLoading] : counts === "failed" ? [w.quizFailed] : [counts.waiting ? w.waiting(counts.waiting) : "", counts.picks ? w.picks(counts.picks) : ""].filter(Boolean);
  if (lines.length === 0 && !late) return "";
  const said = late || counts === "loading" ? `<p data-side-room>${esc(lines.join(" ") || w.noQuiz)}</p>` : lines.map((l) => `<p>${esc(l)}</p>`).join("");
  return `<h2>${esc(w.quiz)}</h2>${said}<p><a href="${esc(href)}" data-quiz-open="overview">${esc(w.openQuiz)}</a></p>`;
}

export function startSideStyles(): string {
  return `
    .wiki-start-side { font-size: 13px; line-height: 1.5; color: var(--text-secondary); padding: 4px; overflow-wrap: anywhere; }
    .wiki-start-side section { margin-bottom: 22px; }
    .wiki-start-side section:empty { display: none; }
    .wiki-start-side h2 { margin: 0 0 6px; padding: 0; border: 0; font-size: 14px; font-weight: 600; color: var(--text-primary); }
    .wiki-start-side p { margin: 0 0 4px; }
    .wiki-start-side :is(ul, ol) { margin: 0; padding: 0; list-style: none; }
    .wiki-start-side section > ol > li, .wiki-side-pages > li { padding: 7px 0; border-top: 1px solid var(--border-primary); }
    .wiki-start-side a { color: var(--accent-light); text-decoration: none; }
    .wiki-start-side a:hover { text-decoration: underline; }
    .wiki-start-side time { font-size: 12px; color: var(--text-muted); }
    /* Not shown yet, and so is what stands under it in the page: it moves when the panel gets its height. */
    .wiki-start-side.waiting, .wiki-start-side.waiting ~ * { visibility: hidden; }
    .wiki-start-side [data-side-room] { min-height: 3em; margin: 0 0 4px; }
    .wiki-start-side [data-side="quiz"] [data-side-room] { min-height: 4.5em; }
    .wiki-start-side summary { cursor: pointer; font-size: 12px; color: var(--text-muted); }
    .wiki-start-side [data-side-room] > summary { font-size: inherit; color: inherit; }
    .wiki-start-side li details li { padding: 3px 0 3px 14px; }
    .wiki-start-side button { font: inherit; padding: 4px 11px; margin: 4px 0 8px; border-radius: 14px; border: 1px solid var(--border-secondary); background: var(--bg-panel); color: var(--text-secondary); cursor: pointer; }
    .wiki-start-side button:hover { border-color: var(--accent); color: var(--text-primary); }
    .wiki-start-side :is(a, summary, button):focus-visible { outline: 2px solid var(--accent-light); outline-offset: 2px; border-radius: 3px; }
    .wiki-start > .wiki-start-side { margin: 4px 0 24px; padding: 0; }
  `;
}
