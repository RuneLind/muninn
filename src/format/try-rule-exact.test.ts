/**
 * How exact a `<TryRule>` is: whether an example is right, whether it shows a
 * number of the rule, how a number is written, and when two values are one.
 * All of it follows from how many decimals each row is shown with. What the
 * picture shows is read from the reader's HTML, so nothing here asks for it.
 */

import { describe, expect, test } from "bun:test";
import { readerCellBold, readerCellText } from "../web/web-format.ts";
import { renderWikiHtml } from "../wiki/render.ts";
import { componentBlocks, parseBlocks } from "./markdown-ast.ts";
import { settleNumber } from "./try-rule-number.ts";
import { formatNumber, tryRuleReader, type TryRuleData } from "./try-rule-paint.ts";
import { workOutRule } from "./try-rule-stops.ts";
import { ended, numbersIn, parseSum, sumWorth, type Rows } from "./try-rule-sum.ts";
import { wholeOf } from "./try-rule.ts";

// Invented rules only: a bakery, a parcel service and a library.

const table = (head: string, rows: string[]) => [`| ${head} |`, `|${"---|".repeat(head.split("|").length)}`, ...rows.map((r) => `| ${r} |`)].join("\n");
const block = (rule: string[], head: string, examples: string[]) => `<TryRule>\n\n${table("Name | Rule", rule)}\n\n${table(`Example | ${head}`, examples.map((e, i) => `E${i}x | ${e}`))}\n\n</TryRule>\n`;
const read = (md: string, language: "en" | "no" = "en") => workOutRule(componentBlocks(parseBlocks(md), "TryRule")[0]!.children, readerCellText, readerCellBold, language);
const faults = (md: string, language: "en" | "no" = "en") => {
  const r = read(md, language);
  return "faults" in r ? r.faults : [];
};
const plain = (s: string) => s.replaceAll("\u00a0", " ");
const resolve = (() => undefined) as Parameters<typeof renderWikiHtml>[1];
/** What the picture shows for each example: the slider's number and the answer. */
const shown = (md: string): string[][] => {
  const html = renderWikiHtml(md, resolve, { wiki: "fixture", views: true, readerShapes: true });
  const packed = /data-try-rule="([^"]*)"/.exec(html);
  if (!packed) return [[plain(/class="try-fault"[^>]*>([^<]*)/.exec(html)?.[1] ?? "no picture")]];
  const data = JSON.parse(packed[1]!.replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&")) as TryRuleData;
  const r = tryRuleReader(data, formatNumber);
  return data.e.map(([stop, set]) => [plain(r.show(0, stop)), plain(r.show(data.s[set]!.a, stop))]);
};

