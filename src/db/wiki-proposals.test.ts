import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { chmod, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { openConflict } from "../test/git-conflict.ts";
import { testTempDir } from "../test/temp-dir.ts";
import { sendStaleFix } from "../gardener/stale-proposals.ts";
import { seedLintProposals } from "../gardener/lint-proposals.ts";
import { runGit } from "../wiki/commit.ts";
import { sha256 } from "../utils/date-hash.ts";
import type { LintFinding } from "../wiki/lint.ts";
import type { WikiIndex, WikiPageMeta } from "../wiki/store.ts";
import { replaceTestDbPool, setupTestDb } from "../test/setup-db.ts";
import { getDb } from "./client.ts";
import {
  insertWikiProposal,
  listSourcePagesAdded,
  getWikiProposalById,
  listWikiProposalsByStatus,
  listAllWikiProposals,
  countDraftWikiProposals,
  getLiveTopicKeys,
  getLiveSourceDocUrls,
  getRejectedTopicKeys,
  getRecentlyRejectedTopicKeys,
  getConsumedDocIds,
  getPendingDocIds,
  listAllWikiProposalsByWiki,
  countDraftWikiProposalsByWiki,
  getLiveTopicKeysByWiki,
  getLiveOrAppliedTopicKeysByWiki,
  getRecentlyRejectedTopicKeysByWiki,
  deleteSourceProposalsForDoc,
  getSourceProposalsForDoc,
  listWikiProposalsByGroup,
  approveWikiProposalGroup,
  rejectWikiProposalGroup,
  revertWikiProposalToDraft,
  saveAutoPageHash,
  addAutoPageHash,
  approveWikiProposal,
  claimAutoAdd,
  holdAutoAdd,
  listOtherRowsForAutoAdd,
  releaseAutoAdd,
  listAutoAdded,
  takeStrandedAutoAdd,
  finishAutoUndo,
  saveAutoUndo,
  markWikiProposalApplied,
  markWikiProposalStale,
  markWikiProposalError,
  settleWikiProposalApplied,
  claimWikiProposalGroupLease,
  renewWikiProposalGroupLease,
  wikiProposalGroupLeaseHeld,
  releaseWikiProposalGroupLease,
  listLintGroupRowsByWiki,
  markLintGroupStale,
  listLivePageHolders,
  listLiveStaleCheckRows,
  listStaleCheckRowsByChanged,
  supersedeStaleCheckGroup,
  listSourcePageDocs,
  type InsertWikiProposalParams,
  type WikiProposalStatus,
} from "./wiki-proposals.ts";

setupTestDb();

function makeProposal(overrides: Partial<InsertWikiProposalParams> = {}): InsertWikiProposalParams {
  return {
    botName: "jarvis",
    topicKey: "context-compaction",
    kind: "concept",
    mode: "create",
    targetPath: "concepts/Context Compaction.md",
    draft: "---\ntype: concept\ntitle: Context Compaction\n---\n\n# Context Compaction\n\nbody",
    sourceDocs: [{ collection: "youtube-summaries", docId: "2026-07-07_a.md", title: "A", url: "https://a" }],
    rationale: "clusters",
    ...overrides,
  };
}

describe("wiki_proposals CRUD", () => {
  test("insert + get round-trip", async () => {
    const row = await insertWikiProposal(makeProposal());
    expect(row).not.toBeNull();
    expect(row!.status).toBe("draft");
    expect(row!.sourceDocs).toHaveLength(1);
    const fetched = await getWikiProposalById(row!.id);
    expect(fetched!.topicKey).toBe("context-compaction");
    expect(fetched!.createdAt).toBeGreaterThan(0);
    // No related_pages supplied → NULL column, mapped back to null.
    expect(fetched!.relatedPages).toBeNull();
  });

  test("related_pages round-trip (title + optional relPath)", async () => {
    const row = await insertWikiProposal(
      makeProposal({
        topicKey: "with-related",
        relatedPages: [{ title: "RAG", relPath: "concepts/RAG.md" }, { title: "Unresolved" }],
      }),
    );
    const fetched = await getWikiProposalById(row!.id);
    expect(fetched!.relatedPages).toEqual([
      { title: "RAG", relPath: "concepts/RAG.md" },
      { title: "Unresolved" },
    ]);
  });

  test("ON CONFLICT DO NOTHING against the live partial unique index", async () => {
    const first = await insertWikiProposal(makeProposal());
    expect(first).not.toBeNull();

    // Same (bot, topicKey) while a draft is live → skipped.
    const dup = await insertWikiProposal(makeProposal());
    expect(dup).toBeNull();

    // Resolve the live row → the topic is no longer live → a fresh draft succeeds.
    await getDb()`UPDATE wiki_proposals SET status = 'applied' WHERE id = ${first!.id}`;
    const again = await insertWikiProposal(makeProposal());
    expect(again).not.toBeNull();
    expect(again!.id).not.toBe(first!.id);
  });

  test("listWikiProposalsByStatus filters by bot + status", async () => {
    await insertWikiProposal(makeProposal({ topicKey: "a" }));
    await insertWikiProposal(makeProposal({ topicKey: "b", botName: "other" }));
    const jarvis = await listWikiProposalsByStatus("jarvis", "draft");
    expect(jarvis.map((p) => p.topicKey).sort()).toEqual(["a"]);
  });

  test("live + rejected topic keys", async () => {
    const live = await insertWikiProposal(makeProposal({ topicKey: "live-one" }));
    const rej = await insertWikiProposal(makeProposal({ topicKey: "rejected-one" }));
    await getDb()`UPDATE wiki_proposals SET status = 'rejected' WHERE id = ${rej!.id}`;

    expect(await getLiveTopicKeys("jarvis")).toEqual(["live-one"]);
    expect(await getRejectedTopicKeys("jarvis")).toEqual(["rejected-one"]);
    // guard against unused var lint on `live`
    expect(live!.status).toBe("draft");
  });

  test("getRecentlyRejectedTopicKeys applies the resolved_at TTL boundary", async () => {
    // Three rejected rows: one resolved just INSIDE the 7-day window, one just
    // OUTSIDE it, and one with a NULL resolved_at (ad-hoc ops row).
    const inside = await insertWikiProposal(makeProposal({ topicKey: "inside-window" }));
    const outside = await insertWikiProposal(makeProposal({ topicKey: "outside-window" }));
    const nullres = await insertWikiProposal(makeProposal({ topicKey: "null-resolved" }));
    const sql = getDb();
    // Just inside: resolved 6 days + 23h ago.
    await sql`UPDATE wiki_proposals SET status = 'rejected', resolved_at = now() - interval '6 days 23 hours' WHERE id = ${inside!.id}`;
    // Just outside: resolved 7 days + 1h ago.
    await sql`UPDATE wiki_proposals SET status = 'rejected', resolved_at = now() - interval '7 days 1 hour' WHERE id = ${outside!.id}`;
    // Rejected but resolved_at left NULL → treated as expired (excluded from skip).
    await sql`UPDATE wiki_proposals SET status = 'rejected', resolved_at = NULL WHERE id = ${nullres!.id}`;

    const recent = await getRecentlyRejectedTopicKeys("jarvis", 7);
    expect(recent).toContain("inside-window");
    expect(recent).not.toContain("outside-window");
    expect(recent).not.toContain("null-resolved");

    // The unfiltered hint set still sees ALL three rejections.
    const all = await getRejectedTopicKeys("jarvis");
    expect(all).toContain("inside-window");
    expect(all).toContain("outside-window");
    expect(all).toContain("null-resolved");
  });

  test("consumed doc ids come from applied proposals' source_docs", async () => {
    const applied = await insertWikiProposal(makeProposal({ topicKey: "applied-topic" }));
    await getDb()`UPDATE wiki_proposals SET status = 'applied' WHERE id = ${applied!.id}`;
    // A still-draft proposal's docs are NOT consumed.
    await insertWikiProposal(makeProposal({
      topicKey: "draft-topic",
      sourceDocs: [{ collection: "x-articles", docId: "draft-doc.md", title: "D", url: "https://d" }],
    }));

    const consumed = await getConsumedDocIds("jarvis");
    expect(consumed.has("youtube-summaries/2026-07-07_a.md")).toBe(true);
    expect(consumed.has("x-articles/draft-doc.md")).toBe(false);
  });

  test("consumed kind filter: an applied SOURCE page is excluded for the weekly gardener but still credits unfiltered", async () => {
    const src = await insertWikiProposal(
      makeProposal({
        topicKey: "source:youtube-summaries:vidZ",
        kind: "source",
        targetPath: "sources/Some Video.mdx",
        sourceDocs: [{ collection: "youtube-summaries", docId: "vidZ", title: "Z", url: "https://z" }],
      }),
    );
    await getDb()`UPDATE wiki_proposals SET status = 'applied' WHERE id = ${src!.id}`;

    // Weekly gardener seam passes ["concept","entity"] → source doc NOT excluded
    // from harvest (stays eligible for concept/entity synthesis).
    const filtered = await getConsumedDocIds("jarvis", ["concept", "entity"]);
    expect(filtered.has("youtube-summaries/vidZ")).toBe(false);

    // Backlog-crediting path (unfiltered) → the source-paged doc DOES count as consumed.
    const all = await getConsumedDocIds("jarvis");
    expect(all.has("youtube-summaries/vidZ")).toBe(true);
  });
});

describe("wiki-keyed (consolidation) proposals — isolation from bot-keyed reads", () => {
  /** A wiki-keyed row: bot_name is the truthful synthesis bot, wiki_name keys it
   *  to the standalone wiki. Every field distinct from the jarvis makeProposal
   *  defaults so nothing leaks by accident. */
  function mimirRow(overrides: Partial<InsertWikiProposalParams> = {}): InsertWikiProposalParams {
    return {
      botName: "jarvis",
      wikiName: "mimir",
      topicKey: "mimir-topic",
      kind: "synthesis",
      mode: "create",
      targetPath: "blogs/2026-07-24-x.mdx",
      draft: "---\ntype: synthesis\ntitle: X\n---\n\nbody",
      sourceDocs: [{ collection: "mimir", docId: "projects/muninn/x.md", title: "X", url: "https://mimir/x" }],
      rationale: "consolidation",
      ...overrides,
    };
  }

  test("a wiki-keyed row with bot_name='jarvis' is invisible under every bot-keyed read for jarvis", async () => {
    const sql = getDb();

    // Baseline: a legacy bot-keyed jarvis draft the bot's flows still expect.
    const legacy = await insertWikiProposal(makeProposal({ topicKey: "legacy-live" }));
    expect(legacy).not.toBeNull();

    // Wiki-keyed rows across the statuses the reads exercise.
    const draftRow = await insertWikiProposal(mimirRow({ topicKey: "mimir-draft" }));
    const sourceRow = await insertWikiProposal(
      mimirRow({
        topicKey: "mimir-source",
        kind: "source",
        targetPath: "sources/S.mdx",
        sourceDocs: [{ collection: "mimir", docId: "s.md", title: "S", url: "https://mimir/s" }],
      }),
    );
    const appliedRow = await insertWikiProposal(
      mimirRow({
        topicKey: "mimir-applied",
        sourceDocs: [{ collection: "mimir", docId: "applied.md", title: "A", url: "https://mimir/applied" }],
      }),
    );
    const rejectedRow = await insertWikiProposal(mimirRow({ topicKey: "mimir-rejected" }));
    expect([draftRow, sourceRow, appliedRow, rejectedRow].every((r) => r !== null)).toBe(true);
    await sql`UPDATE wiki_proposals SET status = 'applied' WHERE id = ${appliedRow!.id}`;
    await sql`UPDATE wiki_proposals SET status = 'rejected', resolved_at = now() WHERE id = ${rejectedRow!.id}`;

    // ── The 9 bot-keyed reads: jarvis sees ONLY its legacy row, never mimir's. ──
    const mimirKeys = ["mimir-draft", "mimir-source", "mimir-applied", "mimir-rejected"];

    // 1. listWikiProposalsByStatus
    expect((await listWikiProposalsByStatus("jarvis", "draft")).map((p) => p.topicKey)).toEqual(["legacy-live"]);
    // 2. listAllWikiProposals
    const all = (await listAllWikiProposals("jarvis")).map((p) => p.topicKey);
    expect(all).toContain("legacy-live");
    for (const k of mimirKeys) expect(all).not.toContain(k);
    // 3. countDraftWikiProposals — only the legacy draft.
    expect(await countDraftWikiProposals("jarvis")).toBe(1);
    // 4. getLiveTopicKeys
    expect(await getLiveTopicKeys("jarvis")).toEqual(["legacy-live"]);
    // 5. getLiveSourceDocUrls — the mimir source url must not leak.
    expect(await getLiveSourceDocUrls("jarvis")).not.toContain("https://mimir/s");
    // 6. getRejectedTopicKeys
    expect(await getRejectedTopicKeys("jarvis")).not.toContain("mimir-rejected");
    // 7. getRecentlyRejectedTopicKeys
    expect(await getRecentlyRejectedTopicKeys("jarvis", 7)).not.toContain("mimir-rejected");
    // 8. getConsumedDocIds — the applied mimir doc is not consumed for jarvis.
    expect((await getConsumedDocIds("jarvis")).has("mimir/applied.md")).toBe(false);
    // 9. getPendingDocIds — the draft/source mimir docs are not pending for jarvis.
    const pending = await getPendingDocIds("jarvis");
    expect(pending.has("mimir/x.md")).toBe(false);
    expect(pending.has("mimir/s.md")).toBe(false);

    // ── Wiki-scoped reads DO see mimir's rows (and not jarvis's legacy row). ──
    const byWiki = (await listAllWikiProposalsByWiki("mimir")).map((p) => p.topicKey).sort();
    expect(byWiki).toEqual([...mimirKeys].sort());
    expect(await countDraftWikiProposalsByWiki("mimir")).toBe(2); // draft + source
    expect((await getLiveTopicKeysByWiki("mimir")).sort()).toEqual(["mimir-draft", "mimir-source"]);
    expect((await getRecentlyRejectedTopicKeysByWiki("mimir", 7))).toEqual(["mimir-rejected"]);
    // The wiki-keyed row carries wiki_name back through mapRow.
    expect(draftRow!.wikiName).toBe("mimir");
    expect(legacy!.wikiName).toBeNull();
  });

  test("bot-owned wiki: a wiki-keyed row keyed to the bot's OWN name counts wiki-side but NOT bot-side (disjoint, no double-count)", async () => {
    // Fix 3(b): the home-attention wiki-draft counter now counts synthesis drafts on
    // BOT wikis too (wiki_name = the bot's own name, e.g. "jarvis"). The two counters
    // must stay disjoint by their wiki_name predicate — the bot-keyed counter is
    // `wiki_name IS NULL`, the wiki-keyed one is `wiki_name = <name>`.
    const legacy = await insertWikiProposal(makeProposal({ topicKey: "jarvis-legacy-draft" }));
    const synth = await insertWikiProposal(
      mimirRow({ wikiName: "jarvis", topicKey: "jarvis-wiki-synth", targetPath: "blogs/j.mdx" }),
    );
    expect([legacy, synth].every((r) => r !== null)).toBe(true);
    // bot-keyed counter (wiki_name IS NULL) sees ONLY the legacy draft.
    expect(await countDraftWikiProposals("jarvis")).toBe(1);
    // wiki-keyed counter (wiki_name = 'jarvis') sees ONLY the synthesis draft.
    expect(await countDraftWikiProposalsByWiki("jarvis")).toBe(1);
  });

  test("getLiveOrAppliedTopicKeysByWiki includes applied topic keys (the new consolidation skip-list)", async () => {
    const sql = getDb();
    const live = await insertWikiProposal(mimirRow({ topicKey: "co-live" }));
    const applied = await insertWikiProposal(mimirRow({ topicKey: "co-applied", targetPath: "blogs/a.mdx" }));
    const rejected = await insertWikiProposal(mimirRow({ topicKey: "co-rejected", targetPath: "blogs/r.mdx" }));
    await sql`UPDATE wiki_proposals SET status = 'applied' WHERE id = ${applied!.id}`;
    await sql`UPDATE wiki_proposals SET status = 'rejected', resolved_at = now() WHERE id = ${rejected!.id}`;

    const skip = (await getLiveOrAppliedTopicKeysByWiki("mimir")).sort();
    expect(skip).toContain("co-live");
    expect(skip).toContain("co-applied");
    // A rejected topic is NOT in this skip-list (rejections are handled by the
    // TTL'd recently-rejected list, so a topic can be re-proposed after rejection).
    expect(skip).not.toContain("co-rejected");
    // getLiveTopicKeysByWiki (draft/approved only) does NOT include the applied one.
    expect(await getLiveTopicKeysByWiki("mimir")).toEqual(["co-live"]);
    expect(live!.status).toBe("draft");
  });

  test("dedup index is keyed on COALESCE(wiki_name, bot_name): a bot-keyed and a wiki-keyed row share a topic_key without colliding", async () => {
    // Same bot_name='jarvis' + same topic_key, but the mimir row's COALESCE key is
    // 'mimir' (wiki_name) while the legacy row's is 'jarvis' — no conflict.
    const legacy = await insertWikiProposal(makeProposal({ topicKey: "shared-key" }));
    const wiki = await insertWikiProposal(mimirRow({ topicKey: "shared-key" }));
    expect(legacy).not.toBeNull();
    expect(wiki).not.toBeNull();

    // Two live wiki-keyed rows for the SAME wiki + topic_key DO collide (no-op).
    const dup = await insertWikiProposal(mimirRow({ topicKey: "shared-key" }));
    expect(dup).toBeNull();

    // Retiring the live mimir row frees the topic for a fresh draft.
    await getDb()`UPDATE wiki_proposals SET status = 'applied' WHERE id = ${wiki!.id}`;
    const again = await insertWikiProposal(mimirRow({ topicKey: "shared-key" }));
    expect(again).not.toBeNull();
    expect(again!.id).not.toBe(wiki!.id);
  });
});

describe("deleteSourceProposalsForDoc", () => {
  const doc = { collection: "youtube-summaries", docId: "2026-09-04_gone.md", title: "Gone", url: "https://g" };
  const other = { collection: "youtube-summaries", docId: "2026-09-04_stays.md", title: "Stays", url: "https://s" };

  test("drops the doc's non-applied source proposals, keeps + reports the applied one, never touches other docs or kinds", async () => {
    const sql = getDb();
    const bot = `delsrc-${Date.now()}`;
    const mk = (topicKey: string, over: Partial<InsertWikiProposalParams>) =>
      insertWikiProposal(makeProposal({ botName: bot, topicKey, kind: "source", targetPath: `sources/${topicKey}.mdx`, sourceDocs: [doc], ...over }));
    const draft = (await mk("gone-draft", {}))!;
    const rejected = (await mk("gone-rejected", { status: "rejected" }))!;
    const applied = (await mk("gone-applied", { status: "applied" }))!;
    // Same doc, but a CONCEPT proposal (the weekly gardener's) — not a source page.
    const concept = (await mk("gone-concept", { kind: "concept" }))!;
    // A different doc entirely.
    const stays = (await mk("stays-draft", { sourceDocs: [other] }))!;

    const res = await deleteSourceProposalsForDoc(bot, doc.collection, doc.docId);
    expect(res.deleted.map((r) => r.id).sort()).toEqual([draft.id, rejected.id].sort());
    expect(res.deleted.find((r) => r.id === draft.id)).toEqual({ id: draft.id, targetPath: "sources/gone-draft.mdx", status: "draft" });
    expect(res.kept).toEqual([{ id: applied.id, targetPath: "sources/gone-applied.mdx", status: "applied" }]);

    const remaining = (await sql`SELECT id FROM wiki_proposals WHERE bot_name = ${bot} ORDER BY id`).map((r) => r.id as string);
    expect(remaining.sort()).toEqual([applied.id, concept.id, stays.id].sort());
  });

  test("a page auto-add was stopped in the middle of keeps its row, so it can still be finished", async () => {
    const bot = `delsrc-half-${Date.now()}`;
    const mk = async (topicKey: string, autoMeta: object | null) => {
      const row = (await insertWikiProposal(makeProposal({ botName: bot, topicKey, kind: "source", status: "approved", targetPath: `sources/${topicKey}.mdx`, sourceDocs: [doc] })))!;
      if (autoMeta) await getDb()`UPDATE wiki_proposals SET auto_meta = ${getDb().json(autoMeta as any)} WHERE id = ${row.id}`;
      return row.id;
    };
    const written = await mk("half", { addedAt: 1, hashes: ["h"] });
    const claimed = await mk("claimed", { addedAt: 1, hashes: [] });
    const clicked = await mk("clicked", null);
    const res = await deleteSourceProposalsForDoc(bot, doc.collection, doc.docId);
    expect(res.kept).toEqual([{ id: written, targetPath: "sources/half.mdx", status: "approved" }]);
    expect(res.deleted.map((r) => r.id).sort()).toEqual([claimed, clicked].sort());
  });

  test("another bot's proposals for the same doc survive, and are not reported", async () => {
    const sql = getDb();
    const stamp = Date.now();
    const shared = { collection: "youtube-summaries", docId: `delsrc/${stamp}_shared.md`, title: "Shared", url: "https://sh" };
    const [botA, botB] = [`delsrc-a-${stamp}`, `delsrc-b-${stamp}`];
    const mk = (botName: string, topicKey: string, status?: InsertWikiProposalParams["status"]) =>
      insertWikiProposal(makeProposal({ botName, topicKey, kind: "source", targetPath: `sources/${topicKey}.mdx`, sourceDocs: [shared], status }));
    const aDraft = (await mk(botA, "a-draft"))!;
    const bDraft = (await mk(botB, "b-draft"))!;
    const bApplied = (await mk(botB, "b-applied", "applied"))!;

    const res = await deleteSourceProposalsForDoc(botA, shared.collection, shared.docId);
    expect(res.deleted.map((r) => r.id)).toEqual([aDraft.id]);
    expect(res.kept).toEqual([]);
    const left = (await sql`SELECT id FROM wiki_proposals WHERE bot_name = ${botB}`).map((r) => r.id as string);
    expect(left.sort()).toEqual([bDraft.id, bApplied.id].sort());
  });

  test("an undone page's row stays, and is in neither list", async () => {
    const bot = `delsrc-undone-${Date.now()}`;
    const mk = (topicKey: string) =>
      insertWikiProposal(makeProposal({ botName: bot, topicKey, kind: "source", targetPath: `sources/${topicKey}.mdx`, sourceDocs: [doc], status: "applied" }));
    const sql = getDb();
    const undone = (await mk("undone"))!;
    await sql`UPDATE wiki_proposals SET auto_meta = ${sql.json({ addedAt: 1, hashes: ["h"] })} WHERE id = ${undone.id}`;
    await saveAutoUndo(undone.id, { logEntry: "x", logEntriesBefore: 0, pages: {} });
    // A started undo is still an applied page.
    expect((await deleteSourceProposalsForDoc(bot, doc.collection, doc.docId)).kept.map((r) => r.id)).toEqual([undone.id]);
    await finishAutoUndo(undone.id, 2);
    expect(await deleteSourceProposalsForDoc(bot, doc.collection, doc.docId)).toEqual({ deleted: [], kept: [] });
    expect((await getWikiProposalById(undone.id))!.status).toBe("rejected");
  });

  test("a doc with no proposals is a no-op with empty lists", async () => {
    const res = await deleteSourceProposalsForDoc(`delsrc-none-${Date.now()}`, "youtube-summaries", "nope.md");
    expect(res).toEqual({ deleted: [], kept: [] });
  });
});

describe("getSourceProposalsForDoc", () => {
  test("every bot's source rows for the doc; not a wiki-keyed row, another kind, another doc or another collection", async () => {
    const stamp = Date.now();
    const docId = `ctx/${stamp}_doc.md`;
    const doc = { collection: "youtube-summaries", docId, title: "Doc", url: "https://d" };
    const botA = `ctxa-${stamp}`;
    const botB = `ctxb-${stamp}`;
    const mk = (botName: string, topicKey: string, over: Partial<InsertWikiProposalParams> = {}) =>
      insertWikiProposal(makeProposal({ botName, topicKey, kind: "source", targetPath: `sources/${topicKey}.mdx`, sourceDocs: [doc], ...over }));
    const a = (await mk(botA, "ctx-a"))!;
    const b = (await mk(botB, "ctx-b", { status: "applied" }))!;
    await mk(botA, "ctx-wiki", { wikiName: `mimir-${stamp}` });
    await mk(botA, "ctx-concept", { kind: "concept" });
    await mk(botA, "ctx-other-doc", { sourceDocs: [{ ...doc, docId: `ctx/${stamp}_other.md` }] });
    await mk(botA, "ctx-other-coll", { sourceDocs: [{ ...doc, collection: "x-articles" }] });

    const rows = await getSourceProposalsForDoc("youtube-summaries", docId);
    expect(rows.map((r) => r.id).sort()).toEqual([a.id, b.id].sort());
    expect(rows.find((r) => r.id === b.id)).toEqual({ id: b.id, bot: botB, targetPath: "sources/ctx-b.mdx", status: "applied" });
    expect(rows.find((r) => r.id === a.id)!.bot).toBe(botA);
    expect(await getSourceProposalsForDoc("youtube-summaries", `ctx/${stamp}_none.md`)).toEqual([]);
  });
});

/**
 * `group_key` — the column the lint fixes' one-card-many-diffs gate rests on.
 * Real Postgres: the round trip, the two group CAS verbs, and the skip list
 * that makes Dismiss durable.
 */
describe("lint groups", () => {
  const GROUP = "lint:series-unnamed:0123456789ab";
  const OTHER = "lint:series-unnamed:ffffffffffff";

  function lintRow(relPath: string, group = GROUP): InsertWikiProposalParams {
    return makeProposal({
      botName: "lintwiki",
      wikiName: "lintwiki",
      topicKey: `${group}:${relPath}`,
      groupKey: group,
      kind: "lint",
      mode: "update",
      targetPath: relPath,
      baseHash: "a".repeat(64),
      sourceDocs: [],
      rationale: "two linked pages declare no series:",
    });
  }

  test("group_key and lint_meta round-trip, and every other kind keeps them NULL", async () => {
    const lint = await insertWikiProposal({
      ...lintRow("plans/a.mdx"),
      lintMeta: { seededBy: "lint-proposals", findingRelPath: "plans/head.mdx" },
    });
    expect(lint?.groupKey).toBe(GROUP);
    expect((await getWikiProposalById(lint!.id))?.groupKey).toBe(GROUP);
    // JSONB, so a stringified value would insert as a quoted STRING and read
    // back as one — the apply's seeder and finding-page lookups both then
    // silently degrade to their defaults.
    expect(lint?.lintMeta).toEqual({ seededBy: "lint-proposals", findingRelPath: "plans/head.mdx" });
    expect((await getWikiProposalById(lint!.id))?.lintMeta).toEqual({
      seededBy: "lint-proposals",
      findingRelPath: "plans/head.mdx",
    });
    const plain = await insertWikiProposal(makeProposal({ topicKey: "plain-topic" }));
    expect(plain?.groupKey).toBeNull();
    expect(plain?.lintMeta).toBeNull();
  });

  test("the rows of one group read back together, in target_path order", async () => {
    await insertWikiProposal(lintRow("plans/b.mdx"));
    await insertWikiProposal(lintRow("plans/a.mdx"));
    await insertWikiProposal(lintRow("plans/z.mdx", OTHER));

    const rows = await listWikiProposalsByGroup("lintwiki", GROUP);
    expect(rows.map((r) => r.targetPath)).toEqual(["plans/a.mdx", "plans/b.mdx"]);
  });

  test("approve CASes every draft of the group, and a second call claims nothing", async () => {
    await insertWikiProposal(lintRow("plans/a.mdx"));
    await insertWikiProposal(lintRow("plans/b.mdx"));
    await insertWikiProposal(lintRow("plans/z.mdx", OTHER));

    const first = await approveWikiProposalGroup("lintwiki", GROUP);
    expect(first.map((r) => r.targetPath).sort()).toEqual(["plans/a.mdx", "plans/b.mdx"]);
    expect(first.every((r) => r.status === "approved")).toBe(true);
    // The loser of a two-reviewer race gets nothing, which is how the route
    // tells "I claimed it" from "somebody else did".
    expect(await approveWikiProposalGroup("lintwiki", GROUP)).toEqual([]);
    // …and the OTHER group is untouched.
    expect((await listWikiProposalsByGroup("lintwiki", OTHER))[0]!.status).toBe("draft");
  });

  test("reject CASes every draft and stamps resolved_at", async () => {
    await insertWikiProposal(lintRow("plans/a.mdx"));
    await insertWikiProposal(lintRow("plans/b.mdx"));

    const rejected = await rejectWikiProposalGroup("lintwiki", GROUP);
    expect(rejected).toHaveLength(2);
    expect(rejected.every((r) => r.status === "rejected" && r.resolvedAt !== null)).toBe(true);
    expect(await rejectWikiProposalGroup("lintwiki", GROUP)).toEqual([]);
  });

  // F35 (arch review 2026-11-16): a Dismiss that skipped a stranded `approved`
  // row wedged the group as `approved` + `rejected`.
  test("reject takes stranded `approved` rows too, except the ids it is told to leave", async () => {
    await insertWikiProposal(lintRow("plans/a.mdx"));
    await insertWikiProposal(lintRow("plans/b.mdx"));
    await insertWikiProposal(lintRow("plans/c.mdx"));
    await approveWikiProposalGroup("lintwiki", GROUP);
    const [a, b, c] = await listWikiProposalsByGroup("lintwiki", GROUP);
    await revertWikiProposalToDraft(c!.id);

    expect(await settleWikiProposalApplied(a!.id)).toMatchObject({ status: "applied" });
    const rejected = await rejectWikiProposalGroup("lintwiki", GROUP, [a!.id]);
    expect(rejected.map((r) => r.targetPath).sort()).toEqual(["plans/b.mdx", "plans/c.mdx"]);
    expect((await listWikiProposalsByGroup("lintwiki", GROUP)).map((r) => r.status)).toEqual(["applied", "rejected", "rejected"]);
    // Settled rows are not live: neither verb moves them again.
    expect(await settleWikiProposalApplied(b!.id)).toBeNull();
    expect(await rejectWikiProposalGroup("lintwiki", GROUP)).toEqual([]);
  });

  test("the seeder's input holds every row with its page and status", async () => {
    await insertWikiProposal(lintRow("plans/a.mdx"));
    await rejectWikiProposalGroup("lintwiki", GROUP);
    await insertWikiProposal(lintRow("plans/z.mdx", OTHER));

    const rows = await listLintGroupRowsByWiki("lintwiki");
    // A rejected group's key is still there, which is what makes Dismiss
    // durable — and the PAGE is there too, which is what the claim rule reads.
    expect(rows).toContainEqual({ groupKey: GROUP, targetPath: "plans/a.mdx", status: "rejected", kind: "lint" });
    expect(rows).toContainEqual({ groupKey: OTHER, targetPath: "plans/z.mdx", status: "draft", kind: "lint" });
  });

  test("the self-heal stales a group's DRAFTS and leaves its other rows alone", async () => {
    await insertWikiProposal(lintRow("plans/a.mdx"));
    await insertWikiProposal(lintRow("plans/b.mdx"));
    await insertWikiProposal(lintRow("plans/z.mdx", OTHER));
    // Without a lease token only `draft` rows are retired; the self-heal's
    // retire of an `approved` row goes through the lease (below).
    await approveWikiProposalGroup("lintwiki", OTHER);

    expect(await markLintGroupStale("lintwiki", GROUP)).toBe(2);
    const rows = await listWikiProposalsByGroup("lintwiki", GROUP);
    expect(rows.every((r) => r.status === "stale" && r.resolvedAt !== null)).toBe(true);
    expect(await markLintGroupStale("lintwiki", OTHER)).toBe(0);
    expect((await listWikiProposalsByGroup("lintwiki", OTHER))[0]!.status).toBe("approved");
  });

  test("the group verbs are scoped by WIKI — one key, two wikis, no crossover", async () => {
    // A group key is a hash over a check id, a sub-rule and wiki-RELATIVE paths.
    // Two wikis holding the same page paths mint the SAME key for the same
    // finding, so an unscoped verb applies one wiki's card to the other's rows.
    await insertWikiProposal(lintRow("plans/a.mdx"));
    await insertWikiProposal({ ...lintRow("plans/a.mdx"), botName: "otherwiki", wikiName: "otherwiki" });

    expect((await listWikiProposalsByGroup("lintwiki", GROUP)).map((r) => r.wikiName)).toEqual([
      "lintwiki",
    ]);
    expect(await approveWikiProposalGroup("lintwiki", GROUP)).toHaveLength(1);
    // The other wiki's row is untouched and still reviewable.
    expect((await listWikiProposalsByGroup("otherwiki", GROUP))[0]!.status).toBe("draft");
    expect(await rejectWikiProposalGroup("otherwiki", GROUP)).toHaveLength(1);
  });

  test("a group's rows do not collide on topic_key while they are live", async () => {
    // The live unique index is (wiki, topic_key), so two members of one group
    // are only insertable because the page path is IN the topic key.
    expect(await insertWikiProposal(lintRow("plans/a.mdx"))).not.toBeNull();
    expect(await insertWikiProposal(lintRow("plans/b.mdx"))).not.toBeNull();
    // …and re-seeding the same page IS refused by that index.
    expect(await insertWikiProposal(lintRow("plans/a.mdx"))).toBeNull();
  });
});

describe("Stale check groups (D20)", () => {
  const W = "stalewiki";
  const row = (page: string, over: Partial<InsertWikiProposalParams> = {}): Omit<InsertWikiProposalParams, "groupKey"> => ({
    botName: W,
    wikiName: W,
    topicKey: `stale-check:hub.md:${page}:abc`,
    kind: "stale-check",
    mode: "update",
    targetPath: page,
    baseHash: "h",
    draft: "draft",
    sourceDocs: [],
    relatedPages: [],
    staleMeta: { changed: "hub.md", edits: [{ kind: "passage", page, link: "hub.md", old: "a", text: "b", variant: "new" }], supersedes: null },
    ...over,
  });

  test("the first send mints group 1; the next retires it (stale) and mints group 2 in one transaction", async () => {
    const first = await supersedeStaleCheckGroup({ wikiName: W, changed: "hub.md", expectedLiveIds: [], rows: [row("notes/a.md")] });
    expect(first).toMatchObject({ outcome: "sent", groupKey: "stale-check:hub.md:1", retired: 0 });
    const ids = first.outcome === "sent" ? first.inserted.map((r) => r.id) : [];
    const second = await supersedeStaleCheckGroup({
      wikiName: W,
      changed: "hub.md",
      expectedLiveIds: ids,
      rows: [row("notes/a.md", { staleMeta: { changed: "hub.md", edits: [], supersedes: "stale-check:hub.md:1" } }), row("notes/b.md")],
    });
    expect(second).toMatchObject({ outcome: "sent", groupKey: "stale-check:hub.md:2", retired: 1 });
    const all = await listStaleCheckRowsByChanged(W, "hub.md");
    expect(all.map((r) => [r.groupKey, r.targetPath, r.status])).toEqual([
      ["stale-check:hub.md:1", "notes/a.md", "stale"],
      ["stale-check:hub.md:2", "notes/a.md", "draft"],
      ["stale-check:hub.md:2", "notes/b.md", "draft"],
    ]);
    expect(all[1]!.staleMeta?.supersedes).toBe("stale-check:hub.md:1");
    expect(all[1]!.relatedPages).toEqual([]);
    expect((await listLiveStaleCheckRows(W)).map((r) => r.targetPath)).toEqual(["notes/a.md", "notes/b.md"]);
  });

  test("a live set that moved since the redraft read it is a conflict, and nothing is written", async () => {
    const first = await supersedeStaleCheckGroup({ wikiName: W, changed: "hub.md", expectedLiveIds: [], rows: [row("notes/a.md")] });
    expect(first.outcome).toBe("sent");
    const again = await supersedeStaleCheckGroup({ wikiName: W, changed: "hub.md", expectedLiveIds: [], rows: [row("notes/b.md")] });
    expect(again.outcome).toBe("conflict");
    expect((await listStaleCheckRowsByChanged(W, "hub.md")).map((r) => r.status)).toEqual(["draft"]);
  });

  test("a page a live group of another kind holds refuses, and nothing is written", async () => {
    await insertWikiProposal({ botName: W, wikiName: W, topicKey: "lint:x:1:notes/a.md", groupKey: "lint:x:1", kind: "lint", mode: "update", targetPath: "notes/a.md", draft: "d", sourceDocs: [] });
    const out = await supersedeStaleCheckGroup({ wikiName: W, changed: "hub.md", expectedLiveIds: [], rows: [row("notes/a.md")] });
    expect(out).toEqual({ outcome: "held", targetPath: "notes/a.md", groupKey: "lint:x:1", topicKey: "lint:x:1:notes/a.md", kind: "lint" });
    expect(await listStaleCheckRowsByChanged(W, "hub.md")).toEqual([]);
    expect((await listLivePageHolders(W)).map((r) => [r.kind, r.targetPath])).toEqual([["lint", "notes/a.md"]]);
  });

  test("the group number never repeats: a rejected group 1 makes the next group 2", async () => {
    const first = await supersedeStaleCheckGroup({ wikiName: W, changed: "hub.md", expectedLiveIds: [], rows: [row("notes/a.md")] });
    await rejectWikiProposalGroup(W, first.outcome === "sent" ? first.groupKey : "");
    const next = await supersedeStaleCheckGroup({ wikiName: W, changed: "hub.md", expectedLiveIds: [], rows: [row("notes/a.md")] });
    expect(next).toMatchObject({ outcome: "sent", groupKey: "stale-check:hub.md:2", retired: 0 });
  });
});

// Fix round 1 batch 4: what holds a page for Send and Apply (finding 2), and
// a Send racing a lint seed (finding 3), against the real transactions.
describe("page claims across writers", () => {
  const W = "claimwiki";
  const LINT_GROUP = "lint:series-unnamed:0123456789ab";
  const staleRow = (page: string): Omit<InsertWikiProposalParams, "groupKey"> => ({
    botName: W,
    wikiName: W,
    topicKey: `stale-check:hub.md:${page}:abc`,
    kind: "stale-check",
    mode: "update",
    targetPath: page,
    baseHash: "h",
    draft: "draft",
    sourceDocs: [],
    relatedPages: [],
    staleMeta: { changed: "hub.md", edits: [{ kind: "passage", page, link: "hub.md", old: "a", text: "b", variant: "new" }], supersedes: null },
  });
  const ungrouped = (topicKey: string, mode: "update" | "create", status: "draft" | "rejected" = "draft"): InsertWikiProposalParams =>
    makeProposal({ botName: W, wikiName: W, topicKey, kind: "concept", mode, targetPath: "plans/a.mdx", baseHash: "h", status });

  test("an ungrouped live update draft holds its page for Send's transaction; create and rejected rows do not", async () => {
    await insertWikiProposal(ungrouped("concept-a-new", "create"));
    await insertWikiProposal(ungrouped("concept-a-old", "update", "rejected"));
    await insertWikiProposal(ungrouped("concept-a", "update"));
    const out = await supersedeStaleCheckGroup({ wikiName: W, changed: "hub.md", expectedLiveIds: [], rows: [staleRow("plans/a.mdx")] });
    expect(out).toEqual({ outcome: "held", targetPath: "plans/a.mdx", groupKey: null, topicKey: "concept-a", kind: "concept" });
    expect(await listStaleCheckRowsByChanged(W, "hub.md")).toEqual([]);
    expect((await listLivePageHolders(W)).map((h) => [h.topicKey, h.groupKey])).toEqual([["concept-a", null]]);
  });

  test("Send refuses a page an ungrouped live update draft holds, naming that card, and writes nothing", async () => {
    const root = await testTempDir(path.join(tmpdir(), "claim-send-"));
    try {
      await Bun.write(path.join(root, "plans/a.mdx"), "---\ntitle: A\n---\n\nThe pin in [[hub]] landed on 23.05.\n");
      await insertWikiProposal(ungrouped("concept-a", "update"));
      const index = { resolve: (t: string) => (t === "hub" ? ({ relPath: "hub.md" } as WikiPageMeta) : undefined) } as unknown as WikiIndex;
      const out = await sendStaleFix({
        wiki: W,
        wikiDir: root,
        index,
        changed: "hub.md",
        edit: { kind: "passage", page: "plans/a.mdx", link: "hub.md", old: "landed on 23.05", text: "landed on 18.06", variant: "new" },
      });
      expect(await listStaleCheckRowsByChanged(W, "hub.md")).toEqual([]);
      expect(out).toEqual({ outcome: "refused", status: 409, error: "plans/a.mdx is held by another Gardener card (concept update draft, concept-a): accept or dismiss it first." });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  describe("a Send racing a lint seed", () => {
    let root = "";
    const finding: LintFinding = {
      check: "series-unnamed",
      relPath: "plans/a.mdx",
      message: "2 linked pages declare no series: — propose series: a",
      detail: "members: plans/a.mdx, plans/b.mdx",
      fix: {
        groupKey: LINT_GROUP,
        edits: [
          { op: "frontmatter", relPath: "plans/a.mdx", key: "series", value: "a" },
          { op: "frontmatter", relPath: "plans/b.mdx", key: "series", value: "a" },
        ],
      },
    };
    const seedDeps = () => ({ wikiDir: root, wikiName: W, readFile: async (abs: string) => Bun.file(abs).text().catch(() => null) });
    const liveOn = async (page: string) =>
      (await getDb()`SELECT kind FROM wiki_proposals WHERE wiki_name = ${W} AND target_path = ${page} AND status IN ('draft', 'approved') ORDER BY kind`).map((r) => r.kind as string);

    beforeEach(async () => {
      root = await testTempDir(path.join(tmpdir(), "claim-race-"));
      await Bun.write(path.join(root, "plans/a.mdx"), "---\ntitle: A\n---\n\nBody.\n");
      await Bun.write(path.join(root, "plans/b.mdx"), "---\ntitle: B\n---\n\nBody.\n");
    });
    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    test("a Send that commits after the seeder read its claims wins the page; the lint insert writes nothing", async () => {
      const out = await seedLintProposals([finding], {
        ...seedDeps(),
        // The barrier: the seeder's one read sees no rows, then a Send commits on plans/a.mdx.
        listGroupRows: async (wiki) => {
          const rows = await listLintGroupRowsByWiki(wiki);
          expect((await supersedeStaleCheckGroup({ wikiName: W, changed: "hub.md", expectedLiveIds: [], rows: [staleRow("plans/a.mdx")] })).outcome).toBe("sent");
          return rows;
        },
      });
      expect(await liveOn("plans/a.mdx")).toEqual(["stale-check"]);
      expect(await liveOn("plans/b.mdx")).toEqual([]);
      expect(out).toMatchObject({ proposed: 0, rows: 0, claimed: 1 });
    });

    test("the lint insert waits on a Send's open transaction, then sees its page and writes nothing", async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let sendInserted!: () => void;
      const inserted = new Promise<void>((r) => (sendInserted = r));
      // A Send mid-transaction: it holds the page-claims lock and has inserted, uncommitted.
      const send = getDb().begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext(${"wiki-page-claims:" + W}))`;
        await tx`INSERT INTO wiki_proposals (bot_name, wiki_name, topic_key, group_key, kind, mode, target_path, draft, source_docs) VALUES (${W}, ${W}, 'stale-check:hub.md:plans/a.mdx:abc', 'stale-check:hub.md:1', 'stale-check', 'update', 'plans/a.mdx', 'd', '[]'::jsonb)`;
        sendInserted();
        await gate;
      });
      await inserted;
      const seed = seedLintProposals([finding], seedDeps());
      // The seeder's transaction must block on the lock, not race past it.
      let waiting = 0;
      for (let i = 0; i < 100 && waiting === 0; i++) {
        waiting = (await getDb()`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`)[0]!.n as number;
        if (!waiting) await Bun.sleep(20);
      }
      release();
      await send;
      const out = await seed;
      expect(waiting).toBe(1);
      expect(await liveOn("plans/a.mdx")).toEqual(["stale-check"]);
      expect(out).toMatchObject({ proposed: 0, rows: 0, claimed: 1 });
    });

    test("Send's transaction waits on the same per-wiki lock the lint insert takes", async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let locked!: () => void;
      const held = new Promise<void>((r) => (locked = r));
      const holder = getDb().begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext(${"wiki-page-claims:" + W}))`;
        locked();
        await gate;
      });
      await held;
      const send = supersedeStaleCheckGroup({ wikiName: W, changed: "hub.md", expectedLiveIds: [], rows: [staleRow("plans/a.mdx")] });
      let waiting = 0;
      for (let i = 0; i < 100 && waiting === 0; i++) {
        waiting = (await getDb()`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`)[0]!.n as number;
        if (!waiting) await Bun.sleep(20);
      }
      release();
      await holder;
      expect((await send).outcome).toBe("sent");
      expect(waiting).toBe(1);
    });

    test("a lint seed with no competing Send still inserts the finding's rows (behaviour unchanged)", async () => {
      const out = await seedLintProposals([finding], seedDeps());
      expect(out).toMatchObject({ proposed: 1, rows: 2, claimed: 0 });
      expect(await liveOn("plans/a.mdx")).toEqual(["lint"]);
      expect(await liveOn("plans/b.mdx")).toEqual(["lint"]);
    });
  });
});

