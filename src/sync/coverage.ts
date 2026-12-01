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
 * row). A branch with no upstream is counted against `origin/main`, the loop's
 * own fallback: its pushes all fail, so it never converges either. A wiki with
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

export async function listUnsyncedWikis(
  wikis: WikiRegistryEntry[],
  repos: SyncRepo[],
  opts: UnsyncedOptions = {},
): Promise<UnsyncedWiki[]> {
  const isReadonlyRoot = opts.isReadonlyRoot ?? isReadonlyWikiRoot;
  const timeoutMs = opts.gitTimeoutMs ?? COVERAGE_GIT_TIMEOUT_MS;
  const git = (cwd: string, args: string[]) => runGit(cwd, args, { timeoutMs });
  const gitToplevel = async (dir: string): Promise<string | null> => {
    const r = await git(dir, ["rev-parse", "--show-toplevel"]);
    return r.code === 0 && r.stdout ? r.stdout : null;
  };
  const covered = new Set<string>();
  for (const r of repos) {
    const top = await gitToplevel(r.path);
    if (top) covered.add(top);
  }
  const out: UnsyncedWiki[] = [];
  const seen = new Set<string>();
  for (const w of wikis) {
    const top = await gitToplevel(w.root);
    if (!top || covered.has(top) || seen.has(top)) continue;
    seen.add(top);
    const u = await git(top, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
    let upstream = u.code === 0 ? u.stdout : "";
    const upstreamFallback = !upstream;
    if (upstreamFallback) {
      const fb = await git(top, ["rev-parse", "--verify", "--quiet", "origin/main"]);
      if (fb.code !== 0 || !fb.stdout) continue;
      upstream = "origin/main";
    }
    const counts = await git(top, ["rev-list", "--left-right", "--count", `${upstream}...HEAD`]);
    const [left, right] = counts.code === 0 ? counts.stdout.split(/\s+/).map(Number) : [];
    const behind = Number.isFinite(left) ? left! : null;
    const ahead = Number.isFinite(right) ? right! : null;
    const suggestedEntry = `${w.name}=${w.root}:${isReadonlyRoot(w.root) ? "plain" : "wiki"}`;
    out.push({
      name: w.name,
      root: w.root,
      upstream,
      upstreamFallback,
      ahead,
      behind,
      suggestedEntry,
      message:
        `${w.name}: not in SYNC_REPOS — ahead ${ahead ?? "?"}, behind ${behind ?? "?"} of ${upstream} as of the last fetch; ` +
        (upstreamFallback ? "its branch has no upstream, so every push fails (run `git push -u origin <branch>` once); " : "") +
        `nothing rebases its local commits or pulls what was pushed elsewhere, so the reader goes stale. ` +
        `Add ${suggestedEntry} to SYNC_REPOS and restart.`,
    });
  }
  return out;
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
