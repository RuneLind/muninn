/**
 * Where a card's recommendation is read from, in one place: decision triage
 * (`decision-triage/facts.ts`) and lint's `question-no-recommendation` both
 * call these, so the check says "no recommendation" exactly when triage shows
 * none. The page is read UNparked: a choice written as a `[[link]]` and a
 * recommendation naming the same link match as written.
 */

import { parseBlocks, type Block } from "../format/markdown-ast.ts";
import { parseQuestionPage, parseRecommendation, type QuestionPage } from "../format/question.ts";
import { splitFrontmatter } from "./page-text.ts";

/** The page parse triage reads cards from: frontmatter split off, links as written. */
export function triageQuestionPage(text: string): { blocks: Block[]; page: QuestionPage } {
  const blocks = parseBlocks(splitFrontmatter(text).body);
  return { blocks, page: parseQuestionPage(blocks) };
}

/** The recommendation triage shows for the card `id`: the first card with that
 *  id, `parseRecommendation` over its body and choices. Null when it names
 *  none or the page has no such card. */
export function cardRecommendation(page: QuestionPage, id: string): string | null {
  const q = page.questions.find((x) => x.id === id);
  return q ? parseRecommendation(q.body, q.choices) : null;
}
