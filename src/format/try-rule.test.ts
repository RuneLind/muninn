/**
 * `<TryRule>` as read: numbers and units, the sums in both languages, every
 * reason a rule is not drawn, the bounds, and the stops on the slider.
 */

import { describe, expect, test } from "bun:test";
import { readerCellBold, readerCellText } from "../web/web-format.ts";
import { componentBlocks, parseBlocks } from "./markdown-ast.ts";
import { decimalSign, scanNumber, settleNumber, type WrittenNumber } from "./try-rule-number.ts";
import { workOutRule, type WorkedRule } from "./try-rule-stops.ts";
import { numbersIn, parseSum, sumValue, SumFault } from "./try-rule-sum.ts";

// Invented rules only: a parcel service, a library and a bakery.

const table = (head: string, rows: string[]) => [`| ${head} |`, `|${"---|".repeat(head.split("|").length)}`, ...rows.map((r) => `| ${r} |`)].join("\n");
const RULE = ["Weight | 0–20 kg", "Price per kg | $3", "Ceiling | $40", "By weight | Price per kg × Weight", "**Postage** | the lower of By weight and Ceiling"];
const EXAMPLES = ["A small box | 5 kg | $15", "A heavy box | 18 kg | $40"];
const block = (rule = RULE, examples = EXAMPLES, head = "Example | Weight | Postage") => `<TryRule title="What does the parcel cost?">\n\n${table("Name | Rule", rule)}\n\n${table(head, examples)}\n\n</TryRule>\n`;
const read = (md: string, language: "en" | "no" = "en") => workOutRule(componentBlocks(parseBlocks(md), "TryRule")[0]!.children, readerCellText, readerCellBold, language);
const faults = (md: string) => {
  const r = read(md);
  return "faults" in r ? r.faults : [];
};
const worked = (md: string, language: "en" | "no" = "en"): WorkedRule => {
  const r = read(md, language);
  if ("faults" in r) throw new Error(JSON.stringify(r.faults.map((f) => f.en)));
  return r;
};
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
    return numbers[0]!.value;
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
    const all: WrittenNumber[] = [];
    JSON.stringify(s, (k, v) => (k === "number" && v && typeof v === "object" ? (all.push(v as WrittenNumber), v) : v));
    settle(all);
    return sumValue(s, VALUES);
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
    expect(sumValue(s, HARD_VALUES)).toBe(want);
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
    ["the lower of Price and the higher of $2 and Ceiling+$1", "the higher of $2 and (Ceiling+$1)", "(the higher of $2 and Ceiling)+$1", "higher of"],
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
      return [[0.2, 40], [36, 40], [100, 40], [36, 0.5]].map(([price, ceiling]) => sumValue(s, [12, price!, ceiling!, 0]));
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
    expect(sumValue(s, [12, 36, 40, 0])).toBe(want);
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
      return sumValue(s, [12, 36, 40, 0]);
    };
    expect([value("−5 + Price"), value("Price + (−5)"), value("Price × (-2)"), value("the higher of -5 and Weight"), value("Price - -off", ["Weight", "Price", "-off", "Postage"])]).toEqual([31, 31, -72, 12, -4]);
  });
  test("20 brackets inside each other are read", () => {
    expect(sum(`${"(".repeat(20)}2${")".repeat(20)}`)).toBe(2);
  });
  test("a long row costs its length: twice as long is not four times as slow", () => {
    const names = Array.from({ length: 30 }, (_, i) => `Row number ${i}`);
    for (const [bit, tail] of [["1 + ", "1"], ["1 000 ", "x"], ["Row number 1", "?"], ["    ", "1"], ["1,", "1"], ["-", "1"], ["(", ""], ["aaaaaaaaaaa ", ""]] as const) {
      const cost = (n: number) => {
        const text = bit.repeat(n) + tail;
        const from = performance.now();
        for (let k = 0; k < 20; k++) {
          try {
            parseSum(text, names, 29);
          } catch (e) {
            if (!(e instanceof SumFault)) throw e;
          }
        }
        return performance.now() - from;
      };
      cost(500);
      expect({ bit, ms: cost(2000) < 400 }).toEqual({ bit, ms: true });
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
      const values = [at(i)];
      for (const s of sums) values.push(sumValue(s, values));
      return `E${i}x | ${values.map((v) => Number(v.toFixed(4))).join(" | ")}`;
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
    expect(spare("0.002 l")).toEqual(["the row «Mix» has the number 0.002 l, and no example shows it: write one where «Bread» is 6, and give «Mix» 3 decimals"]);
  });

  const tried = (rule: string[], examples: string[]) => faults(block(rule, examples, "Example | Days | Fee")).map((f) => [f.row, f.en, f.no]);
  test("a small amount and a rounded sum are tried by an example that uses their number", () => {
    expect(tried(["Days | 0–70", "Rate | $0.10", "**Fee** | Rate × Days"], ["Two | 2 | $0.20"])).toEqual([]);
    expect(tried(["Days | 0–70", "**Fee** | Days / 7, rounded down"], ["Ten | 10 | 1", "More | 25 | 3", "Most | 60 | 8"])).toEqual([]);
    expect(tried(["Days | 0–70", "Weeks | Days / 7, rounded down", "**Fee** | the lower of Weeks and 3"], ["Some | 23 | 3", "Most | 60 | 3"])).toEqual([]);
  });
  test("when no example can tell a number from its neighbour the reason says so, and what helps does", () => {
    const small = (examples: string[]) => tried(["Days | 0–70", "**Fee** | $0.105 × Days"], examples);
    expect(small(["Two | 2 | $0.21"])).toEqual([
      [1, "the row «Fee» has the number $0.105, and no example shows it: write one where «Days» is 37", "raden «Fee» har tallet $0.105, og ingen av eksemplene viser det: skriv et der «Days» er 37"],
    ]);
    expect(small(["Two | 2 | $0.21", "Four | 40 | $4.20"])).toEqual([]);
    expect(small(["Two | 2 | $0.210"])).toEqual([]);
    const rounded = (examples: string[]) => tried(["Days | 0–500", "**Fee** | 7.5 % × Days, rounded down"], examples);
    expect(rounded(["Low | 100 | 7", "High | 150 | 11"])).toEqual([
      [1, "the row «Fee» has the number 7.5 %, and no example shows it: write one where «Days» is 402", "raden «Fee» har tallet 7.5 %, og ingen av eksemplene viser det: skriv et der «Days» er 402"],
    ]);
    expect(rounded(["Low | 100 | 7", "High | 150 | 11", "Near | 160 | 12"])).toEqual([]);
    expect(rounded(["Low | 100 | 7", "High | 150 | 11", "Asked | 402 | 30"])).toEqual([]);
  });
  test("a number that makes no difference anybody can see does not keep the rule from being drawn", () => {
    const ten = (examples: string[]) => tried(["Days | 0–60", "**Fee** | (the lower of Days and 25) / 10, rounded down"], examples);
    expect(ten(["Ten | 10 | 1", "Twenty | 20 | 2", "Close | 24 | 2", "At | 25 | 2", "More | 30 | 2", "Most | 50 | 2"])).toEqual([]);
    expect(tried(["Days | 0–60", "**Fee** | Days, at least 2.5, rounded down"], ["None | 0 | 2", "Two | 2 | 2", "Three | 3 | 3", "Ten | 10 | 10"])).toEqual([]);
    expect(tried(["Days | 0–60", "**Fee** | Days, at least 2.5, rounded down"], ["Three | 3 | 3", "Ten | 10 | 10"])).toEqual([[1, expect.stringMatching(/2\.5, and no example tries it: write one where «Days» is 1$/), expect.any(String)]]);
    // 11 / 4 is above the floor, though it rounds down to less.
    expect(tried(["Days | 0–60", "**Fee** | Days / 4, at least 2.5, rounded down"], ["Over | 11 | 2", "Most | 20 | 5"])).toEqual([[1, expect.stringMatching(/2\.5, and no example tries it: write one where «Days» is 5$/), expect.any(String)]]);
    // Nor does an example with a number of its own prove the rule's.
    const own = (last: string) => faults(block(["Days | 0–60", "Most | 25", "**Fee** | (the lower of Days and Most) / 10, rounded down"], ["Own | 50 | 40 | 4", "Ten | 10 | | 1", ...(last ? [last] : [])], "Example | Days | Most | Fee")).map((f) => f.en);
    expect(own("")).toEqual(["the row «Most» has the number 25, and no example tries it: write one where «Days» is 43, with nothing under «Most»"]);
    expect(own("New | 43 | | 2")).toEqual([]);
    // No example is worked out with 25: one that is lies in reach.
    expect(ten(["Ten | 10 | 1", "Twenty | 20 | 2"])).toEqual([[1, "the row «Fee» has the number 25, and no example tries it: write one where «Days» is 43", "raden «Fee» har tallet 25, og ingen av eksemplene prøver det: skriv et der «Days» er 43"]]);
    expect(ten(["Ten | 10 | 1", "More | 43 | 2"])).toEqual([]);
  });
  test("a small amount shows in a large answer, as in a small one", () => {
    const loan = (rows: string[]) => faults(block(["Loan | 0–90000000 kr", "**Cost** | Loan × 5 % + 0,10 kr"], rows, "Example | Loan | Cost")).map((f) => f.en);
    expect(loan(["A | 6000000 kr | 300000,10 kr", "B | 8000000 kr | 400000,10 kr"])).toEqual([]);
    expect(loan(["A | 60000000 kr | 3000000,10 kr", "B | 80000000 kr | 4000000,10 kr"])).toEqual([]);
  });
  test("a number that nothing on the slider reaches is said to change no answer there", () => {
    const most = (range: string, examples = ["Ten | 10 days | 20 days"]) => tried([`Days | ${range} days`, "**Fee** | the lower of Days × 2 and 1000 days"], examples);
    expect(most("0–60")).toEqual([[1, "the row «Fee» has the number 1000 days, which changes no answer on the slider, from 0\u00a0days to 60\u00a0days: the range is too short, or the number is not needed", "raden «Fee» har tallet 1000 days, som ikke endrer noe svar på skyveren, fra 0\u00a0days til 60\u00a0days: området er for kort, eller tallet trengs ikke"]]);
    // Both ways out: a longer range gives a place, and without the number there is nothing to tell.
    expect(most("0–1200")).toEqual([[1, expect.stringMatching(/has the number 1000 days, and no example shows it: write one where «Days» is 8\d\d\u00a0days$/), expect.any(String)]]);
    expect(tried(["Days | 0–60 days", "**Fee** | Days × 2"], ["Ten | 10 days | 20 days"])).toEqual([]);
    // A row the answer does not use.
    expect(tried(["Days | 0–60", "Tax | 7", "**Fee** | Days × 2"], ["Ten | 10 | 20"])).toEqual([[1, expect.stringContaining("«Tax» has the number 7, which changes no answer on the slider, from 0 to 60:"), expect.any(String)]]);
  });
  test("a number that only another row shows needs that row in the examples", () => {
    const low = (head: string, examples: string[]) => faults(block(["Days | 0–70", "Low | the lower of Days and 5", "**Fee** | Low / 4, rounded down"], examples, head)).map((f) => [f.en, f.no]);
    expect(low("Example | Days | Fee", ["Many | 20 | 1", "Few | 3 | 0"])).toEqual([[
      "the row «Low» has the number 5, and only the row «Low» shows it: give the examples a column for «Low», and write one where «Days» is 38, with a value for «Low»",
      "raden «Low» har tallet 5, og bare raden «Low» viser det: gi eksemplene en kolonne for «Low», og skriv et der «Days» er 38, med en verdi for «Low»",
    ]]);
    expect(low("Example | Days | Low | Fee", ["Many | 20 | | 1", "Few | 3 | | 0"])).toEqual([["the row «Low» has the number 5, and only the row «Low» shows it: write one where «Days» is 38, with a value for «Low»", expect.stringContaining("viser det: skriv et der «Days» er 38, med en verdi for «Low»")]]);
    expect(low("Example | Days | Low | Fee", ["Many | 20 | | 1", "Few | 3 | | 0", "New | 38 | 5 | 1"])).toEqual([]);
    // A row that has its column already goes first.
    expect(faults(block(["Days | 0–70", "Low | the lower of Days and 5", "Mid | Low + Days", "**Fee** | (Mid − Days) / 4, rounded down"], ["Many | 20 | | 1", "Few | 3 | 6 | 0"], "Example | Days | Mid | Fee")).map((f) => f.en)).toEqual([expect.stringMatching(/«Low» has the number 5, and only the row «Mid» shows it: write one where «Days» is \d+, with a value for «Mid»$/)]);
    // A row that the answer does not use: with a column an example can be worked out with it, else it is not needed.
    const aside = (head: string, ten: string) => faults(block(["Days | 0–60", "Low | (the lower of Days and 25) / 10, rounded down", "**Fee** | Days × 2"], [ten], head)).map((f) => f.en).filter((en) => en.includes("number 25"));
    expect(aside("Example | Days | Low | Fee", "Ten | 10 | 1 | 20")).toEqual(["the row «Low» has the number 25, and no example tries it: write one where «Days» is 43, with a value for «Low»"]);
    expect(aside("Example | Days | Fee", "Ten | 10 | 20")).toEqual([expect.stringContaining("which changes no answer on the slider")]);
  });
  test("a number that shows with an example's own numbers alone, or with none of them", () => {
    const own = (examples: string[]) => faults(block(["Days | 0–20", "Rate | $1", "**Fee** | the lower of Rate × Days and $40"], examples, "Example | Days | Rate | Fee")).map((f) => [f.en, f.no]);
    expect(own(["Now | 5 | | $5", "Last year | 5 | $4 | $20"])).toEqual([["the row «Fee» has the number $40, and no example shows it: write one where «Days» is 15, with «Rate» $4 as in «Last year»", "raden «Fee» har tallet $40, og ingen av eksemplene viser det: skriv et der «Days» er 15, med «Rate» $4 som i «Last year»"]]);
    expect(own(["Now | 5 | | $5", "Last year | 5 | $4 | $20", "New | 15 | $4 | $40"])).toEqual([]);
    expect(own(["Before | 5 | $4 | $20", "Last year | 15 | $4 | $40"])).toEqual([["the row «Rate» has the number $1, and no example shows it: write one where «Days» is 11, with nothing under «Rate»", "raden «Rate» har tallet $1, og ingen av eksemplene viser det: skriv et der «Days» er 11, uten noe under «Rate»"]]);
  });

  test("a number inside a sum, where every example has its own rate, needs one that has none", () => {
    const fee = (examples: string[]) => faults(block(["Days | 0–20", "Rate | $4", "**Fee** | the lower of Rate × Days and $40"], examples, "Example | Days | Rate | Fee")).map((f) => f.en);
    expect(fee(["A | 5 | $1 | $5"])).toEqual([
      "the row «Rate» has the number $4, and no example shows it: write one where «Days» is 6, with nothing under «Rate»",
      "the row «Fee» has the number $40, and no example shows it: write one where «Days» is 15, with nothing under «Rate»",
    ]);
    expect(fee(["A | 5 | $1 | $5", "B | 5 | | $20", "C | 15 | | $40"])).toEqual([]);
  });
  test("the place is written as the slider's row is", () => {
    const share = (examples: string[]) => faults(block(["Share | 0–100 %", "**Fee** | the lower of $2 × Share and $1"], examples, "Example | Share | Fee")).map((f) => f.en);
    expect(share(["Few | 20 % | $0.40"])).toEqual(["the row «Fee» has the number $1, and no example shows it: write one where «Share» is 75\u00a0%"]);
    expect(share(["Few | 20 % | $0.40", "Many | 75 % | $1"])).toEqual([]);
    // Few whole numbers give small steps, and the place is a whole number still; with none in reach it has two decimals at most.
    const steps = (range: string, most: string) => tried([`Days | ${range}`, `**Fee** | the lower of Days × 2 and ${most}`], ["One | 1 | 2"]);
    expect(steps("0–5", "5")).toEqual([[1, expect.stringMatching(/write one where «Days» is 4$/), expect.any(String)]]);
    expect(steps("0–2", "2.5")).toEqual([[1, expect.stringMatching(/write one where «Days» is 2$/), expect.any(String)]]);
    expect(steps("0.875–1.627", "9")).toEqual([[1, expect.stringContaining("on the slider, from 0.875 to 1.627:"), expect.any(String)]]);
    // Days 0 would divide by zero.
    expect(tried(["Days | 0–20", "**Fee** | the lower of $40 / Days and $50"], ["Four | 4 | $10"])).toEqual([[1, expect.stringContaining("$50, which changes no answer on the slider"), expect.any(String)]]);
    // Seen however the author rounds: 2 % of 0.0149 is less than half of a third decimal.
    expect(tried(["Days | 0–60", "**Fee** | Days / 7 + 0.0149"], ["One | 1 | 0.16"])).toEqual([[1, expect.stringMatching(/, and give «Fee» 4 decimals$/), expect.any(String)]]);
    expect(steps("0.875–1.627", "2.5")).toEqual([[1, expect.stringMatching(/write one where «Days» is 1\.43$/), expect.any(String)]]);
  });
  test("a rule with very many numbers that no example shows is told in a moment", () => {
    const long = Array.from({ length: 78 }, (_, i) => i % 10).join("+");
    const from = performance.now();
    expect(tried(["Days | 0–9000", ...Array.from({ length: 10 }, (_, i) => `R${i}x | ${i ? `R${i - 1}x + ` : ""}${long}`), "**Fee** | (R9x / 1000000000 + Days / 1000000000), rounded down"], ["A | 5 | 0"]).length).toBeGreaterThan(700);
    expect(performance.now() - from).toBeLessThan(4000);
  });
  test("what the reason says works, for many rules: with the example it asks for, the reason is gone", () => {
    let seed = 0;
    const upTo = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const REASON = /^the row «(.+?)» has the number (.+?)(?:, which changes no answer on the slider, .+|, and (?:no example (shows|tries) it|only the row «.+?» shows it): (?:give the examples a column for «.+?», and )?write one where «Days» is (.+?)(?:, with «Rate» .+? as in «(.+?)»)?(?:, with nothing under «.+?»)?(?:, with a value for «(.+?)»)?(?:, and give «.+?» (\d) decimals)?)$/;
    // The last three give a kind of reason that chance seldom gives.
    const rules = [...Array(80).keys(), 126, 202, 204];
    const wrong: string[] = [];
    const seen = { drawn: 0, shows: 0, tries: 0, nothing: 0, row: 0, own: 0, decimals: 0 };
    for (const k of rules) {
      seed = 11 + k * 7919;
      const long = [12, 40, 60, 500, 9000][upTo(5)]!;
      const few = () => `${upTo([long, 30, 9][upTo(3)]!) + 1}`;
      const small = () => [`${(upTo(400) + 1) / 100}`, `0.00${upTo(9) + 1}`, few()][upTo(3)]!;
      const line = () => [`Days × ${small()}`, "Rate × Days", "Rate × Days", `Days / ${few()}`, `Days × ${small()} + ${small()}`, few(), "Days"][upTo(7)]!;
      const choice = () => `the ${["lower", "higher"][upTo(2)]} of ${line()} and ${few()}`;
      const end = () => ["", "", `, at least ${few()}`, ", rounded down"][upTo(4)]!;
      const names = ["Days", "Rate", "Low", "Fee"];
      const texts = [small(), (upTo(2) ? choice() : line()) + end(), [`Low / ${few()}`, `the lower of Low and ${few()}`, `(the lower of Low and ${few()}) / ${few()}`, `Low + ${small()}`][upTo(4)]! + end()];
      const sums = texts.map((t, i) => parseSum(t, names, i + 1));
      // A reason says which number by its text.
      if (sums.some((s) => new Set(numbersIn(s).map((n) => n.text)).size < numbersIn(s).length)) continue;
      for (const n of sums.flatMap(numbersIn)) settleNumber(n, ".");
      const values = (at: number, rate: number | null) => {
        const v = [at];
        sums.forEach((s, i) => v.push(i === 0 && rate !== null ? rate : sumValue(s, v)));
        return v;
      };
      // `1.250` reads in two ways, and `1.2500` does not.
      const written = (v: number, decimals: number) => v.toFixed(decimals).replace(/^[1-9]\d{0,2}\.\d{3}$/, "$&0");
      type Example = { name: string; at: string; rate: string; low: number | null; fee: number };
      const examples: Example[] = Array.from({ length: 2 }, (_, i) => ({ name: `E${i}x`, at: `${upTo(long + 1)}`, rate: upTo(2) ? "" : few(), low: upTo(3) ? null : 2, fee: 2 + upTo(2) }));
      const draw = () => {
        const column = examples.some((e) => e.low !== null);
        const md = block([`Days | 0–${long}`, ...texts.map((t, i) => `${i === 2 ? "**Fee**" : names[i + 1]} | ${t}`)], examples.map((e) => {
          const [, , low, fee] = values(Number(e.at), e.rate === "" ? null : Number(e.rate));
          return [e.name, e.at, e.rate, ...(column ? [e.low === null ? "" : written(low!, e.low)] : []), written(fee!, e.fee)].join(" | ");
        }), `Example | Days | Rate${column ? " | Low" : ""} | Fee`);
        return { md, faults: faults(md).filter((f) => !/more than 12 times/.test(f.en)) };
      };
      // Numbers that change no answer: checked, and left in the rule.
      const idle = new Set<string>();
      for (;;) {
        const { md, faults: found } = draw();
        const fault = found.find((f) => !idle.has(`${f.row} ${REASON.exec(f.en)?.[2]}`));
        const say = (what: string) => wrong.push(`${what}: ${fault?.en} ${md}`);
        if (!fault) {
          if (found.length === 0) seen.drawn++;
          break;
        }
        const m = REASON.exec(fault.en);
        if (!m) {
          say("no such reason");
          break;
        }
        const [, , , verb, at, as, low, decimals] = m;
        if (at === undefined) {
          // Moved, the number changes the answer at no stop, with the rule's numbers or with an example's.
          const n = numbersIn(sums[fault.row! - 1]!).find((x) => x.text === m[2])!;
          const step = long === 500 ? 2 : long === 9000 ? 50 : 1;
          const rates = [null, ...examples.filter((e) => e.rate !== "").map((e) => Number(e.rate))];
          const answers = () => rates.flatMap((r) => Array.from({ length: long / step + 1 }, (_, i) => values(step * i, r)[3]!));
          const before = answers();
          const value = n.value;
          for (const by of [1.02, 0.98]) {
            n.value = value * by;
            if (answers().some((a, i) => Math.abs(a - before[i]!) > 0.005)) say("it does change an answer");
          }
          n.value = value;
          seen.nothing++;
          idle.add(`${fault.row} ${m[2]}`);
          continue;
        }
        if (verb === "tries") seen.tries++;
        else if (verb) seen.shows++;
        if (low) seen.row++;
        if (as) seen.own++;
        if (decimals) seen.decimals++;
        const d = decimals ? Number(decimals) : 2;
        examples.push({ name: `N${examples.length}x`, at: at.replaceAll(",", ""), rate: as ? examples.find((e) => e.name === as)!.rate : "", low: low ? d : null, fee: low ? 2 : d });
        if (draw().faults.some((f) => f.row === fault.row && REASON.exec(f.en)?.[2] === m[2])) {
          say("still there");
          break;
        }
        if (examples.length === 12) break;
      }
    }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(Object.entries(seen).filter(([, n]) => n === 0)).toEqual([]);
  }, 60_000);
  test("a ceiling, a floor or a row that no example reaches is still told, however far one step in its last digit goes", () => {
    const unused = (n: string) => [expect.any(Number), expect.stringMatching(new RegExp(`has the number ${n.replace("$", "\\$")}, and no example shows it: write one where «Days» is \\d+$`)), expect.stringContaining(`har tallet ${n}, og ingen av eksemplene viser det: skriv et der «Days» er `)];
    for (const most of ["$2", "$1", "$0.5"]) expect(tried(["Days | 0–70", "**Fee** | the lower of $0.10 × Days and " + most], ["Four | 4 | $0.40"])).toEqual([unused(most)]);
    expect(tried(["Days | 0–70", "**Fee** | $0.10 × Days, at least $1"], ["Twelve | 12 | $1.20"])).toEqual([unused("$1")]);
    expect(tried(["Days | 0–70", "**Fee** | the lower of Days / 7 and 3, rounded down"], ["Ten | 7 | 1"])).toEqual([unused("3")]);
    // The rounding makes 2.86 into 2, and 3 is still not reached.
    expect(tried(["Days | 0–70", "Weeks | Days / 7, rounded down", "**Fee** | the lower of Weeks and 3"], ["Two | 14 | 2", "Nearly | 20 | 2"])).toEqual([unused("3")]);
    // One example uses 5 and its answer is rounded; the other shows a step from 5 to 4 and does not use it.
    const two = faults(block(["Days | 0–70", "Low | the lower of Days and 5", "**Fee** | Low / 4, rounded down"], ["Many | 20 | | 1", "Few | 4.5 | 4.5 | 1", "None | 1 | 1 | 0", "Four | 4 | | 1"], "Example | Days | Low | Fee"));
    expect(two.map((f) => f.en)).toEqual([expect.stringContaining("«Low» has the number 5, and only the row «Low» shows it")]);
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
    ["Loaves / 4 + 10 %", "2.1", "3.1", ""],
    ["Loaves / 4 + 10 %", "210 %", "310 %", "%"],
    ["10 % + Loaves / 4", "2.1", "3.1", ""],
    ["Loaves × 50 % + 10 %", "4.1", "6.1", ""],
    ["Loaves × 50 % + 10 %", "410 %", "610 %", "%"],
    // One example with % is enough, wherever it stands.
    ["Loaves / 4 + 10 %", "2.1", "310 %", "%"],
    ["Loaves / 4 + 10 %", "210 %", "3.1", "%"],
    ["the lower of Loaves / 20 and 50 %", "0.4", "0.5", ""],
    ["10 % − Loaves × 1 %, at least 0", "0.02", "0", ""],
    ["2 × 5 % + 3 %", "0.13", "0.13", ""],
    ["10 % × 5 % × 100", "0.5", "0.5", ""],
    ["Loaves / 4", "2", "300 %", "%"],
    // A share of two percentages, as `$2 / $4`.
    ["10 % / 5 %", "2", "2", ""],
    ["10 % / 5 %", "200 %", "200 %", "%"],
    ["10 % / 5 % + 3 %", "203 %", "203 %", "%"],
    ["10 % / 5 % + 3 %", "2.03", "2.03", ""],
    ["the lower of Loaves / 2 and (10 % / 1 %)", "4", "6", ["10 %", "1 %"].map((n) => `the row «Total» has the number ${n}, which changes no answer on the slider, from 0 to 12: the range is too short, or the number is not needed`)],
    ["the lower of Loaves and (10 % / 1 %)", "8", "10", ""],
    // Nothing here but percentages.
    ["100 % − 3 %", "0.97", "0.97", "%"],
    ["10 % + 0", "0.1", "0.1", "%"],
  ])("%s with %s and %s", (sum, eight, twelve, want) => {
    expect(total(sum, eight, twelve)).toEqual(typeof want === "string" ? ["", want] : want);
  });
  const put = "the row «Total» puts % and a number with no unit together: 7 % of a sum is written 7 % × the sum, and 1 is written 100 %";
  test.each(["(Loaves / 4 + 10 %) + Loaves", "the lower of Loaves and (10 % × 5 %)", "10 % / 5 % + Loaves + 3 %"])("%s is still refused", (sum) => {
    expect(total(sum, "10.1", "15.1")).toEqual([put]);
  });
  test("a row no example has stays as it was, and one that an example has follows it", () => {
    const rows = ["Loaves | 0–12", "Part | Loaves / 4 + 10 %", "**Total** | the lower of Part and 300 %"];
    expect(drawn(rows, "Loaves | Total", ["Eight | 8 | 2.1", "All | 12 | 3"])).toEqual(["", "%", ""]);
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
    expect(drawn(floor("0 × Loaves + 10 %, at least Floor"), "Loaves | Total", ["Two | 2 | 10 %"])).not.toContain(put);
    expect(drawn(floor("Loaves + $2 × Loaves + Floor"), "Loaves | Total", ["Two | 2 | $6"])).toEqual(["", "", "$"]);
  });
  test("an example's own number for such a row is written as the numbers beside it", () => {
    const own = (sum: string, floor: string, answer: string, other: string) => drawn(["Loaves | 0–12", "Floor | 0", `**Total** | ${sum}, at least Floor`], "Loaves | Floor | Total", ["None | 2 | | " + other, `Own | 2 | ${floor} | ${answer}`, "All | 12 | | 7"]).slice(0, 1);
    const percent = "Loaves × 1 % − 5 %";
    expect(own(percent, "5", "500 %", "0 %")).toEqual(["the example «Own» has «5» for «Floor», and the rule gives it in %"]);
    expect(own("Loaves − 5", "5 %", "0.05", "0")).toEqual(["the example «Own» has «5 %» for «Floor», and the rule gives it with no unit"]);
    expect(own("Loaves − 5", "5", "5", "0")).toEqual([""]);
    const all = (floor: string, answer: string) => drawn(["Loaves | 0–12", "Floor | 0", `**Total** | ${percent}, at least Floor`], "Loaves | Floor | Total", ["None | 2 | | 0 %", `Own | 2 | ${floor} | ${answer}`, "All | 12 | | 7 %"]);
    expect(all("5 %", "5 %")).toHaveLength(3);
    expect(all("0", "0 %")).toHaveLength(3);
    // One example with 5 % and one with 0: a 0 is the same in both.
    expect(drawn(["Loaves | 0–12", "Floor | 0", `**Total** | ${percent}, at least Floor`], "Loaves | Floor | Total", ["Own | 2 | 5 % | 5 %", "None | 2 | 0 | 0 %", "Blank | 3 | | 0 %", "All | 12 | | 7 %"])).toHaveLength(3);
    // Beside both, no number but 0 is right in both places.
    const both = (floor: string) => drawn(["Loaves | 0–12", "Floor | 0", "Rest | Loaves − 5, at least Floor", `**Total** | ${percent}, at least Floor`], "Loaves | Floor | Total", [`Own | 2 | ${floor} | 0 %`]);
    expect([both("5"), both("5 %")]).toEqual([["the example «Own» has «5» for «Floor», and the rule gives it in %"], ["the example «Own» has «5 %» for «Floor», and the rule gives it with no unit"]]);
    // Also through a share beside it.
    expect(drawn(["Loaves | 0–12", "Floor | 0", "Low | Floor + Loaves / 100 + Loaves / 50", "**Total** | Low + 10 %"], "Loaves | Floor | Total", ["Own | 2 | 5 | 516 %", "All | 12 | | 46 %"])).toEqual(["the example «Own» has «5» for «Floor», and the rule gives it in %"]);
    expect(drawn(["Loaves | 0–12", "Floor | 0", "Low | Loaves / 100 + Floor", "**Total** | Low + 10 %"], "Loaves | Floor | Total", ["Own | 2 | 5 | 512 %", "All | 12 | | 22 %"])).toEqual(["the example «Own» has «5» for «Floor», and the rule gives it in %"]);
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
    ["13 examples", block(RULE, Array.from({ length: 13 }, (_, i) => `E${i}x | 5 kg | $15`)), /13 examples, and at most 12/, /13 eksempler, og høyst 12/],
    ["201 characters in a row", block(row(2, `${LONG(198)} | $40`)), /row 3 of the first table has 201 characters, and at most 200/, /rad 3 i den første tabellen har 201 tegn, og høyst 200/, 2],
    ["two rows with one name", block(row(2, "price per KG | $40")), /«price per KG» has the name of another row/, /«price per KG» har samme navn som en annen rad/, 2],
    ["a number for a name", block(row(2, "40 kg | $40")), /«40 kg» has a number for a name/, /«40 kg» har et tall som navn/, 2],
    ...(["40", "40 %", "$40", "40 kr", "kr 40", "NOK 40"] as const).map((name): (typeof refused)[number] => [`the name ${name}`, block(row(2, `${name} | $40`)), /has a number for a name/, /har et tall som navn/, 2]),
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
    ["a number no example tries", block(RULE, [EXAMPLES[0]!]), /«Ceiling» has the number \$40, and no example shows it: write one where «Weight» is 17\u00a0kg$/, /«Ceiling» har tallet \$40, og ingen av eksemplene viser det: skriv et der «Weight» er 17\u00a0kg$/, 2],
    ["a number each example has its own of", block(RULE, ["A | 5 kg | $4 | $20", "B | 18 kg | $4 | $40"], "Example | Weight | Price per kg | Postage"), /«Price per kg» has the number \$3, and no example shows it: write one where «Weight» is 7\u00a0kg, with nothing under «Price per kg»$/, /ingen av eksemplene viser det/, 1],
    ["a number inside a sum that no example tries", block([...RULE.slice(0, 4), "**Postage** | the lower of By weight and Ceiling, at least $2"]), /«Postage» has the number \$2, and no example shows it: write one where «Weight» is 0\u00a0kg$/, /«Postage» har tallet \$2/, 4],
    ["a zero that no example tries", block([...RULE.slice(0, 4), "**Postage** | the lower of By weight and Ceiling, at least 0"]), /«Postage» has the number 0, and no example shows it: write one where «Weight» is 0\u00a0kg$/, /«Postage» har tallet 0/, 4],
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
  const NO_ROW = ["no table", "one table", "a rule cut in half by an empty line", "examples cut in half", "the examples first", "text between", "three columns in the rule", "two columns of examples", "31 rows", "13 examples", "no row in bold", "no range", "a column that is no row", "two columns for one row", "no column for the answer"];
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
        return Number(number.value.toPrecision(12));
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
