/**
 * What the reader had before of each saved summary: the state of its comparison
 * on `summary_compares`, and a verdict with a copy of the older point on
 * `summary_points` (migration 105). Rules: `src/summaries/compare/CLAUDE.md`.
 */
import type { Sql, TransactionSql } from "postgres";
import { getDb } from "./client.ts";
import { toBePlacedAgain } from "./summary-places.ts";
import type { OlderPoint, SummaryDocKey } from "./summary-points.ts";

/** `opens` only introduces a list: it is kept, and never counted. */
export type PointVerdict = "had" | "part" | "new" | "opens";

export interface StoredVerdict {
  n: number;
  verdict: PointVerdict;
  /** Of a `part`: the words of the point that are new. */
  news: string[];
  /** Kept as a copy: the verdict rests on that, whatever becomes of the older page. */
  older: OlderPoint | null;
}

export interface VerdictCounts {
  counted: number;
  had: number;
  part: number;
}

export interface SummaryToJudge extends SummaryDocKey {
  author: string | null;
  copyKey: string | null;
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

/** How many comparisons were started since `after`, epoch ms. One stamped later than `now` is from a clock that was ahead. */
export async function countComparisonTries(after: number, now: number): Promise<number> {
  const [row] = await getDb()`SELECT count(*)::int AS tries FROM summary_compare_tries WHERE at > ${new Date(after)} AND at <= ${new Date(now)}`;
  return row!.tries;
}

/** Counted before the first call, so that a run which dies under way counts too. */
export async function noteComparisonTry(now: number, forgetBefore: number): Promise<void> {
  await getDb()`
    WITH old AS (DELETE FROM summary_compare_tries WHERE at <= ${new Date(forgetBefore)})
    INSERT INTO summary_compare_tries (at) VALUES (${new Date(now)})`;
}

/** How many summaries failed so often that the job does not try them again. */
export async function countGivenUp(): Promise<number> {
  const [row] = await getDb()`
    SELECT count(*)::int AS given_up FROM summary_compares WHERE compare_state = 'failed' AND compare_next_at IS NULL`;
  return row!.given_up;
}

export async function summaryToJudge(key: SummaryDocKey): Promise<SummaryToJudge | null> {
  const rows = await getDb()`
    SELECT d.author, d.copy_key, d.saved_at, d.points_hash, d.model, p.n, p.heading, p.text
    FROM summary_compares d LEFT JOIN summary_points p USING (collection, doc_id)
    WHERE d.collection = ${key.collection} AND d.doc_id = ${key.docId}
    ORDER BY p.n`;
  const first = rows[0];
  if (!first) return null;
  return {
    collection: key.collection,
    docId: key.docId,
    author: first.author,
    copyKey: first.copy_key,
    savedAt: new Date(first.saved_at).getTime(),
    pointsHash: first.points_hash,
    model: first.model,
    points: rows.filter((r) => r.n !== null).map((r) => ({ n: r.n, heading: r.heading, text: r.text })),
  };
}

type JudgedAs = Pick<SummaryToJudge, "collection" | "docId" | "copyKey" | "savedAt" | "pointsHash" | "model">;

/**
 * For what writes or clears verdicts, or removes summaries: one at a time. Every writer
 * locks in this order: this, the saved times, the rows of `summary_compares`, their points.
 */
export const lockVerdicts = async (tx: TransactionSql): Promise<void> => void (await tx`SELECT pg_advisory_xact_lock(hashtext('summary-verdicts'))`);

/** The row of a judged summary, locked, unless what was judged is no longer so. */
async function lockAsJudged(tx: TransactionSql, s: JudgedAs): Promise<{ compare_attempts: number; compare_state: string } | undefined> {
  const [own] = await tx<{ compare_attempts: number; compare_state: string }[]>`
    SELECT compare_attempts, compare_state FROM summary_compares
    WHERE collection = ${s.collection} AND doc_id = ${s.docId} AND points_hash = ${s.pointsHash} AND model = ${s.model}
      AND copy_key IS NOT DISTINCT FROM ${s.copyKey} AND saved_at = ${new Date(s.savedAt)}
    FOR UPDATE`;
  return own;
}

/**
 * The older points whose page was not deleted in muninn: its row is there, or it was only
 * removed, which leaves the time it was saved written down.
 */
async function notDeleted(tx: TransactionSql, older: readonly OlderPoint[]): Promise<Set<OlderPoint>> {
  if (older.length === 0) return new Set();
  const rows = await tx`
    SELECT o.i FROM unnest(${older.map((o) => o.collection)}::text[], ${older.map((o) => o.docId)}::text[], ${older.map((o) => o.url)}::text[],
      ${older.map((o) => new Date(o.savedAt).toISOString())}::timestamptz[]) WITH ORDINALITY AS o(collection, doc_id, url, saved_at, i)
    WHERE EXISTS (SELECT 1 FROM summary_compares d WHERE d.collection = o.collection AND d.doc_id = o.doc_id AND d.url IS NOT DISTINCT FROM o.url)
       OR EXISTS (SELECT 1 FROM summary_saved_times t WHERE t.collection = o.collection AND md5(t.url) = md5(o.url) AND t.saved_at = o.saved_at)`;
  return new Set(rows.map((r) => older[Number(r.i) - 1]!));
}

/**
 * Store a finished comparison. Null, and nothing is stored, when the summary is no
 * longer as it was judged. A point that rests on a summary deleted in muninn meanwhile
 * gets no verdict.
 */
export async function storeVerdicts(
  judged: JudgedAs,
  verdicts: readonly StoredVerdict[],
  facts: { now: number; models: readonly string[] },
): Promise<VerdictCounts | null> {
  return await getDb().begin(async (tx) => {
    await lockVerdicts(tx);
    const own = await lockAsJudged(tx, judged);
    if (!own) return null;
    const kept = await notDeleted(tx, verdicts.flatMap((v) => v.older ?? []));
    const rows = verdicts.map((v) => {
      const gone = v.older !== null && !kept.has(v.older);
      return gone ? { n: v.n, verdict: null, news: [], older: null } : v;
    });
    await tx`
      UPDATE summary_points p
      SET verdict = v.verdict, news = ARRAY(SELECT jsonb_array_elements_text(v.news)),
          older_collection = v.older_collection, older_doc_id = v.older_doc_id, older_url = v.older_url, older_heading = v.older_heading,
          older_text = v.older_text, older_author = v.older_author,
          older_day = (v.older_saved_at AT TIME ZONE 'Europe/Oslo')::date
      FROM jsonb_to_recordset(${tx.json(
        rows.map(({ n, verdict, news, older: o }) => ({
          n, verdict, news,
          older_collection: o?.collection ?? null, older_doc_id: o?.docId ?? null, older_url: o?.url ?? null, older_heading: o?.heading ?? null,
          older_text: o?.text ?? null, older_author: o?.author ?? null, older_saved_at: o ? new Date(o.savedAt) : null,
        })),
      )}) AS v(n int, verdict text, news jsonb, older_collection text, older_doc_id text, older_url text, older_heading text, older_text text, older_author text, older_saved_at timestamptz)
      WHERE p.collection = ${judged.collection} AND p.doc_id = ${judged.docId} AND p.n = v.n`;
    await tx`
      UPDATE summary_compares
      SET compare_state = 'done', compare_attempts = 0, compare_next_at = NULL, compare_error = NULL, compare_error_text = NULL,
          compared_at = ${new Date(facts.now)}, compare_models = ${[...facts.models]}::text[]
      WHERE collection = ${judged.collection} AND doc_id = ${judged.docId}`;
    return (await countAgain(tx, [judged]))[0]!;
  });
}

/** Returns the number of failures in a row, this one with them; 0 when a finished comparison of the same points is there, which stands; null when the summary changed meanwhile. */
export async function storeComparisonFailure(
  judged: JudgedAs,
  failure: { code: string; text: string },
  nextTryAt: (attempts: number) => number | null,
): Promise<number | null> {
  return await getDb().begin(async (tx) => {
    const own = await lockAsJudged(tx, judged);
    if (!own) return null;
    if (own.compare_state === "done") return 0;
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

/** For the statement that gives a summary new points, another page or another saved time: it is to be judged again. */
export const toBeJudgedAgain = (sql: TransactionSql) => sql`
  compare_state = 'waiting', compare_attempts = 0, compare_next_at = NULL, compare_error = NULL, compare_error_text = NULL,
  compared_at = NULL, compare_models = NULL, points_counted = NULL, points_had = NULL, points_part = NULL,
  ${toBePlacedAgain(sql)}`;

/** For points whose verdict no longer holds. */
export const withoutVerdict = (sql: TransactionSql) => sql`
  verdict = NULL, news = NULL, older_collection = NULL, older_doc_id = NULL, older_url = NULL, older_heading = NULL,
  older_text = NULL, older_author = NULL, older_day = NULL`;

/** A page deleted in muninn: the verdicts that rest on it go, by its url, and by its id where there is none. */
export async function clearVerdictsOn(tx: TransactionSql, page: SummaryDocKey & { url: string | null }): Promise<void> {
  const rests = tx`p.older_collection = ${page.collection}
    AND (p.older_url = ${page.url} OR (p.older_doc_id = ${page.docId} AND (p.older_url IS NULL OR ${page.url}::text IS NULL)))`;
  await tx`
    SELECT 1 FROM summary_compares d
    WHERE EXISTS (SELECT 1 FROM summary_points p WHERE p.collection = d.collection AND p.doc_id = d.doc_id AND ${rests})
    FOR UPDATE`;
  const touched = await tx`UPDATE summary_points p SET ${withoutVerdict(tx)} WHERE ${rests} RETURNING p.collection, p.doc_id`;
  await countAgain(tx, touched.map((r) => ({ collection: r.collection, docId: r.doc_id })));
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
