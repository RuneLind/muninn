import { test, expect, describe } from "bun:test";
import { listingLensFields, paragraphGaps, readerBodyLines, readerPayload, renderWikiHtml, stripFrontmatter } from "./render.ts";
import { stripSentinelLines } from "./decision-text.ts";
import { withoutSentinelDelimiters } from "../format/markdown-core.ts";
import { parseWikiDefaultLens } from "../format/reader-lens.ts";
import type { WikiPageMeta } from "./store.ts";
import { stripTokenSpans } from "../test/highlighted-code.ts";
import { locateSection } from "./walkthrough.ts";

const page = (name: string): WikiPageMeta => ({
  name,
  title: name,
  type: "concept",
  domain: "ai",
  tags: [],
  aliases: [],
  relPath: `concepts/${name}.md`,
});

const resolve = (target: string) =>
  target.toLowerCase() === "claude code" ? page("Claude Code") : undefined;

describe("stripFrontmatter", () => {
  test("removes the leading fence block only", () => {
    expect(stripFrontmatter("---\ntype: x\n---\n\n# Hi\n---\nrule")).toBe("\n# Hi\n---\nrule");
    expect(stripFrontmatter("# No fence")).toBe("# No fence");
  });
});

describe("renderWikiHtml", () => {
  test("resolved wikilinks become internal anchors", () => {
    const html = renderWikiHtml("See [[Claude Code]] for details.", resolve);
    expect(html).toContain('href="/wiki?relPath=concepts%2FClaude%20Code.md"');
    expect(html).toContain('data-wiki-page="Claude Code"');
    expect(html).toContain(">Claude Code</a>");
  });

  test("labeled wikilinks use the label as anchor text", () => {
    const html = renderWikiHtml("Per [[Claude Code|CC]].", resolve);
    expect(html).toContain(">CC</a>");
  });

  test("a wikilink with #anchor resolves the page and carries the anchor", () => {
    const html = renderWikiHtml("Se [[Claude Code#alpha-r11|R11]] og [[Claude Code#Kjøre plan]].", resolve, { wiki: "kw" });
    expect(html).toContain(
      '<a href="/wiki?wiki=kw&relPath=concepts%2FClaude%20Code.md#alpha-r11" class="wiki-link" data-wiki-page="Claude Code" data-relpath="concepts/Claude Code.md" data-anchor="alpha-r11">R11</a>',
    );
    expect(html).toContain('href="/wiki?wiki=kw&relPath=concepts%2FClaude%20Code.md#Kj%C3%B8re%20plan"');
    expect(html).toContain('data-anchor="Kjøre plan">Claude Code#Kjøre plan</a>');
    expect(html).not.toContain("wiki-link-missing");
  });

  test("the anchor goes on as written: the reader resolves it against the page's ids", () => {
    // Exact ids that are no slug (`-next-steps`, `qcard-o1.2`) and source text alike.
    const html = renderWikiHtml("[[Claude Code#-next-steps|a]] [[Claude Code#qcard-o1.2|b]] [[Claude Code#Alpha-R11|c]]", resolve);
    expect(html).toContain('relPath=concepts%2FClaude%20Code.md#-next-steps" class="wiki-link"');
    expect(html).toContain('data-anchor="-next-steps">a</a>');
    expect(html).toContain('data-anchor="qcard-o1.2">b</a>');
    expect(html).toContain('data-anchor="Alpha-R11">c</a>');
  });

  test("a missing page's title names the page part alone", () => {
    expect(renderWikiHtml("[[Nope#x]]", resolve)).toContain('title="No page named Nope"');
  });

  test("in a pipe table, a missing page's title carries no backslash", () => {
    const html = renderWikiHtml("| a |\n|---|\n| [[Nope\\|x]] |\n", resolve);
    expect(html).toContain('<span class="wiki-link-missing" title="No page named Nope">x</span>');
  });

  test("in a pipe table, the escaped pipe's backslash stays out of the page and the anchor", () => {
    const html = renderWikiHtml("| a | b |\n|---|---|\n| [[Claude Code#r1\\|R1]] | [[Claude Code\\|CC]] |\n", resolve);
    expect(html).toContain('relPath=concepts%2FClaude%20Code.md#r1" class="wiki-link"');
    expect(html).toContain('data-anchor="r1">R1</a>');
    expect(html).toContain(">CC</a>");
    expect(html).not.toContain("wiki-link-missing");
  });

  test("a backslash anywhere in the target goes, as wikilinkTarget drops it", () => {
    const html = renderWikiHtml("[[Claude\\ Code#a\\_b|x]]", resolve);
    expect(html).toContain('data-relpath="concepts/Claude Code.md" data-anchor="a_b">x</a>');
  });

  test("a wikilink with an empty #, or a bare [[#x]], carries no anchor", () => {
    const html = renderWikiHtml("[[Claude Code#]] og [[#x]]", resolve);
    expect(html).toContain('href="/wiki?relPath=concepts%2FClaude%20Code.md" class="wiki-link"');
    expect(html).not.toContain("data-anchor");
    expect(html).toContain('class="wiki-link-missing"');
  });

  test("unresolved wikilinks render as muted spans, not anchors", () => {
    const html = renderWikiHtml("See [[Nonexistent Page]].", resolve);
    expect(html).toContain('class="wiki-link-missing"');
    expect(html).not.toContain("Nonexistent Page</a>");
  });

  test("a dangling [[ never merges two lines into one missing-link span", () => {
    // The reader is where the missing `\n` exclusion was VISIBLE: an index.md
    // entry truncated mid-link paired with the NEXT entry's `]]`, so both lines
    // rendered as one `wiki-link-missing` span and the second entry's real link
    // disappeared from the page.
    const html = renderWikiHtml(
      ["- [[Claude Code]] — a summary cut at [[Some Long", "- [[Claude Code]] — the next entry."].join("\n"),
      resolve,
    );
    // The second entry still resolves to a real anchor.
    expect(html.match(/data-wiki-page="Claude Code"/g)?.length).toBe(2);
    expect(html).not.toContain("Some Long\n");
  });

  test("wikilinks survive inside headings, lists, and bold text", () => {
    const html = renderWikiHtml(
      "## About [[Claude Code]]\n\n- item with [[Claude Code|CC]]\n\n**bold [[Claude Code]]**",
      resolve,
    );
    const matches = html.match(/class="wiki-link"/g) ?? [];
    expect(matches.length).toBe(3);
  });

  test("stripTitle drops a leading H1 matching the title, keeps others", () => {
    const stripped = renderWikiHtml("# Claude Code\n\nBody text.", resolve, {
      stripTitle: "Claude Code",
    });
    expect(stripped).not.toContain("Claude Code</h2>");
    expect(stripped).toContain("Body text.");
    const kept = renderWikiHtml("# Wiki Index\n\nBody.", resolve, { stripTitle: "index" });
    expect(kept).toContain("Wiki Index</h2>");
  });

  test("html in page content is escaped, markdown is rendered", () => {
    const html = renderWikiHtml("# Title\n\n<script>alert(1)</script> and **bold**", resolve);
    expect(html).not.toContain("<script>alert(1)");
    expect(html).toContain("<strong>bold</strong>");
  });

  test("native .mdx body renders: frontmatter stripped, prose + component + code fence + wikilink", () => {
    const mdx = [
      "---",
      'title: "The Drain Saga"',
      "tags: [muninn, tracing]",
      "---",
      "",
      "# The Drain Saga",
      "",
      "Intro prose about draining. See [[Claude Code]] for the harness.",
      "",
      '<Callout tone="warn" title="Heads up">',
      "A drain can stall. Watch the **heartbeat**.",
      "</Callout>",
      "",
      "```ts",
      "const drain = true;",
      "```",
    ].join("\n");
    const html = renderWikiHtml(mdx, resolve, { stripTitle: "The Drain Saga" });

    // Frontmatter fence never renders as an <hr>/text.
    expect(html).not.toContain("title: &quot;The Drain Saga");
    expect(html).not.toContain("tags: [muninn");
    // The leading H1 matching the title is stripped by stripTitle.
    expect(html).not.toContain("The Drain Saga</h2>");
    // Prose + resolved wikilink (inside prose).
    expect(html).toContain("Intro prose about draining.");
    expect(html).toContain('data-wiki-page="Claude Code"');
    // Component from the shared AST renders as a Callout (not escaped text).
    expect(html).toContain('class="callout callout-warn"');
    expect(html).toContain("Heads up");
    expect(html).toContain("<strong>heartbeat</strong>");
    // Code fence renders as a code block, unescaped tag text.
    expect(html).toContain('<pre><code class="language-ts">');
    expect(stripTokenSpans(html)).toContain("const drain = true;");
  });

  test("wikilinks inside a component body resolve to internal anchors", () => {
    const mdx = ['<Callout tone="info">', "Nested link to [[Claude Code]].", "</Callout>"].join("\n");
    const html = renderWikiHtml(mdx, resolve);
    expect(html).toContain('class="callout callout-info"');
    expect(html).toContain('href="/wiki?relPath=concepts%2FClaude%20Code.md"');
  });

  test("a Meter inside a native page body renders as a meter component (not escaped text)", () => {
    // Mirrors the Callout body-render pin: the shared AST renders Meter through
    // formatWebHtml, so a wiki page carries the styled bar, not escaped tags.
    const html = renderWikiHtml("Score:\n\n<Meter value=\"4\" max=\"5\" tone=\"good\">Autonomy</Meter>", resolve);
    expect(html).toContain('<div class="meter meter-good">');
    expect(html).toContain('<span class="meter-value">4/5</span>');
    expect(html).not.toContain("&lt;Meter");
  });

  test("an Obsidian [!warning] callout blockquote upgrades to a styled callout", () => {
    const md = "> [!warning] Stale timeline\n> The video's dates are wrong.\n>\n> Trust this page instead.";
    const html = renderWikiHtml(md, resolve);
    expect(html).toContain('class="callout callout-warn"');
    expect(html).toContain('<strong class="callout-title">Stale timeline</strong>');
    expect(html).toContain("The video's dates are wrong.");
    expect(html).toContain("Trust this page instead.");
    expect(html).not.toContain("[!warning]");
    expect(html).not.toContain("<blockquote>");
  });

  test("a bare [!note] with no title falls back to the type name; ordinary blockquotes untouched", () => {
    const html = renderWikiHtml("> [!note]\n> Just a note body.", resolve);
    expect(html).toContain('class="callout callout-info"');
    expect(html).toContain('<strong class="callout-title callout-title-default">Note</strong>');

    const plain = renderWikiHtml("> Just a regular quote.", resolve);
    expect(plain).toContain("<blockquote>Just a regular quote.</blockquote>");
  });

  test("callout bodies keep rendered inline markup — wikilinks and bold survive", () => {
    const md = "> [!danger] Broken\n> See [[Claude Code]] and **this**.";
    const html = renderWikiHtml(md, resolve);
    expect(html).toContain('class="callout callout-bad"');
    expect(html).toContain('href="/wiki?relPath=concepts%2FClaude%20Code.md"');
    expect(html).toContain("<strong>this</strong>");
  });

  test("a fact-check sentinel line is stripped; the block between them still renders", () => {
    // The sentinels are internal write markers, never content — but formatWebHtml
    // escapes what it does not recognize, so an unstripped marker showed up as a
    // literal `<!-- factcheck:start -->` line in the reader.
    const md = "Before.\n\n<!-- factcheck:start -->\nInner content.\n<!-- factcheck:end -->\n\nAfter.";
    const html = renderWikiHtml(md, resolve);
    expect(html).not.toContain("factcheck:start");
    expect(html).not.toContain("factcheck:end");
    expect(html).toContain("Inner content.");
    expect(html).toContain("Before.");
    expect(html).toContain("After.");
  });

  test("the strip is LINE-ANCHORED — a marker quoted mid-sentence survives", () => {
    // A page documenting this very feature must still be able to show the marker.
    const html = renderWikiHtml("We write a <!-- factcheck:start --> marker inline here.", resolve);
    expect(html).toContain("factcheck:start");
    expect(html).toContain("marker inline here.");
  });

  test("a sentinel pair indented up to 3 spaces is still stripped", () => {
    const html = renderWikiHtml(
      "Before.\n\n   <!-- factcheck:start -->\nInner.\n   <!-- factcheck:end -->\n\nAfter.",
      resolve,
    );
    expect(html).not.toContain("factcheck:start");
    expect(html).not.toContain("factcheck:end");
    expect(html).toContain("Before.");
    expect(html).toContain("After.");
  });

  test("a marker line owning only PART of its line keeps the marker", () => {
    // Not end-anchored before this: the marker was stripped out of a line whose
    // remainder is real prose, silently editing the sentence.
    const html = renderWikiHtml("<!-- factcheck:start --> real prose follows.", resolve);
    expect(html).toContain("factcheck:start");
    expect(html).toContain("real prose follows.");
  });

  test("markers on their own line INSIDE a code fence survive (documenting the format)", () => {
    const md = [
      "Intro.",
      "",
      "```mdx",
      "<!-- factcheck:start -->",
      "> [!factcheck] Fact check (2026-07-29)",
      "<!-- factcheck:end -->",
      "```",
      "",
      "Outro.",
    ].join("\n");
    const html = renderWikiHtml(md, resolve);
    expect(html).toContain("factcheck:start");
    expect(html).toContain("factcheck:end");
    expect(html).toContain("[!factcheck] Fact check (2026-07-29)");
    expect(html).toContain("Intro.");
    expect(html).toContain("Outro.");
  });

  test("a ```mermaid fence renders as a plain code block (muninn has no mermaid renderer)", () => {
    const html = renderWikiHtml("```mermaid\ngraph TD; A-->B;\n```", resolve);
    // v1: no diagram rendering — the fence degrades to a labeled code block.
    expect(html).toContain('<pre><code class="language-mermaid">');
    expect(html).toContain("graph TD; A--&gt;B;");
  });
});

