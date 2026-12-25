import { describe, expect, test } from "bun:test";
import { formatWebHtml } from "../web/web-format.ts";
import { claimsOf, plainText } from "./claims.ts";
import { parseBlocks } from "./markdown-ast.ts";

const texts = (md: string) => claimsOf(md).map((c) => c.text);

describe("claimsOf", () => {
  test("a paragraph, a bullet, a quote and a sum are one claim each", () => {
    const md = [
      "You may keep a book for three weeks,",
      "and a film for one week.",
      "",
      "- Magazines: 2 days",
      "* Maps stay in the library.",
      "",
      "> A lost book is paid for by the borrower.",
      ">",
      "> The price is the price of a new one.",
      "",
      "25 + 9 = 34 kr",
    ].join("\n");
    expect(texts(md)).toEqual([
      "You may keep a book for three weeks, and a film for one week.",
      "Magazines: 2 days",
      "Maps stay in the library.",
      "A lost book is paid for by the borrower. The price is the price of a new one.",
      "25 + 9 = 34 kr",
    ]);
    expect(claimsOf(md).map((c) => c.n)).toEqual([1, 2, 3, 4, 5]);
  });

  test("a paragraph right under its heading is a claim, and the heading is not", () => {
    expect(texts("## Loans\nA loan can be renewed two times.\n### Fines\nThere are no fines for children.")).toEqual([
      "A loan can be renewed two times.",
      "There are no fines for children.",
    ]);
  });

  test("a table, a code block and a component are never claims", () => {
    const md = [
      '<Verdict value="no">No, not without a card.</Verdict>',
      "",
      "You need a library card to borrow a book.",
      "",
      "| Thing | Time |",
      "|---|---|",
      "| Book | three weeks, and it can be renewed |",
      "",
      "```",
      "a line of code that is long enough to count",
      "```",
      "",
      '<Callout title="Note">',
      "A paragraph inside a component is not a claim.",
      "</Callout>",
    ].join("\n");
    expect(texts(md)).toEqual(["You need a library card to borrow a book."]);
  });

  test("each item of a nested list counts, with its further paragraphs and without its code", () => {
    const md = [
      "1. Bring your card.",
      "   - A child needs a parent's signature.",
      "",
      "   The card is free for everyone who lives here.",
      "   ```",
      "   card --new --name of-the-child",
      "   ```",
      "2. Choose a pin code.",
    ].join("\n");
    expect(texts(md)).toEqual([
      "Bring your card.",
      "A child needs a parent's signature.",
      "The card is free for everyone who lives here.",
      "Choose a pin code.",
    ]);
  });

  test("a short line and a line that only opens a list do not count, unless it has a digit", () => {
    expect(texts("Yes, you can.\n\nThese things can be borrowed from the library:\n\n- Books\n\nYou can borrow up to 5 things at a time:\n\n- Films")).toEqual([
      "Books",
      "You can borrow up to 5 things at a time:",
      "Films",
    ]);
  });

  for (const label of ["### Kilder", "## Sources:", "**Kilder**", "**Sources:**", "Kilder:"]) {
    test(`the list of sources is left out: ${label}`, () => {
      expect(texts(`You may keep a book for three weeks.\n\n${label}\n- [Loans](/wiki?relPath=Loans.md)\n- [Fines and lost books](/wiki?relPath=Fines.md)`)).toEqual([
        "You may keep a book for three weeks.",
      ]);
    });
  }

  test("a section after the sources, and a sentence about sources, still count", () => {
    expect(texts("**Kilder**\n- [Loans](/wiki?relPath=Loans.md)\n\n## Also\nThe library is closed on Sundays.")).toEqual(["The library is closed on Sundays."]);
    expect(texts("Sources of light are not allowed in the archive.")).toHaveLength(1);
  });

  const A = "[Loans of books and films](/wiki?relPath=Loans.md)";
  const B = "[Fines and lost books](/wiki?relPath=Fines.md)";
  const LIST = `\n- ${A}\n- ${B}`;
  test.each([
    ["«og»", `Kilder: ${A} og ${B}`],
    ["«and»", `**Sources:** ${A}, and ${B}`],
    ["wikilinks", "**Kilder:** [[Loans of books and films]], [[Fines and lost books]]"],
    ["«Kilde:»", `Kilde: ${A}`],
    ["«Source:»", `Source: ${A}`],
    ["a year after the link", `Kilde: ${A} (oppdatert 2025)`],
    ["the label in an item", `- **Kilder:** ${A}`],
    ["the label in an item, the links under it", `- **Kilder:**\n  - ${A}\n  - ${B}`],
    ["the label as the first item", `- **Kilder:**\n- ${A}\n- ${B}`],
    ["the label in a quote", `> **Kilder**\n> - ${A}\n> - ${B}`],
    ["the label in a quote, the links under it", `> **Kilder**\n${LIST}`],
    ["a numbered heading", `### 3. Kilder${LIST}`],
    ["a closed heading", `## Kilder ##${LIST}`],
    ["a picture before the label", `📚 **Kilder**${LIST}`],
    ["a sign that counts as a letter", `ℹ️ Kilder${LIST}`],
    ["the other bold", `__Kilder__${LIST}`],
    ["«i wikien»", `### Kilder i wikien${LIST}`],
    ["lines without bullets", `**Kilder**\n${A}\n(oppdatert 2025)\n${B}`],
    ["one paragraph per link", `**Kilder**\n\n${A}\n\n${B}`],
    ["a link with a description", `**Kilder**\n- ${A} – how long you may keep each thing\n- Chapter 2: ${B}`],
  ])("a list of sources is no claim: %s", (_, md) => {
    expect(texts(`You may keep a book for three weeks.\n\n${md}`)).toEqual(["You may keep a book for three weeks."]);
  });

  test("the list of sources ends where the links end", () => {
    const last = "A child under six gets a card together with a parent.";
    expect(texts(`**Kilder**${LIST}\n\n${last}\n\nYou can read more in [Loans](/wiki?relPath=Loans.md), and it is free.`)).toEqual([
      last,
      "You can read more in Loans, and it is free.",
    ]);
    expect(texts(`**Kilder:** ${A}\n\n---\n\n${last}`)).toEqual([last]);
    expect(texts(`**Kilder**\n${A}\n${last}`)).toEqual([last]);
    // A closing sentence with a link in it is no source.
    expect(texts(`**Kilder**${LIST}\n\nA lost book is paid for after the rules in ${B}.`)).toEqual([
      "A lost book is paid for after the rules in Fines and lost books.",
    ]);
  });

  test("a label in one item ends with that item", () => {
    expect(texts(`1. A book: three weeks.\n\n   **Kilder:** ${A}\n2. A film: one week, after ${A}.`)).toEqual([
      "A book: three weeks.",
      "A film: one week, after Loans of books and films.",
    ]);
  });

  test("a section about another kind of sources keeps its claims", () => {
    expect(texts("## Kilder\n- Snow melt\n- Two lakes, see [Lakes](/wiki?relPath=Lakes.md)\n\nThe river is longest in June every year.")).toEqual([
      "Snow melt",
      "Two lakes, see Lakes",
      "The river is longest in June every year.",
    ]);
  });

  test("a short paragraph in an item is a claim, and a question goes with its short answer", () => {
    expect(texts("1. **Loans**\n\n   Three weeks.\n2. b")).toEqual(["Loans", "Three weeks.", "b"]);
    expect(texts("1. **How long?**\n\n   Three weeks.\n2. b")).toEqual(["How long? Three weeks.", "b"]);
    expect(texts("- Limit:\n\n  5 books.")).toEqual(["Limit: 5 books."]);
    expect(texts("**How long can you keep a book?**\n\nThree weeks.")).toEqual(["How long can you keep a book? Three weeks."]);
  });

  test("a question with a longer answer or a list under it is left out", () => {
    const answer = "You may keep it for three weeks, and then once more.";
    expect(texts(`**How long can you keep a book?**\n\n${answer}`)).toEqual([answer]);
    expect(texts(`- **How long can you keep a book?**\n\n  ${answer}`)).toEqual([answer]);
    expect(texts("What can be borrowed from the library?\n\n- Books\n- **What else?**\n  - Films")).toEqual(["Books", "Films"]);
    expect(texts("What can be borrowed from the library?\n\n| Thing | Time |\n|---|---|\n| Book | 3 weeks |")).toEqual([]);
    // With no answer under it, it stays; so does a claim that ends in a question.
    expect(texts("Do you want to know more about the fines?")).toHaveLength(1);
    expect(texts("- Has the child a card?\n- Is it valid?")).toHaveLength(2);
    expect(texts(`The fee is 50 kr. Do you have a card?\n\n${answer}`)).toHaveLength(2);
  });

  test("`end` of a question and its answer is after the answer", () => {
    const md = "1. **How long?**\n\n   Three weeks.\n2. b";
    expect(md.slice(0, claimsOf(md)[0]!.end)).toEndWith("Three weeks.");
  });

  const BEFORE = "You need a library card to borrow a book.";
  test.each([
    ["with only its first two lines", "| Thing | How long you may keep it |\n|---|---|"],
    ["with only its first line", "| Thing | How long you may keep it |"],
    ["stopped in a row", "| Thing | Time |\n|---|---|\n| Book | three weeks |\n| Film | one week, and it can not be"],
    ["in a quote", "> | Thing | How long you may keep it |\n> |---|---|\n> | Book | three weeks |"],
    ["with no bar at the start", "Thing | How long you may keep it\n--- | ---\nBook | three weeks, two times"],
    ["with no spaces, and only its first two lines", "|Thing|How long you may keep it|\n|---|---|"],
  ])("a table is no claim: %s", (_, table) => {
    expect(texts(`${BEFORE}\n\n${table}`)).toEqual([BEFORE]);
    expect(texts(`${BEFORE}\n${table}`)).toEqual([BEFORE]);
  });

  test("the text after a table with no bar at the start still counts", () => {
    const after = "A lost book has to be paid for by the borrower.";
    expect(texts(`Thing | Time\n--- | ---\nBook | three weeks, two times\n${after}`)).toEqual([after]);
    expect(texts("Choose books | films when you sign up for a card.")).toHaveLength(1);
  });

  test("a code block that is not closed is no claim", () => {
    expect(texts(`${BEFORE}\n\`\`\`sh\ncard --new --name "someone"\n\n# not a heading, but a comment\ncard --list --all --with-names\n- not a list`)).toEqual([BEFORE]);
    expect(texts(`- ${BEFORE}\n  \`\`\`sh\n  card --new --name "someone"`)).toEqual([BEFORE]);
    expect(texts(`> ${BEFORE}\n> \`\`\`\n> card --new\n> \`\`\`\n\nA film can be kept for one week.`)).toEqual([BEFORE, "A film can be kept for one week."]);
    expect(texts(`> ${BEFORE}\n> \`\`\`\n> card --new\n> \`\`\`\n> A film can be kept for one week.`)).toEqual([`${BEFORE} A film can be kept for one week.`]);
    // The reader opens no code after a bullet, so the next item is text.
    expect(texts("- \`\`\`sh\n  card --new\n- A film: one week")).toEqual(["A film: one week"]);
  });

  test("a claim begins after the badge on its line", () => {
    expect(texts('<Verdict value="no">No</Verdict> You cannot borrow a book without a card.')).toEqual(["You cannot borrow a book without a card."]);
    expect(texts('- <Verdict value="yes" /> Children: free')).toEqual(["Children: free"]);
    expect(texts('Without a card the answer is <Verdict value="no">No</Verdict>')).toEqual(["Without a card the answer is No"]);
  });

  test("`end` is right after the claim's last character, also with CRLF and in a nested item", () => {
    const md = [
      "**Books** are lent for [three weeks](/wiki?relPath=Loans.md).  ",
      "",
      "- A film: one **week**",
      "  - A map: never",
      "",
      "> A lost book has to be paid for.",
      "> ",
      "",
      "The end of the answer, with a full stop.",
    ];
    for (const eol of ["\n", "\r\n"]) {
      const text = md.join(eol);
      expect(claimsOf(text).map((c) => text.slice(0, c.end).split(/\r?\n/).at(-1))).toEqual([
        "**Books** are lent for [three weeks](/wiki?relPath=Loans.md).",
        "- A film: one **week**",
        "  - A map: never",
        "> A lost book has to be paid for.",
        "The end of the answer, with a full stop.",
      ]);
    }
  });

  test("a bare address ends before the sign that follows it", () => {
    const url = "https://wiki.example/wiki?relPath=Loans.md";
    for (const written of [`${url}.`, `**${url}**`, `«${url}», and more`, `${url}|5`, `[${url}]`, `{${url}}.`, `„${url}“`, `‹${url}›`, `${url}– and more`, `${url}— and more`]) {
      expect([written, claimsOf(`A book is lent for three weeks, says ${written}`)[0]!.links]).toEqual([written, [url]]);
    }
  });

  test("a bracket that a bare address opens belongs to it", () => {
    for (const url of ["https://wiki.example/wiki?relPath=Loans[1]", "https://wiki.example/wiki?relPath=Loans{1}"]) {
      expect(claimsOf(`A book is lent for three weeks, says ${url}.`)[0]!.links).toEqual([url]);
    }
  });

  test("the links of a claim are its own", () => {
    const [a, b] = claimsOf("See [Loans](https://wiki.example/wiki?relPath=Loans_(new).md) and <https://a.example/x>, or https://b.example/y.\n\n- [Fines](/wiki?relPath=Fines.md)");
    expect(a!.links).toEqual(["https://wiki.example/wiki?relPath=Loans_(new).md", "https://a.example/x", "https://b.example/y"]);
    expect(a!.text).toBe("See Loans and https://a.example/x, or https://b.example/y.");
    expect(b!.links).toEqual(["/wiki?relPath=Fines.md"]);
  });
});

