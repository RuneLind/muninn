/**
 * The status run's routes, with a stub script as `STATUS_SWEEP_BIN`: a tiny Bun
 * file that prints the copied sweep fixture (`src/wiki/__fixtures__/status-sweep-output.json`,
 * from claude-skills `plan-status-sweep/scripts/fixtures/sweep-output.json`) and
 * exits with a chosen code. No test reaches GitHub.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Config } from "../../config.ts";
import { testTempDir } from "../../test/temp-dir.ts";
import { __setWikiReadonlyForTest } from "../../wiki/readonly.ts";
import type { WikiRegistryEntry } from "../../wiki/registry.ts";
import { __resetStatusSweepRunsForTest, startStatusSweepRun, statusSweepInFlight, type StatusSweepDeps } from "../../wiki/status-sweep/run.ts";
import { fileStatusSweepStore, statusSweepFiles } from "../../wiki/status-sweep/state.ts";
import { registerWikiStatusSweepRoutes, STATUS_SWEEP_RUN_COOLDOWN_MS } from "./wiki-status-sweep.ts";

const FIXTURE = path.resolve(import.meta.dir, "../../wiki/__fixtures__/status-sweep-output.json");
const NOW = 1_800_000_000_000;

afterEach(() => {
  __setWikiReadonlyForTest();
  __resetStatusSweepRunsForTest();
});

const registry: WikiRegistryEntry[] = [
  { name: "mimir", root: "/w/mimir", source: "extra" } as WikiRegistryEntry,
  { name: "kode", root: "/w/kode", source: "extra" } as WikiRegistryEntry,
];

/** A stub sweep: waits for `go` to exist (when given), prints the fixture as a plain
 *  success with muninn unreachable (no failed search, `meta.stale.error`), exits `code`. */
async function stub(dir: string, code: number, go?: string): Promise<string> {
  const bin = path.join(dir, `stub-${code}.ts`);
  await writeFile(
    bin,
    `${go ? `while (!(await Bun.file(${JSON.stringify(go)}).exists())) await Bun.sleep(10);\n` : ""}const f = JSON.parse(await Bun.file(${JSON.stringify(FIXTURE)}).text());
f.meta.facts.searchFailures = {};
f.meta.facts.kept = [];
f.meta.facts.missing = [];
for (const r of f.report) r.failedLookups = [];
f.meta.stale = { error: "muninn not reachable" };
process.stdout.write(JSON.stringify(f));
process.exit(${code});
`,
  );
  return bin;
}

