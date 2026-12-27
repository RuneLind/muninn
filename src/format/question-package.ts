/**
 * «Choose a package»: a question card's table with ticks under the answers and a
 * column of prices, as rows a reader can tick. This file is the one
 * calculation behind it: which rows are ticked, what the box says, the sum and
 * the names left out ({@link packageView}), and what a click on a row does to
 * the answer ({@link toggleRow}). The server draws from it, and so do the
 * reader's client and the exported page, so they cannot disagree.
 *
 * The picture remembers nothing: everything comes from an answer's letter and
 * text. A mix of rows that is no answer is saved as text, as the first line
 * `My own mix: <name> · <name>`; that line is read back here.
 *
 * Browser-safe: the reader's bundle carries it, so it imports no table reader.
 */

import { escapeHtml } from "./markdown-core.ts";
import { QUESTION_LABELS, questionLabels, type QuestionLanguage } from "./question-labels.ts";

/** A text as the matching of headings, choices and row names reads it. */
export const plain = (s: string): string => s.normalize("NFC").replace(/\s+/g, " ").trim();

export interface PackageRow {
  /** The name as the own-mix line writes it ({@link mixName}). */
  name: string;
  lo: number;
  hi: number;
  /** The price is written as about so much (`~$40`). */
  about: boolean;
  /** Its number in each of {@link QuestionPackage.counts}. */
  counts: number[];
}

export interface PackageAnswer {
  /** The `choices=` entry, as the form saves it. */
  choice: string;
  /** The same as the page prints it. */
  name: string;
  /** The rows it ticks, by their place in {@link QuestionPackage.rows}. */
  rows: number[];
}

export interface QuestionPackage {
  /** The rows that can be ticked; a total is none. */
  rows: PackageRow[];
  answers: PackageAnswer[];
  /** The recommended answer's place in {@link answers}, or -1. */
  recommended: number;
  /** The price column: its heading, and how it writes a price. */
  price: { label: string } & PriceForm;
  /** The columns of whole numbers: the heading, and what stands between
   *  thousands, "" for nothing ({@link price} has its own `group`). */
  counts: { label: string; group: string }[];
  /** Per row the rows it needs; absent when none needs another. */
  needs?: number[][];
  /** Per step of the card's visit (`question-visit.ts`) the rows that change it;
   *  absent when the card draws none. */
  visit?: number[][];
}

/** How a column writes its prices. */
export interface PriceForm {
  /** What stands before and after a number. */
  before: string;
  after: string;
  /** The most decimals a price has, and if a comma is the mark before them. */
  decimals: number;
  comma: boolean;
  /** What stands between thousands, "" for nothing. */
  group: string;
}

/** All the own-mix line needs of a package: its row names. */
export interface MixTable {
  rows: readonly Pick<PackageRow, "name">[];
}

/** An answer as the form or a saved answer holds it. */
export interface AnswerDraft {
  choice: string | null;
  body: string;
}
export const NO_ANSWER: AnswerDraft = { choice: null, body: "" };

const MIX_SEPARATOR = " · ";

/** A row's name as the own-mix line writes it. A dot with space around it would
 *  read as the next name, so it becomes a dash. */
export function mixName(printed: string): string {
  return plain(printed).replace(/(^|\s)·(?=\s|$)/g, "$1–");
}

/** The words for no rows at all, in every language, compared in lower case. */
export function saysNothing(name: string): boolean {
  return Object.values(QUESTION_LABELS).some((L) => L.package.mixNothing === name.toLowerCase());
}

const firstLine = (body: string): string => body.split("\n", 1)[0]!;

/** What a line says after the own-mix lead words, or null when it does not start
 *  with them. Read in every language, since a wiki's own can change after the
 *  answer. If the names are rows of the table is {@link mixRows}' to say. */
export function mixSaid(line: string): string | null {
  const text = plain(line);
  const lead = Object.values(QUESTION_LABELS).map((L) => `${L.package.mixLead}:`).find((l) => text.startsWith(l));
  return lead === undefined ? null : text.slice(lead.length).trim();
}

/** The rows an answer's own-mix line names, or null when its first line is no
 *  such line: another text, or one with a name that is not in the table. */
export function mixRows(pkg: MixTable, body: string): number[] | null {
  const said = mixSaid(firstLine(body));
  if (said === null) return null;
  if (saysNothing(said)) return [];
  const rows = said.split(MIX_SEPARATOR).map((name) => pkg.rows.findIndex((r) => r.name === name));
  return rows.includes(-1) ? null : rows;
}

/** The answer's text without the own-mix lines it starts with; any other text as
 *  it is. The first line is the mix; one more under it, typed or pasted, would
 *  become the mix once the first is gone. */
export function withoutMix(pkg: MixTable, body: string): string {
  while (mixRows(pkg, body) !== null) body = body.slice(firstLine(body).length + 1);
  return body;
}

