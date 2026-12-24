/// <reference lib="dom" />
/**
 * The page's discussion: the turn state, the stream, the user rules and the
 * Apply code behind the reader's inline cards (mimir plans
 * muninn-wiki-discuss, -v2 and -v3; the route is `routes/wiki-discuss.ts`).
 * The pane's Discuss tab that first drew it was retired in Discuss v3 P6: a
 * passage's turns are drawn by its card in the article and the whole-page
 * turns by the page card under the title (`wiki-selection-menu.ts`), the
 * list by the Explained tab (`wiki-explained.ts`), and the whole thread by
 * /chat. The file keeps its old name.
 *
 * The page payload's `reader.discussAgent` (a `.wiki-agent.md` at the wiki
 * root that the route accepts, the route registered, an admin viewer) turns
 * it on through {@link setDiscussAgentEnabled}, which the handoff module calls
 * per page; a read-only wiki never has it. A turn starts from a card
 * ({@link startInlineTurn}: Explain, a follow-up, «✎ Put this in the page», the
 * page card's box) or from P1's panel («Ask here», {@link askInDiscuss}, which
 * answers in a card at the passage or in the page card).
 *
 * Each page's discussion lives in {@link discussions}, outside any card's
 * HTML: the stream writes into its record and the cards are painted from it
 * ({@link onDiscussChange}), so a turn keeps streaming while its card is
 * closed or the reader is on another page.
 *
 * A turn that ends `done` with a proposed edit (P4) gets a diff card, fetched
 * from `POST /api/wiki/discuss/apply` by the turn's id while it is the current
 * turn; a newer turn retires it. The text the edit replaces is painted with
 * the CSS highlight {@link DISCUSS_EDIT_MARK_HIGHLIGHT} (no element added; a
 * closed Fold around it is opened) while the edit is offered. Apply sends the
 * preview's two hashes back and renders the page again. A transient refusal
 * (another writer, uncommitted changes, a Gardener card, a server error)
 * keeps Apply; `stale`/`changed` and a failed preview offer «Preview again»
 * (fresh hashes); a lost Apply answer previews the turn again to learn
 * whether it wrote, never claiming it did not; «Change the wording» fills the
 * card's own box for an Edit turn; Discard drops the card's edit. The outcome
 * stays on the card (`InlineCardHooks`, `finishApply`); where no card can
 * show it, it goes to the Explained tab's row for its group (P6). Apply is in
 * the read-only write selectors, «Change the wording» in the egress ones,
 * and both in `WIKI_READ_SLICE_HIDDEN_SELECTOR`.
 *
 * Discuss v2 (PR 4): the discussion is the page's wiki thread. A full thread
 * read (`GET /api/wiki/discuss/thread`, once per page per session: a turn
 * started, the page card opened, the Explained tab shown, a user pick) joins
 * the live thread's turns to the ones streamed here (by turn id), names the
 * bot and user for «Open in chat ↗» (`/chat?…&src=wiki`), and carries the
 * page's v1 one-shot turns for the Explained tab's «Before threads». Whose
 * thread a view holds follows the user rules (R1–R6) at the top of the
 * thread section below.
 */

import { copyText } from "./copy-path.ts";
import { makeSseFrameParser } from "./client-runtime.ts";
import { wikiDiscussRefused } from "./wiki-readonly-client.ts";
import { readActiveWikiName, readFindSelfWiki } from "./wiki-param.ts";
import {
  applyDiscussFrame,
  DISCUSS_REWORD_PROMPT,
  editMarkHolds,
  editMarkTarget,
  editMarkWords,
  openFoldsAround,
  editUnsettled,
  currentTurn,
  discussPopOutHref,
  discussToolsOpen,
  applyThreadWho,
  dropStoredCopy,
  mergeThreadTurns,
  settleLightTurns,
  turnLive,
  turnsFromThread,
  type StoredDiscussTurn,
  type StoredThreadMessage,
  applyAnswerLost,
  editAfterApplyRefusal,
  editAfterLostApply,
  editAfterPreviewFailure,
  readEditPreview,
  discussionLive,
  discussRefusalMessage,
  discussRunsAs,
  discussUserName,
  type DiscussRunsAs,
  newTurn,
  streamClosed,
  whenSlow,
  type DiscussEditPreview,
  type DiscussPassage,
  type DiscussTurnView,
  type DiscussionView,
  type HeldPassage,
  heldForBody,
} from "./wiki-discuss-state.ts";
import { uncommittedNote } from "../../../wiki/core/write-answer.ts";
import { SEL_CARD_CLASS, hasBox } from "./wiki-selection-menu-model.ts";
import { reloadIfLive, viewToken } from "./wiki-pane-view.ts";
import { STATUS_ASK_PARAM, STATUS_ASK_VALUE } from "../../../wiki/discuss-bounds.ts";

const DISCUSS_PATH = "/api/wiki/discuss";
const CONTINUE_PATH = "/api/wiki/discuss/continue";
const APPLY_PATH = "/api/wiki/discuss/apply";
const THREAD_PATH = "/api/wiki/discuss/thread";
/** The wiki's bot as the last thread read named it, and each bot's user as
 *  the reader last picked it. */
const botKey = (wiki: string) => `muninn-discuss-bot-${wiki}`;
const userKey = (bot: string) => `muninn-discuss-user-${bot}`;

function lsGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function lsSet(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* storage blocked: the route's default user answers instead */
  }
}
/** The CSS highlight (`::highlight(…)`) on the text the current turn's proposed edit would replace. */
export const DISCUSS_EDIT_MARK_HIGHLIGHT = "wiki-discuss-edit-mark";
export { DISCUSS_REWORD_PROMPT };

export interface DiscussTabDeps {
  /** The served wiki's registry name. */
  wiki(): string;
  /** The open page's relPath, or null off a page. */
  relPath(): string | null;
  /** Fetch and render the open page again, after an Apply wrote it. */
  reload?(): void;
}

let deps: DiscussTabDeps | null = null;
let enabled = false;

/** A Status row's «Ask» (mimir plan muninn-wiki-status-loop, PR 5): the page
 *  the address named with `&ask=status`, read once when the module loads
 *  (before the reader's first history write may drop the query). Its
 *  whole-page turns carry `statusRow: true` for this document's life; `open`
 *  is whether the page card is still to be opened for it. Keyed by wiki and
 *  relPath: the wiki is the one the shell gives {@link DiscussTabDeps.wiki}
 *  (`FIND_SELF_WIKI || WIKI`), so a same-relPath page on another wiki is not it. */
const statusAsk: { wiki: string; relPath: string; open: boolean; flag: boolean } | null = (() => {
  try {
    const q = new URLSearchParams(location.search);
    const rel = q.get("relPath");
    return q.get(STATUS_ASK_PARAM) === STATUS_ASK_VALUE && rel ? { wiki: readFindSelfWiki() || readActiveWikiName(), relPath: rel, open: true, flag: true } : null;
  } catch {
    return null;
  }
})();

/** Is this page the one Ask named? */
const isStatusAskPage = (wiki: string | undefined, relPath: string | null) => !!statusAsk && statusAsk.wiki === wiki && statusAsk.relPath === relPath;

