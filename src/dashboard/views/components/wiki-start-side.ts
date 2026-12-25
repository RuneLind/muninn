/// <reference lib="dom" />
/**
 * The side panel of a wiki's first page: what is new, and for the group `fag`
 * the notes and quiz answers that wait for them. It stands in the reader's side
 * pane, and in the first page itself where the window has no room for the pane.
 * Nothing here runs at import; the shell calls {@link holdStartSide} at boot, before the
 * page list has come, when that list fails, and on each `renderStart`.
 */
import type { OpenNotes } from "../../../wiki/open-notes.ts";
import type { WikiListing } from "./wiki-filter.ts";
import { localIsoDay } from "./wiki-new-since.ts";
import { shownView } from "./wiki-pane-view.ts";
import { quizOverviewHref } from "./wiki-quiz-controller.ts";
import { railLanguage } from "./wiki-rail-lens.ts";
import { newsHtml, notesHtml, quizCounts, quizHtml, SIDE_PANE_HIDDEN_MAX, startSideWords, type Fetched, type WikiStartSide } from "./wiki-start-side-model.ts";

export const START_SIDE_ID = "wikiStartSide";

export interface StartSideDeps {
  withWiki(url: string): string;
  hrefOf(relPath: string): string;
  /** The page list: the first page is shown before it has come, and when it fails. */
  pages(): Fetched<WikiListing[]>;
}

/** The one panel, kept over every redraw. A late answer paints here, never in what stands in the pane now. */
let held: HTMLElement | null = null;
let deps: StartSideDeps;
let notes: Fetched<OpenNotes> = "loading";
let quiz: Fetched<{ waiting: number; picks: number }> = "loading";
let allNotePages = false;
/** Counts the visits: an answer to an earlier one is dropped. */
let visit = 0;

const configured = () => (window as unknown as { __WIKI_START_SIDE__?: WikiStartSide | null }).__WIKI_START_SIDE__ ?? null;
const narrow = () => matchMedia(`(max-width: ${SIDE_PANE_HIDDEN_MAX}px)`);

/** Does this wiki's first page have the panel? */
export const hasStartSide = (): boolean => configured() !== null;

/** Call before the first page is redrawn; the answer puts the panel in its
 *  place, with its focus, and says false on a wiki that has none. */
export function holdStartSide(d: StartSideDeps): () => boolean {
  const side = configured();
  if (!side) return () => false;
  deps = d;
  // Out of the document: another view was shown since, or this is the first one.
  const arriving = !held?.isConnected;
  const focused = held?.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
  const el = (held ??= build(side));
  return () => {
    place();
    if (arriving) fetchWaiting(side);
    paint(side);
    if (focused && el.contains(focused)) focused.focus({ preventScroll: true });
    return true;
  };
}

/** Run `paint`, which puts something above the panel: where the panel stands in the
 *  page and the reader has scrolled down to it, they still see the same of it. */
export function keepingSidePlace(paint: () => void): void {
  const wrap = document.getElementById("articleWrap");
  const top = held?.getBoundingClientRect().top ?? 0;
  const read = !!wrap && !!held && wrap.contains(held) && wrap.scrollTop > 0 && top < wrap.getBoundingClientRect().top + wrap.clientHeight / 2;
  paint();
  if (read && wrap.contains(held)) wrap.scrollTop += held!.getBoundingClientRect().top - top;
}

/** A new page list arrived while the first page stands: what is new may have changed. */
export function refreshStartSide(): void {
  const side = configured();
  if (side && held?.isConnected) paint(side);
}

function build(side: WikiStartSide): HTMLElement {
  const el = document.createElement("div");
  el.id = START_SIDE_ID;
  el.className = "wiki-start-side";
  el.setAttribute("role", "region");
  el.innerHTML = '<section data-side="notes"></section><section data-side="news"></section><section data-side="quiz"></section>';
  el.addEventListener("click", (e) => {
    if (!(e.target as HTMLElement).closest("[data-note-rest]")) return;
    allNotePages = !allNotePages;
    paint(side);
    el.querySelector<HTMLElement>("[data-note-rest]")?.focus({ preventScroll: true });
  });
  narrow().addEventListener("change", () => {
    // `null`: the page list has not come, and no view has been entered.
    if ((shownView() ?? "start") === "start" && el.isConnected) place();
  });
  return el;
}

/** In the side pane; where the pane is hidden, under the areas on the page, or
 *  under what stands there while there is no page list. */
function place(): void {
  const conn = document.getElementById("connBody");
  if (!held || !conn) return;
  const start = narrow().matches ? (document.querySelector("#articleWrap .wiki-start") ?? document.getElementById("articleWrap")) : null;
  if (start) {
    conn.replaceChildren();
    const above = start.querySelector(":scope > #wikiAreasOverview") ?? start.querySelector(":scope > #wikiStartBox") ?? start.querySelector(":scope > .wiki-article-head");
    if (above) above.after(held);
    else start.append(held);
  } else if (held.parentElement !== conn) conn.replaceChildren(held);
}

/** What was last written in a part: an unchanged one keeps its opened lists and its focus. */
const written = new WeakMap<Element, string>();

function paint(side: WikiStartSide): void {
  if (!held) return;
  const lang = railLanguage();
  held.setAttribute("aria-label", startSideWords(lang).region);
  const put = (part: string, html: string) => {
    const el = held!.querySelector<HTMLElement>(`[data-side="${part}"]`)!;
    if (written.get(el) === html) return;
    const open = [...el.querySelectorAll("details[open]")].map((d) => d.getAttribute("data-note-page"));
    el.innerHTML = html;
    written.set(el, html);
    for (const d of el.querySelectorAll("details")) if (open.includes(d.getAttribute("data-note-page"))) d.open = true;
  };
  put("notes", side.openNote ? notesHtml(side.openNote, notes, allNotePages, lang, deps.hrefOf) : "");
  put("news", newsHtml(deps.pages(), localIsoDay(Date.now()), lang, deps.hrefOf));
  put("quiz", side.quiz ? quizHtml(quiz, quizOverviewHref(), lang) : "");
}

/** Asked again on each visit to the first page; the last answer stands meanwhile. */
function fetchWaiting(side: WikiStartSide): void {
  const mine = ++visit;
  const ask = async <T>(path: string, read: (body: Record<string, unknown>) => Fetched<T>, keep: (got: Fetched<T>) => void) => {
    let got: Fetched<T> = "failed";
    try {
      const res = await fetch(deps.withWiki(path));
      if (res.ok) got = read((await res.json()) as Record<string, unknown>);
    } catch {
      /* said in the panel */
    }
    if (mine !== visit) return;
    keep(got);
    paint(side);
  };
  if (side.openNote) {
    void ask<OpenNotes>("/api/wiki/open-notes", (b) => (Array.isArray(b.pages) ? (b as unknown as OpenNotes) : "failed"), (got) => (notes = got));
  }
  if (side.quiz) {
    void ask<{ waiting: number; picks: number }>(
      "/api/wiki/quiz/overview",
      // `loading` and `none`: no quiz to say anything about yet.
      (b) => (b.state === "ok" && Array.isArray(b.questions) ? quizCounts(b.questions) : b.state === "error" ? "failed" : "loading"),
      (got) => (quiz = got),
    );
  }
}

/** Tests only: a new page has no panel yet. */
export function __forgetStartSideForTest(): void {
  held = null;
  notes = quiz = "loading";
  allNotePages = false;
  visit++;
}
