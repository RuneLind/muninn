import type { Platform } from "../types.ts";

/**
 * One line muninn itself writes in chat: its own words as strings, and text from a user
 * or a model as `literal`, which `formatNotice` shows as written on every platform.
 */
export type ChatNotice = (string | { literal: string })[];

/** Sends the user a line once the turn is over. Returns at once and never throws. */
export type Notify = (notice: ChatNotice) => void;

/** The platforms whose rows `getTasksDueNow` and the goal reminder queries read (a test holds them equal). */
export function remindersReach(platform: Platform | null | undefined): boolean {
  return platform == null || platform === "telegram";
}

/** Whether others than the user read the chat. `group` is what the handler knows and the platform does not say:
 *  a Telegram group. An unknown Slack chat counts as shared. */
export function isSharedChat(platform: Platform, group = false): boolean {
  return group || platform === "slack_channel" || platform === "slack_unknown";
}

/** Whether a Slack message is such a line, which the bot said to nobody and a model is not given. A test holds it to every line. */
export const isNoticeText = (text: string): boolean =>
  /^(Schedule (saved|changed): `|Goal saved: `|No schedule was (saved|changed)|A stored schedule of yours was |Another schedule in the same message |`[^`]*`( \(the first \d+ of \d+ characters\))? was not changed: )/.test(text);

export const NO_REMINDERS = " No reminder will be sent for it, because reminders only go out on Telegram.";

/** `text` on one line as a literal, cut at `max` characters with the cut told, so the line fits one message. */
export function literal(text: string, max: number): ChatNotice {
  const chars = [...text.replace(/\s+/g, " ").trim()];
  if (chars.length <= max) return [{ literal: chars.join("") }];
  return [{ literal: `${chars.slice(0, max).join("")}…` }, ` (the first ${max} of ${chars.length} characters)`];
}

/** A stored title, which is one short line by nature. */
export const titleLiteral = (title: string): ChatNotice => literal(title, 200);
