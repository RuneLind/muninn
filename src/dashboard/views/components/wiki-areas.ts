/**
 * The areas view for a fag wiki (plan `muninn-fag-wiki-areas`, P4): the rail's
 * «Areas» section and the `?area=<id>` pane, drawn from `GET /api/wiki/areas`
 * (P3's stored `areas` map). DOM-free: the windows, «Without me», the counts
 * and the markup; `wiki-areas-controller.ts` owns the fetch, the state and the
 * clicks. The layout follows the prototype's «D · Områder» view.
 *
 * Windows count back from `workWiki.runAtMs` (the work map's run) with no
 * upper end, in local calendar days; the run and `scripts/areas-dry-run.ts`
 * still count milliseconds until a follow-up moves them to days (D14). No
 * model call (D3).
 */

import { escHtml as esc } from "./escape.ts";
import { stateHtml } from "./wiki-effort-page.ts";
import { frameWords } from "./wiki-frame-words.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import type { AreasArea, AreasEffort, AreasEpic, AreasIssue, AreasLogEntry, AreasMap } from "../../../wiki/work-map/areas-schema.ts";
import { calDayIn, daysBackIn, localCalDay, type CalDay } from "../../../wiki/work-map/ids.ts";

/** The pane's query parameter. */
export const AREA_PARAM = "area";
/** The window chips, in days. */
export const AREA_WINDOWS = [14, 30, 60] as const;
export type AreaWindow = (typeof AREA_WINDOWS)[number];
export const AREA_WINDOW_DEFAULT: AreaWindow = 30;

/** What `GET /api/wiki/areas` answers. */
export interface AreasGetBody {
  map: AreasMap | null;
  /** `WIKI_ANSWER_OWNER` with its `(IDENT)` dropped, or null; absent on the
   *  read slice, which the controller reads as null. */
  withoutMe: string | null;
  /** Present when the file is there but reads as no map. */
  mapError?: string;
  /** The wiki's configured Jira browse URL (P4b), or null: keys are text then. */
  jiraBrowseUrl?: string | null;
}

/** The reader's choices: the window and whether «Without me» is on. */
export interface AreaPrefs {
  days: AreaWindow;
  withoutMe: boolean;
}

export function parseAreaPrefs(raw: unknown): AreaPrefs {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const days = (AREA_WINDOWS as readonly number[]).includes(o.days as number) ? (o.days as AreaWindow) : AREA_WINDOW_DEFAULT;
  return { days, withoutMe: o.withoutMe === true };
}

/** A `?area=` value: trimmed, null when blank. */
export function canonicalAreaParam(raw: string | null): string | null {
  const v = (raw ?? "").trim();
  return v ? v : null;
}

// ── Words ─────────────────────────────────────────────────────────────
interface Words {
  areas: string;
  wholeWiki: string;
  withoutMe: string;
  withoutMeTitle(name: string): string;
  windowTitle(days: number): string;
  efforts(n: number): string;
  epics(n: number): string;
  issues(n: number): string;
  changes(n: number): string;
  changesIn(days: number): string;
  pages(n: number): string;
  asOf(date: string): string;
  jiraAsOf(date: string): string;
  jiraNone: string;
  loading: string;
  noMap: string;
  mapError: string;
  otherKind(stored: string): string;
  notAreas: string;
  back: string;
  stale: string;
  retry: string;
  issuesInWindow(n: number, days: number): string;
  wikiCol: string;
  pagesHead: string;
  noChanges(days: number): string;
  effortsCol(workWiki: string): string;
  noEfforts: string;
  jiraCol: string;
  noEpics: string;
  loose: string;
  more(n: number): string;
  unknownArea(id: string): string;
  notRegistered(workWiki: string): string;
  statusBar(done: number, work: number, open: number): string;
  controls(withoutMe: boolean): string;
  showAreas: { label: string; title: string };
  allAreas: string;
  areasCount(n: number): string;
  cols: { area: string; pages: string; changes: string; efforts: string; epics: string; issues: string; people: string };
  changesTitle(days: number): string;
  noArea: string;
  noAreaTitle(days: number): string;
  notStored: string;
  /** The words a screen reader gets for a «—» cell in «No area». */
  dash: { notCounted: string; notStored: string };
  via(kind: "sister" | "path" | "log"): string;
  openJira(key: string): string;
  /** Said after a Jira key, in its name and title: the link opens a new tab. */
  newTab: string;
  stub: string;
  stubTitle(key: string): string;
  effortPagesTitle: string;
  connPages(n: number): string;
  connPeople(n: number): string;
  connEfforts(n: number): string;
  connNone: string;
  /** P5: the fold under a fag page's title, and its count of open issues. */
  inWork: string;
  openIssues(n: number): string;
  inWorkTitle: string;
  pageEffortsMore(n: number): string;
}

