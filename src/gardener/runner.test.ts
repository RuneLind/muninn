import { test, expect, describe } from "bun:test";
import { runGardener, type GardenerDeps, type GardenerProgress } from "./runner.ts";
import type { ClusterDropTally } from "./cluster.ts";
import { requestBacklogCancel, startBacklogRun, type LastBacklogRun } from "./backlog.ts";
import { backlogOutcomeHtml } from "../dashboard/views/components/wiki-gardener-strip.ts";
import type { WikiProposal, InsertWikiProposalParams } from "../db/wiki-proposals.ts";
import type { ListedDoc, RawFetchedDoc } from "./types.ts";
import type { WikiIndex, WikiPageMeta } from "../wiki/store.ts";

const WIKI = "/tmp/wiki-root";
const NOW = Date.parse("2026-07-08T12:00:00Z");

const IDS = ["2026-07-07_a.md", "2026-07-07_b.md", "2026-07-07_c.md"];
const KEYS = IDS.map((id) => `youtube-summaries/${id}`);

function validDraft(): string {
  return `---\ntype: concept\ntitle: Context Compaction\naliases: []\ncreated: 2026-07-08\nupdated: 2026-07-08\ntags: []\nsources: []\n---\n\n# Context Compaction\n\nLead.\n\n## See also\n- [[X]]`;
}

function makeDeps(overrides: Partial<GardenerDeps> = {}): { deps: GardenerDeps; inserted: InsertWikiProposalParams[] } {
  const inserted: InsertWikiProposalParams[] = [];
  let seq = 0;
  const listed: ListedDoc[] = IDS.map((id) => ({ id }));
  const bodies: Record<string, RawFetchedDoc> = Object.fromEntries(
    IDS.map((id) => [id, { text: `# Doc ${id}\n\nAbout context compaction.`, metadata: { url: `https://${id}` } }]),
  );

  const deps: GardenerDeps = {
    botName: "jarvis",
    wikiDir: WIKI,
    collections: ["youtube-summaries"],
    minClusterSize: 3,
    lookbackDays: 14,
    maxProposalsPerRun: 3,
    draftTimeoutMs: 1000,
    now: () => NOW,
    listDocs: async () => listed,
    fetchDoc: async (_c, id) => bodies[id] ?? null,
    callCluster: async () =>
      JSON.stringify([
        { topicKey: "context-compaction", kind: "concept", domain: "ai", label: "Context Compaction", docIds: KEYS, rationale: "clusters" },
      ]),
    // Pass-1 map defaults to "nothing maps" so existing cases are unaffected.
    callDocPageMap: async () => "[]",
    loadInterestProfile: async () => null,
    getWikiIndex: async () => null,
    callDraft: async () => validDraft(),
    readWikiFile: async () => null,
    liveTopicKeys: async () => [],
    rejectedTopicKeys: async () => [],
    recentlyRejectedTopicKeys: async () => [],
    consumedDocIds: async () => new Set(),
    insertProposal: async (params) => {
      inserted.push(params);
      seq += 1;
      const row: WikiProposal = {
        id: String(seq),
        botName: params.botName,
        wikiName: params.wikiName ?? null,
        topicKey: params.topicKey,
        groupKey: params.groupKey ?? null,
        lintMeta: null,
        kind: params.kind,
        mode: params.mode,
        targetPath: params.targetPath,
        baseHash: params.baseHash ?? null,
        draft: params.draft,
        sourceDocs: params.sourceDocs,
        rationale: params.rationale ?? null,
        containedLinks: params.containedLinks ?? null,
        relatedPages: params.relatedPages ?? null,
        status: "draft",
        createdAt: NOW,
        resolvedAt: null,
      };
      return row;
    },
    ...overrides,
  };
  return { deps, inserted };
}

