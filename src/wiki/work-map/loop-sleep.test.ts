/**
 * The work map's nights on a laptop that sleeps (`src/test/sleepy-mac.ts`): the real loop, run and
 * due rule on a virtual clock. A run is not started in a short wake, and one the sleep killed does
 * not use up the day's two tries; a call that hung on an awake machine still does.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { ModelTimeoutError } from "../../ai/connectors/openai-compat-errors.ts";
import { SleepyMac } from "../../test/sleepy-mac.ts";
import { watchAwake } from "../../utils/slept.ts";
import type { WikiIndex } from "../store.ts";
import { startWorkMapLoop, stopWorkMapLoop, workMapDue, type WorkMapLoopDeps } from "./loop.ts";
import { __resetWorkMapRunsForTest, startWorkMapRun, WORK_MAP_TIMEOUT_MS, type WorkMapRunDeps } from "./run.ts";
import type { WorkMapState, WorkMapStateStore } from "./state.ts";

const S = 1_000;
const MIN = 60 * S;
const HOUR = 60 * MIN;
/** 05:00 Europe/Oslo, the day's hour. */
const FIVE = Date.parse("2026-10-20T03:00:00Z");

afterEach(async () => {
  await stopWorkMapLoop(10);
  __resetWorkMapRunsForTest();
});

const ANSWER = JSON.stringify({
  summary: "s",
  needsYou: [],
  themes: [],
  efforts: [{ id: "alpha", name: "Alpha", oneLine: "", state: "active", pages: [{ id: "p1", role: "plan" }], why: "", confidence: 0.9, next: "", related: [] }],
  loose: [],
});

/** The runs a day of one wake pattern gives: the real loop over `wikis`, each call needing `needMs`
 *  awake. `wakes` are [start, length] in ms; asleep between them and after the last. */
async function dayOf(wakes: [number, number][], needMs: number, wikis = ["w"], setup?: (deps: WorkMapLoopDeps) => void) {
  const until = FIVE + 19 * HOUR;
  const ends = wakes.map(([at, len]) => at + len);
  const mac = new SleepyMac(
    wakes[0]![0],
    ends.map((end, i) => [end, wakes[i + 1]?.[0] ?? until] as [number, number]),
  );
  const states = new Map<string, WorkMapState>();
  /** Each start, with how long the machine had been awake, in minutes. */
  const starts: { wiki: string; at: number; awakeMin: number }[] = [];
  const base = runDeps(mac, () => needMs);
  const deps: WorkMapRunDeps = {
    ...base,
    config: { ...base.config, workMapWikis: wikis },
    registry: () => wikis.map((name) => ({ name, root: `/w/${name}`, source: "extra" }) as never),
    model: async (call) => {
      const wake = wakes.findLast(([at]) => at <= mac.now())![0];
      starts.push({ wiki: call.wiki, at: mac.now(), awakeMin: Math.round((mac.now() - wake) / MIN) });
      return base.model(call);
    },
    state: {
      read: async (w) => states.get(w) ?? null,
      record: async (w, a) => {
        const prev = states.get(w) ?? { wiki: w, attempts: [] };
        const next = { ...prev, ...(a.outcome === "ok" ? { lastSuccessAt: a.at } : {}), attempts: [a, ...prev.attempts] };
        states.set(w, next);
        return next;
      },
    },
  };
  const loop: WorkMapLoopDeps = {
    ...loopOn(mac, base),
    readState: (w) => deps.state.read(w),
    run: (w, signal) => startWorkMapRun(w, deps, signal).promise,
    registry: deps.registry,
  };
  setup?.(loop);
  startWorkMapLoop({ ...config, workMapWikis: wikis }, { deps: loop });
  await mac.runUntil(until);
  return { starts, landed: wikis.filter((w) => states.get(w)?.lastSuccessAt !== undefined) };
}
/** `n` wakes of `len`, one every `every`, from 05:00. */
const wakesOf = (n: number, len: number, every: number): [number, number][] => Array.from({ length: n }, (_, i) => [FIVE + i * every, len]);

function memStore(): WorkMapStateStore & { state: WorkMapState } {
  const store = {
    state: { wiki: "w", attempts: [] } as WorkMapState,
    read: async () => store.state,
    record: async (_w: string, a: WorkMapState["attempts"][number]) =>
      (store.state = { ...store.state, ...(a.outcome === "ok" ? { lastSuccessAt: a.at } : {}), attempts: [a, ...store.state.attempts] }),
  };
  return store;
}

