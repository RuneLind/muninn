/**
 * What the reader had before of each saved summary: the state of its comparison
 * on `summary_compares`, and a verdict with a copy of the older point on
 * `summary_points` (migration 105). Rules: `src/summaries/compare/CLAUDE.md`.
 */
import type { Sql, TransactionSql } from "postgres";
import { getDb } from "./client.ts";
import type { SummaryDocKey } from "./summary-points.ts";

/** `opens` only introduces a list: it is kept, and never counted. */
export type PointVerdict = "had" | "part" | "new" | "opens";

export interface OlderCopy extends SummaryDocKey {
  heading: string;
  text: string;
  author: string | null;
  /** YYYY-MM-DD. */
  day: string;
}

export interface StoredVerdict {
  n: number;
  /** Null: the older summary it rested on is deleted. */
  verdict: PointVerdict | null;
  /** Of a `part`: the words of the point that are new. */
  news: string[];
  older: OlderCopy | null;
}

export interface VerdictCounts {
  counted: number;
  had: number;
  part: number;
}

export interface SummaryToJudge extends SummaryDocKey {
  author: string | null;
  /** Epoch ms. */
  savedAt: number;
  pointsHash: string;
  model: string;
  points: { n: number; heading: string; text: string }[];
}

/** The day a summary was saved, as the range of `--since` and of the job reads it. */
const savedDay = (sql: Sql) => sql`(saved_at AT TIME ZONE 'Europe/Oslo')::date`;

/** The newest summary whose turn it is: never judged as it is now, or failed with its next try due. */
export async function nextSummaryToJudge(opts: { since: string; model: string; now: number }): Promise<SummaryDocKey | null> {
  const sql = getDb();
  const [row] = await sql`
    SELECT collection, doc_id FROM summary_compares
    WHERE ${savedDay(sql)} >= ${opts.since}::date AND model = ${opts.model}
      AND (compare_state = 'waiting' OR (compare_state = 'failed' AND compare_next_at <= ${new Date(opts.now)}))
    ORDER BY saved_at DESC, collection, doc_id
    LIMIT 1`;
  return row ? { collection: row.collection, docId: row.doc_id } : null;
}

