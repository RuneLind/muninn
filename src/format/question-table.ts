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

import { CURRENCY_CODES, holdsCurrency, namesDate, totalRows } from "./chart-block.ts";
import type { Block, TableBlock } from "./markdown-ast.ts";
import { mixName, plain, saysNothing, type PackageRow, type QuestionPackage } from "./question-package.ts";
import { hasPriceWord, namesPrice, perPeriod, readCount, readPrices, thousandsMark, type PriceColumn, type PriceFault } from "./question-price.ts";

export { plain };

/** Turns a raw cell, heading, choice or list item into the text the reader
 *  prints for it: `readerCellText` (`web-format.ts`) with the caller's parked
 *  wikilinks as their text. Never `visibleText`, which drops `<1 day>`. */
export type CellText = (raw: string) => string;

export interface QuestionTable {
  /** `package`: {@link readPackage} finds nothing that puts its sum in doubt.
   *  Every other one is `compare`. */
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

/** What a cell prints, or null when it has markup that is not bold, italic or
 *  code around all of it: a link, struck text, an image or a tag, whose print
 *  does not say what the writer meant. A price, a count and a ✓ are read by this. */
function bareText(raw: string, text: CellText): string | null {
  let inner = plain(raw);
  for (let m; (m = /^([*_`])(.+)\1$/.exec(inner)); ) inner = m[2]!;
  return inner === plain(text(raw)) ? inner : null;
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
  const price = columns.includes(-1) ? -1 : priceColumn(readPackage(table, columns, what, text));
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
    const price = priceColumn(readPackage(table, columns, what, text));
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

/** Why the prices of a table that looks like a package are not added up. `row`
 *  is the name of the row at fault, `cell` what its cell prints. */
export type PackageFault =
  | { why: "total-name"; row: string }
  | { why: "total-cell" | "answer"; row: string; cell: string }
  | { why: "names" | "columns" | "column-name" | "quantity"; heads: string[] }
  | { why: PriceFault["why"]; heads: string[]; row: string; cell: string };

/** A heading that numbers the rows, or the start of one for how many. */
const NUMBER_WORDS = "#|nr|no|number";
const NUMBER_HEAD_RE = new RegExp(`^(?:${NUMBER_WORDS}|id)\\.?$`, "i");

/** A total's name: one that starts with a word of the first list, is one of the
 *  second, or ends in the word `total` or `sum`. */
const TOTAL_STARTS = "(?:grand )?totals?|total(?:t|sum|pris|kostnad|kostnader|beløp)|totale kostnader|sum|sub-?total|delsum|sluttsum|tilsammen|samlet";
const TOTAL_NAMES = "i alt|alt|alt i alt|til sammen|alt sammen|hele pakken|begge|all|in all|everything|everything together|overall|both|combined|full package";
const TOTAL_NAME_RE = new RegExp(`^(?:(?:${TOTAL_STARTS})(?![\\p{L}\\p{N}_])|(?:${TOTAL_NAMES})$)|(?<![\\p{L}\\p{N}_])(?:total|sum)$`, "iu");
const namesTotal = (name: string): boolean => TOTAL_NAME_RE.test(name.replace(/^= ?/, "").replace(/:$/, "").replace(/ ?\([^()]*\)$/, "").replace(/:$/, ""));

/** A heading for how many of a row there are: its price may be for one. `Number
 *  of <word>` and `Antall <word>` say so exactly when `<word>` alone does, so
 *  `Number of seats` is one and `Number of faults` is a count of faults. */
const AMOUNT_WORDS = "number|qty|quantity|count|amount|how many|antall|ant|mengde";
const PIECE_WORDS = "stk|stykk|stykker|pcs?|pieces|units|items|copies|seats|licen[cs]es|enheter|lisenser|plasser";
const howMany = (things: string) =>
  new RegExp(`^(?:(?:${NUMBER_WORDS}|${AMOUNT_WORDS})\\.?(?: of)? )?(?:${things})(?:\\.? stk| needed)*\\.?(?: ?\\([^()]*\\))?:?$`, "iu");
const QUANTITY_RE = howMany(`${AMOUNT_WORDS}|(?:${PIECE_WORDS})(?: of .+)?`);
/** One for how many periods: the same beside a price for one of them. */
const PERIODS_RE = howMany("months|years|weeks|måneder|mnd|år|uker");

const MONEY_WORDS = "[tm]?kr|kroner?|mnok|dollars?|euros?";
const NAMES_CURRENCY_RE = new RegExp(`\\p{Sc}|(?<![\\p{L}\\p{N}])(?:${MONEY_WORDS}|${[...CURRENCY_CODES].join("|")})(?![\\p{L}\\p{N}])`, "iu");
const MONEY_CELL_RE = new RegExp(`\\d ?(?:${MONEY_WORDS})(?![\\p{L}\\p{N}])|\\d,[-–](?!\\d)`, "iu");
/** `5k`, `5 mill.`: not between a number and its currency, for {@link holdsMoney}. */
const THOUSANDS_RE = /(?<=\d) ?(?:k|m|mill|mrd|thousand|million|tusen|millioner)\.?(?!\p{L})/giu;

/** True for a cell with money anywhere in it, also in a form that is no price. */
function holdsMoney(cell: string): boolean {
  const written = cell.replace(THOUSANDS_RE, "");
  return holdsCurrency(written) || MONEY_CELL_RE.test(written);
}

/**
 * The one judgement of what is a package, for the reader and for the writer's
 * check: the price column, or the first thing in a fixed order that puts the sum
 * in doubt. Null for a table that is no package and has nothing to say about it:
 * - no column but the names and the answers has money or a price's name;
 * - a row has words under an answer, or a number with no ✓ or no price's name in
 *   the table: a comparison;
 * - it has no ✓, and no other mark beside a column with a price's name.
 */
export function readPackage(table: TableBlock, answers: readonly number[], what: number, text: CellText): { price: number } | PackageFault | null {
  const heads = table.headers.map((h) => plain(text(h)));
  const { rows, totals } = ordinaryRows(table);
  const money = heads.flatMap((h, c) =>
    c !== what && !answers.includes(c) && (hasPriceWord(h) || NAMES_CURRENCY_RE.test(h) || rows.some((r) => holdsMoney(text(r[c] ?? "")))) ? [c] : [],
  );
  if (money.length === 0) return null;
  const nameOf = (r: readonly string[]) => plain(text(r[0] ?? ""));
  // What stands under the answers that is neither a ✓ nor nothing.
  const under = table.rows.flatMap((r, i) => answers.map((c) => ({ row: nameOf(r), total: totals[i]!, raw: r[c] ?? "", cell: plain(text(r[c] ?? "")) })));
  const odd = under.filter(({ raw }) => !["✓", ""].includes(bareText(raw, text) ?? "?"));
  const ticked = under.some(({ cell }) => cell === "✓");
  const priced = money.some((c) => hasPriceWord(heads[c]!));
  const marks = odd.filter((u) => !u.total && !namesTotal(u.row));
  if (marks.some(({ cell }) => hasWords(cell) || (/\d/.test(cell) && !(ticked && priced)))) return null;

  const fault = ((): PackageFault | null => {
    if (what >= 0 && (NUMBER_HEAD_RE.test(heads[what]!) || !rows.some((r) => /\p{L}/u.test(nameOf(r))))) return { why: "names", heads: [heads[what]!] };
    const total = rows.map(nameOf).find(namesTotal);
    if (total !== undefined) return { why: "total-name", row: total };
    const sum = odd.find((u) => u.total);
    if (sum) return { why: "total-cell", row: sum.row, cell: sum.cell };
    if (marks[0]) return { why: "answer", row: marks[0].row, cell: marks[0].cell };
    const named = money.map((c) => heads[c]!);
    if (money.length > 1) return { why: "columns", heads: named };
    if (!namesPrice(named[0]!)) return { why: "column-name", heads: named };
    const beside = heads.filter((_, c) => c !== what && !answers.includes(c));
    const many = beside.find((h) => QUANTITY_RE.test(h));
    if (many !== undefined) return { why: "quantity", heads: [many] };
    const read = readPrices(ordinaryCells(table, money[0]!, text));
    if ("prices" in read) {
      const periods = perPeriod(read) ? beside.find((h) => PERIODS_RE.test(h)) : undefined;
      return periods === undefined ? null : { why: "quantity", heads: [periods] };
    }
    const row = rows[read.row]!;
    return { why: read.why, heads: named, row: nameOf(row), cell: plain(text(row[money[0]!] ?? "")) };
  })();
  if (!fault) return { price: money[0]! };
  return ticked || (marks.length > 0 && priced) ? fault : null;
}

/** True for a cell that says something in words. A mark (`–`, `✅`), one letter
 *  (`x`), yes or no, and an amount of money do not. */
function hasWords(cell: string): boolean {
  const letters = cell.replace(/\P{L}/gu, "").toLowerCase();
  return letters.length > 1 && !["yes", "no", "ja", "nei"].includes(letters) && !holdsMoney(cell);
}

const priceColumn = (read: ReturnType<typeof readPackage>): number => (read && "price" in read ? read.price : -1);

/** The rows that are no total, as written, and per table row if it is one: the
 *  bold names at the end, as in the cost chart. A total's price is never read. */
export function ordinaryRows(table: TableBlock): { rows: string[][]; totals: boolean[] } {
  const totals = totalRows(table.rows.map((r) => r[0] ?? ""));
  return { rows: table.rows.filter((_, i) => !totals[i]), totals };
}

const ordinaryCells = (table: TableBlock, column: number, text: CellText): (string | null)[] => ordinaryRows(table).rows.map((r) => bareText(r[column] ?? "", text));

/** A column of whole numbers to add up. The heading says what is counted, so one
 *  with no letter or of dates is text; and so is a column of years. */
function countColumn(table: TableBlock, column: number, text: CellText): { label: string; group: string; values: number[] } | null {
  const label = plain(text(table.headers[column]!));
  if (!/\p{L}/u.test(label) || namesDate(label)) return null;
  const cells = ordinaryCells(table, column, text);
  const values = cells.flatMap((c) => readCount(c) ?? []);
  if (values.length < cells.length || values.every((n) => n >= 1900 && n <= 2099)) return null;
  return { label, group: thousandsMark(cells as string[]), values };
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
