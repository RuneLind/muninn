/** The made-up maps as the page has them, for the tests beside this file. */
import type { WikiPageMeta } from "../../../wiki/store.ts";
import { pageMapAnswer } from "../../../wiki/work-map/page-map-answer.ts";
import { crowdedMap, harbourMap, type HarbourPage } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import type { PageMapAnswer } from "../../../wiki/work-map/page-map-types.ts";
import type { PageMap } from "../../../wiki/work-map/page-map.ts";

export const TODAY = "2026-06-20";

export const harbourAnswer = (): Promise<PageMapAnswer> => answerOf("harbour", harbourMap(TODAY));

function answerOf(wiki: string, { map, pages }: { map: PageMap; pages: readonly HarbourPage[] }): Promise<PageMapAnswer> {
  const backlinks = new Map<string, string[]>();
  for (const p of pages) for (const to of p.links) backlinks.set(to, [...(backlinks.get(to) ?? []), p.path]);
  const metas = pages.map((p) => ({ relPath: p.path, title: p.title, aliases: p.names, tags: p.tags, type: p.path.startsWith("concepts/") ? "concept" : "source", created: p.day }) as unknown as WikiPageMeta);
  return pageMapAnswer(wiki, map, { pages: metas, backlinks }, TODAY);
}

export const crowdedAnswer = (): Promise<PageMapAnswer> => answerOf("valley", crowdedMap(TODAY));
