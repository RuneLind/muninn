import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDir } from "../test/temp-dir.ts";
import { takeWikiWriteLock, WIKI_LOCK_BASENAME } from "./lockfile.ts";
import { __resetWikiWriteQueueForTest, runWikiWriteExclusive, runWikiWriteLocked } from "./queue.ts";

let root = "";
beforeEach(async () => {
  __resetWikiWriteQueueForTest();
  root = await testTempDir(path.join(tmpdir(), "wiki-queue-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));
const held = () => existsSync(path.join(root, WIKI_LOCK_BASENAME));

test("the lock file is held while the work runs, and gone after it, also when it throws", async () => {
  expect(await runWikiWriteLocked(root, "test", async () => held())).toBe(true);
  expect(held()).toBe(false);
  await expect(runWikiWriteLocked(root, "test", async () => { throw new Error("no"); })).rejects.toThrow("no");
  expect(held()).toBe(false);
});

test("the lock file is taken inside the queue, not while waiting for it", async () => {
  let release!: () => void;
  const first = runWikiWriteExclusive(root, () => new Promise<void>((r) => (release = r)));
  const second = runWikiWriteLocked(root, "test", async () => held());
  await Bun.sleep(100);
  expect(held()).toBe(false);
  release();
  await first;
  expect(await second).toBe(true);
});

test("a lock others keep busy for longer than an abandoned one lives is passed by", async () => {
  const lock = await takeWikiWriteLock(root, { op: "other" });
  if (!lock.ok) throw new Error(lock.reason);
  // Others take turns: the file is never old enough to be taken over.
  const fresh = setInterval(() => void utimes(path.join(root, WIKI_LOCK_BASENAME), new Date(), new Date()), 1_000);
  const start = Date.now();
  try {
    expect(await runWikiWriteLocked(root, "test", async () => "ran")).toBe("ran");
  } finally {
    clearInterval(fresh);
  }
  expect(Date.now() - start).toBeGreaterThan(10_000);
  expect(held()).toBe(true); // theirs
}, 30_000);
