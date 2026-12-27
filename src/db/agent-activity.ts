import { getDb } from "./client.ts";

/**
 * Read-only queries backing the `/agents` overview's Recent list. These are the
 * durable sources in `assembleAgentsOverview`: chat + watcher trace spans,
 * extractor `haiku_usage` rows, and the stamped spans of the kinds the registry's
 * in-memory completed-runs ring also lists.
 */

/** A recent chat-turn or watcher run, sourced from `traces`. */
export interface RecentTraceRow {
  traceId: string;
  /** Span name — a chat root (`<platform>_message` / `telegram_voice`) or a
   *  watcher child span (`watcher:<type>`). */
  name: string;
  status: string;
  botName: string | null;
  startedAt: number; // epoch ms
  durationMs: number | null;
  /** Model that actually ran, from the chat root's child `claude` span
   *  (`attributes->>'model'`) or, for watcher rows, the watcher span's OWN
   *  `model` attribute. Null when no model was recorded. */
  model: string | null;
  /** Token totals from the root span's OWN attributes. Watcher spans get them
   *  stamped by the runner; chat roots stamp them at `t.finish` in
   *  message-processor (externally-traced turns skip that stamp, so those chat
   *  rows stay null). Null whenever the run recorded no tokens. */
  inputTokens: number | null;
  outputTokens: number | null;
  /** Cost in USD — chat rows from the child `claude` span's `costUsd` attribute,
   *  watcher rows from the (childless) watcher span's OWN `costUsd` attribute.
   *  Null when no cost was recorded (e.g. externally-traced turns). An explicit
   *  `0` (subscription connectors report it) is a real value, distinct from null. */
  costUsd: number | null;
}

/**
 * What counts as a run in `traces t`: chat turns (root `%_message` /
 * `telegram_voice` spans) UNION watcher child spans (`watcher:%`), keyed by
 * span NAME — NOT `parent_id IS NULL`
 * (watchers are child spans of the scheduler_tick root). No-op skip spans
 * (quiet-hours + in-flight guard) finish "ok" with ~0ms and carry the
 * `quietHoursSkipped` / `skippedInFlight` JSONB attributes — excluded here so
 * the readers see real runs only.
 */
function isRunFragment(sql: ReturnType<typeof getDb>) {
  return sql`(
    (t.parent_id IS NULL AND (t.name LIKE '%_message' OR t.name = 'telegram_voice'))
    OR (
      t.name LIKE 'watcher:%'
      AND NOT (t.attributes ? 'quietHoursSkipped')
      AND NOT (t.attributes ? 'skippedInFlight')
    )
  )`;
}

/** The newest runs, whatever their status. */
export async function getRecentAgentTraces(limit = 40, windowHours = 48): Promise<RecentTraceRow[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT t.trace_id, t.name, t.status, t.bot_name, t.started_at, t.duration_ms,
           -- Chat rows: the child claude span's model. Watcher rows are childless,
           -- so fall back to the watcher span's OWN model attribute.
           COALESCE(c.model, t.attributes->>'model') AS model,
           -- Cost mirrors the model lookup: chat rows carry it on the child claude
           -- span, watcher rows on the (childless) watcher span's OWN attributes.
           COALESCE(c.cost_usd, t.attributes->>'costUsd') AS cost_usd,
           -- Token totals live on the root span's OWN attributes — stamped by the
           -- runner for watchers and by message-processor's t.finish for chat.
           t.attributes->>'inputTokens'  AS input_tokens,
           t.attributes->>'outputTokens' AS output_tokens
    FROM traces t
    LEFT JOIN LATERAL (
      SELECT cs.attributes->>'model' AS model,
             cs.attributes->>'costUsd' AS cost_usd
      FROM traces cs
      WHERE cs.trace_id = t.trace_id AND cs.parent_id = t.id AND cs.name = 'claude'
      LIMIT 1
    ) c ON true
    WHERE t.created_at >= now() - make_interval(hours => ${windowHours})
      AND ${isRunFragment(sql)}
    ORDER BY t.started_at DESC
    LIMIT ${limit}
  `;
  return rows.map((r) => ({
    traceId: r.trace_id,
    name: r.name,
    status: r.status,
    botName: r.bot_name ?? null,
    startedAt: new Date(r.started_at).getTime(),
    durationMs: r.duration_ms ?? null,
    model: (r.model as string | null) ?? null,
    costUsd: r.cost_usd != null ? Number(r.cost_usd) : null,
    inputTokens: r.input_tokens != null ? Number(r.input_tokens) : null,
    outputTokens: r.output_tokens != null ? Number(r.output_tokens) : null,
  }));
}

/** One bot's failed runs of one kind, a watcher's by its name. */
export interface FailedRunsRow {
  /** `watcher:<type>`, or `chat` for a chat turn on any platform. */
  kind: string;
  /** Null for a chat turn, and for a watcher run whose span carries no name. */
  watcherName: string | null;
  botName: string | null;
  times: number;
  /** The trace of the one started last. */
  traceId: string;
  lastAt: number; // epoch ms
}

/** The failed runs (a status that is neither empty nor `ok`) by kind, watcher and bot, the one started last first. */
export async function getFailedRuns(windowHours = 24): Promise<FailedRunsRow[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT CASE WHEN t.name LIKE 'watcher:%' THEN t.name ELSE 'chat' END AS kind,
           CASE WHEN t.name LIKE 'watcher:%' THEN t.attributes->>'watcherName' END AS watcher_name,
           t.bot_name, count(*)::int AS times,
           (array_agg(t.trace_id ORDER BY t.started_at DESC))[1] AS trace_id,
           max(t.started_at) AS last_at
    FROM traces t
    WHERE t.created_at >= now() - make_interval(hours => ${windowHours})
      AND lower(coalesce(t.status, '')) NOT IN ('ok', '')
      AND ${isRunFragment(sql)}
    GROUP BY 1, 2, 3
    -- The watchers of one tick start in the same millisecond.
    ORDER BY last_at DESC, kind, watcher_name, t.bot_name
  `;
  return rows.map((r) => ({
    kind: r.kind,
    watcherName: r.watcher_name ?? null,
    botName: r.bot_name ?? null,
    times: r.times,
    traceId: r.trace_id,
    lastAt: new Date(r.last_at).getTime(),
  }));
}

