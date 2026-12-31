/** The made-up harbour map as the page has it, for the tests beside this file. */
import type { WikiPageMeta } from "../../../wiki/store.ts";
import { pageMapAnswer } from "../../../wiki/work-map/page-map-answer.ts";
import { harbourMap } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import type { PageMapAnswer } from "../../../wiki/work-map/page-map-types.ts";

export const TODAY = "2026-06-20";

export function harbourAnswer(): Promise<PageMapAnswer> {
  const { map, pages } = harbourMap(TODAY), backlinks = new Map<string, string[]>();
  for (const p of pages) for (const to of p.links) backlinks.set(to, [...(backlinks.get(to) ?? []), p.path]);
  const metas = pages.map((p) => ({ relPath: p.path, title: p.title, aliases: p.names, tags: p.tags, type: p.path.startsWith("concepts/") ? "concept" : "source", created: p.day }) as unknown as WikiPageMeta);
  return pageMapAnswer("harbour", map, { pages: metas, backlinks }, TODAY);
}
