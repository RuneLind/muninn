/**
 * The digest step inside a whole scheduler tick, on the test database with a fake Telegram and an
 * invented model: its place in the tick, its trace, and a database without the queue table.
 *
 * Own `bun test` process: `mock.module` on the connector, Haiku, embeddings and a checker.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, setDefaultTimeout, setSystemTime, spyOn, test } from "bun:test";
import { GrammyError, type Api } from "grammy";
import postgres from "postgres";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import type { AlertToHold } from "../db/held-alerts.ts";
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
  checkEmail: async () => ({ alerts: [{ id: "u1", source: "email", summary: "Invented urgent mail", urgency: "high" }], coveredFrom: null, mailsFound: null }),
}));
const x = await import("../watchers/x.ts");
let xDeadSource = false; // an alert that goes at once, beside the block that is held
let xRuns = 0; // a block's id is made from the clock, so it is new on every run
mock.module("../watchers/x.ts", () => ({
  ...x,
  checkX: async () => [
    { id: `x-digest-${++xRuns}`, source: "x", summary: "Invented block", urgency: "medium", trackingIds: ["post1"] },
    ...(xDeadSource ? [{ id: "dead", source: "watcher-health", summary: "Invented dead source", urgency: "high" }] : []),
  ],
}));

const { runSchedulerTick } = await import("./runner.ts");
const { closeDb, getDb, initDb } = await import("../db/client.ts");
const heldAlerts = await import("../db/held-alerts.ts");
const { saveGoal } = await import("../db/goals.ts");
const { saveScheduledTask, getScheduledTaskById } = await import("../db/scheduled-tasks.ts");
const watchersDb = await import("../db/watchers.ts");
const { saveWatcher, getWatcherById } = watchersDb;
const { saveMessage } = await import("../db/messages.ts");
const { getRecentTraces, getTraceFilterOptions } = await import("../db/traces.ts");

setupTestDb();

const USER = "4242";
const SLOT = Date.parse("2026-06-10T08:00:00+02:00");
const config = { claudeModel: "m", claudeTimeoutMs: 1000 } as unknown as Config;
const ON = { name: "harbourbot", dir: "/nonexistent", persona: "", alertDigest: { slots: ["08:00"] } } as unknown as BotConfig;
const OFF = { ...ON, alertDigest: undefined } as BotConfig;

let sent: { text: string; silent: boolean }[];
/** Set: the next send waits for it. */
let gate: Promise<void> | null;
/** What Telegram does with the next sends, in order: an error, or null to accept. */
let answers: (Error | null)[];
const api = {
  sendMessage: async (_: string, text: string, opts?: { disable_notification?: boolean }) => {
    const refusal = answers.shift();
    if (refusal) throw refusal;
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
  answers = [];
  setSystemTime(new Date(SLOT + 30_000)); // JavaScript's clock only; the database keeps the real one
});
afterEach(() => {
  setSystemTime();
});

