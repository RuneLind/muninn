/// <reference lib="dom" />
/**
 * The Explained tab (Discuss v3 P5, mimir plan muninn-wiki-discuss-v3): the
 * page thread's cards as a list in the side pane, a ✨ mark after each
 * explained passage, and the breadcrumb button to the current card. The pure
 * half (groups, rows, markup) is `wiki-explained-model.ts`.
 *
 * - The turns come from the page's light thread read, which carries the live
 *   thread's messages since P5 (`loadWho` in `wiki-discuss-tab.ts`): one
 *   request per page open, no closed threads or one-shot turns.
 * - Placing a group (`placeExplained`) never guesses (D10): the held passage
 *   where it was, then the stored selection and its context under a bar, then
 *   an applied edit's stored place under the same bar. A group with no place
 *   keeps its row, says so and links to /chat, and gets no mark and no card.
 * - The open card's first turn and its collapsed flag are kept per page in
 *   `sessionStorage` (inside try/catch): a browser reload opens it again from
 *   the thread read; a render of the page already puts it back (`reattachCard`).
 * - `&turn=<id>` or `&turn=current` (P4's /chat chip, «On other pages») is
 *   read when this module loads, before any history write, opens that card,
 *   and is taken off the URL, so a later reload follows `sessionStorage`.
 * - D6: Explain on a selection at an explained group's place opens its card
 *   and sends nothing (`reExplain`, the selection menu's hook).
 * - Shown exactly where the Discuss tab is (a wiki agent, not read-only) and
 *   the page has an article (not an explainer, which has no text to mark).
 *   None of its controls sends anything: rows, marks and the crumb open cards.
 */

import { revealRange } from "./wiki-hash-target.ts";
import { discussAgentOn, discussionHere, discussPopOutHrefHere, discussUserNameHere, onDiscussChange, openDiscussTab } from "./wiki-discuss-tab.ts";
import { findSamePassage, holdPassage, placeExplained, type FoundPassage } from "./wiki-discuss-state.ts";
import { explainedCrumbHtml, explainedGroups, explainedListHtml, explainedMarkHtml, groupForLink, otherPageLinks, PAGE_GROUP, readOpenCardMemo, type ExplainedGroup, type OtherPageLink } from "./wiki-explained-model.ts";
import { inlineTurnSub } from "./wiki-selection-menu-model.ts";
import { openThreadCard, openTurnCard, revealCard, setExplainedHooks, threadCardKeys } from "./wiki-selection-menu.ts";

export const EXPLAINED_TAB = "explained";
export const EXPLAINED_BODY_ID = "explainedBody";
const CRUMB_ID = "wikiExplainedCrumb";

export interface ExplainedDeps {
  wiki(): string;
  relPath(): string | null;
  /** The shell's tab switch (`switchConnTab`). */
  switchTab(tab: string): void;
  /** A page's title from the index, for «On other pages». */
  titleFor(relPath: string): string | null;
}

let deps: ExplainedDeps | null = null;

/** A link in (`&turn=`), read once when the module loads: before the reader's
 *  first history write, which may drop the query. */
let pendingLink: { relPath: string | null; turn: string } | null = (() => {
  try {
    const q = new URLSearchParams(location.search);
    const turn = q.get("turn");
    return turn ? { relPath: q.get("relPath"), turn } : null;
  } catch {
    return null;
  }
})();

/** Take `turn` off the address once used, so a reload follows `sessionStorage`. */
function dropTurnParam(): void {
  try {
    const u = new URL(location.href);
    if (!u.searchParams.has("turn")) return;
    u.searchParams.delete("turn");
    history.replaceState(history.state, "", u.pathname + (u.search ? u.search : "") + u.hash);
  } catch {
    /* no history here */
  }
}

const memoKey = (wiki: string, relPath: string) => `muninn-explained-open\n${wiki}\n${relPath}`;

function ssGet(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function ssSet(key: string, value: string | null): void {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    /* storage blocked: a reload opens no card */
  }
}

function article(): HTMLElement | null {
  return document.querySelector<HTMLElement>("#articleWrap .wiki-article");
}

/** The tab is offered here: the Discuss tab's gate, and an article to mark. */
export function explainedOn(): boolean {
  return discussAgentOn() && !!article();
}

