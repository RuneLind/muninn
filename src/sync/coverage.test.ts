/**
 * The 2026-12-01 divergence, rebuilt in real git: a bare remote, the machine's
 * wiki checkout A and another clone B. Origin moves twice without touching A's
 * checkout: B pushes, and a stamp pushes from a temp worktree of A
 * (`stamp-plan.ts`'s shape). Then a muninn writer commits on A through
 * `commitWikiChange`, whose plain `git push` is refused non-fast-forward. That
 * leaves A ahead 1 and behind 2 with a clean tree, which nothing but the sync
 * loop ever integrates.
 */

import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { rm, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { __resetForTest, commitWikiChange } from "../wiki/commit.ts";
import { __resetWikiWriteQueueForTest } from "../wiki/queue.ts";
import type { WikiRegistryEntry } from "../wiki/registry.ts";
import { COVERAGE_GIT_TIMEOUT_MS, listUnsyncedWikis } from "./coverage.ts";
import { syncRepo, __resetSyncStateForTest, type SyncDeps } from "./run.ts";
import type { SyncRepo } from "./config.ts";
import { testTempDir } from "../test/temp-dir.ts";

async function git(cwd: string, args: string[]): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe" });
  const out = (await new Response(proc.stdout).text()).trim();
  return { code: await proc.exited, out };
}

async function sha(cwd: string, ref: string): Promise<string> {
  return (await git(cwd, ["rev-parse", ref])).out;
}

const deps: SyncDeps = {
  refreshWikiIndex: async () => {},
  reindexCollections: async () => {},
  now: () => Date.now(),
};

interface Diverged {
  bare: string;
  A: string;
  B: string;
  /** origin/main before anything integrates A's commit. */
  originBefore: string;
  /** A's local-only commit. */
  localCommit: string;
}

/**
 * Build the diverged state. `conflict` makes A's local commit edit the line B's
 * pushed commit edits, so a rebase cannot apply it.
 */
async function diverge(base: string, conflict = false): Promise<Diverged> {
  const bare = path.join(base, "remote.git");
  await git(base, ["init", "--bare", "-b", "main", bare]);
  const A = path.join(base, "A");
  await mkdir(path.join(A, "plans"), { recursive: true });
  await git(A, ["init", "-b", "main"]);
  await git(A, ["config", "user.email", "a@b.c"]);
  await git(A, ["config", "user.name", "A"]);
  await writeFile(path.join(A, "plans", "plan.mdx"), "---\nplan_status: active\n---\n# Plan\n");
  await writeFile(path.join(A, "log.md"), "# Log\n");
  await git(A, ["add", "-A"]);
  await git(A, ["commit", "-q", "-m", "init"]);
  await git(A, ["remote", "add", "origin", bare]);
  await git(A, ["push", "-q", "-u", "origin", "main"]);

  // The other machine pushes.
  const B = path.join(base, "B");
  await git(base, ["clone", "-q", bare, B]);
  await git(B, ["config", "user.email", "b@b.c"]);
  await git(B, ["config", "user.name", "B"]);
  await writeFile(path.join(B, "plans", "plan.mdx"), "---\nplan_status: shipped\n---\n# Plan\n");
  await git(B, ["commit", "-q", "-am", "B: ship the plan"]);
  await git(B, ["push", "-q"]);

  // A stamp pushes from a detached temp worktree of A: A's origin/main moves,
  // its checkout does not.
  await git(A, ["fetch", "-q", "origin"]);
  const wt = path.join(base, "stamp-wt");
  await git(A, ["worktree", "add", "-q", "--detach", wt, "origin/main"]);
  await writeFile(path.join(wt, "plans", "stamp.mdx"), "---\nplan_status: active\n---\n# Stamped\n");
  await git(wt, ["add", "-A"]);
  await git(wt, ["commit", "-q", "-m", "Stamp #1 on plans/stamp.mdx"]);
  expect((await git(wt, ["push", "-q", "origin", "HEAD:refs/heads/main"])).code).toBe(0);
  await git(A, ["worktree", "remove", "--force", wt]);

  // A muninn writer commits on A; its push is refused non-fast-forward.
  if (conflict) {
    await writeFile(path.join(A, "plans", "plan.mdx"), "---\nplan_status: parked\n---\n# Plan\n");
  } else {
    await writeFile(path.join(A, ".work-map.json"), '{"efforts":26}\n');
  }
  const settled = Promise.withResolvers<void>();
  const r = await commitWikiChange(A, [conflict ? "plans/plan.mdx" : ".work-map.json"], "work-map: organize", {
    onPushSettled: () => settled.resolve(),
  });
  expect(r.committed).toBe(true);
  await settled.promise;

  const counts = (await git(A, ["rev-list", "--left-right", "--count", "origin/main...HEAD"])).out;
  expect(counts).toBe("2\t1"); // behind 2, ahead 1
  expect((await git(A, ["status", "--porcelain"])).out).toBe("");
  return { bare, A, B, originBefore: await sha(bare, "main"), localCommit: await sha(A, "HEAD") };
}

