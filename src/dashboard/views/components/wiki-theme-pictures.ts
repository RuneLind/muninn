/// <reference lib="dom" />
/**
 * The pictures on the start page's card for a wiki with themes: asked for once
 * for each run of the map, and put into the boxes the card's markup has for
 * them (`themeHtml` in `wiki-work-card.ts`). The markup is the same with and
 * without them, so a repaint and an answer that lands do not depend on each other.
 */
import type { ThemePicture } from "../../../wiki/work-map/theme-pictures.ts";
import { holdPlace } from "./wiki-hold-place.ts";
import { slideAddress } from "./slide-picture.ts";

interface Pictures {
  /** The wiki's address, and the newest run that was asked for. */
  url: string;
  run: number;
  /** Questions sent, how many of them are out, and which one `of` is from. */
  asked: number;
  out: number;
  landed: number;
  /** By theme; null for a theme without one. A theme that is not here is not known yet. */
  of: Record<string, ThemePicture | null>;
  /** The pictures' own elements by theme. A repaint puts the same ones back, so none loads again. */
  shown: Map<string, HTMLImageElement>;
}

let pictures: Pictures | null = null;

/**
 * Asks for the pictures of the map of this run, unless they are asked for.
 * Only the first question after the browser loaded the page counts as an
 * opening of it; every later one says `again`.
 */
export function askThemePictures(url: string, run: number): void {
  if (pictures?.url !== url) pictures = { url, run: -Infinity, asked: 0, out: 0, landed: 0, of: {}, shown: new Map() };
  if (run <= pictures.run) return;
  pictures.run = run;
  void ask(pictures);
}

/** An answer counts until one that was asked for later lands. One that fails changes nothing. */
async function ask(mine: Pictures): Promise<void> {
  const nth = ++mine.asked;
  mine.out++;
  const answer = await fetch(nth > 1 ? `${mine.url}&again=1` : mine.url)
    .then(async (res) => (res.ok ? ((await res.json()) as { pictures?: Pictures["of"] }) : null))
    .catch(() => null);
  mine.out--;
  if (answer?.pictures && nth > mine.landed) {
    mine.landed = nth;
    mine.of = answer.pictures;
  }
  if (pictures === mine) dressHolding();
}

/** Puts what is known into the card's boxes. A theme whose picture is on its way keeps room for it. */
export function dressThemePictures(card: HTMLElement): void {
  if (!pictures) return;
  const mine = pictures;
  for (const theme of card.querySelectorAll<HTMLElement>(".wiki-th .wiki-wm-theme")) {
    const box = theme.querySelector(".wiki-th-pic");
    if (!box) continue;
    const id = theme.dataset.effortId!;
    const picture = mine.of[id];
    theme.classList.toggle("wiki-th-pictured", picture ? true : picture === undefined && mine.out > 0);
    if (!picture) box.replaceChildren();
    else if (box.firstChild !== imageOf(mine, id, picture)) box.replaceChildren(imageOf(mine, id, picture));
  }
}

function imageOf(mine: Pictures, id: string, picture: ThemePicture): HTMLImageElement {
  let img = mine.shown.get(id);
  if (!img) {
    img = document.createElement("img");
    img.alt = "";
    img.loading = "lazy";
    // The slide is gone since the answer: the theme is one without a picture.
    img.addEventListener("error", () => {
      mine.of[id] = null;
      if (pictures === mine) dressHolding();
    });
    mine.shown.set(id, img);
  }
  const address = slideAddress(picture);
  if (img.getAttribute("src") !== address) img.src = address;
  return img;
}

/** A theme without a picture gives its room back, and what the reader looks at stays where it is on the screen. */
function dressHolding(): void {
  const card = document.getElementById("wikiWorkCard");
  const wrap = document.getElementById("articleWrap");
  const page = card?.closest<HTMLElement>(".wiki-start");
  if (!card?.querySelector(".wiki-th") || !wrap || !page) return;
  holdPlace(wrap, () => dressThemePictures(card), {
    pressed: "#wikiWorkCard :is(a, button, summary):active",
    parts: ".wiki-start > :not(#wikiWorkCard), .wiki-workcard > :not(.wiki-th), .wiki-wm-section-title, .wiki-th-text > *, .wiki-wm-need, .wiki-th summary, .wiki-wm-conn, .wiki-wm-coverage",
    partOf: (used) => used,
    above: (px) => card.style.setProperty("--th-above", px),
    below: (px) => (page.style.paddingBottom = px),
  });
}