describe("an example that is right is drawn, and stands in the picture as it was written", () => {
  // [the sum, the range, each example's number and answer]; a third text is the answer as shown, where it is not as written.
  test.each<[string, string, [x: string, answer: string, as?: string][]]>([
    // Percentages whose examples write them with no %.
    ["Loaves × 1.25 % + 10 %", "0–12", [["8", "0.2"], ["3", "0.1375"]]],
    ["100 % + Loaves × 1.25 %", "0–12", [["8", "1.1"], ["3", "1.0375"], ["0", "1"]]],
    ["the lower of (Loaves × 0.5 %) and 5 %", "0–12", [["3", "0.015"], ["12", "0.050", "0.05"]]],
    ["Loaves / 100 × 3 % + 2 %", "0–100", [["100", "0.0500", "0.05"], ["0", "0.02"]]],
    ["Loaves / 4 + 2.5 %", "0–12", [["8", "2.025"]]],
    // Below 0, and above 1: as exact as the same written with %.
    ["Loaves × 1 % − 5 %", "0–12", [["1", "-0.04", "−0.04"], ["12", "0.07"]]],
    ["Loaves × 20.25 % + 300 %", "0–12", [["1", "3.2025"], ["12", "5.43"]]],
    // With %: one example is enough, and a share can be either.
    ["Loaves × 1.25 % + 10 %", "0–12", [["8", "20 %"], ["12", "25 %"]]],
    ["Loaves × 1.25 % + 10 %", "0–12", [["8", "0.2", "20 %"], ["12", "25 %"]]],
    ["Loaves × 0.0125 %", "0–12", [["8", "0.1 %"], ["1", "0.0125 %"]]],
    ["Loaves / 4 + 2.5 %", "0–12", [["1", "27.5 %"], ["8", "202.5 %"]]],
    // Two decimals of a per cent, and four when none reaches 1 %, with the sign or without.
    ["Loaves × 1 % / 3", "0–12", [["5", "1.7 %", "1.67 %"]]],
    ["Loaves × 1 % / 3 + 10 %", "0–12", [["5", "0.117", "0.1167"]]],
    ["Loaves × 0.0125 % + 0.01 %", "0–12", [["8", "0.11 %"], ["12", "0.16 %"]]],
    ["Loaves × 0.0125 % + 0.01 %", "0–12", [["8", "0.0011"], ["3", "0.000475"]]],
    ["100 % − 2.5 %", "0–12", [["8", "0.975", "97.5 %"]]],
    // Plain numbers: small, with a small share, with three and four decimals, large, and 0.
    ["Loaves × 0.0125 + 0.1", "0–12", [["8", "0.2"], ["12", "0.25"]]],
    ["Loaves × 0.0005", "0–12", [["7", "0.0035"], ["12", "0.006"]]],
    ["Loaves × 0.00005", "0–12", [["7", "0.00035"], ["12", "0.0006"]]],
    ["Loaves / 4 + 0.025", "0–12", [["8", "2.025"], ["1", "0.275"]]],
    ["Loaves × 1.024", "0–12", [["1", "1.0240", "1.024"], ["2", "2.04800", "2.048"]]],
    ["Loaves × 12.3456", "0–12", [["1", "12.3456"], ["10", "123.456"]]],
    ["Loaves × 84300.25", "0–12", [["2", "168600.5"], ["0", "0"]]],
    ["Loaves × 250000000 + 0.25", "0–12", [["10", "2500000000.25"], ["1", "250000000.25"]]],
    // Rounded by the writer, some more than others.
    ["Loaves / 3", "0–12", [["5", "1.67"], ["1", "0.33"]]],
    ["Loaves / 3", "0–12", [["5", "1.7", "1.67"], ["1", "0.33"]]],
    ["Loaves / 3", "0–12", [["1", "0.3333333333333333", "0.33333333333"], ["5", "1.67", "1.66666666667"]]],
    ["Loaves × 1.21", "0–12", [["6", "7.3", "7.26"]]],
    ["Loaves × 0.125", "0–100", [["1", "0.13"], ["100", "12.5"]]],
    ["0 − Loaves × 0.125", "0–100", [["1", "-0.13", "−0.13"], ["100", "-12.5", "−12.5"]]],
    // Another unit, and money: always two decimals, or as many as it is written with.
    ["Loaves × 0.0125 kg", "0–12", [["8", "0.1 kg"], ["1", "0.0125 kg"]]],
    ["Loaves × $10 / 3", "0–12", [["1", "$3.33"], ["2", "$6.67"]]],
    ["Loaves × $0.105", "0–12", [["2", "$0.210"]]],
    ["Loaves × $2.50", "0–12", [["1", "$2.5", "$2.50"], ["2", "$5"]]],
    ["Loaves × $250000000.25", "0–12", [["10", "$2500000002.50"], ["1", "$250000000.25"]]],
    ["Loaves × $1.005", "0–12", [["1", "$1.01"], ["10", "$10.05"]]],
    ["Loaves × $999999999.99", "0–100", [["100", "$99999999999"], ["1", "$999999999.99"]]],
    // The slider's own number.
    ["$2 × Loaves", "0 %–100 %", [["0.2", "$0.40"]]],
    ["$2 × Loaves", "0–1", [["20 %", "$0.40"]]],
    ["$2 × Loaves", "0.875–1.627", [["1.286", "$2.57"], ["1.6270", "$3.25"]]],
    ["2 × Loaves", "$0.0–$20.0", [["$7.50", "$15"]]],
  ])("%s, %s", (sum, range, examples) => {
    const percent = range.includes("%") || examples.some(([x]) => x.includes("%"));
    const xs = (x: string) => (percent && !x.includes("%") ? `${Number(x) * 100} %` : x === "1.6270" ? "1.627" : x);
    expect(shown(block([`Loaves | ${range}`, `**Total** | ${sum}`], "Loaves | Total", examples.map((e) => e.slice(0, 2).join(" | "))))).toEqual(examples.map(([x, answer, as]) => [xs(x), as ?? answer]));
  });

  test("a slider of money has two decimals or none, also where one part takes over", () => {
    const md = block(["Loaves | $0.0–$20.0", "**Total** | the lower of 3 × Loaves and $40"], "Loaves | Total", ["$7.5 | $22.5", "$20 | $40"]);
    expect(shown(md)).toEqual([["$7.50", "$22.50"], ["$20", "$40"]]);
    const html = renderWikiHtml(md, resolve, { wiki: "fixture", views: true, readerShapes: true });
    expect([...html.matchAll(/<li[^>]*data-try-field[^>]*>([^<]*)/g)].map((m) => plain(m[1]!))).toEqual(["$0 to $13.33: 3 × Loaves", "$13.33 to $20: $40"]);
  });
  test("a slider of percentages has the steps it had, also when an example writes no %", () => {
    const stops = (x: string) => {
      const r = read(block(["Loaves | 0–100 %", "**Total** | $2 × Loaves"], "Loaves | Total", [`${x} | $0.40`]));
      return "faults" in r ? r.faults : r.stops.length;
    };
    expect([stops("20 %"), stops("0.2"), stops("0.20")]).toEqual([101, 101, 101]);
  });

  test("an example's own number is written with a % when the rule's is, and without when it is not", () => {
    const own = (rows: string[], examples: string[], head = "Loaves | Own | Total") => shown(block(["Loaves | 0–12", ...rows], head, examples)).map((e) => e.at(-1));
    const told = (rows: string[], examples: string[], head = "Loaves | Own | Total") => faults(block(["Loaves | 0–12", ...rows], head, examples)).map((f) => [f.en, f.no, f.row]);
    // What an example writes for an answer can still be either.
    const floor = (zero: string) => [`Own | ${zero}`, "**Total** | Loaves × 1 % − 5 %, at least Own"];
    for (const [zero, five] of [["0", "0.05"], ["0 %", "5 %"]] as const) {
      if (zero === "0") expect(own(floor(zero), [`2 | ${five} | 0.05`, "2 | | 0", "12 | | 0.07"])).toEqual(["0.05", "0", "0.07"]);
      expect(own(floor(zero), [`2 | ${five} | 5 %`, "2 | | 0 %", "12 | | 7 %"])).toEqual(["5 %", "0 %", "7 %"]);
    }
    const times = (rate: string) => [`Own | ${rate}`, "**Total** | Loaves × Own"];
    for (const [rate, five] of [["4 %", "5 %"], ["0.04", "0.05"]] as const) expect(own(times(rate), [`10 | ${five} | 0.5`, "10 | | 0.40"])).toEqual(["0.5", "0.4"]);
    const as = (own: string, unit: "in %" | "with no unit", example = "E0x") => [`the example «${example}» has «${own}» for «Own», and the rule gives it ${unit}`, `eksempelet «${example}» har «${own}» for «Own», og regelen gir det ${unit === "in %" ? "i %" : "uten enhet"}`, Number(example[1])];
    for (const [rate, five, unit] of [["4 %", "0.05", "in %"], ["4 %", "5", "in %"], ["0.04", "5 %", "with no unit"], ["0", "5 %", "with no unit"], ["0 %", "0.05", "in %"], ["4 %", "$5", "in %"]] as const) expect(told(times(rate), [`10 | ${five} | 0.5`, "10 | | 0.4"])).toEqual([as(five, unit)]);
    // Also where it changes no answer: a cap that the example stays under.
    const cap = (rate: string) => [`Own | ${rate}`, "**Total** | the lower of (Loaves × 5 %) and Own"];
    const under = (five: string) => ["4 | | 20 %", "2 | | 10 %", "12 | | 20 %", `1 | ${five} | 5 %`];
    expect(told(cap("20 %"), under("25 %"))).toEqual([]);
    expect(told(cap("20 %"), under("25"))).toEqual([as("25", "in %", "E3x")]);
    expect(told(cap("0.20"), under("25 %"))).toEqual([as("25 %", "with no unit", "E3x")]);
    // A slider with another unit is no percentage.
    expect(faults(block(["Weight | 0–20 kg", "**Total** | $2 × Weight"], "Weight | Total", ["5 % | $0.10"])).map((f) => f.en)).toEqual(["the example «E0x» has «5 %» for «Weight», and the rule gives it in kg"]);
    expect(own(["Own | 4", "**Total** | Loaves + Own + 7 %"], ["2 | | 6.07"], "Loaves | Own | Total")[0]).toContain("puts % and a number with no unit together");
  });
});

