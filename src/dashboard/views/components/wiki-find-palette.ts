/**
 * The find palette's DOM half: rank as one types, open a row. Ranking is
 * `wiki-find.ts`; markup and key predicates are `wiki-find-view.ts`.
 *
 * It has two sources (`FindPalettePort.names`). In the reader it opens on `/`
 * or ⌘K (Ctrl-K off a Mac) and ranks the open wiki's list on the spot; the
 * shell wires it with one call, `initFindPalette(port)`. On every other page
 * the header's small piece (`find-box.ts`) has the key and draws the empty
 * box, and `find-box-browser.ts` brings this; the names come from
 * `GET /api/wiki/find-names`, so there the rows on screen can be those of the
 * letters before. `settled()` says if they are, and no key acts on a wiki page
 * until it is true: Enter waits for the answer, and arrows count on to the
 * names that come.
 *
 * The rows, from the top: muninn's own pages (`ownPagesFor`), which the browser
 * has in both cases; what was opened last, while nothing is typed; the names;
 * the slides from videos (`GET /api/slides/search`); Everywhere; and shortcuts
 * (`go`), to places on muninn's own pages or to the search in the texts. One number walks them all (`rowAt`). The panel beside
 * them (`paintSide`) tells about the chosen one, and the tabs (`tab`) say where
 * to look. In the field Tab goes from one tab to the next, and past the last to
 * the buttons.
 *
 * **The dialog root owns every key pressed inside it.** Its keydown handles the
 * palette's own keys and then stops propagation on EVERY keydown it receives,
 * so none of the reader's document-level shortcuts (`]`, `f`, `g`, `t`, the
 * pane ladder's Escape, the header menu's Escape) sees a key typed in the
 * palette. Native typing and activation are untouched. Capture-phase listeners
 * still run first: the graph card's Escape stands aside under `modalOpen`
 * (the palette is `aria-modal`), and the ref-link peek's is never armed,
 * because opening the palette hides any peek.
 *
 * Closing REMOVES the node — opacity or visibility would keep client rects
 * and leave `modalOpen` true — and returns focus to the opener. The shell also
 * closes it on Back/Forward. A page load does NOT close it: the boot's own
 * `?relPath=` load lands after a palette the reader opened while the listing
 * was still in flight, a fact-check reload or a boot heal can land under it
 * too, and every page load the reader starts from inside the palette closes
 * it first (`openRow`).
 *
 * During an IME composition the root still stops every key but acts on none:
 * Enter and Escape belong to the composition there.
 */

import { anchorNow, localDay, type WikiListing } from "./wiki-filter.ts";
import { escHtml as esc } from "./escape.ts";
import { frameWords } from "./wiki-frame-words.ts";
import {
  FIND_LAST_KEY,
  FIND_SLIDES_MAX,
  FIND_TABS,
  applySeriesChip,
  drawnResult,
  everywhereRequestQuery,
  findLogBody,
  hasNames,
  hasSlides,
  inFindTab,
  ownPagesFor,
  parseFindLast,
  rankFind,
  slideKey,
  withFindLast,
  type DrawnPage,
  type DrawnResult,
  type DrawnRow,
  type DrawnSlide,
  type FindLast,
  type FindLists,
  type FindLogOpened,
  type FindNamesResponse,
  type FindTab,
  type OwnPage,
} from "./wiki-find.ts";
import {
  FIND_ANYWHERE_FAILED,
  FIND_ANYWHERE_FILTERED_NOTE,
  FIND_ANYWHERE_UNREAD,
  FIND_EVERY_ID,
  FIND_ID,
  FIND_INPUT_ID,
  FIND_EVERY_FILTERED_NOTE,
  FIND_LIST_ID,
  FIND_LISTS_ID,
  FIND_READ_ID,
  FIND_SCRIM_ID,
  FIND_SIDE_ID,
  FIND_SLIDES_ID,
  NAV_FIND_ID,
  drawnSlides,
  everywhereHref,
  everywherePlan,
  everywhereRows,
  everywhereView,
  findEverywhereHtml,
  findFailedHtml,
  findFurther,
  findGoHtml,
  findGoPages,
  findLastHtml,
  findListHtml,
  findListsText,
  findLoadingHtml,
  findOwnHtml,
  findPageKey,
  findPaletteHtml,
  findRowId,
  findSideHtml,
  findSlidesHtml,
  isFindToggleKey,
  isMacPlatform,
  localReasons,
  pageFound,
  shownSlides,
  slidesPlan,
  slideWords,
  type FindEverywhereState,
  type FindEverywhereView,
  type FindSide,
  type FindSlidesState,
  type FoundPage,
} from "./wiki-find-view.ts";
import type { FindEverywhereResponse } from "../../../wiki/find-everywhere.ts";
import type { SlideSearchAnswer } from "./slide-search-answer.ts";
import { closeNavMenu, modalOpen, navMenuOpen, readerKeyEventOf, readerKeyRefused } from "./wiki-panes.ts";

/** Where the names come from. */
export type FindNames =
  | {
      /** The reader: the open wiki's list, ranked here. */
      from: "listing";
      /** The listing the rail holds. */
      getPages(): readonly WikiListing[];
      /** Has the first listing arrived — or did the boot request for it fail? */
      listingState(): FindListingState;
      /** The open page's `near` map, `{}` when no page is open. */
      getNear(): Record<string, number>;
      /** The listing's scan instant, for `anchorNow`. */
      getScannedAt(): number | null;
    }
  /** Any other page: `GET /api/wiki/find-names`, over all the wikis. */
  | { from: "server" };

/** What the palette needs from the page it is on. */
export interface FindPalettePort {
  names: FindNames;
  /** The reader opens its wiki's pages in place, with one of the slides open when there is a `slide` (its second).
   *  Elsewhere every row loads its own address. */
  openPage?(wiki: string, relPath: string, slide?: number): void;
  /** The page's shareable URL (new-tab opens). */
  hrefFor(wiki: string, relPath: string): string;
  /** Called as the palette opens — hides any hover peek. */
  onOpen(): void;
  /** In the reader the name Everywhere rows carry for this ROOT
   *  (`__WIKI_FIND_ROWS__`, which differs from the registry name
   *  `__WIKI_FIND_SELF__` on aliased roots): rows carrying it are deduped
   *  against the local rows and open in place. On another page the wiki the
   *  browser opened last, or "". */
  selfWiki(): string;
  /** Is `GET /api/wiki/find-everywhere` served here? False on the read slice. */
  everywhere(): boolean;
  /** Muninn's own pages, without the one this is. None on the read slice. */
  ownPages(): readonly OwnPage[];
}

export type FindListingState = "loading" | "ready" | "failed";

