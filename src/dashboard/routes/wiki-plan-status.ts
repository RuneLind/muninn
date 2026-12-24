/**
 * The Your work card's Status tab (mimir plan `muninn-wiki-status-loop`, PR 3),
 * in the `wiki` tool group, so `MUNINN_PROFILE=nais` drops both routes.
 *
 *  - `GET /api/wiki/status?wiki=` — `{ wiki, jiraOn, prodClaimOn, lineBehindOn, sweptAt, lastFailure?, rows }`
 *    (`StatusListBody`; `lastFailure`: the newest finished sweep, when it failed): one row per open plan by the index (`proposed`, `ready`,
 *    `in-flight`, `blocked`; `.md`/`.mdx`), each with its swept facts, its
 *    current half read from the page file now, its verdicts (`verdicts.ts`), the
 *    whole-file hash a write from the row sends, and the Copy Jira comment. File
 *    reads only: the index, the stored sweep result, the plan pages. No spawn,
 *    no git, no write, no outbound call.
 *  - `POST /api/wiki/plan-status?wiki=` — `{ relPath, action, status?, baseHash }`:
 *    `still-right` sets `status_date` to today; `set-status` sets `plan_status`
 *    and `status_date` (`setPlanStatus`: the same status is a noop that leaves
 *    the date). `writeWikiPage` in no-log mode with `baseHash`, so a page that
 *    changed since the row was drawn answers 409. Checks in order: a JSON request
 *    (415), the readonly instance (403), the wiki (400/404), a readonly root
 *    (403 `{error, readonly: true}`), the body (400), the page (404/400), then
 *    under the lock: the hash (409), a page the Status list would not show (422,
 *    the frontmatter refusals' code: the request is well-formed, the page is not
 *    one this route writes). A leading BOM is kept; `committed: true` only when a
 *    commit was made.
 *
 * Who commits the write: the series editor's rule, whole
 * (`wiki-series-routes.ts`, `src/wiki/series-committer.ts`). Where a `wiki`-mode
 * `SYNC_REPOS` entry or an enabled `wiki-committer` sweeper covers the wiki, that
 * commits it. Where neither does, the route commits the page itself (`[status]
 * <action>: <relPath>`, never pushed) only when the wiki root is its repo's
 * toplevel and the repo has no remote (`seriesSelfCommitBlocker`); otherwise the
 * write stays uncommitted and the 200 carries the warning. The plan's premise
 * that every wiki here has a remote does not hold (melosys-kode-wiki has none).
 */

import path from "node:path";
import type { Context, Hono } from "hono";
import type { Config } from "../../config.ts";
import { getLog } from "../../logging.ts";
import { PLAN_STATUSES, type PlanStatus } from "../../plans/constants.ts";
import { setFrontmatterScalar, setPlanStatus } from "../../plans/frontmatter.ts";
import type { SyncRepo } from "../../sync/config.ts";
import { getSyncRepos } from "../../sync/config.ts";
import { todayOslo, sha256 } from "../../utils/date-hash.ts";
import { GIT_WAITS, uncommittedNote } from "../../wiki/core/write-answer.ts";
import { commitFailureFields, commitWikiChange, wikiGitBlock, type CommitWikiResult } from "../../wiki/commit.ts";
import { PAGE_GONE_REASON, defaultPageWriteIo, pageWriteConfined, writeWikiPage, type PageWriteCommitOptions } from "../../wiki/page-write.ts";
import { isReadonlyWikiRoot, wikiNoEgressReason } from "../../wiki/readonly.ts";
import { getWikiRegistry } from "../../wiki/registry-memo.ts";
import { resolveWikiRequest, type WikiRegistryEntry } from "../../wiki/registry.ts";
import { seriesCommitterWarning, seriesSelfCommitBlocker, seriesUncommittedReason } from "../../wiki/series-committer.ts";
import { statusSweepDepsFor } from "../../wiki/status-sweep/loop.ts";
import { currentHalfOf, isStatusListPlan, wikiHasJira, withFailedLookups } from "../../wiki/status-sweep/status-facts.ts";
import type { StatusSweepState } from "../../wiki/status-sweep/state.ts";
import { lastFailureOf, sortStatusRows, statusRow, sweptAtOf, sweptRowFor, type StatusListBody } from "../../wiki/status-sweep/status-row.ts";
import { getWikiIndex, parseFrontmatter, readPlanStatus, type WikiIndex } from "../../wiki/store.ts";
import { statusDayOfPage } from "../../wiki/status-sweep/status-day.ts";
import { sweptWikiDirs } from "../../watchers/wiki-committer.ts";
import { discoverActiveBots } from "../../bots/config.ts";
import { requireJsonRequest } from "./json-request.ts";
import { readonlyRefusal } from "./route-utils.ts";

