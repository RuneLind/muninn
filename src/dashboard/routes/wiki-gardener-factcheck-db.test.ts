/**
 * The gate's fact-check lock when the marks read fails (architecture review
 * 2026-10, finding 31), against the REAL test database and a temp bot wiki:
 *
 *  - `GET /api/wiki/proposals` says the fact-check status is unknown, per card
 *    and for the listing, instead of serving `factcheck: null` as if no check
 *    existed — and still answers 200 (never a failed listing).
 *  - A missing `summary_factchecks` table (migration 079 not run) still means
 *    "no checks", not "unknown".
 *  - `POST …/:id/approve` re-checks the lock itself before the draft→approved
 *    CAS, so a stale tab or a failed listing cannot approve a draft built
 *    without the current check.
 *
 * And, over the same setup, that an approve keeps the page hashes undo reads,
 * the undo route itself, its check before the click, and the shelf.
 *
 * Its own `bun test` link in the `test` and `test:db` chains.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { getDb } from "../../db/client.ts";
import { setupTestDb } from "../../test/setup-db.ts";
import { testTempDir } from "../../test/temp-dir.ts";
import { getLiveTopicKeys, getWikiProposalById, insertWikiProposal, type WikiProposal } from "../../db/wiki-proposals.ts";
import type { ShelfPage } from "../../gardener/shelf.ts";
import { getSourceDraftAttempts, recordSourceDraftAttempt } from "../../db/source-draft-attempts.ts";
import { upsertSummaryFactcheck } from "../../db/summary-factchecks.ts";
import { __resetWikiRegistryForTest, __setWikiRegistryForTest } from "../../wiki/registry-memo.ts";
import { __resetWikiCacheForTest } from "../../wiki/store.ts";
import { __setReadonlyWikiRootsForTest } from "../../wiki/readonly.ts";
import { sha256 } from "../../gardener/util.ts";
import { openConflict } from "../../test/git-conflict.ts";
import { runGit } from "../../wiki/commit.ts";
import type { BotConfig } from "../../bots/config.ts";
import {
  DEFAULT_BACKLOG_ROUTE_DEPS,
  __setBotsForTest,
  __setFactcheckMarkReadsForTest,
  registerWikiGardenerRoutes,
} from "./wiki-gardener-routes.ts";

setupTestDb();

const BOT = "fcbot";
const COLLECTION = "youtube-summaries";
const DOC = "2026-10-01-fixture-talk.md";
const ANSWER = "### ❌ Claim 1/1 — Synthesized fixture claim\n\nWrong.\n";
const JSON_POST = { method: "POST", headers: { "content-type": "application/json" }, body: "{}" };

let root: string;

beforeAll(async () => {
  root = await testTempDir(path.join(tmpdir(), "wiki-fc-gate-"));
  __setReadonlyWikiRootsForTest();
  __setWikiRegistryForTest([{ name: BOT, root, source: "bot", collections: ["wiki"] }]);
  __setBotsForTest([{ name: BOT, dir: root, wikiDir: root } as unknown as BotConfig]);
});

afterEach(() => {
  __setFactcheckMarkReadsForTest(null);
  claimed = [];
});

afterAll(async () => {
  __setBotsForTest(null);
  __resetWikiRegistryForTest();
  __resetWikiCacheForTest();
  await rm(root, { recursive: true, force: true });
});

/** A create-mode source draft built WITHOUT the saved check (no carried sha). */
async function seedSourceDraft(carriedSha?: string): Promise<WikiProposal> {
  const p = await insertWikiProposal({
    botName: BOT,
    topicKey: "fixture-talk",
    kind: "source",
    mode: "create",
    targetPath: "sources/Fixture Talk.mdx",
    baseHash: null,
    draft: "---\ntitle: Fixture Talk\ntype: source\n---\n\n# Fixture Talk\n\nSynthesized fixture body.\n",
    sourceDocs: [
      {
        collection: COLLECTION,
        docId: DOC,
        title: "Fixture talk",
        url: "https://example.invalid/talk",
        ...(carriedSha ? { factcheckSha256: carriedSha } : {}),
      },
    ],
  });
  if (!p) throw new Error("fixture proposal not inserted");
  return p;
}

