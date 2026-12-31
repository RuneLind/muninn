/** The answer of `GET /api/slides/search`, as the route sends it and the page reads it. */
import type { Mark } from "../../../summaries/slide-search.ts";
import type { DrawnPage } from "./wiki-find.ts";
import type { SlideKind } from "../../../today/best-slide.ts";

export interface SlideCard {
  src: string;
  id: string;
  second: number;
  title: string;
  author: string | null;
  /** `YYYY-MM-DD`. */
  date: string | null;
  /** The video at that second. */
  url: string;
  /** The line that answers; empty without words to look for. */
  line: string;
  marks: Mark[];
  /** How many more slides of the video match. */
  more: number;
  /** The wiki page about the video, when the find box asks (`for=box`) and there is one. */
  page?: DrawnPage;
  /** What stands on the slide around the line; also only for the box. */
  around?: string;
}

export interface SlideSearchAnswer {
  slides: number;
  videos: number;
  /** Whether only the beginning of the question was used. */
  cut: boolean;
  kinds: Partial<Record<SlideKind, number>>;
  categories: Record<string, number>;
  ofSlides: number;
  ofVideos: number;
  /** How long the matching took. */
  ms: number;
  hits: SlideCard[];
}
