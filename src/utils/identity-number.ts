/**
 * Does a text hold a Norwegian national identity number? True for an 11-digit
 * number whose two check digits are right, written whole or in the groups
 * people write it in. The check digits alone decide: the date part is not
 * judged, so a D-number, an H-number and a synthetic one count too, and so does
 * a date beside a count that happens to fit.
 *
 * Chat and the answer cards use the scanner `WIKI_ANSWER_SCANNER` names
 * (`src/wiki/answer-scanner.ts`), a module only the pod's image ships. This is
 * for a caller on a machine without it.
 */
const FIRST = [3, 7, 6, 1, 8, 9, 4, 5, 2];
const SECOND = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];

const checkDigit = (digits: readonly number[], weights: readonly number[]): number =>
  (11 - (weights.reduce((sum, w, i) => sum + w * digits[i]!, 0) % 11)) % 11;

const checked = (d: readonly number[]): boolean => checkDigit(d, FIRST) === d[9] && checkDigit(d, SECOND) === d[10];

/** Added to the month: nothing, 40 in an H-number, 80 or 65 in a synthetic test number. */
const MONTH_PLUS = [0, 40, 80, 65];
const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * Are these eleven digits such a number, its date judged too? For a caller that joins digits whatever signs stand between.
 * The weights are Skatteetaten's (skatteetaten.github.io/folkeregisteret-api-dokumentasjon/nytt-fodselsnummer-fra-2032/),
 * and so is a test number's month + 80 (…/test-for-konsumenter/). A D-number has 40 more on the day.
 * That page also tells of numbers given out from 2032, whose first control digit may follow a wider rule: no function
 * here knows them yet.
 */
export function isDatedIdentityNumber(d: readonly number[]): boolean {
  const day = (d[0]! * 10 + d[1]!) % 40;
  const month = d[2]! * 10 + d[3]!;
  return day > 0 && d[0]! < 8 && MONTH_PLUS.some((plus) => day <= (DAYS[month - plus - 1] ?? 0)) && checked(d);
}

/** Between two groups: nothing, a space, or a dot or a dash with or without one. */
const GAP = String.raw`(?: ?[.\p{Pd}\u2212] ?| )`;
/** `ddmmyy ddddd`, the date as `dd.mm.yy` and the last five as `ddd dd`. */
const WRITTEN = new RegExp(String.raw`(?<!\d)(?=((?:\d{6}|\d\d${GAP}\d\d${GAP}\d\d)${GAP}?\d{3}${GAP}?\d\d)(?!\d))`, "gu");

type Choice = readonly [name: string, apply: (text: string) => string];
const asItStands = (text: string) => text;

/** Named references that are no space: a sign nobody sees, and the signs that
 *  keep two numbers apart. Any other is read as a space. */
const NAMED: Readonly<Record<string, string>> = {
  shy: "", zwnj: "", zwj: "", sup1: "¹", sup2: "²", sup3: "³", lt: "<", gt: ">", amp: "&", quot: '"', apos: "'",
  middot: "·", bull: "•", comma: ",", colon: ":", semi: ";", sol: "/", vert: "|", plus: "+", times: "×", equals: "=", hellip: "…",
};
const decoded = (text: string): string =>
  text.replace(/&amp;/g, "&").replace(/&(?:#(\d{1,7});?|#x([\da-f]{1,6});?|([a-z][a-z\d]*);)/gi, (_whole, dec?: string, hex?: string, name?: string) => {
    if (name) return Object.hasOwn(NAMED, name) ? NAMED[name]! : " ";
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
  });

/** A tag, and what a link has beside its words: its target, or a wikilink's page. */
const TAGS = /<[a-z/!][^<>]*>|(?<=\])(?:\([^()]*\)|\[[^[\]]*\])|(?<=\[\[)[^[\]|]*\|/gi;
const SIGNS = /[*_`~\\[\]{}"'“”‘’«»]/g;
/** Marks on a letter, and digits that are no digit of a number: ², ①. */
const MARKS = /[\p{M}\p{No}]+/gu;

/**
 * The text is read in each combination of these, and a number in ANY of them
 * counts, so a reading that joins or parts digits never hides what another
 * finds. Markup signs always go: no number has one inside it, so a space in
 * their place keeps what they would have kept. Tags and signs are one choice:
 * apart, they would only find a number one of them splits inside a group of
 * digits while the other parts it from a digit beside it.
 */
const REFERENCES: readonly Choice[] = [["as they stand", asItStands], ["decoded", decoded]];
const MARKUP: readonly Choice[] = [
  ["tags kept", (t) => t.replace(SIGNS, " ")],
  ["a space", (t) => t.replace(TAGS, " ").replace(SIGNS, " ")],
  ["nothing", (t) => t.replace(TAGS, "").replace(SIGNS, "")],
];
const ON_LETTERS: readonly Choice[] = [["as they stand", asItStands], ["a space", (t) => t.replace(MARKS, " ")], ["nothing", (t) => t.replace(MARKS, "")]];

/** NFKC, invisible signs out, any run of white space one space. Letters and long
 *  runs of marks are cut short first: no letter becomes a digit or a gap, NFKC is
 *  quadratic on marks, and one Arabic sign becomes 18. */
const settled = (text: string): string =>
  text.replace(/(\p{M}{8})\p{M}+/gu, "$1").replace(/\p{L}+/gu, "x").normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/[\s\p{Cc}]+/gu, " ");

/** Every reading of a text, named by its choices. Exported for the tests. */
export function* identityReadings(text: string): Generator<[name: string, read: string]> {
  for (const [references, decode] of REFERENCES) {
    const said = decode(text);
    for (const [markup, strip] of MARKUP) {
      const bare = strip(said);
      for (const [marks, clear] of ON_LETTERS) yield [`references ${references}, markup ${markup}, marks ${marks}`, settled(clear(bare))];
    }
  }
}

export function holdsIdentityNumber(text: string): boolean {
  const seen = new Set<string>();
  for (const [, read] of identityReadings(text)) {
    if (seen.has(read)) continue;
    seen.add(read);
    // The lookahead lets candidates overlap: a wrong one never hides the next.
    for (const m of read.matchAll(WRITTEN)) {
      const d = m[1]!.replace(/\D/g, "").split("").map(Number);
      if (checked(d)) return true;
    }
  }
  return false;
}

/** The text with each digit hidden when it holds one, for a person to read. */
export const maskIdentityNumber = (text: string): string => (holdsIdentityNumber(text) ? text.replace(/\p{N}/gu, "#") : text);
