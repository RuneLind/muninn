/**
 * `GET /api/slides/search`: which slides hold the words. Beside the frames
 * route on purpose, in the same group and the same zone: whoever may see the
 * pictures may search them.
 */
import type { Hono } from "hono";
import { discoverAllBots, resolveSummarizerBot } from "../../bots/config.ts";
import type { Config } from "../../config.ts";
import { framesRootDir } from "../../summaries/frames.ts";
import { createSlideIndex } from "../../summaries/slide-index.ts";
import { MAX_CARDS, MAX_QUESTION, searchSlides, type IndexedVideo } from "../../summaries/slide-search.ts";
import { createSlideVideos, slideVideosDeps, type SlideVideosDeps } from "../../summaries/slide-videos.ts";
import { getSummarySource } from "../../summaries/sources.ts";
import type { SlideKind } from "../../today/best-slide.ts";
import type { SlideCard, SlideSearchAnswer } from "../views/components/slide-search-answer.ts";

const KINDS: readonly SlideKind[] = ["numbers", "text", "little", "code", "screen"];
const CARDS = 48;

export interface SlideSearchRouteOptions {
  /** A TEST MUST pass one, as for the frames route. */
  framesRoot?: string;
  videos?: SlideVideosDeps;
}

const keyOf = ({ source, id }: IndexedVideo) => `${source}/${id}`;

/** Returns the index and the titles for the other route that reads them: there is one of each. */
export function registerSlideSearchRoutes(app: Hono, config: Config, opts: SlideSearchRouteOptions = {}) {
  const slideIndex = createSlideIndex(opts.framesRoot ?? framesRootDir());
  const slideVideos = createSlideVideos(opts.videos ?? slideVideosDeps(config.knowledgeApiUrl, () => resolveSummarizerBot(discoverAllBots())));

  app.get("/api/slides/search", async (c) => {
    const index = await slideIndex();
    const known = await slideVideos(index.videos.map(keyOf));
    const n = Number.parseInt(c.req.query("n") ?? "", 10);
    const started = performance.now();
    const { hits, ...found } = searchSlides(
      index,
      {
        q: (c.req.query("q") ?? "").slice(0, MAX_QUESTION),
        kind: KINDS.find((kind) => kind === c.req.query("kind")) ?? "",
        category: c.req.query("cat") ?? "",
        n: Number.isNaN(n) ? CARDS : Math.min(Math.max(n, 1), MAX_CARDS),
      },
      (video) => known.get(keyOf(video)),
    );
    const cards = hits.map(({ video, second, line, marks, more }): SlideCard => {
      const facts = known.get(keyOf(video));
      return {
        src: video.source,
        id: video.id,
        second,
        title: facts?.title ?? `Video from ${getSummarySource(video.source)?.label ?? video.source}`,
        author: facts?.author ?? null,
        date: facts?.date ?? null,
        url: watchUrl(video, facts?.url, second),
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
  return { slideIndex, slideVideos };
}

export function watchUrl({ source, id }: Pick<IndexedVideo, "source" | "id">, url: string | undefined, second: number): string {
  return source === "vimeo" ? `${url ?? `https://vimeo.com/${id}`}#t=${second}s` : `https://www.youtube.com/watch?v=${id}&t=${second}s`;
}
