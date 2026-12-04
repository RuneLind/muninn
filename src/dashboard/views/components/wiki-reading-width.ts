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
 * A fold-body's padding is handed down the fold chain (`--rw-fold`, set on the
 * fold), never recomputed from `100cqi`: only a fold in the article or in such
 * a fold's body takes it, so a fold inside a Historic, a Callout, a list or a
 * Query card, whose box is already in the measure or is its own figure, pads
 * its plain 1rem and nothing more.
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
 *  tables, charts, mermaid, code (fences, tabs, AnnotatedCode, Diff, FileTree),
 *  case boards, Query cards, rule trees, diagrams, the decision views, figures
 *  and folds. `wiki-reading-width.test.ts` renders every block component and
 *  fails on one that is in neither this list nor its IN_MEASURE list.
 *  A line-owning `<Fact>` ({@link FACT_BLOCK}) is not here: it holds prose and
 *  stays in the measure, and a block of this list directly inside it reaches the
 *  column. Known gap: a fold inside a Fact gets no `--rw-fold` handoff, so its
 *  prose ends 1rem past the measure (no page has that shape). */
export const FULL_COLUMN = [
  ".tldr",
  ".next-moves",
  ".status-rows",
  "table",
  ".tablewrap",
  "pre",
  ".fence",
  ".code-tabs",
  ".code-tabs-fallback",
  ".code-tab-standalone",
  ".annotated-code",
  ".diff",
  ".filetree",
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

/** The block form of `<Fact>`: a Fact tag owning its whole line, nearly always
 *  around prose, so it stays in the measure; a table or code it wraps reaches
 *  the column through it. */
export const FACT_BLOCK = ".fc-mark-block";

const PEEK = ".wiki-ref-peek";
/** The page article. The Ask answer renders into the same column as
 *  `.wiki-article.wiki-ask-article` with its sources and follow-up bar beside
 *  it, outside the article, so the measure skips it. */
const ART = ".wiki-article-wrap .wiki-article:not(.wiki-ask-article)";

/** The rule that gives `blocks` (a selector list) the column's full width where
 *  they sit directly in the article or a fold's body. The export shell calls it
 *  for its `.export-scroll` table wrapper. */
export function fullColumnCss(blocks: string): string {
  return `${placed(`:is(${blocks})`)} {
      margin-right: calc(-1 * var(--rw-extra));
      max-width: none;
    }`;
}

/** `el` directly in the article or a fold's body, bare or as the direct child
 *  of a line-owning Fact there ({@link FACT_BLOCK}). */
function placed(el: string): string {
  const fold = `${ART} details.fold:not(${PEEK} *) > .fold-body`;
  return [ART, fold].flatMap((at) => [`${at} > ${el}`, `${at} > ${FACT_BLOCK} > ${el}`]).join(",\n    ");
}

export function readingWidthCss(): string {
  const full = FULL_COLUMN.join(", ");
  return `
    @property --rw-extra { syntax: "<length>"; inherits: true; initial-value: 0px; }
    @property --rw-fold { syntax: "<length>"; inherits: true; initial-value: 0px; }
    .wiki-article-wrap { container-type: inline-size; }
    ${ART} {
      --rw-extra: max(0px, 100cqi - ${WIKI_MEASURE});
      padding-right: var(--rw-extra);
    }
    ${ART} details.fold:not(${PEEK} *) { --rw-fold: 0px; }
    ${ART} > details.fold:not(${PEEK} *) {
      --rw-fold: max(0px, var(--rw-extra) - 1px - 1rem);
    }
    ${ART} details.fold:not(${PEEK} *) > .fold-body > details.fold {
      --rw-fold: var(--rw-extra);
    }
    ${ART} details.fold:not(${PEEK} *) > .fold-body {
      --rw-extra: var(--rw-fold);
      padding-right: calc(1rem + var(--rw-extra));
    }
    ${fullColumnCss(full)}
    ${placed("table")} {
      width: calc(100% + var(--rw-extra));
    }
    ${ART} > .callout,
    ${ART} details.fold:not(${PEEK} *) > .fold-body > .callout {
      margin-right: calc(-1 * min(1.2rem, var(--rw-extra)));
    }
    ${ART} > .callout-resolved,
    ${ART} details.fold:not(${PEEK} *) > .fold-body > .callout-resolved {
      margin-right: calc(-1 * min(0.9rem, var(--rw-extra)));
    }
    ${ART} ${PEEK} { --rw-extra: 0px; }
  `;
}
