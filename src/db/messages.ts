import { getDb } from "./client.ts";
import type { ConversationMessage, Platform } from "../types.ts";

/**
 * The complete set of `messages.source` prefixes that mark a PROACTIVE
 * (non-conversation) row: watcher alerts, scheduled-task output, goal
 * reminders/check-ins. Every other value — including `NULL` for real
 * conversation — is conversation.
 *
 * This is the single source of truth for "what counts as proactive". The
 * history filter is an EXCLUSION on these prefixes (not `source IS NULL`), so a
 * future non-proactive source tag stays visible in history instead of silently
 * vanishing.
 */
export const PROACTIVE_SOURCE_PREFIXES = ["watcher:", "task:", "goal:"] as const;

/** The `source` of the photo sent before a digest (`src/watchers/best-save.ts`). */
export const BEST_SAVE_SOURCE = "watcher:best-save";

/**
 * The `source` of a wiki page's Discuss thread rows (Discuss v2): a real
 * conversation row on its `kind = 'wiki'` thread, not a proactive one, so
 * thread-scoped history keeps it. Readers not scoped by thread that build a
 * chat prompt leave it out ({@link getRecentMessages}).
 */
export const WIKI_THREAD_SOURCE = "wiki";

/**
 * The `source` prefix of a failed turn's message: the sentence the user was
 * shown instead of an answer, with the failure's kind after the colon. Lists
 * for people show the row; everything that feeds a model or counts answers
 * leaves it out.
 */
export const FAILURE_SOURCE_PREFIX = "failure:";

/** What a watcher sent on its own, as `formatAlerts` wrote it. */
export interface SentAlerts {
  id: string;
  watcherType: string;
  content: string;
  createdAt: number; // epoch ms
}

/** The messages in which watchers sent this owner alerts at once, from `from` up to `to`, oldest first. Not the
 *  digests, whose alerts are in `held_alerts`, nor what is about muninn itself or a photo of a save. */
