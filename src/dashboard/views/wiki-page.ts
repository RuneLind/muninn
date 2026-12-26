import { SHARED_STYLES, renderNav } from "./shared-styles.ts";
import { questionTableCss, caseDotsCss, timelineLanesCss, chartViewCss, glossaryCss, pageChainCss, ruleTreeCss, compactPartsHiddenCss, componentBlockCss, decisionViewsCss, factcheckReaderCss, questionReaderCss, statusTilesCss } from "../../format/component-styles.ts";
import { diagramCss } from "../../format/diagram-block.ts";
import { stepsCss } from "../../format/steps-block.ts";
import { caseLimitCss } from "../../format/case-limit-view.ts";
import { storyCss } from "../../format/story-view.ts";
import { tryRuleCss } from "../../format/try-rule-view.ts";
import { systemMapCss } from "../../format/system-map-view.ts";
import { wikiClientScript } from "./components/wiki-client.ts";
import { escHtml, escAttr, escJsonScript } from "./components/escape.ts";
import { agentPresenceStyles, agentPresenceHtml, agentPresenceScript } from "./components/agent-presence.ts";
// The share dialog's CSS lives WITH the dialog (exported from its pure half) so
// the /summaries mount in PR C cannot end up with a hand-copied second copy.
import { shareDialogStyles } from "./components/wiki-share-dialog.ts";
import { walkthroughStyles } from "./components/wiki-walkthrough-view.ts";
import { stepDoneStyles } from "./components/wiki-step-done.ts";
import { discussHandoffStyles } from "./components/wiki-discuss-handoff.ts";
import { selectionMenuStyles } from "./components/wiki-selection-menu-model.ts";
import { keyTraceStyles } from "./components/wiki-key-trace-model.ts";
import { discussCardStyles, explainedTabBodyHtml, explainedTabStyles } from "./components/wiki-discuss-tab-view.ts";
import { findPaletteStyles } from "./components/wiki-find-view.ts";
import { fellesPublishStyles } from "./components/wiki-felles-publish.ts";
import { mirrorStatusSlotHtml, mirrorStatusStyles } from "./components/wiki-mirror-status.ts";
import {
  RAIL_CHIP_COMPACT,
  RAIL_CHIP_COMPACT_NARROW,
  RAIL_CHIP_COMPACT_WIDE,
  RAIL_CHIP_LABEL_LONG,
  RAIL_CHIP_LABEL_SHORT,
  RAIL_CHIP_LABEL_WIDE,
  RAIL_CHIP_LABEL_WIDE_3D,
  RAIL_CHIP_SWITCH_LONG,
  RAIL_CHIP_SWITCH_SHORT,
  RAIL_GROUP_CHIP_SWITCH,
  RAIL_MID_MIN_CHIP,
  RAIL_MID_MIN_CHIP_NARROW,
  RAIL_MID_MIN_CHIP_WIDE,
  RAIL_TITLE_MIN,
  RAIL_TOOLBAR_COMPACT,
  RAIL_WIDTH_DEFAULT,
  RAIL_WIDTH_DEFAULT_NARROW,
  RAIL_DRAWER_MAX,
} from "./components/wiki-rail-width.ts";
import { PANE_WIDTH_DEFAULT } from "./components/wiki-pane-width.ts";
import { STRIP_WIDTH } from "./components/wiki-panes.ts";
import {
  CODE_REF_CLASS,
  CODE_REF_GROUP_CLASS,
  CODE_REF_LINK_CLASS,
  CODE_REF_LONG_CLASS,
  CODE_REFS_OFF_CLASS,
  COUNT_PILL_CLASS,
  FOLD_COUNT_CLASS,
  HISTORIC_PILL_CLASS,
  LINE_REFS_TOGGLE_CLASS,
  MOVES_AGE_CLASS,
  MOVES_PILL_CLASS,
  ROLE_VIEW_CLASS,
} from "./components/wiki-report-blocks.ts";
import { refLinksCss } from "./components/wiki-ref-links.ts";
import { crossRefsCss } from "./components/wiki-cross-refs.ts";
import { liveFactsCss } from "./components/wiki-live-facts.ts";
import { GRAPH_ON_CLASS } from "./components/wiki-graph-view.ts";
import { lensCss } from "./components/wiki-lens.ts";
import { quietHeaderCss } from "./components/wiki-quiet-header.ts";
import { keySheetCss } from "./components/wiki-key-sheet.ts";
import { pageMarksCss } from "./components/wiki-page-marks.ts";
import { headCardCss } from "./components/wiki-head-card.ts";
import { NEW_TAG_LOOK, newSinceCss } from "./components/wiki-new-since.ts";
import { SECTION_BAR_ID, sectionBarCss } from "./components/wiki-section-bar.ts";
import {
  wikiReadonlyStyles,
  WIKI_READONLY_ASK_HINT,
  WIKI_MODEL_ASK_HINT,
  wikiReadonlyInputPlaceholder,
} from "./components/wiki-readonly-client.ts";
import { isWikiReadonly } from "../../wiki/readonly.ts";
import { WIKI_PANEL_CLASS, wikiPanelScript, wikiPanelStyles } from "./components/wiki-panel-mode.ts";
import { WIKI_READ_SLICE_CLASS, wikiReadSliceStyles } from "./components/wiki-read-slice.ts";
import { STALE_TAB_TITLE, wikiStaleTabStyles } from "./components/wiki-stale-tab.ts";
import { wikiStaleSummaryStyles } from "./components/wiki-stale-summary.ts";
import { wikiStaleMarkStyles } from "./components/wiki-stale-marks.ts";
import { quizStyles } from "./components/wiki-quiz.ts";
import { startBoxStyles, type WikiStartBox } from "./components/wiki-start-box-model.ts";
import { SIDE_PANE_HIDDEN_MAX, startSideStyles, WIKI_LOADING_TEXT, type WikiStartSide } from "./components/wiki-start-side-model.ts";
import { ISSUE_STATUS_STYLES } from "./components/wiki-issue-rows.ts";
import { FACTCHECK_CONF_CHIP_CSS } from "./components/factcheck-conf-chip-styles.ts";
import type { AuthRole } from "../../auth/role.ts";
import type { QuestionLanguage } from "../../format/question-labels.ts";

/* Inline stroke icons for the pane toggles — sized/coloured by .wiki-pane-btn. */
const SVG_COLLAPSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/></svg>';
const SVG_EXPAND = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>';
const SVG_CONN = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.3 11l7.4-4M8.3 13l7.4 4"/></svg>';
const SVG_ASK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>';
// Rail tab icons (the tabs are icon-only; the name is in the title and an sr-only label).
const SVG_STALE = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>';
const SVG_EXPLAINED = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.9 5.6L19.5 10.5l-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9z"/><path d="M19 16v4M17 18h4"/></svg>';
const SVG_FOCUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>';
const SVG_FILTER = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18l-7 8.5V19l-4-2v-3.5z"/></svg>';
const SVG_OPTIONS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h10M18 7h3M3 17h3M11 17h10"/><circle cx="15.5" cy="7" r="2.5"/><circle cx="8.5" cy="17" r="2.5"/></svg>';
const SVG_PAGES = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>';
const SVG_FOCUS_EXIT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/></svg>';

/**
 * /wiki — reader for the huginn-jarvis knowledge wiki.
 *
 * Three panes: filterable page list · rendered article with clickable
 * wikilinks · connections panel (backlinks + outgoing links grouped by type).
 * The whole page listing loads once (/api/wiki/pages) and filters client-side;
 * article + connections come per-page from /api/wiki/page.
 *
 * The client logic is a real bundled TS entrypoint (`components/wiki-shell-client.ts`,
 * which calls `boot()` from `components/wiki-browser.ts`), minified by
 * `wikiClientScript()`. It and the stylesheet (`buildWikiPageCss`) are NOT
 * inlined: the page links them at content-hashed URLs under `/wiki/assets/`
 * (`getWikiAssets`), which the browser caches as immutable. Only the per-request
 * `window.__WIKI_*__` globals stay inline, before the script tag.
 *
 * `wikis` populates the wiki picker — every registered wiki (bot wikis with a
 * `wikiDir` plus `WIKI_EXTRA` standalone wikis). `selected` is the canonical
 * name of the currently-browsed wiki (from `?wiki=`/`?bot=`, or the default) — it
 * also drives the client's `?wiki=` fetches via an injected global, so content
 * and picker state can't disagree. `envOverride` marks the legacy `WIKI_DIR`
 * bare-`/wiki` case, where no wiki is claimed in the picker. `gardener` gates the
 * (bot-only) Gardener link. Switching wiki is a full navigation to
 * `/wiki?wiki=<name>` so links stay shareable.
 */
