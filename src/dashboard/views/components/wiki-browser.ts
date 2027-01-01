/// <reference lib="dom" />
/**
 * The /wiki reader page's shell. Bundled by Bun.build() through the two-line
 * entry `wiki-shell-client.ts` (see wiki-client.ts), which calls {@link boot},
 * and injected as an IIFE into the wiki page's inline `<script>`. Importing this
 * module runs nothing: every listener, timer and boot fetch lives in `boot()`. A mechanical port of the former hand-written inline IIFE — same
 * DOM ids/classes, same `/api/wiki/*` fetches, same keyboard/click handling.
 *
 * Three panes: filterable page list · rendered article with clickable
 * wikilinks · connections panel (backlinks + outgoing links grouped by type).
 * The whole page listing is fetched at load and re-fetched when the tab regains
 * focus (with `?refresh=1`, so the server's index TTL can't serve it stale) or on
 * a slow idle heartbeat — both throttled by `WIKI_REFETCH_MIN_INTERVAL_MS` — then
 * filtered client-side; a fresh set is applied only on the browse/start view and
 * otherwise stashed until the reader returns/navigates, so the list never
 * re-sorts mid-article. Article + connections come per-page from /api/wiki/page.
 */

import { staleHomeBodyHtml, staleHomeLineHtml } from "./wiki-stale-summary.ts";
import { escHtml as esc } from "./escape.ts";
import {
  installWikiReadonlyGuard,
  seriesEditable,
} from "./wiki-readonly-client.ts";
// The series editor's pure half — the menu model, the head-move plan and the
// markup. The DOM (the popover, the writes, the repaint) lives in
// `wiki-series-controller.ts`; the shell keeps the header opener's markup.
import {
  canEditSeriesPage,
  SERIES_EDIT_ATTR,
  SERIES_MENU_ATTR,
  SERIES_MENU_ID,
} from "./wiki-series-menu.ts";
import {
  buildExplainUrl,
  buildFactcheckUrl,
  factcheckLabel,
} from "./wiki-explain.ts";
import { discussArticleBtnHtml } from "./wiki-chat-target.ts";
// The chat-options / Discuss dialog (the DOM half — the pure half stays in
// `wiki-chat-target.ts` above): IMPORTED for the same reason as the share dialog
// below, and like it the module OWNS its document listeners, so the delegates in
// this file carry no chat-options branch at all. `initChatOptions` both wires the
// port and registers those listeners; where it is called from is load-bearing —
// see that file's header.
import { closeChatOptionsIfNavigatingAway, initChatOptions } from "./wiki-chat-options.ts";
// The share dialog: IMPORTED, never the standalone bundle. This file is itself
// bundled (as `wiki-shell-client.ts`'s import), so loading both would give the page two copies of the
// module — two states, two document listener sets, one split dialog.
import { closeShareDialogOnNavigate } from "./share-dialog.ts";
import { closeWalkthroughOnNavigate, enhanceWalkthroughButtons } from "./wiki-walkthrough.ts";
import { enhanceStepDone } from "./wiki-step-done.ts";
import { shareArticleBtnHtml, SHARE_BTN_ID } from "./wiki-share-dialog.ts";
import {
  fellesBtnHtml,
  FELLES_BTN_ID,
  initFellesSync,
  openFellesPublishDialog,
  setFellesBtnMark,
  type FellesSync,
} from "./wiki-felles-publish.ts";
import { installMirrorStatus } from "./wiki-mirror-status.ts";
// The `Related work` block: pure string building, moved out so `bun test` can
// load it without a DOM.
import {
  RELATED_HOP_ATTR,
  RELATED_ORDER_ATTR,
} from "./wiki-related-view.ts";
// The start-view cards (What's new · Index coverage · reindex poller): IMPORTED
// for the same reason as the share dialog above — one bundle, one module state.
import {
  handleWorkCardClick,
  initStartCards,
  loadDigest,
  loadIndexCoverage,
  mountStartCards,
  refreshWorkCardFromListing,
  startReindex,
} from "./wiki-start-cards.ts";
// The effort page (work map P3): pure HTML, rendered by the effort controller; its clicks go through the body click delegate below.
import { EFFORT_PARAM } from "./wiki-effort-page.ts";
import { readActiveWikiName, readActiveWikiRoot, readFindRowsWiki, readFindSelfWiki, withWikiParam } from "./wiki-param.ts";
import {
  DEFAULT_START_TAB,
  START_VIEW_PARAM,
  lastWikiRedirect,
  rememberWikiName,
  resolveStartTab,
  sameStartUrl,
  startUrl,
  type StartTab,
} from "./wiki-home.ts";
import { readLastWiki, readStartTab, writeLastWiki, writeStartTab } from "./wiki-home-store.ts";
import {
  COPY_PATH_BTN_ID,
} from "./copy-path.ts";
import { enhanceMermaid } from "./wiki-mermaid.ts";
import { initRailResize } from "./wiki-rail-resize.ts";
import { initPaneResize } from "./wiki-pane-resize.ts";
import { closeRailPanel, endViewFocusMode, initPaneToggles, revealRightPane } from "./wiki-pane-toggle.ts";
import {
  parseRelatedOrder,
} from "./wiki-recents.ts";
import {
  seriesKeyOf,
} from "./wiki-groups.ts";
import type { OpenPageAtLoad } from "./wiki-series-write.ts";
import {
  DEFAULT_ACTIVITY_WEIGHTS,
  parseActivityWeights,
  workedGateFor,
  type ActivityWeights,
  type WorkedGate,
} from "./wiki-activity-rank.ts";
import {
  purgeRecentsKeys,
  readSort,
} from "./wiki-recents-store.ts";
import {
  WORK_POP_ID,
} from "./wiki-thread-view.ts";
import { atlasBodyHtml, atlasCullOf, initAtlas, type AtlasDeps } from "./wiki-atlas.ts";
import { readSliceStartTab, wikiToolsFlag } from "./wiki-read-slice.ts";
import { enhanceCodeTabs } from "./code-tabs.ts";
import { enhanceCodeBlocks } from "./code-block-chrome.ts";
import { enhanceEmbeds } from "./wiki-embed.ts";
import { bindLaneProgress, enhanceReportBlocks, laneOpenState, type LaneOpenState } from "./wiki-report-blocks.ts";
import { enhanceQueryTables } from "./wiki-query-table.ts";
import { enhanceQueryExplorer } from "./wiki-query-explorer.ts";
import { enhanceRefLinks, hideRefPeek } from "./wiki-ref-links.ts";
import { SLIDE_PARAM, ownPagesOn } from "./wiki-find.ts";
import { closeFind, initFindPalette, isFindOpen, refreshFind } from "./wiki-find-palette.ts";
import { revealHashTarget } from "./wiki-hash-target.ts";
import {
  enhanceLens,
  lensKeyToggles,
  lensOf,
  removeLensSwitch,
  statusRowsShown,
  storedLens,
  toggleLens,
} from "./wiki-lens.ts";
import { adoptRailListing, chooseReaderLens, railLanguage, reresolveRailLens } from "./wiki-rail-lens.ts";
import { openPageSlide, placePageSlides } from "./wiki-page-slides.ts";
import { documentCameBack, keepingText, keptByPlace, readingPlaceIn, restoreReadingPlace, snapshotReadingPlace, switchingLens, withReadingPlace, type ReadingPlace } from "./wiki-reading-place.ts";
import { abortAgentRuns, snapshotAgentPane, type AgentPaneSnapshot } from "./wiki-agent-pane.ts";
import { enhanceNewSince } from "./wiki-new-since.ts";
import { mountSectionBar } from "./wiki-section-bar.ts";
import { resolveLens, type Lens } from "../../../format/reader-lens.ts";
import { headDatesHtml, repaintHeadDates, sourceUrlHtml } from "./wiki-head-dates.ts";
import { EXPLAINER_SANDBOX } from "../../../wiki/explainer-sandbox.ts";
import { enhanceFactCheck } from "./wiki-factcheck-reader.ts";
import { enhanceAnswerCards } from "./wiki-answer-cards.ts";
import { mountAnswerExport, unmountAnswerExport } from "./wiki-answer-export.ts";
import { barDatesHtml, barOneDateHtml } from "./wiki-bar-dates.ts";
import { closeKeySheet, keySheetTemplateHtml, onHeaderKey } from "./wiki-key-sheet.ts";
import {
  aboutOpenTag,
  applyHeaderLens,
  setAboutForLens,
  BAR_TOOLS_ID,
  barMoreHtml, barMarksHtml, placeBarRow1, releaseBar, watchTitleLeaf,
  FLAG_HOME_CLASS,
  statusLineHtml,
  wireAbout,
  wireBarMore,
} from "./wiki-quiet-header.ts";
import { DEFAULT_QUESTION_LANGUAGE, parseQuestionLanguage, type QuestionLanguage } from "../../../format/question-labels.ts";
import type { IdLabels } from "../../../format/reader-lens.ts";
import {
  createRefreshModel,
  markApplied,
  pagesFingerprint,
  receivePages,
  shouldRefetch,
  startFetch,
  takePending,
  viewStateOf,
  WIKI_REFETCH_TICK_MS,
  type PendingPages,
  type ReceiveOutcome,
  listStateOf,
  type ListState,
  type WikiPagesResponse,
} from "./wiki-refresh.ts";
import {
  findPageByName,
  findPageByRelPath,
  leavesToHref, navTargetFrom,
  normalizeRel,
  NAV_LINK_SELECTOR,
  type NavTarget,
} from "./wiki-nav.ts";
import {
  anchorNow,
  articleUrl,
  connectionTypeOrder,
  breadcrumbLeaf,
  displayTitleOf,
  filterPages,
  folderLabelOf,
  hasTypedHubs,
  hubTypeList,
  resolveSortMode,
  pageHeaderDates,
  pageFolder,
  jiraFilterAfterListing,
  JIRA_PARAM,
  jiraParamNeedsRewrite,
  projectFilterAfterListing,
  projectHubPage,
  PROJECT_PARAM,
  projectParamNeedsRewrite,
  ROOT_FOLDER,
  sanitizeColorToken,
  searchWithJira,
  searchWithProject,
  pageTimeMs,
  topPages,
  typeCounts,
  TYPE_LABEL,
  TYPE_ORDER,
  urlWithJira,
  urlWithProject,
  readDisplayParams,
  searchWithDisplay,
  timelineGroups,
  type DisplayState,
  type ListingTracker,
  type WikiFilters,
  type WikiListing,
  type WikiSortMode,
} from "./wiki-filter.ts";
// Graph mode: the lanes markup, the side card and the `g` rule are pure and
// live in that module; this file owns the state, the fetch and the DOM.
import {
  drawGraphEdges,
  GRAPH_CARD_CLOSE_ATTR,
  GRAPH_CARD_ID,
  GRAPH_DEPTH_ID,
  GRAPH_FOCUS_ATTR,
  GRAPH_LEVEL_ID,
  GRAPH_NODE_ATTR,
  GRAPH_ON_CLASS,
  GRAPH_OPEN_ATTR,
  GRAPH_SECTION_ID,
  GRAPH_TOGGLE_ID,
  graphCardHtml,
  graphErrorHtml,
  graphHtml,
  graphAdjacency,
  graphKeyToggles,
  graphLit,
  graphLoadingHtml,
  graphToggleHtml,
  type GraphAdjacency,
} from "./wiki-graph-view.ts";
import { homeKeyGoes, modalOpen, navMenuOpen, readerKeyEventOf } from "./wiki-panes.ts";
import { graphDefaults, parseIssueRoot, type GraphLevel, type GraphPayload } from "../../../wiki/graph-types.ts";
// The provenance strip: one collapsed line under the title that opens into the
// chain. Its strings and markup live in that module (pure, `bun test`-covered);
// placement and fill are `wiki-article-controller.ts`'s. This file keeps the
// pending placeholder and the delegate's branches for the strip's five controls.
import {
  provPendingHtml,
} from "./wiki-provenance-view.ts";
import {
  CULL_GO_ATTR,
  cullBannerHtml,
  cullLabels,
  cullMarkHtml,
  railPool,
  RETIRED_REVEAL_ATTR,
  retiredRevealHtml,
  setCullLabels,
} from "./wiki-cull-view.ts";
import { provenanceStripCertain } from "../../../wiki/provenance.ts";
import {
  ISSUE_LINK_ALL_ATTR,
  ISSUE_LINK_ATTR,
} from "./wiki-issue-rows.ts";
import { initWikiVisuals } from "./wiki-visuals.ts";
// The left pane: imported, like the start cards, for one bundle and one module state.
import {
  applyJiraFilter,
  applyProjectFilter,
  initRail,
  loadCoverageFooter,
  railPages,
  registerRail,
  registerRailMenuKeys,
  registerRailOptions,
  getSortTouched,
  renderList,
  renderPageFacets,
  repaintForJira,
  repaintForProject,
  setShowRetired,
  showOpenPageInList,
  showRetired,
  type RailDeps,
} from "./wiki-rail-controller.ts";
import { keepingFocus } from "./wiki-focus-key.ts";
import { holdDrawn } from "./wiki-redraw.ts";
import { metaChipsHtml, setFolderTypeMap } from "./wiki-meta-chips.ts";
import { adoptPageMarkIssues, mountPageMarks } from "./wiki-page-marks.ts";
import {
  getStaleSummary,
  initStale,
  loadStale,
  loadStaleSummary,
  paintStaleSurfaces,
  postStaleFix,
  postStaleVerdict,
  railStaleBadge,
  registerStale,
  resetStaleRailPainted,
  runStaleCheckClient,
  staleFollowShownPage,
  staleForFailedPage,
  staleTabAvailable,
  type StaleDeps,
} from "./wiki-stale-controller.ts";
import {
  adoptWorkMap,
  effortFromUrl,
  effortHrefFor,
  getEffortOpen,
  initEffort,
  openEffort,
  refreshEffortFromListing,
  renderEffort,
  type EffortDeps,
} from "./wiki-effort-controller.ts";
import { getWorkMap, headCardMap, retryFailedMap, workMapFetchFor } from "./wiki-work-map-cache.ts";
import { areaFromUrl, areasOverviewSlotHtml, handleAreasClick, initAreas, pageAreasLineFor, renderArea, repaintArea, setAreasListing, type AreasDeps } from "./wiki-areas-controller.ts";
import { AREA_PARAM } from "./wiki-areas.ts";
import { handleQuizClick, handleQuizInput, initQuiz, keepQuiz, quizFromUrl, renderQuiz, setQuizListing, type QuizDeps } from "./wiki-quiz-controller.ts";
import { headCardHtml, LINE_CLASS, toggleHeadCardFold } from "./wiki-head-card.ts";
import { headCardInput } from "./wiki-head-card-input.ts";
import { holdStartBox } from "./wiki-start-box.ts";
import { hasStartSide, holdStartSide, keepingSidePlace, refreshStartSide, START_SIDE_ID, type StartSideDeps } from "./wiki-start-side.ts";
import { frameWords } from "./wiki-frame-words.ts";
import {
  initMenus,
  openThreadRowMenu,
  openWorkCardMenu,
  registerMenus,
  showWorkBoundaryStatus,
  type MenusDeps,
} from "./wiki-menus-controller.ts";
import {
  acceptFactcheckIntegrate,
  askQuestion,
  cancelClaimRetryBatch,
  cancelFactcheckIntegrate,
  clearAskSession,
  getAskShownTurn,
  getAskTurns,
  initAsk,
  postAskChat,
  refreshChatEscalateBar,
  registerIntegratePreviewInputs,
  rehydrateAskSession,
  retryAllClaims,
  runAskStream,
  showAskAnswer,
  submitChatEscalate,
  submitClaimRetry,
  submitFactcheckAppend,
  submitFactcheckIntegrate,
  submitFollowup,
  submitRemember,
  type AskTurn,
  type AskTurnPort,
} from "./wiki-ask-controller.ts";
import {
  abortProvLoad,
  clearOutgoingTitles,
  copyArticlePath,
  copyPathBtnHtml,
  copySessionId,
  getCurrentOutgoingTitles,
  initArticle,
  linkAllIssues,
  linkIssue,
  loadProvStrip,
  loadSimilar,
  openArticleShare,
  renderConnections,
  repaintFromFirstListing,
  repaintRelatedBlock,
  retryProvStrip,
  setRelatedOrder,
  stampGhost,
  switchConnTab,
  toggleProvChain,
  toggleRelatedHop,
  type ArticlePort,
  type WikiPageDetail,
} from "./wiki-article-controller.ts";
import {
  closeSeriesMenu,
  getPostSeriesWrite,
  initSeries,
  refreshAfterSeriesWrite,
  registerSeriesInputs,
  repaintHeadCard,
  repaintPageChain,
  seriesBaseHash,
  seriesMenuOpener,
  type SeriesPort,
} from "./wiki-series-controller.ts";
import { getCurrentName, getWorkMapRunAt, setCurrentName, setRevealOnRender, setWorkMapRunAt, type WorkFacts } from "./wiki-shell-state.ts";
import { workSurfaceRunAt } from "../../../wiki/work-map/kind.ts";
import { initDiscussHandoff, setDiscussHandoffEnabled } from "./wiki-discuss-handoff.ts";
import { initDiscussTab } from "./wiki-discuss-tab.ts";
import { initExplained } from "./wiki-explained.ts";
import { SEL_MAX_CHARS, SEL_MIN_CHARS, hideSelectionMenu, initSelectionMenu, inlineCardLive, placeInlineCard, selectionMenuMentionsOn, selectionMenuOpen, setSelectionMenuPage, showSelectionBarForExplainer } from "./wiki-selection-menu.ts";
import { initKeyTrace } from "./wiki-key-trace.ts";
import { beginPageEntry, enterView, setViewTeardown, shownView, viewIsLive, viewToken, type PaneViewKind } from "./wiki-pane-view.ts";
import { WIKI_LOAD_ERROR_ATTR, WIKI_PAGE_HASH_ATTR, wikiPanelFlag } from "./wiki-panel-mode.ts";

/** The URL parameter that opens a page in a lens (`?lens=overview`). */
const LENS_PARAM = "lens";
/** `?lens=` from the URL the reader was opened with (D2): it applies to the
 *  first article this view renders, and is then removed from the address bar
 *  with `replaceState`, so a reload shows the stored choice. It never changes
 *  the stored choice. */
let pendingUrlLens!: string | null;
/** `?slide=<second>` from the URL the reader was opened with, for the load of that URL's page alone. */
let urlSlide: number | undefined;
/** The lens of the view an in-place reload replaces ({@link reloadPageInPlace}),
 *  keyed by the page's relPath: the reloaded page keeps it, unstored. In the
 *  Agent lens, also the pane's inputs and card, which the new pane shows as
 *  possibly stale instead of starting a plan-card child. */
let inPlaceLens: { relPath: string; lens: Lens; agent?: AgentPaneSnapshot; lanes?: LaneOpenState; statusRows?: boolean[] } | null = null;
/** The reader's place (open folds, scroll) on the history entry Back/Forward
 *  returns to, for the page fetch that entry starts. Only popstate sets it: a
 *  click or a reload opens a page as authored. */
let pendingReadingPlace: ReadingPlace | null = null;
/** The debounce on recording the place while the pane scrolls. */
let readingPlaceTimer: ReturnType<typeof setTimeout> | undefined;

/** Keep the reader's place on the page on screen in that page's own history
 *  entry, for Back. Skipped while a navigation is in flight or the address
 *  bar names another page: the entry is then not this page's. */
function recordReadingPlace(): void {
  const wrap = document.getElementById("articleWrap");
  if (!wrap || navInFlight || !currentRelPath) return;
  if (new URLSearchParams(location.search).get("relPath") !== currentRelPath) return;
  const place = snapshotReadingPlace(wrap, currentRelPath, currentPageHash);
  if (place) history.replaceState(withReadingPlace(history.state, place), "");
}

/** Put `place` back on the page in the pane. False when it is not this
 *  page's place. */
function applyReadingPlace(place: ReadingPlace): boolean {
  const wrap = document.getElementById("articleWrap");
  return !!wrap && !!currentRelPath && restoreReadingPlace(wrap, place, currentRelPath, currentPageHash);
}

/** Record now what a pending scroll debounce would record later: a
 *  navigation starting within it would otherwise lose the last scroll. */
function flushReadingPlace(): void {
  clearTimeout(readingPlaceTimer);
  recordReadingPlace();
}
/** The article this view last rendered, and its page. An Ask or fact-check
 *  answer replaces it on screen, so an in-place reload reads the lens off this
 *  element rather than off `#articleWrap`. */
let renderedArticle: { relPath: string; el: Element } | null = null;

// The wiki's merged type list (built-in defaults + `.wiki-reader.json` customs),
// stored at boot from the /api/wiki/pages response and used by every type-keyed
// render site below. Falls back to the built-in constants until (or unless) the
// server sends a list — so an older server / a failed load still renders standard
// types correctly instead of dropping content.
let typeOrder: string[] = [...TYPE_ORDER];
let typeLabels: Record<string, string> = { ...TYPE_LABEL };
/** Label for a type — the wiki's configured label, else the raw slug. */
function typeLabel(t: string): string {
  return frameWords().typeLabel(t, typeLabels[t] || t);
}

/** The wiki's effective folder labels (its `.wiki-reader.json` `folderLabels`
 *  plus the store's common-prefix strip), stored at boot from the
 *  /api/wiki/pages response. `{}` — every folder under its own name — for every
 *  wiki that declares none and needs none, which is the default. */
let folderLabels: Record<string, string> = {};

