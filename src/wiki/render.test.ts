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

  test("html in page content is escaped, markdown is rendered", () => {
    const html = renderWikiHtml("# Title\n\n<script>alert(1)</script> and **bold**", resolve);
    expect(html).not.toContain("<script>alert(1)");
    expect(html).toContain("<strong>bold</strong>");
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

    test("<Diff> renders code with NO <code> tag at all", () => {
      // The regression the rendered-HTML rework injected and the markdown-side
      // scanner had right: `<Diff>` emits `<div class="diff-line …">` per line,
      // so a `<code>`-only scan reported no code and the link came back live.
      // `<Diff>` is live in mimir today.
      const html = renderWikiHtml("<Diff>\n\n```diff\n-old [[Claude Code]]\n+new\n```\n\n</Diff>", resolve);
      expect(html).toContain('<div class="diff-line diff-del">-old [[Claude Code]]</div>');
      expect(html).not.toContain("wiki-link");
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

describe("line-reference chips", () => {
  test("only one of more than 28 characters may break over two lines", () => {
    const ref = (length: number) => `${"L".repeat(length - "ate.kt:12-140".length)}ate.kt:12-140`;
    const drawn = (length: number) => renderWikiHtml(`See \`${ref(length)}\`.`, resolve);
    expect(drawn(28)).toContain(`<code class="code-ref">${ref(28)}</code>`);
    expect(drawn(29)).toContain(`<code class="code-ref code-ref-long">${ref(29)}</code>`);
  });
});

describe("paragraphGaps", () => {

  test("a blank line inside a fenced block keeps its bytes", () => {
    const html = renderWikiHtml("intro\n\n```mermaid\nflowchart LR\n  A --> B\n\n  B --> C\n```\n\nafter\n\nmore", resolve);
    expect(stripTokenSpans(html)).toContain("A --&gt; B\n\n  B --&gt; C");
    expect(html).toContain("after<br><br>more");
  });
});

describe("readerPayload (the lens switch's page inputs)", () => {
  const cfg = (extra: Record<string, unknown>) =>
    ({ typeMap: {}, typeLabels: {}, include: [], titleFrom: [], defaultType: "", folderLabels: {}, project: null, ...extra }) as never;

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
});