const log = getLog("dashboard", "wiki-plan-status");

export const STATUS_LIST_PATH = "/api/wiki/status";
export const PLAN_STATUS_WRITE_PATH = "/api/wiki/plan-status";
export const PLAN_STATUS_ACTIONS = ["still-right", "set-status"] as const;
export type PlanStatusAction = (typeof PLAN_STATUS_ACTIONS)[number];

/** Who commits a write, as the series editor decides it. Tests stub all four: none may touch a real repo. */
export interface PlanStatusCommitter {
  /** `seriesCommitterWarning`: null when a sync loop or sweeper commits this wiki. */
  warning: (entry: WikiRegistryEntry) => Promise<string | null>;
  /** `seriesSelfCommitBlocker`: null when the route may commit the page itself. */
  blocker: (root: string) => Promise<string | null>;
  /** `wikiGitBlock`: what the wiki's git waits for a person to do, or null. */
  gitBlock: (root: string) => Promise<string | null>;
  commit: (root: string, paths: string[], message: string) => Promise<CommitWikiResult>;
}

export interface PlanStatusDeps {
  now: () => number;
  registry: () => readonly WikiRegistryEntry[];
  index: (root: string) => Promise<WikiIndex | null>;
  /** The stored sweep result for a wiki (`~/.muninn/status-sweep/<wiki>.json`), or null. */
  sweepResult: (wiki: string) => Promise<unknown>;
  /** The sweep's attempts for a wiki, newest first, or null. */
  sweepState: (wiki: string) => Promise<StatusSweepState | null>;
  /** `STATUS_PROD_CLAIM_WIKIS`. */
  prodClaimWikis: () => readonly string[];
  /** `STATUS_LINE_BEHIND_WIKIS`. */
  lineBehindWikis: () => readonly string[];
  /** A page's text as `writeWikiPage` reads it (`Bun.file().text()`), or null. */
  readFile: (abs: string) => Promise<string | null>;
  isReadonlyRoot: (root: string) => boolean;
  committer: PlanStatusCommitter;
  /** Shortens the cross-process lockfile wait in tests. */
  lockWaitMs?: number;
}

async function sweptDirsOrNone(): Promise<string[]> {
  try {
    return await sweptWikiDirs(discoverActiveBots());
  } catch (err) {
    log.warn("Plan status: the wiki-committer watcher rows could not be read: {error}", { error: err instanceof Error ? err.message : String(err) });
    return [];
  }
}

export function realPlanStatusDeps(config: Config): PlanStatusDeps {
  const io = defaultPageWriteIo("/");
  return {
    now: Date.now,
    registry: getWikiRegistry,
    index: (root) => getWikiIndex({ root }),
    sweepResult: (wiki) => statusSweepDepsFor(config).store.readResult(wiki),
    sweepState: (wiki) => statusSweepDepsFor(config).store.read(wiki),
    prodClaimWikis: () => config.statusProdClaimWikis,
    lineBehindWikis: () => config.statusLineBehindWikis,
    readFile: io.readFile,
    isReadonlyRoot: isReadonlyWikiRoot,
    committer: {
      warning: async (entry) => {
        const repos: readonly SyncRepo[] = getSyncRepos().repos;
        return seriesCommitterWarning({ name: entry.name, root: entry.root, source: entry.source }, repos, await sweptDirsOrNone());
      },
      blocker: seriesSelfCommitBlocker,
      gitBlock: wikiGitBlock,
      commit: (root, paths, message) => commitWikiChange(root, paths, message, { push: false }),
    },
  };
}

/** Shared with Discuss's status-row facts (`status-facts.ts`), so both read a page alike. */
export { isStatusListPlan, wikiHasJira };

/** Does the file start with a UTF-8 BOM? `Bun.file().text()` drops it, so the transform never sees it. */
async function startsWithBom(abs: string): Promise<boolean> {
  try {
    const b = new Uint8Array(await Bun.file(abs).slice(0, 3).arrayBuffer());
    return b.length === 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf;
  } catch {
    return false;
  }
}

function resolveEntry(c: Context, deps: PlanStatusDeps): WikiRegistryEntry | undefined {
  return resolveWikiRequest([...deps.registry()], c.req.query("wiki"), c.req.query("bot"), undefined).entry;
}