/** The wiki's `defaultType` (its `.wiki-reader.json` leftovers bucket), "" when it
 *  declares none. Stored at boot from the /api/wiki/pages response and read by
 *  exactly one call — `hubTypeList`, which keeps that bucket out of the start
 *  view's "Top … by connections" sections. */
let defaultType = "";

/** The wiki's Activity weights (its `.wiki-reader.json` `activity` block merged
 *  over the defaults, server-side), stored at boot from the /api/wiki/pages
 *  response and read by the one `rankActivity` call (`railInputFor`). The
 *  defaults until a payload lands, and after one that carries no such field —
 *  an older server must render the section, not lose it. */
let activityWeights: ActivityWeights = DEFAULT_ACTIVITY_WEIGHTS;

/** Whether Activity may substitute this wiki's worked-on dates — measured once
 *  per payload in `setPagesData` over the FULL listing, so a facet cannot open
 *  or shut it. `null` until a payload lands, which ranks as closed. */
let workedGate: WorkedGate | null = null;

/**
 * The wiki's project → page-count map from `/api/wiki/pages`. `{}` for a wiki
 * declaring no project rule (and until the first payload lands), which is what
 * keeps the Project facet off every wiki that predates the declaration.
 *
 * Kept beside `allPages` rather than derived from it because it is also the
 * MEMBERSHIP set a `?project=` deep link is judged against: derived from the
 * rows, an unknown value and a value whose pages the current scope happens to
 * exclude would be indistinguishable.
 */
let projects: Record<string, number> = {};

/**
 * The wiki's Jira key → page-count map from `/api/wiki/pages` — the `projects`
 * twin, and the same two jobs: the Jira chip row's whole-wiki gate, and the
 * MEMBERSHIP set a `?jira=` deep link is judged against. `{}` until a payload
 * lands, on a wiki nothing has stamped, and on an older server — all three of
 * which mean "no Jira facet".
 */
let jiraKeys: Record<string, number> = {};
/** Tracker id → what the UI calls it, for a wiki whose `.wiki-reader.json`
 *  configures one; `{}` on every other wiki, which is what keeps their Jira row
 *  uncapped and unlabelled. */
let trackerLabels: Record<string, string> = {};
/** The publish script's path when this wiki offers ⇪ Felles, else null. From
 *  the listing payload; absent means "no control", never "the last wiki's". */
let fellesPublishBin: string | null = null;
/** muninn's `FELLES_WIKI_BUCKET`, for the copied command line. */
let fellesPublishBucket: string | undefined;
/** The «Felles: N changed» chip and the status behind ⇪ Felles's marker;
 *  started once, on the first listing that offers ⇪ Felles. */
let fellesSync: FellesSync | null = null;

// `WikiPagesResponse` is declared in `wiki-refresh.ts` (imported above) — the
// refresh model stores whole payloads, so it needs the shape concretely.

// ── Page state ────────────────────────────────────────────────────────
/** Which wiki is being browsed — resolved once at boot from the injected
 *  canonical name (else the raw query) by the shared rule in `wiki-param.ts`,
 *  which `wiki-start-cards.ts` re-uses for its un-wired default. Empty =
 *  default/env. */
let WIKI!: string;
/** Where this wiki lives ON DISK — injected by the server, `null` when it named
 *  no servable root. Only the breadcrumb's ⧉ Copy path reads it, and like `WIKI`
 *  it is a boot-time fact: switching wiki is a full navigation. */
let WIKI_ROOT!: string | null;
/** This wiki's registry name — the requested one, which the answer, new-since
 *  and Agent consumers send as `wiki`. */
let FIND_SELF_WIKI!: string;
/** The name Everywhere rows carry for this wiki's root (the first registry
 *  entry on it). Only the palette reads it; never send it as `wiki`. */
let FIND_ROWS_WIKI!: string;
/** Append the active `wiki` param to a URL so every /api/wiki/* fetch stays on-wiki. */
function withWiki(url: string): string {
  return withWikiParam(url, WIKI);
}
/** Build a shareable in-page URL that preserves the active wiki AND the active
 *  facet filters (`articleUrl`) — the rail stays narrowed when an article
 *  opens, so a URL without them would describe a different screen. */
function pageUrl(name: string): string {
  return articleUrl(WIKI, "page", name, filters.project, filters.jira, displayState());
}
/** Collision-proof shareable URL keyed by the page's exact relPath — used for
 *  pages opened via the Atlas tab so Back/reload/share re-resolve the SAME page
 *  even on a wiki with same-stem pages in different folders (the `?page=` name
 *  route resolves first-stem-match). Carries both facets for the same reason. */
function pageUrlByRelPath(relPath: string): string {
  return articleUrl(WIKI, "relPath", relPath, filters.project, filters.jira, displayState());
}

// ── Graph mode state ──────────────────────────────────────────────────
/**
 * Graph mode is URL state only (`display=graph`, `issue=`; see `wiki-filter.ts`):
 * read at boot and on popstate, written on every toggle and re-root, carried by
 * every article URL, never stored per wiki. A rail or wikilink click keeps the
 * mode and re-roots on the page it opens (`issue` cleared); Focus here on an
 * issue node roots at the issue.
 */
let graphMode = false;
/** `tracker:KEY` when the graph is rooted at an issue, else `""` (the open page). */
let graphIssue = "";
/** The lanes and depth the reader picked; `null` ⇒ the scope's defaults. Not
 *  URL state: a shared link opens at the defaults. */
let graphLevel: GraphLevel | null = null;
let graphDepth: number | null = null;
/** Sequence guard for the graph fetch — a fast re-root must not paint an older answer. */
let graphSeq = 0;
/** The in-flight graph fetch, aborted when a newer one starts or the graph goes. */
let graphAbort: AbortController | null = null;
/** The graph on screen, for hover and the card, and its adjacency (built once
 *  per drawn graph). */
let graphData: GraphPayload | null = null;
let graphAdj: GraphAdjacency | null = null;
let graphResize: ResizeObserver | null = null;
/** The node whose neighbourhood is lit, and the node whose card is open. */
let graphLitId: string | null = null;
let graphCardId: string | null = null;
/** The article's scroll position when graph mode came on, restored when it goes. */
let readingScrollTop = 0;

/** Does this wiki name a tracker? Graph mode exists only there, and never in the chat's source panel. */
function hasTracker(): boolean {
  return !wikiPanelFlag() && Object.keys(trackerLabels).length > 0;
}
function displayState(): DisplayState {
  return graphMode && hasTracker() ? { graph: true, issue: graphIssue } : { graph: false, issue: "" };
}
function syncDisplayFromUrl(): void {
  const d = readDisplayParams(location.search);
  graphMode = d.graph;
  graphIssue = d.issue;
}

let allPages: WikiListing[] = [];
/** Has any listing arrived? Before it, the find palette says "Loading". */
let pagesLoaded = false;
/** Why the boot request for the listing failed, as the first page says it (HTML); null while it has not. */
let pagesError: string | null = null;
/** The state of the copy the shown listing was read from, when it is a mirrored wiki's and not up to date. */
let pagesMirror: WikiPagesResponse["mirror"];
const listState = (): ListState => (pagesLoaded ? listStateOf(allPages.length, pagesMirror) : pagesError !== null ? "failed" : "loading");
/** What the address asks for is drawn before the listing: the first page's panel, and a page beside a chat answer. */
const drawsBeforePages = (): boolean => hasStartSide() || wikiPanelFlag();
/** The listing has not come, where that is so. False on any other wiki, also while its listing is late. */
const waitsForPages = (): boolean => drawsBeforePages() && !pagesLoaded;
/** The server's index-scan instant from `/api/wiki/pages`, kept solely to anchor the
 *  recency reads' `now` (see `recencyNow`). Null until the listing lands / on a
 *  degraded response. */
let scannedAtMs: number | null = null;
/**
 * The `now` every recency read on this page must use — the viewer's clock anchored
 * forward to the server's scan instant (`anchorNow`).
 *
 * This is not a nicety: `wiki-filter.ts`'s future-date guard drops any date more than
 * 48 h ahead of the `now` it is given, and this bundle runs on the VIEWER's machine.
 * A viewer clock set >48 h behind would therefore make EVERY frontmatter stamp in the
 * wiki look implausible at once, collapsing the whole listing onto its git/mtime
 * floors with nothing on screen to explain it. Read fresh per call (not captured at
 * boot) so a long-open tab's dates keep tracking real time.
 */
function recencyNow(): number {
  return anchorNow(Date.now(), scannedAtMs);
}
/**
 * The relPath of the page currently rendered in the article pane — the identity
 * the active-row test prefers (`isActivePage`).
 *
 * `currentName` cannot answer "is this row the open page?" on a wiki with
 * same-stem pages: the memory wiki's 30 `MEMORY.md` hubs all have the name
 * `MEMORY`, so opening one drew every one of them active. Assigned from the page
 * RESPONSE (like `currentName`), and cleared with it, so it can never describe a
 * page other than the one on screen. Written only through `setCurrentRelPath`.
 */
let currentRelPath: string | null = null;
/** The one writer of `currentRelPath`. The shown page changing is what ends a
 *  Check that belongs to another page (A9), on every route off it: another
 *  page, an explainer, the start view, an Ask answer, an issue graph; the
 *  STALE tab follows it (`staleFollowShownPage`). Which view is shown, and so
 *  whether a late response may paint, is `enterView`'s token (R2B4). */
function setCurrentRelPath(relPath: string | null): void {
  currentRelPath = relPath;
  staleFollowShownPage(relPath);
}
/**
 * The open page's content hash, from the `/api/wiki/page` response that
 * rendered it — the series editor's CAS base for that one page.
 *
 * Kept in step rather than re-fetched: every series write answers the hash of
 * the bytes it left on disk, so the editor's own write updates this instead of
 * staling it. Any OTHER writer (a hand edit, the stamper, the other machine)
 * stales it, and the CAS answers 409 — which is the honest outcome and what the
 * popover reports.
 */
let currentPageHash: string | null = null;
/**
 * The `near` map of the page whose response last rendered, keyed by that page's
 * relPath — the find palette boosts by it only while that page is still the
 * open one, so an explainer or the start view (no page response) ranks with no
 * closeness at all rather than with the previous page's.
 */
let currentNear: { relPath: string; near: Record<string, number> } | null = null;
/**
 * The listing of the page currently rendered in the article pane — stamped by
 * `renderBreadcrumb`, which every article render path calls.
 *
 * Kept beside `currentName` rather than derived from `allPages`, because the
 * single-page `/api/wiki/page` response is the ONLY payload carrying `desc` (the
 * hot listing strips it — see `toListing`'s `includeDesc`), and `desc` is what
 * the Discuss popover shows as its question hint. Looking the page up in
 * `allPages` would silently lose it.
 */
let currentArticle: WikiListing | null = null;
/** True from the moment a page navigation is requested until its response (or
 *  error) lands. `currentName` is only assigned from that response, so this is the
 *  only signal that the pane is "about to be an article" — see `viewStateOf`. */
let navInFlight = false;
const filters: WikiFilters = {
  q: "",
  domain: "",
  folder: "",
  type: "",
  tag: "",
  status: "",
  followups: "",
  waiting: "",
  project: "",
  jira: "",
};
/** Which overview tab is showing. Set from the URL's `view=` (else the per-wiki
 *  stored value) at boot — on EVERY boot, an article deep link included, since
 *  the crumb's href is computed from it — and on popstate (`syncStartTabFromUrl`),
 *  and stored on every tab click, so Back from an article and a reload both land
 *  on the tab the reader left, and an Atlas link is a link. */
let startTab: StartTab = DEFAULT_START_TAB;

function syncStartTabFromUrl(): void {
  startTab = readSliceStartTab(
    resolveStartTab(new URLSearchParams(location.search).get(START_VIEW_PARAM), readStartTab(WIKI)),
    wikiToolsFlag(),
    staleTabAvailable(),
  );
}
/** The overview URL for the CURRENT wiki + tab — what the breadcrumb crumb links
 *  to and what a return-to-overview pushes.
 *
 *  The active project rides along, exactly as `view=` does: the filter is still
 *  set when the reader lands back on the overview and the rail is still narrowed
 *  by it, so an overview URL that dropped it would describe a screen nobody is
 *  looking at. It does NOT leak into the remembered wiki home — `writeLastWiki`
 *  stores the wiki's NAME, never a URL, so the nav's Wiki link keeps opening the
 *  whole wiki. */
function currentStartUrl(): string {
  return urlWithJira(urlWithProject(startUrl(WIKI, startTab), filters.project), filters.jira);
}

/**
 * Write `filters.project` into the address bar, in place.
 *
 * `replaceState`, never `pushState`: a facet is not a navigation, and the tab
 * switch above already established that shape for the reader's other piece of
 * overview state. In PLACE rather than through `currentStartUrl()` because the
 * chip row is on screen while an ARTICLE is open — replacing the URL with the
 * overview's would navigate the address bar off the `?relPath=` being read.
 *
 * Guarded on the param's CURRENT value rather than on the rebuilt string, so a
 * no-op change cannot rewrite (and thereby re-encode) the reader's other params
 * — `projectParamNeedsRewrite`, which also answers "yes" for a present-but-blank
 * param that a raw string compare read as equal to "no filter". `location.hash`
 * rides along HERE: this writer edits the URL in place, so the reader's anchor
 * survives a chip click. It is not a property of the page's other writers — the
 * tab click and `goToStart` both build from `currentStartUrl()`, which carries
 * no hash, so a Timeline click after a chip click drops the anchor (pre-existing,
 * out of scope for this PR).
 */
function writeProjectParam(): void {
  if (!projectParamNeedsRewrite(location.search, filters.project)) return;
  history.replaceState(
    history.state,
    "",
    location.pathname + searchWithProject(location.search, filters.project) + location.hash,
  );
}

/**
 * Adopt the project filter a freshly landed listing implies — the ONE place
 * `filters.project` is set from anywhere but a click.
 *
 * `boot` (the first render, a boot heal, and popstate) reads the ADDRESS BAR:
 * the deep link is what the reader asked for. Every later adopt re-validates the
 * filter the reader has since set instead — see `projectFilterAfterListing`; it
 * ran as a URL re-read on every refresh and on the `applyPendingPages()` at the
 * top of each navigation, which is a wipe.
 *
 * A value this wiki does not know is cleared AND taken out of the URL either
 * way, so a stale link renders the whole wiki with nothing highlighted rather
 * than an empty list under an unrepresentable filter.
 */
function adoptProjectFilter(boot: boolean): void {
  const raw = new URLSearchParams(location.search).get(PROJECT_PARAM);
  if (waitsForPages()) return void (filters.project = raw ?? ""); // judged when the listing comes
  filters.project = projectFilterAfterListing(boot, raw, filters.project, projects);
  writeProjectParam();
}

/** `writeProjectParam`'s twin for `?jira=` — same in-place `replaceState`, same
 *  guard on the param's CURRENT value, same hash preservation. */
function writeJiraParam(): void {
  if (!jiraParamNeedsRewrite(location.search, filters.jira)) return;
  history.replaceState(
    history.state,
    "",
    location.pathname + searchWithJira(location.search, filters.jira) + location.hash,
  );
}

/** `adoptProjectFilter`'s twin: the address bar leads at BOOT (and on popstate),
 *  the reader's own filter is re-validated on every later listing, and a key this
 *  wiki does not know is cleared AND dropped from the URL. */
function adoptJiraFilter(boot: boolean): void {
  const raw = new URLSearchParams(location.search).get(JIRA_PARAM);
  if (waitsForPages()) return void (filters.jira = raw ?? "");
  filters.jira = jiraFilterAfterListing(boot, raw, filters.jira, jiraKeys);
  writeJiraParam();
}

/** Keep the wiki-crumb hrefs in step with the facets. They are built once per
 *  render, so after a chip click a middle-click or copy-link would hand over
 *  the filter the reader had before it. Every crumb: the hidden breadcrumb
 *  keeps its old one while the effort page shows its own, and the effort
 *  page's Efforts links go to the same overview. The first page's panel has
 *  links of the same kind: the chip rows, Back and Forward reach it here. */
function refreshCrumbHref(): void {
  document.querySelectorAll(".wiki-bc-wiki, #wikiEffortPage [data-effort-home]").forEach((crumb) => crumb.setAttribute("href", currentStartUrl()));
  refreshStartSide();
}
/**
 * Return to the overview from wherever the reader is — the breadcrumb's wiki
 * crumb and the rail's coverage footer. Pushes the
 * overview URL so the address bar stops showing the article just left. The
 * guard is on what the URL DENOTES (`sameStartUrl`), not on the view state and
 * not on the string: an Ask answer shows with the overview URL already in place
 * (a push there made the next Back a no-op), an article that failed to load
 * reads as "start" with the article's URL still up, and a bare boot URL with a
 * stored tab spells the same overview differently from `currentStartUrl()`.
 * The second clause is the byte-identical case the first cannot see: storage
 * is read at CLICK time, and another tab may have changed it since this one
 * booted, so the bar can read as "another tab" while the URL about to be pushed
 * is the one already there.
 */
function goToStart(): void {
  closeRailPanel();
  const target = currentStartUrl();
  // `sameStartUrl` reads an `?effort=`, `?area=` or `?quiz=1` URL as the
  // overview it sits on, so those views' way home must push explicitly.
  const here = new URLSearchParams(location.search);
  const offStart = here.has(EFFORT_PARAM) || here.has(AREA_PARAM) || quizFromUrl(here);
  if (
    offStart ||
    (!sameStartUrl(location.search, WIKI, startTab, readStartTab(WIKI), wikiToolsFlag(), staleTabAvailable()) &&
      location.pathname + location.search !== target)
  ) {
    history.pushState({}, "", target);
  }
  renderStart();
  // A visit to the home reads the summary afresh (D31).
  loadStaleSummary();
}

// ── Start-view cards (What's new · Index coverage · reindex) ──────────
// The three cards, their module state and the reindex poller live in
// `wiki-start-cards.ts`; only their entry points are called from here —
// `mountStartCards` from `renderStart`, the three loaders from the click
// delegate. Wired once, at module scope, with the two things they need from the
// shell: the on-wiki URL builder and a lookup over the live page listing.

/** Map a coverage relPath back to a wiki page name so a missing page can link
 *  into the reader (loadPage keys off the stem name). Matches on the same posix
 *  + lowercase rule the store uses (NFC differences fall back to plain text). */
function relPathToName(relPath: string): string | null {
  const key = relPath.replace(/\\/g, "/").toLowerCase();
  const hit = allPages.find((p) => (p.relPath || "").replace(/\\/g, "/").toLowerCase() === key);
  return hit ? hit.name : null;
}

function sortMode(): WikiSortMode {
  return (document.getElementById("wikiSort") as HTMLSelectElement).value as WikiSortMode;
}

/**
 * Show or hide the "Worked on" sort option for the wiki whose listing just
 * arrived.
 *
 * Three states, and the third is why `matched: 0` and an ABSENT coverage are not
 * the same answer:
 *
 *  - `matched > 0` ⇒ the option is offered.
 *  - `matched === 0` ⇒ hidden. Every page would fall back to its update date, so
 *    the mode is "Recently updated" relabelled. The corpus that shape was
 *    measured on is named once, in `WikiIndex.workedCoverage` (`src/wiki/store.ts`).
 *  - ABSENT (a cold memo, an unreachable ledger, an older server) ⇒ LEFT AS IS.
 *    Nothing is known yet, and hiding on that is a verdict the data did not give.
 *
 * On a hide it also walks the select back to `updated` when `worked` was
 * selected — the reader switches wikis without a reload, and a select stuck on a
 * hidden option sorts by a mode with no control on screen to leave it.
 */
function applyWorkedSortOption(coverage: WikiPagesResponse["workedCoverage"]): void {
  const select = document.getElementById("wikiSort") as HTMLSelectElement | null;
  const option = select?.querySelector<HTMLOptionElement>('option[value="worked"]');
  if (!select || !option) return;
  const workedShown = coverage && typeof coverage.matched === "number" ? coverage.matched > 0 : null;
  if (workedShown !== null) {
    option.hidden = !workedShown;
    const was = workedAxisOn;
    workedAxisOn = workedShown;
    // Related work's ages mark their source on this axis too.
    if (was !== workedAxisOn) repaintRelatedBlock();
  }
  // "Worked on" is the default where it is offered; a sort the reader picked
  // (this tab, or stored for this wiki) wins. `resolveSortMode` owns the rules.
  select.value = resolveSortMode({
    current: select.value as WikiSortMode,
    stored: readSort(WIKI),
    touched: getSortTouched(),
    workedShown,
  });
}

/** The last listing said the ledger covers pages on this wiki — what lets the
 *  article header name a worked day, or say no session wrote the page. */
let workedAxisOn = false;
const headerDatesOf = (m: WikiListing) => pageHeaderDates(m, recencyNow(), { ledger: workedAxisOn, ledgerAsOfMs: workedGate?.asOfMs });
/** The listing's `waitsCounted`: the Your work strip's wait cells apply here. */
let waitsCounted = false;

// ── Breadcrumb bar (above the article) ────────────────────────────────
// Shows "wiki / folder / page · updated" for the open page and hosts the
// Explain affordance (a button shown only while a selection exists — see the
// Select-to-Explain section). Hidden on the start view and on Ask answers.
type BarReader = { idLabels?: IdLabels };
/** Set while a page drawn with no listing stands: its bar and its head, drawn again whole from
 *  the listing that has come ({@link drawnAgain}). What the reader and the page's own parts did there stays. */
