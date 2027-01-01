import type { Context, Hono } from "hono";
import { jiraTrackers, readWikiFacts, type KeyMarksInput, type LiveFactsInput } from "../../wiki/live-facts.ts";
import type { SkippedMiddle } from "../../wiki/key-kinds.ts";
import type { LiveFactsPayload } from "../../wiki/core/live-facts-chip.ts";
import { bucketMirrorPayloadField } from "../../wiki/bucket-mirror-status.ts";
import { compress } from "hono/compress";
import { resolveServingProfile, resolveWikiAnswerConfig, resolveWikiDefaultLens, wikiTakesAnswers, type Config, type WikiAnswerConfig } from "../../config.ts";
import { viewerMayUseAnswers } from "./wiki-answers.ts";
import { servesWikiReadSliceOnly, wikiToolsRegistered } from "../route-groups.ts";
import { readScopeRegistry, resolveReadRequest, resolveScopedPage, type ScopedPageLookup } from "./wiki-read-scope.ts";
import { crossWikiTargets } from "../../wiki/cross-wiki-targets.ts";
import { resolveTwins } from "../../wiki/cross-wiki.ts";
import { renderWikiPage, getWikiAssets, WIKI_ASSET_PREFIX } from "../views/wiki-page.ts";
import { waitOwnerFrom } from "../../wiki/next-moves.ts";
import { getWikiIndex, normalizeRelPath, parseFrontmatter, readWikiPage, resolveWikiRoot, stemKey, type WikiIndex, type WikiPageMeta } from "../../wiki/store.ts";
import { pageDecisionDataOf } from "../../wiki/decision-text.ts";
import { parseXrefIds, type XrefAnswer } from "../../wiki/core/cross-ref.ts";
import { displayTitleOf } from "../../wiki/core/wiki-filter.ts";
import { pageRefTargets } from "../../wiki/ref-targets.ts";
import { DECISION_CHAIN_LINES_MAX, lineageLine } from "../../format/decision-chain.ts";
import { hasExcludedSegment } from "../../format/query-block.ts";
import { compactIssues, trackerAdapter, type IssueRow, type TrackerConfig } from "../../wiki/trackers/index.ts";
import { issueRowsFor } from "../../wiki/trackers/rows.ts";
import { projectAtlas } from "../../wiki/atlas.ts";
import { getSemanticOverlay } from "../../wiki/atlas-semantic.ts";
import {
  computeClusters,
  overlayWithout,
  synthesisTopicKey,
  RAIL_MIN_MEMBERS,
  RAIL_BLOB_MAX,
  SEM_THRESHOLD_MIN,
  SEM_THRESHOLD_MAX,
  SEM_THRESHOLD_STEP,
  type SemanticOverlay,
} from "../views/components/wiki-atlas-semantic.ts";
import { getLiveOrAppliedTopicKeysByWiki } from "../../db/wiki-proposals.ts";
import { draftAndPersistSynthesis } from "../../gardener/synthesis-drafter.ts";
import { listingLensFields, questionRenderOptionsFor, readerPayload, renderWikiHtml, wikiPageAnchor } from "../../wiki/render.ts";
import { escapeHtml } from "../../format/markdown-core.ts";
import { wikiLinksAsText } from "../../wiki/decision-text.ts";
import { loadPageFiles, resolveContainedFile } from "../../wiki/page-files.ts";
import {
  listWikis,
  resolveWikiRequest,
  type WikiRegistryEntry,
} from "../../wiki/registry.ts";
import { getWikiRegistry } from "../../wiki/registry-memo.ts";
import { hasProvenance, jiraCounts, mapLedgerProvider, sessionRefMatches } from "../../wiki/provenance.ts";
import { isReservedBasename } from "../../wiki/frontmatter-lists.ts";
import { computeRelated, type RelatedRef } from "../../wiki/related.ts";
import { RELATED_HOP_LIMIT_DEFAULT, RELATED_HOP_LIMIT_MAX } from "../../wiki/related-constants.ts";
import { nearScores } from "../../wiki/strength.ts";
import { ctxStampable, pageProvenance, type ProvenanceContext } from "../../wiki/provenance-service.ts";
import {
  defaultProvenanceContext,
  registerWikiProvenanceRoutes,
} from "./wiki-provenance.ts";
import { registerWikiStampRoute } from "./wiki-stamp.ts";
import { registerWikiFellesPublishRoute } from "./wiki-felles-publish.ts";
import { registerWikiPlanCardRoute } from "./wiki-plan-card.ts";
import { registerWikiDiscussHandoffRoute } from "./wiki-discuss-handoff.ts";
import { registerWikiDiscussRoute } from "./wiki-discuss.ts";
import { registerWikiDiscussApplyRoute } from "./wiki-discuss-apply.ts";
import { readWikiAgentRules } from "../../wiki/discuss-agent.ts";
import { egressRefusal, readonlyCandidateRoot } from "./wiki-egress.ts";
import { agentLensFor, planCardConfigFromEnv } from "../../wiki/plan-card.ts";
import { fellesPublishPayloadField } from "../../wiki/felles-publish.ts";
import { effortsListingField, pageMapListingField, workMapListingField } from "../../wiki/work-map/listing.ts";
import { areasPageLine } from "../../wiki/work-map/page-line.ts";
import { registerWikiSeriesRoutes } from "./wiki-series-routes.ts";
import { registerWikiGraphRoute } from "./wiki-graph.ts";
import { registerWikiBoardRoute } from "./wiki-board.ts";
import { slidesShown } from "./slides-shown.ts";
import { registerWikiAreasRoute, registerWikiEffortsRoute, registerWikiWorkMapRoutes } from "./wiki-work-map.ts";
import { registerWikiStatusSweepRoutes } from "./wiki-status-sweep.ts";
import { registerWikiSourcesRoutes } from "./wiki-sources.ts";
import { registerWikiPlanStatusRoutes } from "./wiki-plan-status.ts";
import { registerWikiClaimCheckRoute } from "./wiki-claim-check.ts";
import { registerWikiDecisionInboxRoute } from "./wiki-decision-inbox.ts";
import { registerWikiStepDoneRoutes } from "./wiki-step-done.ts";
import { registerWikiStepChecksRoute } from "./wiki-step-checks.ts";
import { registerWikiMentionsRoute } from "./wiki-mentions.ts";
import { mentionsWorkTree } from "../../wiki/mentions.ts";
import { registerChecksAnswerRoute } from "./checks-answer.ts";
import { realBootLineDeps, registerWikiBootLineRoute } from "./wiki-boot-line.ts";
import { registerChecksBootLineRoute } from "./checks-boot-line.ts";
import { realTriageStatusDeps, registerWikiDecisionTriageStatusRoutes } from "./wiki-decision-triage-status.ts";
import { realTriageRunDeps, registerWikiDecisionTriageRunRoute } from "./wiki-decision-triage-run.ts";
import { findRowsWikiName, findSelfWikiName, registerWikiFindEverywhereRoute } from "./wiki-find-everywhere.ts";
import { registerWikiFindNamesRoute } from "./wiki-find-names.ts";
import { registerWikiPageMapRoutes } from "./wiki-page-map.ts";
import { isModelWikiRoot, isReadonlyWikiRoot, isWikiReadonly } from "../../wiki/readonly.ts";
import { linkingBuckets, movedWith, parseStaleAsOf, staleNow, staleSummary, stalePageReport, type LinkingPage } from "../../wiki/stale.ts";
import { staleChange, type StaleChange } from "../../wiki/stale-change.ts";
import { staleRowOpen } from "./wiki-stale-row-open.ts";
import { placeStaleEdit } from "../../wiki/stale-fix.ts";
import {
  carryPassageVerdicts,
  fixedLinkingPages,
  resolveStaleFix,
  snapshotPassageKeys,
  writeFixedVerdicts,
  type PassageKeySnapshot,
  type StaleFixRequest,
} from "../../wiki/stale-fix-verdicts.ts";
import { heldBy, heldMessage, inReviewByChanged, sendStaleFix, staleProposalStore, type StaleInReview } from "../../gardener/stale-proposals.ts";
import {
  hitConfirmations,
  hitKey,
  isConfirmedStale,
  passageVerdictKey,
  passageVerdicts,
  changedHashOf,
  CHECK_FAILED,
  CHECK_TIMED_OUT,
  checkBudget,
  checkHeartbeatMs,
  runStaleCheck,
  staleVerdictStore,
  statusLineVerdictKey,
  type StaleCheckEvent,
  type VerdictView,
} from "../../wiki/stale-confirm.ts";
import { streamSSE } from "hono/streaming";
import { WORK_SESSION_FILE_CAP, workSessionsForSession } from "../../wiki/work-sessions.ts";
import { enrichCitationsWithPages } from "../../wiki/citation-links.ts";
import {
  fetchSimilarPages,
  type SimilarPage,
  type SimilarSearchFn,
} from "../../wiki/similar.ts";
import {
  buildExplainAskOptions,
  buildExplainQuestion,
  htmlToText,
  locateExcerpt,
  EXPLAIN_HEADING_MAX,
  EXPLAIN_SELECTION_MAX,
} from "../../wiki/explain-context.ts";
import {
  buildFactcheckAppendix,
  buildFactcheckBlock,
  hasFactcheckBlock,
  stripFactcheckBlock,
  FACTCHECK_ANSWER_MAX,
  FACTCHECK_SELECTION_MAX,
  FACTCHECK_HEADING_MAX,
} from "../../wiki/factcheck-context.ts";
import { appendBlockToPage, spliceSentinelBlock, withTrailingNewline } from "../../wiki/append-block.ts";
import { defaultPageWriteIo, writeWikiPage } from "../../wiki/page-write.ts";
import {
  annotateEdits,
  annotatedMaxEdits,
  applyEdits,
  buildIntegratePrompt,
  dropReasonTally,
  changedCharsOfOutcomes,
  enforceChangeBudget,
  enforceEditBounds,
  hasSourcesSection,
  integrateBodyLen,
  pageHasComponentVocabulary,
  dropLinkCrossingCorrections,
  maxChangedChars,
  neutralizeFactcheckSentinels,
  originalsOfOutcomes,
  repairNestedFactWrappers,
  parseEditList,
  promptMaskBody,
  countFactWrappers,
  stripFactWrappers,
  INTEGRATE_BODY_MAX,
  INTEGRATE_MAX_EDIT_CHARS,
  type DroppedEdit,
  type IntegrateEdit,
} from "../../wiki/integrate-edits.ts";
import { hasForbiddenBasename } from "../../gardener/draft.ts";
import { runIntegrateOneShot } from "../../wiki/integrate-oneshot.ts";
import {
  carriesFactWrapper,
  correctableClaims,
  parseFactcheckClaims,
  validateClaimQuotes,
  CLAIM_QUOTE_MAX,
} from "../views/components/wiki-integrate.ts";
// The dialog's surface copy — imported, never re-spelled: the 409 below and the
// dialog's own conflict line are the same sentence, and a reword that touched
// only one of them would split the route from the screen it answers.
import { WIKI_SHARE_COPY } from "../views/components/wiki-share-dialog.ts";
import { DEFAULT_ACTIVITY_WEIGHTS } from "../views/components/wiki-activity-rank.ts";
import { DEFAULT_CULL_LABELS } from "../views/components/wiki-cull-view.ts";
import { commitFailureFields, commitWikiChange, pageHasUncommittedChanges } from "../../wiki/commit.ts";
import { sha256, todayOslo } from "../../gardener/util.ts";
import { connectorCapabilities } from "../../ai/one-shot.ts";
import { capabilitiesForConnectorType } from "../../ai/connector-capabilities.ts";
import { jiraBotName } from "../../jira/bot.ts";
import type { executeOneShot } from "../../ai/one-shot.ts";
import { streamFactcheckSSE } from "./factcheck-sse.ts";
import { acquireShareFlight, shareFlightKey, streamShareSSE } from "./share-sse.ts";
import { findSharePreset, resolveSharePresets, type SharePreset } from "../../share/presets.ts";
import { prepareShareBody } from "../../share/body-prep.ts";
import {
  buildShareSystemPrompt,
  buildShareUserPrompt,
  shareBodyKindForPageType,
} from "../../share/prompt.ts";
import { parseShareRequestBody, SHARE_LANGS } from "../../share/wire.ts";
import {
  acquireWalkthroughFlight,
  streamWalkthroughSSE,
  walkthroughFlightKey,
} from "./walkthrough-sse.ts";
import {
  buildWalkthroughSystemPrompt,
  buildWalkthroughUserPrompt,
  locateSection,
  sectionPlainText,
  WALKTHROUGH_SECTION_MAX,
} from "../../wiki/walkthrough.ts";
import {
  normalizeHeadingText,
  WALKTHROUGH_HEADING_MAX,
  WALKTHROUGH_HEADING_MISMATCH,
  WALKTHROUGH_ORDINAL_MAX,
} from "../../wiki/walkthrough-wire.ts";
import { requireJsonRequest } from "./json-request.ts";
import {
  acquireClaimRetry,
  claimRetryKey,
  neutralizePromptFence,
  shapeClaimTitle,
  streamFactcheckRetrySSE,
  CLAIM_INDEX_MAX,
  CLAIM_TITLE_MAX,
} from "./factcheck-retry-sse.ts";
import path from "node:path";
import { createHash } from "node:crypto";
import { mergeWikiTypes } from "../views/components/wiki-filter.ts";
import { renderAskAnswerHtml } from "../../wiki/ask-render.ts";
import {
  generateWikiDigest,
  readLogMtimeMs,
  newestLogEntryDate,
  type WikiDigest,
} from "../../wiki/digest.ts";
import { discoverAllBots, resolveWikiSynthesisBot, type BotConfig } from "../../bots/config.ts";
import { discussWhoHere } from "../../wiki/discuss-engine.ts";
import { chatState } from "../../chat/state.ts";
import { loadChatConfig } from "../../chat/chat-config.ts";
import {
  hasPendingMessage,
  setPendingMessage,
  setPendingMessageIfAbsent,
} from "../../chat/pending-messages.ts";
import {
  createThread,
  findThreadByName,
  getThreadById,
  updateThreadConnector,
  type ThreadKind,
} from "../../db/threads.ts";
import { getConnector, listConnectorOptions } from "../../db/connectors.ts";
import { isValidUuid, readonlyRefusal as sharedReadonlyRefusal } from "./route-utils.ts";
import type { ConnectorType } from "../../bots/config.ts";
import {
  articleThreadTagMatches,
  buildArticleChatSeed,
  buildArticleThreadDescription,
  buildAskChatSeed,
  buildDirectChatSeed,
  deriveAskThreadTitle,
  deriveAskThreadTitleOrNull,
  truncateUnits,
  uniqueAskThreadTitle,
  type AskChatCitation,
  DECLINE_REASONS,
  toDeclineReason,
} from "../../wiki/ask-chat.ts";
import { buildSynthesisSystemPrompt } from "../../research/answer.ts";
import { streamResearchSSE } from "./research-sse.ts";
import { parseResearchHistory } from "../../research/history-param.ts";
import { countDraftWikiProposals } from "../../db/wiki-proposals.ts";
import { fetchKnowledgeApi, KnowledgeApiError } from "../../ai/knowledge-api-client.ts";
import { framesRootDir } from "../../summaries/frames.ts";
import { listCollections } from "../../summaries/list-collections.ts";
import { pageSlides } from "../../summaries/slide-video.ts";
import { slidePictures } from "../../summaries/slide-picture-html.ts";
import {
  buildReindexResponse,
  buildReindexStatusResponse,
  postCollectionUpdate,
  type StatusOutcome,
} from "../../wiki/reindex.ts";
import {
  buildIndexCoverageResponse,
  type CollectionPatterns,
  type CoverageListing,
  type IndexCoverageResponse,
} from "../../wiki/index-coverage.ts";
import { EXPLAINER_BRIDGE_SCRIPT } from "../../wiki/explainer-bridge.ts";
import { EXPLAINER_SANDBOX } from "../../wiki/explainer-sandbox.ts";
import { wikiDirtyStat } from "../../wiki/commit.ts";
import { buildDistillPrompt, parseDistillResult, buildSavedNotesBlock } from "../../wiki/remember.ts";
import { callHaikuWithFallback } from "../../ai/haiku-direct.ts";
import { generateEmbedding } from "../../ai/embeddings.ts";
import { saveMemory, searchMemoriesHybrid } from "../../db/memories.ts";
import { getBotDefaultUser, getChatPreferences } from "../../db/chat-preferences.ts";
import { activityLog } from "../../observability/activity-log.ts";
import { getLog } from "../../logging.ts";
import { loggedError } from "../../observability/logged-error.ts";
import { requireOwnUser, sessionIdentity, sessionRole } from "../../auth/guard.ts";
import { authMode } from "../../auth/policy.ts";
import { quizBankDirFor, quizNavHref, registerWikiQuizRoutes } from "./wiki-quiz.ts";
import { startPageFor } from "../../bots/start-page-lookup.ts";
import { startBoxFor, warmStartSearch, warnUnservedStartPages } from "./wiki-start-search.ts";
import { registerWikiOpenNotesRoute, startSideFor, wikiWordsOf } from "./wiki-start-side.ts";
import { viewerGroupKeys } from "../../format/question.ts";

const log = getLog("dashboard", "wiki");

/** The shared `readonlyRefusal` (`route-utils.ts`) bound to this file's logger,
 *  as the FIRST statement of this file's model-spending write routes. */
const readonlyRefusal = (c: Context) => sharedReadonlyRefusal(c, log);


/**
 * Resolve the page a request names — `relPath` FIRST, the stem `name` as the
 * fallback. The one spelling every page-scoped route uses.
 *
 * **Why relPath wins.** `index.resolve(name)` is first-registration-wins on the
 * lowercased filename stem, so on a wiki holding two same-stem pages a name-keyed
 * route answers about — and, on the write routes, WRITES INTO — whichever page
 * registered first. Measured on mimir: opening `projects/yggdrasil/architecture.md`
 * and pressing fact-check → ➕ put the callout in
 * `projects/claude-hivemind/architecture.md`.
 *
 * **Why the name survives as a fallback.** The client's copy of a path goes stale
 * the moment a page is renamed or moved: the reader's open tab then posts a path
 * nothing resolves while the name beside it resolves fine, and the action 404s on
 * a page that is plainly there. Same rule, same reason, as `POST /api/wiki/ask/chat`.
 *
 * **But a stale relPath may only fall back onto an UNAMBIGUOUS stem.** If the
 * name it resolves to is shared with another page, the fallback is guessing at
 * exactly the question the relPath was sent to answer — and `explain`, `share`
 * and `factcheck/claim` have no CAS to catch it, so the reader silently gets an
 * answer about a page they never opened and can then act on it. A 404 naming the
 * path they sent is the honest answer; the rename case keeps its fallback because
 * a unique stem still says which page is meant.
 *
 * Exported for its own test: every caller is an SSE or a write route, so driving
 * the stale-relPath branch through one of them costs a model call.
 */
export function resolvePageRef(
  index: WikiIndex,
  relPath: string | undefined,
  name: string | undefined,
): WikiPageMeta | undefined {
  const rel = (relPath ?? "").trim();
  const nm = (name ?? "").trim();
  const byRel = rel ? index.resolveRelPath(rel) : undefined;
  if (byRel) return byRel;
  if (!nm) return undefined;
  const byName = index.resolve(nm);
  if (!byName) return undefined;
  // No relPath was sent ⇒ the name is the only reference there is, first-wins as
  // it has always been. A relPath WAS sent and did not resolve ⇒ only a
  // collision-free stem is a safe answer.
  if (!rel) return byName;
  return stemIsUnique(index, byName.name) ? byName : undefined;
}

/** Is `name` the filename stem of exactly ONE page in this wiki? `index.resolve`
 *  is first-registration-wins on the lowercased stem, so this is the test for
 *  "the stem actually identifies a page". Compared against the RESOLVED page's
 *  own `name`, since the caller's reference may have matched a title or alias.
 *
 *  ⚠️ An ATTACHMENT paired by stem does not count, for the same reason the
 *  store's own `stemCounts` skips it: it shares its parent's stem by definition
 *  and registers no key of its own, so counting it would report every `x.mdx`
 *  with an `x.html` beside it as ambiguous — and a stale `relPath` would then
 *  404 explain, share and fact-check on a page whose name resolves perfectly. */
function stemIsUnique(index: WikiIndex, name: string): boolean {
  const key = name.toLowerCase();
  let seen = 0;
  for (const p of index.pages) {
    if (p.pairedBy === "stem") continue;
    if (p.name.toLowerCase() === key && ++seen > 1) return false;
  }
  return true;
}

/**
 * In-memory "what's new" digest cache, keyed by canonical wiki name. A digest is
 * reused while the wiki's `log.md` mtime is unchanged; `?refresh=1` bypasses it.
 * An in-process Map is deliberate: digests are cheap to regenerate, the dashboard
 * restarts rarely, and there's no existing persistent job-store the reader shares
 * — so a durable store would be over-engineering. A future scheduler that wants
 * warm digests across restarts can precompute via `generateWikiDigest` and store
 * the plain-markdown `WikiDigest` itself.
 */
const digestCache = new Map<string, WikiDigest>();

/**
 * Single-flight guard: concurrent generations for the same wiki (two tabs, or an
 * auto-load racing a manual refresh) share one connector call instead of each
 * spawning their own. A refresh joins any in-flight generation rather than
 * starting a second. Keyed by canonical wiki name; the entry is cleared when the
 * generation settles.
 */
const digestInFlight = new Map<string, Promise<WikiDigest | null>>();

/** Test-only: clear the digest cache (and in-flight guard) between cases. */
export function __resetWikiDigestCacheForTest(): void {
  digestCache.clear();
  digestInFlight.clear();
}

/** Test-only: seed the digest cache to exercise the cache-hit path. */
export function __seedWikiDigestForTest(name: string, digest: WikiDigest): void {
  digestCache.set(name, digest);
}

/**
 * Injectable Huginn searcher for the `/api/wiki/similar` + `/api/wiki/explain`
 * routes. Defaults to the real `fetchKnowledgeApi`; tests override it to exercise
 * the happy / self-exclusion / unresolved-drop / huginn-down branches without a
 * live Huginn. Shared by both routes via `fetchSimilarPages`.
 */
let similarSearchFn: SimilarSearchFn | null = null;

/** Test-only: override (or reset with `null`) the Huginn searcher used by the
 *  Similar + Explain routes. */
export function __setSimilarSearchForTest(fn: SimilarSearchFn | null): void {
  similarSearchFn = fn;
}

/**
 * Injectable seams for `POST /api/wiki/atlas/draft-synthesis` (the consolidation
 * gardener's Draft-synthesis button). Default to the real overlay/DB/drafter; tests
 * override them to drive candidacy confirmation + dedup without a live huginn/DB.
 */
export interface SynthesisDraftDeps {
  /** Fresh overlay fetch. Typed to the CLIENT overlay shape (`computeClusters`'s
   *  input) — the server overlay is structurally assignable to it, so the real
   *  `getSemanticOverlay` slots in while test fixtures stay concise. */
  getOverlay: (
    baseUrl: string,
    wikiName: string,
    index: WikiIndex,
    collections: string[],
    refresh: boolean,
  ) => Promise<SemanticOverlay | null>;
  /** Dedup source for the POST: live (draft/approved) AND applied topic keys, matching
   *  the GET's pending-mark (`getLiveOrAppliedTopicKeysByWiki`) so an APPLIED topic that
   *  hides the button also 409s a direct re-POST (applied-skip-is-primary dedup rule). */
  getLiveTopics: (wikiName: string) => Promise<string[]>;
  draft: typeof draftAndPersistSynthesis;
}
const defaultSynthesisDraftDeps: SynthesisDraftDeps = {
  getOverlay: getSemanticOverlay,
  getLiveTopics: getLiveOrAppliedTopicKeysByWiki,
  draft: draftAndPersistSynthesis,
};
let synthesisDraftDeps: SynthesisDraftDeps = defaultSynthesisDraftDeps;

/** Test-only: override (pass a partial) or reset (no arg) the synthesis-draft deps.
 *  A bare reset also clears the module-level in-flight set so a test that hangs a
 *  draft (to exercise the single-flight 409) can't leak an in-flight key into the
 *  next test. */
export function __setSynthesisDraftDepsForTest(over?: Partial<SynthesisDraftDeps>): void {
  synthesisDraftDeps = over ? { ...defaultSynthesisDraftDeps, ...over } : defaultSynthesisDraftDeps;
  if (!over) synthesisInFlight.clear();
}

/**
 * In-flight guard for the detached draft launch, keyed `<wiki>\0<topicKey>`. A
 * second POST for the same wiki+topic while one drafts gets a clean 409 instead of
 * double-spending a model call. Also test-resettable via `__setSynthesisDraftDepsForTest`.
 */
const synthesisInFlight = new Set<string>();
function inFlightKey(wiki: string, topicKey: string): string {
  return `${wiki}\u0000${topicKey}`;
}

/**
 * Server-side single-flight per wiki: is ANY synthesis draft currently in flight for
 * `wiki` (regardless of topic)? The v1 contract is one concurrent synthesis draft per
 * wiki — this hardens the narrow label-drift double-spend where a slider move shifts a
 * cluster label to a different `topicKey`, slipping past the per-topic guard above.
 */
function wikiHasInFlightDraft(wiki: string): boolean {
  const prefix = `${wiki}\u0000`;
  for (const k of synthesisInFlight) if (k.startsWith(prefix)) return true;
  return false;
}

/**
 * Server-side candidacy re-validation: does `members` (normalized relPaths) form a
 * synthesis CANDIDATE cluster at SOME threshold in the slider's range? Reuses the
 * exact client heuristic (`computeClusters`, which drops < RAIL_MIN_MEMBERS, marks
 * > RAIL_BLOB_MAX as non-candidate, and sets `candidate` from CLUSTER_ROLE_BY_TYPE),
 * so the server never trusts the client's badge — it recomputes from the fresh
 * overlay. Scans thresholds MAX→MIN; a candidate cluster whose member set exactly
 * equals `members` at any threshold confirms it.
 */
export function confirmSynthesisCandidate(overlay: SemanticOverlay, members: string[]): boolean {
  const wanted = [...members].sort();
  const eq = (a: string[]): boolean =>
    a.length === wanted.length && a.every((v, i) => v === wanted[i]);
  // Step MAX→MIN; round to 3 decimals to keep the float steps aligned with the slider.
  for (let t = SEM_THRESHOLD_MAX; t >= SEM_THRESHOLD_MIN - 1e-9; t -= SEM_THRESHOLD_STEP) {
    const threshold = Math.round(t * 1000) / 1000;
    for (const c of computeClusters(overlay, threshold)) {
      if (c.candidate && eq(c.members)) return true;
    }
  }
  return false;
}

/**
 * Pre-stream lookup budget shared by the Explain route's Similar fetch and the
 * Ask/Explain saved-notes lookup (PR C). Both run BEFORE `streamResearchSSE`'s
 * heartbeat exists, so a slow-but-alive Huginn / DB must not stall the stream
 * open — each is raced against this timer and degrades to its empty fallback.
 */
export const PRESTREAM_TIMEOUT_MS = 3000;

/** Race a never-rejecting promise against a timer (default {@link PRESTREAM_TIMEOUT_MS}),
 *  resolving to `fallback` if the timer wins. The caller MUST pass a promise that
 *  never rejects (both current callers do — `fetchSimilarPages` and
 *  `fetchSavedNotesBlock` each catch internally) so a late real settle after the
 *  timer can't throw. The `ms` override exists for tests (a short hang bound). */
