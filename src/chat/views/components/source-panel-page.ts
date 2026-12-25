/// <reference lib="dom" />
/** The page itself beside the answer: the wiki reader in a frame, with the card's sentence marked. */
import type { ShownPlace } from "../../../answer-sources/shown.ts";
import type { KEY_PEEK_ID } from "../../../dashboard/views/components/wiki-key-trace-model.ts";
import { MODAL_SELECTOR } from "../../../dashboard/views/components/wiki-panes.ts";
import { WIKI_LOAD_ERROR_ATTR, WIKI_PANEL_CLASS } from "../../../dashboard/views/components/wiki-panel-mode.ts";
import { pageUrl } from "./source-panel-model.ts";
import { PLACE_MARK_CLASS, clearPlaceMarks, markPlace, scrollToPlace, uncoverPlace } from "./source-place.ts";

/** So long the page has to appear in the frame. */
const PAGE_MS = 15_000;
/** So long the page may still grow after it is shown: pictures, drawings, a new text size. */
const SETTLE_MS = 2_500;
const STEP_MS = 80;
/** Written out, for the module's code would come along with the name. */
const KEY_PEEK: typeof KEY_PEEK_ID = "wikiKeyPeek";
/** What the reader itself closes with Escape. Only some of it says that it took the key. */
const READERS_OWN = `${MODAL_SELECTOR}, #${KEY_PEEK}, .fc-card`;
/** How far a key scrolls, in screens and in pixels. */
const SCROLLS: Record<string, [number, number]> = { PageDown: [0.9, 0], PageUp: [-0.9, 0], ArrowDown: [0, 40], ArrowUp: [0, -40] };

/**
 * What came of opening a page: `changed` is a page without the sentence, `gone`
 * a page the wiki no longer has, `failed` a load that may work the next time,
 * `refused` a frame whose document the browser keeps from us.
 */
export type PageOutcome = "shown" | "changed" | "gone" | "failed" | "refused";

export interface PageFrame {
  show: (place: ShownPlace, title: string, done: (outcome: PageOutcome) => void) => void;
  /** Takes the page away, also one that is still loading. */
  close: () => void;
  /**
   * Tab from `from`, the last control before the frame: to the sentence, or to
   * the article without one, as soon as the page is there. False without a frame.
   */
  enter: (from: HTMLElement) => boolean;
  /** Closes a drawing that is enlarged over the page. */
  closeDrawing: () => boolean;
}

