import { describe, expect, test } from "bun:test";
import { componentBlocks, parseBlocks } from "./markdown-ast.ts";
import { readerCellText } from "../web/web-format.ts";
import { answerLabels, answerListAt, plain, readQuestionTable } from "./question-table.ts";

// Invented cards only.

const children = (body: string) => componentBlocks(parseBlocks(`<Question id="O1" choices="A|B">\n\n${body}\n\n</Question>\n`), "Question")[0]!.children;
const read = (body: string, choices = ["A", "B"]) => readQuestionTable(children(body), choices, readerCellText);
const table = (head: string, ...rows: string[]) => [head, head.replace(/[^|]+/g, "---"), ...rows].join("\n");

describe("which table is the answers'", () => {
  test("the first one with a column per answer, in any column order", () => {
    const r = read(`**Which?**\n\n${table("| Size | Weight |", "| 1 | 2 |")}\n\ntext\n\n${table("| What | B | Before | A |", "| Door | x | y | z |")}`)!;
    expect(r.kind).toBe("compare");
    expect(r.answers).toEqual([{ choice: "A", column: 3 }, { choice: "B", column: 1 }]);
    expect([r.what, r.before]).toEqual([0, 2]);
  });
  test("none when an answer has no column, there are no choices, or it is in a component", () => {
    const t = table("| What | A |", "| Door | x |");
    expect(read(t)).toBeNull();
    expect(read(table("| What | A | B |", "| Door | x | y |"), [])).toBeNull();
    expect(read(`<Fold title="More">\n\n${table("| What | A | B |", "| Door | x | y |")}\n\n</Fold>`)).toBeNull();
  });
  test("a row with more cells than headings: none, and no later table steps in", () => {
    const good = table("| What | A | B |", "| Door | x | y |");
    expect(read(table("| What | A | B |", "| Door | x | y | z |"))).toBeNull();
    expect(read(table("| What | A | B |", "| Door | x\\|w | y |"))).toBeNull();
    expect(read(`${table("| What | A | B |", "| Door | x | y | z |")}\n\ntext\n\n${good}`)).toBeNull();
    // A row that is one short is only an empty last cell.
    expect(read(table("| What | A | B |", "| Door | x |"))?.kind).toBe("compare");
  });
  test("the four names of the state before, and an answer in the first column", () => {
    for (const name of ["Before", "Today", "Før", "I dag", "**before**"]) expect(read(table(`| What | ${name} | A | B |`, "| 1 | 2 | 3 | 4 |"))?.before).toBe(1);
    expect(read(table("| What | Later | A | B |", "| 1 | 2 | 3 | 4 |"))?.before).toBe(-1);
    expect(read(table("| A | B |", "| 1 | 2 |"))).toMatchObject({ what: -1, before: -1 });
    expect(read(table("| Before | A | B |", "| 1 | 2 | 3 |"))).toMatchObject({ what: -1, before: 0 });
  });
});

describe("headings written twice", () => {
  const good = table("| What | A | B |", "| Door | x | y |");
  test("an answer's heading twice: none, and no later table steps in", () => {
    expect(read(table("| What | A | A | B |", "| Door | x | y | z |"))).toBeNull();
    expect(read(table("| What | A | B | **B** |", "| Door | x | y | z |"))).toBeNull();
    expect(read(`${table("| What | A | A | B |", "| Door | x | y | z |")}\n\ntext\n\n${good}`)).toBeNull();
  });
  test("two columns for the state before: none, in any place or spelling", () => {
    expect(read(table("| What | Before | Today | A | B |", "| 1 | 2 | 3 | 4 | 5 |"))).toBeNull();
    expect(read(table("| What | Before | A | B | before |", "| 1 | 2 | 3 | 4 | 5 |"))).toBeNull();
    expect(read(table("| Today | Before | A | B |", "| 1 | 2 | 3 | 4 |"))).toBeNull();
    expect(read(`${table("| What | Before | Today | A | B |", "| 1 | 2 | 3 | 4 | 5 |")}\n\ntext\n\n${good}`)).toBeNull();
  });
  test("an answer named like the state before is no second one, and other headings may repeat", () => {
    expect(read(table("| What | Before | Today | After |", "| 1 | 2 | 3 | 4 |"), ["Today", "After"])).toMatchObject({ before: 1 });
    expect(read(table("| What | A | B | Note | Note |", "| 1 | 2 | 3 | 4 | 5 |"))?.kind).toBe("compare");
  });
});

