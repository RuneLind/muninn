/**
 * Which registered wikis no `SYNC_REPOS` entry keeps converged with their remote.
 *
 * The loop is the ONE place that rebases a wiki checkout's local-only commits
 * onto its upstream and pushes them: every other writer commits and pushes
 * without integrating (`commitWikiChange`'s plain `git push` is refused
 * non-fast-forward once origin has moved), and the stamp script and the plan
 * updates push from a temp worktree that never touches the checkout. So a wiki
 * with an upstream and no entry diverges for good, and the reader serves its
 * stale files (2026-12-01: mimir ahead 2, behind 21; `SYNC_REPOS` had been lost
 * in the 2026-08-28 `.env` restore). Unset used to hide the `/models` card, so
 * nothing said so. This lists that state; the routes put it on the card, in the
 * launchd tick's answer and in one log line per wiki.
 *
 * A wiki counts as covered when any entry's git toplevel is the wiki's, whatever
 * its mode (`plain` and `status-only` are deliberate choices with their own card
 * row). A branch with no upstream configured is counted against `origin/main`,
 * the loop's own fallback: nothing ever pushes it (`commitWikiChange` skips the
 * push without `@{u}`), so it never converges either. A wiki with
 * neither has nothing to converge with and is skipped.
 *
 * Every git call is bounded (`COVERAGE_GIT_TIMEOUT_MS`): these are wikis no
 * entry covers, so a root on a stalled volume must not park the tick that runs
 * the covered ones.
 */

import { getLog } from "../logging.ts";
import { runGit } from "../wiki/commit.ts";
import { isReadonlyWikiRoot } from "../wiki/readonly.ts";
import type { WikiRegistryEntry } from "../wiki/registry.ts";
import type { SyncRepo } from "./config.ts";

const log = getLog("sync", "coverage");

/** Per git call. Local reads take milliseconds (130 ms for five wikis measured
 *  on the laptop); a call past this is a hung root, killed with its group. */
export const COVERAGE_GIT_TIMEOUT_MS = 5_000;

export interface UnsyncedWiki {
  name: string;
  root: string;
  /** The upstream the counts are against, e.g. `origin/main`. */
  upstream: string;
  /** No upstream set: the counts are against `origin/main`. */
  upstreamFallback: boolean;
  /** Against the last-fetched upstream: nothing fetches an uncovered repo. */
  ahead: number | null;
  behind: number | null;
  /** The `SYNC_REPOS` entry that would cover it: `wiki` mode, or `plain` for a
   *  `WIKI_READONLY_ROOTS` root, whose dirt is not muninn's to commit. */
  suggestedEntry: string;
  message: string;
}

export interface UnsyncedOptions {
  isReadonlyRoot?: (root: string) => boolean;
  gitTimeoutMs?: number;
}

/**
 * Start the check. Every wiki is probed in parallel, so one hung root delays
 * only itself, and `found()` answers what has been found SO FAR: a caller that
 * stops waiting at a deadline still reports every wiki already known to be
 * diverged. Registry order; the first wiki per toplevel names it.
 */
