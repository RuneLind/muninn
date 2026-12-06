/// <reference lib="dom" />
/**
 * The card under the article head in All (D11–D13 in mimir
 * `plans/muninn-wiki-page-header-more`), in place of the series timeline:
 *
 * - **Effort card** (`.wiki-effort-card`): the page is in an effort of a
 *   `work` map. Head «EFFORT <name> ● <state> · last worked <day> · N pages»,
 *   then the effort's one line, what it needs from you (less the items marked
 *   done), its next step, its pages as a tree by `derivedFrom` with this page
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
 */

import { escHtml as esc } from "./escape.ts";
import { isThemeMap, joinWorkMap, type AnyWorkMap } from "../../../wiki/work-map/join.ts";
import type { WorkMapEffort } from "../../../wiki/work-map/schema.ts";
import { railEffortIndex } from "./wiki-effort-rail.ts";
import { activityStripHtml, lineageOrder } from "./wiki-effort-page.ts";
import { effortNeedItems, openNeeds, proseHtml, type CardPage } from "./wiki-work-card.ts";
import { displayTitleOf, type WikiListing } from "./wiki-filter.ts";
import { clipSeriesTitle, seriesContinuePlan, seriesKeyOf, seriesMembersOf, seriesStripOrder } from "./wiki-groups.ts";
import { normalizeRel } from "./wiki-nav.ts";
import { planStateWord } from "../../../format/quiet-header.ts";

export const EFFORT_CARD_CLASS = "wiki-effort-card";
export const SERIES_CARD_CLASS = "wiki-series-head";
/** Either card: what a repaint replaces and Overview hides. */
export const HEAD_CARD_SELECTOR = `.${SERIES_CARD_CLASS}, .${EFFORT_CARD_CLASS}`;

export interface HeadCardInput {
  page: WikiListing;
  /** The listing array the rail uses (its identity is `railEffortIndex`'s memo key elsewhere). */
  pages: readonly WikiListing[];
  now: number;
  /** The cached work map for the listing's run, or null (none yet, a failed GET, no map). */
  map: AnyWorkMap | null;
  /** The Needs-you items marked done for a map run (`workMapDoneSet`), asked
   *  with the map's own `runAtMs`, the key the start card writes under. */
  doneFor: (runAtMs: number) => ReadonlySet<string>;
  /** A page's reader URL. */
  hrefFor: (rel: string) => string;
  /** «edit series» for this page, or "" where the write is refused. */
  editHtml: string;
}

const sep = `<span class="wiki-series-sep" aria-hidden="true">·</span>`;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** A page link the article's delegate opens in place (`data-series-go`). */
const goHtml = (p: WikiListing, cls: string, text = displayTitleOf(p)) =>
  `<button type="button" class="${cls}" data-series-go="${esc(p.relPath)}" title="${esc("Open " + displayTitleOf(p))}">${esc(text)}</button>`;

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
function seriesBarHtml(s: SeriesView, open: string): string {
  const ordered = seriesStripOrder(s.members);
  const spoken = ordered
    .map((p) => `${displayTitleOf(p)}${normalizeRel(p.relPath) === open ? " (this page)" : ""} — ${planStateWord(p.plan_status, "en") ?? "no status"}`)
    .join("; ");
  const cells = ordered
    .map((p) => {
      const state = p.plan_status?.trim() || "none";
      const word = planStateWord(p.plan_status, "en") ?? "no status";
      const here = normalizeRel(p.relPath) === open;
      return `<span class="wiki-hc-cell plan-${esc(state)}${here ? " here" : ""}" title="${esc(`${displayTitleOf(p)} — ${word}`)}"></span>`;
    })
    .join("");
  return `<div class="wiki-hc-bar" role="img" aria-label="${esc(`States of the ${s.members.length} pages, oldest first: ${spoken}`)}">${cells}</div>`;
}

