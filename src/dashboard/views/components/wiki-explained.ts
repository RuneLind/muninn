/// <reference lib="dom" />
/**
 * The Explained tab (Discuss v3 P5, mimir plan muninn-wiki-discuss-v3): the
 * page thread's cards as a list in the side pane, a ✨ mark after each
 * explained passage, and the breadcrumb button to the current card. The pure
 * half (groups, rows, markup) and the mark's insert are `wiki-explained-model.ts`.
 *
 * - The turns come from the page's light thread read, which carries the live
 *   thread's messages since P5 (`loadWho` in `wiki-discuss-tab.ts`): one
 *   request per page open, no closed threads or one-shot turns. Showing the
 *   tab runs the full read once per page (P6), whose one-shot turns are the
 *   closed «Before threads» list at the bottom.
 * - The whole-page group is the page card's (P6, D13): its row, a `&turn=`
 *   link to one of its turns and an Apply's outcome open the page card under
 *   the title, never «current».
 * - Placing a group (`placeExplained`) never guesses (D10): the held passage
 *   where it was, then the stored selection and its context under a bar, then
 *   an applied edit's stored place under the same bar. A group with no place
 *   keeps its row, says so and links to /chat, and gets no mark and no card.
 * - The open card's first turn and its collapsed flag are kept per page in
 *   `sessionStorage` (inside try/catch): a browser reload opens it again from
 *   the thread read; a render of the page already puts it back (`reattachCard`).
 *   Only a browser reload's first render reads it (`reopenDecision`): never
 *   a navigation inside the reader back to the page.
 * - `&turn=<id>` or `&turn=current` (P4's /chat chip, «On other pages») is
 *   read when this module loads, before any history write, opens that card,
 *   and is taken off the URL, so a later reload follows `sessionStorage`.
 * - A link and the memo never replace a card the reader has open; an
 *   Apply's end replaces an idle one (D11) but never a typed follow-up or a
 *   running turn (`reopenDecision` in the model, P5 fix round 1 batch 2):
 *   that outcome goes to this tab, on its group's row (P6, ruling 1), which
 *   opens the card as any row does. The reader's own presses (rows, marks,
 *   the crumb, D6) replace the open card, as a new Explain does.
 * - D6: Explain on a selection at an explained group's place (a follow-up
 *   group's too) opens its card and sends nothing (`reExplain`, the selection
 *   menu's hook).
 * - Shown exactly where the wiki agent is (not read-only) and the page has an
 *   article (not an explainer, which has no text to mark). None of its
 *   controls sends a turn: rows, marks and the crumb open cards; a row's
 *   «Check again» previews a lost Apply's turn again.
 */

import { hashTargetFor, revealRange } from "./wiki-hash-target.ts";
import { discussionHere, discussPageOn, discussPopOutHrefHere, discussTurnForCard, discussUserNameHere, loadDiscussThread, onDiscussChange } from "./wiki-discuss-tab.ts";
import { beforeThreadsHtml, findSamePassage, holdPassage, placeExplained, turnLive, type FoundPassage } from "./wiki-discuss-state.ts";
import { currentGroup, explainedCrumbHtml, explainedCrumbText, explainedGroups, explainedRead, explainedListHtml, explainedMarkHtml, groupForLink, insertExplainedMark, otherPageLinks, PAGE_GROUP, readOpenCardMemo, reopenDecision, rowOutcomeOf, type ExplainedGroup, type LoadKind, type OpenNow, type OtherPageLink, type ReopenAsk, type ReopenSource, type RowOutcome } from "./wiki-explained-model.ts";
import { PAGE_CARD_ATTR, hasBox, inlineTurnSub, selectionEndNode } from "./wiki-selection-menu-model.ts";
import { cardStreaming, openCardHere, openPageCard, openThreadCard, openTurnCard, revealCard, setExplainedHooks, threadCardKeys } from "./wiki-selection-menu.ts";
import { GRAPH_ON_CLASS } from "./wiki-graph-view.ts";
import { revealRightPane } from "./wiki-pane-toggle.ts";
import { appendToBar } from "./wiki-quiet-header.ts";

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