/** Whether the page card is to be opened for a Status row's «Ask» on `relPath`;
 *  true once, and the `ask` parameter is then taken off the address, so a
 *  reload opens no card (the page's turns still carry the flag). With
 *  `discussOn` false (no wiki agent here) the parameter is taken off just the
 *  same, and nothing is opened or flagged. */
export function takeStatusAskOpen(relPath: string | null, discussOn = true): boolean {
  if (!statusAsk?.open || !isStatusAskPage(deps?.wiki(), relPath)) return false;
  statusAsk.open = false;
  if (!discussOn) statusAsk.flag = false;
  try {
    const u = new URL(location.href);
    u.searchParams.delete(STATUS_ASK_PARAM);
    history.replaceState(history.state, "", u.pathname + u.search + u.hash);
  } catch {
    /* no history here */
  }
  return discussOn;
}
/** Every page's discussion this session, by wiki and relPath. */
const discussions = new Map<string, DiscussionView>();
let turnSeq = 0;

/** The edit mark now: for which turn's preview (turn key and preview hash),
 *  in which article, over which range (null: not found there) and the words
 *  that range covered when it was found. */
let editMark: { want: string; article: Element; range: Range | null; words: string } | null = null;
let paintQueued = false;
/** Each preview request's number, per turn key: an older answer arriving late
 *  never replaces a newer preview's hashes. */
const previewSeq = new Map<string, number>();

const keyOf = (wiki: string, relPath: string) => `${wiki}\n${relPath}`;

function here(): DiscussionView | null {
  const relPath = deps?.relPath();
  if (!deps || !relPath) return null;
  return discussions.get(keyOf(deps.wiki(), relPath)) ?? null;
}

function ensureHere(): DiscussionView | null {
  const relPath = deps?.relPath();
  if (!deps || !relPath) return null;
  const k = keyOf(deps.wiki(), relPath);
  let d = discussions.get(k);
  if (!d) {
    d = { wiki: deps.wiki(), relPath, discussionId: null, turns: [] };
    discussions.set(k, d);
  }
  return d;
}

/** The open page's discussion, as the tab holds it (the Explained tab reads
 *  its turns; Discuss v3 P5). Null off a page or before anything was read. */
export function discussionHere(): DiscussionView | null {
  return here();
}

/** Whether this page has the wiki agent (the cards' thread turns; the page
 *  card and the Explained tab need an article too, {@link discussPageOn}). */
export function discussAgentOn(): boolean {
  return enabled;
}

/** A whole-page turn refused where {@link discussPageOn} is false. */
const NO_PAGE_CARD = "This page has no whole-page discussion: ask about it in chat.";

/** Whether the page card and the Explained tab are offered here: the wiki
 *  agent and an article. An explainer page has neither (the plan's «Edge
 *  cases»: Explain is the classic card there); one predicate for both, so a
 *  page card's turns are never stored where the tab cannot show them. */
export function discussPageOn(): boolean {
  return enabled && !!document.querySelector("#articleWrap .wiki-article");
}

/** Per page render: whether the page's wiki has an agent this viewer may use.
 *  Never on a read-only wiki (the route refuses it; the controls are blocked
 *  by the egress selectors as a backstop). */
export function setDiscussAgentEnabled(on: boolean): void {
  enabled = on && !wikiDiscussRefused();
  // Discuss v3 P1: the user the next turn runs as, read when the page renders
  // (not when the selection bar first shows: its actions fire on mousedown,
  // and a reader can press Explain before a later read answers).
  if (enabled) {
    const d = ensureHere();
    if (d) void loadWho(d);
  }
  paint();
  // The render's later enhancements (the ref links) replace text nodes the
  // mark's range may sit in: the mark is checked again once they have run.
  if (enabled) afterRender(() => syncEditMark(here()));
}

function afterRender(run: () => void): void {
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
  else setTimeout(run, 0);
}

/** Is this wiki read-only right now? Read at every send, independent of
 *  {@link enabled}: the window flag, or the class the read-only guard stamps.
 *  The keydown guard does not cover P1's question box, so this is the
 *  backstop for its ⌘/Ctrl+Enter. */
export function discussSendBlocked(): boolean {
  return wikiDiscussRefused() || !!document.body?.classList.contains("wiki-readonly-wiki");
}

/** A full read of the open page's thread (once per page per session), then a
 *  paint: the page card opened (`follow`, R4: the reader's own show, which
 *  follows the kept user) or the Explained tab shown (its «Before threads»
 *  are the full read's). Never the light read's display data. */
export function loadDiscussThread(follow = false): void {
  if (!enabled || !deps) return;
  maybeLoad(follow);
  paint();
}

/** Where «Ask here» places its card (Discuss v3 P6): the range the panel read
 *  when it opened, if it is still in the article, else the held passage it
 *  captured then (the panel may have no live range by the time it sends). */
export interface AskPlace {
  range: Range | null;
  held: HeldPassage | null;
}

/** «Ask here» from P1's panel (Discuss v3 P6): one Explore turn about the
 *  passage, answered in a card at the passage, or about the whole page
 *  (`passage` null), answered in the page card. The refusal text when nothing
 *  was sent (off, read-only, off a page, a turn or an Apply of the discussion
 *  still running), else null. */
export function askInDiscuss(question: string, passage: DiscussPassage | null, place: AskPlace = { range: null, held: null }): string | null {
  if (!enabled) return "This wiki has no wiki agent here.";
  if (discussSendBlocked()) return "This wiki is read-only: nothing on it is sent to a model.";
  if (!passage && !discussPageOn()) return NO_PAGE_CARD;
  // A turn or an Apply running: refused before any card opens or is replaced.
  const d = ensureHere();
  const held = d ? heldOff(d) : null;
  if (held) return held.refused;
  if (!cardHooks?.ask) return "The turn could not start here.";
  return cardHooks.ask(question, passage, place);
}

/** 💬 Discuss in the page header (Discuss v3 P6, D13): the page card under
 *  the title, the caret in its box. `follow` is R4 (the reader's own show).
 *  False when it did not open (off, off a page). */
export function openDiscussPageCard(follow = true): boolean {
  if (!discussPageOn() || !cardHooks?.openPage) return false;
  return cardHooks.openPage({ follow, focus: true }) !== null;
}

/** What a card's send adds (Discuss v3 P2): a follow-up's card's first turn
 *  (D9), or a first turn's DOM-order held passage (D12), read before the POST. */
export interface InlineTurnOpts {
  originTurnId?: string;
  held?: HeldPassage | null;
}

/**
 * A card's turn (Discuss v2 PR 5, D3): one turn of this page's thread about
 * `passage`, answered in an inline card under the paragraph, or (Discuss v3
 * P6, `passage` null) about the whole page, answered in the page card under
 * the title. The card draws the turn record through {@link discussTurnForCard}
 * and repaints on {@link onDiscussChange}; `mode` is this turn's. A refusal
 * before the request says why, in the words the panel uses; `busy` marks the
 * one a caller may route elsewhere (a turn still running, or an Apply with no
 * outcome yet), `busyWhy` its words for that elsewhere. An Apply in flight,
 * or one whose answer was lost and is not settled, holds off a new turn: that
 * turn would become the current one, and the Apply's outcome (a refusal,
 * «Check again») is offered on the current turn only.
 */
