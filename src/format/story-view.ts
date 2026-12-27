/**
 * The reader's `<Story>` view, «Follow one case»: a button per case, the
 * chosen case's «In short», the drawing (`story-layout.ts`) with that case's
 * path strong and numbered, and its steps as a numbered list, over the two
 * tables as written. `renderWikiHtml` passes it to `formatWebHtml` as
 * `storyView`, so the chat bundle never carries it.
 *
 * It stands in a chart's frame (`section.vc`: `vc-head`, `vc-plot`,
 * `vc-table`), so the chart's own code swaps in the tables, prints them,
 * and leaves the picture out of a peek and of Discuss. Everything the source
 * does not hold carries `READER_ONLY_ATTR`.
 *
 * The page holds one drawing and one list for all the cases. An element that
 * belongs to some of them names them in `data-st-on` («0 2»), the section
 * names the chosen one in `data-st-case`, and {@link storyCss} compares the
 * two. So the script (`wiki-visuals.ts`, and an exported page's own) sets one
 * attribute, and a page without it shows the first case and no buttons.
 */

import type { Block } from "./markdown-ast.ts";
import { escapeHtml } from "./markdown-core.ts";
import type { QuestionLanguage } from "./question-labels.ts";
import { READER_ONLY_ATTR, READER_ONLY_OFF_CLASS } from "./reader-lens.ts";
import { readStory, STORY_BUTTON_GAP, STORY_BUTTON_X, STORY_CODE, STORY_PILL, type Story } from "./story.ts";
import { STORY_BADGE_R, STORY_MAX, STORY_SMALL_PX, STORY_WIDTH, type StoryCase } from "./story-layout.ts";

interface StoryViewInput {
  children: readonly Block[];
  /** `title=` as visible text. */
  title: string;
  language: QuestionLanguage;
  /** A cell as the text the reader prints. */
  text: (raw: string) => string;
  /** A cell's own HTML. */
  inline: (raw: string) => string;
  blocks: (blocks: readonly Block[]) => string;
}

/** The block's HTML, or null when the story has no drawing: the two tables as written. */
export type StoryViewRenderer = (input: StoryViewInput) => string | null;

const WORDS: Record<QuestionLanguage, { title: string; cases: string; view: string; picture: string; table: string; drawing: string }> = {
  en: { title: "Follow one case", cases: "Case", view: "View", picture: "Drawing", table: "Table", drawing: "The way through the steps" },
  no: { title: "Følg ett tilfelle", cases: "Tilfelle", view: "Visning", picture: "Tegning", table: "Tabell", drawing: "Veien gjennom stegene" },
};

const RO = `${READER_ONLY_ATTR}=""`;

export function storyViewHtml(input: StoryViewInput): string | null {
  const story = readStory(input.children, input.text);
  if ("faults" in story) return null;
  const L = WORDS[input.language];
  const title = escapeHtml(input.title || L.title);
  const { cases, at } = story;
  const mode = (id: string, label: string, pressed: boolean) => `<button type="button" class="vc-btn" data-vc-mode="${id}" aria-pressed="${pressed}">${escapeHtml(label)}</button>`;
  const buttons = cases.map((c, i) => `<button type="button" class="st-pick" data-st-pick="${i}" aria-pressed="${i === 0}">${escapeHtml(c.name)}</button>`).join("");
  const shorts = cases.map((c, i) => `<div class="st-say" data-st-on="${i}"><span class="st-name">${escapeHtml(c.name)}: </span>${input.inline(c.short)}</div>`).join("");
  // One list serves every case: a path runs left to right, and an item that is not shown takes no number.
  const steps = story.steps
    .map((s, i) => ({ ...s, col: story.layout.boxes[i]!.col }))
    .sort((a, b) => a.col - b.col)
    .map((s) => `<li class="st-step" data-st-on="${casesOf(cases, (c) => c.path.includes(s.name))}"><strong>${escapeHtml(s.name)}</strong>${/[.!?:…]$/.test(s.name) ? "" : ":"} ${input.inline(s.says)}</li>`)
    .join("");
  const around = (blocks: readonly Block[]) => (blocks.length ? [input.blocks(blocks)] : []);
  const picture =
    `<section class="vc st" role="group" aria-label="${title}" data-st-case="0">` +
    `<div class="vc-head" ${RO}><span class="vc-caption">${title}</span><span class="vc-ctl"><span class="vc-group vc-modes" role="group" aria-label="${escapeHtml(L.view)}">` +
    `${mode("chart", L.picture, true)}${mode("table", L.table, false)}</span></span></div>` +
    `<div class="vc-plot st-plot" ${RO} data-vc-plot="story" style="--st-name:${story.namePx}px;--st-short:${story.shortPx}px">` +
    `<div class="st-cases" role="group" aria-label="${escapeHtml(L.cases)}">${buttons}</div>` +
    `<div class="st-short" aria-live="polite">${shorts}</div>` +
    `<div class="st-scroll" data-scroll-label="${escapeHtml(L.drawing)}">${storySvg(story)}</div>` +
    `<ol class="st-steps">${steps}</ol></div>` +
    `<div class="vc-table tablewrap">${input.blocks(story.tables)}</div></section>`;
  return [...around(input.children.slice(0, at[0])), picture, ...around(input.children.slice(at[1] + 1))].join("\n");
}

