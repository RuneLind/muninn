/**
 * The status run: its off gates, coverage, due rule, each ending of a run with
 * a fake runner, the single flight, and — with real children — the timeout and
 * the stop killing the child's whole process group.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { testTempDir } from "../../test/temp-dir.ts";
import { ProcAbortedError, ProcTimeoutError, runProc, type ProcResult } from "../../utils/run-proc.ts";
import fixture from "../__fixtures__/status-sweep-output.json";
import type { Config } from "../../config.ts";
import type { WikiRegistryEntry } from "../registry.ts";
import { realStatusSweepDeps, startStatusSweepLoop, statusSweepDue, stopStatusSweepLoop, STATUS_SWEEP_FIRST_DELAY_MS } from "./loop.ts";
import {
  __resetStatusSweepRunsForTest,
  abortStatusSweepRuns,
  startStatusSweepRun,
  statusSweepArgs,
  statusSweepChildEnv,
  statusSweepCoverage,
  statusSweepInFlight,
  statusSweepOff,
  statusSweepRunnable,
  STATUS_SWEEP_TIMEOUT_MS,
  type StatusSweepDeps,
  type StatusSweepRunResult,
} from "./run.ts";
import { STATUS_SWEEP_BOOT } from "./spacing.ts";
import { fileStatusSweepStore, type StatusSweepAttempt, type StatusSweepState } from "./state.ts";

// 2027-01-15 09:00 Europe/Oslo: past the default hour 5.
const NOW = 1_800_000_000_000;
const HOUR = 60 * 60_000;
/** The contract fixture pins every field, so its own run has a failed search
 *  and failed PR lookups (partial here), and a reachable muninn; the cases below start from a plain
 *  success with muninn unreachable. */
const clean = {
  ...fixture,
  meta: { ...fixture.meta, facts: { ...fixture.meta.facts, kept: [], missing: [], searchFailures: {} }, stale: { error: "muninn not reachable" } },
  report: fixture.report.map((r) => ({ ...r, failedLookups: [] })),
};
const OUT = JSON.stringify(clean);
/** This process, as its start records name it. */
const OWNER = { pid: process.pid, boot: STATUS_SWEEP_BOOT };

afterEach(async () => {
  await stopStatusSweepLoop();
  __resetStatusSweepRunsForTest();
});

const registry: WikiRegistryEntry[] = [
  { name: "mimir", root: "/w/mimir", source: "extra" } as WikiRegistryEntry,
  { name: "kode", root: "/w/kode", source: "extra" } as WikiRegistryEntry,
  { name: "locked", root: "/w/locked", source: "extra" } as WikiRegistryEntry,
];

interface Call {
  argv: string[];
  timeoutMs: number;
  env: Record<string, string | undefined> | undefined;
  processGroup: boolean | undefined;
}

function setup(over: Partial<StatusSweepDeps> = {}, answer: () => Promise<ProcResult> = async () => ({ stdout: OUT, stderr: "", exitCode: 0 })) {
  const calls: Call[] = [];
  const recorded: { wiki: string; attempt: StatusSweepAttempt; result: string | null | undefined }[] = [];
  let state: StatusSweepState | null = null;
  // A clock the default sleep moves on, so the spacing rule's re-check sees the wait done.
  let clock = NOW;
  const deps: StatusSweepDeps = {
    config: { bin: "/s/sweep.ts", wikis: ["mimir", "kode"], profile: "default", schedulerEnabled: true, hour: 5, port: 3010, host: undefined, jiraDir: null },
    now: () => clock,
    // Always awake enough here; the two-minute wait is `loop-sleep.test.ts`'s.
    awakeFor: () => Infinity,
    registry: () => registry,
    isReadonly: () => false,
    isReadonlyRoot: (root) => root === "/w/locked",
    binExists: () => true,
    openPlans: async () => ["plans/a.mdx", "plans/b.md"],
    runProc: (async (argv: string[], timeoutMs: number, _label: string, opts: { env?: Record<string, string | undefined>; processGroup?: boolean } = {}) => {
      calls.push({ argv, timeoutMs, env: opts.env, processGroup: opts.processGroup });
      return answer();
    }) as typeof runProc,
    store: {
      read: async () => state,
      readWithFault: async () => ({ state, fault: null }),
      readResult: async () => null,
      record: async (wiki, attempt, result) => {
        recorded.push({ wiki, attempt, result });
        state = { wiki, attempts: [attempt, ...(state?.attempts ?? []).filter((a) => a.startedAt !== attempt.startedAt)] };
        return state;
      },
    },
    env: { PATH: "/bin", HOME: "/h", TMPDIR: "/t", GH_TOKEN: "secret", ANTHROPIC_API_KEY: "secret", GH_CONFIG_DIR: "/h/.gh" },
    interpreter: ["bun", "--no-env-file"],
    // The run gap waits on a real timer by default; here it moves the clock.
    sleep: async (ms) => void (clock += ms),
    ...over,
  };
  const run = async (wiki = "mimir") => {
    const s = startStatusSweepRun(wiki, deps);
    if ("busy" in s) throw new Error("busy");
    return s.flight.promise;
  };
  return { deps, calls, recorded, run };
}

