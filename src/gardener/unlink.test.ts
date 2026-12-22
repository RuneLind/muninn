import { describe, expect, test } from "bun:test";
import { linksTo, removeLinksTo } from "./unlink.ts";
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
    ["[**the talk**](../sources/Gone%20Page.mdx), [[Gone Page|the **big** talk]]", "**the talk**, the **big** talk"],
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
    ["- [[Gone Page]].", ""],
    ["- [[Gone Page]] - the talk", ""],
    ["- [[Gone Page]] – the talk", ""],
    ["- [[Gone Page]] (the talk)", ""],
    ["- [[Gone Page]]: the talk", ""],
    ["- [[Gone Page]], [[B]], [[C]]", "- [[B]], [[C]]"],
    ["- [[A]], [[Gone Page]], [[C]] — why", "- [[A]], [[C]] — why"],
    ["- [[A]] · [[B]] · [[Gone Page]]", "- [[A]] · [[B]]"],
    ["- [[A]], [[B]], and [[Gone Page]]", "- [[A]], [[B]]"],
    ["- [[Gone Page]] / [[B]]", "- [[B]]"],
    ["- [[A]] + [[Gone Page]] — why", "- [[A]] — why"],
    ["- [[A]] — builds on [[Gone Page]]", "- [[A]] — builds on **Gone Page**"],
    // Words with another link in them stay, whatever stands between the two.
    ["- [[Gone Page]] — the talk, see [[B]]", "- **Gone Page** — the talk, see [[B]]"],
    ["- [[Gone Page]] (2024) [[B]] (2025)", "- **Gone Page** (2024) [[B]] (2025)"],
    ["- [[Gone Page]] (a) and [[B]] (b)", "- **Gone Page** (a) and [[B]] (b)"],
    ["- [[Gone Page]] (a) | *[[B]]* (b)", "- **Gone Page** (a) | *[[B]]* (b)"],
    ["- [[Gone Page]] (a), ![[B]]", "- **Gone Page** (a), ![[B]]"],
    ["- [[Gone Page]] (2024), [[B]] (2025)", "- **Gone Page** (2024), [[B]] (2025)"],
    ["- [[Gone Page]] — talk; [[B]] — also", "- **Gone Page** — talk; [[B]] — also"],
    ["- [[Gone Page]]: a · and [[B]]: b", "- **Gone Page**: a · and [[B]]: b"],
    ["- [[Gone Page]] (talk), [b](../concepts/B.md)", "- **Gone Page** (talk), [b](../concepts/B.md)"],
    ["- [[Gone Page]] (talk), **[[B]]** (paper)", "- **Gone Page** (talk), **[[B]]** (paper)"],
    // Not a list line, so words after the link are a sentence.
    ["[[Gone Page]] — the talk", "**Gone Page** — the talk"],
    ["- [[Gone Page]] covers [[B]]", "- **Gone Page** covers [[B]]"],
    ["[[A]] · [[Gone Page]]", "[[A]]"],
    ["- see [[Gone Page]]", "- see **Gone Page**"],
    ["- [[A]], [[B]] — like [[Gone Page]]", "- [[A]], [[B]] — like **Gone Page**"],
  ])("%s", (before, after) => expect(seeAlso(before)).toBe(after));

  test("the inline form, in both languages", () => {
    expect(clean("a\n**See also:** [[A]], [[Gone Page]]\nb")).toBe("a\n**See also:** [[A]]\nb");
    expect(clean("a\nSe også: [[Gone Page]]\n\nb")).toBe("a\n\nb");
    expect(clean("a\n- See also: [[Gone Page]]\n- b")).toBe("a\n- b");
    expect(clean("a\nSee also: [[Gone Page]]")).toBe("a");
    expect(clean("See also [[Gone Page]] and [[B]].")).toBe("See also [[B]].");
    expect(clean("See also [[Gone Page]] for the numbers.")).toBe("See also **Gone Page** for the numbers.");
  });

  test("a sentence that opens with See also keeps its words", () => {
    expect(clean("See also [[Gone Page]] — but the 40% there is wrong; we measured 12%.")).toBe("See also **Gone Page** — but the 40% there is wrong; we measured 12%.");
    expect(clean("See also: [[Gone Page]] (the talk\nfrom June), and our own numbers.")).toBe("See also: **Gone Page** (the talk\nfrom June), and our own numbers.");
    expect(clean("See also: [[Gone Page]]\nfor the numbers.\n")).toBe("See also: **Gone Page**\nfor the numbers.\n");
    expect(clean("- See also: [[Gone Page]]\n  for the numbers.\n")).toBe("- See also: **Gone Page**\n  for the numbers.\n");
    expect(clean("- See also: [[Gone Page]] — which we corrected.")).toBe("- See also: **Gone Page** — which we corrected.");
    expect(clean("- See also: [[Gone Page]] (talk), [[B]] (paper).")).toBe("- See also: **Gone Page** (talk), [[B]] (paper).");
  });

  test("an entry with more lines under it keeps its place, so they do not move to the one above", () => {
    expect(seeAlso("- [[A]]\n- [[Gone Page]] — talk\n  my note\n  - [[B]]")).toBe("- [[A]]\n- **Gone Page** — talk\n  my note\n  - [[B]]");
    expect(seeAlso("- [[A]]\n- [[Gone Page]] — talk\n\n  my note")).toBe("- [[A]]\n- **Gone Page** — talk\n\n  my note");
    // The bare line is what muninn adds, so what is below it was there before.
    expect(seeAlso("- [[A]] — why\n- [[Gone Page]]\n  that goes on")).toBe("- [[A]] — why\n  that goes on");
    expect(seeAlso("- [[A]]\n- [[Gone Page]] — talk\nthat goes on")).toBe("- [[A]]\n- **Gone Page** — talk\nthat goes on");
    expect(seeAlso("- [[A]]\n  - [[Gone Page]]\n- [[B]]")).toBe("- [[A]]\n- [[B]]");
    // A sibling, a heading or an empty line below is not more of it.
    expect(seeAlso("- [[A]]\n  - [[Gone Page]]\n  - [[B]]")).toBe("- [[A]]\n  - [[B]]");
    expect(clean("## See also\n- [[A]]\n- [[Gone Page]] — talk\n## Sources\n")).toBe("## See also\n- [[A]]\n## Sources\n");
    expect(clean("## See also\n- [[A]]\n- [[Gone Page]] — talk\n\nText.\n")).toBe("## See also\n- [[A]]\n\nText.\n");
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
    ['notes: ["x \\", [[Gone Page]], y", "[[Gone Page]]"]', 'notes: ["x \\", Gone Page, y"]'],
    ['sources: ["[[Gone Page]]"]', "sources: []"],
    ["sources: [[[A]], [[Gone Page]]]", "sources: [[[A]]]"],
    ['sources:\n  - "[[A]]"\n  - "[[Gone Page]]"', 'sources:\n  - "[[A]]"'],
    ['sources:\n  - "[[Gone Page]]"', "sources: []"],
    ['sources:\n  - "[[Gone Page]]"\n  - "[[B]]"', 'sources:\n  - "[[B]]"'],
    ['summary: "From [[Gone Page]]"', 'summary: "From Gone Page"'],
  ])("%s", (before, after) => expect(fm(before)).toBe(after));
});

