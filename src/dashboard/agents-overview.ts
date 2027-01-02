/**
 * Agents overview — server-side assembly of the `/agents` dashboard's
 * `running` · `upNext` · `recent` lists. Pure over its injected deps (modeled on
 * `assembleModelsOverview`): the route wires DB-backed + registry-backed
 * defaults, the test wires fabricated ones.
 *
 * Sources of truth:
 *   - `running`  — the AgentRun registry (`agentStatus.getAll()`, non-completed).
 *   - `upNext`   — `scheduled_tasks.next_run_at` (precomputed) + watchers, whose
 *                  next start is `computeWatcherNextRun`, the scheduler's own rule.
 *   - `recent`   — a UNION: chat + watcher trace spans keyed by span NAME (NOT
 *                  `parent_id IS NULL`), extractor `haiku_usage` rows, and the
 *                  ring kinds twice over, from the registry's completed-runs ring
 *                  and from the spans `finishAgentRunTrace` stamped, one row per
 *                  run (`assembleRingKinds`). The stamp is what outlives a restart.
 */

import type { AgentKind, AgentRun } from "../observability/agent-status.ts";
import { agentStatus } from "../observability/agent-status.ts";
import type { ScheduledTask, Watcher } from "../types.ts";
import { getAllScheduledTasks } from "../db/scheduled-tasks.ts";
import { getAllWatchers } from "../db/watchers.ts";
import { jsonbSafeText } from "../db/traces.ts";
import {
  getRecentAgentRuns,
  getRecentAgentTraces,
  getRecentExtractorUsage,
  getWatcherRunDurations,
  type RecentAgentRunRow,
  type RecentExtractorRow,
  type RecentTraceRow,
  type WatcherDurationRow,
} from "../db/agent-activity.ts";
import { buildRunEstimates } from "./agent-eta.ts";
import { computeWatcherNextRun } from "../watchers/schedule.ts";
import { getLog } from "../logging.ts";

/** Captured at module load (≈ server start). The `/agents` empty state reads this to
 *  say how long the process has been up. */
export const PROCESS_STARTED_AT = Date.now();

const log = getLog("dashboard", "agents");

/** Kinds the registry ring lists in Recent, beside their stamped spans. Every other
 *  kind has its own durable trace/usage row and no stamp, so taking it from the ring
 *  too would double-count. */
const RING_RECENT_KINDS: ReadonlySet<AgentKind> = new Set<AgentKind>([
  "gardener_drain",
  "capture",
  "research",
  "digest",
  "factcheck",
  "scheduled_task",
  "work_map",
  "decision_triage",
  "summary_compare",
]);

export interface UpNextEntry {
  kind: AgentKind;
  bot: string;
  name: string;
  /** Epoch ms of the next expected fire. May be in the past ⇒ "due now". */
  nextRunAt: number;
  /** Optional label ("queued for next tick", "due now"). */
  label?: string;
  sourcePage?: string;
}

export interface RecentEntry {
  kind: AgentKind;
  bot: string | null;
  name: string;
  /** Epoch ms the run finished. */
  finishedAt: number;
  durationMs?: number;
  status?: string;
  traceId?: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  /** Run cost in USD. Absent ⇒ unknown → the client renders a dash; an explicit
   *  `0` (subscription connectors) is kept and renders `$0.00`. Extractor rows
   *  (haiku_usage has no cost column) and gardener drains (no token/cost meta)
   *  are always absent here. */
  costUsd?: number;
}

export interface AgentsOverview {
  generatedAt: number;
  /** Epoch ms the muninn process started, for the empty state. */
  processStartedAt: number;
  running: AgentRun[];
  upNext: UpNextEntry[];
  recent: RecentEntry[];
  /**
   * Per-identity `expectedDurationMs` for the LIVE runs, keyed by
   * `estimateIdentity(kind, name)` (`src/dashboard/agent-eta.ts`). The SSE
   * `agent_runs` cards carry no estimate; the client looks each run up here.
   * Absent identity ⇒ no history ⇒ the card renders elapsed-only.
   */
  estimates: Record<string, number>;
  errors?: string[];
}