describe("wikilink href", () => {
  const meta = (name: string, relPath: string) =>
    ({ name, title: name, relPath, type: "concept", domain: "ai", tags: [], aliases: [] }) as never;

  test("with a wiki name, the href is the collision-proof relPath URL", () => {
    // A middle-click / "open in new tab" is the ONE path that uses the href, and
    // it used to drop the `?wiki=` param entirely AND re-resolve the stem — so on
    // a non-default wiki it opened jarvis, and on a wiki with same-stem pages it
    // opened the wrong page there.
    const html = renderWikiHtml(
      "See [[architecture]].",
      () => meta("architecture", "projects/yggdrasil/architecture.md"),
      { wiki: "mimir" },
    );
    expect(html).toContain(
      'href="/wiki?wiki=mimir&relPath=projects%2Fyggdrasil%2Farchitecture.md"',
    );
    // The data attrs the in-page delegate reads are untouched.
    expect(html).toContain('data-wiki-page="architecture"');
    expect(html).toContain('data-relpath="projects/yggdrasil/architecture.md"');
  });

  test("with no wiki name, the href still carries the relPath (default wiki)", () => {
    const html = renderWikiHtml("See [[architecture]].", () =>
      meta("architecture", "projects/yggdrasil/architecture.md"),
    );
    expect(html).toContain('href="/wiki?relPath=projects%2Fyggdrasil%2Farchitecture.md"');
  });
});


