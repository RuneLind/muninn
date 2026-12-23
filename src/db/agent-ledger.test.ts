import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { setupTestDb } from "../test/setup-db.ts";
import { assembleAgentsLedger, type AgentsLedger } from "../dashboard/agents-ledger.ts";
import { registerAgentsRoutes } from "../dashboard/routes/agents-routes.ts";
import { FIRST_SORT, ledgerHtml } from "../dashboard/views/components/agents-ledger-view.ts";
import { getLedgerRuns } from "./agent-ledger.ts";
import { getDb } from "./client.ts";
import { saveSpan, updateSpan } from "./traces.ts";

setupTestDb();

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
type Opts = { agoMs?: number; parent?: { id: string; traceId: string }; attributes?: Record<string, unknown>; status?: "ok" | "error"; durationMs?: number };
async function span(name: string, { agoMs = HOUR, parent, attributes = {}, status = "ok", durationMs = 1_000 }: Opts = {}) {
  const at = { id: crypto.randomUUID(), traceId: parent?.traceId ?? crypto.randomUUID() };
  await saveSpan({ ...at, parentId: parent?.id, name, kind: parent ? "span" : "root", botName: "testbot", startedAt: new Date(Date.now() - agoMs), attributes });
  await updateSpan(at.id, { status, durationMs });
  return at;
}
const names = async (days = 7) => (await getLedgerRuns(new Date(Date.now() - days * DAY))).map((r) => r.name);

describe("getLedgerRuns", () => {
  test("a job is a root span or what a round started: not the round, a step, or a goal twice", async () => {
    const tick = await span("scheduler_tick", { agoMs: 6 * HOUR });
    const watcher = await span("watcher:email", { parent: tick, agoMs: 5 * HOUR });
    await span("claude", { parent: watcher });
    await span("task:briefing", { parent: tick, agoMs: 4 * HOUR });
    await span("alert_digests", { parent: tick, agoMs: 3 * HOUR });
    await span("goal_reminders", { parent: tick });
    await span("goal_checkins", { parent: tick });
    await span("goal_reminder", { agoMs: 2 * HOUR });
    await span("task:briefing", { parent: await span("work-map", { agoMs: HOUR }) });
    expect(await names()).toEqual(["watcher:email", "task:briefing", "alert_digests", "goal_reminder", "work-map"]);
  });

  test("the window goes by when the job started, also when its round started before", async () => {
    const tick = await span("scheduler_tick", { agoMs: 7 * DAY + 60_000 });
    await span("watcher:x", { parent: tick, agoMs: 7 * DAY - 60_000 });
    await span("watcher:email", { parent: tick, agoMs: 7 * DAY + 30_000 });
    await span("work-map", { agoMs: 7 * DAY + 60_000 });
    expect(await names()).toEqual(["watcher:x"]);
    expect(await names(14)).toEqual(["work-map", "watcher:email", "watcher:x"]);
  });

  test("a run comes with its failed spans and those with usage, at any depth, and its round's sleep", async () => {
    const tick = await span("scheduler_tick", { attributes: { sleptBeforeMs: 9_000 } });
    const task = await span("task:briefing", { parent: tick, attributes: { costUsd: 2 } });
    const call = await span("claude", { parent: task });
    const tool = await span("a tool", { parent: call, status: "error", attributes: { error: "invented", sleptMs: 6_000 } });
    await span("watcher:email", { parent: tick, status: "error" });
    const run = (await getLedgerRuns(new Date(Date.now() - DAY))).find((r) => r.name === "task:briefing")!;
    expect(run.tickSleptBeforeMs).toBe(9_000);
    expect(run.spans.sort((a, b) => a.above.length - b.above.length)).toEqual([
      expect.objectContaining({ id: task.id, above: [], costUsd: 2, status: "ok", error: null }),
      expect.objectContaining({ id: tool.id, above: [task.id, call.id], costUsd: null, status: "error", error: "invented", sleptMs: 6_000 }),
    ]);
  });
});

