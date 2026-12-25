import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { COMPONENT_NAMES } from "../format/markdown-ast.ts";
import type { PageFiles } from "../format/query-block.ts";
import { testTempDir } from "../test/temp-dir.ts";
import { __forgetOpenNotesForTest, OPEN_NOTE_TOPIC_MAX, openNotesOf, openNoteTopics } from "./open-notes.ts";
import { questionRenderOptionsFor, renderWikiHtml } from "./render.ts";
import type { WikiPageMeta } from "./store.ts";

const topics = (raw: string) => openNoteTopics(raw, "Not settled yet");

describe("which notes count", () => {
  test("the words in the heading or in the lines, in any case, over a line break, with markup in them", () => {
    expect(topics("> [!warning] Yeast — NOT SETTLED YET\n> The recipe says two.")).toEqual(["Yeast"]);
    expect(topics("> [!note] Oven heat\n> The two books differ. This is not\n> settled yet.")).toEqual(["Oven heat"]);
    expect(topics("> [!info]- Salt\n> It is not **settled** yet.")).toEqual(["Salt"]);
    expect(topics("Text\r\n\r\n> [!warning] Flour\r\n> Not settled\r\n>  yet.\r\n")).toEqual(["Flour"]);
  });

  test("another note, a plain quote, plain text and a code block do not", () => {
    expect(topics("> [!warning] Yeast\n> It is settled.")).toEqual([]);
    expect(topics("> Not settled yet")).toEqual([]);
    expect(topics("Not settled yet\n\n# Not settled yet")).toEqual([]);
    expect(topics("```md\n> [!warning] Yeast — not settled yet\n```\n")).toEqual([]);
    expect(topics("---\nnote: |\n  > [!warning] Yeast — not settled yet\n---\nBread")).toEqual([]);
    expect(topics("---\n> [!warning] Yeast — not settled yet\n---\n\nBread")).toEqual([]);
    // The words belong to the next paragraph, not to the note.
    expect(topics("> [!warning] Yeast\n> Two spoons.\n\nNot settled yet.")).toEqual([]);
  });

  test("each note once, in the page's order, also after a closed code block", () => {
    expect(topics("> [!warning] A — not settled yet\n> Not settled yet.\n\n~~~\n```\n~~~\n\n> [!warning] B\n> Not settled yet.")).toEqual(["A", "B"]);
  });

  test("the words are text, not a pattern", () => {
    expect(openNoteTopics("> [!warning] Price (open?)\n> x", "(open?)")).toEqual(["Price"]);
    expect(openNoteTopics("> [!warning] Price ope\n> x", "(open?)")).toEqual([]);
  });

  test("a letter written in two parts is that letter, on the page and in the words", () => {
    for (const [on, words] of [["pa\u030a vent", "på vent"], ["på vent", "pa\u030a vent"]]) {
      expect(openNoteTopics(`> [!warning] Yeast — ${on}\n> x`, words!)).toEqual(["Yeast"]);
    }
  });

  test("the words are whole words: no letter or digit right before or after them", () => {
    for (const part of ["Yeast not settled yetis", "Yeast knot settled yet", "Yeast not settled yet2", "Yeast 2not settled yet", "Yeast not settled yetø"]) {
      expect(topics(`> [!warning] ${part}\n> x`)).toEqual([]);
      expect(topics(`> [!warning] Yeast\n> ${part}`)).toEqual([]);
    }
    expect(topics("> [!warning] Yeast (not settled yet) and knot settled yet")).toEqual(["Yeast and knot settled yet"]);
  });

  test.each([
    ["a heading", "> ### Not settled yet"],
    ["a line that begins with Tags:", "> Tags: not settled yet"],
    ["a code block", "> ```\n> Not settled yet\n> ```"],
    ["braces", "> {not settled yet}"],
    ["the two items of a list", "> - Not settled\n> - yet"],
    ["a table", "> | a | Not settled yet |"],
    ["the lines around a code fence", "> Not settled\n> ```md\n> yet\n> ```"],
    ["struck-out text over two lines", "> It is ~~not\n> settled~~ yet"],
    ["a link to a page", "> It is [[Bread|not settled yet]]"],
    ["a word with a control sign the reader takes away", "> Not sett\x01led yet"],
  ])("the words in %s inside the note count", (_where, lines) => {
    expect(topics(`> [!warning] Yeast\n${lines}`)).toEqual(["Yeast"]);
  });
});