const MAX_FAILED_ROWS_PER_NAME = 3;

/** A finished run of a kind the completed-runs ring lists, read off its stamped span. */
export interface RecentAgentRunRow {
  traceId: string;
  /** `agentKind`, as `finishAgentRunTrace` stamped it. */
  kind: string;
  /** `agentName`, cleaned for jsonb (`jsonbSafeText`). */
  name: string;
  status: string;
  botName: string | null;
  startedAt: number; // epoch ms
  durationMs: number | null;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** An explicit `0` (subscription connectors) is a real value, distinct from null. */
  costUsd: number | null;
}

/**
 * The spans `finishAgentRunTrace` stamped, keyed on the stamp and not on
 * `parent_id IS NULL`: a `task:<type>` span is a child of its tick. The stamp lands
 * with the finish, so an unfinished run has none. Spend is read off the span itself,
 * which carries the whole run's total where a child `claude` span holds one call's.
 * The predicate is spelled like `idx_traces_agent_run`'s, or the index goes unused.
 *
 * A bot's failures under one name are capped here, before the limit: a goal whose send
 * fails is picked up again on every tick, so one outage would otherwise fill the read.
 */
export async function getRecentAgentRuns(limit = 40, windowHours = 48): Promise<RecentAgentRunRow[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT * FROM (
      SELECT trace_id, status, bot_name, started_at, duration_ms,
             attributes->>'agentKind'  AS agent_kind,
             attributes->>'agentName'  AS agent_name,
             COALESCE(attributes->>'agentModel', attributes->>'model') AS model,
             attributes->>'inputTokens'  AS input_tokens,
             attributes->>'outputTokens' AS output_tokens,
             attributes->>'costUsd'      AS cost_usd,
             ROW_NUMBER() OVER (
               PARTITION BY bot_name, attributes->>'agentName', status = 'error'
               ORDER BY started_at DESC
             ) AS nth
      FROM traces
      WHERE attributes ? 'agentKind'
        AND started_at >= now() - make_interval(hours => ${windowHours})
    ) stamped
    WHERE status <> 'error' OR nth <= ${MAX_FAILED_ROWS_PER_NAME}
    ORDER BY started_at DESC
    LIMIT ${limit}
  `;
  return rows.map((r) => ({
    traceId: r.trace_id,
    kind: r.agent_kind,
    name: r.agent_name,
    status: r.status,
    botName: r.bot_name ?? null,
    startedAt: new Date(r.started_at).getTime(),
    durationMs: r.duration_ms ?? null,
    model: (r.model as string | null) ?? null,
    inputTokens: r.input_tokens != null ? Number(r.input_tokens) : null,
    outputTokens: r.output_tokens != null ? Number(r.output_tokens) : null,
    costUsd: r.cost_usd != null ? Number(r.cost_usd) : null,
  }));
}

/** A `watcher:<type>` child span, feeding the `/agents` ETA estimator's watcher
 *  identity durations. Carries the two skip flags so the pure grouping step
 *  (`groupWatcherDurations`) can exclude no-op ticks — see `src/dashboard/agent-eta.ts`. */
export interface WatcherDurationRow {
  name: string; // `watcher:<type>`
  durationMs: number | null;
  quietHoursSkipped: boolean;
  skippedInFlight: boolean;
}

/**
 * Watcher child-span durations (`watcher:%`) over the last `windowDays`,
 * newest-first — the durable ETA source for watcher runs (survives a process
 * restart, unlike the in-memory completed-runs ring). Skip spans are NOT filtered
 * in SQL: the two `attributes ? '…'` flags are returned so the pure grouping step
 * (`groupWatcherDurations`) can exclude them (keeps that exclusion unit-testable).
 *
 * Windowed PER TYPE (`ROW_NUMBER() OVER (PARTITION BY name …)` capped at
 * `perTypeLimit`), NOT a single global `LIMIT` — otherwise a 5-min-interval
 * watcher would flood a weekly one out of the window within days. The cap sits a
 * bit above the pure layer's ~20 median cap so skip-span exclusion still leaves
 * enough real rows.
 */
export async function getWatcherRunDurations(windowDays = 30, perTypeLimit = 25): Promise<WatcherDurationRow[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT name, duration_ms, quiet_skip, inflight_skip
    FROM (
      SELECT name, duration_ms, started_at,
             (attributes ? 'quietHoursSkipped') AS quiet_skip,
             (attributes ? 'skippedInFlight')   AS inflight_skip,
             ROW_NUMBER() OVER (PARTITION BY name ORDER BY started_at DESC) AS rn
      FROM traces
      WHERE name LIKE 'watcher:%'
        AND duration_ms IS NOT NULL
        AND created_at >= now() - make_interval(days => ${windowDays})
    ) t
    WHERE rn <= ${perTypeLimit}
    ORDER BY name, started_at DESC
  `;
  return rows.map((r) => ({
    name: r.name as string,
    durationMs: r.duration_ms ?? null,
    quietHoursSkipped: r.quiet_skip === true,
    skippedInFlight: r.inflight_skip === true,
  }));
}

