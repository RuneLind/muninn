/**
 * Discuss's tab, the pure half (mimir plan muninn-wiki-discuss, P3): the turn
 * state the tab renders from, how one stream frame moves it, the words for
 * each refusal the route answers, the tab's HTML and where a passage sits in
 * the rendered article. No DOM globals: the article helper takes its nodes'
 * own document, so a test drives it in a happy-dom `Window` of its own.
 *
 * The state lives here, outside the tab's HTML, because the pane re-renders:
 * a turn keeps streaming into its record while the reader is on another page
 * or tab, and the tab paints whatever the record holds when it is shown.
 */

import { escHtml as esc } from "./escape.ts";
import { breakablePaths, renderStreamingBody } from "./wiki-ask-render.ts";
import { EARLIER_EDIT_NOTE, HANDOFF_CONTEXT_MAX, HANDOFF_SELECTION_MAX, STORED_EDIT_MARKER } from "../../../wiki/discuss-bounds.ts";
import { replaceProposedEdit } from "../../../wiki/discuss-edit-block.ts";
import { DISCUSS_TEXT_HIDDEN, DISCUSS_TEXT_SKIP, discussReading } from "./wiki-discuss-text.ts";
import { PEEK_CLASS } from "./wiki-ref-dom.ts";
import { discussToolLine } from "../../../wiki/discuss-tool-line.ts";

/** How a turn stands in the tab. `sending` until the route's `turn` event;
 *  `refused` when the route answered a JSON refusal (no row was stored);
 *  `dropped` when the stream closed before the turn ended (the server still
 *  runs it to its end and stores it). */
export type DiscussTurnState = "sending" | "running" | "done" | "error" | "timeout" | "abandoned" | "refused" | "dropped";

export interface DiscussToolCallView {
  name: string;
  input: string;
  /** The server's line from the full input; absent on a call stored before it shipped one. */
  label?: string;
  detail?: string;
}

/** A tool call from a frame or a stored row: the server's line kept when it has one. */
function toolCallView(c: { name?: unknown; input?: unknown; label?: unknown; detail?: unknown } | null | undefined): DiscussToolCallView {
  const v: DiscussToolCallView = { name: String(c?.name ?? ""), input: typeof c?.input === "string" ? c.input : "" };
  if (typeof c?.label === "string") {
    v.label = c.label;
    v.detail = typeof c.detail === "string" ? c.detail : "";
  }
  return v;
}

/** The passage a turn asks about, as P1's panel read it. */
export interface DiscussPassage {
  selection: string;
  before: string;
  after: string;
  atStart: boolean;
  atEnd: boolean;
  heading: string;
  edge?: "added" | "reordered";
}

export interface DiscussTurnView {
  /** The tab's own key for the turn, set before the route answers. */
  key: string;
  turnId: string | null;
  seq: number | null;
  passage: DiscussPassage | null;
  question: string;
  /** The streamed text so far, replaced by the final answer on `done`. */
  text: string;
  state: DiscussTurnState;
  /** The route's phase (`snapshots`, `mentions`, `card`, `model`, `writing`) while it runs. */
  phase: string | null;
  /** The tool calls so far, as the route sends them (`input` cut at 200 chars). */
  tools: DiscussToolCallView[];
  /** The tool group's open state as the reader set it; null follows the turn
   *  (open while the turn runs with no answer text yet, closed after). */
  toolsOpen: boolean | null;
  /** The model the turn ran on (planned on `turn`, the reported one on `done`),
   *  its connector and its duration; null when not known. */
  model: string | null;
  connector: string | null;
  durationMs: number | null;
  /** A refusal's or failure's words. */
  message: string | null;
  /** The answer carries a proposed edit (P4 previews and applies it). */
  proposedEdit: boolean;
  /** The proposed edit's preview and Apply (P4), once the tab asked for them. */
  edit: DiscussEditView | null;
  /** The proposed edit's new text, from the `done` frame or the stored row:
   *  what an overtaken edit shows in its card when no preview was fetched. */
  proposedNew?: string | null;
  /** «Continue in Claude Code»: where its request stands. */
  handover: { state: "busy" | "done" | "failed"; note: string; prompt?: string } | null;
  /** The chip found no such passage in the page as it is now. */
  passageGone: boolean;
  /** The send's request had no answer after {@link DISCUSS_WAITING_MS}. */
  waiting?: boolean;
  /** The user the route ran the turn as (its `turn` frame): an inline card's
   *  head when the POST carried no id. */
  userId?: string | null;
  /** The id the turn's POST carried, null when it carried none (the engine's
   *  default user runs it), undefined for a turn read back from the thread:
   *  an inline card's head names it (R6). */
  sentUser?: string | null;
  /** Discuss v3 P2: a card's follow-up names its card's first turn (D9);
   *  null on a first turn, undefined before the turn says. */
  originTurnId?: string | null;
  /** A card's first turn: its passage as held in DOM order (D12), from the
   *  send or the thread read; what re-places the card. */
  held?: HeldPassage | null;
  /** Where the reader typed it (`card`, `tab`, `chat`, `trace`), as sent or read back. */
  sentFrom?: string | null;
  /** A card's send was refused because the page's discussion was started over
   *  elsewhere (409 `closed`): the card closes and says so. */
  closedElsewhere?: boolean;
  /** When the turn ran (the ledger row's, or when this tab sent it): the
   *  Explained tab's «when the last one ran» (Discuss v3 P5). */
  createdAt?: number | null;
  /** Read back by the light read (Discuss v3 P5) and not yet confirmed by a
   *  full read of its thread ({@link settleLightTurns}), whatever the reader
   *  did with it here. */
  fromLight?: boolean;
}

/** How long a Discuss send may wait for response headers before the turn says so. */
export const DISCUSS_WAITING_MS = 5000;
/** The line a turn shows then: a browser holds a request back when its
 *  connections to the host are all taken (6 over HTTP/1.1, and every muninn
 *  tab with a live stream holds one). The pane, its inline card and the Trace card say the same. */
export const DISCUSS_WAITING_TEXT = "Still waiting for the server to take this turn. If several muninn tabs are open, the browser may be holding it back: closing one sends it.";
export const DISCUSS_WAITING_HTML = `<div class="wiki-discuss-hint" data-discuss-waiting role="status">${DISCUSS_WAITING_TEXT}</div>`;

/** Run `onSlow` once `ms` pass unless the returned stop runs first. */
export function whenSlow(onSlow: () => void, ms = DISCUSS_WAITING_MS): () => void {
  const t = setTimeout(onSlow, ms);
  return () => clearTimeout(t);
}

/** What `POST /api/wiki/discuss/apply` previewed: the diff and what Apply must send back. */
export interface DiscussEditPreview {
  before: string;
  after: string;
  beforeCtx: string;
  afterCtx: string;
  fromLine: number;
  toLine: number;
  note: string | null;
  findings: { check: string; message: string; line?: number }[];
  pageChangedSinceTurn: boolean;
  logEntry: string;
  baseHash: string;
  previewHash: string;
  /** The old text as the reader shows it, to find and mark its block. */
  markText: string;
}

/** Where the proposed edit stands in the tab. `refused`: the preview or
 *  Apply answered why it cannot apply; `failed`: the request itself failed. */
export type DiscussEditState = "loading" | "ready" | "refused" | "applying" | "applied" | "discarded" | "failed";

export interface DiscussEditView {
  state: DiscussEditState;
  preview: DiscussEditPreview | null;
  message: string | null;
  /** The card's way on when it holds no Apply: `preview` previews the same
   *  turn again (fresh hashes); `lost` asks again whether a lost Apply wrote. */
  retry?: "preview" | "lost" | null;
  /** Where an applied edit's new text stands, as the Apply stored it (Discuss
   *  v3 P3): what an applied turn read back from the thread has in place of
   *  its preview. Absent on an edit applied before P3. */
  placed?: DiscussEditPlace | null;
}

/** An applied edit's new text and the page text around it. */
export interface DiscussEditPlace {
  after: string;
  beforeCtx: string;
  afterCtx: string;
}

/** Whether an applied edit's place is this session's own Apply: its preview,
 *  no place read back from the thread. */
export function appliedEditFresh(e: DiscussEditView | null | undefined): boolean {
  return e?.state === "applied" && !e.placed && !!e.preview;
}

/** Where an applied edit's new text stands: the stored place, else the
 *  preview the Apply sent (held only in the session that applied it). */
export function appliedEditPlace(e: DiscussEditView | null | undefined): DiscussEditPlace | null {
  if (e?.state !== "applied") return null;
  if (e.placed) return e.placed;
  return e.preview ? { after: e.preview.after, beforeCtx: e.preview.beforeCtx, afterCtx: e.preview.afterCtx } : null;
}

/** The first edit's new text in a stored or streamed `proposed_edit`, or null. */
function proposedNewOf(proposed: unknown): string | null {
  const first = proposed && typeof proposed === "object" ? (proposed as { edits?: unknown }).edits : null;
  const e = Array.isArray(first) ? (first[0] as { new?: unknown } | undefined) : undefined;
  return typeof e?.new === "string" ? e.new : null;
}

/** The place a claim stored beside `appliedAt` (P3), or null when it has none. */
function storedPlaceOf(proposed: unknown): DiscussEditPlace | null {
  if (!proposed || typeof proposed !== "object") return null;
  const p = proposed as { after?: unknown; beforeCtx?: unknown; afterCtx?: unknown };
  return typeof p.after === "string" && typeof p.beforeCtx === "string" && typeof p.afterCtx === "string" ? { after: p.after, beforeCtx: p.beforeCtx, afterCtx: p.afterCtx } : null;
}

/** A refusal that may pass on its own: no answer, a server error the route
 *  did not mark `final`, another writer (`locked`), uncommitted changes
 *  (`dirty`) or a Gardener card (`held`). */
function transientEditRefusal(status: number, body: Record<string, unknown> | null): boolean {
  if (body?.final === true) return false;
  return status === 0 || status >= 500 || body?.locked === true || body?.dirty === true || body?.held === true;
}

/** An answer that is not the route's: no answer, a 2xx without its body, or a
 *  5xx without the route's JSON `error` (a proxy's 502/504 page). The request
 *  may have reached the route and written, so it is a lost answer, not a refusal. */
export function applyAnswerLost(r: { ok: boolean; status: number; body: Record<string, unknown> | null }): boolean {
  return r.status === 0 || r.ok || (r.status >= 500 && typeof r.body?.error !== "string");
}

/** The card after Apply answered a refusal (`status` ≠ 0). A transient one
 *  keeps the preview and its Apply: the route checks both hashes again, so a
 *  page changed meanwhile answers `stale` and writes nothing. `stale` and
 *  `changed` drop the hashes and offer «Preview again»; the rest are final. */
export function editAfterApplyRefusal(preview: DiscussEditPreview, status: number, body: Record<string, unknown> | null): DiscussEditView {
  const message = discussEditRefusalMessage(status, body);
  if (body?.stale === true || body?.changed === true) return { state: "refused", preview: null, message, retry: "preview" };
  if (transientEditRefusal(status, body)) return { state: "ready", preview, message };
  return { state: "refused", preview, message };
}

/** The card after a preview gave none: «Preview again» when it may pass, else final. */
export function editAfterPreviewFailure(status: number, body: Record<string, unknown> | null): DiscussEditView {
  if (status === 0) return { state: "failed", preview: null, message: "The preview could not be fetched: the server did not answer.", retry: "preview" };
  return { state: "refused", preview: null, message: discussEditRefusalMessage(status, body), retry: transientEditRefusal(status, body) ? "preview" : null };
}

