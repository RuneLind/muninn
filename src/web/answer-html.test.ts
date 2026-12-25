import { describe, expect, test } from "bun:test";
import { renderWikiHtml } from "../wiki/render.ts";
import { formatAnswerHtml } from "./answer-html.ts";

describe("formatAnswerHtml: headings", () => {
  test.each([
    ["a paragraph", "You may keep a book for three weeks.\n### Late returns\nA late book costs $1 a day.", "You may keep a book for three weeks.<h4>Late returns</h4>A late book costs $1 a day."],
    ["a paragraph and empty lines", "Three weeks.\n\n## Late\n\nA dollar.", "Three weeks.<h3>Late</h3>A dollar."],
    ["a list", "- One\n\n## Late\n- Two", "<ul><li>One</li></ul><h3>Late</h3><ul><li>Two</li></ul>"],
    ["two paragraphs, which keep theirs", "One.\n\nTwo,\nover two lines.\n\n## Late\n\nThree.\n\nFour.", "One.\n\nTwo,\nover two lines.<h3>Late</h3>Three.\n\nFour."],
    ["inline code in the heading", "One\n## Use `card`\nTwo", "One<h3>Use <code>card</code></h3>Two"],
  ])("no line break on either side after %s", (_what, md, html) => {
    expect(formatAnswerHtml(md)).toBe(html);
  });

  test("a heading written in a code block keeps its lines", () => {
    for (const heading of ["## Late", "<h3>Late</h3>"]) {
      const shown = heading.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      expect(formatAnswerHtml(`\`\`\`\na\n\n\n${heading}\n\n\nb\n\`\`\``)).toBe(`<pre><code>a\n\n\n${shown}\n\n\nb</code></pre>`);
    }
  });

  test("a wiki page keeps its line breaks", () => {
    expect(renderWikiHtml("Three weeks.\n\n## Late\n\nA dollar.", () => undefined)).toContain("Three weeks.\n<h3>Late</h3>\nA dollar.");
  });
});

describe("formatAnswerHtml: sums", () => {
  test("a sum is text with its result in bold, and a price list is as written", () => {
    expect(formatAnswerHtml(String.raw`$$0.25 \times 1{,}200 = \mathbf{300\,\text{kr}}$$`)).toBe("0.25 × 1,200 = <strong>300\u202fkr</strong>");
    expect(formatAnswerHtml("$5 and $10")).toBe("$5 and $10");
  });

  test("code in a cell is as written after a cell with a backtick alone", () => {
    expect(formatAnswerHtml("| a ` b | c |\n|---|---|\n| a ` b | `is $3 \\times 4$ now` |")).toContain("<code>is $3 \\times 4$ now</code>");
  });

  test("a backtick alone holds a formula back only while the answer is written", () => {
    expect(formatAnswerHtml("Write `a $3 \\times 4$", { writing: true })).toBe("Write `a $3 \\times 4$");
    expect(formatAnswerHtml("Write `a $3 \\times 4$")).toBe("Write `a 3 × 4");
  });

  test("a wiki page shows the formula as written", () => {
    expect(renderWikiHtml(String.raw`$3 \times 4$`, () => undefined)).toContain(String.raw`$3 \times 4$`);
  });
});

