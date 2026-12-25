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
 *
 * A table with ticks, and prices that add up to its total, is «Choose a package»
 * instead: the answers, then a list of rows to tick, then their sum. The numbers
 * behind it are on the picture as data (`PACKAGE_ATTR`), and `question-package.ts`
 * calculates from them here, in the client and in an exported page. A card's visit
 * (`question-visit.ts`) stands under it, in the same picture and the same toggle.
 */

import { escapeHtml } from "./markdown-core.ts";
import type { Block } from "./markdown-ast.ts";
import { parseRecommendation, questionBodyText } from "./question.ts";
import { questionLabels, type QuestionLanguage } from "./question-labels.ts";
import { NO_ANSWER, packageNeedsHtml, packageSumHtml, packageView } from "./question-package.ts";
import { answerLabels, isTick, plain, questionPackage, readQuestionTable, type CellText, type QuestionTable } from "./question-table.ts";
import { packageNeeds, readVisits, type QuestionVisit } from "./question-visit.ts";
import { needsWhyHtml, visitHtml, visitWhyHtml, withVisit } from "./question-visit-view.ts";
import { READER_ONLY_ATTR } from "./reader-lens.ts";

/** The chrome a peek drops (`PEEK_QUESTION_TABLE_CHROME` in wiki-ref-links.ts,
 *  pinned equal by a test). */
export const QUESTION_TABLE_CHROME_CLASSES = ["qt-head", "qt-plot"] as const;

export interface QuestionTableViewInput {
  children: readonly Block[];
  /** The page's own blocks of the card, when `children` are those with folds laid open
   *  (the board): what is read of the card is read here, and `children` are drawn. */
  card?: readonly Block[];
  /** The block to stop before; the Your work board shows the answers itself. */
  until?: number;
  /** Draw a package alone, and any other answer table as written: the board has no boxes for it. */
  onlyPackage?: boolean;
  choices: readonly string[];
  language: QuestionLanguage;
  /** Markdown with each parked wikilink back as its text. */
  resolve: (raw: string) => string;
  /** A cell as the text it prints ({@link CellText}). */
  text: CellText;
  /** A cell's own HTML. */
  inline: (raw: string) => string;
  /** Blocks rendered as the card renders them. */
  blocks: (blocks: readonly Block[]) => string;
}

/** The card's body with its picture, or null when the card has none. */
export type QuestionTableViewRenderer = (input: QuestionTableViewInput) => string | null;

const RO = `${READER_ONLY_ATTR}=""`;

/** A package's data on its picture, as JSON. The answers' `choice` is left out:
 *  their boxes have it (`data-qt-choice`), in the same order. */
export const PACKAGE_ATTR = "data-qp";

export function questionTableViewHtml(input: QuestionTableViewInput): string | null {
  const { text, children } = input;
  const card = input.card ?? children;
  const read = readQuestionTable(card, input.choices, text);
  const visits = readVisits(card, input.choices, read, text).map((v) => ({ ...v, at: children.indexOf(v.table) }));
  const drawn = visits.find((v) => v.visit) ?? null;
  /** Blocks as the card renders them, the reason under each visit's table that is not drawn. */
  const around = (from: number, to = input.until ?? children.length): string[] => {
    const why = visits.find((v) => !v.visit && v.at >= from && v.at < to);
    if (why) return [...around(from, why.at), input.blocks([why.table]), visitWhyHtml(why.faults, input.language), ...around(why.at + 1, to)];
    const blocks = children.slice(from, to).filter((_, i) => from + i !== drawn?.at);
    return blocks.length > 0 ? [input.blocks(blocks)] : [];
  };
  if (!read || (input.onlyPackage && read.kind !== "package")) return visits.length > 0 ? around(0).join("\n") : null;
  const labels = questionLabels(input.language);
  const isPackage = read.kind === "package";
  const L = isPackage ? { ...labels.compare, ...labels.package, boxes: labels.package.picture } : labels.compare;
  const button = (mode: string, label: string, pressed: boolean) =>
    `<button type="button" class="vc-btn" data-vc-mode="${mode}" aria-pressed="${pressed}">${escapeHtml(label)}</button>`;
  const picture =
    `<section class="vc qt${isPackage ? " qp" : ""}" role="group" aria-label="${escapeHtml(L.title)}">` +
    `<div class="vc-head qt-head" ${RO}><span class="vc-caption">${escapeHtml(L.title)}</span>` +
    `<span class="vc-ctl"><span class="vc-group vc-modes" role="group" aria-label="${escapeHtml(L.view)}">` +
    `${button("chart", L.boxes, true)}${button("table", L.table, false)}</span></span></div>` +
    (isPackage ? packagePlotHtml(read, drawn?.visit ?? null, input) : `<div class="vc-plot qt-plot" ${RO} data-vc-plot="compare">${boxesHtml(read, input, text)}${hintHtml(L.hint)}`) +
    `</div>` +
    `<div class="vc-table tablewrap">${input.blocks(drawn ? [read.table, drawn.table] : [read.table])}</div>` +
    `</section>`;
  const { faults } = packageNeeds(read, text);
  const needsWhy = visits.length === 0 && faults.length > 0 ? [needsWhyHtml(faults, input.language)] : [];
  const at = children.indexOf(read.table);
  return [...around(0, at), picture, ...needsWhy, ...around(at + 1)].join("\n");
}

