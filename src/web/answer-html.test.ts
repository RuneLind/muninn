import { describe, expect, test } from "bun:test";
import { renderWikiHtml } from "../wiki/render.ts";
import { formatAnswerHtml } from "./answer-html.ts";
import { formatWebHtml } from "./web-format.ts";

describe("formatAnswerHtml: headings", () => {
  test.each([
    ["a paragraph", "You may keep a book for three weeks.\n### Late returns\nA late book costs $1 a day.", "You may keep a book for three weeks.<h4>Late returns</h4>A late book costs $1 a day."],
    ["a paragraph and empty lines", "Three weeks.\n\n## Late\n\nA dollar.", "Three weeks.<h3>Late</h3>A dollar."],
    ["a list", "- One\n\n## Late\n- Two", "<ul><li>One</li></ul><h3>Late</h3><ul><li>Two</li></ul>"],
    ["inline code in the heading", "One\n## Use `card`\nTwo", "One<h3>Use <code>card</code></h3>Two"],
  ])("no line break on either side after %s", (_what, md, html) => {
    expect(formatAnswerHtml(md)).toBe(html);
  });

  test("a heading written in a code block keeps its lines", () => {
    expect(formatAnswerHtml("```html\na\n<h2>x</h2>\nb\n```")).toBe(formatWebHtml("```html\na\n<h2>x</h2>\nb\n```"));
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

  test("a wiki page shows the formula as written", () => {
    expect(renderWikiHtml(String.raw`$3 \times 4$`, () => undefined)).toContain(String.raw`$3 \times 4$`);
  });
});

describe("a quote inside a list item", () => {
  const item = (md: string) => /<li>([\s\S]*)<\/li>/.exec(formatAnswerHtml(md))![1]!.replace(/\n/g, "");
  test.each([
    ["under the item's text", "- The rule says:\n  > Keep it for *three* weeks.", "The rule says:<blockquote>Keep it for <em>three</em> weeks.</blockquote>"],
    ["over two lines, with text after", "1. The rule says:\n   > Keep it.\n   > Bring it back.\n   So do that.", "The rule says:<blockquote>Keep it.<br>Bring it back.</blockquote>So do that."],
    ["after an empty line", "- The rule says:\n\n  > Keep it.", "The rule says:<blockquote>Keep it.</blockquote>"],
    ["after an empty line, with text after", "- The rule says:\n\n  > Keep it.\n  So do that.", "The rule says:<blockquote>Keep it.</blockquote><p>So do that.</p>"],
    ["as the whole item", "- > Keep it.", "<blockquote>Keep it.</blockquote>"],
    ["that starts with a number", "- The rule says:\n  > 21 days, then a fee.", "The rule says:<blockquote>21 days, then a fee.</blockquote>"],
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

  test("a wiki page has it too", () => {
    expect(renderWikiHtml("- The rule says:\n  > Keep it.", () => undefined)).toContain("<blockquote>Keep it.</blockquote>");
  });
});
