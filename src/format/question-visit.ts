/**
 * «One visit, step by step»: a second table in a question card that is a package
 * (`question-table.ts`), with the headings Step, Who, Today, With it and Row, before
 * the list of answers. The last column names the package's rows, and a step is
 * changed when one of them is ticked. This file reads that table and the package's
 * `Needs` column, or says every reason why the reader shows the table as written.
 *
 * The reader's picture (`question-visit-view.ts`) and lint check 35 call the same
 * {@link readVisits}, so they cannot disagree. Pure, and out of the client's bundle.
 */

import type { Block, TableBlock } from "./markdown-ast.ts";
import { readCount } from "./question-price.ts";
import { answerListAt, cardTables, plain, type CellText, type QuestionTable } from "./question-table.ts";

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
  /** What names no one row; `comma` is an empty place beside a comma, told once. */
  unknown: { said: string; why: "none" | "several" | "comma" }[];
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
    let comma = false;
    for (let i = 0; i < parts.length; ) {
      let end = i + 1;
      let found: readonly number[] = [];
      let node = tree.next.get(keys[i]!.trimStart());
      for (let k = i + 1; node; node = node.next.get(keys[k++]!)) if (node.rows.length > 0) [found, end] = [node.rows, k];
      if (found.length === 0) found = numbers.get(NUMBER_ONLY_RE.exec(keys[i]!.trimStart())?.[1] ?? "") ?? [];
      const said = plain(parts.slice(i, end).join(","));
      const row = found.length > 1 ? found.find((r) => names[r] === said) : found[0];
      if (row !== undefined) rows.add(row);
      else if (said !== "") unknown.push({ said, why: found.length === 0 ? "none" : "several" });
      else if (!comma) {
        comma = true;
        unknown.push({ said, why: "comma" });
      }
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

/** What is wrong with one entry of a cell under `heading`; `en` and `no` are who
 *  says it, and the verb before a name. */
function unknownFault({ said, why }: RowsNamed["unknown"][number], heading: string, en: [string, string], no: [string, string]): { en: string; no: string } {
  if (why === "comma") return { en: `${en[0]} has a comma too many under ${q(heading)}`, no: `${no[0]} har et komma for mye under ${q(heading)}` };
  return { en: `${en.join(" ")} ${q(said)}, ${NO_ROW[why].en}`, no: `${no.join(" ")} ${q(said)}, ${NO_ROW[why].no}` };
}

const packageRows = (read: QuestionTable) => read.table.rows.slice(0, -1);
const rowNames = (read: QuestionTable, text: CellText): string[] => packageRows(read).map((r) => plain(text(r[read.what] ?? "")));

export interface PackageNeeds {
  /** Per row the other rows it needs, or null when none needs another. */
  needs: number[][] | null;
  /** One for each entry that names something else than another row. */
  faults: VisitFault[];
}

/** What a package's column `Needs` says. `isText`: no cell in it names a row, so
 *  with no visit in the card it is an ordinary column. */
function readNeeds(read: QuestionTable, text: CellText): PackageNeeds & { isText: boolean } {
  const column = headsOf(read.table, text).findIndex((h) => NEEDS_HEADS.includes(h));
  if (column < 0) return { needs: null, faults: [], isText: true };
  const heading = plain(text(read.table.headers[column]!));
  const names = rowNames(read, text);
  const rowsNamed = rowReader(names);
  const faults: VisitFault[] = [];
  let isText = true;
  const needs = packageRows(read).map((r, row) => {
    const { rows, unknown } = rowsNamed(plain(text(r[column] ?? "")));
    const at = { row, of: "package" as const };
    if (rows.length > 0) isText = false;
    for (const u of unknown) faults.push({ ...at, ...unknownFault(u, heading, [`the row ${q(names[row]!)}`, "needs"], [`raden ${q(names[row]!)}`, "trenger"]) });
    if (rows.includes(row)) faults.push({ ...at, en: `the row ${q(names[row]!)} needs itself`, no: `raden ${q(names[row]!)} trenger seg selv` });
    return rows.filter((r) => r !== row);
  });
  return { needs: needs.every((n) => n.length === 0) ? null : needs, faults, isText };
}

/** {@link readNeeds} of a card's answer table, nothing for a text column or no
 *  package. The faults are the card's own to tell only when it has no visit:
 *  with one they are among the visit's. */
export function packageNeeds(read: QuestionTable | null, text: CellText): PackageNeeds {
  const { needs, faults, isText } = read?.kind === "package" ? readNeeds(read, text) : { needs: null, faults: [], isText: true };
  return isText ? { needs: null, faults: [] } : { needs, faults };
}

/** The tables before the card's list of answers with the five headings, and what
 *  they say. A card has one visit, the first; every later one has that as its
 *  fault. `read` is the card's answer table. */
export function readVisits(children: readonly Block[], choices: readonly string[], read: QuestionTable | null, text: CellText): VisitRead[] {
  const list = answerListAt(children, choices, text);
  const out: VisitRead[] = [];
  for (const { table, at } of cardTables(children)) {
    const columns = visitColumns(table, text);
    if (!columns || table === read?.table || (list >= 0 && at > list)) continue;
    const { visit, faults } = out.length === 0 ? visitOf(table, columns, read, text) : { visit: null, faults: [SECOND] };
    out.push({ table, at, faults, visit: faults.length > 0 ? null : visit });
  }
  return out;
}

const SECOND: VisitFault = { en: "a card has one visit, and there is one above this", no: "et kort har ett besøk, og det står ett over dette" };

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
      faults.push({ row, ...unknownFault(u, plain(text(table.headers[columns.row]!)), [`the step ${q(name)}`, "names"], [`steget ${q(name)}`, "viser til"]) });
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
  faults.push(...readNeeds(read, text).faults);
  return { visit, faults };
}

