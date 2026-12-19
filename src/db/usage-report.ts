/**
 * The numbers behind `/usage`. Every function says how far back its rows reach
 * (`from`), because a missing row can mean "nothing happened" or "deleted since"
 * and the page must not show the second as a zero. No user id or name leaves
 * this module: how many people is a count, and a thumbs-down carries none.
 */
import { getDb } from "./client.ts";
import { withStatementTimeout } from "./statement-timeout.ts";
import { PROACTIVE_SOURCE_PREFIXES, WIKI_THREAD_SOURCE } from "./messages.ts";

/** Weeks start on Monday and days at midnight in this zone. */
export const USAGE_TIME_ZONE = "Europe/Oslo";
const BOUND = { statementTimeoutMs: 10_000 };

export interface UsageBucket {
  /** First local day, `YYYY-MM-DD`. */
  day: string;
  startsAt: number;
  endsAt: number;
}
export interface ActiveUsersReport {
  /** The oldest message kept, or null with none. */
  from: number | null;
  weeks: (UsageBucket & { users: number })[];
}
export interface TurnsReport {
  /** The oldest message kept; turns before it are unknown. */
  from: number | null;
  /** The oldest activity row. Error rows have no retention, so this is often older. */
  failedFrom: number | null;
  days: (UsageBucket & { turns: number; failed: number })[];
}

const ms = (v: unknown): number | null => (v == null ? null : new Date(v as string).getTime());
const bucket = (r: Record<string, unknown>): UsageBucket => ({
  day: r.day as string,
  startsAt: ms(r.starts_at)!,
  endsAt: ms(r.ends_at)!,
});

/** Distinct users who wrote at least one message, per week, oldest first. A wiki
 *  Discuss question counts; what a bot or a peer agent wrote does not. */
export async function getActiveUsersPerWeek(nowMs: number, weeks = 8): Promise<ActiveUsersReport> {
  return withStatementTimeout(BOUND, async (sql) => {
    const rows = await sql`
      WITH weeks AS (
        SELECT w, w AT TIME ZONE ${USAGE_TIME_ZONE} AS starts_at, (w + interval '7 days') AT TIME ZONE ${USAGE_TIME_ZONE} AS ends_at
        FROM (SELECT date_trunc('week', ${new Date(nowMs)}::timestamptz AT TIME ZONE ${USAGE_TIME_ZONE}) AS this_week) t,
             generate_series(this_week - ${weeks - 1}::int * interval '7 days', this_week, interval '7 days') AS w
      ), used AS (
        SELECT date_trunc('week', created_at AT TIME ZONE ${USAGE_TIME_ZONE}) AS w, count(DISTINCT user_id)::int AS users
        FROM messages
        WHERE role = 'user' AND (source IS NULL OR source = ${WIKI_THREAD_SOURCE})
          AND created_at >= (SELECT min(starts_at) FROM weeks)
        GROUP BY 1
      )
      SELECT to_char(w, 'YYYY-MM-DD') AS day, starts_at, ends_at, coalesce(users, 0) AS users
      FROM weeks LEFT JOIN used USING (w) ORDER BY w`;
    const [first] = await sql`SELECT min(created_at) AS at FROM messages`;
    return { from: ms(first!.at), weeks: rows.map((r) => ({ ...bucket(r), users: Number(r.users) })) };
  });
}

/** Chat questions and failed turns per day, oldest first. Wiki Discuss turns are
 *  in neither: their failures are not in `activity_log`. A failed turn is the row
 *  `handleProcessError` writes: a watcher's has metadata, a voice note that never
 *  became a question starts with `[Voice]`, a connection error has no user. */
