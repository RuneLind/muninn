/**
 * The shared write tail for muninn's programmatic wiki-page writers — extracted
 * from `appendBlockToPage` when the fact-check **Integrate into article** path
 * needed the identical sequence with different strings.
 *
 * One page write is always the same seven steps, in this order:
 *   1. Path confinement (defense in depth, via the shared `isPathConfined`).
 *   2. Read the CURRENT raw bytes.
 *   3. Content staleness — sha256 of those raw bytes vs the `baseHash` captured
 *      at check time (NOT mtime). A mismatch is a `stale` outcome (⇒ 409).
 *   4. `transform` the body (splice a block / apply an edit list). Returning
 *      `null` short-circuits to `noop` — no write, no log, no reindex, no commit.
 *   5. Write the page → insert a `log.md` entry (best effort — a log hiccup must
 *      never undo the page write). `logKind: null` selects NO-LOG mode, which
 *      also skips step 6's reindex fan-out (see `PageWriteNoLogOptions`).
 *   6. Refresh the wiki-store TTL cache; fire-and-forget huginn reindex over the
 *      wiki registry entry's collections (none ⇒ skip, still a successful write).
 *   7. Commit page + log.md (best effort, never fatal, awaited so the caller can
 *      report `committed` truthfully).
 *
 * ── Why steps 2–5 run inside a per-WIKI queue ────────────────────────────────
 * The queue key is the resolved WIKI ROOT (realpathed — see `queue.ts`), never the
 * page path: `log.md` is wiki-GLOBAL, so a page-keyed queue would let two writers
 * on different pages interleave read→write on log.md and lose an entry. The
 * critical section must span read → CAS → transform → write → log.md, not just the
 * post-write steps — a queue entered AFTER the CAS compare cannot close the race it
 * exists for, and a "➕ Add to article" click in a second tab is the realistic
 * concurrent writer.
 *
 * The queue serializes these writers (append + integrate) against each other AND
 * against the gardener apply path (`applyWikiProposal`), which joined the same
 * chain on 2026-07-30 — it is the third read-modify-writer of the one wiki-global
 * log.md. Steps 6–7 still run after the section releases (see below).
 *
 * ── Why the commit is OUTSIDE that section ───────────────────────────────────
 * `commitWikiChange` enqueues its work on the per-git-toplevel COMMIT queue. On a
 * wiki whose root IS its git toplevel, awaiting the commit from inside a critical
 * section held on a shared chain map would self-deadlock. The two queues already
 * have separate maps (`queue.ts`), and the commit is a best-effort tail that the
 * plan's required critical section deliberately excludes — so it runs after the
 * section releases. Belt and suspenders, both.
 *
 * Filesystem / index / reindex / commit seams are injected, so the whole sequence
 * unit-tests with in-memory fakes.
 */

import path from "node:path";
import { isPathConfined } from "../gardener/draft.ts";
import { appendWikiLogEntry } from "../gardener/apply.ts";
import { sha256, todayOslo } from "../utils/date-hash.ts";
import { runWikiWriteExclusive } from "./queue.ts";
import { takeWikiWriteLock } from "./lockfile.ts";
import { getWikiIndex } from "./store.ts";
import {
  isReadonlyWikiRoot,
  isWikiReadonly,
  WIKI_READONLY_REASON,
  wikiReadonlyRootReason,
} from "./readonly.ts";
import { wikiGitBlock, type CommitWikiResult } from "./commit.ts";
import { getLog } from "../logging.ts";

const log = getLog("wiki", "page-write");

export type PageWriteOutcome =
  | { outcome: "written"; writtenPath: string; commit?: CommitWikiResult }
  /** `transform` declined to change anything — nothing was written or logged. */
  | { outcome: "noop" }
  | { outcome: "stale"; reason: string }
  /**
   * This instance is wiki-readonly (`MUNINN_WIKI_READONLY=1`). A REFUSAL, not a
   * failure: its own variant so the route maps it to 403 instead of the 500 a
   * generic `error` earns. Nothing was read, written or logged.
   */
  | { outcome: "forbidden"; reason: string }
  /**
   * Another PROCESS held `<root>/.wiki-write.lock` for the whole wait —
   * claude-usage's `wiki-stamp` CLI is the other holder (see `lockfile.ts`).
   * Its own variant rather than `error` because nothing failed and nothing was
   * written: the caller retries, and the route answers 409 like `stale`.
   * `reason` is the whole sentence a person reads, in both cases.
   *
   * `git: true`: no process holds it. A merge, rebase or conflict in the wiki's
   * repo waits for a person, so the commit could not land; `reason` says how to end it.
   */
  | { outcome: "locked"; reason: string; git?: true }
  | { outcome: "error"; reason: string };

