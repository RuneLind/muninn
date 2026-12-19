/**
 * Does a text hold a Norwegian national identity number? True for an 11-digit
 * number whose two check digits are right, written whole or split after the
 * sixth digit. The date part is not judged, so a D-number, an H-number and a
 * synthetic one count too.
 *
 * Chat and the answer cards use the scanner `WIKI_ANSWER_SCANNER` names
 * (`src/wiki/answer-scanner.ts`), a module only the pod's image ships. This is
 * for a caller on a machine without it.
 */
const FIRST = [3, 7, 6, 1, 8, 9, 4, 5, 2];
const SECOND = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];

const checkDigit = (digits: readonly number[], weights: readonly number[]): number =>
  (11 - (weights.reduce((sum, w, i) => sum + w * digits[i]!, 0) % 11)) % 11;

export function holdsIdentityNumber(text: string): boolean {
  // The lookahead lets candidates overlap: a wrong one never hides the next.
  for (const m of text.normalize("NFKC").matchAll(/(?<!\d)(?=(\d{6}[ .-]?\d{5})(?!\d))/g)) {
    const d = m[1]!.replace(/\D/g, "").split("").map(Number);
    if (checkDigit(d, FIRST) === d[9] && checkDigit(d, SECOND) === d[10]) return true;
  }
  return false;
}
