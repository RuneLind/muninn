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
import { mapPool } from "../../utils/map-pool.ts";
import type { WikiRegistryEntry } from "../registry.ts";
import type { WikiPageMeta } from "../store.ts";
import { findingWithout, verdictOf, type Finding, type FindingFrom } from "./theme-finding.ts";

const log = getLog("wiki", "theme-facts");

/** For all the saved summaries of one answer together. */
const WAIT_MS = 1_500;
const AT_ONCE = 6;
const TAKEAWAY_KEPT_MS = 10 * 60_000;
const PAUSE_MS = 30_000;
/** The part of the wait that must have been left for the documents before silence says anything: a second of the second and a half. */
const ENOUGH = 2 / 3;

export interface SourceFact {
  relPath: string;
  /** Null when the page cannot be read or has no words. */
  found: string | null;
  from: FindingFrom | null;
  /** Only for a viewer who may see slides, and only of a video that has some. */
  slides?: PageSlides & { best: number };
}

export interface SourceFacts {
  sources: SourceFact[];
  /** How many openings stand in for a saved summary that did not come. A page without a saved summary is not one. */
  standIns: number;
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
  now?: () => number;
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
 * null for a viewer who may not see slides.
 *
 * Kept in memory for the page as it is now: a verdict, and for ten minutes a
 * takeaway. An opening is never kept. When huginn had a second and answered for
 * no document at all, it is not asked again for 30 seconds, and what is known
 * answers. An error is an answer, unless it says that the time is out.
 */
export function createSourceFacts(deps: SourceFactsDeps) {
  const now = deps.now ?? Date.now;
  const known = new Map<string, { mtimeMs: number; until: number; finding: Finding }>();
  /** The last lookup of each wiki's saved documents: while huginn is left alone, it tells which pages miss theirs. */
  const lookedUp = new Map<string, ReadonlyMap<string, SavedDoc>>();
  let pausedUntil = -Infinity;

  return async (wiki: Pick<WikiRegistryEntry, "name" | "root" | "source">, pages: readonly Page[], framesRoot: string | null): Promise<SourceFacts> => {
    const waiting: { path: string; mtimeMs: number; text: string; relPath: string }[] = [];
    const findings = new Map<string, Finding | null>();
    const read = async ({ relPath }: Page) => {
      const path = join(wiki.root, relPath);
      const mtimeMs = (await stat(path).catch(() => null))?.mtimeMs;
      const kept = known.get(path);
      if (kept && kept.mtimeMs === mtimeMs && now() < kept.until) return void findings.set(relPath, kept.finding);
      const text = mtimeMs === undefined ? null : await readPage(path).catch(() => null);
      if (mtimeMs === undefined || text === null) return;
      const verdict = verdictOf(text);
      findings.set(relPath, verdict ?? findingWithout(text, null));
      if (verdict) known.set(path, { mtimeMs, until: Infinity, finding: verdict });
      else waiting.push({ path, mtimeMs, text, relPath });
    };

    const paused = () => now() < pausedUntil;
    let missed = 0;
    const askSaved = async () => {
      // Only a bot's own wiki has pages written from saved documents.
      if (waiting.length === 0 || wiki.source !== "bot") return;
      const waitMs = deps.waitMs ?? WAIT_MS;
      const until = performance.now() + waitMs;
      const left = () => Math.max(1, until - performance.now());
      const docs = (paused() && lookedUp.get(wiki.name)) || (await inTime(deps.savedDocs(wiki.name), left()));
      lookedUp.set(wiki.name, docs);
      const enough = left() >= waitMs * ENOUGH;
      let answered = false;
      let timeOut = false;
      let why: unknown;
      await mapPool(waiting, AT_ONCE, async ({ path, mtimeMs, text, relPath }) => {
        const doc = docs.get(relPath);
        if (!doc) return;
        if (paused() || timeOut) return void missed++;
        try {
          const saved = await inTime(deps.document(doc, left()), left());
          answered = true;
          const takeaway = typeof saved?.text === "string" ? splitClosingTakeaway(saved.text)?.takeaway : null;
          const finding = takeaway ? findingWithout(text, takeaway) : null;
          if (finding?.from !== "takeaway") return;
          findings.set(relPath, finding);
          known.set(path, { mtimeMs, until: now() + TAKEAWAY_KEPT_MS, finding });
        } catch (err) {
          // One late answer means that the time for all of them is gone.
          if ((err as { code?: unknown }).code === "late") timeOut = true;
          else answered = true;
          if (isGone(err)) return;
          missed++;
          why ??= err;
        }
      });
      if (why === undefined) return;
      if (enough && !answered && !paused()) {
        pausedUntil = now() + PAUSE_MS;
        log.warn("None of the {count} saved summaries of {wiki} came in time, so huginn is not asked again for 30 seconds and the pages' openings stand in", { count: missed, wiki: wiki.name });
      } else log.warn("{count} saved summaries of {wiki} did not come, so the pages' openings stand in: {error}", { count: missed, wiki: wiki.name, error: loggedError(why) });
    };

    const [slides] = await Promise.all([
      Promise.all(pages.map((page) => (framesRoot === null ? null : slidesOf(page.url, framesRoot)))),
      Promise.all(pages.map(read))
        .then(askSaved)
        .catch((err) => log.warn("The saved summaries of {wiki} could not be looked up: {error}", { wiki: wiki.name, error: loggedError(err) })),
    ]);
    const sources = pages.map(({ relPath }, i) => {
      const finding = findings.get(relPath);
      return { relPath, found: finding?.text ?? null, from: finding?.from ?? null, ...(slides[i] ? { slides: slides[i] } : {}) };
    });
    return { sources, standIns: missed };
  };
}

/** huginn does not have the document. Its other 404 is for a collection that is not loaded. */
const isGone = (err: unknown): boolean =>
  err instanceof KnowledgeApiError && err.upstreamStatus === 404 && err.upstreamDetail?.startsWith("Document ") === true;

/** Every kept slide of the page's video. Without text on any, the first stands for the best. */
async function slidesOf(url: string | undefined, root: string): Promise<SourceFact["slides"] | null> {
  const video = savedVideo(url ?? "");
  if (!video) return null;
  const seconds = await keptSlides(video.source, video.id, root);
  if (seconds.length === 0) return null;
  return { src: video.source.name, id: video.id, seconds, best: bestSlide(await loadSlideText(video.source, video.id, root)) ?? seconds[0]! };
}
