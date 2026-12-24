import type { Config } from "../config.ts";
import type { BotConfig } from "../bots/config.ts";
import type { Platform } from "../types.ts";
import { processMessage, type ProcessMessageResult } from "../core/message-processor.ts";
import type { Connector } from "../db/connectors.ts";
import { applyThreadConnector } from "./thread-connector.ts";

import { sendRowId } from "./send-id.ts";
import { chatState, type ChatMessage } from "./state.ts";

/** Native copilot-sdk tools blocked during jira analysis to force MCP (yggdrasil) usage. */
const JIRA_ANALYSIS_EXCLUDED_TOOLS = [
  "bash", "grep", "view", "glob",
  "Explore Agent", "General Purpose Agent",
];

/**
 * The trailing options bag — one NAMED slot for every extra a caller needs,
 * instead of a tenth, eleventh, twelfth positional argument on a signature that
 * already takes eight of them. It is itself the ninth parameter, and the last
 * one that should ever be positional: anything new goes in here.
 */
export interface ChatTurnOptions {
  /**
   * System-prompt block for THIS TURN ONLY (see `ProcessMessageParams`).
   *
   * The Jira composer's draft turn uses it to hand over the task template +
   * depth/language riders, so the draft is written by the bot the person has
   * been talking to, with the whole conversation as its context.
   */
  turnInstruction?: string;
  /** The id the sending tab made for the message (`send-id.ts`), already checked. */
  sendId?: string;
}

/**
 * Bridges the chat state to the core message processor.
 *
 * Creates platform-appropriate say/setStatus/postToChannel callbacks
 * that write to chat state and broadcast via WebSocket.
 *
 * **Returns the turn's result** (`undefined` when `processMessage` handled a
 * failure internally). The web send path ignores it; a code-triggered turn needs
 * the `messageId`, which is the anchor a Jira draft row keeps so it can point at
 * the message it was taken from.
 */
