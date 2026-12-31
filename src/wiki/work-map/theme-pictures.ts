/**
 * One picture for each theme of a wiki, for the card on its start page: a slide
 * kept of one of the theme's videos. Reads the kept slides' text, and nothing
 * else: no page, no saved summary, no model, no write.
 */
import { lstat } from "node:fs/promises";
import { frameDirFor, type FrameSourceName } from "../../summaries/frames.ts";
import { loadSlideText } from "../../summaries/slide-text.ts";
import { bestSlide, slidePoints } from "../../today/best-slide.ts";
import { savedVideo, videoKey, type SavedVideo } from "../../today/saves.ts";
import { normalizeRelPath } from "../rel-path.ts";
import type { WikiPageMeta } from "../store.ts";
import type { JoinedTheme } from "./join.ts";
import { sourcesNewestFirst } from "./theme-order.ts";

interface ThemePicture {
  src: FrameSourceName;
  id: string;
  second: number;
}

/** By theme; a theme without one is left out. */
export type ThemePictures = Record<string, ThemePicture>;

interface Slide {
  video: string;
  points: number;
  picture: ThemePicture;
}

/** The slide that says the most of one video; null when it has none with text. */
export async function bestSlideOf(video: SavedVideo, root: string): Promise<Slide | null> {
  // A folder that is a link holds none, as for the frames route.
  if (!(await lstat(frameDirFor(video.source, video.id, root)).catch(() => null))?.isDirectory()) return null;
  const slides = await loadSlideText(video.source, video.id, root);
  const second = bestSlide(slides);
  return second === null ? null : { video: videoKey(video), points: slidePoints(slides.get(second)!), picture: { src: video.source.name, id: video.id, second } };
}

/**
 * Picks for the themes in the card's order. A theme gets the best slide of the
 * pages to read first, else that of its newest source with one, and never one
 * of a video that an earlier theme has.
 */
export async function themePictures(themes: readonly JoinedTheme<WikiPageMeta>[], root: string): Promise<ThemePictures> {
  /** The best slide of each video looked at; null when it has none, or a theme has it. */
  const best = new Map<string, Slide | null>();
  const slideOf = async (page: WikiPageMeta | undefined): Promise<Slide | null> => {
    const video = savedVideo(page?.url ?? "");
    if (!video) return null;
    const key = videoKey(video);
    if (!best.has(key)) best.set(key, await bestSlideOf(video, root));
    return best.get(key)!;
  };
  const pictures: ThemePictures = {};
  for (const theme of themes) {
    const byPath = new Map(theme.pages.map(({ id, page }) => [normalizeRelPath(id), page]));
    let pick: Slide | null = null;
    for (const id of theme.readFirst.slice(0, 3)) {
      const slide = await slideOf(byPath.get(normalizeRelPath(id)));
      if (slide && (!pick || slide.points > pick.points)) pick = slide;
    }
    for (const { page } of pick ? [] : sourcesNewestFirst(theme.pages)) if ((pick = await slideOf(page))) break;
    if (!pick) continue;
    best.set(pick.video, null);
    pictures[theme.id] = pick.picture;
  }
  return pictures;
}
