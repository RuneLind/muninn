/**
 * One summary row's open counts (plan muninn-wiki-drift-check, slice R, D35):
 * its To-check pages by their passage verdicts, for `GET /api/wiki/stale`
 * with no page. Unknown never reads as «nothing open»: a row whose buckets
 * or verdicts cannot be read counts its whole To check as unchecked and says
 * `passagesUnknown`, and a bucket count its rows do not cover counts as
 * unchecked, the floor the page report's `staleCounts` applies.
 */
import type { LinkingPage } from "../../wiki/stale.ts";
import { staleOpenCounts } from "../../wiki/stale-open.ts";

export interface StaleRowOpen {
  /** To check with the `fixed` pages counted out. */
  toCheck: number;
  unchecked: number;
  outOfDate: number;
  /** To-check pages that agree, for the reader's floor. */
  settled: number;
  /** The `fixed` rows could not be read: `toCheck` is an upper bound. */
  fixedUnknown?: true;
  /** The buckets or verdicts could not be read: the open counts are unknown. */
  passagesUnknown?: true;
}

export interface StaleRowOpenDeps {
  /** The row's buckets; null when it reads as no changed page. */
  buckets: () => Promise<{ relPath: string; linking: readonly LinkingPage[] } | null>;
  /** The To-check pages with a `fixed` row; absent when the store has none. */
  fixed?: (changed: string, linking: readonly LinkingPage[]) => Promise<Set<string>>;
  verdicts: (changed: string, open: LinkingPage[]) => Promise<Map<string, { verdict?: string }>>;
  warn?: (what: "fixed" | "passages", err: unknown) => void;
}

export async function staleRowOpen(toCheck: number, deps: StaleRowOpenDeps): Promise<StaleRowOpen> {
  const unknown = (extra: Partial<StaleRowOpen> = {}): StaleRowOpen => ({ toCheck, unchecked: toCheck, outOfDate: 0, settled: 0, passagesUnknown: true, ...extra });
  if (toCheck <= 0) return { toCheck: 0, unchecked: 0, outOfDate: 0, settled: 0 };
  let open: LinkingPage[];
  let changed: string;
  try {
    const buckets = await deps.buckets();
    // The counts saw a changed page and the buckets did not (a rebuild between
    // the two reads): unknown, not 0.
    if (!buckets) return unknown();
    changed = buckets.relPath;
    const fixed = deps.fixed ? await deps.fixed(changed, buckets.linking) : new Set<string>();
    toCheck = Math.max(0, toCheck - fixed.size);
    open = buckets.linking.filter((l) => l.bucket === "toCheck" && !fixed.has(l.relPath));
  } catch (err) {
    deps.warn?.("fixed", err);
    return unknown({ fixedUnknown: true });
  }
  try {
    const verdicts = await deps.verdicts(changed, open);
    const c = staleOpenCounts(open.map((l) => verdicts.get(l.relPath)?.verdict));
    // A bucket count the rows do not cover counts as unchecked, as `staleCounts` does.
    return { toCheck, unchecked: Math.max(c.unchecked, toCheck - c.settled - c.outOfDate), outOfDate: c.outOfDate, settled: c.settled };
  } catch (err) {
    deps.warn?.("passages", err);
    return { toCheck, unchecked: Math.max(open.length, toCheck), outOfDate: 0, settled: 0, passagesUnknown: true };
  }
}
