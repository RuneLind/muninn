import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { rm, mkdir, writeFile, readFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  applyWikiProposal,
  applyWikiProposalGroup,
  GroupLogWriteError,
  insertLogEntry,
  reindexCollectionFor,
  draftTitle,
  commitMessageFor,
  logWriterFor,
  groupCommitMessageFor,
  updateBaseDrift,
  settleWrittenGroupRows,
  GroupGitWaitsError,
  type ApplyDeps,
  type PageHashes,
} from "./apply.ts";
import { commitWikiChange, __resetForTest as resetCommitQueue, type CommitWikiResult } from "../wiki/commit.ts";
import { runWikiWriteExclusive, __resetWikiWriteQueueForTest } from "../wiki/queue.ts";
import { sha256 } from "../utils/date-hash.ts";
import { buildWikiIndex } from "../wiki/store.ts";
import type { WikiProposal } from "../db/wiki-proposals.ts";
import { testTempDir } from "../test/temp-dir.ts";

const DRAFT_BODY = `---
type: concept
title: Context Compaction
aliases: [Compaction]
created: 2026-07-08
updated: 2026-07-08
tags: [agentic-coding]
sources: [https://example.com/a]
---

# Context Compaction

A technique for shrinking context.

## See also
- [[Harness Engineering]]`;

const INDEX_MD = [
  "# Index",
  "",
  "## Concepts",
  "",
  "### AI / Claude / Coding",
  "",
  "- [[Agent Loops]] — a",
  "",
  "### Health / Learning",
  "",
  "- [[Sleep]] — s",
  "",
].join("\n");

function makeProposal(overrides: Partial<WikiProposal> = {}): WikiProposal {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    botName: "jarvis",
    wikiName: null,
    topicKey: "context-compaction",
    groupKey: null,
    lintMeta: null,
    kind: "concept",
    mode: "create",
    targetPath: "concepts/Context Compaction.md",
    baseHash: null,
    draft: DRAFT_BODY,
    sourceDocs: [
      { collection: "youtube-summaries", docId: "a", title: "A", url: "https://example.com/a" },
      { collection: "x-articles", docId: "b", title: "B", url: "https://example.com/b" },
    ],
    rationale: null,
    containedLinks: null,
    relatedPages: null,
    status: "approved",
    createdAt: Date.now(),
    resolvedAt: null,
    ...overrides,
  };
}

describe("insertLogEntry", () => {
  const entry = "## [2026-07-08] create | Context Compaction\n- via wiki-gardener, 2 sources";

  test("creates a log with the header when missing", () => {
    const out = insertLogEntry(null, entry);
    expect(out).toBe(`# Activity Log\n\n${entry}\n`);
  });

  test("inserts AFTER the header and BEFORE the first ## [ entry", () => {
    const existing = `# Activity Log\n\n## [2026-07-07] ingest | old batch\n\nsome body text\n`;
    const out = insertLogEntry(existing, entry);
    const lines = out.split("\n");
    // Header first, then our new entry, then the pre-existing entry — in that order.
    expect(lines[0]).toBe("# Activity Log");
    const newIdx = lines.findIndex((l) => l === "## [2026-07-08] create | Context Compaction");
    const oldIdx = lines.findIndex((l) => l === "## [2026-07-07] ingest | old batch");
    expect(newIdx).toBeGreaterThan(0);
    expect(oldIdx).toBeGreaterThan(newIdx);
    // The header still precedes our new entry (not a literal top-of-file prepend).
    expect(newIdx).toBeGreaterThan(lines.indexOf("# Activity Log"));
  });

  test("appends after header when no ## [ entries exist yet", () => {
    const out = insertLogEntry("# Activity Log\n", entry);
    expect(out.startsWith("# Activity Log")).toBe(true);
    expect(out).toContain(entry);
  });
});

describe("commitMessageFor / logWriterFor by kind", () => {
  test("gardener concept/entity apply", () => {
    expect(commitMessageFor(makeProposal({ kind: "concept" }))).toBe("[gardener] apply: concepts/Context Compaction.md");
    expect(logWriterFor(makeProposal({ kind: "concept" }))).toBe("wiki-gardener");
  });
  test("source-drafter draft", () => {
    const p = makeProposal({ kind: "source", targetPath: "sources/RAG.mdx" });
    expect(commitMessageFor(p)).toBe("[source-drafter] draft: sources/RAG.mdx");
    expect(logWriterFor(p)).toBe("wiki-gardener");
  });
  test("consolidation synthesis apply", () => {
    const p = makeProposal({ kind: "synthesis", targetPath: "blogs/2026-07-24-saga.mdx" });
    expect(commitMessageFor(p)).toBe("[consolidation] apply: blogs/2026-07-24-saga.mdx");
    expect(logWriterFor(p)).toBe("consolidation-gardener");
  });
});

