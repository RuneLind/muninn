import { describe, expect, test } from "bun:test";
import { componentBlocks, parseBlocks, type TableBlock } from "./markdown-ast.ts";
import { chartTable, readChart } from "./chart-block.ts";
import { readerCellText } from "../web/web-format.ts";
import { questionPackage, readQuestionTable } from "./question-table.ts";
import { packageView, type QuestionPackage } from "./question-package.ts";

// Invented cards only. The cells that are no price, each with the writer's
// finding for it: `src/wiki/writing-checks.test.ts`.

/** A card with every row ticked by A, or null when its table is no package. */
function pkg(head: string, rows: readonly string[]): QuestionPackage | null {
  const md = [head, head.replace(/[^|]+/g, "---"), ...rows].join("\n");
  const children = componentBlocks(parseBlocks(`<Question id="O1">\n\n${md}\n\n</Question>\n`), "Question")[0]!.children;
  const read = readQuestionTable(children, ["A", "B"], readerCellText);
  return read?.kind === "package" ? questionPackage(read, "A", readerCellText) : null;
}
const one = (cell: string) => pkg("| Part | Price | A | B |", [`| Spade | ${cell} | ✓ | |`]);
const sum = (p: QuestionPackage) => packageView(p, { choice: "A", body: "" }, "en").price;

/** Each form with its low and high end, and its sum when it is printed another way. */
const ACCEPTED: [cell: string, lo: number, hi: number, shown?: string][] = [
  ["$30", 30, 30], ["$0", 0, 0], ["$1200", 1200, 1200], ["$1 200", 1200, 1200, "$1\u00a0200"], ["$1,200", 1200, 1200], ["$1,234,567", 1234567, 1234567], ["$1,200.50", 1200.5, 1200.5, "$1,200.50"],
  ["$0.25", 0.25, 0.25], ["$0,5", 0.5, 0.5], ["€5.5", 5.5, 5.5], ["£1,200.5", 1200.5, 1200.5], ["$123456789012", 123456789012, 123456789012],
  ["1200 kr", 1200, 1200], ["1 200 kr", 1200, 1200], ["1\u00a0200\u00a0kr", 1200, 1200], ["1\u202f200 kr", 1200, 1200], ["12 345 678 kr", 12345678, 12345678], ["1 200,50 kr", 1200.5, 1200.5], ["0,5 kr", 0.5, 0.5], ["2.25 kr", 2.25, 2.25],
  ["30 NOK", 30, 30], ["30 SEK", 30, 30], ["30 DKK", 30, 30], ["30 USD", 30, 30], ["30 EUR", 30, 30], ["30 GBP", 30, 30], ["30kr", 30, 30], ["30USD", 30, 30],
  ["$30–80", 30, 80], ["$30–$80", 30, 80, "$30–80"], ["$30 – 80", 30, 80, "$30–80"], ["$30 – $80", 30, 80, "$30–80"], ["$30–30", 30, 30, "$30"], ["$900–1,200", 900, 1200], ["$1.50–2", 1.5, 2, "$1.50–2.00"],
  ["1 200–1 500 kr", 1200, 1500], ["0,5–1 kr", 0.5, 1, "0,5–1,0 kr"], ["30–80 USD", 30, 80], ["30 – 80 USD", 30, 80, "30–80 USD"],
  ["~$30", 30, 30], ["~ $30", 30, 30, "~$30"], ["ca. 30 kr", 30, 30, "~30 kr"], ["ca.30 kr", 30, 30, "~30 kr"], ["~$30–80", 30, 80],
  ["$5/month", 5, 5], ["30 kr/mnd", 30, 30], ["$5/mo", 5, 5], ["$5/year", 5, 5], ["$5/yr", 5, 5], ["30 kr/år", 30, 30], ["$5/week", 5, 5], ["30 kr/uke", 30, 30], ["ca. 1 200–1 500 kr/måned", 1200, 1500, "~1 200–1 500 kr/måned"],
  ["**$30**", 30, 30, "$30"], ["*30 kr*", 30, 30, "30 kr"], ["`$30`", 30, 30, "$30"], ["**`$30`**", 30, 30, "$30"], ["***$30***", 30, 30, "$30"], ["_$30_", 30, 30, "$30"],
  ["123 456 789 012 kr", 123456789012, 123456789012], ["$123,456,789,012.25", 123456789012.25, 123456789012.25], ["$1–999", 1, 999], ["$0–5,000", 0, 5000], ["$0.5–499", 0.5, 499, "$0.5–499.0"],
];

