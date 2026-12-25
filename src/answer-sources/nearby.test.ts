import { describe, expect, test } from "bun:test";
import { placesOf, wordsAndText } from "./nearby.ts";
import { cutPage } from "./pieces.ts";

const says = (text: string, words: string, inTable = false) => placesOf(text, words, inTable).length > 0;
/** Words of five letters and a space, `n` characters long. */
const filler = (n: number) => "loaf ".repeat(Math.ceil(n / 5)).slice(0, n - 1) + " ";

describe("placesOf", () => {
  test.each([
    ["Bread is baked at SIX", "six"],
    ["the café in the hall", "Cafe"],
    ["six, seven and eight", "six seven"],
    ["a **rye** loaf", "`rye`  loaf"],
    ["the bakeries are open", "bakeriet"],
    ["from 10 - 20 loaves", "10 - 20"],
    ["the fee is 3.5 % of it", "3.5%"],
    ["rye 3,5 and wheat 4,5", "3.5 %"],
  ])("«%s» says «%s»", (text, words) => expect(says(text.replace(/\*/g, ""), words)).toBe(true));

  test.each([
    ["sixteen loaves", "six"],
    ["the bread", "breads"],
    ["13,5 and 3,55 and 3.5.1", "3,5 %"],
    ["five weeks, or 5 weeks", "5 %"],
    ["på", "pa"],
    ["a loaf", "«»"],
  ])("«%s» does not say «%s»", (text, words) => expect(says(text, words)).toBe(false));

  test("a table's share may lack its sign, a whole number too", () => {
    expect(says("5", "5 %", true)).toBe(true);
    expect(says("3.5", "3,5 %", true)).toBe(true);
  });
});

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

  test("the nearest place of a word decides the cut", () => {
    const p = page("", `Then ginger ${filler(250)}ginger.`);
    expect(wordsAndText(p, middle(p), ["ginger"]).around.after.length).toBeLessThanOrEqual(110);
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
    expect(wordsAndText(p, p.pieces[0]!, ["3.5 %", "fees", "day", "Friday", "4.5 %"])).toEqual({
      missing: ["Friday", "4.5 %"],
      around: { before: "", sentence: "Rye · 3.5 · Monday", after: "", moreBefore: false, moreAfter: false },
    });
  });
});
