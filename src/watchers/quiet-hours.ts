import { getUserSettings } from "../db/user-settings.ts";
import type { UserSettings } from "../types.ts";

export async function isQuietHours(userId: string): Promise<boolean> {
  return inQuietHours(await getUserSettings(userId), new Date());
}

export function inQuietHours(settings: UserSettings, at: Date): boolean {
  if (settings.quietStart == null || settings.quietEnd == null) return false;

  const now = getHourInTimezone(settings.timezone, at);

  // Handle overnight ranges like 22:00-08:00
  if (settings.quietStart > settings.quietEnd) {
    return now >= settings.quietStart || now < settings.quietEnd;
  }
  return now >= settings.quietStart && now < settings.quietEnd;
}

function getHourInTimezone(timezone: string, at: Date): number {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "numeric",
    hour12: false,
  });
  return Number(formatter.format(at));
}
