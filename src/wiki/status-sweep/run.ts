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
 * When a child may start — the gap, a child an earlier boot left running
 * (a `bun --watch` restart re-boots in place with no exit hook), another
 * process's child, the clock moved back — is one rule, the state table in
 * `spacing.ts`. The route and the loop ask it before a run starts; the run
 * asks it again just before its child, and only there kills or ends what an
 * earlier boot left behind and waits out the gap.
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
import { sleptThroughText, watchBudget, type Clocks } from "../../utils/slept.ts";
import { planCardMuninnUrl } from "../plan-card.ts";
import { isReadonlyWikiRoot, isWikiReadonly } from "../readonly.ts";
import type { WikiRegistryEntry } from "../registry.ts";
import { stampInterpreterArgv } from "../stamp-roots.ts";
import { firstLine, readSweepEnding } from "./parse.ts";
import {
  __resetStatusSweepSpacingForTest,
  decideStatusSweepStart,
  leftoverLiveElsewhere,
  STATUS_SWEEP_BOOT,
  STATUS_SWEEP_RUN_GAP_MS,
  STATUS_SWEEP_TIMEOUT_MS,
  type StatusSweepDecision,
  type StatusSweepLeftover,
  type StatusSweepOwner,
  type StatusSweepRequest,
  type StatusSweepWorld,
  statusSweepLeftovers,
} from "./spacing.ts";
import type { StatusSweepAttempt, StatusSweepState, StatusSweepStore } from "./state.ts";

export { STATUS_SWEEP_ORPHAN_TRUST_MS, STATUS_SWEEP_RUN_GAP_MS, STATUS_SWEEP_TIMEOUT_MS } from "./spacing.ts";

const log = getLog("wiki", "status-sweep");

/** The nightly run and Run now both write the facts file (D3, ruled yes). */
export const STATUS_SWEEP_WRITE_FACTS = true;

/** The plan statuses a run sweeps (defined in `open-statuses.ts`, shared with the client). */
export { OPEN_PLAN_STATUSES } from "./open-statuses.ts";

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
  /** Tells a run the machine slept through from a hung one; default the real clocks. */
  clocks?: Clocks;
  /** The loop's: how long the machine has been awake, ms (`watchAwake`); default one started with the loop. */
  awakeFor?: () => number;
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
  /** Wait `ms`, or less when `signal` aborts; default a timer. The run gap and the loop's wait for an awake machine use it. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Process probes for the run-spacing rule; default `kill(…, 0)`. */
  groupAlive?: (pgid: number) => boolean;
  pidAlive?: (pid: number) => boolean;
}

/** Does a process group with this id have a member this process may signal?
 *  EPERM is gone too: a zombie leader no one reaps answers so, and spends nothing. */
export function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Is there a process with this pid? EPERM counts as alive: a pid of another
 *  user exists, and its owner is unknown, so its child is never killed. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** This process, as start records name it. */
const SELF: StatusSweepOwner = { pid: process.pid, boot: STATUS_SWEEP_BOOT };

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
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
  __resetStatusSweepSpacingForTest();
}

/** Every listed wiki's state, and `wiki`'s when it is not listed. A state that
 *  cannot be read counts as none. */
async function readStates(wiki: string, deps: StatusSweepDeps): Promise<{ wiki: string; state: StatusSweepState | null }[]> {
  const names = [...new Set([...deps.config.wikis, wiki].map((w) => w.toLowerCase()))];
  return Promise.all(names.map(async (name) => ({ wiki: name, state: await deps.store.read(name).catch(() => null) })));
}

/**
 * The run-spacing rule (`spacing.ts`) for `request`, against the stored
 * attempts, this boot's flight and live probes. It only decides: the kills,
 * endings and waits of a `start` happen in the run.
 */
export async function decideStatusSweepRequest(request: StatusSweepRequest, deps: StatusSweepDeps): Promise<StatusSweepDecision> {
  return decideStatusSweepStart(request, await sweepWorld(request.wiki, request.kind === "spawn" ? null : statusSweepInFlight(), deps));
}

async function sweepWorld(wiki: string, flight: StatusSweepWorld["flight"], deps: StatusSweepDeps): Promise<StatusSweepWorld> {
  return {
    now: deps.now(),
    self: SELF,
    flight,
    states: await readStates(wiki, deps),
    lastChildEndedAt,
    hour: deps.config.hour,
    groupAlive: deps.groupAlive ?? groupAlive,
    pidAlive: deps.pidAlive ?? pidAlive,
  };
}

/**
 * Is a run for `wiki` live now? `here`: this boot's flight is for it. `elsewhere`:
 * its newest attempt is unfinished and another live process owns it, by the
 * spacing rule's own rows 3-4 test (`leftoverLiveElsewhere`). Otherwise null:
 * an unfinished newest attempt is then dead. Only decides; probes, no writes.
 */
export async function statusSweepLiveness(wiki: string, deps: StatusSweepDeps): Promise<"here" | "elsewhere" | null> {
  const same = (w: string) => w.toLowerCase() === wiki.toLowerCase();
  const flight = statusSweepInFlight();
  if (flight && same(flight.wiki)) return "here";
  const world = await sweepWorld(wiki, flight, deps);
  const newest = world.states.find((s) => same(s.wiki))?.state?.attempts[0];
  if (!newest || newest.finishedAt !== undefined) return null;
  const live = statusSweepLeftovers(world).some((l) => same(l.wiki) && l.attempt.startedAt === newest.startedAt && leftoverLiveElsewhere(l));
  return live ? "elsewhere" : null;
}

