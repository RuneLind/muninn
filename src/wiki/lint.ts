/**
 * Wiki linter — report-only hygiene checks over a knowledge wiki.
 *
 * Pure functions over a built `WikiIndex` (`store.ts`) plus per-file content
 * reads. Findings are TRANSIENT — recomputed on demand from the wiki tree; there
 * is no DB table and nothing is written back to the wiki. The `wiki-linter`
 * watcher (report-only) and the `/api/wiki/linter-findings` route both call
 * `lintWiki`.
 *
 * Fifty-six check keys, each finding `{ check, relPath, message, detail?, line?, severity?, fix? }`:
 *  1. broken-link    — [[wikilink]] / relative .md link that resolves to no page.
 *  2. orphan         — a page with no inbound links (reserved files discounted as
 *                      both subjects and sole-linkers).
 *  3. stale-updated  — a frontmatter page missing `updated:`, with an unparseable
 *                      `updated:` value, or with an `updated:`/`created:` stamped
 *                      implausibly far in the future (the stamp the reader's recency
 *                      sorts silently ignore — this is its only operator-visible signal).
 *  4. missing-sources — a synthesized `concept` page that cites no sources (no
 *                      `## Sources` heading AND no `sources:` frontmatter).
 *  5. index-truncation — a line carrying a DANGLING `[[` (see
 *                      `firstDanglingWikilinkOpen`, `store.ts`, which the
 *                      gardener's writer shares). Rationale + the measured
 *                      numbers: `src/watchers/CLAUDE.md`.
 *  6. nested-annotation — a `[[wikilink]]` whose TARGET carries component markup
 *                      (`[[<Fact n="4" v="ok">Page</Fact>]]`), i.e. a dead link.
 *                      The write side that must not produce it, and the whole
 *                      rule: `src/web/CLAUDE.md`; scheduling + the measured
 *                      numbers: `src/watchers/CLAUDE.md`.
 *  6b. unrendered-fact-mark — a page whose zone-aware `countFactWrappers` is
 *                      not the number of `fc-mark` elements `formatWebHtml`
 *                      renders, i.e. a mark shipping as literal markup (a
 *                      `<Fact>` across a table row's pipes, written before
 *                      `longestCellRange`). Report-only; rule: `src/web/CLAUDE.md`.
 *  7. stem-collision — two same-stem MARKDOWN pages, one of which the store
 *                      therefore DROPPED from the index (precedence `.md` > `.mdx`).
 *                      The continuous regression guard behind the apply path's
 *                      approve-time refusal; `checkStemCollisions` states what
 *                      counts as a stem and the three shapes deliberately excluded.
 *  8. same-work-no-link / series-unnamed / series-inconsistent — the SERIES
 *                      checks, and the only ones carrying a `fix` the gardener
 *                      turns into `wiki_proposals` rows. Rules, cuts and the
 *                      one-clustering split between 8.2 and 8.3: `lint-series.ts`.
 *  9. draft-lane-stale / loose-sql / case-table / long-page-no-fold —
 *                      report-page DRIFT, on LIVE report pages only (a live
 *                      `plan_status`, or none under `plans/`); report-only.
 *                      Rules and the scope: `lint-drift.ts`.
 * 10. question-block — a `<Question>` whose card cannot follow its DecisionLog
 *                      item: no `id`, an id no `<DecisionLog>` item carries,
 *                      an id two `<Question>` blocks share (the answer route
 *                      refuses it), an id two DecisionLog items carry (the
 *                      first decides), an item carrying a near-miss close
 *                      (D6 — `Closed 2026-10-08: B (D15)`, `Besvart 06.10`),
 *                      an open card its page seems to rule on (`unclosedCards`,
 *                      `src/format/question-unclosed.ts`),
 *                      or a `questions_to:` written as a block list, which
 *                      `parseFrontmatter` does not read. Rules:
 *                      `src/format/question.ts`.
 * 10b. question-no-lane / question-no-recommendation / question-no-card — the
 *                      card shape: an open `<Question>` no live waiting lane
 *                      holds (`cardsOutsideWaitingLanes`, the reader's own
 *                      D13 pre-pass), an open card decision triage shows
 *                      no recommendation for (`cardRecommendation`), and, on a `proposed` or
 *                      `in-flight` plan, an open `O`/`S` DecisionLog item
 *                      with no card. Rules: `checkCardShape`.
 * 11. decision-first-sentence / status-row-long — the top of a report page:
 *                      a DecisionLog item whose first sentence (what the
 *                      Overview lens shows) runs over 160 chars, and a
 *                      `<StatusRows>` row over 160 chars. Warnings, report-only.
 *                      Its status-tones / status-tile-long half: a `tones`
 *                      entry it cannot read, naming no row or naming a row
 *                      twice, `tones` outside `view="tiles"`, and in tile view
 *                      a row whose first ` · ` part is over 24 chars.
 *                      Its missing-tldr / tldr-no-more half (live report pages
 *                      and `.mdx` reference pages): no `<Tldr>` first under the
 *                      title, and (info) a `<Tldr>` with no `<More>`.
 *                      Rules: `lint-report-top.ts`.
 * 12. role-key     — a `<Lane role=>`, or a role entry in a `<Question to=>`
 *                      or `questions_to:`, that `.wiki-reader.json` `roleKeys`
 *                      does not list (D32). A `role=` is checked on every wiki;
 *                      a `to=`/`questions_to:` entry counts as a role entry
 *                      when it carries no `(IDENT)` and is written as a key
 *                      (lower-case, no spaces), and only on a wiki that
 *                      declares `roleKeys`, since elsewhere it is a name.
 * 13. case-board-labels — a `<CaseBoard labels=>` entry whose key is not a
 *                      case status (`hold`, `wait`, `wrong`, `none`, `ok`), or
 *                      that has no `key:label` shape (the board ignores it
 *                      and shows the status), and a key given twice (D42); and
 *                      a `view="limit"` board the reader cannot draw, or its
 *                      attributes on a board with another view.
 * 14. state-outside-home / state-not-owner / state-owns-unread — volatile
 *                      state (a PR's, a release's, a Jira issue's) written
 *                      outside its home on a live report page, a home stating
 *                      a key another page `owns:` (D10), and an `owns:` entry
 *                      that names no key. Off unless `.wiki-reader.json`
 *                      declares `statePhrases`. Rules: `lint-state.ts`.
 * 15. component-value / component-attr / check-placement / page-chain — on `.mdx` pages, a
 *                      component attribute the renderer falls back on (a value
 *                      its spec `parse` rejects, or a missing `required` one) or
 *                      drops (an attribute `COMPONENT_ATTRS` does not list, or an
 *                      earlier spelling of a repeated one); a `<Check>` that is
 *                      not a you step's trailing tag, or a `<Check` outside code
 *                      that reads as no tag; a `<PageChain>` body that is not
 *                      a list of page links. Not culled. Rules:
 *                      `lint-components.ts`. `scripts/wiki-check.ts` runs it with checks
 *                      5, 6, 6b, 10, 10b, 11, 12, 13, 16, 17 and 18 (`checkPageText`).
 * 16. ledger-row-state / chain-close-conflict / plan-no-ledger — what the decision views
 *                      cannot draw: a PR ledger row whose state no rule reads
 *                      (the strip shows `unknown`), and a decision's «Lukker
 *                      Sn» that the question's own close contradicts. Info,
 *                      report-only. Rules: `lint-decision-chain.ts`.
 *                      `plan-no-ledger`, in the same file: an in-flight,
 *                      blocked or shipped plan with two or more `prs:` and no
 *                      PR ledger table directly on the page.
 * 17. chart-table — on `.mdx` pages that are not culled, what a `<Chart>`
 *                      cannot draw from its table (a warning: the reader shows
 *                      the table instead) or draws with a note (info: a gap
 *                      cell that differs from target − value). Rules:
 *                      `lint-chart.ts`.
 * 18. rule-tree — on `.mdx` pages that are not culled, what a `<RuleTree>`
 *                      cannot read: no list (a warning: the reader shows the
 *                      block as written), an untoned or empty outcome, an
 *                      unreadable `outcomes=` entry, a case id on two leaves
 *                      unless each names a different year (a leaf names the
 *                      years of the deepest edge label on its path that names
 *                      any) (warnings), an `outcomes=` label that names no
 *                      outcome, an item that starts like a leaf (its `→` or
 *                      `->` opens it, after an optional lead) not read as
 *                      one, a case tail that reads as no ids (info). Rules:
 *                      `lint-rule-tree.ts`.
 * 19. glossary — on `.mdx` pages that are not culled, what a `<Glossary>`
 *                      cannot do: no term, or a term defined twice
 *                      (warnings); an item with no term (info). Rules:
 *                      `lint-glossary.ts`.
 * 20. text-diagram — outside `archive/` and `plans/`, on pages that are not
 *                      reserved or culled, a code fence with no
 *                      language (or `text`) whose lines draw a diagram: at
 *                      least 2 non-blank lines, a third of them holding an
 *                      arrow or box token. Info; suggests a mermaid kind.
 *                      Rules: `lint-text-diagram.ts`.
 * 21. diagram-svg — on `.mdx` pages that are not culled, what a `<Diagram>`
 *                      lacks: a diagram file that did not load or is not a
 *                      JSON object, a missing or unparsable HTML sibling,
 *                      parts the sanitizer drops, or classes the reader does
 *                      not style (warnings); a `<Steps src>`'s file and
 *                      picture likewise. Rules: `lint-diagram.ts`.
 * 22. steps-focus — on `.mdx` pages that are not culled, a `<Steps>` step
 *                      naming a focus id its diagram file does not define
 *                      (warning). Rules: `lint-steps.ts`.
 * 23. system-map / system-map-drift — on any page that is not culled,
 *                      what a `<SystemMap>` edge table cannot read (page text,
 *                      so `wiki-check` reports it), and, over the whole wiki,
 *                      a node name that resolves to no page plus drift
 *                      against the repos pages' link sections (`lintWiki`
 *                      only). Rules: `lint-system-map.ts`.
 * 24. status-line — on a living page, a status word after a `[[link]]` to a
 *                      plan whose `plan_status` says otherwise (info, D27:
 *                      no verdicts here, so a not-a-status hit never alerts).
 *                      Reads the target's status, so `lintWiki` only. Rules:
 *                      `stale.ts`.
 * 25. effort-unknown — a page whose `effort:` (work-map P6) fails
 *                      `EFFORT_ID_RE`, or names an id in neither `efforts` nor
 *                      `retired` of the wiki's `.work-map.json` (warning). Silent
 *                      on a wiki without a map; culled pages are not subjects.
 * 25b. effort-label — an `effort_label:` (effort-names P2) to look at
 *                      (warning): a second label on one effort (on the page
 *                      `effortHead` did not pick), a label on a page with no
 *                      valid `effort:`, and a label equal to another effort's
 *                      name in the map (plan D3: a moved head page).
 *                      Culled pages are subjects, as they count for the head.
 * 27. log-kind       — a `log.md` entry whose kind is outside
 *                      `.wiki-reader.json` `logKinds` (warning). Silent on a
 *                      wiki that declares none. Rules: `lint-log-kind.ts`.
 * 28. plan-not-folded — a `plans/` page with `plan_status: shipped`, a
 *                      `status_date` on or after `.wiki-reader.json`
 *                      `foldCheck.since`, and no `folded_into:` entry
 *                      (warning). Silent on a wiki that declares no cutoff.
 *                      Reads `status_date`, so `lintWiki` only. Rules:
 *                      `lint-fold.ts`.
 * 29–30. cross-page-id-unlinked / step-query-missing-case — `lint-cross-ref.ts`.
 * 31–32. cross-wiki-dead-path / sister-one-way — a path into another
 *                      registered wiki that names no page there, and a
 *                      `sister:` twin whose own `sister:` does not name the
 *                      page back (warnings). Silent without `deps.crossWiki`.
 *                      Rules: `lint-cross-wiki.ts`.
 * 33. story          — on any page that is not culled, why the reader shows a
 *                      `<Story>` as its two tables and not as a drawing
 *                      (warning). Rules: `lint-story.ts`.
 * 34. try-rule       — the same for a `<TryRule>`: why the reader shows the
 *                      rule and its examples and no picture (warning). Rules:
 *                      `lint-try-rule.ts`.
 * 35. question-visit — the same for the visit in a `<Question>` card: why the
 *                      reader shows its steps as a table, and wrong names under
 *                      `Needs` (warning). Rules: `lint-visit.ts`.
 *
 * The store's index builder silently drops unresolved link targets
 * (`store.ts:389-399`), so broken-link recomputes resolution here from the raw
 * page content rather than reading it off `index.outgoing`.
 */

