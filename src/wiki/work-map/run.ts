/**
 * The organize run: one wiki, warm inputs, one tool-less model call, the
 * answer validated and normalized, `.work-map.json` written. A failed or
 * invalid run keeps the previous map; every attempt is recorded in the state
 * file (`state.ts`), never in the committed map.
 *
 * One run per wiki is in flight at a time, shared by the loop and
 * `POST /api/wiki/work-map/refresh`. `runFencedOneShot` takes no abort signal,
 * so the stop hook cannot kill a model call in flight: once the signal fired
 * the run writes and commits nothing, and the stop waits for a write already
 * in its section. That write lands, but its commit is skipped; the file stays
 * uncommitted until the next successful run commits it, about a day later,
 * since the stopped run still records ok. No wiki-committer sweep reaches it:
 * the sweep covers a bot's `wikiDir` only.
 */

import { callWorkMapModel, usageOf, WORK_MAP_TIMEOUT_MS, type Built, type BuiltMap } from "./run-shared.ts";
import { resolveFencedAgentCwd } from "../../ai/agent-cwd.ts";
import type { BotConfig } from "../../bots/config.ts";
import type { Config, MuninnProfile, WorkMapEffort } from "../../config.ts";
import { runFencedOneShot } from "../../core/fenced-one-shot.ts";
import { getLog } from "../../logging.ts";
import type { AgentPhase } from "../../observability/agent-status.ts";
import type { Clocks } from "../../utils/slept.ts";
import { pageAddedMs } from "../core/wiki-filter.ts";
import type { WikiRegistryEntry } from "../registry.ts";
import { isReadonlyWikiRoot, isWikiReadonly } from "../readonly.ts";
import { buildWorkMapDigest, WORK_MAP_SYSTEM_PROMPT, WORK_MAP_TOUCH_WINDOW_DAYS } from "./digest.ts";
import { gatherWarmInputs, type WarmInputDeps } from "./inputs.ts";
import { declaredEffortOf, effortLabelsOf } from "./ids.ts";
import { normalizeWorkMapAnswer, slugifyEffortId } from "./normalize.ts";
import { readEarlierList, restoreOneLines, UNREADABLE_MAP_FILE, withEarlierIds, type FileRead } from "./earlier.ts";
import { WORK_MAP_VERSION, workMapAnswerSchema, type WorkMap, type WorkMapAnswer } from "./schema.ts";
import { workMapKindFromReaderText } from "./kind.ts";
import { previousMapOf, readMapFile } from "./map-file.ts";
import type { ThemeMap } from "./theme-schema.ts";
import { buildThemeMap } from "./theme-run.ts";
import { startThemeStories, type ThemeStoryDeps } from "./theme-story-run.ts";
import type { AreasMap } from "./areas-schema.ts";
import { buildAreasKindMap } from "./areas-run.ts";
import type { GhCheckDeps } from "./gh-check.ts";
import type { WorkMapStateStore } from "./state.ts";
import { WORK_MAP_FILE, writeEffortsFile, writeWorkMapFile, type WorkMapWriteOptions, type WorkMapWriteOutcome } from "./write.ts";
import path from "node:path";

export { WORK_MAP_TIMEOUT_MS } from "./run-shared.ts";

const log = getLog("wiki", "work-map");
/** The wiki's reader config, where the work map's kind is declared. */
export const WIKI_READER_FILE = ".wiki-reader.json";

/** A run whose active pages fall below this share of the previous run's gets a
 *  coverage warning (not a refusal: commits leaving the window halve it alone). */
export const WORK_MAP_DROP_WARN_RATIO = 0.5;

/**
 * The extra CLI flags a tool-less surface appends (`executor.ts`): the
 * prototype's `--setting-sources "" --no-session-persistence`, plus auto memory
 * off, so neither `~/.claude/settings.json` nor the global `CLAUDE.md` loads.
 */
export const WORK_MAP_SPAWN_ARGS = [
  "--setting-sources",
  "",
  "--no-session-persistence",
  "--settings",
  '{"autoMemoryEnabled":false}',
] as const;

/**
 * The run's `BotConfig`, built from scratch rather than cloned from a bot: a
 * clone would carry that bot's `effort`, thinking budget, `spawnArgs` and tool
 * settings, and would need a bot to exist. `effort` only when
 * `WORK_MAP_EFFORT` names one; no thinking budget at all, not even one
 * inherited from muninn's own env.
 */