function entry(root: string): WikiRegistryEntry {
  return { name: "mimir", root, source: "extra" } as WikiRegistryEntry;
}

function wikiRepo(root: string): SyncRepo {
  return { name: "mimir", path: root, mode: "wiki", wikiRoot: root };
}

let base: string;
beforeEach(async () => {
  __resetForTest();
  __resetWikiWriteQueueForTest();
  __resetSyncStateForTest();
  base = await testTempDir(path.join(tmpdir(), "sync-coverage-"));
});
afterEach(async () => {
  __resetSyncStateForTest();
  await rm(base, { recursive: true, force: true });
});

describe("listUnsyncedWikis", () => {
  test("a diverged wiki that no SYNC_REPOS entry covers is reported with its counts and the entry to add", async () => {
    const d = await diverge(base);
    const list = await listUnsyncedWikis([entry(d.A)], [], { isReadonlyRoot: () => false });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: "mimir", upstream: "origin/main", ahead: 1, behind: 2 });
    expect(list[0]!.suggestedEntry).toBe(`mimir=${d.A}:wiki`);
    expect(list[0]!.message).toContain("not in SYNC_REPOS");
  });

  test("covered by an entry on the same toplevel, in any mode, it is not reported", async () => {
    const d = await diverge(base);
    expect(await listUnsyncedWikis([entry(d.A)], [wikiRepo(d.A)])).toEqual([]);
    const plain: SyncRepo = { name: "mimir-repo", path: d.A, mode: "plain", containedWikiRoots: [d.A] };
    expect(await listUnsyncedWikis([entry(d.A)], [plain])).toEqual([]);
  });

  test("a read-only root is told to use plain, whose rebase pulls without committing its dirt", async () => {
    const d = await diverge(base);
    const list = await listUnsyncedWikis([entry(d.A)], [], { isReadonlyRoot: () => true });
    expect(list[0]!.suggestedEntry).toBe(`mimir=${d.A}:plain`);
  });

  test("a wiki with no upstream, or outside git, has nothing to converge with and is skipped", async () => {
    const local = path.join(base, "local");
    await mkdir(local, { recursive: true });
    await git(local, ["init", "-b", "main"]);
    const bare = path.join(base, "no-git");
    await mkdir(bare, { recursive: true });
    expect(await listUnsyncedWikis([entry(local), entry(bare)], [])).toEqual([]);
  });

  test("a branch with an origin but no upstream is reported against origin/main: nothing is ever pushed", async () => {
    const bare = path.join(base, "remote.git");
    await git(base, ["init", "--bare", "-b", "main", bare]);
    const repo = path.join(base, "no-u");
    await mkdir(repo, { recursive: true });
    await git(repo, ["init", "-b", "main"]);
    await git(repo, ["config", "user.email", "a@b.c"]);
    await git(repo, ["config", "user.name", "A"]);
    await writeFile(path.join(repo, "a.md"), "a\n");
    await git(repo, ["add", "-A"]);
    await git(repo, ["commit", "-q", "-m", "init"]);
    await git(repo, ["remote", "add", "origin", bare]);
    await git(repo, ["push", "-q", "origin", "main"]); // no -u
    await writeFile(path.join(repo, "b.md"), "b\n");
    await git(repo, ["add", "-A"]);
    await git(repo, ["commit", "-q", "-m", "local"]);
    const list = await listUnsyncedWikis([entry(repo)], [], { isReadonlyRoot: () => false });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ upstream: "origin/main", upstreamFallback: true, ahead: 1, behind: 0 });
    expect(list[0]!.message).toContain("no upstream");
    // Nothing tries the push: `commitWikiChange` skips it when `@{u}` is missing.
    expect(list[0]!.message).toContain("nothing is ever pushed");
    expect(list[0]!.message).toContain("git push -u origin main");
  });

  // The upstream state space (class check, PR #923 round 3). Row A is the
  // diverge() case above, B the no-upstream case, D the detached HEAD below, G
  // the local repo with no remote above.
  test("row C: a configured upstream whose ref is gone is reported against origin/main, nothing is pushed", async () => {
    const d = await diverge(base);
    await git(d.B, ["push", "-q", "origin", "HEAD:refs/heads/feature"]);
    await git(d.A, ["fetch", "-q", "origin"]);
    await git(d.A, ["branch", "-q", "--set-upstream-to=origin/feature"]);
    await git(d.B, ["push", "-q", "origin", "--delete", "feature"]);
    await git(d.A, ["fetch", "-q", "--prune", "origin"]);
    expect((await git(d.A, ["rev-parse", "@{u}"])).code).not.toBe(0);
    const list = await listUnsyncedWikis([entry(d.A)], [], { isReadonlyRoot: () => false });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ upstream: "origin/main", upstreamFallback: true, ahead: 1, behind: 2 });
    expect(list[0]!.message).toContain("upstream refs/heads/feature is gone, so nothing is ever pushed");
    expect(list[0]!.message).not.toContain("push -u");
  });

  test("row F: a timed-out upstream read is unknown and skipped, never labelled as missing", async () => {
    const d = await diverge(base);
    const bin = path.join(base, "bin-u");
    await mkdir(bin, { recursive: true });
    const realGit = Bun.which("git")!;
    await writeFile(path.join(bin, "git"), `#!/bin/sh\ncase "$*" in *"@{u}"*) exec sleep 5 ;; esac\nexec "${realGit}" "$@"\n`, {
      mode: 0o755,
    });
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}:${savedPath}`;
    try {
      expect(await listUnsyncedWikis([entry(d.A)], [], { gitTimeoutMs: 300, isReadonlyRoot: () => false })).toEqual([]);
    } finally {
      process.env.PATH = savedPath;
    }
  }, 20_000);

  test("row F: a timed-out read of the upstream config is unknown too, never row B", async () => {
    const d = await diverge(base);
    await git(d.A, ["branch", "-q", "--unset-upstream"]);
    const bin = path.join(base, "bin-cfg");
    await mkdir(bin, { recursive: true });
    const realGit = Bun.which("git")!;
    await writeFile(path.join(bin, "git"), `#!/bin/sh\ncase "$*" in *"config --get"*) exec sleep 5 ;; esac\nexec "${realGit}" "$@"\n`, {
      mode: 0o755,
    });
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}:${savedPath}`;
    try {
      expect(await listUnsyncedWikis([entry(d.A)], [], { gitTimeoutMs: 300, isReadonlyRoot: () => false })).toEqual([]);
    } finally {
      process.env.PATH = savedPath;
    }
    // Unhung, the same checkout is row B.
    expect(await listUnsyncedWikis([entry(d.A)], [], { isReadonlyRoot: () => false })).toMatchObject([{ upstreamFallback: true }]);
  }, 20_000);

  test("a detached HEAD is not told it lacks an upstream: there is no branch to push", async () => {
    const d = await diverge(base);
    await git(d.A, ["checkout", "-q", "--detach"]);
    expect(await listUnsyncedWikis([entry(d.A)], [], { isReadonlyRoot: () => false })).toEqual([]);
  });

  test("a git that hangs in a wiki root is killed at the per-call timeout and the wiki skipped", async () => {
    const hang = path.join(base, "hang");
    await mkdir(hang, { recursive: true });
    const bin = path.join(base, "bin");
    await mkdir(bin, { recursive: true });
    await writeFile(path.join(bin, "git"), `#!/bin/sh\nexec sleep 3\n`, { mode: 0o755 });
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}:${savedPath}`;
    try {
      const started = Date.now();
      expect(await listUnsyncedWikis([entry(hang)], [], { gitTimeoutMs: 200 })).toEqual([]);
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      process.env.PATH = savedPath;
    }
  }, 20_000);

  test("without an injected timeout the production default still ends a hung git", async () => {
    const hang = path.join(base, "hang-default");
    await mkdir(hang, { recursive: true });
    const bin = path.join(base, "bin-default");
    await mkdir(bin, { recursive: true });
    await writeFile(path.join(bin, "git"), `#!/bin/sh\nexec sleep 20\n`, { mode: 0o755 });
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}:${savedPath}`;
    try {
      const started = Date.now();
      expect(await listUnsyncedWikis([entry(hang)], [])).toEqual([]);
      expect(Date.now() - started).toBeLessThan(COVERAGE_GIT_TIMEOUT_MS + 3_000);
    } finally {
      process.env.PATH = savedPath;
    }
  }, 30_000);

  test("two registered wikis in one repo are reported once", async () => {
    const d = await diverge(base);
    const list = await listUnsyncedWikis([entry(d.A), { ...entry(path.join(d.A, "plans")), name: "plans" }], [], {
      isReadonlyRoot: () => false,
    });
    expect(list.map((u) => u.name)).toEqual(["mimir"]);
  }, 20_000);
});

describe("a diverged wiki checkout converges through the sync loop", () => {
  test("one tick rebases the local-only commit onto origin and pushes it, rewriting nothing on origin", async () => {
    const d = await diverge(base);
    const r = await syncRepo(wikiRepo(d.A), deps);
    expect(r.state).toBe("ok");
    expect(r.pushed).toBe(true);
    expect(r.ahead).toBe(0);
    expect(r.behind).toBe(0);
    // Origin only moved forward: its old tip is an ancestor of the new one.
    expect((await git(d.bare, ["merge-base", "--is-ancestor", d.originBefore, "main"])).code).toBe(0);
    // The local commit's content reached origin, and the checkout has the stamp
    // and B's commit the reader was missing.
    expect((await git(d.bare, ["show", "main:.work-map.json"])).out).toBe('{"efforts":26}');
    expect(existsSync(path.join(d.A, "plans", "stamp.mdx"))).toBe(true);
    expect(await Bun.file(path.join(d.A, "plans", "plan.mdx")).text()).toContain("shipped");
    expect(await listUnsyncedWikis([entry(d.A)], [])).toMatchObject([{ ahead: 0, behind: 0 }]);
  }, 20_000);

  test("a rebase conflict aborts, leaves the checkout and origin as they were and blocks the card", async () => {
    const d = await diverge(base, true);
    const r = await syncRepo(wikiRepo(d.A), deps);
    expect(r.state).toBe("blocked");
    expect(r.pushed).toBe(false);
    expect(r.reason).toContain("rebase conflict in plans/plan.mdx");
    expect(await sha(d.A, "HEAD")).toBe(d.localCommit);
    expect(await sha(d.bare, "main")).toBe(d.originBefore);
    expect((await git(d.A, ["status", "--porcelain"])).out).toBe("");
    expect(existsSync(path.join(d.A, ".git", "rebase-merge"))).toBe(false);
    expect(existsSync(path.join(d.A, ".git", "rebase-apply"))).toBe(false);
  }, 20_000);
});