function groupsHere(): ExplainedGroup[] {
  return explainedGroups(discussionHere());
}

/** Where `g`'s passage stands now, or null (the D10 row). */
function placeGroup(g: ExplainedGroup): FoundPassage | null {
  const wrap = document.getElementById("articleWrap");
  const a = article();
  if (!wrap || !a || g.id === PAGE_GROUP) return null;
  return placeExplained(wrap, a, g);
}

/** The groups with a place in the article as the marks were last drawn. */
const placed = new Set<string>();
/** The article and the placing inputs the marks were drawn for. */
let marksFor: { article: Element; sig: string } | null = null;

function placeSig(groups: ExplainedGroup[]): string {
  return JSON.stringify(groups.filter((g) => g.id !== PAGE_GROUP).map((g) => [g.id, g.passage, g.held, g.applied]));
}

/** Put the mark right after the passage; out of a link, so a press on it opens no page. */
function insertMark(a: Element, range: Range, el: Element): void {
  const end = range.endContainer;
  const link = (end.nodeType === 1 ? (end as Element) : end.parentElement)?.closest("a");
  if (link && a.contains(link)) {
    link.after(el);
    return;
  }
  const at = range.cloneRange();
  at.collapse(false);
  at.insertNode(el);
}

/** Draw the marks again when the article or what places a group changed;
 *  otherwise only their turn counts. Every place is found before any mark is
 *  put in, last in page order first, so no insert moves a later one. */
function syncMarks(groups: ExplainedGroup[]): void {
  const a = article();
  if (!a || !explainedOn()) {
    for (const m of Array.from(document.querySelectorAll("#articleWrap .wiki-explained-mark"))) m.remove();
    placed.clear();
    marksFor = null;
    return;
  }
  const sig = placeSig(groups);
  if (!marksFor || marksFor.article !== a || marksFor.sig !== sig) {
    for (const m of Array.from(a.querySelectorAll(".wiki-explained-mark"))) m.remove();
    placed.clear();
    const found: { g: ExplainedGroup; f: FoundPassage }[] = [];
    for (const g of groups) {
      const f = placeGroup(g);
      if (f) found.push({ g, f });
    }
    found.sort((x, y) => {
      try {
        return y.f.range.compareBoundaryPoints(2, x.f.range); // END_TO_END
      } catch {
        return 0;
      }
    });
    const tpl = document.createElement("template");
    for (const { g, f } of found) {
      tpl.innerHTML = explainedMarkHtml(g.id, g.turns.length);
      const el = tpl.content.firstElementChild;
      if (!el) continue;
      insertMark(a, f.range, el);
      placed.add(g.id);
    }
    marksFor = { article: a, sig };
  }
  for (const m of Array.from(a.querySelectorAll<HTMLElement>("[data-explained-mark]"))) {
    const g = groups.find((x) => x.id === m.dataset.explainedMark);
    if (!g || m.dataset.turns === String(g.turns.length)) continue;
    tplOnce.innerHTML = explainedMarkHtml(g.id, g.turns.length);
    const want = tplOnce.content.firstElementChild as HTMLElement;
    for (const name of ["data-turns", "aria-label", "title"]) m.setAttribute(name, want.getAttribute(name) ?? "");
  }
}
const tplOnce = typeof document !== "undefined" ? document.createElement("template") : (null as unknown as HTMLTemplateElement);

/** «On other pages» for the page shown: null until read. */
let others: { page: string; links: OtherPageLink[] } | null = null;
let othersLoading = "";

const pageKey = () => (deps ? `${deps.wiki()}\n${deps.relPath() ?? ""}` : "");

/** /chat's thread list for the thread's user and bot: this wiki's other open
 *  page threads (a Trace thread has a key and no path), each linked to open
 *  at its current card. Read when the tab is shown, once per page shown. */
