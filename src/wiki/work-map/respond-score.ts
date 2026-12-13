/**
 * The Respond tab's score (mimir plan `muninn-wiki-status-loop`, PR 4, D4: a
 * rule, not a model). Pure and import-safe for the reader's bundle.
 *
 * The score is a sum of parts, each shown on the row with its reason. Rules, in
 * order; each reads one input of {@link ScoreInput}:
 *
 * 1. Due. Off while {@link DUE_SCORED} is false: a `due` day gives 0 points and
 *    the reason «due DD.MM, not scored yet». On: d = calendar days from `today`
 *    to `due` (overdue is negative); d ≤ 1 → 30, d ≤ 3 → 20, d ≤ 7 → 10, else 0.
 *    A missing or unreadable `due` gives no part.
 * 2. Someone waits: a non-blank `waits` → 15.
 * 3. The facts moved: a non-blank `factsMoved` → 15. The queue's rule 4 sets it:
 *    a merge the item does not ask for is a moved fact naming the PR, never an
 *    overtaking (that is Overview's strike, the queue's rule 3).
 * 4. Effort: `active` → 15, `cooling` → 8, any other state or none → no part.
 * 5. Days waited: a finite `waitedDays` ≥ 3 → min(15, floor(days / 3)); else no part.
 * 6. One click answers it: a non-blank `oneClick` → 10.
 * 7. Band: Now when the sum is ≥ 55, or when due is scored and d ≤ 1; This week
 *    when the sum is ≥ 35; else Later.
 *
 * `score-rules.test.ts` checks every combination of these inputs against an
 * oracle that does not call this file.
 */

/** Due gives no points and no band until ten real `due` values are read against
 *  their pages (plan «PR 4 — Respond tab»); that run happens after this merges. */
export const DUE_SCORED = false;

export type RespondBand = "now" | "week" | "later";

export interface ScoreInput {
  /** `YYYY-MM-DD` from the organize run, or null. */
  due: string | null;
  /** Oslo's today, `YYYY-MM-DD`. */
  today: string;
  waits: string | null;
  /** The fact that moved, as the row says it, or null. */
  factsMoved: string | null;
  effortState: string | null;
  waitedDays: number | null;
  /** Why one click answers it, or null. */
  oneClick: string | null;
}

export interface ScorePart {
  points: number;
  reason: string;
}

export interface Score {
  total: number;
  parts: ScorePart[];
  band: RespondBand;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayMs = (d: string) => Date.parse(d + "T12:00:00Z");

/** Calendar days from `today` to `due`, or null when either is not a day. */
export function daysUntil(due: string | null, today: string): number | null {
  if (!due || !DAY_RE.test(due) || !DAY_RE.test(today)) return null;
  const n = Math.round((dayMs(due) - dayMs(today)) / 86_400_000);
  return Number.isFinite(n) ? n : null;
}

const dm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const filled = (s: string | null) => (s !== null && s.trim() !== "" ? s.trim() : null);

export function respondScore(input: ScoreInput, dueScored: boolean = DUE_SCORED): Score {
  const parts: ScorePart[] = [];
  // 1
  const d = daysUntil(input.due, input.today);
  if (d !== null) {
    const when = d < 0 ? `due ${dm(input.due!)}, ${-d} d overdue` : d === 0 ? "due today" : `due ${dm(input.due!)}, in ${d} d`;
    if (!dueScored) parts.push({ points: 0, reason: `${when}, not scored yet` });
    else {
      const points = d <= 1 ? 30 : d <= 3 ? 20 : d <= 7 ? 10 : 0;
      if (points) parts.push({ points, reason: when });
    }
  }
  // 2
  const waits = filled(input.waits);
  if (waits) parts.push({ points: 15, reason: `waits: ${waits}` });
  // 3
  const moved = filled(input.factsMoved);
  if (moved) parts.push({ points: 15, reason: `the facts moved: ${moved}` });
  // 4
  if (input.effortState === "active") parts.push({ points: 15, reason: "active effort" });
  else if (input.effortState === "cooling") parts.push({ points: 8, reason: "cooling effort" });
  // 5
  const w = input.waitedDays;
  if (w !== null && Number.isFinite(w) && w >= 3) parts.push({ points: Math.min(15, Math.floor(w / 3)), reason: `waited ${Math.floor(w)} d` });
  // 6
  const click = filled(input.oneClick);
  if (click) parts.push({ points: 10, reason: `one click: ${click}` });
  // 7
  const total = parts.reduce((n, p) => n + p.points, 0);
  const band: RespondBand = total >= 55 || (dueScored && d !== null && d <= 1) ? "now" : total >= 35 ? "week" : "later";
  return { total, parts, band };
}
