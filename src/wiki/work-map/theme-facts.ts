/**
 * What each source of a theme found, the slides kept of its video, and the slide
 * beside each turn of its story, for the theme page. Reads the wiki's files, the
 * kept slides and, for a page without a verdict, its saved summary from huginn.
 * No model, no write.
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { fetchKnowledgeApi, KnowledgeApiError } from "../../ai/knowledge-api-client.ts";
import { listSourcePagesAdded } from "../../db/wiki-proposals.ts";
import { getLog } from "../../logging.ts";
import { loggedError } from "../../observability/logged-error.ts";
import { keptSlides, type PageSlides, type SavedDocument } from "../../summaries/slide-video.ts";
import { LEADS_ON } from "../../summaries/slide-name.ts";
import { loadSlideNotes } from "../../summaries/slide-notes.ts";
import { loadSlideText } from "../../summaries/slide-text.ts";
import { tokensOf } from "../../summaries/slide-words.ts";
import { encodeDocIdPath, isSafeDocId } from "../../summaries/sources.ts";
import { splitClosingTakeaway } from "../../summaries/takeaway-check.ts";
import { bestSlide } from "../../today/best-slide.ts";
import { inTime } from "../../today/facts.ts";
import { readPage, savedVideo } from "../../today/saves.ts";
import { mapPool } from "../../utils/map-pool.ts";
import type { WikiRegistryEntry } from "../registry.ts";
import { normalizeRelPath } from "../rel-path.ts";
import type { WikiPageMeta } from "../store.ts";
import { findingWithout, verdictOf, type Finding, type FindingFrom } from "./theme-finding.ts";
import type { StoryTurn } from "./theme-story-schema.ts";

const log = getLog("wiki", "theme-facts");

/** For all the saved summaries of one answer together. */
const WAIT_MS = 1_500;
const AT_ONCE = 6;
const TAKEAWAY_KEPT_MS = 10 * 60_000;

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
 * takeaway. An opening is never kept.
 */
export function createSourceFacts(deps: SourceFactsDeps) {
  const now = deps.now ?? Date.now;
  const known = new Map<string, { mtimeMs: number; until: number; finding: Finding }>();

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

    let missed = 0;
    const askSaved = async () => {
      // Only a bot's own wiki has pages written from saved documents.
      if (waiting.length === 0 || wiki.source !== "bot") return;
      const until = performance.now() + (deps.waitMs ?? WAIT_MS);
      const left = () => until - performance.now();
      const docs = await inTime(deps.savedDocs(wiki.name), left());
      let timeOut = false;
      let why: unknown;
      await mapPool(waiting, AT_ONCE, async ({ path, mtimeMs, text, relPath }) => {
        const doc = docs.get(relPath);
        if (!doc) return;
        const ms = left();
        if (timeOut || ms <= 0) return void missed++;
        try {
          const saved = await inTime(deps.document(doc, ms), ms);
          const takeaway = typeof saved?.text === "string" ? splitClosingTakeaway(saved.text)?.takeaway : null;
          const finding = takeaway ? findingWithout(text, takeaway) : null;
          if (finding?.from !== "takeaway") return;
          findings.set(relPath, finding);
          known.set(path, { mtimeMs, until: now() + TAKEAWAY_KEPT_MS, finding });
        } catch (err) {
          // One late answer means that the time for all of them is gone. A timer can end a moment before the clock says so.
          if ((err as { code?: unknown }).code === "late") timeOut = true;
          if (isGone(err)) return;
          missed++;
          why ??= err;
        }
      });
      if (missed) log.warn("{count} saved summaries of {wiki} did not come, so the pages' openings stand in: {error}", { count: missed, wiki: wiki.name, error: why === undefined ? "no time was left" : loggedError(why) });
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

/** The slide beside a turn, by the turn's id, with the source it is from. A turn without one is left out. */
export type TurnSlides = Record<string, NonNullable<SourceFact["slides"]> & { relPath: string }>;

interface Candidate {
  relPath: string;
  slides: NonNullable<SourceFact["slides"]>;
  second: number;
  words: ReadonlySet<string>;
  isBest: boolean;
}

/** What a text is about: its words without «the», «of» and the like, and without single letters. */
const wordsIn = (...texts: string[]) => new Set(texts.flatMap((text) => tokensOf(text).flatMap(({ word }) => (word.length > 1 && !LEADS_ON.has(word) ? [word] : []))));

/** A slide with fewer words than this counts as having them: one word alone on a slide is not all of what it shows. */
const WORDS_MIN = 20;

/**
 * How much of what each slide says is said by the turn too. A word counts for
 * more the fewer of the slides have it, and for nothing when all do. By the root
 * of the slide's words, or a full page of small text would win over the chart.
 */
function shares(slides: readonly Candidate[], said: ReadonlySet<string>): number[] {
  const rare = new Map([...said].map((word) => [word, Math.log(slides.length / slides.filter(({ words }) => words.has(word)).length)]));
  return slides.map(({ words }) => [...said].reduce((sum, word) => sum + (words.has(word) ? rare.get(word)! : 0), 0) / Math.sqrt(Math.max(WORDS_MIN, words.size)));
}

/**
 * For each turn, the kept slide of its sources whose words (the text on it, and
 * what was said of it at the capture) share most with the turn's. With no word
 * in common it is the first source's best slide. A turn takes the next one when
 * the turn before it shows the same.
 */
export async function turnSlides(turns: readonly Pick<StoryTurn, "id" | "head" | "text" | "sources">[], pages: readonly Page[], root: string): Promise<TurnSlides> {
  const byPath = new Map(pages.map((page) => [normalizeRelPath(page.relPath), page]));
  const known = new Map<Page, Promise<Candidate[]>>();
  const slidesOfSource = (source: string): Promise<Candidate[]> | Candidate[] => {
    const page = byPath.get(normalizeRelPath(source));
    if (!page) return [];
    if (!known.has(page)) known.set(page, candidatesOf(page, root));
    return known.get(page)!;
  };
  const picked: TurnSlides = {};
  let before = "";
  for (const { id, head, text, sources } of turns) {
    const slides = (await Promise.all(sources.map(slidesOfSource))).flat();
    const share = shares(slides, wordsIn(head, text));
    const ranked = slides
      .map((slide, i) => ({ slide, share: share[i]!, key: `${slide.slides.src}/${slide.slides.id}/${slide.second}` }))
      .sort((a, b) => b.share - a.share || Number(b.slide.isBest) - Number(a.slide.isBest));
    const pick = ranked.find(({ key }) => key !== before) ?? ranked[0];
    before = pick?.key ?? "";
    if (pick) picked[id] = { ...pick.slide.slides, best: pick.slide.second, relPath: pick.slide.relPath };
  }
  return picked;
}

async function candidatesOf({ relPath, url }: Page, root: string): Promise<Candidate[]> {
  const video = savedVideo(url ?? "");
  const slides = await slidesOf(url, root);
  if (!video || !slides) return [];
  const [lines, notes] = await Promise.all([loadSlideText(video.source, video.id, root), loadSlideNotes(video.source, video.id, root)]);
  return slides.seconds.map((second) => {
    const on = lines.get(second) ?? [];
    return {
      relPath,
      slides,
      second,
      words: wordsIn(...on.map(([text]) => text), notes.get(second)?.about ?? ""),
      isBest: second === slides.best, // as the Sources list has it
    };
  });
}