describe("applyWikiProposal", () => {
  let wikiDir: string;
  let reindexed: string[];
  let refreshed: number;

  function deps(overrides: Partial<ApplyDeps> = {}): ApplyDeps {
    return {
      wikiDir,
      now: () => Date.parse("2026-07-08T10:00:00Z"),
      readFile: async (absPath) => {
        try {
          return await readFile(absPath, "utf8");
        } catch {
          return null;
        }
      },
      writeFile: async (absPath, content) => {
        await mkdir(path.dirname(absPath), { recursive: true });
        await writeFile(absPath, content);
      },
      getWikiIndex: () => buildWikiIndex(wikiDir),
      refreshIndex: async () => {
        refreshed++;
      },
      reindex: async (collection) => {
        reindexed.push(collection);
      },
      ...overrides,
    };
  }

  beforeEach(async () => {
    wikiDir = await testTempDir(path.join(tmpdir(), "gardener-apply-"));
    reindexed = [];
    refreshed = 0;
  });
  afterEach(async () => {
    await rm(wikiDir, { recursive: true, force: true });
  });

  test("happy-path create writes the file, log.md, refreshes, reindexes", async () => {
    const res = await applyWikiProposal(makeProposal(), deps());
    expect(res.outcome).toBe("applied");

    const written = await readFile(path.join(wikiDir, "concepts/Context Compaction.md"), "utf8");
    expect(written).toContain("# Context Compaction");
    expect(written.endsWith("\n")).toBe(true);

    const logMd = await readFile(path.join(wikiDir, "log.md"), "utf8");
    expect(logMd).toContain("# Activity Log");
    expect(logMd).toContain("## [2026-07-08] create | Context Compaction");
    expect(logMd).toContain("- via wiki-gardener, 2 sources");

    expect(refreshed).toBe(1);
    expect(reindexed).toEqual(["wiki"]);
  });

  test("an UNREADABLE log.md is left intact: the page is applied, no entry is written (finding 21)", async () => {
    const logPath = path.join(wikiDir, "log.md");
    const original = "# Activity Log\n\n## [2026-01-01] create | Old\n- history that must survive\n";
    await writeFile(logPath, original);
    await chmod(logPath, 0o200); // read fails, write would succeed
    try {
      const res = await applyWikiProposal(makeProposal(), deps());
      expect(res.outcome).toBe("applied");
    } finally {
      await chmod(logPath, 0o644);
    }
    expect(await readFile(logPath, "utf8")).toBe(original);
    expect(await readFile(path.join(wikiDir, "concepts/Context Compaction.md"), "utf8")).toContain(
      "# Context Compaction",
    );
  });

  test("wiki-keyed synthesis apply reindexes the injected collections, not wiki/wiki-life", async () => {
    const proposal = makeProposal({
      wikiName: "mimir",
      kind: "synthesis",
      topicKey: "corrective-rag-saga",
      targetPath: "blogs/2026-07-24-corrective-rag.mdx",
      draft: "---\ntype: synthesis\ntitle: Corrective RAG, End to End\n---\n\n# Corrective RAG, End to End\n\nA synthesis of the saga.\n",
    });
    const res = await applyWikiProposal(proposal, deps({ reindexCollections: ["mimir"] }));
    expect(res.outcome).toBe("applied");

    const written = await readFile(path.join(wikiDir, "blogs/2026-07-24-corrective-rag.mdx"), "utf8");
    expect(written).toContain("# Corrective RAG, End to End");

    const logMd = await readFile(path.join(wikiDir, "log.md"), "utf8");
    expect(logMd).toContain("- via consolidation-gardener, 2 sources");

    // Reindex hits the registry collection, NOT the hardcoded jarvis wiki mapping.
    expect(reindexed).toEqual(["mimir"]);
    // Synthesis is never cataloged → no index.md written.
    let indexExists = true;
    try {
      await readFile(path.join(wikiDir, "index.md"), "utf8");
    } catch {
      indexExists = false;
    }
    expect(indexExists).toBe(false);
  });

  test("apply re-strips an alias a page created AFTER drafting now owns (TOCTOU guard)", async () => {
    // A canonical page owning "Compaction" appears while the proposal awaited
    // review — the draft's persist-time strip never saw it.
    const canonical = path.join(wikiDir, "concepts/Compaction.md");
    await mkdir(path.dirname(canonical), { recursive: true });
    await writeFile(
      canonical,
      `---\ntype: concept\ntitle: Compaction\naliases: []\n---\n\n# Compaction\n\nCanonical.\n`,
    );

    const res = await applyWikiProposal(makeProposal(), deps());
    expect(res.outcome).toBe("applied");
    const written = await readFile(path.join(wikiDir, "concepts/Context Compaction.md"), "utf8");
    expect(written).toContain("aliases: []");
    expect(written).not.toContain("aliases: [Compaction]");
  });

  test("create-mode existing DIFFERENT file ⇒ stale, no write", async () => {
    const target = path.join(wikiDir, "concepts/Context Compaction.md");
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, "pre-existing content");

    const res = await applyWikiProposal(makeProposal(), deps());
    expect(res.outcome).toBe("stale");
    // Untouched.
    expect(await readFile(target, "utf8")).toBe("pre-existing content");
    expect(reindexed).toEqual([]);
  });

  /**
   * The TOCTOU the approve route's pre-CAS guard cannot close: it sits OUTSIDE the
   * per-wiki write queue and each gate card only disables its OWN buttons, so two
   * colliding proposals approved together both pass it and the second write lands
   * the twin the first refusal existed to prevent. The re-check runs inside the
   * queued section, on the same in-queue index the alias/link re-checks use.
   */
  describe("in-queue stem-collision re-check", () => {
    /** Same stem as the concept draft, filed as a source page — the measured shape. */
    const twinProposal = () =>
      makeProposal({
        id: "22222222-2222-2222-2222-222222222222",
        topicKey: "source:youtube-summaries:abc",
        kind: "source",
        targetPath: "sources/Context Compaction.mdx",
        draft: `---\ntype: source\ntitle: Context Compaction\nurl: https://example.invalid/a\n---\n\n# Context Compaction\n\nSynthesized fixture body.\n`,
      });

    test("two colliding creates through the queue: the first applies, the second REFUSES with `collision`", async () => {
      const d = deps();
      const first = await applyWikiProposal(makeProposal(), d);
      expect(first.outcome).toBe("applied");

      const second = await applyWikiProposal(twinProposal(), d);
      // `collision`, NOT `error`: nothing was written and the remedy is the
      // reviewer's, so the route can send the row back to `draft` instead of
      // burning it terminal. The two are only distinguishable HERE — the route's
      // 409 body is deliberately identical to the pre-CAS guard's.
      expect(second.outcome).toBe("collision");
      if (second.outcome === "collision") {
        expect(second.reason).toContain("already owns the page name");
        expect(second.reason).toContain("concepts/Context Compaction.md");
      }
      // The twin was never written, and the log carries only the first entry.
      expect(
        await readFile(path.join(wikiDir, "sources/Context Compaction.mdx"), "utf8").catch(
          () => null,
        ),
      ).toBeNull();
      const logMd = await readFile(path.join(wikiDir, "log.md"), "utf8");
      expect(logMd.match(/## \[2026-07-08\] create \|/g)?.length).toBe(1);
    });

    test("a SAME-extension twin in another folder is not a collision — the apply proceeds", async () => {
      // `store.ts` keeps both of these (displayTitle disambiguation); refusing them
      // made a consolidation proposal for a second `projects/<x>/architecture.md`
      // permanently unapprovable.
      await mkdir(path.join(wikiDir, "entities"), { recursive: true });
      await writeFile(
        path.join(wikiDir, "entities/Context Compaction.md"),
        "---\ntype: entity\ntitle: Context Compaction\n---\n\nBody.\n",
      );
      const res = await applyWikiProposal(makeProposal(), deps());
      expect(res.outcome).toBe("applied");
    });

    test("update mode is exempt — a twin does not make a page un-updatable", async () => {
      const body = `---\ntype: concept\ntitle: Context Compaction\n---\n\n# Context Compaction\n\nOriginal.\n`;
      await mkdir(path.join(wikiDir, "concepts"), { recursive: true });
      await writeFile(path.join(wikiDir, "concepts/Context Compaction.md"), body);
      await writeFile(
        path.join(wikiDir, "concepts/Context Compaction.mdx"),
        "---\ntitle: Context Compaction\n---\n\nTwin.\n",
      );
      const res = await applyWikiProposal(
        makeProposal({ mode: "update", baseHash: sha256(body) }),
        deps(),
      );
      expect(res.outcome).toBe("applied");
    });
  });

  test("re-run safety: target already equals the draft ⇒ applied without rewriting", async () => {
    // Simulates a crash between the file write and the terminal status CAS: the
    // file is on disk (write happened, incl. trailing newline) but the row is
    // still `approved`. Re-approving re-runs apply, which must report applied
    // and not duplicate the log entry.
    const d = deps();
    const first = await applyWikiProposal(makeProposal(), d);
    expect(first.outcome).toBe("applied");
    const logAfterFirst = await readFile(path.join(wikiDir, "log.md"), "utf8");

    const second = await applyWikiProposal(makeProposal(), d);
    expect(second.outcome).toBe("applied");
    const logAfterSecond = await readFile(path.join(wikiDir, "log.md"), "utf8");
    expect(logAfterSecond).toBe(logAfterFirst);
    const entries = logAfterSecond.match(/## \[2026-07-08\] create \| Context Compaction/g) ?? [];
    expect(entries.length).toBe(1);
  });

  test("crash-after-write simulation: file == draft, no log yet ⇒ applied", async () => {
    // DRAFT_BODY's See-also links [[Harness Engineering]]; make it resolvable so
    // apply-time body containment is a no-op and the on-disk pre-write bytes are
    // exactly what apply would write (an unchanged index ⇒ idempotent recovery).
    const linked = path.join(wikiDir, "concepts/Harness Engineering.md");
    await mkdir(path.dirname(linked), { recursive: true });
    await writeFile(linked, "---\ntype: concept\ntitle: Harness Engineering\naliases: []\n---\n\n# Harness Engineering\n");

    const target = path.join(wikiDir, "concepts/Context Compaction.md");
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, `${DRAFT_BODY}\n`); // exactly what apply would write

    const res = await applyWikiProposal(makeProposal(), deps());
    expect(res.outcome).toBe("applied");
  });

  test("apply-time containment de-links a body link whose page was removed since drafting", async () => {
    // The draft body links [[Harness Engineering]] (resolved at draft time), but no
    // such page exists in the wiki at apply time (deleted between draft and approve).
    // Apply-time containment (fresh index) de-links it so no dangling link ships.
    const res = await applyWikiProposal(makeProposal(), deps());
    expect(res.outcome).toBe("applied");
    const written = await readFile(path.join(wikiDir, "concepts/Context Compaction.md"), "utf8");
    expect(written).not.toContain("[[Harness Engineering]]");
    expect(written).toContain("**Harness Engineering**");
  });

  test("idempotent recovery: re-approving an already-written identical page ⇒ applied, log not duplicated", async () => {
    // The index is unchanged between the two applies, so containment de-links the
    // same link both times → finalContent matches disk on the second pass → applied
    // without a rewrite or a duplicate log entry (the re-run-safe early return).
    const d = deps();
    const first = await applyWikiProposal(makeProposal(), d);
    expect(first.outcome).toBe("applied");
    const logAfterFirst = await readFile(path.join(wikiDir, "log.md"), "utf8");

    const second = await applyWikiProposal(makeProposal(), d);
    expect(second.outcome).toBe("applied");
    const logAfterSecond = await readFile(path.join(wikiDir, "log.md"), "utf8");
    expect(logAfterSecond).toBe(logAfterFirst);
    const entries = logAfterSecond.match(/## \[2026-07-08\] create \| Context Compaction/g) ?? [];
    expect(entries.length).toBe(1);
  });

  test("update-mode happy path writes + logs an update entry, reindex wiki-life for life/**", async () => {
    const target = path.join(wikiDir, "life/concepts/Parenting.md");
    await mkdir(path.dirname(target), { recursive: true });
    const current = "---\ntype: concept\ntitle: Parenting\n---\n\n# Parenting\n\nold body\n";
    await writeFile(target, current);

    const draft = "---\ntype: concept\ntitle: Parenting\n---\n\n# Parenting\n\nnew merged body\n\n## See also\n- [[X]]";
    const proposal = makeProposal({
      mode: "update",
      kind: "concept",
      targetPath: "life/concepts/Parenting.md",
      baseHash: sha256(current),
      draft,
    });

    const res = await applyWikiProposal(proposal, deps());
    expect(res.outcome).toBe("applied");
    expect(await readFile(target, "utf8")).toContain("new merged body");
    const logMd = await readFile(path.join(wikiDir, "log.md"), "utf8");
    expect(logMd).toContain("## [2026-07-08] update | Parenting");
    expect(reindexed).toEqual(["wiki-life"]);
  });

  test("update-mode hash mismatch ⇒ stale, no write", async () => {
    const target = path.join(wikiDir, "concepts/Drifted.md");
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, "---\ntitle: Drifted\n---\n\nthe file changed on disk after drafting");

    const proposal = makeProposal({
      mode: "update",
      targetPath: "concepts/Drifted.md",
      baseHash: sha256("the ORIGINAL content at draft time"),
      draft: DRAFT_BODY,
    });

    const res = await applyWikiProposal(proposal, deps());
    expect(res.outcome).toBe("stale");
    expect(await readFile(target, "utf8")).toContain("the file changed on disk");
    expect(reindexed).toEqual([]);
  });

  test("update-mode empty-but-existing page with matching baseHash applies", async () => {
    // Guards the runner-side fix: an empty current page hashes to sha256("").
    const target = path.join(wikiDir, "concepts/Empty.md");
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, "");

    const proposal = makeProposal({
      mode: "update",
      targetPath: "concepts/Empty.md",
      baseHash: sha256(""),
      draft: DRAFT_BODY,
    });
    const res = await applyWikiProposal(proposal, deps());
    expect(res.outcome).toBe("applied");
  });

  test("update-mode target not an indexed page ⇒ error (vanished or bogus target)", async () => {
    const proposal = makeProposal({
      mode: "update",
      targetPath: "concepts/Gone.md",
      baseHash: sha256("whatever"),
    });
    const res = await applyWikiProposal(proposal, deps());
    expect(res.outcome).toBe("error");
  });

  test("update-mode target that is an ATTACHMENT ⇒ error, no write", async () => {
    // A same-stem `.html` is in the index since the rail's attachment groups, so
    // "is it an indexed page?" stopped being the whole question: writing a
    // markdown draft over a diagram destroys the file the page embeds.
    const target = path.join(wikiDir, "concepts/Paired.html");
    await mkdir(path.dirname(target), { recursive: true });
    const current = "<!doctype html><html><head><title>Paired</title></head><body>d</body></html>";
    await writeFile(target, current);
    await writeFile(path.join(wikiDir, "concepts/Paired.md"), "---\ntitle: Paired\n---\n\nProse.\n");

    const proposal = makeProposal({
      mode: "update",
      targetPath: "concepts/Paired.html",
      baseHash: sha256(current),
      draft: DRAFT_BODY,
    });
    const res = await applyWikiProposal(proposal, deps());
    expect(res.outcome).toBe("error");
    // …and it is refused as an EXPLAINER, not incidentally by the markdown-only
    // path-confinement rule one step below (which also refuses it, and says so in
    // a sentence about paths that tells the reviewer nothing about the page).
    expect(res.outcome === "error" && res.reason).toContain("explainer");
    expect(await readFile(target, "utf8")).toBe(current);
    expect(reindexed).toEqual([]);
  });

  test("path-confinement rejection at apply (escaping target) ⇒ error, no write", async () => {
    const proposal = makeProposal({ targetPath: "../escape.md" });
    const res = await applyWikiProposal(proposal, deps());
    expect(res.outcome).toBe("error");
    expect(reindexed).toEqual([]);
  });

  test("create in wrong dir for kind ⇒ error (confinement)", async () => {
    // concept kind must land under concepts/, not entities/
    const proposal = makeProposal({ kind: "concept", targetPath: "entities/Wrong.md" });
    const res = await applyWikiProposal(proposal, deps());
    expect(res.outcome).toBe("error");
  });

  test("forbidden basenames (log.md / index.md / CLAUDE.md) are rejected", async () => {
    for (const targetPath of ["concepts/log.md", "concepts/index.md", "concepts/CLAUDE.md"]) {
      const res = await applyWikiProposal(makeProposal({ targetPath }), deps());
      expect(res.outcome).toBe("error");
    }
  });

  test("concurrent creates to the same new path: one applied, one stale", async () => {
    // The DB unique index is on topic_key, not target_path — two proposals with
    // different topics can race to the same create path. The per-wikiDir
    // single-flight serializes them: the winner writes, the loser sees the file
    // (different content) and goes stale.
    const p1 = makeProposal({ topicKey: "topic-a", draft: DRAFT_BODY });
    const p2 = makeProposal({
      topicKey: "topic-b",
      draft: DRAFT_BODY.replace("A technique for shrinking context.", "Entirely different body."),
    });
    const d = deps();
    const [r1, r2] = await Promise.all([applyWikiProposal(p1, d), applyWikiProposal(p2, d)]);
    const outcomes = [r1.outcome, r2.outcome].sort();
    expect(outcomes).toEqual(["applied", "stale"]);
  });

  // ── Wire stage (PR B): stop every gardener page shipping as an orphan ──────

  async function seedRelated(relPath: string, title: string): Promise<void> {
    const abs = path.join(wikiDir, relPath);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, `---\ntype: concept\ntitle: ${title}\n---\n\n# ${title}\n\nBody.\n\n## See also\n- [[Other]]\n`);
  }

  test("create wires the index line + an inbound See also on a related page", async () => {
    await writeFile(path.join(wikiDir, "index.md"), INDEX_MD);
    await seedRelated("concepts/RAG.md", "RAG");

    const proposal = makeProposal({ relatedPages: [{ title: "RAG", relPath: "concepts/RAG.md" }] });
    const res = await applyWikiProposal(proposal, deps());
    expect(res.outcome).toBe("applied");

    const idx = await readFile(path.join(wikiDir, "index.md"), "utf8");
    const idxLine = "- [[Context Compaction]] — A technique for shrinking context.";
    expect(idx).toContain(idxLine);
    // Landed under AI / Claude / Coding, before the Health section.
    const lines = idx.split("\n");
    expect(lines.indexOf(idxLine)).toBeGreaterThan(lines.indexOf("### AI / Claude / Coding"));
    expect(lines.indexOf(idxLine)).toBeLessThan(lines.indexOf("### Health / Learning"));

    const rag = await readFile(path.join(wikiDir, "concepts/RAG.md"), "utf8");
    expect(rag).toContain("- [[Context Compaction]]");
  });

  describe("page hashes, for undo", () => {
    const RAG = "concepts/RAG.md";
    const onDisk = (rel: string) => readFile(path.join(wikiDir, rel), "utf8").catch(() => null);
    const marked = (over: Partial<WikiProposal> = {}) =>
      makeProposal({ autoMeta: { addedAt: 1, hashes: [] }, relatedPages: [{ title: "RAG", relPath: RAG }], ...over });
    /** Records each call with what the page held at that moment. */
    function recorder(own: () => Promise<boolean> = async () => true) {
      const calls: { rel: string; before?: string; after: string; disk: string | null }[] = [];
      const pageHashes: PageHashes = {
        own: async (after) => {
          calls.push({ rel: TARGET, after, disk: await onDisk(TARGET) });
          return own();
        },
        linked: async (rel, before, after) => calls.push({ rel, before, after, disk: await onDisk(rel) }) > 0,
      };
      return { calls, pageHashes };
    }
    const TARGET = makeProposal().targetPath;

    test("each hash is saved before its page is written, and is the hash of what lands", async () => {
      await seedRelated(RAG, "RAG");
      const ragBefore = (await onDisk(RAG))!;
      const { calls, pageHashes } = recorder();
      expect((await applyWikiProposal(marked(), deps({ pageHashes }))).outcome).toBe("applied");
      expect(calls).toEqual([
        { rel: TARGET, after: sha256((await onDisk(TARGET))!), disk: null },
        { rel: RAG, before: sha256(ragBefore), after: sha256((await onDisk(RAG))!), disk: ragBefore },
      ]);
      expect(await onDisk(RAG)).not.toBe(ragBefore);
    });

    test("nothing is written when the page's own hash cannot be saved", async () => {
      await seedRelated(RAG, "RAG");
      const ragBefore = await onDisk(RAG);
      const failures: (PageHashes | undefined)[] = [
        undefined,
        recorder(async () => false).pageHashes,
        recorder(async () => {
          throw new Error("db down");
        }).pageHashes,
      ];
      for (const pageHashes of failures) {
        const res = await applyWikiProposal(marked(), deps({ pageHashes }));
        expect(res).toMatchObject({ outcome: "error", reason: expect.stringContaining("hash could not be recorded") });
        expect([await onDisk(TARGET), await onDisk(RAG), await onDisk("log.md")]).toEqual([null, ragBefore, null]);
      }
    });

    test("a related page saved after it was read keeps that save, and no hash is recorded for the text not written", async () => {
      await seedRelated(RAG, "RAG");
      const { calls, pageHashes } = recorder();
      const d = deps({ pageHashes });
      let saved = false;
      const readFile = async (abs: string) => {
        const text = await d.readFile(abs);
        if (abs.endsWith(RAG) && !saved) {
          saved = true;
          await writeFile(abs, "theirs\n");
        }
        return text;
      };
      expect((await applyWikiProposal(marked(), { ...d, readFile })).outcome).toBe("applied");
      expect(await onDisk(RAG)).toBe("theirs\n");
      expect(calls.map((c) => c.rel)).toEqual([TARGET]);
    });

    test("a re-run over a page already written saves its hash again", async () => {
      await applyWikiProposal(marked(), deps(recorder()));
      const { calls, pageHashes } = recorder();
      expect(await applyWikiProposal(marked(), deps({ pageHashes }))).toMatchObject({ outcome: "applied", noop: true });
      expect(calls.map((c) => [c.rel, c.after])).toEqual([[TARGET, sha256((await onDisk(TARGET))!)]]);
    });

    test("a row with no mark records only the page it links from, and a failure there does not stop the link", async () => {
      await seedRelated(RAG, "RAG");
      const pageHashes: PageHashes = {
        own: () => Promise.reject(new Error("not for an unmarked row")),
        linked: () => Promise.reject(new Error("db down")),
      };
      expect((await applyWikiProposal(marked({ autoMeta: null }), deps({ pageHashes }))).outcome).toBe("applied");
      expect(await onDisk(RAG)).toContain("- [[Context Compaction]]");
    });
  });

  test("second approve is idempotent — no duplicate index line or See also", async () => {
    await writeFile(path.join(wikiDir, "index.md"), INDEX_MD);
    await seedRelated("concepts/RAG.md", "RAG");
    const proposal = makeProposal({ relatedPages: [{ title: "RAG", relPath: "concepts/RAG.md" }] });
    const d = deps();

    await applyWikiProposal(proposal, d);
    const res2 = await applyWikiProposal(proposal, d); // early-return path re-runs wire
    expect(res2.outcome).toBe("applied");

    const idx = await readFile(path.join(wikiDir, "index.md"), "utf8");
    expect((idx.match(/\[\[Context Compaction\]\]/g) ?? []).length).toBe(1);
    const rag = await readFile(path.join(wikiDir, "concepts/RAG.md"), "utf8");
    expect((rag.match(/\[\[Context Compaction\]\]/g) ?? []).length).toBe(1);
  });

  test("early-return path (pre-written identical page) still wires", async () => {
    // Make [[Harness Engineering]] resolvable so apply-time containment is a no-op
    // and the pre-written bytes exactly equal finalContent → early-return path.
    await seedRelated("concepts/Harness Engineering.md", "Harness Engineering");
    await writeFile(path.join(wikiDir, "index.md"), INDEX_MD);
    await seedRelated("concepts/RAG.md", "RAG");
    const target = path.join(wikiDir, "concepts/Context Compaction.md");
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, `${DRAFT_BODY}\n`); // exactly what apply would write

    const proposal = makeProposal({ relatedPages: [{ title: "RAG", relPath: "concepts/RAG.md" }] });
    const res = await applyWikiProposal(proposal, deps());
    expect(res.outcome).toBe("applied");

    const idx = await readFile(path.join(wikiDir, "index.md"), "utf8");
    expect(idx).toContain("- [[Context Compaction]] —");
    const rag = await readFile(path.join(wikiDir, "concepts/RAG.md"), "utf8");
    expect(rag).toContain("- [[Context Compaction]]");
  });

  test("a read-only related page fails soft — page + log.md still written", async () => {
    await writeFile(path.join(wikiDir, "index.md"), INDEX_MD);
    await seedRelated("concepts/RAG.md", "RAG");
    const ragBefore = await readFile(path.join(wikiDir, "concepts/RAG.md"), "utf8");

    const proposal = makeProposal({ relatedPages: [{ title: "RAG", relPath: "concepts/RAG.md" }] });
    // Throw only on the related-page write; the page, log.md, and index.md succeed.
    const base = deps();
    const d: ApplyDeps = {
      ...base,
      writeFile: async (absPath, content) => {
        if (absPath.endsWith(`concepts${path.sep}RAG.md`)) throw new Error("EACCES");
        return base.writeFile(absPath, content);
      },
    };

    const res = await applyWikiProposal(proposal, d);
    expect(res.outcome).toBe("applied");
    // The page write and log.md are the source of truth — untouched by the wiring failure.
    expect(await readFile(path.join(wikiDir, "concepts/Context Compaction.md"), "utf8")).toContain("# Context Compaction");
    expect(await readFile(path.join(wikiDir, "log.md"), "utf8")).toContain("# Activity Log");
    // The related page is unchanged (its write threw).
    expect(await readFile(path.join(wikiDir, "concepts/RAG.md"), "utf8")).toBe(ragBefore);
  });

  test("entity create skips the index entry (no section guess) but still writes the page", async () => {
    await writeFile(path.join(wikiDir, "index.md"), INDEX_MD);
    const entityDraft = `---\ntype: entity\ntitle: Anthropic\naliases: []\ncreated: 2026-07-08\nupdated: 2026-07-08\ntags: []\nsources: []\n---\n\n# Anthropic\n\nAn AI lab.\n\n## See also\n- [[X]]`;
    const proposal = makeProposal({
      kind: "entity",
      targetPath: "entities/Anthropic.md",
      draft: entityDraft,
      relatedPages: [],
    });
    const res = await applyWikiProposal(proposal, deps());
    expect(res.outcome).toBe("applied");
    // Page written, but index.md unchanged (entity → manual filing).
    expect(await readFile(path.join(wikiDir, "entities/Anthropic.md"), "utf8")).toContain("# Anthropic");
    expect(await readFile(path.join(wikiDir, "index.md"), "utf8")).toBe(INDEX_MD);
  });

  // ── Per-wiki cataloging policy (catalogKinds) ────────────────────────────────

  const SOURCES_INDEX_MD = [
    "# Index",
    "",
    "## Sources",
    "",
    "- [[Sources — AI General]] — aggregate index",
    "",
    "## Concepts",
    "",
    "### AI / Claude / Coding",
    "",
    "- [[Agent Loops]] — a",
    "",
  ].join("\n");

  function sourceProposal() {
    const draft = `---\ntype: source\ntitle: Some Capture\naliases: []\ncreated: 2026-07-08\nupdated: 2026-07-08\ntags: []\nsources: [https://example.com/s]\n---\n\n# Some Capture\n\nA captured article about retrieval.`;
    return makeProposal({
      kind: "source",
      topicKey: "some-capture",
      targetPath: "sources/Some Capture.md",
      draft,
      relatedPages: [],
    });
  }

  test("source create under jarvis policy adds a ## Sources index line", async () => {
    await writeFile(path.join(wikiDir, "index.md"), SOURCES_INDEX_MD);
    const res = await applyWikiProposal(sourceProposal(), deps({ catalogKinds: ["concept", "source"] }));
    expect(res.outcome).toBe("applied");

    const idx = await readFile(path.join(wikiDir, "index.md"), "utf8");
    const line = "- [[Some Capture]] — A captured article about retrieval.";
    expect(idx).toContain(line);
    const lines = idx.split("\n");
    // Landed inside the ## Sources block, above ## Concepts.
    expect(lines.indexOf(line)).toBeGreaterThan(lines.indexOf("## Sources"));
    expect(lines.indexOf(line)).toBeLessThan(lines.indexOf("## Concepts"));
    // The wire touch also reindexed the target's collection.
    expect(reindexed).toContain("wiki");
  });

  test("source create under DEFAULT policy leaves index.md untouched", async () => {
    await writeFile(path.join(wikiDir, "index.md"), SOURCES_INDEX_MD);
    const res = await applyWikiProposal(sourceProposal(), deps()); // no catalogKinds ⇒ concept-only
    expect(res.outcome).toBe("applied");
    // Page written…
    expect(await readFile(path.join(wikiDir, "sources/Some Capture.md"), "utf8")).toContain("# Some Capture");
    // …but the index is byte-identical (source not cataloged by default).
    expect(await readFile(path.join(wikiDir, "index.md"), "utf8")).toBe(SOURCES_INDEX_MD);
  });
});

