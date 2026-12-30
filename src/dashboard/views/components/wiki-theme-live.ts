/// <reference lib="dom" />
/**
 * What an open theme page holds beside its map: the facts it asked for, how far
 * back the reader chose, and the slides' buttons. All of it belongs to one
 * opening: {@link leaveTheme} at each navigation, so nothing of one theme lands
 * on the next.
 */
import type { SourceFact } from "../../../wiki/work-map/theme-facts.ts";
import { slidePicture } from "./slide-picture.ts";
import { openSlides } from "./slide-viewer.ts";
import { localStore } from "./wiki-local-store.ts";
import { newSources, type ThemeOpened } from "./wiki-theme-seen.ts";
import type { SourcesState, WeeksBack } from "./wiki-theme-sources.ts";

interface Opening extends SourcesState {
  /** The run and the sources the facts were asked for; "" before the first time. */
  askedFor: string;
  /** The slides' buttons by their markup. A repaint puts the same ones back, so no picture loads again and the viewer finds the one it was opened from. */
  shots: Map<string, HTMLElement>;
}

let opening: Opening | null = null;

export function leaveTheme(): void {
  opening = null;
}

const current = (): Opening => (opening ??= { facts: new Map(), failed: false, weeks: null, fresh: new Set(), askedFor: "", shots: new Map() });

export function sourcesStateOf(opened: ThemeOpened): SourcesState {
  const mine = current();
  mine.fresh = newSources(opened, localStore(), sessionStore());
  return mine;
}

function sessionStore(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

/**
 * Asks for the facts of the theme on screen, once for each run and list of
 * sources. Only the first question of an opening counts as one (`refresh`).
 * One that fails takes nothing away that is already here.
 */
export async function askThemeFacts(url: string, askedFor: string, repaint: () => void): Promise<void> {
  const mine = current();
  if (mine.askedFor === askedFor) return;
  const again = mine.askedFor !== "";
  mine.askedFor = askedFor;
  const answer = await fetch(again ? `${url}&refresh=1` : url)
    .then(async (res) => (res.ok ? ((await res.json()) as { sources?: SourceFact[] }).sources : null))
    .catch(() => null);
  if (mine.askedFor !== askedFor) return;
  if (Array.isArray(answer)) mine.facts = new Map(answer.map((fact) => [fact.relPath, fact]));
  mine.failed = mine.facts.size === 0 && !Array.isArray(answer);
  repaint();
}

/** After the markup is written: the slides get their pictures, and the choice of weeks and the slides their clicks. */
export function dressTheme(wrap: HTMLElement, repaint: () => void): void {
  const mine = current();
  for (const button of wrap.querySelectorAll<HTMLElement>("[data-tf-weeks]")) {
    button.addEventListener("click", () => {
      mine.weeks = (Number(button.dataset.tfWeeks) || null) as WeeksBack;
      repaint();
    });
  }
  for (const empty of wrap.querySelectorAll<HTMLElement>(".wiki-tf-shot")) {
    const key = empty.outerHTML;
    const made = mine.shots.get(key);
    if (made) empty.replaceWith(made);
    else {
      mine.shots.set(key, empty);
      fillShot(empty);
    }
  }
}

function fillShot(button: HTMLElement): void {
  const { src = "", id = "", second = "", seconds = "", title = "" } = button.dataset;
  const slide = { src, id, second: Number(second), title };
  button.append(slidePicture(slide, ""));
  button.addEventListener("click", () => openSlides(slide, button, seconds.split(",").map(Number)));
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
