/**
 * When two texts say the same words, for the check and for the chat page. The
 * check counts the equal places in the page's text, the chat page finds them in
 * the reader's HTML (`source-place.ts`). No imports, so the browser can read it.
 */

/** Which of a page's equal places a claim rests on. Both are left out when no other is found: for a row among the
 *  rows, for other words in the page file, so not in a csv file that the page draws. */
export interface WhichPlace {
  /** Counts from 0, in the page's order. */
  nth?: number;
  /** How many there are. It is 1 when the words stand elsewhere too, but not as a line or a sentence. */
  of?: number;
}

/** The signs of a text that are compared: all but spaces. */
export const signsOf = (text: string): string[] => [...text.normalize("NFC").replace(/\s/g, "")];

/** Signs that the reader's HTML has in a few other places than the plain text, as the bar of a table cell. */
export const LOOSE_SIGN = /[|·*`_~\\]/;
export const looseSignsOf = (text: string): string[] => signsOf(text).filter((c) => !LOOSE_SIGN.test(c));

const LETTER = /[\p{L}\p{N}]/u;
/** Two signs that touch in the text are inside one word. */
export const inWord = (a: string, b: string): boolean => LETTER.test(a) && LETTER.test(b);

/** A text as it is searched. */
export interface Searched {
  signs: readonly string[];
  /** Whether a line, a cell or a block opens at this sign. */
  opens: (at: number) => boolean;
  /** Whether this sign and the one before it are inside one word. */
  joined: (at: number) => boolean;
}

/** Every place that says `want`, whole words only. */
export function placesIn({ signs, joined }: Searched, want: readonly string[]): number[] {
  const found: number[] = [];
  // `indexOf` for the first sign: the chat page searches pages of 300 kB.
  outer: for (let i = signs.indexOf(want[0]!); i >= 0 && i + want.length <= signs.length; i = signs.indexOf(want[0]!, i + 1)) {
    for (let k = 1; k < want.length; k++) if (signs[i + k] !== want[k]) continue outer;
    if (!joined(i) && !joined(i + want.length)) found.push(i);
  }
  return found;
}

/** Whether the place is a whole line or sentence, and not a part of a longer one. */
export function isWhole({ signs, opens }: Searched, at: number, length: number): boolean {
  const ends = (i: number) => opens(i) || /[.!?:»"”)]/.test(signs[i - 1] ?? "");
  return ends(at) && (at + length >= signs.length || ends(at + length));
}
