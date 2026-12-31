import { expect, test } from "bun:test";
import { createListRefresher } from "./list-refresh.ts";

const PAUSE = 40;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Two old wikis, one new and one never read. `slow` is how long a read takes. */
function world(over: { slow?: number; fails?: string } = {}) {
  const at: Record<string, number | null> = { old1: 0, old2: 0, fresh: 1000, never: null };
  const reads: string[] = [], failed: string[] = [];
  let going = 0, most = 0;
  const r = createListRefresher({
    roots: () => Object.keys(at),
    readAt: (root) => at[root]!,
    read: async (root, fresh) => {
      reads.push(fresh ? `${root} now` : root);
      most = Math.max(most, ++going);
      await wait(over.slow ?? 1);
      going--;
      if (root === over.fails) throw new Error("gone");
      at[root] = 1000;
    },
    failed: (root) => void failed.push(root),
    staleMs: 500, pauseMs: PAUSE, gapMs: 5, now: () => 1000,
  });
  return { r, reads, failed, at, most: () => most };
}

test("the old wikis are read one at a time when the questions have stopped, and not before", async () => {
  const w = world();
  for (let i = 0; i < 4; i++) {
    w.r.asked();
    expect(w.r.busy()).toBe(true);
    await wait(PAUSE / 2);
    expect(w.reads).toEqual([]);
  }
  await wait(PAUSE * 3);
  expect([w.reads, w.most(), w.r.busy()]).toEqual([["old1", "old2"], 1, false]);
  // Nothing is old now: a question starts no clock.
  w.r.asked();
  expect(w.r.busy()).toBe(false);
});

test("a question that comes between two wikis puts the rest off until the questions stop again", async () => {
  const w = world({ slow: 30 });
  w.r.asked();
  await wait(PAUSE + 15);
  expect(w.reads).toEqual(["old1"]);
  w.r.asked();
  await wait(28);
  expect([w.reads, w.r.busy()]).toEqual([["old1"], true]);
  await wait(PAUSE * 4);
  expect([w.reads, w.r.busy()]).toEqual([["old1", "old2"], false]);
});

test("«Read them again» reads every wiki now, new ones too, and a question does not stop it", async () => {
  const w = world();
  w.r.readAll();
  w.r.asked();
  await wait(PAUSE * 4);
  expect([w.reads, w.most()]).toEqual([["old1 now", "old2 now", "fresh now", "never now"], 1]);
});

test("a wiki that cannot be read is tried once a run, and the next one is read", async () => {
  const w = world({ fails: "old1" });
  w.r.asked();
  await wait(PAUSE * 4);
  expect([w.reads, w.failed, w.r.busy()]).toEqual([["old1", "old2"], ["old1"], false]);
  w.r.asked();
  await wait(PAUSE * 4);
  expect(w.reads).toEqual(["old1", "old2", "old1"]);
});
