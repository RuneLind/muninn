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
  test("ticks and a price in every row is a package, totals left out", () => {
    expect(kind(H, "| Spade | $20–30 | ✓ | ✓ |", "| Barrow | $60–90 | | ✓ |")).toBe("package");
    expect(kind(H, "| Spade | $20–30 | ✓ | ✓ |", "| **Total** | $60–90 | | ✓ |")).toBe("package");
    // A total's price is never judged: empty, words, or one that could not stand above it.
    for (const total of ["", "see below", "1.200 kr", "6,75 kr", "€5-9"]) expect([total, kind(H, "| Spade | $20 | ✓ | |", `| **Total** | ${total} | | |`)]).toEqual([total, "package"]);
    // Bold names with no other row above them are ordinary rows, and are judged.
    expect(kind(H, "| **Spade** | see below | ✓ | |")).toBe("compare");
  });
  test("everything else is compare", () => {
    expect(kind("| Part | A | B |", "| Spade | ✓ | ✓ |")).toBe("compare");
    expect(kind(H, "| Spade | 20–30 | ✓ | ✓ |")).toBe("compare"); // a count
    expect(kind(H, "| Spade | $20–30 | ✓ | ✓ |", "| Barrow | | | ✓ |")).toBe("compare"); // no price
    expect(kind(H, "| Spade | $20–30 | ✓ | yes |")).toBe("compare"); // a word
    expect(kind("| Price | A | B |", "| $20–30 | ✓ | ✓ |")).toBe("compare"); // the prices name the rows
    expect(kind(H)).not.toBe("package"); // no rows
  });
});

describe("the price column is the one with a price's name", () => {
  const at = (head: string, ...rows: string[]) => {
    const t = read(table(head, ...rows))!;
    return t.kind === "package" ? plain(t.table.headers[t.price]!) : t.kind;
  };
  test("one of four words, alone, in any case", () => {
    for (const name of ["Price", "price", "COST", "Pris", "Kostnad", "**Cost**", "`Pris`"]) {
      expect([name, at(`| Part | ${name} | A | B |`, "| Spade | $5 | ✓ | |")]).toEqual([name, name]);
    }
    for (const name of ["Price (est.)", "Pris inkl. mva", "Price, about", "Cost/month", "Price each", "Pris per stk", "Cost (low)", "Price before", "Price:", "Prices left", "Prices", "Costs", "Priser", "Kostnader", "Costly", "Prisen", "Price2", "Price_a", "Fixed price", "Total cost", "Fee", "$", "", "`"]) {
      expect([name, at(`| Part | ${name} | A | B |`, "| Spade | $5 | ✓ | |")]).toEqual([name, "compare"]);
    }
  });
  test("a column with money and another name never stands in, before or after it", () => {
    for (const bad of ["900–1.200 kr", "$30-80", "", "under $40", "low"]) {
      expect(at("| Part | Price | Freight | A | B |", `| Spade | ${bad} | $7 | ✓ | |`)).toBe("compare");
      expect(at("| Part | Freight | Price | A | B |", `| Spade | $7 | ${bad} | ✓ | |`)).toBe("compare");
      expect(at("| Part | Today | Price | A | B |", `| Spade | $7 | ${bad} | ✓ | |`)).toBe("compare");
    }
  });
  test("two such columns, and one that is the state before, an answer or the names", () => {
    expect(at("| Part | Price | Cost | A | B |", "| Spade | $5 | $7 | ✓ | |")).toBe("compare");
    expect(at("| Part | Price | price | A | B |", "| Spade | $5 | $7 | ✓ | |")).toBe("compare");
    expect(at("| Part | Today | A | B |", "| Spade | $5 | ✓ | |")).toBe("compare");
    expect(at("| Price | Cost | A | B |", "| Spade | $5 | ✓ | |")).toBe("Cost");
    expect(read(table("| Part | Price | Cost |", "| Spade | ✓ | $5 |"), ["Price"])).toMatchObject({ kind: "package", price: 2 });
  });
});