/** Debounce between a keystroke and a re-rank. */
export const FIND_DEBOUNCE_MS = 120;
/** Debounce between a keystroke and the Everywhere fetch. */
export const FIND_EVERY_DEBOUNCE_MS = 250;
/** Debounce between a keystroke and the look on the slides, which takes muninn a few milliseconds. */
export const FIND_SLIDES_DEBOUNCE_MS = 120;
/** How long the choice rests on a row before the server is asked about its page. */
export const FIND_ABOUT_DEBOUNCE_MS = 80;
/** How soon the box asks the same question again while the server reads the wikis: after the pause and one read
 *  (`REFRESH_PAUSE_MS`), sooner when some have never been read, and then at this pace. */
export const FIND_AGAIN_FIRST_MS = 6000;
export const FIND_AGAIN_LOADING_MS = 1000;
export const FIND_AGAIN_MS = 3000;
export const FIND_AGAIN_MAX = 5;

/** The shortcuts' container: their numbers change when rows come above them. */
const FIND_GO_ID = "wikiFindGo";

let port: FindPalettePort | null = null;
let opener: HTMLElement | null = null;
/** The names on screen. */
let result: DrawnResult | null = null;
/** The same in one row, muninn's own pages and what was opened last above them, and the shortcuts below. */
let localRows: DrawnRow[] = [];
let own: OwnPage[] = [];
let last: FindLast[] = [];
let go: OwnPage[] = [];
let tab: FindTab = "all";
/** Has the reader chosen the row? A shortcut that was only on top because nothing else had come gives way. */
let chosen = false;
/** Has an arrow been pressed, also on a row that stands alone, where there is nothing to choose? */
let arrowed = false;
/** Where the mouse was: a list that moves under a mouse that lies still chooses nothing. */
let mouse = "";
/** The selected row. While the names are on their way (`settled()`) arrows count on from here, also past the rows on
 *  screen, and the answer brings it back to its last name (`askNames`). */
let active = 0;
/** The listing state the open palette last painted. */
let shownState: FindListingState = "loading";
let debounce: ReturnType<typeof setTimeout> | null = null;
/** The latest Everywhere fetch, keyed on the free text it asked for. */
let every: FindEverywhereState | null = null;
/** The last answer that landed (done or failed): what a cancelled pending
 *  fetch falls back to. */
let everySettled: FindEverywhereState | null = null;
/** The Everywhere rows on screen: fused rows not shown as a local row. */
let everyShown: FoundPage[] = [];
let everyTimer: ReturnType<typeof setTimeout> | null = null;
let everyCtrl: AbortController | null = null;
/** The latest look on the slides. */
let slides: FindSlidesState | null = null;
/** The slides on screen. */
let slidesShown: DrawnSlide[] = [];
let slidesTimer: ReturnType<typeof setTimeout> | null = null;
let slidesCtrl: AbortController | null = null;
/** Enter was pressed while the slides were on their way and nothing else was found. */
let slidesEnter = false;
/** The slides' markup on screen: the same again would load every picture anew. */
let slidesPainted = "";
/** The text the rows on screen were ranked for; the query log records it
 *  beside the box's text, since the two differ inside the re-rank debounce. */
let shownQ = "";
/** What the server told about a page whose row does not say all, and how new the lists were that the box knew of when it asked. */
const cards = new Map<string, DrawnPage & { age: string }>();
/** The page that is asked about now: the one the choice rests on. */
let asking: { key: string; stop: AbortController } | null = null;
/** This palette opening, for the query log. */
let findSession = "";
/** What the server was asked last, and what it answered (`names.from` "server"). */
const server = {
  ctrl: null as AbortController | null,
  /** The question `result` is the answer to, or that got no answer: the tab and the text. Only one for names (`asksNames`). */
  answered: null as string | null,
  /** How new the lists were that `result` was found in ({@link listsAge}); empty when there was no answer. */
  namesAge: "",
  failed: false,
  /** «Read them again» got no answer. */
  unread: false,
  /** «Read them again» has had no answer yet, also when its request was stopped. */
  readSent: false,
  lists: null as FindLists | null,
  /** The question Enter was pressed for before its answer had come. */
  enterFor: null as string | null,
  again: null as ReturnType<typeof setTimeout> | null,
  agains: 0,
};
const mac = typeof navigator !== "undefined" && isMacPlatform(navigator.platform || navigator.userAgent || "");

export function isFindOpen(): boolean {
  return !!document.getElementById(FIND_SCRIM_ID);
}

function input(): HTMLInputElement | null {
  return document.getElementById(FIND_INPUT_ID) as HTMLInputElement | null;
}

const typed = (): string => (input()?.value ?? "").trim();
const anywhere = (): boolean => port?.names.from === "server";
/** What the server is asked: the same letters in another tab are another question. */
const question = (): string => `${tab}\n${typed()}`;

/** Are there names to ask for? With nothing typed, among the slides and among muninn's own pages, the server only says how old the lists are. */
const asksNames = (): boolean => typed() !== "" && hasNames(tab);
const listsAge = (l: FindLists): string => `${l.at} ${l.loading}`;

/** Do the names on screen belong to what is typed? In the reader a key ranks them on the spot (`flushPending`). */
function settled(): boolean {
  return !anywhere() || !asksNames() || server.answered === question();
}

/** The selected row, or -1 while the rows below muninn's own belong to the letters before. */
const shownActive = (): number => (settled() || active < own.length ? active : -1);

const wikiOf = (r: DrawnRow): string => r.page.wiki ?? port?.selfWiki() ?? "";

/** What the reader's list lacks of a ranked page: its wiki, its first line once that has come, and the page that replaced it. */
function moreOf(p: WikiListing): { page: { wiki: string; desc?: string }; next?: WikiListing } {
  const wiki = port?.selfWiki() ?? "", key = p.parent?.toLowerCase();
  const next = p.pairedBy === "superseded" && port?.names.from === "listing" ? port.names.getPages().find((x) => x.relPath.toLowerCase() === key) : undefined;
  return { page: { wiki, desc: cards.get(findPageKey(wiki, p.relPath))?.about }, next };
}

/** Row `i` as the query log names it; null when there is no such row. */
function rowAt(i: number): FindLogOpened | null {
  if (i < own.length) return own[i] ? pathOf("page", own[i]!, i) : null;
  let n = i - own.length;
  const l = last[n];
  if (l) return "own" in l ? pathOf("page", l.own, n) : "slide" in l ? slideOf(l.slide, n) : { section: "last", wiki: l.page.wiki, relPath: l.page.relPath, rank: n };
  n -= last.length;
  const local = localRows[n];
  if (local) return { section: "local", wiki: wikiOf(local), relPath: local.page.relPath, rank: n };
  n -= localRows.length;
  const s = slidesShown[n];
  if (s) return slideOf(s, n);
  n -= slidesShown.length;
  const r = everyShown[n];
  if (r) return { section: "everywhere", wiki: r.wiki, relPath: r.relPath, rank: n };
  n -= everyShown.length;
  return go[n] ? pathOf("go", go[n]!, n) : null;
}

