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
import { whichPlace } from "../../../answer-sources/which-place.ts";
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
    ...whichPlace(cutPage(stripFrontmatter(markdown)), piece, title),
  };
}
/** The reader prints a `<br>` as its letters. */
const letters = (t: string) => t.replace(/<br>|[\s·|]/g, "");
/** The marked text, and the heading it stands under. */
function marked(root: Element, place: ShownPlace): { text: string; under: string } | null {
  const marks = markPlace(root, place);
  if (!marks.length) return null;
  const above = [...root.querySelectorAll("h1, h2, h3, h4, h5, h6")].filter((h) => h.compareDocumentPosition(marks[0]!) & 4).at(-1);
  return { text: letters(marks.map((m) => m.textContent).join("")), under: above?.textContent ?? "" };
}
/** How much text of the page stands before `node`. */
function textBefore(root: Element, node: Node): number {
  let length = 0;
  const visit = (n: Node): boolean => {
    if (n === node) return true;
    if (n.nodeType === 3) length += (n as Text).data.length;
    return [...n.childNodes].some(visit);
  };
  visit(root);
  return length;
}

test.each(Object.entries(PARCEL_PAGES))("%s: every piece is found under its own heading", (relPath, markdown) => {
  const title = /^title: (.*)$/m.exec(markdown)?.[1] ?? /^# (.*)$/m.exec(markdown)![1]!;
  const root = reader(markdown, title);
  const html = root.innerHTML;
  const { pieces } = cutPage(stripFrontmatter(markdown));
  expect(pieces.length).toBeGreaterThan(1);
  const got = pieces.map((piece) => [piece.line, piece.text, marked(root, placeOf(markdown, title, piece))]);
  expect(got).toEqual(pieces.map((piece) => {
    const place = placeOf(markdown, title, piece);
    // The first line is the title, which the reader prints above the article.
    return [piece.line, piece.text, { text: letters(place.around.sentence), under: piece.headingLine === 0 ? "" : place.heading }];
  }));
  clearPlaceMarks(root);
  expect(root.innerHTML).toBe(html);
  // No two pieces share a place, and none stands before an earlier one.
  const at = pieces.map((piece) => {
    const mark = markPlace(root, placeOf(markdown, title, piece))[0];
    return mark ? textBefore(root, mark) : -1;
  });
  expect(at.filter((x, i) => i > 0 && x <= at[i - 1]!)).toEqual([]);
});

