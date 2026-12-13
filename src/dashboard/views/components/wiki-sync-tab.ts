/**
 * The Your work card's tab row and its Sync tab (mimir plan
 * `muninn-wiki-status-loop`, PR 2). Pure and DOM-free: the fetch, the clicks
 * and the stored tab live in `wiki-start-cards.ts`. The server renders
 * {@link syncListHtml} too, for the `/models` card, so both show one list.
 *
 * The Overview tab's panel holds exactly what the card rendered before tabs
 * (`workCardHtml` and the Decisions section): {@link workTabsHtml} wraps that
 * markup and never rewrites it. A themes card gets no tabs.
 */

import { ageText, agoText, budgetText, type SourceEntry, type SourcesBody, type SourcesPill } from "../../../wiki/sources/entries.ts";
import { escHtml as esc } from "./escape.ts";
import type { RefreshView } from "./wiki-work-card.ts";

export type WorkTab = "overview" | "respond" | "status" | "sync";
export const WORK_TABS: readonly { id: WorkTab; label: string }[] = [
  { id: "overview", label: "Overview" },
  // PR 4 (`wiki-respond-tab.ts`), between Overview and Status as in the prototype.
  { id: "respond", label: "Respond" },
  // PR 3 (`wiki-status-tab.ts`).
  { id: "status", label: "Status" },
  { id: "sync", label: "Sync" },
];

/** The chosen tab, per wiki, in the browser's localStorage. */
export const WORK_TAB_KEY_PREFIX = "muninn.wiki.workTab.v1:";

/** A stored value as a tab; anything else is Overview. */
export function parseWorkTab(raw: string | null | undefined): WorkTab {
  return WORK_TABS.some((t) => t.id === raw) ? (raw as WorkTab) : "overview";
}

/** The tab an arrow, Home or End key moves to from `from`, or null for any other key. */
export function tabForKey(from: WorkTab, key: string): WorkTab | null {
  const i = WORK_TABS.findIndex((t) => t.id === from);
  const n = WORK_TABS.length;
  if (key === "ArrowRight") return WORK_TABS[(i + 1) % n]!.id;
  if (key === "ArrowLeft") return WORK_TABS[(i - 1 + n) % n]!.id;
  if (key === "Home") return WORK_TABS[0]!.id;
  if (key === "End") return WORK_TABS[n - 1]!.id;
  return null;
}

export const workTabId = (t: WorkTab) => `wikiWorkTab-${t}`;
export const workPanelId = (t: WorkTab) => `wikiWorkPanel-${t}`;

/** What a Run now on the Sync tab is doing, per source, held by the DOM half. `busy` holds the button
 *  disabled from the click until the read that follows the POST's answer lands (`sources-refresh.ts`). */
export type SourceRunView = { phase: "posting" } | { phase: "running"; text: string } | { phase: "message"; text: string; tone: "info" | "warn"; busy?: boolean };

/** The Work map row's view of the card's own Re-organize (`workRefresh`), so Sync shows the run Overview shows. */
export function workMapRunView(refresh: RefreshView, now: number): SourceRunView | undefined {
  if (refresh.phase === "running") return { phase: "running", text: `Organizing… started ${agoText(now - refresh.startedAt)}` };
  if (refresh.phase === "message") return { phase: "message", text: refresh.text, tone: refresh.tone };
  return undefined;
}

export interface SyncView {
  runs: Partial<Record<string, SourceRunView>>;
}

/** The pill's markup: a button that opens Sync. Nothing until the first answer. */
export function pillHtml(pill: SourcesPill | null, failed = false): string {
  if (!pill) {
    return failed ? '<button type="button" class="wiki-src-pill off" id="wikiSourcesPill" data-wm-tab-go="sync" title="The sources could not be read">sources not read</button>' : "";
  }
  const title = pill.tone === "off" ? "No source has a recorded time on this machine" : `${pill.red} out of date, ${pill.amber} to look at — open Sync`;
  return `<button type="button" class="wiki-src-pill ${pill.tone}" id="wikiSourcesPill" data-wm-tab-go="sync" title="${esc(title)}"><span class="wiki-src-dot ${pill.tone}" aria-hidden="true"></span>${esc(pill.label)}</button>`;
}

/** The tab row, the pill, the chosen tab's panel, and an empty hidden panel for each other tab,
 *  so every tab's `aria-controls` names an element (WAI-ARIA tabs). Only the chosen one carries `data-wm-panel`. */
export function workTabsHtml(o: { tab: WorkTab; pill: string; overview: string; sync: string; status?: string; respond?: string }): string {
  const tabs = WORK_TABS.map(({ id, label }) => {
    const on = id === o.tab;
    return `<button type="button" role="tab" class="wiki-wm-tab${on ? " on" : ""}" id="${workTabId(id)}" data-wm-tab="${id}" aria-selected="${on}" aria-controls="${workPanelId(id)}" tabindex="${on ? 0 : -1}">${esc(label)}</button>`;
  }).join("");
  const panels = WORK_TABS.map(({ id }) =>
    id === o.tab
      ? `<div role="tabpanel" class="wiki-wm-panel" id="${workPanelId(id)}" aria-labelledby="${workTabId(id)}" data-wm-panel="${id}">${id === "overview" ? o.overview : id === "respond" ? (o.respond ?? "") : id === "status" ? (o.status ?? "") : o.sync}</div>`
      : `<div role="tabpanel" class="wiki-wm-panel" id="${workPanelId(id)}" aria-labelledby="${workTabId(id)}" hidden></div>`,
  ).join("");
  return `<div class="wiki-wm-tabbar"><div class="wiki-wm-tabs" role="tablist" aria-label="Your work views">${tabs}</div>${o.pill}</div>` + panels;
}

