import type { Sql } from "postgres";
import { getDb } from "./client.ts";
import type { ScheduledTask, TaskType, Platform } from "../types.ts";
import { remindersReach } from "../utils/chat-notice.ts";

interface SaveScheduledTaskParams {
  userId: string;
  botName: string;
  title: string;
  taskType: TaskType;
  prompt?: string | null;
  scheduleHour: number;
  scheduleMinute?: number;
  scheduleDays?: number[] | null;
  scheduleIntervalMs?: number | null;
  timezone?: string;
  platform?: Platform;
}

export async function saveScheduledTask(
  params: SaveScheduledTaskParams,
): Promise<string> {
  const sql = getDb();
  const nextRunAt = computeNextRunFromParams(params);

  const [row] = await sql`
    INSERT INTO scheduled_tasks (
      user_id, bot_name, title, task_type, prompt,
      schedule_hour, schedule_minute, schedule_days,
      schedule_interval_ms, timezone, platform, next_run_at
    )
    VALUES (
      ${params.userId},
      ${params.botName},
      ${params.title},
      ${params.taskType},
      ${params.prompt ?? null},
      ${params.scheduleHour},
      ${params.scheduleMinute ?? 0},
      ${params.scheduleDays ?? null},
      ${params.scheduleIntervalMs ?? null},
      ${params.timezone ?? "Europe/Oslo"},
      ${params.platform ?? "telegram"},
      ${nextRunAt}
    )
    RETURNING id
  `;
  return row!.id;
}

export async function getScheduledTasksForUser(
  userId: string,
  botName?: string,
): Promise<ScheduledTask[]> {
  const sql = getDb();
  const rows = botName
    ? await sql`
      SELECT * FROM scheduled_tasks
      WHERE user_id = ${userId} AND bot_name = ${botName} AND enabled = true
      ORDER BY schedule_hour, schedule_minute
    `
    : await sql`
      SELECT * FROM scheduled_tasks
      WHERE user_id = ${userId} AND enabled = true
      ORDER BY schedule_hour, schedule_minute
    `;
  return rows.map(mapRow);
}

export async function getTasksDueNow(botName?: string): Promise<ScheduledTask[]> {
  const sql = getDb();
  const rows = botName
    ? await sql`
      SELECT * FROM scheduled_tasks
      WHERE bot_name = ${botName} AND enabled = true
        AND (platform = 'telegram' OR platform IS NULL)
        AND next_run_at IS NOT NULL
        AND next_run_at <= now()
      ORDER BY next_run_at ASC
    `
    : await sql`
      SELECT * FROM scheduled_tasks
      WHERE enabled = true
        AND (platform = 'telegram' OR platform IS NULL)
        AND next_run_at IS NOT NULL
        AND next_run_at <= now()
      ORDER BY next_run_at ASC
    `;
  return rows.map(mapRow);
}

export async function updateTaskLastRun(task: ScheduledTask): Promise<void> {
  const sql = getDb();
  const nextRunAt = computeNextRun(task);
  await sql`
    UPDATE scheduled_tasks
    SET last_run_at = now(), next_run_at = ${nextRunAt}
    WHERE id = ${task.id}
  `;
}

export async function getAllScheduledTasks(botName?: string): Promise<ScheduledTask[]> {
  const sql = getDb();
  const rows = botName
    ? await sql`
      SELECT * FROM scheduled_tasks
      WHERE bot_name = ${botName}
      ORDER BY enabled DESC, schedule_hour, schedule_minute
    `
    : await sql`
      SELECT * FROM scheduled_tasks
      ORDER BY enabled DESC, schedule_hour, schedule_minute
    `;
  return rows.map(mapRow);
}

export async function disableTask(id: string): Promise<void> {
  const sql = getDb();
  await sql`UPDATE scheduled_tasks SET enabled = false WHERE id = ${id}`;
}

export async function enableTask(id: string): Promise<void> {
  const sql = getDb();
  await sql`UPDATE scheduled_tasks SET enabled = true WHERE id = ${id}`;
}

export async function getScheduledTaskById(id: string): Promise<ScheduledTask | null> {
  const sql = getDb();
  const [row] = await sql`SELECT * FROM scheduled_tasks WHERE id = ${id}`;
  return row ? mapRow(row) : null;
}

