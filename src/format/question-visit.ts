/**
 * «One visit, step by step»: a second table in a question card that is a package
 * (`question-table.ts`), with the headings Step, Who, Today, With it and Row, before
 * the list of answers. The last column names the package's rows, and a step is
 * changed when one of them is ticked. This file reads that table and the package's
 * `Needs` column, or says why the reader shows the table as written. A fault in
 * the table as a whole, or a row with a cell too many, hides the other faults in the
 * table. An unknown row, or a step that contradicts itself, hides the ones in the counts.
 * Nothing hides a mistake under `Needs`.
 *
 * The reader's picture (`question-visit-view.ts`) and lint check 35 call the same
 * {@link readVisits}, so they cannot disagree. Pure, and out of the client's bundle.
 */

import type { Block, TableBlock } from "./markdown-ast.ts";
import { ROW_NUMBER_RE } from "./question-package.ts";
import { readCount } from "./question-price.ts";
import { answerListAt, cardTables, plain, type CellText, type QuestionTable } from "./question-table.ts";

/** The five headings, in lower case, in any order and in either language. */
const HEADS = { step: ["step", "steg"], who: ["who", "hvem"], today: ["today", "i dag"], after: ["with it", "med det"], row: ["row", "rad"] } as const;
const NEEDS_HEADS = ["needs", "trenger"];
const COUNT_HEADS = ["moments changed", "øyeblikk endret"];

export const VISIT_MIN_STEPS = 2;
export const VISIT_MAX_STEPS = 30;
/** The most commas in a cell that names rows: one with more is not read. */
export const VISIT_MAX_COMMAS = 20;
/** The most mistakes told one by one under `Needs`. */
const MAX_NEEDS_FAULTS = 100;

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

/** A cell that is a row's number alone, as {@link ROW_NUMBER_RE} reads it. */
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
  /** What names no one row; `comma` is an empty place beside a comma, told once.
   *  `long` is a cell with too many commas, and `said` is how many. */
  unknown: ({ said: string; why: "none" | "comma" | "long" } | { said: string; why: "several"; ways: [string[], string[]] })[];
}

/** One place in a cell that names a row: the parts up to `end`, and every row they
 *  can mean. `exact`: written as one row's name is, which leaves no doubt. */
interface Run {
  end: number;
  rows: number[];
  exact: boolean;
}

function follow(from: number, end: number, pick: (at: number) => Run | undefined): Run[] {
  const out: Run[] = [];
  for (let at = from; at < end; at = out.at(-1)!.end) out.push(pick(at)!);
  return out;
}

/** The parts from `from` to `end` as names written exactly so, the longest first, or null. */
function exactly(ways: ReadonlyMap<number, Run[]>, from: number, end: number): Run[] | null {
  const next = new Map<number, Run>();
  for (let at = end - 1; at >= from; at--) {
    const run = ways.get(at)?.findLast((r) => r.exact && (r.end === end || next.has(r.end)));
    if (run) next.set(at, run);
  }
  return next.has(from) ? follow(from, end, (at) => next.get(at)) : null;
}