/** Whether the document's load was a browser reload: the navigation type
 *  tells a reload from another load in the same tab (which shares
 *  `sessionStorage`); the load's page and the first restore tell the load's
 *  own render from a navigation inside the reader, which keeps the
 *  document's navigation type. */
const loadedByReload: boolean = (() => {
  try {
    const nav = performance.getEntriesByType?.("navigation")?.[0] as { type?: string } | undefined;
    return nav?.type === "reload";
  } catch {
    return false;
  }
})();
/** The page this document load was for: the first page the reader resolved
 *  and rendered in it, whatever the address named it by (`?page=<stem>`, a
 *  relPath the reader resolves to another; fix round 2 batch 2). */
let loadPage: string | null = null;
/** The document's first restore ran (the load's own render; later ones are in-app). */
let firstRestoreDone = false;
/** A card was placed on a page since the document loaded. */
let openedSinceLoad = false;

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

/** The tab is offered here: the wiki agent's gate, and an article to mark
 *  (the page card's own gate, so its turns always have a row here). */
export function explainedOn(): boolean {
  return discussPageOn();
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
  return JSON.stringify(groups.filter((g) => g.id !== PAGE_GROUP).map((g) => [g.id, g.passage, g.held, g.applied, g.appliedFresh]));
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
      insertExplainedMark(a, f.range, el, []);
      placed.add(g.id);
    }
    marksFor = { article: a, sig };
  }
  for (const m of Array.from(a.querySelectorAll<HTMLElement>("[data-explained-mark]"))) {
    const g = groups.find((x) => x.id === m.dataset.explainedMark);
    if (!g || m.dataset.turns === String(g.turns.length)) continue;
    tplOnce ??= document.createElement("template");
    tplOnce.innerHTML = explainedMarkHtml(g.id, g.turns.length);
    const want = tplOnce.content.firstElementChild as HTMLElement;
    for (const name of ["data-turns", "aria-label", "title"]) m.setAttribute(name, want.getAttribute(name) ?? "");
  }
}
// Made on first use: a test's stub `document` may lack createElement at import.
let tplOnce: HTMLTemplateElement | null = null;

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

/** Turns whose Apply outcome no card could show (P6, ruling 1): their
 *  group's row says it until the reader opens that group's card. */
const rowOutcomes = new Set<string>();

/** The routed outcomes by group id (a turn's newest one per group). */
function outcomesFor(groups: ExplainedGroup[]): Map<string, RowOutcome> {
  const out = new Map<string, RowOutcome>();
  for (const g of groups) {
    for (const t of g.turns) {
      if (!rowOutcomes.has(t.key)) continue;
      const o = rowOutcomeOf(t);
      if (o) out.set(g.id, o);
    }
  }
  return out;
}

function paintList(groups: ExplainedGroup[]): void {
  const body = document.getElementById(EXPLAINED_BODY_ID);
  if (!body) return;
  const d = discussionHere();
  const html =
    explainedListHtml(groups, { placed, chatHref: discussPopOutHrefHere(), others: others?.page === pageKey() ? others.links : null, now: Date.now(), read: explainedRead(d), outcomes: outcomesFor(groups) }) +
    beforeThreadsHtml(d?.oneShot);
  if (body.dataset.drawn !== html) {
    // «Before threads» stays open across a repaint the reader opened it for.
    const wasOpen = !!body.querySelector("details[data-explained-before][open]");
    body.innerHTML = html;
    body.dataset.drawn = html;
    const det = body.querySelector<HTMLDetailsElement>("details[data-explained-before]");
    if (det && wasOpen) det.open = true;
  }
}

function syncCrumb(groups: ExplainedGroup[]): void {
  const bc = document.getElementById("wikiBreadcrumb");
  const withPassage = groups.filter((g) => g.id !== PAGE_GROUP && g.passage);
  const cur = currentGroup(groups);
  const btn = document.getElementById(CRUMB_ID);
  if (!bc || !explainedOn() || !cur?.passage) {
    btn?.remove();
    return;
  }
  // Compared by its text: its markup reads back with other escaping (' " &).
  if (btn?.textContent === explainedCrumbText(cur.passage.selection, withPassage.length)) return;
  btn?.remove();
  appendToBar(bc, explainedCrumbHtml(CRUMB_ID, cur.passage.selection, withPassage.length));
}