/**
 * Same regression as `ask-render.test.ts`'s, through the wikilink sentinel.
 *
 * `renderWikiHtml` parks a `[[wikilink]]` as a \u0000-delimited sentinel BEFORE
 * `formatWebHtml` and restores it over the rendered HTML. It used to do so
 * INSIDE fences too — the bug the sibling describe-block below now pins as
 * fixed — and the highlighter's C-family capitalized-identifier rule matched
 * `WIKIPAGELINK0` and SPLIT the sentinel, so the restore missed and a raw U+0000
 * was SERVED.
 *
 * The assertion is PARITY between a highlighted fence and an unhighlighted one,
 * which is the property that has to hold whatever the parking pass decides: the
 * tokenizer must be transparent to the sentinel machinery. It deliberately does
 * not assert WHAT the fence contains — that is the sibling block's job.
 */
test("a wikilink-shaped literal in a fence renders the same highlighted or not", () => {
  const body = "const m = [[1,2,3]];";
  const highlighted = renderWikiHtml("```ts" + "\n" + body + "\n```", () => undefined);
  const plain = renderWikiHtml("```html" + "\n" + body + "\n```", () => undefined);

  // No raw \u0000 and no leaked sentinel word ever reaches the served HTML.
  for (const html of [highlighted, plain]) {
    expect(html).not.toContain("\u0000");
    expect(html).not.toContain("WIKIPAGELINK");
  }

  // Strip the token spans and the two are the same document apart from the
  // language class — i.e. the tokenizer is transparent to the sentinel machinery.
  expect(stripTokenSpans(highlighted).replace('language-ts', "LANG")).toBe(
    plain.replace('language-html', "LANG"),
  );
  // …and the fence is the source, byte for byte, on both.
  expect(stripTokenSpans(highlighted)).toContain(body);
});

