/**
 * The Explained tab, the pure half (Discuss v3 P5, mimir plan
 * muninn-wiki-discuss-v3): the page thread's turns grouped into cards, the
 * rows in last-turn order, their markup, the ✨ mark's and the breadcrumb
 * button's markup, the mark's insert, and what the per-page `sessionStorage`
 * entry holds. No DOM globals; the behaviour is `wiki-explained.ts`.
 */

import { escHtml as esc } from "./escape.ts";
import { appliedEditFresh, appliedEditPlace, splitTextKeepingAnchors, turnLive, type DiscussAnchor, type DiscussEditPlace, type DiscussPassage, type DiscussTurnView, type DiscussionView, type HeldPassage } from "./wiki-discuss-state.ts";
import { EXPLAIN_QUESTION, FOLLOW_QUESTION } from "./wiki-selection-menu-model.ts";

/** The group of the turns about the whole page (no passage; every turn sent
 *  from /chat too, whatever it was about: /chat is the view of the whole thread). */
export const PAGE_GROUP = "page";

export type ExplainedAction = "explain" | "follow" | "ask" | "page";

export interface ExplainedGroup {
  /** The card's first turn's id (what a follow-up names as its origin), a
   *  first turn not yet numbered by its `key:` key, or {@link PAGE_GROUP}. */
  id: string;
  /** Oldest first. */
  turns: DiscussTurnView[];
  passage: DiscussPassage | null;
  held: HeldPassage | null;
  /** Where the group's newest applied edit put its new text, as stored. */
  applied: DiscussEditPlace | null;
  /** That edit was applied in this session (see `appliedEditFresh`). */
  appliedFresh: boolean;
  action: ExplainedAction;
  /** When its newest turn ran, null when not known. */
  lastAt: number | null;
}

/** A turn the list counts: one with an id, or one still being sent or run. */
function counted(t: DiscussTurnView): boolean {
  return !!t.turnId || turnLive(t);
}

const order = (t: DiscussTurnView) => t.seq ?? Number.MAX_SAFE_INTEGER;

/**
 * The thread's turns as cards, newest last turn first. A follow-up joins its
 * origin's group; a turn with no origin and a passage is a group of its own;
 * a turn with no passage is in {@link PAGE_GROUP}. A follow-up whose origin is
 * not in the read starts a group of its own under the origin's id (its
 * passage borrowed, no held passage).
 */
export function explainedGroups(d: DiscussionView | null): ExplainedGroup[] {
  if (!d) return [];
  const groups = new Map<string, DiscussTurnView[]>();
  for (const t of [...d.turns].filter(counted).sort((a, b) => order(a) - order(b))) {
    const id = t.originTurnId ? t.originTurnId : t.passage ? (t.turnId ?? `key:${t.key}`) : PAGE_GROUP;
    const list = groups.get(id) ?? [];
    list.push(t);
    groups.set(id, list);
  }
  const out: ExplainedGroup[] = [];
  for (const [id, turns] of groups) {
    const first = turns[0]!;
    const page = id === PAGE_GROUP;
    const own = !page && (first.turnId === id || `key:${first.key}` === id);
    const newest = page ? undefined : turns.filter((t) => !!appliedEditPlace(t.edit)?.after.trim()).at(-1);
    const applied = newest ? appliedEditPlace(newest.edit) : null;
    out.push({
      id,
      turns,
      passage: page ? null : first.passage,
      held: own ? (first.held ?? null) : null,
      applied,
      appliedFresh: !!newest && appliedEditFresh(newest.edit),
      action: page ? "page" : first.question === FOLLOW_QUESTION ? "follow" : first.question === EXPLAIN_QUESTION ? "explain" : "ask",
      lastAt: turns.map((t) => t.createdAt ?? null).filter((x): x is number => typeof x === "number").at(-1) ?? null,
    });
  }
  // Newest last turn first: a turn still being sent (no seq) is the newest.
  const last = (g: ExplainedGroup) => order(g.turns[g.turns.length - 1]!);
  return out.sort((a, b) => last(b) - last(a));
}

