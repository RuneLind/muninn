/**
 * The effort page (plan `muninn-wiki-work-map`, P3): `?effort=<id>` in the
 * article pane, over the stored `.work-map.json` joined to the live listing.
 * Pure and DOM-free — the fetch and the URL state live in `wiki-effort-controller.ts`
 * (`renderEffort`); its clicks are routed by the shell's body click delegate.
 *
 * Every string in the map is model output, so all of it is escaped; prose
 * markers go through the card's `proseHtml`, so a page the listing no longer
 * holds reads as its file stem.
 */

import { ownLang } from "./wiki-reader-language.ts";
import { joinWorkMap, type JoinableEarlierList, type JoinedEarlierEffort, type JoinedEffort, type JoinedEffortPage, type JoinedWorkMap } from "../../../wiki/work-map/join.ts";
import { declaredEffortOf, EFFORT_ID_RE, osloDay, slugifyEffortId } from "../../../wiki/work-map/ids.ts";
import type { EarlierList } from "../../../wiki/work-map/earlier.ts";
import type { WorkMap, WorkMapDaily, WorkMapRetired } from "../../../wiki/work-map/schema.ts";
import { normalizeRelPath } from "../../../wiki/rel-path.ts";
import { escHtml as esc } from "./escape.ts";
import { frameWords } from "./wiki-frame-words.ts";
import { ACTIVITY_WORDS, cardDay, countOf } from "../../../format/quiet-header.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import { effortNeedItems, isNestedEffort, lastActiveDays, openNeeds, proseHtml, type CardPage } from "./wiki-work-card.ts";

/** The URL parameter that names an effort. */
export const EFFORT_PARAM = "effort";
/** The windows `dailyActivity` counts over: commits for the last 28 days,
 *  sessions for the last 8 (`WORK_WINDOW_MS`). Both are rolling, so each
 *  reaches into one more Oslo calendar day, and a DST change moves that by
 *  one: the strip spans 28–30 days. */
export const STRIP_DAYS = 28;
export const STRIP_SESSION_DAYS = 8;
const DAY_MS = 86_400_000;
/** Lineage indent stops growing past this depth. */
const MAX_INDENT = 4;

/** The listing fields the page reads. */
export interface EffortPageListing extends CardPage {
  plan_status?: string;
}

export interface EffortViewInput<P extends EffortPageListing> {
  map: WorkMap;
  /** The wiki's earlier list (rail tabs PR 2), when it has one. */
  earlier?: JoinableEarlierList | null;
  pages: readonly P[];
  id: string;
  /** The wiki's display name for the first crumb. */
  wiki: string;
  /** The overview URL (the Your work card's view). */
  startHref: string;
  hrefFor(relPath: string): string;
  effortHref(id: string): string;
  /** A page's plan-status pill, the reader's own spelling; "" for none. */
  pill?(page: P): string;
  /** Needs-you keys marked done on the card for this run. */
  done?: ReadonlySet<string>;
  /** …and those the card's GitHub check found done (`workMapStruckSet`). */
  struck?: ReadonlySet<string>;
  now: number;
  /** The map is the pod's slim effort file (rail tabs slice 5): no theme, no
   *  confidence, no activity, no related efforts and no organize run to name,
   *  so the page draws none of them, only the name, the state, the day of an
   *  earlier effort and the pages. */
  slim?: boolean;
}

/**
 * The effort id an `?effort=` value names: null for an empty or blank value
 * (the URL means the start view); a value `EFFORT_ID_RE` accepts as typed, so
 * a stored id the slug would change (`a--b`) is never rewritten; else its slug,
 * so `Work-Map` opens `work-map`. A value with no slug (`日本語`, `🚀`) stays as
 * typed and reads as a dropped id.
 */
export function canonicalEffortParam(raw: string | null): string | null {
  if (raw === null || raw.trim() === "") return null;
  if (EFFORT_ID_RE.test(raw)) return raw;
  return slugifyEffortId(raw) || raw;
}

/** What an id names in a joined map of either kind (`E` its efforts or themes, `R` its retired entries). */
export type LookupOf<E, R> = { kind: "found"; effort: E } | { kind: "retired"; retired: R } | { kind: "dropped"; matches: E[] };
/** …and, on a work map with an earlier list, an effort that left the map. */
type WithEarlier<L, X> = L | { kind: "earlier"; earlier: X };
export type EffortLookup<P> = WithEarlier<LookupOf<JoinedEffort<P>, WorkMapRetired>, JoinedEarlierEffort<P>>;

type NamedEffort = { id: string; name: string; aliases?: readonly string[] };

/**
 * Find `id` in the joined map. A missing id is `dropped`; the stored map keeps
 * no record of a dropped effort's pages, so it is matched to a current effort
 * only when one of that effort's aliases, or its name, slugifies to the id.
 * An earlier effort is asked before `retired`: both can name it, and only the
 * entry knows its pages and its last line.
 */