/** The draft as the form holds it, each time it is drawn and when its text field
 *  gets focus by keyboard. A mix picks no letter, and its line ends with a line
 *  break, so what a person types after it is no part of a name. */
export function openDraft(pkg: MixTable, draft: AnswerDraft): AnswerDraft {
  if (mixRows(pkg, draft.body) === null) return draft;
  const open = withoutMix(pkg, draft.body) === "" && !draft.body.endsWith("\n");
  return { choice: null, body: open ? `${draft.body}\n` : draft.body };
}

/** The text to save: {@link openDraft}'s line break is dropped again when
 *  nothing follows it. */
export function savedText(pkg: MixTable, body: string): string {
  return mixRows(pkg, body) !== null && withoutMix(pkg, body) === "" ? body.replace(/\n$/, "") : body;
}

const sameRows = (ticked: readonly boolean[], rows: readonly number[]): boolean => ticked.every((on, i) => on === rows.includes(i));

/**
 * What a click on row `i` makes of the form. The ticks are then exactly one
 * answer's: its letter, and no line. No answer's: no letter, and the line. When
 * two or more answers have these ticks, only the letter already picked can say
 * which is meant; without it the line is written. The rest of the text stays.
 */
export function toggleRow(pkg: QuestionPackage, draft: AnswerDraft, i: number, language: QuestionLanguage): AnswerDraft {
  const ticked = tickedRows(pkg, draft).ticked.map((on, k) => (k === i ? !on : on));
  const rest = withoutMix(pkg, draft.body);
  const alike = pkg.answers.filter((a) => sameRows(ticked, a.rows));
  const answer = alike.find((a) => a.choice === draft.choice) ?? (alike.length === 1 ? alike[0] : undefined);
  if (answer) return { choice: answer.choice, body: rest };
  const L = questionLabels(language).package;
  const names = pkg.rows.filter((_, k) => ticked[k]).map((r) => r.name);
  return { choice: null, body: `${L.mixLead}: ${names.length > 0 ? names.join(MIX_SEPARATOR) : L.mixNothing}\n${rest}` };
}

/** The ticks an answer means; the first that fits decides: its own-mix line, its
 *  letter, the recommended answer, nothing. */
function tickedRows(pkg: QuestionPackage, draft: AnswerDraft): { ticked: boolean[]; from: "mix" | "answer" | "recommended"; answer?: PackageAnswer } {
  const mix = mixRows(pkg, draft.body);
  const answer = pkg.answers.find((a) => a.choice === draft.choice);
  const rows = mix ?? (answer ?? pkg.answers[pkg.recommended])?.rows ?? [];
  const ticked = pkg.rows.map((_, i) => rows.includes(i));
  return mix ? { ticked, from: "mix" } : answer ? { ticked, from: "answer", answer } : { ticked, from: "recommended" };
}

export interface PackageView {
  /** Per row. */
  ticked: boolean[];
  /** The answer to mark, or null: none is picked, or the mix is the reader's own. */
  choice: string | null;
  /** What the box says about the ticks, or "". */
  said: string;
  /** The ticked rows' prices added up. */
  price: string;
  /** One entry per column of whole numbers: `10 of 16 faults`. */
  counts: string[];
  /** The names of the rows that are not ticked. */
  leftOut: string[];
}

export function packageView(pkg: QuestionPackage, draft: AnswerDraft, language: QuestionLanguage): PackageView {
  const L = questionLabels(language).package;
  const { ticked, from, answer } = tickedRows(pkg, draft);
  const picked = pkg.rows.filter((_, i) => ticked[i]);
  const said =
    from === "mix" ? L.yourMix(picked.length, pkg.rows.length) : answer ? L.yourAnswer(answer.name) : picked.length > 0 ? L.recommendedTicked : "";
  const add = (rows: readonly PackageRow[], of: (r: PackageRow) => number) => rows.reduce((sum, r) => sum + of(r), 0);
  return {
    ticked,
    choice: answer?.choice ?? null,
    said,
    price: money(pkg.price, add(picked, (r) => r.lo), add(picked, (r) => r.hi), picked.some((r) => r.about)),
    counts: pkg.counts.map(({ label, group }, c) => {
      const [some, all] = [picked, pkg.rows].map((rows) => number(add(rows, (r) => r.counts[c]!), 0, group));
      return L.count(some!, all!, midSentence(label));
    }),
    leftOut: pkg.rows.filter((_, i) => !ticked[i]).map((r) => r.name),
  };
}

/** A heading inside a sentence: «Faults» is «faults», «PRs» stays. */
function midSentence(heading: string): string {
  return /^\p{Lu}(?!\p{Lu})/u.test(heading) ? heading[0]!.toLowerCase() + heading.slice(1) : heading;
}

