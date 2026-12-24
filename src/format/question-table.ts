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

import { chartTable, columnDecimalComma, holdsCurrency, namesDate, readChart, readIntervalCell, totalRows, type ChartInterval, type ChartRead } from "./chart-block.ts";
import { headerKey } from "./delta-table.ts";
import type { Block, TableBlock } from "./markdown-ast.ts";
import { mixName, plain, saysNothing, type PackageRow, type QuestionPackage } from "./question-package.ts";

export { plain };

/** Turns a raw cell, heading, choice or list item into the text the reader
 *  prints for it: `readerCellText` (`web-format.ts`) with the caller's parked
 *  wikilinks as their text. Never `visibleText`, which drops `<1 day>`. */
export type CellText = (raw: string) => string;

export interface QuestionTable {
  /** `package`: ticks and a price in every row. Every other one is `compare`. */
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
  const price = columns.includes(-1) ? -1 : priceColumn(table, columns, what, befores[0] ?? -1, text);
  return {
    rows: price < 0 ? null : rowFaults(table, what, price, text),
    overlong: hasOverlongRow(table),
    twice: columns.filter((c) => c >= 0 && heads.lastIndexOf(heads[c]!) !== c).map((c) => heads[c]!),
    befores: befores.length > 1 ? befores.map((i) => heads[i]!) : [],
  };
}

/** The column naming the rows, or -1. */
const rowNameColumn = (answers: readonly number[], befores: readonly number[]): number => (answers.includes(0) || befores.includes(0) ? -1 : 0);

