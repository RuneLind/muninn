import {
  parseBlocks,
  scanInlineComponents,
  normalizeCalloutTone,
  normalizePillTone,
  parseResolvedDate,
  normalizeVerdictValue,
  normalizeFactVerdict,
  factClaimIndex,
  factClaimNumberFromHeading,
  FACT_VERDICT_MARK,
  FACT_VERDICT_WORD,
  FACT_COUNT_WORD,
  parseMeterAttrs,
  firstCodeBlock,
  diffLineClass,
  parseChecklist,
  nextMovesLanes,
  isSettledSection,
  laneFromAttrs,
  laneLeadText,
  isTaskList,
  runChecklistBody,
  runChecklistSteps,
  taskListRows,
  componentBlocks,
} from "../format/markdown-ast.ts";
import type { Block, ChecklistList, ChecklistRow, ComponentName, FactVerdict, ListChild, NextMovesLane } from "../format/markdown-ast.ts";
import { withoutComponentTags } from "../format/component-observer.ts";
import { ordinals, renderBlocks, type BlockRenderer, type ListNest, type RenderedChild } from "../format/block-renderer.ts";
import { Placeholders, escapeHtml } from "../format/markdown-core.ts";
import { beforeAfterChipsHtml, htmlText, labelGridItems, numberCellHtml, numberColumns, verdictCell, type LabelItem } from "../format/reader-shapes.ts";
import { highlightCode } from "../format/highlight.ts";
import { renderedCodeRegions } from "../format/rendered-code.ts";
import { PC_CLASS, PC_ITEM_CLASS, PC_LIST_CLASS, PC_TITLE_CLASS } from "../format/page-chain.ts";
import { answerFirstOrder, chainViewHtml, DC_GO_RE, decidedRows, decidedViewHtml, isBlankOrCommentBlock, pageDecisionData, prStripHtml, viewSlot } from "../format/decision-views.ts";
import { questionCardAnchors, questionGridHtml, questionGridInLanes, questionGridRows, questionGridSlot, questionRowLabel } from "../format/question-grid.ts";
import { codeSpanContent, lineCodeSpanRanges } from "../format/code-spans.ts";
import { replaceAngleLinks, replaceAnglePipeLinks, replaceImages, replaceMarkdownLinks } from "../format/linear-scan.ts";
import { parseEmbedAttrs } from "../format/embed.ts";
import { parseCsv } from "../format/csv.ts";
import {
  CASE_LIMIT_NO_SRC,
  CASEBOARD_NO_SRC,
  DIAGRAM_NO_SRC,
  STEPS_NO_SRC,
  QUERY_CSV_MAX_ROWS,
  anchorSlug,
  idAnchor,
  UNSAFE_ANCHOR_ID_RE,
  formatCount,
  lookupPageFile,
  pageFileFailureText,
  pageFileName,
  parseQueryAttrs,
  splitQuerySql,
  type PageFiles,
} from "../format/query-block.ts";
import {
  commandCode,
  decisionWhenLabel,
  parseDecisionWhen,
  parseLogItem,
  parseTimelineItem,
  runParts,
  runStepLine,
  wholeStrike,
  type DecisionWhen,
  type RunEntry,
} from "../format/genre-lists.ts";
import {
  decisionLogEntries,
  DECISION_ID_RE,
  eachComponent,
  isOpenQuestion,
  isQuestionItem,
  namedQuestionIds,
  parseQuestionAttrs,
  parseQuestionPage,
  questionIdRe,
  resolveQuestionTargets,
  type QuestionRenderOptions,
  type QuestionState,
} from "../format/question.ts";
import { questionLabels, type QuestionLanguage } from "../format/question-labels.ts";
import { laneCountText, laneSumPhrase, laneUnit, laneWords, type LaneCount } from "../format/lane-roles.ts";
import { leadSentence } from "../format/lead-sentence.ts";
import {
  decodeEntities,
  isMoreBlock,
  markStatePhrases,
  MORE_LABELS,
  splitFirstSentence,
  type SentenceSplit,
  parseStatusTones,
  STATUS_SEPARATOR,
  statusSegments,
  statusRows,
  statusTileTone,
  type StatusTones,
  visibleText,
} from "../format/report-top.ts";
import { readCaseBoardView, readChartKind, readStatusRowsView, type CaseBoardView } from "../format/component-spec.ts";
import { chartBody, chartTable, readChart, type ChartViewRenderer } from "../format/chart-block.ts";
import { readSystemMapBlock, type SystemMapViewInput, type SystemMapViewRenderer } from "../format/system-map.ts";
import { readRuleTree, type RuleTreeViewRenderer } from "../format/rule-tree.ts";
import type { QuestionTableViewRenderer } from "../format/question-table-view.ts";
import type { StoryViewRenderer } from "../format/story-view.ts";
import type { TryRuleViewRenderer } from "../format/try-rule-view.ts";
import { UNSEEN } from "../format/unseen.ts";
import type { DiagramViewRenderer } from "../format/diagram-block.ts";
import type { StepsViewRenderer } from "../format/steps-block.ts";
import { stepItemCaption, stepItemFocus, stepItemOpen } from "../format/steps-focus.ts";
import { firstRowPerPr, pageLedgers, type LedgerRow } from "../format/pr-ledger.ts";
import { isAgentContextTitle } from "../format/agent-context.ts";
import { ITEM_DATE_ATTR, itemDate, listChildrenText } from "../format/item-dates.ts";
import type { TimelineLanesRenderer } from "../format/timeline-lanes.ts";
import {
  CB_LINE_CLASS,
  DL_DECISION_CLASS,
  DL_SEP_ATTR,
  DL_TAIL_CLASS,
  DL_WHEN_CLASS,
  idNoun,
  NM_HOME_MARK,
  NM_MOVED_ATTR,
  READER_ONLY_ATTR,
  type IdLabels,
} from "../format/reader-lens.ts";
import {
  caseBoardWarnings,
  caseCountParts,
  caseKort,
  caseNoteHead,
  caseStatusLabel,
  groupCases,
  CASEBOARD_NONE,
  parseCaseBoard,
  oneLine,
  parseCaseLabels,
  type BoardCase,
  type CaseDotsViewRenderer,
  type CaseLimitAttrs,
  type CaseLimitViewRenderer,
  type CaseLabels,
} from "../format/case-board.ts";
import {
  betterLabelWarnings,
  computeDelta,
  deltaGrid,
  deltaRowContexts,
  gridWritesComma,
  parseDeltaAttrs,
  rowBetter,
  stripEmphasis,
  type DeltaAttrs,
  type DeltaGrid,
} from "../format/delta-table.ts";

type ComponentBlock = Extract<Block, { type: "component" }>;
const isTab = (b: Block): b is ComponentBlock => b.type === "component" && b.name === "Tab";

// ── Fact-check annotation ────────────────────────────────────────────────────
// `<Fact n="4" v="bad">passage</Fact>` marks a fact-checked passage and hangs a
// verdict chip off its end; `<FactCheck …>` is the collapsed appendix holding the
// per-claim evidence. Both render fully SERVER-SIDE — the reader's client only
// wires the chip's expand-on-click, so an article with JS disabled still shows
// which passages were checked and how they came out.

/** The classes a fact-check mark and its chip carry; {@link withoutFactChrome}
 *  reads the rendered markup by the same names. */
const FACT_MARK_CLASS = "fc-mark";
const FACT_CHIP_CLASS = "fc-chip";

/** The three generated pieces of a `Fact` mark, kept separate because the wrapped
 *  PROSE must keep flowing through the rest of the inline pipeline (bold, links)
 *  rather than being escaped as an opaque label. */
function factMarkParts(attrs: Record<string, string>): {
  open: string;
  close: string;
  chip: string;
} {
  const v = normalizeFactVerdict(attrs.v);
  const n = factClaimIndex(attrs.n);
  const nAttr = n === null ? "" : ` data-fact="${n}"`;
  const label = n === null
    ? `Fact check: ${FACT_VERDICT_WORD[v]}`
    : `Claim ${n} — ${FACT_VERDICT_WORD[v]}`;
  return {
    open: `<span class="${FACT_MARK_CLASS} ${FACT_MARK_CLASS}-${v}"${nAttr}>`,
    close: `</span>`,
    // A real <button>: the chip is the interactive affordance for the evidence
    // card, so it must be keyboard-reachable and announce itself. The glyph is
    // aria-hidden (a screen reader saying "check mark" is noise) and the label
    // rides a visually-hidden span instead.
    chip:
      `<button type="button" class="${FACT_CHIP_CLASS} ${FACT_CHIP_CLASS}-${v}"${nAttr}` +
      ` aria-expanded="false" title="${escapeHtml(label)}">` +
      `<span aria-hidden="true">${FACT_VERDICT_MARK[v]}</span>` +
      `<span class="fc-chip-label">${escapeHtml(label)}</span></button>`,
  };
}

/** Counts strip for the collapsed `FactCheck` appendix. A count attr that is
 *  absent or not a number is omitted rather than rendered as `0` — the appendix
 *  must not claim "0 corrected" on a page whose writer simply didn't say.
 *  Counts are DIGITS-ONLY: a bare `Number()` rendered `ok="1e5"` as "100000
 *  confirmed" and `ok="0x10"` as 16. */
function factCheckSummary(attrs: Record<string, string>): string {
  const date = attrs.date?.trim();
  const parts: string[] = [];
  const count = (key: "ok" | "warn" | "bad" | "unknown", v: FactVerdict) => {
    const raw = attrs[key]?.trim();
    if (!raw || !/^\d+$/.test(raw)) return;
    const n = Number(raw);
    if (!Number.isSafeInteger(n)) return;
    parts.push(
      `<span class="fc-count fc-count-${v}">${FACT_VERDICT_MARK[v]} ${n} ${FACT_COUNT_WORD[v]}</span>`,
    );
  };
  count("ok", "ok");
  count("warn", "warn");
  count("bad", "bad");
  // The ❓ claims — no `<Fact>` mark and no appendix section, so this count is the
  // ONLY trace a deadline-truncated run leaves. Last, after the real verdicts.
  count("unknown", "unknown");
  const lead = date ? `Fact-checked <b>${escapeHtml(date)}</b>` : "Fact-checked";
  return `<span class="fc-strip-lead">${lead}</span>${parts.join("")}`;
}

/**
 * Render the appendix children, wrapping each claim's blocks in a
 * `<section id="fc-claim-N">`. Those ids are what the reader's client clones into
 * the evidence card when a chip is activated — the claim's evidence therefore
 * lives on the page EXACTLY ONCE, rather than being duplicated into `data-`
 * attributes on every chip (where arbitrary source and "Was:" text would have to
 * survive attribute escaping).
 */
function factCheckSections(children: Block[]): string {
  const groups: { n: number | null; blocks: Block[] }[] = [];
  for (const b of children) {
    const n = b.type === "heading" ? factClaimNumberFromHeading(b.content) : null;
    if (n !== null || groups.length === 0) groups.push({ n, blocks: [] });
    groups[groups.length - 1]!.blocks.push(b);
  }
  // Two headings carrying the SAME claim number would emit two
  // `id="fc-claim-1"` — invalid HTML, and `getElementById` would hand the chip
  // whichever the browser picked first. Only the first occurrence keeps the id;
  // later duplicates still render their evidence, just unaddressed.
  const seen = new Set<number>();
  return groups
    .map((g) => {
      const body = renderBlocks(g.blocks, webRenderer);
      if (g.n === null) return body;
      if (seen.has(g.n)) return `<section class="fc-claim" data-claim="${g.n}">${body}</section>`;
      seen.add(g.n);
      return `<section class="fc-claim" id="fc-claim-${g.n}" data-claim="${g.n}">${body}</section>`;
    })
    .join("");
}

/**
 * Converts Claude's markdown output to rich HTML for the web chat.
 *
 * Walks the shared block AST from `parseBlocks` via the shared `renderBlocks`
 * dispatcher; each block emits its own HTML and inline content runs through
 * `renderInline`. The chat-page client picks this up automatically via
 * `web-format-browser.ts`'s bundle.
 */
export function formatWebHtml(
  text: string,
  opts?: {
    files?: PageFiles;
    /** The wiki page around a `<Question>` (`renderWikiHtml`). Absent ⇒ a
     *  `<Question>` renders as a plain bordered question, as in chat. */
    question?: QuestionRenderOptions;
    /** The wiki's `idLabels` (`.wiki-reader.json`): a DecisionLog or Query
     *  id chip gets its noun («Beslutning D7»). Absent ⇒ bare ids. */
    idLabels?: IdLabels;
    /** The wiki reader's render (`renderWikiHtml`): folds get the lens
     *  classes and DecisionLog items their state. Absent (chat) ⇒ neither,
     *  since the chat sanitizer drops a class it does not allow. */
    reader?: boolean;
    /** With `reader`: the render lands in the reader's article
     *  (`.wiki-article`), so a plain table and list take the reader shapes
     *  (`reader-shapes.ts`). `componentBlockCss` also styles them under
     *  `.web-content` and `.answer-body`, which never receive the classes.
     *  `renderWikiHtml` passes it for `GET /api/wiki/page` alone. */
    readerShapes?: boolean;
    /** The wiki's `.wiki-reader.json` `language`: the `<More>` label and the
     *  `<StatusRows>` state phrases. Absent ⇒ the question option's, else `en`. */
    language?: QuestionLanguage;
    /** `renderWikiHtml`'s wikilink sentinels, by index: the text each link
     *  shows. A lane's peek is plain text, so it reads a link as its text. */
    wikiLinkTexts?: readonly string[];
    /** The `[[…]]` source each wikilink sentinel stands for, by index: a
     *  `<SystemMap>` node names a link's target, not its text. */
    wikiLinkSources?: readonly string[];
    /** D20/D49, reader only: `ref` is the day a yearless date is read against
     *  (the page's `status_date`, else the render day), `today` the render day,
     *  after which a date is skipped. Set ⇒ DecisionLog items, Query cards and
     *  compact lanes carry their date as `data-item-date`. */
    itemDates?: ItemDateDays;
    /** The wiki reader's page render (`/api/wiki/page` only): the decision
     *  chain view and the PR strip, after the page's first `<NextMoves>`, else
     *  its first `<StatusRows>`, and a `<StatusRows view="tiles">` as tiles.
     *  Absent ⇒ no visual and byte-identical output. */
    views?: boolean;
    /** With `views`: the page is a `proposed` plan, so a page with no ledger
     *  draws its at-a-glance slate as planned (`pageLedgers`). */
    proposedPlan?: boolean;
    /** With `views`: the text the views read — `renderWikiHtml` passes the
     *  shared `decisionText` (`src/wiki/decision-text.ts`), which the
     *  decision-chain route and the lint read too. Absent ⇒ `text` with each
     *  wikilink sentinel replaced by its `wikiLinkTexts` text. */
    decisionText?: string;
    /** With `views`: the `<Chart>` view (`renderWikiHtml` passes
     *  `chartViewHtml`). Passed in so the chat bundle never carries it.
     *  Absent ⇒ a chart prints its table as written. */
    chartView?: ChartViewRenderer;
    /** With `views`: the `<SystemMap>` view (`renderWikiHtml` passes
     *  `systemMapViewHtml`) and the node lookup it draws links from. Absent ⇒
     *  a system map prints its table as written. */
    systemMapView?: SystemMapViewRenderer;
    systemMapNodes?: SystemMapViewInput["resolveNode"];
    /** With `views`: the `<RuleTree>` view (`renderWikiHtml` passes
     *  `ruleTreeViewHtml`), passed in like `chartView`. Absent ⇒ a rule tree
     *  prints its list as written. */
    ruleTreeView?: RuleTreeViewRenderer;
    /** With `views`: a `<Question>` card's answer table as boxes
     *  (`renderWikiHtml` passes `questionTableViewHtml`), passed in like
     *  `chartView`. Absent ⇒ the table prints as written. */
    questionTableView?: QuestionTableViewRenderer;
    /** With `views`: the `<Story>` view (`renderWikiHtml` passes
     *  `storyViewHtml`), passed in like `chartView`. Absent ⇒ a story prints
     *  its two tables as written. */
    storyView?: StoryViewRenderer;
    /** With `views`: the `<TryRule>` view (`renderWikiHtml` passes
     *  `tryRuleViewHtml`), passed in like `chartView`. Absent ⇒ a rule prints
     *  its two tables as written. */
    tryRuleView?: TryRuleViewRenderer;
    /** With `views`: the `<Diagram>` view (`renderWikiHtml` passes
     *  `diagramViewHtml`), passed in like `chartView`. Absent ⇒ a diagram is
     *  its not-loaded line. */
    diagramView?: DiagramViewRenderer;
    /** With `views`: the `<Steps>` view (`renderWikiHtml` passes
     *  `stepsViewHtml`), passed in like `chartView`. Absent ⇒ a steps block is
     *  its list and its not-loaded line. */
    stepsView?: StepsViewRenderer;
    /** With `views`: the `<CaseBoard view="dots">` squares (`renderWikiHtml`
     *  passes `caseDotsViewHtml`), passed in like `chartView`. Absent ⇒ the
     *  board's rows alone. */
    caseDotsView?: CaseDotsViewRenderer;
    /** With `views`: the `<CaseBoard view="limit">` picture (`renderWikiHtml`
     *  passes `caseLimitViewHtml`). Absent ⇒ the board's rows alone. */
    caseLimitView?: CaseLimitViewRenderer;
    /** With `views` and `itemDates`: the timeline lanes after the decision
     *  views (`renderWikiHtml` passes `timelineLanesHtml`). Absent ⇒ none. */
    timelineLanes?: TimelineLanesRenderer;
    /** A step's trailing `<Check>` (its raw attribute run) as the reader's
     *  empty slot: `renderWikiHtml` passes `checkSlotHtml` (`check-tag.ts`), so
     *  the bundle carries no slot. Absent ⇒ the tag prints nothing. */
    checkSlot?: (attrs: string) => string;
    /** A markdown picture as HTML: "" for one of muninn's own slides that is
     *  shown as its name, null for any other address, which stays text. The
     *  name comes escaped, with no markup in it. Absent (chat) ⇒ every picture
     *  stays text. */
    slidePicture?: (name: string, address: string) => string | null;
    /** For a surface that shows line breaks as they are (the chat's
     *  `pre-wrap`): none beside a heading, whose margins are its spacing. */
    tightHeadings?: boolean;
  },
): string {
  // `files` is read by the `Query`, `CaseBoard` and `DeltaTable` cases, deep
  // inside the shared renderer, so it rides a module slot for the length of
  // this synchronous call. So does the `<Question>` pre-pass.
  const prev = currentPageFiles;
  const prevQuestion = currentQuestionPage;
  const prevReader = currentReader;
  const prevComponents = currentComponents;
  const prevShapes = currentShapes;
  const prevLanguage = currentLanguage;
  const prevLaneCards = currentLaneCards;
  const prevNmSource = currentNmSource;
  const prevNmMoved = currentNmMoved;
  const prevLinkTexts = currentLinkTexts;
  const prevLinkSources = currentLinkSources;
  const prevItemDates = currentItemDates;
  const prevViews = currentViews;
  const prevCheckSlot = currentCheckSlot;
  const prevSlidePicture = currentSlidePicture;
  const prevChartView = currentChartView;
  const prevLedgerRows = currentLedgerRows;
  const prevLogIds = currentLogIds;
  const prevRuleTreeView = currentRuleTreeView;
  const prevQuestionTableView = currentQuestionTableView;
  const prevStoryView = currentStoryView;
  const prevTryRuleView = currentTryRuleView;
  const prevDiagramView = currentDiagramView;
  const prevDiagramCount = currentDiagramCount;
  const prevStepsView = currentStepsView;
  const prevSystemMapView = currentSystemMapView;
  const prevSystemMapCount = currentSystemMapCount;
  const prevCaseKorts = currentCaseKorts;
  const prevCaseDotsView = currentCaseDotsView;
  const prevCaseLimitView = currentCaseLimitView;
  const prevCaseDotsPending = currentCaseDotsPending;
  currentCaseDotsPending = [];
  currentViews = opts?.views === true;
  currentCheckSlot = opts?.checkSlot;
  currentSlidePicture = opts?.slidePicture;
  currentCaseDotsView = currentViews && text.includes("<CaseBoard") ? (opts?.caseDotsView ?? null) : null;
  currentCaseLimitView = currentViews && text.includes("<CaseBoard") ? (opts?.caseLimitView ?? null) : null;
  currentRuleTreeView = currentViews && text.includes("<RuleTree") ? (opts?.ruleTreeView ?? null) : null;
  currentQuestionTableView = currentViews && text.includes("<Question") ? (opts?.questionTableView ?? null) : null;
  currentStoryView = currentViews && text.includes("<Story") ? (opts?.storyView ?? null) : null;
  currentTryRuleView = currentViews && text.includes("<TryRule") ? (opts?.tryRuleView ?? null) : null;
  currentDiagramView = currentViews && text.includes("<Diagram") ? (opts?.diagramView ?? null) : null;
  currentDiagramCount = 0;
  currentStepsView = currentViews && text.includes("<Steps") ? (opts?.stepsView ?? null) : null;
  currentSystemMapView =
    currentViews && text.includes("<SystemMap") && opts?.systemMapView
      ? { render: opts.systemMapView, nodes: opts.systemMapNodes ?? (() => ({ kind: "unresolved", link: null })) }
      : null;
  currentSystemMapCount = 0;
  currentCaseKorts = NO_CASE_KORTS;
  const chartView = currentViews && text.includes("<Chart") ? opts?.chartView : undefined;
  const charted = chartView !== undefined;
  currentChartView = chartView ?? null;
  currentLedgerRows = null;
  currentLogIds = NO_LOG_IDS;
  currentPageFiles = opts?.files;
  currentLinkTexts = opts?.wikiLinkTexts;
  currentLinkSources = opts?.wikiLinkSources;
  currentReader = opts?.reader === true;
  currentComponents = [];
  currentShapes = currentReader && opts?.readerShapes === true;
  currentItemDates = currentReader ? opts?.itemDates : undefined;
  currentLanguage = opts?.language ?? opts?.question?.language ?? "en";
  try {
    const authored = parseBlocks(text);
    // D23: on the page render «Oppfølging» moves under the summary box, before
    // anything reads the order, so the card stubs' arrows, the anchors and the
    // views' slots agree with what is drawn. Chat keeps the authored order.
    const answerFirst = opts?.views ? answerFirstOrder(authored) : null;
    const blocks = answerFirst?.blocks ?? authored;
    // Each `<NextMoves>`'s place in the SOURCE (its index among the page's
    // `<NextMoves>` components at any depth), stamped on the reader's block: the reader pairs the server's step list with the rows by it,
    // since the drawn order is not the source order once a block moved.
    currentNmSource = undefined;
    currentNmMoved = answerFirst?.moved.type === "component" ? answerFirst.moved.children : undefined;
    // Where the source holds the moved block: a comment, so no layout or
    // sibling selector sees it (`renderWithInserts` glues it to what follows).
    const homeMark = answerFirst ? { at: answerFirst.home, html: "", home: true } : null;
    if (currentReader && text.includes("<NextMoves")) {
      const nmSource = new Map<Block[], number>();
      eachComponent(authored, (b) => {
        if (b.name === "NextMoves") nmSource.set(b.children, nmSource.size);
      });
      currentNmSource = nmSource;
    }
    // The DecisionLog usually sits below the `<Question>`, and the renderer
    // sees one block at a time, so every card's state is read off the whole
    // page first. A substring test keeps the walk off every chat delta.
    currentQuestionPage = text.includes("<Question") ? questionPage(blocks, opts?.question) : undefined;
    if (currentViews && currentQuestionPage?.options) {
      const qp = currentQuestionPage;
      // A slugged card id yields to every safe one and to the Query cards' slugs.
      const queries: string[] = [];
      eachComponent(blocks, (b) => {
        if (b.name === "Query") queries.push(idAnchor(parseQueryAttrs(b.attrs).id, currentLinkTexts));
      });
      const ids = [...qp.questionIds].filter((id) => !qp.duplicates.has(id));
      qp.cardAnchors = questionCardAnchors(ids, queries.filter(Boolean), currentLinkTexts);
    }
    // On the reader, a waiting lane that names a `<Question>` holds its card
    // (D13); decided over the whole page first, as the card may sit above or
    // below the block.
    // A spliced-in block must not give a page the views' slot it did not have.
    const hasViewSlot = viewSlot(blocks) >= 0;
    currentLaneCards =
      currentReader && currentQuestionPage?.options
        ? laneCardsFor(blocks, currentQuestionPage)
        : undefined;
    // The views' whole-page pre-pass runs only on the reader's page render;
    // without it the walk is the one `renderBlocks` call, byte for byte.
    // The views keep their authored place among the page's own blocks.
    const slot = opts?.views && hasViewSlot ? (answerFirst ? answerFirst.slot(viewSlot(authored)) : viewSlot(blocks)) : -1;
    // A tree's case ids join the page's CaseBoard rows, whichever comes first.
    if (currentRuleTreeView && text.includes("<CaseBoard")) currentCaseKorts = pageCaseKorts(blocks);
    if (charted) {
      // A gate row's pill reads the page's own ledgers, as the PR strip does;
      // a value cell's id links only when the page's DecisionLog has its item.
      const linkTexts = opts?.wikiLinkTexts;
      const analysed = opts?.decisionText ?? text.replace(/\x00WIKIPAGELINK(\d+)\x00/g, (_m, i: string) => linkTexts?.[Number(i)] ?? "");
      const analysedBlocks = analysed === text ? blocks : parseBlocks(analysed);
      const ledgers = pageLedgers(analysedBlocks, opts?.proposedPlan === true);
      currentLedgerRows = ledgers.length ? firstRowPerPr(ledgers) : null;
      // Read off the blocks the log renders from: an item whose id is a
      // wikilink renders no anchor, so its id links nowhere.
      currentLogIds = new Set(decisionLogEntries(blocks).map((e) => e.id));
    }
    let rendered: string;
    if (slot < 0) {
      rendered = homeMark ? renderWithInserts(blocks, [homeMark]) : renderBlocks(blocks, webRenderer);
    } else {
      // The analysis reads link labels, not sentinels, so an edge written
      // inside a label (`[[plans/x|PR 7]]`) counts as the route counts it.
      const linkTexts = opts?.wikiLinkTexts;
      const analysed = opts?.decisionText ?? text.replace(/\x00WIKIPAGELINK(\d+)\x00/g, (_m, i: string) => linkTexts?.[Number(i)] ?? "");
      const analysedBlocks = analysed === text ? blocks : parseBlocks(analysed);
      const data = pageDecisionData(analysedBlocks, { proposed: opts?.proposedPlan === true });
      const lanes = currentItemDates && opts?.timelineLanes ? opts.timelineLanes(blocks, currentItemDates, currentLanguage, shownLinkText) : "";
      // D7: «Hva som er bestemt» directly above the chain, its sentences
      // rendered from the page's own items (links and emphasis kept).
      const decided = decidedViewHtml(
        decidedRows(decisionLogEntries(blocks), decisionFirstSentence).map((r) => ({ ...r, html: r.text ? withoutComponentTags(() => itemHtml(r.text)) : "" })),
        currentLanguage,
      );
      const view = decided + chainViewHtml(data.analysis, currentLanguage) + prStripHtml(data.ledgers, currentLanguage, data.analysis) + lanes;
      // The rows read link labels, the cards their sentinels: key the anchors by label.
      const cardAnchors = currentQuestionPage?.cardAnchors;
      const byLabel = new Map<string, string>();
      for (const [id, a] of cardAnchors ?? []) {
        const label = id.replace(/\x00WIKIPAGELINK(\d+)\x00/g, (_m, i: string) => linkTexts?.[Number(i)] ?? "");
        if (!byLabel.has(label)) byLabel.set(label, a);
      }
      const gridRows = questionGridRows(analysedBlocks, data.analysis, currentItemDates?.today);
      // Every card already in «Oppfølging»: the grid would only repeat it.
      const idsOf = (m: Map<Block[], ComponentBlock[]> | undefined) =>
        new Set([...(m?.values() ?? [])].flat().map((q) => parseQuestionAttrs(q.attrs).id!));
      const grid = questionGridInLanes(gridRows, idsOf(currentLaneCards?.byLane), idsOf(currentLaneCards?.settled))
        ? ""
        : questionGridHtml(gridRows, currentLanguage, cardAnchors ? (id) => byLabel.get(id) ?? "" : undefined);
      // Grid first when both land in one slot; the sort is stable.
      // The source's mark last when it shares a slot with the views: it goes
      // into the page's own block, not the reader's.
      const inserts = [
        { at: grid ? (answerFirst ? answerFirst.slot(questionGridSlot(authored, viewSlot(authored))) : questionGridSlot(blocks, slot)) : -1, html: grid },
        { at: view ? slot : -1, html: view },
      ]
        .filter((x) => x.html !== "")
        .concat(homeMark ? [homeMark] : [])
        .sort((a, b) => a.at - b.at);
      rendered = inserts.length ? renderWithInserts(blocks, inserts) : renderBlocks(blocks, webRenderer);
    }
    rendered = fillCaseDots(rendered, currentCaseDotsPending);
    // Cases first; then Fold and RunChecklist-step anchors, yielding to every
    // case and to every other id as written; then a Query card that collides
    // with a case or block anchor yields; a DecisionLog item yields to all.
    const anchored = unlinkQueryIds(uniqueLogAnchors(uniqueAnchors(uniqueBlockAnchors(uniqueCaseAnchors(collapseBlockSpacing(rendered, opts?.tightHeadings === true).trim())))));
    const questionLinked = currentQuestionPage?.options ? retargetQuestionLinks(anchored) : anchored;
    const linked = slot >= 0 || charted ? retargetViewLinks(questionLinked) : questionLinked;
    // Last, after both anchor passes, whose regexes read `<li …><a class="dl-id">`
    // exactly: the item's state (D8) and the id's noun (D12). The parse is the
    // one the answer cards use, run on the reader path when the page has a
    // DecisionLog.
    const page = currentReader && text.includes("<DecisionLog") ? (currentQuestionPage ?? questionPage(blocks, undefined)) : undefined;
    return stampIdChips(linked, page, opts?.idLabels);
  } finally {
    currentPageFiles = prev;
    currentQuestionPage = prevQuestion;
    currentReader = prevReader;
    currentComponents = prevComponents;
    currentShapes = prevShapes;
    currentLanguage = prevLanguage;
    currentLaneCards = prevLaneCards;
    currentNmSource = prevNmSource;
    currentNmMoved = prevNmMoved;
    currentLinkTexts = prevLinkTexts;
    currentLinkSources = prevLinkSources;
    currentItemDates = prevItemDates;
    currentViews = prevViews;
    currentCheckSlot = prevCheckSlot;
    currentSlidePicture = prevSlidePicture;
    currentChartView = prevChartView;
    currentLedgerRows = prevLedgerRows;
    currentLogIds = prevLogIds;
    currentRuleTreeView = prevRuleTreeView;
    currentQuestionTableView = prevQuestionTableView;
    currentStoryView = prevStoryView;
    currentTryRuleView = prevTryRuleView;
    currentSystemMapView = prevSystemMapView;
    currentSystemMapCount = prevSystemMapCount;
    currentDiagramView = prevDiagramView;
    currentDiagramCount = prevDiagramCount;
    currentStepsView = prevStepsView;
    currentCaseKorts = prevCaseKorts;
    currentCaseDotsView = prevCaseDotsView;
    currentCaseLimitView = prevCaseLimitView;
    currentCaseDotsPending = prevCaseDotsPending;
  }
}

