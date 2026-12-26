/**
 * `GET /api/slides/video/:source/:id`: one video's slides, for the viewer. In
 * the group and zone of the slides themselves, and as quiet as they are: what
 * is not a kept video is a 404.
 */
import type { Hono } from "hono";
import { fetchKnowledgeApi } from "../../ai/knowledge-api-client.ts";
import { discoverAllBots, resolveSummarizerBot } from "../../bots/config.ts";
import type { Config } from "../../config.ts";
import { frameSourceByName, framesRootDir, isFrameId } from "../../summaries/frames.ts";
import { isAbout, loadSlideVideo, type SlideVideoDeps } from "../../summaries/slide-video.ts";
import { encodeDocIdPath, getSummarySource, isSafeDocId } from "../../summaries/sources.ts";
import { crossWikiHref } from "../../wiki/cross-wiki.ts";
import { sameWikiRoot } from "../../wiki/readonly.ts";
import { getWikiRegistry } from "../../wiki/registry-memo.ts";
import { getWikiIndex } from "../../wiki/store.ts";
import type { SlideVideoAnswer } from "../views/components/slide-video-answer.ts";
import { watchUrl } from "./slide-search-routes.ts";

/** `opts` is for tests, which MUST pass a `framesRoot`, as for the frames route. */
export function registerSlideVideoRoute(
  app: Hono,
  config: Config,
  shared: Pick<SlideVideoDeps, "slideIndex" | "slideVideos">,
  opts: Partial<SlideVideoDeps> = {},
): void {
  const deps: SlideVideoDeps = {
    framesRoot: framesRootDir(),
    document: async (source, docId, timeoutMs) => {
      const collection = getSummarySource(source.name)?.collection;
      if (!collection || !isSafeDocId(docId)) return {};
      return fetchKnowledgeApi(config.knowledgeApiUrl, `/api/document/${encodeURIComponent(collection)}/${encodeDocIdPath(docId)}`, { timeoutMs });
    },
    pageOf: summarizerPage,
    ...shared,
    ...opts,
  };

  app.get("/api/slides/video/:source/:id", async (c) => {
    const { source: name, id } = c.req.param();
    const source = frameSourceByName(name);
    const video = source && isFrameId(source, id) ? await loadSlideVideo(source, id, deps) : null;
    if (!source || !video) return c.notFound();
    const { url, title, slides, ...facts } = video;
    return c.json({
      ...facts,
      title: title ?? `Video from ${getSummarySource(name)?.label ?? name}`,
      slides: slides.map((slide) => ({ ...slide, url: watchUrl({ source: source.name, id }, url, slide.second) })),
    } satisfies SlideVideoAnswer);
  });
}

/** The page about the video in the summarizer bot's wiki, where saved videos get one. */
async function summarizerPage(key: string): Promise<string | null> {
  const root = resolveSummarizerBot(discoverAllBots())?.wikiDir;
  const wiki = root && getWikiRegistry().find((entry) => sameWikiRoot(entry.root, root));
  if (!wiki) return null;
  const page = (await getWikiIndex({ root }))?.pages.find(({ url }) => isAbout(url, key));
  return page ? crossWikiHref(wiki.name, page.relPath) : null;
}
