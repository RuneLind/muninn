/**
 * The digest step on the real test database with a fake Telegram, on invented alerts. `now` is
 * passed in, in June; the database clock is the real one, so each alert's `queued_at` is set.
 */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { GrammyError, HttpError, type Api } from "grammy";
import type { BotConfig } from "../bots/config.ts";
import * as heldAlerts from "../db/held-alerts.ts";
import type { AlertToHold } from "../db/held-alerts.ts";
import { getDb } from "../db/client.ts";
import * as messages from "../db/messages.ts";
import { saveScheduledTask } from "../db/scheduled-tasks.ts";
import { upsertUserSettings } from "../db/user-settings.ts";
import { deleteWatcher, saveWatcher } from "../db/watchers.ts";
import { activityLog } from "../observability/activity-log.ts";
import { makeScheduledTask, makeWatcher } from "../test/fixtures.ts";
import { setupTestDb } from "../test/setup-db.ts";
import { failureNotice, hasDigestWork, sendDueDigests } from "./digest-sender.ts";

setupTestDb();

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
const api = {
  sendMessage: async (to: string, text: string, opts?: { disable_notification?: boolean }) => {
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
  activity = [];
});
afterAll(activityLog.subscribe((e) => activity.push(`${e.type}: ${e.text}`)));

const alert = (id: string, over: Partial<AlertToHold> = {}): AlertToHold => ({ id, summary: `Berth ${id}`, urgency: "low", ...over });
async function hold(queuedAt: number, ids: (string | AlertToHold)[], over: Parameters<typeof makeWatcher>[0] = {}): Promise<string> {
  const w = { ...makeWatcher({ userId: USER, botName: "harbourbot", name: "Harbour mail", ...over }) };
  const id = await saveWatcher(w);
  const alerts = ids.map((a) => (typeof a === "string" ? alert(a) : a));
  await heldAlerts.holdAlerts({ ...w, id }, alerts);
  await getDb()`UPDATE held_alerts SET queued_at = ${new Date(queuedAt)} WHERE watcher_id = ${id}`;
  return id;
}
/** One scheduler tick's use of the step. */
async function tick(now: number, b = bot()): Promise<boolean> {
  const work = await hasDigestWork(b, now);
  if (work) await sendDueDigests(api, b, now);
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
/** Every claim counts as older than ten minutes: the database clock cannot be moved, and a moved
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

  test("two ticks at once send one digest", async () => {
    await hold(june(10, "07:30"), ["a1", "a2"]);
    await Promise.all(Array.from({ length: 5 }, () => sendDueDigests(api, bot(), june(10, "08:00"))));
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

  test("a 502 does not count, and one after another is sent in the end", async () => {
    await failedRow();
    refusals = Array.from({ length: 7 }, () => refused(502));
    for (let i = 0; i < 9; i++) await tick(june(10, "09:00") + i * 60_000);
    expect(notices().length).toBe(1);
    expect((await rows())[0]!.notice_attempts).toBe(0);
  });

  test("two ticks at once send one notice", async () => {
    await failedRow();
    await Promise.all(Array.from({ length: 5 }, () => sendDueDigests(api, bot(), june(10, "09:00"))));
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
    const sentAt = Date.now();
    await tick(june(10, "08:00"));
    back();
    const clock = spyOn(Date, "now").mockReturnValue(sentAt + 3 * 3_600_000);
    restore.push(() => clock.mockRestore());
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
      await Bun.sleep(5);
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
    const sleep = spyOn(Bun, "sleep").mockResolvedValue(undefined);
    restore.push(() => sleep.mockRestore(), away("releaseHeldAlerts"), tenMinutesPass());
    for (let i = 0; i < 59; i++) await tick(june(10, "08:00") + i * 60_000);
    expect(sent).toEqual([]);
    for (let i = 59; i < 65; i++) await tick(june(10, "08:00") + i * 60_000);
    expect(sent.map((s) => s.text)).toEqual([expect.stringContaining("may not have arrived")]);
  });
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
    void sendDueDigests(dying, bot(), june(10, "09:00") + i * 660_000).then(() => (done = true));
    for (let n = 0; n < 200 && !done && sends === before; n++) await Bun.sleep(5);
    await Bun.sleep(5);
  }
  restore();
  expect(sends).toBe(5);
  expect(activity).toEqual([expect.stringMatching(/^error: 1 alert\(s\) were not delivered, and .*notice/)]);
  expect(await hasDigestWork(bot(), june(10, "12:00"))).toBe(false);
});