export function workMapBotConfig(opts: { model: string; effort?: WorkMapEffort; dir: string; timeoutMs?: number }): BotConfig {
  return {
    name: "work-map",
    dir: opts.dir,
    persona: "",
    telegramAllowedUserIds: [],
    slackAllowedUserIds: [],
    connector: "claude-cli",
    model: opts.model,
    toolSurface: "none",
    timeoutMs: opts.timeoutMs ?? WORK_MAP_TIMEOUT_MS,
    spawnArgs: [...WORK_MAP_SPAWN_ARGS],
    spawnEnvOmit: ["MAX_THINKING_TOKENS"],
    ...(opts.effort ? { effort: opts.effort } : {}),
  };
}

export interface ModelRequest {
  wiki: string;
  prompt: string;
  systemPrompt: string;
  model: string;
  effort?: WorkMapEffort;
  /** What the call is called in traces and on `/agents`, when it is not the organize call. */
  job?: { traceName: string; runName: string; phase: AgentPhase };
}

export interface ModelReply {
  text: string;
  model?: string;
  costUsd?: number;
  durationMs?: number;
  inputTokens?: number;
  outputTokens?: number;
}

/** The real call: one tool-less `runFencedOneShot` under its own trace root
 *  and `/agents` run. `thinkingMaxTokens: null` sends no budget and no effort,
 *  so the CLI runs at its own default unless `WORK_MAP_EFFORT` is set.
 *  `timeoutMs` is the call's own limit; the nightly run passes none. */
export function realWorkMapModel(config: Config, seams: Pick<Parameters<typeof runFencedOneShot>[0], "oneShot" | "tracer"> = {}, timeoutMs: number = WORK_MAP_TIMEOUT_MS) {
  return async (req: ModelRequest): Promise<ModelReply> => {
    const botConfig = workMapBotConfig({ model: req.model, effort: req.effort, dir: resolveFencedAgentCwd(), timeoutMs });
    const result = await runFencedOneShot({
      traceName: req.job?.traceName ?? "work-map",
      platform: "wiki",
      kind: "work_map",
      phase: req.job?.phase ?? "organizing",
      runName: req.job?.runName ?? `Work map: ${req.wiki}`,
      sourcePage: `/wiki?wiki=${encodeURIComponent(req.wiki)}`,
      source: req.job?.traceName ?? "work-map",
      prompt: req.prompt,
      systemPrompt: req.systemPrompt,
      config,
      botConfig,
      timeoutMs,
      thinkingMaxTokens: null,
      startAttrs: { wiki: req.wiki, promptChars: req.prompt.length },
      ...seams,
    });
    return {
      text: result.result,
      model: result.model,
      costUsd: result.costUsd,
      durationMs: result.durationMs,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
    };
  };
}

export interface WorkMapRunConfig {
  workMapWikis: readonly string[];
  workMapModel: string;
  workMapEffort?: WorkMapEffort;
  schedulerEnabled: boolean;
  profile: MuninnProfile;
  /** `WIKI_JIRA_SNAPSHOT_DIR`: the Jira snapshot an `areas` run reads. */
  jiraSnapshotDir?: string | null;
}

export interface WorkMapRunDeps {
  config: WorkMapRunConfig;
  now: () => number;
  /** Tells a slept model call from a hung one; default the real clocks. */
  clocks?: Clocks;
  registry: () => readonly WikiRegistryEntry[];
  isReadonly?: () => boolean;
  isReadonlyRoot?: (root: string) => boolean;
  inputs: WarmInputDeps;
  readText: (absPath: string) => Promise<string | null>;
  /** Whether a file exists, to tell an unreadable `.wiki-reader.json` from an
   *  absent one; without it, an unreadable file reads as absent. */
  exists?: (absPath: string) => Promise<boolean>;
  /** A stored file with «missing» told apart from «could not be read» (the
   *  map and the earlier list); absent, {@link storedReader} derives it. */
  readStored?: (absPath: string) => Promise<FileRead>;
  /** A directory's entry names (the `areas` run); default `readdir`. */
  listDir?: (absPath: string) => Promise<string[]>;
  model: (req: ModelRequest) => Promise<ModelReply>;
  write?: (opts: WorkMapWriteOptions) => Promise<WorkMapWriteOutcome>;
  /** The pod's effort file, written after the map (`writeEffortsFile`). */
  writeEfforts?: typeof writeEffortsFile;
  /** The commit tail handed to the write seam; `null` commits nothing. */
  commit?: WorkMapWriteOptions["commit"];
  state: WorkMapStateStore;
  /** The GitHub check's seam (`GET /api/wiki/work-map/checks`); absent, the
   *  check is off and nothing spawns `gh`. */
  ghCheck?: GhCheckDeps;
  /** The run that follows a saved themes map (`theme-story-run.ts`); absent, there is none. */
  stories?: ThemeStoryDeps;
}

