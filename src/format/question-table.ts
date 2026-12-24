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

import { CURRENCY_CODES, namesDate, totalRows } from "./chart-block.ts";
import type { Block, TableBlock } from "./markdown-ast.ts";
import { mixName, plain, saysNothing, type PackageRow, type QuestionPackage } from "./question-package.ts";
import { namesPrice, readCount, readPrices, thousandsMark, type PriceColumn, type PriceFault } from "./question-price.ts";

export { plain };

/** Turns a raw cell, heading, choice or list item into the text the reader
 *  prints for it: `readerCellText` (`web-format.ts`) with the caller's parked
 *  wikilinks as their text. Never `visibleText`, which drops `<1 day>`. */
export type CellText = (raw: string) => string;

export interface QuestionTable {
  /** `package`: ticks, and one column of prices. Every other one is `compare`. */
  kind: "compare" | "package";
  /** A package's price column, else -1. */
  price: number;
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
  /** A package whose rows cannot be told apart by their names; null for none. */
  rows: RowFaults | null;
}

/** An own mix is saved as the names of its rows, so each row needs one of its own. */
export interface RowFaults {
  /** No column names the rows: the first one is an answer or the state before. */
  unnamed: boolean;
  /** Rows with an empty name. */
  empty: number;
  /** Names two or more rows share, each once. */
  alike: string[];
  /** A name that is the word for no rows at all («nothing»). */
  nothing: string | null;
}

export function tableFaults(table: TableBlock, choices: readonly string[], text: CellText): TableFaults {
  const heads = table.headers.map((h) => plain(text(h)));
  const columns = answerColumns(table, choices, text);
  const befores = beforeColumns(heads, columns);
  const what = rowNameColumn(columns, befores);
  const price = columns.includes(-1) ? -1 : priceColumn(table, columns, what, text);
  return {
    rows: price < 0 ? null : rowFaults(table, what, text),
    overlong: hasOverlongRow(table),
    twice: columns.filter((c) => c >= 0 && heads.lastIndexOf(heads[c]!) !== c).map((c) => heads[c]!),
    befores: befores.length > 1 ? befores.map((i) => heads[i]!) : [],
  };
}

/** The column naming the rows, or -1. */
const rowNameColumn = (answers: readonly number[], befores: readonly number[]): number => (answers.includes(0) || befores.includes(0) ? -1 : 0);

function rowFaults(table: TableBlock, what: number, text: CellText): RowFaults | null {
  if (what < 0) return { unnamed: true, empty: 0, alike: [], nothing: null };
  const names = ordinaryRows(table).rows.map((r) => mixName(text(r[what] ?? "")));
  const alike = [...new Set(names.filter((n, i) => n !== "" && names.indexOf(n) !== i))];
  const faults = { unnamed: false, empty: names.filter((n) => n === "").length, alike, nothing: names.find(saysNothing) ?? null };
  return faults.empty > 0 || alike.length > 0 || faults.nothing !== null ? faults : null;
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
    if (faults.overlong || faults.twice.length > 0 || faults.befores.length > 0 || faults.rows) return null;
    const before = beforeColumns(table.headers.map((h) => plain(text(h))), columns)[0] ?? -1;
    const what = rowNameColumn(columns, before < 0 ? [] : [before]);
    const price = priceColumn(table, columns, what, text);
    return {
      kind: price < 0 ? "compare" : "package",
      price,
      table,
      at,
      answers: choices.map((choice, i) => ({ choice, column: columns[i]! })),
      what,
      before,
    };
  }
  return null;
}

/** Only ticks or nothing under the answers. */
export function onlyTicks(table: TableBlock, answers: readonly number[], text: CellText): boolean {
  return table.rows.every((r) => answers.every((c) => plain(text(r[c] ?? "")) === "" || isTick(text(r[c] ?? ""))));
}

