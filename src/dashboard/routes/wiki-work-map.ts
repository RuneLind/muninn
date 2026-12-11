/**
 * The work map's routes (`src/wiki/work-map/`). The first three are in the
 * `wiki` tool group, so `MUNINN_PROFILE=nais` drops them with the rest of the
 * filesystem-bound wiki surface; the areas GET is in `wiki-read` (P6a,
 * {@link registerWikiAreasRoute}).
 *
 *  - `GET /api/wiki/work-map?wiki=` reads `.work-map.json` (a work or themes
 *    map; an `areas` map answers `map: null`, as no work map) and adds
 *    `organizable` (this instance runs the loop for this wiki) and, on that
 *    instance, the last attempt and its error from the state file. A local
 *    read: no model call, no spawn.
 *  - `POST /api/wiki/work-map/refresh?wiki=[&force=1]` starts a run, or joins
 *    the one in flight, and answers 202 at once — a run can outlast Bun's 255 s
 *    `idleTimeout`, so the card polls the GET. It refuses with 403, before any
 *    model call, unless the `organizable` predicate holds here (the per-wiki
 *    egress guard alone checks only readonly roots), and with 429 when the last
 *    success, or the newest post-model failure, is under 10 minutes old and
 *    the request does not say `force=1`. The 429 is not recorded as an
 *    attempt, so it never touches the loop's retry gate.
 *  - `POST /api/wiki/work-map/draft-hub?wiki=` with `{key}` (plan
 *    `muninn-theme-map-hub-drafts`, P2) drafts one hub into the gardener gate:
 *    `key` is a gap item's `needKey` or `hub:<relPath>` for a drifting hub. It
 *    answers 202 with a job id, and `GET …/draft-hub/status?wiki=&job=` answers
 *    the job, because a draft plus its check can pass Bun's 255 s idle timeout.
 *    Guards in order: 415, the instance and per-root read-only refusals (403),
 *    the gardener bot (400), `organizable` (403), a missing key (400), a
 *    gardener run in flight (409, an advisory look at the lock that takes
 *    nothing), the map and the key (404), then the plan's refusals (409). The
 *    job itself still takes the lock; a run that starts in between answers 409
 *    there. The
 *    GET adds `hubDrafts` on the write owner: each key with a live `hub:` row,
 *    `{proposalId, drifted}`.
 *  - `GET /api/wiki/work-map/checks?wiki=` is the card's GitHub check
 *    (`work-map/gh-check.ts`). It spawns `gh`, so it is on `SIDE_EFFECTING_GETS`.
 *  - `GET /api/wiki/areas?wiki=` serves an `areas` map (plan
 *    `muninn-fag-wiki-areas`, P3) and one field more, `withoutMe`: the name in
 *    `WIKI_ANSWER_OWNER` with its `(IDENT)` stripped, computed here so no name
 *    is committed, and `mapError` when the file is there but reads as no map of
 *    any kind (as the work-map GET), and `jiraBrowseUrl` from the wiki's
 *    `.wiki-reader.json` (P4b; config, not stored in the map, which holds no
 *    href). Nothing else: no `organizable`, no run state. A local read. On
 *    the read slice it drops `withoutMe` (P6a).
 */

import type { Context, Hono } from "hono";
import path from "node:path";
import type { Config } from "../../config.ts";
import { getLog } from "../../logging.ts";
import { isReadonlyWikiRoot, wikiNoEgressReason } from "../../wiki/readonly.ts";
import { getWikiRegistry } from "../../wiki/registry-memo.ts";
import { resolveWikiRequest } from "../../wiki/registry.ts";
import { checkWorkMapPrs, disabledChecksBody } from "../../wiki/work-map/gh-check.ts";
import { workMapRunDepsFor } from "../../wiki/work-map/loop.ts";
import { startWorkMapRun, WIKI_READER_FILE, workMapOrganizable, workMapRunInFlight, type WorkMapRunDeps } from "../../wiki/work-map/run.ts";
import { jiraBrowseUrlFromReaderText } from "../../wiki/work-map/areas-config.ts";
import { readMapFile } from "../../wiki/work-map/map-file.ts";
import { WORK_SURFACE_KINDS } from "../../wiki/work-map/kind.ts";
import { parseQuestionTarget } from "../../utils/config-parsers.ts";
import { WORK_MAP_FILE } from "../../wiki/work-map/write.ts";
import { requireJsonRequest } from "./json-request.ts";
import { discoverAllBots, type BotConfig } from "../../bots/config.ts";
import { gardenerLockBusy, runExclusive } from "../../gardener/backlog.ts";
import { listingDrift } from "../../gardener/apply.ts";
import { gapTopicKey, planHubDraft, runHubDraft, type HubDraftAnswer, type HubDraftDeps, type HubDraftTarget } from "../../gardener/hub-draft.ts";
import { defaultHubDraftDeps, readWikiRel } from "../../gardener/hub-draft-run.ts";
import { listLiveHubProposals, type WikiProposal } from "../../db/wiki-proposals.ts";
import { getWikiIndex, type WikiIndex } from "../../wiki/store.ts";
import { needKey } from "../../wiki/work-map/ids.ts";
import type { ThemeMap } from "../../wiki/work-map/theme-schema.ts";
import { randomUUID } from "node:crypto";
import { readonlyRefusal } from "./route-utils.ts";

