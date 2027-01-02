import { assertRetentionWindow, deleteInBatches, type BatchedDeleteOption } from "./batched-delete.ts";

/**
 * The chat-text deletes behind `CHAT_TEXT_RETENTION_DAYS`, run hourly by
 * `src/scheduler/retention-cleanup.ts`, each oldest first in batches. What each
 * reference to a deleted message does is in `src/db/CLAUDE.md`, "Chat-text retention".
 *
 * Lock order, shared with `cascadeDeleteThread` and the Discuss turn writes
 * (`src/db/CLAUDE.md`, "Lock order"): the turns first, by id, then the messages,
 * oldest first. Activity rows and Jira drafts are locked oldest first too.
 */

/** Every message: chat, wiki Discuss, proactive and peer rows, with or without a
 *  thread. No index on `created_at` alone: the scan measured 20 ms on 200k rows.
 *  A row another delete takes meanwhile is not counted, which can end a run
 *  early; the next hourly one goes on. */
export async function cleanupOldMessages(retentionDays: number, opts: BatchedDeleteOption = {}): Promise<number> {
  assertRetentionWindow("cleanupOldMessages", retentionDays);
  return deleteInBatches(opts, async (sql, limit) => {
    const picked = await sql`
      SELECT id FROM messages
      WHERE created_at < NOW() - make_interval(days => ${retentionDays})
      ORDER BY created_at, id
      LIMIT ${limit}
    `;
    const ids = picked.map((r) => r.id as string);
    if (ids.length === 0) return { count: 0 };
    // Both links in ONE update: left to the two foreign keys, the second SET NULL
    // on a turn re-checks its thread and waits for a thread delete that waits here.
    await sql`
      WITH gone AS (SELECT unnest(${ids}::uuid[]) AS id), turns AS (
        SELECT id FROM wiki_discuss_turns
        WHERE user_message_id IN (SELECT id FROM gone) OR assistant_message_id IN (SELECT id FROM gone)
        ORDER BY id
        FOR NO KEY UPDATE
      )
      UPDATE wiki_discuss_turns w SET
        user_message_id = CASE WHEN w.user_message_id IN (SELECT id FROM gone) THEN NULL ELSE w.user_message_id END,
        assistant_message_id = CASE WHEN w.assistant_message_id IN (SELECT id FROM gone) THEN NULL ELSE w.assistant_message_id END
      FROM turns WHERE w.id = turns.id
    `;
    return sql`
      WITH old AS (
        SELECT id FROM messages WHERE id = ANY(${ids}::uuid[])
        ORDER BY created_at, id
        FOR UPDATE
      )
      DELETE FROM messages m USING old WHERE m.id = old.id
    `;
  });
}

/** The activity log's message copies. `system`, `error` and `slack_channel_post` rows stay. */
export async function cleanupOldMessageActivity(retentionDays: number, opts: BatchedDeleteOption = {}): Promise<number> {
  assertRetentionWindow("cleanupOldMessageActivity", retentionDays);
  return deleteInBatches(opts, (sql, limit) => sql`
    WITH old AS (
      SELECT id FROM activity_log
      WHERE type IN ('message_in', 'message_out')
        AND created_at < NOW() - make_interval(days => ${retentionDays})
      ORDER BY created_at, id
      LIMIT ${limit}
      FOR UPDATE
    )
    DELETE FROM activity_log a USING old WHERE a.id = old.id
  `);
}

/** By `created_at`, when the notes were written: a later save or status write
 *  moves `updated_at` and would extend the window. */
export async function cleanupOldJiraDrafts(retentionDays: number, opts: BatchedDeleteOption = {}): Promise<number> {
  assertRetentionWindow("cleanupOldJiraDrafts", retentionDays);
  return deleteInBatches(opts, (sql, limit) => sql`
    WITH old AS (
      SELECT id FROM jira_drafts
      WHERE created_at < NOW() - make_interval(days => ${retentionDays})
      ORDER BY created_at, id
      LIMIT ${limit}
      FOR UPDATE
    )
    DELETE FROM jira_drafts d USING old WHERE d.id = old.id
  `);
}
