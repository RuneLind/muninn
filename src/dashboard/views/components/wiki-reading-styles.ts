/**
 * Overview's letters and width: a page made for reading. Style rules only, and
 * the last ones in the reader's stylesheet, since order decides ties.
 *
 * One width on two elements, the article and the head above it, both centred:
 * that is what gives title, text, boxes, tables and drawings one right edge.
 * All and Agent keep theirs, and so does the chat's source panel, whose frame
 * is narrow. The exported file copies these rules, so nothing here may need an
 * id only the reader has.
 */
import { PC_CLASS } from "../../../format/page-chain.ts";
import { LENS_CLASS_PREFIX } from "../../../format/reader-lens.ts";
import { CODE_REF_CLASS } from "../../../wiki/code-refs.ts";
import { WIKI_PANEL_CLASS } from "./wiki-panel-mode.ts";

export function wikiReadingStyles(): string {
  const reader = `body:not(.${WIKI_PANEL_CLASS})`;
  const overview = `.wiki-article.${LENS_CLASS_PREFIX}overview`;
  const a = `${reader} ${overview}`;
  const head = `${reader} .wiki-article-head:has(~ ${overview})`;
  const serif = `ui-serif, "New York", Georgia, "Times New Roman", serif`;
  return `
    /* About 82 letters of body text, and as wide as the column is at 1440, which <Story> drawings are made for (662px and their
       boxes). In px as the letters are, so a larger root size does not make the lines longer. */
    ${a}, ${head} { max-width: 694px; margin-inline: auto; }
    ${head} h1 { font: 700 clamp(23px, 1.2rem + .5vw, 27px)/1.2 ${serif}; letter-spacing: -.012em; text-wrap: balance; }
    /* A long path or address breaks: the narrower column would else slide with it. */
    ${a} { font-size: 17.5px; line-height: 1.62; overflow-wrap: break-word; }
    ${a} :is(h2, h3) { font-family: ${serif}; font-size: 24px; line-height: 1.25; }
    ${a} > :is(h1, h2, h3) { font: 700 24px/1.25 ${serif}; margin: 1.6em 0 .5em; text-wrap: balance; }
    ${a} :is(h4, h5) { font: 700 19px/1.3 ${serif}; margin: 1.3em 0 .4em; }
    ${a} .tldr { font-size: 17px; line-height: 1.6; }
    ${a} table { font-size: 14.5px; line-height: 1.5; }
    ${a} code:not(pre code, .${CODE_REF_CLASS}) { font-size: .84em; }
    /* Its letters keep their size, so its lines keep their distance. */
    ${a} pre { font-size: 14px; }
    ${a} > :is(ul, ol) > li { margin-block: .35em; }
    /* A path's stops share the width, so larger names would break inside a word. */
    ${a} .${PC_CLASS} { font-size: 13.5px; }
    /* The larger of the two margins would win: the first task stays near the box. */
    ${a} .tldr:has(+ .next-moves) { margin-bottom: 1rem; }
    ${a} .tldr + .next-moves { margin-top: 0; }
    /* A table wider than the text slides in its own box, not with the whole page. */
    ${a} .table-box { overflow-x: auto; }
    @media (max-width: 700px) {
      ${a} { font-size: 17px; }
      ${a} :is(h2, h3), ${a} > :is(h1, h2, h3) { font-size: 22px; }
    }
`;
}