/** Words for an Apply whose answer was found written after it was lost. */
export const LOST_APPLY_APPLIED = "Applied to the page. Apply's answer was lost, so whether log.md and the commit followed is not shown here.";

/**
 * The card after Apply's answer was lost (the request may have written), from
 * a fresh preview of the same turn (`r`). The turn reads as applied: it is,
 * and the page is rendered again. Still offered: the outcome is unknown, and
 * Apply is offered with the fresh hashes (a write that landed meanwhile makes
 * it answer `stale` or `applied`). No answer again: unknown, with a way to ask.
 * Only the applied reading renders the page again: on the others nothing
 * reads as written, so the article keeps its scroll, as after a refusal.
 */
export function editAfterLostApply(preview: DiscussEditPreview, r: { ok: boolean; status: number; body: Record<string, unknown> | null }): { edit: DiscussEditView; reload: boolean } {
  const lost = "Apply's answer did not arrive, so whether it wrote is unknown";
  if (r.body?.reason === "applied") return { edit: { state: "applied", preview, message: LOST_APPLY_APPLIED }, reload: true };
  const fresh = r.ok ? readEditPreview(r.body) : null;
  if (fresh) return { edit: { state: "ready", preview: fresh, message: `${lost}; the turn does not read as applied now. Apply again to write it.` }, reload: false };
  if (applyAnswerLost(r)) return { edit: { state: "failed", preview: null, message: `${lost}, and the server does not answer now. Check again to find out.`, retry: "lost" }, reload: false };
  return { edit: { state: "refused", preview: null, message: `${lost}. ${discussEditRefusalMessage(r.status, r.body)}`, retry: transientEditRefusal(r.status, r.body) ? "lost" : null }, reload: false };
}

/** A preview body as the route answers it, or null when it is not one. */
export function readEditPreview(body: Record<string, unknown> | null): DiscussEditPreview | null {
  if (!body || body.ok !== true || typeof body.before !== "string" || typeof body.after !== "string" || typeof body.baseHash !== "string" || typeof body.previewHash !== "string") return null;
  const str = (k: string) => (typeof body[k] === "string" ? (body[k] as string) : "");
  const num = (k: string) => (typeof body[k] === "number" ? (body[k] as number) : 0);
  const findings = Array.isArray(body.findings)
    ? (body.findings as Record<string, unknown>[]).filter((f) => f && typeof f.message === "string").map((f) => ({ check: String(f.check ?? ""), message: f.message as string, ...(typeof f.line === "number" ? { line: f.line } : {}) }))
    : [];
  return {
    before: body.before,
    after: body.after,
    beforeCtx: str("beforeCtx"),
    afterCtx: str("afterCtx"),
    fromLine: num("fromLine"),
    toLine: num("toLine"),
    note: typeof body.note === "string" ? body.note : null,
    findings,
    pageChangedSinceTurn: body.pageChangedSinceTurn === true,
    logEntry: str("logEntry"),
    baseHash: body.baseHash,
    previewHash: body.previewHash,
    markText: str("markText"),
  };
}

/** Readable words for a refusal the apply route answered (`status`, the parsed body or null). */
export function discussEditRefusalMessage(status: number, body: Record<string, unknown> | null): string {
  const error = typeof body?.error === "string" ? body.error : "";
  if (body?.readonly === true) return `This wiki is read-only here: nothing is written. ${error}`.trim();
  if (body?.refused === true) return `This edit cannot be applied: ${error}.`;
  if (body?.stale === true || body?.changed === true) return error;
  if (body?.dirty === true || body?.held === true || body?.locked === true) return error;
  switch (body?.reason) {
    case "superseded":
      return "A newer turn of this discussion follows, so this edit is no longer offered.";
    case "applied":
      return "This edit is already applied.";
    case "not-done":
    case "no-agent":
      return error;
  }
  return error ? `${error} (${status}).` : `The edit could not be applied (${status}).`;
}

export interface DiscussionView {
  wiki: string;
  relPath: string;
  /** The route's discussion id: the page's live wiki thread (Discuss v2), from
   *  the thread read or the first turn's `turn` event. */
  discussionId: string | null;
  turns: DiscussTurnView[];
  /** The wiki's bot and the thread's user, from the thread read (PR 4): what
   *  «Pop out ↗» opens /chat with. */
  bot?: string | null;
  userId?: string | null;
  /** The thread's user by /chat name, the users the reader may switch to, and
   *  whether switching is offered (never on an authenticating instance). */
  userName?: string | null;
  users?: { id: string; name: string }[];
  userChoosable?: boolean;
  /** The engine takes `userId` as a posted id: the server's `userPostable`
   *  for that id, from the read or `turn` frame that named it (never derived
   *  from `users`, from holding a thread or from a send answered as it). */
  userListed?: boolean;
  /** The «as <name> ▾» picker is open. */
  userMenu?: boolean;
  /** The mode the next turn is sent in (the Explore/Edit toggle). */
  mode?: "explore" | "edit";
  /** Where the thread read stands for this page. */
  load?: "loading" | "done" | "failed";
  /** Discuss v3 P1: a read (the light one or the full one) has named the
   *  user, or refused (`whoRefusal`): the «Runs as» line is no longer «…». */
  whoKnown?: boolean;
  /** The light read is in flight. */
  whoLoading?: boolean;
  /** A read's refusal text (no chat user set up, no bot), shown in the
   *  user's place; cleared by a read that names the user. */
  whoRefusal?: string | null;
  /** Why the thread read failed; a successful read clears it. */
  loadError?: string | null;
  /** Why «Start over» or a Delete failed; kept through the read that follows
   *  it, cleared by the reader's next action. */
  actionError?: string | null;
  /** The route answered `no-user`/`unknown-user`: the users to pick from. */
  userPick?: { users: { id: string; name: string }[]; message: string } | null;
  /** «Earlier discussions»: the page's closed threads and old one-shot turns. */
  earlier?: EarlierDiscussions | null;
  /** Turns off `turns`, so the tab never draws them, kept for the card that
   *  shows them: card follow-ups refused 409 `closed`, and a light-read turn
   *  whose Apply was unsettled when its thread turned out not to be the live
   *  one ({@link settleLightTurns}). */
  closedCardTurns?: DiscussTurnView[];
  /** The thread the light read's turns (`fromLight`) are of (Discuss v3 P5):
   *  display data («Open in chat ↗» before a full read), never posted. */
  lightThreadId?: string | null;
}

// ── The page's thread as `GET /api/wiki/discuss/thread` answers it (PR 4) ──

/** A ledger row as the thread read sends it (the fields the tab reads). */
export interface StoredDiscussTurn {
  id: string;
  discussionId: string;
  seq: number;
  selection: string | null;
  question: string;
  answer: string;
  endState: string;
  error: string | null;
  toolCalls: { name: string; input: string; label?: string; detail?: string }[];
  proposedEdit: unknown;
  editAppliedAt: number | null;
  createdAt: number;
  /** The planned model, the connector and the duration on the ledger row. */
  model?: string | null;
  connector?: string | null;
  durationMs?: number | null;
  assistantMessageId?: string | null;
  /** Discuss v3 P2 (migration 095); null or absent on older rows. */
  originTurnId?: string | null;
  passage?: {
    before?: string;
    after?: string;
    heading?: string;
    atStart?: boolean;
    atEnd?: boolean;
    edge?: "added" | "reordered";
    held?: { before?: string; after?: string; at?: number; passage?: string };
  } | null;
  sentFrom?: string | null;
}

/** A thread message joined to its ledger row. */
export interface StoredThreadMessage {
  id: string;
  role: string;
  content: string;
  createdAt: number;
  /** The stored message's model (an answer's: the one the connector reported). */
  model?: string | null;
  turn: StoredDiscussTurn | null;
}

/** A closed thread's message as the thread read sends it: no ledger row. */
export interface EarlierThreadMessage {
  id: string;
  role: string;
  content: string;
  createdAt: number;
}

export interface EarlierDiscussions {
  /** The page's closed wiki threads (Start over), newest first, with their
   *  first messages; `messageTotal` counts all of a thread's messages. The read
   *  sends at most its bound of threads, and of messages per thread. */
  closed: { id: string; name: string; createdAt: number; closedAt: number | null; messages: EarlierThreadMessage[]; messageTotal?: number }[];
  /** How many closed threads the page has (more than `closed` holds when the read left some out). */
  closedTotal?: number;
  /** The page's old one-shot turns (v1, no thread), oldest first. */
  oneShot: StoredDiscussTurn[];
}

/** Words for a stored turn that did not end done. */
const STORED_END_WORDS: Record<string, string> = {
  error: "The turn failed.",
  timeout: "The turn ran past its time limit and was stopped.",
  abandoned: "The turn was abandoned: its run stopped before it ended.",
  running: "This turn is still running on the server. Reload the page once it has ended to see its answer.",
};

/** A stored turn as the tab shows it: its key is `s:<turn id>`, so a turn this
 *  tab streamed and the same turn read back are one turn. A turn still running
 *  reads as `dropped` (this tab has no stream for it, and sending is left to
 *  the route, which answers busy). */
export function turnFromStored(t: StoredDiscussTurn, answerModel?: string | null, origin?: StoredDiscussTurn | null): DiscussTurnView {
  const view = newTurn(`s:${t.id}`, t.question, storedPassageView(t, origin));
  view.originTurnId = t.originTurnId ?? null;
  view.held = storedHeld(t);
  view.sentFrom = t.sentFrom ?? null;
  view.createdAt = typeof t.createdAt === "number" ? t.createdAt : null;
  view.turnId = t.id;
  view.seq = t.seq;
  view.text = t.answer ?? "";
  view.tools = (t.toolCalls ?? []).map(toolCallView);
  view.model = answerModel || t.model || null;
  view.connector = t.connector || null;
  view.durationMs = typeof t.durationMs === "number" ? t.durationMs : null;
  if (t.endState === "done") {
    view.state = "done";
    view.proposedEdit = t.proposedEdit !== null && t.proposedEdit !== undefined;
    view.proposedNew = proposedNewOf(t.proposedEdit);
    if (view.proposedEdit && t.editAppliedAt) view.edit = { state: "applied", preview: null, message: "This edit is applied to the page.", placed: storedPlaceOf(t.proposedEdit) };
  } else {
    view.state = t.endState === "running" ? "dropped" : END_STATES.has(t.endState) ? (t.endState as DiscussTurnState) : "error";
    view.message = STORED_END_WORDS[t.endState] ?? STORED_END_WORDS.error!;
    if (t.error && t.endState !== "running") view.message += ` ${t.error}`;
  }
  return view;
}

/** A stored turn's passage: its selection with the context its row stored
 *  (a card's first turn, migration 095); a follow-up takes its origin's (its
 *  card's first turn holds it), as the live follow-up borrows `first.passage`,
 *  so its chip reaches the copy its card was asked on. A follow-up whose
 *  origin is not in the read (outside it; a deleted origin nulls the link
 *  outright), or whose selection is not its origin's, and an older row get
 *  empty context: the chip then reaches the page's first copy of the words. */