import path from "node:path";
import type { WikiIndex, WikiPageMeta } from "./store.ts";
import {
  extractWikilinks,
  extractMarkdownLinks,
  firstDanglingWikilinkOpen,
  isMarkdownWikiPath,
  parseFrontmatter,
  normalizeRelPath,
  stripFrontmatter,
} from "./store.ts";
import {
  FUTURE_DATE_SKEW_MS,
  isImplausibleFutureDate,
} from "./core/wiki-filter.ts";
import {
  fencedLineMask,
  frontmatterEndLine,
  NESTED_MARKUP_RE,
  stripLineCodeSpans,
} from "./core/wiki-integrate.ts";
import { maskLineCodeSpans } from "../format/code-spans.ts";
import { parkLinksThenCodeSpans, stripLineCodeSpansKeepingLinks } from "./park-links.ts";
import { checkSeries, SERIES_LINT_CHECKS, type LintFix } from "./lint-series.ts";
import { checkDrift, driftContext, DRIFT_LINT_CHECKS } from "./lint-drift.ts";
import { checkReportTop, checkTldr, REPORT_TOP_LINT_CHECKS } from "./lint-report-top.ts";
import { checkOwnsEntries, checkState, isStateScopePage, STATE_LINT_CHECKS, stateOwners, type OwnerPage, type StatePage } from "./lint-state.ts";
import { checkComponents, checkPageChains, COMPONENT_LINT_CHECKS, type LoadedPageFiles } from "./lint-components.ts";
import { checkStatusLines, STALE_LINT_CHECKS } from "./stale.ts";
import { loadPageFiles } from "./page-files.ts";
import { checkDecisionChain, DECISION_CHAIN_LINT_CHECKS } from "./lint-decision-chain.ts";
import { CHART_LINT_CHECKS, checkCharts } from "./lint-chart.ts";
import { checkGenre, GENRE_LINT_CHECKS } from "./lint-genre.ts";
import { checkRuleTrees, RULE_TREE_LINT_CHECKS } from "./lint-rule-tree.ts";
import { checkGlossaries, GLOSSARY_LINT_CHECKS } from "./lint-glossary.ts";
import { checkTextDiagrams, TEXT_DIAGRAM_LINT_CHECKS } from "./lint-text-diagram.ts";
import { checkDiagrams, DIAGRAM_LINT_CHECKS } from "./lint-diagram.ts";
import { checkSteps, STEPS_LINT_CHECKS } from "./lint-steps.ts";
import { checkStories, STORY_LINT_CHECKS } from "./lint-story.ts";
import { checkTryRules, TRY_RULE_LINT_CHECKS } from "./lint-try-rule.ts";
import { checkVisits, VISIT_LINT_CHECKS } from "./lint-visit.ts";
import { checkSystemMapDrift, checkSystemMaps, SYSTEM_MAP_DRIFT_LINT_CHECKS, SYSTEM_MAP_LINT_CHECKS, type SystemMapPage } from "./lint-system-map.ts";
import { isReservedBasename } from "./frontmatter-lists.ts";
import { declaredEffortOf, effortHead, EFFORT_ID_RE, sameEffortName } from "./work-map/ids.ts";
import { checkLogKinds, LOG_KIND_LINT_CHECKS } from "./lint-log-kind.ts";
import { checkCrossRefs, CROSS_REF_LINT_CHECKS, queryCardText, scanXrefPage, type XrefPageScan } from "./lint-cross-ref.ts";
import { checkPlanFold, FOLD_LINT_CHECKS } from "./lint-fold.ts";
import { CROSS_WIKI_LINT_CHECKS, crossWikiLint, type CrossWikiLintDeps } from "./lint-cross-wiki.ts";
import { parseWorkMap } from "./work-map/schema.ts";
import { COMPONENT_OPEN_RE, componentBlocks, countFactWrappers, parseBlocks } from "../format/markdown-ast.ts";
import {
  closeNearMisses,
  itemReopened,
  parseQuestionAttrs,
  parseQuestionPage,
  parseQuestionsTo,
  decisionLogEntryLine,
  QUESTION_ID_RE,
  type DecisionLogEntry,
  type QuestionPage,
  type QuestionState,
} from "../format/question.ts";
import { unclosedCards, type UnclosedCard } from "../format/question-unclosed.ts";
import { cardRecommendation, triageQuestionPage } from "./card-recommendation.ts";
import { normalizeRoleKey } from "../format/lane-roles.ts";
import { CASE_STATUSES, CASEBOARD_NONE, caseBoardWarnings, parseCaseBoard, parseCaseLabels } from "../format/case-board.ts";
import { caseLimitAttrFault, readCaseLimit } from "../format/case-limit.ts";
import { readCaseBoardView } from "../format/component-spec.ts";
import { CASE_LIMIT_NO_SRC, lookupPageFile, pageFileFailureText, pageFileName } from "../format/query-block.ts";
import type { Block } from "../format/markdown-ast.ts";
import { cardsOutsideWaitingLanes, formatWebHtml, type LaneCardSite } from "../web/web-format.ts";

export const LINT_CHECKS = [
  "broken-link",
  "orphan",
  "stale-updated",
  "missing-sources",
  "index-truncation",
  "nested-annotation",
  "unrendered-fact-mark",
  "stem-collision",
  "question-block",
  "question-no-lane",
  "question-no-recommendation",
  "question-no-card",
  "role-key",
  "case-board-labels",
  "effort-unknown",
  "effort-label",
  ...SERIES_LINT_CHECKS,
  ...DRIFT_LINT_CHECKS,
  ...REPORT_TOP_LINT_CHECKS,
  ...STATE_LINT_CHECKS,
  ...COMPONENT_LINT_CHECKS,
  ...DECISION_CHAIN_LINT_CHECKS,
  ...CHART_LINT_CHECKS,
  ...RULE_TREE_LINT_CHECKS,
  ...GLOSSARY_LINT_CHECKS,
  ...TEXT_DIAGRAM_LINT_CHECKS,
  ...DIAGRAM_LINT_CHECKS,
  ...STEPS_LINT_CHECKS,
  ...SYSTEM_MAP_LINT_CHECKS,
  ...STORY_LINT_CHECKS,
  ...TRY_RULE_LINT_CHECKS,
  ...VISIT_LINT_CHECKS,
  ...SYSTEM_MAP_DRIFT_LINT_CHECKS,
  ...STALE_LINT_CHECKS,
  ...GENRE_LINT_CHECKS,
  ...LOG_KIND_LINT_CHECKS,
  ...FOLD_LINT_CHECKS,
  ...CROSS_REF_LINT_CHECKS,
  ...CROSS_WIKI_LINT_CHECKS,
] as const;
export type LintCheck = (typeof LINT_CHECKS)[number];

/** The checks that read a page's own text, its relPath and the reader
 *  config's `roleKeys` (checks 5, 6, 6b, 10, 10b, 11, 12, 13, 15, 16, 17, 18, 19, 20, 26, 33, 34 and 35),
 *  and for check 15 the data files the page names ({@link pageTextFiles}). Check
 *  11's Tldr half and check 10b's `question-no-card` read `plan_status`, which
 *  the index parses from the page's own frontmatter ({@link readPlanStatus}).
 *  `lintWiki` runs them per page
 *  through {@link checkPageText}, and `scripts/wiki-check.ts` runs the same
 *  function with no index. Not here: `stale-updated` and check 9 (drift):
 *  `stale-updated` and `draft-lane-stale` read the clock, and `checkDrift`
 *  runs `loose-sql`, `case-table` and `long-page-no-fold`, which do not, in the
 *  same pass. Nor `missing-sources`, which reads the type the reader config
 *  resolves, nor the checks that read the whole wiki. */