describe("an example that is wrong is told, with what the rule gives", () => {
  test.each<[string, string, [x: string, answer: string][], string]>([
    ["Loaves × 1 % − 5 %, at least 0", "0–12", [["5.4", "0"], ["12", "0.07"], ["2", "0"]], "is 0, and the rule gives 0.004"],
    ["Loaves × 1 % − 5 %, at least 0", "0–12", [["5.4", "0 %"], ["12", "7 %"], ["2", "0 %"]], "is 0 %, and the rule gives 0.4 %"],
    ["Loaves × 1.25 % + 10 %", "0–12", [["8", "0.21"], ["12", "0.25"]], "is 0.21, and the rule gives 0.2"],
    ["Loaves × 1.25 % + 10 %", "0–12", [["8", "0.2"], ["12", "25"]], "is 25, and the rule gives 0.25"],
    ["Loaves / 4 + 0.025", "0–12", [["8", "2.026"]], "is 2.026, and the rule gives 2.025"],
    // With no decimals written the answer is exact.
    ["Loaves / 3", "0–12", [["5", "2"]], "is 2, and the rule gives 1.67"],
    ["Loaves × 0.001 + 5", "0–12", [["1", "5"], ["5", "5.005"]], "is 5, and the rule gives 5.001"],
    ["Loaves × 0.001 + 5", "0–12", [["1", "5.0"], ["5", "5.006"]], "is 5.006, and the rule gives 5.005"],
    // Half goes up, as in the picture.
    ["Loaves × 0.125", "0–100", [["1", "0.12"], ["100", "12.5"]], "is 0.12, and the rule gives 0.13"],
    // A 0 at the end is read as written, but for the one that keeps 1.024 from being a thousand.
    ["Loaves × 1.02404", "0–12", [["1", "1.0240"], ["2", "2.04800"]], "is 2.04800, and the rule gives 2.04808"],
    ["Loaves × $1.005", "0–12", [["1", "$1.00"], ["10", "$10.05"]], "is $1.00, and the rule gives $1.01"],
    ["Loaves × $1.67", "0–12", [["2", "$3.3"]], "is $3.3, and the rule gives $3.34"],
    // Rounded it is not the example's, though the two texts look so.
    ["Loaves × 0.1499", "0–12", [["1", "0.2"], ["10", "1.5"]], "is 0.2, and the rule gives 0.1499"],
    ["Loaves × 250000000 + 0.25", "0–12", [["10", "2500000000.24"], ["1", "250000000.25"]], "is 2500000000.24, and the rule gives 2500000000.25"],
  ])("%s, %s: %j", (sum, range, examples, says) => {
    const found = faults(block([`Loaves | ${range}`, `**Total** | ${sum}`], "Loaves | Total", examples.map((e) => e.join(" | "))));
    expect(found.map((f) => plain(f.en)).join("\n")).toContain(`says «Total» ${says}`);
  });
});

test("many rules, worked out in whole numbers and written in every way a writer could", () => {
  let seed = 5;
  const upTo = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  /** `whole` / 10^`d`; three decimals after a small number would read as thousands. */
  const write = (whole: number, d: number) => {
    const digits = String(Math.abs(whole)).padStart(d + 1, "0");
    const text = (whole < 0 ? "-" : "") + (d ? `${digits.slice(0, -d)}.${digits.slice(-d)}` : digits);
    return /^-?[1-9]\d{0,2}\.\d{3}$/.test(text) ? `${text}0` : text;
  };
  const wrong: string[] = [];
  const seen = { plain: 0, percent: 0, money: 0, kg: 0, rounded: 0, below: 0, divided: 0, told: 0 };
  for (let k = 0; k < 240; k++) {
    // Total = (a × Loaves + b) / by, with a and b in units of 10^-d.
    const [d, by, most] = [upTo(5), [1, 1, 3, 4, 7][upTo(5)]!, [12, 100, 5000][upTo(3)]!];
    const [a, b] = [upTo([9, 400][upTo(2)]!) + 1, upTo(3) ? upTo(900) + 1 : -upTo(900) - 1];
    const how = (["plain", "percent", "money", "kg"] as const)[upTo(4)]!;
    const places = how === "percent" ? Math.max(0, d - 2) : d;
    const unit = (text: string) => (how === "percent" ? `${text} %` : how === "money" ? (text.startsWith("-") ? `-$${text.slice(1)}` : `$${text}`) : how === "kg" ? `${text} kg` : text);
    const number = (n: number) => unit(write(how === "percent" && d < 2 ? n * 10 ** (2 - d) : n, places));
    const sum = `(${number(a)} × Loaves ${b < 0 ? "−" : "+"} ${number(Math.abs(b))}) / ${by}`;
    const withSign = how === "percent" && upTo(2) === 1;
    /** The answer in units of 10^-w, half away from 0. */
    const exact = (x: number, w: number) => {
      const [top, bottom] = [BigInt(a * x + b) * 10n ** BigInt(w), BigInt(by) * 10n ** BigInt(d)];
      const up = ((top < 0n ? -top : top) * 2n + bottom) / (bottom * 2n);
      return Number(top < 0n ? -up : up);
    };
    // The first says all its decimals, so each number of the rule shows in it. Money has two.
    const full = d + (by === 1 ? 0 : by === 4 ? 2 : 1);
    const answers = [most, upTo(most) + 1, upTo(most + 1)].map((x, i) => {
      let w = i === 0 ? full : upTo(full + 1);
      if (how === "money" && w < 2) w = 2;
      // With no decimals written it is exact.
      if (w === 0 || (withSign && w <= 2)) w = Math.max(full, 1);
      if (withSign) w = Math.max(w, 3);
      return { x, w, whole: exact(x, w) };
    });
    const said = ({ x, w, whole }: { x: number; w: number; whole: number }) => `${x} | ${withSign ? `${write(whole, w - 2)} %` : how === "percent" ? write(whole, w) : unit(write(whole, w))}`;
    const md = (list: typeof answers) => block([`Loaves | 0–${most}`, `**Total** | ${sum}`], "Loaves | Total", list.map(said));
    const tell = (what: unknown) => wrong.push(`${JSON.stringify(what)}\n${md(answers)}`);
    const got = shown(md(answers));
    if (got.length !== 3) {
      tell(got);
      continue;
    }
    // The picture's number, rounded as the example writes it, is the example's.
    got.forEach(([, text], i) => {
      const { w, whole } = answers[i]!;
      const value = Number(text!.replace("−", "-").replace(/[^\d.-]/g, "")) / (withSign ? 100 : 1);
      if (Math.abs(value * 10 ** w - whole) > 0.5 + 1e-6 || (i === 0 && by % 3 !== 0 && by !== 7 && Math.abs(value * 10 ** w - whole) > 1e-6)) tell([text, i]);
    });
    seen[how]++;
    if (answers.some((e) => e.w < full)) seen.rounded++;
    if (answers.some((e) => e.whole < 0)) seen.below++;
    if (by > 1) seen.divided++;
    // One off in its last written decimal.
    const i = upTo(3);
    const off = answers.map((e, j) => (j === i ? { ...e, whole: e.whole + (upTo(2) ? 1 : -1) } : e));
    if (faults(md(off)).some((f) => f.en.startsWith(`the example «E${i}x» says «Total» is `))) seen.told++;
    else wrong.push(`not told: ${md(off)}`);
  }
  expect(wrong.slice(0, 3)).toEqual([]);
  expect(seen.told).toBe(240);
  expect(Object.entries(seen).filter(([, n]) => n < 25)).toEqual([]);
});

