import { describe, expect, test } from "bun:test";
import { placesOf, wordsIn } from "./words.ts";

const says = (text: string, words: string) => placesOf(text, words).length > 0;

describe("placesOf", () => {
  // Two ways of writing the same: the page has the one and the claim the other.
  test.each([
    ["5 000 kr", "5000 kr"],
    ["5\u00a0000 kr", "5.000 kr"],
    ["5\u2009000 kr", "5.000 kr"],
    ["5\u202f000 kr", "5.000 kr"],
    ["5.0001", "5,0001"],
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
    ["three‐week loan", "three week loan"],
    ["three‑week loan", "three week loan"],
    ["form ab-10", "form ab 10"],
    ["form ab‐10", "form ab 10"],
    ["form ab‑10", "form ab 10"],
    ["a 25 %‑rule", "25 % rule"],
    ["± 5", "+- 5"],
    ["≠ 5", "!= 5"],
    ["≠ 5", "!== 5"],
    ["≠ 5", "=/= 5"],
    ["± 5", "+− 5"],
    ["± 5", "+/− 5"],
    ["Café", "cafe"],
    ["på", "pa\u030a"],
    ["på-5", "pa\u030a-5"],
    ["constructor", "Constructor"],
  ])("«%s» and «%s» are equal", (one, other) => {
    expect([says(`a ${one}, b`, other), says(`a ${other}, b`, one)]).toEqual([true, true]);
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
    ["for 5 (€10 each)", "5"],
    ["a constructor of bakeries", "bakeriet"],
    ["the bakeriene are open", "bakeriet"],
    ["fristene there", "fristen"],
    ["form ab-10 / form ab-12", "form ab-10"],
    ["form ab-10 / form ab-12", "form ab-12"],
    ["for € 5 a loaf", "€ 5"],
    ["for kr 5–kr 10 now", "kr 5 – kr 10"],
    ["the 25 %-regelen there", "25 %"],
    ["up 5 %-poeng now", "5 %-poeng"],
    ["up 5 %-poeng now", "5 % poeng"],
    ["for 5 a day", "5"],
    ["see artikkel 14 a there", "artikkel 14a"],
    ["see artikkel 14 a there", "14 a"],
    ["see art. 14 i loven", "art. 14"],
    ["see art. 14 and more", "art. 14"],
    ["the rule: 5 a day", "5"],
    ["for 5 weeks −10 % off", "5 weeks"],
    ["for 20 or -5 there", "20"],
    ["for 20 eller -5 there", "-5"],
    // The article «a», or no rule at all.
    ["Under article 14 a person may leave", "article 14"],
    ["Under section 3 a child pays nothing", "section 3"],
    ["Under annexes 2 a child pays nothing", "annexes 2"],
    ["Under article 14\na person may leave", "article 14"],
    ["Under article 13 (1) a person may leave", "article 13 (1)"],
    ["see § 13 (1) prosent there", "§ 13 (1)"],
    ["That breaks the rule. 5 a day is the most.", "5"],
    ["That is the section. 5 a day", "5"],
    ["there are no 5 a day", "5"],
    ["get 10 points 5 a day", "5"],
    ["see art. 14) a nr. 2", "art. 14"],
    ["see art. 14\nA nr. 2", "art. 14"],
    ["the rule (5) b there", "5"],
    ["(see art. 3, 14) a day", "14"],
    ["That breaks the rule. 5 b there", "5"],
    ["see art. 14 a b there", "art. 14 a"],
    ["see § 5 å there", "§ 5"],
    // A word that only begins as «point», and what comes after the points.
    ["About 5 percent pointed out errors", "5 percent"],
    ["Rundt 5 prosent poengterte dette", "5 %"],
    ["a fee of 5 pst. Points are given", "5 %"],
    ["a fee of 5 %\nPoints are given", "5 %"],
    ["a fee in %-points there", "%"],
    ["the fee is 5 %. points there", "5 %"],
    ["a 5 € point there", "5 €"],
    ["a 20 ° point there", "20 °"],
    ["up 5 %-poeng 2024 there", "2024"],
    ["up 5 % points 10 loaves", "10 loaves"],
    // The dash is the sign of the number after it.
    ["fra 20 til -5 grader", "-5"],
    ["fra 20 til -5 grader", "20"],
    ["i 2024 ga -5 % tap", "2024"],
    ["i 2024 ga -5 % tap", "-5 %"],
    ["for 5 kr -10 % rabatt", "5 kr"],
    ["for 5 kr -10 % rabatt", "-10 %"],
    ["the 5. mai -10 grader", "5. mai"],
    ["for 5 weeks -10. mai", "5 weeks"],
    ["for 5 weeks −10 weeks", "5 weeks"],
    ["for 5 km/h -10 km/t", "-10 km/t"],
    ["for 20 or -5 or 3", "-5"],
    ["for 5 weeks -10, weeks later", "-10"],
    ["fell 5 %. -10 % there", "5 %"],
    ["on 5. May −10. May", "5. May"],
  ])("«%s» says «%s»", (text, words) => expect(says(text, words)).toBe(true));

  test.each([
    ["sixteen loaves", "six"],
    ["a tonsix loaf", "six"],
    ["the bread", "breads"],
    ["the filmene", "filmer"],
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
    ["a non‐member", "member"],
    ["a non‑member", "member"],
    ["keep it with", "IT department"],
    ["bakerstreet", "bakeriet"],
    ["bakeri2", "bakeriet"],
    ["bakeristen", "bakeriet"],
    ["loaned", "loaner"],
    ["pa", "på"],
    ["a loan", "%"],
    // The sign belongs to the 5, the point stands in one of them only, and nobody knows what is whose.
    ["the fee is 5% of it", "% of it"],
    ["on 5. May", "5 May"],
    ["week 5 2026", "2026"],
    ["for 100,- kr", "100 kr"],
    ["price 5 € 10 loaves", "5 €"],
    // Points are another unit than the share.
    ["up 5 %-poeng now", "5 %"],
    ["up 5 %-points now", "5 %"],
    ["up 5%-points now", "5 %"],
    ["up 5 %‑point now", "5 %"],
    ["up 5 percent-points now", "5 %"],
    ["up 5 % points now", "5 %"],
    ["up 5 ‰ points now", "5 ‰"],
    ["up 5 pst. poeng now", "5 %"],
    ["up 5 pct. points now", "5 %"],
    ["up 5 %\npoeng now", "5 %"],
    // The letter names another rule.
    ["see art. 14 a there", "art. 14"],
    ["see artikkel 14 a nr. 2", "artikkel 14"],
    ["see artiklene 14 a og 15", "artiklene 14"],
    ["see article 14 a, first", "article 14"],
    ["see article 14 a", "article 14"],
    ["see article 14 a 15", "article 14"],
    ["see article 14 a nr. 2", "article 14"],
    ["see article 14 a b there", "article 14"],
    ["see article 14 a (first)", "article 14"],
    ["see article 14 A there", "article 14"],
    ["see article 14 b there", "article 14"],
    ["see art. 14 a person", "art. 14"],
    ["see Section 14 B there", "section 14"],
    ["see § 2-13 a there", "§ 2-13"],
    ["see art. 13-2 (1) a there", "art. 13-2 (1)"],
    ["see art. 13 (1) a there", "art. 13 (1)"],
    ["see art. 13(1) a there", "art. 13 (1)"],
    ["see § 13 (1) a there", "§ 13 (1)"],
    ["see art. 14\na nr. 2", "art. 14"],
    ["see § 14\na nr. 2", "§ 14"],
    ["see paragraf 5 a there", "paragraf 5"],
    ["see kapittel 2 a there", "kapittel 2"],
    ["see art. 14 nr. 2 a there", "art. 14 nr. 2"],
    ["see art. 14–15 a there", "art. 14–15"],
    // Another sign than «=».
    ["if n !== 5 loaves", "5 loaves"],
    ["if n =/= 5", "5"],
    ["if n!==5", "5"],
    // Alike on both sides, so it is a range and not a number with its sign.
    ["for 5 weeks -10 weeks", "5 weeks"],
    ["for 5 weeks -10 weeks", "-10 weeks"],
    ["for 5 G -10 G", "5 G"],
    ["for 5 −10 kr", "5"],
    ["for V5% −10 there", "V5%"],
    ["for 5 kr. -10 kr.", "5 kr"],
    ["for 5 pst. -10 pst.", "5 %"],
    ["for 5 %-poeng -10 %-poeng", "5 %-poeng"],
    ["for 5 km/h -10 km/h", "5 km/h"],
    ["fra 5. mai -10. juni", "5. mai"],
    ["fra 5. mai -10. juni", "10. juni"],
    ["from 5 May -10 June", "5 May"],
    ["fra 5. jan. -10. feb.", "5. jan"],
  ])("«%s» does not say «%s»", (text, words) => expect(says(text, words)).toBe(false));

  /** Those of the words, parted by spaces, for which it does not hold. */
  const failing = (words: string, holds: (word: string) => boolean) => words.split(" ").filter((w) => !holds(w));

  test("each word that has a letter after its number, and each that shows that the «a» is the letter", () => {
    const stops = "art arts para paras sec sect kap chap pkt nr";
    const english = "article articles section sections rule rules chapter chapters paragraph paragraphs clause clauses point annex annexes appendix appendices";
    const others =
      "§ artikkel artikkelen artikler artiklene paragraf paragrafen paragrafer paragrafene kapittel kapittelet kapitlet kapitler kapitlene punkt punktet punkter punktene nummer nummeret regel regelen regler reglene vedlegg vedlegget vedleggene ledd leddet leddene avsnitt avsnittet avsnittene bilag bilaget bilagene";
    expect(failing(`${stops} ${english} ${others}`, (w) => !says(`see ${w} 5 b there`, `${w} 5`) && says(`see ${w} 5 there`, `${w} 5`))).toEqual([]);
    expect(failing(stops, (w) => !says(`see ${w}. 5 a there`, `${w}. 5`))).toEqual([]);
    expect(failing(`${english} ${others}`.replace("§ ", ""), (w) => says(`the ${w}. 5 b there`, "5"))).toEqual([]);
    expect(failing(english, (w) => says(`${w} 5 a person may`, `${w} 5`) && !says(`${w} 5 a, then`, `${w} 5`))).toEqual([]);
    expect(failing(`${stops} ${others}`, (w) => !says(`${w} 5 a person may`, `${w} 5`))).toEqual([]);
    const after = "nr no nos og eller and or to of in is are was has may must shall the that which if when applies says";
    expect(failing(after, (w) => !says(`see article 14 a ${w} it`, "article 14"))).toEqual([]);
  });

  test("each word for points, each month, and each word that joins two numbers", () => {
    expect(failing("poeng poenget point points pp pt pts", (w) => !says(`up 5 %-${w} now`, "5 %") && !says(`up 5 % ${w} now`, "5 %") && says(`up 5 %-${w}x now`, "5 %"))).toEqual([]);
    const months =
      "jan januar january feb februar february mar mars march apr april mai may jun june juni jul july juli aug august sep sept september oct okt october oktober nov november dec des december desember";
    expect(failing(months, (w) => !says(`fra 5. ${w} -10. mai`, `5. ${w}`) && !says(`fra 5. mai -10. ${w}`, "5. mai"))).toEqual([]);
    expect(failing("and or to og eller til", (w) => says(`20 ${w} -5 ${w} 3`, "-5"))).toEqual([]);
  });

  // The rule is a list of what is harmless, so these go over every sign there is.
  const SIGNS = Array.from({ length: 0x3000 }, (_, i) => String.fromCodePoint(i)).filter((c) => /[\p{P}\p{S}]/u.test(c));
  /** Brackets, quotation marks, the signs of a sentence, and those that stand between two things. */
  const PARTS = "()[]{}«»“”„‟‘’‚‛‹›\"'`´.,;:!?…¡¿·•|=←→↔⇐⇒⇔";
  /** Of those, the ones that leave one number when no space stands beside them: «5'000», «5.10», «5·10». */
  const JOINS = "‘’‚‛'`´.,:…·•";
  const MARKS = "@✓✗✘●○■□◆◇▪▫◦‣▸►";
  const isMark = (c: string) => MARKS.includes(c) || (/\p{Extended_Pictographic}/u.test(c) && !/[↔-↪⬅-⬇⤴⤵✖➕-➗]/.test(c));
  const saying = (textOf: (c: string) => string, words: string) => SIGNS.filter((c) => says(textOf(c), words)).join("");
  const those = (belongs: (c: string) => boolean) => SIGNS.filter(belongs).join("");

  test("a sign right beside a number belongs to it, but for those that part", () => {
    expect(SIGNS.length).toBeGreaterThan(1_500);
    expect(saying((c) => `a 5${c} b`, "5")).toBe(those((c) => PARTS.includes(c)));
    expect(saying((c) => `a ${c}5 b`, "5")).toBe(those((c) => PARTS.includes(c)));
    expect(saying((c) => `a 5${c}10 b`, "5")).toBe(those((c) => PARTS.includes(c) && !JOINS.includes(c)));
    expect(saying((c) => `a 5${c}10 b`, "10")).toBe(those((c) => PARTS.includes(c) && !JOINS.includes(c)));
  });

  test("a sign across a space belongs to the number too, but for a few", () => {
    expect(saying((c) => `a 5 ${c} b`, "5")).toBe(those((c) => PARTS.includes(c) || isMark(c) || /[\p{Pd}−§#№]/u.test(c)));
    expect(saying((c) => `a ${c} 5 b`, "5")).toBe(those((c) => PARTS.includes(c) || isMark(c) || /[\p{Pd}+×*÷&/⁄∕\\%‰°]/u.test(c)));
    // Nor is the range or the sum one of its numbers.
    expect(saying((c) => `a 5 ${c} 10 b`, "10")).toBe(those((c) => PARTS.includes(c) || isMark(c) || /[%‰°]/.test(c)));
  });

  test("every dash makes a range, and every dash that stands for a minus is one", () => {
    const dashes = SIGNS.filter((c) => /\p{Pd}/u.test(c));
    expect(dashes.length).toBeGreaterThan(15);
    for (const c of dashes) {
      const no = [`5${c}10 kr`, `5 ${c} 10 kr`, `5 kr ${c} 10 kr`, `kr 5 ${c} kr 10`, `5 % ${c} 10 %`, `1. ${c} 10. May`, `5. May ${c} 10. May`, `5 ${c}\n10 kr`, `5 kr ${c}10 kr`, `5. May ${c}10. May`];
      expect(no.filter((t) => ["5", "10", "10 kr", "5 kr", "kr 5", "kr 10", "5 %", "10 %", "1", "10. May"].some((w) => says(`a ${t} b`, w) && !(t.includes("May") && w === "5")))).toEqual([]);
      expect(no.filter((t) => t.includes("5. May") && says(`a ${t} b`, "5. May"))).toEqual([]);
      expect(says(`a 5${c}10 kr b`, "5 - 10 kr")).toBe(true);
      expect([says(`a ${c}5 % b`, "5 %"), says(`a ${c}5 % b`, "-5 %"), says(`Fee · ${c} 5 %`, "5 %"), says(`${c} 5 %`, "5 %")]).toEqual([false, true, false, false]);
    }
  });

  test.each([":", ";", "|", "·", "=", "(", "[", "{"])("a plus or a minus is the number's own after «%s»", (c) => {
    expect(["-", "+", "÷"].map((sign) => says(`a ${c} ${sign} 5 % b`, "5 %"))).toEqual([false, false, false]);
  });

  describe("the number, its sign and how far away it stands", () => {
    // Each kind of space, and what the reader's eye does not see.
    test.each([[" "], ["\u00a0"], ["\u2009"], ["\u202f"], ["  "], ["\n"]])("«5%j%%» is a share", (space) => {
      expect([says(`a 5${space}% b`, "5 %"), says(`a 5${space}% b`, "5"), says(`a 5${space}percent b`, "5")]).toEqual([true, false, false]);
    });

    test.each([
      // How a number is written.
      ["a 1 234.567 b", "1234,567"],
      ["a V4.1 b", "V4.1"],
      ["see LA_BUC_01 there", "LA_BUC_01"],
      ["for 5'000 kr", "5'000 kr"],
      ["for 1 ½ hours", "1 ½ hours"],
      // A sentence, a bracket or a quotation mark parts.
      ["the fee is 5. Bread", "5"],
      ["art. 13(1)(a)", "art. 13"],
      ["for «5 kr»", "5 kr"],
      ["(5) loaves", "5"],
      ["n=5 of them", "5"],
      ["from 5 → 10 kr", "10 kr"],
      ["from 5 -> 10 kr", "10 kr"],
      ["from 5->10 kr", "10 kr"],
    ["5%; 10 %", "10 %"],
      ["Rye · 5 · 10 kr", "5"],
      ["Week · 5 · kr", "week 5"],
      ["Rye · – · kr 5", "kr 5"],
      ["Rye · 5 – · 10 kr", "5"],
      ["5 loaves daily – 10 rolls", "10 rolls"],
      ["for 5, loaves – 10 rolls", "10 rolls"],
      ["the share in % week 5", "week 5"],
      // A sum leaves its amounts whole, and a dash in a sentence too.
      ["5 % + 3 %", "5 %"],
      ["5 % + 3 %", "3 %"],
      ["5 kr × 2", "5 kr"],
      ["7 % − 5 %", "7 %"],
      ["7 % − 5 %", "5 %"],
      ["So – 5 loaves", "5 loaves"],
      ["the loaf (rye) – 5 kr", "5 kr"],
      ["5 kr – as before", "5 kr"],
      ["✅ 5 loaves", "5 loaves"],
      ["⚠️ 5 loaves", "5 loaves"],
      ["chap. 2 § 2-5", "chap. 2"],
      ["§ 5 i loven", "§ 5"],
      // Two ways of writing one sign.
      ["for ≤ 5 kr", "<= 5 kr"],
      ["for >= 5 kr", "≥5 kr"],
      ["for ± 5 kr", "+/- 5 kr"],
      ["80 km ⁄ h", "80 km/h"],
      ["5 pct", "5 %"],
      ["10 –\n20 %", "10–20 %"],
      ["a share in % of it", "share in %"],
      ["see the § there", "§"],
      ["a mark of ° there", "°"],
      ["a bake\u00adry", "bake\u00adry"],
    ])("«%s» says «%s»", (text, words) => expect(says(text, words)).toBe(true));

    test.each([
      ["a 5'000 kr b", "5"],
      ["a 5,000 000 b", "5000"],
      ["a V4.1 b", "V4"],
      ["a V4+ b", "V4"],
      ["a V4.x b", "V4"],
      ["a 1 ½ b", "1"],
      ["see LA_BUC_01 there", "01"],
      ["for 1 234 567,890 kr", "1 234 567"],
      ["1.234,567,890", "1234"],
      // Two signs that are read as one, across a space.
      ["for +/- 5 days", "5 days"],
      ["for >= 5 days", "5 days"],
      ["if n != 5 days", "5 days"],
      ["for ≥ € 5", "€ 5"],
      ["US$ 5", "$ 5"],
      // The sign stands before the word that stands before the number.
      ["for ≥ kr 5", "kr 5"],
      ["for -kr 5", "kr 5"],
      ["Fee: - kr 5", "kr 5"],
      ["for ≥ kr 5", "5"],
      // After the amount.
      ["for 10+ percent", "10+"],
      ["for 5 kr+ now", "5 kr"],
      ["for 5 kr. / time", "5 kr"],
      ["for 5 kr / time", "5 kr"],
      ["for 5 kr / time", "time"],
      ["for 5 % –10 % now", "5 %"],
      ["for 5 –10 kr now", "5"],
      ["5 km/h – 10 km/h", "10 km/h"],
      ["the fee is 5 %. Loaves", "5 % loaves"],
      ["for 5 kr ± 1 kr", "5 kr"],
      ["for 5 kr ± kr 1", "kr 1"],
      ["for 5 kr – 10 kr", "5"],
      ["a 7 − 5 b", "5"],
      // With a space on both sides nobody knows whether it is a minus or a range.
      ["for 5 kr − 10 kr", "5 kr"],
      ["for 5 kr − 10 kr", "10 kr"],
      ["up 5 %-poeng − 10 %-poeng", "5 %-poeng"],
      ["up 5 %-poeng − 10 %-poeng", "10 %-poeng"],
      ["up 5 %-poeng − 10 kr", "10 kr"],
      ["up 5 %-poeng\n− 10 kr", "10 kr"],
      ["up 5 %-poeng − fra 10", "10"],
      ["from 5. May − 10. May", "5. May"],
      ["a −5 kr b", "5 kr"],
      ["a − 5 kr b", "5 kr"],
      ["a 5 x 10 plate", "5"],
      ["a 5 x 10 plate", "10"],
      ["for 5–kr 10", "10"],
      ["§ 5 a, first", "§ 5"],
      ["10 °C", "10"],
      ["10 °C", "10 °"],
      ["10 ℃", "10"],
      ["▼ 5 %", "5 %"],
      ["+ 5 % now", "5 %"],
      ["Rye 10 +\n5 loaves", "5 loaves"],
      // The signs on both sides of a number are the same, or it is another one.
      ["5 kr. 10 loaves", "kr 10"],
      ["5 kr · 10 loaves", "kr 10"],
      ["Bread: 5", "bread 5"],
      ["week 5 (loaves)", "5 loaves"],
      // A word in two parts that no reader sees.
      ["a bake\u00adry", "bake"],
      ["a bake\u00adry", "ry"],
    ])("«%s» does not say «%s»", (text, words) => expect(says(text, words)).toBe(false));
  });

  test("texts built from amounts say those amounts and no other", () => {
    let seed = 11;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const pick = <T>(from: readonly T[]) => from[random(from.length)]!;
    const VALUES = [["5"], ["10"], ["20"], ["7,5", "7.5"], ["7½", "7 ½"], ["5000", "5 000", "5.000", "5\u00a0000"], ["1 234 567", "1.234.567", "1234567"]].map((written, value) => ({ value, written }));
    /** Its ways of writing, and whether it is a sign: then the number alone is not said. */
    const unit = (sign: boolean, ...written: ((n: string) => string)[]) => ({ written, sign });
    const BARE = unit(false, (n) => n);
    const UNITS = [
      BARE,
      unit(true, (n) => `${n} %`, (n) => `${n}%`, (n) => `${n} percent`, (n) => `${n} prosent`),
      unit(true, (n) => `${n} ‰`, (n) => `${n}‰`, (n) => `${n} promille`),
      unit(false, (n) => `${n} kr`, (n) => `${n}kr`),
      unit(false, (n) => `kr ${n}`),
      unit(true, (n) => `${n} €`, (n) => `${n}€`),
      unit(true, (n) => `€${n}`, (n) => `€ ${n}`),
      unit(true, (n) => `§ ${n}`, (n) => `§${n}`),
      unit(false, (n) => `${n} days`, (n) => `${n}-days`),
      unit(true, (n) => `${n} °C`, (n) => `${n}°C`),
      unit(true, (n) => `≥ ${n}`, (n) => `≥${n}`, (n) => `>= ${n}`),
      unit(true, (n) => `-${n}`, (n) => `−${n}`),
      unit(true, (n) => `${n}+`),
      unit(true, (n) => `${n}bis`),
    ];
    const PARTING = [", ", ". ", "; ", " and ", " (", ") ", " · ", "\n", ": ", " = ", " | ", "? ", " «", "» ", " … ", ".\n", " or ", " → ", " -> "];
    const JOINING = ["-", "–", "—", "‐", "‑", "−", " – ", " - ", "/", " / ", "×", "±", " ± ", " +/- ", "'", "·", "…", "~", "&"];
    const amount = (value: (typeof VALUES)[number], u: (typeof UNITS)[number]) => pick(u.written)(pick(value.written));

    let whole = 0;
    const lost: string[] = [];
    const invented: string[] = [];
    for (let i = 0; i < 6_000; i++) {
      let text = pick(["", "The fee is ", "About ", "For «", "(", "No. "]);
      const parts: { value: (typeof VALUES)[number]; unit: (typeof UNITS)[number]; whole: boolean }[] = [];
      for (let left = 1 + random(4), joined = false; left > 0; left--) {
        const [value, u] = [pick(VALUES), pick(UNITS)];
        const next = left === 1 ? "" : pick(random(3) ? PARTING : JOINING);
        parts.push({ value, unit: u, whole: !joined && !JOINING.includes(next) });
        text += amount(value, u) + next;
        joined = JOINING.includes(next);
      }
      text += pick(["", ".", ")", " in all", "» now", ", he said"]);
      for (let k = 0; k < 4; k++) {
        const near = pick(parts);
        const [value, u] = [random(2) ? near.value : pick(VALUES), random(2) ? near.unit : pick(UNITS)];
        const words = amount(value, u);
        const said = says(text, words);
        if (parts.some((p) => p.whole && p.value === value && p.unit === u)) {
          whole++;
          if (!said) lost.push(`${JSON.stringify(text)} and «${words}»`);
        } else if (said && !parts.some((p) => p.value === value && (p.unit === u || (u === BARE && !p.unit.sign)))) invented.push(`${JSON.stringify(text)} says «${words}»`);
      }
    }
    expect(whole).toBeGreaterThan(3_000);
    expect(lost).toEqual([]);
    expect(invented).toEqual([]);
  }, 60_000);

  test("a place goes from the first character of the words to the last", () => {
    const text = "The fee (5 000 kr) or, for café guests, 5000kr.";
    expect(placesOf(text, "5.000 kr").map(([a, z]) => text.slice(a, z))).toEqual(["5 000 kr", "5000kr"]);
    expect(placesOf(text, "CAFE guests").map(([a, z]) => text.slice(a, z))).toEqual(["café guests"]);
  });

  test("a long word counts with each of the endings", () => {
    const forms = ["", "e", "en", "et", "er", "ene"].map((ending) => `gardinsk${ending}`);
    expect(forms.filter((one) => !forms.every((other) => says(one, other)))).toEqual([]);
  });

  test("a long text is said when it stands there letter for letter, and not when one word differs", () => {
    const words = Array.from({ length: 200 }, (_, i) => `loaf${i % 7}`).join(" ");
    expect(placesOf(`one ${words} two`, words)).toEqual([[4, 4 + words.length]]);
    expect(says(`one ${words} two`, `${words} three`)).toBe(false);
    expect(says(words, words.replace("loaf0", "roll"))).toBe(false);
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
    // «N» is a number and «W» a word, written only for the one that is picked.
    const THINGS = "W|W|W|N|N %|N%|-N%|§ N|§N|NW|W-NW|W/NW|W_W|W_N|N–N|N/N|N W/W|W-W|€N|N €|N promille|(N W)|«W»|N · W|W's".split("|");
    const thing = () => pick(THINGS).replace(/[NW]/g, (c) => (c === "N" ? number() : word()));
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
  }, 60_000);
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
    ["80 km / t there", "80 km", "80 km / t"],
    ["10–20 % now", "20 %", "10–20 %"],
    ["1 000–2 000 kr", "2 000 kr", "1 000–2 000 kr"],
    ["a non-member", "member", "non-member"],
    ["15 weeks", "5", "15"],
    ["5 000 kr", "000 kr", "5 000 kr"],
    ["the AVVENT_DOK_PART code", "avvent_", "AVVENT_DOK_PART"],
    ["seven percent", "percent", "percent"],
    ["six six six loans", "six six loans", "six six loans"],
    // As the model writes them, without a sign that the claim has.
    ["for 100,- kr now", "100 kr", "100,- kr"],
    ["for ≥ 5 kr now", "5 kr", "≥ 5 kr"],
    ["for 12.345 678 hours", "12345678", "12.345 678"],
    ["for 10+ loaves", "+", "10+"],
    ["5 kr – 10 kr", "10 kr", "5 kr – 10 kr"],
    ["İİİİ 15 weeks, 20 days", "5 week", "15 weeks"],
    ["𝐚𝐛𝐜𝐝 15 weeks, 20 days", "5 week", "15 weeks"],
    ["for 6 weeks now", "[6](https://example.com/rye) weeks", "6 weeks"],
  ])("«%s» has «%s» as «%s»", (claim, words, own) => expect(wordsIn(claim, [words])).toEqual([own]));

  test("each way the claim writes the words counts, and each only once", () => {
    expect(wordsIn("5 % for 5 weeks, then 5 % for 5 days", ["5"])).toEqual(["5 %", "5"]);
    expect(wordsIn("a a a a", ["a a"])).toEqual(["a a"]);
    expect(wordsIn("6 weeks in July", ["july", "July", "6", "six"])).toEqual(["July", "6"]);
  });

  test.each([["four weeks"], ["6 days"], ["60"], ["%"], ["+"], ["«»"], [""]])("«6 weeks» does not have «%s»", (words) => expect(wordsIn("6 weeks", [words])).toEqual([]));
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
    ["signs", run("+/-"), "± 5"],
    ["signs with spaces", run("≥ "), "≥ 5"],
    ["dashes", run("-"), "-5"],
    ["ranges", run("5 – "), "5 – 5"],
    ["amounts tied together", run("5 a / "), "5 a"],
    ["a word before each of two numbers", run("a 5 – "), "a 5"],
    ["arrows", run("-="), "-"],
    ["marks that no reader sees", run("a\u00ad"), "a"],
    ["a sign that is named alone", run("a "), "+"],
    ["a number on each line", run("5\n"), "5 5"],
    ["a word of one letter that stands in one long word", run("a"), "a"],
    ["accents with no letter", run("\u0301"), "5"],
    ["accents over one letter", `a${run("\u0301")}-5`, "a"],
    ["signs for a picture", run("\ufe0f"), "5"],
    ["hyphens before numbers", run("a\u0301-5"), "5"],
    ["slashes and signs for equal", run("=/"), "≠ 5"],
    ["letters after rules", run("art. 13 (1) a "), "art. 13"],
    ["ranges with alike words", run("5 weeks -10 weeks "), "5 weeks"],
    ["dashes long after a number", `5 ${run("a -b ")}`, "5"],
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
