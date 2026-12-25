import { describe, expect, test } from "bun:test";
import { checkPageText, LINT_CHECKS, PAGE_TEXT_LINT_CHECKS } from "./lint.ts";
import { checkVisits } from "./lint-visit.ts";
import { renderWikiHtml } from "./render.ts";

// An invented library only.

const page = { relPath: "notes/library.mdx" };
const PAGE = [
  "---", // 1
  "title: Library",
  "---",
  "",
  '<Question id="O1" choices="A|B">', // 5
  "",
  "| Part | Price | Moments changed | Needs | A | B |", // 7
  "|---|---|---|---|---|---|",
  "| 1 [[desk\\|Button]] | $2 | 1 | | ✓ | ✓ |",
  "| 2 Message | $3 | 1 | 1 | | ✓ |", // 10
  "| **All** | $5 | 2 | | | |",
  "",
  "| Step | Who | Today | With it | Row |", // 13
  "|---|---|---|---|---|",
  "| Reserves | The reader | Calls | Presses | 1 Button |", // 15
  "| Hears | The reader | Nothing | Reads | 2 |",
  "",
  "- **A — One:** why",
  "- **B — Both:** why",
  "",
  "</Question>",
];
const lint = (lines: string[]) => checkVisits(page, lines.join("\n")).map((f) => [f.line, f.message]);
const change = (line: number, from: string, to: string) => PAGE.map((l, i) => (i === line - 1 ? l.replace(from, to) : l));
const LEAD = '<Question id="O1"> shows its visit as a table and not as a picture: ';