describe("one column with money", () => {
  const kind = (head: string, ...rows: string[]) => read(table(head, ...rows))?.kind;
  test("money in a cell of any other column, the state before too, but not in a name, an answer or a total", () => {
    for (const cell of ["$7", "saves $5 a year", "kr 200", "**5 kr**", "$**5**", "from 30 USD"]) {
      expect([cell, kind("| Part | Price | Note | A | B |", "| Spade | $5 | red | ✓ | |", `| Rake | $5 | ${cell} | | ✓ |`)]).toEqual([cell, "compare"]);
      expect([cell, kind("| Part | Today | Price | A | B |", `| Spade | ${cell} | $5 | ✓ | |`)]).toEqual([cell, "compare"]);
    }
    // How people write money in words, or as thousands.
    for (const cell of ["50 kroner", "1 krone", "50 kr.", "50,-", "50,–", "kr 50,-", "50 tkr", "5 mkr", "5 MNOK", "50 dollars", "1 dollar", "50 euro", "50 Euros", "50kroner", "$5k", "5k $", "5k kr", "5k USD", "5 k kroner", "5 mill. kr", "5 Mill kr", "5 m kr", "5 mrd. kr", "2 million dollars", "2 thousand dollars", "10 tusen kroner", "2 millioner kroner"]) {
      expect([cell, kind("| Part | Price | Note | A | B |", "| Spade | $5 | red | ✓ | |", `| Rake | $5 | ${cell} | | ✓ |`)]).toEqual([cell, "compare"]);
    }
    for (const cell of ["5k", "5k steps", "10 sek", "5 krill", "5 eurocrates", "5 dollarbirds", "paid in kroner", "1,5", "5, - 6", "5,-2", "3 m", "2 kronesager"]) {
      expect([cell, kind("| Part | Price | Note | A | B |", "| Spade | $5 | red | ✓ | |", `| Rake | $5 | ${cell} | | ✓ |`)]).toEqual([cell, "package"]);
    }
    expect(kind("| Part | Price | Note | A | B |", "| Spade under $9 | $5 | 3 days | ✓ | |", "| **Total** | $5 | $4 left | | |")).toBe("package");
  });
  test("a heading that names a currency, or holds a price's name or a word that ends in one", () => {
    for (const head of ["Fee (kr)", "USD", "Left, €", "Total price", "Price each", "price per piece", "Totalpris", "Enhetspris", "Fraktkostnad", "Low-cost", "Cost", "Pris/stk", "Prices", "Costs", "Priser", "Kostnader", "Running costs", "Kostnader per år", "Enhetspriser", "Paid in kroner", "Freight (tkr)", "Dollars", "Left, euro"]) {
      expect([head, kind(`| Part | Price | ${head} | A | B |`, "| Spade | $5 | 3 | ✓ | |")]).toEqual([head, "compare"]);
      expect([head, kind(`| Part | ${head} | Price | A | B |`, "| Spade | | $5 | ✓ | |")]).toEqual([head, "compare"]);
    }
    for (const head of ["Pricey", "Prisen", "Costumes", "Costsaver", "Weight", "Krill", "Eurovision", "Dollarbirds", ""]) expect([head, kind(`| Part | Price | ${head} | A | B |`, "| Spade | $5 | 3 | ✓ | |")]).toEqual([head, "package"]);
  });
});

