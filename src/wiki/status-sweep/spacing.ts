/**
 * Run spacing: when may a status run's child start? One rule, one function
 * (`decideStatusSweepStart`), for the loop's tick, Run now, and the run's own
 * check just before it spawns its child (mimir plan `muninn-wiki-status-loop`,
 * PR 1, class check).
 *
 * The goal: (a) at most one sweep child alive per machine-HOME; (b) at least
 * `STATUS_SWEEP_RUN_GAP_MS` between one child's end and the next child's start
 * (GitHub's search window); (c) never kill a child another live process owns;
 * (d) bounded work after a `bun --watch` restart, which re-boots in place (same
 * pid, module state lost, the child orphaned); (e) a clock jump never holds a
 * request for longer than the rule's own interval.
 *
 * The inputs. Every start record carries `owner: {pid, boot}`, `boot` a random
 * id per load of this module. An unfinished attempt (no `finishedAt`, and no
 * ending row with its `startedAt`) is trusted when it started within
 * `STATUS_SWEEP_ORPHAN_TRUST_MS` (20 min) of now, either side; an untrusted one
 * is only an aborted start to the due rule. A trusted one is, in this order:
 *
 *  - FLIGHT: this boot's run in memory (the record of `owner.boot` = this boot
 *    with the flight's `startedAt` is the flight's own).
 *  - ORPHAN: `owner.pid` = this pid and any other record (an earlier boot, or
 *    this boot's record no flight holds).
 *  - OTHER: `owner.pid` another pid that is alive (`kill(pid, 0)` succeeds, or
 *    fails EPERM: a pid of another user is alive and its owner unknown).
 *  - DEAD: `owner.pid` another pid that is gone (ESRCH).
 *  - UNOWNED: no `owner` (written before owners were recorded).
 *  Each with its group: alive when `kill(-pgid, 0)` succeeds; gone when it
 *  fails (ESRCH, or EPERM: a zombie leader no one reaps) or no `pgid` was
 *  recorded.
 *
 * The newest end (`finishedAt` of any listed wiki, and this boot's last child
 * end) is RECENT under 60 s ago, OLD, or FUTURE (the clock moved back). Every
 * interval (the gap, the loop's 30-min spacing, Run now's 10-min cooldown)
 * reads a timestamp in the future as "now" at the moment it is first seen
 * (`elapsedSince`), so it holds at most the interval from then.
 *
 * The table. X is the request's wiki, W the wiki of the run in flight.
 *
 * | # | Unfinished                       | Newest end | Request                       | Outcome                                          | Recorded |
 * |---|----------------------------------|------------|-------------------------------|--------------------------------------------------|----------|
 * | 1 | FLIGHT, W = X                    | any        | tick X / Run now X            | join: the tick awaits it, Run now 202 `joined`  | nothing |
 * | 2 | FLIGHT, W ≠ X                    | any        | tick X / Run now X            | busy: the tick ends, Run now 409 `running`      | nothing |
 * | 3 | OTHER or UNOWNED, group alive    | any        | tick / Run now / spawn        | busy (409 `running`; the spawn check is refused), never killed | nothing |
 * | 4 | OTHER, group gone                | any        | any                           | as 3: its owner may still write its end         | nothing |
 * | 5 | none of 2-4                      | any        | Run now X, X started < 10 min (FUTURE: first seen < 10 min), no `force` | 429, `retryAfterMs` in (0, 10 min] | nothing |
 * | 6 | none of 2-4                      | any        | tick X, X not due             | skip X                                           | nothing |
 * | 7 | ORPHAN or DEAD, group alive      | any        | allowed request / spawn       | kill the group (SIGKILL, ≤ 5 s), then as 8       | its ending: `aborted`, `finishedAt` now |
 * | 8 | ORPHAN, DEAD or UNOWNED, group gone | any     | allowed request / spawn       | end it now (first seen gone), wait 60 s, start   | its ending: `aborted`, `finishedAt` now |
 * | 9 | none                             | OLD        | allowed request / spawn       | start now                                        | the start, with `owner` |
 * |10 | none                             | RECENT     | allowed request / spawn       | wait 60 s − elapsed, then start                  | the start, with `owner` |
 * |11 | none                             | FUTURE     | allowed request / spawn       | wait 60 s from first seen, then start            | the start, with `owner` |
 *
 * "Allowed request" is a tick for a due X, or a Run now past rows 1-6 (it is
 * answered 202 and its run does the rest). The kills, endings and waits of
 * rows 7-11 happen only in the run's spawn check: the route and the tick only
 * decide. The spawn check runs again after every kill and every wait, so a
 * child another process started meanwhile refuses the run (row 3); a run
 * refused there records nothing. A tick for X with a FLIGHT for X joins it
 * (row 1) as the loop always did. Every wait is clamped to [0, 60 s].
 */