/** The passage's first words, for a row and the breadcrumb button. */
export function firstWords(s: string, n = 6): string {
  const words = s.replace(/\s+/g, " ").trim().split(" ");
  return words.length <= n ? words.join(" ") : `${words.slice(0, n).join(" ")} …`;
}

const ACTION_WORDS: Record<ExplainedAction, string> = { explain: "Explain", follow: "Add to follow-up", ask: "Ask", page: "About the whole page" };

function when(ms: number | null, now: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return new Date(now).toDateString() === d.toDateString() ? time : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
}

/** One page of «On other pages» (D7): its title and the link that opens it at its current card. */
export interface OtherPageLink {
  title: string;
  href: string;
}

/** «On other pages» from /chat's thread list for the thread's user and bot:
 *  this wiki's open page threads other than `relPath` (a Trace thread has a
 *  key and no path; a closed one is the page's «Earlier»), one link per page,
 *  each opening that page at its current card. */
export function otherPageLinks(
  threads: readonly { kind?: unknown; wiki?: unknown; relPath?: unknown; closedAt?: unknown }[],
  wiki: string,
  relPath: string | null,
  titleFor: (relPath: string) => string | null,
): OtherPageLink[] {
  const seen = new Set<string>();
  const out: OtherPageLink[] = [];
  for (const t of threads) {
    const rel = typeof t.relPath === "string" ? t.relPath : "";
    if (t.kind !== "wiki" || t.wiki !== wiki || !rel || rel === relPath || t.closedAt != null || seen.has(rel)) continue;
    seen.add(rel);
    out.push({ title: titleFor(rel) ?? rel, href: `/wiki?${new URLSearchParams({ wiki, relPath: rel, turn: "current" }).toString()}` });
  }
  return out;
}

/** «current» (P5 fix round 1 batch 3, D5: «the newest [passage] marked
 *  current»): the newest group with a passage. The whole-page group (the
 *  page card since P6) is never «current», even when its turn is the newest;
 *  the row marker, the breadcrumb button, `&turn=current` and «On other
 *  pages» all name this group. */
export function currentGroup(groups: ExplainedGroup[]): ExplainedGroup | null {
  return groups.find((g) => g.id !== PAGE_GROUP && !!g.passage) ?? null;
}

/** Where the view's turns stand for the tab: loading while a read runs and
 *  the view holds no read turn; known once the light read named
 *  the user or the full read is done; unread when the light read was refused
 *  or failed with no full read running, or the full read failed; else loading. */
export type ExplainedRead = { state: "loading" } | { state: "known" } | { state: "unread"; text: string };

export function explainedRead(d: DiscussionView | null): ExplainedRead {
  if (!d) return { state: "loading" };
  // A read in flight while the view holds no read turn (a page's thread
  // closed elsewhere drops them and reads again, fix round 2 batch 2) says
  // loading, whatever an earlier read named: that read ends done or failed.
  if (d.load === "loading" && !d.turns.some((t) => !!t.turnId)) return { state: "loading" };
  if (d.whoKnown || d.load === "done") return { state: "known" };
  if (d.load === "failed") return { state: "unread", text: d.loadError || unreadText(d.whoRefusal ?? null) };
  if (d.whoRefusal && d.load !== "loading") return { state: "unread", text: unreadText(d.whoRefusal) };
  return { state: "loading" };
}

function unreadText(reason: string | null): string {
  const r = reason?.trim().replace(/\.$/, "");
  return r ? `The page's discussion could not be read: ${r}.` : "The page's discussion could not be read.";
}

/** The tab's line while the turns are not known yet. */
export const EXPLAINED_LOADING = "Reading the page's discussion…";

/** An Apply's outcome no card could show (Discuss v3 P6, ruling 1), on its
 *  group's row: applied, refused with its reason, still settling, or a lost
 *  answer to settle with «Check again» (`key`: its turn). */
export interface RowOutcome {
  kind: "applied" | "refused" | "busy" | "check";
  text: string;
  key: string;
}