const hintHtml = (hint: string): string => `<p class="qt-hint" hidden>${escapeHtml(hint)}</p>`;

const recommendedChoice = (input: QuestionTableViewInput): string | null => {
  const said = parseRecommendation(input.resolve(questionBodyText([...(input.card ?? input.children)])), input.choices.map(input.resolve));
  return said === null ? null : (input.choices.find((c) => input.resolve(c) === said) ?? null);
};

/** The picture's opening tag and all that is in it. */
function packagePlotHtml(read: QuestionTable, visit: QuestionVisit | null, input: QuestionTableViewInput): string {
  const { text } = input;
  const { needs } = packageNeeds(read, text);
  const plainPkg = { ...questionPackage(read, recommendedChoice(input), text), ...(needs ? { needs } : {}) };
  const pkg = visit ? withVisit(plainPkg, visit) : plainPkg;
  const L = questionLabels(input.language);
  const view = packageView(pkg, NO_ANSWER, input.language);
  const names = answerLabels(input.card ?? input.children, input.choices, text);
  const answers = pkg.answers.map((a, i) => answerBoxHtml(a.choice, names.get(a.choice), i === pkg.recommended, input, "", "")).join("");
  const extra = read.table.headers.flatMap((h, c) =>
    c === read.what || c === read.price || read.answers.some((a) => a.column === c) ? [] : [{ c, name: text(h) }],
  );
  const rows = read.table.rows.map((cells, r) => {
    // The last row is the total.
    const i = r < pkg.rows.length ? r : -1;
    const more = extra.flatMap(({ c, name }) => {
      if (text(cells[c] ?? "") === "") return [];
      return [`<span class="qp-cell">${name ? `<span class="qt-what">${escapeHtml(name)}</span> ` : ""}<span class="qt-val">${input.inline(cells[c]!)}</span></span>`];
    });
    const printed = text(cells[read.what] ?? "");
    const tick = i < 0 ? "" : `<button type="button" class="qp-tick" aria-label="${escapeHtml(plain(printed))}" aria-pressed="${view.ticked[i]}" aria-disabled="true" tabindex="-1"></button>`;
    return (
      `<div class="qp-row${i < 0 ? " qp-total" : ""}${view.ticked[i] ? " qp-on" : ""}"${i < 0 ? "" : ` data-qp-row="${i}"`}>${tick}` +
      `<span class="qp-name">${input.inline(cells[read.what] ?? "")}</span> <span class="qp-price">${input.inline(cells[read.price] ?? "")}</span>` +
      (more.length > 0 ? ` <span class="qp-more">${more.join(" ")}</span>` : "") +
      `</div>`
    );
  });
  const data = { ...pkg, answers: pkg.answers.map(({ name, rows }) => ({ name, rows })) };
  return (
    `<div class="vc-plot qt-plot" ${RO} data-vc-plot="package" ${PACKAGE_ATTR}="${escapeHtml(JSON.stringify(data))}">` +
    `<div class="qt-boxes" style="--qt-rows:1">${answers}</div>` +
    `<div class="qp-rows" role="group" aria-label="${escapeHtml(L.package.rows)}">${rows.join("")}</div>` +
    (needs ? `<div class="qp-needs" role="status">${packageNeedsHtml(pkg, view, false, input.language)}</div>` : "") +
    `<div class="qp-sum" role="status" aria-atomic="true">${packageSumHtml(pkg, view, input.language)}</div>` +
    hintHtml(L.package.hint) +
    (visit ? visitHtml(visit, pkg, view.ticked, input.inline, input.language) : "")
  );
}

/** An answer's box: the button that picks it, its tags, and its rows if it has any. */
function answerBoxHtml(choice: string, label: string | undefined, recommended: boolean, input: QuestionTableViewInput, tag: string, rows: string): string {
  const name = escapeHtml(label ? `${input.text(choice)}: ${label}` : input.text(choice));
  const rec = recommended ? `<span class="qt-tag qt-rec">${escapeHtml(questionLabels(input.language).compare.recommended)}</span>` : "";
  return (
    `<div class="qt-box qt-answer" role="group" aria-label="${name}" data-qt-choice="${escapeHtml(choice)}"><div class="qt-top">` +
    `<button type="button" class="qt-pick" aria-pressed="false" aria-disabled="true" tabindex="-1">${name}</button>` +
    `<span class="qt-tags">${rec}${tag}</span></div>${rows}</div>`
  );
}

function boxesHtml(read: QuestionTable, input: QuestionTableViewInput, text: CellText): string {
  const labels = answerLabels(input.children, input.choices, text);
  const recommended = recommendedChoice(input);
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
    return [answerBoxHtml(answer.choice, labels.get(answer.choice), answer.choice === recommended, input, `<span class="qt-tag qt-you" hidden></span>`, rows)];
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
