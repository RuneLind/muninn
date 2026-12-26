/** The answer of `GET /api/slides/video/:source/:id`, as the route sends it, and how the pages ask for it. */
import type { SlideVideoFacts, VideoSlide } from "../../../summaries/slide-video.ts";

export interface SlideVideoAnswer extends Omit<SlideVideoFacts, "url" | "slides"> {
  /** `url` is the video at that second. */
  slides: (VideoSlide & { url: string })[];
}

const kept = new Map<string, Promise<SlideVideoAnswer | null>>();

/**
 * One request for a video, however many ask for it; null when it fails. A whole
 * answer is kept as long as the page lives. One that lacks the texts, because
 * huginn was away, is not: the next to ask gets a new one.
 */
export function slideVideo({ src, id }: { src: string; id: string }): Promise<SlideVideoAnswer | null> {
  const path = `/api/slides/video/${encodeURIComponent(src)}/${encodeURIComponent(id)}`;
  const known = kept.get(path);
  if (known) return known;
  const asked = fetch(path)
    .then(async (res) => (res.ok ? ((await res.json()) as SlideVideoAnswer) : null))
    .catch(() => null)
    .then((answer) => {
      if (!answer?.slides.some(({ said }) => said)) kept.delete(path);
      return answer;
    });
  kept.set(path, asked);
  return asked;
}
