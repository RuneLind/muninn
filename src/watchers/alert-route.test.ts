/** The route of each alert and the slot times: pure, on invented values. */
import { describe, expect, spyOn, test } from "bun:test";
import type { ScheduledTask, Watcher, WatcherAlert, WatcherType } from "../types.ts";
import { alertRoute, digestSlots, itemMode, type AlertRoute } from "./alert-route.ts";
import { briefingFollows, latestSlot, localDay, startOfDay, startOfLocalDay } from "./digest-slots.ts";
import { checkNews } from "./news.ts";
import { HEALTH_ALERT_SOURCE } from "./source-health.ts";

const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;
const on = { forced: false, digestOn: true };

describe("alertRoute", () => {
  const cases: [string, WatcherType, Partial<WatcherAlert>, number, typeof on, AlertRoute][] = [
    ["urgent mail", "email", { urgency: "high" }, HOUR, on, "now"],
    ["ordinary mail", "email", { urgency: "medium" }, HOUR, on, "held"],
    ["a dead source inside a watcher", "x", { source: HEALTH_ALERT_SOURCE, urgency: "high" }, HOUR, on, "now"],
    ["a dead source inside a weekly digest", "anthropic", { source: HEALTH_ALERT_SOURCE }, WEEK, on, "now"],
    ["an Anthropic item scored high", "anthropic", { urgency: "high" }, HOUR, on, "held"],
    ["an X block marked high", "x", { urgency: "high" }, HOUR, on, "held"],
    ["the weekly X digest", "x", { urgency: "high" }, WEEK, on, "now-silent"],
    ["the weekly Anthropic digest", "anthropic", {}, WEEK, on, "now-silent"],
    ["a daily Anthropic digest", "anthropic", {}, WEEK - 1, on, "held"],
    ["a weekly watcher of another type", "wiki-linter", {}, WEEK, on, "held"],
    ["a committed wiki sweep", "wiki-committer", {}, 24 * HOUR, on, "held"],
    ["Run now", "news", {}, HOUR, { ...on, forced: true }, "now"],
    ["Run now on a weekly digest", "x", {}, WEEK, { ...on, forced: true }, "now"],
    ["ordinary mail, switch off", "email", {}, HOUR, { ...on, digestOn: false }, "now"],
    ["a weekly digest, switch off", "x", {}, WEEK, { ...on, digestOn: false }, "now"],
  ];
  test.each(cases)("%s", (_, type, alert, intervalMs, opts, route) => {
    expect(alertRoute({ type, intervalMs }, { source: type, urgency: "low", ...alert }, opts)).toBe(route);
  });

  test("the switch is off without a key and with an empty slot list", () => {
    expect([digestSlots({}), digestSlots({ alertDigest: { slots: [] } }), digestSlots({ alertDigest: { slots: ["08:00"] } })]).toEqual([null, null, ["08:00"]]);
  });
});

describe("itemMode", () => {
  const daily = { intervalMs: 24 * HOUR };
  const cases: [string, Partial<Watcher>, boolean][] = [
    ["an X row", { type: "x", intervalMs: 2 * HOUR }, true],
    ["a daily Anthropic digest", { type: "anthropic", ...daily, config: { digest: true } }, true],
    ["Anthropic Highlights, the gate path", { type: "anthropic", ...daily, config: { gate: true } }, false],
    ["a weekly X digest", { type: "x", intervalMs: WEEK }, false],
    ["a weekly Anthropic digest", { type: "anthropic", intervalMs: WEEK, config: { digest: true } }, false],
    ["Run now", { type: "x", ...daily, forceNextRun: true }, false],
    ["a Slack mirror", { type: "x", ...daily, config: { slackChannels: ["C0123456789"] } }, false],
    ["an empty Slack list", { type: "x", ...daily, config: { slackChannels: [] } }, true],
    ["mail", { type: "email", ...daily, config: { digest: true } }, false],
  ];
  test.each(cases)("%s", (_, over, items) => {
    const watcher = { config: {}, forceNextRun: false, ...over } as Watcher;
    expect(itemMode(watcher, { alertDigest: { slots: ["08:00"] } })).toBe(items);
    expect(itemMode(watcher, {})).toBe(false);
  });
});

const OSLO = "Europe/Oslo";
const iso = (t: number) => new Date(t).toISOString();