describe("GET /api/agents/ledger", () => {
  const get = (query = "") => {
    const app = new Hono();
    registerAgentsRoutes(app);
    return app.request(`/api/agents/ledger${query}`);
  };

  test("an empty table gives no rows, and a window that starts now", async () => {
    const res = await get();
    const ledger = (await res.json()) as AgentsLedger;
    expect(res.status).toBe(200);
    expect(ledger).toEqual({ days: 14, from: ledger.countedAt, countedAt: ledger.countedAt, sleepDoubt: null, failedRounds: 0, rows: [] });
  });

  test("7 and 14 days, and nothing else", async () => {
    expect(((await (await get("?days=7")).json()) as AgentsLedger).days).toBe(7);
    for (const days of ["8", "", "07", "x"]) expect((await get(`?days=${days}`)).status).toBe(400);
  });

  test("a table that cannot be read is a 500 in JSON", async () => {
    const sql = getDb();
    await sql`ALTER TABLE traces RENAME TO traces_away`;
    try {
      const res = await get();
      expect([res.status, await res.json()]).toEqual([500, { error: "The ledger could not be read" }]);
    } finally {
      await sql`ALTER TABLE traces_away RENAME TO traces`;
    }
  });
});

describe("assembleAgentsLedger", () => {
  test("the window starts at the oldest span kept, when that is later", async () => {
    await span("work-map");
    const [row] = await getDb()`UPDATE traces SET created_at = now() - interval '3 days' RETURNING created_at`;
    const ledger = await assembleAgentsLedger(7);
    expect(ledger.from).toBe(row!.created_at.getTime());
    await getDb()`UPDATE traces SET created_at = now() - interval '9 days'`;
    const now = Date.now();
    expect((await assembleAgentsLedger(7, now)).from).toBe(now - 7 * DAY);
  });

  describe("the caveat that sleep may explain a failure", () => {
    const TIMEOUT = "timed out after 120000ms";
    const failed = (agoMs: number, marks = {}) => ["work-map", { agoMs, status: "error", attributes: { error: TIMEOUT, ...marks } }] as const;
    const watcher = (agoMs: number, attributes = {}) => ["watcher:email", { agoMs, attributes }] as const;
    const named = { watcherName: "Harbour mail" };
    const caveat = async () => ledgerHtml(await assembleAgentsLedger(7), "", FIRST_SORT).match(/<p>([^<]*sleep[^<]*)/i)?.[1] ?? null;
    // A sign is a named watcher run, a mark on a run or one on its round. A failure needs one at or before it.
    test.each([
      ["nothing failed", [watcher(5 * HOUR), ["work-map", { agoMs: 6 * HOUR }]], null],
      ["a failure, and no sign", [failed(HOUR)], "none"],
      ["a failure among watcher runs without a name", [watcher(5 * HOUR), failed(HOUR), watcher(HOUR / 2)], "none"],
      ["a failure before the first named watcher run", [failed(5 * HOUR), watcher(HOUR, named)], "dated"],
      ["a failure after it", [watcher(5 * HOUR, named), failed(HOUR)], null],
      ["a failed run that is itself the sign", [watcher(6 * HOUR), ["watcher:email", { agoMs: HOUR, status: "error", attributes: { ...named, error: "invented" } }]], null],
      ["a run that slept, and no watcher", [failed(HOUR, { sleptMs: HOUR })], null],
      ["a failure before a run that slept", [failed(5 * HOUR), failed(HOUR, { sleptBeforeMs: HOUR })], "dated"],
    ] as [string, [string, Opts][], string | null][])("%s", async (_, runs, expected) => {
      for (const [name, opts] of runs) await span(name, opts);
      const line = await caveat();
      expect(line && (/ from \d/.test(line) ? "dated" : "none")).toBe(expected);
    });
    test.each([
      ["its round", { sleptBeforeMs: HOUR }, {}],
      ["a step in it that slept", {}, { sleptMs: HOUR }],
      ["a step in it after a sleep", {}, { sleptBeforeMs: HOUR }],
    ])("a run is a sign by the mark on %s", async (_, onRound, onStep) => {
      const task = await span("task:briefing", { parent: await span("scheduler_tick", { agoMs: 5 * HOUR, attributes: onRound }), agoMs: 5 * HOUR });
      await span("claude", { parent: task, agoMs: 5 * HOUR, attributes: { inputTokens: 1, ...onStep } });
      await span(...failed(HOUR));
      expect(await caveat()).toBeNull();
    });
  });

  test("a round that failed itself is counted, one with a failed job is not", async () => {
    await span("scheduler_tick", { status: "error" });
    await span("scheduler_tick", { status: "error", agoMs: 8 * DAY });
    await span("watcher:email", { parent: await span("scheduler_tick"), status: "error" });
    const ledger = await assembleAgentsLedger(7);
    expect(ledger.failedRounds).toBe(1);
    expect(ledger.rows.map((r) => [r.name, r.failed])).toEqual([["watcher:email", 1]]);
  });
});
