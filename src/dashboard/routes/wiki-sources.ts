/**
 * The Sync tab's sources (mimir plan `muninn-wiki-status-loop`, PR 2), in the
 * `wiki` tool group: `MUNINN_PROFILE=nais` drops them with the rest of the
 * filesystem-bound wiki surface.
 *
 *  - `GET /api/wiki/sources?wiki=` — `{ wiki, now, pill, entries }`: one
 *    entry per row of the plan's «The sources and their clocks»
 *    (`src/wiki/sources/entries.ts`) and the card's pill, the worst entry.
 *  - `GET /api/wiki/sources/overview` — `{ wikis: [{ ...that body, html }] }`
 *    for every registered wiki in `WORK_MAP_WIKIS` or `STATUS_SWEEP_WIKIS`, for
 *    the `/models` card; `html` is the Sync tab's own list, so both surfaces
 *    show one rendering.
 *
 * Each row reads the in-process state an existing GET route reads, never this
 * server over HTTP: the work map's state file and map file (`GET
 * /api/wiki/work-map`), the card check's cache (`cardCheckCacheView`, no ask),
 * the facts file's `stat`, the status run's store (`GET
 * /api/wiki/status-sweep`, its pid probes included), the stored sweep's
 * `meta.jiraSnapshot`, the triage log and state (`triageStatusFor`), the
 * newest Stale check verdict (one DB read), the boot record and the last boot
 * line this process answered (`lastOwnBootLine`), the repo sync ledger, and
 * the registry's collections. No spawn, no git, no outbound call, no write.
 */

import { stat } from "node:fs/promises";
import path from "node:path";
import type { Hono } from "hono";
import type { Config } from "../../config.ts";
import { newestStaleVerdictAt } from "../../db/wiki-stale-verdicts.ts";
import { getLog } from "../../logging.ts";
import { getSyncLedgerEntry } from "../../sync/run.ts";
import { getSyncRepos } from "../../sync/config.ts";
import { describeSyncState, syncTone, type SyncLedgerEntry } from "../../sync/decide.ts";
import { WIKI_FACTS_FILE } from "../../wiki/live-facts.ts";
import { isReadonlyWikiRoot, isWikiReadonly, sameWikiRoot } from "../../wiki/readonly.ts";
import { getWikiRegistry } from "../../wiki/registry-memo.ts";
import { resolveWikiRequest, type WikiRegistryEntry } from "../../wiki/registry.ts";
import { buildSources, sourcesPill, type SourceFacts, type SourcesBody } from "../../wiki/sources/entries.ts";
import { statusSweepDepsFor } from "../../wiki/status-sweep/loop.ts";
import { decideStatusSweepRequest, statusSweepLiveness, statusSweepRunnable, type StatusSweepDeps } from "../../wiki/status-sweep/run.ts";
import { bootRecord } from "../../wiki/step-checks/boot-record.ts";
import { cardCheckCacheView, ghCheckDisabled } from "../../wiki/work-map/gh-check.ts";
import { workMapRunDepsFor } from "../../wiki/work-map/loop.ts";
import { readMapFile } from "../../wiki/work-map/map-file.ts";
import { workMapOrganizable, workMapRunInFlight, type WorkMapRunDeps } from "../../wiki/work-map/run.ts";
import { WORK_MAP_FILE } from "../../wiki/work-map/write.ts";
import { syncListHtml } from "../views/components/wiki-sync-tab.ts";
import { lastOwnBootLine } from "./wiki-boot-line.ts";
import { realTriageStatusDeps, triageStatusFor } from "./wiki-decision-triage-status.ts";

const log = getLog("dashboard", "wiki-sources");

export const SOURCES_PATH = "/api/wiki/sources";
export const SOURCES_OVERVIEW_PATH = "/api/wiki/sources/overview";

