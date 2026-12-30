/// <reference lib="dom" />
/**
 * The card under the article head (D11–D13 in mimir
 * `plans/muninn-wiki-page-header-more`), in place of the series timeline. In
 * Overview the series card hides and the effort card shows folded unless the
 * reader opened it (D3).
 *
 * - **Effort card** (`.wiki-effort-card`): the page is in an effort of a
 *   `work` map. It opens with the ARBEIDET line (D2 in mimir
 *   `plans/muninn-wiki-effort-line-and-page-chain`), a button that sums up the
 *   work and folds the rest of the card, per lens; then the effort's one line,
 *   what it needs from you (less the items marked done or struck by the
 *   GitHub check), its next step, its pages as a tree by `derivedFrom` with this page
 *   marked, its activity, the series bar and «continue at» when the page is in
 *   a series, and a foot with «edit series» and the map's run time.
 * - **Series card** (`.wiki-series-head`): a series page in no `work` effort,
 *   before the map has loaded, after a failed map GET, on a wiki with no map,
 *   or on a themes map. Head «SERIES <label> · N pages» (with «not part of an
 *   effort» once a work map says so), the bar of the members' states, the live
 *   part, «continue at» and «edit series».
 * - Nothing on a page in neither.
 *
 * Which effort a page is in is `railEffortIndex` over the cached map and the
 * listing array the rail uses: the first effort in map order on a tie. The
 * HTML builders are pure; `wiki-browser.ts` passes the map it holds and
 * repaints the card when the map lands (`headCardMap`). Tree buttons and
 * «continue at» are `data-series-go` controls; prose links keep their href and
 * `data-relpath`; the article's click delegate opens both in place.
 *
 * Both cards speak the wiki's language (`HEAD_CARD_WORDS`, D4).
 */

import { escHtml as esc } from "./escape.ts";
import { isThemeMap, joinWorkMap, type AnyWorkMap } from "../../../wiki/work-map/join.ts";
import type { WorkMapEffort } from "../../../wiki/work-map/schema.ts";
import { railEffortIndex } from "./wiki-effort-rail.ts";
import { activityStripHtml, lineageOrder, stripTotals } from "./wiki-effort-page.ts";
import { effortNeedItems, openNeeds, proseHtml, type CardPage } from "./wiki-work-card.ts";
import { displayTitleOf, type WikiListing } from "./wiki-filter.ts";
import { clipSeriesTitle, seriesContinuePlan, seriesKeyOf, seriesMembersOf, seriesStripOrder } from "./wiki-groups.ts";
import { normalizeRel } from "./wiki-nav.ts";
import { cardDay, countOf, EFFORT_STATE_WORDS, HEAD_CARD_WORDS, planStateWord } from "../../../format/quiet-header.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import { LENS_CLASS_PREFIX, type Lens } from "../../../format/reader-lens.ts";
import type { ProvenancePayload } from "../../../wiki/provenance.ts";
import { headCostText } from "./wiki-provenance-view.ts";
import { localStore } from "./wiki-local-store.ts";

export const EFFORT_CARD_CLASS = "wiki-effort-card";
export const SERIES_CARD_CLASS = "wiki-series-head";
/** Either card: what a repaint replaces and Overview hides. */
export const HEAD_CARD_SELECTOR = `.${SERIES_CARD_CLASS}, .${EFFORT_CARD_CLASS}`;

/** The ARBEIDET line's class: a `<button aria-expanded>` that folds the card. */
export const LINE_CLASS = "wiki-hc-line";
const BODY_CLASS = "wiki-hc-body";
const COST_CLASS = "wiki-hc-cost";
const FOOT_EDIT_CLASS = "wiki-hc-foot-edit";
/** What Overview hides inside the effort card (D2): the page's session cost,
 *  the series bar and the foot's «edit series», so `SWITCH_TITLE` stays true. */
export const EFFORT_CARD_OVERVIEW_HIDDEN: readonly string[] = [`.${COST_CLASS}`, `.${EFFORT_CARD_CLASS} .wiki-hc-series`, `.${FOOT_EDIT_CLASS}`];