describe("renderWikiHtml: a wikilink inside code is CODE", () => {
  // The acceptance for the whole guard, stated once: a fence's text must equal
  // the bytes on disk. Both halves are asserted, because only the RESOLVABLE one
  // distinguishes a real fix from "the dead wiki-link-missing span went away".
  //
  // Why it matters beyond looks: `code.textContent` is what #494's Copy button
  // hands the reader, what `wiki-mermaid.ts` reads to build a diagram, and what
  // the fact-check evidence card clones. A substituted link there is silently
  // altered source, one click from someone's editor.
  const fenceText = (html: string) =>
    stripTokenSpans(html).replace(/^[\s\S]*?<code[^>]*>/, "").replace(/<\/code>[\s\S]*$/, "");

  test("a RESOLVABLE target stays literal — no anchor, brackets intact", () => {
    const source = "// see [[Claude Code]]";
    const html = renderWikiHtml("```ts\n" + source + "\n```", resolve);
    expect(html).not.toContain("wiki-link");
    expect(fenceText(html)).toBe(source);
  });

  test("an UNRESOLVABLE target stays literal too — an array literal is not a dead link", () => {
    const source = "const m = [[1,2,3]];";
    const html = renderWikiHtml("```ts\n" + source + "\n```", resolve);
    expect(html).not.toContain("wiki-link-missing");
    expect(fenceText(html)).toBe(source);
  });

  test("an INLINE code span is protected too — the majority of real cases", () => {
    // Measured over mimir + the jarvis wiki: 522 of the 1495 wikilinks inside
    // code are in inline spans, and in the jarvis wiki they are 99% of them.
    const html = renderWikiHtml("Write `[[Claude Code]]` to link it.", resolve);
    expect(html).toContain("<code>[[Claude Code]]</code>");
    expect(html).not.toContain("wiki-link");
  });

  test("prose on the same page is UNAFFECTED — the guard is not a kill switch", () => {
    const html = renderWikiHtml(
      "See [[Claude Code]].\n\n```ts\n// [[Claude Code]]\n```\n\nAnd [[Claude Code]] again.",
      resolve,
    );
    expect(html.match(/class="wiki-link"/g)?.length).toBe(2);
    expect(stripTokenSpans(html)).toContain("// [[Claude Code]]");
  });

  test("a ~~~ block is prose here, so a link inside it still resolves", () => {
    // The reason the code regions are derived from THIS renderer's regexes and
    // not from a CommonMark walk: formatWebHtml does not treat ~~~ as a fence,
    // so skipping it would delete a link the reader can see working today.
    const html = renderWikiHtml("~~~\n[[Claude Code]]\n~~~", resolve);
    expect(html).toContain('class="wiki-link"');
  });

  test("a fence inside a component is still code", () => {
    const html = renderWikiHtml(
      '<Callout tone="info" title="t">\n\n```ts\n// [[Claude Code]]\n```\n\n</Callout>',
      resolve,
    );
    expect(html).toContain('class="callout callout-info"');
    expect(html).not.toContain("wiki-link");
    expect(stripTokenSpans(html)).toContain("// [[Claude Code]]");
  });

  /**
   * The four inputs a markdown-side fence scanner got wrong, kept as regression
   * tests because they are what moved this decision onto the RENDERED HTML.
   * Each one was measured against the shipped renderer before the rework.
   */
  describe("inputs a markdown-side scanner could not get right", () => {
    test("CRLF: `parseBlocks` normalizes \\r\\n, so a raw-body scan finds no fence at all", () => {
      const html = renderWikiHtml("t\r\n\r\n```ts\r\n// [[Claude Code]]\r\n```\r\n", resolve);
      expect(html).not.toContain("wiki-link");
      expect(stripTokenSpans(html)).toContain("// [[Claude Code]]");
    });

    test("a backtick inside a wikilink TARGET shifts inline-code parity", () => {
      // Parking `[[x`y]]` REMOVES a backtick, so every later backtick on the line
      // re-pairs one position over and an inline span appears that a scan of the
      // unparked body never saw — with a sentinel inside it.
      const html = renderWikiHtml("[[x`y]] `A [[Claude Code]] B` end", resolve);
      expect(html).toContain("<code>A [[Claude Code]] B</code>");
      expect(html).not.toContain('<code>A <a');
    });

    test("…and inside a LABEL, which the same parking removes", () => {
      const html = renderWikiHtml("[[a|b`c]] `A [[Claude Code]] B` end", resolve);
      expect(html).toContain("<code>A [[Claude Code]] B</code>");
    });

    test("the same parity shift read backwards must NOT de-link prose", () => {
      // The over-skip direction: a scanner that thought the later link was inside
      // code stopped parking it, and a working prose link rendered as brackets.
      const html = renderWikiHtml("[[a`b]] X [[Claude Code]] Y `d`", resolve);
      expect(html).toContain('class="wiki-link"');
      expect(html).toContain("<code>d</code>");
    });

    test("<Diff> renders code with NO <code> tag at all", () => {
      // The regression the rendered-HTML rework injected and the markdown-side
      // scanner had right: `<Diff>` emits `<div class="diff-line …">` per line,
      // so a `<code>`-only scan reported no code and the link came back live.
      // `<Diff>` is live in mimir today.
      const html = renderWikiHtml("<Diff>\n\n```diff\n-old [[Claude Code]]\n+new\n```\n\n</Diff>", resolve);
      expect(html).toContain('<div class="diff-line diff-del">-old [[Claude Code]]</div>');
      expect(html).not.toContain("wiki-link");
    });

    test("<FileRef> NESTS <code>, so the outer region must not close at the inner", () => {
      // FileRef wraps already-rendered children, so a backtick span inside it is
      // a `<code>` inside a `<code>`. Pairing with the NEXT close ended the outer
      // region early and left the rest of the FileRef outside every region.
      const html = renderWikiHtml("<FileRef>`a` [[Claude Code]] `b`</FileRef>", resolve);
      expect(html).toBe('<code class="fileref"><code>a</code> [[Claude Code]] <code>b</code></code>');
    });

    test("a line SHAPED like a fence delimiter that is prose, and pairs backticks", () => {
      // Neither line here opens a fence: the first does not start with the run,
      // and the third's info string holds a backtick (CommonMark). So the third
      // line stays PROSE, its unmatched ``` stays literal, its two single
      // backticks pair into an inline span, and the sentinel lands inside it —
      // while a line-wise scan of the markdown reads that same line as a
      // delimiter and gets the region wrong. The rendered output is what settles
      // it, which is the whole point of this seam.
      const html = renderWikiHtml("a ` ```\ncode\n``` ` [[Claude Code]] ` b", resolve);
      expect(html).toContain("``` <code>[[Claude Code]]</code> b");
      expect(html).not.toContain("wiki-link");
      // Both inputs diverge from CommonMark, which pairs line 1's backtick with
      // line 3's first one across the soft break; spans are per line here. A
      // paragraph-scoped follow-up flips BOTH assertions.
      const crossLine = renderWikiHtml("a ` ```\ncode\n``` [[Claude Code]] ` b", resolve);
      expect(crossLine).toContain('``` <a href="/wiki?relPath=concepts%2FClaude%20Code.md" class="wiki-link"');
    });
  });

  test("a fence whose INFO STRING holds a wikilink is still an ordinary fence", () => {
    // Two rounds of review landed on this line, in opposite directions, so the
    // contract is written out. Everything in an info string past the lang token
    // is DISCARDED — CommonMark says so and every renderer does it, which is
    // also what ```` ```ts title="x" ```` gets. A parked wikilink sentinel there
    // goes with it, so the link is not rendered. That is a real loss of one
    // malformed line, and it is the SMALL loss: round 1 tried to rescue it by
    // refusing the opener, and refusing left the fence's CLOSING delimiter in
    // the stream as a fresh opener that swallowed the following prose and the
    // next code block whole. This asserts the swallowing cannot come back.
    const html = renderWikiHtml(
      "```bash [[Claude Code]]\nx = 1\n```\n\nafter\n\n```js\nreal();\n```",
      resolve,
    );
    expect(html.match(/<pre>/g) ?? []).toHaveLength(2);
    expect(html).toContain('<code class="language-bash">');
    expect(html).toContain('<code class="language-js">');
    expect(html).toContain("after");
    expect(html).not.toContain("\u0000");
    // The prose between the fences is NOT inside either of them.
    expect(html.slice(html.indexOf("</pre>"), html.lastIndexOf("<pre>"))).toContain("after");
  });

  test("a wikilink in a fence BODY is still code, whatever the info string says", () => {
    // The #496 invariant, re-pinned from the side round 1 broke: when the fence
    // above it stopped being a fence, this body stopped being code and the
    // wikilink in it became a live anchor.
    const html = renderWikiHtml(
      "```bash [[Claude Code]]\nsee [[Claude Code]]\n```",
      resolve,
    );
    expect(html).not.toContain("wiki-link");
    expect(html).toContain("[[Claude Code]]");
  });

  test("nothing leaks: no sentinel and no raw NUL reach the page", () => {
    const html = renderWikiHtml(
      "[[Claude Code]]\n\n```ts\nconst m = [[1,2,3]];\n```\n\n`[[Claude Code]]`",
      resolve,
    );
    expect(html).not.toContain("\u0000");
    expect(html).not.toContain("WIKIPAGELINK");
  });
});

