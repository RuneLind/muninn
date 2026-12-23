/**
 * A question card's answer table: a plain pipe table in a `<Question>` with one
 * column per answer. The reader draws it as boxes side by side
 * (`question-table-view.ts`), and the writer's checks and the count script
 * (`src/wiki/writing-checks.ts`) read a card through the same functions, so
 * they cannot disagree on which card has one.
 *
 * It reads the card's parsed blocks, never its flattened text. Pure, and out
 * of the chat bundle: only the view and the checks import it.
 */

import { chartTable, readChart } from "./chart-block.ts";
import type { Block, TableBlock } from "./markdown-ast.ts";

/** Turns a raw cell, heading, choice or list item into the text the reader
 *  prints for it: `readerCellText` (`web-format.ts`) with the caller's parked
 *  wikilinks as their text. Never `visibleText`, which drops `<1 day>`. */
export type CellText = (raw: string) => string;

export interface QuestionTable {
  /** `package`: ticks and a price in every row. Every other one is `compare`. */
  kind: "compare" | "package";
  table: TableBlock;
  /** The table's place among the card's direct blocks. */
  at: number;
  /** One entry per `choices` entry, in that order. */
  answers: { choice: string; column: number }[];
  /** The column naming the rows, or -1 when the first column is an answer or
   *  the state before. */
  what: number;
  /** The column saying how things are before anything is chosen, or -1. */
  before: number;
}

export const BEFORE_HEADERS: ReadonlySet<string> = new Set(["before", "today", "før", "i dag"]);

/** A text as the matching of headings and choices reads it. */
export const plain = (s: string): string => s.normalize("NFC").replace(/\s+/g, " ").trim();

/** A cell that is a tick and nothing else. */
export function isTick(cell: string): boolean {
  return plain(cell) === "✓";
}

/** The card's direct pipe tables, with their place among its blocks. */
export function cardTables(children: readonly Block[]): { table: TableBlock; at: number }[] {
  return children.flatMap((b, at) => (b.type === "table" ? [{ table: b, at }] : []));
}

/** Per choice, the column whose heading is that answer, or -1. */
export function answerColumns(table: TableBlock, choices: readonly string[], text: CellText): number[] {
  const heads = table.headers.map((h) => plain(text(h)));
  return choices.map((c) => heads.indexOf(plain(text(c))));
}

/** A row with more cells than there are headings: the parser keeps the extra
 *  cell, so the row's answers may sit under the wrong heading. */
export function hasOverlongRow(table: TableBlock): boolean {
  return table.rows.some((r) => r.length > table.headers.length);
}

/** The headings of a table's columns for the state before, answers left out. */
const beforeColumns = (heads: readonly string[], answers: readonly number[]): number[] =>
  heads.flatMap((h, i) => (!answers.includes(i) && BEFORE_HEADERS.has(h.toLowerCase()) ? [i] : []));

/** What keeps a table that has a column per answer from being drawn; the
 *  writer's checks say it in words. */
export interface TableFaults {
  /** A row with more cells than headings. */
  overlong: boolean;
  /** The answers' headings written more than once. */
  twice: string[];
  /** The headings that name the state before, when there are two or more. */
  befores: string[];
}

export function tableFaults(table: TableBlock, choices: readonly string[], text: CellText): TableFaults {
  const heads = table.headers.map((h) => plain(text(h)));
  const columns = answerColumns(table, choices, text);
  const befores = beforeColumns(heads, columns);
  return {
    overlong: hasOverlongRow(table),
    twice: columns.filter((c) => c >= 0 && heads.lastIndexOf(heads[c]!) !== c).map((c) => heads[c]!),
    befores: befores.length > 1 ? befores.map((i) => heads[i]!) : [],
  };
}

/**
 * The first table directly in the card whose headings hold every answer, each
 * in its own column, and what it is. Null with no choices or no such table, and
 * when that table has one of the {@link TableFaults}: it stays as written, and
 * no later table steps in.
 */
export function readQuestionTable(children: readonly Block[], choices: readonly string[], text: CellText): QuestionTable | null {
  if (choices.length === 0) return null;
  for (const { table, at } of cardTables(children)) {
    const columns = answerColumns(table, choices, text);
    if (columns.includes(-1) || new Set(columns).size < columns.length) continue;
    const faults = tableFaults(table, choices, text);
    if (faults.overlong || faults.twice.length > 0 || faults.befores.length > 0) return null;
    const before = beforeColumns(table.headers.map((h) => plain(text(h))), columns)[0] ?? -1;
    const what = columns.includes(0) || before === 0 ? -1 : 0;
    return {
      kind: isPackage(table, columns, what, text) ? "package" : "compare",
      table,
      at,
      answers: choices.map((choice, i) => ({ choice, column: columns[i]! })),
      what,
      before,
    };
  }
  return null;
}

/** Only ticks or nothing under the answers, and another column with a price in every row. */
function isPackage(table: TableBlock, answers: readonly number[], what: number, text: CellText): boolean {
  if (!table.rows.every((r) => answers.every((c) => plain(text(r[c] ?? "")) === "" || isTick(text(r[c] ?? ""))))) return false;
  return table.headers.some((_, c) => c !== what && !answers.includes(c) && holdsPrices(table, c, text));
}

/** Every cell of the column is a price in one currency, low number first, as
 *  the range chart reads a cost column (its bold rows at the end included). */
function holdsPrices(table: TableBlock, column: number, text: CellText): boolean {
  const read = chartTable(table, text);
  // The column is found by its place: a heading may be empty or written twice.
  const headers = read.headers.map((_, i) => `column ${i}`);
  const { model, findings } = readChart("range", { value: headers[column]! }, { ...read, headers });
  // A currency that differs between rows is only a note on the chart.
  return model?.kind === "range" && findings.length === 0 && model.rows.every((r) => r.value.currency !== null);
}

/** The label an answer's list item gives it: `**A — Keep it:** why` is «Keep
 *  it» for `A`, "" for a bold part that is the answer alone, null for an item
 *  that is no answer's. */
function itemLabel(item: string, choice: string, text: CellText): string | null {
  const lead = /^\s*\*\*([\s\S]+?)\*\*/.exec(item);
  if (!lead) return null;
  const said = plain(text(lead[1]!)).replace(/[:.]$/, "").trim();
  const letter = plain(text(choice));
  if (said === letter) return "";
  if (!said.startsWith(letter)) return null;
  const rest = /^(?:\s+[—–-]\s+|:\s+)(.+)$/u.exec(said.slice(letter.length));
  return rest ? rest[1]! : null;
}

/** The place among the card's direct blocks of the list its answers begin in, or -1. */
export function answerListAt(children: readonly Block[], choices: readonly string[], text: CellText): number {
  return children.findIndex(
    (b) => (b.type === "ul" || b.type === "ol") && b.items.some((item) => choices.some((c) => itemLabel(item, c, text) !== null)),
  );
}

/** Each answer's label from the card's lists, for the ones that have one. Text
 *  after the list, or between two lists, does not matter. */
export function answerLabels(children: readonly Block[], choices: readonly string[], text: CellText): Map<string, string> {
  const items = children.flatMap((b) => (b.type === "ul" || b.type === "ol" ? b.items : []));
  const out = new Map<string, string>();
  for (const choice of choices) {
    const label = items.map((item) => itemLabel(item, choice, text)).find((l) => l !== null);
    if (label) out.set(choice, label);
  }
  return out;
}
