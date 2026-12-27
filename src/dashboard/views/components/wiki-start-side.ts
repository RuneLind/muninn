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
import { holdDrawn } from "./wiki-redraw.ts";
import { newsHtml, notesHtml, quizCounts, quizHtml, SIDE_PANE_HIDDEN_MAX, SIDE_WAIT_MS, startSideWords, type Fetched, type WikiStartSide } from "./wiki-start-side-model.ts";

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
/** An answer: what stands; `late` when it came after the panel was shown; `next`, which each later visit starts with,
 *  the newest that has come, and `asked` the visit it was asked on. A failed one is never kept there. */
interface Waited<T> { now: Fetched<T>; late: boolean; next?: T; asked: number }
const nothingYet = () => ({ now: "loading" as const, late: false, asked: 0 });
let notes: Waited<OpenNotes> = nothingYet();
let quiz: Waited<{ waiting: number; picks: number }> = nothingYet();
let allNotePages = false;
let waitTimer: ReturnType<typeof setTimeout> | undefined;
/** Counts the visits: an answer to an earlier one changes nothing on this one. */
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

/** The page list or its project or Jira filter changed while the first page stands: what is new, or where the links go. */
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
    paint(side, true);
    const again = el.querySelector<HTMLElement>("[data-note-rest]");
    again?.focus({ preventScroll: true });
    // Folded, the page can be shorter than the reader's place in it.
    if (!allNotePages) again?.scrollIntoView({ block: "nearest" });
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
    const above = start.querySelector(":scope > #wikiAreasOverview") ?? start.querySelector(":scope > #wikiStartBox");
    if (above) above.after(held);
    else start.append(held);
  } else if (held.parentElement !== conn) conn.replaceChildren(held);
}

/** What a row or a link of the panel is about: a link in use never becomes one to another page. */
const itemOf = (el: Element) => el.getAttribute("data-side-item") ?? el.getAttribute("data-relpath");

/** What was last written in a part. */
const written = new WeakMap<Element, string>();

/** `anew`: the reader folded or unfolded the notes. With the rows kept, the browser puts the scroll back that
 *  the last fold took away, and the button moves from where it was pressed. */
function paint(side: WikiStartSide, anew = false): void {
  if (!held) return;
  const lang = railLanguage();
  held.setAttribute("aria-label", startSideWords(lang).region);
  const put = (part: string, html: string) => {
    const el = held!.querySelector<HTMLElement>(`[data-side="${part}"]`)!;
    if (written.get(el) === html) return;
    const open = [...el.querySelectorAll("details[open]")].map((d) => d.getAttribute("data-note-page"));
    const at = el.contains(document.activeElement) ? document.activeElement! : null;
    const page = (of: Element) => (of.matches("summary") ? of.parentElement!.getAttribute("data-note-page") : of.getAttribute("data-relpath"));
    const used = at && page(at);
    const now = document.createElement("template");
    now.innerHTML = html;
    for (const d of now.content.querySelectorAll("details")) if (open.includes(d.getAttribute("data-note-page"))) d.open = true;
    // Only what differs changes, so a link in use keeps the focus, and a press that has begun.
    if (anew) el.replaceChildren(now.content);
    else holdDrawn(el, itemOf)(now.content);
    written.set(el, html);
    // One that went to another day, list or place on its line can be a new element.
    if (at && !at.isConnected) [...el.querySelectorAll<HTMLElement>(at.tagName)].find((of) => page(of) === used)?.focus({ preventScroll: true });
  };
  put("notes", side.openNote ? notesHtml(side.openNote, notes.now, allNotePages, lang, deps.hrefOf, notes.late) : "");
  put("news", newsHtml(deps.pages(), localIsoDay(Date.now()), lang, deps.hrefOf));
  put("quiz", side.quiz ? quizHtml(quiz.now, quizOverviewHref(), lang, quiz.late) : "");
}

/** Asked again on each visit to the first page. The panel is shown when the notes and the numbers have come, or after a
 *  short wait; from then on neither moves anything by itself. Who has nothing to wait for never waits. */
function fetchWaiting(side: WikiStartSide): void {
  const mine = ++visit;
  clearTimeout(waitTimer);
  let missing = 0;
  const show = () => {
    clearTimeout(waitTimer);
    held?.classList.remove("waiting");
  };
  const ask = async <T>(path: string, part: Waited<T>, read: (body: Record<string, unknown>) => T | "failed") => {
    if (part.next !== undefined) part.now = part.next;
    else if (part.now === "failed") part.now = "loading";
    part.late = false;
    missing++;
    let got: T | "failed" = "failed";
    try {
      const res = await fetch(deps.withWiki(path));
      if (res.ok) got = read((await res.json()) as Record<string, unknown>);
    } catch {
      /* said in the panel */
    }
    if (got !== "failed" && mine > part.asked) {
      part.next = got;
      part.asked = mine;
    }
    if (mine !== visit) return;
    const shown = !held!.classList.contains("waiting");
    if (!shown || part.now === "loading") {
      part.now = got;
      part.late = shown;
      paint(side);
    }
    if (--missing === 0) show();
  };
  if (side.openNote) void ask<OpenNotes>("/api/wiki/open-notes", notes, (b) => (Array.isArray(b.pages) ? (b as unknown as OpenNotes) : "failed"));
  if (side.quiz) {
    void ask<{ waiting: number; picks: number }>(
      "/api/wiki/quiz/overview",
      quiz,
      // `none`: there is no quiz. `loading` is a failure: nobody has counted yet.
      (b) => (b.state === "ok" && Array.isArray(b.questions) ? quizCounts(b.questions) : b.state === "none" ? { waiting: 0, picks: 0 } : "failed"),
    );
  }
  if (!missing) return;
  held!.classList.add("waiting");
  waitTimer = setTimeout(show, SIDE_WAIT_MS);
}

/** Tests only: a new page has no panel yet. */
export function __forgetStartSideForTest(): void {
  held = null;
  notes = nothingYet();
  quiz = nothingYet();
  allNotePages = false;
  clearTimeout(waitTimer);
  visit++;
}
