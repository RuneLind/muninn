/**
 * The rail's tabs on screen (plan `muninn-wiki-rail-tabs`, PR 1): the tab row
 * above the list, and the entries only a tab draws (its head, the line for an
 * open page another tab holds, Latest's day labels, «Show more» and a row's
 * effort chip). HTML strings only; `renderList` paints them and its listeners
 * act on the `data-rail-*` attributes.
 */

import { escHtml as esc } from "./escape.ts";
import { frameWords } from "./wiki-frame-words.ts";
import { displayTitleOf } from "./wiki-filter.ts";
import { EARLIER_CHIPS, RAIL_TABS, railTabLabel, type EarlierChip, type RailEffort, type RailTab } from "./wiki-effort-rail.ts";
import type { RailEntry, RailModel } from "./wiki-recents.ts";

/** The tab row: Efforts (Themes on a themes map) and Earlier with their
 *  counts, Latest with none. `aria-selected` marks the tab drawn. */
export function railTabRowHtml(tabs: NonNullable<RailModel["tabs"]>): string {
  const count = (t: RailTab): string =>
    t === "efforts" ? String(tabs.efforts) : t === "earlier" ? String(tabs.earlier) : "";
  const btn = (t: RailTab): string => {
    const n = count(t);
    const on = t === tabs.tab;
    return (
      `<button type="button" role="tab" class="wiki-rail-tab" data-rail-tab="${t}" aria-selected="${on ? "true" : "false"}" tabindex="${on ? "0" : "-1"}">` +
      `${esc(railTabLabel(t, tabs.themes))}${n ? `<span class="wiki-rail-tab-n">${esc(n)}</span>` : ""}</button>`
    );
  };
  return `<div class="wiki-rail-tabrow" role="tablist" aria-label="${frameWords().pageList}">${RAIL_TABS.map(btn).join("")}</div>`;
}

/** A tab's head: what it holds, «Collapse all» on Efforts while a fold the
 *  reader can close is open, and the lens switch with its «?» (`lensHtml`). */
export function railTabHeadHtml(entry: Extract<RailEntry, { kind: "tab-head" }>, collapse: boolean, lensHtml: string): string {
  return (
    `<div class="wiki-list-sec wiki-tab-head" data-section="${esc(entry.section)}" data-tab-head="${entry.tab}">` +
    `<span class="wiki-sec-label"${entry.english ? ' lang="en"' : ""}>${esc(entry.label)}</span>` +
    (collapse ? `<button type="button" class="wiki-rail-collapse" data-rail-collapse title="${frameWords().collapseAllTitle}">${frameWords().collapseAll}</button>` : "") +
    lensHtml +
    `</div>`
  );
}

const chipLabels = (w = frameWords()): Readonly<Record<EarlierChip, [label: string, title: string]>> => ({
  preview: ["Preview", "What the run over the pages in no effort would add. Nothing is written yet"],
  all: [w.chipAll, w.chipAllTitle],
  open: [w.openEnds, w.chipOpenTitle],
  finished: [w.finished, w.chipFinishedTitle],
  none: [w.chipNone, w.chipNoneTitle],
});

/** The Earlier tab's chips, each with its count; one is on. */
export function railEarlierChipsHtml(entry: Extract<RailEntry, { kind: "earlier-chips" }>): string {
  const labels = chipLabels();
  const chip = (c: EarlierChip): string => {
    const [label, title] = labels[c];
    return (
      `<button type="button" class="wiki-earlier-chip" data-rail-earlier-chip="${c}" aria-pressed="${c === entry.on ? "true" : "false"}"${c === "preview" ? ' lang="en"' : ""} title="${esc(title)}">` +
      `${esc(label)}<span class="wiki-rail-tab-n">${entry.counts[c] ?? 0}</span></button>`
    );
  };
  const shown: readonly EarlierChip[] = entry.counts.preview === undefined ? EARLIER_CHIPS : [...EARLIER_CHIPS, "preview"];
  return `<div class="wiki-earlier-chips" role="group" aria-label="${frameWords().chipsLabel}" data-section="${esc(entry.section)}">${shown.map(chip).join("")}</div>`;
}

