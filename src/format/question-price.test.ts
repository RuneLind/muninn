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
  ["$5/month", 5, 5], ["30 kr/mnd", 30, 30], ["ca. 1 200–1 500 kr/måned", 1200, 1500, "~1 200–1 500 kr/måned"],
  ["**$30**", 30, 30, "$30"], ["*30 kr*", 30, 30, "30 kr"], ["[$30](https://example.com)", 30, 30, "$30"], ["`$30`", 30, 30, "$30"],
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
  const REFUSED = ["", "TBD", "1.200 kr", "1,500 kr", "$1.200", "$30-80", "$80–30", "kr 200", "10k", "6 each", "$5 USD", "-5 kr", "1.200,50 kr", "¥5"];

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
        return { lo, hi: lo + (random() < 0.5 ? 0 : upTo(5000) * step), on: random() < 0.7 };
      });
      const lines = rows.map((r, i) => `| Part ${i} | ${pick(["$7", "50 kr", "x"])} | ${print(r.lo, r.hi)} | ${pick(["$9", "1,500 kr", "3"])} | ${r.on ? "✓" : ""} | |`);
      if (random() < 0.4) lines.push(`| **Total** | $1 | ${pick(["1.200 kr", "$99", "0,5 kr", ""])} | 4 | ✓ | |`);
      const HEAD = `| Part | Freight | ${pick(["Price", "Cost (est.)", "Pris"])} | Fee | A | B |`;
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
    }
    expect(packages).toBe(600);
  });
});