export async function listAlertsSentAtOnce(botName: string, userId: string, from: number, to: number): Promise<SentAlerts[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT id, source, content, created_at FROM messages
    WHERE bot_name = ${botName} AND user_id = ${userId} AND role = 'assistant'
      AND source LIKE 'watcher:%' AND source NOT IN ('watcher:digest', 'watcher:health', ${BEST_SAVE_SOURCE})
      AND created_at >= ${new Date(from)} AND created_at < ${new Date(to)}
    ORDER BY created_at, id
  `;
  return rows.map((r) => ({ id: r.id, watcherType: r.source.slice("watcher:".length), content: r.content, createdAt: new Date(r.created_at).getTime() }));
}

type SqlClient = ReturnType<typeof getDb>;

/** SQL fragment dropping failed turns' messages. */
function excludeFailuresFragment(sql: SqlClient) {
  return sql`AND (source IS NULL OR source NOT LIKE ${FAILURE_SOURCE_PREFIX + "%"})`;
}

/** SQL fragment keeping only conversation rows (NULL source, or any non-proactive tag). */
function excludeProactiveFragment(sql: SqlClient) {
  const conds = PROACTIVE_SOURCE_PREFIXES.map((p) => sql`source NOT LIKE ${p + "%"}`);
  const combined = conds.reduce((acc, c) => sql`${acc} AND ${c}`);
  return sql`AND (source IS NULL OR (${combined}))`;
}

/** SQL fragment matching only proactive-tagged rows. */
function onlyProactiveFragment(sql: SqlClient) {
  const conds = PROACTIVE_SOURCE_PREFIXES.map((p) => sql`source LIKE ${p + "%"}`);
  const combined = conds.reduce((acc, c) => sql`${acc} OR ${c}`);
  return sql`AND (${combined})`;
}

export interface SaveMessageParams {
  /** The row's id, when the caller has shown the message under it already. */
  id?: string;
  userId: string;
  botName: string;
  username?: string;
  role: "user" | "assistant" | "peer";
  content: string;
  costUsd?: number;
  durationMs?: number;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  /** Last turn's input tokens — actual context window usage */
  contextTokens?: number;
  /** Anthropic prompt-cache read tokens (subset of inputTokens) */
  cacheReadTokens?: number;
  /** Anthropic prompt-cache creation tokens (subset of inputTokens) */
  cacheCreationTokens?: number;
  source?: string;
  /** The kind of failure this message tells of (`src/ai/failure-text.ts`);
   *  stored as the `source`. See {@link FAILURE_SOURCE_PREFIX}. */
  failure?: string;
  platform?: Platform;
  threadId?: string;
  /** Trace ID linking to the request's trace spans (tool call history) */
  traceId?: string;
  /** Hivemind broker peer ID — only set for role='peer' inbound messages. */
  fromPeerId?: string;
  /** Where a proactive message was sent, so a reaction on it resolves to this row.
   *  Stored only as a pair of integers: a bad id must not fail the save of a
   *  delivered message, because its run would then send it again. */
  telegramChatId?: string;
  telegramMessageId?: number;
}

export async function saveMessage(msg: SaveMessageParams): Promise<string> {
  const sql = getDb();
  const chatId = msg.telegramChatId ? Number(msg.telegramChatId) : NaN;
  const sent = Number.isSafeInteger(chatId) && Number.isSafeInteger(msg.telegramMessageId);
  const [row] = await sql`
    INSERT INTO messages (id, user_id, bot_name, username, role, content, cost_usd, duration_ms, model, input_tokens, output_tokens, context_tokens, cache_read_tokens, cache_creation_tokens, source, platform, thread_id, trace_id, from_peer_id, telegram_chat_id, telegram_message_id)
    VALUES (${msg.id ?? crypto.randomUUID()}, ${msg.userId}, ${msg.botName}, ${msg.username ?? null}, ${msg.role}, ${msg.content}, ${msg.costUsd ?? null}, ${msg.durationMs ?? null}, ${msg.model ?? null}, ${msg.inputTokens ?? null}, ${msg.outputTokens ?? null}, ${msg.contextTokens ?? null}, ${msg.cacheReadTokens ?? null}, ${msg.cacheCreationTokens ?? null}, ${msg.failure ? FAILURE_SOURCE_PREFIX + msg.failure : msg.source ?? null}, ${msg.platform ?? null}, ${msg.threadId ?? null}, ${msg.traceId ?? null}, ${msg.fromPeerId ?? null}, ${sent ? chatId : null}, ${sent ? msg.telegramMessageId! : null})
    RETURNING id
  `;
  return row!.id;
}

/** Row identity needed to attribute feedback to an assistant message. */
export interface MessageOwner {
  id: string;
  userId: string;
  botName: string;
  platform: string | null;
}

/** Stamp the sent Telegram (chat_id, message_id) onto an assistant message row so
 *  an incoming message_reaction can be resolved back to it. Best-effort: a missing
 *  row (e.g. evicted) is a no-op. */
export async function setTelegramMessageId(
  messageId: string,
  chatId: number,
  telegramMessageId: number,
): Promise<void> {
  const sql = getDb();
  await sql`
    UPDATE messages
    SET telegram_chat_id = ${chatId}, telegram_message_id = ${telegramMessageId}
    WHERE id = ${messageId}
  `;
}

/** Resolve a Telegram reaction target (chat_id, message_id) back to the message of
 *  `botName` it belongs to: in private chats two bots can share both ids. Returns
 *  null when the reaction is on an untracked message (e.g. the user's own message,
 *  or a reply we never stamped). */
export async function getMessageByTelegramId(
  botName: string,
  chatId: number,
  telegramMessageId: number,
): Promise<MessageOwner | null> {
  const sql = getDb();
  const [row] = await sql`
    SELECT id, user_id, bot_name, platform
    FROM messages
    WHERE telegram_chat_id = ${chatId} AND telegram_message_id = ${telegramMessageId} AND bot_name = ${botName}
    ORDER BY created_at DESC
    LIMIT 1
  `;
  if (!row) return null;
  return { id: row.id, userId: row.user_id, botName: row.bot_name, platform: row.platform ?? null };
}

/** Look up a message by its DB id — the web feedback route derives (user_id,
 *  bot_name, platform) from the message row rather than trusting the client.
 *  A failed turn's message is none to it: nobody can rate it. */
export async function getMessageById(messageId: string): Promise<MessageOwner | null> {
  const sql = getDb();
  const [row] = await sql`
    SELECT id, user_id, bot_name, platform
    FROM messages
    WHERE id = ${messageId}
      ${excludeFailuresFragment(sql)}
    LIMIT 1
  `;
  if (!row) return null;
  return { id: row.id, userId: row.user_id, botName: row.bot_name, platform: row.platform ?? null };
}

/** Whose message an id names, and in which thread: a failed turn's too, unlike {@link getMessageById}. */
export async function getMessagePlace(messageId: string): Promise<{ userId: string; botName: string; threadId: string | null; role: string } | null> {
  const [row] = await getDb()`SELECT user_id, bot_name, thread_id, role FROM messages WHERE id = ${messageId}`;
  return row ? { userId: row.user_id, botName: row.bot_name, threadId: row.thread_id, role: row.role } : null;
}

export async function getRecentMessages(
  userId: string,
  limit = 20,
  botName?: string,
  threadId?: string,
  opts?: {
    excludeProactive?: boolean;
    /** For a list a person reads. Off by default, because the other callers build prompts. */
    includeFailures?: boolean;
  },
): Promise<ConversationMessage[]> {
  const sql = getDb();

  // Opt-in filter (off by default): drop proactive-tagged rows so the history
  // window is conversation-only. The prompt-builder passes this; the dashboard
  // messages endpoint does not (it shows proactive rows).
  const proactive = opts?.excludeProactive ? excludeProactiveFragment(sql) : sql``;
  const failures = opts?.includeFailures ? sql`` : excludeFailuresFragment(sql);

  let rows;
  if (threadId) {
    if (!botName) {
      throw new Error("getRecentMessages: botName is required when threadId is provided");
    }
    // Thread-scoped: only include pre-migration messages (thread_id IS NULL) for the "main"
    // thread — other threads should only see their own messages. A wiki thread's
    // row that lost its thread (`source 'wiki'`) never joins main's history.
    rows = await sql`
      SELECT id, user_id, username, role, content, cost_usd, duration_ms, model, input_tokens, output_tokens, created_at
      FROM messages
      WHERE user_id = ${userId} AND bot_name = ${botName}
        AND (
          thread_id = ${threadId}
          OR (thread_id IS NULL AND source IS DISTINCT FROM ${WIKI_THREAD_SOURCE} AND EXISTS (
            SELECT 1 FROM threads t WHERE t.id = ${threadId} AND t.name = 'main'
          ))
        )
        ${proactive}
        ${failures}
      ORDER BY created_at DESC
      LIMIT ${limit}
    `;
  } else if (botName) {
    // Unscoped by thread, so a wiki page's Discuss thread (`source 'wiki'`,
    // Discuss v2) stays out: it is the wiki agent's, never this conversation's.
    rows = await sql`
      SELECT id, user_id, username, role, content, cost_usd, duration_ms, model, input_tokens, output_tokens, created_at
      FROM messages
      WHERE user_id = ${userId} AND bot_name = ${botName}
        AND source IS DISTINCT FROM ${WIKI_THREAD_SOURCE}
        ${proactive}
        ${failures}
      ORDER BY created_at DESC
      LIMIT ${limit}
    `;
  } else {
    rows = await sql`
      SELECT id, user_id, username, role, content, cost_usd, duration_ms, model, input_tokens, output_tokens, created_at
      FROM messages
      WHERE user_id = ${userId}
        AND source IS DISTINCT FROM ${WIKI_THREAD_SOURCE}
        ${proactive}
        ${failures}
      ORDER BY created_at DESC
      LIMIT ${limit}
    `;
  }

  return rows
    .map((r) => ({
      id: r.id,
      role: r.role as "user" | "assistant" | "peer",
      text: r.content,
      timestamp: new Date(r.created_at).getTime(),
      userId: r.user_id,
      username: r.username ?? undefined,
      costUsd: r.cost_usd ?? undefined,
      durationMs: r.duration_ms ?? undefined,
      model: r.model ?? undefined,
    }))
    .reverse(); // chronological order
}

export interface SimConversationRow {
  userId: string;
  botName: string;
  platform: string;
  username: string | null;
}

export interface LastResponseMeta {
  /** The answer the numbers are of. */
  messageId: string;
  inputTokens: number;
  outputTokens: number;
  contextTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  costUsd: number;
  model: string;
  durationMs: number;
  traceId?: string;
}

/**
 * Get token/cost data from the most recent assistant message for a user+bot (optionally scoped to a thread).
 * Its trace is named only while it has spans: the message outlives them, and keeps the id with tracing off too.
 */
export async function getLastResponseMeta(userId: string, botName: string, threadId?: string): Promise<LastResponseMeta | null> {
  const sql = getDb();
  const threadFilter = threadId ? sql`AND thread_id = ${threadId}` : sql``;
  const [row] = await sql`
    SELECT id, input_tokens, output_tokens, context_tokens, cache_read_tokens, cache_creation_tokens, cost_usd, model, duration_ms,
      (SELECT t.trace_id FROM traces t WHERE t.trace_id = messages.trace_id LIMIT 1) AS trace_id
    FROM messages
    WHERE user_id = ${userId} AND bot_name = ${botName} AND role = 'assistant'
      AND input_tokens IS NOT NULL
      ${threadFilter}
    ORDER BY created_at DESC
    LIMIT 1
  `;
  if (!row) return null;
  return {
    messageId: row.id,
    inputTokens: Number(row.input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    contextTokens: row.context_tokens ? Number(row.context_tokens) : undefined,
    cacheReadTokens: row.cache_read_tokens ? Number(row.cache_read_tokens) : undefined,
    cacheCreationTokens: row.cache_creation_tokens ? Number(row.cache_creation_tokens) : undefined,
    costUsd: Number(row.cost_usd ?? 0),
    model: row.model ?? "",
    durationMs: Number(row.duration_ms ?? 0),
    traceId: row.trace_id ?? undefined,
  };
}

/**
 * Get distinct chat conversations from the DB, ordered by most recent activity.
 * Returns unique (user_id, bot_name, platform) tuples, limited to the 100 most
 * recently active conversations to avoid slow page loads with many users.
 *
 * The conversation's display `username` is the CANONICAL one from the `users`
 * table — NOT the latest message's `username`. A hivemind autorespond turn saves
 * its assistant message stamped with the peer's name (e.g. `claude-hivemind`); if
 * we hydrated the conversation from that label, the next human turn would persist
 * it back over the owner's real username via `ensureUser`, "renaming" the user in
 * the sidebar. Reading the canonical name keeps `conversation.username` tied to
 * the owner. Falls back to the latest message's label only for the rare case of a
 * message with no matching `users` row.
 */
export async function getSimConversations(): Promise<SimConversationRow[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT sub.user_id, sub.bot_name, sub.platform,
      COALESCE(NULLIF(u.username, ''), sub.username) AS username
    FROM (
      SELECT DISTINCT ON (user_id, bot_name, platform)
        user_id, bot_name, platform, username, created_at
      FROM messages
      WHERE platform IS NOT NULL
      ORDER BY user_id, bot_name, platform, created_at DESC
    ) sub
    LEFT JOIN users u ON u.id = sub.user_id
    ORDER BY sub.created_at DESC
    LIMIT 100
  `;
  return rows.map((r) => ({
    userId: r.user_id,
    botName: r.bot_name,
    platform: r.platform,
    username: r.username,
  }));
}

