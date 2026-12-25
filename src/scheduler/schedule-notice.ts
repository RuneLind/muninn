import type { Platform, ScheduledTask } from "../types.ts";
import { escapeRegExp } from "../utils/escape-regexp.ts";
import { literal, type ChatNotice } from "../utils/chat-notice.ts";

export type NoticeRow = Pick<
  ScheduledTask,
  "title" | "prompt" | "scheduleHour" | "scheduleMinute" | "scheduleDays" | "scheduleIntervalMs" | "timezone" | "platform" | "nextRunAt"
>;

const WEEK = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [0, "Sun"]] as const;
const MINUTE = 60_000;
const UNITS = [[1000, "second"], [MINUTE, "minute"], [60 * MINUTE, "hour"], [1440 * MINUTE, "day"]] as const;

const SHARED_CHANGE = "A stored schedule of yours was changed.";
const SWITCHED_OFF = " It will not run: schedules are switched off here.";
const NOT_READ = " It will not run: only schedules made on Telegram do, and asking for the same one there does not move it.";
const REMOVED = " Its instruction was removed.";
const UNKNOWN_DAYS = "on an unknown weekday";

/** The platforms whose rows `getTasksDueNow` reads, none included (a test holds them equal). */
export function schedulesRunOn(platform: Platform | undefined): boolean {
  return platform === undefined || platform === "telegram";
}

// The whole shape of the lines below, as Slack shows them.
const anyOf = (words: readonly string[]) => `(?:${words.map(escapeRegExp).join("|")})`;
const DAY = anyOf(WEEK.map(([, name]) => name));
const UNIT = anyOf(UNITS.map(([, name]) => name));
const SPAN = /`[^`\n]*`(?: \(the first \d+ of \d+ characters\))?/.source;
const WHEN = String.raw`(?:every (?!day)${UNIT}|every -?\d[\d.e+-]* ${UNIT}s|(?:every day|${UNKNOWN_DAYS}|${DAY}(?:, ${DAY})*) at \d\d:\d\d)`;
const runShape = (word: string) => String.raw`(?: ${word} run: ${DAY} \d+ [A-Z][a-z]+ at \d\d:\d\d(?: \([\w/:+-]+\))?\.|${anyOf([SWITCHED_OFF, NOT_READ])})?`;
const SAVED = String.raw`Schedule saved: ${SPAN}, ${WHEN}\.${runShape("First")}(?: Instruction: ${SPAN}\.)?`;
const CHANGED = String.raw`Schedule changed: ${SPAN}, (?:still ${WHEN}|now ${WHEN} instead of ${WHEN})\.${runShape("Next")}(?: New instruction: ${SPAN}\.|${escapeRegExp(REMOVED)})?`;
const LINE = new RegExp(`^(?:${escapeRegExp(SHARED_CHANGE)}|${SAVED}|${CHANGED})$`);

/** Whether a Slack message is one of the lines below, which a model is not given. */
export const isScheduleNotice = (text: string): boolean => LINE.test(text);

function describeInterval(ms: number): string {
  // One day stays "24 hours", which is not tied to a time of day.
  const [size, unit] = UNITS.findLast(([u, name]) => ms % u === 0 && !(name === "day" && ms === u)) ?? UNITS[0];
  return ms === size ? `every ${unit}` : `every ${ms / size} ${unit}s`;
}

/** "every day at 08:00", "Mon, Fri at 08:00" or "every 80 minutes", as the scheduler reads the row. */
export function describeSchedule(t: NoticeRow): string {
  if (t.scheduleIntervalMs) return describeInterval(t.scheduleIntervalMs);
  const days = t.scheduleDays ?? [];
  const named = WEEK.filter(([d]) => days.includes(d)).map(([, name]) => name);
  const when = days.length === 0 || named.length === 7 ? "every day" : named.join(", ") || UNKNOWN_DAYS;
  return `${when} at ${String(t.scheduleHour).padStart(2, "0")}:${String(t.scheduleMinute).padStart(2, "0")}`;
}

/** " First run: Sat 26 Dec at 08:00.", from the stored next run in the row's own zone. */
function run(word: "First" | "Next", row: NoticeRow, schedulerOn: boolean): string {
  if (!schedulerOn) return SWITCHED_OFF;
  if (!schedulesRunOn(row.platform)) return NOT_READ;
  if (row.nextRunAt == null) return "";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: row.timezone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(row.nextRunAt);
  const p = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const zone = row.timezone === "Europe/Oslo" ? "" : ` (${row.timezone})`;
  return ` ${word} run: ${p.weekday} ${p.day} ${p.month} at ${p.hour}:${p.minute}${zone}.`;
}

const instructionOf = (row: NoticeRow) => row.prompt?.trim() || null;
const instruction = (label: string, text: string): ChatNotice => [` ${label}: `, ...literal(text, 300), "."];

/**
 * The line for a new schedule. `shared`: others read the chat, so the instruction stays out.
 * `schedulerOn`: this instance runs schedules.
 */
export function savedNotice(row: NoticeRow, shared: boolean, schedulerOn = true): ChatNotice {
  const text = shared ? null : instructionOf(row);
  return [
    "Schedule saved: ", ...literal(row.title, 200), `, ${describeSchedule(row)}.${run("First", row, schedulerOn)}`,
    ...(text ? instruction("Instruction", text) : []),
  ];
}

/**
 * The line for a stored schedule, from `before` the write to `row` after it. Null when the
 * write left the schedule, the run and the instruction as they were.
 */
export function changedNotice(before: NoticeRow, row: NoticeRow, shared: boolean, schedulerOn = true): ChatNotice | null {
  const was = describeSchedule(before);
  const now = describeSchedule(row);
  const text = instructionOf(row);
  const reworded = text !== instructionOf(before);
  // An interval that is restated with another hour starts over from now.
  const moved = schedulerOn && schedulesRunOn(row.platform) && row.nextRunAt !== before.nextRunAt;
  if (was === now && !reworded && !moved) return null;
  // The stored row can come from a private chat.
  if (shared) return [SHARED_CHANGE];
  return [
    "Schedule changed: ", ...literal(row.title, 200), was === now ? `, still ${now}.` : `, now ${now} instead of ${was}.`, run("Next", row, schedulerOn),
    ...(!reworded ? [] : text ? instruction("New instruction", text) : [REMOVED]),
  ];
}
