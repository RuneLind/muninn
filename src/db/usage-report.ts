/**
 * The numbers behind `/usage`. Every function says how far back its rows reach
 * (`from`), because a missing row can mean "nothing happened" or "deleted since"
 * and the page must not show the second as a zero. The report holds no user or
 * message id, no name and no text of a conversation, and `from` is a day: the
 * oldest row is one person's message. {@link getRatedConversation} is the
 * conversation itself, for its own audited page.
 */
import type { Sql } from "postgres";
import { withStatementTimeout } from "./statement-timeout.ts";
import { FAILURE_SOURCE_PREFIX, PROACTIVE_SOURCE_PREFIXES, WIKI_THREAD_SOURCE } from "./messages.ts";

/** Weeks start on Monday and days at midnight in this zone. */
export const USAGE_TIME_ZONE = "Europe/Oslo";
/** The first whole day on which a failed turn can have left its message (#1019). */
export const FAILED_TURNS_SINCE = "2026-12-20";
/** Messages on one page of a conversation. */
export const CONVERSATION_PAGE_SIZE = 200;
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
  /** The same, but never before {@link FAILED_TURNS_SINCE}. */
  failedFrom: string | null;
  days: (UsageBucket & { turns: number; failed: number })[];
}

const ms = (v: unknown): number => new Date(v as string).getTime();
const bucket = (r: Record<string, unknown>): UsageBucket => ({
  day: r.day as string,
  startsAt: ms(r.starts_at),
  endsAt: ms(r.ends_at),
});

async function oldestMessageDay(sql: Sql): Promise<string | null> {
  const [first] = await sql`SELECT to_char(min(created_at) AT TIME ZONE ${USAGE_TIME_ZONE}, 'YYYY-MM-DD') AS day FROM messages`;
  return first!.day as string | null;
}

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
    return { from: await oldestMessageDay(sql), weeks: rows.map((r) => ({ ...bucket(r), users: Number(r.users) })) };
  });
}

