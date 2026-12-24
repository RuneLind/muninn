import type { ScheduledTask } from "../types.ts";
import { literal, NO_REMINDERS, remindersReach, titleLiteral, type ChatNotice } from "../utils/chat-notice.ts";

type ScheduleFields = Pick<ScheduledTask, "scheduleHour" | "scheduleMinute" | "scheduleDays" | "scheduleIntervalMs">;

const WEEK = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [0, "Sun"]] as const;
const MINUTE = 60_000;
const UNITS = [[MINUTE, "minute"], [60 * MINUTE, "hour"], [1440 * MINUTE, "day"]] as const;

const clock = (t: ScheduleFields) => `${String(t.scheduleHour).padStart(2, "0")}:${String(t.scheduleMinute).padStart(2, "0")}`;

function describeInterval(interval: number): string {
  const ms = Math.max(MINUTE, Math.round(interval / MINUTE) * MINUTE);
  // The largest unit that divides it evenly; one day stays "24 hours", which is not tied to a time of day.
  const [size, unit] = UNITS.findLast(([u, name]) => ms % u === 0 && !(name === "day" && ms === u)) ?? UNITS[0];
  return ms === size ? `every ${unit}` : `every ${ms / size} ${unit}s`;
}

/** "every day at 08:00", "Mon, Fri at 08:00" or "every 80 minutes". */
export function describeSchedule(t: ScheduleFields): string {
  if (t.scheduleIntervalMs) return describeInterval(t.scheduleIntervalMs);
  const days = WEEK.filter(([d]) => t.scheduleDays?.includes(d)).map(([, name]) => name);
  return `${days.length === 0 || days.length === 7 ? "every day" : days.join(", ")} at ${clock(t)}`;
}

export type NoticeRow = ScheduleFields & Pick<ScheduledTask, "title" | "prompt" | "timezone" | "platform">;

/**
 * The line the user gets when `row` was stored; with `before`, when it was changed, or when
 * part of the change was `refused` because an interval cannot hold it. Null when nothing the
 * user would notice changed. `shared`: others read the chat, so the instruction's text stays out.
 */
export function scheduleNotice(row: NoticeRow, opts: { shared: boolean; before?: NoticeRow; refused?: "start" | "days" }): ChatNotice | null {
  const { shared, before, refused } = opts;
  const instruction = (label: string): ChatNotice => [` ${label}: `, ...literal(row.prompt!, 1500), "."];
  const tail = remindersReach(row.platform) ? [] : [NO_REMINDERS];

  if (!before) {
    // The first run of a new interval is at its time of day (`computeNextRunFromParams`), not one interval from now.
    const first = row.scheduleIntervalMs ? `, first at ${clock(row)}` : "";
    const zone = row.timezone === "Europe/Oslo" ? "" : ` (${row.timezone})`;
    return [
      "Schedule saved: ", ...titleLiteral(row.title), `, ${describeSchedule(row)}${first}${zone}.`,
      ...(row.prompt && !shared ? instruction("Instruction") : []),
      ...tail,
    ];
  }

  const zoneMoved = row.timezone !== before.timezone;
  const when = (t: NoticeRow) =>
    `${describeSchedule(t)}${t.scheduleIntervalMs || (t.timezone === "Europe/Oslo" && !zoneMoved) ? "" : ` (${t.timezone})`}`;
  const was = when(before);
  const now = when(row);
  const moved = was !== now;
  const reworded = (row.prompt || null) !== (before.prompt || null);
  const why = `a schedule that repeats ${describeSchedule(row)} ${refused === "days" ? "runs on all days" : "has no fixed start time"}.`;
  if (!moved && !reworded) return refused ? [...titleLiteral(row.title), ` was not changed: ${why}`] : null;
  return [
    "Schedule changed: ", ...titleLiteral(row.title),
    moved ? `, now ${now} instead of ${was}.` : `, ${now}.`,
    ...(!reworded ? [] : !row.prompt ? [" Its instruction was removed."] : shared ? [" Its instruction was changed."] : instruction("New instruction")),
    ...(refused ? [` Its ${refused === "days" ? "days were" : "start time was"} not changed: ${why}`] : []),
    ...tail,
  ];
}
