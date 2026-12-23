/**
 * Production wiring for the source-page drafter — binds `draftSourcePage`'s
 * injected seams to the real huginn / wiki-index / DB / one-shot implementations.
 *
 * Two entry points:
 *  - `runSourceDraftForNewest` — the RUN-NOW trigger: pick the newest doc in a
 *    collection (metadata-only listing → fetch its body + url), then draft it.
 *  - `triggerSourceDraftFromCapture` — the fire-and-forget AUTO trigger: draft
 *    the just-finished capture IN-PROCESS from the summary already in hand (no
 *    huginn re-fetch — ingest is best-effort and indexing may lag).
 */

import type { BotConfig } from "../bots/config.ts";
import type { ListedDoc, RawFetchedDoc } from "./types.ts";
import { fetchKnowledgeApi } from "../ai/knowledge-api-client.ts";
import { fetchSummaryDoc } from "./summary-doc.ts";
import { getWikiIndex } from "../wiki/store.ts";
import {
  collectWikiRefs,
  computeIngestBacklog,
  type ListedDoc as BacklogListedDoc,
  type QueuedDoc,
  type WikiRefs,
} from "../wiki/ingest-backlog.ts";
import {
  getLiveTopicKeys,
  getLiveSourceDocUrls,
  insertWikiProposal,
  DEFAULT_COVERAGE_DEPS,
  type CoverageDeps,
} from "../db/wiki-proposals.ts";
import {
  recordSourceDraftAttempt,
  type SourceDraftAttemptOutcome,
  type SourceDraftTrigger,
} from "../db/source-draft-attempts.ts";
import { getSummaryFactcheck } from "../db/summary-factchecks.ts";
import { readSummarySourceText } from "../summaries/source-text.ts";
import { encodeDocIdPath } from "../summaries/sources.ts";
import { loadConfig } from "../config.ts";
import { isReadonlyWikiRoot, isWikiReadonly } from "../wiki/readonly.ts";
import { docDateMs } from "./harvest.ts";
import { todayOslo } from "../utils/date-hash.ts";
import { DRAFT_TIMEOUT_MS } from "./backlog.ts";
import { runDrafterOneShot } from "./drafter-oneshot.ts";
import { autoAddCaptured, type AutoAddOutcome } from "./auto-add.ts";
import {
  draftSourcePage,
  type SourceDraftInput,
  type SourceDraftOutcome,
} from "./source-drafter.ts";
import { getLog } from "../logging.ts";

const log = getLog("gardener", "source-drafter");

export const DEFAULT_API_URL = process.env.KNOWLEDGE_API_URL ?? "http://localhost:8321";
export const DOC_FETCH_TIMEOUT_MS = 15_000;

/** A doc's raw source file — what the drafter compares a saved fact check with. */
export function readDocSourceText(collection: string, docId: string): Promise<string | null> {
  return readSummarySourceText(DEFAULT_API_URL, collection, encodeDocIdPath(docId));
}

/**
 * Derive a huginn category from a collection-relative doc id (`<category>/<title>.md`,
 * e.g. `ai/rag/Foo.md` → `ai/rag`) — the SAME derivation the Summaries page uses
 * client-side (`docCategory`). Feeds `categoryToDomain` (via `SourceDraftInput.category`)
 * so run-now / backlog drafts file under the right domain. An unprefixed id (older
 * huginn / a fallback capture id) ⇒ "" ⇒ `categoryToDomain` defaults to `ai` (never
 * worse than the status quo).
 */
export function categoryFromDocId(docId: string): string {
  const parts = docId.split("/");
  return parts.length >= 2 ? parts.slice(0, -1).join("/") : "";
}

/**
 * A doc's display title from its id — `<category>/<title>.md` → `<title>`, the
 * same rule as `titleFromDocId` in `summaries-rerun.ts`: no capture writes a
 * `title:` key, so the file name is the title.
 */
export function titleFromDocId(docId: string): string {
  const base = docId.split("/").pop() ?? docId;
  return base.replace(/\.md$/i, "") || docId;
}

