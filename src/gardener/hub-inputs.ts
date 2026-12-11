/**
 * The wiki-page adapter for hub drafts (plan `muninn-theme-map-hub-drafts`,
 * P2): which source pages a hub draft reads, recomputed from the current files
 * and never from the stored map item, and their `HarvestedDoc` form.
 *
 *  - drift: the active sources (the digest's 28-day window) linking the hub,
 *    created after its `updated:`, newest first — the digest's `sinceUpdate`
 *    set for that hub;
 *  - gap: the item's cited pages, then the active sources sharing the cited
 *    pages' most common tag, ranked by how many of the cited pages' tags they
 *    share.
 *
 * The first {@link HUB_READ_MAX} are read in full (cut at 4,000 characters by
 * the prompt) and are the draft's `sourceDocs`; the next {@link HUB_LIST_MAX}
 * are named in one line each.
 */

import { normalizeRelPath } from "../wiki/rel-path.ts";
import { fenceOpener, maskFencedCode } from "../utils/markdown-scan.ts";
import { stripFrontmatter } from "../wiki/render.ts";
import { activeSources, createdDayOf, isHubCandidate, type ThemeDigestPage } from "../wiki/work-map/theme-digest.ts";
import type { WikiProposalSourceDoc } from "../db/wiki-proposals.ts";
import type { HarvestedDoc } from "./types.ts";

export const HUB_READ_MAX = 12;
export const HUB_LIST_MAX = 30;
/** One listed line's cap. */
const LISTED_LINE_MAX = 240;

/** The page fields the adapter reads; a `WikiPageMeta` satisfies it. */
export type HubInputPage = ThemeDigestPage & { url?: string };

/** The day a hub was last updated, as the digest reads it. */
export function hubUpdatedDay(hub: Pick<HubInputPage, "updated" | "created" | "gitCreatedMs">): string | undefined {
  return hub.updated?.match(/^(\d{4}-\d{2}-\d{2})/)?.[1] ?? createdDayOf(hub);
}

/**
 * The active sources linking `hubRel` created after its update, newest first.
 * The digest's own rules: a link counts through `outgoing` (normalized keys),
 * the hub must be a hub candidate, and a hub with no date has none.
 */
export function driftInputRels(
  pages: readonly HubInputPage[],
  outgoing: ReadonlyMap<string, readonly string[]>,
  hubRel: string,
  nowMs: number,
): string[] {
  const hub = pages.find((p) => p.relPath === hubRel);
  if (!hub || !isHubCandidate(hub)) return [];
  const updated = hubUpdatedDay(hub);
  if (!updated) return [];
  // The digest maps each outgoing key back to a relPath through the LAST page
  // holding that key; a hub shadowed that way is not this hub.
  const keyToRel = new Map(pages.map((p) => [normalizeRelPath(p.relPath), p.relPath]));
  const hubKey = normalizeRelPath(hubRel);
  if (keyToRel.get(hubKey) !== hubRel) return [];
  return activeSources(pages, nowMs)
    .filter((s) => s.created > updated && (outgoing.get(normalizeRelPath(s.relPath)) ?? []).includes(hubKey))
    .map((s) => s.relPath);
}

/**
 * A gap item's inputs: its cited pages (those still in the wiki, in item
 * order), then the active sources carrying the cited pages' most common tag,
 * most shared cited tags first, newest first within a score.
 */
