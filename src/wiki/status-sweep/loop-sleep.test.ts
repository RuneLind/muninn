/**
 * The status run's nights on a laptop that sleeps (`src/test/sleepy-mac.ts`): the real loop, run
 * and due rule on a virtual clock, with a stand-in for the child process.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { SleepyMac } from "../../test/sleepy-mac.ts";
import { ProcAbortedError, ProcTimeoutError, type runProc } from "../../utils/run-proc.ts";
import { watchAwake } from "../../utils/slept.ts";
import type { WikiRegistryEntry } from "../registry.ts";
import { startStatusSweepLoop, statusSweepDue, stopStatusSweepLoop } from "./loop.ts";
import { __resetStatusSweepRunsForTest, startStatusSweepRun, STATUS_SWEEP_TIMEOUT_MS, type StatusSweepDeps } from "./run.ts";
import type { StatusSweepState } from "./state.ts";

const S = 1_000;
const MIN = 60 * S;
const HOUR = 60 * MIN;
/** 05:00 Europe/Oslo, the day's hour. */
const FIVE = Date.parse("2026-10-20T03:00:00Z");
const OUT = JSON.stringify({ version: 1, meta: {}, report: [] });

afterEach(async () => {
  await stopStatusSweepLoop();
  __resetStatusSweepRunsForTest();
});

function deps(mac: SleepyMac, needMs: number, starts: number[] = [], wikis = ["w"]) {
  const states = new Map<string, StatusSweepState>();
  const d: StatusSweepDeps = {
    config: { bin: "/s/sweep.ts", wikis, profile: "default", schedulerEnabled: true, hour: 5, port: 3010, host: undefined, jiraDir: null },
    now: mac.now,
    clocks: mac.clocks,
    awakeFor: watchAwake(mac.clocks),
    sleep: mac.delay,
    registry: () => wikis.map((name) => ({ name, root: `/w/${name}`, source: "extra" }) as WikiRegistryEntry),
    isReadonly: () => false,
    isReadonlyRoot: () => false,
    binExists: () => true,
    openPlans: async () => ["plans/a.mdx"],
    runProc: (async (_argv: string[], timeoutMs: number, label: string, opts: { signal?: AbortSignal } = {}) => {
      starts.push(mac.now());
      const stopped = new Promise<never>((_, reject) => opts.signal?.addEventListener("abort", () => reject(new ProcAbortedError(label)), { once: true }));
      if ((await Promise.race([mac.call(needMs, timeoutMs), stopped])) === "timed out") throw new ProcTimeoutError(label, timeoutMs, "searching TEST-7\n");
      return { stdout: OUT, stderr: "", exitCode: 0 };
    }) as typeof runProc,
    store: {
      read: async (w) => states.get(w.toLowerCase()) ?? null,
      readWithFault: async (w) => ({ state: states.get(w.toLowerCase()) ?? null, fault: null }),
      readResult: async () => null,
      record: async (wiki, attempt) => {
        const prev = states.get(wiki.toLowerCase());
        const ok = attempt.outcome === "success" || attempt.outcome === "partial";
        const next: StatusSweepState = {
          wiki,
          ...(ok ? { lastSuccessAt: attempt.startedAt } : prev?.lastSuccessAt !== undefined ? { lastSuccessAt: prev.lastSuccessAt } : {}),
          attempts: [attempt, ...(prev?.attempts ?? []).filter((a) => a.startedAt !== attempt.startedAt)],
        };
        states.set(wiki.toLowerCase(), next);
        return next;
      },
    },
  };
  return { d, state: () => states.get("w"), states };
}

