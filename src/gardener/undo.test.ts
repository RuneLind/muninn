/**
 * Undo on a temporary git wiki. The rows are in memory with the rules of the
 * SQL that keeps them, which `src/db/wiki-proposals.test.ts` runs for real.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { rename, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BotConfig } from "../bots/config.ts";
import type { WikiProposal } from "../db/wiki-proposals.ts";
import { CONFLICT_KINDS, openConflict, unmerged } from "../test/git-conflict.ts";
import { testTempDir } from "../test/temp-dir.ts";
import { sha256 } from "../utils/date-hash.ts";
import { __resetForTest as __resetCommitQueueForTest, runGit } from "../wiki/commit.ts";
import { __resetWikiWriteQueueForTest, runWikiWriteExclusive } from "../wiki/queue.ts";
import { __setReadonlyWikiRootsForTest, __setWikiReadonlyForTest } from "../wiki/readonly.ts";
import { __resetWikiCacheForTest, getWikiIndex } from "../wiki/store.ts";
import { applyDepsFor, runApproval, type ApprovalDeps } from "./approve.ts";
import { previewUndo, undoAutoAdd, UNDO_WINDOW_MS, type UndoDeps, type UndoOutcome } from "./undo.ts";

const BOT = "undobot";
const A = "sources/Page A.mdx";
const B = "sources/Page B.mdx";
const HOST = "concepts/Host.md";
const DAY = 24 * 60 * 60 * 1000;
const BEGUN = ". An undo has already begun, so some links to the page may be gone";

let root = "";
let rows: Map<string, WikiProposal>;
let reindexed: string[] = [];
let sleeps = 0;
const realFetch = globalThis.fetch;

const abs = (rel: string) => path.join(root, rel);
const read = (rel: string) => Bun.file(abs(rel)).text();
const exists = (rel: string) => Bun.file(abs(rel)).exists();
const write = (rel: string, text: string) => Bun.write(abs(rel), text);
const git = async (...args: string[]) => {
  const r = await runGit(root, args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
};
const commitAll = async () => {
  await git("add", "-A");
  await git("commit", "-q", "--allow-empty", "-m", "test");
};
const dirty = () => git("status", "--porcelain", "-uall");
const page = (title: string, body = "Body.") => `---\ntype: source\ntitle: ${title}\n---\n\n# ${title}\n\n${body}\n`;
const draftOf = (rel: string) => page(path.basename(rel, ".mdx"));

/** Put a page in the wiki the way a capture will: a marked, claimed row through
 *  the real apply. `related` gets the «See also» line. */
async function add(rel: string, over: Partial<WikiProposal> = {}, related: string[] = []): Promise<string> {
  const id = rel;
  rows.set(id, {
    id, botName: BOT, wikiName: null, topicKey: rel, kind: "source", mode: "create", targetPath: rel, status: "approved",
    draft: draftOf(rel), baseHash: null, rationale: null, sourceDocs: [], relatedPages: related.map((title) => ({ title })),
    containedLinks: null, createdAt: 1, resolvedAt: null, groupKey: null, lintMeta: null,
    autoMeta: { addedAt: Date.now(), hashes: [] }, ...over,
  } as WikiProposal);
  const r = await runApproval(rows.get(id)!, approvalDeps());
  if (!r.claimed || r.outcome !== "applied") throw new Error(`not applied: ${JSON.stringify(r)}`);
  rows.set(id, { ...rows.get(id)!, status: "applied" });
  return id;
}

function patch(id: string, over: Partial<WikiProposal>) {
  rows.set(id, { ...rows.get(id)!, ...over });
}

const addLinkedPageHash: ApprovalDeps["addLinkedPageHash"] = async (_scope, rel, before, after) => {
  const r = rows.get(rel);
  if (!r?.autoMeta?.hashes.includes(before)) return false;
  patch(rel, { autoMeta: { ...r.autoMeta, hashes: [...r.autoMeta.hashes, after] } });
  return true;
};

const approvalDeps = (): ApprovalDeps => ({
  claim: async (id) => rows.get(id)!,
  getBots: () => [{ name: BOT, wikiDir: root, wikiAutoCommit: { push: false } } as BotConfig],
  readFactcheckMark: async () => null,
  saveOwnPageHash: async (id, hash) => {
    const r = rows.get(id)!;
    if (!r.autoMeta) return false;
    patch(id, { autoMeta: { ...r.autoMeta, hashes: [...r.autoMeta.hashes, hash] } });
    return true;
  },
  addLinkedPageHash,
});

function deps(over: Partial<UndoDeps> = {}, apply: Partial<UndoDeps["apply"]> = {}): UndoDeps {
  return {
    apply: { ...applyDepsFor(root, false), ...apply },
    getRow: async (id) => structuredClone(rows.get(id) ?? null),
    saveUndo: async (id, undo) => {
      const r = rows.get(id)!;
      if (r.status !== "applied" || !r.autoMeta) return false;
      patch(id, { autoMeta: { ...r.autoMeta, undo: structuredClone(undo) } });
      return true;
    },
    finishUndo: async (id, finishedAt) => {
      const r = rows.get(id)!;
      if (r.status !== "applied" || !r.autoMeta?.undo) return false;
      patch(id, { status: "rejected", autoMeta: { ...r.autoMeta, undo: { ...r.autoMeta.undo, finishedAt } } });
      return true;
    },
    addLinkedPageHash,
    reindex: (c) => void reindexed.push(c),
    sleep: async () => void sleeps++,
    ...over,
  };
}

/** Every file but `log.md` and git's own. */
async function snapshot(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for await (const f of new Bun.Glob("**/*").scan({ cwd: root })) if (f !== "log.md") out[f] = await read(f);
  return out;
}
const logEntries = async (rel: string) => (await read("log.md")).split(`removed ${rel}`).length - 1;

