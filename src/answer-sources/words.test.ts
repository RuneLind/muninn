import { describe, expect, test } from "bun:test";
import { placesOf, wordsIn } from "./words.ts";

const says = (text: string, words: string) => placesOf(text, words).length > 0;

describe("placesOf", () => {
  // Two ways of writing the same: the page has the one and the claim the other.
  test.each([
    ["5 000 kr", "5000 kr"],
    ["5\u00a0000 kr", "5.000 kr"],
    ["5,000 kr", "5 000 kr"],
    ["5 000,50 kr", "5000.50 kr"],
    ["5,000.50 kr", "5 000,50 kr"],
    ["1 234 567", "1.234.567"],
    ["7,5", "7.5"],
    ["0,125", "0.125"],
    ["7,5%", "7.5 percent"],
    ["5%", "5 %"],
    ["5 prosent", "5 %"],
    ["5 pst.", "5 percent"],
    ["5 promille", "5‰"],
    ["§5", "§ 5"],
    ["5kr", "5 kr"],
    ["10–20", "10-20"],
    ["10 – 20 %", "10-20%"],
    ["1 000–2 000 kr", "1000-2000 kr"],
    ["−5 %", "-5%"],
    ["–5 %", "-5 %"],
    ["5 %–10 %", "5 % – 10 %"],
    ["80 km/h", "80 km / h"],
    ["three-week loan", "three week loan"],
    ["Café", "cafe"],
    ["på", "pa\u030a"],
    ["på-5", "pa\u030a-5"],
    ["constructor", "Constructor"],
  ])("«%s» and «%s» are equal", (one, other) => {
    expect([says(`a ${one} b`, other), says(`a ${other} b`, one)]).toEqual([true, true]);
  });

  test.each([
    ["Bread is baked at SIX", "six"],
    ["the café in the hall", "Cafe"],
    ["six, seven and eight", "six seven"],
    ["a **rye** loaf", "`rye`  loaf"],
    ["the bakeries are open", "bakeriet"],
    ["from 10 - 20 loaves", "10 - 20"],
    ["the fee is 3.5 % of it", "3.5%"],
    ["the fee is 5% of it", "5 %"],
    ["the fee is 5 % of it", "5%"],
    ["the fee is 5% of it", "% of it"],
    ["see §5 there", "§ 5"],
    ["see § 5 there", "§5"],
    ["a loaf is 5kr", "5 kr"],
    ["a loaf is 5 kr", "5kr"],
    ["a loaf is 10-20kr", "10-20 kr"],
    ["see §5a there", "§ 5 a"],
    ["rolls/bread are baked", "bread"],
    ["rolls and bread", "rolls/and"],
    ["a three-week loaf", "three week loaf"],
    ["a three week loaf", "three-week loaf"],
    ["a 3-week loaf", "3 week loaf"],
    ["mellom 10 og 20 %", "20 %"],
    ["a 25 %-rule", "25 %"],
    ["film/book there", "film"],
    ["film/book there", "book"],
    ["film and/or book", "or"],
    ["§§ 5-1 and 5-2", "§ 5-1"],
    ["(42 days) more", "42 days"],
    ["on 01.12.2026.", "01.12.2026"],
    ["at 7:30.", "7:30"],
    ["a loaf is 5 kr", "5"],
    ["the loan's end", "loan"],
    ["on 5. May", "5 May"],
    ["week 5 2026", "2026"],
    ["for 5 (€10 each)", "5"],
    ["a constructor of bakeries", "bakeriet"],
    ["for 100,- kr", "100 kr"],
    ["price 5 € 10 loaves", "5 €"],
    ["the bakeriene are open", "bakeriet"],
    ["fristene there", "fristen"],
    ["form ab-10 / form ab-12", "form ab-10"],
    ["form ab-10 / form ab-12", "form ab-12"],
  ])("«%s» says «%s»", (text, words) => expect(says(text, words)).toBe(true));

  test.each([
    ["sixteen loaves", "six"],
    ["the bread", "breads"],
    ["13,5 and 3,55 and 3.5.1", "3,5 %"],
    ["five weeks, or 5 weeks", "5 %"],
    ["a loaf, or 5 of them", "5 %"],
    ["7.5 kr", "7,5 %"],
    ["7.5kr", "7,5 %"],
    ["kr 7,5 for a loaf", "7,5 %"],
    ["a loaf takes 7,5 hours", "7,5 %"],
    ["see § 7.5 there", "7,5 %"],
    ["see § 5a there", "§ 5"],
    ["15kr", "5 kr"],
    ["form ab12cd", "cd"],
    ["a non-baker", "baker"],
    ["loaf 10/20", "20"],
    ["på", "pa"],
    ["a loaf", "«»"],
    ["the share is 3,5.", "3.5 %"],
    ["the fee is 5% of it", "5"],
    ["see §5 there", "5"],
    ["a loaf is 5kr", "5"],
    ["a loaf is 5kr", "kr"],
    // A number is not a part of a longer one.
    ["7,5 %", "5 %"],
    ["5.000 kr", "5"],
    ["5 000 kr", "000 kr"],
    ["5 000.50 kr", "50 kr"],
    ["15 weeks", "5 weeks"],
    ["7½ %", "7 %"],
    ["7½ %", "7"],
    ["10–20 %", "20 %"],
    ["10–20 %", "10"],
    ["10 – 20 %", "20 %"],
    ["10 – 20 %", "10"],
    ["1 000–2 000 kr", "2 000 kr"],
    ["1 000–2 000 kr", "1 000"],
    ["1. – 5. May", "5. May"],
    ["10, 20 %", "10–20 %"],
    ["§ 5. 1 loan", "§ 5-1"],
    ["883/2004", "883"],
    ["7:30", "30"],
    ["883/2004", "883-2004"],
    // Nor is a number with its sign the bare number.
    ["15 %", "15"],
    ["15 percent", "15"],
    ["a 15-percent fee", "15"],
    ["§ 5", "5"],
    ["-5 %", "5 %"],
    ["€5", "5"],
    ["5 €", "5"],
    ["-5", "5"],
    ["5 kr", "5 %"],
    // What stands right after it belongs to it.
    ["see § 5bis there", "§ 5"],
    ["see § 5a there", "§ 5"],
    ["see § 5-1 there", "§ 5"],
    ["the 2nd week", "2"],
    ["80 km/t there", "80 km"],
    ["80 km / t there", "80 km"],
    ["5 m/s", "5 m"],
    ["5 kr/time", "5 kr"],
    ["5 000/month", "5 000"],
    ["5 %/year", "5 %"],
    // A share has its sign or the word beside it.
    ["7,5", "7,5 %"],
    ["a 7,5-hour day", "7,5 %"],
    ["article 7.5", "7,5 %"],
    ["7.5 Late fees", "7,5 %"],
    // Two cells of a row.
    ["Book · 5 · kr 10", "5 kr"],
    // Words.
    ["AVVENT_DOK_PART", "AVVENT_DOK"],
    ["AVVENT_DOK_PART", "DOK"],
    ["a non-member", "member"],
    ["keep it with", "IT department"],
    ["bakerstreet", "bakeriet"],
    ["bakeri2", "bakeriet"],
    ["bakeristen", "bakeriet"],
    ["loaned", "loaner"],
    ["pa", "på"],
    ["a loan", "%"],
  ])("«%s» does not say «%s»", (text, words) => expect(says(text, words)).toBe(false));

  test("a place goes from the first character of the words to the last", () => {
    const text = "The fee (5 000 kr) or, for café guests, 5000kr.";
    expect(placesOf(text, "5.000 kr").map(([a, z]) => text.slice(a, z))).toEqual(["5 000 kr", "5000kr"]);
    expect(placesOf(text, "CAFE guests").map(([a, z]) => text.slice(a, z))).toEqual(["café guests"]);
  });

  test("a long text is said when it stands there letter for letter, and not when one word differs", () => {
    const words = Array.from({ length: 200 }, (_, i) => `loaf${i % 7}`).join(" ");
    expect(placesOf(`one ${words} two`, words)).toEqual([[4, 4 + words.length]]);
    expect(says(`one ${words} two`, `${words} three`)).toBe(false);
  });

  test("words placed letter for letter in a text are said by it", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const pick = (from: readonly string[]) => from[random(from.length)]!;
    const many = (max: number, one: () => string) => Array.from({ length: 1 + random(max) }, one);
    const word = () => many(9, () => pick([..."abcdeghiklmnoprstuvyæøåéÅBK"])).join("");
    const digits = () => String(random(3) ? random(100) : random(5_000_000));
    const number = () => pick([digits(), `${digits()},${digits()}`, `${digits()}.${digits()}`, "5 000", "1.234.567", "12 000,50", "01.12.2026", "7:30", "7½"]);
    // A number that is a part of something longer comes with all of it, and a
    // number or a minus never stands beside another number of the text around.
    const thing = () =>
      pick([
        word(), word(), word(), number(), `${number()} %`, `${number()}%`, `-${number()}%`, `§ ${number()}`, `§${number()}`, `${number()}${word()}`, `${word()}-${number()}${word()}`,
        `${word()}/${number()}${word()}`, `${word()}_${word()}`, `${word()}_${number()}`, `${number()}–${number()}`, `${number()}/${number()}`, `${number()} ${word()}/${word()}`,
        `${word()}-${word()}`, `€${number()}`, `${number()} €`, `${number()} promille`, `(${number()} ${word()})`, `«${word()}»`, `${number()} · ${word()}`, `${word()}'s`,
      ]);
    // Without words of its own after it, a number would take a sign or a cell from the text around.
    const before = () => `${pick(["", "Bread ", "The baker, ", "Rye. ", "Rolls: ", "So – "])}${pick(["", "(", "«", "“"])}`;
    const after = () => pick(["", ".", ", and", ") more", "» he said", " and more", "! So", " – so", "; rye"]);
    const lost: string[] = [];
    for (let i = 0; i < 20_000; i++) {
      const words = many(4, thing).join(pick([" ", " ", ", ", ". ", " – "]));
      const [head, tail] = [before(), after()];
      const places = placesOf(head + words + tail, words);
      if (!places.some(([a, z]) => a >= head.length && z <= head.length + words.length)) lost.push(`${head}[${words}]${tail}`);
    }
    expect(lost).toEqual([]);
  });
});

