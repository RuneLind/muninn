/** Traces list — table of trace rows with status badges and token info */
import { MARK, MARK_ERROR, UNSEEN, twoLineRow } from "../shared-styles.ts";

export function tracesListStyles(): string {
  return `
    /* Trace List */
    .content { padding: 0 var(--phone-side, 24px) 24px; }
    .trace-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
    }
    .trace-table th {
      text-align: left;
      padding: 10px 12px;
      color: var(--text-muted);
      font-weight: 500;
      font-size: 12px;
      border-bottom: 1px solid var(--border-primary);
    }
    .trace-table td {
      padding: 10px 12px;
      border-bottom: 1px solid var(--border-subtle);
      white-space: nowrap;
    }
    /* Name, Backend and Status hold several parts and may break between them, a job's name at a hyphen. */
    .trace-table tr[data-trace] > td:is(:nth-child(2), :nth-child(5), :nth-child(7)), .trace-table tr[data-trace] > td:nth-child(2) .badge { white-space: normal; }
    .tick-hint, .backend-cell > span { display: inline-block; white-space: nowrap; }
    .trace-table .long { display: inline-block; min-width: 8ch; white-space: normal; overflow-wrap: anywhere; }
    .unit { display: none; }
    .trace-table tr { cursor: pointer; transition: background 0.15s; }
    .trace-table tr:hover { background: color-mix(in srgb, var(--accent) 5%, transparent); }
    .trace-table tr.expanded { background: color-mix(in srgb, var(--accent) 8%, transparent); }

    .badge { ${MARK} display: inline-block; font-size: 12px; }
    .badge-ok { background: color-mix(in srgb, var(--status-success) 15%, transparent); color: var(--ink-success); }
    .badge-error { ${MARK_ERROR} }
    .badge-name { background: color-mix(in srgb, var(--accent) 15%, transparent); color: var(--accent-light); }
    .badge-bot { background: color-mix(in srgb, var(--status-warning) 15%, transparent); color: var(--ink-warning); }

    .tokens { color: var(--text-muted); font-size: 12px; }
    .badge-tools { background: color-mix(in srgb, var(--status-tool) 15%, transparent); color: var(--ink-tool); margin-left: 6px; }
    .backend-cell { font-size: 12px; color: var(--text-muted); }
    .backend-connector { color: var(--accent-light); font-weight: 500; }
    .backend-model { color: var(--text-dim); }
    /* Work-unit naming on scheduler ticks */
    .badge-unit { background: color-mix(in srgb, var(--accent) 10%, transparent); color: var(--text-muted); margin-left: 4px; }
    .tick-hint { color: var(--text-muted); font-size: 11px; margin-left: 6px; }

    .empty { color: var(--text-faint); text-align: center; padding: 40px; font-size: 14px; }

    @media (max-width: 1100px) {
      .trace-table > * > tr > :is(th, td) { padding: 10px 3px; }
      /* A model's usual name keeps its line; one over 24 letters may break at a hyphen. */
      .backend-cell > .backend-model.mid { white-space: normal; }
    }
    /* A person's name breaks at a space, or with wide letters the list goes past its margin. */
    @media (max-width: 1000px) { .trace-table tr[data-trace] > td:nth-child(4) { white-space: normal; } }
    @media (max-width: 900.98px) {
      /* A run is two lines: when, what, how long and how it went; under it the rest, small. */
      .trace-table, .trace-table > tbody, #waterfallHostRow, .trace-table td.waterfall-host-cell, .trace-table > tbody > tr:has(> .empty), .trace-table > tbody > tr > .empty { display: block; }
      .trace-table > thead, .trace-table > tbody > tr > td.none { ${UNSEEN} }
      ${twoLineRow(".trace-table tr[data-trace]")}
      .trace-table tr[data-trace] { border-bottom: 1px solid var(--border-subtle); }
      .trace-table tr[data-trace] > td { padding: 0; border: 0; }
      .trace-table tr[data-trace] > td:nth-child(2) { flex: 1 1 90px; display: flex; flex-wrap: wrap; align-items: baseline; row-gap: 3px; }
      .trace-table tr[data-trace] > td:nth-child(7) { margin-left: auto; }
      .trace-table tr[data-trace] > td:is(:nth-child(3), :nth-child(4), :nth-child(5), :nth-child(8), :nth-child(9)) { order: 1; font-size: 12px; color: var(--text-muted); }
      .trace-table tr[data-trace] :is(.badge, .backend-model) { white-space: normal; overflow-wrap: anywhere; }
      .trace-table .badge-tools { margin-left: 0; }
      .unit { display: inline; }
    }
    /* Beside a day with its time in two lines, the name has room and the status stays on its line. */
    @media (max-width: 350px) { .trace-table tr[data-trace] > td:first-child { width: min-content; white-space: normal; } }
  `;
}