/**
 * Reads the cells that name rows of `names` with commas between them: by a whole
 * name, or by a row's number. A name may hold commas itself, so a cell can often be
 * read in several ways. Each stretch that not every way divides is read on its own:
 * as names written exactly so when all of it can be, the longest first, else in the
 * only way there is. With two ways or more it names no row, and the fault shows two of them.
 * Names and cells are as {@link plain} gives them.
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
    const number = ROW_NUMBER_RE.exec(name)?.[1]!.toLowerCase();
    if (number === undefined) return;
    if (!numbers.has(number)) numbers.set(number, []);
    numbers.get(number)!.push(row);
  });

  return (cell) => {
    const parts = isNothing(cell) ? [] : cell.split(",");
    if (parts.length - 1 > VISIT_MAX_COMMAS) return { rows: [], unknown: [{ said: String(parts.length - 1), why: "long" }] };
    const keys = keysOf(cell);
    // Where each part begins and ends in the cell, without the spaces beside its commas.
    let place = 0;
    const from = parts.map((part) => (place += part.length + 1) - part.trimStart().length - 1);
    const to = parts.map((part, i) => from[i]! + part.trim().length);
    const said = (i: number, end: number) => cell.slice(from[i]!, Math.max(from[i]!, to[end - 1]!));
    const isExact = (row: number, i: number, end: number) => names[row]!.length === to[end - 1]! - from[i]! && cell.startsWith(names[row]!, from[i]!);
    const runs = parts.map((_, i): Run[] => {
      const found: Run[] = [];
      const add = (end: number, rows: number[]) => {
        const exact = rows.length > 1 ? rows.filter((row) => isExact(row, i, end)) : rows;
        found.push({ end, rows: exact.length > 0 ? exact : rows, exact: exact.length === 1 && isExact(exact[0]!, i, end) });
      };
      const numbered = numbers.get(NUMBER_ONLY_RE.exec(keys[i]!.trimStart())?.[1] ?? "") ?? [];
      let node = tree.next.get(keys[i]!.trimStart());
      const alone = [...new Set([...(node?.rows ?? []), ...numbered])];
      if (alone.length > 0) add(i + 1, alone);
      for (let k = i + 1; (node = node?.next.get(keys[k]!)); k++) if (node.rows.length > 0) add(k + 1, node.rows);
      return found;
    });

    const rows = new Set<number>();
    const unknown: RowsNamed["unknown"] = [];
    let comma = false;
    for (let i = 0; i < parts.length; ) {
      // As far as names reach from here, and of them the ones on a way all the way there.
      const reached = new Set([i]);
      for (const at of reached) for (const { end } of runs[at] ?? []) reached.add(end);
      const far = Math.max(...reached);
      const ways = new Map<number, Run[]>();
      for (let at = far - 1; at >= i; at--) {
        const on = reached.has(at) ? runs[at]!.filter((run) => run.end === far || ways.has(run.end)) : [];
        if (on.length > 0) ways.set(at, on);
      }
      if (far === i) {
        const none = said(i, i + 1);
        if (none !== "") unknown.push({ said: none, why: "none" });
        else if (!comma) {
          comma = true;
          unknown.push({ said: none, why: "comma" });
        }
        i++;
        continue;
      }
      while (i < far) {
        // The stretch from here to the first place that every way stops at.
        let end = i + 1;
        for (let at = i; at < end; at++) for (const run of ways.get(at) ?? []) end = Math.max(end, run.end);
        const first = ways.get(i)!;
        const exact = exactly(ways, i, end);
        if (exact) for (const run of exact) rows.add(run.rows[0]!);
        else if (first.length === 1 && first[0]!.rows.length === 1) rows.add(first[0]!.rows[0]!);
        else {
          const named = (pick: 0 | -1) => follow(i, end, (at) => ways.get(at)!.at(pick)).map((run) => names[run.rows[0]!]!);
          const two: [string[], string[]] = first.length > 1 ? [named(-1), named(0)] : [[names[first[0]!.rows[0]!]!], [names[first[0]!.rows[1]!]!]];
          unknown.push({ said: said(i, end), why: "several", ways: two });
        }
        i = end;
      }
    }
    return { rows: [...rows], unknown };
  };
}

/** A text in quotes, cut when it is long: a name is told once for each mistake in its row. */
const q = (s: string): string => `«${s.length > 120 ? `${s.slice(0, 119)}…` : s}»`;

/** What is wrong with one entry of a cell under `heading`; `en` and `no` are who
 *  says it, and the verb before a name. */
function unknownFault(entry: RowsNamed["unknown"][number], heading: string, en: [string, string], no: [string, string]): { en: string; no: string } {
  const { said, why } = entry;
  if (why === "comma") return { en: `${en[0]} has a comma too many under ${q(heading)}`, no: `${no[0]} har et komma for mye under ${q(heading)}` };
  if (why === "long") return { en: `${en[0]} has ${said} commas under ${q(heading)}, and ${VISIT_MAX_COMMAS} is the most`, no: `${no[0]} har ${said} komma under ${q(heading)}, og ${VISIT_MAX_COMMAS} er det meste` };
  if (why === "several") {
    const [one, other] = entry.ways.map((names) => names.map(q).join(" + "));
    return { en: `${en.join(" ")} ${q(said)}, which fits more than one row: ${one} or ${other}`, no: `${no.join(" ")} ${q(said)}, som passer på flere rader: ${one} eller ${other}` };
  }
  return { en: `${en.join(" ")} ${q(said)}, which is no row of the package`, no: `${no.join(" ")} ${q(said)}, som ikke er en rad i pakken` };
}

const packageRows = (read: QuestionTable) => read.table.rows.slice(0, -1);
const rowNames = (read: QuestionTable, text: CellText): string[] => packageRows(read).map((r) => plain(text(r[read.what] ?? "")));

export interface PackageNeeds {
  /** Per row the other rows it needs, or null when none needs another. */
  needs: number[][] | null;
  /** One for each entry that names something else than another row. */
  faults: VisitFault[];
}

type Needs = PackageNeeds & { isText: boolean };

