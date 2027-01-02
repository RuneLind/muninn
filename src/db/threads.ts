import { randomBytes } from "node:crypto";
import type postgres from "postgres";
import { getDb } from "./client.ts";
import { forgetThreadText } from "./chat-text-holders.ts";
import { activityLog } from "../observability/activity-log.ts";

// postgres TransactionSql loses call signatures due to Omit — use Sql type instead
type Sql = postgres.Sql;

export interface Thread {
  id: string;
  userId: string;
  botName: string;
  name: string;
  description?: string;
  connectorId?: string;
  isActive: boolean;
  autoRespondPaused: boolean;
  /** Free-form text shown in the chat pause pill; null when not paused. */
  pauseReason?: string;
  createdAt: number;
  updatedAt: number;
  messageCount?: number;
  /** Joined from connectors table */
  connectorName?: string;
  connectorType?: string;
  connectorModel?: string;
  /** `wiki` for a wiki page's Discuss thread (migration 094): runs on the
   *  Discuss engine only, never through the chat pipeline (D7). */
  kind: ThreadKind;
  /** A wiki thread's wiki, and its page or trace key (exactly one of the two). */
  wiki?: string;
  relPath?: string;
  traceKey?: string;
  /** «Start over» closed the wiki thread; null while it is live. */
  closedAt?: number;
}

export type ThreadKind = "chat" | "wiki";

/** A wiki thread was asked to do what only a chat thread does (switch to it,
 *  stamp a connector on it, delete it by `/deltopic`). */
export class WikiThreadRefused extends Error {
  constructor(what: string) {
    super(`a wiki page's Discuss thread cannot ${what}; ask on its page in the wiki reader`);
    this.name = "WikiThreadRefused";
  }
}

function rowToThread(r: Record<string, unknown>): Thread {
  return {
    id: r.id as string,
    userId: r.user_id as string,
    botName: r.bot_name as string,
    name: r.name as string,
    description: (r.description as string) ?? undefined,
    connectorId: (r.connector_id as string) ?? undefined,
    isActive: r.is_active as boolean,
    autoRespondPaused: (r.auto_respond_paused as boolean) ?? false,
    pauseReason: (r.pause_reason as string) ?? undefined,
    createdAt: new Date(r.created_at as string).getTime(),
    updatedAt: new Date(r.updated_at as string).getTime(),
    messageCount: r.message_count != null ? Number(r.message_count) : undefined,
    connectorName: (r.connector_name as string) ?? undefined,
    connectorType: (r.connector_type as string) ?? undefined,
    connectorModel: (r.connector_model as string) ?? undefined,
    kind: r.kind === "wiki" ? "wiki" : "chat",
    wiki: (r.wiki as string | null) ?? undefined,
    relPath: (r.rel_path as string | null) ?? undefined,
    traceKey: (r.trace_key as string | null) ?? undefined,
    closedAt: r.closed_at ? new Date(r.closed_at as string).getTime() : undefined,
  };
}

/** Get or create the "main" thread for a user+bot. Returns the thread id. */
export async function ensureDefaultThread(userId: string, botName: string): Promise<string> {
  const sql = getDb();

  // Upsert: insert main thread if it doesn't exist, activate if no other thread is active.
  // ON CONFLICT handles the race where two concurrent calls both try to create 'main'.
  const [row] = await sql`
    INSERT INTO threads (user_id, bot_name, name, is_active)
    VALUES (${userId}, ${botName}, 'main', true)
    ON CONFLICT (user_id, bot_name, name) DO UPDATE
      SET is_active = CASE
        WHEN NOT EXISTS (
          SELECT 1 FROM threads t2
          WHERE t2.user_id = ${userId} AND t2.bot_name = ${botName}
            AND t2.is_active = true AND t2.id != threads.id
        ) THEN true
        ELSE threads.is_active
      END
    RETURNING id
  `;
  return row!.id;
}

