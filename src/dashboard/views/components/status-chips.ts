/**
 * The marks `/status`, `/agents`, `/models` and `/indexing` share. Their shape is
 * `MARK` and their CSS is in SHARED_STYLES (`shared-styles.ts`).
 *   - attention («Stale»): only when something is wrong
 *   - origin / routing: the full 11-value {@link Origin} union
 *   - the kind of a job: {@link JOB_KINDS}, one width for all
 *   - run status: a dot and a word, which is no mark
 *
 * Pages write them with the server helpers below or with the globals
 * `statusChipsScript()` installs. `ORIGIN_CHIP_CLASS` and `JOB_KINDS` are typed
 * by the union they name, so the compiler asks for a new value.
 */

import type { AgentKind } from "../../../observability/agent-status.ts";
import type { Origin } from "../../models-overview.ts";

/** Origin → chip modifier class. Exhaustive over the 11-value Origin union. */
export const ORIGIN_CHIP_CLASS: Record<Origin, string> = {
  config: "dchip-config",
  pinned: "dchip-pinned",
  override: "dchip-override",
  owner: "dchip-owner",
  env: "dchip-env",
  derived: "dchip-derived",
  default: "dchip-default",
  fallback: "dchip-fallback",
  legacy: "dchip-legacy",
  fixed: "dchip-fixed",
  none: "dchip-none",
};

/** The kind of a job as muninn stores it → the word on its mark, and its colour. */
export const JOB_KINDS: Record<AgentKind, { name: string; cls: string }> = {
  chat: { name: "Chat", cls: "kind-chat" },
  scheduled_task: { name: "Task", cls: "kind-task" },
  watcher: { name: "Watcher", cls: "kind-watcher" },
  gardener_drain: { name: "Gardener", cls: "kind-gardener" },
  capture: { name: "Capture", cls: "kind-capture" },
  research: { name: "Research", cls: "kind-research" },
  digest: { name: "Digest", cls: "kind-digest" },
  factcheck: { name: "Fact check", cls: "kind-factcheck" },
  extractor: { name: "Extractor", cls: "kind-extractor" },
  profile: { name: "Profile", cls: "kind-profile" },
  work_map: { name: "Work map", cls: "kind-digest" },
  decision_triage: { name: "Triage", cls: "kind-digest" },
};

/**
 * Run-status tone. The server helper takes a tone directly; the client helper
 * (`runStatusChip`) maps a RAW run status onto one of these tones (see the
 * `statusChipsScript` doc-comment for the status→tone mapping).
 *   - success → green   - warning → amber   - error → red
 *   - info    → blue (running, with a pulse dot)   - magenta → incomplete
 */
export type RunStatusTone = "success" | "warning" | "error" | "info" | "magenta";

const ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
function escapeHtml(value: string): string {
  return String(value).replace(/[&<>"']/g, (c) => ESCAPE_MAP[c] ?? c);
}

/** Server-side origin chip (e.g. `<span class="dchip dchip-config">config</span>`). */
export function originChipHtml(origin: Origin): string {
  return `<span class="dchip ${ORIGIN_CHIP_CLASS[origin]}">${origin}</span>`;
}

/** Server-side attention chip (default label «Stale»). */
export function attentionChipHtml(label = "Stale"): string {
  return `<span class="dchip dchip-attn">${escapeHtml(label)}</span>`;
}

/** Server-side run-status (7px dot + lowercase text). */
export function runStatusHtml(tone: RunStatusTone | undefined, text: string): string {
  const cls = tone ? `run-${tone}` : "";
  return `<span class="run-status ${cls}"><span class="run-dot"></span>${escapeHtml(text)}</span>`;
}

/** Styles live centrally in SHARED_STYLES (shared-styles.ts). */
export function statusChipsStyles(): string {
  return "";
}

/**
 * Installs the client-side chip builders. These are CLOSE COUSINS of the server
 * helpers above, not exact mirrors: they live in a template literal and cannot
 * import, so `runStatusChip` differs by design — the server `runStatusHtml`
 * takes a resolved {@link RunStatusTone}, whereas the client maps a RAW run
 * status (as emitted by huginn's indexing ledger) onto a tone. Globals:
 *   - `originChip(origin)` — origin lowercased
 *   - `attentionChip(label)` — default «Stale»
 *   - `kindChip(kind)` — takes the kind as muninn stores it; no kind is a chat,
 *       and one missing from {@link JOB_KINDS} is written as a word, in grey
 *   - `runStatusChip(status, text)` — full 7-status vocabulary:
 *       succeeded/success → run-success (green)
 *       degraded          → run-warning (amber; degraded is NEVER success)
 *       failed/error      → run-error   (red)
 *       running           → run-info    (blue, pulsing dot)
 *       incomplete        → run-magenta (magenta)
 *       skipped/unknown/warning/stale → run-warning for warning/stale, else neutral
 */
export function statusChipsScript(): string {
  return `
    if (!window.__statusChips) {
      window.__statusChips = true;
      var _e = window.esc || function(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); };
      var KINDS = ${JSON.stringify(JOB_KINDS)};
      var RUN_TONE = {
        succeeded:'run-success', success:'run-success',
        degraded:'run-warning', warning:'run-warning', stale:'run-warning',
        failed:'run-error', error:'run-error',
        running:'run-info',
        incomplete:'run-magenta',
        skipped:'', unknown:''
      };
      window.originChip = function(origin){
        var o = String(origin || '').toLowerCase();
        return '<span class="dchip dchip-' + _e(o) + '">' + _e(o) + '</span>';
      };
      window.attentionChip = function(label){
        return '<span class="dchip dchip-attn">' + _e(label || 'Stale') + '</span>';
      };
      window.kindChip = function(kind){
        var word = String(kind || 'chat').replace(/_/g, ' ');
        var k = Object.hasOwn(KINDS, kind || 'chat') ? KINDS[kind || 'chat'] : { name: word.charAt(0).toUpperCase() + word.slice(1), cls: '' };
        return '<span class="kind-chip ' + k.cls + '">' + _e(k.name) + '</span>';
      };
      window.runStatusChip = function(status, text){
        var s = String(status || '').toLowerCase();
        var cls = RUN_TONE.hasOwnProperty(s) ? RUN_TONE[s] : '';
        return '<span class="run-status ' + cls + '"><span class="run-dot"></span>' + _e(text) + '</span>';
      };
    }
  `;
}
