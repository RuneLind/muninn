/** Traces prompt modal — full prompt snapshot viewer with system/user tabs and collapsible sections */
import { SECTION_TITLE } from "../shared-styles.ts";

export function tracesPromptModalStyles(): string {
  return `
    /* Prompt Modal */
    .prompt-modal-backdrop {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(0,0,0,0.7);
      z-index: 1000;
      align-items: center;
      justify-content: center;
    }
    .prompt-modal-backdrop.visible { display: flex; }
    .prompt-modal {
      background: var(--bg-panel);
      border: 1px solid var(--border-secondary);
      border-radius: 12px;
      width: 90vw;
      max-width: 900px;
      max-height: 85vh;
      display: flex;
      flex-direction: column;
    }
    .prompt-modal-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 16px 20px;
      border-bottom: 1px solid var(--border-primary);
    }
    .prompt-modal-header h3 { ${SECTION_TITLE} }
    .prompt-modal-title { display: flex; align-items: baseline; gap: 8px; }
    /* Which PASS is on screen. A capture trace holds more than one prompt
       (a selection pass and a summary pass), so an unnamed modal is ambiguous. */
    .prompt-pass-label {
      font-size: 12px;
      color: var(--text-muted);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .prompt-modal-close {
      background: none;
      border: none;
      color: var(--text-dim);
      cursor: pointer;
      font-size: 20px;
      padding: 4px 8px;
    }
    .prompt-modal-close:hover { color: var(--text-primary); }
    .prompt-tabs {
      display: flex;
      gap: 0;
      border-bottom: 1px solid var(--border-primary);
    }
    .prompt-tab {
      padding: 10px 20px;
      font-size: 13px;
      color: var(--text-muted);
      background: none;
      border: none;
      cursor: pointer;
      border-bottom: 2px solid transparent;
      transition: all 0.2s;
    }
    .prompt-tab:hover { color: var(--accent-light); }
    .prompt-tab.active { color: var(--accent-light); border-bottom-color: var(--accent); }
    .prompt-tab .char-count {
      font-size: 11px;
      color: var(--text-faint);
      margin-left: 6px;
    }
    .prompt-modal-body {
      flex: 1;
      overflow: auto;
      padding: 16px 20px;
    }
    .prompt-modal-body pre {
      background: var(--bg-page);
      padding: 14px;
      border-radius: 6px;
      font-size: 12px;
      line-height: 1.6;
      color: var(--text-tertiary);
      white-space: pre-wrap;
      word-break: break-word;
      overflow-x: auto;
    }
    .prompt-unavailable {
      color: var(--text-faint);
      text-align: center;
      padding: 40px;
      font-size: 14px;
    }

    /* Prompt Stats Pills */
    .prompt-stats {
      display: flex;
      gap: 8px;
      padding: 10px 20px;
      flex-wrap: wrap;
      border-bottom: 1px solid var(--border-primary);
    }
    .prompt-stat-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 10px;
      border-radius: 12px;
      font-size: 11px;
      background: color-mix(in srgb, var(--accent) 10%, transparent);
      color: var(--text-muted);
    }
    .prompt-stat-pill .stat-val { font-weight: 600; color: var(--text-secondary); }
    .prompt-stat-pill.clickable { cursor: pointer; transition: all 0.15s; }
    .prompt-stat-pill.clickable:hover { background: color-mix(in srgb, var(--accent) 25%, transparent); color: var(--text-secondary); }

    /* Section highlight flash */
    .section-highlight { animation: sectionFlash 1.5s ease-out; }
    @keyframes sectionFlash {
      0% { box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 60%, transparent); }
      100% { box-shadow: 0 0 0 2px transparent; }
    }

    /* Prompt Sections */
    .prompt-section {
      border: 1px solid var(--border-primary);
      border-radius: 8px;
      margin-bottom: 8px;
      overflow: hidden;
    }
    .prompt-section-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      cursor: pointer;
      user-select: none;
      transition: background 0.15s;
    }
    .prompt-section-header:hover { background: color-mix(in srgb, white 3%, transparent); }
    .prompt-section-chevron {
      transition: transform 0.2s;
      font-size: 11px;
      color: var(--text-dim);
    }
    .prompt-section-chevron.collapsed { transform: rotate(-90deg); }
    .prompt-section-title { font-size: 12px; font-weight: 600; }
    .prompt-section-meta { font-size: 11px; color: var(--text-faint); margin-left: auto; }
    .prompt-section-badge {
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 8px;
      font-weight: 500;
      background: color-mix(in srgb, white 6%, transparent);
      color: var(--text-soft);
    }
    .prompt-section-body {
      padding: 8px 12px;
      border-top: 1px solid var(--border-primary);
      font-size: 12px;
      line-height: 1.6;
      color: var(--text-tertiary);
      white-space: pre-wrap;
      word-break: break-word;
    }
    .prompt-section-body.hidden { display: none; }

    /* Section color themes */
    .section-persona .prompt-section-title { color: var(--ink-magenta); }
    .section-persona { border-color: rgba(192,132,252,0.2); }
    .section-persona .prompt-section-header { background: rgba(192,132,252,0.05); }

    .section-identity .prompt-section-title { color: var(--ink-success); }
    .section-identity { border-color: rgba(74,222,128,0.2); }
    .section-identity .prompt-section-header { background: rgba(74,222,128,0.05); }

    .section-restrictions .prompt-section-title { color: var(--ink-error); }
    .section-restrictions { border-color: rgba(248,113,113,0.2); }
    .section-restrictions .prompt-section-header { background: rgba(248,113,113,0.05); }

    .section-memories .prompt-section-title { color: var(--ink-info); }
    .section-memories { border-color: rgba(96,165,250,0.2); }
    .section-memories .prompt-section-header { background: rgba(96,165,250,0.05); }

    .section-goals .prompt-section-title { color: var(--ink-warning); }
    .section-goals { border-color: rgba(251,191,36,0.2); }
    .section-goals .prompt-section-header { background: rgba(251,191,36,0.05); }

    /* Each part its own colour, in every theme: one between two inks where the inks are taken. */
    .section-tasks .prompt-section-title { color: color-mix(in srgb, var(--ink-success) 50%, var(--ink-cyan)); }
    .section-tasks { border-color: rgba(45,212,191,0.2); }
    .section-tasks .prompt-section-header { background: rgba(45,212,191,0.05); }

    .section-alerts .prompt-section-title { color: var(--ink-tool); }
    .section-alerts { border-color: rgba(245,158,11,0.2); }
    .section-alerts .prompt-section-header { background: rgba(245,158,11,0.05); }

    .section-knowledge .prompt-section-title { color: color-mix(in srgb, var(--ink-info) 50%, var(--ink-magenta)); }
    .section-knowledge { border-color: rgba(139,92,246,0.2); }
    .section-knowledge .prompt-section-header { background: rgba(139,92,246,0.05); }

    .section-slack .prompt-section-title { color: var(--ink-cyan); }
    .section-slack { border-color: rgba(34,211,238,0.2); }
    .section-slack .prompt-section-header { background: rgba(34,211,238,0.05); }

    .section-history .prompt-section-title { color: var(--text-muted); }
    .section-history { border-color: rgba(148,163,184,0.2); }
    .section-history .prompt-section-header { background: rgba(148,163,184,0.05); }

    /* Conversation messages */
    .conv-message {
      margin-bottom: 6px;
      padding: 6px 10px;
      border-radius: 6px;
      font-size: 12px;
      line-height: 1.5;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .conv-message-user { border-left: 3px solid #60a5fa; background: rgba(96,165,250,0.05); }
    .conv-message-assistant { border-left: 3px solid #c084fc; background: rgba(192,132,252,0.05); }
    .conv-message-label {
      font-size: 12px;
      font-weight: 600;
      margin-bottom: 2px;
    }
    .conv-message-user .conv-message-label { color: var(--ink-info); }
    .conv-message-assistant .conv-message-label { color: var(--ink-magenta); }

    /* Current message highlight */
    .current-message-wrapper { margin-top: 8px; }
    .current-message-label { font-size: 12px; font-weight: 600; color: var(--ink-success); margin-bottom: 6px; }
    .current-message {
      border: 1px solid color-mix(in srgb, var(--status-success) 30%, transparent);
      background: color-mix(in srgb, var(--status-success) 5%, transparent);
      padding: 10px 12px;
      border-radius: 8px;
      font-size: 12px;
      line-height: 1.6;
      white-space: pre-wrap;
      word-break: break-word;
      color: var(--text-secondary);
    }
  `;
}

