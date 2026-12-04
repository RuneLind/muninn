/**
 * The article body's reading width (reader calm PR 2, D15, D18, D23).
 *
 * The renderer draws top-level prose as bare text between `<br>`s, so no rule
 * on `p` caps it. The cap is padding on the containers instead: `.wiki-article`
 * and a fold's body pad their right side down to a measure of 78ch, which caps
 * bare text, lists, blockquotes and headings alike, so a list never sits
 * narrower than the paragraphs around it. The figures listed in
 * {@link FULL_COLUMN} take the padding back with a negative right margin and
 * keep the column's full width. A fold is one of them: its box spans the
 * column, and its body pads its prose to the same right edge (1rem short in a
 * fold inside a fold). A callout in either stays in the measure and reaches
 * past it by its own right padding, so its prose ends on the same edge.
 *
 * `--rw-extra` (the padding taken) is a registered length: it is computed once
 * where it is declared, against the article column (`.wiki-article-wrap`, the
 * inline-size container `100cqi` reads) and the article's own `ch`, and
 * inherited as pixels, so a `pre` or a table, whose fonts differ, takes back
 * exactly what its container gave. Under 78ch of column it is 0 and nothing
 * moves.
 */

/** The reading measure of the article body. The head keeps its 92ch cap. */
export const WIKI_MEASURE = "78ch";

/** The blocks that keep the column's full width where they sit directly in the
 *  article or a fold's body: the summary box, «Oppfølging», the status rows,
 *  tables, charts, mermaid, code, case boards, Query cards, rule trees,
 *  diagrams, the decision views, figures and folds. */
export const FULL_COLUMN = [
  ".tldr",
  ".next-moves",
  ".status-rows",
  "table",
  ".tablewrap",
  "pre",
  ".fence",
  ".code-tabs",
  ".diagram",
  ".vc",
  ".caseboard",
  ".delta-table",
  "section.query",
  ".qx-bar",
  ".rt",
  ".dgm",
  ".stp",
  ".sm",
  ".dc-view",
  "figure",
  "details.fold",
] as const;

const PEEK = ".wiki-ref-peek";

export function readingWidthCss(): string {
  const full = FULL_COLUMN.join(", ");
  return `
    @property --rw-extra { syntax: "<length>"; inherits: true; initial-value: 0px; }
    .wiki-article-wrap { container-type: inline-size; }
    .wiki-article-wrap .wiki-article {
      --rw-extra: max(0px, 100cqi - ${WIKI_MEASURE});
      padding-right: var(--rw-extra);
    }
    .wiki-article-wrap .wiki-article details.fold:not(${PEEK} *) > .fold-body {
      --rw-extra: max(0px, 100cqi - ${WIKI_MEASURE} - 1px - 1rem);
      padding-right: calc(1rem + var(--rw-extra));
    }
    .wiki-article-wrap .wiki-article > :is(${full}),
    .wiki-article-wrap .wiki-article details.fold:not(${PEEK} *) > .fold-body > :is(${full}) {
      margin-right: calc(-1 * var(--rw-extra));
      max-width: none;
    }
    .wiki-article-wrap .wiki-article > table,
    .wiki-article-wrap .wiki-article details.fold:not(${PEEK} *) > .fold-body > table {
      width: calc(100% + var(--rw-extra));
    }
    .wiki-article-wrap .wiki-article > .callout,
    .wiki-article-wrap .wiki-article details.fold:not(${PEEK} *) > .fold-body > .callout {
      margin-right: calc(-1 * min(1.2rem, var(--rw-extra)));
    }
    .wiki-article-wrap .wiki-article > .callout-resolved,
    .wiki-article-wrap .wiki-article details.fold:not(${PEEK} *) > .fold-body > .callout-resolved {
      margin-right: calc(-1 * min(0.9rem, var(--rw-extra)));
    }
    .wiki-article-wrap .wiki-article ${PEEK} { --rw-extra: 0px; }
  `;
}