const CHILD = "All children under six pay nothing at all here.";
const FILM = "A film may be kept for a week.";
const LOANS = "[Loans](/wiki?relPath=Loans.md)";
const FINES = "[Fines](/wiki?relPath=Fines.md)";

/** An answer, and the claims in it. */
type Row = [name: string, md: string, claims: string[]];
const rows = (title: string, all: Row[]) =>
  describe(title, () => {
    test.each(all)("%s", (_, md, claims) => {
      expect(texts(md)).toEqual(claims);
      expect(texts(md.replaceAll("\n", "\r\n"))).toEqual(claims);
    });
  });

rows("code that the parser took for text is no claim, and hides nothing after it", [
  ["begins an item, with an empty line in it", `1. \`\`\`sh\n   a\n\n   b\n   \`\`\`\n2. ${CHILD}`, [CHILD]],
  ["with no language, begins an item, with text after it", `- \`\`\`\n  card --new\n\n  card --old\n  \`\`\`\n\n  ${CHILD}\n- b`, [CHILD, "b"]],
  ["with a backtick in its first line", `Run this:\n\`\`\`sh title="a \`b\`"\nx\n\`\`\`\n${CHILD}`, [CHILD]],
  ["after text on a bullet's line", `- Run: \`\`\`x\n  a\n  \`\`\`\n- ${CHILD}`, [CHILD]],
  ["left open in an item", `- Run this command:\n  \`\`\`sh\n  card --new\n- ${FILM}\n\n${CHILD}`, [FILM, CHILD]],
  ["left open in an item, with no language", `- \`\`\`\n  card --new\n- ${CHILD}`, ["card --new", CHILD]],
  ["left open in a quote", `> ${FILM}\n> \`\`\`sh\n> card --new --name x\n\n${CHILD}`, [FILM, CHILD]],
  ["left open at the end", `${CHILD}\n\n\`\`\`sh\ncard --new\n\ncard --list all the cards in the hall\n\n# all\n- a card`, [CHILD]],
  ["left open at the end, with no language, is text", `${CHILD}\n\n\`\`\`\n\n${FILM}`, [CHILD, FILM]],
  ["left open on an item's own line, with a paragraph after it", `- \`\`\`sh\n  card --new\n\n  ${CHILD}`, [CHILD]],
  ["left open before other code", `\`\`\`sh title="\`b\`"\nx\n\n## Films\n${CHILD}\n\n> \`\`\`\n> a\n> \`\`\``, [CHILD]],
  ["cut off right after its first line", `${CHILD}\n\n\`\`\``, [CHILD]],
  ["in a quote", `> \`\`\`sh\n> card --new --name someone else\n> \`\`\`\n> ${CHILD}`, [CHILD]],
  ["a line with a language inside open code closes nothing", `> \`\`\`md\n> \`\`\`sh\n> card --new --name someone else\n> \`\`\`\n> ${CHILD}`, [CHILD]],
  ["two in one item", `- \`\`\`sh\n  a\n  \`\`\`\n  \`\`\`\n  b\n  \`\`\`\n  ${CHILD}`, [CHILD]],
  ["between two sentences", `${FILM}\n\n\`\`\`sh\ncard --new\n\`\`\`\n\n${CHILD}`, [FILM, CHILD]],
  ["three ticks in a sentence are no fence", `\`\`\`card --new\`\`\` makes a new card for each child.\n\n${CHILD}`, ["card --new makes a new card for each child.", CHILD]],
  ["a line that ends in three ticks, with none after it", `A block of code begins with the sign \`\`\`\n\n${CHILD}`, ["A block of code begins with the sign ```", CHILD]],
]);