export async function deleteTask(id: string): Promise<void> {
  const sql = getDb();
  await sql`DELETE FROM scheduled_tasks WHERE id = ${id}`;
}

/**
 * An enabled row with this title and type, one whose reminders go out before any other. From a
 * `platform` no reminder reaches, every row is searched; from Telegram only those that go out there.
 */
export async function findSimilarTask(
  userId: string,
  botName: string,
  title: string,
  taskType: TaskType,
  platform?: Platform,
): Promise<ScheduledTask | null> {
  const sql = getDb();
  const rows = await sql`
    SELECT * FROM scheduled_tasks
    WHERE user_id = ${userId}
      AND bot_name = ${botName}
      AND LOWER(title) = LOWER(${title})
      AND task_type = ${taskType}
      AND enabled = true
      AND (platform = 'telegram' OR platform IS NULL OR ${!remindersReach(platform)})
    ORDER BY (platform = 'telegram' OR platform IS NULL) DESC, created_at
    LIMIT 1
  `;
  return rows.length > 0 ? mapRow(rows[0]!) : null;
}

interface TaskChange {
  title?: string;
  scheduleHour?: number;
  scheduleMinute?: number;
  scheduleDays?: number[] | null;
  scheduleIntervalMs?: number | null;
  enabled?: boolean;
  prompt?: string | null;
  timezone?: string;
}

/**
 * Changes an enabled row by what `plan` makes of it as it is now. The row is locked from that
 * read to the write, so neither side overwrites the other. Null when it is gone or switched off.
 */
export async function changeEnabledTask(
  id: string,
  plan: (current: ScheduledTask) => TaskChange,
): Promise<{ before: ScheduledTask; after: ScheduledTask } | null> {
  return await getDb().begin(async (_tx) => {
    const tx = _tx as unknown as Sql;
    const [row] = await tx`SELECT * FROM scheduled_tasks WHERE id = ${id} AND enabled = true FOR UPDATE`;
    if (!row) return null;
    const before = mapRow(row);
    const change = plan(before);
    if (Object.keys(change).length === 0) return { before, after: before };
    return { before, after: (await updateScheduledTask(id, change, tx))! };
  });
}

/** The updated row, or null when no row has the id. A changed time, day, interval or time zone recomputes `next_run_at`. */
export async function updateScheduledTask(id: string, data: TaskChange, sql: Sql = getDb()): Promise<ScheduledTask | null> {
  const updateObj: Record<string, unknown> = {};
  const cols: string[] = [];
  if (data.title !== undefined) { updateObj.title = data.title; cols.push("title"); }
  if (data.scheduleHour !== undefined) { updateObj.schedule_hour = data.scheduleHour; cols.push("schedule_hour"); }
  if (data.scheduleMinute !== undefined) { updateObj.schedule_minute = data.scheduleMinute; cols.push("schedule_minute"); }
  if (data.scheduleDays !== undefined) { updateObj.schedule_days = data.scheduleDays; cols.push("schedule_days"); }
  if (data.scheduleIntervalMs !== undefined) { updateObj.schedule_interval_ms = data.scheduleIntervalMs; cols.push("schedule_interval_ms"); }
  if (data.enabled !== undefined) { updateObj.enabled = data.enabled; cols.push("enabled"); }
  if (data.prompt !== undefined) { updateObj.prompt = data.prompt; cols.push("prompt"); }
  if (data.timezone !== undefined) { updateObj.timezone = data.timezone; cols.push("timezone"); }

  if (cols.length === 0) {
    const [row] = await sql`SELECT * FROM scheduled_tasks WHERE id = ${id}`;
    return row ? mapRow(row) : null;
  }

  // If schedule fields changed, fetch current row to merge and compute next_run_at in one UPDATE
  const scheduleChanged = data.scheduleHour !== undefined || data.scheduleMinute !== undefined
    || data.scheduleDays !== undefined || data.scheduleIntervalMs !== undefined || data.timezone !== undefined;

  if (scheduleChanged) {
    const [current] = await sql`SELECT * FROM scheduled_tasks WHERE id = ${id}`;
    if (!current) return null;
    const merged = mapRow({ ...current, ...Object.fromEntries(cols.map((c) => [c, updateObj[c]])) });
    const nextRunAt = computeNextRun(merged);
    updateObj.next_run_at = nextRunAt;
    cols.push("next_run_at");
  }

  const [row] = await sql`
    UPDATE scheduled_tasks SET ${sql(updateObj, ...cols)}
    WHERE id = ${id}
    RETURNING *
  `;
  return row ? mapRow(row) : null;
}