describe("group leases (F35, migration 093)", () => {
  const G = "lint:series-unnamed:0123456789ab";

  test("one live lease per group: a second claim gets null, another group or wiki gets its own", async () => {
    const t1 = await claimWikiProposalGroupLease("lintwiki", G, "accept");
    expect(t1).toBeString();
    expect(await claimWikiProposalGroupLease("lintwiki", G, "dismiss")).toBeNull();
    expect(await claimWikiProposalGroupLease("otherwiki", G, "dismiss")).toBeString();
    expect(await claimWikiProposalGroupLease("lintwiki", `${G}x`, "dismiss")).toBeString();
  });

  test("an expired lease is taken by the next claim, and the old token can neither renew nor release it", async () => {
    const old = await claimWikiProposalGroupLease("lintwiki", G, "accept", 1);
    await Bun.sleep(20);
    const next = await claimWikiProposalGroupLease("lintwiki", G, "dismiss");
    expect(next).toBeString();
    expect(next).not.toBe(old);
    expect(await renewWikiProposalGroupLease("lintwiki", G, old!)).toBe(false);
    await releaseWikiProposalGroupLease("lintwiki", G, old!);
    expect(await claimWikiProposalGroupLease("lintwiki", G, "accept")).toBeNull();
    expect(await renewWikiProposalGroupLease("lintwiki", G, next!)).toBe(true);
  });

  test("every group CAS given a lease moves nothing once that token no longer holds a live lease", async () => {
    const W = "fencewiki";
    for (const rel of ["plans/a.mdx", "plans/b.mdx"]) {
      await insertWikiProposal(
        makeProposal({ botName: W, wikiName: W, topicKey: `${G}:${rel}`, groupKey: G, kind: "lint", mode: "update", targetPath: rel, sourceDocs: [] }),
      );
    }
    const statuses = async () => (await listWikiProposalsByGroup(W, G)).map((r) => r.status);
    const lapsed = { scope: W, groupKey: G, token: (await claimWikiProposalGroupLease(W, G, "accept", 1))! };
    await Bun.sleep(20);
    // Lapsed and unclaimed: the claim CAS refuses.
    expect(await approveWikiProposalGroup(W, G, lapsed)).toEqual([]);
    const live = { scope: W, groupKey: G, token: (await claimWikiProposalGroupLease(W, G, "dismiss"))! };
    expect(await approveWikiProposalGroup(W, G, lapsed)).toEqual([]);
    expect(await statuses()).toEqual(["draft", "draft"]);
    // The live holder claims; the lapsed token can then move none of them.
    expect((await approveWikiProposalGroup(W, G, live)).length).toBe(2);
    const [a, b] = await listWikiProposalsByGroup(W, G);
    expect(await markWikiProposalApplied(a!.id, lapsed)).toBeNull();
    expect(await markWikiProposalStale(a!.id, lapsed)).toBeNull();
    expect(await markWikiProposalError(a!.id, lapsed)).toBeNull();
    expect(await revertWikiProposalToDraft(a!.id, lapsed)).toBeNull();
    expect(await settleWikiProposalApplied(a!.id, lapsed)).toBeNull();
    expect(await rejectWikiProposalGroup(W, G, [], lapsed)).toEqual([]);
    expect(await statuses()).toEqual(["approved", "approved"]);
    // The live token moves them.
    expect(await markWikiProposalApplied(a!.id, live)).not.toBeNull();
    expect((await rejectWikiProposalGroup(W, G, [], live)).map((r) => r.id)).toEqual([b!.id]);
  });

  test("an expired lease no verb took is never renewed: a lease found gone stays gone", async () => {
    const t = await claimWikiProposalGroupLease("lintwiki", G, "accept", 1);
    await Bun.sleep(20);
    expect(await renewWikiProposalGroupLease("lintwiki", G, t!)).toBe(false);
    expect(await wikiProposalGroupLeaseHeld("lintwiki", G, t!)).toBe(false);
  });

  test("release by the holder frees the group at once", async () => {
    const t = await claimWikiProposalGroupLease("lintwiki", G, "accept");
    await releaseWikiProposalGroupLease("lintwiki", G, t!);
    expect(await claimWikiProposalGroupLease("lintwiki", G, "dismiss")).toBeString();
  });
});

