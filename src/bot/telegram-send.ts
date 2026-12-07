import type { Api } from "grammy";
import { formatTelegramHtmlChunks, stripHtml } from "./telegram-format.ts";
import { getLog } from "../logging.ts";

const log = getLog("bot", "telegram-send");

/**
 * Markdown to one Telegram chat, as many messages as Telegram's cap needs (#902).
 * A chunk Telegram cannot parse is re-sent as plain text. A failure on the first
 * message throws, since nothing arrived and the caller may retry; a later failure
 * is logged and ends the send without throwing, so a retry never repeats what arrived.
 * Every proactive send (watcher alerts, scheduled tasks, goal reminders) goes through here.
 */
export async function sendTelegramMarkdown(
  api: Pick<Api, "sendMessage">,
  chatId: string,
  markdown: string,
  ctx: { botName: string; name: string },
): Promise<void> {
  const send = async (html: string) => {
    try {
      await api.sendMessage(chatId, html, { parse_mode: "HTML" });
    } catch (sendErr) {
      if (!(sendErr instanceof Error && sendErr.message.includes("can't parse entities"))) throw sendErr;
      log.warn("Telegram rejected HTML, falling back to plain text", ctx);
      await api.sendMessage(chatId, stripHtml(html));
    }
  };
  const chunks = formatTelegramHtmlChunks(markdown);
  // Nothing rendered ("", "   ", "---"): no call is made, so returning would read as
  // sent. Throw so the caller's error path runs (goal stays unsent, nothing is saved).
  if (chunks.length === 0) throw new Error("nothing to send: markdown rendered empty");
  for (const [i, html] of chunks.entries()) {
    try {
      await send(html);
    } catch (err) {
      if (i === 0) throw err;
      log.error("Telegram message \"{name}\" cut short: message {part} of {parts} failed, the rest not sent: {error}", {
        ...ctx, part: i + 1, parts: chunks.length, error: err instanceof Error ? err.message : String(err),
      });
      return;
    }
  }
}
