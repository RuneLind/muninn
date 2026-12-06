/**
 * The words of the reader's quiet header ("A — quiet header"): the status
 * line under the title, «Om siden», «Mer» and its legend. Pure and
 * browser-safe; the DOM half is `views/components/wiki-quiet-header.ts`.
 */

import type { QuestionLanguage } from "./question-labels.ts";
import type { IdLabels } from "./reader-lens.ts";
import { daysSince, isCalendarDay } from "./calendar-day.ts";
import { LENS_LABELS } from "./reader-lens.ts";

type Lang = QuestionLanguage;

/** One word per `plan_status` value the repo knows (`PLAN_STATUS_VALUES` in
 *  `src/wiki/store.ts`, `PLAN_STATUSES` in `src/plans/constants.ts`). */
export const PLAN_STATE_WORDS: Record<Lang, Record<string, string>> = {
  no: {
    proposed: "Foreslått",
    ready: "Klar",
    "in-flight": "Pågår",
    blocked: "Blokkert",
    shipped: "Levert",
    superseded: "Erstattet",
    abandoned: "Avbrutt",
  },
  en: {
    proposed: "Proposed",
    ready: "Ready",
    "in-flight": "In flight",
    blocked: "Blocked",
    shipped: "Shipped",
    superseded: "Superseded",
    abandoned: "Abandoned",
  },
};

/** The status line's state word; a value with no entry prints as written,
 *  and no status gives null (no state item). */
export function planStateWord(status: string | null | undefined, lang: Lang): string | null {
  const s = status?.trim();
  if (!s) return null;
  return Object.hasOwn(PLAN_STATE_WORDS[lang], s) ? PLAN_STATE_WORDS[lang][s]! : s;
}

const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/;

/** The status line's date: «oppdatert 16.11» in `now`'s year, «oppdatert
 *  16.11.2025» otherwise; "updated 2026-11-16" in English. A value that is not
 *  a calendar day (`2026-13-45` included) prints as written; none gives null. */
export function updatedWords(date: string | null | undefined, lang: Lang, now: Date): string | null {
  const d = date?.trim();
  if (!d) return null;
  const hit = ISO_DAY_RE.exec(d);
  const m = hit && isCalendarDay(`${hit[1]}-${hit[2]}-${hit[3]}`) ? hit : null;
  if (lang === "en") return `updated ${m ? `${m[1]}-${m[2]}-${m[3]}` : d}`;
  if (!m) return `oppdatert ${d}`;
  return `oppdatert ${m[3]}.${m[2]}${Number(m[1]) === now.getFullYear() ? "" : `.${m[1]}`}`;
}

/** How many days a plan has been in its state (D6 in mimir
 *  `plans/muninn-wiki-page-header-more`): from `status_date`, on any status
 *  but `proposed`. Null with no status, no or unreadable date, or a future one. */
export function statusAgeDays(
  status: string | null | undefined,
  statusDate: string | null | undefined,
  now: Date,
): number | null {
  const s = status?.trim();
  if (!s || s === "proposed") return null;
  const hit = ISO_DAY_RE.exec(statusDate?.trim() ?? "");
  return hit ? daysSince(`${hit[1]}-${hit[2]}-${hit[3]}`, now) : null;
}

/** «81 dager», «1 dag»; «81 days», «1 day». */
export function dayCountWords(n: number, lang: Lang): string {
  if (lang === "no") return `${n} ${n === 1 ? "dag" : "dager"}`;
  return `${n} ${n === 1 ? "day" : "days"}`;
}

const REASON_MAX = 60;

/** A blocked plan's reason, read off its `status_note` (D6): the note starts
 *  with «blocked» (any case) and an optional ISO date, and what follows starts
 *  with «on», «pending», «waiting» or «venter». Cut at the first `:`, `;`,
 *  `. ` or ` — `, trailing punctuation stripped, then at a word boundary to at
 *  most 60 characters with «…». Anything else gives null. Not escaped. */
