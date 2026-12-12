/**
 * The status run's daily loop, on `createLoop`. It starts on the write owner
 * only, beside the work map loop, when `STATUS_SWEEP_BIN` names a file and
 * `STATUS_SWEEP_WIKIS` a wiki, the scheduler is on, the instance is not
 * readonly and the profile is not `nais`; a listed wiki that is not registered
 * or has a readonly root is skipped with a warning.
 *
 * Each tick reads every covered wiki's state and runs the due ones one after
 * another (the run gap in `run.ts` spaces their children), by the work map's
 * due rule (`workMapDue`): past `WORK_MAP_HOUR` (Europe/Oslo), no success in
 * the last 20 h, and fewer than two failed or aborted starts since the day's
 * hour; and no start of any outcome in the last 30 min.
 */

import { statSync } from "node:fs";
import type { Config } from "../../config.ts";
import { getLog } from "../../logging.ts";
import { createLoop, type LoopHandle } from "../../utils/loop.ts";
import { isReadonlyWikiRoot, isWikiReadonly } from "../readonly.ts";
import { getWikiRegistry } from "../registry-memo.ts";
import { getWikiIndex } from "../store.ts";
import { workMapDue } from "../work-map/loop.ts";
import type { WorkMapState } from "../work-map/state.ts";
import {
  abortStatusSweepRuns,
  armStatusSweepRuns,
  OPEN_PLAN_STATUSES,
  startStatusSweepRun,
  statusSweepCoverage,
  statusSweepOff,
  type StatusSweepDeps,
} from "./run.ts";
import { fileStatusSweepStore, type StatusSweepState } from "./state.ts";

const log = getLog("wiki", "status-sweep");

/** How often the loop checks whether a wiki is due; a check reads two small files. */
export const STATUS_SWEEP_TICK_MS = 10 * 60_000;
/** The first check after boot. */
export const STATUS_SWEEP_FIRST_DELAY_MS = 2 * 60_000;

/** No new start this soon after the last one, whatever its outcome. A
 *  `--watch` restart leaves the run's child running with its start recorded,
 *  and the next boot's first check comes 2 min later; each start spends ~400
 *  GraphQL calls. (The next child for any wiki first kills that leftover
 *  child: `run.ts`.) */
export const STATUS_SWEEP_RESTART_SPACING_MS = 30 * 60_000;

/**
 * Is `state`'s wiki due? Not within `STATUS_SWEEP_RESTART_SPACING_MS` of the
 * last start; otherwise the work map's due rule, with a success or partial run
 * `ok` and a failed or aborted one `failed`: an aborted start spent its GitHub
 * calls as a failure does, so both share the two-a-day cap.
 */
export function statusSweepDue(state: StatusSweepState | null, nowMs: number, hour: number): { due: boolean; why: string } {
  const lastStart = state?.attempts.reduce((max, a) => Math.max(max, a.startedAt), -Infinity) ?? -Infinity;
  // Either side of now: a start in the future (the clock moved back) holds no longer than the spacing.
  if (Math.abs(nowMs - lastStart) < STATUS_SWEEP_RESTART_SPACING_MS) return { due: false, why: "a run started in the last 30 min" };
  const asWorkMap: WorkMapState | null = state && {
    wiki: state.wiki,
    ...(state.lastSuccessAt !== undefined ? { lastSuccessAt: state.lastSuccessAt } : {}),
    attempts: state.attempts.map((a) => ({ at: a.startedAt, outcome: a.outcome === "success" || a.outcome === "partial" ? ("ok" as const) : ("failed" as const) })),
  };
  return workMapDue(asWorkMap, nowMs, hour);
}

/** Is there a regular file at `abs`? A directory is not the script. */
export function isRegularFile(abs: string): boolean {
  try {
    return statSync(abs).isFile();
  } catch {
    return false;
  }
}

