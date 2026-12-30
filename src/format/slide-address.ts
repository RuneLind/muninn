/**
 * The addresses muninn serves a video's slides at, for the readers of a page's
 * source that must know a quoted slide, `![name](/api/frames/…)`, from other
 * text: the wiki page shows it as a picture, or as a name no selection reads
 * (`src/summaries/slide-picture-html.ts`). Which slide an address names is
 * `parseFrameAddress`'s to say (`src/summaries/frames.ts`).
 */
import { replaceImages } from "./linear-scan.ts";

/** On the name of a slide that is not drawn. */
export const SLIDE_NAME_CLASS = "page-slide-name";

const PREFIXES = ["/api/frames/", "/api/vimeo/frames/"];

export const isSlideAddress = (target: string): boolean => PREFIXES.some((p) => target.startsWith(p));

/** `text` with a space for each character of a quoted slide: every other offset stays. */
export function blankSlides(text: string): string {
  return replaceImages(text, (whole, _name, target) => (isSlideAddress(target) ? " ".repeat(whole.length) : whole));
}