/** Injectable seams so the route test drives assembly without a live DB. */
export interface AgentsOverviewDeps {
  getRunning: () => AgentRun[];
  getCompletedRing: () => AgentRun[];
  getScheduledTasks: () => Promise<ScheduledTask[]>;
  getWatchers: () => Promise<Watcher[]>;
  getRecentTraces: () => Promise<RecentTraceRow[]>;
  getRecentAgentRuns: () => Promise<RecentAgentRunRow[]>;
  getRecentExtractors: () => Promise<RecentExtractorRow[]>;
  getWatcherDurations: () => Promise<WatcherDurationRow[]>;
}

export const DEFAULT_AGENTS_OVERVIEW_DEPS: AgentsOverviewDeps = {
  getRunning: () => agentStatus.getAll().filter((r) => !r.completed),
  getCompletedRing: () => agentStatus.getRecentCompleted(),
  getScheduledTasks: () => getAllScheduledTasks(),
  getWatchers: () => getAllWatchers(),
  getRecentTraces: () => getRecentAgentTraces(),
  getRecentAgentRuns: () => getRecentAgentRuns(),
  getRecentExtractors: () => getRecentExtractorUsage(),
  getWatcherDurations: () => getWatcherRunDurations(),
};

const RECENT_LIMIT = 40;
const UP_NEXT_LIMIT = 25;

// ── Recent mappers ────────────────────────────────────────────────────────────

function traceToRecent(r: RecentTraceRow): RecentEntry {
  const isWatcher = r.name.startsWith("watcher:");
  const finishedAt = r.startedAt + (r.durationMs ?? 0);
  return {
    kind: isWatcher ? "watcher" : "chat",
    bot: r.botName,
    name: isWatcher ? r.name.slice("watcher:".length) : "Chat turn",
    finishedAt,
    ...(r.durationMs != null ? { durationMs: r.durationMs } : {}),
    status: r.status,
    traceId: r.traceId,
    ...(r.model ? { model: r.model } : {}),
    // Token totals come off the root span's own attributes — watcher spans via the
    // runner, chat roots via message-processor's t.finish (externally-traced chat
    // turns skip the stamp and stay tokenless).
    ...(r.inputTokens != null ? { inputTokens: r.inputTokens } : {}),
    ...(r.outputTokens != null ? { outputTokens: r.outputTokens } : {}),
    // Preserve an explicit 0 (subscription connectors) — only null is "unknown".
    ...(r.costUsd != null ? { costUsd: r.costUsd } : {}),
  };
}

const GARDENER_SOURCE_LABELS: Record<string, string> = {
  wiki_gardener_cluster: "Gardener: cluster",
  wiki_gardener_triage: "Gardener: triage",
  wiki_gardener_draft: "Gardener: draft",
  interest_profile: "Interest profile",
};

function extractorToRecent(r: RecentExtractorRow): RecentEntry {
  return {
    kind: "extractor",
    bot: r.botName,
    name: GARDENER_SOURCE_LABELS[r.source] ?? `Extractor: ${r.source}`,
    finishedAt: r.createdAt,
    ...(r.model ? { model: r.model } : {}),
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
  };
}

function ringToRecent(r: AgentRun): RecentEntry {
  const finishedAt = r.completedAt ?? r.startedAt;
  return {
    kind: r.kind ?? "chat",
    bot: r.botName ?? null,
    name: r.name ?? kindLabel(r.kind),
    finishedAt,
    durationMs: Math.max(finishedAt - r.startedAt, 0),
    status: r.status ?? "ok",
    ...(r.traceId ? { traceId: r.traceId } : {}),
    ...(r.model ? { model: r.model } : {}),
    ...(r.inputTokens != null ? { inputTokens: r.inputTokens } : {}),
    ...(r.outputTokens != null ? { outputTokens: r.outputTokens } : {}),
    // Preserve an explicit 0 — only undefined is "unknown". Drains complete with
    // no meta (costUsd undefined ⇒ dash).
    ...(r.costUsd != null ? { costUsd: r.costUsd } : {}),
  };
}

