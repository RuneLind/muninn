/**
 * The digest step on the real test database with a fake Telegram, on invented alerts. The step's
 * clock is in June and `holdAlerts` stamps the real time, so each alert's `queued_at` is set.
 */
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { GrammyError, HttpError, type Api } from "grammy";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import * as heldAlerts from "../db/held-alerts.ts";
import type { AlertToHold } from "../db/held-alerts.ts";
import { closeDb, getDb, initDb } from "../db/client.ts";
import * as messages from "../db/messages.ts";
import * as scheduledTasks from "../db/scheduled-tasks.ts";
import { saveScheduledTask } from "../db/scheduled-tasks.ts";
import { upsertUserSettings } from "../db/user-settings.ts";
import { deleteWatcher, saveWatcher } from "../db/watchers.ts";
import { activityLog } from "../observability/activity-log.ts";
import { makeScheduledTask, makeWatcher } from "../test/fixtures.ts";
import { replaceTestDbPool, setupTestDb } from "../test/setup-db.ts";
import { TEST_DATABASE_URL } from "../test/test-db-url.ts";
import { failureNotice, hasDigestWork, sendDueDigests } from "./digest-sender.ts";

setupTestDb();

// The quick tries of a failing write wait up to 100 ms each: ten seconds over this file.
const sleep = Bun.sleep;
const noWait = spyOn(Bun, "sleep").mockImplementation(() => sleep(0));
afterAll(() => noWait.mockRestore());

const USER = "4242";
const bot = (over: Partial<BotConfig> = {}) =>
  ({ name: "harbourbot", dir: "/nonexistent", persona: "", alertDigest: { slots: ["08:00", "13:00", "20:00"] }, ...over }) as BotConfig;
const OFF = { alertDigest: undefined };
/** Local time in Oslo; 10 June 2026 is a Wednesday. */
const june = (day: number, clock: string) => Date.parse(`2026-06-${String(day).padStart(2, "0")}T${clock}:00+02:00`);

interface Sent { to: string; text: string; silent: boolean }
let sent: Sent[];
/** What Telegram does with the next sends, in order; then it accepts. */
let refusals: unknown[];
let lastId: number;
let calls: number;
/** The step's clock. A tick sets it; {@link slow} moves it while Telegram has a send. */
let time: number;
const clock = () => time;
/** When each of the next sends ends, in order. */
let slow: number[];
const api = {
  sendMessage: async (to: string, text: string, opts?: { disable_notification?: boolean }) => {
    calls++;
    time = slow.shift() ?? time;
    if (refusals.length > 0) throw refusals.shift();
    sent.push({ to, text, silent: opts?.disable_notification === true });
    return { message_id: ++lastId };
  },
} as unknown as Api;
const refused = (code: number, retryAfter?: number) =>
  new GrammyError(`Call to 'sendMessage' failed!`, { ok: false, error_code: code, description: `invented ${code}`, parameters: { retry_after: retryAfter } }, "sendMessage", {});

let activity: string[];
beforeEach(() => {
  sent = [];
  refusals = [];
  lastId = 700;
  calls = 0;
  slow = [];
  activity = [];
});
afterAll(activityLog.subscribe((e) => activity.push(`${e.type}: ${e.text}`)));

const alert = (id: string, over: Partial<AlertToHold> = {}): AlertToHold => ({ id, summary: `Berth ${id}`, urgency: "low", ...over });
/** Without `queuedAt` the rows keep the time `holdAlerts` gave them. */
async function hold(queuedAt: number | null, ids: (string | AlertToHold)[], over: Parameters<typeof makeWatcher>[0] = {}): Promise<string> {
  const w = { ...makeWatcher({ userId: USER, botName: "harbourbot", name: "Harbour mail", ...over }) };
  const id = await saveWatcher(w);
  const alerts = ids.map((a) => (typeof a === "string" ? alert(a) : a));
  await heldAlerts.holdAlerts({ ...w, id }, alerts);
  if (queuedAt !== null) await getDb()`UPDATE held_alerts SET queued_at = ${new Date(queuedAt)} WHERE watcher_id = ${id}`;
  return id;
}
/** One scheduler tick's use of the step. */
async function tick(now: number, b = bot()): Promise<boolean> {
  time = now;
  const work = await hasDigestWork(b, clock);
  if (work) await sendDueDigests(api, b, clock);
  return work;
}
/** These queue writes fail until the returned function is called. The claim works, so a tick gets
 *  as far as the send, like a database that goes away during it. */
type QueueWrite = "markHeldAlertsSent" | "markHeldAlertsFailed" | "releaseHeldAlerts" | "settleFailureNotice";
function away(...writes: QueueWrite[]): () => void {
  const all: QueueWrite[] = ["markHeldAlertsSent", "markHeldAlertsFailed", "releaseHeldAlerts", "settleFailureNotice"];
  const spies = (writes.length ? writes : all).map((w) => spyOn(heldAlerts, w).mockRejectedValue(new Error("invented: database away")));
  return () => spies.forEach((s) => s.mockRestore());
}
/** Every claim counts as older than ten minutes: no test moves the database clock this far, and a moved
 *  `claimed_at` would be another claim. */
function tenMinutesPass(): () => void {
  const sweep = heldAlerts.failStaleHeldAlerts;
  const spy = spyOn(heldAlerts, "failStaleHeldAlerts").mockImplementation((botName) => sweep(botName, -60_000));
  return () => spy.mockRestore();
}
/** A notice's reservation has run out by the next tick. */
function shortReservations(): () => void {
  const reserve = heldAlerts.reserveFailureNotice;
  const spy = spyOn(heldAlerts, "reserveFailureNotice").mockImplementation((botName, userId, _, ...rest) => reserve(botName, userId, 1, ...rest));
  return () => spy.mockRestore();
}
/** Collect the step's warnings and errors, until `reset()`. */
function logInto(lines: string[]): Promise<void> {
  const sink = (r: LogRecord) => void lines.push(r.message.map(String).join(""));
  return configure({
    reset: true, sinks: { sink },
    loggers: [{ category: ["muninn", "watchers", "digest"], sinks: ["sink"], lowestLevel: "warning" }, { category: ["logtape", "meta"], sinks: [], lowestLevel: "error" }],
  });
}
const rows = () => getDb()`SELECT * FROM held_alerts ORDER BY id`;
const stored = () => getDb()`SELECT * FROM messages ORDER BY created_at`;
const states = async () => (await rows()).map((r) => [r.alert_id, r.sent_at !== null, r.failed_at !== null, r.claimed_at !== null, r.attempts]);