/** A recent extractor run, sourced from `haiku_usage`. */
export interface RecentExtractorRow {
  source: string; // 'memory' | 'goals' | 'schedule' | 'wiki_gardener_{cluster,triage,draft}'
  model: string | null;
  botName: string | null;
  inputTokens: number;
  outputTokens: number;
  createdAt: number; // epoch ms
}

/**
 * Recent extractor + gardener-Haiku calls — carries model + tokens + created_at,
 * the only completion signal these leave.
 *
 * Explicit allow-list, NOT a blanket un-filter. Recent is a per-kind
 * source-of-truth UNION (`RING_RECENT_KINDS`): watcher rows come from `traces`
 * (their tokens stamped on the watcher span — see `getRecentAgentTraces`), and
 * `task`/`reminder`/`briefing`/`knowledge-decompose` are deliberately excluded.
 * Pulling `watcher-*`/`task` from `haiku_usage` too would emit a SECOND Recent
 * row per run (the sources share no dedup key).
 *
 * The three `wiki_gardener_*` sources ARE included — the gardener uses
 * `callHaikuWithFallback`/`executeOneShot`, not the runner's spawnHaiku
 * telemetry, so its cluster/triage/draft tokens surface NOWHERE else. This is
 * NOT double-counting against the `gardener_drain` ring entry: that ring row
 * carries no tokens (see `startBacklogRun`), so it shows the drain run's duration
 * only, while these rows add the per-call token counts. The
 * weekly gardener's `watcher:wiki-gardener` trace row likewise carries no tokens
 * (gardener isn't wired to runner telemetry), so no token number is duplicated.
 *
 * `interest_profile` (the weekly profile distillation) and `wiki_remember`
 * (the /api/wiki/remember distill) are included on the same reasoning: they run
 * through `callHaikuWithFallback`, so `haiku_usage` is the only durable record
 * of their tokens. Its `kind:"profile"` registry run is NOT in
 * `RING_RECENT_KINDS`, so the ring row surfaces it live on Running only and
 * cannot double it up in Recent.
 */
export async function getRecentExtractorUsage(limit = 40, windowHours = 48): Promise<RecentExtractorRow[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT source, model, bot_name, input_tokens, output_tokens, created_at
    FROM haiku_usage
    WHERE source IN (
        'memory', 'goals', 'schedule',
        'wiki_gardener_cluster', 'wiki_gardener_triage', 'wiki_gardener_draft',
        'interest_profile', 'wiki_remember'
      )
      AND created_at >= now() - make_interval(hours => ${windowHours})
    ORDER BY created_at DESC
    LIMIT ${limit}
  `;
  return rows.map((r) => ({
    source: r.source as string,
    model: (r.model as string | null) ?? null,
    botName: (r.bot_name as string | null) ?? null,
    inputTokens: Number(r.input_tokens ?? 0),
    outputTokens: Number(r.output_tokens ?? 0),
    createdAt: new Date(r.created_at).getTime(),
  }));
}
