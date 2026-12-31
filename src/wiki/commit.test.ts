import { test, expect, describe, beforeEach, afterEach, spyOn } from "bun:test";
import { rm, mkdir, writeFile, chmod, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  commitFailureFields,
  commitWikiChange,
  committedPage,
  pageTextInGit,
  listDirtyEntries,
  listWikiSubtreeDirty,
  gitToplevel,
  isTrackedModifiedStatus,
  parsePorcelainZWithStatus,
  runGit,
  wikiDirtyStat,
  wikiGitBlock,
  __resetForTest,
} from "./commit.ts";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { isWikiWriteArtifact, PAGE_MAP_TMP_PREFIX, THEME_STORIES_TMP_PREFIX, WIKI_LOCK_BASENAME, WORK_MAP_EARLIER_TMP_PREFIX } from "./lockfile.ts";
import { workMapTmpPath } from "./work-map/write.ts";
import { testTempDir } from "../test/temp-dir.ts";
import { beforeGit, CONFLICT_KINDS, openConflict, openConflictLater, unmerged } from "../test/git-conflict.ts";

/**
 * A barrier over the async-push seam: `onPushSettled` resolves `done`, so a test
 * can await push completion (or the immediate no-push settle) deterministically
 * instead of sleeping.
 */
function pushBarrier(): { done: Promise<void>; onPushSettled: () => void } {
  let resolve!: () => void;
  const done = new Promise<void>((r) => (resolve = r));
  return { done, onPushSettled: () => resolve() };
}

/** Run `git -C <cwd> <args…>` in a fixture repo, returning trimmed stdout. */
async function git(cwd: string, args: string[]): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe" });
  const out = (await new Response(proc.stdout).text()).trim();
  const code = await proc.exited;
  return { code, out };
}

/**
 * Build a fixture repo with the wiki nested two levels down (repo/data/wiki),
 * mirroring the real `huginn-jarvis/data/wiki` layout, with one initial commit
 * so HEAD + a default `main` branch exist. Returns { repo, wikiDir }.
 */
async function makeRepo(base: string): Promise<{ repo: string; wikiDir: string }> {
  const repo = await testTempDir(path.join(base, "repo-"));
  const wikiDir = path.join(repo, "data", "wiki");
  await mkdir(path.join(wikiDir, "concepts"), { recursive: true });
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["config", "user.email", "a@b.c"]);
  await git(repo, ["config", "user.name", "Fixture"]);
  await writeFile(path.join(repo, "README.md"), "root\n");
  await git(repo, ["add", "-A"]);
  await git(repo, ["commit", "-q", "-m", "init"]);
  return { repo, wikiDir };
}