/** A wiki's open plan pages from its index, `.md` and `.mdx`, as relPaths. */
export async function openPlanPages(root: string): Promise<string[]> {
  const index = await getWikiIndex({ root });
  if (!index) throw new Error("no index");
  return index.pages
    .filter((p) => p.plan_status !== undefined && OPEN_PLAN_STATUSES.has(p.plan_status) && /\.mdx?$/i.test(p.relPath))
    .map((p) => p.relPath)
    .sort();
}

/** The deps a real instance uses. */
export function realStatusSweepDeps(config: Config): StatusSweepDeps {
  return {
    config: {
      bin: config.statusSweepBin,
      wikis: config.statusSweepWikis,
      profile: config.profile,
      schedulerEnabled: config.schedulerEnabled,
      hour: config.workMapHour,
      port: config.dashboardPort,
      host: process.env.DASHBOARD_HOST,
      jiraDir: config.wikiJiraSnapshotDir,
    },
    now: Date.now,
    registry: getWikiRegistry,
    binExists: isRegularFile,
    openPlans: (entry) => openPlanPages(entry.root),
    store: fileStatusSweepStore(),
  };
}

let depsMemo: { config: Config; deps: StatusSweepDeps } | null = null;
/** One deps object per config, shared by the loop and the routes, so both
 *  write through one store. */
export function statusSweepDepsFor(config: Config): StatusSweepDeps {
  if (depsMemo?.config !== config) depsMemo = { config, deps: realStatusSweepDeps(config) };
  return depsMemo.deps;
}

let handle: LoopHandle | null = null;

/**
 * Start the loop; returns the covered wikis, or [] when it did not start. A
 * second start while the loop runs is a no-op.
 */
export function startStatusSweepLoop(
  config: Config,
  opts: { deps?: StatusSweepDeps; timers?: Parameters<typeof createLoop>[0]["timers"] } = {},
): string[] {
  if (handle && !handle.state().stopped) return [];
  const deps = opts.deps ?? statusSweepDepsFor(config);
  const off = statusSweepOff(deps.config, deps.isReadonly ?? isWikiReadonly, deps.binExists);
  if (off) {
    if (off.kind === "nais") log.warn("Status run loop off: MUNINN_PROFILE=nais (STATUS_SWEEP_WIKIS={wikis})", { wikis: deps.config.wikis.join(",") });
    else if (off.kind !== "unset") log.info("Status run loop off: {why}", { why: off.why });
    return [];
  }
  const coverage = statusSweepCoverage(deps.config.wikis, deps.registry(), deps.isReadonlyRoot ?? isReadonlyWikiRoot);
  for (const { wiki, reason } of coverage.skipped) log.warn("Status run: {wiki}: {reason} — skipped", { wiki, reason });
  const wikis = coverage.covered.map((e) => e.name);
  if (wikis.length === 0) return [];

  armStatusSweepRuns();
  const previous = handle;
  handle = createLoop({
    name: "Status run",
    intervalMs: STATUS_SWEEP_TICK_MS,
    firstDelayMs: STATUS_SWEEP_FIRST_DELAY_MS,
    log,
    after: previous,
    ...(opts.timers ? { timers: opts.timers } : {}),
    run: async (signal) => {
      for (const wiki of wikis) {
        if (signal.aborted) return;
        if (!statusSweepDue(await deps.store.read(wiki), deps.now(), deps.config.hour).due) continue;
        const started = startStatusSweepRun(wiki, deps, signal);
        // A Run now for another wiki holds the single flight: the next tick tries again.
        if ("busy" in started) return;
        await started.flight.promise;
      }
    },
  });
  handle.start();
  return wikis;
}

/** Stop the loop and abort any run in flight, the route's included: its
 *  child's process group is killed. Resolves once both have settled. */
export async function stopStatusSweepLoop(): Promise<void> {
  const runs = abortStatusSweepRuns();
  await Promise.allSettled([handle?.stop(), ...runs]);
}
