/**
 * `<TryRule>` as read: numbers and units, the sums in both languages, every
 * reason a rule is not drawn, the bounds, and the stops on the slider.
 */

import { describe, expect, test } from "bun:test";
import { readerCellBold, readerCellText } from "../web/web-format.ts";
import { decimal, roundTo, toNumber, type Exact } from "./exact.ts";
import { componentBlocks, parseBlocks } from "./markdown-ast.ts";
import { decimalSign, scanNumber, settleNumber, type WrittenNumber } from "./try-rule-number.ts";
import { workOutRule, type WorkedRule as ExactRule } from "./try-rule-stops.ts";
import { numbersIn, parseSum, sumOf, SumFault } from "./try-rule-sum.ts";

// Invented rules only: a parcel service, a library and a bakery.

const table = (head: string, rows: string[]) => [`| ${head} |`, `|${"---|".repeat(head.split("|").length)}`, ...rows.map((r) => `| ${r} |`)].join("\n");
const RULE = ["Weight | 0–20 kg", "Price per kg | $3", "Ceiling | $40", "By weight | Price per kg × Weight", "**Postage** | the lower of By weight and Ceiling"];
const EXAMPLES = ["A small box | 5 kg | $15", "A heavy box | 18 kg | $40"];
const block = (rule = RULE, examples = EXAMPLES, head = "Example | Weight | Postage") => `<TryRule title="What does the parcel cost?">\n\n${table("Name | Rule", rule)}\n\n${table(head, examples)}\n\n</TryRule>\n`;
/** The rule worked out, its values as `Number`s, which are easier to write down here. */
const inNumbers = (w: ExactRule) => ({
  ...w,
  stops: w.stops.map(toNumber),
  sets: w.sets.map((s) => ({ ...s, stops: s.stops.map(({ answer, parts }) => ({ answer: toNumber(answer), parts: parts.map((v) => v && toNumber(v)) })), fields: s.fields.map((f) => ({ ...f, from: toNumber(f.from), to: toNumber(f.to) })) })),
});
type WorkedRule = ReturnType<typeof inNumbers>;
const read = (md: string, language: "en" | "no" = "en") => {
  const r = workOutRule(componentBlocks(parseBlocks(md), "TryRule")[0]!.children, readerCellText, readerCellBold, language);
  return "faults" in r ? r : inNumbers(r);
};
const faults = (md: string) => {
  const r = read(md);
  return "faults" in r ? r.faults : [];
};
const worked = (md: string, language: "en" | "no" = "en"): WorkedRule => {
  const r = read(md, language);
  if ("faults" in r) throw new Error(JSON.stringify(r.faults.map((f) => f.en)));
  return r;
};
/** What a sum gives where the rows have these values, each with six decimals at most. */
const valueOf = (s: ReturnType<typeof parseSum>, values: readonly number[]) => toNumber(sumOf(s, values.map((v) => decimal(BigInt(Math.round(v * 1e6)), 6)))!);
/** `rule` with one row changed, by its number. */
const row = (n: number, to: string) => RULE.map((r, i) => (i === n ? to : r));

describe("numbers", () => {
  const value = (...cells: string[]) => {
    const numbers = cells.map((c) => {
      const n = scanNumber(c, 0);
      if (!n || n.end !== c.length) throw new Error(`not a number: ${c}`);
      return n.number;
    });
    const sign = decimalSign(numbers);
    if ("fault" in sign) return sign.fault.kind;
    numbers.forEach((n) => settleNumber(n, sign.sign));
    return toNumber(numbers[0]!.value);
  };
  test.each([
    ["84 300 kr", 84300],
    ["84\u00a0300 kr", 84300],
    ["1 234 567,5 kr", 1234567.5],
    ["6,4 %", 0.064],
    ["6.4%", 0.064],
    ["$3.50", 3.5],
    ["€ 40", 40],
    ["kr 500", 500],
    ["20 kg", 20],
    ["1,234.5", 1234.5],
    ["1.234,5", 1234.5],
    ["1,234,567", 1234567],
    ["0,125", 0.125],
    ["1234,567", 1234.567],
    ["−5 dager", -5],
    ["12", 12],
  ] as const)("%s", (cell, want) => {
    expect(value(cell)).toBe(want);
  });
  test("a number that reads in two ways needs another that says which", () => {
    expect(value("1,500")).toBe("either");
    expect(value("1.500 kr")).toBe("either");
    expect(value("1,500", "6,4 %")).toBe(1.5);
    expect(value("1,500", "6.4 %")).toBe(1500);
    expect(value("1.500 kr", "6,4 %")).toBe(1500);
    expect(value("6,4", "6.4")).toBe("both");
    expect(value("1,23,456")).toBe("broken");
    expect(value("1,234.567.890")).toBe("broken");
  });
  test("a word that joins two parts is no unit, and three digits after a space are one number", () => {
    const scan = (s: string) => {
      const n = scanNumber(s, 0);
      return n && [n.number.text, n.number.unit?.text ?? ""];
    };
    expect(scan("40 and Weight")).toEqual(["40", ""]);
    expect(scan("40 og Vekt")).toEqual(["40", ""]);
    expect(scan("12 500 kr")).toEqual(["12 500 kr", "kr"]);
    expect(scan("12 50")).toEqual(["12", ""]);
    expect(scan("weight")).toBeNull();
  });
});