/** Get the active thread for a user+bot. Returns null if none. */
export async function getActiveThread(userId: string, botName: string): Promise<Thread | null> {
  const sql = getDb();
  const [row] = await sql`
    SELECT * FROM threads
    WHERE user_id = ${userId} AND bot_name = ${botName} AND is_active = true
  `;
  return row ? rowToThread(row) : null;
}

/** Get active thread id, creating the default "main" thread if needed. */
export async function getActiveThreadId(userId: string, botName: string): Promise<string> {
  const active = await getActiveThread(userId, botName);
  if (active) return active.id;
  return ensureDefaultThread(userId, botName);
}

/** Get a single thread by ID (with connector info). */
export async function getThreadById(threadId: string): Promise<Thread | null> {
  const sql = getDb();
  const [row] = await sql`
    SELECT t.*, c.name AS connector_name, c.connector_type, c.model AS connector_model
    FROM threads t
    LEFT JOIN connectors c ON c.id = t.connector_id
    WHERE t.id = ${threadId}
  `;
  return row ? rowToThread(row) : null;
}

/** Update a thread's connector_id. Pass null to clear. Returns false if thread
 *  not found. Throws {@link WikiThreadRefused} on a wiki thread: its bot and
 *  connector are the wiki's (`resolveWikiSynthesisBot`, D6), never a stamp. */
export async function updateThreadConnector(threadId: string, connectorId: string | null): Promise<boolean> {
  const sql = getDb();
  const [row] = await sql`SELECT kind FROM threads WHERE id = ${threadId}`;
  if (!row) return false;
  if (row.kind === "wiki") throw new WikiThreadRefused("carry a connector");
  const result = await sql`UPDATE threads SET connector_id = ${connectorId} WHERE id = ${threadId} AND kind <> 'wiki'`;
  return result.count > 0;
}

/**
 * Set the hivemind autorespond pause flag on a thread. When `paused=false`,
 * pause_reason is cleared. When `paused=true`, the optional reason is stored
 * (e.g. "20-turn/hour cap") so the chat header pill can render the cause.
 */
export async function setThreadAutoRespondPaused(
  threadId: string,
  paused: boolean,
  reason?: string | null,
): Promise<boolean> {
  const sql = getDb();
  const nextReason = paused ? (reason ?? null) : null;
  const result = await sql`
    UPDATE threads
    SET auto_respond_paused = ${paused},
        pause_reason = ${nextReason}
    WHERE id = ${threadId}
  `;
  return result.count > 0;
}

/** Check if a thread with the given name exists for a user+bot. */
export async function findThreadByName(userId: string, botName: string, name: string): Promise<Thread | null> {
  const sql = getDb();
  const normalized = name.toLowerCase().trim();
  const [row] = await sql`
    SELECT * FROM threads
    WHERE user_id = ${userId} AND bot_name = ${botName} AND name = ${normalized}
  `;
  return row ? rowToThread(row) : null;
}

/** Create a new thread without deactivating others. For web UI thread creation.
 *  NB the upsert's `COALESCE(EXCLUDED.description, …)` means a NEW non-null
 *  description WINS over the stored one; only an absent/blank one preserves it.
 *  Callers that need a description to be stable (the wiki article threads, whose
 *  description carries their identity tag) must not re-insert over the name. */
