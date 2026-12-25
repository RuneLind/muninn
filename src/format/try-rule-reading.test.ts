/**
 * What a cell of a `<TryRule>` is read as: an amount, a range, a name or a sum,
 * held as tables of cases, each in both languages. Where it is none of them, the
 * reason is followed as written, and the cell is read again. Invented rules only.
 */

import { describe, expect, test } from "bun:test";
import { readerCellBold, readerCellText } from "../web/web-format.ts";
import { decimal, toNumber } from "./exact.ts";
import { componentBlocks, parseBlocks } from "./markdown-ast.ts";
import { settleNumber } from "./try-rule-number.ts";
import { workOutRule } from "./try-rule-stops.ts";
import { numbersIn, parseSum, sumOf, SumFault } from "./try-rule-sum.ts";

type Language = "en" | "no";
const LANGUAGES: Language[] = ["en", "no"];
const SAY = {
  en: { lower: "the lower of", higher: "the higher of", and: "and", least: "at least" },
  no: { lower: "det laveste av", higher: "det høyeste av", and: "og", least: "minst" },
};

const table = (head: string, rows: string[]) => [`| ${head} |`, `|${"---|".repeat(head.split("|").length)}`, ...rows.map((r) => `| ${r} |`)].join("\n");
const block = (rule: string[], examples: string[], head: string) => `<TryRule title="What does it cost?">\n\n${table("Name | Rule", rule)}\n\n${table(head, examples)}\n\n</TryRule>\n`;
/** Every reason the rule is not drawn. */
const reasons = (rule: string[], examples: string[], head: string, language: Language = "en"): string[] => {
  const r = workOutRule(componentBlocks(parseBlocks(block(rule, examples, head)), "TryRule")[0]!.children, readerCellText, readerCellBold, language);
  return "faults" in r ? r.faults.map((f) => f[language]) : [];
};
/** Why `text` is no sum over `names`, null when it is one. */
const told = (text: string, names: readonly string[], language: Language = "en"): string | null => {
  try {
    parseSum(text, names, names.length - 1);
  } catch (e) {
    if (!(e instanceof SumFault)) throw e;
    return e.words[language];
  }
  return null;
};

// ---------------------------------------------------------------- 1. the word in front of the number

/** The same amount, `w 3`, in the three places of a rule where it can stand, with one more row called `name`. */
const PLACES = {
  "a cell": (w: string, name: string, at = `${w} 3`) => [["Weight | 0–20 kg", `Price | ${at}`, `${name} | 2`, `**Postage** | Price × Weight × ${name}`], ["A box | 5 kg | 30"], "Example | Weight | Postage"],
  "a range": (w: string, name: string, at = `${w} 0`) => [[`Paid | ${at}–100`, `${name} | 2`, `**Postage** | Paid × ${name}`], ["A box | 15 | 30"], "Example | Paid | Postage"],
  "a sum": (w: string, name: string, at = `${w} 3`) => [["Weight | 0–20 kg", `${name} | 2`, `**Postage** | Weight × ${at} × ${name}`], ["A box | 5 kg | 30"], "Example | Weight | Postage"],
} as const;
type Place = keyof typeof PLACES;
const amountsIn = (place: Place, w: string, name: string, language: Language, at?: string) => {
  const [rule, examples, head] = PLACES[place](w, name, at) as [string[], string[], string];
  // The examples write the amounts as the rule does, with the unit in front.
  return reasons(rule, examples.map((e) => e.replace(/\b(15|30)\b/g, `${w} $1`)), head, language);
};
const KNOWN = ["$", "€", "kr", "Kr", "KR", "NOK", "TOP", "CUP"];
const SHORT = ["nok", "Rs", "Fr", "Day", "B"];
const LONG = ["Euro", "Franc"];
const placed = (Object.keys(PLACES) as Place[]).flatMap((place) => LANGUAGES.map((language) => [place, language] as const));

