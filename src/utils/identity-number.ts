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

/** The named references that stand for a space, a dash, a sign a reader does not
 *  see, or a character this file reads. */
const NAMED: Readonly<Record<string, string>> = {
  nbsp: " ", ensp: " ", emsp: " ", thinsp: " ", numsp: " ", puncsp: " ", hairsp: " ", tab: " ", newline: " ",
  ndash: "-", mdash: "-", minus: "-", hyphen: "-", dash: "-", horbar: "-", shy: "", zwnj: "", zwj: "", zerowidthspace: "", nobreak: "",
  lowbar: "_", period: ".", ast: "*", bsol: "\\", lt: "<", gt: ">", sup1: "¹", sup2: "²", sup3: "³",
};
const REFERENCE = /&(?:#(\d{1,7})|#x([\da-f]{1,6})|(sup[123]|[a-z]+));?/gi;
const decoded = (text: string): string =>
  text.replace(/&amp;/gi, "&").replace(REFERENCE, (whole, dec?: string, hex?: string, name?: string) => {
    if (name) return NAMED[name.toLowerCase()] ?? whole;
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
  });

/**
 * The text as a person reads it: references decoded, marks on and signs between
 * the letters that nobody sees gone, an underscore and any run of white space
 * one space. `sign` is put for each piece of markup and each digit that is no
 * digit of a number (a footnote's ², a circled one), which must go before NFKC
 * makes it one. The marks go first too: NFKC is quadratic on a run of them.
 */
const plain = (text: string, sign: "" | " "): string =>
  text
    .replace(/\p{No}/gu, sign)
    .replace(/\p{M}+/gu, "")
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/[*`~\\[\]]/g, sign)
    .replace(/[\s\p{Cc}_]+/gu, " ");

export function holdsIdentityNumber(text: string): boolean {
  const said = decoded(text);
  // Twice: with markup read as nothing it joins what it splits, and with a tag
  // kept and a space for a sign, digits it keeps apart stay apart.
  for (const read of [plain(said.replace(/<[a-z/!][^<>]*>/gi, ""), ""), plain(said, " ")]) {
    // The lookahead lets candidates overlap: a wrong one never hides the next.
    for (const m of read.matchAll(WRITTEN)) {
      const d = m[1]!.replace(/\D/g, "").split("").map(Number);
      if (checkDigit(d, FIRST) === d[9] && checkDigit(d, SECOND) === d[10]) return true;
    }
  }
  return false;
}

/** The text with each digit hidden when it holds one, for a person to read. */
export const maskIdentityNumber = (text: string): string => (holdsIdentityNumber(text) ? text.replace(/\p{N}/gu, "#") : text);