function syncTab(): void {
  const tab = document.querySelector<HTMLElement>(`[data-conntab="${EXPLAINED_TAB}"]`);
  const on = explainedOn();
  if (tab && tab.hidden === on) tab.hidden = !on;
  // Its collapsed-strip opener shows with it.
  const opener = document.querySelector<HTMLElement>(`[data-pane-open="${EXPLAINED_TAB}"]`);
  if (opener && opener.hidden === on) opener.hidden = !on;
  if (!on && tab?.classList.contains("active")) deps?.switchTab("conn");
}

/** The articles a card was already opened again for (a reload's
 *  `sessionStorage`, or a link in): once per page render. */
const restoredFor = new WeakSet<Element>();

/** What is open now, for a reopen of the group whose first turn is `firstKey`. */
function openNow(firstKey: string | null): OpenNow {
  const card = openCardHere();
  if (!card) return "none";
  const keys = card.hasAttribute("data-sel-turn") ? threadCardKeys(card) : [];
  if (firstKey && keys[0] === firstKey) {
    if (cardShown(card)) return "same-shown";
    return document.getElementById("articleWrap")?.classList.contains(GRAPH_ON_CLASS) ? "same-graph" : "same-hidden";
  }
  if (cardStreaming(card) || keys.some((k) => {
    const t = discussTurnForCard(k)?.turn;
    return !!t && turnLive(t);
  })) return "other-streaming";
  // A draft: any text but whitespace in the card's follow-up box.
  if (card.querySelector<HTMLInputElement>("[data-sel-followup-input]")?.value.trim()) return "other-draft";
  return keys.length ? "other-idle" : "other-classic";
}

/** On the page where the reader can see it: hidden with its text (a lens,
 *  graph mode) is not. Out for a render of its page it comes back, and where
 *  nothing is laid out there is no telling: both count as shown. A closed
 *  Fold does not hide a card (it sits after the Fold, and measured in
 *  Chromium its anchor keeps a box). */
function cardShown(card: HTMLElement): boolean {
  const wrap = document.getElementById("articleWrap");
  return !card.isConnected || !wrap || !hasBox(wrap) || hasBox(card);
}

/** Ask the one reopen policy for group `g`; `render` and `passage` only for an Apply's end. */
function askReopen(source: ReopenSource, g: ExplainedGroup, load: LoadKind, render = false, passage?: ReopenAsk["passage"]) {
  return reopenDecision({ source, open: openNow(g.turns[0]?.key ?? null), load, openedSinceLoad, render, passage });
}

/** Where a card placed at `f` would stand: the text `insertCard` anchors it
 *  to (its passage's last character) decides, as `syncCardVisibility` shows
 *  it; graph mode hides the whole article; where nothing is laid out there is
 *  no telling, and it counts as shown. */
function passageSeen(f: FoundPassage): NonNullable<ReopenAsk["passage"]> {
  const wrap = document.getElementById("articleWrap");
  const a = article();
  if (wrap?.classList.contains(GRAPH_ON_CLASS)) return "graph";
  if (!wrap || !a || !hasBox(wrap)) return "shown";
  const end = selectionEndNode(f.range, a);
  const el = end.nodeType === 1 ? (end as Element) : end.parentElement;
  return !el || hasBox(el) ? "shown" : "lens";
}

/** After the page's turns are read: the card a link names, else the one
 *  `sessionStorage` says was open, each only as `reopenDecision` allows (a
 *  render of the page puts its own card back). */
