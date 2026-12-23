import { countFailedRounds, failedSpansOf, getLedgerRuns, oldestTraceAt, type LedgerRun, type LedgerSpan } from "../db/agent-ledger.ts";
import { runFailure } from "../tracing/run-outcome.ts";

/** The windows the page offers, in days. */
export const LEDGER_DAYS = [7, 14] as const;
export type LedgerDays = (typeof LEDGER_DAYS)[number];

/** What one watcher run did, as its cell shows it. */
export type RunState = "sent" | "held" | "nothing" | "empty" | "skipped" | "step" | "slept" | "failed" | "unfinished";

export interface LedgerCell {
  at: number; // epoch ms
  state: RunState;
  traceId: string;
}

export interface LedgerRow {
  name: string;
  /** Null for a job that is no watcher, and for a watcher run from before its name was recorded. */
  watcherName: string | null;
  bot: string | null;
  runs: number;
  quiet: number;
  overlap: number;
  unfinished: number;
  /** Failed, with at least one failure no sleep explains. */
  failed: number;
  slept: number;
  /** Ended ok, with a failed step or a model call it lost the answer of. */
  failedStep: number;
  /** Over the finished runs that were not skipped. */
  medianMs: number | null;
  maxMs: number | null;
  tokens: number | null;
  /** The sum of the prices that were reported; null when none was. */
  costUsd: number | null;
  /** Runs with a price, of the finished runs that can have had one. */
  pricedRuns: number;
  priceableRuns: number;
  /** Priced runs that also made a model call without a price; a failed call reports none. */
  partlyPricedRuns: number;
  /** What came out, where the spans say so. */
  output: { count: number; unit: string }[];
  /** A watcher's newest runs, oldest first. */
  cells?: LedgerCell[];
}

export interface AgentsLedger {
  days: LedgerDays;
  /** The rows cover the runs from here to `countedAt` (epoch ms). */
  from: number;
  countedAt: number;
  /** False when some watcher run in the window is from before sleep was measured, null when no
   *  watcher ran, so nothing dates the other runs. */
  sleepMeasured: boolean | null;
  /** Then: the first run it was measured on, null when there is none yet. */
  sleepMeasuredFrom: number | null;
  failedRounds: number;
  rows: LedgerRow[];
}

const MAX_CELLS = 500;
/** Watchers that ask the model only when they found something new. The others never ask, always do,
 *  or do not record it. */
const ASKS_ONLY_ABOUT_NEW: ReadonlySet<string> = new Set(["watcher:x", "watcher:anthropic"]);

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const tokensOf = (s: LedgerSpan): number | null =>
  num(s.inputTokens) === null && num(s.outputTokens) === null ? null : (num(s.inputTokens) ?? 0) + (num(s.outputTokens) ?? 0);

/**
 * A run's total of one measure. A span's number may or may not include the spans inside it, so each
 * level counts the larger of its own and theirs together: nothing counts twice. Null when no span
 * has the measure.
 */
export function totalOf(spans: readonly LedgerSpan[], measure: (s: LedgerSpan) => number | null): number | null {
  const own = new Map(spans.flatMap((s) => (measure(s) === null ? [] : [[s.id, measure(s)!] as const])));
  const inside = new Map<string, number>();
  let total: number | null = null;
  const deepestFirst = spans.filter((s) => own.has(s.id)).sort((a, b) => b.above.length - a.above.length);
  for (const s of deepestFirst) {
    const sum = Math.max(own.get(s.id)!, inside.get(s.id) ?? 0);
    const outer = s.above.findLast((id) => own.has(id));
    if (outer === undefined) total = (total ?? 0) + sum;
    else inside.set(outer, (inside.get(outer) ?? 0) + sum);
  }
  return total;
}

/** True when a model call in the run reports tokens and no price. */
function hasUnpricedCall(spans: readonly LedgerSpan[]): boolean {
  const carriers = spans.filter((s) => tokensOf(s) !== null);
  const calls = carriers.filter((s) => !carriers.some((c) => c.above.includes(s.id)));
  return calls.some((s) => num(s.costUsd) === null);
}

const isSkipped = (run: LedgerRun) => run.attributes.quietHoursSkipped === true || run.attributes.skippedInFlight === true;
const hasFailedCall = (run: LedgerRun) => (num(run.attributes.modelErrors) ?? 0) > 0;
/** The run went on after a failed model call. The mail check's retry makes up for one, so there it
 *  counts only when no call got an answer. X and Anthropic drop the posts they asked about. */
const lostACall = (run: LedgerRun) => hasFailedCall(run) && (run.attributes.modelCalls === 0 || ASKS_ONLY_ABOUT_NEW.has(run.name));

