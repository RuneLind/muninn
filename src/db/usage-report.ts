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
/** The first migration merged after a failed turn began to leave its message (#1019, which
 *  had none): code that recorded it also stores failures. */
const FAILURES_STORED_BY = "101";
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
  /** The day from which a failed turn is known to have left its message; null when nothing says. */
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

/** The first day whose failed turns are known: the oldest message's on an instance made with code
 *  that stores them, else the first whole day after the upgrade; an older failure row is proof too. */
async function failuresKnownFrom(sql: Sql): Promise<string | null> {
  const [r] = await sql`
    WITH first AS (SELECT min(created_at) AS at, min(created_at) FILTER (WHERE role = 'assistant' AND source LIKE ${FAILURE_SOURCE_PREFIX + "%"}) AS failed_at FROM messages)
    SELECT to_char(least(
      (SELECT CASE WHEN m.applied_at <= first.at THEN first.at AT TIME ZONE ${USAGE_TIME_ZONE}
                   ELSE date_trunc('day', m.applied_at AT TIME ZONE ${USAGE_TIME_ZONE}) + interval '1 day' END
       FROM schema_migrations m WHERE m.version = ${FAILURES_STORED_BY} AND first.at IS NOT NULL),
      failed_at AT TIME ZONE ${USAGE_TIME_ZONE}), 'YYYY-MM-DD') AS day
    FROM first`;
  return r!.day as string | null;
}

/** Whether the failed turn `f` answered a person. A turn a peer agent or muninn itself started
 *  stores no question, so its trace has no `db_save_user` span. Without a trace (deleted before
 *  the message, or tracing is off) the thread's rows decide: the newest question under the turn's
 *  own name, a peer's turn being stored under the peer's, has no answer or failure before this one. */
const askedByPerson = (sql: Sql) => sql`CASE
  WHEN EXISTS (SELECT 1 FROM traces s WHERE s.trace_id = f.trace_id AND s.name = 'db_save_user') THEN true
  WHEN EXISTS (SELECT 1 FROM traces s WHERE s.trace_id = f.trace_id AND s.parent_id IS NULL) THEN false
  WHEN f.thread_id IS NULL THEN true
  ELSE coalesce((
    SELECT NOT EXISTS (
      SELECT 1 FROM messages e
      WHERE e.thread_id = f.thread_id AND e.role = 'assistant' AND e.username IS NOT DISTINCT FROM f.username
        AND (e.source IS NULL OR e.source LIKE ${FAILURE_SOURCE_PREFIX + "%"}) AND e.created_at > q.created_at AND e.created_at < f.created_at)
    FROM messages q
    WHERE q.thread_id = f.thread_id AND q.role = 'user' AND q.source IS NULL
      AND q.username IS NOT DISTINCT FROM f.username AND q.created_at <= f.created_at
    ORDER BY q.created_at DESC LIMIT 1), false)
  END`;

/** Whether the bot ran a turn for the message `q`. A `>` message in a peer agent's thread goes to
 *  the peer only (`handlePeerOutbound`) and its row looks like a question's; no answer or failure
 *  under the person's name comes before their next message. A turn still running there is not counted yet. */
const ranTurn = (sql: Sql) => sql`(
  NOT EXISTS (SELECT 1 FROM threads t WHERE t.id = q.thread_id AND starts_with(t.name, 'peer:'))
  OR coalesce((
    SELECT n.role = 'assistant' FROM messages n
    WHERE n.thread_id = q.thread_id AND n.username IS NOT DISTINCT FROM q.username AND n.created_at > q.created_at
      AND n.role IN ('user', 'assistant') AND (n.source IS NULL OR n.source LIKE ${FAILURE_SOURCE_PREFIX + "%"})
    ORDER BY n.created_at LIMIT 1), false))`;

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
 *  one is also written when an answer was stored and only its delivery threw. Only
 *  a person's turn counts ({@link askedByPerson}, {@link ranTurn}). Wiki Discuss is in neither: it
 *  writes no failure row. */
