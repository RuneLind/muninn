import type { ScheduledTask, TaskType } from "../types.ts";
import { neutralizePromptFence, toPromptLine } from "../utils/prompt-fence.ts";
import { remindersReach } from "../utils/chat-notice.ts";
import { describeSchedule } from "./schedule-notice.ts";

/** A detected schedule as the model wrote it. Nothing here is checked: read it through `readWish`. */
export interface RawSchedule {
  title?: unknown;
  task_type?: unknown;
  hour?: unknown;
  minute?: unknown;
  days?: unknown;
  interval_ms?: unknown;
  timezone?: unknown;
  prompt_action?: unknown;
  prompt?: unknown;
}

export type ScheduleFields = Pick<ScheduledTask, "scheduleHour" | "scheduleMinute" | "scheduleDays" | "scheduleIntervalMs" | "timezone" | "prompt">;

/** A field the model gave a value nobody can store. */
export type UnusableField = "time" | "days" | "interval" | "zone" | "instruction";
/** What was asked for and left out because the schedule repeats at an interval. */
export type IntervalDrop = "start" | "days" | "zone";

/** What the model's answer wants stored: only the fields it gave, and only values that can be stored. */
export interface ScheduleWish extends Partial<Omit<ScheduleFields, "prompt">> {
  /** `add` goes below the instruction the row has when it is written. */
  prompt?: { set: string | null } | { add: string };
  unusable: UnusableField[];
  /** It wanted to rewrite an instruction the model saw only the start of, which would lose the rest. */
  tooLong?: true;
}

const MINUTE = 60_000;
/** A longer interval is a misread number. */
const MAX_INTERVAL = 366 * 24 * 60 * MINUTE;
/** Characters of a stored instruction the model gets to see. */
export const SHOWN_PROMPT = 4000;

/** A non-blank text, or null. An array of strings is joined; any other type is no text. */
export function readText(raw: unknown): string | null {
  const text = Array.isArray(raw) && raw.every((r) => typeof r === "string") ? raw.join("\n") : raw;
  return typeof text === "string" && text.trim() ? text.trim() : null;
}

export function readTaskType(raw: unknown): TaskType {
  return raw === "briefing" || raw === "custom" ? raw : "reminder";
}

const inRange = (n: unknown, max: number): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= max;

/** A sorted set of 0–6, null for every day (none, or all seven), undefined when it is no list of days. 7 is Sunday too. */
function readDays(raw: unknown): number[] | null | undefined {
  if (raw === null) return null;
  if (!Array.isArray(raw) || !raw.every((d) => inRange(d, 7))) return undefined;
  const days = new Set(raw.map((d) => d % 7));
  return days.size === 0 || days.size === 7 ? null : [...days].sort();
}

const sameDays = (a: number[] | null, b: number[] | null) => String(readDays(a)) === String(readDays(b));

export function isTimeZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The checked fields of `raw`. A field the model left out is not in the wish; one with a value
 * that cannot be stored is named in `unusable`, never read as "none". An explicit null is every
 * day for days and no interval for interval_ms; for the others it is the same as left out.
 * What `raw` only repeats of `seen`, the row as the model saw it, is no wish either.
 */
export function readWish(raw: RawSchedule, seen: ScheduleFields | null): ScheduleWish {
  const wish: ScheduleWish = { unusable: [] };

  const hour = raw.hour ?? undefined;
  const minute = raw.minute ?? undefined;
  if ((hour !== undefined && !inRange(hour, 23)) || (minute !== undefined && !inRange(minute, 59))) wish.unusable.push("time");
  else {
    if (hour !== seen?.scheduleHour) wish.scheduleHour = hour;
    if (minute !== seen?.scheduleMinute) wish.scheduleMinute = minute;
  }

  if (raw.days !== undefined) {
    const days = readDays(raw.days);
    if (days === undefined) wish.unusable.push("days");
    else if (!seen || !sameDays(days, seen.scheduleDays)) wish.scheduleDays = days;
  }

  const ms = raw.interval_ms;
  // A row can hold an interval under a minute from elsewhere; repeating it is no wish.
  if (ms !== undefined && !(seen && ms === (seen.scheduleIntervalMs || null))) {
    if (ms === null) wish.scheduleIntervalMs = null;
    else if (typeof ms === "number" && ms >= MINUTE && ms <= MAX_INTERVAL) wish.scheduleIntervalMs = Math.round(ms);
    else wish.unusable.push("interval");
  }

  const zone = raw.timezone ?? undefined;
  if (zone !== undefined && !isTimeZone(zone)) wish.unusable.push("zone");
  else if (zone !== seen?.timezone) wish.timezone = zone;

  readInstruction(raw, seen?.prompt || null, wish);
  return wish;
}

function readInstruction(raw: RawSchedule, seen: string | null, wish: ScheduleWish): void {
  const action = raw.prompt_action ?? undefined;
  const given = raw.prompt ?? undefined;
  if (action === "keep" || (action === undefined && (given === undefined || given === ""))) return;
  if (action === "clear") {
    wish.prompt = { set: null };
    return;
  }
  const text = readText(given);
  if (!text || (action !== undefined && action !== "add" && action !== "replace")) {
    wish.unusable.push("instruction");
    return;
  }
  const old = seen?.trim();
  if (text === old) return;
  if (action === "add" && old && (text.startsWith(old) || !text.includes(old))) {
    wish.prompt = { add: text.startsWith(old) ? text.slice(old.length).trim() : text };
  } else if (action === "add" && !old) wish.prompt = { add: text };
  else if (seen && seen.length > SHOWN_PROMPT) wish.tooLong = true;
  else wish.prompt = { set: text };
}