/** The line about a preview of the run over the rest (PR 4): what it would
 *  add, or that its file could not be read. */
export function railPreviewLineHtml(entry: Extract<RailEntry, { kind: "preview-line" }>): string {
  const t = entry.totals;
  const n = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
  const text = t
    ? `Preview: ${n(t.created, "new effort")}, ${t.gets} that ${t.gets === 1 ? "gets" : "get"} pages, ${n(t.pages, "page")} placed, nothing written`
    : "The preview of new efforts could not be read, so it is not shown.";
  return `<div class="wiki-rail-preview-line${t ? "" : " broken"}"${t ? "" : ' role="status"'} data-section="${esc(entry.section)}">${esc(text)}</div>`;
}

/** D15: the open page is not in this tab. The line names it and the tab
 *  holding it, a button to that tab; with no tab (the facets hide the page)
 *  it names the page alone. */
export function railElsewhereHtml(entry: Extract<RailEntry, { kind: "elsewhere" }>, themes: boolean): string {
  const title = displayTitleOf(entry.page);
  if (!entry.tab) {
    return (
      `<div class="wiki-rail-elsewhere" data-section="${esc(entry.section)}" title="${frameWords().filtersHide}">` +
      `<span class="wiki-rail-elsewhere-what">${frameWords().openHere}</span> <span class="wiki-rail-elsewhere-title">${esc(title)}</span></div>`
    );
  }
  const where = railTabLabel(entry.tab, themes);
  return (
    `<button type="button" class="wiki-rail-elsewhere" data-section="${esc(entry.section)}" data-rail-tab-go="${entry.tab}"` +
    ` title="${esc(frameWords().showIn(title, where))}">` +
    `<span class="wiki-rail-elsewhere-what">${frameWords().openHere}</span> <span class="wiki-rail-elsewhere-title">${esc(title)}</span>` +
    `<span class="wiki-rail-elsewhere-go">${esc(frameWords().goIn(where))}</span></button>`
  );
}

/** A day label between Latest rows. */
export function railDayLabelHtml(entry: Extract<RailEntry, { kind: "day" }>): string {
  return `<div class="wiki-list-day" data-section="${esc(entry.section)}">${esc(entry.label)}</div>`;
}

/** Latest's «Show more». */
export function railLatestMoreHtml(entry: Extract<RailEntry, { kind: "latest-more" }>): string {
  const why = frameWords().moreInList(entry.hidden);
  return (
    `<button type="button" class="wiki-list-more wiki-latest-more" data-section="${esc(entry.section)}" data-latest-more` +
    ` title="${esc(why)}" aria-label="${esc(`${frameWords().showNMore(entry.step)}: ${why}`)}">${frameWords().showNMore(entry.step)}</button>`
  );
}

/** The Earlier tab's first line when the wiki's earlier list could not be read. */
export function railEarlierErrorHtml(entry: Extract<RailEntry, { kind: "earlier-error" }>): string {
  return `<div class="wiki-rail-earlier-error" role="status" data-section="${esc(entry.section)}">${frameWords().earlierFailed}</div>`;
}

/** A Latest row's effort chip: names the effort and opens it in the tab that
 *  draws it; `within` says the page is under «Earlier in this effort» there. */
export function railEffortChipHtml(effort: RailEffort, within = false): string {
  return (
    `<button type="button" class="wiki-latest-effort" data-rail-effort-jump="${esc(effort.id)}"` +
    (effort.earlier ? ` data-jump-tab="earlier"` : within ? " data-jump-within" : "") +
    ` title="${esc(frameWords().showInEffort(effort.name, effort.kind === "themes"))}">${esc(frameWords().inName(effort.name))}</button>`
  );
}