describe("runGardener", () => {
  test("drafts, persists, and returns one alert naming the topic", async () => {
    const { deps, inserted } = makeDeps();
    const alerts = await runGardener(deps);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.mode).toBe("create");
    expect(inserted[0]!.targetPath).toBe("concepts/Context Compaction.md");
    expect(inserted[0]!.sourceDocs).toHaveLength(3);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.summary).toContain("Context Compaction");
    expect(alerts[0]!.id).toBe("wiki-gardener:1");
  });

  test("all-http source urls → no pending-ingestion callout (byte-identical draft)", async () => {
    const { deps, inserted } = makeDeps();
    await runGardener(deps);
    expect(inserted).toHaveLength(1);
    // Common case: every doc has a real https URL → the draft is unchanged.
    expect(inserted[0]!.draft).not.toContain("Source pending ingestion");
    expect(inserted[0]!.draft).toBe(validDraft());
  });

  test("file:// source url is filtered from sources and gets a pending-ingestion callout", async () => {
    const bodies: Record<string, RawFetchedDoc> = {
      [IDS[0]!]: {
        text: "# Doc a\n\nAbout context compaction.",
        metadata: { url: "file:///Users/rune/source/private/huginn/data/sources/a.md" },
      },
      [IDS[1]!]: { text: "# Doc b\n\nAbout context compaction.", metadata: { url: `https://${IDS[1]}` } },
      [IDS[2]!]: { text: "# Doc c\n\nAbout context compaction.", metadata: { url: `https://${IDS[2]}` } },
    };
    const { deps, inserted } = makeDeps({ fetchDoc: async (_c, id) => bodies[id] ?? null });
    await runGardener(deps);
    expect(inserted).toHaveLength(1);

    // The raw file:// url survives in source_docs (provenance) …
    const fileDoc = inserted[0]!.sourceDocs.find((d) => d.url.startsWith("file://"));
    expect(fileDoc).toBeDefined();

    // … but never leaks into the rendered draft body, and a single callout lists it.
    const draft = inserted[0]!.draft;
    expect(draft).not.toContain("file://");
    expect(draft.match(/> \[!note\] Source pending ingestion/g)).toHaveLength(1);
    expect(draft).toContain(`> \`youtube-summaries/${IDS[0]}\` has no public URL yet.`);
  });

  test("alert id is per-run-unique so repeat runs deliver", async () => {
    const a = await runGardener(makeDeps().deps);
    const b = await runGardener(makeDeps().deps);
    // Both persist proposal id "1" (independent fakes), but a real run's ids differ
    // per run; the id shape embeds them so the runner's dedup never drops run 2.
    expect(a[0]!.id).toBe("wiki-gardener:1");
    // Simulate a second run whose proposal got a different id.
    let seq = 41;
    const c = await runGardener(
      makeDeps({
        insertProposal: async (params) => ({
          id: String((seq += 1)),
          botName: params.botName, wikiName: params.wikiName ?? null, topicKey: params.topicKey,
          groupKey: params.groupKey ?? null,
          lintMeta: null, kind: params.kind, mode: params.mode,
          targetPath: params.targetPath, baseHash: params.baseHash ?? null, draft: params.draft,
          sourceDocs: params.sourceDocs, rationale: params.rationale ?? null,
          containedLinks: params.containedLinks ?? null, relatedPages: params.relatedPages ?? null, status: "draft",
          createdAt: NOW, resolvedAt: null,
        }),
      }).deps,
    );
    expect(c[0]!.id).toBe("wiki-gardener:42");
    expect(c[0]!.id).not.toBe(a[0]!.id);
    expect(b).toHaveLength(1);
  });

  test("searchRelated hits are inlined into the draft prompt", async () => {
    let captured = "";
    const { deps } = makeDeps({
      callDraft: async (prompt) => {
        captured = prompt;
        return validDraft();
      },
      searchRelated: async () => [{ title: "Sibling Page", snippet: "already covers this" }],
    });
    await runGardener(deps);
    expect(captured).toContain("POSSIBLY-RELATED EXISTING PAGES");
    expect(captured).toContain("### Sibling Page");
    // One token per call, shared by every marker of that prompt.
    const tokens = (p: string) => [...new Set([...p.matchAll(/^--- (?:BEGIN|END) .* (\S*) ---$/gm)].map((m) => m[1]))];
    const first = tokens(captured);
    await runGardener(makeDeps({ callDraft: async (prompt) => ((captured = prompt), validDraft()) }).deps);
    expect(first).toEqual([expect.stringMatching(/^[0-9a-f]{8}$/)]);
    expect(tokens(captured)).not.toEqual(first);
  });

  test("absent searchRelated seam → no POSSIBLY-RELATED block (silent no-op)", async () => {
    let captured = "";
    const { deps } = makeDeps({
      callDraft: async (prompt) => {
        captured = prompt;
        return validDraft();
      },
      // no searchRelated
    });
    await runGardener(deps);
    expect(captured).not.toContain("BEGIN POSSIBLY-RELATED EXISTING PAGES");
  });

  test("searchRelated error degrades to no block, never aborts the draft", async () => {
    let captured = "";
    const { deps, inserted } = makeDeps({
      callDraft: async (prompt) => {
        captured = prompt;
        return validDraft();
      },
      searchRelated: async () => {
        throw new Error("huginn down");
      },
    });
    const alerts = await runGardener(deps);
    expect(captured).not.toContain("BEGIN POSSIBLY-RELATED EXISTING PAGES");
    expect(inserted).toHaveLength(1); // draft still persisted
    expect(alerts).toHaveLength(1);
  });

  test("searchRelated hits are persisted as related_pages, titles resolved to relPaths", async () => {
    const sibling: WikiPageMeta = {
      name: "Sibling Page",
      title: "Sibling Page",
      type: "concept",
      domain: "ai",
      tags: [],
      aliases: [],
      relPath: "concepts/Sibling Page.md",
    };
    const index: WikiIndex = {
      pages: [sibling],
      outgoing: new Map(),
      backlinks: new Map(),
      resolve: (t) => (t.toLowerCase() === "sibling page" ? sibling : undefined),
      resolveRelPath: () => undefined,
      scannedAt: NOW,
      root: WIKI,
    };
    const { deps, inserted } = makeDeps({
      getWikiIndex: async () => index,
      searchRelated: async () => [
        { title: "Sibling Page", snippet: "resolves" },
        { title: "Unknown Page", snippet: "does not resolve" },
      ],
    });
    await runGardener(deps);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.relatedPages).toEqual([
      { title: "Sibling Page", relPath: "concepts/Sibling Page.md" },
      { title: "Unknown Page" },
    ]);
  });

  test("unresolved [[source page]] in frontmatter is replaced with source URLs at persist time", async () => {
    const draftWithPhantom =
      `---\ntype: concept\ntitle: Context Compaction\naliases: []\ncreated: 2026-07-08\nupdated: 2026-07-08\ntags: []\nsources: [[[Phantom Source]]]\n---\n\n# Context Compaction\n\nLead.\n\n## See also\n- [[X]]`;
    const { deps, inserted } = makeDeps({ callDraft: async () => draftWithPhantom });
    await runGardener(deps);
    expect(inserted).toHaveLength(1);
    // The phantom wikilink is gone; the cluster's real source_docs URLs are in.
    expect(inserted[0]!.draft).not.toContain("[[Phantom Source]]");
    expect(inserted[0]!.draft).toContain("https://2026-07-07_a.md");
  });

  test("unresolvable body [[wikilink]] is de-linked at persist time; contained_links persisted", async () => {
    // validDraft()'s body has `[[X]]` in the See-also section. With a real index
    // where X doesn't resolve, the persist-time guard de-links it to plain text.
    const index: WikiIndex = {
      pages: [],
      outgoing: new Map(),
      backlinks: new Map(),
      resolve: () => undefined, // nothing resolves ⇒ [[X]] is a phantom
      resolveRelPath: () => undefined,
      scannedAt: NOW,
      root: WIKI,
    };
    const { deps, inserted } = makeDeps({ getWikiIndex: async () => index });
    await runGardener(deps);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.draft).not.toContain("[[X]]");
    expect(inserted[0]!.draft).toContain("**X**");
    expect(inserted[0]!.containedLinks).toEqual({ delinked: ["X"] });
  });

  test("null wiki index → body-link containment skipped (link left intact, no report)", async () => {
    // The default makeDeps has getWikiIndex → null: containment must not run (an
    // index outage must not de-link a whole draft), so [[X]] survives verbatim.
    const { deps, inserted } = makeDeps();
    await runGardener(deps);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.draft).toContain("[[X]]");
    expect(inserted[0]!.containedLinks ?? null).toBeNull();
  });

  test("drops a draft that fails the shape gate — no proposal, no alert", async () => {
    const { deps, inserted } = makeDeps({ callDraft: async () => "no frontmatter here" });
    const alerts = await runGardener(deps);
    expect(inserted).toHaveLength(0);
    expect(alerts).toEqual([]);
  });

  test("returns [] when too few docs to cluster", async () => {
    const { deps, inserted } = makeDeps({ listDocs: async () => [{ id: IDS[0]! }] });
    const alerts = await runGardener(deps);
    expect(inserted).toHaveLength(0);
    expect(alerts).toEqual([]);
  });

  test("skips clusters whose topic was RECENTLY rejected (within the TTL window)", async () => {
    // A fresh rejection is in both the all-rejections set and the recent set, so
    // the cluster is skipped — nothing drafted.
    const { deps, inserted } = makeDeps({
      rejectedTopicKeys: async () => ["context-compaction"],
      recentlyRejectedTopicKeys: async () => ["context-compaction"],
    });
    const alerts = await runGardener(deps);
    expect(inserted).toHaveLength(0);
    expect(alerts).toEqual([]);
  });

  test("an EXPIRED rejection reaches the cluster-prompt hint but NOT the skip set (re-proposable)", async () => {
    // The topic was rejected long ago (in the all-rejections set that feeds the
    // hint) but is OUTSIDE the TTL window (absent from the recent skip set). It
    // must be re-proposable: the draft is inserted, AND the expired label still
    // appears in the cluster prompt so the model reuses the topicKey rather than
    // coining a near-synonym.
    let clusterPrompt = "";
    const { deps, inserted } = makeDeps({
      rejectedTopicKeys: async () => ["context-compaction"],
      recentlyRejectedTopicKeys: async () => [],
      callCluster: async (prompt) => {
        clusterPrompt = prompt;
        return JSON.stringify([
          { topicKey: "context-compaction", kind: "concept", domain: "ai", label: "Context Compaction", docIds: KEYS, rationale: "clusters" },
        ]);
      },
    });
    const alerts = await runGardener(deps);
    // Hint saw the expired rejection…
    expect(clusterPrompt).toContain("context-compaction");
    // …but the skip set did not, so the topic was re-proposed.
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.topicKey).toBe("context-compaction");
    expect(alerts).toHaveLength(1);
  });

  test("existing concept/entity titles reach the cluster prompt; exact title match becomes an update", async () => {
    const page = (over: Partial<WikiPageMeta>): WikiPageMeta => ({
      name: "x", title: "X", type: "concept", domain: "ai", tags: [], aliases: [], relPath: "concepts/x.md",
      ...over,
    });
    const index: WikiIndex = {
      pages: [
        page({ name: "Context Compaction", title: "Context Compaction", aliases: ["Compaction"], relPath: "concepts/Context Compaction.md" }),
        page({ name: "Some Video", title: "Some Video Title", type: "source", relPath: "sources/Some Video.md" }),
      ],
      outgoing: new Map(),
      backlinks: new Map(),
      resolve: () => undefined,
      resolveRelPath: () => undefined,
      scannedAt: NOW,
      root: WIKI,
    };
    let clusterPrompt = "";
    const { deps, inserted } = makeDeps({
      getWikiIndex: async () => index,
      callCluster: async (prompt) => {
        clusterPrompt = prompt;
        // The model labels the cluster with the existing page's exact title.
        return JSON.stringify([
          { topicKey: "context-compaction", kind: "concept", domain: "ai", label: "Context Compaction", docIds: KEYS, rationale: "clusters" },
        ]);
      },
      readWikiFile: async () => "# Context Compaction\n\nExisting body.",
    });
    await runGardener(deps);

    // Concept titles (with aliases) are inlined; source-page titles are not.
    expect(clusterPrompt).toContain("Context Compaction (aliases: Compaction)");
    expect(clusterPrompt).not.toContain("Some Video Title");
    // The exact-title label resolves to an UPDATE of the canonical page.
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.mode).toBe("update");
    expect(inserted[0]!.targetPath).toBe("concepts/Context Compaction.md");
    expect(inserted[0]!.baseHash).toBeTruthy();
  });

  test("a cluster resolving onto the reserved entities/Claude.md is dropped as reserved-path", async () => {
    const index: WikiIndex = {
      pages: [
        {
          name: "Claude", title: "Claude", type: "entity", domain: "ai",
          tags: [], aliases: [], relPath: "entities/Claude.md",
        },
      ],
      outgoing: new Map(),
      backlinks: new Map(),
      resolve: () => undefined,
      resolveRelPath: () => undefined,
      scannedAt: NOW,
      root: WIKI,
    };
    const tallies: ClusterDropTally[] = [];
    const { deps, inserted } = makeDeps({
      getWikiIndex: async () => index,
      // The model labels the cluster with the existing Claude entity page's title →
      // resolveTarget maps it to an UPDATE of entities/Claude.md, a reserved path.
      callCluster: async () =>
        JSON.stringify([
          { topicKey: "claude", kind: "entity", domain: "ai", label: "Claude", docIds: KEYS, rationale: "clusters" },
        ]),
      readWikiFile: async () => "# Claude\n\nExisting hand-maintained body.",
      onTally: (t) => tallies.push(t),
    });
    const alerts = await runGardener(deps);

    // The doomed cluster never reaches the drafter/persist — no proposal written.
    expect(inserted).toHaveLength(0);
    expect(alerts).toHaveLength(0);
    // The drop flows into the aggregate tally the runner feeds onTally.
    expect(tallies).toHaveLength(1);
    expect(tallies[0]!.clusters_dropped_reserved).toBe(1);
    expect(tallies[0]!.clusters_dropped).toBe(1);
  });

  test("cross-kind title match re-kinds the cluster and updates the canonical page", async () => {
    const index: WikiIndex = {
      pages: [
        {
          name: "Context Compaction", title: "Context Compaction", type: "concept", domain: "ai",
          tags: [], aliases: [], relPath: "concepts/Context Compaction.md",
        },
      ],
      outgoing: new Map(),
      backlinks: new Map(),
      resolve: () => undefined,
      resolveRelPath: () => undefined,
      scannedAt: NOW,
      root: WIKI,
    };
    let draftPrompt = "";
    const { deps, inserted } = makeDeps({
      getWikiIndex: async () => index,
      // The model classifies the cluster as an ENTITY, but the wiki's page is a concept.
      callCluster: async () =>
        JSON.stringify([
          { topicKey: "context-compaction", kind: "entity", domain: "ai", label: "Context Compaction", docIds: KEYS, rationale: "clusters" },
        ]),
      callDraft: async (prompt) => {
        draftPrompt = prompt;
        return validDraft(); // type: concept — matches the ADOPTED kind
      },
      readWikiFile: async () => "# Context Compaction\n\nExisting body.",
    });
    await runGardener(deps);

    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.mode).toBe("update");
    expect(inserted[0]!.kind).toBe("concept");
    expect(inserted[0]!.targetPath).toBe("concepts/Context Compaction.md");
    // The draft prompt asked for the page's kind, not the model's guess.
    expect(draftPrompt).toContain(`The page's "type:" MUST be "concept"`);
  });

  test("a create draft hijacking another page's alias is persisted with that alias stripped", async () => {
    const index: WikiIndex = {
      pages: [
        {
          name: "Context Engineering", title: "Context Engineering", type: "concept", domain: "ai",
          tags: [], aliases: [], relPath: "concepts/Context Engineering.md",
        },
      ],
      outgoing: new Map(),
      backlinks: new Map(),
      resolve: () => undefined,
      resolveRelPath: () => undefined,
      scannedAt: NOW,
      root: WIKI,
    };
    const hijackingDraft = validDraft().replace(
      "aliases: []",
      "aliases: [Context Engineering, Compaction Tricks]",
    );
    const { deps, inserted } = makeDeps({
      getWikiIndex: async () => index,
      callDraft: async () => hijackingDraft,
    });
    await runGardener(deps);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.draft).toContain("aliases: [Compaction Tricks]");
    expect(inserted[0]!.draft).not.toContain("Context Engineering,");
  });
});