function agentRunToRecent(r: RecentAgentRunRow): RecentEntry {
  return {
    kind: r.kind as AgentKind,
    bot: r.botName,
    name: r.name,
    finishedAt: r.startedAt + (r.durationMs ?? 0),
    ...(r.durationMs != null ? { durationMs: r.durationMs } : {}),
    status: r.status,
    traceId: r.traceId,
    ...(r.model ? { model: r.model } : {}),
    ...(r.inputTokens != null ? { inputTokens: r.inputTokens } : {}),
    ...(r.outputTokens != null ? { outputTokens: r.outputTokens } : {}),
    ...(r.costUsd != null ? { costUsd: r.costUsd } : {}),
  };
}

/** One run across the two sources. `traceId` alone is not enough: every task in a
 *  scheduler tick shares its tick's trace. The name is compared as the span stored it. */
function runKey(traceId: string, name: string): string {
  return `${traceId}\n${jsonbSafeText(name)}`;
}

/**
 * The Recent rows of the ring kinds, one per run. Where a run is in both the ring row
 * wins, with three things taken from the span: what the ring row lacks (a goal completes
 * with only a trace id), the model that ran (a task's ring row holds the configured one),
 * and an error (a goal completes its ring row before a last DB write that can throw).
 * A stamped span whose run is still live is left out, since a capture's root finishes
 * before its ingest does.
 *
 * ⚠️ A run in both sources is only constructible, never seen in a fresh process, and a
 * miss here is one run listed twice with no error anywhere.
 */
function assembleRingKinds(
  ring: AgentRun[],
  running: AgentRun[],
  stampedRuns: RecentAgentRunRow[],
): RecentEntry[] {
  // A blank title is dropped from the ring row's name, which then reads the kind's label.
  const agentRuns = stampedRuns.map((r) => ({ ...r, name: r.name || kindLabel(r.kind as AgentKind) }));
  const failedRuns = new Set(agentRuns.filter((r) => r.status === "error").map((r) => runKey(r.traceId, r.name)));
  // Same-titled tasks in one tick share a key, and nothing says which span is whose.
  const spansByRun = Map.groupBy(agentRuns, (r) => runKey(r.traceId, r.name));
  const ringRows = ring.filter((r) => RING_RECENT_KINDS.has(r.kind ?? "chat")).map(ringToRecent);
  const covered = new Set<string>();
  for (const row of ringRows) if (row.traceId) covered.add(runKey(row.traceId, row.name));
  for (const r of running) if (r.liveTraceId && r.name) covered.add(runKey(r.liveTraceId, r.name));
  return [
    ...ringRows.map((row) => {
      if (!row.traceId) return row;
      const key = runKey(row.traceId, row.name);
      const spans = spansByRun.get(key) ?? [];
      const span = spans.length === 1 ? spans[0]! : undefined;
      const merged: RecentEntry = span
        ? { ...agentRunToRecent(span), ...row, ...(span.model ? { model: span.model } : {}) }
        : row;
      return failedRuns.has(key) ? { ...merged, status: "error" } : merged;
    }),
    ...agentRuns.filter((r) => !covered.has(runKey(r.traceId, r.name))).map(agentRunToRecent),
  ];
}


// What a finished run with no name of its own is called. Kept by hand beside
// `JOB_KINDS` (views/components/status-chips.ts), whose words are shorter: a new
// AgentKind goes into both, and only there does the compiler ask for it.
function kindLabel(kind?: AgentKind): string {
  switch (kind) {
    case "gardener_drain": return "Gardener drain";
    case "capture": return "Capture job";
    case "research": return "Research";
    case "digest": return "Wiki digest";
    case "factcheck": return "Fact check";
    case "scheduled_task": return "Scheduled task";
    case "extractor": return "Extractor";
    case "watcher": return "Watcher";
    case "profile": return "Profile";
    case "work_map": return "Work map";
    case "decision_triage": return "Decision triage";
    case "summary_compare": return "Summary compare";
    default: return "Chat turn";
  }
}

// ── Assembly ──────────────────────────────────────────────────────────────────

