/**
 * When two texts say the same words, for the check and for the chat page. They
 * do not search the same text: the check reads the page line by line and
 * without code, the chat page the reader's HTML. So the count of equal places
 * is not enough to find a claim's own in the HTML: `source-place.ts` first
 * looks at the text around each, and counts only where that is alike.
 * No imports, so the browser can read it.
 */

/** Which of a page's equal places a claim rests on. */
export interface WhichPlace {
  /** How many places before it say the same under a heading with the same text. Left out when none does. */
  nth?: number;
  /** The heading of the next level up, when the place's own stands more than once. */
  chapter?: string;
}

/** The signs of a text that are compared: all but spaces. */
export const signsOf = (text: string): string[] => [...text.normalize("NFC").replace(/\s/g, "")];

/** Signs that the reader's HTML has in a few other places than the plain text, as the bar of a table cell. */
export const LOOSE_SIGN = /[|·*`_~\\]/;
export const looseSignsOf = (text: string): string[] => signsOf(text).filter((c) => !LOOSE_SIGN.test(c));

/** What a heading is compared by. */
export const headingKey = (text: string): string => looseSignsOf(text).join("");
/** The reader leaves out a first heading that only differs from the title in its capitals. */
export const isTitle = (heading: string, title: string): boolean => !!heading && headingKey(heading).toLowerCase() === headingKey(title).toLowerCase();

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
