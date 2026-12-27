import type { BotConfig } from "../bots/config.ts";
import type { UserIdentity } from "../types.ts";
import type { Tracer } from "../tracing/index.ts";
import { buildPrompt } from "../ai/prompt-builder.ts";
import type { PromptBuildResult } from "../ai/prompt-builder.ts";
import { savePromptSnapshot } from "../db/prompt-snapshots.ts";
import { getLog } from "../logging.ts";
import { slackPostCapability } from "./response-handler.ts";
import type { LogProps } from "./message-processor.ts";
import { loggedError } from "../observability/logged-error.ts";

const log = getLog("core", "prompt-assembly");

export interface AssemblePromptParams {
  text: string;
  userId: string;
  username: string;
  userIdentity?: string | UserIdentity;
  threadId?: string;
  botConfig: BotConfig;
  /** When true, append the Slack channel-posting capability prompt. */
  slackEnabled: boolean;
  channelContext?: string;
  recentChannelMessages?: string[];
  /** System-prompt block for THIS TURN ONLY — see `BuildPromptOptions`. */
  turnInstruction?: string;
  tracer: Tracer;
  logProps: LogProps;
}

export interface AssembledPrompt {
  fullSystemPrompt: string;
  userPrompt: string;
  recentMessages: PromptBuildResult["recentMessages"];
  meta: PromptBuildResult["meta"];
}

/**
 * Build the system + user prompt, append Slack-specific additions, persist a
 * snapshot for offline inspection, and log a summary line. Tracer span
 * management for `prompt_build` is co-located here.
 */
export async function assemblePrompt(params: AssemblePromptParams): Promise<AssembledPrompt> {
  const {
    text, userId, username, userIdentity, threadId, botConfig,
    slackEnabled, channelContext, recentChannelMessages, turnInstruction,
    tracer, logProps,
  } = params;

  tracer.start("prompt_build");
  const { systemPrompt, userPrompt, recentMessages, meta } = await buildPrompt({
    userId,
    currentMessage: text,
    persona: botConfig.persona,
    botName: botConfig.name,
    restrictedTools: botConfig.restrictedTools,
    userIdentity: userIdentity ?? username,
    threadId,
    researchKnowledgeAvailable: !!botConfig.hasResearchKnowledge,
    componentAnswersEnabled: !!botConfig.componentAnswers,
    ...(recentChannelMessages?.length ? { recentChannelMessages } : {}),
    ...(turnInstruction ? { turnInstruction } : {}),
  });
  tracer.end("prompt_build", meta);

  let fullSystemPrompt = systemPrompt;
  if (slackEnabled) {
    fullSystemPrompt += slackPostCapability(channelContext);
  }

  savePromptSnapshot({ traceId: tracer.traceId, systemPrompt: fullSystemPrompt, userPrompt }).catch((e) =>
    log.debug("Failed to save prompt snapshot: {error}", { traceId: tracer.traceId, error: loggedError(e, String(e)) }),
  );
  log.info("Prompt built in {ms}ms ({msgCount} msgs, {memCount} memories)", {
    ...logProps,
    ms: Math.round(tracer.summary().prompt_build ?? 0),
    msgCount: meta.messagesCount,
    memCount: meta.memoriesCount,
  });

  return { fullSystemPrompt, userPrompt, recentMessages, meta };
}
