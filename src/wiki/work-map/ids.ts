/**
 * The work map's dependency-light helpers: the effort-id slug, the Oslo day
 * and the reader's newness test. Kept apart from `normalize.ts` (which imports
 * the zod schema) so the /wiki client bundle can read them without pulling zod
 * in; the one import is the reader's own future-date rule.
 */

import { isImplausibleFutureDate, isMetaStem, pageStemOf } from "../core/wiki-filter.ts";
import { SERIES_DATE_RANK } from "../core/wiki-groups.ts";
import { normalizeRel } from "../core/wiki-nav.ts";

const OSLO_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit" });
/** `YYYY-MM-DD` of `ms` in Europe/Oslo: the day key of an effort's `daily`. */
export const osloDay = (ms: number) => OSLO_DAY.format(new Date(ms));

// ── The areas day model (plan muninn-fag-wiki-areas, D14) ─────────────────
// Shared by the areas build (Europe/Oslo) and the reader (its local zone): a
// date-only value is that day as written, an instant its day in the zone, an
// impossible date (`2026-02-30`) or unreadable value none. `n` numbers the day
// by `Date.UTC` of its parts, so a day difference never sees a 23- or 25-hour day.
const DATE_PART = /^(\d{4})-(\d{2})-(\d{2})(T|$)/;

export interface CalDay { y: number; m: number; d: number; n: number }

export function calOf(y: number, m: number, d: number): CalDay {
  return { y, m, d, n: Date.UTC(y, m - 1, d) / 86_400_000 };
}

/** An instant's day in the process's local zone (the reader's calendar). */
export const localCalDay = (t: Date): CalDay => calOf(t.getFullYear(), t.getMonth() + 1, t.getDate());

/** An instant's day in Europe/Oslo (the build's calendar). */
export const osloCalDay = (t: Date): CalDay => {
  const [y, m, d] = osloDay(t.getTime()).split("-").map(Number) as [number, number, number];
  return calOf(y, m, d);
};

/** A value's calendar day, reading an instant through `dayOf`; null for an
 *  impossible or unreadable value. */
export function calDayIn(v: string | number, dayOf: (t: Date) => CalDay): CalDay | null {
  if (typeof v === "string") {
    const p = DATE_PART.exec(v);
    if (!p) return null;
    const [y, m, d] = [Number(p[1]), Number(p[2]), Number(p[3])];
    const check = new Date(Date.UTC(y, m - 1, d));
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return null;
    if (!p[4]) return calOf(y, m, d);
  }
  const t = new Date(typeof v === "number" ? v : Date.parse(v));
  return Number.isNaN(t.getTime()) ? null : dayOf(t);
}

/** Days from `v`'s day back to the anchor's day; null without a day. */
export function daysBackIn(v: string | number, anchorMs: number, dayOf: (t: Date) => CalDay): number | null {
  const day = calDayIn(v, dayOf);
  return day && calDayIn(anchorMs, dayOf)!.n - day.n;
}

/** An effort id, as the stored map's schema accepts it. Numeric slugs are
 *  valid. An `?effort=` value it accepts is kept as typed; any other value is
 *  slugged. Here rather than in `schema.ts` so the client bundle reads it
 *  without zod; `schema.ts` re-exports it. */
export const EFFORT_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** NFKD, `å`→`aa`, `ø`→`o`, `æ`→`ae`, lowercase, `_` and spaces → `-`, other
 *  marks and characters dropped, dashes collapsed and trimmed. */
export function slugifyEffortId(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/å/g, "aa")
    .replace(/ø/g, "o")
    .replace(/æ/g, "ae")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[_\s]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The role a declared page gets where no model answer names one (P6): from
 *  its folder — `plans/` a plan, `archive/` a report — an `.html` page an
 *  explainer, anything else a reference. */
export function roleFromFolder(relPath: string): "plan" | "report" | "explainer" | "reference" {
  if (/\.html?$/i.test(relPath)) return "explainer";
  const first = relPath.split("/")[0]!.toLowerCase();
  if (first === "plans") return "plan";
  if (first === "archive") return "report";
  return "reference";
}