describe("package or compare", () => {
  const kind = (head: string, ...rows: string[]) => read(table(head, ...rows))?.kind;
  const H = "| Part | Price | A | B |";
  const TWO = ["| Spade | $20–30 | ✓ | ✓ |", "| Barrow | $60 | | ✓ |"];
  test("ticks, a price in every row, and a last row in bold that is what they add up to", () => {
    expect(kind(H, ...TWO, "| **Total** | $80–90 | | |")).toBe("package");
    // The name says nothing, only that it is bold; `~` may differ.
    for (const name of ["**I alt**", "__All of it__", "**Roof**", "***Sum***", "**[Total](https://example.com)**"]) expect([name, kind(H, ...TWO, `| ${name} | ~$80–$90 | | |`)]).toEqual([name, "package"]);
    for (const price of ["**$80–90**", "ca. $80–90", "$80.00–90"]) expect([price, kind(H, ...TWO, `| **Total** | ${price} | | |`)]).toEqual([price, "package"]);
  });
  test("compared as whole cents, low and high", () => {
    expect(kind(H, "| Spade | $0.1 | ✓ | |", "| Rake | $0.2 | | |", "| **Total** | $0.3 | | |")).toBe("package");
    expect(kind(H, "| Spade | $0.1 | ✓ | |", "| Rake | $0.2 | | |", "| **Total** | $0.31 | | |")).toBe("compare");
    for (const total of ["$81–90", "$79–90", "$80–91", "$80–89", "$80", "$90", "$80.01–90", "$80–90.01"]) expect([total, kind(H, ...TWO, `| **Total** | ${total} | | |`)]).toEqual([total, "compare"]);
    // A row may hide in a big sum: 12 digits and two decimals.
    expect(kind(H, "| Spade | $99,999,999,999.98 | ✓ | |", "| Rake | $0.01 | | |", "| **Total** | $99,999,999,999.99 | | |")).toBe("package");
    expect(kind(H, "| Spade | $99,999,999,999.98 | ✓ | |", "| Rake | $0.01 | | |", "| **Total** | $99,999,999,999.98 | | |")).toBe("compare");
  });
  test("no total: none at all, no bold name, only a part of it bold, not last, or more than one", () => {
    expect(kind(H, ...TWO)).toBe("compare");
    for (const name of ["Total", "*Total*", "Total **A**", "**Total** (max)", "**The** **total**", "<b>Total</b>", "TOTAL"]) expect([name, kind(H, ...TWO, `| ${name} | $80–90 | | |`)]).toEqual([name, "compare"]);
    expect(kind(H, ...TWO, "| **Total** | $80–90 | | |", "| Hoe | $0 | | |")).toBe("compare");
    expect(kind(H, ...TWO, "| **Subtotal** | $80–90 | | |", "| **Total** | $80–90 | | |")).toBe("compare");
    // Every name bold, or no other row: which one is the total?
    expect(kind(H, "| **Spade** | $5 | ✓ | |", "| **Total** | $5 | | |")).toBe("compare");
    expect(kind(H, "| **Total** | $5 | ✓ | |")).toBe("compare");
    expect(kind(H)).not.toBe("package"); // no rows
    // One bold name before an ordinary row is a row like the others.
    expect(kind(H, "| **Spade** | $5 | ✓ | |", "| Rake | $5 | | |", "| **Total** | $10 | | |")).toBe("package");
  });
  test("a total that is no price, or is not written as the rows", () => {
    for (const total of ["", "see below", "80–90", "$80-90", "€80–90", "80–90 USD", "$80–90/month", "$80,00–90,00 ", "~~$80–90~~", "[$80–90](https://example.com)"]) expect([total, kind(H, ...TWO.map((r) => r.replace("$60", "$60.00")), `| **Total** | ${total} | | |`)]).toEqual([total, "compare"]);
  });
  test("a total may look like a shorthand when the rows say it is none", () => {
    expect(kind(H, "| Spade | $0–5,000 | ✓ | |", "| Rake | $1 | | |", "| **Total** | $1–5,001 | | |")).toBe("package");
    expect(kind(H, "| Spade | 10–15 000 kr | ✓ | |", "| **Total** | 10–15 000 kr | | |")).toBe("compare");
  });
  test("everything else is compare", () => {
    expect(kind("| Part | A | B |", "| Spade | ✓ | ✓ |", "| **All** | | |")).toBe("compare");
    expect(kind(H, "| Spade | 20 | ✓ | ✓ |", "| **Total** | 20 | | |")).toBe("compare"); // no currency
    expect(kind(H, "| Spade | $20 | ✓ | ✓ |", "| Barrow | | | ✓ |", "| **Total** | $20 | | |")).toBe("compare"); // no price
    expect(kind(H, "| Spade | $20 | ✓ | yes |", "| **Total** | $20 | | |")).toBe("compare"); // a word
    expect(kind("| Price | A | B |", "| $20 | ✓ | ✓ |", "| **$20** | | |")).toBe("compare"); // the prices name the rows
  });
});

