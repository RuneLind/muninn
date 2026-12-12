/**
 * The run-spacing table (`spacing.ts`), one case per row: a fake clock, fake
 * process probes and in-memory states. The behaviour through a real run, with
 * real processes, is in `run.test.ts` («a child an earlier boot left running»).
 */

import { describe, expect, test } from "bun:test";
import { pidAlive } from "./run.ts";
import {
  decideStatusSweepStart,
  elapsedSince,
  STATUS_SWEEP_RUN_GAP_MS,
  type StatusSweepDecision,
  type StatusSweepRequest,
  type StatusSweepWorld,
} from "./spacing.ts";
import type { StatusSweepAttempt, StatusSweepState } from "./state.ts";

// 2027-01-15 09:00 Europe/Oslo: past the default hour 5.
const NOW = 1_800_000_000_000;
const MIN = 60_000;
const SELF = { pid: 100, boot: "this boot" };
const EARLIER = { pid: 100, boot: "an earlier boot" };
const OTHER = { pid: 200, boot: "theirs" };
const DEAD = { pid: 300, boot: "gone" };
const LIVE_GROUP = 7001;
const GONE_GROUP = 7002;

const unfinished = (startedAt: number, extra: Partial<StatusSweepAttempt> = {}): StatusSweepAttempt => ({ startedAt, outcome: "aborted", pages: 2, ...extra });
const ended = (startedAt: number, finishedAt: number): StatusSweepAttempt => ({ startedAt, finishedAt, outcome: "success", pages: 2 });

function world(over: Partial<StatusSweepWorld> & { kode?: StatusSweepAttempt[]; mimir?: StatusSweepAttempt[] } = {}): StatusSweepWorld {
  const state = (wiki: string, attempts: StatusSweepAttempt[] | undefined): StatusSweepState | null => (attempts ? { wiki, attempts } : null);
  return {
    now: NOW,
    self: SELF,
    flight: null,
    states: [
      { wiki: "mimir", state: state("mimir", over.mimir) },
      { wiki: "kode", state: state("kode", over.kode) },
    ],
    lastChildEndedAt: null,
    hour: 5,
    groupAlive: (pgid) => pgid === LIVE_GROUP,
    pidAlive: (pid) => pid === SELF.pid || pid === OTHER.pid,
    seen: new Map(),
    ...over,
  };
}

const tick: StatusSweepRequest = { kind: "tick", wiki: "mimir" };
const runNowX: StatusSweepRequest = { kind: "run-now", wiki: "mimir", force: false };
const runNowY: StatusSweepRequest = { kind: "run-now", wiki: "kode", force: false };
const spawn: StatusSweepRequest = { kind: "spawn", wiki: "mimir" };
const ALL = [tick, runNowX, runNowY, spawn];

/** The decision without the leftover detail, for compact rows. */
function brief(d: StatusSweepDecision): unknown {
  if (d.verdict !== "start") return d;
  return { verdict: "start", kill: d.kill.map((l) => `${l.wiki}:${l.situation}`), end: d.end.map((l) => `${l.wiki}:${l.situation}`), waitMs: d.waitMs };
}

const start = (waitMs: number, kill: string[] = [], end: string[] = []) => ({ verdict: "start", kill, end, waitMs });
const busyElsewhere = (wiki: string, startedAt: number) => ({ verdict: "busy", running: { wiki, startedAt }, owner: "another process" });