// ── Progress + soft-cancel seams (backlog drain) ─────────────────────────────

/**
 * A 2-cluster fixture (each cluster 3 docs). Both drafts share the same valid
 * body — enough to exercise the draft loop twice for the progress/cancel seams.
 */
function makeTwoClusterDeps(overrides: Partial<GardenerDeps> = {}): {
  deps: GardenerDeps;
  inserted: InsertWikiProposalParams[];
  c1Keys: string[];
  c2Keys: string[];
} {
  const inserted: InsertWikiProposalParams[] = [];
  let seq = 0;
  const ids = ["a", "b", "c", "d", "e", "f"].map((x) => `2026-07-07_${x}.md`);
  const keys = ids.map((id) => `youtube-summaries/${id}`);
  const c1Keys = keys.slice(0, 3);
  const c2Keys = keys.slice(3, 6);
  const bodies: Record<string, RawFetchedDoc> = Object.fromEntries(
    ids.map((id) => [id, { text: `# Doc ${id}\n\nAbout context compaction.`, metadata: { url: `https://${id}` } }]),
  );

  const deps: GardenerDeps = {
    botName: "jarvis",
    wikiDir: WIKI,
    collections: ["youtube-summaries"],
    minClusterSize: 3,
    lookbackDays: 14,
    maxProposalsPerRun: 8,
    draftTimeoutMs: 1000,
    now: () => NOW,
    listDocs: async () => ids.map((id) => ({ id })),
    fetchDoc: async (_c, id) => bodies[id] ?? null,
    callCluster: async () =>
      JSON.stringify([
        { topicKey: "topic-one", kind: "concept", domain: "ai", label: "Topic One", docIds: c1Keys, rationale: "r" },
        { topicKey: "topic-two", kind: "concept", domain: "ai", label: "Topic Two", docIds: c2Keys, rationale: "r" },
      ]),
    callDocPageMap: async () => "[]",
    loadInterestProfile: async () => null,
    getWikiIndex: async () => null,
    callDraft: async () => validDraft(),
    readWikiFile: async () => null,
    liveTopicKeys: async () => [],
    rejectedTopicKeys: async () => [],
    recentlyRejectedTopicKeys: async () => [],
    consumedDocIds: async () => new Set(),
    insertProposal: async (params) => {
      inserted.push(params);
      seq += 1;
      const row: WikiProposal = {
        id: String(seq),
        botName: params.botName,
        wikiName: params.wikiName ?? null,
        topicKey: params.topicKey,
        groupKey: params.groupKey ?? null,
        lintMeta: null,
        kind: params.kind,
        mode: params.mode,
        targetPath: params.targetPath,
        baseHash: params.baseHash ?? null,
        draft: params.draft,
        sourceDocs: params.sourceDocs,
        rationale: params.rationale ?? null,
        containedLinks: params.containedLinks ?? null,
        relatedPages: params.relatedPages ?? null,
        status: "draft",
        createdAt: NOW,
        resolvedAt: null,
      };
      return row;
    },
    ...overrides,
  };
  return { deps, inserted, c1Keys, c2Keys };
}

