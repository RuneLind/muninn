/// <reference lib="dom" />
/**
 * The selection menu (Discuss v2 PR 5, mimir plan muninn-wiki-discuss-v2):
 * a bar at the selection and a right-click menu with the same actions (D2),
 * answered in inline cards under the paragraph (D3). It replaces the
 * breadcrumb's selection-gated ✨ Explain and ✓ Fact check; the whole-page
 * 🔎 Fact check stays in the breadcrumb. The pure half (actions, markup, key
 * chips, where a card goes) is `wiki-selection-menu-model.ts`.
 *
 * - The bar shows on the `mouseup` that ends a selection in the article
 *   (the old Explain pill's trigger and checks: a page, not the graph, 3–1,500
 *   characters), and on a selection that settles after a touch or pen press
 *   (a long-press ends with no `mouseup`: `queueTouchSettle`), never on the
 *   keyboard's Shift+arrow steps. A right-click inside the selection opens
 *   the menu instead; ⇧-right-click, or a right-click outside the selection, is the browser's.
 * - «Explain with context» on a wiki with a wiki agent is a turn of the page's
 *   thread, sent through `startInlineTurn` (`wiki-discuss-tab.ts`, which
 *   holds the turn records). Its card repaints on `onDiscussChange` and links
 *   to the thread in /chat. Where the thread cannot take it (the selection is no
 *   passage, or a turn of the discussion is still running) the card streams
 *   the classic `/api/wiki/explain` answer instead. Without an agent (and on
 *   an explainer, whose card goes before its frame) the card streams that
 *   classic answer too: never in place of the page.
 * - «Where else» and «History» read `GET /api/wiki/mentions` (no model), for
 *   a selection the route accepts as a key (one line, 3–80 characters); a key
 *   found in the selection gets its own chip, which opens its Trace
 *   (`wiki-key-trace.ts`, PR 6). The answers are cached in
 *   `wiki-mentions-fetch.ts`, which a page render clears.
 * - «Fact check» is the existing selection fact check; «Add to Oppfølging»
 *   (a page with an `Oppfølging` heading and an agent) is an Edit turn whose
 *   proposed-edit card and Apply are the pane's.
 *
 * - An Explain or Oppfølging card still open when the same page renders again
 *   (an in-place reload, an Apply from the pane) is put back at its passage,
 *   a copy whose surroundings, read in DOM order off the live range when the
 *   card opened (`holdPassage`), still match (`findSamePassage`), or at the
 *   article's top with a note when there is none; its classic stream keeps
 *   running meanwhile. A card is shown exactly while the element its
 *   selection ends in is laid out (`syncCardVisibility`).
 *   Not on another page.
 * - Keyboard: the ContextMenu key or ⇧F10 opens the menu at the selection
 *   with focus on its first item; arrows move (↑/↓ in the menu, ←/→ in the
 *   bar), Escape closes with focus back where it was. The bar hides while its
 *   selection is scrolled out of the article pane; a scroll that moves the
 *   selection closes the menu.
 *
 * - Who answers (Discuss v3 P1): Explain's tooltip is drawn by the bar (a
 *   native `title` cannot hold a control): the sentence, then «Runs as
 *   <user> · <model> · <connector> · Change…», the user the next turn runs as
 *   (`discussRunsAsHere`, «…» while the page's light read is pending) and the
 *   page payload's `discussWho`. «Change…» opens the who box: the users to
 *   pick from (a pick is rule R3, `pickDiscussUser`, and closes the open turn
 *   card), the bot and where it comes from, the model with «Change on /models
 *   ↗». A wiki pinned to a bot that is missing has no one to answer: the
 *   tooltip says so and Explain is the classic one. A turn card's head names
 *   the same user, set when it is placed; placed while no read has named
 *   the user (pending or refused), it is filled once from its own turn, and
 *   a refused one says «not sent» (R6, `fillPendingWho`). The
 *   who box follows the bar and hides with it; Escape closes it either way.
 *   The menu (right-click, ⇧F10) has the same «Runs as» line under Explain
 *   and «Change…» as a menu item the arrows reach; that who box opens beside
 *   the menu, and closing it puts focus back on «Change…».
 * - «Follow up» (Discuss v3 P2): a thread card holds the keys of its turns
 *   (`data-sel-turns`) and paints each; its foot's box sends an Explore turn
 *   naming the card's first turn as its origin, about the passage that turn
 *   stored (`sendFollowUp`), so it works with the selection gone. The held
 *   passage is read before the first POST and stored with it (D12).
 *   «⌘ Continue in Claude Code» once the card has two turns (D4), «Open in
 *   chat ↗» in place of «Open in Discuss →», Collapse and «⧉ Copy answer».
 *   A send refused 409 `closed` closes the card and says so.
 * - «Put in the page» (Discuss v3 P3): «✎ Put this in the page» in the
 *   card's box sends an Edit turn (the box's text, else `PUT_QUESTION`), as
 *   does a box «Change the wording» filled (`data-sel-edit-next`) and an
 *   overtaken edit's «Ask again»; the diff, Apply and its outcomes stay on the
 *   card, found by any of its turns (`setInlineCardHooks`); with no card to
 *   show it, the Explained tab's row does (P6). After an Apply that wrote,
 *   the render puts the card back at its passage, else at the edit's new text
 *   (`appliedEditTarget` on the place the Apply stored), else at the top.
 * - The page card (Discuss v3 P6, D13): 💬 Discuss in the page header opens
 *   a card under the article head (`openPageCard`) that holds every turn of
 *   the thread with no passage (typed in the retired Discuss tab, from /chat,
 *   or in its own box); its box sends a turn with no passage. «Ask here» in
 *   P1's panel answers in a card at the passage it captured, or in the page
 *   card (`askCard`); a passage it cannot place any more is a D10 row.
 * - «One button» (Discuss v3 P1): the handoff's passage control is a bar item
 *   («⌘ Ask Claude Code», or «💬 Ask about this» where the wiki has an agent
 *   and no handoff), offered up to the handoff's own bound: a selection past
 *   the bar's 1,500 characters gets only it and Copy.
 *
 * The bar's Explain, Fact check and handoff keep the ids `#wikiExplainBtn`,
 * `#wikiFactcheckBtn` and `#wikiDiscussHandoffBtn`, and every egress action
 * carries `data-selact`, which the read-only selectors name. Actions run on
 * `mousedown` (its default prevented, so the selection stays), as the old
 * buttons did, and on a keyboard `click`.
 */

import { ownLang } from "./wiki-reader-language.ts";
import { copyText } from "./copy-path.ts";
import { makeSseFrameParser } from "./client-runtime.ts";
import { enhanceConfidenceHtml, renderStreamingBody } from "./wiki-ask-render.ts";
import { readerSelectionText } from "./wiki-lens.ts";
import { nearestHeading } from "./wiki-nearest-heading.ts";
import { discussHandoffMode, mayBePassage, openDiscussHandoff, readSelectionPassage } from "./wiki-discuss-handoff.ts";
import {
  discussAgentOn,
  discussPageOn,
  discussionHere,
  loadDiscussThread,
  type AskPlace,
  discussRunsAsHere,
  discussHeldOffHere,
  discussSendBlocked,
  discussTurnForCard,
  discussUserNameHere,
  discussWhoUsersHere,
  retryDiscussWho,
  discussPopOutHrefHere,
  onDiscussChange,
  pickDiscussUser,
  previewDiscussCard,
  setInlineCardHooks,
  startInlineTurn,
} from "./wiki-discuss-tab.ts";
import { revealRange } from "./wiki-hash-target.ts";
import { HANDOFF_QUESTION_MAX, HANDOFF_SELECTION_MAX } from "../../../wiki/discuss-bounds.ts";
import { appliedEditPlace, appliedEditTarget, DISCUSS_REWORD_PROMPT, discussTurnBodyParts, findSamePassage, holdPassage, patchKeyedChildren, rewordDraft, startsWithPrompt, turnLive, type DiscussPassage, type DiscussTurnView, type FoundPassage, type HeldPassage } from "./wiki-discuss-state.ts";
import {
  CARD_CLOSED_ELSEWHERE,
  cardContinueHtml,
  cardTurnHtml,
  EXPLAIN_QUESTION,
  FOLLOW_QUESTION,
  PAGE_CARD_ATTR,
  PAGE_CARD_CLOSED_ELSEWHERE,
  PAGE_CARD_EMPTY,
  PAGE_PUT_QUESTION,
  PUT_QUESTION,
  SEND_AS_EDIT,
  SEL_BAR_ID,
  SEL_CARD_CLASS,
  SEL_HANDOFF_BTN_ID,
  SEL_MENU_ID,
  SEL_MENU_WHO_ID,
  SEL_TIP_ID,
  SEL_WHO_ID,
  detectKeys,
  followHeading,
  hasBox,
  historyHtml,
  inlineCardAnchor,
  inlineCardHtml,
  keyKindsFrom,
  inlineTurnSub,
  selRunsAsHtml,
  selTipHtml,
  selWhoFrom,
  selWhoHtml,
  selBarHtml,
  selMenuOffers,
  selectionEndNode,
  selMenuHtml,
  selMenuItems,
  whereElseHtml,
  type CardKind,
  type SelAction,
  type SelMenuItem,
  type SelWho,
} from "./wiki-selection-menu-model.ts";
import { WIKI_READ_SLICE_HIDDEN_SELECTOR, wikiToolsFlag } from "./wiki-read-slice.ts";
import type { KeyKind } from "../../../wiki/key-kinds.ts";
import { clearMentionsCache, fetchMentions } from "./wiki-mentions-fetch.ts";
import { hideKeyPeek, openTrace } from "./wiki-key-trace.ts";

export { MENTIONS_FRESH_MS } from "./wiki-mentions-fetch.ts";

export const SEL_MIN_CHARS = 3;
export const SEL_MAX_CHARS = 1500;
/** A right-click this close to the selection's text counts as on it. */
const ON_SELECTION_PX = 4;

export interface SelectionMenuDeps {
  /** The served wiki's registry name, for the mentions route. */
  wiki(): string;
  /** The open page's relPath and name (null off a page). */
  relPath(): string | null;
  currentName(): string | null;
  /** The open page's type (`explainer` takes the iframe path). */
  pageType(): string | null;
  /** The graph section's id: never a selection from there. */
  graphId: string;
  /** The classic Explain's `/api/wiki/explain` URL, for an inline card. */
  explainUrl(sel: string, heading: string): string;
  /** The selection fact check (an Ask turn in the article pane). */
  factcheck(sel: string, heading: string): void;
  hrefFor(relPath: string): string;
}

interface Shown {
  text: string;
  heading: string;
  /** Past the bar's own bound, within the handoff's: only the handoff and Copy. */
  long?: boolean;
  /** The selection's range when it was shown (null on an explainer). */
  range: Range | null;
  explainer: boolean;
  items: SelMenuItem[];
}

let deps: SelectionMenuDeps | null = null;
let shown: Shown | null = null;
/** The page's reader flags (`setSelectionMenuPage`). */
let page: { mentions: boolean; trackerProjects: string[]; kinds: KeyKind[]; who: SelWho | null | undefined } = { mentions: false, trackerProjects: [], kinds: [], who: undefined };
/** The markup each turn card body was drawn from. */
const drawnBody = new WeakMap<Element, string>();
let repositionQueued = false;
/** An action ran on a press: the release that follows lands on the article
 *  under the bar (now hidden) and must not show the bar again. The next
 *  press clears it. */
let actedOnPress = false;
/** The open Explain / Oppfølging / Trace card, kept so a render of its page can put
 *  it back; `passage` null when the page's text has no copy of it to find. */
let held: { el: HTMLElement; wiki: string; relPath: string; passage: HeldPassage | null; page?: true } | null = null;
let reattachQueued = false;
/** Until then a `contextmenu` belongs to the keyboard gesture that opened the menu. */
let keyMenuUntil = 0;
const KEY_MENU_MS = 500;
/** The article element that had focus when the keyboard opened the menu. */
let keyOpener: HTMLElement | null = null;

function bar(): HTMLElement {
  let el = document.getElementById(SEL_BAR_ID);
  if (el) return el;
  el = document.createElement("div");
  el.id = SEL_BAR_ID;
  el.lang = "en";
  el.setAttribute("role", "toolbar");
  el.setAttribute("aria-label", "Selection");
  el.style.display = "none";
  document.body.appendChild(el);
  return el;
}

