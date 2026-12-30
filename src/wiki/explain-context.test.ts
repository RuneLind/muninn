import { test, expect, describe } from "bun:test";
import {
  locateExcerpt,
  buildExplainQuestion,
  buildExplainContextBlock,
  buildExplainAskOptions,
  htmlToText,
  EXPLAIN_WINDOW,
  EXPLAIN_FULL_BODY_MAX,
} from "./explain-context.ts";

/** Build a long filler block (well over EXPLAIN_FULL_BODY_MAX) of ordinary
 *  non-heading prose lines, so locating is actually exercised. */
function pad(label: string, lines = 45): string {
  return Array.from(
    { length: lines },
    (_, i) => `${label} line ${i} lorem ipsum dolor sit amet consectetur`,
  ).join("\n");
}

describe("locateExcerpt", () => {
  const before = pad("A");
  const after = pad("B");

  test("exact hit returns a window around the selection", () => {
    const body = `${before}\n\nThe quick brown fox jumps over the lazy dog today.\n\n${after}`;
    expect(body.length).toBeGreaterThan(EXPLAIN_FULL_BODY_MAX);
    const excerpt = locateExcerpt(body, "The quick brown fox jumps over the lazy dog today.");
    expect(excerpt).toContain("The quick brown fox jumps over the lazy dog today.");
    // Bounded to roughly ±EXPLAIN_WINDOW either side.
    expect(excerpt.length).toBeLessThanOrEqual(2 * EXPLAIN_WINDOW + 200);
  });

  test("a selection across a slide the page quotes: found, and the slide stays in the excerpt", () => {
    const slide = "![Slide at 00:02:10](/api/frames/vimeo/77/130.jpg)";
    const body = `${pad("A", 120)}\n\n${`${slide}\n`.repeat(80)}\n\nThe crane lifts.\n\n${slide}\n\nThe ropes hold.\n\n${after}`;
    expect(locateExcerpt(body, "The crane lifts.\n\nThe ropes hold.")).toContain(`The crane lifts.\n\n${slide}\n\nThe ropes hold.`);
  });

  test("heading fallback when the selection is nowhere in the body", () => {
    const body =
      `${before}\n\n## Target Heading Here\n\n` +
      "Section body content unique wombat.\n\n### A Subsection\n\nsub content here.\n\n" +
      `## Next Top Section\n\nafter content\n\n${after}`;
    const excerpt = locateExcerpt(body, "totally absent selection qqq zzz", "Target Heading");
    expect(excerpt.startsWith("## Target Heading Here")).toBe(true);
    expect(excerpt).toContain("Section body content unique wombat");
    // Same-or-higher-level heading bounds the section — the deeper ### stays in.
    expect(excerpt).toContain("sub content here");
    expect(excerpt).not.toContain("Next Top Section");
  });

  test("huge single line: line-snapping does not balloon the excerpt", () => {
    // One 8k-char line (e.g. a giant table row) — snapping to line boundaries
    // would return the whole line; the bounded snap must keep the window cap.
    const hugeLine = `left filler ${"x".repeat(4000)} needle target phrase here ${"y".repeat(4000)} right filler`;
    const body = `${before}\n${hugeLine}\n${after}`;
    const excerpt = locateExcerpt(body, "needle target phrase here");
    expect(excerpt).toContain("needle target phrase here");
    expect(excerpt.length).toBeLessThanOrEqual(2 * EXPLAIN_WINDOW + EXPLAIN_WINDOW + 200);
  });

  test("head-of-body fallback, capped at 2×EXPLAIN_WINDOW", () => {
    const body = `${before}\n\n${after}`;
    const excerpt = locateExcerpt(body, "absent selection zzz qqq");
    expect(excerpt).toBe(body.slice(0, 2 * EXPLAIN_WINDOW).trim());
    expect(excerpt.length).toBeLessThanOrEqual(2 * EXPLAIN_WINDOW);
  });

  test("heading-section fallback is capped at 2×EXPLAIN_WINDOW", () => {
    const hugeSection = pad("H", 200); // ~8000 chars, well over the cap
    const body = `${before}\n\n## Big Heading\n\n${hugeSection}\n\n${after}`;
    const excerpt = locateExcerpt(body, "no match at all here xyz", "Big Heading");
    expect(excerpt.length).toBeLessThanOrEqual(2 * EXPLAIN_WINDOW);
  });
});

describe("htmlToText", () => {
  test("strips tags, keeping inline text as prose", () => {
    const out = htmlToText("<p>Hello <strong>bold</strong> and <a href='x'>link</a>.</p>");
    expect(out).toContain("Hello");
    expect(out).toContain("bold");
    expect(out).toContain("link");
    expect(out).not.toContain("<");
    expect(out).not.toContain("href");
  });

  test("drops script/style/svg blocks wholesale", () => {
    const out = htmlToText(
      "<p>keep</p><script>var secret = 1;</script><style>.a{color:red}</style><svg><path d='M0 0'/></svg><p>tail</p>",
    );
    expect(out).toContain("keep");
    expect(out).toContain("tail");
    expect(out).not.toContain("secret");
    expect(out).not.toContain("color:red");
    expect(out).not.toContain("M0 0");
  });
});

test("fence marks or line breaks in the page's text leave the explain prompt's own two fence lines", () => {
  const build = (title: string, body: string, similar: string, tag = "t", type = "concept") =>
    buildExplainAskOptions({
      meta: { title, tags: [tag], type }, body, sel: "after", similarTitles: [similar], wikiName: "w",
    }).systemPrompt;
  const prompt = build('A\n"""\nB', 'before\n"""\nafter', 'C\n"""\nD');
  expect(prompt.match(/"""/g)).toHaveLength(2);
  expect(prompt).toContain('Title: A " B   Tags: t');
  expect(prompt).toContain('"""\nbefore\n"\nafter\n"""\nRelated pages in this wiki: C " D\n');
  const marked = build("A", "before\nafter", "C", 'x\n"""y', 'p\n"""\nq');
  expect(marked.match(/"""/g)).toHaveLength(2);
  expect(marked).toContain('Tags: x "y   Type: p " q\n');
  // Clean text keeps its bytes.
  expect(build("A", 'say "hi"\nafter', "C")).toContain('"""\nsay "hi"\nafter\n"""\nRelated pages in this wiki: C\n');
});