/** What makes a table a package: only ticks or nothing under the answers, one
 *  column with a price's name, and a price in each of its cells. That column, or -1. */
function priceColumn(table: TableBlock, answers: readonly number[], what: number, text: CellText): number {
  if (!onlyTicks(table, answers, text)) return -1;
  const { named, read } = readPriceColumn(table, answers, what, text);
  return read && "prices" in read ? named[0]! : -1;
}

/** The columns with a price's name, but for an answer's and the one that names
 *  the rows, and what stands in it when there is one. */
export function readPriceColumn(table: TableBlock, answers: readonly number[], what: number, text: CellText): { named: number[]; read: PriceColumn | PriceFault | null } {
  const named = table.headers.flatMap((h, c) => (c !== what && !answers.includes(c) && namesPrice(plain(text(h))) ? [c] : []));
  return { named, read: named.length === 1 ? readPrices(ordinaryCells(table, named[0]!, text)) : null };
}

/** The rows that are no total, as written, and per table row if it is one: the
 *  bold names at the end, as in the cost chart. A total's price is never read. */
export function ordinaryRows(table: TableBlock): { rows: string[][]; totals: boolean[] } {
  const totals = totalRows(table.rows.map((r) => r[0] ?? ""));
  return { rows: table.rows.filter((_, i) => !totals[i]), totals };
}

/** A column's cells in the ordinary rows. One with struck text stays as
 *  written, which is no number: its print does not say what was struck. */
export function ordinaryCells(table: TableBlock, column: number, text: CellText): string[] {
  return ordinaryRows(table).rows.map((r) => ((r[column] ?? "").includes("~~") ? r[column]! : text(r[column] ?? "")));
}

const NAMES_CURRENCY_RE = new RegExp(`\\p{Sc}|(?<![\\p{L}\\p{N}])(?:kr|${[...CURRENCY_CODES].join("|")})(?![\\p{L}\\p{N}])`, "iu");

/** A column of whole numbers to add up. The heading says what is counted, so one
 *  with no letter, of dates, or of money is text; and so is a column of years. */
function countColumn(table: TableBlock, column: number, text: CellText): { label: string; group: string; values: number[] } | null {
  const label = plain(text(table.headers[column]!));
  if (!/\p{L}/u.test(label) || namesDate(label) || NAMES_CURRENCY_RE.test(label)) return null;
  const cells = ordinaryCells(table, column, text);
  const values = cells.flatMap((c) => readCount(c) ?? []);
  if (values.length < cells.length || values.every((n) => n >= 1900 && n <= 2099)) return null;
  return { label, group: thousandsMark(cells), values };
}

/** A package's data for `question-package.ts`, the answers in the table's own
 *  order, and per table row if it is a total. `recommended` is a `choices` entry
 *  or null. */
export function questionPackage(read: QuestionTable, recommended: string | null, text: CellText): QuestionPackage & { totals: boolean[] } {
  const { table, price } = read;
  const { rows, totals } = ordinaryRows(table);
  const { prices, ...form } = readPrices(ordinaryCells(table, price, text)) as PriceColumn;
  const counted = table.headers.flatMap((_, c) => (c === read.what || c === read.before ? [] : (countColumn(table, c, text) ?? [])));
  const answers = [...read.answers].sort((a, b) => a.column - b.column);
  return {
    rows: rows.map((r, i): PackageRow => ({ name: mixName(text(r[read.what] ?? "")), ...prices[i]!, counts: counted.map((k) => k.values[i]!) })),
    answers: answers.map((a) => ({
      choice: a.choice,
      name: text(a.choice),
      rows: rows.flatMap((r, i) => (isTick(text(r[a.column] ?? "")) ? [i] : [])),
    })),
    recommended: answers.findIndex((a) => a.choice === recommended),
    price: { label: plain(text(table.headers[price]!)), ...form },
    counts: counted.map(({ label, group }) => ({ label, group })),
    totals,
  };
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