const log = getLog("dashboard", "wiki-work-map");

/** The ↻ cooldown: a POST under this long after the last success, or after
 *  the START of the last post-model failure (an attempt's `at` is its start),
 *  needs `force=1`. */
export const WORK_MAP_REFRESH_COOLDOWN_MS = 10 * 60_000;

/** The hub-draft route's seams; tests replace them, production uses the defaults. */
export interface HubDraftRouteDeps {
  bots: () => readonly BotConfig[];
  runExclusive: <T>(botName: string, work: () => Promise<T>) => Promise<T> | null;
  /** Whether `runExclusive` would refuse now; read before any index or DB read. */
  inFlight: (botName: string) => boolean;
  draftDeps: (bot: BotConfig, wiki: string, root: string) => HubDraftDeps;
  /** The GET's `hubDrafts`: the live `hub:` rows, the index and page reads `listingDrift` needs. */
  liveHubRows: (wiki: string) => Promise<WikiProposal[]>;
  getIndex: (root: string) => Promise<WikiIndex | null>;
  readText: (root: string, relPath: string) => Promise<string | null>;
}

/** Bot configs are static until restart: discovered once. */
let cachedBots: BotConfig[] | null = null;

function defaultHubDraftRouteDeps(config: Config): HubDraftRouteDeps {
  return {
    bots: () => (cachedBots ??= discoverAllBots()),
    runExclusive,
    inFlight: (botName) => gardenerLockBusy(botName),
    draftDeps: (bot, wiki, root) => defaultHubDraftDeps(config, bot, wiki, root),
    liveHubRows: (wiki) => listLiveHubProposals(wiki),
    getIndex: (root) => getWikiIndex({ root }),
    readText: readWikiRel,
  };
}

interface HubDraftJob {
  wiki: string;
  key: string;
  startedAt: number;
  answer?: HubDraftAnswer;
}
/** Jobs by id, the newest {@link HUB_DRAFT_JOBS_KEPT}; in memory, like the refresh run. */
const hubDraftJobs = new Map<string, HubDraftJob>();
const HUB_DRAFT_JOBS_KEPT = 50;

export function __resetHubDraftJobsForTest(): void {
  hubDraftJobs.clear();
}

/** The gardener bot that owns a wiki: the bot whose name is the wiki's. */
function hubDraftBot(bots: readonly BotConfig[], wiki: string): BotConfig | undefined {
  return bots.find((b) => !!b.wikiDir && b.name.toLowerCase() === wiki.toLowerCase());
}

/** The theme-map key a click names, or null when the current map has none. */
export function hubDraftTarget(map: ThemeMap, key: string): HubDraftTarget | null {
  if (key.startsWith("hub:")) {
    const relPath = key.slice("hub:".length);
    return (map.coverage.driftHubList ?? []).some((h) => h.relPath === relPath) ? { kind: "drift", relPath } : null;
  }
  const item = map.needsYou.find((n) => n.kind === "gap" && needKey(n) === key);
  return item ? { kind: "gap", item } : null;
}

/**
 * `hubDrafts` for the GET: each card key with a live `hub:` row, and whether
 * the gate marks it drifted (`listingDrift`). A drift row's key is its topic
 * key; a gap row's is the gap item's `needKey`, matched through `gapTopicKey`.
 */
