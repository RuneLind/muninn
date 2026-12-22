import { describe, expect, test } from "bun:test";
import { removeLinksTo } from "./unlink.ts";
import { buildSeeAlsoEdit, insertIndexLine } from "./wire.ts";

const TARGET = "sources/Gone Page.mdx";
const names: Record<string, string> = { "gone page": TARGET, "gone alias": TARGET, "gone, page": TARGET, "sources/gone page": TARGET };
const resolve = (t: string) => names[t.toLowerCase()] ?? `concepts/${t}.md`;
const clean = (text: string, relPath = "concepts/Host.md") => removeLinksTo(text, { relPath, target: TARGET, resolve });
/** One line of running text, or of the named section. */
const line = (l: string) => clean(l);
const seeAlso = (l: string) => clean(`# H\n\n## See also\n${l}\n- [[Z]]\n`).split("\n").slice(3, -2).join("\n");

describe("running text", () => {
  test.each([
    ["As [[Gone Page]] says.", "As **Gone Page** says."],
    ["As [[Gone Page|the talk]] says, [[Other]].", "As **the talk** says, [[Other]]."],
    ["By [[gone alias#Part two]].", "By **gone alias**."],
    ["**See [[Gone Page]] now** and [[Gone Page]].", "**See Gone Page now** and **Gone Page**."],
    ["**[[Gone Page]]**", "**Gone Page**"],
    ["### On [[Gone Page]]", "### On Gone Page"],
    ["| [[Gone Page\\|talk]] | x |", "| **talk** | x |"],
    ["- [[Gone Page]] opened the week", "- **Gone Page** opened the week"],
    ["![[Gone Page]]", "**Gone Page**"],
    ["[the talk](../sources/Gone%20Page.mdx) and [b](../concepts/B.md)", "**the talk** and [b](../concepts/B.md)"],
    ["Write `[[Gone Page]]` to link", "Write `[[Gone Page]]` to link"],
    ["A form of [[Gone Page|`/goal`]], and [`/goal`](../sources/Gone%20Page.mdx)", "A form of **`/goal`**, and **`/goal`**"],
    ["Write `[a](../sources/Gone%20Page.mdx)` to link", "Write `[a](../sources/Gone%20Page.mdx)` to link"],
    ["[[Other]] stays", "[[Other]] stays"],
  ])("%s", (before, after) => expect(line(before)).toBe(after));

  test("code fences stay, and offsets hold on decomposed characters", () => {
    expect(clean("```\n[[Gone Page]]\n```\nA\u030A `x` [[Gone Page]]")).toBe("```\n[[Gone Page]]\n```\nA\u030A `x` **Gone Page**");
  });
});

describe("a See also line", () => {
  test.each([
    ["- [[Gone Page]]", ""],
    ["- [[Gone Page]] — the talk, see [[B]]", ""],
    ["- [[Gone Page]] (the talk)", ""],
    ["- [[Gone Page]]: the talk", ""],
    ["- [[Gone Page]], [[B]], [[C]]", "- [[B]], [[C]]"],
    ["- [[A]], [[Gone Page]], [[C]] — why", "- [[A]], [[C]] — why"],
    ["- [[A]] · [[B]] · [[Gone Page]]", "- [[A]] · [[B]]"],
    ["- [[A]], [[B]], and [[Gone Page]]", "- [[A]], [[B]]"],
    ["- [[Gone Page]] / [[B]]", "- [[B]]"],
    ["- [[A]] + [[Gone Page]] — why", "- [[A]] — why"],
    ["- [[A]] — builds on [[Gone Page]]", "- [[A]] — builds on **Gone Page**"],
    ["- [[Gone Page]] covers [[B]]", "- **Gone Page** covers [[B]]"],
    ["[[A]] · [[Gone Page]]", "[[A]]"],
    ["- see [[Gone Page]]", "- see **Gone Page**"],
    ["- [[A]], [[B]] — like [[Gone Page]]", "- [[A]], [[B]] — like **Gone Page**"],
  ])("%s", (before, after) => expect(seeAlso(before)).toBe(after));

  test("the inline form, in both languages", () => {
    expect(clean("a\n**See also:** [[A]], [[Gone Page]]\nb")).toBe("a\n**See also:** [[A]]\nb");
    expect(clean("a\nSe også: [[Gone Page]]\nb")).toBe("a\nb");
    expect(clean("See also [[Gone Page]] and [[B]].")).toBe("See also [[B]].");
    expect(clean("See also [[Gone Page]] for the numbers.")).toBe("See also **Gone Page** for the numbers.");
  });

  test("a section left empty goes, at the end and between others; one that was empty before stays", () => {
    expect(clean("# H\n\ntext\n\n## See also\n- [[Gone Page]]\n")).toBe("# H\n\ntext\n");
    expect(clean("# H\ntext\n## See also\n- [[Gone Page]]\n")).toBe("# H\ntext\n");
    expect(clean("# H\n\n## Se også\n\n- [[Gone Page]]\n\n## Sources\nx\n")).toBe("# H\n\n## Sources\nx\n");
    expect(clean("[[Gone Page]]\n\n## See also\n\n## Sources\n")).toBe("**Gone Page**\n\n## See also\n\n## Sources\n");
  });
});

