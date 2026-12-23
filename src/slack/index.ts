import { App } from "@slack/bolt";
import type { Config } from "../config.ts";
import type { BotConfig } from "../bots/config.ts";
import { createSlackMessageHandler } from "./handler.ts";
import { createAssistantHandler } from "./handlers/assistant-dm.ts";
import { registerChannelMentionHandler } from "./handlers/channel-mention.ts";
import { handleThreadFollowUp } from "./handlers/thread-follow-up.ts";
import { handleDirectMessage } from "./handlers/direct-message.ts";
import { createThreadTracker } from "./thread-tracker.ts";
import { getLog } from "../logging.ts";
import { changed } from "../utils/log-on-change.ts";

const log = getLog("bot", "slack");

const MAX_WAIT_MS = 5 * 60_000;

/**
 * Starts the bot's Slack app, and starts it again until it is connected: nothing else does so later. No reason ends it.
 * A refusal can be lifted at Slack, and asking every 5 minutes costs nothing. `onFailure` gets each new reason once.
 * A start that fails leaves no socket behind: Bolt throws before it opens one.
 */
export async function startSlackApp(
  config: Config,
  botConfig: BotConfig,
  onFailure: (reason: string) => void,
  test: { slackApiUrl?: string; sleep?: (ms: number) => Promise<void> } = {},
): Promise<App> {
  for (let waitMs = 1000; ; waitMs = Math.min(waitMs * 2, MAX_WAIT_MS)) {
    try {
      return await createSlackApp(config, botConfig, test.slackApiUrl);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      if (changed(`slack-start:${botConfig.name}`, reason)) onFailure(reason);
      await (test.sleep ?? Bun.sleep)(waitMs);
    }
  }
}

/** One start. `slackApiUrl` is for tests: another server than Slack's. */
async function createSlackApp(config: Config, botConfig: BotConfig, slackApiUrl?: string): Promise<App> {
  const bn = botConfig.name;

  const { trackThread, isTrackedThread } = createThreadTracker();

  const app = new App({
    token: botConfig.slackBotToken!,
    appToken: botConfig.slackAppToken!,
    socketMode: true,
    deferInitialization: true,
    ...(slackApiUrl ? { clientOptions: { slackApiUrl } } : {}),
  });
  // Asks Slack who the bot is, and throws when the account is refused. Without it Bolt asks in its constructor, and the
  // start goes on and reports the app connected whatever the answer was.
  await app.init();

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

  await app.start();
  log.info("Slack app started in Socket Mode", { botName: bn });

  return app;
}
