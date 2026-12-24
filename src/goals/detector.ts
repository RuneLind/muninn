import type { Config } from "../config.ts";
import type { Platform } from "../types.ts";
import { saveGoal, getActiveGoals, updateGoalStatus } from "../db/goals.ts";
import { runHaikuExtraction } from "../ai/haiku-extraction.ts";
import type { TraceContext } from "../tracing/index.ts";
import type { ConnectorType } from "../bots/config.ts";
import type { HaikuBackend } from "../ai/haiku-direct.ts";
import { getLog } from "../logging.ts";
import { neutralizePromptFence } from "../utils/prompt-fence.ts";
import { NO_REMINDERS, remindersReach, titleLiteral, type Notify } from "../utils/chat-notice.ts";

const log = getLog("goals");

interface DetectionInput {
  userId: string;
  botName: string;
  userMessage: string;
  assistantResponse: string;
  sourceMessageId?: string;
  platform?: Platform;
  /** Others than the user read the chat. */
  sharedChat?: boolean;
  connector?: ConnectorType;
  haikuBackend?: HaikuBackend;
  /** Tells the user in chat that a goal was saved where no reminder reaches it. */
  notify?: Notify;
}

interface DetectionResult {
  action: "none" | "new" | "completed";
  title?: string;
  description?: string;
  deadline?: string; // ISO 8601 or null
  tags?: string[];
  completed_goal_id?: string;
  completed_goal_title?: string;
}

export function extractGoalAsync(input: DetectionInput, _config: Config, traceContext?: TraceContext): void {
  // Goal detection needs active goals for completion matching — fetch before spawning Haiku.
  doGoalExtraction(input, traceContext).catch((err) => {
    log.error("Goal detection failed: {error}", { botName: input.botName, error: err instanceof Error ? err.message : String(err) });
  });
}

