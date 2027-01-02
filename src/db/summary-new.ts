/**
 * What the `/summaries` page reads of the finished comparisons (migration 105): the counts of
 * every summary, and the points of one. Read only: `summary-verdicts.ts` writes them.
 */
import { getDb } from "./client.ts";
import type { SummaryDocKey } from "./summary-points.ts";
import type { PointVerdict } from "./summary-verdicts.ts";

export interface SummaryNewCounts {
  counted: number;
  had: number;
  part: number;
  /** Epoch ms. */
  comparedAt: number;
}

export interface OlderPointCopy {
  collection: string;
  /** Of the page as it is now; null when there is no row for it any more. */
  docId: string | null;
  /** The name it was saved under, for the title. */
  savedAs: string;
  text: string;
  author: string | null;
  /** yyyy-mm-dd */
  day: string;
}

export interface ComparedPoint {
  n: number;
  heading: string;
  text: string;
  /** Null: it rested on a summary that was deleted in muninn since. */
  verdict: PointVerdict | null;
  news: string[];
  older: OlderPointCopy | null;
}

export async function listSummaryNewCounts(): Promise<(SummaryDocKey & SummaryNewCounts)[]> {
  const rows = await getDb()`
    SELECT collection, doc_id, points_counted, points_had, points_part, compared_at
    FROM summary_compares WHERE compare_state = 'done'`;
  return rows.map((r) => ({
    collection: r.collection, docId: r.doc_id,
    counted: r.points_counted, had: r.points_had, part: r.points_part, comparedAt: new Date(r.compared_at).getTime(),
  }));
}

export interface StoredComparison {
  /** Of the points that are stored: the comparison is of the text that has these. */
  pointsHash: string;
  /** Saved on a day the job compares. */
  byJob: boolean;
  /** Not compared yet, or failed with another try to come. */
  isDue: boolean;
  comparison: (SummaryNewCounts & { points: ComparedPoint[] }) | null;
}

/** One summary's comparison, null while it is not read. One statement: the verdicts are those of the state read with them. */
export async function getSummaryNew(key: SummaryDocKey, judgedSince: string): Promise<StoredComparison | null> {
  const rows = await getDb()`
    SELECT s.points_hash, s.compare_state, s.compare_next_at, s.points_counted, s.points_had, s.points_part, s.compared_at,
           (s.saved_at AT TIME ZONE 'Europe/Oslo')::date >= ${judgedSince}::date AS by_job,
           p.n, p.heading, p.text, p.verdict, p.news, p.older_collection, p.older_doc_id, p.older_text, p.older_author,
           to_char(p.older_day, 'YYYY-MM-DD') AS older_day, now_at.doc_id AS older_now
    FROM summary_compares s
    LEFT JOIN summary_points p ON p.collection = s.collection AND p.doc_id = s.doc_id AND s.compare_state = 'done'
    LEFT JOIN LATERAL (
      SELECT d.doc_id FROM summary_compares d
      WHERE d.collection = p.older_collection
        AND (d.url = p.older_url OR (p.older_url IS NULL AND d.doc_id = p.older_doc_id))
      ORDER BY d.doc_id = p.older_doc_id DESC, d.saved_at DESC LIMIT 1
    ) now_at ON true
    WHERE s.collection = ${key.collection} AND s.doc_id = ${key.docId}
    ORDER BY p.n`;
  const row = rows[0];
  if (!row) return null;
  return {
    pointsHash: row.points_hash,
    byJob: row.by_job,
    isDue: row.compare_state === "waiting" || (row.compare_state === "failed" && row.compare_next_at !== null),
    comparison: row.compare_state !== "done" ? null : {
      counted: row.points_counted, had: row.points_had, part: row.points_part, comparedAt: new Date(row.compared_at).getTime(),
      points: rows.filter((p) => p.n !== null).map((p) => ({
        n: p.n, heading: p.heading, text: p.text, verdict: p.verdict, news: p.news ?? [],
        older: p.older_collection === null ? null : {
          collection: p.older_collection, docId: p.older_now, savedAs: p.older_doc_id,
          text: p.older_text, author: p.older_author, day: p.older_day,
        },
      })),
    },
  };
}
