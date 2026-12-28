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
    aboutTitle: "Vis eller skjul fakta om siden: type, stikkord, tellinger og Jira",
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
    /** D12 in mimir `plans/muninn-wiki-effort-line-and-page-chain`: the page
     *  holds questions and none is open, and the Jira panel's rows done of all. */
    noOpen: string;
    noOpenTitle: string;
    jira: (done: number, total: number) => string;
    jiraTitle: string;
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
    noOpen: "✓ ingen åpne spørsmål",
    noOpenTitle: "Ingen spørsmål i beslutningsloggen er åpne, og ingen spørsmålskort venter på svar",
    jira: (done, total) => `Jira ${done} av ${total} ferdig`,
    jiraTitle: "Teller radene i Jira-panelet: saker med status i kategorien ferdig",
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
    noOpen: "✓ no open questions",
    noOpenTitle: "No question in the decision log is open, and no question card waits for an answer",
    jira: (done, total) => `Jira ${done} of ${total} done`,
    jiraTitle: "Counts the Jira panel's rows: issues whose status is in the done category",
  },
};

/** The reader's keys, as the `?` sheet lists them, in this order. `m` and
 *  `?` are the header's own; the rest are bound elsewhere in the reader
 *  (`wiki-find-palette.ts`, `wiki-lens.ts`, `wiki-graph-view.ts`,
 *  `wiki-panes.ts`, `theme.ts`, `shared-styles.ts`). */