/** A price as its column writes them. */
export function money({ before, after, decimals, comma, group }: PriceForm, lo: number, hi: number, about: boolean): string {
  // Decimals on both ends or neither. Rounded first: 0.1 + 0.2 is not 0.3.
  const cents = 10 ** decimals;
  const whole = [lo, hi].every((n) => Math.round(n * cents) % cents === 0);
  const [a, b] = [lo, hi].map((n) => number(n, whole ? 0 : decimals, group, comma));
  return `${about ? "~" : ""}${before}${a === b ? a : `${a}–${b}`}${after}`;
}

/** A number the way its column writes them. */
function number(n: number, decimals: number, group: string, comma = false): string {
  const [whole, fraction] = n.toFixed(decimals).split(".") as [string, string?];
  return whole.replace(/\B(?=(?:\d{3})+$)/g, group) + (fraction ? (comma ? "," : ".") + fraction : "");
}

/** The box under the rows: what it says, the sum, the counts and the names left out. */
export function packageSumHtml(pkg: QuestionPackage, view: PackageView, language: QuestionLanguage): string {
  const L = questionLabels(language).package;
  const key = (s: string) => `<span class="qp-key">${escapeHtml(s)}</span>`;
  return (
    (view.said ? `<p class="qp-said">${escapeHtml(view.said)}</p>` : "") +
    `<p class="qp-total-line">${key(pkg.price.label)} <strong class="qp-amount">${escapeHtml(view.price)}</strong></p>` +
    view.counts.map((c) => `<p class="qp-count">${escapeHtml(c)}</p>`).join("") +
    (view.leftOut.length > 0
      ? `<div class="qp-out">${key(L.leftOut)} <ul>${view.leftOut.map((n) => `<li>${escapeHtml(n)}</li>`).join("")}</ul></div>`
      : `<p class="qp-out">${escapeHtml(L.nothingLeftOut)}</p>`)
  );
}

/** Each row that is not ticked and that a ticked one needs, with the ticked rows that need it. */
export function missingNeeds(pkg: QuestionPackage, ticked: readonly boolean[]): Map<number, number[]> {
  const missing = new Map<number, number[]>();
  pkg.needs?.forEach((needs, row) => {
    if (ticked[row]) for (const n of needs) if (!ticked[n]) missing.set(n, [...(missing.get(n) ?? []), row]);
  });
  return missing;
}

/** {@link missingNeeds} in words, a line for each missing row. `live`: with a button that
 *  ticks it, and its name says which row, since two lines give two buttons. */
export function packageNeedsHtml(pkg: QuestionPackage, view: PackageView, live: boolean, language: QuestionLanguage): string {
  const L = questionLabels(language).package;
  return [...missingNeeds(pkg, view.ticked)]
    .map(([need, rows]) => {
      const name = pkg.rows[need]!.name;
      const button = live ? ` <button type="button" class="qp-add" data-qp-need="${need}" aria-label="${escapeHtml(`${L.tickToo}: ${name}`)}">${escapeHtml(L.tickToo)}</button>` : "";
      return `<p>${escapeHtml(L.needs(rows.map((r) => pkg.rows[r]!.name), name))}${button}</p>`;
    })
    .join("");
}

/** The number a row begins with, all of it: `1`, `2b`, `1.1`. The sign after it
 *  is no part of it, and `1` is not the number of «1.1 Button» or «1.5kg». */
export const ROW_NUMBER_RE = /^(\d+\p{L}?(?:\.\d+\p{L}?)*)(?=\s|$|[.:)](?!\d))/u;

/** The ticked rows that change step `i` of the visit, in words, or "" for none. When every
 *  row has a number of its own, only that is seen; the rest of the name is read out. */
export function changedByHtml(pkg: QuestionPackage, i: number, ticked: readonly boolean[], language: QuestionLanguage): string {
  const rows = pkg.visit![i]!.filter((r) => ticked[r]);
  if (rows.length === 0) return "";
  const numbers = pkg.rows.map((r) => ROW_NUMBER_RE.exec(r.name)?.[1]);
  const numbered = !numbers.includes(undefined) && new Set(numbers.map((n) => n!.toLowerCase())).size === numbers.length;
  const names = rows.map((r) => {
    const name = pkg.rows[r]!.name;
    const seen = numbered ? numbers[r]! : name;
    return escapeHtml(seen) + (seen === name ? "" : `<span class="qv-unseen">${escapeHtml(name.slice(seen.length))}</span>`);
  });
  return `(${escapeHtml(questionLabels(language).visit.changedBy)} ${names.join(", ")})`;
}

/** Per step of the visit, if a ticked row changes it. */
export function changedSteps(pkg: QuestionPackage, ticked: readonly boolean[]): boolean[] {
  return (pkg.visit ?? []).map((rows) => rows.some((i) => ticked[i]));
}