describe("runGardener — progress + soft cancel", () => {

  test("shouldAbort after draft 1 → 1 persisted, no 2nd draft, onAborted has cluster 2's docs", async () => {
    let draftCalls = 0;
    let abortedKeys: string[] = [];
    const { deps, inserted, c2Keys } = makeTwoClusterDeps({
      callDraft: async () => {
        draftCalls += 1;
        return validDraft();
      },
      // Abort once the first draft has run — caught at the top of iteration 2.
      shouldAbort: () => draftCalls >= 1,
      onAborted: (keys) => {
        abortedKeys = keys;
      },
    });
    const alerts = await runGardener(deps);

    expect(draftCalls).toBe(1); // cluster 2 never drafted
    expect(inserted).toHaveLength(1);
    expect(abortedKeys.slice().sort()).toEqual([...c2Keys].sort());
    // One proposal persisted → still one alert (the run proceeds to the notify path).
    expect(alerts).toHaveLength(1);
  });

  test("a doc shared by a drafted cluster is NOT returned to the queue on cancel", async () => {
    // c2 shares c1's first doc — that shared doc already produced a proposal, so it
    // must be subtracted from the aborted set (only c2's unique docs return).
    let draftCalls = 0;
    let abortedKeys: string[] = [];
    const ids = ["a", "b", "c", "d", "e"].map((x) => `2026-07-07_${x}.md`);
    const keys = ids.map((id) => `youtube-summaries/${id}`);
    const c1 = keys.slice(0, 3); // a,b,c
    const c2 = [keys[0]!, keys[3]!, keys[4]!]; // a (shared), d, e
    const bodies: Record<string, RawFetchedDoc> = Object.fromEntries(
      ids.map((id) => [id, { text: `# ${id}\n\nBody.`, metadata: { url: `https://${id}` } }]),
    );
    const { deps } = makeTwoClusterDeps({
      listDocs: async () => ids.map((id) => ({ id })),
      fetchDoc: async (_c, id) => bodies[id] ?? null,
      callCluster: async () =>
        JSON.stringify([
          { topicKey: "t1", kind: "concept", domain: "ai", label: "T1", docIds: c1, rationale: "r" },
          { topicKey: "t2", kind: "concept", domain: "ai", label: "T2", docIds: c2, rationale: "r" },
        ]),
      callDraft: async () => {
        draftCalls += 1;
        return validDraft();
      },
      shouldAbort: () => draftCalls >= 1,
      onAborted: (k) => {
        abortedKeys = k;
      },
    });
    await runGardener(deps);
    // c2's unique docs (d, e) return; the shared doc a stays (its cluster drafted).
    expect(abortedKeys.slice().sort()).toEqual([keys[3]!, keys[4]!].sort());
    expect(abortedKeys).not.toContain(keys[0]!);
  });

  test("shouldAbort right after clustering → no drafts, onAborted has every cluster's docs", async () => {
    let draftCalls = 0;
    let abortedKeys: string[] = [];
    const total: number[] = [];
    const { deps, inserted, c1Keys, c2Keys } = makeTwoClusterDeps({
      callDraft: async () => {
        draftCalls += 1;
        return validDraft();
      },
      shouldAbort: () => true, // fires at the post-cluster checkpoint
      onAborted: (k) => {
        abortedKeys = k;
      },
      onProgress: (p) => {
        if (p.draftsTotal !== undefined) total.push(p.draftsTotal);
      },
    });
    const alerts = await runGardener(deps);
    expect(draftCalls).toBe(0);
    expect(inserted).toHaveLength(0);
    expect(alerts).toEqual([]);
    expect(abortedKeys.slice().sort()).toEqual([...c1Keys, ...c2Keys].sort());
    // The checkpoint emits draftsTotal = clusters.length so the outcome records k/n.
    expect(total).toContain(2);
  });

  test("cancel during resolve → aborts at iteration 0 with a real draftsTotal, not 0/0", async () => {
    // The cancel flag flips true AFTER the post-cluster checkpoint (first
    // shouldAbort call) but before the first draft iteration — i.e. during the
    // resolve await. The pre-loop progress emit must still carry
    // draftsTotal = resolved.length so the outcome never records 0/0.
    let abortChecks = 0;
    let abortedKeys: string[] = [];
    const totals: number[] = [];
    const { deps, inserted, c1Keys, c2Keys } = makeTwoClusterDeps({
      shouldAbort: () => ++abortChecks >= 2, // post-cluster check passes; iteration 0 aborts
      onAborted: (k) => {
        abortedKeys = k;
      },
      onProgress: (p) => {
        if (p.draftsTotal !== undefined) totals.push(p.draftsTotal);
      },
    });
    const alerts = await runGardener(deps);
    expect(inserted).toHaveLength(0);
    expect(alerts).toEqual([]);
    expect(abortedKeys.slice().sort()).toEqual([...c1Keys, ...c2Keys].sort());
    expect(totals).toContain(2); // the pre-loop emit carried the real total
  });

  test("onProgress throwing after an insert is contained; the next cluster still drafts and persists", async () => {
    let draftCalls = 0;
    let thrown = 0;
    const { deps, inserted } = makeTwoClusterDeps({
      callDraft: async () => {
        draftCalls += 1;
        return validDraft();
      },
      onProgress: (p) => {
        if (p.stage === "drafting" && p.draftsDone === 1 && thrown === 0) {
          thrown += 1;
          throw new Error("progress hook down");
        }
      },
    });
    const alerts = await runGardener(deps);
    expect(thrown).toBe(1);
    expect(draftCalls).toBe(2);
    expect(inserted).toHaveLength(2);
    // The row inserted before the throw still counts toward the alert.
    expect(alerts[0]!.id).toBe("wiki-gardener:1,2");
  });

  test("all three seams omitted → identical behavior (one proposal, one alert)", async () => {
    const { deps, inserted } = makeTwoClusterDeps();
    const alerts = await runGardener(deps);
    // Both clusters draft + persist; no cancel path touched.
    expect(inserted).toHaveLength(2);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.id).toBe("wiki-gardener:1,2");
  });
});

