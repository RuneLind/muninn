/**
 * `<TryRule>` as read: numbers and units, the sums in both languages, every
 * reason a rule is not drawn, the bounds, and the stops on the slider.
 */

import { describe, expect, test } from "bun:test";
import { readerCellText } from "../web/web-format.ts";
import { componentBlocks, parseBlocks } from "./markdown-ast.ts";
import { decimalSign, scanNumber, settleNumber, type WrittenNumber } from "./try-rule-number.ts";
import { workOutRule, type WorkedRule } from "./try-rule-stops.ts";
import { numbersIn, parseSum, sumValue, SumFault } from "./try-rule-sum.ts";

// Invented rules only: a parcel service, a library and a bakery.

const table = (head: string, rows: string[]) => [`| ${head} |`, `|${"---|".repeat(head.split("|").length)}`, ...rows.map((r) => `| ${r} |`)].join("\n");
const RULE = ["Weight | 0–20 kg", "Price per kg | $3", "Ceiling | $40", "By weight | Price per kg × Weight", "**Postage** | the lower of By weight and Ceiling"];
const EXAMPLES = ["A small box | 5 kg | $15", "A heavy box | 18 kg | $40"];
const block = (rule = RULE, examples = EXAMPLES, head = "Example | Weight | Postage") => `<TryRule title="What does the parcel cost?">\n\n${table("Name | Rule", rule)}\n\n${table(head, examples)}\n\n</TryRule>\n`;
const read = (md: string, language: "en" | "no" = "en") => workOutRule(componentBlocks(parseBlocks(md), "TryRule")[0]!.children, readerCellText, language);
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

  const named = (w: WorkedRule) => w.sets[0]!.fields.map((f) => [f.nothing ? 0 : w.parts[f.part]!.text, f.first, Number(f.from.toPrecision(6))]);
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
    const w = worked(block(["Days | 0–12", "Part | Days / 7", "**Answer** | the higher of Part and Days / 14 × 2"], ["Seven | 7 | 1", "Two | 12 | 1.71"], "Example | Days | Answer"));
    expect(named(w)).toEqual([["Part", 0, 0]]);
  });

  test("at every stop of many rules the stretch names a part that gives the answer, and says 0 where it is 0", () => {
    let seed = 7;
    const upTo = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const NAMES = ["Days", "Part", "Answer"];
    const wrong = { part: [] as string[], zero: [] as string[] };
    let drawn = 0;
    let zeros = 0;
    for (let k = 0; k < 1500; k++) {
      const long = [12, 40, 300, 5000, 200000][upTo(5)]!;
      const few = () => `${upTo([long, 60][upTo(2)]!) + 1}`;
      const line = () => [`Days × ${(upTo(300) + 1) / 100} − ${upTo(long)}`, few(), `Days / ${upTo(20) + 1}`, "Days"][upTo(4)]!;
      const higher = upTo(3) === 0;
      const sums = [upTo(2) ? few() : `Days × ${(upTo(90) + 1) / 100}`, `the ${higher ? "higher" : "lower"} of ${upTo(2) ? `Part and ${line()}` : `${line()} and Part`}${upTo(2) ? ", at least 0" : ""}${upTo(2) ? ", rounded down" : ""}`];
      const parsed = sums.map((s, i) => parseSum(s, NAMES, i + 1));
      for (const n of parsed.flatMap(numbersIn)) settleNumber(n, ".");
      const examples = Array.from({ length: 12 }, (_, i) => {
        const x = upTo(3) ? upTo(long + 1) : upTo(Math.min(long, 40) + 1);
        const values = [x];
        for (const s of parsed) values.push(sumValue(s, values));
        return `E${i}x | ${x} | ${values.at(-1)!.toFixed(2)}`;
      });
      const w = read(block([`Days | 0–${long}`, ...sums.map((s, i) => `${i === 1 ? "**Answer**" : NAMES[i + 1]} | ${s}`)], examples, "Example | Days | Answer"));
      if ("faults" in w) continue;
      drawn++;
      const { stops, fields, partsAt } = w.sets[0]!;
      const answerAt = (x: number) => Math[higher ? "max" : "min"](...partsAt(x));
      stops.forEach(({ answer, parts }, i) => {
        const f = fields.findLast((o) => o.first <= i)!;
        const zeroBeside = [i - 1, i + 1].some((j) => stops[j]?.answer === 0 && answerAt((w.stops[i]! + w.stops[j]!) / 2) === 0);
        if (f.nothing) zeros++;
        const said = `Part ${sums[0]}, ${sums[1]}, at ${w.stops[i]}: ${w.parts[f.part]!.text} gives ${parts[f.part]}, the answer is ${answer}`;
        if (Math.abs(parts[f.part]! - answer) > 1e-6) wrong.part.push(said);
        if (f.nothing ? answer !== 0 : answer === 0 && zeroBeside) wrong.zero.push(said);
      });
    }
    expect(wrong).toEqual({ part: [], zero: [] });
    expect([drawn > 300, zeros > 1000]).toEqual([true, true]);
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
    const en = worked(block(["Days | 0–60 days", "Fee | $2", "**To pay** | Fee × (the higher of 0 days and Days − 14 days)"], ["Early | 13 days | $0", "Late | 20 days | $12", "On the day | 14 days | $0"], "Example | Days | To pay"));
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
    expect(spare("0.02 l")).toEqual(["the row «Mix» has the number 0.02 l, and no example tries it: write one where it changes the answer"]);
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
    ["a number that reads in two ways", block(row(2, "Ceiling | $1,500")), /the number \$1,500, which can be read as 1500 or as 1 and a decimal part/, /tallet \$1,500, som kan leses som 1500 eller som 1 med desimaler/],
    ["a comma and a point for decimals", block([...row(2, "Ceiling | $40.5"), "Tax | 7,5 %"]), /a decimal comma and a decimal point, in \$40.5 and 7,5 %/, /både desimalkomma og desimalpunktum, i \$40.5 og 7,5 %/],
    ["commas that give no number", block(row(2, "Ceiling | $1,23,456")), /\$1,23,456, whose commas/, /\$1,23,456, der komma/],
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
    ["a number no example tries", block(RULE, [EXAMPLES[0]!]), /«Ceiling» has the number \$40, and no example tries it/, /«Ceiling» har tallet \$40, og ingen av eksemplene prøver det/, 2],
    ["a number each example has its own of", block(RULE, ["A | 5 kg | $4 | $20", "B | 18 kg | $4 | $40"], "Example | Weight | Price per kg | Postage"), /«Price per kg» has the number \$3, and no example tries it/, /ingen av eksemplene prøver det/, 1],
    ["a number inside a sum that no example tries", block([...RULE.slice(0, 4), "**Postage** | the lower of By weight and Ceiling, at least $2"]), /«Postage» has the number \$2, and no example tries it/, /«Postage» har tallet \$2/, 4],
    ["a zero that no example tries", block([...RULE.slice(0, 4), "**Postage** | the lower of By weight and Ceiling, at least 0"]), /«Postage» has the number 0, and no example tries it/, /«Postage» har tallet 0/, 4],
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

  test("the bounds are drawn at their edge", () => {
    const rows = [...RULE.slice(0, 4), ...Array.from({ length: 25 }, (_, i) => `Step ${i} up | ${i === 0 ? "By weight" : `Step ${i - 1} up`} + $0`), "**Postage** | the lower of Step 24 up and Ceiling"];
    expect(rows).toHaveLength(30);
    expect(faults(block(rows, Array.from({ length: 12 }, (_, i) => `Box ${i} of 12 | ${i + 8} kg | $${Math.min(40, 3 * (i + 8))}`)))).toEqual([]);
    const name = LONG(197);
    expect(faults(block([...RULE.slice(0, 2), `${name} | $40`, RULE[3]!, "**Postage** | By weight + 0"])).map((f) => f.en).join()).not.toContain("characters");
  });

  test("a part that takes over again and again is no picture", () => {
    const found = faults(block(["Days | 0–100 days", "Weeks | Days / 7, rounded down", "**Pages** | the lower of Weeks × 7 and Days − 3"], ["Ten | 10 days | | 7 days", "Two weeks | 14 days | 2 days | 11 days"], "Example | Days | Weeks | Pages"));
    expect(found.map((f) => f.en).join()).toMatch(/changes more than 12 times which part decides/);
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