export async function getTurnsPerDay(nowMs: number, days = 14): Promise<TurnsReport> {
  return withStatementTimeout(BOUND, async (sql) => {
    const rows = await sql`
      WITH days AS (
        SELECT d, d AT TIME ZONE ${USAGE_TIME_ZONE} AS starts_at, (d + interval '1 day') AT TIME ZONE ${USAGE_TIME_ZONE} AS ends_at
        FROM (SELECT date_trunc('day', ${new Date(nowMs)}::timestamptz AT TIME ZONE ${USAGE_TIME_ZONE}) AS today) t,
             generate_series(today - ${days - 1}::int * interval '1 day', today, interval '1 day') AS d
      ), asked AS (
        SELECT date_trunc('day', q.created_at AT TIME ZONE ${USAGE_TIME_ZONE}) AS d, count(*)::int AS turns
        FROM messages q
        WHERE q.role = 'user' AND q.source IS NULL AND q.created_at >= (SELECT min(starts_at) FROM days)
          AND ${ranTurn(sql)}
        GROUP BY 1
      ), failures AS (
        SELECT date_trunc('day', f.created_at AT TIME ZONE ${USAGE_TIME_ZONE}) AS d, count(*)::int AS failed
        FROM messages f
        WHERE f.role = 'assistant' AND f.source LIKE ${FAILURE_SOURCE_PREFIX + "%"}
          AND f.created_at >= (SELECT min(starts_at) FROM days)
          AND ${askedByPerson(sql)}
        GROUP BY 1
      )
      SELECT to_char(d, 'YYYY-MM-DD') AS day, starts_at, ends_at, coalesce(turns, 0) AS turns, coalesce(failed, 0) AS failed
      FROM days LEFT JOIN asked USING (d) LEFT JOIN failures USING (d) ORDER BY d`;
    return {
      from: await oldestMessageDay(sql),
      failedFrom: await failuresKnownFrom(sql),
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
  /** Finds the answer again whatever is deleted around it: a hash of its random id, which it does not give away. */
  answer: string;
}
export interface ThumbsDownReport {
  /** Answers with a thumbs-down, the ones past the limit included. */
  total: number;
  answers: ThumbsDownAnswer[];
}

/** `m` is an answer its own asker gave a thumbs-down with the vote `f`, the newest of theirs on it:
 *  Telegram and the web store one each. A failed turn's message is no answer. */
const votedDown = (sql: Sql) => sql`
  f.message_id = m.id AND f.value = -1 AND f.user_id = m.user_id AND m.role = 'assistant'
  AND (m.source IS NULL OR m.source NOT LIKE ${FAILURE_SOURCE_PREFIX + "%"})
  AND NOT EXISTS (SELECT 1 FROM message_feedback l WHERE l.message_id = f.message_id AND l.user_id = f.user_id AND l.updated_at > f.updated_at)`;

/** {@link ThumbsDownAnswer.answer} of the message `m`. */
const answerToken = (sql: Sql) => sql`left(encode(sha256(convert_to('usage-answer:' || m.id, 'UTF8')), 'hex'), 32)`;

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
      SELECT m.bot_name, m.thread_id, v.total, to_char(v.voted_at AT TIME ZONE ${USAGE_TIME_ZONE}, 'YYYY-MM-DD') AS voted_on, ${answerToken(sql)} AS answer
      FROM votes v JOIN messages m ON m.id = v.message_id
      ORDER BY v.voted_at DESC, m.id`;
    return {
      total: Number(rows[0]?.total ?? 0),
      answers: rows.map((r) => ({
        botName: r.bot_name as string,
        votedOn: r.voted_on as string,
        threadId: r.thread_id as string | null,
        answer: r.answer as string,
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
  /** The answer the link is for. */
  linked: boolean;
}
export interface RatedConversation {
  botName: string;
  /** When the thread was made. */
  startedAt: number;
  /** The time of the oldest message the thread still has. */
  oldestAt: number;
  messages: ConversationMessage[];
  page: number;
  pages: number;
  /** The pages with a thumbs-down, in order. */
  votedPages: number[];
  /** The page of the answer the link is for; null when it is deleted or its vote is taken back, or for no answer. */
  answerPage: number | null;
}

function senderOf(role: string, source: string | null): ConversationSender {
  if (role !== "assistant") return role === "peer" ? "peer" : "user";
  if (source?.startsWith(FAILURE_SOURCE_PREFIX)) return "failure";
  return PROACTIVE_SOURCE_PREFIXES.some((p) => source?.startsWith(p)) ? "proactive" : "bot";
}

/** One page of a conversation that holds an answer with a thumbs-down, oldest first:
 *  `page`, else the one with the answer whose {@link ThumbsDownAnswer.answer} is given.
 *  Null for every other thread, so this opens none but the ones linked. One
 *  statement, so a sweep in between cannot move the pages under it. */
export async function getRatedConversation(threadId: string, opts: { answer?: string; page?: number } = {}): Promise<RatedConversation | null> {
  return withStatementTimeout(BOUND, async (sql) => {
    const rows = await sql`
      WITH placed AS (
        SELECT m.id, m.created_at, voted, voted AND ${answerToken(sql)} = ${opts.answer ?? ""} AS linked,
               row_number() OVER w AS n, ((row_number() OVER w - 1) / ${CONVERSATION_PAGE_SIZE}::int + 1)::int AS page
        FROM messages m, LATERAL (SELECT EXISTS (SELECT 1 FROM message_feedback f WHERE ${votedDown(sql)}) AS voted) v
        WHERE m.thread_id = ${threadId}
        WINDOW w AS (ORDER BY m.created_at, m.role <> 'user', m.id)
      ), whole AS (
        SELECT min(created_at) AS oldest_at, max(page) AS pages, min(page) FILTER (WHERE linked) AS answer_page,
               array_agg(DISTINCT page ORDER BY page) FILTER (WHERE voted) AS voted_pages
        FROM placed
      )
      SELECT t.bot_name, t.created_at AS started_at, whole.*, p.page, p.n, p.voted, p.linked, m.role, m.source, m.content, m.created_at
      FROM whole JOIN threads t ON t.id = ${threadId}
      JOIN placed p ON p.page = least(greatest(coalesce(${opts.page ?? null}::bigint, whole.answer_page, 1), 1), whole.pages)
      JOIN messages m ON m.id = p.id
      WHERE whole.voted_pages IS NOT NULL ORDER BY p.n`;
    const first = rows[0];
    if (!first) return null;
    return {
      botName: first.bot_name as string,
      startedAt: ms(first.started_at),
      oldestAt: ms(first.oldest_at),
      page: first.page as number,
      pages: first.pages as number,
      votedPages: first.voted_pages as number[],
      answerPage: first.answer_page as number | null,
      messages: rows.map((r) => ({
        position: Number(r.n),
        sender: senderOf(r.role as string, r.source as string | null),
        content: r.content as string,
        createdAt: ms(r.created_at),
        thumbsDown: r.voted as boolean,
        linked: r.linked as boolean,
      })),
    };
  });
}

export interface ToolOutcome {
  /** Null for a call made for no bot. */
  botName: string | null;
  /** Null for a name that was neither offered nor has answered: the model wrote it, so it can hold any text. */
  tool: string | null;
  calls: number;
  failed: number;
  empty: number;
  /** Calls that did not fail and whose result is not stored, so they may have been empty. */
  unknown: number;
  /** Those of them that no connector's word covers either: they may have failed. */
  unjudged: number;
}
export interface ToolOutcomesReport {
  /** The day of the oldest tool call in the window, or null with none. */
  from: string | null;
  /** Pairs of bot and tool in the window, the ones past the limit included. */
  total: number;
  /** Those of them with no failed and no empty call, every result being known. */
  clean: number;
  /** Those with none known, and at least one call whose result is not stored. */
  undecided: number;
  tools: ToolOutcome[];
}

/** The start of an answer that says there is nothing, by the tool that gives it, so a document
 *  that quotes the sentence is no empty result. Where each is written: `usage-seams-db.test.ts`. */
const NOTHING_FOUND: [tool: string, start: string][] = [
  // huginn; `search_<collection>` is its one tool per collection
  ["search_knowledge", "No results found for '"],
  ["list_collections", "No collections loaded\\."],
  ["list_tags", "(No tag data available\\.|(\\*\\*[^\\n]+\\*\\*: no tags\\s*)+$)"],
  ["get_graph_node|get_graph_subtree", "Node '[^\\n]*' not found in graph\\."],
  ["search_\\w+", `\\{\\s*"results": \\[\\](?!.*"graph_answer")`],
  // yggdrasil
  ["symbol_context|impact", "No symbol found matching: "],
  ["search_pattern", "(No matches found for pattern: |No indexed repositories found)"],
  ["list_files", `No files found in repo "`],
  // muninn
  ["wiki_grep", `No tracked file in "`],
  ["wiki_history", `No commit in "`],
  ["wiki_read", "[^\\n]*( is empty: it has no lines|; offset \\d+ is past its end)\\."],
  ["list_peers", "No peers found \\("],
  ["ask_peer", "\\[timed out\\] "],
  ["search_tools", "No tools available\\."],
  // the fag wiki's search; its "Ingen treff for hele teksten" goes on to list pages
  ["fagwiki_sok", "Ingen treff for «"],
];
/** huginn's failures, which come as ordinary text. */
const SAID_FAILED: typeof NOTHING_FOUND = [[
  "search_knowledge|get_document|get_notion_page|list_collections|list_tags|get_graph_node|get_graph_subtree",
  "(Knowledge API server is not running at |API returned \\d{3}: |Error calling Knowledge API: |Knowledge graph not loaded on the server\\.|Collection '[^\\n]*' is not available\\. Available: )",
]];
/** How `research_knowledge` ends when it has nothing, and when every search failed. With hits its text ends in a newline. */
const RESEARCH_NOTHING: typeof NOTHING_FOUND = [["research_knowledge", ".*\\n(No results across \\d+ [^\\n]*|\\*\\*No results, [^\\n]*\\n\\n[^\\n]*)$"]];
const RESEARCH_FAILED: typeof NOTHING_FOUND = [["research_knowledge", ".*\\n\\*\\*Knowledge search is UNAVAILABLE[^\\n]*\\n\\n[^\\n]*$"]];
/** Matches a tool's name, with the server's before it as each connector writes it (`isToolNamed`), a newline and its text. */
const says = (list: typeof NOTHING_FOUND) => `^(\\S*(__|-))?(${list.map(([tool, start]) => `(${tool})\\n\\s*${start}`).join("|")})`;

/** What the Agent SDK's text blocks and `truncateOutput` put before a text, which is JSON-escaped then. */
const ENVELOPE = `^(\\[\\{"type":"text","text":"|\\{"_truncated":true,"_originalBytes":\\d+,"head":"(\\[\\{\\\\"type\\\\":\\\\"text\\\\",\\\\"text\\\\":\\\\")?)`;
/** How much of a result is read; a longer one is cut, and is then no JSON. */
const SAID_MAX = 4000;
/** The part `text` of the stored result `a.output` as the tool wrote it. */
const asSaid = (sql: Sql, text: ReturnType<Sql>) => sql`CASE WHEN a.output ~ ${ENVELOPE}
  THEN replace(replace(replace(regexp_replace(regexp_replace(${text}, ${ENVELOPE}, ''), '"\\}\\]?$', ''), '\\n', chr(10)), '\\"', '"'), '\\\\', '\\') ELSE ${text} END`;
/** Whether the JSON object `said` has an empty list and nothing else: only empty values, zeros, false, and what the call itself sent. */
const onlyEmptyLists = (sql: Sql) => sql`CASE WHEN said ~ '^\\s*\\{' AND pg_input_is_valid(said, 'jsonb') THEN
  jsonb_path_exists(said::jsonb, 'strict $.** ? (@.type() == "array")') AND NOT EXISTS (
    SELECT 1 FROM jsonb_path_query(said::jsonb, 'strict $.**') v
    WHERE CASE jsonb_typeof(v) WHEN 'array' THEN jsonb_array_length(v) > 0 WHEN 'number' THEN v <> '0' WHEN 'boolean' THEN v <> 'false'
               WHEN 'string' THEN v <> '""' AND strpos(coalesce(input, ''), v::text) = 0 ELSE false END)
  ELSE false END`;

/** The text of a failed call in a row without the connector's word, also inside `truncateOutput`'s
 *  envelope. Every connector's words for an unknown tool are among them. */
const FAILED_TEXT = `^\\s*(\\{"_truncated":true,"_originalBytes":\\d+,"head":")?(\\s|\\\\n)*(\\{(\\s|\\\\n)*\\\\?"error\\\\?"\\s*:(?!\\s*(null|false)\\M)|<tool_use_error>|research_knowledge failed:)`;

/** Tool calls per bot and tool from the stored trace spans, most failed or empty
 *  first. The connector's word on the span (`isError`, `attachToolSpans`) goes first,
 *  the result's text only where there is none (a row from before it was stored). The
 *  exception is the failures huginn and `research_knowledge` return as ordinary text. One
 *  `jsonb_to_record` per span: an operator per field unpacks the stored output each time
 *  (5.4 s against 0.5 s on 12,000 calls). */
export async function getToolOutcomes(nowMs: number, days = 7, limit = 50): Promise<ToolOutcomesReport> {
  const since = new Date(nowMs - days * 86_400_000);
  return withStatementTimeout(BOUND, async (sql) => {
    const rows = await sql`
      WITH calls AS MATERIALIZED (
        SELECT bot_name, name, created_at, a."toolName" AS tool, a.input, a.unterminated, a."isError" AS is_error, a.offered,
               length(a.output) AS size, left(a.output, 500) AS head,
               ${asSaid(sql, sql`left(a.output, ${SAID_MAX})`)} AS said, ${asSaid(sql, sql`right(a.output, 500)`)} AS tail
        FROM traces, LATERAL jsonb_to_record(attributes) AS a("toolName" text, input text, unterminated boolean, "isError" boolean, offered boolean, output text)
        WHERE created_at >= ${since} AND parent_id IS NOT NULL AND a."toolName" IS NOT NULL
      ), judged AS MATERIALIZED (
        SELECT bot_name, name, offered, is_error, CASE
          WHEN unterminated OR is_error OR (is_error IS NULL AND head ~ ${FAILED_TEXT})
            OR tool || chr(10) || said ~ ${says(SAID_FAILED)} OR tool || chr(10) || tail ~ ${says(RESEARCH_FAILED)} THEN 'failed'
          WHEN size IS NULL THEN 'unknown'
          WHEN said ~ '^\\s*(\\[\\s*\\]|\\{\\s*\\}|null|"")?\\s*$' OR said = '(' || tool || ' completed with no output)'
            OR tool || chr(10) || said ~ ${says(NOTHING_FOUND)} OR tool || chr(10) || tail ~ ${says(RESEARCH_NOTHING)}
            OR ${onlyEmptyLists(sql)} THEN 'empty'
          ELSE 'answered' END AS outcome
        FROM calls
      ), known AS (
        SELECT DISTINCT name FROM judged WHERE offered OR is_error = false OR outcome IN ('empty', 'answered')
      ), named AS (
        SELECT bot_name, known.name AS tool, outcome, is_error FROM judged LEFT JOIN known USING (name)
      )
      SELECT bot_name, tool, count(*)::int AS calls, count(*) FILTER (WHERE outcome = 'failed')::int AS failed,
             count(*) FILTER (WHERE outcome = 'empty')::int AS empty, count(*) FILTER (WHERE outcome = 'unknown')::int AS unknown,
             count(*) FILTER (WHERE outcome = 'unknown' AND is_error IS NULL)::int AS unjudged,
             count(*) OVER ()::int AS total,
             (sum(bool_and(outcome = 'answered')::int) OVER ())::int AS clean,
             (sum((bool_and(outcome IN ('answered', 'unknown')) AND bool_or(outcome = 'unknown'))::int) OVER ())::int AS undecided,
             (SELECT to_char(min(created_at) AT TIME ZONE ${USAGE_TIME_ZONE}, 'YYYY-MM-DD') FROM calls) AS oldest
      FROM named GROUP BY bot_name, tool
      ORDER BY count(*) FILTER (WHERE outcome IN ('failed', 'empty')) DESC, count(*) DESC, tool, bot_name
      LIMIT ${limit}`;
    return {
      from: (rows[0]?.oldest as string | undefined) ?? null,
      total: Number(rows[0]?.total ?? 0),
      clean: Number(rows[0]?.clean ?? 0),
      undecided: Number(rows[0]?.undecided ?? 0),
      tools: rows.map((r) => ({
        botName: r.bot_name as string | null,
        tool: r.tool as string | null,
        calls: Number(r.calls),
        failed: Number(r.failed),
        empty: Number(r.empty),
        unknown: Number(r.unknown),
        unjudged: Number(r.unjudged),
      })),
    };
  });
}
