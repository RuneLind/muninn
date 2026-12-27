/**
 * Which of the words that call 2 named really are missing, and the text around
 * the sentence that the card shows. One function decides both, so a card never
 * calls a word missing that it shows, and always shows where one was found.
 */
import { plainText } from "../format/claims.ts";
import type { CutPage, Piece } from "./pieces.ts";
import { placesOf } from "./words.ts";

/** How far from the sentence, under the same heading, a word still counts as said. */
const FAR = 350;
/** What the card shows on each side of the sentence, when nothing further out counts. */
const BESIDE = 110;

/** The three texts join as they are. A line break in them is one on the page. */
export interface TextAround {
  before: string;
  /** The sentence as its reader sees it. A table row: its cells with « · » between. */
  sentence: string;
  after: string;
  /** Whether the text under the same heading goes on past the cut on that side.
   *  Always false for a table row, also when the page goes on. */
  moreBefore: boolean;
  moreAfter: boolean;
}

const says = (text: string, words: string) => placesOf(text, words).length > 0;

/** `at` moved towards the sentence until no word is cut in two. */
const wordStart = (text: string, at: number, stop: number): number => {
  if (at <= 0) return 0;
  while (at < stop && !/\s/.test(text[at - 1]!)) at++;
  return at;
};
const wordEnd = (text: string, at: number, stop: number): number => {
  if (at >= text.length) return text.length;
  while (at > stop && !/\s/.test(text[at]!)) at--;
  return at;
};

/**
 * `named` are the words that call 2 says the piece lacks. Those that stand in
 * the piece, its heading or its column names, or close to it under that heading,
 * are thrown away; the rest are `missing`.
 */
export function wordsAndText(page: CutPage, piece: Piece, named: readonly string[]): { missing: string[]; around: TextAround } {
  const own = page.runs[piece.run]!;
  // A row is read alone: the rows beside it are about other cases. So the card
  // shows none of them, or it could show a word that is called missing here.
  if (piece.row) {
    const { columns, cells } = piece.row;
    const seen = (t: string) => plainText(t).normalize("NFC");
    const shown = [piece.heading, columns.join(" · "), cells.join(" · "), ...cells.map((c, i) => `${columns[i] ?? ""} · ${c}`)].map(seen);
    return {
      missing: named.filter((w) => !shown.some((t) => says(t, w))),
      around: { before: "", sentence: own.text, after: "", moreBefore: false, moreAfter: false },
    };
  }

  // Only what stands under the piece's own heading: the next one opens another subject.
  const first = page.runs.findLastIndex((run, i) => i < piece.run && run.level !== undefined) + 1;
  const next = page.runs.findIndex((run, i) => i > piece.run && run.level !== undefined);
  const section = page.runs.slice(first, next < 0 ? undefined : next);
  let text = "";
  let start = 0;
  section.forEach((run, i) => {
    if (i > 0) text += section[i - 1]!.line === run.line ? " " : "\n";
    if (first + i === piece.run) start = text.length;
    text += run.text;
  });
  const end = start + own.text.length;
  const farFrom = wordStart(text, start - FAR, start);
  const farTo = wordEnd(text, end + FAR, end);
  let from = wordStart(text, start - BESIDE, start);
  let to = wordEnd(text, end + BESIDE, end);

  const close = text.slice(farFrom, farTo);
  const heading = plainText(piece.heading).normalize("NFC");
  const outside = ([a, z]: [number, number]) => Math.max(0, start - a, z - end);
  const missing = named.filter((words) => {
    if (says(heading, words)) return false;
    const places = placesOf(close, words).map(([a, z]): [number, number] => [a + farFrom, z + farFrom]);
    const nearest = places.sort((x, y) => outside(x) - outside(y))[0];
    if (!nearest) return true;
    // Out to the space before and after, so that a «(» or a «.» comes along.
    let [a, z] = nearest;
    while (a > farFrom && !/\s/.test(text[a - 1]!)) a--;
    while (z < farTo && !/\s/.test(text[z]!)) z++;
    from = Math.min(from, a);
    to = Math.max(to, z);
    return false;
  });
  return {
    missing,
    around: {
      before: text.slice(from, start).trimStart(),
      sentence: own.text,
      after: text.slice(end, to).trimEnd(),
      moreBefore: text.slice(0, from).trim() !== "",
      moreAfter: text.slice(to).trim() !== "",
    },
  };
}