/** The log gets the path alone: what is searched for stands in the line already. */
const pathOf = (section: "page" | "go", p: OwnPage, rank: number): FindLogOpened => ({ section, href: new URL(p.href, location.origin).pathname, rank });

const slideOf = (s: DrawnSlide, rank: number): FindLogOpened => ({ section: "slide", slide: slideKey(s), rank });

/** The slide at row `i`. */
function slideAt(i: number): DrawnSlide | null {
  const l = last[i - own.length];
  return l ? ("slide" in l ? l.slide : null) : slidesShown[i - slidesStart()] ?? null;
}

/** One of muninn's own pages or a shortcut, at row `i`. */
function ownAt(i: number): OwnPage | null {
  const l = last[i - own.length];
  return own[i] ?? (l ? ("own" in l ? l.own : null) : go[i - goStart()] ?? null);
}

/** The wiki page at row `i`, as it is drawn. */
function pageAt(i: number): DrawnPage | null {
  const l = last[i - own.length], n = i - own.length - last.length;
  if (l) return "page" in l ? l.page : null;
  const found = everyShown[i - everyStart()];
  return localRows[n]?.page ?? (found ? pageFound(found) : null);
}

/** A row's identity across repaints: its wiki and relPath, or the address of
 *  one of muninn's own. Its index moves when rows arrive ahead of it or a row
 *  is deduped into the names. */
function rowIdentity(i: number): string | null {
  const r = rowAt(i);
  return r && ("href" in r ? `${r.section} ${ownAt(i)!.href}` : "slide" in r ? r.slide : findPageKey(r.wiki, r.relPath));
}

function indexOfIdentity(id: string | null): number {
  if (id === null) return -1;
  for (let i = 0; i < rowCount(); i++) if (rowIdentity(i) === id) return i;
  return -1;
}

/** What has the focus before a repaint, when that is a row or a series chip: a repaint makes both anew. */
type Focused = { row: string | null } | { chip: string } | null;

function focused(): Focused {
  const f = document.activeElement;
  if (!f?.closest(`#${FIND_ID}`)) return null;
  const chip = f.getAttribute("data-find-chip");
  if (chip !== null) return { chip };
  return f.hasAttribute("data-find-row") ? { row: rowIdentity(Number(f.getAttribute("data-find-row"))) } : null;
}

/** After a repaint: the same row or chip has the focus again, or the field has, never `<body>`: no key
 *  pressed there comes to the palette, so neither Escape nor ⌘K would close it. */
function refocus(was: Focused): void {
  if (!was) return;
  const el = "chip" in was
    ? [...document.querySelectorAll<HTMLElement>(`#${FIND_SIDE_ID} [data-find-chip]`)].find((c) => c.getAttribute("data-find-chip") === was.chip)
    : document.getElementById(findRowId(indexOfIdentity(was.row)));
  (el ?? input())?.focus({ preventScroll: true });
}

/** After a repaint: the same row stays selected. */
function reselect(was: string | null): void {
  // The number is a place among names that have not come.
  if (!settled()) return syncActive(false);
  const a = !chosen && was?.startsWith("go ") ? 0 : indexOfIdentity(was);
  active = a >= 0 ? a : active < rowCount() ? active : 0;
  syncActive(false);
}

/** The reader's own address for this wiki's page, and the plain one for another's. */
function hrefOf(p: DrawnPage): string {
  const self = port!.selfWiki(), wiki = p.wiki ?? self;
  return wiki === self ? port!.hrefFor(wiki, p.relPath) : everywhereHref(wiki, p.relPath);
}
/** The wiki whose name its rows do not carry: the reader's own. Elsewhere every row says its wiki. */
const unnamed = (): string => (anywhere() ? "" : (port?.selfWiki() ?? ""));

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** The rows of a box with nothing typed. */
function startRows(): void {
  const pages = port!.ownPages();
  own = tab === "own" ? [...pages] : [];
  last = parseFindLast(stored(FIND_LAST_KEY)).filter((l) =>
    "own" in l ? tab === "all" && pages.some((p) => p.href === l.own.href) : "slide" in l ? tab === "all" || tab === "slides" : inFindTab(l.page.type, tab),
  );
  last = last.map((l) => ("own" in l ? { own: pages.find((p) => p.href === l.own.href)! } : l));
  // Not the page one is on: Enter in an empty box goes back to the one before.
  const at = new URLSearchParams(location.search);
  last = last.filter((l) => !("page" in l) || location.pathname !== "/wiki" || l.page.wiki !== port!.selfWiki() || l.page.relPath !== at.get("relPath"));
  // The read slice opens no other wiki's page.
  if (!port!.everywhere()) last = last.filter((l) => "page" in l && l.page.wiki === port!.selfWiki());
  go = tab === "all" ? findGoPages(pages, { wiki: port!.selfWiki(), bot: stored("muninn-selected-bot") ?? "", today: localDay(new Date()) }) : [];
}

function render(keep = false): void {
  if (!port) return;
  const box = input();
  const list = document.getElementById(FIND_LIST_ID);
  if (!box || !list) return;
  const hadFocus = focused();
  const selected = keep ? rowIdentity(active) : null;
  const query = box.value, empty = !query.trim(), names = port.names;
  slidesShown = shownSlides(slides, tab);
  if (empty) startRows();
  else {
    last = [];
    own = tab === "all" || tab === "own" ? ownPagesFor(query, port.ownPages(), tab === "own" ? Infinity : undefined) : [];
    go = further();
  }
  if (names.from === "listing") shownState = names.listingState();
  let localHtml = "";
  if (empty || !hasNames(tab)) {
    // Among the slides and muninn's own pages the names are kept for when one goes back to their tab.
    if (empty) result = null;
    shownQ = query;
    if (!empty && tab === "own" && !own.length) localHtml = `<div class="wiki-find-empty">${frameWords().findNoOwn}</div>`;
    // Nothing to find yet: the listing may be why.
    else if (empty && hasNames(tab) && names.from === "listing" && shownState !== "ready") localHtml = shownState === "failed" ? findFailedHtml() : findLoadingHtml();
  } else if (names.from === "server") {
    // The rows of the letters before stay, dimmed, until the answer comes.
    shownQ = settled() ? query : (server.answered?.split("\n")[1] ?? "");
    localHtml = settled() && server.failed ? `<div class="wiki-find-empty">${FIND_ANYWHERE_FAILED}</div>` : result ? listHtml(result, query) : findLoadingHtml();
  } else {
    shownQ = query;
    // No listing yet (or it failed): Everywhere is the fallback list.
    const now = anchorNow(Date.now(), names.getScannedAt());
    result = shownState === "ready" ? drawnResult(rankFind(names.getPages(), query, { near: names.getNear(), now, tab }), now, moreOf) : null;
    localHtml = result ? listHtml(result, query) : shownState === "failed" ? findFailedHtml() : findLoadingHtml();
  }
  if (anywhere()) paintLists();
  localRows = !hasNames(tab) ? [] : (result?.groups.flatMap((g) => g.rows) ?? []);
  const view = currentView();
  everyShown = shownRows(view);
  if (active >= rowCount()) active = 0;
  list.innerHTML =
    findOwnHtml(own, query, active) +
    findLastHtml(last, active, hrefOf, unnamed()) +
    `<div class="wiki-find-names${settled() ? "" : " waiting"}">${localHtml}</div>` +
    `<div id="${FIND_SLIDES_ID}">${(slidesPainted = slidesHtml())}</div>` +
    `<div id="${FIND_EVERY_ID}">${everyHtml(view)}</div>` +
    `<div id="${FIND_GO_ID}">${goHtml()}</div>` +
    (empty && hasNames(tab) ? `<div class="wiki-find-more">${esc(frameWords().findFilters)}</div>` : "");
  if (keep) reselect(selected);
  else syncActive();
  refocus(hadFocus);
}

