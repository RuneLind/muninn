/**
 * `GET /api/slides/video/:source/:id`: one video's slides, for the viewer. In
 * the group and zone of the slides themselves, and as quiet as they are: what
 * is not a kept video is a 404.
 */
import type { Hono } from "hono";
import { fetchKnowledgeApi } from "../../ai/knowledge-api-client.ts";
import { discoverAllBots, findSummarizerBot } from "../../bots/config.ts";
import type { Config } from "../../config.ts";
import { frameSourceByName, framesRootDir, isFrameId } from "../../summaries/frames.ts";
import { loadSlideVideo, pageAbout, type SlideVideoDeps } from "../../summaries/slide-video.ts";
import { encodeDocIdPath, getSummarySource, isSafeDocId } from "../../summaries/sources.ts";
import { videoOf, watchUrl } from "../../today/saves.ts";
import { crossWikiHref } from "../../wiki/cross-wiki.ts";
import { sameWikiRoot } from "../../wiki/readonly.ts";
import { getWikiRegistry } from "../../wiki/registry-memo.ts";
import { getWikiIndex, lastWikiIndex, type WikiIndex } from "../../wiki/store.ts";
import { drawnFrom } from "./find-page-card.ts";
import type { DrawnPage } from "../views/components/wiki-find.ts";
import type { SlideVideoAnswer } from "../views/components/slide-video-answer.ts";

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
      title: title?.trim() || null,
      slides: slides.map((slide) => ({ ...slide, url: watchUrl({ ...videoOf(source, id), ...(url && { url }) }, slide.second) })),
    } satisfies SlideVideoAnswer);
  });
}

/** The page about the video in the summarizer bot's wiki, where saved videos get one. */
async function summarizerPage(key: string): Promise<string | null> {
  const wiki = summarizerWiki(), index = wiki && (await getWikiIndex({ root: wiki.root }));
  const page = index && pageAbout(index, key);
  return page ? crossWikiHref(wiki.name, page.relPath) : null;
}

/** The wiki where saved videos get a page. */
function summarizerWiki() {
  const root = findSummarizerBot(discoverAllBots()).bot?.wikiDir;
  return root ? getWikiRegistry().find((entry) => sameWikiRoot(entry.root, root)) : undefined;
}

/** The same page as the find box draws it, from the list as it is: a wiki that has not been read is not read for this. */
export function listedVideoPages(): (key: string) => DrawnPage | undefined {
  const wiki = summarizerWiki(), index: WikiIndex | null | undefined = wiki && lastWikiIndex(wiki.root);
  return (key) => {
    const page = index && pageAbout(index, key);
    return (page && drawnFrom(index, wiki!.name, page.relPath)) || undefined;
  };
}
