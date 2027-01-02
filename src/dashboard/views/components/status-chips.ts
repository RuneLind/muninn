/**
 * The marks `/status`, `/agents`, `/models` and `/indexing` share. Their shape is
 * `MARK` and their CSS is in SHARED_STYLES (`shared-styles.ts`).
 *   - attention («Stale»): only when something is wrong
 *   - origin / routing: the class is the origin (`Origin` in `models-overview.ts`)
 *   - the kind of a job: {@link JOB_KINDS}, one width for all
 *   - run status: a dot and a word, which is no mark
 *
 * Pages write them with the globals `statusChipsScript()` installs. `JOB_KINDS`
 * and `PLATFORMS` are typed by the union they name, so the compiler asks for a
 * new value.
 */

import type { AgentKind } from "../../../observability/agent-status.ts";
import type { Platform } from "../../../types.ts";

/** The kind of a job as muninn stores it → the word on its mark, its colour, and
 *  what a job with no name of its own is called where that is a longer word. */
export const JOB_KINDS: Record<AgentKind, { name: string; job?: string; cls: string }> = {
  chat: { name: "Chat", cls: "kind-chat" },
  scheduled_task: { name: "Task", cls: "kind-task" },
  watcher: { name: "Watcher", cls: "kind-watcher" },
  gardener_drain: { name: "Gardener", cls: "kind-gardener" },
  capture: { name: "Capture", cls: "kind-capture" },
  research: { name: "Research", cls: "kind-research" },
  digest: { name: "Digest", job: "Wiki digest", cls: "kind-digest" },
  factcheck: { name: "Fact check", cls: "kind-factcheck" },
  extractor: { name: "Extractor", cls: "kind-extractor" },
  profile: { name: "Profile", cls: "kind-profile" },
  work_map: { name: "Work map", cls: "kind-digest" },
  decision_triage: { name: "Triage", job: "Decision triage", cls: "kind-digest" },
  summary_compare: { name: "Compare", job: "Summary compare", cls: "kind-digest" },
};

/** Where someone writes from, as muninn stores it → the word on its mark. */
const PLATFORMS: Record<Platform, string> = {
  telegram: "Telegram",
  web: "Web",
  slack_dm: "Slack DM",
  slack_channel: "Slack channel",
  slack_assistant: "Slack assistant",
  slack_unknown: "Slack",
  entra: "Entra",
};

/** Styles live centrally in SHARED_STYLES (shared-styles.ts). */
export function statusChipsStyles(): string {
  return "";
}

/**
 * Installs the page's functions, as globals:
 *   - `originChip(origin)` — origin lowercased
 *   - `attentionChip(label)` — default «Stale»
 *   - `kindChip(kind)` — takes the kind as muninn stores it; no kind is a chat,
 *       and one missing from {@link JOB_KINDS} is written as a word, in grey
 *   - `jobName(kind)` — what a job with no name of its own is called
 *   - `platformName(platform)` — where someone writes from; one missing from {@link PLATFORMS}
 *       is written as a word. It has no default: nothing at all gives «Undefined», so ask only with a platform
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
      var PLATFORMS = ${JSON.stringify(PLATFORMS)};
      function asWord(stored){ var w = String(stored).replace(/_/g, ' '); return w.charAt(0).toUpperCase() + w.slice(1); }
      function kindOf(kind){ var key = kind || 'chat'; return Object.hasOwn(KINDS, key) ? KINDS[key] : { name: asWord(key), cls: '' }; }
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
        var k = kindOf(kind);
        return '<span class="kind-chip ' + k.cls + '">' + _e(k.name) + '</span>';
      };
      window.jobName = function(kind){ var k = kindOf(kind); return k.job || k.name; };
      window.platformName = function(platform){ return Object.hasOwn(PLATFORMS, platform) ? PLATFORMS[platform] : asWord(platform); };
      window.runStatusChip = function(status, text){
        var s = String(status || '').toLowerCase();
        var cls = RUN_TONE.hasOwnProperty(s) ? RUN_TONE[s] : '';
        return '<span class="run-status ' + cls + '"><span class="run-dot"></span>' + _e(text) + '</span>';
      };
    }
  `;
}