export const READER_KEYS: readonly { keys: readonly string[]; what: Record<Lang, string> }[] = [
  { keys: ["/", "⌘K"], what: { no: "Finn en side", en: "Find a page" } },
  { keys: ["h"], what: { no: "Forsiden", en: "Home" } },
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

/** A `YYYY-MM-DD` day as the head card prints it: «30.11» on a `no` wiki
 *  (D4 in mimir `plans/muninn-wiki-effort-line-and-page-chain`), the day as
 *  written on `en`. Anything else prints as written. */
export function cardDay(day: string, lang: Lang): string {
  const hit = ISO_DAY_RE.exec(day.trim());
  return lang === "no" && hit ? `${hit[3]}.${hit[2]}` : day;
}

/** `n` and its noun, one or many. */
export function countOf(n: number, noun: readonly [one: string, many: string]): string {
  return `${n} ${n === 1 ? noun[0] : noun[1]}`;
}

/** The effort card's and the series card's words (D2, D4): the ARBEIDET line,
 *  the card's sections, the series bar and the foot. The «Om siden» chips keep
 *  their own words (D4). */
export const HEAD_CARD_WORDS: Record<
  Lang,
  {
    line: string; effort: string; series: string; needsYou: string; next: string; continueAt: string;
    editSeries: string; editSeriesTitle: string; workMapFrom: string; notInEffort: string;
    thisPage: string; noStatus: string; open: string; lastWorked: string; inEffort: string; hide: string; show: string;
    page: readonly [string, string]; commit: readonly [string, string]; session: readonly [string, string];
    /** «Live part: K of N pages are in «X»». */
    livePartOf: (k: number, pages: string, name: string) => string;
    /** The series bar's spoken label. */
    statesOf: (n: number, spoken: string) => string;
    /** The sparkline's title. */
    spark: string;
  }
> = {
  no: {
    line: "ARBEIDET", effort: "Innsats", series: "Serie", needsYou: "Trenger deg", next: "Neste", continueAt: "fortsett på",
    editSeries: "rediger serie", editSeriesTitle: "Rediger denne serien", workMapFrom: "Arbeidskart fra",
    notInEffort: "ikke del av en innsats", thisPage: "denne siden", noStatus: "ingen status", open: "Åpne",
    lastWorked: "sist jobbet", inEffort: "i innsatsen", hide: "skjul", show: "vis innsatsen",
    page: ["side", "sider"], commit: ["commit", "commits"], session: ["økt", "økter"],
    livePartOf: (k, pages, name) => `Levende del: ${k} av ${pages} er i «${name}»`,
    statesOf: (n, spoken) => `Tilstanden til de ${n} sidene, eldst først: ${spoken}`,
    spark: "Aktivitet de siste 28 dagene; en prikk markerer en dag med en økt",
  },
  en: {
    line: "EFFORT", effort: "Effort", series: "Series", needsYou: "Needs you", next: "Next", continueAt: "continue at",
    editSeries: "edit series", editSeriesTitle: "Edit this series", workMapFrom: "Work map from",
    notInEffort: "not part of an effort", thisPage: "this page", noStatus: "no status", open: "Open",
    lastWorked: "last worked", inEffort: "in this effort", hide: "hide", show: "show the effort",
    page: ["page", "pages"], commit: ["commit", "commits"], session: ["session", "sessions"],
    livePartOf: (k, pages, name) => `Live part: ${k} of ${pages} ${k === 1 ? "is" : "are"} in «${name}»`,
    statesOf: (n, spoken) => `States of the ${n} pages, oldest first: ${spoken}`,
    spark: "Activity, last 28 days; a dot marks a day with a session",
  },
};

/** An effort's state in the card's casing («Active», «Hviler»), D4. */
export const EFFORT_STATE_WORDS: Record<Lang, Record<string, string>> = {
  no: { active: "Aktiv", quiet: "Stille", cooling: "Hviler", shipped: "Levert", blocked: "Blokkert", proposed: "Foreslått" },
  en: { active: "Active", quiet: "Quiet", cooling: "Cooling", shipped: "Shipped", blocked: "Blocked", proposed: "Proposed" },
};

/** The activity strip's words (D4): its heading, run labels, aria summary,
 *  legend and day tooltips. `day` arguments arrive formatted. */
export const ACTIVITY_WORDS: Record<
  Lang,
  {
    heading: string; earlier: string; since: (day: string) => string; none: string; noActivity: string;
    day: readonly [string, string]; commit: readonly [string, string]; session: readonly [string, string];
    /** «3 commits on 2 days». */
    commitsOn: (commits: string, days: string) => string;
    sessionsSince: (sessions: string, day: string) => string;
    before: (day: string) => string;
    legend: (day: string) => string;
  }
> = {
  no: {
    heading: "Aktivitet, siste 28 dager", earlier: "tidligere · bare commits", since: (d) => `fra ${d} · commits og økter`,
    none: "Ingen commits eller økter de siste 28 dagene", noActivity: "ingen aktivitet",
    day: ["dag", "dager"], commit: ["commit", "commits"], session: ["økt", "økter"],
    commitsOn: (c, d) => `${c} på ${d}`, sessionsSince: (s, d) => `${s} fra ${d}`,
    before: (d) => `Dager før ${d} teller bare commits.`,
    legend: (d) => `Mørkere betyr flere commits; en prikk markerer en dag med en økt. Økter telles fra ${d}.`,
  },
  en: {
    heading: "Activity, last 28 days", earlier: "earlier · commits only", since: (d) => `since ${d} · commits and sessions`,
    none: "No commits or sessions in the last 28 days", noActivity: "no activity",
    day: ["day", "days"], commit: ["commit", "commits"], session: ["session", "sessions"],
    commitsOn: (c, d) => `${c} on ${d}`, sessionsSince: (s, d) => `${s} since ${d}`,
    before: (d) => `Days before ${d} count commits only.`,
    legend: (d) => `Darker means more commits; a dot marks a day with a session. Sessions are counted from ${d} on.`,
  },
};

/** The provenance cost line's nine forms (`costLine`), the ghost tail and
 *  hint, and the effort line's three cost forms (D2, D4). `usd` arrives
 *  formatted. */
export const COST_WORDS: Record<
  Lang,
  {
    session: readonly [string, string]; sessionRef: readonly [string, string]; pr: readonly [string, string]; handoff: readonly [string, string];
    aHandoff: string; and: string; through: string;
    ghost: (sessions: string, tail: string) => string;
    /** The hint after the marks: `n` sessions beyond the page's own. */
    more: (n: number, tail: string) => string;
    /** The ghost tail's money: `$X`, or `$X over M of N`. */
    ghostMoney: (usd: string, m: number, n: number) => string;
    /** `owner`: false for a reader without the tools, whom the machine's setup does not concern. */
    unconfigured: (sessions: string, owner: boolean) => string;
    damaged: (refs: string) => string;
    unreachable: (sessions: string) => string;
    partial: (n: number, usd: string, m: number) => string;
    nonePriced: (n: number) => string;
    over: (n: number, usd: string, m: number) => string;
    complete: (n: number, usd: string) => string;
    backfilled: (day: string) => string;
    /** The effort line's cost: the provenance line's figure with its sessions. */
    headComplete: (usd: string, n: number) => string;
    headOver: (usd: string, m: number, n: number) => string;
    headPartial: (usd: string, m: number, n: number) => string;
  }
> = {
  no: {
    session: ["økt", "økter"], sessionRef: ["øktreferanse", "øktreferanser"], pr: ["PR", "PR-er"], handoff: ["handoff", "handoffer"],
    aHandoff: "en handoff", and: " og ", through: "via",
    ghost: (s, tail) => `ledgeren knytter ${s} til siden${tail}`,
    more: (n, tail) => `ledgeren knytter ytterligere ${n} ${n === 1 ? "økt" : "økter"} til siden${tail}`,
    ghostMoney: (usd, m, n) => (m < n ? `${usd} for ${m} av ${n}` : usd),
    unconfigured: (s, owner) => `${s} skrev siden${owner ? " — ingen claude-usage på denne maskinen" : ""}`,
    damaged: (r) => `${r} — ingen kunne slås opp`,
    unreachable: (s) => `${s} skrev siden — claude-usage svarer ikke, kostnaden er ukjent`,
    partial: (n, usd, m) => `${n === 1 ? "økten" : `de ${n} øktene`} som skrev siden kostet minst ${usd} — ledgeren svarte for ${m} av ${n}`,
    nonePriced: (n) => (n === 1 ? "1 økt skrev siden — ledgeren har den ikke" : `${n} økter skrev siden — ledgeren har ingen av dem`),
    over: (n, usd, m) => `${n === 1 ? "økten" : `de ${n} øktene`} som skrev siden kostet ${usd} til sammen for ${m} av ${n}`,
    complete: (n, usd) => `${n === 1 ? "økten" : `de ${n} øktene`} som skrev siden kostet ${usd} til sammen`,
    backfilled: (d) => ` · utledet fra historikken ${cardDay(d, "no")}`,
    headComplete: (usd, n) => `${usd} · ${n} ${n === 1 ? "økt" : "økter"} skrev siden`,
    headOver: (usd, m, n) => `${usd} · ${m} av ${n} økter priset`,
    headPartial: (usd, m, n) => `≥ ${usd} · ${m} av ${n} økter`,
  },
  en: {
    session: ["session", "sessions"], sessionRef: ["session ref", "session refs"], pr: ["PR", "PRs"], handoff: ["handoff", "handoffs"],
    aHandoff: "a handoff", and: " and ", through: "through",
    ghost: (s, tail) => `the ledger links ${s}${tail}`,
    more: (n, tail) => `the ledger links ${n} more ${n === 1 ? "session" : "sessions"}${tail}`,
    ghostMoney: (usd, m, n) => (m < n ? `${usd} over ${m} of ${n}` : usd),
    unconfigured: (s) => `${s} wrote this page — no claude-usage on this host`,
    damaged: (r) => `${r} — none could be looked up`,
    unreachable: (s) => `${s} wrote this page — claude-usage unreachable, cost unknown`,
    partial: (n, usd, m) => `the ${n} ${n === 1 ? "session" : "sessions"} that wrote this page cost at least ${usd} — the ledger answered for ${m} of ${n}`,
    nonePriced: (n) => `${n} ${n === 1 ? "session" : "sessions"} wrote this page — the ledger holds none of them`,
    over: (n, usd, m) => `the ${n} ${n === 1 ? "session" : "sessions"} that wrote this page cost ${usd} in total over ${m} of ${n}`,
    complete: (n, usd) => `the ${n} ${n === 1 ? "session" : "sessions"} that wrote this page cost ${usd} in total`,
    backfilled: (d) => ` · inferred from history ${d}`,
    headComplete: (usd, n) => `${usd} · the ${n === 1 ? "session" : `${n} sessions`} that wrote this page`,
    headOver: (usd, m, n) => `${usd} · ${m} of ${n} sessions priced`,
    headPartial: (usd, m, n) => `≥ ${usd} · ${m} of ${n} sessions`,
  },
};

/** The rest of the provenance cost line (D4): the placeholder, the failure
 *  line and every mark's title. `bare` is a bare chip's reason in the mark's
 *  title; `null` on `en`, which keeps the chain rows' own copy. */
export const PROV_LINE_WORDS: Record<
  Lang,
  {
    pending: string; unavailable: string; retry: string; session: string; ghost: string; aMerge: string;
    merge: (pr: string) => string;
    more: (n: number) => string;
    bare: Record<"invalid" | "missing" | "unresolved" | "unconfigured" | "notAsked", string> | null;
  }
> = {
  no: {
    pending: "henter opphav…", unavailable: "opphav ikke hentet", retry: "prøv igjen",
    session: "○ en agentøkt som skrev siden · ", ghost: "○ stiplet: en økt ledgeren knytter til siden, ikke stemplet på den · ", aMerge: "en fletting",
    merge: (pr) => `▪ en flettet pull request · flettet ${pr}`,
    more: (n) => `${n} ${n === 1 ? "hendelse" : "hendelser"} til — åpne linjen for å se ${n === 1 ? "den" : "dem"}`,
    bare: {
      invalid: "ikke en økt-id — skadet frontmatter",
      missing: "ikke i ledgeren — ryddet bort, eller fra en annen maskin",
      unresolved: "ikke slått opp — claude-usage svarte ikke",
      unconfigured: "ikke slått opp — ingen claude-usage på denne maskinen",
      notAsked: "ikke slått opp",
    },
  },
  en: {
    pending: "loading provenance…", unavailable: "provenance not loaded", retry: "retry",
    session: "○ an agent session that wrote this page · ", ghost: "○ dashed: a session linked by the ledger, not stamped on this page · ", aMerge: "a merge",
    merge: (pr) => `▪ a merged pull request · merged ${pr}`,
    more: (n) => `${n === 1 ? "1 more event" : `${n} more events`} — open the line to see ${n === 1 ? "it" : "them"}`,
    bare: null,
  },
};
