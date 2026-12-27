import { describe, expect, test } from "bun:test";
import { checkPageText, LINT_CHECKS, PAGE_TEXT_LINT_CHECKS } from "./lint.ts";
import { checkStories } from "./lint-story.ts";
import { renderWikiHtml } from "./render.ts";

// Invented stories only.

const page = { relPath: "notes/tea.mdx" };
const PAGE = [
  "---", // 1
  "title: Tea",
  "---",
  "",
  "```mdx", // 5
  "<Story>",
  "</Story>",
  "```",
  "",
  '<Story title="A cup of [[tea-pot|tea]]">', // 10
  "",
  "| Step | Who | What happens |", // 12
  "|---|---|---|",
  "| Boil [[tea-pot\\|it]] | You | You boil the water. |",
  "| Pour | You | You pour. |", // 15
  "",
  "| Case | Path | In short |", // 17
  "|---|---|---|",
  "| Tea | Boil [[tea-pot\\|it]] → Pour | You wait. |",
  "",
  "</Story>",
];
const lint = (lines: string[]) => checkStories(page, lines.join("\n")).map((f) => [f.line, f.message]);
const change = (line: number, to: string) => PAGE.map((l, i) => (i === line - 1 ? to : l));
const END = ". The reader shows its tables, not a drawing";

describe("lint check 33 (story)", () => {
  test("is a page-text check", () => {
    expect(LINT_CHECKS).toContain("story");
    expect(PAGE_TEXT_LINT_CHECKS).toContain("story");
  });
  test("a story that is drawn, and one in a fence, give nothing", () => {
    expect(lint(PAGE)).toEqual([]);
  });
  test("each fault stands on its row, else on its table or tag, with the title as it prints", () => {
    const lead = '<Story title="A cup of tea"> ';
    expect(lint(change(15, "| Pour | You |"))).toEqual([[15, `${lead}row 2 of the first table, the steps, has 2 cells, and it needs three (a | inside a cell starts a new one)${END}`]]);
    expect(lint(change(19, "| Tea | Boil it → Serve | You wait. |"))).toEqual([
      [19, `${lead}the path of «Tea» names «Serve», which is no step in the first table: write the step's name letter for letter, with → between two steps${END}`],
    ]);
    expect(lint(change(17, "| Case | Path |"))[0]![0]).toBe(17);
    const needs = `${lead}needs two tables, first the steps and then the cases, and it has`;
    const one = `${needs} 1: part the two with a blank line, and give each at least one row under its heading${END}`;
    expect(lint(PAGE.filter((_, i) => i < 16 || i > 18))).toEqual([[10, one]]);
    expect(lint(PAGE.filter((_, i) => i !== 15))).toEqual([[10, one]]);
    // With no table there is none to show.
    expect(lint(PAGE.filter((_, i) => i < 11 || i > 18))).toEqual([[10, `${needs} none`]]);
    expect(lint([...PAGE.slice(0, 11), ...PAGE.slice(16, 19), "", ...PAGE.slice(11, 15), ...PAGE.slice(19)])).toEqual([[12, `${lead}has its two tables in the wrong order: the steps come first, then the cases${END}`]]);
  });
  test("a story with no closing tag is text: no drawing, and no finding", () => {
    const text = PAGE.slice(0, -1).join("\n");
    expect(checkPageText(page, text, []).filter((f) => f.check === "story")).toEqual([]);
    expect(renderWikiHtml(text, (() => undefined) as Parameters<typeof renderWikiHtml>[1], { views: true })).not.toContain("vc st");
  });
  test("a cell reads as the reader prints it: a wikilink as its label, bold as its words", () => {
    expect(lint(change(19, "| Tea | **Boil it** → Pour | You wait. |"))).toEqual([]);
  });
  test("the reader draws a closed story exactly when the check is silent, on .md and .mdx, and a culled page is not read", () => {
    const resolve = (() => undefined) as Parameters<typeof renderWikiHtml>[1];
    for (const lines of [PAGE, change(15, "| Pour | You |"), change(19, "| Tea | Boil it → Serve | You wait. |"), change(19, "| Tea | Pour → Boil it | You wait. |")]) {
      const text = lines.join("\n");
      const drawn = renderWikiHtml(text, resolve, { views: true }).includes("<section class=\"vc st\"");
      for (const relPath of ["notes/tea.mdx", "notes/tea.md"]) expect(checkPageText({ relPath }, text, []).some((f) => f.check === "story")).toBe(!drawn);
      expect(checkPageText({ relPath: "notes/tea.mdx", culled: true }, text, []).filter((f) => f.check === "story")).toEqual([]);
    }
  });
});
