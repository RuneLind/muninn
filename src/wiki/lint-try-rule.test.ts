import { describe, expect, test } from "bun:test";
import { checkPageText, LINT_CHECKS, PAGE_TEXT_LINT_CHECKS } from "./lint.ts";
import { checkTryRules } from "./lint-try-rule.ts";
import { renderWikiHtml } from "./render.ts";

// Invented rules only.

const page = { relPath: "notes/post.mdx" };
const PAGE = [
  "---", // 1
  "title: Post",
  "---",
  "",
  "```mdx", // 5
  "<TryRule>",
  "</TryRule>",
  "```",
  "",
  '<TryRule title="What does a [[box|parcel]] cost?">', // 10
  "",
  "| Name | Rule |", // 12
  "|---|---|",
  "| [[box\\|Weight]] | 0–20 kg |",
  "| Price | $3 |", // 15
  "| Ceiling | $40 |",
  "| By weight | Price × Weight |",
  "| **Postage** | the lower of By weight and Ceiling |",
  "",
  "| Example | Weight | Postage |", // 20
  "|---|---|---|",
  "| A small box | 5 kg | $15 |",
  "| A heavy box | 18 kg | $40 |",
  "",
  "</TryRule>",
];
const lint = (lines: string[]) => checkTryRules(page, lines.join("\n")).map((f) => [f.line, f.message]);
const change = (line: number, to: string) => PAGE.map((l, i) => (i === line - 1 ? to : l));
const LEAD = '<TryRule title="What does a parcel cost?"> ';
const END = ". The reader shows its tables, not a picture";

describe("lint check 34 (try-rule)", () => {
  test("is a page-text check", () => {
    expect(LINT_CHECKS).toContain("try-rule");
    expect(PAGE_TEXT_LINT_CHECKS).toContain("try-rule");
  });
  test("a rule that is drawn, and one in a fence, give nothing", () => {
    expect(lint(PAGE)).toEqual([]);
  });
  test("each fault stands on its row, else on its table or tag, with the title as it prints", () => {
    expect(lint(change(22, "| A small box | 5 kg | $16 |"))).toEqual([[22, `${LEAD}the example «A small box» says «Postage» is $16, and the rule gives $15${END}`]]);
    expect(lint(change(17, "| By weight | Price × Wieght |"))).toEqual([[17, `${LEAD}the row «By weight» has «Wieght», which is no row above it, no number and no sign the rule can use${END}`]]);
    expect(lint(change(20, "| Example | Weight | Cost |"))[0]![0]).toBe(20);
    // How a number is written: in the rule, in the range, in an example.
    expect(lint(change(16, "| Ceiling | $1,500 |"))).toEqual([[16, expect.stringContaining("the row «Ceiling» has the number $1,500, which can be read as")]]);
    expect(lint(change(14, "| Weight | 0–1,23,4 kg |"))).toEqual([[14, expect.stringContaining("the row «Weight» has the number 1,23,4 kg, whose commas")]]);
    expect(lint(change(22, "| A small box | 5 kg | $1,500 |"))).toEqual([[22, expect.stringContaining("the example «A small box» has the number $1,500, which can be read as")]]);
    expect(lint(change(16, ""))).toEqual([[10, expect.stringContaining("cut in half")]]);
    expect(lint(PAGE.filter((_, i) => i !== 22))).toEqual([[16, `${LEAD}the row «Ceiling» has the number $40, and no example shows that it is not $41: write one where that changes the answer${END}`]]);
  });
  test("the reader draws a closed rule exactly when the check is silent, on .md and .mdx, and a culled page is not read", () => {
    const resolve = (() => undefined) as Parameters<typeof renderWikiHtml>[1];
    for (const lines of [PAGE, change(22, "| A small box | 5 kg | $16 |"), change(14, "| Weight | 5 kg |"), change(16, "| Ceiling | $1,500 |"), change(17, "| By weight | $3 / Weight |")]) {
      const text = lines.join("\n");
      const drawn = renderWikiHtml(text, resolve, { views: true }).includes('<section class="vc try"');
      for (const relPath of ["notes/post.mdx", "notes/post.md"]) expect(checkPageText({ relPath }, text, []).some((f) => f.check === "try-rule")).toBe(!drawn);
      expect(checkPageText({ relPath: "notes/post.mdx", culled: true }, text, []).filter((f) => f.check === "try-rule")).toEqual([]);
    }
  });
  test("a name is in bold as the reader draws it, with a link in it or with underscores round it", () => {
    expect(lint(change(18, "| **[[box\\|Postage]]** | the lower of By weight and Ceiling |"))).toEqual([]);
    expect(lint(change(18, "| __Postage__ | the lower of By weight and Ceiling |"))).toEqual([[12, expect.stringContaining("has no row in bold")]]);
  });
  test("a rule with no closing tag is text: no picture, and no finding", () => {
    const text = PAGE.slice(0, -1).join("\n");
    expect(checkPageText(page, text, []).filter((f) => f.check === "try-rule")).toEqual([]);
  });
});