describe("a list in the frontmatter", () => {
  const fm = (sources: string) => clean(`---\ntitle: H\n${sources}\n---\nbody\n`).split("\n").slice(2, -3).join("\n");
  test.each([
    ['sources: ["[[Gone Page]]", "[[B]]"]', 'sources: ["[[B]]"]'],
    ['sources: ["[[A]]", "[[Gone Page]]", "https://x.test/a,b"]', 'sources: ["[[A]]", "https://x.test/a,b"]'],
    ['sources: ["[[A, B]]", "[[Gone Page]]"]', 'sources: ["[[A, B]]"]'],
    ['sources: ["[[A]]", "[[Gone, Page]]"]', 'sources: ["[[A]]"]'],
    ['sources: ["[[Gone Page]]"]', "sources: []"],
    ["sources: [[[A]], [[Gone Page]]]", "sources: [[[A]]]"],
    ['sources:\n  - "[[A]]"\n  - "[[Gone Page]]"', 'sources:\n  - "[[A]]"'],
    ['sources:\n  - "[[Gone Page]]"', "sources: []"],
    ['sources:\n  - "[[Gone Page]]"\n  - "[[B]]"', 'sources:\n  - "[[B]]"'],
    ['summary: "From [[Gone Page]]"', 'summary: "From Gone Page"'],
  ])("%s", (before, after) => expect(fm(before)).toBe(after));
});

describe("the root index", () => {
  test("its own line goes; a mention on another page's line becomes text", () => {
    const text = "# Index\n\n## Sources\n- [[A]] — cites [[Gone Page]] and [[B]]\n- [[Gone Page]] — a talk by [[B]]\n- [[C]]\n";
    expect(clean(text, "index.md")).toBe("# Index\n\n## Sources\n- [[A]] — cites **Gone Page** and [[B]]\n- [[C]]\n");
  });
});

describe("what an apply added is removed exactly", () => {
  test.each(["# H\n\ntext\n", "# H\n\n## See also\n- [[A]]\n", "# H\n\n## See also\n\n- [[A]]\n\n## Sources\nx\n", "# H\n\n## See also\n- [[A]]"])("%j", (before) => {
    const linked = buildSeeAlsoEdit(before, "Gone Page")!;
    expect(linked).toContain("[[Gone Page]]");
    expect(clean(linked)).toBe(before);
  });

  test("the catalog line", () => {
    const before = "# Index\n\n## Sources\n- [[A]]\n- [[Z]]\n";
    const { content } = insertIndexLine(before, { line: "- [[Gone Page]] — a talk", section: "Sources", headingLevel: 2 });
    expect(content).not.toBe(before);
    expect(clean(content, "index.md")).toBe(before);
  });
});