/** The real run over a stub model that needs `needMs` awake. */
function runDeps(mac: SleepyMac, needMs: () => number, starts: number[] = []): WorkMapRunDeps & { state: ReturnType<typeof memStore> } {
  const index = () =>
    ({
      pages: [{ relPath: "plans/a.mdx", title: "A", type: "plan", workedMs: mac.now() - HOUR, aliases: [] }],
      outgoing: new Map(),
      resolve: () => undefined,
      work: { asOfMs: mac.now(), sinceMs: mac.now() - 8 * 24 * HOUR, threads: [] },
      workedCoverage: { matched: 1, total: 1, returned: 1, asOfMs: mac.now() },
      gitTouches: new Map(),
      gitMetadataFilter: { degraded: false },
    }) as unknown as WikiIndex;
  return {
    config: { workMapWikis: ["w"], workMapModel: "m", schedulerEnabled: true, profile: "default" },
    now: mac.now,
    clocks: mac.clocks,
    registry: () => [{ name: "w", root: "/w/w", source: "extra" } as never],
    isReadonly: () => false,
    isReadonlyRoot: () => false,
    inputs: {
      urlConfigured: true,
      ledger: async () => ({ ok: true, memo: {} as never }),
      sessions: async () => ({ memo: { asOfMs: mac.now() } as never, timedOut: false }),
      rebuildIndex: async () => index(),
    },
    readText: async () => null,
    model: async () => {
      starts.push(mac.now());
      if ((await mac.call(needMs(), WORK_MAP_TIMEOUT_MS)) === "timed out") throw new ModelTimeoutError(WORK_MAP_TIMEOUT_MS, "Claude");
      return { text: ANSWER };
    },
    write: async () => ({ outcome: "written" }),
    writeEfforts: async () => ({ outcome: "noop" }),
    state: memStore(),
  };
}

function loopOn(mac: SleepyMac, deps: ReturnType<typeof runDeps>): WorkMapLoopDeps {
  return {
    now: mac.now,
    setTimer: mac.setTimer,
    clearTimer: mac.clearTimer,
    awakeFor: watchAwake(mac.clocks),
    readText: async () => null,
    readState: () => deps.state.read("w"),
    run: (wiki, signal) => startWorkMapRun(wiki, deps, signal).promise,
    registry: deps.registry,
    isReadonly: () => false,
    isReadonlyRoot: () => false,
  };
}
const config = { schedulerEnabled: true, workMapWikis: ["w"], workMapHour: 5, profile: "default" as const };

describe("a run the machine slept through", () => {
  /** One run by hand at `at`, the machine asleep on `sleeps`. */
  async function oneRun(at: number, needMs: number, sleeps: [number, number][], state = memStore()) {
    const mac = new SleepyMac(at, sleeps);
    const deps = { ...runDeps(mac, () => needMs), state };
    const done = startWorkMapRun("w", deps).promise;
    await mac.runUntil(at + 3 * HOUR);
    return { res: await done, state };
  }

  test("two runs killed by sleep leave the day's tries unused", async () => {
    const first = await oneRun(FIVE + 5 * MIN, 90 * S, [[FIVE + 5 * MIN + 3 * S, FIVE + 25 * MIN]]);
    expect(first.res.outcome).toBe("failed");
    const { state } = await oneRun(FIVE + 40 * MIN, 90 * S, [[FIVE + 40 * MIN + 45 * S, FIVE + 70 * MIN]], first.state);
    expect(state.state.attempts.map((a) => a.outcome)).toEqual(["failed", "failed"]);
    expect(workMapDue(state.state, FIVE + 2 * HOUR, 5)).toEqual({ due: true, why: "due" });
    expect(state.state.attempts.map((a) => a.slept)).toEqual([true, true]);
    expect(state.state.attempts[0]!.error).toBe("the model call failed: Claude timed out after 300000ms (the machine slept: awake 45 s of the 300 s limit)");
  });

  test("two calls that hung on an awake machine still close the day; one 6 s nap excuses neither", async () => {
    const first = await oneRun(FIVE + 5 * MIN, Infinity, []);
    expect(workMapDue(first.state.state, FIVE + 30 * MIN, 5).due).toBe(true);
    const nap: [number, number] = [FIVE + 41 * MIN, FIVE + 41 * MIN + 6 * S];
    const { state } = await oneRun(FIVE + 40 * MIN, Infinity, [nap], first.state);
    expect(state.state.attempts.map((a) => [a.outcome, a.slept, a.error])).toEqual([
      ["failed", undefined, "the model call failed: Claude timed out after 300000ms"],
      ["failed", undefined, "the model call failed: Claude timed out after 300000ms"],
    ]);
    expect(workMapDue(state.state, FIVE + 2 * HOUR, 5).due).toBe(false);
  });

  test("a failure that is no timeout counts, however long the machine slept", async () => {
    // The call's own error, thrown at the wake.
    const mac = new SleepyMac(FIVE, [[FIVE + S, FIVE + HOUR]]);
    const deps = runDeps(mac, () => 0);
    deps.model = async () => {
      await mac.delay(2 * S);
      throw new Error("HTTP 500");
    };
    const done = startWorkMapRun("w", deps).promise;
    await mac.runUntil(FIVE + 2 * HOUR);
    await done;
    expect(deps.state.state.attempts[0]!.outcome).toBe("failed");
    expect(deps.state.state.attempts[0]!.slept).toBeUndefined();
  });
});

