/**
 * When the wikis are read again for the box that finds pages from anywhere
 * (`GET /api/wiki/find-names`).
 *
 * Reading a wiki holds up the whole server in one piece, about two seconds for
 * the largest, so it must not happen while someone types. Each question starts
 * a clock over; when it runs out, the wikis with an old list are read one at a
 * time, and a question that comes between two of them stops the rest until the
 * clock runs out again. `readAll` is the reader's own wish: every wiki, at
 * once, whatever its age.
 */

export interface ListRefreshDeps {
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
  /** Someone asked: old lists are read when the questions stop. */
  asked(): void;
  readAll(): void;
  /** A read is going on, or will when the clock runs out. */
  busy(): boolean;
}

export function createListRefresher(d: ListRefreshDeps): ListRefresher {
  const now = d.now ?? Date.now;
  let clock: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  const wished = new Set<string>();

  const old = (): string[] =>
    d.roots().filter((root) => {
      const at = d.readAt(root);
      return at !== null && now() - at >= d.staleMs;
    });

  async function run(): Promise<void> {
    if (running) return;
    running = true;
    // A wiki that cannot be read keeps its old list, and is tried once a run.
    const tried = new Set<string>();
    try {
      for (;;) {
        const wish = wished.values().next().value;
        const root = wish ?? (clock ? undefined : old().find((r) => !tried.has(r)));
        if (root === undefined) return;
        wished.delete(root);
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
    asked() {
      if (clock) clearTimeout(clock);
      clock = null;
      if (!old().length) return;
      clock = setTimeout(() => {
        clock = null;
        void run();
      }, d.pauseMs ?? REFRESH_PAUSE_MS);
      clock.unref?.();
    },
    readAll() {
      for (const root of d.roots()) wished.add(root);
      void run();
    },
    busy: () => running || clock !== null,
  };
}