/** A turn's Apply outcome as a row line, or null when its edit has none to
 *  report (offered, loading, discarded, or no edit). */
export function rowOutcomeOf(t: DiscussTurnView): RowOutcome | null {
  const e = t.edit;
  if (!e) return null;
  if (e.state === "applied") return { kind: "applied", text: e.message || "Applied to the page.", key: t.key };
  if (e.state === "applying") return { kind: "busy", text: e.message || "Applying the edit…", key: t.key };
  if (e.state === "refused" || e.state === "failed") {
    if (e.retry === "lost") return { kind: "check", text: e.message || "Apply's answer was lost.", key: t.key };
    return { kind: "refused", text: e.message || "The edit was not applied.", key: t.key };
  }
  return null;
}

export interface ExplainedListOpts {
  /** Groups with a place on the page now (the rest are D10 rows). */
  placed: ReadonlySet<string>;
  /** The whole thread in /chat, null until it is known. */
  chatHref: string | null;
  /** «On other pages»: null while not read (or not readable here). */
  others: OtherPageLink[] | null;
  now: number;
  /** Where the turns stand; the empty text shows only when they are known (default). */
  read?: ExplainedRead;
  /** Apply outcomes routed to a row (P6), by group id. */
  outcomes?: ReadonlyMap<string, RowOutcome>;
}

/** The line a D10 row shows (D10: a guessed place would put an answer under text it was not about). */
export const EXPLAINED_UNPLACED = "Not found on the page as it is now, so it has no place here.";

/**
 * The tab's body: a row per card, {@link currentGroup}'s marked «current»
 * (the whole-page row, the page card's, never); a row whose passage has no
 * place says so and opens the thread in /chat instead; a row an Apply's
 * outcome was routed to says it on one line (P6); then «The whole discussion
 * in chat ↗» and «On other pages». «Before threads» is appended by the caller.
 */
export function explainedListHtml(groups: ExplainedGroup[], o: ExplainedListOpts): string {
  const cur = currentGroup(groups)?.id ?? null;
  const rows = groups.map((g) => {
    const isCur = g.id === cur;
    const n = g.turns.length;
    const words = g.passage ? `“${esc(firstWords(g.passage.selection))}”` : "The whole page";
    const meta = [ACTION_WORDS[g.action], `${n} turn${n === 1 ? "" : "s"}`, when(g.lastAt, o.now)].filter(Boolean).join(" · ");
    const unplaced = g.id !== PAGE_GROUP && !o.placed.has(g.id);
    const attrs = `data-explained-group="${esc(g.id)}"${isCur ? " data-current" : ""}${unplaced ? " data-unplaced" : ""}`;
    const title = g.id === PAGE_GROUP ? "Open the page card under the title" : unplaced ? "" : "Show this passage and open its card";
    const out = o.outcomes?.get(g.id);
    return (
      `<div class="wiki-explained-row" ${attrs}>` +
      `<button type="button" class="wiki-explained-open" data-explained-open="${esc(g.id)}"${title ? ` title="${title}"` : ""}${unplaced ? " disabled" : ""}>` +
      `<span class="wiki-explained-words">${words}</span>${isCur ? `<span class="wiki-explained-current">current</span>` : ""}` +
      `<span class="wiki-explained-meta">${esc(meta)}</span></button>` +
      (unplaced
        ? `<div class="wiki-explained-gone">${esc(EXPLAINED_UNPLACED)}${o.chatHref ? ` <a href="${esc(o.chatHref)}" target="_blank" rel="noopener">Open its turns in chat ↗</a>` : ""}</div>`
        : "") +
      (out
        ? `<div class="wiki-explained-outcome" data-outcome="${out.kind}" role="status"><span>${esc(out.text)}</span>` +
          (out.kind === "check" ? `<button type="button" class="wiki-sel-card-btn" data-discuss-repreview="${esc(out.key)}">Check again</button>` : "") +
          `</div>`
        : "") +
      `</div>`
    );
  });
  const read = o.read ?? { state: "known" };
  const list = rows.length
    ? `<div class="wiki-explained-list">${rows.join("")}</div>`
    : read.state === "loading"
      ? `<div class="wiki-discuss-hint" data-explained-loading>${EXPLAINED_LOADING}</div>`
      : read.state === "unread"
        ? `<div class="wiki-discuss-hint">${esc(read.text)}</div>`
        : `<div class="wiki-discuss-hint">Nothing is explained on this page yet. Select a passage and choose «✨ Explain with context».</div>`;
  const chat = o.chatHref ? `<a class="wiki-explained-chat" href="${esc(o.chatHref)}" target="_blank" rel="noopener">The whole discussion in chat ↗</a>` : "";
  const others = o.others?.length
    ? `<div class="wiki-explained-others"><div class="wiki-explained-others-head">On other pages</div>` +
      o.others.map((p) => `<a class="wiki-explained-other" href="${esc(p.href)}">${esc(p.title)}</a>`).join("") +
      `</div>`
    : "";
  return list + (chat || others ? `<div class="wiki-explained-foot">${chat}${others}</div>` : "");
}

