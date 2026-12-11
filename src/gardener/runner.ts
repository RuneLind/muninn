/**
 * Wiki-gardener pipeline orchestration.
 *
 * `runGardener` wires the pure stages (harvest → cluster → target-resolve →
 * draft → shape-gate) around injected seams so it stays unit-testable, persists
 * each proposal AS ITS DRAFTING COMPLETES (a mid-run timeout must not strand
 * undrafted proposals silently), and returns one watcher alert announcing what
 * was persisted.
 */

import path from "node:path";
import type { WatcherAlert } from "../types.ts";
import type { WikiIndex } from "../wiki/store.ts";
import type { Tracer } from "../tracing/index.ts";
import type {
  InsertWikiProposalParams,
  LivePageHolder,
  WikiProposal,
  WikiProposalSourceDoc,
} from "../db/wiki-proposals.ts";
import { heldBy } from "./stale-proposals.ts";
import type { Cluster, HarvestedDoc, ListedDoc, RawFetchedDoc } from "./types.ts";
import { harvestDocs } from "./harvest.ts";
import {
  buildClusterPrompt,
  existingPageLines,
  filterClusters,
  gateResolvedClusters,
  parseClusters,
  partitionReservedTargets,
  summarizeClusterDrops,
  type ClusterDropEntry,
  type ClusterDropTally,
} from "./cluster.ts";
import { resolveTarget } from "./target-resolve.ts";
import {
  buildDocPageMapPrompt,
  mappablePages,
  mergeDocPageMappings,
  parseDocPageMap,
  type MapMergeOutcome,
} from "./doc-page-map.ts";
import { buildDraftPrompt, normalizeDraftOutput } from "./draft.ts";
import { finalizeDraft } from "./finalize-draft.ts";
import { sha256, todayOslo } from "../utils/date-hash.ts";
import { getLog } from "../logging.ts";

const log = getLog("gardener", "runner");

export interface GardenerDeps {
  botName: string;
  /** Absolute wiki root (the bot's `wikiDir`) — the path-confinement anchor. */
  wikiDir: string;
  /** Summary collections to harvest (defaults to SUMMARY_SOURCES collections). */
  collections: string[];
  minClusterSize: number;
  lookbackDays: number;
  maxProposalsPerRun: number;
  /** Per-draft one-shot timeout, ms. */
  draftTimeoutMs: number;
  now: () => number;
  tracer?: Tracer;

  // Harvest seams.
  listDocs: (collection: string) => Promise<ListedDoc[]>;
  fetchDoc: (collection: string, id: string) => Promise<RawFetchedDoc | null>;

  // Cluster seams.
  callCluster: (prompt: string) => Promise<string>;
  /**
   * Pass-1 doc→page MAP call (cheap Haiku, same backend as `callCluster`). Maps
   * harvest-window docs onto existing concept/entity pages so a doc that squarely
   * belongs on a page becomes a 1-doc update cluster even when pass-0 clustering
   * left it out. Never called when the wiki has no concept/entity pages.
   */
  callDocPageMap: (prompt: string) => Promise<string>;
  loadInterestProfile: () => Promise<string | null>;

  // Resolve seam.
  getWikiIndex: () => Promise<WikiIndex | null>;

  // Draft seams.
  callDraft: (prompt: string, timeoutMs: number) => Promise<string>;
  readWikiFile: (absPath: string) => Promise<string | null>;
  /**
   * Optional content-dedup seam: return existing wiki pages possibly related to a
   * query (huginn search over the bot's `wikiCollections`), inlined into the draft
   * prompt so the drafter folds into / See-also's them instead of duplicating.
   * Omitted entirely when the bot has no `wikiCollections` (absent ⇒ no block,
   * never an unscoped search). Errors degrade to no block — never abort the draft.
   */
  searchRelated?: (query: string) => Promise<{ title: string; snippet: string }[]>;

