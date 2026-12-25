/**
 * Which of the words that call 2 named really are missing, and the text around
 * the sentence that the card shows. One function decides both, so a card never
 * calls a word missing that it shows, and always shows where one was found.
 */
import { plainText } from "../format/claims.ts";
import type { CutPage, Piece } from "./pieces.ts";

/** How far from the sentence a word still counts as said. */
const FAR = 350;
/** What the card shows on each side of the sentence, when nothing further out counts. */
const BESIDE = 110;

/** The three texts join as they are. A line break in them is one on the page. */
export interface TextAround {
  before: string;
  /** The sentence as its reader sees it. A table row: its cells with « · » between. */
  sentence: string;
  after: string;
  /** Whether the page goes on past the cut on that side. */
  moreBefore: boolean;
  moreAfter: boolean;
}

const SIGN = "\\p{L}\\p{N}%§/_-";

/** Without accents, one character for one, so that a place in the result is a
 *  place in the text. «å» is a letter of its own. */
const softened = (text: string): string =>
  text.replace(/[À-ÖØ-öø-ž]/g, (c) => (/[åÅ]/.test(c) ? c : c.normalize("NFD")[0]!));

/** What says that a bare number is no share, before it or after it: «kr 7,5»,
 *  «7,5 uker». Other words may follow a share: «3,5 for rye and 4,5 for wheat». */
const NO_SHARE_BEFORE = "(?:[\\p{Sc}§]|(?<!\\p{L})(?:kr|nok|eur|usd|art|nr)\\.?)\\s?";
const NO_SHARE_AFTER =
  "\\s?(?:[\\p{Sc}‰]|(?:kr|kroner|øre|nok|euro?s?|usd|mill|millioner|million|g|kg|km|m|promille|prosentpoeng|ganger|times|(?:sekund|minutt|time|dag|døgn|uke|måned|år|second|minute|hour|day|week|month|year)(?:er|r|s)?)(?!\\p{L}))";
/** «kr» in «5kr», «% av» in «5% av»: right after a number that no letter opens. */
const AFTER_NUMBER = "(?<=(?<![\\p{L}\\p{N}_])\\d+)";
/** Where a word of the claim is cut: «§5», «5%», «5kr», «three-week». */
const INSIDE_WORD = new RegExp(`(?<=§)(?=\\d)|${AFTER_NUMBER}(?=[%\\p{L}])|(?<=[\\p{L}\\p{N}])-(?=\\p{L})`, "u");

/**
 * Where a text says some words. Capitals, accents, punctuation and spaces do
 * not count, and a word of seven letters or more may have another ending. The
 * space between a number and its sign or unit does not count, nor does a hyphen
 * for a space. «§ 5a» does not say «§ 5».
 *
 * A share may stand without its sign: in a sentence only with decimals and no
 * unit of its own (`bare`: "sentence"), as «5» can be five of anything there. In
 * a table the cell must hold nothing else ("cell"): the column says the unit.
 */
export function placesOf(text: string, words: string, bare: "sentence" | "cell" | "no" = "sentence"): [number, number][] {
  const oneOf = (t: string) => t.replace(/(?<=\p{L})\/(?=\p{L})/gu, " ");
  const soft = oneOf(softened(text));
  const said = oneOf(softened(plainText(words).normalize("NFC")).toLowerCase());
  const parts = said.split(new RegExp(`[^${SIGN}]+`, "u")).flatMap((p) => p.split(INSIDE_WORD)).filter(Boolean);
  if (!parts.some((p) => /[\p{L}\p{N}]/u.test(p))) return [];
  const all = (re: RegExp): [number, number][] => [...soft.matchAll(re)].map((m) => [m.index, m.index + m[0].length]);

  const isNumber = (p: string) => /^\d[\d/-]*$/.test(p);
  let form = "";
  parts.forEach((p, i) => {
    const before = parts[i - 1];
    if (before !== undefined) {
      const touches = (before.endsWith("§") && /^\d/.test(p)) || (isNumber(before) && /^[%\p{L}]/u.test(p));
      form += `(?:[^${SIGN}]${touches ? "*" : "+"}${/^\p{L}/u.test(p) ? "|-" : ""})`;
    }
    form += /^\p{L}{7,}$/u.test(p) ? `${p.replace(/(?:ene|en|et|er|e)$/, "")}\\p{L}{0,3}` : p;
  });
  const first = parts[0]!;
  const opens = `(?<![${SIGN}])${/^\d/.test(first) ? "|(?<=§)" : /^(?:%|\p{L}{2})/u.test(first) ? `|${AFTER_NUMBER}` : ""}`;
  const closes = `(?![${SIGN}])${isNumber(parts.at(-1)!) ? `|(?=(?:%|\\p{L}{2,})(?![${SIGN}]))` : ""}`;
  const found = all(new RegExp(`(?:${opens})${form}(?:${closes})`, "giu"));
  if (found.length || bare === "no") return found;

  const share = /^(\d+(?:[.,]\d+)?)\s*%$/.exec(said.trim())?.[1];
  if (!share || (bare === "sentence" && !/\D/.test(share))) return [];
  const number = share.replace(/[.,]/, "[.,]");
  if (bare === "cell") return all(new RegExp(`^${number}$`, "g"));
  return all(new RegExp(`(?<!\\d|\\d[.,]|${NO_SHARE_BEFORE})${number}(?!\\d|[.,]\\d|${NO_SHARE_AFTER})`, "giu"));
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
 * the piece, its heading or its column names, or close to it on the page, are
 * thrown away; the rest are `missing`.
 */
export function wordsAndText(page: CutPage, piece: Piece, named: readonly string[]): { missing: string[]; around: TextAround } {
  const own = page.runs[piece.run]!;
  // A row is read alone: the rows beside it are about other cases. So the card
  // shows none of them, or it could show a word that is called missing here.
  if (piece.row) {
    const { columns, cells } = piece.row;
    const seen = (t: string) => plainText(t).normalize("NFC");
    const shown = [piece.heading, columns.join(" · "), cells.join(" · "), ...cells.map((c, i) => `${columns[i] ?? ""} ${c}`)].map(seen);
    const said = (w: string) => shown.some((t) => placesOf(t, w, "no").length) || cells.some((c) => placesOf(seen(c), w, "cell").length);
    return {
      missing: named.filter((w) => !said(w)),
      around: { before: "", sentence: own.text, after: "", moreBefore: false, moreAfter: false },
    };
  }

  let text = "";
  let start = 0;
  page.runs.forEach((run, i) => {
    if (i > 0) text += page.runs[i - 1]!.line === run.line ? " " : "\n";
    if (i === piece.run) start = text.length;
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
