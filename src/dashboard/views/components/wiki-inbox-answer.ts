/**
 * One decision card's answer POST (`POST /api/wiki/answers`), shared by the
 * inbox's one-card send (`wiki-work-inbox.ts`) and the Respond tab's «Take the
 * default» (mimir plan `muninn-wiki-status-loop`, PR 4), with the batch runner.
 * DOM-free; `fetch` is injected for tests.
 */

import { alreadyAnsweredOf, isVersionConflict } from "./wiki-answer-card-model.ts";
import { readWriteReply } from "./write-reply.ts";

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
  const ctl = opts.timeoutMs !== undefined ? new AbortController() : null;
  let fired = false;
  const timer = ctl ? setTimeout(() => ((fired = true), ctl.abort()), opts.timeoutMs) : null;
  try {
    const res = await (opts.fetchFn ?? fetch)("/api/wiki/answers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wiki: p.wiki, relPath: p.relPath, questionId: p.questionId, choice: p.choice, body: p.body, ...(p.questionHash ? { questionHash: p.questionHash } : {}) }),
      ...(ctl ? { signal: ctl.signal } : {}),
    });
    const data = await res.json().catch(() => null);
    return { status: res.status, data, timedOut: false };
  } catch {
    return { status: 0, data: null, timedOut: fired };
  } finally {
    if (timer) clearTimeout(timer);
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

// ── Take the default (PR 4) ────────────────────────────────────────────
export interface BatchCard {
  relPath: string;
  id: string;
  recommendation: string | null;
  questionHash?: string;
}

export type BatchResult = { card: BatchCard; kind: AnswerOutcome["kind"] | "not-sent"; text: string };

/** Each answer waits at most this long (the Status tab's request bound). */
export const BATCH_ANSWER_TIMEOUT_MS = 30_000;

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
      return o.timedOut ? `${card.id}: no answer within ${BATCH_ANSWER_TIMEOUT_MS / 1000} s, it may have been saved` : `${card.id}: the reply was lost, it may or may not have been saved`;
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
