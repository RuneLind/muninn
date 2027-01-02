import { getDb } from "./client.ts";
import type { FailedSpan } from "../tracing/run-outcome.ts";

/** A span inside a run that ended in an error or carries usage, the run's own span included. */
export interface LedgerSpan {
  id: string;
  /** The spans above it, from the run's own span down; empty for the run itself. */
  above: string[];
  name: string;
  status: string;
  error: string | null;
  sleptMs: unknown;
  sleptBeforeMs: unknown;
  inputTokens: unknown;
  outputTokens: unknown;
  costUsd: unknown;
}

/** One time a job ran. */
export interface LedgerRun {
  id: string;
  traceId: string;
  name: string;
  botName: string | null;
  startedAt: number; // epoch ms
  /** Null while it runs, and for good when muninn stopped during it. */
  durationMs: number | null;
  attributes: Record<string, unknown>;
  /** The scheduler round's mark for a job it started, else the run's own. */
  tickSleptBeforeMs: unknown;
  spans: LedgerSpan[];
}

/** The spans of a run that ended in an error, as `runFailure` reads them: the run itself has no parent. */
export function failedSpansOf(run: LedgerRun): FailedSpan[] {
  return run.spans
    .filter((s) => s.status === "error")
    .map((s) => ({
      id: s.id, parentId: s.above.at(-1) ?? null, name: s.name, error: s.error,
      sleptMs: s.sleptMs, sleptBeforeMs: s.sleptBeforeMs,
    }));
}

/**
 * Every job started since `since`, oldest first. A job is a root span, or what a scheduler round
 * started; the round itself is none. `goal_reminders` and `goal_checkins` are left out: each goal
 * they handle is a root span of its own, and would count twice.
 */
export async function getLedgerRuns(since: Date): Promise<LedgerRun[]> {
  const sql = getDb();
  const rows = await sql`
    WITH RECURSIVE run AS (
      SELECT r.id, r.trace_id, r.name, r.bot_name, r.started_at, r.duration_ms, r.attributes,
             r.attributes->'sleptBeforeMs' AS tick_slept_before
      FROM traces r
      WHERE r.parent_id IS NULL AND r.name <> 'scheduler_tick' AND r.started_at >= ${since}
      UNION ALL
      SELECT u.id, u.trace_id, u.name, u.bot_name, u.started_at, u.duration_ms, u.attributes,
             t.attributes->'sleptBeforeMs'
      FROM traces t
      JOIN traces u ON u.trace_id = t.trace_id AND u.parent_id = t.id
      WHERE t.parent_id IS NULL AND t.name = 'scheduler_tick'
        -- A round starts before its jobs; the day only keeps the index in use.
        AND t.started_at >= ${since}::timestamptz - INTERVAL '1 day' AND u.started_at >= ${since}
        AND (u.name LIKE 'watcher:%' OR u.name LIKE 'task:%' OR u.name IN ('alert_digests', 'failure_alerts'))
    ), tree AS (
      SELECT id AS run_id, trace_id, id, ARRAY[]::uuid[] AS above FROM run
      UNION ALL
      SELECT p.run_id, c.trace_id, c.id, p.above || p.id
      FROM tree p JOIN traces c ON c.trace_id = p.trace_id AND c.parent_id = p.id
    ), told AS (
      SELECT tree.run_id, jsonb_agg(jsonb_build_object(
               'id', s.id, 'above', tree.above, 'name', s.name, 'status', s.status,
               'error', s.attributes->>'error',
               'sleptMs', s.attributes->'sleptMs', 'sleptBeforeMs', s.attributes->'sleptBeforeMs',
               'inputTokens', s.attributes->'inputTokens', 'outputTokens', s.attributes->'outputTokens',
               'costUsd', s.attributes->'costUsd')) AS spans
      FROM tree JOIN traces s ON s.id = tree.id
      WHERE s.status = 'error' OR s.attributes ?| ARRAY['inputTokens', 'outputTokens', 'costUsd']
      GROUP BY tree.run_id
    )
    SELECT run.*, told.spans FROM run LEFT JOIN told ON told.run_id = run.id
    ORDER BY run.started_at, run.id
  `;
  return rows.map((r) => ({
    id: r.id,
    traceId: r.trace_id,
    name: r.name,
    botName: r.bot_name ?? null,
    startedAt: new Date(r.started_at).getTime(),
    durationMs: r.duration_ms ?? null,
    attributes: r.attributes ?? {},
    tickSleptBeforeMs: r.tick_slept_before,
    spans: r.spans ?? [],
  }));
}

/** Scheduler rounds that failed themselves, outside any job they started. */
export async function countFailedRounds(since: Date): Promise<number> {
  const [row] = await getDb()`
    SELECT count(*)::int AS n FROM traces
    WHERE parent_id IS NULL AND name = 'scheduler_tick' AND status = 'error' AND started_at >= ${since}
  `;
  return row!.n;
}

/** When the oldest span still kept was written (epoch ms), or null for an empty table. */
export async function oldestTraceAt(): Promise<number | null> {
  const [row] = await getDb()`SELECT min(created_at) AS at FROM traces`;
  return row?.at ? new Date(row.at).getTime() : null;
}
