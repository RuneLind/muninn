import { test, expect, describe } from "bun:test";
import { computeWatcherNextRun, isScheduledTimeDue, osloSlotMs, setTimeOf } from "./schedule.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

type Row = Parameters<typeof computeWatcherNextRun>[0];
const row = (over: Partial<Row>): Row => ({ config: {}, forceNextRun: false, lastRunAt: null, intervalMs: HOUR, ...over });

/** Oslo wall time in winter (UTC+1) and in summer (UTC+2). */
const winter = (y: number, m: number, d: number, h: number, min = 0) => Date.UTC(y, m - 1, d, h - 1, min);
const summer = (y: number, m: number, d: number, h: number, min = 0) => Date.UTC(y, m - 1, d, h - 2, min);

describe("a row with a set hour counts days, not hours", () => {
  // Monday 2026-12-28, started at 22:53 though set for 10:00.
  const late = row({ config: { hour: 10 }, intervalMs: WEEK, lastRunAt: winter(2026, 12, 28, 22, 53) });

  test("a weekly row that started late is due at its own hour a week later", () => {
    expect(isScheduledTimeDue(late, winter(2027, 1, 4, 9, 59))).toBe(false);
    expect(isScheduledTimeDue(late, winter(2027, 1, 4, 10, 0))).toBe(true);
  });

  test("and not a day early", () => {
    expect(isScheduledTimeDue(late, winter(2027, 1, 3, 23, 59))).toBe(false);
  });

  test("a year of weekly starts stays within a minute of the hour", () => {
    let lastRunAt = late.lastRunAt;
    for (let week = 0; week < 52; week++) {
      const { nextRunAt } = computeWatcherNextRun({ ...late, lastRunAt }, lastRunAt! + 1);
      const start = nextRunAt + 30_000; // the tick comes up to a minute later
      const clock = new Date(start).toLocaleTimeString("sv-SE", { timeZone: "Europe/Oslo" });
      expect(clock).toBe("10:00:30");
      lastRunAt = start + 8 * MINUTE; // the row is stamped when the run ends
    }
  });

  test("a daily row that started late is due at its hour the next day", () => {
    const daily = row({ config: { hour: 12 }, intervalMs: DAY, lastRunAt: winter(2027, 1, 1, 17, 53) });
    expect(isScheduledTimeDue(daily, winter(2027, 1, 2, 11, 59))).toBe(false);
    expect(isScheduledTimeDue(daily, winter(2027, 1, 2, 12, 0))).toBe(true);
  });

  test("once a day stays once a day, also with an interval of five minutes", () => {
    for (const intervalMs of [5 * MINUTE, DAY]) {
      const ran = row({ config: { hour: 12 }, intervalMs, lastRunAt: winter(2027, 1, 2, 12, 1) });
      expect(isScheduledTimeDue(ran, winter(2027, 1, 2, 23, 59))).toBe(false);
      expect(isScheduledTimeDue(ran, winter(2027, 1, 3, 12, 0))).toBe(true);
    }
  });

  test("the hour holds across both clock changes", () => {
    const spring = row({ config: { hour: 10 }, intervalMs: WEEK, lastRunAt: winter(2027, 3, 22, 10, 5) });
    expect(isScheduledTimeDue(spring, summer(2027, 3, 29, 9, 59))).toBe(false);
    expect(isScheduledTimeDue(spring, summer(2027, 3, 29, 10, 0))).toBe(true);
    const autumn = row({ config: { hour: 10 }, intervalMs: WEEK, lastRunAt: summer(2026, 10, 19, 10, 5) });
    expect(isScheduledTimeDue(autumn, winter(2026, 10, 26, 9, 59))).toBe(false);
    expect(isScheduledTimeDue(autumn, winter(2026, 10, 26, 10, 0))).toBe(true);
  });

  test("the minute counts", () => {
    const at = row({ config: { hour: 10, minute: 30 } });
    expect(isScheduledTimeDue(at, winter(2027, 1, 4, 10, 29))).toBe(false);
    expect(isScheduledTimeDue(at, winter(2027, 1, 4, 10, 30))).toBe(true);
  });

  test("an interval that is not whole days is rounded: 36 hours is two days, 30 hours is one", () => {
    const ran = { config: { hour: 10 }, lastRunAt: winter(2027, 1, 4, 10) };
    expect(computeWatcherNextRun(row({ ...ran, intervalMs: 36 * HOUR }), winter(2027, 1, 4, 11)).nextRunAt).toBe(winter(2027, 1, 6, 10));
    expect(computeWatcherNextRun(row({ ...ran, intervalMs: 30 * HOUR }), winter(2027, 1, 4, 11)).nextRunAt).toBe(winter(2027, 1, 5, 10));
  });

  test("a row with no set hour is left to the interval the query checks", () => {
    expect(isScheduledTimeDue(row({ lastRunAt: winter(2027, 1, 4, 10) }), winter(2027, 1, 4, 10, 1))).toBe(true);
    expect(isScheduledTimeDue(row({ config: { hour: null } as never }), winter(2027, 1, 4, 3))).toBe(true);
  });

  test("an hour or a minute stored as text counts as the number", () => {
    const r = row({ config: { hour: "23", minute: "15" }, intervalMs: DAY, lastRunAt: winter(2027, 1, 3, 23, 20) });
    expect(isScheduledTimeDue(r, winter(2027, 1, 4, 23, 14))).toBe(false);
    expect(isScheduledTimeDue(r, winter(2027, 1, 4, 23, 15))).toBe(true);
    expect(computeWatcherNextRun(r, winter(2027, 1, 4, 9))).toEqual({ nextRunAt: winter(2027, 1, 4, 23, 15) });
  });

  test("every hour and minute of the day is read as it stands", () => {
    for (let n = 0; n < 60; n++) {
      const hour = n % 24;
      expect(setTimeOf({ config: { hour, minute: n } })).toEqual({ hour, minute: n });
      expect(setTimeOf({ config: { hour: String(hour), minute: String(n) } })).toEqual({ hour, minute: n });
    }
  });

  test("an hour that is none counts as midnight, so the row still starts once a day", () => {
    const ran = winter(2027, 1, 4, 12);
    for (const hour of ["abc", "", " ", "10abc", "10.5", 24, -1, 10.5, NaN, true, [], {}]) {
      const r = row({ config: { hour } as never, intervalMs: 5 * MINUTE, lastRunAt: ran });
      const starts = [5 * MINUTE, 11 * HOUR, 12 * HOUR].map((later) => isScheduledTimeDue(r, ran + later));
      expect({ hour, starts, next: computeWatcherNextRun(r, ran) })
        .toEqual({ hour, starts: [false, false, true], next: { nextRunAt: winter(2027, 1, 5, 0) } });
    }
    for (const minute of ["abc", "5abc", 60, null, -5]) {
      expect(setTimeOf({ config: { hour: 10, minute } })).toEqual({ hour: 10, minute: 0 });
    }
  });
});