export interface HeadCardInput {
  page: WikiListing;
  /** The listing array the rail uses (its identity is `railEffortIndex`'s memo key elsewhere). */
  pages: readonly WikiListing[];
  now: number;
  /** The cached work map for the listing's run, or null (none yet, a failed GET, no map). */
  map: AnyWorkMap | null;
  /** The Needs-you keys the card leaves out: marked done, or struck by the
   *  GitHub check (`workMapSettledSet`). Called with the map's own `runAtMs`. */
  doneFor: (runAtMs: number) => ReadonlySet<string>;
  /** A page's reader URL. */
  hrefFor: (rel: string) => string;
  /** «edit series» for this page, or "" where the write is refused. */
  editHtml: string;
  /** The wiki's language: every word of both cards (D4). */
  lang: QuestionLanguage;
  /** The open page's provenance answer, or null (none yet, another page's, a failed load). */
  cost: ProvenancePayload | null;
  /** The ARBEIDET line's open state per lens, as stored ({@link storedHeadFold}). */
  fold: HeadFold;
  /** The lens on screen, or null before one is applied (All's state then). */
  lens: Lens | null;
  /** The map is the pod's slim effort file (rail tabs slice 5): it holds no
   *  activity and no run time worth a line, so the card draws neither. */
  slim?: boolean;
}

/** Whether the effort card is open, per lens group: Overview, and All (Agent
 *  shows All's head). */
export interface HeadFold {
  overview: boolean;
  all: boolean;
}

const sep = `<span class="wiki-series-sep" aria-hidden="true">·</span>`;
/** A page link the article's delegate opens in place (`data-series-go`). */
const goHtml = (p: WikiListing, cls: string, lang: QuestionLanguage, text = displayTitleOf(p)) =>
  `<button type="button" class="${cls}" data-series-go="${esc(p.relPath)}" title="${esc(`${HEAD_CARD_WORDS[lang].open} ${displayTitleOf(p)}`)}">${esc(text)}</button>`;

/** The card for `i.page`, or "" when it is in no effort and no series. */
export function headCardHtml(i: HeadCardInput): string {
  const key = normalizeRel(i.page.relPath);
  const work = i.map && !isThemeMap(i.map) ? i.map : null;
  const efforts = work ? railEffortIndex(work, i.pages, i.now) : null;
  const effort = efforts?.get(key);
  const series = seriesOf(i);
  if (work && effort) return effortCardHtml(i, work, effort.id, series);
  if (!series) return "";
  return seriesCardHtml(i, series, efforts, work ? new Map(work.efforts.map((e, n) => [e.id, n])) : null);
}

interface SeriesView {
  label: string;
  /** Newest first, the rail fold's order. */
  members: WikiListing[];
  continueAt: WikiListing | undefined;
}

/** The page's series as the strip read it, or null: no key, or the open page
 *  is not among the members (a superseded child counts nowhere). */
function seriesOf(i: HeadCardInput): SeriesView | null {
  const key = seriesKeyOf(i.page);
  if (!key) return null;
  const { members, head } = seriesMembersOf(i.pages as WikiListing[], key, i.now);
  const open = normalizeRel(i.page.relPath);
  if (!members.some((p) => normalizeRel(p.relPath) === open)) return null;
  return {
    label: head?.seriesLabel || (head ? seriesKeyOf(head) : key),
    members,
    // Never the open page: a link back to it is the one useless answer.
    continueAt: seriesContinuePlan(members.filter((p) => normalizeRel(p.relPath) !== open)),
  };
}

/** The members' states as one bar, oldest to newest, the open page marked. */
function seriesBarHtml(s: SeriesView, open: string, lang: QuestionLanguage): string {
  const w = HEAD_CARD_WORDS[lang];
  const ordered = seriesStripOrder(s.members);
  const spoken = ordered
    .map((p) => `${displayTitleOf(p)}${normalizeRel(p.relPath) === open ? ` (${w.thisPage})` : ""} — ${planStateWord(p.plan_status, lang) ?? w.noStatus}`)
    .join("; ");
  const cells = ordered
    .map((p) => {
      const state = p.plan_status?.trim() || "none";
      const word = planStateWord(p.plan_status, lang) ?? w.noStatus;
      const here = normalizeRel(p.relPath) === open;
      return `<span class="wiki-hc-cell plan-${esc(state)}${here ? " here" : ""}" title="${esc(`${displayTitleOf(p)} — ${word}`)}"></span>`;
    })
    .join("");
  return `<div class="wiki-hc-bar" role="img" aria-label="${esc(w.statesOf(s.members.length, spoken))}">${cells}</div>`;
}

