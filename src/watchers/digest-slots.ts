/** Slot times in an owner's time zone, over daylight saving. Pure. */
import type { ScheduledTask } from "../types.ts";

/** How long after a slot a briefing may be set and still be the sound for both. */
const BRIEFING_WITHIN_MS = 15 * 60_000;

/** `timeZone`, or Oslo's when the runtime does not know it. */
export function knownTimeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone });
    return timeZone;
  } catch {
    return "Europe/Oslo";
  }
}

/** Writes a time as "10 Jun 08:00" on that zone's clock. */
export function shortDateTime(timeZone: string): (at: number) => string {
  const date = new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short" });
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return (at) => `${date.format(at)} ${clock.format(at)}`;
}

interface LocalDate {
  year: number;
  month: number; // 1-12
  day: number; // may be 0 or one past the month's end, as Date.UTC reads it
}

/** The wall clock at `at`, as the epoch ms the same clock would read in UTC. */
function wallClock(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(at);
  const p = (type: string) => Number(parts.find((x) => x.type === type)!.value);
  return Date.UTC(p("year"), p("month") - 1, p("day"), p("hour"), p("minute"), p("second"));
}

function localDate(at: number, timeZone: string, addDays = 0): LocalDate {
  const d = new Date(wallClock(at, timeZone));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() + addDays };
}

/** When the clock shows `hour:minute` on that date. Shown twice (autumn): the first time.
 *  Never shown (spring): as long after midnight as the old offset puts it. */
function localTime(date: LocalDate, hour: number, minute: number, timeZone: string): number {
  const wall = Date.UTC(date.year, date.month - 1, date.day, hour, minute);
  const at = [wall - 86_400_000, wall + 86_400_000].map((near) => wall - (wallClock(near, timeZone) - near));
  return at.filter((t) => wallClock(t, timeZone) === wall).sort((a, b) => a - b)[0] ?? at[0]!;
}

/** The latest slot ("HH:MM") that has passed at `now`, today's or yesterday's. */
export function latestSlot(slots: readonly string[], timeZone: string, now: number): number {
  const times = [0, -1].flatMap((day) =>
    slots.map((s) => localTime(localDate(now, timeZone, day), Number(s.slice(0, 2)), Number(s.slice(3)), timeZone)),
  );
  return Math.max(...times.filter((t) => t <= now));
}

export function startOfLocalDay(timeZone: string, now: number): number {
  return startOfDay(localDay(now, timeZone), timeZone);
}

/** The date at `at`, as "2026-12-25". */
export function localDay(at: number, timeZone: string): string {
  return new Date(wallClock(at, timeZone)).toISOString().slice(0, 10);
}

/** Midnight at the start of a "2026-12-25". */
export function startOfDay(day: string, timeZone: string): number {
  const [year, month, date] = day.split("-").map(Number);
  return localTime({ year: year!, month: month!, day: date! }, 0, 0, timeZone);
}

/** Whether `task` is a briefing set for the 15 minutes from the slot, on that weekday. It reads
 *  the set time, never `nextRunAt`: the briefing has run earlier in the same tick and moved it. */
export function briefingFollows(slotAt: number, task: ScheduledTask): boolean {
  if (task.taskType !== "briefing" || !task.enabled || task.scheduleIntervalMs || task.platform !== "telegram") return false;
  return [0, 1].some((day) => {
    const date = localDate(slotAt, task.timezone, day);
    const weekday = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
    if (task.scheduleDays?.length && !task.scheduleDays.includes(weekday)) return false;
    const after = localTime(date, task.scheduleHour, task.scheduleMinute, task.timezone) - slotAt;
    return after >= 0 && after <= BRIEFING_WITHIN_MS;
  });
}
