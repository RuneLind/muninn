/** The ledger at the bottom of `/agents`: one row per job, one strip per watcher. Closed at first;
 *  opening it reads `/api/agents/ledger`. */
import { makeBundledClientScript } from "./bundle-browser-iife.ts";

export const agentsLedgerScript = makeBundledClientScript("agents-ledger-browser.ts", import.meta.dir);

export function agentsLedgerHtml(): string {
  return `
    <details class="lg" id="agLedger">
      <summary class="zone-title">Ledger <span class="zc">how often each job ran, failed and what it cost</span></summary>
      <div class="lg-card">
        <div class="lg-days" role="group" aria-label="Days to count">
          <button type="button" data-days="7" aria-pressed="false">7 days</button>
          <button type="button" data-days="14" aria-pressed="true">14 days</button>
        </div>
        <div id="agLedgerBody" tabindex="-1"></div>
        <p class="lg-notes">«Slept» is a run that failed because the machine slept. One from before
          muninn measured sleep counts as failed. Cost is what the runs reported: on a subscription it is no
          actual bill.</p>
      </div>
    </details>`;
}

export function agentsLedgerStyles(): string {
  return `
    .lg { margin-top: 22px; }
    .lg > summary { cursor: pointer; display: list-item; }
    .lg > summary .zc { margin-left: 6px; }
    #agLedgerBody { outline: none; } /* focusable for «Try again», whose button goes away */
    .lg-card { background: var(--bg-panel); border: 1px solid var(--border-primary); border-radius: 12px; padding: 12px 16px; }
    .lg-days { display: flex; gap: 6px; margin-bottom: 8px; }
    .lg-days button, .lg-again { font: inherit; font-size: 12px; color: var(--text-soft); background: none; border: 1px solid var(--border-secondary); border-radius: 6px; padding: 3px 10px; cursor: pointer; }
    .lg-days button[aria-pressed="true"] { color: var(--text-primary); border-color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, transparent); }
    .lg-notes, .lg-notes p { font-size: 12px; color: var(--text-muted); margin: 4px 0; }
    .lg-notes a { color: var(--accent-light); }
    .lg-scroll { overflow-x: auto; }
    .lg-table { width: 100%; border-collapse: collapse; font-size: 13px; color: var(--text-secondary); font-variant-numeric: tabular-nums; }
    .lg-table th, .lg-table td { text-align: left; vertical-align: top; padding: 8px 10px; white-space: nowrap; font-weight: 400; }
    .lg-table .num { text-align: right; }
    .lg-table thead th { font-size: 12px; color: var(--text-dim); border-bottom: 1px solid var(--border-primary); }
    .lg-table thead .num { padding-left: 7px; } /* these heads stand to the right: the room is for their letters, not for a wider table */
    .lg-table thead button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; }
    .lg-table thead [aria-sort] { color: var(--text-primary); }
    .lg-row > * { border-top: 1px solid var(--border-subtle); }
    .lg-job { color: var(--text-primary); }
    .lg-sub { font-size: 11px; color: var(--text-muted); }
    .lg-bad { color: var(--ink-error); font-weight: 600; }
    .lg-table .lg-strip td { padding-top: 0; white-space: normal; }
    .lg-cells { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 2px; }
    .lg-cell { display: inline-block; width: 7px; height: 16px; border-radius: 2px; box-sizing: border-box; background: color-mix(in srgb, var(--text-muted) 40%, transparent); }
    .lg-cells .lg-cell:hover, .lg-cells .lg-cell:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .lg-sent { background: var(--status-success); }
    .lg-held { background: var(--status-info); }
    .lg-empty { background: none; border: 1.5px solid var(--status-warning); }
    .lg-skipped { height: 5px; }
    .lg-step { background: var(--status-warning); }
    .lg-slept { background: none; border: 1.5px solid var(--text-disabled); height: 10px; }
    .lg-failed { background: var(--status-error); }
    .lg-unfinished { background: none; border: 1.5px dashed var(--status-info); }
    .lg-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-top: 6px; font-size: 11px; color: var(--text-muted); }
    .lg-legend .lg-cell { margin-right: 5px; vertical-align: -3px; }`;
}
