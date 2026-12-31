/// <reference lib="dom" />
/**
 * The pictures on the start page's card for a wiki with themes. They land
 * together with the map (`withPictures` in `wiki-start-cards.ts`), so nothing
 * on a card that stands moves when they come.
 */
import type { ThemePictures } from "../../../wiki/work-map/theme-pictures.ts";

/** How long a map that is here waits for its pictures. */
const WAIT_MS = 1_000;

export interface PicturesQuestion {
  url: string;
  run: number;
  /** The answer; null when it failed, undefined while it is out. */
  of?: ThemePictures | null;
  done: Promise<void>;
}

let last: PicturesQuestion | null = null;

/**
 * Asks for the pictures of the map of this run, unless that is asked for and
 * has not failed. Only the first question after the browser loaded the page
 * counts as an opening of it; every later one says `again`.
 */
export function askThemePictures(url: string, run: number): PicturesQuestion {
  if (last?.url === url && last.run === run && last.of !== null) return last;
  const done = fetch(last?.url === url ? `${url}&again=1` : url)
    .then(async (res) => (res.ok ? ((await res.json()) as { pictures?: ThemePictures }) : null))
    .catch(() => null)
    .then((answer) => void (question.of = answer?.pictures ?? null));
  const question: PicturesQuestion = { url, run, done };
  return (last = question);
}

/** What came in time, or null. */
export async function picturesInTime(question: PicturesQuestion): Promise<ThemePictures | null> {
  await Promise.race([question.done, new Promise((late) => setTimeout(late, WAIT_MS))]);
  return question.of ?? null;
}

/** The pictures' own elements by address, and the answer they were drawn from. */
const shown = new Map<string, HTMLImageElement>();
let shownOf: ThemePictures | null | undefined;

/** Puts the elements that stood on the card before it was drawn back into it, so none loads again. A file that did not load gets a new try with a new answer. */
export function keepPictures(card: HTMLElement, pictures: ThemePictures | null | undefined): void {
  if (pictures !== shownOf) for (const [address, img] of shown) if (!img.naturalWidth) shown.delete(address);
  shownOf = pictures;
  for (const img of card.querySelectorAll<HTMLImageElement>(".wiki-th-pic > img")) {
    const address = img.getAttribute("src")!;
    const same = shown.get(address);
    if (same) img.replaceWith(same);
    else {
      shown.set(address, img);
      // The box stays, in its own ground colour.
      img.addEventListener("error", () => (img.style.visibility = "hidden"));
    }
  }
}