export function lookupEffort<E extends NamedEffort, R extends { id: string }>(map: { efforts: readonly E[]; retired?: readonly R[]; earlier?: undefined }, id: string): LookupOf<E, R>;
export function lookupEffort<E extends NamedEffort, R extends { id: string }, X extends { id: string }>(
  map: { efforts: readonly E[]; retired?: readonly R[]; earlier?: readonly X[] },
  id: string,
): WithEarlier<LookupOf<E, R>, X>;
export function lookupEffort<E extends NamedEffort, R extends { id: string }, X extends { id: string }>(
  map: { efforts: readonly E[]; retired?: readonly R[]; earlier?: readonly X[] },
  id: string,
): WithEarlier<LookupOf<E, R>, X> {
  const left = (rid: string): { kind: "earlier"; earlier: X } | { kind: "retired"; retired: R } | null => {
    const earlier = map.earlier?.find((e) => e.id === rid);
    if (earlier) return { kind: "earlier", earlier };
    const retired = map.retired?.find((r) => r.id === rid);
    return retired ? { kind: "retired", retired } : null;
  };
  // An exact id wins: the schema accepts ids the slug changes (`a--b`).
  const exact = map.efforts.find((e) => e.id === id);
  if (exact) return { kind: "found", effort: exact };
  const leftExact = left(id);
  if (leftExact) return leftExact;
  // Otherwise `id` is compared as its slug; one that is no valid effort id
  // (empty slug, too long) is dropped with no match, so an empty name slug
  // never matches.
  const key = slugifyEffortId(id);
  if (!EFFORT_ID_RE.test(key)) return { kind: "dropped", matches: [] };
  const effort = map.efforts.find((e) => e.id === key);
  if (effort) return { kind: "found", effort };
  // An earlier or a retired id (P6) answers before the dropped fallback.
  const leftSlug = left(key);
  if (leftSlug) return leftSlug;
  const matches = map.efforts.filter((e) => slugifyEffortId(e.name) === key || (e.aliases ?? []).some((a) => slugifyEffortId(a) === key));
  return { kind: "dropped", matches };
}

export interface LineageRow<P> {
  page: JoinedEffortPage<P>;
  depth: number;
}

/**
 * The effort's pages in lineage order: roots (no `derivedFrom`, or one naming
 * a page outside the effort) in map order, each followed by its descendants
 * depth-first, children in map order. A page left unvisited (a `derivedFrom`
 * cycle) follows as a root, so every page shows once.
 */
export function lineageOrder<P>(pages: readonly JoinedEffortPage<P>[]): LineageRow<P>[] {
  const key = (rel: string) => normalizeRelPath(rel);
  const inEffort = new Set(pages.map((p) => key(p.id)));
  const childrenOf = new Map<string, JoinedEffortPage<P>[]>();
  for (const p of pages) {
    if (p.derivedFrom === undefined || !inEffort.has(key(p.derivedFrom)) || key(p.derivedFrom) === key(p.id)) continue;
    const k = key(p.derivedFrom);
    const list = childrenOf.get(k) ?? [];
    list.push(p);
    childrenOf.set(k, list);
  }
  const out: LineageRow<P>[] = [];
  const seen = new Set<string>();
  const walk = (p: JoinedEffortPage<P>, depth: number) => {
    if (seen.has(key(p.id))) return;
    seen.add(key(p.id));
    out.push({ page: p, depth });
    for (const c of childrenOf.get(key(p.id)) ?? []) walk(c, depth + 1);
  };
  const isRoot = (p: JoinedEffortPage<P>) =>
    p.derivedFrom === undefined || !inEffort.has(key(p.derivedFrom)) || key(p.derivedFrom) === key(p.id);
  for (const p of pages) if (isRoot(p)) walk(p, 0);
  for (const p of pages) walk(p, 0);
  return out;
}

export interface StripDay {
  day: string;
  commits: number;
  /** null before the sessions window: that day counts commits only. */
  sessions: number | null;
}

