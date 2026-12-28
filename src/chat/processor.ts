import type { Config } from "../config.ts";
import type { BotConfig } from "../bots/config.ts";
import type { Platform } from "../types.ts";
import { processMessage, type ProcessMessageResult } from "../core/message-processor.ts";
import type { Connector } from "../db/connectors.ts";
import { turnStatus } from "../ai/failure-text.ts";
import { applyThreadConnector } from "./thread-connector.ts";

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
  /** The question's id, when the sender has given it one. */
  questionId?: string;
  /** Called once the question has its row. Not called: the turn ended before that. */
  onQuestionStored?: () => void;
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
    id: opts?.questionId ?? crypto.randomUUID(),
    timestamp: Date.now(),
    sender: "user",
    text,
    threadId: threadId ?? null,
  };
  chatState.addMessage(conversationId, userMessage);
  const turnId = userMessage.id;
  let questionStored = false;

  // A killed connector can still write a line once its turn is over. Shown, it
  // would put the turn back in the thread's status with nothing left to end it.
  let over = false;
  const untilOver = <A extends unknown[]>(callback: (...args: A) => void) => async (...args: A): Promise<void> => {
    if (!over) callback(...args);
  };

  // The id of the LAST bubble this turn rendered. It is what
  // `response_meta` echoes so the client can resolve the node it actually
  // created — see `ChatState.appendBotMessage`. The last one, because a
  // multi-chunk reply renders several bubbles and the meta describes the turn
  // that ends with the final one, which is also the one the 👍/👎 row and the
  // Jira card hang under.
  let lastClientMessageId: string | undefined;

  // Status is cleared after processMessage completes (not in say) to avoid
  // flickering during multi-chunk Telegram responses.
  const say = untilOver((message: string, opts?: { failure?: boolean; messageId?: string }) => {
    lastClientMessageId = chatState.appendBotMessage(conversationId, message, threadId, { ...opts, turnId });
  });

  // Not through `untilOver`: a notice comes once the turn is over.
  const sendNotice = async (text: string): Promise<void> => {
    chatState.publishNotice(conversationId, text, threadId, lastClientMessageId ?? turnId);
  };

  // Create setStatus callback — updates the turn's status
  const setStatus = untilOver((status: string) => chatState.setStatus(conversationId, status, threadId, turnId));

  // Create postToChannel callback for Slack conversation types
  const postToChannel = isSlack
    ? untilOver((channel: string, message: string) => {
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
      })
    : undefined;

  // Determine channel context for Slack channels
  const channelContext = conversation.channelName ?? undefined;

  // Create onTextDelta callback for streaming text to web clients
  // null = clear streaming bubble (e.g. tool calls started)
  const onTextDelta = untilOver((delta: string | null) => {
    if (delta === null) {
      chatState.publishStreamClear(conversationId, threadId ?? null, turnId);
    } else {
      chatState.publishTextDelta(conversationId, delta, threadId ?? null, turnId);
    }
  });

  const onIntent = untilOver((intentText: string) => {
    chatState.publishIntent(conversationId, intentText, threadId ?? null, turnId);
  });

  const onToolStatus = untilOver((info: { text: string; name: string; displayName: string }) => {
    chatState.publishToolStatus(conversationId, info.text, threadId ?? null, info.name, info.displayName, turnId);
  });

  const onToolEnd = untilOver((info: { name: string; displayName: string; tokensEstimate?: number }) => {
    chatState.publishToolEnd(conversationId, info, threadId ?? null, turnId);
  });

  const onUsageProgress = untilOver((usage: { inputTokens: number; outputTokens: number; model?: string }) => {
    chatState.publishUsageProgress(conversationId, usage, threadId ?? null, turnId);
  });

  try {
    // At once: the page keeps a running turn's question before its row is stored.
    await setStatus(turnStatus("thinking", config.profile));
    const result = await processMessage({
      text,
      userMessageId: turnId,
      onUserMessageStored: () => {
        questionStored = true;
        opts?.onQuestionStored?.();
      },
      userId: conversation.userId,
      username: conversation.username,
      platform,
      botConfig: effectiveBotConfig,
      config,
      say,
      sendNotice,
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
      // Not through `untilOver`: a check ends after its turn.
      sourceCheck: chatState.sourceCheckHook(botConfig, conversationId, threadId),
      ...(opts?.turnInstruction ? { turnInstruction: opts.turnInstruction } : {}),
    });

    // Publish response metadata to web clients (token usage, timing)
    if (result) {
      chatState.publishResponseMeta(conversationId, {
        threadId: threadId ?? null,
        turnId,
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
        ...(config.tracingEnabled ? { traceId: result.traceId } : {}),
      });
    }
    return result;
  } finally {
    over = true;
    if (!questionStored) userMessage.unstored = true;
    chatState.setStatus(conversationId, "", threadId, turnId, !questionStored);
  }
}
