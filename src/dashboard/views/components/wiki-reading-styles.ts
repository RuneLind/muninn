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
  const serif = `ui-serif, "New York", "Wiki title digits", Georgia, "Times New Roman", serif`;
  return `
    /* Georgia draws a zero like a small o («Phase 0»), so its digits come from Charter, where there is one. */
    @font-face { font-family: "Wiki title digits"; src: local("Charter Bold"), local("Charter-Bold"); font-weight: 700; unicode-range: U+30-39; }
    /* A table with more to the right fades there until it is slid to the end. Without
       scroll timelines there is no fade, and a table that fits has no timeline to run. */
    @property --table-fade { syntax: "<length>"; inherits: false; initial-value: 0px; }
    @keyframes table-fade { 0%, 85% { --table-fade: 40px; } 100% { --table-fade: 0px; } }
    /* About 82 letters of body text, and as wide as the column is at 1440, which <Story> drawings are made for (662px and their
       boxes). In px as the letters are, so a larger root size does not make the lines longer. */
    ${a}, ${head} { max-width: 694px; margin-inline: auto; }
    ${head} h1 { font: 700 clamp(23px, 1.2rem + .5vw, 27px)/1.2 ${serif}; letter-spacing: -.012em; text-wrap: balance; }
    /* A long path or address breaks: the narrower column would else slide with it. */
    ${a} { font-size: 17.5px; line-height: 1.62; overflow-wrap: break-word; }
    /* A page's «##» is an h3 here, «###» an h4 and «####» an h5. */
    ${a} :is(h2, h3) { font-family: ${serif}; font-size: 24px; line-height: 1.25; }
    ${a} > :is(h1, h2, h3) { font: 700 24px/1.25 ${serif}; margin: 1.6em 0 .5em; text-wrap: balance; }
    ${a} :is(h4, h5) { font: 700 19px/1.3 ${serif}; margin: 1.3em 0 .4em; }
    ${a} h5 { font-size: 17.5px; }
    ${a} .tldr { font-size: 17px; line-height: 1.6; }
    ${a} table { font-size: 14.5px; line-height: 1.5; }
    ${a} code:not(pre code, .${CODE_REF_CLASS}) { font-size: .84em; }
    ${a} table code:not(.${CODE_REF_CLASS}) { font-size: .9em; }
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
    @supports (animation-timeline: scroll()) {
      ${a} :is(.table-box, .tablewrap, .figure-body, .dt-wrap, .query-table-wrap) {
        mask-image: linear-gradient(to left, transparent, #000 var(--table-fade));
        animation: table-fade linear both; animation-timeline: scroll(self x);
      }
    }
    @media (max-width: 700px) {
      ${a} { font-size: 17px; }
      ${a} :is(h2, h3), ${a} > :is(h1, h2, h3) { font-size: 22px; }
      ${a} table { font-size: 13px; }
    }
`;
}
