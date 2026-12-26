/** Whose day the first page shows. A module of its own, since the menu asks too and may not import the routes. */
import { authMode } from "../auth/policy.ts";
import { discoverAllBots, resolveSummarizerBot, type BotConfig } from "../bots/config.ts";
import type { MuninnProfile } from "../config.ts";
import { droppedRouteGroups } from "./route-groups.ts";

type DayBot = BotConfig & { wikiDir: string };

const hasWiki = (bot: BotConfig | undefined): bot is DayBot => !!bot?.wikiDir;

/**
 * The bot that saves, or the one `asked` for when that has a wiki too. Null where `/` stays the old page:
 * the day shows mail subjects, so it is served only with auth off, and only where the summaries are.
 */
export function dayBot(profile: MuninnProfile, asked?: string): DayBot | null {
  if (authMode() !== "off" || droppedRouteGroups(profile).has("summaries")) return null;
  const bots = discoverAllBots();
  const saver = resolveSummarizerBot(bots);
  if (!hasWiki(saver)) return null;
  return bots.filter(hasWiki).find((b) => b.name === asked) ?? saver;
}
