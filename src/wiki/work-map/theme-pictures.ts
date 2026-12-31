/**
 * One picture for each theme of a wiki, for the card on its start page: a slide
 * kept of one of the theme's videos. Reads the kept slides' text, and nothing
 * else: no page, no saved summary, no model, no write.
 */
import { lstat } from "node:fs/promises";
import { frameDirFor, type FrameSourceName } from "../../summaries/frames.ts";
import { loadSlideTextOrThrow } from "../../summaries/slide-text.ts";
import { bestSlide, slidePoints } from "../../today/best-slide.ts";
import { savedVideo, videoKey, type SavedVideo } from "../../today/saves.ts";
import { mapPool } from "../../utils/map-pool.ts";
import { normalizeRelPath } from "../rel-path.ts";
import type { WikiPageMeta } from "../store.ts";
import type { JoinedTheme } from "./join.ts";
import { sourcesNewestFirst } from "./theme-order.ts";

export interface ThemePicture {
  src: FrameSourceName;
  id: string;
  second: number;
}

/** By theme; null for a theme without one. */
export type ThemePictures = Record<string, ThemePicture | null>;

interface Best {
  second: number;
  points: number;
}

const AT_ONCE = 8;
/** Videos whose best slide is kept in memory. */
const KEPT = 1_000;

/**
 * Returns the function that picks the pictures, for the themes in the card's
 * order. A theme gets the best slide of the pages to read first, else that of
 * its newest source with one, and never one of a video that an earlier theme
 * has. Null: no source left has a slide with text on it.
 */
export function createThemePictures() {
  // By the folder's time, which changes when a slide comes or goes and when the text is written.
  // A slide that is replaced does not change it; the text that is then read of the new one does.
  const known = new Map<string, { mtimeMs: number; best: Best | null }>();

  const bestOf = async ({ source, id }: SavedVideo, root: string): Promise<Best | null> => {
    const dir = frameDirFor(source, id, root);
    const folder = await lstat(dir).catch(() => null);
    // A folder that is a link holds none, as for the frames route.
    if (!folder?.isDirectory()) return null;
    const kept = known.get(dir);
    if (kept?.mtimeMs === folder.mtimeMs) return kept.best;
    const slides = await loadSlideTextOrThrow(source, id, root).catch(() => null);
    // Not known now, and not remembered as none.
    if (!slides) return null;
    const second = bestSlide(slides);
    const best = second === null ? null : { second, points: slidePoints(slides.get(second)!) };
    known.delete(dir);
    if (known.size >= KEPT) known.delete(known.keys().next().value!);
    known.set(dir, { mtimeMs: folder.mtimeMs, best });
    return best;
  };

  return async (themes: readonly JoinedTheme<WikiPageMeta>[], root: string): Promise<ThemePictures> => {
    const asked = new Map<string, Promise<Best | null>>();
    const slideOf = async (page: WikiPageMeta | undefined) => {
      const video = savedVideo(page?.url ?? "");
      if (!video) return null;
      const key = videoKey(video);
      if (!asked.has(key)) asked.set(key, bestOf(video, root));
      const best = await asked.get(key)!;
      return best && { key, points: best.points, picture: { src: video.source.name, id: video.id, second: best.second } };
    };
    const firstPages = (theme: JoinedTheme<WikiPageMeta>) => {
      const byPath = new Map(theme.pages.map(({ id, page }) => [normalizeRelPath(id), page]));
      return theme.readFirst.slice(0, 3).map((id) => byPath.get(normalizeRelPath(id)));
    };
    await mapPool(themes.flatMap(firstPages), AT_ONCE, async (page) => void (await slideOf(page)));

    const taken = new Set<string>();
    const pictures: ThemePictures = {};
    for (const theme of themes) {
      const free = (slide: Awaited<ReturnType<typeof slideOf>>) => (slide && !taken.has(slide.key) ? [slide] : []);
      let best = (await Promise.all(firstPages(theme).map(slideOf))).flatMap(free).sort((a, b) => b.points - a.points)[0];
      for (const { page } of best ? [] : sourcesNewestFirst(theme.pages)) {
        [best] = free(await slideOf(page));
        if (best) break;
      }
      if (best) taken.add(best.key);
      pictures[theme.id] = best?.picture ?? null;
    }
    return pictures;
  };
}
