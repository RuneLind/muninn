/**
 * Lint check 34 — a `<TryRule>` the reader does not draw. One key, `try-rule`,
 * page text only, on any page that is not culled, `.md` too. It tells each
 * fault `workOutRule` (`src/format/try-rule-stops.ts`) gives, on its row where
 * it is about one. The reader's picture comes from the same function, so a
 * closed `<TryRule>` with each tag on a line of its own is drawn exactly when
 * this check is silent.
 */

import { workOutRule } from "../format/try-rule-stops.ts";
import { readerCellBold } from "../web/web-format.ts";
import { componentsAsRead } from "./lint-story.ts";
import type { LintFinding } from "./lint.ts";
import type { WikiPageMeta } from "./store.ts";

export const TRY_RULE_LINT_CHECKS = ["try-rule"] as const;

export function checkTryRules(page: Pick<WikiPageMeta, "relPath">, rawContent: string): LintFinding[] {
  if (!rawContent.includes("<TryRule")) return [];
  const { blocks, text, lineOf } = componentsAsRead(rawContent, "TryRule");
  return blocks.flatMap((block) => {
    const read = workOutRule(block.children, text, readerCellBold);
    if (!("faults" in read)) return [];
    const title = text(block.attrs.title ?? "");
    return read.faults.map(({ en, table, row }): LintFinding => {
      // A data row stands two lines under its header.
      const at = table?.line === undefined ? block.line : table.line + (row === undefined ? 0 : row + 2);
      return {
        check: "try-rule",
        relPath: page.relPath,
        message: `<TryRule${title ? ` title="${title}"` : ""}> ${en}. The reader shows its tables, not a picture`,
        ...(at === undefined ? {} : { line: lineOf(at) }),
      };
    });
  });
}
