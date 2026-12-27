/**
 * The rail's effort heading and the guide lines of an open fold's tree (plan
 * `muninn-wiki-rail-effort-headings`, D2, D4, D8), painted as HTML strings for
 * `wiki-rail-controller.ts`, and the effort index the last paint folded
 * Activity by, which the ⓘ popover reads its effort from.
 */

import { escHtml as esc } from "./escape.ts";
import { proseText, type CardPage } from "./wiki-work-card.ts";
import { normalizeRelPath } from "../../../wiki/rel-path.ts";
import { effortNeedsOpen, type RailEffort, type RailTreeDraw } from "./wiki-effort-rail.ts";
import { effortPopoverOpenId, effortStateHtml } from "./wiki-effort-popover.ts";
import { groupRollup } from "./wiki-groups.ts";
import { formatRailAge } from "./wiki-activity-rank.ts";
import type { RailEntry } from "./wiki-recents.ts";
import type { WikiListing } from "./wiki-filter.ts";

/** The effort index the last paint folded Activity by. */
let railEfforts: Map<string, RailEffort> | null = null;

/** What that paint drew of the earlier list beside it (rail tabs PR 2). */
let railEarlierEfforts: readonly (ReadonlyMap<string, RailEffort> | null)[] = [];

/** Record the index a paint folds by (null: no folds). Returns it. */
export function setRailEfforts(index: Map<string, RailEffort> | null): Map<string, RailEffort> | null {
  railEfforts = index;
  return index;
}

/** `earlier`: the efforts that left the map. `within`: the living efforts with
 *  earlier pages, one of which can be drawn with no page in the main index. */
export function setRailEarlierEfforts(earlier: ReadonlyMap<string, RailEffort> | null, within: ReadonlyMap<string, RailEffort> | null): void {
  railEarlierEfforts = [earlier, within];
}

/** Whether the last paint drew an effort fold: the ACTIVITY heading's lens
 *  switch and «?» show only then (effort-headings D7). */
let foldsDrawn = false;

export function setRailFoldsDrawn(drawn: boolean): boolean {
  foldsDrawn = drawn;
  return drawn;
}

export function railFoldsDrawn(): boolean {
  return foldsDrawn;
}

/** Whether the last paint folded by a themes map's themes (D10). */
export function railEffortsThemes(): boolean {
  for (const e of railEfforts?.values() ?? []) return e.kind === "themes";
  return false;
}

/** The effort that holds this page as the last paint drew it: an entry before
 *  the map's index, whose folder pages an entry can hold. */
export function railEffortOfPage(key: string): RailEffort | null {
  for (const index of [...railEarlierEfforts, railEfforts]) if (index?.has(key)) return index.get(key)!;
  return null;
}

/** The effort with this id as the last paint drew it, or null. */
export function railEffortById(id: string): RailEffort | null {
  for (const index of [railEfforts, ...railEarlierEfforts]) for (const e of index?.values() ?? []) if (e.id === id) return e;
  return null;
}

/** The heading's chevron: a 10 px arrow inside a 20 px round control that
 *  turns 90° when the fold opens (F1). */
export const EFFORT_CHEVRON_SVG =
  '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M3.5 1.8 6.7 5 3.5 8.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const EFFORT_INFO_SVG =
  '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false"><circle cx="7" cy="7" r="6" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M7 6.2v4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="7" cy="4.1" r=".85" fill="currentColor"/></svg>';

/**
 * One effort fold heading (D2 in plan `muninn-wiki-rail-effort-headings`):
 * line one is the toggle (chevron and name, its `::after` stretched over the
 * heading so a click anywhere on it folds) · ⓘ · ✋ N · age; line two the
 * state as a coloured word (D8), the page count and the plan-status roll-up
 * (one nowrap unit per count, so it wraps between counts and never clips one).
 * ⓘ and «Open →» sit above the stretched layer as their own controls; ✋ and
 * the age sit under it, so the toggle's title says what they mean.
 */
