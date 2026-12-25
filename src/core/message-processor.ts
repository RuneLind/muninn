import type { Config } from "../config.ts";
import type { BotConfig } from "../bots/config.ts";
import type { Platform } from "../types.ts";
import { resolveConnector } from "../ai/connector.ts";
import { trackSend } from "../ai/extraction-tracker.ts";
import type { UserIdentity } from "../types.ts";
import { activityLog } from "../observability/activity-log.ts";
import { saveMessage } from "../db/messages.ts";
import { Tracer } from "../tracing/index.ts";
import { agentStatus, setConnectorInfo, getConnectorLabel } from "../observability/agent-status.ts";
import { ensureUser } from "../db/users.ts";
import { getThreadKind } from "../db/thread-kind.ts";
import { getLog } from "../logging.ts";

import { buildProgressCallback } from "./progress-callbacks.ts";
import { runExtractionPipelines } from "./metadata-extractor.ts";
import { handleChannelPosts, formatAndSend, formatNotice } from "./response-handler.ts";
import { assemblePrompt } from "./prompt-assembly.ts";
import { attachToolSpans } from "./tool-spans.ts";
import { logRequestTiming } from "./timing-log.ts";
import { handleProcessError } from "./process-error.ts";
import { startSourceCheck, tellSourceCheck, type SourceCheckHook } from "./source-check.ts";
import { ShownText } from "./shown-text.ts";
import { isSharedChat, type Notify } from "../utils/chat-notice.ts";
import { pushActiveTurn, popActiveTurn, runInActiveTurn } from "../hivemind/active-turn.ts";

// Re-export extractChannelPosts so existing consumers don't break
export { extractChannelPosts } from "./response-handler.ts";

const log = getLog("core", "processor");

/** Structured log properties carried through the processMessage pipeline.
 *  Index signature satisfies LogTape's `Record<string, unknown>` parameter
 *  while still requiring the four core fields.
 */
export interface LogProps {
  botName: string;
  userId: string;
  username: string;
  platform: Platform;
  [key: string]: unknown;
}

export interface ProcessMessageParams {
  text: string;
  userId: string;
  username: string;
  /** Enriched user identity (e.g. from Slack profile). If omitted, username is used. */
  userIdentity?: string | UserIdentity;
  platform: Platform;
  botConfig: BotConfig;
  config: Config;
  /** Send formatted response to the user. `failure` marks the sentence of a
   *  failed turn, which a caller that builds model context must leave out;
   *  `messageId` is the stored row's id, absent when nothing was stored.
   *  `notice` marks a line about what was stored, sent once the turn is over:
   *  it is no answer and ends no turn. */
  say: (message: string, opts?: { failure?: boolean; messageId?: string; notice?: boolean }) => Promise<void>;
  /** The raw error of a failed turn, for a caller that reports to an operator
   *  (the benchmarks). Never show it to a user. */
  onError?: (error: unknown) => void;
  /** Show typing/thinking status (Slack setStatus, etc.) */
  setStatus?: (status: string) => Promise<void>;
  /** A Telegram group: others than the user read the chat, which `platform` does not say. */
  groupChat?: boolean;
  /** Post a message to a named channel (Slack cross-channel posting) */
  postToChannel?: (channel: string, message: string) => Promise<void>;
  /** Channel name/context for the current conversation */
  channelContext?: string;
  /** Recent messages from the channel/thread for context */
  recentChannelMessages?: string[];
  /** Thread ID for conversation isolation */
  threadId?: string;
  /** Callback for streaming text deltas (web chat only). Called with null to clear streaming state (e.g. when tool calls start). */
  onTextDelta?: (delta: string | null) => void;
  /** Callback for AI intent updates (what the model plans to do) */
  onIntent?: (text: string) => void;
  /** Callback for tool status updates (appended as separate lines, not replaced).
   *  Receives structured info: human-friendly text + tool name + displayName. */
  onToolStatus?: (info: { text: string; name: string; displayName: string }) => void;
  /** Callback when a tool completes — carries an approximate token count from
   *  the result size, so the live inspector can sum tokens-per-tool. */
  onToolEnd?: (info: { name: string; displayName: string; tokensEstimate?: number }) => void;
  /** Callback for per-turn token usage updates while the response is in flight */
  onUsageProgress?: (usage: { inputTokens: number; outputTokens: number; model?: string }) => void;
  /** External tracer — if provided, processMessage uses it instead of creating a new one.
   *  The caller is responsible for calling tracer.finish() after processMessage returns. */
  tracer?: Tracer;
  /** When true, skip the inbound `saveMessage(role='user')` write. Caller must
   *  guarantee the triggering message is already persisted (under any role) so
   *  that prompt-builder's history dedup still finds it. */
  skipUserSave?: boolean;
  /** The id to store the user message under: the one /chat already shows it with. */
  userMessageId?: string;
  /** Called once the user message has its row. */
  onUserMessageStored?: () => void;
  /** When true, skip async memory/goal/schedule extraction. Set by the web chat's
   *  "Skip extractions" toggle, for signed-in pod users, and by the hivemind router. */
  skipExtractions?: boolean;
  /**
   * A system-prompt block that applies to THIS TURN ONLY, appended after the
   * persona and every context block (see `BuildPromptOptions.turnInstruction`).
   *
   * The lever for a code-triggered turn that must produce a specific artifact —
   * the Jira composer's draft turn hands the task template + depth rider through
   * here. Deliberately NOT a cloned `botConfig` with a rewritten persona: the
   * bot's identity, memories and history are exactly what the turn is for.
   */
  turnInstruction?: string;
  /** Check the answer against the wiki once it is sent, and tell the caller. Every
   *  turn in a web conversation hands it over (`ChatState.sourceCheckHook`); one
   *  whose question is not a person's own message is told `none`. */
  sourceCheck?: SourceCheckHook;
}