// ── Post-resolve size/cap gate (PR #292 reorder) ─────────────────────────────
//
// These pin the reorder itself: `filterClusters` (strip/skip/dedupe) → per-cluster
// `resolveTarget` → `gateResolvedClusters` (size floor on CREATE only; update-mode
// passes at ≥1 doc). Wiring the gate BEFORE resolve, or reintroducing a size floor
// inside filterClusters, must fail these.
describe("runGardener — post-resolve size/cap gate", () => {
  // A concept page the wiki already has, so a 1-doc cluster labeled with its exact
  // title flips to update-mode at resolve and survives the size floor.
  function indexWith(title: string): WikiIndex {
    const page: WikiPageMeta = {
      name: title, title, type: "concept", domain: "ai", tags: [], aliases: [],
      relPath: `concepts/${title}.md`,
    };
    return {
      pages: [page],
      outgoing: new Map(),
      backlinks: new Map(),
      resolve: () => undefined,
      resolveRelPath: () => undefined,
      scannedAt: NOW,
      root: WIKI,
    };
  }

  test("GAP A: sub-minClusterSize update-flip is drafted while a sub-size create dies at the gate", async () => {
    // Cluster 1: ONE doc, labeled with an existing page's title ⇒ resolve flips it
    // to update-mode ⇒ survives the CREATE-only size floor ⇒ drafts.
    // Cluster 2: TWO docs, no matching page ⇒ create-mode, size 2 < 3 ⇒ dies at the
    // gate, never drafted. Pins the whole reorder: a pre-resolve size floor would
    // kill cluster 1 before resolve could rescue it.
    let draftCalls = 0;
    const { deps, inserted } = makeDeps({
      getWikiIndex: async () => indexWith("Context Compaction"),
      readWikiFile: async () => "# Context Compaction\n\nExisting body.",
      callCluster: async () =>
        JSON.stringify([
          { topicKey: "context-compaction", kind: "concept", domain: "ai", label: "Context Compaction", docIds: [KEYS[0]], rationale: "one-doc update" },
          { topicKey: "fresh-topic", kind: "concept", domain: "ai", label: "Fresh Topic", docIds: [KEYS[1], KEYS[2]], rationale: "two-doc create" },
        ]),
      callDraft: async () => {
        draftCalls += 1;
        return validDraft();
      },
    });
    const alerts = await runGardener(deps);

    // Exactly the update-flip cluster reached a persisted draft.
    expect(draftCalls).toBe(1);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.mode).toBe("update");
    expect(inserted[0]!.topicKey).toBe("context-compaction");
    expect(inserted[0]!.targetPath).toBe("concepts/Context Compaction.md");
    // The sub-3 create-mode cluster died at the gate — never drafted, never persisted.
    expect(inserted.some((p) => p.topicKey === "fresh-topic")).toBe(false);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.summary).toContain("Context Compaction");
  });

  test("GAP B: abort at the post-resolve checkpoint returns ONLY gated clusters' docIds — the size-doomed cluster's docs are excluded", async () => {
    // 4 harvested docs. Cluster 1 = 3 docs (create, survives the size floor);
    // cluster 2 = 1 doc (create, size 1 < 3, dropped at the gate). An abort fires at
    // the post-resolve checkpoint (before any draft). onAborted must carry only the
    // gated cluster's docIds — the size-dropped cluster's doc must NOT re-enter the
    // offered pool. Discriminates reading the gated `resolved` set vs the pre-gate
    // `clusters`: keying on `clusters` would leak the size-doomed doc into the set.
    const ids = ["a", "b", "c", "d"].map((x) => `2026-07-07_${x}.md`);
    const keys = ids.map((id) => `youtube-summaries/${id}`);
    const survivorKeys = keys.slice(0, 3); // a,b,c
    const doomedKey = keys[3]!; // d — the sub-size create
    const bodies: Record<string, RawFetchedDoc> = Object.fromEntries(
      ids.map((id) => [id, { text: `# ${id}\n\nBody.`, metadata: { url: `https://${id}` } }]),
    );
    let draftCalls = 0;
    let abortedKeys: string[] = [];
    const { deps, inserted } = makeDeps({
      listDocs: async () => ids.map((id) => ({ id })),
      fetchDoc: async (_c, id) => bodies[id] ?? null,
      callCluster: async () =>
        JSON.stringify([
          { topicKey: "big-topic", kind: "concept", domain: "ai", label: "Big Topic", docIds: survivorKeys, rationale: "3-doc create" },
          { topicKey: "doomed", kind: "concept", domain: "ai", label: "Doomed", docIds: [doomedKey], rationale: "1-doc create" },
        ]),
      callDraft: async () => {
        draftCalls += 1;
        return validDraft();
      },
      shouldAbort: () => true, // fires at the post-resolve checkpoint
      onAborted: (k) => {
        abortedKeys = k;
      },
    });
    const alerts = await runGardener(deps);

    expect(draftCalls).toBe(0);
    expect(inserted).toHaveLength(0);
    expect(alerts).toEqual([]);
    // Only the gated (surviving) cluster's docs are offered back.
    expect(abortedKeys.slice().sort()).toEqual([...survivorKeys].sort());
    // The size-doomed cluster's doc is NOT in the aborted set.
    expect(abortedKeys).not.toContain(doomedKey);
  });
});

