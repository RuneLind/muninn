import { getLog } from "../logging.ts";

const log = getLog("ai", "extraction-tracker");

/** Read a positive-integer env knob, falling back on anything invalid (0, negative, NaN). */
function positiveIntEnv(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// Bounded concurrency for fire-and-forget Haiku extraction (memory / goal /
// schedule). Without a cap, a burst of messages fans out unchecked — 10 messages
// → 30 extraction spawns — which saturates the Postgres pool (max 5) and can
// exhaust memory / file descriptors (each CLI Haiku call is its own subprocess)
// before any backpressure kicks in. Defaults are conservative and pool-friendly;
// override via env for high-throughput deployments.
const MAX_CONCURRENT = positiveIntEnv("EXTRACTION_MAX_CONCURRENT", 4);
// Hard cap on the wait queue so a sustained flood sheds load instead of growing
// unbounded. A dropped extraction only loses a background memory/goal/schedule
// detection — never a user-facing reply — so shedding is the safe failure mode.
const MAX_QUEUE = positiveIntEnv("EXTRACTION_MAX_QUEUE", 200);

export interface TaskQueue {
  /** `false`: the queue is full or stopped, and the task will never run. */
  run(task: () => Promise<void>): boolean;
  /** Waits until all tasks have ended, or the timeout elapses. */
  waitForPending(timeoutMs: number): Promise<void>;
  /** Drops the tasks that wait and takes no more. One that runs is left alone. */
  stop(): void;
  readonly stopped: boolean;
  stats(): { active: number; queued: number };
}

/** A queue for background tasks. `what` names one task in the log. */
export function createTaskQueue({ what, maxActive, maxQueued }: { what: string; maxActive: number; maxQueued: number }): TaskQueue {
  // `pending` is the single source of truth for the in-flight count — its size
  // gates new starts, so no separate counter can drift out of sync with it.
  const queue: Array<() => void> = [];
  const pending = new Set<Promise<void>>();
  let stopped = false;

  function start(task: () => Promise<void>): void {
    // `Promise.resolve().then(task)` defers the task to a microtask and turns a
    // synchronous throw into a rejection, so the `.catch` below always catches it.
    const p: Promise<void> = Promise.resolve()
      .then(task)
      .catch((err) => {
        log.error(`Tracked ${what} failed: {error}`, {
          error: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        pending.delete(p);
        const next = queue.shift();
        if (next) next();
      });
    pending.add(p);
  }

  return {
    run(task) {
      if (stopped) return false;
      if (pending.size >= maxActive) {
        if (queue.length >= maxQueued) {
          log.warn(`${what[0]!.toUpperCase()}${what.slice(1)} queue full ({max}) — dropping ${what} under load`, { max: maxQueued });
          return false;
        }
        queue.push(() => start(task));
        return true;
      }
      start(task);
      return true;
    },
    async waitForPending(timeoutMs) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (pending.size === 0 && queue.length === 0) return;
        await Bun.sleep(100);
      }
      if (pending.size > 0 || queue.length > 0) {
        log.warn(`Shutdown: timed out with {active} active + {queued} queued ${what}s`, {
          active: pending.size,
          queued: queue.length,
        });
      }
    },
    stop() {
      stopped = true;
      queue.length = 0;
    },
    get stopped() {
      return stopped;
    },
    stats: () => ({ active: pending.size, queued: queue.length }),
  };
}

const extractions = createTaskQueue({ what: "extraction", maxActive: MAX_CONCURRENT, maxQueued: MAX_QUEUE });

const sends = new Set<Promise<void>>();

/**
 * Keeps a line sent to a chat alive through a shutdown without an extraction slot: a chat that
 * never answers would otherwise hold one of the few slots all users share. `send` never rejects.
 */
export function trackSend(send: Promise<void>): void {
  sends.add(send);
  void send.finally(() => sends.delete(send));
}

/**
 * Run a fire-and-forget extraction task under a concurrency cap, tracking it so
 * {@link waitForPendingExtractions} can drain in-flight work on shutdown.
 *
 * The task is expected to handle its own errors; any rejection that still
 * escapes (including a *synchronous* throw before the task's first `await`) is
 * caught and logged here, so it can never become an unhandled rejection that
 * takes down the process. Returns immediately — never blocks the caller.
 *
 * `false` means the queue was full and the task will never run.
 */
export function runTrackedExtraction(task: () => Promise<void>): boolean {
  return extractions.run(task);
}

/**
 * Block until all tracked extractions (in-flight + queued) and sends settle, or the
 * timeout elapses. Called during graceful shutdown so background memory/goal/
 * schedule writes complete before the DB pool closes. Mirrors
 * `waitForPendingTicks` in the scheduler runner.
 */
export async function waitForPendingExtractions(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  await extractions.waitForPending(timeoutMs);
  while (sends.size > 0 && Date.now() < deadline) await Bun.sleep(100);
  if (sends.size > 0) log.warn("Shutdown: timed out with {sends} unsent lines", { sends: sends.size });
}

/** Diagnostic snapshot of the tracker — used by tests. */
export function extractionTrackerStats(): { active: number; queued: number; sends: number } {
  return { ...extractions.stats(), sends: sends.size };
}