describe("the word in front of a number", () => {
  test.each(placed)("in %s (%s): a sign, kr, a code or up to three letters is a currency beside other names", (place, language) => {
    for (const w of [...KNOWN, ...SHORT]) expect([w, amountsIn(place, w, "Boxes", language)]).toEqual([w, []]);
  });
  test.each(placed)("in %s (%s): kr and a code in capitals also beside a name that begins with them", (place, language) => {
    for (const w of KNOWN) expect([w, amountsIn(place, w, `${w} per box`, language)]).toEqual([w, []]);
    for (const w of ["kr", "NOK", "TOP"]) expect([w, amountsIn(place, w, w, language)]).toEqual([w, []]);
  });

  const digit = (place: Place) => (place === "a range" ? "0" : "3");
  const noAmount = (w: string, n: string, name: string | null, language: Language) =>
    language === "en"
      ? `has «${w} ${n}», which is no row above it, and no amount: ${name ? `the name of the row «${name}» begins with «${w}»` : "a unit before a number has at most 3 letters"}`
      : `har «${w} ${n}», som ikke er en rad over den, og ikke et beløp: ${name ? `navnet på raden «${name}» begynner med «${w}»` : "en enhet foran et tall har høyst 3 bokstaver"}`;
  test.each(placed)("in %s (%s): a word that a row's name begins with is no currency, and the reason says why", (place, language) => {
    const cases = [...["kr", "NOK", "TOP", ...SHORT].map((w) => [w, `${w} 1`]), ...SHORT.map((w) => [w, `${w} per box`]), ["nok", "NOK per box"]] as [string, string][];
    for (const [w, name] of cases) {
      const n = digit(place);
      expect([w, name, amountsIn(place, w, name, language)[0]]).toEqual([w, name, expect.stringMatching(new RegExp(`^(the row|raden) «[^»]*» ${noAmount(w, n, name, language)}$`))]);
      expect([w, name, amountsIn(place, w, name, language, `${n} ${w}`)]).toEqual([w, name, []]);
    }
    for (const w of LONG) {
      const n = digit(place);
      expect(amountsIn(place, w, "Boxes", language)[0]).toContain(noAmount(w, n, null, language));
      const [rule, examples, head] = PLACES[place](w, "Boxes", `${n} ${w}`) as [string[], string[], string];
      expect(reasons(rule, examples.map((e) => e.replace(/\b(15|30)\b/g, `$1 ${w}`)), head, language)).toEqual([]);
    }
  });
  test.each(placed)("in %s (%s): a word that is a row's whole name is that row", (place, language) => {
    const n = digit(place);
    for (const w of SHORT) {
      const said = amountsIn(place, w, w, language)[0];
      // A sign helps where the row stands above: only in the sum it does here.
      const sign = place === "a sum" ? { en: ", with no sign after it, such as × or +", no: ", uten et tegn etter, som × eller +" }[language] : "";
      expect([w, said]).toEqual([w, expect.stringContaining(language === "en" ? `has «${w} ${n}», where «${w}» is the row of that name and no unit${sign}` : `har «${w} ${n}», der «${w}» er raden med det navnet og ingen enhet${sign}`)]);
      expect(said).toEndWith(sign || (language === "en" ? "no unit" : "ingen enhet"));
      expect([w, amountsIn(place, w, w, language, `${n} ${w}`)]).toEqual([w, []]);
    }
  });
  test("a minus before such a word, and a longer sum round it", () => {
    const names = ["Weight", "Day 1", "Postage"];
    expect(told("Weight + (−Rs 3)", names)).toBe(null);
    expect(told("−Day 3 + Weight", names)).toBe("has «−Day 3», which is no row above it, and no amount: the name of the row «Day 1» begins with «Day»");
    expect(told("−3 Day + Weight", names)).toBe(null);
    expect(told("Weight × Day3 + Weight", names)).toStartWith("has «Day3», which is no row above it");
    // With a unit after the number too, the word in front was meant for no unit.
    expect(told("Weight × Day 2 kg", names)).toBe("has «Day 2 kg», which is no row above it, no number and no sign the rule can use");
    // A sign is no word, also where a row has it for its name.
    expect(told("Weight + $3", ["Weight", "$", "Postage"])).toBe("has «3» with no sign before it, such as × or +");
    // A unit has at most 12 letters.
    expect(told("Weight × Abcdefghijklm 3", names)).toBe("has «Abcdefghijklm 3», which is no row above it, no number and no sign the rule can use");
  });
  // What stands right after a part of a sum is meant for a sign, or comes after one that was forgotten.
  const WORDS = ["plus", "pluss", "times", "ganger", "over", "max", "by", "Day", "Discount"];
  test.each(LANGUAGES)("a word and a number after a finished part lack a sign, and are offered as no amount (%s)", (language) => {
    const names = ["Price", "Weight", "Day 1", "Postage"];
    for (const w of WORDS) {
      for (const [before, after] of [["Price × Weight ", ""], ["(Price + 1) ", " + Weight"], ["(Price ", ") × Weight"], ["3 kg ", " %"], ["Weight × 40 % ", "–20 kg"]] as const) {
        const text = `${before}${w} 5${after}`;
        expect([text, told(text, names, language)]).toEqual([text, language === "en" ? `has «${text.slice(before.length)}» with no sign before it, such as × or +` : `har «${text.slice(before.length)}» uten et tegn foran, som × eller +`]);
      }
    }
  });
  test.each(LANGUAGES)("a label before a number is told as no unit, and the amount is not written anew (%s)", (language) => {
    const names = ["Price", "Day 1", "Postage"];
    for (const w of ["Discount", "Rabatt", "about", "from", "Euro", "Day"]) {
      for (const [n, after] of [["40", " %"], ["40", "%"], ["3", " €"], ["3", " $"], ["0", "–20 kg"], ["0", "–100 %"], ["7.5", ""], ["2", " × Price"]] as const) {
        for (const before of ["", "Price × ", "Price + (", "the lower of "]) {
          const text = `${before}${w} ${n}${after}`;
          expect([text, told(text, names, language)]).toEqual([text, noAmount(w, n, w === "Day" ? "Day 1" : null, language)]);
        }
      }
    }
  });
  // The number before the word took it for its unit, and a choice asks for its «and» first.
  const SIGN_WORDS = ["plus", "pluss", "minus", "times", "ganger", "gange", "over", "by", "divided", "delt"];
  test.each(LANGUAGES)("a word for a sign is told with its number, also after a number and inside a choice (%s)", (language) => {
    const names = ["Price", "Weight", "Day 1", "Postage"];
    const [pick, and] = language === "en" ? ["the lower of", "and"] : ["det laveste av", "og"];
    const lacks = (what: string) => (language === "en" ? `has «${what}» with no sign before it, such as × or +` : `har «${what}» uten et tegn foran, som × eller +`);
    for (const w of SIGN_WORDS) {
      for (const [before, after] of [["Price × 2 ", ""], ["Price × 2.5", ""], ["Price × Weight + 5 ", " + 1"], ["(3 ", ") × Weight"], [`${pick} Price `, ` ${and} Weight`], [`${pick} Price × 2 `, ` ${and} Weight`], [`${pick} Weight ${and} 2 `, ""]] as const) {
        const text = `${before}${w} 5${after}`;
        expect([text, told(text, names, language)]).toEqual([text, lacks(text.slice(before.length))]);
      }
      // A bracket after the word, and a unit that is no such word.
      expect(told(`Price × 2 ${w} (Weight + 1)`, names, language)).toBe(lacks(`${w} (Weight + 1)`));
    }
    expect(told("Price × 2 kg 5", names, language)).toBe(lacks("5"));
    // A row of that name takes its sign as any other.
    expect(told("Price × 2 over", [...names.slice(0, 2), "over", "Postage"], language)).toBe(null);
  });
  test.each(LANGUAGES)("a comma that lacks before «at least» is told as a comma (%s)", (language) => {
    const names = ["Price", "Weight", "Postage"];
    for (const least of ["minst", "at least"]) {
      for (const [before, amount] of [["Price × Weight ", "20"], ["Price × Weight ", "20 kg"], ["Price × 2 ", "20"], ["Price ", "Weight"], ["(Price + 1) ", "(2 + 3)"]] as const) {
        const text = `${before}${least} ${amount}`;
        expect([text, told(text, names, language)]).toEqual([text, language === "en" ? `lacks a comma before «${least} ${amount}»` : `mangler et komma foran «${least} ${amount}»`]);
        expect(told(text.replace(` ${least}`, `, ${least}`), names, language)).toBe(null);
      }
      // In brackets a comma is no way out.
      expect(told(`(Price ${least} 20) × Weight`, names, language)).not.toContain(language === "en" ? "comma" : "komma");
    }
  });
  test.each(LANGUAGES)("a minus before the name of a row above it (%s)", (language) => {
    const names = ["Price", "Day 1", "Postage", "Later"];
    const say = (minus: string, name: string) => (language === "en" ? `has a minus before the name «${name}», and it can only stand before a number: write 0 − ${name}` : `har et minus foran navnet «${name}», og det kan bare stå foran et tall: skriv 0 − ${name}`);
    for (const minus of ["−", "-", "– "]) {
      for (const name of ["Day 1", "Price"]) {
        for (const [before, after] of [["", " + Price"], ["Price × (", ")"], ["the lower of ", " and 5"]] as const) expect([minus, name, told(`${before}${minus}${name}${after}`, names, language)]).toEqual([minus, name, say(minus, name)]);
        expect(told(`0 ${minus} ${name}`, names, language)).toBe(null);
      }
    }
    expect(told("−Later + Price", names, language)).toBe(language === "en" ? "has «−Later + Price», which is no row above it, no number and no sign the rule can use" : "har «−Later + Price», som verken er en rad over den, et tall eller et tegn regelen kan bruke");
  });
  test("in an example a name cannot stand, so there the word is always a currency", () => {
    for (const language of LANGUAGES) {
      expect(reasons(["Weight | 0–20 kg", "NOK 40 | 2", "**Postage** | 3 NOK × Weight × NOK 40"], ["A box | 5 kg | NOK 30"], "Example | Weight | Postage", language)).toEqual([]);
      const wrong = reasons(["Weight | 0–20 kg", "Day 1 | 2", "**Postage** | $3 × Weight × Day 1"], ["A box | 5 kg | Day 30"], "Example | Weight | Postage", language);
      expect(wrong).toEqual([language === "en" ? "the example «A box» has «Day 30» for «Postage», and the rule gives it in $" : "eksempelet «A box» har «Day 30» for «Postage», og regelen gir det i $"]);
    }
  });
  test("a row's name is a number only when it begins with a digit, a sign or a currency sign", () => {
    const named = (name: string, language: Language) => amountsIn("a sum", "$", name, language)[0] ?? null;
    for (const name of ["TOP 3", "CUP 1", "Day 1", "NOK 40", "kr 40", "Kr 40", "nok 40", "Rs 3", "B2", "TAX 2", "-off", "40 %-roof", "$3 fee"]) for (const language of LANGUAGES) expect([name, named(name, language)]).toEqual([name, null]);
    for (const name of ["40", "40 %", "40 kr", "$40", "€ 3", "-5", "−5 kg", "-$5", "-kr 5"]) {
      expect([name, named(name, "en")]).toEqual([name, `the row «${name}» has a number for a name: write it in words`]);
      expect([name, named(name, "no")]).toEqual([name, `raden «${name}» har et tall som navn: skriv det med ord`]);
    }
  });
  test("a number or a name with no sign before it, in both languages", () => {
    const names = ["Weight", "Price", "Postage"];
    for (const rest of ["Price", "$3", "Rs 3", "kr 3", "3 kg", "(Price + 1)"]) {
      expect([told(`Weight ${rest}`, names), told(`Weight ${rest}`, names, "no")]).toEqual([`has «${rest}» with no sign before it, such as × or +`, `har «${rest}» uten et tegn foran, som × eller +`]);
      expect(told(`Weight × ${rest}`, names)).toBe(null);
    }
  });
  test("what stands after a comma is not told as a sign that lacks", () => {
    const names = ["Weight", "Price", "Postage"];
    for (const rest of ["max 5", "5", "Price", "rounded up"]) {
      expect([told(`Weight × 2, ${rest}`, names), told(`Weight × 2, ${rest}`, names, "no")]).toEqual([
        `has «${rest}» after a comma, where only «at least …» or «rounded down» can stand`,
        `har «${rest}» etter et komma, der bare «minst …» eller «rundet ned» kan stå`,
      ]);
    }
  });
});

