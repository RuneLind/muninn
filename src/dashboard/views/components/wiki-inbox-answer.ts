/**
 * One decision card's answer POST (`POST /api/wiki/answers`), shared by the
 * inbox's one-card send (`wiki-work-inbox.ts`) and the Respond tab's «Take the
 * default» (mimir plan `muninn-wiki-status-loop`, PR 4), with the batch runner.
 * DOM-free; `fetch` is injected for tests. What a card says after a lost reply is
 * here too: {@link lostText} until a read settles it, {@link readLost} at each good read.
 */

import { alreadyAnsweredOf, isVersionConflict } from "./wiki-answer-card-model.ts";
import { QUESTION_NOT_SURE } from "../../../format/question.ts";
import { readWriteReply, REPLY_TIMEOUT_MS } from "./write-reply.ts";

export interface AnswerPost {
  wiki: string;
  relPath: string;
  questionId: string;
  choice: string | null;
  body: string;
  questionHash?: string;
}

export interface AnswerReply {
  /** 0 when the server did not answer. */
  status: number;
  data: unknown;
  /** No answer within the bound: the server may still have saved it. */
  timedOut: boolean;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export async function postInboxAnswer(p: AnswerPost, opts: { timeoutMs?: number; fetchFn?: Fetch } = {}): Promise<AnswerReply> {
  const signal = AbortSignal.timeout(opts.timeoutMs ?? REPLY_TIMEOUT_MS);
  try {
    const res = await (opts.fetchFn ?? fetch)("/api/wiki/answers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wiki: p.wiki, relPath: p.relPath, questionId: p.questionId, choice: p.choice, body: p.body, ...(p.questionHash ? { questionHash: p.questionHash } : {}) }),
      signal,
    });
    const data = await res.json().catch(() => null);
    return { status: res.status, data, timedOut: false };
  } catch {
    return { status: 0, data: null, timedOut: signal.aborted };
  }
}

export type AnswerOutcome =
  | { kind: "answered" }
  /** 409 question_changed: the wording moved after the inbox loaded. */
  | { kind: "reworded" }
  /** The viewer already has a live answer (409 already answered or a version conflict). */
  | { kind: "already" }
  /** No reply of muninn's own (`write-reply.ts`): the answer may have been saved. */
  | { kind: "unknown"; timedOut: boolean }
  | { kind: "failed"; error: string };

export function answerOutcome(r: AnswerReply): AnswerOutcome {
  const { status, data } = r;
  if (r.timedOut) return { kind: "unknown", timedOut: true };
  if (status === 409 && !!data && typeof data === "object" && (data as { code?: unknown }).code === "question_changed") return { kind: "reworded" };
  if (alreadyAnsweredOf(status, data) || isVersionConflict(status, data)) return { kind: "already" };
  const said = readWriteReply(status, data);
  if (said.kind === "ok") return { kind: "answered" };
  return said.kind === "refused" ? { kind: "failed", error: said.error } : { kind: "unknown", timedOut: false };
}

// ── A write whose reply was lost ───────────────────────────────────────
/** An answer as it was sent, with the note field and the letter it was sent from: a package card's own-mix line stays out of `body`. */
export interface SentAnswer {
  choice: string | null;
  body: string;
  note: string;
  picked?: string;
}

/** What a card says about its write: a batch result's kind and words, `page` when they send the reader to the page. */
export interface Said {
  kind: "answered" | "already" | "failed" | "unknown";
  text: string;
  page: boolean;
}

/** A card with a write whose reply was lost, until the stored answer or muninn's own yes ends it. */
export interface LostWrite {
  id: string;
  relPath: string;
  /** Every answer sent since, the refused ones too; null for a close. */
  tries: SentAnswer[] | null;
  /** Muninn's refusal of the newest try. */
  refused: string;
  /** Good reads that showed nothing of it. */
  none: number;
  /** What the newest good read made of it; null until one does. */
  said: Said | null;
}

/** The words while no read has settled it. `over`: the reads are used up. */
export function lostText({ id, tries, refused }: LostWrite, over: boolean): string {
  const [what, done] = tries ? [`your answer to ${id}`, "saved"] : [id, "closed"];
  return (
    (refused ? `${refused} The reply to an earlier try was lost` : "The reply was lost") +
    (over ? ` and the inbox could not be read: whether ${what} was ${done} is not known. ↻ on the Respond tab reads it again.` : `: ${what} may or may not have been ${done}. Reading the inbox again…`)
  );
}

const named = (choice: string | null) => (choice === null ? "a text" : choice === QUESTION_NOT_SURE ? "Not sure" : choice);

