/**
 * `GET /api/slides/search`: which slides hold the words. Beside the frames
 * route on purpose, in the same group and the same zone: whoever may see the
 * pictures may search them.
 */
import type { Hono } from "hono";
import { discoverAllBots, resolveSummarizerBot } from "../../bots/config.ts";
import type { Config } from "../../config.ts";
import { FRAME_SOURCES, framesRootDir } from "../../summaries/frames.ts";
import { createSlideIndex } from "../../summaries/slide-index.ts";
import { MAX_CARDS, searchSlides, type IndexedVideo } from "../../summaries/slide-search.ts";
import { createSlideVideos, slideVideosDeps, type SlideVideos, type SlideVideosDeps } from "../../summaries/slide-videos.ts";
import { getSummarySource } from "../../summaries/sources.ts";
import { SLIDE_KINDS } from "../../today/best-slide.ts";
import { videoOf, watchUrl } from "../../today/saves.ts";
import type { SlideCard, SlideSearchAnswer } from "../views/components/slide-search-answer.ts";

const CARDS = 48;

export interface SlideSearchRouteOptions {
  /** A TEST MUST pass one, as for the frames route. */
  framesRoot?: string;
  videos?: SlideVideosDeps;
}

const keyOf = ({ source, id }: IndexedVideo) => `${source}/${id}`;

/**
 * Returns the index and the titles for the other route that reads them: there is
 * one of each. huginn counts as asked for the index's videos too, and nothing
 * waits for those: the wiki is read only for what huginn was asked for, and huginn
 * is asked at most every ten minutes, or every minute after an answer that lacks
 * something.
 */
export function registerSlideSearchRoutes(app: Hono, config: Config, opts: SlideSearchRouteOptions = {}) {
  const slideIndex = createSlideIndex(opts.framesRoot ?? framesRootDir());
  const slideVideos = createSlideVideos(opts.videos ?? slideVideosDeps(config.knowledgeApiUrl, () => resolveSummarizerBot(discoverAllBots())));

  app.get("/api/slides/search", async (c) => {
    const asked = performance.now();
    const index = await slideIndex();
    const n = Number.parseInt(c.req.query("n") ?? "", 10);
    const category = c.req.query("cat") ?? "";
    // The counts alone need no titles.
    const known: SlideVideos = n === 0 && !category ? new Map() : await slideVideos(index.videos.map(keyOf), asked);
    const started = performance.now();
    const { hits, ...found } = searchSlides(
      index,
      {
        q: c.req.query("q") ?? "",
        kind: SLIDE_KINDS.find((kind) => kind === c.req.query("kind")) ?? "",
        category,
        n: Number.isNaN(n) ? CARDS : Math.min(Math.max(n, 0), MAX_CARDS),
      },
      (video) => known.get(keyOf(video)),
    );
    const cards = hits.map(({ video, second, line, marks, more }): SlideCard => {
      const facts = known.get(keyOf(video));
      const ofId = videoOf(FRAME_SOURCES.find(({ name }) => name === video.source)!, video.id);
      return {
        src: video.source,
        id: video.id,
        second,
        title: facts?.title ?? `Video from ${getSummarySource(video.source)?.label ?? video.source}`,
        author: facts?.author ?? null,
        date: facts?.date ?? null,
        url: watchUrl({ ...ofId, ...(facts && { url: facts.url }) }, second),
        line,
        marks,
        more,
      };
    });
    return c.json({
      ...found,
      ofSlides: index.slides.length,
      ofVideos: index.videos.length,
      ms: Math.round((performance.now() - started) * 10) / 10,
      hits: cards,
    } satisfies SlideSearchAnswer);
  });
  return { slideIndex, slideVideos: (keys: Iterable<string>) => slideVideos(keys, undefined, slideIndex().then(({ videos }) => videos.map(keyOf))) };
}