export function blockedReason(note: string | null | undefined): string | null {
  const hit = /^\s*blocked(?:\s+\d{4}-\d{2}-\d{2})?\s+((?:on|pending|waiting|venter)\b[\s\S]*)$/i.exec(note ?? "");
  if (!hit) return null;
  let text = hit[1]!.split(/:|;|\. | — /)[0]!.replace(/\s+/g, " ").trim().replace(/[\s.,!?…–—-]+$/, "");
  if (text.length > REASON_MAX) {
    const cut = text.slice(0, REASON_MAX);
    const space = cut.lastIndexOf(" ");
    text = `${(space > 0 ? cut.slice(0, space) : cut).replace(/[\s.,!?…–—-]+$/, "")}…`;
  }
  return text || null;
}

/** The status line's lane control on the viewer's own lane. */
export function waitingForYouLabel(n: number, lang: Lang): string {
  return lang === "no" ? `✋ ${n} venter på deg` : `✋ ${n} waiting for you`;
}

/** What goes in the status line from the lane pills: the first `you` pill,
 *  with its label. `mineCount` is the steps in the viewer's `you` lanes, set
 *  when the pill's lane is the viewer's; null keeps the pill's own label. */
export function statusLinePill<P extends { kind: string; label: string }>(
  pills: readonly P[],
  mineCount: number | null,
  lang: Lang,
): { pill: P; label: string } | null {
  const pill = pills.find((p) => p.kind === "you");
  if (!pill) return null;
  return { pill, label: mineCount !== null && mineCount > 0 ? waitingForYouLabel(mineCount, lang) : pill.label };
}

export const HEAD_WORDS: Record<
  Lang,
  // «Mer»'s title: `moreTitle` in Overview (it shows the tools), `moreTitleLegend` otherwise.
  { more: string; moreTitle: string; moreTitleLegend: string; about: string; aboutTitle: string; legend: string; waiting: string; states: string }
> = {
  no: {
    more: "Mer",
    moreTitle: "Flere verktøy, og hva som er på siden",
    moreTitleLegend: "Hva som er på siden",
    about: "Om siden",
    aboutTitle: "Vis eller skjul fakta om siden: type, merkelapper, tellinger og Jira",
    legend: "Merkene",
    waiting: "venter på deg",
    states: "Status",
  },
  en: {
    more: "More",
    moreTitle: "More tools, and what is on this page",
    moreTitleLegend: "What is on this page",
    about: "About this page",
    aboutTitle: "Show or hide the facts about this page: type, tags, counts and Jira",
    legend: "Marks",
    waiting: "waiting for you",
    states: "Status",
  },
};

/** The legend's two example ids, with their nouns: the wiki's `idLabels`
 *  where it names `D` and a question prefix (`S`, else `O`), else the
 *  language's own. */
export function legendIds(labels: IdLabels | undefined, lang: Lang): { id: string; noun: string }[] {
  const fallback = lang === "no" ? { D: "Beslutning", S: "Spørsmål" } : { D: "Decision", S: "Question" };
  const qPrefix = ["S", "O"].find((p) => labels?.[p]) ?? "S";
  return [
    { id: "D7", noun: labels?.D?.one ?? fallback.D },
    { id: `${qPrefix}4`, noun: labels?.[qPrefix]?.one ?? fallback.S },
  ];
}

/** «today», «1 day ago», «12 days ago» (Norwegian «i dag», «for 12 dager
 *  siden») for a `YYYY-MM-DD` day, a time after it allowed (as frontmatter and
 *  `updatedWords` take it); a future or unreadable day prints as written. */
export function relativeDayWords(day: string, lang: Lang, now: Date): string {
  const hit = ISO_DAY_RE.exec(day.trim());
  const n = hit ? daysSince(`${hit[1]}-${hit[2]}-${hit[3]}`, now) : null;
  if (n === null) return day;
  if (lang === "no") return n === 0 ? "i dag" : `for ${n} ${n === 1 ? "dag" : "dager"} siden`;
  return n === 0 ? "today" : `${n} ${n === 1 ? "day" : "days"} ago`;
}

/** The word before Overview's one date in the top bar (D8 in mimir
 *  `plans/muninn-wiki-page-header-more`). */
export const BAR_DATE_WORDS: Record<Lang, { worked: string; updated: string; created: string }> = {
  no: { worked: "jobbet med", updated: "oppdatert", created: "opprettet" },
  en: { worked: "worked", updated: "updated", created: "created" },
};

/** «On this page»'s chips (D4), in the order they show, after the status chip. */
export const PAGE_MARK_KINDS = ["you", "decisions", "open", "queries", "cases", "checklists", "folds"] as const;
export type PageMarkKind = (typeof PAGE_MARK_KINDS)[number];

