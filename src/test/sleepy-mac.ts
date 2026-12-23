/**
 * A virtual laptop for the nightly loops' tests: a wall clock, a clock that stands still while the
 * machine sleeps, and timers that run on wall time and fire late, at the wake, when their moment
 * passed during a sleep. `sleeps` are [start, end) wall times, sorted.
 */
import type { LoopTimers } from "../utils/loop.ts";
import type { Clocks } from "../utils/slept.ts";

interface Timer {
  id: number;
  at: number;
  fn: () => void;
  everyMs?: number;
}

/** Let started work reach its next timer. */
const flush = async () => {
  for (let i = 0; i < 4; i++) await Bun.sleep(0);
};

export class SleepyMac {
  private wall: number;
  private awake = 0;
  private timers: Timer[] = [];
  private nextId = 0;

  constructor(
    start: number,
    private readonly sleeps: readonly (readonly [number, number])[] = [],
  ) {
    this.wall = start;
  }

  readonly now = () => this.wall;
  readonly clocks: Clocks = { wallMs: () => this.wall, awakeMs: () => this.awake };

  setTimer = (fn: () => void, ms: number, everyMs?: number): number => {
    const id = ++this.nextId;
    this.timers.push({ id, at: this.wall + ms, fn, ...(everyMs !== undefined ? { everyMs } : {}) });
    return id;
  };
  clearTimer = (id: unknown): void => {
    this.timers = this.timers.filter((t) => t.id !== id);
  };
  readonly loopTimers: LoopTimers = {
    setTimeout: (fn, ms) => this.setTimer(fn, ms),
    clearTimeout: this.clearTimer,
    setInterval: (fn, ms) => this.setTimer(fn, ms, ms),
    clearInterval: this.clearTimer,
  };

  /** Resolves after `ms` of wall time, or at an abort. */
  delay = (ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      const id = this.setTimer(resolve, ms);
      signal?.addEventListener("abort", () => (this.clearTimer(id), resolve()), { once: true });
    });

  /** A call that needs `needMs` awake (Infinity: it hangs) under one timer of `budgetMs` wall time, as
   *  `runProc` has: a loop's tick that came due earlier in a sleep fires first at the wake. */
  async call(needMs: number, budgetMs: number): Promise<"answered" | "timed out"> {
    const from = this.awake;
    const budget = new AbortController();
    const timeout = this.setTimer(() => budget.abort(), budgetMs);
    while (true) {
      const left = needMs - (this.awake - from);
      if (left <= 0) {
        this.clearTimer(timeout);
        return "answered";
      }
      if (budget.signal.aborted) return "timed out";
      await this.delay(left, budget.signal);
    }
  }

  /** Run every timer up to `until`, moving both clocks. */
  async runUntil(until: number): Promise<void> {
    await flush();
    while (this.wall < until) {
      const asleep = this.sleeps.find(([s, e]) => s <= this.wall && this.wall < e);
      if (asleep) this.wall = asleep[1];
      else {
        const nextSleep = this.sleeps.find(([s]) => s > this.wall)?.[0] ?? Infinity;
        const nextTimer = Math.min(...this.timers.map((t) => t.at));
        const to = Math.max(this.wall, Math.min(until, nextSleep, nextTimer));
        this.awake += to - this.wall;
        this.wall = to;
        // The machine falls asleep before a timer due at that very moment.
        if (to === nextSleep) continue;
      }
      await this.fireDue();
    }
  }

  private async fireDue(): Promise<void> {
    while (true) {
      const due = this.timers.filter((t) => t.at <= this.wall).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) return;
      if (due.everyMs === undefined) this.clearTimer(due.id);
      else due.at = this.wall + due.everyMs;
      due.fn();
      await flush();
    }
  }
}
