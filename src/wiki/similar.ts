/**
 * "Similar articles" for a wiki page — the semantic-cousins layer behind the
 * reader's Connections panel. Given a page, we build a short search query from
 * its title + tags + first body paragraph, run it against the wiki's backing
 * Huginn collections, and resolve the hits back onto pages in the SAME wiki
 * (reusing `citation-links.ts`'s `matchCitationToPage`). The current page and
 * any hit that doesn't resolve to a wiki page are dropped.
 *
 * All logic here is pure/DOM-free so the query construction and hit resolution
 * are unit-testable without a Huginn call; the route (`wiki-routes.ts`) supplies
 * the actual `fetchKnowledgeApi` search.
 */

import { plainFactcheckText } from "../summaries/factcheck-callout.ts";
import { matchCitationToPage } from "./citation-links.ts";
import { readWikiPage, type WikiIndex, type WikiPageMeta } from "./store.ts";
import { COMPONENT_TAG_SOURCE } from "../format/markdown-ast.ts";
import type { WikiRegistryEntry } from "./registry.ts";
import { getLog } from "../logging.ts";

const log = getLog("wiki", "similar");

/** Whitelisted component tags (open/close/self-closing), derived from the shared
 *  markdown-AST source of truth. Native `.mdx` bodies carry these — stripping them
 *  keeps JSX-ish tokens (`<Callout tone="info">`, `</ComparisonTable>`) out of the
 *  semantic-search query, which should embed the prose, not the markup. */
const COMPONENT_TAG_RE = new RegExp(COMPONENT_TAG_SOURCE, "g");

/** Remove whitelisted component tags, leaving their inner prose in place. */
export function stripComponentTags(text: string): string {
  return text.replace(COMPONENT_TAG_RE, "");
}

/** Injectable Huginn searcher: `(baseUrl, path) → { results }`. The real impl is
 *  `fetchKnowledgeApi`; tests override it. The `(baseUrl, path)` shape carries
 *  neither an abort signal nor an options bag, so callers that need a timeout
 *  must wrap the returned promise (e.g. `Promise.race`), never rely on it here. */
export type SimilarSearchFn = (
  baseUrl: string,
  path: string,
) => Promise<{ results?: SimilarSearchHit[] }>;

/** The minimal shape of a Huginn `/api/search` hit this module reads. */
export interface SimilarSearchHit {
  collection?: string;
  id?: string;
  title?: string;
  relevance?: number;
  matchedChunks?: unknown[];
}

/** One resolved similar page, as returned to the reader client. */
export interface SimilarPage {
  name: string;
  title: string;
  /** The store's collision-scoped disambiguated title, where it set one — the
   *  rail is a LIST surface, so it renders through `displayTitleOf` like every
   *  other one. Absent on a page whose stem is unique (the common case). */
  displayTitle?: string;
  relPath: string;
  type: string;
  snippet?: string;
  relevance: number;
}

/**
 * Extract the first real body paragraph from a markdown page: skip the
 * frontmatter fence and any leading heading lines, then take the first
 * non-empty, non-heading block. Whitespace is collapsed and the result capped
 * (default 500 chars) so the search query stays bounded. Returns "" when the
 * page is heading-only or empty.
 */
export function firstBodyParagraph(md: string, cap = 500): string {
  let text = md;
  if (text.startsWith("---")) {
    const end = text.indexOf("\n---", 3);
    if (end !== -1) {
      const afterFence = text.indexOf("\n", end + 1);
      text = afterFence === -1 ? "" : text.slice(afterFence + 1);
    }
  }
  for (const block of text.split(/\n\s*\n/)) {
    let trimmed = block.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("```")) continue; // fenced code block — not prose
    // Drop leading heading lines but keep any prose that follows in the same
    // block (tightly-formatted pages put `# Heading\nintro` in one block).
    trimmed = trimmed
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"))
      .join("\n")
      .trim();
    if (!trimmed) continue; // heading-only block
    return trimmed.replace(/\s+/g, " ").slice(0, cap);
  }
  return "";
}

/**
 * Build the semantic-search query for a page. Title + tags always; the first
 * body paragraph is appended when a body is given — the markdown page body for
 * md pages, the sniffed `<meta name="description">` for explainers (empty when
 * an explainer has none, leaving its query title + tags only).
 */
export function buildSimilarQuery(meta: WikiPageMeta, body: string): string {
  const parts: string[] = [meta.title];
  if (meta.tags.length) parts.push(meta.tags.join(" "));
  // Strip component tags BEFORE paragraph extraction so a component-wrapped first
  // paragraph (`<Callout>…</Callout>`) contributes its prose, not its markup.
  const para = body ? firstBodyParagraph(stripComponentTags(body)) : "";
  if (para) parts.push(para);
  return parts.join(" — ").trim();
}

