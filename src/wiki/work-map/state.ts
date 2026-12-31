/**
 * The organize run's attempt record, one JSON file per wiki under
 * `~/.muninn/work-map/` — NOT in the committed map, so a failing hour makes no
 * commit. The loop's retry gate and the GET's last-attempt line read it.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { SLEPT_RUNS_COUNTED } from "../../utils/slept.ts";

export const WORK_MAP_STATE_DIR = path.join(homedir(), ".muninn", "work-map");

/**
 * `refused`: inputs were not warm (or the instance cannot run), before any
 * model call — it costs nothing and retries hourly. `failed`: the run failed
 * AFTER the model call (timeout, invalid JSON, zod mismatch, a write that did
 * not land) — it retries once, then waits for the next day's hour. A failed run
 * marked `slept` timed out while the machine slept through most of its limit:
 * it does not count towards those two.
 */
export type AttemptOutcome = "ok" | "refused" | "failed";

const attempt = z.object({
  at: z.number(),
  outcome: z.enum(["ok", "refused", "failed"]),
  error: z.string().optional(),
  /** On a `failed` run: its timeout fired after the machine slept through most of the limit. */
  slept: z.literal(true).optional(),
});

const stateSchema = z.object({
  wiki: z.string(),
  lastSuccessAt: z.number().optional(),
  attempts: z.array(attempt),
});

export type WorkMapAttempt = z.infer<typeof attempt>;
export type WorkMapState = z.infer<typeof stateSchema>;

/** Attempts kept per wiki, for a glance. */
const ATTEMPTS_KEPT = 10;
/** Runs failed after the model call, since the day's hour, before the loop
 *  waits for the next day. The store keeps this many failures past
 *  `ATTEMPTS_KEPT`, so hourly refusals and slept runs cannot evict them and reopen the gate. */
export const WORK_MAP_MODEL_FAILURES_PER_DAY = 2;

/** Does this attempt use up one of the day's two tries? */
export const countsAsTry = (a: Pick<WorkMapAttempt, "outcome" | "slept">): boolean => a.outcome === "failed" && !a.slept;

/** The newest `ATTEMPTS_KEPT` attempts, plus older counted failures up to the gate's count and older
 *  slept runs up to the number the next run's wait counts (`workMapAwakeNeededMs`). */
function keptAttempts(attempts: WorkMapAttempt[]): WorkMapAttempt[] {
  let failures = 0;
  let slept = 0;
  return attempts.filter((a, i) => {
    const wanted = countsAsTry(a) ? ++failures <= WORK_MAP_MODEL_FAILURES_PER_DAY : a.slept ? ++slept <= SLEPT_RUNS_COUNTED : false;
    return i < ATTEMPTS_KEPT || wanted;
  });
}

export interface WorkMapStateStore {
  read(wiki: string): Promise<WorkMapState | null>;
  record(wiki: string, attempt: WorkMapAttempt): Promise<WorkMapState>;
}

/** A file name for a wiki: its lowercased name, path characters replaced. */
function fileFor(dir: string, wiki: string): string {
  return path.join(dir, `${wiki.toLowerCase().replace(/[^a-z0-9._-]/g, "_")}.json`);
}

/** A temp file and a rename, so a reader never sees half a file. */
async function writeStateFile(file: string, state: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(state, null, 1));
  await rename(tmp, file);
}

/**
 * The state store over `dir` (tests pass their own). Writes go through a temp
 * file and a rename. The store also keeps each wiki's last recorded state in
 * memory, ahead of the write: while the file cannot be read or the last write
 * failed (an unwritable `~/.muninn`), `read` answers from that copy, so the
 * loop's gates and the POST's cooldown hold for the process lifetime.
 */
export function fileStateStore(dir: string = WORK_MAP_STATE_DIR): WorkMapStateStore {
  const chains = new Map<string, Promise<unknown>>();
  const memory = new Map<string, { state: WorkMapState; dirty: boolean }>();
  const readFileState = async (wiki: string): Promise<WorkMapState | null> => {
    try {
      const parsed = stateSchema.safeParse(JSON.parse(await readFile(fileFor(dir, wiki), "utf8")));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  };
  const read = async (wiki: string): Promise<WorkMapState | null> => {
    const mem = memory.get(wiki.toLowerCase());
    if (mem?.dirty) return mem.state;
    return (await readFileState(wiki)) ?? mem?.state ?? null;
  };
  return {
    read,
    record(wiki, a) {
      const key = wiki.toLowerCase();
      const run = (chains.get(key) ?? Promise.resolve()).then(async () => {
        const prev = (await read(wiki)) ?? { wiki, attempts: [] };
        const next: WorkMapState = {
          wiki,
          ...(a.outcome === "ok" ? { lastSuccessAt: a.at } : prev.lastSuccessAt !== undefined ? { lastSuccessAt: prev.lastSuccessAt } : {}),
          attempts: keptAttempts([a, ...prev.attempts]),
        };
        memory.set(key, { state: next, dirty: true });
        await writeStateFile(fileFor(dir, wiki), next);
        memory.set(key, { state: next, dirty: false });
        return next;
      });
      chains.set(key, run.catch(() => undefined));
      return run;
    },
  };
}

const storyTries = z.object({
  /** The Oslo day `tries` counts. */
  day: z.string(),
  tries: z.number().int().nonnegative(),
  /** By theme: when its last try was, ms, and how many in a row have failed. Only themes whose last try failed. */
  failed: z.record(z.string(), z.object({ at: z.number(), times: z.number().int().positive() })),
  /** This machine has saved a story of the wiki, so a missing stories file is gone and not new. */
  saved: z.literal(true).optional(),
});
export type StoryTries = z.infer<typeof storyTries>;

export interface StoryTriesStore {
  /** Where the wiki's tries are, for a person who has to delete them. */
  file(wiki: string): string;
  /** Null only when there is no file. Throws when one is there and cannot be read: the day's count is then not known. */
  read(wiki: string): Promise<StoryTries | null>;
  write(wiki: string, tries: StoryTries): Promise<void>;
}

/** The story run's tries, a file per wiki in a folder of its own: a wiki's name cannot be another file's. */
export function fileStoryTries(dir: string = path.join(WORK_MAP_STATE_DIR, "theme-stories")): StoryTriesStore {
  return {
    file: (wiki) => fileFor(dir, wiki),
    async read(wiki) {
      let text: string;
      try {
        text = await readFile(fileFor(dir, wiki), "utf8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
      }
      return storyTries.parse(JSON.parse(text));
    },
    write: (wiki, tries) => writeStateFile(fileFor(dir, wiki), tries),
  };
}
