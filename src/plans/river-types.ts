/**
 * What `GET /api/plans/river` answers, and what the picture on `/plans/river` is
 * drawn from. The page's bundle imports this file, so it imports types only.
 *
 * Every day is a number: whole days since 1 January 1970, for the calendar day in
 * Oslo. {@link dayNumber} makes one from `2026-12-31`, {@link dayIso} goes back.
 */

/** `moving` and `still` are the board's own answer (`standsStill`) for a running
 *  plan, `unknown` is its «not known». The four others come from `plan_status`. */
export type RiverState = "moving" | "still" | "unknown" | "waiting" | "blocked" | "shipped" | "dropped";

/** A stream's colour is one of these names; the page has a hue for each. */
export const RIVER_COLORS = ["red", "blue", "amber", "green", "violet", "teal", "olive", "pink", "mint", "indigo", "grey"] as const;
export type RiverColor = (typeof RIVER_COLORS)[number];

export interface RiverPlan {
  slug: string;
  title: string;
  /** The page in the reader (`planWikiUrl`). */
  url: string;
  state: RiverState;
  /** Key of a stream in {@link RiverPayload.streams}. */
  stream: string;
  /** The day the page was first written, or the best that is known. */
  born: number;
  /** Days of work, oldest first, one row for each day: the day, and how much. */
  work: Array<[day: number, weight: number]>;
  /** Merged pull requests, oldest first: the day, and `muninn#1167`. */
  merged: Array<[day: number, pr: string]>;
  /** Days since the last merged pull request, or since the status date when there
   *  is none: the number the board shows. Null when it is not a running plan or is not known. */
  stillDays: number | null;
  /** What they are counted from. The pull request may be missing from `merged`: the ledger does not name each of them. */
  stillFrom: "merged" | "status" | null;
  tags: string[];
  note: string | null;
  /** Open steps that wait for the owner, and the first of them in words. */
  steps: number;
  firstStep: string | null;
  /** At list price; null when the ledger has none or money is off. */
  costUSD: number | null;
}

export interface RiverStream {
  key: string;
  name: string;
  color: RiverColor;
}

export interface RiverPayload {
  generatedAt: number;
  /** Today in Oslo, as the board read it. */
  today: number;
  plans: RiverPlan[];
  /** In the order they are drawn. Only streams that hold a plan. */
  streams: RiverStream[];
  /** Whether the ledger can say what stands still, and why not when it cannot. */
  standstill: { known: boolean; reason: string | null };
  /** Whether the wiki's history could be read. When not, `work` has the pull requests only. */
  history: { known: boolean; reason: string | null };
  /** What a reader should know about the data, in whole sentences. Usually empty. */
  warnings: string[];
}

const DAY_MS = 864e5;

/** `2026-12-31` as a day number, or null for anything that is not a calendar day. */
export function dayNumber(iso: string | null | undefined): number | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const ms = Date.parse(`${iso}T00:00:00Z`);
  // `2026-02-30` rolls over to March in some engines and is NaN in others.
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== iso ? null : Math.round(ms / DAY_MS);
}

export function dayIso(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}