/** The ✨ mark after an explained passage (`data-reader-only`, as a card is:
 *  the passage walk never reads it as page text). It holds no text node: its
 *  «✨N» is CSS `content` from `data-turns`, so a selection or a copy over it
 *  (a triple-click on its paragraph) and any `textContent` stay the page's. */
export function explainedMarkHtml(groupId: string, turns: number): string {
  const label = `Explained: ${turns} turn${turns === 1 ? "" : "s"}. Open its card`;
  return `<button type="button" class="wiki-explained-mark" data-reader-only data-explained-mark="${esc(groupId)}" data-turns="${turns}" aria-label="${label}" title="${label}"></button>`;
}

/** The breadcrumb button: the current card's first words and how many passages are explained. */
export function explainedCrumbHtml(id: string, words: string, passages: number): string {
  return `<button type="button" class="wiki-explained-crumb" id="${id}" title="Go to the current explained passage">${esc(explainedCrumbText(words, passages))}</button>`;
}

/** The crumb button's text, as the browser reads it back: what a repaint
 *  compares (its markup reads back with other escaping, fix round 1 batch 4). */
export function explainedCrumbText(words: string, passages: number): string {
  return `✨ «${firstWords(words, 4)}» · ${passages} explained`;
}

/**
 * Put a ✨ mark right after `range`, out of a link (a press on it opens no
 * page). In the middle of a text node the node is split with every kept chip
 * selection in `anchors` moved along, so none goes stale (fix round 1 batch
 * 4); at a node's edge nothing is split.
 */
export function insertExplainedMark(a: Element, range: Range, el: Element, anchors: Iterable<DiscussAnchor>): void {
  const end = range.endContainer;
  const link = (end.nodeType === 1 ? (end as Element) : end.parentElement)?.closest("a");
  if (link && a.contains(link)) {
    link.after(el);
    return;
  }
  if (end.nodeType !== 3) {
    const at = range.cloneRange();
    at.collapse(false);
    at.insertNode(el);
    return;
  }
  const text = end as Text;
  const o = range.endOffset;
  if (o >= text.data.length) text.after(el);
  else if (o === 0) text.before(el);
  else splitTextKeepingAnchors(text, o, anchors).before(el);
}

/** The per-page `sessionStorage` entry: the open card's first turn and its collapsed flag. */
export interface OpenCardMemo {
  turn: string;
  collapsed: boolean;
}

export function readOpenCardMemo(raw: string | null): OpenCardMemo | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { turn?: unknown; collapsed?: unknown };
    return typeof v.turn === "string" && v.turn ? { turn: v.turn, collapsed: v.collapsed === true } : null;
  } catch {
    return null;
  }
}

/** The group a link's `&turn=` names: `current` is {@link currentGroup}, an
 *  id any turn of a group (P4's chip links a turn, which may be a follow-up). */