export interface ProcessMessageResult {
  responseText: string;
  /** DB id of the persisted assistant message — the anchor for response-quality
   *  feedback (Telegram reactions, web 👍/👎). Always set by processMessage;
   *  optional only so lightweight test stubs of the result need not supply it. */
  messageId?: string;
  traceId: string;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  model: string;
  numTurns: number;
  /** Last turn's input tokens — actual context window usage (vs cumulative inputTokens) */
  contextTokens?: number;
  /** Cache-read input tokens (cumulative). Subset of inputTokens. */
  cacheReadTokens?: number;
  /** Cache-creation input tokens (cumulative). Subset of inputTokens. */
  cacheCreationTokens?: number;
  toolCalls?: { name: string; displayName: string; durationMs: number; tokensEstimate?: number }[];
}

/**
 * Core message processing pipeline shared by all platforms.
 *
 * Handles: activity log, agent status, tracing, DB saves, prompt building,
 * Claude execution, metadata extraction (memory/goals/schedule),
 * platform-specific formatting, and calling say() with the response.
 */
export async function processMessage(params: ProcessMessageParams): Promise<ProcessMessageResult | undefined> {
  const {
    text, userId, username, userIdentity, platform, botConfig, config,
    say, setStatus, postToChannel, channelContext, recentChannelMessages, threadId,
    onTextDelta, onIntent, onToolStatus, onToolEnd, onUsageProgress,
  } = params;

  // D7 backstop (Discuss v2): a wiki page's Discuss thread runs on the Discuss
  // engine only (`src/wiki/discuss-engine.ts`): no persona, memories, goals,
  // extractors or personal tools. Whatever the entry point, never here.
  if (threadId && (await getThreadKind(threadId)) === "wiki") {
    throw new Error(`thread ${threadId} is a wiki page's Discuss thread; it runs on the Discuss engine, never through the chat pipeline`);
  }

  const isTelegram = platform.startsWith("telegram");
  const externalTracer = !!params.tracer;
  const t = params.tracer ?? new Tracer(`${platform}_message`, { botName: botConfig.name, userId, username, platform });
  const props: LogProps = { botName: botConfig.name, userId, username, platform };

  // Ensure user exists in DB (creates on first encounter, updates last_seen_at).
  // Skipped for autorespond (skipUserSave): there the `username` is the peer's
  // name and `userId` is the thread owner, so stamping it would overwrite the
  // owner's real username with the peer's name.
  const displayName = typeof userIdentity === "object" ? userIdentity.displayName : undefined;
  if (!params.skipUserSave) {
    // lockUsername on web: a web turn's `username` is `conversation.username`, a
    // label set explicitly via addChatUser — a passive turn must never rename an
    // established user (defends the hivemind-peer-name clobber). Telegram/Slack
    // leave it off so the authoritative platform display name keeps syncing.
    ensureUser({ id: userId, username: username || userId, displayName, platform, lockUsername: platform === "web" }).catch((err) => {
      log.warn("Failed to ensure user: {error}", { ...props, error: err instanceof Error ? err.message : String(err) });
    });
  }

  activityLog.push("message_in", text, {
    userId, username, botName: botConfig.name,
    ...(threadId ? { metadata: { threadId } } : {}),
  });
  agentStatus.set("receiving", username, undefined, { userId });
  // `userId` is what scopes both the waterfall and the phase indicator to this
  // turn's owner — a run without it is visible only on the operator surfaces.
  const requestId = agentStatus.startRequest(botConfig.name, "receiving", username, { userId });
  // THIS PIPELINE's one log line carrying message CONTENT — an 80-char preview
  // plus the username. (The Slack handlers, `voice-handler.ts` and
  // `response-handler.ts` log previews of their own; they are not reached from
  // here and are a follow-up.) On a personal instance that is the operator
  // reading their own chat; on the nais profile the pod's stdout is a shared log
  // aggregator and the previews are colleagues' messages, so the line drops to
  // `debug` (off by default) there.
  //
  // Branched HERE, at the call site, on the profile this function already
  // receives — NOT by raising the category's LogTape threshold, which would
  // also silence the two content-free lines around it ("Response sent…",
  // "Processing failed…") and leave a pod turn with no per-turn observability
  // at all. The `activity_log` push above keeps the FULL text: that row is
  // admin-zone by design and is how an operator reconstructs a turn.
  const preview = text.slice(0, 80) + (text.length > 80 ? "..." : "");
  const previewLevel = config.profile === "nais" ? "debug" : "info";
  log[previewLevel]("Message from {username}: \"{preview}\"", { ...props, preview });

  // Read by the catch below: whether the model call threw, and whether the
  // answer was stored before something after it did.
  let inModelCall = false;
  let answerStored = false;
  // A line an extractor sends once the turn is over. Like a topic command's
  // reply it is not stored, and a failed send never reaches the extractor.
  const turnOver = Promise.withResolvers<void>();
  const notify: Notify = (notice) =>
    trackSend(turnOver.promise.then(() => say(formatNotice(notice, platform), { notice: true })).catch((err) => {
      log.warn("Failed to send a notice: {error}", { ...props, error: err instanceof Error ? err.message : String(err) });
    }));
  const shownText = new ShownText();

  // The request is now tracked in agent-status. Everything from here — DB save,
  // prompt assembly, connector call — runs inside the try so any failure routes
  // through handleProcessError, which clears the request. Without this, a throw
  // before the connector call would orphan the request's entry in the
  // agent-status Map (it is only removed on completeRequest/clearRequest).
  try {
    let questionId: string | null = null;
    // Save user message to DB (skipped for autorespond — caller has already saved as role='peer')
    if (!params.skipUserSave) {
      t.start("db_save_user");
      questionId = await saveMessage({ userId, botName: botConfig.name, username, role: "user", content: text, platform, threadId, id: params.userMessageId });
      params.onUserMessageStored?.();
      t.end("db_save_user");
    }

    agentStatus.set("building_prompt", username, undefined, { userId });
    agentStatus.updatePhase(requestId, "building_prompt");
    const { fullSystemPrompt, userPrompt, recentMessages, meta: promptMeta } = await assemblePrompt({
      text, userId, username, userIdentity, threadId, botConfig,
      slackEnabled: !!postToChannel, channelContext, recentChannelMessages,
      ...(params.turnInstruction ? { turnInstruction: params.turnInstruction } : {}),
      tracer: t, logProps: props,
    });

    // Expose the originating thread to the hivemind MCP tool handlers for the
    // duration of the connector call so peer replies route back here, not into
    // `peer:<ns>/<name>`. See src/hivemind/active-turn.ts + correlation.ts.
    if (threadId) pushActiveTurn(botConfig.name, threadId);
    if (setStatus) await setStatus("Thinking...").catch(() => {});
    agentStatus.set("calling_claude", username, undefined, { userId });
    agentStatus.updatePhase(requestId, "calling_claude");
    setConnectorInfo(requestId, botConfig, config.claudeModel);
    const connectorType = botConfig.connector ?? "claude-cli";
    const connectorLabel = getConnectorLabel(connectorType);
    const effectiveModel = botConfig.model ?? config.claudeModel;
    const effectiveTimeout = botConfig.timeoutMs ?? config.claudeTimeoutMs;
    log.info("Calling {connector} (model: {model}, timeout: {timeout}ms)...", { ...props, connector: connectorLabel, model: effectiveModel, timeout: effectiveTimeout });
    t.start("claude", { connector: connectorType, requestedModel: effectiveModel });
    const progressCallback = shownText.follow(buildProgressCallback(
      { onTextDelta, onIntent, onToolStatus, onToolEnd, onUsageProgress, setStatus },
      requestId,
    ));
    // The connector call runs BOUND to this turn. Everything downstream of it —
    // the shared tool-result tail, the claude-cli stream parser — inherits the
    // async context, which is how a knowledge search gets filed against the
    // thread that actually made it instead of whichever turn happens to be on
    // top of the per-bot stack. See `hivemind/active-turn.ts`.
    inModelCall = true;
    const result = await runInActiveTurn(botConfig.name, threadId, () =>
      resolveConnector(botConfig)(userPrompt, config, botConfig, fullSystemPrompt, progressCallback));
    inModelCall = false;
    const toolCount = result.toolCalls?.length ?? 0;
    t.end("claude", {
      model: result.model,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      numTurns: result.numTurns,
      startupMs: result.startupMs,
      apiMs: result.durationApiMs,
      costUsd: result.costUsd,
      toolCount,
    });

    await attachToolSpans(t, result.toolCalls, !!config.tracingCaptureToolOutputs);

    const toolInfo = toolCount > 0 ? `, ${toolCount} tools: ${result.toolCalls!.map(tc => tc.displayName).join(", ")}` : "";
    log.info("Claude responded in {ms}ms ({numTurns} turns{toolInfo})", { ...props, ms: Math.round(t.summary().claude ?? 0), numTurns: result.numTurns, toolInfo });

    // Save assistant response to DB
    agentStatus.set("saving_response", username, undefined, { userId });
    agentStatus.updatePhase(requestId, "saving_response");
    t.start("db_save_response");
    const messageId = await saveMessage({
      userId,
      botName: botConfig.name,
      username,
      role: "assistant",
      content: result.result,
      costUsd: result.costUsd,
      durationMs: result.durationMs,
      model: result.model,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      contextTokens: result.contextTokens,
      cacheReadTokens: result.cacheReadTokens,
      cacheCreationTokens: result.cacheCreationTokens,
      platform,
      threadId,
      traceId: t.traceId,
    });
    answerStored = true;
    t.end("db_save_response");

    // What stood in the thread before the question. Without a thread the history spans all of them,
    // so none is «the one before». A question the caller stored is not found, and is the last row.
    const asked = recentMessages.findIndex((m) => m.id === questionId);
    const before = threadId ? recentMessages.slice(0, asked) : [];

    // Skip extractions for research/analysis flows (Jira task analysis etc.) and the
    // /chat buttons' instructions: machine-generated prompts, not the user's words.
    // A button puts its marker first; further in, `prompt:` is text the user pasted.
    const isMachinePrompt = text.includes("<!-- research:") || /^\s*<!-- prompt:/.test(text);
    if (!isMachinePrompt && !params.skipExtractions) {
      runExtractionPipelines(
        {
          userId, botName: botConfig.name,
          userMessage: text, assistantResponse: result.result,
          previousResponse: before.findLast((m) => m.role === "assistant")?.text,
          sourceMessageId: messageId, platform,
          sharedChat: isSharedChat(platform, params.groupChat),
          connector: botConfig.connector,
          haikuBackend: botConfig.haikuBackend,
          notify,
        },
        config,
        t.context,
      );
    }

    // Handle Slack channel post directives
    let responseText = result.result;
    if (postToChannel) {
      responseText = await handleChannelPosts(responseText, {
        postToChannel,
        botName: botConfig.name,
        userId,
        username,
      });
    }

    // Format and send based on platform
    const sendPhase = isTelegram ? "sending_telegram" : platform === "web" ? "sending_web" : "sending_slack";
    agentStatus.set(sendPhase, username, undefined, { userId });
    agentStatus.updatePhase(requestId, sendPhase);
    t.start("send");

    await formatAndSend({
      responseText,
      messageId,
      platform,
      sourceSlots: !!params.sourceCheck?.bot.answerSources,
      say,
      tracer: t,
      tokenStats: {
        inputTokens: result.inputTokens,
        contextTokens: result.contextTokens,
        outputTokens: result.outputTokens,
        costUsd: result.costUsd,
        startupMs: result.startupMs,
        apiMs: result.durationApiMs,
        contextWindow: botConfig.contextWindow,
      },
    });

    t.end("send");

    // Outside the extraction condition above: `skipExtractions` is always on for
    // an Entra user, whose answers are the ones to check.
    const askedByPerson = !params.skipUserSave && !params.turnInstruction && !isMachinePrompt;
    const checkHook = platform === "web" ? params.sourceCheck : undefined;
    if (checkHook && !askedByPerson) {
      tellSourceCheck(checkHook, { messageId, state: "none" });
    } else if (checkHook) {
      const earlier = asked > 0 ? before.findLast((m) => m.role === "user") : undefined;
      startSourceCheck({
        hook: checkHook,
        config,
        trace: t.context,
        userId,
        messageId,
        question: { id: questionId, text },
        earlier: earlier ? { id: earlier.id, text: earlier.text } : null,
        answer: responseText,
        toolCalls: result.toolCalls ?? [],
      });
    }

    // Push activity with timing metadata
    activityLog.push("message_out", responseText, {
      userId,
      username,
      botName: botConfig.name,
      durationMs: Math.round(t.totalMs()),
      costUsd: result.costUsd,
      metadata: {
        totalMs: t.totalMs(),
        startupMs: result.startupMs,
        apiMs: result.durationApiMs,
        promptBuildMs: t.summary().prompt_build ?? 0,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        model: result.model,
        numTurns: result.numTurns,
        ...(threadId ? { threadId } : {}),
      },
    });

    agentStatus.completeRequest(requestId, {
      traceId: t.traceId,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      numTurns: result.numTurns,
      toolCount,
    });
    // Clearing per-user too: without the owner here the pill stays lit forever.
    agentStatus.set("idle", undefined, undefined, { userId });
    if (!externalTracer) {
      t.finish("ok", { inputTokens: result.inputTokens, outputTokens: result.outputTokens });
    }

    logRequestTiming({ tracer: t, result, promptMeta, logProps: props });

    return {
      responseText,
      messageId,
      traceId: t.traceId,
      durationMs: Math.round(t.totalMs()),
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      costUsd: result.costUsd,
      model: result.model,
      numTurns: result.numTurns,
      contextTokens: result.contextTokens,
      cacheReadTokens: result.cacheReadTokens,
      cacheCreationTokens: result.cacheCreationTokens,
      toolCalls: result.toolCalls?.map((tc) => ({
        name: tc.name,
        displayName: tc.displayName,
        durationMs: tc.durationMs,
        tokensEstimate: tc.output ? Math.round(tc.output.length / 4) : undefined,
      })),
    };
  } catch (error) {
    params.onError?.(error);
    await handleProcessError({
      error,
      tracer: t,
      externalTracer,
      platform,
      say,
      userId,
      username,
      botName: botConfig.name,
      logProps: props,
      requestId,
      threadId,
      profile: config.profile,
      fromModel: inModelCall,
      answerStored,
      shownText: shownText.text(),
    });
    return undefined;
  } finally {
    if (threadId) popActiveTurn(botConfig.name, threadId);
    // On a timer, so the caller has read which message was the answer first.
    setTimeout(turnOver.resolve, 0);
  }
}