describe("sums", () => {
  const NAMES = ["Rate", "Rate for late books", "40 %-roof", "Days", "Me"];
  const VALUES = [2, 10, 100, 7, 0];
  const settle = (ns: WrittenNumber[]) => ns.forEach((n) => settleNumber(n, "."));
  const sum = (text: string) => {
    const s = parseSum(text, NAMES, 4);
    settle(numbersIn(s));
    return valueOf(s, VALUES);
  };
  test.each([
    ["Rate × Days", 14],
    ["rate * days", 14],
    ["Rate for late books × 2", 20],
    ["40 %-roof − 40 %", 99.6],
    ["2 + 3 × 4", 14],
    ["(2 + 3) × 4", 20],
    ["Days − 2 − 1", 4],
    ["Days - 2", 5],
    ["Days – 2", 5],
    ["Days / 2", 3.5],
    ["the lower of Rate and Days", 2],
    ["The higher of Rate and Days", 7],
    ["det laveste av Rate og Days", 2],
    ["det høyeste av Rate og Days", 7],
    ["the lower of Days and the higher of Rate and 5", 5],
    ["Rate − Days, at least 0", 0],
    ["Rate − Days, minst Rate", 2],
    ["Days / 2, rounded down", 3],
    ["Days / 2, rundet ned", 3],
    ["Days / 2 + 0.4, at least 3.95, rounded down", 3],
  ] as const)("%s", (text, want) => {
    expect(sum(text)).toBe(want);
  });
  test.each([
    ["Rate × Dayz", "Dayz"],
    ["Rates × 2", "Rates"],
    ["Rate Days", "Days"],
    ["Rate ×", "ends too early"],
    ["(Rate × 2", "not closed"],
    ["Rate × 2)", ")"],
    ["the lower of Rate, Days", "needs «and»"],
    ["Rate, rounded up", "rounded up"],
    ["Rate ^ 2", "^"],
    ["Me × 2", "uses itself"],
    [`${"(".repeat(21)}2${")".repeat(21)}`, "more than 20"],
  ])("%s is told", (text, says) => {
    let message = "";
    try {
      parseSum(text, NAMES, 4);
    } catch (e) {
      if (!(e instanceof SumFault)) throw e;
      message = e.words.en;
      expect(e.words.no).not.toBe(e.words.en);
    }
    expect(message).toContain(says);
  });
  // Names that share a word with a unit, or hold a number.
  const HARD = ["Days", "Days late", "2 free days", "Dager", "Dager for sent", "Day 1", "Day 10", "B2", "B3", "År 1", "TAX 2", "Total"];
  const HARD_VALUES = [7, 20, 30, 8, 40, 100, 1000, 3, 4, 5, 6, 0];
  test.each([
    ["Days + 14 days", 21, ["14 days"]],
    ["Days + 14 Days", 21, ["14 Days"]],
    ["14 days × 2", 28, ["14 days", "2"]],
    ["the lower of 14 days and Days late", 14, ["14 days"]],
    ["(Days late − 14 days) × 2, at least 3 days", 12, ["14 days", "2", "3 days"]],
    ["2 × Days", 14, ["2"]],
    ["2 × Days late", 40, ["2"]],
    ["2 free days − 14 days", 16, ["14 days"]],
    ["2 × 2 free days", 60, ["2"]],
    ["Dager + 14 dager", 22, ["14 dager"]],
    ["det høyeste av 14 dager og Dager for sent", 40, ["14 dager"]],
    ["2 × Dager", 16, ["2"]],
    ["2 × Day 1", 200, ["2"]],
    ["B2 + B3", 7, []],
    ["B2 − B3", -1, []],
    ["Day 1 + 5 days", 105, ["5 days"]],
    ["Day 1 + Day 10", 1100, []],
    ["2 × År 1", 10, ["2"]],
    ["TAX 2 + kr 40 + NOK 40", 86, ["kr 40", "NOK 40"]],
  ] as const)("a name beside a unit or with a number in it: %s", (text, want, written) => {
    const s = parseSum(text, HARD, 11);
    const all = numbersIn(s);
    settle(all);
    expect(valueOf(s, HARD_VALUES)).toBe(want);
    expect(all.map((n) => n.text)).toEqual([...written]);
  });
  test.each([
    ["2 Days late", "has «late», which is no row above it"],
    ["5 B2", "has «B2» with no sign before it"],
    ["Days Day 1", "has «Day 1» with no sign before it"],
    ["Days 40", "has «40» with no sign before it"],
    ["B2 + B9", "has «B9», which is no row above it"],
    ["2 × Day 3", "has «Day 3», which is no row above it"],
  ])("%s is refused with a true sentence", (text, says) => {
    expect(() => parseSum(text, HARD, 11)).toThrow(says);
  });
  const BOX = ["Weight", "Price", "Ceiling", "Postage"];
  const told = (text: string, names = BOX) => {
    try {
      parseSum(text, names, names.length - 1);
    } catch (e) {
      if (!(e instanceof SumFault)) throw e;
      return [e.words.en, e.words.no];
    }
    return [];
  };
  test.each([
    ["3 x Weight", "Weight"],
    ["Price x Weight", "Weight"],
    ["Price X Weight", "Weight"],
    ["$3 x 5 kg", "5 kg"],
    ["3x5", "5"],
    ["(3 x Weight) + $1", "Weight) + $1"],
    ["(Price x Weight) + $1", "Weight) + $1"],
    ["the lower of Price x Weight and Ceiling", "Weight and Ceiling"],
    ["the lower of 3 x Weight and Ceiling", "Weight and Ceiling"],
    ["3xWeight", "Weight"],
    ["3 xWeight + $1", "Weight + $1"],
    ["3XWeight", "Weight"],
    ["$3xWeight", "Weight"],
    ["Price xWeight", "Weight"],
    ["(Price xWeight) + $1", "Weight) + $1"],
    ["the lower of 3xWeight and Ceiling", "Weight and Ceiling"],
    ["the lower of Price and 3xWeight", "Weight"],
    ["Price × Weight, at least 3xWeight", "Weight"],
    ["Price × Weight, at least $3xWeight", "Weight"],
    ["Price × Weight, at least 3x(Weight + 2)", "(Weight + 2)"],
    ["3xkr 40", "kr 40"],
    ["3x$2", "$2"],
    ["Price x(Weight + 2)", "(Weight + 2)"],
    ["3x(Weight + 2)", "(Weight + 2)"],
  ])("the letter x for ×: %s", (text, before) => {
    expect(told(text)).toEqual([`has the letter x before «${before}», where a sign belongs: write ×`, `har bokstaven x foran «${before}», der det skal stå et tegn: skriv ×`]);
  });
  test("an x that is no sign is not called one", () => {
    expect(told("Price × x")[0]).toStartWith("has «x», which is no row above it");
    expect(told("Price xl")[0]).toStartWith("has «xl», which is no row above it");
    expect(told("Price Weight")[0]).toBe("has «Weight» with no sign before it, such as × or +");
    expect(told("Price 3 kg x")[0]).toBe("has «3 kg x» with no sign before it, such as × or +");
    // Here x is a row, and what lacks is the sign beside it.
    expect(told("Price x", ["Price", "X", "Postage"])[0]).toBe("has «x» with no sign before it, such as × or +");
    expect(told("3 x Price", ["Price", "X", "Postage"])[0]).toBe("has «Price» with no sign before it, such as × or +");
    expect(told("Price xl", ["Price", "XL", "Postage"])[0]).toBe("has «xl» with no sign before it, such as × or +");
    // A unit that begins with x, a row whose name does, and a unit x with a minus after it.
    for (const text of ["Price × 3 xeroxes", "Price × 3 xWeights", "Price × 3x", "3x-5 + Price"]) expect(told(text)).toEqual([]);
    expect(told("Price × 3 xl", ["Price", "XL", "L", "Postage"])).toEqual([]);
  });
  test("a name with several words, or with a number in it, after a number and an x", () => {
    const names = ["Price per kg", "B2", "Postage"];
    expect(told("3xPrice per kg", names)[0]).toBe("has the letter x before «Price per kg», where a sign belongs: write ×");
    expect(told("3xB2", names)[0]).toBe("has the letter x before «B2», where a sign belongs: write ×");
  });
  test("a forgotten sign inside «lower of» is not told as a forgotten «and»", () => {
    expect(told("the lower of Price Weight and Ceiling")[0]).toBe("has «Weight and Ceiling» with no sign before it, such as × or +");
    expect(told("the lower of Price Weight")[0]).toBe("needs «and» and a second part after «the lower of Price»");
  });
  test.each([
    ["Price × Weight, at least $3 − $2", "− $2", "at least $3"],
    ["Price × Weight, at least $3 + $2", "+ $2", "at least $3"],
    ["Price × Weight, at least 3 x Weight", "Weight", "at least 3 x"],
    ["Price × Weight, minst $3 / 2, rundet ned", "/ 2, rundet ned", "minst $3"],
    ["Weight / 7, rounded down + 2", "+ 2", "rounded down"],
    ["Weight / 7, at least 3, rounded down × 2", "× 2", "rounded down"],
  ])("nothing goes on after the last «at least» or «rounded down»: %s", (text, rest, end) => {
    const least = /^(at least|minst)/.exec(end)?.[0];
    expect(told(text)).toEqual([
      `has «${rest}» after «${end}», where the sum has ended: go on in a row of its own${least ? `, or put a sum after «${least}» in brackets` : ""}`,
      `har «${rest}» etter «${end}», der regnestykket er slutt: regn videre i en egen rad${least ? `, eller sett et regnestykke etter «${least}» i parentes` : ""}`,
    ]);
    // Both ways out are read.
    for (const way of ["Price × Weight, at least ($3 − $2)", "Postage − $2"]) expect(told(way, ["Weight", "Price", "Postage", "To pay"])).toEqual([]);
  });
  test.each([
    ["the lower of Price and Ceiling + $1", "the lower of Price and (Ceiling + $1)", "(the lower of Price and Ceiling) + $1", "lower of"],
    ["The higher of Price and Ceiling − $1 × 2, at least 0", "The higher of Price and (Ceiling − $1 × 2)", "(The higher of Price and Ceiling) − $1 × 2", "higher of"],
    ["the lower of Price and 40 % × Ceiling, rounded down", "the lower of Price and (40 % × Ceiling)", "(the lower of Price and 40 %) × Ceiling", "lower of"],
    ["$2 + the lower of Price and Ceiling / 2", "the lower of Price and (Ceiling / 2)", "(the lower of Price and Ceiling) / 2", "lower of"],
    ["($2 + the lower of Price and Ceiling / 2 ) × 3", "the lower of Price and (Ceiling / 2)", "(the lower of Price and Ceiling) / 2", "lower of"],
    ["det laveste av Price og Ceiling + $1", "det laveste av Price og (Ceiling + $1)", "(det laveste av Price og Ceiling) + $1", "laveste av"],
    ["det høyeste av Price og Ceiling − $1, minst 0", "det høyeste av Price og (Ceiling − $1)", "(det høyeste av Price og Ceiling) − $1", "høyeste av"],
  ])("a sign after the second part of a choice asks for brackets: %s", (text, last, whole, words) => {
    const [en, no] = told(text);
    expect(en).toBe(`can be read in two ways: write «${last}» or «${whole}»`);
    expect(no).toBe(`kan leses på to måter: skriv «${last}» eller «${whole}»`);
    expect(en).toContain(words);
    // Both ways are read, and are two different sums.
    const numbers = [last, whole].map((way) => {
      const s = parseSum(way, BOX, 3);
      settle(numbersIn(s));
      return [[0.2, 40], [36, 40], [100, 40], [36, 0.5]].map(([price, ceiling]) => valueOf(s, [12, price!, ceiling!, 0]));
    });
    expect(numbers[0]).not.toEqual(numbers[1]);
  });
  test("a sign that lacks after such a choice is told first, and a choice inside the first part has its own two ways", () => {
    for (const last of ["3 x Weight", "Price x Weight"]) expect(told(`the lower of Price and Ceiling + ${last}`)[0]).toBe("has the letter x before «Weight», where a sign belongs: write ×");
    expect(told("the lower of Price and Ceiling + $1 Weight")[0]).toBe("has «Weight» with no sign before it, such as × or +");
    expect(told("the lower of the higher of Price and $2 + $1 and Ceiling")[0]).toBe("can be read in two ways: write «the higher of Price and ($2 + $1)» or «(the higher of Price and $2) + $1»");
  });
  test.each([
    ["the lower of Price + $1 and Ceiling", 37],
    ["the lower of Price × 2 and Ceiling, at least $50", 50],
    ["$1 + the lower of Price and Ceiling", 37],
    ["the lower of Price and Ceiling, rounded down", 36],
    ["the lower of Price and the higher of $2 and Ceiling", 36],
    ["(the lower of Price and Ceiling) − $1", 35],
  ])("a choice that reads in one way needs no brackets: %s", (text, want) => {
    const s = parseSum(text, BOX, 3);
    settle(numbersIn(s));
    expect(valueOf(s, [12, 36, 40, 0])).toBe(want);
  });
  test.each([
    ["Price -- 5", "-- 5"],
    ["Price − −5", "− −5"],
    ["Price + -5", "+ -5"],
    ["Price × -5", "× -5"],
    ["Price ** 2", "** 2"],
    ["Price - - Weight", "- - Weight"],
    ["the lower of Price and Ceiling -- 5", "-- 5"],
  ])("two signs in a row are told: %s", (text, signs) => {
    expect(told(text)).toEqual([`has two signs in a row, «${signs}»: take one away, or put a number below 0 in brackets`, `har to tegn etter hverandre, «${signs}»: ta bort det ene, eller sett et tall under 0 i parentes`]);
  });
  test("a minus before a number is read at the start and after a bracket, and a name can start with a sign", () => {
    const value = (text: string, names = BOX) => {
      const s = parseSum(text, names, names.length - 1);
      settle(numbersIn(s));
      return valueOf(s, [12, 36, 40, 0]);
    };
    expect([value("−5 + Price"), value("Price + (−5)"), value("Price × (-2)"), value("the higher of -5 and Weight"), value("Price - -off", ["Weight", "Price", "-off", "Postage"])]).toEqual([31, 31, -72, 12, -4]);
  });
  test("20 brackets inside each other are read, a «lower of» counted with them", () => {
    const nested = (n: number) => `${"(".repeat(n)}2${")".repeat(n)}`;
    expect([sum(nested(20)), sum(`the lower of ${nested(19)} and 5`)]).toEqual([2, 2]);
    expect(told(`the lower of ${nested(20)} and 5`)).toEqual(["has more than 20 brackets or «lower of» inside each other", "har mer enn 20 parenteser eller «laveste av» inni hverandre"]);
  });
  // The fastest runs of each length are compared, and tried again till they are near: a busy machine makes some slow, not all.
  test("a long row costs its length: eight times as long is not sixty-four times as slow", () => {
    const names = Array.from({ length: 30 }, (_, i) => `Row number ${i}`);
    for (const [bit, tail] of [["1 + ", "1"], ["1 000 ", "x"], ["Row number 1", "?"], ["    ", "1"], ["1,", "1"], ["-", "1"], ["(", ""], ["aaaaaaaaaaa ", ""]] as const) {
      const cost = (n: number) => {
        const text = bit.repeat(n) + tail;
        const from = performance.now();
        try {
          parseSum(text, names, 29);
        } catch (e) {
          if (!(e instanceof SumFault)) throw e;
        }
        return performance.now() - from;
      };
      let [short, long] = [Infinity, Infinity];
      // Under a millisecond the clock says little.
      const slow = () => long > 1 && long > 24 * short;
      const from = performance.now();
      for (let k = 0; k < 3 || (slow() && performance.now() - from < 3000); k++) [short, long] = [Math.min(short, cost(250)), Math.min(long, cost(2000))];
      expect({ bit, slow: slow() }).toEqual({ bit, slow: false });
    }
  });
});

