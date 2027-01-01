import { App, webApi } from "@slack/bolt";
import type { Config } from "../config.ts";
import type { BotConfig } from "../bots/config.ts";
import { createSlackMessageHandler } from "./handler.ts";
import { createAssistantHandler } from "./handlers/assistant-dm.ts";
import { registerChannelMentionHandler } from "./handlers/channel-mention.ts";
import { handleThreadFollowUp } from "./handlers/thread-follow-up.ts";
import { handleDirectMessage } from "./handlers/direct-message.ts";
import { createThreadTracker } from "./thread-tracker.ts";
import { getLog } from "../logging.ts";

const log = getLog("bot", "slack");

const ASK_LIMIT_MS = 10_000;
const MAX_WAIT_MS = 5 * 60_000;
const SLOW_START_MS = 60_000;

/** For tests: another server than Slack's, and waits that are not waited. */
interface StartOverrides {
  slackApiUrl?: string;
  sleep?: (ms: number) => Promise<void>;
  askLimitMs?: number;
  slowStartMs?: number;
}

/**
 * Starts the bot's Slack app, and tries again until Slack lets it in: nothing else does so later. No reason ends it,
 * because a refusal can be lifted at Slack. `onTrouble` gets each new reason once, and whether it is that the account
 * is turned off at Slack, which is no fault here.
 *
 * Both of Slack's answers are asked for here, before there is a Bolt app. Bolt repeats most refusals in silence, some
 * of them for ever, and an app given up on while it does so can still connect beside the next one and answer every
 * message twice. So a Bolt app whose start is still open is never given up on, only reported.
 */
export async function startSlackApp(
  config: Config,
  botConfig: BotConfig,
  onTrouble: (reason: string, turnedOff: boolean) => void,
  test: StartOverrides = {},
): Promise<App> {
  const told = new Set<string>();
  const tell = (reason: string, turnedOff = false) => {
    if (told.has(reason)) return;
    told.add(reason);
    onTrouble(reason, turnedOff);
  };
  for (let waitMs = 1000; ; waitMs = Math.min(waitMs * 2, MAX_WAIT_MS)) {
    try {
      const who = await withinLimit(askSlack(botConfig, test), test.askLimitMs ?? ASK_LIMIT_MS);
      return await createSlackApp(config, botConfig, who, tell, test);
    } catch (err) {
      // Cut: an answer that is no JSON comes back whole as the reason.
      const turnedOff = (err as { data?: { error?: unknown } } | null)?.data?.error === "account_inactive";
      tell((err instanceof Error ? err.message : String(err)).slice(0, 200), turnedOff);
      const slackAsksMs = ((err as { retryAfter?: number } | null)?.retryAfter ?? 0) * 1000;
      await (test.sleep ?? Bun.sleep)(Math.max(waitMs, slackAsksMs));
    }
  }
}

/** The client's own time limit misses an answer that stops halfway. */
async function withinLimit<T>(asking: Promise<T>, ms: number): Promise<T> {
  let timer: Timer | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Slack did not answer in ${ms / 1000} s`)), ms);
  });
  return Promise.race([asking, limit]).finally(() => clearTimeout(timer));
}

/** Who the bot is, and whether it may open a socket. Throws on every other answer than yes. */
async function askSlack(botConfig: BotConfig, test: StartOverrides): Promise<{ botId?: string; botUserId?: string }> {
  const options = {
    ...(test.slackApiUrl ? { slackApiUrl: test.slackApiUrl } : {}),
    timeout: 2 * ASK_LIMIT_MS, // lets go of a call that is never answered, after `withinLimit` has given up on it
    retryConfig: { retries: 0 },
    rejectRateLimitedCalls: true,
  };
  const who = await new webApi.WebClient(botConfig.slackBotToken, options).auth.test();
  const socket = await new webApi.WebClient(botConfig.slackAppToken, options).apps.connections.open({});
  if (!socket.url) throw new Error("Slack gave no address for the socket");
  return { botId: who.bot_id, botUserId: who.user_id };
}

/** One start. Rejects only when Bolt has nothing left running, so it is safe to start another. */
async function createSlackApp(
  config: Config,
  botConfig: BotConfig,
  who: { botId?: string; botUserId?: string },
  tell: (reason: string) => void,
  test: StartOverrides,
): Promise<App> {
  const bn = botConfig.name;

  const { trackThread, isTrackedThread } = createThreadTracker();

  const app = new App({
    token: botConfig.slackBotToken!,
    appToken: botConfig.slackAppToken!,
    socketMode: true,
    ...who, // or Bolt asks Slack again, and nobody hears a refusal
    ...(test.slackApiUrl ? { clientOptions: { slackApiUrl: test.slackApiUrl } } : {}),
  });

  const handleMessage = createSlackMessageHandler(config, botConfig);

  // 1. Assistant DM handler (Slack sidebar)
  const assistant = createAssistantHandler(app, botConfig, handleMessage);
  app.assistant(assistant);

  // 2. @mention handler in channels
  registerChannelMentionHandler(app, botConfig, handleMessage, trackThread);

  // 3. Handle DMs and follow-up messages in tracked threads
  app.message(async ({ message, say, client }) => {
    // Skip bot messages
    if ("bot_id" in message && message.bot_id) return;
    if ("subtype" in message && message.subtype) return;

    const text = "text" in message ? (message.text ?? "") : "";
    const userId = "user" in message ? (message.user ?? "unknown") : "unknown";
    const channel = "channel" in message ? message.channel : "";
    const threadTs = "thread_ts" in message ? (message.thread_ts as string) : "";
    const isDM = channel.startsWith("D");

    if (!text) return;

    // Check if this is a follow-up in a tracked channel thread
    if (threadTs && channel) {
      const handled = await handleThreadFollowUp(
        app, client, botConfig, handleMessage, isTrackedThread,
        userId, text, channel, threadTs,
      );
      if (handled) return;
    }

    // Skip all non-DM messages that aren't in a tracked thread (no passive channel listening)
    if (!isDM) return;

    // Skip threaded DMs that aren't tracked
    if (threadTs) return;

    // 4. Regular DM handler
    await handleDirectMessage(app, client, botConfig, handleMessage, say, userId, text, channel);
  });

  const slowMs = test.slowStartMs ?? SLOW_START_MS;
  const slow = setTimeout(
    () => tell(`no connection after ${slowMs / 1000} s. It may still come; if it does not, restart muninn`),
    slowMs,
  );
  try {
    await app.start();
  } finally {
    clearTimeout(slow);
  }
  log.info("Slack app started in Socket Mode", { botName: bn });

  return app;
}
