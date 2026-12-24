import { describe, expect, test } from "bun:test";
import { componentBlocks, parseBlocks } from "./markdown-ast.ts";
import { readerCellText } from "../web/web-format.ts";
import { questionPackage, readQuestionTable } from "./question-table.ts";
import { mixRows, NO_ANSWER, openDraft, packageSumHtml, packageView, savedText, toggleRow, withoutMix, type AnswerDraft, type QuestionPackage } from "./question-package.ts";

// Invented cards only.

const HEAD = "| Part | Price | Faults | A | B | C |";
const ROWS = ["| Spade | $20–30 | 2 | ✓ | ✓ | |", "| Wheelbarrow | $60–90 | 5 | | ✓ | |", "| Small tractor | $400 | 9 | | | |", "| **Total** | $480–520 | 16 | | | |"];
/** The table as a package; `recommended` is the card's recommended answer. */
function pkg(rows: string[] = ROWS, head = HEAD, recommended: string | null = "B", choices = ["A", "B", "C"]): QuestionPackage {
  const md = [head, head.replace(/[^|]+/g, "---"), ...rows].join("\n");
  const children = componentBlocks(parseBlocks(`<Question id="O1">\n\n${md}\n\n</Question>\n`), "Question")[0]!.children;
  const read = readQuestionTable(children, choices, readerCellText)!;
  expect(read.kind).toBe("package");
  return questionPackage(read, recommended, readerCellText);
}
const P = pkg();
const show = (p: QuestionPackage, draft: Partial<AnswerDraft>, lang: "en" | "no" = "en") => {
  const v = packageView(p, { ...NO_ANSWER, ...draft }, lang);
  return `${v.ticked.map(Number).join("")} ${v.choice ?? "-"} «${v.said}» ${v.price}`;
};

describe("what the box shows: the first line that fits decides", () => {
  test("a line «My own mix» wins over a letter", () => {
    expect(show(P, { body: "My own mix: Spade · Small tractor" })).toBe("101 - «Your own mix: 2 of 3» $420–430");
    expect(show(P, { choice: "A", body: "My own mix: Small tractor\nbecause of the field" })).toBe("001 - «Your own mix: 1 of 3» $400");
    expect(show(P, { body: "My own mix: nothing" })).toBe("000 - «Your own mix: 0 of 3» $0");
  });
  test("a letter: that answer's rows", () => {
    expect(show(P, { choice: "A", body: "cheap" })).toBe("100 A «Your answer: A» $20–30");
    expect(show(P, { choice: "B" })).toBe("110 B «Your answer: B» $80–120");
    expect(show(P, { choice: "C" })).toBe("000 C «Your answer: C» $0");
  });
  test("neither, «Not sure yet», or a letter the card lost: the recommended rows, or none", () => {
    for (const draft of [{}, { choice: "not-sure" }, { choice: "Z" }, { body: "a note" }]) {
      expect(show(P, draft)).toBe("110 - «The recommended rows are ticked» $80–120");
      expect(show(pkg(ROWS, HEAD, null), draft)).toBe("000 - «» $0");
      // An answer with no ticks is recommended: there is nothing to say about ticks.
      expect(show(pkg(ROWS, HEAD, "C"), draft)).toBe("000 - «» $0");
    }
  });
  test("counts and the names left out follow the same ticks", () => {
    const v = packageView(P, { choice: "B", body: "" }, "en");
    expect([v.counts, v.leftOut]).toEqual([["7 of 16 faults"], ["Small tractor"]]);
    expect(packageView(P, { choice: null, body: "My own mix: Spade · Wheelbarrow · Small tractor" }, "en").leftOut).toEqual([]);
  });
  test("in Norwegian", () => {
    expect(show(P, {}, "no")).toBe("110 - «De anbefalte radene er krysset av» $80–120");
    expect(show(P, { choice: "A" }, "no")).toBe("100 A «Svaret ditt: A» $20–30");
    expect(show(P, { body: "Mitt eget utvalg: Spade" }, "no")).toBe("100 - «Ditt eget utvalg: 1 av 3» $20–30");
    expect(packageView(P, NO_ANSWER, "no").counts).toEqual(["7 av 16 faults"]);
  });
});

