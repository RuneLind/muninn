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