export async function getTurnsPerDay(nowMs: number, days = 14): Promise<TurnsReport> {
  return withStatementTimeout(BOUND, async (sql) => {
    const rows = await sql`
      WITH days AS (
        SELECT d, d AT TIME ZONE ${USAGE_TIME_ZONE} AS starts_at, (d + interval '1 day') AT TIME ZONE ${USAGE_TIME_ZONE} AS ends_at
        FROM (SELECT date_trunc('day', ${new Date(nowMs)}::timestamptz AT TIME ZONE ${USAGE_TIME_ZONE}) AS today) t,
             generate_series(today - ${days - 1}::int * interval '1 day', today, interval '1 day') AS d
      ), asked AS (
        SELECT date_trunc('day', created_at AT TIME ZONE ${USAGE_TIME_ZONE}) AS d, count(*)::int AS turns
        FROM messages
        WHERE role = 'user' AND source IS NULL AND created_at >= (SELECT min(starts_at) FROM days)
        GROUP BY 1
      ), failures AS (
        SELECT date_trunc('day', created_at AT TIME ZONE ${USAGE_TIME_ZONE}) AS d, count(*)::int AS failed
        FROM activity_log
        WHERE type = 'error' AND user_id IS NOT NULL AND username IS NOT NULL AND metadata IS NULL
          AND text NOT LIKE '[Voice]%' AND created_at >= (SELECT min(starts_at) FROM days)
        GROUP BY 1
      )
      SELECT to_char(d, 'YYYY-MM-DD') AS day, starts_at, ends_at, coalesce(turns, 0) AS turns, coalesce(failed, 0) AS failed
      FROM days LEFT JOIN asked USING (d) LEFT JOIN failures USING (d) ORDER BY d`;
    const [first] = await sql`
      SELECT (SELECT min(created_at) FROM messages) AS at, (SELECT min(created_at) FROM activity_log) AS failed_at`;
    return {
      from: ms(first!.at),
      failedFrom: ms(first!.failed_at),
      days: rows.map((r) => ({ ...bucket(r), turns: Number(r.turns), failed: Number(r.failed) })),
    };
  });
}

export interface ThumbsDownAnswer {
  messageId: string;
  botName: string;
  votedAt: number;
  /** The start of the text, for a first line; null when there is no question to show. */
  question: string | null;
  answer: string;
  /** The bot wrote first (a watcher, task or goal message). */
  proactive: boolean;
  hasThread: boolean;
}
export interface ThumbsDownReport {
  /** Answers with a thumbs-down, the ones past the limit included. */
  total: number;
  answers: ThumbsDownAnswer[];
}

const isProactive = (source: unknown): boolean =>
  typeof source === "string" && PROACTIVE_SOURCE_PREFIXES.some((p) => source.startsWith(p));

/** Answers with a thumbs-down, the newest vote first, one row per answer. The
 *  question is the newest one before the answer in its thread. A vote goes with
 *  its message, so a deleted thread or a swept message leaves the list. */
export async function getThumbsDownAnswers(limit = 50): Promise<ThumbsDownReport> {
  return withStatementTimeout(BOUND, async (sql) => {
    const rows = await sql`
      WITH votes AS (
        SELECT message_id, max(updated_at) AS voted_at, count(*) OVER () AS total
        FROM message_feedback WHERE value = -1
        GROUP BY message_id ORDER BY voted_at DESC, message_id LIMIT ${limit}
      )
      SELECT m.id, m.bot_name, m.source, m.thread_id IS NOT NULL AS has_thread, v.voted_at, v.total,
             left(m.content, 2000) AS answer, q.question
      FROM votes v
      JOIN messages m ON m.id = v.message_id
      LEFT JOIN LATERAL (
        SELECT left(p.content, 2000) AS question
        FROM messages p
        WHERE p.thread_id = m.thread_id AND p.created_at <= m.created_at AND p.role IN ('user', 'peer')
        ORDER BY p.created_at DESC LIMIT 1
      ) q ON true
      ORDER BY v.voted_at DESC, m.id`;
    return {
      total: Number(rows[0]?.total ?? 0),
      answers: rows.map((r) => {
        const proactive = isProactive(r.source);
        return {
          messageId: r.id as string,
          botName: r.bot_name as string,
          votedAt: ms(r.voted_at)!,
          question: proactive ? null : ((r.question as string | null) ?? null),
          answer: r.answer as string,
          proactive,
          hasThread: r.has_thread as boolean,
        };
      }),
    };
  });
}

export interface AnswerThread {
  threadId: string;
  botName: string;
  messages: { id: string; role: string; content: string; createdAt: number }[];
  /** The thread has messages before or after the ones returned. */
  earlier: boolean;
  later: boolean;
}

/** The thread of an answer with a thumbs-down: what came before it, and the first
 *  replies after it. Null for any other message, so this opens no other thread. */