let redrawBar: (() => void) | null = null;
let redrawHead: (() => void) | null = null;
function drawnAgain(root: Element | null, again: (fresh: DocumentFragment) => ParentNode, html: () => string): (() => void) | null {
  if (!root || !waitsForPages()) return null;
  const put = holdDrawn(root);
  return () => {
    const fresh = document.createElement("template");
    fresh.innerHTML = html();
    put(again(fresh.content));
  };
}
const articleHead = () => document.querySelector("#articleWrap > .wiki-article-head");

function renderBreadcrumb(m: WikiListing, reader?: BarReader): void {
  // A page render starts over: the previous page's provenance load is not wanted.
  abortProvLoad();
  // Off until this page's payload says its wiki offers it (Discuss P1).
  setDiscussHandoffEnabled(false);
  const el = document.getElementById("wikiBreadcrumb");
  // Navigating to a DIFFERENT page invalidates an open article popover: it still
  // targets the page the reader just left, and its anchor button has been
  // detached by this very render. Close it rather than let Send file the question
  // against the wrong article.
  // (The decision itself is `shouldCloseArticleChatOnNavigate`, inside the dialog
  // module — it reads the live dialog state, which no longer lives here.)
  closeChatOptionsIfNavigatingAway(m.relPath);
  // Same rule for the Share dialog, and it needs its own call: the scrim eats a
  // pointer click on a list row (so that path dismisses it for free), but Back /
  // popstate involves no click at all and left it open over the new article,
  // still targeting — and about to summarize — the page the reader had left.
  // Keyed on relPath (`shareNavigationKey`): under the NAME, moving between two
  // same-stem pages left the dialog open and still aimed at the page just left.
  closeShareDialogOnNavigate(m.relPath || m.name);
  // A walkthrough panel belongs to the page it was opened on.
  closeWalkthroughOnNavigate(m.relPath || null);
  closeKeySheet(); // the keys sheet: its words are this page's language
  // The answer export belongs to the page that mounted it; the markdown path
  // mounts it again after this render, an explainer never does.
  unmountAnswerExport();
  // Stamped even when there is no breadcrumb node: it is the "which page is open"
  // answer for the Discuss popover, and every render path funnels through here.
  currentArticle = m;
  // A new page's neighbours aren't known until its `/api/wiki/page` response
  // lands, and the PREVIOUS page's are wrong the moment this render runs.
  clearOutgoingTitles();
  if (!el) return;
  el.innerHTML = breadcrumbHtml(m, reader);
  redrawBar = drawnAgain(el, (fresh) => fresh, () => breadcrumbHtml(m, reader));
  wireBarMore(el);
  el.style.display = "flex";
}

function breadcrumbHtml(m: WikiListing, reader?: BarReader): string {
  const crumbs: string[] = [];
  // The wiki crumb is the way BACK to the overview (Hubs / Timeline / Atlas):
  // before it was an anchor the only routes there were browser Back and the
  // coverage footer. The href is the real overview URL so middle-click/copy
  // work; the click delegate intercepts a plain click into `goToStart`.
  crumbs.push(
    '<a class="wiki-bc-wiki" href="' + esc(currentStartUrl()) + '" title="' + frameWords().backToOverview + '">' +
      '<span aria-hidden="true">⌂</span> ' +
      esc(WIKI || "Wiki") +
      "</a>",
  );
  const folder = pageFolder(m);
  const folderCrumb = folder && folder !== ROOT_FOLDER ? folderLabelOf(folder, folderLabels) : "";
  if (folder && folder !== ROOT_FOLDER) {
    // The folder's LABEL, matching the facet — the raw segment is the mangled
    // project dir on the `memory` wiki and unreadable in a breadcrumb.
    crumbs.push('<span class="wiki-bc-folder">' + esc(folderCrumb) + "</span>");
  }
  // The DISPLAYED title: the crumb before this one is the folder LABEL, which on
  // the memory wiki is the project and on mimir is `projects` — so a bare `MEMORY`
  // here leaves the trail reading `memory / muninn / MEMORY` on 30 pages and
  // `mimir / projects / architecture` on three. `displayTitleOf` repeats the
  // discriminator where the store computed one, which is exactly where it is
  // needed.
  crumbs.push('<span class="wiki-bc-cur">' + esc(breadcrumbLeaf(m, folderCrumb)) + "</span>");
  // BOTH dates, each labelled — unlike a list row, which shows the one date it sorted
  // on. `pageHeaderDates` owns which slots appear; the "no known edit" case yields a
  // creation date only, so the header never asserts an edit the history doesn't record.
  // With the ledger on, a `worked` slot names the day the last agent session wrote
  // the page; `updated` then appears only as a change after that session, or as
  // the fallback on a page no session wrote.
  const dates = headerDatesOf(m);
  // The quiet header: row 1 is the trail, the dates (every slot, or the one
  // date on a narrow bar), 💬 Discuss, the lens switch (`enhanceLens` puts it
  // before «Mer») and «Mer»; row 2 the tools «Mer» reveals in Overview; then
  // «Mer»'s row.
  const lang = railLanguage();
  const now = new Date(recencyNow());
  return (
    '<div class="wiki-bc-trail">' +
    crumbs.join('<span class="wiki-bc-sep">/</span>') +
    "</div>" +
    barDatesHtml(dates, lang, now) + barOneDateHtml(dates, lang, now) +
    // Take this page into a real chat thread: a primary action, on row 1 in
    // every lens — see `discussArticleBtnHtml`.
    discussArticleBtnHtml() +
    barMoreHtml(lang) +
    '<span class="wiki-bc-break" aria-hidden="true"></span>' +
    `<div class="wiki-bc-tools" id="${BAR_TOOLS_ID}">` +
    // ⧉ Copy path — first in the action cluster because it is about the trail to
    // its left, not about the page's content. Deliberately NOT in either
    // read-only selector list (`wiki-readonly-client.ts`): it spends no model
    // call, writes nothing and reaches no network at all, so it stays live on
    // the wiki this instance may only read — which is the one whose paths get
    // pasted into briefs most.
    copyPathBtnHtml(m) +
    // ⌖ Show in list — the rail's row for this page, beside Copy path for the
    // same reason: a utility about where the page is, not about its content.
    `<button class="wiki-bc-copy wiki-bc-locate" id="wikiLocateBtn" type="button" ` +
    `title="${frameWords().showInList}" aria-label="${frameWords().showThisInList}">⌖</button>` +
    // A selection's actions (Explain, Fact check, …) are the selection menu's
    // bar and right-click menu (`wiki-selection-menu.ts`, Discuss v2 PR 5).
    // Whole-article fact check (markdown pages + explainers), one of the tools.
    '<button class="wiki-bc-factcheck wiki-bc-factcheck-article" id="wikiFactcheckArticleBtn" lang="en" ' +
    'title="Fact-check this whole page against the web">🔎 Fact check</button>' +
    // Another article-level action: turn the page into a pasteable post.
    shareArticleBtnHtml() +
    // ⇪ Felles — publish to the melosys-felles bucket, on an allowlisted wiki only.
    (fellesPublishBin ? fellesBtnHtml(m.relPath, fellesSync?.markFor(m.relPath) ?? null) : "") +
    "</div>" +
    barMarksHtml(lang, reader?.idLabels) + keySheetTemplateHtml(lang, reader?.idLabels)
  );
}
function hideBreadcrumb(): void {
  abortProvLoad(); // no page open: its provenance load is not wanted either
  const el = document.getElementById("wikiBreadcrumb");
  if (el) el.style.display = "none";
  unmountAnswerExport(); // an Ask answer, the start view or an issue graph: no page
  closeWalkthroughOnNavigate(null);
  closeKeySheet();
  releaseBar(el); // «On this page» and the title watch (D4, D7)
  // No page is open any more, so there is nothing for the Discuss button to act
  // on. Leaving the last page stamped here is the stale-state trap: the button is
  // hidden with the breadcrumb, but every other path that reads `currentArticle`
  // would still be handed a page the reader is no longer on.
  currentArticle = null;
  clearOutgoingTitles();
  setDiscussHandoffEnabled(false); // start, issue graph, Ask answer, effort page: panel closed
}

// ── Middle pane: article / start view ─────────────────────────────────
/** One hub grid of cards from a pre-sorted page list. */
function hubGridHtml(heading: string, pages: WikiListing[]): string {
  let html = `<h2>${heading}</h2><div class="wiki-hub-grid">`;
  pages.forEach((p) => {
    html +=
      `<div class="wiki-hub-card${p.culled ? " culled" : ""}" data-page="${esc(p.name)}" data-relpath="${esc(p.relPath)}">` +
      `<div class="wiki-hub-title">${esc(displayTitleOf(p))}${p.culled ? " " + cullMarkHtml() : ""}</div>` +
      `<div class="wiki-hub-sub">${frameWords().hubLinks(p.backlinkCount)}</div>` +
      `</div>`;
  });
  return html + "</div>";
}

function hubsHtml(): string {
  // Wikis with a real ontology (≥2 non-note types) get per-type hub sections, one
  // per non-note type the wiki actually carries (jarvis: concept/entity/source/…;
  // mimir: subsystem/plan/report/…). Wikis that are all `note` (plain markdown, no
  // frontmatter `type`, no config) fall back to a single cross-type "by connections"
  // hub. `esc` the heading — custom labels come from a wiki's `.wiki-reader.json`.
  const pages = railPages();
  if (hasTypedHubs(pages)) {
    let html = "";
    hubTypeList(pages, typeOrder, defaultType).forEach((t) => {
      const top = topPages(pages, (p) => p.type === t, 12);
      if (!top.length) return;
      html += hubGridHtml(esc(frameWords().hubHead(typeLabel(t))), top);
    });
    if (html) return html;
    // No typed section had pages — fall through to the cross-type hub.
  }
  const top = topPages(pages, (p) => p.backlinkCount > 0, 12);
  if (!top.length) {
    // Linked pages that are all retired are held back, not absent: offer them
    // rather than claim the wiki has no links.
    if (!showRetired() && allPages.some((p) => p.culled && p.backlinkCount > 0)) {
      return `<div class="wiki-conn-empty">${retiredRevealHtml(allPages.filter((p) => p.culled).length)}</div>`;
    }
    return `<div class="wiki-conn-empty">${frameWords().hubNone}</div>`;
  }
  return hubGridHtml(frameWords().hubHeadAll, top);
}

function timelineHtml(): string {
  // The rows' own pool, query included: a search reaches a retired page here too.
  const groups = timelineGroups(filterPages(railPool(allPages, showRetired(), filters.q), filters), recencyNow());
  const dates = Object.keys(groups).sort().reverse();
  if (!dates.length) {
    return `<div class="wiki-conn-empty">${frameWords().timelineNone(listState())}</div>`;
  }
  let html = "";
  dates.forEach((d) => {
    const items = groups[d]!;
    items.sort((a, b) =>
      a.kind === b.kind ? a.p.title.localeCompare(b.p.title) : a.kind === "new" ? -1 : 1,
    );
    let news = 0;
    let upds = 0;
    items.forEach((it) => {
      if (it.kind === "new") news++;
      else upds++;
    });
    html +=
      `<div class="wiki-day">${esc(d)} <span>· ` +
      (news ? frameWords().nNew(news) : "") +
      (news && upds ? " · " : "") +
      (upds ? frameWords().nUpdated(upds) : "") +
      `</span></div>`;
    items.forEach((it) => {
      html +=
        `<div class="wiki-tl-item" data-page="${esc(it.p.name)}" data-relpath="${esc(it.p.relPath)}">` +
        `<div class="wiki-tl-kind ${it.kind}">${it.kind === "new" ? "+" : "~"}</div>` +
        `<div class="wiki-type-dot type-${esc(it.p.type)}"></div>` +
        `<div class="wiki-tl-title">${esc(displayTitleOf(it.p))}</div>` +
        `</div>`;
    });
  });
  return html;
}

function startBodyHtml(): string {
  if (startTab === "atlas") return atlasBodyHtml();
  if (startTab === "stale") return staleHomeBodyHtml(getStaleSummary());
  return startTab === "hubs" ? hubsHtml() : timelineHtml();
}

/** The per-type counters above the start view's tabs. Derived straight from
 *  `allPages`, so a refreshed listing has to repaint them — a stale "10 Concepts"
 *  above an 11-row list is exactly the staleness this refresh exists to kill. */
function startStatsHtml(): string {
  const counts = typeCounts(railPages(), "");
  let html = "";
  connectionTypeOrder(Object.keys(counts), typeOrder).forEach((t) => {
    if (!counts[t]) return;
    html += `<div class="wiki-stat"><b>${counts[t]}</b><span>${esc(typeLabel(t))}</span></div>`;
  });
  return html;
}

function refreshStartStats(): void {
  const el = document.getElementById("wikiStartStats");
  if (el && getCurrentName() === null) el.innerHTML = startStatsHtml();
}

/** The start view's way to the map: a link and not a tab, since it leaves the reader for a page of its own. */
const mapLinkHtml = () => (wikiToolsFlag() && pageMapListed ? `<a class="wiki-tab" href="${esc(withWiki("/wiki/map"))}" lang="en">Map</a>` : "");

/** The link follows a new listing alone: the tabs beside it, and a focus on one, stay. */
function refreshMapLink(): void {
  const tabs = document.querySelector(".wiki-start .wiki-tabs"), link = tabs?.querySelector("a"), html = mapLinkHtml();
  if (link && !html) link.remove();
  else if (!link && html) tabs?.insertAdjacentHTML("beforeend", html);
}

/** Re-render the hubs/timeline area in place when filters change on the start view.
 *  The Atlas tab isn't filter-driven (it reads its own `/api/wiki/atlas`
 *  projection), so a filter change must NOT wipe its built canvas + selection.
 *  That early return is load-bearing for the background listing refresh too: an
 *  adopt must not wipe an in-progress Atlas exploration. The accepted cost is that
 *  the Atlas projection stays frozen at whatever it was built from until the next
 *  tab switch rebuilds it — which is also when it reads the `Show retired` pool
 *  (`atlasDeps().cull`), since the toggle is off screen on the Atlas tab. */
function refreshStartBody(): void {
  const el = document.getElementById("startBody");
  if (!el || getCurrentName() !== null) return;
  if (startTab !== "atlas") el.innerHTML = startBodyHtml();
}

/** What the Atlas reads from the reader, retired pages included. Atlas passes
 *  (relPath, name); the name is dropped — the relPath is authoritative and
 *  drives the collision-proof history round-trip. */
function atlasDeps(): AtlasDeps {
  return {
    withWiki,
    openPage: (relPath) => loadPageByRelPath(relPath),
    wiki: WIKI,
    cull: () => atlasCullOf(allPages, !showRetired(), cullLabels().marker),
  };
}

/** Atlas gets the full viewport while its tab is active on the start view —
 *  the left browse pane + right rail collapse (`.atlas-full` on the layout,
 *  styled in wiki-page.ts). Restored on tab switch / page open. Toggled BEFORE
 *  initAtlas builds so the canvas lays out (and draws edges) at final width. */
function setAtlasFull(on: boolean): void {
  const layout = document.querySelector(".wiki-layout");
  if (layout) layout.classList.toggle("atlas-full", on);
}

/** Show the home's `name` tab (a tab click, or the Stale line's Show). */
function switchStartTab(name: string | null): void {
  startTab = readSliceStartTab(resolveStartTab(name, null), wikiToolsFlag(), staleTabAvailable());
  writeStartTab(WIKI, startTab);
  // REPLACE, never push: Back from the overview should leave it, not walk
  // through every tab the reader tried.
  history.replaceState(history.state, "", currentStartUrl());
  renderStart();
}

function startSideDeps(): StartSideDeps {
  return { withWiki, hrefOf: pageUrlByRelPath, pages: () => (pagesLoaded ? allPages : pagesError !== null ? "failed" : "loading") };
}

/** Does the address open the wiki's first page? Read at boot, before the page list. */
function opensFirstPage(): boolean {
  const p = new URLSearchParams(location.search);
  return !p.get("relPath") && !p.get("page") && !p.get("issue") && !quizFromUrl(p) && effortFromUrl(p) === null && areaFromUrl(p) === null;
}

/** The first page while there is no page list: on its way, or why it failed. */
function paintStartWithoutPages(): void {
  const putSideBack = holdStartSide(startSideDeps());
  document.getElementById("articleWrap")!.innerHTML = `<div class="wiki-empty-state">${pagesError ?? frameWords().loadingWiki}</div>`;
  putSideBack();
}

function renderStart(): void {
  // Returning to the browse view is the moment a page set stashed during reading
  // becomes safe to apply — before anything below reads `allPages`.
  applyPendingPages();
  // No article and no graph (its URL carries no `display=`; Back restores it).
  enterView("start");
  if (hasStartSide()) endViewFocusMode();
  if (waitsForPages()) paintStartWithoutPages();
  else drawStart();
}

/** The first page and the list beside it. Not a new view: also under a page on its way. */
function drawStart(): void {
  let html =
    `<div class="wiki-start"><div class="wiki-article-head"><h1>${frameWords().startTitle}</h1>` +
    `<div class="wiki-meta-row"><span class="wiki-dates">${frameWords().startIntro}</span></div></div>` +
    // An areas wiki's «All areas» table (plan muninn-fag-wiki-areas, P4b): `?wiki=` with no `?area=`.
    areasOverviewSlotHtml() +
    '<div id="wikiWorkCard" lang="en" class="wiki-whatsnew wiki-workcard" style="display:none"></div>' +
    '<div id="wikiWhatsNew" lang="en" class="wiki-whatsnew" style="display:none"></div>' +
    '<div id="wikiIndexCard" lang="en" class="wiki-index-card" style="display:none"></div>' +
    // The Stale check's line (PR 2b), beside the Index card rather than in
    // it: that card hides on a wiki with no search collections.
    (staleTabAvailable() ? `<div id="wikiStaleHome" lang="en" class="wiki-stale-home">${staleHomeLineHtml(getStaleSummary())}</div>` : "") +
    '<div class="wiki-start-stats" id="wikiStartStats">' +
    startStatsHtml();
  html +=
    "</div>" +
    '<div class="wiki-tabs">' +
    `<button class="wiki-tab${startTab === "hubs" ? " active" : ""}" data-tab="hubs">${frameWords().hubs}</button>` +
    `<button class="wiki-tab${startTab === "timeline" ? " active" : ""}" data-tab="timeline">${frameWords().timeline}</button>` +
    (wikiToolsFlag() ? `<button class="wiki-tab${startTab === "atlas" ? " active" : ""}" data-tab="atlas" lang="en">Atlas</button>` : "") +
    (staleTabAvailable() ? `<button class="wiki-tab${startTab === "stale" ? " active" : ""}" data-tab="stale" lang="en">Stale</button>` : "") +
    mapLinkHtml() +
    "</div>" +
    `<div id="startBody"${startTab === "atlas" || startTab === "stale" ? ' lang="en"' : ""}>${startBodyHtml()}</div></div>`;
  const putBoxBack = holdStartBox({ wiki: WIKI, hrefOf: pageUrlByRelPath, go: (url) => location.assign(url), home: goToStart });
  const putSideBack = holdStartSide(startSideDeps());
  document.getElementById("articleWrap")!.innerHTML = html;
  putBoxBack();
  setAtlasFull(startTab === "atlas");
  // The Atlas tab lazy-loads its projection into the placeholder just inserted.
  if (startTab === "atlas") initAtlas(atlasDeps());
  if (!putSideBack()) {
    document.getElementById("connBody")!.innerHTML =
      `<div class="wiki-conn-empty">${frameWords().selectPage}</div>`;
  }
  // Re-attach the "what's new" and index-coverage cards: cached render reused on
  // a tab switch, otherwise a single lazy fetch each, so neither ever blocks the
  // page list from rendering. Both routes are outside the read slice.
  if (wikiToolsFlag()) mountStartCards();
  // No summary fetch here: a start-tab switch is no visit. The visits
  // (goToStart, Back to the home, boot) fetch it themselves (D31).
  renderList();
}

// ── Article head: the project hub chip and the series strip ──────────
// (The STALE tab and the stale counts: `wiki-stale-controller.ts`.)

/**
 * The article header's one project affordance: on a project's own hub page,
 * "N pages about <project>" — a way into the rest of it from the page a reader
 * most often lands on first.
 *
 * Rendered ONLY there (`projectHubPage`), and deliberately not on every page
 * carrying a project: a chip on all 497 pages of a wiki is furniture, while the
 * hub page is the one place "there is more of this" is news. `N` comes from the
 * wiki-wide `projects` map — the same number the chip row shows unscoped — so a
 * 0 (a project the listing no longer counts) renders nothing rather than an
 * affordance that would filter to an empty list.
 */
function projectHubChipHtml(m: WikiListing): string {
  const project = projectHubPage(m);
  if (!project) return "";
  const n = projects[project] || 0;
  if (!n) return "";
  return (
    `<button type="button" class="wiki-project-hub" data-project-hub="${esc(project)}"` +
    ` title="${frameWords().projectPagesTitle}">${esc(frameWords().projectPages(n, project))}</button>`
  );
}

/** The card under the head (D11–D13, `wiki-head-card.ts`): the page's effort,
 *  or its series, from the listing the rail holds and the cached work map. */