export const PAGE_TEXT_LINT_CHECKS = [
  "index-truncation",
  "nested-annotation",
  "unrendered-fact-mark",
  "question-block",
  "question-no-lane",
  "question-no-recommendation",
  "question-no-card",
  "decision-first-sentence",
  "status-row-long",
  "status-tones",
  "status-tile-long",
  "role-key",
  "case-board-labels",
  "missing-tldr",
  "tldr-no-more",
  ...COMPONENT_LINT_CHECKS,
  ...DECISION_CHAIN_LINT_CHECKS,
  ...CHART_LINT_CHECKS,
  ...RULE_TREE_LINT_CHECKS,
  ...GLOSSARY_LINT_CHECKS,
  ...TEXT_DIAGRAM_LINT_CHECKS,
  ...DIAGRAM_LINT_CHECKS,
  ...STEPS_LINT_CHECKS,
  ...SYSTEM_MAP_LINT_CHECKS,
  ...STORY_LINT_CHECKS,
  ...TRY_RULE_LINT_CHECKS,
  ...VISIT_LINT_CHECKS,
  ...GENRE_LINT_CHECKS,
] as const satisfies readonly LintCheck[];

/** What the page-text checks read of a page. */
type PageRef = Pick<WikiPageMeta, "relPath">;

/** What {@link checkPageText} reads of a page: its relPath, whether it is
 *  culled, and its validated `plan_status` and `followups` (check 26's scope). */
export type PageTextRef = PageRef & Pick<WikiPageMeta, "plan_status" | "followups"> & { culled?: boolean };

export interface LintFinding {
  check: LintCheck;
  /** Wiki-relative path of the page the finding is about. */
  relPath: string;
  message: string;
  /** Optional secondary context (e.g. link kind). */
  detail?: string;
  /** 1-based line the finding points at, where one is meaningful (check 9). */
  line?: number;
  /** `info` for a suggestion rather than a defect; absent means a warning.
   *  Check 9's `long-page-no-fold` and check 11's `tldr-no-more` set it. */
  severity?: "info";
  /**
   * The machine-readable remedy, on check 8's findings alone — which pages to
   * edit and the group id the resulting proposal rows share.
   *
   * A typed payload rather than something the proposal builder re-derives from
   * `detail`: that builder writes files, and a regex over a prose sentence is
   * not a contract. Absent on the seven hygiene checks, which propose nothing.
   */
  fix?: LintFix;
}

export interface LintReport {
  findings: LintFinding[];
  /** Count of findings per check key (every check key present, 0 when clean). */
  counts: Record<LintCheck, number>;
  generatedAt: number;
}

/**
 * Reserved wiki-infrastructure pages (`isReservedBasename`, `frontmatter-lists.ts`)
 * are never real content pages: skipped as orphan subjects, discounted as orphan
 * sole-linkers (an index-of-contents that links everything must not mask a page
 * that nothing else references), and skipped by the stale-updated +
 * missing-sources checks.
 */
const reservedBasename = isReservedBasename;

async function defaultReadFile(absPath: string): Promise<string | null> {
  try {
    return await Bun.file(absPath).text();
  } catch {
    return null;
  }
}

/** True when the content opens with a terminated `---` frontmatter fence. */
function hasFrontmatterFence(content: string): boolean {
  return content.startsWith("---") && content.indexOf("\n---", 3) !== -1;
}

/**
 * Strip fenced code blocks and inline code spans before link extraction —
 * LINTER PATH ONLY. A literal `[[wikilink]]` inside code is a meta-mention
 * (docs about wikilink syntax), not a link, so flagging it is pure noise. The
 * store's extractors deliberately don't do this (the graph tolerates the extra
 * edges); the linter must not report them as broken.
 *
 * Inline spans are read the way the reader reads them: every `[[…]]` on a line
 * is parked whole first (as `renderWikiHtml` does), then spans pair by the
 * exact-N rule (`lineCodeSpanRanges`), so `` ``[[Ghost]]`` `` is code. A link
 * whose label holds a backtick stays a link: masking spans before parking
 * dropped such links on 5 live pages.
 */
function stripCodeSpans(content: string): string {
  return content
    .replace(/```[\s\S]*?(?:```|$)/g, "")
    .split("\n")
    .map(stripLineCodeSpansKeepingLinks)
    .join("\n");
}

/** Broken [[wikilinks]] + relative .md links on one page, resolved against the index. */
function checkBrokenLinks(page: WikiPageMeta, rawContent: string, index: WikiIndex): LintFinding[] {
  const out: LintFinding[] = [];
  const content = stripCodeSpans(rawContent);

  // Wikilinks resolve by name/alias/path-form (index.resolve) — a self-link
  // ([[Own Name]]) resolves to the page itself and is therefore not broken.
  for (const target of extractWikilinks(content)) {
    if (!index.resolve(target)) {
      out.push({
        check: "broken-link",
        relPath: page.relPath,
        message: `Unresolved wikilink [[${target}]]`,
        detail: "wikilink",
      });
    }
  }

  // Relative markdown links resolve by path, relative to the linking page's dir
  // (mirrors the store's `resolveMarkdownTargets`). Targets that escape the wiki
  // root via `../` are external references, not broken wiki links — skip them.
  const dir = path.posix.dirname(page.relPath);
  for (const raw of extractMarkdownLinks(content)) {
    // `.html` explainer links are NOT held to the broken-link check. Real
    // explainers resolve in the store graph (giving them backlinks), but an
    // unresolved `.html` target must never be reported broken: a link to a
    // SHADOWED explainer (same-stem `.md` wins ⇒ the `.html` is dropped from the
    // index yet still exists on disk) would be a false positive. We err toward
    // zero false positives — the valuable signal is the backlink, not `.html`
    // dead-link detection — so the linter watcher sees no spurious jump.
    if (/\.html$/i.test(raw)) continue;
    const joined = path.posix.normalize(path.posix.join(dir, raw));
    if (joined === ".." || joined.startsWith("../")) continue;
    if (!index.resolveRelPath(joined)) {
      out.push({
        check: "broken-link",
        relPath: page.relPath,
        message: `Unresolved link (${raw})`,
        detail: "markdown",
      });
    }
  }

  return out;
}

/** How much of the offending line the finding quotes. */
const TRUNCATION_EXCERPT_MAX = 60;

/**
 * Blank the `[[` of an MDX/JSX expression opener so it is not read as a wikilink
 * opener, PRESERVING LENGTH (the caller's offsets index into this string).
 *
 * Deliberately as narrow as the false positive it answers: a `{` immediately
 * before the brackets, which is the array-of-arrays prop mimir house style writes
 * (`<ComparisonTable rows={[[…`). Anything wider starts excusing the debris this
 * check exists to find.
 */