/** `deps.readStored`, or the same answer from `readText` and `exists`. */
export function storedReader(deps: Pick<WorkMapRunDeps, "readStored" | "readText" | "exists">): (absPath: string) => Promise<FileRead> {
  return (
    deps.readStored ??
    (async (abs) => {
      const text = await deps.readText(abs);
      if (text !== null) return { kind: "text", text };
      return (await deps.exists?.(abs)) ? { kind: "error", reason: "could not be read" } : { kind: "missing" };
    })
  );
}

export type Organizable = { ok: true; entry: WikiRegistryEntry } | { ok: false; reason: string };

/**
 * Does THIS instance organize `wiki`? Listed in `WORK_MAP_WIKIS`, the
 * scheduler on, the instance not readonly, its root not readonly, the profile
 * not `nais`. The loop, the POST and the GET's `organizable` all ask this.
 */
export function workMapOrganizable(
  wiki: string,
  deps: Pick<WorkMapRunDeps, "config" | "registry" | "isReadonly" | "isReadonlyRoot">,
): Organizable {
  const { config } = deps;
  if (config.profile === "nais") return { ok: false, reason: "the work map does not run under MUNINN_PROFILE=nais" };
  if (!config.workMapWikis.some((n) => n.toLowerCase() === wiki.toLowerCase())) {
    return { ok: false, reason: `WORK_MAP_WIKIS does not list ${wiki} on this instance` };
  }
  if (!config.schedulerEnabled) return { ok: false, reason: "SCHEDULER_ENABLED is off on this instance" };
  if ((deps.isReadonly ?? isWikiReadonly)()) return { ok: false, reason: "this instance is wiki-readonly" };
  const entry = deps.registry().find((e) => e.name.toLowerCase() === wiki.toLowerCase());
  if (!entry) return { ok: false, reason: `${wiki} is not a registered wiki` };
  if ((deps.isReadonlyRoot ?? isReadonlyWikiRoot)(entry.root)) return { ok: false, reason: `${entry.name} has a readonly root` };
  return { ok: true, entry };
}

export type WorkMapRunResult =
  | { outcome: "ok"; map: WorkMap | ThemeMap | AreasMap; written: boolean }
  | { outcome: "refused"; reason: string }
  | { outcome: "failed"; reason: string }
  | { outcome: "aborted" };

const inFlight = new Map<string, { startedAt: number; promise: Promise<WorkMapRunResult> }>();
const pendingWrites = new Set<Promise<unknown>>();
/** Has the stop hook wait for a write that is in its section. */
async function trackWrite<T>(write: Promise<T>): Promise<T> {
  pendingWrites.add(write);
  try {
    return await write;
  } finally {
    pendingWrites.delete(write);
  }
}
/** Fired by the stop hook: every run in flight, the POST's included, writes and
 *  commits nothing after it. */
let shutdown = new AbortController();

/** Re-arm after a stop (a loop started again in the same process). */
export function armWorkMapRuns(): void {
  if (shutdown.signal.aborted) shutdown = new AbortController();
}

/** The stop hook's half here: no run writes after this; returns the writes
 *  already inside their section, for the caller to wait on. */
export function abortWorkMapRuns(): Promise<unknown>[] {
  shutdown.abort();
  return [...pendingWrites];
}

/** The run in flight for `wiki`, if any. */
export function workMapRunInFlight(wiki: string): { startedAt: number } | null {
  const f = inFlight.get(wiki.toLowerCase());
  return f ? { startedAt: f.startedAt } : null;
}

