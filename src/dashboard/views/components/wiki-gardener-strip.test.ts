import { test, expect, describe } from "bun:test";
import {
  backlogStripModel,
  backlogSentenceHtml,
  backlogTailHtml,
  backlogGlossaryHtml,
  backlogControlHtml,
  backlogConfirmHtml,
  backlogProgressText,
  backlogProgressHtml,
  backlogOutcomeHtml,
  weeklyRunHtml,
  backlogBannerHtml,
  backlogStripHtml,
  backlogSourceDraftHtml,
  sourceDraftResultHtml,
  backlogInspectorHtml,
  draftAttemptHtml,
  backlogDocHref,
  filterBacklogDocs,
  initialInspectorState,
  type BacklogDoc,
  type BacklogInspectorState,
  type BacklogProgress,
  type BacklogWatcherInfo,
  type IngestBacklogResponse,
  type SourceBacklogResult,
  type WeeklyGardenerRun,
  backlogDeleteNotice,
  backlogDeleteFailure,
} from "./wiki-gardener-strip.ts";

/**
 * The strip's honest-numbers contract + control gating are pure, so they're
 * tested here without a DOM (the browser entrypoint touches `document` at module
 * load and can't be imported in tests).
 *
 * Key invariant: "offered in past runs" and the reset gate/label both use the
 * server-computed `offeredStillQueued` (queued ∩ offered), NOT the raw all-time
 * `offered` field and NOT a client-side `queued − remaining` derivation (which the
 * drain's age floor would inflate by counting merely-too-fresh docs as offered).
 */

function base(over: Partial<IngestBacklogResponse> = {}): IngestBacklogResponse {
  return {
    byCollection: [
      { collection: "youtube-summaries", source: "youtube", label: "YouTube", total: 380, ingested: 70, queued: 310 },
      { collection: "x-articles", source: "x-article", label: "X", total: 8, ingested: 1, queued: 7 },
      { collection: "anthropic-summaries", source: "anthropic", label: "Anthropic", total: 7, ingested: 0, queued: 7 },
      { collection: "tiktok-summaries", source: "tiktok", label: "TikTok", total: 5, ingested: 0, queued: 5 },
    ],
    total: 400,
    ingested: 71,
    queued: 329,
    wikiUrlCount: 100,
    generatedAt: 111,
    running: false,
    offered: 200, // all-time offered (includes since-consumed) — deliberately ≠ offeredStillQueued
    remaining: 260,
    offeredStillQueued: 69, // queued ∩ offered — the honest count (server-computed)
    fresh: 0,
    freshBySource: [],
    freshWindowDays: 14,
    minClusterSize: 3,
    watcherSeeded: true,
    batchSize: 40,
    maxProposals: 8,
    ...over,
  };
}

describe("backlog progress line (live drain)", () => {
  function prog(over: Partial<BacklogProgress> = {}): BacklogProgress {
    return {
      stage: "drafting",
      draftsDone: 3,
      draftsTotal: 6,
      currentTopic: "ai-agents",
      startedAt: Date.parse("2026-07-10T14:32:00"),
      cancelRequested: false,
      ...over,
    };
  }

  test("stage text maps each stage to friendly copy", () => {
    expect(backlogProgressText(prog({ stage: "assembling" }))).toBe("Selecting batch…");
    expect(backlogProgressText(prog({ stage: "harvesting" }))).toBe("Fetching docs…");
    expect(backlogProgressText(prog({ stage: "clustering" }))).toBe("Clustering…");
    expect(backlogProgressText(prog({ stage: "resolving" }))).toBe("Resolving targets…");
    expect(backlogProgressText(prog())).toBe("Drafting 3/6 — ai-agents");
    // No total yet (draft loop not reached, no topic) → plain "Drafting…".
    expect(backlogProgressText(prog({ draftsTotal: 0, currentTopic: undefined }))).toBe("Drafting…");
  });

  test("running with progress renders the progress line + a live Cancel button", () => {
    const m = backlogStripModel(base({ running: true, progress: prog() }), 0);
    expect(m.progress).not.toBeNull();
    const html = backlogControlHtml(m);
    expect(html).toContain("Drafting 3/6 — ai-agents");
    expect(html).toContain("started 14:32");
    expect(html).toContain("3 drafts ready below");
    expect(html).toContain('data-backlog-action="cancel-run"');
    expect(html).not.toContain("Running…"); // progress replaces the plain disabled button
  });

  test("cancel requested → button reads Cancelling… and is disabled", () => {
    const html = backlogProgressHtml(prog({ cancelRequested: true }));
    expect(html).toContain("Cancelling…");
    expect(html).toContain("disabled");
  });

  test("running WITHOUT progress (a weekly run holds the mutex) → plain disabled Running…", () => {
    const m = backlogStripModel(base({ running: true, progress: null }), 0);
    expect(m.progress).toBeNull();
    const html = backlogControlHtml(m);
    expect(html).toContain("Running…");
    expect(html).not.toContain("data-backlog-action"); // not cancellable
  });

  test("currentTopic is HTML-escaped in the progress line", () => {
    const html = backlogProgressHtml(prog({ currentTopic: "<b>x</b>" }));
    expect(html).not.toContain("<b>x</b>");
    expect(html).toContain("&lt;b&gt;");
  });
});