function continueHtml(s: SeriesView): string {
  if (!s.continueAt) return "";
  const full = displayTitleOf(s.continueAt);
  return `<span class="wiki-series-continue">continue at: ${goHtml(s.continueAt, "wiki-series-go", clipSeriesTitle(full))}</span>`;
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
  let head =
    `<div class="wiki-series-strip">` +
    `<span class="wiki-series-lbl">Series</span>` +
    `<span class="wiki-series-name">${esc(s.label)}</span>` +
    sep +
    `<span class="wiki-series-count">${plural(s.members.length, "page")}</span>` +
    (efforts ? sep + `<span class="wiki-hc-note">not part of an effort</span>` : "");
  if (s.continueAt) head += sep + continueHtml(s);
  if (i.editHtml) head += sep + i.editHtml;
  head += `</div>`;
  return `<div class="${SERIES_CARD_CLASS}">${head}${seriesBarHtml(s, open)}${livePartHtml(s, efforts, mapOrder)}</div>`;
}

/** «Live part: K of N pages are in «<effort>»» for the effort holding most
 *  members (each counted once, its first effort in map order), the effort the
 *  map lists first on a tie; "" for none. */
function livePartHtml(s: SeriesView, efforts: Map<string, { id: string; name: string }> | null, mapOrder: ReadonlyMap<string, number> | null): string {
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
  return `<div class="wiki-hc-live">Live part: ${best.n} of ${plural(s.members.length, "page")} ${best.n === 1 ? "is" : "are"} in «${esc(best.name)}»</div>`;
}

/** The newest day in the effort's activity with any commit or session, or null. */
export function lastWorkedDay(daily: readonly { day: string; commits: number; sessions: number }[]): string | null {
  let best: string | null = null;
  for (const d of daily) if ((d.commits > 0 || d.sessions > 0) && (!best || d.day > best)) best = d.day;
  return best;
}

/** An effort state in the status line's casing («Active», «Cooling»); an
 *  unknown state reads as itself. Own keys only: a state such as
 *  `constructor` never reads an Object.prototype member. */
export function effortStateWord(state: string): string {
  return Object.hasOwn(EFFORT_STATE_WORDS, state) ? EFFORT_STATE_WORDS[state]! : state;
}
const EFFORT_STATE_WORDS: Record<string, string> = {
  active: "Active", cooling: "Cooling", quiet: "Quiet", shipped: "Shipped", blocked: "Blocked", proposed: "Proposed",
};

/** The map's run as «YYYY-MM-DD HH:MM» on the Oslo clock, the clock the
 *  activity strip's days are counted on (`osloDay`), so the foot's day is the
 *  strip's last day wherever the reader is. sv-SE prints that shape. */
const OSLO_RUN_TIME = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
export function runTimeLabel(ms: number): string {
  return OSLO_RUN_TIME.format(new Date(ms));
}

/** The card's focusable controls, by kind (PR 942 class check): «edit
 *  series» and «continue at» (one each), a tree button (one per page), a prose
 *  link (a page may be linked more than once), the activity strip (one). */