function maskJsxArrayOpeners(line: string): string {
  return line.replace(/\{\[\[/g, "{  ");
}

/**
 * Lines carrying a `[[` that never closes on that line.
 *
 * This is the recurrence detector for the truncated index one-liner
 * (`indexOneLiner`, `src/gardener/wire.ts`): the write side now cuts at a safe
 * boundary, and this reports any line that still ends up in the broken shape —
 * a hand edit, another writer, or a regression. It matters beyond cosmetics
 * because a `\[\[([^\]]+)\]\]` scan without a `\n` exclusion matches across the
 * break and reports the swallowed page as uncatalogued (`src/watchers/CLAUDE.md`
 * owns the measurements).
 *
 * The predicate is the SHARED `firstDanglingWikilinkOpen` — the same function
 * `truncateOneLiner` backs its cut up to, so the writer and this detector cannot
 * disagree about what "unclosed" means. It reports the FIRST unclosed opener on
 * the line; a `lastIndexOf` spelling is silent on
 * `- [[A]] — earlier unclosed [[Frag and later [[Beta]] end`, whose LAST opener
 * closes while the middle one is exactly the debris that swallows the next line.
 *
 * Four exclusions, each a false positive:
 *  - **fenced blocks**, via the shared `fencedLineMask` (CommonMark rules — a
 *    hand-rolled `/^\s*(```|~~~)/` toggle is disarmed for the rest of the file by
 *    one prose line carrying an inline code span, and lets ``` and `~~~` close
 *    each other);
 *  - **YAML frontmatter**, whose values are strings, not markdown
 *    (`title: 'A [[weird'` is not a link);
 *  - **inline code spans**, stripped PER LINE (not via `stripCodeSpans`, whose
 *    fence removal joins the lines around a block and could balance a genuinely
 *    dangling `[[` against a later line's `]]`) with the run-length pairing rule;
 *  - **an MDX/JSX `{[[` opener**, and nothing wider.
 *
 * The excerpt is quoted from the RAW line — quoting the code-span-stripped text
 * produced a string that appears in no file, so the finding could not be grepped.
 */
function checkIndexTruncation(page: PageRef, rawContent: string): LintFinding[] {
  const out: LintFinding[] = [];
  const lines = rawContent.split("\n");
  const fenced = fencedLineMask(lines);
  for (let i = frontmatterEndLine(lines); i < lines.length; i++) {
    if (fenced[i]) continue;
    const raw = lines[i]!;
    if (firstDanglingWikilinkOpen(maskJsxArrayOpeners(stripLineCodeSpans(raw))) === -1) continue;
    // Anchor the quote on the RAW line's own unclosed opener where it has one; a
    // `[[` whose `]]` lived inside a stripped code span leaves none, so quote the
    // whole line rather than nothing.
    const rawOpen = firstDanglingWikilinkOpen(maskJsxArrayOpeners(raw));
    const excerpt = (rawOpen === -1 ? raw : raw.slice(rawOpen)).trim().slice(0, TRUNCATION_EXCERPT_MAX);
    out.push({
      check: "index-truncation",
      relPath: page.relPath,
      message: `Unclosed [[ on line ${i + 1} — a wikilink scan can run past the line end (${excerpt})`,
    });
  }
  return out;
}

/**
 * Lines where component markup sits INSIDE a wikilink's brackets.
 *
 * The recurrence detector for the fact-check annotation defect: a claim quote
 * resolving to text inside `[[Some Page]]` used to be wrapped where it sat, producing
 * `[[<Fact n="4" v="ok">Some Page</Fact>]]` — the target becomes markup, so the link
 * resolves to nothing and the chrome renders between the brackets. The write side and
 * its backstop are `factSpanForm`/`repairNestedFactWrappers` (`integrate-edits.ts`);
 * this is the third line of defence, over pages nobody wrote through those seams. The
 * whole rule, and why the shape is what it is: `src/web/CLAUDE.md`.
 *
 * The predicate is the SHARED {@link NESTED_MARKUP_RE} — the same constant the repair
 * reports its residual with, so the two cannot disagree about what the damage looks
 * like — and the exclusions are {@link checkIndexTruncation}'s, for the same reasons
 * and through the same shared helpers: fenced blocks, YAML frontmatter, inline code
 * spans, and the `{[[` MDX/JSX array opener (`rows={[[<Verdict …` is mimir house
 * style and reads as a wikilink carrying a capitalized tag). All of them matter
 * concretely: mimir's own plan for this fix quotes the broken shape in a ```markdown
 * fence and again in backticks, six times over.
 *
 * The excerpt is located in the MASKED line and quoted from the RAW one at that same
 * offset. Masking is same-length precisely so those two agree: `search`ing the raw
 * line found the BACKTICKED documentation occurrence on a mixed line, and an offset
 * into the code-span-STRIPPED line indexes a string that appears in no file.
 *
 * ⚠️ **The inline-code exclusion is a deliberate ASYMMETRY with the repair, not a
 * shared rule, and it under-reports.** `renderWikiHtml` substitutes wikilinks over
 * the RAW body before `formatWebHtml` sees a backtick, so a backticked
 * `` `[[<Fact …>P</Fact>]]` `` renders as a DEAD `wiki-link-missing` inside a
 * `<code>` — live damage (measured 2026-08-30), which
 * {@link repairNestedFactWrappers} therefore repairs and this check deliberately
 * does not report. A fenced example is genuinely inert (a fenced block renders as
 * code and the substitution is invisible inside one), so that exclusion is not the
 * same kind of thing. This one is acceptable because the write side can no longer
 * PRODUCE an inline-code nesting — `wikilinkSpansIn` scans the raw line now, so a
 * backticked link is expanded over like any other — and the backstop repairs the
 * client-echoed ones on the way to disk; a HAND-WRITTEN one is the residual. It is
 * kept because pages document this bug in quoted examples: measured 2026-08-30,
 * mimir's own plan for this fix carries four `[[<Fact` occurrences — two inside a
 * ```markdown fence, two in inline code spans — and a check that fires on its own
 * plan document is a check nobody reads. Full rule: `src/web/CLAUDE.md`.
 */
function checkNestedAnnotation(page: PageRef, rawContent: string): LintFinding[] {
  const out: LintFinding[] = [];
  const lines = rawContent.split("\n");
  const fenced = fencedLineMask(lines);
  for (let i = frontmatterEndLine(lines); i < lines.length; i++) {
    if (fenced[i]) continue;
    const raw = lines[i]!;
    const at = maskJsxArrayOpeners(maskLineCodeSpans(raw)).search(NESTED_MARKUP_RE);
    if (at === -1) continue;
    const excerpt = raw.slice(at).trim().slice(0, TRUNCATION_EXCERPT_MAX);
    out.push({
      check: "nested-annotation",
      relPath: page.relPath,
      message: `Markup inside a wikilink on line ${i + 1} — the link target is markup, so the link is dead (${excerpt})`,
    });
  }
  return out;
}

/** An `fc-mark` element in rendered HTML — the inline span and the `fc-mark-block` div alike. */
const RENDERED_FACT_MARK_RE = /class="fc-mark\b/g;

/**
 * A page whose `<Fact>` marks do not all render as marks: the strip's zone-aware
 * count against the `fc-mark` elements the reader's renderer emits for the body
 * (frontmatter excluded, as the reader renders it). A mismatch is a mark shipping
 * as literal markup — the shape #500 stopped the annotator writing across a table
 * row's pipes, which nothing on disk was checked for — or a zone the strip and the
 * renderer disagree about. Pages with no counted mark are skipped.
 */
function checkUnrenderedFactMarks(page: PageRef, rawContent: string): LintFinding[] {
  const counted = countFactWrappers(rawContent);
  if (counted === 0) return [];
  const lines = rawContent.split("\n");
  const body = lines.slice(frontmatterEndLine(lines)).join("\n");
  const rendered = (formatWebHtml(body).match(RENDERED_FACT_MARK_RE) ?? []).length;
  if (rendered === counted) return [];
  return [
    {
      check: "unrendered-fact-mark",
      relPath: page.relPath,
      message: `${counted} <Fact> marks on the page, but ${rendered} ${rendered === 1 ? "renders" : "render"} as marks — the rest show as literal markup or render outside what the strip can remove`,
    },
  ];
}

/** A `<Question>` open-tag line and the id its attributes carry. */
interface QuestionTagLine {
  /** 1-based. */
  line: number;
  /** Trimmed; null when absent or blank, as `parseQuestionAttrs` reads it. */
  id: string | null;
}

/** The parser's open-tag match (`COMPONENT_OPEN_RE`, on the trimmed line) when
 *  it names `<Question>` and is not self-closing. */
function questionOpen(line: string): RegExpMatchArray | null {
  const m = line.trim().match(COMPONENT_OPEN_RE);
  return m && m[1] === "Question" && m[3] !== "/" ? m : null;
}

/** A multi-line `<Question>` opened on line `i` has a matching `</Question>`
 *  line below it, counting nested opens the way `tryParseComponent` does.
 *  Fenced lines are code, not tags. */
function questionCloses(lines: readonly string[], fenced: readonly boolean[], i: number): boolean {
  let nesting = 1;
  for (let j = i + 1; j < lines.length; j++) {
    if (fenced[j]) continue;
    const t = lines[j]!.trim();
    if (t === "</Question>") {
      if (--nesting === 0) return true;
    } else {
      const open = questionOpen(t);
      if (open && !open[4]!.includes("</Question>")) nesting++;
    }
  }
  return false;
}

/**
 * Every line the component parser reads as a `<Question>` block's opening tag,
 * in source order — the order `parseQuestions` returns the blocks in. The test
 * is `tryParseComponent`'s own: the trimmed line is the parser's open-tag shape
 * (`COMPONENT_OPEN_RE`), not self-closing, and either closes on the same line
 * with nothing after the close or owns its line and is closed below. Lines in
 * the frontmatter or a fence are skipped. Like the parser, an indented tag or
 * one inside an HTML comment counts.
 */
export function questionTagLines(lines: readonly string[]): QuestionTagLine[] {
  const fenced = fencedLineMask(lines);
  const out: QuestionTagLine[] = [];
  for (let i = frontmatterEndLine(lines); i < lines.length; i++) {
    if (fenced[i]) continue;
    const m = questionOpen(lines[i]!);
    if (!m) continue;
    const rest = m[4]!;
    const inline = rest.indexOf("</Question>");
    const block =
      inline !== -1
        ? rest.slice(inline + "</Question>".length).trim() === ""
        : rest.trim() === "" && questionCloses(lines, fenced, i);
    if (!block) continue;
    const id = (/(?:^|\s)id="([^"]*)"/.exec(m[2]!)?.[1] ?? "").trim();
    out.push({ line: i + 1, id: id === "" ? null : id });
  }
  return out;
}

/**
 * The line of each `<Question>` block: the Nth block carrying an id is on the
 * Nth tag line carrying it, when the two counts for that id agree, and gets no
 * line when they do not (a tag the parser does not read as a block, nested
 * past its depth limit, say). On a page where every tag is a block this is
 * plain source order; a stray tag costs only the blocks sharing its id.
 */
export function questionLines(questions: readonly { id: string | null }[], tags: readonly QuestionTagLine[]): (number | undefined)[] {
  const tagsById = new Map<string | null, number[]>();
  for (const t of tags) tagsById.set(t.id, [...(tagsById.get(t.id) ?? []), t.line]);
  const blocksById = new Map<string | null, number>();
  for (const q of questions) blocksById.set(q.id, (blocksById.get(q.id) ?? 0) + 1);
  const seen = new Map<string | null, number>();
  return questions.map((q) => {
    const n = seen.get(q.id) ?? 0;
    seen.set(q.id, n + 1);
    const lines = tagsById.get(q.id) ?? [];
    return lines.length === blocksById.get(q.id) ? lines[n] : undefined;
  });
}

/** A DecisionLog item's own text as a lint message quotes it: one line, at
 *  most 40 characters. */
const quoteItem = (text: string): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return JSON.stringify(flat.length > 40 ? `${flat.slice(0, 39)}…` : flat);
};

/** What a near-miss finding says the card shows, from the state the renderer
 *  computed — the warning stands in every state (D6), the consequence differs.
 *  An open card says why it is open: reopened, or never canonically closed. */
function nearMissConsequence(id: string, quoted: string, state: QuestionState | undefined, text: string): string {
  if (state?.kind === "decided") {
    return `DecisionLog item ${id} says ${quoted} outside its canonical close; the card shows Decided → ${state.decision}`;
  }
  if (state?.kind === "closed") {
    return `DecisionLog item ${id} says ${quoted} but has no canonical close naming a decision this page defines, so its card shows Closed without a decision`;
  }
  if (itemReopened(text)) {
    return `DecisionLog item ${id} says ${quoted} outside its canonical phrases; its last canonical phrase reopens it (Reopened <date>.), so its card stays open`;
  }
  return `DecisionLog item ${id} says ${quoted} but no canonical close (Closed <date> (Dn).), so its card stays open`;
}

/** What to write for a card whose page seems to hold its ruling; a reading of
 *  prose, so the message says what to do if it is wrong. */
function unclosedCardMessage(card: UnclosedCard): string {
  if (card.decision === null) {
    return `DecisionLog item ${card.id} says "${card.word}" but its card stays open and no decision's first sentence names ${card.id} as ruled. If this is a ruling, write Closed <date> (Dn). in item ${card.id}, naming the decision that records it or one you add; if it is not, leave the card open`;
  }
  const decision =
    card.namedBy === card.decision ? `Decision ${card.decision}` : `Decision ${card.namedBy}, superseded by ${card.decision},`;
  return `${decision} reads as ruling on ${card.id} but its card stays open. If it does, write Closed <date> (${card.decision}). in item ${card.id}; if that reading is wrong, leave the card open`;
}

/**
 * Check 10 — a `<Question>` whose answer card cannot follow its DecisionLog
 * item. Reads the page through the one parse the renderer runs
 * (`parseQuestionPage`), so the finding and the card agree. A page that never
 * spells `<Question` is skipped before any parse.
 */
function checkQuestions(page: PageRef, rawContent: string): LintFinding[] {
  if (!rawContent.includes("<Question")) return [];
  const parsed = parseQuestionPage(parseBlocks(stripFrontmatter(rawContent)));
  const { questions, entries, states } = parsed;
  if (questions.length === 0) return [];
  const lines = rawContent.split("\n");
  const findings: LintFinding[] = [];
  const push = (message: string, line?: number) =>
    findings.push({ check: "question-block", relPath: page.relPath, message, ...(line ? { line } : {}) });

  // `parseFrontmatter` reads an inline list only; a block list parses to
  // nothing and every card silently loses who it is for.
  const fmEnd = frontmatterEndLine(lines);
  for (let i = 1; i < fmEnd - 1; i++) {
    if (/^questions_to\s*:\s*$/.test(lines[i]!)) {
      push(
        'frontmatter questions_to: is not an inline list, so no card names who it is for; write it as questions_to: ["Name (IDENT)", "Name"]',
        i + 1,
      );
    }
  }

  const blockLines = questionLines(questions, questionTagLines(lines));
  const lineOf = (k: number) => blockLines[k];
  const unclosed = new Map(unclosedCards(parsed).map((c) => [c.id, c]));
  const seen = new Set<string>();
  questions.forEach((q, k) => {
    const line = lineOf(k);
    if (q.id === null) {
      push("a <Question> has no id, so its card cannot name a DecisionLog item", line);
      return;
    }
    if (seen.has(q.id)) return;
    seen.add(q.id);
    if (q.duplicate) {
      const n = questions.filter((o) => o.id === q.id).length;
      push(`${n} <Question> blocks use id ${q.id}; an answer to that id is refused`, line);
    }
    const items = entries.filter((e) => e.id === q.id);
    const item = items[0];
    if (!item) {
      push(`<Question id="${q.id}"> has no item in the page's <DecisionLog>, so its card can never close`, line);
      return;
    }
    if (items.length > 1) {
      push(
        `DecisionLog has ${items.length} items for ${q.id} (${items.map((e) => quoteItem(e.itemText)).join(", ")}) — the first decides the card; the others are ignored`,
        line,
      );
    }
    const words = closeNearMisses(item.text);
    if (words.length > 0) {
      const quoted = [...new Set(words)].map((w) => `"${w}"`).join(", ");
      push(nearMissConsequence(q.id, quoted, states.get(q.id), item.text), line);
    }
    const card = unclosed.get(q.id);
    if (card && !words.some((w) => w === "Answered" || w === "Besvart")) push(unclosedCardMessage(card), line);
  });
  return findings;
}

/** The page body as the reader parses it for D13: frontmatter dropped and
 *  every `[[…]]` parked as the reader's sentinel (`renderWikiHtml`), so an id
 *  or a close written inside a link names nothing, as on the drawn page. */
export function readerQuestionBody(rawContent: string): { text: string; links: string[] } {
  return parkLinksThenCodeSpans(stripFrontmatter(rawContent), (i) => `\x00WIKIPAGELINK${i}\x00`, null);
}

/** {@link cardsNoLaneTakes} over a parse already made. */
function laneSites(blocks: Block[], parsed: QuestionPage): LaneCardSite[] {
  return cardsOutsideWaitingLanes(blocks, { states: parsed.states, duplicates: duplicateIds(parsed) });
}

const duplicateIds = (parsed: QuestionPage): Set<string> =>
  new Set(parsed.questions.filter((q) => q.duplicate && q.id !== null).map((q) => q.id!));

/**
 * The open `<Question>` cards the reader draws outside every live waiting
 * lane, in source order: `cardsOutsideWaitingLanes` (`web-format.ts`), the
 * function the reader's own pre-pass calls, over the page as the reader parses
 * it. Check 10b's `question-no-lane`; its parity test holds it to the HTML.
 */
export function cardsNoLaneTakes(rawContent: string): LaneCardSite[] {
  if (!rawContent.includes("<Question")) return [];
  const blocks = parseBlocks(readerQuestionBody(rawContent).text);
  return laneSites(blocks, parseQuestionPage(blocks));
}

/** The plan statuses whose open questions should each have a card. */
const CARD_PLAN_STATUSES: ReadonlySet<string> = new Set(["proposed", "in-flight"]);

/**
 * Check 10b — the card shape: an open `<Question>` no live waiting lane holds
 * (`question-no-lane`, the reader's own D13 pre-pass), an open card decision
 * triage shows no recommendation for (`question-no-recommendation`,
 * `cardRecommendation` over triage's unparked parse), and, on a `proposed` or
 * `in-flight` plan, an open `O`/`S` DecisionLog item with no card of its id
 * (`question-no-card`, its line the one the parser read the entry from). "Open"
 * is the state the card and check 10 read (`parseQuestionPage`), over the page
 * as the reader parses it (links parked), one parse for all three findings.
 */
function checkCardShape(page: PageTextRef, rawContent: string): LintFinding[] {
  const hasCard = rawContent.includes("<Question");
  const wantsCards = page.plan_status !== undefined && CARD_PLAN_STATUSES.has(page.plan_status) && rawContent.includes("<DecisionLog");
  if (!hasCard && !wantsCards) return [];
  const { text: body, links } = readerQuestionBody(rawContent);
  const blocks = parseBlocks(body);
  const parsed = parseQuestionPage(blocks);
  // The raw frontmatter lines, then the parked body: a link never spans a line,
  // so line numbers hold and a tag's id reads as the parse reads it.
  const rawLines = rawContent.split("\n");
  const bodyLines = body.split("\n");
  const frontLines = rawLines.length - bodyLines.length;
  const lines = [...rawLines.slice(0, frontLines), ...bodyLines];
  const findings: LintFinding[] = [];
  // A message quotes an id or a choice as written: each parked link put back.
  const unpark = (text: string) => text.replace(/\x00WIKIPAGELINK(\d+)\x00/g, (m, i: string) => links[Number(i)] ?? m);
  const push = (check: LintCheck, message: string, line?: number) =>
    findings.push({ check, relPath: page.relPath, message: unpark(message), ...(line ? { line } : {}) });
  // A log entry's line: where the parser read it, in the body, moved past the frontmatter.
  const entryLine = (e: DecisionLogEntry) => {
    const at = decisionLogEntryLine(e);
    return at === undefined ? undefined : frontLines + at + 1;
  };
  const isOpen = (id: string) => (parsed.states.get(id)?.kind ?? "open") === "open";
  // Each card's line: the Nth card of an id on the Nth tag line carrying it.
  const blockLines = questionLines(parsed.questions, questionTagLines(lines));
  const linesById = new Map<string, (number | undefined)[]>();
  parsed.questions.forEach((q, k) => {
    if (q.id !== null) linesById.set(q.id, [...(linesById.get(q.id) ?? []), blockLines[k]]);
  });

  if (hasCard) {
    const duplicates = duplicateIds(parsed);
    for (const site of laneSites(blocks, parsed)) {
      push(
        "question-no-lane",
        duplicates.has(site.id)
          ? `open <Question id="${site.id}"> is in no waiting lane: the id is on more than one card, and the reader leaves each copy where it is written; remove or rename this copy`
          : `open <Question id="${site.id}"> is in no waiting lane: no open item of a live <Lane kind="waiting"> names ${site.id}, so the card shows where it is written; name it in one (- **${site.id}** …)`,
        linesById.get(site.id)?.[site.nth],
      );
    }
    // Which cards are open is the reader's (the parked parse); whether one
    // shows a recommendation is triage's, which reads the page unparked, so a
    // choice and a recommendation written as the same link still match.
    let triage: QuestionPage | undefined;
    const seen = new Set<string>();
    for (const q of parsed.questions) {
      if (q.id === null || seen.has(q.id)) continue;
      seen.add(q.id);
      if (!isOpen(q.id)) continue;
      triage ??= triageQuestionPage(rawContent).page;
      if (cardRecommendation(triage, unpark(q.id)) !== null) continue;
      const why = q.choices.length
        ? `no **Recommendation:** or **Anbefaling:** in its body opens with one of its choices (${q.choices.join(", ")})`
        : "it has no choices=, so no recommendation can name one";
      push("question-no-recommendation", `open <Question id="${q.id}"> shows no recommendation: ${why}`, linesById.get(q.id)?.[0]);
    }
  }

  if (wantsCards) {
    const cards = new Set(parsed.questions.map((q) => q.id).filter((id): id is string => id !== null));
    const seen = new Set<string>();
    for (const e of parsed.entries) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      if (!QUESTION_ID_RE.test(e.id) || cards.has(e.id) || !isOpen(e.id)) continue;
      push(
        "question-no-card",
        `open question ${e.id} in the DecisionLog has no <Question id="${e.id}"> card, so it cannot be answered on the page; add one, or close the item`,
        entryLine(e),
      );
    }
  }
  return findings;
}

