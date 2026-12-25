/**
 * Exact numbers for `<TryRule>`: a fraction of whole numbers. Every number in a
 * rule is a decimal somebody wrote, so a sum of them has no rounding of its own.
 */

/** `top / (bottom × 10^tens)`. The tens stand apart, so decimals alone keep `bottom` 1. */
export interface Exact {
  readonly top: bigint;
  readonly bottom: bigint;
  readonly tens: number;
}

/** A fraction past this many bits, or a power of ten past this many zeros, is not worked on. */
const LONG = 1n << 1024n;
const TENS_MAX = 600;
/** The divisions that shortening fractions can take in one rule: a common one takes none at all. */
const STEPS_MAX = 1_000_000;
let steps = 0;
export const startCount = () => {
  steps = 0;
};
/** Thrown past any of the three: 30 rows that each square the one above would never end. */
export class TooLong extends Error {}

const POWERS: bigint[] = [1n];
const ten = (n: number): bigint => {
  while (POWERS.length <= n) POWERS.push(POWERS.at(-1)! * 10n);
  return POWERS[n]!;
};
const abs = (n: bigint) => (n < 0n ? -n : n);
const divisor = (a: bigint, b: bigint): bigint => {
  while (b !== 0n) {
    [a, b] = [b, a % b];
    if (++steps > STEPS_MAX) throw new TooLong();
  }
  return a;
};
/** Shortens the fraction only when it is long: that costs more than the sum itself. */
function make(top: bigint, bottom: bigint, tens: number): Exact {
  if (bottom > LONG || top > LONG || top < -LONG) {
    const by = divisor(abs(top), bottom);
    [top, bottom] = [top / by, bottom / by];
    if (bottom > LONG || abs(top) > LONG) throw new TooLong();
  }
  if (tens > TENS_MAX) throw new TooLong();
  return { top, bottom, tens };
}

/** `n` / 10^`tens`. */
export const decimal = (n: bigint, tens = 0): Exact => ({ top: n, bottom: 1n, tens });
export const ZERO = decimal(0n);
export const isZero = (a: Exact) => a.top === 0n;
export const signOf = (a: Exact) => (a.top > 0n ? 1 : a.top < 0n ? -1 : 0);
export const sizeOf = (a: Exact): Exact => (a.top < 0n ? { ...a, top: -a.top } : a);

export function plus(a: Exact, b: Exact): Exact {
  if (a.tens === b.tens && a.bottom === b.bottom) return { top: a.top + b.top, bottom: a.bottom, tens: a.tens };
  let [top, other, { bottom }] = [a.top, b.top, a];
  if (a.bottom !== b.bottom) {
    const by = divisor(a.bottom, b.bottom);
    top *= b.bottom / by;
    other *= a.bottom / by;
    bottom *= b.bottom / by;
  }
  if (a.tens < b.tens) top *= ten(b.tens - a.tens);
  else if (a.tens > b.tens) other *= ten(a.tens - b.tens);
  return make(top + other, bottom, Math.max(a.tens, b.tens));
}
export const minus = (a: Exact, b: Exact): Exact => plus(a, { top: -b.top, bottom: b.bottom, tens: b.tens });
export const times = (a: Exact, b: Exact): Exact => make(a.top * b.top, a.bottom * b.bottom, a.tens + b.tens);
/** `b` is not 0. */
export function over(a: Exact, b: Exact): Exact {
  const by = a.bottom === b.bottom ? a.bottom : 1n;
  const [top, bottom] = [a.top * (b.bottom / by), b.top * (a.bottom / by)];
  const tens = a.tens - b.tens;
  return make((bottom < 0n ? -top : top) * (tens < 0 ? ten(-tens) : 1n), abs(bottom), Math.max(0, tens));
}

/** Below 0 when `a` is the smaller, above when it is the larger. */
export function compare(a: Exact, b: Exact): number {
  let [top, other] = a.bottom === b.bottom ? [a.top, b.top] : [a.top * b.bottom, b.top * a.bottom];
  if (a.tens < b.tens) top *= ten(b.tens - a.tens);
  else if (a.tens > b.tens) other *= ten(a.tens - b.tens);
  return top < other ? -1 : top > other ? 1 : 0;
}
export const isSame = (a: Exact, b: Exact) => compare(a, b) === 0;
export const least = (...of: readonly Exact[]): Exact => of.reduce((a, b) => (compare(b, a) < 0 ? b : a));
export const most = (...of: readonly Exact[]): Exact => of.reduce((a, b) => (compare(b, a) > 0 ? b : a));

/** The whole number at or below it. */
export function floorOf(a: Exact): bigint {
  const bottom = a.bottom * ten(a.tens);
  return a.top < 0n ? -((bottom - 1n - a.top) / bottom) : a.top / bottom;
}
/** Its whole number of the `decimals`th decimal, half away from 0. */
export function roundTo(a: Exact, decimals: number): bigint {
  const [top, bottom] = [abs(a.top) * ten(Math.max(0, decimals - a.tens)), a.bottom * ten(Math.max(0, a.tens - decimals))];
  const whole = (2n * top + bottom) / (2n * bottom);
  return a.top < 0n ? -whole : whole;
}
/** How many decimals a decimal number needs, without the 0s at its end. */
export function decimalsOf({ top, tens }: Exact): number {
  while (tens > 0 && top % 10n === 0n) [top, tens] = [top / 10n, tens - 1];
  return tens;
}
/** The power of ten of its first digit: 2 for 100 to 999, −1 for 0.1 to 0.9. */
export function powerOf(a: Exact): number {
  const size = sizeOf(a);
  let power = String(size.top).length - String(size.bottom).length - size.tens;
  if (compare(size, tenTo(power)) < 0) power--;
  return power;
}
/** 10^`power`, also below 0. */
export const tenTo = (power: number): Exact => (power < 0 ? decimal(1n, -power) : decimal(ten(power)));

/** For the drawing alone. */
export const toNumber = (a: Exact): number => Number(`${roundTo(a, 20)}e-20`);

/** The fraction with the smallest bottom from `a` to `b`, both with them. */
export function simplest(a: Exact, b: Exact): Exact {
  if (compare(a, b) > 0) return simplest(b, a);
  const whole = decimal(floorOf(a));
  if (isSame(whole, a)) return whole;
  const next = plus(whole, decimal(1n));
  if (compare(next, b) <= 0) return next;
  const one = decimal(1n);
  return plus(whole, over(one, simplest(over(one, minus(b, whole)), over(one, minus(a, whole)))));
}
