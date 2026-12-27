/* ── Chat-only design tokens, layered on top of SHARED_STYLES (the chat page
   injects SHARED_STYLES *before* chatStyles(), so the shared DARK_TOKENS /
   LIGHT_TOKENS palette is the base). We no longer fork the shared palette — the
   old CHAT_DARK/CHAT_LIGHT blocks re-declared the same CSS var names and silently
   overrode (and had drifted from) shared-styles.ts. Only tokens that do NOT exist
   in shared-styles are defined here: the theme-aware --bg-chat / --bg-elevated,
   plus the theme-independent --mono. Everything else (backgrounds, borders,
   text, accent, status, chat-assistant-text) now comes from shared-styles. ── */
const CHAT_EXTRA_DARK = `
      --bg-chat: #0c0c11;
      --bg-elevated: #282835;
`;
const CHAT_EXTRA_LIGHT = `
      --bg-chat: #fafbfc;
      --bg-elevated: #ffffff;
`;

import { componentBlockCss } from "../../../format/component-styles.ts";
import { CHAT_PALETTE_TOKENS, paletteTokenStyles } from "../../../dashboard/views/components/palettes.ts";

/** Chat page styles — layout, sidebar, messages, inspector, modals */
export function chatStyles(): string {
  return `
    :root {
      ${CHAT_EXTRA_DARK}
      --mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
    }
    @media (prefers-color-scheme: light) {
      :root {${CHAT_EXTRA_LIGHT}      }
    }
    html[data-theme="dark"] {${CHAT_EXTRA_DARK}    }
    html[data-theme="light"] {${CHAT_EXTRA_LIGHT}    }
    /* A palette's chat tokens, after the base blocks above so they win on
       source order (SHARED_STYLES emits the rest of the palette earlier). */
${paletteTokenStyles(CHAT_PALETTE_TOKENS)}
    body {
      display: flex;
      flex-direction: column;
      height: 100vh;
      overflow: hidden;
    }

    .sim-layout {
      display: grid;
      grid-template-columns: 280px 1fr 320px;
      flex: 1;
      min-height: 0;
      overflow: hidden;
    }

    /* Sidebar */
    .sim-sidebar {
      background: var(--bg-panel);
      border-right: 1px solid var(--border-primary);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .sidebar-user-selector {
      padding: 10px 16px 6px;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .sidebar-user-selector label {
      font-size: 11px;
      font-weight: 600;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.5px;
      white-space: nowrap;
    }
    .sidebar-user-selector select {
      flex: 1;
      padding: 4px 6px;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--bg-primary);
      color: var(--text-primary);
      font-size: 12px;
      min-width: 0;
    }
    .sidebar-header {
      padding: 12px 16px 8px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .sidebar-header h3 { font-size: 14px; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.5px; margin: 0; }
    .new-thread-btn {
      background: var(--accent);
      color: var(--on-accent-primary);
      border: none;
      padding: 4px 10px;
      border-radius: 4px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.2s;
    }
    .new-thread-btn:hover { background: var(--accent-hover); }
    .thread-list {
      flex: 1;
      overflow-y: auto;
      padding: 8px;
    }
    .thread-item {
      position: relative;
      padding: 9px 11px;
      border-radius: 9px;
      cursor: pointer;
      border: 1px solid transparent;
      transition: background 0.15s, border-color 0.15s;
      margin-bottom: 3px;
    }
    .thread-item:hover { background: color-mix(in srgb, var(--accent) 10%, transparent); }
    .thread-item.active { background: color-mix(in srgb, var(--accent) 12%, transparent); border-color: color-mix(in srgb, var(--accent) 30%, transparent); }
    .thread-item.active::before { content: ""; position: absolute; left: 0; top: 9px; bottom: 9px; width: 3px; border-radius: 99px; background: var(--accent); }
    .thread-item-top { display: flex; align-items: center; gap: 7px; position: relative; }
    .thread-item-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      border: 1.5px solid var(--text-disabled);
      box-sizing: border-box;
      flex-shrink: 0;
    }
    .thread-item.active .thread-item-dot { background: var(--accent); border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 18%, transparent); }
    .thread-item-dot.peer { border-color: var(--accent-light); }
    .thread-item-dot.paused { border-color: #f0883e; background: #f0883e; }
    .thread-item-name {
      padding: 0;
      border: 0;
      background: none;
      text-align: left;
      line-height: inherit;
      cursor: pointer;
      font-family: var(--mono);
      font-size: 12px;
      color: var(--text-secondary);
      font-weight: 500;
      flex: 1;
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .thread-item-desc {
      font-size: 12px;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      margin: 3px 0 7px 14px;
    }
    .thread-item-chips { display: flex; gap: 5px; margin-left: 14px; flex-wrap: wrap; }
    .thread-chip {
      font-size: 10px;
      font-family: var(--mono);
      color: var(--text-muted);
      background: var(--bg-inset);
      border: 1px solid var(--border-subtle);
      border-radius: 6px;
      padding: 1px 7px;
      white-space: nowrap;
    }
    .thread-chip.count { color: var(--text-faint); }
    .thread-item-time {
      font-size: 10.5px;
      color: var(--text-faint);
      white-space: nowrap;
      flex-shrink: 0;
      transition: opacity 0.15s;
    }
    /* Delete affordance: crossfades in over the timestamp slot on hover — no
       layout shift, no abrupt display swap. Time keeps its space (fades to 0);
       × overlays the right edge and fades in. */
    .thread-item-delete {
      position: absolute;
      right: -2px;
      top: 50%;
      transform: translateY(-50%);
      display: flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      border-radius: 5px;
      border: none;
      background: transparent;
      color: var(--text-faint);
      font-size: 15px;
      cursor: pointer;
      padding: 0;
      line-height: 1;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.15s, background 0.15s, color 0.15s;
    }
    .thread-item:is(:hover, :has(:focus-visible)) .thread-item-time { opacity: 0; }
    .thread-item:is(:hover, :has(:focus-visible)) .thread-item-delete { opacity: 1; pointer-events: auto; }
    /* The name's own ring would be cut with its text. */
    .thread-item-name:focus-visible { outline: none; }
    .thread-item:has(.thread-item-name:focus-visible) { outline: 2px solid var(--accent-light); outline-offset: -2px; }
    .thread-item-delete:focus-visible { outline: 2px solid var(--accent-light); }
    .thread-item-delete:hover { background: color-mix(in srgb, #e53935 16%, transparent); color: #ff6b66; }

    /* Chat */
    .sim-chat {
      display: flex;
      flex-direction: column;
      background: var(--bg-chat);
      overflow: hidden;
    }
    .chat-body {
      position: relative;
      flex: 1;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    /* The running answer's steps, between the messages and the field (progress-strip.ts).
       There or not, with no transition: the list is scrolled by its height, which is final at once. */
    .sim-chat .request-progress {
      display: none;
      border: none;
      border-top: 1px solid var(--border-primary);
    }
    .sim-chat .request-progress.visible {
      display: block;
      max-height: max(35%, 84px); /* a phone lying down: the head and one whole step */
      overflow: hidden auto;
      padding: 0 16px 8px;
    }
    .sim-chat .rp-header {
      padding: 8px 0;
      align-items: center;
      gap: 8px;
    }
    /* One line at every width: the phase and the seconds change without a frame to measure on. */
    .sim-chat .rp-header-left { flex-wrap: nowrap; min-width: 0; }
    .sim-chat .rp-header span { white-space: nowrap; }
    .sim-chat :is(.rp-phase, .rp-user) { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .chat-header {
      padding: 10px 16px;
      border-bottom: 1px solid var(--border-primary);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      background: var(--bg-panel);
    }
    .chat-header-left { min-width: 0; }
    .chat-title { font-size: 14px; font-weight: 500; }
    .chat-description { font-size: 11px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 2px; }
    .chat-description:empty { display: none; }
    .sidebar-connector {
      padding: 8px 16px 6px;
      border-bottom: 1px solid var(--border-primary);
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .sidebar-connector label {
      font-size: 11px;
      font-weight: 600;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.5px;
      white-space: nowrap;
    }
    .sidebar-connector select {
      flex: 1;
      padding: 4px 6px;
      border: 1px solid var(--border-primary);
      border-radius: 4px;
      background: var(--bg-surface);
      color: var(--text-primary);
      font-size: 12px;
      min-width: 0;
    }
    .sidebar-connector select:focus { outline: none; border-color: var(--accent); }
    .chat-status { font-size: 12px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex-shrink: 0; max-width: 50%; }
    .chat-status:empty { display: none; }
    .chat-status .status-detail { color: var(--accent-light, #a8b4ff); }
    .chat-header-pill {
      font-size: 11px;
      padding: 3px 8px;
      border: 1px solid var(--border-primary);
      background: var(--bg-surface);
      color: var(--text-muted);
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .chat-header-pill:hover { color: var(--text-primary); }
    .auto-respond-pill { border-radius: 999px; }
    .auto-respond-pill:hover { border-color: var(--accent, #58a6ff); }
    .auto-respond-pill.paused { color: #f0883e; border-color: #f0883e; }
    .auto-respond-pill[disabled] { opacity: 0.5; cursor: progress; }
    .chat-messages {
      flex: 1;
      overflow-y: auto;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 0;
    }
    .msg {
      align-self: stretch;
      max-width: none;
      padding: 16px 24px;
      border-radius: 0;
      font-size: 14px;
      line-height: 1.6;
      word-wrap: break-word;
    }
    /* Header band on every message (identity dot · name · model · time).
       The negative margin must equal .msg padding (16px 24px) so the band
       bleeds to the row edges; .msg-peer resets both for its card. */
    .msg-head {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: -16px -24px 14px;
      padding: 9px 24px;
      background: var(--bg-elevated);
      border-bottom: 1px solid color-mix(in srgb, var(--accent) 35%, var(--bg-page));
      font-size: 11.5px;
      color: var(--text-soft);
    }
    .msg-head-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
    .msg-head-name { font-size: 12.5px; font-weight: 650; color: var(--text-primary); }
    .msg-head-model { font-family: var(--mono); color: var(--text-soft); }
    .msg-head-sep { opacity: .4; }
    .msg-head-time { font-family: var(--mono); color: var(--text-soft); margin-left: auto; }
    .msg-body { white-space: pre-wrap; }
    .msg-feedback {
      display: flex;
      gap: 4px;
      margin-top: 10px;
      opacity: 0;
      transition: opacity .15s ease;
    }
    .msg-bot:hover .msg-feedback, .msg-feedback:focus-within { opacity: 1; }
    .msg-feedback-btn {
      background: transparent;
      border: 1px solid var(--border-primary);
      border-radius: 6px;
      padding: 1px 7px;
      font-size: 13px;
      line-height: 1.4;
      cursor: pointer;
      filter: grayscale(1);
      opacity: .55;
      transition: opacity .12s ease, filter .12s ease, border-color .12s ease;
    }
    .msg-feedback-btn:hover { opacity: 1; filter: grayscale(0); border-color: var(--accent); }
    .msg-feedback-btn.active {
      opacity: 1;
      filter: grayscale(0);
      border-color: var(--accent);
      background: color-mix(in srgb, var(--accent) 14%, transparent);
    }

    /* ── «🧾 Lag Jira-sak» — the from-thread draft entry ───────────────────── */
    /* The row it rides in is hover-revealed; a message carrying this control is
       not (see appendJiraEntryControl) — an action the reader must find cannot
       live behind a hover. */
    .msg-feedback.has-jira { opacity: 1; }
    .msg-jira-btn {
      background: transparent;
      border: 1px solid var(--border-primary);
      border-radius: 6px;
      padding: 1px 9px;
      font-size: 12px;
      line-height: 1.5;
      color: var(--text-secondary);
      cursor: pointer;
      transition: border-color .12s ease, color .12s ease;
    }
    .msg-jira-btn:hover { border-color: var(--accent); color: var(--accent-light, var(--accent)); }
    .je-panel {
      margin-top: 8px;
      border: 1px solid var(--border-primary);
      border-left: 3px solid var(--accent);
      border-radius: 8px;
      background: var(--bg-surface);
      padding: 9px 11px;
      display: flex;
      flex-direction: column;
      gap: 7px;
      white-space: normal;
    }
    .je-row { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; }
    .je-foot { margin-top: 1px; }
    .je-lab {
      font-size: 10.5px; letter-spacing: .07em; text-transform: uppercase;
      color: var(--text-muted); font-weight: 600;
    }
    .je-select, .je-extra {
      font: inherit; font-size: 12.5px; padding: 4px 8px; border-radius: 6px;
      border: 1px solid var(--border-primary); background: var(--bg-panel); color: var(--text-primary);
    }
    .je-extra { width: 100%; }
    .je-primary {
      border: 1px solid var(--accent); border-radius: 6px; font: inherit; font-size: 12.5px;
      font-weight: 600; padding: 4px 12px; cursor: pointer;
      background: color-mix(in srgb, var(--accent) 14%, transparent);
      color: var(--accent-light, var(--accent));
    }
    .je-secondary {
      border: 1px solid var(--border-primary); border-radius: 6px; font: inherit; font-size: 12.5px;
      padding: 4px 11px; cursor: pointer; background: var(--bg-panel); color: var(--text-secondary);
    }
    .je-primary:disabled, .je-secondary:disabled { opacity: .5; cursor: default; }
    .je-note { font-size: 11px; color: var(--text-muted); line-height: 1.45; }
    .je-msgwrap { min-height: 0; }
    .je-msg { font-size: 12px; line-height: 1.45; color: var(--text-secondary); }
    .je-msg-err { color: var(--ink-error); }
    a.je-msg-ok, .je-msg-ok { color: var(--ink-success); }

    /* ── The Jira draft card ───────────────────────────────────────────────── */
    /* Appended UNDER the bot bubble whose turn produced it — the message itself
       is never rewritten (see jira-card-pure.ts). It sits inside .msg-bot, which
       is pre-wrap, so the card re-establishes normal wrapping for its own markup. */
    .jira-card {
      margin-top: 10px;
      border: 1px solid var(--border-primary);
      border-left: 3px solid var(--accent);
      border-radius: 8px;
      background: var(--bg-surface);
      padding: 9px 11px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      white-space: normal;
    }
    .jira-card-failed { border-left-color: var(--status-error); }
    .jira-card-pending { border-left-color: var(--text-faint); }
    .jira-card-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
    .jira-card-title { font-size: 12.5px; font-weight: 650; color: var(--text-primary); }
    .jira-card-kind {
      font-size: 10.5px; letter-spacing: .06em; text-transform: uppercase;
      color: var(--text-muted); font-weight: 600;
    }
    .jira-card-archive { margin-left: auto; font-size: 11.5px; color: var(--text-secondary); }
    .jira-card-archive:hover { color: var(--accent-light, var(--accent)); }
    /* The rendered task. Bounded so a Full-depth draft cannot push the rest of
       the conversation off screen — it scrolls inside its own box instead. */
    .jira-card-body {
      max-height: 420px;
      overflow-y: auto;
      overflow-x: auto;
      /* macOS hides the scrollbar until it moves, so a bottom shadow is the one
         cue that the box continues (measured: 418px box over a 747px draft).
         Scroll-shadow technique: the cover layer is content-attached and hides
         the box-attached shadow when there is nothing below — a short draft and
         a scrolled-to-end one both show their last line unfaded. */
      background:
        linear-gradient(to top, var(--bg-surface), var(--bg-surface)) bottom / 100% 28px no-repeat local,
        linear-gradient(to top, rgba(0, 0, 0, 0.14), transparent) bottom / 100% 20px no-repeat scroll;
      font-size: 13px;
      line-height: 1.55;
      border-top: 1px solid var(--border-primary);
      border-bottom: 1px solid var(--border-primary);
      padding: 8px 0;
    }
    .jira-card-error { font-size: 12.5px; line-height: 1.5; color: var(--ink-error); }
    .jira-card-hint { font-size: 11.5px; color: var(--text-muted); line-height: 1.45; }
    .jira-card-badges { display: flex; flex-wrap: wrap; gap: 6px; }
    .jira-card-badge {
      font-size: 11px; line-height: 1.5; padding: 1px 7px; border-radius: 999px;
      border: 1px solid var(--border-primary); color: var(--text-secondary); cursor: help;
    }
    .jira-card-badge-ok {
      border-color: color-mix(in srgb, var(--status-success) 45%, transparent);
      color: var(--ink-success);
    }
    /* --status-warning, from shared-styles.ts. There is no --status-warn: with
       that name the fallback did all the work and the badge ignored the theme. */
    .jira-card-badge-warn {
      border-color: color-mix(in srgb, var(--status-warning) 45%, transparent);
      color: var(--ink-warning);
    }
    .jira-card-badge-err {
      border-color: color-mix(in srgb, var(--status-error) 45%, transparent);
      color: var(--ink-error);
    }
    .jira-card-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .jira-card-btn {
      border: 1px solid var(--border-primary); border-radius: 6px; font: inherit; font-size: 12px;
      padding: 3px 10px; cursor: pointer; background: var(--bg-panel); color: var(--text-secondary);
    }
    .jira-card-btn:hover { border-color: var(--accent); color: var(--accent-light, var(--accent)); }
    .jira-card-saved { font-size: 12px; color: var(--ink-success); font-weight: 600; }
    .jira-card-msg { font-size: 11.5px; color: var(--text-secondary); line-height: 1.45; }
    .jira-card-msg-err { color: var(--ink-error); }
    .jira-card-msg-ok { color: var(--ink-success); }

    /* The one thread-level notice for drafts no bubble can carry. */
    .jira-card-notice {
      align-self: stretch;
      margin: 6px 0;
      border: 1px dashed var(--border-primary);
      border-radius: 8px;
      padding: 8px 11px;
      font-size: 11.5px;
      color: var(--text-secondary);
      white-space: normal;
    }
    .jira-card-notice-head { display: block; margin-bottom: 4px; color: var(--text-muted); }
    .jira-card-notice-list { margin: 0; padding-left: 18px; }
    .jira-card-notice-list a { color: var(--accent-light, var(--accent)); }

    .msg-user {
      color: var(--text-secondary);
    }
    .msg-research-card {
      align-self: stretch;
      max-width: none;
      margin: 8px 24px;
      background: var(--bg-card, var(--bg-surface));
      border: 1px solid var(--border-primary);
      border-left: 3px solid var(--accent);
      border-radius: 8px;
      padding: 0;
      white-space: normal;
    }
    .research-card-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 14px;
      border-bottom: 1px solid var(--border-primary);
      font-size: 12px;
      font-weight: 600;
      color: var(--text-dim);
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    .research-card-label { color: var(--accent-light, var(--accent)); }
    .research-card-title {
      color: var(--text-primary);
      font-size: 13px;
      font-weight: 600;
      text-transform: none;
      letter-spacing: 0;
    }
    .research-card-prompt {
      padding: 8px 14px;
      font-size: 11px;
      line-height: 1.4;
      color: var(--text-dim);
      border-bottom: 1px solid var(--border-primary);
      white-space: pre-wrap;
    }
    .research-card-body {
      padding: 10px 14px;
      font-size: 13px;
      line-height: 1.5;
      color: var(--text-secondary);
      max-height: 400px;
      overflow-y: auto;
    }
    .research-card-body h2, .research-card-body h3, .research-card-body h4 {
      color: var(--text-primary);
      margin: 12px 0 6px 0;
    }
    .research-card-body ol, .research-card-body ul {
      margin: 6px 0;
      padding-left: 24px;
    }
    .research-card-body li { margin-bottom: 4px; }
    .research-card-body a { color: var(--accent-light); text-decoration: underline; }
    .research-actions {
      display: flex;
      gap: 8px;
      padding: 12px 24px 4px;
      align-self: stretch;
      max-width: none;
    }
    .research-actions button {
      padding: 8px 16px;
      border-radius: 6px;
      border: 1px solid var(--border-primary);
      background: var(--bg-card, var(--bg-surface));
      color: var(--text-primary);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      transition: background 0.15s, border-color 0.15s;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    /* --on-accent-inherit is a palette-only token: the bases leave it
       undefined, so these two hovers inherit their colour as on main. */
    .research-actions button:hover:not(:disabled) {
      background: var(--accent);
      color: var(--on-accent-inherit);
      border-color: var(--accent);
    }
    .research-actions button .btn-icon { font-size: 14px; }
    .research-actions.used button { opacity: 0.5; pointer-events: none; }
    .research-actions button:disabled { opacity: 0.45; cursor: not-allowed; }
    .research-actions-hint {
      align-self: center;
      font-size: 12px;
      color: var(--text-dim, var(--text-muted));
      font-style: italic;
    }
    /* Live dev_run card (spec-driven dev loop, Phase 5) */
    .dev-run-card {
      margin: 8px 24px 4px;
      padding: 12px 14px;
      border: 1px solid var(--border-primary);
      border-radius: 10px;
      background: var(--bg-card, var(--bg-surface));
      align-self: stretch;
      max-width: none;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .dev-run-head { display: flex; align-items: center; gap: 8px; }
    .dev-run-label {
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--accent-light, var(--accent));
    }
    .dev-run-status { font-size: 12px; font-weight: 600; }
    .dev-run-spec { font-size: 12px; color: var(--text-dim, var(--text-muted)); }
    .dev-run-row {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      padding: 2px 0;
    }
    .dev-run-role {
      min-width: 84px;
      font-weight: 600;
      text-transform: capitalize;
      color: var(--text-primary);
    }
    .dev-run-peer { color: var(--text-dim, var(--text-muted)); flex: 1; }
    .dev-run-badge {
      font-size: 11px;
      font-weight: 600;
      padding: 1px 7px;
      border-radius: 10px;
      border: 1px solid var(--border-primary);
    }
    /* status palette — reused by both the run-status badge and per-handoff badge */
    .dev-run-status-neutral, .dev-run-hstatus-neutral, .dev-run-spec-draft { color: var(--text-dim, var(--text-muted)); }
    .dev-run-status-info, .dev-run-hstatus-info, .dev-run-spec-approved { color: var(--accent-light, var(--accent)); }
    .dev-run-status-warn { color: var(--ink-warning); }
    .dev-run-status-green, .dev-run-hstatus-green, .dev-run-spec-verified { color: var(--ink-success, #4ade80); }
    .dev-run-status-red, .dev-run-hstatus-red { color: var(--ink-error, #ef4444); }
    .dev-run-stale {
      color: var(--ink-warning);
      border-color: color-mix(in srgb, var(--status-warning) 50%, transparent);
    }
    .dev-run-exhausted {
      margin-top: 6px;
      font-size: 12px;
      font-weight: 600;
      color: var(--ink-error, #ef4444);
    }
    .dev-run-resend {
      padding: 2px 10px;
      border-radius: 6px;
      border: 1px solid var(--border-primary);
      background: var(--bg-surface);
      color: var(--text-primary);
      font-size: 11px;
      cursor: pointer;
    }
    .dev-run-resend:hover {
      background: var(--accent);
      color: var(--on-accent-inherit);
      border-color: var(--accent);
    }
    /* Compact handle from the inline run card → inspector Agents tab (Phase C) */
    .dev-run-open {
      margin-top: 4px;
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: var(--text-soft);
      background: var(--bg-surface);
      border: 1px solid var(--border-primary);
      border-radius: 8px;
      padding: 7px 10px;
      cursor: pointer;
      transition: border-color 0.12s;
    }
    .dev-run-open:hover { border-color: var(--accent); }
    .dev-run-open-arrow { margin-left: auto; color: var(--accent-light); }
    .dev-run-open-pip {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--status-warning);
      animation: agt-pulse 1.4s infinite;
      flex-shrink: 0;
    }
    .msg-bot {
      color: var(--chat-assistant-text);
    }
    /* Peer (hivemind) messages keep their own labelled accent card */
    .msg-peer {
      margin: 8px 24px;
      padding: 0;
      background: color-mix(in srgb, var(--accent) 6%, transparent);
      border: 1px solid color-mix(in srgb, var(--accent) 35%, var(--border-primary));
      border-radius: 10px;
      color: var(--chat-assistant-text);
    }
    .msg-peer .msg-head {
      margin: 0;
      padding: 9px 14px;
      border-radius: 10px 10px 0 0;
      background: color-mix(in srgb, var(--accent) 9%, transparent);
      border-bottom: 1px solid color-mix(in srgb, var(--accent) 32%, transparent);
      color: var(--accent-light);
    }
    .msg-peer .msg-head-name { color: var(--accent-light); }
    .msg-peer .msg-body { padding: 0 14px 12px; }
    .msg-peer-tag {
      font-family: var(--mono);
      font-size: 9px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.4px;
      color: var(--accent-light);
      background: color-mix(in srgb, var(--accent) 18%, transparent);
      border: 1px solid color-mix(in srgb, var(--accent) 32%, transparent);
      border-radius: 4px;
      padding: 1px 6px;
    }
    .thread-item.paused .thread-item-name,
    .thread-item.paused .thread-item-desc { color: var(--text-muted); }
    /* Discuss v2: a wiki page's threads, under their own heading. */
    .thread-group-label {
      margin: 10px 8px 4px;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.5px;
      text-transform: uppercase;
      color: var(--text-muted);
    }
    .chat-link-notice { padding: 8px 16px; border-bottom: 1px solid var(--border-primary); background: var(--bg-panel); color: var(--text-primary); font-size: 13px; }
    /* A wiki thread's page bar, Explain chip and Continue (wiki-thread-bar.ts). */
    /* Stacked above .chat-body so the Earlier discussions popover lies over the messages. */
    .chat-wiki-bar { position: relative; z-index: 11; padding: 6px 16px; border-bottom: 1px solid var(--border-primary); background: var(--bg-panel); font-size: 12px; }
    .chat-wiki-bar[hidden] { display: none; }
    .chat-wiki-bar-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
    .chat-wiki-page { font-weight: 600; color: var(--text-primary); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 40ch; }
    .chat-wiki-name { color: var(--text-muted); }
    .chat-wiki-back { color: var(--accent-light, var(--accent, #58a6ff)); text-decoration: none; }
    .chat-wiki-back:hover { text-decoration: underline; }
    .chat-wiki-btn { font-size: 11px; padding: 3px 8px; border: 1px solid var(--border-primary); border-radius: 6px; background: var(--bg-surface); color: var(--text-secondary, var(--text-primary)); cursor: pointer; }
    .chat-wiki-btn:hover:not([disabled]):not([aria-disabled]) { color: var(--text-primary); border-color: var(--accent, #58a6ff); }
    .chat-wiki-btn[disabled], .chat-wiki-btn[aria-disabled] { opacity: 0.5; cursor: progress; }
    /* The opened list is a popover anchored under its summary: the bar keeps its height. */
    .chat-wiki-earlier { position: relative; }
    .chat-wiki-earlier summary { cursor: pointer; color: var(--text-muted); }
    .chat-wiki-earlier ul { position: absolute; top: calc(100% + 6px); left: 0; z-index: 1; min-width: 220px; max-width: calc(100vw - 32px); max-height: min(320px, 60vh); overflow-y: auto; list-style: none; margin: 0; padding: 6px 10px; display: flex; flex-direction: column; gap: 2px; background: var(--bg-panel); border: 1px solid var(--border-primary); border-radius: 8px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3); }
    .chat-wiki-earlier-item { font-size: 11px; background: none; border: none; padding: 2px 0; color: var(--accent-light, var(--accent, #58a6ff)); cursor: pointer; text-align: left; }
    .chat-wiki-earlier-item.current { color: var(--text-muted); cursor: default; }
    .chat-wiki-earlier-more { font-size: 11px; color: var(--text-muted); }
    .chat-wiki-closed { margin-top: 4px; color: var(--text-muted); }
    .chat-wiki-error { margin-top: 4px; color: var(--ink-error, #e5534b); }
    .chat-wiki-error[hidden] { display: none; }
    .chat-explain-chip { display: inline-block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 2px 10px; border-radius: 999px; border: 1px solid var(--border-primary); background: var(--bg-surface); color: var(--text-primary); text-decoration: none; vertical-align: bottom; }
    .chat-explain-chip:hover { border-color: var(--accent, #58a6ff); }
    .chat-wiki-continue { margin: 4px 16px 10px; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 12px; color: var(--text-muted); }
    .chat-wiki-cont-out { width: 100%; min-height: 80px; font-family: var(--font-mono, monospace); font-size: 11px; }
    .chat-transient-error {
      margin: 8px 12px;
      padding: 8px 12px;
      border-radius: 8px;
      font-size: 13px;
      color: var(--ink-error, #e5534b);
      border: 1px solid color-mix(in srgb, var(--status-error, #e5534b) 45%, transparent);
      background: color-mix(in srgb, var(--status-error, #e5534b) 10%, transparent);
    }
    .chat-notice {
      margin: 8px 24px;
      padding: 6px 12px;
      font-size: 12.5px;
      color: var(--text-muted);
      border-left: 2px solid var(--border-primary);
      overflow-wrap: anywhere;
    }
    .thread-item-tag {
      display: inline-block;
      margin-left: 6px;
      padding: 1px 6px;
      font-size: 9px;
      font-weight: 600;
      letter-spacing: 0.4px;
      text-transform: uppercase;
      border-radius: 4px;
      background: color-mix(in srgb, var(--accent) 22%, transparent);
      color: var(--accent-light, var(--accent));
      vertical-align: middle;
    }
    .msg-bot a { color: var(--accent-light); text-decoration: underline; text-decoration-color: color-mix(in srgb, var(--accent-light) 40%, transparent); }
    .msg-bot a:hover { text-decoration-color: var(--accent-light); }
    .msg-bot.telegram { font-family: inherit; }
    .msg-bot.slack { font-family: 'Slack-Lato', -apple-system, sans-serif; }
    /* Shared web rich-content styles (used by both .msg-bot.web and .msg-streaming.web)
       Since .msg-body uses white-space:pre-wrap, \\n\\n around block elements already adds a
       blank line. Use minimal/negative margins on blocks to avoid double-spacing.
       A heading has no line break beside it (tightHeadings), so its margins are all its
       space; 14px is .msg-head's own, which an answer's first heading collapses into. */
    .web-content h2, .web-content h3, .web-content h4, .web-content h5, .web-content h6 {
      margin: 14px 0 2px; font-weight: 600; line-height: 1.3; color: var(--text-primary);
    }
    /* Under no .msg-head with a margin of its own, this empty line's margins add up to
       nothing and take in the 14px of a heading that comes first. Not :first-child: text
       in front of a heading is no element, so a heading after it would match. */
    .web-content:not(.msg-bot > .msg-body)::before { content: ""; display: block; margin: -14px 0 14px; }
    /* The same inside a callout and the other boxes: componentBlockCss reads it. */
    .web-content { --box-heading-space: 14px; --box-body-display: flow-root; }
    .web-content h2 { font-size: 1.25em; }
    .web-content h3 { font-size: 1.15em; }
    .web-content h4 { font-size: 1.05em; }
    /* The fence WRAPPER follows the same rule as the pre it replaced: .msg-body
       is white-space: pre-wrap, so the source newlines around a block already
       render a blank line and the shared 14px margin doubles it. Measured on a
       real bubble: +28px per fence over the /wiki spacing, where that margin is
       correct. Scoped here rather than dropped from the shared rule, which the
       reader does want. */
    .web-content .fence { margin: 0; }
    .web-content pre {
      background: var(--bg-surface);
      border: 1px solid var(--border-secondary);
      border-radius: 6px;
      padding: 10px 12px;
      overflow-x: auto;
      white-space: pre;
      margin: 0;
      font-size: 13px;
      line-height: 1.4;
    }
    .web-content pre code { background: none; padding: 0; border-radius: 0; }
    .web-content code {
      background: var(--bg-surface);
      padding: 2px 5px;
      border-radius: 3px;
      font-size: 0.9em;
    }
    .web-content code:not(pre > code) {
      background: var(--bg-code-inline); box-shadow: inset 0 0 0 1px var(--code-inline-border);
    }
    .web-content blockquote {
      border-left: 3px solid var(--accent);
      margin: 0;
      padding: 4px 12px;
      color: var(--text-muted);
      white-space: normal;
    }
    .web-content ul, .web-content ol {
      margin: 0;
      padding-left: 24px;
      white-space: normal;
    }
    .web-content li { margin: 2px 0; }
    .web-content hr {
      border: none;
      border-top: 1px solid var(--border-primary);
      margin: 0;
    }
    .web-content table {
      border-collapse: collapse;
      margin: 0;
      font-size: 13px;
      width: 100%;
      white-space: normal;
    }
    @media (max-width: 700px) { .web-content table { display: block; overflow-x: auto; } } /* a wide one scrolls by itself */
    .web-content th, .web-content td {
      border: 1px solid var(--border-secondary);
      padding: 5px 8px;
      text-align: left;
    }
    .web-content th {
      background: var(--bg-surface);
      font-weight: 600;
    }
    .web-content p { margin: 0; }
    /* A list item's further paragraph: a small gap marks the paragraph break. */
    .web-content li > p { margin: 0.35em 0 0; }
    .web-content li > blockquote { margin: 0.35em 0; }
    /* The relative colour holds var(), so a browser without it would compute
       inherit, not drop it; the guard keeps --text-primary there. */
    .web-content strong { font-weight: var(--strong-weight); color: var(--text-primary); }
    @supports (color: oklch(from currentColor calc(l + 0.1 * clamp(-1, (l - 0.5) * 1000, 1)) c h)) {
      .web-content strong { color: oklch(from currentColor calc(l + var(--strong-lift) * clamp(-1, (l - var(--strong-pivot)) * 1000, 1)) c h); }
    }
    .web-content em { font-style: italic; }
    .web-content a { color: var(--accent-light); text-decoration: underline; text-decoration-color: color-mix(in srgb, var(--accent-light) 40%, transparent); }
    .web-content a:hover { text-decoration-color: var(--accent-light); }
    ${componentBlockCss(".web-content")}
    .chat-input {
      padding: 12px 16px;
      border-top: 1px solid var(--border-primary);
      display: flex;
      gap: 8px;
      background: var(--bg-panel);
    }
    .chat-refusal {
      padding: 8px 16px;
      border-top: 1px solid color-mix(in srgb, var(--status-error, #e5534b) 45%, transparent);
      background: color-mix(in srgb, var(--status-error, #e5534b) 10%, transparent);
      color: var(--text-primary);
      font-size: 13px;
      max-height: 30vh;
      overflow-y: auto;
    }
    .chat-refusal p { margin: 0; }
    .chat-refusal p + p { margin-top: 6px; }
    .chat-privacy-note {
      padding: 8px 16px;
      border-top: 1px solid var(--border-primary);
      background: var(--bg-panel);
      color: var(--text-muted);
      font-size: 12px;
    }
    .chat-privacy-note + .chat-input { border-top: none; padding-top: 0; }
    /* Text as in .msg-body: formatWebHtml separates paragraphs by newlines alone. */
    .chat-welcome { padding: 24px; font-size: 14px; line-height: 1.6; max-width: 720px; white-space: pre-wrap; word-wrap: break-word; color: var(--chat-assistant-text); }
    .chat-examples { display: flex; flex-wrap: wrap; gap: 6px; align-items: baseline; font-size: 13px; color: var(--text-muted); }
    .chat-examples:not(:first-child) { margin-top: 16px; }
    .chat-examples button { font: inherit; text-align: left; padding: 5px 12px; border-radius: 14px; border: 1px solid var(--border-secondary); background: var(--bg-surface); color: var(--text-secondary); cursor: pointer; }
    .chat-examples button:hover { border-color: var(--accent); color: var(--text-primary); }
    .chat-examples button:focus-visible { outline: 2px solid var(--accent-light); outline-offset: 2px; }
    .chat-input textarea {
      flex: 1;
      background: var(--bg-surface);
      border: 1px solid var(--border-secondary);
      color: var(--text-secondary);
      padding: 8px 12px;
      border-radius: 8px;
      font-size: 14px;
      font-family: inherit;
      resize: none;
      outline: none;
      max-height: 120px;
    }
    .chat-input textarea:focus { border-color: var(--accent); }
    .chat-input button {
      background: var(--accent);
      color: var(--on-accent-primary);
      border: none;
      padding: 8px 16px;
      border-radius: 8px;
      cursor: pointer;
      font-size: 14px;
      font-weight: 500;
      transition: background 0.2s;
    }
    .chat-input button:hover:not(:disabled) { background: var(--accent-hover); }
    .chat-input button:disabled { background: var(--text-disabled); cursor: not-allowed; }

    /* Cross-platform banner */
    .cross-platform-banner {
      text-align: center;
      font-size: 11px;
      color: var(--text-dim);
      padding: 6px 12px;
      background: color-mix(in srgb, var(--accent) 5%, transparent);
      border: 1px solid color-mix(in srgb, var(--accent) 15%, transparent);
      border-radius: 6px;
      margin: 8px 24px;
      flex-shrink: 0;
    }

    /* Inspector */
    .sim-inspector {
      background: var(--bg-panel);
      border-left: 1px solid var(--border-primary);
      overflow-y: auto;
    }
    /* Inspector tab strip (Details / Agents) — sticky so it stays put while the
       body scrolls. The body keeps the 16px padding the Details content assumes. */
    .ins-tabs {
      display: flex;
      gap: 2px;
      padding: 10px 12px 0;
      border-bottom: 1px solid var(--border-primary);
      position: sticky;
      top: 0;
      background: var(--bg-panel);
      z-index: 2;
    }
    .ins-tabs:empty { display: none; }
    .ins-tab {
      appearance: none;
      background: transparent;
      border: 0;
      border-bottom: 2px solid transparent;
      color: var(--text-muted);
      font-family: inherit;
      font-size: 12.5px;
      font-weight: 600;
      padding: 8px 12px 9px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 7px;
    }
    .ins-tab:hover { color: var(--text-secondary); }
    .ins-tab.active { color: var(--text-primary); border-bottom-color: var(--accent); }
    .ins-tab-count {
      font-family: var(--mono);
      font-size: 10px;
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--bg-surface);
      color: var(--text-muted);
    }
    .ins-tab.active .ins-tab-count {
      background: color-mix(in srgb, var(--accent) 22%, transparent);
      color: var(--accent-light);
    }
    .ins-tab-new {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--status-cyan);
      animation: agt-pulse-cyan 1.4s infinite;
    }
    @keyframes agt-pulse-cyan {
      0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--status-cyan) 60%, transparent); }
      50% { box-shadow: 0 0 0 5px color-mix(in srgb, var(--status-cyan) 0%, transparent); }
    }
    .ins-body { padding: 16px; }
    .ins-heading {
      font-size: 14px;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.5px;
      margin: 16px 0 12px;
    }
    .ins-user-header {
      display: flex;
      align-items: center;
      gap: 11px;
      margin-bottom: 18px;
    }
    .ins-user-avatar {
      width: 38px;
      height: 38px;
      border-radius: 50%;
      background: var(--accent);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 15px;
      font-weight: 650;
      color: color-mix(in srgb, var(--on-accent) 92%, transparent);
      box-shadow: inset 0 1px 0 rgba(255,255,255,0.16);
      flex-shrink: 0;
    }
    .ins-user-info { flex: 1; min-width: 0; }
    .ins-user-name { font-size: 14px; font-weight: 600; color: var(--text-primary); }
    .ins-user-id { font-size: 11px; color: var(--text-faint); font-family: var(--mono); margin-top: 2px; }
    .ins-info-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 4px 0;
      font-size: 12.5px;
    }
    .ins-info-label { color: var(--text-faint); }
    .ins-info-value { color: var(--text-secondary); font-variant-numeric: tabular-nums; }
    .ins-info-value-mono { font-family: var(--mono); font-size: 12px; }
    .ins-info-value-cache { color: var(--ink-success); }
    .ins-info-value-cost { color: var(--accent-light); }
    .ins-info-detail {
      color: var(--text-faint);
      font-size: 10px;
      margin-left: 2px;
      font-variant-numeric: tabular-nums;
    }
    .ins-divider { border: none; border-top: 1px solid var(--border-primary); margin: 14px 0; }
    .ins-context-bar {
      height: 4px;
      background: var(--bg-inset);
      border-radius: 99px;
      margin: 4px 0 2px;
      overflow: hidden;
    }
    .ins-context-fill {
      height: 100%;
      border-radius: 99px;
      transition: width 0.3s ease;
    }
    .ins-section { margin-bottom: 18px; }
    .ins-section-title {
      font-size: 10.5px;
      text-transform: uppercase;
      letter-spacing: 0.6px;
      color: var(--text-faint);
      font-weight: 650;
      margin-bottom: 9px;
    }
    .ins-skip-extractions {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      text-transform: none;
      letter-spacing: 0;
      font-weight: 500;
      font-size: 11px;
      color: var(--text-muted);
      cursor: pointer;
      user-select: none;
    }
    .ins-skip-extractions:hover { color: var(--text-primary); }
    .ins-skip-extractions input { margin: 0; cursor: pointer; accent-color: var(--accent); }
    .ins-mini-item {
      padding: 9px 11px;
      background: var(--bg-surface);
      border: 1px solid var(--border-primary);
      border-radius: 9px;
      font-size: 12px;
      color: var(--text-soft);
      margin-bottom: 8px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .ins-mini-memory {
      padding: 10px 11px;
      background: var(--bg-surface);
      border: 1px solid var(--border-primary);
      border-radius: 9px;
      font-size: 12px;
      color: var(--text-soft);
      line-height: 1.5;
      margin-bottom: 8px;
    }
    .ins-tags { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 8px; }
    .ins-tag {
      font-size: 10px;
      padding: 1px 7px;
      border-radius: 6px;
      background: color-mix(in srgb, var(--accent) 14%, transparent);
      border: 1px solid color-mix(in srgb, var(--accent) 32%, transparent);
      color: var(--accent-light);
    }
    .ins-skeleton {
      background: linear-gradient(90deg, var(--border-subtle) 25%, var(--border-secondary) 50%, var(--border-subtle) 75%);
      background-size: 200% 100%;
      animation: shimmer 1.5s infinite;
      border-radius: 6px;
      height: 24px;
      margin-bottom: 4px;
    }
    .ins-empty-hint {
      font-size: 11.5px;
      color: var(--text-faint);
      font-style: italic;
      padding: 2px 0;
    }
    @keyframes shimmer {
      0% { background-position: 200% 0; }
      100% { background-position: -200% 0; }
    }
    /* ── Inspector Agents tab (Phase C) — palette proven in the prototype ── */
    .agt-run-head { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
    .agt-run-key { font-family: var(--mono); font-size: 13px; color: var(--text-primary); font-weight: 700; }
    .agt-run-head .agt-badge { margin-left: auto; }
    .agt-run-title { font-size: 12px; color: var(--text-muted); margin: 0 0 12px; line-height: 1.4; }
    .agt-badge {
      font-family: var(--mono);
      font-size: 10.5px;
      padding: 2px 8px;
      border-radius: 999px;
      font-weight: 600;
    }
    /* Tints via color-mix over the status color (like .ins-tag) so they adapt to
       both themes — fixed --tint-* vars are dark-only and break on light theme. */
    .agt-b-neutral { background: color-mix(in srgb, var(--text-muted) 16%, transparent); color: var(--text-muted); }
    .agt-b-info { background: color-mix(in srgb, var(--status-info) 16%, transparent); color: var(--ink-info); }
    .agt-b-warn { background: color-mix(in srgb, var(--status-warning) 16%, transparent); color: var(--ink-warning); }
    .agt-b-green { background: color-mix(in srgb, var(--status-success) 16%, transparent); color: var(--ink-success); }
    .agt-b-red { background: color-mix(in srgb, var(--status-error) 16%, transparent); color: var(--ink-error); }
    .agt-row {
      background: var(--bg-surface);
      border: 1px solid var(--border-primary);
      border-radius: 9px;
      padding: 9px 11px;
      margin-bottom: 7px;
    }
    .agt-row-top { display: flex; align-items: center; gap: 8px; font-size: 12px; }
    .agt-role { font-family: var(--mono); font-weight: 600; color: var(--text-secondary); text-transform: capitalize; }
    .agt-peer {
      font-family: var(--mono);
      color: var(--text-dim);
      font-size: 11px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      flex: 1;
    }
    .agt-latest { font-size: 11.5px; color: var(--ink-cyan); margin-top: 6px; line-height: 1.4; }
    .agt-latest.muted { color: var(--text-dim); font-style: italic; }
    .agt-pip {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--status-warning);
      animation: agt-pulse 1.4s infinite;
      flex-shrink: 0;
    }
    @keyframes agt-pulse {
      0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--status-warning) 50%, transparent); }
      50% { box-shadow: 0 0 0 5px color-mix(in srgb, var(--status-warning) 0%, transparent); }
    }
    .timeline { margin-top: 4px; }
    .tl-item {
      display: grid;
      grid-template-columns: 22px 1fr;
      gap: 9px;
      padding: 7px 0;
      animation: agt-slidein 0.3s ease;
    }
    @keyframes agt-slidein {
      from { opacity: 0; transform: translateX(-6px); }
      to { opacity: 1; transform: none; }
    }
    .tl-icon {
      width: 22px;
      height: 22px;
      border-radius: 6px;
      display: grid;
      place-items: center;
      font-size: 11px;
      background: var(--bg-surface);
      border: 1px solid var(--border-secondary);
    }
    .tl-icon.tl-discovery { background: color-mix(in srgb, var(--status-cyan) 16%, transparent); border-color: color-mix(in srgb, var(--status-cyan) 40%, transparent); }
    .tl-icon.tl-decision { background: color-mix(in srgb, var(--accent) 16%, transparent); border-color: color-mix(in srgb, var(--accent) 40%, transparent); }
    .tl-icon.tl-blocker { background: color-mix(in srgb, var(--status-warning) 16%, transparent); border-color: color-mix(in srgb, var(--status-warning) 40%, transparent); }
    .tl-icon.tl-milestone { background: color-mix(in srgb, var(--status-success) 16%, transparent); border-color: color-mix(in srgb, var(--status-success) 40%, transparent); }
    .tl-body { font-size: 12px; color: var(--text-tertiary); line-height: 1.45; }
    .tl-kind {
      font-family: var(--mono);
      font-size: 9px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      padding: 1px 5px;
      border-radius: 4px;
      margin-right: 5px;
    }
    .tl-kind.tl-discovery { color: var(--ink-cyan); background: color-mix(in srgb, var(--status-cyan) 16%, transparent); }
    .tl-kind.tl-decision { color: var(--accent-light); background: color-mix(in srgb, var(--accent) 16%, transparent); }
    .tl-kind.tl-blocker { color: var(--ink-warning); background: color-mix(in srgb, var(--status-warning) 16%, transparent); }
    .tl-kind.tl-milestone { color: var(--ink-success); background: color-mix(in srgb, var(--status-success) 16%, transparent); }
    .tl-meta { font-family: var(--mono); font-size: 9.5px; color: var(--text-dim); margin-top: 2px; }
    .tl-empty { color: var(--text-faint); font-size: 12px; font-style: italic; padding: 6px 0; }

    .ins-tool-item {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 10px;
      padding: 4px 0;
      font-size: 12px;
    }
    .ins-tool-name {
      font-family: var(--mono);
      font-size: 11.5px;
      color: var(--text-secondary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .ins-tool-time { color: var(--text-faint); font-variant-numeric: tabular-nums; flex-shrink: 0; }
    .ins-trace-link { display: inline-block; margin-top: 8px; font-size: 12px; color: var(--accent-light); }
    .ins-tool-subhead {
      font-size: 10.5px;
      text-transform: uppercase;
      letter-spacing: 0.6px;
      color: var(--text-faint);
      font-weight: 650;
      margin: 10px 0 6px;
    }

    .ins-section-title-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .ins-mcp-refresh {
      background: transparent;
      border: none;
      color: var(--text-faint);
      border-radius: 5px;
      padding: 2px 5px;
      font-size: 13px;
      cursor: pointer;
      line-height: 1;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      text-transform: none;
      letter-spacing: 0;
    }
    .ins-mcp-refresh:hover:not(:disabled) {
      color: var(--text-secondary);
      background: var(--bg-surface);
    }
    .ins-mcp-refresh:disabled { opacity: 0.6; cursor: default; }
    .ins-mcp-row {
      font-size: 12px;
      color: var(--text-soft);
      border-radius: 6px;
      margin-bottom: 1px;
    }
    .ins-mcp-row-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 5px 6px;
      border-radius: 6px;
    }
    .ins-mcp-row-header.expandable {
      cursor: pointer;
      user-select: none;
    }
    .ins-mcp-row-header.expandable:hover {
      background: var(--bg-surface);
    }
    .ins-mcp-caret {
      width: 9px;
      display: inline-block;
      color: var(--text-faint);
      font-size: 9px;
      transition: transform 0.15s ease;
      flex-shrink: 0;
    }
    .ins-mcp-caret.open { transform: rotate(90deg); }
    .ins-mcp-caret-spacer { width: 9px; display: inline-block; flex-shrink: 0; }
    .ins-mcp-name { flex: 1; color: var(--text-secondary); }
    .ins-mcp-detail { color: var(--text-faint); font-variant-numeric: tabular-nums; }
    .ins-mcp-detail-block {
      padding: 2px 6px 8px 23px;
      font-size: 11.5px;
    }
    .ins-mcp-subtitle {
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      color: var(--text-faint);
      margin: 7px 0 4px;
    }
    .ins-mcp-subtitle:first-child { margin-top: 0; }
    .ins-mcp-subitem {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 2px 0;
      color: var(--text-soft);
    }
    .ins-mcp-subname { flex: 1; }
    .ins-mcp-subcount {
      color: var(--text-faint);
      font-variant-numeric: tabular-nums;
      margin-left: 8px;
    }
    .ins-mcp-collerr {
      padding: 4px 6px;
      font-size: 11px;
      color: var(--ink-warning);
      background: color-mix(in srgb, var(--status-warning) 9%, transparent);
      border-radius: 4px;
      margin-bottom: 6px;
    }
    /* Dedicated connect-error block (down servers) — full message, red. */
    .ins-mcp-error {
      margin: 4px 6px 6px 23px;
      padding: 7px 9px;
      font-size: 11.5px;
      line-height: 1.4;
      color: var(--ink-error);
      background: color-mix(in srgb, var(--status-error) 9%, transparent);
      border: 1px solid color-mix(in srgb, var(--status-error) 22%, transparent);
      border-radius: 6px;
    }
    .ins-mcp-tool-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .ins-mcp-tool-chip {
      font-family: var(--mono);
      font-size: 10px;
      padding: 2px 7px;
      border-radius: 6px;
      background: var(--bg-inset);
      color: var(--text-muted);
      border: 1px solid var(--border-subtle);
    }
    .ins-mcp-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      flex-shrink: 0;
      background: var(--text-disabled);
    }
    .ins-mcp-dot.ok { background: var(--status-success); }
    .ins-mcp-dot.down { background: var(--status-warning); }
    .ins-mcp-dot.down-critical { background: var(--status-error); }
    .ins-mcp-dot.unknown { background: var(--text-disabled); }
    .ins-mcp-spinner {
      width: 10px;
      height: 10px;
      border: 1.5px solid var(--text-faint);
      border-top-color: transparent;
      border-radius: 50%;
      display: inline-block;
      animation: ins-mcp-spin 0.8s linear infinite;
    }
    @keyframes ins-mcp-spin { to { transform: rotate(360deg); } }

    .empty-state { color: var(--text-disabled); font-size: 13px; text-align: center; padding: 24px 0; }

    /* Streaming bubble — full-width transient row */
    .msg-streaming {
      align-self: stretch;
      max-width: none;
      color: var(--chat-assistant-text);
      padding: 16px 24px;
      font-size: 14px;
      line-height: 1.6;
      word-wrap: break-word;
      white-space: pre-wrap;
      opacity: 0.85;
    }
    .msg-intermediate { white-space: pre-wrap; opacity: 0.92; }
    /* .msg-streaming.web inherits from .web-content — no duplicate rules needed */

    /* Intent bubble — shows what the AI plans to do */
    .msg-intent {
      align-self: flex-start;
      max-width: 85%;
      padding: 6px 12px;
      font-size: 12px;
      font-style: italic;
      color: var(--text-muted);
      background: color-mix(in srgb, var(--accent) 6%, transparent);
      border-left: 2px solid color-mix(in srgb, var(--accent) 40%, transparent);
      border-radius: 4px;
      line-height: 1.4;
    }

    /* Tool status line — each tool call gets its own line */
    .msg-tool-status {
      align-self: flex-start;
      max-width: 90%;
      padding: 3px 12px;
      font-size: 12px;
      font-style: italic;
      color: var(--text-muted);
      opacity: 0.7;
      line-height: 1.4;
    }
    .msg-tool-status .tool-label {
      color: var(--text-muted);
    }
    .msg-tool-status .tool-detail {
      color: var(--accent-light, #a8b4ff);
      font-style: normal;
      opacity: 0.9;
    }

    /* Tool activity container — sits between user query and bot response */
    .tool-activity {
      margin: 4px 0;
      padding: 0 12px;
      align-self: flex-start;
      max-width: 90%;
    }
    .tool-activity-header {
      display: flex;
      align-items: center;
      gap: 6px;
      cursor: pointer;
      font-size: 12px;
      color: var(--text-muted);
      padding: 4px 12px;
      user-select: none;
    }
    .tool-activity-header:hover {
      color: var(--text-secondary);
    }
    .tool-activity-label {
      opacity: 0.7;
    }
    .tool-activity-toggle {
      background: none;
      border: none;
      color: inherit;
      font-size: 10px;
      cursor: pointer;
      padding: 0;
      transition: transform 0.15s ease;
    }
    .tool-activity.collapsed .tool-activity-toggle {
      transform: rotate(-90deg);
    }
    .tool-activity.collapsed .tool-activity-body {
      display: none;
    }

    /* Typing indicator */
    .typing-indicator {
      display: flex;
      gap: 4px;
      padding: 8px 12px;
      align-self: flex-start;
    }
    .typing-indicator span {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--accent);
      animation: typing 1.2s ease-in-out infinite;
    }
    .typing-indicator span:nth-child(2) { animation-delay: 0.2s; }
    .typing-indicator span:nth-child(3) { animation-delay: 0.4s; }
    @keyframes typing {
      0%, 60%, 100% { opacity: 0.3; transform: scale(0.8); }
      30% { opacity: 1; transform: scale(1); }
    }

    /* Index link button appended next to matching URLs */
    .index-link-inline {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      margin-left: 6px;
      padding: 1px 6px;
      background: color-mix(in srgb, var(--accent) 15%, transparent);
      color: var(--accent-light) !important;
      font-size: 11px;
      border-radius: 3px;
      text-decoration: none !important;
      cursor: pointer;
      vertical-align: baseline;
      border: 1px solid color-mix(in srgb, var(--accent) 25%, transparent);
    }
    .index-link-inline:hover {
      background: color-mix(in srgb, var(--accent) 25%, transparent);
      border-color: color-mix(in srgb, var(--accent) 40%, transparent);
    }

    /* Jira issue-key links (MELOSYS-1234 → jira browse) */
    .issue-link {
      font-family: var(--mono);
      font-size: 0.92em;
      color: var(--accent-light);
      text-decoration: none;
      border-bottom: 1px solid color-mix(in srgb, var(--accent-light) 40%, transparent);
      white-space: nowrap;
    }
    .issue-link:hover { border-bottom-color: var(--accent-light); }

    /* Thread creation modal */
    .thread-modal-backdrop {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(0,0,0,0.7);
      z-index: 1000;
      align-items: center;
      justify-content: center;
    }
    .thread-modal-backdrop.visible { display: flex; }
    .thread-modal {
      background: var(--bg-panel);
      border: 1px solid var(--border-secondary);
      border-radius: 12px;
      width: 90vw;
      max-width: 420px;
    }
    .thread-modal-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 14px 18px;
      border-bottom: 1px solid var(--border-primary);
    }
    .thread-modal-header h3 { font-size: 14px; color: var(--text-primary); margin: 0; }
    .thread-modal-close {
      background: none;
      border: none;
      color: var(--text-dim);
      cursor: pointer;
      font-size: 20px;
      padding: 2px 6px;
    }
    .thread-modal-close:hover { color: var(--text-primary); }
    .thread-modal-body { padding: 14px 18px; }
    .thread-form-group { margin-bottom: 12px; }
    .thread-form-group label {
      display: block;
      font-size: 11px;
      color: var(--text-dim);
      text-transform: uppercase;
      letter-spacing: 0.5px;
      margin-bottom: 4px;
    }
    .thread-form-group input,
    .thread-form-group select {
      width: 100%;
      background: var(--bg-surface);
      border: 1px solid var(--border-secondary);
      color: var(--text-secondary);
      padding: 8px 10px;
      border-radius: 6px;
      font-size: 13px;
      font-family: inherit;
    }
    .thread-form-group input:focus,
    .thread-form-group select:focus { outline: none; border-color: var(--accent); }
    .thread-form-hint {
      font-size: 11px;
      color: var(--text-faint);
      margin-top: 4px;
    }
    .thread-form-hint:empty { display: none; }
    .thread-modal-footer {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      padding: 12px 18px;
      border-top: 1px solid var(--border-primary);
    }
    .thread-modal-footer button {
      padding: 7px 16px;
      border-radius: 6px;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      border: 1px solid var(--border-secondary);
      transition: all 0.15s;
    }
    .thread-modal-cancel {
      background: var(--bg-surface);
      color: var(--text-secondary);
    }
    .thread-modal-save {
      background: var(--accent);
      color: var(--on-accent-primary);
      border-color: var(--accent) !important;
    }
    .thread-modal-save:hover { background: var(--accent-hover); }
  `;
}