/** The Run now button for the row's head; a sentence goes under the row instead ({@link rowHtml}). */
function refreshHtml(e: SourceEntry, view: SyncView): string {
  const r = e.refresh;
  if (r.kind === "text") return "";
  const run = view.runs[e.id];
  const running = !!e.running || run?.phase === "running";
  const waiting = run?.phase === "posting" || (run?.phase === "message" && !!run.busy);
  const busy = waiting || running;
  const label = running ? "Running…" : waiting ? "Starting…" : r.label;
  return `<button type="button" class="wiki-src-run" id="wikiSourcesRun-${esc(e.id)}" data-src-run="${esc(r.action)}"${busy ? " disabled" : ""}>${esc(label)}</button>`;
}

function rowHtml(e: SourceEntry, view: SyncView): string {
  const when =
    e.at === null
      ? ""
      : `<span class="wiki-src-when" title="${esc(new Date(e.at).toLocaleString())}">${esc(e.atLabel)} ${esc(ageText(e.ageMs ?? 0))}</span>`;
  const budget = budgetText(e.budget);
  const run = view.runs[e.id];
  const msg =
    run?.phase === "message"
      ? `<div class="wiki-src-msg${run.tone === "warn" ? " warn" : ""}" role="status">${esc(run.text)}</div>`
      : run?.phase === "running"
        ? `<div class="wiki-src-msg" role="status">${esc(run.text)}</div>`
        : "";
  return (
    `<li class="wiki-src-row ${e.tone}" data-src="${esc(e.id)}">` +
    `<div class="wiki-src-head"><span class="wiki-src-dot ${e.tone}" aria-hidden="true"></span><span class="wiki-src-name">${esc(e.name)}</span>` +
    `<span class="wiki-src-tone">${e.tone === "off" ? "off" : e.tone}</span>${when}${refreshHtml(e, view)}</div>` +
    `<div class="wiki-src-note">${esc(e.note)}</div>` +
    `<div class="wiki-src-meta">${esc(e.clock)} · feeds ${esc(e.feeds)}${budget ? ` · ${esc(budget)}` : ""}</div>` +
    (e.refresh.kind === "text" ? `<div class="wiki-src-meta wiki-src-how">To refresh: ${esc(e.refresh.text)}</div>` : "") +
    msg +
    "</li>"
  );
}

/** One wiki's sources as a list. */
export function syncListHtml(body: SourcesBody, view: SyncView): string {
  return `<ul class="wiki-src-list" data-src-wiki="${esc(body.wiki)}">${body.entries.map((e) => rowHtml(e, view)).join("")}</ul>`;
}

/** The Sync tab's panel. */
export function syncTabHtml(body: SourcesBody | null, view: SyncView, failed: boolean, now: number): string {
  const head =
    '<div class="wiki-wn-head"><span class="wiki-wn-title">Sources</span>' +
    (body ? `<span class="wiki-wm-age">read ${esc(agoText(now - body.now))}</span>` : "") +
    '<button type="button" class="wiki-wn-refresh" id="wikiSourcesReload" title="Read the sources again">↻</button></div>';
  const intro = '<p class="wiki-src-intro">Every source this card is built from, when it last ran well, and how to refresh it. A source not set up on this machine is off and does not colour the pill.</p>';
  if (!body) {
    const msg = failed ? "Couldn’t read the sources." : "Reading the sources…";
    return head + `<div class="wiki-wm-empty">${msg}</div>`;
  }
  return head + intro + syncListHtml(body, view);
}

/** The words for a Run now answer that is not a plain start. */
export function sourceRunText(status: number, body: Record<string, unknown>): { text: string; tone: "info" | "warn" } {
  const err = typeof body.error === "string" ? body.error : "";
  if (status === 202) return body.joined === true ? { text: "A run for this wiki was already going: joined it.", tone: "info" } : { text: "Started. The run takes a few minutes; this row updates when it ends.", tone: "info" };
  if (status === 429) {
    const ms = typeof body.retryAfterMs === "number" ? body.retryAfterMs : null;
    return { text: `A run started less than 10 minutes ago${ms !== null ? `: try again in ${Math.max(1, Math.ceil(ms / 60_000))} min` : ""}.`, tone: "warn" };
  }
  if (status === 409) {
    const running = body.running as { wiki?: unknown } | undefined;
    return { text: typeof running?.wiki === "string" ? `A run for ${running.wiki} is in flight: try again when it ends.` : err || "Another run is in flight.", tone: "warn" };
  }
  if (status === 403) return { text: body.readonly === true ? `Read-only here: ${err}` : body.off === true ? `Off here: ${err}` : err || "Refused here.", tone: "warn" };
  return { text: `Run now failed${err ? `: ${err}` : ` (HTTP ${status})`}.`, tone: "warn" };
}