/** Start a run for `wiki`, or join the one in flight. */
export function startWorkMapRun(
  wiki: string,
  deps: WorkMapRunDeps,
  signal?: AbortSignal,
): { joined: boolean; startedAt: number; promise: Promise<WorkMapRunResult> } {
  const key = wiki.toLowerCase();
  const existing = inFlight.get(key);
  if (existing) return { joined: true, ...existing };
  const startedAt = deps.now();
  const stop = signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal;
  const promise = organizeWorkMap(wiki, deps, startedAt, stop)
    .catch((err): WorkMapRunResult => ({ outcome: "failed", reason: err instanceof Error ? err.message : String(err) }))
    .finally(() => {
      if (inFlight.get(key)?.promise === promise) inFlight.delete(key);
    });
  inFlight.set(key, { startedAt, promise });
  // On its own: whoever waits for the map does not wait for its stories.
  void promise.then((res) => {
    if (!deps.stories?.wikis.length || res.outcome !== "ok" || !("kind" in res.map) || res.map.kind !== "themes") return;
    const entry = deps.registry().find((e) => e.name.toLowerCase() === key);
    if (entry) void startThemeStories(entry, res.map, deps.stories, stop, trackWrite);
  }).catch((err) => log.warn("The theme stories of {wiki} did not start: {error}", { wiki, error: err instanceof Error ? err.message : String(err) }));
  return { joined: false, startedAt, promise };
}

/** Test-only: forget runs in flight. */
export function __resetWorkMapRunsForTest(): void {
  inFlight.clear();
  pendingWrites.clear();
  shutdown = new AbortController();
}

async function organizeWorkMap(wiki: string, deps: WorkMapRunDeps, runStart: number, signal?: AbortSignal): Promise<WorkMapRunResult> {
  const record = async (outcome: "ok" | "refused" | "failed", error?: string, slept?: boolean) => {
    try {
      await deps.state.record(wiki, { at: runStart, outcome, ...(error ? { error } : {}), ...(slept ? { slept } : {}) });
    } catch (err) {
      log.warn("Work map: state file write failed for {wiki}: {error}", { wiki, error: err instanceof Error ? err.message : String(err) });
    }
  };
  const refuse = async (reason: string): Promise<WorkMapRunResult> => {
    log.info("Work map run refused for {wiki}: {reason}", { wiki, reason });
    await record("refused", reason);
    return { outcome: "refused", reason };
  };
  const fail = async (reason: string, slept?: boolean): Promise<WorkMapRunResult> => {
    log.warn("Work map run failed for {wiki}: {reason}", { wiki, reason });
    await record("failed", reason, slept);
    return { outcome: "failed", reason };
  };

  // A throw anywhere below is recorded too: `failed` once the model was
  // called (it counts toward the day's gate), `refused` before.
  const progress = { modelCalled: false };
  try {
    return await organizeSteps(wiki, deps, runStart, signal, { refuse, fail, record }, progress);
  } catch (err) {
    if (signal?.aborted) return { outcome: "aborted" };
    const reason = `the run threw: ${err instanceof Error ? err.message : String(err)}`;
    return progress.modelCalled ? fail(reason) : refuse(reason);
  }
}

export interface RunOutcomes {
  refuse: (reason: string) => Promise<WorkMapRunResult>;
  /** `slept`: a timeout the machine slept through, which does not count towards the day's two tries. */
  fail: (reason: string, slept?: boolean) => Promise<WorkMapRunResult>;
  record: (outcome: "ok" | "refused" | "failed", error?: string, slept?: boolean) => Promise<void>;
}

async function organizeSteps(
  wiki: string,
  deps: WorkMapRunDeps,
  runStart: number,
  signal: AbortSignal | undefined,
  outcomes: RunOutcomes,
  progress: { modelCalled: boolean },
): Promise<WorkMapRunResult> {
  const org = workMapOrganizable(wiki, deps);
  if (!org.ok) return outcomes.refuse(org.reason);
  const { entry } = org;
  // The kind before the gate: a themes or areas wiki needs no claude-usage. A config
  // the run cannot read refuses: guessing `work` would overwrite a themes map.
  const configPath = path.join(entry.root, WIKI_READER_FILE);
  const configText = await deps.readText(configPath);
  if (configText === null && (await deps.exists?.(configPath))) {
    log.warn("Work map run for {wiki}: {file} exists but could not be read", { wiki, file: WIKI_READER_FILE });
    return outcomes.refuse(`${WIKI_READER_FILE} exists but could not be read`);
  }
  const kindRead = workMapKindFromReaderText(configText);
  if (!kindRead.ok) {
    log.warn("Work map run for {wiki}: {reason}", { wiki, reason: kindRead.reason });
    return outcomes.refuse(kindRead.reason);
  }
  const kind = kindRead.kind;
  const built =
    kind === "themes"
      ? await buildThemeMap(entry, deps, runStart, signal, outcomes, progress)
      : kind === "areas"
        ? await buildAreasKindMap(entry, deps, runStart, signal, outcomes, configText)
        : await buildWorkKindMap(entry, deps, runStart, signal, outcomes, progress);
  if ("result" in built) return built.result;
  return writeMap(entry, deps, signal, outcomes, built);
}

