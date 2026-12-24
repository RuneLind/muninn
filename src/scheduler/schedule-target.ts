import type { ScheduledTask, TaskType } from "../types.ts";
import { neutralizePromptFence, toPromptLine } from "../utils/prompt-fence.ts";
import { describeSchedule } from "./schedule-notice.ts";

/** A detected schedule as the model wrote it. Nothing here is checked: read it through `readTarget`. */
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

/** What a row should hold after the turn. */
export type ScheduleTarget = Pick<ScheduledTask, "scheduleHour" | "scheduleMinute" | "scheduleDays" | "scheduleIntervalMs" | "timezone" | "prompt">;

const MINUTE = 60_000;
/** Characters of a stored instruction the model gets to see. */
const SHOWN_PROMPT = 4000;

/** A non-blank text, or null. An array of strings is joined; any other type is no text. */
export function readText(raw: unknown): string | null {
  const text = Array.isArray(raw) && raw.every((r) => typeof r === "string") ? raw.join("\n") : raw;
  return typeof text === "string" && text.trim() ? text.trim() : null;
}

export function readTaskType(raw: unknown): TaskType {
  return raw === "briefing" || raw === "custom" ? raw : "reminder";
}

/** A sorted set of 0–6, or null for every day (none, or all seven). 7 is Sunday too. */
function readDays(raw: unknown[]): number[] | null {
  const days = new Set(raw.map((d) => (d === 7 ? 0 : d)).filter((d): d is number => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6));
  return days.size === 0 || days.size === 7 ? null : [...days].sort();
}

export function isTimeZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

const inRange = (n: unknown, max: number): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= max;

function readPrompt(raw: RawSchedule, stored: string | null): string | null {
  const text = readText(raw.prompt);
  if (raw.prompt_action === "clear") return null;
  if (raw.prompt_action === "keep" || !text) return stored;
  if (raw.prompt_action === "add" && stored && !text.includes(stored.trim())) return `${stored}\n${text}`;
  // The model saw only the start of a very long one, so its rewrite would lose the rest.
  return stored && stored.length > SHOWN_PROMPT ? stored : text;
}

/**
 * The checked target state, or null when no schedule can be stored from `raw`. A field the
 * model left out keeps what `row` has; without a row it gets the default. An explicit null
 * for days or interval_ms means every day and no interval.
 */
export function readTarget(raw: RawSchedule, row: ScheduleTarget | null): ScheduleTarget | null {
  const hour = raw.hour ?? row?.scheduleHour;
  const minute = raw.minute ?? row?.scheduleMinute ?? 0;
  if (!inRange(hour, 23) || !inRange(minute, 59)) return null;

  const ms = raw.interval_ms;
  // A row can hold an interval under a minute from elsewhere; restating it is no change.
  const interval = ms === undefined || (ms != null && ms === row?.scheduleIntervalMs)
    ? row?.scheduleIntervalMs ?? null
    : typeof ms === "number" && Number.isFinite(ms) && ms >= MINUTE ? Math.round(ms) : null;

  return {
    scheduleHour: hour,
    scheduleMinute: minute,
    scheduleDays: raw.days === null ? null : readDays(Array.isArray(raw.days) ? raw.days : row?.scheduleDays ?? []),
    scheduleIntervalMs: interval,
    timezone: isTimeZone(raw.timezone) ? raw.timezone : row?.timezone ?? "Europe/Oslo",
    prompt: readPrompt(raw, row?.prompt || null),
  };
}

export interface ScheduleChange {
  /** The columns to write; empty when the row already is the target. */
  fields: Partial<ScheduleTarget>;
  /** What the target wanted and an interval row cannot hold, so it was left out of `fields`. */
  refused?: "start" | "days";
}

/**
 * What to write to turn `row` into `target`. An interval that stays has no start time and
 * no days (`computeNextRun` reads neither), and writing them would push the next reminder
 * a full interval ahead, so they are refused.
 */
export function planChange(row: ScheduleTarget, target: ScheduleTarget): ScheduleChange {
  const fields: Partial<ScheduleTarget> = {};
  const daysMoved = String(readDays(row.scheduleDays ?? [])) !== String(target.scheduleDays);
  if (target.prompt !== (row.prompt || null)) fields.prompt = target.prompt;

  if (row.scheduleIntervalMs && target.scheduleIntervalMs === row.scheduleIntervalMs) {
    const startMoved = target.scheduleHour !== row.scheduleHour || target.scheduleMinute !== row.scheduleMinute || target.timezone !== row.timezone;
    return startMoved || daysMoved ? { fields, refused: startMoved ? "start" : "days" } : { fields };
  }
  if (target.scheduleHour !== row.scheduleHour) fields.scheduleHour = target.scheduleHour;
  if (target.scheduleMinute !== row.scheduleMinute) fields.scheduleMinute = target.scheduleMinute;
  if (daysMoved) fields.scheduleDays = target.scheduleDays;
  if (target.scheduleIntervalMs !== (row.scheduleIntervalMs || null)) fields.scheduleIntervalMs = target.scheduleIntervalMs;
  if (target.timezone !== row.timezone) fields.timezone = target.timezone;
  return { fields };
}

/** The stored rows as numbered lines for the details prompt, each text on its own line and unable to close the block. */
export function listSchedules(rows: ScheduledTask[]): string {
  if (rows.length === 0) return "(none)";
  return rows
    .map((t, i) => {
      const days = readDays(t.scheduleDays ?? []);
      const prompt = neutralizePromptFence(t.prompt ?? "");
      const shown = prompt.length > SHOWN_PROMPT ? `${JSON.stringify(prompt.slice(0, SHOWN_PROMPT))} (cut, there is more)` : JSON.stringify(prompt);
      return `${i + 1}. ${toPromptLine(neutralizePromptFence(t.title))} (${t.taskType}), ${describeSchedule(t)}
   ${JSON.stringify({ hour: t.scheduleHour, minute: t.scheduleMinute, days, interval_ms: t.scheduleIntervalMs, timezone: t.timezone })}
   prompt: ${prompt ? shown : "(none)"}`;
    })
    .join("\n");
}
