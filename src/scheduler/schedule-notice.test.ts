import { test, expect, describe } from "bun:test";
import { describeSchedule, scheduleNotice } from "./schedule-notice.ts";
import { NO_REMINDERS, type ChatNotice } from "../utils/chat-notice.ts";

const at = { scheduleHour: 8, scheduleMinute: 5, scheduleDays: null as number[] | null, scheduleIntervalMs: null as number | null };
const row = { ...at, title: "Ferns", prompt: "Two cups" as string | null, timezone: "Europe/Oslo", platform: "telegram" as const };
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

describe("scheduleNotice", () => {
  test("a saved interval names its first run, and a timezone other than Oslo is shown", () => {
    expect(plain(scheduleNotice(row, { shared: false }))).toBe("Schedule saved: «Ferns», every day at 08:05. Instruction: «Two cups».");
    expect(plain(scheduleNotice({ ...row, prompt: null, timezone: "Asia/Tokyo" }, { shared: false }))).toBe("Schedule saved: «Ferns», every day at 08:05 (Asia/Tokyo).");
    expect(plain(scheduleNotice({ ...row, prompt: null, scheduleIntervalMs: 80 * MIN, timezone: "Asia/Tokyo" }, { shared: false })))
      .toBe("Schedule saved: «Ferns», every 80 minutes, first at 08:05 (Asia/Tokyo).");
  });

  test("a change tells only what changed", () => {
    const from = (before: object, after: object, shared = false) => plain(scheduleNotice({ ...row, ...after }, { shared, before: { ...row, ...before } }));
    expect(from({}, { scheduleHour: 9 })).toBe("Schedule changed: «Ferns», now every day at 09:05 instead of every day at 08:05.");
    expect(from({}, { prompt: "One cup" })).toBe("Schedule changed: «Ferns», every day at 08:05. New instruction: «One cup».");
    expect(from({}, { prompt: null })).toBe("Schedule changed: «Ferns», every day at 08:05. Its instruction was removed.");
    expect(from({ scheduleIntervalMs: 120 * MIN }, { scheduleHour: 9, timezone: "Asia/Tokyo" })).toBe("Schedule changed: «Ferns», now every day at 09:05 (Asia/Tokyo) instead of every 2 hours.");
    expect(from({}, { prompt: "One cup" }, true)).toBe("Schedule changed: «Ferns», every day at 08:05. Its instruction was changed.");
    expect(from({}, { prompt: null }, true)).toBe("Schedule changed: «Ferns», every day at 08:05. Its instruction was removed.");
    // The time of day of an interval that stays: nothing the user would notice.
    expect(from({ scheduleIntervalMs: 120 * MIN }, { scheduleIntervalMs: 120 * MIN, scheduleHour: 9 })).toBeNull();
  });

  test("a changed time zone is told on both sides, and an interval has none", () => {
    const from = (before: object, after: object) => plain(scheduleNotice({ ...row, ...after }, { shared: false, before: { ...row, ...before } }));
    expect(from({}, { timezone: "Asia/Tokyo" })).toBe("Schedule changed: «Ferns», now every day at 08:05 (Asia/Tokyo) instead of every day at 08:05 (Europe/Oslo).");
    expect(from({ timezone: "Asia/Tokyo" }, { timezone: "Asia/Tokyo", scheduleHour: 9 })).toBe("Schedule changed: «Ferns», now every day at 09:05 (Asia/Tokyo) instead of every day at 08:05 (Asia/Tokyo).");
    expect(from({ timezone: "Asia/Tokyo" }, { timezone: "Asia/Tokyo", scheduleIntervalMs: 120 * MIN })).toBe("Schedule changed: «Ferns», now every 2 hours instead of every day at 08:05 (Asia/Tokyo).");
  });

  test("what an interval cannot hold is said, alone or after the rest", () => {
    const every2h = { ...row, scheduleIntervalMs: 120 * MIN, platform: "web" as const };
    expect(plain(scheduleNotice(every2h, { shared: false, before: every2h, refused: "start" }))).toBe("«Ferns» was not changed: a schedule that repeats every 2 hours has no fixed start time.");
    expect(plain(scheduleNotice(every2h, { shared: false, before: every2h, refused: "days" }))).toBe("«Ferns» was not changed: a schedule that repeats every 2 hours runs on all days.");
    expect(plain(scheduleNotice({ ...every2h, prompt: null }, { shared: false, before: every2h, refused: "start" })))
      .toBe(`Schedule changed: «Ferns», every 2 hours. Its instruction was removed. Its start time was not changed: a schedule that repeats every 2 hours has no fixed start time.${NO_REMINDERS}`);
    expect(plain(scheduleNotice({ ...every2h, prompt: "One" }, { shared: true, before: every2h, refused: "days" })))
      .toBe(`Schedule changed: «Ferns», every 2 hours. Its instruction was changed. Its days were not changed: a schedule that repeats every 2 hours runs on all days.${NO_REMINDERS}`);
  });

  // The one place the sentence is written out.
  test("a row no reminder reaches", () => {
    expect(NO_REMINDERS).toBe(" No reminder will be sent for it, because reminders only go out on Telegram.");
    expect(plain(scheduleNotice({ ...row, prompt: null, platform: "web" }, { shared: false }))).toBe(`Schedule saved: «Ferns», every day at 08:05.${NO_REMINDERS}`);
  });

  test("a long instruction is cut, and the line says so", () => {
    const line = plain(scheduleNotice({ ...row, prompt: "🌿".repeat(3000) }, { shared: false }))!;
    expect(line).toEndWith(" (the first 1500 of 3000 characters).");
    expect(line).toContain(`«${"🌿".repeat(1500)}…»`);
  });
});
