/**
 * When the Your work card (its pill and Sync panel) and `/models`' Sources card
 * read the sources again (`GET /api/wiki/sources`, `/api/wiki/sources/overview`).
 * One table, decided by {@link decideSourcesRefresh}; each caller feeds it its
 * state on every event and does what it answers. "At T" means now once T has
 * passed, else a timer for the rest. T counts from when the last read settled
 * (row 3's 30 s from when the read in flight was sent).
 *
 * | # | Situation (first match wins)                                                   | Decision |
 * |---|---------------------------------------------------------------------------------|----------|
 * | 1 | not on screen: the card is out of the DOM or hidden, or the browser tab hidden  | stop, no timer (`mount` or `visible` starts it again) |
 * | 2 | forced: ↻, a Run now answered, a new map adopted or re-organized, a changed boot line (the first a page sees only when the answer lacks it) | read now; an older read in flight is aborted |
 * | 3 | a read is in flight                                                             | wait for its answer, which decides again, until it is 30 s old: then abort it as a failed read and plan again (rows 5/6) |
 * | 4 | soft (card mounted, Sync opened, tab visible again), no answer or one ≥ 15 s old | read now |
 * | 5 | a row reports running, or a Run now waits on the read after its answer          | read at 4 s, 15 s after one failed read, 60 s after two or more; never stops |
 * | 6 | idle, the last read failed                                                      | read at 15 s, 60 s, then the idle interval |
 * | 7 | idle, the last read was good (or none yet)                                      | read at the idle interval: the card 5 min, `/models` 60 s, so a pill ages |
 *
 * Self-contained (no imports, no outer names): `/models`' inline script carries
 * it through `Function.prototype.toString`, so both cards run the same table.
 */

export type SourcesTrigger =
  /** A timer fired, a paint, or an answer landed: nothing new, re-plan. */
  | "tick"
  | "mount"
  | "tab-sync"
  | "visible"
  | "reload"
  | "run-answered"
  | "adopt"
  | "boot-line";

export interface SourcesRefreshState {
  now: number;
  onScreen: boolean;
  inFlight: boolean;
  hasBody: boolean;
  /** When the last read settled, good or failed; 0 before the first. */
  settledAt: number;
  /** Failed reads in a row since the last good one. */
  failures: number;
  /** A row of the last good answer reports running, or a Run now waits on its follow-up read. */
  running: boolean;
  /** Row 7's interval. */
  idleMs: number;
  /** When the read in flight was sent; read only while `inFlight`. */
  sentAt: number;
  trigger: SourcesTrigger;
}

/** `wait-answer` re-plans in `inMs` if no answer came; `abort` is the caller's to do: abort the read, count it failed, plan again. */
export type SourcesRefreshDecision = { act: "stop" } | { act: "wait-answer"; inMs: number } | { act: "abort" } | { act: "fetch" } | { act: "poll"; inMs: number };

export function decideSourcesRefresh(s: SourcesRefreshState): SourcesRefreshDecision {
  const SOFT_FRESH_MS = 15000;
  const RUNNING_LADDER = [4000, 15000, 60000];
  const IDLE_FAILED_LADDER = [15000, 60000];
  // The route reads files, one DB row and pid probes, no git or network: 30 s is far past a slow healthy read.
  const READ_BOUND_MS = 30000;
  if (!s.onScreen) return { act: "stop" };
  if (s.trigger === "reload" || s.trigger === "run-answered" || s.trigger === "adopt" || s.trigger === "boot-line") return { act: "fetch" };
  if (s.inFlight) return s.now - s.sentAt >= READ_BOUND_MS ? { act: "abort" } : { act: "wait-answer", inMs: s.sentAt + READ_BOUND_MS - s.now };
  const soft = s.trigger === "mount" || s.trigger === "tab-sync" || s.trigger === "visible";
  if (soft && (!s.hasBody || s.now - s.settledAt >= SOFT_FRESH_MS)) return { act: "fetch" };
  const wait = s.running
    ? RUNNING_LADDER[Math.min(s.failures, RUNNING_LADDER.length - 1)]!
    : s.failures > 0
      ? (IDLE_FAILED_LADDER[s.failures - 1] ?? s.idleMs)
      : s.idleMs;
  const due = s.settledAt + wait - s.now;
  return due <= 0 ? { act: "fetch" } : { act: "poll", inMs: due };
}
