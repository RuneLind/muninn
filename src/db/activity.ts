import { getDb } from "./client.ts";
import type { ActivityEvent, ActivityEventType, TimingMetadata } from "../types.ts";

interface SaveActivityParams {
  /** The event's id, so that the list sent after a restart names it as the open page does. */
  id?: string;
  /** When it happened, in epoch ms; without one, now. */
  timestamp?: number;
  type: ActivityEventType;
  userId?: string;
  username?: string;
  botName?: string;
  text: string;
  durationMs?: number;
  costUsd?: number;
  metadata?: TimingMetadata;
}

export async function saveActivity(params: SaveActivityParams): Promise<void> {
  const sql = getDb();
  await sql`
    INSERT INTO activity_log (id, type, user_id, bot_name, username, text, duration_ms, cost_usd, created_at, metadata)
    VALUES (${params.id ?? crypto.randomUUID()}, ${params.type}, ${params.userId ?? null}, ${params.botName ?? null}, ${params.username ?? null}, ${params.text}, ${params.durationMs ?? null}, ${params.costUsd ?? null}, ${params.timestamp === undefined ? sql`now()` : new Date(params.timestamp)}, ${
      // `sql.json(...)`, NOT `JSON.stringify(...)`: the string form is encoded a
      // SECOND time on its way into the jsonb column, so every row held a JSON
      // *string* scalar. Every `metadata->>'key'` query in
      // the codebase therefore matched nothing — `getActivityForJob`'s
      // `watcherId` lookup below, and `metadata->>'audit'`, which
      // `src/auth/audit.ts` documents as the way to find an admin-audit row.
      // Rows written BEFORE this fix were string scalars; migration
      // 074-activity-metadata-unmangle repairs them in place (the migration-033
      // shape, row by row so one unparseable payload cannot abort it). A row
      // whose inner text is not valid JSON is left as a string scalar — rare,
      // and the only case where a historical query still needs to parse.
      params.metadata ? sql.json(params.metadata as never) : null
    })
  `;
}

export async function getRecentActivity(limit = 50, botName?: string): Promise<ActivityEvent[]> {
  const sql = getDb();
  const rows = botName
    ? await sql`
      SELECT id, type, user_id, bot_name, username, text, duration_ms, cost_usd, metadata, created_at
      FROM activity_log
      WHERE bot_name = ${botName}
      ORDER BY created_at DESC
      LIMIT ${limit}
    `
    : await sql`
      SELECT id, type, user_id, bot_name, username, text, duration_ms, cost_usd, metadata, created_at
      FROM activity_log
      ORDER BY created_at DESC
      LIMIT ${limit}
    `;

  return rows
    .map(mapActivityRow)
    .reverse(); // chronological order
}

export async function getActivityForJob(
  jobId: string,
  jobName: string,
  limit = 30,
): Promise<ActivityEvent[]> {
  const sql = getDb();
  // Escape ILIKE wildcards in job name to prevent unintended pattern matching
  const escapedName = jobName.replace(/[%_]/g, "\\$&");
  const rows = await sql`
    SELECT id, type, user_id, bot_name, username, text, duration_ms, cost_usd, metadata, created_at
    FROM activity_log
    WHERE metadata->>'watcherId' = ${jobId}
       OR metadata->>'watcherName' = ${jobName}
       OR (type = 'system' AND text ILIKE ${"%" + escapedName + "%"})
    ORDER BY created_at DESC
    LIMIT ${limit}
  `;
  return rows.map(mapActivityRow).reverse();
}

function mapActivityRow(r: Record<string, unknown>): ActivityEvent {
  return {
    id: r.id as string,
    type: r.type as ActivityEventType,
    timestamp: new Date(r.created_at as string).getTime(),
    userId: (r.user_id as string) ?? undefined,
    username: (r.username as string) ?? undefined,
    botName: (r.bot_name as string) ?? undefined,
    text: r.text as string,
    durationMs: (r.duration_ms as number) ?? undefined,
    costUsd: r.cost_usd ? Number(r.cost_usd) : undefined,
    metadata: (r.metadata as Record<string, unknown>) ?? undefined,
  };
}