function seriesStripHtml(m: WikiListing): string {
  // D11: with no map yet the series card stands, and the card repaints when the
  // map lands (one shared GET), if the same view and page are still open. Every
  // head render asks: an article, an explainer, a series write's repaint.
  const view = viewToken(), rel = normalizeRel(m.relPath);
  const map = headCardMap(withWiki, () => {
    if (viewIsLive(view) && currentRelPath && normalizeRel(currentRelPath) === rel) repaintHeadCard();
  });
  return headCardHtml(headCardInput({ page: m, pages: allPages, now: recencyNow(), map, hrefFor: pageUrlByRelPath, editable: seriesEditable() && canEditSeriesPage(m.relPath) }));
}

/** The open page as loaded, the snapshot both series writers compare its
 *  fresh base with (`writeSeriesUnlessOpenChanged`). */
function openPageAtLoad(): OpenPageAtLoad {
  return { relPath: currentRelPath, loadedHash: currentPageHash };
}

/** The open page keeps a CURRENT hash rather than a stale one when the
 *  reader's own series write moved it: the answer says where to. */
function adoptOwnSeriesHashes(hashes: ReadonlyMap<string, string>): void {
  for (const [rel, hash] of hashes) {
    if (currentRelPath && normalizeRel(currentRelPath) === normalizeRel(rel)) currentPageHash = hash;
  }
}

// ── Loading a page: the article head, explainers, the page fetch ──────
/**
 * The retired banner for the open page, or "". Reads `cullReason` and
 * `supersededBy`, which only the single-page payload carries — an explainer's
 * head renders from the listing first and gets its banner when that lands
 * (`placeRetiredBanner`). The server sends `supersededBy` only when the
 * successor resolves, so no link is drawn for an unresolved one; the title
 * comes from the listing, and the relPath stands in only when a listing older
 * than the page payload does not hold it yet.
 */
function retiredBannerHtml(m: WikiListing): string {
  if (!m.culled) return "";
  const rel = m.supersededBy;
  const hit = rel ? findPageByRelPath(allPages, rel) : undefined;
  return cullBannerHtml(
    m,
    rel ? { relPath: rel, title: hit ? displayTitleOf(hit) : rel, href: pageUrlByRelPath(rel) } : undefined,
  );
}

/** Re-render the banner in an already-painted head (the explainer path): the
 *  head drew it from the listing, which carries no reason or successor. */
function placeRetiredBanner(m: WikiListing): void {
  const head = document.querySelector("#articleWrap .wiki-article-head");
  if (!head) return;
  head.querySelector(".wiki-cull-banner")?.remove();
  const html = retiredBannerHtml(m);
  if (html) head.insertAdjacentHTML("afterbegin", html);
}

/**
 * Article-head block (title, badges, tags, dates, source link) — shared by
 * markdown pages and HTML explainers.
 *
 * `provenancePending` is the SINGLE-PAGE payload's flag and is therefore
 * optional: the explainer path renders this head before its `/api/wiki/page`
 * response lands (and an HTML explainer carries no frontmatter to stamp in the
 * first place), so it passes nothing and renders no strip. A page the stamper
 * has not touched carries no `provenancePending` key at all, which is the one
 * gate — never `false`, so there is no "is it set" question to get wrong. The
 * strip rendered here is the PLACEHOLDER; `loadProvStrip` fills it once the
 * page is on screen.
 */
export function articleHeadHtml(
  m: WikiListing,
  provenancePending?: boolean,
  lang: QuestionLanguage = DEFAULT_QUESTION_LANGUAGE,
  twins?: WikiPageDetail["twins"],
  areas?: WikiPageDetail["areas"],
): string {
  // Explainer-style subtitle under the H1 for blog pages that declared a
  // `description` (user text → escaped into innerHTML). Non-blog pages are unchanged.
  const subtitle =
    m.type === "blog" && m.description
      ? `<p class="wiki-subtitle">${esc(m.description)}</p>`
      : "";
  let head =
    // The disambiguated title where the store set one: a shared/reloaded link to
    // one of 30 same-stem pages must say WHICH one it landed on, and the
    // breadcrumb above shows the FIRST path segment, which on the memory wiki is
    // the folder label and on mimir is `projects` — neither is the discriminator.
    `<div class="wiki-article-head">${retiredBannerHtml(m)}<h1>${esc(displayTitleOf(m))}</h1>${subtitle}` +
    // The quiet header's status line, then «Om siden»: the meta row and the
    // provenance strip, which the lens opens or closes (`setAboutOpen`).
    statusLineHtml(m, lang, undefined, twins, pageAreasLineFor(areas, lang)) +
    aboutOpenTag() +
    `<div class="wiki-meta-row">` +
    metaChipsHtml(m); // less what the trail and the status line say (D10)
  head += headDatesHtml(m, headerDatesOf(m).worked, lang) + sourceUrlHtml(m); // «upd» drops on the worked day (D9)
  head += projectHubChipHtml(m);
  // The Stale check's pill (PR 2b), painted from the open page's report.
  // Their home while quiet; a flagging one moves to the status line (`placeHeadFlags`).
  if (staleTabAvailable()) head += `<span class="${FLAG_HOME_CLASS}"><span id="wikiStalePill" class="wiki-stale-pill-slot"></span><span id="wikiStatusDate" class="wiki-stale-pill-slot"></span></span>`;
  // Graph mode's toggle, on a wiki with a tracker only.
  if (hasTracker()) head += graphToggleHtml(displayState().graph);
  // The meta row closes first: the strip is a BLOCK under it (the Jira row plus
  // one line of cost), not another chip competing with the tags and dates.
  head += "</div>";
  // `jiraKeys` is the facet's membership set, and the strip's key is a SECOND
  // way into that facet — so the strip renders a control only for a key the
  // facet can actually serve (see `provStripHtml`).
  // The placeholder only where a strip is certain — see `provPendingHtml`.
  // A `prs:`-only page still fetches; its strip, if any, is inserted on arrival.
  if (provenancePending && provenanceStripCertain(m)) head += provPendingHtml(lang);
  head += "</div>"; // «Om siden»
  // The SERIES strip is a block about the page's place in the work, not a
  // chip, and not part of «Om siden»: its lens rule is its own.
  head += seriesStripHtml(m);
  head += "</div>";
  return head;
}

/** An explainer renders in a sandboxed <iframe> (scripts allowed: trusted local
 *  docs on a loopback-only dashboard), not the markdown pane. Its Connections
 *  come from /api/wiki/page like any page: backlinks and Similar, no outgoing. */
function loadExplainer(m: WikiListing, push: boolean): void {
  // The listing IS the identity here: the active row gets its relPath now, and
  // the previous page's hash goes (a series write compares it). A later view
  // drops this page's response (R2B4).
  const view = enterView("explainer", m.relPath);
  pendingReadingPlace = null; // an explainer has no folds to restore
  setCurrentName(m.name); // `currentName` now carries the "article" signal on its own
  if (push) {
    graphIssue = ""; // a click opens a page: graph mode re-roots on it
    history.pushState({ relPath: m.relPath }, "", pageUrlByRelPath(m.relPath));
  }
  renderBreadcrumb(m);
  // relPath on all three fetches: two explainers in different folders can share a
  // stem, and `?name=` would serve/describe whichever registered first.
  const src = withWiki("/api/wiki/html?relPath=" + encodeURIComponent(m.relPath));
  document.getElementById("articleWrap")!.innerHTML =
    articleHeadHtml(m, undefined, railLanguage()) +
    `<iframe class="wiki-explainer-frame" src="${esc(src)}" sandbox="${EXPLAINER_SANDBOX}" title="${esc(m.title)}"></iframe>`;
  redrawHead = drawnAgain(articleHead(), (fresh) => fresh.firstElementChild!, () => articleHeadHtml(m, undefined, railLanguage()));
  // No lens on an explainer: «Om siden» stays open and the tools inline.
  wireAbout(document.getElementById("articleWrap")!);
  mountPageMarks(document.getElementById("wikiBreadcrumb"), document.getElementById("articleWrap")!); // its ? link (an explainer has no status)
  document.getElementById("articleWrap")!.scrollTop = 0;
  applyDisplay();
  document.getElementById("connBody")!.innerHTML = `<div class="wiki-conn-empty">${frameWords().loading}</div>`;
  const frame = document.querySelector("#articleWrap > .wiki-explainer-frame")!;
  // The frame's own content cannot be read, so this answer tells for both.
  const failed = (html: string): void => {
    frame.outerHTML = html;
    setDiscussHandoffEnabled(false);
    connectionsForFailedPage();
    staleForFailedPage();
  };
  let status = 0;
  fetch(withWiki("/api/wiki/page?relPath=" + encodeURIComponent(m.relPath)))
    .then((r) => {
      status = r.status;
      return r.json();
    })
    .then((data: WikiPageDetail) => {
      // A fast page flip may have moved on — don't clobber the new page's panel.
      if (!viewIsLive(view)) return;
      if (data.error || status >= 400) return failed(pageErrorHtml(status, data.error ?? "", "", true));
      // Re-stamp from the SINGLE-PAGE payload: the listing this render started
      // from came out of `/api/wiki/pages`, which strips `desc` (and an
      // explainer's `description` is sniffed, not always in the listing).
      if (data.meta) currentArticle = data.meta;
      // Unless the reader's own series write already set a newer one meanwhile.
      if (currentPageHash === null && typeof data.hash === "string") currentPageHash = data.hash;
      if (data.meta) placeRetiredBanner(data.meta);
      renderConnections(data);
      // «Ask Claude Code» for the whole page; an explainer's selection is in its iframe.
      setDiscussHandoffEnabled(data.reader?.discussHandoff === true, data.reader?.discussAgent === true);
      setSelectionMenuPage(data.reader);
      // The same gate as a markdown page: an explainer with inferred keys has
      // provenance too. Its head rendered before this payload, so the strip is
      // inserted when the block lands (`placeProvStrip`), with no placeholder.
      if (data.provenancePending) void loadProvStrip(m.relPath);
      loadSimilar(m);
      loadStale(m.relPath);
    })
    .catch((err: Error) => {
      if (viewIsLive(view)) failed(pageErrorHtml(status, "", err.message, true));
    });
  setRevealOnRender(true);
  renderList();
}

/**
 * Per-page accent `<style>` block for a `type: blog` page that declared an
 * `accent`. Overrides `--accent`/`--accent-light` on the `.wiki-article-blog`
 * scope so the page's headings/links/callouts tint to its brand color. The values
 * are re-validated here (defense-in-depth — the server already sanitized them to a
 * strict color token, so `</style>` / `;}` breakouts are structurally impossible).
 *
 * Theme correctness across all three toggle states: the light `accent` is the base;
 * `accentDark` (when present) is applied under BOTH `html[data-theme="dark"]` (the
 * explicit-dark override) AND `@media (prefers-color-scheme: dark) html:not([data-theme="light"])`
 * (system-follow on a dark OS, but NOT when the user forced light). So: system+light
 * OS → base accent; system+dark OS → accentDark; explicit light → base accent (the
 * media rule's `:not([data-theme="light"])` excludes it); explicit dark → accentDark.
 *
 * The block is injected INSIDE `#articleWrap` alongside the article, so a page flip
 * (or the Ask/Explain answer that replaces `#articleWrap`) drops it automatically —
 * it never leaks onto another page.
 */
function blogAccentStyleBlock(m: WikiListing): string {
  const light = sanitizeColorToken(m.accent);
  if (!light) return "";
  const dark = sanitizeColorToken(m.accentDark);
  let css = `.wiki-article-blog{--accent:${light};--accent-light:${light};}`;
  if (dark) {
    css += `html[data-theme="dark"] .wiki-article-blog{--accent:${dark};--accent-light:${dark};}`;
    css += `@media (prefers-color-scheme:dark){html:not([data-theme="light"]) .wiki-article-blog{--accent:${dark};--accent-light:${dark};}}`;
  }
  return `<style>${css}</style>`;
}

/** Open whatever a click (or a URL) resolved to — the ONE entry point both
 *  navigation keys funnel through, so the explainer branch, the in-flight flag and
 *  the pending-listing apply can't drift between them. */
function openNavTarget(target: NavTarget, push: boolean): void {
  if (target.kind === "relPath") loadPageByRelPath(target.relPath, push, true, target.anchor);
  else loadPage(target.name, push);
}

function loadPage(name: string, push: boolean, revealHash = true): void {
  flushReadingPlace(); // before the in-flight flag, which stops a record
  // Raised BEFORE anything else: `currentName` is only set from the response, so
  // without this signal the whole round-trip reads as the "start" view and a
  // refetch resolving mid-click would re-sort the list under the row just clicked.
  navInFlight = true;
  // A navigation is a re-render anyway, so a stashed page set lands here too —
  // and it must land BEFORE the explainer lookup below reads `allPages`.
  applyPendingPages();
  // `findPageByName`, not a raw `name ===` scan: the listing is relPath-ordered,
  // so a page's own same-stem diagram (`plans/y.html` before `plans/y.md`) was
  // the first match and this branch opened the DIAGRAM for `?page=y`, for an Ask
  // citation and for a chat wiki citation. The server's `index.resolve(name)`
  // answers the markdown page — an attachment registers no stem key — so the
  // route below would have loaded the page the iframe was covering.
  const listing = findPageByName(allPages, name);
  if (listing && listing.type === "explainer") {
    loadExplainer(listing, push);
    return;
  }
  fetchAndRenderPage(withWiki("/api/wiki/page?name=" + encodeURIComponent(name)), null, push, revealHash);
}

/** Open a page by its exact relPath — the collision-proof route, and now the
 *  DEFAULT for every in-reader click (every row/card/rail/wikilink emits a
 *  `data-relpath`). The by-`name` route resolves first-stem-match, which on a wiki
 *  with same-stem pages opens the wrong page entirely. The relPath rides into the
 *  pushed history entry so Back/reload/share re-resolve the SAME page;
 *  `push=false` on popstate/boot replays without re-pushing; `anchor` becomes its `#fragment`, and `slide` is the second of the slide it opens with. */
function loadPageByRelPath(relPath: string, push = true, revealHash = true, anchor?: string, slide?: number): void {
  flushReadingPlace(); // before the in-flight flag, as in loadPage
  closeRailPanel();
  navInFlight = true; // same in-flight window as loadPage
  applyPendingPages(); // same "navigating anyway" moment as loadPage
  // The explainer branch is `loadPage`'s, and it has to exist here too now that
  // ordinary clicks come through this path: an explainer renders in a sandboxed
  // iframe off `/api/wiki/html`, and asking `/api/wiki/page` for one returns the
  // raw HTML file as if it were markdown. The lookup is `findPageByRelPath`, not
  // a raw `===`: an Atlas node key is lowercased and a `?relPath=` can be typed by
  // hand, and a case-differing miss here does not degrade to "not found" — it
  // paints escaped HTML source into the article pane.
  const listing = findPageByRelPath(allPages, relPath);
  if (listing && listing.type === "explainer") {
    loadExplainer(listing, push);
    return;
  }
  fetchAndRenderPage(withWiki("/api/wiki/page?relPath=" + encodeURIComponent(relPath)), relPath, push, revealHash, anchor ? `#${encodeURIComponent(anchor)}` : undefined, slide);
}

/** Shared fetch + article render for both by-name and by-relPath navigation.
 *  History is pushed as `?relPath=<relPath>` off the RESOLVED page (see below), so
 *  the round-trip survives Back/reload/share even where stems collide; a response
 *  carrying no relPath at all falls back to the name-based `?page=<name>` URL. */
