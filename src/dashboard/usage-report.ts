/**
 * What `/usage` and `GET /api/usage` show: the four reads of
 * `src/db/usage-report.ts` plus the windows they cover. A read that fails is
 * `null` with its name in `errors`, so the page never shows it as a zero.
 */
import type { Config } from "../config.ts";
import {
  CONVERSATION_PAGE_SIZE,
  getActiveUsersPerWeek,
  getThumbsDownAnswers,
  getToolOutcomes,
  getTurnsPerDay,
  type ActiveUsersReport,
  type ToolOutcomesReport,
  type TurnsReport,
} from "../db/usage-report.ts";
import { getLog } from "../logging.ts";
import { loggedError } from "../observability/logged-error.ts";

const log = getLog("dashboard", "usage");

export interface UsageReport {
  generatedAt: number;
  /** Days a message is kept, or null when nothing deletes it. */
  messageDays: number | null;
  /** Days a trace is kept. */
  traceDays: number;
  users: ActiveUsersReport | null;
  turns: TurnsReport | null;
  /** `conversation` is the address of the page that shows it, null for an answer outside any thread. */
  thumbsDown: { total: number; answers: { botName: string; votedOn: string; conversation: string | null }[] } | null;
  tools: ToolOutcomesReport | null;
  errors: string[];
}

export const USAGE_DEPS = { getActiveUsersPerWeek, getTurnsPerDay, getThumbsDownAnswers, getToolOutcomes };
export type UsageDeps = typeof USAGE_DEPS;
export type UsageConfig = Pick<Config, "chatTextRetention" | "tracingRetentionDays">;

/** The address of a conversation's page, at the message on `position`. */
export function conversationHref(threadId: string, position: number): string {
  const page = Math.ceil(position / CONVERSATION_PAGE_SIZE);
  return `/usage/conversation/${threadId}${page > 1 ? `?page=${page}` : ""}#m${position}`;
}

export async function assembleUsageReport(config: UsageConfig, deps: UsageDeps = USAGE_DEPS, nowMs = Date.now()): Promise<UsageReport> {
  const errors: string[] = [];
  const read = async <T>(name: string, fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch (err) {
      log.error("Usage page: the {name} read failed: {error}", { name, error: loggedError(err) });
      errors.push(name);
      return null;
    }
  };
  // One after the other: the pool has five connections, and chat turns use it too.
  const users = await read("users", () => deps.getActiveUsersPerWeek(nowMs));
  const turns = await read("turns", () => deps.getTurnsPerDay(nowMs));
  const votes = await read("thumbsDown", () => deps.getThumbsDownAnswers());
  const tools = await read("tools", () => deps.getToolOutcomes(nowMs));
  return {
    generatedAt: nowMs,
    messageDays: config.chatTextRetention.days,
    traceDays: config.tracingRetentionDays,
    users,
    turns,
    thumbsDown: votes && {
      total: votes.total,
      answers: votes.answers.map(({ botName, votedOn, threadId, position }) => ({ botName, votedOn, conversation: threadId && conversationHref(threadId, position) })),
    },
    tools,
    errors,
  };
}
