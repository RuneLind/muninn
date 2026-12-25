/**
 * The sums a `<TryRule>` row can hold, in Norwegian and English: × / + −,
 * brackets, «the lower of … and …», «the higher of … and …», and at the end
 * «, at least …» and «, rounded down». Read by hand, one character after the
 * other, so a long row costs its length and no more. A name in a sum is a row
 * above it: there is no order to work out, and no circle.
 */

import { scanNumber, WORD_CHAR, type WrittenNumber } from "./try-rule-number.ts";

/** What is wrong, in the wiki's two languages. */
export interface Words {
  en: string;
  no: string;
}

export const DEPTH_MAX = 20;

interface Written {
  /** The part as written. */
  text: string;
}
export type Pick = Written & { kind: "pick"; higher: boolean; words: string; joint: string; a: Part; b: Part };
export type Part =
  | (Written & { kind: "number"; number: WrittenNumber })
  | (Written & { kind: "row"; row: number })
  | (Written & { kind: "brackets"; inner: Part })
  | (Written & { kind: "sum"; sign: "+" | "−" | "×" | "/"; a: Part; b: Part })
  | Pick;

/** What stands after the sum: a floor under it, or the rounding. */
export type Ending = { least: Part; words: string } | { least: null; words: string };
export interface Sum {
  part: Part;
  endings: Ending[];
}

const PICKS: [words: string, higher: boolean][] = [
  ["the lower of", false],
  ["the higher of", true],
  ["det laveste av", false],
  ["det høyeste av", true],
];
const JOINTS = ["and", "og"];
const LEAST = ["at least", "minst"];
const ROUNDED = ["rounded down", "rundet ned"];
const SIGNS: Record<string, "+" | "−" | "×" | "/"> = { "+": "+", "-": "−", "−": "−", "–": "−", "×": "×", "*": "×", "/": "/" };

export class SumFault extends Error {
  constructor(readonly words: Words) {
    super(words.en);
  }
}
const cut = (s: string) => (s.length > 40 ? `${s.slice(0, 40).trimEnd()}…` : s);

/** Reads `text`, the sum of row `self`, or throws a {@link SumFault}. */
export function parseSum(text: string, names: readonly string[], self: number): Sum {
  // The longest name first: one name can be the start of another.
  const byLength = names.map((name, row) => ({ name: name.toLowerCase(), row })).sort((a, b) => b.name.length - a.name.length);
  let i = 0;
  let depth = 0;
  const skip = () => {
    while (i < text.length && /^\s$/.test(text[i]!)) i++;
  };
  /** Whether `words` stand at `at`, whole: a letter after a letter is another word. */
  const stands = (words: string, at: number) =>
    words !== "" &&
    text.slice(at, at + words.length).toLowerCase() === words &&
    !(WORD_CHAR.test(words.at(-1)!) && WORD_CHAR.test(text[at + words.length] ?? ""));
  const eat = (options: readonly string[]): string | null => {
    skip();
    const found = options.find((w) => stands(w, i));
    if (!found) return null;
    i += found.length;
    return text.slice(i - found.length, i);
  };
  const nameAt = (at: number) => byLength.find(({ name }) => stands(name, at));
  const deeper = <T>(read: () => T): T => {
    if (++depth > DEPTH_MAX) throw new SumFault({ en: `has more than ${DEPTH_MAX} brackets or «lower of» inside each other`, no: `har mer enn ${DEPTH_MAX} parenteser eller «laveste av» inni hverandre` });
    const out = read();
    depth--;
    return out;
  };
  const unread = (): SumFault => {
    skip();
    const rest = text.slice(i);
    if (!rest) return new SumFault({ en: `ends too early: «${cut(text)}»`, no: `slutter for tidlig: «${cut(text)}»` });
    if (nameAt(i) || scanNumber(text, i)) return new SumFault({ en: `has «${cut(rest)}» with no sign before it, such as × or +`, no: `har «${cut(rest)}» uten et tegn foran, som × eller +` });
    return new SumFault({ en: `has «${cut(rest)}», which is no row above it, no number and no sign the rule can use`, no: `har «${cut(rest)}», som verken er en rad over den, et tall eller et tegn regelen kan bruke` });
  };

  const one = (): Part => {
    skip();
    const from = i;
    const name = nameAt(i);
    if (name) {
      const as = names[name.row]!;
      if (name.row === self) throw new SumFault({ en: "uses itself", no: "bruker seg selv" });
      if (name.row > self) throw new SumFault({ en: `uses «${as}», which stands further down: a row can only use rows above it`, no: `bruker «${as}», som står lenger ned: en rad kan bare bruke rader over seg` });
      i += name.name.length;
      return { kind: "row", row: name.row, text: text.slice(from, i) };
    }
    for (const [words, higher] of PICKS) {
      const said = eat([words]);
      if (!said) continue;
      return deeper(() => {
        const a = added();
        const joint = eat(JOINTS);
        if (!joint) throw new SumFault({ en: `needs «and» and a second part after «${said} ${cut(a.text)}»`, no: `trenger «og» og en del til etter «${said} ${cut(a.text)}»` });
        const b = added();
        return { kind: "pick", higher, words: said, joint, a, b, text: text.slice(from, i).trim() };
      });
    }
    if (eat(["("])) {
      return deeper(() => {
        const inner = added();
        if (!eat([")"])) throw i < text.length ? unread() : new SumFault({ en: "has a bracket that is not closed", no: "har en parentes som ikke lukkes" });
        return { kind: "brackets", inner, text: text.slice(from, i) };
      });
    }
    const n = scanNumber(text, i);
    if (!n) throw unread();
    i = n.end;
    return { kind: "number", number: n.number, text: n.number.text };
  };
  const chain = (next: () => Part, signs: readonly string[]) => (): Part => {
    skip();
    const from = i;
    let a = next();
    for (;;) {
      const sign = eat(signs);
      if (!sign) return a;
      const b = next();
      a = { kind: "sum", sign: SIGNS[sign]!, a, b, text: text.slice(from, i) };
    }
  };
  const multiplied = chain(one, ["×", "*", "/"]);
  const added = chain(multiplied, ["+", "-", "−", "–"]);

  const part = added();
  const endings: Ending[] = [];
  while (eat([","])) {
    const least = eat(LEAST);
    if (least) endings.push({ least: one(), words: least });
    else {
      const words = eat(ROUNDED);
      if (!words) throw unread();
      endings.push({ least: null, words });
    }
  }
  skip();
  if (i < text.length) throw unread();
  return { part, endings };
}

