/**
 * One status run: the plan-status-sweep script (claude-skills) over a wiki's
 * open plan pages, with `--write-facts`, its JSON kept under
 * `~/.muninn/status-sweep/` (mimir plan `muninn-wiki-status-loop`, PR 1).
 *
 * The loop and `POST /api/wiki/status-sweep/run` both start runs here, through
 * one single-flight across wikis, and a child starts no sooner than
 * `STATUS_SWEEP_RUN_GAP_MS` after the last one ended. The sweep holds its PR
 * search to 25 calls in any minute, but only within its own process: two
 * sweeps at once, or one started inside the last one's final minute, would
 * share GitHub's 30 a minute (seen live: a run started straight after another
 * had 5 searches refused for the rate limit). The gap does not cover a `gh`
 * call outside muninn.
 *
 * The gap and the flight live in memory, and a `bun --watch` restart re-boots
 * the process in place with no exit hook, so the child it had keeps running
 * with no parent run. The start record therefore carries the child's process
 * group, and before any child starts a group an unfinished record names that
 * is still alive is killed and its record ended (`stopOrphanedChildren`).
 *
 * The child is `bun --no-env-file <bin> --json --write-facts --wiki <root>
 * --wiki-name <name> --muninn <this instance> [--jira-dir <dir>] <pages>`, in
 * its own process group, with an allowlisted env: `gh` uses its stored login
 * and no token of muninn's. The facts file it writes is git-ignored in the
 * wikis, so the run joins no write queue and makes no commit.
 */

import path from "node:path";
import type { Config } from "../../config.ts";
import { getLog } from "../../logging.ts";
import { ProcAbortedError, ProcTimeoutError, runProc } from "../../utils/run-proc.ts";
import { planCardMuninnUrl } from "../plan-card.ts";
import { isReadonlyWikiRoot, isWikiReadonly } from "../readonly.ts";
import type { WikiRegistryEntry } from "../registry.ts";
import { stampInterpreterArgv } from "../stamp-roots.ts";
import { firstLine, readSweepEnding } from "./parse.ts";
import type { StatusSweepAttempt, StatusSweepStore } from "./state.ts";

const log = getLog("wiki", "status-sweep");

/** One run's wall clock. Measured 2026-12-12, read-only over every open plan:
 *  mimir 72 pages in 98 s, melosys-kode-wiki 53 in 165 s. */
export const STATUS_SWEEP_TIMEOUT_MS = 15 * 60_000;

/** The least time between one child's end and the next child's start, across
 *  wikis: one of GitHub's search windows (a minute), so a run does not start
 *  inside the last run's searches. */
export const STATUS_SWEEP_RUN_GAP_MS = 60_000;

/** How far from its start an unfinished attempt's pgid is still trusted: the
 *  timeout plus a margin. Past it the pid may name an unrelated process. */
export const STATUS_SWEEP_ORPHAN_TRUST_MS = STATUS_SWEEP_TIMEOUT_MS + 5 * 60_000;

/** The nightly run and Run now both write the facts file (D3, ruled yes). */
export const STATUS_SWEEP_WRITE_FACTS = true;

/** The plan statuses a run sweeps. */
export const OPEN_PLAN_STATUSES: ReadonlySet<string> = new Set(["proposed", "ready", "in-flight", "blocked"]);

/** What the child gets of this process's env: where `bun` and `gh` are, the
 *  home (`gh`'s stored login), the temp dir, and `gh`'s config location when set. */
export const STATUS_SWEEP_CHILD_ENV = ["PATH", "HOME", "TMPDIR", "GH_CONFIG_DIR", "XDG_CONFIG_HOME"] as const;