describe("off gates and coverage", () => {
  const base = { bin: "/s/sweep.ts", wikis: ["mimir"], profile: "default" as const, schedulerEnabled: true };
  test("each gate, in order", () => {
    const yes = () => true;
    expect(statusSweepOff({ ...base, bin: null }, () => false, yes)?.why).toBe("STATUS_SWEEP_BIN is not set");
    expect(statusSweepOff({ ...base, wikis: [] }, () => false, yes)?.why).toBe("STATUS_SWEEP_WIKIS is not set");
    expect(statusSweepOff({ ...base, profile: "nais" }, () => false, yes)?.kind).toBe("nais");
    expect(statusSweepOff({ ...base, schedulerEnabled: false }, () => false, yes)?.kind).toBe("scheduler");
    expect(statusSweepOff(base, () => true, yes)?.kind).toBe("readonly");
    expect(statusSweepOff({ ...base, bin: "rel/sweep.ts" }, () => false, yes)?.why).toBe("STATUS_SWEEP_BIN is not an absolute path");
    expect(statusSweepOff(base, () => false, () => false)?.why).toBe("STATUS_SWEEP_BIN names no file");
    expect(statusSweepOff(base, () => false, yes)).toBeNull();
  });

  test("coverage keeps the list's order and skips unregistered and readonly roots", () => {
    const c = statusSweepCoverage(["kode", "nope", "LOCKED", "Mimir", "mimir"], registry, (r) => r === "/w/locked");
    expect(c.covered.map((e) => e.name)).toEqual(["kode", "mimir"]);
    expect(c.skipped).toEqual([
      { wiki: "nope", reason: "not a registered wiki" },
      { wiki: "locked", reason: "a readonly root (WIKI_READONLY_ROOTS)" },
    ]);
  });

  test("runnable: an unlisted wiki and a readonly root are refused with their reason", () => {
    const { deps } = setup({ config: { ...setup().deps.config, wikis: ["mimir", "locked"] } });
    expect(statusSweepRunnable("mimir", deps)).toMatchObject({ ok: true });
    expect(statusSweepRunnable("kode", deps)).toEqual({ ok: false, reason: "STATUS_SWEEP_WIKIS does not list this wiki" });
    expect(statusSweepRunnable("locked", deps)).toEqual({ ok: false, reason: "a readonly root (WIKI_READONLY_ROOTS)" });
  });
});