export async function summariesSavedBetween(opts: {
  since: string;
  until?: string;
  collection?: string;
  /** Those with a finished comparison too. */
  judgedToo?: boolean;
}): Promise<SummaryDocKey[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT collection, doc_id FROM summary_compares
    WHERE ${savedDay(sql)} >= ${opts.since}::date
      AND (${opts.until ?? null}::date IS NULL OR ${savedDay(sql)} <= ${opts.until ?? null}::date)
      AND (${opts.collection ?? null}::text IS NULL OR collection = ${opts.collection ?? null})
      AND (${opts.judgedToo ?? false} OR compare_state <> 'done')
    ORDER BY saved_at DESC, collection, doc_id`;
  return rows.map((r) => ({ collection: r.collection, docId: r.doc_id }));
}

/** How many comparisons were started since `after`, epoch ms. */
export async function countComparisonTries(after: number): Promise<number> {
  const [row] = await getDb()`
    SELECT count(*)::int AS tries FROM summary_compares, unnest(compare_tries) AS t(at) WHERE t.at > ${new Date(after)}`;
  return row!.tries;
}

/** Counted before the first call, so that a run which dies under way counts too. */
export async function noteComparisonTry(key: SummaryDocKey, now: number, forgetBefore: number): Promise<void> {
  await getDb()`
    UPDATE summary_compares
    SET compare_tries = ARRAY(SELECT t FROM unnest(compare_tries) t WHERE t > ${new Date(forgetBefore)}) || ${new Date(now)}::timestamptz
    WHERE collection = ${key.collection} AND doc_id = ${key.docId}`;
}

export async function summaryToJudge(key: SummaryDocKey): Promise<SummaryToJudge | null> {
  const rows = await getDb()`
    SELECT d.author, d.saved_at, d.points_hash, d.model, p.n, p.heading, p.text
    FROM summary_compares d LEFT JOIN summary_points p USING (collection, doc_id)
    WHERE d.collection = ${key.collection} AND d.doc_id = ${key.docId}
    ORDER BY p.n`;
  const first = rows[0];
  if (!first) return null;
  return {
    collection: key.collection,
    docId: key.docId,
    author: first.author,
    savedAt: new Date(first.saved_at).getTime(),
    pointsHash: first.points_hash,
    model: first.model,
    points: rows.filter((r) => r.n !== null).map((r) => ({ n: r.n, heading: r.heading, text: r.text })),
  };
}

type JudgedAs = Pick<SummaryToJudge, "collection" | "docId" | "pointsHash" | "model">;

/**
 * Store a finished comparison. Null, and nothing is stored, when the points are no
 * longer those that were judged. A point that rests on a summary deleted meanwhile
 * gets no verdict. Locks the older rows first and its own after, in the order
 * {@link removeSummaries} takes them.
 */
export async function storeVerdicts(
  judged: JudgedAs,
  verdicts: readonly StoredVerdict[],
  facts: { now: number; models: readonly string[] },
): Promise<VerdictCounts | null> {
  const older = [...new Map(verdicts.flatMap((v) => (v.older ? [[`${v.older.collection}/${v.older.docId}`, v.older] as const] : []))).values()];
  return await getDb().begin(async (tx) => {
    const there = older.length
      ? await tx`
          SELECT collection, doc_id FROM summary_compares
          WHERE (collection, doc_id) IN (SELECT * FROM unnest(${older.map((o) => o.collection)}::text[], ${older.map((o) => o.docId)}::text[]))
          ORDER BY collection, doc_id FOR KEY SHARE`
      : [];
    const kept = new Set(there.map((r) => `${r.collection}/${r.doc_id}`));
    const [own] = await tx`
      SELECT 1 FROM summary_compares
      WHERE collection = ${judged.collection} AND doc_id = ${judged.docId} AND points_hash = ${judged.pointsHash} AND model = ${judged.model}
      FOR UPDATE`;
    if (!own) return null;
    const rows = verdicts.map((v) => {
      const gone = v.older !== null && !kept.has(`${v.older.collection}/${v.older.docId}`);
      return gone ? { n: v.n, verdict: null, news: [], older: null } : v;
    });
    await tx`
      UPDATE summary_points p
      SET verdict = v.verdict, news = ARRAY(SELECT jsonb_array_elements_text(v.news)),
          older_collection = v.older_collection, older_doc_id = v.older_doc_id, older_heading = v.older_heading,
          older_text = v.older_text, older_author = v.older_author, older_day = v.older_day::date
      FROM jsonb_to_recordset(${tx.json(
        rows.map(({ n, verdict, news, older: o }) => ({
          n, verdict, news,
          older_collection: o?.collection ?? null, older_doc_id: o?.docId ?? null, older_heading: o?.heading ?? null,
          older_text: o?.text ?? null, older_author: o?.author ?? null, older_day: o?.day ?? null,
        })),
      )}) AS v(n int, verdict text, news jsonb, older_collection text, older_doc_id text, older_heading text, older_text text, older_author text, older_day text)
      WHERE p.collection = ${judged.collection} AND p.doc_id = ${judged.docId} AND p.n = v.n`;
    await tx`
      UPDATE summary_compares
      SET compare_state = 'done', compare_attempts = 0, compare_next_at = NULL, compare_error = NULL, compare_error_text = NULL,
          compared_at = ${new Date(facts.now)}, compare_models = ${[...facts.models]}::text[]
      WHERE collection = ${judged.collection} AND doc_id = ${judged.docId}`;
    return (await countAgain(tx, [judged]))[0]!;
  });
}

/** Returns the number of failures in a row, this one with them; null when the points changed meanwhile. */
export async function storeComparisonFailure(
  judged: JudgedAs,
  failure: { code: string; text: string },
  nextTryAt: (attempts: number) => number | null,
): Promise<number | null> {
  return await getDb().begin(async (tx) => {
    const [own] = await tx`
      SELECT compare_attempts FROM summary_compares
      WHERE collection = ${judged.collection} AND doc_id = ${judged.docId} AND points_hash = ${judged.pointsHash} AND model = ${judged.model}
      FOR UPDATE`;
    if (!own) return null;
    const attempts = own.compare_attempts + 1;
    const next = nextTryAt(attempts);
    await tx`
      UPDATE summary_compares
      SET compare_state = 'failed', compare_attempts = ${attempts}, compare_next_at = ${next === null ? null : new Date(next)},
          compare_error = ${failure.code}, compare_error_text = ${failure.text}
      WHERE collection = ${judged.collection} AND doc_id = ${judged.docId}`;
    return attempts;
  });
}

/** For the statement that puts new points in place of a summary's old ones: it is to be judged again. */
export const toBeJudgedAgain = (sql: TransactionSql) => sql`
  compare_state = 'waiting', compare_attempts = 0, compare_next_at = NULL, compare_error = NULL, compare_error_text = NULL,
  compared_at = NULL, compare_models = NULL, points_counted = NULL, points_had = NULL, points_part = NULL`;

/**
 * Delete summaries, their points with them. A point elsewhere that rested on one
 * loses its verdict, unless the same point still stands in a document with the same
 * url in that collection: a summary moved to another category has a new id.
 */
export async function removeSummaries(keys: readonly SummaryDocKey[]): Promise<number> {
  if (keys.length === 0) return 0;
  return await getDb().begin(async (tx) => {
    const gone = await tx`
      DELETE FROM summary_compares
      WHERE (collection, doc_id) IN (
        SELECT * FROM unnest(${keys.map((k) => k.collection)}::text[], ${keys.map((k) => k.docId)}::text[]))
      RETURNING collection, doc_id, url`;
    if (gone.length === 0) return 0;
    const lists = [gone.map((g) => g.collection), gone.map((g) => g.doc_id), gone.map((g) => g.url)] as const;
    await tx`
      UPDATE summary_points p SET older_doc_id = s.doc_id
      FROM unnest(${lists[0]}::text[], ${lists[1]}::text[], ${lists[2]}::text[]) AS g(collection, doc_id, url)
      JOIN summary_compares d ON d.collection = g.collection AND d.url = g.url
      JOIN summary_points s ON s.collection = d.collection AND s.doc_id = d.doc_id
      WHERE p.older_collection = g.collection AND p.older_doc_id = g.doc_id AND s.text = p.older_text
        AND (p.collection, p.doc_id) <> (d.collection, d.doc_id)`;
    const touched = await tx`
      UPDATE summary_points p
      SET verdict = NULL, news = NULL, older_collection = NULL, older_doc_id = NULL, older_heading = NULL,
          older_text = NULL, older_author = NULL, older_day = NULL
      FROM unnest(${lists[0]}::text[], ${lists[1]}::text[]) AS g(collection, doc_id)
      WHERE p.older_collection = g.collection AND p.older_doc_id = g.doc_id
      RETURNING p.collection, p.doc_id`;
    await countAgain(tx, touched.map((t) => ({ collection: t.collection, docId: t.doc_id })));
    return gone.length;
  });
}

async function countAgain(tx: TransactionSql, keys: readonly SummaryDocKey[]): Promise<VerdictCounts[]> {
  if (keys.length === 0) return [];
  const rows = await tx`
    UPDATE summary_compares d
    SET points_counted = c.counted, points_had = c.had, points_part = c.part
    FROM (
      SELECT k.collection, k.doc_id,
             count(p.n) FILTER (WHERE p.verdict IS DISTINCT FROM 'opens')::int AS counted,
             count(*) FILTER (WHERE p.verdict = 'had')::int AS had,
             count(*) FILTER (WHERE p.verdict = 'part')::int AS part
      FROM (SELECT DISTINCT * FROM unnest(${keys.map((k) => k.collection)}::text[], ${keys.map((k) => k.docId)}::text[])) AS k(collection, doc_id)
      LEFT JOIN summary_points p USING (collection, doc_id)
      GROUP BY 1, 2
    ) c
    WHERE d.collection = c.collection AND d.doc_id = c.doc_id
    RETURNING d.points_counted, d.points_had, d.points_part`;
  return rows.map((r) => ({ counted: r.points_counted, had: r.points_had, part: r.points_part }));
}