export interface PageWriteCommonOptions {
  /** Absolute wiki root — the path-confinement anchor AND the queue key. */
  wikiDir: string;
  /** Wiki-relative path of the target page (from the resolved index entry). */
  relPath: string;
  /** sha256 of the page's raw on-disk content at check time. */
  baseHash: string;
  /** The sentence a CAS mismatch is reported with. Defaults to the fact-check
   *  wording this helper was extracted from — a caller whose reader never ran a
   *  fact check (the `/plans` board) supplies its own, since the reason is
   *  rendered to a human as the whole explanation of a refused click. */
  staleReason?: string;
  /**
   * Produce the new page content from the current content. Runs INSIDE the
   * critical section, after the CAS passes, so it may re-resolve offsets against
   * the freshly-read body. Return `null` to abort cleanly (a `noop` outcome).
   */
  transform: (current: string) => string | null;
  /**
   * An async check INSIDE the critical section, after the CAS and before
   * `transform`: false declines the write (a `noop`, nothing written or
   * logged — the caller keeps its own reason, as with `transform`'s null).
   * Optional; the Stale check's Apply declines a page with uncommitted edits.
   */
  proceed?: () => Promise<boolean>;
  /**
   * Runs INSIDE the critical section, after steps 2–5, with their outcome and
   * before the locks release: undo what `proceed` claimed when nothing was
   * written, before another writer can enter. A throw is logged, never fatal.
   */
  settle?: (outcome: PageWriteOutcome) => Promise<void>;
  /** Huginn collections to reindex. Empty ⇒ reindex skipped; write + log still happen. */
  collections: string[];
  now: () => number;
  /** Read a file's text, or null when it doesn't exist / is unreadable. */
  readFile: (absPath: string) => Promise<string | null>;
  writeFile: (absPath: string, content: string) => Promise<void>;
  /** Refresh the wiki-store TTL cache for this root. */
  refreshIndex: () => Promise<void>;
  /** Best-effort huginn reindex for a collection; must never throw. */
  reindex: (collection: string) => Promise<void>;
  /**
   * Is this instance forbidden from writing wiki page content? Injectable so a
   * test drives the refusal without touching the process env; defaults to the
   * shared `isWikiReadonly` (`MUNINN_WIKI_READONLY`). Callers do NOT pass it —
   * the default is what makes the guard fail-closed for every call site,
   * including ones added later.
   */
  isReadonly?: () => boolean;
  /**
   * Is THIS WIKI ROOT registered read-only (`WIKI_READONLY_ROOTS`)? The second,
   * per-wiki mechanism — a write-owning instance still refuses the roots it only
   * reads. Same injection rule as `isReadonly`: callers do not pass it, so a
   * call site added later is guarded by default.
   */
  isReadonlyRoot?: (root: string) => boolean;
  /**
   * How long to wait for the cross-process lockfile before answering `locked`.
   * Defaults to {@link WIKI_LOCK_WAIT_MS}; a test shortens it so the refusal
   * path costs milliseconds rather than the two seconds a human click may.
   */
  lockWaitMs?: number;
}

/**
 * The commit tail, as a PAIR. A committer with no subject used to fall back to a
 * generic `[wiki] write: <relPath>` that no caller has ever taken — a default
 * whose only reachable use would be an accident, on the one seam whose output is
 * a permanent line in a shared repo's history. So the two fields travel together
 * or not at all, and the type says so.
 */
