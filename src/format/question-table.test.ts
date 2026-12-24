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
  test("ticks and a price in every row is a package, totals included", () => {
    expect(kind(H, "| Spade | $20–30 | ✓ | ✓ |", "| Barrow | $60–90 | | ✓ |")).toBe("package");
    expect(kind(H, "| Spade | $20–30 | ✓ | ✓ |", "| **Total** | $60–90 | | ✓ |")).toBe("package");
    expect(kind("| Part | | A | B |", "| Spade | $20–30 | ✓ | ✓ |")).toBe("package");
  });
  test("everything else is compare", () => {
    expect(kind("| Part | A | B |", "| Spade | ✓ | ✓ |")).toBe("compare");
    expect(kind(H, "| Spade | 20–30 | ✓ | ✓ |")).toBe("compare"); // a count
    expect(kind(H, "| Spade | $20–30 | ✓ | ✓ |", "| Barrow | | | ✓ |")).toBe("compare"); // no price
    expect(kind(H, "| Spade | $20–30 | ✓ | ✓ |", "| Barrow | €60–90 | | ✓ |")).toBe("compare"); // two currencies
    expect(kind(H, "| Spade | $30–20 | ✓ | ✓ |")).toBe("compare"); // high first
    expect(kind(H, "| Spade | $20–30 | ✓ | yes |")).toBe("compare"); // a word
    expect(kind("| Price | A | B |", "| $20–30 | ✓ | ✓ |")).toBe("compare"); // the prices name the rows
  });
});

describe("a price with three digits after its dot or decimal comma can be thousands or a fraction", () => {
  const kind = (...prices: string[]) => read(table("| Part | Price | A | B |", ...prices.map((p, i) => `| ${p.startsWith("*") ? "**Total**" : `Part ${i}`} | ${p.replace("*", "")} | ✓ | |`)))?.kind;
  test("no package", () => {
    for (const prices of [["1.200 kr", "900 kr"], ["$1.200", "$900"], ["1.200–1.500 kr", "5 kr"], ["$1–1.500", "$5"], ["$1.200–1.2345", "$5"], ["1,500 kr", "0,25 kr"], ["1,500 kr/month", "0,25 kr/month"], ["1,500 kr", "0,5–1 kr"], ["$0.125", "$5"], ["900 kr", "300 kr", "*1.200 kr"]]) {
      expect([prices, kind(...prices)]).toEqual([prices, "compare"]);
    }
  });
  test("a thousands comma, one or two decimals, or four are read", () => {
    for (const prices of [["$1,500", "$200"], ["1,500 kr", "200 kr"], ["$1,500.50", "$2"], ["1 200,50 kr", "5 kr"], ["$0.0125", "$5"], ["1 200 kr", "0,5 kr"]]) {
      expect([prices, kind(...prices)]).toEqual([prices, "package"]);
    }
  });
  test("a later price column does not step in", () => {
    expect(read(table("| Part | Price | Fee | A | B |", "| Spade | 1.200 kr | 5 kr | ✓ | |"))?.kind).toBe("compare");
  });
});

describe("the total of a price column shows that its comma is a decimal mark", () => {
  const kind = (total: string, ...prices: string[]) => read(table("| Part | Price | A | B |", ...prices.map((p, i) => `| Part ${i} | ${p} | ✓ | |`), `| **Total** | ${total} | | |`))?.kind;
  test("no package when a price above it can be read both ways", () => {
    for (const [total, ...prices] of [["6,75 kr", "1,500 kr", "2,250 kr", "3 kr"], ["$1700,5", "$1,500", "$200"], ["6,75 kr/month", "1,500 kr/month", "3 kr/month"], ["7,5–8 kr", "1–1,500 kr", "3 kr"], ["1700,5 kr", "1,500 kr", "200 kr"]] as const) {
      expect([total, prices, kind(total, ...prices)]).toEqual([total, prices, "compare"]);
    }
  });
  test("a package when no price above it can, or the total has no decimal comma", () => {
    for (const [total, ...prices] of [["6,75 kr", "3 kr", "4 kr"], ["1700,5 kr", "1 500 kr", "200 kr"], ["6,75 kr", "1,5 kr", "2,25 kr"], ["1,753 kr", "1,750 kr", "3 kr"], ["$1,700.50", "$1,500.50", "$200"], ["$1,700.50", "$1,500", "$200"]] as const) {
      expect([total, prices, kind(total, ...prices)]).toEqual([total, prices, "package"]);
    }
    // A total is in no sum, so another total does not make it unsure.
    expect(kind("1,500 kr | | |\n| **With tax** | 6,75 kr", "5 kr")).toBe("package");
  });
});