describe("wordsIn", () => {
  test.each([
    ["The fee is 5 % now", "5%", "5 %"],
    ["see § 5 there", "§5", "§ 5"],
    ["for 10–20 days", "10-20 days", "10–20 days"],
    ["5000 kr", "5 000 kr", "5000 kr"],
    ["5 000 kr", "5.000 kr", "5 000 kr"],
    ["for 5 kr", "5kr", "5 kr"],
    ["for 5kr", "5 kr", "5kr"],
    ["på time", "pa\u030a", "på"],
    ["for 6 Weeks now", "6 weeks", "6 Weeks"],
    // The signs around the words come along only when the claim has them.
    ["6 weeks", "6 weeks,", "6 weeks"],
    ["6 weeks", "(6 weeks)", "6 weeks"],
    ["6 weeks", "6 weeks!", "6 weeks"],
    ["6 weeks", " «**6** weeks:» ", "6 weeks"],
    ["in 6 weeks now", " 6 weeks ", "6 weeks"],
    ["a (42 days) b", "(42 days)", "(42 days)"],
    ["a (42 days) b", "(42 Days", "(42 days"],
    ["a «fast» mode", "«fast» mode", "«fast» mode"],
    ["so = 2,3 % of it", "= 2,3 %", "= 2,3 %"],
    // Whole words, and a number with what belongs to it.
    ["The fee is 5 % now", "5", "5 %"],
    ["see § 5 there", "5", "§ 5"],
    ["-5 % now", "5 %", "-5 %"],
    ["80 km/t there", "80 km", "80 km/t"],
    ["10–20 % now", "20 %", "10–20 %"],
    ["1 000–2 000 kr", "2 000 kr", "1 000–2 000 kr"],
    ["a non-member", "member", "non-member"],
    ["15 weeks", "5", "15"],
    ["5 000 kr", "000 kr", "5 000 kr"],
    ["the AVVENT_DOK_PART code", "avvent_", "AVVENT_DOK_PART"],
    ["seven percent", "percent", "percent"],
    ["six six six loans", "six six loans", "six six loans"],
    ["İİİİ 15 weeks, 20 days", "5 week", "15 weeks"],
  ])("«%s» has «%s» as «%s»", (claim, words, own) => expect(wordsIn(claim, [words])).toEqual([own]));

  test("each way the claim writes the words counts, and each only once", () => {
    expect(wordsIn("5 % for 5 weeks, then 5 % for 5 days", ["5"])).toEqual(["5 %", "5"]);
    expect(wordsIn("a a a a", ["a a"])).toEqual(["a a"]);
    expect(wordsIn("6 weeks in July", ["july", "July", "6", "six"])).toEqual(["July", "6"]);
  });

  test.each([["four weeks"], ["6 days"], ["60"], ["%"], ["«»"], [""]])("«6 weeks» does not have «%s»", (words) => expect(wordsIn("6 weeks", [words])).toEqual([]));
});

