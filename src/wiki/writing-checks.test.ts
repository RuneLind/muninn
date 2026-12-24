import { describe, expect, test } from "bun:test";
import { checkPageText, LINT_CHECKS } from "./lint.ts";
import { checkWriting, codeNames, WRITING_CHECKS, writtenCards, writtenParts } from "./writing-checks.ts";

// Invented pages only.

const REF = { relPath: "plans/shed.mdx", type: "plan" } as Parameters<typeof checkWriting>[0];
const TABLE = "| What | A | B |\n|---|---|---|\n| Door | red | blue |";
const LIST = "- **A — Keep it:** why\n- **B — Change it:** why";
const card = (...parts: string[]) => `<Question id="O1" choices="A|B">\n\n**Paint the shed?**\n\n${parts.join("\n\n")}\n\n</Question>\n`;
const page = (body: string) => `---\ntitle: Shed\ntype: plan\n---\n\n${body}`;
const run = (body: string, ref = REF) => checkWriting(ref, page(body));
const checks = (body: string) => run(body).map((f) => f.check);

describe("the checks about a card's table", () => {
  test("a table with every answer, above the list: nothing", () => {
    expect(run(card(TABLE, LIST))).toEqual([]);
    // A second table about one answer is no fault beside the whole one.
    expect(run(card(TABLE, "text", "| What | A |\n|---|---|\n| Door | red |", LIST))).toEqual([]);
  });
  test("one finding per fault, info, at the tag's line, saying when to act", () => {
    const partial = "| What | A |\n|---|---|\n| Door | red |";
    const long = "| What | A | B |\n|---|---|---|\n| Door | red\\|x | blue |";
    for (const [body, want] of [
      [card(partial, LIST), "question-table-partial"],
      [card(LIST, TABLE), "question-table-late"],
      [card("text", LIST, "**Recommendation: A.** why", TABLE), "question-table-late"],
      [card(long, LIST), "question-table-cells"],
      [card(LIST), "question-no-table"],
      [card("| Size | Weight |\n|---|---|\n| 1 | 2 |", LIST), "question-no-table"],
    ] as const) {
      const found = run(body);
      expect(found.map((f) => f.check)).toEqual([want]);
      expect(found[0]).toMatchObject({ severity: "info", relPath: REF.relPath, line: 6 });
      expect(found[0]!.message).toContain("never on one that may have been answered");
    }
    expect(run(card(partial, LIST))[0]!.message).toContain("none for B");
    expect(run(card(long, LIST))[0]!.message).toMatch(/\\\| splits it too, and Slack drops the extra cell/);
    expect(run(card(LIST))[0]!.message).toContain("A yes or no with nothing to compare needs none");
  });
  test("reads headings and answers as the reader shows them", () => {
    const typed = (head: string) => writtenCards(card(`| What | ${head} |\n|---|---|---|\n| Door | red | blue |`).replace('"A|B"', '"List<String>|List<Integer>"'))[0]!.hasTable;
    expect(typed("List<String> | List<Integer>")).toBe(true);
    expect(typed("List<String> | List<Number>")).toBe(false);
    expect(writtenCards(card("| What | [[some-page|A]] | [[B]] |\n|---|---|---|\n| Door | red | blue |"))[0]!.hasTable).toBe(true);
    // A linked choice finds its own column: only C has none.
    const linked = card("| What | [[some-page|A]] | B |\n|---|---|---|\n| Door | red | blue |").replace('"A|B"', '"[[A]]|B|C"');
    expect(run(linked).map((f) => f.message).join("\n")).toContain("but none for C,");
  });
  test("a closed card needs no table; a card without choices is told so", () => {
    const log = "\n<DecisionLog>\n\n- **D1** — Done.\n- **O1** — Paint? Closed 2026-10-08 (D1).\n\n</DecisionLog>\n";
    expect(checks(card(LIST) + log)).toEqual([]);
    expect(run('<Question id="O2">\n\n**Paint?**\n\n</Question>\n')[0]!.message).toContain("no choices=");
  });
  test("a linked id names no parked link", () => {
    expect(writtenCards(card("See [[other-page]].", LIST))[0]).toMatchObject({ open: true, hasTable: false, line: 1 });
  });
});