/** The folders whose pages are work, and not reference. */
const WORK_FOLDERS = ["plans", "archive", "blogs"];

/** Is this a page of work: in a work folder, and no culled page, attachment or
 *  bookkeeping page? With «no effort holds it» this is what the rail's «Not in
 *  an effort» lists and what `scripts/work-map-earlier-rest.ts` asks about. */
export function isWorkPage(p: { relPath: string; culled?: boolean; parent?: string }): boolean {
  return !p.culled && !p.parent && !isMetaStem(pageStemOf(p.relPath)) && WORK_FOLDERS.includes(normalizeRel(p.relPath).split("/")[0]!);
}

/** A page's declared effort as the run and the reader read it: the
 *  frontmatter value when it passes {@link EFFORT_ID_RE} as written, else
 *  none (lint warns about it; the run never slugs a declaration). */
export function declaredEffortOf(page: { effort?: string }): string | undefined {
  const v = page.effort;
  return v !== undefined && EFFORT_ID_RE.test(v) ? v : undefined;
}

/** The listing date fields the reader's same-day join reads (all optional on
 *  the listing; see `WikiPageMeta`). */
export interface DatedPage {
  gitDirty?: boolean;
  gitCreatedMs?: number;
  gitTouchedMs?: number;
  workedMs?: number;
  mtimeMs?: number;
  /** Not read: never newer than the mtime. Kept so a listing row type-checks. */
  birthtimeMs?: number;
}

/** A page's newest creation, touch, worked-on or uncommitted-edit date. The
 *  mtime counts only when the index marks the page dirty, because a clean
 *  file's mtime is checkout or pull time. This is stricter than the reader's
 *  `updatedSignal` (`wiki-filter.ts`), which trusts the mtime of a page with
 *  no git dates. A date past `now` + 48 h is ignored (`isImplausibleFutureDate`). */
export function pageNewestMs(p: DatedPage, now: number = Date.now()): number {
  const dates = [p.gitCreatedMs, p.gitTouchedMs, p.workedMs];
  if (p.gitDirty === true) dates.push(p.mtimeMs);
  let best = 0;
  for (const ms of dates) {
    if (ms === undefined || !Number.isFinite(ms) || ms <= 0 || isImplausibleFutureDate(ms, now)) continue;
    if (ms > best) best = ms;
  }
  return best;
}

/** True when the page is newer than a run at `runAtMs`: uncommitted or
 *  untracked (`gitDirty`), or created, touched or worked on after it. A page
 *  with no git dates (no history, or a degraded git walk) is newer only when
 *  dirty. `now` is anchored to the run, so a slow viewer clock cannot judge a
 *  real post-run date implausible. */
export function pageNewerThanRun(p: DatedPage, runAtMs: number, now: number = Date.now()): boolean {
  return p.gitDirty === true || pageNewestMs(p, Math.max(now, runAtMs)) > runAtMs;
}

/** The day of last work of an earlier effort, as an instant: the newest worked
 *  time among its listed pages, or their newest git touch when none was worked
 *  on (plan `muninn-wiki-rail-tabs`, D23); 0 when neither. */
export function earlierLastWorkMs(pages: readonly { workedMs?: number; gitTouchedMs?: number }[]): number {
  const newest = (ms: (number | undefined)[]) => Math.max(0, ...ms.filter((v): v is number => typeof v === "number" && Number.isFinite(v)));
  return newest(pages.map((p) => p.workedMs)) || newest(pages.map((p) => p.gitTouchedMs));
}

/** An earlier entry's `lastWork` day (`.efforts.json`) as an instant on that
 *  day: noon UTC, which is the same day in Oslo all year, so `osloDay` reads
 *  it back unchanged. 0 for none or for a value that is no calendar day. */
