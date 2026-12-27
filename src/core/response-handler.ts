import type { Platform } from "../types.ts";
import type { Tracer } from "../tracing/index.ts";
import { formatTelegramHtmlChunks, TELEGRAM_MAX_MESSAGE, visibleLength } from "../bot/telegram-format.ts";
import { escapeSlackText, formatSlackMrkdwn, slackCodeSpan } from "../slack/slack-format.ts";
import { formatAnswerHtml, type AnswerHtmlOptions } from "../web/answer-html.ts";
import { escapeHtml } from "../format/markdown-core.ts";
import type { ChatNotice } from "../utils/chat-notice.ts";
import { activityLog } from "../observability/activity-log.ts";
import { getLog } from "../logging.ts";
import { loggedError, loggedText } from "../observability/logged-error.ts";

const log = getLog("core", "response-handler");

// ── Slack channel post extraction ──────────────────────────────────────────

interface ChannelPost {
  channel: string;
  message: string;
}

/** System prompt addition that tells Claude it can post to Slack channels */
export function slackPostCapability(channelContext?: string): string {
  const channelInfo = channelContext
    ? `\nThe current conversation is happening in ${channelContext}.`
    : "";
  return `

## Slack Channel Posting
You can post messages directly to Slack channels using this directive in your response:${channelInfo}

<slack-post channel="#channel-name">
Your message here (write STANDARD MARKDOWN — **bold**, *italic*, [text](url); it is converted to Slack formatting on send)
</slack-post>

Rules:
- Use the channel name with # prefix (e.g. #general, #random, #tech-talk)
- The directive will be extracted from your response and posted as a top-level message in the channel
- Any text outside <slack-post> tags will be sent as your normal reply in the current conversation
- You can include multiple <slack-post> directives for different channels
- Only use this when the user explicitly asks you to post something in a channel`;
}

/** Parse <slack-post channel="#name">content</slack-post> from Claude's response.
 *  Also handles incomplete tags (missing closing tag, e.g. from interrupted responses). */
export function extractChannelPosts(text: string): { cleanText: string; posts: ChannelPost[] } {
  const posts: ChannelPost[] = [];
  // First pass: complete tags
  let cleanText = text.replace(
    /<slack-post\s+channel="([^"]+)">([\s\S]*?)<\/slack-post>/g,
    (_match, channel: string, message: string) => {
      posts.push({ channel: channel.trim(), message: message.trim() });
      return "";
    },
  );
  // Second pass: incomplete tags (no closing tag — use rest of text as message).
  // Anchor the opening tag to the start of a line, allowing leading whitespace
  // (/m + ^\s*) so a prose mention of "<slack-post …>" mid-sentence isn't
  // swallowed as a directive, while an indented tag — or one left with a leading
  // space after pass 1 stripped a complete tag before it — is still rescued.
  // No /g: the greedy [\s\S]* already runs to end-of-string, so there's only
  // one match.
  cleanText = cleanText.replace(
    /^\s*<slack-post\s+channel="([^"]+)">([\s\S]*)$/m,
    (_match, channel: string, message: string) => {
      const trimmed = message.trim();
      if (trimmed) {
        posts.push({ channel: channel.trim(), message: trimmed });
      }
      return "";
    },
  );
  return { cleanText: cleanText.trim(), posts };
}

// ── Slack channel posting ──────────────────────────────────────────────────

export interface ChannelPostContext {
  postToChannel: (channel: string, message: string) => Promise<void>;
  botName: string;
  userId: string;
  username: string;
}

/**
 * Extract <slack-post> directives from a response, post each to the target
 * channel, and return the cleaned response text (with directives removed).
 */