describe("the loop starts no run in a short wake", () => {
  test("a night of wakes of 2–60 s starts nothing and records nothing; two minutes into the real wake it runs", async () => {
    // Awake until 05:01, then a short wake every 16 min, then awake for good at 08:00.
    const wakes = [2, 45, 10, 60, 5, 30, 3, 50, 20, 8];
    const sleeps: [number, number][] = [];
    let from = FIVE + MIN;
    for (const w of wakes) {
      const wake = from + 16 * MIN;
      sleeps.push([from, wake]);
      from = wake + w * S;
    }
    const real = FIVE + 3 * HOUR;
    sleeps.push([from, real]);
    const mac = new SleepyMac(FIVE - 5 * S, sleeps);
    const starts: number[] = [];
    const deps = runDeps(mac, () => 90 * S, starts);
    // The decision triage's nightly pass starts from the same tick.
    const triaged: number[] = [];
    const triage = {
      wikis: async () => ["w"],
      beforeCheck: async () => {},
      readState: async () => (triaged.length ? { wiki: "w", lastSuccessAt: triaged[0]!, attempts: [] } : null),
      run: async () => void triaged.push(mac.now()),
      recordFailed: async () => {},
    } as unknown as WorkMapLoopDeps["triage"];
    startWorkMapLoop(config, { deps: { ...loopOn(mac, deps), triage } });
    await mac.runUntil(real);
    expect(starts).toEqual([]);
    expect(triaged).toEqual([]);
    expect(deps.state.state.attempts).toEqual([]);
    await mac.runUntil(real + 10 * MIN);
    expect(starts).toHaveLength(1);
    expect(triaged).toEqual([starts[0]!]);
    expect(starts[0]! - real).toBeGreaterThanOrEqual(119 * S);
    expect(starts[0]! - real).toBeLessThanOrEqual(3 * MIN);
    expect(deps.state.state.lastSuccessAt).toBe(starts[0]);
  });

  test("a sleep during one wiki's run holds the next wiki until the machine has been awake again", async () => {
    const mac = new SleepyMac(FIVE, [[FIVE + 3 * MIN, FIVE + HOUR]]);
    const deps = runDeps(mac, () => 0);
    const runs: [string, number][] = [];
    const two = { ...loopOn(mac, deps), registry: () => ["a", "b"].map((name) => ({ name, root: `/w/${name}`, source: "extra" }) as never) };
    two.readState = async (w) => (runs.some(([x]) => x === w) ? { wiki: w, lastSuccessAt: FIVE, attempts: [] } : null);
    two.run = async (w) => {
      runs.push([w, mac.now()]);
      await mac.delay(2 * MIN);
      return { outcome: "ok", map: {} as never, written: true };
    };
    startWorkMapLoop({ ...config, workMapWikis: ["a", "b"] }, { deps: two });
    await mac.runUntil(FIVE + 2 * HOUR);
    expect(runs.map(([w]) => w)).toEqual(["a", "b"]);
    expect(runs[0]![1]).toBe(FIVE + 2 * MIN);
    expect(runs[1]![1] - (FIVE + HOUR)).toBeGreaterThanOrEqual(119 * S);
  });
});

