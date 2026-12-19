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

/** Urgency alone decides nothing: an Anthropic item scored 0.85 is `high` too, and waits. */
export function alertRoute(
  watcher: Pick<Watcher, "type" | "intervalMs">,
  alert: Pick<WatcherAlert, "source" | "urgency">,
  { forced, digestOn }: { forced: boolean; digestOn: boolean },
): AlertRoute {
  if (!digestOn || forced || alert.source === HEALTH_ALERT_SOURCE) return "now";
  if (watcher.type === "email" && alert.urgency === "high") return "now";
  // The weekly digests are already one message for a week.
  if ((watcher.type === "x" || watcher.type === "anthropic") && watcher.intervalMs >= WEEK_MS) return "now-silent";
  return "held";
}