describe("commitWikiChange", () => {
  let base: string;

  beforeEach(async () => {
    __resetForTest();
    base = await testTempDir(path.join(tmpdir(), "wiki-commit-"));
  });
  afterEach(async () => {
    __resetForTest();
    await rm(base, { recursive: true, force: true });
  });

  test("derives the toplevel from a nested wikiDir and stages repo-relative", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    await writeFile(path.join(wikiDir, "concepts", "Agent Loops.md"), "# Agent Loops\n");

    await commitWikiChange(wikiDir, ["concepts/Agent Loops.md"], "[gardener] apply: concepts/Agent Loops.md");

    // Exactly one new commit with the given message.
    const log = await git(repo, ["log", "--format=%s"]);
    expect(log.out.split("\n")).toEqual([
      "[gardener] apply: concepts/Agent Loops.md",
      "init",
    ]);
    // The staged path was translated to repo-relative (data/wiki/…).
    const names = await git(repo, ["show", "--name-only", "--format=", "HEAD"]);
    expect(names.out).toBe("data/wiki/concepts/Agent Loops.md");
    // Tree clean afterward.
    const status = await git(repo, ["status", "--porcelain"]);
    expect(status.out).toBe("");
  });

  test("stages ONLY the given paths — a second dirty file stays uncommitted", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    await writeFile(path.join(wikiDir, "concepts", "X.md"), "# X\n");
    // An unrelated dirty file elsewhere in the repo.
    await writeFile(path.join(repo, "README.md"), "root changed\n");

    await commitWikiChange(wikiDir, ["concepts/X.md"], "[gardener] apply: concepts/X.md");

    const names = await git(repo, ["show", "--name-only", "--format=", "HEAD"]);
    expect(names.out).toBe("data/wiki/concepts/X.md");
    // README.md still shows as modified — never staged by us (leading porcelain
    // space is trimmed by the test git helper; presence is what matters).
    const status = await git(repo, ["status", "--porcelain"]);
    expect(status.out).toContain("M README.md");
  });

  test("passes the caller's message through verbatim", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    await mkdir(path.join(wikiDir, "sources"), { recursive: true });
    await writeFile(path.join(wikiDir, "sources", "S.md"), "# S\n");

    await commitWikiChange(wikiDir, ["sources/S.md"], "[source-drafter] draft: sources/S.md");

    const subject = await git(repo, ["log", "-1", "--format=%s"]);
    expect(subject.out).toBe("[source-drafter] draft: sources/S.md");
  });

  test("non-default branch → write survives, commit skipped", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    await git(repo, ["checkout", "-q", "-b", "feature/x"]);
    const file = path.join(wikiDir, "concepts", "Y.md");
    await writeFile(file, "# Y\n");

    const result = await commitWikiChange(wikiDir, ["concepts/Y.md"], "[gardener] apply: concepts/Y.md");

    // The skip is reported honestly to the caller.
    expect(result).toEqual({ committed: false, reason: "not-default-branch" });
    // No new commit — still just "init".
    const log = await git(repo, ["log", "--format=%s"]);
    expect(log.out).toBe("init");
    // The written file survives on disk, uncommitted.
    expect(await Bun.file(file).text()).toBe("# Y\n");
    expect((await git(repo, ["status", "--porcelain"])).out).toContain("data/");
  });

  test.each([...CONFLICT_KINDS])("a %s in conflict anywhere in the repo is left as it is: nothing is staged or committed", async (kind) => {
    const { repo, wikiDir } = await makeRepo(base);
    await openConflict(repo, "README.md", kind);
    const before = [await unmerged(repo), (await git(repo, ["rev-parse", "HEAD"])).out];
    expect(before[0]).not.toBe("");
    await writeFile(path.join(wikiDir, "concepts", "X.md"), "# X\n");

    const result = await commitWikiChange(wikiDir, ["concepts/X.md"], "[gardener] apply: concepts/X.md", { push: false });

    // A rebase stands on no branch either: what to end comes before that.
    expect(result).toEqual({ committed: false, reason: "git-operation", detail: expect.stringMatching(kind === "stash pop" ? /unmerged paths \(README\.md\)/ : new RegExp(`git ${kind} --abort`)) });
    expect([await unmerged(repo), (await git(repo, ["rev-parse", "HEAD"])).out]).toEqual(before);
    expect((await git(repo, ["diff", "--cached", "--name-only", "--diff-filter=A"])).out).toBe("");
  });

  test("a conflict under a young index.lock is seen, and not committed when the lock goes", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    await openConflict(repo, "README.md", "stash pop");
    const before = await unmerged(repo);
    const lock = path.join(repo, ".git", "index.lock");
    await writeFile(lock, "");
    const block = await wikiGitBlock(wikiDir);
    const committing = commitWikiChange(wikiDir, ["../../README.md"], "x", { push: false });
    await Bun.sleep(400);
    await rm(lock);

    const result = await committing;
    expect(await committedPage(repo, "README.md")).toBe("root\nmain line\n");
    expect(await unmerged(repo)).toBe(before);
    expect(result).toEqual({ committed: false, reason: "git-operation", detail: "unmerged paths (README.md)" });
    expect(block).toBe("The wiki's git repository waits for a person: unmerged paths (README.md)");
  });

  test.each([
    ["the page in conflict", "README.md"],
    ["another page, removed", "data/wiki/Gone.md"],
  ])("a conflict that appears while the commit waits for the lock is left as it is: %s", async (_name, file) => {
    const { repo, wikiDir } = await makeRepo(base);
    await writeFile(path.join(wikiDir, "Gone.md"), "x\n");
    await git(repo, ["add", "data"]);
    await git(repo, ["commit", "-qm", "page"]);
    const later = await openConflictLater(repo, "README.md");
    await rm(path.join(wikiDir, "Gone.md"));
    const state = async () => [await unmerged(repo), (await git(repo, ["ls-files", "data"])).out, (await git(repo, ["rev-parse", "HEAD"])).out];
    const [, ...before] = await state();
    expect(await wikiGitBlock(wikiDir)).toBeNull();
    const rel = path.relative(wikiDir, path.join(repo, file));
    // At its worst: the lock is seen, and gone when git starts.
    const spy = beforeGit((args) => args.includes("add"), later.finish);
    const committing = commitWikiChange(wikiDir, [rel], "x", { push: false, deletions: [rel] });
    await Bun.sleep(400);
    later.finish();
    const result = await committing;
    spy.mockRestore();

    expect(await state()).toEqual([later.unmerged, ...before]);
    expect(result).toMatchObject({ committed: false, reason: "git-operation" });
  });

  test("a conflict that appears between staging and committing stops the commit", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    await openConflict(repo, "README.md", "stash pop");
    await writeFile(path.join(wikiDir, "concepts", "X.md"), "# X\n");
    await git(repo, ["add", "data"]);
    const conflicted = path.join(repo, ".git", "index");
    const aside = `${conflicted}-aside`;
    renameSync(conflicted, aside);
    await git(repo, ["read-tree", "HEAD"]);
    const head = (await git(repo, ["rev-parse", "HEAD"])).out;
    const spy = beforeGit((args) => args.includes("--cached"), () => renameSync(aside, conflicted));
    try {
      expect(await commitWikiChange(wikiDir, ["concepts/X.md"], "x", { push: false })).toMatchObject({ committed: false, reason: "git-operation" });
    } finally {
      spy.mockRestore();
    }
    expect(await unmerged(repo)).toContain("README.md");
    expect((await git(repo, ["rev-parse", "HEAD"])).out).toBe(head);
  });

  // Someone's `git switch` holds the lock, and lets it go with another branch checked out.
  test.each([
    ["before anything is staged", "add", ["concepts/X.md"], ["side"], { committed: false, reason: "not-default-branch" }, " D data/wiki/concepts/Gone.md\n?? data/wiki/concepts/X.md"],
    ["before a removed page is staged", "add", ["concepts/Gone.md"], ["side"], { committed: false, reason: "not-default-branch" }, " D data/wiki/concepts/Gone.md\n?? data/wiki/concepts/X.md"],
    // The page stays staged, as it does for a conflict met here.
    ["between staging and committing", "--cached", ["concepts/X.md"], ["side"], { committed: false, reason: "not-default-branch" }, " D data/wiki/concepts/Gone.md\nA  data/wiki/concepts/X.md"],
    ["and back again", "add", ["concepts/X.md"], ["side", "main"], { committed: true }, " D data/wiki/concepts/Gone.md"],
  ])("a branch switched while the commit waits for the lock: %s", async (_name, at, paths, branches, want, status) => {
    const { repo, wikiDir } = await makeRepo(base);
    await writeFile(path.join(wikiDir, "concepts", "Gone.md"), "x\n");
    await git(repo, ["add", "data"]);
    await git(repo, ["commit", "-qm", "page"]);
    await git(repo, ["branch", "side"]);
    await rm(path.join(wikiDir, "concepts", "Gone.md"));
    await writeFile(path.join(wikiDir, "concepts", "X.md"), "# X\n");
    const side = (await git(repo, ["rev-parse", "side"])).out;
    const lock = path.join(repo, ".git", "index.lock");
    if (at === "add") writeFileSync(lock, "");
    const spy = beforeGit((args) => at !== "add" && args.includes(at), () => writeFileSync(lock, ""));
    let waited = 0;
    const sleep = spyOn(Bun, "sleep").mockImplementation((async () => {
      const branch = branches[waited++];
      if (branch) await git(repo, ["symbolic-ref", "HEAD", `refs/heads/${branch}`]);
      if (waited >= branches.length) await rm(lock, { force: true });
    }) as typeof Bun.sleep);
    const result = await commitWikiChange(wikiDir, paths, "muninn's page", { push: false, deletions: paths.filter((p) => p.includes("Gone")) });
    sleep.mockRestore();
    spy.mockRestore();

    expect((await git(repo, ["log", "side", "--format=%s"])).out).not.toContain("muninn's page");
    expect((await git(repo, ["rev-parse", "side"])).out).toBe(side);
    expect((await git(repo, ["rev-list", "--count", "side..main"])).out).toBe(want.committed ? "1" : "0");
    expect(result).toEqual(want as typeof result);
    expect((await runGit(repo, ["status", "--porcelain", "-uall"], { raw: true })).stdout.trimEnd()).toBe(status);
    expect(waited).toBe(branches.length);
  });

  test("a page's text is found in git wherever it was put, and not when it never was", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    const rel = "concepts/X.md";
    const abs = path.join(wikiDir, rel);
    const put = async (text: string, ...cmds: string[][]) => {
      await writeFile(abs, text);
      for (const c of cmds) expect((await git(repo, c)).code).toBe(0);
    };
    await git(repo, ["config", "core.autocrlf", "true"]);
    await put("one\r\n", ["add", "data"], ["commit", "-qm", "one"]);
    await put("two\n", ["stash", "-q"]);
    await put("three\n", ["add", "data"]);
    await put("four\n");
    const held = await Promise.all(["one\r\n", "two\n", "three\n", "four\n"].map((t) => pageTextInGit(wikiDir, rel, t)));
    expect(held).toEqual([true, true, true, false]);
    // A filter that fails: git cannot say, so the page may have been written.
    await writeFile(path.join(repo, ".gitattributes"), "data/wiki/concepts/*.md filter=broken\n");
    for (const [k, v] of [["clean", "false"], ["required", "true"]]) await git(repo, ["config", `filter.broken.${k}`, v!]);
    expect(await pageTextInGit(wikiDir, rel, "four\n")).toBe(true);
    expect(await pageTextInGit(await testTempDir(path.join(tmpdir(), "no-repo-")), rel, "one\n")).toBe(false);
  });

  // No lock is left when git commits, so the commit does not wait.
  test.each([
    ["and nothing was waited for", 0],
    ["and every wait went to the `git add`", 20],
  ])("a branch switched between staging and committing, with no lock left %s: nothing is committed on it", async (_name, waits) => {
    const { repo, wikiDir } = await makeRepo(base);
    await git(repo, ["branch", "side"]);
    await writeFile(path.join(wikiDir, "concepts", "X.md"), "# X\n");
    const lock = path.join(repo, ".git", "index.lock");
    if (waits > 0) writeFileSync(lock, "");
    let waited = 0;
    const sleep = spyOn(Bun, "sleep").mockImplementation((async () => {
      if (++waited === waits) await rm(lock);
    }) as typeof Bun.sleep);
    let staged = "";
    const spy = beforeGit((args) => args.includes("--cached"), () => {
      staged = Bun.spawnSync(["git", "-C", repo, "diff", "--cached", "--name-only"]).stdout.toString().trim();
      Bun.spawnSync(["git", "-C", repo, "symbolic-ref", "HEAD", "refs/heads/side"]);
    });
    const result = await commitWikiChange(wikiDir, ["concepts/X.md"], "x", { push: false });
    sleep.mockRestore();
    spy.mockRestore();

    expect({ waited, staged }).toEqual({ waited: waits, staged: "data/wiki/concepts/X.md" });
    expect((await git(repo, ["log", "--all", "--format=%s"])).out).toBe("init");
    expect(result).toEqual({ committed: false, reason: "not-default-branch" });
  });

  test("a young index.lock is waited for, a stale one is reported", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    const lock = path.join(repo, ".git", "index.lock");
    await writeFile(path.join(wikiDir, "concepts", "X.md"), "# X\n");
    await writeFile(lock, "");
    const committing = commitWikiChange(wikiDir, ["concepts/X.md"], "x", { push: false });
    await Bun.sleep(400);
    await rm(lock);
    expect(await committing).toEqual({ committed: true });

    await writeFile(path.join(wikiDir, "concepts", "X.md"), "# X2\n");
    await writeFile(lock, "");
    await utimes(lock, 0, 0);
    expect(await commitWikiChange(wikiDir, ["concepts/X.md"], "x", { push: false })).toEqual({
      committed: false, reason: "git-operation", detail: expect.stringContaining("stale .git/index.lock"),
    });
    expect(existsSync(lock)).toBe(true);
  });

  test("returns a truthful result — committed on success, reasoned skips", async () => {
    const { wikiDir } = await makeRepo(base);
    await writeFile(path.join(wikiDir, "concepts", "H.md"), "# H\n");

    // Happy path → committed: true.
    const ok = await commitWikiChange(wikiDir, ["concepts/H.md"], "[gardener] apply: concepts/H.md");
    expect(ok).toEqual({ committed: true });

    // Re-commit the unchanged file → nothing staged.
    const noop = await commitWikiChange(wikiDir, ["concepts/H.md"], "[gardener] apply: concepts/H.md");
    expect(noop).toEqual({ committed: false, reason: "nothing-to-commit" });

    // Empty pathspec → nothing-to-commit.
    const empty = await commitWikiChange(wikiDir, [], "noop");
    expect(empty).toEqual({ committed: false, reason: "nothing-to-commit" });
  });

  test("wikiDir outside any git repo → { committed:false, reason:'not-a-repo' }", async () => {
    const nonRepo = await testTempDir(path.join(base, "loose2-"));
    await writeFile(path.join(nonRepo, "note.md"), "# note\n");
    const result = await commitWikiChange(nonRepo, ["note.md"], "[gardener] apply: note.md");
    expect(result).toEqual({ committed: false, reason: "not-a-repo" });
  });

  test("serializes concurrent commits — both land as distinct commits, neither dropped", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    await writeFile(path.join(wikiDir, "concepts", "A.md"), "# A\n");
    await writeFile(path.join(wikiDir, "concepts", "B.md"), "# B\n");

    // Fire both without awaiting between — the per-repo queue must serialize them
    // (a plain `git add`/`commit` race would drop or corrupt one). Ordering between
    // two truly-simultaneous calls is not guaranteed (each resolves its toplevel
    // first), but BOTH must produce their own commit and the tree must end clean.
    await Promise.all([
      commitWikiChange(wikiDir, ["concepts/A.md"], "first"),
      commitWikiChange(wikiDir, ["concepts/B.md"], "second"),
    ]);

    const subjects = (await git(repo, ["log", "--format=%s"])).out.split("\n");
    expect(subjects).toContain("first");
    expect(subjects).toContain("second");
    // Exactly two new commits on top of init (no double-commit, no drop).
    expect((await git(repo, ["rev-list", "--count", "HEAD"])).out).toBe("3");
    // Each commit carries exactly its own file.
    expect((await git(repo, ["status", "--porcelain"])).out).toBe("");
  });

  test("push skipped when the repo has no remote (no throw)", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    await writeFile(path.join(wikiDir, "concepts", "P.md"), "# P\n");
    // Default push:true — but no remote, so the push is a no-op, and the commit lands.
    const b = pushBarrier();
    await commitWikiChange(wikiDir, ["concepts/P.md"], "[gardener] apply: concepts/P.md", {
      onPushSettled: b.onPushSettled,
    });
    await b.done; // the dispatched push settled (no-remote no-op)
    const subject = await git(repo, ["log", "-1", "--format=%s"]);
    expect(subject.out).toBe("[gardener] apply: concepts/P.md");
  });

  test("push skipped when a remote exists but no upstream is set (no throw)", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    await git(repo, ["remote", "add", "origin", path.join(base, "does-not-exist.git")]);
    await writeFile(path.join(wikiDir, "concepts", "Q.md"), "# Q\n");
    // Remote present, no tracking branch → upstream lookup fails → push skipped, commit lands.
    const b = pushBarrier();
    await commitWikiChange(wikiDir, ["concepts/Q.md"], "[gardener] apply: concepts/Q.md", {
      onPushSettled: b.onPushSettled,
    });
    await b.done;
    const subject = await git(repo, ["log", "-1", "--format=%s"]);
    expect(subject.out).toBe("[gardener] apply: concepts/Q.md");
  });

  test("push:false commits locally without attempting a push", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    await writeFile(path.join(wikiDir, "concepts", "R.md"), "# R\n");
    const b = pushBarrier();
    await commitWikiChange(wikiDir, ["concepts/R.md"], "[gardener] apply: concepts/R.md", {
      push: false,
      onPushSettled: b.onPushSettled,
    });
    await b.done; // settles immediately — no push attempted
    const subject = await git(repo, ["log", "-1", "--format=%s"]);
    expect(subject.out).toBe("[gardener] apply: concepts/R.md");
  });

  test("commit is awaited but the push is dispatched async — the seam settles it", async () => {
    // A real bare remote with an upstream. commitWikiChange resolves as soon as the
    // COMMIT lands (local + fast); the push runs asynchronously and only after the
    // seam fires has the remote received it.
    const { repo, wikiDir } = await makeRepo(base);
    const bare = path.join(base, "remote.git");
    await git(base, ["init", "--bare", "-b", "main", bare]);
    await git(repo, ["remote", "add", "origin", bare]);
    await git(repo, ["push", "-u", "origin", "main"]);

    await writeFile(path.join(wikiDir, "concepts", "Pushed.md"), "# Pushed\n");
    const b = pushBarrier();
    await commitWikiChange(wikiDir, ["concepts/Pushed.md"], "[gardener] apply: concepts/Pushed.md", {
      onPushSettled: b.onPushSettled,
    });

    // The commit is present locally the moment commitWikiChange resolves.
    const localSubject = await git(repo, ["log", "-1", "--format=%s"]);
    expect(localSubject.out).toBe("[gardener] apply: concepts/Pushed.md");

    // Await the dispatched push, then the bare remote carries the commit.
    await b.done;
    const remoteSubject = await git(bare, ["log", "-1", "--format=%s"]);
    expect(remoteSubject.out).toBe("[gardener] apply: concepts/Pushed.md");
  });

  test("a branch switched before the push is not pushed", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    const bare = path.join(base, "remote.git");
    await git(base, ["init", "--bare", "-b", "main", bare]);
    await git(repo, ["remote", "add", "origin", bare]);
    await git(repo, ["push", "-u", "origin", "main"]);
    // Their own branch, one commit ahead of what they have pushed.
    await git(repo, ["switch", "-q", "-c", "side"]);
    await git(repo, ["push", "-u", "origin", "side"]);
    await git(repo, ["commit", "-q", "--allow-empty", "-m", "not ready"]);
    await git(repo, ["switch", "-q", "main"]);
    const before = (await git(bare, ["for-each-ref"])).out;
    await writeFile(path.join(wikiDir, "concepts", "P.md"), "# P\n");

    const b = pushBarrier();
    let switched = false;
    const spy = beforeGit((args) => args.includes("remote"), () => {
      switched = Bun.spawnSync(["git", "-C", repo, "switch", "-q", "side"]).exitCode === 0;
    });
    const result = await commitWikiChange(wikiDir, ["concepts/P.md"], "x", { onPushSettled: b.onPushSettled });
    await b.done;
    spy.mockRestore();

    expect({ result, switched }).toEqual({ result: { committed: true }, switched: true });
    expect((await git(bare, ["for-each-ref"])).out).toBe(before);
    // The page waits on main for the next push from there.
    expect((await git(repo, ["log", "origin/main..main", "--format=%s"])).out).toBe("x");
  });

  test("a foreign pre-staged file is NOT swept into the wiki commit", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    await writeFile(path.join(wikiDir, "concepts", "F.md"), "# F\n");
    // Someone else pre-staged an unrelated change into the index before our commit.
    await writeFile(path.join(repo, "README.md"), "root changed by a foreign actor\n");
    await git(repo, ["add", "README.md"]);

    await commitWikiChange(wikiDir, ["concepts/F.md"], "[gardener] apply: concepts/F.md", {
      push: false,
    });

    // The commit carries ONLY our page — never the foreign pre-staged README.
    const names = await git(repo, ["show", "--name-only", "--format=", "HEAD"]);
    expect(names.out).toBe("data/wiki/concepts/F.md");
    // The foreign change is still staged, uncommitted (partial commit left it alone).
    const staged = await git(repo, ["diff", "--cached", "--name-only"]);
    expect(staged.out).toContain("README.md");
  });

  test("a missing path (failed log.md write) is dropped — the page still commits", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    await writeFile(path.join(wikiDir, "concepts", "G.md"), "# G\n");
    // log.md was never written (best-effort write failed) — it must not abort the batch.
    await commitWikiChange(
      wikiDir,
      ["concepts/G.md", "log.md"],
      "[gardener] apply: concepts/G.md",
      { push: false },
    );

    const subject = await git(repo, ["log", "-1", "--format=%s"]);
    expect(subject.out).toBe("[gardener] apply: concepts/G.md");
    const names = await git(repo, ["show", "--name-only", "--format=", "HEAD"]);
    expect(names.out).toBe("data/wiki/concepts/G.md"); // only the page — log.md dropped
    expect((await git(repo, ["status", "--porcelain"])).out).toBe("");
  });

  test("a staged rename + staged rm + modified + untracked all sweep into ONE commit", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    // Seed and commit tracked wiki pages to rename / delete / modify.
    await writeFile(path.join(wikiDir, "concepts", "Old.md"), "# Old\n");
    await writeFile(path.join(wikiDir, "concepts", "Mod.md"), "# Mod\n");
    await writeFile(path.join(wikiDir, "concepts", "Gone.md"), "# Gone\n");
    await git(repo, ["add", "-A"]);
    await git(repo, ["commit", "-q", "-m", "seed wiki"]);

    // A human's UNCOMMITTED `git mv` (staged rename — the old path is staged as a
    // deletion, which used to make the batched `git add` exit 128 and abort the
    // whole sweep so nothing ever committed).
    await git(repo, ["mv", "data/wiki/concepts/Old.md", "data/wiki/concepts/New.md"]);
    // A staged `git rm` deletion.
    await git(repo, ["rm", "-q", "data/wiki/concepts/Gone.md"]);
    // An unstaged modification of a tracked file.
    await writeFile(path.join(wikiDir, "concepts", "Mod.md"), "# Mod changed\n");
    // A brand-new untracked file.
    await writeFile(path.join(wikiDir, "concepts", "Fresh.md"), "# Fresh\n");

    const top = await gitToplevel(wikiDir);
    expect(top).not.toBeNull();
    const { dirty, deletions } = await listWikiSubtreeDirty(top!, wikiDir);
    // The rename origin + the `git rm` target are both absent-on-disk deletions.
    expect(deletions).toContain("concepts/Old.md");
    expect(deletions).toContain("concepts/Gone.md");

    const result = await commitWikiChange(wikiDir, dirty, "[sweep] daily wiki sweep", {
      push: false,
      deletions,
    });
    expect(result).toEqual({ committed: true });

    // Tree clean afterward — every dirty path was committed.
    expect((await git(repo, ["status", "--porcelain"])).out).toBe("");

    // The commit records the rename (as R with -M, or D+A), the modification, the
    // addition, and the deletion.
    const status = await git(repo, ["show", "--name-status", "-M", "--format=", "HEAD"]);
    // New page present, old page gone (rename either way).
    expect(status.out).toContain("data/wiki/concepts/New.md");
    expect(status.out).not.toMatch(/[AM]\s+data\/wiki\/concepts\/Old\.md/);
    // Gone.md recorded as a deletion.
    expect(status.out).toMatch(/D\s+data\/wiki\/concepts\/Gone\.md/);
    // Mod modified, Fresh added.
    expect(status.out).toMatch(/M\s+data\/wiki\/concepts\/Mod\.md/);
    expect(status.out).toMatch(/A\s+data\/wiki\/concepts\/Fresh\.md/);
    // New.md exists in the tree, Old.md does not.
    expect(await Bun.file(path.join(wikiDir, "concepts", "New.md")).exists()).toBe(true);
    expect(await Bun.file(path.join(wikiDir, "concepts", "Old.md")).exists()).toBe(false);
  });

  test("an unstaged deletion still commits as a D (byte-identical to before)", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    await writeFile(path.join(wikiDir, "concepts", "Doomed.md"), "# Doomed\n");
    await git(repo, ["add", "-A"]);
    await git(repo, ["commit", "-q", "-m", "seed"]);

    // Delete from the worktree WITHOUT `git rm` — an unstaged deletion.
    await rm(path.join(wikiDir, "concepts", "Doomed.md"));

    const top = await gitToplevel(wikiDir);
    const { dirty, deletions } = await listWikiSubtreeDirty(top!, wikiDir);
    expect(deletions).toContain("concepts/Doomed.md");

    const result = await commitWikiChange(wikiDir, dirty, "[sweep] daily wiki sweep", {
      push: false,
      deletions,
    });
    expect(result).toEqual({ committed: true });
    expect((await git(repo, ["status", "--porcelain"])).out).toBe("");
    const status = await git(repo, ["show", "--name-status", "--format=", "HEAD"]);
    expect(status.out).toMatch(/D\s+data\/wiki\/concepts\/Doomed\.md/);
  });

  test("a page removed before its first commit commits nothing, not even what someone else has staged", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    await writeFile(path.join(wikiDir, "concepts", "New.md"), "# New\n");
    await writeFile(path.join(wikiDir, "concepts", "Theirs.md"), "# Theirs\n");
    await git(repo, ["add", "data/wiki/concepts/New.md", "data/wiki/concepts/Theirs.md"]);
    await rm(path.join(wikiDir, "concepts", "New.md"));
    const result = await commitWikiChange(wikiDir, ["concepts/New.md"], "x", { push: false, deletions: ["concepts/New.md"] });
    expect(result).toEqual({ committed: false, reason: "nothing-to-commit" });
    expect((await git(repo, ["status", "--porcelain"])).out).toBe("A  data/wiki/concepts/Theirs.md");
  });
});

