/**
 * The digest step inside a whole scheduler tick, on the test database with a fake Telegram and an
 * invented model: its place in the tick, its trace, and a database without the queue table.
 *
 * Own `bun test` process: `mock.module` on the connector, Haiku, embeddings and a checker.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, setDefaultTimeout, setSystemTime, spyOn, test } from "bun:test";
import type { Api } from "grammy";
import postgres from "postgres";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import { makeGoal, makeScheduledTask, makeWatcher } from "../test/fixtures.ts";
import { replaceTestDbPool, setupTestDb } from "../test/setup-db.ts";
import { TEST_DATABASE_URL } from "../test/test-db-url.ts";

setDefaultTimeout(60_000); // one case applies db/init.sql

const connector = await import("../ai/connector.ts");
mock.module("../ai/connector.ts", () => ({
  ...connector,
  resolveConnector: () => async () => ({ result: "Invented briefing", model: "m", inputTokens: 1, outputTokens: 1, numTurns: 1, costUsd: 0, toolCalls: [] }),
}));
const haiku = await import("../ai/haiku-direct.ts");
mock.module("../ai/haiku-direct.ts", () => ({ ...haiku, callHaikuMessageWithFallback: async () => ({ text: "Invented reminder", usage: null }) }));
// Never the real one: its native module crashes bun on exit.
const embeddings = await import("../ai/embeddings.ts");
mock.module("../ai/embeddings.ts", () => ({ ...embeddings, generateEmbedding: async () => null }));
mock.module("./profile-refresh.ts", () => ({ maybeRefreshInterestProfile: async () => {} }));
const news = await import("../watchers/news.ts");
mock.module("../watchers/news.ts", () => ({
  ...news,
  checkNews: async () => [{ id: "n1", source: "news", summary: "Invented news", urgency: "low" }],
}));
const email = await import("../watchers/email.ts");
mock.module("../watchers/email.ts", () => ({
  ...email,
  checkEmail: async () => ({ alerts: [{ id: "u1", source: "email", summary: "Invented urgent mail", urgency: "high" }], coveredFrom: null }),
}));
const x = await import("../watchers/x.ts");
let xRuns = 0; // a block's id is made from the clock, so it is new on every run
mock.module("../watchers/x.ts", () => ({
  ...x,
  checkX: async () => [{ id: `x-digest-${++xRuns}`, source: "x", summary: "Invented block", urgency: "medium", trackingIds: ["post1"] }],
}));

const { runSchedulerTick } = await import("./runner.ts");
const { closeDb, getDb, initDb } = await import("../db/client.ts");
const heldAlerts = await import("../db/held-alerts.ts");
const { saveGoal } = await import("../db/goals.ts");
const { saveScheduledTask, getScheduledTaskById } = await import("../db/scheduled-tasks.ts");
const watchersDb = await import("../db/watchers.ts");
const { saveWatcher, getWatcherById } = watchersDb;
const { saveMessage } = await import("../db/messages.ts");

setupTestDb();

const USER = "4242";
const SLOT = Date.parse("2026-06-10T08:00:00+02:00");
const config = { claudeModel: "m", claudeTimeoutMs: 1000 } as unknown as Config;
const ON = { name: "harbourbot", dir: "/nonexistent", persona: "", alertDigest: { slots: ["08:00"] } } as unknown as BotConfig;
const OFF = { ...ON, alertDigest: undefined } as BotConfig;

let sent: { text: string; silent: boolean }[];
/** Set: the next send waits for it. */
let gate: Promise<void> | null;
const api = {
  sendMessage: async (_: string, text: string, opts?: { disable_notification?: boolean }) => {
    sent.push({ text, silent: opts?.disable_notification === true });
    const wait = gate;
    gate = null;
    await wait;
    return { message_id: 700 + sent.length };
  },
} as unknown as Api;

beforeEach(() => {
  sent = [];
  gate = null;
  setSystemTime(new Date(SLOT + 30_000)); // JavaScript's clock only; the database keeps the real one
});
afterEach(() => {
  setSystemTime();
});

async function holdOne(): Promise<void> {
  const w = { ...makeWatcher({ userId: USER, botName: "harbourbot", type: "news" }) };
  const id = await saveWatcher(w);
  await getDb()`UPDATE watchers SET enabled = false WHERE id = ${id}`;
  await heldAlerts.holdAlerts({ ...w, id }, [{ id: "a1", summary: "Berth a1", urgency: "low" }]);
  await getDb()`UPDATE held_alerts SET queued_at = ${new Date(SLOT - 60_000)}`;
}
/** A due briefing, a due goal reminder and a due watcher. */
async function dueWork(): Promise<{ briefing: string; watcher: string }> {
  const briefing = await saveScheduledTask(makeScheduledTask({ userId: USER, botName: "harbourbot", taskType: "briefing" }));
  await getDb()`UPDATE scheduled_tasks SET next_run_at = now() - interval '1 second'`;
  await saveGoal({ ...makeGoal({ userId: USER, botName: "harbourbot" }), deadline: new Date(Date.now()) });
  await getDb()`UPDATE goals SET deadline = now() + interval '2 hours', last_checked_at = now()`;
  return { briefing, watcher: await saveWatcher(makeWatcher({ userId: USER, botName: "harbourbot", type: "news" })) };
}

