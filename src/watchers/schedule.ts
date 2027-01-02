/**
 * When a watcher starts. The scheduler (`getDueWatchers`) and the pages that show the next start
 * (`computeWatcherNextRun`) both read the rule here.
 *
 * A watcher with a set hour counts whole Oslo days from its last run, never hours. Counted in hours,
 * each start comes one run later than the last, and one late start makes every later one late: four
 * of six weekly rows set to 10:00 or 18:00 had moved to 22:24-22:53, and one then met the quiet hours.
 */
import type { Watcher } from "../types.ts";

const DAY_MS = 86_400_000;

/** Cached: read for every row with a set hour on every tick. */
const osloFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Oslo",
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hour12: false,
});

interface OsloParts { year: number; month: number; day: number; hour: number; minute: number; }

function osloWallParts(ms: number): OsloParts {
  const p = Object.fromEntries(osloFormat.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return {
    year: Number(p.year), month: Number(p.month), day: Number(p.day),
    hour: Number(p.hour) % 24, minute: Number(p.minute),
  };
}

/** The Oslo calendar day as a running number, so two days can be subtracted across a clock change. */
function osloDayNumber(ms: number): number {
  const { year, month, day } = osloWallParts(ms);
  return Date.UTC(year, month - 1, day) / DAY_MS;
}

/** Epoch ms of hour:minute in Oslo, `addDays` days after the Oslo day of `baseMs`. */
export function osloSlotMs(baseMs: number, hour: number, minute: number, addDays: number): number {
  const { year, month, day } = osloWallParts(baseMs);
  const wall = Date.UTC(year, month - 1, day + addDays, hour, minute);
  const shown = osloWallParts(wall);
  return wall - (Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute) - wall);
}

/** A whole number from 0 to `max`, also when it is stored as text; null for anything else. */
function upTo(max: number, value: unknown): number | null {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= max ? n : null;
}

/** The hour and minute a row is set to, or null when it runs on its interval alone. The config is free
 *  JSON, so an hour that is none (`"abc"`, 24) counts as no hour. */
export function setTimeOf(w: Pick<Watcher, "config">): { hour: number; minute: number } | null {
  const hour = upTo(23, w.config?.hour);
  return hour === null ? null : { hour, minute: upTo(59, w.config.minute) ?? 0 };
}

/** Oslo days left before a row with a set hour may run again; 0 from that day on. At least one day
 *  passes between two runs, so a row with a short interval and an hour runs once a day. */
function daysLeft(w: Pick<Watcher, "lastRunAt" | "intervalMs">, now: number): number {
  if (w.lastRunAt == null) return 0;
  const between = Math.max(1, Math.round(w.intervalMs / DAY_MS));
  return Math.max(0, between - (osloDayNumber(now) - osloDayNumber(w.lastRunAt)));
}

/** True when the set time has passed today and enough days have gone since the last run; without a set
 *  hour, when the interval has passed. The query brings every row with something in `hour`, so the
 *  interval is checked here too. */
export function isScheduledTimeDue(w: Pick<Watcher, "config" | "lastRunAt" | "intervalMs">, now: number): boolean {
  const at = setTimeOf(w);
  if (!at) return w.lastRunAt == null || now - w.lastRunAt >= w.intervalMs;
  const { hour, minute } = osloWallParts(now);
  const passed = hour > at.hour || (hour === at.hour && minute >= at.minute);
  return passed && daysLeft(w, now) === 0;
}

/**
 * The next expected start. `force_next_run` means the next tick; no set hour means the last run plus
 * the interval; a set hour means that hour on the first day {@link isScheduledTimeDue} allows, or now when
 * it has passed. It does not know the owner's quiet hours: a start they hold back reads "due now".
 */
export function computeWatcherNextRun(
  w: Pick<Watcher, "config" | "forceNextRun" | "lastRunAt" | "intervalMs">,
  now: number,
): { nextRunAt: number; label?: string } {
  if (w.forceNextRun) return { nextRunAt: now, label: "queued for next tick" };
  const at = setTimeOf(w);
  if (!at) {
    if (w.lastRunAt == null) return { nextRunAt: now, label: "due now" };
    return { nextRunAt: w.lastRunAt + w.intervalMs };
  }
  if (isScheduledTimeDue(w, now)) return { nextRunAt: now, label: "due now" };
  return { nextRunAt: osloSlotMs(now, at.hour, at.minute, daysLeft(w, now)) };
}