function continueHtml(s: SeriesView, lang: QuestionLanguage): string {
  if (!s.continueAt) return "";
  const full = displayTitleOf(s.continueAt);
  return `<span class="wiki-series-continue">${esc(HEAD_CARD_WORDS[lang].continueAt)}: ${goHtml(s.continueAt, "wiki-series-go", lang, clipSeriesTitle(full))}</span>`;
}

/** D12: the series card. `efforts` is the work map's index, or null when none
 *  is known (not loaded, failed, no map, a themes map). */
function seriesCardHtml(
  i: HeadCardInput,
  s: SeriesView,
  efforts: Map<string, { id: string; name: string }> | null,
  mapOrder: ReadonlyMap<string, number> | null,
): string {
  const open = normalizeRel(i.page.relPath);
  const w = HEAD_CARD_WORDS[i.lang];
  let head =
    `<div class="wiki-series-strip">` +
    `<span class="wiki-series-lbl">${esc(w.series)}</span>` +
    `<span class="wiki-series-name">${esc(s.label)}</span>` +
    sep +
    `<span class="wiki-series-count">${esc(countOf(s.members.length, w.page))}</span>` +
    (efforts ? sep + `<span class="wiki-hc-note">${esc(w.notInEffort)}</span>` : "");
  if (s.continueAt) head += sep + continueHtml(s, i.lang);
  if (i.editHtml) head += sep + i.editHtml;
  head += `</div>`;
  return `<div class="${SERIES_CARD_CLASS}">${head}${seriesBarHtml(s, open, i.lang)}${livePartHtml(s, efforts, mapOrder, i.lang)}</div>`;
}

/** «Live part: K of N pages are in «<effort>»» for the effort holding most
 *  members (each counted once, its first effort in map order), the effort the
 *  map lists first on a tie; "" for none. */
function livePartHtml(
  s: SeriesView,
  efforts: Map<string, { id: string; name: string }> | null,
  mapOrder: ReadonlyMap<string, number> | null,
  lang: QuestionLanguage,
): string {
  if (!efforts) return "";
  const counts = new Map<string, { name: string; n: number }>();
  for (const p of s.members) {
    const e = efforts.get(normalizeRel(p.relPath));
    if (!e) continue;
    const c = counts.get(e.id) ?? { name: e.name, n: 0 };
    c.n++;
    counts.set(e.id, c);
  }
  let best: { id: string; name: string; n: number } | null = null;
  const rank = (id: string) => mapOrder?.get(id) ?? Infinity;
  for (const [id, c] of counts) if (!best || c.n > best.n || (c.n === best.n && rank(id) < rank(best.id))) best = { id, ...c };
  if (!best) return "";
  const w = HEAD_CARD_WORDS[lang];
  return `<div class="wiki-hc-live">${esc(w.livePartOf(best.n, countOf(s.members.length, w.page), best.name))}</div>`;
}

/** The newest day in the effort's activity with any commit or session, or null. */
export function lastWorkedDay(daily: readonly { day: string; commits: number; sessions: number }[]): string | null {
  let best: string | null = null;
  for (const d of daily) if ((d.commits > 0 || d.sessions > 0) && (!best || d.day > best)) best = d.day;
  return best;
}

/** An effort state as a word («Active», «Hviler»), in the wiki's language;
 *  an unknown state reads as itself. Own keys only: a state
 *  such as `constructor` never reads an Object.prototype member. */
export function effortStateWord(state: string, lang: QuestionLanguage = "en"): string {
  const words = EFFORT_STATE_WORDS[lang];
  return Object.hasOwn(words, state) ? words[state]! : state;
}

/** The map's run as «YYYY-MM-DD HH:MM» on the Oslo clock, the clock the
 *  activity strip's days are counted on (`osloDay`), so the foot's day is the
 *  strip's last day wherever the reader is. sv-SE prints that shape. */
const OSLO_RUN_TIME = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
export function runTimeLabel(ms: number, lang: QuestionLanguage = "en"): string {
  const t = OSLO_RUN_TIME.format(new Date(ms));
  // «07.12 14:30» on a `no` wiki (D4): the day as the card prints days.
  return lang === "no" ? `${cardDay(t.slice(0, 10), lang)} ${t.slice(11)}` : t;
}

