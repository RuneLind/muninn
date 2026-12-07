import { test, expect, describe } from "bun:test";
import { renderAskAnswerHtml, renderResearchAnswerHtml } from "./ask-render.ts";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import type { Citation } from "../research/answer.ts";

function cite(n: number, extra: Partial<Citation> = {}): Citation {
  return {
    n,
    collection: "mimir-knowledge",
    docId: `doc-${n}`,
    title: `Doc ${n}`,
    badge: "Wiki",
    relevance: 0.7,
    ...extra,
  };
}

test("escapes page names and titles in the linkified marker", () => {
  const citations = [cite(1, { pageName: 'a"b', title: "<x>" })];
  const html = renderAskAnswerHtml("Ref [1].", citations);
  expect(html).toContain("&quot;");
  expect(html).not.toContain('data-page="a"b"');
  expect(html).toContain("&lt;x&gt;");
});

// --- block components in Ask/Explain answers -------------------------------

// An answer that leans on the whitelisted component vocabulary, with a citation
// inside a component body ([1]) and one in plain prose ([2]).
const COMPONENT_ANSWER = [
  '<Callout tone="warn" title="Caveat">',
  "Cold starts are slow [1].",
  "</Callout>",
  "",
  "Overall it works well [2].",
  "",
  '<Verdict value="yes">Recommended</Verdict>',
].join("\n");

test("a cite marker carries the matched page's relPath beside its name", () => {
  // `data-page` alone is the filename STEM, and the reader's click delegate
  // resolves it first-registration-wins: on a wiki with same-stem pages, clicking
  // a citation opened a DIFFERENT page than the one that was cited.
  const html = renderAskAnswerHtml("A claim [1].", [
    {
      n: 1,
      collection: "mimir",
      docId: "projects/yggdrasil/architecture.md",
      title: "architecture",
      badge: "Wiki",
      relevance: 1,
      wikiName: "mimir",
      pageName: "architecture",
      pageRelPath: "projects/yggdrasil/architecture.md",
    },
  ]);
  expect(html).toContain('data-relpath="projects/yggdrasil/architecture.md"');
  expect(html).toContain('data-page="architecture"');
});

/**
 * The sentinel-in-a-fence regression.
 *
 * This renderer parks each in-range `[n]` as a \u0000-delimited token BEFORE
 * `formatWebHtml` and restores it with a regex over the RENDERED HTML. Once
 * fences became syntax-highlighted, the C-family capitalized-identifier rule
 * matched `ASKCITE0` and wrapped it in a span — splitting the sentinel, so the
 * restore missed, a raw U+0000 was served, and `arr[1]` was DESTROYED rather
 * than merely mis-colored. `highlight.ts`'s SENTINEL rule keeps it opaque.
 *
 * The parking pass SKIPS code now, so a marker inside a fence is no longer
 * linkified at all — see the sibling test below, which pins that. This one keeps
 * pinning the property that has to hold either way: nothing leaks and nothing is
 * lost.
 */
test("a citation-shaped marker inside a ts fence survives rendering", () => {
  const citations = [
    { title: "Page one", pageName: "Page One", url: "", snippet: "" },
  ] as unknown as Citation[];
  const html = renderAskAnswerHtml("Prose citing [1].\n\n```ts\nconst v = arr[1];\n```", citations);

  expect(html).not.toContain("\u0000");
  expect(html).not.toContain("ASKCITE");
  // The PROSE marker resolved to a citation chip; the one in the fence did not.
  expect(html.match(/wiki-ask-cite/g)?.length).toBe(1);
  // …and every character of the fence body is still there, in order.
  expect(html).toContain("const");
  expect(html).toContain("arr");
  expect(html.replace(/<[^>]*>/g, "")).toContain("const v = arr[1];");
});

/**
 * The ask path's half of the fence grammar's info-string rule.
 *
 * A citation marker written in an INFO STRING is parked there like any other,
 * and everything past the lang token is discarded — CommonMark's rule. Round 1
 * of review on the fence line walker tried to rescue that marker by refusing
 * the opener, which left the fence's CLOSING delimiter in the stream as a fresh
 * opener and swallowed the following prose and the next code block whole. That
 * was measured on THIS path and pinned only on the wiki one, so it is pinned
 * here too: the coverage claim was the thing that was wrong.
 */