test("how exact the picture is, where the slider or an example's own number says it", () => {
  // 500 % is the number 5, and is written as a percentage all the same.
  expect(shown(block(["Discount | 0–100 000 %", "**Fee** | $2 × Discount"], "Discount | Fee", ["500 % | $10"]))).toEqual([["500 %", "$10"]]);
  // Below 1 with the rule's own rate, and not with an example's: two decimals, not four.
  expect(shown(block(["Days | 0–12", "Rate | 0.01", "**Fee** | Rate × Days / 3"], "Days | Rate | Fee", ["10 | | 0.03", "6 | 4 | 8"]))).toEqual([["10", "0.03"], ["6", "8"]]);
});

describe("a value is rounded once", () => {
  /** The last row's value where the first is `x`, each sum worked out as the reader does. */
  const last = (sums: string[], x: number): number => {
    const names = ["Loan", ...sums.map((_, i) => `R${i}x`)];
    const [values, off]: [number[], Rows["off"][number][]] = [[x], [undefined]];
    sums.forEach((text, i) => {
      const s = parseSum(text, names, i + 1);
      numbersIn(s).forEach((n) => settleNumber(n, "."));
      const [value, noise] = sumWorth(s, { values, off });
      values.push(value);
      off.push(noise);
    });
    return values.at(-1)!;
  };

  test("a right amount in the millions is drawn, and one cent more is told", () => {
    const rule = ["Loan | 0–100000000", "**Fee** | Loan × $0.061235"];
    expect(shown(block(rule, "Loan | Fee", ["80462417 | $4927116.10"]))).toEqual([["80462417", "$4927116.10"]]);
    expect(faults(block(rule, "Loan | Fee", ["80462417 | $4927116.11"])).map((f) => f.en)).toEqual(["the example «E0x» says «Fee» is $4927116.11, and the rule gives $4927116.10"]);
    expect(shown(block(["Days | 0–5000", "**Fee** | Days × 588 / 11"], "Days | Fee", ["2529 | 135186.54545"]))).toEqual([["2529", "135186.54545"]]);
  });

  // Each rule, and what it gives as whole parts over whole parts.
  test.each<[string, string[], (x: bigint) => [bigint, bigint]]>([
    ["a rate of six decimals", ["Loan × $0.061235"], (x) => [x * 61235n, 1000000n]],
    ["the same as a percentage", ["Loan × 6.1235 %"], (x) => [x * 61235n, 1000000n]],
    ["a rate and an amount added", ["Loan × $0.98765 + $0.1"], (x) => [x * 98765n + 10000n, 100000n]],
    ["a division", ["Loan × $95 / 365"], (x) => [x * 95n, 365n]],
    ["days of a year", ["Loan × 4.35 % × 17 / 360"], (x) => [x * 435n * 17n, 3600000n]],
    ["three rows", ["Loan × 4.375 %", "R0x / 12", "R1x + $29.995"], (x) => [x * 4375n + 35994000n, 1200000n]],
  ])("%s, up to 10,000,000,000: every cent is the one whole numbers give", (_, sums, exact) => {
    let seed = 4711;
    const next = () => (seed = (seed * 48271) % 2147483647);
    const wrong: string[] = [];
    for (let k = 0; k < 4000; k++) {
      const x = 1 + ((next() * 2147483647 + next()) % 10 ** (6 + (k % 5)));
      const [a, b] = exact(BigInt(x));
      const cents = (200n * a + b) / (2n * b);
      if (BigInt(wholeOf(last(sums, x), 2)) !== cents) wrong.push(`${x}: ${last(sums, x)}, and it is ${cents} cents`);
    }
    expect(wrong.slice(0, 3)).toEqual([]);
  });

  // Without what the name says, the value is a little beside, and a half cent or a whole day is lost.
  test.each<[string, string[], number, number]>([
    ["the noise of a number and of a step", ["Loan × 9.44 − 66.76 − 9.54 + 73.5850"], 1, 6.725],
    ["a number's own noise", ["Loan + 2.89"], 2, 4.89],
    ["a step's own noise", ["Loan × 2 − 81.46 − 2.80 + 6.8550"], 9, -59.405],
    ["the slider's own noise", ["Loan − 2.1"], 7.9, 5.8],
    ["the noise a row has from the one above it", ["Loan / 53 + 9", "(R0x − 9) × 53, rounded down"], 1, 1],
    ["the same, with the row on the other side of the ×", ["Loan / 53 + 9", "53 × (R0x − 9), rounded down"], 1, 1],
    ["the noise of what is divided by", ["Loan / 3 + 9", "R0x − 9", "1 / R1x, rounded down"], 1, 3],
    ["none is left after a rounding", ["Loan × 1, rounded down", "R0x − 1000000000000 − 0.0002, rounded down"], 1000000000000, -1],
    ["a half cent beside a large amount", ["Loan × $0.12345"], 9999999100, 1234499888.895],
    ["a row whose value was moved to a shorter one that it is not", ["Loan / 81 − Loan / 83", "R0x × 81 × 83, rounded down"], 15, 30],
    ["only noise is left: 0", ["Loan − 5.9 − 0.1"], 6, 0],
    ["little more than noise is left", ["Loan − 1000000000 + 0.000001"], 1000000000, 0.000001],
    ["an «at least» that is itself a sum", ["Loan, at least (0.1 + 0.2)"], 0, 0.3],
    ["a rounding after an «at least»", ["Loan, at least (0.29 × 100), rounded down"], 0, 29],
  ])("%s", (_, sums, x, want) => {
    expect(last(sums, x)).toBe(want);
  });
  test("the reader knows the noise of a row above, also where it tries another number", () => {
    const rule = ["Days | 0–12", "Low | Days / 53 + 9", "Cap | 40", "**Fee** | the lower of ((Low − 9) × 53) and Cap, rounded down"];
    const said = (examples: string[]) => faults(block(rule, "Days | Low | Cap | Fee", examples)).map((f) => plain(f.en));
    expect(said(["1 | 9.0189 | | 1", "2 | 9.0377 | 1 | 1"])).toEqual(["the row «Cap» has the number 40, and no example shows that it is not 41: write one where that changes the answer"]);
  });
  test("a percentage is the nearest number to what is written", () => {
    const [n] = numbersIn(parseSum("0.007 %", ["Fee"], 0));
    settleNumber(n!, ".");
    expect(n!.value).toBe(0.00007);
  });
  test("noise of nearly a whole last digit still leaves the shorter value, and a long value keeps all its digits", () => {
    expect(ended([1234567890.125 - 5e-7, 1e-6], [], { values: [], off: [] })[0]).toBe(1234567890.125);
    expect(ended([9.955 - 9e-14, 9.9e-14], [], { values: [], off: [] })[0]).toBe(9.955);
  });
  test("half goes away from 0, also for a value written with a power of ten", () => {
    expect([wholeOf(1.005, 2), wholeOf(-1.005, 2), wholeOf(0.0000005, 6), wholeOf(0.0000004, 6), wholeOf(-250, 0)]).toEqual([101, -101, 1, 0, -250]);
  });
});