export function scanUnsyncedWikis(
  wikis: WikiRegistryEntry[],
  repos: SyncRepo[],
  opts: UnsyncedOptions = {},
): { found: () => UnsyncedWiki[]; done: Promise<void> } {
  const isReadonlyRoot = opts.isReadonlyRoot ?? isReadonlyWikiRoot;
  const timeoutMs = opts.gitTimeoutMs ?? COVERAGE_GIT_TIMEOUT_MS;
  const git = (cwd: string, args: string[]) => runGit(cwd, args, { timeoutMs });
  const gitToplevel = async (dir: string): Promise<string | null> => {
    const r = await git(dir, ["rev-parse", "--show-toplevel"]);
    return r.code === 0 && r.stdout ? r.stdout : null;
  };
  const coveredTops = Promise.all(repos.map((r) => gitToplevel(r.path))).then(
    (tops) => new Set(tops.filter((t): t is string => !!t)),
  );

  async function probe(w: WikiRegistryEntry, top: string): Promise<UnsyncedWiki | null> {
    const u = await git(top, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
    let upstream = u.code === 0 ? u.stdout : "";
    // The fallback is for a branch with NO upstream configured, the one state
    // where nothing is ever pushed. A detached HEAD, a configured upstream whose
    // ref is gone, or a timed-out read is skipped: none is that state.
    let noUpstreamBranch: string | null = null;
    if (!upstream) {
      const branch = await git(top, ["symbolic-ref", "--short", "-q", "HEAD"]);
      if (branch.code !== 0 || !branch.stdout) return null;
      const merge = await git(top, ["config", "--get", `branch.${branch.stdout}.merge`]);
      if (merge.code !== 1) return null; // 1 = unset; 0 = set, anything else = failed
      const fb = await git(top, ["rev-parse", "--verify", "--quiet", "origin/main"]);
      if (fb.code !== 0 || !fb.stdout) return null;
      upstream = "origin/main";
      noUpstreamBranch = branch.stdout;
    }
    const counts = await git(top, ["rev-list", "--left-right", "--count", `${upstream}...HEAD`]);
    const [left, right] = counts.code === 0 ? counts.stdout.split(/\s+/).map(Number) : [];
    const behind = Number.isFinite(left) ? left! : null;
    const ahead = Number.isFinite(right) ? right! : null;
    const suggestedEntry = `${w.name}=${w.root}:${isReadonlyRoot(w.root) ? "plain" : "wiki"}`;
    return {
      name: w.name,
      root: w.root,
      upstream,
      upstreamFallback: noUpstreamBranch !== null,
      ahead,
      behind,
      suggestedEntry,
      message:
        `${w.name}: not in SYNC_REPOS — ahead ${ahead ?? "?"}, behind ${behind ?? "?"} of ${upstream} as of the last fetch; ` +
        (noUpstreamBranch !== null
          ? `${noUpstreamBranch} has no upstream, so nothing is ever pushed (run \`git push -u origin ${noUpstreamBranch}\` once); `
          : "") +
        `nothing rebases its local commits or pulls what was pushed elsewhere, so the reader goes stale. ` +
        `Add ${suggestedEntry} to SYNC_REPOS and restart.`,
    };
  }

  const slots: Array<{ top: string; wiki: UnsyncedWiki } | undefined> = new Array(wikis.length);
  const done = Promise.all(
    wikis.map(async (w, i) => {
      const top = await gitToplevel(w.root);
      if (!top || (await coveredTops).has(top)) return;
      const wiki = await probe(w, top);
      if (wiki) slots[i] = { top, wiki };
    }),
  ).then(() => undefined);
  const found = (): UnsyncedWiki[] => {
    const seen = new Set<string>();
    const out: UnsyncedWiki[] = [];
    for (const s of slots) {
      if (!s || seen.has(s.top)) continue;
      seen.add(s.top);
      out.push(s.wiki);
    }
    return out;
  };
  return { found, done };
}

export async function listUnsyncedWikis(
  wikis: WikiRegistryEntry[],
  repos: SyncRepo[],
  opts: UnsyncedOptions = {},
): Promise<UnsyncedWiki[]> {
  const scan = scanUnsyncedWikis(wikis, repos, opts);
  await scan.done;
  return scan.found();
}

const warned = new Set<string>();

/** One log line per wiki per process: the launchd tick asks every 15 minutes. */
export function warnUnsyncedOnce(list: UnsyncedWiki[]): void {
  for (const u of list) {
    if (warned.has(u.name)) continue;
    warned.add(u.name);
    log.warn("Repo sync: {message}", { message: u.message });
  }
}

/** Test-only. */
export function __resetUnsyncedWarningsForTest(): void {
  warned.clear();
}