describe("an answer table the reader does not draw", () => {
  const table = (head: string, ...rows: string[]) => {
    const n = head.split("|").length;
    return [`| ${head} |`, `|${"---|".repeat(n)}`, ...(rows.length > 0 ? rows : [Array(n).fill("x").join(" | ")]).map((r) => `| ${r} |`)].join("\n");
  };
  /** The card's one finding: its check, and its message. Never a second one for the same fault. */
  const only = (...parts: string[]) => {
    const body = card(...parts);
    expect(writtenCards(body)[0]!.hasTable).toBe(false);
    const found = run(body);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: "info", line: 6 });
    expect(found[0]!.message).toContain("never on one that may have been answered");
    return [found[0]!.check as string, found[0]!.message] as const;
  };
  const quoted = (s: string) => s.replace(/^/gm, "> ");

  test("inside something else: told where it is and that it must stand directly in the card", () => {
    for (const [body, where] of [
      [`<ComparisonTable>\n\n${TABLE}\n\n</ComparisonTable>`, "inside <ComparisonTable>"],
      [`<Fold title="More">\n\n${TABLE}\n\n</Fold>`, "inside <Fold>"],
      [`<Figure caption="x">\n\n${TABLE}\n\n</Figure>`, "inside <Figure>"],
      [`<More>\n\n${TABLE}\n\n</More>`, "inside <More>"],
      [`<Fold title="More">\n\n<Callout>\n\n${TABLE}\n\n</Callout>\n\n</Fold>`, "inside <Callout>"],
      [quoted(TABLE), "inside a quote"],
      [`- ${TABLE.replace(/\n/g, "\n  ")}`, "inside a list item"],
      [`- one\n  - ${TABLE.replace(/\n/g, "\n    ")}`, "inside a list item"],
      [`- one\n\n${quoted(TABLE).replace(/^/gm, "  ")}`, "inside a quote"],
    ] as const) {
      const [check, message] = only(body, LIST);
      expect(check).toBe("question-table-not-drawn");
      expect(message).toContain(where);
      expect(message).toContain("must stand directly in the card, above the list of answers");
    }
    // With no list there is nothing to stand above.
    expect(only(quoted(TABLE))[1]).not.toContain("above the list");
  });
  test("a heading with more than the choice: told which, and what to write", () => {
    const [check, message] = only(table("What | A — Keep | B — Change"), LIST);
    expect(check).toBe("question-table-not-drawn");
    expect(message).toContain("write «A», not «A — Keep»; «B», not «B — Change»");
    for (const head of ["What | A: Keep | B – change", "What | Option A | Option B", "What | a | b", "What | A | B — Change"]) {
      expect(only(table(head), LIST)[0]).toBe("question-table-not-drawn");
    }
    expect(only(table("What | A | B — Change"), LIST)[1]).not.toContain("«A»");
    const words = (choices: string, head: string) => run(card(table(head), "text").replace('"A|B"', `"${choices}"`));
    expect(words("Yes|No", "What | yes | no")[0]!.message).toContain("write «Yes», not «yes»");
    expect(words("A — Keep|B — Change", "What | A | B")[0]!.message).toContain("write «A — Keep», not «A»");
    // The longer answer keeps its own heading.
    expect(words("Keep|Keep later", "What | Keep: now | Keep later: x")[0]!.message).toContain("write «Keep», not «Keep: now»; «Keep later», not «Keep later: x»");
  });
  /** The checks for a card with these choices and a table with this heading and these rows. */
  const given = (choices: string, head: string, ...rows: string[]) => run(card(table(head, ...rows), "text").replace('"A|B"', `"${choices}"`));
  test("the exact heading wins over one that is nearly it: a drawn card gets no message", () => {
    for (const [choices, head] of [["A", "a | A"], ["A|B", "What | Option A | A | B"]] as const) expect([head, given(choices, head)]).toEqual([head, []]);
  });
  test("a label before or after the choice, in every heading; a choice is named as it is written", () => {
    for (const [a, b] of [["Option A: Keep", "Option B: Change"], ["A - Keep", "B - Change"], ["Valg A", "Valg B"], ["Svar A", "Svar B"]]) {
      const found = given("A|B", `What | ${a} | ${b}`);
      expect([a, found.map((f) => f.check)]).toEqual([a, ["question-table-not-drawn"]]);
      expect(found[0]!.message).toContain(`write «A», not «${a}»; «B», not «${b}»`);
    }
    expect(given("**A**|[[B]]", "What | A — Keep | B — Change")[0]!.message).toContain("write «**A**», not «A — Keep»; «[[B]]», not «B — Change»");
  });
  test("a label counts only when every answer has one, or its exact heading", () => {
    for (const said of ["A — Keep", "A: Keep", "Option A", "a"]) {
      for (const head of [`What | ${said}`, `What | ${said} | B`, `What | A | ${said} later`]) expect([head, given("A|B|C", head).map((f) => f.check)]).toEqual([head, ["question-no-table"]]);
    }
    expect(given("A", "What | A: x")[0]!.message).toContain("write «A», not «A: x»");
    // One heading is one answer's, and the closest one.
    expect(given("Keep|Keep later", "What | Keep later: x").map((f) => f.check)).toEqual(["question-no-table"]);
    expect(given("Keep|Keep later", "What | Keep later: x | Keep: now")[0]!.message).toContain("write «Keep», not «Keep: now»; «Keep later», not «Keep later: x»");
    // An answer that is itself called «Today» is no second state before.
    const today = given("Today|After", "What | Before | today | After")[0]!.message;
    expect(today).toContain("write «Today», not «today»");
    expect(today).not.toContain("the state before");
  });
  test("a table of something else, where the choices are common words: only no-table", () => {
    for (const [choices, head, ...rows] of [
      ["yes|no", "Team | yes votes | no votes", "Red | 4 | 2"],
      ["1|2|3", "Step | Text", "1 | open", "2 | paint", "3 | close"],
      ["A|B|C", "Room | A: area | Price", "Hall | 4 | 5"],
      ["A|B|C", "Room | A | Price", "Hall | 4 | 5"],
      ["A|B", "Answer | Door", "A | red", "B | blue"],
      ["A|B", "Answer | Door", "A — Keep it | red", "B — Change it | blue"],
      ["A|B", "What | Paint A | Paint B"],
      ["A|B", "What | A week | B week"],
      ["yes|no", "Team | yes (votes) | no (votes)"],
      ["A|B", "What | A. Keep | B. Change"],
      ["A|B", "What | A:1 | B:2"],
      ["A|B", "What | Before"],
      // One heading is not two answers' column.
      ["Keep — now|Keep — later", "What | Keep"],
    ] as const) {
      expect([head, given(choices, head, ...rows).map((f) => f.check)]).toEqual([head, ["question-no-table"]]);
    }
    // An empty heading is no short form of an answer.
    expect(given("(a) Keep|(b) Drop", " | Cost", "(a) | 1", "(b) | 2").map((f) => [f.check, f.message.includes("«»")])).toEqual([["question-no-table", false]]);
  });
  test("a table that a component draws in its own way is not the answers'", () => {
    const rows = table("Option | Cost", "A | 4", "B | 9");
    const columns = table("Option | A | B", "Cost | 4 | 9");
    for (const [open, close] of [['<Chart kind="bars">', "</Chart>"], ['<Chart kind="range">', "</Chart>"], ["<StatusRows>", "</StatusRows>"], ["<SystemMap>", "</SystemMap>"], ["<DeltaTable>", "</DeltaTable>"], ['<Fold title="x">\n\n<Chart kind="bars">', "</Chart>\n\n</Fold>"]] as const) {
      for (const t of [rows, columns]) {
        const [check, message] = only(`${open}\n\n${t}\n\n${close}`, LIST);
        expect([open, check]).toEqual([open, "question-no-table"]);
        expect(message).toContain("no table directly in it with one column headed by each answer (A, B)");
      }
      // With no choices, it is not called missing.
      expect(run(card(`${open}\n\n${columns}\n\n${close}`).replace(' choices="A|B"', ""))[0]!.message).not.toContain("has no table");
    }
  });
  test("several tables: the one the reader stops at, then the one that is nearest to right", () => {
    expect(only(table("What | A — Keep | B — Change"), "text", table("What | A | A | B"), LIST)[1]).toContain("written twice");
    expect(only(quoted(TABLE), "text", table("What | A — Keep | B — Change"), LIST)[1]).not.toContain("inside");
    expect(only(table("What | A"), quoted(TABLE), LIST)[1]).toContain("inside a quote");
    expect(only(`<Fold title="x">\n\n${table("What | A — Keep | B — Change")}\n\n</Fold>`, "text", table("What | A — Keep | B — Change"), LIST)[1]).not.toContain("inside");
    // Another card's table is that card's.
    expect(checks(card(`<Question id="O2" choices="A|B">\n\n${TABLE}\n\n</Question>`, LIST))).toEqual(["question-no-table"]);
  });
  test("two things wrong with one table: one message with both", () => {
    const [, message] = only(quoted(table("What | A — Keep | B — Change")), LIST);
    expect(message).toContain("inside a quote");
    expect(message).toContain("write «A», not «A — Keep»");
  });
  test("a heading written twice, or two columns for the state before", () => {
    const [check, message] = only(table("What | A | A | B"), LIST);
    expect(check).toBe("question-table-not-drawn");
    expect(message).toContain("the heading «A» is written twice");
    expect(message).not.toContain("the state before");
    const before = only(table("What | Before | Today | A | B"), LIST);
    expect(before[0]).toBe("question-table-not-drawn");
    expect(before[1]).toContain("«Before» and «Today» name the state before more than once");
    expect(before[1]).not.toContain("written twice");
    // The reader stops at that table, so a good one after it is not the answer.
    expect(only(table("What | A | A | B"), "text", TABLE, LIST)[0]).toBe("question-table-not-drawn");
  });
  test("two choices the page shows alike", () => {
    const body = card(TABLE, LIST).replace('"A|B"', '"A|**A**|B"');
    const found = run(body);
    expect(found.map((f) => f.check as string)).toEqual(["question-table-not-drawn"]);
    expect(found[0]!.message).toContain("«A» and «**A**» look the same on the page");
    // With no table that is one fault, the missing table another.
    expect(run(body.replace(TABLE, "text")).map((f) => f.check as string)).toEqual(["question-table-not-drawn", "question-no-table"]);
  });
  test("a missing column: only in a table directly in the card, with nothing but answers beside the state before", () => {
    const abc = (head: string) => run(card(table(head), LIST).replace('"A|B"', '"A|B|C"'));
    for (const head of ["What | A | B", "What | Before | A | B", "A | B"]) {
      const found = abc(head);
      expect(found.map((f) => f.check)).toEqual(["question-table-partial"]);
      expect(found[0]!.message).toContain("none for C,");
    }
    expect(given("today|A|B", "What | Today | A")[0]!.message).toContain("none for B,");
    for (const head of ["What | A | B — Change", "What | A | Price", "a | B", "A: Keep | B"]) expect(abc(head).map((f) => f.check)).toEqual(["question-no-table"]);
    expect(only(quoted(table("What | A")), LIST)[0]).toBe("question-no-table");
    // Two tables with an answer each are one fault.
    expect(only(table("What | A"), "text", table("What | B"), LIST)[0]).toBe("question-table-partial");
  });
  test("a table inside something else beside one that is drawn: nothing", () => {
    expect(run(card(TABLE, quoted(TABLE), `<Fold title="x">\n\n${table("What | A — Keep | B")}\n\n</Fold>`, LIST))).toEqual([]);
  });
  test("a closed card is left alone, whatever is wrong with its table", () => {
    const log = "\n<DecisionLog>\n\n- **D1** — Done.\n- **O1** — Paint? Closed 2026-10-08 (D1).\n\n</DecisionLog>\n";
    for (const parts of [[quoted(TABLE), LIST], [table("What | A | A | B"), LIST], [table("What | A"), LIST], [LIST, TABLE], [table("What | A | B", "x | y | z | w"), LIST]]) {
      expect(checks(card(...parts) + log)).toEqual([]);
      expect(run(card(...parts))).toHaveLength(1);
    }
  });
  test("a table on a card with no choices is not called missing", () => {
    const [f, ...rest] = run(card(TABLE).replace(' choices="A|B"', ""));
    expect(rest).toEqual([]);
    expect(f!.check).toBe("question-no-table");
    expect(f!.message).toContain("has no choices=");
    expect(f!.message).not.toContain("has no table");
  });
});