describe("a run the machine slept through", () => {
  /** Two runs by hand, 40 and 100 minutes past the hour. */
  async function twoRuns(needMs: number, sleeps: [number, number][]) {
    const mac = new SleepyMac(FIVE + 40 * MIN, sleeps);
    const { d, state } = deps(mac, needMs);
    startStatusSweepRun("w", d);
    await mac.runUntil(FIVE + 100 * MIN);
    startStatusSweepRun("w", d);
    await mac.runUntil(FIVE + 200 * MIN);
    return state()!;
  }

  test("two runs killed by sleep leave the day's tries unused, and the error says the machine slept", async () => {
    const s = await twoRuns(200 * S, [
      [FIVE + 40 * MIN + 3 * S, FIVE + 60 * MIN],
      [FIVE + 100 * MIN + 45 * S, FIVE + 130 * MIN],
    ]);
    expect(s.attempts.map((a) => a.outcome)).toEqual(["failed", "failed"]);
    expect(statusSweepDue(s, FIVE + 200 * MIN, 5)).toEqual({ due: true, why: "due" });
    expect(s.attempts.map((a) => a.slept)).toEqual([true, true]);
    expect(s.attempts[0]!.error).toBe("the sweep timed out after 900 s (the machine slept: awake 45 s of the 900 s limit): searching TEST-7");
    // The spacing between two tries counts a slept one too.
    expect(statusSweepDue(s, FIVE + 129 * MIN, 5)).toEqual({ due: false, why: "a run started in the last 30 min" });
  });

  test("two runs that hung on an awake machine still close the day; one 6 s nap excuses neither", async () => {
    const s = await twoRuns(Infinity, [
      [FIVE + 41 * MIN, FIVE + 41 * MIN + 6 * S],
      [FIVE + 101 * MIN, FIVE + 101 * MIN + 6 * S],
    ]);
    expect(s.attempts.map((a) => [a.outcome, a.slept, a.error])).toEqual([
      ["failed", undefined, "the sweep timed out after 900 s: searching TEST-7"],
      ["failed", undefined, "the sweep timed out after 900 s: searching TEST-7"],
    ]);
    expect(statusSweepDue(s, FIVE + 200 * MIN, 5).due).toBe(false);
  });
});

describe("the loop starts no run in a short wake", () => {
  test("wakes of 2–60 s start nothing; the run starts two minutes into the real wake, not a tick later", async () => {
    const sleeps: [number, number][] = [];
    let from = FIVE - MIN;
    for (const w of [2, 45, 10, 60, 5, 30]) {
      const wake = from + 16 * MIN;
      sleeps.push([from, wake]);
      from = wake + w * S;
    }
    const real = FIVE + 3 * HOUR + 7 * MIN;
    sleeps.push([from, real]);
    const mac = new SleepyMac(FIVE - 30 * MIN, sleeps);
    const starts: number[] = [];
    const { d, state } = deps(mac, 200 * S, starts);
    startStatusSweepLoop({} as never, { deps: d, timers: mac.loopTimers });
    await mac.runUntil(real);
    expect(starts).toEqual([]);
    expect(state()).toBeUndefined();
    await mac.runUntil(real + 10 * MIN);
    expect(starts).toHaveLength(1);
    expect(starts[0]! - real).toBeGreaterThanOrEqual(119 * S);
    expect(starts[0]! - real).toBeLessThanOrEqual(3 * MIN);
    expect(state()!.lastSuccessAt).toBe(starts[0]);
    expect(STATUS_SWEEP_TIMEOUT_MS).toBeGreaterThan(200 * S);
  });

  test("an awake machine: the first tick after the start runs, with no wait on later ones", async () => {
    const mac = new SleepyMac(FIVE + HOUR);
    const starts: number[] = [];
    const { d } = deps(mac, 200 * S, starts);
    startStatusSweepLoop({} as never, { deps: d, timers: mac.loopTimers });
    await mac.runUntil(FIVE + 2 * HOUR);
    expect(starts).toEqual([FIVE + HOUR + 2 * MIN]);
  });

  test("a run by hand starts at once in a machine that just woke", async () => {
    const mac = new SleepyMac(FIVE, [[FIVE + S, FIVE + HOUR]]);
    const starts: number[] = [];
    const { d } = deps(mac, 200 * S, starts);
    await mac.runUntil(FIVE + HOUR + 5 * S);
    startStatusSweepRun("w", d);
    await mac.runUntil(FIVE + HOUR + 6 * S);
    expect(starts).toEqual([FIVE + HOUR + 5 * S]);
  });

  test("a run by hand that succeeds during the wait is the day's run: the loop starts no second one", async () => {
    const wake = FIVE + 2 * HOUR;
    const mac = new SleepyMac(FIVE + HOUR, [[FIVE + HOUR + 60 * S, wake]]);
    const starts: number[] = [];
    const { d } = deps(mac, 30 * S, starts);
    startStatusSweepLoop({} as never, { deps: d, timers: mac.loopTimers });
    await mac.runUntil(wake + 40 * S);
    startStatusSweepRun("w", d);
    await mac.runUntil(wake + HOUR);
    expect(starts).toEqual([wake + 40 * S]);
  });

  test("the stop ends a wait for the two minutes", async () => {
    const mac = new SleepyMac(FIVE + HOUR, [[FIVE + HOUR + 60 * S, FIVE + 2 * HOUR]]);
    const starts: number[] = [];
    const { d } = deps(mac, 200 * S, starts);
    startStatusSweepLoop({} as never, { deps: d, timers: mac.loopTimers });
    await mac.runUntil(FIVE + 2 * HOUR + 30 * S);
    await stopStatusSweepLoop();
    await mac.runUntil(FIVE + 3 * HOUR);
    expect(starts).toEqual([]);
  });
});

