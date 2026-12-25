import { test, expect, describe } from "bun:test";
import { changedNotice, describeSchedule, isScheduleNotice, savedNotice, type NoticeRow } from "./schedule-notice.ts";
import type { ChatNotice } from "../utils/chat-notice.ts";
import { formatNotice } from "../core/response-handler.ts";

const MIN = 60_000;
/** Saturday 26 December at 08:00 in Oslo. */
const SAT = Date.UTC(2026, 11, 26, 7, 0);
const row: NoticeRow = { scheduleHour: 8, scheduleMinute: 0, scheduleDays: null, scheduleIntervalMs: null, title: "Ferns", prompt: "Two cups", timezone: "Europe/Oslo", platform: "telegram", nextRunAt: SAT };
const plain = (n: ChatNotice | null) => n && n.map((p) => (typeof p === "string" ? p : `«${p.literal}»`)).join("");
const saved = (over: Partial<NoticeRow> = {}, shared = false, schedulerOn = true) => plain(savedNotice({ ...row, ...over }, shared, schedulerOn));
const changed = (before: Partial<NoticeRow>, after: Partial<NoticeRow>, shared = false, schedulerOn = true) => plain(changedNotice({ ...row, ...before }, { ...row, ...after }, shared, schedulerOn));

describe("describeSchedule", () => {
  test.each([
    [null, "every day"], [[], "every day"], [[0, 1, 2, 3, 4, 5, 6], "every day"], [[6, 5, 4, 3, 2, 1, 0, 9], "every day"],
    [[0, 5, 1], "Mon, Fri, Sun"], [[1, 1], "Mon"],
    // The scheduler reads 0-6 only: 7 is no Sunday.
    [[1, 9], "Mon"], [[0, 7], "Sun"], [[7], "no known weekday"], [[-1, 8], "no known weekday"],
  ])("days %j: %s", (scheduleDays, text) => {
    expect(describeSchedule({ ...row, scheduleDays, scheduleMinute: 5 })).toBe(`${text} at 08:05`);
  });

  test.each([
    [MIN, "every minute"], [80 * MIN, "every 80 minutes"], [60 * MIN, "every hour"], [120 * MIN, "every 2 hours"],
    [1440 * MIN, "every 24 hours"], [14 * 1440 * MIN, "every 14 days"], [90_000, "every 90 seconds"], [1500, "every 1.5 seconds"],
  ])("interval %d: %s", (scheduleIntervalMs, text) => {
    expect(describeSchedule({ ...row, scheduleIntervalMs, scheduleDays: [1] })).toBe(text);
  });
});

describe("a new schedule", () => {
  test("names the schedule, the stored next run and the instruction", () => {
    expect(saved()).toBe("Schedule saved: «Ferns», every day at 08:00. First run: Sat 26 Dec at 08:00. Instruction: «Two cups».");
    expect(saved({ prompt: null })).toBe("Schedule saved: «Ferns», every day at 08:00. First run: Sat 26 Dec at 08:00.");
    // The stored run, not one worked out from the hour.
    expect(saved({ prompt: " ", nextRunAt: SAT + 3 * 1440 * MIN + 16 * 60 * MIN })).toBe("Schedule saved: «Ferns», every day at 08:00. First run: Wed 30 Dec at 00:00.");
  });

  test("shows the run in the row's own zone, named when it is not Oslo", () => {
    expect(saved({ prompt: null, timezone: "Asia/Tokyo", nextRunAt: SAT + 10 * 60 * MIN })).toBe("Schedule saved: «Ferns», every day at 08:00. First run: Sun 27 Dec at 02:00 (Asia/Tokyo).");
  });

  test("says that it will not run where the scheduler does not read", () => {
    expect(saved({ platform: "web", timezone: "Asia/Tokyo" })).toBe("Schedule saved: «Ferns», every day at 08:00. It will not run: only schedules made on Telegram do, and asking for the same one there does not move it. Instruction: «Two cups».");
  });

  test("says that schedules are switched off where no scheduler runs, whatever the platform", () => {
    for (const platform of ["telegram", "web", "slack_dm"] as const) {
      expect(saved({ platform, prompt: null }, false, false)).toBe("Schedule saved: «Ferns», every day at 08:00. It will not run: schedules are switched off here.");
    }
  });

  test("keeps the instruction out of a chat others read", () => {
    expect(saved({}, true)).toBe("Schedule saved: «Ferns», every day at 08:00. First run: Sat 26 Dec at 08:00.");
  });

  test("puts the title and the instruction on one line, and tells of a cut", () => {
    expect(saved({ title: "a\n\nb\u2028c", prompt: "🌿".repeat(300) })).toBe(`Schedule saved: «a b c», every day at 08:00. First run: Sat 26 Dec at 08:00. Instruction: «${"🌿".repeat(300)}».`);
    const cut = saved({ title: "t".repeat(201), prompt: "🌿".repeat(301) })!;
    expect(cut).toStartWith(`Schedule saved: «${"t".repeat(200)}…» (the first 200 of 201 characters), every day`);
    expect(cut).toEndWith(`Instruction: «${"🌿".repeat(300)}…» (the first 300 of 301 characters).`);
  });
});

