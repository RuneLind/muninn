/**
 * What was saved in a stretch of time, and the best of it. A save is a source
 * page that was added to the bot's wiki, of a video whose slides have text.
 */
import { readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { listSourcePagesAdded } from "../db/wiki-proposals.ts";
import { getLog } from "../logging.ts";
import { isFrameId, VIMEO_FRAME_SOURCE, YOUTUBE_FRAME_SOURCE, type FrameSource } from "../summaries/frames.ts";
import { loadSlideText, type SlideLine } from "../summaries/slide-text.ts";
import { extractVimeoVideoId, vimeoWatchUrl } from "../vimeo/url.ts";
import { parseFrontmatter, stripFrontmatter } from "../wiki/store.ts";
import { youtubeWatchUrl } from "../youtube/frames.ts";
import { extractYouTubeVideoId } from "../youtube/url.ts";
import { bestSlide, countFigures } from "./best-slide.ts";

const log = getLog("today", "saves");

export interface SavedVideo {
  source: FrameSource;
  id: string;
  url: string;
}

export interface Save {
  video: SavedVideo;
  docId: string;
  addedAt: number; // epoch ms
  title: string;
  /** The page without its frontmatter. */
  body: string;
  slides: ReadonlyMap<number, readonly SlideLine[]>;
}

/** The video a link names, or null for any other link. */
export function savedVideo(url: string): SavedVideo | null {
  const youtube = extractYouTubeVideoId(url);
  if (youtube !== null) return isFrameId(YOUTUBE_FRAME_SOURCE, youtube) ? { source: YOUTUBE_FRAME_SOURCE, id: youtube, url: youtubeWatchUrl(youtube) } : null;
  const vimeo = extractVimeoVideoId(url);
  return vimeo && isFrameId(VIMEO_FRAME_SOURCE, vimeo.id) ? { source: VIMEO_FRAME_SOURCE, id: vimeo.id, url: vimeoWatchUrl(vimeo) } : null;
}

/** The video with this id, by the address that the id alone gives. */
export const videoOf = (source: FrameSource, id: string): SavedVideo => ({ source, id, url: source === VIMEO_FRAME_SOURCE ? vimeoWatchUrl({ id }) : youtubeWatchUrl(id) });

/** The video at that second. */
export function watchUrl({ source, url }: Pick<SavedVideo, "source" | "url">, second: number): string {
  return source === VIMEO_FRAME_SOURCE ? `${url}#t=${second}s` : `${url}&t=${second}s`;
}

export const videoKey = ({ source, id }: SavedVideo): string => `${source.name}/${id}`;

/** The saves whose page was added from `from` up to `to`. A page that cannot be read costs only itself:
 *  all of them get one warning, without a path, because a path is a title. `framesRoot` is only given by tests. */
export async function loadSaves(botName: string, wikiDir: string, from: number, to: number, framesRoot?: string): Promise<Save[]> {
  const saves: Save[] = [];
  const unread: string[] = [];
  for (const { targetPath, doc, addedAt } of await listSourcePagesAdded(botName, from, to)) {
    const video = savedVideo(doc?.url ?? "");
    if (!video) continue;
    const slides = await loadSlideText(video.source, video.id, framesRoot);
    if (slides.size === 0) continue;
    const page = await readPage(join(wikiDir, targetPath)).catch((err) => void unread.push((err as NodeJS.ErrnoException).code ?? "unknown"));
    if (page != null) saves.push({ video, docId: doc?.docId ?? "", addedAt, slides, ...titleAndBody(page, targetPath) });
  }
  if (unread.length > 0) {
    log.warn("{count} page(s) of saved videos could not be read: {codes}", { botName, count: unread.length, codes: [...new Set(unread)].join(", ") });
  }
  return saves;
}

/** Null when the page is not there: it was moved, or its commit has not reached this machine. */
export async function readPage(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export function titleAndBody(page: string, path: string): Pick<Save, "title" | "body"> {
  const body = stripFrontmatter(page);
  const { title } = parseFrontmatter(page);
  const named = (typeof title === "string" && title.trim()) || /^#[ \t]+(.+)$/m.exec(body)?.[1]?.trim();
  return { title: named || basename(path, extname(path)), body };
}

/** The best of the saves and the second of its best slide; the newest of equals. Pure. */
export function pickBestSave(saves: readonly Save[]): { save: Save; second: number } | null {
  const rated = saves.flatMap((save) => {
    const second = bestSlide(save.slides);
    return second === null ? [] : [{ save, second, points: savePoints(save) }];
  });
  return rated.sort((a, b) => b.points - a.points || b.save.addedAt - a.save.addedAt)[0] ?? null;
}

/** Figures on the page, and the last slide's second as a stand-in for how long the video is. */
export function savePoints({ body, slides, docId }: Save): number {
  return Math.min(1.5, countFigures(body) / 16) + Math.min(1, Math.max(...slides.keys()) / 3600) - (docId.startsWith("entertainment/") ? 3 : 0);
}