export async function getThumbsDownThread(messageId: string, before = 40, after = 10): Promise<AnswerThread | null> {
  const sql = getDb();
  const [answer] = await sql`
    SELECT thread_id, bot_name FROM messages m
    WHERE id = ${messageId} AND thread_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM message_feedback f WHERE f.message_id = m.id AND f.value = -1)`;
  if (!answer) return null;
  // Compared in SQL: a timestamp read into a Date loses its microseconds.
  const older = await sql`
    SELECT id, role, content, created_at FROM messages
    WHERE thread_id = ${answer.thread_id} AND id <> ${messageId}
      AND created_at <= (SELECT created_at FROM messages WHERE id = ${messageId})
    ORDER BY created_at DESC, (role = 'user') ASC, id DESC LIMIT ${before + 1}`;
  const newer = await sql`
    SELECT id, role, content, created_at FROM messages
    WHERE thread_id = ${answer.thread_id}
      AND created_at > (SELECT created_at FROM messages WHERE id = ${messageId})
    ORDER BY created_at, id LIMIT ${after + 1}`;
  const own = await sql`SELECT id, role, content, created_at FROM messages WHERE id = ${messageId}`;
  return {
    threadId: answer.thread_id as string,
    botName: answer.bot_name as string,
    messages: [...older.slice(0, before).reverse(), ...own, ...newer.slice(0, after)].map((r) => ({
      id: r.id as string,
      role: r.role as string,
      content: r.content as string,
      createdAt: ms(r.created_at)!,
    })),
    earlier: older.length > before,
    later: newer.length > after,
  };
}

export interface ToolOutcome {
  tool: string;
  calls: number;
  failed: number;
  empty: number;
  /** Calls whose result was not stored, so neither of the two is known. */
  unknown: number;
}
export interface ToolOutcomesReport {
  /** The oldest span in the window, or null when no trace is kept. */
  from: number | null;
  /** Tools called in the window, the ones past the limit included. */
  total: number;
  tools: ToolOutcome[];
}

/** Tool calls per tool from the stored trace spans, most failed or empty first.
 *  The result text is all there is to judge by. Three connectors store a failed
 *  call as `{"error":…}`; a tool that reports its failure in plain text reads as
 *  answered. The empty answers known are huginn's, `research_knowledge`'s and the
 *  fag wiki search's. One `jsonb_to_record` per span: an operator per field
 *  unpacks the stored output each time (5.4 s against 0.5 s on 12,000 calls). */
export async function getToolOutcomes(nowMs: number, days = 7, limit = 50): Promise<ToolOutcomesReport> {
  const since = new Date(nowMs - days * 86_400_000);
  return withStatementTimeout(BOUND, async (sql) => {
    const rows = await sql`
      WITH calls AS MATERIALIZED (
        SELECT name, a.unterminated, length(a.output) AS size, left(a.output, 500) AS head, right(a.output, 500) AS tail
        FROM traces, LATERAL jsonb_to_record(attributes) AS a("toolName" text, unterminated boolean, output text)
        WHERE created_at >= ${since} AND parent_id IS NOT NULL AND a."toolName" IS NOT NULL
      ), judged AS (
        SELECT name, CASE
          WHEN unterminated OR head ~ '^\\s*(\\{"error"|<tool_use_error>|research_knowledge failed:)'
            OR tail LIKE '%**Knowledge search is UNAVAILABLE%' THEN 'failed'
          WHEN size IS NULL THEN 'unknown'
          WHEN size < 20 AND regexp_replace(head, '\\s', '', 'g') IN ('', '[]', '{}', 'null', '""', '{"content":[]}')
            OR head ~ '(^|\\n)\\s*(No results found|Ingen treff) for ' OR tail ~ '\\n(No results across \\d|\\*\\*No results, )' THEN 'empty'
          END AS outcome
        FROM calls
      )
      SELECT name, count(*)::int AS calls, count(*) FILTER (WHERE outcome = 'failed')::int AS failed,
             count(*) FILTER (WHERE outcome = 'empty')::int AS empty, count(*) FILTER (WHERE outcome = 'unknown')::int AS unknown,
             count(*) OVER ()::int AS total
      FROM judged GROUP BY name
      ORDER BY count(*) FILTER (WHERE outcome IN ('failed', 'empty')) DESC, count(*) DESC, name
      LIMIT ${limit}`;
    const [first] = await sql`SELECT min(created_at) AS at FROM traces WHERE created_at >= ${since}`;
    return {
      from: ms(first!.at),
      total: Number(rows[0]?.total ?? 0),
      tools: rows.map((r) => ({
        tool: r.name as string,
        calls: Number(r.calls),
        failed: Number(r.failed),
        empty: Number(r.empty),
        unknown: Number(r.unknown),
      })),
    };
  });
}