describe("when a digest is due", () => {
  test("nothing before the slot, one message after it, nothing on the next tick", async () => {
    await hold(june(10, "07:30"), ["a1", "a2"]);
    expect(await tick(june(10, "07:59"))).toBe(false);
    expect(await tick(june(10, "08:00"))).toBe(true);
    expect(sent).toEqual([{ to: USER, text: expect.stringContaining("Berth a1"), silent: false }]);
    expect(sent[0]!.text).toContain("Alerts 08:00");
    expect(sent[0]!.text).toContain("Berth a2");
    expect(await tick(june(10, "08:01"))).toBe(false);
    expect(sent.length).toBe(1);

    const [message] = await stored();
    expect(message).toMatchObject({ user_id: USER, bot_name: "harbourbot", role: "assistant", source: "watcher:digest", platform: "telegram", telegram_chat_id: USER, telegram_message_id: "701" });
    expect(message!.thread_id).not.toBeNull();
    expect((await rows()).map((r) => [r.placement, r.message_id])).toEqual([["line", message!.id], ["line", message!.id]]);
    expect(activity).toEqual(["system: Alert digest sent: 2 alert(s)"]);
  });

  test("an alert queued after the slot waits for the next", async () => {
    await hold(june(10, "08:00"), ["late"]);
    await tick(june(10, "12:59"));
    expect(sent).toEqual([]);
    await tick(june(10, "13:00"));
    expect(sent.length).toBe(1);
  });

  test("a slot slept through is sent on waking, and two give one digest, under the later one's time", async () => {
    await hold(june(10, "07:30"), ["morning"]);
    await hold(june(10, "12:30"), ["noon"]);
    await tick(june(10, "16:10"));
    expect(sent.length).toBe(1);
    expect(sent[0]!.text).toContain("Alerts 13:00");
    expect(sent[0]!.text).toMatch(/Berth morning[\s\S]*Berth noon/);
  });

  test("quiet hours hold it; a missed evening goes out when they end, and the morning one follows", async () => {
    await upsertUserSettings(USER, { quietStart: 23, quietEnd: 7, timezone: "Europe/Oslo" });
    await hold(june(10, "19:00"), ["evening"]);
    await hold(june(10, "21:00"), ["night"]);
    for (const [day, clock] of [[10, "23:00"], [11, "06:59"]] as const) expect(await tick(june(day, clock))).toBe(false);
    await tick(june(11, "07:00"));
    expect(sent.map((s) => s.text)).toEqual([expect.stringMatching(/Alerts 20:00[\s\S]*Berth evening/)]);
    expect(sent[0]!.text).not.toContain("night");
    await tick(june(11, "08:00"));
    expect(sent[1]!.text).toMatch(/Alerts 08:00[\s\S]*Berth night/);
  });

  for (const [name, config] of <[string, Partial<BotConfig>][]>[["the key is removed", OFF], ["the slot list is empty", { alertDigest: { slots: [] } }]]) {
    test(`${name}: what is held goes out at once, outside quiet hours, with sound`, async () => {
      await upsertUserSettings(USER, { quietStart: 23, quietEnd: 7, timezone: "Europe/Oslo" });
      await saveScheduledTask(makeScheduledTask({ userId: USER, botName: "harbourbot", taskType: "briefing", scheduleHour: 9, scheduleMinute: 17 }));
      await hold(june(10, "22:50"), ["left over"]);
      expect(await tick(june(11, "06:59"), bot(config))).toBe(false);
      await tick(june(11, "09:17"), bot(config));
      expect(sent).toEqual([{ to: USER, text: expect.stringMatching(/Alerts 09:17[\s\S]*Berth left over/), silent: false }]);
    });
  }

  test("the slot follows the owner's clock on the days it changes", async () => {
    await hold(Date.parse("2026-03-29T05:00:00Z"), ["spring"]);
    expect(await tick(Date.parse("2026-03-29T05:59:00Z"))).toBe(false);
    await tick(Date.parse("2026-03-29T06:00:00Z"));
    await hold(Date.parse("2026-10-25T05:00:00Z"), ["autumn"]);
    expect(await tick(Date.parse("2026-10-25T06:59:00Z"))).toBe(false);
    await tick(Date.parse("2026-10-25T07:00:00Z"));
    expect(sent.length).toBe(2);
  });

  test("an unknown time zone is read as Oslo, not as never", async () => {
    await upsertUserSettings(USER, { quietStart: 23, quietEnd: 7, timezone: "Nowhere/Harbour" });
    await hold(june(10, "07:30"), ["a1"]);
    await tick(june(10, "08:00"));
    expect(sent.length).toBe(1);
  });

  test("two owners get their own digest, each by their own clock, and one's refusal does not touch the other", async () => {
    await upsertUserSettings("77", { timezone: "Europe/London" });
    await hold(june(10, "07:30"), ["oslo"]);
    await hold(june(10, "07:30"), ["london"], { userId: "77" });
    refusals = [refused(403)];
    await tick(june(10, "08:30"));
    expect(sent).toEqual([]);
    await tick(june(10, "09:00"));
    expect(sent.map((s) => [s.to, /Berth (\w+)/.exec(s.text)![1]])).toEqual([[USER, "oslo"], ["77", "london"]]);
  });

  test("two bots keep their own alerts", async () => {
    await hold(june(10, "07:30"), ["mine"]);
    await hold(june(10, "07:30"), ["theirs"], { botName: "otherbot" });
    await tick(june(10, "08:00"));
    expect(sent.map((s) => s.text)).toEqual([expect.not.stringContaining("theirs")]);
    await tick(june(10, "08:00"), bot({ name: "otherbot" }));
    expect(sent.length).toBe(2);
    expect(sent[1]!.text).toContain("theirs");
  });

  test("the result counts every owner: three digests and two notices, one send refused", async () => {
    for (const userId of ["11", "12", "13"]) await hold(june(10, "07:30"), [`d${userId}`], { userId });
    for (const userId of ["14", "15"]) await hold(june(10, "07:30"), [`n${userId}`], { userId });
    await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented' WHERE alert_id LIKE 'n%'`;
    refusals = [refused(403)];
    expect(await sendDueDigests(api, bot(), () => june(10, "08:00"))).toEqual({ digests: 2, notices: 2, failed: 1, error: expect.stringContaining("invented 403") });
    expect(sent.map((s) => s.to)).toEqual(["12", "13", "14", "15"]);
  });

  test("two ticks at once send one digest", async () => {
    await hold(june(10, "07:30"), ["a1", "a2"]);
    await Promise.all(Array.from({ length: 5 }, () => sendDueDigests(api, bot(), () => june(10, "08:00"))));
    expect(sent.length).toBe(1);
  });
});

describe("what a digest lists", () => {
  const post = (id: string, n = id) => alert(id, { headline: `Post ${id}`, url: `https://example.com/${n}` });

  test("only repeats: the rows are closed and nothing is sent", async () => {
    await hold(june(10, "07:30"), [post("first", "p")], { type: "news" });
    await tick(june(10, "08:00"));
    await hold(june(10, "12:30"), [post("again", "p")], { type: "news" });
    await tick(june(10, "13:00"));
    expect(sent.length).toBe(1);
    expect((await rows()).map((r) => r.placement)).toEqual(["line", "repeat"]);
    expect((await stored()).length).toBe(1);
  });

  test("a link listed yesterday is news again", async () => {
    await hold(june(9, "19:00"), [post("first", "p")], { type: "news" });
    await tick(june(9, "20:00"));
    await getDb()`UPDATE held_alerts SET sent_at = ${new Date(june(9, "23:59"))}`;
    await hold(june(10, "07:30"), [post("again", "p")], { type: "news" });
    await tick(june(10, "08:00"));
    expect(sent.length).toBe(2);
  });
});

describe("a story is told once", () => {
  const slots = ["08:00", "13:00", "20:00"];
  const ONCE = bot({ alertDigest: { slots, oncePerStory: true } });
  /** Headlines with the same first word are alike. */
  const byFirstWord = async (text: string) => ["crane", "tide", "berth"].map((w) => Number(text.toLowerCase().startsWith(w)));
  const post = (id: string, headline: string, over: Partial<AlertToHold> = {}) => alert(id, { headline, url: `https://example.com/${id}`, ...over });
  const slot = async (time: string, posts: AlertToHold[], { b = ONCE, embed = byFirstWord as Parameters<typeof sendDueDigests>[3], day = 10, type = "x" as string } = {}) => {
    const now = june(day, time);
    await hold(now - 60_000, posts, { type } as Parameters<typeof makeWatcher>[0]);
    return sendDueDigests(api, b, () => now, embed);
  };
  const placements = async () => (await rows()).map((r) => r.placement);
  /** Move what has been sent to this many days before the 10th at 13:00. */
  const sentDaysAgo = (days: number) => getDb()`UPDATE held_alerts SET sent_at = ${new Date(june(10, "13:00") - days * 86_400_000)}`;
  let logged: string[];
  beforeEach(async () => {
    logged = [];
    await logInto(logged);
  });
  afterEach(() => reset());

  test("another post about it is left out of the next message, with a word", async () => {
    await slot("08:00", [post("a", "Crane is up")]);
    await slot("13:00", [post("b", "Crane now standing"), post("c", "Tide is high")]);
    expect(sent[1]!.text).toContain("Tide is high");
    expect(sent[1]!.text).not.toContain("Crane");
    expect(sent[1]!.text).toEndWith("Left out: 1 story you have had before");
    expect(await placements()).toEqual(["line", "repeat", "line"]);
    expect(logged).toEqual([]);
  });

  test("without the switch it is a line again", async () => {
    await slot("08:00", [post("a", "Crane is up")], { b: bot() });
    await slot("13:00", [post("b", "Crane now standing")], { b: bot() });
    expect(sent[1]!.text).toContain("Crane now standing");
    expect(await placements()).toEqual(["line", "line"]);
  });

  for (const [days, told] of [[6, true], [8, false]] as const) {
    test(`a line from ${days} days ago ${told ? "told" : "no longer counts as telling"} it`, async () => {
      await slot("08:00", [post("a", "Crane is up")]);
      await sentDaysAgo(days);
      await slot("13:00", [post("b", "Crane now standing")]);
      expect(await placements()).toEqual(["line", told ? "repeat" : "line"]);
      expect(sent.length).toBe(told ? 1 : 2);
    });
  }

  for (const placement of ["more", "repeat"]) {
    test(`a post that was only «${placement}» has not told it`, async () => {
      await slot("08:00", [post("a", "Crane is up")]);
      await getDb()`UPDATE held_alerts SET placement = ${placement}`;
      await slot("13:00", [post("b", "Crane now standing")]);
      expect(await placements()).toEqual([placement, "line"]);
    });
  }

  test("only stories told before: nothing is sent and the rows are closed", async () => {
    await slot("08:00", [post("a", "Crane is up")]);
    expect(await slot("13:00", [post("b", "Crane now standing"), post("c", "Crane at last")])).toEqual({ digests: 0, notices: 0, failed: 0 });
    expect(sent.length).toBe(1);
    expect((await states()).map((s) => s.slice(1, 3))).toEqual([[true, false], [true, false], [true, false]]);
  });

  test("no X post due: the model is not asked", async () => {
    let asked = 0;
    const embed = async () => (asked++, [1]);
    await slot("08:00", [post("a", "Crane is up"), post("b", "Tide is high")], { type: "news", embed });
    expect([asked, sent.length]).toEqual([0, 1]);
  });

  /** Two posts about one story and an old one by its link: links alone still find the last. */
  const withoutVectors = async (embed: Parameters<typeof sendDueDigests>[3]) => {
    await slot("08:00", [post("a", "Crane is up")]);
    await sentDaysAgo(2);
    const result = await slot("13:00", [post("b", "Crane now standing"), post("c", "Tide is high"), post("d", "Mast", { url: "https://example.com/a" })], { embed });
    expect(result).toEqual({ digests: 1, notices: 0, failed: 0 });
    expect(sent[1]!.text).toMatch(/Crane now standing[\s\S]*Tide is high[\s\S]*Left out: 1 story/);
    expect(await placements()).toEqual(["line", "line", "line", "repeat"]);
    expect((await states()).map((s) => s.slice(1))).toEqual(Array.from({ length: 4 }, () => [true, false, true, 0]));
  };
  for (const [name, embed] of [["throws", async () => { throw new Error("invented"); }], ["gives null", async () => null]] as const) {
    test(`a model that ${name} costs the comparison, never the message`, async () => {
      await withoutVectors(embed);
      expect(logged).toEqual([expect.stringContaining("links alone")]);
    });
  }

  test("a model that never answers is given up after 20 seconds", async () => {
    const real = globalThis.setTimeout;
    const spy = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...args: []) => real(fn, ms === 20_000 ? 0 : ms, ...args)) as typeof setTimeout);
    await withoutVectors(() => new Promise(() => {})).finally(() => spy.mockRestore());
    expect(logged).toEqual([expect.stringContaining("no answer from the model in 20 s")]);
  });

  test("earlier lines that cannot be read cost their stories, never the message", async () => {
    await slot("08:00", [post("a", "Crane is up")]);
    const read = spyOn(heldAlerts, "listPostsListedSince").mockRejectedValue(new Error("invented"));
    const result = await slot("13:00", [post("b", "Crane now standing")]).finally(() => read.mockRestore());
    expect([result.failed, sent.length, logged]).toEqual([0, 2, [expect.stringContaining("could not be read")]]);
  });
});