/**
 * What a good read sent after the last try makes of it. `card` is null when the
 * inbox no longer holds it, `form` true where it can be answered (or closed)
 * there. Null: read again, for a slow save can land after a read, so one that
 * shows nothing counts from the second on, or when it is the `last`.
 */
export function readLost(l: LostWrite, card: { answer?: { choice: string | null; body: string }; form: boolean } | null, picked: string, last: boolean): Said | null {
  const { id, tries } = l;
  if (!card) return { kind: "unknown", text: `${id} has left the inbox: its page shows whether ${tries ? "your answer was saved" : "it was closed"}.`, page: true };
  const held = tries && card.answer;
  if (held) {
    const same = tries.filter((t) => isStored(t, held));
    if (!same.length) {
      const which = `${named(held.choice)}${held.choice !== null && held.choice === tries.at(-1)!.choice ? ", with another text" : ""}`;
      return { kind: "already", text: `${id} holds a different answer from you (${which}) than the one you sent: change it on the page.`, page: true };
    }
    // A letter picked or sent after the answer that was saved, unless it was picked already when that one was sent.
    const other = [picked, tries.at(-1)!.choice].find((x) => x && x !== held.choice && !same.some((t) => t.picked === x));
    return { kind: "answered", text: other ? `Your answer to ${id} was saved (${named(held.choice)}). ${named(other)} was not: change it on the page.` : `Your answer to ${id} was saved.`, page: !!other };
  }
  if (!last && l.none === 0) return null;
  const text = tries
    ? `The inbox shows no answer from you on ${id}: ${card.form ? "answer again" : "answer it on the page"}.`
    : `${id} is still open on the page${card.form ? ": close it again" : ", and the inbox no longer offers to close it"}.`;
  return { kind: "failed", text: l.refused ? `${l.refused} ${text}` : text, page: !card.form };
}

/** The route stores a text of only white space as none. */
export function isStored(sent: Pick<SentAnswer, "choice" | "body">, held: { choice: string | null; body: string }): boolean {
  return held.choice === sent.choice && held.body === (sent.body.trim() ? sent.body : "");
}

// ── Take the default (PR 4) ────────────────────────────────────────────
export interface BatchCard {
  relPath: string;
  id: string;
  recommendation: string | null;
  questionHash?: string;
}

export type BatchResult = { card: BatchCard; kind: AnswerOutcome["kind"] | "not-sent"; text: string };

/** What a result says on its row; `o` null for a card that was not sent. */
export function batchResultText(card: BatchCard, o: AnswerOutcome | null, hasNote = false): string {
  if (!o) return `${card.id}: not sent${hasNote ? ", it has a note you have not sent" : ""}`;
  switch (o.kind) {
    case "answered":
      return `${card.id}: answered ${card.recommendation}`;
    case "reworded":
      return `${card.id}: not answered, the wording changed after the inbox loaded`;
    case "already":
      return `${card.id}: not answered, it already has your answer`;
    case "unknown":
      return o.timedOut ? `${card.id}: no answer within ${REPLY_TIMEOUT_MS / 1000} s, it may have been saved` : `${card.id}: the reply was lost, it may or may not have been saved`;
    case "failed":
      return `${card.id}: not answered, ${o.error}`;
  }
}

/**
 * Send each card's recommended choice, one at a time, in the given order.
 * A reply that was lost (`unknown`) or a 403 stops the run: every card after it
 * is «not sent». Any other failure is that card's alone and the run goes on. A
 * card that `hasNote` when its turn comes is left for the reader to answer.
 * `onStep` sees each result as it lands.
 */
export async function runDefaultBatch(
  wiki: string,
  cards: readonly BatchCard[],
  post: (p: AnswerPost) => Promise<AnswerReply>,
  onStep: (results: readonly BatchResult[]) => void = () => {},
  hasNote: (card: BatchCard) => boolean = () => false,
): Promise<BatchResult[]> {
  const results: BatchResult[] = [];
  let stopped = false;
  for (const card of cards) {
    const held = hasNote(card);
    if (stopped || held || !card.recommendation) {
      results.push({ card, kind: "not-sent", text: batchResultText(card, null, held) });
      continue;
    }
    const reply = await post({ wiki, relPath: card.relPath, questionId: card.id, choice: card.recommendation, body: "", ...(card.questionHash ? { questionHash: card.questionHash } : {}) });
    const o = answerOutcome(reply);
    results.push({ card, kind: o.kind, text: batchResultText(card, o) });
    if (o.kind === "unknown" || reply.status === 403) stopped = true;
    onStep(results);
  }
  onStep(results);
  return results;
}