function storedPassageView(t: StoredDiscussTurn, origin?: StoredDiscussTurn | null): DiscussPassage | null {
  if (!t.selection) return null;
  const fromOrigin = !t.passage && origin?.passage && origin.selection && compact(origin.selection) === compact(t.selection);
  const p = (fromOrigin ? origin!.passage : t.passage) ?? null;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  return {
    selection: t.selection,
    before: str(p?.before),
    after: str(p?.after),
    atStart: p?.atStart === true,
    atEnd: p?.atEnd === true,
    heading: str(p?.heading),
    ...(p?.edge === "added" || p?.edge === "reordered" ? { edge: p.edge } : {}),
  };
}

/** A stored first turn's held passage (D12): its own text, else the
 *  selection (stored only when the two differ with white space ignored). */
function storedHeld(t: StoredDiscussTurn): HeldPassage | null {
  const h = t.passage?.held;
  if (!h || !t.selection || typeof h.before !== "string" || typeof h.after !== "string" || typeof h.at !== "number") return null;
  return { passage: typeof h.passage === "string" && h.passage ? h.passage : t.selection, before: h.before, after: h.after, at: h.at };
}

/** The held passage as a card's first turn sends it (`held` in the body):
 *  its text only when it differs from the selection with white space ignored;
 *  none when that text is past the route's bound (the card is then re-placed
 *  from memory only until P5). */
export function heldForBody(held: HeldPassage, selection: string): { before: string; after: string; at: number; passage?: string } | null {
  const body = { before: held.before, after: held.after, at: held.at };
  if (compact(held.passage) === compact(selection)) return body;
  return held.passage.length > HANDOFF_SELECTION_MAX ? null : { ...body, passage: held.passage };
}

/** The live thread's turns from its messages, in turn order (a message with
 *  no ledger row is left out: every turn's pair carries its row). */
export function turnsFromThread(messages: StoredThreadMessage[]): DiscussTurnView[] {
  const seen = new Set<string>();
  const out: DiscussTurnView[] = [];
  // The answer's own model (the one the connector reported), by message id.
  const modelOf = new Map(messages.filter((m) => m.role === "assistant" && m.model).map((m) => [m.id, m.model!]));
  // A follow-up's origin, by turn id: its context is the follow-up's (`storedPassageView`).
  const byId = new Map(messages.filter((m) => m.turn).map((m) => [m.turn!.id, m.turn!]));
  for (const m of messages) {
    if (!m.turn || seen.has(m.turn.id)) continue;
    seen.add(m.turn.id);
    const origin = m.turn.originTurnId ? byId.get(m.turn.originTurnId) : null;
    out.push(turnFromStored(m.turn, m.turn.assistantMessageId ? modelOf.get(m.turn.assistantMessageId) : null, origin));
  }
  return out.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
}

/**
 * Join a thread read's turns to the discussion. `from` is the read that
 * answered: the light read (`?who=1`, at page open) or the full read (the
 * tab shown, a turn started, a reload after Start over, a delete or a pick).
 *
 * The light read writes display data only (Discuss v3 P5, fix round 2): its
 * turns (marked `fromLight`) and their thread (`lightThreadId`), what the
 * Explained tab, the marks and a card reopened after a reload read; never
 * `discussionId`, the id a send posts. A send before any full read posts no
 * id, so the engine runs it on the user's live thread. A view that already
 * posts to a thread takes nothing from a light read.
 *
 * The full read first settles the light turns against its thread
 * ({@link settleLightTurns}), then its thread becomes the discussion id when
 * the tab has none (one a turn of this tab set stays). Then the read's turns
 * the tab does not hold (same turn id) are added. Returns the light turns
 * dropped.
 */
export function mergeThreadTurns(d: DiscussionView, threadId: string | null, stored: DiscussTurnView[], from: "light" | "full" = "full"): DiscussTurnView[] {
  let dropped: DiscussTurnView[] = [];
  if (from === "light") {
    if (d.discussionId) return dropped;
    d.lightThreadId = threadId;
  } else {
    dropped = settleLightTurns(d, threadId, stored);
    if (threadId && !d.discussionId) d.discussionId = threadId;
  }
  const have = new Set(d.turns.map((t) => t.turnId).filter((x): x is string => !!x));
  // A turn this tab is starting has no id yet: the read may already list it
  // as running. It is the newest; the `turn` event files it under its id.
  const sending = d.turns.some((t) => t.state === "sending");
  for (const t of stored) {
    if (t.turnId && have.has(t.turnId)) continue;
    if (sending && t.state === "dropped") continue;
    if (from === "light") t.fromLight = true;
    d.turns.push(t);
  }
  return dropped;
}

/**
 * The thread the view posts to is known: `threadId` from a full read
 * (`fresh`, its turns) or from a `turn` event of this tab's own turn (no
 * `fresh`; null: a full read with no live thread). The light read's turns
 * are settled against it, so `turns` never holds two threads' turns (`seq`
 * is per thread: `currentTurn` would rank a closed thread's turn over the
 * live one's):
 *
 *   the light thread, a full read: each light turn is refreshed in place
 *     from the read's copy (a turn running at page open is `done` now),
 *     keeping the tab's state on it (its edit card unless the read says it
 *     is applied, handover, tool group, passage-gone mark), or dropped when
 *     the read no longer lists it; `fromLight` and `lightThreadId` cleared.
 *   the light thread, a `turn` event: kept as they are, for the full read.
 *   another thread, or none: every light turn is dropped, acted on here or
 *     not (a closed thread's turns are «Earlier discussions» now). One whose
 *     Apply is unsettled (running, or its answer lost) moves to
 *     `closedCardTurns`: its card keeps drawing it, not current, so the
 *     Apply's outcome or «Check again» lands there; the tab no longer
 *     draws it.
 *
 * Returns the turns dropped.
 */
export function settleLightTurns(d: DiscussionView, threadId: string | null, fresh?: DiscussTurnView[]): DiscussTurnView[] {
  if (!d.turns.some((t) => t.fromLight)) {
    if (fresh) d.lightThreadId = null;
    return [];
  }
  const same = !!threadId && threadId === d.lightThreadId;
  if (same && !fresh) return [];
  const byId = new Map((fresh ?? []).filter((t) => t.turnId).map((t) => [t.turnId!, t]));
  const dropped: DiscussTurnView[] = [];
  const kept: DiscussTurnView[] = [];
  for (const t of d.turns) {
    if (!t.fromLight) {
      kept.push(t);
      continue;
    }
    const f = same && t.turnId ? byId.get(t.turnId) : undefined;
    if (!f) {
      dropped.push(t);
      continue;
    }
    // In place: a preview in flight and the cards hold this object or its key.
    Object.assign(t, f, { key: t.key, edit: f.edit ?? t.edit, handover: t.handover, toolsOpen: t.toolsOpen, passageGone: t.passageGone });
    delete t.fromLight;
    kept.push(t);
  }
  d.turns = kept;
  d.lightThreadId = null;
  for (const t of dropped) {
    delete t.fromLight;
    if (editUnsettled(t.edit)) (d.closedCardTurns ??= []).push(t);
  }
  return dropped;
}

/** The `turn` event gave `t` its id: drop a read-back copy of the same turn. */
export function dropStoredCopy(d: DiscussionView, t: DiscussTurnView): void {
  if (!t.turnId) return;
  d.turns = d.turns.filter((x) => x === t || x.turnId !== t.turnId);
}

/** The pop-out link: the page's thread in /chat (`src=wiki` keeps /chat from
 *  stamping its remembered connector on it); before a full read, the light
 *  read's thread (a link, not a send). Null until the thread, its bot and
 *  its user are known. */
export function discussPopOutHref(d: DiscussionView | null): string | null {
  const thread = d?.discussionId ?? d?.lightThreadId;
  if (!d || !thread || !d.bot || !d.userId) return null;
  const q = new URLSearchParams({ bot: d.bot, thread, user: d.userId, src: "wiki" });
  return `/chat?${q.toString()}`;
}

