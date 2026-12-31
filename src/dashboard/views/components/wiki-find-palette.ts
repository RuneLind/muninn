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
 * until it is true: Enter waits for the answer, the arrows do nothing.
 *
 * Above the wiki pages stand muninn's own (`ownPagesFor`), which the browser
 * has in both cases.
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

import { anchorNow, displayTitleOf, type WikiListing } from "./wiki-filter.ts";
import {
  applySeriesChip,
  everywhereRequestQuery,
  findLogBody,
  ownPagesFor,
  rankFind,
  type DrawnResult,
  type DrawnRow,
  type FindLists,
  type FindLogOpened,
  type FindNamesResponse,
  type OwnPage,
} from "./wiki-find.ts";
import {
  FIND_ANYWHERE_EMPTY,
  FIND_ANYWHERE_FAILED,
  FIND_ANYWHERE_FILTERED_NOTE,
  FIND_ANYWHERE_UNREAD,
  FIND_CHIPS_ID,
  FIND_EVERY_ID,
  FIND_ID,
  FIND_INPUT_ID,
  FIND_EVERY_FILTERED_NOTE,
  FIND_LIST_ID,
  FIND_LISTS_ID,
  FIND_READ_ID,
  FIND_SCRIM_ID,
  NAV_FIND_ID,
  everywhereHref,
  everywherePlan,
  everywhereRows,
  everywhereView,
  findChipsHtml,
  findEverywhereHtml,
  findFailedHtml,
  findReasonChipsHtml,
  findListHtml,
  findListsText,
  findLoadingHtml,
  findOwnHtml,
  findPageKey,
  findPaletteHtml,
  findRowId,
  isFindToggleKey,
  isMacPlatform,
  localReasons,
  type FindEverywhereState,
  type FindEverywhereView,
} from "./wiki-find-view.ts";
import type { FindEverywhereResponse, FindEverywhereResult } from "../../../wiki/find-everywhere.ts";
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
  /** Open a page in this tab. */
  openPage(wiki: string, relPath: string): void;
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
/** How soon the box asks the same question again while the server reads the wikis: after the pause and one read
 *  (`REFRESH_PAUSE_MS`), sooner when some have never been read, and then at this pace. */
export const FIND_AGAIN_FIRST_MS = 6000;
export const FIND_AGAIN_LOADING_MS = 1000;
export const FIND_AGAIN_MS = 3000;
export const FIND_AGAIN_MAX = 5;

let port: FindPalettePort | null = null;
let opener: HTMLElement | null = null;
/** The names on screen. */
let result: DrawnResult | null = null;
/** The same in one row, and muninn's own pages above them. */
let localRows: DrawnRow[] = [];
let own: OwnPage[] = [];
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
let everyShown: FindEverywhereResult[] = [];
let everyTimer: ReturnType<typeof setTimeout> | null = null;
let everyCtrl: AbortController | null = null;
/** The text the rows on screen were ranked for; the query log records it
 *  beside the box's text, since the two differ inside the re-rank debounce. */