/** Under one of muninn's own pages «no page fits» would be read as about that. */
function listHtml(r: DrawnResult, query: string): string {
  return own.length && !r.groups.length ? "" : findListHtml(r, query, shownActive(), hrefOf, own.length, unnamed());
}

/** Where to look on for what is typed: the slides that there was no room for come first. */
const further = (): OwnPage[] => (tab === "own" ? [] : findFurther(port!.ownPages(), input()?.value ?? "", slidesShown.length > 0 && slides?.status === "done" && slides.videos > slidesShown.length));

/** Without the chosen row, which `syncActive` marks: so the markup is the same while the choice moves. */
const slidesHtml = (): string => (tab === "slides" && !typed() && last.length ? "" : findSlidesHtml(slides, tab, input()?.value ?? "", slidesStart(), -1));

const goHtml = (): string => findGoHtml(go, shownActive(), goStart(), typed() !== "");

function everyHtml(view: FindEverywhereView | null): string {
  return findEverywhereHtml(view, everyShown, everyStart(), shownActive(), unnamed(), anywhere() ? FIND_ANYWHERE_FILTERED_NOTE : FIND_EVERY_FILTERED_NOTE);
}

/** The section's view for the query in the box. */
function currentView(): FindEverywhereView | null {
  return !hasNames(tab) ? null : everywhereView(everywherePlan(input()?.value ?? "", !!port?.everywhere()), every);
}

/** The Everywhere rows on screen: fused rows not shown as a local row. */
function shownRows(view: FindEverywhereView | null): FoundPage[] {
  return view?.kind === "done" ? everywhereRows(view.data, new Set(localRows.map((r) => findPageKey(wikiOf(r), r.page.relPath))), tab) : [];
}

const slidesStart = (): number => own.length + last.length + localRows.length;
const everyStart = (): number => slidesStart() + slidesShown.length;
const goStart = (): number => everyStart() + everyShown.length;

/** Every row: what the arrow keys walk. */
function rowCount(): number {
  return goStart() + go.length;
}

/** The panel, about the chosen row. */
function paintSide(): void {
  const side = document.getElementById(FIND_SIDE_ID);
  if (!side || !port) return;
  const on = shownActive(), slide = on < 0 ? null : slideAt(on), page = on < 0 ? null : pageAt(on), place = on < 0 || page ? null : ownAt(on);
  let what: FindSide | null = null, about: { wiki: string; relPath: string; key: string } | null = null;
  if (slide) what = { slide, words: slideWords(typed()) };
  else if (page) {
    const wiki = page.wiki ?? port.selfWiki(), key = findPageKey(wiki, page.relPath), view = currentView();
    const opened = on < own.length + last.length, told = asTold(on, page, key);
    const elsewhere = !anywhere() && wiki !== port.selfWiki();
    const chip = result?.chips.find((c) => c.token === page.series?.token);
    what = { page: told, terms: result?.terms ?? [], found: view?.kind === "done" ? localReasons(view.data).get(key) : undefined, inSeries: chip?.count ?? null, foreign: elsewhere || on >= everyStart(), elsewhere };
    if (opened || (!told.about && !anywhere())) about = { wiki, relPath: page.relPath, key };
  } else if (place) what = { own: place, go: on >= goStart() };
  askCard(about);
  const html = findSideHtml(what);
  // The same again would take a scrolled panel back to its top.
  if (side.innerHTML === html) return;
  const was = side.contains(document.activeElement) ? focused() : null;
  side.innerHTML = html;
  refocus(was);
}

/** The page of row `on` with what the server has told about it. A row under «Opened last» is from when the page was opened, so
 *  there the server's word takes its place; of any other row only the first line is missing, in the reader's list. */
function asTold(on: number, page: DrawnPage, key: string): DrawnPage {
  const card = cards.get(key);
  if (!card) return page;
  return on < own.length + last.length ? { ...card, wiki: page.wiki } : { ...page, about: page.about ?? card.about };
}

/** What the row of a page does not say, when the choice has rested on it. One page at a time: another choice, or none, lets go of the
 *  question. A page the server does not know is asked about again the next time the panel is drawn for it. */
function askCard(page: { wiki: string; relPath: string; key: string } | null): void {
  const key = page?.key, age = (): string => (server.lists ? listsAge(server.lists) : "");
  if (asking && asking.key === key) return;
  asking?.stop.abort();
  asking = null;
  if (!page || !page.wiki || !port?.everywhere() || cards.get(page.key)?.age === age()) return;
  const mine = (asking = { key: page.key, stop: new AbortController() }), { signal } = mine.stop;
  setTimeout(async () => {
    // In a box just opened the first answer tells how new the lists are, and draws the panel again.
    if (asking === mine && !server.lists && server.ctrl) asking = null;
    if (asking !== mine) return;
    const known = age();
    let card: DrawnPage | null = null;
    try {
      const res = await fetch(`/api/wiki/find-card?${new URLSearchParams({ wiki: page.wiki, relPath: page.relPath })}`, { signal });
      if (res.ok) card = ((await res.json()) as { page: DrawnPage }).page;
    } catch {
      /* the row says what it says */
    }
    // Another page's question may be on its way by now.
    if (asking !== mine) return;
    asking = null;
    if (!card) return;
    cards.set(page.key, { ...card, age: known });
    paintSide();
  }, FIND_ABOUT_DEBOUNCE_MS);
}

/**
 * Paint what is below the names, when the slides or Everywhere have come. The local rows
 * stay in place, and the rows further down get new numbers. These rows are new
 * nodes, so the selection moves to its row by identity (wiki + relPath), and a
 * focused row's focus is restored by identity — never dropped to `<body>` (a
 * whole-list repaint under a Tab-focused row did that, the #639 finding).
 */
