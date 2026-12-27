import { expect, test } from "bun:test";
import { chmod, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDir } from "../../test/temp-dir.ts";
import { statusSweepDue } from "./spacing.ts";
import { fileStatusSweepStore, statusSweepFiles, type StatusSweepAttempt } from "./state.ts";

const attempt = (startedAt: number, outcome: StatusSweepAttempt["outcome"], extra: Partial<StatusSweepAttempt> = {}): StatusSweepAttempt => ({
  startedAt,
  finishedAt: startedAt + 5,
  outcome,
  pages: 3,
  ...extra,
});

test("a success writes the result and the state; a failure keeps the result and the last success", async () => {
  const dir = await testTempDir(path.join(tmpdir(), "status-sweep-state-"));
  const store = fileStatusSweepStore(dir);
  await store.record("Mimir", attempt(100, "success", { staleError: "muninn not reachable" }), '{"version":1,"meta":{},"report":[]}');
  expect(await store.readResult("mimir")).toEqual({ version: 1, meta: {}, report: [] });
  const failed = await store.record("Mimir", attempt(200, "failed", { error: "boom" }), undefined);
  expect(failed.lastSuccessAt).toBe(100);
  expect(failed.attempts.map((a) => a.outcome)).toEqual(["failed", "success"]);
  expect(await store.readResult("mimir")).toEqual({ version: 1, meta: {}, report: [] });
  // A fresh store reads the files, not the memory.
  const again = await fileStatusSweepStore(dir).read("mimir");
  expect(again).toEqual(failed);
  expect(again?.attempts[1]?.staleError).toBe("muninn not reachable");
  // Written through a rename: no temp file is left beside them.
  expect((await readdir(dir)).sort()).toEqual(["mimir.json", "mimir.state.json"]);
});

test("a partial run counts as a success; a null result removes the stored one", async () => {
  const dir = await testTempDir(path.join(tmpdir(), "status-sweep-state-"));
  const store = fileStatusSweepStore(dir);
  await store.record("w", attempt(10, "success"), "{}");
  const partial = await store.record("w", attempt(20, "partial", { error: "lock held" }), '{"v":2}');
  expect(partial.lastSuccessAt).toBe(20);
  expect(await store.readResult("w")).toEqual({ v: 2 });
  await store.record("w", attempt(30, "success", { pages: 0 }), null);
  expect(await store.readResult("w")).toBeNull();
});

test("a state file that does not parse reads as none; attempts are capped at 10", async () => {
  const dir = await testTempDir(path.join(tmpdir(), "status-sweep-state-"));
  await writeFile(statusSweepFiles(dir, "w").state, "{nope");
  const store = fileStatusSweepStore(dir);
  expect(await store.read("w")).toBeNull();
  for (let i = 0; i < 12; i++) await store.record("w", attempt(i, "failed"), undefined);
  const s = JSON.parse(await readFile(statusSweepFiles(dir, "w").state, "utf8")) as { attempts: unknown[] };
  expect(s.attempts.length).toBe(10);
});

test("runs the machine slept through do not evict the day's real failures; the mark is stored; an older file still reads", async () => {
  const dir = await testTempDir(path.join(tmpdir(), "status-sweep-state-"));
  const at = Date.parse("2026-10-20T03:00:00Z"); // 05:00 Oslo
  const MIN = 60_000;
  await writeFile(statusSweepFiles(dir, "w").state, JSON.stringify({ wiki: "w", attempts: [{ startedAt: at + 1, finishedAt: at + 2, outcome: "failed", pages: 3 }] }));
  const store = fileStatusSweepStore(dir);
  await store.record("w", { startedAt: at + 30 * MIN, outcome: "aborted", pages: 3 }, undefined);
  for (let i = 2; i <= 14; i++) await store.record("w", attempt(at + i * 30 * MIN, "failed", { slept: true }), undefined);
  const s = await fileStatusSweepStore(dir).read("w");
  expect(s?.attempts[0]?.slept).toBe(true);
  expect(s?.attempts.filter((a) => !a.slept).map((a) => a.startedAt)).toEqual([at + 30 * MIN, at + 1]);
  expect(statusSweepDue(s, at + 16 * 30 * MIN, 5).due).toBe(false);
});