/** The cases it is true of, as `data-st-on` holds them. */
const casesOf = (cases: readonly StoryCase[], is: (c: StoryCase) => boolean): string => cases.flatMap((c, i) => (is(c) ? [i] : [])).join(" ");

/** The drawing: every line faint, the lines of a case strong on top, then the
 *  boxes, each with its number in every case. The list says it all in words. */
function storySvg({ cases, layout }: Story): string {
  const n = (v: number) => String(Math.round(v * 100) / 100);
  const lanes = layout.lanes.map((l) => `<rect class="st-lane" x="0" y="${n(l.y)}" width="${layout.width}" height="${n(l.h)}" rx="8"/><text class="st-who" x="${n(l.textX)}" y="${n(l.textY)}">${escapeHtml(l.name)}</text>`).join("");
  const lines = layout.edges.map((e) => `<path d="${e.d}"/><path class="st-head" d="${e.head}"/>`);
  const strong = layout.edges.map((e, i) => `<g class="st-line" data-st-on="${casesOf(cases, (c) => c.path.some((s, k) => s === e.from && c.path[k + 1] === e.to))}">${lines[i]}</g>`).join("");
  const boxes = layout.boxes.map((b) => {
    const numbers = cases.map((c) => c.path.indexOf(b.name) + 1);
    const badges = [...new Set(numbers)].filter(Boolean).map((k) =>
      `<g class="st-num" data-st-on="${numbers.flatMap((v, i) => (v === k ? [i] : [])).join(" ")}"><circle cx="${n(b.x)}" cy="${n(b.y)}" r="${STORY_BADGE_R}"/><text x="${n(b.x)}" y="${n(b.y + 4)}">${k}</text></g>`,
    );
    const name = b.lines.map((l) => `<text x="${n(b.x + b.w / 2)}" y="${n(l.y)}">${escapeHtml(l.text)}</text>`).join("");
    return `<g class="st-box" data-st-on="${casesOf(cases, (c) => c.path.includes(b.name))}"><rect x="${n(b.x)}" y="${n(b.y)}" width="${n(b.w)}" height="${n(b.h)}" rx="7"/>${name}${badges.join("")}</g>`;
  });
  return (
    `<svg class="st-svg" width="${layout.width}" height="${n(layout.height)}" viewBox="0 0 ${layout.width} ${n(layout.height)}" style="--st-text:${layout.textPx}px" aria-hidden="true">` +
    `${lanes}<g class="st-lines">${lines.join("")}</g>${strong}${boxes.join("")}</svg>`
  );
}

/** The view's rules. From the top of the buttons to the bottom of the drawing
 *  is at most 300 px: 24 for the buttons, 20 for «In short», two gaps of 6,
 *  and a drawing of at most 240 (`story-layout.ts`). A narrow column wraps the
 *  first two and scrolls the drawing in its own box. */
