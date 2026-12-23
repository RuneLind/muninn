import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { setupTestDb } from "../test/setup-db.ts";
import { assembleAgentsLedger, type AgentsLedger } from "../dashboard/agents-ledger.ts";
import { registerAgentsRoutes } from "../dashboard/routes/agents-routes.ts";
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
    expect(ledger).toEqual({ days: 14, from: ledger.countedAt, countedAt: ledger.countedAt, sleepMeasured: true, sleepMeasuredFrom: null, failedRounds: 0, rows: [] });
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

  test("sleep is measured from the first watcher run with a name", async () => {
    const tick = await span("scheduler_tick", { agoMs: 5 * HOUR });
    // Runs, and no watcher among them to date it by.
    await span("work-map", { agoMs: 6 * HOUR });
    expect(await assembleAgentsLedger(7)).toMatchObject({ sleepMeasured: null, sleepMeasuredFrom: null });
    await span("watcher:email", { parent: tick, agoMs: 5 * HOUR });
    expect(await assembleAgentsLedger(7)).toMatchObject({ sleepMeasured: false, sleepMeasuredFrom: null });
    await span("watcher:email", { parent: tick, agoMs: HOUR, attributes: { watcherName: "Harbour mail" } });
    const ledger = await assembleAgentsLedger(7);
    expect(ledger.sleepMeasured).toBe(false);
    expect(ledger.sleepMeasuredFrom).toBe(ledger.rows.find((r) => r.watcherName)!.cells![0]!.at);
    await getDb()`UPDATE traces SET attributes = attributes || '{"watcherName":"Harbour mail"}' WHERE name = 'watcher:email'`;
    expect((await assembleAgentsLedger(7)).sleepMeasured).toBe(true);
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