function shortDate(ms: number | null | undefined): string {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** What «Earlier discussions» shows in place of a proposed edit (defined in
 *  `discuss-bounds.ts`, which /chat shares): a closed thread or an old
 *  one-shot turn has no edit card, so no Apply. */
export { EARLIER_EDIT_NOTE };

/** One exchange, its proposed edit replaced by {@link EARLIER_EDIT_NOTE}. A
 *  closed thread's message carries {@link STORED_EDIT_MARKER} (matched
 *  exactly); an old one-shot turn's answer is the ledger's raw one, whose edit
 *  block is found as the server finds it (`replaceProposedEdit`). */
function earlierExchange(q: string, a: string, stored: "message" | "ledger"): string {
  const answer = stored === "message" ? a.split(STORED_EDIT_MARKER).join(EARLIER_EDIT_NOTE) : replaceProposedEdit(a, EARLIER_EDIT_NOTE);
  return (
    `<div class="wiki-discuss-earlier-turn">` +
    `<div class="wiki-discuss-q">${esc(q)}</div>` +
    (answer ? `<div class="wiki-discuss-answer">${breakablePaths(renderStreamingBody(answer))}</div>` : "") +
    `</div>`
  );
}

/**
 * «Earlier discussions»: a collapsed `<details>` with the page's closed
 * threads (read-only, each with Delete) and its old one-shot turns grouped by
 * discussion (read-only). Empty string when there are none. Its own classes,
 * never `.wiki-discuss-turn`: nothing in it is a turn of the live thread.
 */
export function discussEarlierHtml(e: EarlierDiscussions | null | undefined): string {
  if (!e || (e.closed.length === 0 && e.oneShot.length === 0)) return "";
  const groups: string[] = [];
  for (const t of e.closed) {
    const items: string[] = [];
    let q: string | null = null;
    for (const m of t.messages) {
      if (m.role === "user") {
        if (q !== null) items.push(earlierExchange(q, "", "message"));
        q = m.content;
      } else if (m.role === "assistant") {
        items.push(earlierExchange(q ?? "", m.content, "message"));
        q = null;
      }
    }
    if (q !== null) items.push(earlierExchange(q, "", "message"));
    const more = (t.messageTotal ?? 0) - t.messages.length;
    if (more > 0) items.push(`<div class="wiki-discuss-hint">${more} later message${more === 1 ? "" : "s"} not shown.</div>`);
    groups.push(
      `<div class="wiki-discuss-earlier-group" data-earlier-thread="${esc(t.id)}">` +
        `<div class="wiki-discuss-earlier-head"><span>${esc(t.name)}${t.closedAt ? ` · closed ${esc(shortDate(t.closedAt))}` : ""}</span>` +
        `<button type="button" class="wiki-discuss-earlier-delete" data-discuss-delete-thread="${esc(t.id)}" title="Delete this discussion and its turns">Delete</button></div>` +
        (items.length ? items.join("") : `<div class="wiki-discuss-hint">No turns.</div>`) +
        `</div>`,
    );
  }
  const byDiscussion = new Map<string, StoredDiscussTurn[]>();
  for (const t of e.oneShot) {
    const list = byDiscussion.get(t.discussionId) ?? [];
    list.push(t);
    byDiscussion.set(t.discussionId, list);
  }
  for (const [id, turns] of byDiscussion) {
    turns.sort((a, b) => a.seq - b.seq);
    groups.push(
      `<div class="wiki-discuss-earlier-group" data-earlier-oneshot="${esc(id)}">` +
        `<div class="wiki-discuss-earlier-head"><span>Before threads · ${esc(shortDate(turns[0]!.createdAt))}</span></div>` +
        turns.map((t) => earlierExchange(t.selection ? `> ${t.selection.replace(/\s+/g, " ").trim()}\n\n${t.question}` : t.question, t.answer, "ledger")).join("") +
        `</div>`,
    );
  }
  const closedTotal = Math.max(e.closedTotal ?? 0, e.closed.length);
  const n = closedTotal + byDiscussion.size;
  const left = closedTotal - e.closed.length;
  const head =
    left > 0
      ? `<div class="wiki-discuss-hint">Showing the ${e.closed.length} most recently closed of ${closedTotal} discussions: delete one to see an older one.</div>`
      : "";
  return `<details class="wiki-discuss-earlier"><summary>Earlier discussions (${n})</summary>${head}${groups.join("")}</details>`;
}

/** The user picker the tab shows when the route needs the thread's user. */
export function discussUserPickHtml(p: { users: { id: string; name: string }[]; message: string; current?: string | null; plain?: boolean } | null | undefined): string {
  if (!p) return "";
  const opts = p.users.map((u) => `<option value="${esc(u.id)}"${u.id === p.current ? " selected" : ""}>${esc(u.name)} (${esc(u.id)})${u.id === p.current ? " · current" : ""}</option>`).join("");
  return (
    (p.plain ? `<div class="wiki-discuss-hint">${esc(p.message)}</div>` : `<div class="wiki-discuss-error" role="alert">${esc(p.message)}</div>`) +
    (p.users.length
      ? `<div class="wiki-discuss-actions"><select class="wiki-discuss-user-select" aria-label="The user this discussion belongs to">${opts}</select>` +
        `<button type="button" class="wiki-discuss-continue" data-discuss-pick-user>Use this user</button></div>`
      : "")
  );
}

/** The thread read's user fields onto the discussion: `userName`, and the
 *  users to switch to only when the route says the user is choosable. */
export function applyThreadWho(d: DiscussionView, b: Record<string, unknown>): void {
  d.userName = typeof b.userName === "string" && b.userName ? b.userName : null;
  d.userChoosable = b.userChoosable === true;
  d.users = d.userChoosable && Array.isArray(b.users)
    ? (b.users as { id?: unknown; name?: unknown }[]).filter((u) => typeof u?.id === "string").map((u) => ({ id: u.id as string, name: typeof u.name === "string" && u.name ? u.name : (u.id as string) }))
    : [];
  if (!d.userChoosable) d.userMenu = false;
}

/** Who the next turn runs as: «…» until a read answers, a read's refusal,
 *  or the user (by /chat name, else by id). */
export type DiscussRunsAs = { state: "pending" } | { state: "refused"; text: string } | { state: "user"; userId: string; name: string };

/**
 * Discuss v3 P1: the «Runs as» user for a view. `sendUser` is what the send
 * names (`sendUserOf`, rule R2); when it names none the engine runs the turn
 * as the user the read resolved (`d.userId`, the bot's default user). Pending
 * while no read has named the user or refused (`whoKnown`). The name is the
 * read's when it is the read's user, else from the users the read listed,
 * else the id: a default user who is not listed has no /chat name.
 */
export function discussRunsAs(d: DiscussionView | null, sendUser: string | null): DiscussRunsAs {
  if (!d) return { state: "pending" };
  const id = sendUser ?? d.userId ?? null;
  if (!d.whoKnown || !id) return d.whoRefusal ? { state: "refused", text: d.whoRefusal } : { state: "pending" };
  const name = (id === d.userId ? d.userName : null) ?? d.users?.find((u) => u.id === id)?.name ?? id;
  return { state: "user", userId: id, name };
}

/** A user's name as the view knows it, by the same rule as
 *  {@link discussRunsAs}: the read's name for its user, else the users it
 *  listed, else the id once a read named the user; null before (not known yet). */
export function discussUserName(d: DiscussionView | null, id: string): string | null {
  if (!d) return null;
  return (id === d.userId ? d.userName : null) ?? d.users?.find((u) => u.id === id)?.name ?? (d.whoKnown ? id : null);
}

/** The «as <name> ▾» button in the tab's bar: the thread's user by name, a
 *  button only when the reader may switch; empty while no name is known. */
export function discussUserButtonHtml(d: DiscussionView | null, blockedWhy: string | null = null): string {
  const name = d?.userName;
  if (!d || !name) return "";
  if (!d.userChoosable || !(d.users ?? []).length) return `<span class="wiki-discuss-as" title="Whose discussion this is">as ${esc(name)}</span>`;
  const title = blockedWhy ?? "Whose discussion this is: choose another /chat user";
  return `<button type="button" class="wiki-discuss-as" data-discuss-as aria-expanded="${!!d.userMenu}"${blockedWhy ? " disabled" : ""} title="${esc(title)}">as ${esc(name)} ▾</button>`;
}

/** The picker «as <name> ▾» opens: the bot's /chat users, the current one marked. */
export function discussUserMenuPick(d: DiscussionView | null): { users: { id: string; name: string }[]; message: string; current: string | null; plain: true } | null {
  if (!d?.userMenu || !d.userChoosable || !(d.users ?? []).length) return null;
  return { users: d.users!, message: "Each user has their own discussion of this page. Pick whose to show (kept in this browser).", current: d.userId ?? null, plain: true };
}

export function newTurn(key: string, question: string, passage: DiscussPassage | null): DiscussTurnView {
  return {
    key,
    turnId: null,
    seq: null,
    passage,
    question,
    text: "",
    state: "sending",
    phase: null,
    tools: [],
    toolsOpen: null,
    model: null,
    connector: null,
    durationMs: null,
    message: null,
    proposedEdit: false,
    edit: null,
    handover: null,
    passageGone: false,
  };
}

/** A turn that may still change: the tab sends no second turn meanwhile. */
export function turnLive(t: DiscussTurnView): boolean {
  return t.state === "sending" || t.state === "running";
}

/** The current turn: the highest `seq`, never the last to finish (a turn
 *  closed as abandoned may still finish after a newer one started). A turn
 *  still `sending` (no `seq` yet) is the newest: it was sent after every
 *  numbered one. A turn without a `seq` that is no longer live (refused, or
 *  dropped before its `turn` event) never hides a numbered turn; it is current
 *  only when no turn has a `seq`. */
export function currentTurn(d: DiscussionView): DiscussTurnView | null {
  let best: DiscussTurnView | null = null;
  let sending: DiscussTurnView | null = null;
  let unnumbered: DiscussTurnView | null = null;
  for (const t of d.turns) {
    if (t.seq === null) {
      if (t.state === "sending") sending = t;
      else if (t.state !== "refused") unnumbered = t;
      continue;
    }
    if (!best || (best.seq ?? 0) < t.seq) best = t;
  }
  return sending ?? best ?? unnumbered;
}

/** A turn of the discussion is live, wherever it sits: the tab sends no
 *  other turn meanwhile (the route would answer 409 busy). */
export function discussionLive(d: DiscussionView): boolean {
  return d.turns.some(turnLive);
}

const END_STATES: ReadonlySet<string> = new Set(["done", "error", "timeout", "abandoned"]);

/**
 * Move one turn by one decoded stream frame. Returns the discussion id the
 * `turn` event carried, so the caller can file it on the discussion. The
 * vocabulary is the route's: `turn`, `status`, `delta`, `tool`, `done`,
 * `app_error`, `heartbeat`, `end`.
 */
export function applyDiscussFrame(t: DiscussTurnView, event: string, data: Record<string, unknown>): { discussionId?: string } {
  switch (event) {
    case "turn":
      if (typeof data.turnId === "string") t.turnId = data.turnId;
      if (typeof data.seq === "number") t.seq = data.seq;
      if (typeof data.model === "string" && data.model) t.model = data.model;
      if (typeof data.connector === "string" && data.connector) t.connector = data.connector;
      if (typeof data.userId === "string" && data.userId) t.userId = data.userId;
      t.state = "running";
      return typeof data.discussionId === "string" ? { discussionId: data.discussionId } : {};
    case "status":
      if (typeof data.phase === "string") t.phase = data.phase;
      return {};
    case "delta":
      if (typeof data.text === "string" && t.state === "running") t.text += data.text;
      return {};
    case "tool":
      if (typeof data.name === "string") t.tools.push(toolCallView(data));
      return {};
    case "done":
      t.state = "done";
      t.phase = null;
      if (typeof data.answer === "string") t.text = data.answer;
      if (typeof data.model === "string" && data.model) t.model = data.model;
      if (typeof data.durationMs === "number") t.durationMs = data.durationMs;
      t.proposedEdit = data.proposedEdit !== null && data.proposedEdit !== undefined;
      t.proposedNew = proposedNewOf(data.proposedEdit);
      return {};
    case "app_error":
      t.state = typeof data.endState === "string" && END_STATES.has(data.endState) ? (data.endState as DiscussTurnState) : "error";
      t.phase = null;
      t.message = typeof data.message === "string" ? data.message : "The turn failed.";
      return {};
    default:
      return {};
  }
}

/** The stream ended: a turn still running lost its reader, not its run. The
 *  server stores it on the page's thread, which the tab reads on a page load
 *  (Discuss v2), so a reload shows it once it has ended. */
export function streamClosed(t: DiscussTurnView): void {
  if (!turnLive(t)) return;
  t.state = "dropped";
  t.phase = null;
  t.message = t.turnId
    ? "The connection closed before the turn ended. The server runs it to its end and stores it in this page's discussion: reload the page once it has ended to see the answer."
    : "The connection closed before the turn started here. The server may still run it and store it in this page's discussion: reload the page to see it.";
}

/** Readable words for a refusal the route answered as JSON before its stream
 *  (`status`, the parsed body or null). Each names what to do next. */
export function discussRefusalMessage(status: number, body: { error?: unknown; reason?: unknown; readonly?: unknown } | null): string {
  const error = typeof body?.error === "string" ? body.error : "";
  const reason = typeof body?.reason === "string" ? body.reason : "";
  if (body?.readonly === true) return `This wiki is read-only: nothing on it is sent to a model. ${error}`.trim();
  switch (reason) {
    case "no-agent":
      return "This wiki has no wiki agent any more (its .wiki-agent.md is gone since the page loaded). Reload the page.";
    case "busy":
      return status === 429
        ? "Four discuss turns are already running on this muninn. Try again when one has ended."
        : "The discussion's last turn is still running. Wait for it to end, then ask again.";
    case "rules-too-large":
      return `This wiki's agent rules (.wiki-agent.md) are over their size bound since the page loaded (${error.replace(/^the wiki's \.wiki-agent\.md is /, "")}), so the agent cannot run. Shorten the file, then reload the page.`;
    case "rules-unreadable":
      return "This wiki's agent rules (.wiki-agent.md) cannot be read since the page loaded (a symlink, or a file muninn may not read), so the agent cannot run. Fix the file, then reload the page.";
    case "no-bot":
      return `No bot can answer on this wiki here: ${error || "none is configured"}.`;
    case "no-snapshot":
      return "The wiki agent reads a snapshot of the wiki, and this wiki is not a git work tree, so it cannot run here.";
    case "page-not-in-snapshot":
      return `The wiki agent cannot read this page: ${error.replace(/^the wiki agent cannot read this page: /, "")}.`;
    case "unknown-discussion":
    case "other-page":
    case "closed":
    case "other-user":
    case "other-bot":
      return `${error}. Start a new discussion: reload the page.`;
    case "no-user":
    case "unknown-user":
      return "The route needs the user this page's discussion belongs to: pick one above, then ask again.";
  }
  if (status === 403) return error || "The wiki agent is for admins.";
  return error ? `The turn could not start: ${error} (${status}).` : `The turn could not start (${status}).`;
}

const PHASE_WORDS: Record<string, string> = {
  snapshots: "Taking snapshots of the wiki and the code…",
  mentions: "Reading the key's mentions…",
  card: "Reading the plan card…",
  model: "The agent is reading…",
  writing: "Writing the answer…",
};

/** The status line for the engine's `status` phase. The pane's turn and the
 *  Trace card both show it, so a phase reads the same in each. */
export function discussPhaseWords(phase: string | null | undefined): string {
  return phase != null && Object.hasOwn(PHASE_WORDS, phase) ? PHASE_WORDS[phase]! : "Working…";
}

/** The quote a chip shows; the chip itself carries the whole passage. */
const CHIP_MAX = 160;

function chipText(s: string): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length <= CHIP_MAX ? flat : `${flat.slice(0, CHIP_MAX - 1)}…`;
}

