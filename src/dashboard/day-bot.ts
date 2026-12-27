/** Whose day the first page shows. */
import { authMode } from "../auth/policy.ts";
import { discoverAllBots, findSummarizerBot, type BotConfig } from "../bots/config.ts";
import type { MuninnProfile } from "../config.ts";
import { droppedRouteGroups } from "./route-groups.ts";

type DayBot = BotConfig & { wikiDir: string };

const hasWiki = (bot: BotConfig | undefined): bot is DayBot => !!bot?.wikiDir;

/**
 * Finds the bot that saves, or the one `asked` for when that has a wiki too. Null where `/` stays the old page:
 * the day shows mail subjects, so it is served only with auth off, and only where the summaries are. The bots
 * are read from disk once, here; who saves is asked each time, because it can be changed at /models.
 */
export function dayBots(profile: MuninnProfile): (asked?: string) => DayBot | null {
  const bots = droppedRouteGroups(profile).has("summaries") ? [] : discoverAllBots();
  return (asked) => {
    const saver = findSummarizerBot(bots).bot;
    if (authMode() !== "off" || !hasWiki(saver)) return null;
    return bots.filter(hasWiki).find((b) => b.name === asked) ?? saver;
  };
}