describe("paragraphGaps", () => {
  test("two prose paragraphs get a visible gap; a block boundary does not double up", () => {
    const html = renderWikiHtml("para one\n\npara two\n\n### H\n\npara three", resolve);
    expect(html).toContain("para one<br><br>para two");
    expect(html).toContain("para two\n<h4>H</h4>\npara three");
    expect(html).not.toContain("\n\n");
  });

  test("a blank line inside a fenced block keeps its bytes", () => {
    const html = renderWikiHtml("intro\n\n```mermaid\nflowchart LR\n  A --> B\n\n  B --> C\n```\n\nafter\n\nmore", resolve);
    expect(stripTokenSpans(html)).toContain("A --&gt; B\n\n  B --&gt; C");
    expect(html).toContain("after<br><br>more");
  });

  test("no gap between two folds, or between prose and a block that follows", () => {
    const html = renderWikiHtml(
      '<Fold title="A">\n\n## A\n\na\n\n</Fold>\n\n<Fold title="B">\n\n## B\n\nb\n\n</Fold>\n\nintro\n\n<Embed src="./x.html" title="X" />\n\n- item\n\ntail',
      resolve,
    );
    expect(html).toContain("</details>\n<details");
    expect(html).not.toContain("</details><br><br>");
    expect(html).not.toContain("<br><br><details");
    expect(html).not.toContain("<br><br><figure");
    expect(html).not.toContain("<br><br><ul");
    expect(html).not.toContain("</ul><br><br>");
  });

  test("no gap before a block CLOSE either: a component body ending in a blank line", () => {
    // Two blank lines before the close: one is trimmed by the formatter, two survive as `\n\n`
    // (measured on plans/huginn-nav-approval-privacy-gate.mdx, which is authored that way).
    const html = renderWikiHtml('<Callout type="info">\n\nfirst\n\nlast\n\n\n</Callout>\n\ntail', resolve);
    expect(html).toContain("first<br><br>last");
    expect(html).not.toMatch(/<br><br>\s*<\/div>/);
  });

  test("a close tag after leading whitespace is still seen through the window", () => {
    // Three spaces before the longest close tag: 16 chars after the blank line, over the
    // old 14-char window and inside the 20-char one.
    expect(paragraphGaps("x\n\n   </blockquote>")).toBe("x\n   </blockquote>");
  });

  test("paragraphs inside a fold body get the gap too", () => {
    const html = renderWikiHtml('<Fold title="X">\n\n## X\n\npara a\n\npara b\n\n</Fold>', resolve);
    expect(html).toContain("para a<br><br>para b");
  });
});