/** The titles of the notes the reader draws, without the words they all end with. */
const drawn = (raw: string, files?: PageFiles) =>
  [...renderWikiHtml(raw, () => undefined, { files, views: true, readerShapes: true, question: questionRenderOptionsFor(raw, null, true) }).matchAll(/<div class="callout callout-\w+"><strong class="callout-title">(.*?)<\/strong>/g)].flatMap((m) => /^(.*) — not settled yet$/.exec(m[1]!)?.[1] ?? []);

describe("the notes are the ones the reader draws", () => {
  const A = "> [!warning] A — not settled yet\n> Lines.";
  const B = "> [!note] B — not settled yet\n> Lines.";
  const inside = (tag: string, before = "") => `<${tag}>\n${before}\n${A}\n\n</${tag.split(" ")[0]}>\n\n${B}`;
  test.each([
    ["two notes", `${A}\n\n${B}`, ["A", "B"]],
    ["no blank line between them", `${A}\n${B}`, ["A"]],
    ["a code block in a quote, never closed", `> \`\`\`\n> x\n\n${A}\n\n${B}`, ["A", "B"]],
    ["a code block in a note, never closed", `${A}\n> \`\`\`\n> x\n\n${B}`, ["A", "B"]],
    ["a code block on the page, never closed", `\`\`\`\nx\n\n${A}\n\n${B}`, ["A", "B"]],
    ["a line that only looks like a fence", `\`\`\` not a fence \`\n\n${A}`, ["A"]],
    ["in a code block", `\`\`\`md\n${A}\n\`\`\`\n\n${B}`, ["B"]],
    ["in a longer code block", `\`\`\`\`\n\`\`\`\n${A}\n\`\`\`\n\`\`\`\`\n\n${B}`, ["B"]],
    ["between tildes", `~~~\n${A}\n~~~\n\n${B}`, ["A", "B"]],
    ["after a blank line in a list", `- one\n\n  ${A.replace("\n", "\n  ")}\n\n${B}`, ["A", "B"]],
    ["right under a list item", `- one\n${A}\n\n${B}`, ["A", "B"]],
    ["in an indented block", `Text\n\n    ${A.replace("\n", "\n    ")}\n\n${B}`, ["B"]],
    ["one space in front", ` ${A}\n\n${B}`, ["B"]],
    ["two spaces after the sign", `>  [!warning] A — not settled yet\n\n${B}`, ["B"]],
    ["no space after the sign", `>[!warning] A — not settled yet\n\n${B}`, ["A", "B"]],
    ["an empty line first", `>\n${A}\n\n${B}`, ["B"]],
    ["a text line first", `> Text\n${A}`, []],
    ["a quote in a quote", `> ${A.replace("\n", "\n> ")}`, []],
    ["a type with a sign or a digit in it", `> [!to-do] A — not settled yet\n\n> [!h2] A — not settled yet\n\n${B}`, ["B"]],
    ["a link that looks like one", `> [!warning](#here) A — not settled yet\n\n${B}`, ["B"]],
    ["in a fold", inside('Fold title="F"'), ["A", "B"]],
    ["in a fold in a fold", `<Fold title="F">\n${inside('Fold title="G"')}\n</Fold>`, ["A", "B"]],
    ["in a block that draws only its own picture", inside('Diagram src="x.svg"'), ["B"]],
    ["in a page set into this one", inside('Embed page="x"'), ["B"]],
    ["in a checklist with steps", inside("Checklist", "- [ ] Step\n"), ["B"]],
    ["in a checklist without", inside("Checklist"), ["A", "B"]],
    ["in a diff with its code", inside("Diff", "```diff\n+ x\n```\n"), ["B"]],
    ["in a diff without", inside("Diff"), ["A", "B"]],
    ["beside the tabs", inside("CodeTabs", '<Tab label="a">\n\n> [!note] C — not settled yet\n\n</Tab>\n'), ["C", "B"]],
    ["in tabs without a tab", inside("CodeTabs"), ["A", "B"]],
  ])("%s", (_shape, raw, names) => {
    expect(drawn(raw)).toEqual(names);
    expect(topics(raw)).toEqual(names);
  });

  const C = "> [!note] C — not settled yet\n> Lines.";
  const D = A.replace(" A ", " D ");
  /** A note as the text of a list item, after its sign. */
  const item = (sign: string, note = A) => `${sign} ${note.replaceAll("\n", `\n${" ".repeat(sign.length + 1)}`)}`;
  const deeper = (md: string) => md.replaceAll(/^(?=.)/gm, "  ");
  const labels = (note: string) => `- **Rye:** dark\n${note}\n- **Oat:** light\n- **Bran:** rough`;
  const CARD = '<Question id="Q1" to="fag">\n\nRye or oat?\n\n</Question>';
  /** A lane where the item `ticked` stands before one with a note under it. */
  const lane = (ticked: string, note = A) => `<NextMoves>\n<Lane kind="waiting" who="fag">\n\n- [ ] ${ticked}\n- Bread\n${deeper(note)}\n\n</Lane>\n</NextMoves>`;
  test.each([
    ["on the item's own line", `${item("-")}\n\n${B}`, ["A", "B"]],
    ["on a line under it", `- one\n${deeper(A)}\n\n${B}`, ["A", "B"]],
    ["on a line under it, further in", `- one\n    ${A.replace("\n", "\n    ")}\n\n${B}`, ["A", "B"]],
    ["in a list in a list", `- one\n${deeper(item("-"))}\n\n${B}`, ["A", "B"]],
    ["after a blank line in a list in a list", `- one\n  - two\n\n${deeper(deeper(A))}\n\n${B}`, ["A", "B"]],
    ["in an ordered list", `1. one\n${item("2.")}\n\n   ${C.replace("\n", "\n   ")}\n\n${B}`, ["A", "C", "B"]],
    ["in a list with boxes to tick", `- [ ] one\n${deeper(A)}\n- [x] two\n\n${deeper(C)}\n\n${B}`, ["A", "C", "B"]],
    ["right after a box to tick", `- [ ] ${A.split("\n")[0]}\n\n${B}`, ["B"]],
    ["two notes in one item", `${item("-")}\n\n${deeper(C)}\n\n${B}`, ["A", "C", "B"]],
    ["two notes with a text line between them", `${item("-")}\n  text\n${deeper(C)}\n\n${B}`, ["A", "C", "B"]],
    ["after text in the item's later paragraph", `- one\n\n  text\n${deeper(A)}\n\n${B}`, ["A", "B"]],
    ["in the last item, with a paragraph after the list", `- one\n${item("-")}\n\nText\n\n${B}`, ["A", "B"]],
    ["the item's text, then what is under it, then the next item", `${item("-")}\n${deeper(item("-", C))}\n${item("-", B)}`, ["A", "C", "B"]],
    ["without its quote sign", `- ${A.split("\n")[0]!.slice(2)}\n\n${B}`, ["B"]],
    ["a sign that means «more than»", `- > 21 days [!warning] A — not settled yet\n\n${B}`, ["B"]],
    ["a note under a line with that sign", `- > 21 days\n${deeper(A)}\n\n${B}`, ["A", "B"]],
    ["a note under a line with that sign, after a blank line", `- one\n\n  > 21 days\n${deeper(A)}\n\n${B}`, ["B"]],
    ["beside a bold label, a list under another list's item", `- one\n${deeper(labels(deeper(A)))}\n\n${B}`, ["A", "B"]],
    ["beside a bold label in an ordered list", `${labels(deeper(A)).replaceAll(/^-/gm, "1.").replaceAll(/^  >/gm, "   >")}\n\n${B}`, ["A", "B"]],
    ["a line of a quote in an item, not its first", `- > Text\n${deeper(A)}\n\n${B}`, ["B"]],
    ["in a code block in an item", `- one\n\n  \`\`\`md\n${deeper(A)}\n  \`\`\`\n\n${B}`, ["B"]],
    ["beside a check at the end of its line", `- ${A.split("\n")[0]} <Check pr="1" />\n\n${B}`, ["A", "B"]],
    ["in the text beside a bold label", `${labels(deeper(A))}\n\n${B}`, ["B"]],
    ["after a blank line beside a bold label", `${labels(`\n${deeper(A)}\n`)}\n\n${B}`, ["A", "B"]],
    ["beside a bold label, with a list under one of them", `${labels(deeper(A))}\n  - x\n\n${B}`, ["A", "B"]],
    ["beside a bold label, with only a check after one of them", `${labels(deeper(A)).replace("light", '<Check pr="1" />')}\n\n${B}`, ["A", "B"]],
    ["beside a bold label too long for its column", `${labels(deeper(A)).replace("Rye", "Rye ".repeat(20))}\n\n${B}`, ["A", "B"]],
    ["beside a bold label that is long only as it is written", `${labels(deeper(A)).replace("Rye", `[Rye](https://example.com/${"rye".repeat(25)})`)}\n\n${B}`, ["B"]],
    ["beside a bold label that is long only as its link to a page is written", `${labels(deeper(A)).replace("Rye", `[[${"rye".repeat(24)}|Rye]]`)}\n\n${B}`, ["B"]],
    ["beside a bold label, the list in a fold", `<Fold title="F">\n\n${labels(deeper(A))}\n\n</Fold>\n\n${B}`, ["B"]],
    ["beside a bold label, the list in a card", `<Callout>\n\n${labels(deeper(A))}\n\n</Callout>\n\n${B}`, ["A", "B"]],
    ["in a lane", `<NextMoves>\n<Lane kind="you">\n\n- one\n${deeper(A)}\n\n</Lane>\n</NextMoves>\n\n${B}`, ["A", "B"]],
    ["in a lane's list with boxes to tick", `<NextMoves>\n<Lane kind="you">\n\n- [ ] one\n${deeper(A)}\n\n</Lane>\n</NextMoves>\n\n${B}`, ["B"]],
    ["in a lane whose only ticked item is the id of a card it holds", `${lane("**Q1**")}\n\n${CARD}\n\n${B}`, ["A", "B"]],
    ["the same, and a ticked item that says more", `${lane("**Q1**\n- [ ] **Q1** with the baker")}\n\n${CARD}\n\n${B}`, ["B"]],
    ["the same, the card decided", `${lane("**Q1**")}\n\n${CARD}\n\n<DecisionLog>\n\n- **D1** (answers Q1) Rye.\n- ~~**Q1** Rye or oat?~~\n\n</DecisionLog>\n\n${B}`, ["B"]],
    ["the same, the id a link to a page", `${lane("[[Q1]]")}\n\n${CARD}\n\n${B}`, ["B"]],
    ["in two lanes that name one card, the later drawn first, under the summary", `<Tldr>\n\nBread.\n\n</Tldr>\n\n<Callout>\n\n${lane("Q1")}\n\n</Callout>\n\n${lane("Q1", C)}\n\n${CARD}\n\n${B}`, ["C", "B"]],
    ["beside a bold label that its fact-check mark makes too long", `${labels(deeper(A)).replace("Rye", `<Fact v="ok" n="1">${"Rye ".repeat(15)}</Fact>`)}\n\n${B}`, ["A", "B"]],
    ["beside a bold label that only a link's signs make too long", `${labels(deeper(A)).replace("Rye", `[[Rye|${"_r_ ".repeat(18)}]]`)}\n\n${B}`, ["A", "B"]],
    ["in the second list of a rule tree, whose first is the tree", `<RuleTree>\n\n- Is it rye?\n${deeper(A)}\n\nText\n\n${item("-", C)}\n\n</RuleTree>\n\n${B}`, ["C", "B"]],
    ["in a lane on its own, its list with boxes to tick", `<Lane kind="you">\n\n- [ ] one\n${deeper(A)}\n\n</Lane>\n\n${B}`, ["A", "B"]],
  ])("a note in a list: %s", (_shape, raw, names) => {
    expect(drawn(raw)).toEqual(names);
    expect(topics(raw)).toEqual(names);
  });

  test("a note in the steps beside a picture is drawn only in a list under a step", () => {
    const raw = `<Steps src="x.architecture.json">\n\n- one\n${deeper(A)}\n- two\n${deeper(item("-", C))}\n\n</Steps>\n\n${B}`;
    const files: PageFiles = new Map([["x.architecture.json", { ok: true, text: "{}" }]]);
    expect(drawn(raw, files)).toEqual(["C", "B"]);
    expect(topics(raw)).toEqual(["C", "B"]);
  });

  // What a component can hold: nothing, plain blocks, each body one of them draws in its own way, and every component.
  const grid = (...rows: string[]) => [rows[0]!, rows[0]!.replace(/[^|]+/g, "---"), ...rows.slice(1)].join("\n");
  const BODIES = [
    "", "Text.", "- [ ] Step\n- Item", "1. One\n2. Two", grid("| a | b |", "| 1 | 2 |"), "```diff\n+ x\n```",
    `${grid("| Step | Who | What happens |", "| Mix | You | You mix. |", "| Bake | Oven | It bakes. |")}\n\n${grid("| Case | Path | In short |", "| Rye | Mix → Bake | Bread. |")}`,
    grid("| From | To | Protocol | Status | Evidence |", "| Till | Oven | REST | in use | a.ts |"),
    `${grid("| What | A | B |", "| Flour | 1 | 2 |")}\n\n- **A — Rye:** dark\n- **B — Wheat:** light`,
    "- Is it rye?\n  - yes: Dark\n  - no: Light", "- **D1** (answers Q1) Rye, 01.03.",
  ];
  const ATTRS = ' id="Q1" title="t" label="t" src="x.svg" page="x" kind="steps" x="a" choices="A|B" value="1" view="tiles" resolved="2025-03-01"';
  const TAGS = COMPONENT_NAMES.flatMap((name) => [`<${name}>`, `<${name}${ATTRS}>`]);
  const holding = (open: string, body: string) => `${open}\n\n${body}\n\n</${/\w+/.exec(open)![0]}>`;
  const CHILDREN = [...BODIES, ...TAGS.flatMap((tag) => [holding(tag, "Text."), holding(tag, C)])];

  test.each(TAGS.map((tag) => [tag]))("%s: a note before and after anything it can hold, and one inside that", (tag) => {
    for (const child of CHILDREN) {
      const raw = `${holding(tag, `${A}\n\n${child}\n\n${D}`)}\n\n${B}`;
      // Sorted: the reader draws a block's text before its lanes.
      expect({ raw, topics: topics(raw).sort() }).toEqual({ raw, topics: drawn(raw).sort() });
    }
  });

  const inList = (sign: string) => `${sign} one\n${deeper(A)}\n\n   text\n   ${C.replace("\n", "\n   ")}\n   - ${D.replace("\n", "\n     ")}`;
  const LISTS = [inList("-"), inList("1."), inList("- [ ]"), `${inList("-")}\n\nText\n\n${inList("1.")}`, labels(deeper(A)), labels(`\n${deeper(A)}\n`)];
  test.each(TAGS.map((tag) => [tag]))("%s: a note in a list inside it", (tag) => {
    for (const list of LISTS) {
      for (const body of [holding(tag, list), holding(tag, `${BODIES[4]}\n\n${list}`), holding('<Fold title="F">', holding(tag, list)), holding(tag, holding('<Fold title="F">', list)), holding(tag, holding('<Lane kind="you">', list))]) {
        const raw = `${body}\n\n${B}`;
        expect({ raw, topics: topics(raw).sort() }).toEqual({ raw, topics: drawn(raw).sort() });
      }
    }
  });
});

describe("odd text takes no time", () => {
  const long = (unit: string) => unit.repeat(Math.ceil(100_000 / unit.length));
  test.each(["- ", "[", "[[a|", "![", "<a ", "</", "<http://", "{", "`` ` ", "(", ". "])("100 KB of «%s»", (unit) => {
    const odd = long(unit);
    for (const raw of [`> [!note] Yeast ${odd} x\n> Not settled yet.`, `> [!note] Yeast ${odd} x, not settled yet`, `> [!note] Not settled yet\n> ${odd}`, `${odd}\n\n> [!note] Yeast\n> Not settled yet.`]) {
      const start = performance.now();
      expect(topics(raw)).toHaveLength(1);
      expect(performance.now() - start).toBeLessThan(2000);
    }
  }, 60_000);

  test.each([". ", "! ", "? "])("200 KB of «%s» before the first word of what a note is about", (unit) => {
    const start = performance.now();
    expect(topics(`> [!note]\n> Not settled yet. ${long(unit)}${long(unit)}Bread is hot. x`)).toEqual(["Bread is hot"]);
    expect(performance.now() - start).toBeLessThan(2000);
  }, 60_000);
});

describe("what a note is about", () => {
  test.each([
    ["The heat is not settled yet", "The heat"],
    ["Not settled yet: the heat (not settled yet)", "The heat"],
    ["[[Rye bread|Rye]] and `feeId` — not settled yet", "Rye and feeId"],
    ["14. March, not settled yet", "14. March"],
  ])("«%s» is «%s»", (heading, topic) => {
    expect(topics(`> [!warning] ${heading}\n> Lines.`)).toEqual([topic]);
  });

  test("a heading without the words stands as it is written", () => {
    expect(topics("> [!warning] `feeId` in the till.\n> Not settled yet.")).toEqual(["feeId in the till."]);
  });

  test("a heading with nothing else, or none: the first sentence that says something", () => {
    expect(topics("> [!warning] Not settled yet\n> The bakery opens at six. The sign says seven.")).toEqual(["The bakery opens at six"]);
    expect(topics("> [!warning]\n> Not settled yet. the sign says seven.")).toEqual(["The sign says seven"]);
    expect(topics("> [!warning] Not settled yet")).toEqual(["Not settled yet"]);
    expect(topics("> [!warning]\n> The **heat is not\n> settled yet**. It is hot.")).toEqual(["The heat"]);
  });

  test("80 characters at most, cut between two words", () => {
    const [topic] = topics(`> [!warning] 🍞 ${"loaf ".repeat(20)}\n> Not settled yet.`);
    expect([...topic!].length).toBeLessThanOrEqual(OPEN_NOTE_TOPIC_MAX);
    expect(topic).toEndWith("loaf…");
    expect(topics(`> [!warning] ${"x".repeat(80)}\n> Not settled yet.`)).toEqual(["x".repeat(80)]);
  });
});

describe("a wiki's notes", () => {
  let root = "";
  const note = (...about: string[]) => about.map((a) => `> [!warning] ${a} — not settled yet\n> Text.\n`).join("\n");
  const page = (relPath: string, mtimeMs: number, more: Partial<WikiPageMeta> = {}) => ({ relPath, title: path.basename(relPath, ".md"), mtimeMs, ...more }) as WikiPageMeta;
  const put = async (rel: string, text: string) => {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await writeFile(path.join(root, rel), text);
  };
  beforeEach(async () => {
    __forgetOpenNotesForTest();
    root = await testTempDir(path.join(tmpdir(), "open-notes-"));
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  test("the page with most first, then by title; a retired page, a gone one and an explainer left out", async () => {
    await put("b.md", note("One"));
    await put("a.md", note("Two"));
    await put("deep/most.mdx", note("Three", "Four"));
    await put("old.md", note("Five"));
    await put("calm.md", "Bread");
    await put("x.html", note("Six"));
    const pages = [page("b.md", 1), page("a.md", 1), page("deep/most.mdx", 1), page("old.md", 1, { culled: true }), page("calm.md", 1), page("x.html", 1), page("gone.md", 1)];
    const got = await openNotesOf({ root, pages }, "not settled yet");
    expect(got.notes).toBe(4);
    expect(got.pages.map((p) => [p.relPath, p.topics])).toEqual([["deep/most.mdx", ["Three", "Four"]], ["a.md", ["Two"]], ["b.md", ["One"]]]);
  });

  test("a page is read again only when it changed, or when the words did", async () => {
    await put("a.md", note("One"));
    await put("b.md", note("Two"));
    const about = async (a: number, words = "not settled yet") => (await openNotesOf({ root, pages: [page("a.md", a), page("b.md", 1)] }, words)).pages.map((p) => p.topics[0]);
    expect(await about(1)).toEqual(["One", "Two"]);
    await put("a.md", note("Three"));
    await put("b.md", note("Four"));
    await utimes(path.join(root, "b.md"), 1, 1);
    expect(await about(2)).toEqual(["Three", "Two"]);
    expect(await about(2, "settled yet")).toEqual(["Three — not", "Four — not"]);
  });

  test("a page whose time is not known is read again each time", async () => {
    const about = async () => (await openNotesOf({ root, pages: [page("a.md", 1, { mtimeMs: undefined })] }, "not settled yet")).pages.map((p) => p.topics);
    await put("a.md", note("One"));
    expect(await about()).toEqual([["One"]]);
    await put("a.md", note("Two"));
    expect(await about()).toEqual([["Two"]]);
  });
});