function paintBelow(): void {
  const box = document.getElementById(FIND_EVERY_ID), shots = document.getElementById(FIND_SLIDES_ID);
  if (!port || !box || !shots) return;
  const hadFocus = focused();
  const selected = rowIdentity(active);
  const view = currentView();
  slidesShown = shownSlides(slides, tab);
  everyShown = shownRows(view);
  if (typed()) go = further();
  const html = slidesHtml();
  if (html !== slidesPainted) shots.innerHTML = slidesPainted = html;
  box.innerHTML = everyHtml(view);
  document.getElementById(FIND_GO_ID)!.innerHTML = goHtml();
  // The selection follows its row, aria-activedescendant follows the
  // selection, and a focused row keeps focus — no scroll on the way.
  reselect(selected);
  refocus(hadFocus);
}

function cancelEverywhere(): void {
  if (everyTimer) clearTimeout(everyTimer);
  everyTimer = null;
  everyCtrl?.abort();
  everyCtrl = null;
}

/**
 * On a query change. The fetch is keyed on the free text: an edit that keeps
 * it (a filter token, a trailing space, a chip) keeps the fetch in flight and
 * the rows on screen, and only the dedupe re-runs. A filter suppresses the
 * section without dropping what was fetched, but a fetch still waiting on its
 * debounce is cancelled and the last answer kept; free text typed under a
 * filter is not fetched. Free text that returns to the last answer's key
 * reuses that answer instead of asking again.
 */
function updateEverywhere(): void {
  const query = input()?.value ?? "";
  // On the slides and among muninn's own pages it is not shown, so it is not asked.
  const plan = everywherePlan(query, !!port?.everywhere() && hasNames(tab));
  if (plan.kind === "fetch" && every?.key !== plan.key && everySettled?.key === plan.key && everySettled.status === "done") {
    // Back to the free text of the last answer (`felles t…` → `felles type:`):
    // reuse it rather than ask again. A failed answer is asked again.
    cancelEverywhere();
    every = everySettled;
  } else if (plan.kind === "fetch" && every?.key !== plan.key) {
    cancelEverywhere();
    every = { key: plan.key, status: "pending" };
    const key = plan.key;
    // The free words: filters out, `#12` kept a hard number for the text leg
    // (its remote form is the key), and quoted where the server's parse
    // would otherwise read a filter or a number.
    const q = everywhereRequestQuery(query);
    everyTimer = setTimeout(() => {
      everyTimer = null;
      void fetchEverywhere(key, q);
    }, FIND_EVERY_DEBOUNCE_MS);
  } else if (plan.kind === "filtered" && everyTimer) {
    cancelEverywhere();
    every = everySettled;
  } else if (plan.kind === "off") {
    cancelEverywhere();
    every = null;
  }
  paintBelow();
}

function cancelSlides(): void {
  if (slidesTimer) clearTimeout(slidesTimer);
  slidesTimer = null;
  slidesCtrl?.abort();
  slidesCtrl = null;
}

/** On a query change, or in another tab. The same words keep the answer they have, unless it failed. */
function updateSlides(): void {
  slidesEnter = false;
  const key = port?.everywhere() ? slidesPlan(input()?.value ?? "", tab) : null;
  if (key !== null && slides?.key === key && slides.status !== "failed") return;
  // The answer is there for the way back to a tab with slides.
  if (!hasSlides(tab)) return;
  cancelSlides();
  slides = key === null ? null : { key, status: "pending" };
  if (key !== null) slidesTimer = setTimeout(() => {
    slidesTimer = null;
    void fetchSlides(key);
  }, FIND_SLIDES_DEBOUNCE_MS);
}

async function fetchSlides(key: string): Promise<void> {
  const ctrl = new AbortController();
  slidesCtrl = ctrl;
  let next: FindSlidesState = { key, status: "failed" };
  try {
    const res = await fetch(`/api/slides/search?${new URLSearchParams({ for: "box", n: String(FIND_SLIDES_MAX), q: key })}`, { signal: ctrl.signal });
    if (res.ok) {
      const answer = (await res.json()) as SlideSearchAnswer;
      next = { key, status: "done", slides: drawnSlides(answer, key), videos: answer.videos };
    }
  } catch {
    /* said in the box */
  }
  if (ctrl.signal.aborted || slidesCtrl !== ctrl) return;
  slidesCtrl = null;
  slides = next;
  paintBelow();
  const enter = slidesEnter;
  slidesEnter = false;
  // The first row found by the words: a page whose name came meanwhile stands over the slides.
  if (enter && slidesShown.length) openRow(own.length, false);
}

/** Both of what is looked for below the names, painted once. */
function updateBelow(): void {
  updateSlides();
  updateEverywhere();
}