async function setup(opts: { code?: number; gated?: boolean; over?: Partial<StatusSweepDeps> } = {}) {
  const dir = path.resolve(await testTempDir(path.join(tmpdir(), "status-sweep-route-")));
  const go = opts.gated ? path.join(dir, "go") : undefined;
  const bin = await stub(dir, opts.code ?? 0, go);
  let now = NOW;
  const deps: StatusSweepDeps = {
    config: { bin, wikis: ["mimir", "kode"], profile: "default", schedulerEnabled: true, hour: 5, port: 3010, host: undefined, jiraDir: null },
    now: () => now,
    registry: () => registry,
    isReadonly: () => false,
    isReadonlyRoot: () => false,
    binExists: () => true,
    openPlans: async () => ["plans/a.mdx"],
    store: fileStatusSweepStore(path.join(dir, "state")),
    ...opts.over,
  };
  const app = new Hono();
  registerWikiStatusSweepRoutes(app, {} as Config, () => deps);
  const post = (q: string, json = true) =>
    app.request(`/api/wiki/status-sweep/run?${q}`, { method: "POST", headers: json ? { "content-type": "application/json" } : {}, body: json ? "{}" : "" });
  const get = async (q: string) => {
    const res = await app.request(`/api/wiki/status-sweep?${q}`);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const settle = async () => {
    for (let i = 0; i < 500 && statusSweepInFlight(); i++) await Bun.sleep(10);
  };
  return { deps, post, get, settle, go: go ? () => writeFile(go, "") : async () => {}, setNow: (n: number) => (now = n) };
}

describe("GET /api/wiki/status-sweep", () => {
  test("400 without a wiki, 404 for an unknown one", async () => {
    const s = await setup();
    expect((await s.get("")).status).toBe(400);
    expect((await s.get("wiki=nope")).status).toBe(404);
  });

  test("before any run: configured, no off, no state, no result", async () => {
    const s = await setup();
    expect((await s.get("wiki=mimir")).body).toEqual({ wiki: "mimir", configured: true, state: null, result: null });
  });

  test("a state file that is there but damaged: `stateFault` says why, and no path", async () => {
    const dir = path.resolve(await testTempDir(path.join(tmpdir(), "status-sweep-fault-")));
    await writeFile(statusSweepFiles(dir, "mimir").state, "{nope");
    const s = await setup({ over: { store: fileStatusSweepStore(dir) } });
    expect((await s.get("wiki=mimir")).body).toEqual({ wiki: "mimir", configured: true, state: null, stateFault: "the file is not JSON", result: null });
    expect((await s.get("wiki=kode")).body).not.toHaveProperty("stateFault");
  });

  test("unset variables say so", async () => {
    const s = await setup({ over: { config: { bin: null, wikis: [], profile: "default", schedulerEnabled: true, hour: 5, port: 3010, host: undefined, jiraDir: null } } });
    expect((await s.get("wiki=mimir")).body).toMatchObject({ configured: false, off: "STATUS_SWEEP_BIN is not set", state: null, result: null });
  });
});

describe("POST /api/wiki/status-sweep/run", () => {
  test("415 for a non-JSON request", async () => {
    const s = await setup();
    expect((await s.post("wiki=mimir", false)).status).toBe(415);
    expect(statusSweepInFlight()).toBeNull();
  });

  test("403 on a readonly instance, before the wiki is read", async () => {
    const s = await setup();
    __setWikiReadonlyForTest(true);
    const res = await s.post("wiki=nope");
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ readonly: true });
  });

  test("400 without a wiki, 404 for an unknown one", async () => {
    const s = await setup();
    expect((await s.post("")).status).toBe(400);
    expect((await s.post("wiki=nope")).status).toBe(404);
  });

  test("403 {error, readonly: true} for a readonly root", async () => {
    const s = await setup({ over: { isReadonlyRoot: (r) => r === "/w/mimir" } });
    const res = await s.post("wiki=mimir");
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string; readonly: boolean };
    expect(body.readonly).toBe(true);
    expect(body.error).not.toContain("/w/mimir");
    expect(statusSweepInFlight()).toBeNull();
  });

  test("403 when off: variables unset, nais, scheduler off, no script file, an unlisted wiki", async () => {
    const base = (await setup()).deps.config;
    const cases: [Partial<StatusSweepDeps>, string, string][] = [
      [{ config: { ...base, bin: null } }, "mimir", "STATUS_SWEEP_BIN is not set"],
      [{ config: { ...base, wikis: [] } }, "mimir", "STATUS_SWEEP_WIKIS is not set"],
      [{ config: { ...base, profile: "nais" } }, "mimir", "the profile is nais"],
      [{ config: { ...base, schedulerEnabled: false } }, "mimir", "SCHEDULER_ENABLED is off"],
      [{ binExists: () => false }, "mimir", "STATUS_SWEEP_BIN names no file"],
      [{ config: { ...base, wikis: ["kode"] } }, "mimir", "STATUS_SWEEP_WIKIS does not list this wiki"],
    ];
    for (const [over, wiki, error] of cases) {
      const s = await setup({ over });
      const res = await s.post(`wiki=${wiki}`);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error, off: true });
      expect(statusSweepInFlight()).toBeNull();
    }
  });

  test("202 starts a run; a second POST joins it; another wiki gets 409; the GET then shows state and result", async () => {
    const s = await setup({ gated: true });
    const first = await s.post("wiki=mimir");
    expect(first.status).toBe(202);
    expect(await first.json()).toEqual({ joined: false, startedAt: NOW });
    const second = await s.post("wiki=mimir");
    expect(second.status).toBe(202);
    expect(await second.json()).toEqual({ joined: true, startedAt: NOW });
    const other = await s.post("wiki=kode");
    expect(other.status).toBe(409);
    expect(await other.json()).toMatchObject({ running: { wiki: "mimir", startedAt: NOW } });
    const mine = (await s.get("wiki=mimir")).body;
    expect(mine.running).toEqual({ wiki: "mimir", startedAt: NOW });
    expect(mine.busyWith).toBeUndefined();
    // Another wiki's GET does not read as running: it names the wiki it waits for.
    const theirs = (await s.get("wiki=kode")).body;
    expect(theirs.running).toBeUndefined();
    expect(theirs.busyWith).toBe("mimir");
    await s.go();
    await s.settle();
    const { body } = await s.get("wiki=mimir");
    expect(body.state).toMatchObject({ wiki: "mimir", lastSuccessAt: NOW, attempts: [{ startedAt: NOW, outcome: "success", staleError: "muninn not reachable", pages: 1 }] });
    expect((body.result as { version: number }).version).toBe(1);
    expect(body.running).toBeUndefined();
    expect(body.busyWith).toBeUndefined();
    expect((await s.get("wiki=kode")).body.busyWith).toBeUndefined();
  });

  test("exit 1 is kept as partial; the cooldown answers 429 until force=1", async () => {
    const s = await setup({ code: 1 });
    expect((await s.post("wiki=mimir")).status).toBe(202);
    await s.settle();
    const { body } = await s.get("wiki=mimir");
    expect(body.state).toMatchObject({ attempts: [{ outcome: "partial" }] });
    expect(body.result).not.toBeNull();
    s.setNow(NOW + 60_000);
    const cool = await s.post("wiki=mimir");
    expect(cool.status).toBe(429);
    expect(await cool.json()).toMatchObject({ retryAfterMs: STATUS_SWEEP_RUN_COOLDOWN_MS - 60_000 });
    expect((await s.post("wiki=mimir&force=1")).status).toBe(202);
    await s.settle();
  });

  test("exit 2 is a failure: no result is stored", async () => {
    const s = await setup({ code: 2 });
    expect((await s.post("wiki=mimir")).status).toBe(202);
    await s.settle();
    const { body } = await s.get("wiki=mimir");
    expect(body.state).toMatchObject({ attempts: [{ outcome: "failed", error: "the sweep exited 2" }] });
    expect(body.result).toBeNull();
  });

  // Defect 3 (class check): a start in the future (the clock moved back).
  test("a start in the future holds Run now for at most the cooldown, counted from when it is first seen", async () => {
    // The run then waits out the gap from that future end: a sleep that moves the clock.
    let t = NOW;
    const s = await setup({ over: { now: () => t, sleep: async (ms) => void (t += ms) } });
    await s.deps.store.record("mimir", { startedAt: NOW + 60 * 60_000, finishedAt: NOW + 61 * 60_000, outcome: "failed", error: "x", pages: 1 }, undefined);
    const first = await s.post("wiki=mimir");
    expect(first.status).toBe(429);
    expect(((await first.json()) as { retryAfterMs: number }).retryAfterMs).toBe(STATUS_SWEEP_RUN_COOLDOWN_MS);
    t = NOW + STATUS_SWEEP_RUN_COOLDOWN_MS + 60_000;
    expect((await s.post("wiki=mimir")).status).toBe(202);
    await s.settle();
    expect(((await s.get("wiki=mimir")).body.state as { attempts: { outcome: string }[] }).attempts[0]?.outcome).toBe("success");
  });

  test("a run in flight is matched to the wiki case-insensitively", async () => {
    const s = await setup({ gated: true });
    const started = startStatusSweepRun("MIMIR", s.deps);
    expect("flight" in started).toBe(true);
    const mine = (await s.get("wiki=mimir")).body;
    expect(mine.running).toEqual({ wiki: "MIMIR", startedAt: NOW });
    expect(mine.busyWith).toBeUndefined();
    const again = await s.post("wiki=mimir");
    expect(again.status).toBe(202);
    expect(await again.json()).toEqual({ joined: true, startedAt: NOW });
    expect((await s.get("wiki=kode")).body.busyWith).toBe("MIMIR");
    await s.go();
    await s.settle();
  });

  test("another live process's run: the GET names it and a POST answers 409; nothing is killed", async () => {
    const other = Bun.spawn(["sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
    try {
      const s = await setup();
      await s.deps.store.record("kode", { startedAt: NOW - 60_000, outcome: "aborted", pages: 1, pgid: other.pid, owner: { pid: other.pid, boot: "theirs" } }, undefined);
      expect((await s.get("wiki=kode")).body.running).toEqual({ wiki: "kode", startedAt: NOW - 60_000 });
      expect((await s.get("wiki=mimir")).body.busyWith).toBe("kode");
      const res = await s.post("wiki=mimir");
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ running: { wiki: "kode", startedAt: NOW - 60_000 } });
      expect(statusSweepInFlight()).toBeNull();
      expect(other.killed).toBe(false);
      expect(other.exitCode).toBeNull();
    } finally {
      other.kill("SIGKILL");
    }
  });
});