describe("due rule", () => {
  const a = (startedAt: number, outcome: StatusSweepAttempt["outcome"]): StatusSweepAttempt => ({ startedAt, finishedAt: startedAt, outcome, pages: 1 });
  test("due after the hour with no recent success; partial counts as a success", () => {
    expect(statusSweepDue(null, NOW, 5).due).toBe(true);
    expect(statusSweepDue(null, NOW, 23)).toEqual({ due: false, why: "before the day's hour" });
    expect(statusSweepDue({ wiki: "w", lastSuccessAt: NOW - 19 * HOUR, attempts: [a(NOW - 19 * HOUR, "partial")] }, NOW, 5).due).toBe(false);
    expect(statusSweepDue({ wiki: "w", lastSuccessAt: NOW - 21 * HOUR, attempts: [a(NOW - 21 * HOUR, "success")] }, NOW, 5).due).toBe(true);
  });
  test("two failures since the day's hour wait for the next day; one retries", () => {
    expect(statusSweepDue({ wiki: "w", attempts: [a(NOW - HOUR, "failed")] }, NOW, 5).due).toBe(true);
    expect(statusSweepDue({ wiki: "w", attempts: [a(NOW - HOUR, "failed"), a(NOW - 2 * HOUR, "failed")] }, NOW, 5).due).toBe(false);
  });
  test("no start within 30 min of the last one, whatever its outcome", () => {
    const why = "a run started in the last 30 min";
    expect(statusSweepDue({ wiki: "w", attempts: [{ startedAt: NOW - 2 * 60_000, outcome: "aborted", pages: 1 }] }, NOW, 5)).toEqual({ due: false, why });
    expect(statusSweepDue({ wiki: "w", attempts: [a(NOW - 29 * 60_000, "failed")] }, NOW, 5)).toEqual({ due: false, why });
    expect(statusSweepDue({ wiki: "w", attempts: [a(NOW - 31 * 60_000, "failed")] }, NOW, 5).due).toBe(true);
  });
  test("a start in the future (the clock moved back) holds the spacing from when it is first seen, no longer", () => {
    const seen = new Map<number, number>();
    const state = { wiki: "w", attempts: [a(NOW + HOUR, "failed")] };
    expect(statusSweepDue(state, NOW, 5, seen).due).toBe(false);
    expect(statusSweepDue(state, NOW + 29 * 60_000, 5, seen).due).toBe(false);
    expect(statusSweepDue(state, NOW + 31 * 60_000, 5, seen).due).toBe(true);
    // Also once the clock has passed it: the spacing still counts from the first sighting.
    expect(statusSweepDue(state, NOW + HOUR + 60_000, 5, seen).due).toBe(true);
  });
  test("aborted starts count toward the two-a-day cap with failures", () => {
    const ab = (at: number): StatusSweepAttempt => ({ startedAt: at, outcome: "aborted", pages: 1 });
    expect(statusSweepDue({ wiki: "w", attempts: [ab(NOW - HOUR)] }, NOW, 5).due).toBe(true);
    expect(statusSweepDue({ wiki: "w", attempts: [ab(NOW - HOUR), ab(NOW - 2 * HOUR)] }, NOW, 5).due).toBe(false);
    expect(statusSweepDue({ wiki: "w", attempts: [ab(NOW - HOUR), a(NOW - 2 * HOUR, "failed")] }, NOW, 5).due).toBe(false);
    // An aborted start is no success: it does not hold off the next day.
    expect(statusSweepDue({ wiki: "w", attempts: [ab(NOW - 21 * HOUR)] }, NOW, 5).due).toBe(true);
  });
});