export function tracesPromptModalHtml(): string {
  return `
  <div class="prompt-modal-backdrop" id="promptModalBackdrop" onclick="closePromptModal(event)">
    <div class="prompt-modal" onclick="event.stopPropagation()">
      <div class="prompt-modal-header">
        <div class="prompt-modal-title">
          <h3>Prompt Snapshot</h3>
          <span class="prompt-pass-label" id="promptPassLabel"></span>
        </div>
        <button class="prompt-modal-close" onclick="closePromptModal()">&times;</button>
      </div>
      <div class="prompt-stats" id="promptStats"></div>
      <div class="prompt-tabs">
        <button class="prompt-tab" id="tabSystem" onclick="switchPromptTab('system')">System Prompt <span class="char-count" id="systemCharCount"></span></button>
        <button class="prompt-tab active" id="tabUser" onclick="switchPromptTab('user')">User Prompt <span class="char-count" id="userCharCount"></span></button>
      </div>
      <div class="prompt-modal-body">
        <div id="promptContent"></div>
      </div>
    </div>
  </div>`;
}

export function tracesPromptModalScript(): string {
  return `
    // Keyed on traceId AND pass: one capture trace holds a selection prompt and
    // a summary prompt, and a traceId-only key served the second opener the
    // first one's body.
    //
    // ONLY a 2xx body is ever stored. A miss is left ABSENT, so the next open
    // asks again — three reasons, and each was a defect: a capture's snapshot is
    // written after the model call, so a 404 is "not yet" and caching it made
    // the prompt unreachable for the life of the page; a 500 or a 403 stored the
    // error OBJECT, which is truthy, so renderPromptTab was handed {error}
    // and read .systemPrompt.length off undefined, outside any try/catch; and
    // a retry after a restart or a login had nothing to re-ask.
    let promptCache = {};  // "<traceId>|<pass>" -> { systemPrompt, userPrompt, pass }
    let activePromptTab = 'system';
    let activePromptKey = null;

    function promptCacheKey(traceId, pass) {
      return traceId + '|' + (pass || '');
    }

    /** What the header says a prompt is. A chat turn has one pass, labelled with
     *  the empty string, which as a chip would read as a missing value. */
    function passLabelText(pass) {
      if (pass === undefined || pass === null) return '';
      return pass === '' ? 'chat' : 'pass: ' + pass;
    }

    /**
     * @param pass optional — the pass to open on, e.g. the selection one. Omitted, the
     *   route picks the summary pass, which is what a trace row means.
     */
    async function openPromptModal(pass) {
      if (!currentWaterfallTraceId) return;
      const backdrop = document.getElementById('promptModalBackdrop');
      const contentEl = document.getElementById('promptContent');
      const passLabel = document.getElementById('promptPassLabel');
      contentEl.innerHTML = '<div class="prompt-unavailable">Loading...</div>';
      backdrop.classList.add('visible');
      activePromptTab = 'user';
      document.getElementById('tabSystem').classList.remove('active');
      document.getElementById('tabUser').classList.add('active');
      renderPromptStats();

      const key = promptCacheKey(currentWaterfallTraceId, pass);
      activePromptKey = key;
      if (passLabel) passLabel.textContent = '';

      // A 5xx on THIS open. The reader is told a different thing then: the row
      // may well exist and the server could not say, while "expired or not
      // captured" is a statement about the archive that ends the search. Kept
      // per-open rather than in the cache, which stores only 2xx bodies.
      let serverFailed = false;

      try {
        if (promptCache[key] === undefined) {
          const url = '/api/prompts/' + currentWaterfallTraceId +
            (pass ? '?pass=' + encodeURIComponent(pass) : '');
          const res = await fetch(url);
          if (res.ok) {
            promptCache[key] = await res.json();
          } else if (res.status !== 404) {
            serverFailed = res.status >= 500;
            console.warn('Prompt snapshot request failed', res.status, url);
          }
        }
        // Superseded: a second open (or a hashchange) started while this fetch
        // was in flight, and that call owns the modal now. The body above is
        // still cached under its OWN key — only the paint is abandoned, so a
        // slow answer to an abandoned open cannot overwrite the newer one.
        if (activePromptKey !== key) return;
        const data = promptCache[key];
        if (!data) {
          contentEl.innerHTML = serverFailed
            ? '<div class="prompt-unavailable">Could not load the prompt snapshot (server error) — retry</div>'
            : '<div class="prompt-unavailable">Prompt snapshot not available (expired or not captured)</div>';
          const emptySys = document.getElementById('systemCharCount');
          if (emptySys) emptySys.textContent = '';
          const emptyUser = document.getElementById('userCharCount');
          if (emptyUser) emptyUser.textContent = '';
          return;
        }
        // The pass the ROUTE answered with, never the one asked for: with no
        // pass in the request the answer is whichever row the default read won.
        paintPromptBody(data, true);
      } catch (e) {
        contentEl.innerHTML = '<div class="prompt-unavailable">Failed to load prompt snapshot</div>';
        console.error('Failed to load prompt', e);
      }
    }

    function renderPromptTab(data) {
      const contentEl = document.getElementById('promptContent');
      if (activePromptTab === 'system') {
        renderSystemPrompt(data.systemPrompt, contentEl);
      } else {
        renderUserPrompt(data.userPrompt, contentEl);
      }
    }

    /**
     * Paint a snapshot the CALLER already has — no fetch, no waterfall, no
     * trace id.
     *
     * The /summaries doc panel's "Show prompt" fetches
     * \`GET /api/summaries/prompt?url=\` (which finds the row by DOCUMENT, since
     * a capture's trace is swept long before its snapshot) and hands the body
     * here, so the two surfaces render one modal and not two. Its cache key is
     * the document's own url, namespaced away from the "<traceId>|<pass>" keys
     * so the two cannot collide.
     */
    function showPromptSnapshot(data, key, opts) {
      const backdrop = document.getElementById('promptModalBackdrop');
      const contentEl = document.getElementById('promptContent');
      if (!backdrop || !contentEl) return;
      const cacheKey = 'doc|' + (key || '');
      promptCache[cacheKey] = data;
      activePromptKey = cacheKey;
      activePromptTab = 'user';
      var sysTab = document.getElementById('tabSystem');
      var userTab = document.getElementById('tabUser');
      if (sysTab) sysTab.classList.remove('active');
      if (userTab) userTab.classList.add('active');
      renderPromptStats();
      backdrop.classList.add('visible');
      // The pass chip names ONE of a capture's two model calls, which is a
      // /traces question. On /summaries the modal is opened from a document, the
      // route picks the summary pass on the reader's behalf and never offers the
      // other, so a chip reading "pass: claude" is a label for a choice this
      // surface does not have. Off by default here, on everywhere else.
      paintPromptBody(data, !(opts && opts.hidePass === true));
    }

    /**
     * The three writes both openers do once they hold a snapshot: the pass chip,
     * the two character counts, and the tab body.
     *
     * ONE function because the two callers drifted the moment there were two —
     * showPromptSnapshot was a hand-copied paste of the block inside
     * openPromptModal. Every getElementById here is guarded: this modal is
     * mounted on /summaries as well now, and a page that renders it without one
     * of these nodes must degrade to a prompt with no chip, not to a
     * TypeError before the prompt paints.
     */
    function paintPromptBody(data, showPass) {
      const passLabel = document.getElementById('promptPassLabel');
      if (passLabel) passLabel.textContent = showPass ? passLabelText(data.pass) : '';
      const sysCount = document.getElementById('systemCharCount');
      if (sysCount) sysCount.textContent = '(' + fmtCharCount(data.systemPrompt.length) + ')';
      const userCount = document.getElementById('userCharCount');
      if (userCount) userCount.textContent = '(' + fmtCharCount(data.userPrompt.length) + ')';
      renderPromptTab(data);
    }

    function renderPromptStats() {
      const el = document.getElementById('promptStats');
      if (!el) return;
      // The stats row is derived from the TRACE's own \`prompt_build\` span, which
      // only the /traces page has. On a page that mounts this modal without a
      // waterfall (the /summaries doc panel) there is no such global at all, and
      // a bare read would throw a ReferenceError before the prompt ever painted.
      if (typeof waterfallSpans === 'undefined' || !Array.isArray(waterfallSpans)) { el.innerHTML = ''; return; }
      const buildSpan = waterfallSpans.find(function(s) { return s.name === 'prompt_build'; });
      if (!buildSpan || !buildSpan.attributes) { el.innerHTML = ''; return; }
      var a = buildSpan.attributes;
      var stats = [
        { value: a.messagesCount, label: 'Messages', section: 'history', tab: 'user' },
        { value: a.memoriesCount, label: 'Memories', section: 'personal-memories', alt: 'shared-memories' },
        { value: a.goalsCount, label: 'Goals', section: 'goals' },
        { value: a.scheduledTasksCount, label: 'Tasks', section: 'tasks' },
        { value: a.alertsCount, label: 'Alerts', section: 'alerts' },
      ].filter(function(s) { return s.value != null; });
      el.innerHTML = stats.map(function(s) {
        var clickable = s.value > 0;
        var cls = 'prompt-stat-pill' + (clickable ? ' clickable' : '');
        var attrs = clickable ? ' data-section="' + s.section + '"' + (s.alt ? ' data-alt="' + s.alt + '"' : '') : '';
        return '<div class="' + cls + '"' + attrs + '><span class="stat-val">' + s.value + '</span> ' + s.label + '</div>';
      }).join('');
      // Attach click handlers via event delegation
      el.querySelectorAll('.prompt-stat-pill.clickable').forEach(function(pill) {
        pill.addEventListener('click', function() {
          var at = locateSection([pill.dataset.section].concat(pill.dataset.alt ? [pill.dataset.alt] : []));
          jumpToSection(at.key, at.tab);
        });
      });
    }

    /**
     * The first of keys the prompt on screen holds, and its tab. Per-turn
     * context is in the user turn's <context> block on new snapshots and in the
     * system prompt on older ones, so ask the prompt rather than assume.
     */
    function locateSection(keys) {
      var data = activePromptKey ? promptCache[activePromptKey] : null;
      var user = data ? parseUserSections(data.userPrompt || '') : [];
      var system = data ? parseSystemSections(data.systemPrompt || '') : [];
      var has = function(list, key) { return list.some(function(s) { return s.key === key; }); };
      for (var i = 0; i < keys.length; i++) {
        if (has(user, keys[i])) return { key: keys[i], tab: 'user' };
        if (has(system, keys[i])) return { key: keys[i], tab: 'system' };
      }
      return { key: keys[0], tab: keys[0] === 'history' ? 'user' : 'system' };
    }

    function jumpToSection(sectionKey, tab) {
      if (activePromptTab !== tab) {
        switchPromptTab(tab);
      }
      // Small delay to let DOM render after tab switch
      setTimeout(function() {
        var section = document.querySelector('[data-section="' + sectionKey + '"]');
        if (!section) return;
        // Expand if collapsed
        var body = section.querySelector('.prompt-section-body');
        var chevron = section.querySelector('.prompt-section-chevron');
        if (body && body.classList.contains('hidden')) {
          body.classList.remove('hidden');
          if (chevron) chevron.classList.remove('collapsed');
        }
        // Scroll into view and flash highlight
        section.scrollIntoView({ behavior: 'smooth', block: 'center' });
        section.classList.add('section-highlight');
        setTimeout(function() { section.classList.remove('section-highlight'); }, 1500);
      }, 50);
    }

    // Per-turn blocks: in the user turn's <context> since the prompt-cache split,
    // in the system prompt on older snapshots. Both alert headings are matched.
    var CONTEXT_MARKERS = [
      { key: 'personal-memories', label: 'Personal Memories', marker: 'Your memories about this user:', color: 'memories' },
      { key: 'shared-memories', label: 'Shared Memories', marker: 'Shared team knowledge:', color: 'memories' },
      { key: 'goals', label: 'Goals', marker: "User's active goals:", color: 'goals' },
      { key: 'tasks', label: 'Scheduled Tasks', marker: "User's scheduled tasks:", color: 'tasks' },
      { key: 'alerts', label: 'Alerts', marker: 'Recent proactive messages sent to user (last 24h):', color: 'alerts' },
      { key: 'alerts', label: 'Alerts', marker: 'Recent watcher alerts sent to user (last 24h):', color: 'alerts' },
    ];
    // The user turn only: an older system prompt has this line under its own '## Channel Context' heading.
    var CHANNEL_MARKER = { key: 'channel-context', label: 'Channel Context', marker: 'Recent messages in the channel/thread (for context):', color: 'slack' };

    function parseSystemSections(text) {
      var markers = [
        { key: 'identity', label: 'User Identity', marker: 'You are currently talking to:', color: 'identity' },
        { key: 'restrictions', label: 'Tool Restrictions', marker: '## Verkt\\u00f8yrestriksjoner', color: 'restrictions' },
      ].concat(CONTEXT_MARKERS, [
        { key: 'knowledge', label: 'Knowledge', marker: 'Relevant company knowledge (from Notion):', color: 'knowledge' },
        { key: 'slack-post', label: 'Slack Posting', marker: '## Slack Channel Posting', color: 'slack' },
        { key: 'channel-context', label: 'Channel Context', marker: '## Channel Context', color: 'slack' },
      ]);
      var marked = parseMarkedSections(text, markers);
      var sections = [];
      var personaText = text.slice(0, marked.firstPos).trim();
      if (personaText) {
        sections.push({ key: 'persona', label: 'Persona', color: 'persona', content: personaText, collapsed: true });
      }
      return sections.concat(marked.sections);
    }

    /** Splits text at each marker found; returns the sections and where the first one starts. */
    function parseMarkedSections(text, markers) {
      var found = [];
      for (var i = 0; i < markers.length; i++) {
        var idx = text.indexOf(markers[i].marker);
        if (idx >= 0) {
          found.push({ key: markers[i].key, label: markers[i].label, marker: markers[i].marker, color: markers[i].color, pos: idx });
        }
      }
      found.sort(function(a, b) { return a.pos - b.pos; });
      var sections = [];
      var firstPos = found.length > 0 ? found[0].pos : text.length;
      for (var i = 0; i < found.length; i++) {
        var start = found[i].pos;
        var end = i + 1 < found.length ? found[i + 1].pos : text.length;
        var content = text.slice(start, end).trim();
        sections.push({ key: found[i].key, label: found[i].label, color: found[i].color, content: content, collapsed: false });
      }
      return { sections: sections, firstPos: firstPos };
    }

    function parseUserSections(text) {
      var sections = [];
      var rest = text;
      var histStart = rest.indexOf('<conversation_history>');
      var histEnd = rest.indexOf('</conversation_history>');
      if (histStart >= 0 && histEnd >= 0) {
        var histContent = rest.slice(histStart + '<conversation_history>'.length, histEnd).trim();
        var messages = parseConversationMessages(histContent);
        sections.push({ key: 'history', label: 'Conversation History', color: 'history', messages: messages, collapsed: messages.length > 10 });
        rest = rest.slice(histEnd + '</conversation_history>'.length);
      }
      // The per-turn <context> block sits between the history and the user's own words.
      var ctx = parseContextBlock(rest);
      if (ctx) {
        sections = sections.concat(ctx.sections);
        rest = ctx.rest;
      }
      var currentMsg = rest.trim();
      if (currentMsg) {
        sections.push({ key: 'current', label: 'Current Message', color: 'current', content: currentMsg, collapsed: false });
      }
      return sections;
    }

    /**
     * The builder's exact shape only: the block opens the text, its body starts
     * with a known marker, and it closes on its own line before a blank line or
     * the end. Anything else (a user's own <context> text) stays Current Message.
     */
    function parseContextBlock(text) {
      var open = '<context>\\n';
      var close = '\\n</context>';
      var start = text.indexOf(open);
      if (start < 0 || text.slice(0, start).trim() !== '') return null;
      var bodyStart = start + open.length;
      var end = text.indexOf(close, bodyStart);
      while (end >= 0) {
        var after = text.slice(end + close.length, end + close.length + 2);
        if (after === '' || after === '\\n\\n') break;
        end = text.indexOf(close, end + 1);
      }
      if (end < 0) return null;
      var body = text.slice(bodyStart, end);
      var marked = parseMarkedSections(body, CONTEXT_MARKERS.concat([CHANNEL_MARKER]));
      if (marked.sections.length === 0 || body.slice(0, marked.firstPos).trim() !== '') return null;
      return { sections: marked.sections, rest: text.slice(end + close.length) };
    }

    function parseConversationMessages(text) {
      var re = /\\[(user\\/[^\\]]+|assistant)\\]\\s*/g;
      var messages = [];
      var match;
      var starts = [];
      while ((match = re.exec(text)) !== null) {
        starts.push({ label: match[1], pos: match.index, textStart: match.index + match[0].length });
      }
      for (var i = 0; i < starts.length; i++) {
        var end = i + 1 < starts.length ? starts[i + 1].pos : text.length;
        var content = text.slice(starts[i].textStart, end).trim();
        var role = starts[i].label.startsWith('user') ? 'user' : 'assistant';
        messages.push({ role: role, label: starts[i].label, content: content });
      }
      return messages;
    }

    function countItems(content) {
      var matches = content.match(/^- /gm);
      return matches ? matches.length : 0;
    }

    function renderSystemPrompt(text, container) {
      var sections = parseSystemSections(text);
      if (sections.length === 0) {
        container.innerHTML = '<pre>' + esc(text) + '</pre>';
        return;
      }
      container.innerHTML = sections.map(renderTextSection).join('');
    }

    function renderTextSection(s) {
      var items = countItems(s.content);
      var badge = items > 0 ? '<span class="prompt-section-badge">' + items + ' items</span>' : '';
      var meta = fmtCharCount(s.content.length);
      var bodyClass = s.collapsed ? 'prompt-section-body hidden' : 'prompt-section-body';
      var chevClass = s.collapsed ? 'prompt-section-chevron collapsed' : 'prompt-section-chevron';
      return '<div class="prompt-section section-' + s.color + '" data-section="' + s.key + '">' +
        '<div class="prompt-section-header" onclick="toggleSection(this)">' +
          '<span class="' + chevClass + '">\\u25BC</span>' +
          '<span class="prompt-section-title">' + esc(s.label) + '</span>' +
          badge +
          '<span class="prompt-section-meta">' + meta + '</span>' +
        '</div>' +
        '<div class="' + bodyClass + '">' + esc(s.content) + '</div>' +
      '</div>';
    }

    function renderUserPrompt(text, container) {
      var sections = parseUserSections(text);
      if (sections.length === 0) {
        container.innerHTML = '<pre>' + esc(text) + '</pre>';
        return;
      }
      container.innerHTML = sections.map(function(s) {
        if (s.key === 'history') {
          var msgCount = s.messages.length;
          var badge = '<span class="prompt-section-badge">' + msgCount + ' messages</span>';
          var chevClass = s.collapsed ? 'prompt-section-chevron collapsed' : 'prompt-section-chevron';
          var bodyClass = s.collapsed ? 'prompt-section-body hidden' : 'prompt-section-body';
          return '<div class="prompt-section section-history" data-section="history">' +
            '<div class="prompt-section-header" onclick="toggleSection(this)">' +
              '<span class="' + chevClass + '">\\u25BC</span>' +
              '<span class="prompt-section-title">' + esc(s.label) + '</span>' +
              badge +
            '</div>' +
            '<div class="' + bodyClass + '" style="padding:6px 8px">' +
              s.messages.map(function(m) {
                var cls = m.role === 'user' ? 'conv-message conv-message-user' : 'conv-message conv-message-assistant';
                return '<div class="' + cls + '">' +
                  '<div class="conv-message-label">' + esc(m.label) + '</div>' +
                  esc(m.content) +
                '</div>';
              }).join('') +
            '</div>' +
          '</div>';
        } else if (s.key !== 'current') {
          return renderTextSection(s);
        } else {
          return '<div class="current-message-wrapper">' +
            '<div class="current-message-label">Current Message</div>' +
            '<div class="current-message">' + esc(s.content) + '</div>' +
          '</div>';
        }
      }).join('');
    }

    function toggleSection(headerEl) {
      var body = headerEl.nextElementSibling;
      var chevron = headerEl.querySelector('.prompt-section-chevron');
      body.classList.toggle('hidden');
      chevron.classList.toggle('collapsed');
    }

    function switchPromptTab(tab) {
      activePromptTab = tab;
      document.getElementById('tabSystem').classList.toggle('active', tab === 'system');
      document.getElementById('tabUser').classList.toggle('active', tab === 'user');
      // The ACTIVE KEY, never currentWaterfallTraceId: a pass-scoped entry is
      // stored under "<trace>|<pass>", so keying the re-render on the bare trace
      // id renders whichever pass happened to be cached under "<trace>|" — or
      // nothing at all, silently leaving the other tab's body on screen.
      const data = activePromptKey ? promptCache[activePromptKey] : null;
      if (data) renderPromptTab(data);
    }

    function closePromptModal(event) {
      if (event && event.target !== event.currentTarget) return;
      document.getElementById('promptModalBackdrop').classList.remove('visible');
      // activePromptKey means "the prompt currently on screen", and after a
      // close there is none — left set, it kept switchPromptTab and
      // jumpToSection able to repaint a dismissed prompt from a stale key.
      // NOT reachable by pointer today: both entry points are buttons inside
      // the backdrop, which is display:none while hidden. This is the state
      // staying honest, so the next affordance on those functions inherits a
      // cleared key rather than the last trace's. The cache is untouched.
      // (No backticks in this string: it lives inside a template literal.)
      activePromptKey = null;
    }

    function fmtCharCount(n) {
      if (n >= 1000) return (n / 1000).toFixed(1) + 'k chars';
      return n + ' chars';
    }

    // Close modal on Escape
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closePromptModal();
    });
  `;
}