rows("a line that begins with a bar is a table only beside other rows", [
  ["a sign for size", "|x| = 5 means that you pay 5 kr or get 5 kr back.", ["|x| = 5 means that you pay 5 kr or get 5 kr back."]],
  ["and one that ends with a bar", "|a| + |b| is at least as large as |a + b|", ["|a| + |b| is at least as large as |a + b|"]],
  ["a line with a bar in it, right after a table", "| a | b |\n|---|---|\n| c | d |\nChoose books | films when you sign up.", ["Choose books | films when you sign up."]],
  ["a line with a bar in it, over a ruler in a quote", "> Choose books | films when you sign up.\n> ---", ["Choose books | films when you sign up. ---"]],
  ["a paragraph after a table", "| a | b |\n|---|---|\n| c | d |\n\n|x| = 5 means that you pay 5 kr.", ["|x| = 5 means that you pay 5 kr."]],
]);

const LINKS = `- ${LOANS}\n- ${FINES}`;
rows("a line that only names sources is no claim", [
  ...["**Kilder og videre lesning**", "### Kilder og videre lesning", "Kilder i fagwikien", "Kilder fra wikien:", "Kilder på wikien", "Kilder brukt:", "Kildene:", "**Kilder:**", "**3. Kilder**", "Sources used:", "Sources I used for this answer:", "Kilder (fagwiki)", "Kildeliste"].map((label): Row => [
    `the label ${label}`, `${CHILD}\n\n${label}\n${LINKS} – alt om gebyr`, [CHILD],
  ]),
  ["«se» before the links", `${CHILD}\n\nKilder: se ${LOANS} og ${FINES}`, [CHILD]],
  ["a few words after the link", `${CHILD}\n\nKilde: ${LOANS}, avsnitt 3 og kapittel 5 i loven`, [CHILD]],
  ["in italics with a date", `${CHILD}\n\n*Kilde: ${LOANS}, sist oppdatert 3. mai 2025*`, [CHILD]],
  ["links with no label", `${CHILD}\n\n${LOANS}\n\nSe ${FINES}.\n\n${LOANS}\nog ${FINES}`, [CHILD]],
  ["a link on the line after a sentence", `${CHILD}\n${LOANS}`, [CHILD]],
  ["the label in brackets on the line after a sentence", `${CHILD}\n(Kilde: ${LOANS})\n\n${FILM}`, [CHILD, FILM]],
  ["a described link with no bullet, then a sentence", `**Kilder**\n${LOANS} – hvor lenge du kan låne\n${CHILD}`, [CHILD]],
  ["a sentence between two links", `**Kilder**\n${LOANS}\n${CHILD}\n${FINES}`, [CHILD]],
  ["links with a title and a few words", `${CHILD}\n\nSe [Fines for books and films](/wiki?relPath=F.md)\n\n[Fines for books and films](/wiki?relPath=F.md) (updated 2025)`, [CHILD]],
  ["a link with a long title, under a label", `Kilder:\n- [${CHILD} And a few more words](/wiki?relPath=F.md)`, []],
  ["a longer description, with no bullet", `**Kilder**\n${LOANS} – how long you may keep each thing`, []],
  ["a longer text before the link, with a bullet", `**Kilder**\n- The rules in chapter 2, part 4: ${LOANS}`, []],
  ["a label right after a sentence", `${CHILD}\nKilder:\n- ${LOANS} – how long`, [CHILD]],
  ["names in code after the label", `${CHILD}\n\nKilde: \`lib/loans.kt\`, \`lib/fines.kt\``, [CHILD]],
  ["a name with no link between two links", `${CHILD}\n\nKilde: nav-wiki ${LOANS} og Confluence ${FINES}.`, [CHILD]],
  ["«likes» after a sign", `${CHILD}\n\n*Kilde: ${LOANS} — 635 likes, 83K views*`, [CHILD]],
  ["a nested list in the label's list", `Kilder:\n- ${LOANS}\n  - ${FINES} – om gebyr`, []],
  ["two words before the name", `Kilder:\n- nav-wiki saken ${LOANS}`, []],
  ["a source that begins with a small letter, on the next line", `**Kilder**\n${LOANS}\nnav-wiki ${FINES}`, []],
  ["a description on the next line", `**Kilder**\n${LOANS} –\nhow long you may keep it`, []],
  ["a label with a small letter, after a sentence", `${CHILD}\nkilde: ${LOANS}`, [CHILD]],
  ["a bare address with a few words after a sign", `Kilder:\n- https://a.example/x: om lån`, []],
  ...["Se også:", "**See also**", "Les mer:", "Read more:", "Further reading", "Relevante kilder:", "Brukte kilder:", "Kilder til svaret:", "Kilder jeg har brukt:", "Sources for this answer:", "Kildehenvisninger:", "Referanser:", "References", "Kilder/referanser:", "3️⃣ Kilder"].map((label): Row => [
    `the label ${label}`, `${CHILD}\n\n${label}\n- ${LOANS} – om lån\n- ${FINES}`, [CHILD],
  ]),
]);

