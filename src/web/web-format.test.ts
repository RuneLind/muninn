import { test, expect, describe } from "bun:test";
import { formatWebHtml } from "./web-format.ts";
import { countFactWrappers } from "../format/markdown-ast.ts";
import { stripTokenSpans } from "../test/highlighted-code.ts";

describe("formatWebHtml", () => {

  test("converts italic with underscores", () => {
    expect(formatWebHtml("_italic_")).toBe("<em>italic</em>");
  });

  test("converts inline code", () => {
    expect(formatWebHtml("use `const x = 1`")).toBe("use <code>const x = 1</code>");
  });

  test("converts code blocks", () => {
    const input = "```ts\nconst x = 1;\n```";
    const result = formatWebHtml(input);
    expect(result).toContain('<pre><code class="language-ts">');
    expect(stripTokenSpans(result)).toContain("const x = 1;");
    expect(result).toContain("</code></pre>");
  });

  test("does not process formatting inside code blocks", () => {
    const input = "```\n**not bold** *not italic*\n```";
    const result = formatWebHtml(input);
    expect(result).not.toContain("<strong>");
    expect(result).not.toContain("<em>");
    expect(result).toContain("**not bold** *not italic*");
  });

  test("does not process formatting inside inline code", () => {
    const input = "`**not bold**`";
    const result = formatWebHtml(input);
    expect(result).not.toContain("<strong>");
    expect(result).toContain("**not bold**");
  });

  test("escapes HTML in code blocks", () => {
    const input = "```\n<script>alert('xss')</script>\n```";
    const result = formatWebHtml(input);
    expect(result).toContain("&lt;script&gt;");
    expect(result).not.toContain("<script>");
  });

  test("escapes HTML tags in regular text", () => {
    const result = formatWebHtml("<script>alert('xss')</script>");
    expect(result).toContain("&lt;script&gt;");
    expect(result).not.toContain("<script>");
  });

  test("escapes HTML in headings and list items", () => {
    expect(formatWebHtml("# Use <div>")).toContain("&lt;div&gt;");
    expect(formatWebHtml("- item with <b>tag</b>")).toContain("&lt;b&gt;");
  });

  test("escapes ampersands in regular text", () => {
    const result = formatWebHtml("AT&T is great");
    expect(result).toBe("AT&amp;T is great");
  });

  test("escapes HTML in table cells", () => {
    const input = "| Expr |\n|------|\n| a < b |";
    const result = formatWebHtml(input);
    expect(result).toContain("a &lt; b");
    expect(result).not.toContain("a < b");
  });

  test("handles links with ampersands in URL", () => {
    const input = "[search](https://example.com?a=1&b=2)";
    const result = formatWebHtml(input);
    // & in href becomes &amp; which is valid HTML
    expect(result).toContain('href="https://example.com?a=1&amp;b=2"');
  });

  test("escapes double quotes to prevent attribute injection in links", () => {
    const input = '[click](https://evil.com" onclick="alert(1))';
    const result = formatWebHtml(input);
    // " is escaped to &quot; so it stays inside the href value, not a separate attribute
    expect(result).toContain("&quot;");
    // Verify no unescaped " that could break out of href (the outer quotes are from the template)
    expect(result).not.toContain('onclick="alert');
  });

  test("rejects javascript: protocol in links", () => {
    const input = "[click](javascript:alert(1))";
    const result = formatWebHtml(input);
    // Should not produce an <a> tag for non-http(s) URLs
    expect(result).not.toContain("<a ");
    expect(result).not.toContain("javascript:");
    expect(result).toContain("click");
  });

  test("a fragment carrying a quote stays inside the href; one with a space is no link", () => {
    expect(formatWebHtml('[x](#a"onclick="b)')).toBe('<a href="#a&quot;onclick=&quot;b">x</a>');
    expect(formatWebHtml("[x](#a b)")).toBe("x");
    expect(formatWebHtml("[x](#)")).toBe("x");
  });

  test("does not convert non-http Slack-style angle brackets", () => {
    const input = "Use <div> for layout";
    const result = formatWebHtml(input);
    expect(result).not.toContain("<a ");
    expect(result).toContain("&lt;div&gt;");
  });

});