function lineSpan(p: DiscussEditPreview): string {
  return p.fromLine === p.toLine ? `line ${p.fromLine}` : `lines ${p.fromLine}–${p.toLine}`;
}

/**
 * The proposed edit's card (P4). Only the current turn's edit is offered: an
 * older turn's says a newer turn follows, unless it is unsettled
 * ({@link editUnsettled}), which keeps its card until it settles. The diff shows the file's text in
 * the range struck and what replaces it, with the page around it; then the
 * lint findings the edit adds, and Apply, «Change the wording» and Discard.
 */
export function discussEditHtml(t: DiscussTurnView, current: boolean, inCard = false): string {
  const key = esc(t.key);
  const e = t.edit;
  if (!current && e?.state !== "applied" && !editUnsettled(e)) {
    if (inCard && e?.state !== "discarded") return overtakenEditHtml(t);
    return `<div class="wiki-discuss-edit-note">This answer proposed an edit. A newer turn follows, so it is no longer offered.</div>`;
  }
  if (!e || e.state === "loading") return `<div class="wiki-discuss-edit" data-edit-state="loading"><div class="wiki-discuss-status"><span class="spinner"></span><span>Previewing the proposed edit…</span></div></div>`;
  if (e.state === "discarded") return `<div class="wiki-discuss-edit-note" data-edit-state="discarded">The proposed edit was discarded.</div>`;
  const parts: string[] = [`<div class="wiki-discuss-edit" data-edit-state="${e.state}">`];
  const p = e.preview;
  parts.push(`<div class="wiki-discuss-edit-head">Proposed edit${p ? ` · ${esc(lineSpan(p))}` : ""}</div>`);
  if (p && e.state !== "refused") {
    if (p.note) parts.push(`<div class="wiki-discuss-edit-why">${esc(p.note)}</div>`);
    parts.push(
      `<div class="wiki-discuss-diff">` +
        `<div class="wiki-discuss-diff-old"><span class="wiki-discuss-diff-ctx">${esc(p.beforeCtx)}</span><del>${esc(p.before)}</del><span class="wiki-discuss-diff-ctx">${esc(p.afterCtx)}</span></div>` +
        `<div class="wiki-discuss-diff-new"><span class="wiki-discuss-diff-ctx">${esc(p.beforeCtx)}</span><ins>${esc(p.after)}</ins><span class="wiki-discuss-diff-ctx">${esc(p.afterCtx)}</span></div>` +
        `</div>`,
    );
    if (p.findings.length) {
      parts.push(
        `<div class="wiki-discuss-edit-lint">The edit adds ${p.findings.length === 1 ? "a lint finding" : `${p.findings.length} lint findings`}:<ul>` +
          p.findings.map((f) => `<li>${esc(f.check)}${f.line ? ` (line ${f.line})` : ""}: ${esc(f.message)}</li>`).join("") +
          `</ul></div>`,
      );
    }
    if (p.pageChangedSinceTurn && e.state === "ready") parts.push(`<div class="wiki-discuss-edit-why">The page changed since this turn; the old text is still there exactly once, and the diff is against the page as it is now.</div>`);
  }
  // The applied note takes focus after the page renders again (`tabindex="-1"`).
  if (e.message) parts.push(e.state === "applied" ? `<div class="wiki-discuss-edit-done" role="status" tabindex="-1">${esc(e.message)}</div>` : `<div class="wiki-discuss-error" role="alert">${esc(e.message)}</div>`);
  if (e.state !== "applied") {
    const busy = e.state === "applying" ? " disabled" : "";
    parts.push(
      `<div class="wiki-discuss-actions">` +
        (e.state === "ready" || e.state === "applying" ? `<button type="button" class="wiki-discuss-apply" data-discuss-apply="${key}"${busy}>${e.state === "applying" ? "Applying…" : "Apply"}</button>` : "") +
        (e.retry && (e.state === "refused" || e.state === "failed") ? `<button type="button" class="wiki-discuss-apply" data-discuss-repreview="${key}">${e.retry === "lost" ? "Check again" : "Preview again"}</button>` : "") +
        `<button type="button" class="wiki-discuss-continue" data-discuss-reword="${key}"${busy}>Change the wording</button>` +
        `<button type="button" class="wiki-discuss-continue" data-discuss-discard="${key}"${busy}>Discard</button>` +
        `</div>`,
    );
  }
  parts.push(`</div>`);
  return parts.join("");
}

/** An Apply running, or one whose answer was lost and is not settled: its
 *  edit keeps its controls (Check again, Discard) when a newer turn ran, and
 *  holds off every send until it settles (fix round 1 batch 2, D). */
export function editUnsettled(e: DiscussTurnView["edit"] | null | undefined): boolean {
  return e?.state === "applying" || e?.retry === "lost";
}

/** The line an overtaken edit's card shows (Discuss v3 P3). */
export const DISCUSS_OVERTAKEN_LINE = "A newer turn of this discussion ran since, so this edit is no longer offered: only the newest turn's edit can be applied.";

/** An inline card's edit that a newer turn of the thread overtook (Discuss v3
 *  P3): the proposed text, the line, and «Ask again», which asks the same
 *  question again as an Edit turn of the card (the selection menu sends it).
 *  The text is the preview's when one was fetched, else the stored edit's. */
function overtakenEditHtml(t: DiscussTurnView): string {
  const text = t.edit?.preview?.after ?? t.proposedNew ?? null;
  return (
    `<div class="wiki-discuss-edit" data-edit-state="overtaken"><div class="wiki-discuss-edit-head">Proposed edit</div>` +
    (text !== null ? `<div class="wiki-discuss-diff"><div class="wiki-discuss-diff-new"><ins>${esc(text)}</ins></div></div>` : "") +
    `<div class="wiki-discuss-edit-note">${esc(DISCUSS_OVERTAKEN_LINE)}</div>` +
    `<div class="wiki-discuss-actions"><button type="button" class="wiki-discuss-continue" data-sel-ask-again="${esc(t.key)}">Ask again</button></div></div>`
  );
}

/** How many tool lines a turn shows: the newest, with «and K more» for the rest. */
export const DISCUSS_TOOLS_SHOWN = 6;

/** Whether a turn's tool group is open: the reader's choice, else open while
 *  the turn runs and no answer text has arrived, closed from then on. */
export function discussToolsOpen(t: DiscussTurnView): boolean {
  return t.toolsOpen ?? (turnLive(t) && !t.text);
}

/** The tool group, /chat's look: «Using N tools…» while the turn runs, «Used N
 *  tools» after, each line `label: detail` (`discussToolLine`). */
export function discussToolsHtml(t: DiscussTurnView): string {
  const n = t.tools.length;
  const open = discussToolsOpen(t);
  const head = `${turnLive(t) ? "Using" : "Used"} ${n} tool${n === 1 ? "" : "s"}${turnLive(t) ? "…" : ""}`;
  const shown = t.tools.slice(-DISCUSS_TOOLS_SHOWN);
  const more = n - shown.length;
  const lines = shown
    .map((c) => {
      const l = c.label !== undefined ? { label: c.label, detail: c.detail ?? "" } : discussToolLine(c.name, c.input);
      return `<div class="wiki-discuss-tool"><span class="wiki-discuss-tool-label">${esc(l.label)}${l.detail ? ": " : ""}</span>${l.detail ? `<span class="wiki-discuss-tool-detail">${esc(l.detail)}</span>` : ""}</div>`;
    })
    .join("");
  return (
    `<div class="wiki-discuss-tools${open ? "" : " collapsed"}">` +
    `<button type="button" class="wiki-discuss-tools-head" data-discuss-tools="${esc(t.key)}" aria-expanded="${open}">` +
    `<span class="wiki-discuss-tools-label">${head}</span><span class="wiki-discuss-tools-toggle" aria-hidden="true">▼</span></button>` +
    (open ? `<div class="wiki-discuss-tools-body">${more > 0 ? `<div class="wiki-discuss-tools-more">and ${more} more</div>` : ""}${lines}</div>` : "") +
    `</div>`
  );
}

/** The turn's dim model line, `model · connector · 12.3 s`; empty without a model. */
export function discussTurnMetaText(t: Pick<DiscussTurnView, "model" | "connector" | "durationMs">): string {
  if (!t.model) return "";
  const parts = [t.model];
  if (t.connector) parts.push(t.connector);
  if (t.durationMs !== null) parts.push(`${(t.durationMs / 1000).toFixed(1)} s`);
  return parts.join(" · ");
}

/**
 * A turn's body: the status line while it runs, its tool lines, the answer,
 * the error and the proposed edit's card. The pane's turn and the selection
 * menu's inline card (Discuss v2 PR 5) both draw it, so the two never differ.
 */
export function discussTurnBodyParts(t: DiscussTurnView, current: boolean, inCard = false): string[] {
  const parts: string[] = [];
  if (turnLive(t)) {
    const phase = t.state === "sending" ? "Starting the turn…" : discussPhaseWords(t.phase);
    parts.push(`<div class="wiki-discuss-status"><span class="spinner"></span><span>${esc(phase)}</span></div>`);
    if (t.state === "sending" && t.waiting) parts.push(DISCUSS_WAITING_HTML);
  }
  if (t.tools.length) parts.push(discussToolsHtml(t));
  if (t.text) parts.push(`<div class="wiki-discuss-answer">${breakablePaths(renderStreamingBody(t.text))}</div>`);
  const meta = discussTurnMetaText(t);
  if (meta) parts.push(`<div class="wiki-discuss-model">${esc(meta)}</div>`);
  if (t.message) parts.push(`<div class="wiki-discuss-error" role="alert">${esc(t.message)}</div>`);
  if (t.proposedEdit && t.state === "done") parts.push(discussEditHtml(t, current, inCard));
  return parts;
}

/** One turn's markup. Every control keys on `data-discuss-*` and the turn's key.
 *  `current`: the discussion's current turn ({@link currentTurn}), the only one whose edit is offered. */
export function discussTurnHtml(t: DiscussTurnView, current = true): string {
  const key = esc(t.key);
  const parts: string[] = [`<div class="wiki-discuss-turn" data-turn-key="${key}" data-turn-state="${t.state}"${t.seq !== null ? ` data-turn-seq="${t.seq}"` : ""}>`];
  if (t.passage) {
    parts.push(`<button type="button" class="wiki-discuss-chip" data-discuss-chip="${key}" title="Show this passage in the page">“${esc(chipText(t.passage.selection))}”</button>`);
    if (t.passageGone) parts.push(`<div class="wiki-discuss-gone" role="status">That passage is no longer in the page.</div>`);
  } else parts.push(`<div class="wiki-discuss-whole">About the whole page</div>`);
  parts.push(`<div class="wiki-discuss-q">${esc(t.question)}</div>`);
  parts.push(...discussTurnBodyParts(t, current));
  if (t.turnId && !turnLive(t) && t.state !== "refused") {
    const h = t.handover;
    parts.push(
      `<div class="wiki-discuss-actions"><button type="button" class="wiki-discuss-continue" data-discuss-continue="${key}"${h?.state === "busy" ? " disabled" : ""}>Continue in Claude Code</button>` +
        `<span class="wiki-discuss-cont-status" role="status">${h ? esc(h.note) : ""}</span></div>` +
        (h?.state === "failed" && h.prompt ? `<textarea class="wiki-discuss-cont-out" readonly aria-label="The prompt">${esc(h.prompt)}</textarea>` : ""),
    );
  }
  parts.push("</div>");
  return parts.join("");
}