export async function handleChannelPosts(
  responseText: string,
  ctx: ChannelPostContext,
): Promise<string> {
  const props = { botName: ctx.botName, userId: ctx.userId, username: ctx.username };
  const { cleanText, posts } = extractChannelPosts(responseText);
  if (posts.length > 0) {
    log.info("extractChannelPosts: found {count} post(s), cleanText length={len}", { ...props, count: posts.length, len: cleanText.length });
  }
  if (posts.length === 0 && responseText.includes("<slack-post")) {
    log.warn("Response contains \"<slack-post\" but no posts were extracted!", props);
  }
  const failedPosts: string[] = [];
  for (const post of posts) {
    // The model wrote it, and only `postToChannel` finds out if there is such a channel.
    const channel = loggedText(post.channel);
    try {
      log.info("Posting to channel {channel}: \"{preview}\"", { ...props, channel, preview: loggedText(post.message, 80) });
      await ctx.postToChannel(post.channel, formatSlackMrkdwn(post.message));
      activityLog.push("slack_channel_post", post.message, {
        userId: ctx.userId, username: ctx.username, botName: ctx.botName,
        metadata: { channel: post.channel },
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      log.error("Failed to post to {channel}: {error}", { ...props, channel, error: loggedError(err) });
      failedPosts.push(`${post.channel}: ${errMsg}`);
    }
  }
  let result = cleanText;
  if (failedPosts.length > 0) {
    result += `\n\n_Klarte ikke poste til kanal:_\n${failedPosts.map(f => `• ${f}`).join("\n")}`;
  }
  return result;
}

// ── Platform-specific formatting & sending ─────────────────────────────────

export interface SendResponseParams {
  responseText: string;
  /** The stored row's id, passed on to `say`. */
  messageId?: string;
  platform: Platform;
  /** The answer is one that gets checked: leave room for its marks. */
  sourceSlots?: boolean;
  say: (message: string, opts?: { messageId?: string }) => Promise<void>;
  tracer: Tracer;
  /** Token stats for the Telegram footer */
  tokenStats?: {
    inputTokens: number;
    contextTokens?: number;
    outputTokens: number;
    costUsd: number;
    startupMs?: number;
    apiMs: number;
    contextWindow?: number;
  };
}

/** A text as the messages one platform takes: no footer, none when empty. */
export function formatForPlatform(text: string, platform: Platform, opts?: AnswerHtmlOptions): string[] {
  if (platform.startsWith("telegram")) return formatTelegramHtmlChunks(text);
  const formatted = platform === "web" ? formatAnswerHtml(text, opts) : formatSlackMrkdwn(text);
  return formatted.trim() ? [formatted] : [];
}

/**
 * A notice as one platform message. Its literals sit in code spans, where no platform
 * formats, links or mentions anything, and never pass through the markdown formatters.
 */
export function formatNotice(notice: ChatNotice, platform: Platform): string {
  const slack = platform.startsWith("slack");
  return notice
    .map((part) => {
      if (typeof part === "string") return slack ? escapeSlackText(part) : escapeHtml(part);
      return slack ? slackCodeSpan(part.literal) : `<code>${escapeHtml(part.literal)}</code>`;
    })
    .join("");
}

/**
 * Format a response for the target platform and send it via say().
 * Handles Telegram HTML + footer + message splitting, web HTML, and Slack mrkdwn.
 */
export async function formatAndSend(params: SendResponseParams): Promise<void> {
  const { responseText, platform, say, tracer, tokenStats } = params;
  const isTelegram = platform.startsWith("telegram");

  if (isTelegram) {
    const footer = `\n\n<i>\u23F1 ${tracer.formatTelegram({
      inputTokens: tokenStats?.contextTokens ?? tokenStats?.inputTokens ?? 0,
      outputTokens: tokenStats?.outputTokens ?? 0,
      costUsd: tokenStats?.costUsd ?? 0,
      startupMs: tokenStats?.startupMs,
      apiMs: tokenStats?.apiMs ?? 0,
      contextWindow: tokenStats?.contextWindow,
    })}</i>`;
    // Cut between whole tags (never inside a <pre>), and measure the footer onto the
    // last message: if it does not fit there, chunk again with its room reserved.
    const footerLength = visibleLength(footer);
    let chunks = formatTelegramHtmlChunks(responseText);
    if (chunks.length > 0 && visibleLength(chunks.at(-1)!) + footerLength > TELEGRAM_MAX_MESSAGE) {
      chunks = formatTelegramHtmlChunks(responseText, TELEGRAM_MAX_MESSAGE - footerLength);
    }
    if (chunks.length === 0) chunks = [""];
    for (const [i, chunk] of chunks.entries()) await say(i === chunks.length - 1 ? chunk + footer : chunk);
  } else {
    for (const part of formatForPlatform(responseText, platform, { sourceSlots: params.sourceSlots })) await say(part, { messageId: params.messageId });
  }
}