async function buildWorkKindMap(
  entry: WikiRegistryEntry,
  deps: WorkMapRunDeps,
  runStart: number,
  signal: AbortSignal | undefined,
  outcomes: RunOutcomes,
  progress: { modelCalled: boolean },
): Promise<Built> {
  const { refuse, fail } = outcomes;
  const warm = await gatherWarmInputs(entry.root, runStart, deps.inputs);
  if (signal?.aborted) return { result: { outcome: "aborted" } };
  if (!warm.ok) return { result: await refuse(warm.reason) };
  const index = warm.index;
  const work = index.work!;

  // What the earlier list needs is settled before the model is paid (D24); the
  // write reads both files again inside its lock.
  const readStored = storedReader(deps);
  const earlier = await readEarlierList(entry.root, readStored);
  if (!earlier.ok) return { result: await refuse(`the earlier work could not be read: ${earlier.reason}`) };
  if (earlier.fromCopy) log.warn("Work map run for {wiki}: {why}; its copy is used", { wiki: entry.name, why: earlier.fromCopy });
  const storedMap = await readStored(path.join(entry.root, WORK_MAP_FILE));
  if (storedMap.kind === "error") return { result: await refuse(`${WORK_MAP_FILE} exists but could not be read`) };
  const storedText = storedMap.kind === "text" ? storedMap.text : null;
  const previous = previousMapOf(storedText, "work");
  // The ids the model may bring back (D18, D22); in memory only.
  const known = withEarlierIds(previous, earlier.list, index.pages);
  const logText = await deps.readText(path.join(entry.root, "log.md"));
  // Effort-names P2: each declared effort's authored name, from the full index.
  const labels = effortLabelsOf(index.pages);
  const digest = buildWorkMapDigest({
    wiki: entry.name,
    nowMs: runStart,
    pages: index.pages,
    outgoing: index.outgoing,
    threads: work.threads,
    sessionsSinceMs: work.sinceMs,
    sessionsAsOfMs: work.asOfMs,
    gitTouches: index.gitTouches!,
    ...(index.gitMetadataFilter ? { metadataFilter: index.gitMetadataFilter } : {}),
    logText,
    resolveLink: (t) => index.resolve(t)?.relPath,
    previous: known,
    labels,
  });

  const warnings: string[] = [];
  const filter = index.gitMetadataFilter;
  const filterWarning = metadataFilterWarning(filter);
  if (filterWarning) warnings.push(filterWarning);
  if (storedText !== null && !readMapFile(storedText)) {
    warnings.push(`The stored map did not parse, so the efforts it held were not kept as earlier work; its bytes are in ${UNREADABLE_MAP_FILE}.`);
  }
  const prevActive = previous?.coverage.activePages;
  if (prevActive && digest.active.length < prevActive * WORK_MAP_DROP_WARN_RATIO) {
    warnings.push(`Active pages fell from ${prevActive} to ${digest.active.length} since the previous run.`);
  }

  const called = await callWorkMapModel(entry, deps, digest.text, WORK_MAP_SYSTEM_PROMPT, signal, outcomes, progress);
  if ("result" in called) return called;
  const { reply, raw } = called;
  const parsed = workMapAnswerSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    return { result: await fail(`the answer did not match the schema (${issues})`) };
  }
  const answer: WorkMapAnswer = parsed.data;
  const byRel = new Map(index.pages.map((p) => [p.relPath, p]));
  const sessionRefs = new Map((work.evidence?.contributions.rows ?? []).map((r) => [`${r[1]}\0${r[6]}`, r[0]]));
  const normalized = normalizeWorkMapAnswer(answer, {
    rel: digest.rel,
    nowMs: runStart,
    sessionsSinceMs: work.sinceMs,
    gitTouches: index.gitTouches!,
    workEvents: (rel) => byRel.get(rel)?.work?.events,
    sessionOf: (rel, lastMs) => sessionRefs.get(`${rel}\0${lastMs}`),
    declared: {
      pages: new Map(index.pages.flatMap((p) => {
        const slug = declaredEffortOf(p);
        return slug === undefined ? [] : [[p.relPath, slug] as const];
      })),
      previous: known,
      lastWorkMs: (rel) => Math.max(byRel.get(rel)?.gitTouchedMs ?? 0, byRel.get(rel)?.workedMs ?? 0),
      labels,
    },
    addedMs: (rel) => {
      const p = byRel.get(rel);
      return p ? pageAddedMs(p, runStart) : 0;
    },
    indexPaths: new Set(index.pages.map((p) => p.relPath)),
  });
  const map: WorkMap = {
    version: WORK_MAP_VERSION,
    wiki: entry.name,
    runAtMs: runStart,
    model: reply.model ?? deps.config.workMapModel,
    coverage: {
      sessionsSinceMs: work.sinceMs,
      sessionsAsOfMs: work.asOfMs,
      touchWindowDays: WORK_MAP_TOUCH_WINDOW_DAYS,
      activePages: digest.active.length,
      threads: digest.threads,
      logEntries: digest.logEntries,
      logEntriesInWindow: digest.logEntriesInWindow,
      digestChars: digest.text.length,
      ...(filter ? { metadataFilter: filter } : {}),
      warnings,
    },
    ...normalized,
    efforts: restoreOneLines(normalized.efforts, new Set(answer.efforts.map((e) => slugifyEffortId(e.id))), known, earlier.list),
    usage: usageOf(reply),
  };
  return {
    map,
    tonight: map,
    placing: { index, now: runStart },
    // The work kind gathers claude-usage's worked times (`gatherWarmInputs`).
    effortsPages: index.pages,
    commitMessage: `work-map: organize ${entry.name} (${map.efforts.length} efforts)`,
    logDone: () =>
      log.info("Work map for {wiki}: {efforts} effort(s), {needs} needs-you, {pages} active page(s)", {
        wiki: entry.name,
        efforts: map.efforts.length,
        needs: map.needsYou.length,
        pages: digest.active.length,
      }),
  };
}

