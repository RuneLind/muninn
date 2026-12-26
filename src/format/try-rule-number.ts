/**
 * Numbers with a unit as a `<TryRule>` table writes them: `$3`, `84 300 kr`,
 * `6,4 %`. `cell-number.ts` reads a cell alone, takes a lone `1,500` as 1500
 * and knows no point between thousands. Here a wrong guess would be a wrong
 * rule, so every number is first scanned as written, and {@link decimalSign}
 * then reads the two tables together: one number that can be read in one way
 * only says which sign is the decimal one, and with none a `1,500` is refused.
 */

import { decimal, ZERO, type Exact } from "./exact.ts";

/** A unit: its text, before or after the number, and what stands between. */
export interface Unit {
  text: string;
  pre: boolean;
  gap: string;
}

/** A number as scanned. `value` is set by {@link settleNumber}. */
export interface WrittenNumber {
  /** The number as written, its unit included. */
  text: string;
  digits: string[];
  /** The signs between the groups of digits. */
  seps: string[];
  negative: boolean;
  unit: Unit | null;
  value: Exact;
}

const DIGIT = /^\d$/;
const SPACE = /^\s$/;
const CURRENCY = /^\p{Sc}$/u;
const LETTER = /^[\p{L}²³]$/u;
/** A letter or a digit: what a name or a word cannot be followed by. */
export const WORD_CHAR = /^[\p{L}\p{N}]$/u;
const MINUS = /^[-−–]$/;
const UNIT_MAX = 12;
/** A currency's word before a number has at most this many letters: `kr 40`, `Rs 40`. */
export const LEAD_MAX = 3;
const CODES = new Set(Intl.supportedValuesOf("currency"));
const isCode = (w: string) => w.toLowerCase() === "kr" || CODES.has(w);
/** Between the two parts of a «lower of» a word is no unit. */
const JOINING = new Set(["and", "og"]);

const spaces = (s: string, i: number): number => {
  while (i < s.length && SPACE.test(s[i]!)) i++;
  return i;
};
/** The letters from `i`, at most one more than a unit has. */
function word(s: string, i: number): string {
  let j = i;
  while (j < s.length && j - i <= UNIT_MAX && LETTER.test(s[j]!)) j++;
  return s.slice(i, j);
}
const isUnitWord = (w: string) => w !== "" && w.length <= UNIT_MAX && !JOINING.has(w.toLowerCase());

/** The first of the rows' names that begins with the word `w` and so makes it no currency: beside `Day 1`,
 *  `Day 2` is a name with a mistake in it. `kr` and a code give way only to a name with a number after them, as `TOP 3`. */
export function nameWith(w: string, names: readonly string[]): string | undefined {
  const goesOn = isCode(w) ? /^\s*\d/ : /^(?!\p{L})/u;
  return names.find((name) => name.toLowerCase().startsWith(w.toLowerCase()) && goesOn.test(name.slice(w.length)));
}
/** An x before a number is meant for ×, or is a name. */
const isCurrency = (w: string, names: readonly string[]) => isUnitWord(w) && w.length <= LEAD_MAX && !/^x$/i.test(w) && nameWith(w, names) === undefined;

/** The number that starts at `i`, or null. A word right after it is its unit,
 *  also when a row has that name: a name in a sum has a sign before it.
 *  `names`: the rows', where a name can stand in the number's place. */
export const scanNumber = (s: string, i: number, names: readonly string[] = []) => scan(s, i, (w) => isCurrency(w, names));

/** The word before a number at `i`, currency or not, and the two as written. Null for a word that begins with x, whose
 *  x can be meant for ×, and where a unit follows the number too: the word before it was then meant for something else. */
export function wordBefore(s: string, i: number): { word: string; text: string } | null {
  const found = scan(s, i, (w) => isUnitWord(w) && !/^x/i.test(w));
  const unit = found?.number.unit;
  if (!unit?.pre || !LETTER.test(unit.text[0]!) || isUnitWord(word(s, spaces(s, found!.end)))) return null;
  return { word: unit.text, text: found!.number.text };
}