import { workMapAwakeNeededMs, workMapDue } from "../work-map/loop.ts";
import type { WorkMapState } from "../work-map/state.ts";
import { sweepSucceeded, type StatusSweepAttempt, type StatusSweepState } from "./state.ts";

/** One run's wall clock. Measured 2026-12-12, read-only over every open plan:
 *  mimir 72 pages in 98 s, melosys-kode-wiki 53 in 165 s. */
export const STATUS_SWEEP_TIMEOUT_MS = 15 * 60_000;

/** The least time between one child's end and the next child's start, across
 *  wikis: one of GitHub's search windows (a minute), so a run does not start
 *  inside the last run's searches. */
export const STATUS_SWEEP_RUN_GAP_MS = 60_000;

/** How far from its start, either side of now, an unfinished attempt's pid and
 *  pgid are still trusted: the timeout plus a margin. Past it the pid may name
 *  an unrelated process. */
export const STATUS_SWEEP_ORPHAN_TRUST_MS = STATUS_SWEEP_TIMEOUT_MS + 5 * 60_000;

/** The loop starts no wiki this soon after its last start, whatever the outcome. */
export const STATUS_SWEEP_RESTART_SPACING_MS = 30 * 60_000;

/** Run now's cooldown: a POST under this long after the start of the wiki's
 *  last run, whatever its outcome, needs `force=1`. */
export const STATUS_SWEEP_RUN_COOLDOWN_MS = 10 * 60_000;

/** This load of the run modules: a `--watch` restart loads them again. */
export const STATUS_SWEEP_BOOT: string = crypto.randomUUID();

export interface StatusSweepOwner {
  pid: number;
  boot: string;
}

/** When each future timestamp was first seen (the clock had moved back). */
let anchors = new Map<number, number>();

export function __resetStatusSweepSpacingForTest(): void {
  anchors = new Map();
}

/**
 * Time since `t`, never negative. A `t` in the future reads as "now" the first
 * time it is seen, and counts from that moment on, also once the clock has
 * passed it. Kept a day past `t`, longer than any interval here.
 */
export function elapsedSince(t: number, now: number, seen: Map<number, number> = anchors): number {
  for (const key of seen.keys()) if (now - key > 24 * 60 * 60_000) seen.delete(key);
  let anchor = seen.get(t);
  if (anchor === undefined && t > now) seen.set(t, (anchor = now));
  return Math.max(0, now - Math.min(t, anchor ?? t));
}

/** `interval` minus the time since `t`, clamped to [0, interval]. */
function remaining(interval: number, t: number, now: number, seen: Map<number, number>): number {
  return Math.min(interval, Math.max(0, interval - elapsedSince(t, now, seen)));
}

/**
 * Is `state`'s wiki due for the loop? Not within `STATUS_SWEEP_RESTART_SPACING_MS`
 * of the last start (a future start: of first seeing it); otherwise the work
 * map's due rule, with a success or partial run `ok` and a failed or aborted
 * one `failed`: an aborted start spent its GitHub calls as a failure does, so
 * both share the two-a-day cap. A timeout the machine slept through keeps its
 * `slept` mark, which leaves it out of the cap; the spacing holds after it too.
 */
