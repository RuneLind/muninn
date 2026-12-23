import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BotConfig } from "../bots/config.ts";
import type { WikiProposal } from "../db/wiki-proposals.ts";
import { testTempDir } from "../test/temp-dir.ts";
import { sha256 } from "../utils/date-hash.ts";
import { __resetForTest as __resetCommitQueueForTest, commitWikiChange, runGit } from "../wiki/commit.ts";
import { __resetWikiWriteQueueForTest } from "../wiki/queue.ts";
import { __setReadonlyWikiRootsForTest } from "../wiki/readonly.ts";
import { __resetWikiRegistryForTest, __setWikiRegistryForTest } from "../wiki/registry-memo.ts";
import { runApproval, type ApprovalDeps } from "./approve.ts";

const BOT = "approvebot";
const DRAFT = "---\ntype: source\ntitle: New Page\n---\n\n# New Page\n\nBody.\n";
const SHA = "a".repeat(64);

let root = "";
let claims: string[] = [];
/** Every page-hash call, in order. */
let hashes: string[][] = [];
/** Every URL the apply fetched: a real apply asks huginn to reindex. */
let fetched: string[] = [];
const realFetch = globalThis.fetch;

function row(over: Partial<WikiProposal> = {}): WikiProposal {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    botName: BOT,
    wikiName: null,
    topicKey: "t",
    kind: "source",
    mode: "create",
    targetPath: "sources/New Page.mdx",
    status: "draft",
    draft: DRAFT,
    baseHash: null,
    rationale: null,
    sourceDocs: [{ collection: "youtube-summaries", docId: "ai/x.md", title: "x", url: "https://example.com/x" }],
    relatedPages: [],
    containedLinks: null,
    createdAt: 1,
    resolvedAt: null,
    groupKey: null,
    ...over,
  } as unknown as WikiProposal;
}

/** The row is the only state a caller settles, so the fake claim is the whole DB. */
function deps(over: Partial<ApprovalDeps> = {}): ApprovalDeps {
  return {
    claim: async (id) => {
      claims.push(id);
      return row({ status: "approved" });
    },
    getBots: () => [{ name: BOT, wikiDir: root, wikiAutoCommit: { push: false } } as BotConfig],
    readFactcheckMark: async () => null,
    saveOwnPageHash: async (id, hash) => (hashes.push(["own", id, hash]), true),
    addLinkedPageHash: async (...args) => void hashes.push(["linked", ...args]),
    ...over,
  };
}

const pageExists = (rel: string) => Bun.file(path.join(root, rel)).exists();