/**
 * Assemble the full overview. Pure over its injected deps; each async source is
 * caught independently so one degraded source lands in `errors[]` rather than
 * failing the whole page (never a 5xx).
 */
export async function assembleAgentsOverview(
  deps: AgentsOverviewDeps = DEFAULT_AGENTS_OVERVIEW_DEPS,
  now: number = Date.now(),
): Promise<AgentsOverview> {
  const errors: string[] = [];

  const [tasks, watchers, traces, agentRuns, extractors, watcherDurations] = await Promise.all([
    deps.getScheduledTasks().catch((err) => {
      errors.push(`scheduled_tasks: ${err instanceof Error ? err.message : String(err)}`);
      return [] as ScheduledTask[];
    }),
    deps.getWatchers().catch((err) => {
      errors.push(`watchers: ${err instanceof Error ? err.message : String(err)}`);
      return [] as Watcher[];
    }),
    deps.getRecentTraces().catch((err) => {
      errors.push(`traces: ${err instanceof Error ? err.message : String(err)}`);
      return [] as RecentTraceRow[];
    }),
    deps.getRecentAgentRuns().catch((err) => {
      errors.push(`agent_runs: ${err instanceof Error ? err.message : String(err)}`);
      return [] as RecentAgentRunRow[];
    }),
    deps.getRecentExtractors().catch((err) => {
      errors.push(`haiku_usage: ${err instanceof Error ? err.message : String(err)}`);
      return [] as RecentExtractorRow[];
    }),
    deps.getWatcherDurations().catch((err) => {
      errors.push(`watcher_durations: ${err instanceof Error ? err.message : String(err)}`);
      return [] as WatcherDurationRow[];
    }),
  ]);

  const running = deps.getRunning();
  // A live watcher run's name is its DISPLAY name (`watcher.name || watcher.type`),
  // but the durable durations bucket by TYPE — map display → type so the lookup hits.
  const watcherTypeByName: Record<string, string> = {};
  for (const w of watchers) watcherTypeByName[w.name || w.type] = w.type;
  // ETA estimates for the live runs — watchers from the durable trace source,
  // everything else from the in-memory ring; a degraded watcher_durations source
  // just means watcher runs fall back to elapsed-only.
  const estimates = buildRunEstimates(running, deps.getCompletedRing(), watcherDurations, watcherTypeByName);

  // ---- upNext --------------------------------------------------------------
  const upNext: UpNextEntry[] = [];
  for (const t of tasks) {
    if (!t.enabled || t.nextRunAt == null) continue;
    upNext.push({ kind: "scheduled_task", bot: t.botName, name: t.title, nextRunAt: t.nextRunAt });
  }
  for (const w of watchers) {
    if (!w.enabled) continue;
    const { nextRunAt, label } = computeWatcherNextRun(w, now);
    upNext.push({
      kind: "watcher",
      bot: w.botName,
      name: w.name || w.type,
      nextRunAt,
      ...(label ? { label } : {}),
      ...(w.type === "wiki-gardener" || w.type === "consolidation-gardener"
        ? { sourcePage: "/wiki/gardener" }
        : {}),
    });
  }
  upNext.sort((a, b) => a.nextRunAt - b.nextRunAt);

  // ---- recent (union, per-kind source-of-truth) ----------------------------
  const recent: RecentEntry[] = [
    ...traces.map(traceToRecent),
    ...extractors.map(extractorToRecent),
    ...assembleRingKinds(deps.getCompletedRing(), running, agentRuns),
  ];
  recent.sort((a, b) => b.finishedAt - a.finishedAt);

  if (errors.length > 0) {
    log.warn("agents overview assembled with {count} degraded source(s)", { count: errors.length });
  }

  return {
    generatedAt: now,
    processStartedAt: PROCESS_STARTED_AT,
    running,
    upNext: upNext.slice(0, UP_NEXT_LIMIT),
    recent: recent.slice(0, RECENT_LIMIT),
    estimates,
    ...(errors.length > 0 ? { errors } : {}),
  };
}

export function _internalsForTest() {
  return { RING_RECENT_KINDS, kindLabel };
}
