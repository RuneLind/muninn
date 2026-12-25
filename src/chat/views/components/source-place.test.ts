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
    const chapters = `<div data-nm-moved><p id="m">It is free.</p></div><h2>Small</h2><h3>Fee</h3><p>No.</p><h2>Large</h2><h3>Fee</h3><p><!--nm-home-->No.</p>`;
    expect(["Small", "Large"].map((chapter) => at(chapters, place("Fee", "It is free.", { chapter })))).toEqual(["none", "m"]);
  });
});

/** A page in, the server's place for one of its pieces out, and the mark in the reader's HTML is that very piece. «@» opens the claim's own. */
describe("the server's place and the frame's mark are one and the same", () => {
  const LONG = "This is a rather long opening sentence about the vans that the town lends out to people who ask for one in good time before the day. Prototyped as «A calmer day of alerts».";
  const VAN = "The van stands at the hall on all days but one, and whoever asks for it at the desk gets it with a full tank and a map of the roads.";
  const REPEAT = (n: number, block: string) => Array.from({ length: n }, () => block).join("\n\n");
  const markOn = (md: string) => {
    const body = stripFrontmatter(md);
    const lines = body.split("\n");
    const at = lines.findIndex((l) => l.includes("@"));
    const own = lines[at]!.replace("@", "");
    const page = [...lines.slice(0, at), own, ...lines.slice(at + 1)].join("\n");
    // The same page with one more sign where the piece begins: neither side is asked where that is.
    const told = [...lines.slice(0, at), lines[at]!.replace("@", "\uE000"), ...lines.slice(at + 1)].join("\n");
    const { pieces } = cutPage(page);
    const wanted = lines[at]!.slice(lines[at]!.indexOf("@") + 1);
    const piece = pieces.filter((p) => p.line === at).find((p) => p.text.includes(wanted))!;
    const root = reader(page, "Vans");
    const before = reader(told, "Vans").textContent!.split("\uE000")[0]!.replace(/\s/g, "").length;
    const marks = markPlace(root, placeOf(page, "Vans", piece));
    if (!marks.length) return "nothing is marked";
    const start = root.textContent!.slice(0, textBefore(root, marks[0]!)).replace(/\s/g, "").length;
    const length = letters(marks.map((m) => m.textContent).join("")).length;
    return start <= before && before < start + length ? "its own" : `another one, ${before - start} letters off`;
  };

  test.each([
    ["a cut line that ends with the same words", `## A\n\n${LONG} Plan: [[alerts]].\n\nThen it was built.\n\n@Plan: [[alerts]].\n`],
    ["a hard-wrapped line", "## A\n\nThe van is old. It is\nfree now.\n\n@It is free now.\n"],
    ["two items", "## A\n\n- It is free.\n- Ask first.\n\n@It is free. Ask first.\n"],
    ["two cells", "## A\n\n| Van | Price |\n|---|---|\n| Red | Free |\n\n@Red Free\n"],
    ["a line of code before", "## Use\n\nRun it.\n\n```\nbun run dev\n```\n\nNow:\n\n- @`bun run dev`\n"],
    ["code between two items", "## Use\n\n- `bun run dev`\n\n```\nbun run dev\n```\n\n- @`bun run dev`\n"],
    ["a crossing place before rows that say the same", "## A\n\nRed\nFree\n\n| Van | Price |\n|---|---|\n| Red | Free |\n| Blue | Free |\n| @Red | Free |\n"],
    ["the reader puts a word between the place and its neighbour", "## A\n\nIt is\nfree.\n\nThe red van stands at the hall.\n\n<Fold title=\"More on it\">\n\n@It is free.\n\n</Fold>\n\nThe blue van stands at the school.\n\nIt is free.\n"],
    ["a tab's name on both sides, and an equal place that shares a word with its neighbour", "## A\n\nAsk the desk first.\n\nIt is free.\n\nThe old van is sold.\n\n<Tabs>\n<Tab title=\"North\">\n\nAsk the office first.\n\n</Tab>\n<Tab title=\"South\">\n\n@It is free.\n\n</Tab>\n</Tabs>\n\nThe blue van stands at the school.\n"],
    ["a tab's name after the first neighbour", `## A\n\nGo by rail.\n\nSee:\n\nIt is free.\n\nNo.\n\n${VAN}\n\n<Tabs>\n<Tab title=\"North\">\n\nSee:\n\n@It is free.\n`],
    ["a long name in between", `## A\n\nWho gets it at the desk gets it with a full tank and a map of the roads.\n\nIt is free.\n\nNo.\n\n${VAN}\n\n<Fold title=\"What it costs, for whom and when\">\n\n@It is free.\n\n</Fold>\n`],
    ["a heading that says the same", "## It is free\n\n@It is free\n"],
    ["neighbours that differ by signs that do not count", `## A\n\n${VAN}\n\nsee road map\n\nIt is free.\n\n${VAN}\n\n${VAN}\n\nsee ro_ad_ma_p\n\n@It is free.\n\n${VAN}\n`],
    ["a note of the reader's that quotes the sentence", "## A\n\n<Fold title=\"Price\" summary=\"What it costs, for whom and since when, in five rows\">\n\n@It is free.\n\n<Historic since=\"2027\" note=\"As it was. It is free.\">\n\nThe red van stands at the hall, and the blue one at the school.\n\n</Historic>\n\n</Fold>\n"],
    ["neighbours alike for the whole stored width: the count decides", `## A\n\n${REPEAT(9, "It is free.").replace(/(?:It is free\.\n\n){4}/, (m) => `${m}@`)}\n`],
    ["the same, after an equal place that runs over a line's end", `## A\n\nIt is\nfree.\n\n${REPEAT(40, "It is free.").replace(/(?:It is free\.\n\n){20}/, (m) => `${m}@`)}\n`],
  ])("%s", (_what, md) => {
    expect(markOn(md)).toBe("its own");
  });

  test("what a claim's words were found in, wide on one side, does not lead away from it", () => {
    const page = "## A\n\nIt is\nfree.\n\nThe red van stands at the hall, and it is older than most of the vans that the town lends out.\n\nIt is free.\n\nThe blue van stands at the school, and pensioners may drive it on Sundays, when nobody else asks for it. The green one is sold.\n";
    const cut = cutPage(page);
    const own = cut.pieces.find((p) => p.text === "It is free." && p.line > 5)!;
    const around = wordsAndText(cut, own, ["pensioners"]).around;
    expect(around.after).toContain("pensioners");
    const root = reader(page, "Vans");
    const mark = markPlace(root, { ...placeOf(page, "Vans", own), around })[0]!;
    expect(textBefore(root, mark)).toBe(root.textContent!.indexOf("It is free.", root.textContent!.indexOf("lends out")));
  });
});

