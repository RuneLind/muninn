/** The numbers over the last day on /traces. */
import { summaryTilesHtml } from "./summary-tiles.ts";

export function tracesStatsHtml(): string {
  return summaryTilesHtml("statsBar", [
    { label: "Traces (24h)", value: "-", id: "statTotal" },
    { label: "Avg duration", value: "-", id: "statAvg" },
    { label: "Failed runs (24h)", value: "-", id: "statErrors", sub: "", subId: "statSlept", onclick: "showFailed()", title: "Show these runs" },
    { label: "Trace types", value: "-", id: "statByName" },
  ]);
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
