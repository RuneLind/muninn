import type { Platform } from "../types.ts";

/**
 * One line muninn itself writes in chat: its own words as strings, and text from a user
 * or a model as `literal`, which `formatNotice` shows as written on every platform.
 */
export type ChatNotice = (string | { literal: string })[];

/** Sends the user a line once the turn is over. Returns at once and never throws. */
export type Notify = (notice: ChatNotice) => void;

/** Whether others than the user read the chat. `group` is what the platform does not say: a Telegram group. */
export function isSharedChat(platform: Platform, group = false): boolean {
  return group || platform === "slack_channel" || platform === "slack_unknown";
}

/** Characters that turn the reading order, also of the words after the literal. The joiners emoji and scripts need are not among them. */
const DIRECTION = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g;

/** `text` on one line as a literal, cut at `max` characters with the cut told. */
export function literal(text: string, max: number): ChatNotice {
  const chars = [...text.replace(DIRECTION, "").replace(/\s+/g, " ").trim()];
  if (chars.length <= max) return [{ literal: chars.join("") }];
  return [{ literal: `${chars.slice(0, max).join("")}…` }, ` (the first ${max} of ${chars.length} characters)`];
}
