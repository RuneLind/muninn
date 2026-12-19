import { assertRetentionWindow, deleteInBatches, type BatchedDeleteOption } from "./batched-delete.ts";

/**
 * The chat-text deletes behind `CHAT_TEXT_RETENTION_DAYS`, run hourly by
 * `src/scheduler/retention-cleanup.ts`, each oldest first in batches. What each
 * reference to a deleted message does is in `src/db/CLAUDE.md`, "Chat-text retention".
 *
 * Messages and activity rows are locked oldest first before any is deleted, the
 * order `cascadeDeleteThread` takes them in, so the two wait for each other
 * instead of deadlocking.
 */

/** Every message: chat, wiki Discuss, proactive and peer rows, with or without a
 *  thread. No index on `created_at` alone: the scan measured 20 ms on 200k rows. */
export async function cleanupOldMessages(retentionDays: number, opts: BatchedDeleteOption = {}): Promise<number> {
  assertRetentionWindow("cleanupOldMessages", retentionDays);
  return deleteInBatches(opts, (sql, limit) => sql`
    WITH old AS (
      SELECT id FROM messages
      WHERE created_at < NOW() - make_interval(days => ${retentionDays})
      ORDER BY created_at, id
      LIMIT ${limit}
      FOR UPDATE
    )
    DELETE FROM messages m USING old WHERE m.id = old.id
  `);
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
    DELETE FROM jira_drafts WHERE id IN (
      SELECT id FROM jira_drafts
      WHERE created_at < NOW() - make_interval(days => ${retentionDays})
      ORDER BY created_at
      LIMIT ${limit}
    )
  `);
}