const FOCUS_KINDS: readonly { sel: string; key?: string }[] = [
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

/** D11: the effort card. */
function effortCardHtml(i: HeadCardInput, map: AnyWorkMap, id: string, series: SeriesView | null): string {
  const raw = (map.efforts as readonly WorkMapEffort[]).find((e) => e.id === id);
  // A work map's efforts (the caller passes no themes map).
  const joined = (joinWorkMap(map, i.pages, i.now).efforts as readonly { id: string; pages: Parameters<typeof lineageOrder<WikiListing>>[0] }[]).find((e) => e.id === id);
  if (!raw || !joined) return series ? seriesCardHtml(i, series, null, null) : "";
  const byKey = new Map<string, CardPage>(i.pages.map((p) => [normalizeRel(p.relPath), p as unknown as CardPage]));
  // A prose link keeps its real href; the article's delegate opens its `data-relpath` in place.
  const prose = (s: string) => proseHtml(s, byKey, i.hrefFor);
  const open = normalizeRel(i.page.relPath);
  const state = effortStateWord(raw.state);
  const worked = lastWorkedDay(raw.daily);
  const head =
    `<div class="wiki-hc-head">` +
    `<span class="wiki-series-lbl">Effort</span>` +
    `<span class="wiki-series-name">${esc(raw.name)}</span>` +
    `<span class="wiki-hc-state effort-${esc(raw.state)}"><span class="wiki-sl-dot" aria-hidden="true"></span>${esc(state)}</span>` +
    (worked ? sep + `<span class="wiki-hc-meta">last worked ${esc(worked)}</span>` : "") +
    sep +
    `<span class="wiki-hc-meta">${plural(joined.pages.length, "page")}</span>` +
    `</div>`;
  const needs = openNeeds(effortNeedItems(map.needsYou, id), i.doneFor(map.runAtMs))
    .flatMap((n) => {
      const need = map.needsYou[n.i];
      return need ? [`<li data-need="${esc(n.key)}">${prose(need.title)}</li>`] : [];
    })
    .join("");
  const tree = lineageOrder(joined.pages)
    .map((r) => {
      const p = r.page.page as unknown as WikiListing;
      const here = normalizeRel(p.relPath) === open;
      return (
        `<li class="wiki-hc-page${here ? " here" : ""}" style="--hc-depth:${r.depth}">` +
        (here ? `<span class="wiki-hc-here" aria-current="page">${esc(displayTitleOf(p))}</span><span class="wiki-hc-you">this page</span>` : goHtml(p, "wiki-hc-go")) +
        `</li>`
      );
    })
    .join("");
  const seriesPart = series
    ? `<div class="wiki-hc-series"><span class="wiki-hc-label">Series ${esc(series.label)}</span>${seriesBarHtml(series, open)}${continueHtml(series)}</div>`
    : "";
  const foot =
    `<div class="wiki-hc-foot">` +
    (series && i.editHtml ? i.editHtml + sep : "") +
    `<span>Work map from ${esc(runTimeLabel(map.runAtMs))}</span>` +
    `</div>`;
  return (
    `<div class="${EFFORT_CARD_CLASS}" data-effort="${esc(id)}">` +
    head +
    (raw.oneLine ? `<p class="wiki-hc-oneline">${prose(raw.oneLine)}</p>` : "") +
    (needs ? `<div class="wiki-hc-needs"><span class="wiki-hc-label">✋ Needs you</span><ul>${needs}</ul></div>` : "") +
    (raw.next ? `<p class="wiki-hc-next"><span class="wiki-hc-label">Next</span> ${prose(raw.next)}</p>` : "") +
    `<ul class="wiki-hc-tree">${tree}</ul>` +
    activityStripHtml(raw.daily, map.runAtMs, "sessionsSinceMs" in map.coverage ? map.coverage.sessionsSinceMs : undefined, "div") +
    seriesPart +
    foot +
    `</div>`
  );
}

/** Both cards' CSS: tokens only, so a theme or palette flip restyles them. */
export function headCardCss(): string {
  return `
    .${EFFORT_CARD_CLASS} {
      margin-top: 12px; padding: 10px 14px; border: 1px solid var(--border-primary); border-radius: 10px;
      max-width: var(--wiki-measure-wide); font-size: 13px; color: var(--text-secondary);
    }
    .wiki-hc-head { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
    .wiki-hc-state { display: inline-flex; align-items: center; gap: 5px; font-weight: 600; color: var(--text-primary); }
    .wiki-hc-state.effort-active .wiki-sl-dot { background: var(--accent); }
    .wiki-hc-state.effort-blocked .wiki-sl-dot { background: var(--status-warning); }
    .wiki-hc-state.effort-shipped .wiki-sl-dot { background: var(--status-success); }
    .wiki-hc-meta, .wiki-hc-note, .wiki-hc-foot { color: var(--text-muted); }
    .wiki-hc-label { font-weight: 600; color: var(--text-primary); margin-right: 6px; }
    .wiki-hc-oneline, .wiki-hc-next { margin: 8px 0 0; }
    .wiki-hc-needs { margin-top: 8px; }
    .wiki-hc-needs ul { margin: 4px 0 0; padding-left: 18px; }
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
       --text-muted, which holds 4.5:1 as text and so 3:1 as a graphic. */
    .wiki-hc-cell { flex: 1; border-radius: 2px; background: var(--text-muted); }
    .wiki-hc-cell.plan-in-flight { background: var(--accent); }
    .wiki-hc-cell.plan-blocked { background: var(--status-warning); }
    .wiki-hc-cell.plan-shipped { background: var(--status-success); }
    .wiki-hc-cell.here { outline: 2px solid var(--text-primary); outline-offset: 1px; }
    .wiki-hc-live { margin-top: 6px; color: var(--text-muted); font-size: 12px; }
    .wiki-hc-foot { margin-top: 8px; display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: center; font-size: 12px; }
  `;
}