// ── Pass-1 doc→page mapping (two-pass rescue) ────────────────────────────────
describe("runGardener — pass-1 doc→page mapping", () => {
  function conceptIndex(title: string): WikiIndex {
    const p: WikiPageMeta = {
      name: title, title, type: "concept", domain: "ai", tags: [], aliases: [],
      relPath: `concepts/${title}.md`,
    };
    return {
      pages: [p],
      outgoing: new Map(),
      backlinks: new Map(),
      resolve: () => undefined,
      resolveRelPath: () => undefined,
      scannedAt: NOW,
      root: WIKI,
    };
  }

  test("a doc pass-0 left unclustered but mapped to an existing page → persisted UPDATE draft", async () => {
    let draftCalls = 0;
    const { deps, inserted } = makeDeps({
      getWikiIndex: async () => conceptIndex("Context Compaction"),
      readWikiFile: async () => "# Context Compaction\n\nExisting body.",
      // Pass-0 clusters NOTHING — the whole point: the mapping is the only path.
      callCluster: async () => "[]",
      // Pass-1 maps the target doc onto the existing page.
      callDocPageMap: async () =>
        JSON.stringify([{ docId: KEYS[0], pageTitle: "Context Compaction" }]),
      callDraft: async () => {
        draftCalls += 1;
        return validDraft();
      },
    });
    const alerts = await runGardener(deps);

    expect(draftCalls).toBe(1);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.mode).toBe("update");
    expect(inserted[0]!.topicKey).toBe("context-compaction");
    expect(inserted[0]!.targetPath).toBe("concepts/Context Compaction.md");
    expect(inserted[0]!.baseHash).toBeTruthy();
    expect(inserted[0]!.sourceDocs).toHaveLength(1);
    // The alert names the page (label resolved from the synthesized cluster).
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.summary).toContain("Context Compaction");
  });

  test("a doc already in a pass-0 UPDATE cluster is not duplicated by a mapping of the same doc", async () => {
    const { deps, inserted } = makeDeps({
      getWikiIndex: async () => conceptIndex("Context Compaction"),
      readWikiFile: async () => "# Context Compaction\n\nExisting body.",
      // Pass-0 already produces an UPDATE cluster over all three docs.
      callCluster: async () =>
        JSON.stringify([
          { topicKey: "context-compaction", kind: "concept", domain: "ai", label: "Context Compaction", docIds: KEYS, rationale: "clusters" },
        ]),
      // Pass-1 maps one of those same docs onto the same page it already sits on — a true no-op (deduped).
      callDocPageMap: async () =>
        JSON.stringify([{ docId: KEYS[0], pageTitle: "Context Compaction" }]),
    });
    await runGardener(deps);

    // Exactly one proposal — the pass-0 update; the mapping added nothing.
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.mode).toBe("update");
    expect(inserted[0]!.sourceDocs).toHaveLength(3);
  });

  test("null wiki index → no candidate pages → map stage skipped (no callDocPageMap)", async () => {
    let mapCalls = 0;
    const { deps } = makeDeps({
      // default getWikiIndex → null
      callDocPageMap: async () => {
        mapCalls += 1;
        return "[]";
      },
    });
    await runGardener(deps);
    expect(mapCalls).toBe(0);
  });

  test("a rejecting callDocPageMap degrades to pass-0-only: drafts still produced, no throw", async () => {
    // The runner's map try-block degrades a map-call failure to "no mappings" and
    // never aborts the run. Pins that guarantee: with a candidate page present (so
    // the map stage actually runs) but callDocPageMap REJECTING, the pass-0 create
    // must still draft + persist, and runGardener must not throw. Removing the
    // try/catch makes the rejection propagate and this test throw.
    let draftCalls = 0;
    const { deps, inserted } = makeDeps({
      // A candidate page that does NOT match the pass-0 label ⇒ map stage runs,
      // pass-0 "Context Compaction" stays a 3-doc create.
      getWikiIndex: async () => conceptIndex("Some Other Concept"),
      callDocPageMap: async () => {
        throw new Error("map backend down");
      },
      callDraft: async () => {
        draftCalls += 1;
        return validDraft();
      },
    });
    const alerts = await runGardener(deps); // must NOT throw
    expect(draftCalls).toBe(1);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.mode).toBe("create");
    expect(inserted[0]!.topicKey).toBe("context-compaction");
    expect(alerts).toHaveLength(1);
  });

  test("headline cap: a synthesized 1-doc update survives via the reserved slot; the smallest create is cap-dropped", async () => {
    // maxProposalsPerRun = 3. Pass-0 yields three ≥minClusterSize creates (5/4/3
    // docs); pass-1 synthesizes a 1-doc update. The gate reserves one slot for the
    // largest update, fills the other two largest-first (creates A+B), and cap-drops
    // the smallest create (C) — so the synthesized update reaches a persisted draft
    // even though it's the smallest cluster overall. Zeroing the reserved slot would
    // evict the update instead and fail this.
    const mkIds = (n: number, p: string) => Array.from({ length: n }, (_, i) => `2026-07-07_${p}${i}.md`);
    const aIds = mkIds(5, "a");
    const bIds = mkIds(4, "b");
    const cIds = mkIds(3, "c");
    const mIds = mkIds(1, "m");
    const allIds = [...aIds, ...bIds, ...cIds, ...mIds];
    const key = (id: string) => `youtube-summaries/${id}`;
    const bodies: Record<string, RawFetchedDoc> = Object.fromEntries(
      allIds.map((id) => [id, { text: `# ${id}\n\nBody.`, metadata: { url: `https://${id}` } }]),
    );
    const { deps, inserted } = makeDeps({
      getWikiIndex: async () => conceptIndex("Mapped Page"),
      readWikiFile: async () => "# Mapped Page\n\nExisting body.",
      listDocs: async () => allIds.map((id) => ({ id })),
      fetchDoc: async (_c, id) => bodies[id] ?? null,
      callCluster: async () =>
        JSON.stringify([
          { topicKey: "create-a", kind: "concept", domain: "ai", label: "Create A", docIds: aIds.map(key), rationale: "r" },
          { topicKey: "create-b", kind: "concept", domain: "ai", label: "Create B", docIds: bIds.map(key), rationale: "r" },
          { topicKey: "create-c", kind: "concept", domain: "ai", label: "Create C", docIds: cIds.map(key), rationale: "r" },
        ]),
      callDocPageMap: async () => JSON.stringify([{ docId: key(mIds[0]!), pageTitle: "Mapped Page" }]),
    });
    await runGardener(deps);

    const topics = inserted.map((p) => p.topicKey).sort();
    expect(inserted).toHaveLength(3);
    expect(topics).toEqual(["create-a", "create-b", "mapped-page"]);
    // The synthesized update survived …
    const upd = inserted.find((p) => p.topicKey === "mapped-page")!;
    expect(upd.mode).toBe("update");
    expect(upd.targetPath).toBe("concepts/Mapped Page.md");
    // … and the smallest create was the one the cap evicted.
    expect(inserted.some((p) => p.topicKey === "create-c")).toBe(false);
  });

  test("append end-to-end: a doc mapped onto an existing pass-0 update cluster reaches its persisted sourceDocs", async () => {
    // Pass-0 makes a 2-doc UPDATE cluster of an existing page (update passes at ≥1);
    // pass-1 maps the THIRD harvested doc onto the SAME page ⇒ append path, which
    // mutates the cluster's docIds IN PLACE. The persisted proposal must carry all
    // three source docs — proving the in-place mutation reaches the draft/persist
    // loop. Breaking the append push drops it back to two.
    const { deps, inserted } = makeDeps({
      getWikiIndex: async () => conceptIndex("Context Compaction"),
      readWikiFile: async () => "# Context Compaction\n\nExisting body.",
      callCluster: async () =>
        JSON.stringify([
          { topicKey: "context-compaction", kind: "concept", domain: "ai", label: "Context Compaction", docIds: [KEYS[0], KEYS[1]], rationale: "r" },
        ]),
      callDocPageMap: async () => JSON.stringify([{ docId: KEYS[2], pageTitle: "Context Compaction" }]),
    });
    await runGardener(deps);

    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.mode).toBe("update");
    expect(inserted[0]!.topicKey).toBe("context-compaction");
    expect(inserted[0]!.sourceDocs).toHaveLength(3);
    expect(inserted[0]!.sourceDocs.map((d) => d.docId).sort()).toEqual([IDS[0]!, IDS[1]!, IDS[2]!].sort());
  });
});