describe("the sound", () => {
  const briefing = (over: Parameters<typeof makeScheduledTask>[0] = {}) =>
    saveScheduledTask(makeScheduledTask({ userId: USER, botName: "harbourbot", taskType: "briefing", ...over }));
  const silentAt = async (day: number, clock: string) => {
    await hold(june(day, clock) - 60_000, ["a1"]);
    await tick(june(day, clock));
    return sent.map((s) => s.silent);
  };
  test("none at the briefing's slot, though the briefing has moved its next run", async () => {
    await briefing();
    expect(await silentAt(10, "08:00")).toEqual([true]);
  });
  test("with sound at 13:00", async () => {
    await briefing();
    expect(await silentAt(10, "13:00")).toEqual([false]);
  });
  test("with sound on a Sunday when the briefing is for weekdays", async () => {
    await briefing({ scheduleDays: [1, 2, 3, 4, 5] });
    expect(await silentAt(14, "08:00")).toEqual([false]);
  });
  test("another bot's or owner's briefing does not count", async () => {
    await briefing({ botName: "otherbot" });
    await briefing({ userId: "77" });
    expect(await silentAt(10, "08:00")).toEqual([false]);
  });

  for (const [name, slot, from, to, silent] of [
    ["into a slot whose briefing follows: without", "20:00 the day before", "07:59", "08:01", true],
    ["out of one: with", "08:00", "12:59", "13:02", false],
  ] as const) {
    test(`a step that crosses ${name} sound (due since ${slot})`, async () => {
      await briefing({ userId: "77" });
      await hold(june(9, "19:30"), ["first"]);
      await hold(june(9, "19:30"), ["second"], { userId: "77" });
      slow = [june(10, to)];
      await tick(june(10, from));
      expect(sent.map((s) => [s.to, s.silent])).toEqual([[USER, false], ["77", silent]]);
    });
  }

  // saveScheduledTask refuses such a zone, so only a row changed in the database has one.
  const brokenBriefing = async () => {
    await briefing();
    await getDb()`UPDATE scheduled_tasks SET timezone = 'Nowhere/Harbour'`;
  };
  test("a briefing with an unknown time zone: the digest goes out, with sound", async () => {
    await brokenBriefing();
    expect(await silentAt(10, "08:00")).toEqual([false]);
  });
  test("a broken briefing does not hide a good one after it", async () => {
    await brokenBriefing();
    await briefing({ scheduleMinute: 5 });
    expect(await silentAt(10, "08:00")).toEqual([true]);
  });
  test("the briefings cannot be read: the digest goes out, with sound", async () => {
    await briefing();
    const read = spyOn(scheduledTasks, "getScheduledTasksForUser").mockRejectedValue(new Error("invented"));
    const silent = await silentAt(10, "08:00");
    read.mockRestore();
    expect(silent).toEqual([false]);
  });
});

describe("a database clock that is not this process's", () => {
  /** The database's clock stands at `skew` seconds from this process's, which stands at `at`. */
  const clocks = async (at: number, skew: number) => {
    setSystemTime(new Date(at));
    const there = new Date(at + skew * 1000).toISOString();
    await getDb().unsafe(`CREATE OR REPLACE FUNCTION skewed.now() RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT timestamptz '${there}' $$`);
  };
  beforeAll(async () => {
    await getDb().unsafe("CREATE SCHEMA IF NOT EXISTS skewed");
    await clocks(june(10, "07:00"), 0);
    // The default is bound to the function, not to its name; every other now() follows the search path.
    await getDb().unsafe("ALTER TABLE held_alerts ALTER COLUMN queued_at SET DEFAULT skewed.now()");
    await closeDb();
    const url = new URL(TEST_DATABASE_URL);
    url.searchParams.set("search_path", "skewed, pg_catalog, public");
    url.searchParams.set("client_min_messages", "warning");
    initDb({ databaseUrl: url.href } as Config);
  });
  afterEach(() => void setSystemTime());
  afterAll(async () => {
    setSystemTime();
    await replaceTestDbPool();
    await getDb().unsafe("ALTER TABLE held_alerts ALTER COLUMN queued_at SET DEFAULT pg_catalog.now()");
    await getDb().unsafe("DROP SCHEMA skewed CASCADE");
  });

  test("3 s behind: an alert held just after the slot's digest waits for the next slot", async () => {
    await hold(june(10, "07:30"), ["early"]);
    await clocks(june(10, "08:00"), -3);
    await tick(Date.now());
    await clocks(june(10, "08:00") + 1000, -3);
    await hold(null, ["late"]);
    await clocks(june(10, "08:01"), -3);
    await tick(Date.now());
    expect(heard()).toEqual([[USER, "Alerts 08:00", ["early"]]]);
    await clocks(june(10, "13:00"), -3);
    await tick(Date.now());
    expect(heard().slice(1)).toEqual([[USER, "Alerts 13:00", ["late"]]]);
  });

  test("3 s ahead: an alert held just before the slot is in its digest", async () => {
    await clocks(june(10, "08:00") - 1000, 3);
    await hold(null, ["just in time"]);
    await clocks(june(10, "08:00"), 3);
    await tick(Date.now());
    expect(sent.map((s) => s.text)).toEqual([expect.stringMatching(/Alerts 08:00[\s\S]*Berth just in time/)]);
  });
});