/** Every reader a row needs; tests replace any of them. */
export interface SourcesDeps {
  now: () => number;
  registry: () => readonly WikiRegistryEntry[];
  isReadonly: () => boolean;
  isReadonlyRoot: (root: string) => boolean;
  workMap: () => WorkMapRunDeps;
  sweep: () => StatusSweepDeps;
  /** The triage status route's answer for a wiki, as the row reads it. */
  triage: (wiki: string) => Promise<SourceFacts["triage"]>;
  /** The overview's wikis: `WORK_MAP_WIKIS` and `STATUS_SWEEP_WIKIS`. */
  listed: () => readonly string[];
  ghDisabled: () => boolean;
  ghCache: (wiki: string, now: number) => { lastAnswerAt: number | null; failure: string | null };
  mtime: (abs: string) => Promise<number | null>;
  staleNewestAt: (wiki: string) => Promise<number | null>;
  boot: () => Promise<SourceFacts["muninn"]["start"]>;
  bootLine: () => SourceFacts["muninn"]["line"];
  /** The SYNC_REPOS entry covering the wiki and its raw ledger entry; the route reads `decide.ts`'s verdicts off it. */
  repoSync: (root: string) => { repo: string | null; ledger: SyncLedgerEntry | null };
}

export function realSourcesDeps(config: Config): SourcesDeps {
  return {
    now: Date.now,
    registry: getWikiRegistry,
    isReadonly: isWikiReadonly,
    isReadonlyRoot: isReadonlyWikiRoot,
    workMap: () => workMapRunDepsFor(config),
    sweep: () => statusSweepDepsFor(config),
    triage: async (wiki) => {
      const t = await triageStatusFor(wiki, realTriageStatusDeps(config));
      const r = t.status?.lastRun ?? null;
      return { off: t.off, lastRun: r ? { at: r.at, outcome: r.outcome, reason: r.reason, cards: r.cards } : null, nextDueAt: t.status?.nextDueAt ?? null };
    },
    listed: () => [...config.workMapWikis, ...statusSweepDepsFor(config).config.wikis],
    ghDisabled: () => ghCheckDisabled(),
    ghCache: cardCheckCacheView,
    mtime: async (abs) => {
      try {
        return (await stat(abs)).mtimeMs;
      } catch {
        return null;
      }
    },
    staleNewestAt: newestStaleVerdictAt,
    boot: async () => {
      const r = await bootRecord();
      return r.known ? { known: true, commit: r.commit, pr: r.pr, at: r.at } : { known: false, reason: r.reason, at: r.at };
    },
    bootLine: () => {
      const l = lastOwnBootLine();
      return l ? { text: l.text, restart: l.restart, readAt: l.readAt } : null;
    },
    repoSync: (root) => {
      const repo = getSyncRepos().repos.find((r) => (r.wikiRoot && sameWikiRoot(r.wikiRoot, root)) || (r.containedWikiRoots ?? []).some((w) => sameWikiRoot(w, root)));
      if (!repo) return { repo: null, ledger: null };
      return { repo: repo.name, ledger: getSyncLedgerEntry(repo.name) };
    },
  };
}

/** A reader that throws gives its row's off answer and a log line, never a 500 for the whole list. */
async function guarded<T>(what: string, wiki: string, fn: () => Promise<T>, fallback: (msg: string) => T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.warn("Sources: {what} for {wiki} could not be read: {error}", { what, wiki, error: msg });
    return fallback(msg);
  }
}