export async function hubDraftsFor(map: ThemeMap, rows: readonly WikiProposal[], index: WikiIndex | null, read: (rel: string) => Promise<string | null>): Promise<Record<string, { proposalId: string; drifted: boolean }>> {
  const out: Record<string, { proposalId: string; drifted: boolean }> = {};
  const gapKeys = new Map(map.needsYou.filter((n) => n.kind === "gap").map((n) => [gapTopicKey(n.title), needKey(n)]));
  for (const row of rows) {
    const key = row.topicKey.startsWith("hub:gap:") ? gapKeys.get(row.topicKey) : row.topicKey;
    if (!key || out[key]) continue;
    const drifted = row.status === "draft" && listingDrift(row, await read(row.targetPath), index) !== null;
    out[key] = { proposalId: row.id, drifted };
  }
  return out;
}

function resolve(c: Context, deps: WorkMapRunDeps) {
  const { entry } = resolveWikiRequest([...deps.registry()], c.req.query("wiki"), c.req.query("bot"), undefined);
  return entry;
}

export function registerWikiWorkMapRoutes(
  app: Hono,
  config: Config,
  depsFor: () => WorkMapRunDeps = () => workMapRunDepsFor(config),
  hubDeps: () => HubDraftRouteDeps = () => defaultHubDraftRouteDeps(config),
): void {
  app.get("/api/wiki/work-map", async (c) => {
    const deps = depsFor();
    if (!c.req.query("wiki")?.trim()) return c.json({ error: "wiki is required" }, 400);
    const entry = resolve(c, deps);
    if (!entry) return c.json({ error: "no wiki configured for that name" }, 404);
    const text = await deps.readText(path.join(entry.root, WORK_MAP_FILE));
    const stored = text === null ? null : readMapFile(text);
    // An areas map is no work map here: the card, rail and effort page read this GET.
    const map = stored && WORK_SURFACE_KINDS.includes(stored.kind) ? stored.map : null;
    const org = workMapOrganizable(entry.name, deps);
    const body: Record<string, unknown> = {
      wiki: entry.name,
      map,
      ...(text !== null && stored === null ? { mapError: `${WORK_MAP_FILE} could not be read as a work map` } : {}),
      organizable: org.ok,
    };
    if (!org.ok) body.organizableReason = org.reason;
    else {
      const state = await deps.state.read(entry.name);
      const last = state?.attempts[0];
      if (last) body.lastAttempt = last;
      if (state?.lastSuccessAt !== undefined) body.lastSuccessAt = state.lastSuccessAt;
      const running = workMapRunInFlight(entry.name);
      if (running) body.running = running;
      if (stored?.kind === "themes") {
        // Best effort: a failed read leaves the card's buttons in their Draft state.
        try {
          const h = hubDeps();
          const rows = await h.liveHubRows(entry.name);
          body.hubDrafts = rows.length ? await hubDraftsFor(stored.map, rows, await h.getIndex(entry.root), (rel) => h.readText(entry.root, rel)) : {};
        } catch (err) {
          log.warn("Reading the hub drafts for {wiki} failed: {error}", { wiki: entry.name, error: err instanceof Error ? err.message : String(err) });
        }
      }
    }
    return c.json(body);
  });

  app.post("/api/wiki/work-map/draft-hub", async (c) => {
    const notJson = requireJsonRequest(c);
    if (notJson) return notJson;
    const readonly = readonlyRefusal(c, log);
    if (readonly) return readonly;
    const deps = depsFor();
    if (!c.req.query("wiki")?.trim()) return c.json({ error: "wiki is required" }, 400);
    const entry = resolve(c, deps);
    if (!entry) return c.json({ error: "no wiki configured for that name" }, 404);
    if ((deps.isReadonlyRoot ?? isReadonlyWikiRoot)(entry.root)) {
      log.info("Read-only wiki {wiki} refused POST /api/wiki/work-map/draft-hub (no model calls)", { wiki: entry.name });
      return c.json({ error: wikiNoEgressReason(entry.name, entry.root), readonly: true }, 403);
    }
    const h = hubDeps();
    const bot = hubDraftBot(h.bots(), entry.name);
    if (!bot) return c.json({ error: "no gardener bot owns this wiki" }, 400);
    if (bot.gardener?.enabled === false) return c.json({ error: "the wiki gardener is disabled for this bot" }, 400);
    const org = workMapOrganizable(entry.name, deps);
    if (!org.ok) return c.json({ error: org.reason, organizable: false }, 403);
    let key: unknown;
    try {
      key = ((await c.req.json()) as { key?: unknown }).key;
    } catch {
      return c.json({ error: "the body must be JSON" }, 400);
    }
    if (typeof key !== "string" || !key.trim()) return c.json({ error: "key is required" }, 400);
    const busy = { error: "a gardener run is already in flight for this bot" };
    if (h.inFlight(bot.name)) return c.json(busy, 409);
    const text = await deps.readText(path.join(entry.root, WORK_MAP_FILE));
    const stored = text === null ? null : readMapFile(text);
    if (stored?.kind !== "themes") return c.json({ error: "this wiki has no theme map" }, 404);
    const target = hubDraftTarget(stored.map, key);
    if (!target) return c.json({ error: "no draftable item for that key in the current map" }, 404);
    try {
      const draftDeps = h.draftDeps(bot, entry.name, entry.root);
      const plan = await planHubDraft(stored.map, target, draftDeps);
      if ("status" in plan) return c.json(plan.body, plan.status);
      // Two model calls under the bot's gardener lock: a weekly run that fires
      // meanwhile skips its week, as it does behind a source-draft run-now.
      const run = h.runExclusive(bot.name, () => runHubDraft(plan, draftDeps));
      if (run === null) return c.json(busy, 409);
      const id = randomUUID();
      const job: HubDraftJob = { wiki: entry.name, key, startedAt: Date.now() };
      hubDraftJobs.set(id, job);
      for (const old of hubDraftJobs.keys()) {
        if (hubDraftJobs.size <= HUB_DRAFT_JOBS_KEPT) break;
        hubDraftJobs.delete(old);
      }
      run.then(
        (answer) => (job.answer = answer),
        (err) => (job.answer = { status: 500, body: { error: err instanceof Error ? err.message : String(err) } }),
      );
      return c.json({ job: id, key, startedAt: job.startedAt }, 202);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.error("Hub draft for {wiki} {key} failed: {error}", { wiki: entry.name, key, error: message });
      return c.json({ error: message }, 500);
    }
  });

  app.get("/api/wiki/work-map/draft-hub/status", (c) => {
    const job = hubDraftJobs.get(c.req.query("job") ?? "");
    if (!job || job.wiki.toLowerCase() !== (c.req.query("wiki") ?? "").toLowerCase()) return c.json({ error: "no such hub-draft job" }, 404);
    if (!job.answer) return c.json({ state: "running", key: job.key, startedAt: job.startedAt });
    return c.json({ state: "done", key: job.key, status: job.answer.status, ...job.answer.body });
  });

  // The card's GitHub check, outside `workMapCache`, so the map GET stays a file
  // read for every surface that shares it. A wiki with no work map, a themes map
  // or a read-only root never reaches `gh`.
  app.get("/api/wiki/work-map/checks", async (c) => {
    const deps = depsFor();
    if (!c.req.query("wiki")?.trim()) return c.json({ error: "wiki is required" }, 400);
    const entry = resolve(c, deps);
    if (!entry) return c.json({ error: "no wiki configured for that name" }, 404);
    const text = await deps.readText(path.join(entry.root, WORK_MAP_FILE));
    const stored = text === null ? null : readMapFile(text);
    if (!stored || stored.kind !== "work") return c.json({ error: "this wiki has no work map to check" }, 404);
    if (!deps.ghCheck || (deps.isReadonlyRoot ?? isReadonlyWikiRoot)(entry.root)) return c.json(disabledChecksBody(deps.now()));
    try {
      return c.json(await checkWorkMapPrs({ wiki: entry.name, root: entry.root, map: stored.map }, deps.ghCheck, deps.now));
    } catch (err) {
      log.warn("The GitHub check for {wiki} failed: {error}", { wiki: entry.name, error: err instanceof Error ? err.message : String(err) });
      return c.json({ error: "the GitHub check failed" }, 500);
    }
  });

  app.post("/api/wiki/work-map/refresh", async (c) => {
    const notJson = requireJsonRequest(c);
    if (notJson) return notJson;
    const readonly = readonlyRefusal(c, log);
    if (readonly) return readonly;
    const deps = depsFor();
    if (!c.req.query("wiki")?.trim()) return c.json({ error: "wiki is required" }, 400);
    const entry = resolve(c, deps);
    if (!entry) return c.json({ error: "no wiki configured for that name" }, 404);
    // The per-wiki egress prologue, before anything else touches the wiki.
    if ((deps.isReadonlyRoot ?? isReadonlyWikiRoot)(entry.root)) {
      log.info("Read-only wiki {wiki} refused POST /api/wiki/work-map/refresh (no model calls)", { wiki: entry.name });
      return c.json({ error: wikiNoEgressReason(entry.name, entry.root), readonly: true }, 403);
    }
    const org = workMapOrganizable(entry.name, deps);
    if (!org.ok) return c.json({ error: org.reason, organizable: false }, 403);
    const running = workMapRunInFlight(entry.name);
    if (running) return c.json({ joined: true, startedAt: running.startedAt }, 202);
    const force = c.req.query("force") === "1";
    if (!force) {
      const state = await deps.state.read(entry.name);
      const last = state?.lastSuccessAt;
      const now = deps.now();
      if (last !== undefined && now - last < WORK_MAP_REFRESH_COOLDOWN_MS) {
        return c.json(
          {
            error: "the work map ran less than 10 minutes ago",
            lastSuccessAt: last,
            retryAfterMs: WORK_MAP_REFRESH_COOLDOWN_MS - (now - last),
          },
          429,
        );
      }
      const failedAt = state?.attempts.find((a) => a.outcome === "failed")?.at;
      if (failedAt !== undefined && now - failedAt < WORK_MAP_REFRESH_COOLDOWN_MS) {
        return c.json(
          {
            error: "a work map run that failed started less than 10 minutes ago",
            lastFailedAt: failedAt,
            retryAfterMs: WORK_MAP_REFRESH_COOLDOWN_MS - (now - failedAt),
          },
          429,
        );
      }
    }
    const run = startWorkMapRun(entry.name, deps);
    run.promise.catch(() => {});
    return c.json({ joined: run.joined, startedAt: run.startedAt }, 202);
  });
}