describe("the price column is the one with a price's name", () => {
  const at = (head: string, ...rows: string[]) => {
    const t = read(table(head, ...rows))!;
    return t.kind === "package" ? plain(t.table.headers[t.price]!) : t.kind;
  };
  test("one of four words, alone, in any case", () => {
    const rows = ["| Spade | $5 | ✓ | |", "| **Total** | $5 | | |"];
    for (const name of ["Price", "price", "COST", "Pris", "Kostnad", "**Cost**", "`Pris`"]) {
      expect([name, at(`| Part | ${name} | A | B |`, ...rows)]).toEqual([name, name]);
    }
    for (const name of ["Price (est.)", "Pris inkl. mva", "Price, about", "Cost/month", "Price each", "Pris per stk", "Cost (low)", "Price before", "Price:", "Prices left", "Prices", "Costs", "Priser", "Kostnader", "Costly", "Prisen", "Price2", "Price_a", "Fixed price", "Total cost", "Fee", "$", "", "`"]) {
      expect([name, at(`| Part | ${name} | A | B |`, ...rows)]).toEqual([name, "compare"]);
    }
  });
  test("a column with money and another name never stands in, before or after it", () => {
    for (const bad of ["900–1.200 kr", "$30-80", "", "under $40", "low"]) {
      for (const [head, one, two] of [["Price | Freight", bad, "$7"], ["Freight | Price", "$7", bad], ["Today | Price", "$7", bad]] as const) {
        expect(at(`| Part | ${head} | A | B |`, `| Spade | ${one} | ${two} | ✓ | |`, `| **Total** | ${one} | ${two} | | |`)).toBe("compare");
      }
    }
  });
  test("two such columns, and one that is the state before, an answer or the names", () => {
    const TOTAL = "| **Total** | $5 | $7 | | |";
    expect(at("| Part | Price | Cost | A | B |", "| Spade | $5 | $7 | ✓ | |", TOTAL)).toBe("compare");
    expect(at("| Part | Price | price | A | B |", "| Spade | $5 | $7 | ✓ | |", TOTAL)).toBe("compare");
    expect(at("| Part | Today | A | B |", "| Spade | $5 | ✓ | |", "| **Total** | $5 | | |")).toBe("compare");
    expect(at("| Price | Cost | A | B |", "| Spade | $5 | ✓ | |", "| **Total** | $5 | | |")).toBe("Cost");
    expect(read(table("| Part | Price | Cost |", "| Spade | ✓ | $5 |", "| **Total** | | $5 |"), ["Price"])).toMatchObject({ kind: "package", price: 2 });
  });
});

