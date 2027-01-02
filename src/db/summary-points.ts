/**
 * The points of every saved summary, and the nearest older ones of each
 * (`summary_compares`, `summary_points` and `summary_saved_times`, migration 104). Rules: `src/summaries/compare/CLAUDE.md`.
 */
import type { TransactionSql } from "postgres";
import { getDb } from "./client.ts";
import { withoutPlace } from "./summary-places.ts";
import { clearVerdictsOn, lockVerdicts, toBeJudgedAgain, withoutVerdict } from "./summary-verdicts.ts";
import { withStatementTimeout, type StatementTimeoutOption } from "./statement-timeout.ts";

export interface SummaryDocKey {
  collection: string;
  docId: string;
}

/** What the job needs to know about a document it has read. */
export interface ReadSummary extends SummaryDocKey {
  modifiedTime: string;
  model: string;
}

/** What has one saved time of its own: a page on the document's day. Without one of the two there is no record. */
export interface SavedPage {
  collection: string;
  url: string | null;
  /** yyyy-mm-dd */
  day: string | null;
}

export interface SummaryToStore extends ReadSummary, SavedPage {
  /** Epoch ms. */
  savedAt: number;
  copyKey: string | null;
  author: string | null;
  pointsHash: string;
  points: { heading: string; text: string; embedding: Float32Array }[];
}

export interface OlderPoint extends SummaryDocKey {
  url: string | null;
  n: number;
  heading: string;
  text: string;
  author: string | null;
  /** Epoch ms. */
  savedAt: number;
  /** Cosine similarity. */
  similarity: number;
}

export async function listReadSummaries(): Promise<ReadSummary[]> {
  const rows = await getDb()`SELECT collection, doc_id, modified_time, model FROM summary_compares`;
  return rows.map((r) => ({ collection: r.collection, docId: r.doc_id, modifiedTime: r.modified_time, model: r.model }));
}

/** The row of one document. */
export async function getReadSummary(
  key: SummaryDocKey,
): Promise<Pick<SummaryToStore, "url" | "savedAt" | "pointsHash" | "model"> | null> {
  const [row] = await getDb()`
    SELECT url, saved_at, points_hash, model FROM summary_compares WHERE collection = ${key.collection} AND doc_id = ${key.docId}`;
  return row ? { url: row.url, savedAt: new Date(row.saved_at).getTime(), pointsHash: row.points_hash, model: row.model } : null;
}

/** When the page was saved, epoch ms, if that was written down before. */
export async function recordedSavedAt({ collection, url, day }: SavedPage): Promise<number | null> {
  const [row] = await getDb()`
    SELECT saved_at FROM summary_saved_times
    WHERE collection = ${collection} AND md5(url) = md5(${url}) AND day = ${day}`;
  return row ? new Date(row.saved_at).getTime() : null;
}

/** Write down when the page was saved, unless that is done already. */
async function recordSavedAt(tx: TransactionSql, { collection, url, day, savedAt }: SavedPage & { savedAt: number }): Promise<void> {
  if (url === null || day === null) return;
  await tx`
    INSERT INTO summary_saved_times (collection, url, day, saved_at) VALUES (${collection}, ${url}, ${day}, ${new Date(savedAt)})
    ON CONFLICT DO NOTHING`;
}

/** The document was read again and its points are the same: only what huginn says of it moves. Another page or saved time is judged again. */
export async function touchSummary(
  s: Pick<SummaryToStore, "collection" | "docId" | "modifiedTime" | "url" | "day" | "savedAt" | "copyKey" | "author">,
): Promise<void> {
  await getDb().begin(async (tx) => {
    await recordSavedAt(tx, s);
    const [other] = await tx`
      SELECT 1 FROM summary_compares
      WHERE collection = ${s.collection} AND doc_id = ${s.docId}
        AND (copy_key IS DISTINCT FROM ${s.copyKey} OR saved_at <> ${new Date(s.savedAt)})
      FOR UPDATE`;
    if (other) await tx`UPDATE summary_points SET ${withoutVerdict(tx)}, ${withoutPlace(tx)} WHERE collection = ${s.collection} AND doc_id = ${s.docId}`;
    await tx`
      UPDATE summary_compares
      SET modified_time = ${s.modifiedTime}, url = ${s.url}, saved_at = ${new Date(s.savedAt)},
          copy_key = ${s.copyKey}, author = ${s.author}, read_at = now() ${other ? tx`, ${toBeJudgedAgain(tx)}` : tx``}
      WHERE collection = ${s.collection} AND doc_id = ${s.docId}`;
  });
}

/** Store a document and all its points, in place of the ones it had. */
export async function storeSummaryPoints(s: SummaryToStore): Promise<void> {
  const columns = {
    heading: s.points.map((p) => p.heading),
    text: s.points.map((p) => p.text),
    embedding: s.points.map((p) => `[${p.embedding.join(",")}]`),
  };
  await getDb().begin(async (tx) => {
    await recordSavedAt(tx, s);
    await tx`
      INSERT INTO summary_compares
        (collection, doc_id, url, copy_key, author, saved_at, modified_time, points_hash, point_count, model)
      VALUES (${s.collection}, ${s.docId}, ${s.url}, ${s.copyKey}, ${s.author}, ${new Date(s.savedAt)},
              ${s.modifiedTime}, ${s.pointsHash}, ${s.points.length}, ${s.model})
      ON CONFLICT (collection, doc_id) DO UPDATE SET
        url = EXCLUDED.url, saved_at = EXCLUDED.saved_at, copy_key = EXCLUDED.copy_key, author = EXCLUDED.author,
        modified_time = EXCLUDED.modified_time, points_hash = EXCLUDED.points_hash,
        point_count = EXCLUDED.point_count, model = EXCLUDED.model, read_at = now(), ${toBeJudgedAgain(tx)}`;
    await tx`DELETE FROM summary_points WHERE collection = ${s.collection} AND doc_id = ${s.docId}`;
    await tx`
      INSERT INTO summary_points (collection, doc_id, n, heading, text, embedding)
      SELECT ${s.collection}, ${s.docId}, p.i - 1, p.heading, p.text, p.embedding::halfvec
      FROM unnest(${columns.heading}::text[], ${columns.text}::text[], ${columns.embedding}::text[])
        WITH ORDINALITY AS p(heading, text, embedding, i)`;
  });
}