describe("a row with more cells than headings", () => {
  const LONG = "| Size | Weight |\n|---|---|\n| 1 | 2 | 3 |";
  const message = (...parts: string[]) => {
    const found = run(card(...parts)).filter((f) => f.check === "question-table-cells");
    expect(found).toHaveLength(1);
    return found[0]!.message;
  };
  test("in the answers' table: the reader draws no boxes", () => {
    expect(message("| What | A | B |\n|---|---|---|\n| Door | red | blue | x |", LIST)).toContain("the reader draws no boxes");
  });
  test("in another table: only the extra cell", () => {
    for (const parts of [[TABLE, "text", LONG, LIST], [LONG, "text", TABLE, LIST], [LONG, LIST], [`> hi\n\n${LONG}`, "| What | A | A | B |\n|---|---|---|---|\n| 1 | 2 | 3 | 4 |", LIST]]) {
      const said = message(...parts);
      expect(said).toContain("Slack drops the extra cell");
      expect(said).not.toMatch(/boxes|wrong column|answers would/);
    }
    expect(message("> | What | A | B |\n> |---|---|---|\n> | 1 | 2 | 3 | 4 |", LIST)).not.toContain("boxes");
    // An answer table that is not drawn for another reason either.
    expect(message("| What | A — Keep | B |\n|---|---|---|\n| 1 | 2 | 3 | 4 |", LIST)).not.toContain("boxes");
  });
});

describe("names from the code", () => {
  test("found", () => {
    expect(codeNames("Run `bun test` on `x`, then renderInboxBody and load().")).toEqual(["bun test", "x", "renderInboxBody", "load()"]);
    expect(codeNames("In src/web/a.ts, question_hash, wiki-check.ts and (README.md).")).toEqual(["src/web/a.ts", "question_hash", "wiki-check.ts", "README.md"]);
    expect(codeNames("POST /api/wiki, [the file](https://x.y/a_b) and [[some_page|the plan]]")).toEqual(["/api/wiki"]);
  });
  /** Each word on its own in a sentence, so one wrong answer names itself. */
  const each = (words: string[]) => words.map((w) => [w, codeNames(`We use ${w} here, and (${w}).`)]);
  test("not found in ordinary words", () => {
    expect(codeNames("Yes/no, and/or, og/eller, 24/7, 1/2 and https://example.com/a_b. GitHub, iPhone, eBay, e.g. **bold** _it_, Node.js?")).toEqual([]);
  });
  test("a product called something.js is no file, a file is", () => {
    const products = ["Node.js", "Next.js", "D3.js", "three.js", "postgres.js", "Node.js-based", "Node.js's", "React/Next.js", "Node.js/three.js"];
    expect(each(products)).toEqual(products.map((w) => [w, []]));
    const files = ["question.ts", "index.js", "lint.ts", "person.js", "App.js", "src/util/person.js", "vendor/three.min.js"];
    expect(each(files)).toEqual(files.map((w) => [w, [w]]));
  });
  test("a file name with Norwegian letters is one whole name", () => {
    const files = ["årsavregning.mdx", "plans/årsavregning.mdx", "plans/på-gang.mdx", "shed.på-gang.mdx", "plans/årsavregning.mdx".normalize("NFD")];
    expect(each(files)).toEqual(files.map((w) => [w, [w]]));
    expect(codeNames("In plans/årsavregning.mdx:40 and søknad.ts-filen.")).toEqual(["plans/årsavregning.mdx", "søknad.ts"]);
  });
  test("a slash between words or units is no path", () => {
    const prose = ["CI/CD", "A/B", "S1/S2", "he/she", "på/av", "input/output", "light/dark", "record/replay", "kr/mnd", "$30/month", "km/t", "n/a", "RuneLind/muninn#1049", "å/ø/æ", "passed/failed/skipped", "dry-run/armed", "docs/tests", ".NET/Java", ".md/.mdx", "arm/silence/", "@anna/@bo"];
    expect(each(prose)).toEqual(prose.map((w) => [w, []]));
    // A slash right after code joins it to a word; it does not open a path.
    expect(codeNames("The `a`/URL and **`b`**/address pair")).toEqual(["a", "b"]);
  });
  test("a path is a name", () => {
    const paths = ["/api/wiki", "/chat", "./tools", "../shed/door", "~/shed", "~/.shed", "src/web", "muninn/src/web", "docs/", "bots/anna/", ".github/workflows", "tools/door.ts", "hooks/README.md", "@shed/paint"];
    expect(each(paths)).toEqual(paths.map((w) => [w, [w]]));
  });
  test("a line number or an ending is not part of the name", () => {
    for (const w of ["lint.ts:40", "lint.ts:40-52,60", "lint.ts's", "lint.ts’s", "lint.ts-filen", "lint.ts:40's"]) expect([w, codeNames(`In ${w}.`)]).toEqual([w, ["lint.ts"]]);
    expect(codeNames("SHED_URL=10.0.0.1:80")).toEqual(["SHED_URL=10.0.0.1:80"]);
    expect(codeNames("The src/lint.ts-filen, a_b[0][1] and 25_000 rows")).toEqual(["src/lint.ts", "a_b[0][1]"]);
    expect(codeNames("src/lint.ts:40 and /chat's, load()-kallet, renderBox's, renderBox-kallet, a_b's")).toEqual(["src/lint.ts", "/chat", "load()", "renderBox", "a_b"]);
  });
  test("only empty brackets make a word a call", () => {
    expect(codeNames("The part(ies), day(s)/week, barn(a), note(1), file(s), 8.3(b), O(n), load(x), shed.paint(door) and mix(red, blue).")).toEqual([]);
    expect(codeNames("(load()) and (see load().), then (`y`) and `load(x)`")).toEqual(["y", "load(x)", "load()"]);
  });
  test("a name before a bracket is a name without it", () => {
    expect(codeNames("renderBox(card), load_x(red, blue), lint.ts(40), file_name(s), a_b(f(x), y) and c_d(f(x))")).toEqual(["renderBox", "load_x", "lint.ts", "file_name", "a_b", "c_d"]);
    // Brackets inside a name are part of it.
    expect(codeNames("a_b(1).mdx, src/(shed) and src/(shed)/door.ts")).toEqual(["a_b(1).mdx", "src/(shed)", "src/(shed)/door.ts"]);
  });
  test("double underscores are part of the name, one pair is emphasis", () => {
    expect(codeNames("In __init__, _question_hash_, _private_name and _two words_ or **__main__**.")).toEqual(["__init__", "question_hash", "_private_name", "__main__"]);
    expect(codeNames("__two words__, (__three small words.__) and __two\nlines__")).toEqual([]);
    expect(codeNames("__use load_x now__, __dirname, __init__ and __main__")).toEqual(["load_x", "__dirname", "__init__", "__main__"]);
    expect(codeNames("my__door and x__")).toEqual(["my__door"]);
  });
  test("a link counts by the text it shows", () => {
    expect(codeNames("[x][ref_1] and [the door_a][ref_2]\n\n[ref_1]: https://x.y/z\n[ref_2]: ./a_b")).toEqual(["door_a"]);
    expect(codeNames("[[some_page]], [[a_page|the plan]] and [[other-page]]")).toEqual(["some_page"]);
    // Code is taken as written: nothing in it is a link.
    expect(codeNames("Write `[[page]]` or `[text](door)`, see [`load`](./x_y) and [[a_page|the `plan`]]")).toEqual(["[[page]]", "[text](door)", "load", "plan"]);
  });
});

