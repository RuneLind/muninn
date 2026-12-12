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
 * Both are written through a temp file and a rename.
 */

import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";

export const STATUS_SWEEP_STATE_DIR = path.join(homedir(), ".muninn", "status-sweep");

export type StatusSweepOutcome = "success" | "partial" | "failed";

const attemptSchema = z.object({
  startedAt: z.number(),
  finishedAt: z.number(),
  outcome: z.enum(["success", "partial", "failed"]),
  error: z.string().optional(),
  /** `meta.stale.error`: the sweep could not read muninn's Stale check. */
  staleError: z.string().optional(),
  /** Open plan pages the run was given. */
  pages: z.number(),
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

/** Attempts kept per wiki. The due rule counts at most two failures a day. */
const ATTEMPTS_KEPT = 10;

export interface StatusSweepStore {
  read(wiki: string): Promise<StatusSweepState | null>;
  /** The stored sweep JSON, or null when there is none or it does not parse. */
  readResult(wiki: string): Promise<unknown>;
  /**
   * Record one finished run. `result` is the sweep's stdout to keep (a
   * success or partial run); `undefined` keeps the stored one (a failure);
   * `null` removes it (a run that had no page to sweep).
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
        const ok = attempt.outcome !== "failed";
        const next: StatusSweepState = {
          wiki,
          ...(ok ? { lastSuccessAt: attempt.startedAt } : prev.lastSuccessAt !== undefined ? { lastSuccessAt: prev.lastSuccessAt } : {}),
          attempts: [attempt, ...prev.attempts].slice(0, ATTEMPTS_KEPT),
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
