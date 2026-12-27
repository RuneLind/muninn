/**
 * The words of a line of text, as the slide search compares them, and the ways
 * to find a word in all that have been seen. Pure but for that list.
 */

/**
 * A question in one line: one space between its words, and at most `most`
 * characters. The cut splits no surrogate pair, but it can split a flag, or a
 * letter and its accent. What goes to the slides goes through this; the fields
 * show the text as typed, and `/search` asks the documents for it as typed. It
 * uses nothing from outside, because the script of `/search` has it as text.
 */
export function oneLine(question: string, most = Infinity): string {
  return question.replace(/\s+/g, " ").trim().slice(0, most).replace(/[\ud800-\udbff]$/, "").trimEnd();
}

// ── Letters ──────────────────────────────────────────────────────────────────

const LETTERS: Record<string, string> = { ø: "o", ł: "l", đ: "d", ß: "ss", æ: "ae", œ: "oe", ς: "σ" };
const DROPPED = /[™®©℠'’‘ʼ´`′‛]/;

/** Text in small, plain letters, and where each of its characters stood. */
export function fold(text: string): { text: string; at: (i: number) => number } {
  if (/^[\x00-\x26\x28-\x5f\x61-\x7e]*$/.test(text)) return { text: text.toLowerCase(), at: (i) => i };
  let folded = "";
  const from: number[] = [];
  let i = 0;
  for (const char of text) {
    const plain = DROPPED.test(char)
      ? ""
      : char < "\x7f"
        ? char.toLowerCase()
        : char.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replace(/[øłđßæœς]/g, (c) => LETTERS[c]!);
    for (let k = 0; k < plain.length; k++) from.push(i);
    folded += plain;
    i += char.length;
  }
  from.push(text.length);
  return { text: folded, at: (k) => from[k]! };
}

// ── The words of a line ──────────────────────────────────────────────────────

/** What stands between a word and the one before it. */
export const GAP = {
  /** It is the first of its line, or a second reading of what has been read. */
  none: 0,
  other: 1,
  space: 2,
  /** One sign with a space beside it: `AI / ML`, and `CLAUDE. md`, as the reader often writes `CLAUDE.md`. */
  apart: 3,
  /** A hyphen, or nothing at all. */
  joined: 4,
  /** Up to three other signs, as in `a/b`. */
  signs: 5,
} as const;

export interface Token {
  word: string;
  from: number;
  to: number;
  gap: number;
}

/** A million and a trillion are capitals: a small m or t is mostly minutes, metres, tonnes or tokens. */
const UNITS: Record<string, string> = { trillion: "T", billion: "b", million: "M", thousand: "k", tn: "T", bn: "b", mn: "M" };
const END = "(?![\\p{L}\\p{N}])";
/** An amount: sign, number, a large number's unit or percent or up to three letters, and a sign that stands after. */
const AMOUNT =
  "(?:(\\p{Sc})\\s?)?(\\d{1,3}(?:,\\d{3})+(?!\\d)(?:\\.\\d+)?|\\d+(?:\\.\\d+)*)" +
  `(?:\\s?(trillion|billion|million|thousand|tn|bn|mn|[kmbt])${END}|\\s?(%|per\\s?cent${END})|(\\p{L}{1,3})${END})?` +
  "(?:\\s?(\\p{Sc})(?!\\s?\\d|\\p{L}))?";
/** An amount, a letter with its sign (`C++`, `C#`), or a word. In `P#NP` the sign is no part of the letter. */
const TOKEN = new RegExp(`${AMOUNT}|\\p{L}(?:\\+\\+|#(?!\\p{L}))|\\p{L}(?:[\\p{L}\\p{N}]|(?<=\\d)\\.(?=\\d))*`, "gu");
const HYPHEN = /^[-‐–−]$/;
const RANGE = /^\s?[-‐–—−]\s?$/;
const CAPITAL_UNIT = /\d\s?[MT](?!\p{L})/u;
const SIGN_OR_POINT = /\p{Sc}|\.\d+(?:[-‐–—−]\d+)?[mt](?!\p{L})/u;
/** What may be one word with a bar or a 1 read for a letter: `ap|`, `1nference`. */
const MISREAD = /(?<![\p{L}\p{N}|])(?:1+\p{L}{4,}|[\p{L}\p{N}]*\|[\p{L}\p{N}|]*)/gu;

/** `next` is the text after the gap, as it stands: a full stop before a capital ends a sentence. */
function gapOf(between: string, next: string): number {
  if (between === "" || HYPHEN.test(between)) return GAP.joined;
  if (/^\s+$/.test(between)) return GAP.space;
  if (/^(?:\s[/&]\s?|[/&]\s)$/.test(between) || (/^\.\s$/.test(between) && /^\p{Ll}/u.test(next))) return GAP.apart;
  return /^\S{1,3}$/.test(between) ? GAP.signs : GAP.other;
}

/**
 * Whether m and t are a million and a trillion in an amount or a whole range as
 * it is written: when one is a capital, and on a slide also with a sign (`$4m`)
 * or a number with a point that the letter touches (`1.8m`, `1.5-2m`).
 */
const isLarge = (written: string, isQuestion: boolean): boolean => CAPITAL_UNIT.test(written) || (!isQuestion && SIGN_OR_POINT.test(written));

/**
 * The words of a line in order, and after them those that are a second reading.
 * They and their places are those of the folded line. In a question «4m» and
 * «1.8m» stay small, because a small m finds a million too.
 */
export function tokensOf(line: string, isQuestion = false): Token[] {
  const { text, at } = fold(line);
  const tokens: Token[] = [];
  const second: Token[] = [];
  let last: { sign: string; number: string; unit: string; token: Token } | null = null;
  for (const m of text.matchAll(TOKEN)) {
    const [whole, before, digits, scale, percent, letters, after] = m;
    const from = m.index;
    const to = from + whole.length;
    const between = text.slice(tokens.at(-1)?.to ?? from, from);
    const token = { word: whole, from, to, gap: tokens.length > 0 ? gapOf(between, line.slice(at(from), at(from) + 2)) : GAP.none };
    if (!digits) last = null;
    else {
      const number = digits.replaceAll(",", "");
      let sign = before ?? after ?? "";
      let unit = scale ? (UNITS[scale] ?? scale) : percent ? "%" : (letters ?? "");
      // With spaces round the dash only percent is shared: `13 - 18%`, but not `Top 10 - $5B`.
      const range =
        last && RANGE.test(between) && last.token.gap !== GAP.joined && (between.length === 1 || (unit === "%" && !last.sign)) ? last : null;
      if (range) sign ||= range.sign;
      const written = () => line.slice(at(range?.token.from ?? from), at(to)).normalize("NFKD");
      const large = (u: string) => ((u === "m" || u === "t") && isLarge(written(), isQuestion) ? u.toUpperCase() : u);
      if (range) range.token.word = (range.sign || sign) + range.number + large(range.unit || unit);
      unit = large(unit);
      token.word = sign + number + unit;
      last = { sign, number, unit, token };
      const inLetters = scale && scale.length > 2 ? scale : percent && percent !== "%" ? "percent" : "";
      if (inLetters) {
        const start = text.indexOf(scale ?? percent!, from);
        second.push({ word: inLetters, from: start, to: start + (scale ?? percent!).length, gap: GAP.none });
      }
    }
    tokens.push(token);
  }
  if (text.includes("|") || text.includes("1")) {
    for (const m of text.matchAll(MISREAD)) {
      if (looseOf(m[0]) !== null) second.push({ word: m[0], from: m.index, to: m.index + m[0].length, gap: GAP.none });
    }
  }
  return [...tokens, ...second];
}

// ── All words seen ───────────────────────────────────────────────────────────

export interface Amount {
  sign: string;
  number: string;
  unit: string;
}

export function amountOf(word: string): Amount | null {
  const m = /^(\p{Sc}?)(\d[\d.]*)(%|\p{L}{0,3})$/u.exec(word);
  return m && { sign: m[1]!, number: m[2]!, unit: m[3]! };
}

/** Whether it is an amount and nothing else: `100ms` can also be the beginning of a word. */
export const isPlainAmount = (amount: Amount | null): boolean => amount !== null && (amount.sign !== "" || amount.unit.length < 2);

/** The word with I, l, 1 and | as one letter; null when it is made of those alone, or is an amount. */
export function looseOf(word: string): string | null {
  if (!/[^\P{L}il]/u.test(word) || isPlainAmount(amountOf(word))) return null;
  return word.replace(/[il1|]/g, "l");
}

const WORDS: string[] = [];
const numbers = new Map<string, number>();
const byStart = new Map<string, number[]>();
const byLoose = new Map<string, number[]>();
const byNumber = new Map<string, number[]>();

function addTo(lists: Map<string, number[]>, key: string, n: number): void {
  const list = lists.get(key);
  if (list) list.push(n);
  else lists.set(key, [n]);
}

/** A number for each word that stands on a slide. One list for all indexes; it only grows, so a number keeps its word. */
export function numberOf(word: string): number {
  let n = numbers.get(word);
  if (n === undefined) {
    n = WORDS.length;
    // A copy: the word is cut out of a line, and would keep all of it in memory.
    const own = Buffer.from(word).toString();
    WORDS.push(own);
    numbers.set(own, n);
    if (own.length >= 3) addTo(byStart, own.slice(0, 3), n);
    const loose = looseOf(own);
    if (loose !== null) addTo(byLoose, loose, n);
    const amount = amountOf(own);
    if (amount) addTo(byNumber, amount.number, n);
  }
  return n;
}

export const wordCount = (): number => WORDS.length;
export const wordAt = (n: number): string => WORDS[n]!;
export const knownNumber = (word: string): number | undefined => numbers.get(word);
/** The words that begin with these letters; none when they are fewer than three, for two letters are a whole word. */
export const beginningWith = (letters: string): number[] => (byStart.get(letters.slice(0, 3)) ?? []).filter((n) => beginsWith(WORDS[n]!, letters));
export const withNumber = (number: string): readonly number[] => byNumber.get(number) ?? [];
export const lookalikes = (loose: string): readonly number[] => byLoose.get(loose) ?? [];
/** The words that are the same but for I, l, 1 and |, where there is more than one. */
export const lookalikeGroups = (): Iterable<readonly number[]> => byLoose.values().filter((group) => group.length > 1);

/** Whether a word begins with these letters. A number at their end must be a whole one. */
export function beginsWith(word: string, letters: string): boolean {
  return word.startsWith(letters) && !(/\d$/.test(letters) && /^\.?\d/.test(word.slice(letters.length)));
}
