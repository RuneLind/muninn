/**
 * The one strict `YYYY-MM-DD` check: true only for a day the calendar has.
 * Dependency-free so the formatters, the wiki and the browser bundle can share it.
 * `setUTCFullYear`, not `Date.UTC`, which maps years 0–99 to the 1900s.
 */
export function isCalendarDay(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(0);
  dt.setUTCFullYear(y, mo - 1, d);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** `D.M` or `D.M.YYYY` (one or two digits each), true only for a day the
 *  calendar has; a date without a year is checked against a leap year, so
 *  `29.02` passes and `31.04` does not. */
export function isDayFirstDate(s: string): boolean {
  const m = /^(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?$/.exec(s);
  return !!m && isCalendarDay(`${m[3] ?? "2024"}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`);
}

/** Whole days from the calendar day `since` (`YYYY-MM-DD`) to `now`'s day, both
 *  in the viewer's timezone; 0 for today, null for a FUTURE day (there is no
 *  age to show yet) and for a bad date. Moved here from `wiki-report-blocks.ts`
 *  so the render layer's words share it. */
export function daysSince(since: string, now: Date): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(since);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // `setFullYear`, not the constructor, which maps years 0–99 to the 1900s.
  const day = new Date(2000, 0, 1);
  day.setFullYear(y, mo - 1, d);
  if (day.getFullYear() !== y || day.getMonth() !== mo - 1 || day.getDate() !== d) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  // Rounded, not floored: a DST day is 23 or 25 hours long.
  const days = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  return days < 0 ? null : days;
}