test("linksTo sees every link outside code, a wrapped one too", () => {
  const has = (text: string) => linksTo(text, { relPath: "concepts/Host.md", target: TARGET, resolve });
  for (const t of ["x [[Gone Page]]", "x [[gone alias#p|y]]", "x [a\nb](../sources/Gone%20Page.mdx)"]) expect(has(t)).toBe(true);
  for (const t of ["[[Other]]", "`[[Gone Page]]`", "```\n[[Gone Page]]\n```\n", "```\n[a](../sources/Gone%20Page.mdx)\n```"]) expect(has(t)).toBe(false);
});

describe("the root index", () => {
  test("its own line goes; a mention on another page's line becomes text", () => {
    const text = "# Index\n\n## Sources\n- [[A]] — cites [[Gone Page]] and [[B]]\n- [[Gone Page]] — a talk by [[A]], [[B]]\n- [[C]]\n";
    expect(clean(text, "index.md")).toBe("# Index\n\n## Sources\n- [[A]] — cites **Gone Page** and [[B]]\n- [[C]]\n");
  });
});

test("in the root index, a line of several pages keeps the others; text below a catalog line is not part of it", () => {
  expect(clean("- [[Gone Page]] (a), [[B]] (b)\n", "index.md")).toBe("- **Gone Page** (a), [[B]] (b)\n");
  expect(clean("- [[A]] — a\n- [[Gone Page]] — a\n  more\n", "index.md")).toBe("- [[A]] — a\n  more\n");
  expect(clean("- [[Gone Page]] (a) and [[B]] — both\n", "index.md")).toBe("- **Gone Page** (a) and [[B]] — both\n");
});

/** Every shape of a line that opens with the page, against what can stand right
 *  below it: 1 = the whole line goes, 0 = it stays and the link becomes bold. */
