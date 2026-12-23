/**
 * Route-shape tests for the repo-sync endpoints. The state machine itself is
 * covered against real git in `src/sync/run.test.ts`; this file pins the HTTP
 * contract — the never-5xx rule, the `?repo=` selector, the "not configured
 * on this instance" answer, and the `unsynced` list that keeps an uncovered
 * wiki on the card when that answer would otherwise hide it.
 */

import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { Hono } from "hono";
import { rm, mkdir, writeFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { registerSyncRoutes } from "./sync-routes.ts";
import { __resetSyncReposForTest } from "../../sync/config.ts";
import { __resetSyncStateForTest } from "../../sync/run.ts";
import { SYNC_QUIET_MS } from "../../sync/decide.ts";
import { __resetForTest } from "../../wiki/commit.ts";
import { __resetWikiWriteQueueForTest } from "../../wiki/queue.ts";
import type { Config } from "../../config.ts";
import { activityLog } from "../../observability/activity-log.ts";
import type { WikiRegistryEntry } from "../../wiki/registry.ts";
import { testTempDir } from "../../test/temp-dir.ts";

const CONFIG = { knowledgeApiUrl: "http://127.0.0.1:1" } as Config;

async function git(cwd: string, args: string[]): Promise<void> {
  const p = Bun.spawn(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe" });
  await p.exited;
}

/** The coverage check reads an injected registry, never this machine's bots. */
function app(wikis: WikiRegistryEntry[] = [], coverageDeadlineMs?: number): Hono {
  const a = new Hono();
  registerSyncRoutes(a, CONFIG, { wikis: () => wikis, ...(coverageDeadlineMs ? { coverageDeadlineMs } : {}) });
  return a;
}

const SAVED_SYNC = process.env.SYNC_REPOS;

describe("sync routes", () => {
  let base: string;

  beforeEach(async () => {
    __resetForTest();
    __resetWikiWriteQueueForTest();
    __resetSyncStateForTest();
    __resetSyncReposForTest();
    base = await testTempDir(path.join(tmpdir(), "sync-routes-"));
  });
  afterEach(async () => {
    if (SAVED_SYNC === undefined) delete process.env.SYNC_REPOS;
    else process.env.SYNC_REPOS = SAVED_SYNC;
    __resetSyncReposForTest();
    __resetSyncStateForTest();
    await rm(base, { recursive: true, force: true });
  });

  /** A plain-mode repo with a real bare remote — enough for the route contract. */
  async function fixture(): Promise<string> {
    const bare = path.join(base, "remote.git");
    await git(base, ["init", "--bare", "-b", "main", bare]);
    const repo = path.join(base, "repo");
    await mkdir(repo, { recursive: true });
    await git(repo, ["init", "-b", "main"]);
    await git(repo, ["config", "user.email", "a@b.c"]);
    await git(repo, ["config", "user.name", "A"]);
    await writeFile(path.join(repo, "README.md"), "root\n");
    await git(repo, ["add", "-A"]);
    await git(repo, ["commit", "-q", "-m", "init"]);
    await git(repo, ["remote", "add", "origin", bare]);
    await git(repo, ["push", "-q", "-u", "origin", "main"]);
    return repo;
  }

  test("an unconfigured instance answers configured:false, never an error page", async () => {
    delete process.env.SYNC_REPOS;
    const status = await app().request("/api/sync/status");
    expect(status.status).toBe(200);
    const body = await status.json();
    expect(body).toEqual({ repos: [], warnings: [], errors: [], configured: false, unsynced: [] });

    const run = await app().request("/api/sync/run", { method: "POST" });
    expect(run.status).toBe(200);
    expect((await run.json()).configured).toBe(false);
  });

  test("unconfigured, a registered wiki falling behind its upstream is named in both answers", async () => {
    delete process.env.SYNC_REPOS;
    const repo = await fixture();
    // Origin moves from another clone; the checkout fetches but never integrates.
    const other = path.join(base, "other");
    await git(base, ["clone", "-q", path.join(base, "remote.git"), other]);
    await git(other, ["config", "user.email", "b@b.c"]);
    await git(other, ["config", "user.name", "B"]);
    await writeFile(path.join(other, "page.md"), "# Page\n");
    await git(other, ["add", "-A"]);
    await git(other, ["commit", "-q", "-m", "elsewhere"]);
    await git(other, ["push", "-q"]);
    await git(repo, ["fetch", "-q"]);
    const wikis = [{ name: "mimir", root: repo, source: "extra" } as WikiRegistryEntry];

    const status = await app(wikis).request("/api/sync/status");
    expect(status.status).toBe(200);
    const body = await status.json();
    expect(body.configured).toBe(false);
    expect(body.unsynced).toHaveLength(1);
    expect(body.unsynced[0]).toMatchObject({ name: "mimir", upstream: "origin/main", ahead: 0, behind: 1 });

    const run = await app(wikis).request("/api/sync/run", { method: "POST" });
    expect(run.status).toBe(200);
    const ran = await run.json();
    expect(ran.configured).toBe(false);
    expect(ran.error).toContain("not synced: mimir (ahead 0, behind 1)");

    // Covered by an entry, it drops out.
    process.env.SYNC_REPOS = `mimir=${repo}:status-only`;
    __resetSyncReposForTest();
    expect((await (await app(wikis).request("/api/sync/status")).json()).unsynced).toEqual([]);
  });

  test("a tick is an activity row when it did something or a repo's state changed, not every time", async () => {
    const repo = await fixture();
    process.env.SYNC_REPOS = `tide-notes=${repo}:plain`;
    const rows = () => activityLog.getAll().filter((e) => e.text.startsWith("Repo sync: tide-notes")).length;
    const tick = async () => {
      expect((await app().request("/api/sync/run", { method: "POST" })).status).toBe(200);
      return rows();
    };
    expect([await tick(), await tick()]).toEqual([0, 0]);
    const other = path.join(base, "other");
    await git(base, ["clone", "-q", path.join(base, "remote.git"), other]);
    await git(other, ["-c", "user.email=b@b.c", "-c", "user.name=B", "commit", "-q", "--allow-empty", "-m", "elsewhere"]);
    await git(other, ["push", "-q"]);
    expect([await tick(), await tick()]).toEqual([1, 1]); // pulled, then nothing to do
    await git(repo, ["checkout", "-q", "-b", "side"]);
    expect([await tick(), await tick()]).toEqual([2, 2]); // paused, and still paused
    await git(repo, ["checkout", "-q", "main"]);
    expect([await tick(), await tick()]).toEqual([3, 3]); // well again
  }, 30_000);

  test("a tick that commits or pushes is an activity row, also when the push is refused again", async () => {
    const repo = await fixture();
    process.env.WIKI_EXTRA = `tide-wiki=${repo}`;
    process.env.SYNC_REPOS = `tide-wiki=${repo}:wiki`;
    const { __resetWikiRegistryForTest } = await import("../../wiki/registry-memo.ts");
    __resetWikiRegistryForTest();
    const rows = () => activityLog.getAll().filter((e) => e.text.startsWith("Repo sync: tide-wiki")).length;
    const settle = async (name: string) => {
      const page = path.join(repo, name);
      await writeFile(page, `# ${name}\n`);
      const when = new Date(Date.now() - SYNC_QUIET_MS - 60_000);
      await utimes(page, when, when);
    };
    const tick = async () => {
      const body = await (await app().request("/api/sync/run", { method: "POST" })).json();
      return [body.repos[0].state, body.repos[0].committed.length, body.repos[0].pushed, rows()];
    };
    try {
      await settle("one.md");
      expect(await tick()).toEqual(["ok", 1, true, 1]);
      await git(repo, ["commit", "-q", "--allow-empty", "-m", "by hand"]);
      expect(await tick()).toEqual(["ok", 0, true, 2]);
      await writeFile(path.join(base, "remote.git", "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      await settle("two.md");
      expect(await tick()).toEqual(["error", 1, false, 3]);
      await settle("three.md");
      expect(await tick()).toEqual(["error", 1, false, 4]); // still refused, but it committed
    } finally {
      delete process.env.WIKI_EXTRA;
      __resetWikiRegistryForTest();
    }
  }, 30_000);

  test("two syncs at once that change nothing are no activity row", async () => {
    const repo = await fixture();
    process.env.SYNC_REPOS = `tide-pair=${repo}:plain`;
    const a = app();
    const both = await Promise.all([1, 2].map(() => a.request("/api/sync/run", { method: "POST" })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    await a.request("/api/sync/run", { method: "POST" });
    expect(activityLog.getAll().filter((e) => e.text.startsWith("Repo sync: tide-pair"))).toEqual([]);
  }, 30_000);

  test("a git that hangs in an uncovered wiki never parks the card poll or the tick", async () => {
    const repo = await fixture();
    // A `git` first on PATH that hangs for one wiki and runs the real one for
    // everything else: the shape of a root on a stalled volume.
    const hang = path.join(base, "hang");
    await mkdir(hang, { recursive: true });
    const bin = path.join(base, "bin");
    await mkdir(bin, { recursive: true });
    const realGit = Bun.which("git")!;
    await writeFile(
      path.join(bin, "git"),
      `#!/bin/sh\ncase "$*" in *"${hang}"*) exec sleep 6 ;; esac\nexec "${realGit}" "$@"\n`,
      { mode: 0o755 },
    );
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}:${savedPath}`;
    process.env.SYNC_REPOS = `code=${repo}:status-only`;
    try {
      const wikis = [{ name: "stalled", root: hang, source: "extra" } as WikiRegistryEntry];
      // Each answer comes back near the 300 ms deadline, well before the 5 s
      // per-call git timeout would end the hang on its own.
      let started = Date.now();
      const status = await app(wikis, 300).request("/api/sync/status");
      expect(Date.now() - started).toBeLessThan(3_000);
      expect(status.status).toBe(200);
      expect((await status.json()).unsynced).toEqual([]);
      started = Date.now();
      const run = await app(wikis, 300).request("/api/sync/run", { method: "POST" });
      expect(Date.now() - started).toBeLessThan(3_000);
      expect(run.status).toBe(200);
      const ran = await run.json();
      expect(ran.repos.map((r: { name: string }) => r.name)).toEqual(["code"]);
      expect(ran.unsynced).toEqual([]);
    } finally {
      process.env.PATH = savedPath;
    }
  }, 20_000);

  test("hung roots past the deadline do not hide a diverged wiki the check already found", async () => {
    delete process.env.SYNC_REPOS;
    const repo = await fixture();
    await writeFile(path.join(repo, "local.md"), "local\n");
    await git(repo, ["add", "-A"]);
    await git(repo, ["commit", "-q", "-m", "local"]);
    const hang1 = path.join(base, "hang1");
    const hang2 = path.join(base, "hang2");
    await mkdir(hang1, { recursive: true });
    await mkdir(hang2, { recursive: true });
    const bin = path.join(base, "bin");
    await mkdir(bin, { recursive: true });
    const realGit = Bun.which("git")!;
    await writeFile(
      path.join(bin, "git"),
      `#!/bin/sh\ncase "$*" in *"${base}/hang"*) exec sleep 6 ;; esac\nexec "${realGit}" "$@"\n`,
      { mode: 0o755 },
    );
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}:${savedPath}`;
    try {
      // The hung roots come first in the registry, so a sequential check never
      // reaches the diverged one before the deadline.
      const wikis = [
        { name: "h1", root: hang1, source: "extra" },
        { name: "h2", root: hang2, source: "extra" },
        { name: "mimir", root: repo, source: "extra" },
      ] as WikiRegistryEntry[];
      const body = await (await app(wikis, 2_000).request("/api/sync/status")).json();
      expect(body.unsynced.map((u: { name: string }) => u.name)).toEqual(["mimir"]);
      expect(body.unsynced[0]).toMatchObject({ ahead: 1, behind: 0 });
    } finally {
      process.env.PATH = savedPath;
    }
  }, 20_000);

  test("GET /api/sync/status reports each repo without fetching or writing", async () => {
    const repo = await fixture();
    process.env.SYNC_REPOS = `code=${repo}:status-only`;
    // An untracked file — visible in the count, never touched.
    await writeFile(path.join(repo, "scratch.md"), "x\n");

    const res = await app().request("/api/sync/status");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.configured).toBe(true);
    expect(body.repos).toHaveLength(1);
    expect(body.repos[0]).toMatchObject({
      name: "code",
      mode: "status-only",
      branch: "main",
      onDefaultBranch: true,
      ahead: 0,
      behind: 0,
      dirtyCount: 1,
    });
    // No sync has run in this process yet, and the read must not invent one.
    expect(body.repos[0].lastRunMs).toBeNull();
  });

  test("POST /api/sync/run runs every configured repo and records the ledger", async () => {
    const repo = await fixture();
    process.env.SYNC_REPOS = `code=${repo}:status-only`;

    const res = await app().request("/api/sync/run", { method: "POST" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.dryRun).toBe(false);
    expect(body.repos[0].state).toBe("status-only");
    expect(body.repos[0].lastRunMs).toBeGreaterThan(0);

    // The card's later read sees the recorded run.
    const after = await (await app().request("/api/sync/status")).json();
    expect(after.repos[0].lastRunMs).toBeGreaterThan(0);
  });

  test("?repo= scopes the run; an unknown name is a 400 naming the entry", async () => {
    const repo = await fixture();
    process.env.SYNC_REPOS = `code=${repo}:status-only`;

    const ok = await app().request("/api/sync/run?repo=CODE", { method: "POST" });
    expect(ok.status).toBe(200);
    expect((await ok.json()).repos).toHaveLength(1); // case-insensitive

    const bad = await app().request("/api/sync/run?repo=nope", { method: "POST" });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toContain('no SYNC_REPOS entry named "nope"');
  });

  test("?dry-run=1 reports a plan and leaves both the repo and the ledger untouched", async () => {
    const bare = path.join(base, "remote.git");
    await git(base, ["init", "--bare", "-b", "main", bare]);
    const repo = path.join(base, "wikirepo");
    await mkdir(repo, { recursive: true });
    await git(repo, ["init", "-b", "main"]);
    await git(repo, ["config", "user.email", "a@b.c"]);
    await git(repo, ["config", "user.name", "A"]);
    await writeFile(path.join(repo, "seed.md"), "seed\n");
    await git(repo, ["add", "-A"]);
    await git(repo, ["commit", "-q", "-m", "init"]);
    await git(repo, ["remote", "add", "origin", bare]);
    await git(repo, ["push", "-q", "-u", "origin", "main"]);
    const page = path.join(repo, "settled.md");
    await writeFile(page, "# settled\n");
    const when = new Date(Date.now() - SYNC_QUIET_MS - 60_000);
    await utimes(page, when, when);
    // Registered as a wiki via WIKI_EXTRA so `wiki` mode accepts it.
    process.env.WIKI_EXTRA = `fixture=${repo}`;
    process.env.SYNC_REPOS = `fixture=${repo}:wiki`;
    const { __resetWikiRegistryForTest } = await import("../../wiki/registry-memo.ts");
    __resetWikiRegistryForTest();

    try {
      const res = await app().request("/api/sync/run?dry-run=1", { method: "POST" });
      const body = await res.json();
      expect(body.dryRun).toBe(true);
      expect(body.repos[0].committed).toEqual(["settled.md"]);
      expect(body.repos[0].actions.join(" ")).toContain("would commit");
      // Nothing was written, and no ledger entry was recorded by a dry run.
      expect(body.repos[0].lastRunMs).toBeNull();
      const status = await (await app().request("/api/sync/status")).json();
      expect(status.repos[0].dirtyCount).toBe(1);
      expect(status.repos[0].lastRunMs).toBeNull();
    } finally {
      delete process.env.WIKI_EXTRA;
      __resetWikiRegistryForTest();
    }
  });

  test("every truthy spelling of ?dry-run is a dry run, and a wrong value is a 400", async () => {
    // `=== "1"` meant `?dry-run=true` and a bare `?dry-run` RAN FOR REAL — a
    // silent, irreversible misread of the one flag whose whole job is "change
    // nothing". Ambiguity here must fail loudly, never fall through to the
    // destructive branch.
    const repo = await fixture();
    process.env.SYNC_REPOS = `code=${repo}:status-only`;

    for (const q of ["?dry-run=1", "?dry-run=true", "?dry-run=TRUE", "?dry-run", "?dryRun=true"]) {
      const res = await app().request(`/api/sync/run${q}`, { method: "POST" });
      expect(res.status).toBe(200);
      expect((await res.json()).dryRun).toBe(true);
    }

    const real = await app().request("/api/sync/run", { method: "POST" });
    expect((await real.json()).dryRun).toBe(false);

    for (const q of ["?dry-run=0", "?dry-run=yes", "?dry-run=please"]) {
      const bad = await app().request(`/api/sync/run${q}`, { method: "POST" });
      expect(bad.status).toBe(400);
      expect((await bad.json()).error).toContain("dry-run");
    }
  });

  test("a POST landing on an in-flight sync answers 409, like every other single-flight route", async () => {
    // 200 for "we did nothing" is the answer that makes a launchd tick and a
    // dashboard click indistinguishable from a real run in the logs.
    const repo = await fixture();
    process.env.SYNC_REPOS = `code=${repo}:status-only`;
    const a = app();
    const first = a.request("/api/sync/run", { method: "POST" });
    const second = a.request("/api/sync/run", { method: "POST" });
    const [r1, r2] = await Promise.all([first, second]);
    const codes = [r1.status, r2.status].sort();
    expect(codes).toEqual([200, 409]);
    const conflict = r1.status === 409 ? r1 : r2;
    const body = await conflict.json();
    expect(body.state).toBe("running");
    // The toast reads `error`; without it the click looks like it did nothing.
    expect(body.error).toBeTruthy();
  });

  test("a repo whose status read throws is an error ROW, not a vanished one", async () => {
    // Dropping the row made a broken repo indistinguishable from an unconfigured
    // one — the card simply stopped showing it.
    const repo = await fixture();
    process.env.SYNC_REPOS = `code=${repo}:status-only`;
    await rm(repo, { recursive: true, force: true });

    const res = await app().request("/api/sync/status");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.repos).toHaveLength(1);
    expect(body.repos[0].name).toBe("code");
    expect(body.repos[0].state).toBe("error");
    expect(body.repos[0].tone).toBe("bad");
  });

  test("a misconfigured entry is dropped and surfaced as a warning, not a failure", async () => {
    process.env.SYNC_REPOS = "broken=/tmp/definitely-not-a-wiki:wiki";
    const res = await app().request("/api/sync/status");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.repos).toEqual([]);
    expect(body.warnings[0]).toContain("needs a REGISTERED wiki root");
  });
});