describe("«In short», «What» and «How»", () => {
  const parts = (body: string) => writtenParts(page(body)).map((p) => [p.part, p.names]);
  test("the box's lead, without More and the words on the page", () => {
    expect(parts("<Tldr>\n\nWe paint `door`.\n\n<More>\n\nIn `src/a.ts`.\n\n</More>\n\n<Glossary>\n\n- **`paint`**: colour\n\n</Glossary>\n\n</Tldr>\n")).toEqual([["In short", ["door"]]]);
  });
  test("paragraphs and list items, both languages, up to the next bold lead", () => {
    expect(parts("**What.** A door.\n\n**How.** Call `a`.\n\nThen:\n\n- b_c\n\n**Why.** `no`\n\n**How:** plain")).toEqual([["What", []], ["How", ["a", "b_c"]], ["How", []]]);
    expect(parts("- **Hva:** en `dør`\n- **Hvordan.** med pensel\n- **Hvorfor:** `x`")).toEqual([["What", ["dør"]], ["How", []]]);
    expect(parts("**However** `x`\n\n**What we do** `y`\n\n```\n**How.** `z`\n```")).toEqual([]);
    expect(parts("<Fold title=\"x\">\n\n**How.** `z`\n\n</Fold>\n\n**How.** ok\n\n## `h`\n\n`i`")).toEqual([["How", []], ["How", []]]);
  });
  const at = (body: string) => writtenParts(page(body)).map((p) => [p.part, p.names, p.line]);
  test("two parts in one paragraph, each with its own text and line", () => {
    expect(at("**What.** `a`\n**How.** `x`\n`y`")).toEqual([["What", ["a"], 6], ["How", ["x", "y"], 7]]);
    expect(at("**What.** `a` **How.** `x`\nand **What:** `b`")).toEqual([["What", ["a"], 6], ["How", ["x"], 6], ["What", ["b"], 7]]);
    // Any other label on a line of its own ends the part; a bold word there does not.
    expect(at("**How.** `x`\n**Why.** `no`")).toEqual([["How", ["x"], 6]]);
    expect(at("**How.** Paint the\n**big** door with `x`, and see\n**how** `y` dries")).toEqual([["How", ["x", "y"], 6]]);
    // Outside a part, the word in the middle of a sentence opens none.
    expect(at("Each has a **How.** `x`\n\n**How.** `z`")).toEqual([["How", ["z"], 8]]);
    expect(at("**What.** `a` (**How.** below), `see **How.** there`, `b`")).toEqual([["What", ["a", "see **How.** there", "b"], 6]]);
    expect(at("Intro\n**How.** `z`")).toEqual([["How", ["z"], 7]]);
  });
  test("a list under a part, with an item that opens the next", () => {
    expect(at("**What.** `a`\n\n- `b`\n- **How.** `x`\n  `y`\n\n  `z`\n  - `w`\n- `later`\n\n`after`")).toEqual([["What", ["a", "b"], 6], ["How", ["x", "y", "z", "w"], 9]]);
    expect(at("**How.** `a`\n\n- **Fast:** `b`\n- `c`\n\n`d`")).toEqual([["How", ["a", "b", "c", "d"], 6]]);
    expect(at("- Shed\n  - **What.** `a`\n  - **How.** `x`\n- **What.** `b` **How.** `y`")).toEqual([["What", ["a"], 7], ["How", ["x"], 8], ["What", ["b"], 9], ["How", ["y"], 9]]);
  });
  test("a bold label that opens a paragraph in a list item ends the part", () => {
    expect(at("- **How.** `x`\n\n  **Why.** `no`\n\n  `no`\n- **What.** `a`\n\n  **How.** `y`")).toEqual([["How", ["x"], 6], ["What", ["a"], 11], ["How", ["y"], 13]]);
    expect(at("**How.** `x`\n\n- `y`\n\n  **Why** `no`")).toEqual([["How", ["x", "y"], 6]]);
  });
  test("inside a sentence only the clear forms open a part", () => {
    for (const word of ["**what** —", "**how**?", "**How**?", "**How?**", "**How —**", "**How** –", "**how.**", "**how:**", "**hva**:"]) {
      expect([word, at(`**What.** We say ${word} \`a\``)]).toEqual([word, [["What", ["a"], 6]]]);
      // At the start of a line it does.
      expect([word, at(`**What.** We say\n${word} \`a\``).length]).toEqual([word, 2]);
    }
    expect(at("**What.** The word **How.**, then `a`")).toEqual([["What", ["a"], 6]]);
    expect(at("**What.** `a`\n  **How.** `b`")).toEqual([["What", ["a"], 6], ["How", ["b"], 7]]);
    for (const word of ["**How.**", "**How:**", "**How**:", "**Hvordan.**", "**Hvordan:**"]) expect([word, at(`**What.** \`a\` ${word} \`b\``)]).toEqual([word, [["What", ["a"], 6], ["How", ["b"], 6]]]);
    for (const word of ["**What.**", "**Hva:**"]) expect([word, at(`**How.** \`a\` ${word} \`b\``)]).toEqual([word, [["How", ["a"], 6], ["What", ["b"], 6]]]);
  });
  test("a question mark or a dash after the word", () => {
    for (const lead of ["**How?**", "**How —**", "**How –**", "**How** —", "**How**?", "**How**", "**Hvordan?**"]) expect([lead, at(`**What?** \`a\`\n\n${lead} \`x\``)]).toEqual([lead, [["What", ["a"], 6], ["How", ["x"], 8]]]);
  });
  test("a quote and a heading open no part, and take no line from one", () => {
    expect(at("> **How.** `q`\n\n### How\n\n`h`\n\n```\n**How.** `z`\n```\n\n<Callout>\n\n**How.** `x`\n\n</Callout>")).toEqual([["How", ["x"], 18]]);
    // Under an open part they are its text; a component ends the part in it and before it.
    expect(at("**How.** `a`\n\n> `q`\n\n| `t` |\n|---|\n| `u` |")).toEqual([["How", ["a", "q", "t", "u"], 6]]);
    expect(at("**What.** `a`\n\n<Callout>\n\n`b`\n\n**How.** `x`\n\n</Callout>\n\n`y`")).toEqual([["What", ["a"], 6], ["How", ["x"], 12]]);
    expect(at("**How.** `a`\n\n### How\n\n`h`")).toEqual([["How", ["a"], 6]]);
    expect(at("`code`\n\n<Tldr>\n\n`a`\n\n</Tldr>\n\n<Callout>**How.** `x`</Callout>")).toEqual([["In short", ["a"], 8], ["How", ["x"], 14]]);
  });
  test("a term in the page's own words is explained, in every part", () => {
    const words = (...items: string[]) => `<Tldr>\n\nWe use \`paint\` and \`glue\`.\n\n<Glossary>\n\n${items.join("\n")}\n\n</Glossary>\n\n</Tldr>\n\n**What.** \`paint\` and \`glue\`.\n\n**How.** \`paint\` and \`glue\`.`;
    const each = (name: string) => (["In short", "What", "How"] as const).map((p) => [p, [name]] as [typeof p, string[]]);
    const glue = each("glue");
    for (const term of ["- **`paint`**: colour", "- **paint:** colour", "- **Paint** — colour", "A **paint** is a colour."]) expect(parts(words(term))).toEqual(glue);
    // Only the term is explained, not a word in its definition.
    expect(parts(words("- **paint:** colour, not `glue`"))).toEqual(glue);
    expect(parts(words("- **paints:** colours", "- **`glue`:** sticks"))).toEqual(each("paint"));
    expect(run(words("- **paint:** a", "- **glue:** b"))).toEqual([]);
    const how = (text: string, term: string) => parts(`**How.** ${text}\n\n<Glossary>\n\n- **${term}:** x\n\n</Glossary>\n`)[0]![1];
    expect(how("load() then `x`", "load")).toEqual(["x"]);
    // The glossary cuts a term's last colon, so a name ending in one is compared without it.
    expect(how("`sister:` then `x:`", "sister:")).toEqual(["x:"]);
    expect(how("`sister:a`", "sister:")).toEqual(["sister:a"]);
    expect(how("`x` and `bun  test`", "bun test")).toEqual(["x"]);
    expect(how("`loadAll` and `load`", "load")).toEqual(["loadAll"]);
    expect(how("src/load.ts and `reload`", "load")).toEqual(["reload", "src/load.ts"]);
    // A capital inside the term is matched letter for letter, as the reader's marks are.
    expect(how("`loadall` and `LoadAll`", "loadAll")).toEqual(["loadall"]);
    expect(how("`the plan`", "[[some-page|the plan]]")).toEqual([]);
    expect(how("`fa\u030ar`", "f\u00e5r")).toEqual([]);
  });
  test("a name in a fold is not on the first look", () => {
    expect(parts("<Tldr>\n\nWe paint `door`.\n\n<Fold title=\"x\">\n\nIn `src/a.ts`.\n\n</Fold>\n\n</Tldr>\n")).toEqual([["In short", ["door"]]]);
    expect(parts("<Fold title=\"x\">\n\n<Tldr>\n\nWe paint `door`.\n\n</Tldr>\n\n</Fold>\n")).toEqual([["In short", []]]);
    // A whole part in a fold keeps its place in the count, with nothing to report.
    expect(run("<Fold title=\"x\">\n\n<Callout>\n\n**What.** `y`\n\n- `w`\n\n</Callout>\n\n- **How.** `z`\n\n</Fold>\n\n**How.** `q`").map((f) => [f.line, /«How».*«q»/.test(f.message)])).toEqual([[20, true]]);
  });
  test("one finding per part, at its line, the list cut", () => {
    const [f, ...rest] = run("**What.** A door.\n\n**How.** `a` `b` `c` `d` `e` `f` `g` `h`");
    expect(rest).toEqual([]);
    expect(f).toMatchObject({ check: "code-names", severity: "info", line: 8 });
    expect(f!.message).toContain("«How» uses names from the code: «a», «b», «c», «d», «e», «f» and 2 more");
  });
});

