import type { ScheduledTask, TaskType } from "../types.ts";
import { neutralizePromptFence, toPromptLine } from "../utils/prompt-fence.ts";
import { remindersReach } from "../utils/chat-notice.ts";
import { describeSchedule, weekdays } from "./schedule-notice.ts";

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

/** What the model's answer wants stored: only the fields it gave, and only values that can be stored. */
export interface ScheduleWish {
  /** Hour and minute: one value, which is compared, kept and written whole. */
  time?: [hour: number, minute: number];
  days?: number[] | null;
  intervalMs?: number | null;
  timezone?: string;
  /** `add` goes below the instruction the row has when it is written, `fill` (a new answer's) only where it has none. */
  prompt?: { how: "add" | "replace" | "fill"; text: string | null };
  unusable: UnusableField[];
  /** It wanted to rewrite an instruction the model saw only the start of, which would lose the rest. */
  tooLong?: true;
}

const MINUTE = 60_000;
/** A longer interval is a misread number. */
const MAX_INTERVAL = 366 * 24 * 60 * MINUTE;
const WEEK = 7 * 24 * 60 * MINUTE;
/** Characters of a stored instruction the model gets to see. */
export const SHOWN_PROMPT = 4000;

/** A non-blank text without NUL, which Postgres cannot store, or null. An array of strings is joined; any other type is no text. */
export function readText(raw: unknown): string | null {
  const text = Array.isArray(raw) && raw.every((r) => typeof r === "string") ? raw.join("\n") : raw;
  return (typeof text === "string" && text.replaceAll("\0", "").trim()) || null;
}

/** Null, blank or empty in any shape: no text was given. */
const isBlank = (raw: unknown): boolean =>
  raw == null || (typeof raw === "string" ? !readText(raw) : typeof raw === "object" && Object.values(raw).every(isBlank));

export function readTaskType(raw: unknown): TaskType {
  return raw === "briefing" || raw === "custom" ? raw : "reminder";
}

const inRange = (n: unknown, max: number): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= max;

/** The days as `weekdays` reads them, undefined when it is no list of days. */
function readDays(raw: unknown): number[] | null | undefined {
  if (raw === null) return null;
  return Array.isArray(raw) && raw.every((d) => inRange(d, 7)) ? weekdays(raw) : undefined;
}

/** False for a stored set with a day outside 0–6, which no run ever matches, so that writing it again repairs it. */
const sameDays = (days: number[] | null, stored: number[] | null) =>
  String(days) === String(weekdays(stored)) && (stored ?? []).every((d) => inRange(d, 6));

