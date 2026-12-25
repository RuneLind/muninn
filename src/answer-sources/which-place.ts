/** Which one of a page's equal places a claim rests on. */
import { plainText } from "../format/claims.ts";
import type { CutPage, Piece, Run } from "./pieces.ts";
import { headingKey, inWord, isTitle, isWhole, placesIn, signsOf, type Searched, type WhichPlace } from "./same-words.ts";

function searched(text: string): Searched {
  const signs: string[] = [];
  const joins = new Set<number>();
  let before = "";
  for (const c of text.normalize("NFC")) {
    if (/\s/.test(c)) before = "";
    else {
      if (before && inWord(before, c)) joins.add(signs.length);
      signs.push(before = c);
    }
  }
  return { signs, opens: (at) => at === 0 || at === signs.length, joined: (at) => joins.has(at) };
}

const squeezed = (run: Run): string => signsOf(run.text).join("");

/** Which one of the page's equal places `piece` is, and the chapter it stands in. */
export function whichPlace(page: CutPage, piece: Piece, title: string): WhichPlace {
  const heading = plainText(piece.heading);
  const own = headingKey(heading);
  const headings = page.runs.filter((r) => r.level);

  let under = "";
  let nth = 0;
  const words = squeezed(page.runs[piece.run]!);
  const want = [...words];
  const count = (run: Run): number => {
    const text = squeezed(run);
    // A row's text has a sign between its cells.
    if (piece.row) return text === words && run.cells?.length === piece.row.cells.length ? 1 : 0;
    if (!text.includes(words)) return 0;
    return (run.cells?.map((c) => plainText(c)) ?? [run.text])
      .map(searched)
      .reduce((sum, part) => sum + placesIn(part, want).filter((at) => isWhole(part, at, want.length)).length, 0);
  };
  for (const run of page.runs.slice(0, piece.run)) {
    if (run.level) under = headingKey(run.text);
    // What stands above the first heading is the title's own part.
    else if (want.length && (under === own || (!under && isTitle(heading, title)))) nth += count(run);
  }

  let chapter = "";
  if (own && headings.filter((h) => headingKey(h.text) === own).length > 1) {
    const at = headings.findIndex((h) => h.line === piece.headingLine);
    chapter = headings.slice(0, at).findLast((h) => h.level! < headings[at]!.level!)?.text ?? "";
  }
  return { ...(nth ? { nth } : {}), ...(chapter && !isTitle(chapter, title) ? { chapter } : {}) };
}
