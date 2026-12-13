/**
 * Which quiz questions a viewer gets, and in which view (plan muninn-fag-quiz,
 * P1). Pure but for the page reader it is handed.
 *
 * Øv shows a question only when all of these hold:
 *  - `confirmed.hash` equals its current hash (D8);
 *  - the bank holds no `objection:` on that hash (D8);
 *  - its `rests_on` page is published and the quote still occurs in it under
 *    D5's normal form; otherwise it shows in Kontroll as «siden er endret»;
 *  - it is not a «fag must decide» question (D3, D5).
 * P2 adds the check on stored `fag` objections (`feil`/`bred` rows).
 *
 * A viewer in no answer group gets the Øv set. A member of a group gets the
 * Kontroll set for their audience (questions whose `audience` is one of their
 * groups) plus the Øv set.
 */
import type { QuizQuestion } from "./bank.ts";
import { quoteOccurs } from "./normalise.ts";
import { unpublishedPageReason } from "./read.ts";

/** A question's state, one word, first match wins in this order. */
export type QuizStatus =
  /** «fag must decide»: no key yet. */
  | "fag-decides"
  /** The `rests_on` page is gone, unpublished, or no longer holds the quote. */
  | "page-changed"
  /** The bank holds an `objection:` on the current hash. */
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

/** Each question's status. The pages are read once each. */
export async function evaluateQuiz(questions: readonly QuizQuestion[], readPage: RestsOnReader): Promise<Map<QuizQuestion, QuizQuestionState>> {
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
        : q.objection?.hash === q.hash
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

/** What the GET sends for one question. `file`+`id` name it for P2's verdict. */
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
    const kontroll = groups.includes(q.audience);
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
