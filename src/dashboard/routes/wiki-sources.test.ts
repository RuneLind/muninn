/**
 * `GET /api/wiki/sources` and `/overview` (status-loop plan, PR 2) over
 * injected readers: the request checks, each row read from the state its
 * reader returns (the status run's real file store, the facts file's real
 * mtime, the stored sweep's `meta.jiraSnapshot`), the overview's wiki list and
 * its shared list markup, and a reader that throws degrading its own row only.
 * Nothing spawns, and no test calls GitHub.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { mkdir, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Config } from "../../config.ts";
import { testTempDir } from "../../test/temp-dir.ts";
import type { WikiRegistryEntry } from "../../wiki/registry.ts";
import type { SourcesBody } from "../../wiki/sources/entries.ts";
import type { SyncLedgerEntry, SyncState } from "../../sync/decide.ts";
import { __resetStatusSweepRunsForTest, startStatusSweepRun, statusSweepLiveness, type StatusSweepDeps } from "../../wiki/status-sweep/run.ts";
import { fileStatusSweepStore } from "../../wiki/status-sweep/state.ts";
import type { WorkMapRunDeps } from "../../wiki/work-map/run.ts";
import { registerWikiSourcesRoutes, type SourcesDeps } from "./wiki-sources.ts";

const NOW = Date.now();
const H = 3_600_000;

async function setup(over: Partial<SourcesDeps> = {}) {
  const dir = path.resolve(await testTempDir(path.join(tmpdir(), "wiki-sources-route-")));
  const root = path.join(dir, "w");
  await mkdir(root, { recursive: true });
  const registry: WikiRegistryEntry[] = [
    { name: "w", root, source: "extra", collections: ["w-wiki"] } as WikiRegistryEntry,
    { name: "other", root: path.join(dir, "other"), source: "extra" } as WikiRegistryEntry,
  ];
  const store = fileStatusSweepStore(path.join(dir, "state"));
  const sweepDeps = {
    config: { bin: path.join(dir, "sweep.ts"), wikis: ["w"], profile: "default", schedulerEnabled: true, hour: 5, port: 3010, host: undefined, jiraDir: null },
    now: () => NOW,
    registry: () => registry,
    isReadonly: () => false,
    isReadonlyRoot: () => false,
    binExists: () => true,
    openPlans: async () => [],
    store,
  } as StatusSweepDeps;
  const mapText = JSON.stringify({ version: 1, wiki: "w", runAtMs: NOW - 2 * H, model: "m", coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 0, threads: 0, logEntries: 0, logEntriesInWindow: 0, digestChars: 0, metadataFilter: { degraded: false }, warnings: [] }, summary: "", needsYou: [], themes: [], efforts: [], loose: [] });
  const workMapDeps = {
    config: { workMapWikis: [], schedulerEnabled: true, profile: "default" },
    registry: () => registry,
    readText: async (abs: string) => (abs === path.join(root, ".work-map.json") ? mapText : null),
    state: { read: async () => null, record: async () => { throw new Error("no write"); } },
  } as unknown as WorkMapRunDeps;
  const deps: SourcesDeps = {
    now: () => NOW,
    registry: () => registry,
    isReadonly: () => false,
    isReadonlyRoot: () => false,
    workMap: () => workMapDeps,
    sweep: () => sweepDeps,
    triage: async () => ({ off: null, lastRun: { at: NOW - 4 * H, outcome: "ok", reason: "MODEL_OFF", cards: 3 }, nextDueAt: null }),
    listed: () => ["w", "W", "gone", "other"],
    ghDisabled: () => false,
    ghCache: () => ({ lastAnswerAt: NOW - 5 * 60_000, failure: null }),
    mtime: async (abs) => {
      try {
        return (await Bun.file(abs).stat()).mtimeMs;
      } catch {
        return null;
      }
    },
    staleNewestAt: async () => NOW - 26 * H,
    boot: async () => ({ known: true, commit: "0123456789ab", pr: 42, at: NOW - H }),
    bootLine: () => null,
    repoSync: () => ({ repo: null, ledger: null }),
    ...over,
  };
  const app = new Hono();
  registerWikiSourcesRoutes(app, {} as Config, () => deps);
  const get = async (q: string) => {
    const res = await app.request(`/api/wiki/sources${q}`);
    return { status: res.status, body: (await res.json()) as SourcesBody & { error?: string } };
  };
  return { app, get, root, store, dir, sweepDeps };
}

const row = (b: SourcesBody, id: string) => b.entries.find((e) => e.id === id)!;

describe("GET /api/wiki/sources", () => {
  test("the unfinished attempt a killed run leaves in the real store reads amber, never «no run yet»", async () => {
    const { get, store } = await setup();
    // What run.ts records just before its child starts; a process that dies leaves it.
    await store.record("w", { startedAt: NOW - 2 * H, outcome: "aborted", pages: 3 }, undefined);
    expect(row((await get("?wiki=w")).body, "status-sweep")).toMatchObject({ tone: "amber", at: null, note: "a run started 2 h ago and never finished" });
  });

  test("a damaged run record reads as a fault, never as «no run yet»; a missing one still does", async () => {
    const { get, app, dir } = await setup();
    expect(row((await get("?wiki=w")).body, "status-sweep")).toMatchObject({ tone: "off", note: "not recorded: no run yet" });
    await mkdir(path.join(dir, "state"), { recursive: true });
    await writeFile(path.join(dir, "state", "w.state.json"), "{nope");
    const { body } = await get("?wiki=w");
    expect(row(body, "status-sweep")).toMatchObject({ tone: "amber", at: null, note: "the run record could not be read: the file is not JSON; the next run writes it again", refresh: { kind: "run", action: "status-sweep" } });
    expect(body.pill.tone).not.toBe("good");
    const html = ((await (await app.request("/api/wiki/sources/overview")).json()) as { wikis: { html: string }[] }).wikis[0]!.html;
    expect(html).toContain("the run record could not be read: the file is not JSON");
  });

  test("400 without a wiki, 404 for an unknown one", async () => {
    const { get } = await setup();
    expect((await get("")).status).toBe(400);
    expect((await get("?wiki=nope")).status).toBe(404);
  });

  test("each row reads its state: the stored sweep, its Jira snapshot, the facts file, the map file", async () => {
    const { get, root, store } = await setup();
    const result = { version: 1, meta: { jiraSnapshot: "2026-12-01T08:56:00", facts: { prs: 9, keys: 15, error: null } }, report: [] };
    await store.record("w", { startedAt: NOW - 3 * H, finishedAt: NOW - 3 * H + 90_000, outcome: "success", pages: 14 }, JSON.stringify(result));
    await writeFile(path.join(root, ".wiki-facts.json"), "{}");
    const t = (NOW - 3 * H) / 1000;
    await utimes(path.join(root, ".wiki-facts.json"), t, t);
    const { status, body } = await get("?wiki=w");
    expect(status).toBe(200);
    expect(body.wiki).toBe("w");
    expect(body.now).toBe(NOW);
    expect(body.entries).toHaveLength(10);
    expect(row(body, "status-sweep")).toMatchObject({ at: NOW - 3 * H, tone: "good", note: "14 open plans", refresh: { kind: "run", action: "status-sweep" } });
    expect(row(body, "jira")).toMatchObject({ at: Date.parse("2026-12-01T08:56:00"), atLabel: "newest issue change" });
    expect(Math.abs(row(body, "facts").at! - (NOW - 3 * H))).toBeLessThan(1000);
    expect(row(body, "facts").note).toBe("9 PRs and 15 Jira keys in the last run");
    expect(row(body, "work-map")).toMatchObject({ at: NOW - 2 * H, tone: "good" });
    expect(row(body, "work-map").refresh.kind).toBe("text");
    expect(row(body, "github")).toMatchObject({ at: NOW - 5 * 60_000, tone: "good" });
    expect(row(body, "triage")).toMatchObject({ at: NOW - 4 * H, note: "ok (MODEL_OFF): 3 cards" });
    expect(row(body, "stale")).toMatchObject({ at: NOW - 26 * H, tone: "good" });
    expect(row(body, "muninn").note).toBe("runs 01234567 (#42); how far behind origin is read when the card shows its boot line");
    expect(row(body, "index").note).toContain("w-wiki");
    // The Jira snapshot is old: the pill is amber, and the list says why.
    expect(row(body, "jira").tone).toBe(NOW - Date.parse("2026-12-01T08:56:00") > 2 * 24 * H ? "amber" : "good");
  });

  test("a wiki the status run does not list: its rows are off and offer no button", async () => {
    const { get } = await setup();
    const { body } = await get("?wiki=other");
    expect(row(body, "status-sweep")).toMatchObject({ tone: "off", refresh: { kind: "text", text: "off here: STATUS_SWEEP_WIKIS does not list this wiki" } });
    expect(row(body, "jira").tone).toBe("off");
    expect(row(body, "facts")).toMatchObject({ tone: "off", note: "not recorded: this wiki has no facts file" });
    expect(row(body, "github")).toMatchObject({ tone: "off", note: "not set up on this machine: this wiki has no work map" });
    expect(row(body, "work-map").tone).toBe("off");
  });

  test("a reader that throws degrades its own row; a readonly instance turns the Stale check off", async () => {
    const { get } = await setup({
      triage: async () => {
        throw new Error("log unreadable");
      },
      staleNewestAt: async () => {
        throw new Error("db down");
      },
    });
    const { status, body } = await get("?wiki=w");
    expect(status).toBe(200);
    expect(row(body, "triage")).toMatchObject({ tone: "off", note: "not set up on this machine: could not be read: log unreadable" });
    expect(row(body, "stale")).toMatchObject({ tone: "amber", note: "could not be read: db down" });
    expect(body.pill.tone).not.toBe("good");
    const ro = await setup({ isReadonly: () => true });
    expect(row((await ro.get("?wiki=w")).body, "stale").tone).toBe("off");
  });
});

describe("GET /api/wiki/sources/overview", () => {
  test("one body per listed, registered wiki, once each, with the Sync tab's list markup", async () => {
    const { app } = await setup();
    const res = await app.request("/api/wiki/sources/overview");
    expect(res.status).toBe(200);
    const { wikis } = (await res.json()) as { wikis: (SourcesBody & { html: string })[] };
    expect(wikis.map((w) => w.wiki)).toEqual(["w", "other"]);
    expect(wikis[0]!.html.startsWith('<ul class="wiki-src-list" data-src-wiki="w">')).toBe(true);
    expect(wikis[0]!.html.match(/<li class="wiki-src-row /g)).toHaveLength(10);
  });
});

describe("fix round 2 batch 1: the sweep and repo sync rows read their sources' own verdicts", () => {
  afterEach(() => __resetStatusSweepRunsForTest());

  const ledger = (over: Partial<SyncLedgerEntry>): SyncLedgerEntry => ({
    state: "ok",
    consecutiveDeferrals: 0,
    lastSuccessMs: null,
    lastRunMs: NOW - 60_000,
    lastLocalSectionMs: null,
    lastCommitStep: "not-reached",
    ...over,
  });
  // Every SyncState: a Record over the union fails to compile when one is added.
  const STATES: Record<SyncState, true> = { unknown: true, ok: true, "status-only": true, deferred: true, paused: true, transient: true, retrying: true, blocked: true, running: true, error: true };

  test("finding 1: a paused repo with no good sync yet is amber, as /models' card says warn", async () => {
    const { get } = await setup({ repoSync: () => ({ repo: "w", ledger: ledger({ state: "paused", reason: "on branch feature" }) }) as never });
    const r = row((await get("?wiki=w")).body, "repo-sync");
    expect(r.tone).toBe("amber");
    // The route passes the ledger's reason to describeSyncState, as /models' card does.
    expect(r.note).toBe("paused: on branch feature");
  });

  test("fix round 3: an error ledger's lastError reaches the note through the route's facts", async () => {
    const { get } = await setup({ repoSync: () => ({ repo: "w", ledger: ledger({ state: "error", lastError: "push refused" }) }) as never });
    expect(row((await get("?wiki=w")).body, "repo-sync")).toMatchObject({ tone: "amber", note: "error: push refused" });
  });

  test("fix round 3: this boot's flight for another wiki leaves a dead unfinished run here amber, never in flight", async () => {
    const { app, get, store, sweepDeps } = await setup();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    Object.assign(sweepDeps, {
      config: { ...sweepDeps.config, wikis: ["w", "other"] },
      openPlans: async (e: WikiRegistryEntry) => {
        if (e.name === "other") await held;
        return [];
      },
      pidAlive: () => false,
      groupAlive: () => false,
    });
    await store.record("w", { startedAt: NOW - 2 * 60_000, outcome: "aborted", pages: 3, pgid: 424242, owner: { pid: 424242, boot: "another-boot" } }, undefined);
    const flight = startStatusSweepRun("other", sweepDeps);
    expect("flight" in flight).toBe(true);
    const live = await statusSweepLiveness("w", sweepDeps);
    const r = row((await get("?wiki=w")).body, "status-sweep");
    const html = ((await (await app.request("/api/wiki/sources/overview")).json()) as { wikis: { wiki: string; html: string }[] }).wikis.find((w) => w.wiki === "w")!.html;
    release();
    if ("flight" in flight) await flight.flight.promise;
    expect(live).toBeNull();
    expect(r).toMatchObject({ tone: "amber", note: "a run started 2 min ago and never finished; a run for other is in flight" });
    expect(r.running).toBeUndefined();
    expect(html).toMatch(/<button type="button" class="wiki-src-run" id="wikiSourcesRun-status-sweep" data-src-run="status-sweep">Run now<\/button>/);
  });

  test("finding 1: parity with syncTone for every SyncState, with and without a success", async () => {
    const { syncTone } = await import("../../sync/decide.ts");
    const wrong: string[] = [];
    for (const state of Object.keys(STATES) as SyncState[]) {
      for (const lastSuccessMs of [null, NOW - 10 * 60_000]) {
        for (const consecutiveDeferrals of state === "deferred" ? [1, 4] : [0]) {
          const l = ledger({ state, lastSuccessMs: state === "unknown" ? null : lastSuccessMs, lastRunMs: state === "unknown" ? null : NOW - 60_000, consecutiveDeferrals, reason: "why" });
          const { get } = await setup({ repoSync: () => ({ repo: "w", ledger: l }) as never });
          const r = row((await get("?wiki=w")).body, "repo-sync");
          const label = `${state} success=${lastSuccessMs !== null} deferrals=${consecutiveDeferrals}`;
          const card = syncTone(l, NOW);
          if ((card === "warn" || card === "bad") && r.tone !== "amber" && r.tone !== "red") wrong.push(`${label}: card ${card}, row ${r.tone}`);
          // R1: a run with no good sync has no time: off and «not recorded», never green. With a success, never off.
          else if (l.lastSuccessMs === null && card !== "warn" && card !== "bad" && (r.tone !== "off" || !r.note.startsWith("not recorded: w "))) wrong.push(`${label}: no success, row ${r.tone} «${r.note}»`);
          else if (l.lastSuccessMs !== null && r.tone === "off") wrong.push(`${label}: has a success, row off`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  test("finding 2: a run another live process owns reads in flight while this boot runs another wiki", async () => {
    const { get, store, sweepDeps } = await setup();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    Object.assign(sweepDeps, {
      config: { ...sweepDeps.config, wikis: ["w", "other"] },
      openPlans: async (e: WikiRegistryEntry) => {
        if (e.name === "other") await held;
        return [];
      },
      pidAlive: () => true,
      groupAlive: () => true,
    });
    await store.record("w", { startedAt: NOW - 2 * 60_000, outcome: "aborted", pages: 3, pgid: 424242, owner: { pid: 424242, boot: "another-boot" } }, undefined);
    const flight = startStatusSweepRun("other", sweepDeps);
    expect("flight" in flight).toBe(true);
    const r = row((await get("?wiki=w")).body, "status-sweep");
    release();
    if ("flight" in flight) await flight.flight.promise;
    expect(r.note).not.toContain("never finished");
    expect(r.tone).not.toBe("amber");
    expect(r.running).toBe(true);
  });

  test("finding 2: this boot's flight for the wiki reads in flight before its start is recorded", async () => {
    const { get, sweepDeps } = await setup();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    Object.assign(sweepDeps, { openPlans: async () => (await held, []) });
    const flight = startStatusSweepRun("w", sweepDeps);
    const r = row((await get("?wiki=w")).body, "status-sweep");
    release();
    if ("flight" in flight) await flight.flight.promise;
    expect(r).toMatchObject({ tone: "off", note: "not recorded: no good run yet; a run is in flight", running: true });
  });

  test("finding 2: the same record whose owner is gone reads never finished", async () => {
    const { get, store, sweepDeps } = await setup();
    Object.assign(sweepDeps, { pidAlive: () => false, groupAlive: () => false });
    await store.record("w", { startedAt: NOW - 2 * 60_000, outcome: "aborted", pages: 3, pgid: 424242, owner: { pid: 424242, boot: "another-boot" } }, undefined);
    const r = row((await get("?wiki=w")).body, "status-sweep");
    expect(r).toMatchObject({ tone: "amber", note: "a run started 2 min ago and never finished" });
    expect(r.running).toBeUndefined();
  });

  test("finding 3: a killed run a later run settled is amber with its error, before and after a success", async () => {
    const killed = "left running by an earlier boot; its process group was killed";
    const first = await setup();
    // What settleLeftovers writes: the leftover with an end and outcome aborted.
    await first.store.record("w", { startedAt: NOW - 2 * H, outcome: "aborted", pages: 3 }, undefined);
    await first.store.record("w", { startedAt: NOW - 2 * H, finishedAt: NOW - H, outcome: "aborted", pages: 3, error: killed }, undefined);
    const r1 = row((await first.get("?wiki=w")).body, "status-sweep");
    expect(r1.tone).toBe("amber");
    expect(r1.note).toContain(killed);

    const after = await setup();
    await after.store.record("w", { startedAt: NOW - 5 * H, finishedAt: NOW - 5 * H + 1000, outcome: "success", pages: 4 }, undefined);
    await after.store.record("w", { startedAt: NOW - 2 * H, finishedAt: NOW - H, outcome: "aborted", pages: 3, error: killed }, undefined);
    const r2 = row((await after.get("?wiki=w")).body, "status-sweep");
    expect(r2).toMatchObject({ tone: "amber", at: NOW - 5 * H });
    expect(r2.note).toContain(killed);
  });
});