export function groupForLink(groups: ExplainedGroup[], turn: string): ExplainedGroup | null {
  if (turn === "current") return currentGroup(groups);
  return groups.find((g) => g.id === turn || g.turns.some((t) => t.turnId === turn)) ?? null;
}

// ── One reopen policy (P5 fix round 1 batch 2) ──

/** What asks to open a card again without the reader asking for that card:
 *  a link in (`&turn=`), the `sessionStorage` memo, an Apply's end. */
export type ReopenSource = "link" | "memo" | "apply";

/** What the page shows when a reopen asks, as `wiki-explained.ts` reads it:
 *  no card; the asking group's own card, where the reader sees it, hidden
 *  with its text by a lens (which a render's reveal undoes), or hidden by
 *  graph mode (which nothing undoes); another passage's thread card, idle,
 *  with a typed follow-up or running a turn (a classic Explain card still
 *  streaming counts as running); a card that is no thread card and is done
 *  (a finished classic Explain answer, a Trace card, an error). */
export type OpenNow = "none" | "same-shown" | "same-hidden" | "same-graph" | "other-idle" | "other-draft" | "other-streaming" | "other-classic";

/** The page render a reopen runs in: the document's first render after a
 *  browser reload, its first render after any other load, or a render after
 *  a navigation inside the reader. */
export type LoadKind = "reload" | "load" | "in-app";

export interface ReopenAsk {
  source: ReopenSource;
  open: OpenNow;
  load: LoadKind;
  /** A card was placed since the page loaded (a link counts only before one). */
  openedSinceLoad: boolean;
  /** An Apply's end only: the Apply wrote, so the page renders again. */
  render?: boolean;
  /** An Apply's end only: where the asking group's passage stands when a card
   *  would be placed there (shown when not given): hidden by a lens, which a
   *  render's reveal undoes, or by graph mode, which nothing undoes. */
  passage?: "shown" | "lens" | "graph";
}

export interface ReopenDecision {
  /** A card is placed. */
  place: boolean;
  /** Where what asked shows: the placed card, the card already open (an
   *  Apply's own card), its group's row in the Explained tab (an Apply's
   *  outcome with no card the reader would see it on; the Discuss tab until
   *  P6), or nowhere (a link or memo the reader's card overrides). */
  outcome: "card" | "open-card" | "row" | "none";
}

/**
 * The one rule for a card opened again (D11: one card at a time). A link and
 * the memo never replace a card the reader has open: a link counts only on
 * the page load's first render with no card placed since, the memo only on
 * the first render after a browser reload. An Apply's end (P5 slice: "an
 * Apply whose card was closed or replaced while it ran opens that card at the
 * outcome") opens its card again over no card or an idle one, as any open
 * does under D11, but never over a typed follow-up or a running turn: then
 * the outcome goes to its group's row in the Explained tab (P6). Its own card
 * hidden by a lens keeps the outcome when the page renders (the render's
 * reveal shows it) and sends it to the row when nothing renders; hidden by
 * graph mode, always the row.
 * A card it would place under passage text hidden the same ways follows the
 * same two rules (`passage`).
 */
export function reopenDecision(a: ReopenAsk): ReopenDecision {
  if (a.source === "apply") {
    switch (a.open) {
      case "none":
      case "other-idle":
      case "other-classic":
        // A card placed under hidden text shows nothing (fix round 2 batch 2):
        // the same outcomes as its own card hidden there.
        if (a.passage === "graph" || (a.passage === "lens" && !a.render)) return { place: false, outcome: "row" };
        return { place: true, outcome: "card" };
      case "same-shown":
        return { place: false, outcome: "open-card" };
      case "same-hidden":
        return a.render ? { place: false, outcome: "open-card" } : { place: false, outcome: "row" };
      default:
        return { place: false, outcome: "row" };
    }
  }
  if (a.open !== "none") return { place: false, outcome: "none" };
  if (a.source === "link") return a.load !== "in-app" && !a.openedSinceLoad ? { place: true, outcome: "card" } : { place: false, outcome: "none" };
  return a.load === "reload" ? { place: true, outcome: "card" } : { place: false, outcome: "none" };
}