describe("computeWatcherNextRun", () => {
  const NOW = winter(2026, 1, 15, 8); // Thursday

  test("forced: the next tick", () => {
    expect(computeWatcherNextRun(row({ forceNextRun: true }), NOW)).toEqual({ nextRunAt: NOW, label: "queued for next tick" });
  });

  test("no set hour: the last run plus the interval, or now when it never ran", () => {
    expect(computeWatcherNextRun(row({ lastRunAt: NOW - 1_000_000 }), NOW)).toEqual({ nextRunAt: NOW - 1_000_000 + HOUR });
    expect(computeWatcherNextRun(row({}), NOW)).toEqual({ nextRunAt: NOW, label: "due now" });
  });

  test("never run: today's hour when it is ahead, now when it has passed", () => {
    const at = row({ config: { hour: 10, minute: 0 } });
    expect(computeWatcherNextRun(at, NOW)).toEqual({ nextRunAt: winter(2026, 1, 15, 10) });
    expect(computeWatcherNextRun(at, winter(2026, 1, 15, 12))).toEqual({ nextRunAt: winter(2026, 1, 15, 12), label: "due now" });
  });

  test("ran today: the hour tomorrow, however short the interval", () => {
    const ran = row({ config: { hour: 10 }, lastRunAt: winter(2026, 1, 15, 10) });
    expect(computeWatcherNextRun(ran, winter(2026, 1, 15, 14))).toEqual({ nextRunAt: winter(2026, 1, 16, 10) });
  });

  test("weekly, ran on Sunday, asked on Monday: next Sunday, not due every day", () => {
    const weekly = row({ config: { hour: 10 }, lastRunAt: winter(2026, 1, 11, 10), intervalMs: WEEK });
    expect(computeWatcherNextRun(weekly, winter(2026, 1, 12, 14))).toEqual({ nextRunAt: winter(2026, 1, 18, 10) });
  });

  test("started late: its own hour, not the late one", () => {
    const every2 = row({ config: { hour: 10 }, lastRunAt: winter(2026, 1, 12, 12), intervalMs: 2 * DAY });
    expect(computeWatcherNextRun(every2, winter(2026, 1, 13, 9))).toEqual({ nextRunAt: winter(2026, 1, 14, 10) });
  });

  test("names the first minute the scheduler's rule lets through", () => {
    // Both clock changes, short and long intervals, and a last run on either side of the hour.
    for (const from of [winter(2027, 1, 4, 0), winter(2027, 3, 26, 0), summer(2026, 10, 23, 0)]) {
      for (const intervalMs of [5 * MINUTE, DAY, 36 * HOUR, WEEK]) {
        for (const hour of [0, 6, 10, 23]) {
          for (const ranAt of [0, 9 * HOUR, 22 * HOUR + 53 * MINUTE]) {
            const r = row({ config: { hour, minute: 15 }, intervalMs, lastRunAt: from + ranAt });
            const now = from + ranAt + 20 * MINUTE;
            const { nextRunAt } = computeWatcherNextRun(r, now);
            expect(isScheduledTimeDue(r, nextRunAt)).toBe(true);
            if (nextRunAt > now) expect(isScheduledTimeDue(r, nextRunAt - MINUTE)).toBe(false);
          }
        }
      }
    }
  });
});

test("osloSlotMs gives the wall time on the day asked for, in both halves of the year", () => {
  expect(osloSlotMs(winter(2026, 12, 31, 23, 30), 10, 5, 1)).toBe(winter(2027, 1, 1, 10, 5));
  expect(osloSlotMs(winter(2027, 3, 27, 12), 10, 0, 1)).toBe(summer(2027, 3, 28, 10));
});
