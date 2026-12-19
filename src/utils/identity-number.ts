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

/** Between two groups: nothing, a space, or a dot or a dash with or without one. */
const GAP = String.raw`(?: ?[.\p{Pd}\u2212] ?| )`;
/** `ddmmyy ddddd`, the date as `dd.mm.yy` and the last five as `ddd dd`. */
const WRITTEN = new RegExp(String.raw`(?<!\d)(?=((?:\d{6}|\d\d${GAP}\d\d${GAP}\d\d)${GAP}?\d{3}${GAP}?\d\d)(?!\d))`, "gu");

export function holdsIdentityNumber(text: string): boolean {
  // Signs no reader sees (a soft hyphen, a zero-width space) go first, and any
  // run of white space is one space.
  const read = text.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/[\s\p{Cc}]+/gu, " ");
  // The lookahead lets candidates overlap: a wrong one never hides the next.
  for (const m of read.matchAll(WRITTEN)) {
    const d = m[1]!.replace(/\D/g, "").split("").map(Number);
    if (checkDigit(d, FIRST) === d[9] && checkDigit(d, SECOND) === d[10]) return true;
  }
  return false;
}

/** The text with each digit hidden when it holds one, for a person to read. */
export const maskIdentityNumber = (text: string): string => (holdsIdentityNumber(text) ? text.replace(/\d/g, "#") : text);
