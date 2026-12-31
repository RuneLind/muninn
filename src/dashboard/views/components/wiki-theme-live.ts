/// <reference lib="dom" />
/**
 * What an open theme page holds beside its map: the facts it asked for, how far
 * back the reader chose, and the slides' buttons. All of it belongs to one
 * opening: {@link leaveTheme} at each navigation, so nothing of one theme lands
 * on the next. Facts are put into the rows that stand, and nothing is drawn
 * again for them: a press, a selection and the focus outlive their arrival.
 */
import type { SourceFact } from "../../../wiki/work-map/theme-facts.ts";
import { slidePicture } from "./slide-picture.ts";
import { openSlides } from "./slide-viewer.ts";
import { localStore, sessionStore } from "./wiki-local-store.ts";
import { openedSources, type ThemeOpened } from "./wiki-theme-seen.ts";
import { notCameText, shotHtml, type SourcesState, type WeeksBack } from "./wiki-theme-sources.ts";

/** Long enough for a busy huginn to be free again, and once is all: the next opening asks anyway. */
const ASK_AGAIN_MS = 35_000;

interface Opening {
  weeks: WeeksBack;
  /** The sources that are not new; null until the theme's sources are first shown. */
  before: ReadonlySet<string> | null;
  facts: Map<string, SourceFact>;
  /** Openings that stand in for a summary that did not come. */
  standIns: number;
  /** The run and the sources the facts were asked for; "" before the first time. */
  askedFor: string;
  /** Questions sent, how many of them are out, and which one the facts are from. */
  asked: number;
  out: number;
  landed: number;
  /** The slides' buttons by their markup. A repaint puts the same ones back, so no picture loads again and the viewer finds the one it was opened from. */
  shots: Map<string, HTMLElement>;
  /** What a screen reader has been told: the stretch, and the line about facts that did not come. */
  toldWeeks: WeeksBack;
  toldNote: string;
}

let opening: Opening | null = null;

const said = () => document.querySelector(".wiki-tf-said");

export function leaveTheme(): void {
  opening = null;
  const line = said();
  if (line) line.textContent = "";
}

const current = (): Opening =>
  (opening ??= { weeks: null, before: null, facts: new Map(), standIns: 0, askedFor: "", asked: 0, out: 0, landed: 0, shots: new Map(), toldWeeks: null, toldNote: "" });

export function sourcesStateOf(opened: ThemeOpened): SourcesState {
  const mine = current();
  const before = (mine.before ??= openedSources(opened, localStore(), sessionStore()));
  return { weeks: mine.weeks, fresh: new Set(opened.sources.filter((source) => !before.has(source))) };
}

/**
 * Asks for the facts of the theme on screen, once for each run and list of
 * sources, and puts them into `wrap` when they come. Called before the page is
 * written, so that its rows keep room for them. Only the first question of an
 * opening counts as one; every later one says `again`.
 */
export function askThemeFacts(url: string, askedFor: string, wrap: HTMLElement, isShown: () => boolean): void {
  const mine = current();
  if (mine.askedFor === askedFor) return;
  mine.askedFor = askedFor;
  void ask(mine, url, wrap, () => opening === mine && isShown(), true);
}

/** An answer counts until one that was asked for later lands. When summaries did not answer the server, it asks once more. */
async function ask(mine: Opening, url: string, wrap: HTMLElement, isOpen: () => boolean, once: boolean): Promise<void> {
  const nth = ++mine.asked;
  mine.out++;
  const answer = await fetch(nth > 1 ? `${url}&again=1` : url)
    .then(async (res) => (res.ok ? ((await res.json()) as { sources?: SourceFact[]; standIns?: number }) : null))
    .catch(() => null);
  mine.out--;
  if (Array.isArray(answer?.sources) && nth > mine.landed) {
    mine.landed = nth;
    mine.facts = new Map(answer.sources.map((fact) => [fact.relPath, fact]));
    mine.standIns = answer.standIns ?? 0;
    if (mine.standIns && once) setTimeout(() => void (isOpen() && nth === mine.asked && ask(mine, url, wrap, isOpen, false)), ASK_AGAIN_MS);
  }
  if (isOpen()) fillHolding(wrap);
}

/** The status line after the pane, which no redraw replaces: a screen reader tells only of a change in a line that it knows. */
function saidLine(wrap: HTMLElement): Element {
  if (!said()) wrap.insertAdjacentHTML("afterend", '<p class="wiki-sr-only wiki-tf-said" role="status" lang="en"></p>');
  return said()!;
}