describe("the run-spacing table", () => {
  const rows: [string, StatusSweepRequest[], () => StatusSweepWorld, unknown][] = [
    // 1: this boot's flight for X (matched case-insensitively).
    ["1 FLIGHT, W = X: join", [tick, runNowX], () => world({ flight: { wiki: "MIMIR", startedAt: NOW - MIN } }), { verdict: "join" }],
    // 2: this boot's flight for another wiki.
    ["2 FLIGHT, W ≠ X: busy", [runNowY, { kind: "tick", wiki: "kode" }], () => world({ flight: { wiki: "mimir", startedAt: NOW - MIN } }), { verdict: "busy", running: { wiki: "mimir", startedAt: NOW - MIN }, owner: "this boot" }],
    // 3: another live process's child, its group alive: busy for every request, the spawn check too, and never killed.
    ["3 OTHER, group alive: busy", ALL, () => world({ kode: [unfinished(NOW - MIN, { owner: OTHER, pgid: LIVE_GROUP })] }), busyElsewhere("kode", NOW - MIN)],
    ["3 UNOWNED, group alive: busy", ALL, () => world({ kode: [unfinished(NOW - MIN, { pgid: LIVE_GROUP })] }), busyElsewhere("kode", NOW - MIN)],
    // 3: a pid of another user (EPERM) reads as alive: see the probe test below.
    // 4: another live process's record whose group is gone: still theirs to end.
    ["4 OTHER, group gone: busy", ALL, () => world({ kode: [unfinished(NOW - MIN, { owner: OTHER, pgid: GONE_GROUP })] }), busyElsewhere("kode", NOW - MIN)],
    // 5: Run now's cooldown.
    ["5 Run now X, X started 4 min ago: 429", [runNowX], () => world({ mimir: [ended(NOW - 4 * MIN, NOW - 3 * MIN)] }), { verdict: "cooldown", lastStartedAt: NOW - 4 * MIN, retryAfterMs: 6 * MIN }],
    ["5 Run now X, X started in the future: 429 for at most 10 min", [runNowX], () => world({ mimir: [ended(NOW + 60 * MIN, NOW + 61 * MIN)] }), { verdict: "cooldown", lastStartedAt: NOW + 60 * MIN, retryAfterMs: 10 * MIN }],
    ["5 Run now Y is not held by X's start", [runNowY], () => world({ mimir: [ended(NOW - 4 * MIN, NOW - 3 * MIN)] }), start(0)],
    ["5 force skips the cooldown", [{ kind: "run-now", wiki: "mimir", force: true }], () => world({ mimir: [ended(NOW - 4 * MIN, NOW - 3 * MIN)] }), start(0)],
    // 6: the loop's due rule.
    ["6 tick X, X started 20 min ago: not due", [tick], () => world({ mimir: [ended(NOW - 20 * MIN, NOW - 19 * MIN)] }), { verdict: "not-due", why: "a run started in the last 30 min" }],
    // 7: a child this process left (an earlier boot), or one of a process now gone: kill, then the whole gap.
    ["7 ORPHAN, group alive: kill", [tick, runNowX, spawn], () => world({ kode: [unfinished(NOW - 5 * MIN, { owner: EARLIER, pgid: LIVE_GROUP })] }), start(STATUS_SWEEP_RUN_GAP_MS, ["kode:orphan"])],
    ["7 this boot's record no flight holds: an orphan", [spawn], () => world({ kode: [unfinished(NOW - 5 * MIN, { owner: SELF, pgid: LIVE_GROUP })] }), start(STATUS_SWEEP_RUN_GAP_MS, ["kode:orphan"])],
    ["7 DEAD, group alive: kill", [spawn], () => world({ kode: [unfinished(NOW - 5 * MIN, { owner: DEAD, pgid: LIVE_GROUP })] }), start(STATUS_SWEEP_RUN_GAP_MS, ["kode:dead"])],
    // 8: one whose group is gone (exited, reaped, a zombie's EPERM) or never recorded: end it now, the whole gap.
    ["8 ORPHAN, group gone: end now, wait 60 s", [tick, runNowX, spawn], () => world({ kode: [unfinished(NOW - 3 * MIN, { owner: EARLIER, pgid: GONE_GROUP })] }), start(STATUS_SWEEP_RUN_GAP_MS, [], ["kode:orphan"])],
    ["8 ORPHAN, no pgid recorded", [spawn], () => world({ kode: [unfinished(NOW - 3 * MIN, { owner: EARLIER })] }), start(STATUS_SWEEP_RUN_GAP_MS, [], ["kode:orphan"])],
    ["8 DEAD, group gone", [spawn], () => world({ kode: [unfinished(NOW - 3 * MIN, { owner: DEAD, pgid: GONE_GROUP })] }), start(STATUS_SWEEP_RUN_GAP_MS, [], ["kode:dead"])],
    ["8 UNOWNED, group gone", [spawn], () => world({ kode: [unfinished(NOW - 3 * MIN, { pgid: GONE_GROUP })] }), start(STATUS_SWEEP_RUN_GAP_MS, [], ["kode:unowned"])],
    // 9-11: nothing left; the gap from the newest end of any wiki.
    ["9 none, no end at all: start now", ALL, () => world(), start(0)],
    ["9 none, the newest end a minute ago: start now", [spawn], () => world({ kode: [ended(NOW - 3 * MIN, NOW - MIN)] }), start(0)],
    ["10 none, another wiki ended 15 s ago: wait 45 s", [spawn, runNowX], () => world({ kode: [ended(NOW - 2 * MIN, NOW - 15_000)] }), start(45_000)],
    ["10 none, this boot's last child ended 20 s ago (no row stored)", [spawn], () => world({ lastChildEndedAt: NOW - 20_000 }), start(40_000)],
    ["11 none, an end in the future: wait the gap, no longer", [spawn], () => world({ kode: [ended(NOW + 50 * MIN, NOW + 55 * MIN)] }), start(STATUS_SWEEP_RUN_GAP_MS)],
    // The trust window, either side of now: an attempt outside it is no leftover.
    ["untrusted: an orphan started 25 min ago is left alone", [spawn], () => world({ kode: [unfinished(NOW - 25 * MIN, { owner: EARLIER, pgid: LIVE_GROUP })] }), start(0)],
    ["untrusted: an orphan started 25 min in the future is left alone", [spawn], () => world({ kode: [unfinished(NOW + 25 * MIN, { owner: EARLIER, pgid: LIVE_GROUP })] }), start(0)],
    ["an unfinished row whose start has an ending row is no leftover", [spawn], () => world({ kode: [ended(NOW - 5 * MIN, NOW - 2 * MIN), unfinished(NOW - 5 * MIN, { owner: EARLIER, pgid: LIVE_GROUP })] }), start(0)],
    ["the spawn check is the flight's own: it does not join", [spawn], () => world({ flight: { wiki: "mimir", startedAt: NOW } }), start(0)],
  ];

  for (const [name, requests, make, want] of rows) {
    test(name, () => {
      for (const request of requests) expect({ request: request.kind + ":" + request.wiki, got: brief(decideStatusSweepStart(request, make())) }).toEqual({ request: request.kind + ":" + request.wiki, got: want });
    });
  }

  test("11 an end in the future counts from when it was first seen", () => {
    const w = world({ kode: [ended(NOW + 50 * MIN, NOW + 55 * MIN)] });
    expect(brief(decideStatusSweepStart(spawn, w))).toEqual(start(60_000));
    expect(brief(decideStatusSweepStart(spawn, { ...w, now: NOW + 20_000 }))).toEqual(start(40_000));
    expect(brief(decideStatusSweepStart(spawn, { ...w, now: NOW + 61_000 }))).toEqual(start(0));
  });

  test("5 a start in the future holds Run now 10 min from when it was first seen, then 202", () => {
    const w = world({ mimir: [ended(NOW + 60 * MIN, NOW + 61 * MIN)] });
    expect(decideStatusSweepStart(runNowX, w)).toMatchObject({ verdict: "cooldown", retryAfterMs: 10 * MIN });
    expect(decideStatusSweepStart(runNowX, { ...w, now: NOW + 4 * MIN })).toMatchObject({ verdict: "cooldown", retryAfterMs: 6 * MIN });
    expect(decideStatusSweepStart(runNowX, { ...w, now: NOW + 11 * MIN }).verdict).toBe("start");
  });

  test("3 a kill never reaches another process's child, whatever else is left", () => {
    const d = decideStatusSweepStart(spawn, world({
      kode: [unfinished(NOW - MIN, { owner: OTHER, pgid: LIVE_GROUP })],
      mimir: [unfinished(NOW - 2 * MIN, { owner: EARLIER, pgid: LIVE_GROUP })],
    }));
    expect(d.verdict).toBe("busy");
  });
});

describe("the probes and the clock", () => {
  test("pidAlive: a pid of another user (EPERM) is alive; no such pid is not", () => {
    expect(pidAlive(1)).toBe(true); // launchd / init: EPERM for a user process
    expect(pidAlive(process.pid)).toBe(true);
    const proc = Bun.spawnSync(["true"]);
    expect(proc.exitCode).toBe(0);
    expect(pidAlive(proc.pid)).toBe(false);
  });

  test("elapsedSince: never negative, a future time counts from its first sighting", () => {
    const seen = new Map<number, number>();
    expect(elapsedSince(NOW - 5_000, NOW, seen)).toBe(5_000);
    expect(elapsedSince(NOW + HOUR_MS, NOW, seen)).toBe(0);
    expect(elapsedSince(NOW + HOUR_MS, NOW + 7_000, seen)).toBe(7_000);
    expect(elapsedSince(NOW + HOUR_MS, NOW + HOUR_MS + 1_000, seen)).toBe(HOUR_MS + 1_000);
  });
});

const HOUR_MS = 60 * MIN;