/** «On this page»'s words: the row's head, the link to the `?` sheet, and per
 *  chip its glyph, word and `title` (the legend line for that mark). */
export const PAGE_MARK_WORDS: Record<
  Lang,
  { head: string; help: string; statusTitle: string; ageUnit: string; kinds: Record<PageMarkKind, { glyph: string; word: string; title: string }> }
> = {
  no: {
    head: "På siden",
    help: "Alle merker og taster",
    statusTitle: "Planens status, og hvor mange dager den har hatt den",
    ageUnit: "d",
    kinds: {
      you: { glyph: "✋", word: "venter på deg", title: "✋ Steg som venter på deg. Klikk: gå til det første" },
      decisions: { glyph: "", word: "beslutninger", title: "D1, D2 … er beslutninger siden har tatt. Klikk: gå til den nyeste" },
      open: { glyph: "", word: "åpne spørsmål", title: "Spørsmål som ennå ikke er besvart. Klikk: gå til det første" },
      queries: { glyph: "", word: "spørringer", title: "Spørringer med resultatet sitt. Klikk: gå til den første" },
      cases: { glyph: "", word: "saker", title: "Saker på sidens saksoversikt. Klikk: gå til den første" },
      checklists: { glyph: "☑", word: "sjekklister", title: "☑ Sjekklister: steg som krysses av i rekkefølge. Klikk: gå til den første" },
      folds: { glyph: "▸", word: "foldinger", title: "▸ Deler som åpnes og lukkes. Klikk: gå til den første" },
    },
  },
  en: {
    head: "On this page",
    help: "All marks and keys",
    statusTitle: "The plan's status, and how many days it has had it",
    ageUnit: "d",
    kinds: {
      you: { glyph: "✋", word: "waiting for you", title: "✋ Steps that wait for you. Click: go to the first" },
      decisions: { glyph: "", word: "decisions", title: "D1, D2 … are decisions this page records. Click: go to the newest" },
      open: { glyph: "", word: "open questions", title: "Questions not answered yet. Click: go to the first" },
      queries: { glyph: "", word: "queries", title: "Queries with their results. Click: go to the first" },
      cases: { glyph: "", word: "cases", title: "Cases on the page's case board. Click: go to the first" },
      checklists: { glyph: "☑", word: "checklists", title: "☑ Run checklists: steps to tick in order. Click: go to the first" },
      folds: { glyph: "▸", word: "folds", title: "▸ Sections that open and close. Click: go to the first" },
    },
  },
};

/** The reader's keys, as the `?` sheet lists them, in this order. `m` and
 *  `?` are the header's own; the rest are bound elsewhere in the reader
 *  (`wiki-find-palette.ts`, `wiki-lens.ts`, `wiki-graph-view.ts`,
 *  `wiki-panes.ts`, `theme.ts`, `shared-styles.ts`). */
export const READER_KEYS: readonly { keys: readonly string[]; what: Record<Lang, string> }[] = [
  { keys: ["/", "⌘K"], what: { no: "Finn en side", en: "Find a page" } },
  { keys: ["v"], what: { no: `${LENS_LABELS.no.overview} ⇄ ${LENS_LABELS.no.all}`, en: `${LENS_LABELS.en.overview} ⇄ ${LENS_LABELS.en.all}` } },
  { keys: ["m"], what: { no: "Mer", en: "More" } },
  { keys: ["g"], what: { no: "Graf", en: "Graph" } },
  { keys: ["f"], what: { no: "Fokus og fullskjerm", en: "Focus and full screen" } },
  { keys: ["]"], what: { no: "Høyre panel", en: "Right pane" } },
  { keys: ["t"], what: { no: "Tema", en: "Theme" } },
  { keys: ["⇧M"], what: { no: "Skjul eller vis toppmenyen", en: "Hide or show the site menu" } },
  { keys: ["?"], what: { no: "Denne oversikten", en: "This sheet" } },
  { keys: ["Esc"], what: { no: "Lukk", en: "Close" } },
];

export const KEY_SHEET_WORDS: Record<Lang, { title: string; keys: string; close: string }> = {
  no: { title: "Taster og merker", keys: "Taster", close: "Lukk" },
  en: { title: "Keys and marks", keys: "Keys", close: "Close" },
};