function menu(): HTMLElement {
  let el = document.getElementById(SEL_MENU_ID);
  if (el) return el;
  el = document.createElement("div");
  el.id = SEL_MENU_ID;
  el.lang = "en";
  el.setAttribute("role", "menu");
  el.setAttribute("aria-label", "Selection");
  el.style.display = "none";
  document.body.appendChild(el);
  return el;
}

// ── Who answers: Explain's tooltip and the who box (Discuss v3 P1) ──────

/** The tooltip's «Runs as» part for the page shown: undefined where Explain
 *  is no thread turn (no agent, an explainer's selection). */
function tipWho(): SelWho | null | undefined {
  return shown?.explainer || !discussAgentOn() ? undefined : page.who;
}

/** Put Explain's tooltip into the bar, right after Explain (so Tab goes from
 *  Explain to «Change…»), hidden until Explain is hovered or focused. */
function mountTip(b: HTMLElement): void {
  const explain = b.querySelector('[data-selact="explain"]');
  if (!explain) return;
  const tip = document.createElement("div");
  tip.id = SEL_TIP_ID;
  tip.setAttribute("role", "tooltip");
  tip.innerHTML = selTipHtml(tipWho(), discussRunsAsHere());
  explain.after(tip);
}

let tipTimer: ReturnType<typeof setTimeout> | null = null;
const TIP_HIDE_MS = 280;

function showTip(): void {
  if (tipTimer) clearTimeout(tipTimer);
  tipTimer = null;
  const tip = document.getElementById(SEL_TIP_ID);
  if (!tip) return;
  if (tipWho()) retryDiscussWho();
  refreshTip();
  tip.style.display = "block";
}

/** Hide the tooltip, at once or after a short delay (the pointer may be on its way into it). */
function hideTip(now = false): void {
  if (tipTimer) clearTimeout(tipTimer);
  tipTimer = null;
  const run = () => {
    tipTimer = null;
    const tip = document.getElementById(SEL_TIP_ID);
    // Kept while focus is in it or on Explain (the keyboard's way to «Change…»).
    const active = document.activeElement;
    if (!now && tip && active && (tip.contains(active) || active.id === "wikiExplainBtn")) return;
    if (tip) tip.style.display = "none";
  };
  if (now) run();
  else tipTimer = setTimeout(run, TIP_HIDE_MS);
}

/** The «Runs as» part again (the read landed, a pick), its «Change…» button
 *  left in place so focus on it survives. */
function refreshTip(): void {
  const tip = document.getElementById(SEL_TIP_ID);
  if (!tip) return;
  const who = tipWho();
  const span = tip.querySelector<HTMLElement>("[data-seltip-who]");
  const hasChange = !!tip.querySelector("[data-selwho-open]");
  if (span && who !== undefined && hasChange === !!who) {
    const html = selRunsAsHtml(who, discussRunsAsHere());
    if (span.innerHTML !== html) span.innerHTML = html;
    return;
  }
  const html = selTipHtml(who, discussRunsAsHere());
  if (tip.innerHTML !== html) tip.innerHTML = html;
}

/** A pick's refusal, shown in the box until it is drawn for another reason. */
let whoMessage: string | null = null;

function whoBox(): HTMLElement {
  let el = document.getElementById(SEL_WHO_ID);
  if (el) return el;
  el = document.createElement("div");
  el.id = SEL_WHO_ID;
  el.lang = "en";
  // A group, never a dialog: `modalOpen()` reads every visible dialog as modal.
  el.setAttribute("role", "group");
  el.setAttribute("aria-label", "Who answers");
  el.style.display = "none";
  document.body.appendChild(el);
  return el;
}

function whoBoxOpen(): boolean {
  const el = document.getElementById(SEL_WHO_ID);
  return !!el && el.style.display !== "none";
}

