/** The answer of `GET /api/slides/video/:source/:id`, as the route sends it, and how the pages ask for it. */
import type { SlideVideoFacts, VideoSlide } from "../../../summaries/slide-video.ts";

export interface SlideVideoAnswer extends Omit<SlideVideoFacts, "url" | "slides"> {
  /** `url` is the video at that second. */
  slides: (VideoSlide & { url: string })[];
}

/** The server answers within two seconds, also without huginn. */
const WAIT_MS = 10_000;

const underWay = new Map<string, Promise<SlideVideoAnswer | null>>();

/** One request at a time for a video, however many ask for it; null when it fails. Once it is answered, the next to ask gets a new one. */
export function slideVideo({ src, id }: { src: string; id: string }): Promise<SlideVideoAnswer | null> {
  const path = `/api/slides/video/${encodeURIComponent(src)}/${encodeURIComponent(id)}`;
  const asked =
    underWay.get(path) ??
    fetch(path, { signal: AbortSignal.timeout(WAIT_MS) })
      .then(async (res) => (res.ok ? ((await res.json()) as SlideVideoAnswer) : null))
      .catch(() => null)
      .finally(() => underWay.delete(path));
  underWay.set(path, asked);
  return asked;
}