describe("renderWikiHtml — double-backtick code spans", () => {
  test("a backticked <Fact> on a page stays code, and a wikilink beside it stays live", () => {
    const html = renderWikiHtml(
      'The prose gets `` `<Fact n="2" v="bad">ships 2.1M units</Fact>` `` — see [[Claude Code]].',
      resolve,
    );
    expect(html).toContain("<code>`&lt;Fact n=&quot;2&quot; v=&quot;bad&quot;&gt;ships 2.1M units&lt;/Fact&gt;`</code>");
    expect(html).not.toContain("fc-mark");
    expect(html).toContain('data-wiki-page="Claude Code"');
  });
});

describe("readerPayload (the lens switch's page inputs)", () => {
  const cfg = (extra: Record<string, unknown>) =>
    ({ typeMap: {}, typeLabels: {}, include: [], titleFrom: [], defaultType: "", folderLabels: {}, project: null, ...extra }) as never;
  test("trackerProjects: every configured project once, absent without trackers (PR 4)", () => {
    const trackers = [{ projects: ["MELOSYS", "TEAM"] }, { projects: ["MELOSYS"] }];
    expect(readerPayload("kode", cfg({ trackers }), undefined).trackerProjects).toEqual(["MELOSYS", "TEAM"]);
    expect("trackerProjects" in readerPayload("kode", cfg({}), undefined)).toBe(false);
  });

  test("mentions and keyKinds (Discuss v2 PR 5): the route flag for an admin; the validated kinds, absent without any", () => {
    const admin = { roles: [], admin: true };
    const keys = [{ name: "case", pattern: "MEL-\\d+", whole: /^(?:MEL-\d+)$/u }];
    const p = readerPayload("kode", cfg({ keys }), undefined, admin, false, false, false, true);
    expect(p.mentions).toBe(true);
    expect(p.keyKinds).toEqual([{ name: "case", pattern: "MEL-\\d+" }]);
    expect(readerPayload("kode", cfg({ keys }), undefined, { roles: [], admin: false }, false, false, false, true).mentions).toBe(false);
    expect(readerPayload("kode", cfg({}), undefined, admin, false, false, false, false).mentions).toBe(false);
    expect("keyKinds" in readerPayload("kode", cfg({}), undefined, admin)).toBe(false);
  });

  test("the listing carries the same defaultLens and language as the page payload (the rail's lens, effort-headings D5)", () => {
    const inst = parseWikiDefaultLens("felles=overview");
    for (const [wiki, c] of [["felles", cfg({ defaultLens: "all", language: "no" })], ["kode", cfg({ defaultLens: "overview" })], ["kode", cfg({})]] as const) {
      const page = readerPayload(wiki, c, inst);
      expect(listingLensFields(wiki, c, inst)).toEqual({ defaultLens: page.defaultLens, language: page.language });
    }
    expect(listingLensFields("kode", cfg({}), inst)).toEqual({ defaultLens: null, language: "en" });
  });

  test("WIKI_DEFAULT_LENS beats the file's defaultLens; Agent is offered nowhere yet", () => {
    const inst = parseWikiDefaultLens("felles=overview");
    expect(readerPayload("felles", cfg({ defaultLens: "all", language: "no" }), inst)).toEqual({
      language: "no",
      idLabels: {},
      defaultLens: "overview",
      agentLens: false,
      roles: { keys: [], viewer: [], preview: false },
      discussHandoff: false,
      discussAgent: false,
      mentions: false,
    });
    expect(readerPayload("kode", cfg({ defaultLens: "all" }), inst).defaultLens).toBe("all");
    expect(readerPayload(undefined, null, undefined)).toEqual({
      language: "en",
      idLabels: {},
      defaultLens: null,
      agentLens: false,
      roles: { keys: [], viewer: [], preview: false },
      discussHandoff: false,
      discussAgent: false,
      mentions: false,
    });
  });

  test("roles: the wiki's roleKeys, the viewer's group keys and the admin's preview flag", () => {
    expect(readerPayload("kode", cfg({ roleKeys: ["fag", "utvikler"] }), undefined, { roles: ["fag"], admin: true }).roles).toEqual({
      keys: ["fag", "utvikler"],
      viewer: ["fag"],
      preview: true,
    });
  });
});