export function gapInputRels(pages: readonly HubInputPage[], cited: readonly string[], nowMs: number): string[] {
  const byKey = new Map(pages.map((p) => [normalizeRelPath(p.relPath), p]));
  const citedPages: HubInputPage[] = [];
  const seen = new Set<string>();
  for (const rel of cited) {
    const p = byKey.get(normalizeRelPath(rel));
    if (!p || seen.has(p.relPath)) continue;
    seen.add(p.relPath);
    citedPages.push(p);
  }
  const tagCount = new Map<string, number>();
  for (const p of citedPages) for (const t of new Set(p.tags.map((x) => x.toLowerCase()))) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
  const top = [...tagCount].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
  const out = citedPages.map((p) => p.relPath);
  if (!top) return out;
  const citedTags = new Set(tagCount.keys());
  const byRel = new Map(pages.map((p) => [p.relPath, p]));
  const extra = activeSources(pages, nowMs)
    .filter((s) => !seen.has(s.relPath))
    .map((s) => {
      const tags = new Set((byRel.get(s.relPath)?.tags ?? []).map((x) => x.toLowerCase()));
      return { rel: s.relPath, has: tags.has(top), score: [...tags].filter((t) => citedTags.has(t)).length };
    })
    .filter((x) => x.has);
  // Stable: activeSources is newest first, so a tie keeps recency order.
  extra.sort((a, b) => b.score - a.score);
  return [...out, ...extra.map((x) => x.rel)];
}

export interface HubInputs {
  /** Read in full: the prompt's docs, in this order. */
  read: HarvestedDoc[];
  /** One line each: `title: first sentence`. */
  listed: string[];
  /** The proposal's source docs: the read pages, keyed `wiki:<name>`. */
  sourceDocs: WikiProposalSourceDoc[];
  /** Every input page before the caps. */
  total: number;
}

/** The first sentence of a page body: headings, fences, callouts and list
 *  markers skipped, wikilink and emphasis syntax reduced to their words. */
export function firstSentence(body: string): string {
  for (const raw of maskFencedCode(body).split("\n")) {
    const line = raw.trim();
    // An unclosed fence's opener stays in the mask as text; it is no sentence.
    if (fenceOpener(raw)) continue;
    if (!line || line.startsWith("#") || line.startsWith(">") || line.startsWith("<") || line.startsWith("|") || line === "---") continue;
    const text = line
      .replace(/^[-*+]\s+|^\d+\.\s+/, "")
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
      .replace(/\[\[([^\]]+)\]\]/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/[*_`]+/g, "")
      .trim();
    if (!text) continue;
    const m = text.match(/^(.+?[.!?])(\s|$)/);
    return (m ? m[1]! : text).slice(0, LISTED_LINE_MAX);
  }
  return "";
}

/**
 * Turn the ordered input relPaths into the prompt's docs and listed lines.
 * Each read page becomes a `HarvestedDoc` whose `id` is `<created>/<relPath>`
 * and whose `url` is its `url:` frontmatter; a page that cannot be read is
 * skipped and the next one takes its slot.
 */
export async function hubInputs(opts: {
  wiki: string;
  rels: readonly string[];
  pages: readonly HubInputPage[];
  readText: (relPath: string) => Promise<string | null>;
}): Promise<HubInputs> {
  const byRel = new Map(opts.pages.map((p) => [p.relPath, p]));
  const collection = `wiki:${opts.wiki}`;
  const read: HarvestedDoc[] = [];
  const listed: string[] = [];
  for (const rel of opts.rels) {
    if (read.length >= HUB_READ_MAX && listed.length >= HUB_LIST_MAX) break;
    const page = byRel.get(rel);
    if (!page) continue;
    const text = await opts.readText(rel);
    if (text === null) continue;
    const body = stripFrontmatter(text).trim();
    const title = page.displayTitle ?? page.title;
    if (read.length < HUB_READ_MAX) {
      const id = `${createdDayOf(page) ?? "undated"}/${rel}`;
      read.push({ key: `${collection}/${id}`, collection, id, url: page.url ?? "", title: page.title, text: body });
    } else {
      const first = firstSentence(body);
      listed.push(`- ${title}${first ? `: ${first}` : ""}`);
    }
  }
  return {
    read,
    listed,
    sourceDocs: read.map((d) => ({ collection, docId: d.id.slice(d.id.indexOf("/") + 1), title: d.title, url: d.url })),
    total: opts.rels.length,
  };
}