describe("one column with money", () => {
  const kind = (head: string, ...rows: string[]) => read(table(head, ...rows))?.kind;
  const TOTAL = "| **Total** | $10 | | | |";
  test("money in a cell of any other column, the state before too, but not in a name, an answer or the total", () => {
    for (const cell of ["$7", "saves $5 a year", "kr 200", "**5 kr**", "$**5**", "from 30 USD"]) {
      expect([cell, kind("| Part | Price | Note | A | B |", "| Spade | $5 | red | ✓ | |", `| Rake | $5 | ${cell} | | ✓ |`, TOTAL)]).toEqual([cell, "compare"]);
      expect([cell, kind("| Part | Today | Price | A | B |", `| Spade | ${cell} | $5 | ✓ | |`, "| **Total** | | $5 | | |")]).toEqual([cell, "compare"]);
    }
    for (const cell of ["5k steps", "10 sek", "paid in kroner", "1,5"]) {
      expect([cell, kind("| Part | Price | Note | A | B |", "| Spade | $5 | red | ✓ | |", `| Rake | $5 | ${cell} | | ✓ |`, TOTAL)]).toEqual([cell, "package"]);
    }
    expect(kind("| Part | Price | Note | A | B |", "| Spade under $9 | $5 | 3 days | ✓ | |", "| **Total** | $5 | $4 left | | |")).toBe("package");
  });
  test("a heading that names a currency, or holds a price's name or a word that ends in one", () => {
    for (const head of ["Fee (kr)", "USD", "Left, €", "Total price", "Price each", "price per piece", "Totalpris", "Enhetspris", "Fraktkostnad", "Low-cost", "Cost", "Pris/stk", "KR", "USD left", "Paid in nok", "Wait (sek)", "Fee, chf", "$ a week", "Fee ₹"]) {
      expect([head, kind(`| Part | Price | ${head} | A | B |`, "| Spade | $5 | 3 | ✓ | |", "| **Total** | $5 | 3 | | |")]).toEqual([head, "compare"]);
      expect([head, kind(`| Part | ${head} | Price | A | B |`, "| Spade | | $5 | ✓ | |", "| **Total** | | $5 | | |")]).toEqual([head, "compare"]);
    }
    // No word says that a price is for one: the total does.
    for (const head of ["Pricey", "Prisen", "Costumes", "Weight", "Krill", "Skr", "Kr2", "", "Costs", "Qty", "Hours", "Months", "Antall stk"]) expect([head, kind(`| Part | Price | ${head} | A | B |`, "| Spade | $5 | 3 | ✓ | |", "| **Total** | $5 | 3 | | |")]).toEqual([head, "package"]);
  });
});

describe("the first column names the rows", () => {
  const kind = (head: string, ...rows: string[]) => read(table(head, ...rows))?.kind;
  test("no letter in any row but the total", () => {
    for (const [one, two] of [["1", "2"], ["1.", "2."], ["1.1", "**2**"], ["(1)", "–"], ["2026-01-02", "$5"]]) {
      const rows = [`| ${one} | Spade | $5 | ✓ | |`, `| ${two} | Rake | $5 | ✓ | |`, "| 3 | Hoe | $5 | ✓ | |", "| **Total** | | $15 | | |"];
      expect([one, kind("| Step | What | Price | A | B |", ...rows)]).toEqual([one, "compare"]);
      expect([one, kind("| Step | What | Price | A | B |", ...rows.with(2, "| 3 æ | Hoe | $5 | ✓ | |"))]).toEqual([one, "package"]);
    }
    // The heading does not matter.
    for (const head of ["#", "Nr", "ID", "Part", ""]) expect([head, kind(`| ${head} | Price | A | B |`, "| Spade | $5 | ✓ | |", "| **Total** | $5 | | |")]).toEqual([head, "package"]);
  });
  test("a first column that is an answer or the state before", () => {
    expect(kind("| A | B | Price |", "| ✓ | | $5 |", "| **x** | | $5 |")).toBe("compare");
    expect(kind("| Before | A | B | Price |", "| old | ✓ | | $5 |", "| **new** | | | $5 |")).toBe("compare");
  });
});

