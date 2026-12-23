/**
 * The reader's picture of a question card's answer table: one box per answer
 * side by side, the state before them dashed, over the table as written.
 * `renderWikiHtml` passes it to `formatWebHtml` as `questionTableView`, so the
 * chat bundle never carries it and a card in chat is as before.
 *
 * It is drawn as a chart is (`section.vc`: `vc-head`, `vc-plot`, `vc-table`),
 * so the chart's own code shows and hides the table, in the reader and in an
 * exported page, and a peek and Discuss leave the picture out. Everything the
 * source does not hold carries `READER_ONLY_ATTR`.
 *
 * The server marks no answer as chosen and leaves the boxes off:
 * `wiki-answer-cards.ts` switches them on and marks the answer, from the form
 * or from the saved answer. The picture itself remembers nothing.
 */

import { escapeHtml } from "./markdown-core.ts";
import type { Block } from "./markdown-ast.ts";
import { parseRecommendation, questionBodyText } from "./question.ts";
import { questionLabels, type QuestionLanguage } from "./question-labels.ts";
import { answerLabels, isTick, readQuestionTable, type CellText, type QuestionTable } from "./question-table.ts";
import { READER_ONLY_ATTR } from "./reader-lens.ts";
import { visibleText } from "./report-top.ts";

/** The chrome a peek drops (`PEEK_QUESTION_TABLE_CHROME` in wiki-ref-links.ts,
 *  pinned equal by a test). */
export const QUESTION_TABLE_CHROME_CLASSES = ["qt-head", "qt-plot"] as const;

export interface QuestionTableViewInput {
  children: readonly Block[];
  choices: readonly string[];
  language: QuestionLanguage;
  /** Markdown with each parked wikilink back as its text. */
  resolve: (raw: string) => string;
  /** A cell's own HTML. */
  inline: (raw: string) => string;
  /** Blocks rendered as the card renders them. */
  blocks: (blocks: readonly Block[]) => string;
}

/** The card's body with its picture, or null when the card has none. */
export type QuestionTableViewRenderer = (input: QuestionTableViewInput) => string | null;

const RO = `${READER_ONLY_ATTR}=""`;

/** A table of kind `package` is recognised and stays a plain table for now. */
export function questionTableViewHtml(input: QuestionTableViewInput): string | null {
  const text: CellText = (raw) => visibleText(input.resolve(raw));
  const read = readQuestionTable(input.children, input.choices, text);
  if (read?.kind !== "compare") return null;
  const L = questionLabels(input.language).compare;
  const button = (mode: string, label: string, pressed: boolean) =>
    `<button type="button" class="vc-btn" data-vc-mode="${mode}" aria-pressed="${pressed}">${escapeHtml(label)}</button>`;
  const picture =
    `<section class="vc qt" role="group" aria-label="${escapeHtml(L.title)}">` +
    `<div class="vc-head qt-head" ${RO}><span class="vc-caption">${escapeHtml(L.title)}</span>` +
    `<span class="vc-ctl"><span class="vc-group vc-modes" role="group" aria-label="${escapeHtml(L.view)}">` +
    `${button("chart", L.boxes, true)}${button("table", L.table, false)}</span></span></div>` +
    `<div class="vc-plot qt-plot" ${RO} data-vc-plot="compare">${boxesHtml(read, input, text)}` +
    `<p class="qt-hint" hidden>${escapeHtml(L.hint)}</p></div>` +
    `<div class="vc-table tablewrap">${input.blocks([read.table])}</div>` +
    `</section>`;
  const around = (blocks: readonly Block[]) => (blocks.length ? [input.blocks(blocks)] : []);
  return [...around(input.children.slice(0, read.at)), picture, ...around(input.children.slice(read.at + 1))].join("\n");
}

function boxesHtml(read: QuestionTable, input: QuestionTableViewInput, text: CellText): string {
  const L = questionLabels(input.language).compare;
  const labels = answerLabels(input.children, input.choices, text);
  const recommended = parseRecommendation(input.resolve(questionBodyText([...input.children])), input.choices.map(input.resolve));
  const boxes = read.table.headers.flatMap((header, column) => {
    if (column === read.what) return [];
    const answer = read.answers.find((a) => a.column === column);
    const rows = read.table.rows.map((_, r) => rowHtml(read, r, column, answer !== undefined, input, text)).join("");
    if (!answer) {
      // The state before, or a column that belongs to no answer: shown, never clicked.
      const name = escapeHtml(text(header));
      const cls = column === read.before ? "qt-before" : "qt-other";
      return [`<div class="qt-box ${cls}" role="group" aria-label="${name}"><div class="qt-top"><span class="qt-name">${name}</span></div>${rows}</div>`];
    }
    const label = labels.get(answer.choice);
    const name = escapeHtml(label ? `${text(answer.choice)}: ${label}` : text(answer.choice));
    const rec = input.resolve(answer.choice) === recommended ? `<span class="qt-tag qt-rec">${escapeHtml(L.recommended)}</span>` : "";
    return [
      `<div class="qt-box qt-answer" role="group" aria-label="${name}" data-qt-choice="${escapeHtml(answer.choice)}">` +
        `<div class="qt-top"><button type="button" class="qt-pick" aria-pressed="false" aria-disabled="true" tabindex="-1">${name}</button>` +
        `<span class="qt-tags">${rec}<span class="qt-tag qt-you" hidden></span></span></div>${rows}</div>`,
    ];
  });
  // Every box takes the same rows of one grid, so a row is level across them.
  return `<div class="qt-boxes" style="--qt-rows:${read.table.rows.length + 1}">${boxes.join("")}</div>`;
}

const same = (a: string, b: string): boolean => a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();

/** One row of a box: what it is about, the cell, and «changed» in an answer
 *  that differs from the state before. Empty for an empty cell, except in a
 *  row of ticks, where it is «–». */
function rowHtml(read: QuestionTable, r: number, column: number, isAnswer: boolean, input: QuestionTableViewInput, text: CellText): string {
  const row = read.table.rows[r]!;
  const cell = row[column] ?? "";
  const cellText = text(cell);
  let value = input.inline(cell);
  if (cellText === "") {
    const others = [...read.answers.map((a) => a.column), read.before].filter((c) => c >= 0).map((c) => text(row[c] ?? "")).filter(Boolean);
    if (!isAnswer || others.length === 0 || !others.every(isTick)) return "";
    value = "–";
  }
  const before = read.before < 0 ? "" : text(row[read.before] ?? "");
  const changed = isAnswer && before !== "" && !same(before, cellText);
  const what = read.what < 0 ? "" : input.inline(row[read.what] ?? "");
  return (
    `<div class="qt-row${changed ? " qt-diff" : ""}" style="grid-row:${r + 2}">` +
    (what ? `<span class="qt-what">${what}</span> ` : "") +
    `<span class="qt-val">${value}</span>` +
    (changed ? ` <span class="qt-changed">${escapeHtml(questionLabels(input.language).compare.changed)}</span>` : "") +
    `</div>`
  );
}