/** The Sources heading takes the focus when what had it is gone from the section. */
export function focusSources(wrap: HTMLElement): void {
  const heading = wrap.querySelector<HTMLElement>(".wiki-ef-sources .wiki-ef-h");
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

/** After the markup is written: the choice of weeks gets its clicks, and the rows the facts that are here. */
export function dressTheme(wrap: HTMLElement, repaint: () => void): void {
  const mine = current();
  const line = saidLine(wrap);
  for (const button of wrap.querySelectorAll<HTMLElement>("[data-tf-weeks]")) {
    button.addEventListener("click", () => {
      mine.weeks = (Number(button.dataset.tfWeeks) || null) as WeeksBack;
      repaint();
    });
  }
  fill(wrap);
  if (mine.toldWeeks === mine.weeks) return;
  mine.toldWeeks = mine.weeks;
  line.textContent = ['[aria-pressed="true"]', ".wiki-ef-h", ".wiki-tf-hidden"].flatMap((part) => wrap.querySelector(`.wiki-tf ${part}`)?.textContent ?? []).join(". ");
}

/** Puts what is known into the rows that stand, and changes only what differs. A row whose facts are on their way keeps room for them. */
function fill(wrap: HTMLElement): void {
  const mine = current();
  const text = notCameText({ failed: mine.landed === 0 && mine.asked > 0 && mine.out === 0, standIns: mine.standIns });
  const note = wrap.querySelector(".wiki-tf-note:not(.wiki-tf-hidden)");
  if (note && note.textContent !== text) note.remove();
  if (text && !note?.isConnected) wrap.querySelector(".wiki-tf-head")?.insertAdjacentHTML("afterend", `<p class="wiki-tf-note">${text}</p>`);
  if (text !== mine.toldNote) saidLine(wrap).textContent = mine.toldNote = text;
  for (const row of wrap.querySelectorAll<HTMLElement>(".wiki-tf-row")) {
    const link = row.querySelector<HTMLElement>("a[data-relpath]")!;
    const relPath = link.dataset.relpath!;
    const fact = mine.facts.get(relPath);
    row.classList.toggle("wiki-tf-waits", !fact && mine.out > 0);

    let words = row.querySelector(".wiki-tf-found");
    if (!fact?.found) words?.remove();
    else {
      if (!words) {
        words = document.createElement("p");
        words.className = "wiki-tf-found";
        row.querySelector(".wiki-tf-text")!.append(words);
      }
      if (words.textContent !== fact.found) words.textContent = fact.found;
    }

    const had = row.querySelector<HTMLElement>(".wiki-tf-shot");
    const shot = fact?.slides ? shotOf(mine, shotHtml({ relPath, title: link.textContent }, fact.slides)) : null;
    if (shot === had) continue;
    const focused = had === document.activeElement;
    had?.remove();
    if (shot) row.append(shot);
    if (had && focused) (shot ?? link).focus({ preventScroll: true });
  }
}

function shotOf(mine: Opening, html: string): HTMLElement {
  let button = mine.shots.get(html);
  if (!button) {
    const made = document.createElement("template");
    made.innerHTML = html;
    button = made.content.firstElementChild as HTMLElement;
    mine.shots.set(html, button);
    fillShot(button);
  }
  return button;
}

function fillShot(button: HTMLElement): void {
  const { src = "", id = "", second = "", seconds = "", title = "" } = button.dataset;
  const slide = { src, id, second: Number(second), title };
  button.append(slidePicture(slide, ""));
  button.addEventListener("click", () => openSlides(slide, button, seconds.split(",").map(Number)));
}

/** What the reader is most likely looking at: what is pressed or has the focus, else the page's end when the pane is scrolled to it,
 *  else the first title or section that is not above the pane's edge. */
function lookedAt(wrap: HTMLElement): Element | null {
  const { top, bottom } = wrap.getBoundingClientRect();
  const inView = (el: Element) => el.getBoundingClientRect().bottom > top && el.getBoundingClientRect().top < bottom;
  const used = [wrap.querySelector("[data-focus-key]:active"), document.activeElement].find((el) => el && el !== wrap && wrap.contains(el) && inView(el));
  if (used) return used;
  const parts = [...wrap.querySelectorAll(".wiki-theme > :not(.wiki-tf), .wiki-tf-head, .wiki-tf-name")];
  const atEnd = wrap.scrollTop > 0 && wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 1;
  return (atEnd ? parts.at(-1) : parts.find(inView)) ?? null;
}

/** Puts the facts in, and what the reader looks at stays where it is on the screen. */
function fillHolding(wrap: HTMLElement): void {
  const page = wrap.querySelector<HTMLElement>(".wiki-theme");
  const sources = page?.querySelector<HTMLElement>(".wiki-tf");
  if (!page || !sources) return;
  const held = lookedAt(wrap);
  const at = held?.getBoundingClientRect().top ?? 0;
  fill(wrap);
  page.style.paddingBottom = sources.style.paddingTop = "";
  if (!held) return;
  const moved = () => held.getBoundingClientRect().top - at;
  const back = () => {
    if (moved()) wrap.scrollTop += moved();
  };
  back();
  // The rows took less than their room, and the pane cannot scroll that far: the rest of it goes where it shows least.
  const rest = moved();
  if (Math.abs(rest) <= 1) return;
  if (rest > 0) page.style.paddingBottom = `${rest}px`;
  else sources.style.paddingTop = `${-rest}px`;
  back();
}

/** Remembers the first control in sight, and returns what puts it back where it stood after a repaint made the page above it taller or lower. */
export function keepingPlace(wrap: HTMLElement): () => void {
  const top = wrap.getBoundingClientRect().top;
  const seen = wrap.scrollTop > 0 ? [...wrap.querySelectorAll<HTMLElement>("[data-focus-key]")].find((el) => el.getBoundingClientRect().bottom > top) : undefined;
  if (!seen) return () => {};
  const { focusKey } = seen.dataset;
  const at = seen.getBoundingClientRect().top;
  return () => {
    const now = wrap.querySelector(`[data-focus-key="${CSS.escape(focusKey!)}"]`);
    if (now) wrap.scrollTop += now.getBoundingClientRect().top - at;
  };
}
