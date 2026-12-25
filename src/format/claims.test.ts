import { describe, expect, test } from "bun:test";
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
    expect(texts("**Kilder**\n- Loans\n\n## Also\nThe library is closed on Sundays.")).toEqual(["The library is closed on Sundays."]);
    expect(texts("Sources of light are not allowed in the archive.")).toHaveLength(1);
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

  test("the links of a claim are its own", () => {
    const [a, b] = claimsOf("See [Loans](https://wiki.example/wiki?relPath=Loans_(new).md) and <https://a.example/x>, or https://b.example/y.\n\n- [Fines](/wiki?relPath=Fines.md)");
    expect(a!.links).toEqual(["https://wiki.example/wiki?relPath=Loans_(new).md", "https://a.example/x", "https://b.example/y"]);
    expect(a!.text).toBe("See Loans and https://a.example/x, or https://b.example/y.");
    expect(b!.links).toEqual(["/wiki?relPath=Fines.md"]);
  });
});

describe("plainText", () => {
  test.each([
    ["a **bold** and an _even_ *better* word", "a bold and an even better word"],
    ["2 * 3, 2*3 and user_id stay", "2 * 3, 2*3 and user_id stay"],
    ["`LOAN_*` and `<b>` as written", "LOAN_* and <b> as written"],
    ["[[Loans|the loans]] and [[Fines]]", "the loans and Fines"],
    ["a \\*star\\* and <b>a tag</b>", "a *star* and a tag"],
    ["5 < 6 and 7 > 6", "5 < 6 and 7 > 6"],
    ["two\n  lines", "two lines"],
  ])("%s", (md, text) => expect(plainText(md)).toBe(text));
});
