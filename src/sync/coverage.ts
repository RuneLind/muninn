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
 * row). A branch whose `@{u}` does not resolve (no upstream configured, or a
 * configured one that is gone) is counted against `origin/main`, the loop's own
 * fallback: nothing ever pushes it (`commitWikiChange` skips the push without
 * `@{u}`), so it never converges either. A wiki with neither has nothing to
 * converge with and is skipped. The full state table is in `probe` below.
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
  /** `@{u}` does not resolve (rows B and C in `probe`): the counts are against `origin/main`. */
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
    // The upstream state space, every row decided (class check, PR #923):
    //   A  @{u} resolves                          → report vs @{u}
    //   B  branch, no upstream configured         → report vs origin/main: nothing is pushed
    //   C  branch, configured upstream ref gone   → report vs origin/main: nothing is pushed
    //   D  detached HEAD                          → skip: an entry would only pause on it
    //   F  an upstream read failed or timed out   → skip: unknown, never labelled
    //      (a failed count read is still reported, as "ahead ?, behind ?")
    //   G  B or C with no origin/main             → skip: nothing to converge with
    // Known gaps, deferred to issue #924: no default-branch row, so A and
    // C off the default branch are reported though an entry would only pause;
    // C also catches `merge` set with `remote` unset, which is not "gone".
    // B and C are the loop's own fallback (`resolveUpstream`), and
    // `commitWikiChange` skips its push in both, since `@{u}` does not resolve.
    const u = await git(top, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
    if (u.code === -1) return null; // F
    let upstream = u.code === 0 ? u.stdout : "";
    let fallbackClause: string | null = null;
    if (!upstream) {
      const branch = await git(top, ["symbolic-ref", "--short", "-q", "HEAD"]);
      if (branch.code !== 0 || !branch.stdout) return null; // D (exit 1), or F
      const merge = await git(top, ["config", "--get", `branch.${branch.stdout}.merge`]);
      if (merge.code === 1) {
        fallbackClause = `${branch.stdout} has no upstream, so nothing is ever pushed (run \`git push -u origin ${branch.stdout}\` once)`; // B
      } else if (merge.code === 0 && merge.stdout) {
        fallbackClause = `${branch.stdout}'s upstream ${merge.stdout} is gone, so nothing is ever pushed (point it at a live branch with \`git branch --set-upstream-to\`)`; // C
      } else {
        return null; // F
      }
      const fb = await git(top, ["rev-parse", "--verify", "--quiet", "origin/main"]);
      if (fb.code !== 0 || !fb.stdout) return null; // G, or F
      upstream = "origin/main";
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
      upstreamFallback: fallbackClause !== null,
      ahead,
      behind,
      suggestedEntry,
      message:
        `${w.name}: not in SYNC_REPOS — ahead ${ahead ?? "?"}, behind ${behind ?? "?"} of ${upstream} as of the last fetch; ` +
        (fallbackClause ? `${fallbackClause}; ` : "") +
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