test("a lock left in .git holds a commit up once, not once per removed page", async () => {
  const base = await testTempDir(path.join(tmpdir(), "commit-lock-"));
  const { repo, wikiDir } = await makeRepo(base);
  const pages = ["a", "b", "c"].map((n) => `concepts/${n}.md`);
  for (const p of pages) await writeFile(path.join(wikiDir, p), "x\n");
  await git(repo, ["add", "-A"]);
  await git(repo, ["commit", "-q", "-m", "pages"]);
  for (const p of pages) await rm(path.join(wikiDir, p));
  await writeFile(path.join(repo, ".git/index.lock"), "");
  const sleep = spyOn(Bun, "sleep").mockResolvedValue(undefined);
  await commitWikiChange(wikiDir, pages, "gone", { push: false, deletions: pages });
  const waits = sleep.mock.calls.length;
  sleep.mockRestore();
  expect(waits).toBe(20);
  await rm(base, { recursive: true, force: true });
});

test("the wait for another git counts tries, so slow work of our own does not use it up", async () => {
  const base = await testTempDir(path.join(tmpdir(), "commit-slow-"));
  const { repo, wikiDir } = await makeRepo(base);
  await writeFile(path.join(wikiDir, "concepts/Slow.md"), "x\n");
  const lock = path.join(repo, ".git/index.lock");
  await writeFile(lock, "");
  // The minutes pass between the tries only. A clock that moved at every reading
  // made the lock old enough to be a stale one when a runner read it often.
  let now = Date.now();
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  let waits = 0;
  const sleep = spyOn(Bun, "sleep").mockImplementation((async () => {
    now += 60_000;
    if (++waits === 3) await rm(lock);
  }) as typeof Bun.sleep);
  const result = await commitWikiChange(wikiDir, ["concepts/Slow.md"], "slow", { push: false });
  clock.mockRestore();
  sleep.mockRestore();
  expect(result).toMatchObject({ committed: true });
  await rm(base, { recursive: true, force: true });
});