describe("runGardener — an answer that could not be read", () => {
  const PAGE: WikiPageMeta = {
    name: "Context Compaction", title: "Context Compaction", type: "concept", domain: "ai", tags: [], aliases: [],
    relPath: "concepts/Context Compaction.md",
  };
  const withPage = {
    getWikiIndex: async (): Promise<WikiIndex> => ({
      pages: [PAGE], outgoing: new Map(), backlinks: new Map(),
      resolve: () => undefined, resolveRelPath: () => undefined, scannedAt: NOW, root: WIKI,
    }),
    readWikiFile: async () => "# Context Compaction\n\nExisting body.",
  };
  const CUT = '[{"topicKey":"context-compaction","kind":"concept","domain":"ai","label":"Context Comp';
  const mapped = JSON.stringify([{ docId: KEYS[0], pageTitle: "Context Compaction" }]);
  const tallied = () => {
    const unread: string[][] = [];
    return { unread, onTally: (_t: ClusterDropTally, _k: number, _d: unknown, u: string[]) => void unread.push(u) };
  };

  test("no draft: the run fails, after it has told what it could not read", async () => {
    const { unread, onTally } = tallied();
    const { deps } = makeDeps({ callCluster: async () => CUT, onTally });
    await expect(runGardener(deps)).rejects.toThrow("the model gave no readable answer about new topics");
    expect(unread).toEqual([["new topics"]]);
  });

  test("an honest empty list stays a quiet week", async () => {
    const { unread, onTally } = tallied();
    const { deps } = makeDeps({ ...withPage, callCluster: async () => "[]", onTally });
    expect(await runGardener(deps)).toEqual([]);
    expect(unread).toEqual([[]]);
  });

  test("the map answer counts too, cut short or never given", async () => {
    for (const callDocPageMap of [async () => "[{", async () => { throw new Error("map backend down"); }]) {
      const { deps } = makeDeps({ ...withPage, callCluster: async () => "[]", callDocPageMap });
      await expect(runGardener(deps)).rejects.toThrow("no readable answer about existing pages to update");
    }
    const { deps } = makeDeps({ ...withPage, callCluster: async () => "", callDocPageMap: async () => "" });
    await expect(runGardener(deps)).rejects.toThrow("no readable answer about new topics and existing pages to update");
  });

  test("with something to draft the run drafts it, and its alert names the gap", async () => {
    const { deps, inserted } = makeDeps({ ...withPage, callCluster: async () => CUT, callDocPageMap: async () => mapped });
    const [alert] = await runGardener(deps);
    expect(inserted.map((p) => p.mode)).toEqual(["update"]);
    expect(alert!.summary).toBe(
      "1 wiki draft(s) pending review — Context Compaction — /wiki/gardener (not complete: the model gave no readable answer about new topics)",
    );
  });

  test("an ordinary run's alert says nothing of it", async () => {
    const [alert] = await runGardener(makeDeps(withPage).deps);
    expect(alert!.summary).toEndWith("/wiki/gardener");
  });

  test("when every draft fails the run fails too, unless it was cancelled", async () => {
    const half = { ...withPage, callCluster: async () => CUT, callDocPageMap: async () => mapped };
    const failing = makeDeps({ ...half, callDraft: async () => { throw new Error("draft down"); } });
    await expect(runGardener(failing.deps)).rejects.toThrow("no readable answer about new topics");

    let asked = 0;
    const cancelled = makeDeps({ ...half, shouldAbort: () => ++asked >= 2 }); // at the first draft
    expect(await runGardener(cancelled.deps)).toEqual([]);
    const early = makeDeps({ ...half, shouldAbort: () => true }); // before the drafts
    expect(await runGardener(early.deps)).toEqual([]);
    const empty = makeDeps({ ...withPage, callCluster: async () => CUT, shouldAbort: () => true }); // nothing to draft
    expect(await runGardener(empty.deps)).toEqual([]);
  });
});