describe("lint check 35 (question-visit)", () => {
  test("is a page-text check, on .md pages too, and quiet on a visit that is drawn", () => {
    expect([LINT_CHECKS, PAGE_TEXT_LINT_CHECKS].map((l) => (l as readonly string[]).includes("question-visit"))).toEqual([true, true]);
    expect(lint(PAGE)).toEqual([]);
    const found = checkPageText({ relPath: "notes/library.md", culled: false } as never, change(15, "1 Button", "9").join("\n"), new Map() as never);
    expect(found.filter((f) => f.check === "question-visit")).toHaveLength(1);
  });
  test("each fault on the line of the row it is about", () => {
    expect(lint(change(15, "1 Button", "9"))).toEqual([[15, `${LEAD}the step «Reserves» names «9», which is no row of the package`]]);
    expect(lint(change(16, "The reader", ""))).toEqual([[16, `${LEAD}the step «Hears» does not say who does it`]]);
    expect(lint(change(10, "| 1 | 1 |", "| 4 | 2 |"))).toEqual([
      [10, `${LEAD}the row «2 Message» says 4 under «Moments changed», and the steps give 1`],
      [10, `${LEAD}the row «2 Message» needs itself`],
    ]);
    expect(lint(PAGE.filter((_, i) => i !== 15))).toEqual([[13, `${LEAD}it has fewer than two steps`]]);
  });
  test("cells are compared as they are printed: a name in markup is the row, and a bold dash is nothing", () => {
    expect(lint(change(15, "1 Button", "**1  Button**"))).toEqual([]);
    expect(lint(change(10, "| 1 | 1 |", "| 1 | *1* |"))).toEqual([]);
    expect(lint(change(16, "| 2 |", "| **—** |"))).toEqual([[16, `${LEAD}the step «Hears» has new text under «With it», and no row under «Row» that changes it`]]);
  });
  test("a step that contradicts itself: that one reason, and not the count that follows from it", () => {
    expect(lint(change(16, "Reads", "—"))).toEqual([[16, `${LEAD}the step «Hears» has a row under «Row», and no new text under «With it»`]]);
    expect(lint(change(16, "Reads", "**Nothing**"))).toEqual([[16, `${LEAD}the step «Hears» has a row under «Row», and the same text under «Today» and «With it»`]]);
    // Of an unknown row with no new text, only that it is unknown.
    expect(lint(change(16, "Reads | 2", "— | 9"))).toEqual([[16, `${LEAD}the step «Hears» names «9», which is no row of the package`]]);
    expect(lint(change(16, "| 2 |", "| |"))).toEqual([[16, `${LEAD}the step «Hears» has new text under «With it», and no row under «Row» that changes it`]]);
  });
  test("a cell too many, on the line of each step that has one", () => {
    expect(lint(change(16, "Reads", "Reads \\| hears"))).toEqual([[16, `${LEAD}the step «Hears» has more cells than there are headings`]]);
    const both = change(16, "| 2 |", "| 2 | x |").map((l, i) => (i === 14 ? `${l} x |` : l));
    expect(lint(both).map(([line]) => line)).toEqual([15, 16]);
  });
  test("the total under «Moments changed», on its own line", () => {
    expect(lint(change(11, "| 2 |", "| 9 |"))).toEqual([[11, `${LEAD}the total «All» says 9 under «Moments changed», and 2 would be right`]]);
    expect(lint(change(11, "| 2 |", "| |"))).toEqual([]);
  });
  test("a comma too many, once for the cell", () => {
    expect(lint(change(15, "1 Button", ",1 Button,,"))).toEqual([[15, `${LEAD}the step «Reserves» has a comma too many under «Row»`]]);
  });
  test("each visit after the first, on its headings, and none after the answers", () => {
    const VISIT = PAGE.slice(12, 17);
    expect(lint([...PAGE.slice(0, 17), ...VISIT, ...VISIT, ...PAGE.slice(17)])).toEqual([18, 23].map((line) => [line, `${LEAD}this card already has a visit, so this table is not drawn`]));
    expect(lint([...PAGE.slice(0, 20), ...VISIT, ...PAGE.slice(20)])).toEqual([]);
  });
  test("a wrong need with no visit: each on its line, and none when no cell names a row", () => {
    const only = (needs: string[]) => {
      const rows = needs.map((n, i) => `| ${i + 1} Part | $2 | 1 | ${n} | | ✓ |`);
      return lint([...PAGE.slice(0, 8), ...rows, `| **All** | $${2 * needs.length} | 7 | | | |`, "", ...PAGE.slice(17)]);
    };
    const lead = '<Question id="O1"> has a mistake in what its rows need: ';
    expect(only(["2", "9, x", "3", "1,"])).toEqual([
      [10, `${lead}the row «2 Part» needs «9», which is no row of the package`],
      [10, `${lead}the row «2 Part» needs «x», which is no row of the package`],
      [11, `${lead}the row «3 Part» needs itself`],
      [12, `${lead}the row «4 Part» has a comma too many under «Needs»`],
    ]);
    for (const quiet of [["2", ""], ["9", "a ladder,"], ["", ""]]) expect(only(quiet)).toEqual([]);
  });
  test("a wrong need is told whatever else is wrong with the visit, once and on its own row", () => {
    // «2 Message» needs «1» and «9»; the count and the visit's own fault vary.
    const page = change(10, "| 1 | 1 |", "| 1 | 1, 9 |");
    const need = [10, `${LEAD}the row «2 Message» needs «9», which is no row of the package`];
    const steps = (...lines: string[]) => lint([...page.slice(0, 14), ...lines, ...page.slice(16)]);
    const [first, second] = [PAGE[14]!, PAGE[15]!];
    const own = (line: number, says: string) => [line, `${LEAD}${says}`];
    expect({
      none: steps(first, second),
      oneStep: steps(first),
      many: steps(...Array(31).fill(first)),
      longRow: steps(first, `${second} x |`),
      unknownRow: steps(first, second.replace("| 2 |", "| 7 |")),
      noName: steps(first, second.replace("Hears", "")),
      secondVisit: steps(first, second, "", ...PAGE.slice(12, 16)),
    }).toEqual({
      none: [need],
      oneStep: [own(13, "it has fewer than two steps"), need],
      many: [own(13, "it has 31 steps, and 30 is the most"), need],
      longRow: [own(16, "the step «Hears» has more cells than there are headings"), need],
      unknownRow: [own(16, "the step «Hears» names «7», which is no row of the package"), need],
      noName: [own(16, "step 2 has no name"), need],
      secondVisit: [need, own(18, "this card already has a visit, so this table is not drawn")],
    });
  });
  test("a long name is cut in what is said of it", () => {
    const [found] = lint(change(15, "1 Button", "9").map((l) => l.replace("| Reserves", `| ${"n".repeat(121)}`)));
    expect(found).toEqual([15, `${LEAD}the step «${"n".repeat(119)}…» names «9», which is no row of the package`]);
  });
  test("a cell of names that is too long: one finding, on its line", () => {
    const long = Array(3001).fill("x").join(", ");
    const needs = lint(change(10, "| 1 | 1 |", `| 1 | ${long} |`));
    const row = lint(change(15, "1 Button", long));
    // The counts first: a list of 3,001 findings takes minutes to print as a difference.
    expect([needs.length, row.length]).toEqual([1, 1]);
    expect([...needs, ...row]).toEqual([
      [10, `${LEAD}the row «2 Message» has 3000 commas under «Needs», and 20 is the most`],
      [15, `${LEAD}the step «Reserves» has 3000 commas under «Row», and 20 is the most`],
    ]);
  });
  test("a page of a few hundred KB with a wrong name in every place: the first hundred, and how many more", () => {
    const rows = Array.from({ length: 7000 }, (_, i) => `| Part ${i} | $1 | | ${Array(21).fill("x").join(",")} | ✓ | ✓ |`);
    const found = lint([...PAGE.slice(0, 8), ...rows, "| **All** | $7000 | | | | |", ...PAGE.slice(11, 14), "| Reserves | The reader | Calls | Presses | Part 1 |", "| Hears | The reader | Nothing | Reads | Part 2 |", ...PAGE.slice(16)]);
    // Two of them are the counts of the rows that the steps name.
    expect(found.length).toBe(2 + 100 + 1);
    expect(found.at(-1)).toEqual([7, `${LEAD}more mistakes under «Needs»: 146900`]);
  });
  test("quiet exactly when the reader draws the visit", () => {
    for (const lines of [PAGE, change(15, "1 Button", "1"), change(15, "1 Button", "9"), change(9, "$2", "two"), change(10, "| 1 | 1 |", "| 1 | x |"), change(13, "Row", "Note"), change(16, "Reads", "—"), change(16, "| 2 |", "| |"), change(16, "| 2 |", "| 2 | x |")]) {
      const html = renderWikiHtml(lines.join("\n"), () => undefined, { wiki: "f", views: true, question: { questionsTo: [], language: "en", answerable: false } });
      const told = html.includes("qv-why");
      expect([html.includes('class="qv"') && told, lint(lines).length > 0]).toEqual([false, told]);
    }
  });
});
