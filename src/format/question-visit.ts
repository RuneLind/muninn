/**
 * «One visit, step by step»: a second table in a question card that is a package
 * (`question-table.ts`), with the headings Step, Who, Today, With it and Row, before
 * the list of answers. The last column names the package's rows, and a step is
 * changed when one of them is ticked. This file reads that table and the package's
 * `Needs` column, or says every reason why the reader shows the table as written.
 *
 * The reader's picture (`question-visit-view.ts`) and lint check 35 call the same
 * {@link readVisit}, so they cannot disagree. Pure, and out of the client's bundle.
 */

import type { Block, TableBlock } from "./markdown-ast.ts";
import { readCount } from "./question-price.ts";
import { answerListAt, cardTables, plain, readQuestionTable, type CellText, type QuestionTable } from "./question-table.ts";

/** The five headings, in lower case, in any order and in either language. */
const HEADS = { step: ["step", "steg"], who: ["who", "hvem"], today: ["today", "i dag"], after: ["with it", "med det"], row: ["row", "rad"] } as const;
const NEEDS_HEADS = ["needs", "trenger"];
const COUNT_HEADS = ["moments changed", "øyeblikk endret"];

export const VISIT_MIN_STEPS = 2;
export const VISIT_MAX_STEPS = 30;

/** One step; the cells as written, `lane` its place in {@link QuestionVisit.who}. */
export interface VisitStep {
  name: string;
  lane: number;
  today: string;
  after: string;
  /** The package's rows that change it, by their place there; none for a step that stays. */
  rows: number[];
}

export interface QuestionVisit {
  /** Who does the steps, as printed, in the order they first come. */
  who: string[];
  steps: VisitStep[];
}

/** Why the table is shown as written. `row` is the place of the fault among the
 *  rows of the visit's table, or of the package's when `of` says so. */
export interface VisitFault {
  en: string;
  no: string;
  row?: number;
  of?: "package";
}

export interface VisitRead {
  table: TableBlock;
  /** The table's place among the card's direct blocks. */
  at: number;
  /** Null when there are {@link faults}. */
  visit: QuestionVisit | null;
  faults: VisitFault[];
}

/** An empty cell, or a dash for one. */
const isNothing = (cell: string): boolean => /^[–—-]?$/.test(cell);

const headsOf = (table: TableBlock, text: CellText): string[] => table.headers.map((h) => plain(text(h)).toLowerCase());

function visitColumns(table: TableBlock, text: CellText): Record<keyof typeof HEADS, number> | null {
  const heads = headsOf(table, text);
  const at = Object.entries(HEADS).map(([key, words]) => [key, heads.findIndex((h) => (words as readonly string[]).includes(h))] as const);
  return heads.length === at.length && at.every(([, c]) => c >= 0) ? (Object.fromEntries(at) as Record<keyof typeof HEADS, number>) : null;
}

/** The number a row begins with, all of it: `1`, `2b`, `1.1`. The sign after it
 *  is no part of it, and `1` is not the number of «1.1 Button» or «1.5kg». */
const NUMBER_RE = /^(\d+\p{L}?(?:\.\d+\p{L}?)*)(?=\s|$|[.:)](?!\d))/u;
const NUMBER_ONLY_RE = /^(\d+\p{L}?(?:\.\d+\p{L}?)*)[.:)]?$/u;

/** The names that begin with the same parts between commas, one part a level. */
interface NameNode {
  next: Map<string, NameNode>;
  /** The rows whose whole name ends here: more than one when only capitals differ. */
  rows: number[];
}

export interface RowsNamed {
  /** Each row once, in the cell's order. */
  rows: number[];
  unknown: { said: string; why: "none" | "several" }[];
}

/**
 * Reads the cells that name rows of `names` with commas between them: by a whole
 * name, capitals or not (the one written exactly so first), else by a row's
 * number. A name may hold commas itself, and the longest one counts. The names are
 * a tree of their parts, so a cell is walked once and not compared run by run.
 */