/** Hours in `FUTURE_DATE_SKEW_MS`, for the finding message (48). */
const FUTURE_SKEW_HOURS = Math.round(FUTURE_DATE_SKEW_MS / (60 * 60 * 1000));

/**
 * A parseable frontmatter date sitting implausibly far in the future — the same
 * predicate the reader's recency sorts use to IGNORE such a stamp
 * (`isImplausibleFutureDate`, `wiki-filter.ts`).
 *
 * This check exists precisely BECAUSE the sort drops the stamp silently: dropping is
 * the right sort behavior (a `2027-01-01` would otherwise pin the page to the top of
 * "Recently updated" forever) but it leaves a single bad stamp with no operator-visible
 * signal anywhere. The lint surface + the weekly `wiki-linter` watcher is where it
 * becomes visible. Both date fields are checked: `created` feeds "Recently added" and a
 * future `created` is dropped there by the same predicate.
 */
function checkFutureDate(
  page: WikiPageMeta,
  field: "updated" | "created",
  value: unknown,
  now: number,
): LintFinding | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null; // unparseable is the stale-updated case's job
  if (!isImplausibleFutureDate(ms, now)) return null;
  return {
    check: "stale-updated",
    relPath: page.relPath,
    message: `${field}: "${value}" is in the future — ignored by the recency sort`,
    detail: `more than ${FUTURE_SKEW_HOURS}h ahead of now`,
  };
}

/**
 * Unusable date frontmatter on a structured (frontmatter) page: a missing or
 * unparseable `updated:`, plus an `updated:`/`created:` stamped implausibly far in the
 * future (see `checkFutureDate`). All report under the one `stale-updated` key — the
 * check answers "is this page's date frontmatter usable", and a future stamp is
 * unusable for exactly the same reason and with exactly the same consequence (the page
 * falls back to its git/mtime evidence).
 *
 * The two fields are checked INDEPENDENTLY, and that is the whole shape of this
 * function: `updated` and `created` are separate stamps feeding separate sorts
 * ("Recently updated" / "Recently added"), so an unusable `updated:` must not
 * short-circuit the `created:` check. Returning early on the missing/unparseable
 * branches did exactly that, and hid the worst combination — a page with a future
 * `created: 2027-01-01` and NO `updated:` reported only the (mild, ubiquitous) missing
 * -updated finding while the stamp actually corrupting a sort went unmentioned.
 */
