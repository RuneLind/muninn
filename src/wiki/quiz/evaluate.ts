/**
 * Which quiz questions a viewer gets, and in which view (plan muninn-fag-quiz,
 * P1). Pure but for the page reader it is handed.
 *
 * Øv shows a question only when all of these hold:
 *  - `confirmed.hash` equals its current hash (D8);
 *  - the bank holds no `objection:` on that hash (D8);
 *  - no `fag` member's `feil` or `bred` is stored on that hash (D8, P2): the
 *    caller passes those as `storedObjections`, keyed by {@link quizVerdictKey};
 *  - its `rests_on` page is published and the quote still occurs in it under
 *    D5's normal form; otherwise it shows in Kontroll as «siden er endret»;
 *  - it is not a «fag must decide» question (D3, D5).
 *
 * A viewer in no answer group gets the Øv set. A member of any group gets
 * every question in Kontroll, whatever its `audience` (D12), plus the Øv set.
 * Only `fag` verdicts confirm or block a question (D8); other verdicts advise.
 */
import type { QuizQuestion } from "./bank.ts";
import { quoteOccurs } from "./normalise.ts";
import { FAG_GROUP } from "../../format/question.ts";
import { unpublishedPageReason } from "./read.ts";
import type { QuizOthers } from "./others.ts";

/** A question's state, one word, first match wins in this order. */
export type QuizStatus =
  /** «fag must decide»: no key yet. */
  | "fag-decides"
  /** The `rests_on` page is gone, unpublished, or no longer holds the quote. */
  | "page-changed"
  /** The bank holds an `objection:` on the current hash, or a `fag` member's
   *  `feil`/`bred` is stored on it. */
  | "objection"
  /** `confirmed:` names another hash: the question changed since fag confirmed it. */
  | "stale"
  /** Not confirmed yet. */
  | "draft"
  /** Confirmed on its current hash: Øv shows it. */
  | "confirmed";

export interface QuizQuestionState {
  status: QuizStatus;
  /** Øv may show it: exactly `status === "confirmed"`. */
  ov: boolean;
}

/** `page` → its body, or null when missing. */
export type RestsOnReader = (page: string) => Promise<string | null>;

/** The group whose verdicts confirm and object (D8). */
export const QUIZ_CONFIRMING_GROUP = FAG_GROUP;

/** A question version's key: bank file, id and hash (lowercased). */
export function quizVerdictKey(file: string, id: string, hash: string): string {
  return `${file}#${id}@${hash.toLowerCase()}`;
}

/** Each question's status. The pages are read once each. `storedObjections`:
 *  the {@link quizVerdictKey}s with a `fag` member's stored `feil`/`bred`. */
export async function evaluateQuiz(
  questions: readonly QuizQuestion[],
  readPage: RestsOnReader,
  storedObjections: ReadonlySet<string> = new Set(),
): Promise<Map<QuizQuestion, QuizQuestionState>> {
  const pages = new Map<string, Promise<string | null>>();
  const pageOf = (p: string) => {
    let hit = pages.get(p);
    if (!hit) pages.set(p, (hit = unpublishedPageReason(p) === null ? readPage(p) : Promise.resolve(null)));
    return hit;
  };
  const out = new Map<QuizQuestion, QuizQuestionState>();
  for (const q of questions) {
    const body = await pageOf(q.restsOn.page);
    const status: QuizStatus = q.fagDecides
      ? "fag-decides"
      : body === null || !quoteOccurs(q.restsOn.quote, body)
        ? "page-changed"
        : q.objection?.hash === q.hash || storedObjections.has(quizVerdictKey(q.file, q.id, q.hash))
          ? "objection"
          : q.confirmed && q.confirmed.hash !== q.hash
            ? "stale"
            : q.confirmed
              ? "confirmed"
              : "draft";
    out.set(q, { status, ov: status === "confirmed" });
  }
  return out;
}

/** What the GET sends for one question. `file`+`id`+`hash` name it for the verdict POST. */
export interface QuizQuestionView {
  file: string;
  id: string;
  topic: string;
  audience: string;
  question: string;
  options: { text: string; right: boolean; note?: string }[];
  fagDecides: boolean;
  explanation: string;
  confluence: QuizQuestion["confluence"];
  sources: QuizQuestion["sources"];
  codeNote?: string;
  restsOn: { page: string; quote: string };
  hash: string;
  status: QuizStatus;
  /** In the Øv set. */
  ov: boolean;
  /** In this viewer's Kontroll set. */
  kontroll: boolean;
  /** The viewer's own saved verdict on this hash (P2), on a Kontroll question. */
  mine?: { verdict: string; option: number | null; comment: string; savedAt: number; revision: number };
  /** The viewer saved a verdict on an earlier version of this question only. */
  mineEarlier?: boolean;
  /** D13: the other members' rows on this hash, to a group member only; absent when there are none. */
  others?: QuizOthers;
}

/** The questions this viewer gets, in bank order. `groups`: the viewer's
 *  answer groups (`viewerGroupKeys`), empty for a viewer in none. */
export function questionsForViewer(
  questions: readonly QuizQuestion[],
  states: ReadonlyMap<QuizQuestion, QuizQuestionState>,
  groups: readonly string[],
): QuizQuestionView[] {
  const out: QuizQuestionView[] = [];
  for (const q of questions) {
    const s = states.get(q);
    if (!s) continue;
    const kontroll = groups.length > 0; // D12
    if (!s.ov && !kontroll) continue;
    out.push({
      file: q.file,
      id: q.id,
      topic: q.topic,
      audience: q.audience,
      question: q.question,
      options: q.options,
      fagDecides: q.fagDecides,
      explanation: q.explanation,
      confluence: q.confluence,
      sources: q.sources,
      ...(q.codeNote ? { codeNote: q.codeNote } : {}),
      restsOn: q.restsOn,
      hash: q.hash,
      status: s.status,
      ov: s.ov,
      kontroll,
    });
  }
  return out;
}