describe("100,000 characters are read at once", () => {
  const N = 100_000;
  const run = (sign: string, n = N) => sign.repeat(n / sign.length);
  test.each([
    ["one letter, and half as many with another at the end", run("a"), `${run("a", N / 2)}b`],
    ["one digit, and half as many with a letter at the end", run("1"), `${run("1", N / 2)}b`],
    ["one digit, and half as many with another at the end", run("1"), `${run("1", N / 2)}2`],
    ["digits, and a short word", run("5"), "kr"],
    ["a short text, and digits", "a 5 b", run("5")],
    ["short words, and half as many with another at the end", run("a "), `${run("a ", N / 2)}b`],
    ["short words, and forty of them", run("a "), `${"a ".repeat(39)}b`],
    ["words with endings", run("bakeriet "), `${run("bakerier ", N / 2)}b`],
    ["quotation marks", `a${run("'\"")}b`, `a${run("'\"")}c`],
    ["quotation marks around", "a", `${run("«")}a${run("»")}`],
    ["groups of digits", run("1 234 567 "), "234 kr"],
    ["groups of digits with dots", `1${run(".234")}5`, "234 kr"],
    ["groups of digits after a space", `1 234${run(".234")}5`, "234 kr"],
    ["words tied together", run("a-"), "a"],
    ["numbers tied together", run("1-"), "1-1"],
    ["slashes", run("5/a/"), "5/a"],
    ["underscores", `a${run("_")}`, "a_"],
    ["spaces", `5${run(" ")}%`, "5 %"],
    ["a word of one letter that stands in one long word", run("a"), "a"],
  ])("%s", (_, text, words) => {
    const start = performance.now();
    placesOf(text, words);
    wordsIn(text, [words]);
    placesOf(words, words);
    expect(performance.now() - start).toBeLessThan(1_500);
  }, 300_000);

  test("25,000 named words", () => {
    const words = Array.from({ length: 500 }, (_, i) => `loaf${i}`);
    const start = performance.now();
    expect(wordsIn(words.join(" "), Array.from({ length: 25_000 }, (_, i) => `${words[i % 500]}${i % 3 ? "" : "."}${" ".repeat(i % 50)}`))).toEqual(words);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