/** Every number written in `sum`. */
export function numbersIn(sum: Sum): WrittenNumber[] {
  const of = (p: Part): WrittenNumber[] => (p.kind === "number" ? [p.number] : p.kind === "row" ? [] : p.kind === "brackets" ? of(p.inner) : [...of(p.a), ...of(p.b)]);
  return [...of(sum.part), ...sum.endings.flatMap((e) => (e.least ? of(e.least) : []))];
}

/** Drops the noise of binary fractions: 0.077 × 110 000 is 8 470.000000000001. */
const clean = (x: number) => Number(x.toPrecision(12));

/** `part` with `rows` as the rows' values. `divisors` collects what is divided by. */
export function valueOf(part: Part, rows: readonly number[], divisors?: number[]): number {
  switch (part.kind) {
    case "number":
      return part.number.value;
    case "row":
      return rows[part.row]!;
    case "brackets":
      return valueOf(part.inner, rows, divisors);
    case "pick":
      return Math[part.higher ? "max" : "min"](valueOf(part.a, rows, divisors), valueOf(part.b, rows, divisors));
    case "sum": {
      const [a, b] = [valueOf(part.a, rows, divisors), valueOf(part.b, rows, divisors)];
      if (part.sign === "/") divisors?.push(b);
      return part.sign === "×" ? a * b : part.sign === "/" ? a / b : part.sign === "+" ? a + b : a - b;
    }
  }
}

/** `value` after the row's «at least» and «rounded down». */
export function ended(value: number, endings: readonly Ending[], rows: readonly number[], divisors?: number[]): number {
  let x = clean(value);
  for (const e of endings) x = e.least ? Math.max(x, valueOf(e.least, rows, divisors)) : Math.floor(x + 1e-9);
  return x + 0;
}

export const sumValue = (sum: Sum, rows: readonly number[], divisors?: number[]): number => ended(valueOf(sum.part, rows, divisors), sum.endings, rows, divisors);

const bare = (p: Part): Part => (p.kind === "brackets" ? bare(p.inner) : p);

/** The parts one «lower of» or «higher of» chooses between, one inside another taken as one. */
export function choices(pick: Pick): Part[] {
  return [pick.a, pick.b].map(bare).flatMap((p) => (p.kind === "pick" ? choices(p) : [p]));
}

/** One number, but for the noise of binary fractions. */
export const alike = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));

/** The one the choice falls on with `rows`: its place in {@link choices}. Of two alike, the first. */
export function chosen(pick: Pick, rows: readonly number[]): number {
  const [a, b] = [bare(pick.a), bare(pick.b)];
  const [x, y] = [valueOf(a, rows), valueOf(b, rows)];
  const second = !alike(x, y) && pick.higher === y > x;
  const inside = (p: Part) => (p.kind === "pick" ? chosen(p, rows) : 0);
  return second ? (a.kind === "pick" ? choices(a).length : 1) + inside(b) : inside(a);
}

/** The one choice in a sum, or null when it has none, or two apart from each other. */
export function choiceIn(part: Part): Pick | null {
  const all = (p: Part): Pick[] => (p.kind === "pick" ? [p] : p.kind === "brackets" ? all(p.inner) : p.kind === "sum" ? [...all(p.a), ...all(p.b)] : []);
  const found = all(part);
  return found.length === 1 ? found[0]! : null;
}

/** `part` with `value` where `pick` stands. */
export function withChoice(part: Part, pick: Pick, value: number, rows: readonly number[]): number {
  if (part === pick) return value;
  if (part.kind === "brackets") return withChoice(part.inner, pick, value, rows);
  if (part.kind !== "sum") return valueOf(part, rows);
  const [a, b] = [withChoice(part.a, pick, value, rows), withChoice(part.b, pick, value, rows)];
  return part.sign === "×" ? a * b : part.sign === "/" ? a / b : part.sign === "+" ? a + b : a - b;
}