  // DB seams.
  liveTopicKeys: () => Promise<string[]>;
  /** ALL rejected topicKeys — feeds the cluster-prompt HINT only (informed re-try). */
  rejectedTopicKeys: () => Promise<string[]>;
  /** Rejected within the TTL window — feeds the cluster-time SKIP set only. */
  recentlyRejectedTopicKeys: () => Promise<string[]>;
  consumedDocIds: () => Promise<Set<string>>;
  insertProposal: (params: InsertWikiProposalParams) => Promise<WikiProposal | null>;
  /**
   * Target dedup (plan `muninn-theme-map-hub-drafts`, P2): the wiki's live page
   * holders (`listLivePageHolders` — live update and grouped rows of any kind,
   * a hub draft, a lint or Stale check card included). An UPDATE target one of
   * them holds is dropped as `held` before the cap gate, so it takes no slot.
   * Read once per run; absent, or a failed read, drops nothing.
   */
  liveHolders?: () => Promise<LivePageHolder[]>;

  // Progress + soft-cancel seams (backlog drain only — the weekly checker passes
  // none, so behavior is byte-identical). `onProgress` reports at the same points
  // the tracer already marks; `shouldAbort` is polled at the top of each draft
  // iteration (and once right after clustering) — a true value breaks the draft
  // loop, keeping already-persisted proposals; `onAborted` fires once on that
  // break with the doc keys the cancel prevented from drafting (minus docs whose
  // cluster already produced a proposal, since clusters may share a doc).
  onProgress?: (p: GardenerProgress) => void;
  shouldAbort?: () => boolean;
  onAborted?: (skippedClusterDocKeys: string[]) => void;
  /**
   * Fires once per run with the AGGREGATE cluster-drop tally over ALL drop sites
   * (pre-resolve filter + pass-1 map skips + held targets + post-resolve size/cap gate) — the same
   * `dropTally` the per-run log line prints, not the span-scoped partials. Emitted
   * right after that log line, so it covers the completed-but-all-dropped case (a run
   * that clustered nothing draftable). The backlog drain persists it so the review
   * gate can render WHY a drain drafted nothing without consulting the logs. Not
   * emitted on the harvest-floor early return (docs < minClusterSize) — the renderer
   * falls back to the attempted-doc count there, which is honestly a size failure.
   * `keptClusters` is the post-gate survivor count (`resolved.length`) — it lets the
   * gate distinguish "nothing clustered" (0) from "clusters formed but every draft
   * failed" (>0 with `drafted === 0`), which the all-zeros tally alone can't.
   * `dropped` is the raw aggregate drop list (`allDropped`) — the weekly checker's
   * snapshot stores the UNtruncated evicted-topic tail from it (the tally's
   * `clusters_dropped_topics` string is capped ~500 chars for the trace; a 26-cluster
   * eviction would lose topics). The backlog drain's hook takes only the first two
   * args and ignores this (fewer-params assignability keeps its signature unchanged).
   */
  onTally?: (tally: ClusterDropTally, keptClusters: number, dropped: ClusterDropEntry[]) => void;
}

/** One progress report emitted by a run (drafts fields present only while drafting). */
export interface GardenerProgress {
  stage: "harvesting" | "clustering" | "resolving" | "drafting";
  draftsDone?: number;
  draftsTotal?: number;
  currentTopic?: string;
}

function sourceDocsFor(cluster: Cluster, byKey: Map<string, HarvestedDoc>): WikiProposalSourceDoc[] {
  const docs: WikiProposalSourceDoc[] = [];
  for (const key of cluster.docIds) {
    const d = byKey.get(key);
    if (d) docs.push({ collection: d.collection, docId: d.id, title: d.title, url: d.url });
  }
  return docs;
}

/**
 * Run one gardener pass. Returns the watcher alerts to surface (at most one),
 * or [] when nothing was drafted. Never throws for a single stage failure that
 * can be logged and skipped — but a hard harvest/cluster failure propagates so
 * the watcher runner records the error span.
 */