const WORDS: Record<QuestionLanguage, Words> = {
  en: {
    areas: "Areas",
    wholeWiki: "Whole wiki",
    withoutMe: "Without me",
    withoutMeTitle: (n) => `Hide the Jira issues ${n} is assigned to or reported`,
    windowTitle: (d) => `Jira issues updated since ${d} days before the work map's run`,
    efforts: (n) => (n === 1 ? "1 effort" : `${n} efforts`),
    epics: (n) => (n === 1 ? "1 epic" : `${n} epics`),
    issues: (n) => (n === 1 ? "1 Jira issue" : `${n} Jira issues`),
    changes: (n) => (n === 1 ? "1 content change" : `${n} content changes`),
    changesIn: (d) => `Content changes since ${d} days before the work map's run`,
    pages: (n) => (n === 1 ? "1 page" : `${n} pages`),
    asOf: (d) => `as of ${d}`,
    jiraAsOf: (d) => `Jira ${d}`,
    jiraNone: "no dated Jira issue",
    loading: "Loading the areas…",
    noMap: "No areas map yet. The nightly areas run writes it.",
    mapError: "Could not read the areas map.",
    otherKind: (k) => `This wiki's stored map is ${k === "work" ? "a work map" : k === "themes" ? "a themes map" : `of kind “${k}”`}, not an areas map: no areas map has been built yet.`,
    notAreas: "This wiki has no areas.",
    back: "Back to the wiki",
    stale: "Could not refresh the areas; showing the last map.",
    retry: "Retry",
    issuesInWindow: (n, d) => `${n === 1 ? "1 Jira issue" : `${n} Jira issues`} in ${d} d`,
    wikiCol: "Changes in this wiki",
    pagesHead: "Pages",
    noChanges: (d) => `No content changes since ${d} days before the work map's run.`,
    effortsCol: (w) => `Efforts in ${w}`,
    noEfforts: "No efforts.",
    jiraCol: "Jira",
    noEpics: "No epic moved in this window.",
    loose: "From catch-all epics and no epic:",
    more: (n) => `+${n} more`,
    unknownArea: (id) => `The areas map has no area “${id}”.`,
    notRegistered: (w) => `${w} is not in this reader's wiki list`,
    statusBar: (d, w, o) => `${d} done · ${w} in progress · ${o} open`,
    controls: (m) => (m ? "Time window and filter" : "Time window"),
    showAreas: { label: "show areas", title: "Show the areas map's areas above Activity" },
    allAreas: "All areas",
    areasCount: (n) => (n === 1 ? "1 area" : `${n} areas`),
    cols: { area: "Area", pages: "Pages", changes: "Changed", efforts: "Efforts", epics: "Epics", issues: "Jira issues", people: "People" },
    changesTitle: (d) => `Content changes since ${d} days before the work map's run, lint lines left out; the window does not change it`,
    noArea: "No area",
    noAreaTitle: (d) => `Jira issues that fit no area, updated since ${d} days before the work map's run`,
    notStored: "Not in this map: the next areas run stores it",
    dash: { notCounted: "not counted", notStored: "not stored" },
    via: (k) => ({ sister: "sister", path: "path", log: "log" })[k],
    openJira: (k) => `Open ${k} in Jira`,
    newTab: "(opens in a new tab)",
    stub: "page",
    stubTitle: (k) => `This wiki's page for ${k}`,
    effortPagesTitle: "The pages in this wiki the effort reaches, and how",
    connPages: (n) => `Pages in this area (${n})`,
    connPeople: (n) => `People (${n})`,
    connEfforts: (n) => `Efforts (${n})`,
    connNone: "None",
    inWork: "In the works",
    openIssues: (n) => (n === 1 ? "1 open Jira issue" : `${n} open Jira issues`),
    inWorkTitle: "The open Jira issues this page cites, whatever their age",
    pageEffortsMore: (n) => `+${n} more`,
  },
  no: {
    areas: "Områder",
    wholeWiki: "Hele wikien",
    withoutMe: "Uten meg",
    withoutMeTitle: (n) => `Skjul Jira-saker som ${n} er tildelt eller har meldt inn`,
    windowTitle: (d) => `Jira-saker endret fra ${d} dager før arbeidskartet ble kjørt`,
    efforts: (n) => (n === 1 ? "1 innsats" : `${n} innsatser`),
    epics: (n) => (n === 1 ? "1 epic" : `${n} epics`),
    issues: (n) => (n === 1 ? "1 Jira-sak" : `${n} Jira-saker`),
    changes: (n) => (n === 1 ? "1 innholdsendring" : `${n} innholdsendringer`),
    changesIn: (d) => `Innholdsendringer fra ${d} dager før arbeidskartet ble kjørt`,
    pages: (n) => (n === 1 ? "1 side" : `${n} sider`),
    asOf: (d) => `per ${d}`,
    jiraAsOf: (d) => `Jira per ${d}`,
    jiraNone: "ingen daterte Jira-saker",
    loading: "Henter områdene …",
    noMap: "Ingen områdekart ennå. Nattkjøringen skriver det.",
    mapError: "Kunne ikke lese områdekartet.",
    otherKind: (k) => `Det lagrede kartet til wikien er ${k === "work" ? "et arbeidskart" : k === "themes" ? "et temakart" : `av typen «${k}»`}, ikke et områdekart: det er ikke bygget noe områdekart ennå.`,
    notAreas: "Denne wikien har ingen områder.",
    back: "Tilbake til wikien",
    stale: "Kunne ikke oppdatere områdene; viser forrige kart.",
    retry: "Prøv igjen",
    issuesInWindow: (n, d) => `${n === 1 ? "1 Jira-sak" : `${n} Jira-saker`} i ${d} d`,
    wikiCol: "Endringer i wikien",
    pagesHead: "Sider",
    noChanges: (d) => `Ingen innholdsendringer fra ${d} dager før arbeidskartet ble kjørt.`,
    effortsCol: (w) => `Innsatser i ${w}`,
    noEfforts: "Ingen innsatser.",
    jiraCol: "Jira",
    noEpics: "Ingen epic beveget seg i dette vinduet.",
    loose: "Fra samle-epics og uten epic:",
    more: (n) => `+${n} til`,
    unknownArea: (id) => `Områdekartet har ikke noe område «${id}».`,
    notRegistered: (w) => `${w} er ikke i denne leserens wiki-liste`,
    statusBar: (d, w, o) => `${d} ferdig · ${w} under arbeid · ${o} ${o === 1 ? "åpen" : "åpne"}`,
    controls: (m) => (m ? "Tidsvindu og filter" : "Tidsvindu"),
    showAreas: { label: "vis områder", title: "Vis områdekartets områder over Aktivitet" },
    allAreas: "Alle områder",
    areasCount: (n) => (n === 1 ? "1 område" : `${n} områder`),
    cols: { area: "Område", pages: "Sider", changes: "Endret", efforts: "Innsatser", epics: "Epics", issues: "Jira-saker", people: "Personer" },
    changesTitle: (d) => `Innholdsendringer fra ${d} dager før arbeidskartet ble kjørt, lint-linjer holdt utenfor; vinduet endrer det ikke`,
    noArea: "Uten område",
    noAreaTitle: (d) => `Jira-saker som ikke passer i noe område, endret fra ${d} dager før arbeidskartet ble kjørt`,
    notStored: "Ikke i dette kartet: neste områdekjøring lagrer det",
    dash: { notCounted: "telles ikke", notStored: "ikke lagret" },
    via: (k) => ({ sister: "søster", path: "sti", log: "logg" })[k],
    openJira: (k) => `Åpne ${k} i Jira`,
    newTab: "(åpnes i ny fane)",
    stub: "side",
    stubTitle: (k) => `Wikiens side for ${k}`,
    effortPagesTitle: "Sidene i wikien innsatsen når, og hvordan",
    connPages: (n) => `Sider i området (${n})`,
    connPeople: (n) => `Personer (${n})`,
    connEfforts: (n) => `Innsatser (${n})`,
    connNone: "Ingen",
    inWork: "I arbeid",
    openIssues: (n) => (n === 1 ? "1 åpen Jira-sak" : `${n} åpne Jira-saker`),
    inWorkTitle: "De åpne Jira-sakene siden viser til, uansett alder",
    pageEffortsMore: (n) => `+${n} til`,
  },
};

export function areaWords(lang: QuestionLanguage): Words {
  return WORDS[lang] ?? WORDS.en;
}

// ── The day model ─────────────────────────────────────────────────────
// Every value is a day on the reader's local calendar: a date-only value is
// that label, a timestamp its local day, an impossible date (`2026-02-30`)
// none. A window of N days holds the days at most N before the run's local day
// (no upper end); an age is the reader's local today minus the day, at least 0;
// `last` is the latest day. So at the run, in the window ⇔ age ≤ N. The build
// counts its windows by the same helpers in Europe/Oslo (`ids.ts`, D14).

/** A value's local calendar day, or null for an impossible or unreadable one. */
const calDay = (v: string | number): CalDay | null => calDayIn(v, localCalDay);

/** Days from `v`'s day back from the anchor's local day; null without a day. */
const daysBefore = (v: string, anchorMs: number): number | null => daysBackIn(v, anchorMs, localCalDay);

/** The window a list really has: the chip's days, at most the days the map stores. */
export function windowDays(chip: number, stored: number): number {
  return Number.isFinite(stored) && stored >= 0 ? Math.min(chip, stored) : chip;
}

// ── The window and «Without me» ───────────────────────────────────────
/** In the window: a day at most `days` before the anchor's (no upper end). An
 *  undated issue is in no window. */
export function issueInWindow(i: Pick<AreasIssue, "updated">, anchorMs: number, days: number): boolean {
  const back = i.updated === undefined ? null : daysBefore(i.updated, anchorMs);
  return back !== null && back <= days;
}