test("a mark under an answer that is no ✓, and anything but a ✓ in the total row", () => {
  const kind = (rake: string, total: string) => read(table("| Part | Price | A | B |", "| Spade | $5 | ✓ | |", `| Rake | $5 | | ${rake} |`, `| **Total** | $10 | ${total} | |`))?.kind;
  for (const cell of ["–", "-", "—", "x", "X", "✅", "✔", "✔️", "❌", "✗", "yes", "no", "ja", "nei", "✓?", "✓✓", "$5", "later"]) {
    expect([cell, kind(cell, ""), kind("", cell)]).toEqual([cell, "compare", "compare"]);
  }
  expect([kind("✓", ""), kind("", "✓")]).toEqual(["package", "package"]);
});

describe("a package whose rows cannot be told apart is no table to draw", () => {
  const H = "| Part | Price | A | B |";
  const kind = (names: string[], last = "Total", price = "$5") => read(table(H, ...names.map((n) => `| ${n} | ${price} | ✓ | |`), `| **${last}** | $${5 * names.length} | | |`))?.kind;
  test("a name that is empty, shared, or the word for nothing", () => {
    for (const names of [["Spade", ""], ["**Spade**", "Spade"], ["Oar · red", "Oar – red"], ["Spade", "Nothing"], ["ingenting", "Spade"]]) expect([names, kind(names)]).toEqual([names, undefined]);
    expect(kind(["Spade", "spade"])).toBe("package");
    // A total is never named in a mix, so its name may be anything.
    for (const last of ["Spade", "Nothing"]) expect(kind(["Spade"], last)).toBe("package");
    // With no price no row is ticked, so none needs a name.
    expect(kind(["Spade", "Spade"], "Total", "")).toBe("compare");
  });
  test("no later table steps in", () => {
    expect(read(`${table(H, "| Spade | $5 | ✓ | |", "| Spade | $5 | ✓ | |", "| **Total** | $10 | | |")}\n\ntext\n\n${table("| What | A | B |", "| Door | x | y |")}`)).toBeNull();
  });
});

describe("answer labels", () => {
  const labels = (body: string, choices = ["A", "B"]) => Object.fromEntries(answerLabels(children(body), choices, readerCellText));
  test("from the bold lead, whatever ends it, with prose after the list", () => {
    expect(labels("- **A — Keep it:** why\n- **B - Change it**\n\nWe can change our mind.")).toEqual({ A: "Keep it", B: "Change it" });
    expect(labels("- **A: Keep it.** why\n\ntext\n\n- **B – Change it:** why")).toEqual({ A: "Keep it", B: "Change it" });
  });
  test("an answer named alone, or only as the start of a word, has none", () => {
    expect(labels("- **A:** why\n- **Bus — not B:** why")).toEqual({});
    expect(labels("- A — Keep it\n- **B — Change it:** why")).toEqual({ B: "Change it" });
  });
  test("a longer choice is not its prefix", () => {
    expect(labels("- **A2 — Two:** x\n- **A — One:** y", ["A", "A2"])).toEqual({ A: "One", A2: "Two" });
  });
  test("where the list begins", () => {
    expect(answerListAt(children("text\n\n- a point\n\ntext\n\n- **A:** why"), ["A"], readerCellText)).toBe(3);
    expect(answerListAt(children("text"), ["A"], readerCellText)).toBe(-1);
  });
});