export async function createThread(userId: string, botName: string, name: string, description?: string, connectorId?: string): Promise<Thread> {
  const sql = getDb();
  const normalized = name.toLowerCase().trim();

  if (!normalized) {
    throw new Error("Thread name cannot be empty");
  }
  if (normalized.length > 50) {
    throw new Error("Thread name too long (max 50 characters)");
  }
  if (/[\n\r\t]/.test(normalized)) {
    throw new Error("Thread name cannot contain newlines or tabs");
  }

  const desc = description?.trim() || null;
  const cId = connectorId || null;
  const [row] = await sql`
    INSERT INTO threads (user_id, bot_name, name, description, connector_id, is_active)
    VALUES (${userId}, ${botName}, ${normalized}, ${desc}, ${cId}, false)
    ON CONFLICT (user_id, bot_name, name) DO UPDATE SET
      updated_at = now(),
      description = COALESCE(EXCLUDED.description, threads.description),
      connector_id = COALESCE(EXCLUDED.connector_id, threads.connector_id)
    WHERE threads.kind <> 'wiki'
    RETURNING *
  `;
  // The conflict's WHERE skips a wiki thread of that name: nothing comes back.
  if (!row) throw new WikiThreadRefused("be reused as a chat thread");
  return rowToThread(row);
}

/** How many INSERTs `switchThread` tries when the name's holder keeps vanishing. */
const SWITCH_INSERT_ATTEMPTS = 3;

/** Switch to a thread by name, creating it if it doesn't exist. Returns the thread. */
export async function switchThread(userId: string, botName: string, name: string): Promise<Thread> {
  const sql = getDb();
  const normalized = name.toLowerCase().trim();

  if (!normalized) {
    throw new Error("Thread name cannot be empty");
  }
  if (normalized.length > 50) {
    throw new Error("Thread name too long (max 50 characters)");
  }
  if (/[\n\r\t]/.test(normalized)) {
    throw new Error("Thread name cannot contain newlines or tabs");
  }

  return await sql.begin(async (_tx) => {
    const tx = _tx as unknown as Sql;

    // A wiki thread is never the active thread: refuse before deactivating anything.
    const wikiHoldsName = async () => {
      const [wiki] = await tx`
        SELECT 1 FROM threads
        WHERE user_id = ${userId} AND bot_name = ${botName} AND name = ${normalized} AND kind = 'wiki'
      `;
      return !!wiki;
    };
    if (await wikiHoldsName()) throw new WikiThreadRefused("be switched to");

    // Deactivate current thread
    await tx`
      UPDATE threads SET is_active = false
      WHERE user_id = ${userId} AND bot_name = ${botName} AND is_active = true
    `;

    // Get or create the target thread. A wiki thread created since the check
    // above is never selected or activated (the schema refuses it too).
    const activate = async (): Promise<Thread | null> => {
      const [existing] = await tx`
        SELECT * FROM threads
        WHERE user_id = ${userId} AND bot_name = ${botName} AND name = ${normalized} AND kind <> 'wiki'
      `;
      if (!existing) return null;
      await tx`UPDATE threads SET is_active = true WHERE id = ${existing.id} AND kind <> 'wiki'`;
      return rowToThread({ ...existing, is_active: true });
    };
    const found = await activate();
    if (found) return found;

    // Create new thread. A concurrent request that took the name first: its
    // chat thread is switched to, its wiki thread refused. A chat thread that
    // took the name and was deleted again before the re-select holds nothing:
    // insert again, a bounded number of times.
    for (let attempt = 0; attempt < SWITCH_INSERT_ATTEMPTS; attempt++) {
      const [row] = await tx`
        INSERT INTO threads (user_id, bot_name, name, is_active)
        VALUES (${userId}, ${botName}, ${normalized}, true)
        ON CONFLICT (user_id, bot_name, name) DO NOTHING
        RETURNING *
      `;
      if (row) return rowToThread(row);
      const taken = await activate();
      if (taken) return taken;
      if (await wikiHoldsName()) throw new WikiThreadRefused("be switched to");
    }
    throw new Error(`topic "${normalized}" was created and deleted by other requests while switching; try again`);
  });
}

/** Get message count for a specific thread. */
export async function getThreadMessageCount(threadId: string): Promise<number> {
  const sql = getDb();
  const [row] = await sql`SELECT COUNT(*)::int AS cnt FROM messages WHERE thread_id = ${threadId}`;
  return row?.cnt ?? 0;
}

