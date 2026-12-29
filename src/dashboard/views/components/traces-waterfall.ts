/** Traces waterfall — span visualization with bar chart and detail panel.
 *  The script side lives in `traces-waterfall-browser.ts` (canonical TS)
 *  bundled via `tracesWaterfallClientScript()`. */
import { SECTION_TITLE } from "../shared-styles.ts";

export { tracesWaterfallClientScript } from "./traces-waterfall-client.ts";

export function tracesWaterfallStyles(): string {
  return `
    /* Waterfall */
    .waterfall-container {
      display: none;
      padding: 16px 24px;
      background: var(--bg-panel);
      border: 1px solid var(--border-primary);
      border-radius: 8px;
      margin: 8px 0 16px;
    }
    .waterfall-container.visible { display: block; }
    /* When docked under a clicked row (see traces-waterfall-browser.ts) the
       panel lives inside a full-width <td>. Strip the trace-table cell
       defaults so it lays out the same as it does at the top of the page. */
    .trace-table td.waterfall-host-cell {
      padding: 0;
      border-bottom: none;
      white-space: normal;
    }
    #waterfallHostRow,
    #waterfallHostRow:hover { background: transparent; cursor: default; }
    .waterfall-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 16px;
    }
    .waterfall-header h3 { ${SECTION_TITLE} }
    .waterfall-close {
      background: none;
      border: none;
      color: var(--text-dim);
      cursor: pointer;
      font-size: 18px;
      padding: 4px;
    }
    .waterfall-close:hover { color: var(--text-primary); }

    .waterfall {
      position: relative;
      min-height: 40px;
    }
    .waterfall-row {
      cursor: pointer;
      display: grid;
      grid-template-columns: 300px 1fr;
      align-items: center;
      height: 28px;
      gap: 12px;
    }
    .waterfall-label {
      font-size: 12px;
      color: var(--text-soft);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    /* Collapse-toggle chevron on parent rows that have synthesized stage
       children (search trace stages). The spacer variant keeps non-collapsible
       rows aligned with collapsible ones so the chip column stays straight. */
    .waterfall-toggle {
      display: inline-block;
      width: 16px;
      text-align: center;
      color: var(--text-soft);
      font-size: 14px;
      line-height: 16px;
      cursor: pointer;
      user-select: none;
      margin-right: 4px;
    }
    .waterfall-toggle:hover { color: var(--text-primary); }
    .waterfall-toggle-spacer { cursor: default; visibility: hidden; }
    /* Chip-rendered labels for tool spans with discoverable collections.
       Verb + first-collection + (+N) — color stable per collection name (HSL hash). */
    .wf-chip {
      display: inline-block;
      padding: 0 6px;
      margin-right: 4px;
      border-radius: 3px;
      font-size: 11px;
      line-height: 16px;
      vertical-align: middle;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      max-width: 120px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .wf-verb { font-weight: 600; }
    .wf-verb-search { background: color-mix(in srgb, var(--status-tool) 18%, transparent); color: var(--ink-tool); border: 1px solid color-mix(in srgb, var(--status-tool) 40%, transparent); }
    .wf-verb-get    { background: color-mix(in srgb, var(--status-info) 18%, transparent); color: var(--ink-info); border: 1px solid color-mix(in srgb, var(--status-info) 40%, transparent); }
    .wf-verb-list   { background: color-mix(in srgb, var(--status-cyan) 18%, transparent); color: var(--ink-cyan); border: 1px solid color-mix(in srgb, var(--status-cyan) 40%, transparent); }
    .wf-verb-read   { background: color-mix(in srgb, var(--status-cyan) 14%, transparent); color: var(--ink-cyan); border: 1px solid color-mix(in srgb, var(--status-cyan) 35%, transparent); }
    .wf-verb-symbol { background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--ink-accent); border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent); }
    .wf-verb-analyze { background: color-mix(in srgb, var(--status-magenta) 18%, transparent); color: var(--ink-magenta); border: 1px solid color-mix(in srgb, var(--status-magenta) 40%, transparent); }
    .wf-verb-other  { background: color-mix(in srgb, white 6%, transparent); color: var(--text-soft); border: 1px solid color-mix(in srgb, white 12%, transparent); }
    /* Generic extra chip — used for ids, path tails, and patterns alongside
       a repo/kind chip so the row carries the most distinguishing info. */
    .wf-chip.wf-extra {
      background: color-mix(in srgb, white 5%, transparent);
      color: var(--text-soft);
      border: 1px solid color-mix(in srgb, white 10%, transparent);
      max-width: 200px;
    }
    .wf-chip.wf-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .wf-coll-more {
      background: color-mix(in srgb, white 5%, transparent);
      color: var(--text-dim);
      border: 1px solid color-mix(in srgb, white 10%, transparent);
    }
    /* Counts chip — kept/fetched candidate count for search tool spans. The
       low-conf variant flips to the warning palette so a "you got nothing
       useful" search is visible without expanding the trace panel. */
    .wf-chip.wf-counts {
      background: color-mix(in srgb, white 6%, transparent);
      color: var(--text-soft);
      border: 1px solid color-mix(in srgb, white 12%, transparent);
      font-variant-numeric: tabular-nums;
    }
    .wf-chip.wf-counts.wf-low-conf {
      background: color-mix(in srgb, var(--status-warning) 14%, transparent);
      color: var(--ink-warning);
      border-color: color-mix(in srgb, var(--status-warning) 35%, transparent);
    }
    /* "0 hits" chip — the search returned nothing usable to the model, even if
       the pipeline kept candidates. Replaces the kept/fetched count in that case. */
    .wf-chip.wf-no-hits {
      background: color-mix(in srgb, var(--status-error) 14%, transparent);
      color: var(--ink-error);
      border: 1px solid color-mix(in srgb, var(--status-error) 35%, transparent);
      font-weight: 600;
    }
    /* Rescue chip — Huginn's Path-D corrective-rescue logic fired and merged a
       broader/narrower re-query into the result the model saw. Distinct from
       low-conf (warning palette): rescue is the *recovery*, not the problem. */
    .wf-chip.wf-rescue {
      background: color-mix(in srgb, var(--status-info) 14%, transparent);
      color: var(--ink-info);
      border: 1px solid color-mix(in srgb, var(--status-info) 35%, transparent);
      font-weight: 600;
      font-variant-numeric: tabular-nums;
    }
    .waterfall-bar-container {
      position: relative;
      margin-right: 56px; /* the time to the right of a bar that ends here */
      height: 16px;
      background: color-mix(in srgb, white 3%, transparent);
      border-radius: 3px;
    }
    .waterfall-bar {
      position: absolute;
      height: 100%;
      border-radius: 3px;
      min-width: 2px;
      cursor: pointer;
    }
    .waterfall-bar.kind-root { background: var(--accent); }
    .waterfall-bar.kind-span { background: var(--status-cyan); }
    .waterfall-bar.kind-tool { background: var(--status-tool); }
    .waterfall-bar.kind-event { background: var(--status-warning); width: 3px !important; }
    .waterfall-bar.status-error { background: var(--status-error); }
    /* The ground alone, for the step's time stands in the bar; after the kinds, whose ground would take it away. */
    .waterfall-bar:hover { background-image: linear-gradient(color-mix(in srgb, var(--bg-panel) 20%, transparent) 0 100%); }
    .waterfall-duration {
      position: absolute;
      right: -60px;
      top: 0;
      font-size: 11px;
      color: var(--text-dim);
      line-height: 16px;
      width: 55px;
    }
    /* What a tool was asked: after the time, before the bar where more room is, or under a bar that leaves too little on both sides. */
    .waterfall-input {
      position: absolute;
      left: calc(var(--end) + 65px);
      top: 0;
      font-size: 11px;
      color: var(--text-faint);
      line-height: 16px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: min(300px, calc(100% - var(--end) - 9px));
    }
    .waterfall-input.before {
      left: auto;
      right: calc(100% - var(--start) + 8px);
      max-width: min(300px, calc(var(--start) - 8px));
    }
    .waterfall-input.under { left: 0; top: 17px; max-width: 100%; }
    .waterfall-row:has(.under) { height: auto; padding: 6px 0 22px; }
    .waterfall-row.open { background: var(--bg-hover); }
    .waterfall-row.open .waterfall-input { color: var(--text-dim); }
    .waterfall-row, .span-details { scroll-margin: 8px; }
    @media (max-width: 700px) {
      /* A step's name is a line of its own, its bar under it, and what it was asked under that. */
      .waterfall-container { padding: 14px 12px; }
      .waterfall-row { grid-template-columns: minmax(0, 1fr); height: auto; gap: 3px; padding: 5px 0; }
      .waterfall-row:has(.waterfall-input) { padding: 5px 0 21px; }
      .waterfall-bar-container { height: 12px; }
      .waterfall-duration, .waterfall-input { font-size: 11px; line-height: 12px; }
      .waterfall-input, .waterfall-input:is(.before, .under) { left: 0; right: auto; top: 15px; max-width: calc(100% + 56px); }
    }

    /* Span Details — inline panel below the waterfall on narrow viewports.
       Promoted to a fixed right-side drawer at ≥1200px (see media query below). */
    .span-details {
      position: relative;
      margin-top: 16px;
      background: var(--bg-page);
      border: 1px solid var(--border-primary);
      border-radius: 6px;
      padding: 12px;
      font-size: 12px;
      display: none;
    }
    .span-details.visible { display: block; }
    .span-details h4 { color: var(--accent-light); margin-bottom: 8px; font-size: 13px; padding-right: 32px; }
    .span-details pre {
      background: var(--bg-panel);
      padding: 10px;
      border-radius: 4px;
      overflow-x: auto;
      color: var(--text-tertiary);
      font-size: 11px;
      line-height: 1.5;
    }
    .span-details-close {
      position: absolute;
      top: 8px;
      right: 10px;
      background: none;
      border: none;
      color: var(--text-dim);
      cursor: pointer;
      font-size: 20px;
      line-height: 1;
      padding: 4px 8px;
      border-radius: 4px;
    }
    .span-details-close:hover { color: var(--text-primary); background: color-mix(in srgb, white 5%, transparent); }

    @media (min-width: 1200px) {
      .span-details {
        position: fixed;
        top: 0;
        right: 0;
        bottom: 0;
        width: clamp(560px, 55vw, 920px);
        margin: 0;
        z-index: 50;
        border-radius: 0;
        border: none;
        border-left: 1px solid var(--border-primary);
        padding: 20px 20px 24px;
        overflow-y: auto;
        background: var(--bg-page);
        box-shadow: -8px 0 24px rgba(0,0,0,0.35);
      }
      /* Title can be long inside a narrow drawer column; let it shrink hard
         and rely on the cell's title attribute for the full string. */
      .span-details .stt-cands td.stt-title { max-width: 220px; }
    }

    /* View Prompt button in waterfall header */
    .btn-view-prompt {
      background: color-mix(in srgb, var(--accent) 15%, transparent);
      border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent);
      color: var(--ink-accent);
      padding: 4px 12px;
      border-radius: 6px;
      font-size: 12px;
      cursor: pointer;
      transition: all 0.2s;
      margin-right: 8px;
    }
    .btn-view-prompt:hover { background: color-mix(in srgb, var(--accent) 20%, transparent); border-color: var(--accent); }
  `;
}

export function tracesWaterfallHtml(): string {
  return `
    <div class="waterfall-container" id="waterfallContainer">
      <div class="waterfall-header">
        <h3 id="waterfallTitle">Trace Details</h3>
        <div>
          <button class="btn-view-prompt" id="btnViewPrompt" onclick="openPromptModal()">View Prompt</button>
          <button class="waterfall-close" onclick="closeWaterfall()">&times;</button>
        </div>
      </div>
      <div class="waterfall" id="waterfall"></div>
      <div class="span-details" id="spanDetails">
        <button class="span-details-close" onclick="closeSpanDetails()" title="Close (Esc)" aria-label="Close span detail">&times;</button>
        <h4 id="spanDetailsTitle"></h4>
        <div id="spanDetailsJson"></div>
      </div>
    </div>`;
}

