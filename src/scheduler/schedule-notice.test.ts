import { test, expect, describe } from "bun:test";
import { changedNotice, describeSchedule, goneNotice, notSavedNotice, savedNotice } from "./schedule-notice.ts";
import type { UnusableField } from "./schedule-target.ts";
import { NO_REMINDERS, type ChatNotice } from "../utils/chat-notice.ts";

const at = { scheduleHour: 8, scheduleMinute: 5, scheduleDays: null as number[] | null, scheduleIntervalMs: null as number | null };
const row = { ...at, title: "Ferns", prompt: "Two cups" as string | null, timezone: "Europe/Oslo", platform: "telegram" as const, nextRunAt: null as number | null };
const plain = (n: ChatNotice | null) => n && n.map((p) => (typeof p === "string" ? p : `«${p.literal}»`)).join("");
const MIN = 60_000;

describe("describeSchedule", () => {
  test.each([
    [[], "every day at 08:05"],
    [[0, 1, 2, 3, 4, 5, 6], "every day at 08:05"],
    [[0, 5, 1], "Mon, Fri, Sun at 08:05"],
    [[7], "Sun at 08:05"], [[1, 9], "Mon at 08:05"], [[9], "every day at 08:05"], [[0, 7], "Sun at 08:05"],
  ])("days %j", (scheduleDays, text) => {
    expect(describeSchedule({ ...at, scheduleDays })).toBe(text);
  });

  test.each([
    [MIN, "every minute"], [80 * MIN, "every 80 minutes"], [90 * MIN, "every 90 minutes"], [60 * MIN, "every hour"],
    [120 * MIN, "every 2 hours"], [1440 * MIN, "every 24 hours"], [36 * 60 * MIN, "every 36 hours"],
    [14 * 1440 * MIN, "every 14 days"], [45_000, "every 45 seconds"], [90_000, "every 90 seconds"], [150_000, "every 150 seconds"], [1000, "every second"], [1500, "every 1.5 seconds"],
  ])("interval %d", (scheduleIntervalMs, text) => {
    expect(describeSchedule({ ...at, scheduleIntervalMs, scheduleDays: [1] })).toBe(text);
  });
});

const saved = (over: object, opts: object = {}) => plain(savedNotice({ ...row, ...over }, { shared: false, ...opts }));
const from = (before: object, after: object, opts: object = {}) => plain(changedNotice({ ...row, ...before }, { ...row, ...after }, { shared: false, ...opts }));

describe("a new schedule", () => {
  test("names the days, the time, the zone when it is not Oslo, and the instruction", () => {
    expect(saved({})).toBe("Schedule saved: «Ferns», every day at 08:05. Instruction: «Two cups».");
    expect(saved({ prompt: null, timezone: "Asia/Tokyo" })).toBe("Schedule saved: «Ferns», every day at 08:05 (Asia/Tokyo).");
  });

  test("an interval names its first run with day and date, from the stored next run in the row's zone", () => {
    const every = { prompt: null, scheduleIntervalMs: 14 * 1440 * MIN, nextRunAt: Date.UTC(2027, 0, 8, 16, 0) };
    expect(saved(every)).toBe("Schedule saved: «Ferns», every 14 days, first Fri 8 Jan at 17:00.");
    expect(saved({ ...every, timezone: "Asia/Tokyo" })).toBe("Schedule saved: «Ferns», every 14 days, first Sat 9 Jan at 01:00 (Asia/Tokyo).");
  });

  test("a first run about a year away has its year", () => {
    const inDays = (days: number) => {
      const nextRunAt = Date.now() + days * 1440 * MIN;
      const year = new Date(nextRunAt).toLocaleDateString("en-GB", { timeZone: "Europe/Oslo", year: "numeric" });
      return saved({ prompt: null, scheduleIntervalMs: 360 * 1440 * MIN, nextRunAt })!.match(/first \w+ \d+ \w+( \d+)? at/)![1] === ` ${year}`;
    };
    expect([1, 300, 334, 336, 360].map(inDays)).toEqual([false, false, false, true, true]);
  });

  test("says that an interval keeps no weekday", () => {
    expect(saved({ prompt: null, scheduleIntervalMs: 120 * MIN }, { noClock: true })).toBe("Schedule saved: «Ferns», every 2 hours. A schedule that repeats at an interval keeps no weekday or time of day.");
  });

  test("keeps the instruction out of a shared chat", () => {
    expect(saved({}, { shared: true })).toBe("Schedule saved: «Ferns», every day at 08:05.");
  });

  // The one place the sentence is written out.
  test("says that no reminder goes out", () => {
    expect(NO_REMINDERS).toBe(" No reminder will be sent for it, because reminders only go out on Telegram.");
    expect(saved({ prompt: null, platform: "web" })).toBe(`Schedule saved: «Ferns», every day at 08:05.${NO_REMINDERS}`);
  });

  test("a long instruction is cut, and the line says so", () => {
    const line = saved({ prompt: "🌿".repeat(3000) })!;
    expect(line).toEndWith(" (the first 1500 of 3000 characters).");
    expect(line).toContain(`«${"🌿".repeat(1500)}…»`);
  });

  test("one that is not stored says why, for each field", () => {
    const not = (...fields: UnusableField[]) => plain(notSavedNotice("Ferns", fields));
    expect(not("days")).toBe("No schedule was saved for «Ferns»: its days cannot be used.");
    expect(not("time", "interval")).toBe("No schedule was saved for «Ferns»: its time cannot be used, and its interval cannot be used (the shortest is one minute, the longest a year).");
    expect(not("zone", "instruction")).toBe("No schedule was saved for «Ferns»: its time zone cannot be used, and its instruction cannot be used.");
  });
});

