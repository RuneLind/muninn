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
import { sha256 } from "../../../utils/date-hash.ts";
import { questionRenderOptionsFor, renderWikiHtml, stripFrontmatter } from "../../../wiki/render.ts";
import { PEEK_CLASS } from "../../../dashboard/views/components/wiki-ref-dom.ts";
import { clearPlaceMarks, markPlace } from "./source-place.ts";

function reader(markdown: string, title: string, slidePicture?: (name: string, address: string) => string | null): Element {
  const win = new Window({ settings: { disableJavaScriptEvaluation: true } });
  const root = win.document.createElement("div");
  root.innerHTML = renderWikiHtml(markdown, () => undefined, { stripTitle: title, views: true, readerShapes: true, question: questionRenderOptionsFor(markdown, null, false), slidePicture });
  return root as unknown as Element;
}
function placeOf(markdown: string, title: string, piece: Piece): ShownPlace {
  const plain = (cells: string[]) => cells.map((c) => plainText(c));
  return {
    wiki: "library", relPath: "x.md", title, heading: plainText(piece.heading), missing: [],
    around: wordsAndText(cutPage(stripFrontmatter(markdown)), piece, []).around,
    ...(piece.row ? { row: { columns: plain(piece.row.columns), cells: plain(piece.row.cells) } } : {}),
    ...whichPlace(cutPage(stripFrontmatter(markdown)), piece, title), hash: sha256(markdown),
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

function textNodes(node: Node): number {
  return node.nodeType === 3 ? 1 : [...node.childNodes].reduce((sum, n) => sum + textNodes(n), 0);
}

test.each(Object.entries(PARCEL_PAGES))("%s: every piece is found under its own heading", (relPath, markdown) => {
  const title = /^title: (.*)$/m.exec(markdown)?.[1] ?? /^# (.*)$/m.exec(markdown)![1]!;
  const root = reader(markdown, title);
  root.setAttribute("data-page-hash", sha256(markdown));
  const html = root.innerHTML;
  const texts = textNodes(root);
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
  // A word that stays cut in two would count as two words the next time.
  expect(textNodes(root)).toBe(texts);
  // No two pieces share a place, and none stands before an earlier one.
  const at = pieces.map((piece) => {
    const mark = markPlace(root, placeOf(markdown, title, piece))[0];
    return mark ? textBefore(root, mark) : -1;
  });
  expect(at.filter((x, i) => i > 0 && x <= at[i - 1]!)).toEqual([]);
});

test("a sentence with a slide in it is found, drawn or not", () => {
  const page = "# Quay\n\n## Winches\n\nThe ropes are dry.\n\nThe winch ![Slide at dusk](/api/frames/vimeo/77/5.jpg) turns at night.\n";
  const { pieces } = cutPage(page);
  const piece = pieces.find((p) => p.text.includes("turns"))!;
  for (const slide of [(alt: string) => `<img alt="${alt}">`, () => ""]) {
    const root = reader(page, "Quay", slide);
    root.setAttribute("data-page-hash", sha256(page));
    expect(marked(root, placeOf(page, "Quay", piece))).toEqual({ text: letters("The winch !Slide at dusk turns at night."), under: "Winches" });
  }
});

/** A page in, the server's place for one of its pieces out, and the mark in the reader's HTML is that very piece. */
const LONG = "This is a rather long opening sentence about the vans that the town lends out to people who ask for one in good time before the day. Prototyped as «A calmer day of alerts».";
const VAN = "The van stands at the hall on all days but one, and whoever asks for it at the desk gets it with a full tank and a map of the roads.";
/** Where the mark for the piece that «@» opens in `was` lands on `now`, where «@» opens it too, or is left out when the piece is gone. */
function markOn(was: string, now = was, root = reader(now.replace("@", ""), "Vans")): string {
  const [page, page2] = [was.replace("@", ""), now.replace("@", "")];
  const lines = was.split("\n");
  const line = lines.findIndex((l) => l.includes("@"));
  const wanted = lines[line]!.slice(lines[line]!.indexOf("@") + 1);
  const piece = cutPage(page).pieces.filter((p) => p.line === line).find((p) => p.text.includes(wanted))!;
  if (page === page2) root.setAttribute("data-page-hash", sha256(page));
  const marks = markPlace(root, placeOf(page, "Vans", piece));
  if (!marks.length) return "none";
  if (new Set(marks.map((m) => m.closest("tr"))).size > 1) return "over two rows";
  if (!now.includes("@")) return "another";
  // The same page with one more sign where the piece begins: neither side is asked where that is.
  const before = reader(now.replace("@", "\uE000"), "Vans").textContent!.split("\uE000").slice(0, -1).join("").replace(/\s/g, "").length;
  const start = root.textContent!.slice(0, textBefore(root, marks[0]!)).replace(/\s/g, "").length;
  const length = letters(marks.map((m) => m.textContent).join("")).length;
  return start <= before && before < start + length ? "its own" : "another";
}
/** Every `S` of the page asked in turn. */
const marksOf = (page: string, S = "It is free.") => page.split(S).slice(1).map((_, i) => {
  let k = 0;
  return markOn(page.replaceAll(S, () => (k++ === i ? `@${S}` : S)));
});
const fold = (title: string, body = "It is free.") => `<Fold title="${title}">\n\n${body}\n\n</Fold>\n\n`;
const TABLE = "| Van | Price |\n|---|---|\n";

describe("the page is as it was: the server's place and the frame's mark are one and the same", () => {
  test.each([
    ["running text", "## A\n\nIt is free.\n\nAsk first.\n\nIt is free.\n\n## B\n\nIt is free.\n"],
    ["list items", "- It is free.\n- Ask first.\n- It is free.\n\n1. It is free.\n   - It is free.\n"],
    ["folds with titles of different length", `## Price\n\n${["The red van, for long trips", "The blue van", "The old van, until it is sold"].map((t) => fold(t, `It is free.\n\n${VAN}`)).join("")}`],
    ["a sentence with a fold after it, and one without", `${VAN}\n\nIt is free.\n\n${fold("What it costs for whom", VAN)}${VAN}\n\nIt is free.\n\n${VAN}\n`],
    ["tabs", "<Tab label=\"North\">\n\nIt is free.\n\n</Tab>\n<Tab label=\"South, all days but one\">\n\nIt is free.\n\n</Tab>\n"],
    ["a callout, a quote and the title's own part", "It is free.\n\n> [!note] Price\n> It is free.\n\n> It is free.\n\n<Callout type=\"note\">\n\nIt is free.\n\n</Callout>\n"],
    ["a longer sentence and code beside it", "For us, it is free. It is free. Ask.\n\n```\nIt is  free.\n```\n\nIt is free.\n"],
    ["a sentence of a long line", `It is free.\n\n${LONG} It is free.\n\nIt is free.\n`],
    ["chapters of one name", "## Vans 2026\n\n### Price\n\nIt is free.\n\n## Vans 2026\n\n### Price\n\nIt is free.\n"],
    ["chapters of the two lowest levels", "##### Small\n\n###### Price\n\nIt is free.\n\n##### Large\n\n###### Price\n\nIt is free.\n"],
    ["a block that the reader draws further up", "<Tldr>\n\nIt is free.\n\n</Tldr>\n\n## Price\n\nIt is free.\n\n<NextMoves>\n\n<Lane kind=\"you\">\n\n1. It is free.\n2. Ask first.\n\n</Lane>\n\n</NextMoves>\n\nIt is free.\n"],
    ["tasks", "- [ ] It is free.\n- [x] It is free.\n\nIt is free.\n"],
    ["a list of decisions, and one of dates", "<DecisionLog>\n\n- **D1** — It is free.\n- **D2** — Ask.\n\n</DecisionLog>\n\nIt is free.\n\nIt is free.\n"],
    ["a block that is moved from before a block of code", "<Tldr>\n\nAsk.\n\n</Tldr>\n\nIt is free.\n\n<NextMoves>\n\n<Lane kind=\"you\">\n\n- It is free.\n\n</Lane>\n\n</NextMoves>\n\n```\nx\n```\n\nIt is free.\n"],
    ["an item whose id has a box of its own, and a line that only says the same", "<DecisionLog>\n\n- **D1**: It is free.\n\n</DecisionLog>\n\nD1: It is free.\n"],
    ["forty in a row", "It is free.\n\n".repeat(40)],
  ])("%s: each of the equal ones", (_what, page) => {
    const got = marksOf(page);
    expect(got.length).toBeGreaterThan(1);
    expect(got).toEqual(got.map(() => "its own"));
  });

  test.each([
    ["its cells differ from the next one's", ["Red | Free", "Blue | Free", "Red | Free"], "", ""],
    ["all cells of a row are equal", ["Free | Free", "Free | Free", "Free | Free"], "", ""],
    ["all cells are equal, with another row between", ["Free | Free", "Free | Paid", "Free | Free"], "", ""],
    ["in another table too", ["Red | Free", "Red | Free"], `\n${TABLE}| Red | Free |\n`, ""],
    ["the same words over two lines before it", ["Red | Free", "Red | Free"], "", "Red\nFree\n\n"],
  ])("rows: %s", (_what: string, rows: string[], after: string, before: string) => {
    const page = (own: number) => `${before}${TABLE}${rows.map((r, i) => `| ${i === own ? "@" : ""}${r} |\n`).join("")}${after}`;
    expect(rows.map((_, i) => markOn(page(i)))).toEqual(rows.map(() => "its own"));
  });
  test("a row is marked from its first letter to its last", () => {
    const page = `${TABLE}| Free | Free |\n| Free | Free |\n`;
    const root = reader(page, "Vans");
    root.setAttribute("data-page-hash", sha256(page));
    const marks = markPlace(root, placeOf(page, "Vans", cutPage(page).pieces[1]!));
    expect([marks.map((m) => m.textContent), new Set(marks.map((m) => m.closest("tr"))).size, marks[0]!.closest("tr") === root.querySelectorAll("tr")[2]]).toEqual([["Free", "Free"], 1, true]);
  });

  test.each([
    ["a cut line that ends with the same words", `## A\n\n${LONG} Plan: [[alerts]].\n\nThen it was built.\n\n@Plan: [[alerts]].\n`],
    ["a hard-wrapped line", "## A\n\nThe van is old. It is\nfree now.\n\n@It is free now.\n"],
    ["two items", "## A\n\n- It is free.\n- Ask first.\n\n@It is free. Ask first.\n"],
    ["cells that hold the same", `${TABLE}| Red | It is free. |\n| It is free. | 0 |\n\n@It is free.\n`],
    ["a part of a longer line", "Not a van, he said\n\n@a van\n"],
    ["the title's own part, and a later heading of that name", "@The vans are old.\n\n## Vans\n\nThe vans are new.\n\nThe vans are old.\n"],
    ["two cells", "## A\n\n| Van | Price |\n|---|---|\n| Red | Free |\n\n@Red Free\n"],
    ["a line of code before", "## Use\n\nRun it.\n\n```\nbun run dev\n```\n\nNow:\n\n- @`bun run dev`\n"],
    ["code between two items", "## Use\n\n- `bun run dev`\n\n```\nbun run dev\n```\n\n- @`bun run dev`\n"],
    ["a heading that says the same", "## It is free\n\n@It is free\n"],
    ["a note of the reader's that quotes the sentence", "## A\n\n<Historic since=\"2027\" note=\"As it was. It is free.\">\n\n@It is free.\n\n</Historic>\n"],
    ["an equal place that runs over a line's end", `## A\n\nIt is\nfree.\n\n${"It is free.\n\n".repeat(8)}@It is free.\n\nIt is free.\n`],
  ])("a place that only looks equal: %s", (_what, page) => {
    expect(markOn(page)).toBe("its own");
  });

  test("the title that opens a page is no place, and a later heading of that name is", () => {
    expect([markOn("# vans\n\n@Vans\n\n## Vans\n\nVans\n"), markOn("# vans\n\nVans\n\n## Vans\n\n@Vans\n")]).toEqual(["its own", "its own"]);
    // The reader leaves it out in whatever letters it stands, and keeps a heading of a lower level.
    expect([markOn("# vans\n\n@vans\n"), markOn("## Vans\n\n@Vans\n")]).toEqual(["its own", "its own"]);
  });
  test("a line break that the page writes as a tag, in each of its forms, and one in code, which is its letters", () => {
    const pages = ["<br>", "<br/>", "<br />", "<BR>"].map((br) => `Ask.\n\n@Bring the key${br}before noon.\n`);
    expect([...pages, "Ask.\n\n@Write `<br>` between two lines.\n"].map((page) => markOn(page))).toEqual(Array(5).fill("its own"));
  });
  test("a line that the reader draws with a sign of its own in front", () => {
    expect([markOn("> - @Ask first.\n"), markOn("> [!warning]- @Ask first.\n> It is free.\n"), markOn("<Diff>\n\n+ @Ask first.\n\n</Diff>\n")]).toEqual(["its own", "its own", "its own"]);
  });
  test("words that the reader glues to a number of its own", () => {
    expect(markOn('<Meter value="1" max="3">@Desks booked</Meter>\n')).toBe("its own");
  });

  test("what the reader prints from a tag is no place", () => {
    const page = (own: number) => ["It is free.", "It is free.", "It is free."].map((t, i) => (i === own ? `@${t}` : t))
      .map((t, i) => [fold("It is free.", t), `<Tab label="It is free.">\n\n${t}\n\n</Tab>\n\n`, `<Figure caption="It is free.">\n\n${t}\n\n</Figure>\n`][i]).join("");
    expect([0, 1, 2].map((own) => markOn(page(own)))).toEqual(["its own", "its own", "its own"]);
  });
  test("what the reader draws in another order than the page: no mark, and its own when it says which order that was", () => {
    const lanes = "<NextMoves>\n\n<Lane kind=\"blocked\">\n\n- It is free.\n\n</Lane>\n\n<Lane kind=\"you\">\n\n- It is free.\n\n</Lane>\n\n</NextMoves>\n";
    expect(marksOf(lanes)).toEqual(["none", "none"]);
    // Alone there it is certain which it is.
    expect(marksOf(lanes.replace("free.\n\n</Lane>\n\n</NextMoves>", "red.\n\n</Lane>\n\n</NextMoves>"))).toEqual(["its own"]);
    // A question's card is drawn in the lane that waits for its answer, or among those that are settled.
    const card = "<Question id=\"O1\">\n\nIt is free.\n\n</Question>\n";
    const waits = "<NextMoves>\n\n<Lane kind=\"waiting\">\n\n- Answer O1.\n\n</Lane>\n\n</NextMoves>\n\nIt is free.\n\n";
    expect(marksOf(waits + card)).toEqual(["none", "none"]);
    expect(marksOf(`${waits}${card}\n<DecisionLog>\n\n- **D1**: Red it is.\n- **O1**: Which? Closed 2027-02-04 (D1).\n\n</DecisionLog>\n`)).toEqual(["none", "none"]);
    const page = "<DecisionLog>\n\n- D1: It is free.\n- D1: It is free.\n\n</DecisionLog>\n";
    const root = reader(page, "Vans");
    const items = [...root.querySelectorAll("li")];
    items.forEach((li, i) => li.setAttribute("data-dl-order", String(i)));
    items[0]!.parentElement!.prepend(items[1]!);
    root.setAttribute("data-page-hash", sha256(page));
    expect(cutPage(page).pieces.map((p) => markPlace(root, placeOf(page, "Vans", p))[0]!.closest("li")!.getAttribute("data-dl-order"))).toEqual(["0", "1"]);
  });
  test("a card that the reader has opened over the page is no part of it", () => {
    const page = "@It is free.\n\nAsk first.\n\nIt is free.\n";
    const root = reader(page.replace("@", ""), "Vans");
    root.insertAdjacentHTML("beforeend", `<div class="${PEEK_CLASS}"><p>It is free.</p></div>`);
    expect(markOn(page, page, root)).toBe("its own");
  });
  test("a list in a quote: the reader leaves out a dash that the sentence has", () => {
    expect(markOn("> - @**Red vans:** it is free.\n> - Ask first.\n")).toBe("its own");
  });
  test("a line that the reader prints as two, and another that begins with its words", () => {
    expect(markOn("<RunChecklist id=\"vans\">\n\n- [ ] **R1** — Start the van.\n  - @**Stop if:** it burns\n\n</RunChecklist>\n\nStop if: it burns more.\n")).toBe("its own");
  });
  test("a frame that shows one more, one fewer or none: no mark", () => {
    const page = "@It is free.\n\nAsk first.\n\nIt is free.\n";
    const seen = (shown: string) => markOn(page, page, reader(shown, "Vans"));
    expect([seen("It is free.\n\nIt is free.\n\nIt is free.\n"), seen("Ask first.\n\nIt is free.\n"), seen("Ask first.\n")]).toEqual(["none", "none", "none"]);
  });
  test("one claim after the other on one page", () => {
    const page = "It is free.\n\nAsk first.\n\nIt is free.\n";
    const root = reader(page, "Vans");
    const own = [page.replace("It", "@It"), page.replace("\n\nIt", "\n\n@It")];
    expect([0, 1, 0, 0, 1].map((i) => [markOn(own[i]!, own[i]!, root), root.querySelectorAll("mark").length])).toEqual(Array(5).fill(["its own", 1]));
  });
});

describe("the page has changed", () => {
  const S = "@It is free.";
  const chapter = (name: string, sub: string, ...text: string[]) => `## ${name}\n\n### ${sub}\n\n${text.map((t) => `${t}\n\n`).join("")}`;
  const ONE = chapter("Small", "Price", "The red van.", S, "Ask first.") + chapter("Large", "Price", "It costs 40 kr.");
  test.each([
    ["something far away", ONE, ONE.replace("40 kr", "50 kr"), "its own"],
    ["its neighbour is gone", ONE, ONE.replace("The red van.\n\n", ""), "its own"],
    ["its neighbour is rewritten", ONE, ONE.replace("Ask first.", "Ask last."), "its own"],
    ["its heading has a new name", ONE, ONE.replace("### Price", "### Cost"), "its own"],
    ["its chapter has a new name", ONE, ONE.replace("Small", "Tiny"), "its own"],
    ["the chapters changed places", ONE, chapter("Large", "Price", "It costs 40 kr.") + chapter("Small", "Price", "The red van.", S), "its own"],
    ["it moved to another chapter", ONE, chapter("Small", "Price", "The red van.") + chapter("Large", "Price", S), "its own"],
    ["it is gone", ONE, ONE.replace(S, ""), "none"],
    ["it is rewritten", ONE, ONE.replace(S, "It costs 5 kr."), "none"],
    ["it goes on now", ONE.replace(S, "@It is free"), ONE.replace(S, "It is free for members"), "none"],
    ["an equal one before it", ONE, `It is free.\n\n${ONE}`, "none"],
    ["an equal one after it", ONE, `${ONE}It is free.\n`, "none"],
    ["the words inside a longer sentence too", ONE.replace(S, "@it is free."), `${ONE.replace(S, "@it is free.")}For us, it is free.\n`, "none"],
    ["the words at the start of a longer word too", ONE.replace(S, "@It is free"), `${ONE.replace(S, "@It is free")}It is freezing.\n`, "its own"],
    ["the words with a sign more too", ONE, `${ONE}It ~is free.\n`, "none"],
    ["it is a task", ONE.replace(S, "- [ ] @It is free."), ONE.replace(S, "- [ ] @It is free.").replace("40 kr", "50 kr"), "its own"],
    ["it is a task that is done now", ONE.replace(S, "- [ ] @It is free."), ONE.replace(S, "- [x] @It is free."), "none"],
    ["the words over a line's end too", ONE, `${ONE}It is\nfree.\n`, "none"],
  ])("the words stood in one place, %s", (_what, was, now, wanted) => {
    expect(markOn(was, now)).toBe(wanted);
  });

  const TWO = chapter("Small", "Price", "The red van.", "It is free.") + chapter("Large", "Price", "The blue van.", S);
  test.each([
    ["only something far away", TWO, TWO.replace("The red", "The old")],
    ["its neighbour is gone", TWO, TWO.replace("The blue van.\n\n", "")],
    ["it is rewritten", TWO, TWO.replace(S, "It costs 40 kr.")],
    ["the other one is gone", TWO, TWO.replace("It is free.", "")],
    ["it is gone, and there is an equal one more elsewhere", TWO, `It is free.\n\n${TWO.replace(S, "")}`],
    ["the last of three in its chapter is rewritten", TWO.replace("The blue van.", "It is free."), TWO.replace("The blue van.", "It is free.").replace(S, "It costs 40 kr.")],
    ["one of two chapters with one name is renamed", TWO.replace("Large", "Small"), TWO],
    ["a line that goes over the line's end is left", `It is\nfree.\n\n${S}\n`, "It is\nfree.\n"],
    ["a callout's title is left", `<Callout title="It is free.">\n\nAsk.\n\n</Callout>\n\n${S}\n`, "<Callout title=\"It is free.\">\n\nAsk.\n\n</Callout>\n"],
    ["the words in a longer sentence are left, now a line", "For us, it is free.\n\n@it is free.\n", "For us:\n\nit is free.\n"],
  ])("the words stood in several places, %s: no mark", (_what, was, now) => {
    expect(markOn(was, now)).toBe("none");
  });

  test.each([
    ["the same row is left in another table", `${TABLE}| Red | Free |\n\n${TABLE}| @Red | Free |\n`, `${TABLE}| Red | Free |\n`, "none"],
    ["its own table got another row", `${TABLE}| @Red | Free |\n`, `${TABLE}| Blue | Free |\n| @Red | Free |\n`, "its own"],
    ["a row of its first cell alone is left", `| Van |\n|---|\n| Red |\n\n${TABLE}| @Red | Free |\n`, "| Van |\n|---|\n| Red |\n", "none"],
    ["a cell of it is rewritten", `${TABLE}| @Red | Free |\n| Blue | Red |\n`, `${TABLE}| Red | Paid |\n| Free | Red |\n| Free | Red |\n`, "none"],
  ])("a row, %s", (_what, was, now, wanted) => {
    expect(markOn(was, now)).toBe(wanted);
  });

  test("a frame or a check that does not know the page's fingerprint: only words that stand once", () => {
    const seen = (page: string, hash?: string) => {
      const root = reader(page, "Vans");
      if (hash) root.setAttribute("data-page-hash", hash);
      return markPlace(root, { ...placeOf(page, "Vans", cutPage(page).pieces[0]!), hash }).length;
    };
    const [once, twice] = ["It is free.\n", "It is free.\n\nAsk.\n\nIt is free.\n"];
    expect([seen(once), seen(once, "x"), seen(twice), seen(twice, "x")]).toEqual([1, 1, 0, 1]);
  });
});

describe("signs that carry meaning", () => {
  const find = (markdown: string, i: number) => {
    const root = reader(markdown, "Vans");
    root.setAttribute("data-page-hash", sha256(markdown));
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

describe("a page in other HTML", () => {
  const place = (heading: string, sentence: string): ShownPlace =>
    ({ wiki: "library", relPath: "x.md", title: "Vans", heading, missing: [], around: { before: "", sentence, after: "", moreBefore: false, moreAfter: false } });
  const find = (html: string, p: ShownPlace) => {
    const root = new Window().document.createElement("div");
    root.innerHTML = html;
    return marked(root as unknown as Element, p);
  };

  test("never the middle of a word, also on a page that has changed", () => {
    expect(find("<h2>Blue</h2><p>Five vans.</p><p>ive vans.</p>", place("Blue", "ive vans."))?.text).toBe("ivevans.");
  });
  test("over bold and a link, and with other accents and spaces", () => {
    expect(find("<h2>Blue</h2><p>Bring <b>your\u00a0own</b> <a>cafe\u0301 list</a> now.</p>", place("Blue", "Bring your own café list now."))?.text).toBe("Bringyourown\u00a0cafe\u0301listnow.".replace(/\s/g, ""));
  });
});
