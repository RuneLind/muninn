/**
 * The work map's process-wide loop, shaped like the Stale check's confirm loop
 * (`startStaleConfirmLoop`), not a watcher: a watcher type needs a migration, a
 * bot binding and a quiet-hours exemption.
 *
 * It starts only when `WORK_MAP_WIKIS` names a wiki, the scheduler is on, the
 * instance is not readonly and the profile is not `nais`, and it skips a wiki
 * whose root is in `WIKI_READONLY_ROOTS`. A 60 s tick compares the clock with
 * the previous tick, because timers stop while a Mac sleeps: it checks about
 * two minutes after boot (the first tick, at 60 s, is too early, see below),
 * then whenever an hour of wall time has passed since the last check or the gap
 * shows the machine woke. A refusal right after a wake (the tailnet may still be
 * down) retries after 5 minutes, up to three times, before falling back to hourly.
 *
 * No check starts until the machine has been awake for two minutes
 * (`AWAKE_BEFORE_RUN_MS`): macOS wakes for seconds at a time at night, and a run
 * started there times out at the next wake. The check waits for a later tick,
 * and nothing is recorded. A process just started counts from its start. The
 * wait holds the loop only: a run by hand starts at once.
 *
 * A run the machine slept through costs no try, so its bound is a longer wait:
 * after each in a row that day the wiki's next run needs twice as long awake,
 * 4, 8, 16 and at most 32 minutes (`workMapAwakeNeededMs`). The check goes on
 * to the next wiki, and the tick that is awake long enough for the shortest such
 * wait checks the wikis again, in the list's order, so an areas map still
 * follows its work map. That extra check is not an ordinary one (boot, wake,
 * hourly, wake retry): it skips a wiki with a counted failure the last ordinary
 * check had not seen, which keeps its second try for the next ordinary check. It
 * asks a refused wiki again, and leaves a planned wake retry as it is.
 *
 * A check runs a wiki that is past `WORK_MAP_HOUR` (Europe/Oslo) and has no
 * successful run in the last 20 h. A refusal costs nothing and retries on the
 * next check; a run that failed after the model call retries once, then waits
 * for the next day's hour. A timeout the machine slept through is no such
 * failure (`countsAsTry`). An areas wiki also runs when its work wiki has a newer
 * map than the one its own was built from (`areasMapBehind`; no model call).
 *
 * A themes map is followed by its story run (`theme-story-run.ts`), which no check waits for.
 *
 * The decision triage's nightly pass is started by the same tick and awaited by
 * nothing in it: its own in-flight guard (shared with Run now), hourly check, state and failure count, so
 * neither loop's stall, retry or refusal reaches the other. A refused pass waits
 * for its next hourly check; it has no wake retries.
 *
 * The page map's placing (`page-map-run.ts`) is started the same way, once a day
 * for each wiki of `WIKI_PAGE_MAPS`. One that never ends is given up after
 * `PAGE_MAP_BOUND_MS`, a failed try. What it has done today is kept in memory: a
 * second run the same day changes nothing.
 */

import path from "node:path";
import type { Config } from "../../config.ts";
import { getLog } from "../../logging.ts";
import { awakeNeededMs, awakeWaitMs, watchAwake } from "../../utils/slept.ts";
import { triageLoopDepsFor, tryHoldTriagePass, type TriageLoopDeps } from "../decision-triage/loop-deps.ts";
import { isReadonlyWikiRoot, isWikiReadonly } from "../readonly.ts";
import { getWikiRegistry } from "../registry-memo.ts";
import type { WikiRegistryEntry } from "../registry.ts";
import { getWikiIndex } from "../store.ts";
import { areasMapBehind } from "./areas-run.ts";
import { readFileState } from "./earlier.ts";
import { realGhCheckDeps } from "./gh-check.ts";
import { realWarmInputDeps } from "./inputs.ts";
import {
  abortWorkMapRuns,
  armWorkMapRuns,
  realWorkMapModel,
  startWorkMapRun,
  WIKI_READER_FILE,
  type WorkMapRunDeps,
  type WorkMapRunResult,
} from "./run.ts";
import { sourceFactsDeps } from "./theme-facts.ts";
import { runPageMap, warnPageMapWikis, type PageMapResult } from "./page-map-run.ts";
import { warnThemeStoryWikis } from "./theme-story-run.ts";
import { countsAsTry, fileStateStore, fileStoryTries, WORK_MAP_MODEL_FAILURES_PER_DAY, type WorkMapState } from "./state.ts";