describe("runGardener — tracer threading (one connected trace)", () => {

  test("runs unchanged when no tracer is injected (drain path / tracing off)", async () => {
    const { deps, inserted } = makeDeps({ tracer: undefined });
    const alerts = await runGardener(deps);
    expect(inserted).toHaveLength(1);
    expect(alerts).toHaveLength(1);
  });
});

describe("a backlog run cancelled while the model is asked for topics", () => {
  /** The saved record, and the last offered set, of a run whose cluster answer is `answer`. */
  async function drain(answer: string, cancel: boolean) {
    let offered: string[] = [];
    let drafts = 0;
    const last = await new Promise<LastBacklogRun>((recordLastRun) => {
      startBacklogRun({
        botName: "harbourbot", gardenerEnabled: true, hasWatcher: true, minClusterSize: 3,
        assemble: async () => ({
          listedBySource: {}, batchKeys: KEYS, consumedComplement: new Set(), offeredBefore: new Set(["sea/old.md"]), queuedCount: 3,
          batch: KEYS.map((key) => ({ key, collection: "sea", docId: key, date: "2026-01-01" })) as never,
        }),
        draftSourceFallback: async () => { drafts += 1; return { outcome: "drafted" }; },
        getOffered: async () => new Set<string>(),
        readRunJournal: async () => null,
        writeRunJournal: async () => {},
        clearRunJournal: async () => {},
        draftedKeysSince: async () => new Set<string>(),
        markRunFailed: async () => {},
        persistOffered: async (keys) => { offered = [...keys]; },
        runGardener: (_batch, hooks) => runGardener(makeDeps({
          ...hooks,
          callCluster: async () => { if (cancel) requestBacklogCancel("harbourbot"); return answer; },
        }).deps),
        recordLastRun,
      });
    });
    return { last, offered, drafts };
  }

  for (const [name, answer] of [["was cut", '[{"topicKey":"tid'], ["names none", "[]"]] as const) {
    test(`is saved as cancelled when the answer ${name}, and its documents go back`, async () => {
      const { last, offered, drafts } = await drain(answer, true);
      expect(last).toMatchObject({ offered: 0, drafted: 0, cancelled: { drafted: 0, of: 0 } });
      expect(last.error).toBeUndefined();
      expect(offered).toEqual(["sea/old.md"]);
      expect(drafts).toBe(0);
      expect(backlogOutcomeHtml(last)).toContain("last run cancelled before drafting — batch docs returned to the queue");
    });
  }

  test("and one that nobody cancelled is not", async () => {
    const { last, drafts } = await drain("[]", false);
    expect(last).not.toHaveProperty("cancelled");
    expect(drafts).toBe(3);
  });
});