describe("a rule that is drawn", () => {
  test("the parcel: its rows, stops and fields", () => {
    const w = worked(block());
    expect(w.stops).toEqual(Array.from({ length: 21 }, (_, i) => i));
    expect(w.sets).toHaveLength(1);
    expect(w.sets[0]!.fields.map((f) => [f.first, f.part, Math.round(f.from * 1000) / 1000])).toEqual([[0, 0, 0], [14, 1, 13.333]]);
    expect([5, 13, 14, 18].map((i) => w.sets[0]!.stops[i]!.answer)).toEqual([15, 39, 40, 40]);
    expect(w.sets[0]!.stops[18]!.parts).toEqual([54, 40]);
    expect(w.rule.rows.map((r) => r.unit)).toEqual(["kg", "$", "$", "$", "$"]);
  });

  const LOAN = ["Lån | 0–50 000 kr", "Fribeløp | 9 500 kr", "Rente | 7,5 %", "Renter | Rente × Lån", "40 %-grensen | 40 % × (Lån − Fribeløp), minst 0", "**Å betale** | det laveste av Renter og 40 %-grensen, rundet ned"];
  const LOANS = ["Lite lån | 9 000 kr | | | 0 kr", "Middels lån | 11 000 kr | | 825 kr | 600 kr", "Middels lån i fjor | 11 000 kr | 7,0 % | 770 kr | 600 kr", "Stort lån | 40 030 kr | | 3 002,25 kr | 3 002 kr"];
  const loan = block(LOAN, LOANS, "Eksempel | Lån | Rente | Renter | Å betale");
  test("a Norwegian rule with a rate, a ceiling and an example with a rate of its own", () => {
    const w = worked(loan, "no");
    expect(w.sets.map((s) => s.own.map((o) => o.text))).toEqual([[], ["7,0 %"]]);
    // 0 up to the free amount, then the ceiling, then the rate.
    expect(w.sets[0]!.fields.map((f) => [w.rule.rows[(w.parts[f.part] as { row: number }).row]!.name, f.nothing, Math.round(f.from)])).toEqual([["40 %-grensen", true, 0], ["40 %-grensen", false, 9500], ["Renter", false, 11692]]);
    expect(w.sets[1]!.fields.at(-1)!.from).toBeCloseTo(3800 / 0.33, 3);
    // 40 030 kr is no round step, and still a stop.
    expect(w.stops.length).toBeLessThanOrEqual(401);
    expect(w.stops).toContain(40030);
    expect(w.sets[0]!.stops[w.examples[3]!.stop]!.answer).toBe(3002);
    expect(w.rule.rows.map((r) => r.unit)).toEqual(["kr", "kr", "%", "kr", "kr", "kr"]);
  });

  test("an example that writes the rule's own number uses the rule's own set", () => {
    const w = worked(block(RULE, ["A small box | 5 kg | $3 | $15", "Last year | 5 kg | $4 | $20", "A heavy box | 18 kg | | $40", "A tiny box | 1 kg | | $3"], "Example | Weight | Price per kg | Postage"));
    expect(w.examples.map((e) => e.set)).toEqual([0, 1, 0, 0]);
  });

  test("with no «lower of» there is one field and one line; two apart from each other are one field too", () => {
    const one = worked(block(["Loaves | 0–12", "Price | $4", "Bag | $1", "**To pay** | Price × Loaves + Bag"], ["Two loaves | 2 | $9"], "Example | Loaves | To pay"));
    expect([one.hasChoice, one.parts.length, one.sets[0]!.fields.length]).toEqual([false, 1, 1]);
    const two = worked(block(["Loaves | 0–12", "**To pay** | (the lower of Loaves and 5) + (the higher of Loaves and 3)"], ["Two | 2 | 5", "Eight | 8 | 13"], "Example | Loaves | To pay"));
    expect([two.hasChoice, two.sets[0]!.fields.length]).toEqual([false, 1]);
  });

  const named = (w: WorkedRule) => w.sets[0]!.fields.map((f) => [f.nothing ? 0 : w.parts[f.part]!.text.trim(), f.first, Number(f.from.toFixed(4))]);
  test("a part that takes over before the first step, from an answer of 0, keeps the stretch ahead of it", () => {
    const w = worked(block(["Income | 0–200 000 kr", "Allowance | 400 kr", "**Deduct** | the lower of Income and Allowance"], ["A year | 50 000 kr | 400 kr"], "Example | Income | Deduct"));
    expect(named(w)).toEqual([["Income", 0, 0], ["Allowance", 1, 400]]);
  });
  test("a stretch that is 0 by its rounding says so, and one with no step of its own does not", () => {
    const rounded = (rate: string, most: string, examples: string[]) => named(worked(block(["Weight | 0–20 kg", `Rate | ${rate}`, `Most | ${most}`, "By weight | Rate × Weight", "**Postage** | the lower of By weight and Most, rounded down"], examples, "Example | Weight | By weight | Postage")));
    expect(rounded("$0.10", "$1", ["Nine | 9 kg | $0.90 | $0", "All | 20 kg | $2 | $1"])).toEqual([[0, 0, 0], ["Most", 10, 10]]);
    // The answer goes from $0 to $1 at the last step alone.
    expect(rounded("$0.05", "$1", ["Nine | 9 kg | $0.45 | $0", "All | 20 kg | $1 | $1"])).toEqual([[0, 0, 0], ["By weight", 20, 20]]);
    expect(rounded("$0.20", "$2", ["Four | 4 kg | $0.80 | $0", "All | 20 kg | $4 | $2"])).toEqual([[0, 0, 0], ["By weight", 5, 5], ["Most", 11, 10]]);
    expect(rounded("$3", "$40", ["Five | 5 kg | $15 | $15", "All | 20 kg | $60 | $40"])).toEqual([["By weight", 0, 0], ["Most", 14, 13.3333]]);
  });

  test("a part that decides at the last step alone is not lost in the stretch beside it", () => {
    const w = worked(block(["Days | 0–12", "Weeks | Days / 4, rounded down", "**Pages** | the higher of 2 and Weeks"], ["Two | 2 | 0 | 2", "All | 12 | 3 | 3"], "Example | Days | Weeks | Pages"));
    expect(named(w)).toEqual([["2", 0, 0], ["Weeks", w.stops.length - 1, 12]]);
  });
  test("two parts that are one number along the slider are one stretch, whatever the noise of their fractions", () => {
    const w = worked(block(["Days | 0–12", "Part | Days / 7", "**Answer** | the higher of Part and (Days / 14 × 2)"], ["Seven | 7 | 1", "Two | 12 | 1.71"], "Example | Days | Answer"));
    expect(named(w)).toEqual([["Part", 0, 0]]);
  });

  /** The rule with these sums, the last one the answer, and 12 examples that write every row's value. */
  const withExamples = (from: number, to: number, rows: [name: string, sum: string][], at = (i: number) => from + Math.round(((to - from) * i) / 11)) => {
    const names = ["Days", ...rows.map(([name]) => name)];
    const sums = rows.map(([, sum], i) => parseSum(sum, names, i + 1));
    for (const n of sums.flatMap(numbersIn)) settleNumber(n, ".");
    const examples = Array.from({ length: 12 }, (_, i) => {
      const values: Exact[] = [decimal(BigInt(at(i)))];
      for (const s of sums) values.push(sumOf(s, values)!);
      return `E${i}x | ${values.map((v) => toNumber(decimal(roundTo(v, 4), 4))).join(" | ")}`;
    });
    return block([`Days | ${from}–${to}`, ...rows.map(([name, sum], i) => `${i === rows.length - 1 ? `**${name}**` : name} | ${sum}`)], examples, `Example | ${names.join(" | ")}`);
  };
  // Worked out by hand: each stretch's name (0 where the answer is 0), its first stop, and where it begins.
  test.each<[string, [number, number], [string, string][], (string | number)[][]]>([
    ["a falling line is 0 from the stop where it gets there", [0, 20], [["Left", "5 − Days"], ["A", "the higher of Left and 0"]], [["Left", 0, 0], [0, 5, 5]]],
    ["a rising line leaves 0 after the last stop with 0", [0, 20], [["Left", "Days − 5"], ["A", "the higher of Left and 0"]], [[0, 0, 0], ["Left", 6, 5]]],
    ["two parts that round down to 0 are one stretch of 0", [0, 20], [["Low", "Days × 0.1"], ["High", "Days × 0.05 + 0.4"], ["A", "the higher of Low and High, rounded down"]], [[0, 0, 0], ["Low", 10, 10]]],
    ["two parts that are under the floor in turn are one stretch of 0", [0, 20], [["Up", "Days − 15"], ["Down", "5 − Days"], ["A", "the lower of Up and Down, at least 0"]], [[0, 0, 0]]],
    ["0 at both ends", [0, 20], [["Up", "Days − 5"], ["Down", "15 − Days"], ["A", "the lower of Up and Down, at least 0"]], [[0, 0, 0], ["Up", 6, 5], ["Down", 11, 10], [0, 15, 15]]],
    ["one stop alone with 0 goes with its part", [0, 20], [["Up", "Days − 10"], ["A", "the lower of Up and 5"]], [["Up", 0, 0], ["5", 16, 15]]],
    ["two equal parts that pass 0", [0, 12], [["A", "the lower of Days × 0.1 − 0.3 and (Days / 10 − 0.3)"]], [["Days × 0.1 − 0.3", 0, 0]]],
    ["two equal parts that pass 0, the other way round", [0, 12], [["A", "the higher of Days / 10 − 0.3 and (Days × 0.1 − 0.3)"]], [["Days / 10 − 0.3", 0, 0]]],
    ["two parts that differ between the stops alone", [0, 5000], [["Part", "Days, rounded down"], ["A", "the higher of Part and Days"]], [["Part", 0, 0]]],
    ["two parts that meet at a stop: the first of them has it", [0, 20], [["A", "the lower of Days × 2 and 20"]], [["Days × 2", 0, 0], ["20", 11, 10]]],
    ["the same with the parts in the other order", [0, 20], [["A", "the lower of 20 and Days × 2"].map((t) => t.replace("Days × 2", "(Days × 2)")) as [string, string]], [["Days × 2", 0, 0], ["20", 11, 10]]],
    ["below 0 on the slider", [-10, 10], [["Down", "0 − Days"], ["A", "the higher of Down and Days"]], [["Down", 0, -10], ["Days", 11, 0]]],
    ["a part that decides between two stops alone is not shown", [0, 20], [["Low", "Days × 10"], ["Middle", "Days × 5 + 24.4"], ["A", "the lower of Low and (the lower of Middle and 49)"]], [["Low", 0, 0], ["49", 5, 4.88]]],
    ["a part that is as good again at the one place in the middle of two stops", [0, 7600], [["One", "Days × 1.6 − 15"], ["Two", "Days × 0.1"], ["Three", "1 − Days × 3"], ["A", "the higher of One and (the lower of Two and Three)"]], [["Two", 0, 0], ["One", 1, 0.3226]]],
    ["an answer that touches 0 in the middle of two stops, before it stays there", [0, 7600], [["Down", "10 − Days"], ["Up", "Days − 10"], ["End", "18.5 − Days"], ["A", "the lower of End and (the higher of Down and Up), at least 0"]], [["Down", 0, 0], [0, 1, 18.5]]],
    ["one part at every stop, where another part is as good at first", [0, 20], [["Up", "Days / 4 + 3"], ["A", "the higher of 3 and Up"]], [["Up", 0, 0]]],
  ])("the stretches: %s", (_, [from, to], rows, want) => {
    expect(named(worked(withExamples(from, to, rows)))).toEqual(want);
  });
  test("12 stretches are drawn, and 13 are not", () => {
    // Each seven days go up in one step, and a line three days behind crosses it: two stretches a week.
    const weeks = (to: number) => read(withExamples(0, to, [["Weeks", "Days / 7, rounded down"], ["Pages", "the lower of Weeks × 7 and (Days − 3)"]]));
    const [most, more] = [weeks(41), weeks(42)];
    expect("faults" in most ? most.faults.map((f) => f.en) : most.sets[0]!.fields.length).toBe(12);
    expect("faults" in more ? more.faults.map((f) => f.en) : more.sets[0]!.fields.length).toEqual(["the row «Pages» changes more than 12 times which part decides, and that is no picture"]);
  });

  test("the stretches of many rules, held against a check that knows only what the rule says", () => {
    let seed = 7;
    const upTo = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    type Line = [text: string, value: (x: number) => number];
    const down = (x: number) => Math.floor(x + 1e-9);
    const wrong: string[] = [];
    const seen = { drawn: 0, zeroInside: 0, zeroRuns: 0, single: 0, three: 0, falling: 0 };
    for (let k = 0; k < 160; k++) {
      const long = [12, 20, 40, 300, 5000, 200000][upTo(6)]!;
      // One in eight is 0 between two slopes, which chance seldom gives.
      const valley = k % 8 === 0;
      const from = valley || upTo(3) ? 0 : -upTo(long);
      const c = () => upTo([long, 20][upTo(2)]!) + 1;
      const line = (): Line => {
        const [a, b, by] = [(upTo(300) + 1) / 100, c(), upTo(20) + 1];
        return ([
          [`Days × ${a} − ${b}`, (x) => x * a - b],
          [`${b} − Days × ${a}`, (x) => b - x * a],
          [`${b} − Days`, (x) => b - x],
          [`${b}`, () => b],
          ["0", () => 0],
          [`Days / ${by}`, (x) => x / by],
          [`Days × ${by} / ${by * 10}`, (x) => x / 10],
          ["Days × 0.1", (x) => x / 10],
          ["Days / 4, rounded down", (x) => down(x / 4)],
        ] as Line[])[upTo(9)]!;
      };
      const [falls, rises] = [1 + upTo(long / 3), long - 1 - upTo(long / 3)];
      const lines: Line[] = valley ? [[`${falls} − Days`, (x) => falls - x], [`Days − ${rises}`, (x) => x - rises]] : Array.from({ length: 2 + upTo(3) }, line);
      const NAMES = ["One", "Two", "Three", "Four"];
      const higher = lines.map(() => valley || upTo(2) === 0);
      // The first with the rest as one: «the lower of One and (the higher of Two and Three)».
      const all = (i: number): string => (i === lines.length - 1 ? NAMES[i]! : `the ${higher[i] ? "higher" : "lower"} of ${NAMES[i]} and ${all(i + 1)}`);
      const pick = (x: number, i = 0): number => (i === lines.length - 1 ? lines[i]![1](x) : Math[higher[i] ? "max" : "min"](lines[i]![1](x), pick(x, i + 1)));
      const [floor, rounds] = [valley ? 0 : [null, 0, 0, 3][upTo(4)]!, upTo(3) === 0];
      const answer = (x: number) => {
        const least = Math.max(pick(x), floor ?? -Infinity);
        return rounds ? down(least) : least;
      };
      const rows = [...lines.map(([text], i): [string, string] => [NAMES[i]!, text]), ["Answer", `${all(0)}${floor === null ? "" : `, at least ${floor}`}${rounds ? ", rounded down" : ""}`] as [string, string]];
      const w = read(withExamples(from, from + long, rows, () => from + upTo(long + 1)));
      if ("faults" in w) continue;
      seen.drawn++;
      const { stops: xs } = w;
      const { fields, stops } = w.sets[0]!;
      const say = (what: string) => wrong.push(`${what}: ${rows.map((r) => r.join(" | ")).join("; ")}, ${from} to ${from + long}, ${JSON.stringify(named(w))}`);
      const most = (values: number[]) => Math.max(...values.map(Math.abs)) * 1e-10;
      const room = { pick: most(xs.map((x) => pick(x))), answer: most(xs.map(answer)) };
      const zero = xs.map((x) => Math.abs(answer(x)) <= room.answer);
      const inRun = zero.map((z, i) => z && (zero[i - 1] === true || zero[i + 1] === true));
      const gives = (x: number) => lines.flatMap(([, f], p) => (Math.abs(f(x) - pick(x)) <= room.pick ? [p] : []));
      const givesAt = xs.map(gives);
      const fieldAt = (i: number) => fields.findLast((f) => f.first <= i)!;
      if (xs.some((x, i) => Math.abs(stops[i]!.answer - answer(x)) > room.answer + 1e-9)) say("a value");
      xs.forEach((x, i) => {
        const f = fieldAt(i);
        if (f.nothing !== inRun[i]) say(`0 at ${x}`);
        if (!givesAt[i]!.includes(f.by.findLast((b) => b.first <= i)!.part) || (!f.nothing && f.by.length > 1)) say(`the part in the sentence at ${x}`);
        if (!f.nothing && !givesAt[i]!.includes(f.part)) say(`the part at ${x}`);
      });
      // Two neighbours are one stretch when both are 0, or when both have one part's name.
      if (fields.some((f, i) => i > 0 && (f.nothing ? fields[i - 1]!.nothing : !fields[i - 1]!.nothing && fields[i - 1]!.part === f.part))) say("two alike beside each other");
      if (fields[0]!.from !== xs[0] || fields.at(-1)!.to !== xs.at(-1) || fields.some((f, i) => i > 0 && f.from !== fields[i - 1]!.to)) say("the ends");
      // Each border stands between the last stop of one stretch and the first of the next.
      if (fields.some((f, i) => i > 0 && !(f.from >= xs[f.first - 1]! && f.from <= xs[f.first]!))) say("a border's place");
      // Just before it the stretch ahead still holds, and just after it no more.
      const off = long * 1e-7;
      fields.slice(1).forEach((f, i) => {
        const [last, next, before] = [xs[f.first - 1]!, xs[f.first]!, fields[i]!];
        const zeroAt = (x: number, exact: boolean) => Math.abs(exact ? Math.max(pick(x), floor ?? -Infinity) : answer(x)) <= room.answer;
        const edge = before.nothing ? last : next;
        const side = before.nothing || f.nothing ? (x: number) => zeroAt(x, zeroAt(edge, true)) === before.nothing : (x: number) => gives(x).includes(before.part);
        if ((f.from - off > last && !side(f.from - off)) || (f.from + off < next && side(f.from + off))) say(`the border ${f.from}`);
      });
      // The fewest: by trying every way to cut each run of stops that is not 0.
      const fewest = [0];
      for (let end = 1; end <= xs.length; end++) {
        let best = Infinity;
        let common = lines.map((_, p) => p);
        for (let i = end - 1; i >= 0 && inRun[i] === inRun[end - 1]; i--) {
          if (!inRun[i]) common = common.filter((p) => givesAt[i]!.includes(p));
          if (common.length === 0) break;
          best = Math.min(best, fewest[i]! + 1);
        }
        fewest.push(best);
      }
      if (fields.length !== fewest.at(-1)) say(`${fewest.at(-1)} would do`);
      if (fields.some((f, i) => f.nothing && i > 0 && i < fields.length - 1)) seen.zeroInside++;
      if (inRun.includes(true)) seen.zeroRuns++;
      if (zero.some((z, i) => z && !inRun[i])) seen.single++;
      if (fields.length > 2) seen.three++;
      if (stops.at(-1)!.answer < stops[0]!.answer) seen.falling++;
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(Object.entries(seen).filter(([, n]) => n < 10)).toEqual([]);
  });

  test("one choice inside another is one choice of three, and what stands around it counts in each line", () => {
    const w = worked(block(["Days | 0–40 days", "Fee | $2", "Floor | $6", "Most | $50", "By day | Fee × Days", "**To pay** | (the lower of Most and the higher of By day and Floor) + $1"], ["One day | 1 days | $7", "Ten days | 10 days | $21", "Forty days | 40 days | $51"], "Example | Days | To pay"));
    expect(w.parts.map((p) => p.text)).toEqual(["Most", "By day", "Floor"]);
    expect(w.sets[0]!.fields.map((f) => w.parts[f.part]!.text)).toEqual(["Floor", "By day", "Most"]);
    expect(w.sets[0]!.stops[10]!.parts).toEqual([51, 21, 7]);
  });

  test("the slider goes by whole numbers when the tables do, and by the range's own decimals else", () => {
    const steps = (range: string, at: string) => {
      const w = worked(block(["Weight | " + range, "Price | $3", "**Postage** | Price × Weight"], [`One | ${at}`], "Example | Weight | Postage"));
      return [w.stops.length, Number((w.stops[2]! - w.stops[1]!).toPrecision(6))];
    };
    expect(steps("0–20 kg", "5 kg | $15")).toEqual([21, 1]);
    expect(steps("0.0–20.0 kg", "5 kg | $15")).toEqual([201, 0.1]);
    // Too few whole numbers for a picture.
    expect(steps("0–5 kg", "2 kg | $6")).toEqual([251, 0.02]);
    expect(steps("0–200 000 kg", "20 000 kg | $60 000")).toEqual([401, 500]);
    expect(steps("0–200 000 kg", "20 001 kg | $60 003")).toEqual([202, 1000]);
    expect(steps("0–100 %", "20 % | $0.60")).toEqual([101, 0.01]);
  });

  test("a unit that is also a row's name is a unit after a number, in both languages", () => {
    const en = worked(block(["Days | 0–60 days", "Fee | $2", "**To pay** | Fee × (the higher of 0 days and (Days − 14 days))"], ["Early | 13 days | $0", "Late | 20 days | $12", "On the day | 14 days | $0"], "Example | Days | To pay"));
    expect(en.sets[0]!.stops[20]!.answer).toBe(12);
    const no = worked(block(["Dager | 0–60 dager", "Gebyr | 2 kr", "**Å betale** | Gebyr × (Dager − 14 dager), minst 0"], ["Tidlig | 13 dager | 0 kr", "Sent | 20 dager | 12 kr", "I tide | 14 dager | 0 kr"], "Eksempel | Dager | Å betale"), "no");
    expect(no.sets[0]!.stops[20]!.answer).toBe(12);
  });

  test("a row's name can hold a number", () => {
    const w = worked(block(["Weight | 0–20 kg", "B2 | $3", "TAX 2 | $5", "År 1 | B2 × Weight", "Day 1 | År 1", "Diff | TAX 2 − B2", "**Postage** | Day 1 + Diff"], ["A | 5 kg | $17", "B | 18 kg | $56"], "Example | Weight | Postage"));
    expect(w.sets[0]!.stops[5]!.answer).toBe(17);
  });

  test("half a cent is room, a cent is not", () => {
    const third = (says: string) => faults(block(["Loaves | 0–12", "**To pay** | Loaves × $10 / 3"], [`One | 1 | ${says}`], "Example | Loaves | To pay"));
    expect(third("$3.33")).toEqual([]);
    expect(third("$3.34").map((f) => f.en)).toEqual(["the example «One» says «To pay» is $3.34, and the rule gives $3.33"]);
  });

  const litres = (rate: string, answer: string, more: string[] = []) => faults(block(["Bread | 0–12", `Water | ${rate}`, "**Mix** | Water × Bread"], [`One | 1 | ${answer}`, ...more], "Example | Bread | Mix")).map((f) => f.en);
  test("the room is half of the last decimal the example shows", () => {
    expect(litres("0.121 l", "0.125 l", ["Four | 4 | 0.484 l"])).toEqual(["the example «One» says «Mix» is 0.125 l, and the rule gives 0.121\u00a0l"]);
    expect(litres("0.1254 l", "0.125 l")).toEqual([]);
    // Only a number that could be a thousand has a last 0 that says nothing.
    expect(litres("0.1254 l", "0.1250 l").join()).toMatch(/says «Mix» is .*, and the rule gives/);
    expect(litres("1.1254 l", "1.1250 l")).toEqual([]);
    expect(litres("1.1254 l", "1.1260 l").join()).toMatch(/says «Mix» is .*, and the rule gives/);
    expect(litres("0.1256 l", "0.125 l").join()).toMatch(/says «Mix» is .*, and the rule gives/);
    expect(litres("0.521 l", "0.52 l")).toEqual([]);
    expect(litres("5.74 l", "5.7 l")).toEqual([]);
    expect(litres("5.76 l", "5.7 l").join()).toMatch(/says «Mix» is .*, and the rule gives/);
    // With no decimals shown the answer is taken as exact.
    expect(litres("5.74 l", "6 l").join()).toMatch(/says «Mix» is .*, and the rule gives/);
    // The reason shows as many decimals as the example.
    expect(litres("1.1213 l", "1.125 l", ["Two | 2 | 2.24 l"])).toEqual(["the example «One» says «Mix» is 1.125 l, and the rule gives 1.121\u00a0l"]);
  });
  test("money has at most half a cent, and a percentage counts its own decimals", () => {
    expect(litres("$3.34", "$3.3").join()).toMatch(/says «Mix» is .*, and the rule gives/);
    expect(litres("$0.121", "$0.125").join()).toMatch(/says «Mix» is .*, and the rule gives/);
    expect(litres("0.354 %", "0.35 %")).toEqual([]);
    expect(litres("0.354 %", "0.350 %").join()).toMatch(/says «Mix» is .*, and the rule gives/);
    expect(litres("6.24 %", "6.2 %")).toEqual([]);
  });
  test("a rounded example does not prove a number, and a small one still does", () => {
    expect(litres("0.5 l", "0.5 l")).toEqual([]);
    const spare = (add: string) => faults(block(["Bread | 0–12", "Water | 5.72 l", `**Mix** | Water × Bread + ${add}`], ["One | 1 | 5.7 l"], "Example | Bread | Mix")).map((f) => f.en);
    expect(spare("0.02 l")).toEqual([]);
    expect(spare("0.002 l")).toEqual(["the row «Mix» has the number 0.002 l, and no example shows that it is not 0.003\u00a0l: write one where that changes the answer"]);
  });

  const tried = (rule: string[], examples: string[]) => faults(block(rule, examples, "Example | Days | Fee")).map((f) => [f.row, f.en, f.no]);
  test("a small amount and a rounded sum are tried by an example that uses their number", () => {
    expect(tried(["Days | 0–70", "Rate | $0.10", "**Fee** | Rate × Days"], ["Two | 2 | $0.20"])).toEqual([]);
    expect(tried(["Days | 0–70", "**Fee** | Days / 7, rounded down"], ["Ten | 10 | 1", "More | 25 | 3", "Most | 60 | 8"])).toEqual([]);
    expect(tried(["Days | 0–70", "Weeks | Days / 7, rounded down", "**Fee** | the lower of Weeks and 3"], ["Some | 23 | 3", "Most | 60 | 3"])).toEqual([]);
  });
  test("a small amount shows in a large answer, as in a small one", () => {
    const loan = (rows: string[]) => faults(block(["Loan | 0–90000000 kr", "**Cost** | Loan × 5 % + 0,10 kr"], rows, "Example | Loan | Cost")).map((f) => f.en);
    expect(loan(["A | 6000000 kr | 300000,10 kr", "B | 8000000 kr | 400000,10 kr"])).toEqual([]);
    expect(loan(["A | 60000000 kr | 3000000,10 kr", "B | 80000000 kr | 4000000,10 kr"])).toEqual([]);
  });
  test("a ceiling, a floor or a row that no example reaches is still told, however far one step in its last digit goes", () => {
    const unused = (n: string, other: string) => [[expect.any(Number), `the row «Fee» has the number ${n}, and no example shows that it is not ${other}: write one where that changes the answer`, `raden «Fee» har tallet ${n}, og ingen av eksemplene viser at det ikke er ${other}: skriv et der det endrer svaret`]];
    for (const [most, other] of [["$2", "$3"], ["$1", "$2"], ["$0.5", "$0.60"]] as const) expect(tried(["Days | 0–70", "**Fee** | the lower of $0.10 × Days and " + most], ["Four | 4 | $0.40"])).toEqual(unused(most, other));
    expect(tried(["Days | 0–70", "**Fee** | $0.10 × Days, at least $1"], ["Twelve | 12 | $1.20"])).toEqual(unused("$1", "$0"));
    expect(tried(["Days | 0–70", "**Fee** | the lower of Days / 7 and 3, rounded down"], ["Ten | 7 | 1"])).toEqual(unused("3", "4"));
    // The rounding makes 2.86 into 2, and 3 is still not reached.
    expect(tried(["Days | 0–70", "Weeks | Days / 7, rounded down", "**Fee** | the lower of Weeks and 3"], ["Two | 14 | 2", "Nearly | 20 | 2"])).toEqual(unused("3", "4"));
    // One example uses 5 and its answer is rounded; the other shows a step from 5 to 4 and does not use it.
    const two = faults(block(["Days | 0–70", "Low | the lower of Days and 5", "**Fee** | Low / 4, rounded down"], ["Many | 20 | | 1", "Few | 4.5 | 4.5 | 1", "None | 1 | 1 | 0", "Four | 4 | | 1"], "Example | Days | Low | Fee"));
    expect(two.map((f) => f.en)).toEqual([expect.stringContaining("«Low» has the number 5, and no example shows that it is not 6:")]);
  });
});

describe("a percentage beside a number that is none", () => {
  const ROWS = ["Loaves | 0–12", "Rate | 10 %", "Most | 500 %"];
  const said = (sum: string, examples: string[]) => faults(block([...ROWS.filter((r, i) => i === 0 || sum.includes(r.split(" ")[0]!)), `**Total** | ${sum}`], examples, "Example | Loaves | Total")).map((f) => [f.en, f.no]);
  const put = [
    "the row «Total» puts % and a number with no unit together: 7 % of a sum is written 7 % × the sum, and 1 is written 100 %",
    "raden «Total» legger sammen % og et tall uten enhet: 7 % av en sum skrives 7 % × summen, og 1 skrives 100 %",
  ];
  test.each([
    ["Loaves + 10 %", ["Two | 2 | 2.1"]],
    ["Loaves − Rate", ["Two | 2 | 1.9"]],
    ["10 % + Loaves", ["Two | 2 | 2.1"]],
    ["(Loaves + 2) + 10 %", ["Two | 2 | 4.1"]],
    ["the lower of Loaves and Most", ["Two | 2 | 2", "Eight | 8 | 5"]],
    ["the higher of 50 % and Loaves", ["None | 0 | 0.5", "Eight | 8 | 8"]],
    ["Rate, at least Loaves", ["None | 0 | 10 %", "Eight | 8 | 8"]],
    ["1 − Rate", ["Two | 2 | 0.9"]],
  ])("%s is refused", (sum, examples) => {
    expect(said(sum, examples)).toEqual([put]);
  });
  // What these give can be a percentage or a plain number, and 0 is the same in both.
  test.each([
    ["Loaves + 10 % × Loaves", "8.8", "13.2"],
    ["2 × 5 % + 3 %", "13 %", "13 %"],
    ["Loaves / 4 + 3 %", "203 %", "303 %"],
    ["the lower of Loaves / 20 and 50 %", "40 %", "50 %"],
    ["$2 / $4 + 3 %", "53 %", "53 %"],
    ["10 % − Loaves × 1 %, at least 0", "2 %", "0 %"],
    ["100 % − 3 %", "97 %", "97 %"],
  ])("%s is drawn", (sum, eight, twelve) => {
    expect(faults(block(["Loaves | 0–12", `**Total** | ${sum}`], [`Eight | 8 | ${eight}`, `All | 12 | ${twelve}`], "Example | Loaves | Total"))).toEqual([]);
  });
});

describe("whether a value is written with %", () => {
  const drawn = (rows: string[], head: string, examples: string[]) => {
    const r = read(block(rows, examples, `Example | ${head}`));
    return "faults" in r ? r.faults.map((f) => f.en) : r.rule.rows.map((x) => x.unit);
  };
  const total = (sum: string, eight: string, twelve: string) => drawn(["Loaves | 0–12", `**Total** | ${sum}`], "Loaves | Total", [`Eight | 8 | ${eight}`, `All | 12 | ${twelve}`]);
  test.each([
    ["Loaves / 4 + 10 %", "2.10", "3.10", ""],
    ["Loaves / 4 + 10 %", "210 %", "310 %", "%"],
    ["10 % + Loaves / 4", "2.10", "3.10", ""],
    ["Loaves × 50 % + 10 %", "4.10", "6.10", ""],
    ["Loaves × 50 % + 10 %", "410 %", "610 %", "%"],
    // One example with % is enough, wherever it stands.
    ["Loaves / 4 + 10 %", "2.1", "310 %", "%"],
    ["Loaves / 4 + 10 %", "210 %", "3.1", "%"],
    ["the lower of Loaves / 20 and 50 %", "0.40", "0.50", ""],
    ["10 % − Loaves × 1 %, at least 0", "0.02", "0", ""],
    ["2 × 5 % + 3 %", "0.13", "0.13", ""],
    ["10 % × 5 % × 100", "0.50", "0.50", ""],
    ["Loaves / 4", "2", "300 %", "%"],
    // A share of two percentages, as `$2 / $4`.
    ["10 % / 5 %", "2", "2", ""],
    ["10 % / 5 %", "200 %", "200 %", "%"],
    ["10 % / 5 % + 3 %", "203 %", "203 %", "%"],
    ["10 % / 5 % + 3 %", "2.03", "2.03", ""],
    ["the lower of Loaves / 2 and (10 % / 1 %)", "4", "6", [["10 %", "11 %"], ["1 %", "1.02 %"]].map(([n, other]) => `the row «Total» has the number ${n}, and no example shows that it is not ${other!.replace(" ", "\u00a0")}: write one where that changes the answer`)],
    ["the lower of Loaves and (10 % / 1 %)", "8", "10", ""],
    // Nothing here but percentages.
    ["100 % − 3 %", "0.97", "0.97", "%"],
    ["10 % + 0", "0.10", "0.10", "%"],
  ])("%s with %s and %s", (sum, eight, twelve, want) => {
    expect(total(sum, eight, twelve)).toEqual(typeof want === "string" ? ["", want] : want);
  });
  const put = "the row «Total» puts % and a number with no unit together: 7 % of a sum is written 7 % × the sum, and 1 is written 100 %";
  test.each(["(Loaves / 4 + 10 %) + Loaves", "the lower of Loaves and (10 % × 5 %)", "10 % / 5 % + Loaves + 3 %"])("%s is still refused", (sum) => {
    expect(total(sum, "10.1", "15.1")).toEqual([put]);
  });
  test("a row no example has stays as it was, and one that an example has follows it", () => {
    const rows = ["Loaves | 0–12", "Part | Loaves / 4 + 10 %", "**Total** | the lower of Part and 300 %"];
    expect(drawn(rows, "Loaves | Total", ["Eight | 8 | 2.10", "All | 12 | 3"])).toEqual(["", "%", ""]);
    expect(drawn(rows, "Loaves | Part | Total", ["Eight | 8 | 2.1 | 210 %", "All | 12 | 3.1 | 300 %"])).toEqual(["", "", "%"]);
  });

  test("a 0 with no unit fits beside anything, also as a row of its own", () => {
    const floor = (sum: string, more = "") => ["Loaves | 0–12", "Floor | 0", ...(more ? [more] : []), `**Total** | ${sum}`];
    expect(drawn(floor("Loaves × 1 % − 5 %, at least Floor"), "Loaves | Total", ["Two | 2 | 0 %", "All | 12 | 7 %"])).toEqual(["", "", "%"]);
    expect(drawn(floor("the higher of Floor and (7 % − Loaves × 1 %)"), "Loaves | Total", ["Two | 2 | 5 %", "All | 12 | 0 %"])).toEqual(["", "", "%"]);
    expect(drawn(floor("10 % − 4 %, at least Low", "Low | Floor − 1 %"), "Loaves | Low | Total", ["Two | 2 | -1 % | 6 %"])).toEqual(["", "", "%", "%"]);
    // It makes nothing a percentage, and nothing a plain number.
    expect(drawn(floor("Loaves + Floor + 10 %"), "Loaves | Total", ["Two | 2 | 2.1"])).toEqual([put]);
    // Multiplied, a row can have an example's own number, and is then no 0.
    expect(drawn(floor("Floor × Loaves + 10 %"), "Loaves | Total", ["Two | 2 | 0.1"])).toEqual([put]);
    for (const zero of ["Floor + 0", "0 + Floor"]) expect(drawn(floor(`(${zero}) × Loaves + 10 %`), "Loaves | Total", ["Two | 2 | 0.1"])).toEqual([put]);
    expect(drawn(floor("0 × Loaves + 10 %, at least Floor"), "Loaves | Total", ["Two | 2 | 10 %"])).not.toContain(put);
    expect(drawn(floor("Loaves + $2 × Loaves + Floor"), "Loaves | Total", ["Two | 2 | $6"])).toEqual(["", "", "$"]);
  });
  test("an example's own number for such a row is written with a % or without, as the 0 can be", () => {
    const own = (sum: string, floor: string, answer: string, rest = "") => drawn(["Loaves | 0–12", "Floor | 0", `**Total** | ${sum}, at least Floor`], "Loaves | Floor | Total", [`None | 2 | | 0${rest}`, `Own | 2 | ${floor} | ${answer}`, `All | 12 | | 7${rest}`]);
    const percent = "Loaves × 1 % − 5 %";
    expect(own(percent, "0.05", "5 %", " %")).toEqual(["", "", "%"]);
    expect(own("Loaves − 5", "0.05", "0.05")).toEqual(["", "", ""]);
    expect(own("Loaves − 5", "5", "5")).toEqual(["", "", ""]);
    // A hundred times too much is told by its answer.
    expect(own(percent, "5", "5 %", " %")).toEqual(["the example «Own» says «Total» is 5 %, and the rule gives 500\u00a0%"]);
    expect(own("Loaves − 5", "5 %", "0.05")).toEqual(["", "", ""]);
  });
});

describe("what is told of a small rule", () => {
  const NO_UNIT = "and the rule gives it with no unit";
  const PERCENT = "puts % and a number with no unit together";
  // [the rows, the head after «Example», the examples, how each reason begins or ends]: none is a rule that is drawn.
  test.each<[string, string[], string, string[], string[]]>([
    ["a sum ends with a comma", ["W | 0–20", "**T** | W × 2,"], "W | T", ["5 | 10"], ["the row «T» ends too early: «W × 2,»"]],
    ["a bracket too many after «at least»", ["W | 0–20", "**T** | W, at least 3)"], "W | T", ["5 | 5"], ["the row «T» has «)», which is no row above it"]],
    ["an x that a sign follows", ["W | 0–20", "**T** | W x × 5"], "W | T", ["5 | 25"], ["the row «T» has «x × 5», which is no row above it"]],
    ["a word that begins with x, and a number", ["W | 0–20", "**T** | W × Xbox 5"], "W | T", ["5 | 25"], ["the row «T» has «Xbox 5», which is no row above it, no number and no sign"]],
    ["a name with a mistake after another name", ["Weight | 0–20", "Day 1 | 2", "**T** | Day 1 × Weight Day 2"], "Weight | T", ["5 | 10"], ["the row «T» has «Day 2» with no sign before it"]],
    ["a name with a mistake at the end of a range", ["Day 1 | 2", "W | 0–Day 9", "**T** | W × Day 1"], "W | T", ["5 | 10"], ["the row «W» has «Day 9», which is no row above it", "has no row with a range"]],
    ["the last name written twice, after a unit x", ["W | 0–20", "Fee | 2", "X + Fee | 4", "**T** | W × 3x + Fee Fee"], "W | T", ["7 | 5"], ["the row «T» has «Fee» with no sign before it"]],
    ["an answer with a unit the rule does not have", ["Loaves | 0–12", "**Mix** | 2 × Loaves"], "Loaves | Mix", ["3 | 6 kg"], [NO_UNIT]],
    ["an amount for a percentage", ["Loaves | 0–12", "**Mix** | 2 % × 3 %"], "Loaves | Mix", ["3 | $6"], [NO_UNIT]],
    ["an amount for a number with no unit", ["Loaves | 0–12", "**Mix** | 2 × Loaves"], "Loaves | Mix", ["$3 | 6"], [NO_UNIT]],
    ["0 % is a percentage, and not only a 0", ["W | 0–20", "**T** | W − 5, at least 0 %"], "W | T", ["2 | 0", "9 | 4"], [PERCENT]],
    ["also as a row", ["W | 0–20", "Floor | 0 %", "**T** | W − 5, at least Floor"], "W | T", ["2 | 0", "9 | 4"], [PERCENT]],
    ["$0 is an amount", ["W | 0–20 kg", "**T** | W − 5 kg, at least $0"], "W | T", ["2 kg | 0 kg", "9 kg | 4 kg"], ["the row «T» puts kg and $ together"]],
    ["kg or $, till a sum with $ settles it", ["Loaves | 0–20 kg", "Rate | $3", "Cost | Rate × Loaves", "More | Cost + 1 kg", "**T** | the lower of Cost and $40"], "Loaves | T", ["5 kg | $15", "19 kg | $40"], ["the row «T» puts kg and $ together"]],
    ["the same through a row in between", ["Loaves | 0–20 kg", "Rate | $3", "Cost | Rate × Loaves", "More | Cost + Cost", "Yet | More + 1 kg", "**T** | the lower of Cost and $40"], "Loaves | T", ["5 kg | $15", "19 kg | $40"], ["the row «T» puts kg and $ together"]],
    ["a share made larger is still a percentage or not", ["L | 0–12", "Got | L / 4", "**T** | Got × 2 + 10 %"], "L | T", ["8 | 410 %", "4 | 210 %"], []],
    ["also two of them added", ["L | 0–12", "**T** | (L / 4 + L / 2) + 5 %"], "L | T", ["8 | 605 %", "12 | 905 %"], []],
    ["a divisor after «at least»", ["W | 0–10", "**T** | W, at least (12 / W)"], "W | T", ["9 | 9", "2 | 6"], ["the row «T» divides by zero when «W» is 0"]],
    ["an example's own number makes a divisor 0", ["W | 1–20", "K | 30", "**T** | 60 / (K − W)"], "W | K | T", ["10 | | 3", "2 | 5 | 20"], ["the row «T» divides by zero when «W» is 5"]],
  ])("%s", (_, rows, head, examples, want) => {
    const said = faults(block(rows, examples.map((e, i) => `E${i}x | ${e}`), `Example | ${head}`)).map((f) => f.en);
    expect(said.map((s, i) => (want[i] !== undefined && s.includes(want[i]) ? want[i] : s))).toEqual(want);
  });
});

describe("a rule that is not drawn", () => {
  const LONG = (n: number) => "ab ".repeat(100).slice(0, n - 1) + "x";
  // [what, the page, the English sentence, the Norwegian one, the row]
  const refused: [string, string, RegExp, RegExp, number?][] = [
    ["no table", "<TryRule>\n\nProse.\n\n</TryRule>\n", /needs two tables.* it has none$/, /trenger to tabeller.* har ingen$/],
    ["one table", `<TryRule>\n\n${table("Name | Rule", RULE)}\n\n</TryRule>\n`, /it has 1$/, /har 1$/],
    ["a rule cut in half by an empty line", block([...RULE.slice(0, 3), ...RULE.slice(3)]).replace("| By weight", "\n| By weight"), /a line outside its tables, \| By weight .* cut in half/, /en linje utenfor tabellene, \| By weight .* delt i to/],
    ["examples cut in half", block().replace("| A heavy", "\n| A heavy"), /outside its tables, \| A heavy box/, /utenfor tabellene, \| A heavy box/],
    ["the examples first", `<TryRule>\n\n${table("Example | Weight | Postage", EXAMPLES)}\n\n${table("Name | Rule", RULE)}\n\n</TryRule>\n`, /in the wrong order/, /feil rekkefølge/],
    ["text between", block().replace("| Example", "Then:\n\n| Example"), /text between its two tables/, /tekst mellom de to tabellene/],
    ["three columns in the rule", block().replace("| Name | Rule |", "| Name | Rule | Why |").replace("|---|---|\n", "|---|---|---|\n"), /3 columns in its first table/, /3 kolonner i den første tabellen/],
    ["two columns of examples", block(RULE, ["A | 5 kg"], "Example | Weight"), /in the wrong order|at least three columns/, /minst tre kolonner|feil rekkefølge/],
    ["a row with a cell too many", block(row(2, "Ceiling | $40 | x")), /row 3 of the first table has 3 cells, and its heading has 2/, /rad 3 i den første tabellen har 3 celler/, 2],
    ["a row with no name", block(row(2, " | $40")), /row 3 of the first table has no name/, /rad 3 i den første tabellen har ikke noe navn/, 2],
    ["a row with no rule", block(row(2, "Ceiling | ")), /«Ceiling» has no number and no sum/, /«Ceiling» har verken tall eller regnestykke/, 2],
    ["31 rows", block([...RULE, ...Array.from({ length: 26 }, (_, i) => `Row ${i}x | 1`)]), /31 rows in its rule, and at most 30/, /31 rader i regelen, og høyst 30/],
    ["101 numbers", block([...RULE.slice(0, 4), ...[33, 33, 33].map((n, i) => `Row ${i}x | ${Array(n).fill("0").join(" + ")}`), RULE[4]!]), /101 numbers in its rule, and at most 100/, /101 tall i regelen, og høyst 100/],
    ["13 examples", block(RULE, Array.from({ length: 13 }, (_, i) => `E${i}x | 5 kg | $15`)), /13 examples, and at most 12/, /13 eksempler, og høyst 12/],
    ["201 characters in a row", block(row(2, `${LONG(198)} | $40`)), /row 3 of the first table has 201 characters, and at most 200/, /rad 3 i den første tabellen har 201 tegn, og høyst 200/, 2],
    ["two rows with one name", block(row(2, "price per KG | $40")), /«price per KG» has the name of another row/, /«price per KG» har samme navn som en annen rad/, 2],
    ["a number for a name", block(row(2, "40 kg | $40")), /«40 kg» has a number for a name/, /«40 kg» har et tall som navn/, 2],
    ...(["40", "40 %", "$40", "40 kr"] as const).map((name): (typeof refused)[number] => [`the name ${name}`, block(row(2, `${name} | $40`)), /has a number for a name/, /har et tall som navn/, 2]),
    ["a forgotten sign before a name", block(row(3, "By weight | 3 Weight × 2")), /puts Weight and \$ together/, /legger sammen Weight og \$/, 4],
    ["an x for × in a cell that reads as one number", block(row(3, "By weight | 3xWeight")), /^the row «By weight» has the letter x before «Weight», where a sign belongs: write ×$/, /^raden «By weight» har bokstaven x foran «Weight»/, 3],
    ["an x for × in an answer that reads as one number", block(["Weight | 0–20 kg", "**Postage** | 3 xWeight"]), /^the row «Postage» has the letter x before «Weight»/, /^raden «Postage» har bokstaven x foran «Weight»/, 1],
    ["no row in bold", block(row(4, "Postage | the lower of By weight and Ceiling")), /no row in bold/, /ingen rad med fet skrift/],
    ["two rows in bold", block(row(2, "**Ceiling** | $40")), /«Postage» is in bold, and so is «Ceiling»/, /«Postage» står med fet skrift, og det gjør «Ceiling» også/, 4],
    ["the answer is a number", block(["Weight | 0–20 kg", "**Postage** | $40"]), /«Postage» is the answer, and it has to be a sum/, /«Postage» er svaret, og må være et regnestykke/, 1],
    ["no range", block(row(0, "Weight | 5 kg")), /no row with a range/, /ingen rad med et område/],
    ["two ranges", block(row(2, "Ceiling | $0–$40")), /«Ceiling» is a range, and so is «Weight»/, /«Ceiling» er et område, og det er «Weight» også/, 2],
    ["a range that goes down", block(row(0, "Weight | 20–0 kg")), /goes from 20 to 0 kg/, /går fra 20 til 0 kg/, 0],
    ["two units in a range", block(row(0, "Weight | 0 g–20 kg")), /two units in its range/, /to enheter i området/, 0],
    ["a sum that cannot be read", block(row(3, "By weight | Price per kg × Wieght")), /«By weight» has «Wieght», which is no row above it/, /«By weight» har «Wieght», som verken er/, 3],
    ["a name used before its row", block([RULE[0]!, RULE[3]!, RULE[1]!, RULE[2]!, RULE[4]!]), /«By weight» uses «Price per kg», which stands further down/, /«By weight» bruker «Price per kg», som står lenger ned/, 1],
    ["a row that uses itself", block(row(3, "By weight | By weight × Weight")), /«By weight» uses itself/, /«By weight» bruker seg selv/, 3],
    ["21 brackets", block(row(3, `By weight | ${"(".repeat(21)}Weight${")".repeat(21)}`)), /more than 20 brackets/, /mer enn 20 parenteser/, 3],
    ["a number that reads in two ways", block(row(2, "Ceiling | $1,500")), /^the row «Ceiling» has the number \$1,500, which can be read as 1500 or as 1 and a decimal part/, /^raden «Ceiling» har tallet \$1,500, som kan leses som 1500 eller som 1 med desimaler/, 2],
    ["a comma and a point for decimals", block([...row(2, "Ceiling | $40.5"), "Tax | 7,5 %"]), /^the row «Tax» has 7,5 % with a decimal comma, and the row «Ceiling» has \$40.5 with a decimal point: use one of them$/, /^raden «Tax» har 7,5 % med desimalkomma, og raden «Ceiling» har \$40.5 med desimalpunktum: bruk bare ett av dem$/, 5],
    ["commas that give no number", block(row(2, "Ceiling | $1,23,456")), /^the row «Ceiling» has the number \$1,23,456, whose commas/, /^raden «Ceiling» har tallet \$1,23,456, der komma/, 2],
    ["two units in one sum", block(row(2, "Ceiling | 40 kr")), /«Postage» puts \$ and kr together/, /«Postage» legger sammen \$ og kr/, 4],
    ["a per cent added to money", block(row(4, "**Postage** | (the lower of By weight and Ceiling) + 7 %")), /«Postage» puts % and \$ together/, /«Postage» legger sammen % og \$/, 4],
    ["a column that is no row", block(RULE, EXAMPLES, "Example | Weight | Cost"), /a column «Cost» in its examples, which is no row/, /en kolonne «Cost» i eksemplene/],
    ["two columns for one row", block(RULE, ["A | 5 kg | 5 kg | $15"], "Example | Weight | Weight | Postage"), /two columns for «Weight»/, /to kolonner for «Weight»/],
    ["no column for the answer", block(RULE, ["A | 5 kg | $15"], "Example | Weight | By weight"), /no column «Postage» in its examples/, /ingen kolonne «Postage» i eksemplene/],
    ["two examples with one name", block(RULE, [EXAMPLES[0]!, "a small box | 18 kg | $40"]), /«a small box» has the name of another example/, /«a small box» har samme navn som et annet eksempel/, 1],
    ["an example with no answer", block(RULE, [EXAMPLES[0]!, "A heavy box | 18 kg | "]), /«A heavy box» has no value for «Postage»/, /«A heavy box» har ingen verdi for «Postage»/, 1],
    ["an example with a word for a number", block(RULE, [EXAMPLES[0]!, "A heavy box | heavy | $40"]), /«A heavy box» has «heavy» for «Weight», which is no number/, /«A heavy box» har «heavy» for «Weight», og det er ikke et tall/, 1],
    ["an example in another unit", block(RULE, [EXAMPLES[0]!, "A heavy box | 18 g | $40"]), /«A heavy box» has «18 g» for «Weight», and the rule gives it in kg/, /«A heavy box» har «18 g» for «Weight», og regelen gir det i kg/, 1],
    ["an example with no unit", block(RULE, [EXAMPLES[0]!, "A heavy box | 18 kg | 40"]), /has «40» for «Postage», and the rule gives it in \$/, /har «40» for «Postage», og regelen gir det i \$/, 1],
    ["an example outside the range", block(RULE, [...EXAMPLES, "A piano | 200 kg | $40"]), /«A piano» has 200 kg for «Weight», outside the range 0–20 kg/, /«A piano» har 200 kg for «Weight», utenfor området 0–20 kg/, 2],
    ["an example the rule does not give", block(RULE, ["A small box | 5 kg | $16", EXAMPLES[1]!]), /«A small box» says «Postage» is \$16, and the rule gives \$15/, /«A small box» sier at «Postage» er \$16, og regelen gir \$15/, 0],
    ["another row's value the rule does not give", block(RULE, ["A small box | 5 kg | $15 | $16", "A heavy box | 18 kg | $40 | "], "Example | Weight | Postage | By weight"), /says «By weight» is \$16, and the rule gives \$15/, /sier at «By weight» er \$16/, 0],
    ["a number no example tries", block(RULE, [EXAMPLES[0]!]), /«Ceiling» has the number \$40, and no example shows that it is not \$41: write one where that changes the answer$/, /«Ceiling» har tallet \$40, og ingen av eksemplene viser at det ikke er \$41: skriv et der det endrer svaret$/, 2],
    ["a number each example has its own of", block(RULE, ["A | 5 kg | $4 | $20", "B | 18 kg | $4 | $40"], "Example | Weight | Price per kg | Postage"), /«Price per kg» has the number \$3, and no example shows that it is not \$4:/, /ingen av eksemplene viser at det ikke er \$4:/, 1],
    ["a number inside a sum that no example tries", block([...RULE.slice(0, 4), "**Postage** | the lower of By weight and Ceiling, at least $2"]), /«Postage» has the number \$2, and no example shows that it is not \$3:/, /«Postage» har tallet \$2/, 4],
    ["a zero that no example tries", block([...RULE.slice(0, 4), "**Postage** | the lower of By weight and Ceiling, at least 0"]), /«Postage» has the number 0, and no example shows that it is not 1:/, /«Postage» har tallet 0/, 4],
    ["a division by zero at a stop", block(["Weight | 0–20 kg", "**Each** | $40 / Weight"], ["A | 4 kg | $10"], "Example | Weight | Each"), /«Each» divides by zero when «Weight» is 0\u00a0kg/, /«Each» deler på null når «Weight» er 0\u00a0kg/, 1],
    ["a division by zero between two stops", block(["Weight | 0–20 kg", "**Each** | $40 / (Weight − 5 kg / 2)"], ["A | 5 kg | $16"], "Example | Weight | Each"), /«Each» divides by zero when «Weight» is between 2\u00a0kg and 3\u00a0kg/, /«Each» deler på null når «Weight» er mellom 2\u00a0kg og 3\u00a0kg/, 1],
    ["a number too large", block(["Weight | 0–20000 kg", "Many | 1000", "**Each** | Many × Weight × Many × Weight"], ["A | 1 kg | 1000000 kg"], "Example | Weight | Each"), /«Each» gives a number too large to draw/, /«Each» gir et tall som er for stort/, 2],
  ];
  test.each(refused.map(([name, md, en, no, at]) => ({ name, md, en, no, at })))("$name", ({ md, en, no, at }) => {
    const found = faults(md);
    expect(found.map((f) => f.en).join("\n")).toMatch(en);
    expect(found.map((f) => f.no).join("\n")).toMatch(no);
    expect(found.find((f) => en.test(f.en))!.row).toBe(at);
  });

  // These are about no one row: a table's shape or its heading, or a row that is not there.
  const NO_ROW = ["no table", "one table", "a rule cut in half by an empty line", "examples cut in half", "the examples first", "text between", "three columns in the rule", "two columns of examples", "31 rows", "101 numbers", "13 examples", "no row in bold", "no range", "a column that is no row", "two columns for one row", "no column for the answer"];
  test("every other fault has its row, and its sentence names it", () => {
    expect(refused.filter(([, , , , at]) => at === undefined).map(([name]) => name)).toEqual(NO_ROW);
    for (const [name, md, en, , at] of refused) {
      if (at === undefined) continue;
      const f = faults(md).find((x) => en.test(x.en))!;
      const cell = readerCellText(f.table!.rows[at]![0]!);
      expect({ name, says: f.en.includes(`«${cell.trim()}»`) || f.en.startsWith(`row ${at + 1} of the `) }).toEqual({ name, says: true });
    }
  });

  test("a number that is written wrong is told where it stands: in the range, in a sum, in an example", () => {
    const said = (md: string) => faults(md).map((f) => [f.row, f.table!.headers[0], f.en]);
    const two = (n: string) => expect.stringContaining(`has the number ${n}, which can be read as`);
    expect(said(block(row(0, "Weight | 0–1,500 kg")))).toEqual([[0, "Name", two("1,500 kg")]]);
    expect(said(block(row(3, "By weight | Price per kg × Weight / 1.125")))).toEqual([[3, "Name", two("1.125")]]);
    expect(said(block(RULE, [EXAMPLES[0]!, "A heavy box | 18 kg | $1,500"]))).toEqual([[1, "Example", expect.stringMatching(/^the example «A heavy box» has the number \$1,500/)]]);
    expect(said(block(row(2, "Ceiling | $40.5"), [EXAMPLES[0]!, "A heavy box | 17,5 kg | $40.5"]))).toEqual([[1, "Example", "the example «A heavy box» has 17,5 kg with a decimal comma, and the row «Ceiling» has $40.5 with a decimal point: use one of them"]]);
    // Both in one row; and a comma between thousands is no decimal comma, but it leaves only the point for decimals.
    expect(said(block(row(3, "By weight | 2.5 × Weight + $7,5")))).toEqual([[3, "Name", "the row «By weight» has $7,5 with a decimal comma, and it has 2.5 with a decimal point: use one of them"]]);
    expect(faults(block(row(3, "By weight | 2.5 × Weight + $7,5")))[0]!.no).toBe("raden «By weight» har $7,5 med desimalkomma, og har 2.5 med desimalpunktum: bruk bare ett av dem");
    expect(said(block([...row(2, "Ceiling | $1,234,567"), "Tax | 7,5 %"]))).toEqual([[5, "Name", "the row «Tax» has 7,5 % with a decimal comma, and the row «Ceiling» has $1,234,567 with commas between the thousands: use the comma for one of them"]]);
    expect(said(block([...row(2, "Ceiling | $1.234.567"), "Tax | 7.5 %"]))).toEqual([[5, "Name", "the row «Tax» has 7.5 % with a decimal point, and the row «Ceiling» has $1.234.567 with points between the thousands: use the point for one of them"]]);
  });

  test("a number that reads in two ways: every way out the reason gives is read as it says", () => {
    const rule = (n: string) => block(["Loaves | 0–12", `Rate | ${n}`, "**Total** | Rate × Loaves"], ["None | 0 | 0"], "Example | Loaves | Total");
    for (const [n, whole, spaced, decimal, values] of [
      ["7,125 %", "7125 %", "7 125 %", "7,1250 %", [71.25, 0.07125]],
      ["1.125", "1125", "1 125", "1.1250", [1125, 1.125]],
      ["$1,500", "$1500", "$1 500", "$1,50", [1500, 1.5]],
      ["−2.000 kr", "−2000 kr", "−2 000 kr", "−2.00 kr", [-2000, -2]],
    ] as const) {
      const f = faults(rule(n))[0]!;
      expect(f.en).toEndWith(`: write ${whole} or ${spaced} for thousands, or ${decimal} for the decimal number`);
      expect(f.no).toEndWith(`: skriv ${whole} eller ${spaced} for tusen, eller ${decimal} for desimaltallet`);
      const values_ = [whole, spaced, decimal].map((cell) => {
        const { number } = scanNumber(cell, 0)!;
        const sign = decimalSign([number]);
        if ("fault" in sign) return sign.fault.kind;
        settleNumber(number, sign.sign);
        return toNumber(number.value);
      });
      expect(values_).toEqual([values[0], values[0], values[1]]);
    }
  });

  test("each way out of a number that reads in two ways gives a block that is drawn", () => {
    // § is the number: in the first block it is right with decimals, in the second as thousands.
    const loaves = (sum: string, ...answers: [at: number, total: string][]) => block(["Loaves | 0–12", `**Total** | ${sum}`], answers.map(([at, total]) => `At ${at} | ${at} | ${total}`), "Example | Loaves | Total");
    for (const [n, decimal, thousands] of [
      ["$1.500", loaves("§ × Loaves", [4, "$6"], [2, "$3"]), loaves("§ × Loaves", [4, "$6000"], [2, "$3000"])],
      ["1.125", loaves("§ × Loaves + 1", [8, "10"], [0, "1"]), loaves("§ × Loaves + 1", [8, "9001"], [0, "1"])],
      // Rounded, exact, money, with a unit.
      ["1.667", loaves("Loaves / 3", [5, "§"], [3, "1"]), loaves("Loaves × 333 + 2", [5, "§"], [3, "1001"])],
      ["1.250", loaves("Loaves / 4", [5, "§"], [4, "1"]), loaves("Loaves × 250", [5, "§"], [4, "1000"])],
      ["$1.667", loaves("$1 × Loaves / 3", [5, "§"], [3, "$1"]), loaves("$333 × Loaves + $2", [5, "§"], [3, "$1001"])],
      ["1.286 l", loaves("9 l / (Loaves + 2)", [5, "§"], [1, "3 l"]), loaves("257 l × Loaves + 1 l", [5, "§"], [1, "258 l"])],
      // 1562 / 1250, so its last 0 says something, and nothing else shows the 2.
      ["1.250", loaves("(Loaves × 312 + 2) / 1250", [5, "§"], [4, "1"]), loaves("Loaves × 250", [5, "§"], [4, "1000"])],
    ] as const) {
      for (const [language, sign] of [["en", "."], ["no", ","]] as const) {
        const told = (md: string) => {
          const r = read(md, language);
          return "faults" in r ? r.faults.map((f) => f[language]) : [];
        };
        const written = n.replace(".", sign);
        for (const [md, ways] of [[decimal, [3]], [thousands, [1, 2]]] as const) {
          const [reason = ""] = told(md.replace("§", written));
          const out = (language === "en" ? /: write (.+) or (.+) for thousands, or (.+) for the decimal number$/ : /: skriv (.+) eller (.+) for tusen, eller (.+) for desimaltallet$/).exec(reason);
          for (const way of ways) expect([written, out?.[way], told(md.replace("§", out?.[way] ?? "no way out"))]).toEqual([written, out?.[way], []]);
        }
      }
    }
  });

  test("the bounds are drawn at their edge", () => {
    const rows = [...RULE.slice(0, 4), ...Array.from({ length: 25 }, (_, i) => `Step ${i} up | ${i === 0 ? "By weight" : `Step ${i - 1} up`} + $0`), "**Postage** | the lower of Step 24 up and Ceiling"];
    expect(rows).toHaveLength(30);
    expect(faults(block(rows, Array.from({ length: 12 }, (_, i) => `Box ${i} of 12 | ${i + 8} kg | $${Math.min(40, 3 * (i + 8))}`)))).toEqual([]);
    const name = LONG(197);
    expect(faults(block([...RULE.slice(0, 2), `${name} | $40`, RULE[3]!, "**Postage** | By weight + 0"])).map((f) => f.en).join()).not.toContain("characters");
  });

  test("a part that takes over again and again is no picture", () => {
    const found = faults(block(["Days | 0–100 days", "Weeks | Days / 7, rounded down", "**Pages** | the lower of Weeks × 7 and (Days − 3)"], ["Ten | 10 days | | 7 days", "Two weeks | 14 days | 2 days | 11 days"], "Example | Days | Weeks | Pages"));
    expect(found.map((f) => [f.row, f.en])).toEqual([[2, "the row «Pages» changes more than 12 times which part decides, and that is no picture"]]);
    expect(found[0]!.no).toStartWith("raden «Pages» skifter mer enn 12 ganger");
  });

  test("a page's worst rule within the bounds is worked out in a moment", () => {
    const long = (a: string) => Array.from({ length: 12 }, () => a).join(" + ");
    const rows = ["W | 0–200 000 kg", "P | $3", ...Array.from({ length: 27 }, (_, i) => `R${i}x | (${long(i ? `R${i - 1}x` : "P × W")}) / 12`), "**A** | R26x"];
    const from = performance.now();
    const w = worked(block(rows, Array.from({ length: 12 }, (_, i) => `E${i}x | ${i + 1} 000 kg | $${i + 1} | $${(i + 1) ** 2} 000`), "Example | W | P | A").replaceAll(/\$(\d)(\d\d) 000/g, "$$$1$2 000").replace("| E2x | 3 000 kg | $3 |", "| E2x | 3 000 kg | |"));
    expect(w.stops).toHaveLength(401);
    expect(w.sets).toHaveLength(12);
    expect(performance.now() - from).toBeLessThan(4000);
  });
});