describe("two values on the slider are one when the noise of the sum there parts them, and no more", () => {
  const named = (md: string) => {
    const w = read(md);
    if ("faults" in w) return w.faults.map((f) => f.en);
    return w.sets[0]!.fields.map((f) => [f.nothing ? 0 : w.parts[f.part]!.text.trim(), Number(f.from.toFixed(4))]);
  };
  test.each<[string, string, string[], string[], (string | number)[][] | RegExp]>([
    ["a small answer beside a huge one", "0–50000", ["Area | Days × Days", "**Fee** | the higher of Area and 0"], ["0.4 | 0.16", "0 | 0"], [["Area", 0]]],
    ["the same with whole numbers", "0–100000", ["**Fee** | the higher of (Days × Days) and 0"], ["1 | 1", "0 | 0"], [["Days × Days", 0]]],
    ["a border beside huge numbers", "999999990–1000000010", ["**Fee** | the lower of Days and 1000000000"], ["999999995 | 999999995", "1000000005 | 1000000000"], [["Days", 999999990], ["1000000000", 1000000000]]],
    ["terms that cancel in a row above", "0–12", ["Low | Days × 0.1", "Up | Low − 0.3", "**Fee** | the lower of Up and (Days / 10 − 0.3)"], ["8 | 0.5"], [["Up", 0]]],
    ["terms that cancel, and what is left made larger", "0–12", ["Low | Days × 0.1 − 0.3", "Up | Low × 1000000", "**Fee** | the lower of Up and ((Days / 10 − 0.3) × 1000000)"], ["8 | 500000"], [["Up", 0]]],
    ["terms that cancel, and what is left divided by little", "0–12", ["Low | Days × 0.1 − 0.3", "Up | Low / 0.000001", "**Fee** | the lower of Up and ((Days / 10 − 0.3) / 0.000001)"], ["8 | 500000"], [["Up", 0]]],
    ["what is left of two equal terms is 0", "0–20", ["**Fee** | the higher of (Days × 0.7 / 7 − Days × 0.1) and (10 − Days)"], ["4 | 6", "20 | 0"], [["10 − Days", 0], [0, 10]]],
    ["a row rounded to 12 digits beside a sum that is not", "0–12", ["Part | Days / 7", "**Fee** | the higher of Part and (Days / 14 × 2)"], ["7 | 1", "12 | 1.71"], [["Part", 0]]],
    ["a row that is rounded down has no noise left", "10–20", ["Half | Days × 30000000000, rounded down", "**Fee** | the higher of Half and (Half + 1)"], ["10 | 300000000001"], [["Half + 1", 10]]],
  ])("%s", (_, range, rows, examples, want) => {
    expect(named(block([`Days | ${range}`, ...rows], "Days | Fee", examples))).toEqual(want as never);
  });
});