describe("the own-mix line", () => {
  test("read in either language, in any order, with spaces around it", () => {
    for (const line of ["My own mix: Small tractor · Spade", "Mitt eget utvalg: Spade · Small tractor", "  My own mix:  Spade  ·  Small  tractor  ", "My own mix: Spade · Small tractor\r"]) {
      expect(mixRows(P, `${line}\nmore`)?.toSorted()).toEqual([0, 2]);
    }
    expect([mixRows(P, "My own mix: nothing"), mixRows(P, "Mitt eget utvalg: Ingenting")]).toEqual([[], []]);
  });
  test("a name that is not in the table, or a line that is not first, is ordinary text", () => {
    for (const body of ["My own mix: Spade · Rake", "My own mix: spade", "My own mix:", "My own mix: Spade ·", "My own mix Spade", "Hello\nMy own mix: Spade", "\nMy own mix: Spade", "my own mix: Spade", ""]) {
      expect([body, mixRows(P, body), withoutMix(P, body)]).toEqual([body, null, body]);
    }
  });
  test("a mix opens in the form with no letter and a line break after it, and is saved without that break", () => {
    expect(openDraft(P, { choice: "A", body: "My own mix: Spade" })).toEqual({ choice: null, body: "My own mix: Spade\n" });
    expect(openDraft(P, { choice: null, body: "My own mix: Spade\nwhy" }).body).toBe("My own mix: Spade\nwhy");
    expect(openDraft(P, { choice: "A", body: "why" })).toEqual({ choice: "A", body: "why" });
    expect(savedText(P, "My own mix: Spade\n")).toBe("My own mix: Spade");
    for (const body of ["My own mix: Spade\nwhy\n", "why\n", "My own mix: Spade\n\n"]) expect(savedText(P, body)).toBe(body);
  });
  test("several own-mix lines at the start go together; a line under other text stays", () => {
    const [one, two] = ["My own mix: Spade", "Mitt eget utvalg: Small tractor"];
    expect(withoutMix(P, `${one}\n${two}\nwhy`)).toBe("why");
    expect(withoutMix(P, `${one}\n\n${two}\n`)).toBe(`\n${two}\n`);
    expect(withoutMix(P, `${one}\nwhy\n${two}`)).toBe(`why\n${two}`);
    // The last one gets the line break to type after; saving drops that and no line.
    expect(openDraft(P, { choice: "A", body: `${one}\n${two}` })).toEqual({ choice: null, body: `${one}\n${two}\n` });
    expect(savedText(P, `${one}\n${two}\n`)).toBe(`${one}\n${two}`);
  });
  test("whatever lines a text has: no mix beside a letter or after Clear choice, and the rest is kept as it is", () => {
    const LINES = ["My own mix: Spade", "Mitt eget utvalg: Small tractor", " My own  mix: nothing\r", "My own mix: Rake", "why", "", "  "];
    let texts = [""];
    const bodies = new Set<string>();
    for (let n = 1; n <= 4; n++) {
      texts = texts.flatMap((t) => LINES.map((l) => (n === 1 ? l : `${t}\n${l}`)));
      for (const t of texts) bodies.add(t).add(`${t}\n`);
    }
    const letters = new Set<string>();
    for (const body of bodies) {
      const rest = withoutMix(P, body); // the text after Clear choice, or a click on an answer
      const lead = body.slice(0, body.length - rest.length);
      const isMix = (line: string) => mixRows(P, line) !== null;
      expect([body, mixRows(P, rest), lead + rest, lead.replace(/\n$/, "").split("\n").every(isMix)]).toEqual([body, null, body, lead !== ""]);
      const form = openDraft(P, { choice: "A", body });
      expect([form.choice, savedText(P, form.body)]).toEqual([lead ? null : "A", savedText(P, body)]);
      if (lead) expect([withoutMix(P, form.body), withoutMix(P, `${form.body}Z`)]).toEqual([rest, `${rest}Z`]);
      for (const i of [0, 1, 2]) {
        const next = toggleRow(P, form, i, "en");
        expect([body, i, mixRows(P, next.body) === null, withoutMix(P, next.body)]).toEqual([body, i, next.choice !== null, rest]);
        if (next.choice) letters.add(next.choice);
      }
    }
    expect([...letters].sort()).toEqual(["A", "B", "C"]);
  });
  test("names as the page prints them, each found again", () => {
    const names = ["**Bold** oar", "[a link](https://example.com)", "`code` <1 day>", "Å bære båt", "A\u030Arer", "one · two", "· dot first", "a · · b", "km·h", "x<br>y"];
    const p = pkg([...names.map((n, i) => `| ${n} | $${i + 1} | 1 | | ✓ | |`), "| **Total** | $55 | 10 | | | |"]);
    expect(p.rows.map((r) => r.name)).toEqual(["Bold oar", "a link", "code <1 day>", "Å bære båt", "Årer", "one – two", "– dot first", "a – – b", "km·h", "x<br>y"]);
    p.rows.forEach((_, i) => {
      // One row, and all but one: each name alone and beside the others.
      const one = toggleRow(p, { choice: "C", body: "" }, i, "en");
      expect(mixRows(p, one.body)).toEqual([i]);
      expect(mixRows(p, toggleRow(p, { choice: "B", body: "" }, i, "en").body)).toEqual(names.map((_n, k) => k).filter((k) => k !== i));
    });
    // Typed with the accent apart.
    expect(mixRows(p, "My own mix: A\u030Arer")).toEqual([4]);
  });
});

