/**
 * The words of the reader's quiet header ("A — quiet header"): the status
 * line under the title, «Om siden», «Mer» and its «On this page» row, the `?` sheet. Pure and
 * browser-safe; the DOM half is `views/components/wiki-quiet-header.ts`.
 */

import type { QuestionLanguage } from "./question-labels.ts";
import type { IdLabels } from "./reader-lens.ts";
import { daysSince } from "./calendar-day.ts";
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

/** States a plan is done in: their age reads as a point in time, not a span. */
const SETTLED_STATES = new Set(["shipped", "superseded", "abandoned"]);

/** The state's age after its word (D6, worded per the header follow-up): a
 *  settled state is a point in time («Shipped today», «Levert for 4 dager
 *  siden», as {@link relativeDayWords}), a live one a span («Blocked for 81
 *  days», «Blokkert i 81 dager», «In flight since today»). */
export function statusAgeWords(status: string | null | undefined, n: number, lang: Lang, now: Date): string {
  if (SETTLED_STATES.has(status?.trim() ?? "")) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - n);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return relativeDayWords(day, lang, now);
  }
  if (lang === "no") return n === 0 ? "fra i dag" : `i ${n} ${n === 1 ? "dag" : "dager"}`;
  return n === 0 ? "since today" : `for ${n} ${n === 1 ? "day" : "days"}`;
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
    // A space right after the cut ends a whole word there (fix round 1 batch 3).
    const space = text[REASON_MAX] === " " ? REASON_MAX : cut.lastIndexOf(" ");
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
  // `toTop`: the trail's title leaf's title, once it is the way back to the top.
  { more: string; moreTitle: string; moreTitleLegend: string; about: string; aboutTitle: string; legend: string; waiting: string; states: string; toTop: string; twin: string; twinMore: string }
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
    toTop: "Tilbake til toppen",
    twin: "Tvillingside i",
    twinMore: "Flere tvillingsider",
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
    toTop: "Back to the top",
    twin: "Twin page in",
    twinMore: "More twin pages",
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

const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A bar date in few characters, for a `YYYY-MM-DD` day (a time after it
 *  allowed): «today», «yesterday», «3 days ago» inside a week, then the day
 *  itself, «20 Nov» («20.11» in Norwegian) in `now`'s year and «20 Nov 2025»
 *  («20.11.2025») otherwise. A future or unreadable day prints as written. */
export function relativeDayWords(day: string, lang: Lang, now: Date): string {
  const hit = ISO_DAY_RE.exec(day.trim());
  const n = hit ? daysSince(`${hit[1]}-${hit[2]}-${hit[3]}`, now) : null;
  if (n === null || !hit) return day;
  if (n < 7) {
    if (lang === "no") return n === 0 ? "i dag" : n === 1 ? "i går" : `for ${n} dager siden`;
    return n === 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`;
  }
  const thisYear = Number(hit[1]) === now.getFullYear();
  if (lang === "no") return `${hit[3]}.${hit[2]}${thisYear ? "" : `.${hit[1]}`}`;
  return `${Number(hit[3])} ${MONTHS_EN[Number(hit[2]) - 1]}${thisYear ? "" : ` ${hit[1]}`}`;
}

/** The words of the top bar's dates (D8 in mimir
 *  `plans/muninn-wiki-page-header-more`; `createdWorked` when a page was
 *  created on the day a session last worked it; the ledger's three marks). */
export const BAR_DATE_WORDS: Record<
  Lang,
  { worked: string; updated: string; created: string; createdWorked: string; noSession: string; ledgerRead: string; touched: string }
> = {
  no: { worked: "jobbet med", updated: "oppdatert", created: "opprettet", createdWorked: "opprettet og jobbet med", noSession: "ingen økt", ledgerRead: "ledger lest", touched: "berørt" },
  en: { worked: "worked", updated: "updated", created: "created", createdWorked: "created & worked", noSession: "no session", ledgerRead: "ledger read", touched: "touched" },
};

/** «On this page»'s chips (D4), in the order they show, after the status chip. */
export const PAGE_MARK_KINDS = ["you", "decisions", "open", "queries", "cases", "checklists", "folds"] as const;
export type PageMarkKind = (typeof PAGE_MARK_KINDS)[number];

/** «On this page»'s words: the row's head, the link to the `?` sheet, and the
 *  legend line of each mark, which is both a chip's `title` and a line of the
 *  `?` sheet's legend (D4). `youLane` is ✋'s line when not every step its
 *  count holds is the reader's (`youForViewer` in `wiki-page-marks.ts`). The counted chips' nouns are the All pills' (`countPillLabel`);
 *  checklists and folds have their own, one and many. */
export const PAGE_MARK_WORDS: Record<
  Lang,
  {
    head: string;
    help: string;
    statusTitle: string;
    youLane: string;
    titles: Record<PageMarkKind, string>;
    nouns: Record<"checklists" | "folds", { glyph: string; one: string; other: string }>;
  }
> = {
  no: {
    head: "På siden",
    help: "Alle merker og taster",
    statusTitle: "Planens status, og hvor lenge den har hatt den",
    youLane: "✋ Steg i sidens baner, for dem banen nevner",
    titles: {
      you: "✋ Steg som venter på deg",
      decisions: "D1, D2 … er beslutninger siden har tatt",
      open: "Spørsmål som ennå ikke er besvart",
      queries: "Spørringer med resultatet sitt",
      cases: "Saker på sidens saksoversikt",
      checklists: "☑ Sjekklister: steg som krysses av i rekkefølge",
      folds: "▸ Deler som åpnes og lukkes",
    },
    nouns: { checklists: { glyph: "☑", one: "sjekkliste", other: "sjekklister" }, folds: { glyph: "▸", one: "folding", other: "foldinger" } },
  },
  en: {
    head: "On this page",
    help: "All marks and keys",
    statusTitle: "The plan's status, and how long it has had it",
    youLane: "✋ Steps in the page's lanes, for whoever the lane names",
    titles: {
      you: "✋ Steps that wait for you",
      decisions: "D1, D2 … are decisions this page records",
      open: "Questions not answered yet",
      queries: "Queries with their results",
      cases: "Cases on the page's case board",
      checklists: "☑ Run checklists: steps to tick in order",
      folds: "▸ Sections that open and close",
    },
    nouns: { checklists: { glyph: "☑", one: "checklist", other: "checklists" }, folds: { glyph: "▸", one: "fold", other: "folds" } },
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
