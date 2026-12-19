/**
 * A scanner module for `WIKI_ANSWER_SCANNER` in tests (contract:
 * `src/wiki/answer-scanner.ts`): it flags {@link SCANNED_NUMBER}, written whole
 * or with one space after the sixth digit, and gives the reasons the real one does.
 * It decodes character references and runs NFKC per line first, as a real one can:
 * NFKC is quadratic on a run of combining marks of mixed class.
 * The number is synthetic: its first six digits are no date.
 */
import { fileURLToPath } from "node:url";

export const SCANNED_NUMBER = "00000012345";
export const SCANNED_REASON = "fødselsnummer *********45";
/** A text with this word makes the scanner throw an error that quotes the text. */
export const SCANNER_THROWS_ON = "skannerfeil";
export const SCANNER_FIXTURE = fileURLToPath(import.meta.url);

export function scanAnswer(text: string): { reason: string }[] {
  if (text.includes(SCANNER_THROWS_ON)) throw new Error(`cannot scan: ${text}`);
  const read = (line: string) => line.replace(/&#(\d{1,7});?/g, (_, n) => String.fromCodePoint(Number(n))).normalize("NFKC");
  return text.split(/\r?\n/).map(read).flatMap((line, i) => (/000000 ?12345/.test(line) ? [{ reason: `linje ${i + 1}: ${SCANNED_REASON}` }] : []));
}