/** The GET's body for one wiki. */
export async function statusListFor(entry: WikiRegistryEntry, deps: PlanStatusDeps): Promise<StatusListBody | null> {
  const index = await deps.index(entry.root);
  if (!index) return null;
  const result = await deps.sweepResult(entry.name);
  const lastFailure = lastFailureOf(await deps.sweepState(entry.name));
  const jiraOn = wikiHasJira(index);
  const named = (list: readonly string[]) => list.some((w) => w.toLowerCase() === entry.name.toLowerCase());
  const prodClaimOn = named(deps.prodClaimWikis());
  const lineBehindOn = named(deps.lineBehindWikis());
  const ctx = { jiraOn, prodClaimOn, lineBehindOn, today: todayOslo(deps.now()), sweptAt: sweptAtOf(result), prGrammar: index.readerConfig?.prGrammar ?? null };
  const pages = index.pages.filter((p) => isStatusListPlan(p.plan_status, p.relPath));
  const rows = await Promise.all(
    pages.map(async (p) => {
      const text = await deps.readFile(path.join(entry.root, p.relPath));
      return statusRow({ relPath: p.relPath, title: p.title }, currentHalfOf(text), withFailedLookups(result, sweptRowFor(result, p.relPath), text, ctx.prGrammar), ctx);
    }),
  );
  return { wiki: entry.name, jiraOn, prodClaimOn, lineBehindOn, sweptAt: sweptAtOf(result), ...(lastFailure ? { lastFailure } : {}), rows: sortStatusRows(rows) };
}