/** `blocks` rendered with each insert's HTML before block `at` (sorted by
 *  `at`). A `home` insert is D23's mark ({@link NM_HOME_MARK}): a comment glued
 *  to the first text or opening tag after it, not a part of its own, so the
 *  newlines the spacing passes and `paragraphGaps` read are the same bytes as
 *  without it. */
function renderWithInserts(blocks: Block[], inserts: readonly { at: number; html: string; home?: boolean }[]): string {
  const parts: string[] = [];
  let from = 0;
  let mark = false;
  const push = (part: string) => {
    if (part === "") return;
    if (mark) {
      part = glueHomeMark(part);
      mark = false;
    }
    parts.push(part);
  };
  for (const x of inserts) {
    push(renderBlocks(blocks.slice(from, x.at), webRenderer));
    if (x.home) mark = true;
    else push(x.html);
    from = x.at;
  }
  push(renderBlocks(blocks.slice(from), webRenderer));
  // Nothing after the block's old place: the mark closes the page.
  if (mark) parts.push(HOME_COMMENT);
  return parts.join("\n");
}

const HOME_COMMENT = `<!--${NM_HOME_MARK}-->`;

/** `part` with the home comment before its first text, or just inside its
 *  first opening tag when it starts with one (before a block tag the comment
 *  would keep the newlines the spacing passes drop). */
function glueHomeMark(part: string): string {
  const lead = part.length - part.trimStart().length;
  const tag = /^<[a-zA-Z][^>]*>/.exec(part.slice(lead));
  const at = tag ? lead + tag[0].length : lead;
  return part.slice(0, at) + HOME_COMMENT + part.slice(at);
}

/** A view node's go-to link pointed at its DecisionLog item's final anchor
 *  (`uniqueLogAnchors` renames `d7` to `d7-2` when a Query card holds it). */
function retargetViewLinks(html: string): string {
  if (!html.includes('class="dc-go"')) return html;
  const anchorOf = new Map<string, string>();
  for (const m of html.matchAll(LOG_ANCHOR_RE)) if (!anchorOf.has(m[2]!)) anchorOf.set(m[2]!, m[1]!);
  return html.replace(DC_GO_RE, (whole, ref: string) => {
    const anchor = anchorOf.get(ref);
    return anchor ? `<a class="dc-go" href="#${anchor}" data-dc-ref="${ref}">` : whole;
  });
}

/** The two days an item date is read with (D20/D49). */
export interface ItemDateDays {
  ref: string;
  today: string;
}

/** `opts.itemDates` for the call in progress (reader only). */
let currentItemDates: ItemDateDays | undefined;

/** `text` with each wikilink sentinel read as the text its link shows. A live
 *  chip's sentinel has empty link text and reads as nothing, unpadded. */
function shownLinkText(text: string): string {
  return text.replace(/\x00WIKIPAGELINK(\d+)\x00/g, (_m, i: string) => {
    const shown = currentLinkTexts?.[Number(i)] ?? "";
    return shown ? ` ${shown} ` : "";
  });
}

/** ` data-item-date="YYYY-MM-DD"` for the latest date in `text` not after the
 *  render day (D20/D49), or "" — off the reader, or when `text` holds none. A
 *  wikilink is read as the text it shows, so a label's date counts. */
function itemDateAttr(text: string | null | undefined): string {
  if (!currentItemDates || !text) return "";
  const d = itemDate(shownLinkText(text), currentItemDates.ref, currentItemDates.today);
  return d ? ` ${ITEM_DATE_ATTR}="${d}"` : "";
}

/** The page's sibling files for the call in progress; absent ⇒ the `Query`,
 *  `CaseBoard` and `DeltaTable` blocks say their file is not loaded here. */
let currentPageFiles: PageFiles | undefined;

/** `opts.reader` for the call in progress. */
let currentReader = false;

/** The components the block in progress sits in, outermost first (the
 *  walker's `inComponent` hook keeps it). */
let currentComponents: ComponentName[] = [];

/** `opts.reader && opts.readerShapes` for the call in progress. */
let currentShapes = false;

/** Components that only wrap a section of the page: a table or list in one is
 *  still the page's own, so the reader shapes reach it. Every other component
 *  draws its own table or list, or is a card whose body stays as written. */
export const SHAPE_TRANSPARENT: ReadonlySet<ComponentName> = new Set<ComponentName>(["Fold", "More", "Historic", "ComparisonTable", "Figure"]);

/** True when a table or list rendered now takes the reader shapes (number
 *  columns, verdict cells, the label grid): the reader's article render, outside any
 *  component but a section wrapper. Chat never does, byte for byte. */
function readerShapesOn(): boolean {
  return currentShapes && currentComponents.every((n) => SHAPE_TRANSPARENT.has(n));
}

/** `opts.views` for the call in progress: `<StatusRows view="tiles">` draws tiles. */
let currentViews = false;
/** `formatWebHtml`'s `checkSlot`, for this call. */
let currentCheckSlot: ((attrs: string) => string) | undefined;
/** `formatWebHtml`'s `slidePicture`, for this call. */
let currentSlidePicture: ((name: string, address: string) => string | null) | undefined;

/** `opts.chartView` for the call in progress; null ⇒ a `<Chart>` is its table. */
let currentChartView: ChartViewRenderer | null = null;

/** `opts.diagramView` for the call in progress; null ⇒ a `<Diagram>` is its
 *  not-loaded line. The count numbers the call's diagrams for their id prefix. */
let currentDiagramView: DiagramViewRenderer | null = null;
let currentDiagramCount = 0;

/** `opts.stepsView` for the call in progress; null ⇒ a `<Steps>` is its list
 *  and its not-loaded line. It numbers its picture with the diagram count. */
let currentStepsView: StepsViewRenderer | null = null;

/** `opts.systemMapView` and its node lookup for the call in progress; null ⇒ a
 *  `<SystemMap>` is its table. The count numbers the call's maps for their id
 *  prefix. */
let currentSystemMapView: { render: SystemMapViewRenderer; nodes: SystemMapViewInput["resolveNode"] } | null = null;
let currentSystemMapCount = 0;

/** `opts.ruleTreeView` for the call in progress; null ⇒ a `<RuleTree>` is its list. */
let currentRuleTreeView: RuleTreeViewRenderer | null = null;

/** `opts.questionTableView` for the call in progress; null ⇒ a card's table prints as written. */
let currentQuestionTableView: QuestionTableViewRenderer | null = null;

/** `opts.storyView` for the call in progress; null ⇒ a `<Story>` is its two tables. */
let currentStoryView: StoryViewRenderer | null = null;

/** `opts.tryRuleView` for the call in progress; null ⇒ a `<TryRule>` is its two tables. */
let currentTryRuleView: TryRuleViewRenderer | null = null;

/** `opts.caseDotsView` for the call in progress; null ⇒ a `<CaseBoard>` is its rows. */
let currentCaseDotsView: CaseDotsViewRenderer | null = null;
/** `opts.caseLimitView` for the call in progress; null ⇒ a `<CaseBoard>` is its rows. */
let currentCaseLimitView: CaseLimitViewRenderer | null = null;
/** The dots and limit views asked for so far, each left in the output as a
 *  `\x00CASEDOTS<i>\x00` sentinel and drawn by {@link fillCaseDots} once the
 *  page is rendered: a `<Lane>` or `<More>` renders its children twice and
 *  keeps one copy, so only a board in the final output takes an ordinal. */
let currentCaseDotsPending: Array<(nth: number) => { file: string; html: string; drawn?: boolean }> = [];
const CASE_DOTS_SENTINEL = /\x00CASEDOTS(\d+)\x00/g;

/** Draw each case picture left in `html`, in page order: the second board drawn
 *  from one src is «(2)», and a board drawing no picture takes no number. */
function fillCaseDots(html: string, pending: typeof currentCaseDotsPending): string {
  if (!pending.length) return html;
  const seen = new Map<string, number>();
  return html.replace(CASE_DOTS_SENTINEL, (_m, i: string) => {
    const draw = pending[Number(i)];
    if (!draw) return "";
    const probe = draw(1);
    if (!probe.html || probe.drawn === false) return probe.html;
    const nth = (seen.get(probe.file) ?? 0) + 1;
    seen.set(probe.file, nth);
    return nth === 1 ? probe.html : draw(nth).html;
  });
}

const NO_CASE_KORTS: ReadonlyMap<string, string> = new Map();
/** The page's CaseBoard case ids → their `kort:`, while a rule tree page renders. */
let currentCaseKorts: ReadonlyMap<string, string> = NO_CASE_KORTS;

/** The page's ledger rows, for a gate chart's pills; read once per call. */
let currentLedgerRows: readonly LedgerRow[] | null = null;
const NO_LOG_IDS: ReadonlySet<string> = new Set();
/** The ids the page's DecisionLog has items for, while a chart page renders. */
let currentLogIds: ReadonlySet<string> = NO_LOG_IDS;

/** The wiki's `language` for the call in progress (`<More>`, `<StatusRows>`). */
let currentLanguage: QuestionLanguage = "en";

/** What a `<Question>` card reads from the page around it, for the call in
 *  progress: the closed-ids pre-pass, the duplicate ids and the wiki's
 *  options. Absent ⇒ no `<Question>` on the page. */
interface QuestionPage {
  states: Map<string, QuestionState>;
  duplicates: Set<string>;
  /** The ids the page's `<Question>` blocks carry. */
  questionIds: Set<string>;
  /** Each DecisionLog id's own text after the id, from the first item that
   *  carries it: what a settled card's row quotes from its decision. */
  logText: Map<string, string>;
  /** On the page render (`views`): each card's final `qcard-…` anchor by id
   *  ({@link questionCardAnchors}); an id absent takes none. */
  cardAnchors?: Map<string, string>;
  options?: QuestionRenderOptions;
}
let currentQuestionPage: QuestionPage | undefined;

function questionPage(blocks: Block[], options: QuestionRenderOptions | undefined): QuestionPage {
  const parsed = parseQuestionPage(blocks);
  const duplicates = new Set<string>();
  const questionIds = new Set<string>();
  for (const q of parsed.questions) {
    if (q.id === null) continue;
    questionIds.add(q.id);
    if (q.duplicate) duplicates.add(q.id);
  }
  const logText = new Map<string, string>();
  for (const e of parsed.entries) if (!logText.has(e.id)) logText.set(e.id, e.itemText);
  return { states: parsed.states, duplicates, questionIds, logText, ...(options ? { options } : {}) };
}

