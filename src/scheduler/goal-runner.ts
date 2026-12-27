import type { Api } from "grammy";
import type { Config } from "../config.ts";
import type { BotConfig } from "../bots/config.ts";
import type { Goal } from "../types.ts";
import {
  getGoalById,
  updateGoalReminderSentAt,
  updateGoalCheckedAt,
} from "../db/goals.ts";
import { activityLog } from "../observability/activity-log.ts";
import { agentStatus, setConnectorInfo } from "../observability/agent-status.ts";
import {
  backendConnector,
  callHaikuMessageWithFallback,
  type HaikuMessageResult,
  type HaikuMessageUsage,
} from "../ai/haiku-direct.ts";
import { saveMessage } from "../db/messages.ts";
import { getActiveThreadId } from "../db/threads.ts";
import { sendTelegramMarkdown } from "../bot/telegram-send.ts";
import { Tracer } from "../tracing/index.ts";
import { finishAgentRunTrace } from "../tracing/agent-run-trace.ts";
import { getLog } from "../logging.ts";
import { loggedError, loggedTitle } from "../observability/logged-error.ts";

const log = getLog("scheduler", "goal-runner");

/** Root-span meta for a goal Haiku run. Goal reminder/check-in prompts are short,
 *  TOOL-LESS Haiku calls routed through the Haiku router
 *  ({@link callHaikuMessageWithFallback}), so the honest connector is the ACTUAL
 *  backend that ran (cli/anthropic/copilot) — stamped from `usage.backend`, no
 *  longer the hardcoded `"claude-cli"`. The read-side `connectorLabel` maps those
 *  backend ids to Claude Code / Anthropic API / Copilot SDK. `model`/tokens come
 *  from the router result; a router error returns the fallback with `usage: null`,
 *  so we stamp only the status (the root row stays blank-backend, as before). */
function goalRunMeta(usage: HaikuMessageUsage | null): Record<string, unknown> {
  if (!usage) return {};
  return {
    ...(usage.backend ? { connector: backendConnector(usage.backend) } : {}),
    model: usage.model,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    ...(usage.numTurns != null ? { numTurns: usage.numTurns } : {}),
    ...(usage.costUsd != null ? { costUsd: usage.costUsd } : {}),
  };
}

interface GoalSend {
  span: "goal_reminder" | "goal_checkin";
  source: "goal:reminder" | "goal:checkin";
  label: string;
  generate: typeof generateReminderMessage;
  stamp: (goalId: string) => Promise<void>;
  /** The goal's stamp as this tick read it. */
  stampedAt: (goal: Goal) => number | null;
}
const REMINDER: GoalSend = {
  span: "goal_reminder", source: "goal:reminder", label: "Goal reminder",
  generate: (...args) => generateReminderMessage(...args),
  stamp: (goalId) => updateGoalReminderSentAt(goalId), stampedAt: (goal) => goal.reminderSentAt,
};
const CHECKIN: GoalSend = {
  span: "goal_checkin", source: "goal:checkin", label: "Goal check-in",
  generate: (...args) => generateCheckinMessage(...args),
  stamp: (goalId) => updateGoalCheckedAt(goalId), stampedAt: (goal) => goal.lastCheckedAt,
};

/** Messages that are out while the stamp of their goal failed, each with the goal as it was before:
 *  as long as it still has that stamp and its owner has not edited it, the next tick writes the stamp
 *  and sends nothing. */
const unstamped = new Map<string, { goal: Goal }>();

/** Whether this message is out already. Then its stamp is tried again. */
async function sentBefore(kind: GoalSend, goal: Goal, tag: string): Promise<boolean> {
  const key = `${kind.source} ${goal.id}`;
  const before = unstamped.get(key);
  if (!before) return false;
  // Another stamp: the write took effect although it failed here, and the goal is due anew.
  // Another text: an edit that forgetChangedGoals could not read.
  if (kind.stampedAt(before.goal) !== kind.stampedAt(goal) || ownerText(before.goal) !== ownerText(goal)) {
    unstamped.delete(key);
    return false;
  }
  await stampSent(kind, goal, tag);
  return true;
}

/** Never throws: Telegram has the message, so an error here must not lead to a second one. Returns it as text. */
async function stampSent(kind: GoalSend, goal: Goal, tag: string): Promise<string | undefined> {
  const key = `${kind.source} ${goal.id}`;
  unstamped.set(key, { goal });
  try {
    await kind.stamp(goal.id);
    unstamped.delete(key);
  } catch (err) {
    log.error("{label} sent, but its goal {goalId} could not be stamped, will try again: {error}", { botName: tag, label: kind.label, goalId: goal.id, error: loggedError(err) });
    return `sent, but not stamped: ${errText(err)}`;
  }
}

