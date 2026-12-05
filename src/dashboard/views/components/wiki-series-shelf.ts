/**
 * The «Earlier work» shelf (plan `muninn-wiki-rail-earlier-work`, D2–D7),
 * painted as HTML strings for `wiki-rail-controller.ts`: the shelf row, its
 * sub-headings and month labels, an open end as a heading in the effort
 * heading's markup (no ⓘ, no «Open →», D6), and a finished or parked series as
 * one compact line. Every series row keeps `.wiki-list-group.series` and its
 * toggle `.wiki-group-fold`, so a selector that finds a series still does.
 */

import { escHtml as esc } from "./escape.ts";
import { EFFORT_CHEVRON_SVG } from "./wiki-effort-heading.ts";
import { firstSummarySentence } from "./wiki-rail-lens-view.ts";
import { formatRailAge } from "./wiki-activity-rank.ts";
import { seriesStateWord, type SeriesStateKind } from "./wiki-groups.ts";
import type { RailEntry } from "./wiki-recents.ts";

type GroupEntry = Extract<RailEntry, { kind: "group" }>;

/** The effort heading's state colour for a series state (`.wiki-effort-state.st-*`). */
const STATE_TONE: Record<SeriesStateKind, string> = {
  "in-flight": "active",
  blocked: "blocked",
  proposed: "proposed",
  parked: "quiet",
  done: "shipped",
};

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/**
 * A series' census line: «N of M shown» when a facet hides part of it, or,
 * on the shelf and in a fold's sub-fold title, the effort folds that hold the rest (D8): «13 pages in
 * Vedtaksmetadata (8308), 2 in E2E». Pages neither drawn nor in a fold (a
 * facet hid them) close the line as «N not shown». "" when there is none.
 */
export function seriesCensusText(census: GroupEntry["census"]): string {
  if (!census) return "";
  const elsewhere = census.elsewhere ?? [];
  if (!elsewhere.length) return `${census.shown} of ${census.total} shown`;
  const parts = elsewhere.map((e, i) => (i === 0 ? `${plural(e.n, "page")} in ${e.name}` : `${e.n} in ${e.name}`));
  const rest = census.total - census.shown - elsewhere.reduce((sum, e) => sum + e.n, 0);
  if (rest > 0) parts.push(`${rest} not shown`);
  return parts.join(", ");
}

/** The shelf row (D2): `N series · M open ends · newest Xd`. */
export function shelfRowHtml(entry: Extract<RailEntry, { kind: "shelf" }>, now: number, forcedWhy: string): string {
  const age = entry.dateMs > 0 ? formatRailAge(entry.dateMs, now) : "";
  const text =
    `<b>${esc(plural(entry.series, "series", "series"))}</b> · ${esc(plural(entry.openEnds, "open end"))}` +
    (age ? ` · newest ${esc(age)}` : "");
  const title = entry.forcedOpen ? `Open: ${forcedWhy}` : `${entry.folded ? "Show" : "Hide"} the earlier work`;
  return (
    `<div class="wiki-list-shelf" data-section="${esc(entry.section)}" data-group="${esc(entry.foldKey)}">` +
    `<button type="button" class="wiki-shelf-fold${entry.folded ? " folded" : ""}" data-fold-key="${esc(entry.toggleKey)}"` +
    ` aria-expanded="${entry.folded ? "false" : "true"}"${entry.forcedOpen ? " disabled" : ""} title="${esc(title)}">` +
    `<span class="wiki-effort-chev">${EFFORT_CHEVRON_SVG}</span><span class="wiki-shelf-text">${text}</span></button></div>`
  );
}

/** «Open ends N», «Finished N», or a month label (`YYYY-MM` → `Nov 2026`, `none` → «No date»). */
export function shelfLabelHtml(entry: Extract<RailEntry, { kind: "shelf-label" }>): string {
  if (entry.level === "month") {
    const [y, m] = entry.label.split("-").map(Number);
    const text = entry.label === "none" ? "No date" : y && m ? new Date(Date.UTC(y, m - 1, 15)).toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }) : entry.label;
    return `<div class="wiki-shelf-month" data-section="${esc(entry.section)}">${esc(text)}</div>`;
  }
  return (
    `<div class="wiki-shelf-sub" data-section="${esc(entry.section)}">${esc(entry.label)}` +
    (entry.count !== undefined ? ` <span class="wiki-shelf-n">${entry.count}</span>` : "") +
    `</div>`
  );
}

/**
 * A series inside the shelf: an open end as a heading (D4) — chevron and name
 * as one toggle, ✋ and the age on the right, line two the state word and the
 * head page's first status sentence — or a finished or parked series as one
 * line (D5): a hollow dot, the name, the page count (or «parked?») and the age.
 * `personal` is whether the rail shows ✋.
 */
