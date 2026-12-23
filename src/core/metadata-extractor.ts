import type { Config } from "../config.ts";
import type { Platform } from "../types.ts";
import type { TraceContext } from "../tracing/index.ts";
import type { ConnectorType } from "../bots/config.ts";
import type { HaikuBackend } from "../ai/haiku-direct.ts";
import { extractMemoryAsync } from "../memory/extractor.ts";
import { extractGoalAsync } from "../goals/detector.ts";
import { extractScheduleAsync } from "../scheduler/detector.ts";

export interface ExtractionParams {
  userId: string;
  botName: string;
  userMessage: string;
  assistantResponse: string;
  sourceMessageId: string;
  platform: Platform;
  /** Bot's main connector — forwarded to the Haiku router for per-bot backend selection. */
  connector?: ConnectorType;
  /** Per-bot override from `BotConfig.haikuBackend`. */
  haikuBackend?: HaikuBackend;
  /** Sends the user a line in chat after the turn, for an extractor whose result the user must know of. */
  notify?: (text: string) => Promise<void>;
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
  const { userId, botName, userMessage, assistantResponse, sourceMessageId, platform, connector, haikuBackend, notify } = params;

  extractMemoryAsync(
    { userId, botName, userMessage, assistantResponse, sourceMessageId, connector, haikuBackend },
    config,
    traceCtx,
  );
  extractGoalAsync(
    { userId, botName, userMessage, assistantResponse, sourceMessageId, platform, connector, haikuBackend },
    config,
    traceCtx,
  );
  extractScheduleAsync(
    { userId, botName, userMessage, assistantResponse, platform, connector, haikuBackend, notify },
    config,
    traceCtx,
  );
}