export async function renderWikiPage(opts?: {
  wikis?: string[];
  /** Per-wiki freshness date (`YYYY-MM-DD`) shown in the picker label. */
  wikiDates?: Record<string, string>;
  selected?: string;
  envOverride?: boolean;
  unknownWiki?: boolean;
  gardenerPending?: number;
  gardener?: boolean;
  /** Resolved synthesis bot for this wiki's Ask tab + What's-new digest
   *  (owner-routing, `resolveWikiSynthesisBot`). Null ⇒ no line rendered
   *  (env-override / unknown wiki / no bots discovered). */
  askBot?: {
    bot: string;
    connector: string;
    model: string;
    origin: "pinned" | "owner" | "fallback";
  } | null;
  /** Is the SELECTED wiki registered read-only (`WIKI_READONLY_ROOTS`)? Passed
   *  from the resolved registry entry by the route; drives the client's dim +
   *  click-block of both the write and the egress affordances. Presentation only
   *  — every server seam re-checks the root. */
  readonlyWiki?: boolean;
  /** Is the selected read-only wiki also in `WIKI_MODEL_ROOTS` (a bot may
   *  send its pages to a model)? Only changes the read-only
   *  texts; ignored unless `readonlyWiki`. */
  modelWiki?: boolean;
  /** Absolute filesystem root the selected wiki is SERVED from — the same value
   *  the read-only check is keyed on. Injected as `__WIKI_ROOT__` so the
   *  breadcrumb's ⧉ Copy path button can hand over `root + relPath`. Null when
   *  the request names no servable wiki, and the button then copies the relPath
   *  alone (`wikiPagePath`). */
  wikiRoot?: string | null;
  /** Is the full wiki tool surface registered (`wikiToolsRegistered`)? False
   *  under `MUNINN_PROFILE=nais`, which serves only the read slice: the page
   *  then stamps `body.wiki-read-slice`, whose CSS hides every control that
   *  would reach a dropped route, and the client skips the fetches those
   *  controls' panels make on load. Default true. */
  tools?: boolean;
  /** Only the page, in the chat's source panel (`?panel=1`, `wiki-panel-mode.ts`). */
  panel?: boolean;
  /** The registry name of the wiki served at `wikiRoot` — what the answer
   *  cards, new-since and the Agent lens send as `wiki` (`__WIKI_FIND_SELF__`).
   *  Differs from `selected` under the `WIKI_DIR` override, where `selected`
   *  is "" while the root may still be a registered wiki. The find palette
   *  reads `findRows` instead. Default `selected`. */
  findSelf?: string;
  /** The name find-everywhere labels this root's rows with (`findRowsWikiName`):
   *  differs from `findSelf` on aliased roots. Only the palette reads it.
   *  Default `findSelf`. */
  findRows?: string;
  /** The viewer's role, for the nav (`renderNav`'s `role`). */
  role?: AuthRole | null;
  /** The nav's Quiz link for role `user` (`quizNavHref`). */
  quizHref?: string | null;
  /** The box on this wiki's first page (a bot's `startPage`); null without one. */
  startBox?: WikiStartBox | null;
  /** The side panel of that first page; null on a wiki without the box. */
  startSide?: WikiStartSide | null;
  /** The wiki's language, for what the page draws before the page list tells it; null on a wiki without the panel. */
  language?: QuestionLanguage | null;
}): Promise<string> {
  const assets = await getWikiAssets();
  const wikis = opts?.wikis ?? [];
  const wikiDates = opts?.wikiDates ?? {};
  const selected = opts?.selected ?? "";
  const envOverride = opts?.envOverride ?? false;
  const unknownWiki = opts?.unknownWiki ?? false;
  const gardenerPending = opts?.gardenerPending ?? 0;
  const gardener = opts?.gardener ?? true;
  const askBot = opts?.askBot ?? null;
  const readonlyWiki = opts?.readonlyWiki ?? false;
  const modelWiki = readonlyWiki && (opts?.modelWiki ?? false);
  const wikiRoot = opts?.wikiRoot ?? null;
  const tools = opts?.tools ?? true;
  const panel = opts?.panel ?? false;
  const bodyClass = [tools ? "" : WIKI_READ_SLICE_CLASS, panel ? WIKI_PANEL_CLASS : ""].filter(Boolean).join(" ");
  // "Answered by …" line under the Ask hint — who synthesizes this wiki's
  // answers and why (wiki owner vs the shared research-bot fallback).
  const askBotLine = askBot
    ? `<div class="wiki-ask-bot">Answered by <strong>${escHtml(askBot.bot)}</strong> <code>${escHtml(askBot.connector)} · ${escHtml(askBot.model)}</code> — ${askBot.origin === "pinned" ? "explicit synthesisBot pin" : askBot.origin === "owner" ? "this wiki's owner" : "research-bot fallback (steered by the Research synthesizer role on /models)"}</div>`
    : "";
  const gardenerHref = `/wiki/gardener${selected ? "?wiki=" + encodeURIComponent(selected) : ""}`;
  const gardenerLink = gardener
    ? `<a href="${gardenerHref}" class="wiki-gardener-icon" title="Wiki gardener — review drafted pages" aria-label="Wiki gardener${gardenerPending > 0 ? ` (${gardenerPending} pending)` : ""}">🌱${gardenerPending > 0 ? `<span class="wiki-gardener-badge">${gardenerPending}</span>` : ""}</a>`
    : "";
  // The issue board's link. Rendered hidden for every named wiki, because the
  // page does not read the index: `setPagesData` (wiki-browser.ts) shows it
  // once the listing names a tracker, so a wiki with no `trackers` block never
  // shows it.
  const boardLink =
    selected && !unknownWiki && !envOverride
      ? `<a href="/wiki/issues?wiki=${escAttr(encodeURIComponent(selected))}" id="wikiBoardLink" class="wiki-gardener-icon wiki-board-icon" title="Issue board — every key and whether a plan covers it" aria-label="Issue board" hidden>▤</a>`
      : "";
  // An unknown `?wiki=` matches no real option — render its raw name as a
  // disabled, selected placeholder so the picker and the "No wiki named X" pane
  // agree instead of the browser highlighting the first wiki. Show the picker for
  // any non-empty registry so a single-wiki deploy with a typo'd `?wiki=` still
  // has an in-page way back.
  const unknownSel = unknownWiki && !!selected && !envOverride;
  const wikiSelector =
    wikis.length >= 1
      ? `<select id="wikiSelect" class="wiki-sort" aria-label="Wiki">` +
        (envOverride ? `<option value="" selected disabled>env override</option>` : "") +
        (unknownSel ? `<option value="" selected disabled>${escHtml(selected)}</option>` : "") +
        wikis
          .map((w) => {
            // Annotate the label (not the value — the client navigates by value)
            // with the wiki's freshness date when known: `mimir · 2026-07-08`.
            const date = wikiDates[w];
            const label = date ? `${w} · ${date}` : w;
            return `<option value="${escAttr(w)}"${!envOverride && !unknownSel && w === selected ? " selected" : ""}>${escHtml(label)}</option>`;
          })
          .join("") +
        `</select>`
      : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <title>Wiki — Muninn</title>
  <link rel="stylesheet" href="${assets.css.path}">${panel ? `
  <style>${wikiPanelStyles()}</style>
  <script>${wikiPanelScript()}</script>` : ""}
</head>
<body${bodyClass ? ` class="${bodyClass}"` : ""}>
  ${renderNav("wiki", { role: opts?.role, quizHref: opts?.quizHref })}
  <div class="wiki-layout">
    <div class="wiki-pane" id="wikiRailPane">
      <div class="wiki-browse-head">
        ${
          wikiSelector || gardenerLink || boardLink
            ? `<div class="wiki-head-top">${wikiSelector ? `<span class="wiki-count wiki-head-label">Wiki</span>${wikiSelector}` : ""}${boardLink}${gardenerLink}</div>`
            : ""
        }
        ${tools ? `<div class="wiki-sort-row">${agentPresenceHtml("wikiPresence")}</div>` : ""}
        <input type="text" id="wikiSearch" class="wiki-search" placeholder="Search titles, aliases, tags, paths…">
        <!-- Domain facet — un-hidden client-side only on a wiki whose pages span
             more than one domain (i.e. one with a life/ subtree). -->
        <div class="wiki-chip-row wiki-segmented" id="domainChips" style="display:none">
          <button class="wiki-chip active" data-domain="">All</button>
          <button class="wiki-chip" data-domain="ai">AI</button>
          <button class="wiki-chip" data-domain="life">Life</button>
        </div>
        <div class="wiki-sort-row wiki-sort-row-main">
          <select id="wikiSort" class="wiki-sort">
            <option value="updated" selected>Recently updated</option>
            <option value="created">Recently added</option>
            <!-- The worked-on axis: the day an agent session last wrote the page,
                 out of claude-usage's ledger. HIDDEN until the listing says this
                 wiki has any covered page (workedCoverage.matched > 0) — on a
                 corpus written entirely by bulk passes every page falls back to
                 its update date, so the option would be "Recently updated" under
                 a second name (the measured corpus is named once, on
                 WikiIndex.workedCoverage). Hidden rather than disabled: a control
                 that can never be chosen is furniture (the rail's own F2 rule).
                 Once shown it becomes the DEFAULT unless the reader picked a
                 sort (resolveSortMode in wiki-filter.ts). -->
            <option value="worked" hidden>Worked on</option>
            <option value="backlinks">Most linked</option>
            <option value="title">Title A–Z</option>
          </select>
          <!-- Filters: the toolbar's button for the <details> below. The details
               keeps its own (hidden) summary so its open state, toggle event and
               auto-open stay what they were; this button only flips it. -->
          <button type="button" class="wiki-tool-btn" id="wikiFiltersBtn" aria-controls="wikiFilters" aria-expanded="false" title="Filters">${SVG_FILTER}<span class="wiki-tool-label">Filters</span><span class="wiki-filter-count" id="wikiFilterCount" style="display:none"></span></button>
          <span class="wiki-count" id="wikiCount"></span>
          <!-- View options: the two per-wiki toggles the reader sets once and
               rarely touches, out of the toolbar. Both are unchecked here and
               painted from the folds store at boot (the server does not know
               what this browser remembers). The dot says a toggle is on while
               the pane is closed; the strip under the toolbar names it. The pane
               is a non-modal role="dialog"; it closes when focus or a pointer
               leaves it, on Escape, and on a reader shortcut key pressed
               outside it, which then runs (wiki-rail-controller.ts, setOptionsOpen). -->
          <button type="button" class="wiki-tool-btn wiki-tool-icon" id="wikiOptionsBtn" aria-controls="wikiOptions" aria-expanded="false" aria-label="View options" title="View options">${SVG_OPTIONS}<span class="wiki-options-dot" id="wikiOptionsDot" hidden></span></button>
          <div class="wiki-options-pane" id="wikiOptions" role="dialog" aria-label="View options" hidden>
            <label class="wiki-group-toggle" title="Fold stem families into one row — and the archive by month">
              <input type="checkbox" id="wikiGroupFamilies">group families
            </label>
            <!-- group by effort (work map P4): ON by default on a wiki with a
                 work map, so it is the one toggle painted checked; shown only
                 where the listing says a map exists. -->
            <label class="wiki-efforts-toggle" id="wikiEffortsToggle" title="Fold Activity under the work map's efforts" hidden>
              <input type="checkbox" id="wikiGroupEfforts">group by effort
            </label>
            <!-- Retired (culled) pages, per wiki. Hidden on a wiki with none and
                 while the facets select none (unless checked); the label and its
                 count are painted by the client from the wiki's cullLabels, so it
                 carries no English hover of its own. -->
            <label class="wiki-retired-toggle" id="wikiRetiredToggle" hidden>
              <input type="checkbox" id="wikiShowRetired"><span id="wikiRetiredLabel"></span>
            </label>
          </div>
        </div>
        <div class="wiki-active-options" id="wikiActiveOptions" hidden></div>
        <!-- «Felles: N changed» — painted by the client on a wiki that offers
             ⇪ Felles, after the page has rendered (wiki-felles-publish.ts). -->
        <div class="wiki-felles-sync" id="wikiFellesSync" aria-live="polite" hidden></div>
        <!-- A bucket-mirrored wiki whose copy is stale — painted from the
             listing's \`mirror\` field (wiki-mirror-status.ts). -->
        ${mirrorStatusSlotHtml()}
        <details class="wiki-filters" id="wikiFilters">
          <summary class="wiki-filters-summary">Filters</summary>
          <div class="wiki-filters-body">
            <div class="wiki-sort-row" id="wikiFolderRow" style="display:none">
              <select id="wikiFolder" class="wiki-sort wiki-folder"></select>
            </div>
            <div class="wiki-chip-row" id="typeChips"></div>
            <!-- Plan-status facet — populated (and un-hidden) only on wikis where
                 at least one page carries a valid plan_status. -->
            <div class="wiki-chip-row" id="statusChips" style="display:none"></div>
            <!-- Project facet — populated (and un-hidden) only on wikis whose
                 .wiki-reader.json declares a project rule that resolved at least
                 one page. -->
            <div class="wiki-chip-row" id="projectChips" style="display:none"></div>
            <!-- Jira facet — populated (and un-hidden) only on wikis the
                 claude-usage stamper has written a jira: key to. -->
            <div class="wiki-chip-row" id="jiraChips" style="display:none"></div>
            <div class="wiki-chip-row" id="tagChips"></div>
          </div>
        </details>
      </div>
      <!-- The rail's tabs (plan muninn-wiki-rail-tabs, PR 1): painted by
           renderList in effort mode only, above the list so the scrollbar
           measures the tab's list alone. -->
      <div class="wiki-rail-tabs" id="wikiRailTabs" hidden></div>
      <div class="wiki-list" id="wikiList"></div>
      <div class="wiki-coverage-foot" id="wikiCoverageFoot" style="display:none"></div>
      <div class="wiki-rail-resizer" id="wikiRailResizer" role="separator" aria-orientation="vertical" tabindex="0" aria-label="Resize the page list" title="Drag or use ← → to resize · double-click or Home to reset"></div>
    </div>

    <div class="wiki-pane">
      <div class="wiki-focus-bar"><button class="wiki-focus-exit" id="wikiFocusExit" type="button" data-pane-toggle="focus" title="Leave focus (Esc)">${SVG_FOCUS_EXIT} Exit focus <kbd>Esc</kbd></button></div>
      <div class="wiki-breadcrumb" id="wikiBreadcrumb" style="display:none"></div>
      <div class="wiki-sec" id="${SECTION_BAR_ID}" hidden></div>
      <div class="wiki-article-wrap" id="articleWrap">
        <div class="wiki-empty-state">${WIKI_LOADING_TEXT}</div>
      </div>
    </div>

    <div class="wiki-pane wiki-conn-pane">
      <div class="wiki-pane-resizer" id="wikiPaneResizer" role="separator" aria-orientation="vertical" tabindex="0" aria-label="Resize the side pane" title="Drag or use ← → to resize · double-click or Home to reset"></div>
      <!-- Collapsed form: shown only under .right-collapsed (wiki-pane-toggle.ts). -->
      <div class="wiki-conn-strip" id="wikiConnStrip">
        <button class="wiki-pane-btn" type="button" data-pane-toggle="right" title="Show connections (])">${SVG_EXPAND}</button>
        <button class="wiki-pane-btn" type="button" data-pane-open="conn" title="Connections">${SVG_CONN}</button>
        <button class="wiki-pane-btn" type="button" data-pane-open="ask" title="Ask">${SVG_ASK}</button>
        <button class="wiki-pane-btn" type="button" data-pane-open="explained" hidden title="Explained">${SVG_EXPLAINED}</button>
        <button class="wiki-pane-btn" type="button" data-pane-toggle="focus" aria-pressed="false" title="Focus (F)">${SVG_FOCUS}</button>
      </div>
      <div class="wiki-conn-tabs">
        <button class="wiki-conn-tab active" data-conntab="conn" title="Connections">${SVG_CONN}<span class="wiki-sr-only">Connections</span></button>
        <button class="wiki-conn-tab" data-conntab="stale" title="${STALE_TAB_TITLE}">${SVG_STALE}<span class="wiki-sr-only">Stale</span><span class="wiki-stale-count" id="wikiStaleCount"></span></button>
        <button class="wiki-conn-tab" data-conntab="ask" title="Ask this wiki">${SVG_ASK}<span class="wiki-sr-only">Ask</span></button>
        <button class="wiki-conn-tab" data-conntab="explained" hidden title="Explained: the passages explained on this page, newest first">${SVG_EXPLAINED}<span class="wiki-sr-only">Explained</span></button>
        <div class="wiki-conn-tools">
          <button class="wiki-pane-btn" type="button" data-pane-toggle="focus" aria-pressed="false" title="Focus (F)">${SVG_FOCUS}</button>
          <button class="wiki-pane-btn" type="button" data-pane-toggle="right" aria-pressed="false" title="Hide connections (])">${SVG_COLLAPSE}</button>
        </div>
      </div>
      <div class="wiki-conn-body" id="connBody">
        ${opts?.startSide ? "" : '<div class="wiki-conn-empty">Select a page to see its connections.</div>'}
      </div>
      <div class="wiki-conn-body wiki-stale-body" id="staleBody" style="display:none">
        <div class="wiki-conn-empty">Select a page to see what may be stale.</div>
      </div>
      <div class="wiki-conn-body wiki-ask-body" id="askBody" style="display:none">
        <div class="wiki-ask-compose">
          <textarea class="wiki-ask-input" id="wikiAskInput" rows="2" placeholder="${readonlyWiki ? escHtml(wikiReadonlyInputPlaceholder(modelWiki)) : "Ask this wiki…"}"${readonlyWiki ? " disabled" : ""}></textarea>
          <div class="wiki-ask-actions">
            <button class="wiki-ask-btn" id="wikiAskBtn">Ask</button>
            <button class="wiki-ask-newchat" id="wikiNewChatBtn"
              title="Send this question straight to a chat thread — full context and tools, no wiki-only answer first">New chat</button>
          </div>
        </div>
        <div class="wiki-ask-status" id="wikiAskStatus" style="display:none"><span class="spinner"></span><span class="st"></span></div>
        <div class="wiki-ask-hint" id="wikiAskHint">${readonlyWiki ? escHtml(modelWiki ? WIKI_MODEL_ASK_HINT : WIKI_READONLY_ASK_HINT) : "Ask a question and this wiki answers in the main pane, with citations you can open as pages."}</div>
        ${askBotLine}
        <div class="wiki-ask-history" id="wikiAskHistory"></div>
      </div>
      ${explainedTabBodyHtml()}
    </div>
    <!-- Shown only at or under RAIL_DRAWER_MAX, where the rail has no column
         (issue #623): the one way to the page list there. LAST child, placed
         in the grid's first row by CSS: the pane rules count children from
         the start (:first-child, :nth-child(2)). -->
    <div class="wiki-rail-bar"><button class="wiki-focus-exit" id="wikiRailToggle" type="button" data-pane-toggle="rail" aria-controls="wikiRailPane" aria-expanded="false" title="Show or hide the page list">${SVG_PAGES} Pages</button></div>
  </div>

  <script>
    window.__WIKI_NAME__ = ${escJsonScript(selected)};
    window.__WIKI_START__ = ${escJsonScript(opts?.startBox ?? null)};
    window.__WIKI_LANGUAGE__ = ${escJsonScript(opts?.language ?? null)};
    window.__WIKI_START_SIDE__ = ${escJsonScript(opts?.startSide ?? null)};
    // Wiki-readonly instance: the client dims + blocks the write actions so the
    // 403 is visible before the click (the server is still the authority).
    window.__WIKI_READONLY__ = ${isWikiReadonly() ? "true" : "false"};
    // …and the PER-WIKI flag (WIKI_READONLY_ROOTS), which additionally dims the
    // egress affordances (Share, fact check, Explain, Discuss, Ask, Remember).
    // Independent of the one above — this laptop owns writes and still reads one
    // wiki it must never write, and whose pages muninn itself never sends to a
    // model (on a WIKI_MODEL_ROOTS root a bot's own search tool may, and so may
    // muninn's source check of a chat answer; next flag).
    // The picker navigates with a full page load, so the flag is always the
    // open wiki's.
    window.__WIKI_READONLY_WIKI__ = ${readonlyWiki ? "true" : "false"};
    // …also in WIKI_MODEL_ROOTS: a bot may send these pages to
    // a model, which picks the read-only texts that say so.
    window.__WIKI_MODEL_ALLOWED__ = ${modelWiki ? "true" : "false"};
    // The wiki's root on THIS host — what makes the breadcrumb's ⧉ Copy path
    // yield a path an agent can open. A boot-time fact for the open wiki; the
    // picker navigates with a full page load, so it cannot go stale in place.
    // Under the read slice (role \`user\` on the pod) the host path is withheld:
    // "" still says "a wiki is served" (the nav's check) and ⧉ Copy path copies
    // the relPath alone.
    window.__WIKI_ROOT__ = ${escJsonScript(tools || wikiRoot === null ? wikiRoot : "")};
    // The registry name of the wiki served here, under the WIKI_DIR override
    // too: the answer cards, new-since and the Agent lens send it as \`wiki\`.
    window.__WIKI_FIND_SELF__ = ${escJsonScript(opts?.findSelf ?? selected)};
    // The name Everywhere rows carry for this ROOT (the first registry entry on
    // it): the palette's dedupe and open-in-place key, never a request param.
    window.__WIKI_FIND_ROWS__ = ${escJsonScript(opts?.findRows ?? opts?.findSelf ?? selected)};
  </script>
  <!-- Plain (no defer/async): it runs after the globals above, as the inline
       bundle did, and before the presence script below. -->
  <script src="${assets.js.path}"></script>
  ${tools ? `<script>
    ${agentPresenceScript("wikiPresence", { kinds: ["gardener_drain", "research"] })}
  </script>` : ""}
</body>
</html>`;
}

/** The reader's stylesheet: every rule the page used to carry in its inline
 *  `<style>`. Nothing in it varies per request (theme, profile and role are
 *  body classes and tokens the rules key on), so it is built once per process
 *  and served as an asset. */
function buildWikiPageCss(): string {
  return `
    ${SHARED_STYLES}

    /* The rail column reads --wiki-rail-w, which the drag handle sets inline
       (wiki-rail-resize.ts) from a stored width, viewport-bounded; absent, the
       fallback is RAIL_WIDTH_DEFAULT, interpolated so there is one copy of it.
       The right pane's column reads --wiki-pane-w the same way (wiki-pane-resize.ts). */
    .wiki-layout {
      display: grid;
      grid-template-columns: var(--wiki-rail-w, ${RAIL_WIDTH_DEFAULT}px) minmax(0, 1fr) var(--wiki-pane-w, ${PANE_WIDTH_DEFAULT}px);
      gap: 16px;
      padding: 16px 24px;
      height: calc(100vh - var(--header-h, 63px));
    }
    /* Atlas needs the full viewport for a useful overview: while the Atlas tab
       is active on the start view the layout collapses to the article column
       alone (class toggled by setAtlasFull in wiki-browser.ts); switching tabs
       or opening a page restores the 3-pane reader. */
    /* Pane toggles (wiki-pane-toggle.ts). \`.right-collapsed\` folds the
       Connections/Ask pane to an icon strip. Its other children are hidden with
       !important because \`switchConnTab\` sets the Ask body's display INLINE
       (\`style.display = "flex"\`), which outranks any stylesheet rule — without
       it, collapsing from the Ask tab rendered the whole Ask form crushed into
       the 40px strip (measured in review); the inline value is left in place, so
       expanding restores the tab exactly as it was.
       \`.focus-mode\` and the Atlas tab's \`.atlas-full\` drop both side panes.
       They are ONE rule, declared AFTER \`.right-collapsed\` on purpose: equal
       specificity, so source order decides, and with the collapse stored a
       later \`.right-collapsed\` kept its 3-column template while \`.atlas-full\`
       hid the panes — the Atlas rendered in the 300px rail column. */
    .wiki-layout.right-collapsed { grid-template-columns: var(--wiki-rail-w, ${RAIL_WIDTH_DEFAULT}px) minmax(0, 1fr) ${STRIP_WIDTH}px; }
    .wiki-layout.right-collapsed > .wiki-conn-pane > :not(.wiki-conn-strip) { display: none !important; }
    .wiki-conn-strip { display: none; flex-direction: column; align-items: center; gap: 4px; padding-top: 8px; }
    .wiki-layout.right-collapsed .wiki-conn-strip { display: flex; }
    .wiki-layout.atlas-full, .wiki-layout.focus-mode { grid-template-columns: minmax(0, 1fr); }
    .wiki-layout.atlas-full > .wiki-pane:first-child,
    .wiki-layout.atlas-full > .wiki-conn-pane,
    .wiki-layout.focus-mode > .wiki-pane:first-child,
    .wiki-layout.focus-mode > .wiki-conn-pane { display: none; }
    .wiki-pane-btn {
      width: 28px; height: 26px; border-radius: 6px; border: none; background: none;
      color: var(--text-muted); cursor: pointer; display: grid; place-items: center; flex-shrink: 0;
    }
    .wiki-pane-btn[hidden] { display: none; }
    .wiki-pane-btn:hover { background: var(--bg-surface); color: var(--text-primary); }
    .wiki-pane-btn[aria-pressed="true"] { background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--accent); }
    .wiki-pane-btn svg { width: 15px; height: 15px; stroke: currentColor; fill: none; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    .wiki-conn-tools { display: flex; align-items: center; gap: 2px; padding: 0 6px; }
    /* Focus mode's one control, in FLOW above the breadcrumb: a floated pill at
       the pane's top-right sat on Share/Discuss (measured in review). */
    .wiki-focus-bar { display: none; justify-content: flex-end; padding: 6px 12px 0; flex-shrink: 0; }
    .wiki-layout.focus-mode .wiki-focus-bar { display: flex; }
    .wiki-rail-bar { display: none; }
    .wiki-focus-exit {
      display: inline-flex; align-items: center; gap: 6px; padding: 3px 8px 3px 6px; border-radius: 6px;
      border: 1px solid var(--border-primary); background: var(--bg-panel); white-space: nowrap;
      color: var(--text-muted); font-size: 11.5px; line-height: 1.3; cursor: pointer; font-family: inherit;
    }
    .wiki-focus-exit:hover { color: var(--text-primary); }
    .wiki-focus-exit kbd { font-family: ui-monospace, Menlo, monospace; font-size: 10px; border: 1px solid var(--border-secondary); border-radius: 3px; padding: 0 4px; }
    .wiki-focus-exit svg { width: 13px; height: 13px; stroke: currentColor; fill: none; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    .wiki-pane {
      background: var(--bg-panel);
      border: 1px solid var(--border-primary);
      border-radius: 10px;
      display: flex;
      flex-direction: column;
      min-height: 0;
    }

    /* ── Left: browse pane ─────────────────────────────── */
    .wiki-browse-head { padding: 12px; border-bottom: 1px solid var(--border-primary); display: flex; flex-direction: column; gap: 10px; }
    .wiki-search {
      width: 100%;
      padding: 8px 10px;
      background: var(--bg-inset);
      border: 1px solid var(--border-secondary);
      border-radius: 6px;
      color: var(--text-primary);
      font-size: 13px;
      font-family: inherit;
    }
    .wiki-search:focus { outline: none; border-color: var(--accent); }
    .wiki-chip-row { display: flex; flex-wrap: wrap; gap: 6px; }
    .wiki-chip {
      padding: 3px 9px;
      border-radius: 999px;
      border: 1px solid var(--border-secondary);
      background: transparent;
      color: var(--text-muted);
      font-size: 11.5px;
      font-family: inherit;
      cursor: pointer;
      transition: all 0.15s;
    }
    .wiki-chip:hover { color: var(--text-primary); border-color: var(--accent); }
    .wiki-chip.active { background: color-mix(in srgb, var(--accent) 18%, transparent); border-color: var(--accent); color: var(--accent-light); }
    .wiki-sort-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .wiki-sort {
      background: var(--bg-inset);
      border: 1px solid var(--border-secondary);
      border-radius: 6px;
      color: var(--text-tertiary);
      font-size: 12px;
      font-family: inherit;
      padding: 4px 6px;
    }
    .wiki-folder { flex: 1; }
    .wiki-count { font-size: 11.5px; color: var(--text-dim); }
    /* The toolbar: sort · Filters · count · view options, on ONE line at every
       rail width. Under RAIL_TOOLBAR_COMPACT the Filters button shows the funnel
       and badge only; the word stays as its accessible name (visually hidden,
       never display:none). Past that the select gives way (\`min-width: 0\`).
       \`margin-left: auto\` holds the count flush right. */
    .wiki-sort-row-main { justify-content: flex-start; gap: 6px; position: relative; }
    .wiki-sort-row-main .wiki-sort { flex: 0 1 auto; min-width: 0; }
    .wiki-sort-row-main .wiki-count { margin-left: auto; white-space: nowrap; }
    .wiki-browse-head { container-type: inline-size; container-name: railhead; }
    @container railhead (max-width: ${RAIL_TOOLBAR_COMPACT}px) {
      .wiki-tool-label {
        position: absolute; width: 1px; height: 1px; overflow: hidden;
        clip-path: inset(50%); white-space: nowrap;
      }
    }
    .wiki-tool-btn {
      position: relative; flex-shrink: 0;
      display: inline-flex; align-items: center; gap: 5px;
      height: 26px; padding: 0 8px; border-radius: 6px;
      border: 1px solid var(--border-secondary); background: var(--bg-inset);
      color: var(--text-secondary); font-family: inherit; font-size: 12px;
      white-space: nowrap; cursor: pointer;
    }
    .wiki-tool-btn svg {
      width: 14px; height: 14px; fill: none; stroke: currentColor;
      stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round;
    }
    .wiki-tool-btn:hover { border-color: var(--accent); color: var(--text-primary); }
    .wiki-tool-btn[aria-expanded="true"] {
      border-color: color-mix(in srgb, var(--accent) 60%, transparent); color: var(--accent-light);
    }
    .wiki-tool-icon { width: 26px; padding: 0; justify-content: center; }
    /* A view option is on while the pane is closed. */
    .wiki-options-dot {
      position: absolute; top: -4px; right: -4px; width: 9px; height: 9px; border-radius: 50%;
      background: var(--accent); border: 2px solid var(--bg-panel);
    }
    .wiki-options-dot[hidden] { display: none; }
    .wiki-options-pane {
      position: absolute; top: calc(100% + 6px); right: 0; z-index: 30;
      display: flex; flex-direction: column; gap: 10px;
      min-width: 190px; max-width: 100%; padding: 10px 12px;
      background: var(--bg-panel); border: 1px solid var(--border-secondary); border-radius: 8px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
    }
    .wiki-options-pane[hidden] { display: none; }
    /* One removable chip per view option that is on, so a hidden toggle never
       changes the rail without saying so. */
    .wiki-active-options { display: flex; flex-wrap: wrap; gap: 5px; }
    .wiki-active-options[hidden] { display: none; }
    .wiki-active-option {
      display: inline-flex; align-items: center; gap: 2px;
      font-size: 11px; color: var(--text-secondary);
      border: 1px dashed var(--border-secondary); border-radius: 999px; padding: 1px 2px 1px 8px;
    }
    .wiki-active-option button {
      border: 0; background: none; padding: 0 5px; cursor: pointer;
      color: var(--text-muted); font-family: inherit; font-size: 13px; line-height: 1;
    }
    .wiki-active-option button:hover { color: var(--text-primary); }
    /* --text-secondary, not --text-dim: this is a control's label, and dim
       measures 3.24:1 dark / 3.74:1 light against the rail's ground (the same
       measurement the group chip's own comment records), under the 4.5:1 floor.
       Pinned by the spec's both-themes contrast case, which measures against
       whatever actually paints behind it. */
    .wiki-group-toggle, .wiki-efforts-toggle, .wiki-retired-toggle {
      display: inline-flex; align-items: center; gap: 4px;
      font-size: 11.5px; color: var(--text-secondary); cursor: pointer;
      user-select: none;
    }
    .wiki-group-toggle input, .wiki-efforts-toggle input, .wiki-retired-toggle input { margin: 0; accent-color: var(--accent); cursor: pointer; }
    .wiki-retired-toggle[hidden], .wiki-efforts-toggle[hidden] { display: none; }
    /* A retired row the toggle (or a search) put on screen: italic, never a
       seventh flex item — the marker word rides the row's hover. */
    .wiki-list-item.culled .wiki-list-title { font-style: italic; }
    /* The reveal control an empty rail or Hubs tab offers when only retired
       pages would fill it — the toggle's own words, as a link-styled button. */
    .wiki-retired-reveal {
      display: block; margin: 4px 8px 0; padding: 0; border: 0; background: none; font-size: 12px;
      color: var(--text-primary); font-family: inherit; text-decoration: underline; cursor: pointer;
    }
    .wiki-hub-card.culled .wiki-hub-title, .wiki-atlas-node.culled b, .wiki-atlas-cmember.culled { font-style: italic; }

    .wiki-gardener-badge {
      background: var(--accent); color: var(--on-accent); font-size: 10.5px; font-weight: 600;
      min-width: 16px; height: 16px; padding: 0 4px; border-radius: 999px;
      display: inline-flex; align-items: center; justify-content: center;
    }

    /* Compact head: wiki picker + gardener icon share the top row. */
    .wiki-head-top { display: flex; align-items: center; gap: 8px; }
    .wiki-head-top .wiki-sort { flex: 1; min-width: 0; }
    .wiki-head-label { flex-shrink: 0; }
    .wiki-gardener-icon {
      position: relative; margin-left: auto; flex-shrink: 0;
      display: inline-flex; align-items: center; justify-content: center;
      width: 30px; height: 30px; border-radius: 7px;
      border: 1px solid var(--border-secondary); text-decoration: none; font-size: 15px;
    }
    .wiki-gardener-icon:hover { border-color: var(--accent); }
    .wiki-board-icon { color: var(--accent-light); }
    .wiki-board-icon[hidden] { display: none; }
    .wiki-board-icon:not([hidden]) + .wiki-gardener-icon { margin-left: 0; }
    .wiki-gardener-icon .wiki-gardener-badge { position: absolute; top: -5px; right: -5px; }

    /* Domain segmented control (All / AI / Life). */
    .wiki-segmented {
      display: inline-flex; width: fit-content; overflow: hidden;
      border: 1px solid var(--border-secondary); border-radius: 7px;
    }
    .wiki-segmented .wiki-chip {
      border: none; border-radius: 0; border-right: 1px solid var(--border-secondary);
      padding: 5px 14px;
    }
    .wiki-segmented .wiki-chip:last-child { border-right: none; }
    .wiki-segmented .wiki-chip.active {
      background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--accent-light);
    }

    /* Filters disclosure — holds the secondary facets (folder + type + tag chips)
       so the head stays compact. Opened by the toolbar's Filters button
       (#wikiFiltersBtn), and auto-opened by JS whenever a filter is active. Its
       own summary is hidden: the button is the control, and the closed details
       takes no room at all. */
    .wiki-filters { border: 1px solid var(--border-secondary); border-radius: 7px; background: var(--bg-inset); }
    .wiki-filters:not([open]) { display: none; }
    .wiki-filters-summary { display: none; }
    .wiki-filter-count {
      background: var(--accent); color: var(--on-accent); font-size: 10px; font-weight: 600;
      min-width: 15px; height: 15px; padding: 0 4px; border-radius: 999px;
      display: inline-flex; align-items: center; justify-content: center;
    }
    .wiki-filters-body { display: flex; flex-direction: column; gap: 8px; padding: 10px; }

    /* Coverage footer under the page list — links the full Index card. */
    .wiki-coverage-foot {
      flex-shrink: 0; border-top: 1px solid var(--border-primary);
      padding: 8px 12px; font-size: 11.5px; color: var(--text-dim);
    }
    .wiki-cov-link { cursor: pointer; }
    .wiki-cov-link:hover { color: var(--accent-light); }

    .wiki-list { flex: 1; overflow-y: auto; padding: 6px; }
    /* The rail's tabs (plan muninn-wiki-rail-tabs, PR 1): one row of three
       tabs above the list, its own row above the head's Overview | All. It
       must fit on one row at the 260px minimum rail (the spec measures it). */
    .wiki-rail-tabs { flex: 0 0 auto; padding: 4px 8px 0; border-bottom: 1px solid var(--border-primary); }
    .wiki-rail-tabs[hidden] { display: none; }
    .wiki-rail-tabrow { display: flex; flex-wrap: nowrap; gap: 2px; }
    .wiki-rail-tab {
      flex: 0 1 auto; min-width: 0; white-space: nowrap; border: 0; background: none; cursor: pointer;
      padding: 5px 9px 6px; font: inherit; font-size: 13px; color: var(--text-muted);
      border-bottom: 2px solid transparent; margin-bottom: -1px;
    }
    .wiki-rail-tab:hover { color: var(--text-primary); }
    .wiki-rail-tab[aria-selected="true"] { color: var(--text-primary); font-weight: 600; border-bottom-color: var(--accent); }
    .wiki-rail-tab:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    .wiki-rail-tab-n { margin-left: 4px; font-weight: 400; font-size: 11.5px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
    /* A tab's head: what it holds, «Collapse all», then the lens switch. */
    .wiki-list-sec.wiki-tab-head { flex-wrap: wrap; row-gap: 4px; }
    .wiki-rail-collapse {
      border: 0; background: none; padding: 0; cursor: pointer; font: inherit; font-size: 11px;
      text-transform: none; letter-spacing: 0; color: var(--accent-light);
    }
    .wiki-rail-collapse:hover { text-decoration: underline; }
    /* D15: the open page is in another tab. */
    .wiki-rail-elsewhere {
      display: flex; flex-wrap: wrap; gap: 2px 6px; align-items: baseline; width: 100%; box-sizing: border-box;
      margin: 2px 0 4px; padding: 5px 10px; border: 1px dashed var(--border-secondary); border-radius: 6px;
      background: none; font: inherit; font-size: 12px; text-align: left; color: var(--text-secondary);
    }
    button.wiki-rail-elsewhere { cursor: pointer; }
    button.wiki-rail-elsewhere:hover { border-color: var(--accent); }
    .wiki-rail-elsewhere-what { color: var(--text-muted); }
    .wiki-rail-elsewhere-title { font-weight: 600; min-width: 0; overflow-wrap: anywhere; }
    .wiki-rail-elsewhere-go { margin-left: auto; color: var(--accent-light); white-space: nowrap; }
    /* Latest's day labels and a row's effort chip. */
    .wiki-list-day { padding: 9px 10px 2px; font-size: 11px; color: var(--text-muted); font-weight: 600; }
    .wiki-latest-effort {
      flex: 0 1 auto; min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      border: 1px solid var(--border-secondary); border-radius: 5px; background: none; cursor: pointer;
      font: inherit; font-size: 10.5px; line-height: 15px; padding: 0 5px; color: var(--text-muted);
    }
    .wiki-latest-effort:hover { color: var(--accent-light); border-color: var(--accent); }
    /* A sub-effort's heading sits under its parent's, one step in. */
    .wiki-list-group.effort.sub { margin-left: 14px; }
    /* …and so is everything its open fold draws: rows, «+N more», ghosts and
       a hosted series, so its rows never read as the parent's. */
    .wiki-list .in-sub { margin-left: 14px; }
    .wiki-list .in-earlier { margin-left: 14px; }
    .wiki-list .in-sub.in-earlier { margin-left: 28px; }
    /* The Earlier tab's chips on a placed list; they wrap in a narrow rail. */
    .wiki-earlier-chips { display: flex; flex-wrap: wrap; gap: 4px; padding: 2px 10px 6px; }
    .wiki-earlier-chip {
      border: 1px solid var(--border-secondary); border-radius: 999px; background: none; cursor: pointer; white-space: nowrap;
      font: inherit; font-size: 11.5px; line-height: 16px; padding: 1px 8px; color: var(--text-muted);
    }
    .wiki-earlier-chip:hover { color: var(--text-primary); border-color: var(--accent); }
    .wiki-earlier-chip[aria-pressed="true"] { color: var(--text-primary); font-weight: 600; border-color: var(--accent); }
    .wiki-earlier-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .wiki-rail-earlier-error { padding: 6px 12px; font-size: 12px; color: var(--tone-warn); }
    /* A preview of the run over the rest: its line, and «new» on a heading. */
    .wiki-rail-preview-line { padding: 2px 12px 6px; font-size: 12px; line-height: 1.4; color: var(--text-secondary); }
    .wiki-rail-preview-line.broken { color: var(--tone-warn); }
    .wiki-preview-new { color: var(--tone-good); }
    /* A page row is two lines: line one is type icon · title · ★+age, and the
       META LINE under the title (\`.wiki-list-sub\`) carries the status pill, ✋,
       ⚑, the group chip and NEW. The title gets line one's width less the age,
       every title starts at the same x, and the ages form one column. A row with
       nothing for the meta line has none and stays one line. The meta line is a
       flex item with a 100% basis, so the row's own flex-wrap puts it on its
       own line; \`row-gap\` keeps it close to the title. */
    .wiki-list-item {
      padding: 7px 10px;
      border-radius: 7px;
      cursor: pointer;
      display: flex;
      align-items: flex-start;
      gap: 3px 8px;
      flex-wrap: wrap;
    }
    /* Indented by the icon column (14px + the row's 8px gap), so the marks sit
       under the title they describe. It wraps rather than clipping, as the
       backstop. */
    .wiki-list-sub {
      flex: 0 0 100%; box-sizing: border-box; padding-left: 22px; min-width: 0;
      display: flex; flex-wrap: wrap; align-items: center; gap: 3px 6px;
    }
    /* The one-line row's top margins (\`.wiki-list-item .wiki-status\` and its
       siblings, same specificity, declared later) would win over a plain
       \`.wiki-list-sub >\` rule; the item class here outranks them. Measured
       before: the centres sat 1.0px apart. */
    .wiki-list-item .wiki-list-sub .wiki-status, .wiki-list-item .wiki-list-sub .wiki-followup-flag,
    .wiki-list-item .wiki-list-sub .wiki-fold-chip, .wiki-list-item .wiki-list-sub .wiki-new-tag { margin: 0; }
    /* The WORK BAR (plan muninn-wiki-work-threads): four 3px steps, lit by the
       page's work term. First on the meta line and pulled into its 22px icon
       gutter: 15px wide at x 3–18, and the line's 4px gap puts the next mark
       at x 22, under the title. Its margin box is -4px, so it costs the line
       nothing. A line carrying the bar takes 4px gaps, not 6: its fullest
       form (pill, ⚑, ✋ 12, NEW, chip) measured 62+9+30+35px on CI's DejaVu
       Sans at the 260px rail, leaving the chip slot 44px against its 46px
       compact floor, so the chip wrapped; 4px gaps leave it 52. The e2e
       measures that line. */
    .wiki-work-bar { display: inline-flex; align-items: flex-end; gap: 1px; flex-shrink: 0; height: 9px; }
    .wiki-list-sub:has(> .wiki-work-bar:first-child) { column-gap: 4px; }
    .wiki-list-sub > .wiki-work-bar:first-child { margin: 0 0 0 -19px; }
    .wiki-work-bar i { display: block; width: 3px; border-radius: 1px; box-shadow: inset 0 0 0 1px var(--text-dim); }
    .wiki-work-bar i:nth-child(1) { height: 3px; }
    .wiki-work-bar i:nth-child(2) { height: 5px; }
    .wiki-work-bar i:nth-child(3) { height: 7px; }
    .wiki-work-bar i:nth-child(4) { height: 9px; }
    .wiki-work-bar i.on { background: var(--worked-ink); box-shadow: none; }
    /* The chip's slot: last on the meta line, it takes what the pill, ⚑, ✋
       and NEW leave, and it is the chip's container, so the chip swaps words
       for counts by that room (RAIL_CHIP_LABEL_*), not by the line's. Its floor
       is the compact form's (RAIL_CHIP_COMPACT_*), so a line too full for even
       that wraps the slot onto its own line rather than clipping a count. */
    .wiki-fold-chip-wrap {
      flex: 1 1 0; min-width: ${RAIL_CHIP_COMPACT}px; display: flex; align-items: center;
      container-type: inline-size; container-name: railchip;
    }
    .wiki-fold-chip-wrap.counts-narrow { min-width: ${RAIL_CHIP_COMPACT_NARROW}px; }
    .wiki-fold-chip-wrap.counts-wide { min-width: ${RAIL_CHIP_COMPACT_WIDE}px; }
    /* Every one-kind chip swaps at SHORT; a LONG one (\`is-long\`: the word
       \`superseded\`, or three digits) swaps earlier as well, at LONG > SHORT,
       so the LONG rule extends the band and needs no \`:not()\`. */
    @container railchip (max-width: ${RAIL_CHIP_LABEL_SHORT}px) {
      .wiki-fold-chip:not(.is-wide) { flex-shrink: 0; }
      .wiki-fold-chip:not(.is-wide) .wiki-fold-chip-label { display: none; }
      .wiki-fold-chip:not(.is-wide) .wiki-fold-chip-counts { display: inline; }
    }
    @container railchip (max-width: ${RAIL_CHIP_LABEL_LONG}px) {
      .wiki-fold-chip.is-long { flex-shrink: 0; }
      .wiki-fold-chip.is-long .wiki-fold-chip-label { display: none; }
      .wiki-fold-chip.is-long .wiki-fold-chip-counts { display: inline; }
    }
    @container railchip (max-width: ${RAIL_CHIP_LABEL_WIDE}px) {
      .wiki-fold-chip.is-wide { flex-shrink: 0; }
      .wiki-fold-chip.is-wide .wiki-fold-chip-label { display: none; }
      .wiki-fold-chip.is-wide .wiki-fold-chip-counts { display: inline; }
    }
    /* A two-kind \`counts-wide\` label (a three- or four-digit count) can be
       wider than the wide budget; the class is judged on the counts, so a
       narrower one (\`100 attached · 1 superseded\`, 166.9px) switches here too,
       to counts where its words would fit — the compact-before-clip policy. */
    @container railchip (max-width: ${RAIL_CHIP_LABEL_WIDE_3D}px) {
      .wiki-fold-chip.is-wide.counts-wide { flex-shrink: 0; }
      .wiki-fold-chip.is-wide.counts-wide .wiki-fold-chip-label { display: none; }
      .wiki-fold-chip.is-wide.counts-wide .wiki-fold-chip-counts { display: inline; }
    }
    .wiki-list-item:hover { background: var(--bg-surface); }
    .wiki-list-item.active { background: color-mix(in srgb, var(--accent) 14%, transparent); }
    .wiki-list-item:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    /* ⌖ Show in list: a brief ring on the row it scrolled to. */
    .wiki-list-item.reveal-flash { animation: wiki-reveal-flash 1.2s ease-out; }
    @keyframes wiki-reveal-flash {
      from { box-shadow: inset 0 0 0 2px var(--accent); }
      to { box-shadow: inset 0 0 0 2px transparent; }
    }
    @media (prefers-reduced-motion: reduce) { .wiki-list-item.reveal-flash { animation: none; } }
    /* The title's box: on a page row, line one less the icon and the ★+age; on
       a family or month header row, the label AND its roll-up chip, in the
       space the row's other parts leave — that width is what the header chip's
       container queries (\`railmid\`) read. \`container-type: inline-size\` is
       Chromium 105+ / Safari 16 / Firefox 110, and this UI is Chromium; \`:has()\`
       below is the same era. \`flex: 1 1 0\` so the box's HYPOTHETICAL size —
       what the row breaks lines on — is its floor rather than the length of the
       title text. */
    .wiki-list-mid {
      display: flex; align-items: flex-start; gap: 8px;
      flex: 1 1 0; min-width: ${RAIL_TITLE_MIN}px;
      container-type: inline-size; container-name: railmid;
    }
    /* A header row with a chip needs the label's floor, the gap and the widest
       COMPACT chip of the chip's digit class (\`counts-narrow\` for one count of up to
       three digits, \`counts-wide\` for a four-digit, three-digit-pair or
       three-plus-count one, the default in between — the painter sets it from the compact label); under that the row
       wraps instead. Page rows carry their chip on the meta line, so these
       match only header rows, whose box is the rail less 46.4px: they bind in
       a window narrow enough for the 45% viewport bound to take the rail under
       260px (measured: a 133.6px box at a 400px window, under the 142px
       default floor). */
    .wiki-list-mid:has(.wiki-fold-chip) { min-width: ${RAIL_MID_MIN_CHIP}px; }
    .wiki-list-mid:has(.wiki-fold-chip.counts-narrow) { min-width: ${RAIL_MID_MIN_CHIP_NARROW}px; }
    .wiki-list-mid:has(.wiki-fold-chip.counts-wide) { min-width: ${RAIL_MID_MIN_CHIP_WIDE}px; }
    /* Two lines, then clip: this wiki's titles carry their meaning in the second
       half, so a one-line ellipsis made sibling pages indistinguishable. The dot
       and the date sit on the first line.
       A real FLOOR, not a share: round 1 gave the chip \`flex-shrink: 1\` and round
       2 gave the title a 40% basis, and both are proportional — at the 260px rail
       the worst row still measured 10.0px of title and a chip label clipped to
       8.3px of its 142px. A proportion of too little is too little. The floor is
       absolute (\`RAIL_TITLE_MIN\`), the chip's compact form below is what makes it
       payable, and \`flex-wrap\` on the row is what happens when it is not. */
    .wiki-list-title {
      font-size: 12.5px; line-height: 1.3; color: var(--text-secondary);
      flex: 1 1 0; min-width: ${RAIL_TITLE_MIN}px;
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
      overflow: hidden; overflow-wrap: anywhere;
    }
    /* Flex-start row: the title's siblings are nudged down onto its first line
       (a 16.25px line box) so the row reads as one line when the title is one. */
    /* The type ICON: one fixed 14px lead column on every row (wiki-type-icon.ts),
       centred on the title's first 16.25px line. Coloured with the type dot's
       own tokens, so plan/archive stay dim and explainer amber. */
    .wiki-type-icon { width: 14px; height: 14px; flex-shrink: 0; margin-top: 1px; color: var(--text-dim); }
    .wiki-type-icon.ti-concept { color: var(--accent); }
    .wiki-type-icon.ti-entity { color: var(--status-cyan); }
    .wiki-type-icon.ti-source { color: var(--status-info); }
    .wiki-type-icon.ti-analysis { color: var(--status-magenta); }
    .wiki-type-icon.ti-explainer { color: var(--status-warning); }
    .wiki-type-icon.ti-note { color: var(--text-dim); }
    .wiki-list-item .wiki-list-meta { margin-top: 2px; }
    .wiki-list-item .wiki-status { margin-top: 1px; }
    .wiki-list-item .wiki-followup-flag { margin-top: 2px; }

    /* Recall sections (Activity · Pinned · Other pages · Bookkeeping) and the
       Jira-key jump header. One rule for all five — they are the same
       furniture, and the jump differs only by its tinted background. */
    .wiki-list-sec {
      display: flex; align-items: center; gap: 6px;
      padding: 10px 10px 3px; font-size: 10px; letter-spacing: .07em;
      text-transform: uppercase; color: var(--text-faint);
    }
    /* A FOLDABLE section header (Bookkeeping) is a button, so it inherits none
       of the header's own styling — it re-states it rather than layering, and
       the row's padding moves onto the button so the whole strip is the target. */
    .wiki-list-sec:has(> .wiki-sec-fold) { padding: 0; }
    .wiki-sec-fold {
      display: flex; align-items: center; gap: 6px; width: 100%;
      background: none; border: 0; cursor: pointer; text-align: left;
      padding: 10px 10px 3px;
      font-family: inherit; font-size: 10px; letter-spacing: .07em;
      text-transform: uppercase; color: var(--text-muted);
    }
    .wiki-sec-fold:hover { color: var(--text-secondary); }
    .wiki-sec-fold[disabled] { cursor: default; }
    /* --text-secondary, not --text-muted: this pill paints its own --bg-surface
       background, where muted measures 4.42:1 in the LIGHT theme (9.7:1 here) —
       under the 4.5:1 floor for a number the reader has to read. Measured on a
       body probe by the spec's contrast case, which reads whatever actually
       paints behind it rather than a token named in this file. */
    .wiki-sec-count {
      font-size: 10px; letter-spacing: 0; color: var(--text-secondary);
      background: var(--bg-surface); border-radius: 999px; padding: 0 6px;
    }
    /* The caret is the shape the group chip and the section header share, so
       they cannot come to point different ways for one state. An effort
       heading has its own 20 px round chevron (.wiki-effort-chev). */
    .wiki-fold-caret {
      display: inline-block; font-size: 9px; line-height: 1;
      transform: rotate(90deg); transition: transform .12s;
    }
    .folded > .wiki-fold-caret { transform: rotate(0deg); }
    /* The group chip on a parent row: what folds under it, and the control that
       opens it. --text-muted, not --text-dim: measured on a body probe against
       the rail's ground, dim is 3.24:1 dark / 3.74:1 light, under the 4.5:1 floor
       for text a reader has to READ — and this one carries a count.
       The background is TRANSPARENT rather than --bg-surface, and that is the
       measured half: over the surface token the same text reads 4.42:1 in the
       light theme (the row's own hover paints it, which is the state a reader
       clicks in), while over the pane it is 4.94:1. The border is what makes it
       a chip; the fill was costing legibility for nothing. Pinned by the spec's
       both-themes contrast case, which measures against whatever actually
       paints behind it. */
    .wiki-fold-chip {
      display: inline-flex; align-items: center; gap: 4px;
      background: transparent; border: 1px solid var(--border-primary);
      border-radius: 999px; padding: 0 7px; margin-top: 1px;
      font-family: inherit; font-size: 10.5px; line-height: 16px;
      color: var(--text-muted); cursor: pointer; white-space: nowrap;
      /* Shrinkable only in the FULL form, and only as a backstop: the container
         rules below hand the chip its compact form long before the words would
         have to clip, so this ellipsis is what a label wider than its class's
         measured worst case falls back to instead of overflowing the rail. */
      min-width: 0; flex-shrink: 1;
    }
    .wiki-fold-chip-label { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
    /* The COMPACT form — the counts alone, \`▸ 10 · 10\`. Rendered on every chip
       and hidden until the room the chip is given cannot hold the words (a page
       row's chip slot, \`railchip\`, above; a header row's box, below), which
       both attributes keep carrying either way. NEVER shrinks: a clipped count
       is a wrong count, and \`10 · 1\` is what \`10 · 10\` clips to. */
    .wiki-fold-chip-counts { display: none; }
    /* A family or month header's chip, on the header box (\`railmid\`). A
       one-kind roll-up swaps at SHORT, a LONG one (\`N superseded\`, three
       digits) at LONG as well; both fire only in a narrow window, where the 45%
       viewport bound takes the rail under 260px (a round removed them as dead
       and \`12 superseded\` clipped at a 460px window). A WIDE roll-up has its
       own breakpoint, since status words are shorter than "attached" — a chip
       priced at the attachment worst case went \`display:none\` at a mid of
       253.6px, exactly the 300px shipped rail. See RAIL_GROUP_CHIP_SWITCH. */
    @container railmid (max-width: ${RAIL_CHIP_SWITCH_SHORT}px) {
      .wiki-fold-chip.is-group:not(.is-wide) { flex-shrink: 0; }
      .wiki-fold-chip.is-group:not(.is-wide) .wiki-fold-chip-label { display: none; }
      .wiki-fold-chip.is-group:not(.is-wide) .wiki-fold-chip-counts { display: inline; }
    }
    @container railmid (max-width: ${RAIL_CHIP_SWITCH_LONG}px) {
      .wiki-fold-chip.is-group.is-long { flex-shrink: 0; }
      .wiki-fold-chip.is-group.is-long .wiki-fold-chip-label { display: none; }
      .wiki-fold-chip.is-group.is-long .wiki-fold-chip-counts { display: inline; }
    }
    @container railmid (max-width: ${RAIL_GROUP_CHIP_SWITCH}px) {
      .wiki-fold-chip.is-wide.is-group { flex-shrink: 0; }
      .wiki-fold-chip.is-wide.is-group .wiki-fold-chip-label { display: none; }
      .wiki-fold-chip.is-wide.is-group .wiki-fold-chip-counts { display: inline; }
    }
    .wiki-fold-chip:hover { color: var(--text-secondary); border-color: var(--accent); }
    /* The ROW's hover paints --bg-surface behind this transparent chip, where
       --text-muted measures 4.42:1 in the light theme — and hovering the row is
       the state the reader clicks the chip in. Secondary in both themes. */
    .wiki-list-item:hover .wiki-fold-chip { color: var(--text-secondary); }
    /* Forced open because the open page is inside: not a toggle, and it says so
       rather than reading as a control that does nothing. */
    .wiki-fold-chip[disabled] { cursor: default; opacity: .85; }
    /* A closed group hiding a child newer than its page: an amber dot on the
       chip's corner. Absolute, so the chip's measured widths do not move; the
       chip's title/aria-label say what it means. */
    .wiki-fold-chip.newer { position: relative; }
    .wiki-fold-chip.newer::after {
      content: ""; position: absolute; top: -3px; right: -3px; width: 7px; height: 7px;
      border-radius: 50%; background: var(--status-warning); box-shadow: 0 0 0 1.5px var(--bg-panel);
    }
    @media (forced-colors: active) { .wiki-fold-chip.newer::after { background: Highlight; box-shadow: none; } }
    /* A child row: indented under its parent, with a rail on the left so the
       group reads as one block rather than as rows that happen to be adjacent.
       The indent is on the ROW, so the row stays a full-width click target.
       A family/month MEMBER is drawn the same way and at the same depth — it is
       one page inside one block, which is the same statement — and a member's
       own attachment child indents one level further, where it reads as that
       page's child rather than as its sibling. */
    .wiki-list-item.child, .wiki-list-item.member { padding-left: 20px; position: relative; }
    .wiki-list-item.child::before, .wiki-list-item.member::before {
      content: ""; position: absolute; left: 10px; top: 4px; bottom: 4px;
      width: 2px; border-radius: 1px; background: var(--border-primary);
    }
    .wiki-list-item.child:hover::before, .wiki-list-item.member:hover::before { background: var(--accent); }
    .wiki-list-item.member.child { padding-left: 34px; }
    .wiki-list-item.member.child::before { left: 24px; }
    /* A family or month row. Not a rail ROW at all: it names no page, opens
       nothing and is not counted by \`#wikiCount\` — it is the fold control for
       the block under it, with a roll-up of what is in there. The furniture is
       the parent row's, deliberately: the same caret, the same chip with both
       label forms, and the same \`.wiki-list-mid\` container the width rules
       measure, so a group row and a group chip can never come to disagree about
       when the words no longer fit. */
    .wiki-list-group { padding: 0; }
    .wiki-group-fold {
      display: flex; align-items: flex-start; gap: 8px; width: 100%;
      background: none; border: 0; cursor: pointer; text-align: left;
      padding: 6px 10px 5px; font-family: inherit;
    }
    .wiki-group-fold[disabled] { cursor: default; }
    .wiki-group-fold .wiki-fold-caret { margin-top: 5px; color: var(--text-muted); }
    .wiki-group-fold:hover .wiki-fold-caret { color: var(--text-secondary); }
    /* The label is the prefix, and it is a NAME: same size and weight rules as a
       row title, so a folded slate reads as one entry in the list rather than as
       a section heading over it. */
    .wiki-group-label {
      font-size: 12.5px; line-height: 1.3; font-weight: 600;
      color: var(--text-secondary); flex: 1 1 0; min-width: ${RAIL_TITLE_MIN}px;
      overflow: hidden;
    }
    /* The NAME is the one line that ellipsizes (a series name wraps to two
       instead — see the series rules below). It is its own element so the
       census under it is not inside the clip: as a sibling span on one nowrap
       line the label ate the width first and the census rendered 15px of 65 at
       the 300px default. */
    .wiki-group-name {
      display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .wiki-group-fold:hover .wiki-group-label { color: var(--text-primary); }
    /* A SERIES row is the only group the reader AUTHORED, so it is the only one
       that carries the accent — a family and a month are the rail's own
       guesses about filenames and read as ordinary furniture. */
    .wiki-list-group.series .wiki-group-label { color: var(--accent-light); }
    /* The series RAIL: one 2px accent line from the series row down through its
       members, ghosts and \`+N more\` (\`.wiki-series-cont\`), so the reader sees
       where the series ends. The rows are flat siblings in \`#wikiList\`, so the
       line is one pseudo-element per row, flush with the next, and the LAST row
       of the run — the one whose next sibling does not continue it — caps it.
       Absolute, so it takes no row width: a border here cost the fold 2px and
       moved the chip breakpoint. It replaces the grey member rule on a series
       member; an attachment child keeps its own inner rule beside it. */
    .wiki-list-group.series, .wiki-list-more { position: relative; }
    .wiki-list-group.series::after, .wiki-series-cont::after {
      content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 2px;
      background: var(--accent); pointer-events: none;
    }
    .wiki-list-group.series::after { top: 4px; border-radius: 1px 1px 0 0; }
    .wiki-list-group.series:not(:has(+ .wiki-series-cont))::after,
    .wiki-series-cont:not(:has(+ .wiki-series-cont))::after { bottom: 4px; border-radius: 0 0 1px 1px; }
    .wiki-list-group.series:not(:has(+ .wiki-series-cont))::after { border-radius: 1px; }
    .wiki-list-item.member.wiki-series-cont:not(.child)::before,
    .wiki-list-ghost.wiki-series-cont::before { display: none; }
    .wiki-list-item.wiki-series-cont:hover::after { background: var(--accent-light); }
    /* LATEST: the newest plan of a series is a filled node ON the series rail
       (the member's ::before is free — the grey member rule is hidden on a
       series row). Outside a series body (pinned, lifted) there is no rail, so
       the same dot sits at the row's left edge on ::after. Absolute either way:
       no row width, so no budget in wiki-rail-width.ts moves. */
    .wiki-list-item.latest { position: relative; }
    .wiki-list-item.latest.wiki-series-cont:not(.child)::before,
    .wiki-list-item.latest:not(.wiki-series-cont)::after {
      content: ""; display: block; position: absolute; top: 11px; width: 8px; height: 8px;
      border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 2px var(--bg-panel);
      pointer-events: none;
    }
    .wiki-list-item.latest.wiki-series-cont:not(.child)::before { left: -3px; bottom: auto; }
    .wiki-list-item.latest:not(.wiki-series-cont)::after { left: 1px; }
    /* Forced colours repaint a background as Canvas, which would erase the
       rail; the border it replaced stayed visible. The hover selector is listed
       so its higher specificity cannot win back the Canvas. */
    @media (forced-colors: active) {
      .wiki-list-group.series::after, .wiki-series-cont::after,
      .wiki-list-item.wiki-series-cont:hover::after { background: CanvasText; }
      .wiki-list-item.latest.wiki-series-cont:not(.child)::before,
      .wiki-list-item.latest:not(.wiki-series-cont)::after { background: Highlight; box-shadow: none; }
    }
    /* A series NAME wraps to two lines, like a page title, rather than
       ellipsizing on one: the roll-up moved to its own line under it, so the
       name has the whole row, and this wiki's series labels carry their meaning
       in the second half. */
    .wiki-list-group.series .wiki-group-name {
      white-space: normal; overflow-wrap: anywhere;
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
    }
    /* The series ROLL-UP line. Each count is one nowrap unit, so the line
       wraps BETWEEN counts and never clips one. --text-muted over the pane (the
       group row paints no hover fill); the two live statuses take the colours
       their row pills use, both measured ≥ 6.3:1 in the light theme (see
       .wiki-new-tag). Blocked stays muted: the warning amber is 3.19:1 light. */
    .wiki-group-rollup {
      display: block; color: var(--text-muted); font-size: 10.5px; font-weight: 400;
      line-height: 1.45; margin-top: 1px; white-space: normal;
    }
    .wiki-rollup-part { white-space: nowrap; }
    .wiki-rollup-part.s-shipped { color: var(--tok-str); }
    .wiki-rollup-part.s-in-flight { color: var(--accent-light); }
    .wiki-rollup-sep { color: var(--text-muted); }
    .wiki-group-fold:hover .wiki-group-rollup { color: var(--text-secondary); }
    /* An EFFORT fold heading (plan muninn-wiki-rail-effort-headings, D2):
       the toggle button holds the chevron and the name, and its ::after is
       stretched over the whole heading, so a click anywhere on it folds. The
       info button and «Open →» sit above that layer as their own controls;
       the hand count and the age sit under it (the toggle's title says what
       they mean). Line one is toggle · info · hand · age; line two the state
       word (D8) · N pages · the plan-status roll-up, which wraps between its
       parts and never clips one. The name wraps to two lines before it clips. */
    .wiki-list-group.effort { position: relative; display: block; padding: 6px 10px 5px 6px; }
    .wiki-list-group.effort:hover { background: var(--bg-surface); }
    .wiki-effort-line { display: flex; align-items: flex-start; gap: 6px; min-width: 0; }
    .wiki-effort-toggle {
      flex: 0 1 auto; min-width: 0; display: flex; align-items: flex-start; gap: 6px;
      padding: 0; border: 0; border-radius: 4px; background: none; color: inherit;
      font: inherit; text-align: left; cursor: pointer;
    }
    .wiki-effort-toggle::after { content: ""; position: absolute; inset: 0; }
    .wiki-effort-toggle[disabled] { cursor: default; }
    .wiki-effort-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    /* The 20 px round chevron (F1): it turns when the fold opens. Only this
       control uses it; the other rail folds keep the 9 px caret. */
    .wiki-effort-chev {
      flex: 0 0 20px; width: 20px; height: 20px; border-radius: 50%;
      display: grid; place-items: center; background: var(--bg-surface); color: var(--text-secondary);
      transition: transform .12s, background .12s;
    }
    .wiki-list-group.effort:hover .wiki-effort-chev {
      background: color-mix(in srgb, var(--accent) 22%, transparent); color: var(--accent-light);
    }
    .wiki-effort-toggle[aria-expanded="true"] .wiki-effort-chev { transform: rotate(90deg); }
    .wiki-effort-name {
      min-width: 0; padding-top: 1px; font-size: 13.5px; line-height: 18px; font-weight: 600;
      color: var(--text-primary); overflow-wrap: anywhere;
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
    }
    .wiki-effort-info {
      position: relative; z-index: 1; flex: 0 0 auto; width: 20px; height: 20px; margin: 0;
      display: grid; place-items: center; padding: 0; border: 0; border-radius: 50%;
      background: none; color: var(--text-muted); cursor: pointer;
    }
    .wiki-effort-info:hover, .wiki-effort-info[aria-expanded="true"] { color: var(--accent-light); background: var(--bg-panel); }
    .wiki-effort-info:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .wiki-effort-right {
      flex: 0 0 auto; margin-left: auto; display: flex; align-items: center; gap: 6px;
      line-height: 20px; font-size: 11px; font-variant-numeric: tabular-nums;
    }
    .wiki-effort-moves { color: var(--text-secondary); white-space: nowrap; }
    .wiki-effort-age { color: var(--text-muted); white-space: nowrap; }
    .wiki-effort-meta { margin-top: 1px; padding-left: 26px; }
    /* «Open →»: shown on the heading's hover and focus-within, over the bottom
       right of the heading. Hidden it stays in the layout, transparent and
       with no pointer, so Tab still reaches it and an unseen link never
       catches a click; under (hover: none) it always shows, and line two
       reserves its width. */
    .wiki-effort-open {
      position: absolute; z-index: 1; right: 8px; bottom: 4px; font-size: 11px; line-height: 16px;
      color: var(--accent-light); text-decoration: none; white-space: nowrap;
      padding: 0 6px; border-radius: 4px; background: var(--bg-panel); box-shadow: 0 0 0 1px var(--border-secondary);
      opacity: 0; pointer-events: none;
    }
    .wiki-list-group.effort:hover .wiki-effort-open,
    .wiki-list-group.effort:focus-within .wiki-effort-open { opacity: 1; pointer-events: auto; }
    .wiki-effort-open:hover { text-decoration: underline; }
    .wiki-effort-open:focus-visible, .wiki-effort-more:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    @media (hover: none) {
      .wiki-effort-open { opacity: 1; pointer-events: auto; }
      .wiki-effort-meta { padding-right: 64px; }
    }
    /* The state as a coloured word (D8), in the heading, the info popover and
       the help text. Tokens every theme sets; each pair measured at 4.5:1 or
       more on the rail's ground (e2e/wiki-rail-efforts.spec.ts). */
    .wiki-effort-state { color: var(--text-secondary); }
    .wiki-effort-state.st-active, .wiki-effort-state.st-rising { color: var(--accent-light); }
    .wiki-effort-state.st-cooling, .wiki-effort-state.st-new { color: var(--tone-info); }
    .wiki-effort-state.st-quiet, .wiki-effort-state.st-fading, .wiki-effort-state.st-earlier { color: var(--text-muted); }
    .wiki-effort-state.st-proposed, .wiki-effort-state.st-steady { color: var(--text-secondary); }
    .wiki-effort-state.st-blocked { color: var(--tone-err); }
    .wiki-effort-state.st-shipped { color: var(--tone-good); }
    /* An open fold's derived-from tree (D4). Level i's guide line sits at
       16 px + i × 14 px, the first under the chevron's centre; a row's text
       starts 10 px right of its own level. Guide lines are absolute, so they
       cost no width. */
    .wiki-list-group.effort:not(.folded):has(+ .wiki-list-item.tree)::after {
      content: ""; position: absolute; left: 16px; top: 26px; bottom: 0;
      border-left: 1px solid var(--border-secondary); pointer-events: none;
    }
    .wiki-list-item.member.tree { padding-left: calc(26px + var(--tree-level, 0) * 14px); }
    .wiki-list-item.member.tree::before { display: none; }
    .wiki-tree-v, .wiki-tree-e {
      position: absolute; left: calc(16px + var(--tl, 0) * 14px); pointer-events: none;
      border-left: 1px solid var(--border-secondary);
    }
    .wiki-tree-v { top: 0; bottom: 0; }
    .wiki-tree-e { top: 0; height: 15px; width: 7px; border-bottom: 1px solid var(--border-secondary); border-bottom-left-radius: 4px; }
    /* A row's role in its effort, on the meta line of a row in an open fold. */
    .wiki-effort-role {
      flex-shrink: 0; font-size: 10.5px; line-height: 14px; padding: 0 4px;
      border: 1px solid var(--border-secondary); border-radius: 4px; color: var(--text-muted);
    }
    /* The trunk runs on to «+N more» (D4). */
    .wiki-list-more.wiki-effort-more { padding-left: 26px; }
    .wiki-list-more.wiki-effort-more::before {
      content: ""; position: absolute; left: 16px; top: 0; height: 50%; width: 7px; pointer-events: none;
      border-left: 1px solid var(--border-secondary); border-bottom: 1px solid var(--border-secondary); border-bottom-left-radius: 4px;
    }
    /* The ACTIVITY heading's lens switch and «?» (effort-headings D5, D7),
       drawn while an effort fold draws. Mixed case: the heading's caps and
       tracking are for its label only. */
    .wiki-rail-lens {
      margin-left: auto; display: inline-flex; border: 1px solid var(--border-secondary); border-radius: 999px;
      overflow: hidden; text-transform: none; letter-spacing: 0;
    }
    .wiki-rail-lens-btn {
      font: inherit; font-size: 10.5px; line-height: 16px; padding: 0 7px; border: 0;
      background: none; color: var(--text-muted); cursor: pointer;
    }
    .wiki-rail-lens-btn[aria-pressed="true"] { background: var(--bg-surface); color: var(--text-primary); }
    .wiki-rail-help {
      flex: 0 0 auto; width: 18px; height: 18px; padding: 0; border: 1px solid var(--border-secondary); border-radius: 50%;
      background: none; color: var(--text-muted); font: inherit; font-size: 11px; line-height: 16px;
      text-transform: none; letter-spacing: 0; cursor: pointer;
    }
    .wiki-rail-help:hover, .wiki-rail-help[aria-expanded="true"] { color: var(--accent-light); border-color: var(--accent); }
    .wiki-rail-lens-btn:focus-visible, .wiki-rail-help:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    /* Overview's heading line two: the state and the summary's first sentence,
       one clamped line (D3); the title holds the whole sentence. */
    .wiki-effort-meta.wiki-effort-calm {
      display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere;
    }
    /* The info popover (D3): one element on <body>, placed under its button. */
    .wiki-effort-pop {
      position: fixed; z-index: 60; box-sizing: border-box; overflow: auto; padding: 10px 12px;
      background: var(--bg-panel); border: 1px solid var(--border-secondary); border-radius: 8px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, .25); font-size: 12px; line-height: 1.45;
      color: var(--text-secondary); overflow-wrap: anywhere;
    }
    .wiki-effort-pop[hidden] { display: none; }
    .wiki-effort-pop:focus { outline: none; }
    .wiki-effort-pop-head { margin-bottom: 4px; }
    .wiki-effort-pop-name { font-weight: 600; color: var(--text-primary); }
    .wiki-effort-pop p { margin: 4px 0; }
    .wiki-effort-pop b { font-weight: 600; color: var(--text-primary); }
    .wiki-effort-pop-open { display: inline-block; margin-top: 6px; color: var(--accent-light); text-decoration: none; border-radius: 2px; }
    .wiki-effort-pop-open:hover { text-decoration: underline; }
    .wiki-effort-pop-open:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    /* \`N of M shown\` — a facet is hiding part of the series. Its OWN line under
       the name, because the census is the one thing on a group row a reader has
       to READ and the name is allowed to take the rest. */
    .wiki-group-sub {
      display: block; color: var(--text-muted); font-size: 10.5px; font-weight: 400;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    /* The «Earlier work» shelf (plan muninn-wiki-rail-earlier-work): one row
       for the whole Series block, «Open ends» and «Finished» labels, month
       labels, an open end in the effort heading's box (D4) and a finished
       series as one line (D5). Each series keeps .wiki-list-group.series, so
       the rules here override the series row's accent name and wrap. */
    .wiki-list-shelf { padding: 2px 6px 4px; }
    .wiki-shelf-fold {
      display: flex; align-items: center; gap: 8px; width: 100%; padding: 5px 8px 5px 4px;
      border: 1px solid var(--border-secondary); border-radius: 8px; background: none;
      color: var(--text-secondary); font: inherit; font-size: 12px; text-align: left; cursor: pointer;
    }
    .wiki-shelf-fold:hover { background: var(--bg-surface); }
    .wiki-shelf-fold[disabled] { cursor: default; }
    .wiki-shelf-fold:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .wiki-shelf-fold[aria-expanded="true"] .wiki-effort-chev { transform: rotate(90deg); }
    .wiki-shelf-text { flex: 1; min-width: 0; }
    .wiki-shelf-text b { color: var(--text-primary); font-weight: 600; }
    .wiki-shelf-sub {
      padding: 8px 10px 2px 12px; font-size: 10px; letter-spacing: .07em; text-transform: uppercase;
      color: var(--text-muted); font-weight: 600;
    }
    .wiki-shelf-n { letter-spacing: 0; font-weight: 500; }
    .wiki-shelf-month { padding: 6px 10px 1px 12px; font-size: 10.5px; color: var(--text-muted); }
    .wiki-list-group.series.in-shelf.folded::after { display: none; }
    .wiki-list-group.series.shelf-head { position: relative; display: block; padding: 6px 10px 5px 6px; }
    .wiki-list-group.series.shelf-head:hover { background: var(--bg-surface); }
    .wiki-list-group.series.shelf-head .wiki-group-fold { width: auto; padding: 0; gap: 6px; }
    .wiki-list-group.series.shelf-head .wiki-group-label { flex: 0 1 auto; min-width: 0; color: inherit; }
    .wiki-list-group.series.shelf-head:hover .wiki-effort-chev {
      background: color-mix(in srgb, var(--accent) 22%, transparent); color: var(--accent-light);
    }
    .wiki-list-group.series.shelf-line .wiki-group-fold { align-items: center; gap: 7px; padding: 3px 10px 3px 12px; }
    .wiki-list-group.series.shelf-line .wiki-group-label { font-weight: 400; color: var(--text-secondary); }
    .wiki-list-group.series.shelf-line:not(.folded) .wiki-group-label { font-weight: 600; color: var(--text-primary); }
    .wiki-list-group.series.shelf-line .wiki-group-name {
      display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; -webkit-line-clamp: unset;
    }
    .wiki-shelf-dot {
      --sc: var(--tone-good); flex: 0 0 7px; width: 7px; height: 7px; border-radius: 50%;
      box-shadow: inset 0 0 0 1.5px var(--sc);
    }
    .wiki-shelf-dot.st-quiet { --sc: var(--text-muted); }
    .wiki-shelf-count, .wiki-list-group.series.shelf-line .wiki-effort-age {
      flex: 0 0 auto; font-size: 11px; color: var(--text-muted); font-variant-numeric: tabular-nums;
    }
    .wiki-shelf-count.parked { color: var(--text-secondary); }
    .wiki-group-sub.wraps { white-space: normal; overflow-wrap: anywhere; }
    /* A series at the foot of an effort fold (D8): a sub-fold at the fold's
       row depth, its series rail on the fold's trunk line (16 px), its
       members one step further in. */
    .wiki-list-group.series.in-effort .wiki-group-fold { align-items: center; gap: 6px; padding: 3px 10px 3px 26px; }
    .wiki-list-group.series.in-effort .wiki-group-label { font-weight: 400; color: var(--text-secondary); }
    .wiki-list-group.series.in-effort .wiki-group-label b { font-weight: 600; color: var(--text-primary); }
    .wiki-list-group.series.in-effort .wiki-group-name {
      display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; -webkit-line-clamp: unset;
    }
    .wiki-list-group.series.in-effort .wiki-effort-chev { flex-basis: 16px; width: 16px; height: 16px; }
    .wiki-effort-series[aria-expanded="true"] .wiki-effort-chev { transform: rotate(90deg); }
    .wiki-list-group.series.in-effort.folded::after { display: none; }
    .wiki-list-group.series.in-effort::after, .wiki-series-cont.nested::after { left: 16px; }
    .wiki-list-item.member.nested, .wiki-list-ghost.nested { padding-left: 32px; }
    .wiki-list-item.member.nested.child { padding-left: 46px; }
    .wiki-list-item.member.nested.child::before { left: 36px; }
    /* «Earlier in this effort» (rail tabs PR 2): the same sub-fold row, with no
       series rail; open, its tree hangs under its own chevron. */
    .wiki-list-group.earlier-in { position: relative; }
    .wiki-list-group.earlier-in .wiki-group-fold { align-items: center; gap: 6px; padding: 3px 10px 3px 26px; }
    .wiki-list-group.earlier-in .wiki-group-label { font-weight: 400; color: var(--text-secondary); }
    .wiki-list-group.earlier-in .wiki-effort-chev { flex-basis: 16px; width: 16px; height: 16px; }
    .wiki-earlier-in-fold[aria-expanded="true"] .wiki-effort-chev { transform: rotate(90deg); }
    /* The latest dot centred on the moved rail (16 px + 1 − 4). */
    .wiki-list-item.latest.wiki-series-cont.nested:not(.child)::before { left: 13px; }
    /* The fold's own ghosts follow the series: its rail ends at its last row. */
    .wiki-list-group.series.in-effort:not(:has(+ .wiki-series-cont.nested))::after { bottom: 4px; border-radius: 1px; }
    .wiki-series-cont.nested:not(:has(+ .wiki-series-cont.nested))::after { bottom: 4px; border-radius: 0 0 1px 1px; }
    /* ✋ N = open NextMoves steps waiting on the reader, on the meta line beside
       the status pill and the ⚑. */
    .wiki-moves-flag { font-size: 10.5px; line-height: 16px; color: var(--text-secondary); white-space: nowrap; flex-shrink: 0; }
    /* Issue mark: one ticket glyph (+ a count) per row, in a COLUMN of its
       own inside .wiki-list-title, never inside the clamp, where it would be
       clipped on a third line. The title element stays ONE row item (a seventh
       flex item would cost the title its floor). Filled = stamped, outline =
       inferred. The mark is part of the row, one click target. */
    .wiki-list-title.has-issues {
      display: flex; flex-wrap: wrap; align-items: flex-start; gap: 2px 4px;
      -webkit-line-clamp: unset; overflow: visible;
    }
    /* The text's own floor is what decides where the column goes: beside the
       text while the text keeps RAIL_TITLE_MIN, under it (flush right)
       otherwise. */
    .wiki-list-title-text {
      flex: 1 1 0; min-width: ${RAIL_TITLE_MIN}px;
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
      overflow: hidden; overflow-wrap: anywhere;
    }
    .wiki-issue-pills { flex: 0 0 auto; margin: 1px 0 0 auto; }
    .wiki-issue-pill {
      display: inline-flex; align-items: center; gap: 2px; height: 13px;
      font-family: ui-monospace, Menlo, monospace; font-size: 9.5px; line-height: 13px;
      color: var(--text-muted);
    }
    .wiki-issue-pill:not(.inferred) .wiki-issue-glyph .tk { fill: currentColor; }
    .wiki-issue-glyph { flex-shrink: 0; }
    /* The hovered and the active row paint a fill under the mark, where
       --text-muted measures 4.42:1 and 4.24:1 in the light theme. */
    .wiki-list-item:hover .wiki-issue-pill,
    .wiki-list-item.active .wiki-issue-pill { color: var(--text-secondary); }
    .wiki-chip-row-label {
      align-self: center; font-size: 11px; color: var(--text-muted); margin-right: 2px;
    }
    /* A GHOST row: a series member the reader pinned, named inside the fold so
       the roll-up's count and the rows agree. Not a control and not a link —
       there is nothing to open that is not already on screen — so it takes no
       hover, no pointer and no pin. */
    .wiki-list-ghost {
      display: flex; align-items: baseline; gap: 8px;
      padding: 5px 10px 5px 20px; position: relative;
      font-size: 12px; color: var(--text-muted);
    }
    .wiki-list-ghost::before {
      content: ""; position: absolute; left: 10px; top: 4px; bottom: 4px;
      width: 2px; border-radius: 1px; background: var(--border-primary);
    }
    .wiki-list-ghost-title {
      flex: 1 1 0; min-width: 0;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .wiki-list-ghost-note { flex-shrink: 0; font-size: 10.5px; color: var(--text-muted); }
    /* PICK UP (plan muninn-wiki-pick-up, D2/D6/D11): five pointers above Work
       threads, two lines each (the age and the title, then edits, sessions
       and the card that draws the page). Buttons, not page rows: no relPath,
       no .active mark, not counted. Each line is one line, cut with an
       ellipsis; the hover holds both in full. */
    .wiki-pickup { display: flex; flex-direction: column; gap: 1px; margin: 1px 0 6px; }
    .wiki-pickup-row {
      display: grid; grid-template-columns: 28px minmax(0, 1fr); column-gap: 6px; align-items: start;
      width: 100%; padding: 3px 10px 3px 4px; border: 0; border-radius: 6px;
      background: none; color: inherit; font-family: inherit; text-align: left; cursor: pointer;
    }
    .wiki-pickup-row:hover { background: var(--bg-surface); }
    .wiki-pickup-row:focus-visible { background: var(--bg-surface); outline: 2px solid var(--accent); outline-offset: -2px; }
    .wiki-pickup-age {
      font-size: 10.5px; line-height: 17px; text-align: right; font-variant-numeric: tabular-nums;
      color: var(--text-secondary);
    }
    .wiki-pickup-text { display: block; min-width: 0; }
    .wiki-pickup-title, .wiki-pickup-meta { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .wiki-pickup-title { font-size: 12.5px; line-height: 17px; color: var(--text-primary); }
    .wiki-pickup-meta { font-size: 10.5px; line-height: 15px; color: var(--text-muted); }
    /* The row a Pick up jump revealed, until the next render: a line round the
       row, not a fill, so it never reads as the current page's tint. The jump
       focuses the row, so this is its focus ring too. */
    .wiki-list-item.pickup-hl { outline: 2px solid var(--accent); outline-offset: -2px; }
    @media (forced-colors: active) { .wiki-list-item.pickup-hl { outline-color: Highlight; } }
    /* WORK THREADS (plan muninn-wiki-work-threads, PR 5): one card per thread
       above Activity. The header is a fold button (a thread glyph, the name,
       "N sessions · ✋ M" over "since <first>" and the age chip, then "▸ Show N pages") beside a
       📌. Every header is an outlined box, so it never reads as a page row;
       an OPEN card turns the outline accent and carries it round its focus
       rows and its \`touched:\` line (links, not rows). The rows' outline is
       inset shadow plus the absolute ::before rule — no padding, so every
       width budget a plain row has holds unchanged at the 260px rail. */
    .wiki-thread-card {
      display: flex; align-items: flex-start;
      border: 1px solid var(--border-secondary); border-radius: 8px; margin: 2px 0 6px;
    }
    .wiki-thread-card:hover { border-color: var(--text-dim); }
    .wiki-thread-card.open {
      border-color: var(--accent);
      border-bottom-color: color-mix(in srgb, var(--accent) 35%, var(--bg-panel));
      border-radius: 8px 8px 0 0; margin-bottom: 0;
      background: color-mix(in srgb, var(--accent) 10%, var(--bg-panel));
    }
    .wiki-thread-fold {
      display: flex; align-items: flex-start; gap: 6px; flex: 1 1 0; min-width: 0;
      background: none; border: 0; cursor: pointer; text-align: left;
      padding: 6px 0 5px 9px; font-family: inherit;
    }
    /* 1 px border + 9 px padding: the glyph sits where a row's type icon does. */
    .wiki-thread-glyph { flex-shrink: 0; margin-top: 1px; color: var(--text-muted); }
    .wiki-thread-fold:hover .wiki-thread-glyph { color: var(--text-secondary); }
    .wiki-thread-card.open .wiki-thread-glyph { color: var(--accent-light); }
    .wiki-thread-label { display: block; flex: 1 1 0; min-width: 0; }
    .wiki-thread-name {
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
      overflow: hidden; overflow-wrap: anywhere;
      font-size: 12.5px; line-height: 1.3; font-weight: 600; color: var(--text-secondary);
    }
    .wiki-thread-fold:hover .wiki-thread-name,
    .wiki-thread-card.open .wiki-thread-name { color: var(--text-primary); }
    /* Two meta lines, \`N sessions · ✋ M\` over \`since <first>\` and the age chip: by the width
       table in src/wiki/CLAUDE.md (Work threads) each is one line at the 260
       and 300px rails on macOS and Linux DejaVu fonts, so nothing is cut and
       nothing needs an ellipsis. A part is an inline block, so under 260 (the
       viewport bound) a line breaks between parts, and inside a part only when
       the part alone is wider than the rail. */
    .wiki-thread-meta {
      display: block; margin-top: 1px; font-size: 10.5px; font-weight: 400; line-height: 1.45;
      color: var(--text-muted);
    }
    .wiki-thread-line { display: block; }
    .wiki-thread-line > span { display: inline-block; }
    .wiki-thread-fold:hover .wiki-thread-meta,
    .wiki-thread-card.open .wiki-thread-meta { color: var(--text-secondary); }
    /* The age chip (plan muninn-wiki-pick-up, D5/D14): the time since the
       card's newest session edit on its focus pages, in the slot the span's
       \`→ last\` held, so the header shows one recency. A part of the line
       like the others, so a narrow rail breaks before it, never inside it. */
    .wiki-thread-age {
      padding: 0 5px; border: 1px solid var(--border-secondary); border-radius: 999px;
      line-height: 13px; color: var(--text-secondary);
    }
    /* What a click does, in words: the header is a fold, not a link. */
    .wiki-thread-disclose {
      display: block; margin-top: 2px; font-size: 10.5px; line-height: 1.45;
      font-weight: 600; color: var(--accent-light);
    }
    .wiki-sr-only {
      position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
      overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0;
    }
    /* The 📌: grey until pinned (aria-pressed carries the state; the glyph is
       an emoji, so a filter is the only dim it takes). The resting grey's
       MEDIAN ink pixel holds 3:1 against the rail (WCAG 1.4.11) on macOS and
       Linux fonts: light darkens the grey pin, dark brightens it. 24px tall
       (WCAG 2.5.8): the 3px bottom padding adds height, the glyph stays put. */
    .wiki-thread-pin {
      --thread-pin-rest: grayscale(1) brightness(2.2) opacity(.8);
      flex-shrink: 0; background: none; border: 0; cursor: pointer;
      padding: 5px 9px 3px 4px; min-width: 24px; font-size: 11px; line-height: 16px;
      filter: var(--thread-pin-rest);
    }
    @media (prefers-color-scheme: light) { .wiki-thread-pin { --thread-pin-rest: grayscale(1) brightness(.55); } }
    html[data-theme="light"] .wiki-thread-pin { --thread-pin-rest: grayscale(1) brightness(.55); }
    html[data-theme="dark"] .wiki-thread-pin { --thread-pin-rest: grayscale(1) brightness(2.2) opacity(.8); }
    .wiki-thread-pin.on, .wiki-thread-pin:hover, .wiki-thread-pin:focus-visible { filter: none; }
    /* Forced colours paint a Canvas backplate behind the glyph, and the filter
       paints it too: brightness(.55) turned a white Canvas into a grey square.
       The Canvas follows the OS scheme, never the theme toggle, so these key on
       prefers-color-scheme alone. Each keeps its Canvas: brightness keeps black
       black, contrast keeps white white. Grey alone read 2.5:1 on Linux fonts. */
    @media (forced-colors: active) {
      .wiki-thread-pin, html[data-theme] .wiki-thread-pin { --thread-pin-rest: grayscale(1) brightness(2.2) opacity(.8); }
    }
    @media (forced-colors: active) and (prefers-color-scheme: light) {
      .wiki-thread-pin, html[data-theme] .wiki-thread-pin { --thread-pin-rest: grayscale(1) contrast(2); }
    }
    /* The open card's body: every row in the threads section (a focus row and
       any attachment child under it) and the touched line sit inside the
       card's accent outline, square-cornered, the last one closing it. */
    .wiki-list-item[data-section="threads"], .wiki-thread-touched, .wiki-thread-inline {
      border-radius: 0; box-shadow: inset 1px 0 var(--accent), inset -1px 0 var(--accent);
    }
    /* PR 4's lines inside an open card (a split session's title, an
       \`also in:\` line, \`▸ split into N sessions\`): the same outline, and
       the last one closes the card like the touched line. */
    .wiki-thread-inline:not(:has(+ .wiki-list-item[data-section="threads"], + .wiki-thread-touched, + .wiki-thread-inline)) {
      border-radius: 0 0 8px 8px; margin-bottom: 8px;
      box-shadow: inset 1px 0 var(--accent), inset -1px 0 var(--accent), inset 0 -1px var(--accent);
    }
    .wiki-list-item[data-section="threads"]:not(:has(+ .wiki-list-item[data-section="threads"], + .wiki-thread-touched, + .wiki-thread-inline)),
    .wiki-thread-touched {
      border-radius: 0 0 8px 8px; margin-bottom: 8px;
      box-shadow: inset 1px 0 var(--accent), inset -1px 0 var(--accent), inset 0 -1px var(--accent);
    }
    /* The focus row's left edge is also its ::before rule, drawn on the
       outline: it is what forced colours keep (they drop box shadows), and
       where a series plan's latest dot sits. */
    .wiki-list-item.thread-row { position: relative; }
    .wiki-list-item.thread-row::before {
      content: ""; position: absolute; left: 0; top: 0; bottom: 0;
      width: 1px; background: var(--accent); pointer-events: none;
    }
    /* ⌖ Show in list on a card row: the flash animates box-shadow, so it
       ends on the card's outline (the closing row's bottom edge included)
       instead of wiping it for 1.2 s. Under no-preference only, so the
       reduced-motion \`animation: none\` above stays the whole answer. */
    @media (prefers-reduced-motion: no-preference) {
      .wiki-list-item[data-section="threads"].reveal-flash { animation-name: wiki-reveal-flash-thread; }
      .wiki-list-item[data-section="threads"]:not(:has(+ .wiki-list-item[data-section="threads"], + .wiki-thread-touched, + .wiki-thread-inline)).reveal-flash {
        animation-name: wiki-reveal-flash-thread-last;
      }
    }
    @keyframes wiki-reveal-flash-thread {
      from { box-shadow: inset 0 0 0 2px var(--accent); }
      to { box-shadow: inset 1px 0 var(--accent), inset -1px 0 var(--accent); }
    }
    @keyframes wiki-reveal-flash-thread-last {
      from { box-shadow: inset 0 0 0 2px var(--accent); }
      to { box-shadow: inset 1px 0 var(--accent), inset -1px 0 var(--accent), inset 0 -1px var(--accent); }
    }
    /* On the row that closes the card, the straight rule stops above the
       rounded corner, which the inset shadow draws (not in forced colours,
       which drop the shadow: there the rule runs to the bottom, below). */
    .wiki-list-item.thread-row:not(:has(+ .wiki-list-item[data-section="threads"], + .wiki-thread-touched, + .wiki-thread-inline))::before { bottom: 8px; }
    /* A card's newest series plan: its dot is centred ON the card's edge. */
    .wiki-list-item.latest.thread-row:not(.wiki-series-cont)::after { left: -3.5px; }
    .wiki-thread-touched { padding: 1px 10px 6px 32px; font-size: 11px; line-height: 1.5; color: var(--text-muted); overflow-wrap: anywhere; }
    .wiki-thread-inline { padding: 1px 10px 4px 32px; font-size: 11px; line-height: 1.5; color: var(--text-muted); overflow-wrap: anywhere; }
    .wiki-thread-session { padding-top: 4px; color: var(--text-secondary); font-weight: 600; }
    .wiki-thread-session-span { font-weight: 400; color: var(--text-muted); }
    .wiki-thread-split { padding-left: 26px; }
    .wiki-thread-split-btn {
      font: inherit; font-weight: 600; color: var(--accent-light); background: none; border: 0;
      padding: 2px 4px; min-height: 24px; cursor: pointer;
    }
    .wiki-thread-split-btn[aria-disabled="true"] { color: var(--text-muted); cursor: default; }
    /* The card's ⋯ (PR 4) stacks under the 📌, so the label keeps its width
       (the width table in src/wiki/CLAUDE.md, Work threads). */
    .wiki-thread-acts { display: flex; flex-direction: column; align-items: center; flex-shrink: 0; }
    .wiki-thread-menu {
      background: none; border: 0; cursor: pointer; color: var(--text-muted);
      font: inherit; font-size: 13px; line-height: 16px; padding: 2px 9px 4px 4px; min-width: 24px; min-height: 24px;
    }
    .wiki-thread-menu:hover, .wiki-thread-menu:focus-visible, .wiki-thread-menu[aria-expanded="true"] { color: var(--text-primary); }
    /* P2: a plan thread's link to its plan, stacked like the ⋯. */
    .wiki-thread-plan {
      color: var(--text-muted); text-decoration: none; font-size: 13px; line-height: 16px;
      padding: 2px 9px 4px 4px; min-width: 24px; min-height: 24px; box-sizing: border-box; text-align: center;
    }
    .wiki-thread-plan:hover, .wiki-thread-plan:focus-visible { color: var(--accent); }
    .wiki-thread-chip-own { border-color: var(--text-muted); color: var(--text-secondary); margin-left: 0; }
    .wiki-work-pop { width: min(300px, calc(100vw - 16px)); padding: 6px; }
    .wiki-work-pop-item {
      display: flex; gap: 8px; width: 100%; text-align: left; font: inherit; color: inherit;
      background: none; border: 0; border-radius: 5px; padding: 5px 6px; cursor: pointer;
    }
    .wiki-work-pop-item:hover, .wiki-work-pop-item:focus-visible { background: var(--bg-hover); }
    .wiki-work-pop-item.off { color: var(--text-tertiary); cursor: default; }
    .wiki-work-pop-item.off:hover { background: none; }
    .wiki-work-pop .wiki-work-note, .wiki-work-pop .wiki-work-opt-text small { color: var(--text-tertiary); }
    .wiki-work-series { display: flex; flex-direction: column; gap: 5px; padding: 2px 4px; max-height: 60vh; overflow-y: auto; }
    .wiki-work-series-head { font-weight: 600; }
    .wiki-work-series-key { display: flex; flex-direction: column; gap: 3px; font-size: 11.5px; }
    .wiki-work-series-input {
      padding: 3px 6px; border-radius: 4px; border: 1px solid var(--border-primary);
      background: var(--bg-inset); color: var(--text-primary); font: inherit;
    }
    .wiki-work-series-child { border-top: 1px solid var(--border-primary); padding-top: 4px; }
    .wiki-work-series-name { font-weight: 600; font-size: 11.5px; }
    .wiki-work-series-list { font-size: 11px; color: var(--text-secondary); overflow-wrap: anywhere; }
    .wiki-work-series-list.s { color: var(--text-tertiary); }
    .wiki-work-series-h { color: var(--text-tertiary); }
    .wiki-work-series-go-row { display: flex; gap: 6px; padding-top: 4px; }
    .wiki-work-series-go, .wiki-work-series-cancel {
      padding: 3px 8px; border-radius: 4px; cursor: pointer; font: inherit;
      border: 1px solid var(--border-primary); background: var(--bg-inset); color: var(--text-primary);
    }
    .wiki-work-series-msg { font-size: 11px; color: var(--text-tertiary); }
    .wiki-work-series-msg.bad { color: var(--wiki-series-bad); }
    .wiki-work-series-status { left: 16px; bottom: 16px; padding: 6px 10px; cursor: pointer; overflow-wrap: anywhere; }
    .wiki-work-series-status.bad { color: var(--wiki-series-bad); }
    .wiki-work-boundary-status { bottom: 56px; }
    .wiki-work-series-go:disabled, .wiki-work-series-cancel:disabled { opacity: 0.5; cursor: default; }
    .wiki-work-def { padding-left: 26px; }
    .wiki-thread-link { color: var(--accent-light); text-decoration: none; }
    .wiki-thread-link:hover, .wiki-thread-link:focus-visible { text-decoration: underline; }
    .wiki-thread-sep { color: var(--text-muted); }
    /* GROUPED WORK THREADS (plan muninn-wiki-work-thread-grouping, PR 3):
       the Group control on the section label, the group card (today's card,
       stacked, a group glyph and a kind label), its body (an accent outline
       holding child cards one size smaller), \`+ N more threads\` and the
       shared context line. Rows inside a body keep the full rail width, so
       every row's width budget holds; the width table for the two new
       headers is in src/wiki/CLAUDE.md (Work threads). */
    .wiki-work-sec { position: relative; }
    .wiki-work-sec .wiki-sec-label { flex: 1 1 auto; }
    .wiki-work-group-btn {
      font-family: inherit; font-size: 10.5px; font-weight: 600; letter-spacing: .02em;
      text-transform: none; color: var(--accent-light); background: none;
      border: 1px solid transparent; border-radius: 5px; padding: 1px 5px; cursor: pointer;
      min-height: 24px;
    }
    .wiki-work-group-btn:hover, .wiki-work-group-btn[aria-expanded="true"] {
      border-color: var(--border-secondary); background: var(--bg-panel);
    }
    .wiki-work-group-btn.fell-back { color: var(--text-secondary); }
    .wiki-work-local { font-size: 10px; letter-spacing: 0; text-transform: none; color: var(--text-muted); }
    /* The menu is a popover under the button, inside the label row (so it
       resets the label's uppercase and tracking). */
    .wiki-work-menu {
      position: absolute; top: 100%; right: 4px; z-index: 20; width: min(248px, calc(100% - 8px));
      text-transform: none; letter-spacing: normal; text-align: left;
      background: var(--bg-panel); border: 1px solid var(--border-secondary);
      border-radius: 8px; box-shadow: 0 8px 24px rgba(0,0,0,.18); padding: 6px;
      font-size: 12.5px; color: var(--text-secondary);
    }
    .wiki-work-h {
      font-size: 10px; font-weight: 700; letter-spacing: .07em; text-transform: uppercase;
      color: var(--text-muted); padding: 6px 6px 3px;
    }
    .wiki-work-opt {
      display: flex; gap: 8px; width: 100%; text-align: left; font: inherit; color: inherit;
      background: none; border: 0; border-radius: 5px; padding: 4px 6px; cursor: pointer;
    }
    .wiki-work-opt:hover, .wiki-work-opt:focus-visible { background: var(--bg-hover); }
    .wiki-work-opt.off { color: var(--text-muted); }
    .wiki-work-box.off { cursor: default; }
    .wiki-work-dot { width: 12px; flex: 0 0 12px; color: var(--accent-light); }
    .wiki-work-opt-text { flex: 1 1 auto; min-width: 0; }
    .wiki-work-opt-text small { display: block; color: var(--text-muted); font-size: 11px; }
    .wiki-work-n { color: var(--text-muted); font-size: 11px; font-variant-numeric: tabular-nums; }
    .wiki-work-hr { border-top: 1px solid var(--border-primary); margin: 5px 0; }
    .wiki-work-note { font-size: 11px; color: var(--text-muted); padding: 2px 6px 4px; }
    .wiki-thread-card.wiki-thread-group:not(.open) {
      box-shadow: 3px 3px 0 -1px var(--bg-panel), 3px 3px 0 0 var(--border-secondary); margin-right: 3px;
    }
    .wiki-thread-kind {
      font-size: 9.5px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase;
      color: var(--accent-light);
    }
    .wiki-thread-gbody {
      box-shadow: inset 1px 0 var(--accent), inset -1px 0 var(--accent), inset 0 -1px var(--accent);
      border-radius: 0 0 8px 8px; padding: 5px 0 6px; margin: 0 0 8px;
    }
    .wiki-thread-gbody > .wiki-thread-card { margin: 0 6px 5px; background: var(--bg-panel); }
    /* An open child spans the body, so its header lines up with its rows,
       which keep the full rail width (today's row budgets). */
    .wiki-thread-gbody > .wiki-thread-card.open { margin: 0; background: color-mix(in srgb, var(--accent) 7%, var(--bg-panel)); }
    .wiki-thread-gbody > .wiki-thread-card.open:not(:first-child) { margin-top: 5px; }
    .wiki-thread-child .wiki-thread-name { font-size: 12px; }
    .wiki-thread-why { color: var(--text-muted); }
    .wiki-thread-chip {
      font-size: 10px; line-height: 14px; border-radius: 7px; padding: 0 5px; margin-left: 3px;
      border: 1px solid var(--accent); color: var(--accent-light); max-width: 100%; overflow-wrap: anywhere;
    }
    .wiki-thread-more {
      font-family: inherit; font-size: 11px; font-weight: 600; color: var(--accent-light);
      background: none; border: 0; padding: 2px 10px 4px; min-height: 24px; cursor: pointer; position: relative;
    }
    .wiki-thread-ctx-more {
      font: inherit; color: var(--accent-light); background: none; border: 0; padding: 0; cursor: pointer; position: relative;
    }
    .wiki-thread-ctx-more:hover, .wiki-thread-ctx-more:focus-visible { text-decoration: underline; }
    .wiki-thread-context { padding: 2px 10px 0; font-size: 11px; line-height: 1.5; color: var(--text-muted); overflow-wrap: anywhere; }
    /* Forced colours paint fills as Canvas and drop shadows: the header keeps
       its real border (2 px when open, so open still differs from closed) and
       the focus rows keep the ::before rule; an attachment child row and the
       touched line lose their outline there. */
    @media (forced-colors: active) {
      .wiki-list-item.thread-row::before { background: CanvasText; }
      .wiki-thread-card.open { border-width: 2px; border-bottom-width: 1px; }
      .wiki-list-item.thread-row:not(:has(+ .wiki-list-item[data-section="threads"], + .wiki-thread-touched, + .wiki-thread-inline))::before { bottom: 0; }
      /* The group's two shadows, drawn by an ::after so neither costs layout:
         an open body's sides and bottom, as wide as its open header's sides
         (no top: the header closes it); a closed group's stack, a second edge
         in the margin its shadow used. ::after paints over the rows' Canvas. */
      .wiki-thread-gbody, .wiki-thread-card.wiki-thread-group:not(.open) { position: relative; }
      .wiki-thread-gbody::after, .wiki-thread-card.wiki-thread-group:not(.open)::after {
        content: ""; position: absolute; pointer-events: none; border: 0 solid CanvasText;
      }
      .wiki-thread-gbody::after { inset: 0; border-width: 0 2px 2px; border-radius: inherit; }
      .wiki-thread-card.wiki-thread-group:not(.open)::after { inset: 2px -4px -4px 2px; border-width: 0 1px 1px 0; border-radius: 8px; }
    }
    /* \`+N more\` under a closed series in Activity: opens the same fold as the
       series row above it. Indented to the member rows' depth. */
    .wiki-list-more {
      display: block; background: none; border: 0; cursor: pointer; text-align: left;
      padding: 2px 10px 5px 30px; font-family: inherit; font-size: 11.5px;
      color: var(--accent-light);
    }
    .wiki-list-more:hover { text-decoration: underline; }
    /* The roll-up rides a chip that is NOT a control of its own — the whole row
       is the button — so it drops the pointer affordance and keeps the legible
       colour. */
    .wiki-fold-chip.static { cursor: inherit; }
    .wiki-group-fold:hover .wiki-fold-chip.static { color: var(--text-secondary); border-color: var(--accent); }
    .wiki-list-sec[data-section="jump"] {
      text-transform: none; letter-spacing: 0; font-size: 11.5px;
      color: var(--text-dim); background: var(--bg-surface);
      border-radius: 6px; margin: 2px 0 3px; padding: 6px 10px;
    }
    /* A NEW Activity row: a bordered NEW tag before the age, and the age in the
       same green. "Changed" rows carry no mark.
       The green is --tok-str, NOT --status-success: measured against the rail's
       ground (.wiki-pane paints --bg-panel), the plain status green is 3.30:1
       in the light theme, under AA for small bold text. --tok-str is the same
       ramp darkened for exactly that reason (shared-styles.ts says so where it
       is declared) and measures 6.34:1 light; in the DARK theme the two tokens
       are the same value. */
    .wiki-new-tag {${NEW_TAG_LOOK}
      margin: 1px 2px 0 0; flex-shrink: 0;
    }
    .wiki-list-meta.new { color: var(--tok-str); font-weight: 600; }
    /* ★ and the date share one flex slot, so the ★ costs the row its own width
       and NOT the row's 8px gap as well: as a sibling of the title the pair
       measured 21px off .wiki-list-title on every row — 42px of title left at
       RAIL_WIDTH_MIN with a status pill and a ⚑ — paid permanently by a reader
       who never pins anything. */
    /* \`margin-left: auto\` is inert while \`.wiki-list-mid\` grows and leaves no
       free space for an auto margin to take; it keeps this slot flush right if
       line one ever wraps (a page row's line one holds at every rail width since
       the marks moved to the meta line, measured 260–560px, children included). */
    .wiki-list-end { display: flex; align-items: flex-start; gap: 2px; flex-shrink: 0; margin-left: auto; }
    /* The star is VISIBLE by default, and hidden-until-hover only where hover
       really exists. pointer-events:none alone was INERT for the case it was
       written for: Chromium applies :hover on touchstart, so an invisible star
       became clickable before the click dispatched and a tap in that slot still
       pinned instead of opening the page (measured with a real touchscreen tap:
       pinned 1, article 0). A control nobody can see must not be hit-testable,
       and on a device that cannot hover the only way to satisfy that is to SHOW
       it — so touch gets a visible star it can choose to tap, and a pointer gets
       the quiet hover reveal.
       opacity, never display, in both branches: the slot stays reserved either
       way, so hovering a row cannot re-wrap its two-line title and change the
       row's height under a moving cursor. */
    .wiki-pin {
      background: none; border: 0; padding: 0; cursor: pointer;
      font-size: 10.5px; line-height: 1.55; color: var(--status-warning);
      flex-shrink: 0; opacity: 1; transition: opacity .12s;
    }
    /* Hidden-until-hover ONLY where hover is the whole story: a fine pointer and
       no coarse one anywhere. hover: hover alone left the hybrid cell open — a
       touchscreen laptop with a mouse reports it, and a finger tap in an
       invisible star's slot pins again. any-pointer: coarse is the question
       that actually matters ("can a finger reach this?"), so the reveal is
       scoped to devices where the answer is no.
       Of this media state space's four cells two are pinned by tests; the
       HYBRID cell is correct by construction only, because Chromium's touch
       emulation forces hover:none regardless of Emulation.setEmulatedMedia and
       the combination cannot be built in the harness. That unbuildability is a
       CHROMIUM fact and playwright.config.ts runs only Chromium, so a WebKit or
       Firefox project could pin it. And not(...) is MQ4 boolean syntax: a browser
       that cannot parse it (Safari < 16.4, older Firefox) drops this whole block
       and shows the star on every row — the benign direction. */
    @media (hover: hover) and (not (any-pointer: coarse)) {
      .wiki-pin { opacity: 0; pointer-events: none; }
      .wiki-pin.on, .wiki-list-item:hover .wiki-pin { opacity: 1; pointer-events: auto; }
      /* The series ⋯ follows the ★'s reveal rule, keyed on ITS OWN row in each
         of the two places it is rendered — and it takes the row NO WIDTH while
         it is hidden, which the ★ does not have to do.
         Two measured failures this replaces. (1) The reveal was written as one
         rule under \`.wiki-list-item:hover\`, and a plain
         \`.wiki-series-menu-btn { opacity: 1 }\` declared AFTER this block won the
         cascade for every row: the rail's ⋯ painted on all of them (opacity 1
         unhovered, measured, where the ★ measured 0), and a Related-work row's ⋯
         — which \`.wiki-list-item\` does not match — was permanently
         \`pointer-events: none\`, so a real mouse click fell through to the row
         and NAVIGATED. Both sites now reveal on their own row's hover, and the
         unconditional opacity below is gone.
         (2) In flow it cost the row width forever: the end slot measured 90px
         and a chipless pill + ⚑ row wrapped its title under \`RAIL_TITLE_MIN\` at
         300px on CI's fonts. So on the rail it is ABSOLUTE — the no-row-element rule from
         PR A, a seventh row item the budget has no room for — pinned to the end
         slot's top-right corner, which is the corner the date occupies. The
         date is not drawn under it: the whole \`.wiki-list-meta\` goes
         \`visibility: hidden\` for the hover, so the two never paint together,
         while its box stays (\`visibility\`, never \`display\`) and nothing
         reflows under the cursor. \`:has()\` scopes that swap to rows that really
         carry an opener, so a row without one keeps its date; a read-only wiki's
         thread-row ⋯ reuses the class, so its row swaps as any opener's does. On a COARSE pointer none of this
         applies: the ⋯ is visible and in flow beside the ★, because a control
         revealed by hover is a control a finger cannot reach. */
      .wiki-list-end { position: relative; }
      .wiki-list-end > .wiki-series-menu-btn {
        position: absolute; right: 0; top: 0;
        opacity: 0; pointer-events: none;
      }
      .wiki-list-item:hover > .wiki-list-end > .wiki-series-menu-btn { opacity: 1; pointer-events: auto; }
      .wiki-list-item:hover > .wiki-list-end:has(> .wiki-series-menu-btn) > .wiki-list-meta { visibility: hidden; }
      /* A thread row's page menu is a tab stop: focus reveals it as hover does. */
      .wiki-list-end > .wiki-series-menu-btn:focus { opacity: 1; pointer-events: auto; }
      .wiki-list-end:has(> .wiki-series-menu-btn:focus) > .wiki-list-meta { visibility: hidden; }
      .wiki-conn-item > .wiki-series-menu-btn { opacity: 0; pointer-events: none; }
      .wiki-conn-item:hover > .wiki-series-menu-btn { opacity: 1; pointer-events: auto; }
    }
    /* Series ⋯ — a rail row's and a Related-work row's opener. Same box as the ★
       so the pair takes one slot's worth of the row rather than two. */
    .wiki-series-menu-btn {
      background: none; border: 0; padding: 0 2px; cursor: pointer;
      font-size: 11px; line-height: 1.55; color: var(--text-muted);
      flex-shrink: 0; transition: opacity .12s;
    }
    .wiki-series-menu-btn:hover { color: var(--text-primary); }
    .wiki-conn-related .wiki-series-menu-btn { align-self: center; margin-left: auto; }
    /* Drag handle on the rail's right edge. right:-14px resolves against the
       PADDING box, so the 14px box starts ON the pane's 1px border and runs 13px
       into the gap (measured at 1400px: pane border-box right edge 324, handle
       [323, 337)) — never over the list's content, so a classic scrollbar there
       (Windows/Linux, macOS "always") is not grabbed as a drag. PROVIDED nothing
       hit-testable hangs left of the box: the accent pseudo-element is opacity-0
       but still hit-testable, and at left:-1px it made the list's last pixel
       start a drag (measured). It is pointer-events:none at the box's left edge,
       i.e. over the border pixel and one outside. Pinned by the "list's last
       pixel never starts a drag" e2e case; the accent's POSITION is not pinned. */
    .wiki-layout > .wiki-pane:first-child { position: relative; }
    .wiki-rail-resizer {
      position: absolute; top: 0; bottom: 0; right: -14px; width: 14px;
      cursor: col-resize; z-index: 2; touch-action: none; outline: none;
    }
    .wiki-rail-resizer::after {
      content: ""; position: absolute; top: 0; bottom: 0; left: 0; width: 2px;
      pointer-events: none; background: var(--accent); opacity: 0; transition: opacity .12s;
    }
    .wiki-rail-resizer:hover::after, .wiki-rail-resizer.dragging::after,
    .wiki-rail-resizer:focus-visible::after { opacity: .8; }
    body.wiki-rail-dragging { cursor: col-resize; user-select: none; }
    /* The right pane's handle, the rail's mirror: 14px from the pane's border
       pixel into the 16px gap, so it never reaches the article's scrollbar; the
       accent line sits on the pane's border and takes no pointer. Hidden while
       the pane is the collapsed strip. */
    .wiki-layout > .wiki-conn-pane { position: relative; }
    .wiki-pane-resizer {
      position: absolute; top: 0; bottom: 0; left: -14px; width: 14px;
      cursor: col-resize; z-index: 2; touch-action: none; outline: none;
    }
    .wiki-pane-resizer::after {
      content: ""; position: absolute; top: 0; bottom: 0; right: 0; width: 2px;
      pointer-events: none; background: var(--accent); opacity: 0; transition: opacity .12s;
    }
    .wiki-pane-resizer:hover::after, .wiki-pane-resizer.dragging::after,
    .wiki-pane-resizer:focus-visible::after { opacity: .8; }
    .wiki-list-item.active .wiki-list-title { color: var(--text-primary); }
    .wiki-list-meta { font-size: 10.5px; color: var(--text-faint); flex-shrink: 0; }
    /* Where a worked-on date came from. Cyan + weight = a session wrote the page;
       a dotted underline = no session did, so the date is the update fallback
       (the hover says so). Colour is never the only cue. An amber dot after a
       worked date = changed since, with no ledger row. */
    .wiki-list-meta.worked { color: var(--worked-ink); font-weight: 600; }
    .wiki-list-meta.fallback { text-decoration: underline dotted var(--text-muted); text-underline-offset: 2px; }
    .wiki-list-meta.changed-since::after { content: "•"; color: var(--changed-ink); margin-left: 2px; }
    /* A TOUCHED date (D15): the page's in-window events are touches or pass
       markers, so the date is its real one, not focused work. A dotted
       underline in the chip's own ink — weight and colour stay the worked
       reading; the hover names the touch. Never on a fallback chip: a page
       with session events never takes the fallback (D5). */
    .wiki-list-meta.touched { text-decoration: underline dotted currentColor; text-decoration-thickness: 1.5px; text-underline-offset: 2px; }

    /* Neutral default so a custom type (no dedicated type-* rule) still shows a
       dot; the specific rules below override for the built-in types. */
    .wiki-type-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; align-self: center; background: var(--text-dim); }
    /* Neutral fallback for custom-ontology swatches with no dedicated type-* rule.
       Declared BEFORE the .type-* block so those (equal specificity) win by source
       order and each legend swatch shows its real type color; the sizing rule below
       carries no background so it can't re-clobber the palette. */
    .wiki-atlas-swatch { background: var(--text-dim); }
    .type-concept { background: var(--accent); }
    .type-entity { background: var(--status-cyan); }
    .type-source { background: var(--status-info); }
    .type-analysis { background: var(--status-magenta); }
    .type-explainer { background: var(--status-warning); }
    .type-note { background: var(--text-dim); }

    /* Start-view tabs (Hubs / Timeline) */
    .wiki-tabs { display: flex; gap: 2px; border-bottom: 1px solid var(--border-primary); margin: 18px 0 10px; }
    .wiki-tab {
      padding: 6px 14px;
      font-size: 12.5px;
      color: var(--text-muted);
      cursor: pointer;
      background: none;
      border: none;
      border-bottom: 2px solid transparent;
      font-family: inherit;
    }
    .wiki-tab:hover { color: var(--text-primary); }
    .wiki-tab.active { color: var(--accent); border-bottom-color: var(--accent); }

    /* Timeline */
    .wiki-day { margin: 16px 4px 6px; font-size: 12px; color: var(--text-tertiary); font-weight: 600; }
    .wiki-day span { color: var(--text-dim); font-weight: 400; }
    .wiki-tl-item { display: flex; align-items: center; gap: 8px; padding: 3px 8px; border-radius: 6px; cursor: pointer; }
    .wiki-tl-item:hover { background: var(--bg-surface); }
    .wiki-tl-kind { font-size: 11px; width: 24px; flex-shrink: 0; text-align: center; }
    .wiki-tl-kind.new { color: var(--status-success); }
    .wiki-tl-kind.upd { color: var(--text-dim); }
    .wiki-tl-title { font-size: 12.5px; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    /* ── Atlas tab (hybrid Types/Months graph view) ───────────────────── */
    .wiki-atlas { display: flex; flex-direction: column; gap: 12px; }
    .wiki-atlas-empty { color: var(--text-faint); font-size: 13px; padding: 20px 4px; }
    .wiki-atlas-head { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; }
    .wiki-atlas-toggle { display: inline-flex; border: 1px solid var(--border-primary); border-radius: 8px; overflow: hidden; }
    .wiki-atlas-toggle button {
      background: var(--bg-surface); color: var(--text-muted); border: none;
      padding: 6px 16px; font: 600 12.5px inherit; font-family: inherit; cursor: pointer;
    }
    .wiki-atlas-toggle button + button { border-left: 1px solid var(--border-primary); }
    .wiki-atlas-toggle button.on { background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--accent); }
    .wiki-atlas-toggle button:disabled { opacity: .4; cursor: default; }
    .wiki-atlas-legend { display: flex; gap: 14px; font-size: 11.5px; color: var(--text-dim); flex-wrap: wrap; }
    .wiki-atlas-legend span { display: inline-flex; align-items: center; gap: 5px; }
    .wiki-atlas-swatch { width: 9px; height: 9px; border-radius: 3px; display: inline-block; }
    .wiki-atlas-swatch.type-hub { background: var(--status-warning); }

    .wiki-atlas-body { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 12px; align-items: start; }
    @media (max-width: 1200px) { .wiki-atlas-body { grid-template-columns: 1fr; } }
    .wiki-atlas-canvas-wrap { border: 1px solid var(--border-primary); border-radius: 10px; background: var(--bg-panel); overflow-x: auto; }
    .wiki-atlas-canvas { position: relative; display: none; }
    .wiki-atlas-canvas.active { display: block; }
    .wiki-atlas-canvas[data-view="months"] .wiki-atlas-cols { grid-auto-flow: column; grid-auto-columns: minmax(140px, 1fr); }
    .wiki-atlas-canvas[data-view="months"] { min-width: max-content; }
    .wiki-atlas-canvas svg { position: absolute; inset: 0; pointer-events: none; z-index: 5; }
    .wiki-atlas-canvas svg path.wiki-atlas-edge { fill: none; stroke: var(--accent); stroke-opacity: .55; stroke-width: 1.7; }
    .wiki-atlas-canvas svg path.wiki-atlas-edge-star { stroke-opacity: .32; stroke-width: 1.3; }
    .wiki-atlas-cols { display: grid; gap: 10px; padding: 12px; position: relative; grid-auto-flow: column; grid-auto-columns: minmax(150px, 1fr); }
    .wiki-atlas-col h3 { font-size: 10px; letter-spacing: .12em; text-transform: uppercase; color: var(--text-faint); padding: 2px 4px 6px; font-weight: 600; }
    .wiki-atlas-count { color: var(--text-faint); font-weight: 400; letter-spacing: 0; }
    .wiki-atlas-bar { height: 3px; border-radius: 2px; background: var(--status-info); opacity: .35; margin: 0 4px 8px; }
    .wiki-atlas-node {
      border: 1px solid var(--border-primary); border-left-width: 3px; border-radius: 7px;
      padding: 5px 8px; margin: 5px 0; cursor: pointer; background: var(--bg-surface); position: relative;
      transition: opacity .16s, border-color .16s, box-shadow .16s;
    }
    .wiki-atlas-node b { display: block; font-size: 11.5px; font-weight: 600; font-family: ui-monospace, Menlo, monospace; letter-spacing: -.02em; color: var(--text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .wiki-atlas-node small { display: block; color: var(--text-dim); font-size: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    /* Node left-border colors MUST mirror the canonical .type-* palette above
       (type-hub→status-warning, source→status-info, concept→accent,
       entity→status-cyan, analysis→status-magenta) — keep the two in sync. */
    .wiki-atlas-node[data-t="hub"] { border-left-color: var(--status-warning); }
    .wiki-atlas-node[data-t="source"] { border-left-color: var(--status-info); }
    .wiki-atlas-node[data-t="concept"] { border-left-color: var(--accent); }
    .wiki-atlas-node[data-t="entity"] { border-left-color: var(--status-cyan); }
    .wiki-atlas-node[data-t="analysis"] { border-left-color: var(--status-magenta); }
    .wiki-atlas-badge {
      position: absolute; top: -8px; left: -8px; width: 18px; height: 18px; border-radius: 50%;
      background: var(--accent); color: var(--on-accent); font-size: 10.5px; font-weight: 700; z-index: 7;
      display: none; align-items: center; justify-content: center; box-shadow: 0 2px 8px rgba(0,0,0,.4);
    }
    .wiki-atlas-canvas.sel .wiki-atlas-node { opacity: .15; }
    .wiki-atlas-canvas.sel .wiki-atlas-node.on { opacity: 1; border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); z-index: 6; }
    .wiki-atlas-canvas.sel .wiki-atlas-node.on .wiki-atlas-badge { display: flex; }
    .wiki-atlas-canvas.sel .wiki-atlas-node.center { box-shadow: 0 0 0 2px var(--accent), 0 4px 20px color-mix(in srgb, var(--accent) 30%, transparent); }
    .wiki-atlas-more { color: var(--text-faint); font-size: 10px; padding: 4px 6px; }

    .wiki-atlas-side { display: flex; flex-direction: column; gap: 12px; }
    .wiki-atlas-card { border: 1px solid var(--border-primary); border-radius: 10px; background: var(--bg-panel); padding: 12px; }
    .wiki-atlas-card h2 { font-size: 10px; letter-spacing: .13em; text-transform: uppercase; color: var(--text-faint); margin: 0 2px 8px; }
    .wiki-atlas-story { min-height: 200px; }
    .wiki-atlas-sect { font-size: 9.5px; letter-spacing: .11em; text-transform: uppercase; color: var(--text-faint); margin: 12px 2px 4px; }
    .wiki-atlas-sect:first-of-type { margin-top: 2px; }
    .wiki-atlas-trail, .wiki-atlas-topic { border: 1px solid var(--border-primary); border-radius: 8px; padding: 7px 10px; margin: 5px 0; cursor: pointer; background: var(--bg-surface); }
    .wiki-atlas-trail:hover, .wiki-atlas-topic:hover { border-color: var(--text-faint); }
    .wiki-atlas-trail.on, .wiki-atlas-topic.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, transparent); }
    .wiki-atlas-trail b { font-size: 12.5px; color: var(--text-secondary); }
    .wiki-atlas-trail small { display: block; color: var(--text-dim); font-size: 11px; margin-top: 2px; line-height: 1.4; }
    .wiki-atlas-len { float: right; color: var(--text-faint); font-size: 10px; font-family: ui-monospace, monospace; margin-top: 2px; }
    .wiki-atlas-topic { display: flex; align-items: center; gap: 8px; }
    .wiki-atlas-topic b { font-size: 12px; flex: 1; font-weight: 600; color: var(--text-secondary); }
    .wiki-atlas-spark { display: flex; align-items: flex-end; gap: 1.5px; height: 16px; }
    .wiki-atlas-spark i { width: 4px; background: var(--status-info); opacity: .55; border-radius: 1px; display: block; }
    .wiki-atlas-topic.on .wiki-atlas-spark i { background: var(--accent); opacity: .9; }
    .wiki-atlas-n { color: var(--text-faint); font-size: 10px; font-family: ui-monospace, monospace; }
    .wiki-atlas-clear { font-size: 11px; color: var(--text-dim); border: 1px dashed var(--border-primary); border-radius: 8px; padding: 5px 10px; cursor: pointer; margin-top: 8px; background: none; font-family: inherit; }
    .wiki-atlas-clear:hover { color: var(--text-primary); }
    .wiki-atlas-hint { color: var(--text-faint); font-size: 12px; padding: 8px 2px; }
    .wiki-atlas-intro { border-left: 3px solid var(--accent); padding: 3px 10px; margin: 2px 2px 10px; color: var(--text-dim); font-size: 12px; }
    .wiki-atlas-step { display: grid; grid-template-columns: 22px 1fr; gap: 9px; margin: 10px 2px; }
    .wiki-atlas-num { width: 19px; height: 19px; border-radius: 50%; background: var(--accent); color: var(--on-accent); font-size: 10px; font-weight: 700; display: flex; align-items: center; justify-content: center; margin-top: 2px; }
    .wiki-atlas-step.ghost .wiki-atlas-num { background: var(--text-faint); }
    .wiki-atlas-step b { font-size: 12px; font-family: ui-monospace, Menlo, monospace; color: var(--text-secondary); }
    .wiki-atlas-step.ghost b { color: var(--text-dim); }
    .wiki-atlas-meta { color: var(--text-faint); font-size: 10px; font-family: ui-monospace, monospace; margin-top: 1px; }
    .wiki-atlas-note { font-size: 12px; margin-top: 3px; color: var(--text-tertiary); }
    .wiki-atlas-desc { color: var(--text-dim); font-size: 11.5px; margin-top: 3px; line-height: 1.4; }
    .wiki-atlas-gap { border-left: 3px solid var(--text-faint); margin: 6px 2px 6px 12px; padding: 2px 10px; color: var(--text-faint); font-size: 10.5px; font-style: italic; }
    .wiki-atlas-open { margin-top: 8px; font-size: 11.5px; color: var(--accent); border: 1px solid var(--accent); border-radius: 7px; padding: 5px 11px; cursor: pointer; background: none; font-family: inherit; }
    .wiki-atlas-open:hover { background: color-mix(in srgb, var(--accent) 14%, transparent); }

    /* ── Semantic overlay (Atlas) ────────────────────────────────────────────
       Fixed Louvain community palette — 6 categorical slots + a neutral "Other"
       (folded 7th+ communities and huginn isolates). Dark is the default (mirrors
       shared-styles); light applies under the media query + html[data-theme].
       stroke:var() resolves fine as a CSS PROPERTY (unlike an SVG fill=/stroke=
       attribute), same as the existing .wiki-atlas-edge rule. */
    .wiki-atlas {
      --atlas-c0: #3987e5; --atlas-c1: #d95926; --atlas-c2: #199e70;
      --atlas-c3: #c98500; --atlas-c4: #d55181; --atlas-c5: #008300;
      --atlas-cx: #6b7280;
    }
    @media (prefers-color-scheme: light) {
      .wiki-atlas {
        --atlas-c0: #2a78d6; --atlas-c1: #eb6834; --atlas-c2: #1baf7a;
        --atlas-c3: #eda100; --atlas-c4: #e87ba4; --atlas-c5: #008300;
        --atlas-cx: #9aa0a6;
      }
    }
    html[data-theme="light"] .wiki-atlas {
      --atlas-c0: #2a78d6; --atlas-c1: #eb6834; --atlas-c2: #1baf7a;
      --atlas-c3: #eda100; --atlas-c4: #e87ba4; --atlas-c5: #008300;
      --atlas-cx: #9aa0a6;
    }
    html[data-theme="dark"] .wiki-atlas {
      --atlas-c0: #3987e5; --atlas-c1: #d95926; --atlas-c2: #199e70;
      --atlas-c3: #c98500; --atlas-c4: #d55181; --atlas-c5: #008300;
      --atlas-cx: #6b7280;
    }
    /* Toolbar controls (right side of the head) */
    .wiki-atlas-semctl { display: inline-flex; align-items: center; gap: 12px; margin-left: auto; flex-wrap: wrap; }
    .wiki-atlas-semtoggle {
      font-size: 11px; font-family: inherit; color: var(--text-dim); cursor: pointer;
      border: 1px solid var(--border-primary); border-radius: 8px; padding: 4px 11px; background: var(--bg-surface);
    }
    .wiki-atlas-semtoggle:hover { color: var(--text-primary); border-color: var(--text-faint); }
    .wiki-atlas-semtoggle.on { background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--accent); border-color: var(--accent); }
    .wiki-atlas-semthresh { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; color: var(--text-dim); }
    .wiki-atlas-semthresh input { accent-color: var(--accent); width: 120px; }
    .wiki-atlas-semval { font-family: ui-monospace, monospace; color: var(--text-secondary); font-size: 11px; min-width: 40px; }
    .wiki-atlas-semcount { font-size: 11px; color: var(--text-faint); font-family: ui-monospace, monospace; }
    /* Community legend (second head row, Types-only, shown only when overlay on) */
    .wiki-atlas-semlegend { display: none; align-items: center; gap: 12px; flex-wrap: wrap; padding: 2px 2px 0; }
    .wiki-atlas-semhdr { font-size: 10px; letter-spacing: .11em; text-transform: uppercase; color: var(--text-faint); }
    .wiki-atlas-semhdr i { font-style: normal; color: var(--text-dim); opacity: .8; margin-left: 3px; }
    .wiki-atlas-semrow {
      display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-family: inherit;
      color: var(--text-dim); cursor: pointer; border: 1px solid transparent; border-radius: 7px; padding: 3px 7px; background: none;
    }
    .wiki-atlas-semrow:hover { border-color: var(--border-primary); color: var(--text-secondary); }
    .wiki-atlas-semrow.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--text-secondary); }
    .wiki-atlas-semrow em { font-style: normal; color: var(--text-faint); font-size: 10px; font-family: ui-monospace, monospace; }
    /* Community dot — hidden until the overlay toggle is on. Absolute inside a node
       pill (no layout shift ⇒ overlay-off markup is byte-identical); inline in the legend. */
    .wiki-atlas-dot { display: none; width: 8px; height: 8px; border-radius: 50%; flex: 0 0 auto; box-sizing: border-box; }
    .wiki-atlas.semantic-on .wiki-atlas-dot { display: inline-block; }
    .wiki-atlas-semrow .wiki-atlas-dot { display: inline-block; }
    .wiki-atlas-node .wiki-atlas-dot { position: absolute; top: 6px; right: 6px; }
    .wiki-atlas-dot.s0 { background: var(--atlas-c0); }
    .wiki-atlas-dot.s1 { background: var(--atlas-c1); }
    .wiki-atlas-dot.s2 { background: var(--atlas-c2); }
    .wiki-atlas-dot.s3 { background: var(--atlas-c3); }
    .wiki-atlas-dot.s4 { background: var(--atlas-c4); }
    .wiki-atlas-dot.s5 { background: var(--atlas-c5); }
    .wiki-atlas-dot.sx { background: var(--atlas-cx); }
    /* Dim-others community filter */
    .wiki-atlas-node.semdim { opacity: .12; }
    /* Dashed semantic-neighbour edges — stroked in the neighbour's community colour */
    .wiki-atlas-canvas svg path.wiki-atlas-sedge { fill: none; stroke-width: 1.6; stroke-opacity: .8; stroke-dasharray: 4 3; }
    .wiki-atlas-canvas svg path.wiki-atlas-sedge.s0 { stroke: var(--atlas-c0); }
    .wiki-atlas-canvas svg path.wiki-atlas-sedge.s1 { stroke: var(--atlas-c1); }
    .wiki-atlas-canvas svg path.wiki-atlas-sedge.s2 { stroke: var(--atlas-c2); }
    .wiki-atlas-canvas svg path.wiki-atlas-sedge.s3 { stroke: var(--atlas-c3); }
    .wiki-atlas-canvas svg path.wiki-atlas-sedge.s4 { stroke: var(--atlas-c4); }
    .wiki-atlas-canvas svg path.wiki-atlas-sedge.s5 { stroke: var(--atlas-c5); }
    .wiki-atlas-canvas svg path.wiki-atlas-sedge.sx { stroke: var(--atlas-cx); }
    .wiki-atlas-seminfo { margin: 8px 2px 0; padding-top: 8px; border-top: 1px dashed var(--border-primary); color: var(--text-dim); font-size: 11px; }
    /* Cluster rail (PR 3) — union-find components at the current threshold, distinct
       from the fixed Communities legend. Collapsible; shown only when overlay on. */
    .wiki-atlas-clusters-hdr { display: flex; align-items: center; justify-content: space-between; }
    .wiki-atlas-clusters-toggle { background: none; border: none; color: var(--text-faint); cursor: pointer; font-size: 11px; padding: 0 2px; line-height: 1; }
    .wiki-atlas-clusters-toggle:hover { color: var(--text-primary); }
    .wiki-atlas-clusters.collapsed .wiki-atlas-clusters-body { display: none; }
    .wiki-atlas-clusters-body { display: flex; flex-direction: column; gap: 6px; max-height: 340px; overflow-y: auto; }
    .wiki-atlas-cluster { border: 1px solid var(--border-primary); border-radius: 8px; padding: 6px 8px; background: var(--bg-surface); cursor: pointer; }
    .wiki-atlas-cluster:not(.broad):hover { border-color: var(--text-faint); }
    .wiki-atlas-cluster.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, transparent); }
    .wiki-atlas-cluster.broad { cursor: default; opacity: .8; }
    .wiki-atlas-cluster-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .wiki-atlas-cluster-head b { font-size: 12px; color: var(--text-secondary); flex: 1; min-width: 80px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .wiki-atlas-cluster-head em { font-style: normal; color: var(--text-faint); font-size: 10px; font-family: ui-monospace, monospace; }
    .wiki-atlas-cbadge { font-size: 9px; letter-spacing: .04em; text-transform: uppercase; color: var(--status-warning); border: 1px solid var(--status-warning); border-radius: 6px; padding: 1px 5px; white-space: nowrap; }
    .wiki-atlas-cdraft { font-size: 9.5px; letter-spacing: .02em; color: var(--accent); border: 1px solid var(--accent); border-radius: 6px; padding: 1px 6px; background: transparent; cursor: pointer; white-space: nowrap; }
    .wiki-atlas-cdraft:hover:not(:disabled) { background: color-mix(in srgb, var(--accent) 14%, transparent); }
    .wiki-atlas-cdraft:disabled { opacity: .6; cursor: default; }
    .wiki-atlas-cdraft.err { color: var(--status-error); border-color: var(--status-error); }
    .wiki-atlas-cgate { font-size: 9.5px; color: var(--text-dim); text-decoration: none; border-bottom: 1px dashed var(--text-faint); white-space: nowrap; }
    .wiki-atlas-cgate:hover { color: var(--accent); border-color: var(--accent); }
    .wiki-atlas-cbroad { font-size: 10.5px; color: var(--text-faint); font-style: italic; margin-top: 3px; }
    .wiki-atlas-cluster-members { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 5px; }
    .wiki-atlas-cmember { font-size: 10px; font-family: ui-monospace, Menlo, monospace; color: var(--text-dim); border: 1px solid var(--border-primary); border-radius: 6px; padding: 2px 6px; background: var(--bg-panel); cursor: pointer; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .wiki-atlas-cmember:hover { color: var(--accent); border-color: var(--accent); }
    .wiki-atlas-cmember.muted { opacity: .5; }

    /* Connections mini-graph (1-hop neighborhood) */
    .wiki-mini-graph { border-bottom: 1px solid var(--border-primary); padding: 6px 6px 2px; margin-bottom: 8px; }
    .wiki-mini-graph svg { width: 100%; height: auto; display: block; }
    .mini-edge { stroke: var(--border-secondary); stroke-width: 1; }
    .mini-edge.both { stroke: var(--accent-muted); stroke-width: 1.6; }
    .mini-node { cursor: pointer; }
    .mini-node text { fill: var(--text-muted); font-size: 9px; }
    .mini-node:hover text { fill: var(--text-primary); }
    /* A culled (retired) neighbour: muted, and its hover names the label. */
    .mini-node.culled .mini-dot { opacity: 0.45; }
    .mini-node.culled text { font-style: italic; }
    .mini-center text { fill: var(--text-primary); font-size: 9.5px; font-weight: 600; }
    /* Neutral default for a custom type's mini-graph node; circle.t-* (higher
       specificity) overrides for the built-in types, the hit circle keeps its own. */
    .mini-dot { fill: var(--text-dim); }
    circle.t-concept { fill: var(--accent); }
    circle.t-entity { fill: var(--status-cyan); }
    circle.t-source { fill: var(--status-info); }
    circle.t-analysis { fill: var(--status-magenta); }
    circle.t-explainer { fill: var(--status-warning); }
    circle.t-note { fill: var(--text-dim); }
    .wiki-mini-more { font-size: 10.5px; color: var(--text-dim); text-align: center; padding: 2px 0 4px; }
    /* Issue keys on the mini-graph ring: a diamond, and a dashed edge when the
       key is inferred rather than stamped. */
    .mini-issue-dot { fill: var(--accent-light); }
    .mini-issue.inferred .mini-issue-dot { fill: none; stroke: var(--accent-light); stroke-width: 1.4; }
    .mini-edge.mini-issue-edge { stroke: var(--accent-muted); }

    /* Connections' issue section (tracker wikis only). Each status pill paints
       its own opaque ground; every pill ink measures >= 5.3:1 on it in both
       themes (e2e/wiki-tracker-connections.spec.ts), where --status-* and
       --text-muted measured 3.0-4.52:1. */
    .wiki-conn-issues .wiki-conn-title { display: flex; align-items: center; gap: 8px; }
    .wiki-issue-row {
      padding: 6px 8px; margin: 0 0 6px; border-radius: 6px;
      border: 1px solid var(--border-secondary);
    }
    .wiki-issue-row.inferred { border-style: dashed; }
    .wiki-issue-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12px; }
    .wiki-issue-key { color: var(--accent-light); font-weight: 600; text-decoration: none; }
    a.wiki-issue-key:hover { text-decoration: underline; }
    .wiki-issue-rel { font-size: 10.5px; color: var(--text-muted); }
    ${ISSUE_STATUS_STYLES}
    .wiki-issue-title, .wiki-issue-epic { font-size: 12px; color: var(--text-secondary); margin-top: 2px; overflow-wrap: anywhere; }
    .wiki-issue-epic { font-size: 11px; color: var(--text-muted); }
    .wiki-issue-meta { font-size: 11px; color: var(--text-muted); margin-top: 3px; overflow-wrap: anywhere; }
    .wiki-issue-cover.covered { color: var(--tok-str); }
    .wiki-issue-plan { color: var(--accent-light); text-decoration: none; }
    .wiki-issue-plan:hover { text-decoration: underline; }
    .wiki-issue-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 5px; }
    .wiki-issue-btn {
      font-size: 11px; padding: 1px 8px; border-radius: 5px; cursor: pointer; font-family: inherit;
      border: 1px solid var(--border-secondary); background: var(--bg-surface); color: var(--text-secondary);
    }
    .wiki-issue-btn:hover { color: var(--text-primary); border-color: var(--accent); }
    .wiki-issue-btn:disabled { opacity: 0.6; cursor: default; }
    .wiki-issue-msg { font-size: 11px; color: var(--text-muted); overflow-wrap: anywhere; }
    .wiki-issue-msg.err { color: var(--changed-ink); }
    .wiki-issue-msg[hidden] { display: none; }
    .wiki-issue-also, .wiki-issue-mentions { font-size: 11px; color: var(--text-muted); padding: 2px 8px; line-height: 1.8; }
    .wiki-issue-line-label { color: var(--text-muted); }
    .wiki-issue-also-item { display: inline-flex; align-items: center; gap: 4px; margin-right: 6px; }
    .wiki-prov-jira.inferred { border-style: dashed; }

    /* Graph mode (tracker wikis only): four lanes in the article pane, the
       article hidden under them. Node ink is --text-primary/--text-secondary
       on --bg-surface, the pairs the reader's body text already uses. */
    .wiki-graph-toggle {
      font-size: 11px; padding: 1px 8px; border-radius: 5px; cursor: pointer; font-family: inherit;
      border: 1px solid var(--border-secondary); background: var(--bg-surface); color: var(--text-secondary);
    }
    .wiki-graph-toggle:hover { color: var(--text-primary); border-color: var(--accent); }
    .wiki-graph-toggle.on { color: var(--accent-light); border-color: var(--accent); }
    #articleWrap.${GRAPH_ON_CLASS} > .wiki-article,
    #articleWrap.${GRAPH_ON_CLASS} > .wiki-explainer-frame,
    #articleWrap.${GRAPH_ON_CLASS} > .wiki-agent-pane { display: none !important; }
    .wiki-graph { margin-top: 12px; }
    .wiki-graph-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-size: 12px; color: var(--text-secondary); margin-bottom: 8px; }
    .wiki-graph-title { margin-right: auto; overflow-wrap: anywhere; }
    .wiki-graph-ctl select {
      font: inherit; font-size: 11px; color: var(--text-secondary); background: var(--bg-surface);
      border: 1px solid var(--border-secondary); border-radius: 5px; padding: 1px 4px;
    }
    .wiki-graph-banner {
      font-size: 12px; padding: 6px 10px; border-radius: 6px; margin-bottom: 8px;
      background: var(--tint-warning); color: var(--text-primary);
    }
    .wiki-graph-note { font-size: 12px; color: var(--text-muted); margin-bottom: 8px; }
    .wiki-graph-body { display: flex; gap: 12px; align-items: flex-start; }
    .wiki-graph-canvas { position: relative; flex: 1 1 auto; min-width: 0; overflow-x: auto; }
    .wiki-graph-edges { position: absolute; left: 0; top: 0; pointer-events: none; overflow: visible; }
    .wiki-graph-edge { fill: none; stroke: var(--border-secondary); stroke-width: 1.2; }
    .wiki-graph-edge.kind-page-pr { stroke-dasharray: 4 3; }
    .wiki-graph.hovering .wiki-graph-edge { opacity: .25; }
    .wiki-graph.hovering .wiki-graph-edge.lit { opacity: 1; stroke: var(--accent); stroke-width: 1.8; }
    .wiki-graph-lanes {
      position: relative; display: grid; gap: 44px;
      grid-template-columns: repeat(var(--graph-lanes, 4), minmax(120px, 1fr));
    }
    .wiki-graph-lane { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
    .wiki-graph-lane-head { font-size: 11px; font-weight: 600; color: var(--text-muted); text-transform: uppercase; letter-spacing: .04em; }
    .wiki-graph-count { font-weight: 400; }
    .wiki-graph-empty { font-size: 11px; color: var(--text-muted); font-style: italic; }
    .wiki-graph-node {
      display: flex; flex-direction: column; align-items: flex-start; gap: 1px; text-align: left;
      font: inherit; font-size: 12px; padding: 4px 8px; border-radius: 6px; cursor: pointer; min-width: 0;
      border: 1px solid var(--border-secondary); background: var(--bg-surface); color: var(--text-primary);
    }
    .wiki-graph-node:hover, .wiki-graph-node:focus-visible { border-color: var(--accent); }
    .wiki-graph-node.root { border-width: 2px; border-color: var(--accent); }
    .wiki-graph-node.selected { box-shadow: 0 0 0 2px var(--accent-muted); }
    .wiki-graph-node.bare, .wiki-graph-node.unconfirmed { border-style: dashed; }
    .wiki-graph-node.lane-issue .wiki-graph-node-label { color: var(--accent-light); font-weight: 600; }
    .wiki-graph-node-label { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .wiki-graph-node-hint { font-size: 10.5px; color: var(--text-secondary); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .wiki-graph.hovering .wiki-graph-node { opacity: .45; }
    .wiki-graph.hovering .wiki-graph-node.lit { opacity: 1; }
    .wiki-graph-card {
      flex: 0 0 220px; font-size: 12px; padding: 8px 10px; border-radius: 8px;
      border: 1px solid var(--border-secondary); background: var(--bg-panel); color: var(--text-primary);
    }
    .wiki-graph-card[hidden] { display: none; }
    .wiki-graph-card:focus { outline: none; border-color: var(--accent); }
    .wiki-graph-card-head { display: flex; justify-content: space-between; align-items: center; color: var(--text-muted); font-size: 11px; }
    .wiki-graph-card-close { border: none; background: none; color: var(--text-muted); cursor: pointer; font: inherit; }
    .wiki-graph-card-title { font-weight: 600; margin: 4px 0; overflow-wrap: anywhere; }
    .wiki-graph-card-facts { margin: 0 0 6px; padding-left: 16px; color: var(--text-secondary); overflow-wrap: anywhere; }
    .wiki-graph-card-actions { display: flex; flex-wrap: wrap; gap: 6px; }
    .wiki-graph-card-btn {
      font: inherit; font-size: 11px; padding: 1px 8px; border-radius: 5px; cursor: pointer; text-decoration: none;
      border: 1px solid var(--border-secondary); background: var(--bg-surface); color: var(--text-secondary);
    }
    .wiki-graph-card-btn:hover { color: var(--text-primary); border-color: var(--accent); }
    /* Narrow: the article column can be a sliver (the rail keeps its width),
       so the card leaves the column and sits over the bottom of the viewport. */
    @media (max-width: 720px) {
      .wiki-graph-body { flex-direction: column; }
      .wiki-graph-card {
        position: fixed; left: 16px; right: 16px; bottom: 16px; z-index: 40;
        max-height: 50vh; overflow-y: auto; box-shadow: 0 8px 24px rgba(0, 0, 0, .35);
      }
    }

    /* ── Middle: article pane ──────────────────────────── */
    /* Breadcrumb bar above the article: the trail, the dates, 💬 Discuss, the
       lens switch, «Mer», then the tools (\`#wikiBcTools\`) (wiki-quiet-header.ts). */
    .wiki-breadcrumb {
      flex-shrink: 0; display: flex; align-items: center; gap: 8px;
      padding: 9px 24px; border-bottom: 1px solid var(--border-primary);
      font-size: 12px; color: var(--text-muted);
      /* D2 in mimir plans/muninn-wiki-page-header-more, as the header
         follow-up amends it: row 1 is the trail, the dates, 💬 Discuss, the
         lens switch and «Mer»; a forced break (.wiki-bc-break) starts row 2,
         the tools, displayed in All and in Overview only while «Mer» is open,
         so Overview is one row at rest. Row 1 never wraps: the trail is its
         only shrinkable item, the dates and then Discuss leave it as
         placeBarRow1 measures (the trail keeps 140px), and
         Discuss, the switch and «Mer» are pinned right, at the same x in
         every lens. Row 2 wraps within itself where its items do not fit. The
         Explained crumb is not in the bar (PR 940), so an Explain turn never
         gains it a line. "e2e/wiki-copy-path.spec.ts"
         sweeps 760–1920px in both selection states and holds the rule: the
         trail keeps a legible width, nothing overflows the pane, row 1 holds
         exactly the trail, the dates, Discuss, the switch and «Mer». Vertical spacing is not the
         row-gap (0): a row-gap also opens around the break's zero-height
         line, so everything after the break carries a 7px top margin
         instead (wiki-quiet-header.ts), and every line below row 1 sits 7px
         under the one above. */
      flex-wrap: wrap; row-gap: 0;
    }
    /* The trail takes row 1's free width (basis 0), so the switch and «Mer»
       stay pinned right; "min-width: 0" keeps the ellipsis working inside a
       flex item. Nothing else shares row 1, so basis 0 cannot crush it. */
    .wiki-bc-trail { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .wiki-bc-sep { color: var(--text-dim); margin: 0 5px; }
    .wiki-bc-cur { color: var(--text-secondary); }
    /* The wiki crumb is the link back to the overview. Because it was styled to
       match the trail, it was invisible as a link (day-one feedback on #505:
       "where is this crumb?"), so it now carries a ⌂ and the accent, underlined
       on hover. The glyph is left at the trail's size — a bigger one earns
       nothing the accent does not already give. */
    .wiki-bc-wiki { color: var(--accent-light); text-decoration: none; }
    .wiki-bc-wiki:hover, .wiki-bc-wiki:focus-visible { text-decoration: underline; }
    /* --text-muted: --text-dim measured 3.9:1 at 12px, under 4.5. */
    .wiki-bc-date { color: var(--text-muted); }
    .wiki-bc-worked { color: var(--worked-ink); font-weight: 600; }
    .wiki-bc-changed { color: var(--changed-ink); }
    .wiki-bc-fallback { text-decoration: underline dotted var(--text-muted); text-underline-offset: 2px; }
    .wiki-bc-nosession { font-style: italic; color: var(--text-muted); }
    .wiki-bc-touched { color: var(--text-muted); text-decoration: underline dotted; text-underline-offset: 2px; }
    /* The whole-page Fact check — a quieter outline treatment, one of the tools
       (a selection's Fact check is the selection menu's, Discuss v2 PR 5). */
    /* …and "💬 Discuss" (chat) and "📤 Share" (a pasteable post) share that
       treatment: all three are article-level actions on the same breadcrumb row. */
    .wiki-bc-factcheck, .wiki-bc-discuss, .wiki-bc-share, .wiki-bc-copy, .wiki-bc-answers {
      flex-shrink: 0; padding: 4px 11px; border-radius: 999px;
      background: transparent; color: var(--text-secondary);
      border: 1px solid var(--border-primary);
      font-size: 12px; font-weight: 600; line-height: 1; cursor: pointer; font-family: inherit;
    }
    .wiki-bc-factcheck:hover, .wiki-bc-discuss:hover, .wiki-bc-share:hover, .wiki-bc-copy:hover, .wiki-bc-answers:hover:not(:disabled) {
      background: var(--tint-neutral); color: var(--text-primary);
      border-color: color-mix(in srgb, var(--accent) 45%, var(--border-primary));
    }
    /* Answer cards' export (PR 4): admin-only, beside the other page actions. */
    .wiki-answer-export { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .wiki-bc-answers:disabled { cursor: default; opacity: 0.55; }
    .wiki-answer-export-msg { font-size: 12px; color: var(--text-muted); }
    .wiki-answer-export-msg:empty { display: none; }
    /* ⧉ Copy path is a utility, not one of the three article ACTIONS beside it:
       quieter, and ICON-ONLY — the words cost the trail ~104px on a row where
       the trail is the only thing that shrinks, and the tooltip says more than
       they did (it names the path). The fixed width holds across ⧉ / ✓ / ✕ so a
       click cannot shift the row; the glyph is bumped a little because a bare
       symbol at 12px reads as a speck. */
    .wiki-bc-copy {
      color: var(--text-muted); font-weight: 500; font-size: 13px;
      min-width: 30px; padding: 4px 8px; text-align: center;
    }
    .wiki-article-wrap { flex: 1; overflow-y: auto; padding: 24px 32px; }
    .wiki-article-head { margin-bottom: 18px; padding-bottom: 14px; border-bottom: 1px solid var(--border-primary); }
    /* The retired banner: text tokens on the warning tint, pinned by
       e2e/wiki-retired.spec.ts against the tokens resolved on a body probe. */
    .wiki-cull-banner {
      margin: 0 0 12px; padding: 8px 12px; border-radius: 6px;
      background: var(--tint-warning); border-left: 3px solid var(--status-warning);
      color: var(--text-primary); font-size: 13px; line-height: 1.5;
    }
    .wiki-cull-banner-label { font-weight: 600; }
    .wiki-cull-next { display: block; margin-top: 2px; color: var(--text-secondary); }
    .wiki-cull-successor { color: var(--text-primary); text-decoration: underline; }
    .wiki-article-head h1 { font-size: 22px; color: var(--text-primary); margin-bottom: 10px; }
    /* Explainer-style subtitle (blog pages only) — muted lede under the H1. */
    .wiki-subtitle { font-size: 14.5px; line-height: 1.5; color: var(--text-muted); margin: -4px 0 12px; max-width: 68ch; }
    .wiki-meta-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .wiki-badge {
      font-size: 10.5px;
      padding: 2px 8px;
      border-radius: 999px;
      text-transform: uppercase;
      letter-spacing: 0.4px;
      font-weight: 600;
      /* Neutral default so a custom type (no dedicated badge-* rule) still gets a
         readable pill; the specific rules below override for the built-in types. */
      background: var(--tint-neutral);
      color: var(--text-muted);
    }
    .badge-concept { background: var(--tint-purple); color: var(--accent-light); }
    .badge-entity { background: var(--tint-cyan); color: var(--status-cyan); }
    .badge-source { background: var(--tint-info); color: var(--status-info); }
    .badge-analysis { background: var(--tint-magenta); color: var(--status-magenta); }
    .badge-explainer { background: var(--tint-warning); color: var(--status-warning); }
    .badge-note { background: var(--tint-neutral); color: var(--text-muted); }
    .badge-life { background: var(--tint-success); color: var(--status-success); }

    /* ── Plan status (frontmatter plan_status) ───────────────────────────
       Its own class family rather than a reuse of badge-<type>: a page's type
       and its plan status are independent axes and must never fight over one
       color token. Modifiers are plan-<status> — status-* is already taken by
       unrelated families on /serena and /summaries.
       The neutral base covers proposed/ready/superseded/abandoned; only the three
       states worth spotting from across the list carry a tint (shipped = quiet
       green, in-flight = accent, blocked = warn). */
    .wiki-status {
      font-size: 10px; padding: 1px 7px; border-radius: 999px;
      font-weight: 600; letter-spacing: 0.3px; white-space: nowrap; flex-shrink: 0;
      background: var(--tint-neutral); color: var(--text-muted);
    }
    /* Same palette as a 6px dot, for the filter chips — the .wiki-type-dot
       precedent, so a status chip stays visually a chip like type/tag chips. */
    .wiki-status-dot {
      width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0;
      display: inline-block; margin-right: 5px; vertical-align: middle;
      background: var(--text-dim);
    }
    .plan-shipped { background: var(--tint-success); color: var(--status-success); }
    .plan-in-flight { background: var(--tint-purple); color: var(--accent-light); }
    .plan-blocked { background: var(--tint-warning); color: var(--status-warning); }
    /* The dot needs the SATURATED token, not the pill's tint: --tint-* is a pale
       fill sized for text sitting on top of it, and at 6px it read as
       near-invisible in both themes — while an untinted status kept the plain
       --text-dim grey, inverting the salience. Scoped to .wiki-status-dot
       (specificity 0,2,0) so the pill tints above are untouched. Mirrors the
       .wiki-type-dot palette. */
    .wiki-status-dot.plan-shipped { background: var(--status-success); }
    .wiki-status-dot.plan-in-flight { background: var(--accent); }
    .wiki-status-dot.plan-blocked { background: var(--status-warning); }
    /* Open follow-ups is the OTHER axis — a separate marker, never a status color,
       so "shipped with loose ends" reads as two facts and not one muddled pill. */
    .wiki-followup-flag { font-size: 10.5px; color: var(--status-warning); flex-shrink: 0; }
    .wiki-tag { font-size: 11px; color: var(--text-muted); background: var(--bg-surface); padding: 2px 8px; border-radius: 999px; }
    /* "N pages about <project>" — the hub page's one way into the rest of its
       project. Shaped like the rail's active facet chip (it SETS that filter),
       not like the neutral .wiki-tag beside it, so it reads as a control. */
    .wiki-project-hub {
      font-size: 11px;
      padding: 2px 9px;
      border-radius: 999px;
      border: 1px solid var(--accent);
      background: color-mix(in srgb, var(--accent) 14%, transparent);
      color: var(--accent-light);
      font-family: inherit;
      cursor: pointer;
      transition: all 0.15s;
    }
    .wiki-project-hub:hover { background: color-mix(in srgb, var(--accent) 26%, transparent); }
    /* ── Series ──────────────────────────────────────────────────────────
       The strip above the provenance one, on a page carrying a \`series:\` key:
       one line saying which piece of work this is and where to continue, and a
       date-ordered timeline of the members under it.

       Every colour is a page token, so both themes follow one set of
       declarations. The text a reader must READ sits at --text-muted or above
       (measured ≥ 4.5:1 in both themes, the provenance strip's own floor), and
       a timeline DATE is such text: it appears nowhere else on the step, so the
       --text-faint it shipped at (2.50:1 dark, 2.62:1 light) was a number the
       reader is asked for and cannot make out. --text-faint is left to the
       strip's \`·\` separators, which are decoration and carry aria-hidden. */
    .wiki-series-head {
      margin-top: 8px; padding-top: 7px;
      border-top: 1px solid var(--border-primary);
    }
    .wiki-series-strip {
      display: flex; align-items: center; flex-wrap: wrap; gap: 8px;
      font-size: 12px; color: var(--text-muted);
    }
    .wiki-series-lbl {
      font-size: 10px; letter-spacing: .07em; text-transform: uppercase;
      color: var(--accent-light);
    }
    .wiki-series-name { color: var(--text-primary); font-weight: 600; }
    .wiki-series-sep { color: var(--text-faint); }
    /* "continue at:" is the strip's PRIMARY control, so it keeps the accent and
       "edit series" beside it does not — an editing affordance competing with
       "where do I go now" for the eye would invert what the strip is for. */
    .wiki-series-go {
      border: none; background: none; padding: 0;
      color: var(--accent-light); font: inherit; cursor: pointer;
    }
    .wiki-series-go:hover { text-decoration: underline; }
    .wiki-series-edit {
      border: none; background: none; padding: 0;
      color: var(--text-muted); font: inherit; cursor: pointer;
    }
    .wiki-series-edit:hover { color: var(--text-primary); text-decoration: underline; }
    /* The series editor popover. position:fixed, placed by the client, which also
       closes it on scroll/resize rather than re-anchoring — the openers live in
       a scrolling rail. */
    .wiki-series-menu {
      position: fixed; z-index: 120; min-width: 240px; max-width: 320px;
      max-height: 70vh; overflow-y: auto;
      padding: 6px; border-radius: 8px;
      background: var(--bg-surface); border: 1px solid var(--border-primary);
      box-shadow: 0 8px 28px rgba(0,0,0,0.3);
      font-size: 12px; color: var(--text-primary);
    }
    .wiki-series-menu-head {
      padding: 4px 8px 6px; font-weight: 600;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      border-bottom: 1px solid var(--border-primary);
    }
    /* The popover's dim text is --text-tertiary, not --text-muted.
       Measured on the popover's own ground (it paints --bg-surface: #f1f2f6
       light, #1a1a2e dark): --text-muted is 4.42:1 in LIGHT — under AA, and the
       section headers are 10px — while dark measures 4.81:1 and would have
       passed. One token for both, --text-tertiary, at 7.54:1 light and 10.62:1
       dark; the rail made the same swap for the same reason. (The ratios are the
       WCAG formula over the two token values; the 4.42 is what the spec's own
       contrast helper measured in the browser on the shipped popover.) */
    .wiki-series-menu-sec {
      padding: 8px 8px 3px; font-size: 10px; letter-spacing: .07em;
      text-transform: uppercase; color: var(--text-tertiary);
    }
    .wiki-series-menu-row {
      display: flex; align-items: baseline; gap: 8px; width: 100%;
      padding: 5px 8px; border: 0; border-radius: 5px; background: none;
      font: inherit; color: inherit; text-align: left; cursor: pointer;
    }
    .wiki-series-menu-row > span:first-child {
      flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .wiki-series-menu-row:hover { background: var(--bg-hover); }
    .wiki-series-menu-row.is-current { cursor: default; color: var(--text-tertiary); }
    .wiki-series-menu-row.is-current:hover { background: none; }
    .wiki-series-menu-note { flex-shrink: 0; color: var(--text-tertiary); font-size: 11px; }
    /* The "… N more" line is a NOTE about the list, not a note on a row: it
       takes the row's own padding and sits under the last option. */
    .wiki-series-menu-note.is-more { padding: 3px 8px 1px; }
    .wiki-series-menu-form { display: flex; gap: 4px; padding: 5px 8px; }
    .wiki-series-menu-input {
      flex: 1; min-width: 0; padding: 3px 6px; border-radius: 4px;
      border: 1px solid var(--border-primary);
      background: var(--bg-inset); color: var(--text-primary); font: inherit;
    }
    .wiki-series-menu-go {
      padding: 3px 8px; border-radius: 4px; cursor: pointer; font: inherit;
      border: 1px solid var(--border-primary);
      background: var(--bg-inset); color: var(--text-primary);
    }
    /* A refusal is the one line in this popover a reader MUST be able to read,
       and --status-error measures 4.32:1 on --bg-surface in light. Light gets a
       darker red (#b91c1c = 5.78:1); dark keeps the token (6.17:1). The four
       selectors mirror shared-styles.ts exactly — dark at :root, light in the
       media query, both forced forms — the --wiki-prov-warn precedent below. */
    :root { --wiki-series-bad: var(--status-error); }
    @media (prefers-color-scheme: light) { :root { --wiki-series-bad: #b91c1c; } }
    html[data-theme="dark"] { --wiki-series-bad: var(--status-error); }
    html[data-theme="light"] { --wiki-series-bad: #b91c1c; }
    .wiki-series-menu-msg { padding: 4px 8px 2px; color: var(--text-tertiary); }
    .wiki-series-menu-msg.bad { color: var(--wiki-series-bad); }

    /* ── Provenance ──────────────────────────────────────────────────────
       ONE surface under the title: a collapsed line (Jira row + one sentence of
       cost + a mark per event) that opens in place into the chain. The rail
       carries no Sessions section — it was the second half of this and said
       less. Everything here is secondary to the article: text a reader must
       READ sits at --text-muted
       (measured below), only the provider glyph dimmer, and every colour comes
       from the page's own tokens — no literal hex, so both themes follow the
       same declarations. */
    .wiki-prov-strip {
      display: flex; flex-direction: column; gap: 4px;
      margin-top: 8px; padding-top: 7px;
      border-top: 1px solid var(--border-primary);
    }
    /* The placeholder while the block is fetched: one caption-sized line with
       a spinner. The real strip is taller (a Jira row, the disclosure line —
       measured 21 px → 79 px on the e2e shape fixture), so the article does
       shift once when the block lands; the trade is that shift against a page
       open that waits on the join. */
    .wiki-prov-pending .wiki-prov-cost { display: inline-flex; align-items: center; gap: 6px; }
    .wiki-prov-spinner {
      width: 10px; height: 10px; border-radius: 50%;
      border: 1.5px solid var(--border-secondary); border-top-color: var(--accent);
      animation: wiki-prov-spin 0.8s linear infinite;
    }
    @keyframes wiki-prov-spin { to { transform: rotate(360deg); } }
    .wiki-prov-unavailable .wiki-prov-cost { color: var(--text-muted); }
    .wiki-prov-retry {
      border: none; background: none; padding: 0;
      color: var(--accent-light); font: inherit; cursor: pointer;
    }
    .wiki-prov-retry:hover { text-decoration: underline; }
    .wiki-prov-jira-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    /* The key and its ↗ read as ONE chip: the key filters the list, the arrow
       opens Jira. Shaped like .wiki-project-hub — it sets a facet, so it must
       not read like the neutral .wiki-tag beside it. */
    .wiki-prov-jira {
      display: inline-flex; align-items: center; gap: 4px;
      padding: 2px 8px; border-radius: 999px;
      border: 1px solid var(--accent);
      background: color-mix(in srgb, var(--accent) 12%, transparent);
      font-size: 11px;
    }
    .wiki-prov-jira:hover { background: color-mix(in srgb, var(--accent) 24%, transparent); }
    .wiki-prov-jira-key {
      border: none; background: none; padding: 0;
      color: var(--accent-light); font-size: 11px; font-family: inherit; cursor: pointer;
    }
    .wiki-prov-jira-link { color: var(--accent-light); text-decoration: none; font-size: 10.5px; }
    .wiki-prov-jira-link:hover { text-decoration: underline; }
    /* A key the facet cannot serve renders as text, not as a chip: no accent
       border to promise a control, no pointer, and a title saying why. */
    .wiki-prov-jira-inert {
      border-color: var(--border-secondary);
      background: none;
    }
    .wiki-prov-jira-inert:hover { background: none; }
    .wiki-prov-jira-inert .wiki-prov-jira-key { color: var(--text-muted); cursor: default; }
    .wiki-prov-known { color: var(--status-success); font-size: 10px; }
    /* Contrast, measured: --text-faint is 2.50:1 dark / 2.62:1 light and
       --text-dim 3.24/3.74 at these sizes, both under the 4.5:1 floor and the
       first under even 3:1. --text-muted measures 5.26/4.94, which is what the
       session title beside them already uses — so every line a reader has to
       READ (the cost, the date, the host, a bare chip's reason, the id, the copy
       control) sits there. Only the provider glyph stays dimmer: it is a mark
       with a title attribute, not text. */
    /* min-width:0 + overflow-wrap for the same reason the marks carry them: this
       is a flex item whose min-content width is a long sentence. */
    .wiki-prov-cost {
      font-size: 11.5px; color: var(--text-muted);
      min-width: 0; overflow-wrap: anywhere;
    }
    /* The whole sentence is the disclosure, so the button carries no chrome of
       its own: a border or a background here would make one line of the article
       header look like a control bar. It is still a real <button>, so focus,
       Enter and Space come for free. */
    .wiki-prov-line {
      display: flex; align-items: center; gap: 7px;
      /* Wraps, so that a marks run which no longer shrinks has somewhere to go
         when the sentence beside it fills the row. */
      flex-wrap: wrap;
      width: 100%; min-width: 0; text-align: left;
      border: none; background: none; padding: 1px 0;
      font-family: inherit; cursor: pointer;
    }
    .wiki-prov-line:hover .wiki-prov-cost { color: var(--text-primary); }
    /* MEASURED on a 60-session page: uncapped, the marks ended 44 px past the
       article column in a 1100 px window and pushed the caret out with them. The
       renderer's MARKS_MAX is the legibility bound; these three declarations are
       the containment one, at any count the renderer might grow to. */
    .wiki-prov-marks {
      display: inline-flex; align-items: center; gap: 3px;
      /* flex-shrink: 0 + max-width: 100% is the pair that matters. Shrinking
         squeezed the run into three stacked rows beside the sentence even at
         1100 px; refusing to shrink keeps it on one row and lets the LINE wrap
         instead, and the max-width is the floor under that — at a column
         narrower than the run itself the marks wrap among themselves rather than
         painting outside it (measured: 0 px past the column at 1100, 900, 760
         and 400 px, in both themes). */
      flex-wrap: wrap; flex-shrink: 0; max-width: 100%;
    }
    /* Marks, not text: each carries a title attribute naming the event, which is
       what lets them sit below the text floor. */
    .wiki-prov-mark { font-size: 9px; line-height: 1; color: var(--text-dim); }
    .wiki-prov-mark-merge { color: var(--accent-light); }
    /* THE GHOST WARNING COLOUR, as a local token.
       MEASURED 2026-09-17 in a real browser, on the background the strip
       ACTUALLY paints on — walked up from .wiki-prov-strip to the first
       non-transparent ancestor, which is --bg-panel: #ffffff light, #12121a
       dark, NOT --bg-page. On that background the shared --status-warning is
       3.19:1 in light — over the 3:1 floor for a non-text graphical object, but
       by 6%, and the ring below is the ONLY signal a ghost exists while the
       chain is collapsed. (Against --bg-page it is 2.90:1; that is the page
       behind the panel, and quoting it would be measuring the wrong surface.)
       Light therefore gets a darker amber, #b45309 = 5.02:1; dark is 11.16:1 on
       the token already and keeps it.
       The three selectors MIRROR shared-styles.ts exactly — dark at :root, light
       in the media query, and both forced forms — so the theme toggle wins in
       either direction and no colour is defined only inside a media block. */
    :root { --wiki-prov-warn: var(--status-warning); }
    @media (prefers-color-scheme: light) { :root { --wiki-prov-warn: #b45309; } }
    html[data-theme="dark"] { --wiki-prov-warn: var(--status-warning); }
    html[data-theme="light"] { --wiki-prov-warn: #b45309; }
    /* A ghost's ring is DASHED — the same glyph as a stamped session, in the
       state that says the ledger links it and the page does not claim it. A ring
       cannot carry a border-style, so the dash is drawn as a ring around a
       hollow mark: the glyph is hidden from the box and the box is the ring.
       box-sizing: border-box because the width/height ARE the mark's size: the
       default content-box added the 1 px border on each side and painted an 11 px
       ring among 9 px siblings, which reads as a different KIND of mark rather
       than as the same mark in another state. */
    .wiki-prov-mark-ghost {
      color: transparent;
      box-sizing: border-box;
      width: 9px; height: 9px; border-radius: 50%;
      border: 1px dashed var(--wiki-prov-warn);
      display: inline-block;
    }
    /* The +N tail mark. Same size and colour as the glyphs it counts, so it
       reads as one of them rather than as a control. */
    .wiki-prov-mark-more { font-size: 9.5px; }
    .wiki-prov-caret {
      margin-left: auto; font-size: 9px; color: var(--text-muted);
      transition: transform 0.15s;
    }
    .wiki-prov-line[aria-expanded="true"] .wiki-prov-caret { transform: rotate(180deg); }
    /* The chain: one spine of events under the line. Indented against a rule, so
       a reader can see at a glance where the page's own text resumes. */
    .wiki-prov-chain {
      display: flex; flex-direction: column; gap: 6px;
      margin: 6px 0 2px; padding: 2px 0 2px 10px;
      border-left: 2px solid color-mix(in srgb, var(--accent) 40%, transparent);
    }
    /* MEASURED, not defensive: a display declaration on a CLASS beats the user
       agent's own [hidden] rule, so the collapsed chain rendered fully expanded
       while the attribute said otherwise — green in every unit test, caught by
       the e2e. Any later display on this element needs this line beside it. */
    .wiki-prov-chain[hidden] { display: none; }
    .wiki-chain-row { display: flex; flex-direction: column; gap: 2px; }
    /* A bare row is a session the ledger could not price, and it is marked on
       the SPINE rather than by dimming its text: the ONE thing such a row says
       is its reason, and the reason renders at the same weight as everything
       else here (see the contrast note above) — a sentence nobody can read is a
       row with nothing on it. The negative margin is exactly the chain's own
       border + padding (2 + 10), so this rule paints over that segment of the
       spine instead of beside it, and the row's text stays on the same x as
       every other row. Replaces .wiki-sess-bare, which said the same thing
       about the rail rows these replaced. */
    .wiki-chain-bare {
      margin-left: -12px; padding-left: 10px;
      border-left: 2px solid var(--border-secondary);
    }
    /* Wraps. The model and delegated-cost suffixes add ~108 px to this row, and
       at a 640 px article column the un-wrapped row painted past it. */
    .wiki-chain-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; font-size: 11.5px; }
    .wiki-chain-glyph { color: var(--text-dim); flex-shrink: 0; }
    .wiki-chain-when { color: var(--text-muted); }
    .wiki-chain-host { color: var(--text-muted); }
    .wiki-chain-cost { margin-left: auto; color: var(--text-muted); }
    .wiki-chain-title {
      font-size: 11.5px; color: var(--text-muted); line-height: 1.35;
      overflow-wrap: anywhere;
    }
    .wiki-chain-reason { font-size: 11.5px; color: var(--text-muted); line-height: 1.35; }
    /* Wraps, so the Stamp button and its message have somewhere to go: the
       confirm label alone is 38 characters beside a 36-character id. */
    .wiki-chain-idrow { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
    /* The id is the drill-down on a host the browser cannot reach, so it is
       selectable text first and a link only where CLAUDE_USAGE_PUBLIC_URL is
       set. Wrapping rather than clipping: a truncated session id is useless. */
    .wiki-chain-id {
      font-family: var(--font-mono, ui-monospace, monospace);
      font-size: 10.5px; color: var(--text-muted);
      overflow-wrap: anywhere; user-select: all;
    }
    .wiki-chain-copy {
      border: none; background: none; padding: 0 2px;
      color: var(--text-muted); font-size: 11.5px; font-family: inherit; cursor: pointer;
      flex-shrink: 0;
    }
    .wiki-chain-copy:hover { color: var(--text-primary); }
    .wiki-chain-link { color: var(--status-info); text-decoration: none; font-size: 11.5px; flex-shrink: 0; }
    .wiki-chain-link:hover { text-decoration: underline; }
    /* A merge is ONE line — a coordinate, a time, and a qualifier when the
       ledger never paired the merge with a confirmation. */
    .wiki-chain-merge {
      flex-direction: row; align-items: baseline; gap: 6px; flex-wrap: wrap;
      font-size: 11.5px;
    }
    a.wiki-chain-pr { color: var(--accent-light); text-decoration: none; }
    a.wiki-chain-pr:hover { text-decoration: underline; }
    /* The SAME class on a <span> when no coordinate could be resolved, and it
       must not look clickable: the accent colour is this page's promise that
       something opens. Muted is the row's own text colour (5.26 dark / 4.94
       light, over the 4.5:1 floor), so the row still reads — it just does not
       advertise a link that is not there. */
    span.wiki-chain-pr { color: var(--text-muted); }
    .wiki-chain-unconfirmed { color: var(--text-muted); font-style: italic; }
    /* A leg that did not answer. Never a silent absence: "this page has no
       merges" and "the merges call failed" are different facts. */
    .wiki-chain-note { font-size: 11px; color: var(--text-muted); }
    /* The model and the delegated slice are qualifiers on facts already in the
       row, so they read at the row's own colour and never compete with the cost
       beside them. --text-muted measured 2026-09-17 in a real browser, on the
       background the strip actually paints on (--bg-panel: #ffffff light,
       #12121a dark): 4.94 light / 5.26 dark, both over the 4.5:1 text floor.
       Same token as the cost sentence and the rest of the chain text — see the
       contrast note above. */
    .wiki-chain-model { color: var(--text-muted); }
    .wiki-chain-delegated { color: var(--text-muted); }
    /* The gate verdict sits at the end of a merge row. A gated merge is the only
       one that takes a colour: the three other spellings are statements about
       missing data, and colouring them would read as a verdict. */
    .wiki-chain-gate { color: var(--text-muted); }
    /* Only the ✓ takes the success colour: --status-success measures 3.0:1 in
       the light theme, under the 4.5:1 floor, and a gate verdict is a line a
       reader has to READ. The mark carries the distinction; the words carry the
       meaning, at the row's own colour. */
    .wiki-chain-gate-ok { color: var(--status-success); }
    /* A handoff is a QUIET line between two sessions — one row, no title, no id
       — so it is laid out like a merge row and coloured like a note. */
    .wiki-chain-handoff {
      flex-direction: row; align-items: baseline; gap: 6px;
      font-size: 11.5px;
    }
    /* A ghost row: amber on the spine, the way .wiki-chain-bare is grey on it.
       Same geometry (the negative margin is the chain's own border + padding),
       so the row's text stays on the same x as every other row. */
    .wiki-chain-ghost {
      margin-left: -12px; padding-left: 10px;
      border-left: 2px solid var(--wiki-prov-warn);
    }
    .wiki-chain-nostamp { font-size: 11px; color: var(--text-muted); }
    /* The Stamp control. A real button with a border, because it is the ONE
       thing on this strip that writes: everything else here reads.
       NOT flex-shrink: 0 — the confirm label is 38 characters, and a button that
       refuses to shrink pushed the id and its copy control out of the row at the
       widths this reader is actually used at. The id row wraps instead (see
       .wiki-chain-idrow), so the button keeps its full label on a line of its
       own rather than taking the row with it. */
    .wiki-chain-stamp {
      border: 1px solid var(--wiki-prov-warn);
      background: none; border-radius: 4px; padding: 1px 7px;
      color: var(--text-muted); font-size: 11px; font-family: inherit; cursor: pointer;
      text-align: left;
    }
    .wiki-chain-stamp:hover { color: var(--text-primary); }
    .wiki-chain-stamp:disabled { cursor: default; opacity: 0.7; }
    /* A refusal from the Stamp route. Its own span, never the button's label —
       see stampGhost() in wiki-article-controller.ts. Hidden until there is something to
       say; the [hidden] rule is spelled out for .wiki-prov-chain[hidden]'s reason. */
    .wiki-chain-stamp-msg {
      font-size: 11px; color: var(--text-muted);
      min-width: 0; overflow-wrap: anywhere;
    }
    .wiki-chain-stamp-msg[hidden] { display: none; }
    /* The line's ghost hint, after the marks. Same size and colour as the cost
       sentence it follows — it is a second clause of the same line, not a badge. */
    .wiki-prov-ghost-hint {
      font-size: 11.5px; color: var(--text-muted);
      min-width: 0; overflow-wrap: anywhere;
    }
    .wiki-dates { font-size: 11.5px; color: var(--text-dim); }
    .wiki-source-url { font-size: 11.5px; color: var(--status-info); text-decoration: none; }
    .wiki-source-url:hover { text-decoration: underline; }

    /* Standalone HTML explainer rendered in an iframe filling the article pane. */
    .wiki-explainer-frame {
      width: 100%;
      height: calc(100vh - var(--header-h, 63px) - 137px);
      min-height: 480px;
      border: 1px solid var(--border-primary);
      border-radius: 8px;
      background: Canvas;
    }

    /* <Embed src> inside a markdown page: same sandbox, height from the tag. */
    .wiki-embed-frame {
      display: block;
      width: 100%;
      border: 1px solid var(--border-primary);
      border-radius: 8px;
      background: Canvas;
    }
    /* The framed page's prefers-color-scheme is the frame's color-scheme, so an
       explicit reader theme reaches it; System leaves "normal", which is the OS.
       Canvas follows the same scheme: a page that paints no background of its
       own gets a dark backdrop under its light text, never white. */
    html[data-theme="light"] :is(.wiki-explainer-frame, .wiki-embed-frame) { color-scheme: light; }
    html[data-theme="dark"] :is(.wiki-explainer-frame, .wiki-embed-frame) { color-scheme: dark; }
    /* Specificity matters: .wiki-article a[target="_blank"] below is 0-2-1 and
       paints every new-tab link in the article's link blue; a bare .embed-open
       (0-1-0) lost to it, and .wiki-article a.embed-open (0-2-1) only TIED and
       lost on source order. The figure ancestor makes this 0-3-2. */
    .wiki-article figure.embed a.embed-open {
      display: inline-block;
      margin-top: 6px;
      font-size: 12px;
      color: var(--text-muted);
    }
    .wiki-article figure.embed a.embed-open:hover { color: var(--accent-light); }

    .wiki-article { font-size: 14px; line-height: 1.65; color: var(--text-secondary); }
    .wiki-article h1, .wiki-article h2, .wiki-article h3, .wiki-article h4 { color: var(--text-primary); margin: 20px 0 8px; }
    .wiki-article h2 { font-size: 18px; }
    .wiki-article h3 { font-size: 15.5px; }
    .wiki-article p { margin: 8px 0; }
    .wiki-article ul, .wiki-article ol { margin: 8px 0 8px 22px; }
    .wiki-article li { margin: 3px 0; }
    .wiki-article blockquote { border-left: 3px solid var(--border-secondary); padding: 6px 12px; margin: 10px 0; color: var(--text-muted); background: var(--bg-surface); border-radius: 0 6px 6px 0; }
    .wiki-article code { background: var(--bg-inset); padding: 1px 5px; border-radius: 4px; font-size: 12.5px; overflow-wrap: break-word; }
    .wiki-article code:not(pre > code) {
      background: var(--bg-code-inline); box-shadow: inset 0 0 0 1px var(--code-inline-border);
    }
    .wiki-article strong, .wiki-article b { color: oklch(from currentColor calc(l + var(--strong-lift) * clamp(-1, (l - var(--strong-pivot)) * 1000, 1)) c h); font-weight: var(--strong-weight); }
    .wiki-article pre { background: var(--bg-inset); padding: 12px; border-radius: 8px; overflow-x: auto; margin: 10px 0; }
    .wiki-article table { border-collapse: collapse; margin: 12px 0; width: 100%; font-size: 13px; }
    .wiki-article th, .wiki-article td { border: 1px solid var(--border-secondary); padding: 6px 10px; text-align: left; }
    .wiki-article th { background: var(--bg-surface); color: var(--text-primary); }
    .wiki-article hr { border: none; border-top: 1px solid var(--border-primary); margin: 16px 0; }
    .wiki-article a[target="_blank"] { color: var(--status-info); }
    ${componentBlockCss(".wiki-article")}
    /* The What's-new digest is a reader-path render outside the article. */
    ${compactPartsHiddenCss(".wiki-whatsnew")}
    /* Reader-only: line-ref chips (src/wiki/code-refs.ts) and the header chrome
       wiki-report-blocks.ts adds. Chip text is --text-soft: e2e/wiki-report-blocks
       measures it at >= 4.5:1 on the article background and inside a Historic
       body, both schemes. The toggle hides only pure ref groups. */
    .wiki-article code.${CODE_REF_CLASS} {
      font-size: 11px; padding: 0 5px; border-radius: 999px;
      border: 1px solid var(--border-secondary); color: var(--text-soft); white-space: nowrap;
      background: var(--bg-inset); box-shadow: none;
    }
    /* A long chip breaks where other code does, so it stays inside the text. In a
       table it keeps to one line, so the columns keep their width and the table scrolls. */
    .wiki-article code.${CODE_REF_LONG_CLASS} { white-space: normal; }
    .wiki-article :is(td, th) code.${CODE_REF_CLASS} { white-space: nowrap; }
    /* A flex item is never narrower than its longest word without this. */
    .wiki-article .check-item > .check-text { min-width: 0; }
    .wiki-article a.${CODE_REF_LINK_CLASS} { text-decoration: none; }
    .wiki-article a.${CODE_REF_LINK_CLASS}:hover code.${CODE_REF_CLASS} { border-color: var(--accent); color: var(--text-primary); }
    .wiki-article.${CODE_REFS_OFF_CLASS} .${CODE_REF_GROUP_CLASS} { display: none; }
    .${HISTORIC_PILL_CLASS}, .${MOVES_PILL_CLASS}, .${COUNT_PILL_CLASS}, .${LINE_REFS_TOGGLE_CLASS} {
      font-size: 11px; padding: 1px 8px; border-radius: 999px; cursor: pointer; font-family: inherit;
      border: 1px solid var(--border-secondary); background: var(--bg-surface); color: var(--text-secondary);
    }
    .${HISTORIC_PILL_CLASS}:hover, .${MOVES_PILL_CLASS}:hover, .${COUNT_PILL_CLASS}:hover, .${LINE_REFS_TOGGLE_CLASS}:hover { color: var(--text-primary); border-color: var(--accent); }
    /* The you pill is the one that names an action for the reader: accent rule. */
    .${MOVES_PILL_CLASS}-you { border-color: var(--accent); color: var(--text-primary); font-weight: 600; }
    /* Lane ages, added client-side by wiki-report-blocks.ts (never cached). */
    .wiki-article .${MOVES_AGE_CLASS} {
      display: inline-block; margin-left: 6px; padding: 0 6px; border-radius: 999px; white-space: nowrap;
      font-size: 11px; border: 1px solid var(--status-warning); color: var(--text-soft);
    }
    .${LINE_REFS_TOGGLE_CLASS}:not(.on) { text-decoration: line-through; }
    /* A top-level fold's count of what it holds, at the right of its bar (reader calm PR 2). */
    .wiki-article details.fold > summary > .${FOLD_COUNT_CLASS} {
      float: right; margin-left: 12px; font-size: 12px; font-weight: 500; color: var(--text-soft); white-space: nowrap;
    }
    /* «Se som rolle» (D18): the admin's display-only role switch. */
    .${ROLE_VIEW_CLASS} { font-size: 11px; color: var(--text-secondary); display: inline-flex; align-items: center; gap: 4px; }
    .${ROLE_VIEW_CLASS} select {
      font: inherit; padding: 0 4px; border-radius: 6px;
      border: 1px solid var(--border-secondary); background: var(--bg-surface); color: var(--text-primary);
    }
    /* In-page references, their peek card and the back pill (wiki-ref-links.ts). */
    ${refLinksCss()}
    ${crossRefsCss()}
    /* Live chips after PR and key mentions (wiki-live-facts.ts). */
    ${liveFactsCss()}
    /* The lens switch, what Overview hides, and the fold sizes (wiki-lens.ts). */
    ${lensCss()}
    ${quietHeaderCss()}
    ${keySheetCss()}
    ${pageMarksCss()}
    ${headCardCss()}
    /* "New since last read" (D20): item marks and the head line (wiki-new-since.ts). */
    ${newSinceCss()}
    ${sectionBarCss()}
    /* Reader-only: the fact-check interaction layer's toolbar/card/layer-off
       rules. Only this page's client inserts that chrome. */
    ${factcheckReaderCss(".wiki-article")}
    /* Reader-only: the answer card's composer and answers (wiki-answer-cards.ts). */
    ${questionReaderCss(".wiki-article")}
    /* Reader-only: the decision chain view and the PR strip (decision-views.ts). */
    ${decisionViewsCss(".wiki-article")}
    /* Reader-only: StatusRows view="tiles" (statusRowsHtml, views: true). */
    ${statusTilesCss(".wiki-article")}
    /* Reader-only: the <Chart> view (chart-view.ts, views: true). */
    ${chartViewCss(":is(.wiki-article, .wiki-wi-rendered)")}
    ${questionTableCss(":is(.wiki-article, .wiki-wi-rendered)")}
    /* Reader-only: the <Story> view (story-view.ts, views: true). */
    ${storyCss(".wiki-article")}
    /* Reader-only: the <TryRule> view (try-rule-view.ts, views: true). */
    ${tryRuleCss(".wiki-article")}
    /* Reader-only: the <Diagram> view (diagram-block.ts, views: true). */
    ${diagramCss(".wiki-article")}
    /* Reader-only: the <Steps> view (steps-block.ts, views: true). */
    ${stepsCss(".wiki-article")}
    /* Reader-only: the <SystemMap> view (system-map-view.ts, views: true). */
    ${systemMapCss(".wiki-article")}
    /* Reader-only: the <RuleTree> view (rule-tree-view.ts, views: true). */
    ${ruleTreeCss(".wiki-article")}
    /* Reader-only: the <PageChain> path (wiki-page-chain.ts). */
    ${pageChainCss(".wiki-article")}
    ${glossaryCss(".wiki-article")}
    ${caseDotsCss(".wiki-article")}
    ${caseLimitCss(".wiki-article")}
    ${timelineLanesCss(".wiki-article")}

    /* Blog-type article chrome (native .mdx pages with type: blog):
       explainer-style h2 underline for stronger section separation. The accent
       tint itself rides the --accent / --accent-light tokens, overridden per-page
       on this scope by a style block the client injects (blogAccentStyleBlock) —
       so wikilinks and callouts (which already read those tokens) pick up the
       page brand color without any extra hookup here. */
    .wiki-article-blog h2 { border-bottom: 1px solid var(--border-primary); padding-bottom: 4px; }

    .wiki-link { color: var(--accent-light); text-decoration: none; border-bottom: 1px solid color-mix(in srgb, var(--accent) 40%, transparent); }
    .wiki-link:hover { color: var(--accent); border-bottom-color: var(--accent); }
    .wiki-link-missing { color: var(--text-muted); border-bottom: 1px dashed var(--text-disabled); cursor: default; }
    /* A path to a page in another wiki (cross-wiki.ts): the code keeps its
       look, and the link shows as a wikilink's underline with an arrow out. */
    .wiki-xlink { text-decoration: none; border-bottom: 1px solid color-mix(in srgb, var(--accent) 40%, transparent); }
    .wiki-article .wiki-xlink > code { color: var(--accent-light); }
    /* Empty alt text keeps the arrow out of the link's accessible name; the
       plain declaration first is the fallback where the alt syntax is unknown. */
    .wiki-xlink::after { content: " ⇄"; content: " ⇄" / ""; font-size: 0.85em; color: var(--text-muted); }
    .wiki-xlink:hover { border-bottom-color: var(--accent); }
    .wiki-article .wiki-xlink:hover > code { color: var(--accent); }

    /* Start view (no page selected) */
    .wiki-start h2 { font-size: 16px; color: var(--text-primary); margin: 18px 0 10px; }
    .wiki-start-stats { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 8px; }
    .wiki-stat { background: var(--bg-surface); border: 1px solid var(--border-primary); border-radius: 8px; padding: 10px 16px; }
    .wiki-stat b { display: block; font-size: 20px; color: var(--text-primary); }
    .wiki-stat span { font-size: 11.5px; color: var(--text-muted); }
    .wiki-hub-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 8px; }
    .wiki-hub-card {
      background: var(--bg-surface);
      border: 1px solid var(--border-primary);
      border-radius: 8px;
      padding: 10px 12px;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .wiki-hub-card:hover { border-color: var(--accent); }
    .wiki-hub-title { font-size: 13px; color: var(--text-primary); }
    .wiki-hub-sub { font-size: 11px; color: var(--text-dim); }

    /* "What's new" digest card (start view) */
    .wiki-whatsnew {
      background: var(--bg-surface);
      border: 1px solid var(--border-primary);
      border-radius: 10px;
      padding: 12px 16px;
      margin: 18px 0 6px;
    }
    .wiki-wn-head { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
    .wiki-wn-title { font-size: 13.5px; font-weight: 600; color: var(--text-primary); }
    .wiki-wn-range { font-size: 11.5px; color: var(--text-dim); }
    .wiki-wn-refresh {
      margin-left: auto;
      background: transparent;
      border: 1px solid var(--border-secondary);
      border-radius: 6px;
      color: var(--text-muted);
      font-size: 13px;
      line-height: 1;
      padding: 4px 8px;
      cursor: pointer;
      font-family: inherit;
    }
    .wiki-wn-refresh:hover { color: var(--accent-light); border-color: var(--accent); }
    .wiki-wn-refresh:disabled { opacity: 0.5; cursor: default; }
    .wiki-wn-refresh.spinning { animation: wikiWnSpin 0.7s linear infinite; }
    @keyframes wikiWnSpin { to { transform: rotate(360deg); } }
    .wiki-wn-bullets { font-size: 13px; line-height: 1.6; color: var(--text-secondary); }
    .wiki-wn-bullets ul { margin: 4px 0 4px 20px; }
    .wiki-wn-bullets li { margin: 3px 0; }
    .wiki-wn-bullets p { margin: 4px 0; }
    .wiki-wn-bullets h3 { font-size: 12.5px; font-weight: 600; color: var(--text-primary); margin: 10px 0 2px; }
    .wiki-wn-changed { font-size: 12px; color: var(--text-dim); margin-top: 6px; }
    .wiki-wn-changed summary { cursor: pointer; }
    .wiki-wn-changed ul { margin: 4px 0 4px 20px; columns: 2 220px; }
    .wiki-wn-gen { font-size: 10.5px; color: var(--text-faint); margin-top: 8px; }
    .wiki-wn-error { display: flex; align-items: center; gap: 8px; margin-top: 8px; font-size: 12px; color: var(--text-dim); }
    .wiki-wn-retry {
      background: transparent;
      border: 1px solid var(--border-secondary);
      border-radius: 6px;
      color: var(--text-muted);
      font-size: 12px;
      line-height: 1;
      padding: 3px 9px;
      cursor: pointer;
      font-family: inherit;
    }
    .wiki-wn-retry:hover { color: var(--accent-light); border-color: var(--accent); }

    /* Your work card (start view, work map P2) — What's new's slot and box;
       every colour is a theme token; text uses --text-soft and the --tone-*
       inks, which clear 4.5:1 in every palette (the e2e measures each). */
    .wiki-workcard .wiki-wn-head { flex-wrap: wrap; row-gap: 4px; }
    .wiki-workcard .wiki-wn-error, .wiki-workcard .wiki-wn-retry, .wiki-workcard .wiki-wn-refresh { color: var(--text-soft); }
    /* The override above outranks the shared :hover rules; restate them, and the keyboard's twin. */
    .wiki-workcard .wiki-wn-refresh:not(:disabled):hover, .wiki-workcard .wiki-wn-refresh:not(:disabled):focus-visible,
    .wiki-workcard .wiki-wn-retry:hover, .wiki-workcard .wiki-wn-retry:focus-visible { color: var(--accent-light); border-color: var(--accent); }
    .wiki-wm-age, .wiki-wm-model { font-size: 11.5px; color: var(--text-soft); }
    .wiki-wm-stale {
      font-size: 10px; font-weight: 600; padding: 1px 7px; border-radius: 999px;
      background: var(--tint-warning); color: var(--tone-warn);
    }
    .wiki-wm-status { font-size: 12px; color: var(--text-soft); margin: 2px 0 6px; }
    .wiki-wm-status.warn { color: var(--tone-warn); }
    .wiki-boot-line { font-size: 11.5px; color: var(--text-soft); margin: 8px 0 0; overflow-wrap: anywhere; }
    .wiki-boot-line.restart, .wiki-boot-row.restart { color: var(--tone-warn); }
    /* «no answer»: the calm row's colour, quieter by italics alone; --text-faint measured 2.3:1 on the card (AA is 4.5:1). */
    .wiki-boot-row.muted { color: var(--text-soft); font-style: italic; }
    /* The card's tab row and Sync tab (status-loop PR 2). Overview's panel holds the card as it was. */
    .wiki-wm-tabbar { display: flex; align-items: flex-end; gap: 10px; flex-wrap: wrap; border-bottom: 1px solid var(--border-primary); margin: -4px 0 10px; }
    .wiki-wm-tabs { display: flex; gap: 2px; }
    .wiki-wm-tab {
      background: none; border: 0; border-bottom: 2px solid transparent; margin-bottom: -1px;
      font: inherit; font-size: 12.5px; color: var(--text-soft); padding: 5px 10px; cursor: pointer;
    }
    .wiki-wm-tab:hover { color: var(--text-primary); }
    .wiki-wm-tab.on { color: var(--text-primary); font-weight: 600; border-bottom-color: var(--accent); }
    .wiki-wm-tab:focus-visible, .wiki-src-pill:focus-visible, .wiki-src-run:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .wiki-src-pill {
      margin: 0 0 5px auto; display: inline-flex; align-items: center; gap: 6px; font: inherit; font-size: 11.5px;
      color: var(--text-soft); background: var(--bg-surface); border: 1px solid var(--border-secondary); border-radius: 999px; padding: 2px 9px; cursor: pointer;
    }
    .wiki-src-pill:hover { border-color: var(--accent); }
    .wiki-src-pill.amber { color: var(--tone-warn); }
    .wiki-src-pill.red { color: var(--tone-err); }
    .wiki-src-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; display: inline-block; background: var(--text-faint); }
    .wiki-src-dot.good { background: var(--tone-good); }
    .wiki-src-dot.amber { background: var(--tone-warn); }
    .wiki-src-dot.red { background: var(--tone-err); }
    /* The boot line is the card's last child: Overview's, as before; Sync lists Running muninn itself. */
    #wikiWorkCard:has(> [data-wm-panel="sync"]) > .wiki-boot-line { display: none; }
    .wiki-src-intro { font-size: 12px; color: var(--text-soft); margin: 0 0 8px; }
    .wiki-src-list { list-style: none; margin: 0; padding: 0; }
    .wiki-src-row { padding: 7px 0; border-top: 1px solid var(--border-primary); font-size: 12.5px; }
    .wiki-src-row:first-child { border-top: 0; }
    .wiki-src-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .wiki-src-name { font-weight: 600; color: var(--text-primary); }
    .wiki-src-tone { font-size: 10.5px; font-weight: 600; padding: 0 7px; border-radius: 999px; color: var(--text-soft); border: 1px solid var(--border-secondary); }
    .wiki-src-row.good .wiki-src-tone { color: var(--tone-good); }
    .wiki-src-row.amber .wiki-src-tone { color: var(--tone-warn); background: var(--tint-warning); border-color: transparent; }
    .wiki-src-row.red .wiki-src-tone { color: var(--tone-err); background: var(--tint-error); border-color: transparent; }
    .wiki-src-when { font-size: 11.5px; color: var(--text-soft); }
    .wiki-src-run {
      margin-left: auto; font: inherit; font-size: 11.5px; color: var(--text-soft); background: transparent;
      border: 1px solid var(--border-secondary); border-radius: 6px; padding: 2px 9px; cursor: pointer;
    }
    .wiki-src-run:not(:disabled):hover { color: var(--accent-light); border-color: var(--accent); }
    .wiki-src-run:disabled { opacity: 0.6; cursor: default; }
    .wiki-src-note { color: var(--text-secondary); margin: 2px 0 0 16px; overflow-wrap: anywhere; }
    .wiki-src-meta { font-size: 11px; color: var(--text-soft); margin: 1px 0 0 16px; }
    .wiki-src-msg { font-size: 12px; color: var(--text-soft); margin: 3px 0 0 16px; }
    .wiki-src-msg.warn { color: var(--tone-warn); }
    /* The Status tab (status-loop PR 3). */
    .wiki-st-list { list-style: none; margin: 0; padding: 0; }
    .wiki-st-row { padding: 8px 0; border-top: 1px solid var(--border-primary); font-size: 12.5px; }
    .wiki-st-row:first-child { border-top: 0; }
    .wiki-st-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
    .wiki-st-title { font-weight: 600; color: var(--text-primary); text-decoration: none; }
    .wiki-st-title:hover { text-decoration: underline; }
    .wiki-st-dim { font-size: 11.5px; color: var(--text-soft); }
    .wiki-st-chips, .wiki-st-facts, .wiki-st-acts { display: flex; gap: 5px; flex-wrap: wrap; align-items: center; margin-top: 4px; }
    .wiki-st-chip { font-size: 11px; font-weight: 600; padding: 0 7px; border-radius: 999px; color: var(--tone-warn); background: var(--tint-warning); }
    .wiki-st-chip.none { color: var(--text-soft); background: none; border: 1px solid var(--border-secondary); font-weight: 400; }
    .wiki-st-chip.unknown { color: var(--text-soft); background: var(--bg-surface); border: 1px dashed var(--border-secondary); font-weight: 400; }
    .wiki-st-chip.v-close-plan { color: var(--tone-good); background: var(--tint-success); }
    .wiki-st-chip.v-quiet { color: var(--text-soft); background: var(--bg-surface); }
    .wiki-st-why, .wiki-st-act {
      font: inherit; font-size: 11.5px; color: var(--text-soft); background: transparent;
      border: 1px solid var(--border-secondary); border-radius: 6px; padding: 1px 8px; cursor: pointer; text-decoration: none;
    }
    .wiki-st-why { border: 0; text-decoration: underline; padding: 0 4px; }
    .wiki-st-act:not(:disabled):hover, .wiki-st-why:hover { color: var(--accent-light); border-color: var(--accent); }
    .wiki-st-act:disabled { opacity: 0.6; cursor: default; }
    .wiki-st-why:focus-visible, .wiki-st-act:focus-visible, .wiki-st-title:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .wiki-st-reasons { margin: 4px 0 0 0; padding-left: 18px; color: var(--text-secondary); overflow-wrap: anywhere; }
    .wiki-st-fact { font-size: 11.5px; color: var(--text-secondary); border: 1px solid var(--border-primary); border-radius: 6px; padding: 0 6px; text-decoration: none; }
    .wiki-st-fact.fb { border-style: dashed; }
    .wiki-st-msg { font-size: 12px; color: var(--text-soft); margin-top: 3px; }
    .wiki-st-msg.warn { color: var(--tone-warn); }
    .wiki-st-stale { font-size: 12px; color: var(--tone-warn); margin: 4px 0; }
    /* The Respond tab (status-loop PR 4). */
    .wiki-rs-notes { font-size: 12px; color: var(--text-soft); margin: 0 0 6px; }
    .wiki-rs-group { margin: 10px 0 0; }
    .wiki-rs-cap { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; font-size: 12px; font-weight: 600; color: var(--text-secondary); }
    .wiki-rs-capsub { font-weight: 400; color: var(--text-soft); }
    .wiki-rs-cap .wiki-wi-btn { margin-left: auto; }
    .wiki-rs-list { list-style: none; margin: 0; padding: 0; }
    .wiki-rs-row { display: flex; align-items: flex-start; gap: 9px; padding: 7px 0; border-top: 1px solid var(--border-primary); font-size: 12.5px; }
    .wiki-rs-row:first-child { border-top: 0; }
    .wiki-rs-score {
      flex: none; width: 32px; height: 32px; border-radius: 50%; font: inherit; font-size: 12.5px; font-weight: 700; font-variant-numeric: tabular-nums;
      color: var(--text-soft); background: transparent; border: 2px solid var(--border-secondary); cursor: pointer;
    }
    .wiki-rs-score.b-now { color: var(--accent-light); border-color: var(--accent); }
    .wiki-rs-score.b-week { color: var(--tone-warn); border-color: var(--tone-warn); }
    .wiki-rs-score:focus-visible, .wiki-rs-done:focus-visible, .wiki-rs-page:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .wiki-rs-main { flex: 1; min-width: 0; }
    .wiki-rs-title { color: var(--text-primary); font-weight: 600; overflow-wrap: anywhere; }
    .wiki-rs-id { color: var(--text-soft); font-weight: 400; }
    .wiki-rs-sub { display: flex; gap: 6px; flex-wrap: wrap; align-items: baseline; margin-top: 2px; font-size: 11.5px; color: var(--text-soft); }
    .wiki-rs-kind { padding: 0 7px; border-radius: 999px; border: 1px solid var(--border-secondary); }
    .wiki-rs-page { color: var(--text-soft); }
    .wiki-rs-fact { margin-top: 3px; font-size: 12px; color: var(--tone-good); }
    .wiki-rs-action { margin-top: 3px; color: var(--text-primary); overflow-wrap: anywhere; }
    .wiki-rs-action::before { content: "→ "; color: var(--accent-light); }
    .wiki-rs-ghnote, .wiki-rs-swept { margin-top: 2px; font-size: 12px; color: var(--tone-info); overflow-wrap: anywhere; }
    .wiki-rs-ghnote.done, .wiki-rs-swept.done { color: var(--tone-good); }
    .wiki-rs-ghnote.warn { color: var(--tone-warn); font-weight: 600; }
    .wiki-rs-breakdown { margin-top: 4px; font-size: 12px; color: var(--text-secondary); overflow-wrap: anywhere; }
    /* A long reason wraps inside the card; its points never break. */
    .wiki-rs-pts { color: var(--text-soft); white-space: nowrap; }
    .wiki-rs-done {
      flex: none; font: inherit; font-size: 11.5px; color: var(--text-soft); background: transparent;
      border: 1px solid var(--border-secondary); border-radius: 6px; padding: 1px 8px; cursor: pointer;
    }
    .wiki-rs-done:hover { color: var(--accent-light); border-color: var(--accent); }
    .wiki-rs-batch { margin: 6px 0; padding: 8px 10px; border: 1px solid var(--border-secondary); border-radius: 8px; font-size: 12.5px; }
    .wiki-rs-batch p { margin: 0 0 6px; }
    .wiki-rs-batchlist { margin: 0 0 6px; padding-left: 18px; overflow-wrap: anywhere; }
    .wiki-rs-batchlist li.warn { color: var(--tone-warn); }
    .wiki-rs-warn { color: var(--tone-warn); }
    .wiki-rs-moved { margin-top: 2px; font-size: 12px; color: var(--tone-warn); }
    .wiki-rs-acts { display: flex; gap: 6px; flex-wrap: wrap; }
    /* Equal cells. The floor is "follow-ups", the strip's longest word, plus the cell's padding, and five fit the 485 px a 1265 viewport leaves.
       P1's 112 px does not. A wider fallback font runs a word into the padding; a cell's words never break. */
    .wiki-wm-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(90px, 1fr)); gap: 8px; margin: 2px 0 8px; }
    /* A remedy spans a row; its neighbours take P1's floor, which fills a row only where four fit. */
    .wiki-wm-strip:has(> .wide) { grid-template-columns: repeat(auto-fit, minmax(112px, 1fr)); }
    .wiki-wm-cell {
      min-width: 0;
      border: 1px solid var(--border-primary); border-radius: 10px; padding: 8px 10px; background: var(--bg-surface);
      display: flex; flex-direction: column; align-items: flex-start; justify-content: flex-start;
      text-align: left; font: inherit; color: var(--text-secondary); cursor: pointer;
    }
    .wiki-wm-cell:disabled { cursor: default; }
    .wiki-wm-cell:not(:disabled):hover { border-color: var(--accent); }
    /* The outline is focus alone, so an open cell can show both: open is drawn inside the border. */
    .wiki-wm-cell:focus-visible { border-color: var(--accent); outline: 2px solid var(--accent); outline-offset: 2px; }
    .wiki-wm-cell.on { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
    .wiki-wm-cell.on:hover { box-shadow: inset 0 0 0 2px var(--accent); }
    /* Forced colors drop the shadow and force a non-system border colour; the padding keeps the box still. */
    @media (forced-colors: active) { .wiki-wm-cell.on { border: 2px solid Highlight; padding: 7px 9px; } }
    .wiki-wm-cell b { display: block; font-size: 22px; line-height: 1.1; color: var(--text-primary); }
    .wiki-wm-cell span { font-size: 12.5px; }
    .wiki-wm-cell.warn b { color: var(--tone-warn); }
    .wiki-wm-cell.muted b { color: var(--text-soft); }
    .wiki-wm-cell.unset b { font-size: 13px; line-height: 1.3; font-weight: 600; color: var(--text-soft); }
    .wiki-wm-cell.bad b { color: var(--tone-err); }
    /* Only the remedy's cell may break a word: a repo name has no break of its own. */
    .wiki-wm-cell.wide { grid-column: 1 / -1; overflow-wrap: anywhere; }
    .wiki-wm-cell span.wiki-wm-cell-note { display: block; margin-top: 2px; font-size: 11.5px; color: var(--text-soft); }
    .wiki-wm-cell-note code { overflow-wrap: anywhere; font-size: 11px; background: var(--bg-inset); color: var(--text-secondary); padding: 0 4px; border-radius: 4px; }
    .wiki-wm-need.gh-done .wiki-wm-need-title, .wiki-wm-need.gh-done .wiki-wm-action { text-decoration: line-through; }
    .wiki-wm-ghnote { margin-top: 4px; font-size: 12px; line-height: 1.4; color: var(--tone-info); overflow-wrap: anywhere; }
    .wiki-wm-ghnote.done { color: var(--tone-good); }
    .wiki-wm-ghnote.warn { color: var(--tone-warn); font-weight: 600; }
    .wiki-wm-drill { border: 1px solid var(--border-primary); border-radius: 10px; padding: 8px 12px; margin: 4px 0 8px; font-size: 13px; background: var(--bg-surface); }
    .wiki-wm-drill-title { font-weight: 600; color: var(--text-primary); }
    .wiki-wm-drill-list { margin: 4px 0; padding-left: 20px; color: var(--text-secondary); overflow-wrap: anywhere; }
    .wiki-wm-drill-row { margin: 2px 0; }
    .wiki-wm-drill-meta { color: var(--text-soft); }
    .wiki-wm-drill-counts { margin: 4px 0 6px; color: var(--text-secondary); }
    .wiki-wm-drill-stale { margin: 4px 0; font-size: 12px; color: var(--text-soft); }
    .wiki-wm-drill-group { margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--border-primary); }
    .wiki-wm-drill-group-head { font-size: 12px; font-weight: 600; color: var(--text-secondary); }
    .wiki-wm-drill-group-head .wiki-wm-drill-more { font-weight: 400; margin-left: 4px; }
    [data-wm-gh-group="contradictions"] .wiki-wm-drill-group-head { color: var(--tone-err); }
    .wiki-wm-drill-more { border: 0; background: none; padding: 0; font: inherit; font-size: 12px; color: var(--accent-light); cursor: pointer; }
    .wiki-wm-drill-more:hover, .wiki-wm-drill-more:focus-visible { text-decoration: underline; }
    .wiki-wm-summary { font-size: 13px; line-height: 1.6; color: var(--text-secondary); margin: 4px 0 8px; }
    .wiki-wm-link {
      color: var(--accent-light); text-decoration: underline; text-underline-offset: 2px;
      text-decoration-color: color-mix(in srgb, var(--accent-light) 45%, transparent);
    }
    .wiki-wm-link:hover { text-decoration-color: currentColor; }
    .wiki-wm-section { margin: 8px 0; }
    .wiki-wm-section-title, .wiki-wm-lane-title {
      font-size: 11px; font-weight: 600; letter-spacing: 0.4px; text-transform: uppercase;
      color: var(--text-soft); margin-bottom: 6px;
    }
    .wiki-wm-needs { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 8px; }
    .wiki-wm-need {
      background: var(--bg-inset); border: 1px solid var(--border-secondary);
      border-radius: 8px; padding: 8px 10px; font-size: 12.5px; min-width: 0;
    }
    .wiki-wm-need-head { display: flex; align-items: flex-start; gap: 6px; }
    .wiki-wm-need-title { flex: 1; min-width: 0; color: var(--text-primary); font-weight: 600; overflow-wrap: anywhere; }
    .wiki-wm-kind {
      font-size: 10px; padding: 1px 6px; border-radius: 999px; white-space: nowrap;
      background: var(--tint-neutral); color: var(--text-soft);
    }
    .wiki-wm-why, .wiki-wm-action { color: var(--text-secondary); margin-top: 4px; line-height: 1.5; overflow-wrap: anywhere; }
    .wiki-wm-action { color: var(--text-primary); }
    .wiki-wm-why-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
    .wiki-wm-why.open .wiki-wm-why-text { display: block; }
    .wiki-wm-why-more {
      background: none; border: none; padding: 0; margin-top: 2px; font: inherit; font-size: 11.5px;
      color: var(--accent-light); text-decoration: underline; text-underline-offset: 2px; cursor: pointer;
    }
    .wiki-wm-why-more[hidden] { display: none; }
    .wiki-wm-done, .wiki-wm-restore {
      background: transparent; border: 1px solid var(--border-secondary); border-radius: 6px;
      color: var(--text-soft); font-size: 11px; line-height: 1; padding: 3px 7px;
      cursor: pointer; font-family: inherit; flex-shrink: 0;
    }
    .wiki-wm-restore { text-transform: none; letter-spacing: 0; font-weight: 400; margin-left: 6px; }
    .wiki-wm-done:hover, .wiki-wm-restore:hover { color: var(--accent-light); border-color: var(--accent); }
    .wiki-wm-empty { font-size: 12px; color: var(--text-soft); }
    .wiki-wm-lane { margin: 8px 0 0; }
    .wiki-wm-lane-title { cursor: pointer; list-style-position: inside; }
    .wiki-wm-count { color: var(--text-soft); font-weight: 400; }
    /* The Decisions section (decision inbox P3a, wiki-work-inbox.ts). */
    .wiki-wi { margin-top: 12px; padding-top: 8px; border-top: 1px solid var(--border-primary); }
    .wiki-wi-hint { text-transform: none; letter-spacing: 0; font-weight: 400; }
    .wiki-wi-rows { list-style: none; margin: 0; padding: 0; }
    .wiki-wi-item { border-top: 1px solid var(--border-primary); font-size: 12.5px; }
    .wiki-wi-row {
      display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; width: 100%; padding: 6px 2px;
      background: none; border: 0; font: inherit; text-align: left; color: var(--text-primary); cursor: pointer;
    }
    .wiki-wi-row:hover { background: var(--bg-inset); }
    .wiki-wi-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    .wiki-wi-q { flex: 1 1 260px; min-width: 0; font-weight: 600; overflow-wrap: anywhere; }
    .wiki-wi-page { display: block; font-weight: 400; color: var(--text-soft); }
    .wiki-wi-who { color: var(--tone-info); }
    .wiki-wi-tag { font-size: 10.5px; padding: 1px 7px; border-radius: 999px; background: var(--tint-success); color: var(--tone-good); }
    .wiki-wi-tag.warn { background: var(--tint-warning); color: var(--tone-warn); }
    .wiki-wi-age { font-size: 11.5px; color: var(--text-soft); font-variant-numeric: tabular-nums; }
    .wiki-wi-age.old { color: var(--tone-warn); font-weight: 600; }
    .wiki-wi-detail { padding: 2px 2px 10px; }
    .wiki-wi-body {
      white-space: pre-wrap; overflow-wrap: anywhere; max-height: 240px; overflow: auto; margin: 4px 0 8px; padding: 8px 10px;
      background: var(--bg-inset); border: 1px solid var(--border-secondary); border-radius: 8px; color: var(--text-secondary);
    }
    .wiki-wi-rendered { white-space: pre-line; }
    /* The page's own picture of a package. Here only the box, an answer's name and «Tick it too» can be pressed. */
    .wiki-wi-rendered .vc { white-space: normal; }
    .wiki-wi-live :is(.qp-tick, .qt-pick) { cursor: pointer; }
    .wiki-wi-live .qp-tick:hover { border-color: var(--text-primary); }
    .wiki-wi-live .qt-pick:hover { text-decoration: underline; text-underline-offset: 2px; }
    .wiki-wi-live .qp-add:hover { border-color: var(--text-primary); }
    .wiki-wi-rendered :is(ul, ol) { margin: 4px 0; padding-left: 20px; white-space: normal; }
    .wiki-wi-rendered table { border-collapse: collapse; white-space: normal; display: block; max-width: 100%; overflow-x: auto; }
    /* break-word: under the inherited anywhere a heading breaks mid-word to make its column narrow. */
    .wiki-wi-rendered :is(th, td) { overflow-wrap: break-word; text-align: start; vertical-align: top; padding: 3px 10px 3px 0; border-bottom: 1px solid var(--border-secondary); }
    .wiki-wi-context { margin: 4px 0 8px; color: var(--text-secondary); overflow-wrap: anywhere; }
    .wiki-wi-empty { margin-top: 8px; }
    .wiki-wi-choices { display: flex; flex-direction: column; gap: 6px; margin: 4px 0 8px; }
    .wiki-wi-choice {
      display: flex; align-items: baseline; gap: 8px; width: 100%; box-sizing: border-box; padding: 6px 10px; text-align: left;
      font: inherit; color: var(--text-primary); background: var(--bg-surface); border: 1px solid var(--border-secondary); border-radius: 8px;
    }
    button.wiki-wi-letter { font: inherit; font-weight: 700; color: var(--text-primary); cursor: pointer; padding: 2px 8px; }
    button.wiki-wi-letter:hover:not(:disabled), button.wiki-wi-letter:focus-visible { border-color: var(--accent); }
    button.wiki-wi-letter:disabled { opacity: .55; cursor: default; }
    /* --accent-hover as .wiki-wi-btn.on: white on --accent measured 4.3:1 in Dark. */
    .wiki-wi-choice.on button.wiki-wi-letter { background: var(--accent-hover); border-color: var(--accent-hover); color: var(--on-accent); }
    .wiki-wi-choice.rec { border-color: var(--tone-good); }
    .wiki-wi-choice.on { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); background: var(--bg-inset); }
    .wiki-wi-letter {
      flex: none; min-width: 1.6em; text-align: center; font-weight: 700; padding: 0 4px; border-radius: 6px;
      background: var(--bg-inset); border: 1px solid var(--border-secondary);
    }
    .wiki-wi-choice-text { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; color: var(--text-secondary); }
    .wiki-wi-choice-text b { color: var(--text-primary); }
    .wiki-wi-rec { flex: none; font-size: 10.5px; padding: 1px 7px; border-radius: 999px; background: var(--tint-success); color: var(--tone-good); }
    .wiki-wi-why { margin: 0 0 8px; padding: 6px 10px; border-left: 3px solid var(--tone-good); border-radius: 0 8px 8px 0; background: var(--bg-inset); color: var(--text-secondary); overflow-wrap: anywhere; }
    .wiki-wi-why > b:first-child { color: var(--text-primary); }
    .wiki-wi-btn.small { font-size: 11.5px; padding: 2px 8px; }
    .wiki-wi-ev { margin: 0 0 8px; padding: 6px 10px; border-left: 3px solid var(--tone-good); border-radius: 0 8px 8px 0; background: var(--tint-success); color: var(--text-primary); }
    .wiki-wi-ev.warn { border-left-color: var(--tone-warn); background: var(--tint-warning); }
    .wiki-wi-quote { margin-top: 4px; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--text-secondary); }
    .wiki-wi-pre {
      white-space: pre-wrap; overflow-wrap: anywhere; margin: 4px 0 8px; padding: 8px 10px; font-size: 12px;
      background: var(--bg-inset); border: 1px solid var(--border-secondary); border-radius: 8px; color: var(--text-primary);
    }
    .wiki-wi-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 6px 0; }
    .wiki-wi-btn {
      font: inherit; font-size: 12.5px; padding: 4px 10px; border-radius: 6px; cursor: pointer;
      border: 1px solid var(--border-secondary); background: var(--bg-surface); color: var(--text-primary);
    }
    .wiki-wi-btn:hover:not(:disabled):not([aria-disabled="true"]), .wiki-wi-btn:focus-visible { border-color: var(--accent); }
    /* --accent-hover, not --accent: white on --accent measured 4.3:1 in Dark. */
    .wiki-wi-btn.primary, .wiki-wi-btn.on { background: var(--accent-hover); border-color: var(--accent-hover); color: var(--on-accent); }
    .wiki-wi-btn:disabled, .wiki-wi-btn[aria-disabled="true"] { opacity: .55; cursor: default; }
    .wiki-wi-note {
      display: block; width: 100%; box-sizing: border-box; font: inherit; font-size: 12.5px; padding: 6px 8px; margin: 4px 0;
      border: 1px solid var(--border-secondary); border-radius: 6px; background: var(--bg-surface); color: var(--text-primary);
    }
    .wiki-wi-msg { margin: 0 2px 6px; color: var(--tone-good); }
    .wiki-wi-msg.warn { color: var(--tone-warn); }
    /* The triage status line and its Details table (decision triage visibility PR 2). */
    .wiki-wi-tri {
      display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin: 0 0 8px; padding: 6px 10px;
      font-size: 12.5px; color: var(--text-secondary); background: var(--bg-inset); border-radius: 8px;
    }
    .wiki-wi-tri b { color: var(--text-primary); }
    .wiki-wi-tri-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--tone-good); }
    .wiki-wi-tri-dot.warn { background: var(--tone-warn); }
    .wiki-wi-tri-warn { color: var(--tone-warn); font-weight: 600; }
    .wiki-wi-tri-sp { flex: 1; }
    .wiki-wi-tri-stats { margin: -2px 0 10px; overflow-x: auto; font-size: 12px; }
    .wiki-wi-tri-stats table { border-collapse: collapse; width: 100%; }
    .wiki-wi-tri-stats :is(th, td) { text-align: left; padding: 3px 8px; border-bottom: 1px solid var(--border-primary); font-variant-numeric: tabular-nums; color: var(--text-primary); }
    .wiki-wi-tri-stats th { font-weight: 600; color: var(--text-soft); }
    .wiki-wm-efforts { list-style: none; margin: 0; padding: 0; }
    .wiki-wm-effort { padding: 6px 0; border-top: 1px solid var(--border-primary); font-size: 12.5px; min-width: 0; }
    .wiki-wm-efforts > .wiki-wm-effort:first-child { border-top: none; }
    .wiki-wm-effort-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
    .wiki-wm-effort-name { font-weight: 600; color: var(--text-primary); }
    /* The ring is the chip's own ink: a tint fill alone sits ~1.1:1 on the
       panel in dark (measured), so the shape vanished. */
    .wiki-wm-state {
      font-size: 10px; padding: 0 6px; border-radius: 999px; font-weight: 600;
      border: 1px solid color-mix(in srgb, currentColor 70%, transparent);
      background: var(--tint-neutral); color: var(--text-soft);
    }
    .wm-state-active { background: var(--tint-purple); color: var(--accent-light); }
    .wm-state-blocked { background: var(--tint-warning); color: var(--tone-warn); }
    .wm-state-shipped { background: var(--tint-success); color: var(--tone-good); }
    .wiki-wm-active { font-size: 11px; color: var(--text-soft); }
    .wiki-wm-partof { font-size: 11px; color: var(--text-soft); font-style: italic; }
    .wiki-wm-oneline { color: var(--text-secondary); margin-top: 2px; line-height: 1.5; overflow-wrap: anywhere; }
    .wiki-wm-pages { margin-top: 3px; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
    .wiki-wm-sep, .wiki-wm-more { color: var(--text-soft); }
    .wiki-wm-next { margin-top: 3px; color: var(--text-secondary); overflow-wrap: anywhere; }
    .wiki-wm-next-label { color: var(--text-soft); font-weight: 600; }
    .wiki-wm-coverage { font-size: 11px; color: var(--text-soft); margin-top: 10px; }
    /* The board (your-work board P3). Layout is CSS alone, so F and a resize need no repaint.
       Five 200 px tracks and four 10 px gaps need 1040 px: from there every column shows, so
       nothing is left to fold, and the head takes no pointer, focus or key. Behind @supports:
       without ::details-content the summary rule would make shut columns unopenable, so that
       browser keeps working folds. A browser without interactivity keeps a head that can be
       tabbed to and flipped unseen. */
    .wiki-wm-board { container-type: inline-size; container-name: wmboard; margin-top: 10px; }
    /* Waiting on you spans all the rows, so the rest flow beside it, and from three tracks
       (three 200 px tracks and two 10 px gaps need 620 px) Moving does too; at two it shares
       its track with the shut columns. An item crossing an fr track gives its extra height
       to that track alone, so a tall column stretches no auto row. The row gap is a margin
       because a gap would also space the empty rows. */
    .wiki-wm-cols {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr));
      grid-template-rows: repeat(4, auto) 1fr; column-gap: 10px; align-items: start; margin-bottom: -10px;
    }
    .wiki-wm-col { min-width: 0; margin-bottom: 10px; }
    .wiki-wm-col[data-wm-lane="you"] { grid-row: 1 / -1; }
    @container wmboard (min-width: 620px) { .wiki-wm-col[data-wm-lane="moving"] { grid-row: 1 / -1; } }
    .wiki-wm-col[data-wm-lane="you"] > summary, .wiki-wm-col[data-wm-lane="you"] > summary .wiki-wm-count { color: var(--accent-light); }
    @supports selector(::details-content) {
      @container wmboard (min-width: 1040px) {
        .wiki-wm-col::details-content { content-visibility: visible; }
        .wiki-wm-col > summary { display: flex; justify-content: space-between; cursor: default; pointer-events: none; interactivity: inert; }
      }
    }
    .wiki-wm-col-none { font-size: 12.5px; color: var(--text-soft); padding: 4px 2px; }
    .wiki-wm-col .wiki-wm-efforts > .wiki-wm-tile {
      border: 1px solid var(--border-primary); border-radius: 10px; padding: 8px 10px;
      background: var(--bg-inset); margin-bottom: 8px; overflow-wrap: anywhere;
    }
    .wiki-wm-col[data-wm-lane="you"] .wiki-wm-efforts > .wiki-wm-tile { border: 1.5px solid var(--accent); }
    .wiki-wm-tile .wiki-wm-effort-head { gap: 2px 6px; line-height: 1.3; }
    .wiki-wm-spark { display: block; width: 100%; height: 24px; margin: 5px 0 3px; }
    .wiki-wm-spark rect { fill: var(--accent-light); }
    .wiki-wm-spark rect.zero { fill: var(--text-dim); }
    @media (forced-colors: active) {
      .wiki-wm-spark rect { fill: CanvasText; }
      .wiki-wm-spark rect.zero { fill: GrayText; }
    }
    .wiki-wm-pills { display: flex; flex-wrap: wrap; gap: 4px; margin: 4px 0; }
    .wiki-wm-pill { font-size: 11.5px; line-height: 1.4; padding: 1px 7px; border-radius: 9px; background: var(--bg-surface); color: var(--text-soft); min-width: 0; }
    .wiki-wm-pill.warn { background: var(--tint-warning); color: var(--tone-warn); }
    .wiki-wm-pill.acc { background: var(--tint-purple); color: var(--accent-light); }
    .wiki-wm-kids { list-style: none; margin: 6px 0 0; padding: 6px 0 0; border-top: 1px dashed var(--border-primary); }
    /* Two lines: name and a fixed sparkline, then pills. The name takes one line, with the
       whole of it in its title. */
    .wiki-wm-kids > .wiki-wm-kid {
      display: grid; grid-template-columns: minmax(0, 1fr) 56px; column-gap: 6px; align-items: center;
      padding: 4px 0; border-top-color: var(--border-secondary); line-height: 1.3;
    }
    .wiki-wm-kids > .wiki-wm-kid:first-child { border-top: none; padding-top: 0; }
    .wiki-wm-kid .wiki-wm-effort-name { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .wiki-wm-kid .wiki-wm-spark { grid-column: 2; grid-row: 1; height: 12px; margin: 0; }
    /* 56 px over 28 days is 2 px a day, so a 0.8-unit bar covers no pixel fully at 1x. Half
       a unit with crisp edges is one whole pixel on and one off, wherever the row lands.
       Below 1x a crisp bar can miss every pixel centre and vanish, so it stays soft there. */
    @media (min-resolution: 1dppx) {
      .wiki-wm-kid .wiki-wm-spark { shape-rendering: crispEdges; }
      .wiki-wm-kid .wiki-wm-spark rect { width: 0.5px; }
    }
    .wiki-wm-kid .wiki-wm-pills { grid-column: 1 / -1; margin: 2px 0 0; }
    /* What you're following (themes map, theme map P2). */
    .wm-state-new, .wm-state-rising { background: var(--tint-purple); color: var(--accent-light); }
    .wiki-wm-need-count {
      font-size: 10px; padding: 1px 6px; border-radius: 999px; white-space: nowrap;
      background: var(--tint-warning); color: var(--tone-warn);
    }
    .wiki-wm-hubs { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; font-size: 11.5px; }
    .wiki-wm-hub { padding: 1px 7px; border-radius: 999px; background: var(--tint-neutral); min-width: 0; overflow-wrap: anywhere; }
    .wiki-wm-weeks { display: flex; align-items: flex-end; gap: 5px; height: 18px; margin: 6px 0 2px 2px; }
    .wiki-wm-weeks-earlier { align-self: center; margin-right: 3px; font-size: 11px; color: var(--text-soft); white-space: nowrap; }
    .wiki-wm-slot { display: flex; align-items: flex-end; width: 10px; height: 100%; }
    /* A framed slot: the running week (dashed) or a partial week (dotted), 1px
       off the bar in a text token, so a full bar (the bar's own colour) never
       swallows its frame. The gap and margin leave the frame room. */
    .wiki-wm-slot.current { outline: 1px dashed var(--text-primary); outline-offset: 1px; }
    .wiki-wm-slot.partial { outline: 1px dotted var(--text-soft); outline-offset: 1px; }
    .wiki-wm-week { width: 100%; min-height: 2px; border-radius: 2px 2px 0 0; background: var(--accent-light); }
    .wiki-wm-week.lvl-0 { height: 2px; background: var(--border-secondary); }
    .wiki-wm-week.lvl-1 { height: 25%; } .wiki-wm-week.lvl-2 { height: 50%; }
    .wiki-wm-week.lvl-3 { height: 75%; } .wiki-wm-week.lvl-4 { height: 100%; }
    .wiki-wm-conns { list-style: none; margin: 0; padding: 0; font-size: 12.5px; }
    .wiki-wm-conn { padding: 3px 0; line-height: 1.5; overflow-wrap: anywhere; }
    .wiki-wm-conn-arrow { color: var(--text-soft); }
    .wiki-wm-conn-why { color: var(--text-secondary); }
    .wiki-wm-life { margin-top: 12px; }
    .wiki-wm-warnings { margin: 4px 0 0 18px; padding: 0; font-size: 11.5px; color: var(--tone-warn); }
    /* A linked effort name reads as a link at rest (WCAG 1.4.1), as .wiki-wm-link does. */
    a.wiki-wm-effort-name {
      color: var(--accent-light); text-decoration: underline; text-underline-offset: 2px;
      text-decoration-color: color-mix(in srgb, var(--accent-light) 45%, transparent);
    }
    a.wiki-wm-effort-name:hover, a.wiki-wm-effort-name:focus-visible { text-decoration-color: currentColor; }

    /* AREAS (plan muninn-fag-wiki-areas, P4): an areas wiki's rail section
       (cards like the work-thread cards, then «Whole wiki») and the ?area=
       pane's three columns. Text uses --text-primary/-secondary/-soft and
       --accent-light, as the effort page does. */
    .wiki-areas-sec { flex-wrap: wrap; row-gap: 4px; }
    .wiki-area-controls { display: inline-flex; flex-wrap: wrap; gap: 3px; margin-left: auto; text-transform: none; letter-spacing: 0; }
    .wiki-area-chip {
      font: inherit; font-size: 10.5px; line-height: 16px; padding: 0 6px; cursor: pointer;
      border: 1px solid var(--border-secondary); border-radius: 999px; background: none; color: var(--text-secondary);
    }
    .wiki-area-chip:hover { border-color: var(--accent); color: var(--text-primary); }
    .wiki-area-chip.on { background: color-mix(in srgb, var(--accent) 18%, transparent); border-color: var(--accent); color: var(--accent-light); }
    .wiki-areas-asof { padding: 0 10px 4px; font-size: 10.5px; color: var(--text-soft); }
    .wiki-areas-note { margin: 2px 10px 8px; font-size: 11.5px; color: var(--text-secondary); }
    .wiki-areas-note.warn { color: var(--tone-warn); }
    .wiki-areas-cards { display: flex; flex-direction: column; gap: 6px; padding: 0 8px 4px; }
    .wiki-area-card {
      display: block; padding: 6px 9px; border: 1px solid var(--border-secondary); border-radius: 8px;
      color: var(--text-secondary); text-decoration: none; font-size: 11px; line-height: 1.4; min-width: 0;
    }
    a.wiki-area-card:hover { border-color: var(--text-dim); }
    .wiki-area-card.sel { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, var(--bg-panel)); }
    .wiki-area-card.whole { margin: 0 8px 6px; }
    .wiki-area-head { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
    .wiki-area-name { flex: 1 1 0; min-width: 0; font-size: 12.5px; font-weight: 600; color: var(--text-primary); overflow-wrap: anywhere; }
    .wiki-area-age { flex-shrink: 0; padding: 0 5px; border: 1px solid var(--border-secondary); border-radius: 999px; font-size: 10px; line-height: 13px; color: var(--text-secondary); }
    .wiki-area-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 6px; margin-top: 1px; color: var(--text-secondary); }
    .wiki-area-row { display: flex; align-items: baseline; gap: 6px; margin-top: 2px; min-width: 0; }
    .wiki-area-row-text { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-secondary); }
    .wiki-area-row-text.muted, .wiki-area-muted { color: var(--text-soft); }
    .wiki-area-n { flex-shrink: 0; font-variant-numeric: tabular-nums; color: var(--text-soft); }
    .wiki-area-people { display: inline-flex; align-items: center; gap: 2px; }
    .wiki-area-av {
      display: inline-grid; place-items: center; box-sizing: border-box; width: 20px; height: 20px; border-radius: 50%;
      font-size: 10px; font-weight: 700; letter-spacing: 0; background: var(--tint-neutral); color: var(--text-secondary);
      border: 1px solid color-mix(in srgb, currentColor 70%, transparent);
    }
    .wiki-area-av.me { box-shadow: 0 0 0 1.5px var(--accent); color: var(--accent-light); }
    .wiki-area-av-more { font-size: 10px; color: var(--text-soft); margin-left: 2px; }
    .wiki-area-bar { display: flex; height: 4px; margin: 2px 0 3px; border-radius: 2px; overflow: hidden; background: var(--tint-neutral); }
    .wiki-area-bar > i { display: block; height: 100%; }
    .wiki-area-bar > i.done { background: var(--status-success); }
    /* In flight amber, open blue: the /plans board's in-flight and proposed. */
    .wiki-area-bar > i.work { background: var(--status-warning); }
    .wiki-area-bar > i.open { background: var(--status-info); }
    .wiki-area-page { max-width: 1240px; }
    .wiki-area-lead { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin: 2px 0; font-size: 13px; color: var(--text-secondary); }
    .wiki-area-lead .wiki-area-av { width: 24px; height: 24px; font-size: 11px; }
    .wiki-area-asof { margin: 0 0 8px; font-size: 12px; color: var(--text-soft); }
    .wiki-area-page .wiki-area-controls { margin-left: 0; }
    .wiki-area-page .wiki-area-chip { font-size: 11.5px; line-height: 20px; padding: 0 9px; }
    .wiki-area-cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 14px; margin-top: 14px; }
    .wiki-area-col { min-width: 0; border: 1px solid var(--border-primary); border-radius: 10px; padding: 10px 12px; background: var(--bg-panel); }
    .wiki-area-col h2 { margin: 0 0 8px; font-size: 12px; letter-spacing: .06em; text-transform: uppercase; color: var(--text-soft); font-weight: 600; }
    .wiki-area-col h3 { margin: 14px 0 6px; font-size: 12px; color: var(--text-soft); font-weight: 600; }
    .wiki-area-h-date { text-transform: none; letter-spacing: 0; font-weight: 400; }
    .wiki-area-line { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 3px 0; font-size: 12.5px; line-height: 1.45; color: var(--text-primary); border-top: 1px solid var(--border-primary); min-width: 0; }
    .wiki-area-line > span:first-child { min-width: 0; overflow-wrap: anywhere; }
    .wiki-area-via { flex-shrink: 0; font-size: 11px; color: var(--text-soft); text-align: right; max-width: 45%; }
    .wiki-area-pages { margin: 0; font-size: 12.5px; line-height: 1.7; overflow-wrap: anywhere; }
    .wiki-area-empty, .wiki-area-sub { margin: 6px 0; font-size: 12px; color: var(--text-soft); }
    .wiki-area-effort { padding: 7px 9px; margin-bottom: 6px; border: 1px solid var(--border-secondary); border-radius: 8px; font-size: 12.5px; }
    .wiki-area-effort .wiki-area-head { flex-wrap: wrap; }
    .wiki-area-effort-link { font-weight: 600; color: var(--accent-light); text-decoration: none; }
    .wiki-area-effort-link:hover { text-decoration: underline; }
    .wiki-area-effort-text { font-weight: 600; color: var(--text-primary); }
    .wiki-area-oneline { margin-top: 3px; color: var(--text-secondary); line-height: 1.45; }
    .wiki-area-epic { margin-bottom: 4px; }
    .wiki-area-epic > summary { position: relative; padding-left: 14px; cursor: pointer; list-style: none; }
    .wiki-area-epic > summary::-webkit-details-marker { display: none; }
    /* Alt text '' keeps the glyph out of the summary's accessible name; the
       first declaration is the fallback where that syntax is unsupported. */
    .wiki-area-epic > summary::before { content: "▸"; content: "▸" / ""; position: absolute; left: 0; top: 3px; font-size: 11px; color: var(--text-soft); }
    .wiki-area-epic[open] > summary::before { content: "▾"; content: "▾" / ""; }
    .wiki-area-epic-page { padding: 2px 0 4px 10px; font-size: 12px; }
    .wiki-area-epic > summary .wiki-area-line { border-top: 0; }
    .wiki-area-epic[open] > summary { margin-bottom: 4px; }
    .wiki-area-line.issue { display: block; font-size: 12px; }
    .wiki-area-line.issue > .wiki-area-via { display: block; max-width: none; text-align: left; }
    .wiki-area-epic .wiki-area-line.issue { padding-left: 10px; }
    .wiki-area-key { font-family: ui-monospace, Menlo, monospace; font-size: 11.5px; color: var(--text-secondary); }
    a.wiki-area-key { color: var(--accent-light); }
    .wiki-area-list { margin: 6px 0; padding-left: 18px; }
    /* P4b: «All areas» (rail entry and the home's table), an effort's fag pages, Jira links. */
    .wiki-area-card.all .wiki-area-name { font-weight: 600; }
    .wiki-areas-overview { margin: 4px 0 18px; }
    .wiki-areas-ov-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
    .wiki-areas-ov-head h2 { margin: 0; font-size: 15px; font-weight: 600; color: var(--text-primary); }
    .wiki-areas-ov-head .wiki-area-controls { margin-left: 0; }
    /* Positioned, so the table's hidden words for a screen reader scroll with it: they made the whole page wider on a phone. */
    .wiki-areas-ov-scroll { overflow-x: auto; position: relative; }
    .wiki-areas-ov { width: 100%; border-collapse: collapse; font-size: 12.5px; color: var(--text-primary); }
    .wiki-areas-ov th, .wiki-areas-ov td { padding: 5px 8px; border-top: 1px solid var(--border-primary); text-align: left; white-space: nowrap; }
    .wiki-areas-ov thead th { border-top: 0; font-size: 11px; font-weight: 600; color: var(--text-soft); }
    .wiki-areas-ov tbody th { font-weight: 600; }
    .wiki-areas-ov tbody th a { color: var(--accent-light); text-decoration: none; }
    .wiki-areas-ov tbody th a:hover { text-decoration: underline; }
    .wiki-areas-ov td.n { text-align: right; font-variant-numeric: tabular-nums; }
    /* Every column after the area name is a number: its head sits over the digits. */
    .wiki-areas-ov thead th + th { text-align: right; }
    .wiki-areas-ov-note { margin: 6px 0 0; font-size: 11.5px; color: var(--text-soft); }
    .wiki-areas-ov td.dash, .wiki-areas-ov-none th { color: var(--text-soft); font-weight: 400; }
    .wiki-areas-ov-people { display: inline-flex; align-items: center; gap: 6px; }
    .wiki-area-effpages { margin-top: 4px; font-size: 12px; }
    .wiki-area-effpages > summary { cursor: pointer; color: var(--text-secondary); }
    .wiki-area-effpage-list { list-style: none; margin: 2px 0 0; padding: 0; }
    .wiki-area-effpage-list .wiki-area-line { font-size: 12px; }
    .wiki-area-viakind { color: var(--text-soft); }
    .wiki-area-stub { font-size: 11px; }
    .wiki-area-person { color: var(--text-primary); }
    /* P5: a fag page's line in the status line, the twins' row (D9): effort
       chips, then the «I arbeid» toggle. Its list follows «Om siden» in the
       DOM, a full-width row below every control: opening it moves none of them. */
    .wiki-sl-areas { display: contents; }
    .wiki-sl-effort {
      display: inline-flex; align-items: baseline; gap: 5px; min-width: 0; max-width: 100%;
      padding: 2px 9px; border-radius: 999px; border: 1px solid var(--border-secondary); color: var(--text-secondary);
    }
    .wiki-sl-effort > span[aria-hidden] { color: var(--text-soft); }
    .wiki-sl-effort .wiki-area-effort-link, .wiki-sl-effort .wiki-area-effort-text { font-weight: 500; min-width: 0; overflow-wrap: anywhere; }
    .wiki-sl-effort-more { color: var(--text-soft); }
    .wiki-sl-work {
      cursor: pointer; padding: 2px 9px; border-radius: 999px; white-space: nowrap; background: transparent; font: inherit;
      color: var(--text-primary); border: 1px solid color-mix(in srgb, var(--status-warning) 55%, transparent);
    }
    .wiki-sl-work:hover, .wiki-sl-work:focus-visible, .wiki-sl-work[aria-expanded="true"] { background: var(--tint-neutral); }
    .wiki-sl-work-n { color: var(--text-secondary); }
    .wiki-sl-work-list { flex: 1 0 100%; min-width: 0; }
    .wiki-sl-work-list[hidden] { display: none; }
    .wiki-sl-work-list > * { max-width: 72ch; }
    /* Effort page (?effort=, work map P3). Text uses --text-primary/-secondary/
       -soft, --accent-light and the --tone-* inks, which clear 4.5:1 in every
       palette (e2e/wiki-effort-page.spec.ts measures each). */
    .wiki-effort { max-width: 860px; }
    .wiki-ef-crumbs { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; font-size: 12.5px; margin-bottom: 8px; color: var(--text-soft); }
    .wiki-ef-crumbs .wiki-bc-wiki, .wiki-ef-crumb { color: var(--accent-light); text-decoration: none; }
    .wiki-ef-crumbs .wiki-bc-wiki:hover, .wiki-ef-crumb:hover { text-decoration: underline; }
    .wiki-ef-sep { color: var(--text-soft); }
    .wiki-ef-crumb-theme { color: var(--text-secondary); }
    .wiki-ef-metarow { gap: 10px; }
    .wiki-ef-meta { font-size: 12px; color: var(--text-soft); }
    .wiki-ef-tldr {
      margin: 0 0 18px; padding: 10px 14px; border-radius: 10px; background: var(--bg-surface);
      border: 1px solid var(--border-secondary); border-top: 3px solid var(--accent);
    }
    .wiki-ef-tldr-label {
      font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase;
      color: var(--accent-light); margin-bottom: 4px;
    }
    .wiki-ef-proposal { margin: 2px 0 8px; font-size: 13px; line-height: 1.5; color: var(--text-soft); overflow-wrap: anywhere; }
    .wiki-ef-proposal-name { color: var(--text-primary); font-weight: 600; }
    .wiki-ef-proposal-acts { white-space: nowrap; }
    .wiki-ef-proposal-btn { font: inherit; font-size: 12px; padding: 1px 8px; border: 1px solid var(--border-primary); border-radius: 4px; background: transparent; color: var(--text-soft); }
    .wiki-ef-proposal-btn:disabled { cursor: not-allowed; }
    .wiki-ef-oneline, .wiki-ef-next { margin: 4px 0 0; font-size: 14px; line-height: 1.55; color: var(--text-primary); overflow-wrap: anywhere; }
    .wiki-ef-next-label { font-weight: 600; color: var(--text-secondary); }
    .wiki-ef-section { margin: 0 0 20px; }
    .wiki-ef-h { font-size: 12px; font-weight: 600; letter-spacing: 0.4px; text-transform: uppercase; color: var(--text-soft); margin: 0 0 8px; }
    .wiki-ef-count { color: var(--text-soft); font-weight: 400; }
    .wiki-ef-needs, .wiki-ef-subs, .wiki-ef-pages, .wiki-ef-conns { list-style: none; margin: 0; padding: 0; }
    .wiki-ef-need {
      background: var(--bg-inset); border: 1px solid var(--border-secondary);
      border-radius: 8px; padding: 8px 10px; font-size: 13px; margin-bottom: 8px;
    }
    .wiki-ef-need-head { display: flex; align-items: baseline; gap: 6px; }
    .wiki-ef-need-title { color: var(--text-primary); font-weight: 600; overflow-wrap: anywhere; }
    .wiki-ef-kind {
      font-size: 10px; padding: 1px 6px; border-radius: 999px; white-space: nowrap;
      background: var(--tint-neutral); color: var(--text-soft);
    }
    .wiki-ef-need-why { color: var(--text-secondary); margin-top: 4px; line-height: 1.5; overflow-wrap: anywhere; }
    .wiki-ef-need-action { color: var(--text-primary); margin-top: 4px; line-height: 1.5; overflow-wrap: anywhere; }
    .wiki-ef-note { font-size: 12px; color: var(--text-soft); }
    .wiki-ef-sub, .wiki-ef-page, .wiki-ef-conn { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; padding: 4px 0; font-size: 13px; min-width: 0; }
    .wiki-ef-page { padding-left: calc(var(--ef-depth, 0) * 18px); border-top: 1px solid var(--border-primary); }
    .wiki-ef-pages > .wiki-ef-page:first-child { border-top: none; }
    .wiki-ef-branch { color: var(--text-soft); }
    .wiki-ef-plink, .wiki-ef-elink {
      color: var(--accent-light); text-decoration: underline; text-underline-offset: 2px; overflow-wrap: anywhere;
      text-decoration-color: color-mix(in srgb, var(--accent-light) 45%, transparent);
    }
    .wiki-ef-plink:hover, .wiki-ef-elink:hover { text-decoration-color: currentColor; }
    /* The shared pill's neutral ink (--text-muted) measured 4.26:1 in Light. */
    .wiki-ef-page .wiki-status:not(.plan-shipped):not(.plan-in-flight):not(.plan-blocked) { color: var(--text-soft); }
    .wiki-ef-role {
      font-size: 10.5px; padding: 1px 7px; border-radius: 999px; white-space: nowrap;
      background: var(--tint-neutral); color: var(--text-soft);
    }
    /* Cells share the article width (8–18 px each), so the strip fits from a
       phone up; below that it scrolls, and the bottom padding holds the
       session dots, which overflow-x: auto would otherwise clip. */
    .wiki-ef-strip { display: flex; gap: 10px; align-items: flex-end; overflow-x: auto; padding-bottom: 10px; }
    .wiki-ef-strip:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .wiki-ef-run { display: flex; flex-direction: column; gap: 4px; flex: var(--ef-cells, 1) 1 0; min-width: min-content; max-width: calc(var(--ef-cells, 1) * 21px); }
    .wiki-ef-run-label { font-size: 11px; color: var(--text-soft); overflow-wrap: anywhere; }
    .wiki-ef-cells { display: flex; gap: 3px; }
    .wiki-ef-day {
      position: relative; flex: 1 1 0; min-width: 8px; max-width: 18px; height: 22px; border-radius: 3px;
      background: var(--bg-inset); border: 1px solid var(--border-secondary);
    }
    .wiki-ef-day.lvl-1 { background: color-mix(in srgb, var(--accent) 30%, var(--bg-inset)); }
    .wiki-ef-day.lvl-2 { background: color-mix(in srgb, var(--accent) 50%, var(--bg-inset)); }
    .wiki-ef-day.lvl-3 { background: color-mix(in srgb, var(--accent) 72%, var(--bg-inset)); }
    .wiki-ef-day.lvl-4 { background: var(--accent); }
    .wiki-ef-run.old .wiki-ef-day { border-style: dashed; }
    .wiki-ef-sess {
      position: absolute; left: 50%; bottom: -8px; width: 5px; height: 5px; margin-left: -2.5px;
      border-radius: 50%; background: var(--tone-good);
    }
    .wiki-ef-strip-foot { display: flex; justify-content: space-between; gap: 10px; margin-top: 12px; font-size: 11px; color: var(--text-soft); flex-wrap: wrap; }
    .wiki-ef-strip-sum { color: var(--text-secondary); }
    .wiki-ef-legend { font-size: 11.5px; color: var(--text-soft); margin-top: 4px; }
    .wiki-ef-why { font-size: 13.5px; line-height: 1.6; color: var(--text-secondary); margin: 0; overflow-wrap: anywhere; }
    .wiki-ef-foot { font-size: 11px; color: var(--text-soft); margin-top: 8px; }
    .wiki-ef-gone, .wiki-ef-gone-match, .wiki-ef-gone-home { font-size: 14px; color: var(--text-primary); margin: 0 0 10px; }
    .wiki-ef-status { font-size: 13.5px; color: var(--text-secondary); margin: 0 0 10px; }
    .wiki-ef-status.warn { color: var(--tone-warn); }
    .wiki-ef-retry {
      background: transparent; border: 1px solid var(--border-secondary); border-radius: 6px;
      color: var(--text-soft); font-size: 12px; padding: 3px 9px; cursor: pointer; font-family: inherit;
    }
    .wiki-ef-retry:hover, .wiki-ef-retry:focus-visible { color: var(--accent-light); border-color: var(--accent); }
    .wiki-ef-conn-title { font-size: 11px; font-weight: 600; letter-spacing: 0.4px; text-transform: uppercase; color: var(--text-soft); padding: 4px 8px; }
    .wiki-ef-conns { padding: 0 8px; }
    .wiki-ef-conn { font-size: 12.5px; }
    .wiki-ef-conn-why { flex-basis: 100%; font-size: 12px; line-height: 1.5; color: var(--text-secondary); overflow-wrap: anywhere; }
    .wiki-ef-conn-gone { color: var(--text-secondary); }
    .wiki-ef-conn-empty { font-size: 12px; color: var(--text-soft); padding: 4px 8px; }
    /* Theme page (themes map P3): the card's weekly strip, taller and over every
       stored week (at most 26); the padding leaves the slot frames room. */
    .wiki-ef-weekly .wiki-wm-weeks { height: 44px; gap: 6px; overflow-x: auto; padding: 3px; margin: 0; }
    .wiki-ef-weekly .wiki-wm-slot { flex: 0 0 16px; width: 16px; }
    /* The box is the strip's width; the footer adds none (inline-size containment),
       its padding matches the strip's, and a footer too narrow for both labels
       puts the newest on a second row, right-aligned under the last bar. */
    .wiki-ef-weekbox { width: max-content; max-width: 100%; }
    .wiki-ef-week-foot { display: grid; grid-template-columns: minmax(0, 1fr); container-type: inline-size; padding: 0 3px; }
    .wiki-ef-week-foot > span { grid-area: 1 / 1; white-space: nowrap; }
    .wiki-ef-week-first { justify-self: start; }
    .wiki-ef-week-last { justify-self: end; }
    @container (max-width: 120px) { .wiki-ef-week-foot > .wiki-ef-week-last { grid-row: 2; } }
    .wiki-ef-hubs { margin-top: 0; font-size: 12.5px; }

    /* Index coverage card (start view) */
    .wiki-index-card {
      background: var(--bg-surface);
      border: 1px solid var(--border-primary);
      border-radius: 10px;
      padding: 12px 16px;
      margin: 6px 0 6px;
    }
    .wiki-ix-head { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
    .wiki-ix-title { font-size: 13.5px; font-weight: 600; color: var(--text-primary); }
    .wiki-ix-refresh {
      background: transparent;
      border: 1px solid var(--border-secondary);
      border-radius: 6px;
      color: var(--text-muted);
      font-size: 13px;
      line-height: 1;
      padding: 4px 8px;
      cursor: pointer;
      font-family: inherit;
    }
    .wiki-ix-refresh:hover { color: var(--accent-light); border-color: var(--accent); }
    .wiki-ix-reindex {
      margin-left: auto;
      background: transparent;
      border: 1px solid var(--border-secondary);
      border-radius: 6px;
      color: var(--text-muted);
      font-size: 12px;
      line-height: 1;
      padding: 4px 8px;
      cursor: pointer;
      font-family: inherit;
    }
    .wiki-ix-reindex:hover:not(:disabled) { color: var(--accent-light); border-color: var(--accent); }
    .wiki-ix-reindex:disabled { opacity: 0.55; cursor: default; }
    .wiki-ix-reindex-status:not(:empty) { margin: 6px 0 2px; }
    .wiki-ix-reindex-msg { font-size: 12px; color: var(--text-muted); }
    .wiki-ix-reindex-list { display: flex; flex-direction: column; gap: 3px; }
    .wiki-ix-reindex-row { display: flex; align-items: center; gap: 8px; font-size: 12px; }
    .wiki-ix-reindex-row code { font-size: 11.5px; background: var(--bg-inset); padding: 1px 5px; border-radius: 4px; color: var(--text-secondary); }
    .wiki-ix-reindex-row.running span { color: var(--accent-light); }
    .wiki-ix-reindex-row.ok span { color: var(--status-success); }
    .wiki-ix-reindex-row.error span { color: var(--status-error); }
    .wiki-ix-reindex-row.warn span { color: var(--status-warning); }
    .wiki-ix-summary { font-size: 13px; line-height: 1.6; color: var(--text-secondary); }
    .wiki-ix-summary b { color: var(--text-primary); }
    /* "uncommitted changes: N" badge — amber by default, red once the oldest
       dirty file is > 24h old (the daily sweeper should have caught it). */
    .wiki-ix-dirty { font-weight: 600; color: var(--status-warning); }
    .wiki-ix-dirty.stale { color: var(--status-error); }
    .wiki-ix-details { margin-top: 6px; }
    .wiki-ix-details summary { font-size: 12px; color: var(--text-muted); cursor: pointer; padding: 2px 0; }
    .wiki-ix-details summary:hover { color: var(--accent-light); }
    .wiki-ix-details[open] summary { color: var(--text-secondary); }
    .wiki-ix-list { margin: 4px 0 4px 18px; max-height: 200px; overflow-y: auto; }
    .wiki-ix-list li { font-size: 12px; color: var(--text-muted); margin: 2px 0; }
    .wiki-ix-list code { font-size: 11.5px; background: var(--bg-inset); padding: 1px 5px; border-radius: 4px; }
    .wiki-ix-link { color: var(--accent-light); cursor: pointer; text-decoration: none; border-bottom: 1px solid color-mix(in srgb, var(--accent) 40%, transparent); }
    .wiki-ix-link:hover { color: var(--accent); }
    .wiki-ix-unavailable { font-size: 12px; color: var(--text-dim); }

    /* ── Right: Connections | Ask tabbed pane ──────────── */
    .wiki-conn-head { padding: 12px 14px; border-bottom: 1px solid var(--border-primary); font-size: 12px; font-weight: 600; letter-spacing: 0.5px; text-transform: uppercase; color: var(--text-muted); }
    .wiki-conn-tabs { display: flex; border-bottom: 1px solid var(--border-primary); flex-shrink: 0; }
    /* Icon tabs: four words no longer fit a narrow pane. The active one keeps
       the accent underline and gets an accent wash so it reads at a glance. */
    .wiki-conn-tab {
      flex: 0 0 auto;
      display: inline-flex; align-items: center; gap: 4px;
      margin: 4px 0 0 4px;
      padding: 6px 10px;
      font-size: 11px;
      font-weight: 600;
      color: var(--text-muted);
      background: none;
      border: none;
      border-radius: 6px 6px 0 0;
      border-bottom: 2px solid transparent;
      cursor: pointer;
      font-family: inherit;
    }
    .wiki-conn-tab[hidden] { display: none; }
    .wiki-conn-tab svg { width: 16px; height: 16px; stroke: currentColor; fill: none; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    .wiki-conn-tab:hover { color: var(--text-primary); background: var(--bg-surface); }
    .wiki-conn-tab.active { color: var(--accent); border-bottom-color: var(--accent); background: color-mix(in srgb, var(--accent) 14%, transparent); }
    .wiki-conn-tabs .wiki-conn-tools { margin-left: auto; }
    .wiki-conn-body { flex: 1; overflow-y: auto; padding: 10px; }

    /* Ask tab — owns the full rail when active (no 48% clamp; the tab owns the
       height). The controls live here; the answer renders in the article pane.
       Connections/Similar render in .wiki-conn-body on the other tab. */
    .wiki-ask-body {
      display: flex;
      flex-direction: column;
      flex: 1;
      overflow-y: auto;
      padding: 12px 12px 10px;
    }
    .wiki-ask-hint { font-size: 12px; color: var(--text-dim); padding: 6px 4px; line-height: 1.5; }
    .wiki-ask-bot { font-size: 11px; color: var(--text-dim); padding: 0 4px 6px; line-height: 1.5; }
    .wiki-ask-bot code { font-size: 10px; background: var(--bg-hover); padding: 1px 4px; border-radius: 4px; }
    /* Session history — one clickable line per asked question, newest first. */
    .wiki-ask-history { display: flex; flex-direction: column; gap: 2px; margin-top: 8px; }
    .wiki-ask-hist-head { display: flex; align-items: center; justify-content: space-between; font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.4px; color: var(--text-faint); margin: 4px 4px 4px; }
    .wiki-ask-hist-clear { cursor: pointer; color: var(--text-dim); font-weight: 600; padding: 1px 4px; border-radius: 4px; }
    .wiki-ask-hist-clear:hover { color: var(--status-error); background: var(--bg-hover); }
    .wiki-ask-hist-item {
      font-size: 12.5px; color: var(--text-secondary); line-height: 1.4;
      padding: 6px 9px; border-radius: 6px; cursor: pointer;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .wiki-ask-hist-item::before { content: '› '; color: var(--accent); font-weight: 700; }
    .wiki-ask-hist-item:hover { background: var(--bg-surface); color: var(--text-primary); }
    .wiki-ask-status { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--text-dim); margin: 6px 4px; }
    .wiki-ask-status .spinner { width: 12px; height: 12px; border: 2px solid var(--border-secondary); border-top-color: var(--accent); border-radius: 50%; animation: wikiAskSpin 0.7s linear infinite; }
    @keyframes wikiAskSpin { to { transform: rotate(360deg); } }
    .wiki-ask-status.done .spinner { display: none; }
    .wiki-ask-status.error { color: var(--status-error); }
    /* Answer rendered in the article pane — reuses .wiki-article typography. */
    .wiki-ask-article { margin-top: 4px; }
    .wiki-ask-cite {
      display: inline-block; cursor: pointer; color: var(--accent-light);
      font-size: 0.78em; font-weight: 600; vertical-align: super; line-height: 0; padding: 0 1px;
    }
    .wiki-ask-cite:hover { text-decoration: underline; }
    .wiki-ask-sources { margin-top: 10px; display: flex; flex-direction: column; gap: 4px; }
    .wiki-ask-src-head { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.4px; color: var(--text-faint); margin-bottom: 2px; }
    .wiki-ask-src {
      display: flex; align-items: center; gap: 7px;
      padding: 5px 8px; border-radius: 6px;
      background: var(--bg-surface); border: 1px solid var(--border-primary);
    }
    .wiki-ask-src.linked { cursor: pointer; }
    .wiki-ask-src.linked:hover { border-color: var(--accent); }
    .wiki-ask-src.uncited { opacity: 0.55; }
    .wiki-ask-src-num { flex-shrink: 0; width: 18px; height: 18px; display: flex; align-items: center; justify-content: center; border-radius: 5px; background: var(--bg-inset); color: var(--text-secondary); font-size: 10px; font-weight: 700; }
    .wiki-ask-src-badge { flex-shrink: 0; font-size: 9.5px; font-weight: 700; text-transform: uppercase; padding: 1px 6px; border-radius: 4px; background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--accent-light); }
    .wiki-ask-src-title { flex: 1; font-size: 12px; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .wiki-ask-src-page { flex-shrink: 0; font-size: 10px; color: var(--accent-light); }
    /* Follow-up bar under the answer (in the article pane). */
    .wiki-followup { display: flex; gap: 8px; margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--border-primary); }
    .wiki-followup-input {
      flex: 1; padding: 9px 12px; border-radius: 8px;
      border: 1px solid var(--border-secondary); background: var(--bg-inset);
      color: var(--text-primary); font-size: 13px; font-family: inherit; line-height: 1.4;
    }
    .wiki-followup-input:focus { outline: none; border-color: var(--accent); }
    .wiki-followup-input:disabled { opacity: 0.6; }
    .wiki-followup-btn {
      padding: 0 16px; border-radius: 8px; border: none;
      background: var(--accent); color: var(--on-accent); font-size: 13px; font-weight: 600;
      cursor: pointer; white-space: nowrap;
    }
    .wiki-followup-btn:hover { opacity: 0.9; }
    .wiki-followup-btn:disabled { opacity: 0.5; cursor: default; }
    /* "Remember this" bar under the follow-up bar. */
    .wiki-remember { display: flex; align-items: center; gap: 10px; margin-top: 10px; }
    .wiki-remember-btn {
      padding: 6px 12px; border-radius: 8px;
      border: 1px solid var(--border-secondary); background: var(--bg-inset);
      color: var(--text-primary); font-size: 12px; font-weight: 600;
      cursor: pointer; white-space: nowrap;
    }
    .wiki-remember-btn:hover { border-color: var(--accent); }
    .wiki-remember-btn:disabled { opacity: 0.5; cursor: default; }
    .wiki-remember-msg { font-size: 12px; color: var(--text-secondary); }
    .wiki-remember-msg.error { color: var(--status-error); }
    .wiki-remember-done { font-size: 12px; color: var(--accent-light); font-weight: 600; }
    /* "Continue in chat →" bar — escalates an Ask turn into a real chat thread. */
    .wiki-chatesc { display: flex; align-items: center; gap: 10px; margin-top: 10px; }
    /* The wrapper is always rendered so the stream's done handler can fill it in place; an
       uncommitted (or fact-check) turn renders no inner markup and the row
       collapses instead of leaving a phantom gap — same rule as .wiki-fc-integrate. */
    .wiki-chatesc:empty { display: none; margin: 0; }
    .wiki-chatesc-btn {
      padding: 6px 12px; border-radius: 8px;
      border: 1px solid var(--border-secondary); background: var(--bg-inset);
      color: var(--text-primary); font-size: 12px; font-weight: 600;
      cursor: pointer; white-space: nowrap;
    }
    .wiki-chatesc-btn:hover { border-color: var(--accent); }
    .wiki-chatesc-btn:disabled { opacity: 0.5; cursor: default; }
    /* Decline hook — the wiki had nothing (or nothing solid), so the chat escalation
       is the primary next step rather than an optional extra: a filled button
       instead of the ordinary bar's quiet inset one.
       The fill is --accent-HOVER, not --accent: white on the dark theme's #6c63ff is
       4.32:1 at 12px/600, under AA's 4.5. The darker token measures 5.65:1 (dark) and
       6.46:1 (light), and the brightness hover still holds 5.0:1 — so the treatment
       stays as loud as it was and passes in BOTH themes. --accent keeps the border,
       which reads as a lighter rim rather than losing the edge. */
    .wiki-chatesc-decline {
      border-color: var(--accent); background: var(--accent-hover); color: var(--on-accent);
    }
    .wiki-chatesc-decline:hover { filter: brightness(1.08); }
    .wiki-chatesc-gear {
      padding: 6px 8px; border-radius: 8px; cursor: pointer; font-size: 12px;
      border: 1px solid var(--border-secondary); background: var(--bg-inset);
      color: var(--text-secondary); margin-left: -6px;
    }
    .wiki-chatesc-gear:hover { border-color: var(--accent); color: var(--text-primary); }
    .wiki-chatesc-gear:disabled { opacity: 0.5; cursor: default; }
    .wiki-chatesc-msg { font-size: 12px; color: var(--text-secondary); }
    .wiki-chatesc-msg.error { color: var(--status-error); }
    .wiki-chatesc-done {
      font-size: 12px; color: var(--accent-light); font-weight: 600; text-decoration: none;
    }
    .wiki-chatesc-done:hover { text-decoration: underline; }
    .wiki-fc-append { display: flex; align-items: center; gap: 10px; margin-top: 10px; }
    .wiki-fc-append-btn {
      padding: 6px 12px; border-radius: 8px;
      border: 1px solid var(--border-secondary); background: var(--bg-inset);
      color: var(--text-primary); font-size: 12px; font-weight: 600;
      cursor: pointer; white-space: nowrap;
    }
    .wiki-fc-append-btn:hover { border-color: var(--accent); }
    .wiki-fc-append-btn:disabled { opacity: 0.5; cursor: default; }
    .wiki-fc-append-msg { font-size: 12px; color: var(--text-secondary); }
    .wiki-fc-append-msg.error { color: var(--status-error); }
    .wiki-fc-append-done { font-size: 12px; color: var(--accent-light); font-weight: 600; }
    /* "✎ Integrate into article" — the second fact-check write action (v4).
       Bar first, then the transient diff-preview panel it opens. */
    .wiki-fc-integrate { display: flex; align-items: center; gap: 10px; margin-top: 10px; flex-wrap: wrap; }
    /* A still-streaming fact check keeps the (empty) bar node so \`done\` can fill
       it in place — but it must not contribute margin while empty. */
    .wiki-fc-integrate:empty { display: none; }
    .wiki-fc-int-open {
      padding: 6px 12px; border-radius: 8px;
      border: 1px solid var(--border-secondary); background: var(--bg-inset);
      color: var(--text-primary); font-size: 12px; font-weight: 600;
      cursor: pointer; white-space: nowrap;
    }
    .wiki-fc-int-open:hover { border-color: var(--accent); }
    .wiki-fc-int-open:disabled { opacity: 0.5; cursor: default; }
    .wiki-fc-int-bar-msg { font-size: 12px; color: var(--text-secondary); }
    .wiki-fc-int-bar-msg.error { color: var(--status-error); }
    .wiki-fc-int-done { font-size: 12px; color: var(--accent-light); font-weight: 600; }
    .wiki-fc-int-panel {
      margin-top: 12px; padding: 12px 14px; border-radius: 10px;
      border: 1px solid var(--border-secondary); background: var(--bg-surface);
    }
    .wiki-fc-int-head { font-size: 13px; font-weight: 600; color: var(--text-primary); margin-bottom: 4px; }
    .wiki-fc-int-note { font-size: 12px; color: var(--text-secondary); margin-bottom: 10px; }
    .wiki-fc-int-edit { border-top: 1px solid var(--border-secondary); padding: 10px 0; }
    .wiki-fc-int-row { display: flex; align-items: baseline; gap: 8px; cursor: pointer; flex-wrap: wrap; }
    .wiki-fc-int-verdict { flex-shrink: 0; }
    .wiki-fc-int-claim {
      flex-shrink: 0; font-size: 10px; text-transform: uppercase; letter-spacing: 0.03em;
      color: var(--text-dim);
    }
    .wiki-fc-int-reason { font-size: 12px; color: var(--text-secondary); }
    .wiki-fc-int-tier {
      font-size: 10.5px; padding: 1px 7px; border-radius: 999px;
      border: 1px solid color-mix(in srgb, var(--status-warning) 45%, transparent);
      color: var(--status-warning); white-space: nowrap;
    }
    .wiki-fc-int-ctx { font-size: 11px; color: var(--text-dim); margin: 4px 0; }
    /* Same palette as the gardener's update diff (.gard-diff), scoped here. */
    .wiki-fc-int-diff {
      background: var(--bg-inset); border-radius: 8px; padding: 8px 10px; overflow-x: auto;
      font-family: var(--font-mono, monospace); font-size: 12px; line-height: 1.5; margin: 4px 0;
    }
    .wiki-fc-int-diff .d-add { color: var(--status-success); background: color-mix(in srgb, var(--status-success) 12%, transparent); display: block; white-space: pre-wrap; }
    .wiki-fc-int-diff .d-del { color: var(--status-magenta); background: color-mix(in srgb, var(--status-magenta) 12%, transparent); display: block; white-space: pre-wrap; }
    .wiki-fc-int-diff .d-ctx { color: var(--text-dim); display: block; white-space: pre-wrap; }
    .wiki-fc-int-dropped { margin-top: 8px; font-size: 12px; color: var(--text-dim); }
    .wiki-fc-int-dropped summary { cursor: pointer; }
    .wiki-fc-int-drop { display: flex; gap: 8px; padding: 3px 0; }
    .wiki-fc-int-drop-reason { color: var(--status-warning); flex-shrink: 0; }
    .wiki-fc-int-drop-quote { color: var(--text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .wiki-fc-int-actions {
      display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
      margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border-secondary);
    }
    .wiki-fc-int-callout { font-size: 12px; color: var(--text-secondary); display: flex; align-items: center; gap: 5px; cursor: pointer; }
    /* Annotated write: the appendix is not a choice, so the control is a statement. */
    .wiki-fc-int-callout.fixed { cursor: default; font-style: italic; }
    /* The annotation group — one checkbox over N wrapper-only marks, each shown as
       an anchor row rather than a no-op diff card. */
    .wiki-fc-int-anno-row {
      display: flex; align-items: baseline; gap: 8px; padding: 2px 0 2px 24px; font-size: 12px;
      color: var(--text-secondary);
    }
    .wiki-fc-int-anno-badge { flex-shrink: 0; }
    .wiki-fc-int-anno-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* The ↻ batch bar's button/cancel/message shipped as byte-identical copies of
       these three rules — they are the same control at the same size, so they share
       one declaration rather than drifting apart on the next palette change. */
    .wiki-fc-int-btn, .wiki-fc-retryall-btn, .wiki-fc-retryall-cancel {
      padding: 6px 12px; border-radius: 8px;
      border: 1px solid var(--border-secondary); background: var(--bg-inset);
      color: var(--text-primary); font-size: 12px; font-weight: 600; cursor: pointer;
    }
    .wiki-fc-int-btn.primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
    .wiki-fc-int-btn:disabled, .wiki-fc-retryall-btn:disabled { opacity: 0.5; cursor: default; }
    .wiki-fc-int-budget { font-size: 11px; color: var(--text-dim); margin-left: auto; }
    .wiki-fc-int-budget.over { color: var(--status-error); }
    .wiki-fc-int-msg, .wiki-fc-retryall-msg { font-size: 12px; color: var(--text-secondary); }
    .wiki-fc-int-msg { margin-top: 8px; }
    .wiki-fc-int-msg.error { color: var(--status-error); }
    /* ↻ Claim retry — one row injected under each retryable claim heading by the
       DOM pass in wiki-ask-controller.ts (the answer body is opaque HTML, so the rows are
       built from the headings, not rendered with them), plus the batch bar. */
    .wiki-fc-retry {
      display: flex; align-items: center; flex-wrap: wrap; gap: 8px;
      margin: 2px 0 10px;
    }
    .wiki-fc-retry-btn {
      padding: 3px 10px; border-radius: 999px;
      border: 1px solid var(--border-secondary); background: var(--bg-inset);
      color: var(--text-secondary); font-size: 11px; cursor: pointer; white-space: nowrap;
    }
    .wiki-fc-retry-btn:hover:not(:disabled) { border-color: var(--accent); color: var(--text-primary); }
    .wiki-fc-retry-btn:disabled { opacity: 0.5; cursor: default; }
    .wiki-fc-retry-msg { font-size: 11px; color: var(--text-dim); }
    .wiki-fc-retry-msg.error { color: var(--status-error); }
    .wiki-fc-retryall { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin: 10px 4px 0; }
    .wiki-fc-retryall:empty { display: none; }
    .wiki-fc-retryall-cancel { font-weight: 400; color: var(--text-secondary); }
    .wiki-fc-sources { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 2px 4px 10px; }
    .wiki-fc-src-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--text-dim); }
    .wiki-fc-src-chip {
      font-size: 12px; padding: 2px 8px; border-radius: 999px;
      border: 1px solid var(--border-secondary); background: var(--bg-inset);
      color: var(--text-secondary); white-space: nowrap;
      text-decoration: none; cursor: pointer;
    }
    a.wiki-fc-src-chip:hover { border-color: var(--accent); color: var(--text-primary); }
${FACTCHECK_CONF_CHIP_CSS}    /* Compact per-claim fact-check tool log — a scrolling list of live verify
       steps, pattern-copied from /agents' .run-tools mini-log (auto-scrolled to
       the newest). Ephemeral: only present while a fact check streams. */
    .wiki-fc-toollog {
      display: flex; flex-direction: column; gap: 2px;
      max-height: 96px; overflow-y: auto; scrollbar-width: thin;
      margin: 2px 4px 8px;
    }
    .wiki-fc-tool { font-size: 11px; color: var(--text-soft); display: flex; gap: 6px; align-items: baseline; }
    .wiki-fc-tool.done { color: var(--text-dim); }
    .wiki-fc-tool-claim {
      flex-shrink: 0; font-variant-numeric: tabular-nums; color: var(--text-dim);
      text-transform: uppercase; letter-spacing: 0.03em; font-size: 10px;
    }
    .wiki-fc-tool-label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .wiki-fc-tool-state { margin-left: auto; flex-shrink: 0; color: var(--text-dim); }
    .wiki-fc-tool.done .wiki-fc-tool-state { color: var(--accent-light); }
    .wiki-ask-compose { display: flex; gap: 6px; margin: 0 0 4px; }
    .wiki-ask-input {
      flex: 1; padding: 8px 10px; border-radius: 7px;
      border: 1px solid var(--border-secondary); background: var(--bg-inset);
      color: var(--text-primary); font-size: 12.5px; font-family: inherit;
      resize: none; line-height: 1.4;
    }
    .wiki-ask-input:focus { outline: none; border-color: var(--accent); }
    .wiki-ask-btn {
      padding: 0 14px; border-radius: 7px; border: none;
      background: var(--accent); color: var(--on-accent); font-size: 12.5px; font-weight: 600;
      cursor: pointer; white-space: nowrap;
    }
    .wiki-ask-btn:hover { opacity: 0.9; }
    .wiki-ask-btn:disabled { opacity: 0.5; cursor: default; }
    .wiki-ask-actions { display: flex; flex-direction: column; gap: 4px; }
    .wiki-ask-newchat {
      padding: 4px 10px; border-radius: 7px; font-size: 11.5px; cursor: pointer;
      border: 1px solid var(--border-secondary); background: var(--bg-inset);
      color: var(--text-secondary); white-space: nowrap;
    }
    .wiki-ask-newchat:hover { border-color: var(--accent); color: var(--text-primary); }
    /* Chat options dialog — ONE panel shared by all three openers ("New chat"
       beside the Ask box, "💬 Discuss" in the breadcrumb, and the ⚙ / decline
       action on a committed turn's escalate bar).
       Centred with a scrim rather than anchored under its trigger: anchored, it
       covered the very controls it depended on (the Ask box it read its question
       from, the session history), and every viewport edge needed its own clamp. */
    .wiki-chatopt-scrim {
      position: fixed; inset: 0; z-index: 59; background: rgba(5, 5, 10, 0.55);
    }
    .wiki-chatopt {
      position: fixed; z-index: 60; display: flex; flex-direction: column; gap: 8px;
      left: 50%; top: 8vh; transform: translateX(-50%);
      width: min(480px, calc(100vw - 32px));
      padding: 14px; border-radius: 12px; border: 1px solid var(--border-secondary);
      /* NB: an explicit token. This was var(--bg-elevated, var(--bg-secondary)),
         and NEITHER name was defined on this page then (today --bg-elevated comes from
         the System theme and the palettes) — so the whole declaration was invalid and the
         dialog rendered fully TRANSPARENT, with the article text showing through
         it. Any replacement must name a token this page actually defines. */
      background: var(--bg-surface); box-shadow: 0 18px 48px rgba(0,0,0,0.5);
      font-size: 12.5px; color: var(--text-primary);
      /* Its own scroll, so a long article excerpt or a six-chip suggestion row can
         never push Send below the viewport. */
      max-height: 84vh; overflow-y: auto; scrollbar-width: thin;
    }
    .wiki-chatopt-head {
      display: flex; align-items: center; justify-content: space-between;
      font-weight: 600; font-size: 14px;
    }
    /* The question — one field for every mode, full width (it is the point of the
       dialog, not a labelled row among six). */
    .wiki-chatopt-q {
      width: 100%; min-height: 72px; resize: vertical; padding: 8px 10px;
      border-radius: 8px; border: 1px solid var(--border-secondary);
      background: var(--bg-inset); color: var(--text-primary);
      font-family: inherit; font-size: 13px; line-height: 1.45;
    }
    .wiki-chatopt-q:focus { outline: none; border-color: var(--accent); }
    /* Article context: what page this is about + what it says about itself. Its own
       bounded block ABOVE the question — interleaved with the fields it made the
       pickers read as belonging to the excerpt. */
    .wiki-chatopt-ctx {
      font-size: 11.5px; color: var(--text-soft); line-height: 1.45;
      background: var(--bg-inset); border: 1px solid var(--border-primary);
      border-radius: 8px; padding: 7px 9px; overflow-wrap: anywhere;
    }
    .wiki-chatopt-ctx b { color: var(--text-secondary); font-weight: 600; }
    .wiki-chatopt-says {
      display: block; margin-top: 4px; color: var(--text-dim);
      max-height: 46px; overflow: hidden;
    }
    /* Suggestion chips (starter questions + thread names). */
    .wiki-chatopt-slab {
      font-size: 10.5px; letter-spacing: 0.05em; text-transform: uppercase;
      color: var(--text-dim);
    }
    .wiki-chatopt-chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .wiki-chatopt-chip {
      border: 1px solid var(--border-secondary); background: var(--bg-inset);
      color: var(--text-tertiary); border-radius: 999px; padding: 4px 10px;
      font-size: 11.5px; font-family: inherit; cursor: pointer; text-align: left;
    }
    .wiki-chatopt-chip:hover { border-color: var(--accent); color: var(--text-primary); }
    .wiki-chatopt-chip.on {
      border-color: var(--accent); background: var(--tint-purple); color: var(--text-primary);
    }
    .wiki-chatopt-chip.name { font-size: 11px; }
    .wiki-chatopt-namechips { padding-left: 62px; }
    /* Summary line: the collapsed state of every choice the options hold. */
    .wiki-chatopt-sum {
      display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
      font-size: 11.5px; color: var(--text-soft);
      background: var(--bg-inset); border: 1px solid var(--border-primary);
      border-radius: 8px; padding: 6px 9px;
    }
    .wiki-chatopt-sumtext { min-width: 0; overflow-wrap: anywhere; }
    .wiki-chatopt-sum b { color: var(--text-secondary); font-weight: 600; }
    .wiki-chatopt-sum .sep { color: var(--text-dim); }
    .wiki-chatopt-advbtn {
      margin-left: auto; background: none; border: none; color: var(--accent-light);
      font-size: 11.5px; font-family: inherit; cursor: pointer; padding: 0; white-space: nowrap;
    }
    .wiki-chatopt-advbtn:hover { text-decoration: underline; }
    .wiki-chatopt-adv { display: flex; flex-direction: column; gap: 7px; }
    .wiki-chatopt-x {
      border: none; background: none; color: var(--text-tertiary);
      font-size: 16px; line-height: 1; cursor: pointer; padding: 0 2px;
    }
    .wiki-chatopt-body { display: flex; flex-direction: column; gap: 7px; }
    .wiki-chatopt-row { display: flex; align-items: center; gap: 8px; }
    .wiki-chatopt-row > span { flex: 0 0 54px; color: var(--text-tertiary); font-size: 11.5px; }
    .wiki-chatopt-row select, .wiki-chatopt-row input, .wiki-chatopt-row textarea {
      flex: 1; min-width: 0; padding: 5px 7px; border-radius: 6px; font-size: 12px;
      border: 1px solid var(--border-secondary); background: var(--bg-inset);
      color: var(--text-primary); font-family: inherit;
    }
    .wiki-chatopt-note { font-size: 11px; color: var(--text-tertiary); line-height: 1.4; }
    /* The PINNED question (decline hook). It comes from the turn, not from the Ask
       box, and it is composed rather than verbatim — so it is shown in full here,
       since the only other echo is the ≤50-char thread-name preview. Scrolls rather
       than growing the panel past its clamp. */
    .wiki-chatopt-pinned {
      font-size: 11.5px; color: var(--text-secondary); line-height: 1.45;
      background: var(--bg-inset); border: 1px solid var(--border-primary);
      border-radius: 8px; padding: 6px 8px; max-height: 96px; overflow-y: auto;
      overflow-wrap: anywhere;
    }
    .wiki-chatopt-line { font-size: 11.5px; color: var(--text-secondary); line-height: 1.4; }
    .wiki-chatopt-line.error { color: var(--status-error); }
    .wiki-chatopt-foot { display: flex; gap: 8px; align-items: center; }
    .wiki-chatopt-btn {
      padding: 5px 12px; border-radius: 7px; border: none; cursor: pointer;
      background: var(--accent); color: var(--on-accent); font-size: 12px; font-weight: 600;
    }
    .wiki-chatopt-btn.ghost {
      background: var(--bg-inset); color: var(--text-secondary);
      border: 1px solid var(--border-secondary); font-weight: 500;
    }
    .wiki-chatopt-btn:disabled { opacity: 0.5; cursor: default; }
    .wiki-chatopt-done { color: var(--accent); font-size: 12px; text-decoration: none; }
    .wiki-chatopt-done:hover { text-decoration: underline; }
    .wiki-conn-section { margin-bottom: 14px; }
    .wiki-conn-title { font-size: 12px; color: var(--text-tertiary); font-weight: 600; margin: 4px 4px 6px; }
    .wiki-conn-group { font-size: 10.5px; color: var(--text-faint); text-transform: uppercase; letter-spacing: 0.4px; margin: 8px 4px 3px; }
    .wiki-conn-item { display: flex; align-items: center; gap: 7px; padding: 4px 8px; border-radius: 6px; cursor: pointer; }
    .wiki-conn-item:hover { background: var(--bg-surface); }
    .wiki-conn-item span { font-size: 12px; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* The culled marker is the title span's SIBLING and never shrinks: inside the
       ellipsis span a title over ~30 characters clipped it away. */
    .wiki-conn-item .wiki-moved-n { margin-left: auto; flex-shrink: 0; font-size: 11px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
    .wiki-conn-item .wiki-cull-mark { flex-shrink: 0; font-size: 11px; color: var(--text-muted); white-space: nowrap; }
    .wiki-conn-empty { font-size: 12px; color: var(--text-dim); padding: 4px 8px; }
    /* A Related work row is two lines, so it tops-aligns and its dot drops onto
       the title's baseline instead of centring against both. */
    .wiki-conn-item.wiki-conn-related { align-items: flex-start; }
    .wiki-conn-related .wiki-type-dot { margin-top: 5px; flex-shrink: 0; }
    .wiki-conn-text { min-width: 0; display: flex; flex-direction: column; gap: 1px; }
    /* --text-soft, judged in all FOUR states a reader meets: over --bg-panel at
       rest and over the row's own :hover fill, in both themes. Measured in the
       browser (e2e/wiki-related-work.spec.ts, which asserts both): --text-dim is
       3.24 dark / 3.74 light and --text-muted 4.42 over the LIGHT hover fill —
       both under the 4.5:1 floor for a line a reader has to READ, and this one
       carries the PR numbers the pairing rests on. Soft clears it everywhere.
       A hovered row is not a transient state: it is where the pointer is
       whenever a row is being read.

       It WRAPS rather than ellipsizing. nowrap + text-overflow measured 353px
       of line in a 248px box — 30% hidden, and the hidden half is the
       "shares RuneLind/muninn#549, ..." numbers the reason exists to show,
       while a toHaveText assertion passed the whole time. The explicit
       line-height is what lets the spec count the line boxes. */
    .wiki-conn-why {
      font-size: 10.5px; color: var(--text-soft); line-height: 1.35;
      overflow-wrap: anywhere;
    }
    .wiki-conn-why em { font-style: normal; }
    /* A session ref runs 36 (bare uuid) to 48 (claude-code:<uuid>) characters; shortened on screen, whole in the
       DOM so a copy takes the full ref (the span carries it as a title too). */
    .wiki-why-sess {
      display: inline-block; max-width: 16ch; overflow: hidden;
      text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom;
    }
    /* Related work's header: the count, then the Strongest | Newest toggle. */
    .wiki-rel-head { display: flex; align-items: center; gap: 8px; }
    .wiki-rel-order {
      margin-left: auto; display: inline-flex; border: 1px solid var(--border-secondary);
      border-radius: 6px; overflow: hidden;
    }
    .wiki-rel-order button {
      background: none; border: 0; padding: 1px 7px; cursor: pointer;
      font-family: inherit; font-size: 10.5px; font-weight: 500; color: var(--text-soft);
    }
    .wiki-rel-order button[aria-pressed="true"] { background: var(--bg-surface); color: var(--text-primary); font-weight: 600; }
    /* The ▸ second-hop opener, always visible: a control revealed on hover is a
       control a finger cannot reach. --text-soft, not --text-muted: muted
       measured 4.42:1 over the hovered row in the light theme
       (e2e/wiki-related-work.spec.ts). */
    .wiki-rel-hop {
      background: none; border: 0; padding: 0; width: 12px; flex-shrink: 0; cursor: pointer;
      font-family: inherit; font-size: 11px; line-height: 1.55; color: var(--text-soft);
    }
    .wiki-rel-hop:hover, .wiki-rel-hop[aria-expanded="true"] { color: var(--text-primary); }
    /* The meta line: strength bar, score, the neighbour's age, its series.
       Every span here re-states size and colour, because \`.wiki-conn-item span\`
       (the title's rule) reaches them too. */
    .wiki-rel-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: 2px; min-width: 0; }
    /* Segments on the fixed STRENGTH_MAX scale, so bars compare across pages.
       Semantic status tokens, each measured at ≥3:1 against the row at rest and
       hovered, in both themes (e2e/wiki-related-work.spec.ts). The track is an
       outline, not a fill, so a segment is measured against the row itself. */
    .wiki-rel-meta .wiki-rel-bar {
      display: inline-flex; width: 58px; height: 6px; border-radius: 3px; overflow: hidden;
      box-shadow: inset 0 0 0 1px var(--border-secondary); flex-shrink: 0;
    }
    .wiki-rel-seg { display: block; height: 100%; }
    .wiki-rel-seg.seg-link { background: var(--status-info); }
    .wiki-rel-seg.seg-pr { background: var(--status-magenta); }
    .wiki-rel-seg.seg-sess { background: var(--status-cyan); }
    .wiki-rel-meta .wiki-rel-score {
      font-size: 10.5px; color: var(--text-soft); font-variant-numeric: tabular-nums; overflow: visible;
    }
    .wiki-rel-meta .wiki-rel-age { font-size: 10.5px; color: var(--text-soft); overflow: visible; }
    .wiki-rel-meta .wiki-rel-age.worked { color: var(--worked-ink); font-weight: 600; }
    .wiki-rel-meta .wiki-rel-age.fallback { text-decoration: underline dotted var(--text-muted); text-underline-offset: 2px; }
    .wiki-rel-meta .wiki-rel-age.changed-since::after { content: "•"; color: var(--changed-ink); margin-left: 2px; }
    .wiki-rel-meta .wiki-rel-age.touched { text-decoration: underline dotted currentColor; text-decoration-thickness: 1.5px; text-underline-offset: 2px; }
    .wiki-rel-meta .wiki-rel-series {
      font-size: 10px; color: var(--text-soft); border: 1px solid var(--border-secondary);
      border-radius: 8px; padding: 0 6px; max-width: 16ch;
    }
    /* The second hop, under the row it opened from. */
    .wiki-rel-hop-body { margin: 0 0 6px 20px; padding-left: 4px; border-left: 2px solid var(--border-secondary); }
    .wiki-rel-hop-body[hidden] { display: none; }
    .wiki-rel-hop-head, .wiki-rel-hop-note { font-size: 10.5px; color: var(--text-soft); padding: 2px 8px; }
    .wiki-conn-item.wiki-rel-hop-row { align-items: flex-start; }
    .wiki-rel-hop-row .wiki-type-dot { margin-top: 5px; flex-shrink: 0; }

    .wiki-empty-state { padding: 40px; text-align: center; color: var(--text-muted); font-size: 13px; }
    .wiki-empty-state code { background: var(--bg-inset); padding: 2px 6px; border-radius: 4px; }

    @media (max-width: ${SIDE_PANE_HIDDEN_MAX}px) {
      /* \`.right-collapsed\` must fold into the two-column grid too (same
         specificity as the wide rule, later source), and the full-width pair
         must be re-declared AFTER it here for the same reason as above. */
      .wiki-layout, .wiki-layout.right-collapsed { grid-template-columns: var(--wiki-rail-w, ${RAIL_WIDTH_DEFAULT_NARROW}px) minmax(0, 1fr); }
      .wiki-layout.atlas-full, .wiki-layout.focus-mode { grid-template-columns: minmax(0, 1fr); }
      .wiki-conn-pane { display: none; }
    }
    /* Phone and small tablet (issue #623): the rail kept its 260px column down
       to any width, so at 390px the article was 0px wide and the document
       scrolled sideways. Here the grid is one column with a 16px gutter: the
       Pages button in the first row, the article in the second. \`.rail-open\`
       (wiki-pane-toggle.ts) puts the rail in the article's cell and hides
       the article without removing its box, so it keeps its scroll position. The open rule comes
       after the \`:first-child\` hides, focus mode's and the Atlas tab's
       included: equal specificity, so source order lets the button win in
       those states too. \`e2e/wiki-phone-width.spec.ts\` measures 390, 430,
       600 and 768px. */
    @media (max-width: ${RAIL_DRAWER_MAX}px) {
      /* \`.right-collapsed\` is named because the 1100px block gives it a rail
         column at this specificity; focus mode's and the Atlas tab's rule
         there is already this one column. */
      .wiki-layout, .wiki-layout.right-collapsed {
        grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr);
        row-gap: 8px; padding: 16px;
      }
      .wiki-rail-bar { display: flex; grid-row: 1; grid-column: 1; }
      .wiki-layout > .wiki-pane { grid-row: 2; grid-column: 1; }
      .wiki-layout > .wiki-pane:first-child { display: none; }
      .wiki-layout.rail-open > .wiki-pane:first-child { display: flex; }
      /* Hidden, not covered: the article keeps its box and scroll position
         but takes no tap or Tab, and nothing in it (the Atlas's nodes carry
         their own z-index) shows through the list. */
      .wiki-layout.rail-open > .wiki-pane:nth-child(2) { visibility: hidden; }
      .wiki-rail-resizer { display: none; }
      .wiki-article-wrap { padding: 16px; }
      /* An unbroken URL in prose breaks instead of scrolling the pane. */
      .wiki-article { overflow-wrap: break-word; }
    }
    ${agentPresenceStyles()}
    ${shareDialogStyles()}
    ${walkthroughStyles()}
    ${stepDoneStyles()}
    ${discussHandoffStyles()}
    ${discussCardStyles()}
    ${explainedTabStyles()}
    ${selectionMenuStyles()}
    ${keyTraceStyles()}
    ${findPaletteStyles()}
    ${fellesPublishStyles()}
    ${mirrorStatusStyles()}
    ${wikiReadonlyStyles()}
    ${wikiReadSliceStyles()}
    ${wikiStaleTabStyles()}
    ${wikiStaleSummaryStyles()}
    ${wikiStaleMarkStyles()}
    ${quizStyles()}
    ${startBoxStyles()}
    ${startSideStyles()}
`;
}

/** One built asset: its bytes, a gzip of them, and the hashed URL it is served at. */
export interface WikiAsset {
  readonly body: string;
  readonly gzip: Uint8Array;
  readonly contentType: string;
  /** `/wiki/assets/wiki.<hash>.<ext>` — the hash is of `body`, so a URL names
   *  exactly one byte sequence and can be cached as immutable. */
  readonly path: string;
}

export interface WikiAssets {
  readonly js: WikiAsset;
  readonly css: WikiAsset;
}

/** Where the reader's assets are served (`registerWikiReadRoutes`). */
export const WIKI_ASSET_PREFIX = "/wiki/assets/";

function wikiAsset(body: string, ext: "js" | "css", contentType: string): WikiAsset {
  const hash = new Bun.CryptoHasher("sha256").update(body).digest("hex").slice(0, 16);
  return { body, gzip: Bun.gzipSync(Buffer.from(body)), contentType, path: `${WIKI_ASSET_PREFIX}wiki.${hash}.${ext}` };
}

let wikiAssetsCache: Promise<WikiAssets> | null = null;

/** The reader's script and stylesheet, built and hashed once per process. The
 *  page and the asset route both read this one memo, so the URL a page names is
 *  always one the route serves. Like `wikiClientScript`'s memo it keeps no
 *  failure: a failed build is built again on the next request. */
export function getWikiAssets(): Promise<WikiAssets> {
  if (wikiAssetsCache) return wikiAssetsCache;
  const p = (async () => {
    const js = await wikiClientScript();
    return {
      js: wikiAsset(js, "js", "text/javascript; charset=utf-8"),
      css: wikiAsset(buildWikiPageCss(), "css", "text/css; charset=utf-8"),
    };
  })();
  wikiAssetsCache = p;
  p.catch(() => {
    if (wikiAssetsCache === p) wikiAssetsCache = null;
  });
  return p;
}