test("committedPage reads a wiki in a subfolder of its repo, as of the last commit", async () => {
  const base = await testTempDir(path.join(tmpdir(), "commit-page-"));
  const { repo, wikiDir } = await makeRepo(base);
  await writeFile(path.join(wikiDir, "concepts/På tur.md"), "one\r\n");
  await git(repo, ["add", "-A"]);
  await git(repo, ["commit", "-q", "-m", "page"]);
  await writeFile(path.join(wikiDir, "concepts/På tur.md"), "two\n");
  expect(await committedPage(wikiDir, "concepts/På tur.md")).toBe("one\r\n");
  expect(await committedPage(wikiDir, "concepts/None.md")).toBeNull();
  await rm(base, { recursive: true, force: true });
});

/**
 * The STATUS-CARRYING listing added for the repo-sync loop. `parsePorcelainZ`
 * (the sweeper's flat list) is derived from this parser, so these cases also
 * pin the sweeper's own parse.
 */
describe("parsePorcelainZWithStatus", () => {
  test("keeps the XY field verbatim, including the leading-space forms", () => {
    const out = " M concepts/A.md\0?? concepts/B.md\0 D concepts/C.md\0";
    expect(parsePorcelainZWithStatus(out)).toEqual([
      { path: "concepts/A.md", xy: " M" },
      { path: "concepts/B.md", xy: "??" },
      { path: "concepts/C.md", xy: " D" },
    ]);
  });

  test("pairs a rename onto ONE entry (new path + origPath)", () => {
    // git's -z rename record is `XY new\0orig\0`.
    const out = "R  concepts/New.md\0concepts/Old.md\0 M concepts/Other.md\0";
    expect(parsePorcelainZWithStatus(out)).toEqual([
      { path: "concepts/New.md", xy: "R ", origPath: "concepts/Old.md" },
      { path: "concepts/Other.md", xy: " M" },
    ]);
  });

  test("survives unicode + spaces (the reason -z is used at all)", () => {
    const out = "?? concepts/Claude — notes.md\0";
    expect(parsePorcelainZWithStatus(out)).toEqual([
      { path: "concepts/Claude — notes.md", xy: "??" },
    ]);
  });

  test("unmerged and copy records parse", () => {
    const out = "UU concepts/Fight.md\0C  concepts/Copy.md\0concepts/Src.md\0";
    expect(parsePorcelainZWithStatus(out)).toEqual([
      { path: "concepts/Fight.md", xy: "UU" },
      { path: "concepts/Copy.md", xy: "C ", origPath: "concepts/Src.md" },
    ]);
  });

  test("empty / trailing-NUL input yields nothing", () => {
    expect(parsePorcelainZWithStatus("")).toEqual([]);
    expect(parsePorcelainZWithStatus("\0")).toEqual([]);
  });
});