const log = getLog("wiki", "work-map");

/** One triage pass's wall clock. A real pass is a call or two of about a minute
 *  each; the sum of its inner bounds on today's cards is about an hour. */
export const TRIAGE_PASS_BOUND_MS = 2 * 60 * 60_000;

export const WORK_MAP_TICK_MS = 60_000;
export const WORK_MAP_CHECK_INTERVAL_MS = 60 * 60_000;
/** A gap between ticks longer than this means the machine slept. */
export const WORK_MAP_WAKE_GAP_MS = 5 * 60_000;
export const WORK_MAP_WAKE_RETRY_MS = 5 * 60_000;
export const WORK_MAP_WAKE_RETRIES = 3;
/** Failed tries of the page map's placing before it waits for tomorrow. */
export const PAGE_MAP_TRIES_PER_DAY = 3;
/** One placing's wall clock: a night of 15 new pages took 10 seconds. */
export const PAGE_MAP_BOUND_MS = 15 * 60_000;
/** A success this recent means the wiki is done for the day. */
export const WORK_MAP_FRESH_MS = 20 * 60 * 60_000;

const OSLO_CLOCK = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Oslo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function osloWall(ms: number): { date: string; minutes: number } {
  const p = Object.fromEntries(OSLO_CLOCK.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

/**
 * The first instant of today's Oslo date whose wall clock reads `hour`:00 or
 * later, or null when that is after `nowMs`. On the fall-back day an hour that
 * happens twice resolves to its first occurrence; on the spring-forward day an
 * hour that never happens resolves to the moment the clock skips past it.
 */
export function todaysHourMs(nowMs: number, hour: number): number | null {
  const today = osloWall(nowMs).date;
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  const wallAsUtc = Date.UTC(y, m - 1, d, hour);
  // Oslo is UTC+1 or UTC+2, so the boundary is one of these two instants.
  const boundary = [wallAsUtc - 2 * 3_600_000, wallAsUtc - 3_600_000].find((ms) => {
    const w = osloWall(ms);
    return w.date === today && w.minutes >= hour * 60;
  });
  if (boundary === undefined || boundary > nowMs) return null;
  return boundary;
}

/** Is `wiki` due for a run now, given its state file? */
export function workMapDue(state: WorkMapState | null, nowMs: number, hour: number): { due: boolean; why: string } {
  const boundary = todaysHourMs(nowMs, hour);
  if (boundary === null) return { due: false, why: "before the day's hour" };
  const last = state?.lastSuccessAt;
  if (last !== undefined && nowMs - last < WORK_MAP_FRESH_MS) return { due: false, why: "a success in the last 20 h" };
  const since = Math.max(boundary, last ?? -Infinity);
  const modelFailures = (state?.attempts ?? []).filter((a) => countsAsTry(a) && a.at >= since).length;
  if (modelFailures >= WORK_MAP_MODEL_FAILURES_PER_DAY) return { due: false, why: "failed twice after the model call today" };
  return { due: true, why: "due" };
}

/** How long the machine must have been awake for the wiki's next run: longer after each run today it
 *  slept through, counted back to the last that ended another way. A refusal is no run (it made no
 *  model call), so it does not end the count: a flaky tailnet would otherwise reset it at every wake. */
export function workMapAwakeNeededMs(state: WorkMapState | null, nowMs: number, hour: number): number {
  const boundary = todaysHourMs(nowMs, hour) ?? Infinity;
  const today = (state?.attempts ?? []).filter((a) => a.at >= boundary && a.outcome !== "refused");
  const other = today.findIndex((a) => !a.slept);
  return awakeNeededMs(other === -1 ? today.length : other);
}

/** Why the loop does not start, before any wiki is looked at; null when it may.
 *  `isReadonly` is read last, only when the rest pass. */
export function workMapLoopOff(
  config: Pick<Config, "schedulerEnabled" | "workMapWikis" | "profile">,
  isReadonly: () => boolean,
): { kind: "unset" | "nais" | "scheduler" | "readonly"; why: string } | null {
  if (config.workMapWikis.length === 0) return { kind: "unset", why: "WORK_MAP_WIKIS is not set" };
  if (config.profile === "nais") return { kind: "nais", why: "the profile is nais" };
  if (!config.schedulerEnabled) return { kind: "scheduler", why: "SCHEDULER_ENABLED is off" };
  if (isReadonly()) return { kind: "readonly", why: "the instance is readonly" };
  return null;
}

/** The listed wikis the loop covers (registered, no readonly root) in the list's order, and the rest with why. */
export function workMapCoverage(
  listed: readonly string[],
  registry: readonly WikiRegistryEntry[],
  isReadonlyRoot: (root: string) => boolean,
): { covered: string[]; skipped: { wiki: string; reason: string }[] } {
  const byName = new Map(registry.map((e) => [e.name.toLowerCase(), e]));
  const out = { covered: [] as string[], skipped: [] as { wiki: string; reason: string }[] };
  for (const name of new Set(listed.map((n) => n.toLowerCase()))) {
    const entry = byName.get(name);
    if (!entry) out.skipped.push({ wiki: name, reason: "not a registered wiki" });
    else if (isReadonlyRoot(entry.root)) out.skipped.push({ wiki: entry.name, reason: "a readonly root (WIKI_READONLY_ROOTS)" });
    else out.covered.push(entry.name);
  }
  return out;
}

export interface WorkMapLoopDeps {
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  /** How long the machine has been awake, ms (`watchAwake`); default one started with the loop. */
  awakeFor?: () => number;
  /** A file's text, or null: `areasMapBehind`'s reads; default the real files. */
  readText?: (abs: string) => Promise<string | null>;
  readState: (wiki: string) => Promise<WorkMapState | null>;
  run: (wiki: string, signal: AbortSignal) => Promise<WorkMapRunResult>;
  registry: () => readonly WikiRegistryEntry[];
  isReadonly?: () => boolean;
  isReadonlyRoot?: (root: string) => boolean;
  /** The decision triage's half of a check; absent, it stays off. */
  triage?: TriageLoopDeps;
  /** The page map's placing for the wikis it names; absent, it stays off. */
  pageMaps?: { wikis: readonly string[]; run: (wiki: string, signal: AbortSignal) => Promise<PageMapResult> };
}

const readTextOrNull = async (abs: string): Promise<string | null> => {
  try {
    return await Bun.file(abs).text();
  } catch {
    return null;
  }
};

/** The run deps a real instance uses, from its config. */
export function realWorkMapRunDeps(config: Config): WorkMapRunDeps {
  const state = fileStateStore();
  const model = realWorkMapModel(config);
  return {
    config: {
      workMapWikis: config.workMapWikis,
      workMapModel: config.workMapModel,
      ...(config.workMapEffort ? { workMapEffort: config.workMapEffort } : {}),
      schedulerEnabled: config.schedulerEnabled,
      profile: config.profile,
      jiraSnapshotDir: config.wikiJiraSnapshotDir,
    },
    now: Date.now,
    registry: getWikiRegistry,
    inputs: realWarmInputDeps(),
    readText: readTextOrNull,
    exists: (abs) => Bun.file(abs).exists(),
    readStored: readFileState,
    model,
    state,
    ghCheck: realGhCheckDeps(),
    stories: {
      wikis: config.themeStoryWikis,
      model: config.workMapModel,
      callModel: model,
      now: Date.now,
      pages: async (root) => (await getWikiIndex({ root }))?.pages ?? null,
      readText: readTextOrNull,
      readStored: readFileState,
      docs: sourceFactsDeps(config.knowledgeApiUrl),
      tries: fileStoryTries(),
    },
  };
}

let runDepsMemo: { config: Config; deps: WorkMapRunDeps } | null = null;
/** One run-deps object per config, shared by the loop and the routes, so both
 *  write through one state store. */
export function workMapRunDepsFor(config: Config): WorkMapRunDeps {
  if (runDepsMemo?.config !== config) runDepsMemo = { config, deps: realWorkMapRunDeps(config) };
  return runDepsMemo.deps;
}

export function realLoopDeps(config: Config): WorkMapLoopDeps {
  const runDeps = workMapRunDepsFor(config);
  return {
    now: Date.now,
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref?.();
      return t;
    },
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    readState: (wiki) => runDeps.state.read(wiki),
    run: (wiki, signal) => startWorkMapRun(wiki, runDeps, signal).promise,
    registry: getWikiRegistry,
    triage: triageLoopDepsFor(config) ?? undefined,
    pageMaps: {
      wikis: config.pageMapWikis,
      run: async (wiki, signal) => {
        const entry = getWikiRegistry().find((e) => e.name === wiki);
        if (!entry) return { outcome: "failed", reason: "not a registered wiki" };
        return runPageMap(
          entry,
          {
            now: Date.now,
            index: (root) => getWikiIndex({ root }),
            readText: readTextOrNull,
            readStored: readFileState,
            // Loaded at the first new page: the routes that import this file need no model library.
            embed: async (text) => (await import("../../ai/embeddings.ts")).generateEmbedding(text),
          },
          signal,
        );
      },
    },
  };
}

let timer: unknown = null;
let stopped = true;
let generation = 0;
let loopAbort: AbortController | null = null;
let checking: Promise<void> | null = null;
let activeDeps: WorkMapLoopDeps | null = null;
let triageWork: Promise<void> | null = null;
let pageMapWork: Promise<void> | null = null;

/**
 * Start the loop; returns the covered wikis, or [] when it did not start. A
 * second start while the loop runs is a no-op. Each listed name it cannot
 * cover logs one warning.
 */
export function startWorkMapLoop(
  config: Pick<Config, "schedulerEnabled" | "workMapWikis" | "workMapHour" | "profile"> & Partial<Config>,
  opts: { deps?: WorkMapLoopDeps } = {},
): string[] {
  if (!stopped) return [];
  /** The loop is not starting: a set triage variable would otherwise say nothing. */
  const off = (why: string): string[] => {
    if (config.decisionTriageRepoRoots) log.warn("Decision triage off: DECISION_TRIAGE_REPO_ROOTS is set, but {why}", { why });
    return [];
  };
  const listed = config.workMapWikis.join(",");
  let made: WorkMapLoopDeps | null = null;
  // Built only past the nais gate, as before: the real deps log the triage's own state.
  const depsNow = () => (made ??= opts.deps ?? realLoopDeps(config as Config));
  const checkStoryWikis = () =>
    void warnThemeStoryWikis(config.themeStoryWikis ?? [], config.workMapWikis, () => depsNow().registry(), (root) => readFileState(path.join(root, WIKI_READER_FILE))).catch((err) => log.warn("WIKI_THEME_STORIES could not be checked: {error}", { error: err instanceof Error ? err.message : String(err) }));
  const gate = workMapLoopOff(config, () => (depsNow().isReadonly ?? isWikiReadonly)());
  const checkPageMapWikis = () =>
    void warnPageMapWikis(config.pageMapWikis ?? [], gate?.why ?? null, config.workMapWikis, {
      registry: () => depsNow().registry(),
      isReadonlyRoot: (root) => (depsNow().isReadonlyRoot ?? isReadonlyWikiRoot)(root),
      readStored: readFileState,
    }).catch((err) => log.warn("WIKI_PAGE_MAPS could not be checked: {error}", { error: err instanceof Error ? err.message : String(err) }));
  checkPageMapWikis();
  if (gate) {
    if (gate.kind === "nais") log.warn("Work map loop off: MUNINN_PROFILE=nais (WORK_MAP_WIKIS={wikis})", { wikis: listed });
    else if (gate.kind === "unset") checkStoryWikis();
    else log.info("Work map loop off: {why} (WORK_MAP_WIKIS={wikis})", { why: gate.why, wikis: listed });
    return off(gate.why);
  }
  const deps = depsNow();
  const coverage = workMapCoverage(config.workMapWikis, deps.registry(), deps.isReadonlyRoot ?? isReadonlyWikiRoot);
  for (const { wiki, reason } of coverage.skipped) log.warn("Work map: {wiki}: {reason} — skipped", { wiki, reason });
  checkStoryWikis();
  const wikis = coverage.covered;
  if (wikis.length === 0) return off("WORK_MAP_WIKIS names no wiki the work map can cover");

  armWorkMapRuns();
  stopped = false;
  activeDeps = deps;
  const gen = ++generation;
  const live = () => !stopped && gen === generation;
  const ac = new AbortController();
  loopAbort = ac;
  const hour = config.workMapHour;
  let lastTick: number | null = null;
  let lastCheck: number | null = null;
  let wakeRetriesLeft = 0;
  let nextWakeRetryAt: number | null = null;
  let pendingWake = false;
  const awakeFor = deps.awakeFor ?? watchAwake();
  /** Awake long enough for a run? Asked at every tick, so a sleep is seen at the first one after it. */
  const awakeEnough = (neededMs?: number) => awakeWaitMs(awakeFor(), neededMs) === 0;
  /** The shortest wait the last check left behind (`workMapAwakeNeededMs`), or null: an extra check follows it. */
  let shortestWaitMs: number | null = null;
  /** Each wiki's newest counted failure when the last ordinary check reached it. A newer one, Run now's too, waits for the next. */
  const failureSeen = new Map<string, number | undefined>();
  const areasBehind = (wiki: string): Promise<boolean> => {
    const entry = deps.registry().find((e) => e.name.toLowerCase() === wiki.toLowerCase());
    return entry ? areasMapBehind(entry.root, deps.registry(), deps.readText ?? readTextOrNull) : Promise.resolve(false);
  };

  const schedule = () => {
    if (!live()) return;
    timer = deps.setTimer(tick, WORK_MAP_TICK_MS);
  };
  let lastTriageCheck: number | null = null;
  /** The triage's hourly check, started and not awaited: see the header. It holds the
   *  pass single-flight Run now shares; while a click holds it the check is skipped and
   *  tried again on the next tick. The bound and the stop only abort: the hold ends when
   *  the check's own promise settles, so two passes never write one log at once. */
  const startTriage = () => {
    const triage = deps.triage;
    const started = deps.now();
    if (!triage || (lastTriageCheck !== null && started - lastTriageCheck < WORK_MAP_CHECK_INTERVAL_MS)) return;
    const release = tryHoldTriagePass();
    if (!release) return;
    lastTriageCheck = started;
    const bound = new AbortController();
    const signal = AbortSignal.any([ac.signal, bound.signal]);
    let running: string | null = null;
    let timedOut = false;
    const work = (async () => {
      for (const wiki of await triage.wikis(wikis)) {
        if (signal.aborted) return;
        await triage.beforeCheck(wiki, deps.now());
        if (!workMapDue(await triage.readState(wiki), deps.now(), hour).due) continue;
        // The bound may have fired during those awaits: an aborted signal starts no pass.
        if (signal.aborted) return;
        running = wiki;
        await triage.run(wiki, signal);
        running = null;
      }
    })().catch((err) => log.warn("Decision triage check failed: {error}", { error: err instanceof Error ? err.message : String(err) }));
    const fail = (wiki: string, error: string) =>
      triage.recordFailed(wiki, error).catch((err) => log.warn("Decision triage: could not record {wiki}'s timeout: {error}", { wiki, error: err instanceof Error ? err.message : String(err) }));
    const expiry = deps.setTimer(() => {
      timedOut = true;
      bound.abort();
      const error = `the pass timed out after ${TRIAGE_PASS_BOUND_MS} ms`;
      log.warn("Decision triage: {error} ({wiki})", { error, wiki: running ?? "no wiki running" });
      if (running) void fail(running, error);
    }, TRIAGE_PASS_BOUND_MS);
    ac.signal.addEventListener("abort", () => deps.clearTimer(expiry), { once: true });
    triageWork = work;
    void work.finally(() => {
      if (triageWork === work) triageWork = null;
      release();
      if (!timedOut) deps.clearTimer(expiry);
    });
  };
  let lastPageMapCheck: number | null = null;
  /** Tries each wiki's placing has left on a day: none once it has run. */
  const pageMapTries = new Map<string, { day: string; left: number }>();
  /** The page map's hourly check, started and not awaited. The stop waits for it. A placing past
   *  its bound counts as a failed try and holds nothing back; its aborted signal keeps it from writing. */
  const startPageMaps = () => {
    const maps = deps.pageMaps;
    const started = deps.now();
    if (!maps || pageMapWork || (lastPageMapCheck !== null && started - lastPageMapCheck < WORK_MAP_CHECK_INTERVAL_MS)) return;
    lastPageMapCheck = started;
    const named = new Set(maps.wikis.map((w) => w.toLowerCase()));
    const work = (async () => {
      for (const wiki of wikis.filter((w) => named.has(w.toLowerCase()))) {
        if (ac.signal.aborted) return;
        if (todaysHourMs(deps.now(), hour) === null) return;
        const day = osloWall(deps.now()).date;
        const seen = pageMapTries.get(wiki);
        const left = seen?.day === day ? seen.left : PAGE_MAP_TRIES_PER_DAY;
        if (left === 0) continue;
        let res: PageMapResult;
        const bound = new AbortController();
        const late = Promise.withResolvers<PageMapResult>();
        const expiry = deps.setTimer(() => {
          late.resolve({ outcome: "failed", reason: `it was given up after ${PAGE_MAP_BOUND_MS / 60_000} minutes` });
          bound.abort();
        }, PAGE_MAP_BOUND_MS);
        const clear = () => deps.clearTimer(expiry);
        ac.signal.addEventListener("abort", clear, { once: true });
        try {
          res = await Promise.race([maps.run(wiki, AbortSignal.any([ac.signal, bound.signal])), late.promise]);
        } catch (err) {
          res = { outcome: "failed", reason: err instanceof Error ? err.message : String(err) };
        } finally {
          clear();
        }
        if (res.outcome === "failed") log.warn("Page map of {wiki}: nothing was placed: {reason}", { wiki, reason: res.reason });
        pageMapTries.set(wiki, { day, left: res.outcome === "ok" ? 0 : left - 1 });
      }
    })();
    pageMapWork = work;
    void work.finally(() => {
      if (pageMapWork === work) pageMapWork = null;
    });
  };
  const check = async (reason: "boot" | "wake" | "hourly" | "wake-retry" | "waited") => {
    if (reason !== "waited") lastCheck = deps.now();
    if (reason === "wake") wakeRetriesLeft = WORK_MAP_WAKE_RETRIES;
    shortestWaitMs = null;
    let refused = false;
    for (const wiki of wikis) {
      if (!live()) return;
      const state = await deps.readState(wiki);
      const failedAt = state?.attempts.find(countsAsTry)?.at;
      if (reason !== "waited") failureSeen.set(wiki, failedAt);
      else if (failedAt !== failureSeen.get(wiki)) continue;
      const due = workMapDue(state, deps.now(), hour);
      if (!due.due && !(await areasBehind(wiki))) continue;
      // The machine may have slept during the wiki before: the rest waits for a tick awake enough.
      if (!awakeEnough()) {
        pendingWake = true;
        return;
      }
      const neededMs = workMapAwakeNeededMs(state, deps.now(), hour);
      if (!awakeEnough(neededMs)) {
        shortestWaitMs = Math.min(shortestWaitMs ?? Infinity, neededMs);
        continue;
      }
      const res = await deps.run(wiki, ac.signal);
      if (res.outcome === "refused") refused = true;
    }
    if (reason === "waited" && nextWakeRetryAt !== null) return;
    const afterWake = reason === "wake" || reason === "wake-retry" || reason === "waited";
    if (afterWake && refused && wakeRetriesLeft > 0) {
      wakeRetriesLeft--;
      nextWakeRetryAt = deps.now() + WORK_MAP_WAKE_RETRY_MS;
    } else {
      nextWakeRetryAt = null;
    }
  };
  const tick = () => {
    timer = null;
    if (!live()) return;
    const now = deps.now();
    const woke = pendingWake || (lastTick !== null && now - lastTick > WORK_MAP_WAKE_GAP_MS);
    lastTick = now;
    pendingWake = false;
    if (!awakeEnough()) {
      pendingWake = woke;
      return schedule();
    }
    startTriage();
    startPageMaps();
    if (checking) {
      pendingWake = woke;
      return schedule();
    }
    let reason: "boot" | "wake" | "hourly" | "wake-retry" | "waited" | null = null;
    if (lastCheck === null) reason = "boot";
    else if (woke) reason = "wake";
    else if (now - lastCheck >= WORK_MAP_CHECK_INTERVAL_MS) reason = "hourly";
    else if (nextWakeRetryAt !== null && now >= nextWakeRetryAt) reason = "wake-retry";
    else if (shortestWaitMs !== null && awakeEnough(shortestWaitMs)) reason = "waited";
    if (!reason) return schedule();
    const run = check(reason)
      .catch((err) => log.warn("Work map check failed: {error}", { error: err instanceof Error ? err.message : String(err) }))
      .finally(() => {
        if (checking === run) checking = null;
      });
    checking = run;
    schedule();
  };
  // The first tick comes 60 s after boot, too early for a run; the second checks.
  schedule();
  return wikis;
}

/**
 * Stop the loop: no check or run starts after this, and no run in flight —
 * the POST's included — writes or commits once it fires. A model call already
 * sent is not cancelled (`runFencedOneShot` takes no signal); its answer is
 * dropped. The returned promise waits at most `waitMs` for a write already in
 * its section.
 */
export async function stopWorkMapLoop(waitMs = 5_000): Promise<void> {
  stopped = true;
  generation++;
  if (timer !== null) activeDeps?.clearTimer(timer);
  timer = null;
  loopAbort?.abort();
  loopAbort = null;
  checking = null;
  activeDeps = null;
  const writes = abortWorkMapRuns();
  if (triageWork) writes.push(triageWork);
  triageWork = null;
  if (pageMapWork) writes.push(pageMapWork);
  pageMapWork = null;
  if (writes.length === 0) return;
  let t: ReturnType<typeof setTimeout> | undefined;
  const timedOut = await Promise.race([
    Promise.allSettled(writes).then(() => false),
    new Promise<boolean>((r) => (t = setTimeout(() => r(true), waitMs))),
  ]);
  clearTimeout(t);
  if (timedOut) log.warn("Shutdown: timed out waiting for the work map write, the decision triage or the page map");
}