// ---------------------------------------------------------------- 2. each wording the reason shows

const NAMES = ["A", "Bill", "Cost", "Day 1", "E", "Me"];
/** The number the reason speaks of, null for more than three, and its wordings. */
function waysOf(reason: string): { count: number | null; ways: string[] } | null {
  const m = /(?:^|» )(?:can be read in|kan leses på) (two|to|three|tre|more than three|mer enn tre) (?:ways|måter)/.exec(reason);
  if (!m) return null;
  return { count: ({ two: 2, to: 2, three: 3, tre: 3 } as Record<string, number>)[m[1]!] ?? null, ways: [...reason.matchAll(/«([^»]*)»/g)].map((w) => w[1]!) };
}
/** `row` with `way` in the place it came from: the one stretch that is `way` without the brackets it added. */
function putIn(row: string, way: string): string {
  const flat = (s: string) => [...s].map((c, i) => [c, i] as const).filter(([c]) => !/[\s()]/.test(c));
  const [all, part] = [flat(row), flat(way)];
  const found = all.flatMap((_, at) => (part.every(([c], k) => all[at + k]?.[0] === c) ? [at] : []));
  if (found.length !== 1) throw new Error(`«${way}» stands ${found.length} times in «${row}»`);
  let [from, to] = [all[found[0]!]![1], all[found[0]! + part.length - 1]![1] + 1];
  // A bracket at an end of the stretch goes with it when its other half does.
  const open = () => [...row.slice(from, to)].reduce((n, c) => n + (c === "(" ? 1 : c === ")" ? -1 : 0), 0);
  while (open() > 0) to = row.indexOf(")", to) + 1;
  while (open() < 0) from = row.lastIndexOf("(", from - 1);
  return row.slice(0, from) + way + row.slice(to);
}
const valueOf = (text: string, values: number[]) => {
  const s = parseSum(text, NAMES, 5);
  for (const n of numbersIn(s)) settleNumber(n, ".");
  return toNumber(sumOf(s, values.map((v) => decimal(BigInt(v * 10), 1)))!);
};
const VALUES = [[2, 3, 5, 7, 11, 0], [11, 7, 5, 3, 2, 0], [3, 40, 2, 9, 5, 0], [50, 2, 30, 1, 8, 0], [6, 6.5, 1, 20, 90, 0], [9, 1, 2, 3, 100, 0]];