/** The card's focusable controls, by kind (PR 942 class check): the ARBEIDET
 *  line, «edit series» and «continue at» (one each), a tree button (one per
 *  page), a prose link (a page may be linked more than once), the activity
 *  strip (one). */
const FOCUS_KINDS: readonly { sel: string; key?: string }[] = [
  { sel: `.${LINE_CLASS}` },
  { sel: "[data-series-edit]" },
  { sel: ".wiki-hc-go", key: "data-series-go" },
  { sel: ".wiki-series-go", key: "data-series-go" },
  { sel: "a[data-relpath]", key: "data-relpath" },
  { sel: ".wiki-ef-strip" },
];

/** The card's prose sections, each with its own key: a prose link's
 *  occurrence counts within its section, so a need that appears or is ticked
 *  above it does not move focus to another link to the same page. */
const FOCUS_SECTIONS: readonly { sel: string; key?: string }[] = [
  { sel: ".wiki-hc-oneline" },
  { sel: "li[data-need]", key: "data-need" },
  { sel: ".wiki-hc-next" },
];

/** Where a focused control sits in its card: its kind, its key (the page it
 *  names), its prose section (index into FOCUS_SECTIONS, key, and which of
 *  the sections with that key it is: two needs may share a title; or none) and
 *  which occurrence of that kind and key it is within the section. */
export interface FocusSpot {
  kind: number;
  key: string | null;
  section: { i: number; key: string | null; ord: number } | null;
  n: number;
}

// Keys are compared as values, never put into a selector: a page path or a need title may hold anything.
function keyed(root: Element, sel: string, attr: string | undefined, key: string | null): Element[] {
  return [...root.querySelectorAll(sel)].filter((e) => !attr || e.getAttribute(attr) === key);
}

function sameKind(scope: Element, kind: number, key: string | null): Element[] {
  const k = FOCUS_KINDS[kind]!;
  return keyed(scope, k.sel, k.key, key);
}

/** The spot of `el` in `card`, or null when it is no control of the card. */
export function focusSpotOf(card: Element, el: Element | null): FocusSpot | null {
  if (!el || !card.contains(el)) return null;
  for (let kind = 0; kind < FOCUS_KINDS.length; kind++) {
    const k = FOCUS_KINDS[kind]!;
    const hit = el.closest(k.sel);
    if (!hit || !card.contains(hit)) continue;
    const key = k.key ? hit.getAttribute(k.key) : null;
    for (let i = 0; i < FOCUS_SECTIONS.length; i++) {
      const s = FOCUS_SECTIONS[i]!;
      const sec = hit.closest(s.sel);
      if (!sec || !card.contains(sec)) continue;
      const secKey = s.key ? sec.getAttribute(s.key) : null;
      const ord = keyed(card, s.sel, s.key, secKey).indexOf(sec);
      return { kind, key, section: { i, key: secKey, ord }, n: sameKind(sec, kind, key).indexOf(hit) };
    }
    return { kind, key, section: null, n: sameKind(card, kind, key).indexOf(hit) };
  }
  return null;
}

/** The control at `spot` in a redrawn card: the same occurrence in the same
 *  section, else the last one of that kind and key in it, else (the section
 *  is gone: a ticked need) the last one of that kind and key in the card,
 *  else null. */
export function focusSpotIn(card: Element, spot: FocusSpot): HTMLElement | null {
  const s = spot.section ? FOCUS_SECTIONS[spot.section.i] : undefined;
  const secs = s ? keyed(card, s.sel, s.key, spot.section!.key) : [];
  const sec = secs[Math.min(spot.section?.ord ?? 0, secs.length - 1)];
  const same = sameKind(sec ?? card, spot.kind, spot.key);
  // A section that is gone (a ticked need): the card's last link to the page.
  const n = sec || !spot.section ? spot.n : Infinity;
  return (same[Math.min(n, same.length - 1)] as HTMLElement | undefined) ?? (sec ? focusSpotIn(card, { ...spot, section: null, n: Infinity }) : null);
}

