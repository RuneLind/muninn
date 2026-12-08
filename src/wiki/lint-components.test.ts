import { describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as lintComponents from "./lint-components.ts";
import { checkComponents, LINT_MARK_ATTR } from "./lint-components.ts";
import { buildWikiIndex } from "./store.ts";
import { lintWiki } from "./lint.ts";
import { renderWikiHtml } from "./render.ts";
import { countedNextMovesLanes, observeComponentTags, parseBlocks, type ObservedComponentTag } from "../format/markdown-ast.ts";
import { COMPONENT_SPEC } from "../format/component-spec.ts";
import { splitFrontmatter } from "./page-text.ts";
import { stepCheck } from "../format/check-tag.ts";
import { testTempDir } from "../test/temp-dir.ts";

const page = (...lines: string[]) => ["---", "title: X", "---", "", ...lines].join("\n");
const run = (content: string) => checkComponents("plans/x.mdx", content);
/** The reader's render of a page: the HTML the finding must agree with. */
const html = (content: string) => renderWikiHtml(content, () => undefined);
const lines = (content: string) => run(content).map((f) => `${f.line} ${f.message}`);
/** A render that sees one more tag in the marked text than in the plain. */
const disagreeing = (content: string) =>
  renderWikiHtml(content.includes(LINT_MARK_ATTR) ? `${content}\n\n<Verdict value="no"/>` : content, () => undefined);

describe("checkComponents — the plan's acceptance fixture", () => {
  const fixture = page(
    '<Callout tone="success">', // line 5
    "Shipped.",
    "</Callout>",
    "",
    '<Callout type="warning">', // line 9
    "Careful.",
    "</Callout>",
    "",
    '<Verdict value="maybe">Hm</Verdict>', // line 13
    "",
    "<NextMoves>",
    '<Lane kind="You" since="14.10.2026">',
    "- one step",
    "</Lane>",
    "</NextMoves>",
    "",
    'A passage <Fact n="1" v="✅">checked</Fact> here.',
    "",
    "<Verdict>x</Verdict>",
    "",
    "<Callout>",
    "No tone.",
    "</Callout>",
    "",
    'Quoted: `tone="success"`, `<Callout tone="success">` and `<Pill tone="bogus">p</Pill>` in code.',
    "",
    'Prose with a mid-line <Callout tone="success"> tag that renders as text.',
    "",
    '<Callout tone="">',
    "Empty tone.",
    "</Callout>",
  );

  test("each message says what the renderer does", () => {
    const out = html(fixture);
    // success, type=, toneless and tone="" all render info.
    expect(out.match(/class="callout callout-info"/g)?.length).toBe(4);
    expect(out).toContain('class="verdict verdict-yes">Hm<');
    expect(out).toContain('data-kind="you"');
    expect(out).toContain("fc-mark-ok");
    // The backticked tags are code, the mid-line tag is escaped prose.
    expect(out).toContain("<code>&lt;Callout tone=&quot;success&quot;&gt;</code>");
    expect(out).toContain("mid-line &lt;Callout");
  });
});

/** Each review shape, asserted on the renderer's HTML AND on the finding, so
 *  the test proves agreement rather than a model of the renderer. */
describe("checkComponents agrees with the renderer on the review shapes", () => {

  test("a close tag inside backticks leaves the Pill as text: nothing is reported", () => {
    const content = page('a <Pill tone="success">see `</Pill>` only');
    expect(html(content)).toContain("a &lt;Pill tone=&quot;success&quot;&gt;see <code>");
    expect(run(content)).toEqual([]);
  });

  test("a Pill split by a table cell renders as text: nothing is reported", () => {
    const content = page("| a | b |", "|---|---|", '| <Pill tone="success">a|b</Pill> | x |');
    expect(html(content)).toContain("<td>&lt;Pill tone=&quot;success&quot;&gt;a</td>");
    expect(run(content)).toEqual([]);
  });
});

/** A render seam that counts its calls and renders like the reader. */
const counting = () => {
  const seam = Object.assign((content: string) => (seam.calls++, html(content)), { calls: 0 });
  return seam;
};

describe("a page with no tag the check could judge is not rendered", () => {
  test("tags without attributes, prose and a closed tag render nothing; an attribute or a bare Meter does", () => {
    const seam = counting();
    for (const content of [
      page("<Callout>", "x", "</Callout>"),
      page("<Verdict>x</Verdict> and a < b, <Pill/> and <Fold >"),
      page("no tags at all"),
    ]) {
      expect(checkComponents("plans/x.mdx", content, seam)).toEqual([]);
    }
    expect(seam.calls).toBe(0);
    expect(checkComponents("plans/x.mdx", page("<Meter>", "Coverage", "</Meter>"), seam).map((f) => f.message)).toEqual(["Meter has no value; its label renders as plain text"]);
    expect(seam.calls).toBeGreaterThan(0);
    const before = seam.calls;
    expect(checkComponents("plans/x.mdx", page('<Fold\n  title="x">', "y", "</Fold>"), seam)).toEqual([]);
    expect(seam.calls).toBeGreaterThan(before);
  });
});

describe("a repeat call is served from the memo", () => {
  test("the same relPath and content render once; another content or relPath renders again", () => {
    const seam = counting();
    const content = page('<Callout tone="success">', "x", "</Callout>");
    const first = checkComponents("plans/x.mdx", content, seam);
    const calls = seam.calls;
    expect(calls).toBe(2);
    first[0]!.message = "changed by the caller";
    const second = checkComponents("plans/x.mdx", content, seam);
    expect(seam.calls).toBe(calls);
    expect(second.map((f) => [f.line, f.message])).toEqual([[5, 'Callout tone="success" renders as info']]);
    checkComponents("plans/x.mdx", content.replace("x\n</Callout>", "y\n</Callout>"), seam);
    expect(seam.calls).toBe(calls + 2);
    expect(checkComponents("plans/y.mdx", content, seam).map((f) => f.relPath)).toEqual(["plans/y.mdx"]);
    expect(seam.calls).toBe(calls + 4);
  });

  test("past the cap the oldest entry is evicted", () => {
    const max = lintComponents.COMPONENT_MEMO_MAX;
    expect(max).toBe(2000);
    let calls = 0;
    const seam = () => void calls++;
    const nth = (i: number) => page(`<Pill tone="t${i}">p</Pill>`);
    for (let i = 0; i <= max; i++) checkComponents("plans/x.mdx", nth(i), seam);
    expect(calls).toBe(max + 1);
    checkComponents("plans/x.mdx", nth(max), seam);
    expect(calls).toBe(max + 1);
    checkComponents("plans/x.mdx", nth(0), seam);
    expect(calls).toBe(max + 2);
  });
});

describe("the memo: least recently used, 2000 entries", () => {
  const nth = (i: number) => page(`<Pill tone="t${i}">p</Pill>`);
  const counter = () => {
    const seam = Object.assign(() => void seam.calls++, { calls: 0 });
    return seam;
  };
  const fill = (seam: () => void, from: number, to: number) => {
    for (let i = from; i < to; i++) checkComponents("plans/x.mdx", nth(i), seam);
  };

  test("2000 distinct entries all stay cached", () => {
    const seam = counter();
    fill(seam, 0, 2000);
    expect(seam.calls).toBe(2000);
    checkComponents("plans/x.mdx", nth(0), seam);
    expect(seam.calls).toBe(2000);
  });

  test("the 2001st distinct entry evicts the oldest and only it", () => {
    const seam = counter();
    fill(seam, 0, 2001);
    checkComponents("plans/x.mdx", nth(1), seam);
    expect(seam.calls).toBe(2001);
    checkComponents("plans/x.mdx", nth(0), seam);
    expect(seam.calls).toBe(2002);
  });

  test("a hit makes its entry the newest, so it survives the next eviction", () => {
    const seam = counter();
    fill(seam, 0, 2000);
    checkComponents("plans/x.mdx", nth(0), seam);
    fill(seam, 2000, 2001);
    expect(seam.calls).toBe(2001);
    checkComponents("plans/x.mdx", nth(0), seam);
    expect(seam.calls).toBe(2001);
    checkComponents("plans/x.mdx", nth(1), seam);
    expect(seam.calls).toBe(2002);
  });
});

// D5 (mimir plan muninn-wiki-effort-line-and-page-chain): a `<PageChain>` body
// that is not a list of page links. Synthetic pages.
describe("page-chain: a <PageChain> body that is not a list of page links", () => {
  const { checkPageChains } = lintComponents;
  const page = (...body: string[]) => ["---", "title: T", "---", "", "# T", "", '<PageChain title="Kjeden">', "", ...body, "", "</PageChain>", ""].join("\n");
  const messages = (text: string) => checkPageChains("plans/t.mdx", text).map((f) => `${f.line}: ${f.message}`);

  test("a list of wikilinks or path links, ordered or not, is clean", () => {
    expect(messages(page("1. [[plans/a|Alfa, 22.09]]", "2. [Beta, 23.09](plans/b.mdx)", "3. [[plans/c]]"))).toEqual([]);
    expect(messages(page("- [[plans/a|Alfa]]", "- [[plans/b|Beta]]"))).toEqual([]);
  });

  test("no list, a block beside it, an item that is not one link, a URL, something nested", () => {
    expect(messages(page("Bare tekst."))).toEqual(["7: <PageChain> holds no list of page links: the reader prints it as written"]);
    expect(messages(page("Innledning.", "", "1. [[plans/a|A]]"))).toEqual(["7: <PageChain> holds a block beside its list: the path draws only the list"]);
    expect(messages(page("1. [[plans/a|A]] og mer", "2. **[[plans/b|B]] (denne siden)**", "3. [Web](https://example.test/x)", "4. [[plans/d|D]]", "   - under"))).toEqual([
      "7: <PageChain> item 1 is not one page link: «[[…]] og mer»",
      "7: <PageChain> item 2 is not one page link: «**[[…]] (denne siden)**»",
      "7: <PageChain> item 3 is not one page link: «[Web](https://example.test/x)»",
      "7: <PageChain> item 4 is not one page link (something is nested under it): «[[…]]»",
    ]);
  });

  // Fix round 1 (PR #962): lint accepts what the painter draws, no more and no less.
  test("an empty path is a finding; a link the graph does not read is one; a bold-wrapped link and an empty wikilink label are clean", () => {
    expect(messages(page("1. [A](./)", "2. [A](/)", "3. [A](plans/a)", "4. [A](/plans/a.mdx)", "5. [A](../../x.mdx)"))).toEqual([
      "7: <PageChain> item 1 is not one page link: «[A](./)»",
      "7: <PageChain> item 2 is not one page link: «[A](/)»",
      "7: <PageChain> item 3 is not one page link: «[A](plans/a)»",
      "7: <PageChain> item 4 is not one page link: «[A](/plans/a.mdx)»",
      "7: <PageChain> item 5 is not one page link: «[A](../../x.mdx)»",
    ]);
    // `[[plans/a|]]` reads as its target, as `wikiLinkText` reads it everywhere.
    expect(messages(page("1. **[[plans/a|A]]**", "2. _[B](b.mdx)_", "3. [C](../plans/c.md)", "4. [[plans/a|]]"))).toEqual([]);
  });

  test("lint runs it on an .mdx page as check `page-chain`, and a page with no chain costs nothing", async () => {
    expect(checkPageChains("plans/t.mdx", "# T\n\nNo chain.\n")).toEqual([]);
    const { checkPageText, PAGE_TEXT_LINT_CHECKS } = await import("./lint.ts");
    expect(PAGE_TEXT_LINT_CHECKS as readonly string[]).toContain("page-chain");
    expect(checkPageText({ relPath: "plans/t.mdx" }, page("Bare tekst."), []).filter((f) => f.check === "page-chain")).toHaveLength(1);
  });
});