rows("a label reaches no further than the names right after it", [
  ...([
    ["a bold title", "**Priser**"], ["a line that opens a list", "Priser:"], ["a ruler", "---"], ["a table", "| a | b |\n|---|---|\n| c | d |"], ["code", "```\nx\n```"],
    ["a callout", '<Callout title="x">\ny\n</Callout>'], ["a quote", "> Priser"], ["a heading", "## Priser"],
  ] as const).flatMap(([name, block]): Row[] => [
    [`${name} after the list`, `Kilder:\n${LINKS}\n\n${block}\n\n- ${FINES}: 50 kr`, ["Fines: 50 kr"]],
    [`${name} right after the label`, `Kilder:\n\n${block}\n\n- ${FINES}: 50 kr\n- ${LOANS}`, ["Fines: 50 kr", "Loans"]],
  ]),
  ["a list after the list", `Kilder:\n${LINKS}\n\nSee.\n\n1. ${FINES}: 50 kr`, ["Fines: 50 kr"]],
  ["a paragraph after the list", `Kilder:\n${LINKS}\n\n${LOANS}: three weeks for a book`, ["Loans: three weeks for a book"]],
  ["a list after paragraphs", `Kilder:\n\n${LOANS} – om lån\n\n- ${FINES}: 50 kr`, ["Fines: 50 kr"]],
  ["a described item after a label with its names", `- Kilde: ${LOANS}\n- ${LOANS}\n- ${FINES}: 50 kr`, ["Fines: 50 kr"]],
  ["a paragraph after the label's own lines", `**Kilder**\n${LOANS}\n\n${FINES} – a child pays 0 kr`, ["Fines – a child pays 0 kr"]],
  ["a paragraph after a label with its names", `Kilde: ${LOANS}\n\n[A child under six pays nothing.](/x)`, ["A child under six pays nothing."]],
  ["the next item, after a paragraph under the label", `- Kilder:\n\n  ${LOANS} – om lån\n- ${FINES}: 50 kr`, ["Fines: 50 kr"]],
  ["a nested list, after a paragraph under the label", `- Kilder:\n\n  ${LOANS} – om lån\n\n  - ${FINES}: 50 kr`, ["Fines: 50 kr"]],
  ["a paragraph in the item, after the list", `- Kilder:\n  - ${LOANS}\n\n  ${FINES}: 50 kr`, ["Fines: 50 kr"]],
  ["a list after a quote of a label with its names", `> Kilde: ${LOANS}\n\n- ${FINES}: 50 kr`, ["Fines: 50 kr"]],
  ["code that begins on the label's line", `- Kilder: \`\`\`sh\n  card --new\n  \`\`\`\n  ${FINES} – a child pays 0 kr`, ["Fines – a child pays 0 kr"]],
  ["a quote right after the label", `Kilder:\n\n> ${FINES} – a child pays 0 kr`, ["Fines – a child pays 0 kr"]],
  ["a list after a label with its names", `**Kilder:** ${LOANS}\n${LINKS}`, ["Loans", "Fines"]],
  ["the items after one that says something", `Kilder:\n- ${LOANS}\n- Children pay 0 kr\n- ${FINES}`, ["Children pay 0 kr", "Fines"]],
  ["the items after one with a longer text", `Kilder:\n- Loven om bibliotek kapittel 4 paragraf 2, se ${FINES}\n- ${LOANS}`, ["Loven om bibliotek kapittel 4 paragraf 2, se Fines", "Loans"]],
  ["a line that opens a list of links", `**Kilder:**\n\nFra fagwikien:\n${LINKS}`, ["Loans", "Fines"]],
  ["a line that opens the links, in the same paragraph", `**Kilder**\nFrom the wiki of the library itself:\n${LOANS} – how long`, ["From the wiki of the library itself: Loans – how long"]],
  ["an item that opens a list of links", `**Kilder**\n- The library:\n  - ${LOANS}`, ["Loans"]],
  ["a row of a table that was cut off", `Kilder:\n\n| a | b |\n\n${FINES} – a child pays 0 kr`, ["Fines – a child pays 0 kr"]],
  ["the second line of an item", `- A book.\n  Kilder:\n- ${FINES}: 50 kr`, ["A book.", "Fines: 50 kr"]],
]);

rows("a line that says something is a claim, also beside sources", [
  ["words that only begin like a label", "Kilder til feil er at noen glemmer det.\n\nKilden er en brønn i skogen bak huset.\n\nKildeskatt er noe helt annet enn dette.\n\nKilde-enum er en liste med fire verdier.", ["Kilder til feil er at noen glemmer det.", "Kilden er en brønn i skogen bak huset.", "Kildeskatt er noe helt annet enn dette.", "Kilde-enum er en liste med fire verdier."]],
  ["named with no link", "Kilde: lånereglene kapittel 3", ["Kilde: lånereglene kapittel 3"]],
  ...[`Kilde ${LOANS} sier 50 kr per uke.`, `Kilder: ${LOANS} sier 50 kr, ${FINES} sier 70 kr.`, "Kilder i Norge – de fleste er tørre.", "Kilde: loven sier 50 kr per uke.", "Kilder: 3 av 5 er borte for alltid", "Kilder og frister: 14 dager for alle", "Kilder i fjellet er veldig tørre", "Kildene er uenige, så ingenting er bekreftet.", "Andre kilder sier at det er gratis.", "Se også at barn ikke betaler noe", `Kilde: \`fines.kt\` returnerer 50 kr`, "Kilder:\ntil feil er det mange av i år"].map((line): Row => [
    line, line, [plainText(line)],
  ]),
  ["another word after the label's word, and then a link", "Kildene bekrefter begge [Fines for books](/wiki?relPath=F.md)", ["Kildene bekrefter begge Fines for books"]],
  ["words directly after the link, under a label", `Kilder:\n- ${FINES} er 50 kr\n- **${LOANS}** er gratis`, ["Fines er 50 kr", "Loans er gratis"]],
  ["«og» that goes on, under a label", `Kilder:\n- ${LOANS} og filmer er gratis`, ["Loans og filmer er gratis"]],
  ["a sentence after the link, under a label", `Kilder:\n- ${LOANS}. Barn betaler 0 kr.`, ["Loans. Barn betaler 0 kr."]],
  ["a hyphen after the link, under a label", `Kilder:\n- ${FINES}-satsen er 50 kr`, ["Fines-satsen er 50 kr"]],
  ["words before the link, under a label", `Kilder:\n- Barn betaler 0 kr, se ${FINES}`, ["Barn betaler 0 kr, se Fines"]],
  ["a sum under a label", `Kilder:\n- ${FINES}: 25 + 9 = 34`, ["Fines: 25 + 9 = 34"]],
  ["a line that goes on after a link", `**Kilder**\n${LOANS}\nupdated in 2025\n${FINES}`, ["Loans updated in 2025 Fines"]],
  ["a sentence in a wikilink", "[[Loans|A child under six pays nothing.]]", ["A child under six pays nothing."]],
  ["the word in the middle of a sentence", `Dette står i mange andre gode\nkilder: ${LOANS}`, ["Dette står i mange andre gode kilder: Loans"]],
  ["a short sentence that begins with the word", "Kilder i skogen er små og mange.", ["Kilder i skogen er små og mange."]],
  ["a shorter one", "Kilder i skogen er mange.", ["Kilder i skogen er mange."]],
  ["a longer sentence after the label", `Kilde: ${LOANS} says that a child under six pays nothing at all.`, ["Kilde: Loans says that a child under six pays nothing at all."]],
  ["a paragraph under the label, with a link after it", `**Kilder**\n\nChildren pay 0 kr for all films ${FINES}`, ["Children pay 0 kr for all films Fines"]],
  ["a short item under the label, with a link on its next line", `Kilder:\n- Children pay 0 kr.\n  ${FINES}`, ["Children pay 0 kr."]],
  ["one over two lines", "Kilder fra fjellet og elvene gir vann\ntil hele byen gjennom året.", ["Kilder fra fjellet og elvene gir vann til hele byen gjennom året."]],
  ["facts after a label with its link", `Kilde: ${LOANS}\n\n- ${FINES}: 50 kr a week\n- ${LOANS}: three weeks`, ["Fines: 50 kr a week", "Loans: three weeks"]],
  ["facts after a label with a name", `Kilde: lånereglene\n\n- ${FINES}: 50 kr a week`, ["Fines: 50 kr a week"]],
  ["facts after a claim under the label", `Kilder:\n${LINKS}\n\n${FILM}\n\n- ${FINES}: 50 kr`, [FILM, "Fines: 50 kr"]],
  ["facts after a claim under one of the sources", `Kilder:\n- ${LOANS}\n  - ${CHILD}\n- ${FINES}: 50 kr`, [CHILD, "Fines: 50 kr"]],
  ["facts after a heading", `## Kilder\n- ${LOANS}\n\n## Prices\n- ${FINES}: 50 kr`, ["Fines: 50 kr"]],
  ["facts after a heading with its link", `## Kilde: ${LOANS}\n- ${FINES}: 50 kr`, ["Fines: 50 kr"]],
  ["facts after a claim with its own source", `Kilder:\n- ${CHILD}\n  - Kilde: ${LOANS}\n- ${FINES}: 50 kr`, [CHILD, "Fines: 50 kr"]],
  ["facts after a label in an item", `- ${CHILD}\n  - Kilder:\n    - ${LOANS}\n- ${FINES}: 50 kr`, [CHILD, "Fines: 50 kr"]],
  ["facts after an item that is the label", `- **Kilder:**\n  - ${LOANS}\n- ${FINES}: 50 kr`, ["Fines: 50 kr"]],
  ["items that are links, with no label", `You can borrow:\n${LINKS}`, ["Loans", "Fines"]],
  ["a sentence that goes on with a link on the next line", `**Kilder**\n- ${LOANS}\n\nA child gets a card with a parent, and you can read more in\n${FINES}.`, ["A child gets a card with a parent, and you can read more in Fines."]],
  ["the same with no label", `You can read about this in\n${LOANS}\nand in the library.`, ["You can read about this in Loans and in the library."]],
  ["a sentence that begins with a link on its own line", `${LOANS}\nare for three weeks in this library.`, ["Loans are for three weeks in this library."]],
  ["a long link with no full stop", "[A child under six pays nothing for a book that is lost or damaged](/wiki?relPath=Fines.md)", ["A child under six pays nothing for a book that is lost or damaged"]],
  ["a sentence that is a link", "[A child under six pays nothing.](/wiki?relPath=Fines.md)", ["A child under six pays nothing."]],
]);