async function fetchEverywhere(key: string, q: string): Promise<void> {
  const ctrl = new AbortController();
  everyCtrl = ctrl;
  let next: FindEverywhereState;
  try {
    const res = await fetch(`/api/wiki/find-everywhere?q=${encodeURIComponent(q)}${anywhere() ? "&lists=last" : ""}`, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    next = { key, status: "done", data: (await res.json()) as FindEverywhereResponse };
  } catch {
    if (ctrl.signal.aborted) return;
    next = { key, status: "failed" };
  }
  // A newer free text aborted this fetch or replaced it: drop the answer.
  if (ctrl.signal.aborted || everyCtrl !== ctrl || every?.key !== key) return;
  everyCtrl = null;
  every = next;
  everySettled = next;
  paintBelow();
}

function syncActive(scroll = true): void {
  const box = input();
  if (!box) return;
  const on = shownActive();
  if (!rowCount() || on < 0) box.removeAttribute("aria-activedescendant");
  else box.setAttribute("aria-activedescendant", findRowId(on));
  document.querySelectorAll<HTMLElement>(`#${FIND_LIST_ID} .wiki-find-row`).forEach((el) => {
    const is = Number(el.getAttribute("data-find-row")) === on;
    el.classList.toggle("active", is);
    el.setAttribute("aria-selected", String(is));
    if (is && scroll) el.scrollIntoView({ block: "nearest" });
  });
  // The heading above the first row comes into sight with it.
  if (on === 0 && scroll) document.getElementById(FIND_LIST_ID)!.scrollTop = 0;
  paintSide();
}

// ── The names from the server ─────────────────────────────────────────────

function paintLists(): void {
  const line = document.getElementById(FIND_LISTS_ID);
  const read = document.getElementById(FIND_READ_ID);
  if (!line || !read) return;
  const text = server.lists ? (server.unread ? FIND_ANYWHERE_UNREAD : "") + findListsText(server.lists, Date.now()) : "";
  // The same words again would be read out again.
  if (line.textContent !== text) line.textContent = text;
  read.hidden = !server.lists;
}

function stopAsking(): void {
  server.ctrl?.abort();
  server.ctrl = null;
  if (server.again) clearTimeout(server.again);
  server.again = null;
}

/**
 * Ask for the names of what is typed. `again` is the same question once more,
 * while the server reads the wikis: its rows come in under the choice made,
 * and it opens nothing but for an Enter that waits. `read` also asks for that read.
 */
async function askNames(how: "typed" | "again" | "read"): Promise<void> {
  if (!port) return;
  stopAsking();
  const q = typed(), asked = question();
  const ctrl = new AbortController();
  server.ctrl = ctrl;
  if (how !== "again") server.agains = 0;
  // The reader's choice since the Enter.
  if (how === "read") {
    server.enterFor = null;
    server.readSent = true;
  }
  const params = new URLSearchParams({ q, wiki: port.selfWiki() });
  if (tab !== "all") params.set("tab", tab);
  if (how !== "typed") params.set(how, "1");
  let answer: FindNamesResponse | null = null;
  try {
    const res = await fetch(`/api/wiki/find-names?${params}`, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    answer = (await res.json()) as FindNamesResponse;
  } catch {
    /* said in the box */
  }
  if (server.ctrl !== ctrl || !isFindOpen()) return;
  server.ctrl = null;
  // One more letter stops the question before it, but the letters of a composition come without one.
  if (asked !== question()) return;
  const waited = !settled();
  // «Read them again» without an answer is said until muninn answers again.
  server.unread = !answer && (server.readSent || server.unread);
  server.readSent = false;
  if (answer) server.lists = answer.lists;
  // Without names to ask for, those of the tab one left are kept with the words they are for.
  if (asksNames() && (answer || how === "typed" || waited)) {
    result = answer;
    server.failed = !answer;
    server.answered = asked;
    server.namesAge = answer ? listsAge(answer.lists) : "";
  }
  if (how === "typed" || waited) {
    const names = result?.groups.reduce((n, g) => n + g.rows.length, 0) ?? 0;
    active = waited ? Math.min(active, Math.max(own.length + names - 1, 0)) : 0;
    // Arrows pressed before the answer have chosen no row when there is none.
    if (waited && !own.length && !names) chosen = false;
    render();
  } else render(true);
  // An Enter waits for the first answer to come, also when that is to another question than its own.
  const enter = server.enterFor === asked;
  server.enterFor = null;
  // With a wiki that has not been read yet the right page may be in that one.
  if (enter && !answer?.lists.loading.length) {
    if (localRows.length || slideAt(active)) return openRow(active, false);
    slidesEnter = slides?.status === "pending";
  }
  askAgainLater(how === "read");
}

/** While the server reads the wikis, the same question once more. */
function askAgainLater(reading: boolean): void {
  const l = server.lists;
  if (!l || (!l.reading && !l.loading.length) || server.agains >= FIND_AGAIN_MAX) return;
  const first = l.loading.length ? FIND_AGAIN_LOADING_MS : reading ? FIND_AGAIN_MS : FIND_AGAIN_FIRST_MS;
  server.again = setTimeout(() => {
    server.again = null;
    server.agains++;
    void askNames("again");
  }, server.agains ? FIND_AGAIN_MS : first);
}

/** Enter outside the reader, before the rows belong to what is typed: it waits for the answer to exactly that. */
function enterWaits(): void {
  server.enterFor = question();
  if (!debounce && server.ctrl) return;
  if (debounce) clearTimeout(debounce);
  debounce = null;
  void askNames("typed");
}

/** Rank a query change the debounce still holds, NOW, from the top row —
 *  so a key pressed inside the debounce acts on the fresh results. */
function flushPending(): void {
  if (!debounce || anywhere()) return;
  clearTimeout(debounce);
  debounce = null;
  toTop();
  render();
}

/**
 * Repaint an open palette that is still showing "Loading" or the failure line
 * — the shell calls it whenever the listing arrives or its boot request fails.
 * A palette already showing rows is left alone: a background adoption (focus
 * refetch, heartbeat) would otherwise move the rows under the reader's eyes.
 * Its rows re-rank over the new listing on the next keystroke.
 */
export function refreshFind(): void {
  if (anywhere()) return;
  // `keep`: the rows arrive ahead of the Everywhere rows the reader may have
  // selected or focused; both follow their row by identity.
  if (isFindOpen() && shownState !== "ready") render(true);
}

function scheduleRender(how: "typed" | "again" = "typed"): void {
  if (debounce) clearTimeout(debounce);
  debounce = setTimeout(() => {
    debounce = null;
    if (anywhere()) return void askNames(how);
    toTop();
    render();
  }, FIND_DEBOUNCE_MS);
}

function toTop(): void {
  active = 0;
  chosen = arrowed = false;
}

/** One line to the query log (`POST /api/wiki/find-log`): the row opened, or
 *  `null` for a dismissal. Fire and forget; `keepalive` lets it outlive the
 *  page load a cross-wiki open starts. */
function logFind(opened: FindLogOpened | null): void {
  if (!port || !port.everywhere()) return;
  const text = input()?.value ?? "";
  // A count only for an answer to this text. `every` can hold an older one:
  // under a filter (no fetch plan), and during an IME composition, when
  // `onInput` returns before `updateEverywhere` (the key match; no test pins it).
  const plan = everywherePlan(text, true);
  const answered = plan.kind === "fetch" && every?.key === plan.key && every.status === "done";
  const body = findLogBody(text, shownQ, opened, {
    wiki: port.selfWiki(),
    page: location.pathname,
    session: findSession,
    local: localRows.length,
    everywhere: answered ? everyShown.length : null,
  });
  if (!body) return;
  void fetch("/api/wiki/find-log", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true }).catch(() => {});
}

/** What an empty box shows the next time. A shortcut is there already. */
function remember(i: number): void {
  const slide = slideAt(i), page = pageAt(i), place = page || i >= goStart() ? null : ownAt(i);
  if (!slide && !page && !place) return;
  const wiki = page?.wiki ?? port!.selfWiki();
  const x: FindLast = slide ? { slide } : page ? { page: { ...asTold(i, page, findPageKey(wiki, page.relPath)), wiki } } : { own: place! };
  try {
    localStorage.setItem(FIND_LAST_KEY, JSON.stringify(withFindLast(parseFindLast(stored(FIND_LAST_KEY)), x)));
  } catch {
    /* a browser that keeps nothing */
  }
}

function openRow(i: number, newTab: boolean): void {
  const row = rowAt(i);
  if (!port || !row) return;
  logFind(row);
  remember(i);
  const slide = slideAt(i), place = ownAt(i), href = slide?.href ?? (place ? place.href : hrefOf(pageAt(i)!));
  if (newTab) {
    window.open(href, "_blank", "noopener");
    return;
  }
  // This wiki's page opens in place, another wiki's loads.
  const page = slide ? slide.page : "relPath" in row ? row : null, inPlace = page && (row.section === "local" || page.wiki === port.selfWiki());
  closeFind(false);
  if (inPlace && port.openPage) port.openPage(page.wiki, page.relPath, slide?.second);
  else window.location.assign(href);
}

/** What is typed has changed. */
function onTyped(): void {
  slidesEnter = false;
  if (!anywhere()) return scheduleRender();
  stopAsking();
  if (debounce) clearTimeout(debounce);
  debounce = null;
  server.enterFor = null;
  toTop();
  if (typed() === "") server.answered = null;
  // Muninn's own pages at once: the browser has those.
  render();
  keepAsking(scheduleRender);
}

/** After `stopAsking`, with the text and the tab that are there now: ask for what is not known yet, or go on waiting for the lists. */
function keepAsking(ask: (how: "typed" | "again") => void): void {
  server.agains = 0;
  if (!settled()) return ask("typed");
  if (!server.lists || server.readSent || (asksNames() && server.namesAge !== listsAge(server.lists))) return ask("again");
  askAgainLater(false);
}

/** Look somewhere else for the same words. */
function setTab(t: FindTab): void {
  tab = t;
  for (const b of document.querySelectorAll(`#${FIND_ID} [data-find-tab]`)) b.setAttribute("aria-pressed", String(b.getAttribute("data-find-tab") === t));
  if (debounce) clearTimeout(debounce);
  debounce = null;
  stopAsking();
  server.enterFor = null;
  toTop();
  updateSlides();
  render();
  if (anywhere()) keepAsking((how) => void askNames(how));
  updateEverywhere();
}

function onInput(e: Event): void {
  onTyped();
  // An IME composition is mid-word: fetch on compositionend instead.
  if ((e as InputEvent).isComposing) return;
  updateBelow();
}

/** What the header's small piece hands over with the box it has drawn: where the focus was, and if Enter was pressed
 *  for the text that stands in it, and how far down the arrows had gone. */
export interface FindHandOver {
  opener: HTMLElement | null;
  down: number;
  enter: boolean;
}

export function openFind(handed?: FindHandOver): void {
  if (!port || (isFindOpen() && !handed)) return;
  // Not `randomUUID`: it is missing on plain http off loopback, and would throw here.
  findSession = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  shownQ = "";
  cards.clear();
  port.onOpen();
  const focused = document.activeElement;
  opener = handed ? handed.opener : focused instanceof HTMLElement && focused !== document.body ? focused : null;
  let scrim = document.getElementById(FIND_SCRIM_ID);
  if (!scrim) {
    scrim = document.createElement("div");
    scrim.className = "wiki-find-scrim";
    scrim.id = FIND_SCRIM_ID;
    scrim.innerHTML = findPaletteHtml(anywhere(), port.everywhere());
    document.body.appendChild(scrim);
  }
  const root = document.getElementById(FIND_ID)!;
  root.addEventListener("keydown", onRootKeydown);
  root.addEventListener("click", onRootClick);
  root.addEventListener("auxclick", onRootAuxclick);
  root.addEventListener("mousemove", onRootMousemove);
  // A slide that is gone leaves an empty place, not the browser's sign for a broken picture.
  root.addEventListener("error", (e) => (e.target as HTMLElement).style?.setProperty("visibility", "hidden"), true);
  // The field keeps the focus, and what is typed next lands in it.
  root.addEventListener("mousedown", (e) => {
    if ((e.target as Element).closest("[data-find-tab], [data-find-row]") && e.button === 0) e.preventDefault();
  });
  if (!mac) for (const k of root.querySelectorAll(".wiki-find-keys kbd")) if (k.textContent === "⌘") k.textContent = "Ctrl";
  const box = root.querySelector(`#${FIND_INPUT_ID}`)!;
  box.addEventListener("input", onInput);
  box.addEventListener("compositionend", () => updateBelow());
  // Outside click: a press on the scrim itself, not on anything inside the dialog.
  scrim.addEventListener("mousedown", (e) => {
    if (e.target === scrim) {
      e.preventDefault();
      closeFind(true);
    }
  });
  toTop();
  tab = "all";
  mouse = "";
  result = null;
  localRows = [];
  every = null;
  everySettled = null;
  everyShown = [];
  slides = null;
  Object.assign(server, { answered: null, failed: false, unread: false, readSent: false, lists: null, enterFor: null, agains: 0 });
  render();
  // The focus is in the field already when the box was handed over, and an iPhone's keyboard with it.
  if (document.activeElement !== input()) input()!.focus();
  if (!anywhere()) return;
  active = handed?.down ?? 0;
  // With nothing typed the rows are here already.
  if (typed() === "") active = Math.min(active, Math.max(rowCount() - 1, 0));
  chosen = arrowed = active > 0;
  syncActive();
  // With nothing typed: only how old the lists are, and no clock is started for reading them.
  if (typed() === "") return void askNames("again");
  updateBelow();
  if (handed?.enter) pressEnter(false);
  else void askNames("typed");
}

/** Close and, unless a row is being opened, give focus back to the opener. */
export function closeFind(returnFocus = true): void {
  // Every in-place open closes with `false` after logging its row.
  if (returnFocus) logFind(null);
  if (debounce) {
    clearTimeout(debounce);
    debounce = null;
  }
  cancelEverywhere();
  cancelSlides();
  slidesEnter = false;
  slides = null;
  stopAsking();
  every = null;
  everySettled = null;
  everyShown = [];
  document.getElementById(FIND_SCRIM_ID)?.remove();
  askCard(null);
  result = null;
  localRows = [];
  own = [];
  last = [];
  go = [];
  const back = opener;
  opener = null;
  if (returnFocus && back && back.isConnected) back.focus();
}

/** The field and the buttons. The tabs are the field's own, and the arrows walk the rows. */
function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(`#${FIND_INPUT_ID}, .wiki-find-close, .wiki-find-chip, .wiki-find-read`),
  ).filter((el) => el.getClientRects().length > 0);
}

