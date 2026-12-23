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
  /** Ended ok, with a failed step or a model call it may have lost the answer of (`lostACall`). */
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
  /** Priced runs with a model call that has no price, or that failed: it may have reported one. */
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
  /** Set when some run failed before the first sign that sleep was being measured: then «failed» may
   *  be sleep's doing. `until` is that sign (epoch ms), null when there is none. */
  sleepDoubt: { until: number | null } | null;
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
 * level counts the larger of its own and theirs together: nothing counts twice. A call that a larger
 * total leaves out is lost, which no span does today. Null when no span has the measure.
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
/** The run may have gone on without an answer it asked for. A mail check asks again and needs one
 *  answer, so there it counts only when none came. X makes several calls, and of a failed one the
 *  span does not say if it was asked again. Anthropic makes one, which can fail and report late. */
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
  // Also when the source could not be read or the model not be started: the span does not say. Posts scored too low are an alert found, a silent one.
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

/** Muninn records sleep from the same version on as the watcher's name, so both are a sign of it. */
const showsSleepMeasured = (r: LedgerRun) =>
  watcherNameOf(r.attributes) !== null || [r.tickSleptBeforeMs, ...r.spans.flatMap((s) => [s.sleptMs, s.sleptBeforeMs])].some((v) => num(v) !== null);

function sleepDoubt(runs: readonly LedgerRun[]): AgentsLedger["sleepDoubt"] {
  const until = runs.find(showsSleepMeasured)?.startedAt ?? null;
  return runs.some((r) => (until === null || r.startedAt < until) && runState(r) === "failed") ? { until } : null;
}

export async function assembleAgentsLedger(days: LedgerDays, now = Date.now()): Promise<AgentsLedger> {
  const start = now - days * 86_400_000;
  const since = new Date(start);
  const [runs, failedRounds, oldest] = await Promise.all([getLedgerRuns(since), countFailedRounds(since), oldestTraceAt()]);
  return {
    days,
    from: Math.max(start, oldest ?? now),
    countedAt: now,
    sleepDoubt: sleepDoubt(runs),
    failedRounds,
    rows: ledgerRows(runs),
  };
}
