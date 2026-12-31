import { expect, test } from "bun:test";
import { createListRefresher } from "./list-refresh.ts";

const PAUSE = 40;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Two old wikis, one new and one never read. `slow` is how long a read takes. */
function world(over: { slow?: number; fails?: string; pause?: number } = {}) {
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
    staleMs: 500, pauseMs: over.pause ?? PAUSE, gapMs: 5, now: () => 1000,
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
  // Nothing is old now, so no read will come of a question.
  w.r.asked();
  expect(w.r.busy()).toBe(false);
});

test("a wiki that is read elsewhere before the pause is over is not waited for after the next question", () => {
  const w = world();
  w.r.asked(["old1"]);
  expect(w.r.busy()).toBe(true);
  w.at.old1 = 1000;
  w.r.asked(["old1"]);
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

test("a question about one wiki reads that one only, and puts off what others asked for without dropping it", async () => {
  const w = world();
  w.r.asked(["old2"]);
  await wait(PAUSE * 3);
  expect(w.reads).toEqual(["old2"]);
  // `apart` is not among the wikis that a question without a name is about.
  let apart = 0;
  const reads: string[] = [];
  const r = createListRefresher({
    roots: () => ["a"], readAt: (root) => (root === "apart" ? apart : 1000), failed: () => {},
    read: async (root) => void (reads.push(root), (apart = 1000)), staleMs: 500, pauseMs: PAUSE, gapMs: 5, now: () => 1000,
  });
  r.asked(["apart"]);
  await wait(PAUSE * 0.6);
  r.asked();
  await wait(PAUSE * 0.6);
  expect([reads, r.busy()]).toEqual([[], true]);
  await wait(PAUSE * 3);
  expect([reads, r.busy()]).toEqual([["apart"], false]);
});

test("a wiki that cannot be read is tried once a run, also when it was asked about again while it was read", async () => {
  const w = world({ fails: "old1", slow: PAUSE * 2 });
  w.r.asked();
  await wait(PAUSE + 10);
  w.r.asked();
  await wait(PAUSE * 8);
  expect([w.reads, w.r.busy()]).toEqual([["old1", "old2"], false]);
});

test("a wiki that «Read them again» could not read is tried once more for a question that came meanwhile", async () => {
  const w = world({ fails: "old2" });
  w.r.readAll();
  w.r.asked();
  await wait(PAUSE * 4);
  expect(w.reads).toEqual(["old1 now", "old2 now", "fresh now", "never now", "old2"]);
});

test("a new question starts from the first wiki again", async () => {
  const w = world({ fails: "old1", slow: 30 });
  w.r.asked();
  await wait(PAUSE + 15);
  w.r.asked();
  await wait(PAUSE * 5);
  expect(w.reads).toEqual(["old1", "old1", "old2"]);
});

test("a question about a new wiki, while another is read, puts off one that turns old meanwhile", async () => {
  const w = world({ slow: 40, pause: 200 });
  w.at.old2 = 1000;
  w.r.asked();
  await wait(215);
  expect(w.reads).toEqual(["old1"]);
  w.r.asked(["fresh"]);
  w.at.old2 = 0;
  await wait(120);
  expect([w.reads, w.r.busy()]).toEqual([["old1"], true]);
  await wait(200);
  expect([w.reads, w.r.busy()]).toEqual([["old1", "old2"], false]);
});

test("a question about one wiki, while another is read, does not drop the rest of what was asked for", async () => {
  const w = world({ slow: 30 });
  w.r.asked();
  await wait(PAUSE + 15);
  expect(w.reads).toEqual(["old1"]);
  w.r.asked(["fresh"]);
  await wait(PAUSE * 5);
  expect(w.reads).toEqual(["old1", "old2"]);
});

test("a wiki that could not be read is left alone by a question about another", async () => {
  const w = world({ fails: "old1" });
  w.r.asked();
  await wait(PAUSE * 4);
  w.r.asked(["fresh"]);
  expect([w.reads, w.r.busy()]).toEqual([["old1", "old2"], false]);
  // The same while old2 is being read.
  const v = world({ fails: "old1", slow: 30 });
  v.r.asked();
  await wait(PAUSE + 50);
  expect(v.reads).toEqual(["old1", "old2"]);
  v.r.asked(["fresh"]);
  await wait(PAUSE * 4);
  expect(v.reads).toEqual(["old1", "old2"]);
});

test("what was asked about in an earlier round is not read by a later question about another wiki", async () => {
  const w = world({ slow: 30 });
  w.r.asked(["old1"]);
  await wait(PAUSE + 15);
  // While old1 is being read, so it is asked about once more and new when the clock runs out.
  w.r.asked(["old1"]);
  await wait(PAUSE * 4);
  Object.assign(w.at, { old1: 0 });
  w.r.asked(["old2"]);
  await wait(PAUSE * 4);
  expect(w.reads).toEqual(["old1", "old2"]);
});