/** The facts every row reads, for one registered wiki. */
export async function readSourceFacts(entry: WikiRegistryEntry, deps: SourcesDeps): Promise<SourceFacts> {
  const wiki = entry.name;
  const readonlyRoot = deps.isReadonlyRoot(entry.root);

  const workMap = await guarded("the work map", wiki, async (): Promise<SourceFacts["workMap"]> => {
    const wm = deps.workMap();
    const text = await wm.readText(path.join(entry.root, WORK_MAP_FILE));
    const stored = text === null ? null : readMapFile(text);
    const mapRunAt = stored && (stored.kind === "work" || stored.kind === "themes") ? stored.map.runAtMs : null;
    const org = workMapOrganizable(wiki, wm);
    if (!org.ok) return { organizable: false, reason: org.reason, mapRunAt };
    const state = await wm.state.read(wiki);
    const last = state?.attempts[0];
    return {
      organizable: true,
      mapRunAt,
      ...(state?.lastSuccessAt !== undefined ? { lastSuccessAt: state.lastSuccessAt } : {}),
      ...(last ? { lastAttempt: { at: last.at, outcome: last.outcome, ...(last.error ? { error: last.error } : {}) } } : {}),
      ...(workMapRunInFlight(wiki) ? { running: true } : {}),
    };
  }, (msg) => ({ organizable: false, reason: `could not be read: ${msg}`, mapRunAt: null }));

  const ghOff = deps.ghDisabled() ? "WORK_MAP_GH_CHECK is off" : readonlyRoot ? "this wiki's root is readonly" : workMap.mapRunAt === null ? "this wiki has no work map" : null;
  const cache = deps.ghCache(wiki, deps.now());
  const github: SourceFacts["github"] = { off: ghOff, lastAnswerAt: cache.lastAnswerAt, ...(cache.failure ? { failure: cache.failure } : {}) };

  const sd = deps.sweep();
  const sweepRead = await guarded(
    "the status run",
    wiki,
    async () => {
      const gate = statusSweepRunnable(wiki, sd);
      const d = await decideStatusSweepRequest({ kind: "run-now", wiki, force: true }, sd);
      const runningWiki = d.verdict === "join" ? wiki : d.verdict === "busy" ? d.running.wiki : null;
      // Per wiki, not from the one verdict: a flight here for Y says nothing of X's child in another process.
      const live = await statusSweepLiveness(wiki, sd);
      const [{ state, fault }, result] = await Promise.all([sd.store.readWithFault(wiki), sd.store.readResult(wiki)]);
      const a = state?.attempts[0];
      const sweep: SourceFacts["sweep"] = {
        off: gate.ok ? null : gate.reason,
        runnable: gate.ok,
        live,
        ...(fault ? { fault } : {}),
        ...(runningWiki && runningWiki.toLowerCase() !== wiki.toLowerCase() ? { busyWith: runningWiki } : {}),
        ...(state?.lastSuccessAt !== undefined ? { lastSuccessAt: state.lastSuccessAt } : {}),
        ...(a
          ? {
              lastAttempt: {
                startedAt: a.startedAt,
                ...(a.finishedAt !== undefined ? { finishedAt: a.finishedAt } : {}),
                outcome: a.outcome,
                pages: a.pages,
                ...(a.error ? { error: a.error } : {}),
                ...(a.staleError ? { staleError: a.staleError } : {}),
              },
            }
          : {}),
      };
      return { sweep, meta: metaOf(result) };
    },
    (msg) => ({ sweep: { off: `could not be read: ${msg}`, runnable: false, live: null } as SourceFacts["sweep"], meta: null }),
  );

  const factsMtime = await deps.mtime(path.join(entry.root, WIKI_FACTS_FILE));
  const factsMeta = sweepRead.meta?.facts;
  const facts: SourceFacts["facts"] = {
    mtimeMs: factsMtime,
    writer: sweepRead.sweep.off === null,
    ...(factsMeta && typeof factsMeta.prs === "number" ? { prs: factsMeta.prs } : {}),
    ...(factsMeta && typeof factsMeta.keys === "number" ? { keys: factsMeta.keys } : {}),
    ...(factsMeta && typeof factsMeta.error === "string" ? { error: factsMeta.error } : {}),
  };
  const jira: SourceFacts["jira"] = sweepRead.meta ? { snapshot: typeof sweepRead.meta.jiraSnapshot === "string" ? sweepRead.meta.jiraSnapshot : null } : null;

  const triage = await guarded(
    "the decision triage",
    wiki,
    () => deps.triage(wiki),
    (msg) => ({ off: `could not be read: ${msg}`, lastRun: null, nextDueAt: null }),
  );

  const stale: SourceFacts["stale"] = deps.isReadonly()
    ? { off: "the instance is readonly: the Stale check runs on the write owner", newestAt: null }
    : await guarded("the Stale check", wiki, async () => ({ off: null, newestAt: await deps.staleNewestAt(wiki) }), (msg) => ({ off: null, newestAt: null, error: msg }));

  const start = await guarded("the boot record", wiki, () => deps.boot(), (msg) => ({ known: false as const, reason: msg, at: deps.now() }));

  return {
    wiki,
    workMap,
    github,
    facts,
    sweep: sweepRead.sweep,
    jira,
    triage,
    stale,
    muninn: { start, line: deps.bootLine() },
    repoSync: repoSyncFacts(deps.repoSync(entry.root), deps.now()),
    index: { collections: entry.collections ?? [] },
  };
}

