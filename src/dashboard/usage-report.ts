/**
 * What `/usage` and `GET /api/usage` show: the four reads of
 * `src/db/usage-report.ts` plus the windows they cover. A read that fails is
 * `null` with its name in `errors`, so the page never shows it as a zero.
 */
import type { Config } from "../config.ts";
import {
  getActiveUsersPerWeek,
  getThumbsDownAnswers,
  getToolOutcomes,
  getTurnsPerDay,
  type ActiveUsersReport,
  type ToolOutcomesReport,
  type TurnsReport,
} from "../db/usage-report.ts";
import { getLog } from "../logging.ts";

const log = getLog("dashboard", "usage");
const LINE_MAX = 160;

export interface ThumbsDownRow {
  messageId: string;
  botName: string;
  votedAt: number;
  question: string | null;
  answer: string;
  proactive: boolean;
  /** The page that shows the answer in its thread; null when it has none. */
  href: string | null;
}
export interface UsageReport {
  generatedAt: number;
  /** Days a message is kept, or null when nothing deletes it. */
  messageDays: number | null;
  /** Days a trace is kept. */
  traceDays: number;
  users: ActiveUsersReport | null;
  turns: TurnsReport | null;
  thumbsDown: { total: number; answers: ThumbsDownRow[] } | null;
  tools: ToolOutcomesReport | null;
  errors: string[];
}

export const USAGE_DEPS = { getActiveUsersPerWeek, getTurnsPerDay, getThumbsDownAnswers, getToolOutcomes };
export type UsageDeps = typeof USAGE_DEPS;
export type UsageConfig = Pick<Config, "chatTextRetention" | "tracingRetentionDays">;

/** The first line with text in it, without a heading mark or an HTML comment. */
export function firstLine(text: string): string {
  const line = text.replace(/<!--[\s\S]*?-->/g, "").split("\n").map((l) => l.trim().replace(/^#+\s+/, "")).find((l) => l !== "") ?? "";
  const chars = [...line];
  return chars.length > LINE_MAX ? `${chars.slice(0, LINE_MAX).join("").trimEnd()}…` : line;
}

export function thumbsDownHref(messageId: string): string {
  return `/usage/thumbs-down/${encodeURIComponent(messageId)}#voted`;
}

export async function assembleUsageReport(config: UsageConfig, deps: UsageDeps = USAGE_DEPS, nowMs = Date.now()): Promise<UsageReport> {
  const errors: string[] = [];
  const read = async <T>(name: string, fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch (err) {
      log.error("Usage page: the {name} read failed: {error}", { name, error: err instanceof Error ? err.message : String(err) });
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
      answers: votes.answers.map(({ hasThread, ...a }) => ({
        ...a,
        question: a.question === null ? null : firstLine(a.question),
        answer: firstLine(a.answer),
        href: hasThread ? thumbsDownHref(a.messageId) : null,
      })),
    },
    tools,
    errors,
  };
}