test("the briefing first with sound, then the goal, then the digest without, then the watchers", async () => {
  await holdOne();
  const { briefing, watcher } = await dueWork();
  await runSchedulerTick(api, config, ON);
  expect(sent).toEqual([
    { text: "Invented briefing", silent: false },
    { text: expect.stringContaining("Invented reminder"), silent: false },
    { text: expect.stringContaining("Berth a1"), silent: true },
  ]);
  expect((await getScheduledTaskById(briefing))!.nextRunAt).toBeGreaterThan(SLOT + 3_600_000);
  expect((await getWatcherById(watcher))!.lastNotifiedIds).toContain("n1");
  expect((await getDb()`SELECT alert_id, sent_at IS NOT NULL AS sent FROM held_alerts ORDER BY id`).map((r) => [r.alert_id, r.sent])).toEqual([["a1", true], ["n1", false]]);
});

test("a tick whose only work is a due digest gets a trace, and an idle one does not", async () => {
  const ticks = async () => (await getDb()`SELECT name FROM traces ORDER BY started_at`).map((r) => r.name as string);
  await runSchedulerTick(api, config, ON);
  await Bun.sleep(100); // spans are written fire-and-forget
  expect(await ticks()).toEqual([]);
  await holdOne();
  await runSchedulerTick(api, config, ON);
  for (let i = 0; i < 50 && (await ticks()).length < 2; i++) await Bun.sleep(20);
  expect((await ticks()).sort()).toEqual(["alert_digests", "scheduler_tick"]);
  expect(sent.length).toBe(1);
});

test("a tick that outlives its digest send does not repeat the watchers the next tick ran", async () => {
  await holdOne();
  for (const type of ["email", "x"] as const) await saveWatcher({ ...makeWatcher({ userId: USER, botName: "harbourbot" }), type });
  let answer!: () => void;
  gate = new Promise((resolve) => (answer = resolve));
  const first = runSchedulerTick(api, config, ON);
  for (let i = 0; i < 200 && sent.length === 0; i++) await Bun.sleep(10);
  expect(sent.map((s) => s.text)).toEqual([expect.stringContaining("Berth a1")]);
  await runSchedulerTick(api, config, ON);
  answer();
  await first;
  const urgentSends = sent.filter((s) => s.text.includes("Invented urgent mail")).length;
  const blocks = (await getDb()`SELECT alert_id FROM held_alerts WHERE watcher_type = 'x'`).length;
  expect({ urgentSends, blocks }).toEqual({ urgentSends: 1, blocks: 1 });
});

test("the due watchers are read a second time only after a digest step with work", async () => {
  const reads = spyOn(watchersDb, "getWatchersDueNow");
  await dueWork();
  await runSchedulerTick(api, config, ON);
  const without = reads.mock.calls.length;
  await holdOne();
  await runSchedulerTick(api, config, ON);
  const withWork = reads.mock.calls.length - without;
  reads.mockRestore();
  expect({ without, withWork }).toEqual({ without: 1, withWork: 2 });
});

test("a database error in the step stops nothing else", async () => {
  await holdOne();
  await dueWork();
  const list = spyOn(heldAlerts, "listOwnersWithDueAlerts").mockRejectedValue(new Error("invented"));
  await runSchedulerTick(api, config, ON);
  list.mockRestore();
  expect(sent.length).toBe(2);
  expect((await getDb()`SELECT count(*)::int AS n FROM held_alerts WHERE alert_id = 'n1'`)[0]!.n).toBe(1);
});

describe("without the held_alerts table", () => {
  const scratch = `${new URL(TEST_DATABASE_URL).pathname.slice(1).replace(/_test$/, "")}_noqueue_test`;
  const at = (name: string) => TEST_DATABASE_URL.replace(/\/[^/?#]*(?=(\?|#|$))/, `/${name}`);
  const admin = async (...statements: string[]) => {
    const sql = postgres(at("muninn"), { max: 1, onnotice: () => {} });
    for (const s of statements) await sql.unsafe(s);
    await sql.end();
  };
  beforeAll(async () => {
    await admin(`DROP DATABASE IF EXISTS ${scratch}`, `CREATE DATABASE ${scratch}`);
    const sql = postgres(at(scratch), { max: 1, onnotice: () => {} });
    await sql.unsafe(await Bun.file(new URL("../../db/init.sql", import.meta.url)).text());
    await sql`DROP TABLE held_alerts`;
    await sql.end();
  });
  afterAll(() => admin(`DROP DATABASE IF EXISTS ${scratch}`));

  for (const [name, bot] of [["on", ON], ["off", OFF]] as const) {
    test(`switch ${name}: the briefing, the goal and the watcher's alert all go out`, async () => {
      await closeDb();
      initDb({ databaseUrl: at(scratch) } as Config);
      try {
        await getDb()`TRUNCATE watchers, scheduled_tasks, goals, messages CASCADE`;
        await dueWork();
        await runSchedulerTick(api, config, bot);
        expect(sent.map((s) => s.text)).toEqual(["Invented briefing", expect.stringContaining("Invented reminder"), expect.stringContaining("Invented news")]);
        // The tick runs its watchers whatever the step met.
        await saveMessage({ userId: USER, botName: bot.name, role: "user", content: "still writable" });
      } finally {
        await replaceTestDbPool();
      }
    });
  }
});
