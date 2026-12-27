import type { ScheduledTask } from "../types.ts";
import { searchMemoriesHybrid } from "../db/memories.ts";
import { generateEmbedding } from "../ai/embeddings.ts";
import { getActiveGoals } from "../db/goals.ts";
import { getScheduledTasksForUser } from "../db/scheduled-tasks.ts";
import { getRecentAlerts } from "../db/messages.ts";
import {
  formatContextBlock,
  formatMemories,
  formatGoals,
  formatScheduledTasks,
  formatAlerts,
} from "../ai/prompt-builder.ts";

export interface BriefingPromptResult {
  systemPrompt: string;
  userPrompt: string;
  meta: {
    memoriesCount: number;
    goalsCount: number;
    scheduledTasksCount: number;
    alertsCount: number;
    buildMs: number;
  };
}

export async function buildBriefingPrompt(
  task: ScheduledTask,
  persona: string,
  botName: string,
): Promise<BriefingPromptResult> {
  const t0 = performance.now();

  const timeOfDay = getTimeOfDay(task.scheduleHour);

  // Build a semantic search query from the task metadata. title + prompt reads
  // as the natural-language topic of the briefing — the best input for embedding
  // search (the old "preferences schedule daily" keyword suffix was tuned for
  // FTS matching and only muddies a semantic query).
  const searchQuery = [task.title, task.prompt].filter(Boolean).join(" ");

  // Fetch all context in parallel. Memory recall uses hybrid (FTS + vector)
  // search like chat does; searchMemoriesHybrid degrades to plain FTS when the
  // embedding is null, so no extra fallback branch is needed here.
  const [memories, goals, scheduledTasks, alerts] = await Promise.all([
    generateEmbedding(searchQuery)
      .then((embedding) =>
        searchMemoriesHybrid(task.userId, searchQuery, embedding, 8, botName),
      )
      .catch(() => []),
    getActiveGoals(task.userId, botName).catch(() => []),
    getScheduledTasksForUser(task.userId, botName).catch(() => []),
    getRecentAlerts(task.userId, botName, 24, 5).catch(() => []),
  ]);

  // Build system prompt
  const now = new Date();
  const dateStr = now.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: task.timezone,
  });

  const systemParts: string[] = [
    persona,
    `Du genererer en planlagt ${timeOfDay}-briefing. I dag er ${dateStr}. Tidssone: ${task.timezone}.`,
    "Hent det som kan ha endret seg siden treningsdataene dine med verktøyene du har, i stedet for å skrive fra hukommelsen: dagens kalenderhendelser, og nyheter når task-promptet ber om det.",
    "Formater svaret med standard markdown (**bold**, *italic*, lister). Hold det konsist men informativt.",
  ];

  // The fetched rows go in the user turn's `<context>` block, as in a chat turn.
  const contextParts: string[] = [];
  if (memories.length > 0) contextParts.push(formatMemories(memories));
  if (goals.length > 0) contextParts.push(formatGoals(goals));
  if (scheduledTasks.length > 0) contextParts.push(formatScheduledTasks(scheduledTasks));
  if (alerts.length > 0) contextParts.push(formatAlerts(alerts));

  const request = task.prompt ? task.prompt : `Generate my ${timeOfDay} briefing.`;
  const userPrompt = contextParts.length > 0 ? `${formatContextBlock(contextParts)}\n\n${request}` : request;

  const buildMs = performance.now() - t0;

  return {
    systemPrompt: systemParts.join("\n\n"),
    userPrompt,
    meta: {
      memoriesCount: memories.length,
      goalsCount: goals.length,
      scheduledTasksCount: scheduledTasks.length,
      alertsCount: alerts.length,
      buildMs,
    },
  };
}

function getTimeOfDay(hour: number): string {
  if (hour < 12) return "morning";
  if (hour < 17) return "afternoon";
  return "evening";
}
