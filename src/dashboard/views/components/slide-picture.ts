/// <reference lib="dom" />
/** A slide's picture with the marks on it, and the small makers its pages share. */
import type { Mark } from "../../../summaries/slide-search.ts";

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  if (className) made.className = className;
  if (text) made.textContent = text;
  return made;
}

const two = (n: number) => String(n).padStart(2, "0");
export const clock = (s: number) => (s < 3600 ? `${Math.floor(s / 60)}:${two(s % 60)}` : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`);
export const day = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export interface SlideAt {
  src: string;
  id: string;
  second: number;
}

export const slideAddress = ({ src, id, second }: SlideAt): string => `/api/frames/${encodeURIComponent(src)}/${encodeURIComponent(id)}/${second}.jpg`;

export function slidePicture(slide: SlideAt, alt: string, marks: readonly Mark[] = []): HTMLElement {
  const shot = el("div", "shot");
  const inner = el("div");
  const img = el("img");
  img.loading = "lazy";
  img.decoding = "async";
  img.alt = alt;
  // The marks are placed on the picture, so their box takes its shape.
  img.addEventListener("load", () => {
    const shape = img.naturalWidth / img.naturalHeight / (16 / 9);
    inner.style.width = `${Math.min(1, shape) * 100}%`;
    inner.style.height = `${Math.min(1, 1 / shape) * 100}%`;
  });
  img.addEventListener("error", () => {
    for (const mark of inner.querySelectorAll("mark")) mark.remove();
  });
  img.src = slideAddress(slide);
  inner.append(img);
  for (const [left, top, width, height] of marks) {
    const mark = el("mark");
    Object.assign(mark.style, { left: `${left / 10}%`, top: `${top / 10}%`, width: `${width / 10}%`, height: `${height / 10}%` });
    inner.append(mark);
  }
  shot.append(inner);
  return shot;
}