export function runState(run: LedgerRun): RunState {
  const { attributes: a } = run;
  const failure = runFailure(failedSpansOf(run), run.tickSleptBeforeMs);
  if (failure?.own) return failure.kind;
  if (isSkipped(run)) return "skipped";
  if (run.durationMs === null) return "unfinished";
  if ((num(a.alertsSent) ?? 0) > 0) return "sent";
  if ((num(a.alertsHeld) ?? 0) > 0) return "held";
  if (failure || lostACall(run)) return "step";
  if (a.mailsFound === 0) return "empty";
  // Also when the source could not be read: the span does not say. Posts scored too low are an alert found, a silent one.
  if (ASKS_ONLY_ABOUT_NEW.has(run.name) && a.modelCalls === 0 && (num(a.alertsFound) ?? 0) === 0) return "empty";
  return "nothing";
}

/** The numbers a span keeps about what its job made, by job. */
function outputUnits(name: string): [attribute: string, unit: string][] {
  if (name.startsWith("watcher:")) return [["alertsSent", "sent"], ["alertsHeld", "held"]];
  if (name === "alert_digests") return [["digests", "digests"], ["notices", "notices"]];
  if (name === "decision-triage-pass") return [["cards", "card lines"]];
  if (name === "youtube-discover") return [["shown", "videos"]];
  return [];
}

function median(sorted: readonly number[]): number | null {
  if (sorted.length === 0) return null;
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

const sum = (values: (number | null)[]): number | null => {
  const known = values.filter((v) => v !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
};

function rowOf(runs: readonly LedgerRun[]): LedgerRow {
  const { name, botName, attributes } = runs[0]!;
  const states = runs.map(runState);
  const count = (state: RunState) => states.filter((s) => s === state).length;
  const worked = runs.filter((r) => !isSkipped(r) && r.durationMs !== null);
  const durations = worked.map((r) => r.durationMs!).sort((a, b) => a - b);
  const costs = runs.map((r) => totalOf(r.spans, (s) => num(s.costUsd)));
  return {
    name,
    watcherName: watcherNameOf(attributes),
    bot: botName,
    runs: runs.length,
    quiet: runs.filter((r) => r.attributes.quietHoursSkipped === true).length,
    overlap: runs.filter((r) => r.attributes.skippedInFlight === true).length,
    unfinished: count("unfinished"),
    failed: count("failed"),
    slept: count("slept"),
    failedStep: runs.filter((r, i) => !["failed", "slept", "unfinished"].includes(states[i]!) && (failedSpansOf(r).length > 0 || lostACall(r))).length,
    medianMs: median(durations),
    maxMs: durations.at(-1) ?? null,
    tokens: sum(runs.map((r) => totalOf(r.spans, tokensOf))),
    costUsd: sum(costs),
    pricedRuns: costs.filter((c) => c !== null).length,
    priceableRuns: runs.filter((r, i) => costs[i] !== null || (worked.includes(r) && !(r.attributes.modelCalls === 0 && !hasFailedCall(r)))).length,
    partlyPricedRuns: runs.filter((r, i) => costs[i] !== null && (hasFailedCall(r) || hasUnpricedCall(r.spans))).length,
    output: outputUnits(name).flatMap(([attribute, unit]) => {
      const total = sum(runs.map((r) => num(r.attributes[attribute])));
      return total === null ? [] : [{ count: total, unit }];
    }),
    ...(name.startsWith("watcher:") && {
      cells: runs.map((r, i) => ({ at: r.startedAt, state: states[i]!, traceId: r.traceId })).slice(-MAX_CELLS),
    }),
  };
}

const watcherNameOf = (attributes: Record<string, unknown>) => (typeof attributes.watcherName === "string" ? attributes.watcherName : null);

/** One row per job, watcher and bot, the most real failures first. */
export function ledgerRows(runs: readonly LedgerRun[]): LedgerRow[] {
  const groups = Map.groupBy(runs, (r) => JSON.stringify([r.name, watcherNameOf(r.attributes), r.botName]));
  return [...groups.values()].map(rowOf).sort((a, b) => b.failed - a.failed || b.runs - a.runs || a.name.localeCompare(b.name));
}

/** The span records sleep from the same version on as the watcher's name, so the name dates it. */
function sleepMeasuring(runs: readonly LedgerRun[]): Pick<AgentsLedger, "sleepMeasured" | "sleepMeasuredFrom"> {
  const watchers = runs.filter((r) => r.name.startsWith("watcher:"));
  return {
    sleepMeasured: runs.length > 0 && watchers.length === 0 ? null : watchers.every((r) => watcherNameOf(r.attributes) !== null),
    sleepMeasuredFrom: watchers.find((r) => watcherNameOf(r.attributes) !== null)?.startedAt ?? null,
  };
}

export async function assembleAgentsLedger(days: LedgerDays, now = Date.now()): Promise<AgentsLedger> {
  const start = now - days * 86_400_000;
  const since = new Date(start);
  const [runs, failedRounds, oldest] = await Promise.all([getLedgerRuns(since), countFailedRounds(since), oldestTraceAt()]);
  return {
    days,
    from: Math.max(start, oldest ?? now),
    countedAt: now,
    ...sleepMeasuring(runs),
    failedRounds,
    rows: ledgerRows(runs),
  };
}
