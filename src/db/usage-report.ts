/**
 * The numbers behind `/usage`. Every function says how far back its rows reach
 * (`from`), because a missing row can mean "nothing happened" or "deleted since"
 * and the page must not show the second as a zero. No user, thread or message id
 * and no name leaves this module: how many people is a count, a thumbs-down is
 * the question the person typed and the rated answer, and `from` is a day, since
 * the oldest row is one person's message.
 */
import { withStatementTimeout } from "./statement-timeout.ts";
import { PROACTIVE_SOURCE_PREFIXES, WIKI_THREAD_SOURCE, isMarkedPrompt } from "./messages.ts";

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
  /** The local day of the oldest message kept, `YYYY-MM-DD`, or null with none. */
  from: string | null;
  weeks: (UsageBucket & { users: number })[];
}
export interface TurnsReport {
  /** The day of the oldest message kept; turns before it are unknown. */
  from: string | null;
  /** The day of the oldest activity row. Error rows have no retention, so this is often older. */
  failedFrom: string | null;
  days: (UsageBucket & { turns: number; failed: number })[];
}

const ms = (v: unknown): number => new Date(v as string).getTime();
const bucket = (r: Record<string, unknown>): UsageBucket => ({
  day: r.day as string,
  startsAt: ms(r.starts_at),
  endsAt: ms(r.ends_at),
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
    const [first] = await sql`SELECT to_char(min(created_at) AT TIME ZONE ${USAGE_TIME_ZONE}, 'YYYY-MM-DD') AS day FROM messages`;
    return { from: first!.day as string | null, weeks: rows.map((r) => ({ ...bucket(r), users: Number(r.users) })) };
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
      SELECT to_char((SELECT min(created_at) FROM messages) AT TIME ZONE ${USAGE_TIME_ZONE}, 'YYYY-MM-DD') AS day,
             to_char((SELECT min(created_at) FROM activity_log) AT TIME ZONE ${USAGE_TIME_ZONE}, 'YYYY-MM-DD') AS failed_day`;
    return {
      from: first!.day as string | null,
      failedFrom: first!.failed_day as string | null,
      days: rows.map((r) => ({ ...bucket(r), turns: Number(r.turns), failed: Number(r.failed) })),
    };
  });
}

/** Why an answer has no question to show: the bot wrote first, another agent
 *  asked, the product composed the text, or the question is deleted, not certain
 *  or not known to be the person's own words. */
export type NoQuestion = "proactive" | "peer" | "composed" | "unknown";
export interface ThumbsDownAnswer {
  botName: string;
  /** The local day, `YYYY-MM-DD`: the exact time would point at one row in the logs. */
  votedOn: string;
  question: string | null;
  answer: string;
  /** Null when there is a question. */
  noQuestion: NoQuestion | null;
}
export interface ThumbsDownReport {
  /** Answers with a thumbs-down, the ones past the limit included. */
  total: number;
  answers: ThumbsDownAnswer[];
}

const isProactive = (source: unknown): boolean =>
  typeof source === "string" && PROACTIVE_SOURCE_PREFIXES.some((p) => source.startsWith(p));

/** Answers their own asker gave a thumbs-down, the newest vote first, one row per
 *  answer. A vote goes with its message, so a deleted thread or a swept message
 *  leaves the list.
 *
 *  A chat message does not name the question it answers. It is the newest one in
 *  the thread from before the answer's connector started, unless an answer in
 *  between can have taken it: then the question is unknown, never a guess. It is
 *  shown only when its row says the person typed it. A Discuss answer's question
 *  is the bare one on its turn row, without the selected text its message quotes. */
export async function getThumbsDownAnswers(limit = 50): Promise<ThumbsDownReport> {
  return withStatementTimeout(BOUND, async (sql) => {
    const rows = await sql`
      WITH votes AS (
        SELECT f.message_id, max(f.updated_at) AS voted_at, count(*) OVER () AS total
        FROM message_feedback f JOIN messages m ON m.id = f.message_id AND m.user_id = f.user_id AND m.role = 'assistant'
        WHERE f.value = -1
        GROUP BY f.message_id ORDER BY voted_at DESC, f.message_id LIMIT ${limit}
      )
      SELECT m.bot_name, m.source, m.content AS answer, v.total,
             to_char(v.voted_at AT TIME ZONE ${USAGE_TIME_ZONE}, 'YYYY-MM-DD') AS voted_on,
             coalesce(chat.role, discuss.role) AS asked_by, coalesce(chat.content, discuss.question) AS question,
             coalesce(chat.typed, discuss.typed) AS typed,
             EXISTS (
               SELECT 1 FROM messages b
               WHERE b.thread_id = m.thread_id AND b.role = 'assistant' AND b.source IS NULL AND b.id <> m.id
                 AND b.created_at > chat.created_at AND b.created_at <= m.created_at
                 AND b.created_at - coalesce(b.duration_ms, 0) * interval '1 millisecond' >= chat.created_at
             ) AS taken
      FROM votes v
      JOIN messages m ON m.id = v.message_id
      LEFT JOIN LATERAL (
        SELECT p.role, p.content, p.typed, p.created_at FROM messages p
        WHERE m.source IS NULL AND p.thread_id = m.thread_id AND p.user_id = m.user_id
          AND p.role IN ('user', 'peer') AND p.source IS NULL
          AND p.created_at <= m.created_at - coalesce(m.duration_ms, 0) * interval '1 millisecond'
        ORDER BY p.created_at DESC LIMIT 1
      ) chat ON true
      LEFT JOIN LATERAL (
        SELECT q.role, w.question, q.typed FROM wiki_discuss_turns w JOIN messages q ON q.id = w.user_message_id
        WHERE m.source = ${WIKI_THREAD_SOURCE} AND w.thread_id = m.thread_id AND w.assistant_message_id = m.id
        LIMIT 1
      ) discuss ON true
      ORDER BY v.voted_at DESC, m.id`;
    return {
      total: Number(rows[0]?.total ?? 0),
      answers: rows.map((r) => {
        const noQuestion: NoQuestion | null = isProactive(r.source) ? "proactive"
          : r.asked_by === null || r.taken ? "unknown"
          : r.asked_by === "peer" ? "peer"
          : r.typed === false || isMarkedPrompt(r.question as string) ? "composed"
          : r.typed === true || r.source === WIKI_THREAD_SOURCE ? null : "unknown";
        return {
          botName: r.bot_name as string,
          votedOn: r.voted_on as string,
          question: noQuestion === null ? (r.question as string) : null,
          answer: r.answer as string,
          noQuestion,
        };
      }),
    };
  });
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
  /** The day of the oldest span in the window, or null when no trace is kept. */
  from: string | null;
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
    const [first] = await sql`SELECT to_char(min(created_at) AT TIME ZONE ${USAGE_TIME_ZONE}, 'YYYY-MM-DD') AS day FROM traces WHERE created_at >= ${since}`;
    return {
      from: first!.day as string | null,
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