describe("a choice that can be read in more than one way", () => {
  const L = (language: Language, a: string, b: string) => `${SAY[language].lower} ${a} ${SAY[language].and} ${b}`;
  const H = (language: Language, a: string, b: string) => `${SAY[language].higher} ${a} ${SAY[language].and} ${b}`;
  type Say = (l: Language) => string;
  // The row, and every wording its reason shows: how deep the choice is × how many ways there are.
  const cases: [string, Say, Say[], (2 | 3 | null)][] = [
    ["alone", (l) => `${L(l, "A", "Bill")} + Cost`, [(l) => L(l, "A", "(Bill + Cost)"), (l) => `(${L(l, "A", "Bill")}) + Cost`], 2],
    ["in a sum", (l) => `E × ${L(l, "A", "Bill")} + Cost`, [(l) => L(l, "A", "(Bill + Cost)"), (l) => `(${L(l, "A", "Bill")}) + Cost`], 2],
    ["× before +", (l) => `${L(l, "A", "Bill")} × Cost + E`, [(l) => L(l, "A", "(Bill × Cost + E)"), (l) => `(${L(l, "A", "(Bill × Cost)")}) + E`, (l) => `(${L(l, "A", "Bill")}) × Cost + E`], 3],
    ["+ before ×: × goes with what stands before it", (l) => `${L(l, "A", "Bill")} + Cost × E`, [(l) => L(l, "A", "(Bill + Cost × E)"), (l) => `(${L(l, "A", "Bill")}) + Cost × E`], 2],
    ["in the second part", (l) => `${L(l, "A", H(l, "Bill", "Cost"))} + E`, [(l) => L(l, "A", H(l, "Bill", "(Cost + E)")), (l) => L(l, "A", `((${H(l, "Bill", "Cost")}) + E)`), (l) => `(${L(l, "A", H(l, "Bill", "Cost"))}) + E`], 3],
    ["in the first part", (l) => L(l, `${H(l, "A", "Bill")} + Cost`, "E"), [(l) => H(l, "A", "(Bill + Cost)"), (l) => `(${H(l, "A", "Bill")}) + Cost`], 2],
    ["on both sides", (l) => L(l, `${H(l, "A", "Bill")} + Cost`, `${H(l, "Day 1", "E")} − 1`), [(l) => L(l, H(l, "A", "(Bill + Cost)"), H(l, "Day 1", "(E − 1)")), (l) => `(${L(l, `(${H(l, "A", "Bill")}) + Cost`, H(l, "Day 1", "E"))}) − 1`], null],
    ["in what is added", (l) => `${L(l, "A", "Bill")} + ${H(l, "Cost", "Day 1")}`, [(l) => L(l, "A", `(Bill + ${H(l, "Cost", "Day 1")})`), (l) => `(${L(l, "A", "Bill")}) + ${H(l, "Cost", "Day 1")}`], 2],
    ["in two brackets", (l) => `(${L(l, "A", "Bill")} + 1) × (${H(l, "Cost", "E")} − 2)`, [(l) => `(${L(l, "A", "(Bill + 1)")}) × (${H(l, "Cost", "(E − 2)")})`, (l) => `((${L(l, "A", "Bill")}) + 1) × ((${H(l, "Cost", "E")}) − 2)`], null],
    ["under a floor", (l) => `Cost, ${SAY[l].least} ${L(l, "A", "Bill")} + 1`, [(l) => L(l, "A", "(Bill + 1)"), (l) => `((${L(l, "A", "Bill")}) + 1)`], 2],
    ["in the sum and under its floor", (l) => `${L(l, "A", "Bill")} + 1, ${SAY[l].least} ${L(l, "Cost", "E")} − 2`, [(l) => `${L(l, "A", "(Bill + 1)")}, ${SAY[l].least} ${L(l, "Cost", "(E − 2)")}`, (l) => `(${L(l, "A", "Bill")}) + 1, ${SAY[l].least} ((${L(l, "Cost", "E")}) − 2)`], null],
    ["three inside each other", (l) => `${L(l, "A", H(l, "Bill", L(l, "Cost", "E")))} + 1`, [(l) => L(l, "A", H(l, "Bill", L(l, "Cost", "(E + 1)"))), (l) => `(${L(l, "A", H(l, "Bill", L(l, "Cost", "E")))}) + 1`], null],
  ];
  for (const language of LANGUAGES)
    test.each(cases)(`%s (${language})`, (_, row, want, count) => {
      const reason = told(row(language), NAMES, language)!;
      const said = waysOf(reason);
      expect(said).toEqual({ count, ways: want.map((w) => w(language)) });
      const values = said!.ways.map((way) => VALUES.map((v) => valueOf(putIn(row(language), way), v)).join());
      expect(new Set(values).size).toBe(want.length);
    });
  test("a bracket with a choice of its own, before the choice it is added to, is written out too", () => {
    const ways = waysOf(told("(the lower of A and Bill + 1) × the lower of Cost and E + 2", NAMES)!);
    expect(ways).toEqual({ count: null, ways: ["(the lower of A and (Bill + 1)) × the lower of Cost and (E + 2)", "((the lower of A and Bill) + 1) × (the lower of Cost and E) + 2"] });
  });
  test("the sentences, in both languages", () => {
    const row = cases[6]![1];
    expect(told(row("en"), NAMES)).toStartWith("can be read in more than three ways, and brackets say which: write «");
    expect(told(row("en"), NAMES)).toEndWith("», or set them in another way");
    expect(told(row("no"), NAMES, "no")).toStartWith("kan leses på mer enn tre måter, og parenteser sier hvilken: skriv «");
    expect(told(row("no"), NAMES, "no")).toEndWith("», eller sett dem på en annen måte");
    const three = cases[4]!;
    expect(told(three[1]("en"), NAMES)).toBe(`can be read in three ways: write ${three[2].map((w) => `«${w("en")}»`).join(", ").replace(/, (?=[^,]*$)/, " or ")}`);
    expect(told(three[1]("no"), NAMES, "no")).toBe(`kan leses på tre måter: skriv ${three[2].map((w) => `«${w("no")}»`).join(", ").replace(/, (?=[^,]*$)/, " eller ")}`);
  });

  test("over some hundred made-up sums: every wording is read, and no two are the same", () => {
    const random = seeded(4711);
    let refused = 0;
    const counts = new Set<number | null>();
    for (let k = 0; k < 600; k++) {
      const language = LANGUAGES[k % 2]!;
      const row = madeUpSum(random, language, 3);
      const reason = told(row, NAMES, language);
      if (reason === null) continue;
      const said = waysOf(reason);
      if (!said) throw new Error(`«${row}» ${reason}`);
      refused++;
      counts.add(said.count);
      if (said.count !== null) expect([row, said.ways.length]).toEqual([row, said.count]);
      const read = said.ways.map((way) => {
        const s = JSON.stringify(shapeOf(parseSum(putIn(row, way), NAMES, 5).part));
        return s;
      });
      expect([row, new Set(read).size]).toEqual([row, said.ways.length]);
    }
    expect(refused).toBeGreaterThan(200);
    expect([...counts].sort()).toEqual([2, 3, null]);
  });
});