/** D11: the effort card, opening with the ARBEIDET line (D2). */
function effortCardHtml(i: HeadCardInput, map: AnyWorkMap, id: string, series: SeriesView | null): string {
  const raw = (map.efforts as readonly WorkMapEffort[]).find((e) => e.id === id);
  // A work map's efforts (the caller passes no themes map).
  const joined = (joinWorkMap(map, i.pages, i.now).efforts as readonly { id: string; name: string; pages: Parameters<typeof lineageOrder<WikiListing>>[0] }[]).find((e) => e.id === id);
  if (!raw || !joined) return series ? seriesCardHtml(i, series, null, null) : "";
  const w = HEAD_CARD_WORDS[i.lang];
  const byKey = new Map<string, CardPage>(i.pages.map((p) => [normalizeRel(p.relPath), p as unknown as CardPage]));
  // A prose link keeps its real href; the article's delegate opens its `data-relpath` in place.
  const prose = (s: string) => proseHtml(s, byKey, i.hrefFor);
  const open = normalizeRel(i.page.relPath);
  const sessionsSince = "sessionsSinceMs" in map.coverage ? map.coverage.sessionsSinceMs : undefined;
  const needs = openNeeds(effortNeedItems(map.needsYou, id), i.doneFor(map.runAtMs)).flatMap((n) => {
    const need = map.needsYou[n.i];
    // The action says what to do; the title alone names a topic.
    return need ? [`<li data-need="${esc(n.key)}">${prose(need.title)}${need.action ? `<div class="wiki-hc-need-action">${prose(need.action)}</div>` : ""}</li>`] : [];
  });
  const tree = lineageOrder(joined.pages)
    .map((r) => {
      const p = r.page.page as unknown as WikiListing;
      const here = normalizeRel(p.relPath) === open;
      return (
        `<li class="wiki-hc-page${here ? " here" : ""}" style="--hc-depth:${r.depth}">` +
        (here ? `<span class="wiki-hc-here" aria-current="page">${esc(displayTitleOf(p))}</span><span class="wiki-hc-you">${esc(w.thisPage)}</span>` : goHtml(p, "wiki-hc-go", i.lang)) +
        `</li>`
      );
    })
    .join("");
  const seriesPart = series
    ? `<div class="wiki-hc-series"><span class="wiki-hc-label">${esc(w.series)} ${esc(series.label)}</span>${seriesBarHtml(series, open, i.lang)}${continueHtml(series, i.lang)}</div>`
    : "";
  // On a slim map the run time is no organize run's: the foot keeps «edit series» only.
  const edit = series && i.editHtml ? `<span class="${FOOT_EDIT_CLASS}">${i.editHtml}${i.slim ? "" : sep}</span>` : "";
  const foot = i.slim
    ? edit
      ? `<div class="wiki-hc-foot">${edit}</div>`
      : ""
    : `<div class="wiki-hc-foot">` +
      // Its own span, so Overview hides it with its separator (D2).
      edit +
      `<span>${esc(w.workMapFrom)} ${esc(runTimeLabel(map.runAtMs, i.lang))}</span>` +
      `</div>`;
  const bodyId = `wikiHcBody-${id}`;
  const shown = i.lens === "overview" ? i.fold.overview : i.fold.all;
  return (
    `<div class="${EFFORT_CARD_CLASS}" data-effort="${esc(id)}" data-fold-overview="${foldWord(i.fold.overview)}" data-fold-all="${foldWord(i.fold.all)}">` +
    // The joined name: a label written since the run shows at once (effort-names P2).
    effortLineHtml(i, { ...raw, name: joined.name }, map.runAtMs, joined.pages.length, needs.length, sessionsSince, shown, bodyId) +
    `<div class="${BODY_CLASS}" id="${esc(bodyId)}">` +
    (raw.oneLine ? `<p class="wiki-hc-oneline">${prose(raw.oneLine)}</p>` : "") +
    (needs.length ? `<div class="wiki-hc-needs"><span class="wiki-hc-label">✋ ${esc(w.needsYou)}</span><ul>${needs.join("")}</ul></div>` : "") +
    (raw.next ? `<p class="wiki-hc-next"><span class="wiki-hc-label">${esc(w.next)}</span> ${prose(raw.next)}</p>` : "") +
    `<ul class="wiki-hc-tree">${tree}</ul>` +
    (i.slim ? "" : activityStripHtml(raw.daily, map.runAtMs, sessionsSince, "div", i.lang)) +
    seriesPart +
    foot +
    `</div></div>`
  );
}

const foldWord = (open: boolean) => (open ? "open" : "folded");