function fetchAndRenderPage(url: string, target: string | null, push: boolean, revealHash: boolean, hash?: string, slide?: number): void {
  // Taken now, so a load that fails cannot leave it for the next one.
  const inPlace = inPlaceLens;
  const place = pendingReadingPlace;
  pendingReadingPlace = null;
  // A later view drops this response, failure too (R2B4). The shown view stays
  // on screen until it paints, but only an Ask answer keeps acting (`viewIsShown`).
  const entry = beginPageEntry(target);
  let status = 0;
  fetch(url)
    .then((r) => {
      status = r.status;
      return r.json();
    })
    .then((data: WikiPageDetail) => {
      if (entry.superseded()) return;
      // Asked for before the page list, so only the answer tells that this page is an explainer.
      if (drawsBeforePages() && data.meta?.type === "explainer") {
        loadExplainer(data.meta, push);
        return;
      }
      const view = data.error ? entry.fail() : entry.enter(data.meta.relPath || null);
      // Restore the 3-pane layout on every outcome — an error rendered into
      // #articleWrap has replaced the atlas, so the panes must come back too.
      setAtlasFull(false);
      navInFlight = false;
      if (data.error) {
        removeGraph();
        // A `?lens=` is for the first page this view renders; a failed one
        // spends it, so a later page never opens in a lens its URL did not name.
        consumeUrlLens();
        document.getElementById("articleWrap")!.innerHTML = pageErrorHtml(status, data.error);
        dropLensSwitch();
        setDiscussHandoffEnabled(false); // and «Ask Claude Code», which would ask about it
        // Its stale report goes with it: the tab says the page did not load (A12).
        staleForFailedPage();
        connectionsForFailedPage();
        // The PREVIOUS page's `currentName` deliberately survives a failed load, so
        // the view state keeps reading "article" and a refresh keeps deferring
        // until the reader navigates somewhere that succeeds or returns to start.
        // Erring toward "don't re-sort" is the right direction; the nav flag is
        // cleared above so it isn't a second, permanent reason to defer.
        renderList(); // the facets may have moved under us via applyPendingPages
        return;
      }
      setCurrentName(data.meta.name);
      // The RESPONSE's relPath, not the requested one: a by-name navigation
      // resolves server-side, and the active row must key on the page that
      // actually came back.
      setCurrentRelPath(data.meta.relPath || null);
      currentPageHash = typeof data.hash === "string" ? data.hash : null;
      currentNear = currentRelPath ? { relPath: currentRelPath, near: data.near ?? {} } : null;
      renderBreadcrumb(data.meta, data.reader);
      if (push) {
        graphIssue = ""; // a click opens a page: graph mode re-roots on it
        // Push the resolved relPath whenever we have one, even for a by-name
        // navigation — that is what makes reload/Back/share land on the SAME page
        // instead of re-resolving the stem to the first registration.
        if (currentRelPath) {
          history.pushState({ relPath: currentRelPath }, "", pageUrlByRelPath(currentRelPath) + (hash ?? ""));
        } else {
          history.pushState({ page: getCurrentName() }, "", pageUrl(getCurrentName()!));
        }
      }
      // Blog pages get explainer-ish article chrome: an accent-tinted scope
      // (`.wiki-article-blog` + a per-page accent style block) plus the subtitle
      // rendered in `articleHeadHtml`. Non-blog pages render exactly as before.
      const isBlog = data.meta.type === "blog";
      const articleClass = isBlog ? "wiki-article wiki-article-blog" : "wiki-article";
      const accentBlock = isBlog ? blogAccentStyleBlock(data.meta) : "";
      const headHtml = () => articleHeadHtml(data.meta, data.provenancePending, railLanguage(), data.twins, data.areas);
      document.getElementById("articleWrap")!.innerHTML =
        accentBlock +
        headHtml() +
        `<div class="${articleClass}"${currentPageHash ? ` ${WIKI_PAGE_HASH_ATTR}="${esc(currentPageHash)}"` : ""}>${data.html}</div>`;
      redrawHead = drawnAgain(articleHead(), (fresh) => fresh.firstElementChild!, headHtml);
      document.getElementById("articleWrap")!.scrollTop = 0;
      placePageSlides(document.getElementById("articleWrap")!, data.slides, data.meta.title);
      // The provenance join runs behind the placeholder, never in front of the
      // article: `/api/wiki/page` no longer waits on claude-usage and huginn.
      if (data.provenancePending && currentRelPath) void loadProvStrip(currentRelPath);
      // Client-side enhancement: upgrade any ```mermaid fences to inline SVG. No-op (zero mermaid
      // bytes) for pages without a mermaid fence. Covers every navigation path — direct clicks, popstate,
      // and boot deep-link all funnel through loadPage. (The Ask/Explain answer replaces #articleWrap
      // with its own markup, so rendered diagrams disappear with it — not hooked.)
      enhanceMermaid(document.getElementById("articleWrap")!);
      const articleRoot = document.getElementById("articleWrap")!;
      wireAbout(articleRoot);
      enhanceCodeTabs(articleRoot);
      enhanceCodeBlocks(articleRoot);
      // `<Embed src>` → sandboxed iframe, resolved against THIS page's relPath.
      // No-op on a page without one.
      enhanceEmbeds(articleRoot, data.meta.relPath, withWiki);
      // Header's `↻ N historic` pill, the counted pills (decisions, open,
      // queries, cases) and the `line refs` toggle, all counted off the
      // rendered article. No-op on a page with none of them.
      const reader = data.reader;
      // Discuss P1: «Ask Claude Code» where the wiki opts in, for an admin;
      // P3: the wiki agent (the cards, the page card and the Explained tab).
      setDiscussHandoffEnabled(reader?.discussHandoff === true, reader?.discussAgent === true);
      setSelectionMenuPage(reader);
      const readerLang = railLanguage();
      // An in-place reload of this relPath (`inPlace &&`: a missing relPath never matches) or Back's place keeps the lanes (reader calm PR 2).
      const keptLens = inPlace && inPlace.relPath === data.meta.relPath ? inPlace.lens : null;
      if (!keptLens && reresolveRailLens(storedLens())) renderList();
      const keptLanes = keptLens ? inPlace?.lanes : keptByPlace(place, currentRelPath, currentPageHash)?.lanes;
      enhanceReportBlocks(articleRoot, { language: readerLang, idLabels: reader?.idLabels, roles: reader?.roles, keptLanes });
      // `<Query>` result tables: header-click sorting. No-op without one.
      enhanceQueryTables(articleRoot);
      // Two or more adjacent `<Query>` cards: a search box and `uses` chips.
      enhanceQueryExplorer(articleRoot);
      // Fact-check layer: chip → evidence card, the summary strip, and the
      // layer toggle. No-op on a page carrying no annotation.
      enhanceFactCheck(document.getElementById("articleWrap")!);
      // Bare ids (D4, Q-8) and quoted section titles → links with a peek card.
      // After the fact-check layer, which anchors marks on the text as served;
      // before the hash reveal, which needs the fold and heading ids it adds.
      enhanceRefLinks(articleRoot, data.meta.relPath, reader?.idLabels, { trackerProjects: reader?.trackerProjects, withWiki, language: readerLang, facts: data.facts });
      // 🧭 on each top-level section heading. After the ref links, which index
      // heading text: the button's own glyph must not join that text.
      if (data.meta.relPath) {
        const wtRelPath = data.meta.relPath;
        enhanceWalkthroughButtons(articleRoot, {
          relPath: wtRelPath,
          hash: () => currentPageHash,
          withWiki,
          reload: () => reloadPageInPlace(wtRelPath),
        });
        // A Done write that returns after the reader left this page reloads
        // nothing: another view entered, or another page's fetch started.
        enhanceStepDone(articleRoot, { wiki: FIND_SELF_WIKI || WIKI, relPath: wtRelPath, hash: () => currentPageHash, reload: () => reloadPageInPlace(wtRelPath), current: () => viewIsLive(view) && currentRelPath === wtRelPath });
      }
      repaintPageChain(); // the <PageChain> paths from the listing (D5), before the lens counts what it hides
      // The lens (D2's precedence): a `?lens=` the page was opened with, once, then the viewer's
      // stored choice, then the page's default. Before the hash reveal, whose REVEAL_EVENT switches a hidden target's view to All.
      enhanceLens(articleRoot, {
        language: readerLang,
        agentAvailable: reader?.agentLens === true,
        // The Agent pane's page: the registry name, as the answer cards send it.
        // An in-place reload in Agent carries the pane over instead of running.
        agent: {
          wiki: FIND_SELF_WIKI || WIKI,
          relPath: data.meta.relPath,
          language: readerLang,
          carry: keptLens === "agent" ? (inPlace?.agent ?? { since: "", id: "", card: null }) : undefined,
        },
        barHost: document.getElementById("wikiBreadcrumb"),
        keepPlace: (paint) => switchingLens(document.getElementById("articleWrap")!, paint),
        onApply: (lens, had) => applyHeaderLens(articleRoot, document.getElementById("wikiBreadcrumb"), lens, had),
        keptStatusRows: keptLens ? inPlace?.statusRows : keptByPlace(place, currentRelPath, currentPageHash)?.statusRows,
        initial: resolveLens({
          url: pendingUrlLens,
          inPlace: keptLens,
          stored: storedLens(),
          pageDefault: reader?.defaultLens ?? null,
          agentAvailable: reader?.agentLens === true,
        }),
      });
      consumeUrlLens();
      // D20: the items dated after this tab's baseline visit, and whether the
      // page changed since. Any render — an in-place reload after the reader's
      // own write included — keeps the tab's baseline and stores this visit.
      if (data.meta.relPath) {
        const changedMs = pageTimeMs(data.meta, recencyNow());
        enhanceNewSince(articleRoot, {
          wiki: FIND_SELF_WIKI || WIKI,
          relPath: data.meta.relPath,
          language: readerLang,
          changedMs: changedMs > 0 ? changedMs : null,
        });
      }
      mountSectionBar(articleRoot); // after the lens and 🧭 (titles skip them), before the hash reveal
      mountPageMarks(document.getElementById("wikiBreadcrumb"), articleRoot, data.meta.relPath); // «Mer»'s «On this page» (D4)
      watchTitleLeaf(document.getElementById("wikiBreadcrumb"), articleRoot); // the trail's leaf, every lens (D7), and the way back to the top
      const renderedEl = articleRoot.querySelector(".wiki-article");
      renderedArticle = currentRelPath && renderedEl ? { relPath: currentRelPath, el: renderedEl } : null;
      // The pill and marks from the report already held for this page (an
      // in-place reload); the report this render loads repaints them.
      paintStaleSurfaces();
      // `<Question>` cards: answers, composer and edit, on a wiki that takes
      // answers only. After the ref links, so an answer's text is never linked.
      // The registry name, not `WIKI`: under the `WIKI_DIR` override `WIKI` is
      // "" while the answer routes still need the served wiki's own name.
      const answerCards = enhanceAnswerCards(articleRoot, data.answers, {
        wiki: FIND_SELF_WIKI || WIKI,
        relPath: data.meta.relPath,
      });
      // D38: each waiting lane's «N av M besvart», kept current by the cards.
      bindLaneProgress(articleRoot, answerCards);
      // The admin's "Copy new answers (N)" / "Copy again", in the breadcrumb
      // row beside the other page-level actions; removed when the viewer may
      // not export or the page has no answerable card.
      mountAnswerExport(document.getElementById(BAR_TOOLS_ID), answerCards, data.answers, {
        wiki: FIND_SELF_WIKI || WIKI,
        relPath: data.meta.relPath,
        lang: parseQuestionLanguage(
          articleRoot.querySelector("section.question[data-question-lang]")?.getAttribute("data-question-lang") ?? undefined,
        ).language,
      });
      applyDisplay();
      // A `#id` in the URL (a shared `#q-8`): open the folds around it, scroll to
      // it. Not on an in-place reload (`reloadPageInPlace`): the URL keeps the
      // hash, and the reader may have closed that fold since.
      if (revealHash) revealHashTarget(articleRoot, hash);
      // Back/Forward: the folds the reader had open and the scroll, after the
      // hash reveal, so the place the reader left wins over the link's anchor.
      if (place) applyReadingPlace(place);
      renderConnections(data);
      // Lazy: fetch semantic cousins after the page + connections are on screen,
      // so it never blocks the article render.
      loadSimilar(data.meta);
      loadStale(data.meta.relPath);
      setRevealOnRender(true);
      renderList();
      if (slide !== undefined) openPageSlide(document.getElementById("articleWrap")!, data.slides, data.meta.title, slide);
    })
    .catch((err: Error) => {
      if (entry.superseded()) return;
      entry.fail();
      setAtlasFull(false);
      navInFlight = false;
      removeGraph();
      consumeUrlLens();
      document.getElementById("articleWrap")!.innerHTML = pageErrorHtml(status, "", err.message);
      dropLensSwitch();
      setDiscussHandoffEnabled(false);
      staleForFailedPage();
      connectionsForFailedPage();
      renderList();
    });
}

/** What stands where a page would, when its request failed: `refused` is the
 *  server's own error, `thrown` why there was no answer to read. */
function pageErrorHtml(status: number, refused: string, thrown = "", explainer = false): string {
  const w = frameWords();
  // A 404 is also the answer for a wiki that is not there or is closed to this reader: no page is gone then.
  const gone = status === 404 && /^no wiki page for /.test(refused);
  const reason = refused || thrown;
  // An answer that is no JSON has a status too, and a 401 is told apart by it.
  const why = refused || status >= 400 ? `HTTP ${status}${reason ? `: ${reason}` : ""}` : reason;
  const said = explainer && status === 401 ? w.loggedOut : refused ? w.pageRefused(refused, why) : w.pageFailed(thrown || why, why);
  return `<div class="wiki-empty-state" ${WIKI_LOAD_ERROR_ATTR}="${gone ? "gone" : "failed"}">${gone ? esc(w.pageGone(refused)) : w.withWhy(esc(said), why)}</div>`;
}

/** A failed page load leaves the previous page's bar, but its lens switch goes
 *  with that article. Row 1 is measured again: the dates can have its room. */
function dropLensSwitch(): void {
  const bar = document.getElementById("wikiBreadcrumb");
  removeLensSwitch(bar);
  if (bar) placeBarRow1(bar);
}

/** A failed page load empties the right panel: what it held was the view left
 *  (an area's or an effort's panel, the previous page's connections). On the
 *  page-load paths the previous page stays the open one; on the explainer path
 *  the explainer is already open. Either way a provenance load still out is
 *  retired here, or its late answer writes Issues and the mini-graph back in. */
function connectionsForFailedPage(): void {
  abortProvLoad();
  document.getElementById("connBody")!.innerHTML = `<div class="wiki-conn-empty">${frameWords().noConnections}</div>`;
}

// ── Graph mode ────────────────────────────────────────────────────────
/** What the graph is rooted at: the issue named by `issue=`, else the open page. */
function graphRoot(): { scope: "page" | "issue"; root: string } | null {
  if (graphIssue) return { scope: "issue", root: graphIssue };
  if (currentRelPath) return { scope: "page", root: currentRelPath };
  return null;
}

/**
 * Show or hide the graph to match {@link displayState}. The article stays in
 * the DOM under the graph (hidden, not replaced), so turning graph mode off is
 * instant, and the article's scroll position is put back where it was.
 */
function applyDisplay(): void {
  const wrap = document.getElementById("articleWrap");
  if (!wrap) return;
  const on = displayState().graph && graphRoot() !== null;
  const wasOn = !!document.getElementById(GRAPH_SECTION_ID);
  const toggle = document.getElementById(GRAPH_TOGGLE_ID);
  if (toggle) {
    toggle.classList.toggle("on", on);
    toggle.setAttribute("aria-pressed", on ? "true" : "false");
  }
  if (on && !wasOn) readingScrollTop = wrap.scrollTop;
  // One class on the pane, not one per child: a child built while graph mode
  // is on (an Agent pane from the lens switch) is hidden by the same CSS rule.
  wrap.classList.toggle(GRAPH_ON_CLASS, on);
  if (on !== wasOn) setAboutForLens(wrap, lensOf(wrap.querySelector(".wiki-article"))); // graph mode holds «Om siden» open
  if (!on) {
    removeGraph();
    if (wasOn) wrap.scrollTop = readingScrollTop;
    return;
  }
  if (!wasOn) wrap.scrollTop = 0;
  loadGraph();
}

/** Tear the graph down: its fetch, its observer, its section. Every path that
 *  replaces the article pane calls it. */
function removeGraph(): void {
  graphSeq++;
  graphAbort?.abort();
  graphAbort = null;
  graphData = null;
  graphAdj = null;
  graphLitId = null;
  graphCardId = null;
  graphResize?.disconnect();
  graphResize = null;
  document.getElementById(GRAPH_SECTION_ID)?.remove();
  document.getElementById("articleWrap")?.classList.remove(GRAPH_ON_CLASS);
}

function loadGraph(): void {
  const r = graphRoot();
  const wrap = document.getElementById("articleWrap");
  if (!r || !wrap) return;
  const existing = document.getElementById(GRAPH_SECTION_ID);
  if (existing) existing.outerHTML = graphLoadingHtml();
  else wrap.insertAdjacentHTML("beforeend", graphLoadingHtml());
  graphResize?.disconnect();
  graphResize = null;
  graphData = null;
  graphAdj = null;
  graphLitId = null;
  graphCardId = null;
  graphAbort?.abort();
  graphAbort = null;
  const seq = ++graphSeq;
  const d = graphDefaults(r.scope, graphLevel ?? undefined);
  const level = graphLevel ?? d.level;
  const depth = graphDepth ?? d.depth;
  const rootLabelFor = (body: GraphPayload): string => {
    if (r.scope === "issue") return parseIssueRoot(r.root)?.key ?? r.root;
    const rootNode = body.nodes.find((n) => n.hop === 0);
    return rootNode && rootNode.lane === "page" ? rootNode.title : r.root;
  };
  const paint = (html: string) => {
    if (seq !== graphSeq) return false;
    const el = document.getElementById(GRAPH_SECTION_ID);
    if (!el) return false;
    el.outerHTML = html;
    return true;
  };
  const show = (body: GraphPayload) => {
    if (!paint(graphHtml(body, { level, depth, rootLabel: rootLabelFor(body) }))) return;
    graphData = body;
    layoutGraph();
  };
  const abort = new AbortController();
  graphAbort = abort;
  let status = 0;
  fetch(
    withWiki(`/api/wiki/graph?scope=${r.scope}&root=${encodeURIComponent(r.root)}&depth=${depth}&level=${level}`),
    { signal: abort.signal },
  )
    .then((res) => {
      status = res.status;
      return res.json();
    })
    .then((body: GraphPayload & { error?: string }) => {
      if (graphAbort === abort) graphAbort = null;
      if (status >= 400 || body.error) {
        paint(graphErrorHtml(body.error ?? "", `HTTP ${status}${body.error ? `: ${body.error}` : ""}`));
        return;
      }
      show(body);
    })
    .catch((err: Error) => {
      if (abort.signal.aborted) return; // superseded or torn down: nothing to say
      // As for a page: an answer that is no JSON keeps its status.
      paint(graphErrorHtml("", status >= 400 ? `HTTP ${status}: ${err.message}` : err.message));
    });
}

/** Draw the edges once the lanes are laid out, and again whenever the canvas
 *  changes size (the rail, the right pane, the window) — re-lighting whatever
 *  was lit, since a redraw replaces every edge element. */
function layoutGraph(): void {
  const section = document.getElementById(GRAPH_SECTION_ID);
  if (!section || !graphData) return;
  const edges = graphData.edges;
  graphAdj = graphAdjacency(graphData);
  const redraw = () => {
    drawGraphEdges(section, edges);
    paintLit(section);
  };
  redraw();
  const canvas = section.querySelector<HTMLElement>(".wiki-graph-canvas");
  if (canvas && typeof ResizeObserver !== "undefined") {
    graphResize = new ResizeObserver(redraw);
    graphResize.observe(canvas);
  }
}

/** Light a node's neighbourhood and its path to the root; `null` falls back to
 *  the node whose card is open, else clears. */
function lightGraph(id: string | null): void {
  const next = id ?? graphCardId;
  if (next === graphLitId) return;
  graphLitId = next;
  const section = document.getElementById(GRAPH_SECTION_ID);
  if (section) paintLit(section);
}

function paintLit(section: HTMLElement): void {
  const lit = graphLitId && graphAdj ? graphLit(graphAdj, graphLitId) : null;
  section.classList.toggle("hovering", !!lit);
  section.querySelectorAll<HTMLElement>(`[${GRAPH_NODE_ATTR}]`).forEach((el) => {
    el.classList.toggle("lit", !!lit && lit.nodes.has(el.getAttribute(GRAPH_NODE_ATTR) || ""));
  });
  section.querySelectorAll<SVGPathElement>(".wiki-graph-edge").forEach((el) => {
    el.classList.toggle("lit", !!lit && lit.edges.has(el.getAttribute("data-edge") || ""));
  });
}

function graphNodeEl(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#${GRAPH_SECTION_ID} [${GRAPH_NODE_ATTR}="${CSS.escape(id)}"]`);
}

/** Open a node's card and move focus into it; its node stays lit. */
function openGraphCard(id: string): void {
  const node = graphData?.nodes.find((n) => n.id === id);
  const card = document.getElementById(GRAPH_CARD_ID);
  if (!node || !card) return;
  card.innerHTML = graphCardHtml(node, { isRoot: node.hop === 0 });
  card.hidden = false;
  graphCardId = id;
  document.querySelectorAll<HTMLElement>(`#${GRAPH_SECTION_ID} [${GRAPH_NODE_ATTR}]`).forEach((el) => {
    el.classList.toggle("selected", el.getAttribute(GRAPH_NODE_ATTR) === id);
  });
  lightGraph(id);
  card.focus();
}

/** Close the card and give focus back to the node it was opened from. */
function closeGraphCard(): void {
  const card = document.getElementById(GRAPH_CARD_ID);
  if (card) card.hidden = true;
  const from = graphCardId;
  graphCardId = null;
  document.querySelectorAll(`#${GRAPH_SECTION_ID} .wiki-graph-node.selected`).forEach((el) => el.classList.remove("selected"));
  if (from) graphNodeEl(from)?.focus();
}

/** Write the display state into the address bar as a NEW entry, so Back
 *  returns to the previous mode or root. */
function pushDisplay(): void {
  history.pushState(history.state, "", location.pathname + searchWithDisplay(location.search, displayState()) + location.hash);
}

/** The toggle and `g`. Off from an issue-only graph (no page open) goes to the
 *  overview and pushes its URL, which carries no `display=`. */
function toggleGraph(): void {
  if (!hasTracker()) return;
  const on = !displayState().graph;
  if (!on && !currentRelPath) {
    graphMode = false;
    graphIssue = "";
    goToStart();
    return;
  }
  graphMode = on;
  if (!on) graphIssue = "";
  pushDisplay();
  applyDisplay();
}

/** Focus here: an issue node roots the graph at the issue; a page node opens
 *  that page, still in graph mode, rooted at it. */
function focusGraphNode(id: string): void {
  const node = graphData?.nodes.find((n) => n.id === id);
  if (!node) return;
  if (node.lane === "issue") {
    graphIssue = `${node.tracker}:${node.key}`;
    pushDisplay();
    if (currentRelPath) applyDisplay();
    else renderIssueGraph();
  } else if (node.lane === "page") {
    loadPageByRelPath(node.relPath, true);
  }
}

/** `?display=graph&issue=jira:KEY` with no page open: the issue's own head and
 *  its graph fill the article pane. */
function renderIssueGraph(): void {
  const wrap = document.getElementById("articleWrap");
  const root = parseIssueRoot(graphIssue);
  if (!wrap || !root) return;
  enterView("graph");
  wrap.innerHTML =
    `<div class="wiki-article-head"><h1>${esc(root.key)}</h1><div class="wiki-meta-row">` +
    `<span class="wiki-dates">${esc(frameWords().graphIssue(trackerLabels[root.tracker] || root.tracker))}</span>${graphToggleHtml(true)}</div></div>`;
  wrap.scrollTop = 0;
  const conn = document.getElementById("connBody");
  if (conn) conn.innerHTML = `<div class="wiki-conn-empty">${frameWords().noPageOpen}</div>`;
  applyDisplay();
}

const GRAPH_NODE_SEL = `#${GRAPH_SECTION_ID} [${GRAPH_NODE_ATTR}]`;
/**
 * Does another Escape owner hold this keypress? The card's listener runs in the
 * capture phase and stops propagation, so every other owner — all bubble-phase —
 * would never see Escape while the card is open. It stands aside for: an open
 * dialog or menu anywhere (Share, Discuss, the series ★ menu, a native dialog —
 * page-wide, so it also covers a target inside one); the selection menu's
 * bar or right-click menu; the header's menu.
 */
function escapeOwnedElsewhere(): boolean {
  return modalOpen(document) || selectionMenuOpen() || navMenuOpen(document);
}

// ── The URL lens: `?lens=` is spent by the first view that renders ────
function consumeUrlLens(): void {
  if (pendingUrlLens === null) return;
  pendingUrlLens = null;
  const u = new URL(location.href);
  if (!u.searchParams.has(LENS_PARAM)) return;
  u.searchParams.delete(LENS_PARAM);
  history.replaceState(history.state, "", u);
}

// ── In-place reload ──────────────────────────────────────────────────
/** Reload one page in place (no history entry, no hash reveal), keeping the
 *  lens its view showed. Shared by a fact-check write and the walkthrough
 *  panel's Reload on a stale page. */
function reloadPageInPlace(relPath: string | undefined, name?: string): void {
  const lens = renderedArticle && renderedArticle.relPath === relPath ? lensOf(renderedArticle.el) : null;
  inPlaceLens = lens
    ? { relPath: renderedArticle!.relPath, lens, lanes: laneOpenState(renderedArticle!.el), statusRows: statusRowsShown(renderedArticle!.el), ...(lens === "agent" ? { agent: snapshotAgentPane(renderedArticle!.el) } : {}) }
    : null;
  try {
    if (relPath) loadPageByRelPath(relPath, false, false);
    else if (name) loadPage(name, false, false);
  } finally {
    // The load took its copy synchronously; no later load may read it.
    inPlaceLens = null;
  }
}

// ── A selection's Explain and Fact check ───────────────────────────────
// The selection menu (`wiki-selection-menu.ts`, Discuss v2 PR 5) offers them
// on a bar at the selection and in a right-click menu. Its «Explain with
// context» answers in an inline card under the paragraph (D3): a turn of the
// page's thread where the wiki has an agent, else the classic
// `/api/wiki/explain` stream, whose URL is built here.

/** The classic Explain's URL for the open page, for the selection menu's inline card. */
function explainUrlFor(sel: string, heading: string): string {
  return buildExplainUrl({
    sel,
    page: getCurrentName()!,
    // relPath beside the name — the route resolves it first. Without it, Explain
    // read the passage's context out of whichever same-stem page registered first.
    ...(currentRelPath ? { relPath: currentRelPath } : {}),
    wiki: WIKI,
    ctx: heading,
  });
}

/** Fact-check a selection (`sel` mode), from the selection menu. The answer
 *  streams into the article pane as a `factcheck` Ask turn. */
