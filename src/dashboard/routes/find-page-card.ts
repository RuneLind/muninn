/** What the find box tells about a page, from a wiki's list as the server holds it. */
import { normalizeRelPath } from "../../wiki/rel-path.ts";
import type { WikiIndex } from "../../wiki/store.ts";
import type { WikiListing } from "../views/components/wiki-filter.ts";
import { drawnPage, seriesLabelFor, seriesLabels, type DrawnPage, type FindPage } from "../views/components/wiki-find.ts";

/** What the ranked page lacks: how many pages link to it, and the page that replaced it. */
export function moreOf(index: WikiIndex, p: Pick<FindPage, "relPath" | "parent" | "pairedBy">) {
  const next = p.pairedBy === "superseded" && p.parent ? index.pages.find((x) => x.relPath.toLowerCase() === p.parent!.toLowerCase()) : undefined;
  return { page: { backlinkCount: index.backlinks.get(normalizeRelPath(p.relPath))?.length ?? 0 }, next };
}

/** One page as the box tells about it, from the lists as they are. */
export function drawnFrom(index: WikiIndex, wiki: string, relPath: string, now = Date.now()): DrawnPage | null {
  const meta = index.pages.find((p) => p.relPath === relPath);
  if (!meta) return null;
  const { page, next } = moreOf(index, meta), listed: FindPage = { ...meta, wiki, linkCount: 0, ...page };
  return drawnPage(listed, now, seriesLabelFor(listed, seriesLabels(index.pages as unknown as readonly WikiListing[])), next);
}