const LOG_ANCHOR_RE = /<li class="dl-item[^"]*"(?: value="\d+")? id="([^"]+)"><a class="dl-id" href="#\1">([^<]*)<\/a>/g;
const QUESTION_LINK_RE = /<a class="(q-id|q-decision)" href="#[^"]*">([^<]*)<\/a>/g;

/** A card's id and decision links pointed at the anchor their DecisionLog item
 *  ended up with: `uniqueLogAnchors` renames an item whose slug a Query card,
 *  a case or an earlier item holds (`o2` → `o2-2`), after the cards rendered.
 *  The FIRST item carrying an id is the one that decides the card, so it is
 *  the one the link names. */
function retargetQuestionLinks(html: string): string {
  if (!html.includes('<a class="q-')) return html;
  const anchorOf = new Map<string, string>();
  for (const m of html.matchAll(LOG_ANCHOR_RE)) if (!anchorOf.has(m[2]!)) anchorOf.set(m[2]!, m[1]!);
  return html.replace(QUESTION_LINK_RE, (whole, cls: string, text: string) => {
    const anchor = anchorOf.get(text);
    return anchor ? `<a class="${cls}" href="#${anchor}">${text}</a>` : whole;
  });
}

/** A run of inline markdown as the text the reader prints for it, read off its
 *  own render: a raw tag or an entity is text there, and an image keeps its
 *  source. Wikilink sentinels stay for the caller to resolve. */
export function readerCellText(raw: string): string {
  return htmlText(withoutFactChrome(renderInlineWith(raw, false))).replace(/\s+/g, " ").trim();
}

/** Whether the reader prints all of `raw` that can be seen in bold, read off its own render. */
export function readerCellBold(raw: string): boolean {
  const html = withoutFactChrome(renderInlineWith(raw, false));
  const rest = html.replace(/<strong>.*?<\/strong>/gs, "");
  return rest !== html && htmlText(rest).replace(UNSEEN, "").trim() === "";
}

/** {@link readerCellText}, each wikilink of the call in progress as its text. */
const linkedCellText = (raw: string): string => peekText(readerCellText(raw)).trim();

/** A text of the page in words, for an attribute: on one line, or the paragraph pass would write `<br><br>` into it. Other white space stays, so a text without signs comes back as written. */
const attrWords = (raw: string): string => oneLine(decodeEntities(peekText(htmlText(withoutFactChrome(renderInlineWith(raw, false))))).replace(/<br\b[^>]*>/gi, "\n"));

/** A card's body: `plain`, the blocks as written, or on the reader's page
 *  render the same blocks with the answer table as boxes. */
function questionBodyHtml(q: { attrs: Record<string, string>; children: Block[] }, plain: string): string {
  if (!currentQuestionTableView || !currentQuestionPage?.options) return plain;
  const inCard = (render: () => string) => (webRenderer.inComponent ? webRenderer.inComponent("Question", render) : render());
  const drawn = currentQuestionTableView({
    children: q.children,
    choices: parseQuestionAttrs(q.attrs).choices,
    language: currentQuestionPage.options.language,
    resolve: peekText,
    text: linkedCellText,
    // The cells are a second copy: a fact-check mark and its chip stay on the table's.
    inline: (raw) => withoutFactChrome(renderInline(raw)),
    blocks: (blocks) => inCard(() => renderBlocks([...blocks], webRenderer)),
  });
  return drawn ?? plain;
}

/**
 * A `<Question>` as an answer card. With the wiki's options it carries the id
 * (linking the DecisionLog item, whose anchor it never takes: the card's only
 * `id` is the page render's distinct `qcard-…`, for the question grid, since the
 * bare id would make `uniqueLogAnchors` rename the item `o3-2`), the
 * state from the pre-pass (D6), the body and who it is for, plus the data
 * attributes the reader's client hydrates (PR 3). Without them — chat, a
 * gardener preview — it is a plain bordered question with no state.
 */
function questionCardHtml(attrs: Record<string, string>, body: string): string {
  // The parser's own attribute read, so the card and PR 2's route cannot
  // disagree about a question's choices or who it is for.
  const parsed = parseQuestionAttrs(attrs);
  const id = parsed.id ?? "";
  const page = currentQuestionPage;
  const opts = page?.options;
  const L = questionLabels(opts?.language);
  // Linked only when a DecisionLog item carries the id; `retargetQuestionLinks`
  // then points it at the item's final anchor.
  const idHtml = id
    ? opts && page.states.has(id)
      ? `<a class="q-id" href="#${anchorSlug(id)}">${escapeHtml(id)}</a>`
      : `<span class="q-id">${escapeHtml(id)}</span>`
    : "";
  const lead = `<span class="q-label">${escapeHtml(id ? L.question : L.noId)}</span>`;
  const bodyHtml = `<div class="q-body">${body}</div>`;
  if (!opts) {
    return `<section class="question question-plain"${id ? ` data-question-id="${escapeHtml(id)}"` : ""}><div class="q-head">${lead}${idHtml}</div>${bodyHtml}</section>`;
  }
  const state: QuestionState | null = id ? (page.states.get(id) ?? { kind: "open" }) : null;
  const stateHtml = !state
    ? ""
    : state.kind === "decided"
      ? `<span class="q-state">${escapeHtml(L.decided)} → <a class="q-decision" href="#${anchorSlug(state.decision)}">${escapeHtml(state.decision)}</a></span>`
      : `<span class="q-state">${escapeHtml(state.kind === "closed" ? L.closed : L.open)}</span>`;
  // Neither `to=` nor `questions_to:` ⇒ the configured owner, on an
  // answerable wiki (D9).
  const { to, source: toSource } = resolveQuestionTargets(parsed.to, opts.questionsTo, opts.owner);
  const forHtml = to.length
    ? `<div class="q-for"><span class="q-for-label">${escapeHtml(L.for)}</span> ${escapeHtml(to.map((t) => t.name).join(", "))}</div>`
    : "";
  const isDuplicate = id !== "" && page.duplicates.has(id);
  const duplicate = isDuplicate ? `<p class="q-note q-duplicate">${escapeHtml(L.duplicate)}</p>` : "";
  const choices = parsed.choices;
  // The hashes are keyed by the raw parse's id; a wikilink in this id is a
  // sentinel here, so it is read back as its `[[…]]` source — the spelling
  // `data-question-id` carries once the attributes are restored.
  const hash = id ? opts.questionHashes?.get(id.replace(/\x00WIKIPAGELINK(\d+)\x00/g, (_m, i: string) => currentLinkSources?.[Number(i)] ?? "")) : undefined;
  const data =
    (id ? ` data-question-id="${escapeHtml(id)}"` : "") +
    ` data-question-state="${state ? state.kind : "none"}"` +
    (state?.kind === "decided" ? ` data-question-decision="${escapeHtml(state.decision)}"` : "") +
    // A duplicated id is read-only: the answer route refuses it (409).
    ` data-wiki-answerable="${opts.answerable && !isDuplicate ? "true" : "false"}"` +
    ` data-question-lang="${opts.language}"` +
    // The wording this render shows, sent back with a save (F49).
    (hash ? ` data-question-hash="${escapeHtml(hash)}"` : "") +
    (choices.length ? ` data-question-choices="${escapeHtml(choices.join("|"))}"` : "") +
    ` data-question-to-source="${toSource}"` +
    // Names only: no client reads an ident, and the reader's page should not
    // carry one (the answer route computes `asked` on the server).
    (to.length ? ` data-question-to="${escapeHtml(to.map((t) => t.name).join("|"))}"` : "");
  const cls = `question q-${state ? state.kind : "noid"}`;
  // The question grid's link lands here; only the page render draws that grid.
  const cardAnchor = currentViews && id !== "" && !isDuplicate ? (page.cardAnchors?.get(id) ?? "") : "";
  const anchor = cardAnchor ? ` id="${cardAnchor}"` : "";
  return `<section class="${cls}"${anchor}${data}><div class="q-head">${lead}${idHtml}${stateHtml}</div>${duplicate}${bodyHtml}${forHtml}</section>`;
}

const STAMP_LOG_RE = /<li class="(dl-item[^"]*)"((?: value="\d+")?) id="([^"]+)">(<a class="dl-id" href="#\3">([^<]*)<\/a>)/g;
const QUERY_CHIP_RE = /<(?:a class="query-id" href="#[^"]*"|span class="query-id")>([^<]*)<\/(?:a|span)>/g;

/** `escapeHtml`'s five entities back to text, for an id read off the output. */
function unescapeHtml(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|#39);/g, (_m, e: string) =>
    e === "amp" ? "&" : e === "lt" ? "<" : e === "gt" ? ">" : e === "quot" ? '"' : "'",
  );
}

/**
 * The final pass over the finished HTML. On the reader path each id-led
 * DecisionLog item gets `data-q-state` (`open`, `closed` or `decided`) from the
 * page parse (D8), plus `data-q-open` when it counts as an open question
 * (`isOpenQuestion`), which the reader's «N open» pill counts, and
 * `data-q-item` on every question item, open or not (`isQuestionItem`, D12). With `idLabels`,
 * a DecisionLog chip and a Query card's chip get a `<span class="id-noun">`
 * BEFORE them (D12), marked `data-reader-only` so a selection leaves it out.
 * The chip's own text and its `href` stay the bare id: the ref links and the
 * question-card links key on them. Runs after `uniqueLogAnchors` and
 * `retargetQuestionLinks`, which read the `<li>` and its chip as adjacent.
 */
function stampIdChips(html: string, page: QuestionPage | undefined, labels: IdLabels | undefined): string {
  const noun = (idText: string) => {
    const n = idNoun(labels, unescapeHtml(idText));
    // A space after the noun, so the text reads «Beslutning D7» when copied.
    return n ? `<span class="id-noun" ${READER_ONLY_ATTR}>${escapeHtml(n)}</span> ` : "";
  };
  let out = html;
  if ((page || labels) && out.includes('<a class="dl-id" href="#')) {
    out = out.replace(STAMP_LOG_RE, (_m, cls: string, value: string, anchor: string, chip: string, idText: string) => {
      const id = unescapeHtml(idText);
      const state = page?.states.get(id);
      const stamp = state ? ` data-q-state="${state.kind}"` : "";
      const open = page && isOpenQuestion(id, state, page.questionIds) ? " data-q-open" : "";
      const item = page && isQuestionItem(id, page.questionIds) ? " data-q-item" : "";
      return `<li class="${cls}"${value} id="${anchor}"${stamp}${item}${open}>${noun(idText)}${chip}`;
    });
  }
  if (labels && out.includes('class="query-id"')) {
    out = out.replace(QUERY_CHIP_RE, (chip, idText: string) => `${noun(idText)}${chip}`);
  }
  return out;
}

const ANCHOR_RE = /<section class="query" id="([^"]+)">([\s\S]*?)<a class="query-id" href="#\1">/g;

/** A Query id's parked wikilink as its link text inside the id's own anchor:
 *  restored as a link it would nest an `<a>` in an `<a>`, which the browser
 *  closes early. After `uniqueAnchors`, which reads the sentinel to rank the
 *  card's anchor last. */
function unlinkQueryIds(html: string): string {
  if (!html.includes('<a class="query-id"')) return html;
  return html.replace(/(<a class="query-id" href="#[^"]*">)([^<]*)(<\/a>)/g, (m, open: string, text: string, close: string) =>
    text.includes("\x00") ? open + text.replace(/\x00WIKIPAGELINK(\d+)\x00/g, (_s, i: string) => escapeHtml(currentLinkTexts?.[Number(i)] ?? "")) + close : m,
  );
}

/** Each `Query` card's anchor made unique in the finished HTML, across the
 *  cards and every other element's id but a DecisionLog item's (which yields
 *  later, {@link uniqueLogAnchors}): the `CaseBoard` rows (made unique first,
 *  {@link uniqueCaseAnchors}), the `<Question>` cards' `qcard-…` anchors and
 *  the lanes' `nm-q-…` ones. A repeat, or a card whose slug another element
 *  holds (`<Query id="Case-A">` beside case `A`), gets the first free `-2`,
 *  `-3`, and its id link follows. A pass over the OUTPUT, because some
 *  components render a body twice and keep one copy (`foldBodyHtml`). */
function uniqueAnchors(html: string): string {
  if (!html.includes('<section class="query" id="')) return html;
  const others = [...html.replace(ANCHOR_RE, "$2").replace(LOG_ITEM_RE, "").matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!);
  // Every card's own slug is reserved first, so a repeat's suffix never takes
  // an id an author wrote (`Q-8`, `Q-8`, `Q-8-2` → `q-8`, `q-8-3`, `q-8-2`).
  const reserved = new Set([...html.matchAll(ANCHOR_RE)].map((m) => m[1]!));
  const used = new Set<string>(others);
  // A card whose id holds a parked wikilink (its id text still carries the
  // sentinel here) slugs its link text, so it yields to every other card.
  const matches = [...html.matchAll(ANCHOR_RE)];
  const parked = matches.map((m) => {
    const end = m.index! + m[0].length;
    return html.slice(end, html.indexOf("<", end)).includes("\x00");
  });
  const final: string[] = [];
  for (const pass of [false, true]) {
    matches.forEach((m, i) => {
      if (parked[i] !== pass) return;
      const slug = m[1]!;
      let anchor = slug;
      if (used.has(anchor)) {
        let k = 2;
        while (used.has(`${slug}-${k}`) || reserved.has(`${slug}-${k}`)) k++;
        anchor = `${slug}-${k}`;
      }
      used.add(anchor);
      final[i] = anchor;
    });
  }
  let n = 0;
  return html.replace(ANCHOR_RE, (_m, _slug: string, between: string) => {
    const anchor = final[n++]!;
    return `<section class="query" id="${anchor}">${between}<a class="query-id" href="#${anchor}">`;
  });
}

const BLOCK_ANCHOR_RE = /<(details class="fold[^"]*"(?: open)?|li class="check-[^"]*"(?: value="\d+")?) id="([^"]+)">/g;

/** A `<Fold id>`'s and a `RunChecklist` step's anchor made unique in the
 *  finished HTML. Runs after `uniqueCaseAnchors` (which reads only case-row
 *  ids, so it must go first) and yields to every case row and to every other
 *  id as written (a Query or Question card, a DecisionLog item); those two
 *  passes then avoid the block anchors themselves. A repeat among these
 *  anchors yields to the first: it gets the first free `-2`, `-3`, skipping
 *  every block id an author wrote (`a`, `a`, `a-2` → `a`, `a-3`, `a-2`). */
function uniqueBlockAnchors(html: string): string {
  const matches = [...html.matchAll(BLOCK_ANCHOR_RE)];
  if (!matches.length) return html;
  const used = new Set([...html.replace(BLOCK_ANCHOR_RE, "<$1>").matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!));
  const reserved = new Set(matches.map((m) => m[2]!));
  return html.replace(BLOCK_ANCHOR_RE, (_m, head: string, slug: string) => {
    let anchor = slug;
    if (used.has(anchor)) {
      let k = 2;
      while (used.has(`${slug}-${k}`) || reserved.has(`${slug}-${k}`)) k++;
      anchor = `${slug}-${k}`;
    }
    used.add(anchor);
    return `<${head} id="${anchor}">`;
  });
}

const CASEBOARD_RE = /<section class="caseboard">[\s\S]*?<\/section>/g;
const CASE_ROW_RE = /<div class="cb-row" id="([^"]+)">([\s\S]*?)<a class="cb-id" href="#\1">/g;

const CASE_LINK_RE = /<a class="cbl-ref" href="#([^"]+)">/g;

/** A second `CaseBoard` on the page repeating an anchor of an earlier one:
 *  the repeat gets the first free `-2`, `-3` past every anchor either board
 *  holds. Within one board the anchors are already unique, in file order
 *  (`parseCaseBoard`), so a status change never moves a suffix there. */
function uniqueCaseAnchors(html: string): string {
  if (!html.includes('<div class="cb-row" id="')) return html;
  const taken = new Set<string>();
  return html.replace(CASEBOARD_RE, (board) => {
    const own = new Set([...board.matchAll(CASE_ROW_RE)].map((m) => m[1]!));
    const renamed = new Map<string, string>();
    const out = board.replace(CASE_ROW_RE, (m, slug: string, between: string) => {
      if (!taken.has(slug)) return m;
      let k = 2;
      while (taken.has(`${slug}-${k}`) || own.has(`${slug}-${k}`)) k++;
      own.add(`${slug}-${k}`);
      renamed.set(slug, `${slug}-${k}`);
      return `<div class="cb-row" id="${slug}-${k}">${between}<a class="cb-id" href="#${slug}-${k}">`;
    });
    for (const a of own) taken.add(a);
    // The limit view's links to this board's own rows follow.
    return renamed.size ? out.replace(CASE_LINK_RE, (m, slug: string) => (renamed.has(slug) ? `<a class="cbl-ref" href="#${renamed.get(slug)}">` : m)) : out;
  });
}

const LOG_ITEM_RE = /<li class="(dl-item[^"]*)"((?: value="\d+")?) id="([^"]+)"><a class="dl-id" href="#\3">/g;

/** Each `DecisionLog` item's anchor made unique in the finished HTML: the
 *  first `d1` on the page keeps it, a repeat (a second log, or an id any other
 *  element already holds) gets the first free `-2`, `-3`, and its id link
 *  follows. Runs last, so a log item yields to cards and cases. */
function uniqueLogAnchors(html: string): string {
  if (!html.includes('<a class="dl-id" href="#')) return html;
  const used = new Set([...html.replace(LOG_ITEM_RE, "").matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!));
  return html.replace(LOG_ITEM_RE, (_m, cls: string, value: string, slug: string) => {
    let anchor = slug;
    for (let k = 2; used.has(anchor); k++) anchor = `${slug}-${k}`;
    used.add(anchor);
    return `<li class="${cls}"${value} id="${anchor}"><a class="dl-id" href="#${anchor}">`;
  });
}

/** A `CaseBoard` or `DeltaTable` line in place of its file or its data. */
function blockNote(cls: string, text: string): string {
  return `<p class="${cls}">${escapeHtml(text)}</p>`;
}

/** One `CaseBoard` row: id link, status pill (its label when `labels=`
 *  names one), owner, note (inline markdown), refs. On the reader the row
 *  also carries the reader's compact line (D42): the note's head and the case's
 *  `kort:` summary, which the reader shows in every lens (D45). Every value comes from the
 *  file and is escaped. */
function caseRowHtml(c: BoardCase, labels: CaseLabels): string {
  const id = c.anchor
    ? `<a class="cb-id" href="#${c.anchor}">${escapeHtml(c.id)}</a>`
    : `<span class="cb-id">${escapeHtml(c.id)}</span>`;
  const label = caseStatusLabel(c.status, labels);
  const pill =
    c.status === "unknown"
      ? `<span class="cb-pill cb-unknown" title="${escapeHtml(`status: ${c.rawStatus || "(none)"}`)}">unknown</span>`
      : `<span class="cb-pill cb-${c.status}"${label !== c.status ? ` title="${c.status}"` : ""}>${escapeHtml(label)}</span>`;
  const owner = c.owner ? `<span class="cb-owner">${escapeHtml(c.owner)}</span>` : "";
  const note = c.note ? `<span class="cb-note">${renderInline(c.note)}</span>` : "";
  const refs = c.refs.length
    ? `<span class="cb-refs">${c.refs.map((r) => `<span class="cb-ref">${escapeHtml(r)}</span>`).join("")}</span>`
    : "";
  // An id link comes first in the row: `CASE_ROW_RE` reads up to it. The
  // compact line sits before the note, as the reader shows it.
  return `<div class="cb-row"${c.anchor ? ` id="${c.anchor}"` : ""}>${id}${pill}${currentReader ? caseLineHtml(c) : ""}${owner}${note}${refs}</div>`;
}

/** The reader's compact line for a case (D42): head « · » kort, either part
 *  optional. Reader-only text: the source holds both, in the note and `kort:`. */
function caseLineHtml(c: BoardCase): string {
  const head = caseNoteHead(c.note);
  const kort = caseKort(c);
  const parts = [
    head ? `<span class="cb-head">${renderInline(head)}</span>` : "",
    kort ? `<span class="cb-kort">${renderInline(kort)}</span>` : "",
  ].filter(Boolean);
  // Neither part: no line, and the reader shows the row's note (item 14).
  if (parts.length === 0) return "";
  return `<span class="${CB_LINE_CLASS}" ${READER_ONLY_ATTR}>${parts.join(`<span class="cb-sep"> · </span>`)}</span>`;
}

/** A `<CaseBoard src labels>`: the count strip, then the rows grouped by status. */
function caseBoardHtml(src: string, labelsAttr: string | undefined, view: CaseBoardView, limitAttrs: CaseLimitAttrs): string {
  const section = (inner: string) => `<section class="caseboard">${inner}</section>`;
  if (!src) return section(blockNote("cb-unavailable", view === "limit" && currentCaseLimitView ? CASE_LIMIT_NO_SRC[currentLanguage] : CASEBOARD_NO_SRC));
  const file = lookupPageFile(currentPageFiles, src, "yaml");
  if (!file.ok) return section(blockNote("cb-unavailable", pageFileFailureText(file.reason, src, "Cases")));
  const board = parseCaseBoard(file.text);
  if (!board.ok) return section(blockNote("cb-unavailable", `${board.reason}: ${pageFileName(src)}`));
  const { labels } = parseCaseLabels(labelsAttr);
  const parts = caseCountParts(board.counts);
  const strip = parts.length
    ? parts
        .map(([n, s]) => `<span class="cb-count cb-count-${s}"><span class="cb-n">${formatCount(n)}</span> ${escapeHtml(caseStatusLabel(s, labels))}</span>`)
        .join(`<span class="cb-sep"> · </span>`)
    : `<span class="cb-count">${CASEBOARD_NONE}</span>`;
  const notes =
    (board.total > board.cases.length
      ? blockNote("cb-truncated", `showing ${formatCount(board.cases.length)} of ${formatCount(board.total)} cases`)
      : "") + caseBoardWarnings(board).map((w) => blockNote("cb-warning", w)).join("");
  const groups = groupCases(board.cases)
    .map(
      (g) =>
        `<div class="cb-group" data-status="${g.status}" data-label="${escapeHtml(caseStatusLabel(g.status, labels))}">` +
        `${g.cases.map((c) => caseRowHtml(c, labels)).join("")}</div>`,
    )
    .join("");
  let dots = "";
  const [dotsView, limitView] = [currentCaseDotsView, currentCaseLimitView];
  // With no case there is no row either, and the strip has said so.
  if (view === "dots" ? dotsView : view === "limit" && board.total > 0 && limitView) {
    // The src as written, not its basename: `a/x.yaml` and `b/x.yaml` are two files.
    const file = src;
    const language = currentLanguage;
    dots = `\x00CASEDOTS${currentCaseDotsPending.length}\x00`;
    currentCaseDotsPending.push((nth) => {
      const at = { language, file, nth, printed: peekText, words: attrWords };
      return { file, ...(view === "dots" ? { html: dotsView!(board.cases, labels, at) } : limitView!(board, labels, limitAttrs, at)) };
    });
  }
  return section(`<p class="cb-strip">${strip}</p>${notes}${dots}${groups}`);
}

/** A toned delta's marker: a sign and an accessible name, so good and bad do
 *  not rest on colour alone. */
const DELTA_MARK: Record<"good" | "bad", string> = {
  good: `<span class="dt-mark" role="img" aria-label="better">✓</span> `,
  bad: `<span class="dt-mark" role="img" aria-label="worse">✗</span> `,
};

/** A `<DeltaTable>`'s table: the label column, every run, and the delta
 *  between the last two runs. `cell` renders one cell's text (escaped for a
 *  CSV, inline markdown for a pipe table); `value` is the text a number is
 *  read from (a pipe cell past its emphasis, so a bold Sum row keeps its
 *  delta). A bare `d,ddd` cell is read by {@link deltaRowContexts}; the
 *  percents write a comma when any cell of the table writes an unambiguous
 *  decimal comma, or with `decimal="comma"`. A row wider than
 *  the header gets a marker cell whether or not there is a delta column. */
function deltaTableHtml(
  grid: DeltaGrid,
  attrs: DeltaAttrs,
  cell: (s: string) => string,
  value: (s: string) => string,
): string {
  const { header, rows, overflow, runs } = grid;
  const markerColumn = runs !== null || overflow.some(Boolean);
  const pctComma = gridWritesComma(grid, value) || attrs.decimal === "comma";
  const ctxs = deltaRowContexts(grid, attrs.decimal, value);
  const dir = attrs.better ? `${attrs.better} is better` : attrs.rows?.size ? "✓ better, ✗ worse — per row" : "";
  const th =
    header.map((h, k) => `<th scope="col"${k > 0 ? ` class="dt-run"` : ""}>${cell(h)}</th>`).join("") +
    (runs
      ? `<th scope="col" class="dt-delta">Δ <span class="dt-delta-runs">${cell(header[runs[0]]!)} → ` +
        `${cell(header[runs[1]]!)}</span>${dir ? `<span class="dt-delta-dir">${escapeHtml(dir)}</span>` : ""}</th>`
      : markerColumn
        ? `<th scope="col" class="dt-delta"></th>`
        : "");
  const trs = rows
    .map((r, i) => {
      const tds = r.map((c, k) => (k === 0 ? `<th scope="row">${cell(c)}</th>` : `<td class="dt-run">${cell(c)}</td>`)).join("");
      if (overflow[i]) return `<tr>${tds}<td class="dt-delta dt-overflow">more cells than the header</td></tr>`;
      if (!markerColumn) return `<tr>${tds}</tr>`;
      if (!runs) return `<tr>${tds}<td class="dt-delta dt-none"></td></tr>`;
      const d = computeDelta(
        value(r[runs[0]]!),
        value(r[runs[1]]!),
        rowBetter(attrs, r[0] ?? ""),
        ctxs[i],
        pctComma,
      );
      const dHtml = d
        ? `<td class="dt-delta${d.tone ? ` dt-${d.tone}` : ""}">` +
          (d.tone === "good" || d.tone === "bad" ? DELTA_MARK[d.tone] : "") +
          `<span class="dt-abs">${escapeHtml(d.abs)}</span>` +
          (d.pct ? ` <span class="dt-pct">(${escapeHtml(d.pct)})</span>` : "") +
          `</td>`
        : `<td class="dt-delta dt-none"></td>`;
      return `<tr>${tds}${dHtml}</tr>`;
    })
    .join("");
  const note = runs ? "" : blockNote("dt-note", "Two runs are needed for a delta");
  // Checked against the rows shown: a label past a CSV's row cap reads as no row.
  const labelWarnings = betterLabelWarnings(attrs, rows.map((r) => r[0] ?? ""))
    .map((w) => blockNote("dt-warning", w))
    .join("");
  return (
    `${labelWarnings}<div class="dt-wrap"><table class="dt-table"><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table></div>${note}`
  );
}

/** A `<Diagram src>`: the reader's view over the file and its sanitized SVG;
 *  everywhere else (chat, a render without views), or for a file that did not
 *  load, one line naming the file. */
function diagramBlockHtml(attrs: Record<string, string>): string {
  const src = (attrs.src ?? "").trim();
  if (!src) return blockNote("dgm-unavailable", DIAGRAM_NO_SRC);
  const file = lookupPageFile(currentPageFiles, src, "diagram");
  if (!file.ok) return blockNote("dgm-unavailable", pageFileFailureText(file.reason, src, "Diagram"));
  if (!currentDiagramView) return blockNote("dgm-unavailable", pageFileFailureText("not-loaded", src, "Diagram"));
  currentDiagramCount++;
  return currentDiagramView({ ref: src, text: file.text, svg: file.svg, prefix: `dgm${currentDiagramCount}-` });
}

/** A `<Steps src>`: on the reader, the view over the file's picture with the
 *  body's list items as steps (`steps-block.ts`); everywhere else, or for a file
 *  that did not load, the body (its lists numbered by step place) and one line
 *  naming the file. Its picture takes the next diagram prefix, so a Diagram and
 *  a Steps on one file share no id. */
function stepsBlockHtml(attrs: Record<string, string>, rawChildren: Block[], children: string): string {
  const src = (attrs.src ?? "").trim();
  const withNote = (note: string) => [children, blockNote("stp-unavailable", note)].filter(Boolean).join("\n");
  if (!src) return withNote(STEPS_NO_SRC);
  const file = lookupPageFile(currentPageFiles, src, "diagram");
  if (!file.ok) return withNote(pageFileFailureText(file.reason, src, "Steps"));
  if (!currentStepsView) return withNote(pageFileFailureText("not-loaded", src, "Steps"));
  currentDiagramCount++;
  let authored = 0;
  const bodyHtml = rawChildren.some((b) => b.type === "ul" || b.type === "ol")
    ? wrappedListsHtml(rawChildren, "stp-list", (text, nested, value, children) => `${stepItemOpen(authored++, stepItemFocus(text, children), visibleText(peekText(stepItemCaption(text, children))), value)}${itemHtml(text)}${nested}</li>`)
    : children;
  return currentStepsView({ ref: src, text: file.text, svg: file.svg, prefix: `dgm${currentDiagramCount}-`, bodyHtml, authored });
}

/** A `<Chart>`: on the reader's page render with a chart view, the view over
 *  its table (the table under its findings when it fails its kind); else, or
 *  with no kind or no table, the body as written. Cells are read as the lint reads them (`visibleText`), wikilink
 *  sentinels as their link text first. */
function chartBlockHtml(attrs: Record<string, string>, rawChildren: Block[], children: string): string {
  if (!currentChartView) return children;
  const kind = readChartKind(attrs.kind).value;
  const body = chartBody(rawChildren);
  if (!kind || !body.table) return children;
  return currentChartView({
    read: readChart(kind, attrs, chartTable(body.table, (c) => visibleText(peekText(c)))),
    caption: attrs.caption ?? "",
    captionText: peekText(attrs.caption ?? ""),
    tableHtml: renderBlocks([body.table], webRenderer),
    beforeHtml: renderBlocks(body.before, webRenderer),
    afterHtml: renderBlocks(body.after, webRenderer),
    language: currentLanguage,
    ledgerRows: currentLedgerRows,
    logIds: currentLogIds,
  });
}

/** A `<SystemMap>`: on the reader's page render with a map view, the map over
 *  its edge table (the table under its findings when it cannot draw); else the
 *  body as written. Read through `readSystemMapBlock`, the lint's own call, with
 *  each wikilink sentinel handed back as its `[[…]]` source (`wikiLinkSources`,
 *  else its text), so a node names its target. */
function systemMapBlockHtml(attrs: Record<string, string>, rawChildren: Block[], children: string): string {
  if (!currentSystemMapView) return children;
  const body = chartBody(rawChildren);
  currentSystemMapCount++;
  return currentSystemMapView.render({
    read: readSystemMapBlock(
      attrs,
      body.table,
      (raw) => raw.replace(/\x00WIKIPAGELINK(\d+)\x00/g, "\uE000$1\uE001").replace(/\x00/g, ""),
      (i) => currentLinkSources?.[i] ?? currentLinkTexts?.[i] ?? "",
    ),
    caption: visibleText(peekText(attrs.caption ?? "")).trim(),
    tableHtml: body.table ? renderBlocks([body.table], webRenderer) : "",
    beforeHtml: renderBlocks(body.before, webRenderer),
    afterHtml: renderBlocks(body.after, webRenderer),
    prefix: `sm${currentSystemMapCount}-`,
    resolveNode: currentSystemMapView.nodes,
  });
}

/** A `<Story>`: on the reader's page render with a story view, the drawing over
 *  its two tables; else, or when it cannot be drawn, the body as written. */
function storyBlockHtml(attrs: Record<string, string>, rawChildren: Block[], children: string): string {
  return (
    currentStoryView?.({
      children: rawChildren,
      title: visibleText(peekText(attrs.title ?? "")).trim(),
      language: currentLanguage,
      text: linkedCellText,
      // The cells are a second copy: a fact-check mark and its chip stay on the table's.
      inline: (raw) => withoutFactChrome(renderInline(raw)),
      blocks: (blocks) => renderBlocks([...blocks], webRenderer),
    }) ?? children
  );
}

/** A `<TryRule>`: on the reader's page render with its view, the picture over
 *  the two tables, or the tables and why there is none; else the body as written. */
function tryRuleBlockHtml(attrs: Record<string, string>, rawChildren: Block[], children: string): string {
  return (
    currentTryRuleView?.({
      children: rawChildren,
      title: visibleText(peekText(attrs.title ?? "")).trim(),
      language: currentLanguage,
      text: linkedCellText,
      bold: readerCellBold,
      blocks: (blocks) => renderBlocks([...blocks], webRenderer),
    }) ?? children
  );
}

/** Every case id the page's CaseBoards hold, first board first, with its
 *  `kort:` (`caseKort`, the row's compact line); a board whose file does not
 *  load adds nothing. */
function pageCaseKorts(blocks: readonly Block[]): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const b of componentBlocks(blocks, "CaseBoard")) {
    const file = lookupPageFile(currentPageFiles, (b.attrs.src ?? "").trim(), "yaml");
    const board = file.ok ? parseCaseBoard(file.text) : null;
    if (board?.ok) for (const c of board.cases) if (!out.has(c.id)) out.set(c.id, caseKort(c));
  }
  return out;
}

