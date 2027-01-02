/**
 * `runWatchers` with the digest switch on and off, on the test database with a fake Telegram and
 * Slack and invented alerts.
 *
 * Own `bun test` process: `mock.module` on the checkers.
 */
import { afterEach, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import type { App } from "@slack/bolt";
import type { Api } from "grammy";
import type { BotConfig } from "../bots/config.ts";
import type { HaikuTelemetry, HaikuUsage } from "../scheduler/executor.ts";
import type { Watcher, WatcherAlert, WatcherType } from "../types.ts";
import { makeWatcher } from "../test/fixtures.ts";
import { setupTestDb } from "../test/setup-db.ts";

/** What the checker finds: the same on every run, as unread mail is. */
let found: WatcherAlert[];
let coveredFrom: Date | null;
let mailsFound: number | null;
/** What the mail check's model call reports having used. */
let spent: HaikuUsage | null;
let checkerError: Error | null;
let checks = 0;
/** Set: the next check waits for it. */
let checkerGate: Promise<void> | null = null;
const check = async () => {
  checks++;
  const wait = checkerGate;
  checkerGate = null;
  await wait;
  if (checkerError) throw checkerError;
  return found;
};
for (const [file, fn] of [["anthropic", "checkAnthropic"], ["news", "checkNews"], ["wiki-committer", "checkWikiCommitter"]] as const) {
  const real = await import(`./${file}.ts`);
  mock.module(`./${file}.ts`, () => ({ ...real, [fn]: check }));
}
// As the real one by default: a post the row has recorded is not offered again.
const x = await import("./x.ts");
mock.module("./x.ts", () => ({
  ...x,
  checkX: async (w: Watcher) => (await check()).filter((a) => !a.trackingIds?.some((id) => w.lastNotifiedIds.includes(id))),
}));
const email = await import("./email.ts");
mock.module("./email.ts", () => ({ ...email, checkEmail: async (_w: Watcher, _dir: string, _bot: string, telemetry?: HaikuTelemetry) => {
  const alerts = await check();
  if (spent) telemetry?.onUsage?.(spent);
  return { alerts, coveredFrom, mailsFound };
} }));

const timeout = await import("./timeout.ts");
const realNet = timeout.computeWatcherTimeoutMs;
/** A checker's time limit, when a test cannot wait for the real one. */
let netMs: number | null = null;
mock.module("./timeout.ts", () => ({ ...timeout, computeWatcherTimeoutMs: (w: Watcher) => netMs ?? realNet(w) }));

const heldAlerts = await import("../db/held-alerts.ts");
const { runWatchers, getDueWatchers, notifiedEntriesFor, __resetCheckerGuardForTest } = await import("./runner.ts");
const { sendDueDigests } = await import("./digest-sender.ts");
const { HEALTH_ALERT_SOURCE } = await import("./source-health.ts");
const { getDb } = await import("../db/client.ts");
const messagesDb = await import("../db/messages.ts");
const watchersDb = await import("../db/watchers.ts");
const { saveWatcher, getWatcherById } = watchersDb;
const { upsertUserSettings } = await import("../db/user-settings.ts");
const { registerSlackApp } = await import("../slack/registry.ts");
const { activityLog } = await import("../observability/activity-log.ts");

setupTestDb();

const USER = "4242";
const ON = { name: "harbourbot", dir: "/nonexistent", persona: "", alertDigest: { slots: ["08:00"] } } as unknown as BotConfig;
const OFF = { ...ON, alertDigest: undefined } as BotConfig;

let calls: unknown[][];
let telegramDown: boolean;
/** While true a send reaches Telegram and never gets an answer. */
let telegramHangs: boolean;
let hanging: (() => void) | null;
const api = {
  sendMessage: async (...args: unknown[]) => {
    if (telegramDown) throw new Error("invented outage");
    calls.push(args);
    if (telegramHangs) await new Promise<void>((answer) => (hanging = answer));
    return { message_id: 700 + calls.length };
  },
} as unknown as Api;
let slack: string[];
/** Set: the next post waits for it. */
let slackGate: Promise<void> | null;
const postMessage = async (m: { text: string }) => {
  const wait = slackGate;
  slackGate = null;
  await wait;
  slack.push(m.text);
  return { ts: "1" };
};
registerSlackApp("harbourbot", { client: { chat: { postMessage } } } as unknown as App);
let activity: string[];
activityLog.subscribe((e) => activity.push(e.text));

beforeEach(() => {
  [found, calls, slack, activity] = [[], [], [], []];
  [coveredFrom, mailsFound, checkerError, telegramDown] = [null, null, null, false];
  [telegramHangs, hanging, slackGate] = [false, null, null];
  [checks, checkerGate, netMs, spent] = [0, null, null, null];
  __resetCheckerGuardForTest();
});
afterEach(() => {
  setSystemTime();
});

const mail = (id: string, urgency: WatcherAlert["urgency"] = "low"): WatcherAlert =>
  ({ id, source: "email", sender: "Harbour office", subject: id, summary: `**Fra:** Harbour ${id} — Berth ${id}`, urgency });
const deadSource: WatcherAlert = { id: "watcher-health:w:x:never:0", source: HEALTH_ALERT_SOURCE, summary: "⚠️ invented dead source", urgency: "high" };

async function watcher(type: WatcherType, over: Record<string, unknown> = {}): Promise<string> {
  return saveWatcher({ ...makeWatcher({ userId: USER, botName: "harbourbot", name: "Harbour" }), type, ...over } as Parameters<typeof saveWatcher>[0]);
}
async function run(id: string, bot: BotConfig, over: Partial<Watcher> = {}): Promise<Watcher> {
  await runWatchers(api, bot, undefined, [{ ...(await getWatcherById(id))!, ...over }]);
  return (await getWatcherById(id))!;
}
/** Start a run and return while its at-once send hangs; `ended` settles only after {@link hanging}. */
async function runUntilSendHangs(id: string, over: Partial<Watcher> = {}): Promise<{ ended: Promise<Watcher> }> {
  telegramHangs = true;
  const ended = run(id, ON, over);
  for (let i = 0; i < 200 && !hanging; i++) await Bun.sleep(10);
  expect(hanging).not.toBeNull();
  telegramHangs = false;
  return { ended };
}
const queue = async () => (await getDb()`SELECT alert_id FROM held_alerts ORDER BY id`).map((r) => r.alert_id as string);
const saved = () => getDb()`SELECT content, source, telegram_message_id FROM messages ORDER BY created_at`;
const WEEK = 7 * 24 * 3_600_000;

describe("switch off", () => {
  test("today's message, row and recorded ids, word for word", async () => {
    found = [mail("a1", "high"), mail("a2"), { ...mail("s1"), silent: true, trackingIds: ["t1"] }];
    const after = await run(await watcher("email"), OFF);
    const text = "\u{1F4E8} **Harbour**\n \u{1F534} **Fra:** Harbour a1 — Berth a1\n\n **Fra:** Harbour a2 — Berth a2";
    expect(calls).toEqual([[USER, text.replace(/\*\*(.*?)\*\*/g, "<b>$1</b>"), { parse_mode: "HTML" }]]);
    expect([...(await saved())]).toEqual([{ content: text, source: "watcher:email", telegram_message_id: "701" }]);
    expect(after.lastNotifiedIds).toEqual(notifiedEntriesFor("email", found));
    expect(activity).toEqual(['Watcher "Harbour" sent 2 alert(s)']);
    expect(await queue()).toEqual([]);
  });

  test("a mixed run with a Slack channel: one Telegram message, then one Slack message with the same alerts, and one row", async () => {
    found = [mail("a1"), mail("u1", "high"), mail("a2")];
    const after = await run(await watcher("email", { config: { slackChannels: ["C0123456789"] } }), OFF);
    const text = "\u{1F4E8} **Harbour**\n **Fra:** Harbour a1 — Berth a1\n\n \u{1F534} **Fra:** Harbour u1 — Berth u1\n\n **Fra:** Harbour a2 — Berth a2";
    expect(calls).toEqual([[USER, text.replace(/\*\*(.*?)\*\*/g, "<b>$1</b>"), { parse_mode: "HTML" }]]);
    expect(slack).toEqual([text.replace(/\*\*(.*?)\*\*/g, "*$1*")]);
    expect((await saved()).map((r) => r.content)).toEqual([text]);
    expect(after.lastNotifiedIds).toEqual(notifiedEntriesFor("email", found));
  });

  test("the weekly digest has sound, and a failed send records nothing", async () => {
    found = [{ ...mail("w1"), source: "x" }, { ...mail("s1"), silent: true }];
    const id = await watcher("x", { intervalMs: WEEK });
    telegramDown = true;
    expect((await run(id, OFF)).lastNotifiedIds).toEqual([]);
    telegramDown = false;
    await run(id, OFF);
    expect(calls.map((c) => c[2])).toEqual([{ parse_mode: "HTML" }]);
  });
});

describe("switch on", () => {
  test("a held alert is recorded as notified: no message, no row, and not held again", async () => {
    coveredFrom = new Date("2026-06-10T06:00:00Z");
    found = [mail("a1"), mail("a2", "medium"), { ...mail("s1"), silent: true, trackingIds: ["t1"] }];
    const id = await watcher("email");
    const after = await run(id, ON);
    expect([calls, [...(await saved())], await queue()]).toEqual([[], [], ["a1", "a2"]]);
    expect(after.lastNotifiedIds).toEqual(notifiedEntriesFor("email", found));
    expect(activity).toEqual(['Watcher "Harbour" held 2 alert(s)']);
    expect((await getDb()`SELECT last_success_at FROM watchers`)[0]!.last_success_at).toEqual(coveredFrom);
    activity = [];
    await run(id, ON);
    expect([await queue(), activity]).toEqual([["a1", "a2"], []]);
  });

  test("an alert already in the queue counts as held", async () => {
    found = [mail("a1")];
    const id = await watcher("email");
    await heldAlerts.holdAlerts((await getWatcherById(id))!, found);
    expect((await run(id, ON)).lastNotifiedIds).toContain("a1");
    expect([calls, await queue()]).toEqual([[], ["a1"]]);
  });

  test("urgent mail goes at once with sound, the rest of the run is held", async () => {
    found = [mail("a1"), mail("u1", "high")];
    const after = await run(await watcher("email"), ON);
    expect(calls).toEqual([[USER, expect.stringContaining("Berth u1"), { parse_mode: "HTML" }]]);
    expect(calls[0]![1]).not.toContain("a1");
    expect((await saved()).map((r) => r.content)).toEqual([expect.not.stringContaining("a1")]);
    expect(after.lastNotifiedIds).toEqual(notifiedEntriesFor("email", found));
    expect(await queue()).toEqual(["a1"]);
  });

  test("the weekly digest is sent whole without sound; with a dead source beside it, with sound", async () => {
    found = [{ ...mail("w1"), source: "anthropic" }];
    await run(await watcher("anthropic", { intervalMs: WEEK }), ON);
    found = [{ ...mail("w2"), source: "anthropic" }, deadSource];
    await run(await watcher("anthropic", { intervalMs: WEEK, name: "Other" }), ON);
    expect(calls.map((c) => c[2])).toEqual([{ parse_mode: "HTML", disable_notification: true }, { parse_mode: "HTML" }]);
    expect(await queue()).toEqual([]);
  });

  test("Run now sends everything at once", async () => {
    found = [mail("a1")];
    await run(await watcher("email"), ON, { forceNextRun: true });
    expect([calls.length, await queue()]).toEqual([1, []]);
  });

  test("a watcher that fails says so at once", async () => {
    checkerError = new Error("invented failure");
    await run(await watcher("news", { intervalMs: WEEK }), ON); // weekly: escalates on the first failure
    expect(calls.map((c) => c[1])).toEqual([expect.stringContaining("invented failure")]);
  });

  test("the urgent send fails: the held mail and the silent ids are recorded, the next run offers only the urgent one", async () => {
    coveredFrom = new Date("2026-06-10T06:00:00Z");
    const [held, urgent, silent] = [mail("a1"), mail("u1", "high"), { ...mail("s1"), silent: true, trackingIds: ["t1"] }];
    found = [held, urgent, silent];
    const id = await watcher("email");
    telegramDown = true;
    const failed = await run(id, ON);
    expect(failed.lastNotifiedIds).toEqual(["a1", "s1", "t1"]);
    expect((await getDb()`SELECT last_success_at FROM watchers`)[0]!.last_success_at).toBeNull();
    telegramDown = false;
    await run(id, ON);
    expect(calls.map((c) => c[1])).toEqual([expect.stringMatching(/Berth u1$/)]);
    expect(await queue()).toEqual(["a1"]);
  });

  test("the failed urgent mail is offered again also when a held one has the same content hash", async () => {
    const same = "**Fra:** Harbour — Invented notice";
    found = [{ ...mail("a1"), summary: same }, { ...mail("u1", "high"), summary: same }];
    const id = await watcher("email");
    telegramDown = true;
    expect((await run(id, ON)).lastNotifiedIds).toEqual(["a1"]);
    telegramDown = false;
    await run(id, ON);
    expect([calls.length, await queue()]).toEqual([1, ["a1"]]);
  });

  test("the failed urgent mail is offered again also when the next run words it as the held one was", async () => {
    const worded = "**Fra:** Harbour — Notice from Invented Pier";
    found = [{ ...mail("a1"), summary: worded }, { ...mail("u1", "high"), summary: "**Fra:** Harbour — Notice about Crane Seven" }];
    const id = await watcher("email");
    telegramDown = true;
    await run(id, ON);
    telegramDown = false;
    found = [mail("a1"), { ...mail("u1", "high"), summary: worded }];
    await run(id, ON);
    expect(calls.map((c) => c[1])).toEqual([expect.stringContaining("Invented Pier")]);
    expect(await queue()).toEqual(["a1"]);
  });

  test("an id the held and the failed urgent alert share is not recorded", async () => {
    found = [{ ...mail("a1"), trackingIds: ["u1"] }, mail("u1", "high")];
    const id = await watcher("email");
    telegramDown = true;
    expect((await run(id, ON)).lastNotifiedIds).not.toContain("u1");
    telegramDown = false;
    await run(id, ON);
    expect(calls.map((c) => c[1])).toEqual([expect.stringContaining("Berth u1")]);
  });

  test("the held ids are recorded before the at-once send has an answer, and nothing else on the row", async () => {
    found = [mail("a1"), mail("u1", "high"), { ...mail("s1"), silent: true, trackingIds: ["t1"] }];
    const id = await watcher("email");
    const lastRun = new Date("2026-06-09T06:00:00Z");
    await getDb()`UPDATE watchers SET last_run_at = ${lastRun}, last_notified_ids = '["old"]', force_next_run = true`;
    const { ended } = await runUntilSendHangs(id, { forceNextRun: false }); // "Run now" pressed after the tick read the row
    const during = (await getWatcherById(id))!;
    expect(during.lastNotifiedIds).toEqual(["old", "a1", "s1", "t1"]);
    expect([during.lastRunAt, during.forceNextRun]).toEqual([lastRun.getTime(), true]);
    hanging!();
    const after = await ended;
    expect(after.lastNotifiedIds).toEqual(["old", ...notifiedEntriesFor("email", found)]);
    expect(after.lastRunAt).toBeGreaterThan(lastRun.getTime());
  });

  test("a full row keeps its newest 600 ids when the held ones are recorded before the send", async () => {
    found = [mail("a1"), mail("u1", "high")];
    const id = await watcher("email");
    const old = Array.from({ length: 600 }, (_, i) => `old${i}`);
    await watchersDb.recordNotifiedIds(id, old);
    await runUntilSendHangs(id);
    expect((await getWatcherById(id))!.lastNotifiedIds).toEqual([...old.slice(1), "a1"]);
  });

  test("recording the ids fails, before the send and after it: the run goes on and records them at its end", async () => {
    const record = spyOn(watchersDb, "recordNotifiedIds").mockRejectedValue(new Error("invented"));
    found = [mail("a1"), mail("u1", "high")];
    const after = await run(await watcher("email"), ON);
    const tries = record.mock.calls.length;
    record.mockRestore();
    expect([tries, calls.length, await queue()]).toEqual([2, 1, ["a1"]]);
    expect(after.lastNotifiedIds).toEqual(notifiedEntriesFor("email", found));
  });

  test("a mail held by a run that was cut, then scored high: it reaches the phone once", async () => {
    found = [mail("a1"), mail("u1", "high")];
    const id = await watcher("email");
    await runUntilSendHangs(id); // and it never ends, as after a kill
    __resetCheckerGuardForTest();
    found = [mail("a1", "high")];
    await run(id, ON);
    await sendDueDigests(api, OFF); // switch off: everything held is due
    expect(calls.map((c) => String(c[1])).filter((text) => text.includes("a1")).length).toBe(1);
  });

  test("an X block beside a dead source whose send fails: one copy of the block, though its id is new on every run", async () => {
    const id = await watcher("x");
    for (const [n, down] of [[1, true], [2, false]] as const) {
      found = [{ id: `x-digest-${n}`, source: "x", summary: `**X** — The Harbour Crane post, wording ${n}00`, urgency: "medium", trackingIds: ["tweet1"] }, deadSource];
      telegramDown = down;
      await run(id, ON);
    }
    expect([await queue(), calls.length]).toEqual([["x-digest-1"], 1]);
  });

  describe("the queue cannot take them", () => {
    const broken = () => spyOn(heldAlerts, "holdAlerts").mockRejectedValue(Object.assign(new Error('relation "held_alerts" does not exist'), { code: "42P01" }));
    test("all go out at once in one message, as today", async () => {
      const hold = broken();
      found = [mail("a1"), mail("u1", "high")];
      const after = await run(await watcher("email"), ON);
      hold.mockRestore();
      expect(calls).toEqual([[USER, expect.stringMatching(/Berth a1[\s\S]*Berth u1/), { parse_mode: "HTML" }]]);
      expect((await saved()).length).toBe(1);
      expect(after.lastNotifiedIds).toEqual(notifiedEntriesFor("email", found));
    });
    test("and the send fails too: nothing is recorded", async () => {
      const hold = broken();
      found = [mail("a1"), { ...mail("s1"), silent: true }];
      telegramDown = true;
      const after = await run(await watcher("email"), ON);
      hold.mockRestore();
      expect(after.lastNotifiedIds).toEqual([]);
    });
  });
});

describe("a run that has not ended", () => {
  test("blocks a second one, so that the older run's last write drops no id", async () => {
    found = [mail("a1"), mail("u1", "high")];
    const id = await watcher("email");
    const { ended } = await runUntilSendHangs(id);
    const before = (await getWatcherById(id))!;
    found = [mail("b1"), mail("u1", "high")];
    const skipped = await run(id, ON);
    hanging!();
    const recorded = (await ended).lastNotifiedIds;
    expect((await queue()).filter((a) => !recorded.includes(a))).toEqual([]);
    expect(skipped).toEqual(before);
    expect((await run(id, ON)).lastNotifiedIds).toContain("b1"); // the slot is free again
    expect([await queue(), calls.length]).toEqual([["a1", "b1"], 1]);
  });

  test("blocks for ten minutes from its check, and no longer", async () => {
    const start = Date.now();
    let checked!: () => void;
    checkerGate = new Promise((resolve) => (checked = resolve));
    found = [mail("u1", "high")];
    const id = await watcher("email");
    const first = runUntilSendHangs(id);
    while (checks === 0) await Bun.sleep(5);
    setSystemTime(new Date(start + 2 * 60_000)); // the check took two minutes
    checked();
    await first;
    const checksAt = async (minutes: number) => {
      setSystemTime(new Date(start + minutes * 60_000));
      await run(id, ON);
      return checks;
    };
    expect([await checksAt(11.5), await checksAt(12.5)]).toEqual([1, 2]);
  });

  test("a check that outlives its time limit still blocks after its run has failed, up to twice the limit", async () => {
    const id = await watcher("email");
    let settle!: () => void;
    checkerGate = new Promise((resolve) => (settle = resolve));
    netMs = 20;
    await run(id, ON);
    netMs = 60_000;
    await run(id, ON);
    expect(checks).toBe(1);
    const other = await watcher("email", { name: "Other" });
    checkerGate = new Promise(() => {});
    netMs = 20;
    await run(other, ON);
    await Bun.sleep(45);
    await run(other, ON);
    expect(checks).toBe(3);
    settle();
    await Bun.sleep(0);
    await run(id, ON);
    expect(checks).toBe(4);
  });
});

describe("Slack", () => {
  const channels = { config: { slackChannels: ["C0123456789"] } };
  const berths = () => slack.map((t) => t.match(/Berth \w+/g));
  test("gets the held alerts as it would with the switch off, and the at-once ones in their own message", async () => {
    found = [mail("a1"), mail("a2")];
    await run(await watcher("email", channels), OFF);
    await run(await watcher("email", channels), ON);
    expect(slack).toEqual([slack[0]!, slack[0]!]);
    slack = [];
    found = [mail("a1"), mail("u1", "high"), mail("a2")];
    await run(await watcher("email", channels), ON);
    expect(berths()).toEqual([["Berth a1", "Berth a2"], ["Berth u1"]]);
  });
  test("a run cut during the urgent send: the held alerts are there already, and each alert comes once", async () => {
    found = [mail("a1"), mail("u1", "high")];
    const id = await watcher("email", channels);
    await runUntilSendHangs(id);
    expect(berths()).toEqual([["Berth a1"]]);
    __resetCheckerGuardForTest(); // a restart
    await run(id, ON);
    expect(berths()).toEqual([["Berth a1"], ["Berth u1"]]);
  });
  test("a slow Slack does not hold back the urgent mail; the messages keep their order, and the run waits for them", async () => {
    let answer!: () => void;
    const slowSlack = () => (slackGate = new Promise((resolve) => (answer = resolve)));
    const id = await watcher("email", channels);
    slowSlack();
    found = [mail("a1"), mail("u1", "high")];
    const mixed = run(id, ON);
    for (let i = 0; i < 100 && calls.length === 0; i++) await Bun.sleep(10);
    expect(calls.length).toBe(1);
    await Bun.sleep(30);
    expect(berths()).toEqual([]);
    answer();
    await mixed;
    slowSlack();
    found = [mail("a2")];
    const heldOnly = run(id, ON);
    expect(await Promise.race([heldOnly, Bun.sleep(100).then(() => "waits")])).toBe("waits");
    answer();
    await heldOnly;
    expect(berths()).toEqual([["Berth a1"], ["Berth u1"], ["Berth a2"]]);
  });
  test("the post of the held alerts rejects during the urgent send: nothing unhandled, and the run ends as it would", async () => {
    let broken = 1;
    registerSlackApp("brokenslack", {
      get client() {
        if (broken-- > 0) throw new Error("invented: no Slack client");
        return { chat: { postMessage } };
      },
    } as unknown as App);
    const unhandled: unknown[] = [];
    const note = (err: unknown) => unhandled.push(err);
    process.on("unhandledRejection", note);
    found = [mail("a1"), mail("u1", "high")];
    const id = await watcher("email", { config: { slackChannels: ["C0123456789"], slackBot: "brokenslack" } });
    const { ended } = await runUntilSendHangs(id);
    await Bun.sleep(20);
    hanging!();
    const after = await ended;
    process.off("unhandledRejection", note);
    expect([unhandled, broken, berths()]).toEqual([[], -1, [["Berth u1"]]]);
    expect(after.lastNotifiedIds).toEqual(notifiedEntriesFor("email", found));
    expect(activity).toEqual(['Watcher "Harbour" held 1 alert(s)', 'Watcher "Harbour" sent 1 alert(s)']);
  });
  test("a failed urgent send: the held alerts now, the urgent one when it gets out", async () => {
    found = [mail("a1"), mail("u1", "high")];
    const id = await watcher("email", channels);
    telegramDown = true;
    await run(id, ON);
    telegramDown = false;
    await run(id, ON);
    expect(berths()).toEqual([["Berth a1"], ["Berth u1"]]);
  });
});

/** The database refuses the first `times` updates of a watcher's row, until the returned function runs. */
async function refuseRowUpdates(times: number): Promise<() => Promise<unknown>> {
  await getDb().unsafe(`
    CREATE SEQUENCE refused_updates;
    CREATE FUNCTION refuse_row_update() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF nextval('refused_updates') <= ${times} THEN RAISE EXCEPTION 'invented outage'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER refuse_row_update BEFORE UPDATE ON watchers FOR EACH ROW EXECUTE FUNCTION refuse_row_update()`);
  return () => getDb().unsafe("DROP FUNCTION refuse_row_update CASCADE; DROP SEQUENCE refused_updates");
}

describe("a run whose last write fails", () => {
  test("with only silent alerts: their ids are recorded all the same", async () => {
    found = [{ ...mail("s1"), silent: true, trackingIds: ["t1"] }];
    const id = await watcher("email");
    const restore = await refuseRowUpdates(1);
    const after = await run(id, OFF).finally(restore);
    expect(after.lastNotifiedIds).toEqual(notifiedEntriesFor("email", found));
  });

  test("ids that could not be written stay known when an older run's write succeeds", async () => {
    found = [mail("u1", "high")];
    const id = await watcher("email");
    const { ended } = await runUntilSendHangs(id);
    __resetCheckerGuardForTest(); // the older run no longer blocks
    found = [mail("u2", "high")];
    const restore = await refuseRowUpdates(100);
    await run(id, ON).finally(restore);
    hanging!();
    await ended;
    await run(id, ON);
    expect(calls.map((c) => String(c[1]).match(/Berth \w+/)![0])).toEqual(["Berth u1", "Berth u2"]);
  });
});

describe("the ids on the row", () => {
  test("stay when the check fails, and when quiet hours skip the run", async () => {
    const id = await watcher("email");
    await watchersDb.recordNotifiedIds(id, ["old"]);
    checkerError = new Error("invented failure");
    expect((await run(id, ON)).lastNotifiedIds).toEqual(["old"]);
    const hour = new Date().getUTCHours();
    await upsertUserSettings(USER, { quietStart: hour, quietEnd: (hour + 2) % 24, timezone: "UTC" });
    expect((await run(id, ON)).lastNotifiedIds).toEqual(["old"]);
    expect(checks).toBe(1);
  });

  test("a full row takes the failure alert's id, so the next failure does not send it again", async () => {
    const id = await watcher("news", { intervalMs: WEEK });
    const old = Array.from({ length: 600 }, (_, i) => `old${i}`);
    await watchersDb.recordNotifiedIds(id, old);
    checkerError = new Error("invented failure");
    expect((await run(id, ON)).lastNotifiedIds).toEqual([...old.slice(1), expect.stringMatching(/^watcher-health:/)]);
    await run(id, ON);
    expect([checks, calls.length]).toEqual([2, 1]);
  });
});

describe("a row with a set hour", () => {
  const WEEKLY = { intervalMs: WEEK, config: { hour: 10 } };
  /** Oslo wall time, winter. */
  const oslo = (day: number, hour: number, minute = 0) => new Date(Date.UTC(2027, 0, day, hour - 1, minute));
  const ranAt = (id: string, at: Date) => getDb()`UPDATE watchers SET last_run_at = ${at} WHERE id = ${id}`;
  const due = async (at: Date) => { setSystemTime(at); return (await getDueWatchers("harbourbot")).map((w) => w.id); };
  const quiet = (quietStart: number, quietEnd: number) => upsertUserSettings(USER, { quietStart, quietEnd, timezone: "Europe/Oslo" });

  test("that started late one week starts at its hour the next", async () => {
    const id = await watcher("news", WEEKLY);
    await ranAt(id, oslo(4, 22, 53));
    expect(await due(oslo(11, 9, 59))).toEqual([]);
    expect(await due(oslo(11, 10))).toEqual([id]);
  });

  test("waits out the quiet hours and starts at its hour the next day", async () => {
    await quiet(23, 7);
    const id = await watcher("news", WEEKLY);
    await ranAt(id, oslo(4, 10, 5));
    expect(await due(oslo(11, 23, 10))).toEqual([]);
    expect(await due(oslo(12, 7, 30))).toEqual([]);
    expect(await due(oslo(12, 10))).toEqual([id]);
  });

  test("set to an hour before the quiet hours end starts when they do", async () => {
    await quiet(23, 7);
    const id = await watcher("news", { intervalMs: WEEK, config: { hour: 6 } });
    await ranAt(id, oslo(4, 7));
    expect(await due(oslo(11, 6, 30))).toEqual([]);
    expect(await due(oslo(11, 7))).toEqual([id]);
  });

  test("keeps its week when the quiet hours begin after the scheduler looked", async () => {
    await quiet(23, 7);
    const id = await watcher("news", WEEKLY);
    await ranAt(id, oslo(4, 10, 5));
    setSystemTime(oslo(11, 23, 1));
    expect((await run(id, OFF)).lastRunAt).toBe(oslo(4, 10, 5).getTime());
    expect(checks).toBe(0);
  });

  test("is skipped and marked when the quiet hours cover the rest of its day, so it never waits for ever", async () => {
    await quiet(22, 8);
    const id = await watcher("news", { intervalMs: WEEK, config: { hour: 23 } });
    await ranAt(id, oslo(4, 23, 5));
    expect(await due(oslo(11, 23, 5))).toEqual([id]);
    expect((await run(id, OFF)).lastRunAt).not.toBe(oslo(4, 23, 5).getTime());
    expect(checks).toBe(0);
  });

  test("starts in the quiet hours when it is forced, or is the wiki committer", async () => {
    await quiet(23, 7);
    const sweep = await watcher("wiki-committer", WEEKLY);
    const forced = await watcher("news", WEEKLY);
    await getDb()`UPDATE watchers SET force_next_run = true WHERE id = ${forced}`;
    expect((await due(oslo(11, 23, 10))).sort()).toEqual([sweep, forced].sort());
  });

  test("an owner's time zone that is none fails that owner's row alone", async () => {
    const other = await watcher("news", { ...WEEKLY, userId: "owner-2" });
    await upsertUserSettings("owner-2", { quietStart: 23, quietEnd: 7, timezone: "Oslo" });
    const id = await watcher("news", WEEKLY);
    for (const w of [other, id]) await ranAt(w, oslo(4, 10, 5));
    expect((await due(oslo(11, 10))).sort()).toEqual([other, id].sort());
    expect((await run(other, OFF)).lastRunAt).not.toBe(oslo(4, 10, 5).getTime());
  });

  test("a row with no set hour is still marked when the quiet hours skip it", async () => {
    await quiet(23, 7);
    const id = await watcher("news", { intervalMs: 3_600_000 });
    await ranAt(id, oslo(11, 21));
    setSystemTime(oslo(11, 23, 10));
    expect((await run(id, OFF)).lastRunAt).not.toBe(oslo(11, 21).getTime());
    expect(checks).toBe(0);
  });
});

describe("the wiki committer in quiet hours", () => {
  const quiet = async () => {
    const hour = new Date().getUTCHours();
    await upsertUserSettings(USER, { quietStart: hour, quietEnd: (hour + 2) % 24, timezone: "UTC" });
    found = [{ id: "sweep", source: "wiki-committer", summary: "Swept 3 invented files", urgency: "low" }];
    return watcher("wiki-committer", { config: { slackChannels: ["C0123456789"] } });
  };
  test("switch on: its alert is held, with no row", async () => {
    await run(await quiet(), ON);
    expect([await queue(), (await saved()).length, calls, slack]).toEqual([["sweep"], 0, [], []]);
  });
  test("switch off, and the row cannot be saved: the alert is not recorded, so a later run writes it", async () => {
    const id = await quiet();
    const save = spyOn(messagesDb, "saveMessage").mockRejectedValueOnce(new Error("invented"));
    expect((await run(id, OFF)).lastNotifiedIds).not.toContain("sweep");
    save.mockRestore();
    await run(id, OFF);
    expect((await saved()).map((r) => r.source)).toEqual(["watcher:wiki-committer"]);
  });
  test("switch off, and the run's last write fails once: one row after two runs", async () => {
    const id = await quiet();
    const restore = await refuseRowUpdates(1);
    await run(id, OFF).finally(restore);
    await run(id, OFF);
    expect((await saved()).length).toBe(1);
  });
  test("switch off: a row and no message, as today", async () => {
    await run(await quiet(), OFF);
    expect([await queue(), (await saved()).length, calls, slack]).toEqual([[], 1, [], []]);
  });
});

describe("a watcher's span", () => {
  const TRACE = { traceId: "11111111-1111-4111-8111-111111111111", parentId: "22222222-2222-4222-8222-222222222222" };
  /** One traced run of a watcher, and its finished span. */
  async function traced(id: string, over: Partial<Watcher> = {}): Promise<{ status: string; attributes: Record<string, unknown> }> {
    const spans = () => getDb()`SELECT status, attributes FROM traces WHERE name LIKE 'watcher:%' AND duration_ms IS NOT NULL ORDER BY created_at DESC`;
    const before = (await spans()).length;
    await runWatchers(api, OFF, TRACE, [{ ...(await getWatcherById(id))!, ...over }]);
    for (let i = 0; i < 100 && (await spans()).length === before; i++) await Bun.sleep(20);
    const [span] = await spans();
    return { status: span!.status, attributes: span!.attributes };
  }

  test("names the watcher when it ran, failed, was quiet and was skipped", async () => {
    const id = await watcher("news", { name: "Harbour news" });
    const named = (more: Record<string, unknown>) => expect.objectContaining({ watcherName: "Harbour news", ...more });
    expect(await traced(id)).toEqual({ status: "ok", attributes: named({ alertsFound: 0 }) });

    checkerError = new Error("invented outage");
    expect(await traced(id)).toEqual({ status: "error", attributes: { watcherName: "Harbour news", error: "invented outage" } });
    checkerError = null;

    let open!: () => void;
    checkerGate = new Promise<void>((r) => (open = r));
    const first = runWatchers(api, OFF, undefined, [(await getWatcherById(id))!]);
    while (checkerGate) await Bun.sleep(1);
    expect(await traced(id)).toEqual({ status: "ok", attributes: named({ skippedInFlight: true }) });
    open();
    await first;

    await upsertUserSettings(USER, { quietStart: new Date().getUTCHours(), quietEnd: (new Date().getUTCHours() + 2) % 24, timezone: "UTC" });
    expect(await traced(id)).toEqual({ status: "ok", attributes: named({ quietHoursSkipped: true }) });
  });

  test("a mail check says how many mails its search returned, also when it was none", async () => {
    const id = await watcher("email");
    for (const n of [7, 0]) {
      mailsFound = n;
      expect((await traced(id)).attributes.mailsFound).toBe(n);
    }
    mailsFound = null;
    expect("mailsFound" in (await traced(id)).attributes).toBe(false);
  });

  test("a mail check whose alert did not get out keeps its count and what it used", async () => {
    const id = await watcher("email");
    [found, telegramDown] = [[mail("m1", "high")], true];
    for (const n of [3, 0]) {
      mailsFound = n;
      expect(await traced(id)).toEqual({ status: "error", attributes: { watcherName: "Harbour", mailsFound: n, error: "invented outage" } });
    }
    spent = { model: "m", inputTokens: 5, outputTokens: 2 };
    expect((await traced(id)).attributes).toMatchObject({ mailsFound: 0, model: "m", inputTokens: 5, outputTokens: 2, modelCalls: 1 });
  });

  test("is an error when the alerts were sent but not saved, and the send still shows in the activity", async () => {
    found = [mail("m1", "high")];
    const id = await watcher("email");
    const save = spyOn(messagesDb, "saveMessage").mockRejectedValueOnce(new Error("invented"));
    const span = await traced(id);
    save.mockRestore();
    expect(span).toEqual({ status: "error", attributes: { watcherName: "Harbour", error: "The alerts were sent, but not saved: invented" } });
    expect(activity).toEqual(['Watcher "Harbour" sent 1 alert(s)', 'Watcher "Harbour" failed: The alerts were sent, but not saved: invented']);
  });

  test("and the failure alert name both errors when the run's last write fails too", async () => {
    found = [mail("m1", "high")];
    const id = await watcher("news", { intervalMs: WEEK }); // weekly: escalates on the first failure
    const save = spyOn(messagesDb, "saveMessage").mockRejectedValueOnce(new Error("invented"));
    const restore = await refuseRowUpdates(100);
    const span = await traced(id).finally(restore);
    save.mockRestore();
    const both = "The alerts were sent, but not saved: invented\ninvented outage";
    expect(span.attributes.error).toBe(both);
    expect(calls.map((c) => c[1])).toEqual([expect.stringContaining("Berth m1"), expect.stringContaining(both)]);
  });
});