let shownQ = "";
/** This palette opening, for the query log. */
let findSession = "";
/** What the server was asked last, and what it answered (`names.from` "server"). */
const server = {
  ctrl: null as AbortController | null,
  /** The text `result` is the answer to, or that got no answer. */
  answered: null as string | null,
  failed: false,
  /** «Read them again» got no answer. */
  unread: false,
  lists: null as FindLists | null,
  /** The text Enter was pressed for before its answer had come. */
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

/** Do the names on screen belong to what is typed? In the reader a key ranks them on the spot (`flushPending`). */
function settled(): boolean {
  return !anywhere() || typed() === "" || server.answered === typed();
}

/** The selected row, or -1 while the rows below muninn's own belong to the letters before. */
const shownActive = (): number => (settled() || active < own.length ? active : -1);

const wikiOf = (r: DrawnRow): string => r.page.wiki ?? port?.selfWiki() ?? "";

function titleOf(page: DrawnRow["page"]): string | undefined {
  if (port?.names.from !== "listing") return page.parentTitle;
  const key = page.parent?.toLowerCase();
  const p = port.names.getPages().find((x) => x.relPath.toLowerCase() === key);
  return p ? displayTitleOf(p) : undefined;
}

/** Row `i` as the query log names it; null when there is no such row. */
function rowAt(i: number): FindLogOpened | null {
  if (i < own.length) return own[i] ? { section: "page", href: new URL(own[i]!.href, location.origin).pathname, rank: i } : null;
  const n = i - own.length;
  const local = localRows[n];
  if (local) return { section: "local", wiki: wikiOf(local), relPath: local.page.relPath, rank: n };
  const r = everyShown[n - localRows.length];
  return r ? { section: "everywhere", wiki: r.wiki, relPath: r.relPath, rank: n - localRows.length } : null;
}

/** A row's identity across repaints: its wiki and relPath, or the address of
 *  one of muninn's own. Its index moves when rows arrive ahead of it or a row
 *  is deduped into the names. */
function rowIdentity(i: number): string | null {
  const r = rowAt(i);
  return r && (r.section === "page" ? r.href : findPageKey(r.wiki, r.relPath));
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
    ? [...document.querySelectorAll<HTMLElement>(`#${FIND_CHIPS_ID} [data-find-chip]`)].find((c) => c.getAttribute("data-find-chip") === was.chip)
    : document.getElementById(findRowId(indexOfIdentity(was.row)));
  (el ?? input())?.focus({ preventScroll: true });
}

/** After a repaint: the same row stays selected. */
function reselect(was: string | null): void {
  // The number is a place among names that have not come.
  if (!settled()) return syncActive(false);
  const a = indexOfIdentity(was);
  active = a >= 0 ? a : active < rowCount() ? active : 0;
  syncActive(false);
}

function render(keep = false): void {
  if (!port) return;
  const box = input();
  const list = document.getElementById(FIND_LIST_ID);
  const chips = document.getElementById(FIND_CHIPS_ID);
  if (!box || !list || !chips) return;
  const hadFocus = focused();
  const selected = keep ? rowIdentity(active) : null;
  const query = box.value;
  own = ownPagesFor(query, port.ownPages());
  const href = (p: DrawnRow["page"]) => port!.hrefFor(p.wiki ?? port!.selfWiki(), p.relPath);
  let localHtml: string;
  if (port.names.from === "server") {
    // The rows of the letters before stay, dimmed, until the answer comes.
    if (!query.trim()) result = null;
    shownQ = settled() ? query : (server.answered ?? "");
    localHtml = !query.trim()
      ? `<div class="wiki-find-empty">${FIND_ANYWHERE_EMPTY}</div>`
      : settled() && server.failed
        ? `<div class="wiki-find-empty">${FIND_ANYWHERE_FAILED}</div>`
        : result
          ? findListHtml(result, query, shownActive(), href, titleOf, own.length)
          : findLoadingHtml();
    paintLists();
  } else {
    shownQ = query;
    shownState = port.names.listingState();
    // No listing yet (or it failed): Everywhere is the fallback list.
    result =
      shownState === "ready"
        ? rankFind(port.names.getPages(), query, {
            near: port.names.getNear(),
            now: anchorNow(Date.now(), port.names.getScannedAt()),
          })
        : null;
    localHtml = result
      ? findListHtml(result, query, active, href, titleOf, own.length)
      : shownState === "failed"
        ? findFailedHtml()
        : findLoadingHtml();
  }
  localRows = result?.groups.flatMap((g) => g.rows) ?? [];
  chips.innerHTML = result && query.trim() ? findChipsHtml(result) : "";
  const view = currentView();
  everyShown = shownRows(view);
  if (active >= rowCount()) active = 0;
  list.innerHTML =
    findOwnHtml(own, query, active) +
    `<div class="wiki-find-names${settled() ? "" : " waiting"}">${localHtml}</div>` +
    `<div id="${FIND_EVERY_ID}" lang="en">${everyHtml(view)}</div>`;
  addLocalReasons(view);
  if (keep) reselect(selected);
  else syncActive();
  refocus(hadFocus);
}

function everyHtml(view: FindEverywhereView | null): string {
  return findEverywhereHtml(view, everyShown, everyStart(), shownActive(), anywhere() ? FIND_ANYWHERE_FILTERED_NOTE : FIND_EVERY_FILTERED_NOTE);
}

/** The section's view for the query in the box. */
function currentView(): FindEverywhereView | null {
  return everywhereView(everywherePlan(input()?.value ?? "", !!port?.everywhere()), every);
}

/** The Everywhere rows on screen: fused rows not shown as a local row. */
function shownRows(view: FindEverywhereView | null): FindEverywhereResult[] {
  return view?.kind === "done" ? everywhereRows(view.data, new Set(localRows.map((r) => findPageKey(wikiOf(r), r.page.relPath)))) : [];
}

const everyStart = (): number => own.length + localRows.length;

/** Muninn's own pages, the names and the Everywhere rows — what the arrow keys walk. */
function rowCount(): number {
  return everyStart() + everyShown.length;
}

/** Give each local row the fused response's reasons for it, in place. */
function addLocalReasons(view: FindEverywhereView | null): void {
  if (!port || view?.kind !== "done") return;
  const self = port.selfWiki();
  const reasons = localReasons(view.data);
  document.querySelectorAll<HTMLElement>(`#${FIND_LIST_ID} .wiki-find-names .wiki-find-row`).forEach((el) => {
    const r = reasons.get(findPageKey(el.getAttribute("data-wiki") ?? self, el.getAttribute("data-relpath") ?? ""));
    const meta = el.querySelector(".wiki-find-meta");
    if (!r || !meta || meta.querySelector(".wiki-find-reasons")) return;
    meta.insertAdjacentHTML("beforeend", findReasonChipsHtml(r));
  });
}

/**
 * Paint the Everywhere section alone, when its response lands. The local rows
 * stay in place — they only gain reason chips. The section's rows are new
 * nodes, so the selection moves to its row by identity (wiki + relPath), and a
 * focused row's focus is restored by identity — never dropped to `<body>` (a
 * whole-list repaint under a Tab-focused row did that, the #639 finding).
 */
function paintEverywhere(): void {
  const box = document.getElementById(FIND_EVERY_ID);
  if (!port || !box) return;
  const hadFocus = focused();
  const selected = rowIdentity(active);
  const view = currentView();
  everyShown = shownRows(view);
  box.innerHTML = everyHtml(view);
  addLocalReasons(view);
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
  const plan = everywherePlan(query, !!port?.everywhere());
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
  paintEverywhere();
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
  paintEverywhere();
}

function syncActive(scroll = true): void {
  const box = input();
  if (!box) return;
  const on = shownActive();
  if (!rowCount() || on < 0) box.removeAttribute("aria-activedescendant");
  else box.setAttribute("aria-activedescendant", findRowId(on));
  document.querySelectorAll<HTMLElement>(`#${FIND_LIST_ID} .wiki-find-row`).forEach((el) => {
    const chosen = Number(el.getAttribute("data-find-row")) === on;
    el.classList.toggle("active", chosen);
    el.setAttribute("aria-selected", String(chosen));
    if (chosen && scroll) el.scrollIntoView({ block: "nearest" });
  });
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
  const q = typed();
  const ctrl = new AbortController();
  server.ctrl = ctrl;
  if (how !== "again") server.agains = 0;
  // The reader's choice since the Enter.
  if (how === "read") server.enterFor = null;
  const params = new URLSearchParams({ q, wiki: port.selfWiki() });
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
  if (q !== typed()) return;
  const waited = !settled();
  if (answer) {
    result = answer;
    server.lists = answer.lists;
    server.failed = false;
    server.answered = q;
  } else if (how === "typed" || (q && server.answered !== q)) {
    result = null;
    server.failed = true;
    server.answered = q;
  }
  // Until muninn answers again.
  if (answer) server.unread = false;
  else if (how === "read") server.unread = true;
  if (how === "typed" || waited) {
    const names = result?.groups.reduce((n, g) => n + g.rows.length, 0) ?? 0;
    active = waited ? Math.min(active, Math.max(own.length + names - 1, 0)) : 0;
    render();
  } else render(true);
  // An Enter waits for the first answer to come, also when that is to another question than its own.
  const enter = server.enterFor === q;
  server.enterFor = null;
  // With a wiki that has not been read yet the right page may be in that one.
  if (enter && localRows.length && !answer?.lists.loading.length) return openRow(active, false);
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
  server.enterFor = typed();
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
  active = 0;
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

function scheduleRender(): void {
  if (debounce) clearTimeout(debounce);
  debounce = setTimeout(() => {
    debounce = null;
    if (anywhere()) return void askNames("typed");
    active = 0;
    render();
  }, FIND_DEBOUNCE_MS);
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

function openRow(i: number, newTab: boolean): void {
  const row = rowAt(i);
  if (!port || !row) return;
  logFind(row);
  const href = row.section === "page" ? own[i]!.href : row.section === "local" ? port.hrefFor(row.wiki, row.relPath) : everywhereHref(row.wiki, row.relPath);
  if (newTab) {
    window.open(href, "_blank", "noopener");
    return;
  }
  // This wiki's page opens in place, another wiki's loads.
  const inPlace = row.section !== "page" && (row.section === "local" || row.wiki === port.selfWiki());
  closeFind(false);
  if (inPlace) port.openPage(row.wiki, row.relPath);
  else window.location.assign(href);
}

/** What is typed has changed. */
function onTyped(): void {
  if (!anywhere()) return scheduleRender();
  stopAsking();
  if (debounce) clearTimeout(debounce);
  debounce = null;
  server.enterFor = null;
  active = 0;
  if (typed() === "") server.answered = null;
  // Muninn's own pages at once: the browser has those.
  render();
  if (typed() === "") return;
  if (!settled() || server.failed) return scheduleRender();
  // Back at the text the rows are for.
  server.agains = 0;
  askAgainLater(false);
}

function onInput(e: Event): void {
  onTyped();
  // An IME composition is mid-word: fetch on compositionend instead.
  if ((e as InputEvent).isComposing) return;
  updateEverywhere();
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
  port.onOpen();
  const focused = document.activeElement;
  opener = handed ? handed.opener : focused instanceof HTMLElement && focused !== document.body ? focused : null;
  let scrim = document.getElementById(FIND_SCRIM_ID);
  if (!scrim) {
    scrim = document.createElement("div");
    scrim.className = "wiki-find-scrim";
    scrim.id = FIND_SCRIM_ID;
    scrim.innerHTML = findPaletteHtml(anywhere());
    document.body.appendChild(scrim);
  }
  const root = document.getElementById(FIND_ID)!;
  root.addEventListener("keydown", onRootKeydown);
  root.addEventListener("click", onRootClick);
  root.addEventListener("auxclick", onRootAuxclick);
  const box = root.querySelector(`#${FIND_INPUT_ID}`)!;
  box.addEventListener("input", onInput);
  box.addEventListener("compositionend", () => updateEverywhere());
  // Outside click: a press on the scrim itself, not on anything inside the dialog.
  scrim.addEventListener("mousedown", (e) => {
    if (e.target === scrim) {
      e.preventDefault();
      closeFind(true);
    }
  });
  active = 0;
  result = null;
  localRows = [];
  every = null;
  everySettled = null;
  everyShown = [];
  Object.assign(server, { answered: null, failed: false, unread: false, lists: null, enterFor: null, agains: 0 });
  render();
  // The focus is in the field already when the box was handed over, and an iPhone's keyboard with it.
  if (document.activeElement !== input()) input()!.focus();
  if (!anywhere()) return;
  // With nothing typed: only how old the lists are, and no clock is started for reading them.
  if (typed() === "") return void askNames("again");
  active = handed?.down ?? 0;
  syncActive();
  updateEverywhere();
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
  stopAsking();
  every = null;
  everySettled = null;
  everyShown = [];
  document.getElementById(FIND_SCRIM_ID)?.remove();
  result = null;
  localRows = [];
  own = [];
  const back = opener;
  opener = null;
  if (returnFocus && back && back.isConnected) back.focus();
}

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(`#${FIND_INPUT_ID}, .wiki-find-close, .wiki-find-chip, .wiki-find-row, .wiki-find-read`),
  ).filter((el) => el.getClientRects().length > 0);
}

function trapTab(e: KeyboardEvent, root: HTMLElement): void {
  const items = focusables(root);
  if (!items.length) return;
  const at = items.indexOf(document.activeElement as HTMLElement);
  e.preventDefault();
  const next = e.shiftKey
    ? at <= 0 ? items.length - 1 : at - 1
    : at === -1 || at === items.length - 1 ? 0 : at + 1;
  items[next]!.focus();
}

/** Enter in the field: the selected row — once the rows are those of what is typed. */
function pressEnter(newTab: boolean): void {
  flushPending();
  // Muninn's own pages stand on top and are known at once.
  if (settled() || active < own.length) {
    // The server did not answer this: once more, since Enter asks for it.
    if (anywhere() && server.failed && !rowCount() && !newTab) return enterWaits();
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
    trapTab(e, root);
  } else if (inInput && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
    e.preventDefault();
    flushPending();
    const n = rowCount(), step = e.key === "ArrowDown" ? 1 : -1;
    if (settled()) active = n ? (active + step + n) % n : 0;
    // An Enter that waits has chosen its row.
    else if (server.enterFor === null) active = Math.max(active + step, 0);
    syncActive();
  } else if (inInput && e.key === "Enter") {
    e.preventDefault();
    pressEnter(e.shiftKey);
  } else if (e.key === " " && target?.hasAttribute("data-find-row")) {
    // A link does not activate on Space; a row is an option, which does.
    e.preventDefault();
    openRow(Number(target.getAttribute("data-find-row")), false);
  }
  e.stopPropagation();
}

function onRootClick(e: MouseEvent): void {
  const t = e.target as HTMLElement;
  const chip = t.closest<HTMLElement>("[data-find-chip]");
  if (chip) {
    const box = input();
    if (!box) return;
    box.value = applySeriesChip(box.value, chip.getAttribute("data-find-chip") ?? "");
    if (anywhere()) onTyped();
    else {
      active = 0;
      render();
    }
    updateEverywhere();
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
  const logged = rowAt(Number(row.getAttribute("data-find-row")));
  if (logged) logFind(logged);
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