/** A `<RuleTree>`: on the reader's page render with a tree view, its list as a
 *  tree; else, or with no list, the body as written. Items are read as the
 *  lint reads them (`visibleText`), wikilink sentinels as their link text. */
function ruleTreeBlockHtml(attrs: Record<string, string>, rawChildren: Block[], children: string): string {
  if (!currentRuleTreeView) return children;
  const read = readRuleTree(rawChildren, attrs, {
    text: (raw) => visibleText(peekText(raw)),
    boardIds: new Set(currentCaseKorts.keys()),
  });
  if (!read.list) return children;
  const korts = new Map([...currentCaseKorts].filter(([, k]) => k).map(([id, k]) => [id, renderInline(k)] as const));
  return currentRuleTreeView({
    read: { ...read, list: read.list },
    title: attrs.title ?? "",
    titleText: visibleText(peekText(attrs.title ?? "")),
    inline: itemHtml,
    same: (pieces, whole) => rendersAs(pieces, flatHtml(probeItemHtml([whole]))),
    child: listChildHtml,
    blocks: (bs) => renderBlocks(bs, webRenderer),
    korts,
    language: currentLanguage,
  });
}

/** A `<DeltaTable>`: from its `src=` CSV, else from the first pipe table
 *  that is a direct child of its body. The rest of the body renders above the
 *  table. */
function deltaBlockHtml(attrs: Record<string, string>, rawChildren: Block[]): string {
  const d = parseDeltaAttrs(attrs);
  const bClass = d.better ? ` dt-better-${d.better}` : "";
  const k = d.src ? -1 : rawChildren.findIndex((b) => b.type === "table");
  const rest = k === -1 ? rawChildren : [...rawChildren.slice(0, k), ...rawChildren.slice(k + 1)];
  const intro = rest.some((b) => !isBlankTextBlock(b)) ? `<div class="dt-body">${renderBlocks(rest, webRenderer)}</div>` : "";
  const warn = [d.warning, d.decimalWarning].filter(Boolean).map((w) => blockNote("dt-warning", w)).join("");
  let table: string;
  if (d.src) {
    const csv = readCsvFile(d.src, "Table");
    table = !csv.ok
      ? blockNote("dt-unavailable", csv.note)
      : // `dt-file`: the table is the CSV's, not the page's (DISCUSS_TEXT_SKIP).
        `<div class="dt-file">` +
        (csv.warning ? blockNote("dt-warning", csv.warning) : "") +
        deltaTableHtml(deltaGrid(csv.header, csv.shown, csv.headerWidth), d, queryCellHtml, (s) => s) +
        (csv.truncated ? blockNote("dt-truncated", csv.truncated) : "") +
        `</div>`;
  } else if (k !== -1) {
    const t = rawChildren[k] as Extract<Block, { type: "table" }>;
    table = deltaTableHtml(deltaGrid(t.headers, t.rows), d, renderInline, stripEmphasis);
  } else {
    table = blockNote("dt-unavailable", "DeltaTable without src or a table");
  }
  return `<section class="delta-table${bClass}">${intro}${warn}${table}</section>`;
}

/** A `csv=`/`src=` file read for a table: the parsed rows, at most
 *  `QUERY_CSV_MAX_ROWS` of them `shown`, and the warning and truncation lines
 *  as text; or the one line shown in place of the table. Shared by the
 *  `Query` result and the `DeltaTable`. */
type CsvFile =
  | { ok: false; note: string }
  | {
      ok: true;
      name: string;
      header: string[];
      /** The header's cells as written, before padding to the widest row. */
      headerWidth: number;
      rows: string[][];
      shown: string[][];
      warning: string;
      truncated: string;
    };

function readCsvFile(ref: string, what: string): CsvFile {
  const file = lookupPageFile(currentPageFiles, ref, "csv");
  if (!file.ok) return { ok: false, note: pageFileFailureText(file.reason, ref, what) };
  const { header, headerWidth, rows, warning } = parseCsv(file.text);
  const name = pageFileName(ref);
  if (header.length === 0) return { ok: false, note: `Empty file: ${name}` };
  const shown = rows.slice(0, QUERY_CSV_MAX_ROWS);
  return {
    ok: true,
    name,
    header,
    headerWidth: headerWidth ?? header.length,
    rows,
    shown,
    warning: warning === "unterminated-quote" ? `Unterminated quote — the rest of the file is one cell: ${name}` : "",
    truncated: rows.length > shown.length ? `showing ${formatCount(shown.length)} of ${formatCount(rows.length)} rows` : "",
  };
}

/** A `Query` card's unavailable line, in place of a table or the SQL. */
function queryFileNote(text: string): string {
  return `<p class="query-unavailable">${escapeHtml(text)}</p>`;
}

/** A cell's text: escaped, with each line end as `&#10;` so the cell's
 *  `white-space: pre-line` shows it and `collapseBlockSpacing` cannot fold it. */
function queryCellHtml(text: string): string {
  return escapeHtml(text).replace(/\r\n|\r|\n/g, "&#10;");
}

/** The result table from a `csv=` file: escaped cells, header verbatim, at most
 *  `QUERY_CSV_MAX_ROWS` rows. The reader's enhancer adds header-click sorting. */
function queryResultHtml(ref: string): string {
  const csv = readCsvFile(ref, "Result");
  if (!csv.ok) return `<div class="query-result">${queryFileNote(csv.note)}</div>`;
  const th = csv.header.map((h) => `<th scope="col">${queryCellHtml(h)}</th>`).join("");
  const trs = csv.shown.map((r) => `<tr>${r.map((c) => `<td>${queryCellHtml(c)}</td>`).join("")}</tr>`).join("");
  // The reader sorts the rows it has; a truncated table says so.
  const more = csv.truncated
    ? `<p class="query-truncated">${escapeHtml(`${csv.truncated} — sorting reorders the rows shown`)}</p>`
    : "";
  const warn = csv.warning ? `<p class="query-warning">${escapeHtml(csv.warning)}</p>` : "";
  const n = csv.rows.length;
  return (
    `<div class="query-result"><div class="query-result-head"><code>${escapeHtml(csv.name)}</code>` +
    `<span class="query-rows">${formatCount(n)} ${n === 1 ? "row" : "rows"}</span></div>${warn}` +
    `<div class="query-table-wrap"><table class="query-table"><thead><tr>${th}</tr></thead>` +
    `<tbody>${trs}</tbody></table></div>${more}</div>`
  );
}

/** A `Query` card's SQL disclosure: the `sql=` file when set, else the fence
 *  `splitQuerySql` moved out of the body; nothing when there is neither. */
function querySqlHtml(sqlRef: string, fence: { lang: string; code: string } | null): string {
  let inner = "";
  let source = "";
  if (sqlRef) {
    const file = lookupPageFile(currentPageFiles, sqlRef, "sql");
    inner = file.ok ? codeFenceHtml("sql", file.text.trimEnd()) : queryFileNote(pageFileFailureText(file.reason, sqlRef));
    source = ` <code>${escapeHtml(pageFileName(sqlRef))}</code>`;
  } else if (fence) {
    inner = codeFenceHtml(fence.lang, fence.code);
  }
  if (!inner) return "";
  return `<details class="query-sql"><summary>SQL${source}</summary><div class="query-sql-body">${inner}</div></details>`;
}

/**
 * The ONE place a fence becomes HTML — both the ordinary `code_block` branch
 * and `AnnotatedCode` go through it, so a fence is highlighted the same way
 * whichever wrapper it sits in.
 *
 * `highlightCode` escapes what it does not tokenize, so this is a drop-in for
 * the `escapeHtml(code)` it replaced; an unknown language returns exactly that.
 * The `language-*` class stays: the mermaid enhancer selects on it.
 */
function codeFenceHtml(lang: string, code: string): string {
  const langClass = lang ? ` class="language-${escapeHtml(lang)}"` : "";
  return `<pre><code${langClass}>${highlightCode(code, lang)}</code></pre>`;
}

/** The `for=` values a fold class is made for (`dev`, `agent`). The Overview
 *  lens hid those folds until D50 (2026-12-01); the classes stay as markup. */
export const FOLD_FOR_CLASSES: ReadonlySet<string> = new Set(["dev", "agent"]);

/** A `<Fold>`'s classes. On the reader path only: `fold-for-dev` and
 *  `fold-for-agent` for those `for=` values, and `fold-agent-context` for a
 *  title the agent-context list names (D22). No lens hides them since D50
 *  (2026-12-01); chat gets plain `fold`, the one class its sanitizer allows. */
function foldClass(title: string, forAttr: string | undefined): string {
  if (!currentReader) return "fold";
  const who = (forAttr ?? "").trim().toLowerCase();
  return (
    "fold" +
    (FOLD_FOR_CLASSES.has(who) ? ` fold-for-${who}` : "") +
    (title && isAgentContextTitle(title) ? " fold-agent-context" : "")
  );
}

/**
 * A `<Fold>` body, with the DOUBLED LABEL suppressed.
 *
 * The retrofit convention puts the section's own `##` heading inside the fold —
 * huginn's breadcrumbs, Explain's `nearestHeading` and the strip-and-diff guard
 * all read it — so a fold titled after its section shows the same words twice.
 * When the body's FIRST block is a heading whose trimmed source equals the
 * title, it renders with `fold-heading-dup`, which the fold CSS hides. The
 * element stays in the DOM on purpose: Explain walks previous siblings for a
 * heading tag, and removing it would move every following paragraph's section.
 * Every other heading, and a first heading that differs, renders normally.
 */
function foldBodyHtml(title: string, children: string, rawChildren: Block[]): string {
  if (!title) return children;
  // The component grammar wants a blank line after the opening tag, so the body's
  // first BLOCK is routinely an empty `text` one. Skipping those is what makes the
  // rule "the section's own heading", not "a heading written flush against the tag".
  let i = 0;
  while (i < rawChildren.length && isBlankTextBlock(rawChildren[i]!)) i++;
  const first = rawChildren[i];
  if (!first || first.type !== "heading" || first.content.trim() !== title) return children;
  const tag = `h${Math.min(first.level + 1, 6)}`;
  const head = `<${tag} class="fold-heading-dup">${renderInlineWith(first.content, false)}</${tag}>`;
  const rest = rawChildren.slice(i + 1);
  return [
    ...(i > 0 ? [renderBlocks(rawChildren.slice(0, i), webRenderer)] : []),
    head,
    ...(rest.length > 0 ? [renderBlocks(rest, webRenderer)] : []),
  ].join("\n");
}

function isBlankTextBlock(block: Block): boolean {
  return block.type === "text" && block.lines.every((l) => l.trim() === "");
}

/** A list item's text: a continuation line after a `\n`, which the chat's
 *  `pre-wrap` shows as a line break and the wiki reader as a space. */
function itemHtml(text: string): string {
  return text.split("\n").map(renderInline).join("\n");
}

/** What can stand between a «more than» sign and its number: spaces, bold signs,
 *  a sign, a currency, a word for «about». Lower case: `- > About 30 …` is a quote, and so are
 *  `- > - 5 …` and `- > * 5 …`, a bullet. */
const MORE_THAN_RE = /^(?!\s*\*\s)(?:[\s≈*_~−]|-(?!\s)|\\?\$|[€£]|(?:ca\.?|circa|cirka|omtrent|about|approx\.?|kr\.?|NOK|USD|EUR|GBP))*\d/;

/** A list item's text cut into its quotes (without their `>`) and the lines
 *  between them, by the page's own quote rule. `own` is false for a further
 *  paragraph, which has no marker line: on that line a `>` before a number is
 *  «more than», as in `- > 21 days`. */
export function itemQuoteParts(text: string, own = true): { quote: boolean; lines: string[] }[] {
  const parts: { quote: boolean; lines: string[] }[] = [];
  text.split("\n").forEach((line, i) => {
    const quoted = /^\s*>(?!=)\s?(.*)$/.exec(line);
    const quote = quoted !== null && !(own && i === 0 && MORE_THAN_RE.test(quoted[1]!));
    if (parts.at(-1)?.quote !== quote) parts.push({ quote, lines: [] });
    parts.at(-1)!.lines.push(quote ? quoted![1]! : line);
  });
  return parts;
}

/** A list item's text with its `> ` lines as quotes ({@link itemQuoteParts}). */
function itemWithQuotesHtml(text: string, own = true): string {
  if (!text.includes(">")) return own ? itemHtml(text) : `<p>${itemHtml(text)}</p>`;
  return itemQuoteParts(text, own)
    .map((p) => (p.quote ? webRenderer.blockquote(p.lines) : own ? itemHtml(p.lines.join("\n")) : `<p>${itemHtml(p.lines.join("\n"))}</p>`))
    .join("");
}

/** Item `k`'s trailing `<Check>` (`renderList` took it off) as the reader's
 *  slot, after the item's text; nothing without `checkSlot`. */
function checkSlot(nest: ListNest, k: number): string {
  const raw = nest.checks?.[k];
  return raw === undefined ? "" : currentCheckSlot?.(raw) ?? "";
}

/** ` value="n"` on an ordered item that keeps its own source number. */
function liValue(values: (number | undefined)[] | undefined, k: number): string {
  const v = values?.[k];
  return v === undefined ? "" : ` value="${v}"`;
}

/** What sits under an item: child lists and code as rendered, a further
 *  paragraph of the item as a `<p>` inside the `<li>`. */
function childrenHtml(children: RenderedChild[] | undefined): string {
  return children?.map((c) => (c.kind === "para" ? itemWithQuotesHtml(c.text, false) : c.out)).join("") ?? "";
}

/** A `RunChecklist` step's id: the bold run its text opens with, `**R11 …**`. */
const STEP_ID_RE = /^\*\*([A-Z]+\d+)(?![\p{L}\p{N}])/u;

/** Checklist rows as `<ul class="checklist">`, a nested list inside its parent
 *  row. Every task row wraps its text in `check-text`: a flat row is a flex box,
 *  so the wrapper keeps its text one flex item, and on a parent row (`check-parent`,
 *  taken out of the flex row by the CSS) it stops the todo colour at the row's own
 *  words instead of reaching the rows under it. A nested row with no task marker is a
 *  plain `check-plain` item, and a nested ordered list keeps its numbers. */