describe("after a run the machine slept through, the next needs a longer wake", () => {
  /** The real loop through `wakes` ([start, length] in ms), asleep between them and after the last. */
  async function dayOf(wakes: [number, number][], needMs: number, wikis: string[], before: StatusSweepState[] = []) {
    const until = FIVE + 19 * HOUR;
    const mac = new SleepyMac(wakes[0]![0], wakes.map(([at, len], i) => [at + len, wakes[i + 1]?.[0] ?? until] as [number, number]));
    const starts: { wiki: string; awakeMin: number }[] = [];
    const { d, states } = deps(mac, needMs, [], wikis);
    for (const s of before) states.set(s.wiki, s);
    const record = d.store.record;
    d.store.record = (wiki, attempt, result) => {
      // The start is recorded just before the child, and again with its end.
      if (attempt.finishedAt === undefined && !states.get(wiki)?.attempts.some((a) => a.startedAt === attempt.startedAt)) {
        starts.push({ wiki, awakeMin: Math.round((mac.now() - wakes.findLast(([at]) => at <= mac.now())![0]) / MIN) });
      }
      return record(wiki, attempt, result);
    };
    startStatusSweepLoop({} as never, { deps: d, timers: mac.loopTimers });
    await mac.runUntil(until);
    return { starts, landed: wikis.filter((w) => states.get(w)?.lastSuccessAt !== undefined) };
  }
  const short = (n: number): [number, number][] => Array.from({ length: n }, (_, i) => [FIVE + i * 16 * MIN, 3 * MIN]);

  test("a day of 3-minute wakes: one start per wiki, and every wiki gets its turn", async () => {
    const { starts } = await dayOf(short(70), 200 * S, ["a", "b", "c"]);
    expect(starts.map((s) => s.wiki)).toEqual(["a", "b", "c"]);
  });

  test("after a morning of them, one long wake gives every wiki its sweep the same day", async () => {
    const { starts, landed } = await dayOf([...short(20), [FIVE + 6 * HOUR, 40 * MIN]], 200 * S, ["a", "b"]);
    expect(landed).toEqual(["a", "b"]);
    expect(starts.map((s) => s.wiki)).toEqual(["a", "b", "a", "b"]);
  });

  test.each([
    // The child's timeout and a tick both came due in the sleep; the tick fires first, and is skipped.
    ["a tick skipped because the slept run is still in flight", FIVE + 25 * MIN, 10],
    // The run ended in a wake at 18; the tick at 28 finds the wiki too close to its last start.
    ["a tick with no wiki due", FIVE + 27 * MIN, 11],
  ])("the count of minutes awake starts at the first tick after the sleep: %s", async (_name, wake, awakeMin) => {
    const between: [number, number][] = awakeMin === 11 ? [[FIVE + 18 * MIN, MIN]] : [];
    const { starts } = await dayOf([[FIVE, 3 * MIN], ...between, [wake, 40 * MIN]], 200 * S, ["w"]);
    expect(starts.map((s) => s.awakeMin)).toEqual([2, awakeMin]);
  });

  test("a sleep during the longer wait gives it up: the next wiki gets the short wake", async () => {
    // The first tick comes two minutes after the start: two of the four minutes are left.
    const wake = FIVE + 2 * HOUR;
    const before = { wiki: "a", attempts: [{ startedAt: FIVE, finishedAt: FIVE + MIN, outcome: "failed" as const, slept: true as const, pages: 1 }] };
    const { starts } = await dayOf([[FIVE + HOUR, 3 * MIN], [wake, 3.5 * MIN]], 30 * S, ["a", "b"], [before]);
    expect(starts).toEqual([{ wiki: "b", awakeMin: 2 }]);
  });

  test("the wait doubles up to 32 minutes, and only its last two minutes hold a tick", async () => {
    let at = FIVE;
    const wakes = [3, 11, 11, 21, 33, 33].map((len): [number, number] => {
      const wake: [number, number] = [at, len * MIN];
      at += (len + 40) * MIN;
      return wake;
    });
    // A tick comes at the wake and every ten minutes: 4 and 8 minutes start at 10, 16 at 20, 32 at 30 plus a wait.
    const { starts } = await dayOf(wakes, 200 * S, ["w"]);
    expect(starts.map((s) => s.awakeMin)).toEqual([2, 10, 10, 20, 32, 32]);
  });
});