describe("a changed schedule", () => {
  test("tells only what changed", () => {
    expect(from({}, { scheduleHour: 9 })).toBe("Schedule changed: «Ferns», now every day at 09:05 instead of every day at 08:05.");
    expect(from({}, { prompt: "One cup" })).toBe("Schedule changed: «Ferns», every day at 08:05. New instruction: «One cup».");
    expect(from({}, { prompt: null })).toBe("Schedule changed: «Ferns», every day at 08:05. Its instruction was removed.");
    expect(from({ scheduleIntervalMs: 120 * MIN }, { scheduleHour: 9, timezone: "Asia/Tokyo" })).toBe("Schedule changed: «Ferns», now every day at 09:05 (Asia/Tokyo) instead of every 2 hours.");
    expect(from({}, {})).toBeNull();
  });

  test("a changed time zone is told on both sides, and an interval has none", () => {
    expect(from({}, { timezone: "Asia/Tokyo" })).toBe("Schedule changed: «Ferns», now every day at 08:05 (Asia/Tokyo) instead of every day at 08:05 (Europe/Oslo).");
    expect(from({ timezone: "Asia/Tokyo" }, { timezone: "Asia/Tokyo", scheduleHour: 9 })).toBe("Schedule changed: «Ferns», now every day at 09:05 (Asia/Tokyo) instead of every day at 08:05 (Asia/Tokyo).");
    expect(from({ timezone: "Asia/Tokyo" }, { timezone: "Asia/Tokyo", scheduleIntervalMs: 120 * MIN, nextRunAt: Date.UTC(2027, 0, 8, 16, 5) }))
      .toBe("Schedule changed: «Ferns», now every 2 hours, first Sat 9 Jan at 01:05 (Asia/Tokyo), instead of every day at 08:05 (Asia/Tokyo).");
    // One that stays an interval, whatever it was written for.
    const every = { timezone: "Asia/Tokyo", scheduleIntervalMs: 120 * MIN, nextRunAt: Date.UTC(2027, 0, 8, 16, 5) };
    expect(from(every, { ...every, scheduleIntervalMs: 180 * MIN })).toBe("Schedule changed: «Ferns», now every 3 hours, next Sat 9 Jan at 01:05 (Asia/Tokyo), instead of every 2 hours.");
    expect(from(every, { ...every, prompt: null })).toBe("Schedule changed: «Ferns», every 2 hours. Its instruction was removed.");
  });

  test("each thing that was not done has its own reason, after the change", () => {
    expect(from({ scheduleDays: [1] }, { scheduleIntervalMs: 120 * MIN }, { noClock: true, unusable: ["instruction"] }))
      .toBe("Schedule changed: «Ferns», now every 2 hours instead of Mon at 08:05. A schedule that repeats at an interval keeps no weekday or time of day. Its instruction was not changed: the new instruction cannot be used.");
    expect(from({}, { scheduleHour: 9 }, { unusable: ["days", "interval", "zone"], tooLong: true }))
      .toBe("Schedule changed: «Ferns», now every day at 09:05 instead of every day at 08:05. Its days were not changed: the new days cannot be used. Its interval was not changed: the new interval cannot be used (the shortest is one minute, the longest a year). Its time zone was not changed: the new time zone cannot be used. Its instruction was not changed: the instruction is too long to be rewritten from chat.");
  });

  test("when nothing was done, the line is the reasons", () => {
    const every = { scheduleIntervalMs: 120 * MIN, platform: "web" };
    expect(from(every, every, { noClock: true })).toBe("«Ferns» was not changed: a schedule that repeats at an interval keeps no weekday or time of day.");
    expect(from({}, {}, { unusable: ["time"], tooLong: true })).toBe("«Ferns» was not changed: the new time cannot be used, and the instruction is too long to be rewritten from chat.");
  });

  test("a long instruction that got something added shows what was added", () => {
    const old = "x".repeat(1495);
    expect(from({ prompt: old }, { prompt: `${old}\nMist the leaves` })).toBe("Schedule changed: «Ferns», every day at 08:05. Added to its instruction: «Mist the leaves».");
    // One that fits is shown whole, and one that was rewritten or is new from its start.
    expect(from({ prompt: "Two cups" }, { prompt: "Two cups\nMist" })).toEndWith(" New instruction: «Two cups Mist».");
    expect(from({ prompt: old }, { prompt: `y${old}\nMist` })).toContain(` New instruction: «y${"x".repeat(1495)} Mis…»`);
    expect(from({ prompt: null }, { prompt: "z".repeat(1600) })).toContain(" New instruction: «zzz");
    expect(from({ prompt: old }, { prompt: `${old}\nMist` }, { shared: true })).toEndWith(" Its instruction was changed.");
  });

  test("a stored instruction that stayed is told of, alone and beside a change", () => {
    const why = "a schedule that is asked for again keeps the instruction it has.";
    expect(from({}, {}, { kept: true })).toBe(`«Ferns» was not changed: ${why}`);
    expect(from({}, { scheduleHour: 9 }, { kept: true })).toEndWith(` instead of every day at 08:05. Its instruction was not changed: ${why}`);
  });

  test("one that was gone before the write says so", () => {
    expect(plain(goneNotice(row, false))).toBe("«Ferns» was not changed: it was deleted or switched off in the meantime.");
    expect(plain(goneNotice(row, true))).toBe("A stored schedule of yours was not changed: it was deleted or switched off in the meantime.");
  });

  test("in a shared chat it is never named, wherever it was saved", () => {
    for (const platform of ["telegram", "web", "slack_dm", "slack_assistant", "slack_channel", "slack_unknown"]) {
      const tail = platform === "telegram" ? "" : NO_REMINDERS;
      expect(from({ platform, scheduleHour: 7 }, { platform, prompt: "One cup" }, { shared: true })).toBe(`A stored schedule of yours was changed, now every day at 08:05 instead of every day at 07:05. Its instruction was changed.${tail}`);
      expect(from({ platform }, { platform }, { shared: true, unusable: ["days"] })).toBe("A stored schedule of yours was not changed: the new days cannot be used.");
      expect(plain(goneNotice({ ...row, platform: platform as "web" }, true))).toBe("A stored schedule of yours was not changed: it was deleted or switched off in the meantime.");
    }
  });

  test("a title is cut at 200 characters, and the line says so", () => {
    const title = "🌿".repeat(250);
    for (const line of [saved({ title }), from({ title }, { title, prompt: null }), plain(notSavedNotice(title, ["days"])), plain(goneNotice({ ...row, title }, false))]) {
      expect(line).toContain(`«${"🌿".repeat(200)}…» (the first 200 of 250 characters)`);
    }
    expect(saved({ title: "a".repeat(200) })).toContain(`«${"a".repeat(200)}»`);
  });
});