export function lastWorkDayMs(day: string | undefined): number {
  if (day === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return 0;
  const ms = Date.parse(day + "T12:00:00Z");
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day ? ms : 0;
}

// ── The effort's head page (plan muninn-wiki-effort-names, P2) ─────────────
// An authored effort name lives on one page that declares the effort, in
// `effort_label:` (and the turned-down proposal in `effort_label_declined:`).
// Every reader (the join, the run and lint) picks that page through
// {@link effortHead}, so they never disagree about which label wins. A label
// counts for the effort its page declares now (plan D3): a re-declared head
// page takes its name to the new effort.

/** The listing fields {@link effortHead} and {@link effortHeadOrder} read. */
export interface EffortHeadPage {
  relPath: string;
  effort?: string;
  effortLabel?: string;
  effortLabelDeclined?: string;
  status_date?: string;
  gitTouchedMs?: number;
  mtimeMs?: number;
}

const UTC_DAY_MS = 86_400_000;

function headKey(p: EffortHeadPage): { day: number; rank: number; ms: number } {
  if (p.status_date && /^\d{4}-\d{2}-\d{2}$/.test(p.status_date)) {
    const ms = Date.parse(p.status_date + "T00:00:00Z");
    if (Number.isFinite(ms)) return { day: ms, rank: SERIES_DATE_RANK.asserted, ms };
  }
  for (const [ms, rank] of [
    [p.gitTouchedMs, SERIES_DATE_RANK.git],
    [p.mtimeMs, SERIES_DATE_RANK.mtime],
  ] as const) {
    if (typeof ms === "number" && Number.isFinite(ms)) return { day: Math.floor(ms / UTC_DAY_MS) * UTC_DAY_MS, rank, ms };
  }
  return { day: 0, rank: SERIES_DATE_RANK.none, ms: 0 };
}

/**
 * Newest first, on `seriesDateSignal`'s rungs (`status_date`, else git touch,
 * else mtime) but in UTC and by code unit, so a browser in Oslo and a server
 * in UTC order the same pair the same way: the UTC day, then the rung, then the
 * raw milliseconds, then `normalizeRel(relPath)` ascending.
 */
export function effortHeadOrder(a: EffortHeadPage, b: EffortHeadPage): number {
  const ka = headKey(a);
  const kb = headKey(b);
  if (kb.day !== ka.day) return kb.day - ka.day;
  if (kb.rank !== ka.rank) return kb.rank - ka.rank;
  if (kb.ms !== ka.ms) return kb.ms - ka.ms;
  const ra = normalizeRel(a.relPath);
  const rb = normalizeRel(b.relPath);
  return ra < rb ? -1 : ra > rb ? 1 : 0;
}

/**
 * The head page of effort `id`: the newest ({@link effortHeadOrder}) page that
 * declares `id` and carries `effort_label:`. Culled pages count.
 */
export function effortHead<T extends EffortHeadPage>(pages: readonly T[], id: string): T | undefined {
  let best: T | undefined;
  for (const p of pages) {
    if (!p.effortLabel || declaredEffortOf(p) !== id) continue;
    if (!best || effortHeadOrder(p, best) < 0) best = p;
  }
  return best;
}

/** Two effort names are the same when they differ only in case and spacing.
 *  Here, not in `normalize.ts`, so the reader's join can read it without zod. */
export function sameEffortName(a: string, b: string): boolean {
  const key = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
  return key(a) === key(b);
}

/** An effort's live authored name, as the run reads it. */
export interface EffortLabel {
  name: string;
  declined?: string;
}

/** {@link effortHead} for every declared effort at once. */
export function effortLabelsOf(pages: readonly EffortHeadPage[]): Map<string, EffortLabel> {
  const best = new Map<string, EffortHeadPage>();
  for (const p of pages) {
    const id = declaredEffortOf(p);
    if (id === undefined || !p.effortLabel) continue;
    const cur = best.get(id);
    if (!cur || effortHeadOrder(p, cur) < 0) best.set(id, p);
  }
  const out = new Map<string, EffortLabel>();
  for (const [id, p] of best) out.set(id, { name: p.effortLabel!, ...(p.effortLabelDeclined ? { declined: p.effortLabelDeclined } : {}) });
  return out;
}
