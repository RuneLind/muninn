import { afterEach, describe, expect, test } from "bun:test";
import type { WikiIndex, WikiPageMeta } from "../store.ts";
import type { WarmInputDeps } from "./inputs.ts";
import {
  __resetWorkMapRunsForTest,
  abortWorkMapRuns,
  startWorkMapRun,
  workMapOrganizable,
  workMapRunInFlight,
  type ModelRequest,
  type WorkMapRunDeps,
} from "./run.ts";
import { parseWorkMap, type WorkMap } from "./schema.ts";
import type { WorkMapAttempt, WorkMapState, WorkMapStateStore } from "./state.ts";
import type { WorkMapWriteOptions } from "./write.ts";
import { fileStateStore } from "./state.ts";
import { workMapDue } from "./loop.ts";
import { writeFileSync } from "node:fs";
import { testTempDirSync } from "../../test/temp-dir.ts";
import path from "node:path";

const NOW = Date.parse("2026-10-20T12:00:00Z");
const DAY = 86_400_000;

afterEach(() => __resetWorkMapRunsForTest());

function memStore(): WorkMapStateStore & { attempts: WorkMapAttempt[] } {
  const attempts: WorkMapAttempt[] = [];
  return {
    attempts,
    async read(wiki): Promise<WorkMapState | null> {
      return attempts.length ? { wiki, attempts: [...attempts].reverse() } : null;
    },
    async record(wiki, a) {
      attempts.push(a);
      return { wiki, attempts };
    },
  };
}

const pages = [
  { relPath: "plans/a.mdx", title: "A", type: "plan", workedMs: NOW - DAY, aliases: [] },
  { relPath: "plans/b.mdx", title: "B", type: "plan", workedMs: NOW - 2 * DAY, aliases: [] },
] as unknown as WikiPageMeta[];

const fakeIndex = {
  pages,
  outgoing: new Map(),
  resolve: () => undefined,
  work: { asOfMs: NOW, sinceMs: NOW - 8 * DAY, threads: [] },
  workedCoverage: { matched: 2, total: 2, returned: 2, asOfMs: NOW },
  gitTouches: new Map(),
  gitMetadataFilter: { degraded: false },
} as unknown as WikiIndex;

const warm: WarmInputDeps = {
  urlConfigured: true,
  ledger: async () => ({ ok: true, memo: {} as never }),
  sessions: async () => ({ memo: { asOfMs: NOW } as never, timedOut: false }),
  rebuildIndex: async () => fakeIndex,
};

const goodAnswer = JSON.stringify({
  summary: "Work on ⟨p1⟩.",
  needsYou: [],
  themes: [],
  efforts: [{ id: "alpha", name: "Alpha", oneLine: "", state: "active", pages: [{ id: "p1", role: "plan" }, { id: "p2", role: "plan" }], why: "", confidence: 0.9, next: "", related: [] }],
  loose: [],
});

function deps(over: Partial<WorkMapRunDeps> = {}) {
  const models: ModelRequest[] = [];
  const writes: WorkMapWriteOptions[] = [];
  const efforts: Parameters<NonNullable<WorkMapRunDeps["writeEfforts"]>>[0][] = [];
  const state = memStore();
  const d: WorkMapRunDeps = {
    config: { workMapWikis: ["mimir"], workMapModel: "claude-opus-5-5", schedulerEnabled: true, profile: "default" },
    now: () => NOW,
    registry: () => [{ name: "mimir", root: "/wiki/mimir", source: "extra" } as never],
    isReadonly: () => false,
    isReadonlyRoot: () => false,
    inputs: warm,
    readText: async () => null,
    model: async (req) => {
      models.push(req);
      return { text: goodAnswer, costUsd: 0.5 };
    },
    write: async (opts) => {
      writes.push(opts);
      return { outcome: "written" };
    },
    writeEfforts: async (opts) => {
      efforts.push(opts);
      return { outcome: "noop" };
    },
    state,
    ...over,
  };
  return { d, models, writes, efforts, state };
}