/** The rows whose «Moments changed» is another number than the steps give, and the
 *  total when it is neither the steps that change nor the rows added up: two rows
 *  can change the same step. */
function countFaults(read: QuestionTable, names: readonly string[], visit: QuestionVisit, text: CellText): VisitFault[] {
  const column = headsOf(read.table, text).findIndex((h) => COUNT_HEADS.includes(h));
  if (column < 0) return [];
  const heading = q(plain(text(read.table.headers[column]!)));
  const faults = packageRows(read).flatMap((r, row): VisitFault[] => {
    const cell = plain(text(r[column] ?? ""));
    const steps = visit.steps.filter((s) => s.rows.includes(row)).length;
    if ((isNothing(cell) ? 0 : readCount(cell)) === steps) return [];
    const said = isNothing(cell) ? "0" : cell;
    return [{
      row,
      of: "package",
      en: `the row ${q(names[row]!)} says ${said} under ${heading}, and the steps give ${steps}`,
      no: `raden ${q(names[row]!)} sier ${said} under ${heading}, og stegene gir ${steps}`,
    }];
  });
  const last = read.table.rows.at(-1)!;
  const total = plain(text(last[column] ?? ""));
  const change = visit.steps.filter((s) => s.rows.length > 0).length;
  const added = visit.steps.reduce((sum, s) => sum + s.rows.length, 0);
  if (isNothing(total) || [change, added].includes(readCount(total) ?? -1)) return faults;
  const [en, no] =
    change === added
      ? [`${change} would be right`, `${change} ville vært riktig`]
      : [`right would be ${change}, the steps that change, or ${added}, the rows added up`, `riktig ville vært ${change}, stegene som endres, eller ${added}, radene lagt sammen`];
  const name = q(plain(text(last[read.what] ?? "")));
  return [...faults, { row: names.length, of: "package", en: `the total ${name} says ${total} under ${heading}, and ${en}`, no: `summen ${name} sier ${total} under ${heading}, og ${no}` }];
}

/** True when a step is changed by more than one row: the counts of the rows then
 *  add up to more than the steps that change. */
export const sharesSteps = (visit: QuestionVisit): boolean => visit.steps.some((s) => s.rows.length > 1);

/** True for the heading of the package's column that counts the steps. */
export const countsSteps = (heading: string): boolean => COUNT_HEADS.includes(heading.toLowerCase());