const a = (n: number) => "a".repeat(n);
rows("one character or one word on each side of every limit", [
  ["a paragraph of 24 characters", a(24), []],
  ["and of 25", a(25), [a(25)]],
  ["a line of 89 characters that opens a list", `${a(88)}:\n- b`, ["b"]],
  ["and of 90", `${a(89)}:\n- b`, [`${a(89)}:`, "b"]],
  ["39 characters about a source", `Kilder:\n- ${LOANS}, ${a(39)}`, []],
  ["and 40", `Kilder:\n- ${LOANS}, ${a(40)}`, [`Loans, ${a(40)}`]],
  ["a link's text of 60 characters", `[${a(60)}](/x)`, []],
  ["and of 61", `[${a(61)}](/x)`, [a(61)]],
  ["three words before the name", `Kilder:\n- nav-wiki den saken ${LOANS}`, ["nav-wiki den saken Loans"]],
  ["24 characters in brackets", `${LOANS} (${a(24)})`, []],
  ["and 25", `${LOANS} (${a(25)})`, [`Loans (${a(25)})`]],
  ["20 characters between «og» and the name", `Kilder:\n- ${LOANS} og ${a(18)} ${FINES}`, []],
  ["and 21", `Kilder:\n- ${LOANS} og ${a(19)} ${FINES}`, [`Loans og ${a(19)} Fines`]],
  ["five words after the label's own", "Kilder i wikien og for svaret", []],
  ["and six", "Kilder i wikien og for svaret her", ["Kilder i wikien og for svaret her"]],
]);

rows("a sign beside a name or a label", [
  ...["/", "·", "•", "→", "+", "&", ";", "|", "-"].map((sign): Row => [`«${sign}» after the link begins a new part`, `Kilder:\n- ${LOANS}${sign === "-" ? "" : " "}${sign} om lån`, []]),
  ["so does a bracket with a longer text", `Kilder:\n- ${LOANS} (${a(25)})`, []],
  ...["–", "—", "|", "-"].map((sign): Row => [`«${sign}» goes on with the label`, `Kilder ${sign} [Fines for books and films](/x)`, []]),
  ...[".", "!", "?"].map((sign): Row => [`«${sign}» ends it`, `Kilder${sign} [Fines for books and films](/x)`, [`Kilder${sign} Fines for books and films`]]),
  ["a label in code names no source", `\`Kilder\`:\n- ${FINES} – om gebyr`, []],
]);

rows("lines of one paragraph that begin with a small letter", [
  ["each is a source of its own", `Kilder:\nnav-wiki ${LOANS} – hvor lenge du kan låne\nnav-wiki ${FINES} – hva et gebyr er`, []],
  ["a sentence goes on over them, also from a source", `Kilder:\n${LOANS} – alle regler\nfor barn og voksne står i\nnav-wiki ${FINES}`, ["Loans – alle regler for barn og voksne står i nav-wiki Fines"]],
]);

rows("a question, and what answers it", [
  ["a few words as the answer, and another question right after them", "Får barn gebyr?\n\nNei\nHva med voksne?", ["Får barn gebyr? Nei"]],
  ["a short answer in a quote", "How long can you keep a book?\n\n> Three weeks.", ["How long can you keep a book? Three weeks."]],
  ["a longer answer in a quote", `Who pays nothing in the library?\n\n> ${CHILD}`, [CHILD]],
  ["a question in a quote, and a short answer", "> How long can you keep a book?\n\nThree weeks.", ["How long can you keep a book? Three weeks."]],
  ["alone in a quote", "> Must a child pay for a lost book?", ["Must a child pay for a lost book?"]],
  ["both short", "Who pays?\n\nThe borrower.", ["Who pays? The borrower."]],
  ["code as the answer", "How do you make a new card for a child?\n\n```\ncard --new\n```", []],
  ["a table in a quote as the answer", "How long can you keep a book?\n\n> | Thing | Time |\n> |---|---|\n> | Book | 3 weeks |", []],
  ["in an item, with text after the list", `- Must a child pay?\n\n${CHILD}`, ["Must a child pay?", CHILD]],
  ["two questions", `Must a child pay for a book?\n\nWho pays for a lost film then?\n\n${CHILD}`, ["Must a child pay for a book?", CHILD]],
  ["a heading after it", `Must a child pay for a book?\n\n## Films\n${FILM}`, ["Must a child pay for a book?", FILM]],
  ["a ruler after it", `Must a child pay for a book?\n\n---\n\n${FILM}`, ["Must a child pay for a book?", FILM]],
  ["after an «if»", `If a book is lost, who pays?\n\n${CHILD}`, [CHILD]],
  ["«right?»", `A lost book costs 500 kr to replace, right?\n\n${CHILD}`, ["A lost book costs 500 kr to replace, right?", CHILD]],
  ["«isn't it?»", `A lost book costs 500 kr, isn't it?\n\n${CHILD}`, ["A lost book costs 500 kr, isn't it?", CHILD]],
  ["«ikke sant?»", `En tapt bok koster 500 kr, ikke sant?\n\n${CHILD}`, ["En tapt bok koster 500 kr, ikke sant?", CHILD]],
  ["a statement on the line before it", `**Barn betaler ikke gebyr for tapte ting**\nHva med voksne?\n\n${CHILD}`, ["Barn betaler ikke gebyr for tapte ting", CHILD]],
  ["a statement before it, and a short answer", "Barn betaler ikke gebyr for tapte ting.\nHva med voksne?\n\n50 kr.", ["Barn betaler ikke gebyr for tapte ting.", "Hva med voksne? 50 kr."]],
  ["a short statement before it", `Barn: gratis.\nHva med voksne som mister en bok?\n\n${CHILD}`, ["Barn: gratis. Hva med voksne som mister en bok?", CHILD]],
  ["a statement before one with a small letter", `Barn under seks betaler ikke gebyr.\nhva med voksne?\n\n${CHILD}`, ["Barn under seks betaler ikke gebyr. hva med voksne?", CHILD]],
  ["a statement that ends in a number", `Et gebyr for barn er kr 50. hva med voksne?\n\n${CHILD}`, ["Et gebyr for barn er kr 50. hva med voksne?", CHILD]],
  ["a statement that ends in «osv.»", `Barn låner bøker, filmer osv. hva med voksne?\n\n${CHILD}`, ["Barn låner bøker, filmer osv. hva med voksne?", CHILD]],
  ["a statement in quotation marks", `«Barn betaler ikke gebyr.» hva med voksne?\n\n${CHILD}`, ["«Barn betaler ikke gebyr.» hva med voksne?", CHILD]],
  ["a statement that ends in «…»", `Barn betaler ikke gebyr … hva med voksne?\n\n${CHILD}`, ["Barn betaler ikke gebyr … hva med voksne?", CHILD]],
  ["a statement that ends in «!», and a number", `Barn betaler ikke gebyr! 50 kr for voksne?\n\n${CHILD}`, ["Barn betaler ikke gebyr! 50 kr for voksne?", CHILD]],
  ["a statement that ends in «!»", `Barn betaler ikke gebyr! hva med voksne?\n\n${CHILD}`, ["Barn betaler ikke gebyr! hva med voksne?", CHILD]],
  ...["Gjelder dette f.eks. for barn under seks?", "Hva koster det fra 1. mai for barn?", "Får barn låne bøker, filmer osv. i sommer?", "Hva betyr «Barn betaler ikke.» i regelen?", "Hvem betaler for det? barn eller voksne?", "Hvem betaler for det? hvor mye koster det?", "Hva med barn som … ikke har kort?"].map((question): Row =>
    [`a point inside the question: ${question}`, `${question}\n\n${CHILD}`, [CHILD]],
  ),
  ["a sentence, and a question with a sign before it", `A lost book costs 500 kr. «Who pays?»?\n\n${CHILD}`, ["A lost book costs 500 kr. «Who pays?»?", CHILD]],
]);

