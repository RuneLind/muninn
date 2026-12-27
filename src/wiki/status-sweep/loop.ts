/**
 * The status run's daily loop, on `createLoop`. It starts on the write owner
 * only, beside the work map loop, when `STATUS_SWEEP_BIN` names a file and
 * `STATUS_SWEEP_WIKIS` a wiki, the scheduler is on, the instance is not
 * readonly and the profile is not `nais`; a listed wiki that is not registered
 * or has a readonly root is skipped with a warning.
 *
 * Each tick asks the run-spacing rule (`spacing.ts`) for each covered wiki in
 * turn and runs the due ones one after another: `statusSweepDue` (no start of
 * any outcome in the last 30 min, then the work map's `workMapDue`: past
 * `WORK_MAP_HOUR` Europe/Oslo, no success in the last 20 h, fewer than two
 * failed or aborted starts since the day's hour; a timeout the machine slept
 * through is no failure here). A run in flight elsewhere, in this boot for
 * another wiki or in another process, ends the tick.
 *
 * A due run waits inside its tick until the machine has been awake for two
 * minutes (`AWAKE_BEFORE_RUN_MS`), however many short wakes that takes: a tick
 * comes every 10 minutes, so refusing until the next one could miss a short
 * morning. After each run in a row the machine slept through that day, the
 * wiki's next one needs twice as long awake, at most 32 minutes
 * (`statusSweepAwakeNeededMs`). A tick waits for the last two minutes of that
 * at most, and the wikis after it wait too; with more left it goes on to the
 * next wiki, and a later tick asks again. The wait records nothing. The minutes
 * awake count from the first tick after a sleep at the latest, also when that
 * tick runs nothing. A process just started counts from its start. Run now does
 * not go through the loop and never waits.
 */

import { statSync } from "node:fs";
import type { Config } from "../../config.ts";
import { getLog } from "../../logging.ts";
import { createLoop, type LoopHandle } from "../../utils/loop.ts";
import { AWAKE_BEFORE_RUN_MS, awakeWaitMs, watchAwake } from "../../utils/slept.ts";
import { isReadonlyWikiRoot, isWikiReadonly } from "../readonly.ts";
import { getWikiRegistry } from "../registry-memo.ts";
import { getWikiIndex } from "../store.ts";
import {
  abortableSleep,
  abortStatusSweepRuns,
  armStatusSweepRuns,
  decideStatusSweepRequest,
  OPEN_PLAN_STATUSES,
  startStatusSweepRun,
  statusSweepCoverage,
  statusSweepOff,
  type StatusSweepDeps,
} from "./run.ts";
import { statusSweepAwakeNeededMs } from "./spacing.ts";
import { fileStatusSweepStore } from "./state.ts";

export { STATUS_SWEEP_RESTART_SPACING_MS, statusSweepDue } from "./spacing.ts";

const log = getLog("wiki", "status-sweep");

/** How often the loop checks whether a wiki is due; a check reads each listed wiki's small state file. */
export const STATUS_SWEEP_TICK_MS = 10 * 60_000;
/** The first check after boot. */
export const STATUS_SWEEP_FIRST_DELAY_MS = 2 * 60_000;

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
  const awakeFor = deps.awakeFor ?? watchAwake();
  /** Resolves once the machine has been awake long enough for the wiki's run, or at the stop: `waited` when that
   *  took a wait, `later` when more than two minutes are left, also after a sleep during the wait. */
  const awakeEnough = async (wiki: string, signal: AbortSignal): Promise<"now" | "waited" | "later"> => {
    for (let waited = false; ; waited = true) {
      const needed = statusSweepAwakeNeededMs(await deps.store.read(wiki), deps.now(), deps.config.hour);
      const left = awakeWaitMs(awakeFor(), needed);
      if (left === 0 || signal.aborted) return waited ? "waited" : "now";
      if (left > AWAKE_BEFORE_RUN_MS) return "later";
      await (deps.sleep ?? abortableSleep)(left, signal);
    }
  };
  const previous = handle;
  handle = createLoop({
    name: "Status run",
    intervalMs: STATUS_SWEEP_TICK_MS,
    firstDelayMs: STATUS_SWEEP_FIRST_DELAY_MS,
    log,
    after: previous,
    ...(opts.timers ? { timers: opts.timers } : {}),
    // Every tick looks at the clocks, also one skipped or with no wiki due: the count starts at the first look.
    onSkip: () => void awakeFor(),
    run: async (signal) => {
      awakeFor();
      for (const wiki of wikis) {
        if (signal.aborted) return;
        // A `--watch` restart leaves its run's child running with its start
        // recorded; the next boot's first tick comes 2 min later. Whichever run
        // of this process first reaches its spawn check (a due wiki here, or a
        // Run now) kills that child before its own starts (`spacing.ts`, row 7).
        let d = await decideStatusSweepRequest({ kind: "tick", wiki }, deps);
        if (d.verdict === "not-due") continue;
        const awake = await awakeEnough(wiki, signal);
        if (signal.aborted) return;
        if (awake === "later") continue;
        // A Run now may have started or ended during the wait: ask again.
        if (awake === "waited") {
          d = await decideStatusSweepRequest({ kind: "tick", wiki }, deps);
          if (d.verdict === "not-due") continue;
        }
        // A run in flight for another wiki, here or in another process: the next tick tries again.
        if (d.verdict === "busy" || d.verdict === "cooldown") return;
        const started = startStatusSweepRun(wiki, deps, signal);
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