describe("the claim's own place is gone", () => {
  const chapter = (name: string, sub: string, text: string) => `## ${name}\n\n### ${sub}\n\n${text}\n\n`;
  const [SMALL, LARGE, OLD] = ["Small", "Large", "Old"].map((n) => chapter(n, "Price", "It is free.")) as [string, string, string];
  /** The chapter of the mark on `now`, for the claim on the sentence of `Large` in `was`. */
  const chapterOf = (was: string, now: string) => {
    const cut = cutPage(was);
    const large = cut.lines.indexOf("## Large");
    const place = placeOf(was, "Vans", cut.pieces.find((p) => p.line > large)!);
    expect(place.chapter).toBe("Large");
    const root = reader(now, "Vans");
    const mark = markPlace(root, place)[0];
    return mark ? [...root.querySelectorAll("h3")].filter((h) => h.compareDocumentPosition(mark) & 4).at(-1)!.textContent : "the page has changed";
  };
  const ALL = SMALL + LARGE + OLD;
  test.each([
    ["nothing changed", ALL, ALL, "Large"],
    ["the first chapter is gone", ALL, LARGE + OLD, "Large"],
    ["its own chapter is gone", ALL, SMALL + OLD, "the page has changed"],
    ["only another chapter is left", ALL, SMALL, "the page has changed"],
    ["its own subheading has a new name", SMALL + LARGE, SMALL + chapter("Large", "Cost", "It is free."), "the page has changed"],
    ["its chapter has a new name", SMALL + LARGE, SMALL + chapter("Big", "Price", "It is free."), "the page has changed"],
    ["no such subheading is left, and one place says the same", SMALL + LARGE, `${chapter("Small", "Cost", "It is free.")}${chapter("Large", "Cost", "No.")}`, "the page has changed"],
    ["its sentence is gone", ALL, SMALL + chapter("Large", "Price", "It costs 5 kr.") + OLD, "the page has changed"],
    ["the chapters changed places", ALL, OLD + LARGE + SMALL, "Large"],
  ])("%s", (_what, was, now, wanted) => {
    expect(chapterOf(was, now)).toBe(wanted);
  });

  test("a chapter one level up, also where the reader draws both levels alike", () => {
    const page = "##### Small\n\n###### Price\n\nIt is free.\n\n##### Large\n\n###### Price\n\nIt is free.\n";
    const { pieces } = cutPage(page);
    expect(pieces.map((p) => placeOf(page, "Vans", p).chapter)).toEqual(["Small", "Large"]);
    const root = reader(page, "Vans");
    expect(pieces.map((p) => textBefore(root, markPlace(root, placeOf(page, "Vans", p))[0]!))).toEqual(
      ["Small", "Large"].map((name) => root.textContent!.indexOf("It is free.", root.textContent!.indexOf(name))),
    );
  });
  test("the title's own part is no chapter's", () => {
    const page = "The van is free.\n\n## Films\n\n### Vans\n\nThe van is free.\n";
    const place = placeOf(`${page}\n## Books\n\n### Vans\n\nNo.\n`, "Vans", cutPage(page).pieces[1]!);
    expect(place.chapter).toBe("Films");
    expect(marked(reader(page, "Vans"), place)?.under).toBe("Vans");
    expect(marked(reader("The van is free.\n\n## Films\n\n### Vans\n\nNo.\n", "Vans"), place) === null).toBe(true);
  });
  test("without a chapter, the one equal place that is left is marked", () => {
    const was = "## Price\n\nIt is free.\n\nAsk first.\n\nIt is free.\n";
    const place = placeOf(was, "Vans", cutPage(was).pieces[2]!);
    expect(marked(reader("## Price\n\nIt is free.\n\nAsk first.\n", "Vans"), place)?.text).toBe("Itisfree.");
  });
  test("without a chapter, of three equal places: one before it is gone, or it is gone itself", () => {
    const [ONE, TWO, THREE] = ["The red van.", "The blue van.", "The old van."].map((van) => `${van}\n\nIt is free.\n\n`) as [string, string, string];
    const was = `## Price\n\n${ONE}${TWO}${THREE}Ask first.\n`;
    const place = placeOf(was, "Vans", cutPage(was).pieces[5]!);
    const nowOn = (parts: string) => {
      const root = reader(`## Price\n\n${parts}Ask first.\n`, "Vans");
      const mark = markPlace(root, place)[0];
      return mark ? [...root.textContent!.slice(0, textBefore(root, mark)).matchAll(/The \w+ van/g)].at(-1)![0] : "the page has changed";
    };
    expect([nowOn(ONE + TWO + THREE), nowOn(TWO + THREE), nowOn(ONE + THREE), nowOn(ONE + TWO)]).toEqual(["The old van", "The old van", "The old van", "the page has changed"]);
  });
  test("a line of code that says the same is not the claim's place", () => {
    const was = "## Use\n\n- `bun run dev`\n\n```\nbun run dev\n```\n";
    const place = placeOf(was, "Vans", cutPage(was).pieces[0]!);
    expect(marked(reader("## Use\n\n```\nbun run dev\n```\n", "Vans"), place) === null).toBe(true);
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
  const [first, fresh, last] = cutPage(page).pieces.map((p) => placeOf(page, "Vans", p)) as [ShownPlace, ShownPlace, ShownPlace];
  // A page can also say its title in a heading: the reader leaves that one out.
  expect([first, { ...first, heading: "Vans" }, last, fresh].map((p) => marked(reader(page, "Vans"), p)?.under)).toEqual(["", "", "Vans", "Vans"]);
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