describe("one run", () => {
  test("the child: bun --no-env-file, the script's flags, --muninn, the pages, an allowlisted env, its own group", async () => {
    const s = setup();
    const res = await s.run();
    expect(res.outcome).toBe("success");
    expect(s.calls).toHaveLength(1);
    const call = s.calls[0]!;
    expect(call.argv).toEqual(["bun", "--no-env-file", "/s/sweep.ts", "--json", "--write-facts", "--wiki", "/w/mimir", "--wiki-name", "mimir", "--muninn", "http://127.0.0.1:3010", "plans/a.mdx", "plans/b.md"]);
    expect(call.env).toEqual({ PATH: "/bin", HOME: "/h", TMPDIR: "/t", GH_CONFIG_DIR: "/h/.gh" });
    expect(call.processGroup).toBe(true);
    expect(call.timeoutMs).toBe(STATUS_SWEEP_TIMEOUT_MS);
  });

  test("--jira-dir when WIKI_JIRA_SNAPSHOT_DIR is set; the muninn URL follows DASHBOARD_HOST", () => {
    expect(statusSweepArgs("/b", { name: "w", root: "/r" }, "http://[::1]:3011", "/jira", ["p.md"])).toEqual([
      "/b", "--json", "--write-facts", "--wiki", "/r", "--wiki-name", "w", "--muninn", "http://[::1]:3011", "--jira-dir", "/jira", "p.md",
    ]);
    expect(statusSweepChildEnv({ PATH: "/p", XDG_CONFIG_HOME: "/x", DATABASE_URL: "postgres://" })).toEqual({ PATH: "/p", XDG_CONFIG_HOME: "/x" });
  });

  test("success: the result and meta.stale.error are recorded", async () => {
    const s = setup();
    await s.run();
    // The start first (before the child), then the ending.
    expect(s.recorded).toHaveLength(2);
    expect(s.recorded[0]).toEqual({ wiki: "mimir", attempt: { startedAt: NOW, outcome: "aborted", pages: 2, owner: OWNER }, result: undefined });
    expect(s.recorded[1]!.attempt).toEqual({ startedAt: NOW, finishedAt: NOW, outcome: "success", staleError: "muninn not reachable", pages: 2 });
    expect(s.recorded[1]!.result).toBe(OUT);
  });

  test("partial: exit 1 with JSON keeps the result, with the facts error", async () => {
    const s = setup({}, async () => ({ stdout: OUT, stderr: "", exitCode: 1 }));
    expect((await s.run()).outcome).toBe("partial");
    expect(s.recorded.at(-1)!.attempt).toMatchObject({ outcome: "partial", error: "the facts write failed (exit 1)" });
    expect(s.recorded.at(-1)!.result).toBe(OUT);
  });

  test("partial: failed PR searches keep the result, with the count and first message", async () => {
    const meta = (over: Record<string, unknown>) => JSON.stringify({ ...clean, meta: { ...clean.meta, facts: { ...clean.meta.facts, ...over } } });
    const searchFailures = { "TEST-101": "GraphQL: API rate limit already exceeded", "TEST-102": "GraphQL: API rate limit already exceeded" };
    const s = setup({}, async () => ({ stdout: meta({ searchFailures }), stderr: "", exitCode: 0 }));
    expect((await s.run()).outcome).toBe("partial");
    expect(s.recorded.at(-1)!.attempt).toMatchObject({ outcome: "partial", error: "2 PR searches failed, first TEST-101: GraphQL: API rate limit already exceeded" });
    expect(s.recorded.at(-1)!.result).toContain('"TEST-102"');
    // With the facts write failed too, both are named.
    const both = setup({}, async () => ({ stdout: meta({ searchFailures, error: "lock held" }), stderr: "", exitCode: 1 }));
    await both.run();
    expect(both.recorded.at(-1)!.attempt.error).toBe("lock held; 2 PR searches failed, first TEST-101: GraphQL: API rate limit already exceeded");
  });

  test("a child starts no sooner than a minute after the last one ended, across wikis", async () => {
    let now = NOW;
    const slept: number[] = [];
    const s = setup({ now: () => now, sleep: async (ms) => { slept.push(ms); now += ms; } });
    await s.run("mimir");
    expect(slept).toEqual([]);
    now += 15_000;
    await s.run("kode");
    expect(slept).toEqual([45_000]);
    now += 61_000;
    await s.run("mimir");
    expect(slept).toEqual([45_000]);
    expect(s.calls).toHaveLength(3);
  });

  test("a clock moved back does not stretch the gap past a minute", async () => {
    let now = NOW + HOUR;
    const slept: number[] = [];
    const s = setup({ now: () => now, sleep: async (ms) => { slept.push(ms); now += ms; } });
    await s.run("mimir");
    now = NOW;
    await s.run("kode");
    expect(slept).toEqual([60_000]);
  });

  test("a child that timed out also starts the gap", async () => {
    let now = NOW;
    let first = true;
    const slept: number[] = [];
    const s = setup({ now: () => now, sleep: async (ms) => { slept.push(ms); now += ms; } }, async () => {
      if (!first) return { stdout: OUT, stderr: "", exitCode: 0 };
      first = false;
      now += STATUS_SWEEP_TIMEOUT_MS;
      throw new ProcTimeoutError("status sweep mimir", STATUS_SWEEP_TIMEOUT_MS);
    });
    expect((await s.run("mimir")).outcome).toBe("failed");
    now += 10_000;
    expect((await s.run("kode")).outcome).toBe("success");
    expect(slept).toEqual([50_000]);
  });

  test("the start is recorded again with the child's group once it is spawned", async () => {
    const s = setup({
      runProc: (async (_argv: string[], _t: number, _l: string, opts: { onSpawn?: (pid: number) => void } = {}) => {
        opts.onSpawn?.(4242);
        return { stdout: OUT, stderr: "", exitCode: 0 };
      }) as typeof runProc,
    });
    await s.run();
    expect(s.recorded.map((r) => r.attempt)).toEqual([
      { startedAt: NOW, outcome: "aborted", pages: 2, owner: OWNER },
      { startedAt: NOW, outcome: "aborted", pages: 2, pgid: 4242, owner: OWNER },
      { startedAt: NOW, finishedAt: NOW, outcome: "success", staleError: "muninn not reachable", pages: 2 },
    ]);
  });

  test("the gap's default timer ends at a stop: shutdown does not wait the minute out", async () => {
    const s = setup({ sleep: undefined });
    await s.run("mimir");
    const t0 = performance.now();
    const p = s.run("kode");
    const stop = setTimeout(() => void abortStatusSweepRuns(), 50);
    const res = await p;
    clearTimeout(stop); // a run that did not wait must not stop a later test's run
    expect(res).toEqual({ outcome: "aborted" });
    expect(performance.now() - t0).toBeLessThan(2_000);
    expect(s.calls).toHaveLength(1);
  });

  test("a stop during the gap starts no child and records nothing", async () => {
    const s = setup({ sleep: async () => void abortStatusSweepRuns() });
    await s.run("mimir");
    const before = s.recorded.length;
    expect(await s.run("kode")).toEqual({ outcome: "aborted" });
    expect(s.calls).toHaveLength(1);
    expect(s.recorded).toHaveLength(before);
  });

  test("failures keep the stored result: no JSON, unknown version, exit 2, timeout, a spawn error", async () => {
    const cases: [() => Promise<ProcResult>, string][] = [
      [async () => ({ stdout: "", stderr: "TypeError: x is undefined\n  at y", exitCode: 1 }), "the sweep printed no JSON (exit 1): TypeError: x is undefined"],
      [async () => ({ stdout: JSON.stringify({ ...clean, version: 3 }), stderr: "", exitCode: 0 }), "the sweep printed JSON version 3; muninn reads version 1"],
      [async () => ({ stdout: "", stderr: "usage: sweep.ts", exitCode: 2 }), "the sweep printed no JSON (exit 2): usage: sweep.ts"],
      [async () => Promise.reject(new ProcTimeoutError("status sweep mimir", STATUS_SWEEP_TIMEOUT_MS)), "the sweep timed out after 900 s"],
      [async () => Promise.reject(new ProcTimeoutError("status sweep mimir", STATUS_SWEEP_TIMEOUT_MS, "\n searching TEST-7\nmore")), "the sweep timed out after 900 s: searching TEST-7"],
      [async () => Promise.reject(new Error("ENOENT")), "the sweep could not start: ENOENT"],
    ];
    for (const [answer, error] of cases) {
      const s = setup({}, answer);
      expect((await s.run()).outcome).toBe("failed");
      expect(s.recorded.at(-1)!.attempt).toMatchObject({ outcome: "failed", error });
      expect(s.recorded.at(-1)!.result).toBeUndefined();
    }
  });

  test("a stopped run leaves the aborted attempt it recorded before its child started", async () => {
    const s = setup({}, async () => Promise.reject(new ProcAbortedError("status sweep mimir")));
    expect(await s.run()).toEqual({ outcome: "aborted" });
    expect(s.recorded).toEqual([{ wiki: "mimir", attempt: { startedAt: NOW, outcome: "aborted", pages: 2, owner: OWNER }, result: undefined }]);
  });

  test("no open plan: no child, a success with no result", async () => {
    const s = setup({ openPlans: async () => [] });
    expect((await s.run()).outcome).toBe("success");
    expect(s.calls).toEqual([]);
    expect(s.recorded[0]).toMatchObject({ attempt: { outcome: "success", pages: 0 }, result: null });
  });

  test("a gate closed since the check: refused, nothing recorded", async () => {
    const s = setup({ binExists: () => false });
    expect(await s.run()).toEqual({ outcome: "refused", reason: "STATUS_SWEEP_BIN names no file" });
    expect(s.recorded).toEqual([]);
  });

  test("one run at a time across wikis: the same wiki joins, another is busy", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const s = setup({}, async () => {
      await gate;
      return { stdout: OUT, stderr: "", exitCode: 0 };
    });
    const first = startStatusSweepRun("mimir", s.deps);
    const again = startStatusSweepRun("MIMIR", s.deps);
    const other = startStatusSweepRun("kode", s.deps);
    expect("flight" in first && first.joined).toBe(false);
    expect("flight" in again && again.joined).toBe(true);
    expect(other).toEqual({ busy: { wiki: "mimir", startedAt: NOW } });
    expect(statusSweepInFlight()).toEqual({ wiki: "mimir", startedAt: NOW });
    release();
    if ("flight" in first) await first.flight.promise;
    expect(statusSweepInFlight()).toBeNull();
    expect(s.calls).toHaveLength(1);
  });
});