test("a citation marker in a fence's info string does not swallow the page", () => {
  const citations = [
    { title: "Page one", pageName: "Page One", url: "", snippet: "" },
  ] as unknown as Citation[];
  const html = renderAskAnswerHtml(
    "```bash [1]\nsee [1]\n```\n\nafter\n\n```js\nreal();\n```",
    citations,
  );

  expect(html.match(/<pre>/g) ?? []).toHaveLength(2);
  expect(html).toContain('<code class="language-bash">');
  expect(html).toContain('<code class="language-js">');
  // The prose between the two fences is not inside either of them.
  expect(html.slice(html.indexOf("</pre>"), html.lastIndexOf("<pre>"))).toContain("after");
  // And the marker in the fence BODY is still literal code, not a chip.
  expect(html).not.toContain("wiki-ask-cite");
  expect(html.replace(/<[^>]*>/g, "")).toContain("see [1]");
  expect(html).not.toContain("\u0000");
});

/**
 * `[1]` is ordinary syntax in almost every language an answer quotes, so the
 * unscoped parking pass turned `arr[1]` inside a fence into a clickable citation
 * and deleted the subscript from the code's own text. Same guard, same reason and
 * same acceptance as the wikilink half in `render.test.ts`: a fence's text is the
 * bytes the answer said.
 */
describe("an [n] marker inside code is CODE", () => {
  const citations = [
    { title: "Page one", pageName: "Page One", pageRelPath: "p.md", url: "", snippet: "" },
  ] as unknown as Citation[];
  const fenceText = (html: string) =>
    html.replace(/^[\s\S]*?<code[^>]*>/, "").replace(/<\/code>[\s\S]*$/, "").replace(/<[^>]*>/g, "");

  test("an in-range marker in a fence stays literal, and the prose one still links", () => {
    const html = renderAskAnswerHtml("Prose [1].\n\n```ts\nconst v = arr[1];\n```", citations);
    expect(html.match(/wiki-ask-cite/g)?.length).toBe(1);
    expect(fenceText(html)).toBe("const v = arr[1];");
  });

  test("CRLF too — the citation path had the identical hole", () => {
    const html = renderAskAnswerHtml("Hi [1].\r\n\r\n```ts\r\nconst v = arr[1];\r\n```\r\n", citations);
    expect(html.match(/wiki-ask-cite/g)?.length).toBe(1);
    expect(fenceText(html)).toBe("const v = arr[1];");
  });

  test("an inline code span is protected too", () => {
    const html = renderAskAnswerHtml("Read `arr[1]` and cite [1].", citations);
    expect(html).toContain("<code>arr[1]</code>");
    expect(html.match(/wiki-ask-cite/g)?.length).toBe(1);
  });
});

describe("post-passes (architecture review 2026-11-16, A2)", () => {
  const cites = [{ n: 1, pageName: "P", title: "T" } as Citation];
  test("F55: a citation inside an attribute value comes back as its source text", () => {
    const html = renderAskAnswerHtml('<Question id="Q [1]">\n\nq?\n\n</Question>\n\n[t](https://e.com/x[1]y) and [1]', cites);
    expect(html).toContain('data-question-id="Q [1]"');
    expect(html).toContain('<a href="https://e.com/x[1]y" target="_blank" rel="noopener">t</a>');
    expect(html.match(/wiki-ask-cite/g)?.length).toBe(2);
  });

  test("F29: a raw U+0001 after a citation forges no placeholder sentinel", () => {
    const html = renderAskAnswerHtml("See [1]INLINE0\u0001 and `c` here.", cites);
    expect(html.match(/wiki-ask-cite/g)?.length).toBe(1);
    expect(html).toContain("INLINE0 and <code>c</code> here.");
    expect(html).not.toContain("ASKCITE");
    expect(html).not.toMatch(/[\x00\x01]/);
  });

  test("an answer's NUL is never served", () => {
    const html = renderAskAnswerHtml('<Question id="a\0b">\n\nq?\n\n</Question>\n\nx\0y', []);
    expect(html).not.toContain("\0");
    expect(html).toContain('data-question-id="ab"');
  });

  test("a NUL-spelled citation token in the answer forges no citation", () => {
    const html = renderAskAnswerHtml("x \x00ASKCITE0\x00 y [1]", cites);
    expect(html.match(/wiki-ask-cite/g)?.length).toBe(1);
    expect(html).toStartWith("x ASKCITE0 y <sup");
  });
});
