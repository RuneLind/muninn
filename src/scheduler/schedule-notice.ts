import type { ScheduledTask } from "../types.ts";
import { literal, NO_REMINDERS, remindersReach, titleLiteral, type ChatNotice } from "../utils/chat-notice.ts";
import type { IntervalDrop, UnusableField } from "./schedule-target.ts";

type Cadence = Pick<ScheduledTask, "scheduleHour" | "scheduleMinute" | "scheduleDays" | "scheduleIntervalMs">;

const WEEK = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [0, "Sun"]] as const;
const MINUTE = 60_000;
const UNITS = [[MINUTE, "minute"], [60 * MINUTE, "hour"], [1440 * MINUTE, "day"]] as const;

const clock = (t: Cadence) => `${String(t.scheduleHour).padStart(2, "0")}:${String(t.scheduleMinute).padStart(2, "0")}`;

function describeInterval(interval: number): string {
  const ms = Math.max(MINUTE, Math.round(interval / MINUTE) * MINUTE);
  // The largest unit that divides it evenly; one day stays "24 hours", which is not tied to a time of day.
  const [size, unit] = UNITS.findLast(([u, name]) => ms % u === 0 && !(name === "day" && ms === u)) ?? UNITS[0];
  return ms === size ? `every ${unit}` : `every ${ms / size} ${unit}s`;
}

/** "every day at 08:00", "Mon, Fri at 08:00" or "every 80 minutes". */
export function describeSchedule(t: Cadence): string {
  if (t.scheduleIntervalMs) return describeInterval(t.scheduleIntervalMs);
  const days = WEEK.filter(([d]) => t.scheduleDays?.includes(d)).map(([, name]) => name);
  return `${days.length === 0 || days.length === 7 ? "every day" : days.join(", ")} at ${clock(t)}`;
}

export type NoticeRow = Cadence & Pick<ScheduledTask, "title" | "prompt" | "timezone" | "platform" | "nextRunAt">;

/** What was asked for in the turn and not done, beside what was. */
export interface NotDone {
  dropped?: IntervalDrop[];
  unusable?: UnusableField[];
  tooLong?: boolean;
}

const FIELDS: Record<UnusableField, string> = {
  time: "time cannot be used",
  days: "days cannot be used",
  interval: "interval cannot be used (the shortest is one minute)",
  zone: "time zone cannot be used",
  instruction: "instruction cannot be used",
};
const FIELD_WAS: Record<UnusableField, string> = { time: "time was", days: "days were", interval: "interval was", zone: "time zone was", instruction: "instruction was" };

/** Each thing that was not done as [the part it is about, why]. */
function reasons(row: Cadence, { dropped = [], unusable = [], tooLong }: NotDone): [string, string][] {
  const repeats = `a schedule that repeats ${describeSchedule(row)}`;
  const why = { start: ["start time was not set", "has no fixed start time"], days: ["weekdays were not set", "runs on all days"], zone: ["time zone was not set", "follows no clock"] } as const;
  return [
    ...dropped.map((d): [string, string] => [why[d][0], `${repeats} ${why[d][1]}`]),
    ...unusable.map((f): [string, string] => [`${FIELD_WAS[f]} not changed`, `the new ${FIELDS[f]}`]),
    ...(tooLong ? [["instruction was not changed", "the instruction is too long to be rewritten from chat"] as [string, string]] : []),
  ];
}

/** When a new interval runs first, from the stored next run in the row's own zone. */
function firstRun(row: NoticeRow): string {
  if (!row.scheduleIntervalMs || !row.nextRunAt) return "";
  const inZone = (ms: number, part: object) => new Date(ms).toLocaleString("en-GB", { timeZone: row.timezone, ...part });
  const day = (ms: number) => inZone(ms, { dateStyle: "short" });
  const at = inZone(row.nextRunAt, { hour: "2-digit", minute: "2-digit" });
  return `, first ${day(row.nextRunAt) === day(Date.now()) ? "" : "tomorrow "}at ${at}`;
}

/** A stored row belongs to its user: where others read, it is named only if its platform says it was saved where others read. */
const isPrivate = (row: Pick<NoticeRow, "platform">, shared: boolean) => shared && row.platform !== "slack_channel";

/** The line for a new schedule. `shared`: others read the chat, so the instruction's text stays out. */
export function savedNotice(row: NoticeRow, opts: { shared: boolean } & NotDone): ChatNotice {
  const zone = row.timezone === "Europe/Oslo" ? "" : ` (${row.timezone})`;
  return [
    "Schedule saved: ", ...titleLiteral(row.title), `, ${describeSchedule(row)}${firstRun(row)}${zone}.`,
    ...(row.prompt && !opts.shared ? instruction("Instruction", row.prompt) : []),
    ...reasons(row, opts).map(([part, why]) => ` Its ${part}: ${why}.`),
    ...(remindersReach(row.platform) ? [] : [NO_REMINDERS]),
  ];
}

const instruction = (label: string, text: string): ChatNotice => [` ${label}: `, ...literal(text, 1500), "."];

/** The line for a new schedule that was not stored. */
export function notSavedNotice(title: string, unusable: UnusableField[]): ChatNotice {
  return ["No schedule was saved for ", ...titleLiteral(title), `: its ${unusable.map((f) => (f === "time" ? "time of day is missing or cannot be used" : FIELDS[f])).join(", and its ")}.`];
}

/** The line for a stored schedule that was gone or switched off when the change was to be written. */
export function goneNotice(row: NoticeRow, shared: boolean): ChatNotice {
  return [...subject(row, shared), " was not changed: it was deleted or switched off in the meantime."];
}

const subject = (row: NoticeRow, shared: boolean): ChatNotice => (isPrivate(row, shared) ? ["A stored schedule of yours"] : titleLiteral(row.title));

/** The line for a stored schedule, from `before` the write to `row` after it. Null when nothing changed and nothing was refused. */
export function changedNotice(before: NoticeRow, row: NoticeRow, opts: { shared: boolean } & NotDone): ChatNotice | null {
  const { shared } = opts;
  const notDone = reasons(row, opts);
  const zoneMoved = row.timezone !== before.timezone;
  const when = (t: NoticeRow) =>
    `${describeSchedule(t)}${t.scheduleIntervalMs || (t.timezone === "Europe/Oslo" && !zoneMoved) ? "" : ` (${t.timezone})`}`;
  const was = when(before);
  const now = when(row);
  const reworded = (row.prompt || null) !== (before.prompt || null);
  if (was === now && !reworded) {
    return notDone.length ? [...subject(row, shared), ` was not changed: ${notDone.map(([, why]) => why).join(", and ")}.`] : null;
  }
  return [
    ...(isPrivate(row, shared) ? ["A stored schedule of yours was changed"] : ["Schedule changed: ", ...titleLiteral(row.title)]),
    was === now ? `, ${now}.` : `, now ${now} instead of ${was}.`,
    ...(!reworded ? [] : !row.prompt ? [" Its instruction was removed."] : shared ? [" Its instruction was changed."] : instruction("New instruction", row.prompt)),
    ...notDone.map(([part, why]) => ` Its ${part}: ${why}.`),
    ...(remindersReach(row.platform) ? [] : [NO_REMINDERS]),
  ];
}

export const NOT_FOUND = "No schedule was changed: it was not clear which of your stored schedules you meant.";
/** The model only says that there was more in the message, never what. */
export const MORE_ASKED = " Another schedule in the same message was not saved or changed: only one is handled per message.";