function activateFactcheckSel(sel: string, heading: string): void {
  hideSelectionMenu();
  if (!sel || !getCurrentName()) return;
  const selMeta = currentArticle;
  const turn: AskTurn = {
    question: factcheckLabel(sel),
    answer: "", citations: [], cited: [], html: null, askedAt: Date.now(), kind: "factcheck",
    page: getCurrentName()!, pageType: selMeta ? selMeta.type : undefined,
    // Persisted so a later ↻ can re-issue the SAME scoped call: the retry route
    // re-locates the excerpt from `sel`, and retrying a sel-mode claim in article
    // mode would verify it against a passage nobody selected.
    fcMode: "sel", fcSel: sel, fcCtx: heading || undefined,
    // The exact page this check ran on, stamped at START — every write/retry the
    // turn can launch later resolves against it.
    ...(currentRelPath ? { pageRelPath: currentRelPath } : {}),
  };
  const url = buildFactcheckUrl({
    mode: "sel",
    page: getCurrentName()!,
    ...(currentRelPath ? { relPath: currentRelPath } : {}),
    wiki: WIKI,
    sel,
    ctx: heading,
  });
  runAskStream(url, turn);
}

/** Fact-check the whole current page (`article` mode) — the top bar's tool
 *  (in `#wikiBcTools`). Works on markdown pages AND explainers (server reduces the
 *  explainer HTML to prose). No selection needed. */
function activateFactcheckArticle(): void {
  hideSelectionMenu();
  if (!getCurrentName()) return;
  const meta = currentArticle;
  const turn: AskTurn = {
    question: factcheckLabel("", meta ? displayTitleOf(meta) : getCurrentName()!),
    answer: "", citations: [], cited: [], html: null, askedAt: Date.now(), kind: "factcheck",
    page: getCurrentName()!, pageType: meta ? meta.type : undefined,
    fcMode: "article", // the ↻ retry re-issues the same mode (see activateFactcheckSel)
    ...(currentRelPath ? { pageRelPath: currentRelPath } : {}),
  };
  const url = buildFactcheckUrl({
    mode: "article",
    page: getCurrentName()!,
    ...(currentRelPath ? { relPath: currentRelPath } : {}),
    wiki: WIKI,
  });
  runAskStream(url, turn);
}

// ── Listing refresh ───────────────────────────────────────────────────
// A tab left open for hours used to filter a page set frozen at load time. We
// re-pull `/api/wiki/pages` on focus/visibility and on a slow heartbeat (the
// never-blurred second-monitor tab fires neither event), throttled, and —
// crucially — only ADOPT the fresh set while the reader is on the browse/start
// view: applying it under an open article would re-sort the left list out from
// under someone reading. Everything else is stashed and applied on the next
// return/navigation. Throttle, ordering, guards and the apply/defer decision live
// in the DOM-free `wiki-refresh.ts`; the boot load runs through the SAME
// discipline so a slow boot response can't revert a newer refetch.
const pagesRefresh = createRefreshModel();

/** The listing's `workMap.kind === "themes"`, set by `setPagesData`: View options
 *  and the effort page then say theme. Read by the rail and the effort page through their ports. */
let workMapThemes = false;
/** The listing's `pageMap`: the start view then has a link to `/wiki/map`. */
let pageMapListed = false;
/** The work threads off the last listing (`work`, set by `setPagesData`), or
 *  null (an older server, a cold sessions memo, no sessions: no section, D11),
 *  never the last known value: stale threads would lift pages the listing no
 *  longer works on. Read by the rail and the ⋯ menus through their ports. */
let workFacts: WorkFacts = null;

/** What the middle pane is showing right now — see `viewStateOf` for the rules.
 *  An Ask/Explain/Fact-check answer nulls `currentName` but is just as much
 *  "someone is reading" as an article; its body element is the only signal that
 *  survives (`askShownTurn` is never cleared on navigation). */
function currentViewState() {
  return viewStateOf(getCurrentName(), navInFlight, !!document.getElementById("askAnswerBody"));
}

/** Swap in a page set + everything else the payload carries. Data only — paints
 *  nothing; `adoptPagesAndRender`/`bootRender` own the painting.
 *
 *  `boot` is passed through to `adoptProjectFilter`: only the boot render (and a
 *  boot heal) may read `?project=` off the address bar. */
function setPagesData(data: WikiPagesResponse, boot = false): void {
  allPages = data.pages;
  pagesLoaded = true;
  pagesMirror = data.mirror;
  // Anchor every recency read to the server's scan instant BEFORE the first render
  // (`recencyNow`) — a viewer clock running >48h slow would otherwise trip the
  // future-date guard on every frontmatter-dated page in the wiki at once.
  scannedAtMs = typeof data.scannedAt === "number" ? data.scannedAt : null;
  applyWorkedSortOption(data.workedCoverage);
  // Store the wiki's merged type list (defaults + `.wiki-reader.json` customs).
  // Absent/empty (older server / degraded) keeps the built-in constants so
  // standard types still render — the belt-and-suspenders unions in the chip/hub
  // renderers then keep any custom-typed page from being dropped regardless.
  if (data.types && Array.isArray(data.types.order) && data.types.order.length) {
    typeOrder = data.types.order;
    typeLabels = data.types.labels || { ...TYPE_LABEL };
  }
  // Same degrade rule: an older server / a payload without the field keeps the
  // last known map rather than blanking readable labels mid-session.
  if (data.folderLabels && typeof data.folderLabels === "object") {
    folderLabels = data.folderLabels;
  }
  setFolderTypeMap(data.typeMap); // which type a folder gives: the head's badge (D10)
  // Same degrade rule again: an older server / an absent field keeps the last
  // known value rather than re-admitting the leftovers bucket mid-session.
  if (typeof data.defaultType === "string") {
    defaultType = data.defaultType;
  }
  // Same degrade rule again. Re-parsed rather than trusted: the route already
  // resolves the block, but `parseActivityWeights` is the one place that knows
  // what a knob may be, and running it here costs nothing and cannot be wrong.
  if (data.activity && typeof data.activity === "object") {
    activityWeights = parseActivityWeights(data.activity).weights;
  }
  // Re-parsed per field for the same reason; an absent block keeps the defaults.
  if (data.cullLabels && typeof data.cullLabels === "object") setCullLabels(data.cullLabels, frameWords());
  adoptRailListing(data.defaultLens, data.language, storedLens());
  // After the weights (it reads `workedGate`) and after `scannedAtMs` (so
  // `recencyNow()` is anchored).
  workedGate = workedGateFor(data.pages, activityWeights, recencyNow(), data.workedCoverage?.asOfMs);
  // A head that is drawn again whole below gets its dates there, in their place.
  if (currentArticle && !redrawHead) repaintHeadDates(document.getElementById("articleWrap"), currentArticle, headerDatesOf(currentArticle).worked);
  // Shape-checked thread by thread in `openThreadCards` (`usableThreads`).
  workFacts = data.work && typeof data.work === "object" && Array.isArray(data.work.threads) ? data.work : null;
  // An areas map is no work map to the card, rail or effort page (`workSurfaceRunAt`),
  // and an areas wiki has no work surface whatever kind its stored map is.
  const timeOf = (v: unknown) => (typeof v === "number" ? v : null);
  // `slim`: the read slice's `.efforts.json` marker (rail tabs slice 5); the
  // map then comes from `GET /api/wiki/efforts` (`getWorkMap`).
  setWorkMapRunAt(workSurfaceRunAt(data.workMap, data.areasWiki === true), timeOf(data.workMap?.earlierAt), timeOf(data.workMap?.previewAt), data.workMap?.slim === true, timeOf(data.workMap?.storiesAt));
  waitsCounted = data.waitsCounted === true;
  workMapThemes = getWorkMapRunAt() !== null && data.workMap?.kind === "themes";
  pageMapListed = data.pageMap === true;
  // An areas wiki (plan muninn-fag-wiki-areas, P4): the rail's Areas section and `?area=`.
  setAreasListing(data.areasWiki === true, data.workMap);
  // The fag quiz (plan muninn-fag-quiz, P1): the rail's «Quiz» link and `?quiz=1`.
  setQuizListing(data.quiz === true);
  // NOT the "keep the last known value" degrade the three above use: this map is
  // the membership set a `?project=` link is judged against, and a stale one
  // would admit a project the listing on screen no longer has. An older server /
  // an absent field means "this server tells me nothing about projects", which is
  // exactly `{}` — no facet, no filter.
  projects = data.projects && typeof data.projects === "object" ? data.projects : {};
  // Same rule, same reason, for the Jira facet: `{}` is both "no facet" and the
  // membership set a `?jira=` deep link is judged against, so a stale map would
  // admit a key the listing on screen no longer carries.
  jiraKeys = data.jira && typeof data.jira === "object" ? data.jira : {};
  // Same rule: absent means "no tracker", never "the last wiki's tracker".
  trackerLabels = {};
  if (Array.isArray(data.trackers)) {
    for (const t of data.trackers as ListingTracker[]) {
      if (t && typeof t.id === "string" && typeof t.label === "string") trackerLabels[t.id] = t.label;
    }
  }
  fellesPublishBin =
    data.fellesPublish && typeof data.fellesPublish.bin === "string" ? data.fellesPublish.bin : null;
  fellesPublishBucket =
    typeof data.fellesPublish?.bucket === "string" ? data.fellesPublish.bucket : undefined;
  if (fellesPublishBin && WIKI && !fellesSync) {
    const sync = initFellesSync({
      wiki: WIKI,
      hrefFor: pageUrlByRelPath,
      openPage: (relPath) => loadPageByRelPath(relPath),
      bin: fellesPublishBin,
      bucket: fellesPublishBucket,
      // A status that lands after the breadcrumb was drawn repaints its marker.
      onStatus: () => {
        const btn = document.getElementById(FELLES_BTN_ID);
        if (btn) setFellesBtnMark(btn, sync.markFor(btn.getAttribute("data-felles-relpath") || ""));
      },
    });
    fellesSync = sync;
    // After the render this listing feeds: the status spawns a bucket listing.
    setTimeout(() => void sync.load(), 0);
  }
  // The issue board is a tracker surface: its head link shows only while the
  // listing names a tracker.
  const boardLink = document.getElementById("wikiBoardLink");
  if (boardLink) boardLink.hidden = Object.keys(trackerLabels).length === 0;
  // Before the first `renderPageFacets` on every path that reaches one, so the
  // boot render already paints the chip the URL asked for as active.
  adoptProjectFilter(boot);
  adoptJiraFilter(boot);
  // A palette opened before this listing arrived is showing "Loading" (or the
  // failure line, when a later refetch heals a failed boot).
  refreshFind();
}

/** Adopt a fresh page set and repaint everything derived from it. Filters, the
 *  search box and the sort mode all live outside this render path (the `filters`
 *  object / the DOM controls themselves), so they survive untouched, and the
 *  Filters disclosure is NOT auto-opened — a background event must not reopen a
 *  stack the reader collapsed. `renderList` restores the list's scroll offset. A
 *  selection whose page has disappeared simply stops matching a row — the same
 *  non-event as any name the listing doesn't carry. */
function adoptPagesAndRender(applied: PendingPages): void {
  adoptPagesDataAndFacets(applied);
  renderList();
  refreshMapLink();
  refreshStartBody();
  // A run that finished since the last listing shows at once. Only the Your
  // work card: What's new and the Index card are not re-mounted on an adopt.
  if (getCurrentName() === null && wikiToolsFlag()) refreshWorkCardFromListing();
  refreshEffortFromListing();
  repaintArea();
  refreshStartSide();
}

/** Everything an adopt does EXCEPT painting the row list and the start body — the
 *  shared half of `adoptPagesAndRender` and the deferred apply. */
function adoptPagesDataAndFacets(applied: PendingPages): void {
  setPagesData(applied.data);
  markApplied(pagesRefresh, applied);
  renderPageFacets(false);
  refreshStartStats();
  loadCoverageFooter();
  loadStaleSummary();
}

/** The first listing came under what the reader has opened, or asked for, from the first
 *  page's panel. What reads the listing is drawn as a page on time draws it; the
 *  article's own text, frames and answers are not drawn again. */
function drawUnderFirstList(): void {
  if (shownView() === "start") return keepingSidePlace(drawStart); // the same, from the first page
  redrawBar?.();
  // No head: a page that failed to load, under the bar of the page before it.
  if (currentArticle && articleHead()) {
    redrawHead?.();
    placeRetiredBanner(currentArticle);
    repaintHeadCard();
    applyDisplay();
    repaintFromFirstListing();
  }
  const bar = document.getElementById("wikiBreadcrumb");
  if (bar) placeBarRow1(bar); // it measured what it holds before the listing
  renderList();
}

/** The boot-success render: facets, the coverage footer, and the one-time
 *  navigation from `location.search`. Runs on the FIRST successful adopt, which
 *  is normally the boot response — but if boot failed (error pane painted, no
 *  facets, no list) the next successful refetch must run this path too, or the
 *  list heals beside a permanent error message. */
function bootRender(applied: PendingPages): void {
  // With the first page's panel the reader may already be in the page: what is redrawn under them keeps the focus.
  const late = drawsBeforePages();
  const keeping = late ? keepingFocus : (paint: () => void) => paint();
  keeping(() => setPagesData(applied.data, true));
  markApplied(pagesRefresh, applied);
  renderPageFacets(true);
  loadCoverageFooter();
  loadStaleSummary();
  // The initial navigation is boot-only work. On a heal the reader may already be
  // somewhere (a wikilink click out of an Ask answer, an answer in the pane) —
  // re-reading `location.search` there would fight what is on screen, so just
  // paint the rows the failed boot never painted.
  // A page that failed to load is also where the reader is.
  if (late && (currentViewState() !== "start" || shownView() === "page")) {
    keepingFocus(drawUnderFirstList);
    redrawBar = redrawHead = null;
    return;
  }
  if (currentViewState() !== "start") {
    renderList();
    return;
  }
  const params = new URLSearchParams(location.search);
  syncDisplayFromUrl();
  // A shared/reloaded relPath URL re-resolves collision-proof; check it first
  // (`?page=` remains for links written before relPath URLs were pushed).
  const relPath = params.get("relPath");
  if (relPath) {
    // Back from another dashboard page boots the reader again: the entry's place applies.
    if (documentCameBack()) pendingReadingPlace = readingPlaceIn(history.state);
    loadPageByRelPath(relPath, false, true, undefined, urlSlide);
  } else {
    const page = params.get("page");
    const effort = page ? null : effortFromUrl(params);
    const area = page || effort !== null ? null : areaFromUrl(params);
    if (page) loadPage(page, false);
    // `?quiz=1`: the fag quiz (plan muninn-fag-quiz, P1).
    // One opened before this first listing stays as the reader has it.
    else if (quizFromUrl(params)) {
      if (late && keepQuiz()) renderList();
      else renderQuiz();
    }
    // `?effort=<id>`: the effort page (work map P3), with no page behind it.
    else if (effort !== null) {
      renderEffort(effort);
      renderList();
    }
    // `?area=<id>`: an area of an areas wiki (plan muninn-fag-wiki-areas, P4).
    else if (area !== null) {
      renderArea(area);
    }
    // `?display=graph&issue=jira:KEY` with no page: the issue's graph alone.
    else if (graphMode && graphIssue && hasTracker()) {
      renderIssueGraph();
      renderList();
    } else keepingSidePlace(renderStart); // renders the list itself
  }
}

function applyPagesResponse(applied: PendingPages): void {
  if (pagesRefresh.bootRendered) adoptPagesAndRender(applied);
  else bootRender(applied);
}

/** Apply a page set that arrived while the reader had something open. Called at
 *  the top of every return-to-start / navigation path; a no-op when nothing is
 *  stashed, and `takePending` guarantees it lands exactly once.
 *
 *  Data + facets only: every caller (`renderStart`, `loadPage`/`loadPageByRelPath`
 *  → `fetchAndRenderPage`/`loadExplainer`) paints the list itself a moment later,
 *  so painting here would mean two full 953-row renders per user action.
 *  `renderEffort` paints no list of its own, so it repaints it when this
 *  returns true (something was applied). */
function applyPendingPages(): boolean {
  const pending = takePending(pagesRefresh);
  if (!pending) return false;
  if (!pagesRefresh.bootRendered) {
    bootRender(pending);
    return true;
  }
  adoptPagesDataAndFacets(pending);
  return true;
}

/** Paint the boot-only "this wiki isn't usable" pane. Suppressed once anything has
 *  rendered successfully — a slow boot response must not bury a healed page. */
function paintBootError(text: string, why: string): void {
  if (pagesRefresh.bootRendered) return;
  const html = frameWords().withWhy(text, why);
  // An open palette is still saying "Loading pages…".
  pagesError = html;
  // The first page's panel stands before the list: a page or the quiz opened from it stays.
  if (!drawsBeforePages() || ((shownView() ?? "start") === "start" && currentViewState() === "start")) {
    if (document.getElementById(START_SIDE_ID)) paintStartWithoutPages();
    else document.getElementById("articleWrap")!.innerHTML = `<div class="wiki-empty-state" ${WIKI_LOAD_ERROR_ATTR}="failed">${html}</div>`;
  }
  refreshFind();
  // A list the reader has searched in meanwhile still says, on a Norwegian wiki, that the pages are on their way.
  if (document.querySelector("#wikiList > .wiki-conn-empty")) renderList();
}

/** Distinguish the two WIKI-set failures the server reports: an unknown wiki
 *  ("no wiki configured…") vs. a registered wiki whose directory is missing on
 *  disk ("wiki directory not found") — different, accurate hints. */
function paintWikiSetError(error: string, status: number): void {
  const configured = /directory not found/i.test(error);
  const why = status >= 400 ? `HTTP ${status}${error ? `: ${error}` : ""}` : error;
  paintBootError(
    WIKI
      ? configured
        ? frameWords().wikiMissing(esc(WIKI))
        : frameWords().wikiUnknown(esc(WIKI), why)
      : "Wiki directory not found. Set <code>WIKI_DIR</code> in .env to the wiki path.",
    why,
  );
}

/** Fold an arrived `/api/wiki/pages` response in. Boot and refresh share every
 *  guard; only the error PAINTING is boot-only (a refresh nobody asked for that
 *  fails silently keeps the last good listing, which is strictly better). */
function handlePagesResponse(
  { text, status }: { text: string; status: number },
  seq: number,
  isBoot: boolean,
  force = false,
): ReceiveOutcome | "error" {
  let data: WikiPagesResponse | null = null;
  try {
    data = JSON.parse(text) as WikiPagesResponse;
  } catch {
    const why = status >= 400 ? `HTTP ${status}: malformed response` : "malformed response";
    if (isBoot) paintBootError(frameWords().wikiFailed("malformed response", why), why);
    return "error";
  }
  // Shape guard, not just `data.error`: without it a payload carrying no `pages`
  // array would set `allPages = undefined` and take the whole reader down.
  if (!data || !Array.isArray(data.pages)) {
    if (isBoot) paintWikiSetError((data && data.error) || "", status);
    return "error";
  }
  if (data.error && !data.pages.length) {
    if (isBoot) paintWikiSetError(data.error, status);
    return "error";
  }
  const fingerprint = pagesFingerprint(text);
  const receive = () => receivePages(pagesRefresh, {
    data,
    // `force` reports the START view whatever is on screen, which is the ONE
    // thing it overrides: every other guard — the sequence, the empty set, the
    // unchanged fingerprint — still runs. It is for a refetch the reader's own
    // write asked for (the series editor), where deferring the listing would
    // leave the fold and the header showing the state before the click.
    // So does the first listing under a page opened from the first page's panel:
    // the rail has nothing to keep, and `bootRender` draws again only what reads the listing.
    view: force || (drawsBeforePages() && !pagesRefresh.bootRendered) ? "start" : currentViewState(),
    seq,
    fingerprint,
    // The mirror line paints from every fresh response, not only an adopted one:
    // a deferred or unchanged listing still carries the current mirror health.
    onMirror: paintMirrorFromListing,
  });
  let outcome!: ReceiveOutcome;
  const take = () => {
    outcome = receive();
    if (outcome === "apply") applyPagesResponse({ data, fingerprint });
  };
  // The reader's own tab at the top of its page keeps the title in view; the panel is opened at a sentence.
  const wrap = document.getElementById("articleWrap");
  if (wrap && (wikiPanelFlag() || wrap.scrollTop > 0)) keepingText(wrap, take);
  else take();
  // Also for an unchanged listing, which repaints nothing. The open effort or
  // theme page waits on the rail's GET, or asks itself when the rail does not.
  if (outcome !== "stale") {
    retryFailedMap(withWiki, renderList);
    refreshEffortFromListing();
  }
  // Returned for the ONE caller that must know: a write's own refetch, where
  // `defer`/`empty`/`stale`/`unchanged` all mean the screen still shows the
  // listing from before the write.
  return outcome;
}

/**
 * Issue one listing request.
 *
 * `refresh` sends `?refresh=1`, which makes the server re-scan the wiki index
 * instead of serving its 5-minute TTL cache — without it a focus refetch usually
 * returns the very listing the tab already has, which is the entire bug this
 * exists to fix (measured ~140 ms warm rescan on a 953-page wiki; the 30 s
 * throttle bounds the cost). Reserved for a user actively returning to the tab:
 * the boot load and the idle heartbeat take the TTL-fresh plain fetch.
 */
function requestPages(opts: { refresh: boolean; boot?: boolean; force?: boolean }): void {
  void requestPagesAwaited(opts);
}

/** The same request, awaitable — so a caller that must repaint something ELSE
 *  once the listing is in (the series editor's header repaint) can. */