describe("what a price can look like", () => {
  test("each form: its two ends, and a sum written the same way", () => {
    for (const [cell, lo, hi, shown = cell] of ACCEPTED) {
      const p = one(cell);
      expect([cell, p && [p.rows[0]!.lo, p.rows[0]!.hi, p.rows[0]!.about]]).toEqual([cell, [lo, hi, /^(?:~|ca\.)/.test(cell)]]);
      expect([cell, sum(p!).replace(/\u00a0/g, " ")]).toEqual([cell, shown.replace(/\u00a0|\u202f/g, " ").replace(/(\d)(kr|USD)$/, "$1 $2")]);
    }
  });
  test("the cost chart reads the same ends and currency, but for a word with no space before it", () => {
    const CODES: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP" };
    const unread: string[] = [];
    for (const [cell, lo, hi] of ACCEPTED) {
      const table = parseBlocks(`| Part | Price |\n|---|---|\n| Spade | ${cell} |`)[0] as TableBlock;
      const { model } = readChart("range", { value: "Price" }, chartTable(table, readerCellText));
      if (model?.kind !== "range") {
        unread.push(cell);
        continue;
      }
      const { before, after } = one(cell)!.price;
      const { value } = model.rows[0]!;
      const currency = CODES[before] ?? after.replace(/\/.*$/, "").trim();
      expect([cell, value.lo, value.hi, value.currency]).toEqual([cell, lo, hi, currency]);
    }
    expect(unread).toEqual(["30kr", "30USD"]);
  });
});

describe("what is no price, no count and no tick", () => {
  test("a range in shorthand, with a low end over 0 a thousandth of the high one or less", () => {
    for (const cell of ["10–15 000 kr", "$10–15,000", "1–2 000 kr", "10–15000 kr", "$1–1000", "$0.5–500", "1,5–2 000 kr", "~$10–$15,000"]) expect([cell, one(cell)]).toEqual([cell, null]);
  });
  test("a price for one of something: any tail but a period's", () => {
    const TAILS = ["hour", "time", "dag", "day", "meter", "license", "run", "stykk", "item", "ea", "Stk", "stk", "pc", "pcs", "piece", "each", "unit", "person", "months", "monthly", "moon", "Month", "MND", "uker", "years", "yard", "kr", "a"];
    for (const tail of TAILS) for (const cell of [`$100/${tail}`, `900 kr/${tail}`, `$1–2/${tail}`]) expect([cell, one(cell)]).toEqual([cell, null]);
  });
  test("more than twelve digits, however they are grouped", () => {
    for (const cell of ["1 234 567 890 123 kr", "$1,234,567,890,123", "$1 234 567 890 123", "$1234567890123"]) expect([cell, one(cell)]).toEqual([cell, null]);
  });
  // Markup that is not around the whole value, or shows less than it holds.
  const hidden = (v: string) => [`[${v}](https://example.com)`, `[${v}](notes.md)`, `<https://example.com> ${v}`, `\x00WIKIPAGELINK0\x00`, `~~${v}~~`, `**~~${v}~~**`, `${v} ~~9~~`, `**${v}** ~~9~~`, `![${v}](x.png)`, `${v}[^1]`, `${v}<sup>1</sup>`, `<del>${v}</del>`, `${v} https://example.com`, `<Pill>${v}</Pill>`, `[](https://example.com)${v}`];
  test("a price or a count with a link, struck text, an image or a tag", () => {
    for (const cell of hidden("$30")) expect([cell, one(cell)]).toEqual([cell, null]);
    const count = (cell: string) => pkg("| Part | Price | Holes | A | B |", [`| Spade | $5 | ${cell} | ✓ | |`])!.counts.length;
    for (const cell of ["6", "**6**", "`6`", "*6*"]) expect([cell, count(cell)]).toEqual([cell, 1]);
    for (const cell of hidden("6")) expect([cell, count(cell)]).toEqual([cell, 0]);
  });
  test("a ✓ with the same", () => {
    const ticked = (cell: string) => pkg("| Part | Price | A | B |", [`| Spade | $5 | ${cell} | |`])?.answers[0]!.rows.length ?? null;
    for (const cell of ["✓", "**✓**", "`✓`", "*✓*"]) expect([cell, ticked(cell)]).toEqual([cell, 1]);
    for (const cell of [...hidden("✓"), "[](https://example.com)"]) expect([cell, ticked(cell)]).toEqual([cell, null]);
  });
});