async function loadOthers(): Promise<void> {
  const d = discussionHere();
  const page = pageKey();
  if (!deps || !d?.userId || !d.bot || othersLoading === page || others?.page === page) return;
  othersLoading = page;
  const wiki = deps.wiki();
  const rel = deps.relPath();
  let links: OtherPageLink[] = [];
  try {
    const res = await fetch(`/chat/threads/${encodeURIComponent(d.userId)}/${encodeURIComponent(d.bot)}`, { headers: { Accept: "application/json" } });
    const body = (await res.json().catch(() => null)) as { threads?: Record<string, unknown>[] } | null;
    if (res.ok && Array.isArray(body?.threads)) links = otherPageLinks(body.threads, wiki, rel, deps.titleFor);
  } catch {
    links = [];
  } finally {
    if (othersLoading === page) othersLoading = "";
  }
  if (pageKey() !== page) return;
  others = { page, links };
  schedule();
}

function tabShown(): boolean {
  return !!document.querySelector(`[data-conntab="${EXPLAINED_TAB}"].active`);
}

function paintList(groups: ExplainedGroup[]): void {
  const body = document.getElementById(EXPLAINED_BODY_ID);
  if (!body) return;
  const html = explainedListHtml(groups, { placed, chatHref: discussPopOutHrefHere(), others: others?.page === pageKey() ? others.links : null, now: Date.now() });
  if (body.dataset.drawn !== html) {
    body.innerHTML = html;
    body.dataset.drawn = html;
  }
}

function syncCrumb(groups: ExplainedGroup[]): void {
  const bc = document.getElementById("wikiBreadcrumb");
  const withPassage = groups.filter((g) => g.id !== PAGE_GROUP && g.passage);
  const btn = document.getElementById(CRUMB_ID);
  if (!bc || !explainedOn() || !withPassage.length) {
    btn?.remove();
    return;
  }
  const html = explainedCrumbHtml(CRUMB_ID, withPassage[0]!.passage!.selection, withPassage.length);
  if (btn?.outerHTML === html) return;
  btn?.remove();
  bc.insertAdjacentHTML("beforeend", html);
}

function syncTab(): void {
  const tab = document.querySelector<HTMLElement>(`[data-conntab="${EXPLAINED_TAB}"]`);
  const on = explainedOn();
  if (tab && tab.hidden === on) tab.hidden = !on;
  if (!on && tab?.classList.contains("active")) deps?.switchTab("conn");
}

/** The articles a card was already opened again for (a reload's
 *  `sessionStorage`, or a link in): once per page render. */
const restoredFor = new WeakSet<Element>();

/** After the page's turns are read: the card a link names, else the one
 *  `sessionStorage` says was open, unless a card is open already (a render
 *  of the page puts its own card back). */
function maybeRestore(groups: ExplainedGroup[]): void {
  const a = article();
  const d = discussionHere();
  if (!deps || !a || restoredFor.has(a) || !d || !(d.whoKnown || d.load === "done") || !explainedOn()) return;
  restoredFor.add(a);
  const link = pendingLink;
  pendingLink = null;
  if (link) dropTurnParam();
  if (link && link.relPath === deps.relPath()) {
    const g = groupForLink(groups, link.turn);
    if (g && !openGroup(g.id)) openTab();
    return;
  }
  if (openThreadCard()) return;
  const memo = readOpenCardMemo(ssGet(memoKey(deps.wiki(), deps.relPath() ?? "")));
  const g = memo ? groupForLink(groups, memo.turn) : null;
  if (g && g.id !== PAGE_GROUP) openGroup(g.id, { collapsed: memo!.collapsed, quiet: true });
}

/** Keep the open thread card's first turn and collapsed flag for this page;
 *  forget it when no thread card is open (closed, or replaced by another card). */
function rememberCard(forget: boolean): void {
  const rel = deps?.relPath();
  if (!deps || !rel) return;
  const key = memoKey(deps.wiki(), rel);
  const card = openThreadCard();
  if (!card) {
    if (forget) ssSet(key, null);
    return;
  }
  const first = threadCardKeys(card)[0];
  const turn = discussionHere()?.turns.find((t) => t.key === first);
  // Not numbered yet: written once its `turn` event lands (a discuss change).
  if (!turn?.turnId) return;
  ssSet(key, JSON.stringify({ turn: turn.turnId, collapsed: card.hasAttribute("data-sel-collapsed") }));
}

