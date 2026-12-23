/** A smaller gap is a clock being set, or noise. */
const MIN_SLEPT_MS = 5_000;

export interface Clocks {
  wallMs: () => number;
  /** Stands still while the machine sleeps. */
  awakeMs: () => number;
}

const REAL_CLOCKS: Clocks = { wallMs: () => Date.now(), awakeMs: () => performance.now() };

/**
 * Start watching for sleep. The returned function says how many ms the machine has slept since
 * then, or `undefined` for 5 s or less. A wall clock set further ahead than that reads as sleep.
 */
export function watchSleep(clocks: Clocks = REAL_CLOCKS): () => number | undefined {
  const wall = clocks.wallMs();
  const awake = clocks.awakeMs();
  return () => {
    const gap = clocks.wallMs() - wall - (clocks.awakeMs() - awake);
    return gap > MIN_SLEPT_MS ? Math.round(gap) : undefined;
  };
}

/** A nightly run starts only after this long awake: macOS wakes for seconds at a time at night. */
export const AWAKE_BEFORE_RUN_MS = 120_000;

/**
 * How long the machine has been awake: the returned function answers in ms, counted from the look
 * that first saw the last sleep, or from this call when it saw none. Each look compares both clocks
 * with the look before, so a sleep is seen however far apart the looks are, and the answer is never
 * too long. A process just started knows no earlier wake: it counts from its start.
 */
export function watchAwake(clocks: Clocks = REAL_CLOCKS): () => number {
  let wall = clocks.wallMs();
  let awake = clocks.awakeMs();
  let since = awake;
  return () => {
    const nowWall = clocks.wallMs();
    const nowAwake = clocks.awakeMs();
    if (nowWall - wall - (nowAwake - awake) > MIN_SLEPT_MS) since = nowAwake;
    wall = nowWall;
    awake = nowAwake;
    return nowAwake - since;
  };
}

/** How much longer the machine must stay awake before a nightly run may start; 0 when it may.
 *  Within a second counts, so a timer that fires early does not cost a whole tick. */
export function awakeWaitMs(awakeForMs: number): number {
  const left = AWAKE_BEFORE_RUN_MS - awakeForMs;
  return left <= 1_000 ? 0 : left;
}

/** Start timing one bounded call. The returned function reads a timeout of it: how long the machine
 *  was awake, when that is under half of the budget and it slept for at least as long as the other
 *  half; null when the call itself hung, one short nap or not. */
export function watchBudget(budgetMs: number, clocks: Clocks = REAL_CLOCKS): () => { awakeMs: number } | null {
  const from = { wall: clocks.wallMs(), awake: clocks.awakeMs() };
  return () => {
    const awakeMs = clocks.awakeMs() - from.awake;
    const sleptMs = clocks.wallMs() - from.wall - awakeMs;
    return awakeMs < budgetMs / 2 && sleptMs >= budgetMs / 2 ? { awakeMs } : null;
  };
}

/** The words a slept timeout adds to its error. */
export function sleptThroughText(awakeMs: number, budgetMs: number): string {
  return `the machine slept: awake ${Math.round(awakeMs / 1000)} s of the ${Math.round(budgetMs / 1000)} s limit`;
}