/** `holder` gets the frame. `escape`: an Escape the page has no use for. `leave`: Shift+Tab from the sentence. */
export function pageFrame(holder: HTMLElement, { escape, leave }: { escape: () => void; leave: () => void }): PageFrame {
  let frame: HTMLIFrameElement | null = null;
  let loaded = false;
  let turn = 0;
  /** The page is searched for the sentence. */
  let searched = false;
  /** Tab was pressed here before that. */
  let waits: HTMLElement | null = null;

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

  /** The reader's document. Null while it loads, and when the frame holds something else. */
  function documentOf(): Document | null {
    try {
      const doc = frame?.contentDocument;
      return doc?.body?.classList.contains(WIKI_PANEL_CLASS) ? doc : null;
    } catch {
      return null;
    }
  }

  /** Whether the reader still shows the page the frame was opened for. It can step to another without a load. */
  function atHome(): boolean {
    const doc = documentOf();
    if (!doc) return false;
    const [at, own] = [new URL(doc.URL), new URL(frame!.src)];
    return at.pathname === own.pathname && ["wiki", "relPath", "panel"].every((k) => at.searchParams.get(k) === own.searchParams.get(k));
  }

  /** Where Tab enters: the sentence, by its link when it opens with one. */
  function entry(): HTMLElement | null {
    const article = documentOf()?.querySelector<HTMLElement>("#articleWrap > .wiki-article");
    const mark = article?.querySelector<HTMLElement>(`mark.${PLACE_MARK_CLASS}`);
    return mark?.closest<HTMLElement>("a[href], summary") ?? mark ?? article ?? null;
  }

  function enter(from: HTMLElement): boolean {
    if (!frame) return false;
    const to = searched && entry();
    if (!to) {
      waits = from;
      return true;
    }
    waits = null;
    // -1: Tab in the page finds the links before the sentence too, not only those after it.
    if (!to.matches("a, summary")) to.tabIndex = -1;
    const mark = to.ownerDocument.querySelector<HTMLElement>(`mark.${PLACE_MARK_CLASS}`);
    if (mark) {
      uncoverPlace(mark);
      scrollToPlace(mark);
    }
    to.focus({ preventScroll: true });
    return true;
  }

  function closeDrawing(): boolean {
    const drawing = documentOf()?.querySelector<HTMLDialogElement>("dialog[open]");
    drawing?.close();
    return !!drawing;
  }

  /** The reader's keys that the chat page must hear, and the ones that scroll from outside the part that scrolls. */
  function listen(view: Window): void {
    const doc = view.document;
    const shown = (n: Element) => n.getClientRects().length > 0;
    let layers: Element[] = [];
    // Looked up before the reader's handlers run: what is gone after them took the key. The browser closes a dialog later still.
    view.addEventListener("keydown", (e) => {
      if (e.key === "Escape") layers = [...doc.querySelectorAll(READERS_OWN)].filter(shown);
    }, true);
    view.addEventListener("keydown", (e) => {
      if (e.defaultPrevented) return;
      const at = e.target as HTMLElement;
      if (e.key === "Escape" && !layers.some((n) => n.matches("dialog[open]") || !shown(n))) escape();
      if (e.key === "Tab" && e.shiftKey && at === entry()) {
        e.preventDefault();
        leave();
      }
      const wrap = doc.getElementById("articleWrap");
      const [screens, pixels] = SCROLLS[e.key] ?? [0, 0];
      if (wrap && (screens || pixels) && at !== doc.body && !wrap.contains(at) && !at.closest("input, select, textarea, dialog")) {
        wrap.scrollBy({ top: screens * wrap.clientHeight + pixels });
      }
    });
  }

  // A frame that is only hidden goes on asking the server.
  function close(): void {
    turn++;
    frame?.remove();
    frame = null;
  }

  function show(place: ShownPlace, title: string, done: (outcome: PageOutcome) => void): void {
    const mine = ++turn;
    searched = false;
    waits = null;
    const url = pageUrl(place, true);
    if (!frame || frame.getAttribute("src") !== url || (loaded && !atHome())) {
      // A new element: another address in the old one is a step of the browser's Back.
      frame?.remove();
      loaded = false;
      const next = frame = document.createElement("iframe");
      next.title = title;
      // Without allow-top-navigation: another site that gets into the frame cannot take the whole tab.
      // It is no wall against the reader, which has our own origin and scripts.
      next.setAttribute("sandbox", "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals allow-downloads");
      next.src = url;
      next.addEventListener("load", () => { if (next === frame) loaded = true; });
      holder.append(next);
    }
    const mineFrame = frame;
    const end = (outcome: PageOutcome): void => {
      close();
      done(outcome);
    };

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
        if (article) return;
        if (loaded) return end(mineFrame.contentDocument ? "failed" : "refused");
        if (now - began > PAGE_MS) return end("failed");
        setTimeout(step, STEP_MS);
        return;
      }
      if (!mineFrame.dataset.ready) {
        mineFrame.dataset.ready = "1";
        theme();
        listen(doc.defaultView!);
      }
      // On another page there is nothing to say of this one; the next card loads it again.
      if (!atHome()) return article ? undefined : end("failed");
      const shown = doc.querySelector("#articleWrap > .wiki-article");
      if (!shown) {
        const error = doc.querySelector(`#articleWrap > [${WIKI_LOAD_ERROR_ATTR}]`)?.getAttribute(WIKI_LOAD_ERROR_ATTR);
        if (error || now - began > PAGE_MS) return end(error === "gone" ? "gone" : "failed");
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
        searched = true;
        if (waits && document.activeElement === waits) enter(waits);
      }
      if (marks.length && !touched) scrollToPlace(marks[0]!);
      if (now - found < SETTLE_MS) setTimeout(step, STEP_MS);
    };
    const old = documentOf()?.querySelector("#articleWrap > .wiki-article");
    if (old) clearPlaceMarks(old);
    step();
  }

  return { show, close, enter, closeDrawing };
}