function maybeRestore(groups: ExplainedGroup[]): void {
  const a = article();
  const d = discussionHere();
  if (!deps || !a || restoredFor.has(a) || !d || !(d.whoKnown || d.load === "done") || !explainedOn()) return;
  restoredFor.add(a);
  const first = !firstRestoreDone;
  firstRestoreDone = true;
  const load: LoadKind = !(first && loadPage === pageKey()) ? "in-app" : loadedByReload ? "reload" : "load";
  const link = pendingLink;
  pendingLink = null;
  if (link) dropTurnParam();
  if (link && link.relPath === deps.relPath()) {
    const g = groupForLink(groups, link.turn);
    if (!g) return;
    // The whole-page group opens the page card scrolled to the linked turn
    // (P6, ruling 2), by the same link rule as any card.
    if (g.id === PAGE_GROUP) {
      const t = g.turns.find((x) => x.turnId === link.turn) ?? g.turns[g.turns.length - 1];
      if (askReopen("link", g, load).place) openGroup(g.id, { turnKey: t?.key });
      return;
    }
    if (askReopen("link", g, load).place && !openGroup(g.id)) openTab();
    return;
  }
  const memo = readOpenCardMemo(ssGet(memoKey(deps.wiki(), deps.relPath() ?? "")));
  const g = memo ? groupForLink(groups, memo.turn) : null;
  // The page card is a card like the others since P6: its memo reopens it
  // (PR 920 fix round 1 F2).
  // Where the page stays (class check, reload scroll): a `#hash` that names
  // an element in the article, by the reader's own resolution, keeps that
  // element where it is, whichever of the hash reveal and this reopen ran
  // first; with none (no hash, a stale one) the card comes into view, as the
  // render leaves the article at its top.
  if (g && askReopen("memo", g, load).place) {
    const wrap = document.getElementById("articleWrap");
    const target = wrap ? hashTargetFor(wrap) : null;
    const before = target?.getBoundingClientRect().top;
    openGroup(g.id, { collapsed: memo!.collapsed, scroll: target ? "none" : "card" });
    if (wrap && target && before !== undefined) wrap.scrollTop += target.getBoundingClientRect().top - before;
    return;
  }
  // Not reopened: the memo says what is open now (a thread card), else nothing.
  rememberCard(true);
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
  // A page card with no numbered turn (empty) has nothing to reopen: the
  // memo of the card it replaced goes (PR 920 fix round 1 F2).
  if (!turn?.turnId) {
    if (card.hasAttribute(PAGE_CARD_ATTR)) ssSet(key, null);
    return;
  }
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
  if (loadPage === null && deps.relPath()) loadPage = pageKey();
  syncTab();
  const groups = explainedOn() ? groupsHere() : [];
  syncMarks(groups);
  syncCrumb(groups);
  if (tabShown()) {
    paintList(groups);
    void loadOthers();
    // The full read, once per page: its one-shot turns are «Before threads».
    if (explainedOn() && !discussionHere()?.load) loadDiscussThread(false);
  }
  maybeRestore(groups);
  rememberCard(false);
}

/** Show the tab to show the reader something there: an Apply's outcome on
 *  its row, «Ask here»'s D10 row, a D10 group opened from a link or the
 *  crumb. The right pane is unfolded and focus left first, as the Discuss
 *  tab's `openDiscussTab` did: a tab switched inside a folded pane or in
 *  focus mode shows nothing (PR 920 fix round 1 G1). */
function openTab(): void {
  if (!deps || !explainedOn()) return;
  revealRightPane();
  deps.switchTab(EXPLAINED_TAB);
  schedule();
}

/** What opening a group scrolls: `reveal` the card and its passage, flashed
 *  (a row, a link, the crumb); `card` the card alone (a reload's memo with no
 *  hash target); `none` nothing (an Apply's reopen, which `finishApply`
 *  reveals; a memo whose hash names an element in the article). */
type GroupScroll = "reveal" | "card" | "none";

/**
 * Open group `id`'s card at its passage with every turn, or bring the open
 * one into view. The whole-page group opens the page card under the title
 * (P6, D13), scrolled to `turnKey` when given (ruling 2). Null when the group
 * has no place (D10) or no card opened. The group's outcome line, if an
 * Apply put one on its row, is done: the card shows the outcome now.
 * `scroll` is {@link GroupScroll}.
 */
