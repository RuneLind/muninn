/**
 * The sums a `<TryRule>` row can hold, in Norwegian and English: × / + −,
 * brackets, «the lower of … and …», «the higher of … and …», and at the end
 * «, at least …» and «, rounded down». Read by hand, one character after the
 * other, so a long row costs its length and no more. A name in a sum is a row
 * above it: there is no order to work out, and no circle. A sign after the
 * second part of a choice is refused: brackets say what it belongs to.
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
/** Whether `words`, in small letters, stand in `text` at `at`, whole: a letter after a letter is another word. */
const standsIn = (text: string, words: string, at: number) =>
  words !== "" &&
  text.slice(at, at + words.length).toLowerCase() === words &&
  !(WORD_CHAR.test(words.at(-1)!) && WORD_CHAR.test(text[at + words.length] ?? ""));

/** Whether the x at `at` is meant for ×: a row's name, a number, a currency sign or a
 *  bracket stands right after it, and no row's name begins with the x itself. */
export function isXForTimes(text: string, at: number, names: readonly string[]): boolean {
  const named = (i: number) => names.some((name) => standsIn(text, name.toLowerCase(), i));
  // `3x-5` is a unit and a minus.
  return /^x$/i.test(text[at] ?? "") && !named(at) && (named(at + 1) || /^[\p{Sc}(]$/u.test(text[at + 1] ?? "") || (/^[\p{L}\p{N}]$/u.test(text[at + 1] ?? "") && scanNumber(text, at + 1) !== null));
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
  const stands = (words: string, at: number) => standsIn(text, words, at);
  const eat = (options: readonly string[]): string | null => {
    skip();
    const found = options.find((w) => stands(w, i));
    if (!found) return null;
    i += found.length;
    return text.slice(i - found.length, i);
  };
  // An x can be meant for ×, unless a row is called x. After a number it was read as the unit: `afterX` is where the text goes on.
  const isX = (w: string | undefined) => w?.toLowerCase() === "x" && !byLength.some(({ name }) => name === "x");
  let afterX = -1;
  /** What the letter x stands before, at the end of a part. */
  const pastX = (): string => {
    const past = i === afterX ? text.slice(i) : (isX(text[i]) && !/^\p{L}/u.test(text.slice(i + 1))) || isXForTimes(text, i, names) ? text.slice(i + 1).trim() : "";
    return /^[\p{L}\p{N}\p{Sc}(]/u.test(past) ? past : "";
  };
  const nameAt = (at: number) => byLength.find(({ name }) => stands(name, at));
  const deeper = <T>(read: () => T): T => {
    if (++depth > DEPTH_MAX) throw new SumFault({ en: `has more than ${DEPTH_MAX} brackets or «lower of» inside each other`, no: `har mer enn ${DEPTH_MAX} parenteser eller «laveste av» inni hverandre` });
    const out = read();
    depth--;
    return out;
  };
  /** Why nothing more is read at `i`. `wantsSign`: a part has just ended there. */
  const unread = (wantsSign = false): SumFault => {
    skip();
    const rest = text.slice(i);
    const x = wantsSign && pastX();
    if (x) return new SumFault({ en: `has the letter x before «${cut(x)}», where a sign belongs: write ×`, no: `har bokstaven x foran «${cut(x)}», der det skal stå et tegn: skriv ×` });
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
        // A sign that lacks before the «and», and not the «and».
        if (!joint && (pastX() || ((nameAt(i) || scanNumber(text, i)) && /\s(and|og)\s/i.test(text.slice(i))))) throw unread(true);
        if (!joint) throw new SumFault({ en: `needs «and» and a second part after «${said} ${cut(a.text)}»`, no: `trenger «og» og en del til etter «${said} ${cut(a.text)}»` });
        skip();
        const second = i;
        const b = one();
        const end = i;
        // `the lower of A and B + C`: the sum can stand in the choice or after it.
        if (signed(Object.keys(SIGNS), one)) {
          while (signed(Object.keys(SIGNS), one));
          if (pastX() || nameAt(i) || scanNumber(text, i)) throw unread(true);
          const ways = [`${text.slice(from, second)}(${text.slice(second, i).trimEnd()})`, `(${text.slice(from, end)})${text.slice(end, i).trimEnd()}`];
          throw new SumFault({ en: `can be read in two ways: write «${ways[0]}» or «${ways[1]}»`, no: `kan leses på to måter: skriv «${ways[0]}» eller «${ways[1]}»` });
        }
        return { kind: "pick", higher, words: said, joint, a, b, text: text.slice(from, i).trim() };
      });
    }
    if (eat(["("])) {
      return deeper(() => {
        const inner = added();
        if (!eat([")"])) throw i < text.length ? unread(true) : new SumFault({ en: "has a bracket that is not closed", no: "har en parentes som ikke lukkes" });
        return { kind: "brackets", inner, text: text.slice(from, i) };
      });
    }
    const n = scanNumber(text, i);
    if (!n) throw unread();
    // The x of `3xWeight` was read with the unit, or is what comes next.
    const { unit } = n.number;
    const past = text.slice(n.end);
    const x = unit && !unit.pre ? n.end - unit.text.length : n.end + past.length - past.trimStart().length;
    const times = isXForTimes(text, x, names);
    i = times ? x : n.end;
    if (times) throw unread(true);
    if (!n.number.unit?.pre && isX(n.number.unit?.text)) afterX = text.length - text.slice(i).trimStart().length;
    return { kind: "number", number: n.number, text: n.number.text };
  };
  /** One of `signs` and the part after it, or null when none stands here. */
  const signed = (signs: readonly string[], next: () => Part): { sign: string; b: Part } | null => {
    const sign = eat(signs);
    if (!sign) return null;
    const at = i - sign.length;
    skip();
    // A name can start with a sign.
    if (Object.hasOwn(SIGNS, text[i] ?? "") && !nameAt(i)) throw new SumFault({ en: `has two signs in a row, «${cut(text.slice(at))}»: take one away, or put a number below 0 in brackets`, no: `har to tegn etter hverandre, «${cut(text.slice(at))}»: ta bort det ene, eller sett et tall under 0 i parentes` });
    return { sign, b: next() };
  };
  const chain = (next: () => Part, signs: readonly string[]) => (): Part => {
    skip();
    const from = i;
    let a = next();
    for (;;) {
      const s = signed(signs, next);
      if (!s) return a;
      a = { kind: "sum", sign: SIGNS[s.sign]!, a, b: s.b, text: text.slice(from, i) };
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
  const last = endings.at(-1);
  skip();
  const rest = text.slice(i);
  if (rest && last && rest[0] !== ")") {
    const end = last.least ? `${last.words} ${last.least.text}` : last.words;
    throw new SumFault({
      en: `has «${cut(rest)}» after «${cut(end)}», where the sum has ended: go on in a row of its own${last.least ? `, or put a sum after «${last.words}» in brackets` : ""}`,
      no: `har «${cut(rest)}» etter «${cut(end)}», der regnestykket er slutt: regn videre i en egen rad${last.least ? `, eller sett et regnestykke etter «${last.words}» i parentes` : ""}`,
    });
  }
  if (rest) throw unread(true);
  return { part, endings };
}

/** Every number written in `sum`. */
export function numbersIn(sum: Sum): WrittenNumber[] {
  const of = (p: Part): WrittenNumber[] => (p.kind === "number" ? [p.number] : p.kind === "row" ? [] : p.kind === "brackets" ? of(p.inner) : [...of(p.a), ...of(p.b)]);
  return [...of(sum.part), ...sum.endings.flatMap((e) => (e.least ? of(e.least) : []))];
}

/** The numbers and the rows that `sum` is worked out from where the rows have these values: of a choice, the part that is taken. */
export function takenIn(sum: Sum, rows: readonly number[]): { numbers: WrittenNumber[]; rows: number[] } {
  const of = (p: Part): Part[] => {
    if (p.kind === "number" || p.kind === "row") return [p];
    if (p.kind === "brackets") return of(p.inner);
    if (p.kind === "sum") return [...of(p.a), ...of(p.b)];
    const value = valueOf(p, rows);
    return [p.a, p.b].flatMap((side) => (alike(valueOf(side, rows), value) ? of(side) : []));
  };
  let taken = of(sum.part);
  sum.endings.forEach((e, k) => {
    if (!e.least) return;
    const [before, least] = [ended(valueOf(sum.part, rows), sum.endings.slice(0, k), rows), valueOf(e.least, rows)];
    if (alike(before, least)) taken.push(...of(e.least));
    else if (least > before) taken = of(e.least);
  });
  return { numbers: taken.flatMap((p) => (p.kind === "number" ? [p.number] : [])), rows: taken.flatMap((p) => (p.kind === "row" ? [p.row] : [])) };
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

const roundDown = (x: number) => Math.floor(x + 1e-9);

/** `value` after the row's «at least» and «rounded down». */
export function ended(value: number, endings: readonly Ending[], rows: readonly number[], divisors?: number[]): number {
  let x = clean(value);
  for (const e of endings) x = e.least ? Math.max(x, valueOf(e.least, rows, divisors)) : roundDown(x);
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