/** One card asks for its needs up to three times, and a long table takes time to read. */
const needsRead = new WeakMap<QuestionTable, Needs>();

/** What a package's column `Needs` says. `isText`: no cell in it names a row, so
 *  with no visit in the card it is an ordinary column. */
function readNeeds(read: QuestionTable, text: CellText): Needs {
  if (!needsRead.has(read)) needsRead.set(read, needsOf(read, text));
  return needsRead.get(read)!;
}

function needsOf(read: QuestionTable, text: CellText): Needs {
  const column = headsOf(read.table, text).findIndex((h) => NEEDS_HEADS.includes(h));
  if (column < 0) return { needs: null, faults: [], isText: true };
  const heading = plain(text(read.table.headers[column]!));
  const names = rowNames(read, text);
  const rowsNamed = rowReader(names);
  const faults: VisitFault[] = [];
  let untold = 0;
  const tell = (fault: () => VisitFault) => (faults.length < MAX_NEEDS_FAULTS ? faults.push(fault()) : untold++);
  let isText = true;
  const needs = packageRows(read).map((r, row) => {
    const cell = plain(text(r[column] ?? ""));
    const { rows, unknown } = rowsNamed(cell);
    const at = { row, of: "package" as const };
    // A cell too long to read is judged by its beginning.
    const start = unknown[0]?.why === "long" ? rowsNamed(cell.split(",", VISIT_MAX_COMMAS).join(",")) : { rows, unknown };
    if (start.rows.length > 0 || start.unknown.some((u) => u.why === "several")) isText = false;
    for (const u of unknown) tell(() => ({ ...at, ...unknownFault(u, heading, [`the row ${q(names[row]!)}`, "needs"], [`raden ${q(names[row]!)}`, "trenger"]) }));
    if (rows.includes(row)) tell(() => ({ ...at, en: `the row ${q(names[row]!)} needs itself`, no: `raden ${q(names[row]!)} trenger seg selv` }));
    return rows.filter((r) => r !== row);
  });
  if (untold > 0) faults.push({ of: "package", en: `more mistakes under ${q(heading)}: ${untold}`, no: `flere feil under ${q(heading)}: ${untold}` });
  return { needs: needs.every((n) => n.length === 0) ? null : needs, faults, isText };
}

/** {@link readNeeds} of a card's answer table, nothing for a text column or no
 *  package. The faults are the card's own to tell only when it has no visit:
 *  with one they are among the first visit's ({@link readVisits}). */
export function packageNeeds(read: QuestionTable | null, text: CellText): PackageNeeds {
  const { needs, faults, isText } = read?.kind === "package" ? readNeeds(read, text) : { needs: null, faults: [], isText: true };
  return isText ? { needs: null, faults: [] } : { needs, faults };
}

/** The tables before the card's list of answers with the five headings, and what
 *  they say. A card has one visit, the first; every later one has that as its
 *  fault. The mistakes under `Needs` are added to the first one's here, so what is
 *  wrong with the visit itself cannot hide them. `read` is the card's answer table. */
export function readVisits(children: readonly Block[], choices: readonly string[], read: QuestionTable | null, text: CellText): VisitRead[] {
  const list = answerListAt(children, choices, text);
  const out: VisitRead[] = [];
  for (const { table, at } of cardTables(children)) {
    const columns = visitColumns(table, text);
    if (!columns || table === read?.table || (list >= 0 && at > list)) continue;
    if (out.length > 0) {
      out.push({ table, at, faults: [SECOND], visit: null });
      continue;
    }
    const { visit, faults: own } = visitOf(table, columns, read, text);
    const faults = read?.kind === "package" ? [...own, ...readNeeds(read, text).faults] : own;
    out.push({ table, at, faults, visit: faults.length > 0 ? null : visit });
  }
  return out;
}

const SECOND: VisitFault = { en: "this card already has a visit, so this table is not drawn", no: "kortet har alt et besøk, så denne tabellen blir ikke tegnet" };

/** The steps, and what is wrong in the table itself or in the counts it gives. */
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
    if (named.rows.length > 0 && !isNothing(said("after")) && said("after") === said("today")) {
      contradicts(`a row under ${head("row")}, and the same text under ${head("today")} and ${head("after")}`, `en rad under ${head("row")}, og samme tekst under ${head("today")} og ${head("after")}`);
    } else if (isNothing(said("after"))) {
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
  // With an unknown row, or a step that contradicts itself, a count can be wrong for that reason alone, so none is told until it is mended.
  if (!rowsInDoubt) faults.push(...countFaults(read, names, visit, text));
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
