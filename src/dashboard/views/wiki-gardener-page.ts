import { SHARED_STYLES, renderNav } from "./shared-styles.ts";
import { gardenerClientScript } from "./components/wiki-gardener-client.ts";
import { escHtml, escAttr, escJsonScript } from "./components/escape.ts";
import { agentPresenceStyles, agentPresenceHtml, agentPresenceScript } from "./components/agent-presence.ts";
import { wikiReadonlyStyles } from "./components/wiki-readonly-client.ts";
import { isWikiReadonly } from "../../wiki/readonly.ts";
import { compactPartsHiddenCss } from "../../format/component-styles.ts";

/**
 * /wiki/gardener — the wiki-gardener review gate.
 *
 * Lists a bot's drafted page proposals with a rendered markdown preview, a
 * current-file→draft diff (update mode), the source summaries each drew from, and
 * Approve / Reject buttons. Approve runs the apply step (muninn's first wiki
 * write); reject skips the topic on future runs. The client is a bundled TS
 * entrypoint (`components/wiki-gardener-browser.ts`), same pattern as /wiki.
 *
 * `?bot=<name>` selects which bot's proposals to review, mirroring the /wiki
 * reader; the canonical bot is injected as `window.__WIKI_BOT__` so the client's
 * `?bot=` fetches and the picker agree.
 */