rows("a line that ends in «:»", [
  ["with an answer in it", `Får jeg gebyr?\n\nNei, du får ikke gebyr så lenge du leverer innen den nye fristen:\n- ${FINES}: 50 kr`, ["Nei, du får ikke gebyr så lenge du leverer innen den nye fristen:", "Fines: 50 kr"]],
  ["with a bold answer in it", "**Yes**, a child can borrow all of these things:\n- books", ["Yes, a child can borrow all of these things:", "books"]],
  ["with the answer in its badge", '<Verdict value="no">Nei</Verdict> Du får ikke gebyr så lenge du leverer innen fristen:\n- bøker', ["Du får ikke gebyr så lenge du leverer innen fristen:", "bøker"]],
  ["with a question after the answer", "Nei, du får ikke gebyr for disse bøkene:\nHva med filmer?\n\n- filmer", ["Nei, du får ikke gebyr for disse bøkene: Hva med filmer?", "filmer"]],
  ["with a short answer in it", "Ja, men bare disse:\n- bøker", ["bøker"]],
  ["with a short answer in it, in an item", "- Ja, men bare disse:\n  - bøker", ["bøker"]],
  ["with more in it than an opening", "A child under six who has a card from a parent can borrow these things from the library at no cost:\n- books", ["A child under six who has a card from a parent can borrow these things from the library at no cost:", "books"]],
  ["with a statement before it", "Barn betaler ikke gebyr for tapte ting.\nDette gjelder også:\n- filmer", ["Barn betaler ikke gebyr for tapte ting.", "filmer"]],
  ["with a statement with no full stop before it", "**Barn betaler ikke gebyr for tapte ting**\nDette gjelder også:\n- filmer", ["Barn betaler ikke gebyr for tapte ting", "filmer"]],
  ["with a statement before it, in an item", "- Barn låner gratis\n  Dette gjelder også:\n  - filmer", ["Barn låner gratis", "filmer"]],
  ["with an abbreviation in it", "Dette gjelder f.eks. for:\n- filmer", ["filmer"]],
  ["with one before a capital letter", "Du kan låne disse (Film vs. EØS-film):\n- filmer", ["filmer"]],
  ["with one that can end a sentence", "Barn låner bøker, filmer osv. Dette gjelder også:\n- spill", ["Barn låner bøker, filmer osv. Dette gjelder også:", "spill"]],
  ["with a statement before it on the same line", "Barn betaler ikke noe. Dette gjelder også:\n- filmer", ["Barn betaler ikke noe. Dette gjelder også:", "filmer"]],
  ["with a title before it", "**Lån**\nDisse tingene kan du låne:\n- filmer", ["filmer"]],
  ["over two lines", "Disse tingene kan du låne\nmed deg hjem:\n- filmer", ["filmer"]],
  ["with another before it that says something", "Mer viktig enn hva du kan låne med hjem:\nBarn under seks betaler ikke for noe som blir borte hjemme:\n- filmer", ["Mer viktig enn hva du kan låne med hjem: Barn under seks betaler ikke for noe som blir borte hjemme:", "filmer"]],
  ["with an answer after a sign", "✅ Ja, barn kan låne alle disse tingene:\n- filmer", ["✅ Ja, barn kan låne alle disse tingene:", "filmer"]],
  ["with an answer in it, after a statement with no full stop", `**Barn betaler ikke gebyr**\nJa, barn kan låne alle disse tingene:\n- filmer`, ["Barn betaler ikke gebyr Ja, barn kan låne alle disse tingene:", "filmer"]],
  ["with an answer in it, after a title", "**Priser**\nJa, barn kan låne alle disse tingene:\n- filmer", ["Priser Ja, barn kan låne alle disse tingene:", "filmer"]],
  ["with two after a statement", "**Barn betaler ikke gebyr for tapte ting**\nDette gjelder også:\nFilmer:\n- alle", ["Barn betaler ikke gebyr for tapte ting", "alle"]],
  ["with a word that begins as one", "Neither of these can be borrowed at the desk:\n- books", ["books"]],
  ["with none", "Disse tingene kan du låne med hjem fra biblioteket:\n- bøker", ["bøker"]],
]);

rows("the badge is taken away only where the claim begins", [
  ["on the second line", 'Without a card the answer is\n<Verdict value="no">No</Verdict> for all of the children.', ["Without a card the answer is No for all of the children."]],
  ["on a line of its own before the claim", `<Verdict value="no">No</Verdict>\n${CHILD}`, [CHILD]],
]);

test("`end` is before the code that began on the claim's line, and before the line of sources", () => {
  for (const [md, before] of [
    ["- Make a card with the command here  ```sh\n  card\n  ```", "- Make a card with the command here"],
    [`${CHILD}\nKilde: ${LOANS}`, CHILD],
    [`${CHILD}\n${LOANS}`, CHILD],
  ] as const) {
    expect(md.slice(0, claimsOf(md)[0]!.end)).toBe(before);
  }
});