describe("applyWikiProposal → commit seam (acceptance)", () => {
  let repo: string;
  let wikiDir: string;

  const git = async (args: string[]): Promise<{ code: number; out: string }> => {
    const proc = Bun.spawn(["git", "-C", repo, ...args], { stdout: "pipe", stderr: "pipe" });
    const out = (await new Response(proc.stdout).text()).trim();
    const code = await proc.exited;
    return { code, out };
  };

  // Deps wired to the REAL commit helper — the fixture test the PR-1 acceptance
  // criteria call for (approve → exactly one prefixed commit, clean tree).
  function realCommitDeps(): ApplyDeps {
    return {
      wikiDir,
      now: () => Date.parse("2026-07-08T10:00:00Z"),
      readFile: async (absPath) => {
        try {
          return await readFile(absPath, "utf8");
        } catch {
          return null;
        }
      },
      writeFile: async (absPath, content) => {
        await mkdir(path.dirname(absPath), { recursive: true });
        await writeFile(absPath, content);
      },
      getWikiIndex: () => buildWikiIndex(wikiDir),
      refreshIndex: async () => {},
      reindex: async () => {},
      // push:false — the fixture repo has no remote anyway; keeps the test hermetic.
      commit: (paths, message) => commitWikiChange(wikiDir, paths, message, { push: false }),
    };
  }

  beforeEach(async () => {
    resetCommitQueue();
    repo = await testTempDir(path.join(tmpdir(), "gardener-commit-"));
    wikiDir = path.join(repo, "data", "wiki");
    await mkdir(wikiDir, { recursive: true });
    await git(["init", "-b", "main"]);
    await git(["config", "user.email", "a@b.c"]);
    await git(["config", "user.name", "Fixture"]);
    await writeFile(path.join(repo, "README.md"), "root\n");
    await git(["add", "-A"]);
    await git(["commit", "-q", "-m", "init"]);
  });
  afterEach(async () => {
    resetCommitQueue();
    await rm(repo, { recursive: true, force: true });
  });

  test("concept approve yields exactly one [gardener] commit; tree clean", async () => {
    await writeFile(path.join(wikiDir, "index.md"), INDEX_MD);
    // Stage index.md so only the apply's OWN writes drive the commit diff.
    await git(["add", "-A"]);
    await git(["commit", "-q", "-m", "seed index"]);

    const res = await applyWikiProposal(makeProposal(), realCommitDeps());
    expect(res.outcome).toBe("applied");

    const log = await git(["log", "--format=%s"]);
    expect(log.out.split("\n")[0]).toBe("[gardener] apply: concepts/Context Compaction.md");
    // The commit carries the page + log.md (+ index.md wire touch).
    const names = await git(["show", "--name-only", "--format=", "HEAD"]);
    expect(names.out).toContain("data/wiki/concepts/Context Compaction.md");
    expect(names.out).toContain("data/wiki/log.md");
    // Tree clean.
    expect((await git(["status", "--porcelain"])).out).toBe("");
  });

  test("source approve yields a [source-drafter] commit", async () => {
    const sourceDraft = `---\ntype: source\ntitle: Some Source\naliases: []\ncreated: 2026-07-08\nupdated: 2026-07-08\ntags: []\nsources: [https://example.com/s]\n---\n\n# Some Source\n\nA captured source.`;
    const proposal = makeProposal({
      kind: "source",
      topicKey: "some-source",
      targetPath: "sources/Some Source.md",
      draft: sourceDraft,
      relatedPages: [],
    });
    const res = await applyWikiProposal(proposal, realCommitDeps());
    expect(res.outcome).toBe("applied");

    const subject = (await git(["log", "-1", "--format=%s"])).out;
    expect(subject).toBe("[source-drafter] draft: sources/Some Source.md");
    expect((await git(["status", "--porcelain"])).out).toBe("");
  });

  test("source approve under jarvis policy catalogs index.md AND includes it in the commit", async () => {
    const sourcesIndex = [
      "# Index",
      "",
      "## Sources",
      "",
      "- [[Sources — AI General]] — aggregate index",
      "",
    ].join("\n");
    await writeFile(path.join(wikiDir, "index.md"), sourcesIndex);
    await git(["add", "-A"]);
    await git(["commit", "-q", "-m", "seed index"]);

    const sourceDraft = `---\ntype: source\ntitle: Fresh Source\naliases: []\ncreated: 2026-07-08\nupdated: 2026-07-08\ntags: []\nsources: [https://example.com/s]\n---\n\n# Fresh Source\n\nA newly captured source.`;
    const proposal = makeProposal({
      kind: "source",
      topicKey: "fresh-source",
      targetPath: "sources/Fresh Source.md",
      draft: sourceDraft,
      relatedPages: [],
    });
    const res = await applyWikiProposal(proposal, { ...realCommitDeps(), catalogKinds: ["concept", "source"] });
    expect(res.outcome).toBe("applied");

    const subject = (await git(["log", "-1", "--format=%s"])).out;
    expect(subject).toBe("[source-drafter] draft: sources/Fresh Source.md");
    // The commit carries the page AND the wired index.md.
    const names = (await git(["show", "--name-only", "--format=", "HEAD"])).out;
    expect(names).toContain("data/wiki/sources/Fresh Source.md");
    expect(names).toContain("data/wiki/index.md");
    // The catalog line landed under ## Sources.
    const idx = await readFile(path.join(wikiDir, "index.md"), "utf8");
    expect(idx).toContain("- [[Fresh Source]] — A newly captured source.");
    // Tree clean.
    expect((await git(["status", "--porcelain"])).out).toBe("");
  });

  test("on a non-default branch the write succeeds and the commit is skipped", async () => {
    await git(["checkout", "-q", "-b", "feature/x"]);
    const res = await applyWikiProposal(makeProposal(), realCommitDeps());
    expect(res.outcome).toBe("applied");

    // Page written…
    expect(
      await readFile(path.join(wikiDir, "concepts/Context Compaction.md"), "utf8"),
    ).toContain("# Context Compaction");
    // …but no commit landed (still just "init").
    expect((await git(["log", "--format=%s"])).out).toBe("init");
    // The writes are present as uncommitted files.
    expect((await git(["status", "--porcelain"])).out).not.toBe("");
  });
});