/** `YYYY-MM-DD` minus `n` calendar days. */
function minusDays(day: string, n: number): string {
  const t = Date.parse(day + "T12:00:00Z") - n * DAY_MS;
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * The Oslo days the run's windows touch, oldest first: from the day 28 × 24 h
 * before the run (or an older stored day) to the run's own day. A day missing
 * from `daily` (only active days are stored) reads as zero.
 */
export function activityStrip(
  daily: readonly WorkMapDaily[],
  runAtMs: number,
  sessionsSinceMs: number = runAtMs - STRIP_SESSION_DAYS * DAY_MS,
): StripDay[] {
  const end = osloDay(runAtMs);
  const from = sessionsFromDay(daily, runAtMs, sessionsSinceMs);
  let start = osloDay(runAtMs - STRIP_DAYS * DAY_MS);
  for (const d of daily) if (d.day < start) start = d.day;
  const byDay = new Map(daily.map((d) => [d.day, d]));
  const out: StripDay[] = [];
  for (let day = start; day <= end; day = minusDays(day, -1)) {
    const d = byDay.get(day);
    out.push({ day, commits: d?.commits ?? 0, sessions: day >= from ? (d?.sessions ?? 0) : null });
  }
  return out;
}

/**
 * The first day that counts sessions: the earlier of the sessions memo's first
 * Oslo day (`sessionsSinceMs`) and the oldest stored day with a session, never
 * after the run's own day. Every day from it on carries sessions, every day
 * before it `null`, so no stored session sits in the commits-only run.
 */
export function sessionsFromDay(
  daily: readonly WorkMapDaily[],
  runAtMs: number,
  sessionsSinceMs: number = runAtMs - STRIP_SESSION_DAYS * DAY_MS,
): string {
  let from = osloDay(Math.min(sessionsSinceMs, runAtMs));
  for (const d of daily) if (d.sessions > 0 && d.day < from) from = d.day;
  return from;
}

export const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** One day's tooltip: no "0 sessions" — a day with commits and no session
 *  reported says only what it has. In the wiki's language (D4). */
export function stripDayLabel(d: StripDay, lang: QuestionLanguage = "en"): string {
  const w = ACTIVITY_WORDS[lang];
  const parts: string[] = [];
  if (d.commits) parts.push(countOf(d.commits, w.commit));
  if (d.sessions) parts.push(countOf(d.sessions, w.session));
  return `${cardDay(d.day, lang)}: ${parts.length ? parts.join(", ") : w.noActivity}`;
}

/** A day's shade, 0 (no commit) to 4 (the strip's busiest day). */
function stripLevel(commits: number, maxCommits: number): number {
  return commits === 0 ? 0 : Math.max(1, Math.ceil((commits / Math.max(1, maxCommits)) * 4));
}

/** The strip's days with their shade and session mark, and the commits and
 *  sessions summed over them: what the head card's ARBEIDET line draws (D2). */
export function stripTotals(
  daily: readonly WorkMapDaily[],
  runAtMs: number,
  sessionsSinceMs?: number,
): { days: { day: string; level: number; session: boolean }[]; commits: number; sessions: number } {
  const days = activityStrip(daily, runAtMs, sessionsSinceMs);
  const max = Math.max(1, ...days.map((d) => d.commits));
  return {
    days: days.map((d) => ({ day: d.day, level: stripLevel(d.commits, max), session: (d.sessions ?? 0) > 0 })),
    commits: days.reduce((n, d) => n + d.commits, 0),
    sessions: days.reduce((n, d) => n + (d.sessions ?? 0), 0),
  };
}

/**
 * The effort's last 28 days as one strip of cells: a cell per Oslo
 * day, darker for more commits, a dot on a day with a session, and the days
 * before the sessions window in a run of their own. `lang` sets its words and,
 * on `no`, its dates (D4 in mimir `plans/muninn-wiki-effort-line-and-page-chain`);
 * the effort page passes none.
 */
export function activityStripHtml(
  daily: readonly WorkMapDaily[],
  runAtMs: number,
  sessionsSinceMs?: number,
  headTag: "h2" | "div" = "h2",
  lang: QuestionLanguage = "en",
): string {
  const w = ACTIVITY_WORDS[lang];
  const days = activityStrip(daily, runAtMs, sessionsSinceMs);
  const from = sessionsFromDay(daily, runAtMs, sessionsSinceMs);
  const maxCommits = Math.max(1, ...days.map((d) => d.commits));
  const commits = days.reduce((n, d) => n + d.commits, 0);
  const activeDays = days.filter((d) => d.commits > 0 || (d.sessions ?? 0) > 0).length;
  const sessions = days.reduce((n, d) => n + (d.sessions ?? 0), 0);
  const cell = (d: StripDay) => {
    const level = stripLevel(d.commits, maxCommits);
    const label = stripDayLabel(d, lang);
    return (
      `<span class="wiki-ef-day lvl-${level}${d.sessions === null ? " old" : ""}" title="${esc(label)}">` +
      (d.sessions ? `<span class="wiki-ef-sess" aria-hidden="true"></span>` : "") +
      "</span>"
    );
  };
  const split = days.findIndex((d) => d.day >= from);
  const old = days.slice(0, split);
  const recent = days.slice(split);
  // The text names the session run's first CELL, which a memo older than the
  // strip would otherwise put before the strip's first day.
  const since = cardDay(recent[0]!.day, lang);
  const run = (cls: string, label: string, ds: StripDay[]) =>
    ds.length === 0
      ? ""
      : `<div class="wiki-ef-run${cls}" style="--ef-cells:${ds.length}"><div class="wiki-ef-run-label">${label}</div><div class="wiki-ef-cells">${ds.map(cell).join("")}</div></div>`;
  const summary =
    activeDays === 0
      ? w.none
      : w.commitsOn(countOf(commits, w.commit), countOf(activeDays, w.day)) + (sessions ? ` · ${w.sessionsSince(countOf(sessions, w.session), since)}` : "");
  return (
    // The head card under an article passes "div": its strip is no section of the article.
    `<section class="wiki-ef-section wiki-ef-activity" lang="${lang === "no" ? "nb" : "en"}"><${headTag} class="wiki-ef-h">${esc(w.heading)}</${headTag}>` +
    `<div class="wiki-ef-strip" role="img" tabindex="0" aria-label="${esc(`${summary}.${old.length ? ` ${w.before(since)}` : ""}`)}">` +
    run(" old", esc(w.earlier), old) +
    run("", esc(w.since(since)), recent) +
    "</div>" +
    `<div class="wiki-ef-strip-foot"><span>${esc(cardDay(days[0]!.day, lang))}</span><span class="wiki-ef-strip-sum">${esc(activeDays === 0 ? summary + "." : summary)}</span><span>${esc(cardDay(days[days.length - 1]!.day, lang))}</span></div>` +
    `<div class="wiki-ef-legend">${esc(w.legend(since))}</div>` +
    "</section>"
  );
}

// ── The view ──────────────────────────────────────────────────────────
export interface EffortView {
  /** The article pane's HTML. */
  article: string;
  /** The Connections pane's HTML. */
  connections: string;
}

export function pageTitle(page: CardPage): string {
  return page.displayTitle || page.title || (page.relPath.split("/").pop() || page.relPath).replace(/\.[^.]+$/, "");
}

/** An owner's map has words in English the published one (`slim`) says in the wiki's language. */
const toolLang = (slim: boolean | undefined): string => (slim ? "" : ' lang="en"');

export function stateHtml(state: string): string {
  return `<span class="wiki-wm-state wm-state-${esc(state)}"${ownLang()}>${esc(frameWords().state(state))}</span>`;
}

export function effortLinkHtml(e: { id: string; name: string }, href: (id: string) => string, cls = "wiki-ef-elink"): string {
  return `<a class="${cls}" href="${esc(href(e.id))}" data-effort-link="${esc(e.id)}">${esc(e.name)}</a>`;
}

/** `home` names the second crumb on a themes map, in English: the theme's domain group. Without it: «Efforts». */
export function crumbsHtml(input: { wiki: string; startHref: string }, tail: string[], home?: string): string {
  return (
    `<nav class="wiki-ef-crumbs"${ownLang()} aria-label="${frameWords().breadcrumb}">` +
    `<a class="wiki-bc-wiki" href="${esc(input.startHref)}" title="${frameWords().backToOverview}"><span aria-hidden="true">⌂</span> ${esc(input.wiki || "Wiki")}</a>` +
    '<span class="wiki-ef-sep" aria-hidden="true">›</span>' +
    `<a class="wiki-ef-crumb" href="${esc(input.startHref)}" data-effort-home${home ? ' lang="en"' : ""}>${esc(home ?? frameWords().tabEfforts)}</a>` +
    tail.map((t) => `<span class="wiki-ef-sep" aria-hidden="true">›</span>${t}`).join("") +
    "</nav>"
  );
}

function activeLabel(days: number | null): string {
  if (days === null) return "";
  return days === 0 ? "active today" : days === 1 ? "active yesterday" : `active ${days} d ago`;
}

/** The effort page, or the «no longer in the map» page for an id the map
 *  does not hold. */
export function effortView<P extends EffortPageListing>(input: EffortViewInput<P>): EffortView {
  const joined = joinWorkMap(input.map, input.pages, input.now, input.earlier);
  const byKey = new Map<string, CardPage>(input.pages.map((p) => [normalizeRelPath(p.relPath), p]));
  const prose = (s: string) => proseHtml(s, byKey, input.hrefFor);
  const found = lookupEffort(joined, input.id);
  if (found.kind === "dropped") return droppedView(input, found.matches);
  if (found.kind === "earlier") return earlierView(input, found.earlier, prose);
  if (found.kind === "retired") return retiredView(input, found.retired);
  const e = found.effort;
  const efforts = joined.efforts;
  // The card's rule: a parent chain that cycles or dangles leaves the effort top-level.
  const parent = isNestedEffort(e, efforts) ? efforts.find((x) => x.id === e.parent) : undefined;
  const themes = joined.themes.filter((t) => t.efforts.includes(e.id));
  const tail: string[] = [];
  if (!input.slim) tail.push(themes[0] ? `<span class="wiki-ef-crumb-theme">${esc(themes[0].name)}</span>` : '<span class="wiki-ef-crumb-theme" lang="en">No theme</span>');
  if (parent) tail.push(effortLinkHtml(parent, input.effortHref, "wiki-ef-crumb"));

  // «No longer in the wiki» counts map pages the listing lacks; a page that
  // declared another effort since the run is moved, not gone (P6).
  const stored = input.map.efforts.find((x) => x.id === e.id);
  const gone = (stored?.pages ?? []).filter((p) => !byKey.has(normalizeRelPath(p.id))).length;
  const meta: string[] = [stateHtml(e.state)];
  meta.push(`<span class="wiki-ef-meta">${esc(frameWords().nPages(e.pages.length))}${gone > 0 ? esc(frameWords().nGone(gone)) : ""}</span>`);
  if (!input.slim) {
    meta.push(`<span class="wiki-ef-meta" lang="en" title="How sure the organize run was that these pages are one piece of work">confidence ${esc(confidenceLabel(e.confidence))}</span>`);
    const active = activeLabel(lastActiveDays(e, input.now));
    if (active) meta.push(`<span class="wiki-ef-meta" lang="en">${esc(active)}</span>`);
  }

  const inShort =
    e.oneLine || e.next
      ? `<section class="wiki-ef-tldr"><div class="wiki-ef-tldr-label">${frameWords().inShort}</div>` +
        (e.oneLine ? `<p class="wiki-ef-oneline">${prose(e.oneLine)}</p>` : "") +
        (e.next ? `<p class="wiki-ef-next"><span class="wiki-ef-next-label">${frameWords().next}:</span> ${prose(e.next)}</p>` : "") +
        "</section>"
      : "";

  const article =
    `<div class="wiki-effort" id="wikiEffortPage" data-effort="${esc(e.id)}">` +
    '<div class="wiki-article-head">' +
    crumbsHtml(input, tail) +
    `<h1>${esc(e.name)}</h1>` +
    proposalHtml(e, prose) +
    `<div class="wiki-meta-row wiki-ef-metarow">${meta.join("")}</div>` +
    "</div>" +
    inShort +
    needsHtml(joined, input.map, e.id, input.done ?? new Set(), input.struck ?? new Set(), prose) +
    subEffortsHtml(e, efforts, input.effortHref) +
    pagesHtml(e, input, gone) +
    (e.earlierPages?.length
      ? // A slim map names no organize run: the pod has none.
        pageTreeHtml(e.earlierPages, input, frameWords().earlierInEffort, input.slim ? frameWords().olderPages : "Older pages of this effort; the last organize run did not place them.")
      : "") +
    movedHtml(e, joined, input, byKey) +
    (input.slim ? "" : activityStripHtml(e.daily, input.map.runAtMs, input.map.coverage.sessionsSinceMs)) +
    (e.why ? `<section class="wiki-ef-section"><h2 class="wiki-ef-h">${frameWords().whyTogether}</h2><p class="wiki-ef-why">${prose(e.why)}</p></section>` : "") +
    (input.slim ? "" : `<div class="wiki-ef-foot" lang="en">From the work map organized ${esc(new Date(input.map.runAtMs).toLocaleString())}.</div>`) +
    "</div>";

  const connections = input.slim ? slimConnections() : connectionsHtml(e, joined, themes, input, prose);
  return { article: withFocusKeys(article, "a"), connections: withFocusKeys(connections, "c") };
}

/** The Connections pane on a slim map: the file carries no related efforts
 *  and no themes, so «None» and «in no theme» would be made up. */
const slimConnections = (): string => `<div class="wiki-ef-conn-empty">${frameWords().effortNoLinks}</div>`;

/** Why the two buttons are off: P1 of plan `muninn-wiki-effort-names` shows
 *  the run's proposal read-only; P2 makes Rename and Keep write. */
export const PROPOSAL_BUTTONS_OFF = "Not yet: for now the nightly run only suggests a name";

/** The run's name proposal under the title: «name» — why · Rename · Keep, both
 *  buttons disabled. "" when the effort carries none. */
export function proposalHtml(e: { proposedName?: string; proposedWhy?: string }, prose: (s: string) => string): string {
  if (!e.proposedName) return "";
  const btn = (label: string) => `<button type="button" class="wiki-ef-proposal-btn" disabled title="${esc(PROPOSAL_BUTTONS_OFF)}">${label}</button>`;
  return (
    '<p lang="en" class="wiki-ef-proposal">' +
    `<span class="wiki-ef-proposal-label">Suggested name:</span> <span class="wiki-ef-proposal-name">«${esc(e.proposedName)}»</span>` +
    (e.proposedWhy ? ` <span class="wiki-ef-proposal-why">— ${prose(e.proposedWhy)}</span>` : "") +
    ` <span class="wiki-ef-proposal-acts">${btn("Rename")} · ${btn("Keep")}</span>` +
    "</p>"
  );
}

/** The opening tag of the elements a keyboard reaches here: links, buttons,
 *  `<summary>` and anything with a `tabindex`. Attribute values are escaped,
 *  so no `>` sits inside one. */
const FOCUSABLE_TAG_RE = /<(a|button|summary)\b([^>]*)>|<(\w+)\b([^>]*\btabindex="[^"]*"[^>]*)>/g;

/**
 * Give each `<a>`, `<button>`, `<summary>` and `[tabindex]` element a
 * `data-focus-key`, so a repaint can put focus back on the same control
 * (`writeEffortPanes`). The key is the element's id, else its tag, first class
 * and the page or effort it names, never its href (a facet change rewrites
 * every href); a repeat gets `~n`, so keys are unique within the pane.
 */
export function withFocusKeys(html: string, pane: string): string {
  const seen = new Map<string, number>();
  return html.replace(FOCUSABLE_TAG_RE, (_tag, t1: string | undefined, a1: string | undefined, t2: string | undefined, a2: string | undefined) => {
    const name = (t1 ?? t2)!;
    const attrs = (a1 ?? a2)!;
    const attr = (n: string) => attrs.match(new RegExp(`\\s${n}="([^"]*)"`))?.[1];
    const id = attr("id");
    // `data-fk`: a stable key a view gives a row that names no page or effort
    // (an area's Jira link, an effort's page list), so a repaint that reorders
    // rows keeps focus on the same one rather than the same position.
    const target = attr("data-fk") ?? attr("data-relpath") ?? attr("data-effort-link") ?? (/\sdata-effort-home\b/.test(attrs) ? "home" : "");
    const base = `${pane}:` + (id ? `#${id}` : `${name}.${(attr("class") ?? "").split(" ")[0]}|${target}`);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `<${name}${attrs} data-focus-key="${n ? `${base}~${n}` : base}">`;
  });
}

export function confidenceLabel(c: number): string {
  if (!Number.isFinite(c)) return "unknown";
  return c <= 1 ? `${Math.round(c * 100)}%` : String(c);
}

function needsHtml<P>(map: JoinedWorkMap<P>, raw: WorkMap, id: string, done: ReadonlySet<string>, struck: ReadonlySet<string>, prose: (s: string) => string): string {
  // Keys from the raw map: `joinWorkMap` rewrites titles. Same selection and
  // filter as the rail's ✋ (`effortNeedsOpen`).
  const items = effortNeedItems(raw.needsYou, id).map(({ i, key }) => ({ n: map.needsYou[i]!, key }));
  if (!items.length) return "";
  const notDone = openNeeds(items, done);
  const open = openNeeds(notDone, struck);
  const doneCount = items.length - notDone.length;
  const struckCount = notDone.length - open.length;
  return (
    '<section class="wiki-ef-section" lang="en"><h2 class="wiki-ef-h">Needs you</h2>' +
    (open.length
      ? '<ul class="wiki-ef-needs">' +
        open
          .map(
            ({ n }) =>
              '<li class="wiki-ef-need">' +
              `<div class="wiki-ef-need-head"><span class="wiki-ef-kind">${esc(n.kind)}</span><span class="wiki-ef-need-title">${prose(n.title)}</span></div>` +
              (n.why ? `<div class="wiki-ef-need-why">${prose(n.why)}</div>` : "") +
              (n.action ? `<div class="wiki-ef-need-action">${prose(n.action)}</div>` : "") +
              "</li>",
          )
          .join("") +
        "</ul>"
      : "") +
    (doneCount ? `<div class="wiki-ef-note">${esc(plural(doneCount, "item"))} marked done on the Your work card.</div>` : "") +
    (struckCount ? `<div class="wiki-ef-note">${esc(plural(struckCount, "item"))} done: GitHub merged the PRs ${struckCount === 1 ? "it asks" : "they ask"} for.</div>` : "") +
    "</section>"
  );
}

function subEffortsHtml<P>(e: JoinedEffort<P>, efforts: readonly JoinedEffort<P>[], href: (id: string) => string): string {
  // Every child whose crumb names this effort (`isNestedEffort`), including one
  // in another column, which the board shows alone with «part of».
  const all = efforts.filter((x) => x.parent === e.id && isNestedEffort(x, efforts));
  if (!all.length) return "";
  return (
    `<section class="wiki-ef-section"><h2 class="wiki-ef-h">${frameWords().subEfforts} <span class="wiki-ef-count">${all.length}</span></h2><ul class="wiki-ef-subs">` +
    all
      .map(
        (s) =>
          `<li class="wiki-ef-sub">${effortLinkHtml(s, href)}${stateHtml(s.state)}<span class="wiki-ef-meta">${esc(frameWords().nPages(s.pages.length))}</span></li>`,
      )
      .join("") +
    "</ul></section>"
  );
}

/** Map pages of this effort that declare another effort since the run (P6). */
function movedHtml<P extends EffortPageListing>(e: JoinedEffort<P>, joined: JoinedWorkMap<P>, input: EffortViewInput<P>, byKey: ReadonlyMap<string, CardPage>): string {
  if (!e.movedOut.length) return "";
  const rows = e.movedOut.map(({ id, to }) => {
    const page = byKey.get(normalizeRelPath(id));
    const target = joined.efforts.find((x) => x.id === to);
    const name = target?.name ?? joined.retired?.find((r) => r.id === to)?.name ?? to;
    return (
      '<li class="wiki-ef-page wiki-ef-moved" data-depth="0">' +
      `<a class="wiki-ef-plink" href="${esc(input.hrefFor(id))}" data-relpath="${esc(id)}">${esc(page ? pageTitle(page) : id)}</a>` +
      `<span class="wiki-ef-meta">${frameWords().movedTo} ${effortLinkHtml({ id: to, name }, input.effortHref)}</span>` +
      "</li>"
    );
  });
  return (
    `<section class="wiki-ef-section"><h2 class="wiki-ef-h">${frameWords().movedOut} <span class="wiki-ef-count">${rows.length}</span></h2>` +
    `<div class="wiki-ef-note">${input.slim ? frameWords().movedOutNote : "These pages name another effort in their own <code>effort:</code> since the last organize run."}</div>` +
    `<ol class="wiki-ef-pages">${rows.join("")}</ol></section>`
  );
}

/** The Pages section's note when the effort shows no page: true for every
 *  mix of moved and gone map pages, including an effort the run gave none.
 *  `slim`: no run to name (the pod has none). */
export function emptyPagesNote(moved: number, gone: number, slim = false): string {
  if (slim) return frameWords().noPagesHere(moved, gone);
  if (moved > 0 && gone > 0) return `None of this effort’s pages are here now: ${moved} moved to another effort, ${gone} no longer in the wiki.`;
  if (moved > 0) return `Every page of this effort moved to another effort since the run.`;
  if (gone > 0) return "None of this effort’s pages are in the wiki any more.";
  return "This effort has no pages.";
}

function pagesHtml<P extends EffortPageListing>(e: JoinedEffort<P>, input: EffortViewInput<P>, gone: number): string {
  if (!e.pages.length) {
    const note = emptyPagesNote(e.movedOut.length, gone, input.slim);
    return `<section class="wiki-ef-section"><h2 class="wiki-ef-h">${frameWords().effortPages}</h2><div class="wiki-ef-note">${esc(note)}</div></section>`;
  }
  return pageTreeHtml(e.pages, input, frameWords().effortPages);
}

/** A section listing `pages` in lineage order, indented as a tree. */
function pageTreeHtml<P extends EffortPageListing>(pages: readonly JoinedEffortPage<P>[], input: EffortViewInput<P>, heading: string, note = ""): string {
  const rows = lineageOrder(pages);
  const titleOf = new Map(pages.map((p) => [normalizeRelPath(p.id), pageTitle(p.page)]));
  return (
    `<section class="wiki-ef-section"><h2 class="wiki-ef-h">${esc(heading)} <span class="wiki-ef-count">${rows.length}</span></h2>` +
    (note ? `<div class="wiki-ef-note">${esc(note)}</div>` : "") +
    `<ol class="wiki-ef-pages">` +
    rows
      .map(({ page, depth }) => {
        const from = page.derivedFrom !== undefined && depth > 0 ? titleOf.get(normalizeRelPath(page.derivedFrom)) : undefined;
        const pill = input.pill ? input.pill(page.page) : "";
        return (
          `<li class="wiki-ef-page" style="--ef-depth:${Math.min(depth, MAX_INDENT)}" data-depth="${depth}"${from ? ` title="${esc(frameWords().derivedFrom(from))}"` : ""}>` +
          (depth > 0 ? '<span class="wiki-ef-branch" aria-hidden="true">↳</span>' : "") +
          `<a class="wiki-ef-plink" href="${esc(input.hrefFor(page.id))}" data-relpath="${esc(page.id)}">${esc(pageTitle(page.page))}</a>` +
          `<span class="wiki-ef-role">${esc(frameWords().roleWord(page.role))}</span>` +
          pill +
          "</li>"
        );
      })
      .join("") +
    "</ol></section>"
  );
}

function connectionsHtml<P>(
  e: JoinedEffort<P>,
  map: JoinedWorkMap<P>,
  themes: { name: string; efforts: string[] }[],
  input: { effortHref(id: string): string },
  prose: (s: string) => string,
): string {
  const byId = new Map(map.efforts.map((x) => [x.id, x]));
  const related = e.related.filter((r) => r.id !== e.id);
  const relatedHtml = related.length
    ? related
        .map((r) => {
          const target = byId.get(r.id);
          return (
            '<li class="wiki-ef-conn">' +
            (target
              ? `${effortLinkHtml(target, input.effortHref)}${stateHtml(target.state)}`
              : `<span class="wiki-ef-conn-gone">${esc(r.id)}</span><span class="wiki-ef-meta">no longer in the map</span>`) +
            (r.why ? `<div class="wiki-ef-conn-why">${prose(r.why)}</div>` : "") +
            "</li>"
          );
        })
        .join("")
    : "";
  let html =
    `<div class="wiki-conn-section" lang="en"><div class="wiki-ef-conn-title">Related efforts (${related.length})</div>` +
    (relatedHtml ? `<ul class="wiki-ef-conns">${relatedHtml}</ul>` : '<div class="wiki-ef-conn-empty">None</div>') +
    "</div>";
  const shown = new Set([e.id, ...related.map((r) => r.id)]);
  if (!themes.length) {
    html += '<div class="wiki-conn-section" lang="en"><div class="wiki-ef-conn-title">Theme</div><div class="wiki-ef-conn-empty">This effort is in no theme.</div></div>';
  }
  for (const t of themes) {
    const siblings = [...new Set(t.efforts)].filter((id) => !shown.has(id)).map((id) => byId.get(id)).filter((x): x is JoinedEffort<P> => !!x);
    html +=
      `<div class="wiki-conn-section" lang="en"><div class="wiki-ef-conn-title">Also in ${esc(t.name)} (${siblings.length})</div>` +
      (siblings.length
        ? `<ul class="wiki-ef-conns">${siblings.map((s) => `<li class="wiki-ef-conn">${effortLinkHtml(s, input.effortHref)}${stateHtml(s.state)}</li>`).join("")}</ul>`
        : '<div class="wiki-ef-conn-empty">No other efforts</div>') +
      "</div>";
  }
  return html;
}

function droppedView<P extends EffortPageListing>(input: EffortViewInput<P>, matches: JoinedEffort<P>[]): EffortView {
  const article =
    `<div class="wiki-effort wiki-effort-gone" id="wikiEffortPage" data-effort="${esc(input.id)}">` +
    '<div class="wiki-article-head">' +
    crumbsHtml(input, [`<span class="wiki-ef-crumb-theme">${esc(input.id)}</span>`]) +
    `<h1>${esc(input.id)}</h1>` +
    "</div>" +
    // On the read slice an unknown id is usually one with no published page,
    // or a link from a laptop: no organize run is the reason there.
    (input.slim
      ? `<p class="wiki-ef-gone">${frameWords().effortGone}</p>`
      : '<p class="wiki-ef-gone" lang="en">This effort is no longer in the map. A later organize run dropped or renamed it.</p>') +
    (matches.length
      ? `<p class="wiki-ef-gone-match">${frameWords().effortGoneMatch} ${matches.map((m) => effortLinkHtml(m, input.effortHref)).join(", ")}.</p>`
      : "") +
    // The read slice has no Your work card to send the reader to.
    `<p class="wiki-ef-gone-home"><a class="wiki-ef-crumb" href="${esc(input.startHref)}" data-effort-home${toolLang(input.slim)}>${input.slim ? frameWords().backToOverview : "See every effort on the Your work card"}</a></p>` +
    "</div>";
  return {
    article: withFocusKeys(article, "a"),
    connections: `<div class="wiki-ef-conn-empty"${toolLang(input.slim)}>${input.slim ? frameWords().effortGone : "This effort is no longer in the map."}</div>`,
  };
}

/** The listing's pages that declare effort `id`, minus those in `held`, as a
 *  flat section; "" when there are none. */
function declaringHtml<P extends EffortPageListing>(input: EffortViewInput<P>, id: string, held: ReadonlySet<string> = new Set()): string {
  const declaring = input.pages
    .filter((p) => declaredEffortOf(p) === id && !held.has(normalizeRelPath(p.relPath)))
    .sort((a, b) => pageTitle(a).localeCompare(pageTitle(b)));
  return declaring.length
    ? `<section class="wiki-ef-section"><h2 class="wiki-ef-h">${frameWords().pagesDeclaring} <span class="wiki-ef-count">${declaring.length}</span></h2><ol class="wiki-ef-pages">` +
      declaring
        .map(
          (p) =>
            '<li class="wiki-ef-page" style="--ef-depth:0" data-depth="0">' +
            `<a class="wiki-ef-plink" href="${esc(input.hrefFor(p.relPath))}" data-relpath="${esc(p.relPath)}">${esc(pageTitle(p))}</a>` +
            (input.pill ? input.pill(p) : "") +
            "</li>",
        )
        .join("") +
      "</ol></section>"
    : "";
}

/**
 * An effort that left the map, or a series that never was in it (rail tabs
 * PR 2, PR 3): its name, «earlier» with the
 * day of its last work, its last one line, the pages it held as a tree, and
 * any page that declares it and is in no entry.
 */
function earlierView<P extends EffortPageListing>(input: EffortViewInput<P>, e: JoinedEarlierEffort<P>, prose: (s: string) => string): EffortView {
  const held = new Set((input.earlier?.entries ?? []).flatMap((x) => x.pages.map((p) => normalizeRelPath(p.id))));
  const article =
    `<div class="wiki-effort wiki-effort-earlier" id="wikiEffortPage" data-effort="${esc(e.id)}">` +
    '<div class="wiki-article-head">' +
    crumbsHtml(input, [`<span class="wiki-ef-crumb-theme">${frameWords().tabEarlier}</span>`]) +
    `<h1>${esc(e.name)}</h1>` +
    `<div class="wiki-meta-row wiki-ef-metarow">${stateHtml("earlier")}` +
    `<span class="wiki-ef-meta">${esc(frameWords().nPages(e.pages.length))}</span>` +
    // A slim file without `lastWork` says nothing of activity, so the page doesn't either.
    (e.lastWorkMs > 0 || !input.slim
      ? `<span class="wiki-ef-meta" data-effort-last-active${toolLang(e.lastWorkMs > 0)}>${esc(e.lastWorkMs > 0 ? frameWords().lastWorkedOn(osloDay(e.lastWorkMs)) : "no recorded activity")}</span>`
      : "") +
    "</div>" +
    "</div>" +
    (e.oneLine ? `<section class="wiki-ef-tldr"><div class="wiki-ef-tldr-label">${frameWords().inShort}</div><p class="wiki-ef-oneline">${prose(e.oneLine)}</p></section>` : "") +
    pageTreeHtml(e.pages, input, frameWords().effortPages) +
    declaringHtml(input, e.id, held) +
    // The pod has no work map for the effort to come back to.
    (input.slim ? "" : '<div class="wiki-ef-foot" lang="en">This effort is not in the work map now. It comes back when one of its pages is worked on as part of it.</div>') +
    "</div>";
  return {
    article: withFocusKeys(article, "a"),
    connections: input.slim ? slimConnections() : '<div class="wiki-ef-conn-empty" lang="en">An earlier effort has no connections in the map.</div>',
  };
}

/**
 * A retired effort (P6): its name, its last-active date and the live
 * listing's pages that declare it. The map stores no pages for it, so the
 * listing is the only page list there is.
 */
function retiredView<P extends EffortPageListing>(input: EffortViewInput<P>, r: WorkMapRetired): EffortView {
  const last = r.lastActive > 0 ? osloDay(r.lastActive) : null;
  const pages =
    declaringHtml(input, r.id) ||
    '<section class="wiki-ef-section" lang="en"><h2 class="wiki-ef-h">Pages that declare it</h2><div class="wiki-ef-note">No page in the wiki declares it any more.</div></section>';
  const article =
    `<div class="wiki-effort wiki-effort-retired" id="wikiEffortPage" data-effort="${esc(r.id)}">` +
    '<div class="wiki-article-head">' +
    crumbsHtml(input, ['<span class="wiki-ef-crumb-theme" lang="en">Retired</span>']) +
    `<h1>${esc(r.name)}</h1>` +
    `<div class="wiki-meta-row wiki-ef-metarow">${stateHtml("retired")}` +
    `<span class="wiki-ef-meta" data-effort-last-active lang="en">${esc(last ? `last active ${last}` : "no recorded activity")}</span></div>` +
    "</div>" +
    '<p class="wiki-ef-gone" lang="en">This effort is retired: pages declare it, but none of them has been active lately. It comes back when one of them is.</p>' +
    pages +
    (input.slim ? "" : `<div class="wiki-ef-foot" lang="en">From the work map organized ${esc(new Date(input.map.runAtMs).toLocaleString())}.</div>`) +
    "</div>";
  return {
    article: withFocusKeys(article, "a"),
    connections: '<div class="wiki-ef-conn-empty" lang="en">A retired effort has no connections in the map.</div>',
  };
}

/** The pane while the map loads, and when the wiki has none. `themes`: the
 *  listing says the wiki's map is a themes map, so the pane says theme.
 *  `slim`: the listing's marker is the pod's effort file, which is no work map.
 *  `unreadable`: the slim GET's `mapError`, a file this pod cannot parse. */
export function effortStatusHtml(
  input: { wiki: string; startHref: string; id: string; themes?: boolean; slim?: boolean },
  kind: EffortStatusKind,
  detail = "",
): string {
  const w = frameWords();
  const slim = input.slim && !input.themes;
  const map = input.themes ? "theme map" : "work map";
  const text =
    kind === "loading"
      ? slim ? w.mapLoading : `Loading the ${map}…`
      : kind === "no-map"
        ? input.themes
          ? "This wiki has no theme map, so it has no theme pages."
          : input.slim
            ? w.mapNone
            : "This wiki has no work map, so it has no effort pages."
        : kind === "unreadable"
          ? slim ? w.mapUnreadable : `The ${map} can’t be read here.`
          : slim ? w.mapFailed(detail, detail) : `Couldn’t load the ${map}${detail ? `: ${detail}` : "."}`;
  return withFocusKeys(
    `<div class="wiki-effort wiki-effort-status" id="wikiEffortPage" data-effort="${esc(input.id)}" data-effort-status="${kind}">` +
    '<div class="wiki-article-head">' +
    crumbsHtml(input, [`<span class="wiki-ef-crumb-theme">${esc(input.id)}</span>`], input.themes ? "Themes" : undefined) +
    `<h1>${esc(input.id)}</h1></div>` +
    `<p class="wiki-ef-status${kind === "error" || kind === "unreadable" ? " warn" : ""}" role="status"${toolLang(slim)}>${w.withWhy(esc(text), kind === "error" && slim ? detail : "")}</p>` +
    (kind === "error" ? `<button type="button" class="wiki-ef-retry" id="wikiEffortRetry">${w.retry}</button>` : "") +
    "</div>",
    "a",
  );
}

export type EffortStatusKind = "loading" | "no-map" | "error" | "unreadable";

/** The Connections pane beside {@link effortStatusHtml}. On a slim marker a
 *  failed or unreadable GET says nothing on whether efforts exist: the marker
 *  exists only when the file parses, so they do. */
export function effortConnStatusHtml(input: { themes?: boolean; slim?: boolean }, kind: EffortStatusKind): string {
  if (kind === "loading") return `<div class="wiki-ef-conn-empty">${frameWords().loading}</div>`;
  if (input.slim && !input.themes && kind !== "no-map") return `<div class="wiki-ef-conn-empty">${frameWords().noConnections}</div>`;
  if (input.slim && !input.themes) return `<div class="wiki-ef-conn-empty">${frameWords().mapNoneShort}</div>`;
  const none = input.themes ? "theme map" : "work map";
  return `<div class="wiki-ef-conn-empty">No ${none}.</div>`;
}

/** `/wiki?wiki=<w>&effort=<id>`, carrying the wiki only; `effortHrefFor` in
 *  `wiki-work-map-cache.ts` adds the project and Jira facets. */
export function effortUrl(wiki: string, id: string): string {
  const w = wiki ? "wiki=" + encodeURIComponent(wiki) + "&" : "";
  return "/wiki?" + w + EFFORT_PARAM + "=" + encodeURIComponent(id);
}