describe("a quote inside a list item", () => {
  const item = (md: string) => /<li>([\s\S]*)<\/li>/.exec(formatAnswerHtml(md))![1]!.replace(/\n/g, "");
  test.each([
    ["under the item's text", "- The rule says:\n  > Keep it for *three* weeks.", "The rule says:<blockquote>Keep it for <em>three</em> weeks.</blockquote>"],
    ["with no space after the «>»", "- The rule says:\n  >Keep it.", "The rule says:<blockquote>Keep it.</blockquote>"],
    ["further in than the text", "- The rule says:\n     > Keep it.", "The rule says:<blockquote>Keep it.</blockquote>"],
    ["before a list of its own", "- The rule says:\n  > Keep it.\n  - A day late", "The rule says:<blockquote>Keep it.</blockquote><ul><li>A day late</li></ul>"],
    ["over two lines, with text after", "1. The rule says:\n   > Keep it.\n   > Bring it back.\n   So do that.", "The rule says:<blockquote>Keep it.<br>Bring it back.</blockquote>So do that."],
    ["after an empty line", "- The rule says:\n\n  > Keep it.", "The rule says:<blockquote>Keep it.</blockquote>"],
    ["after an empty line, with text after", "- The rule says:\n\n  > Keep it.\n  So do that.", "The rule says:<blockquote>Keep it.</blockquote><p>So do that.</p>"],
    ["as the whole item", "- > Keep it.", "<blockquote>Keep it.</blockquote>"],
    ["that starts with a number", "- The rule says:\n  > 21 days, then a fee.", "The rule says:<blockquote>21 days, then a fee.</blockquote>"],
    ["that starts with a number, after an empty line", "- The rule says:\n\n  > 21 days, then a fee.", "The rule says:<blockquote>21 days, then a fee.</blockquote>"],
    ["under a «more than»", "- > 21 days\n  > 30 days, says the rule.", "&gt; 21 days<blockquote>30 days, says the rule.</blockquote>"],
    ["with a «>» in the text after it", "- The rule says:\n\n  > Keep it.\n  So 3 > 2.", "The rule says:<blockquote>Keep it.</blockquote><p>So 3 &gt; 2.</p>"],
    ["as the whole item, with a number later", "- > The library opens at 9.", "<blockquote>The library opens at 9.</blockquote>"],
    ["that starts with a word from the list", "- > About 30 readers came.", "<blockquote>About 30 readers came.</blockquote>"],
    ["that starts with bold text", "- > **Rule 2** is new.", "<blockquote><strong>Rule 2</strong> is new.</blockquote>"],
    ["that starts with a minus and a space", "- > - 5 things", "<blockquote>- 5 things</blockquote>"],
    ["that starts with a star and a space", "- > * 5 things", "<blockquote>* 5 things</blockquote>"],
    ["that starts with spaces, a star and a space", "- >   * 5 things", "<blockquote>  * 5 things</blockquote>"],
    ["that starts with a dash of two signs", "- > -- 5 things", "<blockquote>-- 5 things</blockquote>"],
    ["that starts with a longer word", "- > cat 5 is a cable.", "<blockquote>cat 5 is a cable.</blockquote>"],
  ])("%s", (_what, md, html) => {
    expect(item(md)).toBe(html);
  });

  test.each([
    ["more than", "- > 21 days: a fee", "&gt; 21 days: a fee"],
    ["at least", "- A fee at\n  >= 21 days", "A fee at&gt;= 21 days"],
    ["code", "- A fee\n  `> x`", "A fee<code>&gt; x</code>"],
  ])("«>» as %s stays text", (_what, md, html) => {
    expect(item(md)).toBe(html);
  });

  test.each([
    ["> 21 %", "&gt; 21 %"],
    [">21", "&gt;21"],
    ["> ca. 21 days", "&gt; ca. 21 days"],
    ["> ca 21 days", "&gt; ca 21 days"],
    ["> cirka 21 dager", "&gt; cirka 21 dager"],
    ["> circa 21 days", "&gt; circa 21 days"],
    ["> omtrent 21 dager", "&gt; omtrent 21 dager"],
    ["> about 21 days", "&gt; about 21 days"],
    ["> approx. 21 days", "&gt; approx. 21 days"],
    ["> approx 21 days", "&gt; approx 21 days"],
    ["> ~21 days", "&gt; ~21 days"],
    ["> ≈ 21 days", "&gt; ≈ 21 days"],
    ["> −5 degrees", "&gt; −5 degrees"],
    ["> -5 degrees", "&gt; -5 degrees"],
    ["> **21** days", "&gt; <strong>21</strong> days"],
    ["> **ca. 21 days**", "&gt; <strong>ca. 21 days</strong>"],
    ["> $5", "&gt; $5"],
    ["> \\$5", "&gt; \\$5"],
    ["> USD 5", "&gt; USD 5"],
    ["> EUR 5", "&gt; EUR 5"],
    ["> GBP 5", "&gt; GBP 5"],
    ["> € 5", "&gt; € 5"],
    ["> £5", "&gt; £5"],
    ["> kr 500", "&gt; kr 500"],
    ["> kr. 500", "&gt; kr. 500"],
    ["> NOK 500", "&gt; NOK 500"],
    ["> **ca.** 21 days", "&gt; <strong>ca.</strong> 21 days"],
    ["> *ca.* 21 days", "&gt; <em>ca.</em> 21 days"],
    ["> _ca._ 21 days", "&gt; <em>ca.</em> 21 days"],
    ["> **$** 5", "&gt; <strong>$</strong> 5"],
    ["> ~ 21 days", "&gt; ~ 21 days"],
    ["> − 5", "&gt; − 5"],
  ])("«more than» on an item's own line stays text: %s", (md, html) => {
    expect(item(`- ${md}`)).toBe(html);
    expect(/<li>([\s\S]*)<\/li>/.exec(formatAnswerHtml(`1. ${md}`))![1]).toBe(html);
  });

  test("a long run of signs before no number takes no time", () => {
    const start = performance.now();
    formatAnswerHtml(`- > ${"*".repeat(50_000)} x`);
    formatAnswerHtml(`- > ${"ca. ".repeat(25_000)} x`);
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  test("a further paragraph with no «>» is still a paragraph", () => {
    expect(item("- The rule says:\n\n  Keep it.")).toBe("The rule says:<p>Keep it.</p>");
  });

  test("a wiki page has it too", () => {
    expect(renderWikiHtml("- The rule says:\n  > Keep it.", () => undefined)).toContain("<blockquote>Keep it.</blockquote>");
  });
});