/** The row's facts: /models' card tone (`syncTone`) and label (`describeSyncState`) for the same ledger. */
function repoSyncFacts(r: { repo: string | null; ledger: SyncLedgerEntry | null }, now: number): SourceFacts["repoSync"] {
  const l = r.ledger;
  if (!r.repo || !l) return { repo: r.repo, ledger: null };
  return {
    repo: r.repo,
    ledger: {
      state: l.state,
      syncTone: syncTone(l, now),
      label: describeSyncState(l.state, l.reason),
      lastSuccessMs: l.lastSuccessMs,
      lastRunMs: l.lastRunMs,
      ...(l.lastError ? { lastError: l.lastError } : {}),
    },
  };
}

/** The stored sweep's `meta`, or null when there is no result. */
function metaOf(result: unknown): { jiraSnapshot?: unknown; facts?: { prs?: unknown; keys?: unknown; error?: unknown } } | null {
  if (!result || typeof result !== "object") return null;
  const meta = (result as { meta?: unknown }).meta;
  return meta && typeof meta === "object" ? (meta as ReturnType<typeof metaOf>) : null;
}

export async function sourcesBodyFor(entry: WikiRegistryEntry, deps: SourcesDeps): Promise<SourcesBody> {
  const facts = await readSourceFacts(entry, deps);
  const now = deps.now();
  const entries = buildSources(facts, now);
  return { wiki: entry.name, now, pill: sourcesPill(entries), entries };
}

export function registerWikiSourcesRoutes(app: Hono, config: Config, depsFor: () => SourcesDeps = () => realSourcesDeps(config)): void {
  app.get(SOURCES_PATH, async (c) => {
    if (!c.req.query("wiki")?.trim()) return c.json({ error: "wiki is required" }, 400);
    const deps = depsFor();
    const { entry } = resolveWikiRequest([...deps.registry()], c.req.query("wiki"), c.req.query("bot"), undefined);
    if (!entry) return c.json({ error: "no wiki configured for that name" }, 404);
    try {
      return c.json(await sourcesBodyFor(entry, deps));
    } catch (err) {
      log.error("Sources for {wiki} failed: {error}", { wiki: entry.name, error: err instanceof Error ? err.message : String(err) });
      return c.json({ error: "the sources could not be read" }, 500);
    }
  });

  app.get(SOURCES_OVERVIEW_PATH, async (c) => {
    const deps = depsFor();
    try {
      const registry = deps.registry();
      const seen = new Set<string>();
      const entries: WikiRegistryEntry[] = [];
      for (const name of deps.listed()) {
        const e = registry.find((r) => r.name.toLowerCase() === name.toLowerCase());
        if (e && !seen.has(e.name.toLowerCase())) {
          seen.add(e.name.toLowerCase());
          entries.push(e);
        }
      }
      const wikis = await Promise.all(
        entries.map(async (e) => {
          const body = await sourcesBodyFor(e, deps);
          return { ...body, html: syncListHtml(body, { runs: {} }) };
        }),
      );
      return c.json({ wikis });
    } catch (err) {
      log.error("The sources overview failed: {error}", { error: err instanceof Error ? err.message : String(err) });
      return c.json({ error: "the sources overview could not be read" }, 500);
    }
  });
}