/** Returns how many documents went, their points with them. When they were saved stays written down, and the verdicts that rest on them stand. */
export async function deleteSummaries(keys: readonly SummaryDocKey[]): Promise<number> {
  if (keys.length === 0) return 0;
  return await getDb().begin(async (tx) => {
    await lockVerdicts(tx);
    const result = await tx`
      DELETE FROM summary_compares
      WHERE (collection, doc_id) IN (
        SELECT * FROM unnest(${keys.map((k) => k.collection)}::text[], ${keys.map((k) => k.docId)}::text[]))`;
    return result.count;
  });
}

/** A document deleted in muninn: its points go, the verdicts that rest on it, and what was written down about when it was saved. */
export async function forgetSummary({ collection, docId }: SummaryDocKey): Promise<void> {
  await getDb().begin(async (tx) => {
    await lockVerdicts(tx);
    await tx`
      DELETE FROM summary_saved_times t USING summary_compares d
      WHERE d.collection = ${collection} AND d.doc_id = ${docId}
        AND t.collection = d.collection AND md5(t.url) = md5(d.url) AND t.saved_at = d.saved_at`;
    const [gone] = await tx`DELETE FROM summary_compares WHERE collection = ${collection} AND doc_id = ${docId} RETURNING url`;
    await clearVerdictsOn(tx, { collection, docId, url: gone?.url ?? null });
  });
}

/**
 * For each point of a document, by its `n`, the `limit` nearest points of what
 * was saved strictly before it and is no copy of the same video, nearest first.
 * At the same distance the newest saved is first, then by collection, document and `n`.
 * A point with no older one is absent. Vectors of another model are never compared.
 * An exact scan: 1.4 s for 33 points against 61,000. All vectors have length 1, so
 * the inner product is the cosine, and it was about 11% faster.
 */
export async function nearestOlderPoints(
  key: SummaryDocKey,
  opts: { limit?: number } & StatementTimeoutOption = {},
): Promise<Map<number, OlderPoint[]>> {
  const rows = await withStatementTimeout(opts, (sql) => sql`
    WITH self AS (
      SELECT saved_at, copy_key, model FROM summary_compares
      WHERE collection = ${key.collection} AND doc_id = ${key.docId}
    ), older AS MATERIALIZED (
      SELECT p.collection, p.doc_id, p.n, p.embedding, d.url, d.author, d.saved_at
      FROM self
      JOIN summary_compares d ON d.saved_at < self.saved_at AND d.model = self.model
        AND (d.copy_key = self.copy_key) IS NOT TRUE
      JOIN summary_points p ON p.collection = d.collection AND p.doc_id = d.doc_id
    )
    SELECT q.n AS of_point, near.*, p.heading, p.text
    FROM summary_points q
    CROSS JOIN LATERAL (
      SELECT o.collection, o.doc_id, o.url, o.n, o.author, o.saved_at, -(o.embedding <#> q.embedding) AS similarity
      FROM older o
      ORDER BY o.embedding <#> q.embedding, o.saved_at DESC, o.collection, o.doc_id, o.n
      LIMIT ${opts.limit ?? 6}
    ) near
    JOIN summary_points p ON p.collection = near.collection AND p.doc_id = near.doc_id AND p.n = near.n
    WHERE q.collection = ${key.collection} AND q.doc_id = ${key.docId}
    ORDER BY q.n, near.similarity DESC, near.saved_at DESC, near.collection, near.doc_id, near.n`);
  const out = new Map<number, OlderPoint[]>();
  for (const r of rows) {
    const list = out.get(r.of_point) ?? [];
    list.push({
      collection: r.collection,
      docId: r.doc_id,
      url: r.url,
      n: r.n,
      heading: r.heading,
      text: r.text,
      author: r.author,
      savedAt: new Date(r.saved_at).getTime(),
      similarity: Number(r.similarity),
    });
    out.set(r.of_point, list);
  }
  return out;
}

/** When each url was sent to a model by a capture, epoch ms, the earliest first. */
export async function capturePrompts(): Promise<{ url: string; at: number }[]> {
  const rows = await getDb()`
    SELECT source_url, created_at AS at FROM prompt_snapshots
    WHERE kind = 'capture' AND source_url IS NOT NULL
    ORDER BY created_at`;
  return rows.map((r) => ({ url: r.source_url, at: new Date(r.at).getTime() }));
}

/** When a candidate became the summary `docId`, epoch ms: its row is last written when its summary is stored. */
export async function candidateSummarizedAt(docId: string): Promise<number | null> {
  const [row] = await getDb()`
    SELECT min(updated_at) AS at FROM summary_candidates WHERE doc_id = ${docId} AND status = 'summarized'`;
  return row?.at ? new Date(row.at).getTime() : null;
}