/**
 * Get recent messages for a specific chat conversation.
 */
export async function getSimMessages(
  userId: string,
  botName: string,
  platform: string,
  limit = 50,
  threadId?: string,
  allPlatforms?: boolean,
): Promise<{ id: string; role: string; content: string; createdAt: number; threadId: string | null; traceId: string | null; fromPeerId: string | null; model: string | null; failure: boolean; webAnswer: boolean }[]> {
  const sql = getDb();

  const platformFilter = allPlatforms ? sql`` : sql`AND platform = ${platform}`;
  const threadFilter = threadId
    ? sql`AND (
        thread_id = ${threadId}
        OR (thread_id IS NULL AND EXISTS (
          SELECT 1 FROM threads t WHERE t.id = ${threadId} AND t.name = 'main'
        ))
      )`
    : sql``;

  const rows = await sql`
    SELECT id, role, content, created_at, thread_id, trace_id, from_peer_id, model, source, platform
    FROM messages
    WHERE user_id = ${userId}
      AND bot_name = ${botName}
      ${platformFilter}
      ${threadFilter}
    -- Ties (two rows of one transaction) read the same way every time, the user's first.
    ORDER BY created_at DESC, (role = 'user') ASC, id DESC
    LIMIT ${limit}
  `;
  return rows
    .map((r) => {
      const failure = ((r.source as string | null) ?? "").startsWith(FAILURE_SOURCE_PREFIX);
      return {
        id: r.id,
        role: r.role as string,
        content: r.content as string,
        createdAt: new Date(r.created_at).getTime(),
        threadId: (r.thread_id as string) ?? null,
        // A failed turn's trace holds the raw error, so no list leads there.
        traceId: failure ? null : (r.trace_id as string) ?? null,
        fromPeerId: (r.from_peer_id as string) ?? null,
        model: (r.model as string) ?? null,
        failure,
        // A chat turn's own answer: not a failure, an alert, or a wiki page's Discuss turn.
        webAnswer: r.role === "assistant" && r.source === null && r.platform === "web",
      };
    })
    .reverse();
}