/** Chat questions and failed turns per day, oldest first. A failed turn is the
 *  failure row it stored (`handleProcessError`), not its `activity_log` error: that
 *  one is also written when an answer was stored and only its delivery threw. A
 *  peer agent's failed turn is left out, as its question is. Wiki Discuss is in
 *  neither: it writes no failure row. */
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
        SELECT date_trunc('day', f.created_at AT TIME ZONE ${USAGE_TIME_ZONE}) AS d, count(*)::int AS failed
        FROM messages f
        WHERE f.role = 'assistant' AND f.source LIKE ${FAILURE_SOURCE_PREFIX + "%"}
          AND f.created_at >= (SELECT min(starts_at) FROM days)
          AND coalesce((
            SELECT p.role FROM messages p
            WHERE p.thread_id = f.thread_id AND p.role IN ('user', 'peer') AND p.created_at <= f.created_at
            ORDER BY p.created_at DESC LIMIT 1
          ), 'user') = 'user'
        GROUP BY 1
      )
      SELECT to_char(d, 'YYYY-MM-DD') AS day, starts_at, ends_at, coalesce(turns, 0) AS turns, coalesce(failed, 0) AS failed
      FROM days LEFT JOIN asked USING (d) LEFT JOIN failures USING (d) ORDER BY d`;
    const from = await oldestMessageDay(sql);
    return {
      from,
      failedFrom: from !== null && from < FAILED_TURNS_SINCE ? FAILED_TURNS_SINCE : from,
      days: rows.map((r) => ({ ...bucket(r), turns: Number(r.turns), failed: Number(r.failed) })),
    };
  });
}

export interface ThumbsDownAnswer {
  botName: string;
  /** The local day, `YYYY-MM-DD`: the exact time would point at one row in the logs. */
  votedOn: string;
  /** Null for an answer outside any conversation thread. */
  threadId: string | null;
  /** The answer's place in its conversation, from 1. */
  position: number;
}
export interface ThumbsDownReport {
  /** Answers with a thumbs-down, the ones past the limit included. */
  total: number;
  answers: ThumbsDownAnswer[];
}

/** `m` is an answer its own asker gave a thumbs-down with the vote `f`. A failed turn's message is no answer. */
const votedDown = (sql: Sql) => sql`
  f.message_id = m.id AND f.value = -1 AND f.user_id = m.user_id AND m.role = 'assistant'
  AND (m.source IS NULL OR m.source NOT LIKE ${FAILURE_SOURCE_PREFIX + "%"})`;

/** Answers with a thumbs-down, the newest vote first, one row per answer. A vote
 *  goes with its message, so a deleted thread or a swept message leaves the list. */
export async function getThumbsDownAnswers(limit = 50): Promise<ThumbsDownReport> {
  return withStatementTimeout(BOUND, async (sql) => {
    const rows = await sql`
      WITH votes AS (
        SELECT f.message_id, max(f.updated_at) AS voted_at, count(*) OVER () AS total
        FROM message_feedback f JOIN messages m ON ${votedDown(sql)}
        GROUP BY f.message_id ORDER BY voted_at DESC, f.message_id LIMIT ${limit}
      )
      SELECT m.bot_name, m.thread_id, v.total, to_char(v.voted_at AT TIME ZONE ${USAGE_TIME_ZONE}, 'YYYY-MM-DD') AS voted_on,
             (SELECT count(*) FROM messages p WHERE p.thread_id = m.thread_id
                AND (p.created_at, p.role <> 'user', p.id) <= (m.created_at, m.role <> 'user', m.id)) AS position
      FROM votes v JOIN messages m ON m.id = v.message_id
      ORDER BY v.voted_at DESC, m.id`;
    return {
      total: Number(rows[0]?.total ?? 0),
      answers: rows.map((r) => ({
        botName: r.bot_name as string,
        votedOn: r.voted_on as string,
        threadId: r.thread_id as string | null,
        position: Number(r.position),
      })),
    };
  });
}

export type ConversationSender = "user" | "bot" | "peer" | "failure" | "proactive";
export interface ConversationMessage {
  /** Its place in the conversation, from 1. */
  position: number;
  sender: ConversationSender;
  content: string;
  createdAt: number;
  thumbsDown: boolean;
}
export interface RatedConversation {
  botName: string;
  messages: ConversationMessage[];
  page: number;
  pages: number;
}

function senderOf(role: string, source: string | null): ConversationSender {
  if (role !== "assistant") return role === "peer" ? "peer" : "user";
  if (source?.startsWith(FAILURE_SOURCE_PREFIX)) return "failure";
  return PROACTIVE_SOURCE_PREFIXES.some((p) => source?.startsWith(p)) ? "proactive" : "bot";
}

/** One page of a conversation that holds an answer with a thumbs-down, oldest
 *  first. Null for every other thread, so this opens none but the ones linked. */
export async function getRatedConversation(threadId: string, page = 1): Promise<RatedConversation | null> {
  return withStatementTimeout(BOUND, async (sql) => {
    const [thread] = await sql`
      SELECT bot_name, (SELECT count(*) FROM messages WHERE thread_id = ${threadId}) AS total FROM threads
      WHERE id = ${threadId} AND EXISTS (SELECT 1 FROM messages m JOIN message_feedback f ON ${votedDown(sql)} WHERE m.thread_id = ${threadId})`;
    if (!thread) return null;
    const pages = Math.max(1, Math.ceil(Number(thread.total) / CONVERSATION_PAGE_SIZE));
    const shown = Math.min(Math.max(1, page), pages);
    const before = (shown - 1) * CONVERSATION_PAGE_SIZE;
    const rows = await sql`
      SELECT m.role, m.source, m.content, m.created_at, EXISTS (SELECT 1 FROM message_feedback f WHERE ${votedDown(sql)}) AS thumbs_down
      FROM messages m WHERE m.thread_id = ${threadId}
      ORDER BY m.created_at, m.role <> 'user', m.id LIMIT ${CONVERSATION_PAGE_SIZE} OFFSET ${before}`;
    return {
      botName: thread.bot_name as string,
      page: shown,
      pages,
      messages: rows.map((r, i) => ({
        position: before + i + 1,
        sender: senderOf(r.role as string, r.source as string | null),
        content: r.content as string,
        createdAt: ms(r.created_at),
        thumbsDown: r.thumbs_down as boolean,
      })),
    };
  });
}

export interface ToolOutcome {
  /** Null for a call made for no bot. */
  botName: string | null;
  /** Null for a name no tool has: the model wrote it, so it can hold any text. */
  tool: string | null;
  calls: number;
  failed: number;
  empty: number;
  /** Calls whose result was not stored, so neither of the two is known. */
  unknown: number;
}
export interface ToolOutcomesReport {
  /** The day of the oldest tool call in the window, or null with none. */
  from: string | null;
  /** Pairs of bot and tool in the window, the ones past the limit included. */
  total: number;
  tools: ToolOutcome[];
}

/** The first words of an answer that says there is nothing: huginn's search, the
 *  fag wiki search (whose "Ingen treff for hele teksten" goes on to list pages),
 *  wiki_grep, wiki_history and list_peers. */
const NOTHING_FOUND = `(^|\\n)\\s*(No results found for |Ingen treff for (?!hele teksten))|^\\s*(No tracked file in "|No commit in "|No peers found \\()`;

/** Tool calls per bot and tool from the stored trace spans, most failed or empty
 *  first. The result text is all there is to judge by. Three connectors store a
 *  failed call as `{"error":…}`; a tool that reports its failure in plain text
 *  reads as answered. One `jsonb_to_record` per span: an operator per field
 *  unpacks the stored output each time (5.4 s against 0.5 s on 12,000 calls). */
export async function getToolOutcomes(nowMs: number, days = 7, limit = 50): Promise<ToolOutcomesReport> {
  const since = new Date(nowMs - days * 86_400_000);
  return withStatementTimeout(BOUND, async (sql) => {
    const rows = await sql`
      WITH calls AS MATERIALIZED (
        SELECT bot_name, name, created_at, a.unterminated, length(a.output) AS size, left(a.output, 500) AS head, right(a.output, 500) AS tail
        FROM traces, LATERAL jsonb_to_record(attributes) AS a("toolName" text, unterminated boolean, output text)
        WHERE created_at >= ${since} AND parent_id IS NOT NULL AND a."toolName" IS NOT NULL
      ), judged AS (
        SELECT bot_name, CASE WHEN head ~ '^\\s*(\\{"error":\\s*")?(<tool_use_error>)?(Error: )?(Unknown tool: |No such tool)' THEN NULL ELSE name END AS tool,
          CASE
          WHEN unterminated OR head ~ '^\\s*(\\{\\s*"error"\\s*:(?!\\s*(null|false)\\M)|<tool_use_error>|research_knowledge failed:)'
            OR tail LIKE '%**Knowledge search is UNAVAILABLE%' THEN 'failed'
          WHEN size IS NULL THEN 'unknown'
          WHEN size < 60 AND regexp_replace(head, '\\s', '', 'g') ~ '^(|\\[\\]|\\{\\}|null|""|\\{"\\w+":\\[\\]\\})$'
            OR head ~ ${NOTHING_FOUND} OR tail ~ '\\n(No results across \\d|\\*\\*No results, )' THEN 'empty'
          END AS outcome
        FROM calls
      )
      SELECT bot_name, tool, count(*)::int AS calls, count(*) FILTER (WHERE outcome = 'failed')::int AS failed,
             count(*) FILTER (WHERE outcome = 'empty')::int AS empty, count(*) FILTER (WHERE outcome = 'unknown')::int AS unknown,
             count(*) OVER ()::int AS total,
             (SELECT to_char(min(created_at) AT TIME ZONE ${USAGE_TIME_ZONE}, 'YYYY-MM-DD') FROM calls) AS oldest
      FROM judged GROUP BY bot_name, tool
      ORDER BY count(*) FILTER (WHERE outcome IN ('failed', 'empty')) DESC, count(*) DESC, tool, bot_name
      LIMIT ${limit}`;
    return {
      from: (rows[0]?.oldest as string | undefined) ?? null,
      total: Number(rows[0]?.total ?? 0),
      tools: rows.map((r) => ({
        botName: r.bot_name as string | null,
        tool: r.tool as string | null,
        calls: Number(r.calls),
        failed: Number(r.failed),
        empty: Number(r.empty),
        unknown: Number(r.unknown),
      })),
    };
  });
}