test("a part ends where it first stops deciding, also where its line meets the answer once more before the next stop", () => {
  // The stops are 500 apart. «Days» ends at 5020, and at 5062.5, an eighth of the way, it is the answer at one point.
  const w = read(block(["Days | 0–200000", "Cap | 55220", "Drop | 10", "**Fee** | the higher of (the lower of Days and (Cap − Drop × Days)) and (10 × Days − 45562.5)"], "Days | Cap | Drop | Fee", ["3000 | | | 3000", "5000 | | 10.1 | 4720", "5000 | 54900 | | 4900"]));
  expect("faults" in w ? w.faults.map((f) => f.en) : w.sets[0]!.fields.map((f) => Math.round(f.from * 100) / 100)).toEqual([0, 5020]);
});

/** The number that each fault of this kind says is not told from the rule's own. */
const REASON = /^the row «(.+?)» has the number (.+), and no example shows that it is not (.+): write one where that changes the answer$/;
const GRUNN = /^raden «(.+?)» har tallet (.+), og ingen av eksemplene viser at det ikke er (.+): skriv et der det endrer svaret$/;
describe("a number that no example shows", () => {
  const others = (rows: string[], examples: string[], head = "Days | Fee", language: "en" | "no" = "en") =>
    faults(block(rows, head, examples), language).map((f) => {
      const [en, no] = [REASON.exec(plain(f.en)), GRUNN.exec(plain(f.no))];
      return en && no && en.slice(1).join() === no.slice(1).join() ? `${en[2]}: ${en[3]}` : f.en;
    });
  const CAP = ["Days | 0–20", "**Fee** | the lower of $3 × Days and $40"];
  const FLOOR = ["Days | 0–20", "**Fee** | $3 × Days, at least $9"];
  const BETWEEN = ["Days | 0–1000", "Rate | $2", "Start | $4", "Least | $6", "**Fee** | the higher of (Rate × Days) and (the lower of (Start × Days) and Least)"];
  const ZERO = ["Days | 0–2000", "Cap | $25", "**Fee** | (the lower of Cap and ($3 × Days)) + ($5 × Days)"];
  const OWN = ["Days | 0–20", "Rate | $4", "**Fee** | Rate × Days"];
  const SHARED = ["Days | 0–60", "People | 0", "**Fee** | Days / People"];
  const EDGE = ["Days | 0–20", "Edge | 5", "Low | the lower of Days and Edge", "High | the higher of Days / 2 and Edge", "**Fee** | Days × 3"];
  test.each(([
    ["a price", ["Days | 0–20", "**Fee** | $3 × Days"], ["5 | $15"], []],
    ["a price, multiplied by 0", ["Days | 0–20", "**Fee** | $3 × Days"], ["0 | $0"], ["$3: $4"]],
    ["a price that the answer rounds away", ["Days | 0–20", "**Fee** | $0.105 × Days"], ["2 | $0.21"], ["$0.105: $0.106"]],
    ["the same, with one decimal more", ["Days | 0–20", "**Fee** | $0.105 × Days"], ["2 | $0.210"], []],
    ["a cap, with none near it", CAP, ["5 | $15"], ["$40: $41"]],
    ["a cap, and the last day under it", CAP, ["13 | $39"], ["$40: $41"]],
    ["a cap, and the first day over it", CAP, ["5 | $15", "14 | $40"], []],
    ["a floor, with none near it", FLOOR, ["5 | $15"], ["$9: $10"]],
    ["a floor, where one more is seen and not used", FLOOR, ["3.1 | $9.30"], ["$9: $8"]],
    ["a floor that is used", FLOOR, ["5 | $15", "2 | $9"], []],
    ["one more and one less are both seen, and neither uses it", EDGE, ["4.5 | 4.5 | | 13.5", "10.6 | | 5.3 | 31.8"], ["5: 5.1"], "Days | Low | High | Fee"],
    ["a rounding", ["Days | 0–500", "**Fee** | 7.5 % × Days, rounded down"], ["100 | 7", "150 | 11"], ["7.5 %: 7.6 %"]],
    ["a rounding that tells", ["Days | 0–500", "**Fee** | 7.5 % × Days, rounded down"], ["100 | 7", "160 | 12"], []],
    ["a cap under a rounding", ["Days | 0–60", "**Fee** | (the lower of Days and 25) / 10, rounded down"], ["10 | 1", "20 | 2", "43 | 2"], ["25: 26"]],
    ["a floor under a rounding", ["Days | 0–60", "**Fee** | Days, at least 2.5, rounded down"], ["0 | 2", "3 | 3"], ["2.5: 2.6"]],
    ["a floor that the answer, rounded, just reaches", ["Days | 0–70", "**Fee** | Days / 10, rounded down, at least 2, rounded down"], ["29 | 2", "45 | 4"], []],
    ["a floor that the answer is equal to before the rounding", ["Days | 0–20", "**Fee** | Days / 2, at least 5, rounded down"], ["10 | 5", "16 | 8"], []],
    ["a cap between two stops alone", BETWEEN, ["100 | $200", "1 | $4"], ["$6: $7"]],
    ["the same, with an example there", BETWEEN, ["100 | $200", "1 | $4", "2 | $6"], []],
    ["a small amount in a large answer", ["Days | 0–90000000", "**Fee** | Days × $0.05 + $0.10"], ["60000000 | $3000000.10", "80000000 | $4000000.10"], []],
    ["a price that is multiplied by 0, and capped", ZERO, ["1334 | $6695", "0 | $0"], ["$3: $4"]],
    ["the same, with an example under the cap", ZERO, ["1334 | $6695", "5 | $40"], []],
    ["a price that every example has its own of", OWN, ["5 | $3 | $15", "6 | $5 | $30"], ["$4: $5"], "Days | Rate | Fee"],
    ["a price that one example has its own of", OWN, ["5 | $3 | $15", "6 | | $24"], [], "Days | Rate | Fee"],
    ["a divisor of 0 that every example replaces", SHARED, ["10 | 2 | 5", "12 | 4 | 3"], ["0: 1"], "Days | People | Fee"],
    ["two equal numbers in one row", ["Days | 0–20", "**Fee** | $2 × Days + $2"], ["0 | $2"], ["$2: $3"]],
    ["two equal numbers, both shown", ["Days | 0–20", "**Fee** | $2 × Days + $2"], ["5 | $12"], []],
    ["a 0", ["Days | 0–20", "**Fee** | $3 × Days − $10, at least 0"], ["5 | $5"], ["0: 1"]],
    ["a 0 that is used", ["Days | 0–20", "**Fee** | $3 × Days − $10, at least 0"], ["5 | $5", "2 | $0"], []],
    ["a 0 that shows moved by 2 % of the largest answer", ["Days | 0–20000", "**Fee** | (Days + 0) / 100, rounded down"], ["19998 | 199"], []],
    ["a number that nothing uses", ["Days | 0–20", "Tax | 7", "**Fee** | Days × 2"], ["5 | 10"], ["7: 8"]],
    ["a number that only another row shows", ["Days | 0–70", "Low | the lower of Days and 5", "**Fee** | Low / 4, rounded down"], ["20 | | 1", "3 | | 0"], ["5: 6"], "Days | Low | Fee"],
    ["the same, with that row in an example", ["Days | 0–70", "Low | the lower of Days and 5", "**Fee** | Low / 4, rounded down"], ["20 | | 1", "3 | | 0", "38 | 5 | 1"], [], "Days | Low | Fee"],
    ["a cap that shows with an example's own price alone", ["Days | 0–20", "Rate | $1", "**Fee** | the lower of Rate × Days and $40"], ["5 | | $5", "15 | $4 | $40"], [], "Days | Rate | Fee"],
    ["a divisor that one less would make 0, where another decides", ["Days | 0–20", "**Fee** | the lower of Days / 2 and (10 % / 1 %)"], ["12 | 6"], ["10 %: 11 %", "1 %: 1.02 %"]],
    ["a number below 0", ["Days | 0–20", "**Fee** | Days + (−5), at least −4"], ["9 | 4"], ["−4: −3"]],
  ] as [what: string, rows: string[], examples: string[], want: string[], head?: string][]).map(([what, rows, examples, want, head]) => ({ what, rows, examples, want, head })))("$what", ({ rows, examples, want, head }) => {
    expect(others(rows, examples, head)).toEqual(want);
  });
  test.each<[string, string[], string[]]>([
    ["Loaves × 0.10 % + 40 %", ["4 | 0.40", "10 | 0.41"], ["0.10 %: 0.11 %"]],
    ["Loaves × 0.08 % + 40 %", ["4 | 0.40", "10 | 0.41"], ["0.08 %: 0.09 %"]],
    ["Loaves × 0.10 % + 40 %", ["4 | 0.4040", "10 | 0.41"], []],
    ["Loaves × 0.10 % + 40 %", ["4 | 40.4 %", "10 | 41 %"], []],
    // One example with % makes the row one: the plain one tells no more for that.
    ["Loaves × 0.10 % + 40 %", ["0 | 40 %", "10 | 0.41"], ["0.10 %: 0.11 %"]],
    // With no decimals written an example is exact.
    ["Loaves × 0.10 % + 100 %", ["0 | 1"], ["0.10 %: 0.11 %"]],
  ])("a percentage whose examples are written plain, %s with %j: an example notices when it is no longer right as written", (sum, examples, want) => {
    expect(others(["Loaves | 0–12", `**Total** | ${sum}`], examples, "Loaves | Total")).toEqual(want);
  });
  test("any other number notices at the decimals its row is shown with", () => {
    for (const rate of ["0.55", "0.64"]) expect(others(["Loaves | 0–12", `**Total** | Loaves × ${rate}`], ["1 | 0.6"], "Loaves | Total")).toEqual([]);
    // The number that is tried has no noise of its own: 0.0006 less 0.0001 is a half, and rounds to 0.001.
    expect(others(["Days | 0–12", "**Fee** | the lower of Days × $20.5 and $0.0006"], ["3 | $0.001"])).toEqual(["$20.5: $20.60", "$0.0006: $0.0007"]);
    expect(others(["Days | 0–12", "Cap | $0.0006", "**Fee** | the lower of Days × $20.5 and Cap"], ["3 | $0.001"])).toEqual(["$0.0006: $0.0007", "$20.5: $20.60"]);
  });
  test("a 0 moves by 2 % of the examples' largest value, or by 0.02 where all are below 1", () => {
    expect(others(["Days | 0–20", "**Fee** | Days × 0.001 − 0.01, at least 0"], ["20 | 0.0100", "19 | 0.009"])).toEqual([]);
    expect(others(["Days | 0–2000", "**Fee** | Days × 0.001 − 0.01, at least 0"], ["1500 | 1.49"])).toEqual(["0: 1"]);
  });
  test("a stop where a row divides by zero does not decide how exact it is", () => {
    expect(faults(block(["Days | 0–20", "**Fee** | 0.01 / Days"], "Days | Fee", ["3 | 0.005"])).map((f) => f.en)).toEqual(["the example «E0x» says «Fee» is 0.005, and the rule gives 0.0033"]);
  });
  test("when the rule's own divisor is 0 and an example uses it, that is what is told", () => {
    expect(faults(block(SHARED, "Days | People | Fee", ["10 | 2 | 5", "12 | | 3"])).map((f) => f.en)).toEqual([expect.stringContaining("«Fee» divides by zero")]);
  });
  test("where no number has a decimal sign, the second is written with the language's", () => {
    const rows = ["Days | 0–20", "**Fee** | the lower of Days / 2 and (10 % / 1 %)"];
    expect([others(rows, ["12 | 6"], "Days | Fee", "en")[1], others(rows, ["12 | 6"], "Days | Fee", "no")[1]]).toEqual(["1 %: 1.02 %", "1 %: 1,02 %"]);
  });
  test("the second number is written as the first, and can be read where it stands", () => {
    const cap = (most: string, five = "15 kr", language: "en" | "no" = "no") => others(["Dager | 0–20", `**Gebyr** | det laveste av 3 kr × Dager og ${most}`], [`5 | ${five}`], "Dager | Gebyr", language);
    expect([cap("999 kr"), cap("84 300 kr"), cap("kr 40", "kr 15"), cap("40,5 kr"), cap("40,95 kr"), cap("1.500,5 kr")]).toEqual([["999 kr: 1000 kr"], ["84 300 kr: 84 301 kr"], ["kr 40: kr 41"], ["40,5 kr: 40,60 kr"], ["40,95 kr: 40,96 kr"], ["1.500,5 kr: 1.500,60 kr"]]);
    // Two per cent more than 1.2 has three decimals: with a 0 after them it is no thousand.
    const edge = ["Days | 0–20", "Edge | 1.2", "Low | the lower of Days and Edge", "High | the higher of Days / 2 and Edge", "**Fee** | Days × 3"];
    expect(others(edge, ["1.15 | 1.15 | | 3.45", "2.5 | | 1.25 | 7.5"], "Days | Low | High | Fee")).toEqual(["1.2: 1.2240"]);
  });

  test("put in its place, the number that the reason names gives every example the answer it had", () => {
    let seed = 0;
    const upTo = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const names = ["Days", "Rate", "Low", "Fee"];
    const wrong: string[] = [];
    const seen = { drawn: 0, more: 0, less: 0, share: 0, zero: 0, percent: 0 };
    for (let k = 0; k < 400; k++) {
      seed = 11 + k * 7919;
      const long = [12, 40, 60, 500][upTo(4)]!;
      const few = () => `${upTo([long, 30, 9][upTo(3)]!) + 1}`;
      const small = () => [`${(upTo(400) + 1) / 100}`, `0.00${upTo(9) + 1}`, few(), `${upTo(90) + 1} %`, "0"][upTo(5)]!;
      const line = () => [`Days × ${small()}`, "Rate × Days", "Rate × Days", `Days / ${few()}`, `Days × ${few()} + ${few()}`, few(), "Days"][upTo(7)]!;
      const choice = () => `the ${["lower", "higher"][upTo(2)]} of ${line()} and ${few()}`;
      const end = () => ["", "", `, at least ${few()}`, ", rounded down", ", at least 0"][upTo(5)]!;
      const texts = [few(), (upTo(2) ? choice() : line()) + end(), [`Low / ${few()}`, `the lower of Low and ${few()}`, `(the lower of Low and ${few()}) / ${few()}`, `Low + ${few()}`][upTo(4)]! + end()];
      const sums = (rows: string[]) => rows.map((t, i) => {
        const s = parseSum(t, names, i + 1);
        numbersIn(s).forEach((n) => settleNumber(n, "."));
        return s;
      });
      const [mine, xs] = [sums(texts), [0, 1].map(() => upTo(long * 10 + 1) / 10)];
      // A reason says which number by its text.
      if (mine.some((s) => new Set(numbersIn(s).map((n) => n.text)).size < numbersIn(s).length)) continue;
      const fee = (list: typeof mine, x: number) => {
        const v = [x];
        for (const s of list) v.push(sumWorth(s, { values: v, off: [] })[0]);
        return v[3]!;
      };
      // Half goes up: `toFixed` takes 44.165 for a little less.
      const text = (v: number, d: number) => (Math.floor(v * 10 ** d + 0.5 + 1e-6) / 10 ** d).toFixed(d).replace(/^-?[1-9]\d{0,2}\.\d{3}$/, "$&0");
      const w = 2 + upTo(3);
      const md = block([`Days | 0–${long}`, ...texts.map((t, i) => `${i === 2 ? "**Fee**" : names[i + 1]} | ${t}`)], "Days | Fee", xs.map((x) => `${x} | ${text(fee(mine, x), w)}`));
      const found = faults(md).filter((f) => !/more than 12 times/.test(f.en));
      if (found.length === 0) seen.drawn++;
      for (const f of found) {
        const m = REASON.exec(plain(f.en));
        if (!m) {
          wrong.push(`${f.en}\n${md}`);
          continue;
        }
        const [, , from, to] = m;
        const at = f.row! - 1;
        const changed = sums(texts.map((t, i) => (i === at ? t.replace(new RegExp(`(?<![\\d.])${from!.replace(".", "\\.")}(?![\\d.]| %)`), to!.startsWith("−") ? `(${to})` : to!) : t).replace(/at least \(−(\d+)\)/, "at least −$1")));
        const by = numbersIn(changed[at]!).reduce((sum, n) => sum + n.value, 0) - numbersIn(mine[at]!).reduce((sum, n) => sum + n.value, 0);
        if (Math.abs(by) < 1e-12) wrong.push(`the same number: ${f.en}\n${md}`);
        if (xs.some((x) => text(fee(mine, x), w) !== text(fee(changed, x), w))) wrong.push(`an answer changes: ${f.en}\n${md}`);
        const whole = !from!.includes(".");
        seen[by < 0 ? "less" : whole && to!.includes(".") ? "share" : "more"]++;
        if (from === "0") seen.zero++;
        if (from!.includes("%")) seen.percent++;
      }
    }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(Object.entries(seen).filter(([name, n]) => name !== "share" && n < 5)).toEqual([]);
  });

  /** A rule with `n` numbers beside the slider, that 12 examples with a rate of their own try. */
  const large = (n: number) => {
    const per = 19;
    const rows = Array.from({ length: Math.ceil((n - 1) / per) }, (_, i) => `R${i}x | ${i ? `R${i - 1}x` : "Rate × Days"}${" + 1".repeat(Math.min(per, n - 1 - i * per))}`);
    return block(["Days | 0–400", "Rate | $2", ...rows, `**Fee** | R${rows.length - 1}x`].map((r) => r.replaceAll("+ 1", "+ $1")), "Days | Rate | Fee", Array.from({ length: 12 }, (_, i) => `${i + 1} | ${i ? `$${i + 2}` : ""} | $${(i + 1) * (i + 2) + n - 1}`));
  };
  test("100 numbers in a rule are read, and 101 are too many", () => {
    expect(faults(large(100)).map((f) => f.en)).toEqual([]);
    expect(faults(large(101)).map((f) => [f.en, f.no, f.row])).toEqual([["has 101 numbers in its rule, and at most 100 are drawn", "har 101 tall i regelen, og høyst 100 blir tegnet", undefined]]);
  });
});