describe("a click on a row", () => {
  const click = (draft: Partial<AnswerDraft>, i: number, p = P) => toggleRow(p, { ...NO_ANSWER, ...draft }, i, "en");
  test("the ticks are now an answer's: its letter, and the line goes", () => {
    expect(click({ choice: "A", body: "why\nand more" }, 1)).toEqual({ choice: "B", body: "why\nand more" });
    expect(click({ body: "My own mix: Spade · Small tractor\n\n  why " }, 2)).toEqual({ choice: "A", body: "\n  why " });
    expect(click({ choice: "A" }, 0)).toEqual({ choice: "C", body: "" });
  });
  test("not an answer's: no letter, and the line first, in the table's order", () => {
    expect(click({ choice: "A", body: "why" }, 2)).toEqual({ choice: null, body: "My own mix: Spade · Small tractor\nwhy" });
    expect(click({ body: "My own mix: Small tractor\nwhy" }, 0).body).toBe("My own mix: Spade · Small tractor\nwhy");
    const two = pkg(["| Spade | $2 | 1 | ✓ | ✓ | ✓ |", "| Rake | $3 | 1 | | ✓ | |", "| **Total** | $5 | 2 | | | |"]);
    expect(click({ choice: "A" }, 0, two)).toEqual({ choice: null, body: "My own mix: nothing\n" });
    expect(toggleRow(P, { choice: "A", body: "" }, 2, "no").body).toBe("Mitt eget utvalg: Spade · Small tractor\n");
  });
  test("with no answer, or «Not sure yet», it starts from the recommended rows", () => {
    for (const choice of [null, "not-sure"]) {
      expect(click({ choice }, 1)).toEqual({ choice: "A", body: "" });
      expect(click({ choice }, 2)).toEqual({ choice: null, body: "My own mix: Spade · Wheelbarrow · Small tractor\n" });
      expect(click({ choice }, 2, pkg(ROWS, HEAD, null)).body).toBe("My own mix: Small tractor\n");
    }
  });
  test("a line with a name the table lacks is the person's text, and stays under the new one", () => {
    expect(click({ body: "My own mix: Rake\nwhy" }, 0).body).toBe("My own mix: Wheelbarrow\nMy own mix: Rake\nwhy");
  });
  test("two answers with these ticks: the picked letter if it is one of them, else the line", () => {
    const wait = pkg(["| Spade | $20 | 2 | ✓ | | |", "| Rake | $5 | 1 | ✓ | | |", "| **Total** | $25 | 3 | | | |"], HEAD, "A");
    // B and C both tick nothing: which one the reader means is not in the ticks.
    expect(click({ body: "My own mix: Spade\nwhy" }, 0, wait)).toEqual({ choice: null, body: "My own mix: nothing\nwhy" });
    expect(click({ body: "My own mix: Spade" }, 1, wait)).toEqual({ choice: "A", body: "" });
    // A letter that is in the form beside other ticks, one of the two alike.
    expect(click({ choice: "C", body: "My own mix: Spade" }, 0, wait)).toEqual({ choice: "C", body: "" });
    expect(click({ choice: "A", body: "My own mix: Spade" }, 0, wait).choice).toBeNull();
    expect(show(wait, { choice: "C" })).toBe("00 C «Your answer: C» $0");
  });
});