function checkStaleUpdated(page: WikiPageMeta, content: string, now: number): LintFinding[] {
  // Only structured pages (those that carry a frontmatter fence) are held to the
  // `updated:` convention — a plain no-frontmatter markdown file isn't the
  // gardener's page shape, so flagging it would be reindex/hand-edit noise.
  if (!hasFrontmatterFence(content)) return [];

  const fm = parseFrontmatter(content);
  const out: LintFinding[] = [];

  const updated = fm.updated;
  if (updated === undefined) {
    out.push({
      check: "stale-updated",
      relPath: page.relPath,
      message: "Missing frontmatter: updated:",
    });
  } else if (Array.isArray(updated) || Number.isNaN(Date.parse(updated))) {
    // A single-line inline array (or any non-scalar) can't be a date.
    const shown = Array.isArray(updated) ? `[${updated.join(", ")}]` : updated;
    out.push({
      check: "stale-updated",
      relPath: page.relPath,
      message: `Unparseable updated: "${shown}"`,
    });
  } else {
    const finding = checkFutureDate(page, "updated", updated, now);
    if (finding) out.push(finding);
  }

  const createdFinding = checkFutureDate(page, "created", fm.created, now);
  if (createdFinding) out.push(createdFinding);

  return out;
}

const SOURCES_HEADING_RE = /^#{2,6}\s+sources\b/im;

/**
 * A synthesized `concept` page should cite where it came from. The gardener's
 * own draft convention (`src/gardener/draft.ts`) uses a `sources:` frontmatter
 * list plus a `## See also` section — it does NOT emit a `## Sources` heading —
 * so accepting EITHER a `## Sources` heading OR a non-empty `sources:`
 * frontmatter avoids flagging every gardener-written page (the conservative,
 * fewer-false-positives reading of the brief). `entity` stubs and non-concept
 * types are out of scope.
 */
function checkMissingSources(page: WikiPageMeta, content: string): LintFinding | null {
  if (page.type !== "concept") return null;
  const fm = parseFrontmatter(content);
  const src = fm.sources;
  const hasSourcesFm = Array.isArray(src) ? src.length > 0 : typeof src === "string" && src.trim().length > 0;
  if (hasSourcesFm) return null;
  if (SOURCES_HEADING_RE.test(content)) return null;
  return {
    check: "missing-sources",
    relPath: page.relPath,
    message: "Concept page cites no sources (no ## Sources section or sources: frontmatter)",
  };
}

/**
 * Check 25: a page's `effort:` must be a valid effort id the map holds in
 * `efforts` or `retired`. The run ignores any other value, so a typo would
 * otherwise leave the page silently unplaced.
 */
export function checkDeclaredEfforts(
  pages: readonly Pick<WikiPageMeta, "relPath" | "effort" | "culled">[],
  map: { efforts: readonly { id: string }[]; retired?: readonly { id: string }[] },
): LintFinding[] {
  const known = new Set([...map.efforts.map((e) => e.id), ...(map.retired ?? []).map((r) => r.id)]);
  const out: LintFinding[] = [];
  for (const p of pages) {
    if (p.effort === undefined || p.culled) continue;
    if (!EFFORT_ID_RE.test(p.effort)) {
      out.push({ check: "effort-unknown", relPath: p.relPath, message: `effort: "${p.effort}" is not a valid effort id (a–z, 0–9 and "-", first character not "-", at most 64 characters)`, detail: p.effort });
    } else if (!known.has(p.effort)) {
      out.push({ check: "effort-unknown", relPath: p.relPath, message: `effort: "${p.effort}" names no effort in the work map; the organize run ignores it`, detail: p.effort });
    }
  }
  return out;
}

/**
 * Check 25b: an `effort_label:` no effort reads. The head is `effortHead`'s
 * pick, the one the join and the run take; `map` (null on a wiki without one)
 * adds a label equal to another effort's name (plan D3).
 */
export function checkEffortLabels(
  pages: readonly Pick<WikiPageMeta, "relPath" | "effort" | "effortLabel" | "status_date" | "gitTouchedMs" | "mtimeMs">[],
  map: { efforts: readonly { id: string; name: string }[] } | null,
): LintFinding[] {
  const out: LintFinding[] = [];
  const byEffort = new Map<string, typeof pages[number][]>();
  for (const p of pages) {
    if (!p.effortLabel) continue;
    const id = declaredEffortOf(p);
    if (id === undefined) {
      out.push({ check: "effort-label", relPath: p.relPath, message: `effort_label: "${p.effortLabel}" on a page with no valid effort:; no effort reads it`, detail: p.effortLabel });
      continue;
    }
    // D3: a label counts for the effort its page declares now, so a head page
    // re-declared by hand takes its name along, and the effort it left usually
    // keeps the same name (the model keeps a name it saw). Report the clash.
    const other = map?.efforts.find((e) => e.id !== id && sameEffortName(e.name, p.effortLabel!));
    if (other) {
      out.push({
        check: "effort-label",
        relPath: p.relPath,
        message: `effort_label: "${p.effortLabel}" names effort "${id}" but equals effort "${other.id}"'s name in the work map; give one of them another effort_label:. If this page moved from "${other.id}", the run keeps that name for "${other.id}" too.`,
        detail: p.effortLabel,
      });
    }
    byEffort.set(id, [...(byEffort.get(id) ?? []), p]);
  }
  for (const [id, labelled] of byEffort) {
    if (labelled.length < 2) continue;
    const head = effortHead(labelled, id)!;
    for (const p of labelled) {
      if (p === head) continue;
      out.push({
        check: "effort-label",
        relPath: p.relPath,
        message: `a second effort_label: for effort "${id}"; the name comes from ${head.relPath} ("${head.effortLabel}"), so this one is ignored`,
        detail: p.effortLabel!,
      });
    }
  }
  return out;
}

/** Pages with no inbound links, discounting reserved-file linkers + subjects. */
function checkOrphans(index: WikiIndex): LintFinding[] {
  const out: LintFinding[] = [];
  for (const page of index.pages) {
    // Explainers (.html) never join the link graph, so they'd always read as
    // orphans — that's structural, not a hygiene issue. Exclude them as subjects.
    if (page.type === "explainer") continue;
    // A culled page is retired on purpose; it is never an orphan finding. It
    // still COUNTS as a linker below — the backlinks it gives are real links.
    if (page.culled) continue;
    const key = normalizeRelPath(page.relPath);
    if (reservedBasename(key)) continue;

    const linkers = (index.backlinks.get(key) ?? []).filter((l) => !reservedBasename(l));
    if (linkers.length === 0) {
      out.push({ check: "orphan", relPath: page.relPath, message: "No inbound links (orphan page)" });
    }
  }
  return out;
}

/**
 * Two same-stem MARKDOWN pages of DIFFERENT extensions — the shape the gardener's
 * apply path now refuses at approve time, reported here for anything that got in
 * another way (a hand-authored file, a rename, an older applied proposal).
 *
 * **What a "stem" is here, and what is deliberately NOT reported.** A page's stem
 * is its bare filename (`WikiPageMeta.name`), matched case-insensitively across the
 * WHOLE wiki — Obsidian has one title namespace, so folders do not separate stems.
 * But two same-stem pages are only a HYGIENE problem when the wiki cannot show both:
 *
 *  - **Cross-extension (reported).** `store.ts` resolves these by precedence
 *    (`.md` > `.mdx` > `.html`) and DROPS the loser from the index entirely: it is
 *    unreachable in the reader, contributes no backlinks, and `[[Stem]]` silently
 *    resolves to the winner. That is a page that has effectively disappeared, which
 *    is exactly the measured 2026-08-29 failure (`sources/<Stem>.mdx` displaced by an
 *    applied `entities/<Stem>.md`). The dropped page is not in `index.pages` at all,
 *    so this check reads `index.shadowed` — the store's own record of what it removed.
 *    **One shape is no longer a drop and so is no longer reported:** a same-stem
 *    `.html` in the SAME folder as its markdown page is an ATTACHMENT since the
 *    rail's groups (`src/wiki/CLAUDE.md`) — it stays in `index.pages` as a child,
 *    reachable and rendered, and it is absent from `index.shadowed` by
 *    construction. Measured on the live wikis, that took this check's findings
 *    from 6 → 1 and 7 → 0. The cross-folder twin still drops and still reports.
 *  - **Same-extension (NOT reported).** `store.ts` calls these "two real pages that
 *    simply share a filename" and keeps BOTH, disambiguating them with a
 *    `displayTitle` prefix — they are not in `index.shadowed` at all, so this is a
 *    statement of intent rather than a filter. A supported shape and a common one;
 *    the counts live with the rest of this check's measurements in
 *    `src/watchers/CLAUDE.md`. The write-side guard (`findStemTwin`) allows the
 *    cross-folder case for the same reason.
 *  - **Reserved infrastructure (NOT reported).** `index`/`log`/`CLAUDE` are wiki
 *    plumbing, one per folder by design and never wikilink targets; the same
 *    exclusion `checkStaleUpdated` and `checkMissingSources` make, and the same set
 *    `findStemTwin` exempts.
 *  - **A shadowed `.html` EXPLAINER (NOT reported) — and this is where the scope
 *    deliberately DIVERGES from the write guard,** which does count `.html`. The two
 *    answer different questions: the guard refuses a write that would CREATE a
 *    shadow, this check reports shadows that already exist. Measured 2026-08-30
 *    across the six real roots, `.md`-over-`.html` is the ONLY live shape and every
 *    instance of it is a pre-existing pair a human chose to keep — an `.html`
 *    explainer standing beside a same-stem `.md` page. Including them would ship
 *    this check permanently red on three of the six wikis and bury the regression it
 *    exists to catch, while costing the guard nothing on a wiki nobody is writing
 *    to. Counts per root: `src/watchers/CLAUDE.md`.
 *
 *    NB the rationale this comment used to give for the exclusion — that the pairs
 *    are MDX-compile-pipeline output "which `store.ts` already handles with
 *    `pipelineSourceSiblingHtml`" — is false, and was checked: that helper drops a
 *    `<dir>/src/<stem>.mdx` SOURCE and never touches an `.html`, none of the live
 *    `.html` twins has such a source or the generated marker, and one of them is
 *    cross-folder. The pairs are hand-authored. Reporting them properly is worth its
 *    own check with its own remedy; it is not this one.
 *
 * The finding is filed against the SHADOWED page — the one that vanished — because
 * that is the file whose owner needs to act.
 */