describe("the log", () => {
  let logged: string[];
  // A bot for each test: the counters outlive one.
  let botName = "logbot0";
  beforeEach(async () => {
    logged = [];
    botName = `logbot${Number(botName.slice(6)) + 1}`;
    await logInto(logged);
  });
  afterEach(() => reset());
  const five = () => [400, 400, 400, 400, 403].map((code) => refused(code));
  const failedAgo = async (id: string) => {
    await hold(june(10, "07:30"), [id], { botName });
    await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented' WHERE alert_id = ${id}`;
  };
  const minutes = async (n: number, from: number) => {
    for (let i = 0; i < n; i++) await tick(from + i * 60_000, bot({ name: botName }));
  };
  const firstRefusal = (what: string, code: number | string) => expect.stringMatching(new RegExp(`${botName} ${what} ${USER} failed \\(1 in a row\\).*${code}`));

  for (const [what, key] of [["digest", "send"], ["notice", "send notice"]] as const) {
    test(`a wait Telegram asks for on a ${what} is logged with its end each time, also after another failure`, async () => {
      if (what === "notice") await failedAgo("a1");
      else await hold(june(10, "07:30"), ["a1"], { botName });
      const waitUntil = (at: string) => expect.stringMatching(new RegExp(`${botName} ${key} ${USER} .*${new Date(june(10, at) + TEN_YEARS * 1000).toISOString()}.*invented 429`));
      const waitIsOver = () => getDb()`UPDATE held_alerts SET retry_at = NULL`;
      refusals = [new HttpError("Network request failed", new Error("reset")), refused(429, TEN_YEARS), refused(429, TEN_YEARS)];
      await minutes(2, june(10, "09:00"));
      await waitIsOver();
      await minutes(1, june(10, "09:10"));
      expect(logged.splice(0)).toEqual([firstRefusal(key, "Network request"), waitUntil("09:01"), waitUntil("09:10")]);
      await waitIsOver();
      await minutes(1, june(10, "09:20")); // it gets through, so the next failure is a first one
      if (what === "notice") await failedAgo("a2");
      else await hold(june(10, "12:30"), ["a2"], { botName });
      refusals = [refused(429, TEN_YEARS)];
      await minutes(1, june(10, "13:00"));
      expect(logged).toEqual([waitUntil("13:00")]);
    });
  }

  test("two digests in a row with five refusals each: the first refusal and the giving up of both", async () => {
    for (const [queued, slot] of [["07:30", "08:00"], ["12:30", "13:00"]] as const) {
      await hold(june(10, queued), ["a1", "a2"], { botName });
      refusals = five();
      await minutes(6, june(10, slot)); // the sixth sends the notice
    }
    const each = [firstRefusal("send", 400), expect.stringMatching(/[Gg]iven up.* 2 .*invented 403/)];
    expect(logged).toEqual([...each, ...each]);
  });

  test("two notices in a row with five refusals each: the same", async () => {
    for (const [k, id] of ["a1", "a2"].entries()) {
      await failedAgo(id);
      refusals = five();
      await minutes(5, june(10, "09:00") + k * 600_000);
    }
    const each = [firstRefusal("send notice", 400), expect.stringMatching(/[Gg]iven up.* 1 .*invented 403/)];
    expect(logged).toEqual([...each, ...each]);
  });

  test("a notice that ended without an answer, and the next one's first refusal", async () => {
    await failedAgo("a1");
    refusals = [refused(502)];
    await minutes(1, june(10, "09:00"));
    await getDb()`UPDATE held_alerts SET notice_attempts = 5`;
    await minutes(1, june(10, "09:01"));
    await failedAgo("a2");
    refusals = [refused(502)];
    await minutes(1, june(10, "09:02"));
    expect(logged).toEqual([firstRefusal("send notice", 502), expect.stringMatching(/[Gg]iven up.* 1 /), firstRefusal("send notice", 502)]);
  });

  test("a digest the sweep gives up, and the next one's first refusal", async () => {
    await hold(june(10, "07:30"), ["a1"], { botName });
    refusals = [refused(502)];
    await minutes(1, june(10, "08:00"));
    await heldAlerts.claimHeldAlerts(botName, USER, june(10, "08:00")); // and its sender died
    const back = tenMinutesPass();
    await minutes(1, june(10, "08:12"));
    back();
    await hold(june(10, "12:30"), ["a2"], { botName });
    refusals = [refused(502)];
    await minutes(1, june(10, "13:00"));
    expect(logged).toEqual([firstRefusal("send", 502), expect.stringContaining("never reported back"), firstRefusal("send", 502)]);
  });

  test("a digest that gives up one alert and keeps another: the giving up, and then a first refusal", async () => {
    await hold(june(10, "07:30"), ["old"], { botName });
    refusals = five().slice(0, 4);
    await minutes(4, june(10, "12:56"));
    await hold(june(10, "12:59"), ["young"], { botName });
    refusals = [refused(403), refused(400)];
    await minutes(2, june(10, "13:00"));
    expect(logged).toEqual([firstRefusal("send", 400), expect.stringMatching(/[Gg]iven up.* 1 .*invented 403/), firstRefusal("send", 400)]);
  });

  test("a sweep of one bot leaves another bot's counters alone", async () => {
    await hold(june(10, "07:30"), ["a1"], { botName });
    refusals = [refused(502), refused(502)];
    await minutes(1, june(10, "08:00"));
    await hold(june(10, "07:30"), ["b1"], { botName: "sweptbot" });
    await heldAlerts.claimHeldAlerts("sweptbot", USER, june(10, "08:00"));
    const back = tenMinutesPass();
    await hasDigestWork(bot({ name: "sweptbot" }), () => june(10, "08:12"));
    back();
    await minutes(1, june(10, "08:13"));
    expect([refusals, logged]).toEqual([[], [firstRefusal("send", 502), expect.stringContaining("never reported back")]]);
  });

  test("a broken briefing, and briefings that cannot be read, are each logged once for repeated digests", async () => {
    await saveScheduledTask(makeScheduledTask({ userId: USER, botName, taskType: "briefing" }));
    await getDb()`UPDATE scheduled_tasks SET timezone = 'Nowhere/Harbour'`;
    await hold(june(10, "07:30"), ["a1"], { botName });
    refusals = [refused(502)];
    await minutes(2, june(10, "08:00"));
    expect(logged.splice(0)).toEqual([expect.stringMatching(/logbot\d+ briefing .*\(1 in a row\).*Nowhere/), firstRefusal("send", 502)]);
    const unread = expect.stringMatching(/logbot\d+ briefings .*\(1 in a row\).*invented: no briefings/);
    for (const day of [10, 11]) {
      const read = spyOn(scheduledTasks, "getScheduledTasksForUser").mockRejectedValue(new Error("invented: no briefings"));
      await hold(june(day, "12:30"), [`noon${day}`], { botName });
      refusals = [refused(502)];
      await minutes(2, june(day, "13:00"));
      read.mockRestore();
      expect(logged.splice(0)).toEqual([unread, firstRefusal("send", 502)]);
      await hold(june(day, "19:30"), [`evening${day}`], { botName }); // read again, so the next failure is a first one
      await minutes(1, june(day, "20:00"));
    }
    expect(sent.length).toBe(5);
  });
});

describe("a send that fails", () => {
  const minutes = async (n: number, from = june(10, "08:00"), b = bot()) => {
    for (let i = 0; i < n; i++) await tick(from + i * 60_000, b);
  };

  for (const [name, error] of <[string, () => unknown][]>[["502", () => refused(502)], ["no answer", () => new HttpError("Network request for 'sendMessage' failed!", new Error("reset"))]]) {
    test(`${name} is retried without counting, then sent once`, async () => {
      await hold(june(10, "07:30"), ["a1"]);
      refusals = Array.from({ length: 8 }, error);
      await minutes(8);
      expect(sent).toEqual([]);
      expect(await states()).toEqual([["a1", false, false, false, 0]]);
      await minutes(3);
      expect(sent.length).toBe(1);
      expect(activity).toEqual(["system: Alert digest sent: 1 alert(s)"]);
    });
  }

  test("429 waits as long as Telegram asks, and does not count", async () => {
    await hold(june(10, "07:30"), ["a1"]);
    const tenYears = 10 * 365 * 86_400; // the database clock is the real one
    refusals = [refused(429, tenYears)];
    await minutes(3);
    expect(sent).toEqual([]);
    const [row] = await rows();
    expect([row!.attempts, new Date(row!.retry_at).getTime()]).toEqual([0, june(10, "08:00") + tenYears * 1000]);
    await getDb()`UPDATE held_alerts SET retry_at = now()`;
    await minutes(1);
    expect(sent.length).toBe(1);
  });

  test("400 five times: the alerts fail, and one notice says so", async () => {
    await hold(june(10, "07:30"), ["a1", "a2"]);
    await hold(june(10, "07:45"), ["x1"], { type: "news" });
    refusals = Array.from({ length: 5 }, () => refused(400));
    await minutes(4);
    expect((await states()).map((s) => [s[2], s[4]])).toEqual([[false, 4], [false, 4], [false, 4]]);
    await minutes(10, june(10, "08:04"));
    expect(sent.length).toBe(1);
    expect(sent[0]!.text).toMatch(/Alerts not delivered[\s\S]*Mail[^\n]* 2[^\n]*Other[^\n]* 1\nheld from 10 Jun 07:30 to /);
    expect(sent[0]!.text).toContain("invented 400");
    expect(sent[0]!.text).not.toContain("may not have arrived");
    expect(await states()).toEqual(["a1", "a2", "x1"].map((id) => [id, false, true, false, 5]));
    expect((await stored()).map((m) => [m.source, m.telegram_message_id])).toEqual([["watcher:health", "701"]]);
    expect(activity).toEqual(["error: 3 alert(s) were not delivered: notice sent"]);
  });

  test("only the rows that had five refusals fail; one that joined later is tried again", async () => {
    await hold(june(10, "07:30"), ["old"]);
    refusals = Array.from({ length: 5 }, () => refused(400));
    await minutes(4, june(10, "12:56"));
    await hold(june(10, "12:59"), ["young"]);
    await minutes(1, june(10, "13:00"));
    expect(await states()).toEqual([["old", false, true, false, 5], ["young", false, false, false, 1]]);
    await minutes(1, june(10, "13:01"));
    expect(sent.map((s) => s.text)).toEqual([expect.stringContaining("Berth young"), expect.stringContaining("not delivered")]);
  });

  test("403 on the digest and on the notice ends quietly, with one activity row", async () => {
    await hold(june(10, "07:30"), ["a1"]);
    refusals = Array.from({ length: 10 }, () => refused(403));
    await minutes(15);
    expect([refusals.length, sent, await stored()]).toEqual([0, [], [] as never]);
    expect(activity).toEqual([expect.stringMatching(/^error: 1 alert\(s\) were not delivered, and the notice about them was refused: .*403/)]);
    expect(await tick(june(10, "09:00"))).toBe(false);
  });

  test("a builder error counts as a refusal", async () => {
    await hold(june(10, "07:30"), ["a1"]);
    const list = spyOn(heldAlerts, "listAlertUrlsListedSince").mockRejectedValueOnce(new Error("invented"));
    await minutes(1);
    list.mockRestore();
    expect(await states()).toEqual([["a1", false, false, false, 1]]);
  });
});