/** A content change in the window; a lint line is upkeep, not a content change. */
export function logInWindow(l: Pick<AreasLogEntry, "date" | "kind">, anchorMs: number, days: number): boolean {
  const back = l.kind === "lint" ? null : daysBefore(l.date, anchorMs);
  return back !== null && back <= days;
}

/** «Without me» hides an issue the owner is assigned to or reported, as the
 *  prototype's «uten meg» does. */
export function issueIsMine(i: Pick<AreasIssue, "assignee" | "reporter">, me: string | null): boolean {
  return me !== null && (i.assignee === me || i.reporter === me);
}

/** Assignees and reporters, first seen first. */
export function peopleOf(issues: readonly AreasIssue[]): string[] {
  const out: string[] = [];
  for (const i of issues) for (const n of [i.assignee, i.reporter]) if (n && !out.includes(n)) out.push(n);
  return out;
}

/** The order an area lists its efforts in: moving first. */
const STATE_ORDER: Record<string, number> = { active: 0, proposed: 1, blocked: 2, cooling: 3, quiet: 4, shipped: 5, retired: 6 };

export interface AreaView {
  area: AreasArea;
  issues: AreasIssue[];
  /** Epics with an issue left in the window, most issues first (map order on a tie). */
  epics: AreasEpic[];
  people: string[];
  efforts: AreasEffort[];
  /** The area's issues no shown epic holds (catch-all epics, no epic). */
  loose: AreasIssue[];
  /** Content changes in the window, lint lines left out. */
  changes: AreasLogEntry[];
  /** The days `changes` covers: the chip's, at most the map's stored log days. */
  changeDays: number;
  /** The newest issue update or content change in the window, or null. */
  last: string | null;
}

export function areaView(area: AreasArea, map: Pick<AreasMap, "workWiki" | "windows">, prefs: AreaPrefs, me: string | null): AreaView {
  const anchor = map.workWiki.runAtMs;
  const hideMe = prefs.withoutMe ? me : null;
  const issueDays = windowDays(prefs.days, map.windows.jiraDays);
  const changeDays = windowDays(prefs.days, map.windows.logDays);
  const keep = (i: AreasIssue) => issueInWindow(i, anchor, issueDays) && !issueIsMine(i, hideMe);
  const issues = area.issues.filter(keep);
  const epics = area.epics
    .map((e, k) => ({ e: { ...e, issues: e.issues.filter(keep) }, k }))
    .filter((x) => x.e.issues.length > 0)
    .sort((a, b) => b.e.issues.length - a.e.issues.length || a.k - b.k)
    .map((x) => x.e);
  const inEpics = new Set(epics.flatMap((e) => e.issues.map((i) => i.key)));
  const efforts = area.efforts
    .map((e, k) => ({ e, k }))
    .sort((a, b) => (STATE_ORDER[a.e.state] ?? 9) - (STATE_ORDER[b.e.state] ?? 9) || a.k - b.k)
    .map((x) => x.e);
  const changes = area.log.filter((l) => logInWindow(l, anchor, changeDays));
  const dates = [...issues.map((i) => i.updated!), ...changes.map((l) => l.date)];
  // Every listed value has a day (the window drops the rest): the latest wins.
  const last = dates.length ? dates.reduce((a, b) => (calDay(b)!.n > calDay(a)!.n ? b : a)) : null;
  return { area, issues, epics, people: peopleOf(issues), efforts, loose: issues.filter((i) => !inEpics.has(i.key)), changes, changeDays, last };
}

/** The «no area» issues in the window, «Without me» applied as an area's are;
 *  null for a map written before the field. */
export function unplacedInView(map: Pick<AreasMap, "workWiki" | "windows" | "unplaced">, prefs: AreaPrefs, me: string | null): AreasIssue[] | null {
  if (!map.unplaced) return null;
  const hideMe = prefs.withoutMe ? me : null;
  const days = windowDays(prefs.days, map.windows.jiraDays);
  return map.unplaced.filter((i) => issueInWindow(i, map.workWiki.runAtMs, days) && !issueIsMine(i, hideMe));
}

/** Done: the status's first word. Closed without doing (won't do, cancelled,
 *  henlagt) counts as done, since the work is off the table. */
const DONE_WORDS = new Set([
  "done", "resolved", "closed", "complete", "completed", "rejected", "cancelled", "canceled", "won't", "wont",
  "ferdig", "ferdigstilt", "lukket", "produksjonsatt", "avvist", "kansellert", "henlagt", "avsluttet",
]);
/** In progress: any whole word of the status, inflections listed one by one
 *  (a substring match read «Til attestering» and «Contested» as work). */
const WORK_WORDS = new Set([
  "progress", "review", "reviewing", "test", "testing", "tested", "qa",
  "development", "develop", "developing", "developed",
  "utvikle", "utvikles", "utvikling", "teste", "testes",
  "kvalitetssikring", "kvalitetssikres", "akseptanse", "produksjonssette",
]);
/** …or a Norwegian compound ending in one of these (systemtest,
 *  akseptansetesting): the head is four letters or more, so «protest» is not
 *  one, and an «…attest» is a certificate, not a test. */
const WORK_TAILS = ["test", "testing"];
const isWorkWord = (w: string): boolean =>
  WORK_WORDS.has(w) ||
  WORK_TAILS.some((t) => w.endsWith(t) && w.length - t.length >= 4 && !w.slice(0, -t.length).endsWith("at"));

/** A Jira status as the bar colours it: done, in progress, or open (every
 *  other status). English and Norwegian Jira words, matched whole. */