const HINT_HTML = `<div class="wiki-discuss-hint">Select a passage and choose «Ask here», or ask about the whole page below. The wiki agent reads the page and the code it names, and answers here.</div>`;

/** Oldest first by `seq` (an unnumbered turn last). */
function turnsInOrder(d: DiscussionView): DiscussTurnView[] {
  return [...d.turns].sort((a, b) => (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER));
}

/** The turns list's markup, oldest first. */
export function discussTurnsHtml(d: DiscussionView | null): string {
  if (!d || d.turns.length === 0) return HINT_HTML;
  const cur = currentTurn(d);
  return turnsInOrder(d).map((t) => discussTurnHtml(t, t === cur)).join("");
}

/** The markup each turn element was drawn from. */
const drawn = new WeakMap<Element, string>();

/**
 * Bring a drawn turn element to `fresh`'s markup in place: its attributes, and
 * only the parts whose markup changed. While a turn streams, its chip and its
 * question stay the same nodes, so a press on the chip survives the repaints;
 * the answer and the status line are redrawn.
 */
function patchTurn(el: Element, fresh: Element): void {
  for (const { name } of Array.from(el.attributes)) if (!fresh.hasAttribute(name)) el.removeAttribute(name);
  for (const { name, value } of Array.from(fresh.attributes)) if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  const want = Array.from(fresh.children);
  const old = Array.from(el.children);
  let k = 0;
  for (const part of want) {
    // The next old part with the same markup is kept; the old parts it skips are gone.
    const html = part.outerHTML;
    let j = k;
    while (j < old.length && old[j]!.outerHTML !== html) j++;
    if (j < old.length) {
      for (; k < j; k++) old[k]!.remove();
      k = j + 1;
      continue;
    }
    el.insertBefore(part, old[k] ?? null);
  }
  for (; k < old.length; k++) old[k]!.remove();
}

/**
 * Bring `list` to `d`'s turns, redrawing only a turn whose markup changed: a
 * finished turn's element stays the same node while another turn streams, so
 * a selection, focus or a press in it survives the repaints. A list the pane
 * rendered anew holds no turn element and is drawn whole.
 */
export function patchDiscussTurns(list: HTMLElement, d: DiscussionView | null): void {
  if (!d || d.turns.length === 0) {
    if (list.innerHTML !== HINT_HTML) list.innerHTML = HINT_HTML;
    return;
  }
  const turns = turnsInOrder(d);
  const keys = new Set(turns.map((t) => t.key));
  const have = new Map<string, Element>();
  for (const el of Array.from(list.children)) {
    const k = el.getAttribute("data-turn-key");
    if (k !== null && keys.has(k) && drawn.has(el) && !have.has(k)) have.set(k, el);
    else el.remove();
  }
  const tpl = list.ownerDocument.createElement("template");
  const cur = currentTurn(d);
  turns.forEach((t, i) => {
    const html = discussTurnHtml(t, t === cur);
    let el = have.get(t.key);
    if (!el || drawn.get(el) !== html) {
      tpl.innerHTML = html;
      const fresh = tpl.content.firstElementChild!;
      if (el) patchTurn(el, fresh);
      else el = fresh;
      drawn.set(el, html);
    }
    if (list.children[i] !== el) list.insertBefore(el, list.children[i] ?? null);
  });
}

// ── Where a passage sits in the rendered article ─────────────────────────

/** Elements whose text is the reader's, not the page's: never matched. The
 *  hidden set is what the selection's own reading leaves out (P1b), so a
 *  passage read through a fact chip still matches. */
const SKIP = `button, script, style, svg, textarea, input, select, .${PEEK_CLASS}, ${DISCUSS_TEXT_HIDDEN}`;
/** The smallest block around a found passage, the fallback flash where the
 *  browser has no highlights. A `<details>` is never it: that is a whole fold. */
const BLOCK = "li, p, h1, h2, h3, h4, h5, h6, td, th, dt, dd, blockquote, pre, figure, summary, .callout, tr";
/** How many characters (white space dropped) of each end of the passage are matched. */
const KEY_CHARS = 48;

function compact(s: string): string {
  return s.replace(/\s+/g, "");
}

/** A passage found in the article: the text node it starts in, the range over
 *  exactly its text, and the smallest block holding all of it (null when that
 *  would be the article or a fold). */
export interface FoundPassage {
  node: Text;
  range: Range;
  block: Element | null;
}

/** The context a turn carries about where its passage was selected. */
export interface PassageContext {
  before?: string;
  after?: string;
}

function commonPrefix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

function commonSuffix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

/** The text the article walk reads from `range` (the reader's controls and
 *  hidden additions left out), so a passage kept as the reader saw it is
 *  searched as {@link findPassage} reads the page. */
export function renderedPassageText(range: Range): string {
  const root = range.commonAncestorContainer;
  const parts: string[] = [];
  const take = (n: Text) => {
    if (n.parentElement?.closest(SKIP) || !range.intersectsNode(n)) return;
    const a = n === range.startContainer ? range.startOffset : 0;
    const b = n === range.endContainer ? range.endOffset : n.data.length;
    parts.push(n.data.slice(a, b));
  };
  if (root.nodeType === 3) take(root as Text);
  else {
    const walker = (root.ownerDocument ?? (root as Document)).createTreeWalker(root, 4);
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) take(n);
  }
  return parts.join(" ");
}

/**
 * The reader's selection behind a passage turn, kept for the chip: its
 * boundaries through weak references, so an article the reader re-rendered is
 * not held alive by it (a kept `Range` pins its whole detached tree), and the
 * text it covered as rendered, which finds the passage after a re-render.
 */
export interface DiscussAnchor {
  start: WeakRef<Node> | null;
  startOffset: number;
  end: WeakRef<Node> | null;
  endOffset: number;
  rendered: string;
}

export function keepAnchor(range: Range): DiscussAnchor {
  return { start: new WeakRef(range.startContainer), startOffset: range.startOffset, end: new WeakRef(range.endContainer), endOffset: range.endOffset, rendered: renderedPassageText(range) };
}

/** Split `text` at `offset` (something goes in there) and move each kept
 *  anchor's boundary past the split onto the new node, so the kept selection
 *  stays the reader's selection. Returns the new node. */
export function splitTextKeepingAnchors(text: Text, offset: number, anchors: Iterable<DiscussAnchor>): Text {
  const rest = text.splitText(offset);
  for (const a of anchors) {
    if (a.start?.deref() === text && a.startOffset > offset) [a.start, a.startOffset] = [new WeakRef(rest), a.startOffset - offset];
    if (a.end?.deref() === text && a.endOffset > offset) [a.end, a.endOffset] = [new WeakRef(rest), a.endOffset - offset];
  }
  return rest;
}

/** The kept selection as a range, while it is still in `article` over the
 *  same text; else null, and the anchor lets go of its boundaries for good. */
export function anchorRange(anchor: DiscussAnchor, article: Element): Range | null {
  const s = anchor.start?.deref();
  const e = anchor.end?.deref();
  if (s && e && article.contains(s) && article.contains(e)) {
    try {
      const r = article.ownerDocument.createRange();
      r.setStart(s, anchor.startOffset);
      r.setEnd(e, anchor.endOffset);
      if (compact(renderedPassageText(r)) === compact(anchor.rendered)) return r;
    } catch {
      /* an offset past a node edited since: not the selection any more */
    }
  }
  anchor.start = anchor.end = null;
  return null;
}

/** Every copy of `selection` in `article` (see {@link findPassage}), each
 *  turned into a range on demand and scored against a context on demand. */
interface PassageCopies {
  hits: { from: number; to: number }[];
  range(h: { from: number; to: number }): Range;
  /** How long each copy's surroundings match `before` (its end) and `after`
   *  (its start), and how long those surroundings are (`nb`, `na`: shorter
   *  than the context's bound only at the article's edge). */
  scores(before: string, after: string): { b: number; a: number; nb: number; na: number }[];
}

function passageCopies(article: Element, selection: string): PassageCopies | null {
  const want = compact(selection);
  if (!want) return null;
  const head = want.slice(0, KEY_CHARS);
  const tail = want.slice(-Math.min(KEY_CHARS, want.length));
  const doc = article.ownerDocument;
  // 4 = NodeFilter.SHOW_TEXT, spelled out so the helper needs no global.
  const walker = doc.createTreeWalker(article, 4);
  const nodes: { node: Text; at: number }[] = [];
  let text = "";
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    if (n.parentElement?.closest(SKIP)) continue;
    const c = compact(n.data);
    if (!c) continue;
    nodes.push({ node: n, at: text.length });
    text += c;
  }
  const hits: { from: number; to: number }[] = [];
  for (let i = text.indexOf(head); i !== -1; i = text.indexOf(head, i + 1)) {
    const j = text.indexOf(tail, i + Math.max(0, want.length - tail.length));
    if (j === -1 || j - i > want.length * 2 + KEY_CHARS) continue;
    hits.push({ from: i, to: j + tail.length });
  }
  if (hits.length === 0) return null;
  // A compact index to the text node and offset of that character. The node
  // is found by binary search: this runs twice per copy, and a page can hold
  // a short passage hundreds of times.
  const at = (c: number): { node: Text; offset: number } => {
    let lo = 0;
    let hi = nodes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (nodes[mid]!.at <= c) lo = mid;
      else hi = mid - 1;
    }
    const { node, at: base } = nodes[lo]!;
    let seen = base;
    for (let o = 0; o < node.data.length; o++) {
      if (/\s/.test(node.data[o]!)) continue;
      if (seen === c) return { node, offset: o };
      seen++;
    }
    return { node, offset: node.data.length };
  };
  return {
    hits,
    range(h) {
      const a = at(h.from);
      const b = at(h.to - 1);
      const r = doc.createRange();
      r.setStart(a.node, a.offset);
      r.setEnd(b.node, b.offset + 1);
      return r;
    },
    scores(before, after) {
      // Each copy's surroundings are read as the turn's `before`/`after` were
      // (the context reading, which leaves out every reader-only element), not
      // as the match above reads the page: a Fold's «Details» label or a caption
      // next to the selected copy must not cost it the match. The article is
      // read once, and each copy's surroundings are slices of that reading, at
      // most `HANDOFF_CONTEXT_MAX` characters a side, as `before`/`after` are.
      const reading = discussReading(article);
      return hits.map((h) => {
        const a = at(h.from);
        const b = at(h.to - 1);
        const s = reading.at(a.node, a.offset);
        const e = reading.at(b.node, b.offset + 1);
        if (s === null || e === null) return { b: 0, a: 0, nb: 0, na: 0 };
        const side = { b: compact(reading.text.slice(Math.max(0, s - HANDOFF_CONTEXT_MAX), s)), a: compact(reading.text.slice(e, e + HANDOFF_CONTEXT_MAX)) };
        return { b: commonSuffix(side.b, before), a: commonPrefix(side.a, after), nb: side.b.length, na: side.a.length };
      });
    },
  };
}

