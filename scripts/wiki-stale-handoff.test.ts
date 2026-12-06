import { test, expect, describe } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDirSync } from "../src/test/temp-dir.ts";
import { COSTED_PAGE_CAP, FF_MAX, LOCKED_SECTION_MS, gitRunner, lockRootsFor, planChecks, resolvePage, runGate, runHandoff, type Git, type PageRef } from "./wiki-stale-handoff.ts";
import type { FetchJson, PostJson, PostSse } from "./wiki-stale.ts";
import { takeWikiWriteLock, WIKI_LOCK_STALE_MS } from "../src/wiki/lockfile.ts";

/** Fixture repos get a repo-local identity: CI has no global one. */
const git = gitRunner();
async function g(cwd: string, ...args: string[]): Promise<string> {
  const r = await git(args, cwd, 20_000);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
const tmp = () => realpathSync(testTempDirSync(path.join(tmpdir(), "wiki-stale-handoff-")));
function write(root: string, rel: string, text: string) {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
}
/** A repo with `plans/a.md` and `repos/b.md` committed on `branch`. */
async function repo(branch = "main"): Promise<string> {
  const dir = tmp();
  await g(dir, "init", "-q", "-b", branch);
  await g(dir, "config", "user.name", "T");
  await g(dir, "config", "user.email", "t@example.com");
  write(dir, "plans/a.md", "# A\n");
  write(dir, "repos/b.md", "# B\n");
  await g(dir, "add", ".");
  await g(dir, "commit", "-q", "-m", "init");
  return dir;
}
/** A bare remote, a pushing clone and the main checkout cloned from it. */
async function withRemote(branch = "main"): Promise<{ bare: string; up: string; main: string }> {
  const up = await repo(branch);
  const bare = path.join(tmp(), "w.git");
  await g(path.dirname(bare), "clone", "-q", "--bare", up, bare);
  await g(up, "remote", "add", "origin", bare);
  await g(up, "fetch", "-q", "origin");
  const main = path.join(tmp(), "wiki");
  await g(path.dirname(main), "clone", "-q", bare, main);
  await g(main, "config", "user.name", "T");
  await g(main, "config", "user.email", "t@example.com");
  return { bare, up, main };
}
async function page(abs: string): Promise<PageRef> {
  const r = await resolvePage(abs, git);
  if ("skip" in r) throw new Error(r.skip);
  return r;
}

describe("resolvePage: absolute paths only, worktree paths mapped to the main checkout's relPath", () => {
  test("a relative path is refused; a worktree page and its main copy are one page", async () => {
    expect(await resolvePage("plans/a.md", git)).toEqual({ given: "plans/a.md", skip: "not an absolute path" });
    const main = await repo();
    await g(main, "branch", "fix");
    const wt = path.join(tmp(), "wt");
    await g(main, "worktree", "add", "-q", wt, "fix");
    const inMain = await page(path.join(main, "plans/a.md"));
    const inWt = await page(path.join(wt, "plans/a.md"));
    expect(inMain).toMatchObject({ rel: "plans/a.md", main, exists: true });
    expect(inMain.worktree).toBeUndefined();
    expect(inWt).toMatchObject({ rel: "plans/a.md", main, worktree: realpathSync(wt), exists: true });
  });

  test("a deleted page, its folder gone too, still maps", async () => {
    const main = await repo();
    rmSync(path.join(main, "repos"), { recursive: true });
    expect(await page(path.join(main, "repos/b.md"))).toMatchObject({ rel: "repos/b.md", main, exists: false });
  });
});

describe("the gate", () => {

  test("F13: the fetch runs while the wiki write lock is held elsewhere; the fast-forward waits for it", async () => {
    const { up, main } = await withRemote();
    write(up, "plans/a.md", "# A\nnew\n");
    await g(up, "commit", "-qam", "upstream");
    await g(up, "push", "-q", "origin", "main");
    const held = await takeWikiWriteLock(main, { op: "test-writer" });
    if (!held.ok || !held.lock) throw new Error("the test could not take the lock");
    const events: string[] = [];
    let released = false;
    const watched: Git = async (args, cwd, ms) => {
      const verb = args.find((a) => ["fetch", "merge", "pull"].includes(a));
      if (verb) events.push(`${verb} start, lock ${released ? "free" : "held"}`);
      const r = await git(args, cwd, ms);
      if (verb === "fetch") setTimeout(() => ((released = true), held.lock!.release()), 300);
      return r;
    };
    const gate = await runGate(main, [], watched);
    expect(events).toEqual(["fetch start, lock held", "merge start, lock free"]);
    expect(gate.note).toBe("pulled 1 commit(s) from origin/main");
    expect(existsSync(path.join(main, ".wiki-write.lock"))).toBe(false);
  });

  test("F13 fix round 1 batch 2: a fast-forward that stalls is stopped and the locks released inside their stale window, and the note says it timed out", async () => {
    const { up, main } = await withRemote();
    write(up, "plans/a.md", "# A\nnew\n");
    await g(up, "commit", "-qam", "upstream");
    await g(up, "push", "-q", "origin", "main");
    // A git that never finishes the merge: the real runner's bound and kill path stop it.
    const fake = path.join(tmp(), "stalled-git");
    writeFileSync(fake, "#!/bin/sh\nexec sleep 30\n");
    chmodSync(fake, 0o755);
    const stalled = gitRunner(fake);
    const stalling: Git = (args, cwd, ms) => (args.includes("merge") ? stalled(args, cwd, ms) : git(args, cwd, ms));
    let firstTaken = 0;
    let stillHeldAtExit = true;
    const lock = async (root: string) => {
      const t = await takeWikiWriteLock(root, { op: "stale-handoff-ff" });
      firstTaken ||= Date.now();
      return t;
    };
    const gate = await runGate(main, [], stalling, { lock });
    const heldMs = Date.now() - firstTaken;
    stillHeldAtExit = existsSync(path.join(main, ".wiki-write.lock"));
    expect({ stillHeldAtExit, insideStaleWindow: heldMs < 10_000 }).toEqual({ stillHeldAtExit: false, insideStaleWindow: true });
    expect(gate.skip).toMatch(/^git pull --ff-only timed out \(the fast-forward to origin\/main did not finish in \d+\.\d s, kept inside the wiki write lock's 10 s stale window\); git was stopped/);
    // Still a pull failure to the fix path: fix in a worktree until the checkout pulls cleanly.
    expect(gate.fixPath).toStartWith("fix in a worktree:");
  }, 20_000);

  /** Every lock the gate takes, with the time the first one was taken and the time the first one was released. */
  function timedLock(firstWaitMs = 0) {
    const t = { taken: 0, released: 0, calls: 0 };
    const lock = async (root: string) => {
      if (t.calls++ === 0 && firstWaitMs) await Bun.sleep(firstWaitMs);
      const o = await takeWikiWriteLock(root, { op: "stale-handoff-ff" });
      t.taken ||= Date.now();
      if (o.ok && o.lock) {
        const release = o.lock.release;
        o.lock.release = () => ((t.released ||= Date.now()), release());
      }
      return o;
    };
    return { t, lock };
  }
  const status = async (main: string) => (await g(main, "status", "--porcelain", "--untracked-files=all")).split("\n").filter(Boolean);

  test("F13 fix round 2 batch 1: a git that ignores SIGTERM is SIGKILLed and the lock released before its stale window", async () => {
    const { up, main } = await withRemote();
    write(up, "plans/a.md", "# A\nnew\n");
    await g(up, "commit", "-qam", "upstream");
    await g(up, "push", "-q", "origin", "main");
    const pidFile = path.join(tmp(), "merge.pid");
    const fake = path.join(tmp(), "deaf-git");
    writeFileSync(fake, `#!/bin/sh\necho $$ > ${pidFile}\ntrap '' TERM\nexec sleep 30\n`);
    chmodSync(fake, 0o755);
    const deaf = gitRunner(fake);
    const { t, lock } = timedLock();
    const gate = await runGate(main, [], (args, cwd, ms) => (args.includes("merge") ? deaf(args, cwd, ms) : git(args, cwd, ms)), { lock });
    const pid = Number(readFileSync(pidFile, "utf8"));
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    expect({ heldInsideStaleWindow: t.released - t.taken < WIKI_LOCK_STALE_MS, killed: !alive, lockLeft: existsSync(path.join(main, ".wiki-write.lock")) }).toEqual({
      heldInsideStaleWindow: true,
      killed: true,
      lockLeft: false,
    });
    expect(gate.skip).toStartWith("git pull --ff-only timed out (");
  }, 30_000);

  test("F13 fix round 2 batch 1: a fast-forward over the file limit is never started: the checkout stays clean and the skip names the pull by hand, which works", async () => {
    const { up, main } = await withRemote();
    for (let i = 0; i <= FF_MAX.files; i++) write(up, `bulk/p${i}.md`, `# ${i}\n`);
    await g(up, "add", ".");
    await g(up, "commit", "-qm", "bulk");
    await g(up, "push", "-q", "origin", "main");
    const before = await g(main, "rev-parse", "HEAD");
    const gate = await runGate(main, [], git, { roots: [] });
    expect(gate.skip).toBe(
      `git pull --ff-only not tried (the fast-forward to origin/main touches ${FF_MAX.files + 1} files, over ${FF_MAX.files}, too big to finish inside the wiki write lock's 10 s stale window); pull ${main} by hand: git -C ${main} pull --ff-only origin main`,
    );
    expect({ head: await g(main, "rev-parse", "HEAD"), status: await status(main) }).toEqual({ head: before, status: [] });
    expect(gate.fixPath).toStartWith("fix in a worktree:");
    await g(main, "pull", "-q", "--ff-only", "origin", "main");
    expect(existsSync(path.join(main, `bulk/p${FF_MAX.files}.md`))).toBe(true);
  }, 60_000);

  test("F13 fix round 2 batch 1: the byte limit too, from the blob sizes", async () => {
    const { up, main } = await withRemote();
    write(up, "big.bin", "x".repeat(4096));
    await g(up, "add", ".");
    await g(up, "commit", "-qm", "big");
    await g(up, "push", "-q", "origin", "main");
    const gate = await runGate(main, [], git, { roots: [], ffMax: { files: 100, bytes: 4095 } });
    expect(gate.skip).toStartWith("git pull --ff-only not tried (the fast-forward to origin/main writes 1 MB, over 1 MB, too big");
    expect(await status(main)).toEqual([]);
    const fits = await runGate(main, [], git, { roots: [], ffMax: { files: 100, bytes: 4096 } });
    expect(fits.note).toBe("pulled 1 commit(s) from origin/main");
  }, 30_000);

  /** Run a printed recovery command the way a user pastes it: through a shell. */
  async function sh(cmd: string) {
    const p = Bun.spawn(["sh", "-c", cmd], { stdout: "pipe", stderr: "pipe", detached: true });
    const [code, err] = await Promise.all([p.exited, new Response(p.stderr).text()]);
    if (code !== 0) throw new Error(`${cmd}: ${err}`);
  }
  /** The commands the stopped-merge skip prints, between «Undo them with: » and «; then pull». */
  const undoSteps = (skip: string) => (/Undo them with: (.*); then pull it by hand: /.exec(skip)?.[1] ?? "").split("; ").filter(Boolean);
  const nulList = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").split("\0").filter(Boolean) : null);
  const readOrNull = (f: string) => (existsSync(f) ? readFileSync(f, "utf8") : null);

  /** Upstream adds new/a.md, new/b.md, new/c.md, changes plans/a.md and deletes repos/b.md; the merge runs `script`, then stalls. */
  async function stalledWriter(script: string, prepare: (main: string) => void | Promise<void> = () => {}, lock?: (root: string) => Promise<any>) {
    const { up, main } = await withRemote();
    write(up, "plans/a.md", "# A\nnew\n");
    write(up, "new/a.md", "# A full\n");
    write(up, "new/b.md", "# B with a longer body\n");
    write(up, "new/c.md", "# C\n");
    rmSync(path.join(up, "repos/b.md"));
    await g(up, "add", "-A");
    await g(up, "commit", "-qm", "upstream");
    await g(up, "push", "-q", "origin", "main");
    await prepare(main);
    const fake = path.join(tmp(), "writing-git");
    writeFileSync(fake, `#!/bin/sh\nmkdir -p new\n${script}\nexec sleep 30\n`);
    chmodSync(fake, 0o755);
    const writer = gitRunner(fake);
    const before = await g(main, "rev-parse", "HEAD");
    const verbs: string[] = [];
    const gate = await runGate(main, [], (args, cwd, ms) => (args.includes("merge") ? (verbs.push("merge"), writer(args, cwd, ms)) : git(args, cwd, ms)), { roots: [], lock });
    return { up, main, gate, before, merged: verbs.includes("merge") };
  }

  test("F13 class check C: a stopped merge deletes and restores nothing; it lists exactly what it wrote, and the printed commands give back a clean, pullable checkout", async () => {
    const { main, gate, before } = await stalledWriter(`printf '# A full\\n' > new/a.md\nprintf '# B wi' > new/b.md\nprintf '# A\\nnew\\n' > plans/a.md\nrm repos/b.md`, (main) => {
      // The user's own untracked files: an empty one and one whose bytes start a target blob (round 2's take-back deleted both shapes).
      write(main, "notes/empty.md", "");
      write(main, "notes/prefix.md", "# A");
    });
    const lists = { u: path.join(main, ".git/muninn-stopped-ff-untracked"), m: path.join(main, ".git/muninn-stopped-ff-modified") };
    expect(gate.skip).toMatch(/^git pull --ff-only timed out \(the fast-forward to origin\/main did not finish in \d+\.\d s, kept inside the wiki write lock's 10 s stale window\); git was stopped part-way, and nothing was deleted or restored: /);
    expect(gate.skip).toEndWith(
      `it had added 2 untracked file(s) (listed in ${lists.u}) and changed 2 tracked file(s) (listed in ${lists.m}). Undo them with: cd ${main} && xargs -0 rm -f -- < ${lists.u}; git -C ${main} --literal-pathspecs restore --source=HEAD --worktree --pathspec-from-file=${lists.m} --pathspec-file-nul; then pull it by hand: git -C ${main} pull --ff-only origin main`,
    );
    expect({ u: nulList(lists.u), m: nulList(lists.m) }).toEqual({ u: ["new/a.md", "new/b.md"], m: ["plans/a.md", "repos/b.md"] });
    // Nothing touched: the merge's bytes and the user's files are as the stop left them.
    expect({
      head: await g(main, "rev-parse", "HEAD"),
      b: readFileSync(path.join(main, "new/b.md"), "utf8"),
      empty: readFileSync(path.join(main, "notes/empty.md"), "utf8"),
      prefix: readFileSync(path.join(main, "notes/prefix.md"), "utf8"),
    }).toEqual({ head: before, b: "# B wi", empty: "", prefix: "# A" });
    for (const step of undoSteps(gate.skip!)) await sh(step);
    expect(await status(main)).toEqual(["?? notes/empty.md", "?? notes/prefix.md"]);
    await g(main, "pull", "-q", "--ff-only", "origin", "main");
    expect(readFileSync(path.join(main, "new/c.md"), "utf8")).toBe("# C\n");
  }, 30_000);

  test("F13 class check C: the printed commands handle paths with spaces, quotes, glob characters and non-ASCII", async () => {
    const { up, main } = await withRemote();
    const odd = ["d ir/å b.md", "it's.md", "*x.md", "-dash.md"];
    write(up, "plans/a.md", "# A\nnew\n");
    for (const p of odd) write(up, p, `# ${p}\n`);
    await g(up, "add", "-A");
    await g(up, "commit", "-qm", "odd");
    await g(up, "push", "-q", "origin", "main");
    const fake = path.join(tmp(), "odd-git");
    writeFileSync(fake, `#!/bin/sh\nmkdir -p 'd ir'\nfor f in 'd ir/å b.md' "it's.md" '*x.md' '-dash.md'; do printf x > "./$f"; done\nprintf '# A\\nnew\\n' > plans/a.md\nexec sleep 30\n`);
    chmodSync(fake, 0o755);
    const writer = gitRunner(fake);
    write(main, "keep me.md", "");
    const gate = await runGate(main, [], (args, cwd, ms) => (args.includes("merge") ? writer(args, cwd, ms) : git(args, cwd, ms)), { roots: [] });
    expect(nulList(path.join(main, ".git/muninn-stopped-ff-untracked"))!.sort()).toEqual([...odd].sort());
    for (const step of undoSteps(gate.skip!)) await sh(step);
    expect(await status(main)).toEqual(['?? "keep me.md"']);
    await g(main, "pull", "-q", "--ff-only", "origin", "main");
  }, 30_000);

  test("F13 class check C: a writer that moved HEAD after the stop: nothing listed, nothing deleted", async () => {
    let calls = 0;
    const gapWriter = async (root: string) => {
      if (calls++ === 1) {
        // Another session fast-forwards and commits while the gate is between its two lock holds.
        await g(root, "merge", "-q", "--ff-only", "origin/main");
        write(root, "theirs.md", "theirs\n");
        await g(root, "add", "theirs.md");
        await g(root, "commit", "-qm", "theirs");
      }
      return takeWikiWriteLock(root, { op: "stale-handoff-ff" });
    };
    const { main, gate } = await stalledWriter(":", () => {}, gapWriter);
    expect(gate.skip).toMatch(/git was stopped part-way, and HEAD moved to [0-9a-f]{12} since \(another writer\), so nothing is listed: run `git status` in /);
    expect({ status: await status(main), a: existsSync(path.join(main, "new/a.md")) }).toEqual({ status: [], a: true });
  }, 30_000);

  test("F13 class-check defect 1: user files where the fast-forward writes stop it before git runs; nothing of the user's is deleted or reverted", async () => {
    // A merge stopped before git's own «would be overwritten» check (a short budget after lock waits): round 2's
    // take-back read the empty file and the prefix file as merge-written and deleted them.
    const { main, gate, merged } = await stalledWriter(`exec sleep 30`, (main) => {
      write(main, "new/b.md", "# B");
      write(main, "new/c.md", "");
      write(main, "plans/a.md", "# A\nmine\n");
    });
    expect({
      merged,
      b: readOrNull(path.join(main, "new/b.md")),
      c: readOrNull(path.join(main, "new/c.md")),
      a: readOrNull(path.join(main, "plans/a.md")),
    }).toEqual({ merged: false, b: "# B", c: "", a: "# A\nmine\n" });
    expect(gate.skip).toBe(
      `git pull --ff-only not tried (git would refuse: new/b.md, new/c.md, plans/a.md hold uncommitted edits or files of your own where the fast-forward to origin/main writes); commit, move or remove them, then pull ${main} by hand: git -C ${main} pull --ff-only origin main`,
    );
  }, 30_000);

  test("F13 class-check defect 2: the merge runs to the measured sha, so a ref that moves after the measure cannot bypass FF_MAX", async () => {
    const { up, main } = await withRemote();
    write(up, "plans/a.md", "# A\nnew\n");
    await g(up, "commit", "-qam", "small");
    await g(up, "push", "-q", "origin", "main");
    const small = await g(up, "rev-parse", "HEAD");
    let moved = false;
    const moving: Git = async (args, cwd, ms) => {
      // The locked section's HEAD read: meanwhile a sync loop's unlocked fetch moved the ref to a big commit.
      if (args.join(" ") === "rev-parse HEAD" && !moved) {
        moved = true;
        for (let i = 0; i < 50; i++) write(up, `bulk/p${i}.md`, `# ${i}\n`);
        await g(up, "add", "-A");
        await g(up, "commit", "-qm", "big");
        await g(up, "push", "-q", "origin", "main");
        await g(main, "fetch", "-q", "origin");
      }
      return git(args, cwd, ms);
    };
    const gate = await runGate(main, [], moving, { roots: [], ffMax: { files: 10, bytes: 1e12 } });
    expect({ moved, head: await g(main, "rev-parse", "HEAD"), bulk: existsSync(path.join(main, "bulk")), note: gate.note }).toEqual({
      moved: true,
      head: small,
      bulk: false,
      note: "pulled 1 commit(s) from origin/main",
    });
  }, 30_000);

  test("F13 class-check defect 3: a writer that fast-forwards in the gap after the stop: no tracked file of the new HEAD is deleted", async () => {
    let calls = 0;
    const gapWriter = async (root: string) => {
      if (calls++ === 1) await g(root, "merge", "-q", "--ff-only", "origin/main");
      return takeWikiWriteLock(root, { op: "stale-handoff-ff" });
    };
    const { up, main, gate } = await stalledWriter(":", () => {}, gapWriter);
    expect({ head: await g(main, "rev-parse", "HEAD"), status: await status(main), a: existsSync(path.join(main, "new/a.md")), note: gate.note, skip: gate.skip }).toEqual({
      head: await g(up, "rev-parse", "HEAD"),
      status: [],
      a: true,
      note: "pulled 1 commit(s) from origin/main",
      skip: undefined,
    });
  }, 30_000);

  test("F13 class-check defect 4: a checkout ahead with a big local commit pulls nothing and is never «too big»", async () => {
    const { main } = await withRemote();
    for (let i = 0; i < 20; i++) write(main, `local/p${i}.md`, `# ${i}\n`);
    await g(main, "add", "-A");
    await g(main, "commit", "-qm", "local, unpushed");
    const verbs: string[] = [];
    const gate = await runGate(main, [], (args, cwd, ms) => (verbs.push(args[0]!), git(args, cwd, ms)), { roots: [], ffMax: { files: 5, bytes: 1e12 } });
    expect({ note: gate.note, skip: gate.skip, merged: verbs.includes("merge") }).toEqual({ note: "ahead of origin/main, nothing to pull", skip: undefined, merged: false });
  }, 30_000);

  test("F13 class check A: up to date runs no merge and takes no lock; an unborn HEAD could not be measured", async () => {
    const { main } = await withRemote();
    const { t, lock } = timedLock();
    const verbs: string[] = [];
    const gate = await runGate(main, [], (args, cwd, ms) => (verbs.push(args[0]!), git(args, cwd, ms)), { roots: [], lock });
    expect({ note: gate.note, skip: gate.skip, merged: verbs.includes("merge"), locks: t.calls }).toEqual({ note: "up to date with origin/main", skip: undefined, merged: false, locks: 0 });
    const { bare } = await withRemote();
    const unborn = tmp();
    await g(unborn, "init", "-q", "-b", "main");
    await g(unborn, "config", "init.defaultBranch", "main");
    await g(unborn, "remote", "add", "origin", bare);
    expect((await runGate(unborn, [], git, { roots: [] })).skip).toBe(
      `git pull --ff-only not tried (could not measure the fast-forward to origin/main: exit 1); pull ${unborn} by hand: git -C ${unborn} pull --ff-only origin main`,
    );
  }, 30_000);

  test("F13 class check B: a status that cannot finish in the section runs no merge: a skip, the checkout as it is", async () => {
    const { up, main } = await withRemote();
    write(up, "plans/a.md", "# A\nnew\n");
    await g(up, "commit", "-qam", "upstream");
    await g(up, "push", "-q", "origin", "main");
    const verbs: string[] = [];
    const slow: Git = (args, cwd, ms) => {
      verbs.push(args[0]!);
      return args.includes("status") && args.includes("--no-renames") ? Promise.resolve({ code: -1, stdout: "", stderr: "", timedOut: true }) : git(args, cwd, ms);
    };
    const gate = await runGate(main, [], slow, { roots: [] });
    expect(gate.skip).toMatch(
      new RegExp(`^git pull --ff-only not tried \\(could not check the checkout in time for files the fast-forward to origin/main would overwrite: git status did not finish in \\d+\\.\\d s\\); pull ${main.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} by hand: `),
    );
    expect({ merged: verbs.includes("merge"), status: await status(main) }).toEqual({ merged: false, status: [] });
  }, 30_000);

  test("F13 class check B: an untracked or ignored file at an added path, a file where a folder is needed, a dirty changed or deleted path: no merge, each named", async () => {
    const { up, main } = await withRemote();
    write(up, "plans/a.md", "# A\nnew\n");
    rmSync(path.join(up, "repos/b.md"));
    write(up, "new/a.md", "# A\n");
    write(up, "ign/x.log", "x\n");
    write(up, "free/f.md", "f\n");
    write(up, "solid/s.md", "s\n");
    await g(up, "add", "-A", "-f");
    await g(up, "commit", "-qm", "upstream");
    await g(up, "push", "-q", "origin", "main");
    write(main, ".git/info/exclude", "*.log\n");
    write(main, "new/a.md", "mine\n");
    write(main, "ign/x.log", "mine\n");
    write(main, "solid", "a file where a folder goes\n");
    write(main, "plans/a.md", "# A\nmine\n");
    write(main, "repos/b.md", "# B\nmine\n");
    const verbs: string[] = [];
    const gate = await runGate(main, [], (args, cwd, ms) => (verbs.push(args[0]!), git(args, cwd, ms)), { roots: [] });
    expect({ merged: verbs.includes("merge"), skip: gate.skip }).toEqual({
      merged: false,
      skip: `git pull --ff-only not tried (git would refuse: ign/x.log, new/a.md, plans/a.md, repos/b.md, solid/s.md hold uncommitted edits or files of your own where the fast-forward to origin/main writes); commit, move or remove them, then pull ${main} by hand: git -C ${main} pull --ff-only origin main`,
    });
    // A staged-only change on a changed path is dirty too.
    const { up: up2, main: main2 } = await withRemote();
    write(up2, "plans/a.md", "# A\nnew\n");
    await g(up2, "commit", "-qam", "upstream");
    await g(up2, "push", "-q", "origin", "main");
    write(main2, "plans/a.md", "# A\nstaged\n");
    await g(main2, "add", "plans/a.md");
    write(main2, "plans/a.md", "# A\n");
    expect((await runGate(main2, [], git, { roots: [] })).skip).toStartWith("git pull --ff-only not tried (git would refuse: plans/a.md holds");
  }, 30_000);

  test("F13 fix round 2 batch 1: a commit between the measure and the lock runs no merge: a note, the checkout as it is", async () => {
    const { up, main } = await withRemote();
    write(up, "plans/a.md", "# A\nnew\n");
    await g(up, "commit", "-qam", "upstream");
    await g(up, "push", "-q", "origin", "main");
    const verbs: string[] = [];
    const moving: Git = async (args, cwd, ms) => {
      verbs.push(args.find((a) => ["merge", "diff-tree"].includes(a)) ?? "");
      // The locked section's own HEAD read: someone committed just before it.
      if (args.join(" ") === "rev-parse HEAD" && verbs.includes("diff-tree") && !verbs.includes("moved")) {
        verbs.push("moved");
        await g(main, "commit", "-q", "--allow-empty", "-m", "a session's commit");
      }
      return git(args, cwd, ms);
    };
    const gate = await runGate(main, [], moving, { roots: [] });
    expect({ note: gate.note, merged: verbs.includes("merge") }).toEqual({
      note: "fetched origin/main, but HEAD moved while the fast-forward was measured; the main checkout is as last pulled",
      merged: false,
    });
  }, 30_000);

  test("F13 class check C, real git: a real fast-forward stopped part-way leaves its files and lists them; the user's stay; the printed commands give back a pullable checkout", async () => {
    const { bare, up, main } = await withRemote();
    // The test removes its trees itself rather than leave them to the preload's 5 s cleanup hook.
    try {
      // A tracked file the checkout changes and one it deletes, each put back from HEAD by the printed restore.
      write(up, "aaa/x.md", "# X\nold\n");
      write(up, "aab.md", "# AAB\n");
      await g(up, "add", "-A");
      await g(up, "commit", "-qm", "early files");
      await g(up, "push", "-q", "origin", "main");
      await g(main, "pull", "-q", "--ff-only", "origin", "main");
      const N = 200;
      const STOP_AT = 20;
      write(up, "aaa/x.md", "# X\nnew\n");
      rmSync(path.join(up, "aab.md"));
      for (let i = 0; i < 10; i++) write(up, `bulk/b${i}.md`, `# ${i}\n`);
      for (let i = 0; i < N; i++) write(up, `new/sub/p${i}.md`, `# ${i}\n`);
      await g(up, "add", "-A");
      await g(up, "commit", "-qm", "bulk");
      await g(up, "push", "-q", "origin", "main");
      // The user's own untracked files: an empty one in a folder the fast-forward writes into, one whose bytes start a target blob.
      write(main, "bulk/mine.md", "");
      write(main, "notes/mine.md", "# 1");
      // The stop is keyed to a file count, not a time: new/sub/** checks out through a smudge filter set in the main
      // checkout only, whose STOP_AT-th call hangs, so git stalls after the same files on any machine until the merge's
      // bound kills its process group, the filter included. Only that one call hangs: the final pull passes through.
      const count = path.join(path.dirname(main), "smudge-count");
      const smudge = path.join(path.dirname(main), "smudge.sh");
      writeFileSync(count, "");
      writeFileSync(smudge, `#!/bin/sh\nprintf x >> '${count}'\n[ "$(wc -c < '${count}')" -eq ${STOP_AT} ] && exec sleep 60\nexec cat\n`);
      chmodSync(smudge, 0o755);
      await g(main, "config", "filter.slow.smudge", `'${smudge}'`);
      write(main, ".git/info/attributes", "new/sub/** filter=slow\n");
      // Parallel checkout (`checkout.workers` other than 1, e.g. in a global config) writes the unfiltered files last,
      // after the hang; a local setting beats a global one, so the count holds whatever the machine's git config says.
      await g(main, "config", "checkout.workers", "1");
      const before = await g(main, "rev-parse", "HEAD");
      // No lock wait: the merge gets the whole section, so a slow or loaded machine still reaches the hang long before
      // its bound, and the hang (60 s) outlasts the section, so row C re-takes the locks.
      const { t, lock } = timedLock();
      const gate = await runGate(main, [], git, { lock, roots: [] });
      const u = nulList(path.join(main, ".git/muninn-stopped-ff-untracked")) ?? [];
      const m = nulList(path.join(main, ".git/muninn-stopped-ff-modified")) ?? [];
      expect({
        skip: gate.skip?.slice(0, 61),
        nothingUndone: gate.skip?.includes("git was stopped part-way, and nothing was deleted or restored: it had added ") ? true : gate.skip,
        wrote: u.length,
        locks: t.calls,
      }).toEqual({ skip: "git pull --ff-only timed out (the fast-forward to origin/main", nothingUndone: true, wrote: 10 + STOP_AT - 1, locks: 2 });
      // Only the fast-forward's own paths are listed, and every one of them is on disk as the stop left it.
      expect({
        foreign: u.filter((p) => !/^(new\/sub\/p\d+|bulk\/b\d)\.md$/.test(p)),
        missing: u.filter((p) => !existsSync(path.join(main, p))),
        m: m.filter((p) => !["aaa/x.md", "aab.md"].includes(p)),
        head: await g(main, "rev-parse", "HEAD"),
        mine: [readFileSync(path.join(main, "bulk/mine.md"), "utf8"), readFileSync(path.join(main, "notes/mine.md"), "utf8")],
      }).toEqual({ foreign: [], missing: [], m: [], head: before, mine: ["", "# 1"] });
      for (const step of undoSteps(gate.skip!)) await sh(step);
      expect({ status: await status(main), x: readFileSync(path.join(main, "aaa/x.md"), "utf8"), aab: existsSync(path.join(main, "aab.md")) }).toEqual({
        status: ["?? bulk/mine.md", "?? notes/mine.md"],
        x: "# X\nold\n",
        aab: true,
      });
      await g(main, "pull", "-q", "--ff-only", "origin", "main");
      expect(existsSync(path.join(main, `new/sub/p${N - 1}.md`))).toBe(true);
    } finally {
      for (const dir of [up, path.dirname(bare), path.dirname(main)]) rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  test("F13 fix round 1 batch 2: lock waits that use up the locked section run no merge: a note, the checkout as last pulled", async () => {
    const { up, main } = await withRemote();
    write(up, "plans/a.md", "# A\nnew\n");
    await g(up, "commit", "-qam", "upstream");
    await g(up, "push", "-q", "origin", "main");
    const before = await g(main, "rev-parse", "HEAD");
    const verbs: string[] = [];
    const watched: Git = (args, cwd, ms) => (verbs.push(args.find((a) => ["fetch", "merge"].includes(a)) ?? ""), git(args, cwd, ms));
    const gate = await runGate(main, [], watched, { lock: async () => (await Bun.sleep(7_000), { ok: true, lock: null }) });
    expect(gate.note).toBe("fetched origin/main, but taking the wiki write locks left no time to fast-forward inside their stale window; the main checkout is as last pulled");
    expect({ skip: gate.skip, merged: verbs.includes("merge"), head: await g(main, "rev-parse", "HEAD") }).toEqual({ skip: undefined, merged: false, head: before });
  }, 20_000);

  test("F13: a lock still held past its wait leaves the checkout as last pulled, a note and no skip", async () => {
    const { up, main } = await withRemote();
    write(up, "plans/a.md", "# A\nnew\n");
    await g(up, "commit", "-qam", "upstream");
    await g(up, "push", "-q", "origin", "main");
    const before = await g(main, "rev-parse", "HEAD");
    const gate = await runGate(main, [], git, { lock: async () => ({ ok: false, reason: "held by pid 1" }) });
    expect(gate.note).toBe("fetched origin/main, but the wiki write lock is held (held by pid 1); the main checkout is as last pulled");
    expect(gate.skip).toBeUndefined();
    expect(await g(main, "rev-parse", "HEAD")).toBe(before);
  });

  test("F13 fix round 1: a registered wiki root inside the checkout (jarvis's data/wiki) is locked too; the fast-forward waits for it", async () => {
    const { up, main } = await withRemote();
    write(up, "plans/a.md", "# A\nnew\n");
    await g(up, "commit", "-qam", "upstream");
    await g(up, "push", "-q", "origin", "main");
    const sub = path.join(main, "data/wiki");
    mkdirSync(sub, { recursive: true });
    const held = await takeWikiWriteLock(sub, { op: "test-page-write" });
    if (!held.ok || !held.lock) throw new Error("the test could not take the lock");
    const events: string[] = [];
    let released = false;
    const watched: Git = async (args, cwd, ms) => {
      const verb = args.find((a) => ["fetch", "merge", "pull"].includes(a));
      if (verb) events.push(`${verb} start, lock ${released ? "free" : "held"}`);
      const r = await git(args, cwd, ms);
      if (verb === "fetch") setTimeout(() => ((released = true), held.lock!.release()), 300);
      return r;
    };
    const gate = await runGate(main, [], watched, { roots: [sub, path.join(tmp(), "elsewhere")] });
    expect(events).toEqual(["fetch start, lock held", "merge start, lock free"]);
    expect(gate.note).toBe("pulled 1 commit(s) from origin/main");
    expect([existsSync(path.join(main, ".wiki-write.lock")), existsSync(path.join(sub, ".wiki-write.lock"))]).toEqual([false, false]);
  });

  test("F13 fix round 1: lockRootsFor takes the checkout and the registered roots inside it, in one sorted order", () => {
    const main = tmp();
    mkdirSync(path.join(main, "data/wiki"), { recursive: true });
    mkdirSync(path.join(main, "b"), { recursive: true });
    const outside = tmp();
    expect(lockRootsFor(main, [path.join(main, "data/wiki"), outside, path.join(main, "b"), main + "-sibling", path.join(main, "data/wiki")])).toEqual([
      main,
      path.join(main, "b"),
      path.join(main, "data/wiki"),
    ]);
  });

  test("F13 fix round 1: a SIGINT while the fast-forward holds the lock leaves no .wiki-write.lock behind", async () => {
    const main = tmp();
    const child = path.join(tmp(), "gate-child.ts");
    writeFileSync(
      child,
      `import { runGate } from ${JSON.stringify(path.resolve(import.meta.dir, "wiki-stale-handoff.ts"))};
const main = process.argv[2];
const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
await runGate(main, [], async (args) => {
  const a = args.join(" ");
  if (a === "rev-parse --show-toplevel") return ok(main);
  if (a === "symbolic-ref --short -q HEAD") return ok("main");
  if (a === "remote") return ok("origin");
  if (a.startsWith("symbolic-ref --short -q refs/remotes/origin/HEAD")) return ok("origin/main");
  if (a === "rev-parse HEAD" || a === "rev-parse --verify -q HEAD") return ok("abc");
  if (a.startsWith("rev-parse --verify -q refs/remotes/")) return ok("def");
  // HEAD abc is behind the target def: a fast-forward.
  if (args[0] === "merge-base") return args[2] === "def" ? { code: 1, stdout: "", stderr: "" } : ok();
  if (args.includes("--git-path")) return ok(main + "/.git/index");
  if (args.includes("merge")) {
    console.log("READY");
    return new Promise((r) => setTimeout(() => r(ok()), 60_000));
  }
  return ok();
}, { roots: [] });
`,
    );
    const proc = Bun.spawn([process.execPath, "--no-env-file", child, main], { cwd: path.dirname(child), stdout: "pipe", stderr: "pipe", detached: true });
    const reader = proc.stdout.getReader();
    let out = "";
    while (!out.includes("READY")) {
      const { value, done } = await reader.read();
      if (done) break;
      out += new TextDecoder().decode(value);
    }
    expect(out).toContain("READY");
    expect(existsSync(path.join(main, ".wiki-write.lock"))).toBe(true);
    proc.kill("SIGINT");
    const code = await proc.exited;
    expect({ code, lock: existsSync(path.join(main, ".wiki-write.lock")) }).toEqual({ code: 130, lock: false });
  });

  test("F13 class check A: a diverged checkout runs no merge and skips, with the worktree fix path", async () => {
    const { up, main } = await withRemote();
    write(up, "plans/a.md", "# A\nup\n");
    await g(up, "commit", "-qam", "up");
    await g(up, "push", "-q", "origin", "main");
    write(main, "plans/a.md", "# A\nlocal\n");
    await g(main, "commit", "-qam", "local");
    const verbs: string[] = [];
    const gate = await runGate(main, [], (args, cwd, ms) => (verbs.push(args[0]!), git(args, cwd, ms)));
    expect({ skip: gate.skip, merged: verbs.includes("merge") }).toEqual({
      skip: `git pull --ff-only not tried (HEAD and origin/main have diverged, so there is no fast-forward); reconcile ${main} with origin/main by hand`,
      merged: false,
    });
    expect(gate.fixPath).toBe(`fix in a worktree: git -C ${main} worktree add <dir> origin/main; commit there, git push origin HEAD:main. Check skips until ${main} pulls cleanly`);
  });

  test("a worktree page: carried when the bytes match, NOT carried otherwise, with the by-hand fix path when there is no remote", async () => {
    const main = await repo();
    await g(main, "branch", "fix");
    const wt = path.join(tmp(), "wt");
    await g(main, "worktree", "add", "-q", wt, "fix");
    const carried = await runGate(main, [await page(path.join(wt, "plans/a.md"))], git);
    expect(carried.pages[0]!.state).toBe("carried");
    expect(carried.skip).toBeUndefined();
    write(wt, "plans/a.md", "# A\nfixed in the worktree\n");
    await g(wt, "commit", "-qam", "fix"); // batch 2: an uncommitted worktree edit is «uncommitted», not «NOT carried»
    const not = await runGate(main, [await page(path.join(wt, "plans/a.md"))], git);
    expect(not.pages[0]!.state).toBe("not-carried");
    expect(not.skip).toBe("the main checkout lacks your text of plans/a.md");
    expect(not.fixPath).toBe(`worktree ${realpathSync(wt)} (branch fix): plans/a.md not carried; ${byHand(main, false)}`);
  });

  test("fix round 1: the pull never autostashes or rebases, whatever the repo's config says", async () => {
    for (const cfg of [["merge.autoStash", "true"], ["pull.rebase", "true"], ["rebase.autoStash", "true"]] as const) {
      const { up, main } = await withRemote();
      write(up, "plans/a.md", "# A\nupstream\n");
      await g(up, "commit", "-qam", "upstream");
      await g(up, "push", "-q", "origin", "main");
      await g(main, "config", "merge.autoStash", "true");
      await g(main, "config", "rebase.autoStash", "true");
      await g(main, "config", cfg[0], cfg[1]);
      // Another session's uncommitted edit on the page the pull would change.
      write(main, "plans/a.md", "# A\nanother session's edit\n");
      const gate = await runGate(main, [], git);
      expect(readFileSync(path.join(main, "plans/a.md"), "utf8")).toBe("# A\nanother session's edit\n");
      expect(await g(main, "stash", "list")).toBe("");
      expect(gate.skip).toStartWith("git pull --ff-only not tried (git would refuse: plans/a.md holds");
    }
    // The merge itself still carries the flags that beat merge.autoStash.
    const { up, main } = await withRemote();
    write(up, "plans/a.md", "# A\nupstream\n");
    await g(up, "commit", "-qam", "upstream");
    await g(up, "push", "-q", "origin", "main");
    const merges: string[][] = [];
    await runGate(main, [], (args, cwd, ms) => (args.includes("merge") && merges.push(args), git(args, cwd, ms)), { roots: [] });
    expect(merges).toEqual([["-c", "merge.autoStash=false", "merge", "--ff-only", "--no-autostash", "--quiet", await g(up, "rev-parse", "HEAD")]]);
  });
});

/** Whether `pid` is gone within `ms`. */
async function diesWithin(pid: number, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(50)) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
  }
  return false;
}
/** A test's own cleanup: no stub process outlives it. */
const reap = (...pids: number[]) => {
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
};
async function waitFor(file: string, ms: number): Promise<void> {
  for (const end = Date.now() + ms; !existsSync(file); await Bun.sleep(20)) if (Date.now() > end) throw new Error(`no ${file} in ${ms} ms`);
}

describe("gitRunner: bounded, no shell, no prompt", () => {

  test("a call past its bound is killed and says so", async () => {
    const t0 = Date.now();
    const r = await gitRunner("sleep")(["5"], tmpdir(), 100);
    expect(r.timedOut).toBe(true);
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

  test("fix round 1: a stalled remote whose helper's child holds the pipes still returns within the bound, the whole group killed", async () => {
    // A fake `stall::` remote helper: a child that keeps git's stderr (our pipe) open, then it waits too.
    // Fix round 2 batch 2: the child ignores SIGTERM, so only the SIGKILL after it ends the child; git may not start the helper
    // inside a short bound on a loaded machine, so the bound doubles until it has.
    const bin = tmp();
    const pidFile = path.join(bin, "child.pid");
    writeFileSync(path.join(bin, "git-remote-stall"), `#!/bin/sh\n(trap '' TERM; exec sleep 30) &\necho $! > ${pidFile}.tmp && mv ${pidFile}.tmp ${pidFile}\nsleep 30\n`);
    chmodSync(path.join(bin, "git-remote-stall"), 0o755);
    const main = await repo();
    const stallGit = gitRunner("git", { ...process.env, PATH: `${bin}:${process.env.PATH}` });
    for (let bound = 1_000; !existsSync(pidFile); bound *= 2) {
      if (bound > 8_000) throw new Error("git never started the stub helper");
      const t0 = Date.now();
      const r = await stallGit(["fetch", "stall::x"], main, bound);
      expect(r.timedOut).toBe(true);
      expect(Date.now() - t0).toBeLessThan(bound + 3_000);
    }
    const child = Number(readFileSync(pidFile, "utf8"));
    try {
      expect(await diesWithin(child, 2_000)).toBe(true);
    } finally {
      reap(child);
    }
  }, 40_000);

  test("fix round 1: a grandchild that leaves the group and keeps the pipe open does not hold the call past the bound", async () => {
    const bin = tmp();
    writeFileSync(path.join(bin, "git-remote-stall"), `#!/bin/sh\nperl -MPOSIX -e 'POSIX::setsid(); sleep 5' &\nsleep 30\n`);
    chmodSync(path.join(bin, "git-remote-stall"), 0o755);
    const main = await repo();
    const t0 = Date.now();
    const r = await gitRunner("git", { ...process.env, PATH: `${bin}:${process.env.PATH}` })(["fetch", "stall::x"], main, 500);
    expect(r.timedOut).toBe(true);
    expect(Date.now() - t0).toBeLessThan(3_000);
  }, 15_000);

  test("fix round 2 batch 2: a timed-out call that holds index.lock leaves no lock behind", async () => {
    // git removes its lock files on SIGTERM, not on SIGKILL: a pre-commit hook that sleeps holds index.lock past the bound.
    const main = await repo();
    const hookPid = path.join(main, "hook.pid");
    // The hook's own SIGTERM cleanup takes 0.3 s, as git's lock removal takes its time: the SIGKILL must wait for it.
    const cleaned = path.join(main, "hook.cleaned");
    writeFileSync(path.join(main, ".git/hooks/pre-commit"), `#!/bin/sh\n(trap '' TERM; exec sleep 30) </dev/null >/dev/null 2>&1 &\necho "$$ $!" > ${hookPid}\ntrap 'sleep 0.3; touch ${cleaned}; exit 1' TERM\nsleep 30\n`);
    chmodSync(path.join(main, ".git/hooks/pre-commit"), 0o755);
    write(main, "plans/a.md", "# A, edited\n");
    const r = await git(["commit", "-a", "-q", "-m", "x"], main, 700);
    // The hook, and a child of it that ignores SIGTERM and closed its pipes, so the call returns before the SIGKILL is due.
    const pids = existsSync(hookPid) ? readFileSync(hookPid, "utf8").trim().split(" ").map(Number) : [];
    try {
      expect(r.timedOut).toBe(true);
      expect(pids.length).toBe(2);
      expect(existsSync(path.join(main, ".git/index.lock"))).toBe(false);
      for (const pid of pids) expect([pid, await diesWithin(pid, 3_000)]).toEqual([pid, true]);
      expect(existsSync(cleaned)).toBe(true);
    } finally {
      reap(...pids);
    }
  }, 15_000);

  test("fix round 2 batch 2: SIGINT, SIGTERM, SIGHUP or an exit while a call stalls kills the call's whole group", async () => {
    // The helper's child ignores SIGTERM: only the SIGKILL that follows ends it.
    const bin = tmp();
    const helperPid = path.join(bin, "helper.pid");
    const childPid = path.join(bin, "child.pid");
    writeFileSync(path.join(bin, "git-remote-stall"), `#!/bin/sh\necho $$ > ${helperPid}\n(trap '' TERM; exec sleep 30) &\necho $! > ${childPid}.tmp && mv ${childPid}.tmp ${childPid}\nsleep 30\n`);
    chmodSync(path.join(bin, "git-remote-stall"), 0o755);
    const driver = path.join(bin, "driver.ts");
    writeFileSync(
      driver,
      `import { existsSync } from "node:fs";
import { gitRunner } from ${JSON.stringify(path.join(import.meta.dir, "wiki-stale-handoff.ts"))};
const [mode, main, bin] = process.argv.slice(2);
const call = gitRunner("git", { ...process.env, PATH: bin + ":" + process.env.PATH })(["fetch", "stall::x"], main, 60_000);
if (mode === "exit") {
  while (!existsSync(${JSON.stringify(childPid)})) await Bun.sleep(20);
  process.exit(0);
}
await call;
`,
    );
    const main = await repo();
    for (const [mode, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129], ["exit", 0]] as const) {
      rmSync(childPid, { force: true });
      rmSync(helperPid, { force: true });
      const proc = Bun.spawn([process.execPath, "--no-env-file", driver, mode, main, bin], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
      let pids: number[] = [];
      try {
        await waitFor(childPid, 15_000);
        pids = [Number(readFileSync(helperPid, "utf8")), Number(readFileSync(childPid, "utf8"))];
        if (mode !== "exit") proc.kill(mode);
        const exited = await Promise.race([proc.exited, Bun.sleep(5_000).then(() => "hung")]);
        expect([mode, exited]).toEqual([mode, code]);
        for (const pid of pids) expect([mode, pid, await diesWithin(pid, 2_000)]).toEqual([mode, pid, true]);
      } finally {
        proc.kill("SIGKILL");
        reap(...pids);
      }
    }
  }, 90_000);

  test("fix round 1: an inherited GIT_DIR, GIT_WORK_TREE or GIT_INDEX_FILE never aims a call at another repo", async () => {
    const other = await repo();
    await g(other, "commit", "-q", "--allow-empty", "-m", "the other repo");
    const main = await repo();
    const leaked = { GIT_DIR: path.join(other, ".git"), GIT_WORK_TREE: other, GIT_INDEX_FILE: path.join(other, ".git/index"), GIT_COMMON_DIR: path.join(other, ".git"), GIT_OBJECT_DIRECTORY: path.join(other, ".git/objects"), GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(other, ".git/objects"), GIT_NAMESPACE: "x", GIT_PREFIX: "repos/" };
    const r = await gitRunner("git", { ...process.env, ...leaked })(["log", "-1", "--format=%s"], main);
    expect(r.stdout.trim()).toBe("init");
    const env = (await gitRunner("env", { ...process.env, ...leaked })([], tmpdir())).stdout;
    for (const k of Object.keys(leaked)) expect(env).not.toContain(`\n${k}=`);
    expect(existsSync(path.join(main, ".git"))).toBe(true);
  });
});

// A stub muninn: page reports by relPath, Check streams, sends recorded.
type Linking = { relPath: string; verdict?: { verdict: string; reason?: string } };
type Page = { hits?: { line: number; target: string; text: string; confirmation?: unknown }[]; toCheck?: Linking[]; readonly?: string | false };
function muninn(
  pages: Record<string, Page>,
  opts: {
    verdicts?: Record<string, { relPath: string; verdict: string; edit?: { old: string; new: string } | null }[]>;
    failGet?: string[];
    failCheck?: string[];
    hangGet?: string[];
    /** The work memo's pages for any `--session`; `failSession` makes that ask unreachable. */
    session?: string[];
    failSession?: boolean;
    /** Pages answered with a body the shape guard refuses: a page error, «unexpected answer». */
    badGet?: string[];
  } = {},
) {
  const asked: string[] = [];
  const checked: string[] = [];
  const sent: string[] = [];
  const fetchJson: FetchJson = async (url, signal) => {
    const q = new URL(url).searchParams;
    if (q.get("session")) {
      if (opts.failSession) throw new Error("connection refused");
      return { status: 200, body: { wiki: "w", readonly: false, session: { found: (opts.session ?? []).length > 0, pages: opts.session ?? [] } } };
    }
    const rel = q.get("page") ?? "";
    asked.push(rel);
    if (opts.badGet?.includes(rel)) return { status: 200, body: { wiki: "w" } };
    if (opts.failGet?.includes(rel)) throw new Error("connection refused");
    // A muninn that never answers this page: the run's deadline aborts it.
    if (opts.hangGet?.includes(rel)) return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    const p = pages[rel];
    if (!p) return { status: 404, body: { error: `no page ${rel}`, readonly: false } };
    const toCheck = p.toCheck ?? [];
    return {
      status: 200,
      body: {
        wiki: "w",
        readonly: p.readonly ?? false,
        page: { relPath: rel, title: rel },
        lastChangeMs: Date.parse("2026-10-28T00:00:00Z"),
        hits: (p.hits ?? []).map((h) => ({ said: ["proposed"], now: "shipped", confirmation: "unconfirmed", ...h })),
        buckets: toCheck.length
          ? { counts: { toCheck: toCheck.length }, linking: toCheck.map((l) => ({ ...l, title: l.relPath, bucket: "toCheck", passages: [{ line: 3, text: "t", claim: "date" }] })) }
          : null,
      },
    };
  };
  const postSse: PostSse = async (_url, body) => {
    const page = String(body.page);
    checked.push(page);
    if (opts.failCheck?.includes(page)) throw new Error("connection refused");
    const vs = opts.verdicts?.[page] ?? [];
    return {
      status: 200,
      events: (async function* () {
        yield { event: "start", data: { toCheck: vs.length, cached: 0, toCall: vs.length, left: 0 } };
        for (const v of vs) yield { event: "verdict", data: { reason: "r", cached: false, edit: null, ...v } };
        yield { event: "done", data: { calls: vs.length, verdicts: vs.length, errors: 0 } };
      })(),
    };
  };
  const postJson: PostJson = async (_url, body) => {
    sent.push(String(body.linking));
    return { status: 200, body: { ok: true, outcome: "sent", groupKey: "g", pages: [body.linking] } };
  };
  return { asked, checked, sent, deps: { fetchJson, postSse, postJson, env: {} } };
}

describe("runHandoff: two calls", () => {
  test("first call: gate, report, and only the session's own lines to fix; second call lists none of them once fixed and sends the rest", async () => {
    const main = await repo();
    const pages = ["--pages", path.join(main, "plans/a.md"), path.join(main, "repos/b.md")];
    const first = muninn({
      "plans/a.md": { hits: [{ line: 7, target: "plans/x.mdx", text: "- [[plans/x]] in-flight" }, { line: 9, target: "plans/y.mdx", text: "fine", confirmation: { verdict: "true" } }], toCheck: [{ relPath: "repos/b.md" }, { relPath: "repos/other.md" }] },
      "repos/b.md": {},
    });
    const out1 = await runHandoff(["--handoff", ...pages], { ...first.deps, git });
    const fix = out1.slice(out1.indexOf("fix by hand (your own pages; every other page goes through --check's sends):") + 1);
    expect(fix).toEqual([
      "  plans/a.md L7 after [[plans/x.mdx]]: - [[plans/x]] in-flight",
      "  repos/b.md L3 — to check after plans/a.md: read it against the change",
      "then: commit (and push) those fixes by the fix path, then run the same command with --check",
    ]);
    expect(out1.at(0)).toBe(`== ${path.basename(main)} (${main})`);
    expect(first.checked).toEqual([]);

    // The session fixed both; repos/other.md is stale with a drafted edit.
    const second = muninn(
      { "plans/a.md": { toCheck: [{ relPath: "repos/other.md" }] }, "repos/b.md": {} },
      { verdicts: { "plans/a.md": [{ relPath: "repos/other.md", verdict: "stale", edit: { old: "o", new: "n" } }] } },
    );
    const out2 = await runHandoff(["--handoff", "--check", ...pages], { ...second.deps, git });
    expect(second.sent).toEqual(["repos/other.md"]);
    expect(out2.at(-1)).toBe(`Stale: ${path.basename(main)} — 1 fixes sent to the Gardener`);
    expect(out2.join("\n")).not.toContain("plans/a.md — plans/a.md"); // reports read, not printed
  });

  test("defect 2: a muninn that fails mid-run keeps every verdict and send before it", async () => {
    const main = await repo();
    write(main, "plans/c.md", "# C\n");
    await g(main, "add", ".");
    await g(main, "commit", "-qm", "c");
    const m = muninn(
      { "plans/a.md": { toCheck: [{ relPath: "repos/x.md" }] }, "repos/b.md": { toCheck: [{ relPath: "repos/y.md" }] } },
      { failGet: ["plans/c.md"], failCheck: ["repos/b.md"], verdicts: { "plans/a.md": [{ relPath: "repos/x.md", verdict: "stale", edit: { old: "o", new: "n" } }] } },
    );
    const out = await runHandoff(["--handoff", "--check", "--pages", ...["plans/a.md", "repos/b.md", "plans/c.md"].map((r) => path.join(main, r))], { ...m.deps, git });
    expect(m.sent).toEqual(["repos/x.md"]);
    expect(out.at(-1)).toBe(
      `Stale: ${path.basename(main)} — 1 fixes sent to the Gardener; to check: plans/c.md (not reported: muninn not reachable), repos/y.md (connection refused)`,
    );
  });
});

describe("fix round 1 batch 2: a worktree page is carried only when its committed text is the main checkout's clean copy", () => {
  async function wtSetup() {
    const main = await repo();
    await g(main, "branch", "fix");
    const wt = path.join(tmp(), "wt");
    await g(main, "worktree", "add", "-q", wt, "fix");
    return { main, wt };
  }

  test("uncommitted edits in the worktree are uncommitted, even when the main copy has the same uncommitted bytes", async () => {
    const { main, wt } = await wtSetup();
    write(wt, "plans/a.md", "# A\nsame edit\n");
    write(main, "plans/a.md", "# A\nsame edit\n");
    const gate = await runGate(main, [await page(path.join(wt, "plans/a.md"))], git);
    expect(gate.pages[0]!.state).toBe("uncommitted");
    expect(gate.lines).toContain(`gate: uncommitted plans/a.md (worktree ${realpathSync(wt)}) — commit your own edits to it path-scoped before --check, never hunks you did not make`);
    expect(gate.skip).toBe("uncommitted edits on plans/a.md");
  });

  test("the main copy holding the worktree's text as an uncommitted edit is not carried", async () => {
    const { main, wt } = await wtSetup();
    write(wt, "plans/a.md", "# A\nfixed\n");
    await g(wt, "commit", "-qam", "fix");
    write(main, "plans/a.md", "# A\nfixed\n");
    const gate = await runGate(main, [await page(path.join(wt, "plans/a.md"))], git);
    expect(gate.pages[0]!.state).toBe("main-uncommitted");
    expect(gate.lines).toContain(`gate: NOT carried plans/a.md (worktree ${realpathSync(wt)}) — the main copy has uncommitted edits, which Check would read instead of your commit`);
    expect(gate.skip).toBe("uncommitted edits on the main copy of plans/a.md");
  });

  test("committed in the worktree and merged into a clean main: carried", async () => {
    const { main, wt } = await wtSetup();
    write(wt, "plans/a.md", "# A\nfixed\n");
    await g(wt, "commit", "-qam", "fix");
    await g(main, "merge", "-q", "--ff-only", "fix");
    const gate = await runGate(main, [await page(path.join(wt, "plans/a.md"))], git);
    expect(gate.pages[0]!.state).toBe("carried");
    expect(gate.skip).toBeUndefined();
  });
});

// Rebuild (Rune, 29.10): the fix path is text only — no git command the session could paste.
const RUNNABLE = /\bgit\s+(-C\s+\S+\s+)?(push|merge|cherry-pick|commit|pull|rebase|reset|stash|checkout)\b/;
const FORBIDDEN = /\brebase\b|\bstash\b|\breset\b|--force|commit or settle/;
const byHand = (main: string, remote = true) =>
  `carry your commits into ${main} by hand (merge or cherry-pick), commit only your own edits${remote ? `, push main to origin — first check that the unpushed commits in ${main} are yours to push —` : ""}, then rerun --handoff`;
const pushOnly = (main: string) => `push main from ${main} to origin (check its unpushed commits are yours first), then rerun --handoff`;
const dirtyNote = (main: string) => `${main} holds uncommitted edits: leave any you did not make`;
const count = (s: string, part: string) => s.split(part).length - 1;
async function identity(dir: string) {
  await g(dir, "config", "user.name", "T");
  await g(dir, "config", "user.email", "t@example.com");
}

describe("class check: the fix path names worktrees and paths as they are", () => {
  /** A clone with a worktree on `fix` from origin/main; the worktree's page committed there. */
  async function remoteWt(opts: { mainName?: string; wtName?: string } = {}) {
    const { main: m0, bare } = await withRemote();
    let main = m0;
    if (opts.mainName) {
      main = path.join(path.dirname(m0), opts.mainName);
      await g(path.dirname(m0), "clone", "-q", bare, main);
      await identity(main);
    }
    const wt = path.join(tmp(), opts.wtName ?? "wt");
    await g(main, "worktree", "add", "-q", "-b", "fix", wt, "origin/main");
    write(wt, "plans/a.md", "# A\nfixed in the worktree\n");
    await g(wt, "commit", "-qm", "worktree fix", "--", "plans/a.md");
    return { main, wt: realpathSync(wt), bare };
  }

  test("worktree branch already pushed as -u origin fix: named by its branch, and fix and origin/fix are not touched", async () => {
    const { main, wt } = await remoteWt();
    await g(wt, "push", "-q", "-u", "origin", "fix");
    const refs = await g(main, "for-each-ref", "--format=%(refname) %(objectname)");
    const gate = await runGate(main, [await page(path.join(wt, "plans/a.md"))], git);
    expect(gate.fixPath).toBe(`worktree ${wt} (branch fix): plans/a.md not carried; ${byHand(main)}`);
    expect(await g(main, "for-each-ref", "--format=%(refname) %(objectname)")).toBe(refs);
    expect(await g(wt, "status", "-sb")).toBe("## fix...origin/fix");
  });
});

// Fix round 1 batch 4: the run flow when the reports stop early or a Check fails.
describe("fix round 1 batch 4: Check after a stopped report stage, and the run's bound", () => {
  async function commitPages(main: string, rels: string[]) {
    for (const r of rels) write(main, r, `# ${r}\n`);
    await g(main, "add", ".");
    await g(main, "commit", "-qm", "pages");
  }

  test("the reports stop at their deadline: no Check on an unreported page, none on a costed one, the cached one still runs", async () => {
    const main = await repo();
    const rels = ["p1.md", "p2.md", "p3.md"];
    await commitPages(main, rels);
    // p1 needs model calls, p2's To-check verdict is cached, p3's report never comes back.
    const m = muninn(
      { "p1.md": { toCheck: [{ relPath: "o1.md" }] }, "p2.md": { toCheck: [{ relPath: "o2.md", verdict: { verdict: "true" } }] }, "p3.md": { toCheck: [{ relPath: "o3.md" }] } },
      { hangGet: ["p3.md"], verdicts: { "p2.md": [{ relPath: "o2.md", verdict: "true" }], "p1.md": [{ relPath: "o1.md", verdict: "stale" }] } },
    );
    const out = await runHandoff(["--handoff", "--check", "--pages", ...rels.map((r) => path.join(main, r))], { ...m.deps, git, deadlineMs: 1000, now: () => 0 });
    expect(m.checked).toEqual(["p2.md"]);
    expect(out.find((l) => l.startsWith("Check: "))).toBe("Check: 1 page(s) spend model calls — the reports stopped (muninn did not answer in 1 s), so only the 1 cached one(s) run, 1 cached only; bound ≤ 0 model calls, ≤ 6 min for the whole run (the gate took 0 s)");
    expect(out.at(-1)).toBe(
      `Stale: ${path.basename(main)} — to check: p3.md (not reported: muninn did not answer in 1 s), o1.md (Check skipped: muninn did not answer in 1 s)`,
    );
  });

  test("a Check that could run past the run's printed bound is not started", async () => {
    const main = await repo();
    let off = 0;
    const m = muninn({ "plans/a.md": { toCheck: [{ relPath: "repos/z.md" }] } });
    // The report stage took 10 min of the clock: more than the reports' share of the bound.
    const fetchJson: FetchJson = async (url, signal) => {
      off = 10 * 60_000;
      return m.deps.fetchJson(url, signal);
    };
    const out = await runHandoff(["--handoff", "--check", "--pages", path.join(main, "plans/a.md")], { ...m.deps, fetchJson, git, now: () => off });
    expect(m.checked).toEqual([]);
    expect(out).toContain("wiki-stale: check plans/a.md not started — it could run past the 6-min bound");
    expect(out.at(-1)).toBe(`Stale: ${path.basename(main)} — to check: repos/z.md (Check skipped: past the 6-min bound)`);
  });

  test("the same run inside its bound starts the Check", async () => {
    const main = await repo();
    const m = muninn({ "plans/a.md": { toCheck: [{ relPath: "repos/z.md" }] } }, { verdicts: { "plans/a.md": [{ relPath: "repos/z.md", verdict: "true" }] } });
    // The gate took 55 s of the clock: measured, it does not eat the Check's share of the bound.
    let reads = 0;
    const out = await runHandoff(["--handoff", "--check", "--pages", path.join(main, "plans/a.md")], { ...m.deps, git, now: () => (reads++ ? 55_000 : 0) });
    expect(out.find((l) => l.startsWith("Check: "))).toEndWith("≤ 7 min for the whole run (the gate took 55 s)");
    expect(m.checked).toEqual(["plans/a.md"]);
    expect(out.at(-1)).toBe(`Stale: ${path.basename(main)} — nothing stale on the changed pages`);
  });
});

describe("fix round 2 batch 3: index flags and ignore rules cannot hide a page's working bytes from the gate", () => {
  test("skip-worktree and assume-unchanged on an edited main copy: uncommitted, Check skips", async () => {
    for (const flag of ["--skip-worktree", "--assume-unchanged"]) {
      const main = await repo();
      await g(main, "update-index", flag, "plans/a.md");
      write(main, "plans/a.md", "# A\nhidden edit\n");
      expect(await g(main, "status", "--porcelain")).toBe("");
      const gate = await runGate(main, [await page(path.join(main, "plans/a.md"))], git);
      expect([flag, gate.pages[0]!.state, gate.skip]).toEqual([flag, "uncommitted", "uncommitted edits on plans/a.md"]);
    }
  });

  test("a flagged main copy behind a worktree's commit: not carried", async () => {
    const main = await repo();
    await g(main, "branch", "fix");
    const wt = path.join(tmp(), "wt");
    await g(main, "worktree", "add", "-q", wt, "fix");
    write(wt, "plans/a.md", "# A\nfixed\n");
    await g(wt, "commit", "-qam", "fix");
    await g(main, "merge", "-q", "--ff-only", "fix");
    await g(main, "update-index", "--skip-worktree", "plans/a.md");
    write(main, "plans/a.md", "# A\nsomeone else's hidden edit\n");
    const gate = await runGate(main, [await page(path.join(wt, "plans/a.md"))], git);
    expect(gate.pages[0]!.state).toBe("main-uncommitted");
    expect(gate.skip).toBe("uncommitted edits on the main copy of plans/a.md");
  });

  test("a gitignored page was never committed: uncommitted, Check skips", async () => {
    const main = await repo();
    write(main, ".gitignore", "plans/ign.md\n");
    await g(main, "add", ".gitignore");
    await g(main, "commit", "-qm", "ignore");
    write(main, "plans/ign.md", "# Ignored\n");
    expect(await g(main, "status", "--porcelain")).toBe("");
    const gate = await runGate(main, [await page(path.join(main, "plans/ign.md"))], git);
    expect([gate.pages[0]!.state, gate.skip]).toEqual(["uncommitted", "uncommitted edits on plans/ign.md"]);
  });

  test("a deletion hidden by skip-worktree is uncommitted; a hidden edit in the worktree is uncommitted too", async () => {
    const main = await repo();
    await g(main, "update-index", "--skip-worktree", "plans/a.md");
    rmSync(path.join(main, "plans/a.md"));
    expect(await g(main, "status", "--porcelain")).toBe("");
    expect((await runGate(main, [await page(path.join(main, "plans/a.md"))], git)).pages[0]!.state).toBe("deleted-uncommitted");
    const m2 = await repo();
    await g(m2, "branch", "fix");
    const wt = path.join(tmp(), "wt");
    await g(m2, "worktree", "add", "-q", wt, "fix");
    await g(wt, "update-index", "--assume-unchanged", "plans/a.md");
    write(wt, "plans/a.md", "# A\nthe session's unsaved fix\n");
    expect((await runGate(m2, [await page(path.join(wt, "plans/a.md"))], git)).pages[0]!.state).toBe("uncommitted");
  });
});

describe("fix round 2 batch 3: the run's bound starts after the gate and uses the injected deadlines", () => {
  test("verifier's scenario: the pull times out, a report hits its deadline, the cached Check still runs and sends", async () => {
    const { main } = await withRemote();
    let off = 0;
    // The runner returns a timed-out pull by its bound plus its 1.5 s of graces.
    const slowPull: Git = (args, cwd, ms) => {
      if (!args.includes("fetch")) return git(args, cwd, ms);
      off += 31_500;
      return Promise.resolve({ code: -1, stdout: "", stderr: "", timedOut: true });
    };
    const m = muninn(
      { "plans/a.md": { toCheck: [{ relPath: "repos/z.md", verdict: { verdict: "stale" } }] }, "repos/b.md": { toCheck: [{ relPath: "repos/y.md" }] } },
      { hangGet: ["repos/b.md"], verdicts: { "plans/a.md": [{ relPath: "repos/z.md", verdict: "stale", edit: { old: "o", new: "n" } }] } },
    );
    const fetchJson: FetchJson = async (url, signal) => {
      signal?.addEventListener("abort", () => (off += 1_000));
      return m.deps.fetchJson(url, signal);
    };
    const out = await runHandoff(["--handoff", "--check", "--pages", path.join(main, "plans/a.md"), path.join(main, "repos/b.md")], { ...m.deps, fetchJson, git: slowPull, deadlineMs: 1000, now: () => off });
    expect(out).toContain("gate: offline — could not reach origin (no answer in 30 s); the main checkout is as last pulled");
    expect(out.filter((l) => l.includes("not started"))).toEqual([]);
    expect(m.checked).toEqual(["plans/a.md"]);
    expect(m.sent).toEqual(["repos/z.md"]);
    expect(out.find((l) => l.startsWith("Check: "))).toBe(
      "Check: 0 page(s) spend model calls — the reports stopped (muninn did not answer in 1 s), so only the 1 cached one(s) run, 1 cached only; bound ≤ 0 model calls, ≤ 7 min for the whole run (the gate took 32 s)",
    );
  });

  test("the guard budgets the Check and the sends from the injected deadlines: the edge starts, one ms past it does not", async () => {
    const lines: (string | undefined)[] = [];
    for (const [late, runs] of [[3_000, true], [3_001, false]] as const) {
      const main = await repo();
      let off = 0;
      const m = muninn({ "plans/a.md": { toCheck: [{ relPath: "repos/z.md" }] } }, { verdicts: { "plans/a.md": [{ relPath: "repos/z.md", verdict: "true" }] } });
      // The report stage reads `late` ms on the clock: bound = 1 s reports + 2 s margin + 60 s Check + 60 s sends.
      const fetchJson: FetchJson = async (url, signal) => {
        off = late;
        return m.deps.fetchJson(url, signal);
      };
      const out = await runHandoff(["--handoff", "--check", "--pages", path.join(main, "plans/a.md")], {
        ...m.deps, fetchJson, git, now: () => off, deadlineMs: 1000, checkDeadlineMs: 60_000, sendDeadlineMs: 60_000,
      });
      expect([late, m.checked]).toEqual([late, runs ? ["plans/a.md"] : []]);
      if (!runs) expect(out).toContain("wiki-stale: check plans/a.md not started — it could run past the 3-min bound");
      lines.push(out.find((l) => l.startsWith("Check: ")));
    }
    expect(lines).toEqual(Array(2).fill("Check: 1 page(s) spend model calls, 0 cached only; bound ≤ 10 model calls, ≤ 3 min for the whole run (the gate took 0 s)"));
  });
});
