/**
 * The check of a chat answer against the wiki (`answer_source_checks`,
 * migration 102), one row per answer. What the marks mean:
 * `src/answer-sources/check.ts`.
 */
import { getDb } from "./client.ts";

export type StoredCheckState = "done" | "failed" | "left_out";

/** A claim as `checkAnswerSources` gives it. */
export interface StoredSourceClaim {
  n: number;
  text: string;
  mark: string;
  place?: {
    wiki: string;
    relPath: string;
    title: string;
    heading: string;
    sentence: string;
    row?: unknown;
    missing: string[];
    around: { sentence?: string };
  };
  /** Absent on a row from before it was stored. */
  unread?: boolean;
}

export interface SourceCheckToStore {
  messageId: string;
  questionId: string | null;
  /** The question before this one, when the check was given it. */
  earlierId: string | null;
  state: StoredCheckState;
  reason: string | null;
  claims: readonly StoredSourceClaim[] | null;
  model: string;
  ms: number;
  claimsVersion: number;
}

/** Postgres refuses a NUL and half a character pair in `jsonb`; a page can hold both. */
function storable(claims: readonly StoredSourceClaim[]): unknown {
  return JSON.parse(JSON.stringify(claims, (_key, value: unknown) => (typeof value === "string" ? value.replaceAll("\0", "").toWellFormed() : value)));
}

/** False when the answer was deleted while it was checked. */
export async function insertAnswerSourceCheck(check: SourceCheckToStore): Promise<boolean> {
  const sql = getDb();
  const ids = [check.messageId, check.questionId, check.earlierId].filter((id) => id !== null);
  // The messages are locked in the order of `src/db/CLAUDE.md`, or a thread
  // delete could deadlock with the three foreign keys.
  const rows = await sql`
    WITH named AS MATERIALIZED (
      SELECT id FROM messages WHERE id = ANY(${ids}::uuid[]) ORDER BY created_at, id FOR KEY SHARE
    )
    INSERT INTO answer_source_checks (message_id, question_id, earlier_id, had_earlier, state, reason, claims, model, ms, claims_version)
    SELECT id,
      (SELECT id FROM named WHERE id = ${check.questionId}::uuid),
      (SELECT id FROM named WHERE id = ${check.earlierId}::uuid),
      ${check.earlierId !== null},
      ${check.state}, ${check.reason}, ${check.claims ? sql.json(storable(check.claims) as never) : null},
      ${check.model}, ${check.ms}, ${check.claimsVersion}
    FROM named WHERE id = ${check.messageId}::uuid
    RETURNING message_id
  `;
  return rows.length === 1;
}

export interface StoredMarks {
  state: StoredCheckState;
  reason: string | null;
  claims: Pick<StoredSourceClaim, "text" | "mark" | "place">[];
}

/** The checks of these answers by message id, only of messages that `userId` owns. */
export async function getAnswerSourceMarks(userId: string, messageIds: readonly string[]): Promise<Map<string, StoredMarks>> {
  if (messageIds.length === 0) return new Map();
  const rows = await getDb()`
    SELECT c.message_id, c.state, c.reason, COALESCE(c.claims, '[]'::jsonb) AS claims
    FROM answer_source_checks c JOIN messages m ON m.id = c.message_id
    WHERE c.message_id = ANY(${messageIds as string[]}::uuid[]) AND m.user_id = ${userId}
  `;
  return new Map(rows.map((r) => [r.message_id as string, { state: r.state, reason: r.reason, claims: r.claims } as StoredMarks]));
}

export interface RedMark {
  messageId: string;
  createdAt: number; // epoch ms
  botName: string;
  n: number;
  claim: string;
  title: string;
  heading: string;
  /** As its reader sees it, without the markdown. */
  sentence: string;
}

export interface SourceCheckReport {
  /** Rows by state and reason. */
  outcomes: { state: StoredCheckState; reason: string | null; count: number }[];
  /** Answers with more claims than a check reads. */
  longAnswers: number;
  /** Over the checks that asked a model; null when none did. One whose turn never came, or came too late, has 0 ms. */
  medianMs: number | null;
  slowestMs: number | null;
  marks: Record<string, number>;
  /** The full and half marks by what came of call 2: `without` of the `known` got no
   *  usable reading. `unknown`: from a row that does not say. */
  secondReading: { without: number; known: number; unknown: number };
  answersWithRed: number;
  /** All red marks of the period; `reds` holds the newest of them. */
  redCount: number;
  reds: RedMark[];
}

