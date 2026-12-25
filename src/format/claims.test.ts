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
      "   card --new",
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

  for (const label of ["### Kilder", "## Sources:", "**Kilder**", "**Sources:**", "**Kilder:** [Loans](/wiki?relPath=Loans.md)", "Kilder:"]) {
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
    ["a short line between the links", `**Kilder**\n${A}\nupdated in 2025\n${B}`],
    ["one paragraph per link", `**Kilder**\n\n${A}\n\n${B}`],
    ["a link with a description", `**Kilder**\n- ${A} – how long you may keep each thing\n- Chapter 2: ${B}`],
    ["links under a name", `**Kilder**\n- The library:\n  - ${A}\n  - ${B}`],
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
    for (const written of [`${url}.`, `**${url}**`, `«${url}», and more`, `${url}|5`]) {
      expect([written, claimsOf(`A book is lent for three weeks, says ${written}`)[0]!.links]).toEqual([written, [url]]);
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
  ["named with no link", `${CHILD}\n\nKilde: lånereglene kapittel 3`, [CHILD]],
  ["a line between the label and the list", `${CHILD}\n\n**Kilder:**\n\nFra fagwikien:\n${LINKS}`, [CHILD]],
  ["links with no label", `${CHILD}\n\n${LOANS}\n\nSe ${FINES}.\n\n${LOANS}\nog ${FINES}`, [CHILD]],
  ["a link on the line after a sentence", `${CHILD}\n${LOANS}`, [CHILD]],
  ["the label in brackets on the line after a sentence", `${CHILD}\n(Kilde: ${LOANS})\n\n${FILM}`, [CHILD, FILM]],
  ["a described link with no bullet, then a sentence", `**Kilder**\n${LOANS} – hvor lenge du kan låne\n${CHILD}`, [CHILD]],
  ["a sentence between two links", `**Kilder**\n${LOANS}\n${CHILD}\n${FINES}`, [CHILD]],
  ["links with a title and a few words", `${CHILD}\n\nSe [Fines for books and films](/wiki?relPath=F.md)\n\n[Fines for books and films](/wiki?relPath=F.md) (updated 2025)`, [CHILD]],
  ["a link with a long title, under a label", `Kilder:\n- [${CHILD} And a few more words](/wiki?relPath=F.md)`, []],
  ["a longer description, with no bullet", `**Kilder**\n${LOANS} – how long you may keep each thing`, []],
  ["a longer text before the link, with a bullet", `**Kilder**\n- The rules in chapter 2, part 4: ${LOANS}`, []],
  ["a line that opens the links, in the same paragraph", `**Kilder**\nFrom the wiki of the library itself:\n${LOANS} – how long`, []],
  ["a label right after a sentence", `${CHILD}\nKilder:\n- ${LOANS} – how long`, [CHILD]],
  ["links around an item that says something", `Kilder:\n- ${LOANS}\n- Children pay 0 kr\n- ${FINES}`, ["Children pay 0 kr"]],
  ["links around an item with a longer text", `Kilder:\n- ${LOANS}\n- Loven om bibliotek kapittel 4 paragraf 2, se ${FINES}\n- ${LOANS}`, ["Loven om bibliotek kapittel 4 paragraf 2, se Fines"]],
]);

rows("a line that says something is a claim, also beside sources", [
  ["words that only begin like a label", "Kilder til feil er at noen glemmer det.\n\nKilden er en brønn i skogen bak huset.\n\nKildeskatt er noe helt annet enn dette.\n\nKilde-enum er en liste med fire verdier.", ["Kilder til feil er at noen glemmer det.", "Kilden er en brønn i skogen bak huset.", "Kildeskatt er noe helt annet enn dette.", "Kilde-enum er en liste med fire verdier."]],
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

rows("a question, and what answers it", [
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

/** The parser's own time is not counted. Measured under 0.2 s each; the limit has room for a slow machine. */
test("an odd answer of 100,000 characters is cut at once", () => {
  const long = (sign: string, end = "") => sign.repeat(Math.ceil(100_000 / sign.length)) + end;
  const slow: string[] = [];
  for (const md of [
    ...[".", ",", ".,;:!?", "(", "()", "”", "\\"].map((sign) => `See https://a.example/${long(sign, "a")}`),
    ...["[", "[[", "![", "[a](", "[a](x ", "[a](((", "<https:", "https://", "<Verdict ", '<Verdict value="', "**a", "_a "].map((sign) => long(sign)),
    ...["*", "- ", "1.", "📚", "ℹ️", "-|", "- | ", ". (", ". A", ", a", "a'", "(og) "].flatMap((sign) => [long(sign, "x"), long(sign, "?")]),
    `Kilder${long(" ", "x")}`, `Kilder i ${long("a ")}`, `Kilder${long("-", "x")}`, `Kilder ${long("(")}`,
    long("`", " a```b"), `a${long("`", " x!")}`, `a${long(" ", "```!")}`, `\`\`\`${long("a", "!")}`,
    ...["a ```\n", "```\n", "```sh\n", "```sh\na\n```\n", "- ```sh\n  a\n\n  b\n  ```\n", "> ```\n> a\n", "| a | b\n", "a | b\n--- | ---\n"].map((lines) => long(lines)),
    ...["Kilder\n", `Kilder: ${LOANS}\n\n`, `${CHILD}\n${LOANS}\n`, `- ${LOANS}\n`, "Who?\n\nMe.\n\n", "Nei, du får ikke gebyr for disse:\n\n"].map((lines) => long(lines)),
    `- a\n${long(`\n  ${CHILD}\n`)}`,
  ]) {
    const start = performance.now();
    parseBlocks(md);
    const parsed = performance.now();
    claimsOf(md);
    const ms = performance.now() - parsed - (parsed - start);
    if (ms > 3000) slow.push(`${Math.round(ms)} ms: ${md.slice(0, 30)}`);
  }
  expect(slow).toEqual([]);
}, 120_000);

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