describe("where they run", () => {
  test("not on a culled page or plain markdown", () => {
    expect(run(card(LIST), { ...REF, culled: true })).toEqual([]);
    expect(run(card(LIST), { ...REF, relPath: "a.md" })).toEqual([]);
  });
  test("never in the wiki's own lint", () => {
    for (const c of WRITING_CHECKS) expect(LINT_CHECKS as readonly string[]).not.toContain(c);
    const found = checkPageText(REF, page(`${card(LIST)}\n**How.** \`a\``), []);
    expect(found.filter((f) => (WRITING_CHECKS as readonly string[]).includes(f.check))).toEqual([]);
  });
});

describe("a table with ticks and prices the reader does not add up", () => {
  const H = "| Part | Price | A | B |\n|---|---|---|---|";
  const found = (...lines: string[]) => run(card(lines.join("\n"), LIST));
  const FORMS = "Write each price as `$30`, `$30–80`, `$1,200`, `1 200 kr` or `1 200–1 500 kr`, the whole amount with two decimals at most, and in a range an en dash and the low end first; `/month`, `/year` or `/week` may follow. Each price is for the whole row. `0 kr` or `$0` is fine for a row that costs nothing";
  /** The one finding's reason, before the forms, which stand there once. */
  const why = (...lines: string[]) => {
    const all = found(...lines);
    expect(all.map((f) => [f.check, f.severity])).toEqual([["question-table-prices", "info"]]);
    const parts = all[0]!.message.split(`. ${FORMS}. If the rows are not parts with a price each, leave the table as it is. Only add or change`);
    expect(parts).toHaveLength(2);
    return parts[0]!.split("the reader adds nothing up. ")[1]!;
  };
  /** A row's fault does not depend on the total. */
  const T = (price: string) => `| **Total** | ${price} | | |`;
  test("the first row whose cell is no price is named, with the cell; so is the total", () => {
    expect(why(H, "| Spade | $5 | ✓ | ✓ |", "| Rake | $30-80 | | ✓ |", "| Hoe | 10k | | ✓ |", T("10k"))).toBe("In the column «Price», row «Rake» is no price the reader can add up: $30-80");
    expect(why(H, "| Spade | | ✓ | ✓ |", T(""))).toBe("In the column «Price», row «Spade» is no price the reader can add up: the cell is empty");
    expect(why(H, "| Spade | $5 | ✓ | ✓ |", T(""))).toBe("In the column «Price», row «Total» is no price the reader can add up: the cell is empty");
    expect(why(H, "| Spade | $5 | ✓ | ✓ |", T("5"))).toBe("In the column «Price», row «Total» is no price the reader can add up: 5");
    // Plain words, and a struck price, too.
    expect(why("| Part | **Cost** | A | B |\n|---|---|---|---|", "| [Spade](https://example.com) | five | ✓ | ✓ |", T("$5"))).toBe("In the column «Cost», row «Spade» is no price the reader can add up: five");
    for (const cell of ["$5/stk", "5 kr/stk", "$5/each", "$5/uniter", "$5/hour", "900 kr/time"]) expect(why(H, `| Spade | ${cell} | ✓ | |`, T(cell))).toBe(`In the column «Price», row «Spade» is no price the reader can add up: ${cell}`);
    expect(found(H, "| Spade | $5/month | ✓ | |", T("$5/month"))).toEqual([]);
  });
  test("a price with markup that hides something, and a range in shorthand, each in words of its own", () => {
    for (const cell of ["~~$5~~", "[$5](https://example.com)", "[[$5]]", "[[offers|$5]]"]) {
      expect([cell, why(H, "| Spade | $5 | ✓ | |", `| Rake | ${cell} | | ✓ |`, T("$10"))]).toEqual([cell, "In the column «Price», row «Rake» has a link, struck text or other markup in it, so write the price alone: $5"]);
    }
    expect(why(H, "| Spade | 10–15 000 kr | ✓ | |", T("10–15 000 kr"))).toBe("In the column «Price», row «Spade» has a low end a thousandth of the high one or less, which looks like a short way to write it, so write both ends in full: 10–15 000 kr");
  });
  test("a price written another way than the rows above it", () => {
    const rake = (one: string, two: string) => why(H, `| Spade | ${one} | ✓ | ✓ |`, `| Rake | ${two} | | ✓ |`, T(one));
    for (const two of ["€5", "5 USD"]) expect(rake("$30", two)).toBe(`In the column «Price», row «Rake» has another currency than the rows above, or writes it another way, and all rows need the same one: ${two}`);
    expect(rake("30 kr", "5 NOK")).toContain("another currency");
    for (const two of ["$5", "$5/week"]) expect(rake("$30/month", two)).toBe(`In the column «Price», row «Rake» has another /word after its price than the rows above, or none, and all rows need the same one: ${two}`);
    for (const [one, two] of [["$0.25", "$0,5"], ["$1,200", "$0,5"], ["0,5 kr", "0.25 kr"], ["$3", "$0.5–0,75"]] as const) {
      expect(rake(one, two)).toBe(`In the column «Price», row «Rake» uses a dot or a comma another way than the rest of the column: ${two}`);
    }
    // The total is held to the same.
    for (const [total, words] of [["€5", "another currency"], ["$5/month", "another /word"], ["$5,0", "uses a dot or a comma"]] as const) expect(why(H, "| Spade | $4.5 | ✓ | |", "| Rake | $0.5 | | |", T(total))).toMatch(new RegExp(`row «Total» .*${words}`));
  });
  test("two columns with money or a price's name: keep one", () => {
    for (const [head, cell] of [["Cost", "$6"], ["Freight", "$6"], ["Price each", "6"], ["Enhetspris", "x"], ["Left (kr)", "6"], ["Today", "$6"], ["Note", "saves $6"]] as const) {
      expect(why(`| Part | Price | ${head} | A | B |\n|---|---|---|---|---|`, `| Spade | $5 | ${cell} | ✓ | |`)).toBe(
        `«Price» and «${head}» each hold money or are named as a price: keep one column with money, called \`Price\` or \`Pris\`, with the whole price of the row in it`,
      );
    }
    expect(why("| Part | Freight | Toll | A | B |\n|---|---|---|---|---|", "| Spade | $5 | $6 | ✓ | |")).toStartWith("«Freight» and «Toll» each hold money");
  });
  test("money in a column with another name: give it the name, also for the state before", () => {
    const NAME = "The column with money is not named as the price: call it `Price` or `Pris`, that word alone, with the whole price of the row in it";
    for (const head of ["Freight", "", "Prices left", "Today", "Price (est.)", "Price each"]) {
      expect(why(`| Part | ${head} | A | B |\n|---|---|---|---|`, "| Spade | $5 | ✓ | |", "| Rake | from $9 up | | ✓ |")).toBe(NAME);
    }
    // One cell is enough, and it need not be a price that can be read.
    expect(why("| Part | Note | A | B |\n|---|---|---|---|", "| Spade | red | ✓ | |", "| Rake | about 30-40 usd | | ✓ |")).toBe(NAME);
    // A heading alone says it too.
    for (const head of ["Estimated cost (NOK)", "Budget, kr", "Total price", "Totalpris"]) expect(why(`| Part | ${head} | A | B |\n|---|---|---|---|`, "| Spade | 1200 | ✓ | |")).toBe(NAME);
  });
  test("a first column that does not name the rows: put the names there", () => {
    const said = (head: string) => `The first column «${head}» does not say what each row is: put the name of each thing in the first column`;
    expect(why("| Step | What | Price | A | B |\n|---|---|---|---|---|", "| 1 | Spade | $50-60 | ✓ | |", "| **Total** | | $50 | | |")).toBe(said("Step"));
    expect(why("| | What | Price | A | B |\n|---|---|---|---|---|", "| 1 | Spade | $50 | ✓ | |")).toStartWith("The first column does not say");
    expect(why("| A | B | Price |\n|---|---|---|", "| ✓ | | $4 |")).toBe(said("A"));
    expect(why("| Before | A | B | Price |\n|---|---|---|---|", "| old | ✓ | | $4 |")).toBe(said("Before"));
  });
  const NO_TOTAL = "No total is found: end the table with a total, its whole name in bold, the only bold name, and the whole prices added up";
  test("no total, and no sum to copy", () => {
    const SPADE = "| Spade | $17 | ✓ | |", RAKE = "| Rake | $24 | | ✓ |";
    const tables = [
      [SPADE, RAKE], [SPADE, RAKE, "| Total | $41 | | |"], [SPADE, RAKE, "| **Total** (max) | $41 | | |"], [SPADE, RAKE, "| **Total** | $41 | | |", "| Hoe | $0 | | |"],
      ["| **Spade** | $17 | ✓ | |", "| **Rake** | $24 | | ✓ |", "| **Total** | $41 | | |"], [SPADE, "| **Rake** | $24 | | ✓ |", "| **Total** | $41 | | |"], [SPADE, "| | | | |", RAKE],
    ];
    for (const rows of tables) {
      expect([rows, why(H, ...rows)]).toEqual([rows, NO_TOTAL]);
      expect(found(H, ...rows.filter((r) => !r.includes("$41")))[0]!.message).not.toContain("41");
    }
    // What stands in the way of a total comes first.
    expect(why(H, SPADE, "| Total | $17 | $17 | $0 |")).toBe("Row «Total» has «$17» under an answer: write only a ✓ there, with no link and not struck, or leave the cell empty");
  });
  test("a total that is not what the rows add up to: both numbers, and no advice to copy one", () => {
    const REST = "Find out why before you change a number. If an answer builds one row or the other, no sum fits: leave the table as it is. If a price is for one piece or one hour, or a row includes another, write what the row costs alone. If tax is only in the total, give it a row. A discount or a rounded total does not add up";
    expect(why(H, "| Spade | $17–20 | ✓ | |", "| Rake | ~$24 | | ✓ |", T("$41"))).toBe(`The total «Total» says $41, but the rows above it add up to ~$41–44. ${REST}`);
    expect(why(H, "| Spade | 900,50 kr | ✓ | |", "| Rake | 1 200 kr | | ✓ |", "| **I alt** | 2 000 kr | | |")).toBe(`The total «I alt» says 2 000 kr, but the rows above it add up to 2 100,50 kr. ${REST}`);
  });
  /** Each table with the total a sensible writer gives it, and what the check
   *  says. The plain sum of the rows is another number, or the total is nowhere
   *  the reader looks. */
  const NOT_ADDED: Record<string, [said: string, ...lines: string[]]> = {
    "a price for one, and how many": ["The total «Total» says $65, but the rows above it add up to $8.", "| Part | Qty | Price | A | B |", "| Chair | 5 | $3 | ✓ | |", "| Lamp | 10 | $5 | | ✓ |", "| **Total** | 15 | $65 | | |"],
    "the same in Norwegian": ["The total «Totalt» says 65 kr, but the rows above it add up to 8 kr.", "| Del | Antall | Pris | A | B |", "| Stol | 5 | 3 kr | ✓ | |", "| Lampe | 10 | 5 kr | | ✓ |", "| **Totalt** | 15 | 65 kr | | |"],
    "a price per hour": ["row «Plumber» is no price the reader can add up: $100/hour", "| Part | Price | Hours | A | B |", "| Plumber | $100/hour | 3 | ✓ | |", "| Painter | $50/hour | 4 | | ✓ |", "| **Total** | $500 | 7 | | |"],
    "a price per hour with no tail": ["says $500, but the rows above it add up to $150.", "| Part | Price | Hours | A | B |", "| Plumber | $100 | 3 | ✓ | |", "| Painter | $50 | 4 | | ✓ |", "| **Total** | $500 | 7 | | |"],
    "a price per month, and how many": ["row «Total» has another /word after its price", "| Part | Price | Months | A | B |", "| Server | $5/month | 3 | ✓ | |", "| Backup | $2/month | 12 | | ✓ |", "| **Total** | $39 | | | |"],
    "a price for one beside the row's price": ["«Unit price» and «Price» each hold money", "| Part | Unit price | Price | A | B |", "| Chair | $3 | $15 | ✓ | |", "| Lamp | $5 | $50 | | ✓ |", "| **Total** | | $65 | | |"],
    "numbered rows, the total's name in the second column": ["The first column «#» does not say what each row is", "| # | What | Price | A | B |", "| 1 | Spade | $50 | | ✓ |", "| 2 | Rake | $30 | ✓ | ✓ |", "| 3 | Total | $80 | | ✓ |"],
    "the same in bold": ["The first column «#» does not say", "| # | What | Price | A | B |", "| 1 | Spade | $50 | | ✓ |", "| 2 | Rake | $30 | ✓ | ✓ |", "| 3 | **Total** | $80 | | ✓ |"],
    "the same with a bold number": ["The first column «#» does not say", "| # | What | Price | A | B |", "| 1 | Spade | $50 | | ✓ |", "| 2 | Rake | $30 | ✓ | ✓ |", "| **3** | **Total** | $80 | | |"],
    "steps with a letter in one": ["No total is found", "| Step | What | Price | A | B |", "| 1 | Spade | $50 | | ✓ |", "| 2a | Rake | $30 | ✓ | ✓ |", "| 2b | Hoe | $10 | | ✓ |", "| 3 | Total | $90 | | ✓ |"],
    "All three": ["No total is found", "| Part | Price | A | B |", "| Spade | $5 | ✓ | |", "| Rake | $6 | | |", "| Hoe | $7 | | |", "| All three | $18 | | ✓ |"],
    "Alle tre": ["No total is found", "| Del | Pris | A | B |", "| Spade | 5 kr | ✓ | |", "| Rive | 6 kr | | |", "| Hakke | 7 kr | | |", "| Alle tre | 18 kr | | ✓ |"],
    "Begge deler": ["No total is found", "| Del | Pris | A | B |", "| Spade | 5 kr | ✓ | |", "| Rive | 6 kr | | |", "| Begge deler | 11 kr | | ✓ |"],
    "a plain total under the rows, and the real one": ["says $11, but the rows above it add up to $22.", "| Part | Price | A | B |", "| Spade | $5 | ✓ | |", "| Rake | $6 | | |", "| Both of them | $11 | | ✓ |", "| **Total** | $11 | | |"],
    "a subtotal in the middle": ["says $15, but the rows above it add up to $26.", "| Part | Price | A | B |", "| Spade | $5 | ✓ | |", "| Rake | $6 | | |", "| Subtotal | $11 | | |", "| Paint | $4 | | ✓ |", "| **Total** | $15 | | |"],
    "a bold subtotal in the middle": ["says $15, but the rows above it add up to $26.", "| Part | Price | A | B |", "| Spade | $5 | ✓ | |", "| Rake | $6 | | |", "| **Subtotal** | $11 | | |", "| Paint | $4 | | ✓ |", "| **Total** | $15 | | |"],
    "monthly beside one-off, with tails": ["row «Setup» has another /word", "| Part | Price | A | B |", "| Server | $5/month | ✓ | |", "| Setup | $100 | | ✓ |", "| **First year** | $160 | | |"],
    "monthly beside one-off, with no tails": ["says $160, but the rows above it add up to $105.", "| Part | Price | A | B |", "| Server, per month | $5 | ✓ | |", "| Setup, once | $100 | | ✓ |", "| **First year** | $160 | | |"],
    "a range in shorthand": ["row «Tak» has a low end a thousandth", "| Del | Pris | A | B |", "| Tak | 10–15 000 kr | ✓ | |", "| Vegg | 2 000 kr | | ✓ |", "| **Totalt** | 12 000–17 000 kr | | |"],
    "a discount": ["says $72, but the rows above it add up to $80.", "| Part | Price | A | B |", "| Spade | $50 | ✓ | |", "| Rake | $30 | | ✓ |", "| **Both, 10% off** | $72 | | |"],
    "a discount as a row": ["row «Discount» is no price the reader can add up: -$5", "| Part | Price | A | B |", "| Spade | $50 | ✓ | |", "| Discount | -$5 | ✓ | |", "| **Total** | $45 | | |"],
    "a discount as a plain number": ["says $45, but the rows above it add up to $55.", "| Part | Price | A | B |", "| Spade | $50 | ✓ | |", "| Discount | $5 | ✓ | |", "| **Total** | $45 | | |"],
    "a row that includes another": ["says $25, but the rows above it add up to $35.", "| Part | Price | A | B |", "| Basic | $10 | ✓ | |", "| Pro, with Basic in it | $25 | | ✓ |", "| **Total** | $25 | | |"],
  };
  test("tables whose prices must not be added up, with their total and without it", () => {
    for (const [what, [said, head, ...rows]] of Object.entries(NOT_ADDED)) {
      const top = `${head}\n${head!.replace(/[^|]+/g, "---")}`;
      expect([what, why(top, ...rows).includes(said)]).toEqual([what, true]);
      if (rows.at(-1)!.startsWith("| **")) expect([what, found(top, ...rows.slice(0, -1)).map((f) => f.check)]).toEqual([what, ["question-table-prices"]]);
    }
  });
  test("a total with a sum per answer", () => {
    for (const cell of ["$5", "5 kr", "–", "best", "[✓](https://example.com)"]) {
      expect(why(H, "| Spade | $5 | ✓ | |", `| **Total** | $5 | ${cell} | |`)).toBe(`The total «Total» has «${cell.replace(/^\[(.)\].*/, "$1")}» under an answer: leave those cells empty, since the reader adds up the prices`);
    }
  });
  test("a mark under an answer that is no ✓", () => {
    const MARKS = ["–", "-", "—", "x", "X", "✅", "✔", "✔️", "❌", "✗", "yes", "no", "Ja", "NEI", "✓?", "[✓](https://example.com)", "~~✓~~", "$7", "2", "7 kr"];
    for (const mark of MARKS) {
      const shown = mark.replace(/^(?:\[(.)\].*|~~(.)~~)$/, "$1$2");
      expect(why(H, "| Spade | $5 | ✓ | |", `| Rake | $5 | | ${mark} |`)).toBe(`Row «Rake» has «${shown}» under an answer: write only a ✓ there, with no link and not struck, or leave the cell empty`);
    }
    // A heading with a price's name in it is enough, and a bold name at the end is a total whatever it says.
    expect(why(H.replace("Price", "Price each"), "| Spade | $5 | x | |")).toStartWith("Row «Spade» has «x»");
    expect(why(H.replace("Price", "Price each"), "| Spade | $5 | ✓ | 2 |")).toStartWith("Row «Spade» has «2»");
    expect(why(H, "| Spade | $5 | ✓ | |", "| **Both parts** | $5 | best | |")).toStartWith("The total «Both parts» has «best»");
    // With no ✓ at all, only when a column is named as a price and no answer has a number.
    for (const mark of MARKS.slice(0, -3)) {
      expect([mark, found(H, `| Spade | $5 | ${mark} | |`).map((f) => f.check)]).toEqual([mark, ["question-table-prices"]]);
      expect([mark, found(H.replace("Price", "Freight"), `| Spade | $5 | ${mark} | |`).length]).toEqual([mark, mark.includes("✓") && mark !== "✓?" ? 1 : 0]);
    }
    for (const value of ["$7", "2", "7 kr"]) {
      expect(found(H, `| Spade | $5 | ${value} | 3 |`)).toEqual([]);
      // Numbers beside a ✓, and the money is the state before: an ordinary comparison.
      expect(found(H.replace("Price", "Today"), `| Rent a month | $5 | ${value} | 3 |`, "| Works offline | | ✓ | |")).toEqual([]);
    }
  });
  /** A part of each reason's words. */
  const REASONS = {
    names: "does not say what each row is", "no-total": "No total is found", sum: "but the rows above it add up to", "total-cell": "The total «Total» has «$9»", answer: "write only a ✓ there", columns: "each hold money or are named as a price", "column-name": "is not named as the price",
    markup: "or other markup in it", form: "is no price the reader can add up", range: "a thousandth of the high one", currency: "another currency", tail: "another /word", mark: "uses a dot or a comma another way",
  };
  test("every table with a ✓ and a price's name or money is a package, or the check says why not", () => {
    // Each column of choices starts with the plain one; the second value says if a
    // package can have it. Every table with one or two that are not plain.
    const CHOICES: (readonly [string, boolean | null])[][] = [
      [["Part", true], ["#", true]],
      [["Price", true], ["pris", true], ["Price each", false], ["Fee (NOK)", false], ["Freight", false]],
      [["Note", true], ["Price before", false], ["Left, €", false], ["Today", true], ["Qty", true]],
      [["3 days", true], ["$4", false]],
      [["$5", true], ["$5.75", true], ["$10–15,000", false], ["[$5](https://example.com)", false], ["", false], ["$5/hour", false], ["€5", false], ["$5/month", false], ["$0,5", false]],
      [["Rake", true], ["**Rake**", false], ["numbers", false]],
      [["", true], ["✓", true], ["–", false], ["ja", false], ["~~✓~~", false], ["later", null]],
      [["right", true], ["wrong", false], ["empty", false], ["plain", false], ["none", false], ["a sum for A", false]],
    ];
    const tables = new Map<string, (readonly [string, boolean | null])[]>();
    const plain = CHOICES.map((c) => c[0]!);
    CHOICES.forEach((one, i) => one.forEach((a) => CHOICES.forEach((two, j) => i < j && two.forEach((b) => {
      const picked = plain.with(i, a).with(j, b);
      tables.set(picked.map(([word]) => word).join("|"), picked);
    }))));
    let packages = 0;
    const said = new Set<string>();
    for (const picked of tables.values()) {
      const [part, head, beside, note, price, name, cell, last] = picked.map(([word]) => word);
      const right = price === "$5.75" ? "$11" : "$10.25";
      const TOTAL = { right: `| **Total** | ${right} | | | |`, wrong: "| **Total** | $10.26 | | | |", empty: "| **Total** | | | | |", plain: `| Total | ${right} | | | |`, none: "", "a sum for A": `| **Total** | ${right} | | $9 | |` }[last!]!;
      const rows = [`| ${part} | ${head} | ${beside} | A | B |\n|---|---|---|---|---|`, `| ${name === "numbers" ? 1 : "Spade"} | $5.25 | red | ✓ | |`, `| ${name === "numbers" ? 2 : name} | ${price} | ${note} | | ${cell} |`, ...(TOTAL ? [TOTAL] : [])];
      const all = found(...rows);
      const isPackage = picked.every(([, fits]) => fits === true);
      // Words under an answer of a row to choose: an ordinary comparison, and nothing is said.
      const silent = isPackage || cell === "later";
      expect([rows, all.map((f) => f.check)]).toEqual([rows, silent ? [] : ["question-table-prices"]]);
      if (isPackage) packages++;
      if (silent) continue;
      expect(all[0]!.message).toContain("the reader adds nothing up");
      for (const [why, words] of Object.entries(REASONS)) if (all[0]!.message.includes(words)) said.add(why);
    }
    expect([tables.size, packages, [...said].sort()]).toEqual([405, 21, Object.keys(REASONS).sort()]);
  });
  test("each refused cell: no package, and a finding, also beside a readable row", () => {
    // The cell, and a price in another row that can be read.
    const REFUSED: Record<string, string[]> = {
      $5: [
        "$30-80", "$5-9", "$30 -80", "$30- 80", "$30 - 80", "$30-$80", "$1.50-2.50", "$30—80", "$30−80", "$30 to 80", "$30–", "–$30", "$5–9–12", "~$30-80", "$30-80 each", "$1,200-1,500",
        "$1.200", "$1.125", "$0.125", "$1.200–1.500", "$900–1.200", "$1.200,50", "$1,200,50", "$1,20,000", "$12,00,000", "$1,2000", "$0,500", "$1,234.567", "$1.200 each", "$.5", "$5.", "$1 20", "$05",
        "$80–30", "$30–€80", "$30–80 USD", "$20 USD", "30–$80", "$ 30", "30$", "$-5", "-$5", "−$5", "+$5", "$(5)", "$10k", "$7M", "$5/", "$5 /month", "$5/1 month", "$5 per month", "$5/month each",
        "about $5", "under $40", "from $5", "$5 if on sale", "$5 (est.)", "$5 (D7)", "$5 ± 1", "$5 + $3", "$5!", "US$5", "$US 5", "¥500", "₹500", "≈$5", "~~$5~~", "~~$9~~ $5", "$1234567890123",
        "6 each", "ca 6", "6 (est.)", "TBD", "?", "–", "free", "low", "0", "6", "",
      ],
      "5 kr": [
        "1.200 kr", "1,500 kr", "1,200.50 kr", "1.200,50 kr", "1.200.000 kr", "0,125 kr", "900–1.200 kr", "1.200–1.500 kr", "1 200-1 500 kr", "200-300 kr", "300–200 kr", "1 20 kr", "1 2000 kr", "0 500 kr", "1 200.500 kr",
        "kr 200", "kr. 200", "200 kr.", "200 Kr", "200 KR", "200,- kr", "200,-", "200 kroner", "5 tkr", "5 mill. kr", "5 nok", "5 usd", "200 pln", "200 PLN", "5 kr–9 kr", "ca 5 kr", "ca: 5 kr", "5 kr /mnd", "5 kr NOK", "5 kr mnd", "Ca. 5 kr", "-5 kr", "10k", "7M", "5 CHF",
      ],
    };
    const top = (cell: string, good: string) => ["| Part | Price | Weight | A | B |\n|---|---|---|---|---|", `| Spade | ${good} | 3 | ✓ | |`, `| Rake | ${cell} | 3 | | ✓ |`];
    const rows = (cell: string, good: string, total = good === "$5" ? "$10" : "10 kr") => [...top(cell, good), `| **Total** | ${total} | | | |`];
    const form = (lines: string[], name: string) => {
      const all = found(...lines);
      return all.length === 1 && all[0]!.message.includes(`In the column «Price», row «${name}» `);
    };
    let n = 0;
    for (const [good, cells] of Object.entries(REFUSED)) {
      expect(found(...rows(good, good))).toEqual([]);
      for (const cell of cells) {
        n++;
        expect([cell, form(rows(cell, good), "Rake")]).toEqual([cell, true]);
        expect([cell, writtenCards(card(rows(cell, good).join("\n")))[0]!.hasTable]).toEqual([cell, true]);
        // Alone, so that no other price is what it differs from; and as the last of three.
        expect([cell, found(H, `| Spade | ${cell} | ✓ | |`, T(cell)).map((f) => f.check)]).toEqual([cell, ["question-table-prices"]]);
        expect([cell, form([...top(good, good), `| Hoe | ${cell} | 3 | | |`, "| **Total** | $15 | | | |"], "Hoe")]).toEqual([cell, true]);
        // As the total.
        expect([cell, form(rows(good, good, cell), "Total")]).toEqual([cell, true]);
      }
    }
    expect(n).toBeGreaterThanOrEqual(80);
  });
  test("silent for a package, plain counts, no ticks, words under the answers, prices as names, and a closed card", () => {
    expect(found(H, "| Spade | $30–80 | ✓ | ✓ |", "| Rake | $5 | | ✓ |", T("$35–85"))).toEqual([]);
    expect(found("| Part | Weight | A | B |\n|---|---|---|---|", "| Spade | 30-80 | ✓ | ✓ |")).toEqual([]);
    expect(found("| Part | Price | Weight | A | B |\n|---|---|---|---|---|", "| Spade | $1,500 | 5-9 | ✓ | |", "| **Total** | $1,500 | €5 | | |")).toEqual([]);
    expect(found(H, "| Spade | $30-80 | | |")).toEqual([]);
    for (const words of ["later", "ok"]) expect(found(H, `| Spade | $30-80 | ✓ | ${words} |`)).toEqual([]);
    expect(found("| What | A | B |\n|---|---|---|", "| Under $50 | ✓ | |")).toEqual([]);
    expect(found("| Price | A | B |\n|---|---|---|", "| $50-60 | ✓ | |")).toEqual([]);
    const log = "\n<DecisionLog>\n\n- **D1** — Done.\n- **O1** — Paint? Closed 2026-10-08 (D1).\n\n</DecisionLog>\n";
    expect(checks(card(`${H}\n| Spade | $30-80 | ✓ | ✓ |`, LIST) + log)).toEqual([]);
  });
  test("a package whose total has a ✓: one finding that names it", () => {
    const all = found(H, "| Spade | $30 | ✓ | ✓ |", "| **Roof** | $30 | ✓ | ✓ |");
    expect(all.map((f) => [f.check, f.severity])).toEqual([["question-table-prices", "info"]]);
    expect(all[0]!.message).toContain("«Roof» has a ✓ and no tick box. A bold row at the end is read as the total and left out of the sum: a thing to build stands above the total with a name that is not bold, and a total has no ✓. Only add or change");
    for (const tick of ["✓", "**✓**"]) expect(found(H, "| Spade | $30 | ✓ | ✓ |", `| **Total** | $30 | | ${tick} |`)).toHaveLength(1);
    // When it does not add up either, that is what is said.
    expect(why(H, "| Spade | $30 | ✓ | ✓ |", "| **Roof** | $40 | | ✓ |")).toStartWith("The total «Roof» says $40, but the rows above it add up to $30.");
  });
  test("a total with no ✓, and a comparison whose last row is bold: nothing", () => {
    expect(found(H, "| Spade | $30 | ✓ | ✓ |", "| **Total** | $30 | | |")).toEqual([]);
    expect(found("| What | Weight | A | B |\n|---|---|---|---|", "| Dry | 3 | ✓ | |", "| **Warm** | 4 | | ✓ |")).toEqual([]);
  });
  test("rows that cannot be told apart: not drawn, and the message says which", () => {
    const only = (...lines: string[]) => {
      const all = found(...lines);
      expect(all.map((f) => f.check)).toEqual(["question-table-not-drawn"]);
      expect(writtenCards(card(lines.join("\n"), LIST))[0]!.hasTable).toBe(false);
      return all[0]!.message;
    };
    expect(only(H, "| Spade | $3 | ✓ | |", "| Spade | $4 | | ✓ |", T("$7"))).toContain("two rows with a price are both called «Spade»: give each its own name");
    expect(only(H, "| Spade | $3 | ✓ | |", "| | $4 | | ✓ |", T("$7"))).toContain("a row with a price has no name in the first column");
    expect(only(H, "| Nothing | $3 | ✓ | |", T("$3"))).toContain("a row called «Nothing» reads as no row at all in a saved answer");
  });
});