export function tracesListHtml(): string {
  return `
    <table class="trace-table">
      <thead>
        <tr>
          <th>Time</th>
          <th>Name</th>
          <th>Bot</th>
          <th>User</th>
          <th>Backend</th>
          <th>Duration</th>
          <th>Status</th>
          <th>Tools</th>
          <th>Tokens</th>
        </tr>
      </thead>
      <tbody id="traceList"></tbody>
    </table>`;
}

export function tracesListScript(): string {
  return `
    function fmtTime(epochMs) {
      return new Date(epochMs).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    }
    function fmtDate(epochMs) {
      const d = new Date(epochMs);
      const today = new Date();
      if (d.toDateString() === today.toDateString()) return fmtTime(epochMs);
      return d.toLocaleDateString('en-GB', { month: 'short', day: 'numeric' }) + ' ' + fmtTime(epochMs);
    }
    // NB: don't name this fmtTokens — the bundled helpers-browser.ts assigns a
    // number-taking fmtTokens onto globalThis, which would shadow a local
    // declaration here and render '[object Object]' in the tokens cell.
    function fmtTokensCell(attrs) {
      const input = attrs?.inputTokens || attrs?.input_tokens || 0;
      const output = attrs?.outputTokens || attrs?.output_tokens || 0;
      if (!input && !output) return '';
      return esc(fmtTokens(input)) + '<span class="unit"> in</span> / ' + esc(fmtTokens(output)) + '<span class="unit"> out</span>';
    }

    // Requests can overlap. An answer is shown when it is to the question the page asks now, and no
    // newer answer is on the page; so a newer request that fails does not cost an older answer.
    let tracesAsked = 0, tracesShown = 0, tracesQuery = '';
    async function loadTraces() {
      const ask = ++tracesAsked;
      try {
        const name = document.getElementById('filterName').value;
        const bot = selectedBot;
        const params = new URLSearchParams();
        params.set('limit', PAGE_SIZE);
        params.set('offset', currentPage * PAGE_SIZE);
        if (name) params.set('name', name);
        if (bot) params.set('bot', bot);
        if (document.getElementById('filterFailed').checked) params.set('failed', '1');

        const query = tracesQuery = params.toString();
        const res = await fetch('/api/traces?' + query);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const { traces } = await res.json();
        if (query !== tracesQuery || ask < tracesShown) return;
        tracesShown = ask;
        renderTraceList(traces);
        document.getElementById('pageInfo').textContent = 'Page ' + (currentPage + 1);
        document.getElementById('prevBtn').disabled = currentPage === 0;
        document.getElementById('nextBtn').disabled = traces.length < PAGE_SIZE;
      } catch (e) { console.error('Failed to load traces', e); }
    }

    function connectorLabel(type) {
      // Mirrors getConnectorLabel() in src/observability/agent-status.ts so the
      // traces list reads the same as the live status header / progress overlay.
      if (type === 'copilot-sdk') return 'Copilot SDK';
      if (type === 'claude-sdk') return 'Claude SDK';
      if (type === 'openai-compat') return 'OpenAI';
      if (type === 'mixed') return 'Mixed';
      // Haiku-router backend values (cli/anthropic/copilot/vertex) — NOT ConnectorType
      // values. Router-backed rows (interest_profile, goal reminder/check-in, and
      // task reminder/custom — all now stamp the ACTUAL backend that ran) put these
      // on the row's connector, so they need their own mapping. 'cli' already
      // collapses to 'Claude Code' via the fallthrough, but 'anthropic'/'copilot'
      // would otherwise mislabel as 'Claude Code' — this function's fallthrough
      // IS 'Claude Code', so an unmapped backend does not read as unknown, it
      // reads as the WRONG one. A backend added to the router belongs here.
      if (type === 'anthropic') return 'Anthropic API';
      if (type === 'copilot') return 'Copilot SDK';
      if (type === 'vertex') return 'Vertex AI';
      return 'Claude Code';
    }
    function fmtBackend(attrs) {
      const connector = attrs?.connector;
      const model = attrs?.model ?? attrs?.requestedModel;
      if (!connector && !model) {
        // No model ran. If the tick's due watchers were all quiet-hours
        // skipped, say so — a blank cell reads as "something went wrong".
        // Model-call legibility (stamped by the watcher runner): a failed
        // attempt is the actionable signal, so it beats the quiet-hours label
        // when a tick carries both; all three beat an ambiguous dash.
        if (attrs?.modelErrors) return '<span class="badge badge-error" title="' + esc(String(attrs.modelErrors)) + ' model call(s) failed (timeout / crash / unparseable output) — the run completed without a usable model response">model call failed</span>';
        if (attrs?.quietSkips) return '<span class="badge badge-quiet" title="' + esc(String(attrs.quietSkips)) + ' due watcher(s) skipped by quiet hours — no model call ran">quiet hours</span>';
        if (attrs?.noModelCall) return '<span class="badge badge-quiet" title="Run completed without invoking a model — nothing new to score/summarize this tick">no model call</span>';
        return '';
      }
      const parts = [];
      if (connector) parts.push('<span class="backend-connector">' + esc(connectorLabel(connector)) + '</span>');
      if (model) parts.push('<span class="backend-model' + (model.length > 30 ? ' long' : model.length > 24 ? ' mid' : '') + '">(' + esc(model) + ')</span>');
      return '<span class="backend-cell">' + parts.join(' ') + '</span>';
    }

    function fmtName(t) {
      const nameBadge = '<span class="badge badge-name">' + esc(t.name) + '</span>';
      // Only scheduler ticks are renamed — every other root (chat, capture,
      // factcheck, goal_*) renders exactly as before.
      if (t.name !== 'scheduler_tick') return nameBadge;
      const raw = t.attributes?.workUnits;
      if (!Array.isArray(raw) || raw.length === 0) return nameBadge;
      // Dedupe client-side — the SQL rollup stays a faithful per-span list, and
      // a tick can legitimately run two spans of the same name.
      const units = [];
      for (const u of raw) if (!units.includes(u)) units.push(u);
      if (units.length === 1) {
        // The overwhelmingly common case: one work unit per tick. Name the row
        // after it, keeping a muted hint that it was scheduler-born.
        return '<span class="badge badge-name" title="scheduler_tick">' + esc(units[0]) + '</span>' +
          '<span class="tick-hint">tick</span>';
      }
      // Cap the chip run so a busy tick can't blow out the Name column.
      const MAX_UNIT_CHIPS = 3;
      const shown = units.slice(0, MAX_UNIT_CHIPS);
      const overflow = units.length - shown.length;
      return nameBadge +
        shown.map(u => '<span class="badge badge-unit">' + esc(u) + '</span>').join('') +
        (overflow > 0
          ? '<span class="tick-hint" title="' + esc(units.join(', ')) + '">+' + overflow + '</span>'
          : '');
    }

    function fmtStatus(t) {
      const f = t.failure;
      const status = '<span class="badge badge-' + esc(t.status) + '">' + esc(t.status) + '</span>';
      if (!f || (f.own && f.kind === 'failed')) return status;
      const why = f.kind === 'slept' ? 'Failed because the machine slept' : 'Failed';
      const title = esc(why + (f.steps.length ? ': ' + f.steps.join(', ') : ''));
      const badge = f.kind === 'slept'
        ? '<span class="badge badge-quiet" title="' + title + '">slept</span>'
        : '<span class="badge badge-error" title="' + title + '">failed step</span>';
      return f.own ? badge : status + ' ' + badge;
    }

    function renderTraceList(traces) {
      const tbody = document.getElementById('traceList');
      // The waterfall panel may currently be docked inside a row we're about
      // to replace — park it back on .content first so this innerHTML reset
      // doesn't take it down with the old rows. refreshWaterfallPlacement()
      // re-docks it under the re-rendered row afterwards.
      if (typeof parkWaterfallAtTop === 'function') parkWaterfallAtTop();

      if (traces.length === 0) {
        const colspan = document.querySelectorAll('.trace-table thead th').length;
        tbody.innerHTML = '<tr><td colspan="' + colspan + '" class="empty">No traces found</td></tr>';
        return;
      }
      tbody.innerHTML = traces.map(t => {
        // Find token info from child spans' attributes
        const tokens = fmtTokensCell(t.attributes);
        const toolCount = t.attributes?.toolCount || 0;
        const toolsBadge = toolCount > 0
          ? '<span class="badge badge-tools">' + toolCount + '<span class="unit"> tool' + (toolCount === 1 ? '' : 's') + '</span></span>'
          : '';
        // .none is out of sight where a run is two lines.
        const cell = (html, empty) => html ? '<td>' + html + '</td>' : '<td class="none">' + empty + '</td>';
        const user = String(t.username || t.userId || '');
        const dash = '<span style="color:var(--text-disabled)">-</span>';
        // Stored values (a Telegram first_name is the username when there is no
        // @handle) go into innerHTML, so every data field is escaped; the trace id
        // reaches the handler through the dataset, never compiled into it.
        return '<tr onclick="loadWaterfall(this.dataset.trace)" data-trace="' + esc(t.traceId) + '">' +
          '<td>' + fmtDate(t.startedAt) + '</td>' +
          '<td>' + fmtName(t) + '</td>' +
          cell(t.botName ? '<span class="badge badge-bot">' + esc(t.botName) + '</span>' : '', '-') +
          cell(user.length > 20 ? '<span class="long">' + esc(user) + '</span>' : esc(user), '-') +
          cell(fmtBackend(t.attributes), dash) +
          cell(t.durationMs == null ? '' : fmtDuration(t.durationMs), '-') +
          '<td>' + fmtStatus(t) + '</td>' +
          cell(toolsBadge, dash) +
          '<td class="tokens' + (tokens ? '' : ' none') + '">' + tokens + '</td>' +
          '</tr>';
      }).join('');
      if (typeof refreshWaterfallPlacement === 'function') refreshWaterfallPlacement();
    }
  `;
}