export type PageWriteCommitOptions =
  | { commit?: undefined; commitMessage?: undefined }
  | {
      /**
       * Commit the just-written page + log.md into their git repo. Wired to
       * `commitWikiChange` at the route; absent in tests that don't exercise the
       * seam. Returns the truthful `CommitWikiResult` where the caller wants to
       * report it; a `void`-returning stub stays assignable.
       */
      commit: (paths: string[], message: string) => Promise<CommitWikiResult | void>;
      /**
       * Commit subject, e.g. `[fact-check] annotate: <relPath>`. A THUNK is
       * allowed and is resolved at step 7 — i.e. AFTER `transform` has run — so a
       * caller whose subject depends on what the transform found in the
       * freshly-read body (the ➕ route's "N prior marks superseded") can state it
       * without a second read. A plain string is unchanged in every respect.
       */
      commitMessage: string | (() => string);
    };

/** The ordinary write: it earns a `log.md` entry and a reindex. */
export type PageWriteOptions = PageWriteCommonOptions &
  PageWriteCommitOptions & {
    /** Log entry kind, rendered as `## [date] <logKind> | <logTitle>`. */
    logKind: string;
    /** Title for the log.md entry. */
    logTitle: string;
    /**
     * The log entry's single bullet line (without the leading `- `). A THUNK is
     * allowed and is resolved inside the write section AFTER `transform` has run
     * (same reason as `commitMessage` above): the ➕ route's line names how many
     * prior marks the transform superseded, which is only known once it has seen
     * the freshly-read body. A plain string is unchanged in every respect.
     */
    logLine: string | (() => string);
  };

/**
 * NO-LOG MODE. The write, the CAS, the queue and the wiki-store cache refresh
 * all still happen; the `log.md` entry and the huginn reindex fan-out do not.
 *
 * It exists for metadata writes — the `/plans` board's priority flips — where a
 * triage sitting is a burst of 60 clicks: one curated log line each would bury
 * the 4,100-line log those entries are FOR, and 60 reindex calls would re-embed
 * a page whose prose never moved.
 *
 * A separate interface rather than three optional fields, so the ordinary path
 * still cannot compile without its title and line.
 */
export type PageWriteNoLogOptions = PageWriteCommonOptions &
  PageWriteCommitOptions & { logKind: null };

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The commit half as one narrowed value, or null. The union above cannot be
 *  narrowed through an intersection in place, so it is read here. */
function commitPair(
  opts: PageWriteCommitOptions,
): { run: NonNullable<PageWriteCommitOptions["commit"]>; message: string } | null {
  return opts.commit ? { run: opts.commit, message: resolveLate(opts.commitMessage) } : null;
}

/** Read a string-or-thunk option. Called at the point in the sequence where the
 *  value is USED, which is what makes a thunk able to report what `transform`
 *  found. */
function resolveLate(value: string | (() => string)): string {
  return typeof value === "function" ? value() : value;
}

/**
 * The three filesystem/index seams every page writer passes, wired to the real
 * ones. Extracted because the identical closure trio was copy-pasted at three
 * call sites (`wiki-routes`' append + integrate applies, `plans-routes`'
 * priority) — three chances for one of them to grow a different read-failure
 * convention than the `null`-means-absent one `writeWikiPage` maps to `stale`.
 *
 * `refreshIndex` is the seam a caller may override: the `/plans` board reads
 * `loadPlanSource`, not the wiki index, so it passes a no-op rather than paying
 * a full rebuild per click.
 */
export function defaultPageWriteIo(root: string): Pick<
  PageWriteCommonOptions,
  "readFile" | "writeFile" | "refreshIndex"
> {
  return {
    readFile: async (absPath) => {
      try {
        return await Bun.file(absPath).text();
      } catch {
        return null;
      }
    },
    writeFile: async (absPath, content) => {
      await Bun.write(absPath, content);
    },
    refreshIndex: async () => {
      await getWikiIndex({ root, refresh: true });
    },
  };
}

/**
 * The `stale` reason for a target that is GONE, rather than changed.
 *
 * Both are `stale` to this writer — nothing was written and the caller's base is
 * no longer the file's — but the recoveries differ, so a route that wants to
 * answer 404 for the missing case (`POST /api/wiki/series`) needs to tell them
 * apart, and comparing against a string literal spelled a second time is the
 * kind of match that goes quietly wrong on a copy edit.
 */