describe("the failure notice", () => {
  const failedRow = async () => {
    await hold(june(10, "07:30"), ["a1"]);
    await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented', attempts = 5`;
  };
  const notices = () => sent.filter((s) => s.text.includes("not delivered"));

  test("waits for quiet hours to end, also after a restart, then is sent once", async () => {
    await upsertUserSettings(USER, { quietStart: 23, quietEnd: 7, timezone: "Europe/Oslo" });
    await failedRow();
    expect(await tick(june(11, "02:00"))).toBe(false);
    await tick(june(11, "07:00"));
    await getDb()`UPDATE held_alerts SET retry_at = NULL`; // as once its reservation has run out
    await tick(june(11, "07:11"));
    expect(notices().length).toBe(1);
  });

  test("shows the times of its owner's time zone", async () => {
    await upsertUserSettings(USER, { timezone: "America/New_York" });
    await hold(june(10, "05:00"), ["a1"]);
    await getDb()`UPDATE held_alerts SET failed_at = ${new Date(june(10, "08:05"))}, last_error = 'invented'`;
    await tick(june(10, "16:00"));
    expect(sent.map((s) => s.text)).toEqual([expect.stringContaining("held from 9 Jun 23:00 to 10 Jun 02:05")]);
  });

  test("a 502 does not count, and one after another is sent in the end", async () => {
    await failedRow();
    refusals = Array.from({ length: 7 }, () => refused(502));
    for (let i = 0; i < 9; i++) await tick(june(10, "09:00") + i * 60_000);
    expect(notices().length).toBe(1);
    expect((await rows())[0]!.notice_attempts).toBe(0);
  });

  test("two ticks at once send one notice", async () => {
    await failedRow();
    await Promise.all(Array.from({ length: 5 }, () => sendDueDigests(api, bot(), () => june(10, "09:00"))));
    expect(notices().length).toBe(1);
  });

  test("a claim that never reported back: one notice that it may not have arrived, and no second digest", async () => {
    await hold(june(10, "07:30"), ["a1"]);
    await heldAlerts.claimHeldAlerts("harbourbot", USER, june(10, "08:00"));
    await tick(june(10, "08:05"));
    expect(sent).toEqual([]);
    await getDb()`UPDATE held_alerts SET claimed_at = now() - interval '11 minutes'`;
    for (let i = 0; i < 3; i++) await tick(june(10, "08:15") + i * 60_000);
    expect(sent.map((s) => s.text)).toEqual([expect.stringContaining("may not have arrived")]);
  });

  test("an error text with formatting in it is shown as written, and each failed digest has its own part", () => {
    const row = { id: 1, watcherType: "email", queuedAt: june(10, "07:30"), failedAt: june(10, "08:05"), lastError: "bad `*tag*`\n# at 3", unanswered: false };
    const text = failureNotice([{ ...row, failedAt: june(10, "13:05"), unanswered: true }, row], "Europe/Oslo");
    expect(text).toContain("held from 10 Jun 07:30 to 10 Jun 08:05\nLast error: `bad *tag* # at 3`");
    expect(text.split("\n\n").length).toBe(3);
    expect(text.split("\n\n").map((p) => p.includes("may not have arrived"))).toEqual([false, false, true]);
  });
});

/** The database clock is the real one, so a wait ends only when a test says so. */
const TEN_YEARS = 10 * 365 * 86_400;
const heard = () => sent.map((s) => [s.to, /Alerts \d\d:\d\d|not delivered/.exec(s.text)?.[0], [...s.text.matchAll(/Berth (\w+)/g)].map((m) => m[1])]);

describe("a wait Telegram asked for", () => {
  const waitIsOver = () => getDb()`UPDATE held_alerts SET retry_at = now() WHERE retry_at IS NOT NULL`;

  test("over a slot: no call during it, then one digest with what was queued before it and during it", async () => {
    await hold(june(10, "07:30"), ["before"]);
    refusals = [refused(429, TEN_YEARS)];
    await tick(june(10, "08:00"));
    await hold(june(10, "12:30"), ["during"]);
    const work = [await tick(june(10, "13:00")), await tick(june(10, "13:01"))];
    expect({ calls, work }).toEqual({ calls: 1, work: [false, false] });
    await waitIsOver();
    for (const at of ["13:05", "13:06"]) await tick(june(10, at));
    expect(heard()).toEqual([[USER, "Alerts 13:00", ["before", "during"]]]);
  });

  test("stored by an earlier process: the same", async () => {
    await hold(june(10, "07:30"), ["before"]);
    await getDb()`UPDATE held_alerts SET retry_at = now() + interval '1 hour', last_error = 'invented 429'`;
    await hold(june(10, "12:30"), ["during"]);
    await tick(june(10, "13:00"));
    expect(calls).toBe(0);
    await waitIsOver();
    for (const at of ["13:05", "13:06"]) await tick(june(10, at));
    expect(heard()).toEqual([[USER, "Alerts 13:00", ["before", "during"]]]);
  });

  test("holds back that owner of that bot only", async () => {
    await hold(june(10, "07:30"), ["waiting"]);
    await getDb()`UPDATE held_alerts SET retry_at = now() + interval '1 hour'`;
    await hold(june(10, "07:30"), ["mine"]);
    await hold(june(10, "07:30"), ["neighbour"], { userId: "77" });
    await hold(june(10, "07:30"), ["otherbot"], { botName: "otherbot" });
    await tick(june(10, "08:00"));
    await tick(june(10, "08:00"), bot({ name: "otherbot" }));
    expect(heard()).toEqual([["77", "Alerts 08:00", ["neighbour"]], [USER, "Alerts 08:00", ["otherbot"]]]);
  });

  test("the notice of an earlier failed digest waits too, then follows the digest", async () => {
    await hold(june(9, "19:00"), ["failed"]);
    await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented'`;
    await hold(june(10, "07:30"), ["open"]);
    await getDb()`UPDATE held_alerts SET retry_at = now() + interval '1 hour' WHERE alert_id = 'open'`;
    const work = await tick(june(10, "08:00"));
    expect({ calls, work }).toEqual({ calls: 0, work: false });
    await waitIsOver();
    await tick(june(10, "08:05"));
    expect(heard()).toEqual([[USER, "Alerts 08:00", ["open"]], [USER, "not delivered", []]]);
  });

  test("a 429 on the digest holds back the notice of the same step", async () => {
    await hold(june(9, "19:00"), ["failed"]);
    await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented'`;
    await hold(june(10, "07:30"), ["open"]);
    refusals = [refused(429, TEN_YEARS)];
    await tick(june(10, "08:00"));
    expect(calls).toBe(1);
    expect((await rows()).map((r) => r.notice_attempts)).toEqual([0, 0]);
  });

  /** One more alert whose digest was given up. */
  const failed = async (id: string, over: Parameters<typeof hold>[2] = {}) => {
    await hold(june(10, "07:30"), [id], over);
    await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = ${`invented ${id}`} WHERE alert_id = ${id}`;
  };
  const told = () => sent.map((s) => [s.to, ...(s.text.match(/invented \w+/g) ?? [])]);

  test("a 429 on a notice: an alert that fails during the wait makes no call, then one notice has both", async () => {
    await failed("a1");
    refusals = [refused(429, TEN_YEARS)];
    await tick(june(10, "09:00"));
    await failed("a2");
    const work = [await tick(june(10, "09:01")), await tick(june(10, "09:02"))];
    expect({ calls, work }).toEqual({ calls: 1, work: [false, false] });
    await waitIsOver();
    for (const at of ["09:05", "09:06"]) await tick(june(10, at));
    expect(told()).toEqual([[USER, "invented a1", "invented a2"]]);
  });

  test("a 429 on a notice holds back the notices of that owner of that bot only, and no digest", async () => {
    await failed("a1");
    refusals = [refused(429, TEN_YEARS)];
    await tick(june(10, "09:00"));
    await failed("neighbour", { userId: "77" });
    await failed("other", { botName: "otherbot" });
    await hold(june(10, "07:31"), ["open"]);
    await tick(june(10, "09:01"));
    await tick(june(10, "09:01"), bot({ name: "otherbot" }));
    expect(heard().map((h) => h.slice(0, 2))).toEqual([[USER, "Alerts 08:00"], ["77", "not delivered"], [USER, "not delivered"]]);
    expect(told()).toEqual([[USER], ["77", "invented neighbour"], [USER, "invented other"]]);
  });

  test("a notice's reservation does not hold back the next digest", async () => {
    await hold(june(9, "19:00"), ["failed"]);
    await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented'`;
    await heldAlerts.reserveFailureNotice("harbourbot", USER, 600_000, 5);
    await hold(june(10, "07:30"), ["open"]);
    await tick(june(10, "08:00"));
    expect(heard()).toEqual([[USER, "Alerts 08:00", ["open"]]]);
  });
});

describe("a step that takes minutes", () => {
  const NEXT = "77"; // sorts after USER
  const nightOwl = (userId: string) => upsertUserSettings(userId, { quietStart: 23, quietEnd: 7, timezone: "Europe/Oslo" });
  const untouched = { claimed_at: null, retry_at: null, attempts: 0, notice_attempts: 0 };

  test("the first send ends in the second owner's quiet hours: they get nothing until morning, and no row stays claimed", async () => {
    await nightOwl(NEXT);
    await hold(june(10, "19:30"), ["first"]);
    await hold(june(10, "19:30"), ["second"], { userId: NEXT });
    slow = [june(10, "23:03")];
    await tick(june(10, "22:55"));
    expect(heard()).toEqual([[USER, "Alerts 20:00", ["first"]]]);
    expect((await rows())[1]).toMatchObject(untouched);
    expect(await tick(june(11, "06:59"))).toBe(false);
    await tick(june(11, "07:00"));
    expect(heard().slice(1)).toEqual([[NEXT, "Alerts 20:00", ["second"]]]);
  });

  test("quiet hours that begin while the step reads what the digest needs: nothing is claimed", async () => {
    await nightOwl(USER);
    await hold(june(10, "19:30"), ["a1"]);
    const read = spyOn(scheduledTasks, "getScheduledTasksForUser").mockImplementation(async () => ((time = june(10, "23:00")), []));
    await tick(june(10, "22:59"));
    read.mockRestore();
    expect(sent).toEqual([]);
    expect((await rows())[0]).toMatchObject(untouched);
  });

  test("a digest that ends in its owner's quiet hours is not followed by their notice", async () => {
    await nightOwl(USER);
    await hold(june(9, "19:00"), ["failed"]);
    await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented'`;
    await hold(june(10, "19:30"), ["open"]);
    slow = [june(10, "23:03")];
    await tick(june(10, "22:55"));
    expect(heard()).toEqual([[USER, "Alerts 20:00", ["open"]]]);
    expect((await rows())[0]).toMatchObject(untouched);
    await tick(june(11, "07:00"));
    expect(heard().slice(1)).toEqual([[USER, "not delivered", []]]);
  });

  test("a slot passes before the second owner's turn: one digest, for the new slot", async () => {
    await hold(june(10, "07:30"), ["first"]);
    await hold(june(10, "07:30"), ["old"], { userId: NEXT });
    await hold(june(10, "12:30"), ["new"], { userId: NEXT });
    slow = [june(10, "13:02")];
    await tick(june(10, "12:59"));
    await tick(june(10, "13:03"));
    expect(heard()).toEqual([[USER, "Alerts 08:00", ["first"]], [NEXT, "Alerts 13:00", ["old", "new"]]]);
  });

  for (const what of ["digest", "notice"]) {
    test(`a 429 on a ${what} that comes after eight minutes: the wait counts from then`, async () => {
      await hold(june(10, "07:30"), ["a1"]);
      if (what === "notice") await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented'`;
      slow = [june(10, "08:08")];
      refusals = [refused(429, TEN_YEARS)];
      await tick(june(10, "08:00"));
      expect(calls).toBe(1);
      expect((await rows())[0]!.retry_at.getTime() - TEN_YEARS * 1000).toBe(june(10, "08:08"));
    });
  }
});