beforeEach(async () => {
  claims = [];
  hashes = [];
  fetched = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    fetched.push(String(input instanceof Request ? input.url : input));
    return new Response("{}", { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  root = await testTempDir(path.join(tmpdir(), "approve-"));
  await mkdir(path.join(root, "sources"), { recursive: true });
  await Bun.write(path.join(root, "index.md"), "# Index\n\n## Sources\n");
  await Bun.write(path.join(root, "log.md"), "# Log\n");
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  __resetWikiWriteQueueForTest();
  __resetCommitQueueForTest();
  __setReadonlyWikiRootsForTest();
  __resetWikiRegistryForTest();
  await rm(root, { recursive: true, force: true });
});

/** Makes the wiki a git checkout with an upstream; returns a reader of the upstream's log. */
async function gitWithUpstream(): Promise<() => Promise<string>> {
  const upstream = path.join(root, ".upstream.git");
  const git = async (...args: string[]) => {
    const result = await runGit(root, args);
    if (result.code !== 0) throw new Error(`git ${args[0]}: ${result.stderr}`);
    return result.stdout.trim();
  };
  await git("init", "-q", "-b", "main");
  await git("config", "user.email", "a@b.c");
  await git("config", "user.name", "Fixture");
  await git("add", "index.md", "log.md");
  await git("commit", "-q", "-m", "init");
  await git("init", "-q", "--bare", "-b", "main", upstream);
  await git("remote", "add", "origin", upstream);
  await git("push", "-q", "-u", "origin", "main");
  return () => git("--git-dir", upstream, "log", "--format=%s", "main");
}

/** Resolves once any push the apply dispatched has settled: it shares the commit queue. */
const pushesSettled = () =>
  new Promise<void>((resolve) => void commitWikiChange(root, ["log.md"], "none", { push: false, onPushSettled: resolve }));

describe("runApproval", () => {
  test("applies a clean draft and hands the row back claimed", async () => {
    const result = await runApproval(row(), deps());
    expect(result).toMatchObject({ claimed: true, outcome: "applied", writtenPath: "sources/New Page.mdx" });
    expect(claims).toHaveLength(1);
    expect(fetched.map((u) => new URL(u).pathname)).toEqual(["/api/collections/wiki/update"]);
    expect(await pageExists("sources/New Page.mdx")).toBe(true);
  });

  test("a page another file would hide is refused before the claim", async () => {
    await Bun.write(path.join(root, "entities/New Page.md"), "---\ntype: entity\ntitle: New Page\n---\n\nx\n");
    const result = await runApproval(row(), deps());
    expect(result).toMatchObject({ claimed: false, outcome: "collision" });
    expect(claims).toEqual([]);
    expect(await pageExists("sources/New Page.mdx")).toBe(false);
  });

  test("a draft without the current fact-check is refused before the claim", async () => {
    const mark = { checkedAt: 2, bad: 1, warn: 0, answerSha256: SHA };
    const result = await runApproval(row(), deps({ readFactcheckMark: async () => mark }));
    expect(result).toMatchObject({ claimed: false, outcome: "factcheck-needs-redraft" });
    expect(claims).toEqual([]);
  });

  test("a failed fact-check read refuses, it does not open the lock", async () => {
    const readFactcheckMark = async () => {
      throw new Error("db down");
    };
    const result = await runApproval(row(), deps({ readFactcheckMark }));
    expect(result).toMatchObject({ claimed: false, outcome: "factcheck-unavailable" });
    expect(claims).toEqual([]);
  });

  test("a read-only wiki is refused before the claim", async () => {
    __setReadonlyWikiRootsForTest([root]);
    const result = await runApproval(row(), deps());
    expect(result).toMatchObject({ claimed: false, outcome: "readonly" });
    expect(claims).toEqual([]);
    expect(await pageExists("sources/New Page.mdx")).toBe(false);
  });

  test("the result carries the commit, and the bot's push setting is followed", async () => {
    const upstreamLog = await gitWithUpstream();
    expect(await runApproval(row(), deps())).toMatchObject({ outcome: "applied", commit: { committed: true } });
    await pushesSettled();
    expect(await upstreamLog()).toBe("init");

    const second = row({ status: "approved", targetPath: "sources/Second.mdx", draft: DRAFT.replaceAll("New Page", "Second") });
    const getBots = () => [{ name: BOT, wikiDir: root } as BotConfig];
    expect(await runApproval(second, deps({ getBots }))).toMatchObject({ outcome: "applied", commit: { committed: true } });
    await pushesSettled();
    expect((await upstreamLog()).split("\n")).toHaveLength(3);
  });

  test("a row keyed by wiki name writes to that wiki and reindexes its own collections", async () => {
    __setWikiRegistryForTest([{ name: "notes", root, source: "extra", collections: ["notes-a"] }]);
    await Bun.write(path.join(root, "concepts/Host.md"), "---\ntitle: Host\n---\n\n# Host\n");
    const keyed = row({ wikiName: "notes", status: "approved", relatedPages: [{ title: "Host" }] });
    const getBots = () => [];
    expect(await runApproval(keyed, deps({ getBots }))).toMatchObject({ claimed: true, outcome: "applied" });
    expect(await pageExists("sources/New Page.mdx")).toBe(true);
    expect(fetched.map((u) => new URL(u).pathname)).toEqual(["/api/collections/notes-a/update"]);
    expect(hashes.map((h) => h.slice(0, 3))).toEqual([["linked", "notes", "concepts/Host.md"]]);
    __setWikiRegistryForTest([]);
    expect(await runApproval(keyed, deps({ getBots }))).toMatchObject({ claimed: true, outcome: "no-target" });
  });

  test("the page hashes go out under the row's own id and its wiki", async () => {
    await Bun.write(path.join(root, "concepts/Host.md"), "---\ntitle: Host\n---\n\n# Host\n");
    const marked = row({ status: "approved", autoMeta: { addedAt: 1, hashes: [] }, relatedPages: [{ title: "Host" }] });
    expect(await runApproval(marked, deps())).toMatchObject({ outcome: "applied" });
    expect(hashes.map((h) => h.slice(0, 3))).toEqual([
      ["own", marked.id, sha256(DRAFT)],
      ["linked", BOT, "concepts/Host.md"],
    ]);
  });

  test("a lost claim and a settled row are refused and write nothing", async () => {
    expect(await runApproval(row(), deps({ claim: async () => null }))).toMatchObject({
      claimed: false,
      outcome: "lost-claim",
    });
    expect(await runApproval(row({ status: "rejected" }), deps())).toMatchObject({
      claimed: false,
      outcome: "not-reviewable",
    });
    expect(claims).toEqual([]);
    expect(await pageExists("sources/New Page.mdx")).toBe(false);
  });

  test("a second run of a row a person approved adds no log entry", async () => {
    await runApproval(row(), deps());
    const log = await Bun.file(path.join(root, "log.md")).text();
    expect(await runApproval(row({ status: "approved" }), deps())).toMatchObject({ outcome: "applied", noop: true });
    await Bun.write(path.join(root, "log.md"), "# Log\n");
    await runApproval(row({ status: "approved" }), deps());
    expect(log).toContain("create | New Page");
    expect(await Bun.file(path.join(root, "log.md")).text()).toBe("# Log\n");
  });

  test("an approved row is applied again without a second claim", async () => {
    const result = await runApproval(row({ status: "approved" }), deps());
    expect(result).toMatchObject({ claimed: true, outcome: "applied" });
    expect(claims).toEqual([]);
  });

  test("after the claim, an unknown bot and a stale target come back claimed for the caller to settle", async () => {
    expect(await runApproval(row(), deps({ getBots: () => [] }))).toMatchObject({ claimed: true, outcome: "no-target" });
    await Bun.write(path.join(root, "sources/New Page.mdx"), "someone else's page\n");
    expect(await runApproval(row(), deps())).toMatchObject({ claimed: true, outcome: "stale" });
  });

  test("a throw while resolving the target after the claim comes back claimed, not as a rejection", async () => {
    let calls = 0;
    const getBots = () => {
      if (++calls > 1) throw new Error("bots folder unreadable");
      return deps().getBots();
    };
    const result = await runApproval(row(), deps({ getBots }));
    expect(claims).toHaveLength(1);
    expect(result).toMatchObject({ claimed: true, outcome: "threw", reason: "bots folder unreadable" });
  });

  test("a failed page write and a throw both come back claimed, with their message", async () => {
    // A row the apply cannot read makes it throw instead of answering.
    const broken = row({ draft: undefined });
    const threw = await runApproval(broken, deps({ claim: async () => ({ ...broken, status: "approved" }) }));
    expect(threw).toMatchObject({ claimed: true, outcome: "threw", reason: expect.any(String) });
    // A file where the page's folder should be makes the page write fail.
    await rm(path.join(root, "sources"), { recursive: true });
    await Bun.write(path.join(root, "sources"), "x");
    const failed = await runApproval(row(), deps());
    expect(failed).toMatchObject({ claimed: true, outcome: "error", reason: expect.stringContaining("write failed") });
    expect(fetched).toEqual([]);
  });
});