/** List all threads for a user+bot, with message counts and last-message activity time.
 *  Messages with NULL thread_id (e.g. from watchers/scheduled tasks) are excluded from
 *  activity calculations so they don't inflate the "main" thread's last-activity time. */
export async function listThreads(userId: string, botName: string): Promise<Thread[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT t.*,
      COALESCE(m.cnt, 0) AS message_count,
      m.last_activity,
      c.name AS connector_name,
      c.connector_type,
      c.model AS connector_model
    FROM threads t
    LEFT JOIN connectors c ON c.id = t.connector_id
    LEFT JOIN (
      SELECT
        thread_id AS tid,
        COUNT(*) AS cnt,
        MAX(created_at) AS last_activity
      FROM messages
      WHERE user_id = ${userId} AND bot_name = ${botName}
        AND thread_id IS NOT NULL
      GROUP BY thread_id
    ) m ON m.tid = t.id
    WHERE t.user_id = ${userId} AND t.bot_name = ${botName}
    ORDER BY COALESCE(m.last_activity, t.created_at) DESC
  `;
  return rows.map((r) => ({
    ...rowToThread(r),
    updatedAt: new Date((r.last_activity ?? r.created_at) as string).getTime(),
  }));
}

/**
 * Upsert an always-inactive system thread (Slack channel threads, hivemind
 * peer threads). SELECT-first to avoid a no-op UPDATE+WAL write on the common
 * case where the thread already exists; falls back to a race-safe INSERT for
 * first-time creation.
 */
async function upsertInactiveThread(userId: string, botName: string, name: string): Promise<Thread> {
  const sql = getDb();
  const [existing] = await sql`
    SELECT * FROM threads
    WHERE user_id = ${userId} AND bot_name = ${botName} AND name = ${name}
  `;
  if (existing) return rowToThread(existing);
  const [row] = await sql`
    INSERT INTO threads (user_id, bot_name, name, is_active)
    VALUES (${userId}, ${botName}, ${name}, false)
    ON CONFLICT (user_id, bot_name, name) DO UPDATE SET updated_at = now()
    RETURNING *
  `;
  return rowToThread(row!);
}

/** Thread name format: `slack:{channel}:{threadTs}` — always inactive. */
export async function getOrCreateSlackThread(
  userId: string, botName: string, channel: string, threadTs: string,
): Promise<string> {
  const thread = await upsertInactiveThread(userId, botName, `slack:${channel}:${threadTs}`);
  return thread.id;
}

/**
 * Hivemind peer thread. Name uses cwd basename rather than the broker's
 * `from_id` UUID so the same conversation lands in the same thread across
 * peer reconnects.
 */
export async function getOrCreatePeerThread(
  userId: string, botName: string, peerName: string,
): Promise<Thread> {
  return upsertInactiveThread(userId, botName, `peer:${peerName}`);
}

/** Get all threads for a bot (or all bots), with message counts and username from latest message. */
export async function getAllThreadsForBot(botName?: string): Promise<(Thread & { username?: string })[]> {
  const sql = getDb();
  const rows = botName
    ? await sql`
      SELECT t.*,
        COALESCE(mc.cnt, 0) AS message_count,
        lu.username
      FROM threads t
      LEFT JOIN LATERAL (
        SELECT COUNT(*) AS cnt FROM messages
        WHERE thread_id = t.id
           OR (thread_id IS NULL AND t.name = 'main' AND messages.user_id = t.user_id AND messages.bot_name = t.bot_name)
      ) mc ON true
      LEFT JOIN LATERAL (
        SELECT username FROM messages
        WHERE (thread_id = t.id OR (thread_id IS NULL AND t.name = 'main' AND messages.user_id = t.user_id AND messages.bot_name = t.bot_name))
          AND username IS NOT NULL
        ORDER BY created_at DESC LIMIT 1
      ) lu ON true
      WHERE t.bot_name = ${botName}
      ORDER BY t.updated_at DESC
      LIMIT 200
    `
    : await sql`
      SELECT t.*,
        COALESCE(mc.cnt, 0) AS message_count,
        lu.username
      FROM threads t
      LEFT JOIN LATERAL (
        SELECT COUNT(*) AS cnt FROM messages
        WHERE thread_id = t.id
           OR (thread_id IS NULL AND t.name = 'main' AND messages.user_id = t.user_id AND messages.bot_name = t.bot_name)
      ) mc ON true
      LEFT JOIN LATERAL (
        SELECT username FROM messages
        WHERE (thread_id = t.id OR (thread_id IS NULL AND t.name = 'main' AND messages.user_id = t.user_id AND messages.bot_name = t.bot_name))
          AND username IS NOT NULL
        ORDER BY created_at DESC LIMIT 1
      ) lu ON true
      ORDER BY t.updated_at DESC
      LIMIT 200
    `;
  return rows.map((r) => ({
    ...rowToThread(r),
    username: (r.username as string) ?? undefined,
  }));
}

/** Clear the in-memory copies of a deleted thread's text, once the delete is committed. */
function forgetDeletedThread(threadId: string): void {
  activityLog.forgetThread(threadId);
  forgetThreadText(threadId);
}

/** Cascade-delete a thread's memories → messages → activity copies → unsaved Jira drafts → thread row within a tx, then
 *  re-activate the "main" thread if the deleted one was active. The FK from
 *  memories → messages is ON DELETE SET NULL, so the memories go first or stay
 *  unlinked. Lock order (`src/db/CLAUDE.md`, "Lock order"): the thread row, which
 *  the caller holds `FOR UPDATE`, its wiki turns, its messages. A wiki turn storing a message
 *  on it waits, so no message lands after the message delete and loses its
 *  thread to the row's `ON DELETE SET NULL`. `threadId` is the id the row
 *  returned, never the caller's: `activity_log` holds it as text. */
async function cascadeDeleteThread(
  tx: Sql,
  threadId: string,
  userId: string,
  botName: string,
  wasActive: boolean,
): Promise<void> {
  // Counted, so the ids stay in the database.
  await tx`
    SELECT count(*) FROM (
      SELECT 1 FROM wiki_discuss_turns WHERE thread_id = ${threadId} ORDER BY id FOR UPDATE
    ) locked
  `;
  await tx`
    SELECT count(*) FROM (
      SELECT 1 FROM messages WHERE thread_id = ${threadId} ORDER BY created_at, id FOR UPDATE
    ) locked
  `;
  // Cascade: memories → messages → activity copies → Jira drafts → thread
  await tx`
    DELETE FROM memories
    WHERE source_message_id IN (SELECT id FROM messages WHERE thread_id = ${threadId})
  `;
  await tx`DELETE FROM messages WHERE thread_id = ${threadId}`;
  // By the thread id the row carries (in the case the web client sent it), never
  // by text. A row written before it carried one stays until the retention window takes it.
  await tx`
    WITH old AS (
      SELECT id FROM activity_log
      WHERE type IN ('message_in', 'message_out') AND lower(metadata->>'threadId') = ${threadId}
      ORDER BY created_at, id
      FOR UPDATE
    )
    DELETE FROM activity_log a USING old WHERE a.id = old.id
  `;
  // `saved_at IS NULL` is the whole rule for which drafts go with their thread.
  // `createJiraDraft` locks the thread, so none is added after this.
  await tx`
    WITH old AS (
      SELECT id FROM jira_drafts
      WHERE thread_id = ${threadId} AND saved_at IS NULL
      ORDER BY created_at, id
      FOR UPDATE
    )
    DELETE FROM jira_drafts d USING old WHERE d.id = old.id
  `;
  await tx`DELETE FROM threads WHERE id = ${threadId}`;

  // If deleted thread was active, activate main thread within the same transaction
  if (wasActive) {
    await tx`
      INSERT INTO threads (user_id, bot_name, name, is_active)
      VALUES (${userId}, ${botName}, 'main', true)
      ON CONFLICT (user_id, bot_name, name) DO UPDATE
        SET is_active = true
    `;
  }
}

/** Delete a thread by name, including its messages, associated memories and unsaved Jira drafts.
 *  Cannot delete the "main" thread. If the deleted thread was active, switches to main. */
export async function deleteThread(userId: string, botName: string, name: string): Promise<boolean> {
  const sql = getDb();
  const normalized = name.toLowerCase().trim();

  if (normalized === "main") {
    return false; // Cannot delete the default thread
  }

  const deletedId = await sql.begin(async (_tx) => {
    const tx = _tx as unknown as Sql;

    // Find the thread. A wiki thread is skipped: `/deltopic` names chat topics only.
    const [target] = await tx`
      SELECT id, is_active FROM threads
      WHERE user_id = ${userId} AND bot_name = ${botName} AND name = ${normalized} AND kind <> 'wiki'
      FOR UPDATE
    `;

    if (!target) return null;

    await cascadeDeleteThread(tx, target.id as string, userId, botName, target.is_active as boolean);

    return target.id as string;
  });
  if (deletedId === null) return false;
  forgetDeletedThread(deletedId);
  return true;
}

/** Delete a thread by ID, including its messages, associated memories and unsaved Jira drafts.
 *  Returns the deleted thread info, or null if not found / is main. */
export async function deleteThreadById(threadId: string): Promise<Thread | null> {
  const sql = getDb();

  const deleted = await sql.begin(async (_tx) => {
    const tx = _tx as unknown as Sql;

    const [target] = await tx`
      SELECT * FROM threads WHERE id = ${threadId} FOR UPDATE
    `;

    if (!target) return null;
    if ((target.name as string) === "main") return null;

    const thread = rowToThread(target);

    await cascadeDeleteThread(tx, thread.id, thread.userId, thread.botName, target.is_active as boolean);

    return thread;
  });
  if (deleted) forgetDeletedThread(deleted.id);
  return deleted;
}

/** The longest thread name `createThread` and `switchThread` accept. */
export const THREAD_NAME_MAX = 50;

/** The live wiki thread of a page, or null. */
export async function getLiveWikiThread(userId: string, botName: string, wiki: string, relPath: string): Promise<Thread | null> {
  const [row] = await getDb()`
    SELECT * FROM threads
    WHERE user_id = ${userId} AND bot_name = ${botName} AND kind = 'wiki'
      AND wiki = ${wiki} AND rel_path = ${relPath} AND closed_at IS NULL
  `;
  return row ? rowToThread(row) : null;
}

/** A page's closed wiki threads, newest first («Earlier discussions»), at
 *  most `limit` of them when given. */
export async function listClosedWikiThreads(userId: string, botName: string, wiki: string, relPath: string, limit?: number): Promise<Thread[]> {
  const rows = await getDb()`
    SELECT * FROM threads
    WHERE user_id = ${userId} AND bot_name = ${botName} AND kind = 'wiki'
      AND wiki = ${wiki} AND rel_path = ${relPath} AND closed_at IS NOT NULL
    ORDER BY closed_at DESC, id
    LIMIT ${limit ?? null}
  `;
  return rows.map(rowToThread);
}

/** How many closed wiki threads the page has for this user and bot. */
export async function countClosedWikiThreads(userId: string, botName: string, wiki: string, relPath: string): Promise<number> {
  const [row] = await getDb()`
    SELECT count(*)::int AS n FROM threads
    WHERE user_id = ${userId} AND bot_name = ${botName} AND kind = 'wiki'
      AND wiki = ${wiki} AND rel_path = ${relPath} AND closed_at IS NOT NULL
  `;
  return (row?.n as number) ?? 0;
}

/**
 * The page's live wiki thread, created when there is none (Discuss v2). Never
 * active and never switched to. Not built on `createThread`, whose
 * `ON CONFLICT … DO UPDATE` would hand back any thread of the same name: its
 * own `INSERT … ON CONFLICT DO NOTHING`, and on no row first the live thread
 * on the partial key (a concurrent request created it, so both get the same
 * thread), and only when there is none a retry with a short id suffix (a chat
 * thread or a closed wiki thread holds the name). `nameFor(suffix)` returns the
 * name for a suffix, at most {@link THREAD_NAME_MAX} units; it is stored
 * lowercased, as `/topic` expects.
 */
export async function getOrCreateWikiThread(
  userId: string,
  botName: string,
  wiki: string,
  relPath: string,
  nameFor: (suffix: string) => string,
): Promise<Thread> {
  return getOrCreateWikiThreadOn({ relPath }, userId, botName, wiki, nameFor);
}

/** The live trace thread of a key (Discuss v2 PR 6), or null. */
export async function getLiveWikiTraceThread(userId: string, botName: string, wiki: string, traceKey: string): Promise<Thread | null> {
  const [row] = await getDb()`
    SELECT * FROM threads
    WHERE user_id = ${userId} AND bot_name = ${botName} AND kind = 'wiki'
      AND wiki = ${wiki} AND trace_key = ${traceKey} AND closed_at IS NULL
  `;
  return row ? rowToThread(row) : null;
}

/** A key's live trace thread, created when there is none: {@link getOrCreateWikiThread}'s
 *  race rules on the trace key's partial index (`rel_path` NULL). */
export async function getOrCreateWikiTraceThread(
  userId: string,
  botName: string,
  wiki: string,
  traceKey: string,
  nameFor: (suffix: string) => string,
): Promise<Thread> {
  return getOrCreateWikiThreadOn({ traceKey }, userId, botName, wiki, nameFor);
}

async function getOrCreateWikiThreadOn(
  on: { relPath: string } | { traceKey: string },
  userId: string,
  botName: string,
  wiki: string,
  nameFor: (suffix: string) => string,
): Promise<Thread> {
  const sql = getDb();
  const relPath = "relPath" in on ? on.relPath : null;
  const traceKey = "traceKey" in on ? on.traceKey : null;
  const liveNow = () => (relPath !== null ? getLiveWikiThread(userId, botName, wiki, relPath) : getLiveWikiTraceThread(userId, botName, wiki, traceKey!));
  const live = await liveNow();
  if (live) return live;
  for (let attempt = 0; attempt < 5; attempt++) {
    const suffix = attempt === 0 ? "" : ` #${randomBytes(2).toString("hex")}`;
    const name = nameFor(suffix).toLowerCase().trim();
    if (!name || name.length > THREAD_NAME_MAX || /[\n\r\t]/.test(name)) throw new Error(`bad wiki thread name ${JSON.stringify(name)}`);
    const [row] = await sql`
      INSERT INTO threads (user_id, bot_name, name, is_active, kind, wiki, rel_path, trace_key)
      VALUES (${userId}, ${botName}, ${name}, false, 'wiki', ${wiki}, ${relPath}, ${traceKey})
      ON CONFLICT DO NOTHING
      RETURNING *
    `;
    if (row) return rowToThread(row);
    const again = await liveNow();
    if (again) return again;
  }
  throw new Error(`could not create a wiki thread for ${wiki}/${relPath ?? `trace ${traceKey}`}`);
}

/** «Start over»: close a live wiki thread. True when it was live. */
export async function closeWikiThread(threadId: string): Promise<boolean> {
  const rows = await getDb()`
    UPDATE threads SET closed_at = now()
    WHERE id = ${threadId} AND kind = 'wiki' AND closed_at IS NULL
    RETURNING id
  `;
  return rows.length > 0;
}