function requestPagesAwaited(opts: {
  refresh: boolean;
  boot?: boolean;
  force?: boolean;
}): Promise<ReceiveOutcome | "error"> {
  // Sequence + throttle stamp at REQUEST time: a hung request must not leave the
  // gate open for a pile-up, and responses are adopted in issue order.
  const seq = startFetch(pagesRefresh, Date.now());
  return fetch(withWiki("/api/wiki/pages" + (opts.refresh ? "?refresh=1" : "")))
    .then(async (r) => ({ text: await r.text(), status: r.status }))
    .then((answer) => handlePagesResponse(answer, seq, !!opts.boot, !!opts.force))
    .catch((err: Error): ReceiveOutcome | "error" => {
      if (opts.boot) paintBootError(frameWords().wikiFailed(esc(err.message), err.message), err.message);
      // Otherwise silent — a failed refresh keeps the last good listing.
      return "error";
    });
}

function maybeRefetchPages(refresh: boolean): void {
  if (document.hidden) return;
  if (!shouldRefetch(pagesRefresh, Date.now())) return;
  requestPages({ refresh });
  // The felles status rides the same triggers and throttle (finding 67).
  fellesSync?.refresh();
}

// The mirror line: painted from every listing, its age redrawn every minute.
let paintMirrorFromListing!: ReturnType<typeof installMirrorStatus>;

// Remember / return to the wiki last opened BY URL. Stored only when the URL
// named the wiki (remembering the resolved default would make the redirect inert
// exactly when it matters); read when it did not — a bare `/wiki` from the nav
// or the address bar — and applied as a full `location.replace` if the stored
// wiki is still one the picker offers. The pure rule is `lastWikiRedirect`.
function rememberOrRedirectWiki(): boolean {
  const sel = document.getElementById("wikiSelect") as HTMLSelectElement | null;
  const known = sel ? Array.from(sel.options, (o) => o.value).filter(Boolean) : [];
  const remember = rememberWikiName(location.search, WIKI, known);
  if (remember) {
    writeLastWiki(remember);
    return false;
  }
  const url = lastWikiRedirect({ search: location.search, stored: readLastWiki(), rendered: WIKI, known });
  if (!url) return false;
  location.replace(url);
  return true;
}

// ── boot() ────────────────────────────────────────────────────────────
/** The left pane's port onto the shell (`RailDeps`, `atlasDeps()`'s shape):
 *  live reads of the shell's state and the shell functions the rail calls. */
function railDeps(): RailDeps {
  return {
    WIKI: () => WIKI,
    allPages: () => allPages,
    listState,
    currentRelPath: () => currentRelPath,
    typeOrder: () => typeOrder,
    folderLabels: () => folderLabels,
    activityWeights: () => activityWeights,
    workedGate: () => workedGate,
    projects: () => projects,
    jiraKeys: () => jiraKeys,
    trackerLabels: () => trackerLabels,
    workFacts: () => workFacts,
    workMapThemes: () => workMapThemes,
    filters,
    pagesRefresh,
    withWiki,
    pageUrlByRelPath,
    typeLabel,
    recencyNow,
    sortMode,
    refreshCrumbHref,
    writeProjectParam,
    writeJiraParam,
    refreshStartBody,
    refreshStartStats,
    loadPageByRelPath,
    resetStaleRailPainted,
    railStaleBadge,
    refreshEffortFromListing,
    openWorkCardMenu,
    openThreadRowMenu,
    showWorkBoundaryStatus,
    chooseReaderLens,
  };
}

/** The stale check's port (`StaleDeps`). */
function staleDeps(): StaleDeps {
  return {
    WIKI: () => WIKI,
    currentRelPath: () => currentRelPath,
    renderedArticle: () => renderedArticle,
    startTab: () => startTab,
    withWiki,
    loadPageByRelPath,
  };
}

/** Role user's header on the pod marks Quiz on the quiz, else Wiki; no Quiz link, no change. */
function markUserNav(quiz: boolean): void {
  const link = (name: string) => document.querySelector(`header a[data-user-nav="${name}"]`);
  if (!link("quiz")) return;
  for (const [name, on] of [["quiz", quiz], ["wiki", !quiz]] as const) {
    link(name)?.classList.toggle("active", on);
    if (on) link(name)?.setAttribute("aria-current", "page");
    else link(name)?.removeAttribute("aria-current");
  }
}

/** What leaving the shown view means, run once by every `enterView` (F22). A
 *  page entered by its fetch keeps the shown identity until the response; the
 *  rest set it now, the shown page's hash cleared with its relPath (#829). An
 *  explainer renders its own breadcrumb; the other kinds show no page. */
function leaveView(kind: PaneViewKind, relPath: string | null): void {
  markUserNav(kind === "quiz");
  flushReadingPlace(); // the page's place, before its identity is cleared
  hideSelectionMenu();
  abortAgentRuns(); // the Agent pane's plan-card run belongs to the page left
  currentNear = null; // the page left stops boosting a find
  if (kind === "page") return;
  navInFlight = false; // no page navigation is in flight now
  if (kind !== "start") setAtlasFull(false); // the start view sets it per tab
  consumeUrlLens(); // a `?lens=` is spent by the first view that renders
  setCurrentName(null);
  setCurrentRelPath(relPath);
  currentPageHash = null;
  if (kind === "explainer") return;
  if (kind !== "graph") {
    graphMode = false;
    graphIssue = "";
  }
  removeGraph();
  hideBreadcrumb();
}

/** The effort page's port (`EffortDeps`). */
function effortDeps(): EffortDeps {
  return {
    WIKI: () => WIKI,
    allPages: () => allPages,
    filters,
    workMapThemes: () => workMapThemes,
    withWiki,
    pageUrlByRelPath,
    currentStartUrl,
    applyPendingPages,
  };
}

/** The areas view's port (`AreasDeps`). */
function areasDeps(): AreasDeps {
  return {
    WIKI: () => WIKI,
    allPages: () => allPages,
    filters,
    withWiki,
    pageUrlByRelPath,
    currentStartUrl,
    applyPendingPages,
    renderList: () => renderList(),
    registeredWikis: () => {
      const sel = document.getElementById("wikiSelect") as HTMLSelectElement | null;
      return sel ? Array.from(sel.options, (o) => o.value).filter(Boolean) : [];
    },
    goToStart,
  };
}

/** The fag quiz's port (`QuizDeps`). */
function quizDeps(): QuizDeps {
  return {
    WIKI: () => WIKI,
    withWiki,
    pageHrefIfListed: (relPath) => (allPages.some((p) => p.relPath === relPath) ? pageUrlByRelPath(relPath) : null),
    applyPendingPages,
    renderList: () => renderList(),
    filters,
  };
}

/** The Ask tab's port (`AskTurnPort`). */
function askDeps(): AskTurnPort {
  return {
    WIKI: () => WIKI,
    switchConnTab,
    reloadPageInPlace,
  };
}

/** The ⋯ menus' port (`MenusDeps`). */
function menusDeps(): MenusDeps {
  return {
    WIKI: () => WIKI,
    allPages: () => allPages,
    workFacts: () => workFacts,
    seriesMenuOpener,
    postSeriesWrite: getPostSeriesWrite,
    withWiki,
    closeSeriesMenu,
    seriesBaseHash,
    openPageAtLoad,
    adoptOwnSeriesHashes,
    refreshAfterSeriesWrite,
  };
}

/** The article controller's port (`ArticlePort`). */
function articleDeps(): ArticlePort {
  return {
    WIKI: () => WIKI,
    WIKI_ROOT: () => WIKI_ROOT,
    allPages: () => allPages,
    currentRelPath: () => currentRelPath,
    currentArticle: () => currentArticle,
    typeOrder: () => typeOrder,
    typeLabel,
    workedGate: () => workedGate,
    workedAxisOn: () => workedAxisOn,
    jiraKeys: () => jiraKeys,
    trackerLabels: () => trackerLabels,
    withWiki,
    recencyNow,
    repaintHeadCard,
    pageMarksIssues: adoptPageMarkIssues,
  };
}

/** The series editor's port (`SeriesPort`). */
function seriesDeps(): SeriesPort {
  return {
    WIKI: () => WIKI,
    allPages: () => allPages,
    currentRelPath: () => currentRelPath,
    withWiki,
    recencyNow,
    requestPagesAwaited,
    seriesStripHtml,
    openPageAtLoad,
    adoptOwnSeriesHashes,
  };
}

/** Set by the first {@link boot}; a second call throws (two listener sets). */
let booted = false;

/**
 * Wire the reader: every listener, timer, storage read, injected-global read and
 * boot fetch this file used to run at import, in their original source order —
 * the order is load-bearing (`keydown` handlers read `defaultPrevented`, the
 * click delegate must precede `initChatOptions`). Importing this module touches
 * nothing; `wiki-shell-client.ts` is the bundle entry that calls this once.
 * `dispose()` clears the two intervals (the listing heartbeat and the mirror
 * line's minute tick); listeners stay on the document.
 */