/**
 * The ARBEIDET line (D2): the label, the effort's name and state, the newest
 * day it was worked, its page count, a sparkline of the activity strip's days
 * with session days marked, the commits and sessions over those days, the
 * open Needs-you count, and the page's session cost. Each count names its
 * scope: the needs are the effort's, the cost the sessions that wrote this
 * page. The cost sits in its own span, which Overview hides. On a slim map
 * (`i.slim`) the day, the sparkline and the commits and sessions are left
 * out: the pod's file holds no activity, and zeros would read as fact.
 */
function effortLineHtml(
  i: HeadCardInput,
  raw: WorkMapEffort,
  runAtMs: number,
  pages: number,
  needs: number,
  sessionsSince: number | undefined,
  shown: boolean,
  bodyId: string,
): string {
  const w = HEAD_CARD_WORDS[i.lang];
  const worked = i.slim ? null : lastWorkedDay(raw.daily);
  const totals = stripTotals(raw.daily, runAtMs, sessionsSince);
  const spark = totals.days.map((d) => `<i class="lvl-${d.level}${d.session ? " sess" : ""}"></i>`).join("");
  const activity = i.slim
    ? ""
    : sep +
      `<span class="wiki-hc-spark" title="${esc(w.spark)}">${spark}</span>` +
      `<span class="wiki-hc-meta">${esc(countOf(totals.commits, w.commit))} · ${esc(countOf(totals.sessions, w.session))}</span>`;
  const cost = i.cost ? headCostText(i.cost, i.lang) : null;
  return (
    `<button type="button" class="${LINE_CLASS}" aria-expanded="${shown}" aria-controls="${esc(bodyId)}" aria-label="${esc(`${w.effort}: ${raw.name}`)}">` +
    `<span class="wiki-hc-k">${esc(w.line)}</span>` +
    `<span class="wiki-series-name">${esc(raw.name)}</span>` +
    sep +
    `<span class="wiki-hc-state effort-${esc(raw.state)}"><span class="wiki-sl-dot" aria-hidden="true"></span>${esc(effortStateWord(raw.state, i.lang).toLocaleLowerCase(i.lang === "no" ? "nb" : "en"))}</span>` +
    (worked ? sep + `<span class="wiki-hc-meta">${esc(w.lastWorked)} ${esc(cardDay(worked, i.lang))}</span>` : "") +
    sep +
    `<span class="wiki-hc-meta">${esc(countOf(pages, w.page))}</span>` +
    activity +
    (needs ? sep + `<span class="wiki-hc-need">✋ ${needs} ${esc(w.inEffort)}</span>` : "") +
    (cost ? `<span class="${COST_CLASS}">${sep}<span class="wiki-hc-cost-text" title="${esc(cost.title)}">${esc(cost.text)}</span></span>` : "") +
    `<span class="wiki-hc-caret" aria-hidden="true"><span class="wiki-hc-caret-open">${esc(w.hide)} ▴</span><span class="wiki-hc-caret-shut">${esc(w.show)} ▾</span></span>` +
    `</button>`
  );
}

// ── The fold (D2, D3) ─────────────────────────────────────────────────

/** localStorage key for the effort card's open state, one value per lens
 *  group, as «Mer»'s (header-more D16). */
const HEAD_FOLD_KEY = "muninn.wiki.effort-fold.v1";

/** The lens group whose fold state a lens shows: Agent shows All's head. */
const foldLens = (lens: Lens | null | undefined): keyof HeadFold => (lens === "overview" ? "overview" : "all");

/** The lenses the reader clicked since this tab's last good write, where
 *  storage could not keep them (no localStorage, a `setItem` that throws):
 *  they beat storage, so a repaint never undoes a click, while every lens not
 *  in here reads what storage holds, another tab's write included. Emptied by
 *  a good write, after which storage is the truth again. */
let unstoredFold: Partial<HeadFold> = {};

const HEAD_FOLD_DEFAULTS: HeadFold = { overview: false, all: false };

/** The stored record's lens values, or null when the read throws or holds
 *  neither. */
function readHeadFold(): Partial<HeadFold> | null {
  try {
    const raw = localStore()?.getItem(HEAD_FOLD_KEY);
    const all: unknown = raw == null ? null : JSON.parse(raw);
    if (!all || typeof all !== "object" || Array.isArray(all)) return null;
    const rec = all as Record<string, unknown>;
    const fold: Partial<HeadFold> = {};
    if (typeof rec.overview === "boolean") fold.overview = rec.overview;
    if (typeof rec.all === "boolean") fold.all = rec.all;
    return Object.keys(fold).length ? fold : null;
  } catch {
    return null;
  }
}