beforeEach(async () => {
  rows = new Map();
  reindexed = [];
  sleeps = 0;
  globalThis.fetch = (async () => new Response("{}")) as unknown as typeof fetch; // the apply's reindex
  root = await testTempDir(path.join(tmpdir(), "undo-"));
  await runGit(root, ["init", "-q", "-b", "main"]);
  await git("config", "user.email", "t@example.com");
  await git("config", "user.name", "T");
  await git("config", "commit.gpgsign", "false");
  await write("index.md", "# Index\n\n## Sources\n\n- [[Other]] — a page\n");
  await write("log.md", "# Log\n\n## [2026-01-01] ingest | Other\n- x\n");
  await write("sources/Other.mdx", page("Other"));
  await write(HOST, "---\ntitle: Host\nsources: [\"[[Other]]\"]\n---\n\n# Host\n\nText.\n");
  await commitAll();
  __resetWikiCacheForTest();
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  __setReadonlyWikiRootsForTest();
  __setWikiReadonlyForTest();
  __resetWikiCacheForTest();
  __resetCommitQueueForTest();
  __resetWikiWriteQueueForTest();
  await rm(root, { recursive: true, force: true });
});

describe("a plain undo", () => {
  test("the page and every link to it go, in one commit, and the row is rejected", async () => {
    const before = await snapshot();
    await add(A, {}, ["Host"]);
    await write("index.md", (await read("index.md")) + "- [[Page A]] — a talk\n");
    await commitAll();
    expect(await read(HOST)).toContain("- [[Page A]]");
    const commits = Number(await git("rev-list", "--count", "HEAD"));

    const r = await undoAutoAdd(A, deps());
    expect(r).toMatchObject({ outcome: "undone", pages: [HOST], commit: { committed: true } });
    expect(await snapshot()).toEqual(before);
    expect(await dirty()).toBe("");
    expect(Number(await git("rev-list", "--count", "HEAD"))).toBe(commits + 1);
    expect(await git("log", "-1", "--format=%s")).toContain(`[gardener] undo: ${A}`);
    expect(await read("log.md")).toMatch(/## \[\d{4}-\d\d-\d\d\] undo \| Page A\n- via wiki-gardener, removed sources\/Page A\.mdx/);
    expect(rows.get(A)).toMatchObject({ status: "rejected", autoMeta: { undo: { finishedAt: expect.any(Number) } } });
    expect(reindexed).toEqual(["wiki"]);
    // The reader's cached index has forgotten the page.
    expect((await getWikiIndex({ root }))!.resolveRelPath(A)).toBeUndefined();
  });

  test("log.md, and a page that only shows the link as code, are left alone", async () => {
    await add(A);
    await write("log.md", (await read("log.md")) + "- on [[Page A]]\n");
    await write("concepts/Code.md", "# Code\n\nWrite `[[Page A]]`.\n");
    await commitAll();
    expect(await undoAutoAdd(A, deps())).toMatchObject({ outcome: "undone", pages: [] });
    expect(await read("log.md")).toContain("- on [[Page A]]");
    expect(await read("concepts/Code.md")).toContain("`[[Page A]]`");
  });

  test("a page the reader hides behind a same-named one is cleaned too", async () => {
    await add(A);
    await write("concepts/Twin.md", "# Twin\n");
    await write("sources/Twin.mdx", "# Twin\n\nOn [[Page A]].\n");
    await write("blogs/Twin.html", "<p>[[Page A]]</p>\n");
    await commitAll();
    expect(await undoAutoAdd(A, deps())).toMatchObject({ outcome: "undone", pages: ["sources/Twin.mdx"] });
    expect(await read("sources/Twin.mdx")).toContain("On **Page A**.");
    expect(await read("blogs/Twin.html")).toContain("[[Page A]]");
  });

  test("someone's uncommitted edit in index.md does not hold it back", async () => {
    await add(A);
    await write("index.md", (await read("index.md")) + "- [[Page A]] — a talk\n- [[Mine]]\n");
    expect((await undoAutoAdd(A, deps())).outcome).toBe("undone");
    expect(await read("index.md")).toContain("- [[Mine]]");
    expect(sleeps).toBe(0);
  });

  test("the row is not read again once the undo is done", async () => {
    await add(A);
    let done = false;
    const r = await undoAutoAdd(A, deps({
      getRow: async (id) => (done ? Promise.reject(new Error("db")) : deps().getRow(id)),
      finishUndo: async (id, at) => (done = await deps().finishUndo(id, at)),
    }));
    expect(r).toMatchObject({ outcome: "undone", commit: { committed: true } });
    expect(reindexed).toEqual(["wiki"]);
  });

  test("two at once: one undoes, the other says it is done", async () => {
    await add(A, {}, ["Host"]);
    const both = await Promise.all([undoAutoAdd(A, deps()), undoAutoAdd(A, deps())]);
    expect(both.map((r) => r.outcome).sort()).toEqual(["already-undone", "undone"]);
    expect(await logEntries(A)).toBe(1);
    expect(await dirty()).toBe("");
  });

  test("a page that was never committed, whose See also line was not either", async () => {
    const before = await snapshot();
    await add(A);
    await git("reset", "-q", "--hard", "HEAD~1");
    // The apply's bytes, written and then left out of any commit.
    await write(A, draftOf(A));
    await write(HOST, (await read(HOST)) + "\n## See also\n- [[Page A]]\n");
    const r = await undoAutoAdd(A, deps());
    expect(r).toMatchObject({ outcome: "undone", commit: { committed: true } });
    expect(await snapshot()).toEqual(before);
    expect(await dirty()).toBe("");
  });

  test("the same page once it was staged", async () => {
    await add(A);
    await git("reset", "-q", "--soft", "HEAD~1");
    const r = await undoAutoAdd(A, deps());
    expect(r).toMatchObject({ outcome: "undone", commit: { committed: true } });
    expect(await dirty()).toBe("");
  });

  test("a page whose path starts like another's gets its own log entry", async () => {
    await add(A);
    await undoAutoAdd(A, deps());
    const md = "sources/Page A.md";
    await add(md, { draft: rows.get(A)!.draft }); // the same title, so only the path tells them apart
    await undoAutoAdd(md, deps());
    expect((await read("log.md")).split("\n").filter((l) => l.startsWith("- via wiki-gardener, removed"))).toEqual([
      `- via wiki-gardener, removed ${md}`,
      `- via wiki-gardener, removed ${A}`,
    ]);
  });

  test("the same page added and undone twice in a day is logged twice", async () => {
    for (let i = 0; i < 2; i++) {
      await add(A);
      expect((await undoAutoAdd(A, deps())).outcome).toBe("undone");
    }
    expect(await logEntries(A)).toBe(2);
  });

  test("right after another page's Approve", async () => {
    await add(A, {}, ["Host"]);
    const [, r] = await Promise.all([add(B, { autoMeta: null }, ["Host"]), undoAutoAdd(A, deps({ sleep: (ms) => Bun.sleep(ms / 10) }))]);
    expect(r.outcome).toBe("undone");
    expect(await read(HOST)).toContain("- [[Page B]]");
    expect(await read(HOST)).not.toContain("Page A");
    expect(await dirty()).toBe("");
  });

  test("outside git, and with no index.md", async () => {
    await add(A, {}, ["Host"]);
    await rm(abs(".git"), { recursive: true });
    await unlink(abs("index.md"));
    expect((await undoAutoAdd(A, deps())).outcome).toBe("undone");
    expect(await exists(A)).toBe(false);
  });
});

describe("pages added with no click that link to each other", () => {
  test("undo A, then B that links to it", async () => {
    await add(A);
    await add(B, { draft: page("Page B", "On [[Page A]].") });
    expect((await undoAutoAdd(A, deps())).outcome).toBe("undone");
    expect(await read(B)).toContain("On **Page A**.");
    expect((await undoAutoAdd(B, deps())).outcome).toBe("undone");
    expect(await exists(B)).toBe(false);
  });

  test("A with B's See also line on it can still be undone", async () => {
    await add(A);
    await add(B, {}, ["Page A"]);
    expect(await read(A)).toContain("- [[Page B]]");
    expect((await undoAutoAdd(A, deps())).outcome).toBe("undone");
  });

  test("not when A was edited by hand before that line", async () => {
    await add(A);
    await write(A, (await read(A)) + "\nMine.\n");
    await commitAll();
    __resetWikiCacheForTest();
    await add(B, {}, ["Page A"]);
    expect((await undoAutoAdd(A, deps())).outcome).toBe("edited");
    expect(await read(A)).toContain("Mine.");
  });

  test("a hash that cannot be saved costs that page its own undo, not this one", async () => {
    await add(A);
    await add(B, { draft: page("Page B", "On [[Page A]].") });
    expect((await undoAutoAdd(A, deps({ addLinkedPageHash: () => Promise.reject(new Error("db")) }))).outcome).toBe("undone");
    expect((await undoAutoAdd(B, deps())).outcome).toBe("edited");
  });
});

describe("a refusal writes nothing", () => {
  async function refused(want: UndoOutcome["outcome"], over: Partial<UndoDeps> = {}) {
    const files = { ...(await snapshot()), log: await read("log.md") };
    const row = structuredClone(rows.get(A));
    const r = await undoAutoAdd(A, deps(over));
    expect(r.outcome).toBe(want);
    expect({ ...(await snapshot()), log: await read("log.md") }).toEqual(files);
    expect(rows.get(A)).toEqual(row!);
    return r;
  }

  test("edited since it was added", async () => {
    await add(A, {}, ["Host"]);
    await write(A, (await read(A)) + "x");
    await refused("edited");
  });

  test("more than 7 days old, unless the undo has started", async () => {
    await add(A);
    const old = { addedAt: Date.now() - UNDO_WINDOW_MS - DAY, hashes: rows.get(A)!.autoMeta!.hashes };
    patch(A, { autoMeta: old });
    await refused("too-old");
    patch(A, { autoMeta: { ...old, undo: { logEntry: "## [2026-01-02] undo | Page A\n- x", logEntriesBefore: 0, pages: {} } } });
    expect((await undoAutoAdd(A, deps())).outcome).toBe("undone");
  });

  test("approved by hand, or not in the wiki yet", async () => {
    await add(A);
    const marked = rows.get(A)!;
    patch(A, { autoMeta: null });
    await refused("not-auto");
    rows.set(A, { ...marked, status: "approved" });
    await refused("not-auto");
  });

  test("removed by hand", async () => {
    await add(A);
    await unlink(abs(A));
    await refused("gone");
  });

  test("someone's uncommitted edit on a page that links to it", async () => {
    await add(A, {}, ["Host"]);
    await write(HOST, (await read(HOST)).replace("Text.", "Half a sent"));
    const r = await refused("busy");
    expect(r).toMatchObject({ pages: [HOST], reason: `Uncommitted changes in ${HOST}. Commit them and try again` });
    expect(sleeps).toBeGreaterThan(2);
  });

  test("it waits for a commit that is on its way", async () => {
    await add(A, {}, ["Host"]);
    await write(HOST, (await read(HOST)).replace("Text.", "New text."));
    const r = await undoAutoAdd(A, deps({ sleep: async () => void (++sleeps === 2 && (await commitAll())) }));
    expect(r.outcome).toBe("undone");
    expect(await read(HOST)).toContain("New text.");
  });

  test("a link that would go back to another page once this one is gone", async () => {
    await write("concepts/Older.md", "---\ntitle: Older\naliases: [Page A]\n---\n\nText.\n");
    await write("concepts/Human.md", "# Human\n\nRead [[Page A]] first.\n");
    await write("concepts/Zed.md", "# Zed\n\nOn [[sources/Page A]].\n");
    await commitAll();
    await add(A);
    expect(await refused("by-hand")).toMatchObject({ pages: ["concepts/Human.md"], reason: expect.stringContaining("another page") });
    // The other page can have the name as its title, or as its file name.
    await write("concepts/Older.md", "---\ntitle: Page A\n---\n\nText.\n");
    await commitAll();
    expect(await refused("by-hand")).toMatchObject({ pages: ["concepts/Human.md"] });
    await unlink(abs("concepts/Older.md"));
    await write("talks/Page A.mdx", "---\ntitle: Older\n---\n\nText.\n");
    await commitAll();
    expect(await refused("by-hand")).toMatchObject({ pages: ["concepts/Human.md"] });
    await unlink(abs("talks/Page A.mdx"));
    // Or be a page that this one hides, which comes back with names of its own.
    await write("blogs/Page A.html", "<title>Older</title>");
    await commitAll();
    expect(await refused("by-hand")).toMatchObject({ reason: expect.stringContaining("hides another page") });
    await unlink(abs("blogs/Page A.html"));
    // One that another page hides is no matter.
    await write("concepts/Twin.md", "# Twin\n");
    await write("blogs/Twin.html", "<title>Twin</title>");
    // A link that names the page itself is not in doubt.
    await write("concepts/Human.md", "# Human\n\nRead [[sources/Page A]] first.\n");
    await commitAll();
    expect((await undoAutoAdd(A, deps())).outcome).toBe("undone");
  });

  test("a page the wiki lists under another path", async () => {
    // Same stem, and `.md` wins: `[[Page A]]` now names a person's page.
    await add(A, {}, ["Host"]);
    await write("concepts/Page A.md", "# Page A\n\nMine.\n");
    await commitAll();
    await refused("by-hand");
    // Nor when an undo has started: the page is still there to be judged.
    const auto = rows.get(A)!.autoMeta!;
    patch(A, { autoMeta: { ...auto, undo: { logEntry: "x", logEntriesBefore: 0, pages: {} } } });
    await refused("by-hand");
    patch(A, { autoMeta: auto });
    await unlink(abs("concepts/Page A.md"));
    // Renamed by case only: a case-insensitive disk still finds it.
    await rename(abs(A), abs("sources/page a.mdx"));
    expect(["by-hand", "gone"]).toContain((await undoAutoAdd(A, deps())).outcome);
    await rename(abs("sources/page a.mdx"), abs(A));
    // The row's path in one Unicode form, the file's in the other.
    const nfd = "sources/Bl\u0061\u030A.mdx";
    await write(nfd, await read(A));
    await unlink(abs(A));
    patch(A, { targetPath: nfd.normalize("NFC") });
    // Linux does not find it under that name at all.
    expect(["by-hand", "gone"]).toContain((await undoAutoAdd(A, deps())).outcome);
    expect(await exists(nfd)).toBe(true);
  });

  test("a page whose path, but for its case, is another page's", async () => {
    await add(A);
    // Only a case-sensitive disk holds both, so the index says it here: the other
    // page comes first, and this page's title still leads to it.
    const freshIndex = async () => {
      const index = (await getWikiIndex({ root, refresh: true }))!;
      const twin = { ...index.resolveRelPath(A)!, relPath: "sources/page a.mdx" };
      return { ...index, resolveRelPath: (p: string) => (p === A ? twin : index.resolveRelPath(p)) };
    };
    await refused("by-hand", { freshIndex });
  });

  test("a link it cannot take out, or a title no link can spell", async () => {
    await add(A);
    await write("concepts/Wrapped.md", "# W\n\nSee [the long\ntalk](../sources/Page%20A.mdx).\n");
    await commitAll();
    expect(await refused("by-hand")).toMatchObject({ pages: ["concepts/Wrapped.md"] });
    await git("rm", "-q", "concepts/Wrapped.md");
    await commitAll();
    for (const [i, title] of ["C# Tips", "A|B", "A [b", "A] b", "D]] b", "E]] [[F", "A\\B"].entries()) {
      const rel = `sources/odd-${i}.mdx`;
      await add(rel, { draft: page(title).replace("title:", `aliases: [${title[0]}${i}, ${title.split("]]")[0]}]\ntitle:`) }, ["Host"]); // with muninn's own link to it
      expect([title, (await undoAutoAdd(rel, deps())).outcome]).toEqual([title, "by-hand"]);
      expect(await exists(rel)).toBe(true);
    }
  });

  test("a page whose title already names an older page", async () => {
    await write("concepts/Older.md", "---\ntitle: Older\naliases: [Page A]\n---\n\nText.\n");
    await commitAll();
    const rel = "sources/page-a-talk.mdx";
    await add(rel, { draft: page("Page A") }, ["Host"]);
    // Muninn's own line on Host leads to the older page.
    expect(await read(HOST)).toContain("- [[Page A]]");
    expect((await undoAutoAdd(rel, deps())).outcome).toBe("by-hand");
    expect(await exists(rel)).toBe(true);
  });

  test("the row changed while undo ran", async () => {
    await add(A, {}, ["Host"]);
    await refused("not-auto", { saveUndo: async () => false });
    await refused("gone", { getRow: async () => null });
  });

  test("a page whose git state cannot be read counts as someone's edit", async () => {
    await add(A, {}, ["Host"]);
    const before = await snapshot();
    expect(await undoAutoAdd(A, deps({}, { hasUncommittedChanges: async () => null }))).toMatchObject({ outcome: "busy", pages: [HOST] });
    expect(await snapshot()).toEqual(before);
  });

  test("a read-only wiki", async () => {
    await add(A);
    __setReadonlyWikiRootsForTest([root]);
    await refused("readonly");
    __setReadonlyWikiRootsForTest();
    __setWikiReadonlyForTest(true);
    await refused("readonly");
  });

  test("a target path outside the wiki", async () => {
    await add(A);
    patch(A, { targetPath: "../outside.md" });
    await refused("by-hand");
  });

  test("a page that taking the link out would damage", async () => {
    await add(A);
    const host = (frontmatter: string) => `---\ntitle: Host\n${frontmatter}\n---\n\nText.\n`;
    for (const fm of ['up: [[Page A: Part 2|Page A: two]]', 'sources:\n  - "[[Page A]]"\n  # a note\n  - "[[Other]]"']) {
      await write(HOST, host(fm).replace("Page A: Part 2", "Page A"));
      await commitAll();
      expect(await refused("by-hand")).toMatchObject({ pages: [HOST], reason: expect.stringContaining("damage") });
    }
    // Not UTF-8: writing it back would replace the byte.
    await Bun.write(abs(HOST), Buffer.concat([Buffer.from("# Host\n\n[[Page A]] "), Buffer.from([0xf8]), Buffer.from("\n")]));
    await commitAll();
    const bytes = await Bun.file(abs(HOST)).bytes();
    await refused("by-hand");
    expect(await Bun.file(abs(HOST)).bytes()).toEqual(bytes);
    // A page that was unreadable to a strict parser before is not held against undo.
    await write(HOST, host("up: a: b\nsources: [\"[[Page A]]\"]"));
    await commitAll();
    expect((await undoAutoAdd(A, deps())).outcome).toBe("undone");
    expect(await read(HOST)).toBe(host("up: a: b\nsources: []"));
  });
});

test.each([A, HOST])("%s cannot be read: undo fails and removes nothing", async (unreadable) => {
  await add(A, {}, ["Host"]);
  const { readFile } = applyDepsFor(root, false);
  const before = await snapshot();
  await expect(undoAutoAdd(A, deps({}, { readFile: async (p) => (p === abs(unreadable) ? null : readFile(p)) }))).rejects.toThrow("could not be read");
  expect(await snapshot()).toEqual(before);
  expect(rows.get(A)!.status).toBe("applied");
});

describe("while the wiki's git waits for a person", () => {
  test.each([...CONFLICT_KINDS])("a %s in conflict: undo answers why at once, and changes nothing", async (kind) => {
    await add(A, {}, ["Host"]);
    await openConflict(root, "sources/Other.mdx", kind);
    const before = [await snapshot(), await read("log.md"), await unmerged(root), rows.get(A)!.autoMeta];
    expect(await undoAutoAdd(A, deps())).toEqual({ outcome: "busy", git: true, pages: [], reason: expect.stringMatching(/^The wiki's git repository waits for a person: /) });
    expect(sleeps).toBe(0);
    expect([await snapshot(), await read("log.md"), await unmerged(root), rows.get(A)!.autoMeta]).toEqual(before);
  });

  /** Undo and the check before its click give the same answer. */
  const expectBusy = async (reason: RegExp) => {
    const answer = { outcome: "busy", git: true, pages: [], reason: expect.stringMatching(reason) };
    expect(await previewUndo(structuredClone(rows.get(A)!), { apply: applyDepsFor(root, false) })).toEqual(answer as never);
    expect(await undoAutoAdd(A, deps())).toEqual(answer as never);
  };

  test("a rebase that has not come to the page's commit yet: the page is not «removed by hand»", async () => {
    await git("switch", "-q", "-c", "up");
    await write("sources/Other.mdx", page("Other", "Up."));
    await git("commit", "-qam", "up");
    await git("switch", "-q", "main");
    await write("sources/Other.mdx", page("Other", "Mine."));
    await git("commit", "-qam", "mine");
    await add(A);
    expect((await runGit(root, ["rebase", "up"])).code).not.toBe(0);
    expect(await exists(A)).toBe(false);
    await expectBusy(/git rebase --abort/);
  });

  test("the page itself in conflict: it is not «changed since it was added»", async () => {
    await add(A);
    await openConflict(root, A, "stash pop");
    await expectBusy(/unmerged paths \(sources\/Page A\.mdx\)$/);
    // Half done: the answer says so, as every refusal does then.
    patch(A, { autoMeta: { ...rows.get(A)!.autoMeta!, undo: { logEntry: "x", logEntriesBefore: 0, pages: {}, removing: true } } });
    await expectBusy(/unmerged paths \(sources\/Page A\.mdx\)\. An undo has already begun/);
    expect(rows.get(A)!.autoMeta!.undo!.removing).toBe(true);
    // What is wrong with the row itself still comes first.
    patch(A, { autoMeta: null });
    expect(await undoAutoAdd(A, deps())).toMatchObject({ outcome: "not-auto" });
  });

  test("the check before the click waits out the sync loop's own rebase", async () => {
    await add(A);
    let syncing = true;
    const held = runWikiWriteExclusive(root, async () => { await Bun.sleep(50); syncing = false; });
    const gitBlock = async () => (syncing ? "waits" : null);
    expect(await previewUndo(rows.get(A)!, { apply: { ...applyDepsFor(root, false), gitBlock } })).toMatchObject({ outcome: "ready" });
    await held;
  });
});

describe("the check before the click", () => {
  const preview = async (id: string) => previewUndo(structuredClone(rows.get(id)!), { apply: applyDepsFor(root, false) });

  test("names the pages undo then edits, and writes nothing", async () => {
    await add(A, {}, ["Host"]);
    await write("index.md", (await read("index.md")) + "- [[Page A]] — a talk\n");
    await commitAll();
    const [files, log, row] = [await snapshot(), await read("log.md"), structuredClone(rows.get(A))];
    expect(await preview(A)).toEqual({ outcome: "ready", pages: [HOST], index: true, exists: true });
    expect([await snapshot(), await read("log.md"), rows.get(A)!]).toEqual([files, log, row!]);
    expect(await undoAutoAdd(A, deps())).toMatchObject({ outcome: "undone", pages: [HOST] });
  });

  test("a stopped undo names what is left, and keeps its «removing»", async () => {
    await add(A, {}, ["Host"]);
    const undo = { logEntry: "x", logEntriesBefore: 0, pages: {}, removing: true as const };
    patch(A, { autoMeta: { ...rows.get(A)!.autoMeta!, undo } });
    expect(await preview(A)).toEqual({ outcome: "ready", pages: [HOST], index: false, exists: true });
    expect(rows.get(A)!.autoMeta!.undo).toEqual(undo);
    await rm(abs(A));
    expect(await preview(A)).toEqual({ outcome: "ready", pages: [], index: false, exists: false });
  });

  test("gives undo's own reason when it cannot be done", async () => {
    const same = async (outcome: string) => {
      const seen = await preview(A);
      expect(seen.outcome).toBe(outcome as never);
      expect(await undoAutoAdd(A, deps())).toEqual(seen as never);
    };
    await add(A);
    await commitAll();
    const added = rows.get(A)!;
    patch(A, { autoMeta: null });
    await same("not-auto");
    patch(A, { autoMeta: { ...added.autoMeta!, addedAt: Date.now() - UNDO_WINDOW_MS - DAY } });
    await same("too-old");
    rows.set(A, added);
    await write(HOST, (await read(HOST)) + "\nOn [the\npage](../sources/Page%20A.mdx).\n");
    await commitAll();
    __resetWikiCacheForTest();
    await same("by-hand");
    await write(A, "mine");
    await same("edited");
    await unlink(abs(A));
    await same("gone");
    __setReadonlyWikiRootsForTest([root]);
    await same("readonly");
    __setReadonlyWikiRootsForTest();
    __setWikiReadonlyForTest(true);
    await same("readonly");
  });
});

describe("a hand edit while undo runs", () => {
  test("on the page itself: it is kept, and undo says so", async () => {
    await add(A, {}, ["Host"]);
    const r = await undoAutoAdd(A, deps({
      addLinkedPageHash: async () => void (await write(A, "mine\n")),
    }));
    // The cleaned links are committed, and the answer says how that went.
    expect(r).toMatchObject({ outcome: "edited", commit: { committed: true } });
    expect(r).toMatchObject({ reason: expect.stringContaining(BEGUN) });
    // Undo is no longer about to remove it: gone later means a person did that.
    expect(rows.get(A)!.autoMeta!.undo!.removing).toBeUndefined();
    expect(await read(A)).toBe("mine\n");
    expect(rows.get(A)!.status).toBe("applied");
    expect(await logEntries(A)).toBe(0);
  });

  test("on a page it is about to clean: that edit is kept", async () => {
    await add(A, {}, ["Host"]);
    const theirs = (await read(HOST)) + "theirs\n";
    const r = await undoAutoAdd(A, deps({
      saveUndo: async (id, undo) => {
        await write(HOST, theirs);
        return deps().saveUndo(id, undo);
      },
    }));
    expect(r.outcome).toBe("busy");
    expect(await read(HOST)).toBe(theirs);
    expect(await exists(A)).toBe(true);
  });
});

describe("a linking page that changes while others are cleaned", () => {
  const AAA = "concepts/Aaa.md";
  const theirs = async () => void (await write(HOST, (await read(HOST)) + "theirs\n"));
  beforeEach(async () => {
    await write(AAA, "# Aaa\n\nOn [[Page A]].\n");
    await commitAll();
    await add(A, {}, ["Host"]);
  });

  test("before the first write: nothing is written", async () => {
    const before = await read(AAA);
    const r = await undoAutoAdd(A, deps({ saveUndo: async (id, undo) => (await theirs(), deps().saveUndo(id, undo)) }));
    expect(r).toMatchObject({ outcome: "busy", pages: [HOST] });
    expect(await read(AAA)).toBe(before);
    expect(r).toMatchObject({ reason: `Uncommitted changes in ${HOST}. Commit them and try again${BEGUN}` });
  });

  test("on the last try, after a link was removed: the answer says so", async () => {
    let tries = 0;
    const r = await undoAutoAdd(A, deps(
      { addLinkedPageHash: async (_s, rel) => void (rel === AAA && (await theirs())) },
      { hasUncommittedChanges: async (rel) => (rel === HOST && ++tries < 6 ? null : false) },
    ));
    expect(r).toMatchObject({ outcome: "busy", pages: [HOST], reason: expect.stringContaining(BEGUN) });
    expect(await read(AAA)).toContain("**Page A**");
  });

  test("on the last try, the first to save its state: the answer says so", async () => {
    let tries = 0;
    const r = await undoAutoAdd(A, deps(
      { saveUndo: async (id, undo) => (await theirs(), deps().saveUndo(id, undo)) },
      { hasUncommittedChanges: async (rel) => (rel === HOST && ++tries < 6 ? null : false) },
    ));
    expect(tries).toBe(6);
    expect(r).toMatchObject({ outcome: "busy", reason: expect.stringContaining(BEGUN) });
  });

  test("after it: the answer says so, and another run finishes", async () => {
    let n = 0;
    const r = await undoAutoAdd(A, deps({ addLinkedPageHash: async () => void (n++ === 0 && (await theirs())) }));
    expect(r).toMatchObject({ outcome: "busy", pages: [HOST], reason: `Uncommitted changes in ${HOST}. Commit them and try again${BEGUN}` });
    expect(await read(AAA)).toContain("**Page A**");
    expect(await exists(A)).toBe(true);
    // Also once someone has edited the page it did clean.
    await write(AAA, (await read(AAA)) + "Mine.\n");
    expect(await undoAutoAdd(A, deps())).toMatchObject({ outcome: "busy", reason: expect.stringContaining(BEGUN) });
    await git("commit", "-q", "-m", "mine", AAA);
    await git("commit", "-q", "-m", "theirs", HOST);
    expect((await undoAutoAdd(A, deps())).outcome).toBe("undone");
    expect(await dirty()).toBe("");
  });
});

test("every refusal after links were removed says so, and none before", async () => {
  const reason = async () => ((await undoAutoAdd(A, deps())) as { reason?: string }).reason;
  await add(A, {}, ["Host"]);
  const text = await read(A);
  const refusals = async () => {
    const out: (string | undefined)[] = [];
    await write(A, "mine\n");
    out.push(await reason()); // edited
    await write(A, text);
    await write("concepts/Wrapped.md", "See [the\ntalk](../sources/Page%20A.mdx).\n");
    out.push(await reason()); // by-hand
    await unlink(abs("concepts/Wrapped.md"));
    await write("concepts/Theirs.md", "On [[Page A]].\n");
    out.push(await reason()); // busy
    await unlink(abs("concepts/Theirs.md"));
    await rename(abs(A), abs("elsewhere"));
    out.push(await reason()); // gone
    await rename(abs("elsewhere"), abs(A));
    return out;
  };
  const before = await refusals();
  for (const r of before) expect(r).toEqual(expect.not.stringContaining(BEGUN));
  // Host is cleaned, then it stops.
  await expect(undoAutoAdd(A, deps({ saveUndo: async (id, u) => (u.removing ? Promise.reject(new Error("stopped")) : deps().saveUndo(id, u)) }))).rejects.toThrow("stopped");
  expect(await refusals()).toEqual(before.map((r) => r + BEGUN));
});

describe("a second run finishes a stopped one", () => {
  const stop = () => Promise.reject(new Error("stopped"));
  /** Each point the process can die at, as the dependency that throws there. */
  const points: [string, () => UndoDeps][] = [
    ["before the state is saved", () => deps({ saveUndo: stop })],
    ["after the state is saved", () => deps({ saveUndo: async (id, u) => (await deps().saveUndo(id, u), stop()) })],
    ["after one page is cleaned", () => {
      let n = 0;
      const { writeFile } = applyDepsFor(root, false);
      return deps({}, { writeFile: async (p, c) => (!p.endsWith("log.md") && n++ ? stop() : writeFile(p, c)) });
    }],
    ["before the page is deleted", () => deps({ removeFile: stop })],
    ["after the page is deleted", () => deps({ removeFile: async (p) => (await unlink(p), stop()) })],
    ["before the row moves", () => deps({ finishUndo: stop })],
  ];

  test.each(points)("%s", async (_name, stopped) => {
    const before = await snapshot();
    await add(A, {}, ["Host"]);
    await write("index.md", (await read("index.md")) + "- [[Page A]] — a talk\n");
    await commitAll();
    await expect(undoAutoAdd(A, stopped())).rejects.toThrow("stopped");
    expect(rows.get(A)!.status).toBe("applied");

    __resetWikiCacheForTest();
    expect((await undoAutoAdd(A, deps())).outcome).toBe("undone");
    expect(await snapshot()).toEqual(before);
    expect(await logEntries(A)).toBe(1);
    expect(await dirty()).toBe("");
  });

  // Twice in a row, on a day the same page was undone once already.
  const again = points.filter(([name]) => name !== "before the state is saved");
  for (const [first, stopFirst] of again)
    for (const [second, stopSecond] of again)
      test(`${first}, then ${second}`, async () => {
        const before = await snapshot();
        await add(A);
        await undoAutoAdd(A, deps());
        await add(A, {}, ["Host"]);
        await write("index.md", (await read("index.md")) + "- [[Page A]] — a talk\n");
        await commitAll();
        await expect(undoAutoAdd(A, stopFirst())).rejects.toThrow("stopped");
        // The second can get past its point, when that part was already done.
        const r = await undoAutoAdd(A, stopSecond()).catch((e: Error) => e.message);
        if (typeof r === "string") expect([r, (await undoAutoAdd(A, deps())).outcome]).toEqual(["stopped", "undone"]);
        else expect(r.outcome).toBe("undone");
        expect(await snapshot()).toEqual(before);
        expect(await logEntries(A)).toBe(2);
        expect(await dirty()).toBe("");
      });

  test("after the page is deleted, then a run that cannot read its folder", async () => {
    await add(A);
    await expect(undoAutoAdd(A, deps({ removeFile: async (p) => (await unlink(p), stop()) }))).rejects.toThrow("stopped");
    await rename(abs("sources"), abs("away"));
    await write("sources", "not a folder");
    await expect(undoAutoAdd(A, deps())).rejects.toThrow("could not be read");
    await unlink(abs("sources"));
    await rename(abs("away"), abs("sources"));
    expect((await undoAutoAdd(A, deps())).outcome).toBe("undone");
    expect(await logEntries(A)).toBe(1);
  });

  // It stopped with the page about to go. A run that sees the page forgets that.
  test.each(["edited", "by-hand", "busy"])("a refusal in between (%s), then the page is removed by hand", async (outcome) => {
    await add(A, {}, ["Host"]);
    await expect(undoAutoAdd(A, deps({ removeFile: stop }))).rejects.toThrow("stopped");
    await commitAll();
    if (outcome === "edited") await write(A, "mine\n");
    if (outcome === "by-hand") await write("concepts/New.md", "See [the\ntalk](../sources/Page%20A.mdx).\n");
    if (outcome === "busy") await write("concepts/New.md", "On [[Page A]].\n");
    expect((await undoAutoAdd(A, deps())).outcome).toBe(outcome as "busy");
    await unlink(abs(A));
    expect((await undoAutoAdd(A, deps())).outcome).toBe("gone");
  });

  test("when its entry is the last line of a log.md with no final newline", async () => {
    await add(A);
    await expect(undoAutoAdd(A, deps({ finishUndo: stop }))).rejects.toThrow("stopped");
    const [entry] = (await read("log.md")).match(/## \[[^\n]*undo[^\n]*\n[^\n]*/)!;
    await write("log.md", `# Log\n\n${entry}`);
    expect((await undoAutoAdd(A, deps())).outcome).toBe("undone");
    expect(await logEntries(A)).toBe(1);
  });

  test("on another day: still one log entry, with the first day's date", async () => {
    await add(A);
    await expect(undoAutoAdd(A, deps({ finishUndo: stop }))).rejects.toThrow("stopped");
    const log = await read("log.md");
    expect((await undoAutoAdd(A, deps({}, { now: () => Date.now() + 2 * DAY }))).outcome).toBe("undone");
    expect(await read("log.md")).toBe(log);
  });

  test("a stop before the commit leaves the row done and the change to the daily sweep", async () => {
    await add(A, {}, ["Host"]);
    await expect(undoAutoAdd(A, deps({}, { commit: stop }))).rejects.toThrow("stopped");
    expect(rows.get(A)!.status).toBe("rejected");
    expect((await undoAutoAdd(A, deps())).outcome).toBe("already-undone");
  });

  test.each(["removed", "moved", "replaced by one with its name"])("not when a person has %s the page in between", async (what) => {
    await write("concepts/By alias.md", "# B\n\n[[Short]] and [[sources/Page A.mdx]].\n");
    await commitAll();
    await add(A, { draft: page("Page A").replace("title:", "aliases: [Short]\ntitle:") }, ["Host"]);
    // It stops with the state saved and no link removed yet.
    await expect(undoAutoAdd(A, deps({ addLinkedPageHash }, { writeFile: stop }))).rejects.toThrow("stopped");
    expect(rows.get(A)!.autoMeta!.undo).toBeDefined();
    if (what === "moved") await rename(abs(A), abs("concepts/Page A.mdx"));
    else await unlink(abs(A));
    if (what.startsWith("replaced")) await write("concepts/Page A.md", "# Page A\n\nMine.\n");
    await commitAll();
    const before = await snapshot();
    expect((await undoAutoAdd(A, deps())).outcome).toBe("gone");
    expect(await snapshot()).toEqual(before);
    expect(rows.get(A)!.status).toBe("applied");
  });

  test("when it stopped right after the page was removed: nothing is left to look for", async () => {
    const before = await snapshot();
    await add(A, {}, ["Host"]);
    await expect(undoAutoAdd(A, deps({ removeFile: async (p) => (await unlink(p), stop()) }))).rejects.toThrow("stopped");
    expect(await undoAutoAdd(A, deps({ freshIndex: () => Promise.reject(new Error("not read")) }))).toMatchObject({ outcome: "undone", pages: [HOST], commit: { committed: true } });
    expect(await snapshot()).toEqual(before);
    expect(await dirty()).toBe("");
  });

  test("not when a second run found the page still there, stopped too, and a person then removed it", async () => {
    await add(A);
    await expect(undoAutoAdd(A, deps({ removeFile: stop }))).rejects.toThrow("stopped");
    expect(rows.get(A)!.autoMeta!.undo!.removing).toBe(true);
    await write("concepts/New.md", "# New\n\nOn [[Page A]].\n");
    await commitAll();
    await expect(undoAutoAdd(A, deps({}, { writeFile: stop }))).rejects.toThrow("stopped");
    await unlink(abs(A));
    expect((await undoAutoAdd(A, deps())).outcome).toBe("gone");
  });

  test("not when the row changed just before the page would go", async () => {
    await add(A);
    let n = 0;
    await expect(undoAutoAdd(A, deps({ saveUndo: async (id, u) => n++ === 0 && (await deps().saveUndo(id, u)) }))).rejects.toThrow("changed");
    expect(await exists(A)).toBe(true);
  });

  test("with a new page that links to it, and a hand edit on a page it had cleaned", async () => {
    await add(A, {}, ["Host"]);
    await expect(undoAutoAdd(A, deps({ removeFile: stop }))).rejects.toThrow("stopped");
    await write("concepts/New.md", "# New\n\nOn [[Page A]].\n");
    await git("add", "concepts/New.md");
    await git("commit", "-q", "-m", "new");
    await write(HOST, (await read(HOST)) + "\nMine.\n");

    const r = await undoAutoAdd(A, deps());
    expect(r.outcome).toBe("undone");
    expect(await read("concepts/New.md")).toBe("# New\n\nOn **Page A**.\n");
    expect(await exists(A)).toBe(false);
    // Their edit stays, and stays theirs to commit.
    expect(await read(HOST)).toContain("Mine.");
    expect((await dirty()).trim()).toBe(`M ${HOST}`);
  });
});

test("a row someone else finished first is not reported as undone here", async () => {
  await add(A);
  expect(await undoAutoAdd(A, deps({ finishUndo: async () => false }))).toEqual({ outcome: "already-undone" });
});

test("a collection that is being indexed is asked again once", async () => {
  await add(A);
  const asked: string[] = [];
  globalThis.fetch = (async (url: string | URL) => (asked.push(String(url)), new Response("{}", { status: 409 }))) as unknown as typeof fetch;
  const later: (() => void)[] = [];
  const timer = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms: number) => {
    if (ms === 60_000) later.push(fn);
    return { unref() {} };
  }) as unknown as typeof setTimeout);
  try {
    expect((await undoAutoAdd(A, deps({ reindex: undefined }))).outcome).toBe("undone");
    await Bun.sleep(50);
    expect([asked.length, later.length]).toEqual([1, 1]);
    later[0]!();
    await Bun.sleep(50);
    expect([asked.length, later.length]).toEqual([2, 1]);
  } finally {
    timer.mockRestore();
  }
});

test("an unreadable log.md does not stop it, and is not overwritten", async () => {
  await add(A);
  const log = await read("log.md");
  const { readFile } = applyDepsFor(root, false);
  const r = await undoAutoAdd(A, deps({}, { readFile: async (p) => (p.endsWith("log.md") ? null : readFile(p)) }));
  expect(r.outcome).toBe("undone");
  expect(await read("log.md")).toBe(log);
});