let queued = false;
function schedule(): void {
  if (queued) return;
  queued = true;
  const run = () => {
    queued = false;
    repaint();
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
  else setTimeout(run, 0);
}

function repaint(): void {
  if (!deps) return;
  syncTab();
  const groups = explainedOn() ? groupsHere() : [];
  syncMarks(groups);
  syncCrumb(groups);
  if (tabShown()) {
    paintList(groups);
    void loadOthers();
  }
  maybeRestore(groups);
  rememberCard(false);
}

/** Show the tab (a D10 group opened from a link or the crumb). */
function openTab(): void {
  if (!deps || !explainedOn()) return;
  deps.switchTab(EXPLAINED_TAB);
  schedule();
}

/**
 * Open group `id`'s card at its passage with every turn, or bring the open
 * one into view. The whole-page group opens the Discuss tab (until P6 gives
 * it a card). Null when the group has no place (D10) or no card opened.
 */
function openGroup(id: string, o: { collapsed?: boolean; quiet?: boolean } = {}): HTMLElement | null {
  const g = groupsHere().find((x) => x.id === id);
  if (!g) return null;
  if (g.id === PAGE_GROUP) {
    openDiscussTab();
    return null;
  }
  const keys = g.turns.map((t) => t.key);
  const open = openThreadCard();
  const a = article();
  const f = placeGroup(g);
  if (open?.isConnected && threadCardKeys(open)[0] === keys[0]) {
    revealCard(open);
    if (a && f && !o.quiet) revealRange(a, f.range, f.block);
    return open;
  }
  if (!f || !a) return null;
  const d = discussionHere();
  const name = d?.userId ? discussUserNameHere(d.userId) : null;
  const card = openTurnCard({ keys, kind: g.action === "follow" ? "follow" : "explain", range: f.range, held: g.held, collapsed: o.collapsed, sub: inlineTurnSub(name) });
  if (card && !o.quiet) revealRange(a, f.range, f.block);
  return card;
}

/** D6: the selection's copy, compared with each explained group's place. */
function reExplain(range: Range): boolean {
  const wrap = document.getElementById("articleWrap");
  if (!wrap || !explainedOn()) return false;
  const held = holdPassage(wrap, range);
  const copy = held ? findSamePassage(wrap, held) : null;
  if (!copy) return false;
  for (const g of groupsHere()) {
    if (g.id === PAGE_GROUP || g.action === "follow") continue;
    const f = placeGroup(g);
    if (f && sameRange(f.range, copy.range)) {
      openGroup(g.id);
      return true;
    }
  }
  return false;
}

function sameRange(x: Range, y: Range): boolean {
  try {
    return x.compareBoundaryPoints(0, y) === 0 && x.compareBoundaryPoints(2, y) === 0; // START_TO_START, END_TO_END
  } catch {
    return false;
  }
}

/** The card of turn `key`'s group, opened again (an Apply whose card was
 *  closed or replaced while it ran, Discuss v3 P5). */
function reopenFor(key: string): HTMLElement | null {
  const g = groupsHere().find((x) => x.turns.some((t) => t.key === key));
  return g ? openGroup(g.id, { quiet: true }) : null;
}

/** Wire the tab once, at boot. */
export function initExplained(d: ExplainedDeps): void {
  deps = d;
  onDiscussChange(schedule);
  setExplainedHooks({
    reExplain,
    cardChanged: () => {
      rememberCard(true);
      schedule();
    },
    reopen: reopenFor,
  });
  document.addEventListener("click", (e) => {
    const t = e.target as HTMLElement | null;
    if (!t?.closest) return;
    const open = t.closest<HTMLElement>("[data-explained-open]");
    if (open) {
      if (!openGroup(open.dataset.explainedOpen ?? "")) schedule();
      return;
    }
    const mark = t.closest<HTMLElement>("[data-explained-mark]");
    if (mark) {
      e.preventDefault();
      openGroup(mark.dataset.explainedMark ?? "");
      return;
    }
    if (t.closest(`#${CRUMB_ID}`)) {
      const g = groupsHere().find((x) => x.id !== PAGE_GROUP && x.passage);
      if (g && !openGroup(g.id)) openTab();
      return;
    }
    // The shell switches to the tab on this click: paint it once it shows.
    if (t.closest(`[data-conntab="${EXPLAINED_TAB}"]`)) schedule();
  });
}