export function raceTimeout<T>(p: Promise<T>, fallback: T, ms = PRESTREAM_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([p, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Injectable seams for `POST /api/wiki/ask/chat` (the Ask tab's "Continue in
 * chat →" escalation). The route otherwise needs a live DB (users + threads) and
 * the in-memory chat state, so every side-effecting call goes through here and
 * tests drive user resolution / 409+forceNew / seeding with fakes.
 */
export interface AskChatDeps {
  discoverBots: () => BotConfig[];
  loadChatConfig: (botName?: string) => Promise<{ users: { id: string; name: string }[] } | null>;
  /** The bot's `bot_default_user` mapping — the same "whose bot is this?" answer
   *  the sibling Remember button attributes memories to. Resolves the common
   *  multi-user case without a picker the reader doesn't have. */
  getBotDefaultUser: (botName: string) => Promise<string | null>;
  /** The thread of this name for this user+bot, INCLUDING its description — which
   *  is what says whether an article-mode collision is this article's own
   *  discussion thread or an unrelated thread that merely owns the name (see
   *  `articleThreadTagMatches`). The real `findThreadByName` selects the whole
   *  row, so carrying it costs nothing and saves a second lookup. */
  findThreadByName: (
    userId: string,
    botName: string,
    name: string,
  ) => Promise<{ id: string; name: string; description?: string; kind?: ThreadKind } | null>;
  createThread: (
    userId: string,
    botName: string,
    name: string,
    description?: string,
    connectorId?: string,
  ) => Promise<{ id: string }>;
  setPendingMessage: (threadId: string, text: string, meta?: { title?: string }) => void;
  /** Whether a seed is STILL queued (unopened, unexpired) on a thread — a cheap
   *  fail-fast so the common "already queued" case refuses BEFORE any side effect
   *  (connector stamp, conversation shell). Not the race guard; see below. */
  hasPendingMessage: (threadId: string) => boolean;
  /** Queue a seed ONLY if the thread carries none — the atomic form of the
   *  peek-then-write pair. The pending store is last-write-wins, so seeding a
   *  thread that already holds an unconsumed question would destroy it, and the
   *  peek above is separated from the write by several awaits (connector lookup,
   *  the connector stamp, the conversation shell). Returns false ⇒ 409. */
  setPendingMessageIfAbsent: (
    threadId: string,
    text: string,
    meta?: { title?: string },
  ) => boolean;
  /** Named connector rows, for the reader's connector picker (`GET
   *  /api/wiki/chat-target`). A seam because tests must never touch the live DB. */
  listConnectors: () => Promise<{ id: string; name: string; connectorType: ConnectorType }[]>;
  /** The user+bot's persisted sidebar connector preference — folded into `GET
   *  /api/wiki/chat-target` so the popover's common path is ONE fetch. */
  getPreferredConnector: (userId: string, botName: string) => Promise<string | null>;
  /** One connector row — validates a posted `connectorId` before it reaches
   *  `createThread`'s FK. */
  getConnector: (id: string) => Promise<{ id: string; connectorType: ConnectorType } | null>;
  /** The thread an `existingThreadId` names, so the route can verify it really
   *  belongs to the resolved user+bot before seeding a question onto it. */
  getThreadById: (
    threadId: string,
  ) => Promise<{
    id: string;
    userId: string;
    botName: string;
    connectorId?: string;
    /** Carries the article tag on an article thread — a "Send there →" naming a
     *  thread that isn't this article's must not be seeded. */
    description?: string;
    /** `wiki` ⇒ a page's Discuss thread, which is never seeded (D7). */
    kind?: ThreadKind;
  } | null>;
  /** Stamp a connector on an EXISTING thread — only ever called when that thread
   *  carries none, so an established thread keeps the model it has been using. */
  updateThreadConnector: (threadId: string, connectorId: string | null) => Promise<boolean>;
  /** The web-conversation shell for this user+bot, by its DETERMINISTIC id
   *  (`deterministicId("<user>:<bot>:web")`) — the same shell `hydrateFromDb` and
   *  every other web-conversation creator address. A randomly-id'd shell would
   *  leave later off-band broadcasters (dev_run roll-ups, hivemind replies routed
   *  via `botConversationId`) talking to a different conversation than the tab the
   *  reader just opened. */
  findOrCreateConversation: (params: {
    botName: string;
    userId: string;
    username: string;
  }) => Promise<{ id: string }>;
}
const defaultAskChatDeps: AskChatDeps = {
  discoverBots: discoverAllBots,
  loadChatConfig,
  getBotDefaultUser,
  findThreadByName,
  createThread,
  setPendingMessage,
  hasPendingMessage,
  setPendingMessageIfAbsent,
  listConnectors: listConnectorOptions,
  getPreferredConnector: async (userId, botName) =>
    (await getChatPreferences(userId, botName)).preferredConnectorId,
  getConnector,
  getThreadById,
  updateThreadConnector,
  findOrCreateConversation: (params) => chatState.findOrCreateBotConversation(params),
};
let askChatDeps: AskChatDeps = defaultAskChatDeps;

/** How many `-2`, `-3`… disambiguators a `forceNew` escalation walks before
 *  giving up (bounded — each step is a `findThreadByName` round-trip). */
const ASK_CHAT_NAME_ATTEMPTS = 50;

/** The 409 for a thread that is a wiki page's Discuss thread (Discuss v2, D7):
 *  never seeded, never handed back; the client's `nameTaken` path offers only a
 *  new thread. */
const wikiThreadTaken = {
  nameTaken: true,
  error: "That thread is a wiki page's discussion — ask on its page in the wiki reader, or start a new thread.",
} as const;

/** Test-only: override (pass a partial) or reset (no arg) the ask→chat deps. */
export function __setAskChatDepsForTest(over?: Partial<AskChatDeps>): void {
  askChatDeps = over ? { ...defaultAskChatDeps, ...over } : defaultAskChatDeps;
}

/** Why a wiki has no chat target. Each maps 1:1 onto one of the POST's existing
 *  400 bodies, whose exact strings are pinned by tests — the POST spells the
 *  message, this only says which one. */
export type AskChatTargetFailure = "unknown_bot" | "bot_gone" | "needs_bot";

/** Resolved chat target for a wiki: which bot the thread lands on, that bot's
 *  users, and the `bot_default_user` mapping when it names one of them. */
export type AskChatTarget =
  | {
      ok: true;
      botConfig: BotConfig;
      /** Every discovered bot. Shipped by `GET /api/wiki/chat-target` on BOTH
       *  branches now: the failure branch renders the mandatory picker from it,
       *  and the ok branch feeds the advanced-section bot OVERRIDE (a resolved
       *  wiki's escalation can be re-pointed at another bot per-click). */
      bots: { name: string }[];
      users: { id: string; name: string }[];
      /** The bot's `bot_default_user`, **only when it is a member of `users`**.
       *  A stale mapping pointing at a user this bot no longer has resolves to
       *  null rather than a picked id nothing can honor. */
      defaultUserId: string | null;
    }
  | { ok: false; reason: AskChatTargetFailure; bots: { name: string }[] };

/**
 * Which bot a wiki's chat escalation belongs to, plus its users.
 *
 * Shared by `POST /api/wiki/ask/chat` and `GET /api/wiki/chat-target` — one
 * implementation, so the endpoint the popover prefills from can never disagree
 * with the endpoint that does the work.
 *
 * Bot routing (unchanged, see the POST): explicit override → the wiki's owner →
 * a standalone wiki's synthesis-bot pin → `needs_bot`.
 *
 * **Deliberate deviation from the POST's old inline code:** the mapping is
 * resolved unconditionally rather than only when the bot has >1 user. That is
 * one extra cheap query on the sole-user path and it is what lets the GET
 * prefill a user picker; the membership filter above keeps it from changing any
 * decision the sole-user path used to make (which never consulted the mapping).
 */
export async function resolveAskChatTarget(
  entry: { name: string; source: string; synthesisBot?: string },
  wantedBot: string,
  deps: AskChatDeps,
): Promise<AskChatTarget> {
  const allBots = deps.discoverBots();
  const bots = allBots.map((b) => ({ name: b.name }));
  const findBot = (name: string): BotConfig | undefined =>
    allBots.find((b) => b.name.toLowerCase() === name.toLowerCase());

  let botConfig: BotConfig | undefined;
  if (wantedBot) {
    botConfig = findBot(wantedBot);
    if (!botConfig) return { ok: false, reason: "unknown_bot", bots };
  } else if (entry.source === "bot") {
    botConfig = findBot(entry.name);
    if (!botConfig) return { ok: false, reason: "bot_gone", bots };
  } else {
    // Pin, validated against discovered bots — a pin naming no bot falls through
    // to `needs_bot` (same "warn + ignore" posture as `resolveWikiSynthesisBot`),
    // never to an arbitrary pick.
    const pin = typeof entry.synthesisBot === "string" ? entry.synthesisBot.trim() : "";
    botConfig = pin ? findBot(pin) : undefined;
    if (!botConfig) return { ok: false, reason: "needs_bot", bots };
  }

  // Concurrent: the two queries are independent, and this runs on every popover
  // open as well as on every escalation.
  const [chatConfig, mapped] = await Promise.all([
    deps.loadChatConfig(botConfig.name),
    // A `bot_default_user` lookup is a CONVENIENCE — it resolves the multi-user
    // case without a picker. Making it unconditional (so the GET can prefill)
    // also handed every sole-user escalation a brand-new way to 500, on a query
    // that path never needed. Degrade to "no mapping", which is a state the
    // callers already handle.
    deps.getBotDefaultUser(botConfig.name).catch((err: unknown) => {
      log.warn("Wiki chat target: bot_default_user lookup failed for {bot}: {error}", {
        bot: botConfig!.name,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }),
  ]);
  const users = (chatConfig?.users ?? []).map((u) => ({ id: u.id, name: u.name }));
  const defaultUserId = mapped && users.some((u) => u.id === mapped) ? mapped : null;
  return { ok: true, botConfig, bots, users, defaultUserId };
}

/** The message each {@link AskChatTargetFailure} carries. ONE spelling, shared by
 *  the POST's 400 bodies and the GET's `error` field — the two had already drifted
 *  (the POST's `needs_bot` copy names the escalation, the GET's named the popover)
 *  while the tests pinned both. */
export function askChatTargetErrorMessage(
  reason: AskChatTargetFailure,
  wikiName: string,
  wantedBot: string,
): string {
  if (reason === "unknown_bot") return `Unknown bot "${wantedBot}"`;
  if (reason === "bot_gone") return `Bot "${wikiName}" is no longer configured`;
  return (
    `The "${wikiName}" wiki belongs to no bot, so there is no chat to continue in ` +
    "— pass an explicit bot to escalate anyway."
  );
}

/** Injectable deps for {@link fetchSavedNotes} — the DB/embedding fns are passed
 *  in so the helper unit-tests with hanging/throwing fakes (the route passes the
 *  real imports). */
export interface SavedNotesDeps {
  botName: string;
  question: string;
  getBotDefaultUser: (botName: string) => Promise<string | null>;
  generateEmbedding: (text: string) => Promise<number[] | null>;
  searchMemoriesHybrid: (
    userId: string,
    query: string,
    embedding: number[] | null,
    limit: number,
    botName?: string,
    tags?: string[],
  ) => Promise<{ content: string }[]>;
}

/**
 * The reader's saved wiki notes for an Ask/Explain question: resolve the wiki's
 * synthesis bot's `bot_default_user`, embed the question, and run a `wiki-note`-
 * tag-scoped hybrid memory search (cap 5). NEVER rejects — any failure ⇒ `[]`.
 *
 * Null-embedding guard (load-bearing): bail to `[]` when `generateEmbedding`
 * returns null. `searchMemoriesHybrid` falls back to an UNFILTERED FTS search on a
 * null embedding (it has no tags param), which would inject general chat memories
 * under the saved-notes label — so no notes beat mislabeled notes. No mapping for
 * the bot ⇒ `[]` (injection skipped silently, same as Remember's owner rule).
 */
export async function fetchSavedNotes(deps: SavedNotesDeps): Promise<{ content: string }[]> {
  try {
    const userId = await deps.getBotDefaultUser(deps.botName);
    if (!userId) return [];
    const embedding = await deps.generateEmbedding(deps.question);
    if (!embedding) return []; // null-embedding guard — no notes beat mislabeled notes
    return await deps.searchMemoriesHybrid(userId, deps.question, embedding, 5, deps.botName, [
      "wiki-note",
    ]);
  } catch {
    return [];
  }
}

/** {@link fetchSavedNotes} → {@link buildSavedNotesBlock}. Never rejects (the
 *  fetch catches; the builder is pure). null when there are no saved notes. */
export async function fetchSavedNotesBlock(deps: SavedNotesDeps): Promise<string | null> {
  return buildSavedNotesBlock(await fetchSavedNotes(deps));
}

/**
 * Cache decision for `/api/wiki/digest`: reuse a cached digest only when it's
 * present, the caller didn't ask for a refresh, and its `logMtimeMs` still
 * matches the wiki's current `log.md` mtime. Pure so the mtime-match / refresh-
 * bypass rules are unit-testable without a connector run.
 */
export function digestCacheDecision(
  cached: WikiDigest | undefined,
  logMtimeMs: number,
  refresh: boolean,
): "hit" | "regenerate" {
  if (refresh) return "regenerate";
  if (cached && cached.logMtimeMs === logMtimeMs) return "hit";
  return "regenerate";
}

/**
 * The `/api/wiki/explain` preflight decision chain, extracted as a pure function
 * so the "does an explainer page preflight out?" behavior is unit-testable (a
 * status-only route assertion can't prove it — both the old and new paths return
 * 200 and reading the body drives the unreachable synthesis path). Mirrors the
 * staged Ask/Similar checks: unknown wiki → no collections → unloadable index →
 * unknown page. Explainer pages are NOT a preflight error — they are excerpted via
 * `htmlToText` like markdown. The route resolves `index`/`meta` ONLY on the happy
 * path (unknown wiki / no collections short-circuit before any filesystem touch),
 * so a null `index`/`undefined` meta from an earlier short-circuit is never
 * reached by the later branches. A missing/unreadable file is NOT a preflight
 * error either — it degrades via `readWikiPage ?? ""` exactly like the md branch.
 */
/**
 * The "this reference resolves to no page" sentence, quoting whichever
 * reference(s) the caller actually sent. **The ONE spelling** — every 404 body
 * and every SSE preflight `app_error` in this file goes through it, so the
 * reader cannot get two different sentences for one condition (it used to be
 * three: this, a lowercase period-less `pageRefLabel` variant on the integrate
 * routes, and a hand-spelled copy inside `/api/wiki/ask/chat`).
 *
 * Kept byte-identical for a name-only call — that is what every pre-relPath
 * client, and every existing test, still sends — and only widened when a
 * `relPath` rode along, where naming the stem alone described a lookup the route
 * did not make.
 */
export function noPageMessage(relPath: string | undefined, page: string): string {
  const rel = (relPath ?? "").trim();
  if (!rel) return `No wiki page named "${page}".`;
  return `No wiki page for relPath "${rel}"${page ? ` or name "${page}"` : ""}.`;
}

export function resolveExplainPreflight(input: {
  wiki: string;
  unknownWiki: boolean;
  entry: WikiRegistryEntry | undefined;
  index: WikiIndex | null;
  meta: WikiPageMeta | undefined;
  page: string;
  /** The exact wiki-relative path the caller sent, when it sent one — quoted in
   *  the unresolvable-page message so it names the lookup that was made. */
  relPath?: string;
}): string | null {
  const { wiki, unknownWiki, entry, index, meta, page, relPath } = input;
  if (unknownWiki || !entry) return `No wiki configured for "${wiki || "(none)"}".`;
  if ((entry.collections ?? []).length === 0) return "No search collection connected for this wiki.";
  if (!index) return "wiki directory not found";
  if (!meta) return noPageMessage(relPath, page);
  return null;
}

/**
 * The `/api/wiki/factcheck` preflight decision chain, extracted as a pure function
 * for the same reason `resolveExplainPreflight` was — and, since the claim-retry
 * route (`GET /api/wiki/factcheck/claim`) runs the identical chain, so that the
 * load-bearing web-tools-connector check cannot drift between two copies.
 *
 * Differs from Explain's in exactly two ways: fact-check is corpus-independent, so
 * there is NO collections check; and it needs a connector with web tools, so it
 * ADDS one. Order is preserved from the original inline chain: unknown wiki →
 * unloadable index → unknown page → non-web connector. The connector term is
 * guarded on `botConfig` being present — a bot-less wiki is not a connector
 * problem, and the scaffold reports it as the "no bots configured" app_error
 * instead (the route resolves `index`/`meta` only on the happy path, so a null
 * index / undefined meta from an earlier short-circuit is never reached below).
 *
 * Explainer pages are NOT a preflight error (they are reduced via `htmlToText`),
 * and a missing/unreadable file is not either — it degrades to an empty body.
 */
export function resolveFactcheckPreflight(input: {
  wiki: string;
  unknownWiki: boolean;
  entry: WikiRegistryEntry | undefined;
  index: WikiIndex | null;
  meta: WikiPageMeta | undefined;
  page: string;
  /** See `resolveExplainPreflight`. */
  relPath?: string;
  botConfig: BotConfig | null | undefined;
}): string | null {
  const { wiki, unknownWiki, entry, index, meta, page, relPath, botConfig } = input;
  if (unknownWiki || !entry) return `No wiki configured for "${wiki || "(none)"}".`;
  if (!index) return "wiki directory not found";
  if (!meta) return noPageMessage(relPath, page);
  if (botConfig && !connectorCapabilities(botConfig).supportsWebTools) {
    return (
      `This wiki's bot (${botConfig.name}) can't run web fact-checks — its connector has no web tools. ` +
      `Point the wiki at a claude-cli or claude-sdk bot.`
    );
  }
  return null;
}

/**
 * Preflight for `POST /api/wiki/share` — the decision chain whose failures become
 * an `app_error` on the committed stream (never a 5xx, matching Ask/Explain/
 * fact-check).
 *
 * Deliberately SHORTER than `resolveFactcheckPreflight`: share needs no
 * collections (it summarizes one page, it retrieves nothing) and no web-tools
 * connector (the web pair is fenced OFF — see `SHARE_EXCLUDED_TOOLS`), so any
 * connector can write a post. The bot-less case is the scaffold's own
 * `noBotMessage`, so it is not repeated here.
 *
 * Explainer pages are NOT an error — they go through `prepareExplainerBody`.
 */
export function resolveSharePreflight(input: {
  wiki: string;
  unknownWiki: boolean;
  entry: WikiRegistryEntry | undefined;
  index: WikiIndex | null;
  meta: WikiPageMeta | undefined;
  page: string;
  /** See `resolveExplainPreflight`. */
  relPath?: string;
}): string | null {
  const { wiki, unknownWiki, entry, index, meta, page, relPath } = input;
  if (unknownWiki || !entry) return `No wiki configured for "${wiki || "(none)"}".`;
  if (!index) return "wiki directory not found";
  if (!meta) return noPageMessage(relPath, page);
  return null;
}

/**
 * Model seam for `POST /api/wiki/share`, threaded into `ShareSseOptions.oneShot`.
 *
 * Null in production (the runner then uses the real `executeOneShot`). It exists
 * so a route test can drive the HAPPY path — body prep → prompt assembly → stream
 * → `done` → slot release — which is otherwise unreachable without spending a
 * real model call, and was therefore the one part of this route with no coverage.
 */
let shareOneShot: typeof executeOneShot | null = null;

/** Model seam for `POST /api/wiki/walkthrough` — Share's {@link shareOneShot}. */
let walkthroughOneShot: typeof executeOneShot | null = null;

/** Test-only: install (or clear, with no arg) the walkthrough one-shot. */
export function __setWalkthroughOneShotForTest(fn?: typeof executeOneShot): void {
  walkthroughOneShot = fn ?? null;
}

/** Test-only: install (or clear, with no arg) the share one-shot. */
export function __setShareOneShotForTest(fn?: typeof executeOneShot): void {
  shareOneShot = fn ?? null;
}

/**
 * Should a fact-checked page carry INLINE `<Fact>`/`<FactCheck>` annotations?
 *
 * This is a **policy** predicate, not a capability one. `renderWikiHtml` is
 * extension-agnostic, so a `.md` page would render the component pair in the
 * reader just fine — but a `.md` page is also read as raw markdown outside the
 * reader (GitHub, an editor), where the JSX-ish tags would show as literal text.
 * So `.md` pages deliberately keep the `> [!factcheck]` blockquote form and get
 * NO inline wrappers; native `.mdx` pages are reader-rendered by convention and
 * are the only annotated form.
 *
 * The `type !== "explainer"` term is belt-and-braces: a real explainer is `.html`
 * on disk and can never satisfy the extension test. It stays so a future
 * type/extension mismatch can't quietly opt an explainer in.
 */
export function isAnnotatablePage(relPath: string, type: string): boolean {
  return type !== "explainer" && relPath.endsWith(".mdx");
}

/**
 * The strip and its measurement in ONE pass: the stripped body, plus how many
 * marks that strip ACTUALLY removed from these exact bytes. The ONE measurement
 * behind {@link supersededMarksNote}, so the ➕ append route and integrate PROPOSE
 * can never report different numbers for the same page — and, more importantly,
 * so neither can report a number its own write disproves.
 *
 * `removed` means "marks removed by this write", nothing narrower. That INCLUDES
 * a `<Fact>` quoted inside the previous `<!-- factcheck -->` region (a `Was:` line,
 * a hand-edit): the strip runs over the whole body, so the tag really does come
 * off — the fact that the region is then replaced wholesale doesn't unremove it.
 *
 * It is a delta rather than a bare `countFactWrappers(current)` because the count
 * and the strip must be derived from ONE evaluation, not from two calls a reader
 * has to prove equivalent. The old spelling took the count over a
 * `stripFactcheckBlock`ped body while the strip ran on the full one, and the two
 * disagree whenever removing the sentinel region changes FENCE PARITY:
 * `buildFactcheckAppendix` does not balance fences, so an appendix quoting an
 * unterminated ``` opens a CommonMark fence that runs to EOF and makes every mark
 * below it documentation. The strip then removes 0 while the count answered 2, and
 * the note, the log.md line and the commit subject all claimed a deletion the file
 * disproved.
 */
export function stripSupersededMarks(current: string): { body: string; removed: number } {
  const body = stripFactWrappers(current);
  return { body, removed: countFactWrappers(current) - countFactWrappers(body) };
}

/**
 * The SUPERSEDE rule made visible, in ONE spelling for the two fact-check write
 * routes that report it — integrate PROPOSE and the ➕ append route. (Integrate
 * APPLY strips too, but re-measures rather than reporting; the proposal the human
 * accepted already carried the note.) A RUN-level note, so a shrinking claim set
 * never reads as marks silently disappearing off the page.
 *
 * "marks", not "inline marks": a `<Fact>` owning its whole line is claimed by the
 * BLOCK parser and renders as a left rail rather than an underline (see
 * `src/web/CLAUDE.md`), and those count here too.
 *
 * The lead is a participial noun phrase with no finite verb — deliberately, since
 * the two callers sit on opposite sides of the write: integrate PROPOSE renders it
 * in a preview of a write that has not happened, ➕ returns it from one that has.
 * "N marks … superseded" is true read either way; "were superseded" or "will be"
 * would be false for one of them. `tail` is per route for the same reason the lead
 * is shared: the two writes leave the page in different states — integrate re-marks
 * it from this run's claims, while ➕ changes no prose and so removes the marks
 * without replacing them.
 *
 * Zero ⇒ undefined, i.e. no field at all: "0 superseded" is a sentence about an
 * event that did not happen.
 */
export function supersededMarksNote(count: number, tail: string): string | undefined {
  if (count <= 0) return undefined;
  return `${count} mark${count === 1 ? "" : "s"} from a previous check superseded — ${tail}`;
}

/**
 * Project → number of pages carrying it, for the listing's Project facet. Pages
 * with no project contribute nothing (they are the facet's "everything else",
 * which the client derives from the page rows it already has). A wiki declaring
 * no project rule yields `{}`.
 */
export function projectCounts(pages: readonly WikiPageMeta[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const p of pages) {
    if (!p.project) continue;
    counts[p.project] = (counts[p.project] ?? 0) + 1;
  }
  return counts;
}

/**
 * Connections' issue rows, index-local half (key, relations, page count,
 * covering plans), for a page with issue refs on a wiki with a tracker; `{}`
 * otherwise. `issueStampable` rides with them so a page whose only keys are
 * link-only (no deferred fetch) can still offer Link — never on a non-markdown
 * page, which the Stamp route refuses.
 */
function issueRowsField(
  index: WikiIndex,
  meta: WikiPageMeta,
  stampable: () => boolean,
): { issueRows?: IssueRow[]; issueStampable?: boolean } {
  const rows = issueRowsFor(meta, index.issueKeys, index.readerConfig?.trackers ?? []);
  return rows.length ? { issueRows: rows, issueStampable: /\.mdx?$/i.test(meta.relPath) && stampable() } : {};
}

/** `{ trackers: [{id, label}] }` for a wiki with a tracker, `{}` otherwise. */
function trackersField(trackers: readonly TrackerConfig[] | undefined): { trackers?: { id: string; label: string }[] } {
  const out = (trackers ?? []).flatMap((t) => {
    const a = trackerAdapter(t.id);
    return a ? [{ id: a.id, label: a.label }] : [];
  });
  return out.length ? { trackers: out } : {};
}

/** Listing shape sent to the client — meta plus connection counts for sorting. */
export interface WikiPageListing extends WikiPageMeta {
  linkCount: number;
  backlinkCount: number;
}

/** `movesWaiting` means something: `wikiName` takes answers and an owner is set,
 *  both for this route and for the build that counted (`config.wikiAnswers` is
 *  injectable, the index reads its own), so a lone owner can never paint a 0. */
export function waitsCountedFor(wikiName: string | undefined, cfg: WikiAnswerConfig, index: Pick<WikiIndex, "waitOwnerSet">): boolean {
  return !!index.waitOwnerSet && waitOwnerFrom(cfg) !== null && wikiTakesAnswers(wikiName, cfg);
}

/** Exported for `trackers/store-issues.test.ts`, which drives the real
 *  compaction rather than restating it. */
export function toListing(
  index: WikiIndex,
  meta: WikiPageMeta,
  opts: { includeDesc?: boolean; includeProvenance?: boolean; includeCull?: boolean; includeWork?: boolean; includeWaits?: boolean } = {},
): WikiPageListing {
  // `desc` + `pubDate` are stripped by default: they are page-body fields no
  // LISTING consumer reads, and on jarvis they add ~100 KB to the hot
  // `/api/wiki/pages` payload.
  //
  // Nothing may join (or leave) this strip list without checking ALL FOUR
  // callers, because they share this one function:
  //   1. `/api/wiki/pages`      — the hot listing. Strip.
  //   2. `/api/wiki/page` meta  — the single page the reader has open.
  //   3. `/api/wiki/page`'s `listings()` — the outgoing/backlink ARRAYS on that
  //      same response, which are link-heavy pages' bulk. Strip.
  //   4. `/api/wiki/page`'s and `/api/wiki/related`'s `related` rows
  //      (`relatedRows`) — caller 3's shape plus `why`/`strength`/`signals`. Strip.
  //      `movedWith` rows are this shape too, with `movedN`.
  // So a field stripped for payload size (e.g. `status_note`) also goes out of
  // reach of the reader, and a field opted IN for caller 2 must not be opted in
  // for callers 3 or 4, which would re-bloat exactly the pages this strip protects.
  //
  // `includeDesc` is that opt-in, passed ONLY by caller 2: the "💬 Discuss"
  // popover shows the open page's first prose line as a question HINT, and the
  // single-page response is the only place the reader's own page arrives.
  // `pubDate` stays Atlas-only (`GET /api/wiki/atlas` reads it directly off the
  // index, never through here).
  //
  // `includeProvenance` is the SECOND opt-in, passed only by caller 2 for the
  // same reason: `sessions`/`prs`/`sessions_backfilled` are page-body facts the
  // reader's provenance strip renders for the ONE open page, and a session id is
  // ~45 bytes on a listing nothing renders them in. `jira` is deliberately NOT
  // in this strip — it is a listing FACET (the `project` twin), so the hot
  // payload is exactly where it has to be.
  //
  // `prRefs` is stripped on EVERY caller and opted in by NONE — not even
  // `includeProvenance`. It is the INPUT to `computeRelated` (`src/wiki/related.ts`),
  // which runs server-side on caller 2 and answers with `related[]`; each of
  // those rows carries the refs it SHARES with the open page in
  // `signals.prs`, so shipping each page's raw list would be a dozen refs per
  // page that nothing renders.
  //
  // `children` is stripped on EVERY caller and opted in by none: the rail
  // rebuilds every group from the `parent` links of the pages the facets left on
  // screen, so a server-side child list is payload nothing may believe (and a
  // second spelling of the same relation to keep in step). `parent`/`pairedBy`
  // DO ride along — they are what the rail reads, one short string each.
  //
  // `series`/`seriesLabel` ride the rest spread on EVERY caller and are
  // deliberately NOT in the provenance opt-in: the rail's Series fold is a
  // LISTING grouping, the `project` twin, so the hot payload is exactly where
  // they have to be. Two short strings per page — and `seriesLabel` sits on ONE
  // page per series, so naming a fold costs nothing per member.
  //
  // `issues` (set only on a wiki with a tracker) rides callers 1, 3 and 4 in its
  // COMPACT form (`compactIssues`: only keys that count — not `link`/`mention`
  // alone — with the `mention` relation dropped), because the rail's pills and
  // the Jira facet read it. Caller 2 opts the whole list in through
  // `includeProvenance`: the demoted keys are a fact about the one open page.
  //
  // `culled` rides the rest spread on EVERY caller: the rail, Activity and
  // the Connections rows all read it, and it is one boolean on the few pages
  // that carry it. `cullReason` (free prose, up to a paragraph) and the resolved
  // `supersededBy` are what the open page's banner renders, so they are the
  // THIRD opt-in, `includeCull`, passed by caller 2 alone.
  //
  // `movesYou` (the open steps in the body's `<NextMoves>` `you` lanes) rides
  // the rest spread on EVERY caller: one number, set only on a page that has
  // any, read by the rail's ✋ row flag and "waiting on you" chip. The client,
  // not this function, hides those two on a shared instance (nais).
  //
  // `movesWaiting` and `waitingSince` are the FIFTH opt-in, `includeWaits`, passed
  // by caller 1 alone and never on the read slice. Stripping is the default
  // because they cannot just be hidden client-side as `movesYou` is: the count
  // applies the owner's group membership, so a pod reader comparing it with a
  // page's `q-for` line learns the group, and membership never leaves the server
  // (`lane-roles.ts`). The slice serves no work map, so it has no reader for them.
  //
  // `work` (the page's session events, `work-focus.ts`) is the FOURTH opt-in,
  // `includeWork`, passed by callers 1 and 2: the rail scores from the listing
  // and the article header reads the open page's meta, while the outgoing,
  // backlink and related rows (3 and 4) render no work — Related swaps in the
  // listing's fields client-side (`freshenRelated`).
  //
  // `owns`, `related`, `relatedSkipped` and `relatedAmbiguous` are INDEX-ONLY,
  // stripped on every caller and opted in by none: the work-thread evidence
  // (`index.work.evidence`) is the one reader, and it ships its own witnesses.
  //
  // `summary` (a source stub's Jira summary) is stripped on every caller: it
  // already rides `displayTitle` (`<key> · <summary>`). `rawType` rides along.
  const {
    desc,
    summary,
    pubDate,
    sessions,
    prs,
    prRefs,
    sessionsBackfilled,
    children,
    issues,
    cullReason,
    supersededBy,
    work,
    owns,
    related,
    relatedSkipped,
    relatedAmbiguous,
    movesWaiting,
    waitingSince,
    ...rest
  } = meta;
  void pubDate;
  void summary;
  void children;
  void prRefs;
  void owns;
  void related;
  void relatedSkipped;
  void relatedAmbiguous;
  const listedIssues = opts.includeProvenance ? issues : compactIssues(issues);
  return {
    ...rest,
    ...(listedIssues ? { issues: listedIssues } : {}),
    ...(opts.includeDesc && desc ? { desc } : {}),
    ...(opts.includeProvenance
      ? {
          ...(sessions ? { sessions } : {}),
          ...(prs ? { prs } : {}),
          ...(sessionsBackfilled ? { sessionsBackfilled } : {}),
        }
      : {}),
    ...(opts.includeCull
      ? { ...(cullReason ? { cullReason } : {}), ...(supersededBy ? { supersededBy } : {}) }
      : {}),
    ...(opts.includeWork && work ? { work } : {}),
    ...(opts.includeWaits ? { ...(movesWaiting ? { movesWaiting } : {}), ...(waitingSince ? { waitingSince } : {}) } : {}),
    linkCount: index.outgoing.get(normalizeRelPath(meta.relPath))?.length ?? 0,
    backlinkCount: index.backlinks.get(normalizeRelPath(meta.relPath))?.length ?? 0,
  };
}

/**
 * Freshness date (`YYYY-MM-DD`) per wiki, for the picker labels. Derived from the
 * newest `## [date]` header in `log.md` (a bounded read) so it matches the dates
 * the digest shows and doesn't drift a day near midnight the way the file's mtime
 * (a wall-clock instant rendered in UTC) does. Falls back to `log.md`'s mtime
 * date when no header parses, then to the newest page date from the (TTL-cached)
 * index when there's no `log.md` at all. Wikis with none are omitted (no date).
 */
async function computeWikiFreshness(
  registry: WikiRegistryEntry[],
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(
    registry.map(async (entry) => {
      const headerDate = await newestLogEntryDate(entry.root);
      if (headerDate) {
        out[entry.name] = headerDate;
        return;
      }
      // Log exists but no parseable header — fall back to its mtime date.
      const mtime = await readLogMtimeMs(entry.root);
      if (mtime !== null) {
        out[entry.name] = new Date(mtime).toISOString().slice(0, 10);
        return;
      }
      // No log.md — fall back to the newest page date from the index. Wikis with
      // no frontmatter at all (mimir) only have mtime, so consider both.
      const index = await getWikiIndex({ root: entry.root });
      if (!index) return;
      let newest = "";
      for (const p of index.pages) {
        const mtimeDate = p.mtimeMs ? new Date(p.mtimeMs).toISOString().slice(0, 10) : "";
        const d = p.updated || p.created || "";
        const best = d > mtimeDate ? d : mtimeDate;
        if (best > newest) newest = best;
      }
      if (newest) out[entry.name] = newest;
    }),
  );
  return out;
}

/**
 * Fetch each collection's reader include/exclude regex patterns from huginn's
 * `GET /api/collections`, keyed by collection name. Degrade-tolerant and
 * best-effort: an unreachable huginn, or an OLDER huginn whose response lacks the
 * pattern fields, yields an empty map — the coverage pure layer then skips the
 * excludedByRule partition and meta pages stay in `missing` (documented degrade).
 * Only entries carrying BOTH pattern arrays are kept (no hardcoded pattern copies
 * live in muninn — the denylist is sourced entirely from huginn's manifests).
 */
async function fetchCollectionPatterns(
  knowledgeApiUrl: string,
): Promise<Map<string, CollectionPatterns>> {
  const out = new Map<string, CollectionPatterns>();
  try {
    const data = await fetchKnowledgeApi(knowledgeApiUrl, "/api/collections", { timeoutMs: 10_000 });
    const collections = (data?.collections ?? []) as Record<string, unknown>[];
    for (const c of collections) {
      const name = c?.name;
      const inc = c?.includePatterns;
      const exc = c?.excludePatterns;
      if (typeof name === "string" && Array.isArray(inc) && Array.isArray(exc)) {
        out.set(name, {
          includePatterns: inc.filter((p): p is string => typeof p === "string"),
          excludePatterns: exc.filter((p): p is string => typeof p === "string"),
        });
      }
    }
  } catch (err) {
    log.warn("Index-coverage: /api/collections patterns fetch failed: {error}", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return out;
}

/**
 * GET huginn's `/api/collections/<c>/update-status` for one collection, normalizing
 * the outcome for the pure status assembler. An unexpected/absent status value or a
 * failed fetch maps to `error` (⇒ the client-facing `unknown` state). Never throws.
 */
async function getCollectionUpdateStatus(
  knowledgeApiUrl: string,
  collection: string,
): Promise<StatusOutcome> {
  try {
    const data = await fetchKnowledgeApi(
      knowledgeApiUrl,
      `/api/collections/${encodeURIComponent(collection)}/update-status`,
      { timeoutMs: 10_000 },
    );
    const status = data?.status;
    if (status === "idle" || status === "running" || status === "succeeded" || status === "failed") {
      return {
        kind: "ok",
        status,
        error: typeof data?.error === "string" ? data.error : undefined,
      };
    }
    return { kind: "error", error: `unexpected status: ${String(status)}` };
  } catch (err) {
    return { kind: "error", error: err instanceof Error ? err.message : String(err) };
  }
}

/** How often the read slice honours an HTTP `?refresh=1` per root. 15 s: one
 *  rebuild (~0.4 s for the 422-page kode-wiki, measured 2026-09-29) per 15 s
 *  caps a looping caller at ~3 % of the event loop. In-process `refresh: true`
 *  callers (programmatic writers) are not throttled. */
export const WIKI_HTTP_REFRESH_MIN_INTERVAL_MS = 15_000;

/** `computeRelated`'s decisions as listing rows — `toListing` (caller 4 of its
 *  strip list) plus `why`, `strength` and `signals`. Shared by `/api/wiki/page`
 *  and `/api/wiki/related`, so the two answer one row shape. */
function relatedRows(index: WikiIndex, refs: RelatedRef[]) {
  return refs.flatMap((r) => {
    const m = index.resolveRelPath(r.relPath);
    return m ? [{ ...toListing(index, m), why: r.why, strength: r.strength, signals: r.signals }] : [];
  });
}

/** `/api/wiki/related`'s `limit`: digits only, clamped to 1–`RELATED_HOP_LIMIT_MAX`;
 *  anything else (absent, empty, signed, fractional, `1e3`, `0x10`, `5abc`) is
 *  the default. A prefix parse read `1e3` as 1 and `5abc` as 5. */
export function parseRelatedHopLimit(raw: string | undefined): number {
  if (raw === undefined || !/^\d+$/.test(raw)) return RELATED_HOP_LIMIT_DEFAULT;
  return Math.min(RELATED_HOP_LIMIT_MAX, Math.max(1, Number(raw)));
}

/** The page extensions an extensionless `exclude` is tried with, in the store's
 *  same-stem precedence order. */
const EXCLUDE_EXTENSIONS = [".md", ".mdx", ".html"] as const;

/**
 * `/api/wiki/related`'s `exclude`: a relPath as the listing spells it
 * (case-insensitive), the same relPath without its extension, or a folder-less
 * STEM that exactly one non-attachment page has. Never a title or an alias —
 * `index.resolve` matches both, and cut a page by its title. `undefined` when
 * none of those finds a page.
 */
export function resolveExcludeRef(index: WikiIndex, raw: string): WikiPageMeta | undefined {
  const ref = raw.trim();
  if (!ref) return undefined;
  const exact = index.resolveRelPath(ref);
  if (exact) return exact;
  if (!/\.(md|mdx|html)$/i.test(ref)) {
    for (const ext of EXCLUDE_EXTENSIONS) {
      const hit = index.resolveRelPath(ref + ext);
      if (hit) return hit;
    }
  }
  // A page name carries no folder, so a ref with one matches no stem below.
  const key = stemKey(ref);
  let only: WikiPageMeta | undefined;
  for (const p of index.pages) {
    // An attachment (an `.html` paired to its page) is part of that page, not
    // a page of its own; a superseded page is a page.
    if (p.parent && p.pairedBy !== "superseded") continue;
    if (stemKey(p.name) !== key) continue;
    if (only) return undefined;
    only = p;
  }
  return only;
}

/** The whole wiki surface — the read slice plus everything else — which is
 *  what the `default` profile registers (as the `wiki-read` and `wiki` groups).
 *  Kept as one call for the route tests, which drive the full surface on a
 *  bare `Hono`. */
export function registerWikiRoutes(
  app: Hono,
  config: Config,
  provenanceCtxOverride?: ProvenanceContext,
  framesRoot?: string,
): void {
  registerWikiReadRoutes(app, config, provenanceCtxOverride, framesRoot);
  registerWikiToolRoutes(app, config, provenanceCtxOverride);
}

/** Dashboard /wiki reader: a named knowledge wiki as a browsable site.
 *  `?wiki=<name>` selects which wiki (bot wikis + `WIKI_EXTRA` standalone wikis);
 *  `?bot=<name>` is a legacy alias. A bare `/wiki` renders the default wiki
 *  (jarvis if registered, else the first) — unless `WIKI_DIR` is set, which
 *  stays an explicit legacy override with no wiki claimed in the picker.
 *
 *  The READ SLICE (`wiki-read` group): only what a reader needs to list and
 *  render a page — the page and its hashed script and stylesheet, the listing, one page, its provenance block,
 *  explainer HTML and graph mode. No route here writes or spends a model call.
 *  Two make bounded GET fan-outs: `/api/wiki/page/provenance` asks huginn's
 *  jira-issues corpus about a page's `jira:` keys and claude-usage about its
 *  sessions (when `CLAUDE_USAGE_URL` is set), and `/api/wiki/graph` does both
 *  on a tracker wiki — all under one `PROVENANCE_BUDGET_MS` deadline.
 *
 *  It is the one wiki group `MUNINN_PROFILE=nais` keeps. There its GET paths
 *  are in the auth user zone (`WIKI_READ_SLICE_PATHS`, `src/auth/zones.ts`) and
 *  it serves read-only roots only (`wiki-read-scope.ts`), so adding a route here
 *  widens what role `user` can reach on the pod — a route that writes, spends
 *  or sends page text anywhere belongs in {@link registerWikiToolRoutes}. */
export function registerWikiReadRoutes(
  app: Hono,
  config: Config,
  /** Test seam: the provenance join's context. Production passes nothing and
   *  gets {@link defaultProvenanceContext}; a test injects a counting or
   *  throwing ledger so a page-route assertion never depends on whether a real
   *  claude-usage happens to be listening on this machine. */
  provenanceCtxOverride?: ProvenanceContext,
  framesRoot = framesRootDir(),
): void {
  // Built per registration, not per request: `defaultSessionLedgerDeps` closes
  // over the resolved claude-usage base URL. It is stateless, so the tool half
  // building its own is harmless.
  const provenanceCtx = provenanceCtxOverride ?? defaultProvenanceContext(config);
  // Is the rest of the wiki surface registered beside this slice? False under
  // `nais`: the page then renders no control that would reach a dropped route.
  const profile = config.profile ?? resolveServingProfile();
  const tools = wikiToolsRegistered(profile);
  // Is this slice the whole wiki surface? Then only read-only roots are served,
  // for every role (`wiki-read-scope.ts`).
  const readSliceOnly = servesWikiReadSliceOnly(profile);

  // Graph mode's read: it walks one registered wiki's index.
  registerWikiGraphRoute(app, provenanceCtx, readSliceOnly);
  // The areas map (plan muninn-fag-wiki-areas, P6a): a local file read, the
  // owner's «Without me» name left out under the slice.
  registerWikiAreasRoute(app, config, readSliceOnly);
  // The pod's slim effort file (plan muninn-wiki-rail-tabs, slice 5), in the
  // work-map GET's shape: the rail, head card and effort page read it.
  registerWikiEffortsRoute(app, config, readSliceOnly);

  // The HTTP `?refresh=1` bound. Under the read slice every team member reaches
  // the listing, and a rescan is a full index build on the event loop; there
  // it is honoured at most once per root per `WIKI_HTTP_REFRESH_MIN_INTERVAL_MS`
  // and otherwise answered from the cache. On the full surface only the
  // operator reaches it (the client throttles each tab to one per 30 s), and
  // the e2e suites rewrite fixtures behind the server and rescan within
  // seconds, so it is not throttled there. In-process `refresh: true` callers
  // (writers, the mirror) never pass through here.
  const lastHttpRefresh = new Map<string, number>();
  const httpRefreshHonored = (root: string): boolean => {
    if (!readSliceOnly) return true;
    const now = Date.now();
    const last = lastHttpRefresh.get(root);
    if (last !== undefined && now - last < WIKI_HTTP_REFRESH_MIN_INTERVAL_MS) return false;
    lastHttpRefresh.set(root, now);
    return true;
  };

  // gzip, because nothing in front of muninn compresses the page. Scoped to
  // this route: the SSE and JSON routes beside it keep their framing. Called
  // from inside the one GET handler: a second handler or an `app.use` adds a
  // /wiki row that the route-table guards read as a separate route.
  const gzipWikiPage = compress({ encoding: "gzip" });
  const serveWikiPage = async (c: Context): Promise<Response> => {
    const { registry, wiki: selected, envOverride, entry, unknownWiki } = resolveReadRequest(
      readSliceOnly,
      c.req.query("wiki"),
      c.req.query("bot"),
    );
    const wikis = listWikis(registry);
    // The gardener is a bot feature — only bot-source wikis carry proposals —
    // and a profile that drops the tool surface drops the gardener with it.
    const isBotWiki = entry?.source === "bot" && tools;
    // Pending-draft count for the selected bot wiki — drives the "Gardener"
    // header badge. Best-effort: a DB hiccup must not take the reader down.
    let gardenerPending = 0;
    if (selected && isBotWiki) {
      try {
        gardenerPending = await countDraftWikiProposals(selected);
      } catch (err) {
        log.warn("Wiki: draft-proposal count failed for {wiki}: {error}", {
          wiki: selected,
          error: loggedError(err),
        });
      }
    }
    // Is the wiki being rendered registered read-only? Keyed on the ROOT that
    // will actually be served — including the `WIKI_DIR` env-override shape,
    // where there is no entry at all and an `entry`-keyed read would render a
    // page whose client half thinks the wiki is writable while every route 403s.
    // An UNKNOWN name is served from no root at all, so it inherits nothing (see
    // `readonlyCandidateRoot`) — it renders the ordinary unknown-wiki page.
    // Also what the breadcrumb's ⧉ Copy path button copies: the reader is where
    // you decide a page needs an agent, and the path it needs is this root plus
    // the page's relPath. Every registered wiki, not just the one `/plans` reads.
    const servedRoot = readonlyCandidateRoot(entry, unknownWiki);
    const readonlyWiki = servedRoot !== null && isReadonlyWikiRoot(servedRoot);
    const modelWiki = readonlyWiki && isModelWikiRoot(servedRoot);
    const findSelf = findSelfWikiName(registry, entry, servedRoot);
    const findRows = findRowsWikiName(registry, entry, servedRoot);
    // Resolved synthesis bot for the Ask tab's "Answered by …" line — same
    // owner-routing the ask/digest handlers use, computed at render time so
    // the tab can say who will answer before a question is asked. Skipped on a
    // read-only wiki: nothing there will ever answer, so naming a bot (and a
    // "research-bot fallback" origin) describes a call that cannot happen.
    let askBot: { bot: string; connector: string; model: string; origin: "pinned" | "owner" | "fallback" } | null = null;
    if (entry && !readonlyWiki && tools) {
      const { bot, origin } = resolveWikiSynthesisBot(entry, discoverAllBots());
      if (bot) {
        askBot = {
          bot: bot.name,
          connector: bot.connector ?? "claude-cli",
          model: bot.model ?? (process.env.CLAUDE_MODEL || "sonnet"),
          origin,
        };
      }
    }
    // Per-wiki freshness dates for the picker labels (best-effort — a failure
    // just omits dates, never blocks the reader).
    let wikiDates: Record<string, string> = {};
    try {
      wikiDates = await computeWikiFreshness(registry);
    } catch (err) {
      log.warn("Wiki: freshness computation failed: {error}", {
        error: loggedError(err),
      });
    }
    // The memo behind this re-reads the bots only when their files change, on a read-only wiki too.
    warnUnservedStartPages(readSliceOnly);
    const startBox = startBoxFor(entry, sessionRole(c));
    const start = startPageFor(entry?.name);
    if (entry && start && Object.keys(c.req.query()).every((k) => k === "wiki" || k === "bot")) void warmStartSearch(entry, start);
    return c.html(
      await renderWikiPage({
        startBox,
        startSide: startSideFor(c, entry, config),
        ...(await wikiWordsOf(servedRoot)),
        wikis,
        wikiDates,
        selected,
        envOverride,
        unknownWiki,
        gardenerPending,
        gardener: isBotWiki,
        askBot,
        // Read from the ROOT, not `entry.readonly`: the render and the seams then
        // answer the same question the same way even if the memo were stale.
        readonlyWiki,
        modelWiki,
        wikiRoot: servedRoot,
        tools,
        panel: c.req.query("panel") === "1",
        findSelf,
        findRows,
        role: sessionRole(c),
        quizHref: await quizNavHref(config, sessionRole(c)),
      }),
    );
  };
  app.get("/wiki", async (c) => {
    await gzipWikiPage(c, async () => {
      c.res = await serveWikiPage(c);
    });
    return c.res;
  });

  // The reader's script and stylesheet at their content-hashed URLs
  // (`getWikiAssets`): the page links them rather than inlining ~2 MB per load.
  // A hash names one byte sequence, so a hit is immutable for a year (`private`:
  // the route sits behind auth on the pod, so no shared cache should keep it).
  // A stale hash of the same shape gets this build's asset, `no-store`: a page
  // replayed by Back after a restart, or served by the other pod during a surge
  // rollout, names a hash this process never built, and a 404 would leave it
  // unstyled and dead. Any other name is a 404. Gzipped once per process.
  app.get(`${WIKI_ASSET_PREFIX}:file`, async (c) => {
    const { js, css } = await getWikiAssets();
    const exact = c.req.path === js.path ? js : c.req.path === css.path ? css : null;
    const shape = /^wiki\.[0-9a-f]{16}\.(js|css)$/.exec(c.req.param("file"));
    const asset = exact ?? (shape ? (shape[1] === "js" ? js : css) : null);
    if (!asset) {
      c.header("Cache-Control", "no-store");
      return c.text("Not found", 404);
    }
    c.header("Content-Type", asset.contentType);
    c.header("Cache-Control", exact ? "private, max-age=31536000, immutable" : "no-store");
    c.header("Vary", "Accept-Encoding");
    if (acceptsGzip(c.req.header("Accept-Encoding"))) {
      c.header("Content-Encoding", "gzip");
      return c.body(asset.gzip as Uint8Array<ArrayBuffer>);
    }
    return c.body(asset.body);
  });

  // Full page listing — the client filters/sorts locally (712 pages ≈ trivial).
  //
  // `no-store` is a correctness header, not a tuning knob. This listing is the ONLY
  // source of the reader's page set, the client loads it exactly once at boot and
  // never refetches, and the response carried no `Cache-Control` at all — which lets
  // a browser heuristically cache it (RFC 9111 §4.2.2, permitted precisely when no
  // freshness information is given). The visible failure is "I wrote a new page and
  // the reader can't find it, even with the filters cleared, even after a reload":
  // the search box filters an array that was stale before it was rendered, and a
  // plain reload can replay the cached JSON rather than re-asking. A wiki gains
  // pages constantly here — the gardener writes them, so does the user — so a
  // listing that is allowed to go stale is a listing that will.
  app.get("/api/wiki/pages", async (c) => {
    c.header("Cache-Control", "no-store");
    const { entry, unknownWiki } = resolveReadRequest(readSliceOnly, c.req.query("wiki"), c.req.query("bot"));
    if (unknownWiki) {
      return c.json({ pages: [], scannedAt: null, error: "no wiki configured for that name" });
    }
    const root = entry?.root;
    const refresh = c.req.query("refresh") === "1" && httpRefreshHonored(resolveWikiRoot(root));
    const index = await getWikiIndex({ root, refresh });
    if (!index) {
      return c.json({ pages: [], scannedAt: null, error: "wiki directory not found" });
    }
    return c.json({
      pages: index.pages.map((m) => toListing(index, m, { includeWork: true, includeWaits: !readSliceOnly })),
      scannedAt: index.scannedAt,
      // The wiki's ordered type list + labels (built-in defaults merged with its
      // `.wiki-reader.json` customs). The client stores this and renders every
      // type-keyed site off it, so a custom-typed page is never dropped/miscolored.
      types: mergeWikiTypes(
        index.readerConfig,
        index.pages.map((p) => p.type),
      ),
      // Effective folder labels (the wiki's own `folderLabels` + the derived
      // common-prefix strip). The folder facet is built client-side from the
      // pages themselves, so the labels have to travel with them; `{}` for every
      // wiki that needs neither, which is all five besides `memory`.
      folderLabels: index.folderLabels ?? {},
      // The folder → type map, so the article head can drop a type badge that
      // only repeats the folder (`folderTypeOf`, the store's own typing rule).
      typeMap: index.readerConfig?.typeMap ?? {},
      // Project → page count, over the SAME page array the listing ships, so the
      // facet's counts can never disagree with the rows it filters. `{}` for
      // every wiki whose `.wiki-reader.json` declares no `project` rule — which
      // is how the client knows to render no Project facet at all, rather than
      // one empty option.
      projects: projectCounts(index.pages),
      // Jira key → page count, over the SAME page array, for the Jira facet —
      // the `projects` twin in every respect including the empty answer: `{}` on
      // a wiki nothing has stamped, which is how the client knows to render no
      // facet rather than one empty control. The chips themselves are PR 4b.
      jira: jiraCounts(index.pages),
      // The trackers this wiki configures, id and label — the chip row's label
      // and the pills' hover name them. Absent (not `[]`) on a wiki with none,
      // so its payload is byte-identical to before.
      ...trackersField(index.readerConfig?.trackers),
      // The wiki's `defaultType`, "" when it declares none. The client needs it
      // for exactly one decision — `hubTypeList` excludes the leftovers bucket
      // from the start view's "Top … by connections" sections — and cannot derive
      // it: `types.order` lists a declared defaultType exactly like any other
      // custom type.
      defaultType: index.readerConfig?.defaultType ?? "",
      // The rail's Activity weights, fully RESOLVED — the wiki's declared
      // `.wiki-reader.json` `activity` block merged over the defaults, or the
      // defaults outright. Shipped resolved for the same reason `folderLabels`
      // is: the ranking runs in the browser, so the numbers have to travel with
      // the pages, and a partial block would make the client the second place
      // that knows what a missing knob means.
      activity: index.readerConfig?.activity ?? DEFAULT_ACTIVITY_WEIGHTS,
      // The words for a culled page, RESOLVED the same way (`parseCullLabels`):
      // the rail toggle, banner and markers render in the browser.
      cullLabels: index.readerConfig?.cullLabels ?? DEFAULT_CULL_LABELS,
      // The rail's lens inputs (plan muninn-wiki-rail-effort-headings, D5):
      // the wiki's default lens and its language, as the page payload's
      // `reader` carries them, for the start view's rail too.
      ...listingLensFields(entry?.name, index.readerConfig, config.wikiDefaultLens ?? resolveWikiDefaultLens()),
      // How much of this wiki the WORKED axis covers — `{matched, total,
      // returned}` — or ABSENT when no ledger answer has landed for this root.
      // The client hides the "Worked on" sort option on `matched: 0`, which is
      // the honest answer for a corpus written entirely by bulk passes; the
      // absent case means "nothing is known yet", where hiding would make a cold
      // memo look like a verdict. Derived, like `projects`, over the same page
      // array the listing ships, so the option and the rows cannot disagree.
      ...(index.workedCoverage ? { workedCoverage: index.workedCoverage } : {}),
      // The work threads and their window (`work-focus.ts`), ABSENT when no
      // sessions memo is warm — the listing is then byte for byte today's (D11).
      ...(index.work ? { work: index.work } : {}),
      // The ⇪ Felles control's gate, present only on a wiki that offers it. The
      // route re-checks; this only decides whether the button renders.
      ...fellesPublishPayloadField(entry?.name, entry?.root),
      // Whether the index's `movesWaiting` applies here. The index has no wiki
      // name, so the wiki half of the gate sits where the name is known. Off the
      // read slice with the fields it describes (`toListing`).
      ...(readSliceOnly ? {} : { waitsCounted: waitsCountedFor(entry?.name, config.wikiAnswers ?? resolveWikiAnswerConfig(), index) }),
      // A bucket-mirrored root's health, present only while the mirror is not
      // up to date (finding 32): no object names, paths or error text.
      ...bucketMirrorPayloadField(resolveWikiRoot(root)),
      // `{runAt}` only when the wiki has a readable `.work-map.json`, so the
      // start view picks the Your work card over What's new without a second
      // fetch. Absent without a registry entry (the `WIKI_DIR` override): the
      // GET is keyed by wiki name, like ⇪ Felles above. On the read slice an
      // areas map is marked (P6a: the slice serves `GET /api/wiki/areas` and no
      // work-map route), its kind read from the map itself; else a parsing
      // `.efforts.json` is, `slim: true` (rail tabs slice 5: `GET /api/wiki/efforts`).
      ...(!entry ? {} : readSliceOnly ? await effortsListingField(resolveWikiRoot(entry.root)) : await workMapListingField(resolveWikiRoot(entry.root))),
      // Only when the wiki has a `.page-map.json`; `/wiki/map` is not on the read slice.
      ...(readSliceOnly ? {} : await pageMapListingField(resolveWikiRoot(root))),
      // An areas wiki (plan muninn-fag-wiki-areas, P4): the rail draws its
      // Areas section before the first areas run, so it can say there is no
      // map yet or that the map could not be read. Off the read slice: the
      // pod's wiki has no `.wiki-reader.json`, so there the marker above is
      // what shows Areas (P6a).
      ...(readSliceOnly || !entry || index.readerConfig?.workMap?.kind !== "areas" ? {} : { areasWiki: true }),
      // The rail's «Quiz» link (plan muninn-fag-quiz, P1): present only when
      // `WIKI_QUIZ_BANKS` names a bank for this wiki. No path: the directory
      // is the server's business.
      ...(quizBankDirFor(entry?.name, config) ? { quiz: true } : {}),
    });
  });

  // One page: rendered HTML + connections (outgoing links and backlinks).
  // Resolves by `relPath` when given (exact, collision-proof — the Atlas tab's
  // node clicks send the node's normalized relPath so a same-stem page in another
  // folder can't shadow the intended page), else by `name` (first-stem-match, the
  // legacy wikilink/list-click path).
  /**
   * The ONE resolution `/api/wiki/page`, `/api/wiki/page/provenance` and
   * `/api/wiki/related` share, over the query string: {@link resolveScopedPage},
   * which the answer routes call with their body's values. The 400/404/503
   * ladder is the contract all of them answer, so it lives once.
   */
  type PageResolution = Extract<ScopedPageLookup, { ok: true }> | { ok: false; res: Response };
  async function resolvePageRequest(c: Context): Promise<PageResolution> {
    const r = await resolveScopedPage(readSliceOnly, {
      wiki: c.req.query("wiki"),
      bot: c.req.query("bot"),
      relPath: c.req.query("relPath"),
      name: c.req.query("name"),
    });
    return r.ok ? r : { ok: false, res: c.json({ error: r.error }, r.status) };
  }

  /** The page's article HTML with the page route's options, which
   *  `GET /api/wiki/ref` shares: an anchor there is the one the reader shows. */
  async function renderPageArticle(
    entry: Extract<PageResolution, { ok: true }>["entry"],
    index: WikiIndex,
    meta: WikiPageMeta,
    markdown: string,
    answerable: boolean,
    owner: string | null,
    /** {@link slidesFor} this viewer. */
    slides: string | null,
    /** The live chips' pass: `GET /api/wiki/page` alone passes it. */
    liveFacts?: LiveFactsInput,
    /** The key marks (Discuss v2 PR 6): `GET /api/wiki/page` alone, where the
     *  mentions route answers for the viewer (the reader's `mentions` flag). */
    keyMarks?: KeyMarksInput,
  ): Promise<string> {
    // `wiki` is for the wikilink HREFs only (the middle-click path) — without it
    // a link opened on a non-default wiki lands on the DEFAULT one.
    // `files`: the `<Query>` cards' csv/sql, read beside the page under the
    // index root's containment check (`loadPageFiles`) before the sync render.
    // `question`: a `<Question>` card's `questions_to:`, label language,
    // whether this wiki takes answers (`WIKI_ANSWER_WIKIS`) and the owner a
    // question nobody is named for goes to.
    return renderWikiHtml(markdown, index.resolve, {
      stripTitle: meta.title,
      wiki: entry?.name,
      relPath: meta.relPath,
      files: await loadPageFiles(index.root, meta.relPath, markdown),
      question: questionRenderOptionsFor(markdown, index.readerConfig, answerable, owner),
      idLabels: index.readerConfig?.idLabels,
      language: index.readerConfig?.language,
      // The decision chain view and the PR strip: the reader's page render only.
      // `plan_status` as the index keeps it (comment-stripped).
      views: true,
      proposedPlan: meta.plan_status === "proposed",
      // Number columns, verdict cells, the label grid: styled in the article only.
      readerShapes: true,
      ...(liveFacts ? { liveFacts } : {}),
      ...(keyMarks ? { keyMarks } : {}),
      crossWiki: await pageCrossWiki(index, markdown),
      slidePicture: await slidePictures(markdown, slides),
    });
  }

  /** Where the kept slides are, or null for a viewer who may not fetch them. */
  const slidesFor = (c: Context): string | null => (slidesShown(c, tools) ? framesRoot : null);

  /** The other wikis this page's paths may lead into, from the request's read
   *  scope: a wiki this instance does not serve to the viewer never links. */
  const pageCrossWiki = (index: WikiIndex, markdown: string) =>
    crossWikiTargets({ registry: readScopeRegistry(readSliceOnly), ownRoot: index.root, text: markdown });

  app.get("/api/wiki/page", async (c) => {
    const resolved = await resolvePageRequest(c);
    if (!resolved.ok) return resolved.res;
    const { entry, index, meta } = resolved;
    const markdown = await readWikiPage(index, meta);
    if (markdown === null) return c.json({ error: "page file unreadable" }, 503);
    const answerCfg = config.wikiAnswers ?? resolveWikiAnswerConfig();
    const answerable = wikiTakesAnswers(entry?.name, answerCfg);
    // The client's controls: on a wiki that takes answers AND for a viewer
    // whose zone admits the answer routes — role `user` only on nais, where
    // the read slice opens them. Elsewhere a flag would fire a 403 GET per card.
    const answersForViewer = answerable && viewerMayUseAnswers(c.get("role"), readSliceOnly);

    // LIVE CHIPS (living facts PR 3b): only on a wiki with a readable
    // `.wiki-facts.json`, and only after a mention that has an entry in it.
    // `facts` carries the entries the page's chips read; absent with no chip.
    // Never a failed page open: a throw in the chip render renders the page
    // without chips and warns (on every open: nothing dedupes it). When the
    // plain render throws too, the cause is no chip's: its error surfaces.
    // KEY MARKS (Discuss v2 PR 6, D5): each key the mentions route would
    // answer a peek for, underlined; only where that route answers this viewer
    // (`mentionsHere`, which PR 5's `mentions` flag shares): its tool group,
    // MUNINN_AUTH off, a registered wiki (it 400s a `WIKI_DIR` override's
    // empty name) on a git work tree with a commit (it 500s elsewhere). Fix round 1 J3.
    // A render that throws with the marks is tried once more without them: a
    // marks failure drops the marks alone (chips kept) and warns as the marks'.
    let liveFacts: LiveFactsPayload | undefined;
    let html: string | undefined;
    let chipError: unknown;
    let marksError: unknown;
    // What the `keys` scan skipped, from the last render with the marks: said
    // once per page open, after the renders, and only when the page served
    // carries the marks (a chip fault renders up to three times).
    let scanSkips: { skippedLines: number; skippedChars: number; middle?: SkippedMiddle } | undefined;
    const mentionsHere = tools && authMode() === "off" && !!entry?.name && (await mentionsWorkTree(entry.root));
    const keyMarks: KeyMarksInput | undefined =
      mentionsHere && (c.get("role") ?? "admin") === "admin"
        ? {
            grammar: index.readerConfig?.prGrammar ?? null,
            trackers: jiraTrackers(index.readerConfig?.trackers),
            kinds: index.readerConfig?.keys ?? [],
            relPath: meta.relPath,
            collect: ({ skippedLines, skippedChars, middle }) => {
              scanSkips = { skippedLines, skippedChars, ...(middle ? { middle } : {}) };
            },
          }
        : undefined;
    const render = async (chips: LiveFactsInput | undefined): Promise<string> => {
      const plain = () => renderPageArticle(entry, index, meta, markdown, answerable, answerCfg.owner ?? null, slidesFor(c), chips, undefined);
      if (!keyMarks) return plain();
      try {
        return await renderPageArticle(entry, index, meta, markdown, answerable, answerCfg.owner ?? null, slidesFor(c), chips, keyMarks);
      } catch (err) {
        // A throw without the marks too is not theirs: it propagates as before.
        const out = await plain();
        marksError = err;
        return out;
      }
    };
    try {
      const loadedFacts = await readWikiFacts(index.root);
      if (loadedFacts) {
        html = await render({
          loaded: loadedFacts,
          grammar: index.readerConfig?.prGrammar ?? null,
          trackers: jiraTrackers(index.readerConfig?.trackers),
          relPath: meta.relPath,
          collect: (f) => (liveFacts = f),
        });
      }
    } catch (err) {
      // `html` is still unset: the render's return is the try's last step.
      chipError = err;
      liveFacts = undefined;
    }
    html ??= await render(undefined);
    if (chipError !== undefined)
      log.warn("live chips failed on {relPath}; page rendered without chips: {error}", { relPath: meta.relPath, error: loggedError(chipError) });
    if (marksError !== undefined)
      log.warn("key marks failed on {relPath}; page rendered without them: {error}", { relPath: meta.relPath, error: loggedError(marksError) });
    // Lines the `keys` scan skipped go unmarked (fix round 2, finding 5; sweep B): the
    // middle past the page budget, in the file's lines, is a warning; over-long lines alone are info.
    if (scanSkips && marksError === undefined) {
      const { skippedLines, skippedChars, middle } = scanSkips;
      const props = { wiki: entry?.name, relPath: meta.relPath };
      if (middle)
        log.warn("key marks: lines {fromLine}–{toLine} of {relPath} are unmarked: the page passed the scan budget ({middleLines} lines, {middleChars} chars skipped there; {longLines} over-long lines skipped elsewhere)", {
          ...props,
          fromLine: middle.fromLine,
          toLine: middle.toLine,
          middleLines: middle.lines,
          middleChars: middle.chars,
          longLines: skippedLines - middle.lines,
          longChars: skippedChars - middle.chars,
        });
      else if (skippedLines > 0) log.info("key marks: {longLines} lines of {relPath} are over the line bound and unmarked ({longChars} chars)", { ...props, longLines: skippedLines, longChars: skippedChars });
    }

    const listings = (relPaths: string[] | undefined) =>
      (relPaths ?? [])
        .map((rp) => index.resolveRelPath(rp))
        .filter((m): m is WikiPageMeta => m !== undefined)
        .map((m) => toListing(index, m));

    const twins = resolveTwins(markdown, await pageCrossWiki(index, markdown));
    // The fag page's efforts and open issues from the stored areas map (plan
    // muninn-fag-wiki-areas, P5): an areas wiki only, stat-cached. Off the
    // read slice: P6a opened the areas GET and marker there, not this field.
    const areasLine =
      readSliceOnly || !entry || index.readerConfig?.workMap?.kind !== "areas" ? null : await areasPageLine(resolveWikiRoot(entry.root), meta.relPath);

    // The provenance strip's data is NOT joined here. `pageProvenance` fans out
    // to claude-usage and huginn under a 10 s budget, and awaiting it made every
    // stamped page open wait for the slowest leg (measured: a plan page with
    // four sessions and three PRs opened seconds after its markdown was ready).
    // The page answers with `provenancePending: true` when the page carries
    // any of the keys, the reader renders a placeholder under the title, and
    // fetches `GET /api/wiki/page/provenance` for the block itself. ABSENT (not
    // false) on a page carrying none of the keys, which is most pages — the
    // client's one gate stays "is this key here at all".

    // Discuss P3: the rules file is read only for an admin where the route is,
    // and counts only when the discuss route would accept it (not a symlink,
    // over the bound or unreadable: those it refuses with 422/503).
    const agentRulesOk = tools && (c.get("role") ?? "admin") === "admin" && (await readWikiAgentRules(path.resolve(resolveWikiRoot(entry?.root)))).state === "ok";

    const slideRoot = slidesFor(c);
    const slides = slideRoot === null ? null : await pageSlides(meta.url, markdown, slideRoot);

    return c.json({
      // The two callers that opt fields in — see `toListing`. Deliberately NOT
      // `listings()` below, whose arrays are the link-heavy pages' bulk.
      meta: toListing(index, meta, { includeDesc: true, includeProvenance: true, includeCull: true, includeWork: true }),
      // The page's CONTENT hash — the CAS base `POST /api/wiki/series` (and any
      // later page writer the reader drives) sends back. Beside `meta` rather
      // than inside it: `toListing` is shared with the hot listing and with the
      // outgoing/backlink arrays, and a 64-character digest per row there is
      // payload nothing reads. Computed over the SAME bytes `writeWikiPage`
      // hashes — `readWikiPage` and `defaultPageWriteIo.readFile` are both a
      // bare `Bun.file().text()`, so the two cannot disagree.
      hash: sha256(markdown),
      ...(hasProvenance(meta) ? { provenancePending: true } : {}),
      // No network join, so the section renders with the page.
      ...issueRowsField(index, meta, () => ctxStampable(provenanceCtx, resolveWikiRoot(entry?.root))),
      html,
      // The page's `sister:` entries that lead to a page in a wiki this
      // request may read (`cross-wiki.ts`). Resolved here, never stored on the
      // index: the raw value is an absolute path on the author's machine.
      ...(twins.length ? { twins } : {}),
      // Absent on a page with no effort and no open issue.
      ...(areasLine ? { areas: areasLine } : {}),
      // The slides of the page's video. Known here, so the reader makes room for their row before it shows the text.
      ...(slides ? { slides } : {}),
      ...(liveFacts ? { facts: liveFacts } : {}),
      // The lens switch's inputs: language, id nouns, the page's default lens
      // (`WIKI_DEFAULT_LENS`, else the file's) and the Agent flag (D2, D24).
      // `roles`: the viewer's group keys (D30) — never a member — and the
      // admin's «Se som rolle» (D18).
      reader: readerPayload(
        entry?.name,
        index.readerConfig,
        config.wikiDefaultLens ?? resolveWikiDefaultLens(),
        {
          roles: viewerGroupKeys(authMode(), sessionIdentity(c), answerCfg.owner, answerCfg.groups ?? new Map()),
          admin: (c.get("role") ?? "admin") === "admin",
        },
        // D7: only where the plan-card route is registered (not under the
        // read slice, which drops the `wiki` group).
        tools &&
          agentLensFor({
            // A thunk: read only for an admin on a plan page.
            config: () => planCardConfigFromEnv(process.env, config.profile ?? resolveServingProfile()),
            wikiDir: resolveWikiRoot(entry?.root),
            hasPlanStatus: parseFrontmatter(markdown).plan_status !== undefined,
            admin: (c.get("role") ?? "admin") === "admin",
          }),
        // Discuss P1: only where its route is registered, as D7 above.
        tools,
        // Discuss P3: `agentRulesOk` above.
        agentRulesOk,
        // Discuss v2 PR 5: «Where else» / «History» read the mentions route:
        // the key marks' gate above.
        mentionsHere,
        // Discuss v3 P1: who a turn runs on, by the thread read's bot rule
        // (null on a wiki pinned to a missing bot, where Ask's `askBot` falls
        // back and Discuss refuses). Null on a read-only root too, where the
        // turn is refused 403 — as `askBot`, never a bot for a call that
        // cannot happen. Memoized: this runs on every page navigation.
        agentRulesOk
          ? isReadonlyWikiRoot(readonlyCandidateRoot(entry, false) ?? "")
            ? null
            : discussWhoHere(entry, config)
          : undefined,
      ),
      // The answer cards' page-level flags, present only on a wiki that takes
      // answers and for a viewer the answer routes admit (`answersForViewer`):
      // the client keys its controls on THIS, never on
      // `wikiToolsRegistered` or the read-only selectors (D14). `canExport`:
      // admin, and auth off is admin; it also gates the card's Redact (PR 5).
      // No owner: `WIKI_ANSWER_OWNER` may carry an ident, and the card already
      // names the owner from the rendered HTML.
      ...(answersForViewer
        ? { answers: { answerable: true, canExport: (c.get("role") ?? "admin") === "admin" } }
        : {}),
      outgoing: listings(index.outgoing.get(normalizeRelPath(meta.relPath))),
      backlinks: listings(index.backlinks.get(normalizeRelPath(meta.relPath))),
      // MOVED WITH (D10, `stale.ts`): the pages committed with this one in
      // non-sweep commits over 28 days, off the index's one git walk — no git
      // call here. `movedN` is the commit count; `[]` without git. «Now» is
      // the index's build time (`staleNow`), as on `/api/wiki/stale` (F9b).
      movedWith: movedWith(index, meta.relPath, staleNow(index)).flatMap((r) => {
        const m = index.resolveRelPath(r.relPath);
        return m ? [{ ...toListing(index, m), movedN: r.n }] : [];
      }),
      // RELATED WORK — `cites ∪ cited-by ∪ shares ≥2 PR refs ∪ shares a session,
      // minus hubs, never transitive` (`neighbours()` in `strength.ts`),
      // strongest first (ties newest first), one `why` line, `strength` and
      // `signals` per row. Computed here rather than in the browser
      // because its inputs are `prRefs` and `sessions`, which the listing does
      // not carry (and must not: see `toListing`) — and because the rule reads
      // the whole index, which the client holds only as the filtered page list.
      //
      // A row is `toListing`-shaped like `outgoing`/`backlinks`, plus `why`,
      // `strength` and `signals` — it cannot use `listings()` itself, which
      // answers a bare listing and would drop the fields this block exists
      // for. The array is bounded by the link graph and by the three cuts, not
      // by a cap: measured over the
      // 547-page mimir clone 2026-09-20, the largest block is 33 rows
      // (`overview.md`), and the pages that answered hundreds — `index.md` at
      // 340, `plans/index.md` 246, `log.md` 189 — are bookkeeping or hubs, which
      // now get no block at all.
      related: relatedRows(index, computeRelated(index, meta.relPath)),
      // NEAR — the find palette's closeness boost: relPath → (0, 1), one and
      // two hops over the same neighbour rule, capped at `NEAR_MAX` entries.
      // Keyed by `meta.relPath` exactly as `/api/wiki/pages` spells it, never
      // the lowercased `normalizeRelPath` key — the client looks rows up by the
      // listing's spelling, and a lowercased key zeroes the boost on any path
      // with a capital. `{}` for a bookkeeping or hub page.
      near: nearScores(index, meta.relPath),
    });
  });

  // RELATED WORK'S SECOND HOP — the reader's ▸ on a Related work row asks for
  // THAT page's one hop (`computeRelated`), minus the page the reader has open
  // (`exclude`) and that page's own attachments, which the open page's block
  // already leaves out. It is another page's block, not a transitive walk:
  // `related.ts`'s one-hop rule holds. Same resolution and 400/404/503 ladder
  // as `/api/wiki/page`. `exclude` resolves more narrowly than a page
  // reference (`resolveExcludeRef`: relPath with or without extension, or a
  // stem exactly one non-attachment page has — never a title, an alias or an
  // attachment's stem); one that names no page is compared as given. `limit` is digits
  // only, clamped to 1–20, default 6 (`parseRelatedHopLimit`), and `total` is
  // the row count before it, so the reader can say how many it left out.
  app.get("/api/wiki/related", async (c) => {
    const resolved = await resolvePageRequest(c);
    if (!resolved.ok) return resolved.res;
    const { index, meta } = resolved;
    const limit = parseRelatedHopLimit(c.req.query("limit"));
    const excludeQ = c.req.query("exclude");
    const excludeKey = excludeQ
      ? normalizeRelPath(resolveExcludeRef(index, excludeQ)?.relPath ?? excludeQ)
      : null;
    const kept = computeRelated(index, meta.relPath).filter((r) => {
      if (excludeKey === null) return true;
      if (normalizeRelPath(r.relPath) === excludeKey) return false;
      const parent = index.resolveRelPath(r.relPath)?.parent;
      return parent === undefined || normalizeRelPath(parent) !== excludeKey;
    });
    return c.json({ related: relatedRows(index, kept.slice(0, limit)), total: kept.length });
  });

  // DECISION CHAIN — one page's question → decision → PR lineage as plain
  // lines (`O13 → D20 → PR 21 (dropped)`), newest decision first, at most
  // `DECISION_CHAIN_LINES_MAX`; `total` is the count before the cut. The
  // reader draws the same analysis as a view; this is the agent's text form.
  // Same resolution and 400/404/503 ladder as `/api/wiki/page`; a wikilink
  // reads as its label, from the same `decisionText` the view reads.
  app.get("/api/wiki/decision-chain", async (c) => {
    const resolved = await resolvePageRequest(c);
    if (!resolved.ok) return resolved.res;
    const { index, meta } = resolved;
    const markdown = await readWikiPage(index, meta);
    if (markdown === null) return c.json({ error: "page file unreadable" }, 503);
    const { analysis } = pageDecisionDataOf(markdown, meta.plan_status === "proposed");
    return c.json({
      chains: analysis.chains.slice(0, DECISION_CHAIN_LINES_MAX).map(lineageLine),
      total: analysis.chains.length,
    });
  });

  // CROSS-PAGE IDS (living facts PR 4) — for `D9 i [[page]]` on another page:
  // each asked id this page defines, with its kind, anchor and hover text
  // (`pageRefTargets`). The page is rendered with the page route's own options
  // (`renderPageArticle`), so an anchor is the one the reader shows, `-2`
  // suffix included. Ids the page does not define are left out. Same
  // resolution and 400/404/503 ladder as `/api/wiki/page`, so a page the
  // viewer may not read answers nothing. A new route rather than an `?id=` on
  // `/api/wiki/decision-chain`: two of the three kinds are not decisions.
  app.get("/api/wiki/ref", async (c) => {
    const resolved = await resolvePageRequest(c);
    if (!resolved.ok) return resolved.res;
    const { entry, index, meta } = resolved;
    const ids = parseXrefIds(c.req.query("ids"));
    if (ids.length === 0) return c.json({ error: "ids query param required" }, 400);
    const markdown = await readWikiPage(index, meta);
    if (markdown === null) return c.json({ error: "page file unreadable" }, 503);
    const answerCfg = config.wikiAnswers ?? resolveWikiAnswerConfig();
    const answerable = wikiTakesAnswers(entry?.name, answerCfg);
    const html = await renderPageArticle(entry, index, meta, markdown, answerable, answerCfg.owner ?? null, slidesFor(c));
    const answer: XrefAnswer = { title: displayTitleOf(meta), refs: pageRefTargets(html, markdown, ids) };
    return c.json(answer);
  });

  // The provenance block for ONE page — who wrote it, which issue it serves,
  // which PRs it landed as, and what those sessions cost — split out of
  // `/api/wiki/page` so the page open never waits on it. The sessions go to
  // claude-usage in BATCHES of `SESSION_IDS_PER_CALL` (200) — one call for every
  // page anyone has actually stamped, but not one by contract — and the whole
  // enrichment, huginn's Jira corpus included, shares ONE `PROVENANCE_BUDGET_MS`
  // deadline so a fetch cannot cost the sum of its legs. An unreachable
  // claude-usage degrades to bare chips rather than failing the request.
  // Answers `{}` (not 404) for a page carrying none of the keys: the page exists,
  // it has nothing to say. Same registry resolution as `/api/wiki/page`.
  // `resolveWikiRoot`, not `entry?.root`: `resolveWikiRequest` returns NO entry
  // for the `WIKI_DIR` env-override shape, and `stampable` is computed from the
  // wiki dir — so `undefined` here reported "not stampable" on exactly the
  // instances configured with `WIKI_DIR`, hiding every Stamp button on a wiki
  // the CLI covers.
  app.get("/api/wiki/page/provenance", async (c) => {
    const resolved = await resolvePageRequest(c);
    if (!resolved.ok) return resolved.res;
    const { entry, index, meta } = resolved;
    const provenance = await pageProvenance(
      meta,
      provenanceCtx,
      resolveWikiRoot(entry?.root),
      index,
      c.req.raw.signal,
    );
    return c.json(provenance ? { provenance } : {});
  });

  // Raw HTML for a standalone explainer, served for the reader's <iframe>. The
  // page is resolved strictly via its index entry's stored relPath — the `name`
  // query is only ever a lookup key, never joined into a filesystem path — and
  // the resolved path is verified to stay under the wiki root before serving.
  app.get("/api/wiki/html", async (c) => {
    // Same two keys as `/api/wiki/page` and for the same reason: two explainers in
    // different folders can share a stem (the precedence drop only fires ACROSS
    // extensions), and `name` would serve whichever registered first.
    const relPathQ = c.req.query("relPath");
    const name = c.req.query("name");
    if (!relPathQ && !name) return c.text("relPath or name query param required", 400);
    const { entry, unknownWiki } = resolveReadRequest(readSliceOnly, c.req.query("wiki"), c.req.query("bot"));
    if (unknownWiki) return c.text("no wiki configured for that name", 404);
    const index = await getWikiIndex({ root: entry?.root });
    if (!index) return c.text("wiki directory not found", 503);
    const meta = relPathQ ? index.resolveRelPath(relPathQ) : index.resolve(name!);
    // An `.html` the index does NOT list is still servable by exact relPath — for
    // `<Embed src>`. The index still drops a same-stem `.html` that a `.md`/`.mdx`
    // page shadows from ANOTHER folder (`.md` > `.mdx` > `.html`), and one whose
    // own same-folder markdown twin was itself dropped. The SAME-folder pair
    // (`x.mdx` + `x.html`, the embed shape) is an attachment since the rail's
    // groups: it is in the index, so it is served off its own entry and this
    // fallback is not reached for it. The index's stored relPath is preferred
    // when it exists; the fallback resolves the query as a path, and the
    // containment check below is what makes that safe.
    if (relPathQ && relPathQ.includes("\u0000")) return c.text("invalid path", 400);
    const shadowed = !meta && !!relPathQ && /\.html$/i.test(relPathQ);
    // The fallback serves only what the index could have listed: no dot
    // segment and no node_modules, by the rule the index scan and
    // `readPageFile` apply — on the query here, on the real file below (a
    // symlink into `.git`). The refusal is the not-found text, so it does not
    // tell whether the file exists.
    const noExplainer = () => c.text(`no explainer named "${relPathQ ?? name}"`, 404);
    if (shadowed && hasExcludedSegment(path.posix.normalize(relPathQ!.replace(/\\/g, "/")))) return noExplainer();
    if (!shadowed && (!meta || meta.type !== "explainer")) return noExplainer();
    // meta.relPath is the index's own stored path (never user input); the
    // shadowed fallback IS user input. Either way — confirm the resolved file
    // stays under the wiki root, judged on the REAL path of both: `path.resolve`
    // is lexical, so a symlink sitting under the root but pointing outside it
    // (a file, or a whole directory) passed the check and was served. The index
    // never lists a symlink (its scan does not follow them), so before the
    // fallback existed this was unreachable; with it, the realpath is the guard.
    // `resolveContainedFile` is that check, shared with the `<Query>` file reader.
    const contained = await resolveContainedFile(index.root, meta ? meta.relPath : relPathQ!);
    if (!contained.ok) {
      if (contained.reason === "outside") return c.text("invalid path", 400);
      if (contained.reason === "missing") return c.text("explainer file not found", 404);
      return c.text(`no explainer named "${relPathQ ?? name}"`, 404);
    }
    if (shadowed && hasExcludedSegment(path.relative(contained.rootReal, contained.real).split(path.sep).join("/"))) {
      return noExplainer();
    }
    const file = Bun.file(contained.real);
    if (!(await file.exists())) return c.text("explainer file not found", 404);
    // Append the Select-to-Explain forwarder. A trailing listener-only script
    // runs wherever it lands (even after </html>), so no anchor parsing is
    // needed. Full-text read is fine at explainer sizes (≤ a few hundred KB).
    const html = (await file.text()) + EXPLAINER_BRIDGE_SCRIPT;
    // The sandbox travels WITH the bytes. The reader's iframes apply exactly this
    // sandbox as an attribute, but the <Embed> "open in new tab" link loads the
    // same response as a TOP-LEVEL document, where an attribute cannot reach: a
    // CSP `sandbox` makes the document opaque-origin wherever it is loaded, so a
    // script inside a wiki-hosted .html cannot call /api/* with the reader's
    // session, read localStorage, or drive a write route. The SAME allowance
    // list as the frames (`EXPLAINER_SANDBOX`), so the page behaves identically
    // in both. Only the 200 carries it; the text refusals above do not.
    return new Response(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": `sandbox ${EXPLAINER_SANDBOX}`,
      },
    });
  });

  // The fag quiz's bank, filtered for the viewer (plan muninn-fag-quiz, P1):
  // a GET in the read slice, so the pod serves it at role `user`.
  registerWikiQuizRoutes(app, config);
  registerWikiOpenNotesRoute(app, config);
}

/** Everything on the wiki surface that is not the read slice: Ask, Explain,
 *  fact-check, Similar, atlas, digest, reindex, share, remember, the chat
 *  escalation, Stamp, the series editor, the reverse provenance lookups and the
 *  issue board. The `wiki` route group — which `MUNINN_PROFILE=nais` drops, so
 *  these are ABSENT (Hono 404) in a pod rather than denied, and none is in the
 *  auth user zone. */
export function registerWikiToolRoutes(
  app: Hono,
  config: Config,
  provenanceCtxOverride?: ProvenanceContext,
): void {
  const provenanceCtx = provenanceCtxOverride ?? defaultProvenanceContext(config);

  // The reverse lookups live in their own module (they iterate the whole wiki
  // registry rather than resolving one wiki) but register INSIDE this group, so
  // `MUNINN_PROFILE=nais` drops them with the rest of the filesystem-bound wiki
  // surface — see `route-groups.ts`.
  registerWikiProvenanceRoutes(app, config, provenanceCtx);
  // The Stamp write, in the same group for the same reason — it resolves a
  // registered wiki root on this machine's filesystem, so `MUNINN_PROFILE=nais`
  // must drop it with everything else bound to a working tree.
  registerWikiStampRoute(app, provenanceCtx);
  // Publish to the melosys-felles bucket — off unless FELLES_WIKI_PUBLISH_BIN
  // and FELLES_WIKI_PUBLISH_WIKIS are set, and dropped on nais with the group.
  registerWikiFellesPublishRoute(app);
  // The Agent lens: runs plan-card on a plan page. Off unless PLAN_CARD_BIN is
  // set; dropped on nais with the group.
  registerWikiPlanCardRoute(app, config);
  // Discuss's handoff (P1): the prompt «Ask Claude Code» copies. It returns an
  // absolute path, so it is admin-only and dropped on nais with the group.
  registerWikiDiscussHandoffRoute(app, config);
  registerWikiDiscussRoute(app, config);
  // Discuss P4: the agent's proposed edit, previewed and applied by turn id.
  registerWikiDiscussApplyRoute(app, config, {
    readonlyRefusal,
    egressRefusal: (c, entry) => egressRefusal(c, entry, false),
  });
  // The series editor's one write, in the same group for the same reason.
  registerWikiSeriesRoutes(app);
  // The issue board's page, in the same group: it reads one wiki's index.
  registerWikiBoardRoute(app);
  // The work map's read and its ↻ (`src/wiki/work-map/`): bound to a wiki
  // root on this machine and to a model call, so dropped on nais.
  registerWikiWorkMapRoutes(app, config);
  // The page map's page, its data, card and count of openings: the wiki's files on this machine.
  registerWikiPageMapRoutes(app, config);
  // The status run (`src/wiki/status-sweep/`): its stored sweep and Run now,
  // bound to a script and a wiki root on this machine, so dropped on nais.
  registerWikiStatusSweepRoutes(app, config);
  // The Sync tab's sources and the /models card (status-loop PR 2): reads of this machine's state, no spawn.
  registerWikiSourcesRoutes(app, config);
  // The Status tab's list and its two page writes (status-loop PR 3).
  registerWikiPlanStatusRoutes(app, config);
  // The decision inbox on the Your work card: bound to a wiki root on this machine.
  registerWikiDecisionInboxRoute(app, config, undefined, {
    readonlyRefusal,
    egressRefusal: (c, entry) => egressRefusal(c, entry, false),
  });
  // Done on a `you`-lane step: the same wikis and guards as the close above.
  registerWikiStepDoneRoutes(app, config, {
    readonlyRefusal,
    egressRefusal: (c, entry) => egressRefusal(c, entry, false),
  });
  // The owner-step checks beside Done: read-only probes of this machine.
  registerWikiStepChecksRoute(app, config);
  // Where a key is mentioned (Discuss v2): git reads of this machine's wiki, 404 unless MUNINN_AUTH is off.
  registerWikiMentionsRoute(app);
  // The other machine's step-checks route asks this one to answer probes for itself.
  registerChecksAnswerRoute(app, config);
  // The Your work card's boot line: the commit this process started from, and what moved in its checkout since.
  registerWikiBootLineRoute(app, () => realBootLineDeps(config));
  // The other machine's boot line asks this one for its own line (never relayed onward).
  registerChecksBootLineRoute(app, config);
  // The triage's status line and /models card: the nightly log on this machine.
  registerWikiDecisionTriageStatusRoutes(app, () => realTriageStatusDeps(config));
  // Run now beside that line: one model-off pass through the loop's own half.
  registerWikiDecisionTriageRunRoute(app, () => realTriageRunDeps(config));
  // The find palette's Everywhere section: every registered wiki through three
  // legs. Same group: it reads every wiki's index on this machine.
  registerWikiFindEverywhereRoute(app, config);
  registerWikiFindNamesRoute(app);

  // Atlas tab data: the hybrid Types/Months graph view + curated trails. A PURE
  // projection (`projectAtlas`) over the TTL-cached index — no per-request reads of
  // wiki page files, so a repeat request within the TTL touches no disk. Same
  // registry resolution + `?bot=` alias as the other wiki routes; works for ANY
  // registered wiki. Unknown/absent wiki or a missing dir returns an empty payload
  // (all seven keys present) rather than 5xx.
  app.get("/api/wiki/atlas", async (c) => {
    const emptyAtlas = (error?: string) =>
      c.json({
        types: [],
        nodes: {},
        monthKeys: [],
        months: {},
        topics: [],
        trails: [],
        omitted: { byType: {}, byMonth: {} },
        ...(error ? { error } : {}),
      });
    const { entry, unknownWiki } = resolveWikiRequest(
      getWikiRegistry(),
      c.req.query("wiki"),
      c.req.query("bot"),
      process.env.WIKI_DIR,
    );
    if (unknownWiki) return emptyAtlas("no wiki configured for that name");
    const refresh = c.req.query("refresh") === "1";
    const index = await getWikiIndex({ root: entry?.root, refresh });
    if (!index) return emptyAtlas("wiki directory not found");
    const payload = projectAtlas(index);

    // Semantic overlay: opt-in via `?semantic=1`, and only when the wiki has
    // backing collections. Absent flag ⇒ byte-identical to the pre-PR behavior.
    // Degrade (huginn unreachable / no collections / nothing resolved) leaves the
    // field absent — the rest of the payload is untouched, always HTTP 200.
    const collections = entry?.collections ?? [];
    if (c.req.query("semantic") === "1" && collections.length > 0) {
      const overlay = await getSemanticOverlay(
        config.knowledgeApiUrl,
        entry!.name,
        index,
        collections,
        refresh,
      );
      if (overlay) {
        // Attach the consolidation-gardener pending-proposal topic_keys OUTSIDE the
        // cached overlay object (a fresh DB read per request — pending state must
        // not go 5-min stale like the cached similarity graph). Spread so the
        // cached overlay is never mutated. Degrade-tolerant: a DB hiccup drops the
        // marks (button just renders instead of the gate link), never 5xxs.
        let pendingSynthesisTopics: string[] = [];
        try {
          pendingSynthesisTopics = await getLiveOrAppliedTopicKeysByWiki(entry!.name);
        } catch (err) {
          log.warn("Atlas pending-synthesis topics lookup failed for {wiki}: {error}", {
            wiki: entry!.name,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return c.json({ ...payload, semantic: { ...overlay, pendingSynthesisTopics } });
      }
    }
    return c.json(payload);
  });

  // Draft-synthesis (consolidation gardener): turn a badged Atlas-rail synthesis
  // candidate into ONE `synthesis` proposal in the /wiki/gardener gate for a
  // standalone wiki (mimir). Plain JSON route — the server NEVER trusts the client's
  // badge: it resolves the members in the wiki index, rebuilds a FRESH semantic
  // overlay, and re-runs `computeClusters` to confirm the members form a candidate
  // at some threshold. Dedup (live topic_key) → 409; a second in-flight draft for
  // the same wiki+topic → 409; the draft itself runs DETACHED (respond
  // `{state:"started"}` immediately, /agents visibility via the traced one-shot).
  // Never 5xx on an expected failure; the whole body is wrapped so an unexpected
  // throw returns 500 JSON (mirrors POST /api/wiki/remember).
  app.post("/api/wiki/atlas/draft-synthesis", async (c) => {
    try {
      // Wiki-readonly instance: refuse before the one-shot is even considered.
      // It drafts a PROPOSAL rather than a page, but a readonly instance must not
      // build a gate backlog it can never apply (nor spend the model call).
      const refused = readonlyRefusal(c);
      if (refused) return refused;
      type Body = { wiki?: string; members?: unknown; label?: unknown };
      const body = await c.req.json<Body>().catch(() => ({}) as Body);
      const label = typeof body.label === "string" ? body.label.trim() : "";
      const members =
        Array.isArray(body.members) && body.members.every((m) => typeof m === "string")
          ? (body.members as string[])
          : null;
      if (!label) return c.json({ error: "label is required" }, 400);
      if (!members || members.length === 0) {
        return c.json({ error: "members[] is required" }, 400);
      }
      // Cheap upper guard BEFORE any index/huginn work — reject an oversized payload
      // (the blob guard) without 40+ index lookups. Re-checked post-resolve below.
      if (members.length > RAIL_BLOB_MAX) {
        return c.json({ error: `cluster too large (> ${RAIL_BLOB_MAX} pages)` }, 400);
      }

      const { entry, unknownWiki } = resolveWikiRequest(
        getWikiRegistry(),
        c.req.query("wiki") ?? body.wiki,
        c.req.query("bot"),
        process.env.WIKI_DIR,
      );
      if (unknownWiki || !entry) {
        return c.json({ error: "no wiki configured for that name" }, 404);
      }
      // Per-wiki egress guard, BEFORE the overlay fetch and the drafting one-shot.
      // Collection-less today, so this route is unreachable for the memory wiki —
      // but it is the route a `collections` segment would light up, and the draft
      // it would persist is one the seam guard then refuses forever.
      const egress = egressRefusal(c, entry, unknownWiki);
      if (egress) return egress;
      const collections = entry.collections ?? [];
      if (collections.length === 0) {
        return c.json({ error: "No search collection connected for this wiki" }, 400);
      }

      const index = await getWikiIndex({ root: entry.root });
      if (!index) return c.json({ error: "wiki directory not found" }, 404);

      // Members must resolve in the wiki index; normalize to emitKey form so the
      // candidacy recompute (overlay keys) and dedup agree.
      const normMembers: string[] = [];
      for (const m of members) {
        const page = index.resolveRelPath(m);
        if (!page) return c.json({ error: `member "${m}" is not a page in this wiki` }, 400);
        // A retired (culled) page is not a synthesis source.
        if (page.culled) return c.json({ error: `member "${m}" is a retired page` }, 400);
        normMembers.push(normalizeRelPath(page.relPath));
      }
      if (normMembers.length < RAIL_MIN_MEMBERS) {
        return c.json({ error: `a synthesis cluster needs ≥ ${RAIL_MIN_MEMBERS} members` }, 400);
      }
      if (normMembers.length > RAIL_BLOB_MAX) {
        return c.json({ error: `cluster too large (> ${RAIL_BLOB_MAX} pages)` }, 400);
      }

      // Fresh overlay + candidacy re-check — never trust the client's badge.
      const overlay = await synthesisDraftDeps.getOverlay(
        config.knowledgeApiUrl,
        entry.name,
        index,
        collections,
        true,
      );
      if (!overlay) {
        return c.json({ error: "semantic overlay unavailable — cannot confirm candidacy" }, 400);
      }
      // Candidacy is confirmed without the retired pages, as the reader's rail
      // computes it: the live part of a cluster is what it drafts.
      const culled = new Set(index.pages.filter((p) => p.culled).map((p) => normalizeRelPath(p.relPath)));
      if (!confirmSynthesisCandidate(overlayWithout(overlay, culled), normMembers)) {
        return c.json({ error: "these pages do not form a synthesis candidate" }, 400);
      }

      const topicKey = synthesisTopicKey(label);

      // Dedup: a live (draft/approved) OR applied proposal for this topic already
      // exists — matches the GET's pending-mark, so an applied topic 409s a re-POST.
      const live = await synthesisDraftDeps.getLiveTopics(entry.name);
      if (live.includes(topicKey)) {
        return c.json({ state: "pending", topicKey }, 409);
      }

      const key = inFlightKey(entry.name, topicKey);
      if (synthesisInFlight.has(key)) {
        return c.json({ state: "running", topicKey }, 409);
      }
      // Server-side single-flight per wiki: one concurrent synthesis draft per wiki
      // (v1 contract). Catches the label-drift double-spend where a slider move maps
      // to a different topicKey that slips past the per-topic guard above.
      if (wikiHasInFlightDraft(entry.name)) {
        return c.json({ state: "running", topicKey }, 409);
      }

      // Attribution bot — resolved like Ask/digest/remember. Guard before drafting.
      const { bot } = resolveWikiSynthesisBot(entry, discoverAllBots());
      if (!bot) return c.json({ error: "No synthesis bot for this wiki" }, 409);

      // Launch DETACHED — respond immediately; /agents shows the run via the traced
      // one-shot. The in-flight guard is cleared on settle (success OR failure).
      synthesisInFlight.add(key);
      void synthesisDraftDeps
        .draft({ wiki: entry, members: normMembers, label, index, config, botConfig: bot })
        .then((res) => {
          if (!res.ok) {
            log.warn("Synthesis draft for wiki={wiki} topic={topic} rejected: {reason}", {
              wiki: entry.name,
              topic: topicKey,
              reason: res.reason,
            });
          }
        })
        .catch((err) => {
          log.error("Synthesis draft for wiki={wiki} topic={topic} threw: {error}", {
            wiki: entry.name,
            topic: topicKey,
            error: err instanceof Error ? err.message : String(err),
          });
        })
        .finally(() => synthesisInFlight.delete(key));

      return c.json({ state: "started", topicKey });
    } catch (err) {
      log.error("Draft-synthesis: unexpected failure: {error}", {
        error: err instanceof Error ? err.message : String(err),
      });
      return c.json({ error: "internal error" }, 500);
    }
  });

  // "What's new" digest — an AI summary of the wiki's recent `log.md` entries
  // for the reader's start view. Cached per wiki while `log.md`'s mtime is
  // unchanged; `?refresh=1` regenerates unconditionally. A wiki without a
  // `log.md` (or an unknown/absent wiki) returns `{ digest: null }` so the card
  // simply stays hidden. The stored digest carries plain-markdown `bullets`; we
  // render them to reader HTML here (page mentions → in-reader links) so the
  // persistable form stays render-agnostic.
  app.get("/api/wiki/digest", async (c) => {
    const { entry, unknownWiki } = resolveWikiRequest(
      getWikiRegistry(),
      c.req.query("wiki"),
      c.req.query("bot"),
      process.env.WIKI_DIR,
    );
    if (unknownWiki || !entry) return c.json({ digest: null });
    // Per-wiki egress guard: the digest is a `log.md` summarization one-shot on
    // the wiki's synthesis bot and is gated by NOTHING else (no collections
    // needed). A read-only root with a `log.md` would spend a model call on its
    // contents on the reader's first start-view load.
    //
    // The one refusal in this file that does NOT use the shared `error` key: the
    // What's-new card branches on `data.error` to mean "generation failed — keep
    // the old digest and offer a retry", and a policy refusal is not a failure.
    // `digest: null` with no `error` is the card's own "this wiki has none" state,
    // so it hides — while the 403 STATUS still makes the refusal observable, and
    // is what `wiki-start-cards.ts` keys its own suppression on.
    //
    // It goes through the shared `egressRefusal` with a body responder rather
    // than re-spelling the check: the decision, the root fallback and the log
    // line are the same on every route, only the body differs.
    const digestEgress = egressRefusal(c, entry, unknownWiki, (_wiki, reason) =>
      c.json({ digest: null, readonly: true, reason }, 403),
    );
    if (digestEgress) return digestEgress;

    const logMtimeMs = await readLogMtimeMs(entry.root);
    if (logMtimeMs === null) return c.json({ digest: null });

    const refresh = c.req.query("refresh") === "1";
    const cached = digestCache.get(entry.name);
    const index = await getWikiIndex({ root: entry.root });
    if (!index) return c.json({ digest: null });

    let digest: WikiDigest | null = cached ?? null;
    if (digestCacheDecision(cached, logMtimeMs, refresh) === "regenerate") {
      // Owner-routing: the owning bot synthesizes its own wiki's digest (jarvis
      // wiki → jarvis, nav → melosys); standalone / opus-owned wikis fall back to
      // the research bot. See resolveWikiSynthesisBot.
      const { bot: botConfig } = resolveWikiSynthesisBot(entry, discoverAllBots());
      if (!botConfig) return c.json({ digest: null, error: "no bot available to summarize" });
      // Single-flight: reuse an in-flight generation for this wiki (a second tab
      // or a refresh racing the auto-load joins it) rather than spawning a
      // second connector call.
      let pending = digestInFlight.get(entry.name);
      if (!pending) {
        pending = generateWikiDigest(entry.root, index, config, botConfig).finally(() => {
          digestInFlight.delete(entry.name);
        });
        digestInFlight.set(entry.name, pending);
      }
      try {
        digest = await pending;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.warn("Wiki digest generation failed for {wiki}: {error}", {
          wiki: entry.name,
          error: msg,
        });
        const timedOut = /time?d?\s*out|timeout/i.test(msg);
        return c.json({
          digest: null,
          error: timedOut ? "digest generation timed out" : "digest generation failed",
        });
      }
      if (!digest) return c.json({ digest: null });
      digestCache.set(entry.name, digest);
    }

    if (!digest) return c.json({ digest: null });
    // Render the stored markdown bullets to reader HTML (wikilinks → in-reader
    // page anchors) at response time — cheap, and keeps the cached form plain.
    // Batch mode: each sync's changed pages as reader links built from the
    // page itself, so a title or file name holding `[`, `]` or `|` shows and
    // links as written. A page gone from the index since shows as text. The
    // sync's title reads its wikilinks as their text.
    const syncs = digest.syncs?.map((s) => ({
      date: s.date,
      title: wikiLinksAsText(s.title),
      count: s.pages?.length ?? null,
      html: s.pages?.length
        ? "<ul>" +
          s.pages
            .map((p) => {
              const meta = index.resolveRelPath(p.relPath);
              return "<li>" + (meta ? wikiPageAnchor(meta, p.title, entry.name) : escapeHtml(p.title)) + "</li>";
            })
            .join("") +
          "</ul>"
        : "",
    }));
    return c.json({
      digest: {
        ...digest,
        html: renderWikiHtml(digest.bullets, index.resolve, { wiki: entry.name }),
        ...(syncs ? { syncs } : {}),
      },
    });
  });

  // Read-only index-coverage overview for the reader start view: compares the
  // wiki's on-disk `.md` pages against the deduped union of its backing search
  // collections' document ids (huginn doc `id` IS the wiki-relative path). Reports
  // `missing` (pages in no collection), `ghosts` (indexed ids with no file), and
  // `htmlPages` (explainers — informational, never counted as missing). A wiki
  // with no `collections` returns a clean `{ error }` (Ask-tab precedent). Never
  // 5xx: a failed collection listing degrades to 200 + `errors[]` AND suppresses
  // the coverage fields (a partial union would flag really-indexed pages as
  // missing). `?refresh=1` busts the page-index TTL cache only — the collection
  // listings are 1–2 cheap calls and aren't muninn-side cached in v1.
  // THE STALE CHECK'S FREE HALF (PR 1, `src/wiki/stale.ts`): with `page`, that
  // page's status-line hits, its linking-page buckets when it is a changed page,
  // and *Moved with*; without it, the wiki-wide summary (D31) — every changed
  // page and every page with a hit, with both counts. `asOf` pins «now»
  // (`parseStaleAsOf`); `session` names an agent session in the warm work
  // memo and answers the pages it wrote. Spends and writes nothing: the hits
  // come off the cached index, the buckets read the linking pages from disk
  // and are cached on that index. `refresh=1` rebuilds the index first, so a
  // report right after a git or editor write judges the new text (the CLI
  // `scripts/wiki-stale.ts` always sends it; the reader never does). Tool
  // half: `MUNINN_PROFILE=nais` drops it, so the read slice's refresh
  // throttle does not apply.
  app.get("/api/wiki/stale", async (c) => {
    const { entry, unknownWiki } = resolveWikiRequest(
      getWikiRegistry(),
      c.req.query("wiki"),
      c.req.query("bot"),
      process.env.WIKI_DIR,
    );
    // Why the model checks (PR 2a) are refused here, if they are: the
    // instance switch, else this wiki's root in `WIKI_READONLY_ROOTS`. On
    // every answer, refusals included, so the script can say so.
    if (unknownWiki || !entry) return c.json({ error: "no wiki configured for that name", readonly: isWikiReadonly() ? "instance" : false }, 404);
    const readonly = isWikiReadonly() ? "instance" : isReadonlyWikiRoot(entry.root) ? "root" : false;
    const asOfMs = parseStaleAsOf(c.req.query("asOf"));
    if (asOfMs === null) return c.json({ error: "asOf must be a calendar day YYYY-MM-DD, an ISO instant with its zone, or 13-digit epoch ms", readonly }, 400);
    const index = await getWikiIndex({ root: entry.root, refresh: c.req.query("refresh") === "1" });
    if (!index) return c.json({ error: "wiki directory not found", readonly }, 503);
    const base = { wiki: entry.name, readonly };
    const session = (c.req.query("session") ?? "").trim();
    if (session) {
      // From a refresh started after this request, not the background memo:
      // a handoff asks right after the session's last write. A row with no
      // provider matches on its bare id.
      const matches = (s: { provider: string; id: string }) => {
        const p = mapLedgerProvider(s.provider);
        return sessionRefMatches(p ? `${p}:${s.id}` : s.id, session);
      };
      const { memo, timedOut } = await workSessionsForSession(index.root);
      const found = memo?.sessions.find(matches);
      // Reserved pages (`index`/`log`/`CLAUDE`) are bookkeeping nearly every
      // session writes; they are never changed pages.
      const pages = found
        ? [
            ...new Set(
              found.files
                .map((f) => index.resolveRelPath(f.p)?.relPath)
                .filter((r): r is string => !!r && !isReservedBasename(r)),
            ),
          ]
        : [];
      return c.json({
        ...base,
        session: {
          id: session,
          found: !!found,
          ...(memo
            ? {
                sinceMs: memo.sinceMs,
                asOfMs: memo.asOfMs,
                truncated: memo.truncated,
                ...(found && found.files.length >= WORK_SESSION_FILE_CAP ? { filesCapped: true } : {}),
              }
            : { error: "no work-sessions memo is warm for this wiki" }),
          ...(timedOut ? { refreshTimedOut: true } : {}),
          pages,
        },
      });
    }
    const pageRef = (c.req.query("page") ?? "").trim();
    // PR 2a: the cached verdicts. A hit counts as a stale status line only
    // once confirmed (D11, D26); a verdict read that fails leaves every hit
    // unconfirmed and says so (`verdicts: "unavailable"`), never a 5xx.
    if (!pageRef) {
      const summary = await staleSummary(index, { asOfMs });
      const hitsByPage = summary.pages.map((r) => [r.relPath, index.statusLineHits?.get(r.relPath) ?? []] as const);
      let confirmations: Map<string, VerdictView> | null = null;
      try {
        confirmations = await hitConfirmations(entry.name, index, hitsByPage);
      } catch (err) {
        log.warn("Stale verdicts unavailable: {error}", { error: err instanceof Error ? err.message : String(err) });
      }
      const pages = summary.pages.map((r) => {
        const hits = index.statusLineHits?.get(r.relPath) ?? [];
        return { ...r, hits: hits.length, staleLines: confirmations ? hits.filter((h) => isConfirmedStale(confirmations!.get(hitKey(r.relPath, h)))).length : 0 };
      });
      // PR 3 (D29): a To-check page whose current passage carries a `fixed`
      // row is counted out, as the page report counts it out. The `fixed`
      // rows live in the verdict store: when it is down, a row's To check may
      // still hold fixed pages, so the row says `fixed: "unavailable"` (its M
      // an upper bound, shown as unknown) instead of passing as exact.
      // Slice R (D35): each row's To-check pages by their verdicts, read as
      // the page branch reads them (`passageVerdicts`), so the reader counts
      // open work: `outOfDate` (stale) and `unchecked` (none or unsure). A row
      // whose verdicts cannot be read says `passages: "unavailable"`: its open
      // counts are unknown, never a false «agree».
      const fixedUnknown = new Set<string>();
      const passagesUnknown = new Set<string>();
      let fixedPages: Set<string> | null = null;
      if (confirmations) {
        try {
          fixedPages = (await staleVerdictStore().pages?.(entry.name, "fixed")) ?? new Set<string>();
        } catch (err) {
          log.warn("Stale fixed verdicts unavailable: {error}", { error: err instanceof Error ? err.message : String(err) });
        }
      }
      const rowsOpen: (typeof pages[number] & { unchecked: number; outOfDate: number; settled: number })[] = pages.map((r) => ({ ...r, unchecked: 0, outOfDate: 0, settled: 0 }));
      for (const r of rowsOpen) {
        if (!r.toCheck) continue;
        if (!fixedPages) fixedUnknown.add(r.relPath);
        if (!confirmations) {
          // The store is down: every To-check page counts as unchecked, shown as unknown.
          r.unchecked = r.toCheck;
          passagesUnknown.add(r.relPath);
          continue;
        }
        const o = await staleRowOpen(r.toCheck, {
          buckets: () => linkingBuckets(index, r.relPath, { asOfMs }),
          ...(fixedPages?.size ? { fixed: (changed: string, linking: readonly LinkingPage[]) => fixedLinkingPages({ wiki: entry.name, index, changed, linking, fixedPages: fixedPages! }) } : {}),
          verdicts: (changed, open) => passageVerdicts(entry.name, index, changed, open),
          warn: (what, err) =>
            log.warn(`Stale ${what === "fixed" ? "fixed" : "passage"} verdicts unavailable for {page}: {error}`, { page: r.relPath, error: err instanceof Error ? err.message : String(err) }),
        });
        Object.assign(r, { toCheck: o.toCheck, unchecked: o.unchecked, outOfDate: o.outOfDate, settled: o.settled });
        if (o.fixedUnknown) fixedUnknown.add(r.relPath);
        if (o.passagesUnknown) passagesUnknown.add(r.relPath);
      }
      // PR 3 (D31): the fixes waiting in the Gardener, per changed page. A
      // page with fixes in review is a row even when nothing else is.
      const review = await inReviewFor(entry.name);
      const rows: (typeof rowsOpen[number] & { inReview?: number; fixed?: "unavailable"; passages?: "unavailable" })[] = rowsOpen;
      for (const r of rows) {
        if (fixedUnknown.has(r.relPath)) r.fixed = "unavailable";
        if (passagesUnknown.has(r.relPath)) r.passages = "unavailable";
      }
      if (review) {
        for (const r of rows) {
          const n = review.get(r.relPath)?.fixes;
          if (n) r.inReview = n;
        }
        for (const [rel, rv] of review) {
          if (rows.some((r) => r.relPath === rel)) continue;
          const m = index.resolveRelPath(rel);
          rows.push({ relPath: rel, title: m ? (m.displayTitle ?? m.title) : rel, staleLines: 0, toCheck: 0, unchecked: 0, outOfDate: 0, settled: 0, changed: false, dirty: m?.gitDirty === true, hits: 0, inReview: rv.fixes });
        }
      }
      // The summary's order, on the confirmed count (`staleSummary` sorted on the free hits).
      rows.sort((a, b) => b.staleLines + b.toCheck - (a.staleLines + a.toCheck) || (b.lastChangeMs ?? 0) - (a.lastChangeMs ?? 0) || a.relPath.localeCompare(b.relPath));
      return c.json({
        ...base,
        ...summary,
        totals: {
          ...summary.totals,
          staleLines: rows.reduce((n, r) => n + r.staleLines, 0),
          toCheck: rows.reduce((n, r) => n + r.toCheck, 0),
          unchecked: rows.reduce((n, r) => n + r.unchecked, 0),
          outOfDate: rows.reduce((n, r) => n + r.outOfDate, 0),
          hits: rows.reduce((n, r) => n + r.hits, 0),
          ...(review ? { inReview: rows.reduce((n, r) => n + (r.inReview ?? 0), 0) } : {}),
        },
        pages: rows,
        ...(confirmations ? {} : { verdicts: "unavailable" }),
        ...(fixedUnknown.size ? { fixed: "unavailable" } : {}),
        ...(passagesUnknown.size ? { passages: "unavailable" } : {}),
        ...(review ? {} : { inReview: "unavailable" }),
      });
    }
    const meta = resolvePageRef(index, pageRef, pageRef);
    if (!meta) return c.json({ ...base, error: `no page ${pageRef}` }, 404);
    const report = await stalePageReport(index, meta, { asOfMs });
    let confirmations: Map<string, VerdictView> | null = null;
    let verdictsByLinking = new Map<string, VerdictView>();
    try {
      confirmations = await hitConfirmations(entry.name, index, [[meta.relPath, report.hits]]);
      if (report.buckets) verdictsByLinking = await passageVerdicts(entry.name, index, report.buckets.relPath, report.buckets.linking);
    } catch (err) {
      confirmations = null;
      log.warn("Stale verdicts unavailable: {error}", { error: err instanceof Error ? err.message : String(err) });
    }
    const hits = report.hits.map((h) => ({ ...h, confirmation: confirmations?.get(hitKey(meta.relPath, h)) ?? ("unconfirmed" as const) }));
    // PR 3 (D29): a To-check page whose current passage carries a `fixed` row
    // was fixed through the Stale check; it counts as Changed since.
    // With the verdict store down the fixed set is unknown, so To check is an
    // upper bound and the answer says `fixed: "unavailable"`, as the summary's rows do.
    let fixed = new Set<string>();
    let fixedUnknown = false;
    if (report.buckets?.counts.toCheck) {
      if (!confirmations) fixedUnknown = true;
      else {
        try {
          fixed = await fixedLinkingPages({ wiki: entry.name, index, changed: report.buckets.relPath, linking: report.buckets.linking });
        } catch (err) {
          fixedUnknown = true;
          log.warn("Stale fixed verdicts unavailable: {error}", { error: err instanceof Error ? err.message : String(err) });
        }
      }
    }
    const review = (await inReviewFor(entry.name))?.get(meta.relPath);
    // Slice R (D37): what changed on the changed page, the tab's first box.
    let change: StaleChange | undefined;
    if (report.buckets) {
      try {
        change = await staleChange(index, meta, asOfMs);
      } catch (err) {
        log.warn("Stale change box unavailable for {page}: {error}", { page: meta.relPath, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return c.json({
      ...base,
      ...report,
      ...(change ? { change } : {}),
      hits,
      staleLines: hits.filter((h) => h.confirmation !== "unconfirmed" && h.confirmation.verdict === "stale").length,
      buckets: report.buckets
        ? {
            ...report.buckets,
            counts: fixed.size
              ? { ...report.buckets.counts, toCheck: report.buckets.counts.toCheck - fixed.size, changedSince: report.buckets.counts.changedSince + fixed.size }
              : report.buckets.counts,
            linking: report.buckets.linking.map((l) => {
              if (fixed.has(l.relPath)) return { ...l, bucket: "changedSince" as const, verdict: { verdict: "fixed" as const, reason: "Fixed through the Stale check", edit: null, checkedAt: 0, checkedBy: "reader" } };
              const v = verdictsByLinking.get(l.relPath);
              return v ? { ...l, verdict: v } : l;
            }),
          }
        : null,
      ...(review ? { inReview: review } : {}),
      ...(confirmations ? {} : { verdicts: "unavailable" }),
      ...(fixedUnknown ? { fixed: "unavailable" } : {}),
    });
  });

  /** PR 3 (D31): the live Stale check proposals per changed page, or null
   *  when the proposals cannot be read (the ⧗ states then show nothing). */
  async function inReviewFor(wiki: string): Promise<Map<string, StaleInReview> | null> {
    try {
      return inReviewByChanged(await staleProposalStore().liveStaleCheck(wiki));
    } catch (err) {
      log.warn("Stale check proposals unavailable: {error}", { error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  }

  // THE STALE CHECK'S MODEL HALF (PR 2a, `src/wiki/stale-confirm.ts`).
  // Both refuse on a readonly instance (D25) and on a readonly root (the
  // egress guard, which reads the root), take JSON only and resolve the wiki
  // like the GET above. `refresh` (body `true`/`"1"`, or `?refresh=1`)
  // rebuilds the index first, as on the GET: Check's buckets then come off
  // the text on disk, the text its passage key (`changedHashOf`) reads.
  const staleRequest = async (c: Context) => {
    const notJson = requireJsonRequest(c);
    if (notJson) return { refusal: notJson } as const;
    const ro = readonlyRefusal(c);
    if (ro) return { refusal: ro } as const;
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const str = (k: string) => (typeof body[k] === "string" ? (body[k] as string).trim() : "");
    const { entry, unknownWiki } = resolveWikiRequest(getWikiRegistry(), str("wiki") || c.req.query("wiki"), undefined, process.env.WIKI_DIR);
    if (unknownWiki || !entry) return { refusal: c.json({ error: "no wiki configured for that name" }, 404) } as const;
    const egress = egressRefusal(c, entry, unknownWiki);
    if (egress) return { refusal: egress } as const;
    const asOfMs = parseStaleAsOf(str("asOf") || undefined);
    if (asOfMs === null) return { refusal: c.json({ error: "asOf must be a calendar day YYYY-MM-DD, an ISO instant with its zone, or 13-digit epoch ms" }, 400) } as const;
    const refresh = body.refresh === true || body.refresh === "1" || c.req.query("refresh") === "1";
    const index = await getWikiIndex({ root: entry.root, refresh });
    if (!index) return { refusal: c.json({ error: "wiki directory not found" }, 503) } as const;
    const pageRef = str("page");
    if (!pageRef) return { refusal: c.json({ error: "page is required" }, 400) } as const;
    const meta = resolvePageRef(index, pageRef, pageRef);
    if (!meta) return { refusal: c.json({ error: `no page ${pageRef}` }, 404) } as const;
    return { entry, index, meta, asOfMs, str } as const;
  };

  // Check (D6): one model call per To-check linking page of a changed page,
  // at most 10 a request, progress as server-sent events (`start`, one
  // `verdict` or `error` per page, `done`; `app_error` once the stream is
  // committed). Everything refusable is refused as JSON before the stream.
  app.post("/api/wiki/stale/check", async (c) => {
    // The budget runs from the request's arrival, so the index and the
    // buckets count against it (A11).
    const { budgetMs, graceMs } = checkBudget();
    const deadlineAt = Date.now() + budgetMs;
    const r = await staleRequest(c);
    if ("refusal" in r) return r.refusal;
    const { entry, index, meta, asOfMs } = r;
    const { bot } = resolveWikiSynthesisBot(entry, discoverAllBots());
    if (!bot) return c.json({ error: "No routing bot for this wiki" }, 409);
    // Bun cuts a response at the server's idleTimeout (255 s) however often it
    // writes (measured, Bun 1.3.10), so the timer is off for this request and
    // the race below bounds the stream instead. `c.env` is the Bun server
    // (`src/index.ts`); a test's `app.request` has none.
    (c.env as { timeout?: (req: Request, seconds: number) => void } | undefined)?.timeout?.(c.req.raw, 0);
    return streamSSE(c, async (stream) => {
      // Set when the reader disconnects: Hono cancels the response stream and
      // runs `onAbort` (its `write` swallows errors, so a failed write says nothing).
      let gone = false;
      // A comment frame no client sees as an event, for a proxy's read timeout.
      const heartbeat = setInterval(() => {
        if (!gone) void stream.write(": heartbeat\n\n");
      }, checkHeartbeatMs());
      stream.onAbort(() => {
        gone = true;
        clearInterval(heartbeat);
      });
      const send = async (e: StaleCheckEvent | { type: "app_error"; message: string }) => {
        if (gone) return;
        await stream.writeSSE({ event: e.type, data: JSON.stringify(e) });
      };
      let overrun: ReturnType<typeof setTimeout> | undefined;
      const outOfTime = new Promise<"timeout">((r) => (overrun = setTimeout(() => r("timeout"), deadlineAt + graceMs - Date.now())));
      try {
        const run = runStaleCheck({
          wiki: entry.name,
          index,
          relPath: meta.relPath,
          ...(asOfMs !== undefined ? { asOfMs } : {}),
          bot,
          onEvent: send,
          isGone: () => gone,
          deadlineAt,
        });
        const ran = await Promise.race([run, outOfTime]);
        if (ran === "timeout") {
          // The run goes on in the background: it starts no call and sends nothing more.
          void run.catch(() => {});
          log.warn("Stale check for {page} ran {graceMs} ms past its budget; the stream ends", { page: meta.relPath, graceMs });
          await send({ type: "app_error", message: CHECK_TIMED_OUT });
          gone = true;
        } else if (!ran) await send({ type: "app_error", message: `${meta.relPath} is not a changed page${asOfMs !== undefined ? " as of that date" : ""}: it has no linking pages to check` });
      } catch (err) {
        log.warn("Stale check failed for {page}: {error}", { page: meta.relPath, error: err instanceof Error ? err.message : String(err) });
        await send({ type: "app_error", message: CHECK_FAILED });
      } finally {
        clearTimeout(overrun);
        clearInterval(heartbeat);
      }
    });
  });

  // Still true / Not a status (D7): a reader's verdict row. The key is
  // derived here from the page as it is now, never taken from the client.
  // `kind: "status-line"` names a hit by `line` + `target`; `kind: "passage"`
  // names a changed `page` and its To-check `linking` page.
  app.post("/api/wiki/stale/verdict", async (c) => {
    const r = await staleRequest(c);
    if ("refusal" in r) return r.refusal;
    const { entry, index, meta, asOfMs, str } = r;
    const verdict = str("verdict");
    if (verdict !== "true" && verdict !== "not-status") return c.json({ error: "verdict must be true or not-status" }, 400);
    const kind = str("kind");
    if (kind === "status-line") {
      const body = await c.req.json<{ line?: unknown }>().catch(() => ({}) as { line?: unknown });
      const line = Number(body.line);
      const target = str("target");
      const hit = (index.statusLineHits?.get(meta.relPath) ?? []).find((h) => h.line === line && (!target || h.target === target));
      if (!hit) return c.json({ error: `no status-line hit on ${meta.relPath} line ${str("line") || body.line}` }, 404);
      const row = await staleVerdictStore().upsert({
        wiki: entry.name,
        kind: "status-line",
        page: meta.relPath,
        keyHash: statusLineVerdictKey(index, meta.relPath, hit),
        verdict,
        reason: verdict === "true" ? "Marked still true by a reader" : "Marked not a status by a reader",
        edit: null,
        checkedBy: "reader",
      });
      return c.json({ ok: true, verdict: row.verdict, checkedAt: row.checkedAt });
    }
    if (kind === "passage") {
      const linkingRef = str("linking");
      const report = await stalePageReport(index, meta, asOfMs !== undefined ? { asOfMs } : {});
      const l = report.buckets?.linking.find((x) => x.relPath === linkingRef && x.bucket === "toCheck");
      if (!l) return c.json({ error: `${linkingRef || "(no linking page)"} is not a page to check for ${meta.relPath}` }, 404);
      const changedHash = await changedHashOf(index, meta.relPath);
      if (changedHash === null) return c.json({ error: `${meta.relPath} cannot be read, so its verdicts have no key` }, 409);
      const row = await staleVerdictStore().upsert({
        wiki: entry.name,
        kind: "passage",
        page: l.relPath,
        keyHash: passageVerdictKey(index, meta.relPath, changedHash, l),
        verdict,
        reason: verdict === "true" ? "Marked still true by a reader" : "Marked not a status by a reader",
        edit: null,
        checkedBy: "reader",
      });
      return c.json({ ok: true, verdict: row.verdict, checkedAt: row.checkedAt });
    }
    return c.json({ error: "kind must be status-line or passage" }, 400);
  });

  // THE STALE CHECK'S FIX PATHS (PR 3, `src/wiki/stale-fix.ts`). Both name a
  // drafted fix on the open page's STALE tab — `kind: "status-line"` by
  // `target` (+ `line`), `kind: "passage"` by its To-check `linking` page,
  // `variant` new or home, `old` as the tab showed it — and read the edit off
  // the stored verdict, never off the body. Both refuse like Check and the
  // verdict route (readonly instance, readonly root, not JSON, unknown wiki or
  // page).
  const fixRequestOf = (body: Record<string, unknown>, asOfMs: number | undefined): StaleFixRequest => ({
    kind: typeof body.kind === "string" ? body.kind : "",
    variant: typeof body.variant === "string" ? body.variant : "new",
    ...(typeof body.target === "string" ? { target: body.target } : {}),
    ...(Number.isFinite(Number(body.line)) && body.line !== undefined ? { line: Number(body.line) } : {}),
    ...(typeof body.linking === "string" ? { linking: body.linking } : {}),
    ...(typeof body.old === "string" ? { old: body.old } : {}),
    ...(asOfMs !== undefined ? { asOfMs } : {}),
  });

  // Apply (D9): one page write through the per-wiki write queue
  // (`writeWikiPage`): read, CAS on the page's bytes, place the edit again on
  // those bytes (`placeStaleEdit` recomputes the windows), write, `log.md`;
  // the index refresh and the commit tail outside the section. Then a `fixed`
  // verdict on the new passage (D29).
  app.post("/api/wiki/stale/apply", async (c) => {
    const r = await staleRequest(c);
    if ("refusal" in r) return r.refusal;
    const { entry, index, meta, asOfMs } = r;
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const fix = await resolveStaleFix({ wiki: entry.name, index, anchor: meta, req: fixRequestOf(body, asOfMs) });
    if (!fix.ok) return c.json({ error: fix.error }, fix.status);
    const target = index.resolveRelPath(fix.edit.page);
    if (!target) return c.json({ error: `no page ${fix.edit.page}` }, 404);
    // A page a live Gardener card holds (a group, or an ungrouped update
    // draft): a write here would stale that card.
    try {
      const held = heldBy(await staleProposalStore().liveHolders(entry.name), target.relPath);
      if (held) return c.json({ error: heldMessage(held), held: true }, 409);
    } catch (err) {
      log.warn("Stale apply: Gardener cards unavailable: {error}", { error: err instanceof Error ? err.message : String(err) });
      return c.json({ error: "The Gardener's cards could not be read, so the page's claim is unknown." }, 503);
    }
    // The raw bytes, as the write seam reads them for its CAS.
    const current = await defaultPageWriteIo(entry.root).readFile(path.join(entry.root, target.relPath));
    if (current === null) return c.json({ error: `${target.relPath} cannot be read` }, 409);
    const owningBot = entry.source === "bot" ? discoverAllBots().find((b) => b.name.toLowerCase() === entry.name.toLowerCase()) : undefined;
    const push = owningBot?.wikiAutoCommit?.push ?? true;
    // The written page's linking passages' keys under its current hash, so its
    // verdicts follow it to the new hash (a fix is not a substantive edit).
    let snapshots: PassageKeySnapshot[] = [];
    try {
      snapshots = await snapshotPassageKeys(index, [{ relPath: target.relPath, content: current }]);
    } catch (err) {
      log.warn("Stale apply: passage keys not read for {page}: {error}", { page: target.relPath, error: err instanceof Error ? err.message : String(err) });
    }
    let refusal: string | null = null;
    let dirty: string | null = null;
    let line = 0;
    const result = await writeWikiPage({
      wikiDir: entry.root,
      relPath: target.relPath,
      baseHash: sha256(current),
      staleReason: "The page changed while the fix was applied. Reload and try again.",
      collections: entry.collections ?? [],
      logKind: "stale-check",
      logTitle: target.title ?? target.relPath,
      logLine: () => `line ${line}, stale after [[${fix.edit.link.replace(/\.mdx?$/i, "")}]], fixed via the wiki reader's Stale check`,
      commitMessage: `[stale-check] apply: ${target.relPath}`,
      now: () => Date.now(),
      // The fix commit is not a page change, so it must not carry a hand edit:
      // a page with uncommitted changes is refused, under the section.
      proceed: async () => {
        const has = await pageHasUncommittedChanges(entry.root, target.relPath);
        if (has === false) return true;
        dirty = has === null ? `${target.relPath}: git status failed, so its uncommitted edits are unknown` : `${target.relPath} has uncommitted edits — commit them first`;
        return false;
      },
      transform: (raw) => {
        const placed = placeStaleEdit(raw, fix.edit, index);
        if (!placed.ok) {
          refusal = placed.reason;
          return null;
        }
        line = placed.line;
        return placed.content;
      },
      ...defaultPageWriteIo(entry.root),
      reindex: async (collection) => {
        await postCollectionUpdate(config.knowledgeApiUrl, collection);
      },
      commit: (paths, message) => commitWikiChange(entry.root, paths, message, { push }),
    });
    if (result.outcome === "forbidden") return c.json({ error: result.reason, readonly: true }, 403);
    if (result.outcome === "stale") return c.json({ error: result.reason, stale: true }, 409);
    if (result.outcome === "locked") return c.json({ error: result.reason, locked: true }, 409);
    if (dirty) return c.json({ error: dirty, dirty: true }, 409);
    if (refusal) return c.json({ error: refusal, refused: true }, 409);
    if (result.outcome !== "written") return c.json({ error: result.outcome === "error" ? result.reason : "nothing was written" }, 500);
    let fixedRows = 0;
    try {
      // Rebuilt AFTER the commit tail: the write's own refresh ran while the
      // page was still uncommitted, which reads it as changed by its mtime.
      const fresh = await getWikiIndex({ root: entry.root, refresh: true });
      if (fresh) {
        fixedRows = await writeFixedVerdicts({ wiki: entry.name, index: fresh, edits: [fix.edit] });
        await carryPassageVerdicts({ wiki: entry.name, index: fresh, snapshots });
      }
    } catch (err) {
      log.warn("Stale apply: the fixed verdict was not written for {page}: {error}", { page: target.relPath, error: err instanceof Error ? err.message : String(err) });
    }
    return c.json({ ok: true, page: target.relPath, line, fixed: fixedRows, committed: result.commit?.committed ?? false, ...commitFailureFields(result.commit) });
  });

  // Send to Gardener (D20): a Stale check proposal group for the open page,
  // never an edit to an open one (`sendStaleFix`).
  app.post("/api/wiki/stale/send", async (c) => {
    const r = await staleRequest(c);
    if ("refusal" in r) return r.refusal;
    const { entry, index, meta, asOfMs } = r;
    // The gate lists a wiki's proposals only where it has a bot or search
    // collections (`isGardenerWiki`); a card sent elsewhere would be unreachable.
    if (entry.source !== "bot" && !(entry.collections && entry.collections.length > 0)) {
      return c.json({ error: "This wiki has no Gardener review page (no bot and no search collections). Apply the fix instead." }, 409);
    }
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const fix = await resolveStaleFix({ wiki: entry.name, index, anchor: meta, req: fixRequestOf(body, asOfMs) });
    if (!fix.ok) return c.json({ error: fix.error }, fix.status);
    try {
      const out = await sendStaleFix({ wiki: entry.name, wikiDir: entry.root, index, changed: meta.relPath, edit: fix.edit });
      if (out.outcome === "refused") return c.json({ error: out.error }, out.status);
      return c.json({ ok: true, ...out });
    } catch (err) {
      log.warn("Stale send failed for {page}: {error}", { page: meta.relPath, error: err instanceof Error ? err.message : String(err) });
      return c.json({ error: "The fix could not be sent to the Gardener. The server log has the details." }, 503);
    }
  });

  // The status date check (`src/wiki/status-date-check.ts`): one page's
  // `status_date` against the newest merge among its `prs:`, read from the PR
  // states the work map card's check cached. It asks GitHub nothing.
  registerWikiClaimCheckRoute(app, config);

  app.get("/api/wiki/index-coverage", async (c) => {
    const nullCoverage = (extra: Partial<IndexCoverageResponse> & { error?: string }) =>
      c.json({
        collections: [] as string[],
        totalMd: null,
        indexed: null,
        missing: null,
        excludedByRule: null,
        ghosts: null,
        htmlPages: 0,
        generatedAt: Date.now(),
        ...extra,
      });

    const { entry, unknownWiki } = resolveWikiRequest(
      getWikiRegistry(),
      c.req.query("wiki"),
      c.req.query("bot"),
      process.env.WIKI_DIR,
    );
    if (unknownWiki || !entry) {
      return nullCoverage({ error: "no wiki configured for that name" });
    }
    const collections = entry.collections ?? [];
    if (collections.length === 0) {
      return nullCoverage({ error: "no search collection connected for this wiki" });
    }
    const index = await getWikiIndex({ root: entry.root, refresh: c.req.query("refresh") === "1" });
    if (!index) {
      return nullCoverage({ collections, error: "wiki directory not found" });
    }

    const pageRelPaths = index.pages.map((p) => p.relPath);

    // Best-effort source of each collection's reader include/exclude patterns —
    // one degrade-tolerant `/api/collections` call. Present only on a huginn that
    // exposes the pattern fields; absent (older huginn / unreachable) ⇒ no
    // excludedByRule partition (meta pages stay in `missing`). Never blocks the
    // main coverage: a failure here just omits the partition, it doesn't error.
    const patternsByCollection = await fetchCollectionPatterns(config.knowledgeApiUrl);

    // List each collection sequentially — never fan unbounded concurrency at
    // huginn's Python server (shared `listCollections` helper). A listing that
    // fails contributes an error entry (empty ids), which the pure builder turns
    // into the suppress-coverage path.
    const { byCollection, errors } = await listCollections(config.knowledgeApiUrl, collections);
    const errorByCollection = new Map(errors.map((e) => [e.collection, e]));
    const listings: CoverageListing[] = collections.map((collection) => {
      const err = errorByCollection.get(collection);
      if (err) return { ids: [], error: err };
      const ids = (byCollection[collection] ?? [])
        .map((d) => d.id)
        .filter((id): id is string => typeof id === "string");
      return { ids, patterns: patternsByCollection.get(collection) };
    });

    // Dirty-state probe for the Index card's "uncommitted changes: N" badge.
    // Independent of collections (a git fact about the wiki dir); cheap + never
    // throws (non-repo ⇒ 0). Attached alongside the coverage fields.
    const dirty = await wikiDirtyStat(entry.root);
    return c.json({
      ...buildIndexCoverageResponse(collections, pageRelPaths, listings),
      ...dirty,
    });
  });

  // Manual reindex trigger for the reader's Index card. Resolves the wiki exactly
  // like index-coverage, then POSTs huginn's `/api/collections/<c>/update` for
  // EACH backing collection. huginn's CAS 409 (a rebuild already in flight — the
  // nightly job may be running) maps to the honest `already-running` state, NOT a
  // failure. There is no muninn-side mutex — huginn's CAS is the serialization
  // point. Never 5xx: an unknown / collection-less wiki returns 200 + `{ error }`;
  // an unreachable huginn returns 200 with per-collection `error` entries.
  app.post("/api/wiki/reindex", async (c) => {
    const { entry, unknownWiki } = resolveWikiRequest(
      getWikiRegistry(),
      c.req.query("wiki"),
      c.req.query("bot"),
      process.env.WIKI_DIR,
    );
    if (unknownWiki || !entry) {
      return c.json({ collections: [], error: "no wiki configured for that name" });
    }
    // Per-wiki egress guard. Reindexing ships every page BODY to huginn's
    // embedder — the one non-model way this wiki's content leaves the machine.
    // It is collection-gated today (a read-only root with no `wikiCollections`
    // returns the clean error below anyway), which is exactly why the guard is
    // worth stating: the gate is one `WIKI_EXTRA` third segment away from being
    // open, and that segment is a cosmetic-looking edit.
    const reindexEgress = egressRefusal(c, entry, unknownWiki);
    if (reindexEgress) return reindexEgress;
    const collections = entry.collections ?? [];
    if (collections.length === 0) {
      return c.json({ collections: [], error: "no search collection connected for this wiki" });
    }
    const response = await buildReindexResponse(collections, (name) =>
      postCollectionUpdate(config.knowledgeApiUrl, name),
    );
    return c.json(response);
  });

  // Reindex status proxy for the Index card's poll loop: same resolution, then
  // proxies each collection's huginn `/api/collections/<c>/update-status`. A failed
  // status fetch degrades to `status: "unknown"` + error for that entry (never
  // 5xx). Same unknown / collection-less contract as the trigger route.
  app.get("/api/wiki/reindex-status", async (c) => {
    const { entry, unknownWiki } = resolveWikiRequest(
      getWikiRegistry(),
      c.req.query("wiki"),
      c.req.query("bot"),
      process.env.WIKI_DIR,
    );
    if (unknownWiki || !entry) {
      return c.json({ collections: [], error: "no wiki configured for that name" });
    }
    const collections = entry.collections ?? [];
    if (collections.length === 0) {
      return c.json({ collections: [], error: "no search collection connected for this wiki" });
    }
    const response = await buildReindexStatusResponse(collections, (name) =>
      getCollectionUpdateStatus(config.knowledgeApiUrl, name),
    );
    return c.json(response);
  });

  // Semantic "Similar" articles for one page: a query built from the page's
  // title + tags + first body paragraph, searched against the wiki's backing
  // collections, then resolved back onto pages in the SAME wiki. Powers the
  // reader's Connections panel "Similar" section (fetched lazily after render).
  // Same registry resolution + `?bot=` alias as the other wiki routes. A wiki
  // with no `collections` (or an unknown name) is a clean 404 (Ask precedent);
  // an unreachable Huginn degrades to `{ similar: [] }` + a warn (never errors
  // the page). Explainers query on title only (no markdown body to read).
  app.get("/api/wiki/similar", async (c) => {
    // `relPath` is the collision-proof key (`/api/wiki/page`'s pattern): on a wiki
    // with same-stem pages the `page` name resolves first-stem-match, so the rail
    // would show ANOTHER page's cousins under this one. `page` stays for callers
    // that only hold a name (rendered wikilinks, older clients).
    const relPathQ = c.req.query("relPath");
    const pageName = c.req.query("page");
    if (!relPathQ && !pageName) {
      return c.json({ error: "relPath or page query param required" }, 400);
    }
    const { entry, unknownWiki } = resolveWikiRequest(
      getWikiRegistry(),
      c.req.query("wiki"),
      c.req.query("bot"),
      process.env.WIKI_DIR,
    );
    // Per-wiki egress guard, BEFORE the collection check — this route reads the
    // page off disk and ships its title + tags + first body paragraph to huginn's
    // embedder as a search query, the same "this wiki's content leaves the
    // machine" shape that puts `/api/wiki/reindex` on the list. Loopback does not
    // bound it, and the rail fetches on every page open, which makes it the
    // highest-VOLUME egress the reader has. (`/api/wiki/html`, its sibling, serves
    // a local file — to the reader's iframe or, via the <Embed> open-in-new-tab
    // link, as a top-level document under a CSP `sandbox` — and reaches nothing;
    // unguarded on purpose.) Ordered ahead of the collection check for the same reason every
    // other prologue is: a policy refusal must not depend on configuration that
    // happens to stop the call today.
    const similarEgress = egressRefusal(c, entry, unknownWiki);
    if (similarEgress) return similarEgress;
    if (unknownWiki || !entry) return c.json({ error: "no wiki configured for that name" }, 404);
    const collections = entry.collections ?? [];
    if (collections.length === 0) {
      return c.json({ error: "no search collection connected for this wiki" }, 404);
    }
    const index = await getWikiIndex({ root: entry.root });
    if (!index) return c.json({ error: "wiki directory not found" }, 404);
    const meta = relPathQ ? index.resolveRelPath(relPathQ) : index.resolve(pageName!);
    if (!meta) {
      const which = relPathQ ? `relPath "${relPathQ}"` : `name "${pageName}"`;
      return c.json({ error: `no wiki page for ${which}` }, 404);
    }

    // Build query + search + resolve is shared with the Explain route. Best-effort:
    // a Huginn failure resolves to [] (section hides), never errors the page.
    const search: SimilarSearchFn = similarSearchFn ?? ((baseUrl, p) => fetchKnowledgeApi(baseUrl, p));
    const similar = await fetchSimilarPages(entry, index, meta, config, search);
    return c.json({ similar });
  });

  // Wiki Ask tab: research-style cited Q&A scoped to a single wiki's search
  // collections. Mirrors /api/research/ask (SSE over GET, bounded `history`
  // replayed from the client) but pins the corpus to the selected wiki's
  // `collections` and enriches each citation with the matched wiki page name so
  // the reader can open it in-place. A wiki with no collections (or an unknown
  // name) returns a clean app_error instead of searching the whole corpus.
  app.get("/api/wiki/ask", async (c) => {
    const question = (c.req.query("q") ?? "").trim();
    if (!question) return c.json({ error: "Missing query parameter: q" }, 400);

    const registry = getWikiRegistry();
    const { entry, unknownWiki, wiki } = resolveWikiRequest(
      registry,
      c.req.query("wiki"),
      c.req.query("bot"),
      process.env.WIKI_DIR,
    );
    const history = parseResearchHistory(c.req.query("history"));
    // Per-wiki egress guard, before bot resolution and the saved-notes lookup.
    // Collection-less today ⇒ this route already declines — but the decline is a
    // preflight message on a committed 200 stream, not a refusal, and a
    // `collections` segment would turn it into a real retrieval + synthesis run.
    const askEgress = egressRefusal(c, entry, unknownWiki);
    if (askEgress) return askEgress;
    // Owner-routing: the owning bot answers its own wiki's Ask (jarvis wiki →
    // jarvis, nav → melosys); standalone / opus-owned wikis fall back to the
    // research bot. `entry` may be undefined here (resolved before the unknown-
    // wiki preflight below) — the resolver's fallback branch covers that.
    const { bot: botConfig } = resolveWikiSynthesisBot(entry, discoverAllBots());

    // Corpus is pinned to this wiki's collections. Compute the wiki/collection
    // preflight errors here; the shared helper handles the "no bots" case. The
    // "no bots" message deliberately lives in the helper (shared with /research).
    const collections = entry?.collections ?? [];
    let preflightError: string | null = null;
    if (unknownWiki || !entry) {
      preflightError = `No wiki configured for "${wiki || "(none)"}".`;
    } else if (collections.length === 0) {
      preflightError = "No search collection connected for this wiki.";
    }
    if (!preflightError && entry && botConfig) {
      log.info("Wiki ask: wiki={wiki} bot={bot} turn={turn} q={q}", {
        wiki: entry.name,
        bot: botConfig.name,
        turn: history.length + 1,
        q: question.slice(0, 120),
      });
    }

    // Per-wiki framing so the answer is scoped to this wiki's corpus. The same
    // line is used on owner- and fallback-routed wikis (no "for its owner"
    // phrasing — an owner claim would be false on a fallback/standalone wiki).
    // Hoisted to a variable so PR C can append the saved-notes block below.
    let systemPrompt: string | undefined = entry
      ? buildSynthesisSystemPrompt(
          `You answer questions about the "${entry.name}" knowledge wiki, using ONLY the numbered sources provided in the user message.`,
        )
      : undefined;

    // Saved-notes injection (PR C): a `wiki-note`-tag-scoped hybrid memory lookup
    // for the wiki's synthesis bot, appended to the system prompt as background.
    // Only on the happy path (preflight clean, prompt + synthesis bot present).
    // Bounded by the pre-stream timer and degrade-to-absent — a slow/failed lookup
    // leaves the prompt unchanged and never stalls the SSE open.
    if (!preflightError && systemPrompt && botConfig) {
      const block = await raceTimeout(
        fetchSavedNotesBlock({
          botName: botConfig.name,
          question,
          getBotDefaultUser,
          generateEmbedding,
          searchMemoriesHybrid,
        }),
        null,
      );
      if (block) systemPrompt = systemPrompt + "\n\n" + block;
    }

    return streamResearchSSE(c, {
      question,
      config,
      botConfig: botConfig ?? null,
      history,
      collections,
      preflightError,
      systemPrompt,
      // Pin enrichment to the resolved wiki (not the whole registry) so a
      // collection shared by two wikis can't attribute a citation to the wrong
      // one. `entry` is guaranteed set whenever enrich runs (preflightError
      // covers the unknown-wiki case), so a missing entry disables enrichment.
      enrich: entry ? (citations) => enrichCitationsWithPages(citations, [entry]) : undefined,
      // The reader renders the answer as a formatted article in its main pane, so
      // the route emits a trailing `answer_html` (markdown → reader HTML, `[n]`
      // markers linked to matched pages). `/research` leaves this unset.
      renderAnswerHtml: renderAskAnswerHtml,
    });
  });

  // Wiki Explain tab: Select-to-Explain. A sibling of `/api/wiki/ask` — the reader
  // selects a passage on a page and we run the SAME research pipeline (retrieval
  // over the wiki's collections → coverage gate → cited synthesis → answer_html)
  // with a per-wiki system prompt carrying the selected passage's article context.
  // Markdown pages are sent verbatim; HTML explainer pages are reduced to prose
  // via `htmlToText` before the same locator runs. The inherited coverage gate
  // applies — a selection from a non-indexed page may get the canned "No strong
  // match" decline (accepted). Never 5xx: param problems are 400 JSON; wiki/page
  // problems are `app_error` events on the already-committed 200 SSE response.
  app.get("/api/wiki/explain", async (c) => {
    const sel = (c.req.query("sel") ?? "").trim().slice(0, EXPLAIN_SELECTION_MAX);
    if (!sel) return c.json({ error: "Missing query parameter: sel" }, 400);
    // `relPath` is the collision-proof key and the one the reader always sends
    // now; `page` stays for older links and as the rename fallback. Either one
    // satisfies the "a page is required" check (`resolvePageRef`).
    const relPathQ = (c.req.query("relPath") ?? "").trim();
    const page = c.req.query("page");
    if (!relPathQ && !page) {
      return c.json({ error: "Missing query parameter: page or relPath" }, 400);
    }
    const ctx = (c.req.query("ctx") ?? "").trim().slice(0, EXPLAIN_HEADING_MAX) || undefined;
    const history = parseResearchHistory(c.req.query("history"));

    const registry = getWikiRegistry();
    const { entry, unknownWiki, wiki } = resolveWikiRequest(
      registry,
      c.req.query("wiki"),
      c.req.query("bot"),
      process.env.WIKI_DIR,
    );
    // Per-wiki egress guard — same reasoning as Ask, and Explain additionally
    // ships the reader's SELECTED passage into the prompt.
    const explainEgress = egressRefusal(c, entry, unknownWiki);
    if (explainEgress) return explainEgress;
    // Owner-routing, identical to the Ask route (jarvis wiki → jarvis, nav →
    // melosys; standalone / opus-owned wikis fall back to the research bot).
    const { bot: botConfig } = resolveWikiSynthesisBot(entry, discoverAllBots());
    const collections = entry?.collections ?? [];

    // Preflight (mirrors Ask's wiki/collection checks, plus the index/page checks
    // the Similar route makes — but as app_error, since the SSE response is
    // already committed to 200). Resolve index/meta ONLY on the happy path
    // (unknown wiki / no collections short-circuit before any filesystem touch);
    // the decision chain itself is the pure `resolveExplainPreflight`.
    let index: WikiIndex | null = null;
    let meta: WikiPageMeta | undefined;
    if (entry && !unknownWiki && collections.length > 0) {
      index = await getWikiIndex({ root: entry.root });
      if (index) meta = resolvePageRef(index, relPathQ, page);
    }
    const preflightError = resolveExplainPreflight({
      wiki,
      unknownWiki,
      entry,
      index,
      meta,
      page: page ?? "",
      relPath: relPathQ,
    });

    // Context assembly — ONLY when preflight passed (index/meta/entry are set).
    let question = "";
    let systemPrompt: string | undefined;
    if (!preflightError && entry && index && meta) {
      // Explainers are HTML on disk; reduce to prose so the locator sees lines.
      // Markdown pages pass through verbatim. A missing/unreadable file degrades
      // to an empty body (no 500) exactly like the markdown branch.
      const raw = (await readWikiPage(index, meta)) ?? "";
      const body = meta.type === "explainer" ? htmlToText(raw) : raw;
      // Similar titles are best-effort background context, and (PR C) the reader's
      // saved wiki notes are a second best-effort lookup. Both run BEFORE
      // streamResearchSSE's heartbeat exists, so each is bounded by the shared
      // pre-stream timer and degrades to empty — a slow/dead Huginn or DB can't
      // stall the stream open. They run CONCURRENTLY (`Promise.all` of two
      // never-rejecting raced promises) so the worst-case budget stays ~3s, not
      // additive. The notes query is `buildExplainQuestion(sel, meta.title)` —
      // derived here (pure, pre-race) so it never serializes behind the Similar
      // race that produces the route's `question` variable below.
      const search: SimilarSearchFn = similarSearchFn ?? ((baseUrl, p) => fetchKnowledgeApi(baseUrl, p));
      const notesQuestion = buildExplainQuestion(sel, meta.title);
      const [similar, notesBlock] = await Promise.all([
        raceTimeout(fetchSimilarPages(entry, index, meta, config, search), [] as SimilarPage[]),
        botConfig
          ? raceTimeout(
              fetchSavedNotesBlock({
                botName: botConfig.name,
                question: notesQuestion,
                getBotDefaultUser,
                generateEmbedding,
                searchMemoriesHybrid,
              }),
              null,
            )
          : Promise.resolve<string | null>(null),
      ]);
      const similarTitles = similar.map((s) => s.title);

      const opts = buildExplainAskOptions({
        meta,
        body,
        sel,
        ctx,
        similarTitles,
        wikiName: entry.name,
      });
      question = opts.question;
      // Append the saved-notes block AFTER the article-context block that
      // buildExplainAskOptions already assembled into the system prompt.
      systemPrompt = notesBlock ? opts.systemPrompt + "\n\n" + notesBlock : opts.systemPrompt;
      log.info("Wiki explain: wiki={wiki} bot={bot} page={page} sel={sel}", {
        wiki: entry.name,
        bot: botConfig?.name,
        // The RESOLVED page, not the requested key — on a wiki with same-stem
        // pages the two differ, and the log is how a wrong-page report is read back.
        page: meta.relPath,
        sel: sel.slice(0, 80),
      });
    }

    return streamResearchSSE(c, {
      question,
      config,
      botConfig: botConfig ?? null,
      history,
      collections,
      preflightError,
      systemPrompt,
      // Same per-wiki citation enrichment as Ask (pinned to the resolved wiki).
      enrich: entry ? (citations) => enrichCitationsWithPages(citations, [entry]) : undefined,
      renderAnswerHtml: renderAskAnswerHtml,
    });
  });

  // Wiki Fact check: web-verified per-claim verdicts for a selected passage (`sel`
  // mode) or a whole page (`article` mode). A sibling of `/api/wiki/explain`, but
  // it runs NO retrieval and NO coverage gate — a tool-enabled one-shot verifies
  // claims against the LIVE web (WebFetch) and streams verdicts via the dedicated
  // `streamFactcheckSSE`. Unlike Ask/Explain it needs NO search collections (it's
  // corpus-independent) but DOES need a connector with web tools (claude-cli /
  // claude-sdk) — a non-web connector preflights out with a clean app_error.
  // Never 5xx: param problems are 400 JSON; wiki/page/connector problems are
  // `app_error` events on the already-committed 200 SSE response.
  app.get("/api/wiki/factcheck", async (c) => {
    const mode = c.req.query("mode") === "article" ? "article" : "sel";
    // relPath preferred, name as the rename fallback — see `resolvePageRef`. It
    // matters most on THIS route: the turn it produces carries the page reference
    // that ➕/integrate later WRITE against.
    const relPathQ = (c.req.query("relPath") ?? "").trim();
    const page = c.req.query("page");
    if (!relPathQ && !page) {
      return c.json({ error: "Missing query parameter: page or relPath" }, 400);
    }
    const sel = (c.req.query("sel") ?? "").trim().slice(0, FACTCHECK_SELECTION_MAX);
    if (mode === "sel" && !sel) return c.json({ error: "Missing query parameter: sel" }, 400);
    const ctx = (c.req.query("ctx") ?? "").trim().slice(0, FACTCHECK_HEADING_MAX) || undefined;

    const registry = getWikiRegistry();
    const { entry, unknownWiki, wiki } = resolveWikiRequest(
      registry,
      c.req.query("wiki"),
      c.req.query("bot"),
      process.env.WIKI_DIR,
    );
    // Per-wiki egress guard. THE critical one: fact-check is corpus-independent
    // (no collections gate) and its verify prompt instructs WebFetch + web search
    // per claim, so a claim extracted from a private memory page would leave the
    // machine as a search query. `DASHBOARD_HOST=127.0.0.1` does not bound that.
    const fcEgress = egressRefusal(c, entry, unknownWiki);
    if (fcEgress) return fcEgress;
    // Owner-routing, identical to Ask/Explain.
    const { bot: botConfig } = resolveWikiSynthesisBot(entry, discoverAllBots());

    // Preflight (never-5xx: app_error on the committed 200 stream). Fact-check
    // needs NO collections, so this chain omits Explain's collection check but
    // ADDS the web-tools connector check. Resolve index/meta only on the happy
    // path (unknown wiki short-circuits before any filesystem touch); the decision
    // chain itself is the pure `resolveFactcheckPreflight`, shared verbatim with
    // the claim-retry route below.
    let index: WikiIndex | null = null;
    let meta: WikiPageMeta | undefined;
    if (entry && !unknownWiki) {
      index = await getWikiIndex({ root: entry.root });
      if (index) meta = resolvePageRef(index, relPathQ, page);
    }
    const preflightError = resolveFactcheckPreflight({
      wiki,
      unknownWiki,
      entry,
      index,
      meta,
      page: page ?? "",
      relPath: relPathQ,
      botConfig,
    });

    // Context assembly — ONLY when preflight passed (entry/index/meta set). The
    // SSE now builds the extraction/verify/compose prompts at runtime; the route
    // only reduces the body + computes the base hash.
    let body = "";
    let baseHash = "";
    let bodyLen: number | undefined;
    // Should this page carry inline `<Fact>` annotations? A POLICY call, not a
    // capability one — `renderWikiHtml` would render the pair from a `.md` page
    // too, but `.md` is read raw outside the reader (GitHub), so those pages keep
    // the blockquote form and get no wrappers. See `isAnnotatablePage`. Derived
    // here from the RESOLVED path — the client only ever holds a display name and
    // must never guess the extension.
    let annotatable = false;
    // The SYNTAX half of the same derivation — whether `promptMaskBody` should hide
    // component TAG markup from claim extraction. Kept separate from `annotatable`
    // (a policy call over the same extension) and derived by the ONE shared
    // predicate, over the DISK bytes, so extraction and integrate mask the same
    // page the same way — `.md` pages carrying an authored component included.
    // EXPLAINERS ARE EXCLUDED: their disk bytes are HTML, and the probe is a
    // line-anchored tag test, so an HTML line shaped like a block-component tag
    // would flip the flag and mask real content out of the extractor's view. An
    // explainer is never integrable, so there is nothing the flag could buy there.
    let isMdx = false;
    if (!preflightError && entry && index && meta) {
      // Explainers are HTML on disk; reduce to prose so claim extraction / the
      // locator see plain text. Markdown pages pass through verbatim. A missing/
      // unreadable file degrades to an empty body (no 500), like the explain branch.
      const raw = (await readWikiPage(index, meta)) ?? "";
      baseHash = createHash("sha256").update(raw).digest("hex");
      // The ONE body-length referent shared with the integrate route's
      // INTEGRATE_BODY_MAX check — same function, same arguments, so the number
      // the client budgets against is the number the server enforces. Explainers
      // are never integrable (HTML on disk), so they get NO bodyLen at all rather
      // than an HTML length nothing enforces.
      // Measured on the WRAPPER-STRIPPED body, because that is what the integrate
      // route resolves against — the two must be the same number or the client
      // budgets a "too long" verdict the server would never reach.
      isMdx = meta.type !== "explainer" && pageHasComponentVocabulary(meta.relPath, raw);
      if (meta.type !== "explainer") {
        bodyLen = integrateBodyLen(stripFactWrappers(raw), isMdx);
      }
      annotatable = isAnnotatablePage(meta.relPath, meta.type);
      body = meta.type === "explainer" ? htmlToText(raw) : raw;
      log.info("Wiki factcheck: wiki={wiki} bot={bot} page={page} mode={mode}", {
        wiki: entry.name,
        bot: botConfig?.name,
        page: meta.relPath, // the RESOLVED page — see the explain route's note
        mode,
      });
    }

    return streamFactcheckSSE(c, {
      config,
      botConfig: botConfig ?? null,
      preflightError,
      body,
      meta: meta
        ? { title: meta.title, tags: meta.tags, type: meta.type }
        : { title: page || relPathQ, tags: [], type: "note" },
      wikiName: entry?.name ?? "",
      mode,
      sel: mode === "sel" ? sel : undefined,
      ctx: mode === "sel" ? ctx : undefined,
      baseHash,
      ...(bodyLen !== undefined ? { bodyLen } : {}),
      annotatable,
      isMdx,
      // Same reader HTML pipeline as Ask/Explain (no citations — fact-check cites
      // raw URLs inline in the answer markdown, not numbered sources).
      renderAnswerHtml: (answer) => renderAskAnswerHtml(answer, []),
    });
  });

  // Wiki Fact check — RE-VERIFY ONE CLAIM (`GET /api/wiki/factcheck/claim`). The
  // server half of the reader's ↻ affordance on a claim that timed out, was
  // skipped, or crashed. Same SSE wire shape as the article route (heartbeat,
  // `app_error`, terminal `end`), same preflight chain, same web-tools connector
  // requirement — but ONE claim, no extraction phase, no fan-out, no compose.
  //
  // The claim text is CLIENT-SUPPLIED and re-extraction is not an option:
  // extraction is a model call and non-deterministic, so "claim 2" on a re-extract
  // need not be the claim that timed out. Every echoed field is therefore bounded
  // here (`title` truncated, `quote` dropped over-cap like `claimsEventPayload`,
  // `sel`/`ctx` on the article route's own caps, `index`/`total` small positive
  // integers). This is loopback-only and no worse than the existing integrate POST,
  // which accepts a whole client-posted answer — a stated decision: the bounds are
  // for accident and payload size, not trust.
  app.get("/api/wiki/factcheck/claim", async (c) => {
    const mode = c.req.query("mode") === "article" ? "article" : "sel";
    // relPath preferred, name as the rename fallback (`resolvePageRef`). A retry
    // must re-verify the page the turn was CHECKED on, and the single-flight slot
    // below is keyed on the resolved relPath — under a stem lookup two readers on
    // different same-stem pages contend for one slot.
    const relPathQ = (c.req.query("relPath") ?? "").trim();
    const page = c.req.query("page");
    if (!relPathQ && !page) {
      return c.json({ error: "Missing query parameter: page or relPath" }, 400);
    }
    const sel = (c.req.query("sel") ?? "").trim().slice(0, FACTCHECK_SELECTION_MAX);
    if (mode === "sel" && !sel) return c.json({ error: "Missing query parameter: sel" }, 400);
    const ctx = (c.req.query("ctx") ?? "").trim().slice(0, FACTCHECK_HEADING_MAX) || undefined;

    // The claim itself, bounded AND shape-neutralized — two different jobs, stated
    // apart because they answer to different threats. BOUNDING (below) is for
    // accident and payload size, a non-trust decision this route makes explicitly.
    // SHAPE-NEUTRALIZING (`shapeClaimTitle` / `neutralizePromptFence`) protects the
    // verify prompt's DELIMITER CONTRACT: `buildClaimVerifyPrompt` writes the title
    // as one `CLAIM (n/m): …` line and fences the quote between `"""` markers, so a
    // raw newline or a client-supplied `"""` closes a block early and gets what
    // follows read as instruction rather than as quoted wiki text. The title's
    // newlines also reach the `/agents` run name, where they render a multi-line
    // card. Flatten BEFORE the length cap so the cap counts real content, and clip
    // surrogate-safely so an astral character can't be halved into a U+FFFD.
    //
    // `title` is presentation (it renders in the block heading), so an over-cap one
    // is TRUNCATED; `quote` is a RESOLUTION hint the model reads the claim's source
    // span from, so an over-cap one is DROPPED rather than truncated — the
    // `claimsEventPayload` rule, for the same reason. The quote's cap is tested on
    // the value the CLIENT sent (neutralizing only ever shortens), so the drop rule
    // stays keyed on the same number `claimsEventPayload` dropped on.
    const title = truncateUnits(shapeClaimTitle(c.req.query("title") ?? ""), CLAIM_TITLE_MAX);
    if (!title) return c.json({ error: "Missing query parameter: title" }, 400);
    const rawQuote = (c.req.query("quote") ?? "").trim();
    const quote =
      rawQuote && rawQuote.length <= CLAIM_QUOTE_MAX ? neutralizePromptFence(rawQuote) : undefined;

    const index1 = Number(c.req.query("index"));
    const total = Number(c.req.query("total"));
    const smallPositive = (n: number) => Number.isInteger(n) && n >= 1 && n <= CLAIM_INDEX_MAX;
    if (!smallPositive(index1) || !smallPositive(total) || index1 > total) {
      return c.json(
        { error: `index and total must be integers with 1 ≤ index ≤ total ≤ ${CLAIM_INDEX_MAX}` },
        400,
      );
    }

    const registry = getWikiRegistry();
    const { entry, unknownWiki, wiki } = resolveWikiRequest(
      registry,
      c.req.query("wiki"),
      c.req.query("bot"),
      process.env.WIKI_DIR,
    );
    // Per-wiki egress guard — same family, same web reach, one claim at a time.
    const claimEgress = egressRefusal(c, entry, unknownWiki);
    if (claimEgress) return claimEgress;
    // Owner-routing, identical to the article fact-check route.
    const { bot: botConfig } = resolveWikiSynthesisBot(entry, discoverAllBots());

    let index: WikiIndex | null = null;
    let meta: WikiPageMeta | undefined;
    if (entry && !unknownWiki) {
      index = await getWikiIndex({ root: entry.root });
      if (index) meta = resolvePageRef(index, relPathQ, page);
    }
    const preflightError = resolveFactcheckPreflight({
      wiki,
      unknownWiki,
      entry,
      index,
      meta,
      page: page ?? "",
      relPath: relPathQ,
      botConfig,
    });

    // sel-mode surrounding excerpt, located against the page AS IT IS NOW. The
    // persisted `sel` reconstructs the SELECTION, not the excerpt — so a page
    // edited since the original check can have moved or lost the passage, and the
    // locator degrades (to a nearby window, or to the head of the body). That is
    // acceptable and stated rather than papered over: the prompt frames this block
    // as "reference only", and the CLAIM being verified comes from the turn.
    let excerpt: string | undefined;
    if (!preflightError && index && meta && mode === "sel") {
      const raw = (await readWikiPage(index, meta)) ?? "";
      const text = meta.type === "explainer" ? htmlToText(raw) : raw;
      excerpt = locateExcerpt(stripFactcheckBlock(text), sel, ctx);
    }

    // Per-page single-flight. Bounding the INPUTS is not bounding the RATE: one GET
    // buys a tool-enabled 180s one-shot, so the page-scoped slot is the real spend
    // guard. An expired holder counts as free (evaluated lazily on this hit — no
    // sweeper to leak), and the 409 reports the holder's deadline so the client can
    // say when to try again. Only taken on the happy path: a preflight failure runs
    // no model call and must not wedge the page.
    let release: (() => void) | undefined;
    if (!preflightError && entry && meta) {
      const acquired = acquireClaimRetry(claimRetryKey(entry.name, meta.relPath));
      if (!acquired.ok) {
        return c.json({ state: "running", expiresAtMs: acquired.expiresAtMs }, 409);
      }
      release = acquired.release;
      log.info("Wiki factcheck retry: wiki={wiki} bot={bot} page={page} claim={index}/{total}", {
        wiki: entry.name,
        bot: botConfig?.name,
        page: meta.relPath, // the RESOLVED page — see the explain route's note
        index: index1,
        total,
      });
    }

    // The slot is handed over to the stream via `onSettled` — but only once
    // `streamFactcheckRetrySSE` has RETURNED a Response. A synchronous throw
    // between the acquire above and that return (a bad option shape, an OOM in
    // `streamSSE`'s own setup) would leave the callback unwired and wedge the page
    // for the full expiry with nothing running. Releasing here is safe precisely
    // because it is unreachable once the stream owns the slot: on the normal path
    // this `catch` never fires, and on the throwing path the scaffold's `finally`
    // never will. Release is identity-checked, so a double release is a no-op
    // anyway.
    try {
      return streamFactcheckRetrySSE(c, {
        config,
        botConfig: botConfig ?? null,
        preflightError,
        claim: { index: index1, total, title, ...(quote ? { quote } : {}) },
        meta: { title: meta?.title ?? page ?? relPathQ },
        wikiName: entry?.name ?? "",
        mode,
        ...(excerpt ? { excerpt } : {}),
        ...(mode === "sel" && ctx ? { ctx } : {}),
        ...(release ? { onSettled: release } : {}),
      });
    } catch (err) {
      release?.();
      throw err;
    }
  });

  // Share — the preset list the dialog's picker renders (`GET /api/wiki/share/presets`).
  //
  // Read-only and model-free. The presets are the SHIPPED set merged with the
  // resolved bot's own `prompts/share*.md` files, so the list is bot-dependent —
  // but a wiki with no resolvable bot still gets the shipped set and a `bot: null`
  // rather than an error: the picker and the editable prompt panel are useful
  // before Generate is ever pressed, and the bot-less case is reported where it
  // actually bites (an `app_error` on the generate stream).
  //
  // The preset CONTENT rides along because the dialog shows the prompt and lets
  // the reader edit it — that is the whole "visible/editable prompt panel", and
  // fetching one body per picker change would be a round-trip per click.
  app.get("/api/wiki/share/presets", (c) => {
    // `no-store`, for the same reason `/api/wiki/pages` carries it (see the note
    // there): with no freshness information at all a browser may heuristically
    // cache this (RFC 9111 §4.2.2). The failure is a closed loop — the dialog
    // renders a preset id from a stale list, the POST 400s "unknown share preset",
    // and a reload replays the same cached list. The list is bot-derived and
    // changes whenever a bot's `prompts/share*.md` files do.
    c.header("Cache-Control", "no-store");
    const { entry, unknownWiki, wiki } = resolveWikiRequest(
      getWikiRegistry(),
      c.req.query("wiki"),
      c.req.query("bot"),
      process.env.WIKI_DIR,
    );
    if (unknownWiki || !entry) {
      return c.json({ error: `No wiki configured for "${wiki || "(none)"}".` }, 404);
    }
    const { bot: botConfig } = resolveWikiSynthesisBot(entry, discoverAllBots());
    return c.json({
      bot: botConfig?.name ?? null,
      presets: resolveSharePresets(botConfig?.prompts),
      langs: SHARE_LANGS,
    });
  });

  // Share — generate a pasteable post from one wiki page (`POST /api/wiki/share`, SSE).
  //
  // **POST, because the reader can EDIT the prompt** before pressing Generate, and
  // an edited preset does not belong in a query string. It is also the first
  // POST+SSE route in this family, which makes the ORDERING below load-bearing
  // rather than stylistic: every body check — missing fields, both text caps, an
  // unknown preset id — runs and returns a plain JSON 400 BEFORE
  // `streamShareSSE` is called. Once `streamSSE` has committed a 200 the only way
  // to report a validation failure is an `app_error` inside a successful response,
  // where no client can tell it from a model failure and no status code says the
  // request was malformed. The route tests pin each of these as a pre-commit 400.
  //
  // The page reference is `relPath` (preferred) with the `page` NAME as the
  // fallback — the same `resolvePageRef` contract as `/api/wiki/explain`,
  // `/factcheck` and `/similar`. (This comment used to say the opposite: that the
  // reader "does not hold" a relPath for the open page. It does — `currentArticle`
  // has carried one since the reader started navigating by path — and resolving
  // the stem instead meant a shared post could be written from a DIFFERENT
  // same-stem page than the one on screen.)
  //
  // Over-cap text is a 400 and NEVER a truncation: a silently shortened prompt
  // changes what the model was asked without telling anyone, and the reader reads
  // the result as an answer to the instruction they wrote.
  app.post("/api/wiki/share", async (c) => {
    // Wrapped like `remember` / `factcheck/append` / `integrate`: an unexpected
    // throw anywhere below returns 500 JSON rather than an unhandled rejection.
    // The inner handover `catch` rethrows AFTER releasing the slot, so a throw on
    // that path still frees the page and lands here.
    try {
      type ShareBody = {
        wiki?: string;
        bot?: string;
        page?: string;
        preset?: string;
        lang?: string;
        promptOverride?: string;
        extra?: string;
      };
      const body = await c.req.json<ShareBody>().catch(() => ({}) as ShareBody);

      // Every body-shape check — the type-check loop (a non-string `wiki` used to
      // reach `rawWiki.trim()` inside `resolveWikiRequest` and 500), the required
      // fields, the language, both caps and the present-but-BLANK
      // `promptOverride` — is the shared `parseShareRequestBody`, so the
      // /summaries twin cannot answer the same malformed body differently.
      //
      // **The ordering rule for this route: BODY-SHAPE checks precede
      // RESOLUTION-DEPENDENT ones.** Everything in the parser needs nothing but
      // the body and is wrong under every wiki, while the unknown-preset check
      // below deliberately waits, because the valid preset set is a function of
      // the resolved wiki's bot. Both are still pre-`streamSSE`, which is the
      // invariant that actually matters.
      const parsed = parseShareRequestBody(body as Record<string, unknown>, {
        stringFields: ["wiki", "bot", "page", "relPath", "preset", "promptOverride", "extra"],
        // `page` stays required so a body carrying neither reference is still a
        // pre-commit 400 with the message it always had; a caller sending only a
        // relPath sends `page: ""` alongside it, which the parser accepts.
        required: ["preset"],
      });
      if (!parsed.ok) return c.json({ error: parsed.error }, 400);
      const page = parsed.body.values.page ?? "";
      const relPathRef = parsed.body.values.relPath ?? "";
      if (!page && !relPathRef) return c.json({ error: "page or relPath is required" }, 400);
      const presetId = parsed.body.preset;
      const { lang, promptOverride, extra } = parsed.body;

      // The RAW `body.wiki`/`body.bot`, deliberately NOT the parser's trimmed
      // `parsed.body.values.*`: the parser only TYPE-checks these two (neither is
      // `required`), and `resolveWikiRequest` owns its own trimming and
      // absent-vs-blank rule. Feeding it the parser's values instead — where
      // absent arrives as `""` — is behaviour-identical only because that rule
      // treats both as unset; keeping the raw values means resolution does not
      // silently depend on the parser's normalization. Not an oversight.
      const { entry, unknownWiki, wiki } = resolveWikiRequest(
        getWikiRegistry(),
        c.req.query("wiki") ?? body.wiki,
        c.req.query("bot") ?? body.bot,
        process.env.WIKI_DIR,
      );
      // Per-wiki egress guard, before bot/preset resolution and well before the
      // single-flight slot. Share needs no collections either — one click turns a
      // whole page into distribution-ready text.
      const shareEgress = egressRefusal(c, entry, unknownWiki);
      if (shareEgress) return shareEgress;
      // Owner-routing, identical to Ask / fact-check / integrate.
      const { bot: botConfig } = resolveWikiSynthesisBot(entry, discoverAllBots());

      let index: WikiIndex | null = null;
      let meta: WikiPageMeta | undefined;
      if (entry && !unknownWiki) {
        index = await getWikiIndex({ root: entry.root });
        if (index) meta = resolvePageRef(index, relPathRef, page);
      }
      let preflightError = resolveSharePreflight({
        wiki,
        unknownWiki,
        entry,
        index,
        meta,
        page,
        relPath: relPathRef,
      });

      // **Preset validation runs after the WIKI is resolved, and independently of
      // the bot** — the resolution-dependent half of the ordering rule stated at
      // the blank-`promptOverride` 400 above. Two orderings were wrong before:
      //   · preset-first reported `unknown share preset "…"` for a request whose
      //     real problem was an unknown WIKI — the reader picked a preset that is
      //     perfectly valid for the wiki they meant. The wiki's own failure is the
      //     one worth reporting, so a failed preflight skips this check and lets the
      //     stream say what is actually wrong.
      //   · gating on `botConfig` skipped it entirely on a zero-bot install, and the
      //     bogus id sailed past into a committed-200 app_error. A bot's
      //     `prompts/share*.md` files only override or EXTEND the shipped set, so
      //     `resolveSharePresets(undefined)` is a sound list to validate against
      //     whenever no bot resolved.
      let preset: SharePreset | undefined;
      if (!preflightError) {
        preset = findSharePreset(resolveSharePresets(botConfig?.prompts), presetId);
        if (!preset) return c.json({ error: `unknown share preset "${presetId}"` }, 400);
      }

      // Body prep — the intended (and only) consumer of PR A's `prepareShareBody`
      // dispatcher: the page's `type` picks the preparer, an explainer going through
      // the HTML reduction and everything else through the markdown strips.
      let systemPrompt = "";
      let userPrompt = "";
      if (!preflightError && entry && index && meta && preset) {
        const raw = (await readWikiPage(index, meta)) ?? "";
        const prepared = prepareShareBody(shareBodyKindForPageType(meta.type), raw);
        if (!prepared.trim()) {
          // Nothing to summarize. Reported before the slot is taken, so an empty
          // page can neither spend a model call nor wedge the page.
          preflightError = `"${meta.title}" has no text to summarize.`;
        } else {
          systemPrompt = buildShareSystemPrompt(entry.name);
          userPrompt = buildShareUserPrompt({
            // The reader's edit REPLACES the preset's instruction; the language
            // rider is appended after it either way (see `buildShareUserPrompt`).
            instruction: promptOverride.trim() || preset.content,
            lang,
            extra: extra.trim(),
            body: prepared,
            title: meta.title,
            wikiName: entry.name,
          });
        }
      }

      // Per-page single-flight. One POST buys a whole-page summarization (tens of
      // thousands of input tokens), and a double-click, a reload mid-stream or a
      // second tab each buy another — this is the only guard that survives all
      // three. Taken ONLY when a model call will actually run: `userPrompt` is
      // non-empty exactly when preflight, the page read and the body prep all
      // succeeded, and `botConfig` is what the scaffold needs to get past its
      // "no bots configured" app_error. Without the bot term a bot-less install
      // reserved the page for two minutes to emit a refusal.
      let release: (() => void) | undefined;
      if (botConfig && userPrompt && entry && meta) {
        const acquired = acquireShareFlight(shareFlightKey(entry.name, meta.relPath));
        if (!acquired.ok) {
          // `error` rides along with the machine-readable pair so a caller that
          // is not the dialog (curl, a future surface) gets a sentence rather
          // than having to know what `{state:"running"}` means. The dialog
          // ignores it — its own `shareConflictCopy` owns the countdown.
          return c.json(
            {
              state: "running",
              expiresAtMs: acquired.expiresAtMs,
              error: WIKI_SHARE_COPY.conflictLead,
            },
            409,
          );
        }
        release = acquired.release;
        log.info("Wiki share: wiki={wiki} bot={bot} page={page} preset={preset} lang={lang}", {
          wiki: entry.name,
          bot: botConfig.name,
          page,
          preset: presetId,
          lang,
        });
      }

      // The slot is handed to the stream via `onSettled` — but only once
      // `streamShareSSE` has RETURNED a Response. A synchronous throw before that
      // would leave the callback unwired and wedge the page for the full expiry with
      // nothing running; releasing here is safe precisely because it is unreachable
      // once the stream owns the slot (release is identity-checked anyway). The
      // claim-retry route's handover, verbatim.
      try {
        return streamShareSSE(c, {
          config,
          botConfig: botConfig ?? null,
          preflightError,
          systemPrompt,
          userPrompt,
          runName: `Share: ${meta?.title ?? page}`,
          // Test seam — production leaves it unset. Without it no route test can
          // reach `done`, so the prepareShareBody → buildShareUserPrompt →
          // streamShareSSE wiring had no coverage at all.
          ...(shareOneShot ? { oneShot: shareOneShot } : {}),
          ...(release ? { onSettled: release } : {}),
        });
      } catch (err) {
        release?.();
        throw err;
      }
    } catch (err) {
      log.error("Wiki share failed: {error}", {
        error: err instanceof Error ? err.message : String(err),
      });
      return c.json({ error: "share failed" }, 500);
    }
  });

  // «Walk me through» — one section of a page as steps and a quiz
  // (`POST /api/wiki/walkthrough`, SSE). Share's guards and ordering: the JSON
  // gate, every body check and every page/section check answer plain JSON BEFORE
  // the stream commits a 200; the per-wiki egress prologue runs before bot
  // resolution. Nothing is written. Admin-only by the zone model's default-deny
  // (never add it to a user zone), and in the `wiki` group, so nais drops it.
  app.post("/api/wiki/walkthrough", async (c) => {
    const notJson = requireJsonRequest(c);
    if (notJson) return notJson;
    try {
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return c.json({ error: "body must be a JSON object" }, 400);
      }
      for (const f of ["wiki", "bot", "relPath", "heading", "hash"]) {
        if (body[f] !== undefined && typeof body[f] !== "string") {
          return c.json({ error: `${f} must be a string` }, 400);
        }
      }
      const relPathRef = ((body.relPath as string | undefined) ?? "").trim();
      const heading = normalizeHeadingText((body.heading as string | undefined) ?? "");
      const { ordinal, count } = body;
      if (!relPathRef) return c.json({ error: "relPath is required" }, 400);
      if (!heading) return c.json({ error: "heading is required" }, 400);
      if (heading.length > WALKTHROUGH_HEADING_MAX) {
        return c.json({ error: `heading is longer than ${WALKTHROUGH_HEADING_MAX} characters` }, 400);
      }
      if (
        !Number.isInteger(count) || (count as number) < 1 || (count as number) > WALKTHROUGH_ORDINAL_MAX ||
        !Number.isInteger(ordinal) || (ordinal as number) < 0 || (ordinal as number) >= (count as number)
      ) {
        return c.json({ error: "ordinal and count must be integers with 0 <= ordinal < count" }, 400);
      }

      const { entry, unknownWiki, wiki } = resolveWikiRequest(
        getWikiRegistry(),
        c.req.query("wiki") ?? (body.wiki as string | undefined),
        c.req.query("bot") ?? (body.bot as string | undefined),
        process.env.WIKI_DIR,
      );
      const egress = egressRefusal(c, entry, unknownWiki);
      if (egress) return egress;
      if (unknownWiki || !entry) return c.json({ error: `No wiki configured for "${wiki || "(none)"}".` }, 404);
      const index = await getWikiIndex({ root: entry.root });
      if (!index) return c.json({ error: "wiki directory not found" }, 404);
      const meta = resolvePageRef(index, relPathRef, "");
      if (!meta) return c.json({ error: noPageMessage(relPathRef, "") }, 404);
      if (meta.type === "explainer") {
        return c.json({ error: "An HTML explainer has no sections to walk through." }, 400);
      }
      const raw = await readWikiPage(index, meta);
      if (raw === null) return c.json({ error: "page file unreadable" }, 503);
      // With a matching hash the page is the one the reader rendered, so a
      // heading the server cannot place is a disagreement between the two
      // renderings, not staleness: reloading would send the same identity.
      const hashChecked = typeof body.hash === "string" && body.hash !== "";
      if (hashChecked && body.hash !== sha256(raw)) {
        return c.json({ error: "The page changed since it was opened — reload it and try again.", stale: true }, 409);
      }
      const located = locateSection(raw, {
        heading,
        ordinal: ordinal as number,
        count: count as number,
        stripTitle: meta.title,
        resolve: index.resolve,
      });
      if (!located.ok && hashChecked) {
        log.warn(
          "Wiki walkthrough: heading identity disagrees with the unchanged page wiki={wiki} page={page} heading={heading} reason={reason} count={count} found={found}",
          { wiki: entry.name, page: meta.relPath, heading, reason: located.reason, count, found: located.found },
        );
        return c.json(
          {
            error:
              "The reader and the server read this heading differently, so the walkthrough can't find its section. The page is unchanged, so reloading doesn't help.",
            code: WALKTHROUGH_HEADING_MISMATCH,
          },
          422,
        );
      }
      if (!located.ok) {
        return located.reason === "not_found"
          ? c.json({ error: `No section headed "${heading}" on this page.` }, 404)
          : c.json({ error: "The page changed since it was opened — reload it and try again.", stale: true }, 409);
      }
      const sectionText = sectionPlainText(located.section.markdown, index.resolve);
      if (!sectionText) return c.json({ error: `The section "${heading}" has no text to walk through.` }, 422);
      if (sectionText.length > WALKTHROUGH_SECTION_MAX) {
        return c.json(
          { error: `The section is too long to walk through (${sectionText.length} characters; the limit is ${WALKTHROUGH_SECTION_MAX}).` },
          400,
        );
      }

      const { bot: botConfig } = resolveWikiSynthesisBot(entry, discoverAllBots());
      let release: (() => void) | undefined;
      if (botConfig) {
        const acquired = acquireWalkthroughFlight(walkthroughFlightKey(entry.name, meta.relPath));
        if (!acquired.ok) {
          return c.json(
            {
              state: "running",
              expiresAtMs: acquired.expiresAtMs,
              error: "Several walkthroughs are already being written for this page — try again in a minute.",
            },
            409,
          );
        }
        release = acquired.release;
        log.info("Wiki walkthrough: wiki={wiki} bot={bot} page={page} heading={heading}", {
          wiki: entry.name,
          bot: botConfig.name,
          page: meta.relPath,
          heading,
        });
      }
      try {
        return streamWalkthroughSSE(c, {
          config,
          botConfig: botConfig ?? null,
          systemPrompt: buildWalkthroughSystemPrompt(entry.name),
          userPrompt: buildWalkthroughUserPrompt({ pageTitle: meta.title, heading, sectionText }),
          sectionText,
          heading,
          runName: `Walkthrough: ${heading}`,
          ...(walkthroughOneShot ? { oneShot: walkthroughOneShot } : {}),
          ...(release ? { onSettled: release } : {}),
        });
      } catch (err) {
        release?.();
        throw err;
      }
    } catch (err) {
      log.error("Wiki walkthrough failed: {error}", {
        error: err instanceof Error ? err.message : String(err),
      });
      return c.json({ error: "walkthrough failed" }, 500);
    }
  });

  // Wiki "Remember this": persist a durable memory distilled from an Ask/Explain
  // Q&A turn. The first dashboard-originated memory write (auth-less loopback like
  // POST /feedback). Plain JSON route — normal REST semantics (400/404/409/502),
  // NOT the SSE never-5xx contract — but no unhandled throws: the body is wrapped
  // so a truly unexpected failure logs + returns a 500 JSON instead of crashing.
  //
  // Owner-routing: the memory is attributed to the wiki's synthesis bot (same
  // `resolveWikiSynthesisBot` as Ask) and that bot's `bot_default_user` mapping —
  // an explicit mapping, never a silent fallback user, so a wiki whose bot has no
  // mapping gets a clean 409 rather than an orphaned memory. The stable `wiki-note`
  // first tag is PR C's injection filter.
  app.post("/api/wiki/remember", async (c) => {
    try {
      type RememberBody = { wiki?: string; bot?: string; question?: string; answer?: string };
      const body = await c.req.json<RememberBody>().catch(() => ({} as RememberBody));
      const question = typeof body.question === "string" ? body.question.trim() : "";
      const answer = typeof body.answer === "string" ? body.answer.trim() : "";
      if (!question) return c.json({ error: "question is required" }, 400);
      if (!answer) return c.json({ error: "answer is required" }, 400);

      const { entry, unknownWiki } = resolveWikiRequest(
        getWikiRegistry(),
        c.req.query("wiki") ?? body.wiki,
        c.req.query("bot") ?? body.bot,
        process.env.WIKI_DIR,
      );
      if (unknownWiki || !entry) {
        return c.json({ error: "no wiki configured for that name" }, 404);
      }

      // Per-wiki egress guard. `/remember` writes a Postgres row, not a file —
      // which is why the INSTANCE flag deliberately leaves it alone — but it
      // still spends a Haiku distill + an embedding on wiki-scoped text, so it is
      // on the egress list rather than the write list.
      const rememberEgress = egressRefusal(c, entry, unknownWiki);
      if (rememberEgress) return rememberEgress;

      // Attribution bot — may be undefined (no fast bot, or the research-bot
      // fallback resolves to nothing). Guard BEFORE touching bot.name.
      const { bot } = resolveWikiSynthesisBot(entry, discoverAllBots());
      if (!bot) {
        return c.json({ error: "No synthesis bot for this wiki" }, 409);
      }

      // Explicit owner mapping — never a silent fallback user.
      const userId = await getBotDefaultUser(bot.name);
      if (!userId) {
        return c.json(
          { error: `No default user mapped for bot ${bot.name} — memory would be orphaned` },
          409,
        );
      }

      // Distill via the bot's Haiku backend (same router the decomposer/extractors
      // use; no MCP needed, so the one-shot router, not spawnHaiku). A null parse
      // ⇒ 502; we do NOT save a verbatim fallback.
      const prompt = buildDistillPrompt({ wikiName: entry.name, question, answer });
      const haiku = await callHaikuWithFallback(prompt, {
        source: "wiki_remember",
        entrypoint: `${bot.name}-wiki-remember`,
        botName: bot.name,
        connector: bot.connector,
        haikuBackend: bot.haikuBackend,
      });
      const distilled = parseDistillResult(haiku.result);
      if (!distilled) {
        log.warn("Wiki remember: distill failed for wiki={wiki} bot={bot} raw={raw}", {
          wiki: entry.name,
          bot: bot.name,
          raw: haiku.result.slice(0, 200),
        });
        return c.json({ error: "distill failed" }, 502);
      }

      // Embed the search line (the extractor's exact degrade — save without an
      // embedding + warn if the model is unavailable).
      const embedding = await generateEmbedding(distilled.summary);
      if (!embedding) {
        log.warn("Wiki remember: embedding returned null — saving without embedding", { bot: bot.name });
      }

      await saveMemory({
        userId,
        botName: bot.name,
        content: distilled.content,
        summary: distilled.summary,
        // Stable `wiki-note` first tag + the wiki name, then the distilled topics.
        tags: [...new Set(["wiki-note", entry.name, ...distilled.tags])],
        scope: "personal",
        embedding,
      });

      activityLog.push("system", `Wiki remember: ${entry.name} — ${distilled.summary}`, {
        botName: bot.name,
        userId,
        metadata: { source: "wiki-remember", wiki: entry.name },
      });
      log.info("Wiki remember: wiki={wiki} bot={bot} user={user}", { wiki: entry.name, bot: bot.name, user: userId });

      return c.json({ saved: true, summary: distilled.summary });
    } catch (err) {
      log.error("Wiki remember: unexpected failure: {error}", {
        error: err instanceof Error ? err.message : String(err),
      });
      return c.json({ error: "internal error" }, 500);
    }
  });

  // Where would a chat escalation from this wiki LAND? Everything the reader's
  // escalation popover prefills from, in one fetch: the resolved bot, its users +
  // default-user mapping, and the connector choices with their web-search
  // capability already decided server-side.
  //
  // It exists because the reader client holds only `window.__WIKI_NAME__`: a wiki
  // name is not a bot name on standalone wikis, and the bot that ANSWERED the Ask
  // turn (`resolveWikiSynthesisBot`) can differ from the bot the chat lands on.
  // Resolution therefore has to happen server-side — through the same
  // `resolveAskChatTarget` the POST uses, so the popover can never prefill a
  // target the POST would reject.
  //
  // `?bot=` here is the CHAT-bot override (mirroring the POST's body field), not
  // the legacy wiki alias — the popover re-fetches with it whenever its bot picker
  // changes, since users/defaultUserId/botDefault are all bot-keyed. The legacy
  // wiki alias is unavailable on this route for that reason; `?wiki=` names the wiki.
  app.get("/api/wiki/chat-target", async (c) => {
    try {
      const { entry, unknownWiki } = resolveWikiRequest(
        getWikiRegistry(),
        c.req.query("wiki"),
        undefined,
        process.env.WIKI_DIR,
      );
      if (unknownWiki || !entry) {
        return c.json({ error: "no wiki configured for that name" }, 404);
      }
      const wanted = (c.req.query("bot") ?? "").trim();
      // Connector rows are bot-INDEPENDENT, so the listing runs concurrently with
      // the (bot-keyed) target resolution rather than after it.
      const connectorsPromise = askChatDeps
        .listConnectors()
        .then((rows) => ({
          connectors: rows.map((row) => ({
            id: row.id,
            name: row.name,
            connectorType: row.connectorType,
            // Capability is flagged HERE, not in the browser: `connectorCapabilities`
            // can't run client-side, and re-deriving it from a second hardcoded list
            // of connector types is exactly the drift that makes a picker promise a
            // bot web search it doesn't have.
            supportsWebTools: capabilitiesForConnectorType(row.connectorType).supportsWebTools,
          })),
          connectorsError: undefined as string | undefined,
        }))
        .catch((err: unknown) => {
          // A dead connectors table must not cost the reader the whole popover —
          // "(bot default)" alone is a complete, working choice. The client RENDERS
          // this string, so the degrade is visible rather than a silently short list.
          const connectorsError = err instanceof Error ? err.message : String(err);
          log.warn("Wiki chat-target: connector listing failed: {error}", { error: connectorsError });
          return { connectors: [], connectorsError };
        });

      const target = await resolveAskChatTarget(entry, wanted, askChatDeps);
      if (!target.ok) {
        void connectorsPromise;
        // The reason rides through as the client's ONLY branch key — `needs_bot`
        // renders the popover's bot picker, the other two render the message.
        // `bots` is meaningful only here (the picker's options).
        return c.json({
          botName: null,
          reason: target.reason,
          error: askChatTargetErrorMessage(target.reason, entry.name, wanted),
          bots: target.bots,
        });
      }
      const { connectors, connectorsError } = await connectorsPromise;
      // The user+bot sidebar preference the popover would otherwise fetch in a
      // SECOND round-trip right after this one. Folded in for the user the client
      // would resolve WITHOUT a remembered override (the mapping, else a sole
      // user), and stamped with WHICH user it belongs to — a preference is per
      // user+bot, so a client that lands on a different user must still refetch
      // rather than silently apply someone else's model.
      const preferredForUserId =
        target.defaultUserId ?? (target.users.length === 1 ? target.users[0]!.id : null);
      let preferredConnectorId: string | null = null;
      if (preferredForUserId) {
        preferredConnectorId = await askChatDeps
          .getPreferredConnector(preferredForUserId, target.botConfig.name)
          .catch(() => null);
      }
      const botDefaultType = target.botConfig.connector ?? "claude-cli";
      return c.json({
        botName: target.botConfig.name,
        // The ok path ships the bot list too (it used not to): the popover's
        // advanced section offers a bot OVERRIDE even when the wiki resolved —
        // "discuss this page with vertex-test instead" — and without the list a
        // resolved open had no options to render. One-name installs get a
        // one-entry list the client simply doesn't render a picker for.
        bots: target.bots,
        // Whether the resolved chat bot IS the Jira composer's pinned bot
        // (`JIRA_BOT`, default melosys) — gates the "Draft Jira task" starter
        // chip client-side, so it is only offered where the chat's 🧾 flow can
        // actually finish the job. Name comparison only; no second discovery.
        isJiraBot: target.botConfig.name.toLowerCase() === jiraBotName(),
        users: target.users,
        defaultUserId: target.defaultUserId,
        preferredForUserId,
        preferredConnectorId,
        connectors,
        connectorsError,
        botDefault: {
          connectorType: botDefaultType,
          model: target.botConfig.model,
          supportsWebTools: capabilitiesForConnectorType(botDefaultType).supportsWebTools,
        },
      });
    } catch (err) {
      log.error("Wiki chat-target: unexpected failure: {error}", {
        error: err instanceof Error ? err.message : String(err),
      });
      return c.json({ error: "internal error" }, 500);
    }
  });

  // Wiki Ask → chat escalation ("Continue in chat →"): spawn a real conversation
  // thread seeded with the Ask turn, so the reader can keep going with the FULL
  // prompt-builder context (persona, memories incl. shared scope, goals, MCP
  // tools) that the stateless Ask tab has none of. Mirrors `POST /api/research/chat`
  // — same thread/conversation/pending-message plumbing and the same `chatUrl`
  // shape the chat page's `handleDeepLink()` consumes — deliberately duplicated
  // rather than refactored into a shared helper (surgical-changes rule).
  //
  // Bot routing is the ONE deliberate divergence from Ask: the conversation goes
  // to the wiki's OWNING bot, not `resolveWikiSynthesisBot`'s answer. Synthesis
  // routing optimizes for a fast model and falls back to the research bot, but a
  // chat thread must land where the user's memories, goals and tools live.
  //
  // Body `bot` is the CHAT-bot override (not the legacy wiki alias — that stays
  // the `?bot=` query param, as on every other reader route).
  app.post("/api/wiki/ask/chat", async (c) => {
    try {
      type AskChatBody = {
        wiki?: string;
        bot?: string;
        userId?: string;
        question?: string;
        answer?: string;
        citations?: AskChatCitation[];
        forceNew?: boolean;
        /** `"direct"` = the reader typed a question WITHOUT asking the wiki first,
         *  so there is no answer to quote. `"article"` = the same, but asked while
         *  reading ONE page, which the seed names and paths. An explicit
         *  discriminator, never an inference from a missing `answer`: a client bug
         *  that drops the answer must still 400 rather than silently escalate a
         *  context-free seed. */
        mode?: string;
        /** Article mode: which page the question is about. `relPath` is tried
         *  first (collision-proof, as on `GET /api/wiki/page`) and `page` — the
         *  page NAME — is the fallback when it resolves nothing, which is what a
         *  rename leaves an open tab holding. Error copy quotes whichever
         *  reference was actually sent, both when both were. */
        page?: string;
        relPath?: string;
        /** Direct mode only: WHY the wiki's Ask declined, so the seed neither
         *  orders the search that just failed nor — on `unreachable` — claims a
         *  search happened at all. `askDeclined` is the retired boolean, still
         *  read so a tab opened before this shipped keeps escalating. */
        declineReason?: string;
        askDeclined?: boolean;
        connectorId?: string;
        threadName?: string;
        existingThreadId?: string;
      };
      const body = await c.req.json<AskChatBody>().catch(() => ({}) as AskChatBody);
      const question = typeof body.question === "string" ? body.question.trim() : "";
      const answer = typeof body.answer === "string" ? body.answer.trim() : "";
      const direct = body.mode === "direct";
      // Article mode is the "💬 Discuss" button on an open page: no Ask turn, no
      // answer — but a page whose title/path/summary the seed carries.
      const article = body.mode === "article";
      if (!question) return c.json({ error: "question is required" }, 400);
      if (!answer && !direct && !article) return c.json({ error: "answer is required" }, 400);
      // Body shape is client-controlled: a non-string `wiki` (or a citation whose
      // pageName is a number) reached string methods and 500'd. Everything the
      // route reads is therefore validated or coerced HERE, before any side effect.
      if (body.wiki !== undefined && typeof body.wiki !== "string") {
        return c.json({ error: "wiki must be a string" }, 400);
      }
      if (body.bot !== undefined && typeof body.bot !== "string") {
        return c.json({ error: "bot must be a string" }, 400);
      }
      if (body.userId !== undefined && typeof body.userId !== "string") {
        return c.json({ error: "userId must be a string" }, 400);
      }
      for (const field of [
        "connectorId", "threadName", "existingThreadId", "page", "relPath",
      ] as const) {
        if (body[field] !== undefined && typeof body[field] !== "string") {
          return c.json({ error: `${field} must be a string` }, 400);
        }
      }
      if (body.askDeclined !== undefined && typeof body.askDeclined !== "boolean") {
        return c.json({ error: "askDeclined must be a boolean" }, 400);
      }
      if (body.declineReason !== undefined && toDeclineReason(body.declineReason) === undefined) {
        return c.json({ error: "declineReason must be one of: " + DECLINE_REASONS.join(", ") }, 400);
      }
      // Article mode needs a page REFERENCE, and its absence is a body-shape
      // problem like every other check in this block — so it is answered here,
      // beside them, rather than after bot resolution. A wiki whose bot is gone
      // used to answer a page-less article POST with "belongs to no bot", which
      // is true but not the thing the caller got wrong.
      const pageRef = typeof body.page === "string" ? body.page.trim() : "";
      const relPathRef = typeof body.relPath === "string" ? body.relPath.trim() : "";
      if (body.mode === "article" && !pageRef && !relPathRef) {
        return c.json({ error: "page is required in article mode" }, 400);
      }
      const connectorId = typeof body.connectorId === "string" ? body.connectorId.trim() : "";
      // A non-UUID reaching `getConnector`'s uuid-column WHERE is a Postgres error,
      // i.e. a 500 out of the blanket catch — every sibling route guards first.
      if (connectorId && !isValidUuid(connectorId)) {
        return c.json({ error: "connectorId must be a UUID" }, 400);
      }
      const rawCitations = Array.isArray(body.citations) ? body.citations : [];
      const badCitation = rawCitations.some(
        (ci) =>
          !ci ||
          typeof ci !== "object" ||
          (ci.pageName !== undefined && typeof ci.pageName !== "string") ||
          (ci.title !== undefined && typeof ci.title !== "string"),
      );
      if (badCitation) {
        return c.json({ error: "citations[].pageName and .title must be strings" }, 400);
      }
      // Entries carrying neither name are simply dropped (nothing to show).
      const citations: AskChatCitation[] = rawCitations.filter((ci) => ci.pageName || ci.title);

      const { entry, unknownWiki } = resolveWikiRequest(
        getWikiRegistry(),
        c.req.query("wiki") ?? body.wiki,
        c.req.query("bot"),
        process.env.WIKI_DIR,
      );
      if (unknownWiki || !entry) {
        return c.json({ error: "no wiki configured for that name" }, 404);
      }
      // Per-wiki egress guard, before the DB thread, the conversation shell and
      // the pending-message seed. ALL THREE modes, not just `article`: escalate
      // quotes an Ask answer over this wiki's pages, article carries the page's
      // relPath + summary, and direct seeds a bot told to search this wiki first.
      const chatEgress = egressRefusal(c, entry, unknownWiki);
      if (chatEgress) return chatEgress;

      // Owning bot (or the explicit override), its users, and its default-user
      // mapping — the shared `resolveAskChatTarget`, so `GET /api/wiki/chat-target`
      // (which the popover prefills from) resolves through the SAME code. A
      // standalone `WIKI_EXTRA` wiki has no owner but MAY carry a synthesis-bot pin
      // (the 4th `WIKI_EXTRA` segment / `wikiSynthesisBot`), which is the operator
      // naming the bot that speaks for this wiki; without it the button is dead on
      // every standalone wiki (on this install: mimir and melosys-kode-wiki, i.e. 2
      // of 3). Only a wiki with NEITHER an owner nor a pin 400s rather than
      // silently picking a bot. The three failure reasons keep the messages this
      // route has always returned.
      const wanted = typeof body.bot === "string" ? body.bot.trim() : "";
      const target = await resolveAskChatTarget(entry, wanted, askChatDeps);
      if (!target.ok) {
        const error = askChatTargetErrorMessage(target.reason, entry.name, wanted);
        if (target.reason === "needs_bot") {
          return c.json({ error, needsBot: true, bots: target.bots }, 400);
        }
        return c.json({ error }, 400);
      }
      const botConfig = target.botConfig;

      // User resolution — explicit `userId` when the bot has more than one, so the
      // thread can never land on an arbitrary user (mirrors /api/research/chat).
      // The claim is replaced by the session identity first, for the same reason
      // it is there: this route creates a conversation and a real thread owned
      // by the named user.
      const own = requireOwnUser(c, body.userId);
      if (!own.ok) return own.response;
      const claimedUserId = own.userId;
      const botUsers = target.users;
      if (claimedUserId && !botUsers.find((u) => u.id === claimedUserId)) {
        return c.json({
          error: `User "${claimedUserId}" not found for bot "${botConfig.name}"`,
          needsUser: true,
          users: botUsers.map((u) => ({ id: u.id, name: u.name })),
        }, 400);
      }
      // Several users and no explicit pick: fall back to the bot's
      // `bot_default_user` mapping — the same owner answer the sibling Remember
      // button attributes memories to. Unlike the Jira extension (which can
      // prompt), the reader has no user picker, and on a real install a bot
      // routinely carries several historical user rows, so without this the
      // button would be a permanent `needsUser` 400. No mapping ⇒ still a clean
      // `needsUser`, never an arbitrary pick.
      let defaultUserId: string | null = null;
      if (!claimedUserId && botUsers.length > 1) {
        defaultUserId = target.defaultUserId;
        if (!defaultUserId) {
          return c.json({
            error: "Multiple users available — please specify userId",
            needsUser: true,
            users: botUsers.map((u) => ({ id: u.id, name: u.name })),
          }, 400);
        }
      }
      const pickedId = claimedUserId ?? defaultUserId;
      const chatUser = pickedId ? botUsers.find((u) => u.id === pickedId)! : botUsers[0];
      if (!chatUser) {
        return c.json({ error: `No user found for bot "${botConfig.name}"` }, 400);
      }

      // Effective connector of the thread being created — an explicitly chosen
      // connector row's type, else the bot's own default. This is what decides
      // whether the seed may name web search: `WebSearch` is a built-in of
      // claude-cli/claude-sdk only.
      let connectorType: ConnectorType = botConfig.connector ?? "claude-cli";
      if (connectorId) {
        const row = await askChatDeps.getConnector(connectorId);
        if (!row) return c.json({ error: `Unknown connector "${connectorId}"` }, 400);
        connectorType = row.connectorType;
      }
      const webSearch = capabilitiesForConnectorType(connectorType).supportsWebTools;
      // A collection-less wiki (a `WIKI_EXTRA` entry with no 3rd segment) cannot
      // have its "own notes" searched at all, so the direct seed must not open by
      // ordering one — observed producing an answer whose first paragraph
      // apologized for a search that could never have worked.
      const hasCollections = (entry.collections ?? []).length > 0;

      // Only meaningful in direct mode (the escalate seed quotes an answer the
      // wiki DID produce), so it is scoped to that branch rather than trusted
      // wherever the client happens to send it.
      // The retired boolean meant "declined, and the index DID run", which is
      // exactly `no_hits` — so a stale tab degrades to the old wording rather
      // than to no clause at all.
      const declineReason = !direct
        ? undefined
        : (toDeclineReason(body.declineReason) ?? (body.askDeclined === true ? "no_hits" : undefined));

      // Article mode resolves the page SERVER-side against the wiki index rather
      // than trusting a client-posted title/path: the path is the part the seed
      // hands the bot to pull the real page with, and a page the index can't
      // resolve is a 404 the reader can act on — not a seed pointing at nothing.
      let articlePage: WikiPageMeta | undefined;
      if (article) {
        const index = await getWikiIndex({ root: entry.root });
        if (!index) return c.json({ error: "wiki directory not found" }, 404);
        // The SHARED `resolvePageRef` — relPath first, an UNAMBIGUOUS stem as the
        // rename fallback. This route had its own copy of the rule and its own
        // spelling of the 404; a Discuss seeded from a same-stem sibling quotes
        // the wrong page's path to the bot, which is the same class of bug the
        // other page actions were fixed for.
        articlePage = resolvePageRef(index, relPathRef, pageRef);
        if (!articlePage) return c.json({ error: noPageMessage(relPathRef, pageRef) }, 404);
      }

      const buildSeed = (canWebSearch: boolean): string => {
        if (article) {
          const meta = articlePage!;
          return buildArticleChatSeed({
            wikiName: entry.name,
            pageTitle: meta.title,
            pagePath: meta.relPath,
            question,
            // The page's own summary — the authored frontmatter `description`
            // when there is one, else the extracted first prose line. Both are
            // page-derived and index-resolved; neither is client-posted.
            description: meta.description || meta.desc,
            webSearch: canWebSearch,
            hasCollections,
          });
        }
        return direct
          ? buildDirectChatSeed({
              wikiName: entry.name,
              question,
              webSearch: canWebSearch,
              hasCollections,
              declineReason,
            })
          : buildAskChatSeed({ wikiName: entry.name, question, answer, citations });
      };

      // Seed FIRST: everything that can still fail (string building over
      // client-posted citations included) must fail before a thread exists or is
      // written to, or a caller told "500" is left with a dead thread in their
      // sidebar. After this point only the conversation shell, the insert and the
      // handoff remain.
      const seed = buildSeed(webSearch);
      const pendingMeta = { title: question.slice(0, 80) };
      // `&src=wiki` tells the chat page this thread's connector was decided HERE,
      // so its sidebar preference must not stamp over it (see
      // `stampConnectorOnThread`). It is appended ONLY when the request actually
      // expressed a connector decision — direct mode, or any POST from the options
      // popover (which always sends `connectorId`, "" meaning "(bot default)").
      // The plain one-click "Continue in chat →" offers no such choice, and
      // flagging it would silently cost that path the sidebar stamping it has
      // always had.
      const connectorDecided = direct || article || body.connectorId !== undefined;
      const chatUrlFor = (threadId: string): string =>
        `/chat?bot=${encodeURIComponent(botConfig.name)}` +
        `&thread=${encodeURIComponent(threadId)}` +
        `&user=${encodeURIComponent(chatUser.id)}` +
        (connectorDecided ? "&src=wiki" : "");

      // "Send there →": seed the question onto a thread the caller already has
      // (the 409 they just got), instead of minting another one.
      const existingThreadId =
        typeof body.existingThreadId === "string" ? body.existingThreadId.trim() : "";
      if (existingThreadId) {
        if (!isValidUuid(existingThreadId)) {
          return c.json({ error: "existingThreadId must be a UUID" }, 400);
        }
        const thread = await askChatDeps.getThreadById(existingThreadId);
        if (!thread || thread.userId !== chatUser.id || thread.botName !== botConfig.name) {
          return c.json(
            { error: "That thread doesn't belong to this user and bot." },
            400,
          );
        }
        // A wiki page's Discuss thread runs on the Discuss engine, never the chat
        // pipeline (D7): no connector stamp, no seed. `nameTaken` so the client
        // offers only "Start new thread".
        if (thread.kind === "wiki") return c.json(wikiThreadTaken, 409);
        // Article mode re-verifies the thread's IDENTITY here, not just its
        // ownership: the id came back from a name collision, and a name is not an
        // article (13 colliding title groups over 30 mimir+jarvis pages; a plain
        // `/topic` thread can hold the name too). Without this, "Send there →"
        // cross-seeds a question about page A into a conversation about page B —
        // or into an ordinary chat thread. Same `nameTaken` answer the 409 path
        // gives, so the client walks the same "start a new thread" recovery.
        if (article && !articleThreadTagMatches(thread.description, entry.name, articlePage!.relPath)) {
          return c.json({
            nameTaken: true,
            error:
              "That chat thread isn't this article's discussion — start a new thread for it.",
          }, 409);
        }
        // Cheap fail-fast on the common case, so an "already queued" refusal costs
        // no connector stamp and no conversation shell. The narrow race it cannot
        // close is closed by the atomic write below.
        const queuedError = {
          alreadyQueued: true,
          error: "A question is already queued on that thread — open it first.",
          threadId: thread.id,
          chatUrl: chatUrlFor(thread.id),
        };
        if (askChatDeps.hasPendingMessage(thread.id)) return c.json(queuedError, 409);
        // A thread's OWN connector wins at processing time, so on reuse the seed's
        // capability claim must come from THAT row — not from the picked/bot-default
        // resolution above, which is only effective for a thread with an empty slot.
        // (Observed: a copilot-pinned thread seeded with a promise of web search.)
        let reuseSeed = seed;
        if (thread.connectorId) {
          const row = await askChatDeps.getConnector(thread.connectorId);
          // A thread pointing at a deleted connector row falls back to the bot's
          // own default, which is what resolution does at processing time too.
          const effectiveType = row?.connectorType ?? botConfig.connector ?? "claude-cli";
          reuseSeed = buildSeed(capabilitiesForConnectorType(effectiveType).supportsWebTools);
        }
        // An established thread keeps the model it has been answering with; the
        // chosen connector only fills an empty slot. When it doesn't, SAY so —
        // silently dropping the pick left the reader with a "sent" confirmation
        // and a thread answering on a different model than the one they picked.
        const connectorApplied = !!connectorId && !thread.connectorId;
        if (connectorApplied) {
          await askChatDeps.updateThreadConnector(thread.id, connectorId);
        }
        const conv = await askChatDeps.findOrCreateConversation({
          botName: botConfig.name,
          userId: chatUser.id,
          username: chatUser.name,
        });
        // Atomic set-if-absent: `setPendingMessage` is last-write-wins on a 5-min
        // TTL, so seeding over an unconsumed question would delete a question
        // nobody has seen yet and the caller would be told it succeeded. A
        // peek-then-write pair leaves that window open across the awaits above.
        if (!askChatDeps.setPendingMessageIfAbsent(thread.id, reuseSeed, pendingMeta)) {
          return c.json(queuedError, 409);
        }
        log.info("Wiki ask→chat (existing thread): wiki={wiki} bot={bot} thread={threadId}", {
          wiki: entry.name,
          bot: botConfig.name,
          threadId: thread.id,
        });
        return c.json({
          threadId: thread.id,
          conversationId: conv.id,
          chatUrl: chatUrlFor(thread.id),
          reusedThread: true,
          ...(connectorId
            ? { connectorApplied, ...(connectorApplied ? {} : { keptConnectorId: thread.connectorId }) }
            : {}),
        });
      }

      // Thread name derived from the question — or from an explicit `threadName`
      // the reader typed in the popover, through the SAME flatten/lowercase/≤50
      // pipeline (the `createThread` contract doesn't care where the name came
      // from). An existing thread of that name is a 409 the client retries with
      // `forceNew`, which timestamp-suffixes the name.
      // A typed name that FLATTENS to nothing (control characters only) must fall
      // back to the question, not to the generic "wiki ask" — `deriveAskThreadTitle`
      // alone can't express that difference, hence the `…OrNull` variant.
      // Article mode derives its default name from the PAGE, not the question —
      // and it does so HERE, not client-side: that is what makes an article
      // collect ONE discussion thread that every later question 409s onto, for
      // any caller. (The popover's preview runs the same two pure functions in the
      // same order, so what it shows is what `createThread` stores.) A page whose
      // title flattens to nothing falls back to the question rather than to the
      // generic `wiki ask`, exactly as a control-character `threadName` does.
      const derivedFallback =
        article
          ? (deriveAskThreadTitleOrNull(articlePage!.title) ?? deriveAskThreadTitle(question))
          : deriveAskThreadTitle(question);
      const title =
        deriveAskThreadTitleOrNull(typeof body.threadName === "string" ? body.threadName : "") ??
        derivedFallback;
      const existing = await askChatDeps.findThreadByName(chatUser.id, botConfig.name, title);
      // A collision on the NAME is not evidence the thread is this article's.
      // `findThreadByName` is (user, bot, name)-scoped, and article names are
      // page titles: mimir + jarvis carry 13 colliding title groups over 30 pages
      // (`architecture` ×3), two different wikis owned by one bot collide with
      // each other (`repos/huginn.md` vs `entities/Huginn.md`), and an ordinary
      // `/topic` chat thread can hold the name outright. So the thread's own
      // description is asked whether it is THIS article's (see
      // `buildArticleThreadDescription`); when it isn't, the answer is a DISTINCT
      // 409 whose only offered action is a new thread — "Send there →" on an
      // unrelated thread seeds a question about page A into a conversation about
      // something else entirely.
      // A wiki page's Discuss thread is never handed back for "Send there →".
      if (existing && !body.forceNew && existing.kind === "wiki") {
        return c.json({ ...wikiThreadTaken, existingThreadName: existing.name, userId: chatUser.id, botName: botConfig.name }, 409);
      }
      if (
        article &&
        existing &&
        !body.forceNew &&
        !articleThreadTagMatches(existing.description, entry.name, articlePage!.relPath)
      ) {
        return c.json({
          nameTaken: true,
          error:
            `Another chat thread is already called "${title}" — start a new thread ` +
            "for this article.",
          existingThreadName: existing.name,
          userId: chatUser.id,
          botName: botConfig.name,
        }, 409);
      }
      if (existing && !body.forceNew) {
        return c.json({
          threadExists: true,
          existingThreadId: existing.id,
          existingThreadName: existing.name,
          userId: chatUser.id,
          botName: botConfig.name,
          // The deep link for that thread, built by the SAME `chatUrlFor` the 200
          // paths use — so the client never has to re-derive one (and can't get
          // the `&src=wiki` scoping wrong doing it).
          chatUrl: chatUrlFor(existing.id),
        }, 409);
      }
      // `forceNew`: the timestamp suffix is MINUTE-precision and `createThread` is
      // ON CONFLICT DO UPDATE, so a name collision would return the EXISTING thread
      // and `setPendingMessage` would clobber its unsent seed (measured: three
      // forceNew posts in one minute all resolved to one threadId). Walk
      // disambiguators until the name is genuinely free.
      let threadTitle = title;
      if (existing) {
        threadTitle = "";
        const now = new Date();
        for (let attempt = 1; attempt <= ASK_CHAT_NAME_ATTEMPTS; attempt++) {
          const candidate = uniqueAskThreadTitle(title, now, attempt);
          const clash = await askChatDeps.findThreadByName(
            chatUser.id,
            botConfig.name,
            candidate,
          );
          if (!clash) {
            threadTitle = candidate;
            break;
          }
        }
        if (!threadTitle) {
          return c.json(
            { error: "Too many chats already exist for this question — open one of them." },
            409,
          );
        }
      }

      // The web conversation shell for this user+bot, on its DETERMINISTIC id (see
      // `AskChatDeps.findOrCreateConversation`).
      const conversation = await askChatDeps.findOrCreateConversation({
        botName: botConfig.name,
        userId: chatUser.id,
        username: chatUser.name,
      });
      const conversationId = conversation.id;

      // One description per mode, and in article mode it is also the thread's
      // IDENTITY (`<wiki>:<relPath>`, parsed back by `articleThreadTagMatches`) —
      // which is why the title inside it is flattened and truncated rather than
      // interpolated raw, and why the tail is left intact.
      //
      // NB the "set once" property is NOT `createThread`'s COALESCE: that reads
      // `COALESCE(EXCLUDED.description, threads.description)`, i.e. a NEW non-null
      // description WINS on conflict. What actually keeps an article thread's tag
      // stable is that this route 409s before ever re-inserting over a colliding
      // name (only `forceNew` gets past, and it inserts under a fresh name). The
      // remaining overwrite path is a genuine race between two concurrent posts,
      // which is documented rather than locked.
      const threadDescription = article
        ? buildArticleThreadDescription({
            wikiName: entry.name,
            pageTitle: articlePage!.title,
            relPath: articlePage!.relPath,
          })
        : direct
          ? `Started from the ${entry.name} wiki`
          : `Continued from the ${entry.name} wiki Ask tab`;
      const thread = await askChatDeps.createThread(
        chatUser.id,
        botConfig.name,
        threadTitle,
        threadDescription,
        connectorId || undefined,
      );

      // Hand the seed to the chat page's deep-link handler, which consumes it from
      // `GET /chat/pending/:threadId` and sends it through the normal pipeline once
      // the WebSocket is up (5-min TTL, one-shot).
      askChatDeps.setPendingMessage(thread.id, seed, pendingMeta);

      log.info("Wiki ask→chat: wiki={wiki} bot={bot} user={user} thread={threadId}", {
        wiki: entry.name,
        bot: botConfig.name,
        user: chatUser.id,
        threadId: thread.id,
      });

      return c.json({
        threadId: thread.id,
        conversationId,
        chatUrl: chatUrlFor(thread.id),
      });
    } catch (err) {
      log.error("Wiki ask→chat: unexpected failure: {error}", {
        error: err instanceof Error ? err.message : String(err),
      });
      return c.json({ error: "internal error" }, 500);
    }
  });

  // Fact check "➕ Add to article" (PR B): persist a fact-check answer as a
  // `> [!factcheck]` callout block on the checked page. Plain JSON route (normal
  // REST semantics — 400/403/404/409/500 — NOT the SSE never-5xx contract), but
  // the whole body is wrapped so an unexpected failure returns 500 JSON, never an
  // unhandled throw. Allowed on ANY registered wiki's MARKDOWN pages; explainer
  // (.html) pages are rejected — appending markdown would corrupt the file.
  // Writes via the dedicated `appendBlockToPage` helper (splice + raw-bytes
  // staleness + log + reindex over the wiki's registry collections), never the
  // gardener apply path.
  app.post("/api/wiki/factcheck/append", async (c) => {
    try {
      type AppendBody = {
        wiki?: string;
        bot?: string;
        page?: string;
        relPath?: string;
        answer?: string;
        baseHash?: string;
      };
      const body = await c.req.json<AppendBody>().catch(() => ({} as AppendBody));
      const page = typeof body.page === "string" ? body.page.trim() : "";
      // THE route this whole change exists for. `index.resolve(name)` is
      // first-registration-wins on the stem, so a name-keyed append on a wiki with
      // same-stem pages writes the callout into a DIFFERENT FILE than the one the
      // reader checked — measured on mimir, `projects/yggdrasil/architecture.md`
      // checked, `projects/claude-hivemind/architecture.md` written. The name
      // stays as the rename fallback (`resolvePageRef`).
      const relPathRef = typeof body.relPath === "string" ? body.relPath.trim() : "";
      const answer = typeof body.answer === "string" ? body.answer.trim() : "";
      const baseHash = typeof body.baseHash === "string" ? body.baseHash.trim() : "";
      if (!page && !relPathRef) return c.json({ error: "page or relPath is required" }, 400);
      if (!answer) return c.json({ error: "answer is required" }, 400);
      // The answer is client-posted and gets spliced into the page — bound it like
      // every other input on this write path.
      if (answer.length > FACTCHECK_ANSWER_MAX) {
        return c.json(
          { error: `answer exceeds the ${FACTCHECK_ANSWER_MAX}-char limit`, max: FACTCHECK_ANSWER_MAX },
          400,
        );
      }
      if (!baseHash) return c.json({ error: "baseHash is required" }, 400);

      const { entry, unknownWiki } = resolveWikiRequest(
        getWikiRegistry(),
        c.req.query("wiki") ?? body.wiki,
        c.req.query("bot") ?? body.bot,
        process.env.WIKI_DIR,
      );
      if (unknownWiki || !entry) {
        return c.json({ error: "no wiki configured for that name" }, 404);
      }

      const index = await getWikiIndex({ root: entry.root });
      if (!index) return c.json({ error: "wiki directory not found" }, 404);
      const meta = resolvePageRef(index, relPathRef, page);
      if (!meta) return c.json({ error: noPageMessage(relPathRef, page) }, 404);
      // Markdown-only: appending a callout to a standalone .html explainer would
      // corrupt it. Reject before any write.
      if (meta.type === "explainer") {
        return c.json({ error: "fact-check blocks can only be added to markdown pages" }, 400);
      }

      // Resolve the owning bot's push preference for the commit. A bot wiki's
      // registry entry shares its name with the bot; a standalone wiki has no
      // owning bot — default push:true either way.
      const owningBot =
        entry.source === "bot"
          ? discoverAllBots().find((b) => b.name.toLowerCase() === entry.name.toLowerCase())
          : undefined;
      const push = owningBot?.wikiAutoCommit?.push ?? true;

      // A native `.mdx` page gets the `<FactCheck>` component appendix (collapsed,
       // severity-ordered, per-claim `<section id="fc-claim-N">`); a `.md` page keeps
      // the `> [!factcheck]` blockquote, because it is read raw outside the reader
      // where JSX-ish tags would show as literal text. No `Was:` lines here — the ➕
      // action changes no prose, so there is no "was" to state.
      const annotatable = isAnnotatablePage(meta.relPath, meta.type);
      const block = annotatable
        ? buildFactcheckAppendix(answer, todayOslo(Date.now()))
        : buildFactcheckBlock(answer, todayOslo(Date.now()));

      // SUPERSEDE — the same rule the integrate routes run, for the same reason.
      // Claim numbering is PER RUN, and this route rebuilds the whole block: a
      // `<Fact n="2">` left over from an earlier integrate would keep pointing at
      // `#fc-claim-2`, which this run's appendix fills with an unrelated claim
      // (and, on a shorter run, does not contain at all). The CAS cannot catch it —
      // `baseHash` is computed over the raw file, marks included, so the page is
      // not "changed" in the sense it tests.
      //
      // UNCONDITIONAL, `.md` included. "A `.md` page never carries marks" is a real
      // invariant of the write paths (integrate only annotates `.mdx`) but nothing
      // enforces it on the FILE — a hand-edit, a rename from `.mdx`, or a page
      // written before the extension gate existed all produce a `.md` carrying
      // marks, and that page would otherwise be left with every chip dangling off a
      // rebuilt callout. A mark-free `.md` is unaffected: `stripFactWrappers` is
      // identity on a body with no tag, so the blockquote path stays byte-for-byte
      // what it was.
      //
      // The strip is zone-aware, so a `<Fact>` inside frontmatter, a fence or a
      // backtick span is documentation and survives. It runs on the freshly-read
      // body inside the write section (hence the `prepareBody` hook rather than a
      // pre-read here), and `stripSupersededMarks` takes the count off that SAME
      // pass — so the note reports the marks this write removed, byte-for-byte,
      // including any quoted inside the appendix region it is about to replace.
      let supersededWrappers = 0;
      const result = await appendBlockToPage({
        wikiDir: entry.root,
        relPath: meta.relPath,
        block,
        baseHash,
        collections: entry.collections ?? [],
        logTitle: meta.title,
        now: () => Date.now(),
        prepareBody: (current: string) => {
          const stripped = stripSupersededMarks(current);
          supersededWrappers = stripped.removed;
          return {
            body: stripped.body,
            // The log.md line and the commit subject say what the page LOST, not
            // just what it gained — this write removes marks the reader never
            // asked about, and the repo history is where that has to be findable.
            ...(supersededWrappers > 0
              ? {
                  note: `${supersededWrappers} prior mark${supersededWrappers === 1 ? "" : "s"} superseded`,
                }
              : {}),
          };
        },
        ...defaultPageWriteIo(entry.root),
        reindex: async (collection) => {
          await postCollectionUpdate(config.knowledgeApiUrl, collection);
        },
        commit: (paths, message) => commitWikiChange(entry.root, paths, message, { push }),
      });

      // Wiki-readonly instance — a refusal from the write seam, not a failure:
      // 403, and the page was never opened.
      if (result.outcome === "forbidden") {
        return c.json({ error: result.reason, readonly: true }, 403);
      }
      if (result.outcome === "stale") {
        return c.json({ error: result.reason, stale: true }, 409);
      }
      // Another PROCESS (claude-usage's `wiki-stamp`) held the wiki lockfile for
      // the whole wait. Nothing was read or written, so it is a retryable
      // conflict — 409 beside `stale`, not the 500 a write failure earns.
      if (result.outcome === "locked") {
        return c.json({ error: result.reason, locked: true }, 409);
      }
      if (result.outcome === "error") {
        log.warn("Fact-check append failed for wiki={wiki} page={page}: {reason}", {
          wiki: entry.name,
          page,
          reason: result.reason,
        });
        return c.json({ error: result.reason }, 500);
      }

      activityLog.push("system", `Wiki fact-check appended: ${entry.name} — ${meta.title}`, {
        metadata: { source: "wiki-factcheck-append", wiki: entry.name, page: meta.relPath },
      });
      log.info("Wiki fact-check appended: wiki={wiki} page={page} superseded={superseded}", {
        wiki: entry.name,
        page: meta.relPath,
        superseded: supersededWrappers,
      });
      // Tail is written for BOTH branches — the `.mdx` appendix and the `.md`
      // callout are the same "fact-check block" from the reader's side, and the
      // hook now runs on both.
      const supersededNote = supersededMarksNote(
        supersededWrappers,
        "this action rebuilds the fact-check block and adds no new marks",
      );
      return c.json({
        written: true,
        page: meta.relPath,
        ...(supersededNote ? { supersededNote } : {}),
      });
    } catch (err) {
      log.error("Wiki fact-check append: unexpected failure: {error}", {
        error: err instanceof Error ? err.message : String(err),
      });
      return c.json({ error: "internal error" }, 500);
    }
  });

  // Fact check "Integrate into article" — PROPOSE. Runs the fenced integrate
  // one-shot on the wiki's synthesis bot and returns a validated, range-resolved
  // edit list for the client to preview. It NEVER writes: the human accepts edits
  // and the sibling /apply route below does the write under CAS + the per-wiki
  // queue. Plain JSON route (400/404/409/502/500), whole body wrapped like the
  // append route so an unexpected failure is a 500 JSON, never an unhandled throw.
  app.post("/api/wiki/factcheck/integrate", async (c) => {
    try {
      // Wiki-readonly instance: refuse first. This route writes nothing, but its
      // ONLY consumer is the sibling /apply, which this instance already 403s —
      // so the ~90s one-shot could only ever buy a preview nothing can commit.
      // Same reasoning as the guarded drafting / atlas draft-synthesis routes.
      const refused = readonlyRefusal(c);
      if (refused) return refused;
      type IntegrateBody = {
        wiki?: string;
        bot?: string;
        page?: string;
        /** The open page's wiki-relative path — preferred over the stem `page`,
         *  which `index.resolve` answers first-registration-wins. Declared here
         *  because `resolveIntegrateTarget` has always read it; the type did not,
         *  so the reader's collision-proof reference was invisible from this end. */
        relPath?: string;
        answer?: string;
        baseHash?: string;
        /** Per-claim verbatim supporting passages `{index, quote}` from Phase-1
         *  extraction (PR 2: carried + validated + echoed for instrumentation
         *  only — the inline-wrapper write path lands in a later PR). */
        quotes?: unknown;
      };
      const reqBody = await c.req.json<IntegrateBody>().catch(() => ({}) as IntegrateBody);
      const page = typeof reqBody.page === "string" ? reqBody.page.trim() : "";
      const relPathRef = typeof reqBody.relPath === "string" ? reqBody.relPath.trim() : "";
      const answer = typeof reqBody.answer === "string" ? reqBody.answer.trim() : "";
      const baseHash = typeof reqBody.baseHash === "string" ? reqBody.baseHash.trim() : "";
      // EITHER reference is enough — the same rule the append and share routes
      // already use. A relPath alone is the reader's most precise reference, and
      // demanding the stem beside it refused exactly the collision-proof call.
      if (!page && !relPathRef) return c.json({ error: "page or relPath is required" }, 400);
      if (!answer) return c.json({ error: "answer is required" }, 400);
      if (!baseHash) return c.json({ error: "baseHash is required" }, 400);

      const resolved = await resolveIntegrateTarget(c, reqBody);
      if ("response" in resolved) return resolved.response;
      const { entry, meta } = resolved;

      // Per-wiki egress guard, before the page read and the ~90s editor one-shot.
      // The sibling `/apply` is covered by the `writeWikiPage` seam; this half
      // writes nothing but would ship the whole page into a model call whose only
      // possible commit target is a root that refuses forever.
      // `unknownWiki: false` — `resolveIntegrateTarget` already 404'd an unknown
      // name, so `entry` is present and the entry-less fallback is unreachable.
      const integrateEgress = egressRefusal(c, entry, false);
      if (integrateEgress) return integrateEgress;

      const current = (await readWikiPage(resolved.index, meta)) ?? "";
      // CAS FIRST — a drifted page invalidates the whole turn before we spend a
      // model call on it (same raw-bytes convention as the fact-check route).
      if (createHash("sha256").update(current).digest("hex") !== baseHash) {
        return c.json({ error: "page changed since the fact check", stale: true }, 409);
      }

      const isMdx = pageHasComponentVocabulary(meta.relPath, current);
      // STRIP → resolve → splice. Every prior `<Fact>` wrapper comes off before the
      // model sees the page and before any offset is resolved, so (a) the anchors
      // the model quotes exist in the body we resolve against, and (b) a re-run
      // cannot nest a wrapper inside a wrapper. Prior wrappers not re-emitted by
      // THIS run are reported as superseded, never silently vanished — and the
      // number is the one `stripSupersededMarks` takes off the strip ITSELF, i.e.
      // exactly what apply's `stripFactWrappers(raw)` will remove from the same
      // CAS-pinned bytes. That includes marks quoted inside the sentinel region:
      // the strip is whole-body, so they come off whether or not the region is
      // then replaced — and on apply's `!appendCallout && !wroteWrapper` branch the
      // region is NOT replaced, so the block survives with its quoted tags already
      // stripped out of it.
      const superseded = stripSupersededMarks(current);
      const supersededWrappers = superseded.removed;
      const editable = superseded.body;
      const bodyLen = integrateBodyLen(editable, isMdx);
      if (bodyLen > INTEGRATE_BODY_MAX) {
        return c.json({ error: "page too long to integrate", bodyLen, max: INTEGRATE_BODY_MAX }, 400);
      }
      // Only native `.mdx` pages carry inline annotations (policy — a `.md` page is
      // read raw outside the reader, where JSX-ish tags are literal text).
      const annotatable = isAnnotatablePage(meta.relPath, meta.type);
      const maxEdits = annotatedMaxEdits(annotatable);

      // Claim anchors are parsed SERVER-SIDE out of the answer markdown (its
      // `### <emoji> Claim n/m — <title>` headings are a fixed prompt contract),
      // rather than accepting the client's already-split claim list. NB the
      // `answer` itself is CLIENT-POSTED — this buys parsing robustness and one
      // implementation of the heading contract, NOT trust: a caller that can post
      // an answer can post any verdict blocks it likes, which is acceptable on the
      // auth-less loopback dashboard and is why every edit is previewed, bounded
      // and CAS-guarded before it can touch the page.
      // Additive (PR 2): does the page already carry a persisted fact-check
      // callout? The reader defaults its "also add summary callout" checkbox ON
      // when it does (refreshing a stale block is almost always wanted) and OFF on
      // a clean page. The client cannot derive this — the page body is not in the
      // turn — so it rides the propose response.
      // A LIVE block, not a bare START scan: an orphan start sentinel, or a pair
      // in a fenced example, means there is no block to replace, so claiming one
      // would default the reader's refresh checkbox ON while the apply appends.
      // `hasFactcheckBlock` reads the same walker (`findLiveSentinelBlocks`) as
      // the strip, the splice and the exclusion zones.
      const hasSentinelBlock = hasFactcheckBlock(current);

      // Claim quotes are validated against the anchors we parse out of the SAME
      // posted answer — count + index range must agree, or the whole list is
      // dropped. Guessing an alignment is the one thing we must never do: a quote
      // paired with claim k+1 would later wrap that passage in the wrong verdict.
      // A dropped list is never a hard error — propose works exactly as before.
      const quoteCheck = validateClaimQuotes(reqBody.quotes, answer);
      if (quoteCheck.note) {
        log.info("Wiki fact-check integrate: claim quotes wiki={wiki} page={page} note={note}", {
          wiki: entry.name,
          page: meta.relPath,
          note: quoteCheck.note,
        });
      }
      const quoteFields = {
        quotes: quoteCheck.quotes,
        ...(quoteCheck.note ? { quotesNote: quoteCheck.note } : {}),
      };

      const allClaims = parseFactcheckClaims(answer);
      const claims = correctableClaims(answer);
      // The ALL-✅ gate relaxation, `.mdx` ONLY. On an annotatable page a check with
      // nothing to correct still has real output — every confirmed passage gets its
      // inline mark plus the appendix — so ≥1 parsed claim is enough. On a `.md` page
      // (no wrappers by policy) the only output is corrected prose, so ❌/⚠️ is still
      // required. The button gate and the e2e assertion relax on the same predicate.
      if (claims.length === 0 && !(annotatable && allClaims.length > 0)) {
        return c.json({
          edits: [],
          dropped: [],
          note: "No ❌ or ⚠️ claims to integrate.",
          budget: integrateBudget(bodyLen, annotatable),
          hasSentinelBlock,
          annotatable,
          ...quoteFields,
        });
      }

      // Nothing to CORRECT ⇒ no editor model call at all: the wrapper pass needs
      // only the claim quotes and the body. A 90s one-shot asked to correct an
      // all-✅ page has nothing to say.
      let modelEdits: IntegrateEdit[] = [];
      let modelDropped: DroppedEdit[] = [];
      let modelNote: string | undefined;
      if (claims.length > 0) {
        const { bot } = resolveWikiSynthesisBot(entry, discoverAllBots());
        if (!bot) return c.json({ error: "No synthesis bot for this wiki" }, 409);

        const prompts = buildIntegratePrompt({
          pageTitle: meta.title,
          wikiName: entry.name,
          claims,
          maskedBody: promptMaskBody(editable, isMdx),
          hasSourcesSection: hasSourcesSection(editable),
        });

        let raw: string;
        try {
          const result = await runIntegrateOneShot({
            pageTitle: meta.title,
            wikiName: entry.name,
            prompt: prompts.userPrompt,
            systemPrompt: prompts.systemPrompt,
            config,
            botConfig: bot,
          });
          raw = result.result ?? "";
        } catch (err) {
          log.warn("Wiki fact-check integrate: one-shot failed for wiki={wiki} page={page}: {error}", {
            wiki: entry.name,
            page: meta.relPath,
            error: err instanceof Error ? err.message : String(err),
          });
          return c.json({ error: "the editor model call failed" }, 502);
        }

        // Validate-to-null: a malformed response is a clean error, never a write.
        const parsed = parseEditList(raw);
        if (!parsed) {
          log.warn("Wiki fact-check integrate: unparseable edit list wiki={wiki} raw={raw}", {
            wiki: entry.name,
            raw: raw.slice(0, 200),
          });
          return c.json({ error: "the editor model returned no usable edit list" }, 502);
        }
        modelEdits = parsed.edits;
        modelDropped = parsed.dropped;
        modelNote = parsed.note;
      }

      // Payload bounds are enforced HERE too, so the preview only ever shows
      // edits the apply route will accept — count + per-edit size first, then the
      // RATIO budget over the RESOLVED spans (a tier-2 rescue's raw span can
      // exceed `old.length`, so measuring pre-resolution under-counts). Without
      // the ratio pass a preview could offer an accept-all that was a guaranteed
      // 400 at apply.
      //
      // `enforceEditBounds` runs on the model's edits PRE-wrapper (unchanged); the
      // POST-wrapper `new` length is re-checked inside `annotateEdits`, which also
      // owns the two-pass correction-first resolution and the newline tiers.
      const bounded = enforceEditBounds(modelEdits);
      const annotation = annotatable
        ? annotateEdits({
            body: editable,
            isMdx,
            corrections: bounded.kept,
            claims: allClaims,
            quotes: quoteCheck.quotes,
            maxEdits,
            maxEditChars: INTEGRATE_MAX_EDIT_CHARS,
          })
        : // A `.md` page takes no marks — but the link-crossing CORRECTION guard is
          // not about marks. Handing `bounded.kept` straight through let a
          // `[[Old Name]]` → `[[New Name]]` rewrite apply unchecked on exactly the
          // pages the annotate path never looks at.
          dropLinkCrossingCorrections(editable, bounded.kept, isMdx);
      const resolvedEdits = applyEdits(editable, annotation.edits, isMdx);
      const budgetDrops = enforceChangeBudget(resolvedEdits.outcomes, bodyLen);
      const edits = resolvedEdits.outcomes
        .filter((o) => o.applied)
        .map((o) => ({
          ...o.edit,
          start: o.start,
          end: o.end,
          tier: o.tier,
          resolvedText: o.resolvedText,
          beforeCtx: o.beforeCtx,
          afterCtx: o.afterCtx,
        }));
      // Every drop is reported — including the model's own malformed items, which
      // used to be `continue`d into the void at parse time (#397's class).
      const dropped = [
        ...modelDropped,
        ...bounded.dropped,
        ...annotation.dropped,
        ...resolvedEdits.outcomes
          .filter((o) => !o.applied)
          .map((o) => ({ edit: o.edit, reason: o.reason ?? "could not be placed" })),
      ];
      // The SUPERSEDE rule made visible (wording: `supersededMarksNote`). A RUN-level
      // note, deliberately not a blank row in `dropped` — that inflated the "N not
      // applied" count with an entry corresponding to no proposed edit.
      const supersededNote = supersededMarksNote(
        supersededWrappers,
        "this run re-marks the page from its own claims",
      );

      // The REASONS, not just the count. `proposed=1 dropped=7` is indistinguishable
      // in the log between seven unrelated misses and one structural cause repeated
      // seven times — and the reasons, which the response has always carried, were
      // otherwise readable only by expanding a `<details>` in the preview panel.
      log.info(
        "Wiki fact-check integrate: wiki={wiki} page={page} proposed={n} dropped={d} quotes={q} why={why}",
        {
          wiki: entry.name,
          page: meta.relPath,
          n: edits.length,
          d: dropped.length,
          q: quoteCheck.quotes.length,
          why: dropReasonTally(dropped),
        },
      );

      return c.json({
        edits,
        dropped,
        ...(modelNote ? { note: modelNote } : {}),
        // Measured on RESOLVED spans, so accept-all is guaranteed within budget.
        // Wrapper-only annotations score 0 (see `outcomeChangedChars`).
        ...(supersededNote ? { supersededNote } : {}),
        budget: {
          ...integrateBudget(bodyLen, annotatable),
          proposedChangedChars: budgetDrops.changedChars,
        },
        hasSentinelBlock,
        annotatable,
        ...quoteFields,
      });
    } catch (err) {
      log.error("Wiki fact-check integrate: unexpected failure: {error}", {
        error: err instanceof Error ? err.message : String(err),
      });
      return c.json({ error: "internal error" }, 500);
    }
  });

  // Fact check "Integrate into article" — APPLY. The client echoes the accepted
  // edits back verbatim (stateless by design; a stated tradeoff — apply trusts the
  // client payload, acceptable on the auth-less loopback dashboard but bounded
  // HARD: edit count, per-edit chars, and total changed chars vs the body).
  // Everything from the re-read through log.md runs inside the per-WIKI write
  // queue (`writeWikiPage`); the commit is the tail after it releases.
  app.post("/api/wiki/factcheck/integrate/apply", async (c) => {
    try {
      type ApplyBody = {
        wiki?: string;
        bot?: string;
        page?: string;
        /** See `IntegrateBody.relPath` — same reference, same reason. */
        relPath?: string;
        baseHash?: string;
        edits?: unknown;
        /** Also refresh the `> [!factcheck]` summary callout in this SAME write. */
        appendCallout?: boolean;
        /** The fact-check answer the callout is built from — required iff
         *  `appendCallout`. It cannot be fetched server-side: the answer lives only
         *  on the client's turn. */
        answer?: string;
      };
      const reqBody = await c.req.json<ApplyBody>().catch(() => ({}) as ApplyBody);
      const page = typeof reqBody.page === "string" ? reqBody.page.trim() : "";
      const relPathRef = typeof reqBody.relPath === "string" ? reqBody.relPath.trim() : "";
      const baseHash = typeof reqBody.baseHash === "string" ? reqBody.baseHash.trim() : "";
      // Either reference — see the propose route above.
      if (!page && !relPathRef) return c.json({ error: "page or relPath is required" }, 400);
      if (!baseHash) return c.json({ error: "baseHash is required" }, 400);

      // The callout must ride the SAME write as the edits — a second POST to the
      // append route would always 409, since applying the edits stales the very
      // `baseHash` the client holds.
      const appendCallout = reqBody.appendCallout === true;
      const calloutAnswer = typeof reqBody.answer === "string" ? reqBody.answer.trim() : "";
      if (appendCallout && !calloutAnswer) {
        return c.json({ error: "answer is required when appendCallout is set" }, 400);
      }
      // Same bound as the ➕ append route — the callout answer is spliced into the
      // page, so it can't be the one unbounded input on a hard-bounded write.
      if (calloutAnswer.length > FACTCHECK_ANSWER_MAX) {
        return c.json(
          { error: `answer exceeds the ${FACTCHECK_ANSWER_MAX}-char limit`, max: FACTCHECK_ANSWER_MAX },
          400,
        );
      }

      const edits = coerceClientEdits(reqBody.edits);
      if (!edits) return c.json({ error: "edits must be a non-empty array of {old, new} with both non-empty" }, 400);

      // Page resolution moved AHEAD of the count cap (it reads the index, not the
      // body): an ANNOTATED apply legitimately carries the corrections PLUS one mark
      // per claim, so the cap depends on whether this page is annotatable. There is
      // no wrapper/non-wrapper split in the cap — a correction's `new` is Fact-shaped
      // too — so the whole cap is raised rather than the marks counted separately.
      const resolved = await resolveIntegrateTarget(c, reqBody);
      if ("response" in resolved) return resolved.response;
      const { entry, meta } = resolved;
      const annotatable = isAnnotatablePage(meta.relPath, meta.type);
      const maxEdits = annotatedMaxEdits(annotatable);
      if (edits.length > maxEdits) {
        return c.json({ error: `too many edits — the cap is ${maxEdits} per apply` }, 400);
      }
      if (edits.some((e) => e.old.length > INTEGRATE_MAX_EDIT_CHARS || e.new.length > INTEGRATE_MAX_EDIT_CHARS)) {
        return c.json(
          { error: `an edit exceeds the ${INTEGRATE_MAX_EDIT_CHARS}-char per-edit limit` },
          400,
        );
      }
      // FAIL-CLOSED payload-shape pre-check, deliberately NOT the structural
      // wrapper-only predicate (which needs a resolved span this route has not read
      // yet): any edit whose replacement OPENS with a `<Fact` tag emits a chip, and
      // every chip links to a `#fc-claim-N` section that only the appendix carries.
      // So an annotated write cannot proceed without the answer to build it from —
      // the `appendCallout` checkbox is not the authority here, because it defaults
      // OFF on a clean page and would ship chips pointing at nothing.
      const annotatedWrite = carriesFactWrapper(edits);
      if (annotatedWrite && !calloutAnswer) {
        return c.json({ error: "answer is required for an annotated apply" }, 400);
      }

      const current = (await readWikiPage(resolved.index, meta)) ?? "";
      const isMdx = pageHasComponentVocabulary(meta.relPath, current);
      const bodyLen = integrateBodyLen(stripFactWrappers(current), isMdx);
      // Same cap + same copy as propose — apply must not be a way around it.
      if (bodyLen > INTEGRATE_BODY_MAX) {
        return c.json({ error: "page too long to integrate", bodyLen, max: INTEGRATE_BODY_MAX }, 400);
      }
      // NB there is deliberately NO cheap pre-resolution RATIO check here. The
      // pre-resolution `changedChars` sum (Σ max(old,new)) is not a lower bound on
      // the authoritative span-based measure — a model `old` carrying reflowed
      // whitespace can OVER-count it — so a set that propose approved (and whose
      // resolved spans fit) could 400 before ever being re-resolved. The count cap
      // and per-edit char caps above stay (they are exact on the payload); the
      // ratio budget is owned by the authoritative in-transform check below, which
      // measures the freshly-resolved spans and reports its own 400 via
      // `budgetError`.
      const owningBot =
        entry.source === "bot"
          ? discoverAllBots().find((b) => b.name.toLowerCase() === entry.name.toLowerCase())
          : undefined;
      const push = owningBot?.wikiAutoCommit?.push ?? true;

      // Re-resolved INSIDE the critical section against the freshly-read body.
      let applyResult: ReturnType<typeof applyEdits> | null = null;
      // Set when the re-resolved spans breach the ratio budget. The transform then
      // declines the write, and the route reports it as a 400 naming the bound
      // (client-caused), not the 500 a thrown transform would produce.
      let budgetError: string | null = null;
      // Set by the transform when the callout actually got spliced, so the response
      // can't claim a callout on a run that short-circuited to `noop`.
      let calloutAdded = false;
      const result = await writeWikiPage({
        wikiDir: entry.root,
        relPath: meta.relPath,
        baseHash,
        collections: entry.collections ?? [],
        logKind: "factcheck-integrate",
        logTitle: meta.title,
        logLine: appendCallout || annotatedWrite
          ? "fact-check corrections integrated via the wiki reader (with summary callout)"
          : "fact-check corrections integrated via the wiki reader",
        commitMessage: `[fact-check] integrate: ${meta.relPath}`,
        now: () => Date.now(),
        transform: (raw) => {
          // STRIP first, on the freshly-read body: the offsets the client echoed were
          // resolved against a stripped body, and a re-annotation must not nest.
          const body = stripFactWrappers(raw);
          applyResult = applyEdits(body, edits, isMdx);
          // Authoritative budget check: on the FRESHLY-read body, over the spans
          // actually resolved (a tier-2 rescue's span can exceed `old.length`).
          // Wrapper-only annotations score 0 here exactly as they did at propose —
          // the SAME structural predicate, re-derived from this body's own slices.
          const liveMax = maxChangedChars(integrateBodyLen(body, isMdx));
          const liveChanged = changedCharsOfOutcomes(applyResult.outcomes);
          if (liveChanged > liveMax) {
            budgetError = `the accepted edits change ${liveChanged} chars, over the ${liveMax}-char limit for this page`;
            return null;
          }
          // Zero survivors ⇒ short-circuit BEFORE the write: no write, no log
          // entry, no reindex, no commit. The callout deliberately does NOT rescue
          // this into a write — "applied: 0" stays a clean no-op, and the ➕ button
          // remains the way to add a callout on its own.
          if (applyResult.appliedCount === 0) return null;
          // POST-SPLICE GUARD, on the body this write is about to persist: a `<Fact>`
          // mark nested inside a `[[wikilink]]` makes the markup the link TARGET.
          // `factSpanForm` expands such a span over the whole link now, but this route
          // also splices CLIENT-ECHOED edits, which no engine tier constrains. Rule +
          // rationale: `src/web/CLAUDE.md`.
          const nested = repairNestedFactWrappers(applyResult.body);
          if (nested.repaired.length > 0 || nested.residual.length > 0) {
            // COUNTS at warn, CONTENT at debug: the spans are up to 400 chars of the
            // wiki page itself, and on `MUNINN_PROFILE=nais` stdout is a shared
            // aggregator (the same rule that dropped the inbound-message preview).
            log.warn(
              "Wiki fact-check integrate: nested annotation in wiki={wiki} page={page} — repaired={repaired} residual={residual}",
              {
                wiki: entry.name,
                page: meta.relPath,
                repaired: nested.repaired.length,
                residual: nested.residual.length,
              },
            );
            log.debug("Wiki fact-check integrate: nested annotation spans={spans}", {
              spans: [...nested.repaired, ...nested.residual].join(" · ").slice(0, 400),
            });
          }
          const editedBody = nested.body;
          // Did any mark actually land? If so the appendix is MANDATORY regardless of
          // the checkbox — the chips have nowhere to point without it.
          // Same authority as the payload-shape pre-check above — one wrapper-shape
          // test, applied to the outcomes that actually landed.
          const wroteWrapper = carriesFactWrapper(
            applyResult.outcomes.filter((o) => o.applied).map((o) => o.edit),
          );
          // BOTH branches end in the same normalization (exactly one trailing
          // newline) so ticking the callout checkbox can't be the reason an
          // unrelated trailing byte changed.
          if (!appendCallout && !wroteWrapper) return withTrailingNewline(editedBody);
          // Same splice the ➕ route uses: REPLACE an existing LIVE sentinel block
          // in place (a stale callout is refreshed, never duplicated), else insert
          // before the first `## Sources` heading outside a fence, else append.
          // Runs on the already-edited body inside the critical section, so page
          // + callout are one write. Edit offsets were resolved BEFORE this, and
          // the sentinel block is a masked exclusion zone, so the two can't
          // collide. Residual: an accepted edit whose text adds a lone fence line
          // above the block, when a fence line follows the block, hides it from
          // the walker, so this appends a second.
          //
          // `.mdx` gets the `<FactCheck>` component appendix (whose `#fc-claim-N`
          // sections are the chips' targets, and whose `Was:` lines come from THIS
          // write's freshly-resolved spans); `.md` keeps the blockquote callout, since
          // a `.md` page is read raw outside the reader.
          const block = annotatable
            ? buildFactcheckAppendix(calloutAnswer, todayOslo(Date.now()), {
                originals: originalsOfOutcomes(applyResult.outcomes),
              })
            : buildFactcheckBlock(calloutAnswer, todayOslo(Date.now()));
          const spliced = spliceSentinelBlock(editedBody, block);
          calloutAdded = true;
          return withTrailingNewline(spliced);
        },
        ...defaultPageWriteIo(entry.root),
        reindex: async (collection) => {
          await postCollectionUpdate(config.knowledgeApiUrl, collection);
        },
        commit: (paths, message) => commitWikiChange(entry.root, paths, message, { push }),
      });

      const droppedOf = (r: ReturnType<typeof applyEdits> | null) =>
        (r?.outcomes ?? [])
          .filter((o) => !o.applied)
          .map((o) => ({ edit: o.edit, reason: o.reason ?? "could not be placed" }));

      // Wiki-readonly instance — a refusal from the write seam (403), checked
      // before the outcome branches that describe an attempted write. The route
      // HAS already read the page (the cap check above), but the seam refused
      // before its own read and before the queue, so nothing was written, no
      // log.md exists, and the `transform` never ran — which is why
      // `budgetError`/`applyResult` are still untouched here.
      if (result.outcome === "forbidden") {
        return c.json({ error: result.reason, readonly: true }, 403);
      }
      if (result.outcome === "stale") {
        return c.json({ error: result.reason, stale: true }, 409);
      }
      // The wiki lockfile was held by another process for the whole wait — see
      // the append route's twin of this line.
      if (result.outcome === "locked") {
        return c.json({ error: result.reason, locked: true }, 409);
      }
      // A budget breach declines the transform, so it surfaces as `noop` — but it
      // is a client-caused 400 naming the bound, not a silent "nothing applied".
      if (budgetError) return c.json({ error: budgetError }, 400);
      if (result.outcome === "noop") {
        log.info("Wiki fact-check integrate apply: nothing resolved wiki={wiki} page={page}", {
          wiki: entry.name,
          page: meta.relPath,
        });
        // `calloutAdded` is reported on BOTH terminal paths so a caller never has
        // to infer "no callout" from an absent field: a zero-resolving apply
        // writes nothing at all, callout included.
        return c.json({
          applied: 0,
          calloutAdded: false,
          dropped: droppedOf(applyResult),
          page: meta.relPath,
        });
      }
      if (result.outcome === "error") {
        log.warn("Wiki fact-check integrate apply failed wiki={wiki} page={page}: {reason}", {
          wiki: entry.name,
          page,
          reason: result.reason,
        });
        // A confinement rejection is caused by the requested PAGE, not by the
        // server — report it as a 400 like the sibling rejections, not a 500.
        const clientFault = result.reason.startsWith("path confinement failed");
        return c.json({ error: result.reason }, clientFault ? 400 : 500);
      }

      const applied = (applyResult as ReturnType<typeof applyEdits> | null)?.appliedCount ?? 0;
      activityLog.push("system", `Wiki fact-check integrated: ${entry.name} — ${meta.title}`, {
        metadata: { source: "wiki-factcheck-integrate", wiki: entry.name, page: meta.relPath },
      });
      log.info("Wiki fact-check integrated: wiki={wiki} page={page} applied={applied}", {
        wiki: entry.name,
        page: meta.relPath,
        applied,
      });
      return c.json({
        applied,
        calloutAdded,
        dropped: droppedOf(applyResult),
        page: meta.relPath,
        committed: result.commit?.committed ?? false,
        ...commitFailureFields(result.commit),
      });
    } catch (err) {
      log.error("Wiki fact-check integrate apply: unexpected failure: {error}", {
        error: err instanceof Error ? err.message : String(err),
      });
      return c.json({ error: "internal error" }, 500);
    }
  });
}

/**
 * Resolve `{wiki|bot, page}` to a registered wiki entry + its index + the target
 * page meta for BOTH integrate routes, or the error Response to return. Markdown
 * only — an `.html` explainer is rejected before any model call or write, exactly
 * like the append route (splicing markdown into a standalone explainer would
 * corrupt it).
 */
async function resolveIntegrateTarget(
  c: { req: { query: (k: string) => string | undefined }; json: (o: unknown, s?: 400 | 404) => Response },
  body: { wiki?: string; bot?: string; page?: string; relPath?: string },
): Promise<
  | { entry: WikiRegistryEntry; index: WikiIndex; meta: WikiPageMeta }
  | { response: Response }
> {
  const page = typeof body.page === "string" ? body.page.trim() : "";
  // relPath preferred, name as the rename fallback — the same reason the append
  // route takes both: an integrate APPLY edits prose in place, so resolving a
  // shared stem to the wrong file is a durable corruption of a page nobody
  // checked. See `resolvePageRef`.
  const relPathRef = typeof body.relPath === "string" ? body.relPath.trim() : "";
  const { entry, unknownWiki } = resolveWikiRequest(
    getWikiRegistry(),
    c.req.query("wiki") ?? body.wiki,
    c.req.query("bot") ?? body.bot,
    process.env.WIKI_DIR,
  );
  if (unknownWiki || !entry) {
    return { response: c.json({ error: "no wiki configured for that name" }, 404) };
  }
  const index = await getWikiIndex({ root: entry.root });
  if (!index) return { response: c.json({ error: "wiki directory not found" }, 404) };
  const meta = resolvePageRef(index, relPathRef, page);
  if (!meta) {
    return { response: c.json({ error: noPageMessage(relPathRef, page) }, 404) };
  }
  if (meta.type === "explainer") {
    return {
      response: c.json({ error: "fact-check edits can only be applied to markdown pages" }, 400),
    };
  }
  // Reserved wiki infrastructure (log.md / index.md / CLAUDE.md, either
  // extension) — the same set `isPathConfined` rejects at write time, checked
  // HERE so the rejection is a clean 400 at BOTH routes. Without it, proposing on
  // `index` spent a 90s one-shot and then the apply hit the confinement backstop
  // as a 500 (verified live).
  if (hasForbiddenBasename(meta.relPath)) {
    return {
      response: c.json(
        { error: `"${meta.relPath}" is reserved wiki infrastructure and can't be edited here` },
        400,
      ),
    };
  }
  return { entry, index, meta };
}

/** The edit budget echoed to the client so it can disable accept-all honestly.
 *  `annotatable` drives `maxEdits` through the shared {@link annotatedMaxEdits}, so
 *  BOTH propose exits echo the cap the apply route actually enforces. */
function integrateBudget(
  bodyLen: number,
  annotatable: boolean,
): {
  bodyLen: number;
  maxEdits: number;
  maxEditChars: number;
  maxChangedChars: number;
} {
  return {
    bodyLen,
    maxEdits: annotatedMaxEdits(annotatable),
    maxEditChars: INTEGRATE_MAX_EDIT_CHARS,
    maxChangedChars: maxChangedChars(bodyLen),
  };
}

/**
 * Shape-validate the client-echoed edit list. Returns null when it isn't a
 * non-empty array of objects carrying a non-blank string `old` and a NON-EMPTY
 * string `new` — apply must never guess at a malformed payload.
 *
 * Kept at PARITY with `parseEditList` (the model-side entry point): both reject a
 * blank anchor and an empty replacement (an empty `new` is a silent deletion, not
 * an integrate edit), both normalize a bare ⚠ to ⚠️, both trim `reason`, and both
 * neutralize embedded fact-check sentinels in `new`. Two entry points into one
 * write path must not have two validation standards.
 *
 * Exported for unit tests only (the `resolveExplainPreflight` precedent).
 */
export function coerceClientEdits(raw: unknown): IntegrateEdit[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const edits: IntegrateEdit[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const o = item as Record<string, unknown>;
    if (typeof o.old !== "string" || !o.old.trim()) return null;
    if (typeof o.new !== "string" || !o.new) return null;
    const idx = Number(o.claimIndex);
    edits.push({
      claimIndex: Number.isFinite(idx) && idx > 0 ? Math.trunc(idx) : 0,
      verdict: o.verdict === "⚠" ? "⚠️" : typeof o.verdict === "string" ? o.verdict : "",
      old: o.old,
      new: neutralizeFactcheckSentinels(o.new),
      reason: typeof o.reason === "string" ? o.reason.trim() : "",
    });
  }
  return edits;
}

/**
 * Whether `Accept-Encoding` (RFC 9110 §12.5.3) admits gzip. The most specific
 * name listed decides, by its best weight: `gzip`, else `x-gzip` (its alias,
 * §8.4.1.3), else `*`; the order of entries never matters. A missing q is 1; else the
 * first q's weight is `Number()` of its value (`0x1`, `1e0`, `2` count as
 * positive); a non-finite one (NaN, Infinity), or a q with no `=` or more than
 * one, is 0. Space around `=` is tolerated (the grammar allows none), so a
 * malformed `q = 0` still refuses.
 */
export function acceptsGzip(header: string | undefined): boolean {
  const best = new Map<string, number>();
  for (const part of (header ?? "").split(",")) {
    const [name, ...params] = part.split(";").map((x) => x.trim().toLowerCase());
    const q = params.map((p) => p.split("=")).find((kv) => kv[0]!.trim() === "q");
    const w = q === undefined ? 1 : q.length === 2 ? Number(q[1]) : NaN;
    best.set(name!, Math.max(best.get(name!) ?? 0, Number.isFinite(w) ? w : 0));
  }
  for (const name of ["gzip", "x-gzip", "*"]) {
    const w = best.get(name);
    if (w !== undefined) return w > 0;
  }
  return false;
}