/**
 * Build the Huginn `/api/search` path with ONE repeated `collection` param per
 * collection (Huginn rejects a comma-joined list) and the HTTP `limit` param
 * (not the internal `max_number_of_documents`). Mirrors `buildSearchPath` in
 * `research-knowledge.ts`.
 */
export function buildSimilarSearchPath(
  query: string,
  collections: string[],
  limit: number,
): string {
  const params = new URLSearchParams({ q: query });
  if (limit > 0) params.set("limit", String(limit));
  for (const c of collections) params.append("collection", c);
  return `/api/search?${params}`;
}

/** Pull a short snippet from a hit's first matched chunk, if any. */
function hitSnippet(hit: SimilarSearchHit, cap = 240): string | undefined {
  const chunk = Array.isArray(hit.matchedChunks) ? hit.matchedChunks[0] : undefined;
  if (chunk && typeof chunk === "object" && "content" in chunk) {
    const content = (chunk as { content: unknown }).content;
    if (typeof content === "string") {
      const text = plainFactcheckText(content).replace(/\s+/g, " ").trim();
      if (text) return text.slice(0, cap);
    }
  }
  return undefined;
}

/** Resolve a single hit to a page in this wiki, or `undefined`. The matcher runs
 *  the relPath lookup itself (Huginn doc `id` IS the wiki-relative path) before
 *  falling back to the name/title candidates, and hands back the page it matched
 *  — so a same-stem hit is no longer re-resolved through the first-wins stem. */
function resolveHitMeta(index: WikiIndex, hit: SimilarSearchHit): WikiPageMeta | undefined {
  return (
    matchCitationToPage({ docId: hit.id, title: hit.title }, index.resolve, index.resolveRelPath) ??
    undefined
  );
}

/**
 * Resolve raw Huginn hits to wiki pages, drop the current page, drop hits that
 * don't resolve to a page, dedupe by relPath, and return the top `limit` ordered
 * by relevance (descending).
 *
 * **Self is relPath, and only relPath.** The name half of that test used to run
 * too, which on a wiki with same-stem pages threw away exactly the cousins worth
 * showing: every one of mimir's `projects/*​/architecture.md` siblings, and every
 * other project's `MEMORY.md` on the memory wiki, read as "self".
 */
export function resolveSimilarHits(
  hits: SimilarSearchHit[],
  index: WikiIndex,
  current: WikiPageMeta | null,
  limit = 5,
): SimilarPage[] {
  const out: SimilarPage[] = [];
  const seen = new Set<string>();
  const sorted = [...hits].sort((a, b) => (b.relevance ?? 0) - (a.relevance ?? 0));
  for (const hit of sorted) {
    const meta = resolveHitMeta(index, hit);
    if (!meta) continue; // unresolved external — drop
    if (meta.relPath === current?.relPath) continue; // self
    if (meta.culled) continue; // retired — a reader is not sent to it
    if (seen.has(meta.relPath)) continue;
    seen.add(meta.relPath);
    out.push({
      name: meta.name,
      title: meta.title,
      displayTitle: meta.displayTitle,
      relPath: meta.relPath,
      type: meta.type,
      snippet: hitSnippet(hit),
      relevance: hit.relevance ?? 0,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * The Similar-articles flow shared by `/api/wiki/similar` and the Select-to-
 * Explain route: build the page's semantic query, search the wiki's backing
 * collections (limit 8), and resolve the top 5 hits back onto pages in the SAME
 * wiki. Best-effort by contract — a search failure (Huginn down) resolves to
 * `[]` and logs a warn; it **never rejects**, so callers can hand the returned
 * promise straight to `Promise.race` for a timeout bound without risking an
 * unhandled rejection when the real fetch rejects after the race already settled.
 * Explainers query on their sniffed head description; markdown pages on their body.
 */
export async function fetchSimilarPages(
  entry: WikiRegistryEntry,
  index: WikiIndex,
  meta: WikiPageMeta,
  config: { knowledgeApiUrl: string },
  search: SimilarSearchFn,
): Promise<SimilarPage[]> {
  try {
    const collections = entry.collections ?? [];
    const body =
      meta.type === "explainer"
        ? (meta.description ?? "")
        : (await readWikiPage(index, meta)) ?? "";
    const query = buildSimilarQuery(meta, body);
    const searchPath = buildSimilarSearchPath(query, collections, 8);
    const resp = await search(config.knowledgeApiUrl, searchPath);
    const hits = Array.isArray(resp?.results) ? resp.results : [];
    return resolveSimilarHits(hits, index, meta, 5);
  } catch (err) {
    log.warn("Wiki similar: search failed for wiki={wiki} page={page}: {error}", {
      wiki: entry.name,
      page: meta.name,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}