export interface StatusSweepConfig {
  /** `STATUS_SWEEP_BIN`, `~/` already expanded. */
  bin: string | null;
  /** `STATUS_SWEEP_WIKIS`. */
  wikis: readonly string[];
  profile: Config["profile"];
  schedulerEnabled: boolean;
  /** `WORK_MAP_HOUR`: the Europe/Oslo hour a day's run may start from. */
  hour: number;
  /** This instance's dashboard port and `DASHBOARD_HOST`, for `--muninn`. */
  port: number;
  host: string | undefined;
  /** `WIKI_JIRA_SNAPSHOT_DIR`, passed as `--jira-dir`; null leaves the script's default. */
  jiraDir: string | null;
}

export interface StatusSweepDeps {
  config: StatusSweepConfig;
  now: () => number;
  registry: () => readonly WikiRegistryEntry[];
  isReadonly?: () => boolean;
  isReadonlyRoot?: (root: string) => boolean;
  /** Is there a regular file at this absolute path? (A directory is not.) */
  binExists: (abs: string) => boolean;
  /** The wiki's open plan pages, as paths relative to its root. */
  openPlans: (entry: WikiRegistryEntry) => Promise<string[]>;
  /** The process runner; default `runProc`. */
  runProc?: typeof runProc;
  store: StatusSweepStore;
  /** The env the allowlist is read from; default this process's. */
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  killGraceMs?: number;
  /** The interpreter argv before the script; default the running Bun with `--no-env-file`. */
  interpreter?: string[];
  /** Wait `ms`, or less when `signal` aborts; default a timer. The run gap uses it. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** Is a process group with this id alive and ours to signal? */
function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Kill the group of any child an earlier boot of this process left running
 * (an unfinished attempt with a `pgid`, started within the trust window, whose
 * group is alive), end its attempt as `aborted`, and count the gap from then.
 * Killed rather than waited for: the orphan has lost its timeout and its
 * abort, and its result can no longer be recorded, so only a kill bounds it.
 */
async function stopOrphanedChildren(deps: StatusSweepDeps): Promise<void> {
  for (const wiki of new Set(deps.config.wikis.map((w) => w.toLowerCase()))) {
    let state: Awaited<ReturnType<StatusSweepStore["read"]>>;
    try {
      state = await deps.store.read(wiki);
    } catch {
      continue;
    }
    for (const a of state?.attempts ?? []) {
      if (a.finishedAt !== undefined || a.pgid === undefined) continue;
      if (Math.abs(deps.now() - a.startedAt) > STATUS_SWEEP_ORPHAN_TRUST_MS || !groupAlive(a.pgid)) continue;
      log.warn("Status run: killing the sweep an earlier boot left running for {wiki} (group {pgid})", { wiki, pgid: a.pgid });
      try {
        process.kill(-a.pgid, "SIGKILL");
      } catch {
        /* already gone */
      }
      // A killed leader stays a zombie until reaped; its group spends no call, so the wait is bounded.
      for (let i = 0; i < 50 && groupAlive(a.pgid); i++) await Bun.sleep(100);
      const { pgid: _pgid, ...ended } = a;
      try {
        await deps.store.record(state!.wiki, { ...ended, finishedAt: deps.now(), error: "left running by an earlier boot; its process group was killed" }, undefined);
      } catch (err) {
        log.warn("Status run: could not store {wiki}'s ended start: {error}", { wiki, error: err instanceof Error ? err.message : String(err) });
      }
      lastChildEndedAt = deps.now();
    }
  }
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

export type StatusSweepOffKind = "unset" | "nais" | "scheduler" | "readonly" | "bin";

/** Why no status run may start on this instance, before any wiki is looked at;
 *  null when one may. `isReadonly` is read only when the earlier gates pass. */
export function statusSweepOff(
  config: Pick<StatusSweepConfig, "bin" | "wikis" | "profile" | "schedulerEnabled">,
  isReadonly: () => boolean,
  binExists: (abs: string) => boolean,
): { kind: StatusSweepOffKind; why: string } | null {
  if (!config.bin) return { kind: "unset", why: "STATUS_SWEEP_BIN is not set" };
  if (config.wikis.length === 0) return { kind: "unset", why: "STATUS_SWEEP_WIKIS is not set" };
  if (config.profile === "nais") return { kind: "nais", why: "the profile is nais" };
  if (!config.schedulerEnabled) return { kind: "scheduler", why: "SCHEDULER_ENABLED is off" };
  if (isReadonly()) return { kind: "readonly", why: "the instance is readonly" };
  if (!path.isAbsolute(config.bin)) return { kind: "bin", why: "STATUS_SWEEP_BIN is not an absolute path" };
  if (!binExists(config.bin)) return { kind: "bin", why: "STATUS_SWEEP_BIN names no file" };
  return null;
}

/** The listed wikis a run covers (registered, no readonly root) in the list's
 *  order, and the rest with why: the work map's coverage rule. */
export function statusSweepCoverage(
  listed: readonly string[],
  registry: readonly WikiRegistryEntry[],
  isReadonlyRoot: (root: string) => boolean,
): { covered: WikiRegistryEntry[]; skipped: { wiki: string; reason: string }[] } {
  const byName = new Map(registry.map((e) => [e.name.toLowerCase(), e]));
  const out = { covered: [] as WikiRegistryEntry[], skipped: [] as { wiki: string; reason: string }[] };
  for (const name of new Set(listed.map((n) => n.toLowerCase()))) {
    const entry = byName.get(name);
    if (!entry) out.skipped.push({ wiki: name, reason: "not a registered wiki" });
    else if (isReadonlyRoot(entry.root)) out.skipped.push({ wiki: entry.name, reason: "a readonly root (WIKI_READONLY_ROOTS)" });
    else out.covered.push(entry);
  }
  return out;
}

/** May a run start for `wiki` here? The off gates, then the wiki's coverage. */
export function statusSweepRunnable(
  wiki: string,
  deps: Pick<StatusSweepDeps, "config" | "registry" | "isReadonly" | "isReadonlyRoot" | "binExists">,
): { ok: true; entry: WikiRegistryEntry } | { ok: false; reason: string } {
  const off = statusSweepOff(deps.config, deps.isReadonly ?? isWikiReadonly, deps.binExists);
  if (off) return { ok: false, reason: off.why };
  if (!deps.config.wikis.some((w) => w.toLowerCase() === wiki.toLowerCase())) {
    return { ok: false, reason: "STATUS_SWEEP_WIKIS does not list this wiki" };
  }
  const { covered, skipped } = statusSweepCoverage([wiki], deps.registry(), deps.isReadonlyRoot ?? isReadonlyWikiRoot);
  const entry = covered[0];
  return entry ? { ok: true, entry } : { ok: false, reason: skipped[0]?.reason ?? "not a registered wiki" };
}

/** The child's allowlisted environment. */
export function statusSweepChildEnv(source: Record<string, string | undefined> = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of STATUS_SWEEP_CHILD_ENV) {
    const value = source[name];
    if (typeof value === "string" && value) env[name] = value;
  }
  return env;
}

/** The child's argv after the interpreter. */
export function statusSweepArgs(
  bin: string,
  entry: Pick<WikiRegistryEntry, "name" | "root">,
  muninnUrl: string,
  jiraDir: string | null,
  pages: readonly string[],
): string[] {
  return [
    bin,
    "--json",
    ...(STATUS_SWEEP_WRITE_FACTS ? ["--write-facts"] : []),
    "--wiki",
    entry.root,
    "--wiki-name",
    entry.name,
    "--muninn",
    muninnUrl,
    ...(jiraDir ? ["--jira-dir", jiraDir] : []),
    ...pages,
  ];
}

export type StatusSweepRunResult =
  | { outcome: "success" | "partial" | "failed"; attempt: StatusSweepAttempt }
  /** No run: a gate closed between the check and the start. Nothing recorded. */
  | { outcome: "refused"; reason: string }
  /** The run was stopped (shutdown). A run stopped after its child started
   *  leaves the `aborted` attempt it recorded at the start; one stopped before
   *  leaves nothing. */
  | { outcome: "aborted" };

export interface StatusSweepFlight {
  wiki: string;
  startedAt: number;
  promise: Promise<StatusSweepRunResult>;
}

let inFlight: StatusSweepFlight | null = null;
/** When the last child ended (any outcome), for the run gap; null before the first. */
let lastChildEndedAt: number | null = null;
/** Aborts every run, the route's included, on stop. Replaced by `armStatusSweepRuns`. */
let runsAbort = new AbortController();

/** The run in flight, whichever wiki it is for. */
export function statusSweepInFlight(): { wiki: string; startedAt: number } | null {
  return inFlight && { wiki: inFlight.wiki, startedAt: inFlight.startedAt };
}

/** Abort the run in flight (its child's process group is killed); returns its promise. */
export function abortStatusSweepRuns(): Promise<unknown>[] {
  runsAbort.abort();
  return inFlight ? [inFlight.promise] : [];
}

/** A fresh abort for runs started after a stop (a loop restart). */
export function armStatusSweepRuns(): void {
  if (runsAbort.signal.aborted) runsAbort = new AbortController();
}

export function __resetStatusSweepRunsForTest(): void {
  inFlight = null;
  lastChildEndedAt = null;
  runsAbort = new AbortController();
}

/**
 * Start a run for `wiki`, or join the one in flight for it. A run in flight for
 * another wiki answers `busy`: one run at a time across wikis.
 */
export function startStatusSweepRun(
  wiki: string,
  deps: StatusSweepDeps,
  signal?: AbortSignal,
): { joined: boolean; flight: StatusSweepFlight } | { busy: { wiki: string; startedAt: number } } {
  if (inFlight) {
    if (inFlight.wiki.toLowerCase() === wiki.toLowerCase()) return { joined: true, flight: inFlight };
    return { busy: { wiki: inFlight.wiki, startedAt: inFlight.startedAt } };
  }
  const startedAt = deps.now();
  const abort = signal ? AbortSignal.any([signal, runsAbort.signal]) : runsAbort.signal;
  const flight: StatusSweepFlight = { wiki, startedAt, promise: Promise.resolve({ outcome: "aborted" }) };
  flight.promise = runOnce(wiki, startedAt, deps, abort).finally(() => {
    if (inFlight === flight) inFlight = null;
  });
  inFlight = flight;
  return { joined: false, flight };
}

async function runOnce(wiki: string, startedAt: number, deps: StatusSweepDeps, signal: AbortSignal): Promise<StatusSweepRunResult> {
  const gate = statusSweepRunnable(wiki, deps);
  if (!gate.ok) return { outcome: "refused", reason: gate.reason };
  const { entry } = gate;
  const bin = deps.config.bin as string; // statusSweepOff refused a null bin
  const record = async (a: Omit<StatusSweepAttempt, "startedAt" | "finishedAt">, result: string | null | undefined) => {
    const attempt: StatusSweepAttempt = { startedAt, finishedAt: deps.now(), ...a };
    try {
      await deps.store.record(entry.name, attempt, result);
    } catch (err) {
      log.warn("Status run: could not store {wiki}'s result: {error}", { wiki: entry.name, error: err instanceof Error ? err.message : String(err) });
    }
    if (a.outcome === "failed") log.warn("Status run for {wiki} failed: {error}", { wiki: entry.name, error: a.error ?? "" });
    else log.info("Status run for {wiki}: {outcome}, {pages} page(s)", { wiki: entry.name, outcome: a.outcome, pages: a.pages });
    return { outcome: a.outcome, attempt } as StatusSweepRunResult;
  };

  let pages: string[];
  try {
    pages = await deps.openPlans(entry);
  } catch (err) {
    return record({ outcome: "failed", error: `the wiki index could not be read: ${err instanceof Error ? err.message : String(err)}`, pages: 0 }, undefined);
  }
  if (signal.aborted) return { outcome: "aborted" };
  // The script takes no empty page list (exit 2): nothing to sweep is a success with no result.
  if (pages.length === 0) return record({ outcome: "success", pages: 0 }, null);

  await stopOrphanedChildren(deps);
  // Clamped to the gap: a clock moved back must not hold the flight for longer.
  const gap = lastChildEndedAt === null ? 0 : Math.min(STATUS_SWEEP_RUN_GAP_MS, STATUS_SWEEP_RUN_GAP_MS - (deps.now() - lastChildEndedAt));
  if (gap > 0) {
    log.info("Status run for {wiki}: waiting {seconds} s after the last run", { wiki: entry.name, seconds: Math.ceil(gap / 1000) });
    await (deps.sleep ?? abortableSleep)(gap, signal);
  }
  if (signal.aborted) return { outcome: "aborted" };
  // The start, recorded before the child spends any GitHub call: a run stopped
  // or killed from here on leaves it, so the due rule counts the start.
  try {
    await deps.store.record(entry.name, { startedAt, outcome: "aborted", pages: pages.length }, undefined);
  } catch (err) {
    log.warn("Status run: could not store {wiki}'s start: {error}", { wiki: entry.name, error: err instanceof Error ? err.message : String(err) });
  }

  const muninnUrl = planCardMuninnUrl(deps.config.port, deps.config.host);
  const argv = [...(deps.interpreter ?? stampInterpreterArgv(process.execPath)), ...statusSweepArgs(bin, entry, muninnUrl, deps.config.jiraDir, pages)];
  const timeoutMs = deps.timeoutMs ?? STATUS_SWEEP_TIMEOUT_MS;
  let proc: { stdout: string; stderr: string; exitCode: number };
  // The start again with the child's group, so a later boot can find it.
  let spawned: Promise<unknown> = Promise.resolve();
  try {
    proc = await (deps.runProc ?? runProc)(argv, timeoutMs, `status sweep ${entry.name}`, {
      ...(deps.killGraceMs !== undefined ? { killGraceMs: deps.killGraceMs } : {}),
      env: statusSweepChildEnv(deps.env ?? process.env),
      processGroup: true,
      signal,
      quietTimeout: true,
      onSpawn: (pid) => {
        spawned = deps.store.record(entry.name, { startedAt, outcome: "aborted", pages: pages.length, pgid: pid }, undefined).catch(() => undefined);
      },
    });
  } catch (err) {
    lastChildEndedAt = deps.now();
    await spawned;
    if (err instanceof ProcAbortedError) {
      log.info("Status run for {wiki} stopped", { wiki: entry.name });
      return { outcome: "aborted" };
    }
    let error: string;
    if (err instanceof ProcTimeoutError) {
      // What the child wrote to stderr before the kill, so a hung run says where it was.
      const said = firstLine(err.stderr);
      error = `the sweep timed out after ${Math.round(timeoutMs / 1000)} s${said ? `: ${said}` : ""}`;
    } else error = `the sweep could not start: ${err instanceof Error ? err.message : String(err)}`;
    return record({ outcome: "failed", error, pages: pages.length }, undefined);
  }
  lastChildEndedAt = deps.now();
  await spawned;
  const ending = readSweepEnding(proc.stdout, proc.stderr, proc.exitCode);
  if (ending.outcome === "failed") return record({ outcome: "failed", error: ending.error, pages: pages.length }, undefined);
  const errors = [proc.exitCode === 1 ? ending.factsError : null, ending.searchError].filter((e): e is string => !!e);
  if (ending.searchError) log.warn("Status run for {wiki}: {error}", { wiki: entry.name, error: ending.searchError });
  return record(
    {
      outcome: ending.outcome,
      ...(errors.length > 0 ? { error: errors.join("; ") } : {}),
      ...(ending.staleError ? { staleError: ending.staleError } : {}),
      pages: pages.length,
    },
    proc.stdout,
  );
}
