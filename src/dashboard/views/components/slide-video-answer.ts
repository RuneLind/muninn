/** The answer of `GET /api/slides/video/:source/:id`, as the route sends it and the viewer reads it. */
import type { SlideVideoFacts, VideoSlide } from "../../../summaries/slide-video.ts";

export interface SlideVideoAnswer extends Omit<SlideVideoFacts, "title" | "url" | "slides"> {
  title: string;
  /** `url` is the video at that second. */
  slides: (VideoSlide & { url: string })[];
}