describe("renderWikiHtml on a long line of `[` (architecture review 2026-11-16, A4 fix round 1)", () => {
  // Measured before the linear wikilink matcher: 3,722 ms for 64k `[`, 1,013 ms for `[[a ` × 16k.
  test("64k `[` and 64k chars of `[[a ` render in under 250 ms each", () => {
    for (const s of ["[".repeat(65_536), "[[a ".repeat(16_384)]) {
      const t0 = performance.now();
      renderWikiHtml(s, () => undefined);
      expect(performance.now() - t0).toBeLessThan(250);
    }
  });
});

describe("post-passes (architecture review 2026-11-16, A2)", () => {
  const yaml = '- id: "x\\n\\ny"\n  status: "a\\n\\nb"\n- id: "n\\0ul"\n  status: "s\\0t"\n';
  const files = {
    get: (ref: string) =>
      ref.endsWith(".yaml") ? { ok: true as const, text: yaml } : ref.endsWith(".csv") ? { ok: true as const, text: "a\0b,c\x01d\n1,2\n" } : undefined,
  };
  test("F56: a CaseBoard value holding a blank line takes no <br> in an attribute", () => {
    for (const view of ["", ' view="dots"']) {
      const html = renderWikiHtml(`<CaseBoard src="cases.yaml"${view} />\n`, () => undefined, { files, views: true });
      expect(html).not.toMatch(/="[^"]*<br>/);
      expect(html).toContain('title="status: a b"');
    }
  });

  test("F29: a raw U+0001 after a wikilink forges no placeholder sentinel", () => {
    const html = renderWikiHtml("# T\n\nSee [[Claude Code]]INLINE0\u0001 and `c` here.\n", resolve);
    expect(html).toContain('class="wiki-link"');
    expect(html).toContain("INLINE0 and <code>c</code> here.");
    expect(html).not.toContain("WIKIPAGELINK");
    expect(html).not.toMatch(/[\x00\x01]/);
  });

  test("F29: a wikilink then a raw U+0001 in a link's URL keeps the link and no live wikilink", () => {
    const html = renderWikiHtml("# T\n\n[l](https://ex.com/[[Claude Code]]\u0001x)\n", resolve);
    expect(html.match(/<a href="https:\/\/ex\.com\//g)?.length).toBe(1);
    expect(html).not.toContain('class="wiki-link"');
  });

  test("a NUL or U+0001 that reaches a parsed sibling-file value is never served", () => {
    const md = '<CaseBoard src="cases.yaml" />\n\n<Query id="Q-1" csv="q.csv">\n\nx\n\n</Query>\n';
    const html = renderWikiHtml(md, () => undefined, { files, views: true });
    expect(html).not.toContain("\0");
    expect(html).toContain('<th scope="col">ab</th>');
    expect(html).toContain('<th scope="col">cd</th>');
  });

  // Each strip covers one path the other does not reach.
  test("the page-entry strip: a PR ledger label the decision views read carries no U+0001", () => {
    const md = [
      "# Plan", "",
      "<NextMoves>", "", '<Lane kind="you">', "", "1. Run it.", "", "</Lane>", "", "</NextMoves>", "",
      "<DecisionLog>", "", "- **O1** — Which store? Closed 2026-10-01 (D1).", "- **D1** — Use the flat file.", "", "</DecisionLog>", "",
      "**PR ledger.**", "", "| PR | State | Decisions |", "|---|---|---|",
      "| 1 — a\x01b | merged | D1 |", "| 2 — c | open | D1 |", "| 3 — d | open | D1 |", "| 4 — e | planned | D1 |", "",
    ].join("\n");
    const html = renderWikiHtml(md, () => undefined, { views: true });
    expect(html).toContain('title="PR 1 · merged · ab"');
    expect(html).not.toContain("\x01");
  });

  test("readerBody's strip: the Walk-me-through section carries no NUL or U+0001", () => {
    const r = locateSection("# T\n\n## A\n\nx\x01y\x00z\n", { heading: "A", ordinal: 0, count: 1 });
    expect(r).toEqual({ ok: true, section: { level: 2, headingText: "A", markdown: "\nxyz\n" } });
  });
});

// Class-check sweep B, surface 2: a line the render reports in the body's
// numbers (the key scan's skipped middle) is named in the file's. Every
// transform between the file and `readerBody`'s string, crossed: each body
// line holding `MEL-<n>` must map to file line n.
describe("readerBodyLines: each body line's line in the file", () => {
  const FM = { none: [], present: ["---", "title: Big", "a: 1", "b: 2", "---"], empty: ["---", "---"] } as const;
  const H1 = {
    matching: ["# Big"],
    "non-matching": ["# Other"],
    absent: [],
    setext: ["Big", "==="],
    "blank lines, then matching": ["", "", "  # Big"],
  } as const;
  const SENTINEL = { none: "none", "before the keys": "before", "around keys": "around" } as const;
  /** The old `readerBody`, verbatim: the body must not change. */
  const oldReaderBody = (markdown: string, stripTitle?: string) => {
    let body = stripFrontmatter(stripSentinelLines(withoutSentinelDelimiters(markdown)));
    if (stripTitle) {
      const m = body.match(/^\s*#\s+(.+)\n?/);
      if (m && m[1]!.trim().toLowerCase() === stripTitle.trim().toLowerCase()) body = body.slice(m.index! + m[0].length);
    }
    return body;
  };
  for (const [fmName, fm] of Object.entries(FM))
    for (const [h1Name, h1] of Object.entries(H1))
      for (const [sName, sentinel] of Object.entries(SENTINEL))
        for (const eol of ["\n", "\r\n"])
          for (const bom of ["", "\uFEFF"])
            test(`frontmatter ${fmName}, H1 ${h1Name}, sentinel ${sName}, ${eol === "\n" ? "LF" : "CRLF"}${bom ? ", BOM" : ""}`, () => {
              const lines: string[] = [...fm, ...h1, ""];
              const key = () => lines.push(`- MEL-${lines.length + 1} text`);
              key();
              key();
              if (sentinel === "before") lines.push("<!-- factcheck:start -->", "<!-- factcheck:end -->");
              if (sentinel === "around") lines.push("<!-- factcheck:start -->");
              key();
              key();
              if (sentinel === "around") lines.push("<!-- factcheck:end -->");
              key();
              const markdown = bom + lines.join(eol) + eol;
              const { body, fileLine } = readerBodyLines(markdown, "Big");
              expect(body).toBe(oldReaderBody(markdown, "Big"));
              // The transforms do run: the marker lines go, and under LF without a BOM the frontmatter and the matching H1 too.
              if (sentinel !== "none" && eol === "\n") expect(body).not.toContain("factcheck:");
              if (eol === "\n" && !bom && fm.length) expect(body).not.toContain("title: Big");
              if (eol === "\n" && !bom && h1Name.endsWith("matching") && !h1Name.startsWith("non")) expect(body).not.toContain("# Big");
              const got: [number, number][] = [];
              body.split("\n").forEach((line, j) => {
                const m = /MEL-(\d+)/.exec(line);
                if (m) got.push([Number(m[1]), fileLine(j)]);
              });
              expect(got.length).toBe(5);
              for (const [want, at] of got) expect([want, at]).toEqual([want, want]);
              // Every body line maps inside the file, in order.
              const all = body.split("\n").map((_, j) => fileLine(j));
              expect(all.every((n, j) => n >= 1 && n <= markdown.split("\n").length && (j === 0 || n > all[j - 1]!))).toBe(true);
            });
});
