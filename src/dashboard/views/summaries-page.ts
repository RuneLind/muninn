import { PAGE_TITLE, SHARED_STYLES, renderNav } from "./shared-styles.ts";
import { docPanelHtml } from "./components/doc-panel.ts";
import { MARKED_SCRIPT } from "./components/marked-script.ts";
import {
  tracesPromptModalStyles,
  tracesPromptModalHtml,
  tracesPromptModalScript,
} from "./components/traces-prompt-modal.ts";
import { helpersClientScript } from "./components/helpers-client.ts";
import { clientSourcesJson } from "../../summaries/sources.ts";
import { resolveSummariesDeleteTarget } from "../../summaries/delete-target.ts";
import { getWikiRegistry } from "../../wiki/registry-memo.ts";
import { isReadonlyWikiRoot, isWikiReadonly } from "../../wiki/readonly.ts";
import { clientDomainMapJson } from "../../summaries/domain.ts";
import { getAuthorTierThresholds } from "../../summaries/author-scores.ts";
import {
  sumSubmitFormStyles,
  sumSubmitFormHtml,
  sumSubmitFormScript,
  captureUrlFormHtml,
  type CapturePickerOption,
} from "./components/sum-submit-form.ts";
import { SHIPPED_CAPTURE_PRESETS, capturePresetOptions } from "../../summaries/presets.ts";
import { CAPTURE_LANGS } from "../../summaries/language.ts";
import { sumJobCardStyles, sumJobCardHtml, sumJobCardScript } from "./components/sum-job-card.ts";
import { VIMEO_MAX_DURATION_SEC } from "../../vimeo/limits.ts";
import { sumCandidatesStyles, sumCandidatesHtml, sumCandidatesScript } from "./components/sum-candidates.ts";
import { sumOutcomesStyles, sumOutcomesHtml, sumOutcomesScript } from "./components/sum-outcomes.ts";
import { sumStatsStyles, sumStatsHtml, sumStatsScript } from "./components/sum-stats.ts";
import { sumShelfStyles, sumShelfHtml, sumShelfScript } from "./components/sum-shelf.ts";
import { sumArticleLibraryStyles, sumArticleLibraryHtml, sumArticleLibraryScript } from "./components/sum-article-library.ts";
import { sumLatestRailStyles, sumLatestRailScript } from "./components/sum-latest-rail.ts";
import { sumReaderStyles, sumReaderScript } from "./components/sum-reader.ts";
import { sumFactcheckStyles, sumFactcheckClientScript } from "./components/sum-factcheck.ts";
import { sumLinksStyles, sumLinksClientScript } from "./components/sum-links.ts";
import { sumNewClientScript, sumNewStyles } from "./components/sum-new.ts";
import { sumDiscoverStyles, sumDiscoverClientScript } from "./components/sum-discover.ts";
import { shareDialogStyles } from "./components/wiki-share-dialog.ts";
import { shareDialogClientScript } from "./components/share-dialog-client.ts";
import { agentPresenceStyles, agentPresenceHtml, agentPresenceScript } from "./components/agent-presence.ts";
import {
  sectionTabsStyles,
  sectionTabsHtml,
  sectionTabsScript,
  type SectionTabsConfig,
} from "./components/section-tabs.ts";

// The summaries page mounts its own tab bar (independent of the main dashboard's).
// Submit form + job card stay ABOVE the tabs — cross-cutting affordances a job can
// stream into regardless of which panel is active. `padded: false` because the tabs
// live inside the already-padded `.page-content` column.
const SUMMARIES_TABS: SectionTabsConfig = {
  tabs: [
    { id: "candidates", label: "Inbox" },
    { id: "shelf", label: "Shelf" },
    { id: "calibration", label: "Calibration" },
    { id: "stats", label: "Stats" },
  ],
  storageKey: "muninn-active-tab-summaries",
  defaultTab: "candidates",
  contentSelector: ".sum-tab-content",
  padded: false,
  // The old Recently Added + Library tabs merged into Shelf — a returning browser
  // whose saved/hash tab was one of those lands on Shelf, not the default.
  aliases: { recently: "shelf", library: "shelf" },
};