function checklistHtml(
  rows: ChecklistRow[],
  ordered = false,
  start = 1,
  values?: (number | undefined)[],
  /** How a list nested directly under a row renders; `RunChecklist`'s labelled rows. */
  nestedList?: (list: ChecklistList) => string,
  /** A `RunChecklist` step list: an ordered one paints each step's number,
   *  since a flex row shows no list marker. */
  stepNumbers = false,
  /** A `RunChecklist` step list's anchor prefix (`alpha-`, or empty): a step
   *  led by a bold id (`**R11 …**`) gets `id="<prefix>r11"`. Undefined: no ids. */
  anchorPrefix?: string,
): string {
  // A task row is a flex box, not a list item, so it does not advance an <ol>'s
  // counter: in an ordered sublist every row carries its number as `value`.
  const nums = ordered ? ordinals(start, rows.length, values) : undefined;
  const lis = rows
    .map((it, k) => {
      const nested = (it.children ?? [])
        .map((c) =>
          c.type === "code_block"
            ? codeFenceHtml(c.lang, c.code)
            : c.type === "paragraph"
              ? `<p>${itemHtml(c.text)}</p>`
              : nestedList
                ? nestedList(c)
                : checklistHtml(c.rows, c.ordered, c.start, c.values),
        )
        .join("");
      const value = nums ? ` value="${nums[k]}"` : "";
      // Last attribute on the `<li>`: `uniqueBlockAnchors` reads it there.
      const stepId = anchorPrefix === undefined ? undefined : STEP_ID_RE.exec(it.text)?.[1];
      const id = stepId ? ` id="${anchorPrefix}${stepId.toLowerCase()}"` : "";
      if (it.plain) return `<li class="check-plain"${value}${id}>${itemHtml(it.text)}${nested}</li>`;
      const state = it.checked ? "done" : "todo";
      const mark = it.checked ? "✓" : "✗";
      // Always one wrapper: the row is a flex box, so unwrapped text runs, <code>
      // and <strong> each became a flex item and a long row split into columns.
      const text = `<span class="check-text">${itemHtml(it.text)}</span>`;
      const num = stepNumbers && nums ? `<span class="rc-num">${nums[k]}.</span>` : "";
      return (
        `<li class="check-item check-${state}${nested ? " check-parent" : ""}"${value}${id}>` +
        `${num}<span class="check-mark">${mark}</span> ${text}${nested}</li>`
      );
    })
    .join("");
  if (!ordered) return `<ul class="checklist">${lis}</ul>`;
  return `<ol class="checklist check-ol"${start !== 1 ? ` start="${start}"` : ""}>${lis}</ol>`;
}

/** One `<Lane>` card of a `NextMoves` grid. `data-count` is the lane's OPEN
 *  step count (`NextMovesLane.items`), which the reader's header pills sum, so
 *  the pill and the index-time count come from one function. `data-since` stays
 *  an ISO date: the reader turns it into an age client-side, so cached HTML
 *  never carries a stale one. A `since` that is not a date renders as written,
 *  with no `data-since` and so no age. A list carrying `[x]`/`[ ]` markers
 *  renders with the checklist marks. */
function laneHtml(lane: NextMovesLane): string {
  const since = lane.since ? ` data-since="${lane.since}"` : "";
  const unknown = lane.known ? "" : " nm-kind-unknown";
  // The lane's label — the role's or the authored `who` — for the header
  // pill; a lane with neither ⇒ the pill's English default.
  const who = lane.role || lane.who ? ` data-who="${escapeHtml(lane.label)}"` : "";
  const sinceHtml = lane.since
    ? `<span class="nm-since"${since}>${lane.since}</span>`
    : lane.sinceRaw
      ? `<span class="nm-since nm-since-raw">${escapeHtml(lane.sinceRaw)}</span>`
      : "";
  const body = lane.children
    .map((b) =>
      (b.type === "ul" || b.type === "ol") && isTaskList(b)
        ? checklistHtml(taskListRows(b), b.type === "ol", b.type === "ol" ? b.start : 1, b.type === "ol" ? b.values : undefined)
        : renderBlocks([b], webRenderer),
    )
    .join("\n");
  return (
    `<div class="nm-lane nm-${lane.kind}${unknown}" data-kind="${lane.kind}" data-count="${lane.items.length}"${since}${who}>` +
    `<div class="nm-head"><span class="nm-who">${escapeHtml(lane.label)}</span>` +
    `<span class="nm-count">${lane.items.length}</span>${sinceHtml}</div>` +
    `<div class="nm-body">${body}</div></div>`
  );
}

/** The grid's column class for `n` card lanes: one row of up to three, and
 *  four as 2×2, so no count leaves a lone card on a row of its own at the
 *  reader's width. Five or more fall back to auto-fit. Narrow containers go to
 *  one column (`component-styles.ts`). */
function laneColsClass(n: number): string {
  return n === 4 ? "nm-cols-2" : n <= 3 ? `nm-cols-${n}` : "nm-cols-auto";
}

// ── The «Oppfølging» block (reader only) ────────────────────────────────────

/** Which waiting lane holds which `<Question>` card, for the call in progress
 *  (D13). Keyed by the lane block's own `children` array, which the renderer
 *  hands back unchanged on every render of the block. */
interface LaneCards {
  /** Lane `children` → the `<Question>` blocks it shows, in item order. */
  byLane: Map<Block[], ComponentBlock[]>;
  /** Question id → the anchor of its card in the lane, unique on the page's
   *  lane cards (`Q.1` and `Q-1` fold to one slug, so the second gets `-2`). */
  moved: Map<string, string>;
  /** The page's first live `<NextMoves>` (by its `children`) → the decided
   *  and closed cards its render-only «Avklart» lane shows, in page order
   *  (settled questions plan, D1, D10). */
  settled: Map<Block[], ComponentBlock[]>;
  /** A moved card's authored place (D39), keyed by its block's `attrs`, which
   *  the renderer hands back unchanged: the run's one line on its first card,
   *  null (nothing) on the rest of a run and on a card that sits right after
   *  the block that took it. */
  stubs: Map<Record<string, string>, MovedStub | null>;
}
interface MovedStub {
  ids: string[];
  anchor: string;
  /** ↑ when the block that took the first card sits above the line. */
  arrow: "↑" | "↓";
}
let currentLaneCards: LaneCards | undefined;
/** Per `<NextMoves>` body, its index among the page's `<NextMoves>` components
 *  at any depth, in source order (`data-nm-src`); reader path only. */
let currentNmSource: Map<Block[], number> | undefined;
/** The body of the `<NextMoves>` the page render moved (D23); page render only. */
let currentNmMoved: Block[] | undefined;

/** `opts.wikiLinkTexts` for the call in progress. */
let currentLinkTexts: readonly string[] | undefined;
/** `opts.wikiLinkSources` for the call in progress. */
let currentLinkSources: readonly string[] | undefined;

/** What {@link waitingLaneCards} reads of the page parse: each DecisionLog
 *  id's state and the ids two `<Question>` blocks share. */
export interface LaneCardsPage {
  states: ReadonlyMap<string, QuestionState>;
  duplicates: ReadonlySet<string>;
}

/** One `<Question>` with an id, as {@link waitingLaneCards} found it. */
export interface LaneCardSite {
  id: string;
  block: ComponentBlock;
  /** The `children` of every `<Lane>` the card is written inside, outermost first. */
  lanes: Block[][];
  /** Written inside a settled section (`isSettledSection`). */
  settledSection: boolean;
  /** How many `<Question>` blocks with this id come before it. */
  nth: number;
}

/** The waiting-lane half of D13, with no module state: which live waiting lane
 *  takes which open `<Question>` card. The reader's pre-pass (`laneCardsFor`)
 *  and lint's `question-no-lane` both call it, so the check reports what the
 *  reader draws. */
export interface WaitingLaneCards {
  /** Every card with an id that is not duplicated, first block per id, in source order. */
  questions: Map<string, LaneCardSite>;
  /** Every `<Question>` with an id, duplicates included, in source order. */
  cards: LaneCardSite[];
  /** Every `<NextMoves>` outside a settled section, in source order. */
  nextMoves: ComponentBlock[];
  /** The waiting lanes of {@link nextMoves}, each with its block. */
  waiting: (NextMovesLane & { block: ComponentBlock })[];
  /** Lane `children` → the cards it takes, in item order. */
  byLane: Map<Block[], ComponentBlock[]>;
  /** Question id → the block and lane that took its card, in take order. */
  taken: Map<string, { block: ComponentBlock; lane: Block[] }>;
}

/**
 * The pre-pass behind D13: the first waiting lane (in document order) whose
 * open items name a `<Question>` on the page takes that card. A duplicated id
 * stays where it is (its card is read-only), and so does a card written inside
 * a lane that names it. A `<NextMoves>` in a settled section
 * (`isSettledSection`) takes no card: its lanes are history, as in
 * `countedNextMovesLanes`. Mutates nothing; the lane objects carry their block.
 */
export function waitingLaneCards(blocks: Block[], page: LaneCardsPage): WaitingLaneCards {
  const questions = new Map<string, LaneCardSite>();
  const cards: LaneCardSite[] = [];
  const nextMoves: ComponentBlock[] = [];
  const walk = (bs: Block[], lanes: Block[][], settled: boolean) => {
    for (const b of bs) {
      if (b.type !== "component") continue;
      if (b.name === "Question") {
        const id = parseQuestionAttrs(b.attrs).id;
        if (id !== null) {
          const site = { id, block: b, lanes, settledSection: settled, nth: cards.filter((c) => c.id === id).length };
          cards.push(site);
          if (!page.duplicates.has(id) && !questions.has(id)) questions.set(id, site);
        }
      }
      if (b.name === "NextMoves" && !settled) nextMoves.push(b);
      walk(b.children, b.name === "Lane" ? [...lanes, b.children] : lanes, settled || isSettledSection(b));
    }
  };
  walk(blocks, [], false);
  const isSettled = (id: string) => (page.states.get(id)?.kind ?? "open") !== "open";
  const waiting = nextMoves.flatMap((block) =>
    nextMovesLanes(block.children)
      .filter((l) => l.kind === "waiting")
      .map((lane) => Object.assign(lane, { block })),
  );
  const named = (lane: NextMovesLane) => new Set(lane.items.flatMap((item) => namedQuestionIds(item, questions.keys())));
  // A card already inside a lane that names it stays put: no later lane takes it.
  const stays = new Set<string>();
  for (const lane of waiting) {
    for (const id of named(lane)) if (questions.get(id)!.lanes.includes(lane.children)) stays.add(id);
  }
  const byLane = new Map<Block[], ComponentBlock[]>();
  const taken = new Map<string, { block: ComponentBlock; lane: Block[] }>();
  for (const lane of waiting) {
    for (const item of lane.items) {
      for (const id of namedQuestionIds(item, questions.keys())) {
        if (stays.has(id) || taken.has(id) || isSettled(id)) continue;
        const list = byLane.get(lane.children) ?? [];
        byLane.set(lane.children, list);
        list.push(questions.get(id)!.block);
        taken.set(id, { block: lane.block, lane: lane.children });
      }
    }
  }
  return { questions, cards, nextMoves, waiting, byLane, taken };
}

/** The open `<Question>` cards no live waiting lane holds, in source order:
 *  not taken by one ({@link waitingLaneCards}) and not written inside one. A
 *  duplicated id's cards stay where they are written, each judged there. Lint's
 *  `question-no-lane`; its parity test holds it to the reader's HTML. */
export function cardsOutsideWaitingLanes(blocks: Block[], page: LaneCardsPage): LaneCardSite[] {
  const w = waitingLaneCards(blocks, page);
  const live = new Set(w.waiting.map((l) => l.children));
  return w.cards.filter(
    (c) =>
      (page.states.get(c.id)?.kind ?? "open") === "open" &&
      !(w.questions.get(c.id) === c && w.taken.has(c.id)) &&
      !c.lanes.some((l) => live.has(l)),
  );
}

/**
 * The reader's whole D13 pre-pass: {@link waitingLaneCards}, then the settled
 * cards and the anchors.
 *
 * A decided or closed card goes to no waiting lane: the page's first live
 * `<NextMoves>` with a lane takes it into its render-only «Avklart» lane
 * (settled questions plan, D1, D10) — unless it sits in a settled section or
 * inside a lane, where it stays. A page with no such block gets an empty one,
 * spliced into `blocks`, so deleting a page's last lane does not unfold its
 * decided cards and they leave the same pointer lines.
 */
function laneCardsFor(blocks: Block[], page: QuestionPage): LaneCards {
  const { questions, nextMoves, byLane, taken } = waitingLaneCards(blocks, page);
  const isSettled = (id: string) => (page.states.get(id)?.kind ?? "open") !== "open";
  const out: LaneCards = { byLane, moved: new Map(), settled: new Map(), stubs: new Map() };
  /** Question id → the `<NextMoves>` block whose lane took its card, and that lane. */
  const takenBy = new Map<string, ComponentBlock>();
  const takenLane = new Map<string, Block[]>();
  const take = (id: string, block: ComponentBlock, lane: Block[], list?: ComponentBlock[]) => {
    out.moved.set(id, ""); // the anchor is given below, once every card is taken
    takenBy.set(id, block);
    takenLane.set(id, lane);
    list?.push(questions.get(id)!.block);
  };
  for (const [id, t] of taken) take(id, t.block, t.lane);
  // A block with no lane renders as plain markdown, so it has no lane list to
  // add the «Avklart» lane to.
  const settledIds = [...questions].filter(([id, q]) => isSettled(id) && !q.settledSection && q.lanes.length === 0).map(([id]) => id);
  const firstSettled = settledIds[0];
  const host = nextMoves.find((b) => nextMovesLanes(b.children).length > 0)
    ?? (firstSettled === undefined ? undefined : insertSettledHost(blocks, questions.get(firstSettled)!.block));
  if (host) {
    const list: ComponentBlock[] = [];
    for (const id of settledIds) take(id, host, SETTLED_LANE, list);
    if (list.length) out.settled.set(host.children, list);
  }
  // `nm-q-` + the slug, a repeat suffixed `-2`, `-3` in take order; an id
  // unsafe in an attribute (or holding a sentinel) comes after every safe one,
  // so it never takes a safe id's anchor, and one that slugs to nothing takes
  // `nm-q-card` (its moved-card line needs a target).
  const anchors = new Set<string>();
  const ids = [...out.moved.keys()];
  for (const id of [...ids.filter((i) => !UNSAFE_ANCHOR_ID_RE.test(i)), ...ids.filter((i) => UNSAFE_ANCHOR_ID_RE.test(i))]) {
    const slug = idAnchor(id, currentLinkTexts);
    const base = `nm-q-${slug || (UNSAFE_ANCHOR_ID_RE.test(id) ? "card" : "")}`;
    let anchor = base;
    for (let k = 2; anchors.has(anchor); k++) anchor = `${base}-${k}`;
    anchors.add(anchor);
    out.moved.set(id, anchor);
  }
  planMovedStubs(blocks, out, takenBy, takenLane);
  return out;
}

/** A block a page's author may write as its picture, right after the status. */
const isPictureBlock = (b: Block): boolean =>
  b.type === "table" ||
  (b.type === "code_block" && b.lang === "mermaid") ||
  (b.type === "component" && PICTURE_COMPONENTS.has(b.name));
const PICTURE_COMPONENTS: ReadonlySet<string> = new Set(["Chart", "ComparisonTable", "DeltaTable", "Diagram", "Figure", "RuleTree", "CaseBoard", "Steps", "Story", "SystemMap", "TryRule"]);

/** Splices an empty `<NextMoves>` into a page that has none to hold its decided
 *  cards: at the top level, so no fold can hide it. It goes where a written one
 *  goes, after the status and any picture that follows it, else before the block
 *  holding the first card. Returns it. */
function insertSettledHost(blocks: Block[], firstCard: ComponentBlock): ComponentBlock {
  const holds = (b: Block): boolean => b === firstCard || (b.type === "component" && b.children.some(holds));
  const status = blocks.findIndex((b) => b.type === "component" && b.name === "StatusRows");
  let at = status >= 0 ? status + 1 : blocks.findIndex(holds);
  if (status >= 0) {
    for (let i = at; i < blocks.length; i++) {
      if (isPictureBlock(blocks[i]!)) at = i + 1;
      else if (!isBlankOrCommentBlock(blocks[i]!)) break;
    }
  }
  const host: ComponentBlock = { type: "component", name: "NextMoves", attrs: {}, children: [] };
  blocks.splice(at, 0, host);
  return host;
}

/** The «Avklart» lane's key where a lane's `children` would be: it has no
 *  block of its own. */
const SETTLED_LANE: Block[] = [];

/**
 * D39: what each moved card leaves at its authored place. A card with only
 * other moved cards, blank lines and HTML comments between it and the end of
 * the block that took it leaves nothing; otherwise a run of moved cards taken
 * by one block (blank lines and comments between them allowed) leaves one line
 * naming them all, linking to the first. The arrow points from the line to the
 * lane that took the card, in the server's render order: ↓ when the block sits
 * below the line, ↑ when above. For a card written inside that block, ↓ from
 * its intro or a lane rendered before the taking lane, ↑ from one rendered after
 * it — blocked lanes render last (`renderedLaneOrder`). The reader's role
 * reorder (`applyLaneRoles`) runs later and is not considered.
 */
function planMovedStubs(
  blocks: Block[],
  cards: LaneCards,
  takenBy: Map<string, ComponentBlock>,
  takenLane: Map<string, Block[]>,
): void {
  const order = new Map<Block, number>();
  const parent = new Map<Block, Block>();
  const lists: Block[][] = [];
  const walk = (bs: Block[], up: Block | undefined) => {
    lists.push(bs);
    for (const b of bs) {
      order.set(b, order.size);
      if (up) parent.set(b, up);
      if (b.type === "component") walk(b.children, b);
    }
  };
  walk(blocks, undefined);
  const inside = (b: Block, nm: Block): boolean => {
    for (let p = parent.get(b); p; p = parent.get(p)) if (p === nm) return true;
    return false;
  };
  const arrowFor = (card: Block, id: string): MovedStub["arrow"] => {
    const nm = takenBy.get(id)!;
    if (!inside(card, nm)) return order.get(nm)! < order.get(card)! ? "↑" : "↓";
    let top = card;
    while (parent.get(top) !== nm) top = parent.get(top)!;
    if (top.type !== "component" || top.name !== "Lane") return "↓";
    const rendered = renderedLaneOrder(nextMovesLanes(nm.children)).map((l) => l.children);
    return rendered.indexOf(top.children) > rendered.indexOf(takenLane.get(id)!) ? "↑" : "↓";
  };
  const movedId = (b: Block): string | null => {
    if (b.type !== "component" || b.name !== "Question") return null;
    const id = parseQuestionAttrs(b.attrs).id;
    return id !== null && cards.moved.has(id) ? id : null;
  };
  for (const bs of lists) {
    const silent = new Set<Block>();
    bs.forEach((b, i) => {
      if (b.type !== "component" || b.name !== "NextMoves") return;
      for (const c of bs.slice(i + 1)) {
        if (isBlankOrCommentBlock(c)) continue;
        const id = movedId(c);
        if (id === null) break;
        if (takenBy.get(id) === b) silent.add(c);
      }
    });
    let run: { block: ComponentBlock; id: string }[] = [];
    const flush = () => {
      const first = run[0];
      if (!first) return;
      cards.stubs.set(first.block.attrs, {
        ids: run.map((r) => r.id),
        anchor: cards.moved.get(first.id)!,
        arrow: arrowFor(first.block, first.id),
      });
      for (const r of run.slice(1)) cards.stubs.set(r.block.attrs, null);
      run = [];
    };
    for (const b of bs) {
      if (isBlankOrCommentBlock(b)) continue;
      const id = movedId(b);
      if (id === null) flush();
      else if (silent.has(b)) cards.stubs.set((b as ComponentBlock).attrs, null);
      else {
        // One line per taking block: a card another block took starts a new run.
        if (run[0] && takenBy.get(run[0].id) !== takenBy.get(id)) flush();
        run.push({ block: b as ComponentBlock, id });
      }
    }
    flush();
  }
}

/** An item's text for a peek: plain, one line. A `renderWikiHtml` wikilink
 *  sentinel reads as the link's text, and no NUL survives (a literal one
 *  reaches a list item as written). */
function peekText(item: string): string {
  return linksAs(currentLinkTexts, item);
}

function linksAs(links: readonly string[] | undefined, item: string): string {
  return item
    .replace(/\x00WIKIPAGELINK(\d+)\x00/g, (_m, i: string) => links?.[Number(i)] ?? "")
    .replace(/\x00/g, "");
}

/** A lane chip's hover: the question its log item asks, as the grid's row
 *  reads it; nothing when the page logs no such item. */
function qidTitle(id: string): string {
  const item = currentQuestionPage?.logText.get(id);
  const label = item ? questionRowLabel(peekText(item)) : "";
  return label ? ` title="${escapeHtml(`${id}: ${label}`)}"` : "";
}

/** A lane's lead-sentence peek (D13): its first open step's lead sentence,
 *  plain text. A waiting lane naming cards peeks with chips instead (D38). */
function lanePeek(lane: NextMovesLane): string {
  return lane.items.length ? leadSentence(peekText(lane.items[0]!)) : "";
}

/** What a lane's number counts (D14): a waiting lane with chips counts its
 *  chip ids (`laneQuestionIds`) as questions and its items naming none of them
 *  as tasks; any other lane counts its open steps in its kind's unit. */
function laneCounts(lane: NextMovesLane, qids: readonly string[]): LaneCount[] {
  if (lane.kind === "waiting" && qids.length) {
    const tasks = lane.items.filter((item) => namedQuestionIds(item, qids).length === 0).length;
    return [{ n: qids.length, unit: "question" }, { n: tasks, unit: "task" }];
  }
  return [{ n: lane.items.length, unit: laneUnit(lane.kind) }];
}

/** The distinct `<Question>` ids a lane's items name that a reader can answer,
 *  in order (D38): one card with the id, and that card open. A duplicated id
 *  (read-only, the route 409s it) and a closed or decided card are left out, so
 *  the chips and the progress's «av M» count only what can still be answered. */
function laneQuestionIds(lane: NextMovesLane, page: QuestionPage): string[] {
  const named = new Set(lane.items.flatMap((item) => namedQuestionIds(item, page.questionIds)));
  return [...named].filter((id) => !page.duplicates.has(id) && (page.states.get(id)?.kind ?? "open") === "open");
}

