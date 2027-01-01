import { MARK, MARK_ERROR, SHARED_STYLES, UNSEEN, renderNav, twoLineRow } from "./shared-styles.ts";
import { pageHeaderHtml, pageHeaderStyles } from "./components/page-header.ts";
import { summaryTilesHtml } from "./components/summary-tiles.ts";
import { botSelectorStyles, botSelectorHtml } from "./components/bot-selector.ts";
import { helpersClientScript } from "./components/helpers-client.ts";

export async function renderLogsPage(): Promise<string> {
  const helpers = await helpersClientScript();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <title>Muninn - Logs</title>
  <style>
    ${SHARED_STYLES}
    ${botSelectorStyles()}

    ${pageHeaderStyles()}

    /* Filters */
    .filters {
      padding: 8px var(--phone-side, 24px);
      display: flex;
      gap: 12px;
      align-items: center;
      flex-wrap: wrap;
    }
    .filters select, .filters input[type="text"] {
      background: var(--bg-surface);
      border: 1px solid var(--border-secondary);
      color: var(--text-secondary);
      padding: 6px 10px;
      border-radius: 6px;
      font-size: 13px;
      max-width: 100%;
    }
    .filters select:focus, .filters input:focus { outline: none; border-color: var(--accent); }

    .level-pills { display: flex; flex-wrap: wrap; gap: 4px; }
    .level-pill {
      padding: 4px 10px;
      border-radius: 14px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      border: 1px solid transparent;
      transition: all 0.2s;
      user-select: none;
    }
    .level-pill[data-level="info"] { background: color-mix(in srgb, var(--status-success) 15%, transparent); color: var(--ink-success); border-color: color-mix(in srgb, var(--status-success) 30%, transparent); }
    .level-pill[data-level="warning"] { background: color-mix(in srgb, var(--status-warning) 15%, transparent); color: var(--ink-warning); border-color: color-mix(in srgb, var(--status-warning) 30%, transparent); }
    .level-pill[data-level="error"] { background: color-mix(in srgb, var(--status-error) 15%, transparent); color: var(--ink-error); border-color: color-mix(in srgb, var(--status-error) 30%, transparent); }
    .level-pill[data-level="debug"] { background: color-mix(in srgb, var(--status-cyan) 15%, transparent); color: var(--ink-cyan); border-color: color-mix(in srgb, var(--status-cyan) 30%, transparent); }
    .level-pill[data-level="fatal"] { background: color-mix(in srgb, var(--status-magenta) 15%, transparent); color: var(--ink-magenta); border-color: color-mix(in srgb, var(--status-magenta) 30%, transparent); }
    /* Off is a broken line too: forced colours take the ground and the colour away. */
    .level-pill:not(.active) { background: transparent; color: var(--text-muted); border: 1px dashed var(--border-secondary); }

    .filter-count { color: var(--text-faint); font-size: 12px; white-space: nowrap; }

    .tail-label {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--text-dim);
      cursor: pointer;
      user-select: none;
    }

    /* Log Table */
    .content { padding: 0 var(--phone-side, 24px) 24px; }
    .log-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
    }
    .log-table th {
      text-align: left;
      padding: 10px 12px;
      color: var(--text-muted);
      font-weight: 500;
      font-size: 12px;
      border-bottom: 1px solid var(--border-primary);
      position: sticky;
      top: 0;
      background: var(--bg-page);
      z-index: 1;
    }
    .log-table td {
      padding: 8px 12px;
      border-bottom: 1px solid var(--border-subtle);
      vertical-align: baseline;
    }
    .log-table tr.log-row { cursor: pointer; transition: background 0.15s; }
    .log-table tr.log-row:hover { background: color-mix(in srgb, var(--accent) 5%, transparent); }
    .log-table tr.log-row.expanded { background: color-mix(in srgb, var(--accent) 8%, transparent); }

    .log-detail {
      display: none;
      background: var(--bg-panel);
    }
    .log-detail.visible { display: table-row; }
    .log-detail td {
      padding: 12px 16px;
      border-bottom: 1px solid var(--border-primary);
    }
    .log-detail pre {
      background: var(--bg-page);
      padding: 10px;
      border-radius: 6px;
      overflow-x: auto;
      color: var(--text-tertiary);
      font-size: 11px;
      line-height: 1.5;
      white-space: pre-wrap;
      word-break: break-word;
      margin: 0;
    }
    .log-detail .detail-message {
      color: var(--text-secondary);
      font-size: 13px;
      margin-bottom: 8px;
      line-height: 1.5;
    }
    .log-detail .detail-label {
      color: var(--text-dim);
      font-size: 12px;
      margin-top: 10px;
      margin-bottom: 4px;
    }

    .badge { ${MARK} display: inline-block; font-size: 12px; }
    .badge-info { background: color-mix(in srgb, var(--status-success) 15%, transparent); color: var(--ink-success); }
    .badge-warning { background: color-mix(in srgb, var(--status-warning) 15%, transparent); color: var(--ink-warning); box-shadow: inset 0 0 0 1px var(--status-warning); }
    .badge-error { ${MARK_ERROR} }
    .badge-debug { background: color-mix(in srgb, var(--status-cyan) 15%, transparent); color: var(--ink-cyan); }
    .badge-fatal { ${MARK_ERROR} background: var(--status-magenta); }
    .badge-bot { background: color-mix(in srgb, var(--status-warning) 15%, transparent); color: var(--ink-warning); }
    .badge-category { background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--ink-accent); }

    /* No width of its own, so the row's other cells take theirs and it takes the rest. */
    .msg-text {
      width: 100%;
      max-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    @media (max-width: 900.98px) {
      /* A line of the log is two: when, how bad and where from; under it the message, whole. */
      .log-table thead, .log-row > td.none { ${UNSEEN} }
      ${twoLineRow(".log-table tr.log-row")}
      .log-table tr.log-row { border-bottom: 1px solid var(--border-subtle); }
      .log-row > td { padding: 0; border: 0; font-size: 12px; }
      .log-row .badge { white-space: normal; overflow-wrap: anywhere; }
      .msg-text { max-width: none; white-space: normal; overflow-wrap: anywhere; }
      .log-row > td.msg-text { font-size: 14px; line-height: 1.4; }
      /* The row holds the whole message, so an opened line does not repeat it. */
      .log-detail .detail-message, .log-detail td:not(:has(pre)) { display: none; }
    }

    .empty { color: var(--text-faint); text-align: center; padding: 40px; font-size: 14px; }
  </style>
</head>
<body>
  ${renderNav("logs", { headerLeftExtra: botSelectorHtml() })}

  <div class="page-top">
    ${pageHeaderHtml({ title: "Logs", lead: "What the program wrote while it worked." })}
    ${summaryTilesHtml("statsBar", [
      { label: "Total entries", value: "-", id: "statTotal" },
      { label: "Errors", value: "-", id: "statErrors" },
      { label: "Categories", value: "-", id: "statCategories" },
      { label: "Bots", value: "-", id: "statBots" },
    ])}
  </div>

  <div class="filters">
    <select id="dateSelect" onchange="loadEntries()">
      <option value="">Loading...</option>
    </select>

    <div class="level-pills" id="levelPills">
      <span class="level-pill active" data-level="info">Info</span>
      <span class="level-pill active" data-level="warning">Warning</span>
      <span class="level-pill active" data-level="error">Error</span>
      <span class="level-pill active" data-level="debug">Debug</span>
      <span class="level-pill active" data-level="fatal">Fatal</span>
    </div>

    <select id="categorySelect" onchange="applyFilters()">
      <option value="">All categories</option>
    </select>

    <input type="text" id="searchInput" placeholder="Search messages..." style="width: 200px;">

    <label class="tail-label">
      <input type="checkbox" id="liveTail"> Live tail
    </label>

    <span class="filter-count" id="filterCount"></span>
  </div>

  <div class="content">
    <table class="log-table">
      <thead>
        <tr>
          <th>Time</th>
          <th>Level</th>
          <th>Category</th>
          <th>Bot</th>
          <th>Message</th>
        </tr>
      </thead>
      <tbody id="logBody"></tbody>
    </table>
  </div>

  <script>
    ${helpers}

    let allEntries = [];
    let filteredEntries = [];
    let expandedId = null; // numeric _id for stable row tracking
    let nextId = 0;
    let tailTimer = null;
    let activeLevels = new Set(['info', 'warning', 'error', 'debug', 'fatal']);
    let searchTimeout = null;

    // --- Bot selector ---
    let selectedBot = '';
    (function initBotSelector() {
      try { selectedBot = localStorage.getItem('muninn-selected-bot') || ''; } catch {}
      loadBotList();
    })();

    async function loadBotList() {
      try {
        const res = await fetch('/api/bots').then(r => r.json());
        const container = document.getElementById('botSelector');
        const bots = res.bots || [];
        container.innerHTML =
          '<button class="bot-pill' + (!selectedBot ? ' active' : '') + '" data-bot="">All Bots</button>' +
          bots.map(b =>
            '<button class="bot-pill' + (selectedBot === b ? ' active' : '') + '" data-bot="' + esc(b) + '">' + esc(b.charAt(0).toUpperCase() + b.slice(1)) + '</button>'
          ).join('');
      } catch {}
    }

    function selectBot(name) {
      selectedBot = name;
      try { localStorage.setItem('muninn-selected-bot', name); } catch {}
      document.querySelectorAll('.bot-pill').forEach(p => {
        p.classList.toggle('active', p.dataset.bot === name);
      });
      applyFilters();
    }

    document.getElementById('botSelector').addEventListener('click', (e) => {
      const pill = e.target.closest('.bot-pill');
      if (pill) selectBot(pill.dataset.bot);
    });

    // --- Level pill toggles ---
    document.getElementById('levelPills').addEventListener('click', (e) => {
      const pill = e.target.closest('.level-pill');
      if (!pill) return;
      const level = pill.dataset.level;
      if (activeLevels.has(level)) {
        activeLevels.delete(level);
        pill.classList.remove('active');
      } else {
        activeLevels.add(level);
        pill.classList.add('active');
      }
      applyFilters();
    });

    // --- Search with debounce ---
    document.getElementById('searchInput').addEventListener('input', () => {
      clearTimeout(searchTimeout);
      searchTimeout = setTimeout(applyFilters, 200);
    });

    // The log files are named by the local day, not the UTC one.
    function localToday() {
      const d = new Date(), two = (n) => String(n).padStart(2, '0');
      return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
    }

    // --- Live tail ---
    document.getElementById('liveTail').addEventListener('change', (e) => {
      if (e.target.checked) startTail();
      else stopTail();
    });

    function startTail() {
      stopTail();
      const dateSelect = document.getElementById('dateSelect');
      const today = localToday();
      if (dateSelect.value !== today) return;
      tailTimer = setInterval(pollTail, 5000);
    }

    function stopTail() {
      if (tailTimer) { clearInterval(tailTimer); tailTimer = null; }
    }

    async function pollTail() {
      const dateSelect = document.getElementById('dateSelect');
      const today = localToday();
      if (dateSelect.value !== today) { stopTail(); return; }
      if (allEntries.length === 0) return;
      const lastTs = allEntries[allEntries.length - 1].ts;
      try {
        const res = await fetch('/api/logs/tail?date=' + dateSelect.value + '&after=' + encodeURIComponent(lastTs));
        const data = await res.json();
        if (data.entries && data.entries.length > 0) {
          allEntries.push(...data.entries.map(e => ({ ...e, _id: nextId++ })));
          updateCategoryDropdown();
          applyFilters();
        }
      } catch {}
    }

    // --- Load dates ---
    async function loadDates() {
      try {
        const res = await fetch('/api/logs/dates');
        const data = await res.json();
        const select = document.getElementById('dateSelect');
        if (!data.dates || data.dates.length === 0) {
          select.innerHTML = '<option value="">No logs found</option>';
          return;
        }
        const today = localToday();
        select.innerHTML = data.dates.map((d, i) =>
          '<option value="' + esc(d) + '"' + (i === 0 ? ' selected' : '') + '>' + esc(d) + (d === today ? ' (today)' : '') + '</option>'
        ).join('');
        loadEntries();
      } catch (e) {
        console.error('Failed to load dates', e);
      }
    }

    // --- Load entries for selected date ---
    async function loadEntries() {
      const date = document.getElementById('dateSelect').value;
      if (!date) { allEntries = []; applyFilters(); return; }
      try {
        const res = await fetch('/api/logs?date=' + date);
        const data = await res.json();
        nextId = 0;
        allEntries = (data.entries || []).map(e => ({ ...e, _id: nextId++ }));
        expandedId = null;
        updateCategoryDropdown();
        applyFilters();

        // Enable/disable live tail based on date
        const today = localToday();
        const tailCheckbox = document.getElementById('liveTail');
        if (date === today) {
          tailCheckbox.disabled = false;
          if (tailCheckbox.checked) startTail();
        } else {
          tailCheckbox.checked = false;
          tailCheckbox.disabled = true;
          stopTail();
        }
      } catch (e) {
        console.error('Failed to load entries', e);
        allEntries = [];
        applyFilters();
      }
    }

    // --- Apply filters & render ---
    function applyFilters() {
      const searchText = document.getElementById('searchInput').value.toLowerCase();
      const category = document.getElementById('categorySelect').value;

      filteredEntries = allEntries.filter(e => {
        if (!activeLevels.has(e.level)) return false;
        if (category && e.category !== category) return false;
        if (selectedBot && e.botName !== selectedBot) return false;
        if (searchText) {
          const inMsg = e.message.toLowerCase().includes(searchText);
          const inProps = !inMsg && JSON.stringify(e).toLowerCase().includes(searchText);
          if (!inMsg && !inProps) return false;
        }
        return true;
      });

      updateStats();
      renderTable();
      document.getElementById('filterCount').textContent =
        'Showing ' + filteredEntries.length + ' of ' + allEntries.length;
    }

    function updateStats() {
      document.getElementById('statTotal').textContent = allEntries.length;
      const errors = allEntries.filter(e => e.level === 'error' || e.level === 'fatal').length;
      document.getElementById('statErrors').textContent = errors;
      const categories = new Set(allEntries.map(e => e.category));
      document.getElementById('statCategories').textContent = categories.size;
      const bots = new Set(allEntries.filter(e => e.botName).map(e => e.botName));
      document.getElementById('statBots').textContent = bots.size;
    }

    function updateCategoryDropdown() {
      const select = document.getElementById('categorySelect');
      const current = select.value;
      const categories = [...new Set(allEntries.map(e => e.category))].sort();
      select.innerHTML = '<option value="">All categories</option>' +
        categories.map(c => '<option value="' + esc(c) + '"' + (c === current ? ' selected' : '') + '>' + esc(c) + '</option>').join('');
    }

    function renderTable() {
      const tbody = document.getElementById('logBody');
      if (filteredEntries.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" class="empty">No log entries found</td></tr>';
        return;
      }

      // Show newest first
      const reversed = [...filteredEntries].reverse();
      const html = [];
      for (let i = 0; i < reversed.length; i++) {
        const e = reversed[i];
        const isExpanded = expandedId === e._id;
        const time = fmtTime(e.ts);
        const safeLevel = esc(e.level);

        html.push(
          '<tr class="log-row' + (isExpanded ? ' expanded' : '') + '" onclick="toggleRow(' + e._id + ')">' +
            '<td style="white-space:nowrap;color:var(--text-muted)">' + time + '</td>' +
            '<td><span class="badge badge-' + safeLevel + '">' + safeLevel + '</span></td>' +
            '<td><span class="badge badge-category">' + esc(e.category) + '</span></td>' +
            '<td' + (e.botName ? '' : ' class="none"') + '>' + (e.botName ? '<span class="badge badge-bot">' + esc(e.botName) + '</span>' : '<span style="color:var(--text-disabled)">-</span>') + '</td>' +
            '<td class="msg-text">' + esc(e.message) + '</td>' +
          '</tr>'
        );

        html.push(
          '<tr class="log-detail' + (isExpanded ? ' visible' : '') + '">' +
            '<td colspan="5">' +
              '<div class="detail-message">' + esc(e.message) + '</div>' +
              renderProperties(e) +
            '</td>' +
          '</tr>'
        );
      }
      tbody.innerHTML = html.join('');
    }

    function renderProperties(entry) {
      const skip = new Set(['ts', 'level', 'category', 'message', '_id']);
      const props = {};
      let hasProps = false;
      for (const [k, v] of Object.entries(entry)) {
        if (!skip.has(k)) { props[k] = v; hasProps = true; }
      }
      if (!hasProps) return '';
      return '<div class="detail-label">Properties</div>' +
        '<pre>' + esc(JSON.stringify(props, null, 2)) + '</pre>';
    }

    function toggleRow(id) {
      expandedId = expandedId === id ? null : id;
      renderTable();
    }

    function fmtTime(isoStr) {
      const d = new Date(isoStr);
      return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) +
        '.' + String(d.getMilliseconds()).padStart(3, '0');
    }

    // --- Init ---
    loadDates();
  </script>
</body>
</html>`;
}