/** Tab in the field takes the next tab, and past the last one the next button; Shift the other way. */
function onTabKey(e: KeyboardEvent, root: HTMLElement): void {
  e.preventDefault();
  const items = focusables(root), step = e.shiftKey ? -1 : 1, inField = document.activeElement === input();
  if (inField && root.querySelector("[data-find-tab]")) {
    const next = FIND_TABS[FIND_TABS.indexOf(tab) + step];
    if (next) return setTab(next);
  }
  const at = items.indexOf(document.activeElement as HTMLElement);
  const to = items[at < 0 ? 0 : (at + step + items.length) % items.length];
  if (!to) return;
  to.focus();
  // Round again: the field is come to at its first tab, or backwards at its last.
  if (to === input() && root.querySelector("[data-find-tab]")) setTab(step > 0 ? FIND_TABS[0]! : FIND_TABS.at(-1)!);
}

const slidesComing = (): boolean => slides?.status === "pending" && hasSlides(tab);

/** May more rows come for what is typed, besides the slides? */
const stillLooking = (): boolean =>
  currentView()?.kind === "pending" || (hasNames(tab) && (anywhere() ? !!server.lists?.loading.length && !!(server.ctrl || server.again || debounce) : shownState === "loading"));

/** Enter in the field: the selected row — once the rows are those of what is typed. */
function pressEnter(newTab: boolean): void {
  flushPending();
  // The key comes before the slides do, and nothing else is there.
  if (settled() && slidesComing() && !chosen && active >= goStart()) {
    // A browser may refuse a new tab that comes long after the key.
    slidesEnter = !newTab;
    return;
  }
  // Muninn's own pages stand on top and are known at once.
  if (settled() || active < own.length) {
    // The server did not answer this: once more, since Enter asks for it.
    if (anywhere() && server.failed && asksNames() && !goStart() && !arrowed && !newTab) return enterWaits();
    // The shortcut is on top only because nothing has been found so far.
    if (!chosen && active >= goStart() && typed() && stillLooking()) return;
    return openRow(active, newTab);
  }
  // A browser may refuse a new tab that comes long after the key.
  if (!newTab) enterWaits();
}