describe("after Telegram has the message", () => {
  test("a failed save delays the stored row only", async () => {
    await hold(june(10, "07:30"), ["a1"]);
    const save = spyOn(messages, "saveMessage").mockRejectedValue(new Error("invented"));
    for (const clock of ["08:00", "08:01", "08:30"]) await tick(june(10, clock));
    save.mockRestore();
    expect(sent.length).toBe(1);
    expect((await rows()).map((r) => [r.sent_at !== null, r.failed_at, r.message_id])).toEqual([[true, null, null]]);
    await tick(june(10, "08:31"));
    const [message, ...more] = await stored();
    expect([more.length, (await rows())[0]!.message_id]).toEqual([0, message!.id]);
    expect(sent.length).toBe(1);
    expect(activity).toEqual(["system: Alert digest sent: 1 alert(s)"]);
  });

  test("a failed mark is tried again at once", async () => {
    await hold(june(10, "07:30"), ["a1"]);
    const mark = spyOn(heldAlerts, "markHeldAlertsSent").mockRejectedValueOnce(Object.assign(new Error("deadlock detected"), { code: "40P01" }));
    await tick(june(10, "08:00"));
    const calls = mark.mock.calls.length;
    mark.mockRestore();
    expect([calls, sent.length]).toEqual([2, 1]);
    expect((await rows()).map((r) => [r.sent_at !== null, r.message_id !== null])).toEqual([[true, true]]);
  });

  test("a deleted watcher's alerts still go out", async () => {
    await deleteWatcher(await hold(june(10, "07:30"), ["a1"]));
    await tick(june(10, "08:00"));
    expect(sent.length).toBe(1);
  });
});

describe("a queue write that fails for a whole tick", () => {
  const post = (id: string) => alert(id, { headline: `Post ${id}`, url: "https://example.com/p" });
  let restore: (() => void)[];
  beforeEach(() => {
    restore = [];
  });
  afterEach(() => {
    for (const r of restore.reverse()) r();
  });

  for (const [name, later] of <[string, boolean][]>[["a minute", false], ["more than ten minutes", true]]) {
    test(`Telegram gave no answer and the claim is given back ${name} later: one digest, no notice`, async () => {
      await hold(june(10, "07:30"), ["a1"]);
      refusals = [new HttpError("Network request for 'sendMessage' failed!", new Error("reset"))];
      const back = away();
      await tick(june(10, "08:00"));
      back();
      if (later) restore.push(tenMinutesPass());
      for (const clock of ["08:12", "08:13"]) await tick(june(10, clock));
      expect(sent.map((s) => s.text)).toEqual([expect.stringContaining("Berth a1")]);
      expect(await states()).toEqual([["a1", true, false, true, 0]]);
    });

    test(`the read of listed links threw and the claim is given back ${name} later: one digest, no notice`, async () => {
      await hold(june(10, "07:30"), ["a1"]);
      const list = spyOn(heldAlerts, "listAlertUrlsListedSince").mockRejectedValueOnce(new Error("invented: database away"));
      const back = away();
      await tick(june(10, "08:00"));
      back();
      list.mockRestore();
      if (later) restore.push(tenMinutesPass());
      for (const clock of ["08:12", "08:13"]) await tick(june(10, clock));
      expect(sent.map((s) => s.text)).toEqual([expect.stringContaining("Berth a1")]);
      expect(await states()).toEqual([["a1", true, false, true, 1]]);
    });

    test(`the fifth refusal is written ${name} later: the rows fail, and the notice has Telegram's error`, async () => {
      await hold(june(10, "07:30"), ["a1"]);
      await getDb()`UPDATE held_alerts SET attempts = 4`;
      refusals = [refused(400)];
      const back = away();
      await tick(june(10, "08:00"));
      back();
      if (later) restore.push(tenMinutesPass());
      for (const clock of ["08:12", "08:13"]) await tick(june(10, clock));
      expect(await states()).toEqual([["a1", false, true, false, 5]]);
      expect(sent.map((s) => s.text)).toEqual([expect.stringMatching(/not delivered[\s\S]*invented 400/)]);
      expect(sent[0]!.text).not.toContain("may not have arrived");
    });

    test(`Telegram has the digest and the rows are closed ${name} later: stored, linked, listed, never repeated`, async () => {
      await hold(june(10, "07:30"), [post("first")], { type: "news" });
      const back = away();
      await tick(june(10, "08:00"));
      back();
      if (later) restore.push(tenMinutesPass());
      for (const clock of ["08:12", "08:13"]) await tick(june(10, clock));
      await hold(june(10, "12:30"), [post("again")], { type: "news" });
      await tick(june(10, "13:00"));
      expect(sent.map((s) => s.text)).toEqual([expect.stringContaining("Post first")]);
      const [message, ...more] = await stored();
      expect(more).toEqual([]);
      expect(message).toMatchObject({ source: "watcher:digest", telegram_message_id: "701" });
      expect((await rows()).map((r) => [r.placement, r.failed_at, r.message_id])).toEqual([["line", null, message!.id], ["repeat", null, null]]);
      expect(activity).toEqual(["system: Alert digest sent: 1 alert(s)"]);
    });
  }

  for (const [name, write] of [["the closing", "markHeldAlertsSent"], ["the link", "linkHeldAlertsToMessage"]] as const) {
    test(`${name} fails, then several ticks overlap: one stored message, linked`, async () => {
      await hold(june(10, "07:30"), ["a1"]);
      const spy = spyOn(heldAlerts, write).mockRejectedValue(new Error("invented: database away"));
      await tick(june(10, "08:00"));
      spy.mockRestore();
      await Promise.all(Array.from({ length: 5 }, () => tick(june(10, "08:01"))));
      const messages = await stored();
      expect([messages.length, (await rows())[0]!.message_id, sent.length]).toEqual([1, messages[0]?.id, 1]);
    });
  }

  test("rows closed later keep the time they were sent", async () => {
    await hold(june(10, "07:30"), ["a1"]);
    const back = away();
    await tick(june(10, "08:00"));
    back();
    await tick(june(10, "11:00"));
    const [age] = await getDb()`SELECT extract(epoch FROM now() - sent_at)::float8 AS s FROM held_alerts`;
    expect(Math.abs(age!.s - 3 * 3600)).toBeLessThan(60);
  });

  test("a notice that went out is settled later: one notice, one activity entry, one stored row", async () => {
    await hold(june(10, "07:30"), ["a1"]);
    await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented', attempts = 5`;
    restore.push(shortReservations());
    const back = away();
    await tick(june(10, "09:00"));
    back();
    for (const clock of ["09:11", "09:22"]) {
      await sleep(5);
      await tick(june(10, clock));
    }
    expect(sent.map((s) => s.text)).toEqual([expect.stringContaining("not delivered")]);
    expect(activity).toEqual(["error: 1 alert(s) were not delivered: notice sent"]);
    expect((await stored()).length).toBe(1);
    expect((await rows())[0]!.notice_done_at).not.toBeNull();
  });

  test("a notice without an answer that is settled later does not count, and is sent in the end", async () => {
    await hold(june(10, "07:30"), ["a1"]);
    await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented', notice_attempts = 4`;
    refusals = [refused(502)];
    const back = away();
    await tick(june(10, "09:00"));
    back();
    await tick(june(10, "09:01"));
    expect(sent.map((s) => s.text)).toEqual([expect.stringContaining("not delivered")]);
    expect(activity).toEqual(["error: 1 alert(s) were not delivered: notice sent"]);
  });

  test("while it waits, its owner gets nothing new and no claim of the bot is swept; other owners get theirs", async () => {
    await hold(june(10, "07:30"), ["a1"]);
    refusals = [refused(502)];
    const back = away("releaseHeldAlerts");
    await tick(june(10, "08:00"));
    restore.push(tenMinutesPass());
    await hold(june(10, "12:30"), ["a2"]);
    await hold(june(10, "12:30"), ["b1"], { userId: "77" });
    await tick(june(10, "13:00"));
    expect(sent.map((s) => [s.to, /Berth (\w+)/.exec(s.text)?.[1]])).toEqual([["77", "b1"]]);
    expect((await states()).map((s) => [s[0], s[1], s[2]])).toEqual([["a1", false, false], ["a2", false, false], ["b1", true, false]]);
    back();
    await tick(june(10, "13:01"));
    expect(sent.slice(1).map((s) => s.text)).toEqual([expect.stringMatching(/Berth a1[\s\S]*Berth a2/)]);
  });

  test("the notice of an owner whose digest has just failed to be given back waits too", async () => {
    await hold(june(10, "07:30"), ["old"]);
    await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented'`;
    await hold(june(10, "07:31"), ["a1"]);
    refusals = [refused(502)];
    const back = away("releaseHeldAlerts");
    await tick(june(10, "08:00"));
    expect(sent).toEqual([]);
    back();
    await tick(june(10, "08:01"));
    expect(sent.map((s) => /Berth a1|not delivered/.exec(s.text)?.[0])).toEqual(["Berth a1", "not delivered"]);
  });

  test("one bot's waiting write does not stop another bot's digest or sweep", async () => {
    const other = bot({ name: "otherbot" });
    await hold(june(10, "07:30"), ["mine"]);
    await hold(june(10, "07:30"), ["cut"], { botName: "otherbot" });
    await heldAlerts.claimHeldAlerts("otherbot", USER, june(10, "08:00"));
    await hold(june(10, "07:30"), ["theirs"], { botName: "otherbot", name: "Second" });
    refusals = [refused(502)];
    const back = away("releaseHeldAlerts");
    await tick(june(10, "08:00"));
    restore.push(tenMinutesPass());
    await tick(june(10, "08:12"), other);
    expect(sent.map((s) => /Berth \w+|may not have arrived/.exec(s.text)?.[0])).toEqual(["Berth theirs", "may not have arrived"]);
    back();
    await tick(june(10, "08:13"));
    expect(sent.slice(2).map((s) => s.text)).toEqual([expect.stringContaining("Berth mine")]);
  });

  test("a release that comes late changes nothing on a newer claim", async () => {
    await hold(june(10, "07:30"), ["a1"]);
    refusals = [refused(400)];
    const back = away();
    await tick(june(10, "08:00"));
    back();
    await getDb()`UPDATE held_alerts SET claimed_at = now() + interval '1 second'`; // another process has the row now
    await tick(june(10, "08:01"));
    expect(await states()).toEqual([["a1", false, false, true, 0]]);
    expect(sent).toEqual([]);
  });

  test("a write that never works is given up after an hour of ticks, and the sweep takes over", async () => {
    await hold(june(10, "07:30"), ["a1"]);
    refusals = [refused(502)];
    restore.push(away("releaseHeldAlerts"), tenMinutesPass());
    for (let i = 0; i < 59; i++) await tick(june(10, "08:00") + i * 60_000);
    expect(sent).toEqual([]);
    for (let i = 59; i < 65; i++) await tick(june(10, "08:00") + i * 60_000);
    expect(sent.map((s) => s.text)).toEqual([expect.stringContaining("may not have arrived")]);
  });
});