describe("formatWebHtml — component blocks", () => {

  test("Embed renders the data attributes and a fallback line, never an iframe", () => {
    const out = formatWebHtml('<Embed src="./arch.html" height="720" title="The map" />');
    expect(out).toBe(
      '<figure class="embed" data-embed-src="./arch.html" data-embed-height="720" data-embed-title="The map">' +
        "<p class=\"embed-fallback\">Embedded page: <code>./arch.html</code></p></figure>",
    );
    expect(out).not.toContain("<iframe");
  });

  test("Embed with an absolute or non-html src renders as invalid, carrying no src", () => {
    for (const src of ["https://evil.example/x.html", "/etc/x.html", "notes.md"]) {
      const out = formatWebHtml(`<Embed src="${src}" />`);
      expect(out).toContain('class="embed embed-invalid"');
      expect(out).not.toContain("data-embed-src");
      expect(out).not.toContain(src);
    }
  });

  test("Embed escapes its src and title in the attributes", () => {
    const out = formatWebHtml('<Embed src="a b.html" title="x &lt; y" />');
    expect(out).toContain('data-embed-src="a b.html"');
    expect(out).toContain('data-embed-title="x &amp;lt; y"');
  });

  test("attr injection in title is escaped, not emitted as markup", () => {
    const out = formatWebHtml('<Callout title="x<script>y">\nbody\n</Callout>');
    expect(out).not.toContain("<script>");
    expect(out).toContain("x&lt;script&gt;y");
  });

  test("body content is escaped (no raw HTML injection)", () => {
    const out = formatWebHtml("<Callout>\n<script>alert(1)</script>\n</Callout>");
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;script&gt;");
  });

  test("Meter label with angle brackets is escaped in the rendered output", () => {
    const out = formatWebHtml("<Meter value=\"4\" max=\"5\">A <b> tag</Meter>");
    expect(out).toContain('<span class="meter-label">A &lt;b&gt; tag</span>');
    expect(out).not.toContain("<b> tag");
  });

  test("Diff escapes fence content (no raw HTML injection)", () => {
    const out = formatWebHtml("<Diff>\n```diff\n+<script>alert(1)</script>\n```\n</Diff>");
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;script&gt;");
    expect(out).toContain('class="diff-line diff-add"');
  });

  test("FileTree escapes path content (no raw HTML injection)", () => {
    const out = formatWebHtml("<FileTree>\n```\n<script>x</script>\n```\n</FileTree>");
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;script&gt;");
    expect(out).toContain('<div class="filetree">');
  });

  test("Checklist item text runs through inline formatting + escaping", () => {
    const out = formatWebHtml("<Checklist>\n- [x] ship **now** <b>\n</Checklist>");
    expect(out).toContain("<strong>now</strong>");
    expect(out).toContain("&lt;b&gt;");
    expect(out).not.toContain("ship <b>");
  });

  test("AnnotatedCode escapes the file header and code (no HTML injection)", () => {
    const out = formatWebHtml(
      "<AnnotatedCode file=\"a<b\" lang=\"ts\">\n```ts\n<script>alert(1)</script>\n```\n</AnnotatedCode>",
    );
    expect(out).not.toContain("<script>");
    expect(stripTokenSpans(out)).toContain("&lt;script&gt;");
    expect(out).toContain("a&lt;b");
  });

  test("CodeTabs escapes tab labels (no attr injection)", () => {
    const out = formatWebHtml("<CodeTabs>\n<Tab label=\"a<script>\">\nx\n</Tab>\n</CodeTabs>");
    expect(out).not.toContain("<script>");
    expect(out).toContain("a&lt;script&gt;");
  });

  test("chat renders every fold as plain `fold`: the lens classes are the wiki reader's only", () => {
    // The chat sanitizer drops a class attribute holding any token it does not
    // allow, so a lens class here would strip the fold's styling in chat.
    for (const src of [
      '<Fold title="Handoff — 08.10">\n\nx\n\n</Fold>',
      '<Fold title="Log" for="dev">\n\nx\n\n</Fold>',
      '<Fold title="Log" for="agent">\n\nx\n\n</Fold>',
    ]) {
      expect(formatWebHtml(src)).toContain('<details class="fold">');
    }
  });

  test("an empty title renders `Details`, and a title is escaped", () => {
    expect(formatWebHtml("<Fold>\n\nx\n\n</Fold>")).toContain('<summary><span class="fold-label-default">Details</span></summary>');
    expect(formatWebHtml('<Fold title="a <b> tag">\n\nx\n\n</Fold>')).toContain(
      "<summary>a &lt;b&gt; tag</summary>",
    );
  });
});

describe("formatWebHtml — inline components (Verdict/Pill mid-text)", () => {

  test("inline Pill inner text is escaped (no HTML injection)", () => {
    const out = formatWebHtml("tag <Pill tone=\"rec\"><img src=x onerror=alert(1)></Pill> here");
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
    expect(out).toContain('<span class="pill pill-rec">');
  });
});