describe("listDirtyEntries", () => {
  let base: string;
  beforeEach(async () => {
    base = await testTempDir(path.join(tmpdir(), "wiki-dirty-"));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  test("reports repo-relative paths with status, scoped to a subtree", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    await writeFile(path.join(wikiDir, "concepts", "Fresh.md"), "# Fresh\n");
    await writeFile(path.join(repo, "README.md"), "root changed\n");

    const top = await gitToplevel(wikiDir);
    const scoped = await listDirtyEntries(top!, wikiDir);
    expect(scoped).toEqual([{ path: "data/wiki/concepts/Fresh.md", xy: "??" }]);

    const whole = await listDirtyEntries(top!);
    expect(whole.map((e) => e.path).sort()).toEqual([
      "README.md",
      "data/wiki/concepts/Fresh.md",
    ]);
    expect(whole.find((e) => e.path === "README.md")!.xy).toBe(" M");
  });

  test("-uall lists the FILES inside a wholly-untracked directory, not the directory", async () => {
    // Load-bearing: a `dir/` entry's mtime does not move when a child is edited,
    // so the quiet-period filter would judge a live edit by a stale timestamp.
    const { wikiDir } = await makeRepo(base);
    await mkdir(path.join(wikiDir, "brandnew"), { recursive: true });
    await writeFile(path.join(wikiDir, "brandnew", "One.md"), "# One\n");
    await writeFile(path.join(wikiDir, "brandnew", "Two.md"), "# Two\n");

    const top = await gitToplevel(wikiDir);
    const entries = await listDirtyEntries(top!, wikiDir);
    expect(entries.map((e) => e.path).sort()).toEqual([
      "data/wiki/brandnew/One.md",
      "data/wiki/brandnew/Two.md",
    ]);
  });

  test("a staged rename comes back paired", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    await writeFile(path.join(wikiDir, "concepts", "Old.md"), "# Old\n");
    await git(repo, ["add", "-A"]);
    await git(repo, ["commit", "-q", "-m", "seed"]);
    await git(repo, ["mv", "data/wiki/concepts/Old.md", "data/wiki/concepts/New.md"]);

    const top = await gitToplevel(wikiDir);
    const entries = await listDirtyEntries(top!, wikiDir);
    expect(entries).toEqual([
      { path: "data/wiki/concepts/New.md", xy: "R ", origPath: "data/wiki/concepts/Old.md" },
    ]);
  });

  test("a non-repo degrades to an empty list, never a throw", async () => {
    const loose = await testTempDir(path.join(base, "loose-"));
    expect(await listDirtyEntries(loose)).toEqual([]);
  });

  test("the listing does NOT rewrite .git/index — no index.lock to collide with", async () => {
    // A plain `git status` opportunistically refreshes the index stat cache,
    // which means taking `.git/index.lock` and WRITING the file (measured: the
    // index mtime moves). The sync loop's own locked `git add` runs against the
    // same index, and the card path calls this listing up to three times per
    // tick — an unlocked writer racing a locked one is how a whole tick dies on
    // exit 128. `--no-optional-locks` is exactly the "read, never write" mode.
    const { repo, wikiDir } = await makeRepo(base);
    await writeFile(path.join(wikiDir, "concepts", "Fresh.md"), "# Fresh\n");
    await writeFile(path.join(repo, "README.md"), "root changed\n");
    const top = (await gitToplevel(wikiDir))!;
    // Prime: let git see the tree once, then invalidate the stat cache so the
    // next status genuinely WANTS to write.
    await listDirtyEntries(top);
    const now = new Date();
    await utimes(path.join(repo, "README.md"), now, now);
    await utimes(path.join(wikiDir, "concepts", "Fresh.md"), now, now);

    const indexFile = path.join(repo, ".git", "index");
    const before = (await stat(indexFile)).mtimeMs;
    await listDirtyEntries(top);
    await listDirtyEntries(top, wikiDir);
    await listWikiSubtreeDirty(top, wikiDir);
    expect((await stat(indexFile)).mtimeMs).toBe(before);
  });
});