/** The open state per lens: folded unless the reader left it otherwise, here
 *  or in another tab. A click stores both lenses, so a browser that clicked
 *  only in Overview while All opened by default keeps All open. */
export function storedHeadFold(): HeadFold {
  return { ...HEAD_FOLD_DEFAULTS, ...(readHeadFold() ?? {}), ...unstoredFold };
}

/** Store the reader's click on `lens`: the write carries what storage holds
 *  now for every other lens, so it never writes back a value another tab has
 *  replaced, except a lens this tab clicked while storage refused it. */
function storeHeadFold(lens: keyof HeadFold, open: boolean): void {
  try {
    const store = localStore();
    if (!store) throw new Error("no localStorage");
    store.setItem(HEAD_FOLD_KEY, JSON.stringify({ ...storedHeadFold(), [lens]: open }));
    unstoredFold = {};
  } catch {
    // Private mode, quota: kept for this page's life instead.
    unstoredFold = { ...unstoredFold, [lens]: open };
  }
}

/** The lens on screen beside an article head, read off the article's class. */
function lensBeside(card: Element): Lens | null {
  const article = card.closest(".wiki-article-head")?.parentElement?.querySelector(":scope > .wiki-article");
  if (article?.classList.contains(`${LENS_CLASS_PREFIX}overview`)) return "overview";
  if (article?.classList.contains(`${LENS_CLASS_PREFIX}agent`)) return "agent";
  return article?.classList.contains(`${LENS_CLASS_PREFIX}all`) ? "all" : null;
}

/** A click on the ARBEIDET line: fold or open the card in the lens on screen,
 *  and remember it for that lens. */
export function toggleHeadCardFold(line: HTMLElement): void {
  const card = line.closest(`.${EFFORT_CARD_CLASS}`);
  if (!card) return;
  const key = foldLens(lensBeside(card));
  // From the card's own state for this lens: what the reader sees.
  const open = card.getAttribute(`data-fold-${key}`) === "folded";
  storeHeadFold(key, open);
  card.setAttribute(`data-fold-${key}`, foldWord(open));
  line.setAttribute("aria-expanded", String(open));
}

/** The line's `aria-expanded` follows the state the card carries for `lens`
 *  (the CSS hides the body): on a lens applied (`applyHeaderLens`), and, with
 *  no lens, when a head is drawn (`wireAbout`), for the lens beside it, which
 *  is All's on an explainer and on an article the lens has not reached yet. */
export function syncHeadCardFold(root: ParentNode, lens?: Lens): void {
  const card = root.querySelector(`.wiki-article-head .${EFFORT_CARD_CLASS}`);
  const line = card?.querySelector(`:scope > .${LINE_CLASS}`);
  if (!card || !line) return;
  const key = foldLens(lens === undefined ? lensBeside(card) : lens);
  line.setAttribute("aria-expanded", String(card.getAttribute(`data-fold-${key}`) !== "folded"));
}

