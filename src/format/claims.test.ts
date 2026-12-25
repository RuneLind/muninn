import { describe, expect, test } from "bun:test";
import { formatWebHtml } from "../web/web-format.ts";
import { claimsOf, plainText } from "./claims.ts";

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