describe("which column is the price is decided first, and read afterwards", () => {
  const at = (head: string, ...rows: string[]) => {
    const t = read(table(head, ...rows))!;
    return t.kind === "package" ? plain(t.table.headers[t.price]!) : t.kind;
  };
  const BAD = [["900–1.200 kr", "300 kr"], ["$30-80", "$5"], ["1.200,50 kr", "300 kr"], ["1.200.000 kr", "300 kr"], ["under $40", "$5"], ["", "300 kr"], ["$5/month", "$40"], ["€5", "$40"], ["$80–30", "$5"]] as const;
  test("a price column that cannot be read: no later column's sum steps in", () => {
    for (const [one, two] of BAD) {
      const money = two.startsWith("$") ? "$7" : "50 kr";
      expect([one, at("| Part | Price | Freight | A | B |", `| Spade | ${one} | ${money} | ✓ | |`, `| Rake | ${two} | ${money} | | ✓ |`)]).toEqual([one, "compare"]);
    }
  });
  test("nor does the state before", () => {
    for (const [one, two] of BAD) {
      const money = two.startsWith("$") ? "$7" : "50 kr";
      expect([one, at("| Part | Today | Price | A | B |", `| Spade | ${money} | ${one} | ✓ | |`, `| Rake | ${money} | ${two} | | ✓ |`)]).toEqual([one, "compare"]);
    }
  });
  test("a note that mentions money in under half of the rows does not stand in the way; in half of them it does", () => {
    const rows = (...notes: string[]) => notes.map((n, i) => `| Part ${i} | ${n} | $${i + 1} | ✓ | |`);
    const H = "| Part | Note | Price | A | B |";
    expect(at(H, ...rows("saves $5", "sturdy", "red"))).toBe("Price");
    expect(at(H, ...rows("saves $5", "sturdy"))).toBe("compare");
    expect(at(H, ...rows("saves $5", "sturdy", "saves $9", "red", "blue"))).toBe("Price");
    // Only the ordinary rows count, on either side of the half.
    expect(at(H, ...rows("saves $5", "sturdy", "red"), "| **Total** | saves $5 | $6 | | |", "| **With tax** | or $7 | $8 | | |")).toBe("Price");
    expect(at(H, ...rows("saves $5", "sturdy"), "| **Total** | red | $3 | | |")).toBe("compare");
  });
  test("a price the reader reads counts, also with its minus after the sign", () => {
    expect(at("| Part | Price | Fee | A | B |", "| Spade | $-5 | $1 | ✓ | |", "| Rake | $-3 | $1 | | ✓ |")).toBe("Price");
  });
});

describe("a package whose rows cannot be told apart is no table to draw", () => {
  const H = "| Part | Price | A | B |";
  const kind = (head: string, ...rows: string[]) => read(table(head, ...rows))?.kind;
  test("a name that is empty, shared, or the word for nothing", () => {
    for (const names of [["Spade", ""], ["**Spade**", "Spade"], ["Oar · red", "Oar – red"], ["Spade", "Nothing"], ["ingenting", "Spade"]]) {
      expect([names, kind(H, ...names.map((n) => `| ${n} | $5 | ✓ | |`))]).toEqual([names, undefined]);
    }
    expect(kind(H, "| Spade | $5 | ✓ | |", "| spade | $5 | ✓ | |")).toBe("package");
    // A total is never named in a mix, so its name may be anything.
    expect(kind(H, "| Spade | $5 | ✓ | |", "| **Spade** | $5 | ✓ | |")).toBe("package");
    // Without a price in every row no row is ticked, so none needs a name.
    expect(kind(H, "| Spade | $5 | ✓ | |", "| Spade | | ✓ | |")).toBe("compare");
  });
  test("no column names the rows, and no later table steps in", () => {
    const good = table("| What | A | B |", "| Door | x | y |");
    expect(kind("| A | B | Price |", "| ✓ | | $5 |")).toBeUndefined();
    expect(kind("| Before | A | B | Price |", "| old | ✓ | | $5 |")).toBeUndefined();
    expect(read(`${table("| A | B | Price |", "| ✓ | | $5 |")}\n\ntext\n\n${good}`)).toBeNull();
    expect(kind("| A | B |", "| ✓ | |")).toBe("compare");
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