describe("a changed schedule", () => {
  const nine = { scheduleHour: 9, scheduleDays: [1, 5], nextRunAt: Date.UTC(2026, 11, 28, 8, 0) };

  test("tells what it is now and what it was, and the instruction only when that changed", () => {
    expect(changed({}, nine)).toBe("Schedule changed: «Ferns», now Mon, Fri at 09:00 instead of every day at 08:00. Next run: Mon 28 Dec at 09:00.");
    expect(changed({}, { ...nine, prompt: "One cup" })).toEndWith("Next run: Mon 28 Dec at 09:00. New instruction: «One cup».");
    expect(changed({}, { ...nine, prompt: null })).toEndWith("Next run: Mon 28 Dec at 09:00. Its instruction was removed.");
  });

  test("a changed instruction alone gives the schedule as it is", () => {
    expect(changed({}, { prompt: "One cup" })).toBe("Schedule changed: «Ferns», still every day at 08:00. Next run: Sat 26 Dec at 08:00. New instruction: «One cup».");
    expect(changed({}, { prompt: null })).toBe("Schedule changed: «Ferns», still every day at 08:00. Next run: Sat 26 Dec at 08:00. Its instruction was removed.");
    expect(changed({ platform: "slack_dm" }, { platform: "slack_dm", prompt: "One cup" })).toBe("Schedule changed: «Ferns», still every day at 08:00. It will not run: only schedules made on Telegram do, and asking for the same one there does not move it. New instruction: «One cup».");
  });

  test("is no change when the schedule, the run and the instruction are as they were", () => {
    expect(changed({}, {})).toBeNull();
    expect(changed({}, { scheduleDays: [0, 1, 2, 3, 4, 5, 6] })).toBeNull();
    expect(changed({ prompt: null }, { prompt: "" })).toBeNull();
    expect(changed({}, {}, true)).toBeNull();
  });

  test("an interval that starts over from now has a new next run, which matters only where it runs", () => {
    const every = { scheduleIntervalMs: 120 * MIN };
    expect(changed(every, { ...every, nextRunAt: SAT + 60 * MIN })).toBe("Schedule changed: «Ferns», still every 2 hours. Next run: Sat 26 Dec at 09:00.");
    expect(changed({ ...every, platform: "web" }, { ...every, platform: "web", nextRunAt: SAT + 60 * MIN })).toBeNull();
    expect(changed(every, { ...every, nextRunAt: SAT + 60 * MIN }, false, false)).toBeNull();
  });

  test("where no scheduler runs, says so instead of the next run", () => {
    expect(changed({}, nine, false, false)).toBe("Schedule changed: «Ferns», now Mon, Fri at 09:00 instead of every day at 08:00. It will not run: schedules are switched off here.");
  });

  test("where others read, says no more than that", () => {
    expect(changed({}, { ...nine, prompt: "Hidden", timezone: "Asia/Tokyo" }, true)).toBe("A stored schedule of yours was changed.");
  });
});

test("a Slack message is known as such a line, and no other message is", () => {
  const rows = [row, { ...row, platform: "slack_dm" as const, title: `x \`y\` ${"z".repeat(300)}`, prompt: null }];
  for (const r of rows) for (const shared of [false, true]) {
    expect(isScheduleNotice(formatNotice(savedNotice(r, shared), "slack_dm"))).toBe(true);
    expect(isScheduleNotice(formatNotice(changedNotice(r, { ...r, scheduleHour: 9 }, shared)!, "slack_dm"))).toBe(true);
    expect(isScheduleNotice(formatNotice(changedNotice(r, { ...r, prompt: "One cup" }, shared, false)!, "slack_dm"))).toBe(true);
  }
  for (const text of ["Schedule saved, I think.", "Schedule saved: `Ferns`.\n\nAnd here is the plan.", "A stored schedule of yours was changed. Shall I undo it?", "On it. Schedule changed: `Ferns`"]) {
    expect(isScheduleNotice(text)).toBe(false);
  }
});
