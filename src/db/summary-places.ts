/**
 * Where in a YouTube video each point of its summary is said (migration 106): the state of
 * that work on `summary_compares`, and the seconds on `summary_points`. Rules:
 * `src/summaries/compare/CLAUDE.md`, «Places».
 */
import type { TransactionSql } from "postgres";
import { getDb } from "./client.ts";
import type { SummaryDocKey } from "./summary-points.ts";
import type { PointVerdict } from "./summary-verdicts.ts";

export interface SummaryToPlace extends SummaryDocKey {
  url: string | null;
  copyKey: string | null;
  pointsHash: string;
  points: { n: number; heading: string; text: string; embedding: number[] }[];
}

/** Whole seconds into the video. */
export interface StoredPlace {
  n: number;
  from: number;
  to: number;
}

/** For the statement that gives a summary new points or makes it another video. */
export const toBePlacedAgain = (sql: TransactionSql) => sql`
  place_state = 'waiting', place_attempts = 0, place_next_at = NULL, place_error = NULL, place_error_text = NULL, placed_at = NULL`;

export const withoutPlace = (sql: TransactionSql) => sql`said_from = NULL, said_to = NULL`;

/**
 * The newest summary with a finished comparison whose points have no places yet. One that had
 * no transcript is looked at again when its file was read after that look, so was written since.
 */
export async function nextSummaryToPlace(opts: { collection: string; since: string; model: string; now: number }): Promise<SummaryDocKey | null> {
  const [row] = await getDb()`
    SELECT collection, doc_id FROM summary_compares
    WHERE collection = ${opts.collection} AND model = ${opts.model} AND compare_state = 'done'
      AND (saved_at AT TIME ZONE 'Europe/Oslo')::date >= ${opts.since}::date
      AND (place_state = 'waiting' OR (place_state = 'failed' AND place_next_at <= ${new Date(opts.now)})
           OR (place_state = 'none' AND read_at > placed_at))
    ORDER BY saved_at DESC, doc_id
    LIMIT 1`;
  return row ? { collection: row.collection, docId: row.doc_id } : null;
}

export async function summaryToPlace(key: SummaryDocKey): Promise<SummaryToPlace | null> {
  const rows = await getDb()`
    SELECT d.url, d.copy_key, d.points_hash, p.n, p.heading, p.text, p.embedding::text AS embedding
    FROM summary_compares d LEFT JOIN summary_points p USING (collection, doc_id)
    WHERE d.collection = ${key.collection} AND d.doc_id = ${key.docId}
    ORDER BY p.n`;
  const first = rows[0];
  if (!first) return null;
  return {
    ...key,
    url: first.url,
    copyKey: first.copy_key,
    pointsHash: first.points_hash,
    points: rows.filter((r) => r.n !== null).map((r) => ({ n: r.n, heading: r.heading, text: r.text, embedding: JSON.parse(r.embedding) as number[] })),
  };
}

/** The row, locked before its points as everywhere, unless its points or its video are others now. */
async function lockAsPlaced(tx: TransactionSql, s: SummaryToPlace): Promise<{ place_attempts: number; place_state: string } | undefined> {
  const [own] = await tx<{ place_attempts: number; place_state: string }[]>`
    SELECT place_attempts, place_state FROM summary_compares
    WHERE collection = ${s.collection} AND doc_id = ${s.docId} AND points_hash = ${s.pointsHash} AND copy_key IS NOT DISTINCT FROM ${s.copyKey}
    FOR UPDATE`;
  return own;
}

/** `places`: of the points that have one; null: there is no transcript to look in. False, and nothing is stored, when the summary is another one now. */
export async function storePlaces(s: SummaryToPlace, places: readonly StoredPlace[] | null, at: number): Promise<boolean> {
  return await getDb().begin(async (tx) => {
    if (!(await lockAsPlaced(tx, s))) return false;
    await tx`
      UPDATE summary_points p SET said_from = v.said_from, said_to = v.said_to
      FROM (SELECT q.n, w.said_from, w.said_to FROM summary_points q
            LEFT JOIN unnest(${(places ?? []).map((p) => p.n)}::int[], ${(places ?? []).map((p) => p.from)}::int[], ${(places ?? []).map((p) => p.to)}::int[])
              AS w(n, said_from, said_to) USING (n)
            WHERE q.collection = ${s.collection} AND q.doc_id = ${s.docId}) v
      WHERE p.collection = ${s.collection} AND p.doc_id = ${s.docId} AND p.n = v.n`;
    await tx`
      UPDATE summary_compares
      SET place_state = ${places ? "done" : "none"}, place_attempts = 0, place_next_at = NULL, place_error = NULL, place_error_text = NULL,
          placed_at = ${new Date(at)}
      WHERE collection = ${s.collection} AND doc_id = ${s.docId}`;
    return true;
  });
}

/** As `storeComparisonFailure`: the failures in a row, 0 when finished places stand, null when the summary is another one now. */
export async function storePlaceFailure(
  s: SummaryToPlace,
  failure: { code: string; text: string },
  nextTryAt: (attempts: number) => number | null,
): Promise<number | null> {
  return await getDb().begin(async (tx) => {
    const own = await lockAsPlaced(tx, s);
    if (!own) return null;
    if (own.place_state === "done") return 0;
    const attempts = own.place_attempts + 1;
    const next = nextTryAt(attempts);
    await tx`
      UPDATE summary_compares
      SET place_state = 'failed', place_attempts = ${attempts}, place_next_at = ${next === null ? null : new Date(next)},
          place_error = ${failure.code}, place_error_text = ${failure.text}
      WHERE collection = ${s.collection} AND doc_id = ${s.docId}`;
    return attempts;
  });
}

export interface StoredPlay {
  url: string | null;
  pointsHash: string;
  /** Compared and placed: the points below can be played. */
  isPlaced: boolean;
  /** The job has yet to compare it or to find its places. */
  isDue: boolean;
  /** Saved on a day the job compares. */
  byJob: boolean;
  /** The points with a place, in the summary's order. */
  points: (StoredPlace & { verdict: PointVerdict | null })[];
}

/** One statement: the verdicts and places are those of the state read with them. */
export async function getSummaryPlay(key: SummaryDocKey, since: string): Promise<StoredPlay | null> {
  const rows = await getDb()`
    SELECT d.url, d.points_hash, d.compare_state = 'done' AND d.place_state = 'done' AS is_placed,
           (d.compare_state = 'waiting' OR (d.compare_state = 'failed' AND d.compare_next_at IS NOT NULL)
             OR (d.compare_state = 'done' AND (d.place_state = 'waiting' OR (d.place_state = 'failed' AND d.place_next_at IS NOT NULL)))) AS is_due,
           (d.saved_at AT TIME ZONE 'Europe/Oslo')::date >= ${since}::date AS by_job,
           p.n, p.verdict, p.said_from, p.said_to
    FROM summary_compares d
    LEFT JOIN summary_points p ON p.collection = d.collection AND p.doc_id = d.doc_id AND p.said_from IS NOT NULL
    WHERE d.collection = ${key.collection} AND d.doc_id = ${key.docId}
    ORDER BY p.n`;
  const row = rows[0];
  if (!row) return null;
  return {
    url: row.url,
    pointsHash: row.points_hash,
    isPlaced: row.is_placed,
    isDue: row.is_due,
    byJob: row.by_job,
    points: rows.filter((r) => r.n !== null).map((r) => ({ n: r.n, verdict: r.verdict, from: r.said_from, to: r.said_to })),
  };
}