export async function runGoalRemindersFromList(api: Api, config: Config, botConfig: BotConfig, reminders: Goal[]): Promise<void> {
  for (const goal of reminders) {
    if (!(await sentBefore(REMINDER, goal, botConfig.name))) await sendGoalMessage(REMINDER, api, config, botConfig, goal);
  }
}

const CHECKIN_WAITS_MIN = [5, 15, 45, 60];
/** Check-ins that failed: how often in a row, and when to try again. In memory: a stamp in the row
 *  would cost the goal its check-in for days after one network error. */
const failedCheckins = new Map<string, { goal: Goal; failures: number; retryAt: number }>();

const ownerText = (goal: Goal) => JSON.stringify([goal.title, goal.description, goal.deadline, goal.tags]);

/** Forget what is remembered about this bot's goals that are gone, done or edited since: it would hide
 *  a later message. Never throws: the rest of the tick does not depend on it. */
export async function forgetChangedGoals(botName: string): Promise<void> {
  try {
    for (const remembered of [failedCheckins, unstamped]) {
      for (const [key, { goal }] of remembered) {
        if (goal.botName !== botName) continue;
        const row = await getGoalById(goal.id);
        if (row?.status !== "active" || ownerText(row) !== ownerText(goal)) remembered.delete(key);
      }
    }
  } catch (err) {
    log.error("Could not read the remembered goals, will try again: {error}", { botName, error: loggedError(err) });
  }
}

/** The goals whose check-in failed a short while ago. The query leaves them out, or five of them
 *  would fill its list and nobody else would get a check-in. A wait longer than the longest one
 *  means that the clock was set back, so it counts as over. */
export function waitingCheckins(): string[] {
  const now = Date.now();
  const latest = now + CHECKIN_WAITS_MIN.at(-1)! * 60_000;
  return [...failedCheckins].filter(([, f]) => f.retryAt > now && f.retryAt <= latest).map(([goalId]) => goalId);
}

/** One check-in, to the first stale goal. When it fails, the next tick's list is without that goal. */
export async function runGoalCheckinsFromList(api: Api, config: Config, botConfig: BotConfig, staleGoals: Goal[]): Promise<void> {
  for (const goal of staleGoals) {
    if (await sentBefore(CHECKIN, goal, botConfig.name)) continue;
    if (await sendGoalMessage(CHECKIN, api, config, botConfig, goal)) {
      failedCheckins.delete(goal.id);
    } else {
      const failures = (failedCheckins.get(goal.id)?.failures ?? 0) + 1;
      const wait = CHECKIN_WAITS_MIN[Math.min(failures, CHECKIN_WAITS_MIN.length) - 1]!;
      failedCheckins.set(goal.id, { goal, failures, retryAt: Date.now() + wait * 60_000 });
    }
    return;
  }
}

