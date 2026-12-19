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
  type ThumbsDownReport,
  type ToolOutcomesReport,
  type TurnsReport,
} from "../db/usage-report.ts";
import { getLog } from "../logging.ts";
import { EXPLAIN_QUESTION, STATUS_ASK_QUESTION } from "../wiki/discuss-bounds.ts";
import { TRACE_SUMMARY_QUESTION } from "./views/components/wiki-key-trace-model.ts";
import { FOLLOW_QUESTION, PAGE_PUT_QUESTION, PUT_QUESTION } from "./views/components/wiki-selection-menu-model.ts";

const log = getLog("dashboard", "usage");
const LINE_MAX = 160;

export interface UsageReport {
  generatedAt: number;
  /** Days a message is kept, or null when nothing deletes it. */
  messageDays: number | null;
  /** Days a trace is kept. */
  traceDays: number;
  users: ActiveUsersReport | null;
  turns: TurnsReport | null;
  thumbsDown: ThumbsDownReport | null;
  tools: ToolOutcomesReport | null;
  errors: string[];
}

export const USAGE_DEPS = { getActiveUsersPerWeek, getTurnsPerDay, getThumbsDownAnswers, getToolOutcomes };
export type UsageDeps = typeof USAGE_DEPS;
export type UsageConfig = Pick<Config, "chatTextRetention" | "tracingRetentionDays">;

/** The questions a Discuss button sends or fills in: the turn row holds them as its question. */
const BUTTON_QUESTIONS = new Set([EXPLAIN_QUESTION, FOLLOW_QUESTION, PUT_QUESTION, PAGE_PUT_QUESTION, STATUS_ASK_QUESTION, TRACE_SUMMARY_QUESTION]);

/** A message as its reader saw it, without HTML comments. */
const visible = (text: string): string => text.replace(/<!--[\s\S]*?-->/g, "").trim();

/** The first line with text in it, without a heading mark. */
export function firstLine(text: string): string {
  const line = text.split("\n").map((l) => l.trim().replace(/^#+\s+/, "")).find((l) => l !== "") ?? "";
  const chars = [...line];
  return chars.length > LINE_MAX ? `${chars.slice(0, LINE_MAX).join("").trimEnd()}…` : line;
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
      answers: votes.answers.map((a) => ({
        ...a,
        answer: visible(a.answer),
        ...(a.question === null ? {} : BUTTON_QUESTIONS.has(a.question) ? { question: null, noQuestion: "composed" as const } : { question: visible(a.question) }),
      })),
    },
    tools,
    errors,
  };
}