export function statusSweepDue(
  state: StatusSweepState | null,
  nowMs: number,
  hour: number,
  seen: Map<number, number> = anchors,
): { due: boolean; why: string } {
  const lastStart = newestStart(state);
  if (lastStart !== null && remaining(STATUS_SWEEP_RESTART_SPACING_MS, lastStart, nowMs, seen) > 0) {
    return { due: false, why: "a run started in the last 30 min" };
  }
  return workMapDue(asWorkMapState(state), nowMs, hour);
}

/** How long the machine must have been awake for the wiki's next run from the loop: the work map's
 *  rule, so longer after each run in a row it slept through today. */
export function statusSweepAwakeNeededMs(state: StatusSweepState | null, nowMs: number, hour: number): number {
  return workMapAwakeNeededMs(asWorkMapState(state), nowMs, hour);
}

function asWorkMapState(state: StatusSweepState | null): WorkMapState | null {
  return (
    state && {
      wiki: state.wiki,
      ...(state.lastSuccessAt !== undefined ? { lastSuccessAt: state.lastSuccessAt } : {}),
      attempts: state.attempts.map((a) => ({ at: a.startedAt, outcome: sweepSucceeded(a) ? ("ok" as const) : ("failed" as const), ...(a.slept ? { slept: a.slept } : {}) })),
    }
  );
}

function newestStart(state: StatusSweepState | null): number | null {
  const starts = (state?.attempts ?? []).map((a) => a.startedAt);
  return starts.length > 0 ? Math.max(...starts) : null;
}

export type StatusSweepRequest =
  | { kind: "tick"; wiki: string }
  | { kind: "run-now"; wiki: string; force: boolean }
  /** The run itself, just before its child: decides kills, endings and waits. */
  | { kind: "spawn"; wiki: string };

export interface StatusSweepWorld {
  now: number;
  self: StatusSweepOwner;
  /** This boot's run in memory; null for the spawn check (it is that run). */
  flight: { wiki: string; startedAt: number } | null;
  /** Every listed wiki's state, the request's wiki included. */
  states: readonly { wiki: string; state: StatusSweepState | null }[];
  /** When this boot's last child ended; null before the first. */
  lastChildEndedAt: number | null;
  /** `WORK_MAP_HOUR`, for the tick's due rule. */
  hour: number;
  groupAlive: (pgid: number) => boolean;
  pidAlive: (pid: number) => boolean;
  /** First sightings of future timestamps; default the module's. */
  seen?: Map<number, number>;
}

export type StatusSweepSituation = "orphan" | "other" | "dead" | "unowned";

/** A trusted unfinished attempt and what it is. */
export interface StatusSweepLeftover {
  wiki: string;
  attempt: StatusSweepAttempt;
  situation: StatusSweepSituation;
  groupAlive: boolean;
}

export type StatusSweepDecision =
  | { verdict: "join" }
  | { verdict: "busy"; running: { wiki: string; startedAt: number }; owner: "this boot" | "another process" }
  | { verdict: "cooldown"; lastStartedAt: number; retryAfterMs: number }
  | { verdict: "not-due"; why: string }
  | {
      verdict: "start";
      /** Groups to SIGKILL, then end (rows 7). */
      kill: StatusSweepLeftover[];
      /** Attempts to end now, their group gone (row 8). */
      end: StatusSweepLeftover[];
      /** How long to wait before the child starts, in [0, gap] (rows 8-11). */
      waitMs: number;
    };