async function saveCheck(): Promise<void> {
  await upsertSummaryFactcheck({
    collection: COLLECTION,
    docId: DOC,
    url: "https://example.invalid/talk",
    bodySha256: "0".repeat(64),
    answer: ANSWER,
    claims: [{ index: 1, title: "Synthesized fixture claim", verdict: "❌", outcome: "verified", sources: [] }],
    botName: BOT,
  });
}

/** Ids that reached the draft→approved CAS. The CAS answers null (as if the row
 *  had moved), so no test runs the apply — which would reindex a live huginn. */
let claimed: string[] = [];

function app(): Hono {
  const a = new Hono();
  registerWikiGardenerRoutes(a, {
    ...DEFAULT_BACKLOG_ROUTE_DEPS,
    approveProposal: async (id) => {
      claimed.push(id);
      return null;
    },
  });
  return a;
}

interface ListedCard {
  id: string;
  factcheck: { needsRedraft: boolean } | null;
  factcheckUnknown?: boolean;
}
async function list(): Promise<{ status: number; body: { proposals: ListedCard[]; factcheckUnavailable?: boolean } }> {
  const res = await app().request(`/api/wiki/proposals?wiki=${BOT}`);
  return { status: res.status, body: (await res.json()) as { proposals: ListedCard[]; factcheckUnavailable?: boolean } };
}

const failingRead = () => Promise.reject(new Error("connection reset by peer"));
const missingTable = () => Promise.reject(Object.assign(new Error('relation "summary_factchecks" does not exist'), { code: "42P01" }));

describe("GET /api/wiki/proposals — fact-check marks unavailable", () => {

  test("a failed marks read says so — per card and for the listing — and still answers 200", async () => {
    const p = await seedSourceDraft();
    __setFactcheckMarkReadsForTest({ list: failingRead });
    const { status, body } = await list();
    expect(status).toBe(200);
    expect(body.factcheckUnavailable).toBe(true);
    const card = body.proposals.find((c) => c.id === p.id)!;
    expect(card.factcheck).toBeNull();
    expect(card.factcheckUnknown).toBe(true);
  });

  test("a missing summary_factchecks table still means no checks, not unknown", async () => {
    const p = await seedSourceDraft();
    __setFactcheckMarkReadsForTest({ list: missingTable });
    const { status, body } = await list();
    expect(status).toBe(200);
    expect("factcheckUnavailable" in body).toBe(false);
    const card = body.proposals.find((c) => c.id === p.id)!;
    expect(card.factcheck).toBeNull();
    expect("factcheckUnknown" in card).toBe(false);
  });
});

describe("POST /api/wiki/proposals/:id/approve — the fact-check lock on the server", () => {
  test("a draft built without the current check is refused 409 before the CAS", async () => {
    const p = await seedSourceDraft();
    await saveCheck();
    const res = await app().request(`/api/wiki/proposals/${p.id}/approve`, JSON_POST);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; factcheck?: boolean };
    expect(body.factcheck).toBe(true);
    expect(body.error).toContain("fact-check");
    expect(claimed).toEqual([]);
    expect((await getWikiProposalById(p.id))?.status).toBe("draft");
  });

  test("a failed fact-check read refuses 503 before the CAS", async () => {
    const p = await seedSourceDraft();
    __setFactcheckMarkReadsForTest({ one: failingRead });
    const res = await app().request(`/api/wiki/proposals/${p.id}/approve`, JSON_POST);
    expect(res.status).toBe(503);
    expect(claimed).toEqual([]);
  });

  test("a draft carrying the current check reaches the CAS", async () => {
    const p = await seedSourceDraft(sha256(ANSWER));
    await saveCheck();
    await app().request(`/api/wiki/proposals/${p.id}/approve`, JSON_POST);
    expect(claimed).toEqual([p.id]);
  });

  test("a missing summary_factchecks table means no lock", async () => {
    const p = await seedSourceDraft();
    __setFactcheckMarkReadsForTest({ one: missingTable });
    await app().request(`/api/wiki/proposals/${p.id}/approve`, JSON_POST);
    expect(claimed).toEqual([p.id]);
  });
});

