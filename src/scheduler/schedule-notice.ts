import type { ScheduledTask } from "../types.ts";
import { literal, NO_REMINDERS, remindersReach, titleLiteral, type ChatNotice } from "../utils/chat-notice.ts";
import type { UnusableField } from "./schedule-target.ts";

type Cadence = Pick<ScheduledTask, "scheduleHour" | "scheduleMinute" | "scheduleDays" | "scheduleIntervalMs">;

const WEEK = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [0, "Sun"]] as const;
const MINUTE = 60_000;
const UNITS = [[1000, "second"], [MINUTE, "minute"], [60 * MINUTE, "hour"], [1440 * MINUTE, "day"]] as const;

/** A set of days in order, null for every day (none, or all seven). 7 is Sunday too; any other number is no day. */
export function weekdays(days: number[] | null): number[] | null {
  const set = [...new Set((days ?? []).map((d) => (d === 7 ? 0 : d)))].filter((d) => WEEK.some(([w]) => w === d)).sort();
  return set.length === 0 || set.length === 7 ? null : set;
}

const clock = (t: Cadence) => `${String(t.scheduleHour).padStart(2, "0")}:${String(t.scheduleMinute).padStart(2, "0")}`;

function describeInterval(ms: number): string {
  // The largest unit that divides it evenly; one day stays "24 hours", which is not tied to a time of day.
  const [size, unit] = UNITS.findLast(([u, name]) => ms % u === 0 && !(name === "day" && ms === u)) ?? UNITS[0];
  return ms === size ? `every ${unit}` : `every ${ms / size} ${unit}s`;
}

/** "every day at 08:00", "Mon, Fri at 08:00" or "every 80 minutes". */
export function describeSchedule(t: Cadence): string {
  if (t.scheduleIntervalMs) return describeInterval(t.scheduleIntervalMs);
  const days = weekdays(t.scheduleDays);
  return `${days ? WEEK.filter(([d]) => days.includes(d)).map(([, name]) => name).join(", ") : "every day"} at ${clock(t)}`;
}

export type NoticeRow = Cadence & Pick<ScheduledTask, "title" | "prompt" | "timezone" | "platform" | "nextRunAt">;

/** What was asked for in the turn and not done, beside what was. */
export interface NotDone {
  noClock?: boolean;
  unusable?: UnusableField[];
  tooLong?: boolean;
  /** It was asked for as a new one, and the stored instruction stays. */
  kept?: boolean;
}

const FIELDS: Record<UnusableField, string> = {
  time: "time cannot be used",
  days: "days cannot be used",
  interval: "interval cannot be used (the shortest is one minute, the longest a year)",
  zone: "time zone cannot be used",
  instruction: "instruction cannot be used",
};
const FIELD_WAS: Record<UnusableField, string> = { time: "time was", days: "days were", interval: "interval was", zone: "time zone was", instruction: "instruction was" };

const NO_CLOCK = "a schedule that repeats at an interval keeps no weekday or time of day";

/** Each thing that was not done as [the part it is about, why]. */
const reasons = ({ unusable = [], tooLong, kept }: NotDone): [string, string][] => [
  ...unusable.map((f): [string, string] => [FIELD_WAS[f], `the new ${FIELDS[f]}`]),
  ...(tooLong ? [["instruction was", "the instruction is too long to be rewritten from chat"] as [string, string]] : []),
  ...(kept ? [["instruction was", "a schedule that is asked for again keeps the instruction it has"] as [string, string]] : []),
];
const asides = (notDone: NotDone): string[] => [
  ...(notDone.noClock ? [` ${NO_CLOCK.replace("a", "A")}.`] : []),
  ...reasons(notDone).map(([part, why]) => ` Its ${part} not changed: ${why}.`),
];

const zoneOf = (row: NoticeRow) => (row.timezone === "Europe/Oslo" ? "" : ` (${row.timezone})`);

