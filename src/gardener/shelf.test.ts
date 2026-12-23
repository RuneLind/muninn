/** What the shelf shows for a row, and its page read from a temporary git wiki. */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AutoMeta, WikiProposal } from "../db/wiki-proposals.ts";
import { testTempDir } from "../test/temp-dir.ts";
import { sha256 } from "../utils/date-hash.ts";
import { __resetForTest as __resetCommitQueueForTest, runGit } from "../wiki/commit.ts";
import { __resetWikiCacheForTest } from "../wiki/store.ts";
import { STRANDED_AFTER_MS } from "./auto-add.ts";
import type { FactcheckMark } from "./factcheck-carry.ts";
import { buildShelf, shelfState, type ShelfState } from "./shelf.ts";
import { UNDO_WINDOW_MS } from "./undo.ts";

const NOW = 1_800_000_000_000;
const TEXT = "---\ntype: source\ntitle: Page A\n---\n\n# Page A\n";
const REL = "sources/Page A.mdx";
const BEGUN = { logEntry: "x", logEntriesBefore: 0, pages: {} };

function row(status: WikiProposal["status"], auto: Partial<AutoMeta> | null, over: Partial<WikiProposal> = {}): WikiProposal {
  return {
    id: "id", botName: "b", wikiName: null, topicKey: "t", kind: "source", mode: "create", targetPath: REL, status, draft: TEXT,
    sourceDocs: [{ collection: "article-summaries", docId: "a.md", title: "A", url: "https://example.com/a" }],
    autoMeta: auto && { addedAt: NOW - 1000, hashes: [sha256(TEXT)], ...auto }, ...over,
  } as WikiProposal;
}

describe("the state of a row", () => {
  const is = { text: TEXT, absent: false };
  const other = { text: "mine", absent: false };
  const gone = { text: null, absent: true };
  const unreadable = { text: null, absent: false };
  const cases: [string, WikiProposal, typeof is | typeof gone, ShelfState | null][] = [
    ["added", row("applied", {}), is, "added"],
    ["changed by hand", row("applied", {}), other, "changed"],
    ["the page is gone", row("applied", {}), gone, "gone"],
    ["the page cannot be read", row("applied", {}), unreadable, "unreadable"],
    ["on the last millisecond of the 7 days", row("applied", { addedAt: NOW - UNDO_WINDOW_MS }), is, "added"],
    ["after the 7 days", row("applied", { addedAt: NOW - UNDO_WINDOW_MS - 1 }), is, null],
    ["undone", row("rejected", { undo: { ...BEGUN, finishedAt: NOW } }), gone, null],
    ["being added", row("approved", { addedAt: NOW - STRANDED_AFTER_MS + 1, hashes: [] }), gone, "adding"],
    ["left half done", row("approved", { addedAt: NOW - STRANDED_AFTER_MS, hashes: [] }), gone, "half-done"],
    ["left half done long ago", row("approved", { addedAt: NOW - 2 * UNDO_WINDOW_MS }), is, "half-done"],
    ["approved by a person", row("applied", null), is, null],
    ["a draft that waits", row("draft", null), gone, null],
  ];
  for (const [name, r, page, state] of cases) {
    test(name, () => expect(shelfState(r, NOW, page)).toBe(state));
  }

  // An undo that has begun: «open» while the page is as undo left it, for as
  // long as it takes. The rest leave after the 7 days.
  const removing = { ...BEGUN, removing: true };
  const old = { addedAt: NOW - UNDO_WINDOW_MS - 1 };
  const begun: [string, object, typeof is | typeof gone, ShelfState, ShelfState | null][] = [
    ["the page as written", BEGUN, is, "undo-open", "undo-open"],
    ["the page as written, its removal next", removing, is, "undo-open", "undo-open"],
    ["undo had removed the page", removing, gone, "undo-open", "undo-open"],
    ["a person removed the page", BEGUN, gone, "gone", null],
    ["a person changed the page", BEGUN, other, "changed", null],
    ["a person changed the page, its removal next", removing, other, "changed", null],
    ["the page cannot be read", BEGUN, unreadable, "unreadable", null],
    ["the page cannot be read, its removal next", removing, unreadable, "unreadable", null],
  ];
  for (const [name, undo, page, within, after] of begun) {
    test(`undo begun, ${name}`, () => {
      expect(shelfState(row("applied", { undo } as never), NOW, page)).toBe(within);
      expect(shelfState(row("applied", { undo, ...old } as never), NOW, page)).toBe(after);
    });
  }
});