describe("the sum is written as the table writes its prices", () => {
  /** The rows' prices, and last the total. */
  const all = (...prices: string[]) => pkg(prices.map((p, i) => (i === prices.length - 1 ? `| **Total** | ${p} | | | | |` : `| Part ${i} | ${p} | 1 | | ✓ | |`)));
  const sum = (...prices: string[]) => packageView(all(...prices), { choice: "B", body: "" }, "en").price;
  test("lows and highs, one price among ranges, and a sum that ends as one number", () => {
    expect(sum("$20–30", "$5", "$1 – 2", "$26–37")).toBe("$26–37");
    expect(sum("$20", "$5", "$25")).toBe("$25");
    expect(sum("20 USD", "5 USD", "25 USD")).toBe("25\u00a0USD");
  });
  test("the currency after the number, thousands and decimals", () => {
    expect(sum("900 kr", "1 200–1 500 kr", "2 100–2 400 kr")).toBe("2\u00a0100–2\u00a0400\u00a0kr");
    expect(sum("$900", "$1,200", "$2,100")).toBe("$2,100");
    expect(sum("$900", "$1200", "$2100")).toBe("$2100");
    expect(sum("$1,900", "$1 200", "$3100")).toBe("$3\u00a0100");
    // The total may be the only number with thousands, or with a comma for them.
    expect(sum("$900", "$200", "$1,100")).toBe("$1,100");
    expect(sum("900 kr", "200 kr", "1 100 kr")).toBe("1\u00a0100\u00a0kr");
    expect(sum("0,10 kr", "0,20 kr", "0,30 kr")).toBe("0,30\u00a0kr");
    expect(sum("$1.50", "$2.50", "$4")).toBe("$4");
    expect(sum("$1.50–2", "$2.50", "$4–4.50")).toBe("$4.00–4.50");
  });
  test("another column never decides what the prices mean", () => {
    const beside = (head: string, price: [string, string, string], other: [string, string]) =>
      packageView(pkg([...[0, 1].map((i) => `| Part ${i} | ${price[i]} | ${other[i]} | | ✓ | |`), `| **Total** | ${price[2]} | | | | |`], `| Part | Price | ${head} | A | B | C |`), { choice: "B", body: "" }, "en").price;
    expect(beside("Weight", ["$1,500", "$200", "$1,700"], ["0,5", "2"])).toBe("$1,700");
    // Thousands as the prices write them, not as the counts do.
    expect(beside("Seeds", ["$900", "$1,200", "$2,100"], ["1 200", "900"])).toBe("$2,100");
    expect(beside("Seeds", ["900 kr", "300 kr", "1200 kr"], ["1 200", "900"])).toBe("1200\u00a0kr");
  });
  test("a price per month, and about so much", () => {
    expect(sum("$5/month", "$7/month", "$12/month")).toBe("$12/month");
    expect(sum("30 kr/mnd", "ca. 7 kr/mnd", "37 kr/mnd")).toBe("~37\u00a0kr/mnd");
    expect(sum("~$5", "$7", "$12")).toBe("~$12");
    // Only a row that is ticked makes the sum about so much, never the total.
    expect(sum("$5", "$7", "~$12")).toBe("$12");
    const one = pkg(["| Spade | $5 | 1 | ✓ | | |", "| Rake | ~$7 | 1 | | ✓ | |", "| **Total** | ~$12 | 2 | | | |"]);
    expect([show(one, { choice: "A" }), show(one, { choice: "B" })]).toEqual(["10 A «Your answer: A» $5", "01 B «Your answer: B» ~$7"]);
  });
  test("two ends that print alike are one number, whatever the fractions leave behind", () => {
    const p = all("$0.1", "$0.2", "$0.3");
    expect(show(p, { choice: "B" })).toContain("» $0.3");
    // 0.1 + 0.2 is a hair over 0.3; no table gives this high end, the data can.
    expect(show({ ...p, rows: [{ ...p.rows[0]!, hi: 0.3 }, { ...p.rows[1]!, hi: 0 }] }, { choice: "B" })).toBe("11 B «Your answer: B» $0.3");
  });
});

