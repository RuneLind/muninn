/** Traces stats bar — 4 stat cards showing 24h summary */
export function tracesStatsStyles(): string {
  return `
    /* Stats Bar */
    .stats-bar {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 12px;
      padding: 16px 24px;
    }
    .stat-card {
      background: linear-gradient(135deg, var(--bg-surface) 0%, var(--bg-gradient-end) 100%);
      border: 1px solid var(--border-primary);
      border-radius: 10px;
      padding: 16px;
    }
    .stat-value { color: var(--text-primary); font-weight: 700; font-size: 24px; }
    button.stat-card { font: inherit; text-align: left; cursor: pointer; }
    button.stat-card:hover, button.stat-card:focus-visible { border-color: var(--accent); }
    button.stat-card .stat-label { display: block; }
    .stat-note { color: var(--text-muted); font-size: 12px; margin-left: 4px; }
    .stat-label { color: var(--text-dim); font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; margin-top: 4px; }
  `;
}

export function tracesStatsHtml(): string {
  return `
  <div class="stats-bar" id="statsBar">
    <div class="stat-card"><div class="stat-value" id="statTotal">-</div><div class="stat-label">Traces (24h)</div></div>
    <div class="stat-card"><div class="stat-value" id="statAvg">-</div><div class="stat-label">Avg Duration</div></div>
    <button type="button" class="stat-card" onclick="showFailed()" title="Show these runs"><span class="stat-value" id="statErrors">-</span> <span class="stat-note" id="statSlept"></span><span class="stat-label">Failed runs (24h)</span></button>
    <div class="stat-card"><div class="stat-value" id="statByName">-</div><div class="stat-label">Trace Types</div></div>
  </div>`;
}

export function tracesStatsScript(): string {
  return `
    let statsAsked = 0, statsShown = 0, statsQuery = ''; // as in loadTraces
    async function loadStats() {
      const ask = ++statsAsked;
      try {
        const bot = selectedBot;
        const params = bot ? '?bot=' + bot : '';
        statsQuery = params;
        const res = await fetch('/api/trace-stats' + params);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const stats = await res.json();
        if (params !== statsQuery || ask < statsShown) return;
        statsShown = ask;
        document.getElementById('statTotal').textContent = stats.totalTraces;
        document.getElementById('statAvg').textContent = fmtDuration(stats.avgDurationMs);
        document.getElementById('statErrors').textContent = stats.errorCount;
        document.getElementById('statSlept').textContent = stats.sleptCount ? stats.sleptCount + ' because the machine slept' : '';
        const types = Object.keys(stats.byName || {}).length;
        document.getElementById('statByName').textContent = types;
      } catch (e) { console.error('Failed to load stats', e); }
    }
  `;
}
