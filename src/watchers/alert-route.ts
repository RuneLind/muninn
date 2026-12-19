/** Where each watcher alert goes: to the phone now, or into the next digest. Pure. */
import type { BotConfig } from "../bots/config.ts";
import type { Watcher, WatcherAlert } from "../types.ts";
import { HEALTH_ALERT_SOURCE } from "./source-health.ts";

/** `now-silent` is sent whole at once, without sound. */
export type AlertRoute = "now" | "now-silent" | "held";

const WEEK_MS = 7 * 24 * 3_600_000;

/** The digest slots, or null when the bot's switch is off. */
export function digestSlots(botConfig: Pick<BotConfig, "alertDigest">): string[] | null {
  const slots = botConfig.alertDigest?.slots;
  return slots?.length ? slots : null;
}

/** The weekly X and Anthropic digests are already one message for a week. */
function isWeeklyDigest({ type, intervalMs }: Pick<Watcher, "type" | "intervalMs">): boolean {
  return (type === "x" || type === "anthropic") && intervalMs >= WEEK_MS;
}

/** Whether an X row or an Anthropic digest row hands over each post it picks as an alert of its
 *  own. Only when the whole run is held: a message sent now, and a Slack mirror, keep today's text. */
export function itemMode(
  watcher: Pick<Watcher, "type" | "intervalMs" | "config" | "forceNextRun">,
  botConfig: Pick<BotConfig, "alertDigest">,
): boolean {
  const config = (watcher.config ?? {}) as { digest?: boolean; slackChannels?: string[] };
  if (digestSlots(botConfig) === null || watcher.forceNextRun || config.slackChannels?.length || isWeeklyDigest(watcher)) return false;
  return watcher.type === "x" || (watcher.type === "anthropic" && !!config.digest);
}

/** Urgency alone decides nothing: an Anthropic item scored 0.85 is `high` too, and waits. */
export function alertRoute(
  watcher: Pick<Watcher, "type" | "intervalMs">,
  alert: Pick<WatcherAlert, "source" | "urgency">,
  { forced, digestOn }: { forced: boolean; digestOn: boolean },
): AlertRoute {
  if (!digestOn || forced || alert.source === HEALTH_ALERT_SOURCE) return "now";
  if (watcher.type === "email" && alert.urgency === "high") return "now";
  if (isWeeklyDigest(watcher)) return "now-silent";
  return "held";
}