export interface AlertMessage {
  id: string;
  source: string;
  content: string;
  timestamp: number;
}

/** Most-recent broker peer-id in a thread — recipient for `>` text-prefix replies. */
export async function getMostRecentPeerIdForThread(threadId: string): Promise<string | null> {
  const sql = getDb();
  const [row] = await sql`
    SELECT from_peer_id FROM messages
    WHERE thread_id = ${threadId} AND from_peer_id IS NOT NULL
    ORDER BY created_at DESC
    LIMIT 1
  `;
  return (row?.from_peer_id as string) ?? null;
}

/** Count messages with a given role in a thread within the last N hours.
 *  Used by the hivemind loop guard for rolling-hour autorespond turn caps. */
export async function countMessagesByRoleInWindow(
  threadId: string,
  role: "user" | "assistant" | "peer",
  hours: number,
): Promise<number> {
  const sql = getDb();
  const [row] = await sql`
    SELECT COUNT(*)::int AS count
    FROM messages
    WHERE thread_id = ${threadId}
      AND role = ${role}
      ${excludeFailuresFragment(sql)}
      AND created_at > now() - make_interval(hours => ${hours})
  `;
  return Number(row?.count ?? 0);
}

/** What the owner was sent unasked in the last `hours`, oldest first: the newest `limit` rows, and
 *  beside them every photo of a best save, so that photos take no place from the others. */
