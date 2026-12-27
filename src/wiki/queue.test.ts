import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDir } from "../test/temp-dir.ts";
import { takeWikiWriteLock, WIKI_LOCK_BASENAME, WIKI_LOCK_STALE_MS } from "./lockfile.ts";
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

/** A clock that only moves while `takeWikiWriteLock` sleeps. */
async function onFakeClock(run: () => Promise<void>, whileAsleep: (now: Date) => Promise<void> = async () => {}) {
  let now = Date.now();
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const sleep = spyOn(Bun, "sleep").mockImplementation((async (ms: number) => {
    now += ms;
    await whileAsleep(new Date(now));
  }) as typeof Bun.sleep);
  try {
    await run();
  } finally {
    clock.mockRestore();
    sleep.mockRestore();
  }
}

test("a lock others keep busy is waited for past the age of an abandoned one, then passed by", async () => {
  const lock = await takeWikiWriteLock(root, { op: "other" });
  if (!lock.ok) throw new Error(lock.reason);
  const file = path.join(root, WIKI_LOCK_BASENAME);
  await onFakeClock(async () => {
    const start = Date.now();
    expect(await runWikiWriteLocked(root, "test", async () => Date.now() - start)).toBeGreaterThan(WIKI_LOCK_STALE_MS);
  }, (now) => utimes(file, now, now)); // others take turns, so it never looks abandoned
  expect(held()).toBe(true); // theirs
});

test("an abandoned lock is taken over, not passed by", async () => {
  await Bun.write(path.join(root, WIKI_LOCK_BASENAME), "");
  await onFakeClock(async () => {
    const owner = () => Bun.file(path.join(root, WIKI_LOCK_BASENAME)).json();
    expect(await runWikiWriteLocked(root, "test", owner)).toMatchObject({ op: "test" });
  });
  expect(held()).toBe(false);
});