/** An IANA zone in its canonical spelling, or null. An offset and an abbreviation have no summer time, so neither counts. */
export function readZone(raw: unknown): string | null {
  if (typeof raw !== "string" || !/^(utc$|[a-z]+\/)/i.test(raw)) return null;
  try {
    return new Intl.DateTimeFormat("en", { timeZone: raw }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

const sameZone = (zone: string, stored: string) => zone === readZone(stored);
const sameTime = ([hour, minute]: [number, number], row: ScheduleFields) => hour === row.scheduleHour && minute === row.scheduleMinute;

/**
 * The checked fields of `raw`. A field the model left out is not in the wish; one with a value
 * that cannot be stored is named in `unusable`, never read as "none". An explicit null is every
 * day for days and no interval for interval_ms; for the others it is the same as left out.
 * What `raw` only repeats of `seen`, the row as the model saw it, is no wish either.
 *
 * `asNew`: the answer is for a new schedule, so where `seen` turns out to have its title, the
 * defaults the prompt tells the model to fill in are no wish, and a stored instruction stays.
 */
export function readWish(raw: RawSchedule, seen: ScheduleFields | null, asNew = !seen): ScheduleWish {
  const wish: ScheduleWish = { unusable: [] };
  readCadence(raw, seen, asNew && !!seen, wish);
  readInstruction(raw, seen?.prompt ?? "", asNew, wish);
  return wish;
}

/** Nothing of a cadence is a wish once its interval or its time is refused: the rest is not what was asked for. */
function readCadence(raw: RawSchedule, seen: ScheduleFields | null, again: boolean, wish: ScheduleWish): void {
  const refuse = (field: UnusableField) => void wish.unusable.push(field);
  const stored = seen?.scheduleIntervalMs || null;
  const days = raw.days === undefined ? null : readDays(raw.days);
  // Every seven days with a weekday is that weekday.
  const weekly = !!days && (raw.interval_ms ?? stored) === WEEK;
  const ms = weekly || raw.interval_ms === 0 ? null : raw.interval_ms;

  let interval: number | null | undefined;
  if (ms == null) {
    // A time of day named for a stored interval makes it daily.
    if (weekly || (again ? typeof raw.hour === "number" : ms === null)) interval = null;
  } else if (ms !== stored) {
    // A row can hold an interval under a minute from elsewhere; repeating it is no wish.
    if (typeof ms !== "number" || !(ms >= MINUTE && ms <= MAX_INTERVAL)) return refuse("interval");
    interval = Math.round(ms);
  }
  if (interval === stored) interval = undefined;
  // The time and days of an interval that ends say nothing the model could repeat.
  const ends = interval === null;

  const hour = raw.hour ?? undefined;
  const minute = raw.minute ?? undefined;
  // The model writes minute 0 also when nobody named a time.
  if (hour === undefined ? minute && minute !== seen?.scheduleMinute : !inRange(hour, 23)) return refuse("time");
  if (minute !== undefined && !inRange(minute, 59)) return refuse("time");
  if (days === undefined && ends) return refuse("days");

  if (interval !== undefined) wish.intervalMs = interval;
  if (hour !== undefined) {
    const time: [number, number] = [hour as number, minute ?? (hour === seen?.scheduleHour ? seen.scheduleMinute : 0)];
    if (!seen || ends || !sameTime(time, seen)) wish.time = time;
  }
  if (days === undefined) refuse("days");
  else if (raw.days !== undefined && (days || ends || !again) && (!seen || ends || !sameDays(days, seen.scheduleDays))) wish.days = days;

  const zone = raw.timezone ?? undefined;
  if (zone !== undefined && zone !== seen?.timezone) {
    const known = readZone(zone);
    if (!known) refuse("zone");
    else if (!(again && known === "Europe/Oslo") && !(seen && sameZone(known, seen.timezone))) wish.timezone = known;
  }
}

function readInstruction(raw: RawSchedule, seen: string, asNew: boolean, wish: ScheduleWish): void {
  const how = asNew ? null : raw.prompt_action || "replace";
  if (how === "keep") return;
  if (how === "clear") {
    wish.prompt = { how: "replace", text: null };
    return;
  }
  const text = readText(raw.prompt);
  if (!text) {
    if (!isBlank(raw.prompt)) wish.unusable.push("instruction");
  } else if (!how) wish.prompt = { how: "fill", text };
  else if (how === "add") wish.prompt = { how, text };
  else if (how !== "replace") wish.unusable.push("instruction");
  else if (text === seen.trim()) return;
  else if (seen.length > SHOWN_PROMPT) wish.tooLong = true;
  else wish.prompt = { how, text };
}

export interface ScheduleChange {
  /** The columns to write; empty when the row already is what was wished for. */
  fields: Partial<ScheduleFields>;
  /** It repeats at an interval, and a time of day, a weekday or a zone it had or was given is not kept. */
  noClock: boolean;
  /** A new answer's instruction differs from the stored one, which stays. */
  kept?: true;
}

/**
 * What to write to `row`, as it is now, to give it `wish`. `computeNextRun` reads no time, days or
 * zone of a schedule that repeats at an interval, and writing one to a schedule that stays at its
 * interval would push the next reminder a full interval ahead.
 */
export function planChange(row: ScheduleFields, wish: ScheduleWish): ScheduleChange {
  const fields: Partial<ScheduleFields> = {};
  const was = row.scheduleIntervalMs || null;
  const interval = wish.intervalMs === undefined ? was : wish.intervalMs;
  const time = wish.time && !sameTime(wish.time, row) ? wish.time : null;
  const zone = wish.timezone && !sameZone(wish.timezone, row.timezone) ? wish.timezone : null;

  if (interval !== was) fields.scheduleIntervalMs = interval;
  if (!interval) {
    if (time) [fields.scheduleHour, fields.scheduleMinute] = time;
    if (wish.days !== undefined && !sameDays(wish.days, row.scheduleDays)) fields.scheduleDays = wish.days;
  } else if (!was && row.scheduleDays) fields.scheduleDays = null; // or they would come back with the next change
  if (zone && !(interval && interval === was)) fields.timezone = zone;

  const now = row.prompt || null;
  let kept = false;
  if (wish.prompt) {
    const { how, text } = wish.prompt;
    const there = !!now && `\n${now}\n`.includes(`\n${text}\n`);
    let prompt = text;
    if (now && how === "fill") {
      prompt = now;
      kept = !there;
    } else if (now && how === "add" && (there || !text!.includes(now.trim()))) prompt = there ? now : `${now}\n${text}`; // or it holds the stored one
    if (prompt !== now) fields.prompt = prompt;
  }
  return { fields, noClock: !!interval && (!was || !!time || !!wish.days || (!!zone && !fields.timezone)), ...(kept ? { kept } : {}) };
}

/** A new schedule from a wish read without a row. 09:00 when nobody named a time. */
export function planNew(wish: ScheduleWish): { fields: ScheduleFields; noClock: boolean } {
  const [scheduleHour, scheduleMinute] = wish.time ?? [9, 0];
  const scheduleIntervalMs = wish.intervalMs ?? null;
  return {
    fields: {
      scheduleHour,
      scheduleMinute,
      scheduleDays: scheduleIntervalMs ? null : (wish.days ?? null),
      scheduleIntervalMs,
      timezone: wish.timezone ?? "Europe/Oslo",
      prompt: wish.prompt?.text ?? null,
    },
    // A new interval starts at its time of day in its zone, so only the days are lost.
    noClock: !!scheduleIntervalMs && !!wish.days,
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
   ${JSON.stringify({ hour: t.scheduleHour, minute: t.scheduleMinute, days: t.scheduleIntervalMs ? null : weekdays(t.scheduleDays), interval_ms: t.scheduleIntervalMs, timezone: t.timezone })}
   prompt: ${prompt ? shown : "(none)"}`;
    })
    .join("\n");
}