/**
 * Group apply — the lint kind's own path.
 *
 * Two properties nothing else can see: the whole group runs inside ONE write
 * section (so no other wiki writer interleaves between its rows), and a row that
 * is not `applied` STOPS the group before the next row is written.
 */
describe("applyWikiProposalGroup", () => {
  let wikiDir: string;

  const PAGE_A = "plans/a.mdx";
  const PAGE_B = "plans/b.mdx";
  const pageBody = (title: string) => `---\ntitle: ${title}\n---\n\nBody.\n`;

  function lintRow(id: string, relPath: string, current: string): WikiProposal {
    return makeProposal({
      id,
      kind: "lint",
      mode: "update",
      groupKey: "lint:series-unnamed:deadbeef1234",
      topicKey: `lint:series-unnamed:deadbeef1234:${relPath}`,
      targetPath: relPath,
      baseHash: sha256(current),
      draft: current.replace("---\n\n", "series: prov\n---\n\n"),
      sourceDocs: [],
    });
  }

  function deps(overrides: Partial<ApplyDeps> = {}): ApplyDeps {
    return {
      wikiDir,
      now: () => Date.parse("2026-09-20T10:00:00Z"),
      readFile: async (absPath) => {
        try {
          return await readFile(absPath, "utf8");
        } catch {
          return null;
        }
      },
      writeFile: async (absPath, content) => {
        await mkdir(path.dirname(absPath), { recursive: true });
        await writeFile(absPath, content);
      },
      getWikiIndex: () => buildWikiIndex(wikiDir),
      refreshIndex: async () => {},
      reindex: async () => {},
      ...overrides,
    };
  }

  beforeEach(async () => {
    wikiDir = await testTempDir(path.join(tmpdir(), "gardener-group-"));
    __resetWikiWriteQueueForTest();
    await mkdir(path.join(wikiDir, "plans"), { recursive: true });
    await writeFile(path.join(wikiDir, PAGE_A), pageBody("A"));
    await writeFile(path.join(wikiDir, PAGE_B), pageBody("B"));
  });
  afterEach(async () => {
    await rm(wikiDir, { recursive: true, force: true });
  });

  test("takes the per-wiki write section ONCE for the whole group", async () => {
    const order: string[] = [];
    let competitor: Promise<void> | null = null;
    const rows = [
      lintRow("r1", PAGE_A, pageBody("A")),
      lintRow("r2", PAGE_B, pageBody("B")),
    ];

    const res = await applyWikiProposalGroup(
      rows,
      deps({
        writeFile: async (absPath, content) => {
          order.push(`write:${path.basename(absPath)}`);
          // Enqueued from INSIDE the group's section on the first write. With one
          // section it runs after the LAST row; with a section per row it would
          // slot in between them, which is exactly the interleaving this rule
          // exists to prevent (`log.md` is wiki-global).
          competitor ??= runWikiWriteExclusive(wikiDir, async () => {
            order.push("other-writer");
          });
          await mkdir(path.dirname(absPath), { recursive: true });
          await writeFile(absPath, content);
        },
      }),
    );

    expect(res.results.map((r) => r.outcome.outcome)).toEqual(["applied", "applied"]);
    expect(res.stoppedAt).toBeUndefined();
    await competitor;
    expect(order[order.length - 1]).toBe("other-writer");
    expect(order.filter((o) => o === "other-writer")).toHaveLength(1);
    expect(await readFile(path.join(wikiDir, PAGE_A), "utf8")).toContain("series: prov");
    expect(await readFile(path.join(wikiDir, PAGE_B), "utf8")).toContain("series: prov");
  });

  test("a wiki whose git waits for a person: the group stops before any page is written", async () => {
    const rows = [lintRow("r1", PAGE_A, pageBody("A")), lintRow("r2", PAGE_B, pageBody("B"))];
    const committed: string[][] = [];
    const res = await applyWikiProposalGroup(rows, deps({ gitBlock: async () => "waits", commit: async (paths) => void committed.push(paths) }));
    expect(res.stoppedAt).toEqual({ id: "r1", targetPath: PAGE_A, outcome: { outcome: "collision", reason: "waits", git: true } });
    expect(res.results).toHaveLength(1);
    expect(await readFile(path.join(wikiDir, PAGE_A), "utf8")).toBe(pageBody("A"));
    expect(committed).toEqual([]);
  });

  // Group Dismiss and the self-heal over pages that are not their drafts now.
  test.each([
    ["every row a draft whose text git has never held", ["draft", "draft"], [], "settled nothing", 0],
    ["one row `approved`: an Accept may have written it", ["draft", "approved"], [], "refused", 1],
    ["a `draft` row whose text git holds: written, then put back", ["draft", "draft"], [PAGE_B], "refused", 1],
    ["a `draft` row whose page is its text, which git has never held", ["draft", "draft"], [], "refused", 1],
  ])("a group settle asks what git waits for only when a page may have been written: %s", async (name, statuses, held, want, times) => {
    const rows = [PAGE_A, PAGE_B].map((p, i) => ({ ...lintRow(`r${i}`, p, pageBody(p)), status: statuses[i] as WikiProposal["status"] }));
    if (name.includes("page is its text")) await writeFile(path.join(wikiDir, PAGE_B), rows[1]!.draft);
    let asked = 0;
    const settle = settleWrittenGroupRows(
      rows,
      deps({
        gitBlock: async () => (asked++, "waits"),
        inGit: async (relPath, text) => held.includes(relPath) && text === rows.find((r) => r.targetPath === relPath)!.draft,
      }),
      async () => true,
    );
    const got = await settle.then((r) => (r.length === 0 ? "settled nothing" : "settled"), (err) => (err instanceof GroupGitWaitsError && err.message === "waits" ? "refused" : String(err)));
    expect({ got, asked }).toEqual({ got: want, asked: times });
  });

  test("an UNREADABLE log.md is left intact by the group entry (finding 21)", async () => {
    const logPath = path.join(wikiDir, "log.md");
    const original = "# Activity Log\n\n## [2026-01-01] create | Old\n- history that must survive\n";
    await writeFile(logPath, original);
    await chmod(logPath, 0o200);
    try {
      const seen: string[] = [];
      // F35 R3: an entry that cannot be written throws, so the caller marks no
      // row `applied` over the pages it would have named.
      await expect(
        applyWikiProposalGroup([lintRow("r1", PAGE_A, pageBody("A")), lintRow("r2", PAGE_B, pageBody("B"))], deps(), {
          onRowOutcome: (o) => seen.push(o.outcome.outcome),
        }),
      ).rejects.toBeInstanceOf(GroupLogWriteError);
      expect(seen).toEqual(["applied", "applied"]);
    } finally {
      await chmod(logPath, 0o644);
    }
    expect(await readFile(logPath, "utf8")).toBe(original);
  });

  test("a member edited after seeding stops the group with NONE of its members written (finding 61)", async () => {
    // The 8.2 shape: B is the head carrying the label edit, and the author
    // edited it before Accept. Stopping after A was written left A carrying the
    // coined key and the label edit lost for good.
    const PAGE_C = "plans/c.mdx";
    await writeFile(path.join(wikiDir, PAGE_C), pageBody("C"));
    const rowB = lintRow("r2", PAGE_B, pageBody("B"));
    const rows = [
      lintRow("r1", PAGE_A, pageBody("A")),
      { ...rowB, draft: rowB.draft.replace("series: prov\n", "series: prov\nseries_label: Prov Work\n") },
      lintRow("r3", PAGE_C, pageBody("C")),
    ];
    await writeFile(path.join(wikiDir, PAGE_B), pageBody("B") + "\nEdited after seeding.\n");
    const res = await applyWikiProposalGroup(rows, deps());

    expect(res.stoppedAt?.id).toBe("r2");
    expect(res.stoppedAt?.outcome.outcome).toBe("stale");
    // Only the stale row was reached; the others are unreached (the route puts
    // them back to draft).
    expect(res.results.map((r) => r.id)).toEqual(["r2"]);
    expect(await readFile(path.join(wikiDir, PAGE_A), "utf8")).toBe(pageBody("A"));
    expect(await readFile(path.join(wikiDir, PAGE_C), "utf8")).toBe(pageBody("C"));
    let logExists = true;
    try {
      await readFile(path.join(wikiDir, "log.md"), "utf8");
    } catch {
      logExists = false;
    }
    expect(logExists).toBe(false);
  });

  test("a no-op member passes the group preflight (finding 61 scope guard)", async () => {
    const rowA = lintRow("r1", PAGE_A, pageBody("A"));
    await writeFile(path.join(wikiDir, PAGE_A), rowA.draft); // already applied
    const res = await applyWikiProposalGroup([rowA, lintRow("r2", PAGE_B, pageBody("B"))], deps());
    expect(res.stoppedAt).toBeUndefined();
    expect(res.results.map((r) => r.outcome.outcome)).toEqual(["applied", "applied"]);
    expect(await readFile(path.join(wikiDir, PAGE_B), "utf8")).toContain("series: prov");
  });

  // Fix round 1 batch 2: the preflight runs applyInner's OWN pre-write checks,
  // so a member the apply would refuse after the CAS stops the group before
  // the first write, and a member applyInner treats as a no-op passes.
  describe("the preflight mirrors every pre-write check (finding 61)", () => {
    const groupHead = (): WikiProposal => lintRow("r1", PAGE_A, pageBody("A"));

    test("an explainer member stops the group with nothing written", async () => {
      const html = "<!doctype html><html><head><title>Z</title></head><body>Z</body></html>\n";
      await writeFile(path.join(wikiDir, "plans/z.html"), html);
      const explainer = makeProposal({
        id: "r2",
        kind: "lint",
        mode: "update",
        groupKey: "lint:series-unnamed:deadbeef1234",
        targetPath: "plans/z.html",
        baseHash: sha256(html),
        draft: html.replace("Z</body>", "Z2</body>"),
        sourceDocs: [],
      });
      const res = await applyWikiProposalGroup([groupHead(), explainer], deps());

      expect(res.stoppedAt?.id).toBe("r2");
      expect(res.stoppedAt?.outcome).toMatchObject({ outcome: "error", reason: expect.stringContaining("explainer page") });
      expect(await readFile(path.join(wikiDir, PAGE_A), "utf8")).toBe(pageBody("A"));
    });

    test("a member that fails path confinement stops the group with nothing written", async () => {
      const escaping = makeProposal({ id: "r2", targetPath: "../escape.md", status: "approved" });
      const res = await applyWikiProposalGroup([groupHead(), escaping], deps());

      expect(res.stoppedAt?.id).toBe("r2");
      expect(res.stoppedAt?.outcome).toMatchObject({ outcome: "error", reason: expect.stringContaining("path confinement") });
      expect(await readFile(path.join(wikiDir, PAGE_A), "utf8")).toBe(pageBody("A"));
    });

    test("a create member whose stem another page owns stops the group with nothing written", async () => {
      // `concepts/a.md` would shadow `plans/a.mdx` (same stem, different extension).
      const twin = makeProposal({ id: "r2", targetPath: "concepts/a.md" });
      const res = await applyWikiProposalGroup([groupHead(), twin], deps());

      expect(res.stoppedAt?.id).toBe("r2");
      expect(res.stoppedAt?.outcome.outcome).toBe("collision");
      expect(await readFile(path.join(wikiDir, PAGE_A), "utf8")).toBe(pageBody("A"));
    });

    test("a member whose page already IS its CONTAINED draft passes as a no-op", async () => {
      // A concept update whose draft links a page that does not exist. Containment
      // de-links it before step 2a, so after a crash-after-write the page on disk
      // is the contained draft, not the raw one. applyInner calls that a no-op;
      // a preflight comparing the raw draft called it drift and stopped the group.
      const target = "concepts/Context Compaction.md";
      const before = DRAFT_BODY.replace("A technique", "An older technique");
      await mkdir(path.join(wikiDir, "concepts"), { recursive: true });
      await writeFile(path.join(wikiDir, target), before);
      const row = makeProposal({
        id: "r2",
        mode: "update",
        baseHash: sha256(before),
        draft: DRAFT_BODY.replace("A technique", "A technique, see [[No Such Page]],"),
      });
      const single = await applyWikiProposal(row, deps());
      expect(single).toMatchObject({ outcome: "applied" });
      expect(await readFile(path.join(wikiDir, target), "utf8")).not.toContain("[[No Such Page]]");

      const res = await applyWikiProposalGroup([groupHead(), row], deps());
      expect(res.stoppedAt).toBeUndefined();
      expect(res.results.map((r) => r.outcome)).toEqual([
        expect.objectContaining({ outcome: "applied" }),
        expect.objectContaining({ outcome: "applied", noop: true }),
      ]);
      expect(await readFile(path.join(wikiDir, PAGE_A), "utf8")).toContain("series: prov");
    });
  });

  test("makes ONE commit over every path the group touched", async () => {
    const commits: Array<{ paths: string[]; message: string }> = [];
    const rows = [
      lintRow("r1", PAGE_A, pageBody("A")),
      lintRow("r2", PAGE_B, pageBody("B")),
    ];
    await applyWikiProposalGroup(
      rows,
      deps({
        commit: async (paths, message) => {
          commits.push({ paths, message });
        },
      }),
    );
    expect(commits).toHaveLength(1);
    expect(commits[0]!.paths.sort()).toEqual([PAGE_A, PAGE_B, "log.md"].sort());
    expect(commits[0]!.message).toContain("2 pages");
  });

  test("marks `writeFailed` on a row whose write threw, and not on a pre-write refusal", async () => {
    const rows = [lintRow("r1", PAGE_A, pageBody("A")), lintRow("r2", PAGE_B, pageBody("B"))];
    const failing = deps({
      writeFile: async (absPath, content) => {
        if (absPath.endsWith(PAGE_B)) throw new Error("EACCES");
        await writeFile(absPath, content);
      },
    });
    const thrown = await applyWikiProposalGroup(rows, failing);
    expect(thrown.stoppedAt).toMatchObject({ id: "r2", outcome: { outcome: "error" }, writeFailed: true });

    // A deleted page is refused by the pre-write checks: an `error` too, but no write ran.
    await writeFile(path.join(wikiDir, PAGE_A), pageBody("A"));
    await rm(path.join(wikiDir, PAGE_B));
    const refused = await applyWikiProposalGroup(rows, deps());
    expect(refused.stoppedAt).toMatchObject({ id: "r2", outcome: { outcome: "error" } });
    expect(refused.stoppedAt).not.toHaveProperty("writeFailed");
  });

  test("a NOOP row stages nothing, so the commit subject counts the pages it wrote", async () => {
    const commits: Array<{ paths: string[]; message: string }> = [];
    const rowA = lintRow("r1", PAGE_A, pageBody("A"));
    // The step-2a short circuit: B's file already IS the draft, so the apply
    // writes nothing for it. Staging its path anyway makes the one commit claim
    // a page it never touched.
    const rowB = lintRow("r2", PAGE_B, pageBody("B"));
    await writeFile(path.join(wikiDir, PAGE_B), rowB.draft);
    const res = await applyWikiProposalGroup(
      [rowA, { ...rowB, baseHash: sha256(rowB.draft) }],
      deps({
        commit: async (paths, message) => {
          commits.push({ paths, message });
        },
      }),
    );

    expect(res.results.map((r) => r.outcome.outcome)).toEqual(["applied", "applied"]);
    expect(res.results[1]!.outcome).toMatchObject({ noop: true });
    expect(commits).toHaveLength(1);
    expect(commits[0]!.paths.sort()).toEqual([PAGE_A, "log.md"].sort());
    expect(commits[0]!.message).toContain("1 page");
    expect(commits[0]!.message).not.toContain("2 pages");
  });

  test("an ALL-noop group stages nothing at all — there is no log entry either", async () => {
    const commits: Array<{ paths: string[]; message: string }> = [];
    const row = lintRow("r1", PAGE_A, pageBody("A"));
    await writeFile(path.join(wikiDir, PAGE_A), row.draft);
    await applyWikiProposalGroup(
      [{ ...row, baseHash: sha256(row.draft) }],
      deps({
        commit: async (paths, message) => {
          commits.push({ paths, message });
        },
      }),
    );
    // `writeGroupLogEntry` runs only for rows that WROTE, so staging `log.md`
    // here would stage a file this apply never appended to.
    expect(commits).toEqual([]);
  });

  test("a read-only refusal sets stoppedAt, so the route takes its failure branch", async () => {
    const rows = [lintRow("r1", PAGE_A, pageBody("A")), lintRow("r2", PAGE_B, pageBody("B"))];
    const res = await applyWikiProposalGroup(rows, deps({ isReadonly: () => true }));

    // Without it the route read `stoppedAt` as absent and answered the SUCCESS
    // shape — `{outcome: "applied", applied: []}` — so the card reported a fix
    // that landed on an instance which wrote nothing.
    expect(res.stoppedAt?.outcome.outcome).toBe("forbidden");
    expect(res.stoppedAt?.id).toBe("r1");
    expect(res.results.every((r) => r.outcome.outcome === "forbidden")).toBe(true);
    expect(await readFile(path.join(wikiDir, PAGE_A), "utf8")).not.toContain("series:");
  });

  test("ONE log.md entry for the group, naming every page it wrote and the seeder", async () => {
    const rows = [
      { ...lintRow("r1", PAGE_A, pageBody("A")), lintMeta: { seededBy: "lint-proposals", findingRelPath: PAGE_B } },
      lintRow("r2", PAGE_B, pageBody("B")),
    ];
    await applyWikiProposalGroup(rows, deps());

    const log = await readFile(path.join(wikiDir, "log.md"), "utf8");
    expect(log.split("## [").length - 1).toBe(1);
    // The headline is the FINDING's page, not `rows[0]` — the rows are ordered
    // by `target_path`, so the first one is an alphabetical accident.
    expect(log).toContain("| B\n");
    expect(log).toContain(`- via lint-proposals, 2 pages: ${PAGE_A}, ${PAGE_B}`);
  });

  test("a title-less lint page headlines its log entry with the PATH, not the topic key", async () => {
    // mimir's plan pages carry no `title:` — measured on a 547-page clone, an
    // accepted group logged `## [date] update |
    // lint:series-unnamed:2b4a4375643a:plans/muninn-spec-driven-dev-loop.md`.
    // A lint row's topic key is `<group>:<relPath>` by construction and can
    // never be a readable title.
    const raw = "---\nstatus_date: 2026-09-01\n---\n\nBody.\n";
    await writeFile(path.join(wikiDir, "plans/untitled.mdx"), raw);
    await applyWikiProposalGroup([lintRow("r1", "plans/untitled.mdx", raw)], deps());

    const log = await readFile(path.join(wikiDir, "log.md"), "utf8");
    expect(log).toContain("update | plans/untitled.mdx");
    expect(log).not.toContain("lint:series-unnamed:deadbeef1234:");
  });

  test("a STOPPED group commits the pages it wrote, and its subject says so", async () => {
    const commits: Array<{ paths: string[]; message: string }> = [];
    const rows = [lintRow("r1", PAGE_A, pageBody("A")), lintRow("r2", PAGE_B, pageBody("B"))];
    // Both pass the preflight CAS; B's WRITE then fails, which is the stop the
    // preflight cannot see (a stale member now stops with nothing written).
    await applyWikiProposalGroup(
      rows,
      deps({
        commit: async (paths, message) => { commits.push({ paths, message }); },
        writeFile: async (absPath, content) => {
          if (absPath.endsWith(PAGE_B)) throw new Error("disk full");
          await mkdir(path.dirname(absPath), { recursive: true });
          await writeFile(absPath, content);
        },
      }),
    );
    expect(commits).toHaveLength(1);
    // `log.md` is not a page. Counting the rows the apply REACHED said
    // "2 pages" over a commit staging one.
    expect(commits[0]!.paths.sort()).toEqual([PAGE_A, "log.md"].sort());
    expect(commits[0]!.message).toContain("1 page (");
  });

  test("a lint draft is written byte-exact — no alias strip, no link containment, no newline collapse", async () => {
    // A page whose body carries a wikilink to a page that does NOT exist, an
    // alias another page owns, and TWO trailing newlines. All three are things
    // the model-containment passes would rewrite on a drafted page; on a lint row
    // the diff the reviewer approved is the whole edit.
    const raw = "---\ntitle: C\naliases: [Owned]\n---\n\nSee [[No Such Page]].\n\n";
    await writeFile(path.join(wikiDir, "plans/c.mdx"), raw);
    await writeFile(
      path.join(wikiDir, "plans/owner.mdx"),
      "---\ntitle: Owner\naliases: [Owned]\n---\n\nBody.\n",
    );
    const expected = raw.replace("---\n\n", "series: prov\n---\n\n");
    const res = await applyWikiProposalGroup([lintRow("r1", "plans/c.mdx", raw)], deps());

    expect(res.results[0]!.outcome.outcome).toBe("applied");
    expect(await readFile(path.join(wikiDir, "plans/c.mdx"), "utf8")).toBe(expected);
  });

  // F35 (arch review 2026-11-16): a group Accept must stay safe to re-run, and a
  // throw must not cost the pages written before it their log entry and commit.
  describe("re-run and throw safety (F35)", () => {
    const commitsInto = (commits: Array<{ paths: string[]; message: string }>) => async (paths: string[], message: string) => {
      commits.push({ paths: [...paths].sort(), message });
    };

    test("a row that THROWS after an earlier row wrote: the written page is logged, committed and reported, then the throw goes on", async () => {
      const commits: Array<{ paths: string[]; message: string }> = [];
      const reported: string[] = [];
      let calls = 0;
      const realIndex = () => buildWikiIndex(wikiDir);
      const rows = [lintRow("r1", PAGE_A, pageBody("A")), lintRow("r2", PAGE_B, pageBody("B"))];
      // Call 1 is the preflight, call 2 row r1's own read, call 3 row r2's.
      const failing = deps({
        commit: commitsInto(commits),
        getWikiIndex: async () => {
          if (++calls === 3) throw new Error("index read blew up");
          return realIndex();
        },
      });
      const err = await applyWikiProposalGroup(rows, failing, { onRowOutcome: (o) => reported.push(`${o.id}:${o.outcome.outcome}`) }).catch((e) => e);

      expect(String(err)).toContain("index read blew up");
      expect(reported).toEqual(["r1:applied"]);
      expect(await readFile(path.join(wikiDir, PAGE_A), "utf8")).toContain("series: prov");
      expect(await readFile(path.join(wikiDir, PAGE_B), "utf8")).toBe(pageBody("B"));
      const log = await readFile(path.join(wikiDir, "log.md"), "utf8");
      expect(log).toContain(`1 page: ${PAGE_A}`);
      expect(commits).toEqual([{ paths: [PAGE_A, "log.md"].sort(), message: "[lint] fix: 1 page (lint:series-unnamed:deadbeef1234)" }]);
    });

    test("a row whose own write LANDED before it threw counts as written", async () => {
      const commits: Array<{ paths: string[]; message: string }> = [];
      const reported: string[] = [];
      const rows = [lintRow("r1", PAGE_A, pageBody("A")), lintRow("r2", PAGE_B, pageBody("B"))];
      let reindexes = 0;
      const failing = deps({
        commit: commitsInto(commits),
        // A synchronous throw from the reindex kick escapes `applyInner` after
        // the page write, on the second row.
        reindex: (() => {
          if (++reindexes === 2) throw new Error("reindex kick threw");
          return Promise.resolve();
        }) as ApplyDeps["reindex"],
      });
      const err = await applyWikiProposalGroup(rows, failing, { onRowOutcome: (o) => reported.push(`${o.id}:${o.outcome.outcome}`) }).catch((e) => e);

      expect(String(err)).toContain("reindex kick threw");
      expect(reported).toEqual(["r1:applied", "r2:applied"]);
      expect(await readFile(path.join(wikiDir, "log.md"), "utf8")).toContain(`2 pages: ${PAGE_A}, ${PAGE_B}`);
      expect(commits).toHaveLength(1);
      expect(commits[0]!.paths).toEqual([PAGE_A, PAGE_B, "log.md"].sort());
    });

    test("a re-run after a dead pass: the page that pass wrote and never committed is staged and logged ONCE, as `recovered`", async () => {
      const commits: Array<{ paths: string[]; message: string }> = [];
      const rowA = lintRow("r1", PAGE_A, pageBody("A"));
      const rowB = lintRow("r2", PAGE_B, pageBody("B"));
      // The dead pass wrote A and died before its log entry and its commit.
      await writeFile(path.join(wikiDir, PAGE_A), rowA.draft);
      const res = await applyWikiProposalGroup(
        [rowA, rowB],
        deps({ commit: commitsInto(commits), hasUncommittedChanges: async (rel) => rel === PAGE_A }),
      );

      expect(res.results[0]).toMatchObject({ id: "r1", outcome: { outcome: "applied", noop: true }, recovered: true });
      expect(res.results[1]).not.toHaveProperty("recovered");
      const log = await readFile(path.join(wikiDir, "log.md"), "utf8");
      expect(log.split("## [").length - 1).toBe(1);
      expect(log).toContain(`2 pages: ${PAGE_A}, ${PAGE_B}`);
      expect(commits).toEqual([{ paths: [PAGE_A, PAGE_B, "log.md"].sort(), message: "[lint] fix: 2 pages (lint:series-unnamed:deadbeef1234)" }]);
    });

    test("a no-op page that is already committed is NOT recovered: no second log entry, nothing staged", async () => {
      const commits: Array<{ paths: string[]; message: string }> = [];
      const rowA = lintRow("r1", PAGE_A, pageBody("A"));
      await writeFile(path.join(wikiDir, PAGE_A), rowA.draft);
      const res = await applyWikiProposalGroup([rowA], deps({ commit: commitsInto(commits), hasUncommittedChanges: async () => false }));

      expect(res.results[0]).not.toHaveProperty("recovered");
      expect(commits).toEqual([]);
      expect(await Bun.file(path.join(wikiDir, "log.md")).exists()).toBe(false);
    });
  });

  // The commit's result reaches the caller, so a route can say the page is
  // written and logged but not committed.
  describe("the commit result is reported (onCommit)", () => {
    const rows = () => [lintRow("r1", PAGE_A, pageBody("A")), lintRow("r2", PAGE_B, pageBody("B"))];

    test("a group apply reports the commit seam's result", async () => {
      const seen: CommitWikiResult[] = [];
      await applyWikiProposalGroup(rows(), deps({ commit: async () => ({ committed: false, reason: "error" }) }), {
        onCommit: (r) => seen.push(r),
      });
      expect(seen).toEqual([{ committed: false, reason: "error" }]);
    });

    test("a group apply whose commit THROWS reports `error`", async () => {
      const seen: CommitWikiResult[] = [];
      await applyWikiProposalGroup(
        rows(),
        deps({
          commit: async () => {
            throw new Error("index.lock exists");
          },
        }),
        { onCommit: (r) => seen.push(r) },
      );
      expect(seen).toEqual([{ committed: false, reason: "error" }]);
    });

    test("a group apply that staged nothing reports nothing", async () => {
      const seen: CommitWikiResult[] = [];
      let calls = 0;
      const rowA = lintRow("r1", PAGE_A, pageBody("A"));
      await writeFile(path.join(wikiDir, PAGE_A), rowA.draft);
      await applyWikiProposalGroup(
        [rowA],
        deps({
          commit: async () => {
            calls++;
            return { committed: false, reason: "error" };
          },
          hasUncommittedChanges: async () => false,
        }),
        { onCommit: (r) => seen.push(r) },
      );
      expect(calls).toBe(0);
      expect(seen).toEqual([]);
    });

    test("a group settle reports the commit of the pages it logged", async () => {
      const seen: CommitWikiResult[] = [];
      const rowA = lintRow("r1", PAGE_A, pageBody("A"));
      await writeFile(path.join(wikiDir, PAGE_A), rowA.draft);
      const settled = await settleWrittenGroupRows(
        [rowA],
        deps({ commit: async () => ({ committed: false, reason: "not-default-branch" }), hasUncommittedChanges: async () => true }),
        async () => true,
        { onCommit: (r) => seen.push(r) },
      );
      expect(settled.map((r) => r.id)).toEqual(["r1"]);
      expect(seen).toEqual([{ committed: false, reason: "not-default-branch" }]);
    });

    test("a group settle with nothing to log commits nothing and reports nothing", async () => {
      const seen: CommitWikiResult[] = [];
      const rowA = lintRow("r1", PAGE_A, pageBody("A"));
      await writeFile(path.join(wikiDir, PAGE_A), rowA.draft);
      await settleWrittenGroupRows(
        [rowA],
        deps({ commit: async () => ({ committed: false, reason: "error" }), hasUncommittedChanges: async () => false }),
        async () => true,
        { onCommit: (r) => seen.push(r) },
      );
      expect(seen).toEqual([]);
    });

    test("a single apply reports the commit seam's result", async () => {
      const seen: CommitWikiResult[] = [];
      const res = await applyWikiProposal(makeProposal(), deps({ commit: async () => ({ committed: false, reason: "nothing-to-commit" }) }), {
        onCommit: (r) => seen.push(r),
      });
      expect(res.outcome).toBe("applied");
      expect(seen).toEqual([{ committed: false, reason: "nothing-to-commit" }]);
    });

    test("a single apply whose commit THROWS reports `error`", async () => {
      const seen: CommitWikiResult[] = [];
      await applyWikiProposal(
        makeProposal(),
        deps({
          commit: async () => {
            throw new Error("no git identity");
          },
        }),
        { onCommit: (r) => seen.push(r) },
      );
      expect(seen).toEqual([{ committed: false, reason: "error" }]);
    });
  });
});