export function effortHeadingHtml(
  entry: Extract<RailEntry, { kind: "effort" }>,
  now: number,
  done: ReadonlySet<string>,
  ctx: { href: string; forcedWhy: string; summary?: string; slim?: boolean },
): string {
  const { effort } = entry;
  // A pinned page is still the effort's: the roll-up counts its ghost too.
  const members = [...entry.members, ...(entry.ghosts ?? [])];
  const roll = groupRollup("series", members);
  const moves = effortNeedsOpen(effort, done);
  // An earlier effort says its day in its state, so the age cell stays empty.
  // On a slim map (the pod) a page's time is its upload time, not when the
  // work was done: no age at all.
  const age = effort.earlier || ctx.slim ? "" : formatRailAge(now - entry.ageMs, now);
  // Drawn only for the pages under «Earlier in this effort»: those are what the
  // count and the age are about.
  const past = entry.earlierOnly;
  const n = past ?? members.length;
  // A themes map names its words as the card does: a theme, Worth a look.
  const theme = effort.kind === "themes";
  const what = theme ? "theme" : "effort";
  const why = [
    entry.forcedOpen ? ctx.forcedWhy : "Open or close",
    effort.name,
    ...(moves > 0 ? [`✋ ${moves} in ${theme ? "Worth a look" : "Needs you"}`] : []),
    ...(age && past ? [`newest earlier page ${age === "now" ? "just now" : /^\d{4}-/.test(age) ? `on ${age}` : `${age} ago`}`] : []),
    ...(age && !past ? [`${entry.members.length ? "newest page" : "newest pinned page"} drawn here ${age === "now" ? "just now" : age + " ago"}`] : []),
  ];
  const toggleTitle = `${why[0]}: ${why.slice(1).join(" · ")}`;
  const sep = '<span class="wiki-rollup-sep"> ·</span>';
  // Line two: in Overview (`summary` given, D3) the state and the summary's
  // first sentence on one clamped line; in All the page count and roll-up.
  if (ctx.summary !== undefined) {
    const stateWord = effortStateHtml(effort);
    const line = ctx.summary ? `${stateWord}<span class="wiki-rollup-sep"> · </span>${esc(ctx.summary)}` : stateWord;
    return headingHtml(entry, ctx, toggleTitle, `<small class="wiki-group-rollup wiki-effort-meta wiki-effort-calm" title="${esc(ctx.summary)}">${line}</small>`, moves, age, what);
  }
  const parts = [
    effortStateHtml(effort, "wiki-rollup-part "),
    `<span class="wiki-rollup-part">${n} ${past ? "earlier " : ""}page${n === 1 ? "" : "s"}</span>`,
    ...roll.parts.map(
      (p) => `<span class="wiki-rollup-part${p.word === "shipped" || p.word === "in-flight" ? " s-" + p.word : ""}">${p.n} ${esc(p.word)}</span>`,
    ),
  ];
  // The separator rides inside the part before it, so a wrapped line never
  // starts with one (the series roll-up's rule).
  const meta = parts.map((h, i) => (i < parts.length - 1 ? h.replace(/<\/span>$/, sep + "</span>") : h)).join(" ");
  return headingHtml(entry, ctx, toggleTitle, `<small class="wiki-group-rollup wiki-effort-meta">${meta}</small>`, moves, age, what);
}

/** The heading's markup around its second line `metaHtml`. */
function headingHtml(
  entry: Extract<RailEntry, { kind: "effort" }>,
  ctx: { href: string },
  toggleTitle: string,
  metaHtml: string,
  moves: number,
  age: string,
  what: string,
): string {
  const { effort } = entry;
  const { href } = ctx;
  const infoOpen = effortPopoverOpenId() === effort.id;
  return (
    `<div class="wiki-list-group effort${entry.folded ? " folded" : ""}${entry.sub ? " sub" : ""}" data-section="${esc(entry.section)}" data-group="${esc(entry.foldKey)}" data-effort="${esc(effort.id)}">` +
    `<div class="wiki-effort-line">` +
    `<button type="button" class="wiki-effort-toggle wiki-effort-fold${entry.folded ? " folded" : ""}" data-fold-key="${esc(entry.toggleKey)}"` +
    ` aria-expanded="${entry.folded ? "false" : "true"}"${entry.forcedOpen ? " disabled" : ""} title="${esc(toggleTitle)}">` +
    `<span class="wiki-effort-chev">${EFFORT_CHEVRON_SVG}</span><span class="wiki-effort-name">${esc(effort.name)}</span></button>` +
    `<button type="button" class="wiki-effort-info" data-effort-info="${esc(effort.id)}" aria-haspopup="dialog" aria-expanded="${infoOpen ? "true" : "false"}"` +
    ` aria-label="${esc(`Summary of the ${what}: ${effort.name}`)}" title="${esc(`What this ${what} is about`)}">${EFFORT_INFO_SVG}</button>` +
    `<span class="wiki-effort-right">` +
    (moves > 0 ? `<span class="wiki-effort-moves">✋ ${moves}</span>` : "") +
    (age ? `<span class="wiki-effort-age">${esc(age)}</span>` : "") +
    `</span></div>` +
    metaHtml +
    `<a class="wiki-effort-open" href="${esc(href)}" data-effort-link="${esc(effort.id)}" aria-label="${esc(`Open the ${what} page: ${effort.name}`)}" title="${esc(`Open the ${what} page: ${effort.name}`)}">Open →</a>` +
    `</div>`
  );
}

/** «Earlier in this effort» at a living effort's foot (rail tabs PR 2, D21):
 *  a fold of its own with its page count, in the markup of the series fold
 *  beside it (`effortSeriesHtml`) but no series. */