/**
 * F35 fix round 1 batch 2: the lint self-heal over a superseded group with a
 * stranded `approved` row (no live lease) — the real seeder, the real DB and a
 * scratch git wiki.
 */
describe("the lint self-heal retires a stranded group (F35)", () => {
  const W = "healwiki";
  const G = "lint:series-unnamed:5eed0000beef";
  const ORIG_A = "---\ntitle: A\n---\n\nBody A.\n";
  const ORIG_B = "---\ntitle: B\n---\n\nBody B.\n";
  const DRAFT_A = "---\ntitle: A\nseries: a\n---\n\nBody A.\n";
  const DRAFT_B = "---\ntitle: B\nseries: a\n---\n\nBody B.\n";
  let root = "";
  const g = (...args: string[]) => runGit(root, ["-c", "user.email=t@example.invalid", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args]);
  const row = (relPath: string, orig: string, draft: string): InsertWikiProposalParams =>
    makeProposal({
      botName: W,
      wikiName: W,
      topicKey: `${G}:${relPath}`,
      groupKey: G,
      kind: "lint",
      mode: "update",
      targetPath: relPath,
      baseHash: sha256(orig),
      draft,
      sourceDocs: [],
      rationale: "two linked pages declare no series:",
    });
  const statuses = async () => (await listWikiProposalsByGroup(W, G)).map((r) => [r.targetPath, r.status]);
  /** No current finding mints `G`, so the group is superseded. */
  const heal = () => seedLintProposals([], { wikiDir: root, wikiName: W, push: false, readFile: async (abs) => Bun.file(abs).text().catch(() => null) });

  beforeEach(async () => {
    root = await testTempDir(path.join(tmpdir(), "lint-heal-"));
    await Bun.write(path.join(root, "plans/a.mdx"), ORIG_A);
    await Bun.write(path.join(root, "plans/b.mdx"), ORIG_B);
    await Bun.write(path.join(root, "log.md"), "# Log\n");
    await g("init", "-q", "-b", "main");
    await g("config", "user.email", "t@example.invalid");
    await g("config", "user.name", "t");
    await g("add", "-A");
    await g("commit", "-q", "-m", "seed");
    // [approved, draft]: an Accept claimed the group, put b back and died
    // before it settled a (a restart, a mark that threw).
    await insertWikiProposal(row("plans/a.mdx", ORIG_A, DRAFT_A));
    await insertWikiProposal(row("plans/b.mdx", ORIG_B, DRAFT_B));
    await approveWikiProposalGroup(W, G);
    await revertWikiProposalToDraft((await listWikiProposalsByGroup(W, G)).find((r) => r.targetPath === "plans/b.mdx")!.id);
    expect(await statuses()).toEqual([["plans/a.mdx", "approved"], ["plans/b.mdx", "draft"]]);
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("with no lease held, the stranded approved row is retired with its draft", async () => {
    const out = await heal();
    expect(await statuses()).toEqual([["plans/a.mdx", "stale"], ["plans/b.mdx", "stale"]]);
    expect(out).toMatchObject({ staled: 2, settled: 0, held: 0 });
    // The lease is released: a verb can claim the group after it.
    expect(await claimWikiProposalGroupLease(W, G, "accept")).toBeString();
  });

  test("a stranded row whose page already carries its draft is settled applied, logged and committed — not retired", async () => {
    await Bun.write(path.join(root, "plans/a.mdx"), DRAFT_A);
    const out = await heal();
    expect(await statuses()).toEqual([["plans/a.mdx", "applied"], ["plans/b.mdx", "stale"]]);
    expect(out).toMatchObject({ staled: 1, settled: 1, held: 0 });
    expect(await Bun.file(path.join(root, "log.md")).text()).toContain("1 page: plans/a.mdx");
    expect((await g("log", "-1", "--format=%s")).stdout).toBe(`[lint] fix: 1 page (${G})`);
    expect((await g("status", "--porcelain")).stdout).toBe("");
  });

  test("with a live lease held, the group is left whole and keeps its key", async () => {
    const token = await claimWikiProposalGroupLease(W, G, "accept");
    const out = await heal();
    expect(await statuses()).toEqual([["plans/a.mdx", "approved"], ["plans/b.mdx", "draft"]]);
    expect(out).toMatchObject({ staled: 0, settled: 0, held: 1 });
    // The holder's lease is untouched.
    expect(await renewWikiProposalGroupLease(W, G, token!)).toBe(true);
  });

  /**
   * F35 fix round 2: the self-heal's lease is not renewed, so it can lapse
   * while the self-heal runs, and another process can claim the group. The
   * hook lapses it (expires_at in the past) and claims it for an Accept at the
   * self-heal's first read of the written page, before its write section.
   */
  test("a self-heal whose lease lapsed and was claimed elsewhere settles nothing and logs nothing", async () => {
    await Bun.write(path.join(root, "plans/a.mdx"), DRAFT_A);
    let other: string | null = null;
    const out = await seedLintProposals([], {
      wikiDir: root,
      wikiName: W,
      push: false,
      readFile: async (abs) => {
        if (other === null && abs.endsWith("plans/a.mdx")) {
          await getDb()`UPDATE wiki_proposal_group_leases SET expires_at = now() - interval '1 second' WHERE scope = ${W} AND group_key = ${G}`;
          other = await claimWikiProposalGroupLease(W, G, "accept");
        }
        return Bun.file(abs).text().catch(() => null);
      },
    });
    expect(other).toBeString();
    // No row moved to `applied` (or `stale`), and log.md is as seeded.
    expect(await statuses()).toEqual([["plans/a.mdx", "approved"], ["plans/b.mdx", "draft"]]);
    expect(await Bun.file(path.join(root, "log.md")).text()).toBe("# Log\n");
    expect(out).toMatchObject({ staled: 0, settled: 0, held: 1 });
    // The other holder's lease is untouched.
    expect(await renewWikiProposalGroupLease(W, G, other!)).toBe(true);
  });

  test("a self-heal that cannot write log.md settles no row applied and retires none", async () => {
    await Bun.write(path.join(root, "plans/a.mdx"), DRAFT_A);
    const logPath = path.join(root, "log.md");
    await chmod(logPath, 0o000);
    try {
      const out = await heal();
      expect(await statuses()).toEqual([["plans/a.mdx", "approved"], ["plans/b.mdx", "draft"]]);
      expect(out).toMatchObject({ staled: 0, settled: 0 });
    } finally {
      await chmod(logPath, 0o644);
    }
    expect(await Bun.file(logPath).text()).toBe("# Log\n");
    expect((await g("log", "-1", "--format=%s")).stdout).toBe("seed");
  });

  test("while git waits for a person, a self-heal over a written page settles, retires and logs nothing; the next pass does", async () => {
    await openConflict(root, "plans/b.mdx", "merge");
    await Bun.write(path.join(root, "plans/a.mdx"), DRAFT_A);
    expect(await heal()).toMatchObject({ staled: 0, settled: 0 });
    expect(await statuses()).toEqual([["plans/a.mdx", "approved"], ["plans/b.mdx", "draft"]]);
    expect(await Bun.file(path.join(root, "log.md")).text()).toBe("# Log\n");
    expect((await g("merge", "--abort")).code).toBe(0);
    expect(await heal()).toMatchObject({ staled: 1, settled: 1 });
  });

  test.each(["approved", "draft"])("S7 a paused rebase has not replayed the written page yet, its row is `%s`: a self-heal leaves the group; the next pass settles it", async (status) => {
    await Bun.write(path.join(root, "aside.md"), "# Aside\n");
    await g("add", "aside.md");
    await g("commit", "-qm", "seed");
    await openConflict(root, "aside.md", "rebase", async () => {
      await Bun.write(path.join(root, "plans/a.mdx"), DRAFT_A);
      await g("commit", "-qam", "landed");
    });
    if (status === "draft") await revertWikiProposalToDraft((await listWikiProposalsByGroup(W, G)).find((r) => r.status === "approved")!.id);
    expect(await Bun.file(path.join(root, "plans/a.mdx")).text()).toBe(ORIG_A);
    const out = await heal();
    expect(await statuses()).toEqual([["plans/a.mdx", status], ["plans/b.mdx", "draft"]]);
    expect(out).toMatchObject({ staled: 0, settled: 0 });
    expect(await Bun.file(path.join(root, "log.md")).text()).toBe("# Log\n");
    expect((await g("rebase", "--skip")).code).toBe(0);
    expect(await heal()).toMatchObject({ staled: 1, settled: 1 });
    expect(await statuses()).toEqual([["plans/a.mdx", "applied"], ["plans/b.mdx", "stale"]]);
  });

  test("the stale write is fenced on the lease token: a token that no longer holds the group retires nothing", async () => {
    expect(await markLintGroupStale(W, G, crypto.randomUUID())).toBe(0);
    const old = await claimWikiProposalGroupLease(W, G, "self-heal", 1);
    await Bun.sleep(20);
    expect(await markLintGroupStale(W, G, old!)).toBe(0);
    expect(await statuses()).toEqual([["plans/a.mdx", "approved"], ["plans/b.mdx", "draft"]]);
  });

  // F35 class check: the self-heal rows of the group verbs × lease × log table
  // (`src/gardener/CLAUDE.md`). `lapse` expires the self-heal's lease in the DB.
  const lapse = () => getDb()`UPDATE wiki_proposal_group_leases SET expires_at = now() - interval '1 second' WHERE scope = ${W} AND group_key = ${G}`;
  const logEntries = async (page: string) => (await Bun.file(path.join(root, "log.md")).text()).split(page).length - 1;
  const commitsOf = async (page: string) =>
    (await g("log", "--format=%s", "--", page)).stdout.split("\n").filter((l) => l && l !== "seed").length;

  test("S2 a log append that throws (log.md 0444): nothing settled, retired or committed; the group keeps its rows live", async () => {
    await Bun.write(path.join(root, "plans/a.mdx"), DRAFT_A);
    const logPath = path.join(root, "log.md");
    await chmod(logPath, 0o444);
    try {
      const out = await heal();
      expect(out).toMatchObject({ staled: 0, settled: 0 });
    } finally {
      await chmod(logPath, 0o644);
    }
    expect(await statuses()).toEqual([["plans/a.mdx", "approved"], ["plans/b.mdx", "draft"]]);
    expect(await commitsOf("plans/a.mdx")).toBe(0);
  });

  test("S5 lease gone after the log entry, before the settle CAS: logged and committed once, nothing settled (held); the next pass settles without logging again", async () => {
    await Bun.write(path.join(root, "plans/a.mdx"), DRAFT_A);
    let lapsed = false;
    const out = await seedLintProposals([], {
      wikiDir: root,
      wikiName: W,
      push: false,
      readFile: async (abs) => {
        // The append reads log.md after the lease check passed.
        if (!lapsed && abs.endsWith("log.md")) {
          lapsed = true;
          await lapse();
        }
        return Bun.file(abs).text().catch(() => null);
      },
    });
    expect(lapsed).toBe(true);
    expect(out).toMatchObject({ staled: 0, settled: 0, held: 1 });
    expect(await statuses()).toEqual([["plans/a.mdx", "approved"], ["plans/b.mdx", "draft"]]);
    expect([await logEntries("plans/a.mdx"), await commitsOf("plans/a.mdx")]).toEqual([1, 1]);
    const again = await heal();
    expect(again).toMatchObject({ staled: 1, settled: 1, held: 0 });
    expect(await statuses()).toEqual([["plans/a.mdx", "applied"], ["plans/b.mdx", "stale"]]);
    expect([await logEntries("plans/a.mdx"), await commitsOf("plans/a.mdx")]).toEqual([1, 1]);
  });

  test("S6 lease gone before the stale CAS with nothing to settle: no row moves and the group answers held", async () => {
    let lapsed = false;
    const out = await seedLintProposals([], {
      wikiDir: root,
      wikiName: W,
      push: false,
      readFile: async (abs) => {
        if (!lapsed && abs.endsWith("plans/b.mdx")) {
          lapsed = true;
          await lapse();
        }
        return Bun.file(abs).text().catch(() => null);
      },
    });
    expect(lapsed).toBe(true);
    expect(out).toMatchObject({ staled: 0, settled: 0, held: 1 });
    expect(await statuses()).toEqual([["plans/a.mdx", "approved"], ["plans/b.mdx", "draft"]]);
  });
});

describe("auto-add: the claim, the hold and the way back", () => {
  let n = 0;
  async function seed(status: WikiProposalStatus, autoMeta: object | null = null, over: Partial<InsertWikiProposalParams> = {}) {
    const row = (await insertWikiProposal(makeProposal({ topicKey: `auto-add-${++n}`, kind: "source", mode: "create", status, ...over })))!;
    if (autoMeta) await getDb()`UPDATE wiki_proposals SET auto_meta = ${getDb().json(autoMeta as any)} WHERE id = ${row.id}`;
    return row.id;
  }
  const get = async (id: string) => (await getWikiProposalById(id))!;

  test("the claim marks the row in one step, drops an old hold, and only takes a new, ungrouped source draft", async () => {
    const id = await seed("draft", { held: { reason: "r", at: 1 } });
    expect(await claimAutoAdd(id, 1_800_000_000_123)).toMatchObject({ id, status: "approved", autoMeta: { addedAt: 1_800_000_000_123, hashes: [] }, autoHeld: null });
    expect(await claimAutoAdd(id, 2)).toBeNull();
    for (const [status, over] of [["approved", {}], ["rejected", {}], ["draft", { mode: "update" }], ["draft", { kind: "concept" }], ["draft", { groupKey: "g" }], ["draft", { wikiName: "w" }]] as const) {
      const other = await seed(status, null, over);
      expect(await claimAutoAdd(other, 2)).toBeNull();
      expect(await get(other)).toMatchObject({ status, autoMeta: null });
    }
  });

  test("two claims at once: one wins", async () => {
    const id = await seed("draft");
    const won = (await Promise.all([claimAutoAdd(id, 1), claimAutoAdd(id, 2)])).filter(Boolean);
    expect(won).toHaveLength(1);
  });

  test("a hold is kept on a draft only, and an approve by hand of a held draft is not marked as auto-added", async () => {
    const id = await seed("draft");
    expect(await holdAutoAdd(id, "why", 1_800_000_000_123)).toBe(true);
    expect(await get(id)).toMatchObject({ status: "draft", autoMeta: null, autoHeld: { reason: "why", at: 1_800_000_000_123 } });
    expect(await saveAutoPageHash(id, "h")).toBe(false);
    for (const status of ["approved", "applied", "rejected"] as const) {
      const other = await seed(status, { addedAt: 5, hashes: ["h"] });
      expect(await holdAutoAdd(other, "why", 1)).toBe(false);
      expect((await get(other)).autoMeta).toEqual({ addedAt: 5, hashes: ["h"] });
    }
  });

  test("a claim is given back only by the run that holds it", async () => {
    const id = await seed("approved", { addedAt: 1_800_000_000_123, hashes: ["h"] });
    expect(await releaseAutoAdd(id, 1_800_000_000_122, "why", 9)).toBe(false);
    expect(await get(id)).toMatchObject({ status: "approved", autoMeta: { hashes: ["h"] } });
    expect(await releaseAutoAdd(id, 1_800_000_000_123, "why", 9)).toBe(true);
    expect(await get(id)).toMatchObject({ status: "draft", resolvedAt: null, autoMeta: null, autoHeld: { reason: "why", at: 9 } });
    const click = await seed("approved");
    expect(await releaseAutoAdd(click, 1, "why", 9)).toBe(false);
    const applied = await seed("applied", { addedAt: 1, hashes: ["h"] });
    expect(await releaseAutoAdd(applied, 1, "why", 9)).toBe(false);
  });

  test("a run whose claim was taken over saves no hash, and so writes no page", async () => {
    const id = await seed("approved", { addedAt: 100, hashes: [] });
    const { botName } = await get(id);
    await takeStrandedAutoAdd(botName, 1_800_000_000_123, 500);
    expect(await saveAutoPageHash(id, "late", 100)).toBe(false);
    expect(await saveAutoPageHash(id, "h", 1_800_000_000_123)).toBe(true);
    expect((await get(id)).autoMeta!.hashes).toEqual(["h"]);
  });

  test("a person's Approve drops the mark an earlier auto-add left on the draft", async () => {
    const id = await seed("draft");
    await claimAutoAdd(id, 100);
    await revertWikiProposalToDraft(id);
    expect(await approveWikiProposal(id)).toMatchObject({ status: "approved", autoMeta: null, autoHeld: null });
    expect(await takeStrandedAutoAdd((await get(id)).botName, 1_800_000_000_123, 500)).toBeNull();
  });

  test("Approve clears what auto-add held the draft for", async () => {
    const id = await seed("draft", { held: { reason: "r", at: 1 } });
    expect(await approveWikiProposal(id)).toMatchObject({ status: "approved", autoHeld: null });
    expect((await get(id)).autoHeld).toBeNull();
    expect(await approveWikiProposal(id)).toBeNull();
  });

  test("Approve that cannot clear the mark leaves the draft as it was", async () => {
    const id = await seed("draft", { addedAt: 1, hashes: ["h"] });
    await getDb().unsafe("ALTER TABLE wiki_proposals ADD CONSTRAINT keep_mark CHECK (auto_meta IS NOT NULL) NOT VALID");
    try {
      expect(await approveWikiProposal(id).catch(() => "threw")).toBe("threw");
      expect(await get(id)).toMatchObject({ status: "draft", autoMeta: { addedAt: 1 } });
    } finally {
      await getDb().unsafe("ALTER TABLE wiki_proposals DROP CONSTRAINT keep_mark");
    }
  });

  test("Approve works on a database without migration 101", async () => {
    const id = await seed("draft");
    await getDb().unsafe("ALTER TABLE wiki_proposals DROP COLUMN auto_meta");
    try {
      await replaceTestDbPool(); // the open connections hold plans with the column
      expect(await approveWikiProposal(id)).toMatchObject({ id, status: "approved" });
    } finally {
      await getDb().unsafe("ALTER TABLE wiki_proposals ADD COLUMN IF NOT EXISTS auto_meta JSONB");
      await replaceTestDbPool();
    }
  });

  test("only a row this bot's auto-add claimed long enough ago is taken over, once, with its hashes", async () => {
    const old = await seed("approved", { addedAt: 100, hashes: ["h1", "h2"] });
    await seed("approved", { addedAt: 500, hashes: [] }); // too young
    await seed("approved"); // a person's click
    await seed("draft", { held: { reason: "r", at: 1 } });
    await seed("applied", { addedAt: 100, hashes: ["h"] });
    await seed("approved", { addedAt: 100, hashes: [] }, { botName: "otherbot" });
    await seed("approved", { addedAt: 100, hashes: [] }, { wikiName: "w" });
    const { botName } = await get(old);
    const taken = await Promise.all([takeStrandedAutoAdd(botName, 1_800_000_000_123, 500), takeStrandedAutoAdd(botName, 1_800_000_000_124, 500)]);
    expect(taken.filter(Boolean)).toHaveLength(1);
    expect(taken.find(Boolean)).toMatchObject({ id: old, status: "approved", autoMeta: { hashes: ["h1", "h2"] } });
    expect((await get(old)).autoMeta!.addedAt).toBeGreaterThanOrEqual(1_800_000_000_123);
    expect(await takeStrandedAutoAdd(botName, 1_800_000_000_125, 500)).toBeNull();
  });

  test("the shelf's rows: added since, being added, or with an undo begun, newest first", async () => {
    const at = (addedAt: number, more: object = {}) => ({ addedAt, hashes: ["h"], ...more });
    const undo = { logEntry: "x", logEntriesBefore: 0, pages: {} };
    const seedAt = (status: WikiProposalStatus, meta: object | null) => seed(status, meta, { targetPath: `sources/${crypto.randomUUID()}.mdx` });
    const edge = await seedAt("applied", at(1_800_000_000_000));
    const newest = await seedAt("applied", at(1_800_000_000_001));
    const begun = await seedAt("applied", at(5, { undo }));
    const claimed = await seedAt("approved", at(4));
    await seedAt("applied", at(1_799_999_999_999));
    await seedAt("rejected", at(1_800_000_000_002, { undo: { ...undo, finishedAt: 1 } }));
    await seedAt("applied", null);
    await seedAt("approved", null);
    await seedAt("draft", { held: { reason: "why", at: 1_800_000_000_003 } });
    // A row of a standalone wiki that has the bot's name.
    await seed("applied", at(1_800_000_000_004), { wikiName: "w", targetPath: "sources/other-wiki.mdx" });
    const { botName } = await get(edge);
    expect((await listAutoAdded(botName, 1_800_000_000_000)).map((r) => r.id)).toEqual([newest, edge, begun, claimed]);
    expect(await listAutoAdded("other", 0)).toEqual([]);
  });

  test("the other rows: every source row of the bot, and live rows of any kind", async () => {
    const me = await seed("draft");
    const { botName } = await get(me);
    for (const status of ["draft", "approved", "applied", "rejected", "stale", "error"] as const) await seed(status, null, { targetPath: `sources/${status}.mdx` });
    await seed("draft", null, { kind: "concept", targetPath: "concepts/live.md" });
    await seed("applied", null, { kind: "concept", targetPath: "concepts/done.md" });
    await seed("draft", null, { botName: "otherbot", targetPath: "sources/other-bot.mdx" });
    await seed("draft", null, { wikiName: "w", targetPath: "sources/other-wiki.mdx" });
    const rows = await listOtherRowsForAutoAdd(botName, me);
    expect(rows.map((r) => r.targetPath).sort()).toEqual(["concepts/live.md", ...["applied", "approved", "draft", "error", "rejected", "stale"].map((s) => `sources/${s}.mdx`)]);
    expect(rows[0]!.sourceDocs).toEqual((await get(me)).sourceDocs);
  });
});

describe("page hashes of a row added with no click", () => {
  const PAGE = "sources/Fixture.mdx";
  async function seed(status: WikiProposalStatus, autoMeta: object | null, over: Partial<InsertWikiProposalParams> = {}) {
    const row = (await insertWikiProposal(makeProposal({ topicKey: "auto", kind: "source", targetPath: PAGE, status, ...over })))!;
    const sql = getDb();
    if (autoMeta) await sql`UPDATE wiki_proposals SET auto_meta = ${sql.json(autoMeta as any)} WHERE id = ${row.id}`;
    return row.id;
  }
  const hashesOf = async (id: string) => (await getWikiProposalById(id))!.autoMeta?.hashes;

  test("own page: saved on a marked, claimed row, once per content", async () => {
    const id = await seed("approved", { addedAt: 5 });
    expect(await saveAutoPageHash(id, "h1")).toBe(true);
    expect(await saveAutoPageHash(id, "h2")).toBe(true);
    expect(await saveAutoPageHash(id, "h1")).toBe(true);
    expect((await getWikiProposalById(id))!.autoMeta).toEqual({ addedAt: 5, hashes: ["h2", "h1"] });
  });

  test("own page: refused on a row with no mark or no claim", async () => {
    const unmarked = await seed("approved", null);
    const draft = await seed("draft", { addedAt: 5 }, { topicKey: "auto-2" });
    const noTime = await seed("approved", { hashes: [] }, { topicKey: "auto-3" });
    for (const id of [unmarked, draft, noTime]) expect(await saveAutoPageHash(id, "h1")).toBe(false);
    expect((await getWikiProposalById(unmarked))!.autoMeta).toBeNull();
    expect(await hashesOf(draft)).toEqual([]);
  });

  test("undo: saved and finished on an applied, marked row only, and finished once", async () => {
    const undo = { logEntry: "## x\n- y", logEntriesBefore: 0, pages: { "concepts/A.md": "h9" } };
    const id = await seed("applied", { addedAt: 5, hashes: ["h1"] });
    expect(await finishAutoUndo(id, 8)).toBe(false);
    expect(await saveAutoUndo(id, undo)).toBe(true);
    expect((await getWikiProposalById(id))!.autoMeta).toEqual({ addedAt: 5, hashes: ["h1"], undo });
    expect(await finishAutoUndo(id, 1_800_000_000_123)).toBe(true);
    const row = (await getWikiProposalById(id))!;
    expect(row).toMatchObject({ status: "rejected", autoMeta: { undo: { ...undo, finishedAt: 1_800_000_000_123 } } });
    expect(row.resolvedAt).not.toBeNull();
    expect(await finishAutoUndo(id, 9)).toBe(false);
    expect(await saveAutoUndo(id, undo)).toBe(false);

    const unmarked = await seed("applied", null, { topicKey: "auto-2" });
    const claimed = await seed("approved", { addedAt: 5, undo }, { topicKey: "auto-3" });
    for (const other of [unmarked, claimed]) expect(await saveAutoUndo(other, undo)).toBe(false);
    expect(await finishAutoUndo(claimed, 9)).toBe(false);
  });

  test("own page: refused on an update, whose page existed before muninn", async () => {
    const id = await seed("approved", { addedAt: 5 }, { mode: "update", baseHash: "h0" });
    expect(await saveAutoPageHash(id, "h1")).toBe(false);
    expect(await hashesOf(id)).toEqual([]);
  });

  test("linked page: a new hash joins only when the page still matched a recorded one", async () => {
    for (const status of ["approved", "applied"] as const) {
      const id = await seed(status, { addedAt: 5, hashes: ["h1"] }, { topicKey: `auto-${status}`, targetPath: `sources/${status}.mdx` });
      expect(await addAutoPageHash("jarvis", `sources/${status}.mdx`, "edited by hand", "h3")).toBe(false);
      expect(await hashesOf(id)).toEqual(["h1"]);
      expect(await addAutoPageHash("jarvis", `sources/${status}.mdx`, "h1", "h2")).toBe(true);
      expect(await hashesOf(id)).toEqual(["h1", "h2"]);
      await addAutoPageHash("jarvis", `sources/${status}.mdx`, "h2", "h1");
      expect(await hashesOf(id)).toEqual(["h2", "h1"]);
    }
  });

  test("linked page: a settled row that is not on the shelf is left alone", async () => {
    for (const status of ["draft", "rejected", "stale", "error"] as const) {
      const id = await seed(status, { addedAt: 5, hashes: ["h1"] }, { topicKey: `auto-${status}` });
      await addAutoPageHash("jarvis", PAGE, "h1", "h2");
      expect(await hashesOf(id)).toEqual(["h1"]);
    }
  });

  test("linked page: a row keyed by wiki name is found under that name, not its bot's", async () => {
    const id = await seed("applied", { addedAt: 5, hashes: ["h1"] }, { wikiName: "notes" });
    await addAutoPageHash("jarvis", PAGE, "h1", "h2");
    expect(await hashesOf(id)).toEqual(["h1"]);
    await addAutoPageHash("notes", PAGE, "h1", "h2");
    expect(await hashesOf(id)).toEqual(["h1", "h2"]);
  });

  test("linked page: another page, another wiki and an unmarked row are left alone", async () => {
    const id = await seed("applied", { addedAt: 5, hashes: ["h1"] });
    const unmarked = await seed("applied", null, { topicKey: "auto-2" });
    await addAutoPageHash("jarvis", "sources/Other.mdx", "h1", "h2");
    await addAutoPageHash("capra", PAGE, "h1", "h2");
    expect(await hashesOf(id)).toEqual(["h1"]);
    await addAutoPageHash("jarvis", PAGE, "h1", "h2");
    expect(await hashesOf(id)).toEqual(["h1", "h2"]);
    expect((await getWikiProposalById(unmarked))!.autoMeta).toBeNull();
  });
});

test("listSourcePageDocs: the first document of the bot's own source rows, in every status, newest first", async () => {
  const doc = (title: string) => ({ collection: "youtube-summaries", docId: `ships/${title}.md`, title, url: `https://${title}` });
  const add = async (topicKey: string, more: Partial<InsertWikiProposalParams>, age: number, status = "applied") => {
    const row = await insertWikiProposal(makeProposal({ topicKey, kind: "source", sourceDocs: [doc(topicKey), doc("second")], ...more }));
    await getDb()`UPDATE wiki_proposals SET status = ${status}, created_at = now() - make_interval(days => ${age}) WHERE id = ${row!.id}`;
  };
  await add("older", {}, 2);
  await add("newer", {}, 1, "rejected");
  await add("concept", { kind: "concept" }, 1);
  await add("other-bot", { botName: "other" }, 1);
  await add("other-wiki", { wikiName: "notes" }, 1);
  await add("no-document", { sourceDocs: [] }, 1);
  expect((await listSourcePageDocs("jarvis")).map((d) => d.title)).toEqual(["newer", "older"]);
});

describe("listSourcePagesAdded", () => {
  const day = (d: number) => Date.UTC(2026, 5, 1) + d * 86_400_000;
  const bot = makeProposal().botName;
  const seed = async (name: string, status: WikiProposalStatus, saved: number, added: number | null, over: Partial<InsertWikiProposalParams> = {}) => {
    const row = (await insertWikiProposal(makeProposal({
      topicKey: `day-${name}`, targetPath: `sources/${name}.md`, kind: "source", mode: "create", status,
      sourceDocs: [{ collection: "videos", docId: name, title: name, url: "https://example.com" }], ...over,
    })))!;
    await getDb()`UPDATE wiki_proposals SET created_at = ${new Date(day(saved))}, resolved_at = ${added === null ? null : new Date(day(added))} WHERE id = ${row.id}`;
  };
  const names = async (by?: "added" | "saved", from = 9) => (await listSourcePagesAdded(bot, day(from), day(from + 1), by)).map((r) => [r.targetPath.slice(8, -3), r.status, Math.round((r.addedAt - day(0)) / 8_640_000) / 10]);

  test("by when a page was added, or by when it was saved, then also what has no page", async () => {
    await seed("both", "applied", 9.5, 9.6);
    await seed("saved-before", "applied", 5, 9.2);
    await seed("added-after", "applied", 9.1, 12);
    await seed("waits", "draft", 9, null);
    await seed("refused", "rejected", 9.3, 9.4);
    await seed("next-day", "draft", 10, null);
    await seed("a-topic", "applied", 9.5, 9.5, { kind: "concept", targetPath: "concepts/a-topic.md" });
    await seed("in-another-wiki", "applied", 9.5, 9.5, { wikiName: "meadow" });
    expect(await names()).toEqual([["both", "applied", 9.6], ["saved-before", "applied", 9.2]]);
    expect(await names("saved")).toEqual([["both", "applied", 9.5], ["refused", "rejected", 9.3], ["added-after", "applied", 9.1], ["waits", "draft", 9]]);
  });

  test("a document drafted again is one save, on its first day, with the page it has now", async () => {
    const doc = (docId: string, collection = "videos") => ({ sourceDocs: [{ collection, docId, title: "", url: "https://example.com" }] });
    await seed("crane-stale", "stale", 9.1, 9.9, doc("crane"));
    await seed("crane-page", "applied", 12.1, 12.2, doc("crane"));
    await seed("tide-page", "applied", 9.2, 9.3, doc("tide"));
    await seed("tide-refused", "rejected", 12.3, 12.4, doc("tide"));
    await seed("lamp-first", "rejected", 9.3, 9.4, doc("lamp"));
    await seed("lamp-second", "draft", 12.5, null, doc("lamp"));
    await seed("other-crane", "applied", 12.6, 12.7, doc("crane", "articles"));
    await seed("no-document", "draft", 9.4, null, { sourceDocs: [] });
    await seed("nor-this", "draft", 9.5, null, { sourceDocs: [] });
    expect(await names("saved")).toEqual([
      ["nor-this", "draft", 9.5], ["no-document", "draft", 9.4], ["lamp-second", "draft", 9.3], ["tide-page", "applied", 9.2], ["crane-page", "applied", 9.1],
    ]);
    expect(await names("saved", 12)).toEqual([["other-crane", "applied", 12.6]]);
  });
});
