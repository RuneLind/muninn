/**
 * Lint check 35 — a question card's visit the reader does not draw. One key,
 * `question-visit`, page text only, on any page that is not culled, `.md` too. It
 * tells each reason `readVisit` (`src/format/question-visit.ts`) gives, on the row
 * it is about: a step's, or the package's for a count or a need. The reader draws
 * from the same function, and says the first reason under the table.
 */

import { parseQuestionAttrs } from "../format/question.ts";
import { cardTables, readQuestionTable } from "../format/question-table.ts";
import { readCardVisit } from "../format/question-visit.ts";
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
    const read = readCardVisit(block.children, choices, text);
    if (!read) return [];
    const name = id === null ? "a <Question> with no id" : `<Question id="${id}">`;
    const pack = readQuestionTable(block.children, choices, text)?.table;
    return read.faults.map(({ en, row, of }): LintFinding => {
      const table = of === "package" ? pack! : read.table;
      // A data row stands two lines under its header.
      const at = table.line === undefined ? block.line : table.line + (row === undefined ? 0 : row + 2);
      return {
        check: "question-visit",
        relPath: page.relPath,
        message: `${name} shows its visit as a table and not as a picture: ${en}`,
        ...(at === undefined ? {} : { line: lineOf(at) }),
      };
    });
  });
}
