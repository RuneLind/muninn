/**
 * Rule D: the `status_date` the Status tab reads (mimir plan
 * `muninn-wiki-status-loop`), as an Oslo day. `readStatusDate` (`store.ts`) is
 * left alone: the index, the reader's item dates and the status-date check read
 * it, and a timestamp there is not this tab's change to make.
 *
 * 1. Not one string → none.
 * 2. Read as YAML reads a scalar (`readCommentedScalar`): what matching quotes
 *    hold, a comment after them dropped; unquoted, a trailing ` # comment`
 *    dropped. Then trimmed.
 * 3. `YYYY-MM-DD`, a real day → that day.
 * 4. `YYYY-MM-DD`, then `T`, `t` or spaces/tabs, then `HH:MM` or `HH:MM:SS`
 *    with an optional `.fraction` (hour 00–23, minute and second 00–59), the
 *    day real:
 *    a. no zone → the written day (a wall-clock time, taken as Oslo's);
 *    b. a zone, optionally after spaces: `Z`, `±HH:MM`, `±HHMM` or `±HH` (hour
 *       00–23, minute 00–59) → the day that instant is in Oslo, so
 *       `2026-12-01T23:30:00Z` is 2026-12-02.
 * 5. Anything else → none: a one-digit month, day or hour, an hour 24, minute
 *    60, a time with no separator or a separator with no time, a lowercase
 *    `z`, `+1`, `D.M.YYYY`.
 */

import { todayOslo } from "../../utils/date-hash.ts";
import { readCommentedScalar } from "../store.ts";

const STAMP = /^(\d{4})-(\d{2})-(\d{2})(?:(?:[Tt]|[ \t]+)(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:[ \t]*(Z|[+-]\d{2}(?::?\d{2})?))?)?$/;

export function statusDayOf(v: string | string[] | undefined): string | null {
  if (typeof v !== "string") return null;
  const m = STAMP.exec(readCommentedScalar(v).trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  const t = new Date(Date.UTC(y, mo - 1, d));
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
  return todayOslo(Date.UTC(y, mo - 1, d, h, mi, sec) - offset * 60_000);
}