function checkStemCollisions(index: WikiIndex): LintFinding[] {
  const out: LintFinding[] = [];
  for (const s of index.shadowed ?? []) {
    if (reservedBasename(s.relPath)) continue;
    // Only the shadowed page is tested: `shadowedBy` won on a strictly LOWER
    // `extRank`, so a markdown loser can only ever have been displaced by an `.md`
    // — testing it too was an unreachable clause, not a second condition.
    if (!isMarkdownWikiPath(s.relPath)) continue;
    out.push({
      check: "stem-collision",
      relPath: s.relPath,
      message: `Shadowed by the same-stem page "${s.shadowedBy}" — this page is dropped from the wiki index and [[${s.stem}]] resolves to the other one`,
      detail: s.shadowedBy,
    });
  }
  return out;
}

/**
 * Check 12 — role keys (D32). A `<Lane role=>` must name one of the wiki's
 * `roleKeys`; so must a `<Question to=>` or `questions_to:` entry written as a
 * key, on a wiki that declares any. Each finding names its own line: a lane's
 * or a question's opening tag, read off the block the parser built (a tag it
 * does not make a block from is never counted), or the `questions_to:` entry in
 * the frontmatter.
 *
 * `roleKeys` is the wiki's list of `WIKI_ANSWER_GROUPS` keys; the reader marks
 * a viewer's lanes and asks a group by the groups themselves, so a finding
 * says the key is missing from the list, not that something stops working.
 */
function checkRoleKeys(page: PageRef, rawContent: string, roleKeys: readonly string[]): LintFinding[] {
  const hasLane = rawContent.includes("<Lane");
  const hasQuestion = rawContent.includes("<Question");
  const declared = roleKeys.length > 0;
  if (!hasLane && !(declared && (hasQuestion || rawContent.includes("questions_to")))) return [];
  const lines = rawContent.split("\n");
  const fmEnd = frontmatterEndLine(lines);
  const body = stripFrontmatter(rawContent);
  // Lines the frontmatter strip removed: a block's `line` counts from the body.
  const bodyAt = rawContent.slice(0, rawContent.length - body.length).split("\n").length - 1;
  const findings: LintFinding[] = [];
  const known = declared ? `.wiki-reader.json roleKeys (${roleKeys.join(", ")})` : "the wiki's roleKeys (.wiki-reader.json declares none)";
  const push = (message: string, line: number | undefined) =>
    findings.push({ check: "role-key", relPath: page.relPath, message, ...(line ? { line } : {}) });
  /** A `to=`/`questions_to:` entry that names a role: no ident, written as a
   *  key (lower-case; a capitalised name is a person). */
  const roleEntries = (targets: { name: string; ident: string | null }[]) =>
    targets.filter((t) => t.ident === null && normalizeRoleKey(t.name) === t.name).map((t) => t.name);
  const isRole = `add it to roleKeys if it is a WIKI_ANSWER_GROUPS group key`;

  if (declared) {
    const fm = parseFrontmatter(rawContent);
    // The `questions_to:` key's line: `parseFrontmatter` reads an inline list only.
    const keyAt = lines.findIndex((l, i) => i < fmEnd && /^questions_to\s*:/.test(l));
    const entryLine = (): number | undefined => (keyAt < 0 ? undefined : keyAt + 1);
    for (const role of roleEntries(parseQuestionsTo(fm.questions_to))) {
      if (!roleKeys.includes(role)) {
        push(`questions_to: names "${role}", which is not in ${known}; ${isRole}, or write a person as Name (IDENT)`, entryLine());
      }
    }
  }
  const lineOf = (b: { line?: number }) => (b.line === undefined ? undefined : bodyAt + b.line + 1);
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.type !== "component") continue;
      if (b.name === "Lane") {
        const at = lineOf(b);
        if (b.attrs.role !== undefined) {
          const raw = b.attrs.role;
          const key = normalizeRoleKey(raw);
          if (key === null) {
            push(`<Lane role="${raw}"> is not a role key (letters, digits, "_" or "-", with no six-digit run), so the lane falls back to its who= label`, at);
          } else if (!roleKeys.includes(key)) {
            push(`<Lane role="${raw}"> names a key not in ${known}; ${isRole}`, at);
          }
        }
      }
      if (b.name === "Question") {
        const at = lineOf(b);
        if (declared) {
          for (const role of roleEntries(parseQuestionAttrs(b.attrs).to ?? [])) {
            if (!roleKeys.includes(role)) {
              push(`<Question to=> names "${role}", which is not in ${known}; ${isRole}, or write a person as Name (IDENT)`, at);
            }
          }
        }
      }
      walk(b.children);
    }
  };
  walk(parseBlocks(body));
  return findings;
}

/**
 * Check 13 — a `<CaseBoard labels=>` entry the board cannot use (D42): a key
 * that is not a case status, or an entry with no `key:label` shape. The board
 * ignores it and shows the status itself, so the finding names the entry and
 * the keys it may use. The line is the board's own tag line, off the parser.
 *
 * A `view="limit"` board whose picture the reader cannot draw is named here
 * too, with the reader's own reason (`readCaseLimit`); without the file, only
 * what the attributes say by themselves. On a board with another view, the
 * attributes only that view reads are named once.
 */
function checkCaseBoards(page: PageTextRef, rawContent: string, files?: LoadedPageFiles): LintFinding[] {
  if (!rawContent.includes("<CaseBoard")) return [];
  const body = stripFrontmatter(rawContent);
  const bodyAt = rawContent.slice(0, rawContent.length - body.length).split("\n").length - 1;
  const findings: LintFinding[] = [];
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.type !== "component") continue;
      if (b.name === "CaseBoard") {
        const line = b.line === undefined ? undefined : bodyAt + b.line + 1;
        const { bad, duplicates } = parseCaseLabels(b.attrs.labels);
        const messages = [
          ...bad.map(
            (entry) =>
              `<CaseBoard labels=> entry "${entry}" is not status:label with a status of ${CASE_STATUSES.join(", ")}; the board shows the status unlabelled`,
          ),
          ...duplicates.map((d) => `<CaseBoard labels=> key "${d.key}" is given more than once; the last label, "${d.label}", applies`),
          ...caseLimitFaults(b.attrs, page.culled ? undefined : files),
          ...unreadLimitAttrs(page, b.attrs),
        ];
        for (const message of messages) {
          findings.push({ check: "case-board-labels", relPath: page.relPath, message, ...(line ? { line } : {}) });
        }
      }
      walk(b.children);
    }
  };
  walk(parseBlocks(body));
  return findings;
}

/** Why the reader draws no `view="limit"` picture for a board, and what it
 *  shows instead, as a finding's message; empty when it draws one. With no
 *  `files` (a culled page's are not read), only what holds for any file. */
function caseLimitFaults(attrs: Record<string, string>, files: LoadedPageFiles | undefined): string[] {
  if (readCaseBoardView(attrs.view).value !== "limit") return [];
  const src = (attrs.src ?? "").trim();
  if (!src) return [`<CaseBoard view="limit">: ${CASE_LIMIT_NO_SRC.en}; the reader shows no rows`];
  if (!files) {
    const fault = caseLimitAttrFault(attrs);
    return fault ? [`<CaseBoard view="limit">: ${fault.en}; the reader draws no picture`] : [];
  }
  const file = lookupPageFile(files, src, "yaml");
  const board = file.ok ? parseCaseBoard(file.text) : null;
  if (!board?.ok || board.total === 0) {
    const said = board?.ok ? [CASEBOARD_NONE, ...caseBoardWarnings(board)].join(", ") : board?.reason;
    const why = file.ok ? `${said}: ${pageFileName(src)}` : pageFileFailureText(file.reason, src, "Cases");
    return [`<CaseBoard view="limit">: ${why}; the reader shows no rows`];
  }
  const read = readCaseLimit(board, attrs, "en");
  return "fault" in read ? [`<CaseBoard view="limit">: ${read.fault.en}; the reader shows the rows alone`] : [];
}

/** The limit view's attributes on a board with another view, in one message.
 *  None beside a misspelled `view=` where check 15 runs: it names that fault. */
function unreadLimitAttrs(page: PageTextRef, attrs: Record<string, string>): string[] {
  const view = readCaseBoardView(attrs.view);
  if (view.value === "limit" || (view.fellBack && judgesComponents(page))) return [];
  const names = ["number", "limit", "unit"].filter((k) => attrs[k] !== undefined).map((k) => `${k}=`);
  if (names.length === 0) return [];
  const [verb, them] = names.length === 1 ? ["is", "it"] : ["are", "them"];
  return [`<CaseBoard>: ${names.join(", ").replace(/, ([^,]*)$/, " and $1")} ${verb} read only with view="limit"; the reader leaves ${them} out`];
}

/**
 * The {@link PAGE_TEXT_LINT_CHECKS} over one page, in `lintWiki`'s order.
 * Checks 5, 6 and 6b run on every page, reserved infra included: index.md is
 * where the truncated one-liners land, and log.md and index.md carry
 * [[links]] like any page. Check 10 runs on every page (a card's state is the
 * page's own business), 12 on a page with a role lane or a role-shaped
 * question target, 13 on a page with a CaseBoard, 11's first half on a
 * page with a DecisionLog or StatusRows, 10b on a page with a `<Question>` or
 * (its `question-no-card` half) a `proposed`/`in-flight` plan with a DecisionLog, 15 on an `.mdx` page that is not
 * culled, 11's Tldr half on an `.mdx` page that is a live report page or a
 * reference page and is not reserved or culled, 20 on a page outside
 * `archive/` and `plans/` that is not reserved or culled, and 26 on an `.mdx`
 * page under `archive/` or `plans/` that is not reserved or culled.
 */