export async function renderWikiGardenerPage(opts?: {
  wikiBots?: string[];
  selected?: string;
  envOverride?: boolean;
  /** True when `?wiki=` names a real but non-bot (extra) wiki — the gardener has
   *  no proposals for it, so render a clean "unavailable" state, not an error. */
  notBotWiki?: boolean;
}): Promise<string> {
  const clientScript = await gardenerClientScript();
  const wikiBots = opts?.wikiBots ?? [];
  const selected = opts?.selected ?? "";
  const envOverride = opts?.envOverride ?? false;
  const notBotWiki = opts?.notBotWiki ?? false;
  // Server-resolved once per render — the client mirrors it via
  // `window.__WIKI_READONLY__` (it cannot read the process env).
  const readonly = isWikiReadonly();
  // A non-bot wiki matches no bot option — render its raw name as a disabled,
  // selected placeholder so the picker agrees with the "unavailable" body. Show
  // the picker for any non-empty bot registry so there's always a way back.
  const placeholder = notBotWiki && !!selected && !envOverride;
  const wikiSelector =
    wikiBots.length >= 1
      ? `<select id="wikiBot" class="wiki-sort" aria-label="Wiki">` +
        (envOverride ? `<option value="" selected disabled>env override</option>` : "") +
        (placeholder ? `<option value="" selected disabled>${escHtml(selected)}</option>` : "") +
        wikiBots
          .map(
            (b) =>
              `<option value="${escAttr(b)}"${!envOverride && !placeholder && b === selected ? " selected" : ""}>${escHtml(b)}</option>`,
          )
          .join("") +
        `</select>`
      : "";
  const gardListInit = notBotWiki
    ? `<div class="gard-empty"><strong>${escHtml(selected)}</strong> has no backing search collections to cluster — the gardener needs a bot wiki or a collection-backed standalone wiki. Pick another wiki above.</div>`
    : `<div class="gard-empty">Loading proposals…</div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <title>Wiki Gardener — Muninn</title>
  <style>
    ${SHARED_STYLES}
    ${agentPresenceStyles()}

    .gard-wrap { max-width: 980px; margin: 0 auto; padding: 20px 24px 60px; }
    .gard-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 8px; }
    .gard-head h1 { font-size: 20px; color: var(--text-primary); }
    .gard-head a { font-size: 12.5px; color: var(--status-info); text-decoration: none; }
    .gard-head a:hover { text-decoration: underline; }
    .gard-sub { font-size: 12.5px; color: var(--text-muted); margin-bottom: 18px; }
    .wiki-sort { background: var(--bg-inset); border: 1px solid var(--border-secondary); border-radius: 6px; color: var(--text-tertiary); font-size: 12px; font-family: inherit; padding: 4px 6px; }

    /* Ingest backlog strip (report-only "queued up" counter) */
    .gard-backlog {
      display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 12px;
      padding: 11px 15px; margin-bottom: 16px;
      background: var(--bg-panel); border: 1px solid var(--border-primary); border-radius: 10px;
      font-size: 13px; color: var(--text-secondary);
    }
    .gard-backlog .bk-label { color: var(--text-muted); }
    .gard-backlog .bk-sentence { color: var(--text-secondary); }
    .gard-backlog .bk-strong { font-weight: 700; color: var(--text-primary); font-variant-numeric: tabular-nums; }
    .gard-backlog .bk-n { font-weight: 600; color: var(--accent-light); font-variant-numeric: tabular-nums; }
    .gard-backlog .bk-sep { color: var(--text-dim); }
    .gard-backlog .bk-err { color: var(--status-magenta); font-size: 12px; }
    .gard-backlog .bk-run-note { color: var(--text-muted); font-size: 12px; }
    .gard-backlog .bk-note { color: var(--text-muted); font-size: 12px; }
    /* Collapsed all-time accounting — its own de-emphasized row below the strip. */
    .gard-backlog .bk-tail { flex-basis: 100%; font-size: 12px; color: var(--text-muted); }
    .gard-backlog .bk-tail summary { cursor: pointer; }
    .gard-backlog .bk-tail summary::marker { color: var(--text-dim); }
    .gard-backlog .bk-tail .bk-strong { font-weight: 600; color: var(--text-muted); }
    .gard-backlog .bk-tail .bk-n { color: var(--text-muted); }
    .gard-backlog .bk-tail-body { display: inline-block; margin-left: 18px; margin-top: 3px; }
    /* "how this works" glossary — the strip's foot; long-form home for the tooltips. */
    .gard-backlog .bk-glossary { flex-basis: 100%; font-size: 12px; color: var(--text-muted); }
    .gard-backlog .bk-glossary summary { cursor: pointer; }
    .gard-backlog .bk-glossary summary::marker { color: var(--text-dim); }
    .gard-backlog .bk-glossary-body { margin-left: 18px; margin-top: 4px; max-width: 78ch; }
    .gard-backlog .bk-gloss-item { margin-bottom: 4px; line-height: 1.5; }
    .gard-backlog .bk-gloss-item b { color: var(--text-secondary); font-weight: 600; }
    .gard-backlog .bk-warn { color: var(--status-warning, #d0a000); font-size: 12px; font-weight: 600; }
    .gard-backlog .bk-control { display: inline-flex; align-items: center; gap: 8px; }
    /* Primary run button — deliberately reads as a button, not inline stat text. */
    .gard-backlog .gard-btn.bk-run {
      background: var(--accent); border: 1px solid var(--accent); color: var(--on-accent);
      font-size: 13px; font-weight: 600; padding: 7px 16px; border-radius: 7px;
      font-family: inherit; cursor: pointer;
    }
    .gard-backlog .gard-btn.bk-run:hover:not(:disabled) { background: var(--accent-light); border-color: var(--accent-light); }
    .gard-backlog .gard-btn.bk-run:disabled { opacity: 0.55; cursor: default; }
    .gard-backlog .gard-btn.bk-reset {
      background: transparent; border: 1px solid var(--border-secondary); color: var(--text-muted);
      font-size: 12px; padding: 4px 12px; border-radius: 7px; font-family: inherit; cursor: pointer;
    }
    .gard-backlog .gard-btn.bk-reset:hover { border-color: var(--accent); color: var(--text-primary); }
    /* Inline "Run gardener now" on the fresh segment — compact accent-outlined so it
       reads as an affordance without dominating the sentence. */
    .gard-backlog .gard-btn.bk-run-watcher {
      background: transparent; border: 1px solid var(--accent); color: var(--accent-light);
      font-size: 12px; font-weight: 600; padding: 4px 12px; border-radius: 7px;
      font-family: inherit; cursor: pointer;
    }
    .gard-backlog .gard-btn.bk-run-watcher:hover:not(:disabled) { background: var(--accent); color: var(--on-accent); }
    .gard-backlog .gard-btn.bk-run-watcher:disabled { opacity: 0.55; cursor: default; }
    .gard-backlog .bk-queued { color: var(--accent-light); font-size: 12px; font-weight: 600; }
    /* Informational run-suggestion meter — a tiny progress bar toward a suggested run.
       Not a button: it sets expectations, the "Run gardener now" affordance is the CTA. */
    .gard-backlog .bk-run-meter { display: inline-flex; align-items: center; gap: 6px; vertical-align: middle; }
    .gard-backlog .bk-meter {
      display: inline-block; width: 54px; height: 6px; border-radius: 3px;
      background: var(--bg-inset, var(--border-secondary)); overflow: hidden; vertical-align: middle;
    }
    .gard-backlog .bk-meter-fill { display: block; height: 100%; background: var(--text-dim); border-radius: 3px; }
    .gard-backlog .bk-meter-fill.bk-meter-full { background: var(--accent); }
    .gard-backlog .bk-meter-hit { color: var(--accent-light); font-weight: 600; }
    /* Inline informed-consent panel — full-width row below the strip, hidden until confirm. */
    .gard-backlog .bk-confirm {
      display: none; flex-basis: 100%; flex-direction: column; gap: 10px;
      margin-top: 4px; padding: 12px 14px;
      background: var(--bg-inset); border: 1px solid var(--border-primary); border-radius: 8px;
    }
    .gard-backlog .bk-confirm.open { display: flex; }
    .gard-backlog .bk-confirm-copy { color: var(--text-secondary); font-size: 13px; line-height: 1.5; }
    .gard-backlog .bk-confirm-copy strong { color: var(--text-primary); font-weight: 700; }
    .gard-backlog .bk-confirm-actions { display: flex; gap: 8px; }
    .gard-backlog .gard-btn.bk-start {
      background: var(--accent); border: 1px solid var(--accent); color: var(--on-accent);
      font-size: 13px; font-weight: 600; padding: 7px 16px; border-radius: 7px; font-family: inherit; cursor: pointer;
    }
    .gard-backlog .gard-btn.bk-start:hover { background: var(--accent-light); border-color: var(--accent-light); }
    .gard-backlog .gard-btn.bk-cancel {
      background: transparent; border: 1px solid var(--border-secondary); color: var(--text-muted);
      font-size: 13px; padding: 7px 16px; border-radius: 7px; font-family: inherit; cursor: pointer;
    }
    .gard-backlog .gard-btn.bk-cancel:hover { border-color: var(--accent); color: var(--text-primary); }
    /* Live-drain progress line (replaces the disabled "Running…" while a drain runs). */
    .gard-backlog .bk-progress { flex-wrap: wrap; gap: 6px 10px; }
    .gard-backlog .bk-progress-line { color: var(--text-secondary); font-size: 12.5px; font-variant-numeric: tabular-nums; }
    .gard-backlog .gard-btn.bk-cancel-run {
      background: transparent; border: 1px solid var(--border-secondary); color: var(--text-muted);
      font-size: 12px; padding: 4px 12px; border-radius: 7px; font-family: inherit; cursor: pointer;
    }
    .gard-backlog .gard-btn.bk-cancel-run:hover:not(:disabled) { border-color: var(--status-magenta); color: var(--text-primary); }
    .gard-backlog .gard-btn.bk-cancel-run:disabled { opacity: 0.55; cursor: default; }
    /* Interrupted-run recovery banner (PR 3) — full-width row above the strip. */
    .gard-backlog .bk-banner {
      flex-basis: 100%; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px;
      margin-bottom: 4px; padding: 9px 13px;
      background: color-mix(in srgb, var(--status-warning, #d0a000) 12%, transparent);
      border: 1px solid color-mix(in srgb, var(--status-warning, #d0a000) 45%, transparent);
      border-radius: 8px;
    }
    .gard-backlog .bk-banner-msg { color: var(--text-secondary); font-size: 12.5px; }
    .gard-backlog .bk-banner-actions { display: inline-flex; gap: 8px; }
    .gard-backlog .gard-btn.bk-recover {
      background: var(--accent); border: 1px solid var(--accent); color: var(--on-accent);
      font-size: 12px; font-weight: 600; padding: 4px 13px; border-radius: 7px; font-family: inherit; cursor: pointer;
    }
    .gard-backlog .gard-btn.bk-recover:hover { background: var(--accent-light); border-color: var(--accent-light); }
    .gard-backlog .gard-btn.bk-dismiss {
      background: transparent; border: 1px solid var(--border-secondary); color: var(--text-muted);
      font-size: 12px; padding: 4px 13px; border-radius: 7px; font-family: inherit; cursor: pointer;
    }
    .gard-backlog .gard-btn.bk-dismiss:hover { border-color: var(--accent); color: var(--text-primary); }
    /* Source-draft collection picker (which vertical the "Draft source pages" button drains). */
    .gard-backlog .bk-source-draft { gap: 6px; }
    .gard-backlog .bk-source-draft-select {
      background: var(--bg-inset); border: 1px solid var(--border-secondary); color: var(--text-secondary);
      font-size: 12px; padding: 4px 8px; border-radius: 7px; font-family: inherit; cursor: pointer;
    }
    .gard-backlog .bk-source-draft-select:hover { border-color: var(--accent); }

    /* Backlog inspector — every count in the strip is a toggle into one shared panel. */
    .gard-backlog .bk-toggle {
      background: none; border: none; padding: 0; margin: 0; font: inherit; color: inherit;
      cursor: pointer; border-bottom: 1px dashed var(--border-secondary);
    }
    .gard-backlog .bk-toggle:hover { border-bottom-color: var(--accent); }
    .gard-backlog .bk-toggle-on { border-bottom: 1px solid var(--accent); }
    /* A fully-covered (0 queued) tail row — the same count, but not a toggle. */
    .gard-backlog .bk-tail-item { color: var(--text-muted); }
    .gard-backlog .bk-inspector {
      flex-basis: 100%; margin-top: 4px; padding: 10px 12px;
      background: var(--bg-inset); border: 1px solid var(--border-secondary); border-radius: 8px;
    }
    .gard-backlog .bk-inspector-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 8px; }
    .gard-backlog .bk-inspector-filters { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .gard-backlog .bk-filter {
      padding: 3px 9px; border-radius: 999px; border: 1px solid var(--border-secondary);
      background: transparent; color: var(--text-muted); font-size: 11.5px; font-family: inherit; cursor: pointer;
    }
    .gard-backlog .bk-filter:hover { color: var(--text-primary); border-color: var(--accent); }
    .gard-backlog .bk-filter-on { background: color-mix(in srgb, var(--accent) 18%, transparent); border-color: var(--accent); color: var(--accent-light); }
    .gard-backlog .bk-inspector-select {
      background: var(--bg-panel); border: 1px solid var(--border-secondary); color: var(--text-secondary);
      font-size: 11.5px; padding: 3px 7px; border-radius: 7px; font-family: inherit; cursor: pointer;
    }
    .gard-backlog .bk-inspector-close {
      background: none; border: none; color: var(--text-dim); font-size: 13px; cursor: pointer; padding: 2px 4px;
    }
    .gard-backlog .bk-inspector-close:hover { color: var(--text-primary); }
    .gard-backlog .bk-inspector-rows { max-height: 420px; overflow-y: auto; }
    /* The row's separator moved onto the wrapper so a doc's "why" line sits inside
       the same block as the row it explains. */
    .gard-backlog .bk-doc-row-wrap {
      padding: 4px 0; border-bottom: 1px solid var(--border-primary);
    }
    .gard-backlog .bk-doc-row-wrap:last-child { border-bottom: none; }
    .gard-backlog .bk-doc-row {
      display: flex; align-items: center; gap: 8px; font-size: 12px;
    }
    /* Why this doc has no page — the drafter's last recorded outcome. */
    .gard-backlog .bk-doc-why {
      margin: 3px 0 1px 0; padding-left: 10px; font-size: 11.5px; color: var(--text-muted);
      border-left: 2px solid var(--border-secondary); line-height: 1.5;
    }
    .gard-backlog .bk-doc-why b { color: var(--text-secondary); font-weight: 600; }
    .gard-backlog .bk-doc-why-warn { border-left-color: var(--status-warning); }
    .gard-backlog .bk-doc-why-link { color: var(--status-info); text-decoration: none; }
    .gard-backlog .bk-doc-why-link:hover { text-decoration: underline; }
    .gard-backlog .bk-doc-date { color: var(--text-dim); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .gard-backlog .bk-doc-badge {
      padding: 1px 7px; border-radius: 999px; border: 1px solid var(--border-secondary);
      color: var(--text-muted); font-size: 11px; white-space: nowrap;
    }
    .gard-backlog .bk-doc-title {
      color: var(--text-secondary); text-decoration: none; overflow: hidden;
      text-overflow: ellipsis; white-space: nowrap; flex: 1 1 auto; min-width: 0;
    }
    .gard-backlog .bk-doc-title:hover { color: var(--text-primary); text-decoration: underline; }
    .gard-backlog .bk-doc-chip {
      padding: 1px 7px; border-radius: 999px; font-size: 10.5px; white-space: nowrap;
      background: color-mix(in srgb, var(--text-disabled) 16%, transparent); color: var(--text-muted);
    }
    .gard-backlog .bk-doc-fresh { background: color-mix(in srgb, var(--accent) 20%, transparent); color: var(--accent-light); }
    .gard-backlog .bk-doc-drainable { background: color-mix(in srgb, var(--status-info) 20%, transparent); color: var(--status-info); }
    .gard-backlog .bk-doc-open { color: var(--status-info); text-decoration: none; font-size: 11.5px; white-space: nowrap; }
    .gard-backlog .bk-doc-open:hover { text-decoration: underline; }
    .gard-backlog .bk-inspector-note { color: var(--text-muted); font-size: 12px; padding: 6px 0; }
    /* Sticky prune notice — survives the refetch every prune verb triggers. */
    .gard-backlog .bk-inspector-notice {
      font-size: 12px; padding: 6px 9px; margin: 6px 0; border-radius: 6px;
      border-left: 3px solid var(--border-secondary);
    }
    .gard-backlog .bk-inspector-notice.bk-err {
      color: var(--status-error); border-left-color: var(--status-error);
      background: color-mix(in srgb, var(--status-error) 10%, transparent);
    }
    .gard-backlog .bk-inspector-notice.bk-warn {
      color: var(--text-primary); border-left-color: var(--status-warning);
      background: color-mix(in srgb, var(--status-warning) 12%, transparent);
    }
    .gard-backlog .bk-inspector-notice.bk-info {
      color: var(--text-secondary); border-left-color: var(--status-info);
      background: color-mix(in srgb, var(--status-info) 10%, transparent);
    }
    .gard-backlog .bk-inspector-foot { display: flex; align-items: center; gap: 10px; margin-top: 8px; }
    .gard-backlog .gard-btn.bk-inspector-more {
      background: transparent; border: 1px solid var(--border-secondary); color: var(--text-secondary);
    }
    .gard-backlog .gard-btn.bk-inspector-more:hover { border-color: var(--accent); color: var(--text-primary); }
    /* Prune verbs (PR 2): the dismissed bucket chip + the per-row action buttons. */
    .gard-backlog .bk-doc-dismissed { background: color-mix(in srgb, var(--text-disabled) 16%, transparent); color: var(--text-muted); text-decoration: line-through; }
    .gard-backlog .bk-doc-actions { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
    .gard-backlog .bk-doc-btn {
      padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border-secondary);
      background: transparent; color: var(--text-muted); font-size: 11px; font-family: inherit; cursor: pointer;
    }
    .gard-backlog .bk-doc-btn:hover { color: var(--text-primary); border-color: var(--accent); }
    .gard-backlog .bk-doc-btn.bk-doc-danger:hover { color: var(--status-error); border-color: var(--status-error); }
    .gard-backlog .bk-doc-removing { color: var(--text-dim); font-size: 11px; font-style: italic; white-space: nowrap; }
    .gard-backlog .gard-btn.bk-inspector-bulk, .gard-backlog .gard-btn.bk-reset-dismissed {
      background: transparent; border: 1px solid var(--border-secondary); color: var(--text-secondary);
    }
    .gard-backlog .gard-btn.bk-inspector-bulk:hover, .gard-backlog .gard-btn.bk-reset-dismissed:hover {
      border-color: var(--accent); color: var(--text-primary);
    }

    .gard-filter-row { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 16px; }
    .gard-filter {
      padding: 4px 11px; border-radius: 999px; border: 1px solid var(--border-secondary);
      background: transparent; color: var(--text-muted); font-size: 12px; font-family: inherit; cursor: pointer;
    }
    .gard-filter:hover { color: var(--text-primary); border-color: var(--accent); }
    .gard-filter.active { background: color-mix(in srgb, var(--accent) 18%, transparent); border-color: var(--accent); color: var(--accent-light); }

    .gard-card {
      background: var(--bg-panel); border: 1px solid var(--border-primary); border-radius: 10px;
      margin-bottom: 16px; overflow: hidden;
    }
    .gard-card-head { padding: 14px 18px; border-bottom: 1px solid var(--border-primary); }
    .gard-title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 6px; }
    .gard-title { font-size: 15.5px; color: var(--text-primary); font-weight: 600; }
    .gard-path { font-size: 11.5px; color: var(--text-dim); font-family: var(--font-mono, monospace); }
    .gard-meta-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 11.5px; color: var(--text-muted); }

    .gard-badge { font-size: 10.5px; padding: 2px 8px; border-radius: 999px; text-transform: uppercase; letter-spacing: 0.4px; font-weight: 600; }
    .badge-concept { background: var(--tint-purple); color: var(--accent-light); }
    .badge-entity { background: var(--tint-cyan); color: var(--status-cyan); }
    .badge-source { background: var(--tint-warning); color: var(--status-warning); }
    .badge-lint { background: var(--tint-cyan); color: var(--status-cyan); }
    /* Outlined, in the accent: the warning fill is the stale status chip's, and a kind tag is not a status. */
    .badge-stale-check { background: transparent; color: var(--accent-light); box-shadow: inset 0 0 0 1px var(--accent); }
    .gard-filter-sep { width: 1px; align-self: stretch; background: var(--border-secondary); margin: 2px 6px; }
    .badge-group { background: var(--tint-neutral); color: var(--text-muted); }
    .badge-create { background: var(--tint-success); color: var(--status-success); }
    .badge-update { background: var(--tint-info); color: var(--status-info); }
    .chip-draft { background: var(--tint-neutral); color: var(--text-muted); }
    .chip-approved { background: var(--tint-info); color: var(--status-info); }
    .chip-applied { background: var(--tint-success); color: var(--status-success); }
    .chip-rejected { background: var(--tint-neutral); color: var(--text-dim); }
    .chip-stale { background: var(--tint-warning, var(--tint-neutral)); color: var(--status-warning, var(--text-muted)); }
    .chip-error { background: var(--tint-magenta); color: var(--status-magenta); }
    .chip-unresolved { background: color-mix(in srgb, var(--status-warning, #d0a000) 16%, transparent); color: var(--status-warning, #d0a000); text-transform: none; letter-spacing: 0; cursor: help; }
    .chip-delinked { background: var(--tint-neutral); color: var(--text-muted); text-transform: none; letter-spacing: 0; cursor: help; }

    .gard-body { padding: 14px 18px; }
    .gard-section-label { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.5px; color: var(--text-faint); margin: 4px 0 8px; }
    .gard-rationale { font-size: 12.5px; color: var(--text-secondary); font-style: italic; margin-bottom: 14px; }
    .gard-stale-note {
      font-size: 12.5px; color: var(--text-muted); background: var(--bg-surface);
      border: 1px solid var(--border-secondary); border-radius: 8px; padding: 10px 12px; margin-bottom: 12px;
    }

    .gard-sources { list-style: none; margin: 0 0 14px; padding: 0; }
    .gard-sources li { font-size: 12.5px; margin: 3px 0; }
    .gard-sources a { color: var(--status-info); text-decoration: none; }
    .gard-sources a:hover { text-decoration: underline; }
    .gard-src-coll { color: var(--text-faint); font-size: 11px; }

    /* Wiring-on-approve preview */
    .gard-wiring { list-style: none; margin: 0 0 14px; padding: 0; }
    .gard-wiring li { font-size: 12.5px; margin: 3px 0; color: var(--text-secondary); }
    .gard-wiring .gw-k { color: var(--text-faint); margin-right: 4px; }
    .gard-wiring code { font-size: 11.5px; background: var(--bg-inset); padding: 1px 4px; border-radius: 4px; word-break: break-word; }

    /* Toggle sections */
    .gard-toggle {
      background: none; border: 1px solid var(--border-secondary); border-radius: 6px;
      color: var(--text-muted); font-size: 11.5px; font-family: inherit; padding: 4px 10px; cursor: pointer; margin-right: 8px;
    }
    .gard-toggle:hover { color: var(--text-primary); border-color: var(--accent); }
    .gard-collapsible { display: none; margin-top: 12px; }
    .gard-collapsible.open { display: block; }

    /* Diff */
    .gard-diff { background: var(--bg-inset); border-radius: 8px; padding: 10px 12px; overflow-x: auto; font-family: var(--font-mono, monospace); font-size: 12px; line-height: 1.5; }
    .gard-diff .d-add { color: var(--status-success); background: color-mix(in srgb, var(--status-success) 12%, transparent); display: block; white-space: pre-wrap; }
    .gard-diff .d-del { color: var(--status-magenta); background: color-mix(in srgb, var(--status-magenta) 12%, transparent); display: block; white-space: pre-wrap; }
    .gard-diff .d-ctx { color: var(--text-dim); display: block; white-space: pre-wrap; }
    /* A lint group's per-page diff. The path label is what makes a stack of
       near-identical frontmatter diffs readable at all. */
    .gard-group-diff { margin-bottom: 12px; }
    .gard-group-diff-path {
      font-family: var(--font-mono, monospace); font-size: 11.5px; color: var(--text-muted);
      margin-bottom: 4px;
    }
    /* Per-row status inside a group card — the half-applied group's only way of
       saying WHICH member landed. */
    .gard-group-diff-status { font-family: inherit; color: var(--text-dim); }

    /* Preview (mirrors the /wiki article styling, scoped) */
    /* The preview is a reader-path render without the lens CSS. */
    ${compactPartsHiddenCss(".gard-preview")}
    .gard-preview { border: 1px solid var(--border-secondary); border-radius: 8px; padding: 16px 20px; background: var(--bg-surface); font-size: 13.5px; line-height: 1.6; color: var(--text-secondary); }
    .gard-preview h1, .gard-preview h2, .gard-preview h3, .gard-preview h4 { color: var(--text-primary); margin: 16px 0 7px; }
    .gard-preview h1 { font-size: 19px; }
    .gard-preview h2 { font-size: 16px; }
    .gard-preview h3 { font-size: 14px; }
    .gard-preview p { margin: 7px 0; }
    .gard-preview ul, .gard-preview ol { margin: 7px 0 7px 22px; }
    .gard-preview li { margin: 2px 0; }
    .gard-preview code { background: var(--bg-inset); padding: 1px 5px; border-radius: 4px; font-size: 12px; }
    .gard-preview pre { background: var(--bg-inset); padding: 12px; border-radius: 8px; overflow-x: auto; }
    .gard-preview blockquote { border-left: 3px solid var(--border-secondary); padding: 6px 12px; margin: 10px 0; color: var(--text-muted); }
    .gard-preview a { color: var(--status-info); }
    .gard-preview .wiki-link { color: var(--accent-light); text-decoration: none; border-bottom: 1px solid color-mix(in srgb, var(--accent) 40%, transparent); }
    .gard-preview .wiki-link-missing { color: var(--text-muted); border-bottom: 1px dashed var(--text-disabled); }

    /* The shelf (wiki-gardener-shelf.ts) */
    .gard-shelf:not(:empty) { margin-bottom: 24px; }
    .shelf-status { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .shelf-head { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: baseline; }
    .shelf-head h2 { font-size: 15px; font-weight: 600; color: var(--text-primary); margin: 0; }
    .shelf-count, .shelf-sub, .shelf-meta { font-size: 12.5px; color: var(--text-soft); }
    .shelf-sub { margin: 4px 0 10px; }
    .shelf-list { list-style: none; margin: 0 0 10px; padding: 0; border: 1px solid var(--border-primary); border-radius: 10px; background: var(--bg-panel); }
    .shelf-row { padding: 10px 16px; border-top: 1px solid var(--border-primary); overflow-wrap: anywhere; }
    .shelf-row:first-child { border-top: 0; }
    .shelf-line { display: flex; gap: 12px; align-items: center; justify-content: space-between; }
    .shelf-title { font-size: 13.5px; color: var(--text-primary); text-decoration: none; }
    a.shelf-title:hover { text-decoration: underline; }
    .shelf-row.undone .shelf-title { color: var(--text-soft); text-decoration: line-through; }
    .shelf-meta a { color: var(--status-info); text-decoration: none; }
    .shelf-meta a:hover { text-decoration: underline; }
    .shelf-note { font-size: 12.5px; color: var(--text-soft); margin-top: 4px; }
    .shelf-note.warn { color: var(--text-primary); border-left: 3px solid var(--status-warning, #d0a000); padding-left: 8px; }
    .gard-btn.shelf-undo { flex: none; padding: 4px 12px; background: transparent; border-color: var(--border-secondary); color: var(--text-secondary); }
    .gard-btn.shelf-undo[aria-disabled] { opacity: 0.55; cursor: default; }
    .gard-btn.shelf-undo:hover:not([aria-disabled]) { border-color: var(--status-magenta); color: var(--status-magenta); }
    .shelf-confirm { margin-top: 8px; padding: 10px 12px; border: 1px solid var(--border-secondary); border-radius: 8px; font-size: 12.5px; color: var(--text-primary); }
    .shelf-confirm p { margin: 0 0 8px; }
    .shelf-confirm ul { margin: 0 0 8px; padding-left: 20px; }
    .gard-btn.shelf-remove { background: transparent; border-color: var(--status-magenta); color: var(--status-magenta); }

    /* Batch section headers (wiki-gardener-batch.ts) */
    .gard-batch-head { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; margin: 22px 0 10px; padding-bottom: 8px; border-bottom: 1px solid var(--border-primary); }
    .gard-batch-head:first-child { margin-top: 0; }
    .gard-batch-label { font-size: 15px; font-weight: 600; color: var(--text-primary); }
    .gard-batch-count { font-size: 12.5px; color: var(--text-soft); }
    .gard-batch-actions { display: flex; gap: 8px; margin-left: auto; }
    .gard-batch-note { flex-basis: 100%; font-size: 12.5px; color: var(--text-soft); }
    .gard-batch-stop { background: transparent; border-color: var(--border-secondary); color: var(--text-secondary); }

    /* Actions */
    .gard-actions { display: flex; gap: 10px; align-items: center; padding: 12px 18px; border-top: 1px solid var(--border-primary); }
    .gard-btn { font-size: 13px; font-family: inherit; padding: 7px 16px; border-radius: 7px; border: 1px solid transparent; cursor: pointer; }
    .gard-btn:disabled { opacity: 0.5; cursor: default; }
    .gard-approve { background: color-mix(in srgb, var(--status-success) 20%, transparent); border-color: var(--status-success); color: var(--status-success); }
    .gard-approve:hover:not(:disabled) { background: color-mix(in srgb, var(--status-success) 32%, transparent); }
    .gard-redraft { background: transparent; border-color: var(--status-info); color: var(--status-info); }
    .gard-redraft:hover:not(:disabled) { background: color-mix(in srgb, var(--status-info) 14%, transparent); }
    .gard-fc-note {
      font-size: 12.5px; color: var(--text-secondary); border-radius: 8px; padding: 10px 12px; margin-bottom: 12px;
      background: color-mix(in srgb, var(--status-warning, #d0a000) 12%, transparent);
      border: 1px solid color-mix(in srgb, var(--status-warning, #d0a000) 45%, transparent);
    }
    /* --text-soft, not --text-muted: muted on --bg-surface measured 4.42:1 in light mode for this 12.5px text. */
    .gard-fc-note.info { background: var(--bg-surface); border-color: var(--border-secondary); color: var(--text-soft); }
    .gard-reject { background: transparent; border-color: var(--border-secondary); color: var(--text-muted); }
    .gard-reject:hover:not(:disabled) { border-color: var(--status-magenta); color: var(--status-magenta); }
    .gard-outcome { font-size: 12.5px; color: var(--text-muted); }
    .gard-outcome.err { color: var(--status-magenta); }
    .gard-outcome.ok { color: var(--status-success); }

    .gard-empty { padding: 48px; text-align: center; color: var(--text-muted); font-size: 13.5px; }
    .gard-empty code { background: var(--bg-inset); padding: 2px 6px; border-radius: 4px; }

    /* Lint findings (report-only) */
    .lint-section { margin-top: 36px; }
    .lint-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 4px; flex-wrap: wrap; }
    .lint-head-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .lint-head h2 { font-size: 16px; color: var(--text-primary); }
    .lint-sub { font-size: 12px; color: var(--text-muted); margin-bottom: 14px; }
    .lint-refresh {
      background: none; border: 1px solid var(--border-secondary); border-radius: 6px;
      color: var(--text-muted); font-size: 11.5px; font-family: inherit; padding: 4px 10px; cursor: pointer;
    }
    .lint-refresh:hover { color: var(--text-primary); border-color: var(--accent); }
    .lint-propose-note { font-size: 11.5px; color: var(--text-muted); }
    .lint-group {
      background: var(--bg-panel); border: 1px solid var(--border-primary); border-radius: 10px;
      margin-bottom: 12px; overflow: hidden;
    }
    .lint-group-head {
      display: flex; align-items: center; gap: 8px; padding: 10px 16px;
      border-bottom: 1px solid var(--border-primary); font-size: 13px; color: var(--text-primary); font-weight: 600;
    }
    .lint-count {
      font-size: 11px; padding: 1px 8px; border-radius: 999px;
      background: var(--tint-neutral); color: var(--text-muted); font-weight: 600;
    }
    .lint-items { list-style: none; margin: 0; padding: 6px 0; }
    .lint-items li { padding: 5px 16px; font-size: 12.5px; display: flex; gap: 10px; flex-wrap: wrap; }
    .lint-items li:hover { background: var(--bg-surface); }
    .lint-path { color: var(--text-secondary); font-family: var(--font-mono, monospace); font-size: 11.5px; }
    .lint-msg { color: var(--text-muted); }
    ${wikiReadonlyStyles()}
    .gard-readonly {
      margin: 0 0 12px; padding: 9px 13px; border-radius: 8px; font-size: 12.5px;
      background: color-mix(in srgb, var(--status-warning) 12%, transparent);
      border: 1px solid var(--status-warning); color: var(--text-primary);
    }
  </style>
</head>
<body>
  ${renderNav("wiki")}
  <div class="gard-wrap">
    <div class="gard-head">
      <h1>🌱 Wiki Gardener</h1>
      <div style="display:flex; gap:10px; align-items:center;">
        ${agentPresenceHtml("gardPresence")}
        ${wikiSelector}
        <a href="/wiki${selected ? "?wiki=" + escAttr(selected) : ""}">← Wiki reader</a>
      </div>
    </div>
    <div class="gard-sub">Drafted knowledge-wiki pages awaiting review. Approve writes the page into the wiki and triggers a reindex; reject skips the topic on future runs.</div>
${readonly ? `    <div class="gard-readonly">This muninn instance is <strong>wiki-readonly</strong> (<code>MUNINN_WIKI_READONLY=1</code>) — Approve, Accept/Dismiss on a lint group, Propose fixes, Start batch and the source-draft actions are disabled here and return 403. Apply proposals from the write-owning instance.</div>
` : ""}    <div id="gardBacklog" class="gard-backlog"></div>
    <div id="gardShelf" class="gard-shelf" tabindex="-1"></div>
    <div id="gardShelfStatus" class="shelf-status" role="status"></div>
    <div class="gard-filter-row" id="gardFilters">
      <button class="gard-filter active" data-status="">All</button>
      <button class="gard-filter" data-status="draft">Pending</button>
      <button class="gard-filter" data-status="applied">Applied</button>
      <button class="gard-filter" data-status="rejected">Rejected</button>
      <button class="gard-filter" data-status="stale">Stale</button>
      <span class="gard-filter-sep" aria-hidden="true"></span>
      <!-- The KIND filter (PR 3 of muninn-wiki-drift-check, D28): «Stale check»
           is the kind, not the stale status chip beside it. -->
      <button class="gard-filter active" data-kind="">All kinds</button>
      <button class="gard-filter" data-kind="stale-check">Stale check</button>
      <button class="gard-filter" data-kind="lint">Lint</button>
      <button class="gard-filter" data-kind="pages">Drafted pages</button>
      <span class="gard-filter-sep" aria-hidden="true" data-section-group></span>
      <!-- The SECTION filter (wiki-gardener-batch.ts): one batch section's
           drafts and its Approve all. The client adds each chip's count and
           hides the group on a wiki with no life domain. -->
      <button class="gard-filter active" data-section="" data-section-group>All sections</button>
      <button class="gard-filter" data-section="ai" data-section-group>AI</button>
      <button class="gard-filter" data-section="life" data-section-group>Life</button>
      <button class="gard-filter" data-section="entertainment" data-section-group>Entertainment</button>
    </div>
    <div id="gardList">${gardListInit}</div>

    <div class="lint-section">
      <div class="lint-head">
        <h2>🧹 Lint findings</h2>
        <div class="lint-head-actions">
          <span id="lintProposeNote" class="lint-propose-note"></span>
          <button id="lintPropose" class="lint-refresh">Propose fixes</button>
          <button id="lintRefresh" class="lint-refresh">Refresh</button>
        </div>
      </div>
      <div class="lint-sub">Report-only wiki hygiene — broken links, orphan pages, missing <code>updated:</code>, concepts citing no sources, and the three <strong>series</strong> checks. Recomputed on demand; nothing is written. <strong>Propose fixes</strong> turns the series findings into review-gate cards above — one card per finding, one Accept.</div>
      <div id="lintList"><div class="gard-empty">Loading lint findings…</div></div>
    </div>
  </div>

  <script>
    window.__WIKI_BOT__ = ${escJsonScript(selected)};
    window.__WIKI_GARDENER_UNAVAILABLE__ = ${notBotWiki ? "true" : "false"};
    window.__WIKI_READONLY__ = ${readonly ? "true" : "false"};
  </script>
  <script>
    ${clientScript}
  </script>
  <script>
    ${agentPresenceScript("gardPresence", { kinds: ["gardener_drain", "watcher"], ...(selected ? { bot: selected } : {}) })}
  </script>
</body>
</html>`;
}