describe("runGit timeout", () => {
  test("kills the child and reports a synthetic failure", async () => {
    const base = await testTempDir(path.join(tmpdir(), "wiki-timeout-"));
    try {
      const { repo } = await makeRepo(base);
      // A shell alias is the deterministic offline stand-in for a hung network
      // verb (a real unreachable remote is neither fast nor reliable in a test).
      const res = await runGit(repo, ["-c", "alias.hang=!sleep 30", "hang"], {
        timeoutMs: 200,
      });
      expect(res.code).toBe(-1);
      expect(res.stderr).toContain("timed out after 200ms");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("a timed-out network verb takes its GRANDCHILD with it", async () => {
    // Killing only the git pid leaves the transport (ssh, a credential helper)
    // running: it inherited the pipes and the connection, so a hung push's ssh
    // survives every 15-minute tick and they accumulate. Measured before the
    // fix: the fake-ssh pid was still alive 700 ms after the kill.
    const base = await testTempDir(path.join(tmpdir(), "wiki-grandchild-"));
    try {
      const { repo } = await makeRepo(base);
      await git(repo, ["remote", "add", "origin", "ssh://example.invalid/x.git"]);
      const pidFile = path.join(base, "ssh.pid");
      const fakeSsh = path.join(base, "fake-ssh");
      await writeFile(fakeSsh, `#!/bin/sh\necho $$ > ${JSON.stringify(pidFile)}\nsleep 60\n`);
      await chmod(fakeSsh, 0o755);
      const saved = process.env.GIT_SSH_COMMAND;
      process.env.GIT_SSH_COMMAND = fakeSsh;
      try {
        const res = await runGit(repo, ["push", "origin", "main"], { timeoutMs: 1500 });
        expect(res.code).toBe(-1);
        const pid = Number((await Bun.file(pidFile).text().catch(() => "0")).trim());
        expect(pid).toBeGreaterThan(0); // the grandchild really did start
        // Give the signal a moment to land, then assert the pid is gone.
        await Bun.sleep(400);
        let alive = false;
        try {
          process.kill(pid, 0);
          alive = true;
        } catch {
          alive = false;
        }
        if (alive) {
          try {
            process.kill(pid, 9);
          } catch {
            /* best effort cleanup */
          }
        }
        expect(alive).toBe(false);
      } finally {
        if (saved === undefined) delete process.env.GIT_SSH_COMMAND;
        else process.env.GIT_SSH_COMMAND = saved;
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  }, 20_000);
});

// ── The write interlock's own files are not work (fix round 1) ──────────────

describe("the wiki write lock is never swept, staged or counted", () => {
  let base: string;

  beforeEach(async () => {
    __resetForTest();
    base = await testTempDir(path.join(tmpdir(), "wiki-artifact-"));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  test("isWikiWriteArtifact names exactly the transient files", () => {
    expect(isWikiWriteArtifact(WIKI_LOCK_BASENAME)).toBe(true);
    expect(isWikiWriteArtifact(".wiki-stamp.a1b2.tmp")).toBe(true);
    // Not an artifact: a real page, and near-misses that are content.
    expect(isWikiWriteArtifact("plan.md")).toBe(false);
    expect(isWikiWriteArtifact(".wiki-write.lock.md")).toBe(false);
    expect(isWikiWriteArtifact(".wiki-stamp.notes")).toBe(false);
  });

  test("listWikiSubtreeDirty skips them, so the daily sweeper cannot commit a LIVE lock", async () => {
    // The jarvis wiki's own repo (`huginn-jarvis`) ignores neither file, and the
    // lock is taken on EVERY registered root a writer touches — not on the two
    // whose `.gitignore` happens to name it. Left in, the sweeper commits a
    // lockfile that is being HELD, then deletes it on the next sweep, forever.
    const { repo, wikiDir } = await makeRepo(base);
    await writeFile(path.join(wikiDir, WIKI_LOCK_BASENAME), '{"pid":1,"op":"x"}\n');
    await writeFile(path.join(wikiDir, ".wiki-stamp.abc.tmp"), "half a page\n");
    await writeFile(path.join(wikiDir, "concepts", "Real.md"), "# Real\n");

    const top = await gitToplevel(wikiDir);
    const { dirty } = await listWikiSubtreeDirty(top!, wikiDir);
    expect(dirty).toEqual(["concepts/Real.md"]);

    // And a sweep over that list leaves both files exactly where they were.
    await commitWikiChange(wikiDir, dirty, "[sweep] daily wiki sweep", { push: false });
    expect(existsSync(path.join(wikiDir, WIKI_LOCK_BASENAME))).toBe(true);
    const names = await git(repo, ["show", "--name-only", "--format=", "HEAD"]);
    expect(names.out).toBe("data/wiki/concepts/Real.md");
  });

  test("listDirtyEntries skips them too — the sync loop holds one across its own status", async () => {
    const { wikiDir } = await makeRepo(base);
    await writeFile(path.join(wikiDir, WIKI_LOCK_BASENAME), "");
    await writeFile(path.join(wikiDir, "concepts", "Real.md"), "# Real\n");
    const top = await gitToplevel(wikiDir);
    const entries = await listDirtyEntries(top!, wikiDir);
    expect(entries.map((e) => e.path)).toEqual(["data/wiki/concepts/Real.md"]);
  });

  test("a work-map temp file a crash left behind is never swept, staged or counted", async () => {
    const { repo, wikiDir } = await makeRepo(base);
    const tmp = path.basename(workMapTmpPath(wikiDir));
    await writeFile(path.join(wikiDir, tmp), '{"version":1');
    await writeFile(path.join(wikiDir, ".work-map.json"), "{}\n");
    const top = await gitToplevel(wikiDir);
    const { dirty } = await listWikiSubtreeDirty(top!, wikiDir);
    expect(dirty).toEqual([".work-map.json"]);
    expect((await listDirtyEntries(top!, wikiDir)).map((e) => e.path)).toEqual(["data/wiki/.work-map.json"]);
    expect((await wikiDirtyStat(wikiDir)).dirtyCount).toBe(1);
    await commitWikiChange(wikiDir, dirty, "[sweep] daily wiki sweep", { push: false });
    expect((await git(repo, ["show", "--name-only", "--format=", "HEAD"])).out).toBe("data/wiki/.work-map.json");
    // Narrow: the map itself and near-misses are not artifacts.
    expect(isWikiWriteArtifact(".work-map.json")).toBe(false);
    expect(isWikiWriteArtifact(".work-map.json.bak")).toBe(false);
    expect(isWikiWriteArtifact("work-map.json.1.x.tmp")).toBe(false);
    // The earlier list's temp file is one, the list and its copy are not.
    expect(isWikiWriteArtifact(path.basename(workMapTmpPath(wikiDir, WORK_MAP_EARLIER_TMP_PREFIX)))).toBe(true);
    expect(isWikiWriteArtifact(".work-map-earlier.json")).toBe(false);
    expect(isWikiWriteArtifact(".work-map-earlier.copy.json")).toBe(false);
    expect(isWikiWriteArtifact(path.basename(workMapTmpPath(wikiDir, THEME_STORIES_TMP_PREFIX)))).toBe(true);
    expect(isWikiWriteArtifact(".theme-stories.json")).toBe(false);
    expect(isWikiWriteArtifact(path.basename(workMapTmpPath(wikiDir, PAGE_MAP_TMP_PREFIX)))).toBe(true);
    expect(isWikiWriteArtifact(".page-map.json")).toBe(false);
  });

  test("wikiDirtyStat does not count a two-second lock as an uncommitted change", async () => {
    const { wikiDir } = await makeRepo(base);
    await writeFile(path.join(wikiDir, WIKI_LOCK_BASENAME), "");
    expect((await wikiDirtyStat(wikiDir)).dirtyCount).toBe(0);
  });
});