export function storyCss(scope: string): string {
  const s = scope;
  /** What is not in the chosen case. */
  const off = (sel: string, inside = "") =>
    Array.from({ length: STORY_MAX.cases }, (_, c) => `${s} .st[data-st-case="${c}"] ${sel}:not([data-st-on~="${c}"])${inside}`).join(", ");
  return `
    ${off(":is(.st-say, .st-line, .st-num, .st-step)")} { display: none; }
    ${s} .st-cases { display: none; flex-wrap: wrap; gap: ${STORY_BUTTON_GAP}px; margin-bottom: 6px; }
    ${s} .st-pick {
      box-sizing: border-box; min-height: 24px; margin: 0; padding: 2px ${STORY_BUTTON_X / 2 - 1}px; font: inherit; font-size: var(--st-name); line-height: 18px;
      color: var(--text-primary); background: var(--bg-surface); border: 1px solid var(--text-muted); border-radius: 6px; cursor: pointer;
    }
    ${s} .st-pick[aria-pressed="true"] { background: var(--accent-hover); border-color: var(--accent-hover); color: var(--on-accent); }
    ${s} .st-pick:focus-visible { outline: 2px solid var(--accent-light); outline-offset: 1px; }
    ${s} .st-short { margin-bottom: 6px; font-size: var(--st-short); line-height: 20px; color: var(--text-primary); }
    /* Whatever a cell holds, its line is 20px and its text 11px or more, at the widths story.ts counts. */
    ${s} .st-say * { line-height: 1; font-size: inherit; }
    ${s} .st-short code { padding: 0 ${STORY_CODE.x / 2}px; border: 0; font-size: max(${STORY_SMALL_PX}px, ${STORY_CODE.em}em); }
    ${s} .st-short .pill { margin-inline: ${STORY_PILL.gap}px 0; padding: 0 ${STORY_PILL.pad}px; font-size: max(${STORY_SMALL_PX}px, ${STORY_PILL.em}em); }
    /* A noun, a state or an arrow the reader adds would break the line. */
    ${s} .st-short :is(.id-noun, .fact-chip) { display: none; }
    ${s} .st-short .wiki-xlink::after { content: none; }
    ${s} .st-scroll { overflow-x: auto; }
    ${s} .st-scroll:focus-visible { outline: 2px solid var(--accent-light); outline-offset: 2px; }
    ${s} .st-svg { display: block; width: ${STORY_WIDTH}px; max-width: none; }
    ${s} .st-svg text { font-family: inherit; fill: var(--text-primary); }
    ${s} .st-lane { fill: var(--bg-surface); }
    ${s} .st-svg .st-who { font-size: ${STORY_SMALL_PX}px; font-weight: 600; fill: var(--text-soft); }
    ${s} .st-lines path, ${s} .st-line path { fill: none; stroke: var(--text-disabled); stroke-width: 1.25px; }
    ${s} .st-line path { stroke: var(--accent); stroke-width: 2.5px; }
    ${s} .st-lines .st-head { fill: var(--text-disabled); stroke: none; }
    ${s} .st-line .st-head { fill: var(--accent); stroke: none; }
    ${s} .st-box rect { fill: var(--bg-panel); stroke: var(--accent); stroke-width: 2px; }
    ${s} .st-svg .st-box > text { font-size: var(--st-text); font-weight: 400; text-anchor: middle; }
    ${off(".st-box", " > rect")} { stroke: var(--text-disabled); stroke-width: 1px; }
    ${off(".st-box", " > text")} { fill: var(--text-soft); }
    ${s} .st-num circle { fill: var(--accent-hover); }
    ${s} .st-svg .st-num text { font-size: ${STORY_SMALL_PX}px; font-weight: 700; text-anchor: middle; fill: var(--on-accent); }
    ${s} .st-steps { margin: 0.6rem 0 0; padding-inline-start: 1.5rem; }
    /* In a fold the drawing takes the whole column, and its frame is painted
       10px outside it, so the margins hold two frames apart. The line is an outline, which
       forced colours keep. A Fold leaves 660px of the 662 and More 657, so it goes 3px out on each side. */
    ${s} details .st.vc {
      margin: 1.8rem -3px; max-width: none; padding: 0; border: 0; border-radius: 1px;
      outline: 1px solid var(--border-primary); outline-offset: 9px; box-shadow: 0 0 0 9px var(--bg-panel);
    }
    /* Buttons only where a script answers them. */
    ${s} .st .vc-ctl { display: none; }
    @media screen {
      .st-js ${s} .st-cases, .st-js ${s} .st .vc-ctl { display: flex; }
      .st-js ${s} .st-name { display: none; }
      /* The tables under a drawing are no tab stop, so nothing unfolds them (a chart's do).
         A jump into them presses «Table» (wiki-visuals.ts), and a selection is read with them. */
      .st-js:not(.${READER_ONLY_OFF_CLASS}) ${s} .st:not(.vc-mode-table) > .vc-table { visibility: hidden; }
    }
    @media (forced-colors: active) {
      ${s} .st-line path, ${s} .st-box rect { stroke: Highlight; }
      ${s} .st-line .st-head { fill: Highlight; }
      ${off(".st-box", " > rect")} { stroke: GrayText; }
      ${s} .st-pick[aria-pressed="true"] { forced-color-adjust: none; background: Highlight; color: HighlightText; border-color: Highlight; }
    }
  `;
}