/** ", first Fri 8 Jan at 17:00", from the stored next run in the row's own zone, with the year when it is about a year away. */
function firstRun(row: NoticeRow, word = "first"): string {
  if (!row.scheduleIntervalMs || !row.nextRunAt) return "";
  // The comma after the weekday is there on Linux and not on macOS.
  const inZone = (part: object) => new Date(row.nextRunAt!).toLocaleString("en-GB", { timeZone: row.timezone, ...part }).replace(",", "");
  const year = row.nextRunAt - Date.now() > 335 * 1440 * MINUTE ? "numeric" : undefined;
  return `, ${word} ${inZone({ weekday: "short", day: "numeric", month: "short", year })} at ${inZone({ hour: "2-digit", minute: "2-digit" })}${zoneOf(row)}`;
}

/** The line for a new schedule. `shared`: others read the chat, so the instruction's text stays out. */
export function savedNotice(row: NoticeRow, opts: { shared: boolean } & NotDone): ChatNotice {
  return [
    "Schedule saved: ", ...titleLiteral(row.title), `, ${describeSchedule(row)}${firstRun(row) || zoneOf(row)}.`,
    ...(row.prompt && !opts.shared ? instruction("Instruction", row.prompt) : []),
    ...asides(opts),
    ...(remindersReach(row.platform) ? [] : [NO_REMINDERS]),
  ];
}

/** Characters of an instruction the line shows. */
const SHOWN = 1500;
const instruction = (label: string, text: string): ChatNotice => [` ${label}: `, ...literal(text, SHOWN), "."];

/** The line for a new schedule that was not stored. */
export function notSavedNotice(title: string, unusable: UnusableField[]): ChatNotice {
  return ["No schedule was saved for ", ...titleLiteral(title), `: its ${unusable.map((f) => FIELDS[f]).join(", and its ")}.`];
}

/** The line for a stored schedule that was gone or switched off when the change was to be written. */
export function goneNotice(row: NoticeRow, shared: boolean): ChatNotice {
  return [...subject(row, shared), " was not changed: it was deleted or switched off in the meantime."];
}

/** A schedule stored before this turn belongs to its user, so where others read it is never named. */
const subject = (row: NoticeRow, shared: boolean): ChatNotice => (shared ? ["A stored schedule of yours"] : titleLiteral(row.title));

/** The line for a stored schedule, from `before` the write to `row` after it. Null when nothing changed and nothing was refused. */
export function changedNotice(before: NoticeRow, row: NoticeRow, opts: { shared: boolean } & NotDone): ChatNotice | null {
  const { shared } = opts;
  const when = (t: NoticeRow) =>
    `${describeSchedule(t)}${t.scheduleIntervalMs ? "" : row.timezone !== before.timezone ? ` (${t.timezone})` : zoneOf(t)}`;
  const was = when(before);
  const now = when(row);
  const reworded = (row.prompt || null) !== (before.prompt || null);
  if (was === now && !reworded) {
    const why = [...(opts.noClock ? [NO_CLOCK] : []), ...reasons(opts).map(([, w]) => w)];
    return why.length ? [...subject(row, shared), ` was not changed: ${why.join(", and ")}.`] : null;
  }
  const first = firstRun(row, before.scheduleIntervalMs ? "next" : "first");
  // Of a long instruction only the start fits, which is the old one.
  const added = before.prompt && (row.prompt?.length ?? 0) > SHOWN && row.prompt!.startsWith(before.prompt) ? row.prompt!.slice(before.prompt.length) : null;
  return [
    ...(shared ? ["A stored schedule of yours was changed"] : ["Schedule changed: ", ...titleLiteral(row.title)]),
    was === now ? `, ${now}.` : `, now ${now}${first && `${first},`} instead of ${was}.`,
    ...(!reworded ? [] : !row.prompt ? [" Its instruction was removed."] : shared ? [" Its instruction was changed."] : instruction(added ? "Added to its instruction" : "New instruction", added ?? row.prompt)),
    ...asides(opts),
    ...(remindersReach(row.platform) ? [] : [NO_REMINDERS]),
  ];
}

/** For one asked to repeat monthly, yearly or on a date. */
export const NO_DATES = "No schedule was saved or changed: one cannot repeat every month or year, or on a date.";
export const NOT_FOUND = "No schedule was changed: it was not clear which of your stored schedules you meant.";
/** The model only says that there was more in the message, never what. */
export const MORE_ASKED = " Another schedule in the same message was not saved or changed: only one is handled per message.";