describe("the columns beside the price", () => {
  /** What the box says of a column with these cells, the last one the total's. */
  const counts = (head: string, ...cells: string[]) =>
    packageView(pkg(cells.map((c, i) => (i === cells.length - 1 ? `| **Total** | $${5 * i} | ${c} | | | |` : `| Part ${i} | $5 | ${c} | | ✓ | |`)), `| Part | Price | ${head} | A | B | C |`), { choice: "B", body: "" }, "en").counts;
  test("whole numbers are counted when the total is what they add up to", () => {
    expect(counts("Faults", "3", "0", "3")).toEqual(["3 of 3 faults"]);
    expect(counts("PRs", "1", "2", "**3**")).toEqual(["3 of 3 PRs"]);
    expect(counts("Seeds", "1 200", "900", "2100")).toEqual(["2\u00a0100 of 2\u00a0100 seeds"]);
    expect(counts("#", "1", "2", "3")).toEqual(["3 of 3 #"]);
    for (const total of ["", "2", "4", "3 seeds", "~3", "3.0", "1–3", "–", "03"]) expect([total, counts("Seeds", "1", "2", total)]).toEqual([total, []]);
  });
  test("each column is read and written its own way", () => {
    const at = (head: string, ...rows: string[]) => packageView(pkg(rows, head), { choice: "B", body: "" }, "en").counts;
    expect(at("| Part | Price | Seeds | Weight | A | B | C |", "| Spade | 0,50 kr | 1 500 | 0,5 | | ✓ | |", "| Rake | 2 kr | 200 | 2 | | ✓ | |", "| **Total** | 2,50 kr | 1 700 | 2,5 | | | |")).toEqual(["1\u00a0700 of 1\u00a0700 seeds"]);
    expect(at("| Part | Price | Seeds | Pots | Jars | A | B | C |", "| Spade | $5 | 1 200 | 1200 | 1 | | ✓ | |", "| Rake | $5 | 900 | 900 | 1 | | ✓ | |", "| **Total** | $10 | 2 100 | 2100 | 1 | | | |")).toEqual(["2\u00a0100 of 2\u00a0100 seeds", "2100 of 2100 pots"]);
  });
  test("numbers that nobody adds up have no such total, so they are text", () => {
    for (const [head, ...cells] of [["Built", "2019", "2021", "2021"], ["Built", "2019", "2021", ""], ["Week", "48", "49", "48–49"], ["Rank", "1", "2", ""], ["Score", "7", "9", "8"]] as const) expect([head, counts(head, ...cells)]).toEqual([head, []]);
  });
  test("so are a word, a gap, a unit, a range, a fraction, and a heading with nothing in it", () => {
    for (const [head, ...cells] of [["Note", "3", "sturdy", "3"], ["Faults", "3", "", "3"], ["Wait", "3 days", "4 days", "7 days"], ["Wait", "3–4", "5", "9"], ["Weight", "1.5", "2", "3.5"], ["Seeds", "1.000", "900", "1900"], ["Seeds", "1,000", "900", "1,900"], ["Faults", "~3", "4", "7"], ["Change", "-3", "4", "1"], ["Code", "007", "4", "11"], ["Seeds", "12 00", "4", "1204"], ["Seeds", "~~3~~", "4", "7"], ["Seeds", "1234567890123", "0", "1234567890123"], ["", "3", "4", "7"]] as const) {
      expect([head, cells, counts(head, ...cells)]).toEqual([head, cells, []]);
    }
  });
  test("the total is no row to tick, and its cells are not added up", () => {
    const p = pkg(ROWS.with(3, "| **Total** | $480–520 | 16 | ✓ | ✓ | ✓ |"));
    expect(p.rows).toHaveLength(3);
    expect(show(p, { choice: "C" })).toBe("000 C «Your answer: C» $0");
    expect(packageView(p, { choice: "B", body: "" }, "en").counts).toEqual(["7 of 16 faults"]);
  });
  test("the names and the state before are never counted", () => {
    expect(pkg(["| 1st | 3 | $5 | 2 | ✓ | |", "| **3** | 3 | $5 | 2 | | |"], "| Room | Before | Price | Faults | A | B |", null, ["A", "B"]).counts.map((c) => c.label)).toEqual(["Faults"]);
  });
});

test("the sum is named by its heading; adding fractions leaves no trace", () => {
  const p = pkg(["| Spade | $0.06 | ✓ | |", "| Rake | $0.57 | ✓ | |", "| Hoe | $0.37 | ✓ | |", "| **Total** | $1 | | |"], "| Part | **Cost** | A | B |", "A", ["A", "B"]);
  expect(packageSumHtml(p, packageView(p, NO_ANSWER, "en"), "en").replace(/<[^>]*>/g, "")).toContain("Cost $1Nothing");
});
