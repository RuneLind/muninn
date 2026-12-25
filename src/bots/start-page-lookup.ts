/** Which bot's start block a wiki's first page shows. */
import { getLog } from "../logging.ts";
import { discoverAllBots, wikiSynthesisInputsKey, type BotConfig } from "./config.ts";
import type { StartPageConfig } from "./start-page.ts";

const log = getLog("bots", "start-page");

export interface StartPageHit {
  bot: string;
  page: StartPageConfig;
}

/** The start blocks by wiki name, in discovery order: the first bot that names a wiki wins. */
export function startPagesOf(bots: readonly Pick<BotConfig, "name" | "startPage">[]): Map<string, StartPageHit> {
  const byWiki = new Map<string, StartPageHit>();
  for (const { name, startPage } of bots) {
    if (!startPage) continue;
    const key = startPage.wiki.toLowerCase();
    const first = byWiki.get(key);
    if (first) {
      log.warn('Bots "{first}" and "{second}" both have a startPage for wiki "{wiki}": "{first}" is used', { first: first.bot, second: name, wiki: startPage.wiki });
    } else byWiki.set(key, { bot: name, page: startPage });
  }
  return byWiki;
}

let readFor: string | null = null;
let held = new Map<string, StartPageHit>();

/** Read by every opening of a wiki, so the bots are discovered again only when
 *  a bot folder or config changed; the check is a `readdir` and `stat`s. */
export function startPages(): ReadonlyMap<string, StartPageHit> {
  const now = wikiSynthesisInputsKey();
  if (now !== readFor) {
    held = startPagesOf(discoverAllBots());
    readFor = now;
  }
  return held;
}

export const startPageFor = (wiki: string | undefined): StartPageHit | undefined => (wiki ? startPages().get(wiki.toLowerCase()) : undefined);