describe("the close of a digest that fails", () => {
  const post = (id: string) => alert(id, { headline: `Post ${id}`, url: "https://example.com/p" });
  let restore: (() => void)[];
  beforeEach(() => {
    restore = [];
  });
  afterEach(() => {
    for (const r of restore.reverse()) r();
  });

  test("for a whole tick, with repeats only: it is closed on the next one, and nothing is sent", async () => {
    await hold(june(10, "07:30"), [post("first")], { type: "news" });
    await tick(june(10, "08:00"));
    await hold(june(10, "12:30"), [post("again")], { type: "news" });
    const back = away("markHeldAlertsSent");
    await tick(june(10, "13:00"));
    back();
    expect((await rows()).map((r) => r.placement)).toEqual(["line", null]);
    await tick(june(10, "13:01"));
    expect((await rows()).map((r) => [r.placement, r.sent_at !== null])).toEqual([["line", true], ["repeat", true]]);
    expect([calls, (await stored()).length]).toEqual([1, 1]);
  });

  test("for good: after 60 steps the digest is not stored either, one notice goes out, and then the next digest", async () => {
    await hold(june(10, "07:30"), ["a1"]);
    restore.push(away("markHeldAlertsSent"), tenMinutesPass());
    for (let i = 0; i < 59; i++) await tick(june(10, "08:00") + i * 60_000);
    expect(heard()).toEqual([[USER, "Alerts 08:00", ["a1"]]]);
    for (let i = 59; i < 65; i++) await tick(june(10, "08:00") + i * 60_000);
    expect(sent.slice(1).map((s) => s.text)).toEqual([expect.stringContaining("may not have arrived")]);
    for (const r of restore.splice(0).reverse()) r();
    await hold(june(10, "12:30"), ["a2"]);
    await tick(june(10, "13:00"));
    expect(heard().slice(2)).toEqual([[USER, "Alerts 13:00", ["a2"]]]);
    expect((await stored()).map((m) => [m.source, m.content.includes("Berth a1")])).toEqual([["watcher:health", false], ["watcher:digest", false]]);
  });

  test("after a slow send: the rows keep the time the send ended", async () => {
    await hold(june(10, "07:30"), ["a1"]);
    slow = [june(10, "08:08")];
    const back = away("markHeldAlertsSent");
    await tick(june(10, "08:00"));
    back();
    await tick(june(10, "11:00"));
    const [age] = await getDb()`SELECT extract(epoch FROM now() - sent_at)::float8 / 60 AS minutes FROM held_alerts`;
    expect(Math.abs(age!.minutes - 172)).toBeLessThan(1); // 08:08 to 11:00
  });
});