export function shelfSeriesHtml(entry: GroupEntry, now: number, forcedWhy: string, personal: boolean): string {
  const g = entry.group;
  const state = g.state;
  const kind: SeriesStateKind = state?.kind ?? "done";
  const word = state ? seriesStateWord(state) : "done";
  const date = entry.shelf?.dateMs ?? 0;
  const age = date > 0 ? formatRailAge(date, now) : "";
  const moves = personal ? (state?.moves ?? 0) : 0;
  const census = seriesCensusText(entry.census);
  const shown = entry.members.length + (entry.ghosts?.length ?? 0) + entry.superseded.length;
  const why = [
    entry.forcedOpen ? `Open: ${forcedWhy}` : entry.folded ? "Show" : "Hide",
    g.label,
    word,
    ...(moves > 0 ? [`✋ ${moves} waiting on you`] : []),
    ...(age ? [`newest page ${age === "now" ? "just now" : /^\d+[hd]$/.test(age) ? age + " ago" : "on " + age}`] : []),
    ...(census ? [census] : []),
  ];
  const title = `${why[0]}: ${why.slice(1).join(" · ")}`;
  const toggleAttrs =
    ` data-fold-key="${esc(entry.toggleKey)}" aria-expanded="${entry.folded ? "false" : "true"}"` +
    `${entry.forcedOpen ? " disabled" : ""} title="${esc(title)}"`;
  const open = `<div class="wiki-list-group series in-shelf ${entry.shelf?.paint === "heading" ? "shelf-head" : "shelf-line"}${entry.folded ? " folded" : ""}" data-section="${esc(entry.section)}" data-group="${esc(entry.foldKey)}" data-series-state="${esc(kind)}">`;
  // A line that names folds wraps (`.wraps`): clipped, it would cut a count.
  const subClass = `wiki-group-sub${entry.census?.elsewhere ? " wraps" : ""}`;
  const censusHtml = census ? `<small class="${subClass}">${esc(census)}</small>` : "";
  if (entry.shelf?.paint === "heading") {
    const head = state?.head;
    const sentence = head ? firstSummarySentence(head.status_note || head.description || "") : "";
    const stateWord = `<span class="wiki-effort-state st-${STATE_TONE[kind]}">${esc(word)}</span>`;
    const line = sentence ? `${stateWord}<span class="wiki-rollup-sep"> · </span>${esc(sentence)}` : stateWord;
    return (
      open +
      `<div class="wiki-effort-line">` +
      `<button type="button" class="wiki-group-fold wiki-effort-toggle${entry.folded ? " folded" : ""}"${toggleAttrs}>` +
      `<span class="wiki-effort-chev">${EFFORT_CHEVRON_SVG}</span>` +
      `<span class="wiki-group-label"><span class="wiki-effort-name wiki-group-name">${esc(g.label)}</span></span></button>` +
      `<span class="wiki-effort-right">` +
      (moves > 0 ? `<span class="wiki-effort-moves">✋ ${moves}</span>` : "") +
      (age ? `<span class="wiki-effort-age">${esc(age)}</span>` : "") +
      `</span></div>` +
      `<small class="wiki-group-rollup wiki-effort-meta wiki-effort-calm"${sentence ? ` title="${esc(sentence)}"` : ""}>${line}</small>` +
      (census ? `<small class="${subClass} wiki-effort-meta">${esc(census)}</small>` : "") +
      `</div>`
    );
  }
  const count = kind === "parked" ? "parked?" : String(shown);
  return (
    open +
    `<button type="button" class="wiki-group-fold wiki-shelf-line${entry.folded ? " folded" : ""}"${toggleAttrs}>` +
    `<span class="wiki-shelf-dot st-${STATE_TONE[kind]}" aria-hidden="true"></span>` +
    `<span class="wiki-group-label"><span class="wiki-group-name">${esc(g.label)}</span>${censusHtml}</span>` +
    `<span class="wiki-shelf-count${kind === "parked" ? " parked" : ""}">${esc(count)}</span>` +
    (age ? `<span class="wiki-effort-age">${esc(age)}</span>` : "") +
    `</button></div>`
  );
}

/**
 * A series drawn at the foot of an effort fold (D8/D10): a closed sub-fold,
 * «Earlier in the <label> series» and its page count, keyed by the series'
 * own fold key, so a series the reader had open on the shelf stays open here.
 * It keeps `.wiki-list-group.series` and `.wiki-group-fold`.
 */
export function effortSeriesHtml(entry: GroupEntry, forcedWhy: string): string {
  const g = entry.group;
  const n = entry.members.length + (entry.ghosts?.length ?? 0) + entry.superseded.length;
  const census = seriesCensusText(entry.census);
  const title =
    (entry.forcedOpen ? `Open: ${forcedWhy}` : `${entry.folded ? "Show" : "Hide"} the earlier pages of ${g.label}`) +
    ` · ${plural(n, "page")}` +
    (census ? ` · ${census}` : "");
  return (
    `<div class="wiki-list-group series in-effort${entry.folded ? " folded" : ""}" data-section="${esc(entry.section)}" data-group="${esc(entry.foldKey)}" data-series-state="${esc(g.state?.kind ?? "done")}">` +
    `<button type="button" class="wiki-group-fold wiki-effort-series${entry.folded ? " folded" : ""}" data-fold-key="${esc(entry.toggleKey)}"` +
    ` aria-expanded="${entry.folded ? "false" : "true"}"${entry.forcedOpen ? " disabled" : ""} title="${esc(title)}">` +
    `<span class="wiki-effort-chev">${EFFORT_CHEVRON_SVG}</span>` +
    `<span class="wiki-group-label"><span class="wiki-group-name">Earlier in the <b>${esc(g.label)}</b> series</span></span>` +
    `<span class="wiki-shelf-count">${esc(plural(n, "page"))}</span>` +
    `</button></div>`
  );
}