/** The trusted unfinished attempts of every listed wiki, classified. */
export function statusSweepLeftovers(world: StatusSweepWorld): StatusSweepLeftover[] {
  const out: StatusSweepLeftover[] = [];
  for (const { wiki, state } of world.states) {
    const attempts = state?.attempts ?? [];
    const ended = new Set(attempts.filter((a) => a.finishedAt !== undefined).map((a) => a.startedAt));
    const seenStarts = new Set<number>();
    for (const a of attempts) {
      if (a.finishedAt !== undefined || ended.has(a.startedAt) || seenStarts.has(a.startedAt)) continue;
      seenStarts.add(a.startedAt);
      // Either side of now: a start far in the future is no evidence of a live child either.
      if (Math.abs(world.now - a.startedAt) > STATUS_SWEEP_ORPHAN_TRUST_MS) continue;
      const owner = a.owner;
      if (owner && owner.boot === world.self.boot && world.flight && world.flight.startedAt === a.startedAt) continue;
      const situation: StatusSweepSituation = !owner
        ? "unowned"
        : owner.pid === world.self.pid
          ? "orphan"
          : world.pidAlive(owner.pid)
            ? "other"
            : "dead";
      out.push({ wiki: state?.wiki ?? wiki, attempt: a, situation, groupAlive: a.pgid !== undefined && world.groupAlive(a.pgid) });
    }
  }
  return out;
}

/** Rows 3-4's test: a leftover another live process owns (its pid alive), or
 *  one with no owner whose group is alive. Never killed; the Sources row reads it as live. */
export function leftoverLiveElsewhere(l: StatusSweepLeftover): boolean {
  return l.situation === "other" || (l.situation === "unowned" && l.groupAlive);
}

/** The run-spacing table above, as one decision. */
export function decideStatusSweepStart(request: StatusSweepRequest, world: StatusSweepWorld): StatusSweepDecision {
  const seen = world.seen ?? anchors;
  const now = world.now;
  const sameWiki = (a: string) => a.toLowerCase() === request.wiki.toLowerCase();

  // Rows 1-2: this boot's flight.
  if (request.kind !== "spawn" && world.flight) {
    if (sameWiki(world.flight.wiki)) return { verdict: "join" };
    return { verdict: "busy", running: { ...world.flight }, owner: "this boot" };
  }

  // Rows 3-4: another live process's run, or one whose owner is unknown.
  const leftovers = statusSweepLeftovers(world);
  const theirs = leftovers
    .filter(leftoverLiveElsewhere)
    .sort((a, b) => b.attempt.startedAt - a.attempt.startedAt)[0];
  if (theirs) return { verdict: "busy", running: { wiki: theirs.wiki, startedAt: theirs.attempt.startedAt }, owner: "another process" };

  const mine = world.states.find((s) => sameWiki(s.wiki))?.state ?? null;
  // Row 5: Run now's cooldown.
  if (request.kind === "run-now" && !request.force) {
    const last = newestStart(mine);
    const retryAfterMs = last === null ? 0 : remaining(STATUS_SWEEP_RUN_COOLDOWN_MS, last, now, seen);
    if (last !== null && retryAfterMs > 0) return { verdict: "cooldown", lastStartedAt: last, retryAfterMs };
  }
  // Row 6: the loop's due rule.
  if (request.kind === "tick") {
    const due = statusSweepDue(mine, now, world.hour, seen);
    if (!due.due) return { verdict: "not-due", why: due.why };
  }

  // Rows 7-8: leftovers this process may end; their end is now, so the full gap follows.
  const kill = leftovers.filter((l) => (l.situation === "orphan" || l.situation === "dead") && l.groupAlive);
  const end = leftovers.filter((l) => l.situation !== "other" && !l.groupAlive);
  if (kill.length > 0 || end.length > 0) return { verdict: "start", kill, end, waitMs: STATUS_SWEEP_RUN_GAP_MS };

  // Rows 9-11: the gap from the newest end.
  const ends = world.states.flatMap((s) => (s.state?.attempts ?? []).flatMap((a) => (a.finishedAt === undefined ? [] : [a.finishedAt])));
  if (world.lastChildEndedAt !== null) ends.push(world.lastChildEndedAt);
  const waitMs = ends.length === 0 ? 0 : Math.max(...ends.map((t) => remaining(STATUS_SWEEP_RUN_GAP_MS, t, now, seen)));
  return { verdict: "start", kill: [], end: [], waitMs };
}