describe("a write whose query never settles", () => {
  // A bot for each test: a write that still hangs holds back its bot in the next test too.
  let botName = "hangbot0";
  let logged: string[];
  let restore: (() => void)[];
  /** The step's running timers of a minute or so, on a clock of their own; the pool's are shorter or 30 minutes. */
  let limits: Map<unknown, { due: number; fire: () => void }>;
  let elapsed: number;
  beforeEach(async () => {
    botName = `hangbot${Number(botName.slice(7)) + 1}`;
    logged = [];
    limits = new Map();
    elapsed = 0;
    await logInto(logged);
    const real = globalThis.setTimeout;
    const spy = spyOn(globalThis, "setTimeout").mockImplementation(((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const timer = real(fn, ms, ...args);
      if (ms && ms >= 30_000 && ms <= 900_000) limits.set(timer, { due: elapsed + ms, fire: () => fn(...args) });
      return timer;
    }) as typeof setTimeout);
    const realClear = globalThis.clearTimeout;
    const clears = spyOn(globalThis, "clearTimeout").mockImplementation(((timer: Parameters<typeof clearTimeout>[0]) => {
      limits.delete(timer);
      realClear(timer);
    }) as typeof clearTimeout);
    restore = [() => spy.mockRestore(), () => clears.mockRestore()];
  });
  afterEach(async () => {
    for (const r of restore.reverse()) r();
    await reset();
  });
  const pass = (ms: number) => {
    elapsed += ms;
    for (const [timer, { due, fire }] of [...limits]) if (due <= elapsed && limits.delete(timer)) fire();
  };
  /** Without the limit the step would stay here for good. */
  const limitPasses = async (step: Promise<unknown>) => {
    pass(60_000);
    await Promise.race([step, sleep(200)]);
  };
  /** The next call of `name` hangs until `comes()` lets it through to the database, late. */
  function hang(module: object, name: string) {
    const real = (module as Record<string, (...a: unknown[]) => Promise<unknown>>)[name]!;
    const asked = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<unknown>();
    const spy = spyOn(module as Record<string, (...a: unknown[]) => Promise<unknown>>, name).mockImplementationOnce(async (...args) => {
      asked.resolve();
      await gate.promise;
      const value = await real(...args);
      answer.resolve(value);
      return value;
    });
    restore.push(() => spy.mockRestore());
    const comes = async () => {
      gate.resolve();
      const value = await answer.promise;
      await sleep(50); // and the steps after it
      return value;
    };
    return { asked: asked.promise, comes };
  }
  const mine = (at: string) => tick(june(10, at), bot({ name: botName }));
  const berths = () => sent.flatMap((s) => [...s.text.matchAll(/Berth (\w+)/g)].map((m) => m[1]));
  const notices = () => sent.filter((s) => s.text.includes("not delivered")).length;
  const unanswered = () => logged.filter((l) => /^Could not .*not answered/.test(l));
  /** While the write hangs: new alerts for its owner, another owner and another bot, and a tick of both bots. */
  const meanwhile = async () => {
    await hold(june(10, "07:31"), ["a2"], { botName });
    await hold(june(10, "07:31"), ["b1"], { userId: "77", botName });
    await hold(june(10, "07:31"), ["c1"], { botName: "otherbot" });
    await mine("08:01");
    await tick(june(10, "08:01"), bot({ name: "otherbot" }));
  };

  for (const [name, module, write, before, late] of [
    // [what, where, which call, Berth a1 sent, what the late call returns]
    ["closing the rows", heldAlerts, "markHeldAlertsSent", ["a1"], 0],
    ["releasing a refused digest", heldAlerts, "releaseHeldAlerts", [], 0],
    ["storing the message", messages, "saveMessage", ["a1"], expect.any(String)],
  ] as const) {
    test(`${name}: others go on, the owner's next digest goes out after the limit, and the late write harms nothing`, async () => {
      await hold(june(10, "07:30"), ["a1"], { botName });
      if (write === "releaseHeldAlerts") refusals = [refused(502)];
      const hung = hang(module, write);
      const first = mine("08:00");
      await hung.asked;
      await meanwhile();
      expect([berths(), unanswered()]).toEqual([[...before, "b1", "c1"], []]);

      await limitPasses(first);
      await mine("08:02");
      expect(berths()).toEqual([...before, "b1", "c1", "a2"]);
      expect(unanswered()).toEqual([expect.stringContaining("not answered")]);

      // The sweep runs again: a claim that was never closed fails, with one notice, and is not sent again.
      restore.push(tenMinutesPass());
      for (const clock of ["08:12", "08:13"]) await mine(clock);
      const lost = write !== "saveMessage";
      expect([berths().length, notices()]).toEqual([before.length + 3, lost ? 1 : 0]);
      const settled = await states();
      expect(settled[0]!.slice(1, 3)).toEqual([!lost, lost]);

      expect(await hung.comes()).toEqual(late);
      for (const clock of ["08:14", "08:15"]) await mine(clock);
      expect([await states(), berths().length, notices()]).toEqual([settled, before.length + 3, lost ? 1 : 0]);
      // The digest that arrived is stored once, if late; a refused one never is.
      expect((await stored()).filter((m) => m.content.includes("Berth a1")).length).toBe(before.length);
      if (!lost) expect((await rows())[0]!.message_id).not.toBeNull();
      expect(unanswered().length).toBe(1);
    });
  }

  for (const [name, refusal] of [["a notice that went out", null], ["a refused notice", 400]] as const) {
    test(`settling ${name}: the same, and Telegram gets one notice`, async () => {
      await hold(june(10, "07:30"), ["a1"], { botName });
      await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented', attempts = 5`;
      if (refusal) refusals = [refused(refusal)];
      restore.push(shortReservations());
      const hung = hang(heldAlerts, "settleFailureNotice");
      const first = mine("08:00");
      await hung.asked;
      await meanwhile();
      expect([berths(), notices(), unanswered()]).toEqual([["b1", "c1"], refusal ? 0 : 1, []]);

      await limitPasses(first);
      await sleep(5); // the reservation has run out
      await mine("08:02");
      expect(berths()).toEqual(["b1", "c1", "a2"]);
      expect(unanswered()).toEqual([expect.stringContaining("not answered")]);
      expect(notices()).toBe(1);
      const [settled] = await rows();
      expect(settled!.notice_done_at).not.toBeNull();

      expect(await hung.comes()).toBe(0);
      await mine("08:03");
      expect([(await rows())[0], notices(), activity.filter((a) => a.startsWith("error:"))]).toEqual([settled, 1, ["error: 1 alert(s) were not delivered: notice sent"]]);
    });
  }

  test("a notice that went out but was never settled is left out of the next one", async () => {
    await hold(june(10, "07:30"), ["a1"], { botName });
    await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented a1'`;
    restore.push(shortReservations());
    const hung = hang(heldAlerts, "settleFailureNotice");
    const first = mine("09:00");
    await hung.asked;
    await hold(june(10, "07:31"), ["a2", "a3"], { botName });
    await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented a2' WHERE alert_id IN ('a2', 'a3')`;
    await limitPasses(first);
    await sleep(5);
    await mine("09:01");
    expect(sent.map((s) => [...(s.text.match(/invented a\d/g) ?? [])])).toEqual([["invented a1"], ["invented a2"]]);
    expect((await rows()).map((r) => r.notice_done_at !== null)).toEqual([true, true, true]);
    expect(activity.filter((a) => a.startsWith("error:"))).toEqual([1, 2].map((n) => `error: ${n} alert(s) were not delivered: notice sent`));
  });

  test("an error after the limit: the write is tried again, and the digest is closed", async () => {
    await hold(june(10, "07:30"), ["a1"], { botName });
    const asked = Promise.withResolvers<void>();
    const broken = Promise.withResolvers<never>();
    const close = spyOn(heldAlerts, "markHeldAlertsSent").mockImplementation(() => (asked.resolve(), broken.promise));
    restore.push(() => close.mockRestore());
    const first = mine("08:00");
    await asked.promise;
    await limitPasses(first);
    broken.reject(new Error("invented: connection lost"));
    for (let i = 0; i < 100 && close.mock.calls.length < 4; i++) await sleep(5);
    await sleep(10);
    close.mockRestore();
    for (const clock of ["08:01", "08:02"]) await mine(clock);
    expect([berths(), notices(), (await states()).map((s) => s.slice(0, 3)), (await stored()).length]).toEqual([["a1"], 0, [["a1", true, false]], 1]);
    expect(logged).toEqual([expect.stringContaining("not answered"), expect.stringContaining("will try again")]);
  });

  test("an error after the limit: its owner and the sweep wait already while it is tried again", async () => {
    await hold(june(10, "07:30"), ["a1"], { botName });
    const asked = Promise.withResolvers<void>();
    const broken = Promise.withResolvers<never>();
    const close = spyOn(heldAlerts, "markHeldAlertsSent").mockImplementation(() => (asked.resolve(), broken.promise));
    restore.push(() => close.mockRestore());
    const first = mine("08:00");
    await asked.promise;
    await limitPasses(first);
    await hold(june(10, "07:31"), ["a2"], { botName });
    const pausing = Promise.withResolvers<void>();
    const pause = Promise.withResolvers<void>();
    restore.push(() => void noWait.mockImplementation(() => sleep(0)));
    noWait.mockImplementation(() => (pausing.resolve(), pause.promise));
    broken.reject(new Error("invented: connection lost"));
    await pausing.promise;
    restore.push(tenMinutesPass());
    await mine("08:02");
    expect([berths(), (await states()).map((s) => s.slice(0, 3))]).toEqual([["a1"], [["a1", false, false], ["a2", false, false]]]);
    close.mockRestore();
    pause.resolve();
    await sleep(50); // the close, and the steps after it
    await mine("08:03");
    expect([berths(), notices(), (await states()).map((s) => s.slice(0, 3))]).toEqual([["a1", "a2"], 0, [["a1", true, false], ["a2", true, false]]]);
  });

  for (const refusal of [null, 502]) {
    test(`tries that each fail within the limit, over a minute in all, wait for the next tick (${refusal ?? "sent"})`, async () => {
      await hold(june(10, "07:30"), ["a1"], { botName });
      if (refusal) refusals = [refused(refusal)];
      const away = spyOn(heldAlerts, refusal ? "releaseHeldAlerts" : "markHeldAlertsSent").mockImplementation(async () => {
        pass(25_000);
        await sleep(0);
        throw new Error("invented: connect timeout");
      });
      restore.push(() => away.mockRestore());
      await mine("08:00");
      await sleep(10);
      expect([away.mock.calls.length, limits.size, logged.filter((l) => l.startsWith("Could not"))]).toEqual([4, 0, [expect.stringContaining("will try again")]]);
      away.mockRestore();
      restore.push(tenMinutesPass());
      for (const clock of ["08:12", "08:13"]) await mine(clock);
      expect([berths(), notices(), (await states()).map((s) => s.slice(0, 3))]).toEqual([["a1"], 0, [["a1", true, false]]]);
    });
  }

  test("a write that is answered leaves no timer behind", async () => {
    await hold(june(10, "07:30"), ["a1"], { botName });
    const timers = spyOn(globalThis, "setTimeout");
    restore.push(() => timers.mockRestore());
    await mine("08:00");
    expect([timers.mock.calls.filter(([, ms]) => ms === 60_000).length, limits.size]).toEqual([3, 0]); // close, store, link
  });
});

test("a notice ended by a refusal whose answer is lost has its one activity entry", async () => {
  await hold(june(10, "07:30"), ["a1"]);
  await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented', notice_attempts = 4`;
  refusals = [refused(403)];
  const real = heldAlerts.settleFailureNotice;
  const settle = spyOn(heldAlerts, "settleFailureNotice").mockImplementationOnce(async (...args) => {
    await real(...args);
    throw new Error("invented: the answer was lost");
  });
  for (const clock of ["09:00", "09:01"]) await tick(june(10, clock));
  settle.mockRestore();
  expect((await rows())[0]!.notice_done_at).not.toBeNull();
  expect(activity).toEqual([expect.stringMatching(/^error: 1 alert\(s\) were not delivered, and the notice about them was refused: .*403/)]);
});

test("a notice whose sender dies every time ends after five, with one activity entry", async () => {
  await hold(june(10, "07:30"), ["a1"]);
  await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented', attempts = 5`;
  const restore = shortReservations();
  let sends = 0;
  // The send never returns, so this process learns nothing about it: each tick is a new process.
  const dying = { sendMessage: () => (sends++, new Promise(() => {})) } as unknown as Api;
  for (let i = 0; i < 8; i++) {
    const before = sends;
    let done = false;
    void sendDueDigests(dying, bot(), () => june(10, "09:00") + i * 660_000).then(() => (done = true));
    for (let n = 0; n < 200 && !done && sends === before; n++) await sleep(5);
    await sleep(5);
  }
  restore();
  expect(sends).toBe(5);
  expect(activity).toEqual([expect.stringMatching(/^error: 1 alert\(s\) were not delivered, and .*notice/)]);
  expect(await hasDigestWork(bot(), () => june(10, "12:00"))).toBe(false);
});

test("no test above has put the real Bun.sleep back", () => {
  expect(Bun.sleep).toBe(noWait);
});

test("a claim and a notice are given up only after grammY's own request timeout", async () => {
  await hold(june(10, "07:30"), ["a1"]);
  await getDb()`UPDATE held_alerts SET failed_at = now(), last_error = 'invented', attempts = 5`;
  const sweep = spyOn(heldAlerts, "failStaleHeldAlerts");
  const reserve = spyOn(heldAlerts, "reserveFailureNotice");
  await tick(june(10, "09:00"));
  const waits = [sweep.mock.calls[0]![1], reserve.mock.calls[0]![2]];
  sweep.mockRestore();
  reserve.mockRestore();
  for (const ms of waits) expect(ms).toBeGreaterThan(500_000); // `timeoutSeconds`, which nothing here sets
});