export const RED_MARKS_LISTED = 300;

/** The checks of every user in the last `days`. Admin only. */
export async function getSourceCheckReport(days: number, maxClaims: number): Promise<SourceCheckReport> {
  const sql = getDb();
  const since = sql`c.created_at > now() - make_interval(days => ${days})`;
  const [outcomes, [totals], marks, reds] = await Promise.all([
    sql`SELECT state, reason, count(*)::int AS count FROM answer_source_checks c WHERE ${since} GROUP BY 1, 2 ORDER BY 3 DESC, 1, 2`,
    sql`
      SELECT count(*) FILTER (WHERE jsonb_array_length(claims) > ${maxClaims})::int AS long,
        count(*) FILTER (WHERE claims @> '[{"mark": "red"}]')::int AS with_red,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) FILTER (WHERE state <> 'left_out' AND ms > 0) AS median,
        max(ms) FILTER (WHERE state <> 'left_out' AND ms > 0) AS slowest
      FROM answer_source_checks c WHERE ${since}`,
    sql`
      SELECT e->>'mark' AS mark, count(*)::int AS count, count(*) FILTER (WHERE e ? 'unread')::int AS known,
        count(*) FILTER (WHERE e->'unread' = 'true')::int AS without
      FROM answer_source_checks c, jsonb_array_elements(c.claims) e WHERE ${since} GROUP BY 1`,
    sql`
      SELECT c.message_id, c.created_at, m.bot_name, e, count(*) OVER ()::int AS total
      FROM answer_source_checks c JOIN messages m ON m.id = c.message_id, jsonb_array_elements(c.claims) e
      WHERE ${since} AND e->>'mark' = 'red'
      ORDER BY c.created_at DESC, c.message_id, (e->>'n')::int LIMIT ${RED_MARKS_LISTED}`,
  ]);
  const placed = marks.filter((r) => r.mark === "full" || r.mark === "half");
  const sum = (of: "count" | "known" | "without"): number => placed.reduce((n, r) => n + r[of], 0);
  return {
    outcomes: outcomes.map((r) => ({ state: r.state, reason: r.reason, count: r.count })),
    longAnswers: totals!.long,
    medianMs: totals!.median === null ? null : Number(totals!.median),
    slowestMs: totals!.slowest === null ? null : Number(totals!.slowest),
    marks: Object.fromEntries(marks.map((r) => [r.mark, r.count])),
    secondReading: { without: sum("without"), known: sum("known"), unknown: sum("count") - sum("known") },
    answersWithRed: totals!.with_red,
    redCount: reds[0]?.total ?? 0,
    reds: reds.map((r) => {
      const claim = r.e as StoredSourceClaim;
      return {
        messageId: r.message_id,
        createdAt: new Date(r.created_at).getTime(),
        botName: r.bot_name,
        n: claim.n,
        claim: claim.text,
        title: claim.place?.title ?? "",
        heading: claim.place?.heading ?? "",
        sentence: claim.place?.around.sentence ?? claim.place?.sentence ?? "",
      };
    }),
  };
}

/** The texts around one checked answer. `null`: that message was deleted. */
export interface CheckedAnswerTexts {
  question: string | null;
  /** Absent when the answer had no question before it. */
  earlier?: string | null;
  answer: string;
}

export async function getCheckedAnswerTexts(messageId: string): Promise<CheckedAnswerTexts | null> {
  const [row] = await getDb()`
    SELECT a.content AS answer, q.content AS question, e.content AS earlier, c.had_earlier
    FROM answer_source_checks c
      JOIN messages a ON a.id = c.message_id
      LEFT JOIN messages q ON q.id = c.question_id AND q.user_id = a.user_id
      LEFT JOIN messages e ON e.id = c.earlier_id AND e.user_id = a.user_id
    WHERE c.message_id = ${messageId}
  `;
  if (!row) return null;
  return { question: row.question, answer: row.answer, ...(row.had_earlier ? { earlier: row.earlier } : {}) };
}