export async function processChatMessage(
  conversationId: string,
  text: string,
  botConfig: BotConfig,
  config: Config,
  threadId?: string,
  connectorOverride?: "copilot-sdk" | "claude-cli",
  threadConnector?: Connector,
  skipExtractions?: boolean,
  opts?: ChatTurnOptions,
): Promise<ProcessMessageResult | undefined> {
  const conversation = chatState.getConversation(conversationId);
  if (!conversation) {
    throw new Error(`Conversation ${conversationId} not found`);
  }

  // Build effective config: thread connector > inline override > bot config.json
  let effectiveBotConfig = botConfig;
  if (threadConnector) {
    effectiveBotConfig = applyThreadConnector(botConfig, threadConnector);
  } else if (connectorOverride) {
    effectiveBotConfig = { ...botConfig, connector: connectorOverride as BotConfig["connector"] };
  }

  // For jira analysis flows, block native tools to force MCP tool usage
  // (prevents 43-min bash/grep fallback when yggdrasil is available)
  if (text.includes("<!-- research:jira -->") && !effectiveBotConfig.excludedTools) {
    effectiveBotConfig = {
      ...effectiveBotConfig,
      excludedTools: JIRA_ANALYSIS_EXCLUDED_TOOLS,
    };
  }

  // Messages sent from the chat page are stored as "web" platform, even when
  // continuing a conversation that originated on Telegram or Slack.
  const platform: Platform = "web";
  // The original conversation type is still used for context gathering (e.g.
  // Slack channel messages) and response formatting.
  const isSlack = conversation.type.startsWith("slack_");

  // Gather recent channel messages for context BEFORE adding user message
  // (avoids double-counting — the current message is already passed as `text`)
  const recentChannelMessages = isSlack && conversation.messages.length > 0
    ? conversation.messages
        .filter((m) => !m.failure)
        .slice(-15)
        .map((m) => `${m.sender === "user" ? conversation.username : botConfig.name}: ${m.text}`)
    : undefined;

  // Add user message to state (after gathering context)
  const userMessage: ChatMessage = {
    id: opts?.sendId ? sendRowId(conversation.userId, opts.sendId) : crypto.randomUUID(),
    timestamp: Date.now(),
    sender: "user",
    text,
    threadId: threadId ?? null,
    ...(opts?.sendId ? { sendId: opts.sendId } : {}),
  };
  chatState.addMessage(conversationId, userMessage);

  // The id of the LAST bubble this turn rendered. It is what
  // `response_meta` echoes so the client can resolve the node it actually
  // created — see `ChatState.appendBotMessage`. The last one, because a
  // multi-chunk reply renders several bubbles and the meta describes the turn
  // that ends with the final one, which is also the one the 👍/👎 row and the
  // Jira card hang under.
  let lastClientMessageId: string | undefined;

  // Status is cleared after processMessage completes (not in say) to avoid
  // flickering during multi-chunk Telegram responses.
  const say = async (message: string, opts?: { failure?: boolean; messageId?: string }): Promise<void> => {
    lastClientMessageId = chatState.appendBotMessage(conversationId, message, threadId, opts);
  };

  // Create setStatus callback — updates the thread's status
  const setStatus = async (status: string): Promise<void> => {
    chatState.setStatus(conversationId, status, threadId);
  };

  // Create postToChannel callback for Slack conversation types
  const postToChannel = isSlack
    ? async (channel: string, message: string): Promise<void> => {
        // Find or create the target channel conversation
        const channelConv = chatState.findOrCreateChannel(
          conversation.botName,
          channel,
          conversation.userId,
          conversation.username,
        );
        const botMessage: ChatMessage = {
          id: crypto.randomUUID(),
          timestamp: Date.now(),
          sender: "bot",
          text: message,
        };
        chatState.addMessage(channelConv.id, botMessage);
      }
    : undefined;

  // Determine channel context for Slack channels
  const channelContext = conversation.channelName ?? undefined;

  // Create onTextDelta callback for streaming text to web clients
  // null = clear streaming bubble (e.g. tool calls started)
  const onTextDelta = (delta: string | null): void => {
    if (delta === null) {
      chatState.publishStreamClear(conversationId, threadId ?? null);
    } else {
      chatState.publishTextDelta(conversationId, delta, threadId ?? null);
    }
  };

  const onIntent = (intentText: string): void => {
    chatState.publishIntent(conversationId, intentText, threadId ?? null);
  };

  const onToolStatus = (info: { text: string; name: string; displayName: string }): void => {
    chatState.publishToolStatus(conversationId, info.text, threadId ?? null, info.name, info.displayName);
  };

  const onToolEnd = (info: { name: string; displayName: string; tokensEstimate?: number }): void => {
    chatState.publishToolEnd(conversationId, info, threadId ?? null);
  };

  const onUsageProgress = (usage: { inputTokens: number; outputTokens: number; model?: string }): void => {
    chatState.publishUsageProgress(conversationId, usage, threadId ?? null);
  };

  try {
    const result = await processMessage({
      text,
      userMessageId: userMessage.id,
      userId: conversation.userId,
      username: conversation.username,
      platform,
      botConfig: effectiveBotConfig,
      config,
      say,
      setStatus,
      postToChannel,
      channelContext,
      recentChannelMessages,
      threadId,
      onTextDelta,
      onIntent,
      onToolStatus,
      onToolEnd,
      onUsageProgress,
      skipExtractions,
      ...(opts?.turnInstruction ? { turnInstruction: opts.turnInstruction } : {}),
    });

    // Publish response metadata to web clients (token usage, timing)
    if (result) {
      chatState.publishResponseMeta(conversationId, {
        threadId: threadId ?? null,
        messageId: result.messageId,
        clientMessageId: lastClientMessageId,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        contextTokens: result.contextTokens,
        contextWindow: effectiveBotConfig.contextWindow,
        cacheReadTokens: result.cacheReadTokens,
        cacheCreationTokens: result.cacheCreationTokens,
        durationMs: result.durationMs,
        costUsd: result.costUsd,
        model: result.model,
        numTurns: result.numTurns,
        toolCalls: result.toolCalls,
      });
    }
    return result;
  } finally {
    chatState.setStatus(conversationId, "", threadId);
  }
}