describe("weeklyRunHtml — weekly-run render branch (PR 2, watcher-path parity)", () => {
  const tally = (over: Partial<import("./wiki-gardener-strip.ts").BacklogDropTally> = {}) => ({
    clusters_dropped: 0,
    clusters_dropped_size: 0,
    clusters_dropped_skip: 0,
    clusters_dropped_hallucinated: 0,
    clusters_dropped_duplicate: 0,
    clusters_dropped_cap: 0,
    clusters_dropped_reserved: 0,
    clusters_dropped_topics: "",
    ...over,
  });
  const run = (over: Partial<WeeklyGardenerRun> = {}): WeeklyGardenerRun => ({
    finishedAt: 1,
    clustersFound: 0,
    kept: 0,
    dropped: 0,
    dropTally: tally(),
    evictedTopics: [],
    ...over,
  });

  test("null/undefined → empty string", () => {
    expect(weeklyRunHtml(null)).toBe("");
    expect(weeklyRunHtml(undefined)).toBe("");
  });

  test("the cap-eviction incident → '26 clusters found, 3 kept (cap) — 23 dropped'", () => {
    const html = weeklyRunHtml(
      run({
        clustersFound: 26,
        kept: 3,
        dropped: 23,
        dropTally: tally({ clusters_dropped: 23, clusters_dropped_cap: 23 }),
      }),
    );
    expect(html).toContain("last weekly run: 26 clusters found, 3 kept (cap) — 23 dropped");
    expect(html).toContain("bk-run-note");
  });

  test("dominant reason names the largest bucket (size beats cap here)", () => {
    const html = weeklyRunHtml(
      run({
        clustersFound: 10,
        kept: 2,
        dropped: 8,
        dropTally: tally({ clusters_dropped: 8, clusters_dropped_size: 6, clusters_dropped_cap: 2 }),
      }),
    );
    expect(html).toContain("2 kept (cluster size) — 8 dropped");
  });

  test("no clusters found → honest 'no clusters found'", () => {
    expect(weeklyRunHtml(run({ clustersFound: 0, kept: 0, dropped: 0 }))).toContain(
      "last weekly run: no clusters found",
    );
  });

  test("all kept → 'all N kept', no qualifier", () => {
    const html = weeklyRunHtml(run({ clustersFound: 4, kept: 4, dropped: 0 }));
    expect(html).toContain("last weekly run: 4 clusters found, all 4 kept");
    expect(html).not.toContain("(");
  });

  test("singular cluster phrasing", () => {
    expect(weeklyRunHtml(run({ clustersFound: 1, kept: 1, dropped: 0 }))).toContain("1 cluster found");
  });

  test("full evicted-topic list rides in a lossless title tooltip", () => {
    const html = weeklyRunHtml(
      run({
        clustersFound: 3,
        kept: 1,
        dropped: 2,
        dropTally: tally({ clusters_dropped: 2, clusters_dropped_cap: 2 }),
        evictedTopics: [
          { topicKey: "rag-eval", reason: "cap", size: 4 },
          { topicKey: "agents-memory", reason: "cap", size: 3 },
        ],
      }),
    );
    expect(html).toContain('title="rag-eval (cap, n:4), agents-memory (cap, n:3)"');
  });

  test("hostile topicKey is escaped in both the tooltip and the line", () => {
    const html = weeklyRunHtml(
      run({
        clustersFound: 2,
        kept: 1,
        dropped: 1,
        dropTally: tally({ clusters_dropped: 1, clusters_dropped_cap: 1 }),
        evictedTopics: [{ topicKey: '<script>alert(1)</script>" onmouseover="x', reason: "cap", size: 2 }],
      }),
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('" onmouseover="');
    expect(html).toContain("&lt;script&gt;");
  });

  test("no dominant bucket (dropped>0 but tally all zero) → no qualifier, no crash", () => {
    const html = weeklyRunHtml(run({ clustersFound: 5, kept: 3, dropped: 2, dropTally: tally() }));
    expect(html).toContain("3 kept — 2 dropped");
  });
});

describe("backlog inspector — panel render + filters", () => {
  const docs: BacklogDoc[] = [
    { collection: "youtube-summaries", id: "2026-07-16-a.md", label: "2026-07-16-a", bucket: "fresh", date: "2026-07-16", url: "https://youtu.be/a" },
    { collection: "youtube-summaries", id: "2026-06-01-b.md", label: "2026-06-01-b", bucket: "drainable", date: "2026-06-01" },
    { collection: "x-articles", id: "2026-05-01-c.md", label: "2026-05-01-c", bucket: "offered", date: "2026-05-01" },
  ];
  const sources = [
    { collection: "youtube-summaries", label: "YouTube" },
    { collection: "x-articles", label: "X" },
  ];
  const open = (over: Partial<BacklogInspectorState> = {}): BacklogInspectorState => ({
    ...initialInspectorState(),
    open: true,
    docs,
    ...over,
  });

  test("hostile doc fields are escaped, never injected", () => {
    const nasty: BacklogDoc[] = [
      {
        collection: "c",
        id: '<script>alert(1)</script>',
        label: '"><img src=x onerror=alert(1)>',
        bucket: "fresh",
        url: "javascript:alert(1)",
      },
    ];
    const html = backlogInspectorHtml(open({ docs: nasty }), sources);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img src=x");
    // A non-http(s) url is never linkified (esc() alone wouldn't neutralize it).
    expect(html).not.toContain("javascript:alert(1)");
  });
});

describe("backlogDocHref — the reader deep link always encodes the id", () => {
  test("a '#'-bearing id survives (naive interpolation would truncate the URL)", () => {
    const href = backlogDocHref("youtube-summaries", "notes/C# vs Kotlin.md");
    expect(href).toBe("/search/document/youtube-summaries/notes%2FC%23%20vs%20Kotlin.md");
    expect(href).not.toContain("#");
  });

  test("slashes, spaces and non-ASCII are encoded", () => {
    expect(backlogDocHref("x-articles", "a/b c/æøå.md")).toBe(
      "/search/document/x-articles/a%2Fb%20c%2F%C3%A6%C3%B8%C3%A5.md",
    );
  });
});

/**
 * PR 2 prune verbs — the render side. The dismissed bucket is a fourth, human-driven
 * bucket that the actionable counts never include; the panel gains per-row
 * dismiss/un-dismiss/delete affordances, a bulk dismiss over the FILTERED set, and a
 * "removing…" row state for an in-flight delete.
 */
describe("prune verbs — dismissed bucket + inspector actions (PR 2)", () => {
  const pruneDocs: BacklogDoc[] = [
    { collection: "youtube-summaries", id: "a.md", label: "a", bucket: "drainable" },
    { collection: "youtube-summaries", id: "b.md", label: "b", bucket: "dismissed" },
    { collection: "x-articles", id: "c.md", label: "c", bucket: "fresh" },
  ];
  const sources = [
    { collection: "youtube-summaries", label: "YouTube" },
    { collection: "x-articles", label: "X" },
  ];
  const openPanel = (over: Partial<BacklogInspectorState> = {}): BacklogInspectorState => ({
    ...initialInspectorState(),
    open: true,
    docs: pruneDocs,
    ...over,
  });

  test("a refused delete shows the route's `warning` and re-lists the gate when its cleanup removed drafts", () => {
    const warning = "muninn could not remove the wiki drafts written from this document — reject them on /wiki/gardener.";
    const withWarning = backlogDeleteFailure(404, { error: "that doc is not in that collection", warning });
    expect(withWarning.notice).toEqual({ text: `that doc is not in that collection. ${warning}`, kind: "err" });
    expect(withWarning.relist).toBe(false);
    // The source-gone 404 removed a draft: its card is now a 404 behind Approve.
    const removed = backlogDeleteFailure(404, {
      error: "that doc is not in that collection; removed 1 unapplied draft written from it",
      proposals: { deleted: [{ id: "p1" }] },
    });
    expect(removed.relist).toBe(true);
    expect(removed.notice.text).toBe("that doc is not in that collection; removed 1 unapplied draft written from it");
    // Nothing removed, or no body: no re-list, and the status stands in for the error.
    expect(backlogDeleteFailure(404, { error: "x", proposals: { deleted: [] } }).relist).toBe(false);
    expect(backlogDeleteFailure(502, {})).toEqual({ notice: { text: "delete failed (502)", kind: "err" }, relist: false });
  });

  test("a delete's `warning` becomes a warn notice that a reindex caveat cannot replace", () => {
    const warning = "Deleted from huginn, but muninn could not finish its own bookkeeping (failed: source proposals delete).";
    expect(backlogDeleteNotice(warning, [])).toEqual({ text: warning, kind: "warn" });
    const both = backlogDeleteNotice(warning, ["a reindex was already running for wiki"]);
    expect(both?.kind).toBe("warn");
    expect(both?.text.startsWith(warning)).toBe(true);
    expect(both?.text).toContain("a reindex was already running for wiki");
    // Without a warning: the caveat note as before, and nothing on a clean delete.
    expect(backlogDeleteNotice(undefined, ["x"])).toEqual({
      text: "deleted — but x, so the doc may still be listed until the next index run",
      kind: "info",
    });
    expect(backlogDeleteNotice(undefined, [])).toBeNull();
    expect(backlogDeleteNotice("", [])).toBeNull();
    // Rendered in the warning palette, not the error or info one.
    const html = backlogInspectorHtml(openPanel({ notice: { text: warning, kind: "warn" } }), sources, {
      pruneEnabled: true,
    });
    expect(html).toContain("bk-inspector-notice bk-warn");
    expect(html).not.toContain("bk-inspector-notice bk-info");
    expect(html).toContain("source proposals delete");
  });
});

describe("draftAttemptHtml — why a queued doc has no wiki page", () => {
  const skipped = {
    outcome: "skipped" as const,
    degraded: false,
    reason: 'drafter judged the existing page "Graph Engineering" already covers this doc',
    title: "Graph Engineering for Multi-Agentic Systems",
    collidingPath: "concepts/Graph Engineering for Multi-Agentic Systems.md",
    trigger: "capture" as const,
    at: Date.UTC(2026, 6, 31, 14, 26),
  };

  test("reason text is escaped — it carries model output and a page title", () => {
    const html = draftAttemptHtml({ ...skipped, reason: '<img src=x onerror="alert(1)">' }, "jarvis");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
});

describe("held update targets in the run notes (fix round 1, finding 1)", () => {
  const tally = (over: Partial<import("./wiki-gardener-strip.ts").BacklogDropTally> = {}) => ({
    clusters_dropped: 0,
    clusters_dropped_size: 0,
    clusters_dropped_skip: 0,
    clusters_dropped_hallucinated: 0,
    clusters_dropped_duplicate: 0,
    clusters_dropped_cap: 0,
    clusters_dropped_reserved: 0,
    clusters_dropped_topics: "",
    ...over,
  });

  test("an all-held drain names the hold, not a draft failure or a size floor", () => {
    const html = backlogOutcomeHtml({
      finishedAt: 1, offered: 2, drafted: 0, attemptedDocs: 3, minClusterSize: 3, keptClusters: 0,
      dropTally: tally({ clusters_dropped: 1, clusters_dropped_held: 1 }),
    });
    expect(html).toContain("1 held by a live proposal on its page");
    expect(html).not.toContain("no drafts survived");
    expect(html).not.toContain("below cluster size");
  });

  test("a weekly run dominated by held drops says so", () => {
    const html = weeklyRunHtml({
      finishedAt: 1, clustersFound: 3, kept: 1, dropped: 2,
      dropTally: tally({ clusters_dropped: 2, clusters_dropped_held: 2 }),
      evictedTopics: [],
    });
    expect(html).toContain("1 kept (held by a live proposal)");
  });
});
