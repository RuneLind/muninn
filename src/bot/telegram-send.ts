import { InputFile, type Api } from "grammy";
import { formatTelegramHtml, formatTelegramHtmlChunks, stripHtml } from "./telegram-format.ts";
import { getLog } from "../logging.ts";
import { loggedError } from "../observability/logged-error.ts";

const log = getLog("bot", "telegram-send");

/**
 * Markdown to one Telegram chat, as many messages as Telegram's cap needs (#902).
 * A chunk Telegram cannot parse is re-sent as plain text. A failure on the first
 * message throws, since nothing arrived and the caller may retry; a later failure
 * is logged and ends the send without throwing, so a retry never repeats what arrived.
 * `ctx` is only logged, so a caller gives a title as `loggedTitle` (`src/observability/logged-error.ts`).
 * Every proactive send (watcher alerts, scheduled tasks, goal reminders) goes through here.
 * `silent` delivers without sound or vibration.
 * Returns the id of the last message that arrived, the one the chat handler anchors a
 * reaction on too; the caller stores it on the row it saves.
 */
export async function sendTelegramMarkdown(
  api: Pick<Api, "sendMessage">,
  chatId: string,
  markdown: string,
  ctx: { botName: string; name: string },
  opts: { silent?: boolean } = {},
): Promise<number> {
  const quiet = opts.silent ? { disable_notification: true } : undefined;
  const send = async (html: string): Promise<number> => {
    try {
      return (await api.sendMessage(chatId, html, { parse_mode: "HTML", ...quiet })).message_id;
    } catch (sendErr) {
      if (!isParseRefusal(sendErr)) throw sendErr;
      log.warn("Telegram rejected HTML, falling back to plain text", ctx);
      return (await (quiet ? api.sendMessage(chatId, stripHtml(html), quiet) : api.sendMessage(chatId, stripHtml(html)))).message_id;
    }
  };
  const chunks = formatTelegramHtmlChunks(markdown);
  // Nothing rendered ("", "   ", "---"): no call is made, so returning would read as
  // sent. Throw so the caller's error path runs (goal stays unsent, nothing is saved).
  if (chunks.length === 0) throw new Error("nothing to send: markdown rendered empty");
  let lastMessageId!: number;
  for (const [i, html] of chunks.entries()) {
    try {
      lastMessageId = await send(html);
    } catch (err) {
      if (i === 0) throw err;
      log.error("Telegram message \"{name}\" cut short: message {part} of {parts} failed, the rest not sent: {error}", {
        ...ctx, part: i + 1, parts: chunks.length, error: loggedError(err),
      });
      break;
    }
  }
  return lastMessageId;
}

/**
 * A picture with a markdown caption to one Telegram chat, and as plain text when Telegram cannot
 * parse it. The caller keeps the caption within Telegram's 1,024 visible characters. `signal` gives the
 * send up; whether it arrived is then not known. It takes the bytes, not a path: stopping an upload that
 * is read from a file can throw outside the promise. Returns the message's id.
 */
export async function sendTelegramPhoto(
  api: Pick<Api, "sendPhoto">,
  chatId: string,
  photo: { name: string; bytes: Uint8Array },
  caption: string,
  ctx: { botName: string; name: string },
  { silent, signal }: { silent?: boolean; signal?: AbortSignal } = {},
): Promise<number> {
  const html = formatTelegramHtml(caption);
  const send = async (other: { caption: string; parse_mode?: "HTML" }) =>
    // grammY types its signal by a package of its own; at run time it is the global one.
    (await api.sendPhoto(chatId, new InputFile(photo.bytes, photo.name), { ...other, disable_notification: silent }, signal as Parameters<Api["sendPhoto"]>[3])).message_id;
  try {
    return await send({ caption: html, parse_mode: "HTML" });
  } catch (sendErr) {
    if (!isParseRefusal(sendErr)) throw sendErr;
    log.warn("Telegram rejected HTML, falling back to plain text", ctx);
    return send({ caption: stripHtml(html) });
  }
}

const isParseRefusal = (err: unknown) => err instanceof Error && err.message.includes("can't parse entities");