describe("workMapOrganizable", () => {
  test("every gate refuses with its reason", () => {
    const { d } = deps();
    expect(workMapOrganizable("mimir", d).ok).toBe(true);
    expect(workMapOrganizable("MIMIR", d).ok).toBe(true);
    const cases: [Partial<WorkMapRunDeps>, string][] = [
      [{ config: { ...d.config, profile: "nais" } }, "nais"],
      [{ config: { ...d.config, workMapWikis: [] } }, "WORK_MAP_WIKIS"],
      [{ config: { ...d.config, schedulerEnabled: false } }, "SCHEDULER_ENABLED"],
      [{ isReadonly: () => true }, "wiki-readonly"],
      [{ isReadonlyRoot: () => true }, "readonly root"],
      [{ registry: () => [] }, "not a registered wiki"],
    ];
    for (const [over, reason] of cases) {
      const r = workMapOrganizable("mimir", { ...d, ...over });
      expect(r.ok === false && r.reason).toContain(reason);
    }
  });
});

describe("startWorkMapRun", () => {
  test("a good answer is normalized and written; the model gets the system prompt and no effort", async () => {
    const { d, models, writes, state } = deps();
    const res = await startWorkMapRun("mimir", d).promise;
    expect(res.outcome).toBe("ok");
    expect(models).toHaveLength(1);
    expect(models[0]!.systemPrompt).toContain("Answer with ONE JSON object");
    expect(models[0]!.effort).toBeUndefined();
    expect(models[0]!.model).toBe("claude-opus-5-5");
    expect(writes).toHaveLength(1);
    const map = parseWorkMap(writes[0]!.content)!;
    expect(map.efforts[0]!.pages.map((p) => p.id)).toEqual(["plans/a.mdx", "plans/b.mdx"]);
    expect(map.summary).toBe("Work on ⟦plans/a.mdx⟧.");
    expect(map.coverage).toMatchObject({ activePages: 2, threads: 0, metadataFilter: { degraded: false }, warnings: [] });
    expect(map.usage?.costUsd).toBe(0.5);
    expect(state.attempts.map((a) => a.outcome)).toEqual(["ok"]);
  });

  test("the pod's effort file follows a written map, with the run's listing and its worked times; a map not written writes none", async () => {
    const { d, efforts } = deps();
    expect((await startWorkMapRun("mimir", d).promise).outcome).toBe("ok");
    expect(efforts).toHaveLength(1);
    expect(efforts[0]).toMatchObject({ wikiDir: "/wiki/mimir", worked: true });
    expect(efforts[0]!.pages).toBe(fakeIndex.pages);
    const locked = deps({ write: async () => ({ outcome: "locked", reason: "held" }) });
    await startWorkMapRun("mimir", locked.d).promise;
    expect(locked.efforts).toEqual([]);
  });

  test("the stop hook fired during the map write: the map is recorded, no effort write starts", async () => {
    const { d, writes, efforts, state } = deps({
      write: async (opts) => {
        writes.push(opts);
        abortWorkMapRuns();
        return { outcome: "written" };
      },
    });
    expect((await startWorkMapRun("mimir", d).promise).outcome).toBe("ok");
    expect(writes).toHaveLength(1);
    expect(state.attempts.map((a) => a.outcome)).toEqual(["ok"]);
    expect(efforts).toEqual([]);
  });

  test("the effort write's proceed hook follows the run's stop signal", async () => {
    const { d, efforts } = deps();
    const caller = new AbortController();
    expect((await startWorkMapRun("mimir", d, caller.signal).promise).outcome).toBe("ok");
    const proceed = efforts[0]!.proceed!;
    expect(proceed()).toBe(true);
    caller.abort();
    expect(proceed()).toBe(false);
  });

  test("the stop hook hands back an effort write in flight, and it settles only when the write does", async () => {
    let entered!: () => void;
    const inside = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { d } = deps({
      writeEfforts: async () => {
        entered();
        await gate;
        return { outcome: "written" };
      },
    });
    const run = startWorkMapRun("mimir", d);
    await inside;
    const pending = abortWorkMapRuns();
    expect(pending).toHaveLength(1);
    let settled = false;
    const all = Promise.all(pending).then(() => (settled = true));
    await Bun.sleep(5);
    expect(settled).toBe(false);
    release();
    await all;
    expect(settled).toBe(true);
    expect((await run.promise).outcome).toBe("ok");
  });

  test("daily sessions dedupe one session across an effort's pages by the evidence's session id", async () => {
    const t = NOW - 2 * DAY;
    const withWork = pages.map((p, i) => ({ ...p, work: { sinceMs: NOW - 8 * DAY, state: "F", events: [[t + i * 60_000, 2, "focus"]] } }));
    const rows = [
      ["claude-code:s1", "plans/a.mdx", "plans/a.mdx", "focus", 2, t - 1, t],
      ["claude-code:s1", "plans/b.mdx", "plans/a.mdx", "focus", 2, t - 1, t + 60_000],
    ];
    const index = { ...fakeIndex, pages: withWork, work: { ...fakeIndex.work, evidence: { contributions: { complete: true, reasons: [], cut: [], rows } } } } as unknown as WikiIndex;
    const { d, writes } = deps({ inputs: { ...warm, rebuildIndex: async () => index } });
    expect((await startWorkMapRun("mimir", d).promise).outcome).toBe("ok");
    expect(parseWorkMap(writes[0]!.content)!.efforts[0]!.daily).toEqual([{ day: "2026-10-18", commits: 0, sessions: 1 }]);
  });

  test("effort-names P2: an authored, grown effort keeps its proposal on a night the model omits it", async () => {
    const labelled = [
      { ...pages[0]!, effort: "alpha", effortLabel: "Alpha work" },
      pages[1]!,
      // Older than a and b, so the digest numbers it p3.
      { relPath: "plans/c.mdx", title: "C", type: "plan", workedMs: NOW - 3 * DAY, aliases: [] },
    ] as unknown as WikiPageMeta[];
    let index = { ...fakeIndex, pages: labelled } as unknown as WikiIndex;
    const answer = (over: Record<string, unknown>, ids = ["p1", "p2"]) =>
      JSON.stringify({ summary: "", needsYou: [], themes: [], loose: [], efforts: [{ id: "alpha", name: "Model", oneLine: "", state: "active", pages: ids.map((id) => ({ id, role: "plan" })), why: "", confidence: 0.9, next: "", related: [], ...over }] });
    let now = NOW;
    let reply = answer({});
    let stored: string | null = null;
    const prompts: string[] = [];
    const { d } = deps({
      now: () => now,
      // The sessions answer and the index's work facts move with the run's clock.
      inputs: {
        ...warm,
        sessions: async () => ({ memo: { asOfMs: now } as never, timedOut: false }),
        rebuildIndex: async () =>
          ({ ...index, work: { ...fakeIndex.work!, asOfMs: now, sinceMs: now - 8 * DAY }, workedCoverage: { ...fakeIndex.workedCoverage!, asOfMs: now } }) as unknown as WikiIndex,
      },
      readText: async (file) => (file.endsWith(".work-map.json") ? stored : null),
      model: async (req) => {
        prompts.push(req.prompt);
        return { text: reply };
      },
      write: async (opts) => {
        stored = opts.content;
        return { outcome: "written" };
      },
    });
    const run = async () => {
      const res = await startWorkMapRun("mimir", d).promise;
      expect(res.outcome === "ok" ? "ok" : `${res.outcome}: ${"reason" in res ? res.reason : ""}`).toBe("ok");
      return parseWorkMap(stored!)!.efforts.find((e) => e.id === "alpha")!;
    };
    // Night 1: the label is new, so the run re-baselines on a and b.
    const n1 = await run();
    expect(n1).toMatchObject({ name: "Alpha work", authoredName: "Alpha work", authoredAtMs: NOW });
    // Night 2: c now declares alpha (growth), and the model proposes.
    index = { ...fakeIndex, pages: labelled.map((p) => (p.relPath === "plans/c.mdx" ? { ...p, effort: "alpha" } : p)) } as unknown as WikiIndex;
    now = NOW + DAY;
    reply = answer({ proposedName: "Alpha and c", proposedWhy: "c joined" }, ["p1", "p2", "p3"]);
    const n2 = await run();
    expect(prompts[1]).toContain("alpha: Alpha work (authored)");
    expect(n2.proposedName).toBe("Alpha and c");
    // Night 3: the stub model omits it; the run keeps the previous one.
    now = NOW + 2 * DAY;
    reply = answer({}, ["p1", "p2", "p3"]);
    const n3 = await run();
    expect(n3.name).toBe("Alpha work");
    expect(n3.proposedName).toBe("Alpha and c");
    expect(n3.proposedWhy).toBe("c joined");
  });

  test("a zod mismatch keeps the previous map: no write, a `failed` attempt", async () => {
    const { d, writes, state } = deps({ model: async () => ({ text: JSON.stringify({ summary: "s", efforts: "nope" }) }) });
    const res = await startWorkMapRun("mimir", d).promise;
    expect(res.outcome).toBe("failed");
    expect(res.outcome === "failed" && res.reason).toContain("did not match the schema");
    expect(writes).toHaveLength(0);
    expect(state.attempts.map((a) => a.outcome)).toEqual(["failed"]);
  });

  test("invalid JSON and a thrown model call are `failed`, not written", async () => {
    for (const model of [async () => ({ text: "Sorry, I cannot." }), async () => Promise.reject(new Error("Claude timed out after 300000ms"))]) {
      const { d, writes, state } = deps({ model });
      const res = await startWorkMapRun("mimir", d).promise;
      expect(res.outcome).toBe("failed");
      expect(writes).toHaveLength(0);
      expect(state.attempts[0]!.outcome).toBe("failed");
    }
  });

  test("cold inputs refuse before any model call", async () => {
    const { d, models, state } = deps({ inputs: { ...warm, urlConfigured: false } });
    const res = await startWorkMapRun("mimir", d).promise;
    expect(res).toEqual({ outcome: "refused", reason: "claude-usage not configured (CLAUDE_USAGE_URL is unset)" });
    expect(models).toHaveLength(0);
    expect(state.attempts[0]).toMatchObject({ outcome: "refused" });
  });

  test("a readonly root refuses before the inputs and the model (egress)", async () => {
    let asked = 0;
    const { d, models } = deps({ isReadonlyRoot: () => true, inputs: { ...warm, ledger: async () => (asked++, { ok: true, memo: {} as never }) } });
    const res = await startWorkMapRun("mimir", d).promise;
    expect(res.outcome).toBe("refused");
    expect(asked).toBe(0);
    expect(models).toHaveLength(0);
  });

  test("one run per wiki: a second start joins the first", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let calls = 0;
    const { d } = deps({
      model: async () => {
        calls++;
        await gate;
        return { text: goodAnswer };
      },
    });
    const first = startWorkMapRun("mimir", d);
    const second = startWorkMapRun("Mimir", d);
    expect(first.joined).toBe(false);
    expect(second.joined).toBe(true);
    expect(second.promise).toBe(first.promise);
    expect(workMapRunInFlight("mimir")).toEqual({ startedAt: NOW });
    await Bun.sleep(5);
    release();
    await first.promise;
    expect(calls).toBe(1);
    expect(workMapRunInFlight("mimir")).toBeNull();
  });

  test("the stop hook fired during the model call: nothing is written or recorded", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { d, writes, state } = deps({
      model: async () => {
        await gate;
        return { text: goodAnswer };
      },
    });
    const run = startWorkMapRun("mimir", d);
    await Bun.sleep(5);
    expect(abortWorkMapRuns()).toEqual([]);
    release();
    expect(await run.promise).toEqual({ outcome: "aborted" });
    expect(writes).toHaveLength(0);
    expect(state.attempts).toHaveLength(0);
  });

  test("a throw while the stop hook fires records no attempt, before or after the model call", async () => {
    const stopThenThrow = async (): Promise<never> => {
      abortWorkMapRuns();
      throw new Error("EIO");
    };
    const pre = deps({ inputs: { ...warm, rebuildIndex: stopThenThrow } });
    expect(await startWorkMapRun("mimir", pre.d).promise).toEqual({ outcome: "aborted" });
    expect(pre.models).toHaveLength(0);
    expect(pre.state.attempts).toHaveLength(0);
    __resetWorkMapRunsForTest();
    const post = deps({ write: stopThenThrow });
    expect(await startWorkMapRun("mimir", post.d).promise).toEqual({ outcome: "aborted" });
    expect(post.models).toHaveLength(1);
    expect(post.state.attempts).toHaveLength(0);
  });

  test("a throw after the model call is recorded as `failed` and counts toward the day's gate", async () => {
    const { d, models, state } = deps({ write: async () => Promise.reject(new Error("ENOTDIR: not a directory, open '.wiki-write.lock'")) });
    const first = await startWorkMapRun("mimir", d).promise;
    expect(first.outcome).toBe("failed");
    expect(models).toHaveLength(1);
    expect(state.attempts).toEqual([{ at: NOW, outcome: "failed", error: expect.stringContaining("ENOTDIR") }]);
    await startWorkMapRun("mimir", d).promise;
    expect(workMapDue(await state.read("mimir"), NOW + 3_600_000, 5)).toEqual({ due: false, why: "failed twice after the model call today" });
  });

  test("a work-kind write that does not land (locked) records `failed`: the model was called", async () => {
    const { d, state } = deps({ write: async () => ({ outcome: "locked", reason: "the wiki's write lock is held" }) });
    expect(await startWorkMapRun("mimir", d).promise).toMatchObject({ outcome: "failed", reason: expect.stringContaining("the map was not written") });
    expect(state.attempts.map((a) => a.outcome)).toEqual(["failed"]);
  });

  test("a throw before the model call is recorded as `refused`", async () => {
    const { d, models, state } = deps({ inputs: { ...warm, rebuildIndex: async () => Promise.reject(new Error("EIO")) } });
    const res = await startWorkMapRun("mimir", d).promise;
    expect(res.outcome).toBe("refused");
    expect(models).toHaveLength(0);
    expect(state.attempts).toEqual([{ at: NOW, outcome: "refused", error: expect.stringContaining("EIO") }]);
  });

  test("an unwritable state dir: a success still gates the next hourly check", async () => {
    const blocker = path.join(testTempDirSync("work-map-state-"), "file");
    writeFileSync(blocker, "x");
    const store = fileStateStore(path.join(blocker, "sub"));
    const { d, models } = deps({ state: store });
    expect((await startWorkMapRun("mimir", d).promise).outcome).toBe("ok");
    expect(models).toHaveLength(1);
    const st = await store.read("mimir");
    expect(st?.lastSuccessAt).toBe(NOW);
    expect(workMapDue(st, NOW + 3_600_000, 5).due).toBe(false);
  });
});