/** The order the compact block renders its lanes in: authored, blocked lanes last. */
function renderedLaneOrder<T extends { kind: NextMovesLane["kind"] }>(lanes: T[]): T[] {
  return [...lanes.filter((l) => l.kind !== "blocked"), ...lanes.filter((l) => l.kind === "blocked")];
}

/** Each lane kind's icon in the compact head (D36). */
const LANE_ICONS: Record<NextMovesLane["kind"], string> = { waiting: "⏳", you: "✋", draft: "✉", blocked: "⛔" };

/** The ids of the cards a lane holds. */
const heldIds = (held: readonly ComponentBlock[]): string[] => held.map((q) => parseQuestionAttrs(q.attrs).id!);

/** Per waiting lane (its `children`), the ids of the cards the page render puts in it. */
export function laneCardIds(blocks: Block[]): Map<Block[], string[]> {
  const drawn = answerFirstOrder(blocks)?.blocks ?? blocks;
  return new Map(Array.from(waitingLaneCards(drawn, questionPage(drawn, undefined)).byLane, ([lane, held]) => [lane, heldIds(held)]));
}

/** What a lane draws of its body. `taken` are the ids of the cards it holds: a
 *  top-level item that is only those ids (D2) is not drawn, since the card
 *  under it stands for it. The lane's counts still read it. */
export function laneBlocks(children: readonly Block[], taken: readonly string[]): Block[] {
  return children.flatMap((b) => (taken.length && (b.type === "ul" || b.type === "ol") ? (withoutIdOnlyItems(b, taken) ?? []) : b));
}

/** A lane's body as the grid renders it ({@link laneBlocks}): a task list
 *  through the checklist marks. */
function laneBodyHtml(lane: NextMovesLane, taken: readonly string[]): string {
  return laneBlocks(lane.children, taken)
    .map((b) =>
      (b.type === "ul" || b.type === "ol") && isTaskList(b)
        ? checklistHtml(taskListRows(b), b.type === "ol", b.type === "ol" ? b.start : 1, b.type === "ol" ? b.values : undefined)
        : renderBlocks([b], webRenderer),
    )
    .filter((html) => html !== "")
    .join("\n");
}

/** `list` without its top-level items whose text is only some of `ids`, after
 *  markup, punctuation and white space (D2). An item with anything under it
 *  stays. Null when no item is left; an ordered list keeps its numbers. */
function withoutIdOnlyItems(list: Extract<Block, { type: "ul" | "ol" }>, ids: readonly string[]): Block | null {
  const idOnly = (item: string) => {
    let rest = item.replace(/^\[[ xX]\][ \t]*/, "");
    for (const id of ids) rest = rest.replace(questionIdRe(id, "g"), "");
    return rest.replace(/[\p{P}\p{S}\p{M}\s\u200D]/gu, "") === "";
  };
  const keep = list.items.map((_, k) => k).filter((k) => list.nested?.[k]?.length || !idOnly(list.items[k]!));
  if (keep.length === list.items.length) return list;
  if (keep.length === 0) return null;
  const items = keep.map((k) => list.items[k]!);
  const nested = list.nested ? { nested: keep.map((k) => list.nested![k]) } : {};
  if (list.type === "ul") return { ...list, items, ...nested };
  let n = list.start - 1;
  const nums = list.items.map((_, k) => (n = list.values?.[k] ?? n + 1));
  const values = keep.map((k, j) => (j > 0 && nums[k] !== nums[keep[j - 1]!]! + 1 ? nums[k] : undefined));
  const { values: _old, ...rest } = list;
  return { ...rest, items, ...nested, start: nums[keep[0]!]!, ...(values.some((v) => v !== undefined) ? { values } : {}) };
}

/** Each element `open` finds in `html`, with its balanced close (`tag`
 *  elements nested inside counted). A match inside an earlier match's range is
 *  not reported. */
function elementRanges(html: string, open: RegExp, tag: string): { start: number; innerStart: number; innerEnd: number; end: number }[] {
  const out: { start: number; innerStart: number; innerEnd: number; end: number }[] = [];
  const re = new RegExp(open.source, "g");
  const closeTag = `</${tag}>`;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const tagRe = new RegExp(`<${tag}\\b[^>]*>|</${tag}>`, "g");
    tagRe.lastIndex = m.index + m[0].length;
    let depth = 1;
    let close = -1;
    for (let t = tagRe.exec(html); t; t = tagRe.exec(html)) {
      depth += t[0] === closeTag ? -1 : 1;
      if (depth === 0) {
        close = t.index;
        break;
      }
    }
    if (close === -1) break;
    out.push({ start: m.index, innerStart: m.index + m[0].length, innerEnd: close, end: close + closeTag.length });
    re.lastIndex = close + closeTag.length;
  }
  return out;
}

/** `html` with the given ranges replaced by their inner HTML (`keep`) or
 *  removed whole. */
function spliceRanges(html: string, ranges: ReturnType<typeof elementRanges>, keep: boolean): string {
  let out = "";
  let at = 0;
  for (const r of ranges) {
    out += html.slice(at, r.start) + (keep ? html.slice(r.innerStart, r.innerEnd) : "");
    at = r.end;
  }
  return out + html.slice(at);
}

const FACT_CHIP_OPEN_RE = new RegExp(`<button type="button" class="${FACT_CHIP_CLASS} ${FACT_CHIP_CLASS}-[a-z]+"[^>]*>`);
const FACT_MARK_OPEN_RE = new RegExp(`<span class="${FACT_MARK_CLASS} ${FACT_MARK_CLASS}-[a-z]+"[^>]*>`);

/** Rendered inline HTML without fact-check chrome, read off the markup the
 *  renderer emits (`factMarkParts`): every chip button removed, every mark span
 *  unwrapped. A mark the caller sliced in half (a `<Fact>` crossing the
 *  lead's `<strong>` boundary) has no balanced close and stays: #680. The block form (`div.fc-mark-block`) cannot occur here: both
 *  callers hand in inline HTML. */
function withoutFactChrome(html: string): string {
  let out = spliceRanges(html, elementRanges(html, FACT_CHIP_OPEN_RE, "button"), false);
  for (let marks = elementRanges(out, FACT_MARK_OPEN_RE, "span"); marks.length; marks = elementRanges(out, FACT_MARK_OPEN_RE, "span")) {
    out = spliceRanges(out, marks, true);
  }
  return out;
}

/** A `<Question>` card's lead for its row (D4), read off the card body as it
 *  renders (`bodyHtml`): the first `<strong>` outside code, else the first
 *  sentence of the body's first line (the DecisionLog split, a leading `[ ]`
 *  dropped), rendered inline. Fact-check chrome removed. The scan covers the
 *  whole rendered body, so a bold table cell, Callout or Fold text can win:
 *  #680. */
function questionLeadHtml(q: ComponentBlock, bodyHtml: string): string {
  const code = [...elementRanges(bodyHtml, /<code\b[^>]*>/, "code"), ...elementRanges(bodyHtml, /<pre\b[^>]*>/, "pre")];
  const strong = elementRanges(bodyHtml, /<strong>/, "strong").find((r) => !code.some((c) => r.start > c.start && r.start < c.end));
  if (strong) return withoutFactChrome(bodyHtml.slice(strong.innerStart, strong.innerEnd)).trim();
  const src = q.children
    .map((b) => (b.type === "text" ? b.lines.join("\n") : b.type === "ul" || b.type === "ol" ? b.items.join("\n") : b.type === "heading" ? b.content : ""))
    .join("\n");
  const line = (src.split("\n").find((l) => l.trim()) ?? "").trim().replace(/^\[[ xX]\][ \t]*/, "");
  return line ? withoutFactChrome(itemHtml(splitDecisionText(line)?.first ?? line)).trim() : "";
}

/** The first sentence a decided card's row quotes: the DecisionLog compact
 *  row's own `.dl-text` HTML for the item (`decisionTail`, else
 *  `logTextHtml`, fact marks in), its `dl-first` part — or, with no split,
 *  everything but the date tail — then fact-check chrome removed. So the text
 *  is the log row's first sentence by construction. */
function decisionRowFirstHtml(text: string, id: string): string {
  const isDecision = DECISION_ID_RE.test(id);
  const html = (isDecision ? decisionTail(text)?.html : undefined) ?? logTextHtml(text, isDecision);
  const first = elementRanges(html, /<span class="dl-first">/, "span")[0];
  const shown = first
    ? html.slice(first.innerStart, first.innerEnd)
    : spliceRanges(html, elementRanges(html, new RegExp(`<span class="(?:dl-rest|${DL_TAIL_CLASS})">`), "span"), false);
  return withoutFactChrome(shown).trim();
}

/** The «Avklart» lane (settled questions plan, D1, D3–D6): render-only, so no
 *  `data-role`, `data-since` or `data-count` for the reader's pills, roles and
 *  progress to read. One closed row per decided or closed card; the row opens
 *  to the card as the page renders it. */
function settledLaneHtml(cards: readonly ComponentBlock[], lang: QuestionLanguage): string {
  const words = laneWords(lang);
  const L = questionLabels(lang);
  const page = currentQuestionPage!;
  const rows = cards.map((q) => {
    const id = parseQuestionAttrs(q.attrs).id!;
    const state = page.states.get(id);
    const decision = state?.kind === "decided" ? state.decision : null;
    const sentence = decision ? decisionRowFirstHtml(page.logText.get(decision) ?? "", decision) : "";
    return { q, id, decision, sentence };
  });
  const chip = (r: (typeof rows)[number]) => (r.decision ? `${r.id}→${r.decision}` : r.id);
  const rowHtml = rows
    .map((r) => {
      const anchor = currentLaneCards!.moved.get(r.id)!;
      const pill = r.decision ? `${L.decided} → ${r.decision}` : L.closed;
      const body = renderBlocks(r.q.children, webRenderer);
      const lead = questionLeadHtml(r.q, body);
      const out = r.sentence
        ? `<span class="q-row-out"><span class="q-row-did">${escapeHtml(r.decision!)}</span> ${r.sentence}</span>`
        : "";
      return (
        `<details class="q-compact" id="${anchor}"><summary class="q-row" ${READER_ONLY_ATTR}>` +
        `<span class="q-row-tag"><span class="nm-qid">${escapeHtml(r.id)}</span><span class="q-row-state${r.decision ? " q-row-decided" : ""}">${escapeHtml(pill)}</span></span>` +
        // No prose to lead with: no title, rather than an empty cell.
        (lead ? `<span class="q-row-title">${lead}</span>` : "") +
        `<span class="q-row-cta"><span class="q-row-open">${escapeHtml(words.action.see)}</span><span class="q-row-close">${escapeHtml(words.action.hide)}</span></span>` +
        `${out}</summary>` +
        `<div class="q-row-body">${questionCardHtml(r.q.attrs, questionBodyHtml(r.q, body))}</div></details>`
      );
    })
    .join("");
  const chips = rows.map(chip);
  return (
    `<details class="nm-lane nm-settled" data-kind="settled">` +
    `<summary class="nm-head"><span class="nm-lh"><span class="nm-ico" aria-hidden="true" ${READER_ONLY_ATTR}>✓</span>` +
    `<span class="nm-who" ${READER_ONLY_ATTR}>${escapeHtml(words.settled)}</span>` +
    `<span class="nm-count" ${READER_ONLY_ATTR}>${escapeHtml(laneCountText([{ n: rows.length, unit: "question" }], lang))}</span></span>` +
    `<span class="nm-peek nm-peek-q" ${READER_ONLY_ATTR}><span class="nm-qids" title="${escapeHtml(chips.join(", "))}">${chips.map((c) => `<span class="nm-qid">${escapeHtml(c)}</span>`).join(" ")}</span></span>` +
    `<span class="nm-cta" ${READER_ONLY_ATTR}><span class="nm-cta-open">${escapeHtml(words.action.see)}</span><span class="nm-cta-close">${escapeHtml(words.action.hide)}</span></span>` +
    `</summary><div class="nm-body nm-settled-rows">${rowHtml}</div></details>`
  );
}

/**
 * The reader's `<NextMoves>` (D13, D14): the «Oppfølging» title with a line
 * counting the lanes, then one closed `<details>` per lane — its label (D15),
 * its count with the unit it counts, its age and a peek, expanded to the full
 * body. A waiting lane also shows the `<Question>` cards it names. `data-role`
 * is what the reader orders and marks the viewer's lanes by; the server never
 * knows which lanes are the viewer's, so cached HTML is the same for everyone.
 * A blocked lane sits last, as the grid's strip did.
 */
/** `data-nm-src` for a block the source holds; none for one the render added. */
function nmSourceAttr(rawChildren: Block[]): string {
  const at = currentNmSource?.get(rawChildren);
  const moved = currentNmMoved !== undefined && rawChildren === currentNmMoved ? ` ${NM_MOVED_ATTR}` : "";
  return (at === undefined ? "" : ` data-nm-src="${at}"`) + moved;
}

function compactNextMovesHtml(lanes: NextMovesLane[], rawChildren: Block[]): string {
  const lang = currentLanguage;
  const words = laneWords(lang);
  const ids = currentQuestionPage?.questionIds;
  const rest = rawChildren.filter((b) => !(b.type === "component" && b.name === "Lane") && !isBlankTextBlock(b));
  const intro = rest.length ? `<div class="nm-intro">${renderBlocks(rest, webRenderer)}</div>` : "";
  const ordered = renderedLaneOrder(lanes);
  const sum: string[] = [];
  const rows = ordered.map((lane) => {
    const n = lane.items.length;
    const qids = lane.kind === "waiting" && ids?.size && currentQuestionPage ? laneQuestionIds(lane, currentQuestionPage) : [];
    const counts = laneCounts(lane, qids);
    if (n > 0) sum.push(laneSumPhrase({ kind: lane.kind, role: lane.role, label: lane.label, counts }, lang));
    const since = lane.since ? ` data-since="${lane.since}"` : "";
    // The reader rewrites a dated lane's age (`decorateLaneAges`), so the text
    // is never the source's: reader-only, so a selection Explain or
    // fact-check sends can still be found in the source.
    const sinceHtml = lane.since
      ? `<span class="nm-since"${since} ${READER_ONLY_ATTR}>${lane.since}</span>`
      : lane.sinceRaw
        ? `<span class="nm-since nm-since-raw">${escapeHtml(lane.sinceRaw)}</span>`
        : "";
    // D38: a waiting lane naming cards peeks with their ids as chips and a
    // progress slot the reader's answer client fills; any other lane keeps
    // the lead-sentence peek.
    // The row shows whole chips only and hides the rest, so its title names
    // every id.
    const peekHtml = qids.length
      ? `<span class="nm-peek nm-peek-q" ${READER_ONLY_ATTR}><span class="nm-qids" title="${escapeHtml(qids.join(", "))}">${qids.map((q) => `<span class="nm-qid"${qidTitle(q)}>${escapeHtml(q)}</span>`).join(" ")}</span>` +
        `<span class="nm-prog"></span></span>`
      : (() => {
          const peek = lanePeek(lane);
          return peek ? `<span class="nm-peek" ${READER_ONLY_ATTR}>${escapeHtml(peek)}</span>` : "";
        })();
    // The questions action only on a lane with chips; `applyLaneRoles` keeps
    // the same rule for the viewer's lane.
    const action =
      lane.kind === "waiting" && qids.length ? words.action.questions : lane.kind === "blocked" ? words.action.see : words.action.seeAll;
    const held = currentLaneCards?.byLane.get(lane.children) ?? [];
    const taken = heldIds(held);
    const cards = held
      .map((q) => {
        const id = parseQuestionAttrs(q.attrs).id!;
        const anchor = currentLaneCards!.moved.get(id)!;
        return `<div class="nm-qcard" id="${anchor}">${questionCardHtml(q.attrs, questionBodyHtml(q, renderBlocks(q.children, webRenderer)))}</div>`;
      })
      .join("");
    const unknown = lane.known ? "" : " nm-kind-unknown";
    // `data-who` is the label every pill and surface reads (D15): the role's
    // label, else the authored `who`; absent ⇒ the pill's English default.
    const who = lane.role || lane.who ? ` data-who="${escapeHtml(lane.label)}"` : "";
    const role = lane.role ? ` data-role="${escapeHtml(lane.role)}"` : "";
    // The label is the source's own text only when it is the authored `who`.
    const labelOnly = lane.label !== lane.who ? ` ${READER_ONLY_ATTR}` : "";
    return (
      `<details class="nm-lane nm-${lane.kind}${unknown}" data-kind="${lane.kind}" data-count="${n}"${since}${who}${role}${itemDateAttr(lane.since ?? lane.sinceRaw)}>` +
      `<summary class="nm-head"><span class="nm-lh"><span class="nm-ico" aria-hidden="true" ${READER_ONLY_ATTR}>${LANE_ICONS[lane.kind]}</span>` +
      `<span class="nm-who"${labelOnly}>${escapeHtml(lane.label)}</span>` +
      `<span class="nm-count" ${READER_ONLY_ATTR}>${escapeHtml(laneCountText(counts, lang))}</span></span>` +
      `${peekHtml}${sinceHtml}` +
      `<span class="nm-cta" ${READER_ONLY_ATTR}><span class="nm-cta-open">${escapeHtml(action)}</span><span class="nm-cta-close">${escapeHtml(words.action.hide)}</span></span>` +
      `</summary><div class="nm-body">${laneBodyHtml(lane, taken)}${cards ? `<div class="nm-qcards">${cards}</div>` : ""}</div></details>`
    );
  });
  // The «Avklart» lane sits after the other lanes and before the blocked ones
  // (D6), in the rows and in the count line alike.
  const settled = currentLaneCards?.settled.get(rawChildren);
  if (settled?.length) {
    const at = ordered.filter((l) => l.kind !== "blocked").length;
    rows.splice(at, 0, settledLaneHtml(settled, lang));
    const sumAt = ordered.slice(0, at).filter((l) => l.items.length > 0).length;
    sum.splice(sumAt, 0, words.settledSum(settled.length));
  }
  const sumHtml = sum.length ? `<span class="nm-sum">${escapeHtml(sum.join(" · "))}</span>` : "";
  return (
    `<section class="next-moves nm-compact" data-lang="${lang}"${nmSourceAttr(rawChildren)}>` +
    `<div class="nm-title-row" ${READER_ONLY_ATTR}><span class="nm-title" role="heading" aria-level="3">${escapeHtml(words.title)}</span>${sumHtml}</div>` +
    `${intro}<div class="nm-lanes">${rows.join("")}</div></section>`
  );
}

/** What sits under a `Timeline` or `DecisionLog` item, as the list renderer
 *  draws it. */
function listChildHtml(c: ListChild): string {
  if (c.type === "code_block") return codeFenceHtml(c.lang, c.code);
  if (c.type === "paragraph") return `<p>${itemHtml(c.text)}</p>`;
  return renderBlocks([c], webRenderer);
}

/** A `Timeline` or `DecisionLog` body: every top-level item of every list
 *  directly in it goes through `li` (its text, what sits under it, and an
 *  ordered item's ` value`); any other block renders as markdown in place. */
function wrappedListsHtml(
  blocks: Block[],
  listClass: string,
  li: (text: string, nested: string, value: string, children: readonly ListChild[] | undefined) => string,
): string {
  return blocks
    .map((b) => {
      if (b.type !== "ul" && b.type !== "ol") return renderBlocks([b], webRenderer);
      const lis = b.items
        .map((text, k) =>
          li(
            text,
            (b.nested?.[k] ?? []).map(listChildHtml).join(""),
            b.type === "ol" ? liValue(b.values, k) : "",
            b.nested?.[k],
          ),
        )
        .join("");
      return b.type === "ul"
        ? `<ul class="${listClass}">${lis}</ul>`
        : `<ol class="${listClass}"${b.start !== 1 ? ` start="${b.start}"` : ""}>${lis}</ol>`;
    })
    .join("\n");
}

/** A `<PageChain>`: its title, then every item of every list in it as one
 *  ordered list, each item as written (a page link). The reader paints the
 *  path over it (`wiki-page-chain.ts`). A body with no list renders as
 *  written under the title; lint `page-chain` reports it. */
function pageChainHtml(attrs: Record<string, string>, rawChildren: Block[], children: string): string {
  const title = attrs.title?.trim() ? `<div class="${PC_TITLE_CLASS}">${escapeHtml(attrs.title.trim())}</div>` : "";
  const lists = rawChildren.filter((b): b is Extract<Block, { type: "ul" | "ol" }> => b.type === "ul" || b.type === "ol");
  if (lists.length === 0) return `<section class="${PC_CLASS}">${title}${children}</section>`;
  const items = lists
    .flatMap((b) => b.items.map((text, k) => `<li class="${PC_ITEM_CLASS}">${itemHtml(text)}${(b.nested?.[k] ?? []).map(listChildHtml).join("")}</li>`))
    .join("");
  const other = rawChildren.filter((b) => b.type !== "ul" && b.type !== "ol" && !isBlankTextBlock(b));
  return `<section class="${PC_CLASS}">${title}<ol class="${PC_LIST_CLASS}">${items}</ol>${other.length ? renderBlocks(other, webRenderer) : ""}</section>`;
}

/** One `Timeline` item: a dated one sits on the rail with its date, as
 *  written, for a marker; an undated one has no marker. */
function timelineItemHtml(text: string, nested: string, value: string): string {
  const t = parseTimelineItem(text);
  if (!t.date) return `<li class="gtl-item gtl-undated"${value}>${itemHtml(t.text)}${nested}</li>`;
  return (
    `<li class="gtl-item gtl-dated"${value}><span class="gtl-date">${escapeHtml(t.date)}</span>` +
    `<span class="gtl-text">${itemHtml(t.text)}</span>${nested}</li>`
  );
}

/** One `DecisionLog` item: the id as a chip linking its own anchor (made
 *  unique by `uniqueLogAnchors`), dimmed when struck or superseded. An item
 *  with no id is a plain item. The id link must follow the `<li>` directly:
 *  `LOG_ITEM_RE` reads it there. */
