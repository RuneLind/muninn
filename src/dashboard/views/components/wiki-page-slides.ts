/// <reference lib="dom" />
/**
 * «Slides from the video» on a wiki page that is about a video with kept
 * slides. The page's answer says which slides there are, so the row is drawn
 * with the page and has its full height at once; only the names come later, in
 * the room that is kept for them. The page's file knows nothing of it.
 */
import { READER_ONLY_ATTR } from "../../../format/reader-lens.ts";
import type { PageSlides } from "../../../summaries/slide-video.ts";
import { clock, el, slidePicture } from "./slide-picture.ts";
import { slideVideo } from "./slide-video-answer.ts";
import { openSlides } from "./slide-viewer.ts";

export function placePageSlides(wrap: HTMLElement, slides: PageSlides | undefined, title: string): void {
  const article = wrap.querySelector<HTMLElement>(":scope > .wiki-article");
  if (!article || !slides) return;
  const { src, id, seconds } = slides;
  const row = el("section", "page-slides");
  row.setAttribute(READER_ONLY_ATTR, "");
  row.setAttribute("aria-label", "Slides from the video");
  const head = el("p");
  head.append(el("b", "", "Slides from the video"), ` ${seconds.length}, in order. Open one to see what was said.`);
  const shots = el("div");
  shots.append(
    ...seconds.map((second, i) => {
      const shot = el("button");
      shot.type = "button";
      shot.setAttribute("aria-haspopup", "dialog");
      shot.append(slidePicture({ src, id, second }, ""), el("span", "", clock(second)), el("span", "page-slides-name", `Slide ${i + 1}`));
      shot.addEventListener("click", () => openSlides({ src, id, second, title }, shot, seconds));
      return shot;
    }),
  );
  // A window that is left and come back to gives the same slide the focus again. Then the row stays where the reader had it.
  let left: EventTarget | null = null;
  shots.addEventListener("focusout", ({ target }) => (left = document.activeElement === target ? target : null));
  shots.addEventListener("focusin", ({ target }) => {
    if (target !== left) showWhole(target as HTMLElement, shots);
  });
  row.append(head, shots);
  const firstSection = [...article.children].find((child) => /^H[23]$/.test(child.tagName));
  article.insertBefore(row, firstSection ?? article.firstChild);
  void nameSlides(slides, shots);
}

/** Opens the page with one of its video's slides. A page that shows a slide in its own text has no row, but its picture says which video. */
export function openPageSlide(wrap: HTMLElement, slides: PageSlides | undefined, title: string, second: number): void {
  if (slides) return void wrap.querySelectorAll<HTMLElement>(".page-slides button")[slides.seconds.indexOf(second)]?.click();
  const [, src, id] = /\/api\/frames\/(\w+)\/([\w-]+)\/\d+\.jpg/.exec(wrap.querySelector<HTMLImageElement>('.wiki-article img[src*="/api/frames/"]')?.src ?? "") ?? [];
  if (src && id) openSlides({ src, id, second, title }, wrap);
}

/** The browser leaves a focused slide where a part of it is seen. Only the row scrolls, and only for a slide with the ring, not for a click. */
function showWhole(shot: HTMLElement, shots: HTMLElement): void {
  if (!shot.matches(":focus-visible")) return;
  const RING = 3;
  const [at, row] = [shot.getBoundingClientRect(), shots.getBoundingClientRect()];
  shots.scrollLeft += Math.min(0, at.left - RING - row.left) + Math.max(0, at.right + RING - row.right);
}

/** An answer that comes after the reader has left writes on a row that is no longer on screen. */
async function nameSlides(slides: PageSlides, shots: HTMLElement): Promise<void> {
  const names = new Map((await slideVideo(slides))?.slides.map(({ second, name }) => [second, name]));
  for (const [i, second] of slides.seconds.entries()) {
    const name = names.get(second);
    if (name) shots.children[i]!.querySelector(".page-slides-name")!.textContent = name;
  }
}

export function pageSlidesStyles(): string {
  return `
    /* A slide the page quotes: its room is there before the picture is, and stays when the picture has another shape. */
    .wiki-article .page-slide { margin: 12px 0; }
    .wiki-article .page-slide > img { display: block; width: 100%; max-width: 720px; max-height: 80vh; aspect-ratio: 16 / 9; object-fit: contain; object-position: left top; border-radius: 8px; }
    .wiki-article .page-slide-words { font-size: 0; line-height: 0; clip-path: inset(0); }
    .wiki-article .page-slides { margin: 20px 0 24px; padding-top: 14px; border-top: 1px solid var(--border-primary); }
    .wiki-article .page-slides > p { margin: 0 0 10px; font-size: 13px; line-height: 1.4; color: var(--text-muted); }
    .wiki-article .page-slides b { margin-right: 6px; font-size: 14px; font-weight: 600; color: var(--text-primary); }
    .page-slides > div { display: grid; grid-auto-flow: column; grid-auto-columns: 212px; justify-content: start; gap: 12px; padding: 3px 3px 12px; margin: 0 -3px; overflow-x: auto; overscroll-behavior-x: contain; }
    .page-slides button { display: grid; gap: 4px; align-content: start; padding: 0; border: 0; background: none; font: inherit; text-align: left; color: inherit; cursor: pointer; }
    .page-slides button:hover .shot { outline: 2px solid var(--accent); }
    .page-slides button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; border-radius: 8px; }
    .page-slides button > span { font-size: 12px; line-height: 1.4; color: var(--text-muted); font-variant-numeric: tabular-nums; }
    /* Two lines, also before the name is there: a name that comes moves nothing. */
    .page-slides button > .page-slides-name { height: 2.7em; font-size: 13px; line-height: 1.35; color: var(--text-secondary); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
`;
}