export function startInlineTurn(question: string, passage: DiscussPassage | null, mode: "explore" | "edit", card: InlineTurnOpts = {}): { key: string } | { refused: string; busy?: true; busyWhy?: string } {
  if (!enabled) return { refused: "This wiki has no wiki agent here." };
  if (discussSendBlocked()) return { refused: "This wiki is read-only: nothing on it is sent to a model." };
  const d = ensureHere();
  const held = d ? heldOff(d) : null;
  if (held) return held;
  const key = startTurn(question, passage, { mode, ...card });
  return key ? { key } : { refused: "The turn could not start here." };
}

/** What holds off a new turn of `d` (its refusal): a turn of it still
 *  running, from any card, or an Apply in flight or with a lost
 *  answer not settled, on any turn (a newer turn that arrived meanwhile from
 *  /chat or another browser tab does not settle it). Null when a turn may start. */
function heldOff(d: DiscussionView): { refused: string; busy: true; busyWhy?: string } | null {
  if (discussionLive(d)) return { refused: "This page's discussion has a turn still running: ask when it has ended.", busy: true };
  const unsettled = d.turns.map((t) => t.edit).find(editUnsettled);
  if (unsettled?.state === "applying")
    return { refused: "This page's discussion has an Apply still running: ask when it has ended.", busy: true, busyWhy: "an Apply in the page's discussion is still running, so not in it" };
  if (unsettled?.retry === "lost")
    return {
      refused: "Apply's answer was lost, so whether it wrote is not known yet: settle it with «Check again» (or Discard) on its edit, in its card, then ask.",
      busy: true,
      busyWhy: "an Apply in the page's discussion has no known outcome yet, so not in it",
    };
  return null;
}

/** Why a card's follow-up cannot be sent now (the refusal
 *  {@link startInlineTurn} would give for a turn or Apply of the open page's
 *  discussion), or null. The card disables its Send and shows this. */
export function discussHeldOffHere(): string | null {
  const d = here();
  return d ? (heldOff(d)?.refused ?? null) : null;
}

/** «Open in chat ↗» on a card: the open page's thread in /chat
 *  (`discussPopOutHref`), null until its thread, bot and user are known. */
export function discussPopOutHrefHere(): string | null {
  return discussPopOutHref(here());
}

/** The turn an inline card draws, by key, in the open page's discussion;
 *  `current` decides whether its edit card is offered. Null once the turn is
 *  gone (Start over, another page). */
export function discussTurnForCard(key: string): { turn: DiscussTurnView; current: boolean } | null {
  const d = here();
  const t = d?.turns.find((x) => x.key === key) ?? d?.closedCardTurns?.find((x) => x.key === key) ?? null;
  return d && t ? { turn: t, current: currentTurn(d) === t } : null;
}

/** What the selection menu does for an inline card the edit controls act
 *  from (Discuss v3 P3); the menu registers them at boot, since it imports
 *  this module and not the other way round. */
export interface InlineCardHooks {
  /** An Apply that wrote nothing: unfold the card and bring it into view. */
  reveal(card: HTMLElement): void;
  /** An Apply that wrote: the page renders again, and the card, put back at
   *  the new text, takes focus on its outcome. */
  applied(card: HTMLElement): void;
  /** «Change the wording»: the card's own box takes the prompt and sends an Edit turn. */
  reword(card: HTMLElement): void;
  /** Discuss v3 P5: open the card of turn `key`'s group again (its card was
   *  closed or replaced while an Apply ran, `render` when the Apply wrote);
   *  null when the outcome goes to the Explained tab's row (P6). */
  reopen?(key: string, render: boolean): HTMLElement | null;
  /** Discuss v3 P6: an Apply's outcome no card can show goes to the Explained
   *  tab, on its group's row. */
  outcomeToRow?(key: string): void;
  /** Discuss v3 P6: open the card of turn `key`'s group (the reader asked:
   *  «Change the wording» with no card showing the turn), or null. */
  openFor?(key: string): HTMLElement | null;
  /** Discuss v3 P6: «Ask here» answered in a card ({@link askInDiscuss}). */
  ask?(question: string, passage: DiscussPassage | null, place: AskPlace): string | null;
  /** Discuss v3 P6 (D13): open the page card ({@link openDiscussPageCard}). */
  openPage?(o: { follow?: boolean; focus?: boolean }): HTMLElement | null;
}
let cardHooks: InlineCardHooks | null = null;
export function setInlineCardHooks(h: InlineCardHooks): void {
  cardHooks = h;
}

/** The inline card in the article drawing turn `key`, any of its turns (a
 *  card holds them all in `data-sel-turns` since P2), or null. */
function inlineCardFor(key: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#articleWrap .${SEL_CARD_CLASS}[data-sel-turns~="${CSS.escape(key)}"]`);
}

/** Called after every state change (a stream frame, a preview, an Apply):
 *  the inline cards and the Explained tab repaint from it. Returns the
 *  unsubscribe. */
const changeListeners = new Set<() => void>();
export function onDiscussChange(fn: () => void): () => void {
  changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}

interface TurnOpts extends InlineTurnOpts {
  mode?: "explore" | "edit";
}

/** Start a turn of this page's discussion: its key, or null when nothing was
 *  sent (off, read-only, off a page, or a turn still running). */
function startTurn(question: string, passage: DiscussPassage | null, opts: TurnOpts = {}): string | null {
  if (!enabled || discussSendBlocked()) return null;
  const d = ensureHere();
  if (!d || !question.trim() || discussionLive(d)) return null;
  maybeLoad(false);
  const key = `t${++turnSeq}`;
  void runTurn(d, key, question.trim(), passage, opts);
  return key;
}

function paint(): void {
  for (const fn of changeListeners) fn();
  syncEditMark(here());
}

