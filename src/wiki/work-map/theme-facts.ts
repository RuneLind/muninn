/**
 * What each source of a theme found, and the slides kept of its video, for the
 * theme page. Reads the wiki's files, the kept slides and, for a page without a
 * verdict, its saved summary from huginn. No model, no write.
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { fetchKnowledgeApi, KnowledgeApiError } from "../../ai/knowledge-api-client.ts";
import { listSourcePagesAdded } from "../../db/wiki-proposals.ts";
import { getLog } from "../../logging.ts";
import { loggedError } from "../../observability/logged-error.ts";
import { keptSlides, type PageSlides, type SavedDocument } from "../../summaries/slide-video.ts";
import { loadSlideText } from "../../summaries/slide-text.ts";
import { encodeDocIdPath, isSafeDocId } from "../../summaries/sources.ts";
import { splitClosingTakeaway } from "../../summaries/takeaway-check.ts";
import { bestSlide } from "../../today/best-slide.ts";
import { inTime } from "../../today/facts.ts";
import { readPage, savedVideo } from "../../today/saves.ts";
import type { WikiRegistryEntry } from "../registry.ts";
import type { WikiPageMeta } from "../store.ts";
import { findingWithout, verdictOf, type Finding, type FindingFrom } from "./theme-finding.ts";

const log = getLog("wiki", "theme-facts");

/** For all the saved summaries of one answer together. */
const WAIT_MS = 1_500;
const AT_ONCE = 6;

export interface SourceFact {
  relPath: string;
  /** Null when the page cannot be read or has no words. */
  found: string | null;
  from: FindingFrom | null;
  /** Only for a viewer who may see slides, and only of a video that has some. */
  slides?: PageSlides & { best: number };
}

export interface SavedDoc {
  collection: string;
  docId: string;
}

export interface SourceFactsDeps {
  /** The saved document each source page of a bot's wiki was written from, by the page's path. */
  savedDocs: (bot: string) => Promise<ReadonlyMap<string, SavedDoc>>;
  document: (doc: SavedDoc, timeoutMs: number) => Promise<SavedDocument>;
  waitMs?: number;
}

export function sourceFactsDeps(knowledgeApiUrl: string): SourceFactsDeps {
  return {
    savedDocs: async (bot) => {
      const pages = await listSourcePagesAdded(bot, 0, Date.now());
      // The newest row of a page comes first, and wins.
      return new Map(pages.reverse().flatMap(({ targetPath, doc }) => (doc?.collection && isSafeDocId(doc.docId ?? "") ? [[targetPath, doc] as const] : [])));
    },
    document: ({ collection, docId }, timeoutMs) => fetchKnowledgeApi(knowledgeApiUrl, `/api/document/${encodeURIComponent(collection)}/${encodeDocIdPath(docId)}`, { timeoutMs }),
  };
}

type Page = Pick<WikiPageMeta, "relPath" | "url">;

/**
 * Returns the function that answers for these pages of a wiki. `framesRoot` is
 * null for a viewer who may not see slides. What a page found is kept in memory
 * until its file changes, but never an opening that only stands in for a saved
 * summary that did not come.
 */
export function createSourceFacts(deps: SourceFactsDeps) {
  const known = new Map<string, { mtimeMs: number; finding: Finding | null }>();

  return async (wiki: Pick<WikiRegistryEntry, "name" | "root" | "source">, pages: readonly Page[], framesRoot: string | null): Promise<SourceFact[]> => {
    const waiting: { path: string; mtimeMs: number; text: string; relPath: string }[] = [];
    const findings = new Map<string, Finding | null>();
    const read = async ({ relPath }: Page) => {
      const path = join(wiki.root, relPath);
      const mtimeMs = (await stat(path).catch(() => null))?.mtimeMs;
      const kept = known.get(path);
      if (mtimeMs !== undefined && kept?.mtimeMs === mtimeMs) return void findings.set(relPath, kept.finding);
      const text = mtimeMs === undefined ? null : await readPage(path).catch(() => null);
      if (mtimeMs === undefined || text === null) return;
      const verdict = verdictOf(text);
      findings.set(relPath, verdict ?? findingWithout(text, null));
      if (verdict) known.set(path, { mtimeMs, finding: verdict });
      else waiting.push({ path, mtimeMs, text, relPath });
    };

    const askSaved = async () => {
      if (waiting.length === 0) return;
      const until = performance.now() + (deps.waitMs ?? WAIT_MS);
      const left = () => Math.max(1, until - performance.now());
      // Only a bot's own wiki has pages written from saved documents.
      const docs = wiki.source === "bot" ? await inTime(deps.savedDocs(wiki.name), left()) : new Map<string, SavedDoc>();
      const queue = waiting.values();
      let missed = 0;
      let over = false;
      let why: unknown;
      const work = async () => {
        for (const { path, mtimeMs, text, relPath } of queue) {
          const doc = docs.get(relPath);
          try {
            if (doc && over) {
              missed++;
              continue;
            }
            const saved = doc ? await inTime(deps.document(doc, left()), left()).catch(goneIsEmpty) : null;
            const takeaway = typeof saved?.text === "string" ? (splitClosingTakeaway(saved.text)?.takeaway ?? null) : null;
            const finding = findingWithout(text, takeaway);
            findings.set(relPath, finding);
            known.set(path, { mtimeMs, finding });
          } catch (err) {
            missed++;
            why ??= err;
            // One late answer means that the time for all of them is gone.
            over ||= (err as { code?: unknown }).code === "late";
          }
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, work));
      if (missed > 0) log.warn("{count} saved summaries of {wiki} did not come, so the pages' openings stand in: {error}", { count: missed, wiki: wiki.name, error: loggedError(why) });
    };

    const [slides] = await Promise.all([
      Promise.all(pages.map((page) => (framesRoot === null ? null : slidesOf(page.url, framesRoot)))),
      Promise.all(pages.map(read))
        .then(askSaved)
        .catch((err) => log.warn("The saved summaries of {wiki} could not be looked up: {error}", { wiki: wiki.name, error: loggedError(err) })),
    ]);
    return pages.map(({ relPath }, i) => {
      const finding = findings.get(relPath);
      return { relPath, found: finding?.text ?? null, from: finding?.from ?? null, ...(slides[i] ? { slides: slides[i] } : {}) };
    });
  };
}

/** A document that huginn does not have is an answer; any other error is not. */
function goneIsEmpty(err: unknown): SavedDocument {
  if (err instanceof KnowledgeApiError && err.upstreamStatus === 404) return {};
  throw err;
}

/** Every kept slide of the page's video. Without text on any, the first stands for the best. */
async function slidesOf(url: string | undefined, root: string): Promise<SourceFact["slides"] | null> {
  const video = savedVideo(url ?? "");
  if (!video) return null;
  const seconds = await keptSlides(video.source, video.id, root);
  if (seconds.length === 0) return null;
  return { src: video.source.name, id: video.id, seconds, best: bestSlide(await loadSlideText(video.source, video.id, root)) ?? seconds[0]! };
}