describe("after a run the machine slept through, the next needs a longer wake", () => {
  test("a day of 3-minute wakes: one start per wiki, and every wiki gets its turn", async () => {
    const { starts } = await dayOf(wakesOf(70, 3 * MIN, 16 * MIN), 150 * S, ["a", "b", "c"]);
    expect(starts.map((s) => s.wiki)).toEqual(["a", "b", "c"]);
  });

  test("after a morning of them, one long wake gives every wiki its map the same day", async () => {
    const short = wakesOf(20, 3 * MIN, 16 * MIN);
    const { starts, landed } = await dayOf([...short, [FIVE + 6 * HOUR, 30 * MIN]], 150 * S, ["a", "b"]);
    expect(landed).toEqual(["a", "b"]);
    expect(starts.map((s) => [s.wiki, s.awakeMin])).toEqual([["a", 2], ["b", 2], ["a", 4], ["b", 7]]);
  });

  test("the wait doubles after each: 2, 4, 8, 16 and then 32 minutes, never more", async () => {
    let at = FIVE;
    const wakes = [3, 5, 9, 17, 33, 33].map((len): [number, number] => {
      const wake: [number, number] = [at, len * MIN];
      at += (len + 16) * MIN;
      return wake;
    });
    const { starts } = await dayOf(wakes, 150 * S);
    expect(starts.map((s) => s.awakeMin)).toEqual([2, 4, 8, 16, 32, 32]);
  });

  test("the run after a slept one starts in the next wake, not at the next hourly check", async () => {
    // The first tick after the wake sees it, two minutes before a run may start.
    const { starts } = await dayOf([[FIVE, 3 * MIN], [FIVE + 20 * MIN, 3 * HOUR]], 150 * S);
    expect(starts.map((s) => s.at - FIVE)).toEqual([2 * MIN, 24 * MIN]);
  });

  const at = (min: number) => FIVE + min * MIN;
  const slept = (min: number) => ({ at: at(min), outcome: "failed" as const, slept: true as const });
  test.each([
    ["refusals after them and between them do not end the count", [{ at: at(9), outcome: "refused" as const }, slept(3), { at: at(2), outcome: "refused" as const }, slept(1)], 8],
    ["a run that ended another way does", [slept(3), { at: at(2), outcome: "failed" as const }, slept(1), slept(0)], 4],
    ["yesterday's do not count", [slept(-20), slept(-30)], 2],
  ])("which runs count: %s", async (_name, attempts, awakeMin) => {
    const { starts } = await dayOf([[FIVE + HOUR, HOUR]], 0, ["w"], (loop) => {
      loop.readState = async () => ({ wiki: "w", attempts });
    });
    expect(starts[0]!.awakeMin).toBe(awakeMin);
  });

  test("a refusal at the end of the longer wait is retried five minutes later, as after any wake", async () => {
    const asked: number[] = [];
    const wake = FIVE + HOUR;
    await dayOf([[at(-10), 3 * MIN], [wake, 30 * MIN]], 0, ["w"], (loop) => {
      loop.readState = async () => ({ wiki: "w", attempts: [slept(2)] });
      loop.run = async () => (asked.push((loop.now() - wake) / MIN), { outcome: "refused", reason: "not warm" });
    });
    expect(asked).toEqual([4, 9, 14, 19]);
  });

  test("the check at the end of the longer wait spends no wake retry and moves none", async () => {
    // The tailnet comes up 15 minutes after the wake. `a` waits four minutes, `b` two.
    const wake = FIVE + HOUR;
    const asked: Record<string, number[]> = { a: [], b: [] };
    const done = new Set<string>();
    await dayOf([[at(-10), 3 * MIN], [wake, 100 * MIN]], 0, ["a", "b"], (loop) => {
      loop.readState = async (w) => ({ wiki: w, attempts: w === "a" ? [slept(2)] : [], ...(done.has(w) ? { lastSuccessAt: wake } : {}) });
      loop.run = async (w) => {
        const min = (loop.now() - wake) / MIN;
        asked[w]!.push(min);
        if (min < 15) return { outcome: "refused", reason: "not warm" };
        done.add(w);
        return { outcome: "ok", map: {} as never, written: true };
      };
    });
    // Every five minutes from the first refusal, plus once at four minutes, where `a`'s wait ends.
    expect(asked).toEqual({ a: [4, 7, 12, 17], b: [2, 4, 7, 12, 17] });
  });

  test("a wiki waiting for its longer wake changes no other wiki's retries or hourly check", async () => {
    const wake = FIVE + HOUR;
    const sleptRuns: Record<string, number> = { three: 3, four: 4 };
    const asked: [string, number][] = [];
    await dayOf([[at(-10), 3 * MIN], [wake, 90 * MIN]], 0, ["refused", "three", "four"], (loop) => {
      loop.readState = async (w) => {
        const done = asked.some(([x]) => x === w) && w !== "refused";
        return { wiki: w, attempts: Array.from({ length: sleptRuns[w] ?? 0 }, (_, i) => slept(9 - i)), ...(done ? { lastSuccessAt: wake } : {}) };
      };
      loop.run = async (w) => {
        asked.push([w, (loop.now() - wake) / MIN]);
        return w === "refused" ? { outcome: "refused", reason: "not warm" } : { outcome: "ok", map: {} as never, written: true };
      };
    });
    // The refused one: in the wake, three retries, then an hour after the last of them. At 16 and 32
    // it is asked beside the wikis whose wait ends there.
    expect(asked.filter(([w]) => w === "refused").map(([, min]) => min)).toEqual([2, 7, 12, 16, 17, 32, 77]);
    expect(asked.filter(([w]) => w !== "refused")).toEqual([["three", 16], ["four", 32]]);
  });
});
