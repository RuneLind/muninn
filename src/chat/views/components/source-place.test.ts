/**
 * The chat page's search for a sentence in the reader's page. The oracle: every
 * piece the source check can point at (`cutPage`) is found in the HTML the wiki
 * reader makes of the same page, under its own heading.
 */
import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { ShownPlace } from "../../../answer-sources/shown.ts";
import { wordsAndText } from "../../../answer-sources/nearby.ts";
import { cutPage, type Piece } from "../../../answer-sources/pieces.ts";
import { plainText } from "../../../format/claims.ts";
import { PARCEL_PAGES } from "../../../test/parcel-wiki.ts";
import { renderWikiHtml, stripFrontmatter } from "../../../wiki/render.ts";
import { clearPlaceMarks, markPlace } from "./source-place.ts";

function reader(markdown: string, title: string): Element {
  const win = new Window({ settings: { disableJavaScriptEvaluation: true } });
  const root = win.document.createElement("div");
  root.innerHTML = renderWikiHtml(markdown, () => undefined, { stripTitle: title, views: true, readerShapes: true });
  return root as unknown as Element;
}
function placeOf(markdown: string, title: string, piece: Piece): ShownPlace {
  const plain = (cells: string[]) => cells.map((c) => plainText(c));
  return {
    wiki: "library", relPath: "x.md", title, heading: plainText(piece.heading), missing: [],
    around: wordsAndText(cutPage(stripFrontmatter(markdown)), piece, []).around,
    ...(piece.row ? { row: { columns: plain(piece.row.columns), cells: plain(piece.row.cells) } } : {}),
  };
}
const letters = (t: string) => t.replace(/[\s·|]/g, "");
/** The marked text, and the heading it stands under. */
function marked(root: Element, place: ShownPlace): { text: string; under: string } | null {
  const marks = markPlace(root, place);
  if (!marks.length) return null;
  const above = [...root.querySelectorAll("h1, h2, h3")].filter((h) => h.compareDocumentPosition(marks[0]!) & 4).at(-1);
  return { text: letters(marks.map((m) => m.textContent).join("")), under: above?.textContent ?? "" };
}

test.each(Object.entries(PARCEL_PAGES))("%s: every piece is found under its own heading", (relPath, markdown) => {
  const title = /^title: (.*)$/m.exec(markdown)?.[1] ?? /^# (.*)$/m.exec(markdown)![1]!;
  const root = reader(markdown, title);
  const html = root.innerHTML;
  const { pieces } = cutPage(stripFrontmatter(markdown));
  expect(pieces.length).toBeGreaterThan(1);
  for (const piece of pieces) {
    const place = placeOf(markdown, title, piece);
    expect([relPath, piece.text, marked(root, place)]).toEqual([relPath, piece.text, { text: letters(place.around.sentence), under: place.heading === title ? "" : place.heading }]);
  }
  clearPlaceMarks(root);
  expect(root.innerHTML).toBe(html);
});

describe("a page that is not as it was", () => {
  const place = (heading: string, sentence: string): ShownPlace =>
    ({ wiki: "library", relPath: "x.md", title: "Vans", heading, missing: [], around: { before: "", sentence, after: "", moreBefore: false, moreAfter: false } });
  const find = (html: string, p: ShownPlace) => {
    const root = new Window().document.createElement("div");
    root.innerHTML = html;
    return marked(root as unknown as Element, p);
  };

  test("the sentence stands under another heading only: not marked", () => {
    expect(find("<h2>Blue</h2><p>Old.</p><h2>Green</h2><p>It drives on Fridays.</p>", place("Blue", "It drives on Fridays."))).toBeNull();
  });
  test("the heading has a new name: marked when the words stand in one place, and not when in two", () => {
    expect(find("<h2>Navy</h2><p>It drives on Fridays.</p>", place("Blue", "It drives on Fridays."))?.under).toBe("Navy");
    expect(find("<h2>Navy</h2><p>It drives.</p><h2>Red</h2><p>It drives.</p>", place("Blue", "It drives."))).toBeNull();
  });
  test("never the middle of a word, and a whole line before a part of a longer one", () => {
    expect(find("<h2>Blue</h2><p>Five vans.</p><p>ive vans.</p>", place("Blue", "ive vans."))?.text).toBe("ivevans.");
    const root = new Window().document.createElement("div");
    root.innerHTML = "<h2>Blue</h2><p>Not a van, he said</p><p>a van</p>";
    expect(markPlace(root as unknown as Element, place("Blue", "a van"))[0]!.parentElement!.textContent).toBe("a van");
  });
  test("over bold and a link, and with other accents and spaces", () => {
    expect(find("<h2>Blue</h2><p>Bring <b>your\u00a0own</b> <a>cafe\u0301 list</a> now.</p>", place("Blue", "Bring your own café list now."))?.text).toBe("Bringyourown\u00a0cafe\u0301listnow.".replace(/\s/g, ""));
  });
});