function foundAt(article: Element, range: Range): FoundPassage {
  const common = range.commonAncestorContainer;
  const holder = (common.nodeType === 1 ? (common as Element) : common.parentElement)?.closest(`${BLOCK}, details`) ?? null;
  const block = holder && holder.tagName !== "DETAILS" && article.contains(holder) && holder !== article ? holder : null;
  return { node: range.startContainer as Text, range, block };
}

/**
 * Find the passage `selection` in `article` as it is rendered now. White
 * space is ignored (a selection across list items reads with newlines the DOM
 * does not hold), so is text inside the reader's own controls. Both ends must
 * be there, in order, within the passage's length again: an edited passage
 * whose first words survive elsewhere does not count. When the text occurs
 * more than once, `context` (the turn's `before`/`after`) picks the copy whose
 * surroundings match it longest; a tie, or no context, is the first copy in
 * page order. Null when it is not in the page.
 */
export function findPassage(article: Element, selection: string, context?: PassageContext | null): FoundPassage | null {
  const picked = pickPassage(article, selection, context);
  return picked ? picked.found : null;
}

/** {@link findPassage}'s pick with how well it was told apart: `copies` on
 *  the page, the winner's context `score` and the `runnerUp`'s (0 with one
 *  copy), and `most`, the characters the context could match at best. */
interface PickedPassage {
  found: FoundPassage;
  copies: number;
  score: number;
  runnerUp: number;
  most: number;
  /** The winner's score on each side (`b` its text before, `a` after) and
   *  that text's length (`nb`, `na`); scored for a lone copy too when asked. */
  sides: { b: number; a: number; nb: number; na: number };
  /** The context's own length on each side (white space dropped). */
  wants: { b: number; a: number };
}

function pickPassage(article: Element, selection: string, context?: PassageContext | null, scoreLone = false): PickedPassage | null {
  const copies = passageCopies(article, selection);
  if (!copies) return null;
  let hit = copies.hits[0]!;
  const before = compact(context?.before ?? "");
  const after = compact(context?.after ?? "");
  let best = 0;
  let runnerUp = 0;
  let sides = { b: 0, a: 0, nb: 0, na: 0 };
  // A lone copy is scored only for the placing bar: the chip's search builds no context reading for it.
  if ((before || after) && (copies.hits.length > 1 || scoreLone)) {
    copies.scores(before, after).forEach((sc, i) => {
      const s = sc.b + sc.a;
      if (s > best) [runnerUp, best, hit, sides] = [best, s, copies.hits[i]!, sc];
      else if (s > runnerUp) runnerUp = s;
    });
  }
  return { found: foundAt(article, copies.range(hit)), copies: copies.hits.length, score: best, runnerUp, most: before.length + after.length, sides, wants: { b: before.length, a: after.length } };
}

/**
 * The bar a {@link pickPassage} result must pass to be a placed passage
 * (Discuss v3 P5). With no context (a turn from before P2): its words stand
 * once on the page. With context: the picked copy scores best alone, and on
 * EACH side matches at least {@link SAME_PASSAGE_CHARS} characters of the
 * context, or all of a shorter side that reached the page's edge where the
 * copy's own side reaches it too, as `findSamePassage` requires of the held
 * passage; a lone copy too. One side
 * is not enough: a word inside a longer repeated phrase (`repos/melosys-…`)
 * shares 16 characters on one side with another copy, and with its own copy
 * edited away it landed there in 116 of 1,200 real-page cases (the P5
 * placement sweep). `findPassage` never declines (no context gives the first
 * copy, one matching character picks a copy), so anything below the bar is
 * no place (D10: never a guessed place).
 *
 * `cutSides` (an applied edit's stored place): the write stops its context at
 * a fence, a component tag or frontmatter, so a short side there is not the
 * page's edge. Such a side counts when it matches whole and the OTHER side
 * matches all of its own context, at least {@link SAME_PASSAGE_CHARS}: never
 * two short sides. Fix round 1 batch 4's sweep of edits next to a zone: 17 of
 * 1,014 placed before it, 852 after; the other side at only 16 characters put
 * 5 more edited-away copies on a twin, all of it none more.
 */
function placedPick(p: PickedPassage | null, cutSides = false): FoundPassage | null {
  if (!p) return null;
  if (p.wants.b + p.wants.a === 0) return p.copies === 1 ? p.found : null;
  if (p.score <= p.runnerUp) return null;
  const { b, a, nb, na } = p.sides;
  const side = (got: number, want: number, have: number) => got >= SAME_PASSAGE_CHARS || (want < SAME_PASSAGE_CHARS && got === want && have === want);
  if (side(b, p.wants.b, nb) && side(a, p.wants.a, na)) return p.found;
  if (!cutSides) return null;
  const cut = (got: number, want: number) => want < SAME_PASSAGE_CHARS && got === want;
  const whole = (got: number, want: number) => want >= SAME_PASSAGE_CHARS && got === want;
  return (cut(b, p.wants.b) && whole(a, p.wants.a)) || (whole(b, p.wants.b) && cut(a, p.wants.a)) ? p.found : null;
}

/** {@link findPassage} under {@link placedPick}'s bar, or null. */
export function findPassagePlaced(article: Element, selection: string, context?: PassageContext | null): FoundPassage | null {
  return placedPick(pickPassage(article, selection, context, true));
}

/** Where an applied edit's new text stands ({@link appliedEditTarget}'s
 *  reading), under {@link placedPick}'s bar with its sides cut at zones: the
 *  place after a reload. */
export function appliedEditPlaced(article: Element, p: DiscussEditPlace): FoundPassage | null {
  const r = editWords(p.beforeCtx, p.after, p.afterCtx);
  if (!r.text.trim()) return null;
  return placedPick(pickPassage(article, r.text, { before: r.before, after: r.after }, true), true);
}

/** What places an Explained group (Discuss v3 P5): its first turn's passage
 *  and held passage, and the place its newest applied edit stored. */
export interface ExplainedPlaceSource {
  passage: DiscussPassage | null;
  held: HeldPassage | null;
  applied: DiscussEditPlace | null;
  /** `applied` is the session's own Apply (its preview, no stored place):
   *  placed by the card's call ({@link appliedEditTarget}), not the bar. */
  appliedFresh?: boolean;
}

/**
 * Where a group's passage stands in the page as rendered now, or null (the
 * D10 row: no mark, no card). In order: the held passage where it was
 * (`findSamePassage`, what puts a card back after a render; `root` is the
 * pane it was held in); the stored selection with its `before`/`after`
 * under {@link placedPick}'s bar (a turn from before P2 stored no context, so
 * it is placed only where its words stand once); then the new text of the
 * group's newest applied edit, under the same bar (right after the session's
 * own Apply, the card's call instead, so mark and card agree). Never `location`: it
 * holds source line numbers, which the rendered page does not carry.
 */
export function placeExplained(root: Element, article: Element, g: ExplainedPlaceSource): FoundPassage | null {
  if (g.held) {
    const f = findSamePassage(root, g.held);
    if (f) return f;
  }
  if (g.passage) {
    const f = findPassagePlaced(article, g.passage.selection, g.passage);
    if (f) return f;
  }
  if (!g.applied || !g.applied.after.trim()) return null;
  return g.appliedFresh ? appliedEditTarget(article, g.applied) : appliedEditPlaced(article, g.applied);
}

/** How many characters (white space dropped) of each side of a passage's
 *  held surroundings must still be next to a copy for it to be the same
 *  passage (a side shorter than this, which reached the root's edge, must
 *  match whole and still reach it). */
export const SAME_PASSAGE_CHARS = 16;
/** How many characters (white space dropped) of each side are held: the
 *  copy matching more of them wins. */
export const SAME_PASSAGE_WINDOW = 200;

/**
 * A passage as the selection menu holds it for a render of its page: its text
 * as the copy walk reads it, and the text around that copy, read in DOM order
 * by the same walk (white space dropped, the reader's additions and redraws
 * left out), so a copy found after the render is scored exactly as the held
 * one was read. Not the turn's `before`/`after`: those are in authored order
 * (a DecisionLog newest first reads otherwise) and need text-node ends.
 */
export interface HeldPassage {
  passage: string;
  before: string;
  after: string;
  /** Where the copy started in the walk's text: the tie-break. */
  at: number;
}

/** The text around copies, in DOM order: the copy walk's nodes, without
 *  {@link DISCUSS_TEXT_SKIP} (reader additions, a mermaid fence the client
 *  redraws), white space dropped. `at` maps a copy's boundary into it. */
function domReading(root: Element): { text: string; at(node: Node, offset: number): number | null } {
  const place = new Map<Node, { from: number; usable: boolean }>();
  let text = "";
  const walker = root.ownerDocument.createTreeWalker(root, 4);
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const el = n.parentElement;
    if (el?.closest(SKIP)) continue;
    const usable = !el?.closest(DISCUSS_TEXT_SKIP);
    place.set(n, { from: text.length, usable });
    if (usable) text += compact(n.data);
  }
  return {
    text,
    at(node, offset) {
      const p = place.get(node);
      if (!p) return null;
      return p.usable ? p.from + compact((node as Text).data.slice(0, offset)).length : p.from;
    },
  };
}

/**
 * Hold the passage `range` selects in `root` (see {@link HeldPassage}): the
 * copy the walk finds inside the range, so a range ending on an element
 * boundary (a triple-click) is read as its text. Null when the walk finds no
 * copy there (a diagram's or a control's text): such a card has no place to
 * come back to.
 */
export function holdPassage(root: Element, range: Range): HeldPassage | null {
  const passage = renderedPassageText(range);
  const copies = passageCopies(root, passage);
  if (!copies) return null;
  // 0 = START_TO_START, 2 = END_TO_END, spelled out so the helper needs no global.
  // A range a render has taken out of `root` is in another tree: it holds no copy.
  const inside = (r: Range) => {
    try {
      return range.compareBoundaryPoints(0, r) <= 0 && range.compareBoundaryPoints(2, r) >= 0;
    } catch {
      return false;
    }
  };
  const hit = copies.hits.find((h) => inside(copies.range(h)));
  if (!hit) return null;
  const reading = domReading(root);
  const r = copies.range(hit);
  const s = reading.at(r.startContainer, r.startOffset);
  const e = reading.at(r.endContainer, r.endOffset);
  if (s === null || e === null) return null;
  return { passage, before: reading.text.slice(Math.max(0, s - SAME_PASSAGE_WINDOW), s), after: reading.text.slice(e, e + SAME_PASSAGE_WINDOW), at: hit.from };
}

/**
 * The held passage where it was, or null. A copy counts when, on each side,
 * at least {@link SAME_PASSAGE_CHARS} characters of its surroundings match the
 * held ones, or the held side is shorter (it reached the root's edge) and the
 * copy's side is that same text, whole. Of those copies the one matching the
 * most held characters wins; on a tie the one nearest where the held copy
 * started, then the first. A copy that only shares the words, with other text
 * around it, is not the passage.
 */
