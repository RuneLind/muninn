/**
 * The status run's files, per wiki, under `~/.muninn/status-sweep/` — never
 * under a wiki root, so they join no wiki write queue and no commit:
 *
 *  - `<wiki>.json`: the last good sweep's JSON (a success or a partial run),
 *    as the script printed it. A failed run leaves it alone.
 *  - `<wiki>.state.json`: the run state — the newest attempts (start, end,
 *    outcome, error, the Stale check error the script reported) and the last
 *    success. The loop's due rule and the GET read it.
 *
 * A run records an `aborted` attempt (no `finishedAt`) just before its child
 * starts, and its ending replaces it (same `startedAt`). A run that never
 * ends — stopped at shutdown, or the process killed — leaves it, so the due
 * rule counts that start without a write at stop. Once the child is spawned
 * the attempt is recorded again with its `pgid`. Every start carries its
 * `owner` (pid and boot), which the run-spacing rule reads (`spacing.ts`).
 * There is one row per `startedAt`: a write replaces every row with its
 * `startedAt`, except that an unfinished write never replaces an ending.
 *
 * Both are written through a temp file and a rename.
 */

import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";

export const STATUS_SWEEP_STATE_DIR = path.join(homedir(), ".muninn", "status-sweep");

export type StatusSweepOutcome = "success" | "partial" | "failed" | "aborted";

const attemptSchema = z.object({
  startedAt: z.number(),
  /** Absent on an `aborted` attempt: the run never ended. */
  finishedAt: z.number().optional(),
  outcome: z.enum(["success", "partial", "failed", "aborted"]),
  error: z.string().optional(),
  /** On a `failed` run: its timeout fired after the machine slept through most of
   *  the limit, so it does not count towards the day's two tries. */
  slept: z.literal(true).optional(),
  /** `meta.stale.error`: the sweep could not read muninn's Stale check. */
  staleError: z.string().optional(),
  /** Open plan pages the run was given. */
  pages: z.number(),
  /** On an unfinished attempt: the child's pid, which leads its process
   *  group, recorded once it is spawned. A later boot kills a group still
   *  alive (`run.ts`). */
  pgid: z.number().optional(),
  /** On an unfinished attempt: the process that started it (`process.pid`)
   *  and that process's boot (a random id per module load), so a later boot
   *  tells its own orphan from another live process's child (`spacing.ts`). */
  owner: z.object({ pid: z.number(), boot: z.string() }).optional(),
});

const stateSchema = z.object({
  wiki: z.string(),
  /** The start of the newest success or partial run. */
  lastSuccessAt: z.number().optional(),
  /** Newest first. */
  attempts: z.array(attemptSchema),
});

export type StatusSweepAttempt = z.infer<typeof attemptSchema>;
export type StatusSweepState = z.infer<typeof stateSchema>;

/** Attempts kept per wiki, for a glance. */
const ATTEMPTS_KEPT = 10;
/** The due rule counts at most two failed or aborted starts a day (`WORK_MAP_MODEL_FAILURES_PER_DAY`):
 *  that many are kept past `ATTEMPTS_KEPT`, so slept runs cannot evict them and reopen the gate. */
const COUNTED_KEPT = 2;

/** A success or a partial run: the wiki is done for the day. */
export const sweepSucceeded = (a: Pick<StatusSweepAttempt, "outcome">): boolean => a.outcome === "success" || a.outcome === "partial";

function keptAttempts(attempts: StatusSweepAttempt[]): StatusSweepAttempt[] {
  const counted = (a: StatusSweepAttempt) => !sweepSucceeded(a) && !a.slept;
  const kept = attempts.slice(0, ATTEMPTS_KEPT);
  const missing = Math.max(0, COUNTED_KEPT - kept.filter(counted).length);
  return [...kept, ...attempts.slice(ATTEMPTS_KEPT).filter(counted).slice(0, missing)];
}

export interface StatusSweepStore {
  read(wiki: string): Promise<StatusSweepState | null>;
  /** The stored sweep JSON, or null when there is none or it does not parse. */
  readResult(wiki: string): Promise<unknown>;
  /**
   * Record one run's attempt. `result` is the sweep's stdout to keep (a
   * success or partial run); `undefined` keeps the stored one (a failure, or
   * the `aborted` attempt a run records before its child starts); `null`
   * removes it (a run that had no page to sweep). An attempt replaces every
   * row with its `startedAt`, so two writers ending one start leave one row;
   * an unfinished attempt is dropped when that start already has an ending.
   */
  record(wiki: string, attempt: StatusSweepAttempt, result: string | null | undefined): Promise<StatusSweepState>;
}

/** A wiki's file stem: its lowercased name, path characters replaced. */
function stemFor(wiki: string): string {
  return wiki.toLowerCase().replace(/[^a-z0-9._-]/g, "_");
}

export function statusSweepFiles(dir: string, wiki: string): { result: string; state: string } {
  const stem = stemFor(wiki);
  return { result: path.join(dir, `${stem}.json`), state: path.join(dir, `${stem}.state.json`) };
}

async function writeAtomic(file: string, text: string): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, text);
  await rename(tmp, file);
}

/**
 * The store over `dir` (tests pass their own). It keeps each wiki's last
 * recorded state in memory ahead of the write, so the due rule and the
 * cooldown hold for the process lifetime when `~/.muninn` cannot be written.
 */
export function fileStatusSweepStore(dir: string = STATUS_SWEEP_STATE_DIR): StatusSweepStore {
  const chains = new Map<string, Promise<unknown>>();
  const memory = new Map<string, { state: StatusSweepState; dirty: boolean }>();
  const readFileState = async (wiki: string): Promise<StatusSweepState | null> => {
    try {
      const parsed = stateSchema.safeParse(JSON.parse(await readFile(statusSweepFiles(dir, wiki).state, "utf8")));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  };
  const read = async (wiki: string): Promise<StatusSweepState | null> => {
    const mem = memory.get(wiki.toLowerCase());
    if (mem?.dirty) return mem.state;
    return (await readFileState(wiki)) ?? mem?.state ?? null;
  };
  return {
    read,
    async readResult(wiki) {
      try {
        return JSON.parse(await readFile(statusSweepFiles(dir, wiki).result, "utf8")) as unknown;
      } catch {
        return null;
      }
    },
    record(wiki, attempt, result) {
      const key = wiki.toLowerCase();
      const run = (chains.get(key) ?? Promise.resolve()).then(async () => {
        const prev = (await read(wiki)) ?? { wiki, attempts: [] };
        if (attempt.finishedAt === undefined && prev.attempts.some((a) => a.startedAt === attempt.startedAt && a.finishedAt !== undefined)) return prev;
        const ok = sweepSucceeded(attempt);
        const older = prev.attempts.filter((a) => a.startedAt !== attempt.startedAt);
        const next: StatusSweepState = {
          wiki,
          ...(ok ? { lastSuccessAt: attempt.startedAt } : prev.lastSuccessAt !== undefined ? { lastSuccessAt: prev.lastSuccessAt } : {}),
          attempts: keptAttempts([attempt, ...older]),
        };
        memory.set(key, { state: next, dirty: true });
        await mkdir(dir, { recursive: true });
        const files = statusSweepFiles(dir, wiki);
        // The result first: a state that names a success always has its result on disk.
        if (typeof result === "string") await writeAtomic(files.result, result);
        else if (result === null) await rm(files.result, { force: true });
        await writeAtomic(files.state, JSON.stringify(next, null, 1));
        memory.set(key, { state: next, dirty: false });
        return next;
      });
      chains.set(key, run.catch(() => undefined));
      return run;
    },
  };
}