test("a column for how many: the price may be for one of them", () => {
  const kind = (head: string) => read(table(`| Part | Price | ${head} | A | B |`, "| Spade | $5 | 3 | ✓ | |"))?.kind;
  const COUNTS = ["Qty", "Quantity", "Count", "Number", "Amount", "How many", "Antall", "Ant", "Mengde"];
  const PIECES = ["Stk", "Stykk", "Stykker", "pc", "pcs", "Pieces", "Units", "Items", "Copies", "Seats", "Licenses", "Licences", "Enheter", "Lisenser", "Plasser"];
  for (const word of [...COUNTS, ...PIECES]) {
    for (const head of [word, `${word}.`, `${word}:`, word.toUpperCase(), `**${word}**`, `${word} (pcs)`, `${word} stk`, `${word} stk.`, `${word} needed`, `${word} needed (max)`, `${word} of units`]) expect([head, kind(head)]).toEqual([head, "compare"]);
  }
  // A thing sold by the piece, alone or counted; pieces of anything are pieces.
  for (const thing of PIECES) for (const head of [`Number of ${thing}`, `No. of ${thing}`, `# of ${thing}`, `Nr. of ${thing}`, `How many ${thing}`, `Antall ${thing}`, `Ant. ${thing}`, `${thing} of wood`]) expect([head, kind(head)]).toEqual([head, "compare"]);
  for (const head of ["Antall feil", "Number of faults", "Number of leaks", "No. of days", "How many faults", "Count of holes", "Units saved", "Seats2", "Leaks", "Days", "Discount", "Accounts", "Numbers", "Numbering", "Amounts to", "Copiesque", "Antallet", "Seated", "Months", "Number of years", "#", "No.", "Nr"]) expect([head, kind(head)]).toEqual([head, "package"]);
  // An answer, or the column that names the rows, may be called so.
  expect(read(table("| Part | Price | Units | Seats |", "| Spade | $5 | ✓ | |"), ["Units", "Seats"])?.kind).toBe("package");
  for (const head of ["Pieces", "Units", "Items"]) expect([head, read(table(`| ${head} | Price | A | B |`, "| Spade | $5 | ✓ | |"))?.kind]).toEqual([head, "package"]);
});

test("a price per month beside a column of months: how many, too", () => {
  const kind = (head: string, price: string) => read(table(`| Part | Price | ${head} | A | B |`, `| Spade | ${price} | 3 | ✓ | |`))?.kind;
  for (const head of ["Months", "Years", "Weeks", "Måneder", "Mnd", "År", "Uker", "Mnd.", "WEEKS", "Months (min)", "Number of months", "Antall uker"]) {
    for (const price of ["$5/month", "5 kr/år", "$5/week"]) expect([head, price, kind(head, price)]).toEqual([head, price, "compare"]);
    expect([head, kind(head, "$5")]).toEqual([head, "package"]);
  }
  for (const head of ["Months saved", "Days", "Leaks", "Yearly", "Årene", "Built in years"]) expect([head, kind(head, "$5/month")]).toEqual([head, "package"]);
  expect(read(table("| Weeks | Price | A | B |", "| Week one | $5/week | ✓ | |"))?.kind).toBe("package");
  expect(read(table("| Part | Price | Months | Years |", "| Spade | $5/month | ✓ | |"), ["Months", "Years"])?.kind).toBe("package");
});

describe("a first column that does not name the rows", () => {
  const kind = (head: string, ...rows: string[]) => read(table(head, ...rows))?.kind;
  test("headed as numbers, or with no letter in any row", () => {
    for (const head of ["#", "Nr", "Nr.", "No", "No.", "Number", "ID", "id", "NR.", "**#**", "Id."]) {
      expect([head, kind(`| ${head} | What | Price | A | B |`, "| 1 | Spade | $50 | | ✓ |", "| 2 | Rake | $30 | ✓ | ✓ |", "| 3 | Total | $80 | | ✓ |")]).toEqual([head, "compare"]);
      expect([head, kind(`| ${head} | Price | A | B |`, "| S1 | $50 | | ✓ |")]).toEqual([head, "compare"]);
    }
    for (const [one, two] of [["1", "2"], ["1.", "2."], ["1.1", "**2**"], ["(1)", "–"], ["2026-01-02", "$5"]]) {
      expect([one, kind("| Step | What | Price | A | B |", `| ${one} | Spade | $5 | ✓ | |`, `| ${two} | Rake | $5 | ✓ | |`)]).toEqual([one, "compare"]);
    }
    // A total's name is no thing's name.
    expect(kind("| Step | Price | A | B |", "| 1 | $5 | ✓ | |", "| **Total** | $5 | | |")).toBe("compare");
  });
  test("one row with a letter, or a heading with more in it, names them", () => {
    expect(kind("| Step | Price | A | B |", "| 1 | $5 | ✓ | |", "| 2 æ | $5 | ✓ | |")).toBe("package");
    for (const head of ["Idea", "Part ID", "Item no.", "Note", "Number plate", "Nrk", "Nothing", "IDs", ""]) expect([head, kind(`| ${head} | Price | A | B |`, "| Spade | $5 | ✓ | |")]).toEqual([head, "package"]);
    // No first column for names at all has a reason of its own.
    expect(kind("| A | B | Price |", "| ✓ | | $5 |")).toBeUndefined();
  });
});