describe("latestSlot", () => {
  const SLOTS = ["08:00", "13:00", "20:00"];
  const cases: [string, string, string, string][] = [
    ["on the minute", OSLO, "2026-06-10T08:00:00+02:00", "2026-06-10T06:00:00.000Z"],
    ["one second before, yesterday's last", OSLO, "2026-06-10T07:59:59+02:00", "2026-06-09T18:00:00.000Z"],
    ["two slots slept through, the later one", OSLO, "2026-06-10T21:00:00+02:00", "2026-06-10T18:00:00.000Z"],
    ["over a new year", OSLO, "2027-01-01T01:00:00+01:00", "2026-12-31T19:00:00.000Z"],
    ["winter before the clocks go forward", OSLO, "2026-03-28T08:30:00+01:00", "2026-03-28T07:00:00.000Z"],
    ["the day the clocks go forward", OSLO, "2026-03-29T08:30:00+02:00", "2026-03-29T06:00:00.000Z"],
    ["yesterday's slot, before the change", OSLO, "2026-03-29T07:30:00+02:00", "2026-03-28T19:00:00.000Z"],
    ["the day the clocks go back", OSLO, "2026-10-25T08:30:00+01:00", "2026-10-25T07:00:00.000Z"],
    ["another zone", "America/New_York", "2026-06-10T12:30:00Z", "2026-06-10T12:00:00.000Z"],
  ];
  test.each(cases)("%s", (_, zone, now, slot) => {
    expect(iso(latestSlot(SLOTS, zone, Date.parse(now)))).toBe(slot);
  });

  test("a slot the clock skips comes an hour later by the clock, and one it shows twice comes once", () => {
    expect(iso(latestSlot(["02:30"], OSLO, Date.parse("2026-03-29T12:00:00Z")))).toBe("2026-03-29T01:30:00.000Z");
    expect(iso(latestSlot(["02:30"], OSLO, Date.parse("2026-10-25T12:00:00Z")))).toBe("2026-10-25T00:30:00.000Z");
  });

  test("the local day starts at its own midnight, also on the days of 23 and 25 hours", () => {
    expect(iso(startOfLocalDay(OSLO, Date.parse("2026-03-29T12:00:00Z")))).toBe("2026-03-28T23:00:00.000Z");
    expect(iso(startOfLocalDay(OSLO, Date.parse("2026-10-25T12:00:00Z")))).toBe("2026-10-24T22:00:00.000Z");
  });

  test("a day by its name starts at local midnight, and a moment is on its local day", () => {
    for (const [day, start] of [["2026-06-10", "2026-06-09T22:00:00.000Z"], ["2026-03-30", "2026-03-29T22:00:00.000Z"], ["2026-10-26", "2026-10-25T23:00:00.000Z"]] as const) {
      expect(iso(startOfDay(day, OSLO))).toBe(start);
      expect(localDay(Date.parse(start), OSLO)).toBe(day);
      expect(localDay(Date.parse(start) - 1, OSLO)).not.toBe(day);
    }
  });
});

describe("briefingFollows", () => {
  const slot = Date.parse("2026-06-10T08:00:00+02:00"); // a Wednesday
  const task = (over: Partial<ScheduledTask> = {}) =>
    ({ taskType: "briefing", enabled: true, scheduleHour: 8, scheduleMinute: 0, scheduleDays: null, scheduleIntervalMs: null, timezone: OSLO, platform: "telegram", ...over }) as ScheduledTask;
  const cases: [string, Partial<ScheduledTask>, boolean][] = [
    ["at the slot", {}, true],
    ["15 minutes after", { scheduleMinute: 15 }, true],
    ["16 minutes after", { scheduleMinute: 16 }, false],
    ["a minute before", { scheduleHour: 7, scheduleMinute: 59 }, false],
    ["on this weekday", { scheduleDays: [3] }, true],
    ["on other weekdays", { scheduleDays: [1, 2, 4, 5] }, false],
    ["disabled", { enabled: false }, false],
    ["a reminder", { taskType: "reminder" }, false],
    ["every N hours, so its hour says only when it first ran", { scheduleIntervalMs: 6 * HOUR }, false],
    ["on Slack, which this phone does not hear", { platform: "slack_dm" }, false],
    ["the same time in the task's own zone", { scheduleHour: 2, timezone: "America/New_York" }, true],
  ];
  test.each(cases)("%s", (_, over, follows) => {
    expect(briefingFollows(slot, task(over))).toBe(follows);
  });

  test("a briefing just after midnight follows a slot just before it, by its own weekday", () => {
    const late = Date.parse("2026-06-10T23:55:00+02:00");
    expect(briefingFollows(late, task({ scheduleHour: 0, scheduleMinute: 5, scheduleDays: [4] }))).toBe(true);
    expect(briefingFollows(late, task({ scheduleHour: 0, scheduleMinute: 5, scheduleDays: [3] }))).toBe(false);
  });
});

test("a news alert names its post for the digest line", async () => {
  const rss = `<item><title>Crane &amp; berth</title><link>https://example.com/n1</link><pubDate>Wed, 10 Jun 2026 06:00:00 GMT</pubDate><source url="x">Example Times</source></item>`;
  const fetched = spyOn(globalThis, "fetch").mockResolvedValue(new Response(rss));
  const alerts = await checkNews({ name: "n", config: { filter: "cranes" }, lastRunAt: null } as unknown as Watcher);
  fetched.mockRestore();
  expect(alerts).toEqual([expect.objectContaining({ headline: "Crane & berth", url: "https://example.com/n1", summary: "**Example Times** — Crane & berth\nhttps://example.com/n1" })]);
});
