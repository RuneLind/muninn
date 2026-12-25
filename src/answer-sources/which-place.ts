/** Which one of a page's equal places a claim rests on, and out of how many. */
import { plainText } from "../format/claims.ts";
import type { CutPage, Piece, Run } from "./pieces.ts";
import { inWord, isWhole, looseSignsOf, LOOSE_SIGN, placesIn, signsOf, type Searched, type WhichPlace } from "./same-words.ts";

interface CheckedText extends Searched {
  /** Whether a line or a cell opens at this sign: `opens` has the sentences of a long line too. */
  breaks: ReadonlySet<number>;
  /** Where each run begins. */
  starts: number[];
}

function searched(runs: readonly Run[], exact: boolean): CheckedText {
  const signs: string[] = [];
  const [joins, opens, breaks] = [new Set<number>(), new Set<number>(), new Set<number>()];
  const starts = runs.map((run, i) => {
    const start = signs.length;
    opens.add(start);
    if (run.line !== runs[i - 1]?.line) breaks.add(start);
    for (const text of run.cells?.map((c) => plainText(c)) ?? [run.text]) {
      if (run.cells) {
        opens.add(signs.length);
        breaks.add(signs.length);
      }
      let before = "";
      for (const c of text.normalize("NFC")) {
        if (/\s/.test(c)) before = "";
        else if (exact || !LOOSE_SIGN.test(c)) {
          if (before && inWord(before, c)) joins.add(signs.length);
          signs.push(before = c);
        }
      }
    }
    return start;
  });
  opens.add(signs.length);
  return { signs, opens: (at) => opens.has(at), joined: (at) => joins.has(at), breaks, starts };
}

const TAG = /<[A-Z][^>]*>/g;

/** Counts whole lines and sentences, each in one line or cell, or rows with the same cells. */
export function whichPlace(page: CutPage, piece: Piece, title: string): WhichPlace {
  const own = page.runs[piece.run]!;
  const [first] = page.runs;
  // The reader leaves out a heading that opens the page and only says its title (`readerBodyLines`).
  const isTitle = first?.level === 1 && !page.lines.slice(0, first.line).join("").trim() && page.lines[first.line]!.trim().slice(1).trim().toLowerCase() === title.trim().toLowerCase();
  const runs = isTitle ? page.runs.slice(1) : page.runs;

  const find = (exact: boolean): { nth: number; of: number } => {
    const signs = exact ? signsOf : looseSignsOf;
    if (piece.row) {
      const key = (run: Run) => JSON.stringify(run.cells?.map((c) => signs(plainText(c)).join("")));
      const same = runs.filter((run) => key(run) === key(own));
      return { nth: same.indexOf(own), of: same.length };
    }
    // The loose count is of the words in any form, also in what a tag says: a page that has changed is searched as widely.
    const tags = exact ? [] : page.lines.flatMap((l, line) => (l.match(TAG) ?? []).map((text): Run => ({ text, line: -line - 1 })));
    const text = searched([...runs, ...tags], exact);
    const want = signs(own.text);
    const oneLine = (at: number) => want.every((_, k) => k === 0 || !text.breaks.has(at + k));
    const found = want.length ? placesIn(text, want).filter((at) => !exact || (isWhole(text, at, want.length) && oneLine(at))) : [];
    return { nth: found.indexOf(text.starts[runs.indexOf(own)]!), of: found.length };
  };
  const place = find(true);
  return place.of <= 1 && find(false).of <= 1 ? {} : place;
}
