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
  test("quiet exactly when the reader draws the visit", () => {
    for (const lines of [PAGE, change(15, "1 Button", "1"), change(15, "1 Button", "9"), change(9, "$2", "two"), change(10, "| 1 | 1 |", "| 1 | x |"), change(13, "Row", "Note")]) {
      const html = renderWikiHtml(lines.join("\n"), () => undefined, { wiki: "f", views: true, question: { questionsTo: [], language: "en", answerable: false } });
      const told = html.includes("qv-why");
      expect([html.includes('class="qv"') && told, lint(lines).length > 0]).toEqual([false, told]);
    }
  });
});