function paintWhoBox(): void {
  const el = document.getElementById(SEL_WHO_ID);
  const who = page.who;
  if (!el || !who || !deps) return;
  const users = discussWhoUsersHere();
  const html = selWhoHtml({ wiki: deps.wiki(), who, runsAs: discussRunsAsHere(), users: users.users, choosable: users.choosable, message: whoMessage });
  if (el.innerHTML !== html) {
    const focused = (document.activeElement as HTMLElement | null)?.getAttribute?.("data-selwho-user");
    el.innerHTML = html;
    if (focused) el.querySelector<HTMLElement>(`[data-selwho-user="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }
}

/** The menu's «Change…» item that opened the who box (focus goes back to it). */
let whoOpener: HTMLElement | null = null;

/** «Change…»: the who box, under the bar (beside the menu when the menu's
 *  item opened it), focus on its current user (else its ✕). */
function openWhoBox(from: HTMLElement | null): void {
  if (!page.who) return;
  whoOpener = from?.closest?.(`#${SEL_MENU_ID}`) ? from : null;
  const el = whoBox();
  whoMessage = null;
  el.style.display = "block";
  el.style.visibility = "";
  retryDiscussWho();
  paintWhoBox();
  hideTip(true);
  placeWhoBox();
  (el.querySelector<HTMLElement>('[data-selwho-user][aria-pressed="true"]') ?? el.querySelector<HTMLElement>("[data-selwho-user]") ?? el.querySelector<HTMLElement>("[data-selwho-close]"))?.focus({ preventScroll: true });
}

/** Put the open who box under the bar (above it when there is no room). The
 *  bar's placing calls it too, so the box follows the selection. */
function placeWhoBox(): void {
  const el = document.getElementById(SEL_WHO_ID);
  if (!el || el.style.display === "none") return;
  const w = el.offsetWidth || 360;
  const h = el.offsetHeight || 220;
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 768;
  const m = document.getElementById(SEL_MENU_ID);
  if (m && m.style.display !== "none") {
    // Beside the menu (right of it, else left), level with its «Change…».
    const r = m.getBoundingClientRect();
    const at = whoOpener?.isConnected ? whoOpener.getBoundingClientRect().top : r.top;
    const left = r.right + 6 + w <= vw - 4 ? r.right + 6 : r.left - w - 6;
    el.style.left = `${clamp(left, 4, Math.max(4, vw - w - 4))}px`;
    el.style.top = `${clamp(at, 4, Math.max(4, vh - h - 4))}px`;
    return;
  }
  const b = document.getElementById(SEL_BAR_ID)?.getBoundingClientRect();
  const top = b ? (b.bottom + 6 + h > vh - 4 && b.top - h - 6 > 4 ? b.top - h - 6 : b.bottom + 6) : 8;
  el.style.left = `${clamp(b?.left ?? 8, 4, Math.max(4, vw - w - 4))}px`;
  el.style.top = `${clamp(top, 4, Math.max(4, vh - h - 4))}px`;
}

/** Close the who box; focus back, when it was inside the box, on the menu's
 *  «Change…» that opened it while the menu shows, else on the bar's Explain. */
function closeWhoBox(): void {
  const el = document.getElementById(SEL_WHO_ID);
  if (!el) return;
  const focusIn = el.contains(document.activeElement);
  const opener = whoOpener;
  whoOpener = null;
  el.style.display = "none";
  whoMessage = null;
  if (!focusIn) return;
  const m = document.getElementById(SEL_MENU_ID);
  if (opener?.isConnected && m && m.style.display !== "none" && m.contains(opener)) opener.focus({ preventScroll: true });
  else document.getElementById("wikiExplainBtn")?.focus({ preventScroll: true });
}

/** A user picked in the who box (rule R3): refused while a turn runs (said in
 *  the box); else the thread is that user's now, so the open turn card closes. */
function pickWho(userId: string): void {
  const cur = discussRunsAsHere();
  if (cur.state === "user" && cur.userId === userId) return;
  const r = pickDiscussUser(userId);
  if ("refused" in r) {
    whoMessage = r.refused;
    paintWhoBox();
    return;
  }
  whoMessage = null;
  for (const card of Array.from(document.querySelectorAll(`#articleWrap .${SEL_CARD_CLASS}[data-sel-turn]`))) {
    if (held?.el === card) held = null;
    card.remove();
    dropCard(card);
  }
  if (held?.el.hasAttribute("data-sel-turn")) {
    dropCard(held.el);
    held = null;
  }
  paintWhoBox();
  refreshTip();
}

/** Is the bar or the menu on screen? (A bar hidden while its selection is
 *  scrolled away is not.) */
export function selectionMenuOpen(): boolean {
  return [SEL_BAR_ID, SEL_MENU_ID].some((id) => {
    const el = document.getElementById(id);
    return !!el && el.style.display !== "none" && el.style.visibility !== "hidden";
  });
}

/** Hide both, with Explain's tooltip and the who box. Focus inside them goes
 *  back where the keyboard opened the menu from (a `[tabindex]` container in
 *  the article, `keyOpener`), else to the page. */
export function hideSelectionMenu(): void {
  shown = null;
  const back = keyOpener;
  keyOpener = null;
  const b = document.getElementById(SEL_BAR_ID);
  const m = document.getElementById(SEL_MENU_ID);
  const w = document.getElementById(SEL_WHO_ID);
  const active = document.activeElement as HTMLElement | null;
  const focusIn = !!active && (!!b?.contains(active) || !!m?.contains(active) || !!w?.contains(active));
  hideTip(true);
  if (w) w.style.display = "none";
  if (b) b.style.display = "none";
  if (m) m.style.display = "none";
  if (!focusIn) return;
  if (back?.isConnected) back.focus({ preventScroll: true });
  else active?.blur?.();
}

/** Does the mentions route answer this viewer on the page shown? (The key peek's gate.) */
export function selectionMenuMentionsOn(): boolean {
  return page.mentions;
}

/** Per page render: the reader payload's mentions flag, tracker projects, key
 *  kinds and who answers a Discuss turn (`discussWho`, Discuss v3 P1). */
export function setSelectionMenuPage(reader: { mentions?: unknown; trackerProjects?: unknown; keyKinds?: unknown; discussWho?: unknown } | null | undefined): void {
  page = {
    mentions: reader?.mentions === true,
    trackerProjects: Array.isArray(reader?.trackerProjects) ? (reader.trackerProjects as unknown[]).filter((p): p is string => typeof p === "string") : [],
    kinds: keyKindsFrom(reader?.keyKinds),
    who: reader && "discussWho" in reader ? selWhoFrom(reader.discussWho) : undefined,
  };
  // The page rendered again (navigation, a reload, an Apply's commit): what
  // the files and history say may have moved.
  clearMentionsCache();
  hideKeyPeek();
  if ((held || inlineCards.size) && !reattachQueued) {
    reattachQueued = true;
    // After the rest of the render: its enhancements must not run over the card.
    const run = () => {
      reattachQueued = false;
      reattachCard();
      sweepInlineCards();
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 0);
  }
}

/** Is `card` the held card, on the page still shown? (Its stream keeps running.) */
function cardHeld(card: Element): boolean {
  return !!held && held.el === card && !!deps && deps.wiki() === held.wiki && deps.relPath() === held.relPath;
}

const MOVED_CLASS = "wiki-sel-card-moved";
/** The note on a card whose passage is not on the page as it was. */
export const MOVED_GONE = "The passage this answers is no longer on the page as it was.";
/** The note on a card whose passage is no text the page can be searched for
 *  (a diagram's labels, a control): the page rendered again, so its place is lost. */
export const MOVED_UNFINDABLE = "The page was drawn again, and the passage this answers is not text it can be searched for (a diagram or a control), so its place is not known.";

/** The held card, taken out by a render of its page: back under its passage,
 *  or at the article's top saying the passage is gone. Dropped on another
 *  page. A card with an applied edit (Discuss v3 P3) that its passage's own
 *  place no longer holds (the edit rewrote it) goes to the edit's new text,
 *  found by the text around it ({@link appliedCardPlace}). */
function reattachCard(): void {
  const h = held;
  if (!h || h.el.isConnected) return;
  if (!cardHeld(h.el)) {
    held = null;
    dropCard(h.el);
    return;
  }
  const key = h.el.getAttribute("data-sel-turn");
  const wrap = document.getElementById("articleWrap");
  const a = article();
  // Not a page view (an Ask answer took the pane): kept for the page's next render.
  if (!wrap || !a) return;
  // The page card (P6) has no passage: back under the article head, and after
  // its own Apply the edit's new text is shown.
  if (h.page) {
    const justApplied = appliedHere === h.el;
    appliedHere = null;
    insertPageCard(h.el);
    paintTurnCard(h.el);
    if (justApplied && h.el.hasAttribute("data-sel-collapsed")) setCollapsed(h.el, false);
    if (!justApplied) {
      h.el.scrollIntoView?.({ block: "nearest" });
      return;
    }
    h.el.querySelector<HTMLElement>(".wiki-discuss-edit-done")?.focus({ preventScroll: true });
    // The card is at the top, away from the edit, so the new text is revealed
    // instead, once the render's own scroll to the top has run (as the tab did).
    const reveal = () => {
      const now = article();
      const f = now && h.el.isConnected ? appliedCardPlace(h.el, now) : null;
      if (now && f) revealRange(now, f.range, f.block);
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(reveal);
    else setTimeout(reveal, 0);
    return;
  }
  // Only a copy with its own surroundings still around it: a copy of the
  // words elsewhere, after the passage itself was rewritten, is not its place.
  // An edit elsewhere leaves the passage alone, so this comes first.
  const found = (h.passage ? findSamePassage(wrap, h.passage) : null) ?? appliedCardPlace(h.el, a);
  const justApplied = appliedHere === h.el;
  appliedHere = null;
  h.el.querySelector(`.${MOVED_CLASS}`)?.remove();
  if (found) insertCard(h.el, found.range);
  else {
    const why = h.passage ? MOVED_GONE : MOVED_UNFINDABLE;
    h.el.querySelector(".wiki-sel-card-head")?.insertAdjacentHTML("afterend", `<div class="wiki-discuss-hint ${MOVED_CLASS}" role="status">${why}</div>`);
    cardAnchor.delete(h.el);
    a.insertBefore(h.el, a.firstChild);
    h.el.style.display = "";
  }
  if (key) paintTurnCard(h.el);
  backHooks.get(h.el)?.();
  // Folded while Apply ran: the outcome is in the body a fold hides.
  if (justApplied && h.el.hasAttribute("data-sel-collapsed")) setCollapsed(h.el, false);
  if (justApplied && found) {
    revealRange(a, found.range, found.block);
    // The reveal may have shown a fold the card sits in (a status block's
    // folded row): show the card now, before it takes focus.
    syncCardVisibility();
  }
  h.el.scrollIntoView?.({ block: "nearest" });
  if (justApplied) h.el.querySelector<HTMLElement>(".wiki-discuss-edit-done")?.focus({ preventScroll: true });
}

/** The card whose Apply wrote the page, until the render that follows puts it back. */
let appliedHere: HTMLElement | null = null;

/** Where a card's newest applied edit put its new text: the edit's `after`
 *  read as rendered words, told from other copies by the page text around it
 *  (the place the Apply stored, else its preview). Null without an applied
 *  edit, or one applied before P3 stored no place and no preview is held. */
function appliedCardPlace(card: Element, a: Element): FoundPassage | null {
  const place = cardKeys(card)
    .map((k) => appliedEditPlace(discussTurnForCard(k)?.turn.edit))
    .filter((p) => !!p && !!p.after.trim())
    .at(-1);
  return place ? appliedEditTarget(a, place) : null;
}

function article(): HTMLElement | null {
  return document.querySelector<HTMLElement>("#articleWrap .wiki-article");
}

/** The live selection as the menu reads it, or null when it offers nothing.
 *  Past the bar's 1,500 characters it is `long` (only the handoff, within its
 *  own bound, and Copy are offered). */
function readSelection(): { text: string; heading: string; range: Range; long: boolean } | null {
  if (!deps?.currentName() || deps.pageType() === "explainer") return null;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const wrap = document.getElementById("articleWrap");
  const anchor = sel.anchorNode;
  if (!wrap || !anchor || !wrap.contains(anchor)) return null;
  const graph = document.getElementById(deps.graphId);
  if (graph && (graph.contains(anchor) || (sel.focusNode && graph.contains(sel.focusNode)))) return null;
  const range = sel.getRangeAt(0);
  // Never from an inline card: its text is the reader's, not the page's.
  for (const n of [range.startContainer, range.endContainer]) {
    const el = n.nodeType === 1 ? (n as Element) : n.parentElement;
    if (el?.closest(`.${SEL_CARD_CLASS}`)) return null;
  }
  // Without the reader's own text (id nouns, fold sizes): the server locates
  // this in the page source, which has none of it.
  const text = readerSelectionText(sel).trim();
  const long = text.length > SEL_MAX_CHARS;
  if (text.length < SEL_MIN_CHARS || (long && (!discussHandoffMode() || text.length > HANDOFF_SELECTION_MAX))) return null;
  return { text, heading: nearestHeading(range), range: range.cloneRange(), long };
}

/** The actions this viewer sees. Under the read slice its CSS hides the
 *  egress actions (`wiki-read-slice.ts`): they are not offered at all, by the
 *  same selector, matched on each action's own bar button. */
function itemsFor(text: string, explainer: boolean, long = false): SelMenuItem[] {
  const a = article();
  const items = selMenuItems({
    text,
    explainer,
    mentions: page.mentions,
    follow: !explainer && discussAgentOn() && !!a && !!followHeading(a),
    keys: long ? [] : detectKeys(text, page.trackerProjects, page.kinds),
    // The handoff's own cheap check (its raw-text bounds, one article, no peek card).
    handoff: !explainer && mayBePassage(window.getSelection()) ? discussHandoffMode() : null,
    long,
  });
  if (wikiToolsFlag()) return items;
  const tpl = document.createElement("template");
  tpl.innerHTML = selBarHtml(items);
  const btns = Array.from(tpl.content.children);
  return items.filter((_, i) => !btns[i]?.matches(WIKI_READ_SLICE_HIDDEN_SELECTOR));
}

/** Called on the article's `mouseup`: show the bar for the selection, or hide it. */
export function maybeShowSelectionBar(): void {
  const s = readSelection();
  if (!s) return hideSelectionMenu();
  const items = itemsFor(s.text, false, s.long);
  if (!selMenuOffers(items)) return hideSelectionMenu();
  shown = { ...s, explainer: false, items };
  const m = document.getElementById(SEL_MENU_ID);
  if (m) m.style.display = "none";
  const w = document.getElementById(SEL_WHO_ID);
  if (w) w.style.display = "none";
  const b = bar();
  b.innerHTML = selBarHtml(shown.items);
  mountTip(b);
  b.style.display = "flex";
  placeBar();
}

/** The explainer iframe's selection (its bridge): the bar at the frame's top. */
export function showSelectionBarForExplainer(text: string, heading: string): void {
  if (!deps?.currentName()) return;
  const items = itemsFor(text, true);
  if (!selMenuOffers(items)) return hideSelectionMenu();
  shown = { text, heading, range: null, explainer: true, items };
  const b = bar();
  b.innerHTML = selBarHtml(shown.items);
  mountTip(b);
  b.style.display = "flex";
  placeBar();
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/** The selection's first and last line on screen, or null when it has no
 *  layout (a DOM without one, nodes a render took out). */
function selectionBox(range: Range): { left: number; top: number; bottom: number; rects: DOMRect[] } | null {
  const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
  if (!rects.length) return null;
  return { left: rects[0]!.left, top: rects[0]!.top, bottom: rects.at(-1)!.bottom, rects };
}

/** The part of the viewport the article pane shows (under the top nav). */
function readingArea(): { top: number; bottom: number } {
  const vh = window.innerHeight || 768;
  const r = document.getElementById("articleWrap")?.getBoundingClientRect();
  return r && r.bottom > r.top ? { top: Math.max(0, r.top), bottom: Math.min(vh, r.bottom) } : { top: 0, bottom: vh };
}

/** Put the bar under the selection's last line (above it when there is no
 *  room), inside the article pane; hidden while no line of the selection is
 *  in the pane. */
function placeBar(): void {
  const b = document.getElementById(SEL_BAR_ID);
  if (!b || !shown || b.style.display === "none") return;
  const area = readingArea();
  let rect: { left: number; top: number; bottom: number } | null = null;
  const box = shown.range ? selectionBox(shown.range) : null;
  // No layout to tell by (an explainer's bar, a DOM without one): shown.
  const inView = !box || box.rects.some((r) => r.bottom > area.top && r.top < area.bottom);
  b.style.visibility = inView ? "" : "hidden";
  // The who box hides with the bar (it stays open: Escape still closes it).
  const who = document.getElementById(SEL_WHO_ID);
  if (who) who.style.visibility = inView ? "" : "hidden";
  if (!inView) return;
  if (shown.range) {
    rect = box ?? shown.range.getBoundingClientRect();
  } else {
    const frame = document.querySelector<HTMLElement>(".wiki-explainer-frame");
    const r = frame?.getBoundingClientRect();
    if (r) rect = { left: r.left + 8, top: r.top + 8, bottom: r.top + 8 };
  }
  if (!rect) return;
  const w = b.offsetWidth || 320;
  const h = b.offsetHeight || 36;
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 768;
  const below = rect.bottom + 6;
  const top = below + h > vh - 4 && rect.top - h - 6 > 4 ? rect.top - h - 6 : below;
  b.style.left = `${clamp(rect.left, 4, Math.max(4, vw - w - 4))}px`;
  b.style.top = `${clamp(top, area.top + 4, Math.max(area.top + 4, vh - h - 4))}px`;
  placeWhoBox();
}

function queueReposition(): void {
  if (repositionQueued || !shown) return;
  repositionQueued = true;
  const run = () => {
    repositionQueued = false;
    placeBar();
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
  else setTimeout(run, 0);
}

/** Is the point on the selection's text? */
function onSelection(range: Range, x: number, y: number): boolean {
  return Array.from(range.getClientRects()).some((r) => x >= r.left - ON_SELECTION_PX && x <= r.right + ON_SELECTION_PX && y >= r.top - ON_SELECTION_PX && y <= r.bottom + ON_SELECTION_PX);
}

/** A right-click: the menu when it is on the selection (not with ⇧). */
function onContextMenu(e: MouseEvent): void {
  // The keyboard gesture opened the menu already (its keydown): no browser menu over it.
  if (Date.now() < keyMenuUntil && selectionMenuOpen()) {
    e.preventDefault();
    return;
  }
  if (e.shiftKey || !document.getElementById("articleWrap")?.contains(e.target as Node)) return;
  const s = readSelection();
  if (!s || !onSelection(s.range, e.clientX, e.clientY)) return;
  const items = itemsFor(s.text, false, s.long);
  // Nothing but Copy: the browser's own menu, untouched.
  if (!selMenuOffers(items)) return;
  e.preventDefault();
  showMenu(s, items, e.clientX, e.clientY);
}

function showMenu(s: { text: string; heading: string; range: Range; long: boolean }, items: SelMenuItem[], x: number, y: number): HTMLElement {
  shown = { ...s, explainer: false, items };
  keyOpener = null;
  const b = document.getElementById(SEL_BAR_ID);
  if (b) b.style.display = "none";
  const whoEl = document.getElementById(SEL_WHO_ID);
  if (whoEl) whoEl.style.display = "none";
  const m = menu();
  // Explain's «Runs as» line and «Change…», as the bar's tooltip has them.
  const who = tipWho();
  if (who) retryDiscussWho();
  m.innerHTML = selMenuHtml(shown.items, s.text, who === undefined ? undefined : { who, runsAs: discussRunsAsHere() });
  m.style.display = "block";
  const w = m.offsetWidth || 270;
  const h = m.offsetHeight || 300;
  m.style.left = `${clamp(x, 4, Math.max(4, (window.innerWidth || 1024) - w - 4))}px`;
  m.style.top = `${clamp(y, 4, Math.max(4, (window.innerHeight || 768) - h - 4))}px`;
  return m;
}

/** The ContextMenu key or ⇧F10: the menu under the selection, focus on its
 *  first item. False (the browser's own) when the selection offers nothing. */
function openMenuFromKeyboard(): boolean {
  const s = readSelection();
  if (!s) return false;
  const items = itemsFor(s.text, false, s.long);
  if (!selMenuOffers(items)) return false;
  const box = selectionBox(s.range);
  const from = document.activeElement;
  const m = showMenu(s, items, box?.left ?? 0, box ? box.bottom + 6 : 0);
  keyOpener = from instanceof HTMLElement && from !== document.body && !!document.getElementById("articleWrap")?.contains(from) ? from : null;
  keyMenuUntil = Date.now() + KEY_MENU_MS;
  m.querySelector<HTMLElement>("[data-selact]")?.focus({ preventScroll: true });
  return true;
}

/** Arrow keys between the menu's items (↑/↓) or the bar's buttons (←/→), Home and End. */
function moveFocus(e: KeyboardEvent): boolean {
  const active = document.activeElement as HTMLElement | null;
  const box = active?.closest?.<HTMLElement>(`#${SEL_BAR_ID}, #${SEL_MENU_ID}`);
  if (!box || !active) return false;
  const [prev, next] = box.id === SEL_MENU_ID ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
  // The menu's «Change…» is one of its items (the bar's is in Explain's tooltip, reached with Tab).
  const items = Array.from(box.querySelectorAll<HTMLElement>(box.id === SEL_MENU_ID ? "[data-selact], [data-selwho-open]" : "[data-selact]"));
  const i = items.indexOf(active);
  const n = items.length;
  const to = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : e.key === next ? (i + 1) % n : e.key === prev ? (i - 1 + n) % n : -1;
  if (to < 0 || !n) return false;
  items[to]!.focus({ preventScroll: true });
  return true;
}

// ── Actions ─────────────────────────────────────────────────────────────

/** The actions that reach a model: refused on a read-only wiki here too,
 *  since Enter runs the default with no event the read-only guard sees. */
const EGRESS: ReadonlySet<SelAction> = new Set(["explain", "factcheck", "follow"]);

function activate(act: SelAction, key: string | null): void {
  const s = shown;
  hideSelectionMenu();
  if (!s || !deps) return;
  if (EGRESS.has(act) && discussSendBlocked()) return;
  switch (act) {
    case "explain":
      // No thread to take the turn (no wiki agent, an explainer, a wiki pinned
      // to a bot that is missing): the classic answer, still in a card.
      if (s.explainer || !discussAgentOn() || page.who === null) classicExplainCard(s, "");
      else threadCard("explain", s, EXPLAIN_QUESTION, "explore", (why) => classicExplainCard(s, why));
      return;
    case "follow":
      threadCard("follow", s, FOLLOW_QUESTION, "edit");
      return;
    case "factcheck":
      deps.factcheck(s.text, s.heading);
      return;
    case "copy":
      void copyText(s.text);
      return;
    case "where":
    case "history":
      void mentionsCard(act, s, s.text);
      return;
    case "key":
      // A detected key's chip opens its Trace (PR 6), not «Where else».
      if (key) openTrace(key, s.range);
      return;
    case "handoff":
      // The panel reads the live selection (the press kept it); closing it
      // puts the bar back for that selection with focus on this item.
      openDiscussHandoff(true, null, restoreHandoffItem);
      return;
  }
}

/** After the handoff panel closes with its passage put back: the bar for the
 *  selection again, focus on its handoff item (the control that opened it).
 *  A passage scrolled out of the pane meanwhile is brought back first, so the
 *  bar shows; with no bar to return to, focus goes to the article pane, never
 *  to <body> (the panel's focused box is hidden now). */
function restoreHandoffItem(): void {
  maybeShowSelectionBar();
  const b = document.getElementById(SEL_BAR_ID);
  if (shown?.range && b && b.style.display !== "none" && b.style.visibility === "hidden") {
    // The article pane scrolls (`readingArea`): the passage's first line a third down it.
    const box = selectionBox(shown.range);
    const wrap = document.getElementById("articleWrap");
    if (box && wrap) {
      const area = readingArea();
      wrap.scrollTop += box.top - area.top - (area.bottom - area.top) / 3;
    }
    placeBar();
  }
  const btn = document.getElementById(SEL_HANDOFF_BTN_ID);
  if (btn && selectionMenuOpen()) btn.focus({ preventScroll: true });
  if (btn && document.activeElement === btn) return;
  const wrap = document.getElementById("articleWrap");
  if (!wrap) return;
  if (!wrap.hasAttribute("tabindex")) wrap.setAttribute("tabindex", "-1");
  wrap.focus({ preventScroll: true });
}

/** An inline card at `range` (before an explainer's frame when null): the
 *  Trace view's place (`wiki-key-trace.ts`), the same as every other card's.
 *  Held like an Explain card, so a render of its page puts it back
 *  (fix round 1 K1); `onDrop` runs once when it leaves for good (closed,
 *  replaced, another page), `onBack` each time a render has put it back. */
export function placeInlineCard(range: Range | null, html: string, onDrop?: () => void, onBack?: () => void): HTMLElement | null {
  const s: Shown = { text: "", heading: "", range, explainer: range === null, items: [] };
  const card = placeCard(s, html);
  if (!card) return null;
  if (onDrop) {
    dropHooks.set(card, onDrop);
    inlineCards.add(card);
  }
  if (onBack) backHooks.set(card, onBack);
  holdCard(card, s);
  return card;
}

/** Inline cards with a drop hook, until dropped. A render that took one off
 *  the page and does not hold it (no passage: an explainer's) drops it, so
 *  its timers and reads end with it (class check C). */
const inlineCards = new Set<Element>();
function sweepInlineCards(): void {
  for (const card of Array.from(inlineCards)) if (!inlineCardLive(card)) dropCard(card);
}

/** Is `card` on the page, or out for a render of its page and coming back? */
export function inlineCardLive(card: Element): boolean {
  return card.isConnected || cardHeld(card);
}

/** What runs when a render has put a card back (`placeInlineCard`'s `onBack`). */
const backHooks = new WeakMap<Element, () => void>();

/** What runs when a card leaves for good (`placeInlineCard`'s `onDrop`). */
const dropHooks = new WeakMap<Element, () => void>();
function dropCard(card: Element): void {
  const f = dropHooks.get(card);
  dropHooks.delete(card);
  inlineCards.delete(card);
  f?.();
}

/** Put a card under the selection's paragraph (before the frame on an
 *  explainer; `insert` for the page card), replacing any card already open
 *  on the page (D11), and bring it into view unless `quiet` (a caller that
 *  scrolls itself or must leave the page still: an Apply's reopen, a reload's
 *  memo whose `#hash` names an element, `GroupScroll` in wiki-explained.ts). */
function placeCard(s: Shown, html: string, insert: (card: HTMLElement) => boolean = (c) => insertCard(c, s.range), quiet = false): HTMLElement | null {
  for (const old of Array.from(document.querySelectorAll(`#articleWrap .${SEL_CARD_CLASS}`))) {
    old.remove();
    dropCard(old);
  }
  // A held card out for a render (not in the pane): replaced too.
  if (held) dropCard(held.el);
  held = null;
  appliedHere = null;
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const card = tpl.content.firstElementChild as HTMLElement | null;
  if (!card || !insert(card)) return null;
  if (!quiet) card.scrollIntoView?.({ block: "nearest" });
  cardStateChanged();
  return card;
}

/** Insert `card` under the paragraph that holds `range`'s end; under the
 *  article pane's part that holds it when that is not the page's text (its
 *  head); else before an explainer's frame or at the pane's end. */
function insertCard(card: HTMLElement, range: Range | null): boolean {
  const a = article();
  const wrap = document.getElementById("articleWrap");
  const endNode = range ? (a ? selectionEndNode(range, a) : range.endContainer) : null;
  // In the article pane but not in the page's text (its head): under that part.
  let outside: Node | null = endNode && wrap?.contains(endNode) && !a?.contains(endNode) ? endNode : null;
  while (outside && outside.parentNode !== wrap) outside = outside.parentNode;
  // The text the card belongs to: shown exactly while it is (`syncCardVisibility`).
  const textEl = endNode ? (endNode.nodeType === 1 ? (endNode as Element) : endNode.parentElement) : null;
  let anchor: Element | null = textEl;
  if (range && a && endNode && a.contains(endNode)) {
    const at = inlineCardAnchor(range, a);
    at.parent.insertBefore(card, at.before);
  } else if (outside && wrap) {
    wrap.insertBefore(card, outside.nextSibling);
  } else {
    const frame = document.querySelector(".wiki-explainer-frame");
    anchor = range ? textEl : frame;
    if (frame?.parentNode) frame.parentNode.insertBefore(card, frame);
    else if (wrap) wrap.appendChild(card);
    else return false;
  }
  if (anchor) cardAnchor.set(card, anchor);
  else cardAnchor.delete(card);
  syncCardVisibility();
  return true;
}

/** The page card's place (Discuss v3 P6, D13): under the article head (the
 *  title and its meta row), else at the article's top. Never on an explainer
 *  (`discussPageOn`). It belongs to no passage, so it is always shown. */
function insertPageCard(card: HTMLElement): boolean {
  const wrap = document.getElementById("articleWrap");
  if (!wrap) return false;
  const head = wrap.querySelector(".wiki-article-head");
  const a = article();
  if (head?.parentNode) head.parentNode.insertBefore(card, head.nextSibling);
  else if (a) a.insertBefore(card, a.firstChild);
  else wrap.insertBefore(card, wrap.firstChild);
  cardAnchor.delete(card);
  card.style.display = "";
  return true;
}

/** Where each card's text is: the element holding its selection's end, or an
 *  explainer's frame. None for a card at the article's top or the page card. */
const cardAnchor = new WeakMap<Element, Element>();

/** A card is shown exactly while the text it belongs to is: graph mode hides
 *  an explainer's frame but not the card before it, Overview hides a fence or
 *  a head line the card sits beside, not in. Nothing changes where nothing is
 *  laid out (a DOM without layout, the article pane itself hidden). */
function syncCardVisibility(): void {
  const wrap = document.getElementById("articleWrap");
  if (!wrap || !hasBox(wrap)) return;
  for (const card of Array.from(wrap.querySelectorAll<HTMLElement>(`.${SEL_CARD_CLASS}`))) {
    const at = cardAnchor.get(card);
    const want = !at || (at.isConnected && hasBox(at)) ? "" : "none";
    if (card.style.display !== want) card.style.display = want;
  }
}

let visibilityQueued = false;
function queueVisibility(): void {
  if (visibilityQueued || !document.querySelector(`#articleWrap .${SEL_CARD_CLASS}`)) return;
  visibilityQueued = true;
  const run = () => {
    visibilityQueued = false;
    syncCardVisibility();
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
  else setTimeout(run, 0);
}

/** Keep an answer card for a render of its page (`reattachCard`): its
 *  passage and the text around it, read off the article pane in DOM order by
 *  the walk the re-attach searches with (`holdPassage`), whatever the
 *  selection's shape (a triple-click's element boundary, DecisionLog items
 *  shown newest first, the article head). */
function holdCard(card: HTMLElement, s: Shown, passage?: HeldPassage | null): void {
  const rel = deps?.relPath();
  const wrap = document.getElementById("articleWrap");
  if (!deps || !rel || !s.range) return;
  held = { el: card, wiki: deps.wiki(), relPath: rel, passage: passage !== undefined ? passage : wrap ? holdPassage(wrap, s.range) : null };
}

/** «Explain with context» or «Add to Oppfølging»: a turn of the page's thread.
 *  `fallback` runs instead of an error card, with the reason, when the
 *  selection is no passage or a turn of the discussion is still running. */
function threadCard(kind: CardKind, s: Shown, question: string, mode: "explore" | "edit", fallback?: (why: string) => void): void {
  // D6 (Discuss v3 P5): Explain on a passage that has a card opens that card
  // and runs no turn; the match is on the place, not the words.
  if (kind === "explain" && s.range && explainedHooks?.reExplain(s.range)) return;
  const live = window.getSelection();
  const passage = live && s.range ? readSelectionPassage(live) : null;
  if (!passage) {
    if (fallback) return fallback("outside the page's text, so not in its discussion");
    placeCard(s, inlineCardHtml(kind, "", `<div class="wiki-discuss-error" role="alert">This selection cannot be sent as a passage of the page: select it again inside the page's text.</div>`, null));
    return;
  }
  const p = { selection: passage.selection, before: passage.before, after: passage.after, atStart: passage.atStart, atEnd: passage.atEnd, heading: passage.heading, ...(passage.edge ? { edge: passage.edge } : {}) };
  // Held before the POST (Discuss v3 P2, D12): the turn stores it, so the
  // card's place outlives the selection, and the card holds the same one.
  const wrap = document.getElementById("articleWrap");
  const heldPassage = wrap && s.range ? holdPassage(wrap, s.range) : null;
  const r = startInlineTurn(question, p, mode, { held: heldPassage });
  if ("refused" in r && r.busy && fallback) return fallback(r.busyWhy ?? "the page's discussion is busy, so not in it");
  if ("refused" in r) {
    placeCard(s, inlineCardHtml(kind, "", `<div class="wiki-discuss-error" role="alert">${escText(r.refused)}</div>`, null));
    return;
  }
  placeTurnCard(kind, s, r.key, heldPassage);
}

/** A card for the turn `key` just sent at `s.range`, held by `heldPassage`.
 *  The head names the id the turn's POST carried (R6), set now when a read
 *  has named it; else «…» (or a read's refusal) is reserved, filled once
 *  from the card's own turn (`fillPendingWho`). Never «Runs as»: a POST
 *  that carried no id runs as the engine's default user, which may have
 *  moved since the read «Runs as» comes from. */
function placeTurnCard(kind: CardKind, s: Shown, key: string, heldPassage: HeldPassage | null): HTMLElement | null {
  const sent = discussTurnForCard(key)?.turn.sentUser;
  const name = typeof sent === "string" ? discussUserNameHere(sent) : null;
  const runsAs = discussRunsAsHere();
  const card = placeCard(s, inlineCardHtml(kind, name ? inlineTurnSub(name) : runsAs.state === "refused" ? runsAs.text : inlineTurnSub("…"), "", key));
  if (!card) return null;
  if (!name) card.setAttribute(WHO_PENDING_ATTR, "");
  holdCard(card, s, heldPassage);
  paintTurnCard(card);
  cardStateChanged();
  return card;
}

// ── The page card (Discuss v3 P6, D13) and «Ask here» in a card ──────────

/** The page card open on the page shown (on it, or out for a render), or null. */
function openPageCardHere(): HTMLElement | null {
  const open = openThreadCard();
  return open?.hasAttribute(PAGE_CARD_ATTR) ? open : null;
}

/**
 * Open the page card under the article head, replacing any card open (D11),
 * or bring the open one into view. It holds every turn of the thread with no
 * passage. `follow` (R4) only for the reader's own show (💬 Discuss); a full
 * read of the thread runs first either way. `scrollTo` a turn's key brings
 * that turn into view (an Explained row, a `&turn=` link); `focus` puts the
 * caret in its box; `collapsed` opens a new card folded (a reload's memo);
 * `quiet` scrolls nothing (an Apply's reopen that reveals it itself, a
 * memo reopen under a `#hash` target). Null off a page, without the wiki agent or on an explainer ({@link discussPageOn}).
 */
export function openPageCard(o: { follow?: boolean; focus?: boolean; scrollTo?: string; quiet?: boolean; collapsed?: boolean } = {}): HTMLElement | null {
  const rel = deps?.relPath();
  if (!deps || !rel || !discussPageOn()) return null;
  loadDiscussThread(!!o.follow);
  // A page card closed because its thread was started over elsewhere is
  // replaced by a fresh one: 💬 Discuss is how its note says to ask again.
  let card = openPageCardHere();
  if (card?.hasAttribute("data-sel-closed")) card = null;
  if (card) {
    if (!o.quiet) revealCard(card);
  } else {
    const s: Shown = { text: "", heading: "", range: null, explainer: false, items: [] };
    card = placeCard(s, inlineCardHtml("page", pageCardSub().sub, "", ""), insertPageCard, o.quiet);
    if (!card) return null;
    held = { el: card, wiki: deps.wiki(), relPath: rel, passage: null, page: true };
    // Reopened folded (a reload's memo): folded before its first paint, so its
    // edit is previewed when unfolded; else that paint previews it.
    if (o.collapsed) setCollapsed(card, true);
    paintTurnCard(card);
    cardStateChanged();
  }
  if (o.scrollTo && !o.quiet) card.querySelector<HTMLElement>(`[data-sel-turn-key="${CSS.escape(o.scrollTo)}"]`)?.scrollIntoView?.({ block: "nearest" });
  if (o.focus) card.querySelector<HTMLInputElement>("[data-sel-followup-input]")?.focus();
  return card;
}

/** The page card's turns: the thread's turns with no passage and no origin
 *  (the Explained tab's whole-page group), oldest first, plus the ones this
 *  card sent that were refused (shown with their refusal; one refused 409
 *  `closed` sits in `closedCardTurns` and closes the card). */
function pageCardKeys(card: Element): string[] {
  const d = discussionHere();
  const sent = new Set((card.getAttribute(SENT_ATTR) ?? "").split(" ").filter(Boolean));
  const mine = (t: DiscussTurnView) => sent.has(t.key);
  const turns = (d?.turns ?? []).filter((t) => !t.passage && !t.originTurnId && (!!t.turnId || turnLive(t) || mine(t)));
  const order = (t: DiscussTurnView) => t.seq ?? Number.MAX_SAFE_INTEGER;
  const keys = [...turns].sort((x, y) => order(x) - order(y)).map((t) => t.key);
  for (const t of d?.closedCardTurns ?? []) if (mine(t) && !keys.includes(t.key)) keys.push(t.key);
  return keys;
}
/** The keys the page card itself sent, in order. */
const SENT_ATTR = "data-sel-sent";

/** A turn with no passage from the page card's box (or «Ask here» on the
 *  whole page): its refusal, or null once sent. */
function sendPageTurn(card: HTMLElement, question: string, mode: "explore" | "edit"): string | null {
  const r = startInlineTurn(question.slice(0, HANDOFF_QUESTION_MAX), null, mode);
  if ("refused" in r) return r.refused;
  card.setAttribute(SENT_ATTR, [...(card.getAttribute(SENT_ATTR) ?? "").split(" ").filter(Boolean), r.key].join(" "));
  paintTurnCard(card);
  return null;
}

/**
 * «Ask here» from P1's panel (Discuss v3 P6): a passage's question answered
 * in a card at the passage, placed by the range the panel read if it is still
 * in the article, else by the held passage it captured when it opened
 * (`findSamePassage`); a whole-page question in the page card. A passage that
 * cannot be placed any more still sends its turn (with its held passage) and
 * shows the Explained tab, where it is a D10 row. The refusal text when
 * nothing was sent, else null.
 */
function askCard(question: string, passage: DiscussPassage | null, place: AskPlace): string | null {
  const q = question.trim();
  if (!q) return "Type a question first.";
  if (!passage) {
    const card = openPageCard();
    return card ? sendPageTurn(card, q, "explore") : "The turn could not start here.";
  }
  const wrap = document.getElementById("articleWrap");
  const r0 = place.range;
  const live = r0 && wrap && r0.startContainer.isConnected && wrap.contains(r0.endContainer) ? r0 : null;
  const range = live ?? (wrap && place.held ? (findSamePassage(wrap, place.held)?.range ?? null) : null);
  const heldPassage = place.held ?? (wrap && range ? holdPassage(wrap, range) : null);
  const r = startInlineTurn(q.slice(0, HANDOFF_QUESTION_MAX), passage, "explore", { held: heldPassage });
  if ("refused" in r) return r.refused;
  if (!range) {
    explainedHooks?.showList();
    return null;
  }
  placeTurnCard("ask", { text: "", heading: "", range, explainer: false, items: [] }, r.key, heldPassage);
  return null;
}

// ── Explained (Discuss v3 P5): a card opened again, and what it reports ──

/** What the Explained module does for the menu; it registers at boot, since
 *  it imports this module and not the other way round. */
export interface ExplainedHooks {
  /** Explain on `range`: true when it opened the card of a passage explained
   *  at that very place (D6), so no turn is sent. */
  reExplain(range: Range): boolean;
  /** The open thread card was placed, closed, folded or unfolded. */
  cardChanged(): void;
  /** The card of turn `key`'s group, opened again at its place (`render`:
   *  the Apply that asks wrote), or null for the Explained tab's row. */
  reopen(key: string, render: boolean): HTMLElement | null;
  /** Discuss v3 P6: an Apply's outcome no card can show, on its group's row. */
  outcomeToRow(key: string): void;
  /** Discuss v3 P6: open the card of turn `key`'s group (the reader asked), or null. */
  openFor(key: string): HTMLElement | null;
  /** Discuss v3 P6: show the Explained tab («Ask here» whose passage has no place). */
  showList(): void;
}
let explainedHooks: ExplainedHooks | null = null;
export function setExplainedHooks(h: ExplainedHooks): void {
  explainedHooks = h;
}

function cardStateChanged(): void {
  explainedHooks?.cardChanged();
}

/** The thread card open on the page shown (on the page, or out for a render
 *  of it), or null. */
export function openThreadCard(): HTMLElement | null {
  if (held && cardHeld(held.el) && held.el.hasAttribute("data-sel-turn")) return held.el;
  return document.querySelector<HTMLElement>(`#articleWrap .${SEL_CARD_CLASS}[data-sel-turn]`);
}

/** A classic Explain card whose stream has not ended (an Apply's end does
 *  not replace it, `reopenDecision`). */
const STREAMING_ATTR = "data-sel-streaming";
export function cardStreaming(card: Element): boolean {
  return card.hasAttribute(STREAMING_ATTR);
}

/** Any card open on the page shown (a thread card, the classic Explain
 *  stream, a Trace card, an error), on the page or out for a render of it. */
export function openCardHere(): HTMLElement | null {
  if (held && cardHeld(held.el)) return held.el;
  return document.querySelector<HTMLElement>(`#articleWrap .${SEL_CARD_CLASS}`);
}

/** A thread card's turn keys, oldest first. */
export function threadCardKeys(card: Element): string[] {
  return cardKeys(card);
}

/**
 * Open a card of turns already in the page's discussion (Discuss v3 P5: an
 * Explained row, a ✨ mark, a link in, a browser reload, D6) under `range`,
 * replacing any card open, as a new Explain does (D11). `held` is the
 * passage a render puts it back by (read off `range` when not given); `sub`
 * its head's line (the thread's user, set once, R6); `quiet` places it
 * without scrolling the page (a memo reopen under a `#hash` target, an
 * Apply's reopen).
 */
export function openTurnCard(o: { keys: string[]; kind: CardKind; range: Range; held?: HeldPassage | null; collapsed?: boolean; sub: string; quiet?: boolean }): HTMLElement | null {
  if (!o.keys.length) return null;
  const s: Shown = { text: "", heading: "", range: o.range, explainer: false, items: [] };
  const card = placeCard(s, inlineCardHtml(o.kind, o.sub, "", o.keys[0]!), undefined, o.quiet);
  if (!card) return null;
  card.setAttribute("data-sel-turns", o.keys.join(" "));
  holdCard(card, s, o.held ?? undefined);
  paintTurnCard(card);
  if (o.collapsed) setCollapsed(card, true);
  // Shown unfolded: its current turn's edit is previewed now (never by the page's light read).
  else previewDiscussCard(o.keys);
  cardStateChanged();
  return card;
}

/** A turn card placed while no read had named the user: its head's sub
 *  line is filled once, when a read names the user. */
const WHO_PENDING_ATTR = "data-sel-who-pending";

/** Explain where no thread takes the turn (no wiki agent, an explainer) or
 *  the page's thread cannot: the classic `/api/wiki/explain` stream, painted
 *  into an inline card (D3) rather than in place of the page. Not a turn of
 *  the discussion; `why` is its sub line (none without an agent). A
 *  card that leaves the page (replaced, closed, another page) aborts its
 *  stream; one a render of its page took out keeps it, for `reattachCard`. */
function classicExplainCard(s: Shown, why: string): void {
  const d = deps;
  if (!d) return;
  const card = placeCard(s, inlineCardHtml("explain", why, `<div class="wiki-discuss-status"><span class="spinner"></span><span>Searching the wiki…</span></div>`, null));
  const body = card?.querySelector(".wiki-sel-card-body");
  if (!card || !body) return;
  holdCard(card, s);
  card.setAttribute(STREAMING_ATTR, "");
  const live = () => card.isConnected || cardHeld(card);
  const ctl = new AbortController();
  let text = "";
  let ended = false;
  const answered = (html: string) => `<div${ownLang()}>${html}</div>`;
  const fail = (msg: string) => {
    ended = true;
    body.innerHTML = `<div class="wiki-discuss-error" role="alert">${escText(msg)}</div>`;
  };
  const parser = makeSseFrameParser((f) => {
    if (!live()) return ctl.abort();
    let m: Record<string, unknown> = {};
    try {
      m = JSON.parse(f.data) as Record<string, unknown>;
    } catch {
      /* a frame with no JSON carries nothing here */
    }
    if (f.event === "delta" && typeof m.text === "string") text += m.text;
    else if (f.event === "done") {
      ended = true;
      if (typeof m.answer === "string" && m.answer) text = m.answer;
    } else if (f.event === "answer_html" && typeof m.html === "string" && m.html) {
      ended = true;
      body.innerHTML = answered(enhanceConfidenceHtml(m.html));
      return;
    } else if (f.event === "app_error") return fail(typeof m.message === "string" && m.message ? m.message : "Something went wrong.");
    else return;
    body.innerHTML = answered(renderStreamingBody(text));
  });
  void (async () => {
    try {
      const res = await fetch(d.explainUrl(s.text, s.heading), { signal: ctl.signal, headers: { Accept: "text/event-stream" } });
      if (!res.ok || !res.body) {
        // A refusal (400, a read-only or zone guard) names itself in `{ error }`.
        const err = (await res.json().catch(() => null)) as { error?: unknown } | null;
        return fail(typeof err?.error === "string" && err.error ? `The explanation failed: ${err.error} (${res.status}).` : `The explanation failed (${res.status}).`);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      for (let r = await reader.read(); !r.done; r = await reader.read()) parser.push(dec.decode(r.value, { stream: true }));
      parser.end();
      if (!ended && live()) fail("The explanation ended before its answer.");
    } catch {
      if (!ctl.signal.aborted && live()) fail("The explanation failed: the server did not answer.");
    } finally {
      card.removeAttribute(STREAMING_ATTR);
    }
  })();
}

function escText(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** A thread card's turn keys, oldest first (Discuss v3 P2: its first turn
 *  and each follow-up sent from it). */
function cardKeys(card: Element): string[] {
  if (card.hasAttribute(PAGE_CARD_ATTR)) return pageCardKeys(card);
  return (card.getAttribute("data-sel-turns") ?? card.getAttribute("data-sel-turn") ?? "").split(" ").filter(Boolean);
}

/** Draw a turn card's body from its turn records, when its markup changed:
 *  each turn from {@link discussTurnForCard}, a follow-up under its question.
 *  One of them refused because the discussion was started over elsewhere
 *  closes the card with a note. Then its foot ({@link paintCardFoot}). */
function paintTurnCard(card: Element): void {
  const page = card.hasAttribute(PAGE_CARD_ATTR);
  const keys = cardKeys(card);
  const body = card.querySelector(".wiki-sel-card-body");
  if ((!keys.length && !page) || !body) return;
  // The page card's turns are read from the discussion on each paint: kept
  // on the card so the edit controls find it by any of them (`inlineCardFor`).
  // A read's turns land on the card only here, after the read's own preview
  // check found no card holding them (PR 920 fix round 1 F1): the paint that
  // brings in new keys previews the current turn's edit, unless folded.
  if (page) {
    const v = keys.join(" ");
    const added = card.getAttribute("data-sel-turns") !== v;
    if (added) card.setAttribute("data-sel-turns", v);
    if (card.getAttribute("data-sel-turn") !== (keys[0] ?? "")) card.setAttribute("data-sel-turn", keys[0] ?? "");
    if (added && !card.hasAttribute("data-sel-collapsed")) previewDiscussCard(keys);
  }
  fillPendingWho(card);
  const found = keys.map((key) => ({ key, hit: discussTurnForCard(key) }));
  const closed = found.some((f) => f.hit?.turn.closedElsewhere);
  // The sub line is set once, when `threadCard` places the card (or filled
  // once by `fillPendingWho`): a repaint after a thread read named the user
  // moved the text below under the reader's drag (#913 CI). The page card's
  // line follows «Runs as», in its one `nowrap` line. Every turn of the
  // page card shows its question (none is Explain's fixed one).
  const html = closed
    ? `<div class="wiki-discuss-hint" role="status">${escText(page ? PAGE_CARD_CLOSED_ELSEWHERE : CARD_CLOSED_ELSEWHERE)}</div>`
    : page && !keys.length
      ? `<div class="wiki-discuss-hint">${escText(PAGE_CARD_EMPTY)}</div>`
      : !found[0]!.hit
        ? `<div class="wiki-discuss-hint">This turn is no longer in the page's discussion.</div>`
        : null;
  if (html !== null) {
    if (drawnBody.get(body) !== html) {
      body.innerHTML = html;
      drawnBody.set(body, html);
    }
  } else {
    // Patched per turn, not rewritten whole: a finished turn keeps its nodes
    // while another streams (a selection, focus or a press in it survives),
    // on the page card and a passage card's follow-ups alike (fix round 1 H1).
    drawnBody.delete(body);
    const items = found.flatMap(({ key, hit }, i) =>
      hit ? [{ key, html: cardTurnHtml(key, i === 0 && !page ? null : hit.turn.question, discussTurnBodyParts(hit.turn, hit.current, true), hit.turn.state === "done" && !!hit.turn.text) }] : [],
    );
    patchKeyedChildren(body, items, "data-sel-turn-key");
  }
  paintCardFoot(card, found.map((f) => f.hit?.turn ?? null), closed);
}

/** A thread card's foot and head link: the follow-up box once its first turn
 *  has an id (the origin a follow-up names, D9), its Send disabled with the
 *  reason while any turn or Apply of the discussion runs; «⌘ Continue in Claude Code» for its newest answered turn once a
 *  follow-up of it ran (D4); «Open in chat ↗» once the thread is known. A closed card
 *  keeps none of them. Each is set only when it changed (a typed follow-up
 *  and focus survive the stream's repaints). */
function paintCardFoot(card: Element, turns: (DiscussTurnView | null)[], closed: boolean): void {
  if (closed !== card.hasAttribute("data-sel-closed")) card.toggleAttribute("data-sel-closed", closed);
  const first = turns[0] ?? null;
  const last = turns[turns.length - 1] ?? null;
  const form = card.querySelector<HTMLFormElement>("form.wiki-sel-follow");
  const page = card.hasAttribute(PAGE_CARD_ATTR);
  if (form) {
    // The page card's box is where its first question is typed (P6).
    const open = !closed && (page || (!!first?.turnId && !!first.passage && first.state !== "refused"));
    if (form.hidden === open) form.hidden = !open;
    // «✎ Put this in the page» needs an answer to put: the page card's waits for one.
    const put = form.querySelector<HTMLElement>("[data-sel-put]");
    const putShown = !page || turns.some((t) => !!t?.turnId && t.state === "done" && !!t.text);
    if (put && put.hidden === putShown) put.hidden = !putShown;
    // Send waits while any turn of the discussion (this card's or the tab's)
    // or an Apply runs; the input stays enabled so its focus and a drafted
    // question survive, as in the tab's box. The reason shows unless what
    // holds it is this card's own running turn and the box is empty: a
    // question typed meanwhile is told why it waits, never silently held
    // (PR 920 fix round 1 G3). A hidden box shows none.
    const held = open ? discussHeldOffHere() : null;
    const input = form.querySelector<HTMLInputElement>("[data-sel-followup-input]");
    settleSentBox(card, input);
    // The question the box just sent, kept until its `turn` frame (G2), is no draft.
    const draft = !!input?.value.trim() && input.value !== sentBox.get(card)?.text;
    const why = held && (!turns.some((t) => t && turnLive(t)) || draft) ? held : null;
    // Send and «✎ Put this in the page» wait alike (one turn at a time).
    for (const btn of Array.from(form.querySelectorAll<HTMLButtonElement>("[data-sel-followup-send], [data-sel-put]"))) {
      if (btn.disabled === !!held) continue;
      // A click left focus on it: disabling it would drop focus to <body>.
      if (held && document.activeElement === btn) input?.focus();
      btn.disabled = !!held;
    }
    const msg = card.querySelector<HTMLElement>(".wiki-sel-follow-msg");
    if (msg && why) {
      if (msg.textContent !== why) msg.textContent = why;
      msg.setAttribute(FOLLOW_MSG_HELD_ATTR, "");
    } else if (msg?.hasAttribute(FOLLOW_MSG_HELD_ATTR)) {
      msg.textContent = "";
      msg.removeAttribute(FOLLOW_MSG_HELD_ATTR);
    }
  }
  const cont = card.querySelector<HTMLElement>(".wiki-sel-card-cont");
  if (cont) {
    // Its answered turns (a refused follow-up stays in the card's keys but
    // never ran): Continue needs the first and a follow-up, for the newest
    // answered one; hidden while the newest turn still runs.
    const keys = cardKeys(card);
    const answered = turns.flatMap((t, i) => (t?.turnId && !turnLive(t) && t.state !== "refused" ? [{ key: keys[i] ?? "", t }] : []));
    const target = answered.at(-1);
    const show = !closed && answered.length >= 2 && !!target && !(last && turnLive(last));
    const html = show ? cardContinueHtml(target!.key, target!.t.handover) : "";
    if (cont.dataset.drawn !== html) {
      cont.innerHTML = html;
      cont.dataset.drawn = html;
    }
  }
  const chat = card.querySelector<HTMLAnchorElement>("[data-sel-card-chat]");
  if (chat) {
    const href = closed ? null : discussPopOutHrefHere();
    if (chat.hidden !== !href) chat.hidden = !href;
    if (href && chat.getAttribute("href") !== href) chat.setAttribute("href", href);
  }
}

/** Marks the follow-up line as {@link paintCardFoot}'s reason, cleared when
 *  that work ends. A send's other refusals (no wiki agent here, the turn could
 *  not start) stay until the next send; a read-only wiki never sends. */
const FOLLOW_MSG_HELD_ATTR = "data-sel-follow-held";

/** The follow-up box's send (Discuss v3 P2): a turn of the page's thread
 *  naming the card's first turn as its origin (D9), about the passage that
 *  turn stored, so it works after the selection is gone. An Explore turn,
 *  except (Discuss v3 P3) «✎ Put this in the page» (`put`: the box's text,
 *  else {@link PUT_QUESTION}), a box «Change the wording» marked (while its
 *  prompt still starts the box), and an
 *  overtaken edit's «Ask again» (`again`: that turn's question, the box left
 *  as it is): each an Edit turn, since only an Edit turn gets the rules that
 *  let it propose an edit. The posted user follows R2 like every send; the
 *  card's head keeps the name it was filled with (R6). A refusal before the
 *  request shows under the box. */
function sendFollowUp(card: HTMLElement, how: "box" | "put" | { again: string } = "box"): void {
  const form = card.querySelector<HTMLFormElement>("form.wiki-sel-follow");
  const input = card.querySelector<HTMLInputElement>("[data-sel-followup-input]");
  const msg = card.querySelector<HTMLElement>(".wiki-sel-follow-msg");
  const page = card.hasAttribute(PAGE_CARD_ATTR);
  const keys = cardKeys(card);
  const first = keys[0] ? (discussTurnForCard(keys[0])?.turn ?? null) : null;
  const typed = input?.value.trim() ?? "";
  const again = typeof how === "object" ? (discussTurnForCard(how.again)?.turn.question ?? "") : "";
  const q = typeof how === "object" ? again : how === "put" ? typed || (page ? PAGE_PUT_QUESTION : PUT_QUESTION) : typed;
  if (!input || !q || discussSendBlocked()) return;
  // A passage card's turns name its first turn as their origin (D9); the
  // page card's have no passage and no origin (P6, D13).
  if (!page && (!first?.turnId || !first.passage)) return;
  const edit = how !== "box" || !!form?.hasAttribute(EDIT_NEXT_ATTR);
  const r = page ? startInlineTurn(q.slice(0, HANDOFF_QUESTION_MAX), null, edit ? "edit" : "explore") : startInlineTurn(q.slice(0, HANDOFF_QUESTION_MAX), first!.passage, edit ? "edit" : "explore", { originTurnId: first!.turnId! });
  if ("refused" in r) {
    if (msg) msg.textContent = r.refused;
    if (msg && r.busy) msg.setAttribute(FOLLOW_MSG_HELD_ATTR, "");
    return;
  }
  if (msg) msg.textContent = "";
  msg?.removeAttribute(FOLLOW_MSG_HELD_ATTR);
  // The box keeps its text (and its Edit mark) until the server takes the
  // turn: cleared on its `turn` frame, left on a refusal or a failure
  // ({@link settleSentBox}).
  if (typeof how !== "object") sentBox.set(card, { key: r.key, text: input.value });
  if (page) card.setAttribute(SENT_ATTR, [...(card.getAttribute(SENT_ATTR) ?? "").split(" ").filter(Boolean), r.key].join(" "));
  else card.setAttribute("data-sel-turns", [...keys, r.key].join(" "));
  paintTurnCard(card);
}

/** A box send not yet taken by the server: its turn's key and the text it
 *  sent (PR 920 fix round 1 G2, as the tab's `clearSentBox` did). */
const sentBox = new WeakMap<Element, { key: string; text: string }>();

/** On each paint: once the box's sent turn has its id (the `turn` frame),
 *  the box is cleared and its Edit mark taken off, unless the reader has
 *  typed something else since; a turn refused, failed before its `turn`
 *  frame, or gone leaves the box as it is. */
function settleSentBox(card: Element, input: HTMLInputElement | null): void {
  const sent = sentBox.get(card);
  if (!sent) return;
  const t = discussTurnForCard(sent.key)?.turn ?? null;
  if (t && !t.turnId && turnLive(t)) return;
  sentBox.delete(card);
  if (!t?.turnId || !input || input.value !== sent.text) return;
  input.value = "";
  markEditNext(card, false);
}

/** On the card's box form: its next Send is an Edit turn («Change the wording»
 *  or a Status row's «Ask» filled it). The mark belongs to that prompt: it
 *  holds while the box still starts with it, and an edit that empties the box
 *  or replaces the prompt takes it off ({@link followInputEdited}); only what
 *  put it puts it back. */
const EDIT_NEXT_ATTR = "data-sel-edit-next";
/** The prompt each marked card's mark belongs to. */
const editPrompt = new WeakMap<Element, string>();

function markEditNext(card: Element, on: boolean): void {
  const form = card.querySelector<HTMLFormElement>("form.wiki-sel-follow");
  if (!form || form.hasAttribute(EDIT_NEXT_ATTR) === on) return;
  form.toggleAttribute(EDIT_NEXT_ATTR, on);
  const send = form.querySelector<HTMLButtonElement>("[data-sel-followup-send]");
  if (send) send.textContent = on ? SEND_AS_EDIT : "Send";
}

/** The card's box was edited: a box no longer starting with the prompt that
 *  marked it (emptied, or the prompt replaced) sends Explore again. */
function followInputEdited(input: HTMLInputElement): void {
  const card = input.closest(`.${SEL_CARD_CLASS}`);
  if (!card) return;
  const prompt = editPrompt.get(card);
  if (prompt === undefined || !startsWithPrompt(input.value, prompt)) markEditNext(card, false);
  // A question typed while Send waits is told why (G3).
  paintTurnCard(card);
}

/** «Change the wording» from a card (the tab's handler, through
 *  `setInlineCardHooks`): the card's box takes the prompt ahead of any draft,
 *  focused at its end, and is marked to send an Edit turn. */
function rewordInCard(card: HTMLElement): void {
  const input = card.querySelector<HTMLInputElement>("[data-sel-followup-input]");
  if (!input) return;
  input.value = rewordDraft(input.value);
  editPrompt.set(card, DISCUSS_REWORD_PROMPT);
  markEditNext(card, true);
  paintTurnCard(card);
  card.removeAttribute("data-sel-collapsed");
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

/** A card's empty box takes `prompt`, marked to send an Edit turn by the
 *  same rule as «Change the wording» (a Status row's «Ask»): the reader sees
 *  «Send as edit», and clearing or replacing the prompt sends Explore. A box
 *  with a draft is left as it is. */
export function fillCardBoxForEdit(card: HTMLElement, prompt: string): void {
  const input = card.querySelector<HTMLInputElement>("[data-sel-followup-input]");
  if (!input || input.value.trim()) return;
  input.value = prompt;
  editPrompt.set(card, prompt);
  markEditNext(card, true);
  paintTurnCard(card);
}

/** Unfold a card (an Apply's outcome on it, an Explained row) and bring it into view. */
export function revealCard(card: HTMLElement): void {
  if (card.hasAttribute("data-sel-collapsed")) setCollapsed(card, false);
  card.scrollIntoView?.({ block: "nearest" });
}

function setCollapsed(card: Element, fold: boolean): void {
  card.toggleAttribute("data-sel-collapsed", fold);
  // Unfolded: a card opened folded previews its current turn's edit now.
  if (!fold && card.hasAttribute("data-sel-turns")) previewDiscussCard(cardKeys(card));
  const btn = card.querySelector<HTMLElement>("[data-sel-card-collapse]");
  if (!btn) return;
  btn.setAttribute("aria-expanded", String(!fold));
  btn.textContent = fold ? "▸" : "▾";
  btn.title = fold ? "Expand this card" : "Collapse this card";
}

/** Fill a pending card's sub line once, from its own turn (the head is one
 *  `nowrap` line, so nothing below it moves), never again after (R6): the id
 *  its POST carried, else the user its `turn` frame says it ran as, once a
 *  read knows that user's name. Never «Runs as»: a read that lands while the
 *  POST is in flight may name a default user who moved after the engine took
 *  the turn (fix round 3). Never a later turn's user: a pick after the turn
 *  (R3) names another. A turn the route refused never ran: «not sent». A
 *  turn that ended, or left the discussion (a pick, Start over), before its
 *  user was named: the nameless line. While the turn is live with no user
 *  named, a read's refusal shows its text and the card stays pending. */
function fillPendingWho(card: Element): void {
  // The page card (P6) holds no one turn's POST: it names the user its next
  // send runs as, on every paint, so a pick (R3) or an R4 reset moves it
  // (PR 920 fix round 1 F3). The head is one `nowrap` line: a late fill
  // moves nothing below it (R6).
  if (card.hasAttribute(PAGE_CARD_ATTR)) {
    const { sub, pending } = pageCardSub();
    card.toggleAttribute(WHO_PENDING_ATTR, pending);
    setCardSub(card, sub);
    return;
  }
  if (!card.hasAttribute(WHO_PENDING_ATTR)) return;
  const key = card.getAttribute("data-sel-turn");
  const turn = key ? (discussTurnForCard(key)?.turn ?? null) : null;
  const id = typeof turn?.sentUser === "string" ? turn.sentUser : (turn?.userId ?? null);
  let text: string;
  if (turn?.state === "refused") text = TURN_NOT_SENT;
  else if (id) {
    const name = discussUserNameHere(id);
    if (!name) return;
    text = inlineTurnSub(name);
  } else if (!turn || (turn.state !== "sending" && turn.state !== "running")) text = inlineTurnSub(null);
  else {
    // Still sending or running, its POST carried no id and its `turn` frame
    // has not named the user yet: wait for it, «…» reserved (a read's
    // refusal meanwhile in its place, gone again once a read answers).
    const runsAs = discussRunsAsHere();
    setCardSub(card, runsAs.state === "refused" ? runsAs.text : inlineTurnSub("…"));
    return;
  }
  card.removeAttribute(WHO_PENDING_ATTR);
  setCardSub(card, text);
}

/** The page card's head line: «Runs as» (the user its next send runs as),
 *  «…» while no read has named that user, or a read's refusal. */
function pageCardSub(): { sub: string; pending: boolean } {
  const runsAs = discussRunsAsHere();
  if (runsAs.state === "user") return { sub: inlineTurnSub(runsAs.name), pending: false };
  return { sub: runsAs.state === "refused" ? runsAs.text : inlineTurnSub("…"), pending: true };
}

/** A refused turn card's sub line: the turn never ran as anyone. */
const TURN_NOT_SENT = "not sent";

function setCardSub(card: Element, sub: string): void {
  const el = card.querySelector(".wiki-sel-card-sub");
  const text = `· ${sub}`;
  if (el && el.textContent !== text) el.textContent = text;
}

function paintTurnCards(): void {
  for (const card of Array.from(document.querySelectorAll(`#articleWrap .${SEL_CARD_CLASS}[data-sel-turn]`))) paintTurnCard(card);
}

/** «Where else» / «History» (no model): the card at once, its body when the route answers. */
async function mentionsCard(kind: "where" | "history", s: Shown, key: string): Promise<void> {
  if (!deps) return;
  const card = placeCard(s, inlineCardHtml(kind, key, `<div class="wiki-discuss-status"><span class="spinner"></span><span>Searching the wiki…</span></div>`, null));
  if (!card) return;
  const r = await fetchMentions(deps.wiki(), key);
  if (!card.isConnected) return;
  const body = card.querySelector(".wiki-sel-card-body");
  if (!body) return;
  if (!r.ok) body.innerHTML = `<div class="wiki-discuss-error" role="alert">${escText(r.message)}</div>`;
  else body.innerHTML = kind === "where" ? whereElseHtml(r.body, { currentRelPath: deps.relPath(), hrefFor: deps.hrefFor }) : historyHtml(r.body);
}

function selActOf(t: EventTarget | null): HTMLElement | null {
  const el = t as HTMLElement | null;
  return el?.closest?.<HTMLElement>(`#${SEL_BAR_ID} [data-selact], #${SEL_MENU_ID} [data-selact]`) ?? null;
}

/** What Enter already means something on: links, controls, widgets. A bare
 *  `[tabindex]` is none: the reader gives one to a `<Question>` card, a
 *  scrolling diagram box and a jumped-to heading, and none of them takes Enter. */
const ENTER_OWNERS =
  "a[href], area[href], button, input, select, textarea, summary, label, iframe, [contenteditable]:not([contenteditable='false']), " +
  "[role=button], [role=link], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=option], [role=tab], [role=checkbox], [role=radio], " +
  "[role=switch], [role=treeitem], [role=combobox], [role=textbox], [role=searchbox], [role=slider], [role=spinbutton]";

/** A focusable element with key handling of its own, as far as the DOM shows it
 *  (an inline handler; an `addEventListener` one is invisible). */
function ownsKeys(el: Element): boolean {
  if (!el.hasAttribute("tabindex")) return false;
  const h = el as HTMLElement;
  return ["onkeydown", "onkeyup", "onkeypress"].some((k) => el.hasAttribute(k)) || !!(h.onkeydown || h.onkeyup || h.onkeypress);
}

/** Is Enter the bar's? Only with focus on the page itself or in the
 *  article's own text (a plain `[tabindex]` container counts): never on a
 *  control, and never outside the article (the rail, the breadcrumb, the panes). */
function enterIsOurs(t: EventTarget | null): boolean {
  const el = t as Element | null;
  if (!el || el === document.body || el === document.documentElement) return true;
  const wrap = document.getElementById("articleWrap");
  if (!wrap || typeof el.closest !== "function" || !wrap.contains(el)) return false;
  for (let n: Element | null = el; n && n !== wrap; n = n.parentElement) if (n.matches(ENTER_OWNERS) || ownsKeys(n)) return false;
  return true;
}

/** Does a scroll of `t` move what the bar or menu is shown for? The document's,
 *  or a scroller holding any part of the selection (`#articleWrap`, a code
 *  block or a results table it starts, ends or runs through: the bar sits at
 *  its end, the menu near its start) or the explainer's frame; not the panes,
 *  nor a scroller beside the selection. */
function scrollMovesSelection(t: EventTarget | null): boolean {
  if (!shown) return false;
  if (!(t instanceof Node) || t === document || t === document.documentElement || t === document.body) return true;
  if (shown.range) return shown.range.intersectsNode(t);
  const frame = document.querySelector(".wiki-explainer-frame");
  return !!frame && t.contains(frame);
}

/** The input behind the last press or key: a selection that settles after a
 *  touch (or pen) press shows the bar (`queueTouchSettle`). */
let lastInput: "mouse" | "touch" | "key" | null = null;
/** A touch selection is settled when it has not changed for this long (a
 *  long-press, then its handles dragged). */
export const TOUCH_SETTLE_MS = 350;
let touchTimer: ReturnType<typeof setTimeout> | null = null;
/** The touch selection the last settle evaluated, by its ends and text:
 *  evaluated once until the selection itself changes. Reading a selection
 *  can set it and restore it (a DecisionLog's authored text,
 *  `authoredSelectionText`), which fires `selectionchange` again with the
 *  same selection; without this each settle queued the next, forever, when
 *  the bar was refused (2 characters). Cleared when the selection collapses. */
let settledSel: { a: Node | null; ao: number; f: Node | null; fo: number; text: string } | null = null;

function sameSettled(sel: Selection): boolean {
  const s = settledSel;
  return !!s && s.a === sel.anchorNode && s.ao === sel.anchorOffset && s.f === sel.focusNode && s.fo === sel.focusOffset && s.text === sel.toString();
}

function queueTouchSettle(): void {
  if (touchTimer) clearTimeout(touchTimer);
  touchTimer = setTimeout(() => {
    touchTimer = null;
    if (lastInput !== "touch") return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      settledSel = null;
      return;
    }
    if (sameSettled(sel)) return;
    // Already shown for this very selection (the bar, or the menu a long-press opened).
    const r = sel.getRangeAt(0);
    let same = false;
    try {
      same = !!shown?.range && shown.range.compareBoundaryPoints(Range.START_TO_START, r) === 0 && shown.range.compareBoundaryPoints(Range.END_TO_END, r) === 0;
    } catch {
      /* the shown range's nodes left the document: not the same selection */
    }
    settledSel = { a: sel.anchorNode, ao: sel.anchorOffset, f: sel.focusNode, fo: sel.focusOffset, text: sel.toString() };
    if (same && selectionMenuOpen()) return;
    maybeShowSelectionBar();
  }, TOUCH_SETTLE_MS);
}

/** Wire the menu once, at boot. */
export function initSelectionMenu(d: SelectionMenuDeps): void {
  deps = d;
  // Show on selection release inside the article pane; the timeout lets the
  // browser finalize the selection first. (articleWrap persists across pages.)
  document.getElementById("articleWrap")?.addEventListener("mouseup", (e) => {
    if ((e as MouseEvent).button !== 0) return;
    if (actedOnPress) {
      actedOnPress = false;
      return;
    }
    // A press on a control (a card's button, the section bar) leaves a live
    // selection as it was: that is no new selection to offer the bar for.
    if ((e.target as Element | null)?.closest?.(`.${SEL_CARD_CLASS}, button, input, textarea, select`)) return;
    setTimeout(maybeShowSelectionBar, 0);
  });
  // On the document: the keyboard's own context menu goes to the focused element.
  document.addEventListener("contextmenu", (e) => onContextMenu(e as MouseEvent));
  // Which input made the selection: a touch long-press ends with no mouseup
  // (iOS/iPadOS), so a selection that settles after a touch press shows the
  // bar; the keyboard's Shift+arrow steps never do (its way in is ⇧F10).
  document.addEventListener("pointerdown", (e) => void (lastInput = (e as PointerEvent).pointerType === "mouse" ? "mouse" : "touch"), true);
  document.addEventListener("keydown", () => void (lastInput = "key"), true);
  // Dismiss on selection collapse and Escape.
  document.addEventListener("selectionchange", () => {
    const sel = window.getSelection();
    if ((!sel || sel.isCollapsed) && shown && !shown.explainer) hideSelectionMenu();
    if (!sel || sel.isCollapsed) settledSel = null;
    if (lastInput === "touch") queueTouchSettle();
  });
  document.addEventListener("keydown", (e) => {
    // The keyboard's context-menu gesture: our menu for a selection that offers it.
    const gesture = e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey);
    // Taken where Enter is (focus on the page or in the article's own text):
    // on a link or a control it is that element's menu.
    if (gesture && !e.ctrlKey && !e.metaKey && !e.altKey && !e.defaultPrevented) {
      if (enterIsOurs(e.target) && openMenuFromKeyboard()) e.preventDefault();
      return;
    }
    // The who box first, open whether or not the bar shows (it hides with a
    // bar whose selection is scrolled away).
    if (e.key === "Escape" && whoBoxOpen()) return closeWhoBox();
    if (!selectionMenuOpen()) return;
    if (e.key === "Escape") return hideSelectionMenu();
    if (moveFocus(e)) return e.preventDefault();
    // Enter: the default action, unless focus is on something Enter already drives.
    if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing && !e.defaultPrevented && enterIsOurs(e.target)) {
      const def = shown?.items[0];
      if (!def) return;
      e.preventDefault();
      activate(def.act, def.key ?? null);
    }
  });
  // A press on an action runs it (its default prevented, so the selection
  // stays); a press elsewhere in the bar or menu keeps the selection; a press
  // anywhere else closes them. «Ask Claude Code» acts on its own click:
  // closing here would not move it, but its selection must stay.
  document.addEventListener("mousedown", (e) => {
    const t = e.target as HTMLElement;
    const act = selActOf(t);
    actedOnPress = false;
    if (act) {
      e.preventDefault();
      if (e.button === 0) {
        actedOnPress = true;
        activate(act.dataset.selact as SelAction, act.dataset.selkey ?? null);
      }
      return;
    }
    // The bar, the menu, Explain's tooltip (inside the bar) and the who box
    // keep the selection; their own controls act on `click`.
    if (t.closest?.(`#${SEL_BAR_ID}, #${SEL_MENU_ID}, #${SEL_WHO_ID}`)) {
      e.preventDefault();
      return;
    }
    if (t.closest?.("#wikiDiscussHandoffBtn, #wikiDiscussHandoffPageBtn")) return;
    hideSelectionMenu();
  });
  // The keyboard's Enter or Space on a focused action (a mouse press already ran it).
  document.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const act = selActOf(t);
    if (act && (e as MouseEvent).detail === 0) {
      e.preventDefault();
      activate(act.dataset.selact as SelAction, act.dataset.selkey ?? null);
      return;
    }
    const whoOpen = t.closest?.<HTMLElement>("[data-selwho-open]");
    if (whoOpen) {
      e.preventDefault();
      openWhoBox(whoOpen);
      return;
    }
    if (t.closest?.("[data-selwho-close]")) {
      closeWhoBox();
      return;
    }
    const whoUser = t.closest?.<HTMLElement>("[data-selwho-user]");
    if (whoUser) {
      pickWho(whoUser.dataset.selwhoUser ?? "");
      return;
    }
    const close = t.closest?.(`.${SEL_CARD_CLASS} [data-sel-card-close]`);
    if (close) {
      const card = close.closest(`.${SEL_CARD_CLASS}`);
      if (card && held?.el === card) held = null;
      card?.remove();
      if (card) dropCard(card);
      if (card?.hasAttribute("data-sel-turn")) cardStateChanged();
      return;
    }
    const collapse = t.closest?.<HTMLElement>(`.${SEL_CARD_CLASS} [data-sel-card-collapse]`);
    if (collapse) {
      const card = collapse.closest(`.${SEL_CARD_CLASS}`);
      if (card) setCollapsed(card, !card.hasAttribute("data-sel-collapsed"));
      cardStateChanged();
      return;
    }
    // «✎ Put this in the page» and an overtaken edit's «Ask again» (Discuss v3 P3).
    const put = t.closest?.<HTMLElement>(`.${SEL_CARD_CLASS} [data-sel-put], .${SEL_CARD_CLASS} [data-sel-ask-again]`);
    if (put) {
      const card = put.closest<HTMLElement>(`.${SEL_CARD_CLASS}`);
      if (card) sendFollowUp(card, put.hasAttribute("data-sel-put") ? "put" : { again: put.dataset.selAskAgain ?? "" });
      return;
    }
    const copy = t.closest?.<HTMLElement>(`.${SEL_CARD_CLASS} [data-sel-copy-answer]`);
    if (copy) {
      const turn = discussTurnForCard(copy.dataset.selCopyAnswer ?? "")?.turn;
      const note = copy.parentElement?.querySelector(".wiki-sel-copy-note");
      if (turn?.text) void copyText(turn.text).then((ok) => note && (note.textContent = ok ? "Copied." : "Copy failed."));
    }
  });
  // A card's follow-up box: Enter or Send (Discuss v3 P2).
  document.addEventListener("submit", (e) => {
    const form = (e.target as HTMLElement | null)?.closest?.<HTMLFormElement>(`.${SEL_CARD_CLASS} form.wiki-sel-follow`);
    if (!form) return;
    e.preventDefault();
    const card = form.closest<HTMLElement>(`.${SEL_CARD_CLASS}`);
    if (card) sendFollowUp(card);
  });
  // Its box edited: the «Change the wording» mark goes with its prompt.
  document.addEventListener("input", (e) => {
    const input = (e.target as HTMLElement | null)?.closest?.<HTMLInputElement>(`.${SEL_CARD_CLASS} [data-sel-followup-input]`);
    if (input) followInputEdited(input);
  });
  // The bar is placed in the viewport: it follows the selection when the page
  // scrolls or resizes. The menu closes on a scroll that moves the selection,
  // as the browser's own does; the Discuss pane following its stream does not.
  document.addEventListener(
    "scroll",
    (e) => {
      if (!scrollMovesSelection(e.target)) return;
      // (The menu itself never scrolls: it has no overflow.)
      const m = document.getElementById(SEL_MENU_ID);
      if (m && m.style.display !== "none") return hideSelectionMenu();
      queueReposition();
    },
    true,
  );
  window.addEventListener("resize", queueReposition);
  onDiscussChange(paintTurnCards);
  setInlineCardHooks({
    reveal: revealCard,
    applied: (card) => void (appliedHere = card),
    reword: rewordInCard,
    reopen: (key, render) => explainedHooks?.reopen(key, render) ?? null,
    outcomeToRow: (key) => explainedHooks?.outcomeToRow(key),
    openFor: (key) => explainedHooks?.openFor(key) ?? null,
    ask: askCard,
    openPage: (o) => openPageCard(o),
  });
  // The «Runs as» line follows the reads and picks while the tooltip or box shows.
  onDiscussChange(() => {
    if (document.getElementById(SEL_TIP_ID)?.style.display === "block") refreshTip();
    const menuWho = document.querySelector<HTMLElement>(`#${SEL_MENU_WHO_ID} [data-seltip-who]`);
    const who = tipWho();
    if (menuWho && who !== undefined) {
      const html = selRunsAsHtml(who, discussRunsAsHere());
      if (menuWho.innerHTML !== html) menuWho.innerHTML = html;
    }
    if (whoBoxOpen()) paintWhoBox();
  });
  // Explain's tooltip: on hover or focus, kept while the pointer or focus is
  // in it, hidden a moment after both leave.
  document.addEventListener("mouseover", (e) => {
    const t = e.target as Element | null;
    if (t?.closest?.(`#${SEL_TIP_ID}, #${SEL_BAR_ID} #wikiExplainBtn`)) showTip();
  });
  document.addEventListener("mouseout", (e) => {
    const t = e.target as Element | null;
    const to = (e as MouseEvent).relatedTarget as Element | null;
    if (!t?.closest?.(`#${SEL_TIP_ID}, #${SEL_BAR_ID} #wikiExplainBtn`)) return;
    if (to?.closest?.(`#${SEL_TIP_ID}, #${SEL_BAR_ID} #wikiExplainBtn`)) return;
    hideTip();
  });
  document.addEventListener("focusin", (e) => {
    const t = e.target as Element | null;
    if (t?.closest?.(`#${SEL_TIP_ID}, #${SEL_BAR_ID} #wikiExplainBtn`)) showTip();
    else if (document.getElementById(SEL_TIP_ID)?.style.display === "block") hideTip(true);
  });
  // A card follows its text's visibility: graph mode, a lens, a fold or a
  // DecisionLog «Vis alle» each change a class or attribute in the pane.
  const wrapEl = document.getElementById("articleWrap");
  if (wrapEl && typeof MutationObserver === "function") {
    new MutationObserver(queueVisibility).observe(wrapEl, { attributes: true, subtree: true, attributeFilter: ["class", "hidden", "open", "style"] });
  }
}