export function statusBand(status: string): "done" | "work" | "open" {
  const words = status.toLowerCase().replace(/’/g, "'").match(/[\p{L}']+/gu) ?? [];
  if (words.length && DONE_WORDS.has(words[0]!)) return "done";
  return words.some(isWorkWord) ? "work" : "open";
}

export function statusCounts(issues: readonly Pick<AreasIssue, "status">[]): { done: number; work: number; open: number } {
  const c = { done: 0, work: 0, open: 0 };
  for (const i of issues) c[statusBand(i.status)]++;
  return c;
}

// ── Markup ────────────────────────────────────────────────────────────
/** What the markup needs from the reader around it. */
export interface AreasCtx {
  lang: QuestionLanguage;
  wiki: string;
  prefs: AreaPrefs;
  /** The reader's clock, for the age chips. */
  now: number;
  /** An area's reader URL. */
  areaHref(id: string): string;
  /** A work-wiki effort's URL, or null when the reader does not register the
   *  work wiki (the effort then shows as plain text). */
  effortHref(id: string): string | null;
  /** A listed page's URL and title, or null for a page the listing lacks. */
  page(relPath: string): { href: string; title: string } | null;
  /** A listed page named exactly as a Jira key (a stub), or null. */
  keyPage(key: string): { href: string; relPath: string } | null;
  /** A key's Jira browse URL, or null with no URL configured (P4b). */
  jiraHref(key: string): string | null;
  /** Is this effort's fag-page list open? Kept across repaints by effort id. */
  pagesOpen(effortId: string): boolean;
  /** The wiki's home, where the «All areas» overview is. */
  startHref: string;
  /** The home is on screen: the rail's «All areas» entry is the selected one. */
  overviewShown: boolean;
}

/** `dd.mm` in Norwegian, `8 Dec` in English; the year when it is not this one.
 *  The value's day as the day model reads it; a value with no day as it is. */
export function areaDate(iso: string | number, lang: QuestionLanguage, now: number): string {
  const day = calDay(iso);
  if (!day) return String(iso);
  const { y, m, d: dd } = day;
  const thisYear = y === new Date(now).getFullYear();
  if (lang === "no") {
    const ddmm = `${String(dd).padStart(2, "0")}.${String(m).padStart(2, "0")}`;
    return thisYear ? ddmm : `${ddmm}.${y}`;
  }
  // Format the calendar day itself, in UTC, so no zone moves it.
  return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", ...(thisYear ? {} : { year: "numeric" }) });
}

/** Calendar days from `iso`'s day to the reader's local today, never negative
 *  (a value later than today is 0); null for a value with no day. */
export function ageDays(iso: string, now: number): number | null {
  const back = daysBefore(iso, now);
  return back === null ? null : Math.max(0, back);
}

/** `YYYY-MM-DD` of the value's day, or the value as it is. */
function localDay(iso: string): string {
  const day = calDay(iso);
  return day ? `${day.y}-${String(day.m).padStart(2, "0")}-${String(day.d).padStart(2, "0")}` : iso;
}

function ageChip(iso: string | null, now: number): string {
  const age = iso === null ? null : ageDays(iso, now);
  return age === null ? "" : `<span class="wiki-area-age" title="${esc(localDay(iso!))}">${age}d</span>`;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0]!)
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

/** `named`: the written name follows each avatar, so the initials are hidden
 *  from a screen reader; a card's avatars, with no name beside them, are not. */
export function peopleHtml(people: readonly string[], me: string | null, max: number, lang: QuestionLanguage, named = false): string {
  if (!people.length) return "";
  const shown = people
    .slice(0, max)
    .map((n) => `<span class="wiki-area-av${n === me ? " me" : ""}" title="${esc(n)}">${esc(initials(n))}</span>`)
    .join("");
  const more = people.length > max ? `<span class="wiki-area-av-more">${esc(areaWords(lang).more(people.length - max))}</span>` : "";
  return `<span class="wiki-area-people"${named ? ' aria-hidden="true"' : ""}>${shown}${more}</span>`;
}

export function statusBarHtml(issues: readonly AreasIssue[], lang: QuestionLanguage): string {
  const c = statusCounts(issues);
  const n = Math.max(1, issues.length);
  const pct = (k: number) => ((100 * k) / n).toFixed(1) + "%";
  return (
    `<span class="wiki-area-bar" role="img" aria-label="${esc(areaWords(lang).statusBar(c.done, c.work, c.open))}" title="${esc(areaWords(lang).statusBar(c.done, c.work, c.open))}">` +
    `<i class="done" style="width:${pct(c.done)}"></i><i class="work" style="width:${pct(c.work)}"></i><i class="open" style="width:${pct(c.open)}"></i></span>`
  );
}

function cut(s: string, n: number): string {
  const chars = [...s];
  return chars.length > n ? chars.slice(0, n - 1).join("") + "…" : s;
}

/** The map's one-liners carry `⟦relPath⟧` markers: each reads as its file name. */
export function plainOneLine(s: string): string {
  return s.replace(/⟦([^⟧]*)⟧/g, (_m, p: string) => (p.split("/").pop() ?? p).replace(/\.[^.]+$/, ""));
}

/** The window chips and «Without me» (hidden with no owner name). */
export function areaControlsHtml(ctx: Pick<AreasCtx, "lang" | "prefs">, me: string | null): string {
  const w = areaWords(ctx.lang);
  const chips = AREA_WINDOWS.map(
    (d) =>
      `<button type="button" class="wiki-area-chip${ctx.prefs.days === d ? " on" : ""}" data-area-window="${d}" aria-pressed="${ctx.prefs.days === d}" title="${esc(w.windowTitle(d))}">${d} d</button>`,
  ).join("");
  const mine = me
    ? `<button type="button" class="wiki-area-chip${ctx.prefs.withoutMe ? " on" : ""}" data-area-without-me aria-pressed="${ctx.prefs.withoutMe}" title="${esc(w.withoutMeTitle(me))}">${esc(w.withoutMe)}</button>`
    : "";
  return `<span class="wiki-area-controls" role="group" aria-label="${esc(w.controls(Boolean(me)))}">${chips}${mine}</span>`;
}

/** «as of <work map run> · Jira <snapshot>»: every Jira-derived count says its date. */
function asOfHtml(map: AreasMap, ctx: Pick<AreasCtx, "lang" | "now">): string {
  const w = areaWords(ctx.lang);
  const jira = map.snapshotAt ? w.jiraAsOf(areaDate(map.snapshotAt, ctx.lang, ctx.now)) : w.jiraNone;
  return `${esc(w.asOf(areaDate(map.workWiki.runAtMs, ctx.lang, ctx.now)))} · ${esc(jira)}`;
}

/** The rail section's and the pane's state. `other-kind`: the wiki declares
 *  areas but its stored map is another kind. `not-areas`: the pane on a wiki
 *  that is no areas wiki (the rail draws no section there). `stale` on a map:
 *  the last map, kept on screen after its refetch failed. */
export type AreasRailState =
  | { kind: "loading" }
  | { kind: "no-map" }
  | { kind: "map-error" }
  | { kind: "error"; detail: string }
  | { kind: "other-kind"; stored: string }
  | { kind: "not-areas" }
  | { kind: "map"; body: AreasGetBody & { map: AreasMap }; stale?: boolean };

function statusHtml(state: Exclude<AreasRailState, { kind: "map" }>, lang: QuestionLanguage): string {
  const frame = frameWords(lang);
  if (state.kind === "error") return frame.withWhy(esc(frame.areasFailed(state.detail, state.detail)), state.detail);
  return esc(statusText(state, areaWords(lang)));
}

function statusText(state: Exclude<AreasRailState, { kind: "map" | "error" }>, w: Words): string {
  switch (state.kind) {
    case "loading":
      return w.loading;
    case "no-map":
      return w.noMap;
    case "map-error":
      return w.mapError;
    case "other-kind":
      return w.otherKind(state.stored);
    case "not-areas":
      return w.notAreas;
  }
}

function railHeaderHtml(ctx: AreasCtx, me: string | null, controls: boolean): string {
  return (
    `<div class="wiki-list-sec wiki-areas-sec" data-section="areas">` +
    `<span class="wiki-sec-label">${esc(areaWords(ctx.lang).areas)}</span>` +
    (controls ? areaControlsHtml(ctx, me) : "") +
    `</div>`
  );
}

/** The rail's «Areas» section: area cards, then «Whole wiki». `openArea` is
 *  the area the pane shows, marked selected. */
export function areasRailHtml(state: AreasRailState, ctx: AreasCtx, openArea: string | null): string {
  const w = areaWords(ctx.lang);
  if (state.kind !== "map") {
    const said = statusHtml(state, ctx.lang);
    return (
      railHeaderHtml(ctx, null, false) +
      `<div class="wiki-areas-note${state.kind === "map-error" || state.kind === "error" ? " warn" : ""}" data-areas-state="${state.kind}" role="status">${said}` +
      (state.kind === "error" ? ` <button type="button" class="wiki-area-chip" data-areas-retry>${esc(w.retry)}</button>` : "") +
      `</div>`
    );
  }
  const { map, withoutMe: me } = state.body;
  const cards = map.areas.map((a) => areaCardHtml(areaView(a, map, ctx.prefs, me), ctx, me, openArea === a.id)).join("");
  const whole = map.wholeWiki.length
    ? `<div class="wiki-list-sec wiki-areas-sec" data-section="areas-whole"><span class="wiki-sec-label">${esc(w.wholeWiki)}</span></div>` +
      map.wholeWiki.map((e) => wholeRowHtml(e, ctx, map.workWiki.name)).join("")
    : "";
  return (
    railHeaderHtml(ctx, me, true) +
    `<div class="wiki-areas-asof" data-areas-state="map">${asOfHtml(map, ctx)}</div>` +
    (state.stale
      ? `<div class="wiki-areas-note" data-areas-stale role="status">${esc(w.stale)} <button type="button" class="wiki-area-chip" data-areas-retry>${esc(w.retry)}</button></div>`
      : "") +
    `<div class="wiki-areas-cards">${allAreasCardHtml(map, ctx)}${cards}</div>` +
    whole
  );
}

/** The head of the cards: the home, whose «All areas» table compares them. */
function allAreasCardHtml(map: AreasMap, ctx: AreasCtx): string {
  const w = areaWords(ctx.lang);
  const sel = ctx.overviewShown;
  return (
    `<a class="wiki-area-card all${sel ? " sel" : ""}" href="${esc(ctx.startHref)}" data-areas-all${sel ? ' aria-current="page"' : ""}>` +
    `<span class="wiki-area-head"><span class="wiki-area-name">${esc(w.allAreas)}</span></span>` +
    `<span class="wiki-area-meta">${esc(w.areasCount(map.areas.length))}</span></a>`
  );
}

function areaCardHtml(v: AreaView, ctx: AreasCtx, me: string | null, selected: boolean): string {
  const w = areaWords(ctx.lang);
  const meta = [v.efforts.length ? w.efforts(v.efforts.length) : "", w.epics(v.epics.length), w.issues(v.issues.length)].filter(Boolean);
  const moving = v.efforts.filter((e) => e.state === "active" || e.state === "proposed").slice(0, 2);
  return (
    `<a class="wiki-area-card${selected ? " sel" : ""}" href="${esc(ctx.areaHref(v.area.id))}" data-area-link="${esc(v.area.id)}"${selected ? ' aria-current="page"' : ""}>` +
    `<span class="wiki-area-head"><span class="wiki-area-name">${esc(v.area.name)}</span>${ageChip(v.last, ctx.now)}</span>` +
    `<span class="wiki-area-meta"><span class="wiki-area-counts" data-area-counts>${meta.map((m) => `<span>${esc(m)}</span>`).join(" · ")}</span>` +
    peopleHtml(v.people, me, 5, ctx.lang) +
    `</span>` +
    moving.map((e) => `<span class="wiki-area-row"><span class="wiki-area-row-text">◆ ${esc(e.name)}</span>${stateHtml(e.state)}</span>`).join("") +
    v.epics
      .slice(0, 2)
      .map(
        (e) =>
          `<span class="wiki-area-row epic"><span class="wiki-area-row-text muted" title="${esc(`${e.key} · ${e.summary}`)}">▤ ${esc(cut(e.summary, 44))}</span><span class="wiki-area-n">${e.issues.length}</span></span>` +
          statusBarHtml(e.issues, ctx.lang),
      )
      .join("") +
    (v.changes.length
      ? `<span class="wiki-area-row"><span class="wiki-area-row-text muted" title="${esc(w.changesIn(v.changeDays))}">✎ ${esc(w.changes(v.changes.length))}</span></span>`
      : "") +
    `</a>`
  );
}

/** What the links and the issue rows need: the page line (P5) has no area pane around it. */
type LinkCtx = Pick<AreasCtx, "lang" | "now" | "effortHref" | "keyPage" | "jiraHref">;

function effortNameHtml(e: Pick<AreasEffort, "id" | "name">, ctx: LinkCtx, workWiki: string): string {
  const href = ctx.effortHref(e.id);
  return href
    ? `<a class="wiki-area-effort-link" href="${esc(href)}" data-area-effort="${esc(e.id)}">${esc(e.name)}</a>`
    : `<span class="wiki-area-effort-text" data-area-effort="${esc(e.id)}" title="${esc(areaWords(ctx.lang).notRegistered(workWiki))}">${esc(e.name)}</span>`;
}

function wholeRowHtml(e: AreasEffort, ctx: AreasCtx, workWiki: string): string {
  return (
    `<div class="wiki-area-card whole" data-area-whole="${esc(e.id)}">` +
    `<span class="wiki-area-head"><span class="wiki-area-name">${effortNameHtml(e, ctx, workWiki)}</span>${stateHtml(e.state)}</span>` +
    // No «maintenance» label: the wiki-wide list (D6) holds revision and
    // code-vs-docs efforts too, and the map marks none as upkeep.
    effortPagesHtml(e, ctx) +
    `</div>`
  );
}

// ── The pane ──────────────────────────────────────────────────────────
/** The pane's head: the crumb home, the area, the lead and the controls. */
function paneHeadHtml(ctx: AreasCtx, startHref: string, title: string, lead: string, controls: string): string {
  const w = areaWords(ctx.lang);
  return (
    '<div class="wiki-article-head">' +
    `<nav class="wiki-ef-crumbs" aria-label="${frameWords(ctx.lang).breadcrumb}">` +
    `<a class="wiki-bc-wiki" href="${esc(startHref)}"><span aria-hidden="true">⌂</span> ${esc(ctx.wiki || "Wiki")}</a>` +
    `<span class="wiki-ef-sep" aria-hidden="true">›</span><span class="wiki-ef-crumb-theme">${esc(w.areas)}</span>` +
    "</nav>" +
    `<h1>${esc(title)}</h1>` +
    lead +
    controls +
    "</div>"
  );
}

/** The pane when there is no map, or the GET has not answered. */
export function areaStatusPaneHtml(state: Exclude<AreasRailState, { kind: "map" }>, ctx: AreasCtx, id: string, startHref: string): string {
  const w = areaWords(ctx.lang);
  const said = statusHtml(state, ctx.lang);
  return (
    `<div class="wiki-area-page" id="wikiAreaPage" data-area="${esc(id)}" data-area-status="${state.kind}">` +
    paneHeadHtml(ctx, startHref, id, "", "") +
    `<p class="wiki-ef-status${state.kind === "map-error" || state.kind === "error" ? " warn" : ""}" role="status">${said}</p>` +
    (state.kind === "error" ? `<button type="button" class="wiki-ef-retry" data-areas-retry>${esc(w.retry)}</button>` : "") +
    (state.kind === "not-areas" ? `<p><a class="wiki-bc-wiki" href="${esc(startHref)}" data-area-back>${esc(w.back)}</a></p>` : "") +
    "</div>"
  );
}

/** `?area=<id>`: three columns, as the prototype's D view: this wiki's changes
 *  and pages, the work wiki's efforts, and Jira epics with their issues. */
export function areaPaneHtml(body: AreasGetBody & { map: AreasMap }, ctx: AreasCtx, id: string, startHref: string): string {
  const w = areaWords(ctx.lang);
  const { map, withoutMe: me } = body;
  const area = map.areas.find((a) => a.id === id);
  if (!area) {
    const list = map.areas.map((a) => `<li><a href="${esc(ctx.areaHref(a.id))}" data-area-link="${esc(a.id)}">${esc(a.name)}</a></li>`).join("");
    return (
      `<div class="wiki-area-page" id="wikiAreaPage" data-area="${esc(id)}" data-area-status="unknown">` +
      paneHeadHtml(ctx, startHref, id, "", "") +
      `<p class="wiki-ef-status" role="status">${esc(w.unknownArea(id))}</p><ul class="wiki-area-list">${list}</ul></div>`
    );
  }
  const v = areaView(area, map, ctx.prefs, me);
  const lead =
    `<p class="wiki-area-lead"><span data-area-lead-counts>${esc(w.pages(area.pages.length))} · ${esc(w.issuesInWindow(v.issues.length, windowDays(ctx.prefs.days, map.windows.jiraDays)))}</span>` +
    peopleHtml(v.people, me, 14, ctx.lang) +
    `</p><p class="wiki-area-asof">${asOfHtml(map, ctx)}</p>`;
  return (
    `<div class="wiki-area-page" id="wikiAreaPage" data-area="${esc(id)}">` +
    paneHeadHtml(ctx, startHref, area.name, lead, areaControlsHtml(ctx, me)) +
    `<div class="wiki-area-cols">` +
    wikiColHtml(area, v, ctx) +
    effortsColHtml(v, ctx, map.workWiki.name) +
    jiraColHtml(v, ctx, map) +
    `</div></div>`
  );
}

/** The card's ✎ entries (no lint lines), so the two agree; the empty text names
 *  the days they cover. */
function wikiColHtml(area: AreasArea, v: AreaView, ctx: AreasCtx): string {
  const w = areaWords(ctx.lang);
  const changes = v.changes;
  const log = changes.slice(0, 10).map((l) => {
    const first = l.pages.map((p) => ctx.page(p)).find(Boolean);
    const title = first ? `<a class="wiki-ef-plink" href="${esc(first.href)}" data-relpath="${esc(l.pages.find((p) => ctx.page(p))!)}">${esc(l.title)}</a>` : esc(l.title);
    return `<div class="wiki-area-line"><span>${title}</span><span class="wiki-area-via">${esc(areaDate(l.date, ctx.lang, ctx.now))}</span></div>`;
  });
  const pages = area.pages
    .slice(0, 12)
    .map((rel) => {
      const p = ctx.page(rel);
      return p ? `<a class="wiki-ef-plink" href="${esc(p.href)}" data-relpath="${esc(rel)}">${esc(p.title)}</a>` : esc(rel);
    })
    .join('<span class="wiki-wm-sep"> · </span>');
  return (
    `<section class="wiki-area-col" data-area-col="wiki"><h2>${esc(w.wikiCol)}</h2>` +
    (log.length ? log.join("") : `<p class="wiki-area-empty">${esc(w.noChanges(v.changeDays))}</p>`) +
    (changes.length > 10 ? `<p class="wiki-area-empty">${esc(w.more(changes.length - 10))}</p>` : "") +
    `<h3>${esc(w.pagesHead)} (${area.pages.length})</h3><p class="wiki-area-pages">${pages}` +
    (area.pages.length > 12 ? ` <span class="wiki-wm-more">${esc(w.more(area.pages.length - 12))}</span>` : "") +
    `</p></section>`
  );
}

function effortsColHtml(v: AreaView, ctx: AreasCtx, workWiki: string): string {
  const w = areaWords(ctx.lang);
  const cards = v.efforts.map(
    (e) =>
      `<div class="wiki-area-effort" data-area-effort-card="${esc(e.id)}">` +
      `<div class="wiki-area-head">${effortNameHtml(e, ctx, workWiki)}${stateHtml(e.state)}</div>` +
      (e.oneLine ? `<div class="wiki-area-oneline">${esc(cut(plainOneLine(e.oneLine), 140))}</div>` : "") +
      effortPagesHtml(e, ctx) +
      `</div>`,
  );
  return (
    `<section class="wiki-area-col" data-area-col="work"><h2>${esc(w.effortsCol(workWiki))}</h2>` +
    (cards.length ? cards.join("") : `<p class="wiki-area-empty">${esc(w.noEfforts)}</p>`) +
    `</section>`
  );
}

/** A key: to Jira when a browse URL is configured, with the wiki's stub page,
 *  where one exists, as a second link; else to the stub, else plain text. */
function keyHtml(key: string, ctx: LinkCtx): string {
  const p = ctx.keyPage(key);
  const jira = ctx.jiraHref(key);
  if (!jira) return p ? `<a class="wiki-ef-plink wiki-area-key" href="${esc(p.href)}" data-relpath="${esc(p.relPath)}">${esc(key)}</a>` : `<span class="wiki-area-key">${esc(key)}</span>`;
  const w = areaWords(ctx.lang);
  return (
    jiraLinkHtml(key, jira, ctx) +
    (p ? ` <a class="wiki-ef-plink wiki-area-stub" href="${esc(p.href)}" data-relpath="${esc(p.relPath)}" title="${esc(w.stubTitle(key))}">${esc(w.stub)}</a>` : "")
  );
}

/** `fk`: the link's focus key; a key that repeats (one Jira key on several
 *  rows of an effort's page list) gets one scoped to its row. «New tab» is in
 *  the name only: a screen reader reads the title too, as the description. */
function jiraLinkHtml(key: string, href: string, ctx: Pick<AreasCtx, "lang">, fk = `jira:${key}`): string {
  const w = areaWords(ctx.lang);
  return `<a class="wiki-area-key" href="${esc(href)}" target="_blank" rel="noopener noreferrer" data-area-jira="${esc(key)}" data-fk="${esc(fk)}" title="${esc(w.openJira(key))}">${esc(key)}<span class="wiki-sr-only"> ${esc(w.newTab)}</span></a>`;
}

/** How an effort reaches a page: `sister`, `path`, `log`, or `jira:<KEY>` (the key linked as {@link keyHtml} would, minus the stub). `row`: the row's focus-key scope. */
function viaHtml(via: string, ctx: AreasCtx, row: string): string {
  const w = areaWords(ctx.lang);
  if (via === "sister" || via === "path" || via === "log") return `<span class="wiki-area-viakind">${esc(w.via(via))}</span>`;
  if (via.startsWith("jira:")) {
    const key = via.slice(5);
    const href = ctx.jiraHref(key);
    return href ? jiraLinkHtml(key, href, ctx, `${row}|jira:${key}`) : `<span class="wiki-area-key">${esc(key)}</span>`;
  }
  return `<span class="wiki-area-viakind">${esc(via)}</span>`;
}

/** An effort's fag pages, folded: each page with how the effort reaches it
 *  (P4b). Open state comes from {@link AreasCtx.pagesOpen}, by effort id. */
function effortPagesHtml(e: AreasEffort, ctx: AreasCtx): string {
  const w = areaWords(ctx.lang);
  if (!e.pages.length) return `<span class="wiki-area-meta">${esc(w.pages(0))}</span>`;
  const rows = e.pages.map(({ relPath, via }) => {
    const p = ctx.page(relPath);
    // Focus keys by effort and row: one page or Jira key can sit in several
    // efforts' lists, and a rail repaint finds a control by its `data-fk`.
    const row = `pages:${e.id}|${relPath}`;
    const link = p ? `<a class="wiki-ef-plink" href="${esc(p.href)}" data-relpath="${esc(relPath)}" data-fk="${esc(row)}">${esc(p.title)}</a>` : esc(relPath);
    return `<li class="wiki-area-line" data-area-page="${esc(relPath)}"><span>${link}</span><span class="wiki-area-via">${via.map((v) => viaHtml(v, ctx, row)).join(" · ")}</span></li>`;
  });
  return (
    `<details class="wiki-area-effpages" data-area-pages="${esc(e.id)}"${ctx.pagesOpen(e.id) ? " open" : ""}>` +
    // The effort's name sits outside the fold: a screen reader gets it here.
    `<summary data-fk="pages:${esc(e.id)}" title="${esc(w.effortPagesTitle)}"><span class="wiki-sr-only">${esc(e.name)}: </span>${esc(w.pages(e.pages.length))}</summary>` +
    `<ul class="wiki-area-effpage-list">${rows.join("")}</ul></details>`
  );
}

function issueLineHtml(i: AreasIssue, ctx: LinkCtx, withStatus: boolean): string {
  const via = [withStatus ? i.status : "", i.assignee ?? "", i.updated && ageDays(i.updated, ctx.now) !== null ? `${ageDays(i.updated, ctx.now)}d` : ""].filter(Boolean).join(" · ");
  return (
    `<div class="wiki-area-line issue" data-area-issue="${esc(i.key)}"><span>${keyHtml(i.key, ctx)} <span class="wiki-area-muted">${esc(cut(i.summary, 70))}</span></span>` +
    `<span class="wiki-area-via">${esc(via)}</span></div>`
  );
}

function jiraColHtml(v: AreaView, ctx: AreasCtx, map: AreasMap): string {
  const w = areaWords(ctx.lang);
  const epics = v.epics.map(
    (e) =>
      `<details class="wiki-area-epic" data-area-epic="${esc(e.key)}">` +
      // No link inside <summary>: <summary> is interactive, so a link in it is
      // nested interactive content. The key is text, and the epic's page link
      // opens the body.
      `<summary><span class="wiki-area-line"><span><span class="wiki-area-key">${esc(e.key)}</span> ${esc(cut(e.summary, 60))}</span><span class="wiki-area-n">${e.issues.length}</span></span>` +
      statusBarHtml(e.issues, ctx.lang) +
      `</summary>` +
      (ctx.keyPage(e.key) || ctx.jiraHref(e.key) ? `<div class="wiki-area-epic-page">${keyHtml(e.key, ctx)}</div>` : "") +
      e.issues.map((i) => issueLineHtml(i, ctx, true)).join("") +
      `</details>`,
  );
  const loose = v.loose.slice(0, 8).map((i) => issueLineHtml(i, ctx, false));
  // «Jira per 02.12»: the word once. The h2 is uppercase; the date span keeps
  // its own case (`.wiki-area-h-date` sets `text-transform: none`).
  const date = map.snapshotAt ? ` <span class="wiki-area-h-date">${esc(w.asOf(areaDate(map.snapshotAt, ctx.lang, ctx.now)))}</span>` : "";
  return (
    `<section class="wiki-area-col" data-area-col="jira"><h2>${esc(w.jiraCol)}${date}</h2>` +
    (epics.length ? epics.join("") : `<p class="wiki-area-empty">${esc(w.noEpics)}</p>`) +
    (loose.length ? `<p class="wiki-area-sub">${esc(w.loose)}</p>${loose.join("")}` : "") +
    (v.loose.length > 8 ? `<p class="wiki-area-empty">${esc(w.more(v.loose.length - 8))}</p>` : "") +
    `</section>`
  );
}

// ── The overview (P4b) ────────────────────────────────────────────────
/** One row per area, counted by {@link areaView} as the cards are, so the two
 *  always agree, except the changes: the stored log window, not the chip's
 *  ({@link overviewChangeDays}); then the «no area» issues. */
export interface OverviewRow {
  id: string;
  name: string;
  pages: number;
  changes: number;
  efforts: number;
  epics: number;
  issues: number;
  people: string[];
}

/** The overview's change column: the map's whole stored log window, whatever
 *  the chip (P4b: «content changes in the log window»); the chip's days only
 *  when the stored days are unusable. */
export function overviewChangeDays(map: Pick<AreasMap, "windows">, prefs: AreaPrefs): number {
  const stored = map.windows.logDays;
  return Number.isFinite(stored) && stored >= 0 ? stored : prefs.days;
}

export function overviewRows(map: AreasMap, prefs: AreaPrefs, me: string | null): OverviewRow[] {
  const changeDays = overviewChangeDays(map, prefs);
  return map.areas.map((a) => {
    const v = areaView(a, map, prefs, me);
    const changes = a.log.filter((l) => logInWindow(l, map.workWiki.runAtMs, changeDays)).length;
    return { id: a.id, name: a.name, pages: a.pages.length, changes, efforts: v.efforts.length, epics: v.epics.length, issues: v.issues.length, people: v.people };
  });
}

/** The home's «All areas» table on an areas wiki: `?wiki=` with no `?area=`. */
export function areasOverviewHtml(state: AreasRailState, ctx: AreasCtx): string {
  const w = areaWords(ctx.lang);
  const head = (controls: string) => `<div class="wiki-areas-ov-head"><h2 id="wikiAreasOvTitle">${esc(w.allAreas)}</h2>${controls}</div>`;
  if (state.kind !== "map") {
    return (
      head("") +
      `<p class="wiki-areas-note${state.kind === "map-error" || state.kind === "error" ? " warn" : ""}" data-areas-state="${state.kind}" role="status">${statusHtml(state, ctx.lang)}</p>`
    );
  }
  const { map, withoutMe: me } = state.body;
  const changeDays = overviewChangeDays(map, ctx.prefs);
  const issueDays = windowDays(ctx.prefs.days, map.windows.jiraDays);
  const c = w.cols;
  const th = (label: string, title = "") => `<th scope="col"${title ? ` title="${esc(title)}"` : ""}>${esc(label)}</th>`;
  const num = (n: number, col: string) => `<td class="n" data-col="${col}">${n}</td>`;
  const rows = overviewRows(map, ctx.prefs, me).map(
    (r) =>
      `<tr data-area-row="${esc(r.id)}"><th scope="row"><a href="${esc(ctx.areaHref(r.id))}" data-area-link="${esc(r.id)}" data-fk="area:${esc(r.id)}">${esc(r.name)}</a></th>` +
      num(r.pages, "pages") + num(r.changes, "changes") + num(r.efforts, "efforts") + num(r.epics, "epics") + num(r.issues, "issues") +
      `<td class="n" data-col="people"><span class="wiki-areas-ov-people"><span>${r.people.length}</span>${peopleHtml(r.people, me, 4, ctx.lang)}</span></td></tr>`,
  );
  const unplaced = unplacedInView(map, ctx.prefs, me);
  // A «—» is read as words (the dash itself is hidden), and the row's
  // explanation is a visible note the row header points at, not only a title.
  const dash = (col: string, words: string, title = "") =>
    `<td class="n dash" data-col="${col}"${title ? ` title="${esc(title)}"` : ""}><span aria-hidden="true">—</span><span class="wiki-sr-only">${esc(words)}</span></td>`;
  const noArea =
    `<tr class="wiki-areas-ov-none" data-area-row="none"><th scope="row" aria-describedby="wikiAreasOvNone" title="${esc(w.noAreaTitle(issueDays))}">${esc(w.noArea)}</th>` +
    ["pages", "changes", "efforts", "epics"].map((col) => dash(col, w.dash.notCounted)).join("") +
    (unplaced ? num(unplaced.length, "issues") : dash("issues", w.dash.notStored, w.notStored)) +
    dash("people", w.dash.notCounted) +
    `</tr>`;
  const note = `${w.noArea}: ${w.noAreaTitle(issueDays)}.${unplaced ? "" : ` ${w.notStored}.`}`;
  return (
    head(areaControlsHtml(ctx, me)) +
    `<p class="wiki-area-asof">${asOfHtml(map, ctx)}</p>` +
    (state.stale ? `<p class="wiki-areas-note" data-areas-stale role="status">${esc(w.stale)}</p>` : "") +
    `<div class="wiki-areas-ov-scroll"><table class="wiki-areas-ov" data-areas-overview aria-labelledby="wikiAreasOvTitle">` +
    `<thead><tr>${th(c.area)}${th(c.pages)}${th(`${c.changes} ${changeDays} d`, w.changesTitle(changeDays))}${th(c.efforts)}${th(c.epics)}${th(`${c.issues} ${issueDays} d`, w.windowTitle(issueDays))}${th(c.people)}</tr></thead>` +
    `<tbody>${rows.join("")}${noArea}</tbody></table></div>` +
    `<p class="wiki-areas-ov-note" id="wikiAreasOvNone">${esc(note)}</p>`
  );
}

// ── The connections panel on `?area=` (P4b) ──────────────────────────
/** The right panel beside an area: its pages, its people in the window and
 *  its efforts, as the effort page lists related efforts there. */
export function areaConnHtml(body: AreasGetBody & { map: AreasMap }, ctx: AreasCtx, id: string): string {
  const w = areaWords(ctx.lang);
  const area = body.map.areas.find((a) => a.id === id);
  if (!area) return "";
  const v = areaView(area, body.map, ctx.prefs, body.withoutMe);
  const section = (title: string, items: string[], key: string) =>
    `<div class="wiki-conn-section" data-area-conn="${key}"><div class="wiki-ef-conn-title">${esc(title)}</div>` +
    (items.length ? `<ul class="wiki-ef-conns">${items.map((i) => `<li class="wiki-ef-conn">${i}</li>`).join("")}</ul>` : `<div class="wiki-ef-conn-empty">${esc(w.connNone)}</div>`) +
    `</div>`;
  const pages = area.pages.map((rel) => {
    const p = ctx.page(rel);
    return p ? `<a class="wiki-ef-plink" href="${esc(p.href)}" data-relpath="${esc(rel)}">${esc(p.title)}</a>` : esc(rel);
  });
  const people = v.people.map((n) => `${peopleHtml([n], body.withoutMe, 1, ctx.lang, true)} <span class="wiki-area-person">${esc(n)}</span>`);
  const efforts = v.efforts.map((e) => `${effortNameHtml(e, ctx, body.map.workWiki.name)} ${stateHtml(e.state)}`);
  return section(w.connPages(pages.length), pages, "pages") + section(w.connPeople(people.length), people, "people") + section(w.connEfforts(efforts.length), efforts, "efforts");
}

// ── The page line (P5) ────────────────────────────────────────────────
/** The `areas` field of `GET /api/wiki/page` (`AreasPageLine`, `page-line.ts`). */
export interface PageAreasLine {
  workWiki: string;
  efforts: Pick<AreasEffort, "id" | "name" | "state">[];
  issues: AreasIssue[];
  jiraBrowseUrl: string | null;
}

/** Effort chips on the line; the rest read «+N more» with their names in its title. */
export const PAGE_LINE_EFFORTS = 3;
/** Issues in the «I arbeid» fold, as the prototype's page view shows. */
export const PAGE_LINE_ISSUES = 10;

/** The id of the «I arbeid» list, which its toggle controls. */
export const PAGE_WORK_LIST_ID = "wikiPageWork";

/** A fag page's line in the status line (D9: the twin chip's row): one chip
 *  per effort that reaches the page, moving efforts first, then the «I
 *  arbeid» toggle (`line`), and the open issues it cites, newest first
 *  (`list`), which `statusLineHtml` places after «Om siden»: opened, the list
 *  is a row of its own below every control, so nothing above it moves and
 *  focus order is reading order. Both "" with neither. */
export function pageAreasLineHtml(line: PageAreasLine, ctx: LinkCtx): { line: string; list: string } {
  const w = areaWords(ctx.lang);
  const efforts = line.efforts
    .map((e, k) => ({ e, k }))
    .sort((a, b) => (STATE_ORDER[a.e.state] ?? 9) - (STATE_ORDER[b.e.state] ?? 9) || a.k - b.k)
    .map((x) => x.e);
  const shown = efforts.slice(0, PAGE_LINE_EFFORTS);
  const rest = efforts.slice(PAGE_LINE_EFFORTS);
  const chips =
    shown
      .map(
        (e) =>
          `<span class="wiki-sl-effort" data-page-effort="${esc(e.id)}"><span aria-hidden="true">◆</span>${effortNameHtml(e, ctx, line.workWiki)}${stateHtml(e.state)}</span>`,
      )
      .join("") +
    // The rest by name in the title, and for a screen reader in the text.
    (rest.length
      ? `<span class="wiki-sl-effort-more" title="${esc(rest.map((e) => e.name).join(", "))}"><span aria-hidden="true">${esc(w.pageEffortsMore(rest.length))}</span>` +
        `<span class="wiki-sr-only">${esc(`${w.pageEffortsMore(rest.length)}: ${rest.map((e) => e.name).join(", ")}`)}</span></span>`
      : "");
  const issues = line.issues;
  const toggle = issues.length
    ? `<button type="button" class="wiki-sl-work" data-page-work data-fk="page-work" aria-expanded="false" aria-controls="${PAGE_WORK_LIST_ID}" title="${esc(w.inWorkTitle)}">` +
      `${esc(w.inWork)} <span class="wiki-sl-work-n">· ${esc(w.openIssues(issues.length))}</span></button>`
    : "";
  const list = issues.length
    ? `<div class="wiki-sl-work-list" id="${PAGE_WORK_LIST_ID}" data-page-work-list hidden>${issues
        .slice(0, PAGE_LINE_ISSUES)
        .map((i) => issueLineHtml(i, ctx, true))
        .join("")}` +
      (issues.length > PAGE_LINE_ISSUES ? `<p class="wiki-area-empty" data-page-work-more>${esc(w.more(issues.length - PAGE_LINE_ISSUES))}</p>` : "") +
      `</div>`
    : "";
  return { line: chips || toggle ? `<span class="wiki-sl-areas" data-page-areas>${chips}${toggle}</span>` : "", list };
}