test("random answers: each fact is in one claim, and no code, table or label is in any", () => {
  let seed = 11;
  const int = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  const pick = <T,>(all: readonly T[]) => all[int(all.length)]!;
  const indent = (text: string, by: string) => text.replaceAll("\n", `\n${by}`);
  let facts = 0;
  const link = () => pick([LOANS, FINES, "https://a.example/x", "[[Loans]]"]);
  const fact = () => {
    const f = `Fact ${++facts}f`;
    return pick([
      `${f} says that a child under six pays nothing.`,
      `**${f}** says that\na child under six pays nothing.`,
      `${link()}: ${f} says that a child under six pays nothing.`,
      `${f} says that a child under six pays nothing.\n${link()}`,
      `${f} says that a child under six pays nothing, as told in\n${link()}.`,
      `Nei, ${f} says that a child under six pays nothing for these things:`,
      `\`\`\`card\`\`\` and ${f} says that a child under six pays nothing.`,
    ]);
  };
  const code = (mark = pick(["```sh", "```", '```ts title="x"'])) => `${mark}\nNOISE --name someone --else\n\n  NOISE\n\`\`\``;
  const block = () =>
    pick([
      fact,
      () => `- ${indent(fact(), "  ")}\n- ${indent(fact(), "  ")}`,
      () => `1. ${indent(fact(), "   ")}\n   - ${indent(fact(), "     ")}\n\n   ${indent(fact(), "   ")}`,
      () => `> ${indent(fact(), "> ")}`,
      () => `${pick(["Kilder:", "**Kilder**", "## Kilder", "Sources used:"])}\n- ${link()}\n- ${link()} – NOISE`,
      () => `(Kilde: ${link()})`,
      code,
      () => `- ${indent(fact(), "  ")}\n  ${indent(code(), "  ")}\n- ${indent(fact(), "  ")}`,
      () => `> ${indent(code(), "> ")}\n> ${indent(fact(), "> ")}`,
      () => "| Thing | Time |\n|---|---|\n| NOISE | three weeks and a day |",
      () => "> | Thing | Time |\n> |---|---|\n> | NOISE | three weeks and a day |",
      () => "## NOISE",
    ])();
  const wrong: string[] = [];
  for (let i = 0; i < 3000 && wrong.length < 3; i++) {
    facts = 0;
    const blocks = Array.from({ length: 1 + int(6) }, block);
    // Last, because the chat pairs its closing fence with the next one in the answer.
    if (int(3) === 0) blocks.push(`- ${indent(code("```sh"), "  ")}\n- ${indent(fact(), "  ")}`, fact());
    const md = blocks.join("\n\n");
    const claims = claimsOf(md);
    const found = claims.flatMap((c) => c.text.match(/Fact \d+f/g) ?? []);
    const ends = claims.every((c, k) => c.end > (claims[k - 1]?.end ?? 0) && /\S/.test(md[c.end - 1] ?? ""));
    const all = Array.from({ length: facts }, (_, k) => `Fact ${k + 1}f`);
    if (String(found) !== String(all) || !ends || claims.some((c) => /NOISE|Kilde|Sources/.test(c.text))) wrong.push(md);
  }
  expect(wrong).toEqual([]);
});

describe("every line, in every place, after everything", () => {
  /** A web address, so that the reader draws a link. */
  const X = "[Priser](https://a.example/wiki?relPath=P.md)";
  /** `KEY` is another word in each line. `says`: whether it is a claim, `item`: only as an item. */
  const LINES: [name: string, line: string, says: boolean | "item"][] = [
    ["a statement", "Regelen KEY gir barn under seks fri adgang.", true],
    ["a statement with a link in it", `Regelen KEY gir barn i ${X} fri adgang.`, true],
    ["one with a link at its end", `Regelen KEY gir barn fri adgang, se ${X}.`, true],
    ["one that begins with a link", `${X} KEY koster 50 kr per uke.`, true],
    ["one that begins with a bold link", `**${X}** KEY koster 50 kr`, true],
    ["one that begins with a label", "Kilder KEY er det få av i år.", true],
    ["one that begins with a label and a colon", "Kilde: KEY sier 50 kr per uke", true],
    ["a label, a link and a verb", `Kilder: ${X} KEY sier 50 kr`, true],
    ["a short statement", "KEY er gratis.", "item"],
    ["a sum", "KEY 25 + 9 = 34", true],
    ["a question", "Hvem betaler for KEY da?", false],
    ["a question after a sentence", "Regelen KEY gjelder for barn. Hvem betaler?", true],
    ["one that begins with a small letter", "Regelen KEY gjelder for barn. hvem betaler?", true],
    ["one that begins with a digit", "Regelen KEY gjelder for barn. 50 kr for voksne?", true],
    ["a line that opens a list", "Dette gjelder KEY også:", false],
    ["one after a sentence", "Barn betaler ikke KEY. Dette gjelder også:", true],
    ["one with a digit", "Du kan låne 5 av disse KEY:", true],
    ["«Ja, …:»", "Ja, barn kan låne alle disse KEY med hjem:", true],
    ["a label alone", "**Kilder**", false],
    ["a label with names", `Kilder: ${X}, ${X}`, false],
    ["a label with names and a few words", `Kilde: nav-wiki ${X} og Confluence ${X}.`, false],
    ["only links", `${X} og ${X}`, false],
    ["a few words after a sign", `${X} – regler for KEY`, false],
    ["a few words before the link", `Fagwikien: ${X}`, false],
    ["a link that is a sentence", "[Regelen KEY gir barn under seks fri adgang.](https://a.example/x)", false],
    ["code", "`lib/KEY.kt`", false],
  ];
  const FIRST = "Regelen FØRST gjelder alle som låner her.";
  const LAST = "Regelen SIST gjelder alle som låner her.";
  const PLACES: [name: string, isItem: boolean, put: (line: string) => string][] = [
    ["alone", false, (l) => l],
    ["first in a paragraph", false, (l) => `${l}\n${LAST}`],
    ["in the middle", false, (l) => `${FIRST}\n${l}\n${LAST}`],
    ["last in a paragraph", false, (l) => `${FIRST}\n${l}`],
    ["in a quote", false, (l) => `> ${l}`],
    ["an item", true, (l) => `- ${l}\n- ${LAST}`],
    ["the last item", true, (l) => `- ${FIRST}\n- ${l}`],
    ["the second line of an item", true, (l) => `- ${FIRST}\n  ${l}`],
    ["an item's second paragraph", true, (l) => `- ${FIRST}\n\n  ${l}`],
    ["a nested item", true, (l) => `- ${FIRST}\n  - ${l}`],
  ];
  const SOURCES = `- ${X}\n- ${X} – om lån`;
  const BEFORE: [name: string, block: string][] = [
    ["nothing", ""],
    ["a statement", "Regelen OVER gjelder alle som låner her."],
    ["a question", "Hvem betaler for dette?"],
    ["an opening line", "Dette gjelder også:"],
    ["a label as a heading", "## Kilder"],
    ["a label in bold", "**Kilder**"],
    ["a label as a line", "Kilder i fagwikien:"],
    ["a label as an item", "- Kilder:"],
    ["a label with names", `Kilde: ${X}`],
    ["the list of a label", `Kilder:\n${SOURCES}`],
    ...["**Priser**", "---", "| a | b |\n|---|---|\n| c | d |", "```\nx\n```", '<Callout title="x">\ny\n</Callout>', "> Priser", "## Priser"].map((b): [string, string] => [`the list of a label, and ${b}`, `Kilder:\n${SOURCES}\n\n${b}`]),
  ];
  /** Another way to see that a line says something: by its length, or by what the
   *  reader shows directly after its first link. */
  const judge = (line: string): boolean => {
    const html = formatWebHtml(line);
    const at = html.indexOf("</a>");
    if (at >= 0) return /^(?:<\/\w+>)?\s(?!og\b)[\wæøå]/i.test(html.slice(at + 4));
    const text = html.replace(/<[^>]*>/g, "").trim();
    return text.length >= 25 && !/[?:]$/.test(text);
  };
  const count = (claims: string[], key: string) => claims.filter((c) => c.includes(key)).length;

  test("the table knows more lines that say something than the judge does", () => {
    expect(LINES.filter(([, line, says]) => says !== true && !line.startsWith("[Regelen") && judge(line)).map(([name]) => name)).toEqual([]);
    expect(LINES.filter(([, line]) => judge(line)).length).toBe(7);
  });

  test("each line that says something is in one claim", () => {
    const AFTER = ["", `\n\n${SOURCES}`, `\n\n## Kilder\n${SOURCES}`, "\n\nRegelen UNDER gjelder alle som låner her."];
    const wrong: string[] = [];
    let seen = 0;
    BEFORE.forEach(([before, block], b) => {
      PLACES.forEach(([where, isItem, put], p) => {
        LINES.forEach(([name, line, says], l) => {
          seen++;
          // What stands after it takes turns: each of the four after every pair of the others.
          const md = [block, put(line.replace("KEY", "nøkkelen"))].filter(Boolean).join("\n\n") + AFTER[(b + p + l) % 4]!;
          const claims = texts(md);
          const keys = ["FØRST", "SIST", "OVER", "UNDER"].filter((key) => md.includes(key));
          if (says === true || (says === "item" && isItem)) keys.push("nøkkelen");
          for (const key of keys) if (count(claims, key) !== 1) wrong.push(`${key}: ${name}, ${where}, after ${before}`);
        });
      });
    });
    expect(seen).toBe(LINES.length * PLACES.length * BEFORE.length);
    expect([...new Set(wrong)].slice(0, 5)).toEqual([]);
  }, 60_000);

  test("in random answers too, with paragraphs of any lines", () => {
    let seed = 7;
    const int = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const pick = <T,>(all: readonly T[]) => all[int(all.length)]!;
    const wrong: string[] = [];
    let seen = 0;
    for (let i = 0; i < 1000 && wrong.length < 3; i++) {
      const keys: string[] = [];
      let k = 0;
      const line = () => {
        const [, text, says] = pick(LINES);
        const key = `nr${String.fromCharCode(97 + (k % 26), 97 + Math.floor(k++ / 26))}k`;
        if (says === true) keys.push(key);
        return text.replace("KEY", key);
      };
      const lines = (indent = "") => Array.from({ length: 1 + int(3) }, line).join(`\n${indent}`);
      const block = () =>
        pick([
          () => lines(),
          () => lines(),
          () => `- ${lines("  ")}\n- ${lines("  ")}`,
          () => `- ${lines("  ")}\n\n  ${lines("  ")}\n- ${lines("  ")}`,
          () => `- ${lines("  ")}\n  - ${lines("    ")}\n  - ${lines("    ")}\n- ${lines("  ")}`,
          () => `> ${lines("> ")}`,
          () => pick(BEFORE)[1].replace("OVER", "over"),
        ])();
      const md = Array.from({ length: 1 + int(5) }, block).join(pick(["\n\n", "\n\n", "\n"]));
      const claims = claimsOf(md);
      const lost = keys.filter((key) => count(claims.map((c) => c.text), key) !== 1);
      const ends = claims.every((c, n) => c.end > (claims[n - 1]?.end ?? 0) && /\S/.test(md[c.end - 1] ?? ""));
      seen += keys.length;
      if (lost.length || !ends) wrong.push(`${lost}\n${md}`);
    }
    expect(wrong).toEqual([]);
    expect(seen).toBeGreaterThan(1_250);
  }, 60_000);

  test("a list of sources as real answers have it gives no claim, after anything", () => {
    const links = [X, X, "[[Lån]]"];
    const forms = ["## Kilder", "**Kilder**", "Kilder:", "Sources:"].flatMap((label) => [
      `${label}\n${links.join("\n")}`, `${label}\n\n${links.join("\n\n")}`, `${label}\n\n${links.map((l) => `- ${l}`).join("\n")}`, `${label}\n${links.map((l) => `- ${l} – om lån`).join("\n")}`,
    ]);
    forms.push(`Kilde: ${X}`, `*Sources: ${links.join(" · ")}*`, `Kilde: nav-wiki ${X} og Confluence ${X}.`, `Kilde: ${X} — 635 likes`, "Kilde: `a.kt`, `b.kt`");
    const wrong = BEFORE.flatMap(([before, block]) =>
      forms.filter((form) => count(texts(`${block}\n\n${form}`), "OVER") !== texts(`${block}\n\n${form}`).length).map((form) => `${before}: ${form}`),
    );
    expect(wrong).toEqual([]);
  });
});

/** The answers that take more than 3 s at 100,000 characters, the parser's own time not
 *  counted (measured: under 0.2 s each). Each is timed at a tenth of that first: one that
 *  grows with the square of its length and takes 3 s there takes 30 ms here. */
function tooSlow(answers: ((length: number) => string)[]): string[] {
  const time = (md: string) => {
    const start = performance.now();
    parseBlocks(md);
    const parsed = performance.now();
    claimsOf(md);
    return performance.now() - parsed - (parsed - start);
  };
  return answers.filter((md) => time(md(10_000)) > 20 && time(md(100_000)) > 3000).map((md) => JSON.stringify(md(60)));
}

test("100,000 of any sign after any beginning are cut at once", () => {
  const signs = ["a", " ", "\t", "\u00a0", "\u2003", "\u200b", "\n", "_", "-", "–", "(", ")", "«", "»", "”", "…", ".", ",", "*", "|", "+", "<", "€", "^", "`", "©", "📚", "👨‍👩‍👧", "ℹ️", "\ud83d", "a ", "og ", ". "];
  const begins = ["Kilder ", "Kilder: ", "[a](b) ", "[", "(", "**", "|", "<", "`", "http://", "5"];
  // With a link at the end, the text before it is read as what names it.
  expect(tooSlow(begins.flatMap((begin) => signs.map((sign) => (length: number) => `${begin}${sign.repeat(Math.ceil(length / sign.length))}x [a](b)`)))).toEqual([]);
}, 60_000);

test("an odd answer of 100,000 characters is cut at once", () => {
  type Of = (length: number) => string;
  const long = (sign: string, end = ""): Of => (length) => sign.repeat(Math.ceil(length / sign.length)) + end;
  const after = (begin: string, md: Of): Of => (length) => begin + md(length);
  expect(tooSlow([
    ...[".", ",", ".,;:!?", "(", "()", "”", "\\"].map((sign) => after("See https://a.example/", long(sign, "a"))),
    ...["[", "[[", "![", "[a](", "[a](x ", "[a](((", "<https:", "https://", "<Verdict ", '<Verdict value="', "**a", "_a "].map((sign) => long(sign)),
    ...["*", "- ", "1.", "📚", "ℹ️", "-|", "- | ", ". (", ". A", ", a", "a'", "(og) "].flatMap((sign) => [long(sign, "x"), long(sign, "?")]),
    after("Kilder", long(" ", "x")), after("Kilder i ", long("a ")), after("Kilder", long("-", "x")), after("Kilder ", long("(")),
    long("`", " a```b"), after("a", long("`", " x!")), after("a", long(" ", "```!")), after("```", long("a", "!")),
    ...["a ```\n", "```\n", "```sh\n", "```sh\na\n```\n", "- ```sh\n  a\n\n  b\n  ```\n", "> ```\n> a\n", "| a | b\n", "a | b\n--- | ---\n"].map((lines) => long(lines)),
    ...["Kilder\n", `Kilder: ${LOANS}\n\n`, `${CHILD}\n${LOANS}\n`, `- ${LOANS}\n`, "Who?\n\nMe.\n\n", "Nei, du får ikke gebyr for disse:\n\n"].map((lines) => long(lines)),
    after("- a\n", long(`\n  ${CHILD}\n`)),
  ])).toEqual([]);
}, 60_000);

/** What the chat shows for a paragraph, on one line. */
const shown = (md: string) =>
  formatWebHtml(md)
    .replace(/<[^>]*>/g, "")
    .replace(/&(lt|gt|quot|amp);/g, (_, c: string) => ({ lt: "<", gt: ">", quot: '"', amp: "&" })[c]!)
    .replace(/\s+/g, " ")
    .trim();

describe("plainText", () => {
  test.each([
    ["a **bold** and an _even_ *better* word", "a bold and an even better word"],
    ["~~old~~ new", "old new"],
    ["2 * 3, 2*3 and user_id stay", "2 * 3, 2*3 and user_id stay"],
    ["`LOAN_*` and `<b>` as written", "LOAN_* and <b> as written"],
    ["5 < 6 and 7 > 6", "5 < 6 and 7 > 6"],
    ["two\n  lines", "two lines"],
    ["at most <maks 5000 kr> and age <AAR> too", "at most <maks 5000 kr> and age <AAR> too"],
    ["a \\*star\\* and <b>a tag</b>", "a \\star\\ and <b>a tag</b>"],
    ["\\[not a link\\] and \\| a bar", "\\[not a link\\] and \\| a bar"],
    ["__bold__ and __init__", "__bold__ and __init__"],
    ["7,8 %* of the income", "7,8 %* of the income"],
    ["[the loans](/wiki?relPath=my page.md) and [x](https://a.example/a b)", "the loans and x"],
    ["[a **bold** link](https://a.example/x_y_z \"title\")", "a bold link"],
    ["![the picture](https://a.example/x.png)", "!the picture"],
    ["<https://a.example/x|the page> or <https://b.example/y>", "the page or https://b.example/y"],
    ["https://a.example/x_y_z, and &amp; as written", "https://a.example/x_y_z, and &amp; as written"],
    ['the answer is <Verdict value="no">No, `x` **not**</Verdict> and <Pill tone="good"> new </Pill>', "the answer is No, x **not** and new"],
    ['here <Verdict value="yes" /> stands alone', "here Yes stands alone"],
    ["a **bold\nover two** lines", "a **bold over two** lines"],
    ["[a](https://a.example/x)*b* and [a](/x)*b*", "ab and a*b*"],
  ])("the same text as the chat shows: %s", (md, text) => {
    expect(shown(md)).toBe(text);
    expect(plainText(md)).toBe(text);
  });

  // The chat's text first, then the claim's.
  test.each([
    ["a line break is a space: the words on its sides are not one", "three weeks<br>and films<BR/>too", "three weeks<br>and films<BR/>too", "three weeks and films too"],
    ["a wikilink is its text, as on a wiki page", "[[Loans|the loans]] and [[Fines]]", "[[Loans|the loans]] and [[Fines]]", "the loans and Fines"],
    ["an address with a bracket in it is no text", "see [Loans](https://a.example/Loans_(new).md) now", "see Loans.md) now", "see Loans now"],
    ["the button of a fact check is no text", 'keep it <Fact v="ok" n="1">**3** weeks</Fact> or less', "keep it 3 weeks✓Claim 1 — confirmed or less", "keep it 3 weeks or less"],
  ])("not the same as the chat, as %s", (_, md, chat, text) => {
    expect(shown(md)).toBe(chat);
    expect(plainText(md)).toBe(text);
  });

  test("the whole address of a link is collected", () => {
    const links: string[] = [];
    plainText('[a](/wiki?relPath=my page.md) [b](https://b.example/x "title") ![c](https://c.example/y.png) [d](/wiki?relPath=New_(a).md)', links);
    expect(links).toEqual(["/wiki?relPath=my page.md", "https://b.example/x", "/wiki?relPath=New_(a).md"]);
  });
});
