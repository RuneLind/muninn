import { describe, expect, test } from "bun:test";
import { truncateOutput } from "../ai/truncate-output.ts";
import { claimsOf } from "../format/claims.ts";
import { parseBlocks } from "../format/markdown-ast.ts";
import { renderWikiHtml } from "../wiki/render.ts";
import { cutPage, fetchedPieces, onlyGaveError, returnedText } from "./pieces.ts";

const PAGE = `# Loans

You may keep a book for **three weeks**.

## Prices

| Thing | Late fee | Note |
|---|---|---|
| Book | 5 kr | per day |
| Film | 10 kr | |

<Callout title="x">
- A child never pays.
</Callout>

\`\`\`
first line of code
second line of code
\`\`\`

## Rooms
A room is free for two hours.`;

const kept = (...returned: string[]) => fetchedPieces(cutPage(PAGE), returned).map(({ heading, text }) => ({ heading, text }));

describe("cutPage", () => {
  test("a row with its column names, a bullet and a sentence, each under its heading", () => {
    expect(kept(PAGE)).toEqual([
      { heading: "Loans", text: "You may keep a book for **three weeks**." },
      { heading: "Prices", text: "Thing: Book · Late fee: 5 kr · Note: per day" },
      { heading: "Prices", text: "Thing: Film · Late fee: 10 kr · Note: –" },
      { heading: "Prices", text: "- A child never pays." },
      { heading: "Rooms", text: "A room is free for two hours." },
    ]);
  });

  test("a long paragraph is cut where a sentence ends, never after «nr.»", () => {
    const a = "The reading room is open every day of the week from nine in the morning, see rule nr. 5 on the board.";
    const b = "It closes at eight in the evening, and the lights go out ten minutes later.";
    expect(cutPage(`${a} ${b}`).pieces.map((p) => p.text)).toEqual([a, b]);
  });

  test("a bracket that opens nothing before a wikilink in a cell stays", () => {
    expect(cutPage("| A | B |\n|---|---|\n| [[x and [[Loans|the loans]] | 5 kr |").pieces[0]!.row!.cells).toEqual(["[[x and [[the loans]]", "5 kr"]);
  });

  test("the column names of a table end with it", () => {
    const table = (a: string, b: string) => `| ${a} | Fee |\n|---|---|\n| ${b} | 5 kr |`;
    expect(cutPage(`${table("Book", "Atlas")}\nThen the films.\n${table("Film", "Heidi")}`).pieces.map((p) => p.row)).toEqual([
      { columns: ["Book", "Fee"], cells: ["Atlas", "5 kr"] },
      undefined,
      { columns: ["Film", "Fee"], cells: ["Heidi", "5 kr"] },
    ]);
  });

  test("a bar inside a cell or a wikilink does not split it, and a last bar may be missing", () => {
    expect(cutPage("| A | B |\n|---|---|\n| x \\| y | [[Loans|the loans]]").pieces[0]!.row).toEqual({ columns: ["A", "B"], cells: ["x | y", "[[the loans]]"] });
  });

  test("the card's text has a space for a line break, no component tag, and every other sign the page shows", () => {
    const runs = (body: string) => cutPage(body).runs.map((r) => r.text);
    expect(runs("| A | B |\n|---|---|\n| x | three weeks<br>can be renewed |").at(-1)).toBe("x · three weeks can be renewed");
    expect(runs('<Callout title="x">A child never pays.</Callout>')).toEqual(["A child never pays."]);
    expect(runs("- At most <maks 5000 kr> a year")).toEqual(["At most <maks 5000 kr> a year"]);
  });

  const A = "The reading room is open every day of the week from nine in the morning, for everyone with a card.";
  const B = "It closes at eight in the evening, and the lights go out ten minutes later.";
  const texts = (body: string) => cutPage(body).pieces.map((p) => p.text);
  const shown = (body: string) => cutPage(body).runs.map((r) => r.text);

  test("a line is never cut inside a link, a wikilink, code or a short bold text", () => {
    for (const whole of [
      "[See the rules of the house here. The next part of them](/wiki?relPath=L.md)",
      "[[Loans|See the rules of the house here. The next part of them]]",
      "`See the rules of the house here. The next part of them`",
      "**See the rules of the house here. The next part of them**",
      "**See the *rules* of the house here. The next part of them**",
      "*See the rules of the house here. The next part of them*",
      "_See the rules of the house here. The next part of them_",
      "~~See the rules of the house here. The next part of them~~",
      '<Fact verdict="ok" note="See the rules of the house here. The next part of them">this</Fact>',
    ]) {
      expect(texts(`${A} Everybody reads ${whole} and then the rest. ${B}`)).toEqual([A, `Everybody reads ${whole} and then the rest.`, B]);
    }
  });

  test("a line is never cut after the number of a date or a paragraph", () => {
    const c = "The new rules of the reading room are in force from";
    for (const number of ["3. Mai 2020", "3. jan. 2020", "**§ 2.** Ledd", "**3.** Mai", "§ 2. Ledd"]) {
      expect(texts(`${A} ${c} ${number} and on. ${B}`)).toEqual([A, `${c} ${number} and on.`, B]);
    }
  });

  test.each([
    "kl. 20.00", "kr. 500", "avs. 2", "No. 5", "s. 12", "mill. 5", "pst. 5", "Prop. 5 L", "nr. 5", "art. 12", "pkt. 3", "sept. 2020",
    "kl. «20.00»", "kl. **20.00**", "**kl.** 20.00", "avs. [2](/wiki?relPath=L.md)", "Dr. Berg", "vs. Berg", "Mr. Berg", "Mrs. Berg", "prof. Berg", "St. Olav", "_Dr. Berg_",
  ])("a line is never cut inside «%s»", (words) => {
    const c = "The new rules of the reading room are in force from";
    expect(texts(`${A} ${c} ${words} and on. ${B}`)).toEqual([A, `${c} ${words} and on.`, B]);
  });

  test.each([
    ["a number after a longer word", "The book is always brought back within the time limit.", "3 days later the fee for it begins to run again."],
    ["a number after a short word and another sign", "Is the reading room really open for all of you?", "3 days a week it is, says the board on the wall."],
    ["a capital after a short word", "The reading room is always open for one and all.", "Most of them have had a card of their own for long."],
    ["a word that only ends as an abbreviation", "The rules are the same through all of next høst.", "Berg reads them out loud to all who come here."],
    ["a short month before a capital", "The new rules of the room are in force from 3. jan.", "The old ones hold until the end of that very day."],
  ])("a sentence still ends before %s", (_, one, two) => {
    expect(texts(`${A} ${one} ${two} ${B}`)).toEqual([A, one, two, B]);
  });

  test("a sentence stands alone from 41 characters, also after another cut", () => {
    const c = "A film is lent for one week, not longer:";
    expect(c).toHaveLength(40);
    expect(texts(`${A} ${c} That is so for all. ${B}`)).toEqual([A, `${c} That is so for all.`, B]);
    expect(texts(`${A} And ${c} That is so for all. ${B}`)).toEqual([A, `And ${c}`, `That is so for all. ${B}`]);
  });

  test("a line is cut from 160 characters, and so is bold text inside one from 161", () => {
    const two = (n: number) => [`${"loaf ".repeat(20)}ends.`, `And ${"so ".repeat(60)}`.slice(0, n - 107) + "."];
    for (const [length, pieces] of [[159, 1], [160, 2]] as const) {
      const line = two(length).join(" ");
      expect(line).toHaveLength(length);
      expect(texts(line)).toHaveLength(pieces);
    }
    for (const [length, pieces] of [[160, 1], [161, 2]] as const) {
      const bold = `**${two(length - 4).join(" ")}**`;
      expect(bold).toHaveLength(length);
      expect(texts(`${bold} in all`)).toHaveLength(pieces);
    }
  });

  test("a line stands whole when a cut would fall in text that the reader drops", () => {
    const line = `${A} See this list of all the rules <https://a.example/x" y. Zed|the rules> on the board. ${B}`;
    expect(texts(line)).toEqual([line]);
    expect(shown(line)).toEqual([`${A} See this list of all the rules the rules on the board. ${B}`]);
  });

  test("only the first sentence of a list item loses the list's sign", () => {
    const date = "3. mai 2020 is the first day of the new rules, and the second is a Monday.";
    const first = "The reading room is open from nine in the morning, for everyone with a ticket.";
    expect(shown(`${first} ${date} ${B}`)).toEqual([first, date, B]);
    expect(shown(`1. ${first} ${date} ${B}`)).toEqual([first, date, B]);
  });

  test("a line that begins with a date keeps its day", () => {
    const rest = "2020 the new rules came into force.";
    const months = "januar februar mars april mai juni juli august september oktober november desember january february march may june july october december jan feb mar apr jun jul aug sep sept okt oct nov des dec MAI Mai";
    const dates = months.split(" ").map((month) => `3. ${month} ${rest}`);
    expect(dates.flatMap(shown)).toEqual(dates);
    expect(shown(`3. jan. ${rest}`)).toEqual([`3. jan. ${rest}`]);
    expect(shown(`17. mai ${rest}\n3.  juni ${rest}\n\n- A list\n  1. mai ${rest}`)).toEqual([`17. mai ${rest}`, `3. juni ${rest}`, "A list", `1. mai ${rest}`]);
    expect(shown(`<Callout title="x">3. mai ${rest}</Callout>`)).toEqual([`3. mai ${rest}`]);
    expect(shown(`<Callout title="mai ${rest}">3. mai ${rest}</Callout>`)).toEqual([`3. mai ${rest}`]);
    expect(shown(`3. mai 2020 ${A} ${B}`)).toEqual([`3. mai 2020 ${A}`, B]);
  });

  test("the number of any other list item is no text", () => {
    for (const item of ["Lend the book.", "Margins are wide.", "Marsvin er ute på lån.", "Desks are free.", "5 books in mai.", "Junior readers.", "May be lent twice.", "may be lent twice."]) {
      expect(shown(`3. ${item}`)).toEqual([item]);
    }
    expect(shown("- mai 2020 was warm.")).toEqual(["mai 2020 was warm."]);
  });

  test("bold text longer than a piece may be is cut at a full stop, and the card has no sign that the page does not show", () => {
    for (const sign of ["**", "*", "_", "~~"]) {
      expect(texts(`${sign}${A} ${B}${sign}`)).toEqual([`${sign}${A}`, `${B}${sign}`]);
      expect(shown(`${sign}${A} ${B}${sign}`)).toEqual([A, B]);
    }
  });

  /** The text of the wiki reader's page, on one line, without the button on a checked fact. */
  const drawn = (body: string) =>
    renderWikiHtml(body, () => undefined)
      .replace(/<button.*?<\/button>/g, "")
      .replace(/<br>|<\/(?:li|strong(?=><div)|div|blockquote|h\d)>|<(?:ul|ol|blockquote|p)[^>]*>/g, " ")
      .replace(/<[^>]*>/g, "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
      .trim();

  test.each([
    `${A} The code LÅN_ÅPENT stands for an open loan, and LOAN_* means every loan in here. ${B}`,
    `${A} The share is 7,8 %* of the price of the book, and 5 * 3 of them are free. ${B}`,
    `${A} See \`**names\` and \`a_b\` here, on the **3**rd floor. ${B}`,
    `**${A} ${B}** ${A} *${B}*`,
    `${A} **Read this first. *And this. Too.* Then go on.** ${B}`,
    `${A} [The rules. All of them](/wiki?relPath=L.md) and [[Loans|the loans. All]] say so. ${B}`,
    `${A} <Fact verdict="ok">The room is warm. It has a stove</Fact> says the board. ${B}`,
    `- ${A} 3. mai 2020 is the first day of it. ${B}\n- [x] a book is lent\n  1. a film too`,
    `> ${A} ${B}\n>\n> - a sign in a quote\n> > a quote in a quote`,
    `1. ${A}\n\n   ${B}\n   - 3. mai`,
    `> [!note] The title\n> ${A} ${B}`,
    `2024. ${B}\n\nThe year is\n   2024. ${B}`,
    `${A}\n\n---\n\n${B}`,
    `- <Callout title="x">A child never pays.</Callout>\n- <Callout title="x">open`,
    `> <Callout title="x">A child never pays.</Callout>`,
    `<Callout title="x">A child never pays.</Callout> And more.`,
    `<Callout title="x">A child never pays.`,
    "~~~\nA line between two tildes.\n~~~",
    `${A} We were 100 %% sure of it in May, and 50 %% sure in June. ${B}`,
    `A book <!-- a note --> is lent %% a note %% for free.\n\n<!-- a note -->\n\n%% a note %%`,
    `<!-- a note\n\n# A heading in it\n- a sign in it\n-->\n\n%%\na note\n%%`,
    `<!--\n\`\`\`\ncode\n\`\`\`\n-->\n\n${B}`,
    "Write `<!-- x -->` and `%% y %%` here, and `<!-- a\nb -->` there.",
    `A book <!-- is lent.\n\nA film %% too.`,
    "   ```\n   code\n   ```\n\n    ```\n    text\n    ```",
  ])("the card has the words that the reader draws: %s", (body) => {
    const code = parseBlocks(body).flatMap((b) => (b.type === "code_block" ? [b.code] : []));
    expect(shown(body).join(" ")).toBe(code.reduce((t, c) => t.replace(c, ""), drawn(body)).replace(/\s+/g, " ").trim());
  });

  test("a component's text is cut as text, also when its title says the same", () => {
    expect(shown(`<Callout title="${A} ${B}">${A} ${B}</Callout>`)).toEqual([A, B]);
  });

  test("a component alone on its line shows its text, and a list of steps its words", () => {
    expect(shown('<Callout title="x">A child never pays.</Callout>\n<Fold title="y"><Callout>- Not on Sundays.</Callout></Fold>')).toEqual(["A child never pays.", "Not on Sundays."]);
    expect(shown("<Checklist>\n- [x] Lend the book.\n- [ ] Take it back.\n</Checklist>")).toEqual(["Lend the book.", "Take it back."]);
  });

  test.each([
    ["a tag over several lines", '<Callout\n  title="secret"\n  kind="warn"\n>'],
    ["a tag with > in a value", '<Lane title="a > b">'],
    ["an HTML tag", '<div class="x">'],
    ["a closing HTML tag", "</div>"],
    ["a line break", "<br>"],
    ["several tags", '<a id="x"></a><br/>'],
    ["an empty quote line", ">"],
    ["a quote of a tag", "> <br>"],
    ["an empty list item", "- \n- <br>"],
    ["a rule", "---"],
  ])("%s is no piece, and not in the text around one", (_, lines) => {
    for (const nl of ["\n", "\r\n"]) {
      const body = `${A}\n\n${lines}\n\n${B}`.replaceAll("\n", nl);
      expect(texts(body)).toEqual([A, B]);
      expect(shown(body)).toEqual([A, B]);
    }
  });

  test("a name between angle brackets is text, also alone on its line", () => {
    expect(shown("At most <maks 5000 kr>\n\n<navn>")).toEqual(["At most <maks 5000 kr>", "<navn>"]);
  });

  test("a heading and a table inside code are code", () => {
    const page = cutPage("```\n# Not a heading\n| A | B |\n|---|---|\n| 1 | 2 |\n```\nA book is lent.");
    expect(page.pieces.map((p) => [p.text, p.heading])).toEqual([["A book is lent.", ""]]);
    expect(page.runs).toHaveLength(1);
  });

  test("code is what the reader draws as code", () => {
    for (const open of ["```", "```ts title=x", "````", "   ```", "    ```", "~~~", "~~~~", "> ```", "- ```", "\t```", "``` a`b"]) {
      for (const close of ["```", "````", "   ```", "    ```", "~~~", "``` x"]) {
        const body = `first\n\n${open}\nunique words\n${close}\n\nlast`;
        const inCode = parseBlocks(body).some((b) => b.type === "code_block" && b.code.includes("unique words"));
        expect([open, close, texts(body).some((t) => t.includes("unique words"))]).toEqual([open, close, !inCode]);
      }
    }
  });

  /** A page of 100,000 characters takes under 0.5 s, an answer under 1 s; the rest is room for a slow machine. */
  const LONG = 100_000;
  const quick = (run: () => unknown) => {
    const start = performance.now();
    run();
    expect(performance.now() - start).toBeLessThan(2_000);
  };
  const fill = (unit: string, length = LONG) => unit.repeat(Math.ceil(length / unit.length));

  test.each([
    ["stars", fill("*")],
    ["quotation marks after a full stop", `Read this.${fill('"')}x`],
    ["closing brackets in a list item", `- ${fill(")")} x`],
    ["spaces", `A book${fill(" ")}x`],
    ["a tag that never ends", `<a${fill(" ")}x`],
    ["a cell of opening brackets", `| ${fill("[")} |`],
    ["lines that begin with a comment's sign", fill("%% a\n")],
    ["a date after a long run of digits in a tag", `<Callout title="${fill("1")}">3. mai 2020</Callout>`],
    ["lines with a comment that never closes", fill("a <!-- b\n")],
    ["rows of one cell with no line under the first", fill("|a|\n")],
    ["rows of two bars", fill("||\n")],
    ["rows of a table with no line under the first", fill("| Book | 5 kr |\n")],
  ])("a page of 100,000 characters is cut at once: %s", (_, body) => quick(() => cutPage(body)), 120_000);

  test.each(["|a|\n", "||\n", "| Book | 5 kr |\n"])("an answer of 100,000 characters is cut at once: lines of %j", (row) => quick(() => claimsOf(fill(row))), 120_000);

  test("a cell of 300,000 characters with wikilinks that never close is cut at once", () => quick(() => cutPage(`| ${fill("[[a|", 3 * LONG)} |`)), 120_000);

  test("an unclosed fence hides nothing", () => {
    expect(cutPage("```\nThe rest is text.").pieces.map((p) => p.text)).toContain("The rest is text.");
  });
});

describe("fetchedPieces", () => {
  test("a line that no tool returned is left out, also when a part of it was", () => {
    expect(kept("  3: You may keep a book for **three", "## Rooms\nA room is free for two hours.")).toEqual([{ heading: "Rooms", text: "A room is free for two hours." }]);
  });

  test("a heading that no tool returned is left out of the prompt, and the piece still has it", () => {
    const [one] = fetchedPieces(cutPage(PAGE), ["Rooms.md:22: A room is free for two hours."]);
    expect(one).toMatchObject({ heading: "", piece: { heading: "Rooms" } });
  });

  test("a row whose column names no tool returned has its cells alone", () => {
    const [row] = fetchedPieces(cutPage(PAGE), ["## Prices", "| Book | 5 kr | per day |"]);
    expect(row).toMatchObject({ heading: "Prices", text: "Book · 5 kr · per day", piece: { row: { columns: ["Thing", "Late fee", "Note"] } } });
  });

  test("a code block fetched in half gives no piece", () => {
    expect(kept("second line of code\n```\n\n## Rooms\nA room is free for two hours.")).toEqual([{ heading: "Rooms", text: "A room is free for two hours." }]);
  });

  test("a page of short lines that a tool returned whole is found at once", () => {
    const body = Array.from({ length: 60_000 }, (_, i) => `a${i}`).join("\n");
    const page = cutPage(body);
    const start = performance.now();
    expect(fetchedPieces(page, [body])).toHaveLength(60_000);
    expect(performance.now() - start).toBeLessThan(2_000);
  }, 120_000);

  test("an empty text fetches nothing", () => expect(kept("")).toEqual([]));
});

describe("what a tool returned", () => {
  test("a text over 16 KB comes out of its wrapper, without its last line", () => {
    const text = `A whole line.\n${"x".repeat(17_000)}\nThe end.`;
    expect(returnedText(truncateOutput(text)!)).toBe("A whole line.");
    expect(returnedText(truncateOutput("y".repeat(17_000))!)).toBe("");
    expect(returnedText("A short text.\nIts last line.")).toBe("A short text.\nIts last line.");
  });

  test("only an error counts for nothing", () => {
    expect(onlyGaveError({ output: '{"error":"Unknown tool: library_find"}' })).toBe(true);
    expect(onlyGaveError({ output: '{"error":"late","rows":[1]}' })).toBe(false);
    expect(onlyGaveError({ output: "{ not json" })).toBe(false);
    expect(onlyGaveError({ output: undefined })).toBe(false);
  });
});
