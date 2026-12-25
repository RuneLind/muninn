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
  ])("days %j", (scheduleDays, text) => {
    expect(describeSchedule({ ...at, scheduleDays })).toBe(text);
  });

  test.each([
    [MIN, "every minute"], [80 * MIN, "every 80 minutes"], [90 * MIN, "every 90 minutes"], [60 * MIN, "every hour"],
    [120 * MIN, "every 2 hours"], [1440 * MIN, "every 24 hours"], [36 * 60 * MIN, "every 36 hours"],
    [7 * 1440 * MIN, "every 7 days"], [45_000, "every minute"], [90_000, "every 2 minutes"], [1, "every minute"],
  ])("interval %d", (scheduleIntervalMs, text) => {
    expect(describeSchedule({ ...at, scheduleIntervalMs, scheduleDays: [1] })).toBe(text);
  });
});

/** That time of day in the zone, so many days from now. */
const RUN = (zone: string, daysAhead: number, clock: string) => {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date(Date.now() + daysAhead * 86_400_000));
  return new Date(`${day}T${clock}:00${zone === "Asia/Tokyo" ? "+09:00" : "Z"}`).getTime();
};
const saved = (over: object, opts: object = {}) => plain(savedNotice({ ...row, ...over }, { shared: false, ...opts }));
const from = (before: object, after: object, opts: object = {}) => plain(changedNotice({ ...row, ...before }, { ...row, ...after }, { shared: false, ...opts }));

describe("a new schedule", () => {
  test("names the days, the time, the zone when it is not Oslo, and the instruction", () => {
    expect(saved({})).toBe("Schedule saved: «Ferns», every day at 08:05. Instruction: «Two cups».");
    expect(saved({ prompt: null, timezone: "Asia/Tokyo" })).toBe("Schedule saved: «Ferns», every day at 08:05 (Asia/Tokyo).");
  });

  test("an interval names its first run, from the stored next run in the row's zone", () => {
    const every = { prompt: null, scheduleIntervalMs: 80 * MIN };
    expect(saved({ ...every, timezone: "Asia/Tokyo", nextRunAt: RUN("Asia/Tokyo", 0, "13:05") })).toBe("Schedule saved: «Ferns», every 80 minutes, first at 13:05 (Asia/Tokyo).");
    expect(saved({ ...every, timezone: "Asia/Tokyo", nextRunAt: RUN("Asia/Tokyo", 1, "00:05") })).toBe("Schedule saved: «Ferns», every 80 minutes, first tomorrow at 00:05 (Asia/Tokyo).");
    expect(saved({ ...every, timezone: "UTC", nextRunAt: RUN("UTC", 1, "23:55") })).toBe("Schedule saved: «Ferns», every 80 minutes, first tomorrow at 23:55 (UTC).");
  });

  test("says which days an interval cannot hold", () => {
    expect(saved({ prompt: null, scheduleIntervalMs: 120 * MIN }, { dropped: ["days"] })).toBe("Schedule saved: «Ferns», every 2 hours. Its weekdays were not set: a schedule that repeats every 2 hours runs on all days.");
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
    expect(not("time", "interval")).toBe("No schedule was saved for «Ferns»: its time of day is missing or cannot be used, and its interval cannot be used (the shortest is one minute).");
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
    expect(from({ timezone: "Asia/Tokyo" }, { timezone: "Asia/Tokyo", scheduleIntervalMs: 120 * MIN })).toBe("Schedule changed: «Ferns», now every 2 hours instead of every day at 08:05 (Asia/Tokyo).");
  });

  test("each thing that was not done has its own reason, after the change", () => {
    const why = "a schedule that repeats every 2 hours";
    expect(from({ scheduleDays: [1] }, { scheduleIntervalMs: 120 * MIN }, { dropped: ["start", "days", "zone"], unusable: ["instruction"] }))
      .toBe(`Schedule changed: «Ferns», now every 2 hours instead of Mon at 08:05. Its start time was not set: ${why} has no fixed start time. Its weekdays were not set: ${why} runs on all days. Its time zone was not set: ${why} follows no clock. Its instruction was not changed: the new instruction cannot be used.`);
    expect(from({}, { scheduleHour: 9 }, { unusable: ["days", "interval", "zone"], tooLong: true }))
      .toBe("Schedule changed: «Ferns», now every day at 09:05 instead of every day at 08:05. Its days were not changed: the new days cannot be used. Its interval was not changed: the new interval cannot be used (the shortest is one minute). Its time zone was not changed: the new time zone cannot be used. Its instruction was not changed: the instruction is too long to be rewritten from chat.");
  });

  test("when nothing was done, the line is the reasons", () => {
    const every = { scheduleIntervalMs: 120 * MIN, platform: "web" };
    expect(from(every, every, { dropped: ["start"] })).toBe("«Ferns» was not changed: a schedule that repeats every 2 hours has no fixed start time.");
    expect(from({}, {}, { unusable: ["time"], tooLong: true })).toBe("«Ferns» was not changed: the new time cannot be used, and the instruction is too long to be rewritten from chat.");
  });

  test("one that was gone before the write says so", () => {
    expect(plain(goneNotice(row, false))).toBe("«Ferns» was not changed: it was deleted or switched off in the meantime.");
    expect(plain(goneNotice(row, true))).toBe("A stored schedule of yours was not changed: it was deleted or switched off in the meantime.");
  });

  test("in a shared chat it is named only when its platform says it was saved in one", () => {
    for (const platform of ["telegram", "web", "slack_dm", "slack_assistant", "slack_unknown"]) {
      const tail = platform === "telegram" ? "" : NO_REMINDERS;
      expect(from({ platform, scheduleHour: 7 }, { platform, prompt: "One cup" }, { shared: true })).toBe(`A stored schedule of yours was changed, now every day at 08:05 instead of every day at 07:05. Its instruction was changed.${tail}`);
      expect(from({ platform }, { platform }, { shared: true, unusable: ["days"] })).toBe("A stored schedule of yours was not changed: the new days cannot be used.");
    }
    const platform = "slack_channel";
    expect(from({ platform, scheduleHour: 7 }, { platform, prompt: null }, { shared: true })).toBe(`Schedule changed: «Ferns», now every day at 08:05 instead of every day at 07:05. Its instruction was removed.${NO_REMINDERS}`);
  });
});
