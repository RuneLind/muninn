/// <reference lib="dom" />
/** The page itself beside the answer: the wiki reader in a frame, with the card's sentence marked. */
import type { ShownPlace } from "../../../answer-sources/shown.ts";
import { WIKI_PANEL_CLASS } from "../../../dashboard/views/components/wiki-panel-mode.ts";
import { pageUrl } from "./source-panel-model.ts";
import { clearPlaceMarks, markPlace, scrollToPlace, uncoverPlace } from "./source-place.ts";

/** So long the reader has to appear in the frame, and then its page. */
const READER_MS = 5_000;
const PAGE_MS = 15_000;
/** So long the page may still grow after it is shown: pictures, drawings, a new text size. */
const SETTLE_MS = 2_500;
const STEP_MS = 80;

export type PageOutcome = "shown" | "changed" | "refused";

export interface PageFrame {
  show: (place: ShownPlace, title: string, done: (outcome: PageOutcome) => void) => void;
  /** Stops a search that is under way. The page stays loaded. */
  stop: () => void;
}

/** `holder` gets the frame; `escape` is called for an Escape the page has no use for. */
export function pageFrame(holder: HTMLElement, escape: () => void): PageFrame {
  let frame: HTMLIFrameElement | null = null;
  let turn = 0;

  // The frame reads the chosen theme when it opens; a change on the chat page reaches it here.
  const root = document.documentElement;
  const theme = () => {
    const inner = documentOf()?.documentElement;
    if (!inner) return;
    for (const name of ["data-theme", "data-palette"]) {
      const value = root.getAttribute(name);
      if (value === null) inner.removeAttribute(name);
      else inner.setAttribute(name, value);
    }
  };
  new MutationObserver(theme).observe(root, { attributes: true, attributeFilter: ["data-theme", "data-palette"] });

  /** The reader's document. Null while it loads, and for good when the server refuses the frame. */
  function documentOf(): Document | null {
    try {
      const doc = frame?.contentDocument;
      return doc?.body?.classList.contains(WIKI_PANEL_CLASS) ? doc : null;
    } catch {
      return null;
    }
  }

  function show(place: ShownPlace, title: string, done: (outcome: PageOutcome) => void): void {
    const mine = ++turn;
    const url = pageUrl(place, true);
    let loaded = false;
    if (!frame || frame.getAttribute("src") !== url || !documentOf()) {
      // A new element: another address in the old one is a step of the browser's Back.
      frame?.remove();
      frame = document.createElement("iframe");
      frame.title = title;
      frame.src = url;
      holder.append(frame);
    }
    const mineFrame = frame;
    mineFrame.addEventListener("load", () => { loaded = true; });

    const began = Date.now();
    let found = 0;
    let marks: HTMLElement[] = [];
    let touched = false;
    let article: Element | null = null;

    const step = (): void => {
      if (mine !== turn) return;
      const doc = documentOf();
      const now = Date.now();
      if (!doc) {
        if (loaded || now - began > READER_MS) return done("refused");
        setTimeout(step, STEP_MS);
        return;
      }
      if (!mineFrame.dataset.ready) {
        mineFrame.dataset.ready = "1";
        theme();
        doc.defaultView!.addEventListener("keydown", (e) => {
          if (e.key === "Escape" && !e.defaultPrevented) escape();
        });
      }
      const shown = doc.querySelector("#articleWrap > .wiki-article");
      if (!shown) {
        const empty = doc.querySelector("#articleWrap > .wiki-empty-state");
        // The page is gone, or the reader could not read it.
        const failed = empty && !/^Loading/.test(empty.textContent!.trim());
        if ((failed && now - began > 1_000) || now - began > PAGE_MS) return done("changed");
        setTimeout(step, STEP_MS);
        return;
      }
      if (!found) {
        found = now;
        for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
          doc.addEventListener(event, () => { touched = true; }, { once: true, capture: true, passive: true });
        }
      }
      // The reader draws the page again when it changes its view.
      if (shown !== article || (marks.length && !marks[0]!.isConnected)) {
        article = shown;
        marks = markPlace(shown, place);
        if (marks.length) uncoverPlace(marks[0]!);
        done(marks.length ? "shown" : "changed");
      }
      if (marks.length && !touched) scrollToPlace(marks[0]!);
      if (now - found < SETTLE_MS) setTimeout(step, STEP_MS);
    };
    const old = documentOf()?.querySelector("#articleWrap > .wiki-article");
    if (old) clearPlaceMarks(old);
    step();
  }

  return { show, stop: () => { turn++; } };
}