/** A stub sweep that starts a grandchild, writes both pids, and sleeps. */
async function sleeperStub(tmp: string): Promise<{ bin: string; pids: () => Promise<number[]> }> {
  const dir = path.resolve(tmp);
  const bin = path.join(dir, "sleeper.ts");
  const pidFile = path.join(dir, "pids");
  await writeFile(
    bin,
    `const kid = Bun.spawn(["sleep", "60"], { stdio: ["ignore", "ignore", "ignore"] });
process.stderr.write("sweeping 2 pages\\n");
await Bun.write(${JSON.stringify(pidFile)}, process.pid + " " + kid.pid);
await Bun.sleep(60_000);
`,
  );
  return {
    bin,
    pids: async () => {
      for (let i = 0; i < 100; i++) {
        const t = await readFile(pidFile, "utf8").catch(() => "");
        if (t.includes(" ")) return t.split(" ").map(Number);
        await Bun.sleep(20);
      }
      throw new Error("the stub wrote no pids");
    },
  };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitGone(pids: number[]): Promise<boolean> {
  for (let i = 0; i < 100; i++) {
    if (pids.every((p) => !alive(p))) return true;
    await Bun.sleep(20);
  }
  return false;
}

describe("real children", () => {
  test("a timeout kills the child's whole process group and records a failure", async () => {
    const dir = await testTempDir(path.join(tmpdir(), "status-sweep-run-"));
    const stub = await sleeperStub(dir);
    const store = fileStatusSweepStore(path.join(dir, "state"));
    const s = setup({ runProc: undefined, store, interpreter: undefined, timeoutMs: 1_500, killGraceMs: 200, config: { ...setup().deps.config, bin: stub.bin }, env: process.env });
    const p = s.run();
    const pids = await stub.pids();
    expect(pids.every(alive)).toBe(true);
    const res = await p;
    expect(res.outcome).toBe("failed");
    // What the child wrote before the kill survives the timeout.
    expect((res as Extract<StatusSweepRunResult, { attempt: unknown }>).attempt.error).toBe("the sweep timed out after 2 s: sweeping 2 pages");
    expect(await waitGone(pids)).toBe(true);
    expect((await store.read("mimir"))?.attempts[0]?.outcome).toBe("failed");
  }, 15_000);

  test("stopping kills a running child's group and leaves its aborted start", async () => {
    const dir = await testTempDir(path.join(tmpdir(), "status-sweep-run-"));
    const stub = await sleeperStub(dir);
    const store = fileStatusSweepStore(path.join(dir, "state"));
    const s = setup({ runProc: undefined, store, interpreter: undefined, killGraceMs: 200, config: { ...setup().deps.config, bin: stub.bin }, env: process.env });
    const p = s.run();
    const pids = await stub.pids();
    await Promise.all(abortStatusSweepRuns());
    expect(await p).toEqual({ outcome: "aborted" });
    expect(await waitGone(pids)).toBe(true);
    // The start carries the child's group, the stub's own pid.
    expect(await store.read("mimir")).toEqual({ wiki: "mimir", attempts: [{ startedAt: NOW, outcome: "aborted", pages: 2, pgid: pids[0], owner: OWNER }] });
  }, 15_000);
});

describe("a child an earlier boot left running", () => {
  // A `bun --watch` restart: the child lives on, the in-memory gap and flight are gone.
  async function orphanSetup(startedAt: number, owner: StatusSweepAttempt["owner"] | null = { pid: process.pid, boot: "an earlier boot" }) {
    const dir = await testTempDir(path.join(tmpdir(), "status-sweep-orphan-"));
    const store = fileStatusSweepStore(path.join(dir, "state"));
    const orphan = Bun.spawn(["sleep", "60"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
    await store.record("kode", { startedAt, outcome: "aborted", pages: 3, pgid: orphan.pid, ...(owner ? { owner } : {}) }, undefined);
    __resetStatusSweepRunsForTest();
    const orphanAliveAtStart: boolean[] = [];
    const slept: number[] = [];
    let now = NOW;
    const s = setup({ store, now: () => now, sleep: async (ms) => { slept.push(ms); now += ms; } }, async () => {
      orphanAliveAtStart.push(alive(-orphan.pid));
      return { stdout: OUT, stderr: "", exitCode: 0 };
    });
    const cleanup = () => {
      try {
        process.kill(-orphan.pid, "SIGKILL");
      } catch {
        /* gone */
      }
    };
    return { s, store, orphan, orphanAliveAtStart, slept, cleanup };
  }

  test("its group is killed before the next child starts, its start ended, and the gap counts from then", async () => {
    const o = await orphanSetup(NOW - 5 * 60_000);
    try {
      expect(alive(-o.orphan.pid)).toBe(true);
      expect((await o.s.run("mimir")).outcome).toBe("success");
      expect(o.orphanAliveAtStart).toEqual([false]);
      expect(o.slept).toEqual([60_000]);
      expect((await o.store.read("kode"))?.attempts).toEqual([
        { startedAt: NOW - 5 * 60_000, finishedAt: NOW, outcome: "aborted", error: "left running by an earlier boot; its process group was killed", pages: 3 },
      ]);
    } finally {
      o.cleanup();
    }
  }, 15_000);

  test("a record older than the timeout plus the margin is not trusted: its pid may be another process", async () => {
    const o = await orphanSetup(NOW - 25 * 60_000);
    try {
      await o.s.run("mimir");
      expect(o.orphanAliveAtStart).toEqual([true]);
      expect(o.slept).toEqual([]);
    } finally {
      o.cleanup();
    }
  }, 15_000);

  test("nor one as far in the future: the trust window holds either side of now", async () => {
    const o = await orphanSetup(NOW + 25 * 60_000);
    try {
      await o.s.run("mimir");
      expect(o.orphanAliveAtStart).toEqual([true]);
      expect(o.slept).toEqual([]);
    } finally {
      o.cleanup();
    }
  }, 15_000);

  // Defect 1 (class check): the orphan exited on its own just before the next run.
  test("an orphan that already exited: its start is ended now and the next child waits the whole gap", async () => {
    const o = await orphanSetup(NOW - 3 * 60_000);
    o.cleanup();
    await o.orphan.exited;
    try {
      expect((await o.s.run("mimir")).outcome).toBe("success");
      expect(o.slept).toEqual([60_000]);
      expect((await o.store.read("kode"))?.attempts).toEqual([
        { startedAt: NOW - 3 * 60_000, finishedAt: NOW, outcome: "aborted", error: "its run ended without recording an end; ended when a later run found its group gone", pages: 3 },
      ]);
    } finally {
      o.cleanup();
    }
  }, 15_000);

  // Defect 2 (class check): another live process's child is never killed.
  test("a child another live process started is not killed: the run is refused and records nothing", async () => {
    const owner = Bun.spawn(["sleep", "60"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
    const o = await orphanSetup(NOW - 60_000, { pid: owner.pid, boot: "theirs" });
    try {
      const res = await o.s.run("mimir");
      expect(res.outcome).toBe("refused");
      expect(o.orphanAliveAtStart).toEqual([]);
      expect(alive(-o.orphan.pid)).toBe(true);
      expect((await o.store.read("kode"))?.attempts).toEqual([{ startedAt: NOW - 60_000, outcome: "aborted", pages: 3, pgid: o.orphan.pid, owner: { pid: owner.pid, boot: "theirs" } }]);
      expect((await o.store.read("mimir"))?.attempts ?? []).toEqual([]);
    } finally {
      o.cleanup();
      owner.kill("SIGKILL");
    }
  }, 15_000);

  test("a record with no owner (written before owners) whose group is alive is waited for, never killed", async () => {
    const o = await orphanSetup(NOW - 60_000, null);
    try {
      expect((await o.s.run("mimir")).outcome).toBe("refused");
      expect(alive(-o.orphan.pid)).toBe(true);
    } finally {
      o.cleanup();
    }
  }, 15_000);
});

describe("the loop", () => {
  function fakeTimers() {
    const fns: (() => void)[] = [];
    return {
      fire: () => fns.forEach((f) => f()),
      timers: {
        setTimeout: (fn: () => void) => fns.push(fn),
        clearTimeout: () => {},
        setInterval: () => 0,
        clearInterval: () => {},
      },
    };
  }

  test("off: no loop, no wikis", () => {
    const s = setup({ config: { ...setup().deps.config, bin: null } });
    expect(startStatusSweepLoop({} as never, { deps: s.deps })).toEqual([]);
  });

  test("a tick runs each covered due wiki in order; a fresh one is skipped", async () => {
    const t = fakeTimers();
    const fresh: StatusSweepState = { wiki: "kode", lastSuccessAt: NOW - HOUR, attempts: [] };
    const s = setup({ config: { ...setup().deps.config, wikis: ["kode", "mimir", "locked", "nope"] } });
    s.deps.store.read = async (w) => (w === "kode" ? fresh : null);
    expect(startStatusSweepLoop({} as never, { deps: s.deps, timers: t.timers })).toEqual(["kode", "mimir"]);
    expect(STATUS_SWEEP_FIRST_DELAY_MS).toBeGreaterThan(0);
    t.fire();
    for (let i = 0; i < 50 && s.calls.length === 0; i++) await Bun.sleep(5);
    await Bun.sleep(10);
    expect(s.calls.map((c) => c.argv[c.argv.indexOf("--wiki-name") + 1])).toEqual(["mimir"]);
  });
});

describe("the script gate", () => {
  test("a directory is not the script: the real deps refuse it, a regular file passes", async () => {
    const dir = path.resolve(await testTempDir(path.join(tmpdir(), "status-sweep-bin-")));
    const sub = path.join(dir, "plan-status-sweep");
    await mkdir(sub);
    const file = path.join(dir, "sweep.ts");
    await writeFile(file, "");
    const deps = realStatusSweepDeps({ statusSweepBin: sub, statusSweepWikis: ["mimir"], profile: "default", schedulerEnabled: true } as Config);
    expect(deps.binExists(sub)).toBe(false);
    expect(deps.binExists(dir)).toBe(false);
    expect(deps.binExists(file)).toBe(true);
    expect(deps.binExists(path.join(dir, "absent.ts"))).toBe(false);
    expect(statusSweepOff(deps.config, () => false, deps.binExists)?.why).toBe("STATUS_SWEEP_BIN names no file");
  });
});
