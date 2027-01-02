/**
 * The background job that keeps every saved summary's points up to date. Off
 * unless the summarizer bot's config.json has `"summaryCompare": true`.
 */
import type { BotConfig } from "../../bots/config.ts";
import type { Config } from "../../config.ts";
import { forgetSummary, type SummaryDocKey } from "../../db/summary-points.ts";
import { getLog } from "../../logging.ts";
import { createLoop, settleWithin, type LoopHandle, type LoopTimers } from "../../utils/loop.ts";
import { onSummaryDocumentDeleted } from "../document-deleted.ts";
import { onSummaryDocumentStored } from "../document-stored.ts";
import type { createSummaryJudge } from "./judge.ts";
import type { createSummaryPlacer } from "./place-job.ts";
import { huginnReadDeps, keyOf, newReadMemory, readSummaries, waitOf, type ReadDeps, type ReadRun } from "./read.ts";

const log = getLog("summaries", "compare");

const MINUTE_MS = 60_000;
const FULL_RUN_EVERY_MS = 60 * MINUTE_MS;
/** Until one listing has answered: muninn may start before huginn does. */
const FIRST_RUN_EVERY_MS = 5 * MINUTE_MS;
/** huginn lists a stored document only once it has indexed it. */
const LOOK_FOR_MS = 15 * MINUTE_MS;
const DOCUMENTS_PER_RUN = 25;
const STOP_WAIT_MS = 10_000;

export interface SummaryPointsJob {
  /** What the loop does each minute: a full run once an hour (every five minutes until huginn has answered), else a look for what was just stored, else nothing. */
  tick(signal?: AbortSignal): Promise<ReadRun | null>;
  /** huginn confirmed a write of this document. */
  stored(key: SummaryDocKey): void;
  deleted(key: SummaryDocKey): Promise<void>;
  /** {@link waitOf} what it has read so far. */
  wait(): ReturnType<typeof waitOf>;
}

export function createSummaryPointsJob(deps: ReadDeps): SummaryPointsJob {
  const memory = newReadMemory();
  const waiting = new Map<string, SummaryDocKey & { since: number }>();
  let lastFullRun = -Infinity;
  return {
    async tick(signal) {
      const start = deps.now();
      for (const [key, w] of waiting) if (start - w.since > LOOK_FOR_MS) waiting.delete(key);
      const full = start - lastFullRun >= (memory.unread.size > 0 ? FULL_RUN_EVERY_MS : FIRST_RUN_EVERY_MS);
      if (!full && waiting.size === 0) return null;
      if (full) lastFullRun = start;
      let run: ReadRun;
      try {
        run = await readSummaries(deps, memory, { limit: DOCUMENTS_PER_RUN, signal, ...(full ? {} : { only: [...waiting.values()] }) });
      } catch (err) {
        if (signal?.aborted) return null; // stopped, not failed
        throw err;
      }
      // What was stored while the run was on waits for the next look: it may have been read before that.
      // Without vectors the others do not wait either: the next hourly run tries them again.
      const read = new Set(run.read);
      for (const [key, w] of waiting) if (w.since < start && (run.noVectors || read.has(key))) waiting.delete(key);
      return run;
    },
    stored(key) {
      waiting.set(keyOf(key), { ...key, since: deps.now() });
    },
    async deleted(key) {
      waiting.delete(keyOf(key));
      memory.unread.get(key.collection)?.delete(key.docId);
      await forgetSummary(key);
    },
    wait: () => waitOf(memory),
  };
}

let loop: LoopHandle | null = null;
let unsubscribe: (() => void)[] = [];

/** Start the job (idempotent). `summarizer` is the bot `resolveSummarizerBot` gives. */
export function startSummaryPointsJob(
  config: Pick<Config, "knowledgeApiUrl" | "schedulerEnabled">,
  summarizer: Pick<BotConfig, "summaryCompare"> | undefined,
  opts: { deps?: ReadDeps; timers?: LoopTimers; judge?: ReturnType<typeof createSummaryJudge>; place?: ReturnType<typeof createSummaryPlacer> } = {},
): boolean {
  if (loop && !loop.state().stopped) return true;
  if (!config.schedulerEnabled || summarizer?.summaryCompare !== true) return false;
  const job = createSummaryPointsJob(opts.deps ?? huginnReadDeps(config.knowledgeApiUrl));
  unsubscribe = [
    onSummaryDocumentStored(({ collection, id }) => job.stored({ collection, docId: id })),
    onSummaryDocumentDeleted(({ collection, id }) => {
      job.deleted({ collection, docId: id }).catch((err) =>
        log.warn("A deleted summary could not be forgotten: its points stay until the next full run, and the verdicts that rest on it stay: {error}", { error: err instanceof Error ? err.message : String(err) }),
      );
    }),
  ];
  loop = createLoop({
    name: "Summary points",
    intervalMs: MINUTE_MS,
    log,
    after: loop,
    ...(opts.timers ? { timers: opts.timers } : {}),
    run: async (signal) => {
      await job.tick(signal);
      if (!signal.aborted) await opts.judge?.(job.wait(), signal);
      if (!signal.aborted) await opts.place?.(signal);
    },
  });
  loop.start();
  return true;
}

/** Stop the timer and the run in flight, and wait (bounded) for it, so the pool closes after it. */
export async function stopSummaryPointsJob(): Promise<void> {
  for (const off of unsubscribe.splice(0)) off();
  if (loop && !(await settleWithin(loop.stop(), STOP_WAIT_MS))) log.warn("Shutdown: timed out waiting for the summary points job");
}
