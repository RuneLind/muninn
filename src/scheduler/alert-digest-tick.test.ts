/**
 * The digest step and the waiting failure alerts inside a whole scheduler tick, on the test database
 * with a fake Telegram and an invented model: their place in the tick, their traces, and a database
 * without the queue table.
 *
 * Own `bun test` process: `mock.module` on the connector, Haiku, embeddings and a checker.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, setDefaultTimeout, setSystemTime, spyOn, test } from "bun:test";
import { configure, reset } from "@logtape/logtape";
import { GrammyError, HttpError, type Api } from "grammy";
import postgres from "postgres";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import type { AlertToHold } from "../db/held-alerts.ts";
import { makeGoal, makeScheduledTask, makeWatcher } from "../test/fixtures.ts";
import { readAlerts } from "../watchers/format-alerts.ts";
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
let newsFails = false;
/** Set: the next news check waits for it. */
let newsGate: Promise<void> | null = null;
mock.module("../watchers/news.ts", () => ({
  ...news,
  checkNews: async () => {
    const wait = newsGate;
    newsGate = null;
    await wait;
    if (newsFails) throw new Error("invented: no news");
    return [{ id: "n1", source: "news", summary: "Invented news", urgency: "low" }];
  },
}));
const committer = await import("../watchers/wiki-committer.ts");
mock.module("../watchers/wiki-committer.ts", () => ({
  ...committer,
  checkWikiCommitter: async () => {
    throw new Error("invented: no commits");
  },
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

const { runSchedulerTick, waitForPendingTicks } = await import("./runner.ts");
const { LATE_SEND_WAIT_MS, botsSendingLateAlerts } = await import("../watchers/run-health.ts");
const { closeDb, getDb, initDb } = await import("../db/client.ts");
const heldAlerts = await import("../db/held-alerts.ts");
const { saveGoal } = await import("../db/goals.ts");
const { saveScheduledTask, getScheduledTaskById } = await import("../db/scheduled-tasks.ts");
const watchersDb = await import("../db/watchers.ts");
const { saveWatcher, getWatcherById } = watchersDb;
const settingsDb = await import("../db/user-settings.ts");
const { activityLog } = await import("../observability/activity-log.ts");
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
/** What Telegram does with the next sends, in order: an error, or null to accept. A promise is an answer that is long in coming. */
let answers: (Error | null | Promise<Error | null>)[];
let tries: number;
const api = {
  sendMessage: async (_: string, text: string, opts?: { disable_notification?: boolean }) => {
    tries++;
    const refusal = await answers.shift();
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
  [tries, newsFails, newsGate] = [0, false, null];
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
  const spans = () => getDb()`SELECT attributes FROM traces WHERE name = 'watcher:news' AND duration_ms IS NOT NULL ORDER BY created_at`;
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

const refusedBy = (code: number, retryAfter?: number) =>
  new GrammyError("Call to 'sendMessage' failed!", { ok: false, error_code: code, description: `invented ${code}`, parameters: { retry_after: retryAfter } }, "sendMessage", {});

describe("an alert that a watcher failed and that did not get out", () => {
  const HOUR = 3_600_000;
  /** How a text ends that does not say that the watcher has worked since. */
  const END = "assume anything it watches has gone unreported since then\\.$";
  const DAILY = 24 * HOUR;
  const noNetwork = () => new HttpError("Network request for 'sendMessage' failed!", new Error("invented"));
  // A bot of its own for each test: what waits outlives one.
  let bot: BotConfig;
  let n = 0;
  let activity: string[];
  let stop: () => void;
  beforeEach(() => {
    bot = { ...OFF, name: `failbot${++n}` } as BotConfig;
    activity = [];
    stop = activityLog.subscribe((e) => activity.push(e.text));
  });
  /** The process's own clock, until the test ends. */
  let own: { mockRestore: () => void } | undefined;
  const ownClock = (read: () => number) => (own = spyOn(performance, "now").mockImplementation(read));
  afterEach(() => {
    stop();
    own?.mockRestore();
  });

  const news = (intervalMs = DAILY) => saveWatcher(makeWatcher({ userId: USER, botName: bot.name, name: "Harbour news", type: "news", intervalMs }));
  const pier = (userId: string, name: string) => saveWatcher(makeWatcher({ userId, botName: bot.name, name, type: "news", intervalMs: DAILY }));
  const minutes = async (count: number, who = bot) => {
    for (let i = 0; i < count; i++) {
      setSystemTime(new Date(Date.now() + 60_000));
      await runSchedulerTick(api, config, who);
    }
  };
  /** A tick in which the watcher is due and its check fails, or works. */
  const runs = async (id: string, fails: boolean, who = bot) => {
    newsFails = fails;
    await getDb()`UPDATE watchers SET last_run_at = now() - interval '2 days' WHERE id = ${id}`;
    await minutes(1, who);
  };
  /** The same for the Run button. */
  const byHand = async (id: string, fails = true) => {
    await getDb()`UPDATE watchers SET force_next_run = true WHERE id = ${id}`;
    await runs(id, fails);
  };
  const quietFrom22 = () => settingsDb.upsertUserSettings(USER, { quietStart: 22, quietEnd: 7, timezone: "Europe/Oslo" });
  const at2158 = SLOT + 13 * HOUR + 58 * 60_000;
  const healthIds = async (id: string) => (await getWatcherById(id))!.lastNotifiedIds.filter((i) => i.startsWith("watcher-health:"));
  const texts = () => sent.map((s) => s.text).filter((t) => t.includes("Watcher failing"));
  const spans = async (name: string, count: number) => {
    const ended = () => getDb()`SELECT status, attributes FROM traces WHERE name = ${name} AND duration_ms IS NOT NULL ORDER BY created_at`;
    for (let i = 0; i < 100 && (await ended()).length < count; i++) await Bun.sleep(20);
    return (await ended()).map((r) => ({ status: r.status, ...r.attributes }));
  };

  test("goes out once when Telegram is back, is recorded, and then costs no query", async () => {
    const id = await news();
    answers = [noNetwork(), noNetwork(), noNetwork()];
    await runs(id, true);
    await minutes(2);
    expect([tries, texts(), await healthIds(id)]).toEqual([3, [], []]);
    await minutes(1);
    expect([texts().length, (await healthIds(id)).length]).toEqual([1, 1]);
    expect(texts()[0]).toMatch(new RegExp(`This message is late: it was written on 10 Jun 08:01, when the watcher failed\\.\n[\\s\\S]*has failed <b>1 run</b>[\\s\\S]*${END}`));
    expect(activity).toEqual([expect.stringContaining("escalation not delivered"), 'Watcher "Harbour news" escalated late: 1 failure alert(s) sent']);
    expect(await spans("failure_alerts", 3)).toEqual([
      { status: "error", alertsSent: 0, failed: 1, error: expect.stringContaining("Network request") },
      { status: "error", alertsSent: 0, failed: 1, error: expect.stringContaining("Network request") },
      { status: "ok", alertsSent: 1, failed: 0 },
    ]);
    const settings = spyOn(settingsDb, "getUserSettings");
    await minutes(3);
    await runs(id, true); // the same episode: told already
    expect([tries, settings.mock.calls.length]).toEqual([4, 1]); // the one is the watcher's own run
    settings.mockRestore();
  });

  test("says that the watcher works again, and when", async () => {
    const id = await news(HOUR);
    answers = [refusedBy(403), refusedBy(403)];
    for (let i = 0; i < 3; i++) await runs(id, true);
    await runs(id, false); // the retry before this run is refused
    await minutes(1);
    expect(texts()).toEqual([expect.stringMatching(/written on 10 Jun 08:03,[\s\S]*3 runs in a row[\s\S]*\nThe watcher has worked again since, on 10 Jun 08:04\.$/)]);
    await minutes(3);
    expect(texts().length).toBe(1);
  });

  test("says so when it worked and then failed again", async () => {
    const id = await news(HOUR);
    answers = [noNetwork(), noNetwork()];
    for (let i = 0; i < 3; i++) await runs(id, true);
    await runs(id, false);
    answers = [noNetwork()];
    await runs(id, true);
    await minutes(1);
    expect(texts()).toEqual([expect.stringMatching(/The watcher has worked again since, on 10 Jun 08:04\. Its latest run failed again\.$/)]);
  });

  describe("is read from top to bottom:", () => {
    const LATE = "This message is late: it was written on 10 Jun 08:01, when the watcher failed.";
    const FAILED = "⚠️ **Watcher failing** — `Harbour news` has failed **1 run** and last completed a run 1h ago.\ninvented: no news";
    const STILL = "It is still scheduled and still retrying — but assume anything it watches has gone unreported since then.";
    /** The alert waits since 08:01, after a run that worked an hour before. */
    const waits = async () => {
      const id = await news();
      setSystemTime(new Date(SLOT - HOUR));
      await runs(id, false);
      setSystemTime(new Date(SLOT + 30_000));
      answers = [noNetwork()];
      await runs(id, true);
      return id;
    };
    /** The stored message: as it was sent, before Telegram's own marks. */
    const message = async () => {
      const rows = await getDb()`SELECT content FROM messages WHERE bot_name = ${bot.name} AND source = 'watcher:health'`;
      expect([rows.length, texts().length]).toEqual([1, 1]);
      return rows[0]!.content as string;
    };
    const reads = async (...lines: string[]) => {
      const text = await message();
      expect(text).toBe(`\u{1F4F0} **Harbour news**\n \u{1F534} ${lines.join("\n")}`);
      expect(readAlerts(text)).toEqual([{ urgency: "high", text: lines.join("\n") }]);
    };

    test("sent at once", async () => {
      const id = await news();
      setSystemTime(new Date(SLOT - HOUR));
      await runs(id, false);
      setSystemTime(new Date(SLOT + 30_000));
      await runs(id, true);
      await reads(FAILED, STILL);
    });

    test("late", async () => {
      await waits();
      await minutes(1);
      await reads(LATE, FAILED, STILL);
    });

    test("late, and the watcher has a new name", async () => {
      const id = await waits();
      await getDb()`UPDATE watchers SET name = 'Pier news' WHERE id = ${id}`;
      await minutes(1);
      await reads(LATE, FAILED, STILL);
      expect((await healthIds(id))[0]).toStartWith("watcher-health:Harbour news:");
      expect(activity.at(-1)).toBe('Watcher "Harbour news" escalated late: 1 failure alert(s) sent');
    });

    test("late, and the watcher has worked again", async () => {
      const id = await waits();
      answers = [noNetwork()];
      await runs(id, false);
      await minutes(1);
      await reads(LATE, FAILED, "The watcher has worked again since, on 10 Jun 08:02.");
    });

    test("late, and the watcher has worked again and then failed", async () => {
      const id = await waits();
      await getDb()`UPDATE watchers SET interval_ms = ${HOUR} WHERE id = ${id}`; // one failure is no new alert
      answers = [noNetwork()];
      await runs(id, false);
      answers = [noNetwork()];
      await runs(id, true);
      await minutes(1);
      await reads(LATE, FAILED, "The watcher has worked again since, on 10 Jun 08:02. Its latest run failed again.");
    });

    test("late, and the watcher's state cannot be read", async () => {
      await waits();
      await getDb()`ALTER TABLE watcher_snapshots RENAME TO watcher_snapshots_away`;
      try {
        await minutes(5);
      } finally {
        await getDb()`ALTER TABLE watcher_snapshots_away RENAME TO watcher_snapshots`;
      }
      await reads(LATE, FAILED, STILL, "Whether it has worked again since could not be read.");
    });
  });

  test("waits out the owner's quiet hours, with no work at night", async () => {
    const id = await news();
    answers = [noNetwork()];
    setSystemTime(new Date(at2158));
    await quietFrom22();
    await runs(id, true);
    await minutes(5);
    setSystemTime(new Date(SLOT + 22 * HOUR + 58 * 60_000)); // 06:58
    await minutes(1);
    expect(tries).toBe(1);
    expect((await spans("scheduler_tick", 1)).length).toBe(1);
    await minutes(1);
    expect([tries, texts().length, (await healthIds(id)).length]).toEqual([2, 1, 1]);
  });

  test("waits for the morning when the first failure is in the quiet hours", async () => {
    const id = await saveWatcher({ ...makeWatcher({ userId: USER, botName: bot.name, name: "Commits", intervalMs: DAILY }), type: "wiki-committer" });
    await quietFrom22();
    setSystemTime(new Date(at2158 + HOUR));
    await runs(id, true);
    expect([tries, activity]).toEqual([0, [expect.stringContaining("escalation not delivered")]]);
    setSystemTime(new Date(SLOT + 23 * HOUR)); // 07:00
    await minutes(1);
    expect([tries, texts().length, (await healthIds(id)).length]).toEqual([1, 1, 1]);
  });

  test("is sent by its own bot only", async () => {
    const id = await news();
    answers = [noNetwork()];
    await runs(id, true);
    await minutes(3, { ...bot, name: `${bot.name}-other` } as BotConfig);
    expect(tries).toBe(1);
    await minutes(1);
    expect([tries, texts().length]).toEqual([2, 1]);
  });

  test("goes out by Oslo's clock when the owner's time zone does not exist", async () => {
    await settingsDb.upsertUserSettings(USER, { quietStart: 22, quietEnd: 7, timezone: "Harbour/Nowhere" });
    const id = await news();
    answers = [noNetwork()];
    setSystemTime(new Date(at2158));
    await runs(id, true);
    setSystemTime(new Date(at2158 + HOUR));
    await minutes(1);
    expect([tries, texts()]).toEqual([1, []]);
    setSystemTime(new Date(SLOT + 23 * HOUR)); // 07:00
    await minutes(1);
    expect(texts()).toEqual([expect.stringContaining("written on 10 Jun 21:59,")]);
  });

  test.each(["switched off", "told of its news by another tick"])("a due watcher that is %s during the late send does not tell it", async (what) => {
    const late = await news();
    answers = [noNetwork()];
    await runs(late, true);
    newsFails = false;
    const due = await pier(USER, "Pier news");
    let answer!: (refusal: null) => void;
    answers = [new Promise((resolve) => (answer = resolve))];
    const ended = minutes(1);
    for (let i = 0; i < 400 && tries < 2; i++) await Bun.sleep(5);
    if (what === "switched off") await watchersDb.toggleWatcher(due, false);
    else await watchersDb.addNotifiedIds(due, ["n1"]);
    answer(null);
    await ended;
    expect([tries, texts().length, sent.length]).toEqual([2, 1, 1]);
  });

  describe("and whose watcher is run by hand in the quiet hours", () => {
    /** The alert is refused at 21:59, and the next tick is at 23:00. */
    const waitsSinceTheEvening = async (refusal: Error) => {
      const id = await news();
      setSystemTime(new Date(at2158));
      await quietFrom22();
      answers = [refusal];
      await runs(id, true);
      setSystemTime(new Date(at2158 + HOUR + 60_000));
      activity = [];
      return id;
    };
    const untilMorning = async () => {
      setSystemTime(new Date(SLOT + 23 * HOUR)); // 07:00
      await minutes(1);
    };

    test("goes out at once with the newest text, and once", async () => {
      const id = await waitsSinceTheEvening(noNetwork());
      await byHand(id);
      expect([tries, texts()]).toEqual([2, [expect.stringMatching(/^(?![\s\S]*This message is late)[\s\S]*has failed <b>2 runs in a row<\/b>/)]]);
      expect((await healthIds(id)).length).toBe(1);
      await byHand(id);
      await byHand(id);
      await untilMorning();
      expect([tries, activity]).toEqual([2, ['Watcher "Harbour news" escalated: 1 failure alert(s) sent']]);
    });

    test("waits on when that send gets no answer", async () => {
      const id = await waitsSinceTheEvening(noNetwork());
      answers = [noNetwork()];
      await byHand(id);
      await minutes(3);
      expect([tries, texts(), activity]).toEqual([2, [], [expect.stringContaining("escalation not delivered")]]);
      await untilMorning();
      expect(texts()).toEqual([expect.stringMatching(new RegExp(`written on 10 Jun 23:00,[\\s\\S]*2 runs in a row[\\s\\S]*${END}`))]);
    });

    test("is given up when that send is the fifth refusal", async () => {
      const id = await waitsSinceTheEvening(refusedBy(403));
      answers = Array.from({ length: 4 }, () => refusedBy(403));
      for (let i = 0; i < 4; i++) await byHand(id);
      await untilMorning();
      expect([tries, texts()]).toEqual([5, []]);
    });

    test("waits on while Telegram has asked for a wait", async () => {
      const id = await waitsSinceTheEvening(refusedBy(429, 2 * 3600));
      await byHand(id);
      expect(tries).toBe(1);
      await untilMorning();
      expect(texts().length).toBe(1);
    });

    test("waits on for an ordinary run of a type that runs in them", async () => {
      const id = await saveWatcher({ ...makeWatcher({ userId: USER, botName: bot.name, name: "Commits", intervalMs: DAILY }), type: "wiki-committer" });
      setSystemTime(new Date(at2158));
      await quietFrom22();
      answers = [noNetwork()];
      await runs(id, true);
      await minutes(1);
      await runs(id, true);
      expect(activity).toEqual([expect.stringContaining("1 in a row, escalation not delivered"), expect.stringContaining("2 in a row, escalation not delivered")]);
      expect(tries).toBe(1);
    });
  });

  test("is tried once in a tick, also when its watcher is run by hand by day", async () => {
    const id = await news();
    answers = Array.from({ length: 3 }, noNetwork);
    await runs(id, true);
    await byHand(id);
    expect(tries).toBe(2);
    await runs(id, true);
    expect(tries).toBe(3);
    await minutes(1);
    expect([tries, texts().length]).toEqual([4, 1]);
  });

  describe("and whose watcher's state cannot be read", () => {
    let away = false;
    const unreadable = async () => {
      await getDb()`ALTER TABLE watcher_snapshots RENAME TO watcher_snapshots_away`;
      away = true;
    };
    const readable = async () => {
      if (away) await getDb()`ALTER TABLE watcher_snapshots_away RENAME TO watcher_snapshots`;
      away = false;
    };
    afterEach(readable);
    const workedAgain = async () => {
      const id = await news();
      answers = [noNetwork(), noNetwork()];
      await runs(id, true);
      await runs(id, false);
      return id;
    };

    test("waits for the next tick, and then says that it works again", async () => {
      await workedAgain();
      await unreadable();
      await minutes(1);
      expect([tries, texts()]).toEqual([3, []]); // the third is the news of the run that worked
      expect((await spans("failure_alerts", 2))[1]).toEqual({ status: "error", alertsSent: 0, failed: 1, error: expect.stringContaining("watcher_snapshots") });
      await readable();
      await minutes(1);
      expect(texts()).toEqual([expect.stringMatching(/The watcher has worked again since, on 10 Jun 08:02\.$/)]);
    });

    test("goes out at the fifth read that fails, and says so", async () => {
      const id = await workedAgain();
      await unreadable();
      await minutes(4);
      expect(texts()).toEqual([]);
      await minutes(1);
      expect(texts()).toEqual([expect.stringMatching(/written on 10 Jun 08:01,[\s\S]*\nWhether it has worked again since could not be read\.$/)]);
      expect((await healthIds(id)).length).toBe(1);
    });

    test("counts the failed reads on when the watcher fails again meanwhile", async () => {
      const id = await workedAgain();
      await unreadable();
      await minutes(2);
      await runs(id, true);
      await minutes(1);
      expect(texts()).toEqual([]);
      await minutes(1);
      expect(texts().length).toBe(1);
    });

    test("is left waiting by an ordinary run, and sent by one by hand", async () => {
      const id = await news();
      answers = [noNetwork()];
      await runs(id, true);
      await unreadable();
      await runs(id, true);
      expect([tries, texts()]).toEqual([1, []]);
      await byHand(id);
      expect([tries, texts().length]).toEqual([2, 1]);
    });

    test("counts only reads that fail in a row", async () => {
      await workedAgain();
      await unreadable();
      await minutes(4);
      await readable();
      answers = [noNetwork()];
      await minutes(1);
      await unreadable();
      await minutes(4);
      expect([tries, texts()]).toEqual([4, []]);
      await readable();
      await minutes(1);
      expect(texts().length).toBe(1);
    });
  });

  test("waits the 90 seconds that a 429 asks for", async () => {
    const id = await news();
    answers = [refusedBy(429, 90)];
    await runs(id, true);
    const settings = spyOn(settingsDb, "getUserSettings");
    await minutes(1);
    expect([tries, settings.mock.calls.length]).toEqual([1, 0]);
    settings.mockRestore();
    await minutes(1);
    expect([tries, texts().length]).toEqual([2, 1]);
  });

  test("is given up after five refusals, and 429, 5xx and no answer are none", async () => {
    const id = await news();
    answers = [noNetwork(), refusedBy(502), refusedBy(429), ...Array.from({ length: 5 }, () => refusedBy(403))];
    await runs(id, true);
    await minutes(12);
    expect([tries, texts(), await healthIds(id)]).toEqual([8, [], []]);
  });

  test("is not tried a second time in the tick of its fifth refusal when its watcher fails again in it", async () => {
    const id = await news();
    answers = Array.from({ length: 5 }, () => refusedBy(403));
    await runs(id, true);
    await minutes(3);
    await runs(id, true);
    expect([tries, texts(), activity.at(-1)]).toEqual([5, [], expect.stringContaining("escalation not delivered")]);
    await minutes(1);
    expect([tries, texts()]).toEqual([6, [expect.stringMatching(/written on 10 Jun 08:05,[\s\S]*2 runs in a row/)]]);
  });

  test("of a new episode goes out in the tick that has tried the one before it", async () => {
    const id = await news();
    answers = [noNetwork(), noNetwork()];
    await runs(id, true);
    await runs(id, false);
    answers = [noNetwork()];
    await runs(id, true);
    expect([tries, texts()]).toEqual([5, [expect.not.stringContaining("This message is late")]]);
  });

  test.each(["deleted", "switched off"])("is dropped when its watcher is %s", async (how) => {
    const id = await news();
    answers = [noNetwork(), noNetwork()];
    await runs(id, true);
    await minutes(1);
    if (how === "deleted") await watchersDb.deleteWatcher(id);
    else await watchersDb.toggleWatcher(id, false);
    await minutes(3);
    await watchersDb.toggleWatcher(id, true);
    await minutes(1);
    expect([tries, texts()]).toEqual([2, []]);
  });

  test("does not wait for the slot of a bot whose alerts are held", async () => {
    const slots = { ...ON, name: bot.name } as BotConfig;
    const id = await news();
    answers = [noNetwork()];
    await runs(id, true, slots);
    await minutes(1, slots);
    expect([texts().length, sent[0]!.silent, (await getDb()`SELECT 1 FROM held_alerts`).length]).toEqual([1, false, 0]);
  });

  test("is one message about the newest failure when the watcher fails again meanwhile", async () => {
    const id = await news();
    answers = [noNetwork(), noNetwork()];
    await runs(id, true);
    await runs(id, true); // the same episode
    await minutes(2);
    expect(texts()).toEqual([expect.stringMatching(new RegExp(`written on 10 Jun 08:02,[\\s\\S]*2 runs in a row[\\s\\S]*${END}`))]);
  });

  test("gives way to the alert of a new episode, and a wait Telegram asked for still holds", async () => {
    const id = await news();
    answers = [refusedBy(429, 200)];
    await runs(id, true);
    await runs(id, false);
    await runs(id, true);
    expect([tries, texts()]).toEqual([2, []]); // the alert, and the news of the run that worked
    await minutes(3);
    expect(texts()).toEqual([expect.stringMatching(/written on 10 Jun 08:03,/)]);
  });

  test("is not told twice when its id could not be written", async () => {
    const id = await news();
    answers = [noNetwork()];
    await runs(id, true);
    const write = spyOn(watchersDb, "addNotifiedIds").mockRejectedValueOnce(new Error("invented"));
    await minutes(1);
    expect([write.mock.calls.length, texts().length, await healthIds(id)]).toEqual([1, 1, []]);
    write.mockRestore();
    await runs(id, true);
    expect([texts().length, (await healthIds(id)).length]).toEqual([1, 1]);
  });

  test("is not told twice by a run that began before it went out", async () => {
    const id = await news();
    answers = [noNetwork(), noNetwork()];
    await runs(id, true);
    let go!: () => void;
    newsGate = new Promise((resolve) => (go = resolve));
    const slow = runs(id, true);
    for (let i = 0; i < 200 && newsGate; i++) await Bun.sleep(10);
    await minutes(1);
    expect(texts().length).toBe(1);
    go();
    await slow;
    await runs(id, true);
    expect([texts().length, (await healthIds(id)).length]).toEqual([1, 1]);
  });

  test("is sent once by two ticks that overlap", async () => {
    const id = await news();
    answers = [noNetwork()];
    await runs(id, true);
    let answer!: () => void;
    gate = new Promise((resolve) => (answer = resolve));
    const first = minutes(1);
    for (let i = 0; i < 200 && sent.length === 0; i++) await Bun.sleep(10);
    await minutes(1);
    answer();
    await first;
    await minutes(1);
    expect([tries, (await healthIds(id)).length]).toEqual([2, 1]);
  });

  test.each([
    ["has sent it", null],
    ["is sending it", undefined],
    ["was told to wait", refusedBy(429, 600)],
  ] as const)("is left alone by a slow tick when another one %s since it read the watcher", async (_, ends) => {
    const id = await news();
    answers = [noNetwork()];
    await runs(id, true);
    let go!: () => void;
    const wait = new Promise<void>((resolve) => (go = resolve));
    const read = spyOn(watchersDb, "getWatcherById").mockImplementationOnce(async (w) => {
      const row = await getWatcherById(w);
      await wait;
      return row;
    });
    const slow = minutes(1);
    for (let i = 0; i < 200 && read.mock.calls.length === 0; i++) await Bun.sleep(10);
    let answer!: (refusal: Error | null) => void;
    answers = [new Promise((resolve) => (answer = resolve))];
    const other = minutes(1);
    for (let i = 0; i < 400 && tries < 2; i++) await Bun.sleep(5);
    if (ends !== undefined) {
      answer(ends);
      await other;
    }
    go();
    await slow;
    answer(null);
    await other;
    read.mockRestore();
    expect([tries, texts().length]).toEqual([2, ends ? 0 : 1]);
  });

  test("leaves no line that its send took too long when it did not", async () => {
    const id = await news();
    answers = [noNetwork()];
    await runs(id, true);
    const lines: string[] = [];
    await configure({
      sinks: { capture: (r) => void lines.push(r.rawMessage.toString()) },
      loggers: [{ category: ["muninn", "watchers"], sinks: ["capture"], lowestLevel: "info" }],
      reset: true,
    });
    const real = globalThis.setTimeout;
    let timer: unknown;
    let timeIsUp = () => {};
    const timers = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) => {
      if (ms !== LATE_SEND_WAIT_MS) return real(run, ms);
      timeIsUp = run;
      return (timer = real(() => {}, 0));
    }) as typeof setTimeout);
    const cleared = spyOn(globalThis, "clearTimeout");
    await minutes(1);
    if (!cleared.mock.calls.some(([t]) => t === timer)) timeIsUp();
    timers.mockRestore();
    cleared.mockRestore();
    await reset();
    expect(timer).toBeDefined();
    expect(lines.filter((l) => l.includes("escalation"))).toEqual([expect.stringContaining("failure escalation sent")]);
  });

  describe("and whose late send gets no answer", () => {
    let answer: (refusal: Error | null) => void = () => {};
    afterEach(() => answer(null)); // a test that failed must not leave its send out
    /** One tick whose first send has no answer; it must end all the same. The tick's wait is over as soon as that send is out. */
    const hangs = async (tick: () => Promise<void>) => {
      answers.unshift(new Promise((resolve) => (answer = resolve)));
      const before = tries;
      const real = globalThis.setTimeout;
      let timeIsUp = () => {};
      const timers = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) => {
        if (ms !== LATE_SEND_WAIT_MS) return real(run, ms);
        timeIsUp = run;
        return real(() => {}, 0);
      }) as typeof setTimeout);
      const ended = tick();
      for (let i = 0; i < 1_000 && tries === before; i++) await Bun.sleep(5);
      timeIsUp();
      const inTime = await Promise.race([ended.then(() => true), Bun.sleep(10_000).then(() => false)]);
      timers.mockRestore();
      expect({ inTime, asked: tries > before }).toEqual({ inTime: true, asked: true });
      /** Answer, and let the step that waited for it end. */
      const answerWith = async (refusal: Error | null) => {
        answer(refusal);
        await ended;
        for (let i = 0; i < 1_000 && botsSendingLateAlerts().length > 0; i++) await Bun.sleep(5);
      };
      return answerWith;
    };

    test("does not hold the tick, is not tried again meanwhile, and is recorded when the answer comes", async () => {
      const id = await news();
      answers = [noNetwork()];
      await runs(id, true);
      await saveWatcher(makeWatcher({ userId: USER, botName: bot.name, name: "Mail", type: "email", intervalMs: DAILY }));
      const answerWith = await hangs(() => minutes(1));
      expect(sent.map((s) => s.text)).toEqual([expect.stringContaining("Invented urgent mail")]);
      const settings = spyOn(settingsDb, "getUserSettings");
      await minutes(3);
      expect([tries, settings.mock.calls.length]).toEqual([3, 0]);
      settings.mockRestore();
      const step = async () => (await getDb()`SELECT duration_ms IS NULL AS open, status, attributes FROM traces WHERE name = 'failure_alerts'`).map((r) => ({ open: r.open, status: r.status, ...r.attributes }));
      expect(await step()).toEqual([{ open: true, status: "ok", outlastedTick: true }]);
      await answerWith(null);
      expect([texts().length, (await healthIds(id)).length]).toEqual([1, 1]);
      expect(activity.at(-1)).toBe('Watcher "Harbour news" escalated late: 1 failure alert(s) sent');
      await spans("failure_alerts", 1);
      expect(await step()).toEqual([expect.objectContaining({ open: false, status: "ok", outlastedTick: true, alertsSent: 1, failed: 0 })]);
      await runs(id, true); // the same episode
      expect(texts().length).toBe(1);
    });

    test("a run by hand in the quiet hours does not send a second one beside it", async () => {
      const id = await news();
      setSystemTime(new Date(at2158 - 60_000));
      await quietFrom22();
      answers = [noNetwork()];
      await runs(id, true);
      const answerWith = await hangs(() => minutes(1)); // 21:59
      await minutes(1);
      await byHand(id);
      expect(tries).toBe(2);
      await answerWith(null);
      expect([texts().length, (await healthIds(id)).length]).toEqual([1, 1]);
    });

    test("a shutdown waits for it as for a tick, and for its id to be written", async () => {
      const id = await news();
      answers = [noNetwork()];
      await runs(id, true);
      const answerWith = await hangs(() => minutes(1));
      let over = false;
      const shutdown = waitForPendingTicks(5_000).then(() => (over = true));
      let written!: () => void;
      const wait = new Promise<void>((resolve) => (written = resolve));
      const real = watchersDb.addNotifiedIds;
      const write = spyOn(watchersDb, "addNotifiedIds").mockImplementationOnce(async (w, ids) => (await wait, real(w, ids)));
      const answered = answerWith(null);
      for (let i = 0; i < 200 && write.mock.calls.length === 0; i++) await Bun.sleep(5);
      await Bun.sleep(250); // it looks every 200 ms
      expect([write.mock.calls.length, over]).toEqual([1, false]);
      written();
      await Promise.all([answered, shutdown]);
      write.mockRestore();
      expect((await healthIds(id)).length).toBe(1);
    });

    test.each([
      ["no answer is tried again", () => noNetwork(), [1, 2]],
      ["a 429 waits its time", () => refusedBy(429, 90), [0, 1]],
    ] as const)("when it ends as %s", async (_, refusal, triesAfter) => {
      const id = await news();
      answers = [noNetwork()];
      await runs(id, true);
      const answerWith = await hangs(() => minutes(1));
      await answerWith(refusal());
      answers = [noNetwork(), noNetwork()];
      for (const after of triesAfter) {
        await minutes(1);
        expect(tries).toBe(2 + after);
      }
    });

    test("a refusal that comes late counts towards the five", async () => {
      const id = await news();
      answers = [noNetwork()];
      await runs(id, true);
      const answerWith = await hangs(() => minutes(1));
      await answerWith(refusedBy(403));
      answers = Array.from({ length: 9 }, () => refusedBy(403));
      await minutes(7);
      expect(tries).toBe(6);
    });

    test("the other alerts of the step wait for the next tick", async () => {
      const [id, second] = [await news(), await pier(USER, "Pier news")];
      answers = [noNetwork(), noNetwork()];
      await runs(id, true);
      const answerWith = await hangs(() => minutes(1));
      expect([tries, texts()]).toEqual([3, []]);
      answers = [noNetwork()];
      await minutes(1); // tries the other one
      await answerWith(null);
      expect([tries, texts().length]).toEqual([4, 1]);
      await minutes(1);
      expect([tries, (await healthIds(id)).length, (await healthIds(second)).length]).toEqual([5, 1, 1]);
    });

    test("a shorter wait that it brings does not end a longer one", async () => {
      const id = await news();
      await pier(USER, "Pier news");
      answers = [noNetwork(), noNetwork()];
      await runs(id, true);
      const answerWith = await hangs(() => minutes(1));
      const [wall, awake] = [Date.now(), performance.now()];
      ownClock(() => awake + Date.now() - wall);
      answers = [refusedBy(429, 600)];
      await minutes(1);
      await answerWith(refusedBy(429, 30));
      await minutes(9);
      expect(tries).toBe(4);
      await minutes(1);
      expect([tries, texts().length]).toEqual([6, 2]);
    });

    test.each([
      ["is over by the wall clock", 600, 700],
      ["has less left by the wall clock", 600, 500],
      ["is shorter", 60, 0],
    ])("a wait that %s does not take the place of a new one", async (_, first, jump) => {
      const id = await news();
      await pier(USER, "Pier news");
      answers = [noNetwork(), noNetwork()];
      await runs(id, true);
      const answerWith = await hangs(() => minutes(1));
      answers = [refusedBy(429, first)];
      await minutes(1);
      const [wall, awake] = [Date.now() + jump * 1000, performance.now()];
      setSystemTime(new Date(wall)); // set forward, or the machine slept: its own clock has not moved
      ownClock(() => awake + Date.now() - wall);
      await answerWith(refusedBy(429, 300));
      await minutes(4);
      expect(tries).toBe(4);
      await minutes(1);
      expect([tries, texts().length]).toEqual([6, 2]);
    });

    test.each([["sent", null, 1], ["refused", refusedBy(403), 0]] as const)("when its watcher is deleted meanwhile and it ends as %s", async (_, refusal, arrived) => {
      const id = await news();
      answers = [noNetwork()];
      await runs(id, true);
      const answerWith = await hangs(() => minutes(1));
      await watchersDb.deleteWatcher(id);
      await answerWith(refusal);
      await minutes(2);
      expect([tries, texts().length]).toEqual([2, arrived]);
      const settings = spyOn(settingsDb, "getUserSettings");
      await minutes(1);
      expect(settings.mock.calls.length).toBe(0); // nothing waits any more
      settings.mockRestore();
    });

    test("when a new episode's alert took its place and waits, and it ends as sent", async () => {
      const id = await news();
      answers = [noNetwork()];
      await runs(id, true);
      const answerWith = await hangs(() => minutes(1));
      await runs(id, false);
      answers = [noNetwork()];
      await runs(id, true);
      await answerWith(null);
      await minutes(1);
      expect(texts()).toEqual([expect.stringMatching(/written on 10 Jun 08:01,/), expect.stringMatching(/written on 10 Jun 08:04,/)]);
    });

    test("when a new episode's alert took its place, and a 429 then holds that one", async () => {
      const id = await news();
      answers = [noNetwork()];
      await runs(id, true);
      const answerWith = await hangs(() => minutes(1));
      await runs(id, false);
      answers = [noNetwork()];
      await runs(id, true);
      await answerWith(refusedBy(429, 90));
      const before = tries;
      await minutes(1);
      expect(tries).toBe(before);
      await minutes(1);
      expect(texts()).toEqual([expect.stringMatching(/written on 10 Jun 08:04,/)]);
    });

    test("a failure meanwhile gives the next try its text", async () => {
      const id = await news();
      answers = [noNetwork()];
      await runs(id, true);
      const answerWith = await hangs(() => minutes(1));
      await runs(id, true);
      await answerWith(noNetwork());
      await minutes(1);
      expect(texts()).toEqual([expect.stringMatching(new RegExp(`written on 10 Jun 08:03,[\\s\\S]*2 runs in a row[\\s\\S]*${END}`))]);
    });
  });

  test("a 429 holds all the alerts of that owner, also a later one, and nobody else's", async () => {
    const id = await news();
    await pier(USER, "Pier news");
    answers = Array.from({ length: 5 }, noNetwork);
    await runs(id, true);
    await pier("4343", "Quay news"); // last in the line
    await minutes(1);
    answers = [refusedBy(429, 600)];
    await minutes(1);
    expect([tries, texts()]).toEqual([7, [expect.stringContaining("Quay news")]]);
    await pier(USER, "Dock news");
    await minutes(8);
    expect(tries).toBe(7);
    await minutes(2);
    expect(texts().length).toBe(4);
  });

  test("a failure told before is not called undelivered while the chat must wait", async () => {
    const id = await news();
    await runs(id, true);
    await pier(USER, "Pier news");
    answers = [refusedBy(429, 600)];
    await minutes(1);
    activity = [];
    await runs(id, true);
    expect([tries, activity]).toEqual([2, []]);
  });

  test("a clock set back does not make a 429's wait longer", async () => {
    const id = await news();
    answers = [refusedBy(429, 300)];
    await runs(id, true);
    const awake = performance.now();
    setSystemTime(new Date(Date.now() - 3 * HOUR));
    ownClock(() => awake + 200_000);
    await minutes(1);
    expect(tries).toBe(1);
    ownClock(() => awake + 300_001);
    await minutes(1);
    expect([tries, texts().length]).toEqual([2, 1]);
  });

  test("is not told twice when it goes out while another run stores its failure", async () => {
    const id = await news();
    answers = [noNetwork(), noNetwork()];
    await runs(id, true);
    let go!: () => void;
    newsGate = new Promise((resolve) => (go = resolve));
    const slow = runs(id, true);
    for (let i = 0; i < 200 && newsGate; i++) await Bun.sleep(10);
    const other = postgres(TEST_DATABASE_URL, { max: 1 });
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const lock = other.begin(async (tx) => {
      await tx`LOCK TABLE watcher_snapshots IN SHARE MODE`; // can be read, not written
      go();
      await released;
    });
    const waits = () => getDb()`SELECT 1 FROM pg_locks WHERE NOT granted AND relation = 'watcher_snapshots'::regclass`;
    for (let i = 0; i < 300 && (await waits()).length === 0; i++) await Bun.sleep(10);
    await minutes(1);
    expect(texts().length).toBe(1);
    release();
    await lock;
    await slow;
    await other.end();
    expect(texts().length).toBe(1);
    await runs(id, true);
    expect([texts().length, (await healthIds(id)).length]).toEqual([1, 1]);
  });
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