describe("the same words more than once", () => {
  const place = (heading: string, sentence: string, more: Partial<ShownPlace> = {}): ShownPlace =>
    ({ wiki: "library", relPath: "x.md", title: "Vans", heading, missing: [], around: { before: "", sentence, after: "", moreBefore: false, moreAfter: false }, ...more });
  /** Which of the page's elements holds the mark, by its id. */
  const at = (html: string, p: ShownPlace) => {
    const root = new Window().document.createElement("div");
    root.innerHTML = html;
    return markPlace(root as unknown as Element, p)[0]?.closest("[id]")?.id ?? "none";
  };
  const TWICE = `<h2>Small</h2><h3>Fee</h3><p id="a">It is free.</p><h2>Large</h2><h3>Fee</h3><p id="b">It is free.</p><p id="c">It is free.</p>`;

  test("the one the claim rests on is marked, also under a heading that stands twice", () => {
    expect([undefined, 1, 2].map((nth) => at(TWICE, place("Fee", "It is free.", { nth })))).toEqual(["a", "b", "c"]);
  });
  test("fewer than there were: the one that is left is marked, and none of several", () => {
    expect(at(TWICE, place("Fee", "It is free.", { nth: 3 }))).toBe("none");
    expect(at("<h3>Fee</h3><p id=\"a\">It is free.</p>", place("Fee", "It is free.", { nth: 3 }))).toBe("a");
  });
  test("rows are told apart by their cells", () => {
    const row = (id: string, ...cells: string[]) => `<tr id="${id}">${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;
    const table = `<h3>Fee</h3><table>${row("a", "Van 1", "23 kr")}${row("b", "Van 12", "3 kr")}${row("c", "Van 12", "3 kr")}</table>`;
    const p = (nth?: number) => place("Fee", "Van 12 · 3 kr", { nth, row: { columns: ["Van", "Fee"], cells: ["Van 12", "3 kr"] } });
    expect([at(table, p()), at(table, p(1))]).toEqual(["b", "c"]);
  });
  test("a block that the reader moved comes after the ones that stand where they stood", () => {
    const html = `<div data-nm-moved><p id="m">It is free.</p></div><h3>Fee</h3><p id="a">It is free.</p>`;
    expect([at(html, place("Fee", "It is free.")), at(html, place("Fee", "It is free.", { nth: 1 })), at(html, place("Vans", "It is free."))]).toEqual(["a", "m", "m"]);
    const inside = `<h3>Fee</h3><div data-nm-moved><p id="m">It is free.</p></div><p id="a">It is free.</p>`;
    expect([undefined, 1].map((nth) => at(inside, place("Fee", "It is free.", { nth })))).toEqual(["a", "m"]);
  });
});

describe("signs that carry meaning", () => {
  const find = (markdown: string, i: number) => {
    const root = reader(markdown, "Vans");
    return markPlace(root, placeOf(markdown, "Vans", cutPage(markdown).pieces[i]!)).map((m) => m.textContent).join("") || "none";
  };
  test.each([
    ["–", "You wait 13 days.", "You wait 1–3 days."],
    ["—", "Go 5 times.", "Go — 5 times."],
    ["~", "It costs 40 kr.", "It costs ~40 kr."],
    ["*", "It is 23 kr.", "It is 2*3 kr."],
    ["·", "Sizes 12 only.", "Sizes 1·2 only."],
    ["|", "Sizes 12 only.", "Sizes 1|2 only."],
    ["_", "Write ab here.", "Write a_b here."],
    ["`", "Write ab here.", "Write a`b here."],
    ["\\", "Write ab here.", "Write a\\b here."],
  ])("«%s»: two sentences that differ by it alone are two places", (_sign, without, withIt) => {
    for (const page of [`${without}\n\n${withIt}`, `${withIt}\n\n${without}`]) {
      const wanted = page.split("\n\n");
      expect([find(page, 0), find(page, 1)]).toEqual(wanted);
    }
  });
  test("a range that is gone is not found in another number", () => {
    const root = reader("You wait 13 days.", "Vans");
    expect(markPlace(root, placeOf("You wait 1–3 days.", "Vans", cutPage("You wait 1–3 days.").pieces[0]!)).length).toBe(0);
  });

  test("a sign the reader prints in another place than the plain text has it", () => {
    const page = "See [[Prices|the _list_]] now.\n\n| A | B |\n|---|---|\n| x \\| y | z |";
    expect([letters(find(page, 0)), find(page, 1).slice(0, 1)]).toEqual(["Seethe_list_now.", "x"]);
  });

  const LOG = ["<DecisionLog>", "", "- **D7** — The van is blue.", "- **D8**: The van is red.", "- **D9** - The van waits 1–3 days.", "- ~~**D10** – The van is old.~~", "- **D11** – 3 vans.", "- D1–D3 are old.", "", "</DecisionLog>"].join("\n");
  const TIMELINE = "<Timeline>\n\n- 2027-03-01 — The van came.\n- **02.03.2027:** The van went.\n- 03.03 – The van stood.\n\n</Timeline>";
  const RUN = "<RunChecklist id=\"alpha\">\n\n- [ ] **R1** — Start the van.\n  - Command: `go now`\n  - **Stop if:** it burns.\n\n</RunChecklist>";
  const STATUS = "<StatusRows>\n\n- Status: in use\n- Vans on the road: 3 of 4\n- Next: a red one\n\n</StatusRows>";
  test.each([["ids", LOG], ["dates", TIMELINE], ["labels", RUN], ["the names of rows", STATUS]])("the sign the reader leaves out after %s may be missing", (_what, page) => {
    const root = reader(page, "Vans");
    const { pieces } = cutPage(page);
    expect(pieces.length).toBeGreaterThan(2);
    expect(pieces.map((p) => letters(markPlace(root, placeOf(page, "Vans", p)).map((m) => m.textContent).join("")).replace(/[—–:-]/g, "")))
      .toEqual(pieces.map((p) => letters(plainText(p.text.replace(/^- (?:\[ \] )?/, ""))).replace(/[—–:-]/g, "")));
  });
  test("and nowhere else: not inside a word, and not later in the item", () => {
    for (const [there, gone] of [["D12 is blue.", "D1–2 is blue."], ["D7 The van, a blue one.", "D7 The van — a blue one."], ["See **D7** The van.", "D7 — The van."], ["D73 vans.", "D7 – 3 vans."], ["**1**3 days.", "1: 3 days."], ["<DecisionLog>\n\n- **D1** 2 is blue.\n\n</DecisionLog>", "D1–2 is blue."]] as const) {
      expect([there, markPlace(reader(there, "Vans"), placeOf(gone, "Vans", cutPage(gone).pieces[0]!)).length]).toEqual([there, 0]);
    }
  });
});

test("a page whose title is also a later heading: the text above the first heading is the first part of it", () => {
  const page = "The vans are old.\n\n## Vans\n\nThe vans are new.\n\nThe vans are old.\n";
  const under = (heading: string, sentence: string, nth?: number) => {
    const p = placeOf(page, "Vans", cutPage(page).pieces[0]!);
    return marked(reader(page, "Vans"), { ...p, heading, nth, around: { ...p.around, sentence } })?.under;
  };
  expect([under("", "The vans are old."), under("Vans", "The vans are old."), under("Vans", "The vans are old.", 1), under("Vans", "The vans are new.")]).toEqual(["", "", "Vans", "Vans"]);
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