describe("page hashes through the real route", () => {
  const realFetch = globalThis.fetch;
  beforeAll(() => {
    globalThis.fetch = (async () => new Response("{}")) as unknown as typeof fetch; // the apply's reindex
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
  });
  const approve = async (id: string) => {
    const a = new Hono();
    registerWikiGardenerRoutes(a, DEFAULT_BACKLOG_ROUTE_DEPS);
    expect((await a.request(`/api/wiki/proposals/${id}/approve`, JSON_POST)).status).toBe(200);
  };

  test("a held draft keeps its reason through an Approve that git refuses, and is added once git is done", async () => {
    const wiki = await testTempDir(path.join(tmpdir(), "wiki-gate-conflict-"));
    __setBotsForTest([{ name: BOT, dir: wiki, wikiDir: wiki } as unknown as BotConfig]);
    try {
      await Bun.write(path.join(wiki, "aside.md"), "# Aside\n");
      for (const args of [["init", "-q", "-b", "main"], ["config", "user.email", "t@example.com"], ["config", "user.name", "T"], ["config", "commit.gpgsign", "false"], ["add", "aside.md"], ["commit", "-qm", "init"]]) {
        expect((await runGit(wiki, args)).code).toBe(0);
      }
      await openConflict(wiki, "aside.md", "merge");
      const grouped = await insertWikiProposal({
        botName: BOT, topicKey: "grouped", kind: "lint", mode: "update", targetPath: "aside.md", groupKey: "g1",
        baseHash: sha256(await Bun.file(path.join(wiki, "aside.md")).text()), draft: "---\nseries: s\n---\n\n# Aside\n", sourceDocs: [],
      });
      await getDb()`UPDATE wiki_proposals SET auto_meta = '{"held": {"reason": "why", "at": 1}}' WHERE id = ${grouped!.id}`;
      const p = await seedSourceDraft();
      await getDb()`UPDATE wiki_proposals SET auto_meta = '{"held": {"reason": "why", "at": 1}}' WHERE id = ${p.id}`;
      const a = new Hono();
      registerWikiGardenerRoutes(a, DEFAULT_BACKLOG_ROUTE_DEPS);
      const res = await a.request(`/api/wiki/proposals/${p.id}/approve`, JSON_POST);
      expect({ status: res.status, body: await res.json() }).toEqual({
        status: 409,
        body: { collision: true, git: true, error: expect.stringMatching(/^The wiki's git repository waits for a person: a git operation is in progress \(MERGE_HEAD\)/) },
      });
      expect(await getWikiProposalById(p.id)).toMatchObject({ status: "draft", autoHeld: { reason: "why", at: 1 } });
      const group = await a.request(`/api/wiki/proposals/group/g1/approve?wiki=${BOT}`, JSON_POST);
      expect({ status: group.status, body: await group.text() }).toEqual({ status: 409, body: expect.stringContaining("waits for a person") });
      expect((await getWikiProposalById(grouped!.id))!.autoHeld).toEqual({ reason: "why", at: 1 });

      expect((await runGit(wiki, ["merge", "--abort"])).code).toBe(0);
      await approve(p.id);
      expect(await getWikiProposalById(p.id)).toMatchObject({ status: "applied", autoHeld: null });
      expect((await runGit(wiki, ["status", "--porcelain"])).stdout).toBe("");
    } finally {
      __setBotsForTest([{ name: BOT, dir: root, wikiDir: root } as unknown as BotConfig]);
    }
  });

  test("a page that links from one added with no click keeps that one's hashes right", async () => {
    const sql = getDb();
    const shelf = "sources/Shelf Page.mdx";
    const before = "---\ntitle: Shelf Page\n---\n\n# Shelf Page\n";
    await Bun.write(path.join(root, shelf), before);
    const added = (await insertWikiProposal({ botName: BOT, topicKey: "shelf", kind: "source", mode: "create", targetPath: shelf, draft: before, sourceDocs: [], status: "applied" }))!;
    await sql`UPDATE wiki_proposals SET auto_meta = ${sql.json({ addedAt: 1, hashes: [sha256(before)] })} WHERE id = ${added.id}`;
    const p = await seedSourceDraft();
    await sql`UPDATE wiki_proposals SET related_pages = ${sql.json([{ title: "Shelf Page" }])} WHERE id = ${p.id}`;

    await approve(p.id);
    const after = await Bun.file(path.join(root, shelf)).text();
    expect(after).toContain("- [[Fixture Talk]]");
    expect((await getWikiProposalById(added.id))!.autoMeta!.hashes).toEqual([sha256(before), sha256(after)]);
    expect((await getWikiProposalById(p.id))!.autoMeta).toBeNull();
  });

  test("a marked row stores the hash of the page it wrote", async () => {
    const sql = getDb();
    const page = "sources/Marked Page.mdx";
    const draft = "---\ntitle: Marked Page\n---\n\n# Marked Page\n";
    const row = (await insertWikiProposal({ botName: BOT, topicKey: "marked", kind: "source", mode: "create", targetPath: page, draft, sourceDocs: [], status: "approved" }))!;
    await sql`UPDATE wiki_proposals SET auto_meta = ${sql.json({ addedAt: 1 })} WHERE id = ${row.id}`;
    await approve(row.id);
    const written = await Bun.file(path.join(root, page)).text();
    expect((await getWikiProposalById(row.id))!.autoMeta).toEqual({ addedAt: 1, hashes: [sha256(written)] });
  });
});

describe("POST /api/wiki/proposals/:id/undo", () => {
  const realFetch = globalThis.fetch;
  beforeAll(() => {
    globalThis.fetch = (async () => new Response("{}")) as unknown as typeof fetch; // the reindex
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
  });
  afterEach(() => __setReadonlyWikiRootsForTest());

  const undo = async (id: string, init: RequestInit = JSON_POST) => {
    const a = new Hono();
    registerWikiGardenerRoutes(a, DEFAULT_BACKLOG_ROUTE_DEPS);
    const res = await a.request(`/api/wiki/proposals/${id}/undo`, init);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const PAGE = "sources/Added Page.mdx";
  const LINKING = "concepts/Linking.md";
  /** An applied row with its page, and a page that links to it. */
  async function added(marked = true): Promise<string> {
    const text = "---\ntitle: Added Page\n---\n\n# Added Page\n";
    await Bun.write(path.join(root, PAGE), text);
    await Bun.write(path.join(root, LINKING), "---\ntitle: Linking\n---\n\nOn [[Added Page]].\n");
    const row = (await insertWikiProposal({ botName: BOT, topicKey: "added", kind: "source", mode: "create", targetPath: PAGE, draft: text, sourceDocs: [{ collection: COLLECTION, docId: DOC, title: "x", url: null as never }], status: "applied" }))!;
    const sql = getDb();
    if (marked) await sql`UPDATE wiki_proposals SET auto_meta = ${sql.json({ addedAt: Date.now(), hashes: [sha256(text)] })} WHERE id = ${row.id}`;
    return row.id;
  }

  test("undoes, and the document can be drafted again", async () => {
    const id = await added();
    await recordSourceDraftAttempt({ botName: BOT, collection: COLLECTION, docId: DOC, outcome: "drafted", degraded: false, reason: null, title: null, collidingPath: null, trigger: "capture", proposalId: id });
    expect((await getSourceDraftAttempts(BOT)).size).toBe(1);

    expect(await undo(id)).toEqual({ status: 200, body: { outcome: "undone", pages: [LINKING], commitReason: "not-a-repo", uncommitted: false } });
    expect(await Bun.file(path.join(root, PAGE)).exists()).toBe(false);
    expect(await Bun.file(path.join(root, LINKING)).text()).toContain("On **Added Page**.");
    expect(await getWikiProposalById(id)).toMatchObject({ status: "rejected", autoMeta: { undo: { pages: { [LINKING]: expect.any(String) } } } });
    expect((await getSourceDraftAttempts(BOT)).size).toBe(0);
    expect(await getLiveTopicKeys(BOT)).not.toContain("added");

    expect(await undo(id)).toEqual({ status: 200, body: { outcome: "already-undone" } });
  });

  test("a page approved by hand, or changed since, answers 409 with the reason", async () => {
    const byHand = await undo(await added(false));
    expect(byHand).toMatchObject({ status: 409, body: { outcome: "not-auto", error: expect.stringContaining("without a review") } });
    await getDb()`DELETE FROM wiki_proposals`;
    const id = await added();
    await Bun.write(path.join(root, PAGE), "mine");
    expect(await undo(id)).toMatchObject({ status: 409, body: { outcome: "edited" } });
    expect(await Bun.file(path.join(root, PAGE)).text()).toBe("mine");
    // A refusal, not a failure to try again.
    await getDb()`UPDATE wiki_proposals SET target_path = '../outside.md' WHERE id = ${id}`;
    expect(await undo(id)).toMatchObject({ status: 409, body: { outcome: "by-hand", error: expect.stringContaining("by hand") } });
  });

  const get = async (url: string) => {
    const a = new Hono();
    registerWikiGardenerRoutes(a, DEFAULT_BACKLOG_ROUTE_DEPS);
    const res = await a.request(url);
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const update = (topicKey: string, over: Partial<Parameters<typeof insertWikiProposal>[0]> = {}) =>
    insertWikiProposal({ botName: BOT, topicKey, kind: "concept", mode: "update", targetPath: LINKING, draft: "x", sourceDocs: [], status: "draft", ...over });

  test("the check names the pages undo edits and the drafts that will no longer fit, and changes nothing", async () => {
    const id = await added();
    const check = () => get(`/api/wiki/proposals/${id}/undo`);
    expect(await check()).toEqual({ status: 200, body: { outcome: "ready", pages: [LINKING], index: false, exists: true, waiting: [], begun: false } });
    await update("linking");
    await update("elsewhere", { targetPath: "concepts/Elsewhere.md" });
    await update("settled", { status: "rejected" });
    await update("the-page", { targetPath: PAGE });
    expect((await check()).body.waiting.sort()).toEqual([LINKING, PAGE]);
    await Bun.write(path.join(root, "index.md"), "- [[Added Page]]\n");
    __resetWikiCacheForTest();
    expect((await check()).body).toMatchObject({ pages: [LINKING], index: true });
    expect(await Bun.file(path.join(root, PAGE)).exists()).toBe(true);
    const row = (await getWikiProposalById(id))!;
    expect([row.status, row.autoMeta!.undo]).toEqual(["applied", undefined]);

    await getDb()`UPDATE wiki_proposals SET auto_meta = auto_meta || '{"undo": {"logEntry": "x", "logEntriesBefore": 0, "pages": {}}}' WHERE id = ${id}`;
    expect((await check()).body).toMatchObject({ outcome: "ready", begun: true });
    await Bun.write(path.join(root, PAGE), "mine");
    expect(await check()).toMatchObject({ status: 200, body: { outcome: "edited", reason: expect.stringContaining("changed") } });
    expect((await get("/api/wiki/proposals/nope/undo")).status).toBe(404);
  });

  test("the shelf: the pages added in the window, with a later check, and whether adding is on", async () => {
    const shelf = async () => (await get(`/api/wiki/gardener/added?wiki=${BOT}`)).body as { on: boolean; pages: ShelfPage[]; factcheckUnavailable?: boolean };
    const id = await added();
    await saveCheck();
    expect(await shelf()).toEqual({
      on: false,
      pages: [expect.objectContaining({ id, title: "Added Page", state: "added", linkedFrom: [{ title: "Linking", relPath: LINKING }], factcheck: { checkedAt: expect.any(Number), bad: 1, warn: 0 } })],
    });
    __setBotsForTest([{ name: BOT, dir: root, wikiDir: root, gardener: { autoApply: { collections: [COLLECTION] } } } as unknown as BotConfig]);
    __setFactcheckMarkReadsForTest({ list: async () => Promise.reject(new Error("down")) });
    try {
      expect(await shelf()).toMatchObject({ on: true, factcheckUnavailable: true, pages: [{ id, factcheck: null }] });
    } finally {
      __setBotsForTest([{ name: BOT, dir: root, wikiDir: root } as unknown as BotConfig]);
    }
    const text = await Bun.file(path.join(root, PAGE)).text();
    await rm(path.join(root, PAGE));
    expect((await shelf()).pages).toMatchObject([{ id, state: "gone", exists: false }]);
    await Bun.write(path.join(root, PAGE), text);
    // An undo that runs between the read of the rows and that of the pages.
    __setFactcheckMarkReadsForTest({ list: async () => (await undo(id), []) });
    expect((await shelf()).pages).toEqual([]);
    __setFactcheckMarkReadsForTest(null);
    expect((await shelf()).pages).toEqual([]);
    expect((await get("/api/wiki/gardener/added?wiki=nope")).body).toEqual({ on: false, pages: [] });
  });

  test("before migration 101 the shelf is empty, and another failure says so", async () => {
    const sql = getDb();
    await sql`ALTER TABLE wiki_proposals RENAME COLUMN auto_meta TO auto_meta_off`;
    try {
      expect(await get(`/api/wiki/gardener/added?wiki=${BOT}`)).toEqual({ status: 200, body: { on: false, pages: [] } });
    } finally {
      await sql`ALTER TABLE wiki_proposals RENAME COLUMN auto_meta_off TO auto_meta`;
    }
    await added();
    await sql`UPDATE wiki_proposals SET auto_meta = '{"addedAt": "soon"}'`;
    expect(await get(`/api/wiki/gardener/added?wiki=${BOT}`)).toMatchObject({ status: 500, body: { error: expect.stringContaining("could not be read") } });
  });

  test("a draft says on the listing why it was not added", async () => {
    const row = (await update("held"))!;
    await getDb()`UPDATE wiki_proposals SET auto_meta = '{"held": {"reason": "why", "at": 1}}' WHERE id = ${row.id}`;
    const held = async () => (await get(`/api/wiki/proposals?wiki=${BOT}`)).body.proposals.map((p: { held: unknown }) => p.held);
    expect(await held()).toEqual([{ reason: "why", at: 1 }]);
    await getDb()`UPDATE wiki_proposals SET status = 'rejected' WHERE id = ${row.id}`;
    expect(await held()).toEqual([null]);
  });

  test("a 409 names the pages, and how the commit went when the page was kept", async () => {
    const wrapped = await added();
    await Bun.write(path.join(root, LINKING), "---\ntitle: Linking\n---\n\nOn [the\npage](../sources/Added%20Page.mdx).\n");
    expect(await undo(wrapped)).toMatchObject({ status: 409, body: { outcome: "by-hand", pages: [LINKING] } });

    await getDb()`DELETE FROM wiki_proposals`;
    const id = await added();
    const write = Bun.write;
    // Someone saves the page just after undo cleaned the one that links to it.
    Bun.write = (async (file: string, data: string) => {
      const n = await write(file, data);
      if (file.endsWith(LINKING)) await write(path.join(root, PAGE), "mine");
      return n;
    }) as typeof Bun.write;
    try {
      expect(await undo(id)).toMatchObject({ status: 409, body: { outcome: "edited", commitReason: "not-a-repo", uncommitted: false } });
    } finally {
      Bun.write = write;
    }
    expect(await Bun.file(path.join(root, PAGE)).text()).toBe("mine");
  });

  test("a read-only wiki, a body that is not JSON, an unknown id", async () => {
    const id = await added();
    expect((await undo(id, { method: "POST" })).status).toBe(415);
    expect((await undo("nope")).status).toBe(404);
    expect((await undo("11111111-1111-1111-1111-111111111111")).status).toBe(404);
    __setReadonlyWikiRootsForTest([root]);
    expect(await undo(id)).toMatchObject({ status: 403, body: { readonly: true } });
    expect(await Bun.file(path.join(root, PAGE)).exists()).toBe(true);
  });
});