function logItemHtml(text: string, nested: string, value: string, children: readonly ListChild[] | undefined): string {
  const p = parseLogItem(text);
  const dim = p.dim ? " dl-dim" : "";
  // D20: the item's date — from its text and the lines under it (D49) — rides
  // on the `<li>` of an item with no id and on `.dl-text` otherwise, where the
  // anchor passes' `<li …><a class="dl-id">` reading cannot see it.
  const dated = itemDateAttr(`${p.text}\n${listChildrenText(children)}`);
  if (!p.id) return `<li class="dl-item dl-noid${dim}"${value}${dated}>${itemHtml(p.text)}${nested}</li>`;
  const anchor = anchorSlug(p.id);
  // D41, reader only: a decision item carries `dl-decision`, and its trailing
  // «<who>, DD.MM (runde N).» becomes a date cell for the reader's compact row,
  // after the text in the DOM as on screen.
  const decision = currentReader && DECISION_ID_RE.test(p.id);
  const tail = decision ? decisionTail(p.text) : null;
  const when = tail ? `<span class="${DL_WHEN_CLASS}" ${READER_ONLY_ATTR}>${escapeHtml(decisionWhenLabel(tail.when))}</span>` : "";
  return (
    `<li class="dl-item${decision ? ` ${DL_DECISION_CLASS}` : ""}${dim}"${value} id="${anchor}"><a class="dl-id" href="#${anchor}">${escapeHtml(p.id)}</a>` +
    `<span class="dl-text"${currentReader ? ` ${DL_SEP_ATTR}="${escapeHtml(p.sep)}"` : ""}${dated}>${tail ? tail.html : logTextHtml(p.text, DECISION_ID_RE.test(p.id))}</span>${when}${nested}</li>`
  );
}

/** `html` with its white space removed, for the cut guard. */
const flatHtml = (html: string) => html.replace(/\s+/g, "");

/** The guard every DecisionLog cut is taken under (D6's split, D41's tail,
 *  the struck lead): the pieces render as the whole does, white space aside,
 *  so no cut can break emphasis, a component, a link or a fact mark. */
function rendersAs(pieces: readonly string[], wholeFlat: string): boolean {
  return flatHtml(probeItemHtml(pieces)) === wholeFlat;
}

/** The items rendered and joined for a guard to compare, never emitted: the
 *  lint observer is not told about tags a fragment reads (`withoutComponentTags`). */
function probeItemHtml(pieces: readonly string[]): string {
  return withoutComponentTags(() => pieces.map(itemHtml).join(""));
}

/** A decision item's text with its date tail in `span.dl-tail` (the reader
 *  hides it and shows the date cell instead); a `→ …` pointer after the tail stays
 *  in the rest. Null when the item has no tail, or when cutting it out would
 *  change the render. */
function decisionTail(text: string): { when: DecisionWhen; html: string } | null {
  const cut = decisionTailCut(text);
  if (!cut) return null;
  const { when, body, tail, pointer } = cut;
  const after = ` <span class="${DL_TAIL_CLASS}">${itemHtml(tail)}</span>${pointer ? ` ${itemHtml(pointer)}` : ""}`;
  const parts = decisionParts(body, true);
  if (parts) return { when, html: partsHtml(parts, after) };
  if (pointer) return { when, html: `<span class="dl-first">${itemHtml(body)}</span><span class="dl-rest">${after}</span>` };
  return { when, html: `${itemHtml(body)}${after}` };
}

/** Where {@link decisionTail} cuts: the item's body, its date tail and a
 *  `→ …` pointer after it. Null when there is no tail, or when cutting it out
 *  would change the render. */
function decisionTailCut(text: string): { when: DecisionWhen; body: string; tail: string; pointer: string } | null {
  const when = parseDecisionWhen(text);
  if (!when) return null;
  const body = text.slice(0, when.start).trimEnd();
  const tail = text.slice(when.start, when.end).trim();
  const pointer = text.slice(when.end).trim();
  if (!body || !rendersAs(pointer ? [body, tail, pointer] : [body, tail], flatHtml(probeItemHtml([text])))) return null;
  return { when, body, tail, pointer };
}

/** A DecisionLog item's text split after its first sentence (D6), or null.
 *  A split is taken only under the {@link rendersAs} guard; the next sentence
 *  end is tried instead. */
export function splitDecisionText(text: string): SentenceSplit | null {
  const whole = flatHtml(probeItemHtml([text]));
  return splitFirstSentence(text, (first, rest) => rendersAs([first, rest], whole));
}

/** An id-led item's text as the reader shows it: `first` is what the row shows;
 *  `lead` and `rest` fold away. On a decision (`strikeLead`), a first sentence
 *  that is one `~~strike~~` end to end is an overturned claim: it moves to
 *  `lead`, and the first sentence after it leads (fagavklaring's D9). A
 *  question keeps its struck question first (S3). */
interface DecisionParts {
  lead: string;
  first: string;
  rest: string;
}

function decisionParts(text: string, strikeLead: boolean): DecisionParts | null {
  const split = splitDecisionText(text);
  if (!split) return null;
  if (!strikeLead) return { lead: "", ...split };
  let lead = "";
  let cur: SentenceSplit = split;
  while (wholeStrike(cur.first.trim()) !== null && cur.rest.trim()) {
    lead += cur.first + cur.rest.slice(0, cur.rest.length - cur.rest.trimStart().length);
    const next = cur.rest.trimStart();
    cur = splitDecisionText(next) ?? { first: next, rest: "" };
  }
  const parts = { lead, first: cur.first, rest: cur.rest };
  if (!lead) return parts;
  return rendersAs([lead, cur.first, cur.rest], flatHtml(probeItemHtml([text]))) ? parts : { lead: "", ...split };
}

/** The parts' spans: the lead and the rest are `dl-rest`, so the reader's
 *  «mer» opens both; `after` (the date tail) closes the rest. */
function partsHtml(p: DecisionParts, after: string): string {
  const lead = p.lead ? `<span class="dl-rest">${itemHtml(p.lead)}</span>` : "";
  const rest = p.rest || after ? `<span class="dl-rest">${p.rest ? itemHtml(p.rest) : ""}${after}</span>` : "";
  return `${lead}<span class="dl-first">${itemHtml(p.first)}</span>${rest}`;
}

/** The first sentence of a DecisionLog item as the reader shows it: the parts'
 *  first, else the whole item. The struck lead is skipped for a decision id
 *  only. */
export function decisionFirstSentence(text: string, id: string): string {
  return decisionParts(text, DECISION_ID_RE.test(id))?.first ?? text;
}

/** `html` without the two presentational spans a DecisionLog split adds
 *  (`dl-first`, `dl-rest`), their content kept: what the fact-check render
 *  guard compares, since a mark may move where an item splits (D6) without
 *  changing a word of the page. */
export function unwrapDecisionSplits(html: string): string {
  if (!html.includes('<span class="dl-first">')) return html;
  return spliceRanges(html, elementRanges(html, /<span class="dl-(?:first|rest)">/, "span"), true);
}

/** An id-led item's text: its first sentence and the rest in two spans when
 *  it holds more than one (D6), so the reader can show the first alone. */
function logTextHtml(text: string, strikeLead: boolean): string {
  const parts = decisionParts(text, strikeLead);
  return parts ? partsHtml(parts, "") : itemHtml(text);
}

/** A `<Tldr>` body: a `<More>` directly in it becomes its closed part (D10),
 *  labelled by the wiki's language; everything else renders as written. */
function tldrBodyHtml(rawChildren: Block[], children: string): string {
  if (!rawChildren.some(isMoreBlock)) return children;
  return rawChildren
    .map((b) =>
      isMoreBlock(b)
        ? `<details class="tldr-more"><summary>${escapeHtml(MORE_LABELS[currentLanguage])}</summary>` +
          `<div class="tldr-more-body">${renderBlocks(b.children, webRenderer)}</div></details>`
        : renderBlocks([b], webRenderer),
    )
    .join("\n");
}

/** A `<StatusRows>` body: each list a label column and a value column, one
 *  row per item; a value's ` · ` segments separated and their state phrases
 *  coloured (`markStatePhrases`). Other blocks render in place.
 *
 *  `tiles` (the reader's page render with `view="tiles"`): the same markup,
 *  plus `sr-tiles` on the section, the first segment wrapped in `sr-big` and
 *  the row's `tones=` tone as `sr-tone-<tone>`. CSS draws the tiles, so the
 *  row's text — what a peek copies and an Explain selection sends — is the
 *  rows view's. */
function statusRowsHtml(rawChildren: Block[], tiles: StatusTones | null): string {
  const body = rawChildren
    .map((b) => {
      if (b.type !== "ul" && b.type !== "ol") return renderBlocks([b], webRenderer);
      const rows = statusRows([b])
        .map((r, k) => {
          const value = statusSegments(r.value)
            .map((seg, i) => {
              const html = markStatePhrases(itemHtml(seg), currentLanguage);
              return tiles && i === 0 ? `<span class="sr-big">${html}</span>` : html;
            })
            .join(`<span class="sr-sep">${STATUS_SEPARATOR}</span>`);
          const under = (b.nested?.[k] ?? []).map(listChildHtml).join("");
          // A wikilinked label matches by the link's text, as lint check 11 reads it.
          const tone = tiles ? statusTileTone(tiles, r.label === null ? null : peekText(r.label)) : undefined;
          return (
            `<div class="sr-row${tone ? ` sr-tone-${tone}` : ""}"><span class="sr-label">${r.label === null ? "" : renderInline(r.label)}</span>` +
            `<span class="sr-value">${value}${under}</span></div>`
          );
        })
        .join("");
      return `<div class="sr-grid">${rows}</div>`;
    })
    .join("\n");
  return `<section class="status-rows${tiles ? " sr-tiles" : ""}">${body}</section>`;
}

/** A list nested under a `RunChecklist` step: labelled entries as rows, the
 *  unlabelled ones between them as an ordinary nested list. */
function runListHtml(list: ChecklistList): string {
  const nums = ordinals(list.start, list.rows.length, list.values);
  return runParts(list, nums)
    .map((p) =>
      p.kind === "list" ? checklistHtml(p.list.rows, p.list.ordered, p.list.start, p.list.values) : runEntryHtml(p.entry, p.row),
    )
    .join("");
}

/** A cell's visible text for the number-column reading. A parked sentinel
 *  that shows no source text (a live chip, either half of a key mark) reads
 *  as nothing, so neither changes whether a column holds numbers (the short
 *  note `1 (MEL-604246)` stays short). */
function cellText(html: string): string {
  return htmlText(html).replace(/\x00WIKIPAGELINK(\d+)\x00/g, (m, i: string) => (showsNothing(i) ? "" : m));
}

/** A parked wikilink sentinel with no text and no source: a live chip or a key mark's half. */
const showsNothing = (i: string) => currentLinkTexts?.[Number(i)] === "" && currentLinkSources?.[Number(i)] === "";
const silentSentinel = (placeholder: string) => {
  const m = /^\x00WIKIPAGELINK(\d+)\x00$/.exec(placeholder);
  return m !== null && showsNothing(m[1]!);
};

/** A pipe table on the reader: number columns (`num`, on the header too) and
 *  verdict cells (`v-good`/`v-warn`/`v-bad`, the glyph kept as hidden text;
 *  a traffic light adds `v-light` and keeps its glyph on screen). */
function readerTableHtml(headers: string[], rows: string[][]): string {
  const head = headers.map((h) => renderInlineWith(h, false));
  const body = rows.map((row) => row.map(renderInline));
  const nums = numberColumns(head.map(cellText), body.map((r) => r.map(cellText)));
  const thead = "<thead><tr>" + head.map((h, c) => `<th${nums.has(c) ? ' class="num"' : ""}>${h}</th>`).join("") + "</tr></thead>";
  const tbody = "<tbody>" + body.map((row) =>
    "<tr>" + row.map((cell, c) => {
      if (nums.has(c)) return `<td class="num">${numberCellHtml(cell)}</td>`;
      const v = verdictCell(cell);
      return v ? `<td class="v-${v.tone}${v.light ? " v-light" : ""}">${v.html}</td>` : `<td>${cell}</td>`;
    }).join("") + "</tr>"
  ).join("") + "</tbody>";
  return `<table>${thead}${tbody}</table>`;
}

/** In the reader's article a table stands in a box of its own, so that one
 *  wider than the text can slide there (`wiki-reading-styles.ts`).
 *  `display: block` on the table itself would do the same, but Safari has
 *  read such a table without its headers. */
function tableBox(table: string): string {
  return currentShapes ? `<div class="table-box">${table}</div>` : table;
}

/** A top-level list whose every item opens with a bold label (D3), on the
 *  reader: the label in one column, the text and anything under the item in
 *  the other. The label's `:`/`.` and the `:`/`—`/`–` after the bold stay in the
 *  text, hidden in flow with `font-size: 0` (`lg-c`), which keeps a
 *  selection reading `Label — text` as the source does; the spaces around
 *  them sit outside it only so the visible gap stays. `lg-v` is a span
 *  (a grid item, so a block box) because the ref links read the noun before
 *  an id back through inline elements only (`precedingText`). */
function labelGridHtml(items: LabelItem[], nest: ListNest): string {
  const lis = items.map((it, k) => {
    const punct = it.punct ? `<span class="lg-c">${escapeHtml(it.punct)}</span>` : "";
    const sep = hiddenSep(it.sep);
    const key = `<span class="lg-k"><strong>${renderInline(it.label)}${punct}</strong>${sep}</span>`;
    return `<li>${key}<span class="lg-v">${itemHtml(it.rest)}${checkSlot(nest, k)}${childrenHtml(nest.children[k])}</span></li>`;
  });
  return `<ul class="label-grid">${lis.join("")}</ul>`;
}

/** A separator after the bold (`: `, ` — `): its mark hidden, its spaces not
 *  (one space for any run). Only spaces, as after `**Label:**`: one space. */
function hiddenSep(sep: string): string {
  const m = /^(\s*)(\S+)(\s*)$/u.exec(sep);
  if (!m) return sep ? " " : "";
  return `${m[1] ? " " : ""}<span class="lg-c">${escapeHtml(m[2]!)}</span>${m[3] ? " " : ""}`;
}

/** A list's bold label as the text it shows, which the label grid's limit counts. A wikilink
 *  counts as its own text, unpadded; `links` are the texts, outside a render. */
export const gridLabelText = (label: string, links = currentLinkTexts): string => linksAs(links, htmlText(renderInline(label))).replace(/\s+/g, " ");

/** One labelled row. A command that is one code span renders as a one-line
 *  code block, so the reader's copy button reaches it; anything under the
 *  entry follows as written. (A fence cannot sit this deep; one directly under
 *  the step is an ordinary fence beside the rows.) */
function runEntryHtml(e: RunEntry, row: ChecklistRow): string {
  const code = e.kind === "command" ? commandCode(e.value) : null;
  const value = code !== null ? codeFenceHtml("", code) : itemHtml(e.value);
  const under = (row.children ?? [])
    .map((c) =>
      c.type === "code_block"
        ? codeFenceHtml(c.lang, c.code)
        : c.type === "paragraph"
          ? `<p>${itemHtml(c.text)}</p>`
          : checklistHtml(c.rows, c.ordered, c.start, c.values),
    )
    .join("");
  return (
    `<div class="rc-row rc-${e.kind}"><span class="rc-label">${escapeHtml(e.label)}</span>` +
    `<div class="rc-value">${value}${under}</div></div>`
  );
}