function rowFaults(table: TableBlock, what: number, price: number, text: CellText): RowFaults | null {
  if (what < 0) return { unnamed: true, empty: 0, alike: [], nothing: null };
  const totals = totalRows(chartTable(table, text).rawFirst);
  const names = table.rows.flatMap((r, i) => (totals[i] ? [] : [mixName(text(r[what] ?? ""))]));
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
    const price = priceColumn(table, columns, what, before, text);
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

/** What makes a table a package: only ticks or nothing under the answers, and
 *  a price in every row of the price column. That column, or -1. */
function priceColumn(table: TableBlock, answers: readonly number[], what: number, before: number, text: CellText): number {
  if (!onlyTicks(table, answers, text)) return -1;
  const price = meantPriceColumn(table, answers, what, before, text);
  return price >= 0 && priceFaults(table, price, text).size === 0 ? price : -1;
}

/** Which column stands as the price, before asking if it can be read: the first
 *  one, besides the names, the answers and the state before, with a
 *  currency by a number in at least half of the ordinary rows (a table has one
 *  or more). With none, the state before if it has them; else -1. A price column
 *  that cannot be read keeps its place, so no other column's sum steps in for it. */
export function meantPriceColumn(table: TableBlock, answers: readonly number[], what: number, before: number, text: CellText): number {
  const read = chartTable(table, text);
  const totals = totalRows(read.rawFirst);
  const ordinary = read.rows.filter((_, r) => !totals[r]);
  // A cell the reader reads as money counts too: `$-5` has no sign right by its number.
  const money = (cell: string) => holdsCurrency(cell) || !!readIntervalCell(cell, {})?.currency;
  const isPrice = (c: number) => ordinary.filter((r) => money(r[c]!)).length * 2 >= ordinary.length;
  const others = table.headers.flatMap((_, c) => (c === what || c === before || answers.includes(c) ? [] : [c]));
  return [...others, ...(before >= 0 ? [before] : [])].find(isPrice) ?? -1;
}

/** Why a row's cell is no price that can be added up. */
export type PriceFault =
  /** The range chart's own words: unread, empty, high end first, another unit or currency. */
  | { why: "chart"; says: string }
  /** A number with no currency. */
  | { why: "no-currency" }
  /** Three digits after its mark (`1.200`): thousands or a fraction. `says` is
   *  what the chart has against it besides, or null. */
  | { why: "ambiguous"; says: string | null };

/** The faulty rows of a price column, by row; none when every cell is a price
 *  in one currency and unit, low number first, that can mean one thing only. */
export function priceFaults(table: TableBlock, column: number, text: CellText): Map<number, PriceFault> {
  const read = readColumn(table, column, text);
  const { rows, rawFirst } = chartTable(table, text);
  const totals = totalRows(rawFirst);
  const says = new Map<number, string>();
  // A row has one at most. A currency that differs between rows is only a note on the chart.
  for (const f of read.findings) if (f.row !== undefined) says.set(f.row, f.message);
  // A total with a decimal comma says what a comma means in the prices above it
  // too. It only makes them unsure; it never chooses how they are read.
  const whole = columnDecimalComma(rows.map((r) => r[column]!));
  const faults = new Map<number, PriceFault>();
  rows.forEach((r, i) => {
    const value = readIntervalCell(r[column]!, totals[i] ? read.ctx : whole);
    const said = says.get(i);
    if (value?.currency && value.threeDecimals) faults.set(i, { why: "ambiguous", says: said ?? null });
    else if (said !== undefined) faults.set(i, { why: "chart", says: said });
    else if (!value?.currency) faults.set(i, { why: "no-currency" });
  });
  return faults;
}

/** A column as the range chart reads a cost column, its bold rows at the end
 *  included: what it found, and what it could not read, in its own words. What
 *  a comma means comes from the column's ordinary rows, never from another
 *  column or a total. */
export function readColumn(table: TableBlock, column: number, text: CellText): ChartRead {
  const read = chartTable(table, text);
  // Only this heading counts: another may be empty or the same. One the chart
  // cannot look up (`` ` `` alone) gets a name too.
  const name = headerKey(read.headers[column]!) ? read.headers[column]! : `column ${column + 1}`;
  const totals = totalRows(read.rawFirst);
  const own = columnDecimalComma(read.rows.flatMap((r, i) => (totals[i] ? [] : [r[column]!])));
  return readChart("range", { value: name }, { ...read, headers: read.headers.map((_, i) => (i === column ? name : "")) }, own);
}

type NumberRow = { value: ChartInterval; total: boolean };
const rowsOf = (read: ChartRead): NumberRow[] => (read.model?.kind === "range" ? read.model.rows : []);

const ABOUT_RE = /[~≈]|(?<!\p{L})ca\./iu;
/** A whole number of things: no unit, no range, nothing around it. */
const isCount = (v: ChartInterval): boolean => Number.isInteger(v.lo) && /^\d[\d\s,.]*$/u.test(v.text) && !v.threeDecimals;
/** A whole number from 1900 to 2099 with no thousands mark. */
const isYear = ({ lo, text }: ChartInterval): boolean => lo >= 1900 && lo <= 2099 && /^\d{4}/.test(text);

/** A package's data for `question-package.ts`, the answers in the table's own
 *  order, and per table row if it is a total. `recommended` is a `choices` entry
 *  or null. */
export function questionPackage(read: QuestionTable, recommended: string | null, text: CellText): QuestionPackage & { totals: boolean[] } {
  const { table, price } = read;
  const prices = readColumn(table, price, text);
  const all = rowsOf(prices);
  const ordinary = { ...table, rows: table.rows.filter((_, r) => !all[r]!.total) };
  const counted = table.headers.flatMap((h, c) => {
    if (c === read.what || c === read.before || c === price || read.answers.some((a) => a.column === c)) return [];
    // The heading names what is counted: a column with none, or one of dates or years, is shown as text.
    if (!/\p{L}/u.test(text(h)) || namesDate(text(h))) return [];
    const column = readColumn(ordinary, c, text);
    const rows = rowsOf(column);
    return column.findings.length === 0 && rows.length > 0 && rows.every((r) => isCount(r.value)) && !rows.every((r) => isYear(r.value)) ? [{ c, rows }] : [];
  });
  const kept = all.filter((r) => !r.total);
  const first = all[0]!.value;
  const comma = prices.ctx.decimalComma === true;
  const answers = [...read.answers].sort((a, b) => a.column - b.column);
  return {
    rows: ordinary.rows.map((r, i): PackageRow => {
      const { lo, hi, text: said } = kept[i]!.value;
      return { name: mixName(text(r[read.what] ?? "")), lo, hi, about: ABOUT_RE.test(said), counts: counted.map((k) => k.rows[i]!.value.lo) };
    }),
    answers: answers.map((a) => ({
      choice: a.choice,
      name: text(a.choice),
      rows: ordinary.rows.flatMap((r, i) => (isTick(text(r[a.column] ?? "")) ? [i] : [])),
    })),
    recommended: answers.findIndex((a) => a.choice === recommended),
    price: {
      label: plain(text(table.headers[price]!)),
      before: first.sign,
      after: (first.sign ? "" : `\u00a0${first.unit}`) + (first.measure ? (first.measure.startsWith("/") ? first.measure : `\u00a0${first.measure}`) : ""),
      decimals: Math.max(...kept.map((r) => r.value.decimals)),
      comma,
      group: thousandsMark(kept, comma),
    },
    counts: counted.map((k) => ({ label: plain(text(table.headers[k.c]!)), group: thousandsMark(k.rows, false) })),
    totals: all.map((r) => r.total),
  };
}

/** What a column's numbers put between thousands: a space, a comma, or nothing. */
function thousandsMark(rows: readonly NumberRow[], comma: boolean): string {
  const written = rows.map((r) => r.value.text);
  if (written.some((s) => /\d[\u0020\u00a0\u202f]\d{3}(?!\d)/.test(s))) return "\u00a0";
  return !comma && written.some((s) => /[1-9]\d{0,2},\d{3}(?!\d)/.test(s)) ? "," : "";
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