describe("declared efforts through the run (P6)", () => {
  test("the run reads `effort:` off the index: a declared page leaves the model's effort, a dropped declared effort restores, an inactive one retires", async () => {
    const declaredPages = [
      { relPath: "plans/a.mdx", title: "A", type: "plan", workedMs: NOW - DAY, aliases: [] },
      { relPath: "plans/b.mdx", title: "B", type: "plan", workedMs: NOW - 2 * DAY, aliases: [], effort: "beta" },
      { relPath: "plans/old.mdx", title: "Old", type: "plan", workedMs: NOW - 90 * DAY, gitTouchedMs: NOW - 80 * DAY, aliases: [], effort: "gamma" },
      { relPath: "plans/typo.mdx", title: "Typo", type: "plan", workedMs: NOW - 90 * DAY, aliases: [], effort: "Not A Slug" },
    ] as unknown as WikiPageMeta[];
    const index = { ...fakeIndex, pages: declaredPages } as unknown as WikiIndex;
    const previous = {
      version: 1,
      wiki: "mimir",
      runAtMs: NOW - DAY,
      model: "m",
      coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 2, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
      summary: "",
      needsYou: [],
      themes: [],
      efforts: ["beta", "gamma"].map((id) => ({ id, name: `${id} name`, aliases: [], oneLine: "", state: "active", pages: [], why: "", confidence: 1, next: "", related: [], daily: [] })),
      loose: [],
    };
    const { d, models } = deps({
      inputs: { ...warm, rebuildIndex: async () => index },
      readText: async (p) => (p.endsWith(".work-map.json") ? JSON.stringify(previous) : null),
    });
    const res = await startWorkMapRun("mimir", d).promise;
    expect(res.outcome).toBe("ok");
    const map = res.outcome === "ok" ? (res.map as WorkMap) : null;
    expect(map!.efforts.map((e) => [e.id, e.state, e.pages.map((p) => p.id)])).toEqual([
      ["alpha", "active", ["plans/a.mdx"]],
      ["beta", "quiet", ["plans/b.mdx"]],
    ]);
    expect(map!.retired).toEqual([{ id: "gamma", name: "gamma name", lastActive: NOW - 80 * DAY }]);
    expect(models[0]!.prompt).toContain("effort=beta (declared, fixed)");
    // The written JSON round-trips through the stored schema.
    expect(parseWorkMap(JSON.stringify(map))?.retired?.length).toBe(1);
  });
});