/** A "new" answer for a title that is stored, without the defaults the prompt tells the model to fill in: they are no wish. */
export function withoutDefaults(raw: RawSchedule): RawSchedule {
  const own = { ...raw };
  if (own.days !== undefined && readDays(own.days) === null) delete own.days;
  if (own.interval_ms === null) delete own.interval_ms;
  if (own.timezone === "Europe/Oslo") delete own.timezone;
  return own;
}

export interface ScheduleChange {
  /** The columns to write; empty when the row already is what was wished for. */
  fields: Partial<ScheduleFields>;
  dropped: IntervalDrop[];
}

/**
 * What to write to `row`, as it is now, to give it `wish`. A schedule that repeats at an interval
 * has no start time, days or time zone (`computeNextRun` reads none of them), and writing one would
 * push the next reminder a full interval ahead, so they are dropped.
 */
export function planChange(row: ScheduleFields, wish: ScheduleWish): ScheduleChange {
  const fields: Partial<ScheduleFields> = {};
  const wasInterval = row.scheduleIntervalMs || null;
  if (wish.scheduleHour !== undefined && wish.scheduleHour !== row.scheduleHour) fields.scheduleHour = wish.scheduleHour;
  if (wish.scheduleMinute !== undefined && wish.scheduleMinute !== row.scheduleMinute) fields.scheduleMinute = wish.scheduleMinute;
  if (wish.scheduleDays !== undefined && !sameDays(wish.scheduleDays, row.scheduleDays)) fields.scheduleDays = wish.scheduleDays;
  if (wish.timezone !== undefined && wish.timezone !== row.timezone) fields.timezone = wish.timezone;
  if (wish.scheduleIntervalMs !== undefined && wish.scheduleIntervalMs !== wasInterval) fields.scheduleIntervalMs = wish.scheduleIntervalMs;

  const dropped: IntervalDrop[] = [];
  if (wish.scheduleIntervalMs === undefined ? wasInterval : wish.scheduleIntervalMs) {
    // The weekdays a row had are lost too when it starts to repeat at an interval.
    const days = fields.scheduleDays !== undefined ? fields.scheduleDays : wasInterval ? null : readDays(row.scheduleDays);
    if (fields.scheduleHour !== undefined || fields.scheduleMinute !== undefined) dropped.push("start");
    if (days) dropped.push("days");
    if (fields.timezone !== undefined) dropped.push("zone");
    for (const field of ["scheduleHour", "scheduleMinute", "scheduleDays", "timezone"] as const) delete fields[field];
  }

  const now = row.prompt || null;
  if (wish.prompt) {
    const prompt = "set" in wish.prompt ? wish.prompt.set : now ? `${now}\n${wish.prompt.add}` : wish.prompt.add;
    if (prompt !== now) fields.prompt = prompt;
  }
  return { fields, dropped };
}

/** A new schedule from a wish read without a row, or the fields that keep it from being stored. */
export function planNew(wish: ScheduleWish): { fields: ScheduleFields; dropped: IntervalDrop[] } | { unusable: UnusableField[] } {
  const hour = wish.scheduleHour;
  if (hour === undefined) return { unusable: [...new Set<UnusableField>(["time", ...wish.unusable])] };
  if (wish.unusable.length > 0) return { unusable: wish.unusable };
  const interval = wish.scheduleIntervalMs ?? null;
  const days = wish.scheduleDays ?? null;
  return {
    fields: {
      scheduleHour: hour,
      scheduleMinute: wish.scheduleMinute ?? 0,
      scheduleDays: interval ? null : days,
      scheduleIntervalMs: interval,
      timezone: wish.timezone ?? "Europe/Oslo",
      prompt: !wish.prompt ? null : "set" in wish.prompt ? wish.prompt.set : wish.prompt.add,
    },
    // A new interval starts at its time of day in its zone, so only the days are lost.
    dropped: interval && days ? ["days"] : [],
  };
}

/** The stored rows as numbered lines for the details prompt, each text on its own line and unable to close the block. */
export function listSchedules(rows: ScheduledTask[]): string {
  if (rows.length === 0) return "(none)";
  return rows
    .map((t, i) => {
      const prompt = neutralizePromptFence(t.prompt ?? "");
      const shown = prompt.length > SHOWN_PROMPT ? `${JSON.stringify(prompt.slice(0, SHOWN_PROMPT))} (cut, there is more)` : JSON.stringify(prompt);
      return `${i + 1}. ${toPromptLine(neutralizePromptFence(t.title))} (${t.taskType}), ${describeSchedule(t)}${remindersReach(t.platform) ? "" : " (asleep)"}
   ${JSON.stringify({ hour: t.scheduleHour, minute: t.scheduleMinute, days: readDays(t.scheduleDays) ?? null, interval_ms: t.scheduleIntervalMs, timezone: t.timezone })}
   prompt: ${prompt ? shown : "(none)"}`;
    })
    .join("\n");
}
