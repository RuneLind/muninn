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

/** Long enough for a busy huginn to be free again. */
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
  /** Those that have had their one more ask, and the timer to the next. */
  askedAgain: Set<string>;
  again?: ReturnType<typeof setTimeout>;
  /** Questions sent, how many of them are out, and which one the facts are from. */
  asked: number;
  out: number;
  landed: number;
  /** The slides' buttons by their source. A repaint puts the same ones back, so no picture loads again and the viewer finds the one it was opened from. */
  shots: Map<string, HTMLElement>;
  /** What was on the page when a screen reader was last told of it: the stretch, and the line about facts that did not come. */
  toldWeeks: WeeksBack;
  toldNote: string;
}

let opening: Opening | null = null;

/** The line about facts that did not come. */
const NOT_CAME = ".wiki-tf-note:not(.wiki-tf-hidden)";
const said = () => document.querySelector(".wiki-tf-said");

export function leaveTheme(): void {
  opening = null;
  const line = said();
  if (line) line.textContent = "";
}

const current = (): Opening =>
  (opening ??= { weeks: null, before: null, facts: new Map(), standIns: 0, askedFor: "", askedAgain: new Set(), asked: 0, out: 0, landed: 0, shots: new Map(), toldWeeks: null, toldNote: "" });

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
  void ask(mine, url, wrap, () => opening === mine && isShown());
}

/**
 * An answer counts until one that was asked for later lands. When the facts that
 * stand have stand-ins and no question is out, it asks again after a while, once
 * for each run and list of sources.
 */
async function ask(mine: Opening, url: string, wrap: HTMLElement, isOpen: () => boolean): Promise<void> {
  clearTimeout(mine.again);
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
  }
  if (!isOpen()) return;
  fillHolding(wrap);
  if (!mine.standIns || mine.out || mine.askedAgain.has(mine.askedFor)) return;
  mine.again = setTimeout(() => {
    if (!isOpen()) return;
    mine.askedAgain.add(mine.askedFor);
    void ask(mine, url, wrap, isOpen);
  }, ASK_AGAIN_MS);
}

/** The status line after the pane, which no redraw replaces: a screen reader tells only of a change in a line that it knows. */
function saidLine(wrap: HTMLElement): Element {
  if (!said()) wrap.insertAdjacentHTML("afterend", '<p class="wiki-sr-only wiki-tf-said" role="status" lang="en"></p>');
  return said()!;
}

/** The Sources heading takes the focus when what had it is gone from the section, and the page's title when the section is gone. */
export function focusSources(wrap: HTMLElement): void {
  const heading = wrap.querySelector<HTMLElement>(".wiki-tf .wiki-ef-h") ?? wrap.querySelector<HTMLElement>("h1");
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

/** After the markup is written: the choice of weeks gets its clicks, and the rows the facts that are here. */
export function dressTheme(wrap: HTMLElement, repaint: () => void): void {
  const mine = current();
  for (const button of wrap.querySelectorAll<HTMLElement>("[data-tf-weeks]")) {
    button.addEventListener("click", () => {
      mine.weeks = (Number(button.dataset.tfWeeks) || null) as WeeksBack;
      repaint();
    });
  }
  fill(wrap);
}

/** Tells of a stretch that was chosen and of facts that did not come. What is no longer on the page is taken back, which is not read out. */
function tell(wrap: HTMLElement, mine: Opening): void {
  const line = saidLine(wrap);
  const shown = (...parts: string[]) => parts.flatMap((part) => wrap.querySelector(`.wiki-tf ${part}`)?.textContent ?? []).join(". ");
  const stretch = shown('[aria-pressed="true"]', ".wiki-ef-h", ".wiki-tf-hidden");
  const note = shown(NOT_CAME);
  if (mine.toldWeeks !== mine.weeks) line.textContent = stretch;
  else if (note && note !== mine.toldNote) line.textContent = note;
  else if (line.textContent !== stretch && line.textContent !== note) line.textContent = "";
  mine.toldWeeks = mine.weeks;
  mine.toldNote = note;
}

/** Puts what is known into the rows that stand, and changes only what differs. A row whose facts are on their way keeps room for them. */
function fill(wrap: HTMLElement): void {
  const mine = current();
  const text = notCameText({ failed: mine.landed === 0 && mine.asked > 0 && mine.out === 0, standIns: mine.standIns });
  const note = wrap.querySelector(NOT_CAME);
  if (note && note.textContent !== text) note.remove();
  if (text && !note?.isConnected) wrap.querySelector(".wiki-tf-head")?.insertAdjacentHTML("afterend", `<p class="wiki-tf-note">${text}</p>`);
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
    if (fact?.slides) {
      const shot = shotOf(mine, relPath, shotHtml({ relPath, title: link.textContent }, fact.slides));
      if (!had) row.append(shot);
    } else if (had) {
      if (had === document.activeElement) link.focus({ preventScroll: true });
      had.remove();
    }
  }
  tell(wrap, mine);
}

/** The source's own button. Another slide goes into it, since it may be pressed, have the focus or have the viewer open. */
function shotOf(mine: Opening, relPath: string, html: string): HTMLElement {
  const made = document.createElement("template");
  made.innerHTML = html;
  const next = made.content.firstElementChild as HTMLElement;
  const button = mine.shots.get(relPath);
  if (button?.cloneNode(false).isEqualNode(next)) return button;
  const picture = slidePicture(slideIn(next), "");
  if (button) {
    for (const { name, value } of next.attributes) button.setAttribute(name, value);
    // The picture's own element too: a press begins on it.
    const [img, other] = [button, picture].map((el) => el.querySelector("img")!) as [HTMLImageElement, HTMLImageElement];
    if (img.src !== other.src) img.src = other.src;
    return button;
  }
  next.append(picture);
  next.addEventListener("click", () => {
    openSlides(slideIn(next), next, next.dataset.seconds!.split(",").map(Number));
    // When the slide was taken away meanwhile, its source gets the focus that the viewer cannot give back.
    const toSource = () => next.isConnected || document.querySelector<HTMLElement>(`.wiki-tf a[data-relpath="${CSS.escape(relPath)}"]`)?.focus({ preventScroll: true });
    document.querySelector(".slide-viewer")!.addEventListener("close", toSource, { once: true });
  });
  mine.shots.set(relPath, next);
  return next;
}

const slideIn = ({ dataset: { src = "", id = "", second = "", title = "" } }: HTMLElement) => ({ src, id, second: Number(second), title });

/** What the reader is most likely looking at: the row or control that is pressed or has the focus, else the page's end when the pane is scrolled to it,
 *  else the first title or section that is not above the pane's edge. */
function lookedAt(wrap: HTMLElement): Element | null {
  const { top, bottom } = wrap.getBoundingClientRect();
  const inView = (el: Element) => el.getBoundingClientRect().bottom > top && el.getBoundingClientRect().top < bottom;
  const used = [wrap.querySelector("[data-focus-key]:active"), document.activeElement].find((el) => el && el !== wrap && wrap.contains(el) && inView(el));
  // The row and not its slide, which the facts may take away.
  if (used) return used.closest(".wiki-tf-row") ?? used;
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