export async function runGardener(deps: GardenerDeps): Promise<WatcherAlert[]> {
  const { botName, tracer, now } = deps;
  const runStart = now();

  // --- Harvest ---
  tracer?.start("harvest");
  deps.onProgress?.({ stage: "harvesting" });
  const consumed = await deps.consumedDocIds();
  const docs = await harvestDocs(deps.collections, deps, {
    lookbackDays: deps.lookbackDays,
    consumed,
    now: runStart,
    botName,
  });
  tracer?.end("harvest", { docs: docs.length });

  if (docs.length < deps.minClusterSize) {
    log.info("Gardener: only {n} doc(s) harvested (< minClusterSize {min}) — nothing to cluster", {
      botName,
      n: docs.length,
      min: deps.minClusterSize,
    });
    return [];
  }

  const byKey = new Map(docs.map((d) => [d.key, d]));
  const validDocKeys = new Set(byKey.keys());

  // --- Cluster ---
  tracer?.start("cluster");
  deps.onProgress?.({ stage: "clustering" });
  // The wiki index is loaded BEFORE clustering (not just for target-resolve):
  // the cluster model must know which pages already exist so it labels an
  // already-covered topic with the canonical title verbatim — that exact match
  // is what flips target-resolve to UPDATE instead of creating a near-duplicate
  // sibling page ("AI-Assisted Coding Workflows" next to "AI Coding Workflows").
  const [interestProfile, liveKeys, rejectedKeys, recentlyRejectedKeys, index] = await Promise.all([
    deps.loadInterestProfile(),
    deps.liveTopicKeys(),
    deps.rejectedTopicKeys(),
    deps.recentlyRejectedTopicKeys(),
    deps.getWikiIndex(),
  ]);
  // The HINT sees ALL rejections (+ live) so the model reuses a prior topicKey
  // instead of coining a near-synonym; the SKIP set below only suppresses live +
  // RECENTLY-rejected topics, so an expired rejection is re-proposable.
  const rejectedHint = [...new Set([...rejectedKeys, ...liveKeys])];
  // Concept/entity pages only — the kinds the gardener drafts. Source pages
  // (hundreds of video/article titles) would bloat the prompt without ever
  // being a duplicate target.
  const existingPages = existingPageLines(index);
  const clusterPrompt = buildClusterPrompt(docs, {
    interestProfile,
    rejectedLabels: rejectedHint,
    existingPages,
  });
  const clusterRaw = await deps.callCluster(clusterPrompt);
  // Pre-resolve filter: strip hallucinated docIds, drop skip/duplicate. The size
  // floor + run cap moved to the POST-resolve gate below, so a single-doc cluster
  // labeled with an existing page's topic survives until resolve can flip it to an
  // update. `clusters` here is the filter survivor set — a superset of what drafts.
  const { kept: clusters, dropped: clusterDropped } = filterClusters(parseClusters(clusterRaw), {
    validDocKeys,
    skipTopicKeys: new Set([...liveKeys, ...recentlyRejectedKeys]),
  });
  // The `cluster` span now carries only the pre-resolve drops (skip / hallucinated
  // / duplicate); the size/cap drops land on the `resolve` span below. `clusters`
  // is the filter survivor count, not the final drafted count (draft span reports
  // that). Both span attrs come from summarizeClusterDrops on the site's own drops.
  const clusterTally = summarizeClusterDrops(clusterDropped);
  tracer?.end("cluster", { clusters: clusters.length, ...clusterTally });

  // --- Target-resolve (reuses the index loaded before clustering) ---
  tracer?.start("resolve");
  deps.onProgress?.({ stage: "resolving" });
  // Resolve every cluster, then reject any whose target is a reserved wiki-
  // infrastructure file (`entities/Claude.md`, log/index/CLAUDE — either extension)
  // BEFORE the map stage and the size/cap gate, so a doomed cluster never consumes a
  // cap slot or reaches the drafter. `resolvedAll` is mutated in place by the pass-1
  // map merge below, so it must be the mutable survivor array.
  const { kept: resolvedAll, dropped: reservedDropped } = partitionReservedTargets(
    clusters.map((c) => ({ cluster: c, target: resolveTarget(c, index) })),
  );
  if (reservedDropped.length > 0) {
    log.info("Gardener: dropped {n} cluster(s) targeting reserved wiki paths: {topics}", {
      botName,
      n: reservedDropped.length,
      topics: reservedDropped.map((d) => d.topicKey).join(", "),
    });
  }

  // --- Pass-1 doc→page map (deterministic rescue, before the size/cap gate) ---
  // Whether a doc gets clustered at all is pass-0's roll; a doc that squarely
  // belongs on an existing page shouldn't depend on it. A cheap Haiku call maps
  // each harvest-window doc onto AT MOST one existing concept/entity page, and the
  // merge folds each mapping into `resolvedAll` (as a synthesized 1-doc update, or
  // an append onto an update cluster already targeting that page) so it competes
  // in the gate below like any update. Skipped entirely when the wiki has no
  // concept/entity pages (no candidates ⇒ no call). Best-effort: a map-call error
  // degrades to "no mappings" and never aborts the run.
  let mapOutcome: MapMergeOutcome = { mapped: 0, synthesized: 0, appended: 0, deduped: 0, collision: 0 };
  let mapSkipDrops: ClusterDropEntry[] = [];
  let mapReservedDrops: ClusterDropEntry[] = [];
  const candidatePages = mappablePages(index);
  if (candidatePages.length > 0) {
    tracer?.start("map");
    try {
      const mapRaw = await deps.callDocPageMap(buildDocPageMapPrompt(docs, candidatePages));
      const mappings = parseDocPageMap(mapRaw);
      const merged = mergeDocPageMappings(resolvedAll, mappings, {
        pages: candidatePages,
        index,
        validDocKeys,
        // Same skip set as pass-0: live drafts + recently-rejected topics.
        skipTopicKeys: new Set([...liveKeys, ...recentlyRejectedKeys]),
        botName,
      });
      mapOutcome = merged.outcome;
      mapSkipDrops = merged.skipDrops;
      mapReservedDrops = merged.reservedDrops;
    } catch (err) {
      log.warn("Gardener doc→page map failed — proceeding without mappings: {error}", {
        botName,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    tracer?.end("map", {
      mapped: mapOutcome.mapped,
      synthesized: mapOutcome.synthesized,
      appended: mapOutcome.appended,
      deduped: mapOutcome.deduped,
      collision: mapOutcome.collision,
      skip_dropped: mapSkipDrops.length,
      reserved_dropped: mapReservedDrops.length,
    });
  }

  // Post-resolve size/cap gate: size floor applies to CREATE clusters only (updates
  // pass at ≥1 doc); the cap is shared across modes with one slot reserved for the
  // largest update. This is the fix — a doc referencing an existing page's topic now
  // becomes a kept update-mode cluster instead of dying at a pre-resolve size floor.
  // Held update targets leave HERE, before the cap: another live row holds the
  // page, so a second draft would race that row's CAS. Dropped before the gate so
  // a held update takes no cap slot, and tallied as `held` like any other drop.
  let holders: LivePageHolder[] = [];
  if (deps.liveHolders) {
    try {
      holders = await deps.liveHolders();
    } catch (err) {
      log.warn("Gardener: reading the live page holders failed — no target dedup this run: {error}", {
        botName,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  const unheld: typeof resolvedAll = [];
  const heldDropped: ClusterDropEntry[] = [];
  for (const r of resolvedAll) {
    const holder = r.target.mode === "update" ? heldBy(holders, r.target.targetPath) : undefined;
    if (!holder) {
      unheld.push(r);
      continue;
    }
    log.info("Gardener skipped topic {topic}: {path} is held by live proposal {id} ({holderTopic})", {
      botName,
      topic: r.cluster.topicKey,
      path: r.target.targetPath,
      id: holder.id,
      holderTopic: holder.topicKey,
    });
    heldDropped.push({
      topicKey: r.cluster.topicKey,
      kind: r.cluster.kind,
      size: r.cluster.docIds.length,
      reason: "held",
      docIds: [...r.cluster.docIds],
    });
  }

  const { kept: resolved, dropped: gateDropped } = gateResolvedClusters(unheld, {
    minClusterSize: deps.minClusterSize,
    maxProposalsPerRun: deps.maxProposalsPerRun,
  });
  // reserved-path (pass-0) + size/cap drops attach to the `resolve` span (the
  // `cluster` span already ended before resolve ran; pass-1 map reserved drops ride
  // the `map` span). creates/updates count the reserved-free resolved set, pre-gate.
  const resolveTally = summarizeClusterDrops([...reservedDropped, ...heldDropped, ...gateDropped]);
  tracer?.end("resolve", {
    creates: resolvedAll.filter((r) => r.target.mode === "create").length,
    updates: resolvedAll.filter((r) => r.target.mode === "update").length,
    ...resolveTally,
  });

  // Adjacent structured line for the pass-1 mapping outcome (independent of the
  // cluster-drop tally below — its synthesized clusters may have drafted).
  log.info(
    "Gardener doc→page map: {mapped} mapped → {synthesized} synthesized, {appended} appended, " +
      "{deduped} already-on-page, {collision} topicKey-collision, {skipped} skipped (live/recently-rejected)",
    {
      botName,
      mapped: mapOutcome.mapped,
      synthesized: mapOutcome.synthesized,
      appended: mapOutcome.appended,
      deduped: mapOutcome.deduped,
      collision: mapOutcome.collision,
      skipped: mapSkipDrops.length,
    },
  );

  // One structured per-run log line carries the FULL tally (all drop sites) — size
  // was the dominant zero-cluster cause in the live incident and must not fall off
  // the record even though its span attrs are now split across spans. The pass-1
  // map's own `skip` drops (a synthesized update whose topic is live/recently
  // rejected) join the aggregate so the run-level skip count stays complete.
  const allDropped = [...clusterDropped, ...reservedDropped, ...mapSkipDrops, ...mapReservedDrops, ...heldDropped, ...gateDropped];
  const dropTally = summarizeClusterDrops(allDropped);
  log.info(
    "Gardener cluster filter: {kept} kept, {dropped} dropped " +
      "(size {size}, skip {skip}, hallucinated {hallucinated}, duplicate {duplicate}, cap {cap}, reserved {reserved}, held {held}){topicsSuffix}",
    {
      botName,
      kept: resolved.length,
      dropped: allDropped.length,
      size: dropTally.clusters_dropped_size,
      skip: dropTally.clusters_dropped_skip,
      hallucinated: dropTally.clusters_dropped_hallucinated,
      duplicate: dropTally.clusters_dropped_duplicate,
      cap: dropTally.clusters_dropped_cap,
      reserved: dropTally.clusters_dropped_reserved,
      held: dropTally.clusters_dropped_held,
      topics: dropTally.clusters_dropped_topics,
      topicsSuffix: dropTally.clusters_dropped_topics ? ` — ${dropTally.clusters_dropped_topics}` : "",
    },
  );
  // Surface the aggregate tally to the backlog drain's journal (byte-identical for
  // the weekly path, which passes no hook). Emitted here — after the log line and
  // BEFORE the zero-cluster early return — so a completed-but-all-dropped run still
  // reports its drop reasons.
  deps.onTally?.(dropTally, resolved.length, allDropped);

  if (resolved.length === 0) {
    return [];
  }

  // Cancel checkpoint right after the post-resolve gate — a cancel during
  // harvest/clustering/resolve shouldn't wait for the first draft. The skipped set
  // is the union of every GATED cluster's docs (nothing drafted yet to subtract);
  // `draftsTotal = resolved.length` so the outcome records k/n, not 0/0. Reading the
  // gated set (not the pre-gate `clusters`) keeps the drain's exact-accounting: a
  // size-doomed singleton never re-enters the offered pool on cancel.
  if (deps.shouldAbort?.()) {
    deps.onProgress?.({ stage: "drafting", draftsDone: 0, draftsTotal: resolved.length });
    deps.onAborted?.([...new Set(resolved.flatMap((r) => r.cluster.docIds))]);
    log.info("Gardener run cancelled after 0/{n} drafts (before drafting)", {
      botName,
      n: resolved.length,
    });
    return [];
  }

  // --- Draft + persist (each proposal persisted as its draft completes) ---
  tracer?.start("draft");
  // Emit the total before the loop: a cancel that lands during the resolve await
  // aborts at iteration 0, before any per-iteration progress has carried
  // `draftsTotal` — without this the outcome would record 0/0.
  deps.onProgress?.({ stage: "drafting", draftsDone: 0, draftsTotal: resolved.length });
  const persisted: WikiProposal[] = [];
  // Docs whose cluster already produced a proposal — subtracted from the aborted
  // set so a doc a proposal already covers never returns to the queue on cancel.
  const draftedDocKeys = new Set<string>();
  for (let i = 0; i < resolved.length; i++) {
    const { cluster, target } = resolved[i]!;

    // Soft cancel: honor a cancel request at the top of each iteration. The
    // in-flight draft (if any) already finished; we keep every persisted proposal
    // and return the not-yet-drafted clusters' docs (minus already-drafted docs)
    // to the queue via `onAborted`, then fall through to the normal notify path.
    if (deps.shouldAbort?.()) {
      const skipped = new Set<string>();
      for (let j = i; j < resolved.length; j++) {
        for (const k of resolved[j]!.cluster.docIds) {
          if (!draftedDocKeys.has(k)) skipped.add(k);
        }
      }
      deps.onAborted?.([...skipped]);
      log.info("Gardener run cancelled after {k}/{n} drafts", {
        botName,
        k: persisted.length,
        n: resolved.length,
      });
      break;
    }

    deps.onProgress?.({
      stage: "drafting",
      draftsDone: persisted.length,
      draftsTotal: resolved.length,
      currentTopic: cluster.label,
    });

    // Cross-kind title match: the wiki's classification wins — re-kind the
    // cluster so the draft (prompt + shape-gate + proposal row) matches the
    // canonical page it updates.
    const effective = target.kind && target.kind !== cluster.kind
      ? { ...cluster, kind: target.kind }
      : cluster;
    if (effective !== cluster) {
      log.info("Gardener re-kinded cluster {topic} {from} → {to} to match existing page {path}", {
        botName,
        topic: cluster.topicKey,
        from: cluster.kind,
        to: effective.kind,
        path: target.existingRelPath,
      });
    }

    const clusterDocs = effective.docIds
      .map((k) => byKey.get(k))
      .filter((d): d is HarvestedDoc => !!d);

    let currentBody: string | null = null;
    let baseHash: string | null = null;
    if (target.mode === "update" && target.existingRelPath) {
      currentBody = await deps.readWikiFile(path.join(deps.wikiDir, target.existingRelPath));
      // Null check, not truthiness — an existing-but-empty page must still get a
      // baseHash, or apply would always report it stale.
      if (currentBody !== null) baseHash = sha256(currentBody);
    }

    // Content-dedup visibility: surface possibly-related existing pages so the
    // drafter folds into them. Best-effort — an absent seam or any error yields
    // no block and never aborts the draft.
    let related: { title: string; snippet: string }[] = [];
    if (deps.searchRelated) {
      const query = [effective.label, ...clusterDocs.slice(0, 3).map((d) => d.title)]
        .filter((s) => s && s.trim())
        .join(" ")
        .slice(0, 200);
      try {
        related = await deps.searchRelated(query);
      } catch (err) {
        log.warn("Gardener searchRelated failed for topic {topic}: {error}", {
          botName,
          topic: cluster.topicKey,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const prompt = buildDraftPrompt({
      cluster: effective,
      mode: target.mode,
      docs: clusterDocs,
      today: todayOslo(runStart),
      currentBody,
      related,
    });

    let draftText: string;
    try {
      draftText = normalizeDraftOutput(await deps.callDraft(prompt, deps.draftTimeoutMs));
    } catch (err) {
      log.error("Gardener draft failed for topic {topic}: {error}", {
        botName,
        topic: cluster.topicKey,
        error: err instanceof Error ? err.message : String(err),
      });
      continue;
    }

    const result = await finalizeDraft({
      draftText,
      botName,
      topicKey: cluster.topicKey,
      kind: effective.kind,
      domain: effective.domain,
      mode: target.mode,
      targetPath: target.targetPath,
      existingRelPath: target.existingRelPath,
      baseHash,
      wikiDir: deps.wikiDir,
      index,
      sourceDocs: sourceDocsFor(cluster, byKey),
      pendingCallout: true,
      rationale: cluster.rationale ?? null,
      related,
      persist: deps.insertProposal,
      log,
    });
    if (result.outcome === "refused") continue;
    if (result.outcome === "insert-failed") {
      log.error("Gardener failed to persist proposal for topic {topic}: {error}", {
        botName,
        topic: cluster.topicKey,
        error: result.error instanceof Error ? result.error.message : String(result.error),
      });
      continue;
    }
    const row = result.row;
    // The bookkeeping after the insert stays inside a catch, as it was before
    // finalizeDraft was extracted: a throwing progress hook (the backlog drain's)
    // logs and moves on to the next cluster instead of aborting the run.
    try {
      if (row) {
        persisted.push(row);
        for (const k of cluster.docIds) draftedDocKeys.add(k);
        deps.onProgress?.({
          stage: "drafting",
          draftsDone: persisted.length,
          draftsTotal: resolved.length,
          currentTopic: cluster.label,
        });
        log.info("Gardener persisted proposal {id} for topic {topic} ({mode})", {
          botName,
          id: row.id,
          topic: cluster.topicKey,
          mode: target.mode,
        });
      } else {
        log.info("Gardener proposal for topic {topic} skipped (live proposal already exists)", {
          botName,
          topic: cluster.topicKey,
        });
      }
    } catch (err) {
      log.error("Gardener failed to persist proposal for topic {topic}: {error}", {
        botName,
        topic: cluster.topicKey,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  tracer?.end("draft", { persisted: persisted.length });

  if (persisted.length === 0) return [];

  // Map cluster labels back onto persisted rows for the notification. Reads the
  // PRE-gate `resolvedAll` set (a superset of drafted topicKeys — resolve/map never
  // change a cluster's topicKey), so every persisted row resolves a label —
  // including the pass-1 synthesized update clusters, which are absent from the
  // pass-0 `clusters` set but present in `resolvedAll`.
  const labelByTopic = new Map(resolvedAll.map((r) => [r.cluster.topicKey, r.cluster.label]));
  const labels = persisted.map((p) => labelByTopic.get(p.topicKey) ?? p.topicKey);
  const ids = persisted.map((p) => p.id);

  // Per-run-unique alert id — the runner's lastNotifiedIds dedup runs
  // unconditionally, so a static id would silently drop every run after the first.
  return [
    {
      id: `wiki-gardener:${ids.join(",")}`,
      source: "wiki-gardener",
      summary: `${persisted.length} wiki draft(s) pending review — ${labels.join(", ")} — /wiki/gardener`,
      urgency: "low",
    },
  ];
}
