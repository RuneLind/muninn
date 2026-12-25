/**
 * The prices of «Choose a package» (`question-table.ts`): which heading names
 * them, what a cell says, and if the total is what the rows add up to. Nothing is
 * guessed. The heading is one of four words alone, and a cell is one of the forms
 * below or no price.
 *
 * An amount:
 * - `30`, `1200`, `1 200`, and one or two decimals after a dot or a comma (`0.25`, `0,5`);
 * - after a leading sign also `$1,200` and `$1,200.50`.
 * A price:
 * - a sign and an amount (`$30`), or an amount and a word (`1 200 kr`, `30 USD`),
 *   where the space before the word is optional;
 * - a range with an en dash, low end first: `$30–80`, `$30–$80`, `1 200–1 500 kr`;
 * - `~` or `ca.` in front, and one of {@link PERIOD_TAILS} at the end (`$5/month`).
 *
 * Everything else is no price, `1.200`, `1,500 kr`, `10k` and `$30-80` among
 * them, and so is a range that looks like a shorthand: `10–15 000 kr`, where the
 * low end is over 0 and a thousandth of the high one or less.
 *
 * A cell comes as the text the reader prints, where every white space is one
 * space, or as null when it has markup that hides something.
 */

import { money, type PriceForm } from "./question-package.ts";

const PRICE_NAMES = ["price", "cost", "pris", "kostnad"];
const PRICE_WORD_RE = new RegExp(`(?:${PRICE_NAMES.join("|")})(?![\\p{L}\\p{N}_])`, "iu");

/** True for a heading that is a price column's name and nothing else. */
export const namesPrice = (heading: string): boolean => PRICE_NAMES.includes(heading.toLowerCase());

/** True for one that has such a name in it, or a word that ends in one (`Price
 *  each`, `Totalpris`): a price of some kind, maybe not the row's whole one. */
export const hasPriceWord = (heading: string): boolean => PRICE_WORD_RE.test(heading);

/** At most twelve digits, so that a sum is exact. */
const WHOLE = "(?:0|[1-9]\\d{0,11}|[1-9]\\d{0,2}(?: \\d{3}){1,3})";
const AMOUNT = `${WHOLE}(?:[.,]\\d\\d?)?`;
const SIGNED = `(?:[1-9]\\d{0,2}(?:,\\d{3}){1,3}(?:\\.\\d\\d?)?|${AMOUNT})`;
/** The only words that may stand after a price and a slash, in lower case. */
const PERIOD_TAILS = ["month", "mo", "mnd", "måned", "year", "yr", "år", "week", "uke"];
const PRICE_RE = new RegExp(
  `^(~ ?|ca\\. ?)?(?:([$€£])(${SIGNED})(?: ?– ?\\2?(${SIGNED}))?|(${AMOUNT})(?: ?– ?(${AMOUNT}))? ?(kr|NOK|SEK|DKK|USD|EUR|GBP))(/(?:${PERIOD_TAILS.join("|")}))?$`,
  "u",
);
const COUNT_RE = new RegExp(`^${WHOLE}$`);

/** A whole number with no unit, or null. */
export function readCount(cell: string | null): number | null {
  return cell !== null && COUNT_RE.test(cell) ? toNumber(cell) : null;
}

/** With two decimals at most, a comma before three digits is a thousands mark. */
const toNumber = (amount: string): number => Number(amount.replace(/ |,(?=\d{3})/g, "").replace(",", "."));

export interface Price {
  lo: number;
  hi: number;
  /** Written as about so much (`~$40`). */
  about: boolean;
}

/** Two sums, or a sum and a written price, are compared as whole cents. */
const cents = (n: number): number => Math.round(n * 100);

/** The first row that is no price or not written as the ones above it, and why:
 *  hidden by markup, in no known form, a range in shorthand, another currency,
 *  another tail, or a dot and a comma both used before decimals. Or the total,
 *  when it is not what the rows add up to (`adds`). */
export interface PriceFault {
  row: number;
  why: "markup" | "form" | "range" | "currency" | "tail" | "mark" | "sum";
  adds?: string;
}

/** A column of prices, the total last. */
export function readPrices(cells: readonly (string | null)[]): { prices: Price[]; form: PriceForm } | PriceFault {
  const last = cells.length - 1;
  const prices: Price[] = [];
  const amounts: string[] = [];
  let first = { sign: "", word: "", tail: "" };
  let mark = "";
  for (const [row, cell] of cells.entries()) {
    if (cell === null) return { row, why: "markup" };
    const m = PRICE_RE.exec(cell);
    if (!m) return { row, why: "form" };
    const [, about, sign = "", a = m[5]!, b = m[6] ?? a, , , word = "", tail = ""] = m;
    const [lo, hi] = [toNumber(a), toNumber(b)];
    if (lo > hi) return { row, why: "form" };
    // The total's low end is checked against the rows', so it needs no such guess.
    if (row < last && lo > 0 && lo * 1000 <= hi) return { row, why: "range" };
    if (row === 0) first = { sign, word, tail };
    if (sign !== first.sign || word !== first.word) return { row, why: "currency" };
    if (tail !== first.tail) return { row, why: "tail" };
    for (const amount of [a, b]) {
      // `$1,200` says that a comma is no decimal mark here.
      const own = /,\d{3}/.test(amount) ? "." : (/[.,]/.exec(amount)?.[0] ?? "");
      if (own && mark && own !== mark) return { row, why: "mark" };
      mark ||= own;
      amounts.push(amount);
    }
    prices.push({ lo, hi, about: about !== undefined });
  }
  const form: PriceForm = {
    before: first.sign,
    after: (first.word && `\u00a0${first.word}`) + first.tail,
    decimals: Math.max(...amounts.map((s) => /[.,](\d\d?)$/.exec(s)?.[1]!.length ?? 0)),
    comma: mark === ",",
    group: thousandsMark(amounts),
  };
  const total = prices.pop()!;
  const [lo, hi] = (["lo", "hi"] as const).map((end) => prices.reduce((sum, p) => sum + cents(p[end]), 0)) as [number, number];
  if (lo !== cents(total.lo) || hi !== cents(total.hi)) return { row: last, why: "sum", adds: money(form, lo / 100, hi / 100, prices.some((p) => p.about)) };
  return { prices, form };
}

/** What a column's numbers put between thousands: a space, a comma, or nothing. */
export function thousandsMark(written: readonly string[]): string {
  return written.some((s) => s.includes(" ")) ? "\u00a0" : written.some((s) => /,\d{3}/.test(s)) ? "," : "";
}