const webRenderer: BlockRenderer = {
  code_block(block) {
    return codeFenceHtml(block.lang, block.code);
  },
  hr: () => "<hr>",
  heading(block) {
    const tag = `h${Math.min(block.level + 1, 6)}`;
    // No before → after chip in a heading: its weight already bolds the new
    // value, and the reader's section bar and walkthrough read its text.
    return `<${tag}>${renderInlineWith(block.content, false)}</${tag}>`;
  },
  blockquote: (lines) => `<blockquote>${lines.map(renderInline).join("<br>")}</blockquote>`,
  ul: (items, nest) => {
    const grid = nest.depth === 0 && readerShapesOn()
      ? labelGridItems(
          items,
          (k) => (nest.children[k] ?? []).some((c) => c.kind === "list"),
          (label) => gridLabelText(label),
        )
      : null;
    if (grid) return labelGridHtml(grid, nest);
    return `<ul>${items.map((i, k) => `<li>${itemWithQuotesHtml(i)}${checkSlot(nest, k)}${childrenHtml(nest.children[k])}</li>`).join("")}</ul>`;
  },
  ol: (items, start, nest) =>
    `<ol${start !== 1 ? ` start="${start}"` : ""}>` +
    items.map((i, k) => `<li${liValue(nest.values, k)}>${itemWithQuotesHtml(i)}${checkSlot(nest, k)}${childrenHtml(nest.children[k])}</li>`).join("") +
    `</ol>`,
  table(headers, rows) {
    if (readerShapesOn()) return tableBox(readerTableHtml(headers, rows));
    const thead = "<thead><tr>" + headers.map((h) => `<th>${renderInline(h)}</th>`).join("") + "</tr></thead>";
    const tbody = "<tbody>" + rows.map((row) =>
      "<tr>" + row.map((cell) => `<td>${renderInline(cell)}</td>`).join("") + "</tr>"
    ).join("") + "</tbody>";
    return tableBox(`<table>${thead}${tbody}</table>`);
  },
  inComponent(name, render) {
    currentComponents.push(name);
    try {
      return render();
    } finally {
      currentComponents.pop();
    }
  },
  component(name, attrs, children, rawChildren) {
    switch (name) {
      case "Callout": {
        const tone = normalizeCalloutTone(attrs.tone);
        const resolved = parseResolvedDate(attrs.resolved);
        if (resolved) {
          // A closed issue: one good-tone row, "✓ <date> · <title>", with the
          // original body kept behind the fold so the history stays readable.
          // The author's tone is dropped — the row reports the outcome.
          const t = attrs.title?.trim();
          const titleHtml = t ? ` <span class="callout-resolved-sep">·</span> <span class="callout-resolved-title">${escapeHtml(t)}</span>` : "";
          return (
            `<details class="callout callout-good callout-resolved">` +
            `<summary class="callout-resolved-row"><span class="callout-resolved-mark">✓</span> ` +
            `<span class="callout-resolved-date">${resolved}</span>${titleHtml}</summary>` +
            `<div class="callout-body">${children}</div></details>`
          );
        }
        const calloutTitle = attrs.title?.trim();
        const title = calloutTitle
          ? `<strong class="callout-title">${escapeHtml(calloutTitle)}</strong>`
          : "";
        return `<div class="callout callout-${tone}">${title}<div class="callout-body">${children}</div></div>`;
      }
      case "Verdict": {
        const value = normalizeVerdictValue(attrs.value);
        // A body-less Verdict shows a fallback label the file does not hold:
        // `verdict-default` marks it for Discuss's context (DISCUSS_TEXT_SKIP).
        const label = children.trim();
        return label
          ? `<span class="verdict verdict-${value}">${label}</span>`
          : `<span class="verdict verdict-${value} verdict-default">${value === "yes" ? "Yes" : "No"}</span>`;
      }
      case "Pill": {
        const tone = normalizePillTone(attrs.tone);
        const cls = tone === "default" ? "pill" : `pill pill-${tone}`;
        return `<span class="${cls}">${children}</span>`;
      }
      case "Figure": {
        const caption = attrs.caption
          ? `<figcaption class="caption">${escapeHtml(attrs.caption)}</figcaption>`
          : "";
        return `<figure class="figure"><div class="figure-body">${children}</div>${caption}</figure>`;
      }
      case "FileRef":
        return `<code class="fileref">${children.trim() || escapeHtml(attrs.path ?? "")}</code>`;
      case "ComparisonTable":
        return `<div class="tablewrap">${children}</div>`;
      case "Meter": {
        const meter = parseMeterAttrs(attrs);
        if (!meter) return children; // missing/non-numeric value → label as plain text
        const pct = Math.round((meter.value / meter.max) * 100);
        const cls = meter.tone === "default" ? "meter" : `meter meter-${meter.tone}`;
        return (
          `<div class="${cls}">` +
          `<span class="meter-label">${children}</span>` +
          `<span class="meter-bar"><span class="meter-fill" style="width:${pct}%"></span></span>` +
          `<span class="meter-value">${meter.value}/${meter.max}</span>` +
          `</div>`
        );
      }
      case "Diff": {
        const fence = firstCodeBlock(rawChildren);
        if (!fence) return children; // no fenced diff → fall back to the rendered body
        const rows = fence.code
          .split("\n")
          .map((line) => {
            const content = escapeHtml(line);
            return `<div class="diff-line diff-${diffLineClass(line)}">${content || "&nbsp;"}</div>`;
          })
          .join("");
        return `<div class="diff">${rows}</div>`;
      }
      case "FileTree":
        // Wrap-only: the rendered fence (a <pre><code>) is the tree; CSS gives it
        // the monospace box + guide styling.
        return `<div class="filetree">${children}</div>`;
      case "Checklist": {
        const items = parseChecklist(rawChildren);
        if (items.length === 0) return children; // no task list → render body as-is
        return checklistHtml(items);
      }
      case "AnnotatedCode": {
        const fence = firstCodeBlock(rawChildren);
        if (!fence) return children; // no code fence → nothing to annotate; body as-is
        const lang = attrs.lang || fence.lang;
        const codeHtml = codeFenceHtml(lang, fence.code);
        const fileHeader = attrs.file
          ? `<div class="annotated-code-file">${escapeHtml(attrs.file)}</div>`
          : "";
        // Annotations are every non-fence body block (the paragraphs after it).
        const notes = rawChildren.filter((b) => b.type !== "code_block");
        const notesHtml = renderBlocks(notes, webRenderer);
        const notesBlock = notesHtml.trim()
          ? `<div class="annotated-code-notes">${notesHtml}</div>`
          : "";
        return (
          `<div class="annotated-code">${fileHeader}` +
          `<div class="annotated-code-panel">${codeHtml}</div>${notesBlock}</div>`
        );
      }
      case "CodeTabs": {
        const tabs = rawChildren.filter(isTab);
        if (tabs.length === 0) {
          // No recognized <Tab> children (e.g. nested past the depth cap) → a
          // visible fallback panel rather than raw escaped tags.
          return `<div class="code-tabs-fallback">${children}</div>`;
        }
        const bar = tabs
          .map((t, i) => {
            const label = t.attrs.label ? escapeHtml(t.attrs.label) : `Tab ${i + 1}`;
            return `<button class="code-tabs-tab${i === 0 ? " is-active" : ""}" type="button">${label}</button>`;
          })
          .join("");
        const panels = tabs
          .map((t, i) => {
            const body = renderBlocks(t.children, webRenderer);
            return `<div class="code-tabs-panel${i === 0 ? " is-active" : ""}">${body}</div>`;
          })
          .join("");
        return (
          `<div class="code-tabs">` +
          `<div class="code-tabs-bar" role="tablist">${bar}</div>` +
          `<div class="code-tabs-panels">${panels}</div></div>`
        );
      }
      case "Tab": {
        // A standalone <Tab> (outside CodeTabs) gets its own labeled panel.
        const label = attrs.label ? escapeHtml(attrs.label) : "Tab";
        return `<div class="code-tab-standalone"><div class="code-tab-label">${label}</div>${children}</div>`;
      }
      case "Fact": {
        // BLOCK form — a `<Fact>` owning its whole line, which the block parser
        // claims before `renderInline` ever sees it. `children` is already rendered
        // by the block parser, bare text or blocks, so the mark is a block-level wrapper here; the
        // common inline form is handled in `renderInline`.
        const { chip } = factMarkParts(attrs);
        const v = normalizeFactVerdict(attrs.v);
        const n = factClaimIndex(attrs.n);
        const nAttr = n === null ? "" : ` data-fact="${n}"`;
        if (!children.trim()) return chip;
        return `<div class="fc-mark fc-mark-block fc-mark-${v}"${nAttr}>${children}${chip}</div>`;
      }
      case "Embed": {
        // Server render emits NO iframe: `formatWebHtml` does not know which page
        // it is rendering, so it cannot resolve a relative `src`, and the chat's
        // `sanitizeHtml` has no `iframe` in its tag allowlist anyway. The reader's
        // `enhanceEmbeds` (wiki-embed.ts) resolves the data attributes against
        // the open page and swaps the fallback line for the sandboxed frame; every
        // other surface shows the line itself, which names the file.
        const e = parseEmbedAttrs(attrs);
        if (!e) {
          return `<figure class="embed embed-invalid"><p class="embed-fallback">Embedded page: invalid embed</p></figure>`;
        }
        return (
          `<figure class="embed" data-embed-src="${escapeHtml(e.src)}" data-embed-height="${e.height}" data-embed-title="${escapeHtml(e.title)}">` +
          `<p class="embed-fallback">Embedded page: <code>${escapeHtml(e.src)}</code></p></figure>`
        );
      }
      case "Fold": {
        const title = (attrs.title ?? "").trim();
        // Closed by default; `open="true"` is the one spelling that expands it.
        const openAttr = attrs.open === "true" ? " open" : "";
        // The teaser rides INSIDE <summary> so it shows while the fold is
        // closed; the duplicate-heading test below still compares the title alone.
        const teaser = (attrs.summary ?? "").trim();
        const teaserHtml = teaser ? `<span class="fold-summary">${escapeHtml(teaser)}</span>` : "";
        // An untitled fold's «Details» is the reader's word, not the file's:
        // its own class keeps it out of Discuss's context (`DISCUSS_TEXT_SKIP`).
        const label = title ? escapeHtml(title) : `<span class="fold-label-default">Details</span>`;
        // An authored anchor, last on the tag: `uniqueBlockAnchors` reads it there.
        const anchor = anchorSlug(attrs.id ?? "");
        const idAttr = anchor ? ` id="${anchor}"` : "";
        return (
          `<details class="${foldClass(title, attrs.for)}"${openAttr}${idAttr}>` +
          `<summary>${label}${teaserHtml}</summary>` +
          `<div class="fold-body">${foldBodyHtml(title, children, rawChildren)}</div>` +
          `</details>`
        );
      }
      case "Historic": {
        // Sections the page keeps as history. CSS dims the body; the stamp line
        // stays at full contrast so the reader sees WHY the body is dimmed.
        const since = (attrs.since ?? "").trim();
        const note = (attrs.note ?? "").trim();
        const stamp =
          `<div class="historic-stamp"><span class="historic-mark">↻</span>` +
          (since ? ` <span class="historic-since">${escapeHtml(since)}</span>` : "") +
          (note ? `${since ? " ·" : ""} <span class="historic-note">${escapeHtml(note)}</span>` : "") +
          `</div>`;
        return `<section class="historic">${stamp}<div class="historic-body">${children}</div></section>`;
      }
      case "NextMoves": {
        // Who has the next move: one card per `<Lane>` in a grid. A `blocked`
        // lane is a full-width, quieter strip below the cards: it is the one
        // lane nobody can act on, and taking it out of the grid keeps a
        // four-lane block from leaving one card alone on a row.
        // No lane ⇒ the body renders as plain markdown, with no grid.
        const lanes = nextMovesLanes(rawChildren, currentReader ? currentLanguage : undefined);
        // A block `laneCardsFor` spliced in has no lanes, only its «Avklart» row.
        if (lanes.length === 0) return currentLaneCards?.settled.has(rawChildren) ? compactNextMovesHtml(lanes, rawChildren) : children;
        // The wiki reader's compact «Oppfølging» block (D13, D14); chat keeps the grid.
        if (currentReader) return compactNextMovesHtml(lanes, rawChildren);
        // Anything in the block that is not a lane (an intro line) sits above the grid.
        const rest = rawChildren.filter(
          (b) => !(b.type === "component" && b.name === "Lane") && !isBlankTextBlock(b),
        );
        const intro = rest.length ? `<div class="nm-intro">${renderBlocks(rest, webRenderer)}</div>` : "";
        const cards = lanes.filter((l) => l.kind !== "blocked");
        const strips = lanes.filter((l) => l.kind === "blocked");
        const grid = cards.length
          ? `<div class="nm-grid ${laneColsClass(cards.length)}">${cards.map(laneHtml).join("")}</div>`
          : "";
        const stripHtml = strips.length ? `<div class="nm-strips">${strips.map(laneHtml).join("")}</div>` : "";
        return `<section class="next-moves">${intro}${grid}${stripHtml}</section>`;
      }
      case "Lane": {
        // A lane outside `<NextMoves>` renders plain: its label line, then its body.
        const lane = laneFromAttrs(attrs, rawChildren, currentReader ? currentLanguage : undefined);
        if (!currentReader) return `<p><strong>${laneLeadText(lane, escapeHtml, escapeHtml)}</strong></p>${children}`;
        // On the reader, text the source does not hold is reader-only, as in
        // the compact block: a label not written as who=, a normalised since.
        const label = lane.label === lane.who ? escapeHtml(lane.label) : `<span ${READER_ONLY_ATTR}>${escapeHtml(lane.label)}</span>`;
        const since = lane.since ?? lane.sinceRaw;
        const sinceHtml = !since
          ? ""
          : lane.since && lane.since !== attrs.since?.trim()
            ? `<span ${READER_ONLY_ATTR}> — since ${escapeHtml(since)}</span>`
            : ` — since ${escapeHtml(since)}`;
        // `lane-plain-head`: who= and since= are attributes, not text the
        // page holds (DISCUSS_TEXT_SKIP).
        return `<p class="lane-plain-head"><strong>${label}${sinceHtml}</strong></p>${children}`;
      }
      case "Query": {
        // One card per query: header (id, question, answer, run date, uses),
        // the reading, the result table, the SQL behind a closed disclosure.
        const q = parseQueryAttrs(attrs);
        // Made unique across the page by `uniqueAnchors`, after rendering. Read
        // with a parked wikilink as its text, never the sentinel (F57).
        const anchor = idAnchor(q.id, currentLinkTexts);
        const { sql, body } = splitQuerySql(rawChildren, q.sql !== "");
        const idHtml = !q.id
          ? ""
          : anchor
            ? `<a class="query-id" href="#${anchor}">${escapeHtml(q.id)}</a>`
            : `<span class="query-id">${escapeHtml(q.id)}</span>`;
        // `id` is required: a card without one still renders, and says so.
        const noId = q.id ? "" : `<p class="query-warning">Query without id</p>`;
        const question = q.question ? `<span class="query-question">${renderInline(q.question)}</span>` : "";
        const answer = q.answer ? `<div class="query-answer">${renderInline(q.answer)}</div>` : "";
        const uses = q.uses.map((u) => `<span class="query-use">${escapeHtml(u)}</span>`).join("");
        const meta =
          (q.run ? `<span class="query-run">run ${escapeHtml(q.run)}</span>` : "") +
          (uses ? `<span class="query-uses">uses ${uses}</span>` : "");
        const head =
          `<div class="query-head"${itemDateAttr(q.run)}>${noId}<div class="query-title">${idHtml}${question}</div>${answer}` +
          `${meta ? `<div class="query-meta">${meta}</div>` : ""}</div>`;
        const bodyHtml = body.some((b) => !isBlankTextBlock(b))
          ? `<div class="query-body">${renderBlocks(body, webRenderer)}</div>`
          : "";
        const result = q.csv ? queryResultHtml(q.csv) : "";
        return (
          `<section class="query"${anchor ? ` id="${anchor}"` : ""}>` +
          `${head}${bodyHtml}${result}${querySqlHtml(q.sql, sql)}</section>`
        );
      }
      case "CaseBoard": {
        // Self-closing in the authoring rule; a body, if written, follows the board.
        const board = caseBoardHtml((attrs.src ?? "").trim(), attrs.labels, readCaseBoardView(attrs.view).value, attrs);
        return rawChildren.some((b) => !isBlankTextBlock(b)) ? `${board}${children}` : board;
      }
      case "DeltaTable":
        return deltaBlockHtml(attrs, rawChildren);
      case "Tldr": {
        // The page's lead box, where the author put it.
        const label = attrs.label?.trim() || "TL;DR";
        return `<section class="tldr"><div class="tldr-label">${escapeHtml(label)}</div><div class="tldr-body">${tldrBodyHtml(rawChildren, children)}</div></section>`;
      }
      case "More":
        // Only a `<Tldr>` gives it a closed part; anywhere else its body
        // renders in place.
        return children;
      case "Chart":
        return chartBlockHtml(attrs, rawChildren, children);
      case "SystemMap":
        return systemMapBlockHtml(attrs, rawChildren, children);
      case "Story":
        return storyBlockHtml(attrs, rawChildren, children);
      case "TryRule":
        return tryRuleBlockHtml(attrs, rawChildren, children);
      case "Diagram":
        return diagramBlockHtml(attrs);
      case "Steps":
        return stepsBlockHtml(attrs, rawChildren, children);
      case "RuleTree":
        return ruleTreeBlockHtml(attrs, rawChildren, children);
      case "PageChain":
        return pageChainHtml(attrs, rawChildren, children);
      case "Glossary":
        // The list as written. The reader's page render wraps it so the term
        // marks (`glossary-view.ts`) leave the list itself alone.
        return currentViews ? `<div class="glossary">${children}</div>` : children;
      case "StatusRows":
        // Tiles on the reader's page render only; every other surface prints rows.
        return statusRowsHtml(
          rawChildren,
          currentViews && readStatusRowsView(attrs.view).value === "tiles" ? parseStatusTones(attrs.tones) : null,
        );
      case "Timeline":
        // `gtl-`, not `timeline`/`tl-`: chat's inspector styles those unscoped.
        return `<section class="gtl">${wrappedListsHtml(rawChildren, "gtl-list", timelineItemHtml)}</section>`;
      case "DecisionLog":
        return `<section class="decision-log">${wrappedListsHtml(rawChildren, "dl-list", logItemHtml)}</section>`;
      case "RunChecklist": {
        // A Checklist whose steps carry Command / Expect / Stop-if rows. Every
        // direct-child list is a step list; other blocks render in place.
        const parts = runChecklistBody(rawChildren);
        if (!parts.some((p) => p.kind === "steps")) return children;
        // `id="alpha"` prefixes each step anchor (`alpha-r11`); without it, `r11`.
        const scope = anchorSlug(attrs.id ?? "");
        const prefix = scope ? `${scope}-` : "";
        const body = parts
          .map((p) =>
            p.kind === "steps"
              ? checklistHtml(p.list.rows, p.list.ordered, p.list.start, p.list.values, runListHtml, true, prefix)
              : renderBlocks([p.block], webRenderer),
          )
          .join("\n");
        return (
          `<section class="run-checklist"><div class="rc-head"><span class="rc-count">${runStepLine(runChecklistSteps(rawChildren))}</span></div>` +
          `${body}</section>`
        );
      }
      case "FactCheck": {
        // Collapsed by DEFAULT — the per-claim evidence is reachable from the
        // chips in the prose, so the appendix that used to add 74 lines to the
        // page now adds one summary line. `open` is deliberately not set.
        return (
          `<details class="fc-block">` +
          `<summary class="fc-strip">${factCheckSummary(attrs)}</summary>` +
          `<div class="fc-block-body">${factCheckSections(rawChildren)}</div>` +
          `</details>`
        );
      }
      case "Question": {
        // A card a waiting lane holds (D13) leaves a one-line link here, so the
        // page never holds two composers for one question.
        const id = parseQuestionAttrs(attrs).id;
        if (id !== null && currentLaneCards?.moved.has(id)) {
          // `planMovedStubs` visits every component, so a miss renders nothing.
          const stub = currentLaneCards.stubs.get(attrs) ?? null;
          if (stub === null) return "";
          return `<p class="q-moved" ${READER_ONLY_ATTR}><a class="q-moved-link" href="#${stub.anchor}">${escapeHtml(laneWords(currentLanguage).movedLink(stub.ids, stub.arrow))}</a></p>`;
        }
        return questionCardHtml(attrs, questionBodyHtml({ attrs, children: rawChildren }, children));
      }
      case "Check":
        // Off its step's line it names no step (lint `check-placement`): a
        // self-closing tag prints nothing, a paired one its body alone.
        return children;
      default: {
        const _exhaustive: never = name;
        return _exhaustive;
      }
    }
  },
  inlineComponent(name, attrs, text) {
    switch (name) {
      case "Verdict": {
        const value = normalizeVerdictValue(attrs.value);
        if (!text.trim()) return `<span class="verdict verdict-${value} verdict-default">${value === "yes" ? "Yes" : "No"}</span>`;
        return `<span class="verdict verdict-${value}">${escapeHtml(text.trim())}</span>`;
      }
      case "Pill": {
        const tone = normalizePillTone(attrs.tone);
        const cls = tone === "default" ? "pill" : `pill pill-${tone}`;
        return `<span class="${cls}">${escapeHtml(text.trim())}</span>`;
      }
      case "Fact": {
        // Reachable only via a direct call — `renderInline` intercepts `Fact`
        // before delegating here, because its wrapped body is PROSE that must keep
        // running through the inline pipeline. Escaping the body (what every other
        // inline component correctly does with its plain label) would render
        // `**1.32 kg**` as literal asterisks. Chip-only is the safe answer here.
        return factMarkParts(attrs).chip;
      }
      case "Check":
        // Reachable only via a direct call: `renderInline` leaves a paired
        // tag's body in the stream, as prose. A step's trailing tag never gets
        // here: `renderList` takes it off and `itemHtml` draws it.
        return escapeHtml(text);
      default: {
        const _exhaustive: never = name;
        return _exhaustive;
      }
    }
  },
  text: (lines) => lines.map(renderInline).join("\n"),
};

function renderInline(text: string): string {
  return renderInlineWith(text, true);
}

/** A parked placeholder (code span, inline component) inside a link's URL. */
const PARKED_IN_URL_RE = /\x00[A-Z]+\d+\x01/;

/** `renderInline`; `chips` false keeps the before → after chips out (a
 *  heading, a fold's duplicate heading, a table header). They are drawn
 *  only where the reader shapes apply. */
function renderInlineWith(text: string, chips: boolean): string {
  const ph = new Placeholders();

  // Inline code FIRST — protect its content from further markdown processing.
  // Parking code before the component scan is what keeps a component tag inside
  // backticks (`` `<Verdict …>x</Verdict>` ``) literal: the parked sentinel
  // contains no `<`, so the scan below never sees the tag and it stays code.
  // Backtick runs pair by CommonMark's exact-N rule (the grammar the fact-check
  // strip uses), so `` `` `<Fact>` `` `` is one span, not two plus a live tag.
  let result = "";
  let cursor = 0;
  for (const r of lineCodeSpanRanges(text)) {
    result += text.slice(cursor, r.start) + ph.add("INLINE", `<code>${escapeHtml(codeSpanContent(text, r))}</code>`);
    cursor = r.end;
  }
  result += text.slice(cursor);

  // Inline components (Verdict, Pill) on the code-shielded text. Their generated
  // HTML must be parked BEFORE the escapeHtml pass below — otherwise the escape
  // would turn the chip markup into visible text. The inner text is escaped
  // inside inlineComponent, so the parked value is safe. A component whose label
  // contained backticks now embeds an INLINE sentinel; the fixed-point restore
  // in Placeholders resolves that nesting.
  result = scanInlineComponents(result)
    .map((seg) => {
      if (seg.kind === "text") return seg.text;
      // `Fact` is the one inline component that wraps PROSE rather than a plain
      // label: only its generated tags are parked, and the body is left in the
      // stream so the bold/link/escape passes below still apply to it. Every other
      // inline component escapes its own label inside `inlineComponent`.
      // A `<Check>` off its step's line names no step: a paired one's body
      // stays in the stream as prose, a self-closing one prints nothing.
      if (seg.name === "Check") return seg.text;
      if (seg.name === "Fact") {
        const { open, close, chip } = factMarkParts(seg.attrs);
        if (!seg.text) return ph.add("INLINECMP", chip);
        return (
          ph.add("INLINECMP", open) +
          seg.text +
          ph.add("INLINECMP", close) +
          ph.add("INLINECMP", chip)
        );
      }
      return ph.add("INLINECMP", webRenderer.inlineComponent(seg.name, seg.attrs, seg.text));
    })
    .join("");

  // Defensive: Claude occasionally outputs Slack-style angle-bracket links;
  // normalize them to markdown form before HTML-escaping (which would otherwise
  // turn the angle brackets into entities and hide the link).
  // Linear matchers for `<(https?:\/\/[^|>]+)\|([^>]+)>` and `<(https?:\/\/[^>]+)>`
  // (F30: the regexes rescanned the line from every unclosed opener).
  // A URL holding a parked code span or inline component stays as written:
  // the link pass below would refuse it and print `[url](url)` (F53).
  const angle = (m: string, url: string, label?: string) => (PARKED_IN_URL_RE.test(url) ? m : `[${label ?? url}](${url})`);
  result = replaceAnglePipeLinks(result, (m, url, label) => angle(m, url, label));
  result = replaceAngleLinks(result, (m, url) => angle(m, url));

  // Escape HTML entities — prevents raw HTML in Claude's response from being
  // interpreted as tags. Must happen before generated tags are emitted below.
  result = escapeHtml(result);

  // A slide's picture, before the links: the link pass would take its `[…](…)`.
  // Parked, so no later pass sees the tag. What stood here without it, `!name`
  // or the source of a slide with no name, stays in the page's text, unseen:
  // Discuss, Explain and the chat's panel match a page against its source by
  // its text.
  const slide = currentSlidePicture;
  if (slide) {
    const unseen = (tag: string, text: string) => `<${tag} class="page-slide-words" aria-hidden="true">${text}</${tag}>`;
    result = replaceImages(result, (m, name, address) => {
      const words = escapeHtml(oneLine(peekText(htmlText(withoutFactChrome(ph.restore(emphasisHtml(name)))))).trim());
      const img = slide(words || "Slide", address);
      if (img === null) return m;
      if (img) return ph.add("SLIDE", `<div class="page-slide">${img}${unseen("div", words ? `!${words}` : m)}</div>`);
      if (words) return ph.add("SLIDE", unseen("span", "!")) + name;
      return ph.add("SLIDE", `${unseen("span", m)}<span ${READER_ONLY_ATTR}>Slide</span>`);
    });
  }

  // Markdown links → <a>. Only http/https to prevent javascript: injection,
  // plus an in-page `#fragment` (no quote or space can reach the attribute:
  // the text is escaped above and the class below excludes whitespace).
  // The finished open tag is parked (F53): the emphasis, chip and line-ref
  // passes below never see the href, and a URL holding a parked code span or
  // inline component makes no link, so no tag is ever restored into it. (A
  // caller's own `\x00…\x00` sentinel there, a wikilink or a citation, goes
  // back as its source text through `restoreParkedSentinels`.)
  result = replaceMarkdownLinks(result, (m, label, url) => {
    const linkable = /^https?:\/\//.test(url) || /^#[^\s#]+$/.test(url);
    if (linkable && PARKED_IN_URL_RE.test(url)) return m;
    if (/^https?:\/\//.test(url)) {
      return `${ph.add("LINKOPEN", `<a href="${url}" target="_blank" rel="noopener">`)}${label}</a>`;
    }
    if (/^#[^\s#]+$/.test(url)) return `${ph.add("LINKOPEN", `<a href="${url}">`)}${label}</a>`;
    return label;
  });

  result = emphasisHtml(result);

  // Before → after chips, on the text between tags and parked sentinels, so
  // code, hrefs and inline components never take one.
  if (chips && readerShapesOn()) result = beforeAfterChipsHtml(result, silentSentinel);

  return ph.restore(result);
}

const emphasisHtml = (text: string): string =>
  text
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(?<!\w)\*([^*]+?)\*(?!\w)/g, "<em>$1</em>")
    .replace(/(?<!\w)_([^_]+?)_(?!\w)/g, "<em>$1</em>")
    .replace(/~~(.+?)~~/g, "<s>$1</s>");

const BLOCK_TAG = "(?:h[2-6]|blockquote|ul|ol|hr|table|thead|tbody|tr|pre|p)";
const NL_BEFORE_BLOCK = new RegExp(`\\n+(</?${BLOCK_TAG}[>\\s])`, "g");
const NL_AFTER_BLOCK = new RegExp(`(</${BLOCK_TAG}>|<hr>)\\n+`, "g");
const NL_BESIDE_HEADING = /\n+(?=<h[2-6]>)|(?<=<\/h[2-6]>)\n+/g;

/** Collapse excess blank lines, especially around block-level elements,
 *  outside rendered code: a fence's blank lines are its text (F54). */
export function collapseBlockSpacing(text: string, tightHeadings = false): string {
  const collapse = (s: string) => {
    const spaced = s.replace(/\n{3,}/g, "\n\n").replace(NL_BEFORE_BLOCK, "\n$1").replace(NL_AFTER_BLOCK, "$1\n");
    return tightHeadings ? spaced.replace(NL_BESIDE_HEADING, "") : spaced;
  };
  let out = "";
  let from = 0;
  for (const r of renderedCodeRegions(text)) {
    out += collapse(text.slice(from, r.start)) + text.slice(r.start, r.end);
    from = r.end;
  }
  return out + collapse(text.slice(from));
}