export function rowReader(names: readonly string[]): (cell: string) => RowsNamed {
  const tree: NameNode = { next: new Map(), rows: [] };
  const numbers = new Map<string, number[]>();
  const keysOf = (s: string) => s.toLowerCase().split(",").map((part) => part.trimEnd());
  names.forEach((name, row) => {
    let node = tree;
    for (const key of keysOf(name)) {
      if (!node.next.has(key)) node.next.set(key, { next: new Map(), rows: [] });
      node = node.next.get(key)!;
    }
    node.rows.push(row);
    const number = NUMBER_RE.exec(name)?.[1]!.toLowerCase();
    if (number === undefined) return;
    if (!numbers.has(number)) numbers.set(number, []);
    numbers.get(number)!.push(row);
  });

  return (cell) => {
    const rows = new Set<number>();
    const unknown: RowsNamed["unknown"] = [];
    const parts = isNothing(cell) ? [] : cell.split(",");
    const keys = keysOf(cell);
    for (let i = 0; i < parts.length; ) {
      let end = i + 1;
      let found: readonly number[] = [];
      let node = tree.next.get(keys[i]!.trimStart());
      for (let k = i + 1; node; node = node.next.get(keys[k++]!)) if (node.rows.length > 0) [found, end] = [node.rows, k];
      if (found.length === 0) found = numbers.get(NUMBER_ONLY_RE.exec(keys[i]!.trimStart())?.[1] ?? "") ?? [];
      const said = plain(parts.slice(i, end).join(","));
      const row = found.length > 1 ? found.find((r) => names[r] === said) : found[0];
      if (row === undefined) unknown.push({ said, why: found.length === 0 ? "none" : "several" });
      else rows.add(row);
      i = end;
    }
    return { rows: [...rows], unknown };
  };
}

const q = (s: string): string => `«${s}»`;
const NO_ROW = {
  none: { en: "which is no row of the package", no: "som ikke er en rad i pakken" },
  several: { en: "which fits more than one row", no: "som passer på flere rader" },
};

const packageRows = (read: QuestionTable) => read.table.rows.slice(0, -1);
const rowNames = (read: QuestionTable, text: CellText): string[] => packageRows(read).map((r) => plain(text(r[read.what] ?? "")));

/** What each row of a package needs, from its column `Needs`: null with no such
 *  column, and the faults when a cell in it names something else than other rows. */
function readNeeds(read: QuestionTable, text: CellText): number[][] | VisitFault[] | null {
  const column = headsOf(read.table, text).findIndex((h) => NEEDS_HEADS.includes(h));
  if (column < 0) return null;
  const names = rowNames(read, text);
  const rowsNamed = rowReader(names);
  const faults: VisitFault[] = [];
  const needs = packageRows(read).map((r, row) => {
    const { rows, unknown } = rowsNamed(plain(text(r[column] ?? "")));
    const at = { row, of: "package" as const };
    for (const { said, why } of unknown) {
      faults.push({ ...at, en: `the row ${q(names[row]!)} needs ${q(said)}, ${NO_ROW[why].en}`, no: `raden ${q(names[row]!)} trenger ${q(said)}, ${NO_ROW[why].no}` });
    }
    if (rows.includes(row)) faults.push({ ...at, en: `the row ${q(names[row]!)} needs itself`, no: `raden ${q(names[row]!)} trenger seg selv` });
    return rows;
  });
  return faults.length > 0 ? faults : needs;
}

const areFaults = (v: number[][] | VisitFault[]): v is VisitFault[] => v.length > 0 && !Array.isArray(v[0]);

/** Per row of a package the rows it needs, or null: no such column, one that
 *  names no rows (it is then only text), or nothing in it. */
export function packageNeeds(read: QuestionTable, text: CellText): number[][] | null {
  const needs = readNeeds(read, text);
  return needs === null || areFaults(needs) || needs.every((n) => n.length === 0) ? null : needs;
}

/** The first table before the card's list of answers with the five headings, and
 *  what it says; null with no such table. `read` is the card's answer table. */
export function readVisit(children: readonly Block[], choices: readonly string[], read: QuestionTable | null, text: CellText): VisitRead | null {
  const list = answerListAt(children, choices, text);
  for (const { table, at } of cardTables(children)) {
    const columns = visitColumns(table, text);
    if (!columns || table === read?.table || (list >= 0 && at > list)) continue;
    const { visit, faults } = visitOf(table, columns, read, text);
    return { table, at, faults, visit: faults.length > 0 ? null : visit };
  }
  return null;
}

/** {@link readVisit} for a caller that has not read the card's answer table. */
export const readCardVisit = (children: readonly Block[], choices: readonly string[], text: CellText): VisitRead | null =>
  readVisit(children, choices, readQuestionTable(children, choices, text), text);