export function boot(): { dispose(): void } {
  if (booted) throw new Error("boot() called twice: the reader is already wired");
  booted = true;
  let mirrorTimer: ReturnType<typeof setInterval> | undefined;
  const asked = new URLSearchParams(location.search), slide = asked.get(SLIDE_PARAM) ?? "";
  pendingUrlLens = asked.get(LENS_PARAM);
  if (/^\d+$/.test(slide)) urlSlide = Number(slide);
  // Taken out at once: Back to this address, or a reload under the open slide, would open it again.
  if (asked.has(SLIDE_PARAM)) {
    const u = new URL(location.href);
    u.searchParams.delete(SLIDE_PARAM);
    history.replaceState(history.state, "", u);
  }
  WIKI = readActiveWikiName();
  WIKI_ROOT = readActiveWikiRoot();
  FIND_SELF_WIKI = readFindSelfWiki();
  FIND_ROWS_WIKI = readFindRowsWiki();
  initStartCards({
    withWiki,
    resolvePageName: relPathToName,
    workMapRunAt: () => getWorkMapRunAt(),
    // One map cache for the card, the rail and the effort page (P4). The ↻ poll
    // asks `fresh` and hands a newer map back through `adoptWorkMap`.
    fetchWorkMap: (fresh) => (fresh || getWorkMapRunAt() === null ? getWorkMap(withWiki) : workMapFetchFor(getWorkMapRunAt()!, withWiki)),
    adoptWorkMap,
    pages: () => allPages,
    waitsCounted: () => waitsCounted,
    hrefFor: pageUrlByRelPath,
    effortHref: effortHrefFor,
    onStruckMoved: () => {
      renderList();
      refreshEffortFromListing();
      repaintHeadCard();
    },
  });
  initWikiVisuals();
  initRailResize();
  initPaneResize();
  initDiscussHandoff({ wiki: () => FIND_SELF_WIKI || WIKI, relPath: () => currentRelPath });
  initDiscussTab({ wiki: () => FIND_SELF_WIKI || WIKI, relPath: () => currentRelPath, reload: () => reloadPageInPlace(currentRelPath ?? undefined) });
  initExplained({ wiki: () => FIND_SELF_WIKI || WIKI, relPath: () => currentRelPath, switchTab: (tab) => switchConnTab(tab), titleFor: (rel) => allPages.find((p) => p.relPath === rel)?.title ?? null });
  initPaneToggles();
  // The one-time cleanup that ships with the removal of `Recently opened`: the
  // `muninn.wiki.recents.v1:*` keys a reader already carries are dropped here,
  // before the first render, and nothing writes one again. Boot-time and
  // idempotent — see `purgeRecentsKeys` for why the prefix is the whole contract.
  purgeRecentsKeys();
  initRail(railDeps());
  initStale(staleDeps());
  setViewTeardown(leaveView);
  initEffort(effortDeps());
  initAreas(areasDeps());
  initQuiz(quizDeps());
  // A Kontroll comment, kept with its question while the pane repaints.
  document.body.addEventListener("input", (e) => {
    const t = e.target as HTMLElement | null;
    if (t) handleQuizInput(t);
  });
  initAsk(askDeps());
  initMenus(menusDeps());
  initArticle(articleDeps());
  registerStale();
  initSeries(seriesDeps());
  registerSeriesInputs();
  document.addEventListener("mouseover", (e) => {
    const t = e.target as HTMLElement | null;
    const node = t?.closest?.(GRAPH_NODE_SEL);
    if (node) lightGraph(node.getAttribute(GRAPH_NODE_ATTR));
  });
  document.addEventListener("mouseout", (e) => {
    const t = e.target as HTMLElement | null;
    if (!t?.closest?.(GRAPH_NODE_SEL)) return;
    const to = (e as MouseEvent).relatedTarget as HTMLElement | null;
    if (!to?.closest?.(GRAPH_NODE_SEL)) lightGraph(null);
  });
  document.addEventListener("focusin", (e) => {
    const t = e.target as HTMLElement | null;
    // Focus leaving the nodes (into the card, say) falls back to the card's node.
    const node = t?.closest?.(GRAPH_NODE_SEL);
    lightGraph(node ? node.getAttribute(GRAPH_NODE_ATTR) : null);
  });
  document.addEventListener("change", (e) => {
    const t = e.target as HTMLSelectElement | null;
    if (!t) return;
    if (t.id === GRAPH_LEVEL_ID) graphLevel = Number(t.value) as GraphLevel;
    else if (t.id === GRAPH_DEPTH_ID) graphDepth = Number(t.value);
    else return;
    loadGraph();
  });
  // Escape with a card open, and no other owner active, closes the card and
  // nothing else. Capture phase, so it runs before the pane keys' bubble
  // listener, which would leave focus mode.
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || !graphCardId || document.getElementById(GRAPH_CARD_ID)?.hidden) return;
      if (escapeOwnedElsewhere()) return;
      e.preventDefault();
      e.stopPropagation();
      closeGraphCard();
    },
    true,
  );
  document.addEventListener("keydown", (e) => {
    // Any open modal or menu, not only one around the focused element
    // (`modalOpen` says why).
    const toggles = graphKeyToggles(readerKeyEventOf(e));
    // Only where the toggle is rendered (in Overview perhaps in a closed «Om siden», which graph
    // mode opens): an article or issue graph on a tracker wiki, never the overview or an Ask answer.
    if (!toggles || !document.getElementById(GRAPH_TOGGLE_ID)) return;
    e.preventDefault();
    toggleGraph();
  });
  // `v` swaps Overview and All, as the top bar's lens switch does; a no-op
  // where the page shows no lens switch.
  document.addEventListener("keydown", (e) => {
    if (!lensKeyToggles(readerKeyEventOf(e))) return;
    if (toggleLens(document.getElementById("articleWrap")!)) e.preventDefault();
  });
  // `m` opens «Mer», `?` the keys and marks sheet (wiki-key-sheet.ts).
  document.addEventListener("keydown", onHeaderKey);
  // `h` goes home: the start view, as the wiki crumb does.
  document.addEventListener("keydown", (e) => {
    if (!homeKeyGoes(readerKeyEventOf(e)) || navMenuOpen(document)) return;
    e.preventDefault();
    goToStart();
  });
  // ── Event wiring (all clicks delegated) ───────────────────────────────
  document.body.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest && target.closest("#wikiWhatsNewRefresh, #wikiWhatsNewRetry")) {
      loadDigest(true);
      return;
    }
    if (typeof target.closest === "function" && handleWorkCardClick(target)) return;
    if (target.closest && target.closest("#wikiIndexReindex")) {
      startReindex();
      return;
    }
    // The areas view's cards, window chips and «Without me» (P4).
    if (typeof target.closest === "function" && handleAreasClick(target, e)) return;
    // The fag quiz's rail link, tabs, options and verdicts (plan muninn-fag-quiz, P1).
    if (typeof target.closest === "function" && handleQuizClick(target, e)) return;
    // Effort links (the Your work card, the effort page) open in the reader;
    // a modifier or middle click keeps the anchor's own href.
    const effortLink = target.closest ? target.closest("[data-effort-link]") : null;
    const effortHome = target.closest ? target.closest("[data-effort-home]") : null;
    const effortRetry = target.closest ? target.closest("#wikiEffortRetry") : null;
    if (effortLink || effortHome || effortRetry) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      if (effortLink) openEffort(effortLink.getAttribute("data-effort-link") || "");
      else if (effortRetry && getEffortOpen() !== null) renderEffort(getEffortOpen()!);
      else if (effortHome) {
        goToStart();
        document.getElementById("wikiWorkCard")?.scrollIntoView({ block: "start" });
      }
      return;
    }
    const crumb = target.closest ? target.closest(".wiki-bc-wiki") : null;
    if (crumb) {
      // Plain click only: a modifier/middle click keeps the anchor's own href.
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      goToStart();
      return;
    }
    if (target.closest && target.closest("#wikiIndexRefresh")) {
      loadIndexCoverage(true);
      return;
    }
    // Coverage footer under the page list → open the full Index card on the start
    // view (it lazy-loads there); scroll it into view once the render settles.
    if (target.closest && target.closest("#wikiCoverageLink")) {
      goToStart();
      setTimeout(() => {
        const card = document.getElementById("wikiIndexCard");
        if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 0);
      return;
    }
    const tab = target.closest ? target.closest(".wiki-tab[data-tab]") : null;
    if (tab) {
      switchStartTab(tab.getAttribute("data-tab"));
      return;
    }
    // Right rail Connections | Ask tab switch (manual — focus the Ask box).
    const connTab = target.closest ? target.closest(".wiki-conn-tab") : null;
    if (connTab) {
      switchConnTab(connTab.getAttribute("data-conntab") || "conn", true);
      return;
    }
    // The article pill opens the STALE tab; the home line opens the home's Stale tab.
    if (target.closest && target.closest("[data-stale-pill]")) {
      e.preventDefault();
      // A collapsed pane hides the tab and focus mode hides the pane: show it first.
      revealRightPane();
      switchConnTab("stale");
      return;
    }
    if (target.closest && target.closest("[data-stale-home-open]")) {
      e.preventDefault();
      switchStartTab("stale");
      return;
    }
    // The STALE tab's buttons, before the nav-link branch below.
    const staleCheck = target.closest ? target.closest("[data-stale-check]") : null;
    if (staleCheck) {
      void runStaleCheckClient(staleCheck.getAttribute("data-stale-page") || "");
      return;
    }
    const staleVerdict = target.closest ? target.closest("[data-stale-verdict]") : null;
    if (staleVerdict) {
      void postStaleVerdict(staleVerdict);
      return;
    }
    const staleApply = target.closest ? target.closest("[data-stale-apply]") : null;
    if (staleApply) {
      void postStaleFix(staleApply, "apply");
      return;
    }
    const staleSend = target.closest ? target.closest("[data-stale-send]") : null;
    if (staleSend) {
      void postStaleFix(staleSend, "send");
      return;
    }
    // The rail's ★ lives inside a `[data-relpath]` row; it is the list's own
    // listener's business, and opening the page as well is not what a click on it
    // means. Skipped HERE rather than by stopping propagation in that listener, so
    // one widget's handler cannot silence document-level listeners that have
    // nothing to do with it.
    if (target.closest && target.closest("[data-pin]")) return;
    // The work thread's 📌 is the list's own listener's business too.
    if (target.closest && target.closest("[data-thread-pin]")) return;
    // And the work thread ⋯ menus (PR 4): a focus row's own ⋯ sits inside a
    // `[data-relpath]` row, and the popover is appended to `document.body`.
    if (target.closest && target.closest(`[data-thread-row-menu], [data-work-card-menu], #${WORK_POP_ID}`)) return;
    // Same rule for the group chip and the section fold: both live inside a
    // `[data-relpath]` row, both belong to the list's own listener, and a click on
    // either means "show me what is folded here", never "open this page".
    if (target.closest && target.closest("[data-fold-key]")) return;
    // And a Latest row's effort chip (rail tabs PR 1): it opens the effort in
    // the Efforts tab, never the row's page.
    if (target.closest && target.closest("[data-rail-effort-jump]")) return;
    // Same rule again for the series editor: its `⋯` opener sits inside a
    // `[data-relpath]` row (the rail's and the Related-work panel's), and its
    // popover is appended to `document.body`, so without this skip a click on
    // either OPENED THE PAGE underneath — measured, one navigation per menu open.
    // Skipped by SELECTOR rather than by stopping propagation in the editor's own
    // listener, which runs after this one: the ★ and the fold chip settled that
    // rule for exactly this shape.
    if (
      target.closest &&
      target.closest(`[${SERIES_MENU_ATTR}], [${SERIES_EDIT_ATTR}], #${SERIES_MENU_ID}`)
    ) {
      return;
    }
    // Related work's order toggle and ▸ second hop. The ▸ sits INSIDE a
    // `[data-relpath]` row, so it is claimed here, before the nav-link branch
    // below would open the row's page.
    const relOrderBtn = target.closest ? target.closest(`[${RELATED_ORDER_ATTR}]`) : null;
    if (relOrderBtn) {
      e.preventDefault();
      setRelatedOrder(parseRelatedOrder(relOrderBtn.getAttribute(RELATED_ORDER_ATTR)));
      return;
    }
    const relHopBtn = target.closest ? target.closest<HTMLButtonElement>(`[${RELATED_HOP_ATTR}]`) : null;
    if (relHopBtn) {
      e.preventDefault();
      toggleRelatedHop(relHopBtn);
      return;
    }
    // The article header's project hub chip. Delegated here rather than bound at
    // render time because `#articleWrap`'s innerHTML is replaced on every page
    // load — and checked BEFORE the nav-link branch, since the chip sits inside the
    // article head, which that branch would otherwise not claim but future markup
    // might.
    const hubChip = target.closest ? target.closest("[data-project-hub]") : null;
    if (hubChip) {
      e.preventDefault();
      applyProjectFilter(hubChip.getAttribute("data-project-hub") || "");
      return;
    }
    // The effort card's ARBEIDET line folds the card (D2).
    const hcLine = target.closest?.<HTMLElement>(`.${LINE_CLASS}`);
    if (hcLine) return toggleHeadCardFold(hcLine);
    // The series strip's `continue at:` link. Delegated for the hub chip's reason
    // — `#articleWrap`'s innerHTML is replaced on every page load — and by relPath
    // rather than by name, since two pages of one series can share a stem.
    const seriesGo = target.closest ? target.closest("[data-series-go]") : null;
    if (seriesGo) {
      e.preventDefault();
      const rel = seriesGo.getAttribute("data-series-go") || "";
      if (rel) loadPageByRelPath(rel, true);
      return;
    }
    // A reveal control on an empty surface (the rail, Hubs): turn the toggle on.
    if (target.closest && target.closest(`[${RETIRED_REVEAL_ATTR}]`)) {
      e.preventDefault();
      setShowRetired(true);
      // The repaint removed the control that had focus; the options button that
      // holds the toggle it turned on is where a keyboard reader continues.
      document.getElementById("wikiOptionsBtn")?.focus();
      return;
    }
    // The retired banner's successor link — same shape as `continue at:`, but a
    // modified click keeps the anchor's own href (a new tab is a fair ask here).
    const cullGo = target.closest ? target.closest(`[${CULL_GO_ATTR}]`) : null;
    if (cullGo) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      const rel = cullGo.getAttribute(CULL_GO_ATTR) || "";
      if (rel) loadPageByRelPath(rel, true);
      return;
    }
    // Graph mode: the toggle, a node (opens its card), the card's controls.
    if (target.closest && target.closest(`#${GRAPH_TOGGLE_ID}`)) {
      e.preventDefault();
      toggleGraph();
      return;
    }
    const graphFocus = target.closest ? target.closest(`[${GRAPH_FOCUS_ATTR}]`) : null;
    if (graphFocus) {
      e.preventDefault();
      focusGraphNode(graphFocus.getAttribute(GRAPH_FOCUS_ATTR) || "");
      return;
    }
    const graphOpen = target.closest ? target.closest(`[${GRAPH_OPEN_ATTR}]`) : null;
    if (graphOpen) {
      e.preventDefault();
      graphMode = false;
      graphIssue = "";
      loadPageByRelPath(graphOpen.getAttribute(GRAPH_OPEN_ATTR) || "", true);
      return;
    }
    if (target.closest && target.closest(`[${GRAPH_CARD_CLOSE_ATTR}]`)) {
      e.preventDefault();
      closeGraphCard();
      return;
    }
    const graphNode = target.closest ? target.closest(`[${GRAPH_NODE_ATTR}]`) : null;
    if (graphNode) {
      e.preventDefault();
      openGraphCard(graphNode.getAttribute(GRAPH_NODE_ATTR) || "");
      return;
    }
    // Connections' Link and Link all. Before the Jira key below: a Link button
    // sits beside a key, never inside one, but the order is the decision.
    const issueLink = target.closest ? target.closest<HTMLButtonElement>(`[${ISSUE_LINK_ATTR}]`) : null;
    if (issueLink) {
      e.preventDefault();
      if (issueLink.disabled || !currentRelPath) return;
      void linkIssue(
        currentRelPath,
        issueLink.getAttribute("data-issue-tracker") || "",
        issueLink.getAttribute(ISSUE_LINK_ATTR) || "",
      );
      return;
    }
    if (target.closest && target.closest(`[${ISSUE_LINK_ALL_ATTR}]`)) {
      e.preventDefault();
      void linkAllIssues();
      return;
    }
    // The provenance strip's Jira key: the key itself narrows the page list to the
    // pages serving that issue. Delegated here for the hub chip's reason — the
    // strip lives inside `#articleWrap`, whose innerHTML is replaced on every load.
    const provJira = target.closest ? target.closest("[data-prov-jira]") : null;
    if (provJira) {
      e.preventDefault();
      const key = provJira.getAttribute("data-prov-jira") || "";
      // Re-clicking the active key clears it, the chip row's own convention — so a
      // reader who filtered from the strip can undo it from the same control.
      applyJiraFilter(filters.jira === key ? "" : key);
      return;
    }
    // The ⧉ copy button on a chain row. The id is carried ON the button rather
    // than re-read from the row at click time, the ⧉ Copy path rule: the string
    // reported and the string copied cannot then be different sessions. Checked
    // BEFORE the disclosure below, because the button sits INSIDE the chain the
    // line opens — the outer `closest` would otherwise never be reached, but the
    // order is what makes that a decision rather than a coincidence of markup.
    const sessCopy = target.closest ? target.closest<HTMLButtonElement>("[data-sess-copy]") : null;
    if (sessCopy) {
      e.preventDefault();
      copySessionId(sessCopy);
      return;
    }
    // The Stamp button on a ghost row. BEFORE the disclosure, for the ⧉ button's
    // reason: it sits inside the chain the line opens.
    const provStamp = target.closest
      ? target.closest<HTMLButtonElement>("[data-prov-stamp]")
      : null;
    if (provStamp) {
      e.preventDefault();
      void stampGhost(provStamp);
      return;
    }
    // The provenance line itself: one disclosure over the chain under the title.
    // Delegated for the same reason as the two above — `#articleWrap`'s innerHTML
    // is replaced on every page load, so a listener bound at render time would be
    // re-bound per page and lost on the next one.
    const provToggle = target.closest
      ? target.closest<HTMLButtonElement>("[data-prov-toggle]")
      : null;
    if (provToggle) {
      e.preventDefault();
      toggleProvChain(provToggle);
      return;
    }
    if (target.closest && target.closest("[data-prov-retry]")) {
      e.preventDefault();
      retryProvStrip();
      return;
    }
    const link = target.closest ? target.closest(NAV_LINK_SELECTOR) : null;
    if (!link) return;
    // `navTargetFrom` prefers `data-relpath` — the only key that names ONE page on a
    // wiki with same-stem pages. The decision is pure + unit-tested (`wiki-nav.ts`);
    // this listener only does the DOM half.
    const targetPage = navTargetFrom(link);
    if (!targetPage || leavesToHref(e, link)) return;
    e.preventDefault();
    openNavTarget(targetPage, true);
  });
  registerMenus();
  registerRail();
  registerRailOptions();
  // An in-article `#id` link to a card inside a closed fold: open it on the way.
  window.addEventListener("hashchange", () => {
    const article = document.querySelector("#articleWrap > .wiki-article");
    if (article) revealHashTarget(article);
  });
  window.addEventListener("popstate", () => {
    // Back/Forward is a navigation: an open find palette's rows describe the
    // page being left.
    if (isFindOpen()) closeFind(false);
    const params = new URLSearchParams(location.search);
    // The project rides in the URL, so Back/Forward is a facet change too — and it
    // is the one path where the address bar leads. Adopted on EVERY branch (the
    // article ones included: the rail keeps its chips while a page is open), and
    // repainted only when it actually moved.
    const projectBefore = filters.project;
    adoptProjectFilter(true);
    if (filters.project !== projectBefore && !waitsForPages()) repaintForProject(false);
    // Same for the jira facet — same reason, same `false` (Back/Forward is not a
    // filter click, so a collapsed Filters stack stays collapsed).
    const jiraBefore = filters.jira;
    adoptJiraFilter(true);
    if (filters.jira !== jiraBefore && !waitsForPages()) repaintForJira(false);
    // With no list to repaint, the first page's panel still has links, and stands until the page asked for comes.
    if (waitsForPages()) refreshStartSide();
    // Graph mode is URL state: Back and Forward restore it with the page.
    syncDisplayFromUrl();
    // A relPath URL round-trips collision-proof (and is what every in-reader
    // navigation now pushes); check it first, `?page=` stays for older links.
    const relPath = params.get("relPath");
    // The page on screen, in another display state: switch the display, never
    // refetch the page (that reset its scroll and re-ran everything under it).
    // Only while the pane shows that page: a failed load keeps the previous
    // page's identity under its error.
    const shown = document.querySelector("#articleWrap > .wiki-article, #articleWrap > .wiki-explainer-frame");
    if (relPath && relPath === currentRelPath && getCurrentName() && !navInFlight && shown) {
      applyDisplay();
      return;
    }
    if (relPath) {
      pendingReadingPlace = readingPlaceIn(history.state);
      loadPageByRelPath(relPath, false);
      return;
    }
    const page = params.get("page");
    const effort = page ? null : effortFromUrl(params);
    const area = page || effort !== null ? null : areaFromUrl(params);
    if (page) loadPage(page, false);
    else if (quizFromUrl(params)) renderQuiz();
    else if (effort !== null) renderEffort(effort);
    else if (area !== null) renderArea(area);
    else if (graphMode && graphIssue && hasTracker()) renderIssueGraph();
    else {
      syncStartTabFromUrl();
      renderStart();
      loadStaleSummary();
    }
  });
  // The reader's place on a page, kept in its history entry for Back: a fold
  // opened or closed (`toggle` does not bubble), and the pane's scroll.
  const articleWrapEl = document.getElementById("articleWrap");
  articleWrapEl?.addEventListener("toggle", recordReadingPlace, true);
  articleWrapEl?.addEventListener("scroll", () => {
    clearTimeout(readingPlaceTimer);
    readingPlaceTimer = setTimeout(recordReadingPlace, 200);
  }, { passive: true });
  // Leaving the document (another dashboard page, a reload, a closed tab).
  window.addEventListener("pagehide", flushReadingPlace);
  // Every entry the reader pushes (a page, the start view, an effort page,
  // graph mode, a ref-link jump, in this file or a controller) first records
  // the place on screen into the entry it leaves, so no push drops a scroll
  // still in the debounce. One seam, not one flush per push site.
  const nativePushState = history.pushState;
  history.pushState = function (this: History, data: unknown, unused: string, url?: string | URL | null): void {
    flushReadingPlace();
    nativePushState.call(this, data, unused, url);
  };
  document.getElementById("wikiAskBtn")?.addEventListener("click", askQuestion);
  document.getElementById("wikiAskInput")?.addEventListener("keydown", (e) => {
    const ke = e as KeyboardEvent;
    if (ke.key === "Enter" && !ke.shiftKey) { e.preventDefault(); askQuestion(); }
  });
  // Re-open a stored answer from the session history (no re-ask), or clear the
  // session via the header affordance.
  document.getElementById("wikiAskHistory")?.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("#wikiAskHistClear")) { clearAskSession(); return; }
    const item = target.closest("[data-ask-idx]");
    if (!item) return;
    const idx = parseInt(item.getAttribute("data-ask-idx") || "-1", 10);
    const turn = getAskTurns()[idx];
    if (turn) showAskAnswer(turn, "");
  });
  // Follow-up bar (in the article pane) — delegated at the document level because
  // `showAskAnswer` replaces the pane per turn, destroying any direct listeners.
  document.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    if (t.closest("#wikiFollowupBtn")) submitFollowup();
    else if (t.closest("#wikiRememberBtn")) submitRemember();
    else if (t.closest("#wikiChatEscBtn")) submitChatEscalate(false);
    // Explicit "start another thread anyway" after a 409 (never automatic).
    else if (t.closest("#wikiChatEscNewBtn")) submitChatEscalate(true);
    // 📤 Share — `openArticleShare` (article controller) IMPORTS the dialog rather
    // than loading the standalone bundle: this file IS a bundle, and doing both would
    // put two copies of the module (two states, two listener sets) on the same page.
    else if (t.closest("#" + SHARE_BTN_ID)) openArticleShare();
    else if (t.closest("#" + FELLES_BTN_ID)) {
      const relPath = t.closest("#" + FELLES_BTN_ID)?.getAttribute("data-felles-relpath") || "";
      if (relPath && fellesPublishBin && WIKI_ROOT) {
        openFellesPublishDialog({
          wiki: WIKI || "",
          relPath,
          bin: fellesPublishBin,
          root: WIKI_ROOT,
          bucket: fellesPublishBucket,
          onRun: () => void fellesSync?.load({ afterRun: true }),
        });
      }
    }
    // ⧉ Copy path — delegated like its neighbours because the breadcrumb's
    // innerHTML is rewritten on every navigation, which would drop a direct
    // listener on the second page the reader opens.
    else if (t.closest("#" + COPY_PATH_BTN_ID))
      copyArticlePath(t.closest("#" + COPY_PATH_BTN_ID) as HTMLButtonElement);
    // ⌖ Show in list — delegated for the same reason.
    else if (t.closest("#wikiLocateBtn")) showOpenPageInList();
    else if (t.closest("#wikiFactcheckAppendBtn")) submitFactcheckAppend();
    // ↻ claim retry — the row buttons are injected into the answer body by a DOM
    // pass, so they are delegated by ATTRIBUTE rather than by id.
    else if (t.closest("[data-claim-retry-btn]")) {
      const btn = t.closest("[data-claim-retry-btn]") as HTMLButtonElement;
      if (!btn.disabled) submitClaimRetry(Number(btn.getAttribute("data-claim-retry-btn")));
    } else if (t.closest("#wikiClaimRetryAll")) {
      if (getAskShownTurn()) void retryAllClaims(getAskShownTurn()!);
    }
    else if (t.closest("#wikiClaimRetryCancel")) cancelClaimRetryBatch();
    else if (t.closest("#wikiFactcheckIntegrateBtn")) submitFactcheckIntegrate();
    else if (t.closest("#wikiFcIntAccept")) acceptFactcheckIntegrate();
    else if (t.closest("#wikiFcIntCancel")) cancelFactcheckIntegrate();
  });
  // The chat-options dialog wires its OWN click/change/input/keydown delegates —
  // HERE, deliberately, the slot its `change` listener used to occupy, i.e. AFTER
  // the click delegate above. The dialog's click-away test reads
  // `document.contains(target)`, and a branch above that synchronously detaches its
  // own target (`cancelFactcheckIntegrate`) must still run BEFORE that test, exactly
  // as it did when every branch lived in one listener.
  //
  // Note that ALL the click delegates run for every click — the one above, the
  // dialog's own (registered inside this call) and the `document.body` navigation
  // delegate (`NAV_LINK_SELECTOR` — `[data-wiki-page]`/`[data-page]`/`[data-relpath]`,
  // registered first) — so their
  // selector sets must stay disjoint. The shell's sets are the `if / else if`
  // chain above and the body delegate; the dialog's is the chain in
  // `wireChatOptions` (`wiki-chat-options.ts`). One chain made that exclusivity
  // structural; three make it a convention nothing enforces.
  // The find palette (`/`, ⌘K): ranks `allPages` in the browser, boosted by the
  // open page's `near` map. It owns every key pressed inside it; its opening
  // listener is document-level, bubble phase. See `wiki-find-palette.ts`.
  initFindPalette({
    names: {
      from: "listing",
      getPages: () => allPages,
      listingState: () => (pagesLoaded ? "ready" : pagesError !== null ? "failed" : "loading"),
      getNear: () => (currentNear && currentNear.relPath === currentRelPath ? currentNear.near : {}),
      getScannedAt: () => scannedAtMs,
    },
    // Every row it opens in place is of the open wiki.
    openPage: (_wiki, relPath, slide) => loadPageByRelPath(relPath, true, true, undefined, slide),
    hrefFor: (_wiki, relPath) => pageUrlByRelPath(relPath),
    onOpen: () => hideRefPeek(),
    // Everywhere rows name a root by its FIRST registry entry; on aliased roots
    // that is not the requested name, and under the WIKI_DIR override `WIKI` is "".
    selfWiki: () => FIND_ROWS_WIKI,
    // The read slice (nais) does not register the Everywhere route.
    everywhere: () => wikiToolsFlag(),
    ownPages: () => (wikiToolsFlag() ? ownPagesOn(window.__find?.own ?? [], location.pathname, "") : []),
  });
  initChatOptions({
    getShownTurn: getAskShownTurn,
    getAskTurns,
    getCurrentArticle: () => currentArticle,
    getOutgoingTitles: getCurrentOutgoingTitles,
    postAskChat,
    refreshChatEscalateBar,
  });
  registerIntegratePreviewInputs();
  document.addEventListener("keydown", (e) => {
    const ke = e as KeyboardEvent;
    if (ke.key !== "Enter" || ke.shiftKey) return;
    if ((ke.target as HTMLElement)?.id === "wikiFollowupInput") {
      ke.preventDefault();
      submitFollowup();
    }
  });
  // The key peek and the Trace view (Discuss v2 PR 6): Trace cards are placed as the menu's are.
  initKeyTrace({
    wiki: () => FIND_SELF_WIKI || WIKI,
    relPath: () => currentRelPath,
    hrefFor: pageUrlByRelPath,
    mentionsOn: selectionMenuMentionsOn,
    place: placeInlineCard,
    live: inlineCardLive,
  });
  // A selection's bar and right-click menu (Discuss v2 PR 5): its own
  // listeners, registered here where the Explain pill's were. Not in the chat's
  // source panel, which hides it: Enter and the arrows would still be its keys.
  if (!wikiPanelFlag()) initSelectionMenu({
    wiki: () => FIND_SELF_WIKI || WIKI,
    relPath: () => currentRelPath,
    currentName: () => getCurrentName(),
    // `currentArticle`, never an `allPages` lookup by name (first match on a stem).
    pageType: () => currentArticle?.type ?? null,
    graphId: GRAPH_SECTION_ID,
    explainUrl: (sel, heading) => explainUrlFor(sel, heading),
    factcheck: activateFactcheckSel,
    hrefFor: pageUrlByRelPath,
  });
  // Whole-article Fact check — a bar tool, needs no selection.
  document.addEventListener("mousedown", (e) => {
    const t = e.target as HTMLElement;
    if (t.closest && t.closest("#wikiFactcheckArticleBtn")) activateFactcheckArticle();
  });
  // ── Explainer-iframe bridge ───────────────────────────────────────────
  // Standalone HTML explainers render in a sandboxed (opaque-origin) iframe, so the
  // parent can't read their selection directly — the injected forwarder posts it up
  // (see src/wiki/explainer-bridge.ts). Trust a message ONLY when the current page
  // is that explainer AND the event's source is the live frame's contentWindow
  // (looked up per event — never cached across navigations). Everything else is
  // ignored silently (other pages/extensions post messages constantly).
  window.addEventListener("message", (e: MessageEvent) => {
    if (!getCurrentName()) return;
    const meta = currentArticle;
    if (!meta || meta.type !== "explainer") return;
    const frame = document.querySelector(".wiki-explainer-frame") as HTMLIFrameElement | null;
    if (!frame || e.source !== frame.contentWindow) return;
    const data = e.data as { type?: string; sel?: unknown; heading?: unknown };
    if (!data || typeof data !== "object") return;
    if (data.type === "wiki-explain-clear") return hideSelectionMenu();
    if (data.type !== "wiki-explain-sel") return;
    const raw = typeof data.sel === "string" ? data.sel.trim() : "";
    if (raw.length < SEL_MIN_CHARS) return hideSelectionMenu();
    // Cap at the same ceiling as the md path (server re-caps too). No rect
    // crosses the frame: the bar sits at the frame's top.
    showSelectionBarForExplainer(raw.length > SEL_MAX_CHARS ? raw.slice(0, SEL_MAX_CHARS) : raw, typeof data.heading === "string" ? data.heading : "");
  });
  registerRailMenuKeys();
  window.addEventListener("focus", () => maybeRefetchPages(true));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) maybeRefetchPages(true);
  });
  // The never-blurred tab: visible on a second monitor for hours, firing neither
  // event. Same gate, but the PLAIN fetch — server TTL freshness is fine for idle
  // drift.
  const refetchTimer = setInterval(() => maybeRefetchPages(false), WIKI_REFETCH_TICK_MS);
  paintMirrorFromListing = installMirrorStatus({ now: () => Date.now(), setInterval: (tick, ms) => (mirrorTimer = setInterval(tick, ms)) });
  // ── Boot ──────────────────────────────────────────────────────────────
  // Two independent flags, one installer (`wikiBlockedSelectorFor`):
  //   - a wiki-readonly INSTANCE dims + blocks the write actions (➕ / ✎ / Apply /
  //     Draft synthesis);
  //   - a read-only WIKI (`WIKI_READONLY_ROOTS`) adds the egress family — Share,
  //     both fact-check buttons, Explain, Discuss, Ask / New chat / follow-up /
  //     Remember, the escalate bar and the claim-retry ↻ — and disables the two
  //     question inputs.
  // Either way the refusal is visible before the click rather than after a 403.
  // No-op when neither flag is set (no listeners installed at all).
  installWikiReadonlyGuard();
  // Rehydrate any persisted Ask session into the "This session" list (does not
  // auto-show an answer). Safe at boot — the history element is static.
  rehydrateAskSession();
  // The start tab is resolved HERE, once, whatever the page fetch does: an article
  // deep link needs it for its crumb, and a boot whose fetch failed heals through
  // `bootRender`'s early return with the reader possibly elsewhere — a sync
  // inside that function was skipped on exactly that path.
  syncStartTabFromUrl();
  if (!rememberOrRedirectWiki()) {
    requestPages({ refresh: false, boot: true });
    if (hasStartSide()) {
      adoptProjectFilter(true);
      adoptJiraFilter(true);
      if (opensFirstPage()) renderStart();
    }
    const beside = wikiPanelFlag() && new URLSearchParams(location.search).get("relPath");
    if (beside) loadPageByRelPath(beside, false, true, undefined, urlSlide);
  }

  return {
    dispose() {
      history.pushState = nativePushState;
      clearInterval(refetchTimer);
      if (mirrorTimer !== undefined) clearInterval(mirrorTimer);
    },
  };
}