/** Generate and send one goal's message. False when it did not get out. */
async function sendGoalMessage(kind: GoalSend, api: Api, config: Config, botConfig: BotConfig, goal: Goal): Promise<boolean> {
  const tag = botConfig.name;
  const name = `${kind.label}: ${goal.title}`;
  let requestId: string | undefined;
  // Per-run ROOT tracer: the router's `tracer` opt threads it into the backend's
  // `trackUsage` (join #267) and the returned usage feeds the root-span meta stamp below.
  const tracer = new Tracer(kind.span, { botName: tag, userId: goal.userId, platform: "telegram" });
  let usage: HaikuMessageUsage | null = null;
  const run = { kind: "scheduled_task", name } as const;
  let sent = false;
  try {
    agentStatus.set("checking_goals", goal.title);
    requestId = agentStatus.startRequest(botConfig.name, "checking_goals", undefined, run);
    setConnectorInfo(requestId, botConfig, config.claudeModel);
    const { text: markdown, usage: messageUsage } = await kind.generate(goal, botConfig, tracer);
    usage = messageUsage;
    agentStatus.set("sending_telegram", goal.title);
    agentStatus.updatePhase(requestId, "sending_telegram");
    const telegramMessageId = await sendTelegramMarkdown(api, goal.userId, markdown, { botName: tag, name: `${kind.label}: ${loggedTitle(goal.title, goal.id)}` });
    sent = true;
    const failures = [await stampSent(kind, goal, tag)].filter((text) => text !== undefined);
    try {
      const threadId = await getActiveThreadId(goal.userId, tag);
      await saveMessage({
        userId: goal.userId, botName: tag, role: "assistant", content: markdown,
        source: kind.source, platform: "telegram", threadId,
        telegramChatId: goal.userId, telegramMessageId,
      });
    } catch (err) {
      log.error("{label} sent, but not saved for goal {goalId}: {error}", { botName: tag, label: kind.label, goalId: goal.id, error: loggedError(err) });
      failures.push(`sent, but not saved: ${errText(err)}`);
    }
    const status = failures.length > 0 ? "error" : "ok";
    agentStatus.completeRequest(requestId, { status, traceId: tracer.traceId });
    agentStatus.set("idle");
    activityLog.push("system", `${kind.label} sent: ${goal.title}`, { userId: goal.userId, botName: tag });
    log.info("{label} sent: \"{title}\" to user {userId}", { botName: tag, label: kind.label, title: loggedTitle(goal.title, goal.id), userId: goal.userId });
    // Stamp the honest connector + captured model/tokens onto the ROOT span so
    // getRecentTraces renders a non-blank backend (mapRow gives root-own attrs
    // precedence). Settle LAST, so a throw above error-settles exactly ONCE via
    // the catch instead of flipping an already-ok root to error.
    finishAgentRunTrace(tracer, run, status, { ...goalRunMeta(usage), ...(failures.length > 0 && { error: failures.join("\n") }) });
  } catch (err) {
    if (requestId) agentStatus.clearRequest(requestId);
    agentStatus.set("idle");
    // Settle the root span on failure so it never leaks unfinished, with whatever
    // the model call already spent.
    finishAgentRunTrace(tracer, run, "error", { ...goalRunMeta(usage), error: errText(err) });
    log.error("{label} failed for goal {goalId}: {error}", { botName: tag, label: kind.label, goalId: goal.id, error: loggedError(err) });
  }
  return sent;
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function generateReminderMessage(
  goal: Goal,
  botConfig: BotConfig,
  tracer?: Tracer,
): Promise<HaikuMessageResult> {
  const deadlineStr = goal.deadline
    ? new Date(goal.deadline).toLocaleDateString("en-US", {
        weekday: "long",
        month: "long",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "soon";

  return await callHaikuMessageWithFallback(
    `Generate a brief, natural reminder message (2-3 sentences max) about an approaching deadline. Use markdown formatting (**bold**, *italic*). Be helpful and motivating, not pushy. Don't use emojis excessively.\n\nGoal: "${goal.title}"\n${goal.description ? `Context: ${goal.description}` : ""}\nDeadline: ${deadlineStr}\nTags: ${goal.tags.join(", ") || "none"}`,
    `**Deadline approaching:** ${goal.title}\nDue: ${deadlineStr}`,
    {
      source: "checkin",
      botName: botConfig.name,
      connector: botConfig.connector,
      haikuBackend: botConfig.haikuBackend,
      // The bot persona, on EVERY backend. The CLI used to absorb it implicitly by
      // running in `bots/<name>/`; it now runs in the agent home, so `--system-prompt`
      // is what carries the voice (and it no longer drags muninn's own CLAUDE.md along).
      system: botConfig.persona,
      ...(tracer ? { tracer } : {}),
    },
  );
}

async function generateCheckinMessage(
  goal: Goal,
  botConfig: BotConfig,
  tracer?: Tracer,
): Promise<HaikuMessageResult> {
  const createdStr = new Date(goal.createdAt).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
  });

  return await callHaikuMessageWithFallback(
    `Generate a brief, natural check-in message (2-3 sentences max) asking about progress on a goal. Use markdown formatting (**bold**, *italic*). Be conversational and supportive, not nagging. Don't use emojis excessively.\n\nGoal: "${goal.title}"\n${goal.description ? `Context: ${goal.description}` : ""}\nSet on: ${createdStr}\nTags: ${goal.tags.join(", ") || "none"}`,
    `**Goal check-in:** ${goal.title}\nHow's this going?`,
    {
      source: "checkin",
      botName: botConfig.name,
      connector: botConfig.connector,
      haikuBackend: botConfig.haikuBackend,
      // The bot persona, on EVERY backend. The CLI used to absorb it implicitly by
      // running in `bots/<name>/`; it now runs in the agent home, so `--system-prompt`
      // is what carries the voice (and it no longer drags muninn's own CLAUDE.md along).
      system: botConfig.persona,
      ...(tracer ? { tracer } : {}),
    },
  );
}