test("an unwritable directory still answers from memory", async () => {
  const dir = await testTempDir(path.join(tmpdir(), "status-sweep-state-"));
  const file = `${dir}/not-a-dir`;
  await writeFile(file, "x");
  const store = fileStatusSweepStore(file);
  await expect(store.record("w", attempt(1, "failed"), undefined)).rejects.toThrow();
  expect((await store.read("w"))?.attempts.length).toBe(1);
});

test("an aborted start does not move the last success, and the run's ending replaces it", async () => {
  const dir = await testTempDir(path.join(tmpdir(), "status-sweep-state-"));
  const store = fileStatusSweepStore(dir);
  await store.record("w", attempt(10, "success"), "{}");
  const started = await store.record("w", { startedAt: 20, outcome: "aborted", pages: 3 }, undefined);
  expect(started.lastSuccessAt).toBe(10);
  expect(await store.readResult("w")).toEqual({});
  const ended = await store.record("w", attempt(20, "failed", { error: "boom" }), undefined);
  expect(ended.attempts.map((a) => [a.startedAt, a.outcome])).toEqual([[20, "failed"], [10, "success"]]);
  // One left by a stopped run stays, and a fresh store reads it back.
  await store.record("w", { startedAt: 30, outcome: "aborted", pages: 3 }, undefined);
  expect((await fileStatusSweepStore(dir).read("w"))?.attempts[0]).toEqual({ startedAt: 30, outcome: "aborted", pages: 3 });
});

// Defect 2 (class check): two writers ending one start leave one row.
test("one row per start: a second ending for a startedAt replaces the first, and a late unfinished write never replaces an ending", async () => {
  const dir = await testTempDir(path.join(tmpdir(), "status-sweep-state-"));
  const store = fileStatusSweepStore(dir);
  await store.record("w", { startedAt: 40, outcome: "aborted", pages: 3, owner: { pid: 1, boot: "b" } }, undefined);
  // The owner's own ending, then another writer's: one row, the last.
  await store.record("w", attempt(40, "failed", { error: "timed out" }), undefined);
  const both = await store.record("w", attempt(40, "aborted", { error: "killed by a later boot" }), undefined);
  expect(both.attempts.map((a) => [a.startedAt, a.outcome])).toEqual([[40, "aborted"]]);
  const twice = await store.record("w", attempt(40, "success"), "{}");
  expect(twice.attempts.map((a) => [a.startedAt, a.outcome])).toEqual([[40, "success"]]);
  // The start with its pgid, landing after the ending (a slow onSpawn write): dropped.
  const late = await store.record("w", { startedAt: 40, outcome: "aborted", pages: 3, pgid: 9 }, undefined);
  expect(late.attempts).toEqual([attempt(40, "success")]);
  expect((await fileStatusSweepStore(dir).read("w"))?.attempts).toEqual([attempt(40, "success")]);
});

test("a damaged state file is a fault, still counts as due, and the next run repairs it; a missing one is no fault", async () => {
  const dir = await testTempDir(path.join(tmpdir(), "status-sweep-state-"));
  const store = fileStatusSweepStore(dir);
  const now = Date.parse("2026-10-20T12:00:00Z");
  expect(await store.readWithFault("w")).toEqual({ state: null, fault: null });
  const file = statusSweepFiles(dir, "w").state;
  for (const [text, fault] of [["{nope", "the file is not JSON"], ["", "the file is not JSON"], ['{"wiki":"w"}', "the file does not hold a run record"]] as const) {
    await writeFile(file, text);
    expect(await store.readWithFault("w")).toEqual({ state: null, fault });
    expect(statusSweepDue(await store.read("w"), now, 5).due).toBe(true);
  }
  await chmod(file, 0o000);
  expect(await store.readWithFault("w")).toEqual({ state: null, fault: "the file cannot be opened (EACCES)" });
  expect(statusSweepDue(await store.read("w"), now, 5).due).toBe(true);
  await store.record("w", attempt(now, "success"), undefined);
  expect((await fileStatusSweepStore(dir).readWithFault("w"))).toMatchObject({ state: { lastSuccessAt: now }, fault: null });
});

test("a file damaged after this process recorded a run: the fault, beside what is known", async () => {
  const dir = await testTempDir(path.join(tmpdir(), "status-sweep-state-"));
  const store = fileStatusSweepStore(dir);
  await store.record("w", attempt(50, "success"), undefined);
  await writeFile(statusSweepFiles(dir, "w").state, "{nope");
  expect(await store.readWithFault("w")).toMatchObject({ state: { lastSuccessAt: 50 }, fault: "the file is not JSON" });
});