function openGroup(id: string, o: { collapsed?: boolean; scroll?: GroupScroll; turnKey?: string } = {}): HTMLElement | null {
  const scroll = o.scroll ?? "reveal";
  const quiet = scroll === "none";
  const g = groupsHere().find((x) => x.id === id);
  if (!g) return null;
  if (g.id === PAGE_GROUP) {
    const card = openPageCard({ scrollTo: o.turnKey ?? g.turns[g.turns.length - 1]?.key, quiet, collapsed: o.collapsed });
    if (card) for (const t of g.turns) rowOutcomes.delete(t.key);
    return card;
  }
  const keys = g.turns.map((t) => t.key);
  const open = openThreadCard();
  const a = article();
  const f = placeGroup(g);
  if (open?.isConnected && threadCardKeys(open)[0] === keys[0]) {
    revealCard(open);
    if (a && f && scroll === "reveal") revealRange(a, f.range, f.block);
    return open;
  }
  if (!f || !a) return null;
  const d = discussionHere();
  const name = d?.userId ? discussUserNameHere(d.userId) : null;
  const card = openTurnCard({ keys, kind: g.action === "follow" ? "follow" : g.action === "ask" ? "ask" : "explain", range: f.range, held: g.held, collapsed: o.collapsed, sub: inlineTurnSub(name), quiet });
  if (card && scroll === "reveal") revealRange(a, f.range, f.block);
  if (card) for (const t of g.turns) rowOutcomes.delete(t.key);
  return card;
}

/** D6: the selection's copy, compared with each explained group's place. A
 *  follow-up («Oppfølging») group counts too, so an Explain pressed second
 *  opens that card instead of stacking a second mark (fix round 1 batch 5).
 *  «Add to Oppfølging» pressed second does not come here (the menu calls this
 *  hook for Explain only), so it can still put a second group on one copy. */
function reExplain(range: Range): boolean {
  const wrap = document.getElementById("articleWrap");
  if (!wrap || !explainedOn()) return false;
  const held = holdPassage(wrap, range);
  const copy = held ? findSamePassage(wrap, held) : null;
  if (!copy) return false;
  for (const g of groupsHere()) {
    if (g.id === PAGE_GROUP) continue;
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

/** Where an Apply's outcome lands when no card shows its turn (Discuss v3
 *  P5): its card opened again (over no card or an idle one) where its passage
 *  shows (the page card for a whole-page turn, P6), its own card (shown, or
 *  hidden by a lens when `render`), or null for its group's row, as
 *  `reopenDecision` says. A turn parked out of the thread
 *  (`closedCardTurns`) has no group here: null, and no row shows it. */
function reopenFor(key: string, render: boolean): HTMLElement | null {
  const g = groupsHere().find((x) => x.turns.some((t) => t.key === key));
  if (!g) return null;
  const f = placeGroup(g);
  const r = askReopen("apply", g, "in-app", render, f ? passageSeen(f) : "shown");
  if (r.outcome === "open-card") return openThreadCard();
  return r.place ? openGroup(g.id, { scroll: "none" }) : null;
}

/** An Apply's outcome no card can show (P6, ruling 1): the tab is shown and
 *  the turn's group's row says the outcome on one line. */
function outcomeToRow(key: string): void {
  rowOutcomes.add(key);
  openTab();
}

/** «Change the wording» with no card showing turn `key` (P6, ruling 1): the
 *  card of its group, opened as a row opens it. */
function openFor(key: string): HTMLElement | null {
  const g = groupsHere().find((x) => x.turns.some((t) => t.key === key));
  return g ? openGroup(g.id, { turnKey: key }) : null;
}

/** Wire the tab once, at boot. */
export function initExplained(d: ExplainedDeps): void {
  deps = d;
  onDiscussChange(schedule);
  setExplainedHooks({
    reExplain,
    cardChanged: () => {
      if (openCardHere()) openedSinceLoad = true;
      rememberCard(true);
      schedule();
    },
    reopen: reopenFor,
    outcomeToRow,
    openFor,
    showList: openTab,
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
      const g = currentGroup(groupsHere());
      if (g && !openGroup(g.id)) openTab();
      return;
    }
    // The shell switches to the tab on this click: paint it once it shows.
    if (t.closest(`[data-conntab="${EXPLAINED_TAB}"]`)) schedule();
  });
}