/** The dialog root's one keydown: the palette's keys, then stop EVERY key. */
function onRootKeydown(e: KeyboardEvent): void {
  const root = e.currentTarget as HTMLElement;
  const target = e.target as HTMLElement | null;
  const inInput = target?.id === FIND_INPUT_ID;
  // 229: Safari's keydown during a composition reports `isComposing` false.
  if (e.isComposing || e.keyCode === 229) {
    // the composition's key, not the palette's
  } else if (e.key === "Enter" && e.repeat) {
    // Held down: once is enough, on a button too.
    e.preventDefault();
  } else if (e.key === "Escape" || isFindToggleKey(e, mac)) {
    e.preventDefault();
    closeFind(true);
  } else if (e.key === "Tab") {
    onTabKey(e, root);
  } else if (inInput && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
    e.preventDefault();
    flushPending();
    const n = rowCount(), step = e.key === "ArrowDown" ? 1 : -1;
    if (settled()) active = n ? (active + step + n) % n : 0;
    // An Enter that waits has chosen its row.
    else if (server.enterFor === null) active = Math.max(active + step, 0);
    arrowed = true;
    chosen ||= !settled() || n > 1;
    slidesEnter = false;
    syncActive();
  } else if (inInput && e.key === "Enter") {
    e.preventDefault();
    pressEnter(e.shiftKey || e.metaKey || e.ctrlKey);
  } else if (e.key === " " && target?.hasAttribute("data-find-row")) {
    // A link does not activate on Space; a row is an option, which does.
    e.preventDefault();
    openRow(Number(target.getAttribute("data-find-row")), false);
  } else if (!inInput && e.key.length === 1 && e.key !== " " && !e.metaKey && !e.ctrlKey && !e.altKey) {
    // A letter is for the field, whatever has the focus.
    input()?.focus();
  }
  e.stopPropagation();
}

/** The row under the mouse is the chosen one, so the panel tells about it. */
function onRootMousemove(e: MouseEvent): void {
  const at = `${e.clientX},${e.clientY}`, row = (e.target as Element).closest("[data-find-row]");
  if (at === mouse) return;
  const first = mouse === "";
  mouse = at;
  // The box came up under it. And an Enter that waits has chosen its row.
  if (first || !row || server.enterFor !== null || slidesEnter) return;
  const i = Number(row.getAttribute("data-find-row"));
  if (i === active || (!settled() && i >= own.length)) return;
  active = i;
  chosen = true;
  syncActive(false);
}

function onRootClick(e: MouseEvent): void {
  const t = e.target as HTMLElement;
  const to = t.closest("[data-find-tab]")?.getAttribute("data-find-tab");
  if (to) {
    setTab(FIND_TABS.find((x) => x === to)!);
    return input()?.focus();
  }
  const chip = t.closest<HTMLElement>("[data-find-chip]");
  if (chip) {
    const box = input();
    if (!box) return;
    box.value = applySeriesChip(box.value, chip.getAttribute("data-find-chip") ?? "");
    if (anywhere()) onTyped();
    else {
      toTop();
      render();
    }
    updateBelow();
    box.focus();
    return;
  }
  if (t.closest("[data-find-close]")) return closeFind(true);
  if (t.closest(`#${FIND_READ_ID}`)) {
    // A key on the button is a click with no count. There the focus stays: the next Enter would open a page.
    if (e.detail) input()?.focus();
    return void askNames("read");
  }
  const row = t.closest<HTMLElement>("[data-find-row]");
  if (row) {
    // A modifier click is the link's own; a plain one opens in place without
    // a page load. Meta, Ctrl and Shift open the page, so the query log gets
    // the row; Alt downloads it, which is no open.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      if (!e.altKey) logClicked(row);
      return;
    }
    e.preventDefault();
    openRow(Number(row.getAttribute("data-find-row")), false);
  }
}

/** The query-log line for a row the link itself opens. */
function logClicked(row: HTMLElement): void {
  const i = Number(row.getAttribute("data-find-row")), logged = rowAt(i);
  if (!logged) return;
  logFind(logged);
  remember(i);
}

/** A middle click fires `auxclick`, never `click`: the link opens a tab. */
function onRootAuxclick(e: MouseEvent): void {
  const row = (e.target as HTMLElement).closest<HTMLElement>("[data-find-row]");
  if (row && e.button === 1) logClicked(row);
}

/**
 * The opening listener, on the document in the bubble phase. `/` opens from
 * the page but types into a text field; ⌘K (Ctrl-K off a Mac) opens from
 * anywhere, a text field included. Both are refused while another dialog or
 * menu is open. The header's menu, which `modalOpen` cannot see, refuses `/`
 * and is closed by ⌘K, as by a click on the button. Keys pressed inside the palette never reach here: its root stops them.
 */
function onDocumentKeydown(e: KeyboardEvent): void {
  if (isFindOpen()) return;
  if (isFindToggleKey(e, mac)) {
    if (modalOpen(document)) return;
    e.preventDefault();
    closeNavMenu(document);
    openFind();
    return;
  }
  if (e.key !== "/" || navMenuOpen(document) || readerKeyRefused(readerKeyEventOf(e))) return;
  e.preventDefault();
  openFind();
}

/** The reader's: its keys, and the button in the header. */
export function initFindPalette(p: FindPalettePort): void {
  port = p;
  document.addEventListener("keydown", onDocumentKeydown);
  document.getElementById(NAV_FIND_ID)?.addEventListener("click", () => openFind());
}

/** Any other page's: the key and the button are the header's own (`find-box.ts`). */
export function setFindPort(p: FindPalettePort): void {
  port = p;
}
