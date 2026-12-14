import type { Sql } from "postgres";
import { getDb } from "./client.ts";
import { authorKeyOf, type WikiAnswerAuthor } from "./wiki-answers.ts";

/**
 * The fag quiz's verdict store (migration 096, plan muninn-fag-quiz P2, D6):
 * one row per author, question and question hash. Its own table, not
 * `wiki_answers`: those rows are page answers the decision inbox reads.
 *
 * A re-save on the same hash replaces the row in place (D6, D9): same `id`,
 * `revision` + 1, `exported_at` cleared, so the next export lists it again and
 * a confirm marks only the revision it exported. A re-save whose verdict, pick
 * and comment equal the stored row writes nothing and returns that row, except
 * that changed author identity fields (oid, NAV ident, name) are refreshed in
 * place, revision, `updated_at` and export kept. Rows leave only through
 * {@link sweepWikiQuizVerdictRetention}, on the answer retention's windows.
 */

export const QUIZ_VERDICT_VALUES = ["stemmer", "feil", "bred", "usikker"] as const;
export type QuizVerdictValue = (typeof QUIZ_VERDICT_VALUES)[number];

export interface WikiQuizVerdictInput {
  wiki: string;
  bankFile: string;
  questionId: string;
  questionHash: string;
  verdict: QuizVerdictValue;
  /** Only on a «fag must decide» question, with verdict `usikker`. */
  pickedOption: number | null;
  comment: string;
  author: WikiAnswerAuthor;
}

export interface WikiQuizVerdict extends WikiQuizVerdictInput {
  id: string;
  revision: number;
  /** Epoch ms. */
  createdAt: number;
  updatedAt: number;
  exportedAt: number | null;
}

const ms = (v: unknown): number | null => (v == null ? null : new Date(v as string).getTime());

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToVerdict(r: any): WikiQuizVerdict {
  return {
    id: r.id,
    revision: r.revision,
    wiki: r.wiki,
    bankFile: r.bank_file,
    questionId: r.question_id,
    questionHash: r.question_hash,
    verdict: r.verdict,
    pickedOption: r.picked_option,
    comment: r.comment,
    author: { userId: r.author_user_id, oid: r.author_oid, navIdent: r.author_nav_ident, name: r.author_name },
    createdAt: ms(r.created_at)!,
    updatedAt: ms(r.updated_at)!,
    exportedAt: ms(r.exported_at),
  };
}

/** Store a verdict: a new row, or the author's row on this hash replaced. */
export async function upsertWikiQuizVerdict(input: WikiQuizVerdictInput): Promise<WikiQuizVerdict> {
  return rowToVerdict((await upsertRow(input, null)) ?? (await currentRow(input)));
}

export type WikiQuizVerdictSave = { saved: WikiQuizVerdict } | { stale: WikiQuizVerdict | null };

/**
 * A save with an optimistic-concurrency precondition (fix round 1 batch 2): the
 * author's row on this hash is replaced only while its revision is still
 * `expectedRevision`; 0 expects no row. A row missing despite a revision > 0
 * (the retention sweep took it) is inserted. A row at that revision that
 * already holds this verdict, pick and comment is returned as saved, unwritten
 * (no revision bump, `exported_at` kept), or with only its author fields
 * refreshed when they changed (V1a: D8 and the objection check read `fag`
 * membership from the stored NAV ident). Otherwise nothing is written and
 * the stored row comes back as `stale`, so a tab loaded before another tab's
 * save cannot silently replace it.
 */