describe("random tables, made from known numbers", () => {
  // A fixed seed (mulberry32), so a red run is the same run again.
  let seed = 20261224;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const upTo = (n: number) => Math.floor(random() * n);
  const pick = <T>(of: readonly T[]): T => of[upTo(of.length)]!;
  /** Cents as an amount. */
  const written = (cents: number, decimals: number, mark: string, group: string) =>
    String(Math.floor(cents / 100)).replace(/\B(?=(?:\d{3})+$)/g, group) + (decimals ? mark + String(cents % 100).padStart(2, "0").slice(0, decimals) : "");
  const REFUSED = ["", "TBD", "1.200 kr", "1,500 kr", "$1.200", "$30-80", "$80–30", "kr 200", "10k", "6 each", "$5 USD", "-5 kr", "1.200,50 kr", "¥5", "[$5](https://example.com)", "~~$5~~", "$5[^1]", "10–15 000 kr", "$10–15,000", "1–2000 kr"];

  test("the sum is the Price column's, and a cell that is no price leaves no package", () => {
    let packages = 0;
    for (let n = 0; n < 600; n++) {
      const sign = pick(["$", "€", "£", ""]);
      const word = sign ? "" : pick(["kr", "NOK", "USD"]);
      const tail = pick(["", "", "/month"]);
      const [mark, group] = pick([[".", ""], [",", ""], [".", " "], [",", " "], ...(sign ? [[".", ","]] : [])] as [string, string][]);
      const decimals = upTo(3);
      const print = (lo: number, hi: number, d = decimals) => {
        const [a, b] = [lo, hi].map((c) => written(c, d, mark, group));
        return `${sign}${a === b ? a : `${a}–${b}`}${word && ` ${word}`}${tail}`;
      };
      const step = 10 ** (2 - decimals);
      const rows = Array.from({ length: 1 + upTo(5) }, () => {
        const lo = upTo(pick([900, 90_000, 300_000_00])) * step;
        const hi = lo + (random() < 0.5 ? 0 : upTo(5000) * step);
        // A low end this far under the high one is how a shorthand looks.
        return { lo: lo > 0 && lo * 1000 <= hi ? hi : lo, hi, on: random() < 0.7 };
      });
      const lines = rows.map((r, i) => `| Part ${i} | ${pick(["3 days", "red", "x"])} | ${print(r.lo, r.hi)} | ${pick(["9", "1,5", ""])} | ${r.on ? "✓" : ""} | |`);
      if (random() < 0.4) lines.push(`| **Total** | $1 | ${pick(["1.200 kr", "$99", "0,5 kr", ""])} | 4 | ✓ | |`);
      const HEAD = `| Part | Note | ${pick(["Price", "**Cost**", "Pris", "KOSTNAD"])} | Weight | A | B |`;
      const p = pkg(HEAD, lines);
      const [lo, hi] = [rows, rows].map((all, k) => all.filter((r) => r.on).reduce((s, r) => s + (k ? r.hi : r.lo), 0)) as [number, number];
      // Fractions on both ends or neither, and thousands apart only where a price has them so.
      const apart = group !== "" && rows.some((r) => r.hi >= 100_000);
      const want = print(lo, hi, lo % 100 || hi % 100 ? decimals : 0);
      expect([lines, p && sum(p).replace(/\u00a0/g, " ")]).toEqual([lines, apart ? want : want.replace(/(?<=\d)[ ,](?=\d{3})/g, "")]);
      packages++;
      const bad = pick(REFUSED);
      const at = upTo(rows.length);
      const cells = lines[at]!.split("|");
      cells[3] = ` ${bad} `;
      expect([bad, pkg(HEAD, lines.with(at, cells.join("|")))]).toEqual([bad, null]);
      // One change that puts the sum in doubt, anywhere in the table.
      const put = (column: number, cell: string) => lines.with(at, lines[at]!.split("|").with(column, ` ${cell} `).join("|"));
      const total = pick(["Total", "Sum:", "Totalt", "Subtotal (A)", "**Delsum**:", "I alt", "Til sammen", "All", "everything", "Total A", "The total", "Totalpris", "= Sum", "Begge"]);
      const doubts: Record<string, [string, string[]]> = {
        "other money": [HEAD, put(2, pick(["$7", "50 kr", "saves €5 a year"]))],
        "another heading": [HEAD.replace("Note", pick(["Unit price", "Fee (kr)", "Enhetspris", "Cost", "Freight, USD", "Price each"])), lines],
        "a plain total": [HEAD, [...lines.slice(0, rows.length), `| ${total} | | ${print(lo, hi)} | | | |`, `| Last | | ${print(lo, hi)} | | | |`]],
        "a foreign mark": [HEAD, put(pick([5, 6]), pick(["–", "x", "✅", "✔️", "ja", "no", "~~✓~~", "[✓](https://example.com)"]))],
        "a sum under an answer": [HEAD, [...lines.slice(0, rows.length), `| **Total** | | | | ${print(lo, hi)} | |`]],
      };
      for (const [what, [head, all]] of Object.entries(doubts)) expect([what, all, pkg(head, all)]).toEqual([what, all, null]);
    }
    expect(packages).toBe(600);
  });
});