export function findSamePassage(root: Element, held: HeldPassage): FoundPassage | null {
  const copies = passageCopies(root, held.passage);
  if (!copies) return null;
  const reading = domReading(root);
  const side = (got: string, want: string, n: number) => n >= SAME_PASSAGE_CHARS || (n === want.length && got.length === want.length);
  let hit: { from: number; to: number } | null = null;
  let best = -1;
  let near = Infinity;
  for (const h of copies.hits) {
    const r = copies.range(h);
    const s = reading.at(r.startContainer, r.startOffset);
    const e = reading.at(r.endContainer, r.endOffset);
    if (s === null || e === null) continue;
    const before = reading.text.slice(Math.max(0, s - SAME_PASSAGE_WINDOW), s);
    const after = reading.text.slice(e, e + SAME_PASSAGE_WINDOW);
    const b = commonSuffix(before, held.before);
    const a = commonPrefix(after, held.after);
    if (!side(before, held.before, b) || !side(after, held.after, a)) continue;
    const d = Math.abs(h.from - held.at);
    if (b + a > best || (b + a === best && d < near)) [best, near, hit] = [b + a, d, h];
  }
  return hit ? foundAt(root, copies.range(hit)) : null;
}

// ── The article mark on the text a proposed edit replaces ────────────────

/** What «Change the wording» puts in the follow-up box. */
export const DISCUSS_REWORD_PROMPT = "Propose another wording for that edit, for the same passage: ";

/** The follow-up box after «Change the wording»: the prompt, and behind it
 *  whatever the reader had typed (a draft is never dropped). A box that
 *  already starts with the prompt, its trailing space edited or not, is kept. */
export function rewordDraft(current: string): string {
  if (!current.trim()) return DISCUSS_REWORD_PROMPT;
  return startsWithRewordPrompt(current) ? current : DISCUSS_REWORD_PROMPT + current;
}

/** Whether the box still starts with «Change the wording»'s prompt (its
 *  trailing space edited or not): a card's Edit-turn mark holds only then. */
export function startsWithRewordPrompt(text: string): boolean {
  return text.trimStart().startsWith(DISCUSS_REWORD_PROMPT.trimEnd());
}

/** One line's inline markdown as the reader shows it: a code span's text
 *  literal (markup inside it stays), an autolink as its URL (or its label in
 *  `<url|label>`), tags out, an image's alt, a wiki link's or link's label,
 *  bold, strike and single emphasis markers out. */
function inlineWords(line: string): string {
  const code: string[] = [];
  // \u0000 n \u0000 holds code span n while the rest is read; no rule below matches it.
  const held = line.replace(/(`+)([^`\n]|[^`\n][\s\S]*?[^`\n])\1(?!`)/g, (_m, _t, body: string) => `\u0000${code.push(body) - 1}\u0000`);
  return held
    .replace(/<(https?:\/\/[^|>\s]+)\|([^>\n]+)>/g, "$2")
    .replace(/<(https?:\/\/[^>\s]+)>/g, "$1")
    .replace(/<\/?[A-Za-z][^>\n]*>/g, "")
    .replace(/!\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/\[\[(?:[^\]|\n]*\|)?([^\]\n]*)\]\]/g, "$1")
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/\*\*|~~/g, "")
    .replace(/(^|[^\w*])[*_]([^*_\n]+?)[*_](?=[^\w*]|$)/g, "$1$2")
    .replace(/\u0000(\d+)\u0000/g, (_m, n: string) => code[Number(n)] ?? "");
}

/**
 * Markdown as the reader shows its words, roughly: block markers (headings,
 * bullets, quotes, callouts, table pipes, fence lines) and tags out, inline
 * markup read by {@link inlineWords}; a fenced block's lines are kept as
 * written. Enough to find a passage and score its surroundings, where white
 * space is ignored; the route's `markText` is the fallback.
 */
// `editWords`'s marks against the line rules (class check, fix round 3). Every
// rule below reads `raw`, the line with its marks taken off; the marks go back
// by their offset in `raw` afterwards:
// - fence open/close, separator row: tested on `raw`; the line is dropped and
//   keeps all its marks, in order. A line inside a fence is kept as written.
// - BLOCK_MARKER_RULES (order pinned by a test): measured on `raw`; a mark at
//   or before the cut goes ahead of the text.
// - table-row test and cell split: on the clean rest; a mark joins the cell
//   whose span holds its offset (at a pipe: the cell before it).
// - inlineWords then reads each piece WITH its marks (round 1: a cut inside a
//   link label or emphasis must survive). Its one anchored rule, emphasis,
//   tests `^`/`$`; a mark at the piece's edge matches `[^\w*]` wherever the
//   anchor did, so the result is the same.
export function markdownWords(md: string): string {
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of md.replace(/\r\n?/g, "\n").split("\n")) {
    const marks = line.replace(/[^\uE000\uE001]/g, "");
    const raw = marks ? line.replace(/[\uE000\uE001]/g, "") : line;
    const open = /^\s*(`{3,}|~{3,})/.exec(raw);
    if (fence !== null) {
      if (open && open[1]![0] === fence[0] && open[1]!.length >= fence.length && !raw.trim().slice(open[1]!.length).trim()) {
        fence = null;
        if (marks) out.push(marks);
      } else out.push(line);
      continue;
    }
    if (open) {
      fence = open[1]!;
      if (marks) out.push(marks);
      continue;
    }
    if (/^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(raw)) {
      if (marks) out.push(marks);
      continue;
    }
    let cut = 0;
    for (const rule of BLOCK_MARKER_RULES) cut += rule.exec(raw.slice(cut))?.[0].length ?? 0;
    const body = raw.slice(cut);
    // Each mark with its offset in `body`; one at or before the cut is `lead`.
    let lead = "";
    const placed: [number, string][] = [];
    for (let i = 0, at = 0; marks && i < line.length; i++) {
      const ch = line[i]!;
      if (ch !== EDIT_START && ch !== EDIT_END) at++;
      else if (at <= cut) lead += ch;
      else placed.push([at - cut, ch]);
    }
    // A table row: its cells read one by one, as the reader splits them (a pipe inside a code span too).
    const spans: [number, number][] = [];
    if (/^\s*\|/.test(body)) for (let from = 0, to; from <= body.length; from = to + 1) spans.push([from, (to = indexOrEnd(body, "|", from))]);
    else spans.push([0, body.length]);
    let next = 0;
    out.push(lead + spans.map(([from, to]) => {
      let piece = "";
      let at = from;
      for (; next < placed.length && placed[next]![0] <= to; next++) {
        piece += body.slice(at, placed[next]![0]) + placed[next]![1];
        at = placed[next]![0];
      }
      return inlineWords(piece + body.slice(at, to));
    }).join(" "));
  }
  return out.join("\n");
}

/** Where `ch` next stands in `s` from `from`, else the end of `s`. */
function indexOrEnd(s: string, ch: string, from: number): number {
  const i = s.indexOf(ch, from);
  return i === -1 ? s.length : i;
}

/** The block markers {@link markdownWords} takes off a line's front, in
 *  order: quotes, a callout, a heading, a bullet or number, a checkbox. */
const BLOCK_MARKER_RULES = [
  /^[ \t]*(?:>[ \t]?)+/,
  /^[ \t]*\[![\w-]+\][+-]?[ \t]*/,
  /^[ \t]*#{1,6}[ \t]+/,
  /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/,
  /^\[[ xX]\][ \t]+/,
];

/** What the mark needs from a preview. */
export interface EditMarkSource {
  before: string;
  beforeCtx: string;
  afterCtx: string;
  markText: string;
}

/** Where the text an edit replaces sits in the rendered article: its words
 *  read from `before` (so a heading edit, whose `markText` is empty, is
 *  found), else the route's `markText`; the copy picked by the edit's
 *  surroundings when the page shows that text more than once. */
export function editMarkTarget(article: Element, p: EditMarkSource): FoundPassage | null {
  const context = { before: markdownWords(p.beforeCtx), after: markdownWords(p.afterCtx) };
  for (const text of [markdownWords(p.before), p.markText]) {
    if (!text.trim()) continue;
    const found = findPassage(article, text, context);
    if (found) return found;
  }
  return null;
}

/** Where an applied edit's new text sits in the article rendered again after
 *  Apply: found as {@link editMarkTarget} finds the old text, by the new
 *  text's rendered words (its source carries code spans, emphasis and links
 *  the article does not show), the copy picked by the edit's surroundings,
 *  which the write left as they were. */
export function appliedEditTarget(article: Element, p: { after: string; beforeCtx: string; afterCtx: string }): FoundPassage | null {
  const r = editWords(p.beforeCtx, p.after, p.afterCtx);
  if (!r.text.trim()) return null;
  const picked = pickPassage(article, r.text, { before: r.before, after: r.after });
  if (!picked) return null;
  if (picked.copies === 1) return picked.found;
  // More than one copy: only one its surroundings tell apart (D10: never a
  // guessed place). Told apart = the best score alone, and at least
  // SAME_PASSAGE_CHARS of context, or all of it when it is shorter (page edge).
  const enough = Math.min(SAME_PASSAGE_CHARS, picked.most);
  return picked.score > picked.runnerUp && picked.score >= Math.max(1, enough) ? picked.found : null;
}

/** Marks the edit's two ends inside one markdown reading; private-use
 *  characters no inline rule matches. */
const EDIT_START = "\uE000";
const EDIT_END = "\uE001";

/**
 * An edit's new text and its stored surroundings as the reader shows their
 * words, read as ONE line of markdown and cut apart again: a cut inside a
 * link or wiki-link label, emphasis or a code span leaves `leaves [` before
 * and `](url) from` after, which read alone keep their markup and match no
 * copy's surroundings. Read apart only when a mark is lost (the cut inside a
 * link's URL or a tag) or the text already holds one.
 */
export function editWords(beforeCtx: string, text: string, afterCtx: string): { before: string; text: string; after: string } {
  const read = markdownWords(beforeCtx + EDIT_START + text + EDIT_END + afterCtx);
  const s = read.indexOf(EDIT_START);
  const e = read.indexOf(EDIT_END);
  if (s === -1 || e < s || read.indexOf(EDIT_START, s + 1) !== -1 || read.indexOf(EDIT_END, e + 1) !== -1) {
    return { before: markdownWords(beforeCtx), text: markdownWords(text), after: markdownWords(afterCtx) };
  }
  return { before: read.slice(0, s), text: read.slice(s + 1, e), after: read.slice(e + 1) };
}

/** The words a mark's range covers, as {@link findPassage} reads the page
 *  (white space and reader-only text out): what {@link editMarkHolds} compares. */
export function editMarkWords(range: Range): string {
  return compact(renderedPassageText(range));
}

/** A mark's range still covers the `words` it was found on, in `article`.
 *  A later enhancement that replaces a text node (the ref links'
 *  `replaceWith`) breaks it: a browser moves a boundary in the removed node
 *  onto the parent (the range collapses or covers other words), and a DOM
 *  that does not update ranges leaves it in the detached node. Either way
 *  the target is searched again. */
export function editMarkHolds(article: Element, range: Range, words: string): boolean {
  return article.contains(range.startContainer) && article.contains(range.endContainer) && editMarkWords(range) === words;
}

/** Open every closed `<details>` around `node` inside `article` (a `<Fold>`),
 *  so a highlight on text in it can be seen; the elements opened. */
export function openFoldsAround(article: Element, node: Node): Element[] {
  const opened: Element[] = [];
  for (let d = node.parentElement?.closest("details") ?? null; d && article.contains(d); d = d.parentElement?.closest("details") ?? null) {
    if (!d.hasAttribute("open")) {
      d.setAttribute("open", "");
      opened.push(d);
    }
  }
  return opened;
}