/** Paint at most once a frame: deltas arrive many times a second. */
function schedulePaint(): void {
  if (paintQueued) return;
  paintQueued = true;
  const run = () => {
    paintQueued = false;
    paint();
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
  else setTimeout(run, 0);
}
async function runTurn(d: DiscussionView, key: string, question: string, passage: DiscussPassage | null, opts: TurnOpts): Promise<void> {
  const turn = newTurn(key, question, passage);
  turn.createdAt = Date.now();
  // Every reader send is a card's since P6 (the tab's `tab` is history).
  turn.sentFrom = "card";
  turn.originTurnId = opts.originTurnId ?? null;
  // Only a first turn holds its passage (a follow-up's card's first turn does).
  if (!opts.originTurnId && passage && opts.held) turn.held = opts.held;
  d.turns.push(turn);
  paint();
  const body: Record<string, unknown> = { wiki: d.wiki, relPath: d.relPath, question };
  if (passage) {
    Object.assign(body, { selection: passage.selection, before: passage.before, after: passage.after, atStart: passage.atStart, atEnd: passage.atEnd, heading: passage.heading });
    if (passage.edge) body.edge = passage.edge;
  }
  if (d.discussionId) body.discussionId = d.discussionId;
  // Only the flag: the server builds the row's facts from its stored sweep.
  if (!passage && !opts.originTurnId && statusAsk?.flag && isStatusAskPage(d.wiki, d.relPath)) body.statusRow = true;
  body.mode = opts.mode ?? "explore";
  body.sentFrom = "card";
  if (opts.originTurnId) body.originTurnId = opts.originTurnId;
  else if (passage && opts.held) {
    const held = heldForBody(opts.held, passage.selection);
    if (held) body.held = held;
  }
  const user = sendUserOf(d); // R2
  if (user) body.userId = user;
  // The id this POST carries, or none (the engine's default user): the
  // inline card's head names it (R6), never a later read's «Runs as».
  turn.sentUser = user;
  let res: Response;
  const stopWait = whenSlow(() => {
    if (turn.state !== "sending") return;
    turn.waiting = true;
    schedulePaint();
  });
  const answered = () => {
    stopWait();
    if (!turn.waiting) return;
    turn.waiting = false;
    schedulePaint();
  };
  try {
    res = await fetch(DISCUSS_PATH, { method: "POST", headers: { "Content-Type": "application/json", Accept: "text/event-stream" }, body: JSON.stringify(body) });
    answered();
  } catch {
    answered();
    turn.state = "refused";
    turn.message = "The turn could not start: the server did not answer.";
    schedulePaint();
    return;
  }
  if (!res.ok || !res.body) {
    let data: Record<string, unknown> | null = null;
    try {
      data = (await res.json()) as Record<string, unknown>;
    } catch {
      data = null;
    }
    turn.state = "refused";
    turn.message = discussRefusalMessage(res.status, data);
    noteUserRefusal(d, data, user);
    if (res.status === 409 && data?.reason === "closed") closedElsewhere(d, turn);
    schedulePaint();
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parser = makeSseFrameParser((frame) => {
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(frame.data || "{}") as Record<string, unknown>;
    } catch {
      return;
    }
    const out = applyDiscussFrame(turn, frame.event, data);
    if (out.discussionId) {
      // The thread this view posts to now: a light snapshot of another one goes.
      settleLightTurns(d, out.discussionId);
      if (!d.discussionId) d.discussionId = out.discussionId;
    }
    if (frame.event === "turn") {
      dropStoredCopy(d, turn);
      if (typeof data.userId === "string") {
        // Listed only as the server states it for this id (`userPostable`):
        // a default user it ran as unasked who is no chat user holds the
        // thread but is never sent, never kept (R2). The name is the frame's,
        // so U and its name never disagree after a read named someone else.
        const named = typeof data.userName === "string" && data.userName ? data.userName : null;
        d.userName = named ?? d.users?.find((u) => u.id === data.userId)?.name ?? (data.userId === d.userId ? (d.userName ?? null) : null);
        d.userListed = data.userPostable === true;
        d.userId = data.userId;
        if (d.userListed) adoptUser(botOf(d), data.userId); // R2
      }
    }
    schedulePaint();
  });
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      parser.push(decoder.decode(chunk.value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.end();
  } catch {
    /* the connection dropped: streamClosed says so */
  }
  streamClosed(turn);
  schedulePaint();
  if (turn.state === "done" && turn.proposedEdit && turn.turnId && currentTurn(d) === turn) void previewEdit(turn);
}
/** A card's send found the page's discussion closed elsewhere (Start over in
 *  /chat or another browser tab): its turns leave this view (the closed
 *  thread is in /chat), the thread is read again, and the card that sent it
 *  closes and says so (`closedElsewhere`, which the card reads from
 *  `closedCardTurns`: the refused turn leaves `turns` too, so the view holds
 *  only the re-read thread's turns, plus a send still in flight). */
function closedElsewhere(d: DiscussionView, refused: DiscussTurnView): void {
  refused.closedElsewhere = true;
  (d.closedCardTurns ??= []).push(refused);
  d.turns = d.turns.filter((t) => t !== refused && !t.turnId && turnLive(t));
  d.discussionId = null;
  reloadThread(d);
}
/** Fetch the current turn's edit preview from its stored turn id: when the
 *  turn ends, and again from «Preview again» (the hashes it answers replace
 *  the card's; an answer to an older request is dropped). */
async function previewEdit(t: DiscussTurnView): Promise<void> {
  if (!t.turnId) return;
  const seq = (previewSeq.get(t.key) ?? 0) + 1;
  previewSeq.set(t.key, seq);
  t.edit = { state: "loading", preview: null, message: null };
  schedulePaint();
  const r = await postApply({ turnId: t.turnId, preview: true });
  if (previewSeq.get(t.key) !== seq || t.edit?.state !== "loading") return;
  const preview = r.ok ? readEditPreview(r.body) : null;
  t.edit = preview ? { state: "ready", preview, message: null } : editAfterPreviewFailure(r.status, r.body);
  schedulePaint();
}
/** «Preview again» / «Check again» on a card (or, for «Check again», an
 *  Explained row) that holds no Apply. */
function retryEdit(key: string): void {
  const d = here();
  const t = turnByKey(key);
  const e = t?.edit;
  // A lost Apply is settled on its own turn, current or not (fix round 1 batch 2, D).
  if (!d || !t || !e?.retry || (e.state !== "refused" && e.state !== "failed") || (currentTurn(d) !== t && e.retry !== "lost") || discussSendBlocked()) return;
  if (e.retry === "lost") void settleLostApply(d, t, e.preview ?? null, viewToken());
  else void previewEdit(t);
}
/** Apply's answer was lost: preview the same turn again to learn whether it
 *  wrote ({@link editAfterLostApply}); `shown` is the preview Apply sent, and
 *  `view` the pane's view token when the reader pressed it. */
async function settleLostApply(d: DiscussionView, t: DiscussTurnView, shown: DiscussEditPreview | null, view: number): Promise<void> {
  const preview = shown ?? lostPreview.get(t.key) ?? null;
  if (!t.turnId || !preview) return;
  lostPreview.set(t.key, preview);
  t.edit = { state: "applying", preview, message: "Apply's answer did not arrive: checking whether it wrote…" };
  paint();
  const r = await postApply({ turnId: t.turnId, preview: true });
  const out = editAfterLostApply(preview, r);
  t.edit = out.edit;
  if (out.edit.retry !== "lost") lostPreview.delete(t.key);
  finishApply(d, t, out.reload, view);
}

/** The preview a lost Apply sent, kept while «Check again» is offered. */
const lostPreview = new Map<string, DiscussEditPreview>();

/** Paint the card; render the page again when it reads as written. The
 *  outcome ends on the card that shows the turn (Discuss v3 P3), found by any
 *  of its turns: with no render it is unfolded and brought into view; before
 *  a render it is marked, and the render puts it back at the new text
 *  (`reattachCard`). When no card shows the turn (the reader closed or
 *  replaced it while Apply ran, or its text is hidden) its group's card opens
 *  again as `reopenDecision` allows (the page card for a whole-page turn);
 *  where that would drop a typed follow-up or a running turn, or the card
 *  would not be seen (its passage under graph mode, or under a lens when
 *  nothing renders), the outcome goes to the Explained tab, on its group's
 *  row (P6, the orchestrator's ruling 1). The page renders again by
 *  `reloadIfLive`'s rule over `view`, the pane's view when Apply was pressed
 *  (F9): `deps.relPath()` moves when a clicked page answers, not at the click. */
function finishApply(d: DiscussionView, t: DiscussTurnView, reload: boolean, view: number): void {
  paint();
  if (!deps || deps.relPath() !== d.relPath) return;
  const card = cardHooks ? (inlineCardShowing(t.key) ?? cardHooks.reopen?.(t.key, reload) ?? null) : null;
  if (card) {
    if (reload) cardHooks!.applied(card);
    else cardHooks!.reveal(card);
  } else cardHooks?.outcomeToRow?.(t.key);
  const r = deps.reload;
  if (reload && r) reloadIfLive(view, r, d.relPath);
}

/** The inline card showing turn `key` where the reader can see it, or null.
 *  One hidden with its text (graph mode, a lens) shows nothing; where nothing
 *  is laid out there is no telling, and it counts as shown. */
function inlineCardShowing(key: string): HTMLElement | null {
  const card = inlineCardFor(key);
  if (!card) return null;
  const wrap = document.getElementById("articleWrap");
  return !wrap || !hasBox(wrap) || hasBox(card) ? card : null;
}

async function postApply(body: Record<string, unknown>): Promise<{ ok: boolean; status: number; body: Record<string, unknown> | null }> {
  try {
    const res = await fetch(APPLY_PATH, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { ok: res.ok, status: res.status, body: data };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}
/** Apply: the previewed edit, by turn id and the two hashes the preview gave. */
async function applyEdit(key: string): Promise<void> {
  const d = here();
  const t = turnByKey(key);
  if (!d || !t?.turnId || t.edit?.state !== "ready" || !t.edit.preview || currentTurn(d) !== t || discussSendBlocked()) return;
  const preview = t.edit.preview;
  const view = viewToken();
  t.edit = { state: "applying", preview, message: null };
  paint();
  const r = await postApply({ turnId: t.turnId, baseHash: preview.baseHash, previewHash: preview.previewHash });
  if (r.ok && r.body?.ok === true) {
    const uncommitted = uncommittedNote(r.body);
    t.edit = {
      state: "applied",
      preview,
      message: r.body.committed === true ? "Applied to the page, with a log.md entry and a commit." : uncommitted ? `Applied to the page. ${uncommitted}` : "Applied to the page, with a log.md entry; it was not committed here.",
    };
    // The page on screen is the one written: render it again.
    finishApply(d, t, true, view);
    return;
  }
  // No answer, a success whose body did not arrive whole, or a gateway's 5xx:
  // the request may have written, so ask the route rather than claim either way.
  if (applyAnswerLost(r)) {
    await settleLostApply(d, t, preview, view);
    return;
  }
  t.edit = editAfterApplyRefusal(preview, r.status, r.body);
  finishApply(d, t, false, view);
}

/** «Change the wording»: the card's own box asks for another wording, ahead
 *  of any draft, marked to send an Edit turn (an Explore turn gets no edit
 *  rules, so it could return no edit). With no card holding the turn, its
 *  group's card opens first (P6, ruling 1: never a tab). */
function rewordEdit(key: string): void {
  const t = turnByKey(key);
  if (!t || discussSendBlocked() || !cardHooks) return;
  const card = inlineCardFor(key) ?? cardHooks.openFor?.(key) ?? null;
  if (card) cardHooks.reword(card);
}

function discardEdit(key: string): void {
  const t = turnByKey(key);
  if (!t?.edit || t.edit.state === "applying" || t.edit.state === "applied") return;
  t.edit = { state: "discarded", preview: null, message: null };
  paint();
}

/** Paint the text the current turn's ready edit would replace (opening a
 *  closed Fold around it); take the paint off on any other state, turn or
 *  page. A target found, or not found, in this article is not searched again
 *  while its range still covers the words it was found on; one a later text
 *  node replacement broke is found again, and its Folds are left as the
 *  reader has them (a Fold the reader closed stays closed). */
function syncEditMark(d: DiscussionView | null): void {
  const article = document.querySelector<HTMLElement>("#articleWrap .wiki-article");
  const cur = d ? currentTurn(d) : null;
  const p = cur?.edit?.state === "ready" || cur?.edit?.state === "applying" ? cur.edit.preview : null;
  const want = p && cur ? `${cur.key}\n${p.previewHash}` : "";
  const same = !!editMark && !!article && editMark.want === want && editMark.article === article;
  if (same && (!editMark!.range || editMarkHolds(article!, editMark!.range, editMark!.words))) return;
  editMark = null;
  const found = p && article ? editMarkTarget(article, p) : null;
  if (p && article) editMark = { want, article, range: found?.range ?? null, words: found ? editMarkWords(found.range) : "" };
  if (found && article && !same) openFoldsAround(article, found.node);
  paintEditMark(found?.range ?? null);
}

/** The edit mark through the CSS Custom Highlight API; without it, no mark. */
function paintEditMark(range: Range | null): void {
  const registry = (globalThis as unknown as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
  const Highlight = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  if (!registry || !Highlight) return;
  if (range) registry.set(DISCUSS_EDIT_MARK_HIGHLIGHT, new Highlight(range));
  else registry.delete(DISCUSS_EDIT_MARK_HIGHLIGHT);
}

/** A turn of the open page by key: one of the discussion's, or one only a
 *  card still draws (`closedCardTurns`: an unsettled Apply's outcome and «Check
 *  again» land there). */
function turnByKey(key: string): DiscussTurnView | null {
  const d = here();
  return d?.turns.find((t) => t.key === key) ?? d?.closedCardTurns?.find((t) => t.key === key) ?? null;
}

/** `from`: the pressed control. A copy failure selects the prompt box beside
 *  it, in its card. */
async function continueInClaudeCode(key: string, from: HTMLElement): Promise<void> {
  const t = turnByKey(key);
  if (!t?.turnId || t.handover?.state === "busy") return;
  const card = from.closest<HTMLElement>(".wiki-sel-card");
  t.handover = { state: "busy", note: "Building the prompt…" };
  paint();
  let prompt: string | null = null;
  try {
    const res = await fetch(CONTINUE_PATH, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnId: t.turnId }) });
    const data = (await res.json().catch(() => null)) as { prompt?: unknown; error?: unknown } | null;
    if (res.ok && typeof data?.prompt === "string") prompt = data.prompt;
    else t.handover = { state: "failed", note: typeof data?.error === "string" ? `${data.error} (${res.status})` : `The prompt could not be built (${res.status}).` };
  } catch {
    t.handover = { state: "failed", note: "The prompt could not be built: the server did not answer." };
  }
  if (prompt === null) {
    paint();
    return;
  }
  const ok = await copyText(prompt);
  t.handover = ok
    ? { state: "done", note: `Copied, ${prompt.length} characters. Paste it into Claude Code.` }
    : { state: "failed", note: "Copy failed. The prompt is below: copy it by hand.", prompt };
  paint();
  if (!ok) {
    const out = card?.querySelector<HTMLTextAreaElement>(".wiki-sel-card-cont .wiki-discuss-cont-out");
    out?.focus();
    out?.select();
  }
}
// ── The page's thread (Discuss v2, PR 4) ─────────────────────────────────

/*
 * Whose thread (PR #913 class check). Per bot, K is the kept user
 * (`muninn-discuss-user-<bot>`; another window may change it). Per view (a
 * page here, or a Trace card), U is the user its last read or turn returned,
 * T its thread (owned by U), live a turn of it running.
 *  R1 A read posts what a send would (R2's rule, so a read beside a send
 *     names the same user: fix round 3). Then U := read's user, and K := U
 *     when K is null and U is listed (adopted once, so a thread stays with
 *     its user when /chat's default user changes). The light read
 *     (`loadWho`) never adopts K.
 *  R2 A send: U when listed; else with T none, without T K, else none. The
 *     `turn` event sets U and T, and K when null and U is listed. (The
 *     engine refuses T with another user.) Listed (`userListed`) is the
 *     server's fact, `userPostable`, stated on every answer that names U
 *     (both reads and the `turn` frame) for that exact id: the engine takes
 *     a posted id only if it is one of the bot's chat users, and the route
 *     answers from that list whatever `MUNINN_AUTH` hides from `users`
 *     (class check, fix round 3; rounds 1–2 guessed it from `users`, from
 *     holding T and from a send answered as U, and missed cases each time).
 *     With T and U not listed, a read and a send post none: the engine's
 *     default user, T's owner while the default has not moved.
 *  R3 A pick (the who box, Discuss v3 P1; the pane's «as» menu and refusal
 *     picker went with the tab in P6) is refused while any view of the bot
 *     is live; else K := the pick and every view of the bot here (pages and
 *     Trace cards) drops U, T, its turns and its one-shot turns;
 *     the current page and every open Trace card read again at once, other
 *     pages when shown.
 *  R4 A show the reader asked for (the page card opened from 💬 Discuss; the
 *     tab's click until P6) resets a view with U ≠ K that is not live.
 *     A read without T (a thread closed elsewhere, a pick, a Trace
 *     read or poll) also goes as K under R1. Known gaps (#913 follow-up): a
 *     send during such a read can pair T with another user, and R3/R4 drop a
 *     turn whose Apply is running or was lost.
 *  R5 An unknown-user refusal for X clears K only when K is X; its picker is R3.
 *     A refusal's users (`no-user`/`unknown-user`, either read) are the who
 *     box's choosable users until a read names the user; the engine sends
 *     them on an authenticating instance too, and a pick is then the only
 *     way a turn can run, so they are offered there as well.
 *  Who state, enumerated (fix round 2): `wiki-boot/wiki-discuss-who.test.ts`
 *  walks read × outcome × T held × auth and asserts the posted id, «Runs
 *  as», the who box, K and the retry; its second table (fix round 3, the
 *  class check) walks auth × K × the default user × T × a moved default ×
 *  a read during the POST for an inline send's posted id, card head and
 *  «Runs as». A read (light or full) with no answer
 *  or a 5xx other than `no-bot`, while no read has named the user, is read
 *  again (the light read) on the reader's next look (`retryDiscussWho`).
 *  R6 An inline turn card names the user its own POST carried
 *     (`DiscussTurnView.sentUser`, set when the send starts), by the name the
 *     view knows, never repainted; when the POST carried none (the engine's
 *     default user) or no read has named that id yet, the line is reserved
 *     at its full height and gets a name once: the posted id's, else the
 *     user its `turn` frame names (`DiscussTurnView.userId`). Never «Runs
 *     as» (a read landing while the POST is in flight may name a default
 *     that moved since the engine took the turn: fix round 3), never a later
 *     pick's user. A turn the route refused says «not sent»; one that ended
 *     or left the discussion before naming its user, the nameless line.
 */
const botOf = (d: DiscussionView): string | null => d.bot ?? lsGet(botKey(d.wiki));
const keptFor = (bot: string | null): string | null => (bot ? lsGet(userKey(bot)) : null);
/** R1/R2: K := userId, only while K is null. */
function adoptUser(bot: string | null, userId: string): void {
  if (bot && !lsGet(userKey(bot))) lsSet(userKey(bot), userId);
}
/** U as a posted id: only when the server said the engine takes it (`userListed`, from `userPostable`). */
const listedUserOf = (d: DiscussionView): string | null => (d.userListed && d.userId ? d.userId : null);
const holdsThread = (d: DiscussionView): boolean => !!(d.discussionId && d.userId);
/** R2: the user a send sends: U when listed; else none with T (the engine's
 *  default user, who is U), K without. */
const sendUserOf = (d: DiscussionView): string | null => listedUserOf(d) ?? (holdsThread(d) ? null : keptFor(botOf(d)));
/** R1: the user a read sends, by R2's rule. */
const readUserOf = sendUserOf;

/** The bot a wiki's discussions are on, as a read last named it. */
export function discussBotFor(wiki: string): string | null {
  return lsGet(botKey(wiki));
}
/** K for a wiki's bot: a Trace card's read or send with no thread (R1, R2). */
export function discussUserFor(wiki: string): string | null {
  return keptFor(lsGet(botKey(wiki)));
}
/** A Trace card's read or turn returned `userId` (R1, R2); `bot` as the read named it. */
export function adoptDiscussUser(wiki: string, bot: string | null, userId: string): void {
  if (bot) lsSet(botKey(wiki), bot);
  adoptUser(bot ?? lsGet(botKey(wiki)), userId);
}
/** The Trace cards, for R3: whether one of the bot's is live, and their reset. */
export interface DiscussUserViews {
  live(bot: string): boolean;
  reset(bot: string): void;
}
const otherViews: DiscussUserViews[] = [];
export function registerDiscussUserViews(v: DiscussUserViews): void {
  otherViews.push(v);
}
/** Any view of `bot` in this tab with a turn running (R3). */
function botLive(bot: string | null): boolean {
  if (!bot) return false;
  for (const d of discussions.values()) if (botOf(d) === bot && discussionLive(d)) return true;
  return otherViews.some((v) => v.live(bot));
}
/** Drop a view's user, thread and turns (R3, R4); its next read is as K. */
function resetView(d: DiscussionView): void {
  readGen.set(d, (readGen.get(d) ?? 0) + 1);
  // The light read too: the next page render reads «Runs as» again.
  Object.assign(d, { turns: [], discussionId: null, lightThreadId: null, oneShot: null, userId: null, userListed: false, userName: null, userPick: null, load: undefined, whoKnown: false, whoLoading: false, whoRefusal: null });
}
/** The route named the wiki's bot (a thread read or a refusal): kept for the
 *  wiki, so a later session sends the user kept for that bot. */
function learnBot(d: DiscussionView, bot: string): void {
  d.bot = bot;
  lsSet(botKey(d.wiki), bot);
}
/** A `no-user`/`unknown-user` refusal for `refused` (the id sent, if any):
 *  R5, then the picker with the users the route named. */
function noteUserRefusal(d: DiscussionView, data: Record<string, unknown> | null, refused: string | null): void {
  const reason = data?.reason;
  if (reason !== "no-user" && reason !== "unknown-user") return;
  if (typeof data?.bot === "string") learnBot(d, data.bot);
  // R5: K is cleared only when it is the user refused.
  const bot = botOf(d);
  if (reason === "unknown-user" && refused && keptFor(bot) === refused) lsSet(userKey(bot!), null);
  const users = Array.isArray(data?.users)
    ? (data.users as { id?: unknown; name?: unknown }[]).filter((u) => typeof u?.id === "string").map((u) => ({ id: u.id as string, name: typeof u.name === "string" ? u.name : (u.id as string) }))
    : [];
  d.userPick = {
    users,
    message: users.length
      ? "Pick the user this page's discussion belongs to (it is kept in this browser)."
      : `No chat user is set up for this wiki's bot${d.bot ? ` (${d.bot})` : ""}: add one in /chat, then reload the page.`,
  };
}
/** Read the thread once per page per session (a turn starts, the page card
 *  opens, the Explained tab shows); `follow` is R4. */
function maybeLoad(follow: boolean): void {
  const d = ensureHere();
  if (!d) return;
  const kept = follow && d.userId && !discussionLive(d) ? keptFor(botOf(d)) : null;
  if (kept && kept !== d.userId) resetView(d);
  if (!d.load) void loadThread(d);
}
async function getThread(d: DiscussionView, user: string | null, light = false): Promise<{ ok: boolean; status: number; body: Record<string, unknown> | null }> {
  const q = new URLSearchParams({ relPath: d.relPath });
  if (d.wiki) q.set("wiki", d.wiki);
  if (user) q.set("userId", user);
  if (light) q.set("who", "1");
  try {
    const res = await fetch(`${THREAD_PATH}?${q.toString()}`, { headers: { Accept: "application/json" } });
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { ok: res.ok, status: res.status, body };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

/**
 * A thread read as R1, with both re-reads (the full read and the light read
 * share it, so their rules cannot drift apart): an unknown kept user clears K
 * and reads again as the default (R5), and a bot other than the cached one
 * reads again with that bot's kept user. Neither re-read runs for a view that
 * holds a thread (`holds`): it reads as its thread's user, and a re-read as
 * someone else would pair that thread with another user. Null once stale.
 */
async function readThreadR1(d: DiscussionView, light: boolean, stale: () => boolean): Promise<{ r: { ok: boolean; status: number; body: Record<string, unknown> | null }; asUser: string | null } | null> {
  const cachedBot = botOf(d);
  const holds = holdsThread(d);
  let asUser = readUserOf(d); // R1
  let r = await getThread(d, asUser, light);
  if (stale()) return null;
  if (asUser && !holds && r.status === 422 && r.body?.reason === "unknown-user") {
    // K is no longer listed (R5: it is the user refused): read as the default.
    if (keptFor(cachedBot) === asUser) lsSet(userKey(cachedBot!), null);
    asUser = null;
    r = await getThread(d, null, light);
    if (stale()) return null;
  }
  // The wiki answers on another bot than last time: that bot's kept user, if any.
  const bot = r.ok && typeof r.body?.bot === "string" ? r.body.bot : null;
  if (bot) learnBot(d, bot);
  if (bot && bot !== cachedBot && !holds) {
    const forBot = lsGet(userKey(bot));
    if (forBot && forBot !== r.body?.userId) {
      const again = await getThread(d, forBot, light);
      if (stale()) return null;
      if (again.ok) {
        r = again;
        asUser = forBot;
      } else if (again.body?.reason === "unknown-user") lsSet(userKey(bot), null);
    }
  }
  return { r, asUser };
}

/** Each discussion's newest thread read: a read applies its result only while
 *  it is still the newest, so one that started before «Start over», a delete
 *  or a user pick (each starts a new read) never lands over the reset. */
const readGen = new WeakMap<DiscussionView, number>();
async function loadThread(d: DiscussionView): Promise<void> {
  if (d.load === "loading") return;
  d.load = "loading";
  const gen = (readGen.get(d) ?? 0) + 1;
  readGen.set(d, gen);
  const stale = () => readGen.get(d) !== gen;
  const read = await readThreadR1(d, false, stale);
  if (!read) return;
  const { r, asUser } = read;
  if (r.ok && r.body) {
    const b = r.body;
    d.bot = typeof b.bot === "string" ? b.bot : (d.bot ?? null);
    d.userPick = null;
    applyThreadWho(d, b);
    d.loadError = null;
    d.whoKnown = true;
    d.whoRefusal = null;
    whoRetry.delete(d);
    const thread = b.thread as { id?: unknown } | null;
    const threadId = thread && typeof thread.id === "string" ? thread.id : null;
    if (typeof b.userId === "string") {
      d.userId = b.userId; // R1
      d.userListed = b.userPostable === true;
      if (d.userListed) adoptUser(botOf(d), b.userId);
    }
    // It outranks the light read's snapshot (closed elsewhere, ended since).
    mergeThreadTurns(d, threadId, turnsFromThread(Array.isArray(b.messages) ? (b.messages as StoredThreadMessage[]) : []), "full");
    // The closed threads the read also sends are /chat's (Discuss v3 P4);
    // the one-shot turns are the Explained tab's «Before threads» (P6).
    d.oneShot = Array.isArray(b.oneShot) ? (b.oneShot as StoredDiscussTurn[]) : [];
    d.load = "done";
    previewReadBack(d);
  } else {
    d.load = "failed";
    if (!d.whoKnown) {
      d.whoRefusal = whoRefusalText(r);
      // Nothing has named the user: read it again on the reader's next look,
      // as a failed light read is (a refused card head must not stick).
      if (whoRetryable(r)) whoRetry.add(d);
    }
    noteUserRefusal(d, r.body, asUser);
    if (!d.userPick) {
      d.loadError =
        r.status === 0
          ? "The page's discussion could not be read: the server did not answer."
          : `The page's discussion could not be read${typeof r.body?.error === "string" ? `: ${r.body.error}` : ""} (${r.status}).`;
    }
  }
  schedulePaint();
}
/** A read-back current turn with an edit not yet applied: its card, as a
 *  streamed turn gets. Only when a card shows it (since P6 a full read also
 *  runs for the Explained tab, which shows no edit). */
function previewReadBack(d: DiscussionView): void {
  const cur = currentTurn(d);
  if (cur && cur.state === "done" && cur.proposedEdit && !cur.edit && cur.turnId && inlineCardFor(cur.key)) void previewEdit(cur);
}
/** A card of turns `keys` is shown unfolded (Discuss v3 P5: opened again
 *  after a reload, from a mark or a row): the current turn's edit is
 *  previewed when the card holds it. */
export function previewDiscussCard(keys: string[]): void {
  const d = here();
  const cur = d ? currentTurn(d) : null;
  if (d && cur && keys.includes(cur.key) && cur.state === "done" && cur.proposedEdit && !cur.edit && cur.turnId) void previewEdit(cur);
}
/** A read's refusal in the «Runs as» user's place. */
function whoRefusalText(r: { status: number; body: Record<string, unknown> | null }): string {
  if (typeof r.body?.error === "string" && r.body.error) return r.body.error;
  return r.status === 0 ? "the server did not answer" : `the user could not be read (${r.status})`;
}

/**
 * The light read (Discuss v3 P1, `?who=1`): the user fields, once per page per
 * session, when a page renders on a wiki with the agent on; skipped once a
 * full read ran or runs. Since P5 it also reads the live thread's turns and
 * id as display data ({@link mergeThreadTurns}): never the id a send posts
 * (fix round 2), and it previews no edit. It reads as R1 does ({@link readThreadR1},
 * the re-reads and their `holds` guard included). Its answer sets U, the
 * names and `userListed` (the server's `userPostable`, as on the full read),
 * and never K: only a full read or a turn adopts K, so a browser that only read
 * pages keeps no user when the bot's default user moves. It may learn the
 * wiki's bot, which is the server's fact, not a choice. Any newer read (a
 * full read, a pick) makes it stale; a reset view reads it again. Any other
 * refusal is the «Runs as» line's text.
 */
async function loadWho(d: DiscussionView): Promise<void> {
  if (d.whoKnown || d.whoLoading || d.load === "loading" || d.load === "done") return;
  d.whoLoading = true;
  whoRetry.delete(d);
  // Not incremented: any read that starts after this one (a full read, a pick's) makes it stale.
  const gen = readGen.get(d);
  const stale = () => readGen.get(d) !== gen;
  try {
    const read = await readThreadR1(d, true, stale);
    if (!read) return;
    const { r, asUser } = read;
    if (r.ok && r.body && typeof r.body.userId === "string") {
      applyThreadWho(d, r.body);
      d.userId = r.body.userId; // R1, but K is never adopted here (a page render alone keeps no user)
      d.userListed = r.body.userPostable === true;
      d.whoKnown = true;
      d.whoRefusal = null;
      // A refusal's picker from an earlier light read is answered now.
      d.userPick = null;
      // Discuss v3 P5: the live thread's turns (the Explained tab, the ✨
      // marks, a card reopened after a reload), display data until a full
      // read or a turn names the thread a send posts to. No edit preview
      // here: a page render alone posts nothing (a card shown previews it).
      const thread = r.body.thread as { id?: unknown } | null;
      const threadId = thread && typeof thread.id === "string" ? thread.id : null;
      mergeThreadTurns(d, threadId, turnsFromThread(Array.isArray(r.body.messages) ? (r.body.messages as StoredThreadMessage[]) : []), "light");
    } else {
      d.whoRefusal = whoRefusalText(r);
      // The full read's refusal path: the bot learned, R5, and the users to
      // pick from (the who box).
      noteUserRefusal(d, r.body, asUser);
      // No answer, or the server failed: read again on the reader's next look.
      if (whoRetryable(r)) whoRetry.add(d);
    }
  } finally {
    d.whoLoading = false;
  }
  schedulePaint();
}

/** Views whose user no read has named because a read (the light one, or a
 *  full one) got no answer or a server failure (status 0, a 5xx other than
 *  `no-bot`): read again when the reader next looks at who answers
 *  (Explain's tooltip, the who box), not left wrong for the session. */
const whoRetry = new WeakSet<DiscussionView>();
const whoRetryable = (r: { status: number; body: Record<string, unknown> | null }): boolean => r.status === 0 || (r.status >= 500 && r.body?.reason !== "no-bot");

/** The selection bar's look at who answers: a light read that failed for
 *  want of an answer is read again (once per look; never while one runs). */
export function retryDiscussWho(): void {
  const d = here();
  if (d && whoRetry.has(d)) void loadWho(d);
}

/** Who the next turn on the open page runs as (the «Runs as» line; an
 *  inline card's head names its own POST's id instead, R6): `sendUserOf`'s
 *  user when it names one, else the user the read resolved (the bot's
 *  default user, which the engine runs a turn as when nothing is sent);
 *  «…» while no read has answered. */
export function discussRunsAsHere(): DiscussRunsAs {
  const d = here();
  return discussRunsAs(d, d ? sendUserOf(d) : null);
}

/** A user's name on the open page as its reads know it ({@link discussUserName}):
 *  an inline card naming the user its own turn ran as. */
export function discussUserNameHere(id: string): string | null {
  return discussUserName(here(), id);
}

/** The users the who box offers for the open page, and whether a pick is
 *  open now: a `no-user`/`unknown-user` refusal's users (`userPick`), else
 *  the read's when choosable. `choosable` is null while no
 *  read has named the user: not known, so the box claims nothing. */
export function discussWhoUsersHere(): { users: { id: string; name: string }[]; choosable: boolean | null; blocked: string | null } {
  const d = here();
  const picked = d?.userPick?.users.length ? d.userPick.users : null;
  return {
    users: picked ?? (d?.userChoosable ? (d.users ?? []) : []),
    choosable: picked ? true : d?.whoKnown ? !!d.userChoosable : null,
    blocked: botLive(d ? botOf(d) : null) ? PICK_LIVE : null,
  };
}

/** Read the page's thread again (a thread closed elsewhere, a user pick). */
function reloadThread(d: DiscussionView): void {
  d.load = undefined;
  void loadThread(d);
}
/** Why a pick is refused now (R3). */
const PICK_LIVE = "A turn is still running: pick the user when it has ended.";
/** A turn's tool group header: open or close it (the reader's choice sticks). */
function toggleTools(key: string): void {
  const t = turnByKey(key);
  if (!t) return;
  t.toolsOpen = !discussToolsOpen(t);
  paint();
}
/**
 * A pick of `userId` for the open page's bot (R3), from the selection bar's
 * who box (Discuss v3 P1): refused while any view of the bot has a turn
 * running; else K := the pick, every view of the bot drops its
 * user, thread and turns, and the open page reads its thread again. Never
 * `adoptDiscussUser`, which sets K only while none is kept.
 */
export function pickDiscussUser(userId: string): { ok: true } | { refused: string } {
  const d = ensureHere();
  if (!d || !userId) return { refused: "No page is open." };
  const bot = botOf(d);
  if (botLive(bot)) return { refused: PICK_LIVE };
  if (bot) {
    lsSet(userKey(bot), userId);
    for (const v of discussions.values()) if (v !== d && botOf(v) === bot) resetView(v);
    for (const v of otherViews) v.reset(bot);
  }
  resetView(d);
  void loadThread(d);
  paint();
  return { ok: true };
}

/** Wire the edit and turn controls once, at boot: they sit in the inline
 *  cards (the edit card, the tool lines, Continue) and, for «Check again»,
 *  on an Explained row. */
export function initDiscussTab(d: DiscussTabDeps): void {
  deps = d;
  document.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    if (!t.closest) return;
    const toolsHead = t.closest<HTMLElement>("[data-discuss-tools]");
    if (toolsHead) {
      toggleTools(toolsHead.dataset.discussTools ?? "");
      return;
    }
    const cont = t.closest<HTMLElement>("[data-discuss-continue]");
    if (cont) {
      void continueInClaudeCode(cont.dataset.discussContinue ?? "", cont);
      return;
    }
    const apply = t.closest<HTMLElement>("[data-discuss-apply]");
    if (apply) {
      void applyEdit(apply.dataset.discussApply ?? "");
      return;
    }
    const reword = t.closest<HTMLElement>("[data-discuss-reword]");
    if (reword) {
      rewordEdit(reword.dataset.discussReword ?? "");
      return;
    }
    const retry = t.closest<HTMLElement>("[data-discuss-repreview]");
    if (retry) {
      retryEdit(retry.dataset.discussRepreview ?? "");
      return;
    }
    const discard = t.closest<HTMLElement>("[data-discuss-discard]");
    if (discard) discardEdit(discard.dataset.discussDiscard ?? "");
  });
}
