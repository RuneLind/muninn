import type { Config } from "../config.ts";
import type { Platform } from "../types.ts";
import type { TraceContext } from "../tracing/index.ts";
import type { ConnectorType } from "../bots/config.ts";
import type { HaikuBackend } from "../ai/haiku-direct.ts";
import type { Notify } from "../utils/chat-notice.ts";
import { extractMemoryAsync } from "../memory/extractor.ts";
import { extractGoalAsync } from "../goals/detector.ts";
import { extractScheduleAsync } from "../scheduler/detector.ts";

export interface ExtractionParams {
  userId: string;
  botName: string;
  userMessage: string;
  assistantResponse: string;
  /** What the bot said last in the thread before `userMessage`. */
  previousResponse?: string;
  sourceMessageId: string;
  platform: Platform;
  /** Others than the user read the chat (`isSharedChat`). */
  sharedChat?: boolean;
  /** Bot's main connector — forwarded to the Haiku router for per-bot backend selection. */
  connector?: ConnectorType;
  /** Per-bot override from `BotConfig.haikuBackend`. */
  haikuBackend?: HaikuBackend;
  /** Tells the user in chat what was stored. */
  notify?: Notify;
}

/**
 * Fire-and-forget async calls to extract memories, goals, and scheduled tasks
 * from a conversation exchange. Skipped for research/analysis flows.
 */
export function runExtractionPipelines(
  params: ExtractionParams,
  config: Config,
  traceCtx: TraceContext,
): void {
  const { userId, botName, userMessage, assistantResponse, previousResponse, sourceMessageId, platform, sharedChat, connector, haikuBackend, notify } = params;

  extractMemoryAsync(
    { userId, botName, userMessage, assistantResponse, sourceMessageId, connector, haikuBackend },
    config,
    traceCtx,
  );
  extractGoalAsync(
    { userId, botName, userMessage, assistantResponse, sourceMessageId, platform, sharedChat, connector, haikuBackend, notify },
    config,
    traceCtx,
  );
  extractScheduleAsync(
    { userId, botName, userMessage, assistantResponse, previousResponse, platform, sharedChat, connector, haikuBackend, notify },
    config,
    traceCtx,
  );
}