function scan(s: string, i: number, currency: (word: string) => boolean): { number: WrittenNumber; end: number } | null {
  const from = i;
  const negative = MINUS.test(s[i] ?? "");
  if (negative) i = spaces(s, i + 1);
  let unit: Unit | null = null;
  if (!DIGIT.test(s[i] ?? "")) {
    const lead = CURRENCY.test(s[i] ?? "") ? s[i]! : word(s, i);
    if (!CURRENCY.test(lead) && !currency(lead)) return null;
    const at = spaces(s, i + lead.length);
    if (!DIGIT.test(s[at] ?? "")) return null;
    unit = { text: lead, pre: true, gap: at > i + lead.length ? "\u00a0" : "" };
    i = at;
  }
  const digits: string[] = [];
  const seps: string[] = [];
  for (;;) {
    const start = i;
    while (DIGIT.test(s[i] ?? "")) i++;
    digits.push(s.slice(start, i));
    const sep = s[i] ?? "";
    if (/^[.,]$/.test(sep) && DIGIT.test(s[i + 1] ?? "")) seps.push(sep);
    // A space parts thousands only before exactly three digits.
    else if (SPACE.test(sep) && digits.every((d, k) => (k === 0 ? d.length <= 3 : d.length === 3)) && !seps.some((x) => x !== " ") && /^\d{3}(?!\d)/.test(s.slice(i + 1, i + 5))) seps.push(" ");
    else break;
    i++;
  }
  if (!unit) {
    const at = spaces(s, i);
    const gap = at > i ? "\u00a0" : "";
    const sign = s[at] ?? "";
    if (sign === "%" || CURRENCY.test(sign)) unit = { text: sign, pre: false, gap };
    else {
      const w = word(s, at);
      if (isUnitWord(w) && !DIGIT.test(s[at + w.length] ?? "")) unit = { text: w, pre: false, gap };
    }
    if (unit) i = at + unit.text.length;
  }
  return { number: { text: s.slice(from, i), digits, seps, negative, unit, value: ZERO }, end: i };
}

export type DecimalSign = "," | ".";
const other = (sign: string): DecimalSign => (sign === "," ? "." : ",");

/** Groups of three after a first group of one to three, which is not `0`. */
const grouped = (digits: readonly string[]) => digits.length > 1 && /^[1-9]\d{0,2}$/.test(digits[0]!) && digits.slice(1).every((d) => d.length === 3);

/** What a number says on its own: the decimal sign it proves, `none` when it
 *  proves none, `either` when it reads in two ways, `broken` when in no way. */
function says(n: WrittenNumber): DecimalSign | "none" | "either" | "broken" {
  const marks = n.seps.filter((x) => x !== " ");
  if (marks.length === 0) return "none";
  const last = n.seps.at(-1)!;
  if (marks.length === 1) {
    // `0,125`, `6,4`, `1234,567` and `1 500,250` have a decimal sign; `1,500` may have one.
    if (n.seps.length > 1 || n.digits[1]!.length !== 3 || !/^[1-9]\d{0,2}$/.test(n.digits[0]!)) return last as DecimalSign;
    return "either";
  }
  if (n.seps.length !== marks.length) return "broken";
  if (marks.every((x) => x === last)) return grouped(n.digits) ? other(last) : "broken";
  return marks.slice(0, -1).every((x) => x !== last) && grouped(n.digits.slice(0, -1)) ? (last as DecimalSign) : "broken";
}

export type SignFault = { kind: "broken" | "either"; number: WrittenNumber } | { kind: "both"; number: WrittenNumber; other: WrittenNumber; sign: DecimalSign };

/** The decimal sign of the numbers of one block, null when none has decimals. In a fault `sign` is `number`'s. */
export function decimalSign(numbers: readonly WrittenNumber[]): { sign: DecimalSign | null } | { fault: SignFault } {
  let proof: WrittenNumber | null = null;
  let unsure: WrittenNumber | null = null;
  for (const number of numbers) {
    const s = says(number);
    if (s === "broken") return { fault: { kind: "broken", number } };
    if (s === "either") unsure ??= number;
    else if (s !== "none") {
      if (proof && says(proof) !== s) return { fault: { kind: "both", number: proof, other: number, sign: other(s) } };
      proof ??= number;
    }
  }
  if (unsure && !proof) return { fault: { kind: "either", number: unsure } };
  return { sign: proof ? (says(proof) as DecimalSign) : null };
}

/** How many decimals `n` is written with. */
export const decimalsWritten = (n: WrittenNumber, sign: DecimalSign | null): number => (sign !== null && n.seps.at(-1) === sign ? n.digits.at(-1)!.length : 0);

/** Sets `value`, once the block's decimal sign is known. */
export function settleNumber(n: WrittenNumber, sign: DecimalSign | null): void {
  n.value = decimal(BigInt(`${n.negative ? "-" : ""}${n.digits.join("")}`), decimalsWritten(n, sign) + (n.unit?.text === "%" ? 2 : 0));
}

/** How the block writes thousands: the sign it uses, none when it writes four
 *  digits or more without one, else the sign that goes with the decimal one. */
export function thousandsSign(numbers: readonly WrittenNumber[], sign: DecimalSign): string {
  for (const n of numbers) {
    const first = n.seps[0];
    if (first !== undefined && first !== sign) return first === " " ? "\u00a0" : first;
  }
  if (numbers.some((n) => n.digits[0]!.length > 3)) return "";
  return sign === "," ? "\u00a0" : ",";
}

/** Money: with decimals it always has two. */
export const isMoney = (unit: string): boolean => /^(\p{Sc}|kr|[A-Z]{3})$/u.test(unit);
