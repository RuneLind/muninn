/**
 * What one question sends to the bot: the turn the pod would build for its
 * kind, the thread it follows, and the tail the pod runs on the answer.
 */

import type { BotPrompts } from "../../bots/config.ts";
import { processMessage, type ProcessMessageParams } from "../../core/message-processor.ts";
import { saveMessage } from "../../db/messages.ts";
import { jiraAnalysisPrompt, jiraAnalysisTurnText } from "../../jira/analysis-prompt.ts";
import { checkJiraMarkdown } from "../../jira/markdown-check.ts";
import { stripJiraWrappingFence } from "../../jira/prompt.ts";
import { findJiraTemplate, resolveJiraTemplates } from "../../jira/templates.ts";
import { buildThreadTurnInstruction, threadDraftTurnText } from "../../jira/thread-draft.ts";
import type { JiraMarkdownFlag } from "../../jira/wire.ts";
import type { BenchQuestion } from "./spec.ts";

export interface BenchTurn {
  text: string;
  turnInstruction?: string;
  /** Messages saved on the thread before the turn, oldest first. */
  history: Array<{ role: "user" | "assistant"; content: string }>;
}

export function buildTurn(q: BenchQuestion, prompts: BotPrompts | undefined): BenchTurn {
  if (q.kind === "analysis") {
    return { text: jiraAnalysisTurnText(jiraAnalysisPrompt(prompts), q.text), history: [] };
  }
  if (q.kind === "jira-draft") {
    const { analysis, template: id, depth } = q.draft!;
    const templates = resolveJiraTemplates(prompts);
    const template = findJiraTemplate(templates, id);
    if (!template) throw new Error(`${q.id}: no Jira template "${id}"; the bot has ${templates.map((t) => t.id).join(", ")}`);
    return {
      text: threadDraftTurnText(template.id, depth),
      turnInstruction: buildThreadTurnInstruction({ instruction: template.content, depth }),
      history: [{ role: "user", content: q.text }, { role: "assistant", content: analysis }],
    };
  }
  return { text: q.text, history: [] };
}

/** The name the model is told: one for every arm, because an answer may repeat it, and no role, because a model may build on it. */
export const BENCH_USERNAME = "Kari Nordmann";

export type SendParams = Omit<ProcessMessageParams, "text" | "username" | "userIdentity" | "turnInstruction" | "platform" | "skipExtractions" | "threadId"> & { threadId: string };

/** Saves the turn's history on the thread, then sends the turn. */
export async function sendTurn(
  turn: BenchTurn,
  params: SendParams,
  io = { saveMessage, processMessage },
): ReturnType<typeof processMessage> {
  const { userId, threadId, botConfig } = params;
  const username = BENCH_USERNAME;
  for (const m of turn.history) {
    await io.saveMessage({ userId, botName: botConfig.name, username, role: m.role, content: m.content, platform: "web", threadId });
  }
  return io.processMessage({
    ...params,
    username,
    text: turn.text,
    ...(turn.turnInstruction ? { turnInstruction: turn.turnInstruction } : {}),
    platform: "web",
    skipExtractions: true,
  });
}

/**
 * The answer as the reader gets it. A draft goes through `finalizeJiraDraft`'s
 * pure steps as they run with no stored citations: only huginn search tools
 * write citation rows, and the bench bots have none. Its key check needs huginn
 * and is left out; `measureRun` counts unsourced keys instead.
 */
export function finishAnswer(q: BenchQuestion, raw: string): { answer: string; markdownFlags?: JiraMarkdownFlag[] } {
  if (q.kind !== "jira-draft") return { answer: raw };
  const answer = stripJiraWrappingFence(raw).trimEnd();
  return { answer, markdownFlags: checkJiraMarkdown(answer) };
}