export function registerWikiPlanStatusRoutes(app: Hono, config: Config, depsFor: () => PlanStatusDeps = () => realPlanStatusDeps(config)): void {
  app.get(STATUS_LIST_PATH, async (c) => {
    const deps = depsFor();
    if (!c.req.query("wiki")?.trim()) return c.json({ error: "wiki is required" }, 400);
    const entry = resolveEntry(c, deps);
    if (!entry) return c.json({ error: "no wiki configured for that name" }, 404);
    try {
      const body = await statusListFor(entry, deps);
      if (!body) return c.json({ error: "wiki directory not found" }, 503);
      return c.json(body);
    } catch (err) {
      log.error("Status list for {wiki} failed: {error}", { wiki: entry.name, error: err instanceof Error ? err.message : String(err) });
      return c.json({ error: "internal error" }, 500);
    }
  });

  app.post(PLAN_STATUS_WRITE_PATH, async (c) => {
    const notJson = requireJsonRequest(c);
    if (notJson) return notJson;
    const readonly = readonlyRefusal(c, log);
    if (readonly) return readonly;
    const deps = depsFor();
    if (!c.req.query("wiki")?.trim()) return c.json({ error: "wiki is required" }, 400);
    const entry = resolveEntry(c, deps);
    if (!entry) return c.json({ error: "no wiki configured for that name" }, 404);
    if (deps.isReadonlyRoot(entry.root)) {
      log.info("Read-only wiki {wiki} refused POST {path}", { wiki: entry.name, path: PLAN_STATUS_WRITE_PATH });
      return c.json({ error: wikiNoEgressReason(entry.name, entry.root), readonly: true }, 403);
    }
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "a JSON object body is required" }, 400);
    const relPath = typeof body.relPath === "string" ? body.relPath.trim() : "";
    const baseHash = typeof body.baseHash === "string" ? body.baseHash.trim() : "";
    const action = body.action;
    if (!relPath) return c.json({ error: "relPath is required" }, 400);
    if (!baseHash) return c.json({ error: "baseHash is required" }, 400);
    if (typeof action !== "string" || !(PLAN_STATUS_ACTIONS as readonly string[]).includes(action)) {
      return c.json({ error: `action must be one of ${PLAN_STATUS_ACTIONS.join(", ")}` }, 400);
    }
    let status: PlanStatus | null = null;
    if (action === "set-status") {
      if (typeof body.status !== "string" || !(PLAN_STATUSES as readonly string[]).includes(body.status)) {
        return c.json({ error: `status must be one of ${PLAN_STATUSES.join(", ")}` }, 400);
      }
      status = body.status as PlanStatus;
    }

    try {
      const index = await deps.index(entry.root);
      if (!index) return c.json({ error: "wiki directory not found" }, 503);
      const meta = index.resolveRelPath(relPath);
      if (!meta) return c.json({ error: `no wiki page for relPath "${relPath}"` }, 404);
      if (!pageWriteConfined(entry.root, meta.relPath)) return c.json({ error: "only a markdown page, never index/log/CLAUDE, takes a status write" }, 400);

      const today = todayOslo(deps.now());
      const noCommitter = await deps.committer.warning(entry);
      const blocker = noCommitter !== null ? await deps.committer.blocker(entry.root) : null;
      const selfCommit = noCommitter !== null && blocker === null;
      const commitTail: PageWriteCommitOptions = selfCommit
        ? { commit: (paths, message) => deps.committer.commit(entry.root, paths, message), commitMessage: `[status] ${action}: ${meta.relPath}` }
        : {};
      let written: string | null = null;
      let refused: string | null = null;
      const io = defaultPageWriteIo(entry.root);
      const result = await writeWikiPage({
        wikiDir: entry.root,
        relPath: meta.relPath,
        baseHash,
        staleReason: `${meta.relPath} changed since the Status row was drawn`,
        ...(deps.lockWaitMs !== undefined ? { lockWaitMs: deps.lockWaitMs } : {}),
        collections: [],
        logKind: null,
        ...commitTail,
        now: deps.now,
        transform: (raw) => {
          // Judged on the page under the lock, not the index, which can lag a page edited a moment ago.
          if (!isStatusListPlan(readPlanStatus(parseFrontmatter(raw)), meta.relPath)) {
            refused = "only an open plan (proposed, ready, in-flight, blocked) takes a status write";
            return null;
          }
          const edit = status ? setPlanStatus(raw, status, today) : setFrontmatterScalar(raw, "status_date", today, { bareDay: true });
          refused = edit.kind === "refused" ? edit.reason : null;
          written = edit.kind === "changed" ? edit.content : null;
          return written;
        },
        readFile: deps.readFile,
        // The CAS and the returned hash stay on the decoded text, which is what the next read sees.
        writeFile: async (abs, content) => io.writeFile(abs, (await startsWithBom(abs)) ? `\uFEFF${content}` : content),
        refreshIndex: io.refreshIndex,
        reindex: async () => {},
      });

      if (refused) {
        log.warn("Plan status: refused {path}: {reason}", { path: meta.relPath, reason: refused });
        return c.json({ error: refused }, 422);
      }
      if (result.outcome === "forbidden") return c.json({ error: result.reason, readonly: true }, 403);
      if (result.outcome === "stale") {
        if (result.reason === PAGE_GONE_REASON) return c.json({ error: `no wiki page for relPath "${meta.relPath}"` }, 404);
        return c.json({ error: result.reason, stale: true }, 409);
      }
      if (result.outcome === "locked") return c.json({ error: result.reason, locked: true }, 409);
      if (result.outcome === "error") {
        log.error("Plan status: write failed for {path}: {error}", { path: meta.relPath, error: result.reason });
        return c.json({ error: result.reason }, 500);
      }
      const changed = result.outcome === "written" && written !== null;
      const commit = result.outcome === "written" ? result.commit : undefined;
      const uncommitted = changed && noCommitter ? seriesUncommittedReason(blocker, commit) : null;
      // No commit was asked for on a wiki with a blocker, so nobody has looked at its git yet.
      const block = uncommitted && blocker ? await deps.committer.gitBlock(entry.root) : null;
      const notNow: CommitWikiResult | undefined = block ? { committed: false, reason: "git-operation", detail: block.slice(GIT_WAITS.length + 2) } : commit;
      const note = notNow?.reason === "git-operation" || notNow?.reason === "not-default-branch" ? uncommittedNote(commitFailureFields(notNow)) : null;
      if (uncommitted) log.warn("Plan status: {warning} ({reason})", { warning: noCommitter, reason: uncommitted, path: meta.relPath });
      const afterText = changed ? written! : ((await deps.readFile(path.join(entry.root, meta.relPath))) ?? "");
      const after = parseFrontmatter(afterText);
      return c.json({
        relPath: meta.relPath,
        written: changed,
        hash: changed ? sha256(written!) : baseHash,
        planStatus: readPlanStatus(after) ?? null,
        statusDate: statusDayOfPage(afterText),
        ...(changed && result.outcome === "written" && result.commit?.committed === true ? { committed: true } : {}),
        ...(note ? { warning: note } : uncommitted ? { warning: `Saved, not committed (${uncommitted}): no sync loop or sweeper commits this wiki, so commit it by hand.` } : {}),
      });
    } catch (err) {
      log.error("Plan status: unexpected failure: {error}", { error: err instanceof Error ? err.message : String(err) });
      return c.json({ error: "internal error" }, 500);
    }
  });
}
