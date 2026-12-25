/**
 * Lint check 35 — a question card's visit the reader does not draw. One key,
 * `question-visit`, page text only, on any page that is not culled, `.md` too. It
 * tells each reason `readVisits` (`src/format/question-visit.ts`) gives, on the row
 * it is about: a step's, or the package's for a count or a need. The reader draws
 * from the same function, and says the first reason under the table. In a card with
 * no visit it tells the mistakes in the package's `Needs`, which keeps its picture.
 */

import type { TableBlock } from "../format/markdown-ast.ts";
import { parseQuestionAttrs } from "../format/question.ts";
import { cardTables, readQuestionTable } from "../format/question-table.ts";
import { packageNeeds, readVisits, type VisitFault } from "../format/question-visit.ts";
import { componentsAsRead } from "./lint-story.ts";
import type { LintFinding } from "./lint.ts";
import type { WikiPageMeta } from "./store.ts";

export const VISIT_LINT_CHECKS = ["question-visit"] as const;

export function checkVisits(page: Pick<WikiPageMeta, "relPath">, rawContent: string): LintFinding[] {
  if (!rawContent.includes("<Question")) return [];
  const { blocks, text, lineOf } = componentsAsRead(rawContent, "Question");
  return blocks.flatMap((block) => {
    if (cardTables(block.children).length === 0) return [];
    const { id, choices } = parseQuestionAttrs(block.attrs);
    const read = readQuestionTable(block.children, choices, text);
    const visits = readVisits(block.children, choices, read, text);
    const name = id === null ? "a <Question> with no id" : `<Question id="${id}">`;
    const finding = (says: string, own: TableBlock, { en, row, of }: VisitFault): LintFinding => {
      const table = of === "package" ? read!.table : own;
      // A data row stands two lines under its header.
      const at = table.line === undefined ? block.line : table.line + (row === undefined ? 0 : row + 2);
      return { check: "question-visit", relPath: page.relPath, message: `${name} ${says}: ${en}`, ...(at === undefined ? {} : { line: lineOf(at) }) };
    };
    if (visits.length === 0) return packageNeeds(read, text).faults.map((f) => finding("has a mistake in what its rows need", read!.table, f));
    return visits.flatMap((v) => v.faults.map((f) => finding("shows its visit as a table and not as a picture", v.table, f)));
  });
}