async function doGoalExtraction(input: DetectionInput, traceContext?: TraceContext): Promise<void> {
  // Load active goals so the detector can match completions
  let activeGoalsList = "";
  try {
    const goals = await getActiveGoals(input.userId, input.botName);
    if (goals.length > 0) {
      activeGoalsList = goals
        .map((g) => `- "${g.title}" (id: ${g.id})`)
        .join("\n");
    }
  } catch (err) {
    // Non-critical — detector still runs, just without completion matching.
    log.debug("Failed to load active goals for completion matching: {error}", {
      botName: input.botName,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const prompt = buildPrompt(
    input.userMessage,
    input.assistantResponse,
    activeGoalsList,
    todayForDetector(Date.now()),
  );

  runHaikuExtraction<DetectionResult>({
    spanName: "goal_detection",
    source: "goals",
    entrypoint: "jarvis-goals",
    botName: input.botName,
    userId: input.userId,
    prompt,
    connector: input.connector,
    haikuBackend: input.haikuBackend,
    log,
    traceContext,
    onResult: async (result, tracer) => {
      if (result.action === "completed" && (result.completed_goal_id || result.completed_goal_title)) {
        await handleCompletion(
          input.userId,
          { id: result.completed_goal_id, title: result.completed_goal_title },
          input.botName,
        );
        tracer?.finish("ok", { action: "completed", title: result.completed_goal_title });
        return;
      }

      if (result.action === "new" && result.title) {
        const deadline = result.deadline ? new Date(result.deadline) : null;

        const goalId = await saveGoal({
          userId: input.userId,
          botName: input.botName,
          title: result.title,
          description: result.description ?? null,
          deadline: deadline && !isNaN(deadline.getTime()) ? deadline : null,
          tags: result.tags ?? [],
          sourceMessageId: input.sourceMessageId ?? null,
          platform: input.platform,
        });

        log.info("Goal detected: \"{title}\" (id: {goalId})", { botName: input.botName, title: result.title, goalId });
        tracer?.finish("ok", { action: "new", title: result.title });
        // Goals have no gate, so in a shared chat a passing remark would get a line everyone reads.
        if (!input.sharedChat && !remindersReach(input.platform)) {
          await input.notify?.(["Goal saved: ", ...titleLiteral(result.title), ".", NO_REMINDERS]);
        }
        return;
      }

      tracer?.finish("ok", { action: "none" });
    },
  });
}

/**
 * Pick the active goal a completion refers to. Prefers an exact id match — the
 * detector copies the id straight from the active-goals list in the prompt, so
 * this closes exactly the right goal even when titles overlap. Falls back to a
 * fuzzy title match for responses that omit the id.
 */
export function selectCompletedGoal<T extends { id: string; title: string }>(
  goals: T[],
  completed: { id?: string; title?: string },
): T | undefined {
  return (
    goals.find((g) => completed.id != null && completed.id !== "" && g.id === completed.id) ??
    (completed.title
      ? goals.find((g) => fuzzyMatchGoalTitle(completed.title!, [g.title]) !== null)
      : undefined)
  );
}

/** Fuzzy match: find the goal whose title best matches (substring in either direction) */
export function fuzzyMatchGoalTitle(
  completedTitle: string,
  goalTitles: string[],
): string | null {
  const titleLower = completedTitle.toLowerCase();
  return goalTitles.find(
    (t) =>
      t.toLowerCase().includes(titleLower) ||
      titleLower.includes(t.toLowerCase()),
  ) ?? null;
}

async function handleCompletion(
  userId: string,
  completed: { id?: string; title?: string },
  botName: string,
): Promise<void> {
  const goals = await getActiveGoals(userId, botName);
  const match = selectCompletedGoal(goals, completed);

  if (match) {
    await updateGoalStatus(match.id, "completed");
    log.info("Goal completed: \"{title}\" (id: {goalId})", { botName, title: match.title, goalId: match.id });
  } else {
    log.info("Goal completion detected for \"{title}\" (id: {goalId}) but no matching active goal found", { botName, title: completed.title ?? "", goalId: completed.id ?? "" });
  }
}

const DETECTOR_DATE_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Oslo",
  weekday: "long",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** "Saturday, 2026-10-03" in Europe/Oslo — the anchor a relative deadline ("by Friday") resolves against. */
export function todayForDetector(nowMs: number): string {
  const parts = Object.fromEntries(DETECTOR_DATE_FMT.formatToParts(new Date(nowMs)).map((p) => [p.type, p.value]));
  return `${parts.weekday}, ${parts.year}-${parts.month}-${parts.day}`;
}

export function buildPrompt(
  userMessage: string,
  assistantResponse: string,
  activeGoals: string,
  today?: string,
): string {
  return `You are a goal detection system. Analyze this conversation and decide:
1. Did the user express a NEW goal, commitment, or deadline?
2. Did the user indicate an EXISTING goal is completed/done/finished?

Worth detecting as NEW: explicit goals ("I need to finish X by Y"), commitments ("I'll do X this week"), deadlines, project milestones.
NOT worth detecting: questions, requests for help, vague wishes, things the assistant is doing.

Worth detecting as COMPLETED: user says a goal is done, finished, completed, shipped, or accomplished.
${activeGoals ? `\nCurrently active goals:\n${neutralizePromptFence(activeGoals)}\n` : "\nNo active goals.\n"}
Respond with ONLY valid JSON (no markdown fences):
{"action": "none"}
or
{"action": "new", "title": "Short goal title", "description": "Brief context", "deadline": "<ISO 8601 date-time>", "tags": ["work"]}
or
{"action": "completed", "completed_goal_id": "<exact id copied from the active goals list above>", "completed_goal_title": "matching goal title"}

If there's a deadline, use ISO 8601${today ? `, resolving relative dates ("by Friday", "next week") against today's date, ${today} (Europe/Oslo)` : ""}. If no clear deadline, omit it.

User said: """
${neutralizePromptFence(userMessage)}
"""

Assistant replied: """
${neutralizePromptFence(assistantResponse)}
"""`;
}