// Backtick runs pair by CommonMark's exact-N rule — the grammar the fact-check strip
// (`factProtectedRegions`) uses, so the renderer and the strip agree on what is code.
describe("formatWebHtml — inline code-span runs", () => {
  // A double-backtick span quoting a <Fact> tag — the shape main split into two spans.
  const FACT_QUOTE = "**Example.** The draft reads `` `<Fact n=\"2\" v=\"bad\">ships 2.1M units</Fact>` `` and the `#fc-claim-2` card disagrees.";
  // The #588 repro: a double-backtick span quoting an indented fence opener.
  const FENCE_QUOTE = "Shape: ``   ```bash          →  <ol><li>Step</li></ol>`` is the output.";
  const UNMATCHED = "a ``` b `c`";

  test("a double-backtick span around a <Fact> is one code span, not a live mark", () => {
    const html = formatWebHtml(FACT_QUOTE);
    expect(html).toContain(
      "<code>`&lt;Fact n=&quot;2&quot; v=&quot;bad&quot;&gt;ships 2.1M units&lt;/Fact&gt;`</code>",
    );
    expect(html).not.toContain("fc-mark");
  });

  test("a double-backtick span may hold a triple-backtick run", () => {
    expect(formatWebHtml(FENCE_QUOTE)).toBe(
      "Shape: <code>   ```bash          →  &lt;ol&gt;&lt;li&gt;Step&lt;/li&gt;&lt;/ol&gt;</code> is the output.",
    );
  });

  test("renderer marks a <Fact> exactly when the strip counts it", () => {
    const live = 'x ``` y <Fact n="1" v="bad">z</Fact> `c`';
    for (const input of [FACT_QUOTE, FENCE_QUOTE, UNMATCHED, live]) {
      const marked = formatWebHtml(input).includes("fc-mark");
      expect({ input, marked }).toEqual({ input, marked: countFactWrappers(input) > 0 });
    }
    expect(countFactWrappers(live)).toBe(1);
  });
});

describe("post-passes (architecture review 2026-11-16, A2)", () => {
  test("F53: a link's href is never re-read by the emphasis or code passes, in both branches", () => {
    const html = formatWebHtml("see [x](https://example.com/**b**_e_/file.ts:12) and [y](#frag_a_b_) end");
    expect(html).toContain('<a href="https://example.com/**b**_e_/file.ts:12" target="_blank" rel="noopener">x</a>');
    expect(html).toContain('<a href="#frag_a_b_">y</a>');
    // The label still takes emphasis.
    expect(formatWebHtml("[**b** _e_](https://example.com/a)")).toBe('<a href="https://example.com/a" target="_blank" rel="noopener"><strong>b</strong> <em>e</em></a>');
    // A code span or an inline component in the URL makes no link: the text stays as written.
    expect(formatWebHtml("see [x](https://e.com/`c`/d)")).toBe("see [x](https://e.com/<code>c</code>/d)");
    expect(formatWebHtml('[x](#a<Pill tone="good">p</Pill>)')).not.toContain("<a ");
  });

  test("F29: only an exact placeholder in a URL blocks the link, not a caller sentinel then a raw U+0001", () => {
    const html = formatWebHtml("[l](https://ex.com/\x00WIKIPAGELINK0\x00\x01x)", { wikiLinkTexts: ["Page"] });
    expect(html.match(/<a href="https:\/\/ex\.com\//g)?.length).toBe(1);
  });

  test("F54: blank lines inside fenced code survive", () => {
    expect(formatWebHtml("```\na\n\n\n\nb\n```")).toBe("<pre><code>a\n\n\n\nb</code></pre>");
    // Prose around it still folds.
    expect(formatWebHtml("a\n\n\n\nb")).toBe("a\n\nb");
  });

  test("F29: a marker word between two sentinels forges no third", () => {
    expect(formatWebHtml("<Pill>p</Pill>INLINE0`c`")).toBe('<span class="pill">p</span>INLINE0<code>c</code>');
  });

  test("a Query id holding a wikilink puts no link inside the id's anchor", () => {
    const html = formatWebHtml('<Query id="\x00WIKIPAGELINK0\x00">\n\nx\n\n</Query>', { wikiLinkTexts: ["Page"] });
    expect(html).toContain('<a class="query-id" href="#page">Page</a>');
  });
});

describe("post-passes, fix round 1 batch 2 (A2)", () => {
  const opts = { reader: true, readerShapes: true };
  test("a table stands in a box it can slide in, in the reader alone", () => {
    const table = "| A | B |\n|---|---|\n| 1 | two |";
    expect(formatWebHtml(table, opts)).toMatch(/^<div class="table-box"><table>.*<\/table><\/div>$/s);
    expect(formatWebHtml(table)).toMatch(/^<table>/);
  });
  test("F53: an angle-bracket link whose URL holds a code span shows what was written, never [url](url)", () => {
    expect(formatWebHtml("<https://e.com/`c`>")).toBe("&lt;https://e.com/<code>c</code>&gt;");
    expect(formatWebHtml("<https://e.com/x#`a_b`|l>")).toBe("&lt;https://e.com/x#<code>a_b</code>|l&gt;");
    // A plain one still links.
    expect(formatWebHtml("<https://e.com/x>")).toBe('<a href="https://e.com/x" target="_blank" rel="noopener">https://e.com/x</a>');
  });

  // Restored after #948: the only pin on the `#fragment` branch's parking. The
  // https case above has no `_x_` the emphasis regex can reach after `#`.
  test("F53: a #fragment href is parked from the emphasis pass", () => {
    const html = formatWebHtml("[l](#_x_) and [m](#**y**)");
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]!);
    expect(hrefs).toEqual(["#_x_", "#**y**"]);
  });
});