/**
 * `GET /api/wiki/areas?wiki=` — in the `wiki-read` group (P6a), so the `nais`
 * pod serves it beside the reader, and in `WIKI_READ_SLICE_PATHS`.
 *
 * The kind is the map's own (`readMapFile`), never the reader config's: the
 * pod's fag wiki has no `.wiki-reader.json`. A work or themes map is never
 * served here (`map: null`). On the read slice (`readSliceOnly`) only a
 * read-only root resolves, as on every read route (`wiki-read-scope.ts`), and
 * the owner-derived `withoutMe` is left out; `jiraBrowseUrl` is read from the
 * root's `.wiki-reader.json` as elsewhere, so it is null on the pod.
 */
export function registerWikiAreasRoute(
  app: Hono,
  config: Config,
  readSliceOnly: boolean,
  depsFor: () => WorkMapRunDeps = () => workMapRunDepsFor(config),
): void {
  app.get("/api/wiki/areas", async (c) => {
    const deps = depsFor();
    if (!c.req.query("wiki")?.trim()) return c.json({ error: "wiki is required" }, 400);
    const isReadonlyRoot = deps.isReadonlyRoot ?? isReadonlyWikiRoot;
    const registry = readSliceOnly ? deps.registry().filter((e) => isReadonlyRoot(e.root)) : [...deps.registry()];
    const { entry } = resolveWikiRequest(registry, c.req.query("wiki"), c.req.query("bot"), undefined);
    if (!entry) return c.json({ error: "no wiki configured for that name" }, 404);
    const text = await deps.readText(path.join(entry.root, WORK_MAP_FILE));
    const stored = text === null ? null : readMapFile(text);
    const owner = config.wikiAnswers?.owner;
    return c.json({
      map: stored?.kind === "areas" ? stored.map : null,
      ...(readSliceOnly ? {} : { withoutMe: owner ? (parseQuestionTarget(owner)?.name ?? null) : null }),
      jiraBrowseUrl: jiraBrowseUrlFromReaderText(await deps.readText(path.join(entry.root, WIKI_READER_FILE))),
      ...(text !== null && stored === null ? { mapError: `${WORK_MAP_FILE} could not be read` } : {}),
    });
  });
}