async function holdOne(over: Partial<AlertToHold> = {}): Promise<void> {
  const w = { ...makeWatcher({ userId: USER, botName: "harbourbot", type: "news" }) };
  const id = await saveWatcher(w);
  await getDb()`UPDATE watchers SET enabled = false WHERE id = ${id}`;
  await heldAlerts.holdAlerts({ ...w, id }, [{ id: "a1", summary: "Berth a1", urgency: "low", ...over }]);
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

test("a watcher's span counts held alerts with the switch on, and has no such field with it off", async () => {
  const spans = () => getDb()`SELECT attributes FROM traces WHERE name = 'watcher:news' AND duration_ms IS NOT NULL ORDER BY started_at`;
  const counts = { type: "news", watcherName: expect.any(String), alertsFound: 1, alertsSilent: 0, modelCalls: 0 };
  for (const [i, [bot, expected]] of ([[OFF, { ...counts, alertsSent: 1 }], [ON, { ...counts, alertsSent: 0, alertsHeld: 1 }]] as const).entries()) {
    await saveWatcher(makeWatcher({ userId: USER, botName: "harbourbot", type: "news" }));
    await runSchedulerTick(api, config, bot);
    for (let n = 0; n < 100 && (await spans()).length <= i; n++) await Bun.sleep(20);
    expect((await spans())[i]!.attributes).toEqual(expected);
  }
});

test("with the switch on, the span of a run that holds nothing says 0", async () => {
  await saveWatcher({ ...makeWatcher({ userId: USER, botName: "harbourbot" }), type: "email" });
  await runSchedulerTick(api, config, ON);
  const span = () => getDb()`SELECT attributes FROM traces WHERE name = 'watcher:email' AND duration_ms IS NOT NULL`;
  for (let n = 0; n < 100 && (await span()).length === 0; n++) await Bun.sleep(20);
  expect((await span())[0]!.attributes).toMatchObject({ alertsSent: 1, alertsHeld: 0 });
});

test("a tick that starts after a sleep says so, and the next one does not", async () => {
  const ticks = async (): Promise<unknown[]> =>
    (await getDb()`SELECT attributes FROM traces WHERE name = 'scheduler_tick' AND duration_ms IS NOT NULL ORDER BY created_at`).map((r) => r.attributes);
  const bot = { ...OFF, name: "sleepybot" } as BotConfig; // its own, so no earlier tick is compared with
  const tick = async (n: number) => {
    await saveWatcher(makeWatcher({ userId: USER, botName: "sleepybot", type: "news" }));
    await runSchedulerTick(api, config, bot);
    for (let i = 0; i < 100 && (await ticks()).length < n; i++) await Bun.sleep(20);
  };
  await tick(1);
  setSystemTime(new Date(Date.now() + 3_600_000));
  await tick(2);
  await tick(3);
  expect(await ticks()).toEqual([{}, { sleptBeforeMs: expect.closeTo(3_600_000, -4) }, {}]);
});

test.each(["the bot's first tick", "a later one"])("a sleep while a tick looks for work is on that tick: %s", async (which) => {
  const first = which === "the bot's first tick";
  const bot = { ...OFF, name: first ? "newbot" : "drowsybot" } as BotConfig;
  if (!first) await runSchedulerTick(api, config, bot);
  await saveWatcher(makeWatcher({ userId: USER, botName: bot.name, type: "news" }));
  const ended = runSchedulerTick(api, config, bot);
  setSystemTime(new Date(Date.now() + 3_600_000));
  await ended;
  const span = () => getDb()`SELECT attributes FROM traces WHERE name = 'scheduler_tick' AND duration_ms IS NOT NULL`;
  for (let i = 0; i < 100 && (await span()).length === 0; i++) await Bun.sleep(20);
  expect((await span()).map((r) => r.attributes)).toEqual([{ sleptBeforeMs: expect.closeTo(3_600_000, -4) }]);
});

describe("the sleep count between ticks", () => {
  /** Ticks with work, by bot, and the attributes their spans ended with. */
  const spans = async (): Promise<unknown[][]> =>
    (await getDb()`SELECT bot_name, attributes FROM traces WHERE name = 'scheduler_tick' AND duration_ms IS NOT NULL ORDER BY created_at`).map((r) => [r.bot_name, r.attributes]);
  async function workTick(name: string): Promise<void> {
    await saveWatcher(makeWatcher({ userId: USER, botName: name, type: "news" }));
    const before = (await spans()).length;
    await runSchedulerTick(api, config, { ...OFF, name } as BotConfig);
    for (let i = 0; i < 100 && (await spans()).length === before; i++) await Bun.sleep(20);
  }
  const sleepAnHour = () => setSystemTime(new Date(Date.now() + 3_600_000));
  const slept = { sleptBeforeMs: expect.closeTo(3_600_000, -4) };

  test("an idle tick after the sleep takes the mark with it", async () => {
    await workTick("idlebot");
    sleepAnHour();
    await runSchedulerTick(api, config, { ...OFF, name: "idlebot" } as BotConfig);
    await workTick("idlebot");
    expect(await spans()).toEqual([["idlebot", {}], ["idlebot", {}]]);
  });

  test("a sleep during a tick is on the next one too, from tick start to tick start", async () => {
    await saveWatcher(makeWatcher({ userId: USER, botName: "nightbot", type: "news" }));
    const ended = runSchedulerTick(api, config, { ...OFF, name: "nightbot" } as BotConfig);
    sleepAnHour();
    await ended;
    for (let i = 0; i < 100 && (await spans()).length === 0; i++) await Bun.sleep(20);
    await workTick("nightbot");
    await workTick("nightbot");
    expect(await spans()).toEqual([["nightbot", slept], ["nightbot", slept], ["nightbot", {}]]);
  });

  test("each bot has its own: both are marked after one sleep", async () => {
    await workTick("portbot");
    await workTick("starboardbot");
    sleepAnHour();
    await workTick("portbot");
    await workTick("starboardbot");
    expect((await spans()).slice(2)).toEqual([["portbot", slept], ["starboardbot", slept]]);
  });
});

describe("the digest step's span", () => {
  const refused = (code: number) =>
    new GrammyError("Call to 'sendMessage' failed!", { ok: false, error_code: code, description: `invented ${code}`, parameters: {} }, "sendMessage", {});
  /** The steps' spans once `count` of them have ended: spans are written fire-and-forget. */
  async function spans(count: number): Promise<{ status: string; attributes: unknown }[]> {
    const ended = () => getDb()`SELECT status, attributes FROM traces WHERE name = 'alert_digests' AND duration_ms IS NOT NULL ORDER BY created_at`;
    for (let i = 0; i < 100 && (await ended()).length < count; i++) await Bun.sleep(20);
    return (await ended()).map((r) => ({ status: r.status, attributes: r.attributes }));
  }
  const digestTicks = () => getRecentTraces(10, 0, undefined, "alert_digests");

  test("names a digest-only tick, in the list, the name filter and the type filter", async () => {
    await holdOne();
    await runSchedulerTick(api, config, ON);
    await spans(1);
    await saveWatcher(makeWatcher({ userId: USER, botName: "harbourbot", type: "news" }));
    await runSchedulerTick(api, config, OFF);
    const all = await getRecentTraces(10);
    expect(all.map((t) => t.attributes.workUnits)).toContainEqual(["alert_digests"]);
    expect(all.length).toBe(2);
    expect((await digestTicks()).map((t) => [t.name, t.attributes.workUnits])).toEqual([["scheduler_tick", ["alert_digests"]]]);
    expect((await getTraceFilterOptions()).types).toContain("alert_digests");
  });

  test("stands beside the watcher of the same tick", async () => {
    await holdOne();
    await saveWatcher(makeWatcher({ userId: USER, botName: "harbourbot", type: "news" }));
    await runSchedulerTick(api, config, ON);
    await spans(1);
    expect((await getRecentTraces(10)).map((t) => t.attributes.workUnits)).toEqual([["alert_digests", "watcher:news"]]);
  });

  test("a digest sent", async () => {
    await holdOne();
    await runSchedulerTick(api, config, ON);
    expect(await spans(1)).toEqual([{ status: "ok", attributes: { digests: 1, notices: 0, failed: 0 } }]);
  });

  test("a 403: an error with Telegram's text, and the tick itself stays ok", async () => {
    await holdOne();
    answers = [refused(403)];
    await runSchedulerTick(api, config, ON);
    expect(await spans(1)).toEqual([{ status: "error", attributes: { digests: 0, notices: 0, failed: 1, error: expect.stringContaining("invented 403") } }]);
    expect((await getDb()`SELECT status FROM traces WHERE name = 'scheduler_tick'`).map((r) => r.status)).toEqual(["ok"]);
  });

  test("a refused digest and a refused notice count as two, with both texts", async () => {
    await holdOne({ id: "lost" });
    await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented'`;
    await holdOne();
    answers = [refused(403), refused(400)];
    await runSchedulerTick(api, config, ON);
    expect(await spans(1)).toEqual([{ status: "error", attributes: { digests: 0, notices: 0, failed: 2, error: expect.stringMatching(/invented 403.*\n.*invented 400/) } }]);
  });

  test("two refusals with one text give it once", async () => {
    await holdOne({ id: "lost" });
    await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented'`;
    await holdOne();
    answers = [refused(403), refused(403)];
    await runSchedulerTick(api, config, ON);
    expect(await spans(1)).toEqual([{ status: "error", attributes: { digests: 0, notices: 0, failed: 2, error: expect.stringMatching(/^[^\n]*invented 403[^\n]*$/) } }]);
  });

  test("a digest, then a refused notice; the notice that gets through next time", async () => {
    await holdOne({ id: "lost" });
    await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented'`;
    await holdOne();
    answers = [null, refused(400)];
    await runSchedulerTick(api, config, ON);
    expect(sent.map((s) => s.text)).toEqual([expect.stringContaining("Berth a1")]);
    const refusedNotice = { status: "error", attributes: { digests: 1, notices: 0, failed: 1, error: expect.stringContaining("invented 400") } };
    expect(await spans(1)).toEqual([refusedNotice]);
    await runSchedulerTick(api, config, ON);
    expect(await spans(2)).toEqual([refusedNotice, { status: "ok", attributes: { digests: 0, notices: 1, failed: 0 } }]);
  });

  test("only repeats: nothing sent and no error", async () => {
    const url = "https://example.com/berth";
    await holdOne({ url });
    await runSchedulerTick(api, config, ON);
    await spans(1);
    await holdOne({ id: "again", url });
    await runSchedulerTick(api, config, ON);
    expect((await spans(2))[1]).toEqual({ status: "ok", attributes: { digests: 0, notices: 0, failed: 0 } });
    expect(sent.length).toBe(1);
  });

  test("a notice given up because its send never reported back is a failed one", async () => {
    await holdOne();
    await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented', notice_attempts = 5`;
    await runSchedulerTick(api, config, ON);
    expect(await spans(1)).toEqual([{ status: "error", attributes: { digests: 0, notices: 0, failed: 1, error: expect.stringContaining("never reported back") } }]);
    expect(sent).toEqual([]);
  });

  for (const [what, write] of [["digest", "claimHeldAlerts"], ["notice", "reserveFailureNotice"]] as const) {
    test(`a ${what} the database does not let go out is a failed one`, async () => {
      await holdOne();
      if (what === "notice") await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented'`;
      const away = spyOn(heldAlerts, write).mockRejectedValue(new Error("invented: database away"));
      await runSchedulerTick(api, config, ON);
      away.mockRestore();
      expect(await spans(1)).toEqual([{ status: "error", attributes: { digests: 0, notices: 0, failed: 1, error: "invented: database away" } }]);
    });
  }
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

for (const [type, atOnce] of [["email", "Invented urgent mail"], ["x", "Invented dead source"]] as const) {
  test(`nor one whose send is still under way in the next tick (${type})`, async () => {
    await holdOne();
    await saveWatcher({ ...makeWatcher({ userId: USER, botName: "harbourbot" }), type });
    xDeadSource = true;
    const tickUntilItHangs = async (nth: number) => {
      let answer!: () => void;
      gate = new Promise((resolve) => (answer = resolve));
      const ended = runSchedulerTick(api, config, ON);
      for (let i = 0; i < 200 && sent.length < nth; i++) await Bun.sleep(10);
      return { answer, ended };
    };
    const first = await tickUntilItHangs(1);
    const second = await tickUntilItHangs(2);
    first.answer();
    await first.ended;
    second.answer();
    await second.ended;
    xDeadSource = false;
    expect(sent.map((s) => s.text)).toEqual([expect.stringContaining("Berth a1"), expect.stringContaining(atOnce)]);
    expect((await getDb()`SELECT alert_id FROM held_alerts WHERE watcher_type = 'x'`).length).toBe(type === "x" ? 1 : 0);
  });
}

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
    await sql`DROP TABLE held_alerts CASCADE`;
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
