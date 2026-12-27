import { SHARED_STYLES, renderNav } from "./shared-styles.ts";
import { buildHashMetaTag, getDashboardBuildHash } from "../dashboard-build-hash.ts";
import { botSelectorStyles, botSelectorHtml } from "./components/bot-selector.ts";
import { helpersClientScript } from "./components/helpers-client.ts";
import { pageHeaderHtml, pageHeaderStyles } from "./components/page-header.ts";
import { tracesStatsHtml, tracesStatsScript } from "./components/traces-stats.ts";
import { tracesFiltersStyles, tracesFiltersHtml, tracesPaginationHtml, tracesFiltersScript } from "./components/traces-filters.ts";
import { tracesListStyles, tracesListHtml, tracesListScript } from "./components/traces-list.ts";
import {
  tracesWaterfallStyles,
  tracesWaterfallHtml,
  tracesWaterfallClientScript,
} from "./components/traces-waterfall.ts";
import { tracesPromptModalStyles, tracesPromptModalHtml, tracesPromptModalScript } from "./components/traces-prompt-modal.ts";
import { searchTraceDetailStyles, searchTraceDetailScript } from "./components/search-trace-detail.ts";
import { toolDetailRenderersStyles, toolDetailRenderersScript } from "./components/tool-detail-renderers.ts";

export async function renderTracesPage(): Promise<string> {
  const [helpers, waterfallScript, buildHash] = await Promise.all([
    helpersClientScript(),
    tracesWaterfallClientScript(),
    getDashboardBuildHash(),
  ]);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  ${buildHashMetaTag(buildHash)}
  <title>Muninn - Traces</title>
  <style>
    ${SHARED_STYLES}
    ${botSelectorStyles()}
    ${pageHeaderStyles()}
    ${tracesFiltersStyles()}
    ${tracesListStyles()}
    ${tracesWaterfallStyles()}
    ${tracesPromptModalStyles()}
    ${searchTraceDetailStyles()}
    ${toolDetailRenderersStyles()}
  </style>
</head>
<body>
  ${renderNav("traces", { headerLeftExtra: botSelectorHtml() })}

  <div class="page-top">
    ${pageHeaderHtml({ title: "Traces", lead: "What muninn has run, newest first. Open one to see its steps." })}
    ${tracesStatsHtml()}
  </div>
  ${tracesFiltersHtml()}

  <div class="content">
    ${tracesWaterfallHtml()}
    ${tracesListHtml()}
    ${tracesPaginationHtml()}
  </div>

  ${tracesPromptModalHtml()}

  <script>
    ${helpers}
    ${tracesListScript()}
    ${tracesStatsScript()}
    ${tracesFiltersScript()}
    ${searchTraceDetailScript()}
    ${toolDetailRenderersScript()}
    ${waterfallScript}
    ${tracesPromptModalScript()}

    // --- Bot selector (synced with dashboard via localStorage) ---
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
      currentPage = 0;
      loadTraces();
      loadStats();
    }

    document.getElementById('botSelector').addEventListener('click', (e) => {
      const pill = e.target.closest('.bot-pill');
      if (pill) selectBot(pill.dataset.bot);
    });

    // Deep-link: /traces#<traceId> opens that trace's waterfall, and
    // #<traceId>/prompt[/<pass>] opens the prompt modal on top of it — the link
    // shape a /summaries doc-panel control will offer while a capture's trace is
    // still alive (that control is a later PR; nothing links here yet).
    // loadWaterfall fetches the trace by id directly, so it works even when the
    // row isn't on the loaded first page (placeWaterfallAfterRow then parks the
    // panel at the top); when the row IS present we also scroll it into view.
    //
    // The modal is opened only AFTER loadWaterfall resolves: it reads
    // currentWaterfallTraceId, which that call is what sets.
    //
    // Every branch says what the modal should be, including the ones that open
    // nothing — this runs on every hashchange, so BACK from
    // #<id>/prompt/<pass> to #<id> arrives here asking for no prompt, and a
    // branch that only ever opened left the modal standing over a fragment that
    // no longer mentions it. A fragment that parses to nothing (a junk id, an
    // empty hash) is the same case: it asks for no modal.
    //
    // Read-only. Nothing on this page WRITES location.hash — the fragment
    // arrives from an external link — and this stays a reader.
    function openTraceFromHash() {
      var target = parseTraceHash(location.hash || '');
      if (!target) { closePromptModal(); return; }
      var loaded = loadWaterfall(target.traceId);
      if (target.prompt) {
        Promise.resolve(loaded).then(function () { openPromptModal(target.pass); });
      } else {
        closePromptModal();
      }
      var row = document.querySelector('tr[data-trace="' + target.traceId + '"]');
      if (row && row.scrollIntoView) row.scrollIntoView({ block: 'center' });
    }

    // Init
    loadFilters();
    loadStats();
    loadTraces().then(openTraceFromHash);
    startAutoRefresh();
    window.addEventListener('hashchange', openTraceFromHash);
  </script>
</body>
</html>`;
}