describe("read from the wiki", () => {
  let root = "";
  const git = async (...args: string[]) => {
    const r = await runGit(root, args);
    if (r.code !== 0) throw new Error(r.stderr);
  };
  const commitAll = async () => {
    await git("add", "-A");
    await git("commit", "-q", "-m", "test");
  };
  const mark = (over: Partial<FactcheckMark> = {}): FactcheckMark => ({ checkedAt: 5, bad: 1, warn: 0, answerSha256: "new", ...over }) as FactcheckMark;
  const one = async (r = row("applied", {}), marks: Record<string, FactcheckMark> = {}) => (await buildShelf([r], root, NOW, new Map(Object.entries(marks)), async () => r))[0]!;

  beforeEach(async () => {
    root = await testTempDir(path.join(tmpdir(), "shelf-"));
    await git("init", "-q", "-b", "main");
    await git("config", "user.email", "t@example.com");
    await git("config", "user.name", "T");
    await git("config", "commit.gpgsign", "false");
    await Bun.write(path.join(root, REL), TEXT);
    await Bun.write(path.join(root, "concepts/Host.md"), "---\ntitle: Host page\n---\n\nOn [[Page A]].\n");
    await commitAll();
    __resetWikiCacheForTest();
  });
  afterEach(async () => {
    __resetWikiCacheForTest();
    __resetCommitQueueForTest();
    await rm(root, { recursive: true, force: true });
  });

  test("title, source, dates, the pages that link to it", async () => {
    expect(await one()).toEqual({
      id: "id", title: "Page A", relPath: REL, source: { collection: "article-summaries", url: "https://example.com/a" },
      addedAt: NOW - 1000, state: "added", exists: true, undoBegun: false,
      linkedFrom: [{ title: "Host page", relPath: "concepts/Host.md" }], uncommitted: false, factcheck: null,
    });
  });

  test("the wiki's index and log name every page, so they are not links to it", async () => {
    const line = "- [[Page A]]\n";
    await Bun.write(path.join(root, "index.md"), line);
    await Bun.write(path.join(root, "log.md"), line);
    await Bun.write(path.join(root, "concepts/index.md"), line);
    expect((await one()).linkedFrom!.map((l) => l.relPath)).toEqual(["concepts/Host.md", "concepts/index.md"]);
  });

  test("a row that a running undo has moved on from is read again", async () => {
    // The row was read before the undo's save, the page after its write.
    const reads: string[] = [];
    const listed = async (read: WikiProposal, now: WikiProposal | null) =>
      (await buildShelf([read], root, NOW, new Map(), async (id) => (reads.push(id), now))).map((p) => [p.state, p.undoBegun]);
    const at = (undo?: object) => row("applied", undo ? ({ undo } as never) : {});
    const done = { ...at({ ...BEGUN, finishedAt: 1 }), status: "rejected" as const };
    expect(await listed(at(), at())).toEqual([["added", false]]);
    expect(await listed({ ...at(), status: "approved" }, at())).toEqual([["adding", false]]);
    expect(reads).toEqual([]);
    // The undo of another page took its link out of this one.
    const stale = row("applied", { hashes: ["before"] });
    expect(await listed(stale, at())).toEqual([["added", false]]);
    expect(await listed(stale, stale)).toEqual([["changed", false]]);
    await rm(path.join(root, REL));
    expect(await listed(at(BEGUN), at({ ...BEGUN, removing: true }))).toEqual([["undo-open", true]]);
    expect(await listed(at(), done)).toEqual([]);
    expect(await listed(at(), null)).toEqual([]);
    expect(await listed(at(), at())).toEqual([["gone", false]]);
    const old = (undo: object) => row("applied", { undo, addedAt: NOW - UNDO_WINDOW_MS - 1 } as never);
    expect(await listed(old(BEGUN), old({ ...BEGUN, removing: true }))).toEqual([["undo-open", true]]);
    expect(reads).toHaveLength(7);
  });

  test("a page git does not hold as it stands", async () => {
    const text = TEXT + "\n## See also\n\n- [[Host page]]\n";
    await Bun.write(path.join(root, REL), text);
    const r = row("applied", { hashes: [sha256(TEXT), sha256(text)] });
    expect(await one(r)).toMatchObject({ state: "added", uncommitted: true });
    await commitAll();
    expect(await one(r)).toMatchObject({ uncommitted: false });
    // Never committed at all.
    await Bun.write(path.join(root, "sources/New.mdx"), TEXT);
    expect(await one({ ...r, targetPath: "sources/New.mdx" })).toMatchObject({ state: "added", uncommitted: true });
  });

  test("git that does not answer is not «committed»", async () => {
    await Bun.write(path.join(root, ".git/index"), "broken");
    expect(await one()).toMatchObject({ state: "added", uncommitted: null });
  });

  test("a wiki outside git has nothing to commit", async () => {
    await rm(path.join(root, ".git"), { recursive: true });
    expect(await one()).toMatchObject({ state: "added", uncommitted: false });
  });

  test("a page that is gone, and a folder in its place", async () => {
    await rm(path.join(root, REL));
    expect(await one()).toMatchObject({ state: "gone", exists: false, undoBegun: false, uncommitted: false });
    expect(await one(row("applied", { undo: BEGUN }))).toMatchObject({ state: "gone", undoBegun: true });
    expect(await one(row("approved", { hashes: [] }))).toMatchObject({ state: "adding", exists: false });
    await mkdir(path.join(root, REL));
    expect((await one()).state).toBe("unreadable");
  });

  test("a check saved after the draft is shown; the one it was drafted with is not", async () => {
    const key = "article-summaries/a.md";
    expect((await one(undefined, { [key]: mark() })).factcheck).toEqual({ checkedAt: 5, bad: 1, warn: 0 });
    expect((await one(undefined, { [key]: mark({ bad: 0, warn: 2 }) })).factcheck).toEqual({ checkedAt: 5, bad: 0, warn: 2 });
    expect((await one(undefined, { [key]: mark({ bad: 0 }) })).factcheck).toBeNull();
    expect((await one(undefined, { "article-summaries/other.md": mark() })).factcheck).toBeNull();
    const carried = row("applied", {});
    carried.sourceDocs[0]!.factcheckSha256 = "new";
    expect((await one(carried, { [key]: mark() })).factcheck).toBeNull();
  });

  test("nothing to show asks neither git nor the wiki", async () => {
    const spawn = spyOn(Bun, "spawn");
    try {
      expect(await buildShelf([row("applied", { addedAt: 1 })], root, NOW, new Map(), async () => null)).toEqual([]);
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      spawn.mockRestore();
    }
  });
});
