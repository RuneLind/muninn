/**
 * Rule D: the `status_date` the Status tab reads (mimir plan
 * `muninn-wiki-status-loop`), as an Oslo day. `readStatusDate` (`store.ts`) is
 * left alone: the index, the reader's item dates and the status-date check read
 * it, and a timestamp there is not this tab's change to make.
 *
 * 1. The value as written on the last top-level `status_date:` line with one
 *    (`writtenStatusDate`: `parseFrontmatter`'s last-wins line, before its
 *    unquote); no such line → none.
 * 2. Read once as YAML reads a scalar (`readCommentedScalar`): what matching
 *    quotes hold, `#` and quotes inside them kept, a comment after them
 *    dropped; unquoted, a trailing ` # comment` dropped. Then trimmed.
 * 3. `YYYY-MM-DD`, a real day (years 0000–9999) → that day.
 * 4. `YYYY-MM-DD`, then `T`, `t` or spaces/tabs, then `HH:MM` or `HH:MM:SS`
 *    with an optional `.fraction` (hour 00–23, minute and second 00–59), the
 *    day real:
 *    a. no zone → the written day (a wall-clock time, taken as Oslo's);
 *    b. a zone, optionally after spaces: `Z`, `±HH:MM`, `±HHMM` or `±HH` (hour
 *       00–23, minute 00–59) → the day that instant is in Oslo, so
 *       `2026-12-01T23:30:00Z` is 2026-12-02 (Oslo's offset as the runtime's
 *       ICU gives it, `+00:53:28` through 1893-03-31 on this machine's); an
 *       Oslo day outside 0000–9999 → none.
 * 5. Anything else → none: a one-digit month, day or hour, an hour 24, minute
 *    60, a time with no separator or a separator with no time, a lowercase
 *    `z`, `+1`, `D.M.YYYY`.
 */

import { splitFrontmatter } from "../page-text.ts";
import { readCommentedScalar } from "../store.ts";

const STAMP = /^(\d{4})-(\d{2})-(\d{2})(?:(?:[Tt]|[ \t]+)(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:[ \t]*(Z|[+-]\d{2}(?::?\d{2})?))?)?$/;

/** `Date.UTC` maps years 0–99 to 1900+y; `setUTCFullYear` does not. */
function utcMs(y: number, mo: number, d: number, h = 0, mi = 0, sec = 0): number {
  const t = new Date(0);
  t.setUTCFullYear(y, mo - 1, d);
  t.setUTCHours(h, mi, sec, 0);
  return t.getTime();
}

const OSLO_OFFSET = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Oslo", timeZoneName: "longOffset" });

/** The Oslo day of an instant, or null outside 0000–9999 (`todayOslo` writes year 50 as `50`, year 0 as `1`). */
function osloDay(ms: number): string | null {
  const name = OSLO_OFFSET.formatToParts(new Date(ms)).find((p) => p.type === "timeZoneName")?.value ?? "";
  const o = /^GMT(?:([+-])(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(name);
  if (!o) return null;
  const off = o[1] === undefined ? 0 : (o[1] === "-" ? -1 : 1) * (Number(o[2]) * 3600 + Number(o[3]) * 60 + Number(o[4] ?? 0));
  const t = new Date(ms + off * 1000);
  const y = t.getUTCFullYear();
  if (y < 0 || y > 9999) return null;
  return `${String(y).padStart(4, "0")}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

/** The value of the last top-level `status_date:` line that has one, as written: `parseFrontmatter`'s line rule. */
export function writtenStatusDate(text: string): string | undefined {
  const fm = splitFrontmatter(text).frontmatter;
  let v: string | undefined;
  for (const line of fm?.split("\n") ?? []) {
    const m = /^status_date:\s*(.*)$/.exec(line.replace(/\r$/, ""));
    if (m && m[1]!.trim()) v = m[1]!.trim();
  }
  return v;
}

/** Rule D over a page's text. */
export function statusDayOfPage(text: string): string | null {
  return statusDayOf(writtenStatusDate(text));
}

/** Rule D steps 2–5 over a value as written. */
export function statusDayOf(written: string | undefined): string | null {
  if (written === undefined) return null;
  const m = STAMP.exec(readCommentedScalar(written).trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  const t = new Date(utcMs(y, mo, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  if (m[4] === undefined) return date;
  const [h, mi, sec] = [Number(m[4]), Number(m[5]), Number(m[6] ?? 0)];
  if (h > 23 || mi > 59 || sec > 59) return null;
  const zone = m[7];
  if (zone === undefined) return date;
  let offset = 0;
  if (zone !== "Z") {
    const zh = Number(zone.slice(1, 3));
    const zm = Number(zone.slice(3).replace(":", "") || 0);
    if (zh > 23 || zm > 59) return null;
    offset = (zone[0] === "-" ? -1 : 1) * (zh * 60 + zm);
  }
  return osloDay(utcMs(y, mo, d, h, mi, sec) - offset * 60_000);
}