/** Kill (rows 7) and end (rows 7-8) what the decision names; the gap counts from now. */
async function settleLeftovers(kill: readonly StatusSweepLeftover[], end: readonly StatusSweepLeftover[], deps: StatusSweepDeps): Promise<void> {
  const alive = deps.groupAlive ?? groupAlive;
  for (const l of kill) {
    const pgid = l.attempt.pgid as number; // only a leftover with a live group is killed
    log.warn("Status run: killing the sweep {situation} left running for {wiki} (group {pgid})", {
      situation: l.situation === "orphan" ? "an earlier boot" : "a process now gone",
      wiki: l.wiki,
      pgid,
    });
    try {
      process.kill(-pgid, "SIGKILL");
    } catch {
      /* already gone */
    }
    // A killed leader stays a zombie until reaped (EPERM, read as gone); the wait is bounded.
    for (let i = 0; i < 50 && alive(pgid); i++) await Bun.sleep(100);
  }
  const killed = new Set(kill);
  for (const l of [...kill, ...end]) {
    const { pgid: _pgid, owner: _owner, ...rest } = l.attempt;
    const error = killed.has(l)
      ? l.situation === "orphan"
        ? "left running by an earlier boot; its process group was killed"
        : "left running by a process now gone; its process group was killed"
      : "its run ended without recording an end; ended when a later run found its group gone";
    try {
      await deps.store.record(l.wiki, { ...rest, finishedAt: deps.now(), error }, undefined);
    } catch (err) {
      log.warn("Status run: could not store {wiki}'s ended start: {error}", { wiki: l.wiki, error: err instanceof Error ? err.message : String(err) });
    }
  }
  lastChildEndedAt = deps.now();
}

/** At most this many spawn checks per run: a kill, a wait and the start take three. */
const SPAWN_CHECKS = 5;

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

  // The run-spacing rule's spawn check (`spacing.ts`), again after every kill and wait.
  for (let check = 0; ; check++) {
    if (check === SPAWN_CHECKS) return { outcome: "refused", reason: "the run spacing did not settle" };
    const d = await decideStatusSweepRequest({ kind: "spawn", wiki: entry.name }, deps);
    if (d.verdict === "busy") {
      log.info("Status run for {wiki}: a run for {other} is in flight in another process", { wiki: entry.name, other: d.running.wiki });
      return { outcome: "refused", reason: `a status run for ${d.running.wiki} is in flight in another process` };
    }
    if (d.verdict !== "start") return { outcome: "refused", reason: "the run spacing refused the start" };
    if (d.kill.length > 0 || d.end.length > 0) {
      await settleLeftovers(d.kill, d.end, deps);
      continue;
    }
    if (d.waitMs <= 0) break;
    log.info("Status run for {wiki}: waiting {seconds} s after the last run", { wiki: entry.name, seconds: Math.ceil(d.waitMs / 1000) });
    await (deps.sleep ?? abortableSleep)(Math.min(d.waitMs, STATUS_SWEEP_RUN_GAP_MS), signal);
    if (signal.aborted) return { outcome: "aborted" };
  }
  // The start, recorded before the child spends any GitHub call: a run stopped
  // or killed from here on leaves it, so the due rule counts the start.
  try {
    await deps.store.record(entry.name, { startedAt, outcome: "aborted", pages: pages.length, owner: SELF }, undefined);
  } catch (err) {
    log.warn("Status run: could not store {wiki}'s start: {error}", { wiki: entry.name, error: err instanceof Error ? err.message : String(err) });
  }

  const muninnUrl = planCardMuninnUrl(deps.config.port, deps.config.host);
  const argv = [...(deps.interpreter ?? stampInterpreterArgv(process.execPath)), ...statusSweepArgs(bin, entry, muninnUrl, deps.config.jiraDir, pages)];
  const timeoutMs = deps.timeoutMs ?? STATUS_SWEEP_TIMEOUT_MS;
  let proc: { stdout: string; stderr: string; exitCode: number };
  // The start again with the child's group, so a later boot can find it.
  let spawned: Promise<unknown> = Promise.resolve();
  const budget = watchBudget(timeoutMs, deps.clocks);
  try {
    proc = await (deps.runProc ?? runProc)(argv, timeoutMs, `status sweep ${entry.name}`, {
      ...(deps.killGraceMs !== undefined ? { killGraceMs: deps.killGraceMs } : {}),
      env: statusSweepChildEnv(deps.env ?? process.env),
      processGroup: true,
      signal,
      quietTimeout: true,
      onSpawn: (pid) => {
        spawned = deps.store.record(entry.name, { startedAt, outcome: "aborted", pages: pages.length, pgid: pid, owner: SELF }, undefined).catch(() => undefined);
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
    let slept: ReturnType<typeof budget> = null;
    if (err instanceof ProcTimeoutError) {
      // The first line the child wrote to stderr before the kill: it tells where
      // the run started (its first step), not where it hung.
      const said = firstLine(err.stderr);
      slept = budget();
      error = `the sweep timed out after ${Math.round(timeoutMs / 1000)} s${slept ? ` (${sleptThroughText(slept.awakeMs, timeoutMs)})` : ""}${said ? `: ${said}` : ""}`;
    } else error = `the sweep could not start: ${err instanceof Error ? err.message : String(err)}`;
    return record({ outcome: "failed", error, ...(slept ? { slept: true as const } : {}), pages: pages.length }, undefined);
  }
  lastChildEndedAt = deps.now();
  await spawned;
  const ending = readSweepEnding(proc.stdout, proc.stderr, proc.exitCode);
  if (ending.outcome === "failed") return record({ outcome: "failed", error: ending.error, pages: pages.length }, undefined);
  const errors = [proc.exitCode === 1 ? ending.factsError : null, ending.searchError, ending.lookupError].filter((e): e is string => !!e);
  for (const error of [ending.searchError, ending.lookupError]) if (error) log.warn("Status run for {wiki}: {error}", { wiki: entry.name, error });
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