export async function saveWikiQuizVerdictAt(input: WikiQuizVerdictInput, expectedRevision: number): Promise<WikiQuizVerdictSave> {
  const row = await upsertRow(input, expectedRevision);
  if (row) return { saved: rowToVerdict(row) };
  const cur = await currentRow(input);
  if (cur && cur.revision === expectedRevision) return { saved: rowToVerdict(cur) };
  return { stale: cur ? rowToVerdict(cur) : null };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function currentRow(input: WikiQuizVerdictInput): Promise<any> {
  const sql = getDb();
  const [cur] = await sql`
    SELECT * FROM wiki_quiz_verdicts
    WHERE wiki = ${input.wiki} AND bank_file = ${input.bankFile} AND question_id = ${input.questionId}
      AND question_hash = ${input.questionHash} AND author_key = ${authorKeyOf(input.author)}
  `;
  return cur;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function upsertRow(input: WikiQuizVerdictInput, expectedRevision: number | null): Promise<any> {
  const sql = getDb();
  const a = input.author;
  // The stored verdict, pick or comment differs from the one being saved.
  const contentChanged = sql`(wiki_quiz_verdicts.verdict, wiki_quiz_verdicts.picked_option, wiki_quiz_verdicts.comment)
      IS DISTINCT FROM (EXCLUDED.verdict, EXCLUDED.picked_option, EXCLUDED.comment)`;
  const [row] = await sql`
    INSERT INTO wiki_quiz_verdicts (
      wiki, bank_file, question_id, question_hash, verdict, picked_option, comment,
      author_key, author_user_id, author_oid, author_nav_ident, author_name
    ) VALUES (
      ${input.wiki}, ${input.bankFile}, ${input.questionId}, ${input.questionHash}, ${input.verdict},
      ${input.pickedOption}, ${input.comment}, ${authorKeyOf(a)}, ${a.userId}, ${a.oid}, ${a.navIdent}, ${a.name}
    )
    ON CONFLICT ON CONSTRAINT wiki_quiz_verdicts_author_question_key DO UPDATE SET
      verdict = EXCLUDED.verdict,
      picked_option = EXCLUDED.picked_option,
      comment = EXCLUDED.comment,
      author_oid = EXCLUDED.author_oid,
      author_nav_ident = EXCLUDED.author_nav_ident,
      author_name = EXCLUDED.author_name,
      -- Only a changed verdict, pick or comment is a new revision; an author
      -- refresh alone keeps revision, updated_at and the export (V1a).
      revision = CASE WHEN ${contentChanged} THEN wiki_quiz_verdicts.revision + 1 ELSE wiki_quiz_verdicts.revision END,
      updated_at = CASE WHEN ${contentChanged} THEN now() ELSE wiki_quiz_verdicts.updated_at END,
      exported_at = CASE WHEN ${contentChanged} THEN NULL ELSE wiki_quiz_verdicts.exported_at END
    -- An identical re-save, author identity included, writes nothing (V1).
    WHERE (${contentChanged} OR (wiki_quiz_verdicts.author_oid, wiki_quiz_verdicts.author_nav_ident, wiki_quiz_verdicts.author_name)
      IS DISTINCT FROM (EXCLUDED.author_oid, EXCLUDED.author_nav_ident, EXCLUDED.author_name))
    ${expectedRevision === null ? sql`` : sql`AND wiki_quiz_verdicts.revision = ${expectedRevision}`}
    RETURNING *
  `;
  return row;
}

/** Every row of a wiki, oldest first. `unexportedOnly` is the export's set. */
export async function listWikiQuizVerdicts(wiki: string, opts: { unexportedOnly?: boolean } = {}): Promise<WikiQuizVerdict[]> {
  const sql = getDb();
  const rows = opts.unexportedOnly
    ? await sql`SELECT * FROM wiki_quiz_verdicts WHERE wiki = ${wiki} AND exported_at IS NULL ORDER BY bank_file, question_id, created_at, id`
    : await sql`SELECT * FROM wiki_quiz_verdicts WHERE wiki = ${wiki} ORDER BY bank_file, question_id, created_at, id`;
  return rows.map(rowToVerdict);
}

/** The objection rows (`feil`/`bred`) of a wiki, exported or not: the GET's
 *  stored-objection check reads these and decides membership itself. */
export async function listWikiQuizObjections(wiki: string): Promise<WikiQuizVerdict[]> {
  const sql = getDb();
  const rows = await sql`SELECT * FROM wiki_quiz_verdicts WHERE wiki = ${wiki} AND verdict IN ('feil', 'bred')`;
  return rows.map(rowToVerdict);
}

/** One author's rows on a wiki: Kontroll shows what they saved. */
export async function listWikiQuizVerdictsByAuthor(wiki: string, author: WikiAnswerAuthor): Promise<WikiQuizVerdict[]> {
  const sql = getDb();
  const rows = await sql`SELECT * FROM wiki_quiz_verdicts WHERE wiki = ${wiki} AND author_key = ${authorKeyOf(author)}`;
  return rows.map(rowToVerdict);
}

/** The export confirm: sets `exported_at` on each listed `(id, revision)` of
 *  this wiki whose revision is still that one. A row re-saved since keeps
 *  `exported_at` null and goes into the next export. Returns how many it marked. */
export async function markWikiQuizVerdictsExported(wiki: string, rows: readonly [string, number][]): Promise<number> {
  if (rows.length === 0) return 0;
  const sql = getDb();
  const ids = rows.map(([id]) => id.toLowerCase());
  const revisions = rows.map(([, r]) => r);
  const res = await sql`
    UPDATE wiki_quiz_verdicts v SET exported_at = now()
    FROM unnest(${ids}::uuid[], ${revisions}::int[]) AS pick(id, revision)
    WHERE v.wiki = ${wiki} AND v.id = pick.id AND v.revision = pick.revision AND v.exported_at IS NULL
  `;
  return res.count;
}

export interface WikiQuizVerdictRetentionCounts {
  exported: number;
  unexported: number;
}

const DAY_MS = 86_400_000;

/**
 * The retention sweep's quiz half: the answer retention's two windows (D6).
 * Deletes a row exported more than `exportedDays` ago, or never exported and
 * last saved more than `unexportedDays` ago. One statement per rule: a row is
 * one entity, and under READ COMMITTED a re-save that commits while the DELETE
 * waits on its row is re-checked against the WHERE (its `exported_at` is null
 * again and `updated_at` new), so a fresh verdict is never deleted.
 */
export async function sweepWikiQuizVerdictRetention(
  windows: { exportedDays: number | null; unexportedDays: number | null },
  now: number = Date.now(),
  db: Sql = getDb() as unknown as Sql,
): Promise<WikiQuizVerdictRetentionCounts> {
  const counts: WikiQuizVerdictRetentionCounts = { exported: 0, unexported: 0 };
  if (windows.exportedDays != null) {
    const before = new Date(now - windows.exportedDays * DAY_MS);
    counts.exported = (await db`DELETE FROM wiki_quiz_verdicts WHERE exported_at IS NOT NULL AND exported_at < ${before}`).count;
  }
  if (windows.unexportedDays != null) {
    const before = new Date(now - windows.unexportedDays * DAY_MS);
    counts.unexported = (await db`DELETE FROM wiki_quiz_verdicts WHERE exported_at IS NULL AND updated_at < ${before}`).count;
  }
  return counts;
}
