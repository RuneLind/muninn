/**
 * The sums a `<TryRule>` row can hold, in Norwegian and English: × / + −,
 * brackets, «the lower of … and …», «the higher of … and …», and at the end
 * «, at least …» and «, rounded down». Read by hand, one character after the
 * other, so a long row costs its length and no more. A name in a sum is a row
 * above it: there is no order to work out, and no circle. A sign after the
 * second part of a choice is refused: brackets say what it belongs to
 * (`try-rule-ways.ts`).
 */

import { compare, decimal, floorOf, isSame, minus, over, plus, times, type Exact } from "./exact.ts";
import { LEAD_MAX, nameWith, scanNumber, WORD_CHAR, wordBefore, type WrittenNumber } from "./try-rule-number.ts";
import { newSlot, waysToRead } from "./try-rule-ways.ts";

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
/** Words that are written for a sign. Right after a number they were read as its unit. */
const SIGN_WORDS = ["plus", "pluss", "minus", "times", "ganger", "gange", "over", "by", "divided", "delt"];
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
  return /^x$/i.test(text[at] ?? "") && !named(at) && (named(at + 1) || /^[\p{Sc}(]$/u.test(text[at + 1] ?? "") || (/^[\p{L}\p{N}]$/u.test(text[at + 1] ?? "") && scanNumber(text, at + 1, names) !== null));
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
  /** A number's unit that begins with an x: from where, and where it ends. */
  let unitX = { from: -1, to: -1 };
  /** Goes back to the start of a name that was read as a number's unit so far as it has no space: the X of `3X factor`. */
  const backToName = () => {
    if (i >= unitX.to && text.slice(unitX.to, i).trim() === "" && (nameAt(unitX.from)?.name.length ?? 0) > unitX.to - unitX.from) i = unitX.from;
  };
  /** What the letter x stands before, at the end of a part. */
  const pastX = (): string => {
    const past = i === afterX ? text.slice(i) : nameAt(i) ? "" : (isX(text[i]) && !/^\p{L}/u.test(text.slice(i + 1))) || isXForTimes(text, i, names) ? text.slice(i + 1).trim() : "";
    return /^[\p{L}\p{N}\p{Sc}(]/u.test(past) ? past : "";
  };
  /** The last number's unit where it is no unit: a word for a sign, or «at least». */
  let word = { from: -1, to: -1 };
  const nameAt = (at: number) => byLength.find(({ name }) => stands(name, at));
  const deeper = <T>(read: () => T): T => {
    if (++depth > DEPTH_MAX) throw new SumFault({ en: `has more than ${DEPTH_MAX} brackets or «lower of» inside each other`, no: `har mer enn ${DEPTH_MAX} parenteser eller «laveste av» inni hverandre` });
    const out = read();
    depth--;
    return out;
  };
  /** Whether a name, a number or a bracket stands at `i`, where a part has just ended. */
  const lacksSign = (): boolean => {
    skip();
    backToName();
    return pastX() !== "" || text[i] === "(" || nameAt(i) !== undefined || scanNumber(text, i, names) !== null;
  };
  /** Why nothing more is read at `i`. `wantsSign`: a part has just ended there. */
  const unread = (wantsSign = false): SumFault => {
    skip();
    const lacks = wantsSign && lacksSign();
    const amount = wordBefore(text, i);
    // `plus 5` after a part: the word is meant for the sign.
    const signLacks = lacks || (wantsSign && amount !== null);
    if (signLacks && word.to >= 0 && text.slice(word.to, i).trim() === "") i = word.from;
    if (wantsSign && depth === 0 && !nameAt(i) && LEAST.some((w) => stands(w, i))) return new SumFault({ en: `lacks a comma before «${cut(text.slice(i))}»`, no: `mangler et komma foran «${cut(text.slice(i))}»` });
    const rest = text.slice(i);
    const x = lacks && pastX();
    if (x) return new SumFault({ en: `has the letter x before «${cut(x)}», where a sign belongs: write ×`, no: `har bokstaven x foran «${cut(x)}», der det skal stå et tegn: skriv ×` });
    if (!rest) return new SumFault({ en: `ends too early: «${cut(text)}»`, no: `slutter for tidlig: «${cut(text)}»` });
    const above = /^[-−–]\s*/.exec(rest);
    const named = above && nameAt(i + above[0].length);
    if (named && named.row < self) {
      const as = names[named.row]!;
      return new SumFault({ en: `has a minus before the name «${as}», and it can only stand before a number: write 0 − ${as}`, no: `har et minus foran navnet «${as}», og det kan bare stå foran et tall: skriv 0 − ${as}` });
    }
    if (signLacks) return new SumFault({ en: `has «${cut(rest)}» with no sign before it, such as × or +`, no: `har «${cut(rest)}» uten et tegn foran, som × eller +` });
    // A word of at most three letters that begins no name was read as a currency.
    const as = amount && nameWith(amount.word, names);
    if (amount)
      return new SumFault({
        en: `has «${amount.text}», which is no row above it, and no amount: ${as ? `the name of the row «${as}» begins with «${amount.word}»` : `a unit before a number has at most ${LEAD_MAX} letters`}`,
        no: `har «${amount.text}», som ikke er en rad over den, og ikke et beløp: ${as ? `navnet på raden «${as}» begynner med «${amount.word}»` : `en enhet foran et tall har høyst ${LEAD_MAX} bokstaver`}`,
      });
    return new SumFault({ en: `has «${cut(rest)}», which is no row above it, no number and no sign the rule can use`, no: `har «${cut(rest)}», som verken er en rad over den, et tall eller et tegn regelen kan bruke` });
  };

  // Where the parts stand, for a sum that can be read in more than one way.
  const slots = [newSlot()];
  let slot = slots[0]!;
  const inSlot = <T>(read: () => T, single = false): T => {
    const before = slot;
    slots.push((slot = newSlot(single)));
    const out = read();
    slot = before;
    return out;
  };
  const one = (): Part => {
    skip();
    const from = i;
    const part = onePart(from);
    if (part.kind !== "pick") {
      slot.items.push({ open: slot.open, from, to: i });
      slot.open = [];
    }
    return part;
  };
  const onePart = (from: number): Part => {
    // `NOK 40` is an amount also beside a row called NOK: after a name a sign would have to follow.
    const name = WORD_CHAR.test(text[i] ?? "") && scanNumber(text, i, names)?.number.unit?.pre ? undefined : nameAt(i);
    if (name) {
      const as = names[name.row]!;
      const amount = wordBefore(text, i);
      if (amount && amount.word.length <= LEAD_MAX && amount.word.toLowerCase() === name.name) {
        const above = name.row < self;
        throw new SumFault({
          en: `has «${amount.text}», where «${amount.word}» is the row of that name and no unit${above ? ", with no sign after it, such as × or +" : ""}`,
          no: `har «${amount.text}», der «${amount.word}» er raden med det navnet og ingen enhet${above ? ", uten et tegn etter, som × eller +" : ""}`,
        });
      }
      if (name.row === self) throw new SumFault({ en: "uses itself", no: "bruker seg selv" });
      if (name.row > self) throw new SumFault({ en: `uses «${as}», which stands further down: a row can only use rows above it`, no: `bruker «${as}», som står lenger ned: en rad kan bare bruke rader over seg` });
      i += name.name.length;
      return { kind: "row", row: name.row, text: text.slice(from, i) };
    }
    for (const [words, higher] of PICKS) {
      const said = eat([words]);
      if (!said) continue;
      return deeper(() => {
        slot.open.push(from);
        const a = inSlot(added);
        const joint = eat(JOINTS);
        // A sign that lacks before the «and», and not the «and».
        if (!joint && (lacksSign() || wordBefore(text, i)) && (pastX() || /\s(and|og)\s/i.test(text.slice(i)))) throw unread(true);
        if (!joint) throw new SumFault({ en: `needs «and» and a second part after «${said} ${cut(a.text)}»`, no: `trenger «og» og en del til etter «${said} ${cut(a.text)}»` });
        // A sign after it goes with it here, and `waysToRead` tells it once the row is read.
        const b = added();
        return { kind: "pick", higher, words: said, joint, a, b, text: text.slice(from, i).trim() };
      });
    }
    if (eat(["("])) {
      return deeper(() => {
        const inner = inSlot(added);
        if (!eat([")"])) throw i < text.length ? unread(true) : new SumFault({ en: "has a bracket that is not closed", no: "har en parentes som ikke lukkes" });
        return { kind: "brackets", inner, text: text.slice(from, i) };
      });
    }
    const n = scanNumber(text, i, names);
    if (!n) throw unread();
    // The x of `3xWeight` was read with the unit, or is what comes next.
    const { unit } = n.number;
    const past = text.slice(n.end);
    const x = unit && !unit.pre ? n.end - unit.text.length : n.end + past.length - past.trimStart().length;
    const times = isXForTimes(text, x, names);
    i = times ? x : n.end;
    if (times) throw unread(true);
    if (unit && !unit.pre) {
      if (/^x/i.test(unit.text)) unitX = { from: x, to: n.end };
      if (SIGN_WORDS.includes(unit.text.toLowerCase()) || LEAST.some((w) => stands(w, x))) word = { from: x, to: n.end };
    }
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
    if (least) endings.push({ least: inSlot(one, true), words: least });
    else {
      const words = eat(ROUNDED);
      if (!words) {
        skip();
        const rest = cut(text.slice(i));
        if (!rest) throw unread();
        throw new SumFault({ en: `has «${rest}» after a comma, where only «at least …» or «rounded down» can stand`, no: `har «${rest}» etter et komma, der bare «minst …» eller «rundet ned» kan stå` });
      }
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
  const unsure = waysToRead(text, slots);
  if (unsure) {
    const either = (or: string) => unsure.ways.map((way) => `«${way}»`).join(", ").replace(/», «(?!.*», «)/, `» ${or} «`);
    if (unsure.more) throw new SumFault({ en: `can be read in more than three ways, and brackets say which: write ${either("or")}, or set them in another way`, no: `kan leses på mer enn tre måter, og parenteser sier hvilken: skriv ${either("eller")}, eller sett dem på en annen måte` });
    const three = unsure.ways.length === 3;
    throw new SumFault({ en: `can be read in ${three ? "three" : "two"} ways: write ${either("or")}`, no: `kan leses på ${three ? "tre" : "to"} måter: skriv ${either("eller")}` });
  }
  return { part, endings };
}

/** Every number and row in `part`, in turn. */
const leaves = (p: Part): Part[] => (p.kind === "number" || p.kind === "row" ? [p] : p.kind === "brackets" ? leaves(p.inner) : [...leaves(p.a), ...leaves(p.b)]);
const leavesOf = (sum: Sum) => [sum.part, ...sum.endings.flatMap((e) => e.least ?? [])].flatMap(leaves);
/** Every number written in `sum`, and every row it uses. */
export const numbersIn = (sum: Sum): WrittenNumber[] => leavesOf(sum).flatMap((p) => (p.kind === "number" ? [p.number] : []));
export const rowsIn = (sum: Sum): number[] => leavesOf(sum).flatMap((p) => (p.kind === "row" ? [p.row] : []));

/** A value, or null where something is divided by 0. */
export type Value = Exact | null;
export type Rows = readonly Value[];

/** The numbers and the rows that `sum` is worked out from where the rows have these values: of a choice, the part that is taken. */
export function takenIn(sum: Sum, rows: Rows): { numbers: WrittenNumber[]; rows: number[] } {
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
    else if (before && least && compare(least, before) > 0) taken = of(e.least);
  });
  return { numbers: taken.flatMap((p) => (p.kind === "number" ? [p.number] : [])), rows: taken.flatMap((p) => (p.kind === "row" ? [p.row] : [])) };
}

/** Whether both have a value, and the same. */
export const alike = (a: Value, b: Value): boolean => a !== null && b !== null && isSame(a, b);
const pickOf = (higher: boolean, a: Value, b: Value): Value => (a === null || b === null ? null : compare(a, b) > 0 === higher ? a : b);

/** A choice, and the part that stands in its place. */
export type Swap = { pick: Pick; by: Part };
/** `part` where the rows have these values. `divisors` collects what is divided by. */
export function valueOf(part: Part, rows: Rows, divisors?: Value[], swap?: Swap): Value {
  if (part.kind === "number") return part.number.value;
  if (part.kind === "row") return rows[part.row]!;
  if (part.kind === "brackets") return valueOf(part.inner, rows, divisors, swap);
  if (part === swap?.pick) return valueOf(swap.by, rows);
  const a = valueOf(part.a, rows, divisors, swap);
  const b = valueOf(part.b, rows, divisors, swap);
  if (part.kind === "pick") return pickOf(part.higher, a, b);
  if (part.sign === "/") divisors?.push(b);
  if (a === null || b === null) return null;
  if (part.sign === "/") return b.top === 0n ? null : over(a, b);
  return part.sign === "×" ? times(a, b) : part.sign === "+" ? plus(a, b) : minus(a, b);
}

/** A value after the row's «at least» and «rounded down». */
export function ended(value: Value, endings: readonly Ending[], rows: Rows, divisors?: Value[]): Value {
  for (const e of endings) value = e.least ? pickOf(true, value, valueOf(e.least, rows, divisors)) : value && decimal(floorOf(value));
  return value;
}

export const sumOf = (sum: Sum, rows: Rows, divisors?: Value[]): Value => ended(valueOf(sum.part, rows, divisors), sum.endings, rows, divisors);

const bare = (p: Part): Part => (p.kind === "brackets" ? bare(p.inner) : p);

/** The parts one «lower of» or «higher of» chooses between, one inside another taken as one. */
export function choices(pick: Pick): Part[] {
  return [pick.a, pick.b].map(bare).flatMap((p) => (p.kind === "pick" ? choices(p) : [p]));
}

/** The one choice in a sum, or null when it has none, or two apart from each other. */
export function choiceIn(part: Part): Pick | null {
  const all = (p: Part): Pick[] => (p.kind === "pick" ? [p] : p.kind === "brackets" ? all(p.inner) : p.kind === "sum" ? [...all(p.a), ...all(p.b)] : []);
  const found = all(part);
  return found.length === 1 ? found[0]! : null;
}