export function checkPageText(
  page: PageTextRef,
  content: string,
  roleKeys: readonly string[],
  files?: LoadedPageFiles,
): LintFinding[] {
  const findings = [
    ...checkIndexTruncation(page, content),
    ...checkNestedAnnotation(page, content),
    ...checkUnrenderedFactMarks(page, content),
    ...checkQuestions(page, content),
    ...checkCardShape(page, content),
    ...checkRoleKeys(page, content, roleKeys),
    ...checkCaseBoards(page, content, files),
    ...checkReportTop(page, content),
    ...checkDecisionChain(page, content),
  ];
  if (judgesComponents(page)) findings.push(...checkComponents(page.relPath, content, undefined, files), ...checkPageChains(page.relPath, content), ...checkCharts(page, content), ...checkRuleTrees(page, content), ...checkGlossaries(page, content), ...checkDiagrams(page, content, files), ...checkSteps(page, content, files), ...checkGenre(page, content, files));
  // The reader draws a `<SystemMap>`, a `<Story>`, a `<TryRule>` and a card's visit on `.md` pages too, so their checks skip only culled pages.
  if (!page.culled) findings.push(...checkSystemMaps(page, content), ...checkStories(page, content), ...checkTryRules(page, content), ...checkVisits(page, content));
  if (!reservedBasename(page.relPath) && !page.culled) findings.push(...checkTldr(page, content), ...checkTextDiagrams(page, content));
  return findings;
}

/** Check 15 runs on an `.mdx` page that is not culled. */
export const judgesComponents = (page: Pick<PageTextRef, "relPath" | "culled">): boolean =>
  !page.culled && page.relPath.toLowerCase().endsWith(".mdx");

/** The files a page check 15 judges reads beside itself, read the way the
 *  reader reads them (`loadPageFiles`, under the wiki root's containment
 *  check): every `<Query>` `csv=`/`sql=` and every `<CaseBoard>`/`<DeltaTable>`
 *  `src=`, not only a `<CaseBoard>`'s YAML, on every lint run. A file with no
 *  component name in it is read and not rendered. None for a page the check
 *  skips, unless check 13 has a `view="limit"` board to judge there. */
export async function pageTextFiles(root: string, page: Pick<PageTextRef, "relPath" | "culled">, content: string): Promise<LoadedPageFiles> {
  const limitBoard = () =>
    content.includes("<CaseBoard") && componentBlocks(parseBlocks(stripFrontmatter(content)), "CaseBoard").some((b) => readCaseBoardView(b.attrs.view).value === "limit");
  const reads = judgesComponents(page) || (!page.culled && limitBoard());
  return reads ? loadPageFiles(root, page.relPath, content) : new Map();
}

/** Checks 29 and 30 over the scanned pages: a page's neighbours are the pages
 *  it links to and the pages of its `series:`. */
async function checkXrefs(
  index: WikiIndex,
  scans: ReadonlyMap<string, XrefPageScan>,
  trackerProjects: readonly string[],
  readFile: (absPath: string) => Promise<string | null>,
): Promise<LintFinding[]> {
  const byKey = new Map(index.pages.map((p) => [normalizeRelPath(p.relPath), p]));
  const bySeries = new Map<string, string[]>();
  for (const p of index.pages) {
    const series = p.series?.trim();
    if (series) bySeries.set(series, [...(bySeries.get(series) ?? []), p.relPath]);
  }
  const series = (relPath: string) => bySeries.get(byKey.get(normalizeRelPath(relPath))?.series?.trim() ?? "") ?? [];
  return checkCrossRefs(scans, {
    neighbours: (relPath) => {
      const linked = (index.outgoing.get(normalizeRelPath(relPath)) ?? []).map((k) => byKey.get(k)?.relPath).filter((p): p is string => !!p);
      return [...new Set([...linked, ...series(relPath)])].filter((p) => p !== relPath);
    },
    resolve: (target) => index.resolve(target)?.relPath,
    cardText: async (relPath, id) => {
      const page = byKey.get(normalizeRelPath(relPath));
      const content = page ? await readFile(path.join(index.root, page.relPath)) : null;
      return page && content !== null ? queryCardText(content, await pageTextFiles(index.root, page, content), id) : null;
    },
    connector: index.readerConfig?.language === "no" ? "på" : "on",
    trackerProjects,
  });
}

/**
 * Run every hygiene check over a built wiki index. Returns findings + per-check
 * counts + a timestamp. Report-only: nothing is written. `deps.readFile` is
 * injectable for tests; it defaults to reading the file off disk.
 * `deps.crossWiki` is the registry checks 31 and 32 read the other wikis
 * from; absent, both are silent.
 */
export async function lintWiki(
  index: WikiIndex,
  deps?: { readFile?: (absPath: string) => Promise<string | null>; now?: () => number; crossWiki?: CrossWikiLintDeps },
): Promise<LintReport> {
  const readFile = deps?.readFile ?? defaultReadFile;
  const now = deps?.now ?? (() => Date.now());
  const nowMs = now();
  const findings: LintFinding[] = [];
  const drift = driftContext(nowMs, index.readerConfig?.language);
  // Check 14 reads every page's `owns:` before it can judge one, so it runs
  // after the loop over what the loop collected; nothing is kept without a block.
  const statePhrases = index.readerConfig?.statePhrases ?? null;
  const stateOwnerPages: OwnerPage[] = [];
  const statePages: StatePage[] = [];
  // `system-map-drift` reads the repos pages a map names, so it runs after
  // the loop over the hub pages the loop collected.
  const systemMapPages: SystemMapPage[] = [];
  const foldCheck = index.readerConfig?.foldCheck ?? null;
  // Checks 29 and 30 read what every page defines before they can judge one.
  const trackerProjects = (index.readerConfig?.trackers ?? []).flatMap((t) => t.projects);
  const xrefScans = new Map<string, XrefPageScan>();
  // Checks 31 and 32 — paths into another registered wiki (`lint-cross-wiki.ts`).
  const crossWiki = deps?.crossWiki ? await crossWikiLint(index, deps.crossWiki, readFile) : null;

  for (const page of index.pages) {
    // Check 24 — a status word after a link to a plan that says otherwise
    // (info, D27): the hits the index build kept (`stale.ts`).
    findings.push(...checkStatusLines(page.relPath, index));
    if (page.type === "explainer") continue; // no frontmatter, no links
    const content = await readFile(path.join(index.root, page.relPath));
    if (content === null) continue; // unreadable — skip, keep linting the rest

    // Broken links apply to every markdown page (a dead link in index.md is
    // still a dead link); the frontmatter-shaped checks skip reserved infra.
    findings.push(...checkBrokenLinks(page, content, index));
    if (crossWiki) findings.push(...crossWiki.page(page, content));
    const files = await pageTextFiles(index.root, page, content);
    findings.push(...checkPageText(page, content, index.readerConfig?.roleKeys ?? [], files));
    // A reserved or culled page defines ids and is linted for none.
    xrefScans.set(page.relPath, scanXrefPage(content, trackerProjects, !reservedBasename(page.relPath) && !page.culled));

    // A culled page is never a subject of the two frontmatter-hygiene checks: it
    // is filed away, and a finding asks someone to edit it.
    if (!reservedBasename(page.relPath) && !page.culled) {
      // One clock read per lint pass, so two pages at the 48h boundary are judged
      // against the same instant (and `deps.now` makes the case deterministic in tests).
      findings.push(...checkStaleUpdated(page, content, nowMs));
      const sources = checkMissingSources(page, content);
      if (sources) findings.push(sources);
      // Check 9 — live report pages only (`isLiveReportPage`).
      findings.push(...checkDrift(page, content, drift));
      // Check 28 — a shipped plan with no `folded_into:` entry, from the wiki's cutoff.
      const unfolded = foldCheck ? checkPlanFold(page, content, foldCheck) : null;
      if (unfolded) findings.push({ check: "plan-not-folded", relPath: page.relPath, message: unfolded });
    }
    if (!page.culled && content.includes("<SystemMap")) systemMapPages.push({ page, content });
    // Reserved and culled pages own nothing and are linted for nothing.
    if (statePhrases && !reservedBasename(page.relPath) && !page.culled) {
      const fm = parseFrontmatter(content);
      stateOwnerPages.push({ relPath: page.relPath, content });
      if (isStateScopePage(page.relPath, fm, page.plan_status)) statePages.push({ page, content, fm });
    }
  }
  // Check 14 — live report pages, against the wiki-wide owner map.
  if (statePhrases) {
    const projects = (index.readerConfig?.trackers ?? []).flatMap((t) => t.projects);
    findings.push(...checkState(statePages, stateOwners(stateOwnerPages), statePhrases, projects));
    findings.push(...checkOwnsEntries(stateOwnerPages));
  }

  if (systemMapPages.length > 0) {
    findings.push(...(await checkSystemMapDrift(index, systemMapPages, (relPath) => readFile(path.join(index.root, relPath)))));
  }

  findings.push(...(await checkXrefs(index, xrefScans, trackerProjects, readFile)));
  if (crossWiki) findings.push(...(await crossWiki.finish()));

  findings.push(...checkOrphans(index));
  // Index-level, not per-page: the subject of this finding is a page the loop
  // above never sees — the store dropped it from `index.pages`.
  findings.push(...checkStemCollisions(index));
  // Check 8 — index-level for the same reason, and the only checks whose
  // findings carry a `fix`. Its rules and cuts: `lint-series.ts`.
  findings.push(...checkSeries(index));
  // Check 25 — declared efforts against the wiki's work map. A themes or
  // areas map does not parse as one, so the check skips it.
  // `WORK_MAP_FILE` (work-map/write.ts), spelled here so lint does not import the write seam.
  const mapText = await readFile(path.join(index.root, ".work-map.json"));
  const map = mapText === null ? null : parseWorkMap(mapText);
  if (map) findings.push(...checkDeclaredEfforts(index.pages, map));
  findings.push(...checkEffortLabels(index.pages, map));
  // Check 27 — log.md entry kinds against the wiki's own list.
  const logKinds = index.readerConfig?.logKinds;
  const logText = logKinds ? await readFile(path.join(index.root, "log.md")) : null;
  if (logKinds && logText !== null) {
    for (const f of checkLogKinds(logText, logKinds)) findings.push({ check: "log-kind", relPath: "log.md", message: f.message, detail: f.kind, line: f.line });
  }

  // Pre-seeded by a typed loop rather than `Object.fromEntries(...) as Record<…>`
  // — the cast is what let a partially-seeded map type-check as complete.
  const counts = {} as Record<LintCheck, number>;
  for (const c of LINT_CHECKS) counts[c] = 0;
  for (const f of findings) counts[f.check] += 1;

  return { findings, counts, generatedAt: nowMs };
}