export const PAGE_GONE_REASON = "target file no longer exists";

/** Step 1's rule alone: would {@link writeWikiPage} write `relPath` under
 *  `wikiDir`? False for `index.md`, `log.md`, `CLAUDE.md`, a non-.md/.mdx page. */
export function pageWriteConfined(wikiDir: string, relPath: string): boolean {
  return isPathConfined({ targetPath: relPath, wikiDir, domain: "ai", kind: "concept", existingRelPath: relPath });
}

/**
 * Run one page write through the shared sequence above. Returns the outcome; the
 * caller maps it to an HTTP status (written→200, noop→200-with-0-applied,
 * stale→409, error→400/500). Never throws for a recoverable condition.
 */
export async function writeWikiPage(
  opts: PageWriteOptions | PageWriteNoLogOptions,
): Promise<PageWriteOutcome> {
  const { wikiDir, relPath, baseHash } = opts;
  /** The log.md half, or null in no-log mode. Read once, so the branch lives
   *  in one place rather than at each of the four sites that consult it. */
  const logging: PageWriteOptions | null = opts.logKind === null ? null : opts;

  // 0. Readonly instance: refuse BEFORE the read, so nothing is even opened.
  //    A refusal, not an error — the route answers 403.
  if ((opts.isReadonly ?? isWikiReadonly)()) {
    log.warn("Wiki page write refused — instance is wiki-readonly: {path}", {
      kind: opts.logKind,
      path: relPath,
    });
    return { outcome: "forbidden", reason: WIKI_READONLY_REASON };
  }

  // 0b. Per-WIKI read-only root (`WIKI_READONLY_ROOTS`): same refusal, one step
  //     narrower — this instance owns writes, just not to THIS root. Before the
  //     read for the same reason step 0 is.
  if ((opts.isReadonlyRoot ?? isReadonlyWikiRoot)(wikiDir)) {
    log.warn("Wiki page write refused — wiki root is registered read-only: {path}", {
      kind: opts.logKind,
      path: relPath,
      root: wikiDir,
    });
    return { outcome: "forbidden", reason: wikiReadonlyRootReason(wikiDir) };
  }

  // 1. Path confinement — pure and cheap, so it runs BEFORE the queue.
  //    `existingRelPath: relPath` selects the exists-page confinement branch
  //    (relative, `..`-free, .md/.mdx, not a reserved infra basename, inside
  //    root); domain/kind are unused there.
  if (!pageWriteConfined(wikiDir, relPath)) {
    return { outcome: "error", reason: `path confinement failed for "${relPath}"` };
  }

  const absTarget = path.join(wikiDir, relPath);

  // 2–5. read → CAS → transform → write → log.md, serialized per WIKI ROOT.
  //
  // Two locks, in this order and no other. The in-process QUEUE first (it
  // serializes muninn's own writers and is what the chain is keyed on), then the
  // cross-process LOCKFILE inside it, held for exactly the read→write span and
  // released before the section returns — so the commit tail below, which
  // enqueues on a different chain, never runs holding it. Taking the file lock
  // OUTSIDE the queue would make every queued writer wait on the lock in turn
  // while the one ahead of it held the chain, which is a deadlock shape rather
  // than a wait.
  const sectionResult = await runWikiWriteExclusive(
    wikiDir,
    async (): Promise<PageWriteOutcome> => {
      const lock = await takeWikiWriteLock(wikiDir, {
        waitMs: opts.lockWaitMs,
        op: `page-write:${opts.logKind ?? "no-log"}`,
      });
      if (!lock.ok) {
        log.warn("Wiki page write refused — wiki write lock held: {path}: {reason}", {
          kind: opts.logKind,
          path: relPath,
          reason: lock.reason,
        });
        return { outcome: "locked", reason: `A session is writing to this wiki — try again in a moment (${lock.reason})` };
      }
      try {
        const outcome = await writeSection();
        if (opts.settle) {
          try {
            await opts.settle(outcome);
          } catch (err) {
            log.warn("Wiki page write: settle failed for {path}: {error}", { kind: opts.logKind, path: relPath, error: errMsg(err) });
          }
        }
        return outcome;
      } finally {
        lock.lock?.release();
      }
    },
  );

  /** Steps 2–5 themselves. Split out only so the two locks above read as a
   *  prologue; the body is unchanged from when it was the callback. */
  async function writeSection(): Promise<PageWriteOutcome> {
    // Only for a write that asks for a commit, on any branch: during a conflict that commit
    // is refused, with the page already changed. Another branch alone refuses nothing here:
    // the page is written, and stays uncommitted.
    const gitBlock = opts.commit ? await wikiGitBlock(wikiDir) : null;
    if (gitBlock) return { outcome: "locked", reason: gitBlock, git: true };
    const current = await opts.readFile(absTarget);
    if (current === null) return { outcome: "stale", reason: PAGE_GONE_REASON };
    if (!baseHash || sha256(current) !== baseHash) {
      return { outcome: "stale", reason: opts.staleReason ?? "page changed since the fact check" };
    }

    if (opts.proceed) {
      try {
        if (!(await opts.proceed())) return { outcome: "noop" };
      } catch (err) {
        return { outcome: "error", reason: `pre-write check failed: ${errMsg(err)}` };
      }
    }

    let updated: string | null;
    try {
      updated = opts.transform(current);
    } catch (err) {
      return { outcome: "error", reason: `transform failed: ${errMsg(err)}` };
    }
    if (updated === null) return { outcome: "noop" };

    try {
      await opts.writeFile(absTarget, updated);
    } catch (err) {
      return { outcome: "error", reason: `write failed: ${errMsg(err)}` };
    }

    // log.md entry (reverse-chron). A log hiccup must not undo the page write.
    // Skipped wholesale in no-log mode — see `PageWriteNoLogOptions`.
    try {
      if (logging) {
        const entry = `## [${todayOslo(opts.now())}] ${logging.logKind} | ${logging.logTitle}\n- ${resolveLate(logging.logLine)}`;
        await appendWikiLogEntry(path.join(wikiDir, "log.md"), entry, opts);
      }
    } catch (err) {
      log.warn("Wiki page write: log.md update failed for {path}: {error}", {
        kind: opts.logKind,
        path: relPath,
        error: errMsg(err),
      });
    }

    return { outcome: "written", writtenPath: relPath };
  }

  if (sectionResult.outcome !== "written") return sectionResult;

  // 6. Refresh the read cache so /wiki sees the write.
  try {
    await opts.refreshIndex();
  } catch (err) {
    log.warn("Wiki page write: cache refresh failed: {error}", {
      kind: opts.logKind,
      error: errMsg(err),
    });
  }

  // Fire-and-forget huginn reindex over the wiki's registry collections —
  // skipped in no-log mode, which is for writes that move no prose.
  for (const collection of logging ? new Set(opts.collections) : []) {
    opts.reindex(collection).catch((err) => {
      log.warn("Wiki page write: reindex failed for {collection}: {error}", {
        kind: opts.logKind,
        collection,
        error: errMsg(err),
      });
    });
  }

  // 7. Commit the page + log.md — OUTSIDE the critical section (see module doc).
  //    Non-fatal: a commit failure never undoes the applied write.
  //    `commitPair` is INSIDE the try: it resolves the late-bound `commitMessage`
  //    thunk, which reads what `transform` found — a throw there would propagate
  //    out of an already-applied write and turn it into a 500, exactly the way a
  //    throwing `logLine` thunk is degraded to a warn a few lines above.
  let commit: CommitWikiResult | undefined;
  try {
    const committer = commitPair(opts);
    if (committer) {
      const paths = logging ? [relPath, "log.md"] : [relPath];
      const res = await committer.run(paths, committer.message);
      if (res && typeof res === "object" && "committed" in res) commit = res;
    }
  } catch (err) {
    log.warn("Wiki page write: commit failed for {path}: {error}", {
      kind: opts.logKind,
      path: relPath,
      error: errMsg(err),
    });
  }

  return { outcome: "written", writtenPath: relPath, ...(commit ? { commit } : {}) };
}