describe("a total among the rows, and what stands under the answers", () => {
  const H = "| Part | Price | A | B |";
  const kind = (...rows: string[]) => read(table(H, ...rows))?.kind;
  test("a row named as a total, anywhere but bold at the end", () => {
    for (const name of ["Total", "TOTALS", "totalt", "Sum", "Subtotal", "Delsum", "Total:", "Total (A)", "Sum (kr):", "Total A", "Sum, all rows", "Total rewrite", "I alt", "Alt", "til  sammen", "All", "All:", "All (B)", "All (B):", "All: (B)", "Everything", "In all", "Grand total", "Sub-total", "Totalsum", "Tilsammen", "Samlet",
      "The total", "Shed total", "Total (A)", "Spade and rake, sum", "= Total", "=Sum", "= 2 parts, total", "Totalpris", "Totalpris (kr)", "Totalkostnad", "Totalkostnader", "Totalbeløp", "Totalpris inkl. frakt", "Totale kostnader", "Totale kostnader i år", "Sluttsum", "Sluttsum A",
      "Alt i alt", "Alt sammen", "Hele pakken", "Overall", "Overall:", "Both", "BOTH", "Begge", "Combined", "Full package", "Everything together", "Hele pakken (A)", "= Both", "=Both",
      "*Total*", "`Sum`", "~~Total~~", "[Total](https://example.com)"]) {
      expect([name, kind("| Spade | $5 | ✓ | |", `| ${name} | $5 | | |`)]).toEqual([name, "compare"]);
      expect([name, kind(`| ${name} | $5 | ✓ | |`, "| Spade | $5 | ✓ | |")]).toEqual([name, "compare"]);
    }
    // Bold, and a thing to build stands under it.
    expect(kind("| Spade | $5 | ✓ | |", "| **Total** | $5 | | |", "| Rake | $5 | | ✓ |")).toBe("compare");
    expect(kind("| Spade | $5 | ✓ | |", "| **Subtotal:** | $5 | | |", "| **Total (max)** | $9 | | |")).toBe("package");
    for (const name of ["Totally new roof", "Summer paint", "Summary page", "Altar", "All doors", "Everything else", "Alt text", "In all weather", "Teetotal", "Subtotals page", "Checksum", "Sumo mat", "Totalprise", "Totale", "Sluttsummen", "Total2", "Overall paint", "Overalls", "Both oars", "Begge årene", "Combined lock", "Full package holiday", "Hele pakken med spiker", "Alt i alt-boka", "Everything together again", "Bothy", "1 = 2"]) {
      expect([name, kind("| Spade | $5 | ✓ | |", `| ${name} | $5 | | ✓ |`)]).toEqual([name, "package"]);
    }
  });
  test("a mark that is no ✓, and anything but a ✓ in a total row", () => {
    for (const cell of ["–", "-", "—", "x", "X", "✅", "✔", "✔️", "❌", "✗", "yes", "no", "ja", "nei", "✓?", "✓✓", "$5", "later"]) {
      expect([cell, kind("| Spade | $5 | ✓ | |", `| Rake | $5 | | ${cell} |`)]).toEqual([cell, "compare"]);
      expect([cell, kind("| Spade | $5 | ✓ | |", `| **Total** | $5 | ${cell} | |`)]).toEqual([cell, "compare"]);
    }
    expect(kind("| Spade | $5 | ✓ | |", "| **Total** | $5 | ✓ | |")).toBe("package");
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