describe("which lines go whole", () => {
  const BELOW = ["", "\nText.", "- [[Z]]", "  - [[B]]", "  a note", "a note", "## Sources", "\n  a note"];
  const PERSON = "11100010"; // only when nothing can go on below
  const SHAPES: [host: string, line: string, asText: string, goes: string][] = [
    // Muninn's own line. In a See also section it never lands above a nested item.
    ["See also", "- [[Gone Page]]", "- **Gone Page**", "11101111"],
    ["See also", "* [[Gone Page]]", "* **Gone Page**", PERSON],
    ["See also", "  - [[Gone Page]]", "  - **Gone Page**", "11110011"],
    ["See also", "- [[Gone Page|talk]]", "- **talk**", PERSON],
    ["See also", "- [[Gone Page]].", "- **Gone Page**.", PERSON],
    ["See also", "- [talk](../sources/Gone%20Page.mdx)", "- **talk**", PERSON],
    ["See also", "- [[Gone Page]], [[Gone alias]]", "- **Gone Page**, **Gone alias**", PERSON],
    ["See also", "- [[Gone Page]] — the talk", "- **Gone Page** — the talk", PERSON],
    ["See also", "- [[Gone Page]] (2026) — the talk", "- **Gone Page** (2026) — the talk", PERSON],
    ["See also", "- [[Gone Page]] — see [[B]]", "- **Gone Page** — see [[B]]", "00000000"],
    ["See also", "- [[Gone Page]] (a), https://x.test (b)", "- **Gone Page** (a), https://x.test (b)", "00000000"],
    ["See also", "- [[Gone Page]] covers the week", "- **Gone Page** covers the week", "00000000"],
    ["See also", "[[Gone Page]]", "**Gone Page**", PERSON],
    ["See also", "[[Gone Page]] — the talk", "**Gone Page** — the talk", "00000000"],
    ["text", "See also: [[Gone Page]]", "See also: **Gone Page**", PERSON],
    ["text", "- See also: [[Gone Page]]", "- See also: **Gone Page**", PERSON],
    ["text", "- See also: [[Gone Page]] — the talk", "- See also: **Gone Page** — the talk", "00000000"],
    ["text", "- [[Gone Page]]", "- **Gone Page**", "00000000"],
    // Muninn's catalog line, whose words can cite any page.
    ["index", "- [[Gone Page]]", "- **Gone Page**", "11111111"],
    ["index", "- [[Gone Page]] — on [[B]], [[C]]", "- **Gone Page** — on [[B]], [[C]]", "11111111"],
    // Muninn writes a long dash and no parenthesis, so these are a person's.
    ["index", "- [[Gone Page]] – the talk", "- **Gone Page** – the talk", PERSON],
    ["index", "- [[Gone Page]] (2026) — the talk", "- **Gone Page** (2026) — the talk", PERSON],
    ["index", "- [[Gone Page]] (with [[B]]) — both", "- **Gone Page** (with [[B]]) — both", "00000000"],
    ["index", "- [[Gone Page|talk]] — on [[B]]", "- **talk** — on [[B]]", "00000000"],
    ["index", "* [[Gone Page]] — on [[B]]", "* **Gone Page** — on [[B]]", "00000000"],
    ["index", "See also: [[Gone Page]] — the talk", "See also: **Gone Page** — the talk", "00000000"],
  ];
  test.each(SHAPES)("%s: %s", (host, line, asText, goes) => {
    const head = host === "See also" ? "# H\n\n## See also\n- [[A]]" : "# H\n\n- [[A]]";
    const got = BELOW.map((below) => clean(`${head}\n${line}\n${below}\n`, host === "index" ? "index.md" : undefined));
    expect(got).toEqual(BELOW.map((below, i) => `${head}\n${goes[i] === "1" ? "" : `${asText}\n`}${below}\n`));
  });
});

describe("what an apply added is removed exactly", () => {
  test("in a file with CRLF line ends", () => {
    expect(clean("- [[A]]\r\n- [[Gone Page]] — on [[B]]\r\n- [[Z]]\r\n", "index.md")).toBe("- [[A]]\r\n- [[Z]]\r\n");
    expect(clean("## See also\r\n- [[A]]\r\n- [[Gone Page]]\r\n  a note\r\n")).toBe("## See also\r\n- [[A]]\r\n  a note\r\n");
  });

  test.each(["# H\n\ntext\n", "# H\n\n## See also\n- [[A]]\n", "# H\n\n## See also\n\n- [[A]]\n\n## Sources\nx\n", "# H\n\n## See also\n- [[A]]", "# H\n\n## See also\n- [[A]] — a line\n  that goes on\n"])("%j", (before) => {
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