/** The first public http(s) URL among the candidates, or "" when none is public. */
export function firstHttpUrl(...candidates: (string | undefined)[]): string {
  for (const c of candidates) {
    if (typeof c === "string" && /^https?:\/\//i.test(c.trim())) return c.trim();
  }
  return "";
}

/**
 * Build the real-seam deps and run `draftSourcePage` for one input. `wikiDir` must
 * be the bot's resolved wiki root. Every seam is either injected or reads the env
 * knowledge API directly, so this path takes no `apiUrl` — the run-now entry point
 * does its own huginn fetches with one.
 *
 * Every drafter entry point that reaches the MODEL funnels through here, except
 * three: the backfill script, which deliberately writes no attempt row (a backfill
 * row would replace the capture row linking the doc to its applied page),
 * `scripts/measure-summary-code.ts --redraft`, a measurement that persists
 * nothing, and Redraft (`source-redraft.ts`), which upserts its row inside the
 * transaction that replaces the proposal. Three of the four outcomes persist nothing else,
 * and the backlog row's whole diagnosis comes from that ledger — a new caller
 * that drafts around this function is invisible again. The pre-model guards
 * that return before it ({@link draftOneBacklogDoc}) record through the
 * `recordAttempt` seam instead.
 */
export async function runSourceDraftForInput(
  botConfig: BotConfig,
  wikiDir: string,
  input: SourceDraftInput,
  trigger: SourceDraftTrigger = "capture",
): Promise<SourceDraftOutcome> {
  const config = loadConfig();
  const index = await getWikiIndex({ root: wikiDir });
  const outcome = await draftSourcePage({
    botName: botConfig.name,
    wikiDir,
    input,
    index,
    today: todayOslo(Date.now()),
    collectWikiRefs,
    liveTopicKeys: () => getLiveTopicKeys(botConfig.name),
    liveSourceDocUrls: () => getLiveSourceDocUrls(botConfig.name),
    insertProposal: (params) => insertWikiProposal(params),
    getFactcheck: getSummaryFactcheck,
    readSourceText: readDocSourceText,
    callDrafter: oneShotDrafter(botConfig, input.url, config),
  });

  await recordSourceDraftAttempt({
    botName: botConfig.name,
    collection: input.collection,
    docId: input.docId,
    outcome: outcome.outcome,
    degraded: outcome.outcome === "skipped" && outcome.degraded === true,
    reason: "reason" in outcome ? outcome.reason : null,
    title: outcome.outcome === "drafted" ? outcome.title : (collidingTitle(outcome) ?? null),
    collidingPath: outcome.outcome === "skipped" ? (outcome.collidingPage?.relPath ?? null) : null,
    proposalId: outcome.outcome === "drafted" ? outcome.proposalId : null,
    trigger,
  });

  return outcome;
}

/** The drafter's model call as `draftSourcePage` takes it: one fenced, traced one-shot. */
export function oneShotDrafter(
  botConfig: BotConfig,
  url: string,
  config = loadConfig(),
): (prompt: string, title: string) => Promise<string> {
  return async (prompt, title) => {
    const res = await runDrafterOneShot({
      title,
      url,
      prompt,
      config,
      botConfig,
      timeoutMs: DRAFT_TIMEOUT_MS,
    });
    return res.result;
  };
}

/** The blocking page's title on a collision skip — the row's "covered by" label. */
function collidingTitle(outcome: SourceDraftOutcome): string | undefined {
  return outcome.outcome === "skipped" ? outcome.collidingPage?.title : undefined;
}

/**
 * RUN-NOW: draft the NEWEST doc in `collection`. Lists metadata only
 * (`?include_dates=1` → id/url/date, no title/content — the drafter synthesizes the
 * title), picks the newest by date, fetches its body + url via
 * `GET /api/document/<collection>/<id>`, then drafts it. Returns a "skipped" outcome
 * (never throws) when the collection is empty or the fetch yields no body/url.
 *
 * `getDismissed` is the FOURTH selection seam for the prune set (`backlog:dismissed`),
 * matching the drain / source-drafter backlog / weekly harvest: without it "Draft
 * newest" spends a real model call on a doc a human explicitly dismissed. Absent ⇒ ∅
 * (byte-identical to the pre-prune behaviour).
 */
export async function runSourceDraftForNewest(
  botConfig: BotConfig,
  wikiDir: string,
  collection: string,
  apiUrl: string = DEFAULT_API_URL,
  getDismissed?: () => Promise<Set<string>>,
): Promise<SourceDraftOutcome> {
  let listed: ListedDoc[];
  try {
    const data = await fetchKnowledgeApi(
      apiUrl,
      `/api/collection/${encodeURIComponent(collection)}/documents?include_dates=1`,
    );
    listed = Array.isArray(data?.documents) ? (data.documents as ListedDoc[]) : [];
  } catch (err) {
    return { outcome: "error", reason: `listing ${collection} failed: ${errMsg(err)}` };
  }
  if (listed.length === 0) {
    return { outcome: "skipped", reason: `collection ${collection} is empty` };
  }

  // Prune seam: a dismissed doc must never be selected here either.
  const dismissed = getDismissed ? await getDismissed() : new Set<string>();
  if (dismissed.size) {
    listed = listed.filter((d) => !dismissed.has(`${collection}/${d.id}`));
    if (listed.length === 0) {
      return { outcome: "skipped", reason: `every doc in ${collection} is dismissed` };
    }
  }

  // Newest-first by listing date (undated sorts last).
  const newest = [...listed].sort(
    (a, b) =>
      (docDateMs({ id: b.id, date: b.date }) ?? Number.NEGATIVE_INFINITY) -
      (docDateMs({ id: a.id, date: a.date }) ?? Number.NEGATIVE_INFINITY),
  )[0]!;

  // The DOC-SCOPED guards below record too — they name a specific doc, so the row
  // for that doc must be able to explain itself. The collection-scoped early returns
  // above (empty / all-dismissed) deliberately don't: they belong to no doc.
  const preModel = async (
    outcome: "error" | "skipped",
    reason: string,
  ): Promise<SourceDraftOutcome> => {
    await recordSourceDraftAttempt({
      botName: botConfig.name,
      collection,
      docId: newest.id,
      outcome,
      degraded: false, // pre-model by construction
      reason,
      title: null,
      collidingPath: null,
      proposalId: null,
      trigger: "run-now",
    });
    return { outcome, reason };
  };

  let doc: RawFetchedDoc | null;
  try {
    doc = await fetchSummaryDoc(apiUrl, collection, newest.id, DOC_FETCH_TIMEOUT_MS);
  } catch (err) {
    return preModel("error", `fetching ${collection}/${newest.id} failed: ${errMsg(err)}`);
  }

  const body = (doc?.text ?? "").trim();
  const url = firstHttpUrl(doc?.metadata?.url, doc?.url, newest.url);
  if (!body) return preModel("skipped", `doc ${collection}/${newest.id} has no body`);
  if (!url) return preModel("skipped", `doc ${collection}/${newest.id} has no public URL`);

  log.info("Source drafter run-now: newest doc {collection}/{id}", { collection, id: newest.id });
  return runSourceDraftForInput(
    botConfig,
    wikiDir,
    {
      collection,
      docId: newest.id,
      url,
      body,
      category: categoryFromDocId(newest.id),
    },
    "run-now",
  );
}

// ── Backlog drafter (batched, on-demand over the UNCOVERED tail) ─────────────

/** Default number of source pages drafted per backlog-button click (kept small —
 *  each draft is a real model one-shot on the resolved wiki bot). */
export const SOURCE_BACKLOG_DEFAULT_LIMIT = 3;
/** Hard cap on a single backlog batch so one click can't hammer the summarizer. */
export const SOURCE_BACKLOG_MAX_LIMIT = 10;

/**
 * Clamp a caller-supplied `limit` into `[1, SOURCE_BACKLOG_MAX_LIMIT]`; a
 * missing / non-finite / sub-1 value falls back to {@link SOURCE_BACKLOG_DEFAULT_LIMIT}.
 */
export function clampSourceBacklogLimit(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return SOURCE_BACKLOG_DEFAULT_LIMIT;
  const n = Math.floor(raw);
  if (n < 1) return SOURCE_BACKLOG_DEFAULT_LIMIT;
  return Math.min(n, SOURCE_BACKLOG_MAX_LIMIT);
}

/** Per-doc outcome in a backlog batch — mirrors {@link SourceDraftOutcome} flattened. */
export interface SourceBacklogDocResult {
  collection: string;
  docId: string;
  outcome: SourceDraftOutcome["outcome"];
  reason?: string;
  /**
   * Mirrors {@link SourceDraftOutcome}'s `degraded`: a `skipped` that BURNED model
   * calls rather than being a cheap deterministic pass. Load-bearing in
   * {@link runSourceDraftBacklog} — without it a batch of failing drafts walks the
   * whole queue firing two-to-three one-shots per doc while `modelAttempts` stays
   * at zero, because plain `skipped` is treated as free.
   */
  degraded?: boolean;
  proposalId?: string;
  title?: string;
}

/** The whole batch's result: per-doc outcomes + rolled-up totals. */
export interface SourceBacklogResult {
  results: SourceBacklogDocResult[];
  totals: {
    /**
     * Docs VISITED this run (every outcome is reported). The batch scans past cheap
     * deterministic skips (`covered`/`skipped`) — only real model attempts
     * (`drafted`/`error`) are bounded by `limit` — so this can exceed `limit` when
     * the head of the queue is a run of skips.
     */
    selected: number;
    drafted: number;
    covered: number;
    skipped: number;
    error: number;
  };
  /** Total uncovered docs in the collection (the queue the batch drew from). */
  totalQueued: number;
  /** The resolved batch cap this run honored. */
  limit: number;
}

/**
 * Injected seams for {@link runSourceDraftBacklog} — every huginn/DB/model touch
 * is a seam so the batch selection + limit + skip-not-fail logic is unit-testable
 * with fakes (no real model calls). The default wiring is {@link defaultSourceBacklogDeps}.
 */
export interface SourceBacklogDeps {
  /** List a collection's docs (metadata: id/url/date) — the uncovered-partition input. */
  listDocs: (collection: string) => Promise<BacklogListedDoc[]>;
  /** Sweep the wiki for referenced URLs / id tokens (the credit side of the partition). */
  sweepWikiRefs: (root: string) => Promise<WikiRefs>;
  /** Consumed keys (`<collection>/<id>` of applied proposals) — credit rule. */
  getConsumed: CoverageDeps["getConsumed"];
  /** Pending keys (draft/approved proposals) — credit rule. */
  getPending: CoverageDeps["getPending"];
  /**
   * DISMISSED keys (`backlog:dismissed`, `<collection>/<id>`) — docs a human pruned
   * out of the backlog. Excluded from the queue so a dismissal actually stops model
   * spend on this seam too, not just on the drain. Absent ⇒ ∅ (byte-identical to
   * pre-PR-2 selection); the route binds it from the bot's watcher snapshot.
   */
  getDismissed?: () => Promise<Set<string>>;
  /** Fetch a doc's body + url (`GET /api/document/<collection>/<id>`) for one draft. */
  fetchDoc: (collection: string, id: string) => Promise<RawFetchedDoc | null>;
  /** Draft ONE source page from a fully-formed input (the real model one-shot). */
  draftInput: (input: SourceDraftInput) => Promise<SourceDraftOutcome>;
  /**
   * Record a PRE-MODEL outcome in the attempt ledger. `draftInput` records its own,
   * but {@link draftOneBacklogDoc}'s cheap guards (fetch failed / no body / no public
   * URL) return BEFORE it — and those are exactly the outcomes a human clicking
   * "draft" on a row needs explained. Without this seam the row would go back to
   * showing nothing, which is the invisibility this whole surface exists to fix.
   * Absent ⇒ no ledger write (the unit-test wiring).
   */
  recordAttempt?: (
    collection: string,
    docId: string,
    outcome: { outcome: SourceDraftAttemptOutcome; reason: string },
  ) => Promise<void>;
}

/**
 * Real-seam wiring for the backlog batch: huginn listing + doc fetch, the wiki
 * sweep, the DB coverage sets, and the per-doc drafter (which runs the traced
 * one-shot through {@link runSourceDraftForInput}).
 */
export function defaultSourceBacklogDeps(
  botConfig: BotConfig,
  wikiDir: string,
  apiUrl: string = DEFAULT_API_URL,
  trigger: SourceDraftTrigger = "backlog",
): SourceBacklogDeps {
  return {
    listDocs: async (collection) => {
      const data = await fetchKnowledgeApi(
        apiUrl,
        `/api/collection/${encodeURIComponent(collection)}/documents?include_dates=1`,
      );
      const listed = Array.isArray(data?.documents) ? (data.documents as ListedDoc[]) : [];
      return listed.map((d) => ({
        collection,
        id: d.id,
        ...(d.url ? { url: d.url } : {}),
        ...(d.date ? { date: d.date } : {}),
      }));
    },
    sweepWikiRefs: collectWikiRefs,
    getConsumed: DEFAULT_COVERAGE_DEPS.getConsumed,
    getPending: DEFAULT_COVERAGE_DEPS.getPending,
    fetchDoc: (collection, id) => fetchSummaryDoc(apiUrl, collection, id, DOC_FETCH_TIMEOUT_MS),
    draftInput: (input) => runSourceDraftForInput(botConfig, wikiDir, input, trigger),
    recordAttempt: (collection, docId, outcome) =>
      recordSourceDraftAttempt({
        botName: botConfig.name,
        collection,
        docId,
        outcome: outcome.outcome,
        degraded: false, // pre-model by construction — no work thrown away
        reason: outcome.reason,
        title: null,
        collidingPath: null,
        proposalId: null,
        trigger,
      }),
  };
}

/**
 * The FULL uncovered queue (OLDEST-FIRST) plus its size. Pure: reuses the SAME
 * partition the ingest-backlog counter uses ({@link computeIngestBacklog}) —
 * consumed-wins / pending-wins / URL-referenced-wins / id-referenced-wins — so the
 * batch drains exactly the "queued" tail. Deliberately NOT capped here: the batch
 * loop ({@link runSourceDraftBacklog}) scans the whole queue in order and applies
 * the `limit` to real model attempts only, so cheap deterministic skips at the head
 * (no body/url, covered, stem collision) never strand the reachable tail.
 *
 * Sort is OLDEST-first (ascending date) — a "Backfill oldest" tool should eat the
 * chronological tail. Undated docs sort LAST (treated as +∞): clearly-dated old docs
 * drain first, so a naive inversion of the drain's undated-as-−∞ convention can't
 * float them to the head. Undated docs are R5's archive-tail territory, deferred here.
 *
 * `dismissed` (`<collection>/<id>` keys, default ∅) is subtracted AFTER the partition,
 * never inside `computeIngestBacklog` — same layering rule as the drain's exclusion.
 * `totalQueued` therefore reports the ACTIONABLE queue: a dismissed doc is neither
 * drafted nor counted as waiting.
 */
export function selectSourceBacklogDocs(
  listedBySource: Record<string, BacklogListedDoc[]>,
  wikiRefs: WikiRefs,
  consumed: Set<string>,
  pending: Set<string>,
  dismissed: Set<string> = new Set(),
): { queued: QueuedDoc[]; totalQueued: number } {
  const backlog = computeIngestBacklog(listedBySource, wikiRefs, consumed, pending);
  const queued = backlog.byCollection
    .flatMap((c) => c.queuedDocs)
    .filter((d) => !dismissed.has(`${d.collection}/${d.id}`));
  const sorted = [...queued].sort(
    (a, b) =>
      (docDateMs(a) ?? Number.POSITIVE_INFINITY) - (docDateMs(b) ?? Number.POSITIVE_INFINITY),
  );
  return { queued: sorted, totalQueued: sorted.length };
}

/**
 * BACKLOG batch: draft source pages for up to `limit` UNCOVERED docs in a
 * collection, sequentially (never parallel — each is a real model one-shot on the
 * resolved wiki bot). Drafts land in the same `/wiki/gardener` review gate; nothing
 * is auto-approved. Skip-not-fail: a per-doc fetch/draft failure is recorded as an
 * `error` outcome and the batch continues — one bad doc never aborts the run.
 *
 * `covered`/`skipped` outcomes come from {@link draftSourcePage} itself (its own
 * url-covered + live-proposal guards + shape gate) OR from {@link draftOneBacklogDoc}'s
 * cheap pre-fetch guards (no body / no public URL), so a doc that was credited
 * between selection and drafting is honestly reported rather than double-drafted.
 *
 * **Head-of-line fairness:** the loop scans the FULL queue oldest-first (undated
 * docs last; see {@link selectSourceBacklogDocs}) and
 * counts only real MODEL attempts (`drafted`/`error`) toward `limit`. Cheap
 * deterministic skips (`skipped`/`covered`) don't consume the limit — the loop
 * continues deeper — so a run of poisoned docs at the head can't wedge the batch on
 * the same unreachable tail every click. Model calls stay bounded at `limit`; only
 * the (cheap HTTP) doc fetches for skip detection go past it. `totals.selected` is
 * the VISITED count, so it can exceed `limit` when the head is a run of skips.
 */
export async function runSourceDraftBacklog(
  botConfig: BotConfig,
  wikiDir: string,
  collection: string,
  limit: number,
  apiUrl: string = DEFAULT_API_URL,
  deps: SourceBacklogDeps = defaultSourceBacklogDeps(botConfig, wikiDir, apiUrl),
): Promise<SourceBacklogResult> {
  const cap = clampSourceBacklogLimit(limit);

  const [listed, wikiRefs, consumed, pending, dismissed] = await Promise.all([
    deps.listDocs(collection),
    deps.sweepWikiRefs(wikiDir),
    deps.getConsumed(botConfig.name),
    deps.getPending(botConfig.name),
    deps.getDismissed ? deps.getDismissed() : Promise.resolve(new Set<string>()),
  ]);

  const { queued, totalQueued } = selectSourceBacklogDocs(
    { [collection]: listed },
    wikiRefs,
    consumed,
    pending,
    dismissed,
  );

  // Scan the whole queue in order; only real model attempts (drafted/error) count
  // toward `cap`, so cheap skips at the head don't strand the reachable tail.
  const results: SourceBacklogDocResult[] = [];
  let modelAttempts = 0;
  for (const doc of queued) {
    if (modelAttempts >= cap) break;
    const result = await draftOneBacklogDoc(doc, deps);
    results.push(result);
    // A degraded skip spent the model calls too (the drafter answered, the answer was
    // unusable) — counting it keeps the batch's spend bounded by `cap`, which the
    // no-title / shape-gate / post-collision paths would otherwise slip past.
    if (result.outcome === "drafted" || result.outcome === "error" || result.degraded)
      modelAttempts++;
  }

  const totals = {
    selected: results.length,
    drafted: results.filter((r) => r.outcome === "drafted").length,
    covered: results.filter((r) => r.outcome === "covered").length,
    skipped: results.filter((r) => r.outcome === "skipped").length,
    error: results.filter((r) => r.outcome === "error").length,
  };

  log.info(
    "Source-draft backlog for {bot} ({collection}): {drafted} drafted, {covered} covered, {skipped} skipped, {error} error of {selected} selected (queue {queue})",
    { bot: botConfig.name, collection, ...totals, queue: totalQueued },
  );

  return { results, totals, totalQueued, limit: cap };
}

/**
 * Fetch one queued doc's body + url and draft it — never throws (skip-not-fail).
 * Exported so the low-volume backlog-drain fallback (R4) can bind it as its
 * `draftSourceFallback` seam (via {@link defaultSourceBacklogDeps}): a `BacklogCandidate`
 * carries `collection`/`id`/`date` but NO url, so the caller passes `url: ""` and this
 * relies on `fetchDoc`'s `metadata.url`/`url` — the drain's own bodies were discarded.
 */
export async function draftOneBacklogDoc(
  doc: QueuedDoc,
  deps: SourceBacklogDeps,
  titleOverride?: string,
): Promise<SourceBacklogDocResult> {
  const base = { collection: doc.collection, docId: doc.id };
  // These three returns are drafter entry points too — record them, or a row whose
  // doc can't be fetched shows the same nothing it did before the ledger existed.
  const preModel = async (
    outcome: "error" | "skipped",
    reason: string,
  ): Promise<SourceBacklogDocResult> => {
    if (deps.recordAttempt) await deps.recordAttempt(doc.collection, doc.id, { outcome, reason });
    return { ...base, outcome, reason };
  };

  let fetched: RawFetchedDoc | null;
  try {
    fetched = await deps.fetchDoc(doc.collection, doc.id);
  } catch (err) {
    return preModel("error", `fetch failed: ${errMsg(err)}`);
  }
  const body = (fetched?.text ?? "").trim();
  const url = firstHttpUrl(fetched?.metadata?.url, fetched?.url, doc.url);
  if (!body) return preModel("skipped", "doc has no body");
  if (!url) return preModel("skipped", "doc has no public URL");

  let outcome: SourceDraftOutcome;
  try {
    outcome = await deps.draftInput({
      collection: doc.collection,
      docId: doc.id,
      url,
      body,
      category: categoryFromDocId(doc.id),
      ...(titleOverride && titleOverride.trim() ? { titleOverride: titleOverride.trim() } : {}),
    });
  } catch (err) {
    // draftSourcePage never throws, but runSourceDraftForInput's setup (config /
    // index load) could — contain it so one bad doc can't abort the batch. Recorded
    // here because the throw happened BEFORE the ledger write inside it.
    return preModel("error", errMsg(err));
  }
  return {
    ...base,
    outcome: outcome.outcome,
    ...("reason" in outcome ? { reason: outcome.reason } : {}),
    ...(outcome.outcome === "skipped" && outcome.degraded ? { degraded: true } : {}),
    ...(outcome.outcome === "drafted"
      ? { proposalId: outcome.proposalId, title: outcome.title }
      : {}),
  };
}

/**
 * AUTO trigger: draft a source page for a just-finished capture, fire-and-forget.
 * The summary is handed in IN-PROCESS (no huginn re-fetch — best-effort ingest may
 * lag). Swallows every failure (logged) — a drafter hiccup must never fail the
 * capture job it rides behind. Skips silently when the bot has no `wikiDir`.
 *
 * **The readonly check lives HERE, not at the call sites.** Six capture
 * summarizers call this, every one of them behind an auth-less HTTP route a
 * readonly instance still serves — so a per-caller guard is six chances to miss
 * one, and a seventh caller added later would be unguarded by default. The
 * drafter persists a PROPOSAL rather than a page (so the write seams never see
 * it) while spending a real model call, which is exactly the drafting-route
 * rationale: a non-owner must not build a gate backlog it can never apply.
 *
 * {@link autoAddCaptured} then gets the new draft, or null when there is none:
 * it also finishes pages a restart left half done. It does nothing unless the
 * bot has `gardener.autoApply`.
 *
 * The seams are injectable so the guard is unit-testable without a DB or a model
 * call; the defaults are the production wiring.
 */
export function triggerSourceDraftFromCapture(
  botConfig: BotConfig,
  input: SourceDraftInput,
  opts: {
    isReadonly?: () => boolean;
    run?: (bot: BotConfig, wikiDir: string, input: SourceDraftInput) => Promise<SourceDraftOutcome>;
    /** Called after every capture, with null when it made no draft. */
    autoAdd?: (bot: BotConfig, proposalId: string | null) => Promise<AutoAddOutcome>;
  } = {},
): void {
  if (!botConfig.wikiDir) return;
  if ((opts.isReadonly ?? isWikiReadonly)()) {
    log.info(
      "Source drafter auto-trigger skipped for {collection}/{id} — instance is wiki-readonly",
      { collection: input.collection, id: input.docId },
    );
    return;
  }
  // …and the per-wiki mechanism, at the same seam and for the same reason: a bot
  // whose OWN `wikiDir` is listed in `WIKI_READONLY_ROOTS` must not have a model
  // call spent drafting a page for a wiki nothing can ever write.
  if (isReadonlyWikiRoot(botConfig.wikiDir)) {
    log.info(
      "Source drafter auto-trigger skipped for {collection}/{id} — wiki root is registered read-only",
      { collection: input.collection, id: input.docId },
    );
    return;
  }
  const wikiDir = botConfig.wikiDir;
  const threw = (err: unknown) => {
    log.warn("Source drafter auto-trigger threw for {collection}/{id}: {error}", {
      collection: input.collection,
      id: input.docId,
      error: errMsg(err),
    });
    return null;
  };
  void (opts.run ?? runSourceDraftForInput)(botConfig, wikiDir, input)
    .then((outcome) => {
      // A capture that produced nothing usable must not read like a capture that was
      // deliberately passed over: `error` and `degraded` skips are work thrown away —
      // the doc silently stays in the gardener's "new" bucket with no proposal row and
      // no gate entry, indistinguishable from the drafter never having run. INFO is
      // for the honest outcomes (drafted / covered / thin / already-covered).
      const failed =
        outcome.outcome === "error" || (outcome.outcome === "skipped" && outcome.degraded === true);
      const message = "Source drafter auto-trigger for {collection}/{id}: {outcome}";
      const props = {
        collection: input.collection,
        id: input.docId,
        outcome: outcome.outcome,
        ...("reason" in outcome ? { reason: outcome.reason } : {}),
      };
      if (failed) log.warn(message, props);
      else log.info(message, props);
      return outcome.outcome === "drafted" ? outcome.proposalId : null;
    })
    .catch(threw)
    .then(async (proposalId) => {
      const added = await (opts.autoAdd ?? autoAddCaptured)(botConfig, proposalId);
      if (added.outcome === "held") {
        log.info("Draft for {collection}/{id} waits for a review: {reason}", { collection: input.collection, id: input.docId, reason: added.reason });
      }
    })
    .catch(threw);
}

export function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