export function earlierInHtml(entry: Extract<RailEntry, { kind: "earlier-in" }>, forcedWhy: string): string {
  const n = entry.members.length + (entry.ghosts?.length ?? 0);
  const pages = `${n} page${n === 1 ? "" : "s"}`;
  const title = `${entry.forcedOpen ? `Open: ${forcedWhy}` : `${entry.folded ? "Show" : "Hide"} the earlier pages of ${entry.effort.name}`} · ${pages}`;
  return (
    `<div class="wiki-list-group earlier-in${entry.folded ? " folded" : ""}" data-section="${esc(entry.section)}" data-group="${esc(entry.foldKey)}" data-earlier-in="${esc(entry.effort.id)}">` +
    `<button type="button" class="wiki-group-fold wiki-earlier-in-fold${entry.folded ? " folded" : ""}" data-fold-key="${esc(entry.toggleKey)}"` +
    ` aria-expanded="${entry.folded ? "false" : "true"}"${entry.forcedOpen ? " disabled" : ""} title="${esc(title)}">` +
    `<span class="wiki-effort-chev">${EFFORT_CHEVRON_SVG}</span>` +
    `<span class="wiki-group-label"><span class="wiki-group-name">Earlier in this effort</span></span>` +
    `<span class="wiki-shelf-count">${pages}</span>` +
    `</button></div>`
  );
}

/** One effort of the preview of the run over the rest (rail tabs PR 4): a new
 *  one says so and has no page to open yet; an existing one says what it gets
 *  and links to its page. `oneLine` is plain text. */
export function previewHeadingHtml(entry: Extract<RailEntry, { kind: "preview-effort" }>, ctx: { href: string; forcedWhy: string; oneLine: string }): string {
  const { effort, isNew } = entry;
  const pages = `${entry.pages} page${entry.pages === 1 ? "" : "s"}`;
  return (
    `<div class="wiki-list-group effort preview${entry.folded ? " folded" : ""}" data-section="${esc(entry.section)}" data-preview-effort="${esc(effort.id)}">` +
    `<div class="wiki-effort-line">` +
    `<button type="button" class="wiki-effort-toggle${entry.folded ? " folded" : ""}" data-preview-fold="${esc(effort.id)}"` +
    ` aria-expanded="${entry.folded ? "false" : "true"}"${entry.forcedOpen ? " disabled" : ""} title="${esc(`${entry.forcedOpen ? ctx.forcedWhy : "Open or close"}: ${effort.name}`)}">` +
    `<span class="wiki-effort-chev">${EFFORT_CHEVRON_SVG}</span><span class="wiki-effort-name">${esc(effort.name)}</span></button>` +
    (isNew ? `<span class="wiki-effort-right"><span class="wiki-preview-new">new</span></span>` : "") +
    `</div>` +
    `<small class="wiki-group-rollup wiki-effort-meta">${isNew ? pages : `gets ${pages}`}${ctx.oneLine ? `<span class="wiki-rollup-sep"> · </span>${esc(ctx.oneLine)}` : ""}</small>` +
    (isNew ? "" : `<a class="wiki-effort-open" href="${esc(ctx.href)}" data-effort-link="${esc(effort.id)}" aria-label="${esc(`Open the effort page: ${effort.name}`)}">Open →</a>`) +
    `</div>`
  );
}

/** The guide lines left of one row of an open fold's tree (D4): a vertical
 *  line at each level that continues past the row, then the row's elbow (├
 *  or └) at its own level. Positioned by CSS from `--tl`. */
export function treeGuidesHtml(t: RailTreeDraw): string {
  let h = "";
  t.lines.forEach((on, i) => {
    if (on) h += `<i class="wiki-tree-v" style="--tl:${i}" aria-hidden="true"></i>`;
  });
  if (t.elbow === "mid") h += `<i class="wiki-tree-v" style="--tl:${t.level}" aria-hidden="true"></i>`;
  if (t.elbow) h += `<i class="wiki-tree-e" style="--tl:${t.level}" aria-hidden="true"></i>`;
  return h;
}

/** The lookup the ⓘ popover reads an effort's `⟦relPath⟧` markers through
 *  (the card's `proseText`), rebuilt when the listing changes. */
let effortProseMemo: { pages: WikiListing[]; byKey: Map<string, CardPage> } | null = null;

/** An effort's raw prose (`oneLine`, `next`, …) as plain text, markers
 *  resolved against `pages` (the listing). */
export function effortProse(raw: string, pages: WikiListing[]): string {
  if (effortProseMemo?.pages !== pages) {
    effortProseMemo = { pages, byKey: new Map(pages.map((p) => [normalizeRelPath(p.relPath), p as CardPage])) };
  }
  return raw.trim() ? proseText(raw, effortProseMemo.byKey) : "";
}