/** Both cards' CSS: tokens only, so a theme or palette flip restyles them. */
export function headCardCss(): string {
  return `
    .${EFFORT_CARD_CLASS} {
      margin-top: 12px; padding: 10px 14px; border: 1px solid var(--border-primary); border-radius: 10px;
      max-width: var(--wiki-measure-wide); font-size: 13px; color: var(--text-secondary);
    }
    .${LINE_CLASS} {
      display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; width: 100%;
      font: inherit; color: inherit; text-align: left; background: none; border: none; padding: 0; cursor: pointer;
    }
    .${LINE_CLASS}:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 4px; }
    .wiki-hc-k { font-size: 11px; letter-spacing: 0.08em; font-weight: 700; color: var(--accent-light); }
    .${LINE_CLASS} .wiki-series-name { font-weight: 600; color: var(--text-primary); }
    .wiki-hc-need { font-weight: 600; color: var(--text-primary); }
    .wiki-hc-caret { margin-left: auto; font-size: 12px; color: var(--text-muted); }
    .${LINE_CLASS}[aria-expanded="true"] .wiki-hc-caret-shut, .${LINE_CLASS}[aria-expanded="false"] .wiki-hc-caret-open { display: none; }
    .wiki-hc-spark { display: inline-flex; align-items: flex-end; gap: 1px; height: 14px; }
    /* Heights by shade; a session day carries an underline in the accent. */
    .wiki-hc-spark i { display: block; width: 3px; border-radius: 1px; background: var(--accent-light); }
    .wiki-hc-spark i.lvl-0 { height: 2px; background: var(--text-faint); }
    .wiki-hc-spark i.lvl-1 { height: 4px; } .wiki-hc-spark i.lvl-2 { height: 7px; }
    .wiki-hc-spark i.lvl-3 { height: 10px; } .wiki-hc-spark i.lvl-4 { height: 14px; }
    .wiki-hc-spark i.sess { box-shadow: 0 2px 0 var(--accent); }
    /* The cost and «edit series» hold their separator, so Overview hides both
       together; their children stay flex items, spaced like the rest. */
    .${COST_CLASS}, .${FOOT_EDIT_CLASS} { display: contents; }
    .${BODY_CLASS} { margin-top: 8px; }
    .wiki-article-head:not(:has(~ .wiki-article.${LENS_CLASS_PREFIX}overview)) .${EFFORT_CARD_CLASS}[data-fold-all="folded"] > .${BODY_CLASS},
    .wiki-article-head:has(~ .wiki-article.${LENS_CLASS_PREFIX}overview) .${EFFORT_CARD_CLASS}[data-fold-overview="folded"] > .${BODY_CLASS} { display: none; }
    .wiki-hc-state { display: inline-flex; align-items: center; gap: 5px; font-weight: 600; color: var(--text-primary); }
    .wiki-hc-state.effort-active .wiki-sl-dot { background: var(--accent); }
    .wiki-hc-state.effort-blocked .wiki-sl-dot { background: var(--status-warning); }
    .wiki-hc-state.effort-shipped .wiki-sl-dot { background: var(--status-success); }
    .wiki-hc-meta, .wiki-hc-note, .wiki-hc-foot { color: var(--text-muted); }
    .wiki-hc-label { font-weight: 600; color: var(--text-primary); margin-right: 6px; }
    .wiki-hc-oneline, .wiki-hc-next { margin: 8px 0 0; }
    .${BODY_CLASS} > :first-child { margin-top: 0; }
    .wiki-hc-needs { margin-top: 8px; }
    .wiki-hc-needs ul { margin: 4px 0 0; padding-left: 18px; }
    .wiki-hc-need-action { color: var(--text-secondary); overflow-wrap: anywhere; }
    .wiki-hc-need-action::before { content: "→ "; color: var(--accent-light); }
    .wiki-hc-tree { list-style: none; margin: 8px 0 0; padding: 0; }
    .wiki-hc-page { padding-left: calc(var(--hc-depth, 0) * 16px); line-height: 1.6; }
    .wiki-hc-go {
      all: unset; cursor: pointer; color: var(--accent-light); text-decoration: underline; text-underline-offset: 2px;
    }
    .wiki-hc-go:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 3px; }
    .wiki-hc-here { font-weight: 600; color: var(--text-primary); }
    .wiki-hc-you { margin-left: 6px; font-size: 11px; color: var(--text-muted); }
    .wiki-hc-series { margin-top: 8px; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; }
    .wiki-hc-bar { display: flex; gap: 2px; min-width: 120px; flex: 1 1 160px; max-width: 360px; height: 8px; margin-top: 6px; }
    .wiki-hc-series .wiki-hc-bar { margin-top: 0; }
    /* A state with no colour of its own (proposed, ready, superseded, abandoned, none) is
       --text-faint. */
    .wiki-hc-cell { flex: 1; border-radius: 2px; background: var(--text-faint); }
    .wiki-hc-cell.plan-in-flight { background: var(--accent); }
    .wiki-hc-cell.plan-blocked { background: var(--status-warning); }
    .wiki-hc-cell.plan-shipped { background: var(--status-success); }
    .wiki-hc-cell.here { outline: 2px solid var(--text-primary); outline-offset: 1px; }
    .wiki-hc-live { margin-top: 6px; color: var(--text-muted); font-size: 12px; }
    .wiki-hc-foot { margin-top: 8px; display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: center; font-size: 12px; }
  `;
}