function visitOf(table: TableBlock, columns: Record<keyof typeof HEADS, number>, read: QuestionTable | null, text: CellText): { visit: QuestionVisit; faults: VisitFault[] } {
  const visit: QuestionVisit = { who: [], steps: [] };
  const only = (en: string, no: string) => ({ visit, faults: [{ en, no }] });
  if (read?.kind !== "package") {
    return only("the card has no package to tick: a table with ✓ under the answers, one price for each row and a total", "kortet har ingen pakke å krysse av i: en tabell med ✓ under svarene, én pris på hver rad og en sum");
  }
  const overlong = table.rows.flatMap((cells, row): VisitFault[] => {
    if (cells.length <= table.headers.length) return [];
    const name = plain(text(cells[columns.step]!));
    const [en, no] = name === "" ? [`step ${row + 1}`, `steg ${row + 1}`] : [`the step ${q(name)}`, `steget ${q(name)}`];
    return [{ row, en: `${en} has more cells than there are headings`, no: `${no} har flere celler enn det er overskrifter` }];
  });
  if (overlong.length > 0) return { visit, faults: overlong };
  const n = table.rows.length;
  if (n < VISIT_MIN_STEPS) return only("it has fewer than two steps", "den har færre enn to steg");
  if (n > VISIT_MAX_STEPS) return only(`it has ${n} steps, and ${VISIT_MAX_STEPS} is the most`, `den har ${n} steg, og ${VISIT_MAX_STEPS} er det meste`);

  const names = rowNames(read, text);
  const rowsNamed = rowReader(names);
  const faults: VisitFault[] = [];
  let rowsInDoubt = false;
  table.rows.forEach((cells, row) => {
    const said = (key: keyof typeof HEADS) => plain(text(cells[columns[key]] ?? ""));
    const name = said("step");
    const who = said("who");
    if (name === "") faults.push({ row, en: `step ${row + 1} has no name`, no: `steg ${row + 1} har ikke noe navn` });
    if (isNothing(who)) faults.push({ row, en: `the step ${q(name)} does not say who does it`, no: `steget ${q(name)} sier ikke hvem som gjør det` });
    let lane = visit.who.findIndex((w) => w.toLowerCase() === who.toLowerCase());
    if (lane < 0 && !isNothing(who)) lane = visit.who.push(who) - 1;
    const named = rowsNamed(said("row"));
    for (const u of named.unknown) {
      rowsInDoubt = true;
      faults.push({ row, en: `the step ${q(name)} names ${q(u.said)}, ${NO_ROW[u.why].en}`, no: `steget ${q(name)} viser til ${q(u.said)}, ${NO_ROW[u.why].no}` });
    }
    const contradicts = (en: string, no: string) => {
      rowsInDoubt = true;
      faults.push({ row, en: `the step ${q(name)} has ${en}`, no: `steget ${q(name)} har ${no}` });
    };
    const head = (key: keyof typeof HEADS) => q(plain(text(table.headers[columns[key]]!)));
    if (isNothing(said("after"))) {
      if (named.rows.length > 0) contradicts(`a row under ${head("row")}, and no new text under ${head("after")}`, `en rad under ${head("row")}, og ingen ny tekst under ${head("after")}`);
    } else if (isNothing(said("row")) && said("after") !== said("today")) {
      contradicts(`new text under ${head("after")}, and no row under ${head("row")} that changes it`, `ny tekst under ${head("after")}, og ingen rad under ${head("row")} som endrer det`);
    }
    visit.steps.push({
      name: cells[columns.step] ?? "",
      lane,
      today: cells[columns.today] ?? "",
      after: cells[columns.after] ?? "",
      rows: named.rows,
    });
  });
  // With an unknown row, or a step that contradicts itself, the counts are wrong for that reason alone.
  if (!rowsInDoubt) faults.push(...countFaults(read, names, visit, text));
  const needs = readNeeds(read, text);
  if (needs && areFaults(needs)) faults.push(...needs);
  return { visit, faults };
}

/** The rows whose «Moments changed» is another number than the steps give. */
function countFaults(read: QuestionTable, names: readonly string[], visit: QuestionVisit, text: CellText): VisitFault[] {
  const column = headsOf(read.table, text).findIndex((h) => COUNT_HEADS.includes(h));
  if (column < 0) return [];
  return packageRows(read).flatMap((r, row): VisitFault[] => {
    const cell = plain(text(r[column] ?? ""));
    const steps = visit.steps.filter((s) => s.rows.includes(row)).length;
    if ((isNothing(cell) ? 0 : readCount(cell)) === steps) return [];
    const said = isNothing(cell) ? "0" : cell;
    return [{
      row,
      of: "package",
      en: `the row ${q(names[row]!)} says ${said} under ${q(plain(text(read.table.headers[column]!)))}, and the steps give ${steps}`,
      no: `raden ${q(names[row]!)} sier ${said} under ${q(plain(text(read.table.headers[column]!)))}, og stegene gir ${steps}`,
    }];
  });
}

/** True when a step is changed by more than one row: the counts of the rows then
 *  add up to more than the steps that change. */
export const sharesSteps = (visit: QuestionVisit): boolean => visit.steps.some((s) => s.rows.length > 1);

/** True for the heading of the package's column that counts the steps. */
export const countsSteps = (heading: string): boolean => COUNT_HEADS.includes(heading.toLowerCase());