export interface SummariesPageOptions {
  /**
   * The summary kinds the URL field's picker offers — the SUMMARIZER bot's
   * resolved preset set, which the route computes (`resolveCapturePresets` over
   * that bot's `prompts` AND its `connector`, so a per-bot
   * `captureSummary.<id>.md` is a kind the reader can pick and an opus kind
   * is not offered where the connector cannot run it). The default is the
   * WHOLE shipped set, un-narrowed — right only for a render with no bot in
   * hand (tests); a second caller with a bot must pass the narrowed list, or
   * it re-offers `deep` on a bot that will 400 it.
   */
  captureKinds?: readonly CapturePickerOption[];
  /**
   * Whether the SUMMARIZER bot's connector can read frames (`supportsExtraDirs`)
   * — the Slides checkbox renders disabled, with the reason, when it cannot.
   * Default true, for the same no-bot render the kinds default covers.
   */
  framesSupported?: boolean;
  /** Why Slides is unavailable, when it is — picks the tick's reason (see `captureUrlFormHtml`). */
  framesBlock?: "frames_unsupported" | "cli_too_old" | null;
}

export async function renderSummariesPage(opts: SummariesPageOptions = {}): Promise<string> {
  const captureKinds = opts.captureKinds ?? capturePresetOptions(SHIPPED_CAPTURE_PRESETS);
  const helpers = await helpersClientScript();
  // The share dialog, as the STANDALONE bundle (this page composes
  // template-string scripts in one scope and cannot import). Exactly one copy
  // per page: /wiki imports the module instead and never loads this.
  const shareDialog = await shareDialogClientScript();
  // The doc panel's ✓ Fact check section + rail badges (sum-factcheck-client.ts).
  const factcheckClient = await sumFactcheckClientScript();
  // The doc panel's 🔎 Find links section (sum-links-client.ts).
  const linksClient = await sumLinksClientScript();
  // The doc panel's ▶ Find on YouTube section (sum-discover-client.ts).
  const discoverClient = await sumDiscoverClientScript();
  // What is new in each summary: the lists' share, the marks and the folds (sum-new-client.ts).
  const newClient = await sumNewClientScript();
  // Percentile cuts on the CURRENT huginn author ranking, computed once at render and
  // embedded — the page is fully server-rendered, so the X author tier badges + "Top
  // authors" filter read these directly (no extra endpoint). null when the scores file
  // is unavailable, which the client treats as "no author tiers".
  const authorTiers = await getAuthorTierThresholds();
  // The 🗑 Delete target, decided HERE and injected: `null` (no bot wiki, or a
  // read-only instance/root) renders no button at all — see delete-target.ts.
  const deleteTarget = resolveSummariesDeleteTarget(getWikiRegistry(), {
    instanceReadonly: isWikiReadonly(),
    isReadonlyRoot: isReadonlyWikiRoot,
  });
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <title>Muninn - Summaries</title>
  <style>
    ${SHARED_STYLES}

    .page-content {
      max-width: 960px;
      margin: 0 auto;
      padding: 24px var(--phone-side, 24px);
    }

    ${sumSubmitFormStyles()}
    ${sumJobCardStyles()}
    ${sectionTabsStyles(SUMMARIES_TABS)}
    ${sumCandidatesStyles()}
    ${sumShelfStyles()}
    ${sumArticleLibraryStyles()}
    ${sumLatestRailStyles()}
    ${sumReaderStyles()}
    ${sumFactcheckStyles()}
    ${sumLinksStyles()}
    ${sumDiscoverStyles()}
    ${sumNewStyles()}
    ${sumOutcomesStyles()}
    ${sumStatsStyles()}
    ${agentPresenceStyles()}

    /* Share dialog. The CSS is rendered SERVER-SIDE and the DOM module comes
       from the standalone bundle, because the bundle TREE-SHAKES
       shareDialogStyles() — it is never referenced from the browser entrypoint,
       so a page that only loads the script gets an unstyled (transparent,
       unpositioned) dialog. The e2e asserts the computed background for exactly
       that reason. */
    ${shareDialogStyles()}
    /* …and it must sit ABOVE the doc panel it opens over: .doc-overlay is
       z-index 1000 here, while the dialog ships 59/60 for /wiki (which has no
       overlay). Scoped to this page, like the 3-column .doc-panel override. */
    .wiki-share-scrim { z-index: 1001; }
    .wiki-share { z-index: 1002; }

    /* The prompt-snapshot modal the ↻ Re-run menu's "Show prompt" opens. Same
       two rules as the share dialog above: its CSS is rendered server-side, and
       it ships z-index 1000 for /traces (which has no overlay) so it has to be
       raised above the doc panel it opens over. */
    ${tracesPromptModalStyles()}
    .prompt-modal-backdrop { z-index: 1003; }

    /* Page head: title + live presence + the collapsed paste-article affordance. */
    .sum-page-head {
      display: flex;
      flex-wrap: wrap; /* the Discover + Prompts links overflowed 390 px by 43 px */
      align-items: center;
      gap: 12px;
      margin-bottom: 16px;
    }
    .sum-page-head h2 {
      ${PAGE_TITLE}
      margin: 0;
    }
    .sum-page-head .sum-presence-slot { display: inline-flex; }
    /* The margin-left:auto moved here from .paste-toggle: this link now sits
       between the presence slot and the button, so the gap belongs to whichever
       of the two comes first. */
    .prompts-link {
      margin-left: auto;
      font-size: 13px;
      color: var(--text-muted);
      text-decoration: none;
      white-space: nowrap;
    }
    .prompts-link:hover { color: var(--accent-light); }
    .prompts-link + .prompts-link { margin-left: 0; }
    .paste-toggle {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 7px 14px;
      border-radius: 8px;
      border: 1px solid color-mix(in srgb, var(--accent) 50%, transparent);
      background: color-mix(in srgb, var(--accent) 10%, transparent);
      color: var(--accent-light);
      font-size: 13px;
      font-weight: 600;
      font-family: inherit;
      cursor: pointer;
      white-space: nowrap;
    }
    .paste-toggle:hover { background: color-mix(in srgb, var(--accent) 16%, transparent); }
    #pasteFormWrap[hidden] { display: none; }

    .duplicate-banner {
      display: none;
      max-width: 960px;
      margin: 16px auto 0;
      padding: 12px 16px;
      /* Theme tokens only: --accent-dim and --text were never defined, so the
         banner was a fixed #2a2f3a in both themes and its light-theme link read
         2.65:1. --tint-purple, not --bg-surface (1.017:1 on the light page):
         fill/page 1.23 dark, 1.11 light; link 6.92 dark, 5.30 light. */
      background: var(--tint-purple);
      border-left: 3px solid var(--accent);
      color: var(--text-primary);
      border-radius: 4px;
      font-size: 14px;
    }
    .duplicate-banner.visible { display: block; }
    /* Outcome of a 🗑 Delete from the doc panel — the panel closes, so the message
       must live on the page. Same shape as the duplicate banner; tone err swaps the
       accent for the error colour. */
    .delete-notice { cursor: pointer; }
    .delete-notice.err { border-left-color: var(--status-error); }
    .delete-notice.warn { border-left-color: var(--status-warning); }
    .delete-notice a { color: var(--accent-light); }
  </style>
</head>
<body>
  ${renderNav("summaries")}

  <div class="error-banner" id="knowledgeBanner">
    Knowledge API is not available. Summarization requires an external knowledge/vector search server.
    Set <code>KNOWLEDGE_API_URL</code> in your <code>.env</code> file to connect.
  </div>

  <div class="duplicate-banner" id="duplicateBanner">
    This item has already been summarized — showing the existing summary.
  </div>

  <div class="duplicate-banner delete-notice" id="deleteNotice" role="status" title="Click to dismiss"></div>

  <div class="page-content">
    <!-- Page head: title, live presence (capture job / gardener drain), and the
         "+ Paste article" toggle that reveals the collapsed submit form. -->
    <div class="sum-page-head">
      <h2>Summaries</h2>
      <span class="sum-presence-slot">${agentPresenceHtml("sumPresence")}</span>
      <!-- Two sub-pages of this one. The header's menu has them too, as Discover and
           Capture prompts. -->
      <a class="prompts-link" id="discoverLink" href="/summaries/discover">Discover</a>
      <a class="prompts-link" id="promptsLink" href="/summaries/prompts">Prompts</a>
      <button class="paste-toggle" id="pasteToggleBtn" type="button" aria-expanded="false" aria-controls="pasteFormWrap">+ Paste article</button>
    </div>

    <!-- Capture by URL — always visible, because Vimeo has no Chrome extension
         and a link is its whole input. Sits between the head row (which carries
         the "+ Paste article" toggle) and the collapsed paste form below. -->
    ${captureUrlFormHtml({ kinds: captureKinds, langs: CAPTURE_LANGS, framesSupported: opts.framesSupported ?? true, framesBlock: opts.framesBlock ?? null })}

    <!-- Manual submit form (pasted article text; YouTube/X come from the Chrome
         extension) — collapsed behind the toggle above so the inbox leads. -->
    <div id="pasteFormWrap" hidden>${sumSubmitFormHtml()}</div>

    <!-- Active job card (hidden until a job is active) — stays above the tabs so a
         job kicked from any panel (incl. a candidate row) streams in one shared card. -->
    ${sumJobCardHtml()}

    ${sectionTabsHtml(SUMMARIES_TABS)}
    <div class="sum-tab-content">
      <!-- Candidate inbox (anthropic tracker discoveries) — the page lead -->
      <div data-section="candidates">${sumCandidatesHtml()}</div>

      <!-- Shelf: recency-first archive (date buckets) + category/source/domain filters
           (merged Recently Added + Library) -->
      <div data-section="shelf">${sumShelfHtml()}</div>

      <!-- Gate-outcome calibration (display-only) -->
      <div data-section="calibration">${sumOutcomesHtml()}</div>

      <!-- Ingest volume + gardener coverage (display-only) -->
      <div data-section="stats">${sumStatsHtml()}</div>
    </div>
  </div>

  ${docPanelHtml({ askFollowUp: true, share: true, remove: deleteTarget !== null, exportPage: true, rerun: true, moreMenu: true, factcheck: true, findLinks: true, discover: true })}
  ${tracesPromptModalHtml()}

  ${MARKED_SCRIPT}
  <!-- Publishes openShareDialog/closeShareDialog on globalThis. Loaded BEFORE
       the component scripts so their wiring can see it. -->
  <script>${shareDialog}</script>
  <script>${factcheckClient}</script>
  <script>${linksClient}</script>
  <script>${discoverClient}</script>
  <script>${newClient}</script>
  <script>
    // Summary-source registry projection (from src/summaries/sources.ts).
    const SOURCES = ${clientSourcesJson()};
    // Category top-segment -> knowledge domain (from src/summaries/domain.ts).
    const DOMAIN_MAP = ${clientDomainMapJson()};
    // Percentile cuts on huginn's X author ranking (top 1% / top 5%), or null when the
    // scores file was unavailable at render. Drives the X author tier badge + filter.
    const AUTHOR_TIERS = ${JSON.stringify(authorTiers)};
    // The wiki the doc panel's 🗑 Delete posts against (null ⇒ no button rendered).
    const DELETE_TARGET = ${JSON.stringify(deleteTarget)};
    // The Vimeo capture cap, from the server constant the ROUTE enforces
    // (src/vimeo/limits.ts). The job card derives both cap-naming sentences from
    // it rather than spelling "3 h" — a raised cap changed the refusal and left
    // the sentence claiming the old number.
    const VIMEO_MAX_DURATION_SEC = ${JSON.stringify(VIMEO_MAX_DURATION_SEC)};
  </script>
  <script>
    ${helpers}
    ${sectionTabsScript(SUMMARIES_TABS)}
    ${sumJobCardScript()}
    ${sumCandidatesScript()}
    ${sumShelfScript()}
    ${sumArticleLibraryScript()}
    ${sumLatestRailScript()}
    ${sumReaderScript()}
    // AFTER the library's own Escape listener, deliberately: that one returns
    // early while this modal is visible, so this listener is what closes it.
    ${tracesPromptModalScript()}
    ${sumOutcomesScript()}
    ${sumStatsScript()}
    ${sumSubmitFormScript()}

    function showDuplicateBanner() {
      var el = document.getElementById('duplicateBanner');
      if (el) el.classList.add('visible');
    }

    // "+ Paste article" toggle: reveal/collapse the submit form + focus the textarea.
    (function() {
      var btn = document.getElementById('pasteToggleBtn');
      var wrap = document.getElementById('pasteFormWrap');
      if (!btn || !wrap) return;
      btn.addEventListener('click', function() {
        var open = wrap.hasAttribute('hidden');
        if (open) {
          wrap.removeAttribute('hidden');
          btn.setAttribute('aria-expanded', 'true');
          var ta = document.getElementById('articleText');
          if (ta) ta.focus();
        } else {
          wrap.setAttribute('hidden', '');
          btn.setAttribute('aria-expanded', 'false');
        }
      });
    })();

    // --- Init ---
    async function init() {
      // Check knowledge API availability
      try {
        var healthRes = await fetch('/api/search/health');
        if (!healthRes.ok) document.getElementById('knowledgeBanner').classList.add('visible');
      } catch (e) {
        document.getElementById('knowledgeBanner').classList.add('visible');
      }

      loadCandidates();
      loadShelf();
      sumFactcheckLoadBadges();
      sumNewLoadShares();
      loadOutcomes();
      renderDomainFilter();

      // Stats is heavier (hits huginn per collection + the proposals table), so
      // load it lazily the first time its tab is opened rather than on page load.
      onSectionActivate('stats', function() { loadStats(); });

      // Mount the tab bar (picks the initial tab from hash > localStorage > default).
      initSectionTabs();

      var params = new URLSearchParams(window.location.search);
      // Legacy deep links (/youtube?…, /x-articles?…) redirect here with ?source=.
      // Fall back to youtube so an old bookmark without a source still resolves.
      // NB: ?source= alone is NOT tab-affecting — the submit form rewrites the URL to
      // ?source=…&job=… via replaceState, so treating it as a tab switch would yank a
      // reload off the tab the user was on.
      var source = params.get('source') || 'youtube';

      var deepLinkDoc = params.get('doc');
      if (deepLinkDoc) {
        // A doc deep link lands on the Shelf (the doc panel overlays on top).
        // Deep link wins over the localStorage default for THIS view, but doesn't
        // persist — a bookmarked URL must not rewrite the user's saved default tab.
        switchSection('shelf', { persist: false });
        if (params.get('duplicate') === '1') showDuplicateBanner();
        openSummaryDoc(deepLinkDoc, '', source);
      }

      var jobId = params.get('job');
      if (!jobId) return;

      // A candidate-originated summarize rewrites the URL to source=anthropic&job=…;
      // land on Candidates so the originating row is in view. The job card itself is
      // above the tabs, so it streams regardless of which tab is active.
      if (source === 'anthropic') switchSection('candidates', { persist: false });

      // Fetch current job state from the source's job store
      try {
        var res = await fetch(docApiBase(source) + '/jobs');
        var data = await res.json();
        var job = (data.jobs || []).find(function(j) { return j.id === jobId; });
        if (!job) return;

        showJob(jobId, job.title || job.url, job.url, source);

        // Replay existing state
        if (job.text) {
          accumulatedText = job.text;
          updateSummaryArea();
        }
        if (job.category) showCategory(job.category);
        if (job.similar) renderSimilar(job.similar);
        if (job.error) showError(job.error);
        showNotSaved(job.notSaved);
        updateStatusBadge(job.status);

        // Connect SSE for live updates (unless terminal)
        if (!TERMINAL_STATES.includes(job.status)) {
          connectSSE(jobId, source);
        } else {
          finalizeSummary();
          // Fetch scored similar results for completed jobs
          loadJobSimilar(job.title || job.url);
        }
      } catch {
        // ignore — job may have expired
      }
    }

    init();
  </script>
  <script>
    ${agentPresenceScript("sumPresence", { kinds: ["capture", "gardener_drain"] })}
  </script>
</body>
</html>`;
}