/**
 * Compute the next run time for a task.
 * Two modes:
 * - Interval-style: next = now + interval_ms
 * - Cron-style: next occurrence of hour:minute on matching day
 */
export function computeNextRun(task: ScheduledTask): Date {
  if (task.scheduleIntervalMs) {
    return new Date(Date.now() + task.scheduleIntervalMs);
  }
  return computeNextCronRun(
    task.scheduleHour,
    task.scheduleMinute,
    task.scheduleDays,
    task.timezone,
  );
}

function computeNextRunFromParams(params: SaveScheduledTaskParams): Date {
  if (params.scheduleIntervalMs) {
    // For interval tasks, first run at specified hour:minute today or tomorrow
    return computeNextCronRun(
      params.scheduleHour,
      params.scheduleMinute ?? 0,
      null, // first run ignores days filter
      params.timezone ?? "Europe/Oslo",
    );
  }
  return computeNextCronRun(
    params.scheduleHour,
    params.scheduleMinute ?? 0,
    params.scheduleDays ?? null,
    params.timezone ?? "Europe/Oslo",
  );
}

function computeNextCronRun(
  hour: number,
  minute: number,
  days: number[] | null,
  timezone: string,
): Date {
  // Get current date parts in the task's timezone
  const now = new Date();
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(now).map((p) => [p.type, p.value]),
  );
  const nowHour = Number(parts.hour);
  const nowMinute = Number(parts.minute);

  // Start with today's date in the target timezone
  let year = Number(parts.year);
  let month = Number(parts.month);
  let day = Number(parts.day);

  // If the target time already passed today, move to tomorrow
  if (nowHour > hour || (nowHour === hour && nowMinute >= minute)) {
    const tmp = new Date(year, month - 1, day + 1);
    year = tmp.getFullYear();
    month = tmp.getMonth() + 1;
    day = tmp.getDate();
  }

  // If days filter is set, find the next matching day
  if (days && days.length > 0) {
    for (let i = 0; i < 7; i++) {
      const tmp = new Date(year, month - 1, day);
      if (days.includes(tmp.getDay())) break;
      const next = new Date(year, month - 1, day + 1);
      year = next.getFullYear();
      month = next.getMonth() + 1;
      day = next.getDate();
    }
  }

  // Build an ISO-like string and parse it as the target timezone
  // Format: "YYYY-MM-DDTHH:MM:00" interpreted in the given timezone
  const dateStr = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00`;

  // Use a reliable method: compute UTC offset for the target date/timezone
  // by comparing the formatted date in UTC vs the target timezone
  const candidateApprox = new Date(dateStr + "Z"); // treat as UTC initially
  const utcStr = candidateApprox.toLocaleString("en-US", { timeZone: "UTC" });
  const tzStr = candidateApprox.toLocaleString("en-US", { timeZone: timezone });
  const offsetMs = new Date(utcStr).getTime() - new Date(tzStr).getTime();

  return new Date(candidateApprox.getTime() + offsetMs);
}

function mapRow(r: Record<string, any>): ScheduledTask {
  return {
    id: r.id,
    userId: r.user_id,
    botName: r.bot_name ?? "jarvis",
    title: r.title,
    taskType: r.task_type as TaskType,
    prompt: r.prompt ?? null,
    scheduleHour: r.schedule_hour,
    scheduleMinute: r.schedule_minute,
    scheduleDays: r.schedule_days ?? null,
    scheduleIntervalMs: r.schedule_interval_ms
      ? Number(r.schedule_interval_ms)
      : null,
    timezone: r.timezone,
    platform: (r.platform ?? "telegram") as Platform,
    enabled: r.enabled,
    lastRunAt: r.last_run_at ? new Date(r.last_run_at).getTime() : null,
    nextRunAt: r.next_run_at ? new Date(r.next_run_at).getTime() : null,
    createdAt: new Date(r.created_at).getTime(),
    updatedAt: new Date(r.updated_at).getTime(),
  };
}