/** A sum as its signs and choices, its brackets left out. */
function shapeOf(p: ReturnType<typeof parseSum>["part"]): unknown {
  if (p.kind === "brackets") return shapeOf(p.inner);
  if (p.kind === "sum") return [p.sign, shapeOf(p.a), shapeOf(p.b)];
  return p.kind === "pick" ? [p.higher, shapeOf(p.a), shapeOf(p.b)] : p.text;
}
function seeded(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** A sum of choices, signs and brackets, each number in it another one, so that a stretch of it stands in one place alone. */
function madeUpSum(random: () => number, language: Language, depth: number): string {
  let n = 1;
  const { lower, higher, and } = SAY[language];
  const leaf = () => (random() < 0.2 ? NAMES[Math.floor(random() * 5)]! : `${++n}`);
  const make = (d: number): string => {
    const r = random();
    if (d === 0 || r < 0.15) return leaf();
    if (r < 0.6) return `${random() < 0.5 ? lower : higher} ${make(d - 1)} ${and} ${make(d - 1)}`;
    if (r < 0.85) return `${make(d - 1)} ${["+", "−", "×", "/"][Math.floor(random() * 4)]} ${make(d - 1)}`;
    return `(${make(d - 1)})`;
  };
  return make(depth);
}

// ---------------------------------------------------------------- 3. a bold name with a sign nobody sees

describe("a bold name with an unseen sign beside it", () => {
  test("is bold, whatever side of the stars the sign is on", () => {
    for (const [which, sign] of [["soft hyphen", "\u00AD"], ["zero-width space", "\u200B"], ["word joiner", "\u2060"], ["byte order mark", "\uFEFF"], ["non-joiner", "\u200C"], ["joiner", "\u200D"], ["left-to-right mark", "\u200E"], ["right-to-left mark", "\u200F"]] as const) {
      for (const name of [`${sign}**Postage**`, `**Postage**${sign}`, `${sign}**Postage**${sign} `, `**${sign}Postage**`, `**Postage${sign}**`, `${sign}\u200B${sign}**Postage**${sign}${sign}`]) {
        const read = LANGUAGES.map((l) => reasons(["Weight | 0–20 kg", `${name} | $3 × Weight`], ["A box | 5 kg | $15"], "Example | Weight | Postage", l));
        expect([which, name.indexOf(sign), read]).toEqual([which, name.indexOf(sign), [[], []]]);
      }
    }
    // Between two signs that are seen a joiner changes how they print, and stays.
    for (const [name, other] of [["👨\u200D👩", "👨👩"], ["Mi\u200Cx", "Mix"]]) {
      expect(reasons(["Weight | 0–20 kg", `**${name}** | $3 × Weight`], ["A box | 5 kg | $15"], `Example | Weight | ${name}`)).toEqual([]);
      expect(reasons(["Weight | 0–20 kg", `**${name}** | $3 × Weight`], ["A box | 5 kg | $15"], `Example | Weight | ${other}`)[0]).toContain(`has a column «${other}»`);
    }
    // Also with another unseen sign beside it, or a second joiner: the name in the examples has the one.
    for (const joiner of ["\u200C", "\u200D"]) for (const beside of ["\u00AD", "\u200B", "\uFEFF", "\u2060", "\u200E", "\u200F", "\u200C", "\u200D"]) for (const signs of [joiner + beside, joiner + beside + beside, ...(/[\u200C\u200D]/.test(beside) ? [] : [beside + joiner])]) {
      expect(reasons(["Weight | 0–20 kg", `**Mi${signs}x** | $3 × Weight`], ["A box | 5 kg | $15"], `Example | Weight | Mi${joiner}x`)).toEqual([]);
    }
    // Nor does a fact-check mark beside it, which the reader takes out.
    expect(readerCellBold('<Fact n="1" v="ok">**Postage**</Fact>')).toBe(true);
    // A sign that is seen beside the stars is no part of the bold.
    expect(readerCellBold("**Postage**.")).toBe(false);
    expect(readerCellBold("\u200BPostage")).toBe(false);
    expect(readerCellBold("\u200B")).toBe(false);
    expect(readerCellBold("**\u200B**Postage")).toBe(false);
  });
});

// ---------------------------------------------------------------- 4. the letter x

describe("the letter x where a × is meant", () => {
  const BEFORE = ["3", "3 ", "$3 ", "3 kg ", "Price ", "(Price + 1)", "(Price + 1) "];
  const AFTER = ["Weight", " Weight", "5", " 5", "(Weight + 2)", " (Weight + 2)", "$2", " $2", " Rs 2", "kr 2", " factor", " factor × Weight"];
  /** What the reason has to say of `before + x + after` beside these names, worked out from the rule alone. */
  const ROWS: Record<string, string[]> = {
    "none with an x": ["Price", "Weight", "Me"],
    "one that is x": ["Price", "Weight", "X", "Me"],
    "one that begins with x": ["Price", "Weight", "X factor", "Me"],
    "one that begins with x, and its rest": ["Price", "Weight", "X factor", "Factor", "Me"],
    "one that ends in it": ["Price", "Weight", "Box", "Me"],
    "XL and L": ["Price", "Weight", "XL", "L", "Me"],
  };
  const X = /^(?:has the letter x before «(.*)», where a sign belongs: write ×|har bokstaven x foran «(.*)», der det skal stå et tegn: skriv ×)$/;
  const SIGN = /^(?:has «(.*)» with no sign before it, such as × or \+|har «(.*)» uten et tegn foran, som × eller \+)$/;

  test.each(Object.keys(ROWS))("rows: %s", (rows) => {
    const names = ROWS[rows]!;
    for (const [before, x, after, language] of BEFORE.flatMap((b) => ["x", "X"].flatMap((x) => AFTER.flatMap((a) => LANGUAGES.map((l) => [b, x, a, l] as const))))) {
      const text = `${before}${x}${after}`;
      const from = `${x}${after}`;
      const said = told(text, names, language);
      const named = names.some((n) => from.toLowerCase().startsWith(n.toLowerCase()) && !/^[\p{L}\p{N}]/u.test(from.slice(n.length)));
      if (named && rows !== "one that is x") {
        // The x is the start of a name, and a sign lacks before it.
        const m = SIGN.exec(said ?? "");
        expect([text, m?.[1] ?? m?.[2]]).toEqual([text, from]);
        expect([text, told(`${before} × ${from}`, names, language)]).toEqual([text, null]);
        continue;
      }
      if (named) {
        // A row called x: no x is taken for ×. Right after a number it is the unit, and then the next word is told.
        const unit = /^\d\s?$/.test(before);
        if (unit && after.includes("factor")) {
          expect([text, said]).toEqual([text, expect.stringContaining(`«${after.trim()}»`)]);
          expect([text, /no row above it|ikke er en rad|verken er en rad/.test(said!)]).toEqual([text, true]);
          continue;
        }
        const m = SIGN.exec(said ?? "");
        expect([text, m?.[1] ?? m?.[2]]).toEqual([text, unit ? after.trim() : from]);
        // Both signs that lack, and it is read.
        if (!after.includes("factor")) expect([text, told(`${before}${unit ? x : ` × ${x}`} × ${after}`, names, language)]).toEqual([text, null]);
        continue;
      }
      const m = X.exec(said ?? "");
      expect([text, m?.[1] ?? m?.[2]]).toEqual([text, after.trim()]);
      // A × in its place: the reason is gone, and what is left is about another word.
      const then = told(`${before}×${after}`, names, language);
      expect([text, then === null || /«factor/.test(then)]).toEqual([text, true]);
      expect([text, X.test(then ?? "")]).toEqual([text, false]);
    }
  });
  test("a × is one, whatever stands round it", () => {
    for (const names of Object.values(ROWS)) for (const before of BEFORE) for (const after of AFTER.filter((a) => !a.includes("factor"))) expect([before, after, told(`${before}×${after}`, names)]).toEqual([before, after, null]);
    expect(told("3 × X factor", ROWS["one that begins with x"]!)).toBe(null);
  });
  test("a name that begins with x and goes on after the unit, also inside a choice", () => {
    const names = ["Price", "Weight", "X factor", "XL box", "L", "Me"];
    for (const [text, rest] of [["3XL box", "XL box"], ["the lower of 3X factor and Price", "X factor and Price"], ["the lower of 3 and 3x factor", "x factor"], ["(3X factor)", "X factor)"], ["Price × 3X factor", "X factor"]])
      expect([text, told(text!, names)]).toEqual([text, `has «${rest}» with no sign before it, such as × or +`]);
    // Where nothing is refused, the word after a number is its unit.
    for (const text of ["3 x − 2", "Price × 3 xbox"]) expect([text, told(text, names)]).toEqual([text, null]);
    expect(told("Price × 3x", ["Price", "X factor", "Me"])).toBe(null);
    expect(told("Price × 3 xl", ["Price", "XL", "L", "Me"])).toBe(null);
  });
  test("an x with a number after it and nothing to multiply is no amount of x", () => {
    for (const text of ["Price × x 5", "x5", "(X 5) + Price"]) expect([text, told(text, ["Price", "Me"])]).toEqual([text, expect.stringContaining("which is no row above it")]);
  });
});

// ---------------------------------------------------------------- all four

describe("what the reason says is done, and the rule is read again", () => {
  /** What an author does who reads the reason: the cell, changed as it says. */
  const follow = (cell: string, reason: string): string => {
    let m = /(?:has the letter x before|har bokstaven x foran) «([^»]*)»/.exec(reason);
    if (m) {
      const at = cell.lastIndexOf(m[1]!.replace(/…$/, ""));
      return `${cell.slice(0, at).replace(/x(\s*)$/i, "×$1")}${cell.slice(at)}`;
    }
    m = /(?:has|har) «([^»]*)» (?:with no sign|uten et tegn)/.exec(reason);
    if (m) {
      const at = cell.lastIndexOf(m[1]!.replace(/…$/, ""));
      return `${cell.slice(0, at).trimEnd()} × ${cell.slice(at)}`;
    }
    const said = waysOf(reason);
    if (said) return putIn(cell, said.ways.at(-1)!);
    throw new Error(`no way out in: ${reason}`);
  };
  test("over some hundred made-up rules, broken in one cell", () => {
    const random = seeded(99);
    const one = <T,>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)]!;
    const seen: Record<string, number> = {};
    for (let k = 0; k < 360; k++) {
      const language = LANGUAGES[k % 2]!;
      const { lower, higher, and } = SAY[language];
      const [price, fee, cap] = [one([2, 3, 4]), one([5, 6, 9]), one([20, 25, 30])];
      const unit = one(["Rs", "Fr", "nok", "Day", "NOK", "kr"]);
      const other = one([`${unit} 1`, "X factor", "Kilo price"]);
      const amount = (n: number) => `${n} ${unit}`;
      const sum = `(${lower} Price × Weight ${and} Cap) × ${other} + Fee`;
      const answer = (kg: number) => Math.min(price * kg, cap) * 3 + fee;
      const rule = ["Weight | 0–20 kg", `Price | ${amount(price)}`, `Cap | ${amount(cap)}`, `Fee | ${amount(fee)}`, `${other} | 3`, `**Postage** | ${sum}`];
      const examples = [2, 18].map((kg, i) => `Box ${"AB"[i]} | ${kg} kg | ${amount(answer(kg))}`);
      const read = (cells: string[]) => reasons(cells, examples, "Example | Weight | Postage", language);
      expect([k, read(rule)]).toEqual([k, []]);
      const breaks: [string, number, string][] = [
        ["x", 5, `${sum.replace("×", one(["x", "X"]))}`],
        ["x beside a name", 5, `3 x${one(["", " "])}(${lower} Price × Weight ${and} Cap) + Fee`],
        ["no sign", 5, `(${lower} Price × Weight ${and} Cap) ${other} + Fee`],
        ["number and name", 5, `(${lower} Price × Weight ${and} Cap) × 1 kg ${other} + Fee`],
        ["two ways", 5, `${lower} Price × Weight ${and} Cap × ${other} + Fee`],
        ["choice in a choice", 5, `${lower} Price × Weight ${and} ${higher} 1 ${and} Cap × ${other} + Fee`],
        ["currency", 1, `${unit} ${price}`],
        ["long word", 1, `Francs ${price}`],
      ];
      const [kind, at, broken] = one(breaks);
      let cell = broken!;
      const told: string[] = [];
      for (let step = 0; step < 5; step++) {
        const said = read(rule.map((r, i) => (i === at ? `${r.split(" | ")[0]} | ${cell}` : r)))[0];
        // Once the cell is read, what is left is about its unit or its answers.
        if (said === undefined || !/(has|har) «.*(sign|tegn)|letter x|bokstaven x|can be read|kan leses/.test(said)) break;
        expect([kind, broken, told.includes(said)]).toEqual([kind, broken, false]);
        told.push(said);
        cell = follow(cell, said);
      }
      seen[kind] = (seen[kind] ?? 0) + told.length;
      // One reason per fault: what it asks for brings up no other.
      expect([kind, broken, told.length <= 1]).toEqual([kind, broken, true]);
      // An amount with its unit in front says what is wrong with it, and no other way to write it.
      if (at === 1) {
        const said = read(rule.map((r, i) => (i === at ? `Price | ${broken}` : r)));
        if (kind === "long word" || other.startsWith(unit)) expect([broken, said[0]]).toEqual([broken, expect.stringMatching(/(, and no amount: (a unit before|the name of)|, og ikke et beløp: (en enhet foran|navnet på)) [^:]*$/)]);
        else expect([broken, said]).toEqual([broken, []]);
        seen[kind] = (seen[kind] ?? 0) + 1;
        continue;
      }
      // These are then the rule as it was, which is drawn. The others got another unit or number, or lost a row.
      const settled = read(rule.map((r, i) => (i === at ? `${r.split(" | ")[0]} | ${cell}` : r)));
      if (["x", "no sign", "two ways"].includes(kind)) expect([kind, broken, cell, settled]).toEqual([kind, broken, cell, []]);
    }
    expect(Object.keys(seen).sort()).toEqual(["choice in a choice", "currency", "long word", "no sign", "number and name", "two ways", "x", "x beside a name"]);
    expect(Object.values(seen).every((n) => n > 0)).toBe(true);
  });
});
