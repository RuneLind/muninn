/**
 * When the wikis are read again for the box that finds pages from anywhere
 * (`GET /api/wiki/find-names`) and for the page map. The two share one
 * (`src/dashboard/routes/wiki-list-refresher.ts`), so a question to either
 * puts off the reading for both.
 *
 * Reading a wiki holds up the whole server in one piece, about two seconds for
 * the largest, so it must not happen while someone types. Each question starts
 * a clock over; when it runs out, the old lists that were asked about are read
 * one at a time, and a question that comes meanwhile stops the rest until the
 * clock runs out again. `readAll` is the reader's own wish: every wiki, at
 * once, whatever its age.
 */

export interface ListRefreshDeps {
  /** Every wiki: what a question is about when it names none, and what `readAll` reads. */
  roots(): readonly string[];
  /** When the root's list was read, or null when it has none: its first read is the route's. */
  readAt(root: string): number | null;
  /** Read the root. `fresh` asks for a read that starts now, also when the list is new. */
  read(root: string, fresh: boolean): Promise<unknown>;
  failed(root: string, err: unknown): void;
  /** A list older than this is read again. */
  staleMs: number;
  pauseMs?: number;
  /** Between two wikis: long enough for the questions that waited to be answered. */
  gapMs?: number;
  now?(): number;
}

/** How long the questions must have stopped before a wiki is read. */
export const REFRESH_PAUSE_MS = 3000;
const REFRESH_GAP_MS = 50;

export interface ListRefresher {
  /** Someone asked about these wikis, or all: the old lists are read when the questions stop. */
  asked(roots?: readonly string[]): void;
  readAll(): void;
  /** A read is going on, or will when the clock runs out. */
  busy(): boolean;
}

export function createListRefresher(d: ListRefreshDeps): ListRefresher {
  const now = d.now ?? Date.now;
  /** Runs from each question until the pause is over, also when nothing is old. */
  let clock: ReturnType<typeof setTimeout> | null = null;
  /** The old lists are read when the clock runs out. */
  let due = false;
  let running = false;
  const wished = new Set<string>();
  /** Asked about in this round. */
  const wanted = new Set<string>();

  const isOld = (root: string): boolean => {
    const at = d.readAt(root);
    return at !== null && now() - at >= d.staleMs;
  };

  async function run(): Promise<void> {
    if (running) return;
    running = true;
    // A wiki that cannot be read keeps its old list, and is tried once a run.
    const tried = new Set<string>();
    try {
      for (;;) {
        const wish = wished.values().next().value;
        const root = wish ?? [...wanted].find((r) => isOld(r) && !tried.has(r));
        if (root === undefined) return;
        // It can have turned old after the last question, which then left nothing to do.
        if (wish === undefined && clock) return void (due = true);
        // Before the read, so one that cannot be read is not tried again for the same question.
        if (wish === undefined) wanted.delete(root);
        else wished.delete(root);
        tried.add(root);
        try {
          await d.read(root, wish !== undefined);
        } catch (err) {
          d.failed(root, err);
        }
        await new Promise((r) => setTimeout(r, d.gapMs ?? REFRESH_GAP_MS));
      }
    } finally {
      running = false;
    }
  }

  return {
    asked(roots = d.roots()) {
      // Nobody waits any more for what an earlier round left.
      if (!due && !running) wanted.clear();
      if (clock) clearTimeout(clock);
      // Taken out first, so the order is that of the last question.
      for (const root of roots) {
        wanted.delete(root);
        wanted.add(root);
      }
      due = [...wanted].some(isOld);
      clock = setTimeout(() => {
        clock = null;
        if (!due) return;
        due = false;
        void run();
      }, d.pauseMs ?? REFRESH_PAUSE_MS);
      clock.unref?.();
    },
    readAll() {
      for (const root of d.roots()) wished.add(root);
      void run();
    },
    busy: () => running || due,
  };
}