/** The shared tail: write the map through the seam, record the attempt. */
async function writeMap(
  entry: WikiRegistryEntry,
  deps: WorkMapRunDeps,
  signal: AbortSignal | undefined,
  { refuse, fail, record }: RunOutcomes,
  built: BuiltMap,
): Promise<WorkMapRunResult> {
  const { map } = built;
  if (signal?.aborted) return { outcome: "aborted" };
  const wrote = await trackWrite((deps.write ?? writeWorkMapFile)({
    wikiDir: entry.root,
    content: `${JSON.stringify(map, null, 1)}\n`,
    commitMessage: built.commitMessage,
    ...(built.tonight ? { tonight: built.tonight } : {}),
    ...(built.placing ? { placing: built.placing } : {}),
    proceed: () => !signal?.aborted,
    ...(deps.isReadonly ? { isReadonly: deps.isReadonly } : {}),
    ...(deps.isReadonlyRoot ? { isReadonlyRoot: deps.isReadonlyRoot } : {}),
    ...(deps.commit !== undefined ? { commit: deps.commit } : {}),
  }));
  if (signal?.aborted && wrote.outcome === "noop") return { outcome: "aborted" };
  if (wrote.outcome === "forbidden" || wrote.outcome === "locked" || wrote.outcome === "error") {
    return (built.modelFree ? refuse : fail)(`the map was not written: ${wrote.reason}`);
  }
  await record("ok");
  built.logDone();
  // The pod's effort file follows the map; it logs its own failure and stops nothing.
  if (!signal?.aborted) {
    await trackWrite((deps.writeEfforts ?? writeEffortsFile)({
      wikiDir: entry.root,
      pages: built.effortsPages ?? [],
      worked: built.effortsPages !== undefined,
      proceed: () => !signal?.aborted,
      ...(deps.isReadonly ? { isReadonly: deps.isReadonly } : {}),
      ...(deps.isReadonlyRoot ? { isReadonlyRoot: deps.isReadonlyRoot } : {}),
    }));
  }
  return { outcome: "ok", map, written: wrote.outcome === "written" };
}

/** The coverage warning for a degraded git metadata filter (the card shows it as written). */
export function metadataFilterWarning(filter: { degraded: boolean; reason?: string; pages?: number } | undefined): string | null {
  if (!filter?.degraded) return null;
  return filter.reason === "steps"
    ? `The git walk left ${filter.pages} page(s) with only metadata-only commits unverified; a stamp burst may count as recent work.`
    : "The git walk ran out of time filtering metadata-only commits; a stamp burst may count as recent work.";
}
