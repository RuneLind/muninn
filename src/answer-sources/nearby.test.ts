import { describe, expect, test } from "bun:test";
import { wordsAndText } from "./nearby.ts";
import { cutPage } from "./pieces.ts";

/** Words of five letters and a space, `n` characters long. */
const filler = (n: number) => "loaf ".repeat(Math.ceil(n / 5)).slice(0, n - 1) + " ";

describe("wordsAndText", () => {
  // One paragraph, cut into three pieces. The middle one is the place.
  const SENTENCE = "The bakery bakes rye bread on every day of the week, also on Sundays.";
  const page = (before: string, after: string) => cutPage(`## Bread\n${before}${SENTENCE} ${after}`);
  const middle = (p: ReturnType<typeof cutPage>) => p.pieces.find((x) => x.text === SENTENCE)!;

  test("a word 300 characters away is thrown away and in the cut; one 500 away is missing and not in it", () => {
    const p = page(`${filler(400)}. `, `Then ${filler(295)}cinnamon ${filler(190)}cardamom ${filler(100)}.`);
    const { missing, around } = wordsAndText(p, middle(p), ["cinnamon", "cardamom"]);
    expect(missing).toEqual(["cardamom"]);
    expect(around.after).toEndWith("cinnamon");
    expect(around.before.length).toBeLessThanOrEqual(110);
    expect(around).toMatchObject({ sentence: SENTENCE, moreBefore: true, moreAfter: true });
  });

  test("the cut is 110 characters a side, between words, and grows only where a word stands", () => {
    const p = page(`Now ${filler(150)}ginger ${filler(195)}. `, `Then ${filler(400)}.`);
    const plain = wordsAndText(p, middle(p), []).around;
    for (const side of [plain.before, plain.after]) {
      expect(side.length).toBeGreaterThan(95);
      expect(side.length).toBeLessThanOrEqual(110);
      expect(side.split(/[\s.]+/).every((w) => ["loaf", "", "Then"].includes(w))).toBe(true);
    }
    const grown = wordsAndText(p, middle(p), ["ginger"]);
    expect(grown.missing).toEqual([]);
    expect(grown.around.before).toStartWith("ginger");
    expect(grown.around.after).toBe(plain.after);
  });

  test("the day of a date that begins a line is said, and the card shows it", () => {
    const p = cutPage("## Loans\n\n3. mai 2020 the new rules came into force.");
    expect(wordsAndText(p, p.pieces[0]!, ["3. mai 2020"])).toMatchObject({ missing: [], around: { sentence: "3. mai 2020 the new rules came into force." } });
  });

  test("the nearest place of a word decides the cut", () => {
    const p = page("", `Then ginger ${filler(250)}ginger.`);
    expect(wordsAndText(p, middle(p), ["ginger"]).around.after.length).toBeLessThanOrEqual(110);
  });

  test("the signs right beside a word come along in the cut", () => {
    const before = page(`${filler(20)}(ginger) ${filler(200)}. `, "");
    expect(wordsAndText(before, middle(before), ["ginger"]).around.before).toStartWith("(ginger) ");
    const after = page("", `Then ${filler(200)}(ginger). ${filler(20)}`);
    expect(wordsAndText(after, middle(after), ["ginger"]).around.after).toEndWith(" (ginger).");
  });

  test("the sentences of one line have a space between them, also under the page's second heading", () => {
    const [one, two] = ["A card is free for everyone who lives in the town.", "A child gets one together with a parent or a teacher."];
    const p = cutPage(`# Films\nA film.\nA map.\n## Cards\n${one} ${two} ${SENTENCE}`);
    expect(wordsAndText(p, middle(p), []).around.before).toBe(`${one} ${two} `);
  });

  test("a word cut in two at the edge is not found", () => {
    const p = page("", `Then ${filler(338)}gingerbread.`);
    expect(wordsAndText(p, middle(p), ["ginger"]).missing).toEqual(["ginger"]);
  });

  test("a word in the heading is said, and the cut stays", () => {
    const p = page("", "");
    expect(wordsAndText(p, middle(p), ["bread", "rolls"])).toMatchObject({ missing: ["rolls"], around: { after: "", moreAfter: false } });
  });

  test("a heading far above is still said", () => {
    const p = cutPage(`## Saffron\n${filler(500)}.\n${SENTENCE}`);
    expect(wordsAndText(p, middle(p), ["saffron"]).missing).toEqual([]);
  });

  test("code beside the sentence neither says a word nor is shown", () => {
    const p = cutPage(`${SENTENCE}\n\`\`\`\noven = saffron\n\`\`\`\nThe shop is next door.`);
    const { missing, around } = wordsAndText(p, middle(p), ["saffron"]);
    expect(missing).toEqual(["saffron"]);
    expect(around.after.trim()).toBe("The shop is next door.");
  });

  test("a row is read with its heading and columns, and never with the rows beside it", () => {
    const p = cutPage("## Fees\n| Bread | Fee | Day |\n|---|---|---|\n| Rye | 3.5 | Monday |\n| Wheat | 4.5 | Friday |");
    expect(wordsAndText(p, p.pieces[0]!, ["3.5", "rye 3.5", "fees", "day", "Friday", "4.5"])).toEqual({
      missing: ["Friday", "4.5"],
      around: { before: "", sentence: "Rye · 3.5 · Monday", after: "", moreBefore: false, moreAfter: false },
    });
  });

  // The place is «A book is lent.», and «saffron» stands under another heading.
  const PLACE = "A book is lent.";
  test.each([
    ["the next heading", `## Loans\n${PLACE}\n## Films\nSaffron.`, "", ""],
    ["the heading before", `## Films\nSaffron.\n## Loans\n${PLACE}`, "", ""],
    ["text before the page's first heading", `Saffron.\n\n# Loans\n${PLACE}`, "", ""],
    ["a place before the first heading", `Read this.\n${PLACE}\n# Saffron\nA film.`, "Read this.\n", ""],
    ["two headings after each other", `# Saffron\n## Loans\n${PLACE}\n## Films\n### Saffron\nA film.`, "", ""],
    ["a smaller heading inside the section", `## Loans\n${PLACE}\n### Films\nSaffron.`, "", ""],
    ["a heading that repeats", `## Loans\nSaffron.\n## Loans\n${PLACE}\n## Loans\nSaffron.`, "", ""],
    ["headings inside components", `<Callout title="x">\n## Films\nSaffron.\n</Callout>\n<Fold title="y">\n## Loans\n${PLACE}\n</Fold>\nAsk us.\n<Fold title="z">\n## Films\nSaffron.\n</Fold>`, "", "\nAsk us."],
    ["the last section, with more in it", `## Films\nSaffron.\n## Loans\nRead this.\n${PLACE}\nAsk us.`, "Read this.\n", "\nAsk us."],
  ])("the text around stays under the sentence's own heading: %s", (_, body, before, after) => {
    const p = cutPage(body);
    expect(wordsAndText(p, p.pieces.find((x) => x.text === PLACE)!, ["saffron"])).toEqual({
      missing: ["saffron"],
      around: { before, sentence: PLACE, after, moreBefore: false, moreAfter: false },
    });
  });

  test("a line in a quote that looks like a heading is text to the reader, and ends no section", () => {
    const p = cutPage(`${PLACE}\n\n> ## Films\n> Saffron.`);
    expect(wordsAndText(p, p.pieces[0]!, ["saffron"])).toMatchObject({ missing: [], around: { after: "\n## Films\nSaffron." } });
  });

  test("the text goes on when there is more under the same heading, and only then", () => {
    const long = `Then ${filler(200)}.`;
    const more = (body: string) => {
      const p = cutPage(body);
      const { moreBefore, moreAfter } = wordsAndText(p, p.pieces.find((x) => x.text === PLACE)!, []).around;
      return [moreBefore, moreAfter];
    };
    expect(more(`## Films\n${long}\n## Loans\n${PLACE}\n${long}`)).toEqual([false, true]);
    expect(more(`## Loans\n${long}\n\n${PLACE}\n## Films\n${long}`)).toEqual([true, false]);
  });

  // One row under one heading: the named word is said, or it is missing.
  const inRow = (cell: string, word: string, heading = "Fees") => {
    const p = cutPage(`## ${heading}\n| Loaf | Fee |\n|---|---|\n| Rye | ${cell} |`);
    return wordsAndText(p, p.pieces[0]!, [word]).missing.length === 0;
  };

  test.each([
    ["5%", "5 %"],
    ["**5** %", "5 percent"],
    ["7,5 percent", "7.5 %"],
  ])("a cell «%s» says «%s»", (cell, word) => expect(inRow(cell, word)).toBe(true));

  test.each([
    ["5", "5 %"],
    ["**5**", "5%"],
    ["7.5", "7,5 %"],
    ["5 kr", "5 %"],
    ["5 weeks", "5 %"],
    ["7.5 kr", "7,5 %"],
    ["7.5 to 9", "7,5 %"],
  ])("a cell «%s» does not say «%s»", (cell, word) => expect(inRow(cell, word)).toBe(false));

  test.each([["Section 5", "5 %"], ["5", "5 %"], ["Section 7.5", "7,5 %"], ["7.5", "7,5 %"]])("a row's heading «%s» does not say «%s»", (heading, word) =>
    expect(inRow("free", word, heading)).toBe(false));

  test("a column's name and the cell under it are not read as one number", () => {
    const p = cutPage("## Fees\n| Loaf | Week 1 | Week |\n|---|---|---|\n| Rye | 500 kr | 5 | kr 10 |");
    const words = ["1 500 kr", "5 kr", "500 kr", "week 5"];
    expect(wordsAndText(p, p.pieces[0]!, words).missing).toEqual(["1 500 kr", "5 kr"]);
  });

  test.each([["## 7.5 Late fees\nA book has a fee.\n"], ["## Fees\nA book has a fee.\n7.5 Films\n"], ["## Fees\nA book has a fee.\nA film has 7,5 of them.\n"]])(
    "a decimal without its sign near a sentence is no share: %j",
    (body) => {
      const p = cutPage(body);
      const { missing } = wordsAndText(p, p.pieces[0]!, ["7,5 %", "7,5"]);
      expect(missing).toEqual(["7,5 %"]);
    },
  );
});
