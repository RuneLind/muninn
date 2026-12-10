/**
 * D35 (plan muninn-wiki-drift-check, slice R): what a To-check linking page's
 * verdict says about the work left on it. Dependency-free: the summary route
 * and the reader's bundle count with this one rule.
 *
 * - `settled`: `true`, `not-status` or `fixed` — it agrees with the change.
 * - `outOfDate`: `stale`.
 * - `unchecked`: no verdict, or `unsure`.
 *
 * The bucket size (`toCheck`) keeps its own meaning; these are counts inside it.
 */
export type StaleOpenState = "settled" | "outOfDate" | "unchecked";

/** Check makes at most this many model calls a request. Here, dependency-free,
 *  so the route (`stale-confirm.ts`) and the reader's bundle read one value. */
export const CHECK_MAX_CALLS = 10;

export function staleOpenState(verdict: string | undefined | null): StaleOpenState {
  if (verdict === "true" || verdict === "not-status" || verdict === "fixed") return "settled";
  if (verdict === "stale") return "outOfDate";
  return "unchecked";
}

/** The three counts over a changed page's To-check pages, by their verdicts. */
export function staleOpenCounts(verdicts: Iterable<string | undefined | null>): { settled: number; outOfDate: number; unchecked: number } {
  const out = { settled: 0, outOfDate: 0, unchecked: 0 };
  for (const v of verdicts) out[staleOpenState(v)]++;
  return out;
}