export async function getRecentAlerts(
  userId: string,
  botName: string,
  hours = 24,
  limit = 10,
): Promise<AlertMessage[]> {
  const sql = getDb();
  // Scope to the same three proactive prefixes the history filter excludes —
  // NOT every `source IS NOT NULL` row (message_feedback-style tags must not
  // leak into the alerts block).
  const proactive = onlyProactiveFragment(sql);
  const recent = sql`
    SELECT id, source, content, created_at
    FROM messages
    WHERE user_id = ${userId}
      AND bot_name = ${botName}
      ${proactive}
      AND created_at > now() - make_interval(hours => ${hours})
  `;
  const rows = await sql`
    (${recent} AND source <> ${BEST_SAVE_SOURCE} ORDER BY created_at DESC LIMIT ${limit})
    UNION ALL
    (${recent} AND source = ${BEST_SAVE_SOURCE})
    ORDER BY created_at
  `;
  return rows.map((r) => ({
    id: r.id,
    source: r.source,
    content: r.content,
    timestamp: new Date(r.created_at).getTime(),
  }));
}

/** When the owner was last sent a message of this source, or null. */
export async function lastMessageAt(userId: string, botName: string, source: string): Promise<number | null> {
  const sql = getDb();
  const [row] = await sql`
    SELECT created_at FROM messages
    WHERE user_id = ${userId} AND bot_name = ${botName} AND source = ${source}
    ORDER BY created_at DESC
    LIMIT 1
  `;
  return row ? new Date(row.created_at).getTime() : null;
}

/** The owner's messages of this source since `since`, newest first. */
export async function listMessagesSince(userId: string, botName: string, source: string, since: number): Promise<{ content: string; timestamp: number }[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT content, created_at FROM messages
    WHERE user_id = ${userId} AND bot_name = ${botName} AND source = ${source} AND created_at >= ${new Date(since)}
    ORDER BY created_at DESC
  `;
  return rows.map((r) => ({ content: r.content, timestamp: new Date(r.created_at).getTime() }));
}