// Finding 63: the gate's listing and the apply step must agree on "this page
// changed since the draft". One predicate, read by both.
describe("updateBaseDrift", () => {
  const page = "---\ntitle: A\n---\n\nBody.\n";
  test("the page as drafted is not drift", () => {
    expect(updateBaseDrift(sha256(page), page)).toBeNull();
  });
  test("a page edited since the draft is drift", () => {
    expect(updateBaseDrift(sha256(page), page + "More.\n")).toBe("target file changed since drafting");
  });
  test("a vanished page is drift", () => {
    expect(updateBaseDrift(sha256(page), null)).toBe("target file no longer exists");
  });
  test("a row with no base hash cannot prove anything, so it is drift", () => {
    expect(updateBaseDrift(null, page)).toBe("target file changed since drafting");
  });
});

// ── Stale check groups (kind `stale-check`, PR 3 of muninn-wiki-drift-check) ──
describe("applyWikiProposalGroup — a Stale check card", () => {
  let wikiDir: string;
  const A = "notes/a.md";
  const B = "notes/b.md";
  // A dangling wikilink already on page A: a Stale check Accept must leave it.
  const A_TEXT = "---\ntitle: A\n---\n\nThe pin in [[hub]] landed on 23.05.\n\nSee [[No Such Page]] too.\n";
  const B_TEXT = "---\ntitle: B\n---\n\nSince [[hub]] moved on 2.06 the pin is draft.\n";
  const HUB = "---\ntitle: Hub\n---\n\nThe hub.\n";

  const editOf = (page: string, old: string, text: string) => ({ kind: "passage" as const, page, link: "hub.md", old, text, variant: "new" as const });
  function staleRow(id: string, page: string, current: string, old: string, text: string): WikiProposal {
    return makeProposal({
      id,
      wikiName: "w",
      botName: "w",
      kind: "stale-check",
      mode: "update",
      groupKey: "stale-check:hub.md:2",
      topicKey: `stale-check:hub.md:${page}:x`,
      targetPath: page,
      baseHash: sha256(current),
      draft: current.replace(old, text),
      sourceDocs: [],
      relatedPages: [],
      staleMeta: { changed: "hub.md", edits: [editOf(page, old, text)], supersedes: "stale-check:hub.md:1" },
    });
  }

  function deps(overrides: Partial<ApplyDeps> = {}): ApplyDeps {
    return {
      wikiDir,
      now: () => Date.parse("2026-10-28T10:00:00Z"),
      readFile: async (absPath) => {
        try {
          return await readFile(absPath, "utf8");
        } catch {
          return null;
        }
      },
      writeFile: async (absPath, content) => {
        await mkdir(path.dirname(absPath), { recursive: true });
        await writeFile(absPath, content);
      },
      getWikiIndex: () => buildWikiIndex(wikiDir),
      refreshIndex: async () => {},
      reindex: async () => {},
      ...overrides,
    };
  }

  beforeEach(async () => {
    wikiDir = await testTempDir(path.join(tmpdir(), "gardener-stale-"));
    __resetWikiWriteQueueForTest();
    await mkdir(path.join(wikiDir, "notes"), { recursive: true });
    await writeFile(path.join(wikiDir, "hub.md"), HUB);
    await writeFile(path.join(wikiDir, A), A_TEXT);
    await writeFile(path.join(wikiDir, B), B_TEXT);
  });
  afterEach(async () => {
    await rm(wikiDir, { recursive: true, force: true });
  });

  test("Accept writes both pages byte-exact, one log.md entry naming both under the changed page, one commit", async () => {
    const commits: [string[], string][] = [];
    const rows = [staleRow("r1", A, A_TEXT, "landed on 23.05", "landed on 18.06"), staleRow("r2", B, B_TEXT, "the pin is draft", "the pin is shipped")];
    const res = await applyWikiProposalGroup(rows, deps({ commit: async (paths, message) => void commits.push([paths, message]) }));
    expect(res.stoppedAt).toBeUndefined();
    // Mechanical: the pre-existing dangling [[No Such Page]] is untouched, and
    // no trailing-newline normalisation or alias strip runs.
    expect(await readFile(path.join(wikiDir, A), "utf8")).toBe(A_TEXT.replace("landed on 23.05", "landed on 18.06"));
    expect(await readFile(path.join(wikiDir, B), "utf8")).toBe(B_TEXT.replace("the pin is draft", "the pin is shipped"));
    const log = await readFile(path.join(wikiDir, "log.md"), "utf8");
    expect(log.match(/^## \[/gm)).toHaveLength(1);
    expect(log).toContain("## [2026-10-28] update | Stale check: hub.md\n- via stale-check, 2 pages: notes/a.md, notes/b.md");
    expect(commits).toEqual([[[A, "log.md", B], "[stale-check] fix: 2 pages (stale-check:hub.md:2)"]]);
  });

  test("a row whose edits no longer follow from the page stops the group with nothing written", async () => {
    // The CAS holds (same bytes) but the stored draft is not what the edit makes.
    const bad = { ...staleRow("r2", B, B_TEXT, "the pin is draft", "the pin is shipped"), draft: B_TEXT.replace("the pin is draft", "something else") };
    const res = await applyWikiProposalGroup([staleRow("r1", A, A_TEXT, "landed on 23.05", "landed on 18.06"), bad], deps());
    expect(res.stoppedAt?.id).toBe("r2");
    expect(res.stoppedAt?.outcome).toMatchObject({ outcome: "stale", reason: expect.stringContaining("no longer place") });
    expect(await readFile(path.join(wikiDir, A), "utf8")).toBe(A_TEXT);
  });

  test("commit subject, log writer and title by kind", () => {
    const row = staleRow("r1", A, A_TEXT, "landed on 23.05", "landed on 18.06");
    expect(commitMessageFor(row)).toBe("[stale-check] fix: notes/a.md");
    expect(logWriterFor(row)).toBe("stale-check");
    expect(draftTitle(row)).toBe("Stale check: hub.md");
    expect(groupCommitMessageFor("stale-check:hub.md:2", 2, "stale-check")).toBe("[stale-check] fix: 2 pages (stale-check:hub.md:2)");
    expect(groupCommitMessageFor("lint:x:1", 1)).toBe("[lint] fix: 1 page (lint:x:1)");
  });
});
