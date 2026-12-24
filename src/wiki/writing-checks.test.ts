import { describe, expect, test } from "bun:test";
import { questionPackage, readQuestionTable } from "../format/question-table.ts";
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
  /** The one finding's reason, between the rule and the way out. */
  const why = (...lines: string[]) => {
    const all = found(...lines);
    expect(all.map((f) => [f.check, f.severity])).toEqual([["question-table-prices", "info"]]);
    const m = /low number first\. (.*)\. If the rows are not parts with a price each, leave the table as it is\. Only add or change/.exec(all[0]!.message);
    return m![1]!;
  };
  test("an ordinary hyphen in every row", () => {
    expect(why(H, "| Spade | $30-80 | ✓ | ✓ |", "| Rake | $5-9 | | ✓ |")).toBe(
      'Column «Price»: row "Spade": "$30-80" in Price is not a number or a range (write $30–80), and 1 more of its rows cannot be added up',
    );
  });
  test("two currencies, and the high number first", () => {
    expect(why(H, "| Spade | $30–80 | ✓ | ✓ |", "| Rake | €5–9 | | ✓ |")).toBe('Column «Price»: row "Rake": € differs from $ in row "Spade"');
    expect(why(H, "| Spade | $80–30 | ✓ | ✓ |")).toBe('Column «Price»: row "Spade": the low end of $80–30 is above its high end');
  });
  test("no price, no currency, another unit, and the currency before the number", () => {
    expect(why(H, "| Spade | $30 | ✓ | ✓ |", "| Rake | | | ✓ |")).toBe('Column «Price»: row "Rake": the Price cell is empty');
    expect(why(H, "| Spade | 30 | ✓ | ✓ |", "| Rake | $5 | | ✓ |")).toBe('Column «Price»: row "Spade": 30 has no currency');
    expect(why(H, "| Spade | $30 | ✓ | ✓ |", "| Rake | $5/month | | ✓ |")).toContain("are not in the same unit");
    expect(why(H, "| Spade | kr 200-300 | ✓ | ✓ |")).toContain("(write 200–300 kr)");
    // A spelling this cannot put right gets no advice.
    expect(why(H, "| Spade | $5 if on sale | ✓ | ✓ |")).toBe('Column «Price»: row "Spade": "$5 if on sale" in Price is not a number or a range');
  });
  test("only the column that stands as the price is named, a row with a price in it before the ones without", () => {
    const head = "| Part | Note | | A | B |\n|---|---|---|---|---|";
    // Money in half of the notes: that column is the price.
    expect(why(head, "| Spade | sturdy | $5 | ✓ | |", "| Rake | from $9 up | 6 | | ✓ |")).toBe(
      'Column «Note»: row "Rake": "from $9 up" in Note is not a number or a range, and 1 more of its rows cannot be added up',
    );
    expect(why(head, "| Spade | sturdy | $5 | ✓ | |", "| Rake | from $9 up | 6 | | ✓ |", "| Hoe | red | $7 | | ✓ |")).toBe('Column «3»: row "Rake": 6 has no currency');
    // No column has money in half of its rows: each one with some is named.
    expect(why(head, "| Spade | old | $5 | ✓ | |", "| Rake | from $9 up | 6 | | ✓ |", "| Hoe | red | 7 | | ✓ |")).toBe(
      'Column «Note»: row "Rake": "from $9 up" in Note is not a number or a range, and 2 more of its rows cannot be added up. Column «3»: row "Rake": 6 has no currency, and 1 more of its rows cannot be added up',
    );
  });
  test("a price column that cannot be read is named, whatever a later column or the state before holds", () => {
    const row = 'row "Spade": "900 to 1200 kr" in Price is not a number or a range';
    expect(why("| Part | Price | Freight | A | B |\n|---|---|---|---|---|", "| Spade | 900 to 1200 kr | 50 kr | ✓ | |", "| Rake | 300 kr | 50 kr | | ✓ |")).toBe(`Column «Price»: ${row}`);
    expect(why("| Part | Today | Price | A | B |\n|---|---|---|---|---|", "| Spade | 50 kr | 900 to 1200 kr | ✓ | |", "| Rake | 50 kr | 300 kr | | ✓ |")).toBe(`Column «Price»: ${row}`);
    // The state before is the price when no other column is, in the first column too.
    expect(why("| Today | A | B |\n|---|---|---|", "| 50 kr | ✓ | |", "| under 40 kr | | ✓ |")).toContain('Column «Today»: row "under 40 kr": "under 40 kr" in Today is not');
  });
  test("a cell the reader takes for a date alone, but not in its column, has no currency", () => {
    expect(why(H, "| Spade | $5.55 | ✓ | |", "| Rake | 20.06–20.25 | | ✓ |")).toBe('Column «Price»: row "Rake": 20.06–20.25 has no currency');
  });
  test("three digits after a dot or a decimal comma: the row, and both ways to write it", () => {
    const both = (cell: string, write: string) => `row "Spade": ${cell} has three digits after its dot or comma, which can mean thousands or a fraction (write ${write} for thousands, or one or two decimals for a fraction)`;
    const fraction = (cell: string) => `row "Spade": ${cell} has three digits after its dot or comma (write one or two decimals)`;
    const spade = (price: string, rake: string, ...more: string[]) => why(H, `| Spade | ${price} | ✓ | |`, `| Rake | ${rake} | | ✓ |`, ...more);
    expect(spade("1.200 kr", "900 kr")).toBe(`Column «Price»: ${both("1.200 kr", "1 200 kr")}`);
    expect(spade("$1.125", "$900")).toBe(`Column «Price»: ${both("$1.125", "$1,125")}`);
    expect(spade("1.200 USD", "$900")).toBe(`Column «Price»: ${both("1.200 USD", "1,200 USD")}`);
    expect(spade("1.200 usd", "$900")).toBe(`Column «Price»: ${both("1.200 usd", "1,200 usd")}`);
    expect(spade("1.200–1.500 kr", "2.000 kr")).toBe(`Column «Price»: ${both("1.200–1.500 kr", "1 200–1 500 kr")}, and 1 more of its rows cannot be added up`);
    // A comma is a decimal mark in this column, in dollars too, or its total says so.
    expect(spade("1,500 kr", "0,25 kr")).toBe(`Column «Price»: ${both("1,500 kr", "1 500 kr")}`);
    expect(spade("$1,500", "$0,25")).toBe(`Column «Price»: ${both("$1,500", "$1 500")}`);
    expect(spade("1,500 kr", "3 kr", "| **Total** | 4,5 kr | | |")).toBe(`Column «Price»: ${both("1,500 kr", "1 500 kr")}`);
    expect(spade("$1,500", "$2,250", "| **Total** | $3,75 | | |")).toBe(`Column «Price»: ${both("$1,500", "$1 500")}, and 1 more of its rows cannot be added up`);
    // These are no thousands: a zero first, a thousands mark already, or the low end above the high one.
    for (const cell of ["$0.125", "$1,234.567", "$1.250–2.50"]) expect(spade(cell, "$5")).toBe(`Column «Price»: ${fraction(cell)}`);
    for (const cell of ["1 200.500 kr", "1 200,500 kr", "0,125 kr"]) expect(spade(cell, "5 kr")).toBe(`Column «Price»: ${fraction(cell)}`);
    // Nothing to offer, and the chart has something else against it: its words.
    expect(spade("$0.250–0.125", "$5")).toBe('Column «Price»: row "Spade": the low end of $0.250–0.125 is above its high end');
    expect(why(H, "| Spade | $5 | ✓ | |", "| Rake | €1.200 | | ✓ |")).toBe('Column «Price»: row "Rake": € differs from $ in row "Spade"');
    // Another fault in the same cell: the advice puts both right, and still names both meanings.
    expect(spade("$1.200-1.500", "$5")).toContain("(write $1,200–1,500 for thousands, or one or two decimals for a fraction)");
    expect(spade("kr 1.200", "5 kr")).toContain("(write 1 200 kr for thousands, or one or two decimals for a fraction)");
    // Its fraction is the smaller end, so the chart says the ends are swapped.
    expect(spade("900–1.200 kr", "5 kr")).toBe(`Column «Price»: ${both("900–1.200 kr", "900–1 200 kr")}`);
    expect(spade("1.200", "5 kr")).toBe('Column «Price»: row "Spade": 1.200 has no currency');
  });
  test("a dot for thousands and a decimal comma: one way to read it, one to write", () => {
    expect(why(H, "| Spade | 1.200,50 kr | ✓ | |", "| Rake | 5 kr | | ✓ |")).toBe('Column «Price»: row "Spade": "1.200,50 kr" in Price is not a number or a range (write 1 200,50 kr)');
  });
  test("no spelling is offered that the reader refuses, or that spoils another row", () => {
    const none = (cell: string, rake: string) => expect([cell, why(H, `| Spade | ${cell} | ✓ | |`, `| Rake | ${rake} | | ✓ |`)]).toEqual([cell, expect.not.stringContaining("(write")]);
    none("$80-30", "$5");
    none("kr 300-200", "5 kr");
    none("$5-9/month", "$5");
    none("€5-9", "$5");
    // With this decimal comma, 1,500 above could mean two things.
    expect(why(H, "| Spade | 1,500 kr | ✓ | |", "| Rake | 1.200,50 kr | | ✓ |")).toBe('Column «Price»: row "Rake": "1.200,50 kr" in Price is not a number or a range');
  });
  test("each spelling offered for a badly written price gives a package with the right sum, or none is offered", () => {
    // Cell, a good price beside it, and the low and high end meant (thousands where it can mean two things); null for no spelling.
    const BAD: [string, string, [number, number] | null][] = [
      ["$30-80", "$5", [30, 80]], ["$5-9", "$5", [5, 9]], ["$30 -80", "$5", [30, 80]], ["$30- 80", "$5", [30, 80]], ["$30-$80", "$5", [30, 80]], ["$1.50-2.50", "$5", [1.5, 2.5]],
      ["30-80 USD", "$5", [30, 80]], ["30-80 usd", "$5", [30, 80]], ["$30-80 each", "$5", [30, 80]], ["~$30-80", "$5", [30, 80]], ["$1,200-1,500", "$5", [1200, 1500]],
      ["$1.200", "$5", [1200, 1200]], ["$1.125", "$5", [1125, 1125]], ["1.200 USD", "$5", [1200, 1200]], ["1.200 usd", "$5", [1200, 1200]], ["$1.200–1.500", "$5", [1200, 1500]],
      ["$1.200-1.500", "$5", [1200, 1500]], ["$900–1.200", "$5", [900, 1200]], ["$900-1.200", "$5", [900, 1200]], ["€1.200", "€5", [1200, 1200]], ["1.200 EUR", "€5", [1200, 1200]],
      ["$1,500", "$0,25", [1500, 1500]], ["$1.200,50", "$5", [1200.5, 1200.5]], ["$1.200 each", "$5", [1200, 1200]], ["£12.500-15.000", "£5", [12500, 15000]],
      ["kr 200", "5 kr", [200, 200]], ["kr. 200", "5 kr", [200, 200]], ["Kr 200-300", "5 kr", [200, 300]], ["kr 1.200", "5 kr", [1200, 1200]], ["kr 1.200-1.500", "5 kr", [1200, 1500]],
      ["200-300 kr", "5 kr", [200, 300]], ["1.200 kr", "5 kr", [1200, 1200]], ["900–1.200 kr", "5 kr", [900, 1200]], ["900-1.200 kr", "5 kr", [900, 1200]], ["1,500 kr", "0,25 kr", [1500, 1500]],
      ["1.200,50 kr", "5 kr", [1200.5, 1200.5]], ["kr 1.200,50", "5 kr", [1200.5, 1200.5]], ["1.200,50–1.500,75 kr", "5 kr", [1200.5, 1500.75]], ["900-1.200,5 kr", "5 kr", [900, 1200.5]], ["12.500 kr", "5 kr", [12500, 12500]],
      ["ca. 1.200 kr", "5 kr", [1200, 1200]], ["1.200 NOK", "5 kr", [1200, 1200]], ["1 200-1 500 kr", "5 kr", [1200, 1500]],
      ["$80-30", "$5", null], ["$1.250–2.50", "$5", null], ["$1.250-2.50", "$5", null], ["$1.500-1.200", "$5", null], ["$0.125", "$5", null], ["$1,234.567", "$5", null], ["$0.125-0.250", "$5", null],
      ["under $40", "$5", null], ["$5 if on sale", "$5", null], ["$30-€80", "$5", null], ["$5-9-12", "$5", null], ["€30-80", "$5", null], ["$5-9/month", "$5", null], ["", "$5", null],
      ["1 200.500 kr", "5 kr", null], ["0,125 kr", "5 kr", null], ["300-200 kr", "5 kr", null], ["1.500-1.200 kr", "5 kr", null], ["1.234,567 kr", "5 kr", null], ["1.200,- kr", "5 kr", null],
      ["1 200.500,50 kr", "5 kr", [1200500.5, 1200500.5]], ["1,200,50 kr", "5 kr", null], ["0.200,50 kr", "5 kr", null], ["1.200,500 kr", "5 kr", null],
    ];
    expect(BAD.length).toBeGreaterThanOrEqual(40);
    for (const [cell, good, meant] of BAD) {
      const rows = (price: string) => [H, `| Spade | ${price} | ✓ | |`, `| Rake | ${good} | | ✓ |`];
      const said = /\(write (.+?)(?: for thousands, or one or two decimals for a fraction)?\)$/.exec(why(...rows(cell)))?.[1];
      const offered = said === undefined || said === "one or two decimals" ? null : said;
      if (offered === null) {
        expect([cell, offered]).toEqual([cell, meant as null]);
        continue;
      }
      const { question, children, text } = writtenCards(card(rows(offered).join("\n"), LIST))[0]!;
      const drawn = readQuestionTable(children, question.choices, text)!;
      const spade = drawn.kind === "package" ? questionPackage(drawn, null, text).rows[0]! : null;
      expect([cell, offered, spade && [spade.lo, spade.hi]]).toEqual([cell, offered, meant]);
      expect(found(...rows(offered))).toEqual([]);
    }
  });
  test("prices only in the column of names", () => {
    expect(why("| What | A | B |\n|---|---|---|", "| Under $50 | ✓ | |")).toBe("The only prices stand in the first column, which names the rows");
  });
  test("silent for a package, plain counts, no ticks, words under the answers, and a closed card", () => {
    expect(found(H, "| Spade | $30–80 | ✓ | ✓ |", "| Rake | $5 | | ✓ |")).toEqual([]);
    expect(found(H, "| Spade | 30-80 | ✓ | ✓ |")).toEqual([]);
    expect(found("| Part | Price | Weight | A | B |\n|---|---|---|---|---|", "| Spade | $1,500 | 0,5 | ✓ | |", "| Rake | $200 | 2 | | ✓ |")).toEqual([]);
    expect(found(H, "| Spade | $30-80 | | |")).toEqual([]);
    expect(found(H, "| Spade | $30-80 | ✓ | later |")).toEqual([]);
    const log = "\n<DecisionLog>\n\n- **D1** — Done.\n- **O1** — Paint? Closed 2026-10-08 (D1).\n\n</DecisionLog>\n";
    expect(checks(card(`${H}\n| Spade | $30-80 | ✓ | ✓ |`, LIST) + log)).toEqual([]);
  });
  test("a package with a ✓ in a row read as the total: one finding that names the row", () => {
    const total = (...rows: string[]) => {
      const all = found(H, "| Spade | $30 | ✓ | ✓ |", ...rows);
      expect(all.map((f) => [f.check, f.severity])).toEqual([["question-table-prices", "info"]]);
      // Drawn as a package still: the check only says what the sum leaves out.
      expect(writtenCards(card([H, "| Spade | $30 | ✓ | ✓ |", ...rows].join("\n"), LIST))[0]!.hasTable).toBe(true);
      return all[0]!.message;
    };
    const one = total("| **Roof** | $40 | | ✓ |");
    expect(one).toContain("«Roof» has a ✓, but its name is bold at the end of the table, so the reader reads it as the total and leaves it out of the sum");
    expect(one).toContain("If it is a thing to build, take the bold away; if it is the total, take the ✓ away. Only add or change");
    // Only the rows with a ✓ are named, and two of them are still one finding.
    expect(total("| **Roof** | $40 | ✓ | |", "| **Total** | $70 | | |")).not.toContain("Total»");
    expect(total("| **Roof** | $40 | ✓ | |", "| **Total** | $70 | | ✓ |")).toContain("«Roof» and «Total» have a ✓, but their names are bold");
  });
  test("a total with no ✓, and a bold row that is no total: nothing", () => {
    expect(found(H, "| Spade | $30 | ✓ | ✓ |", "| **Total** | $30 | | |")).toEqual([]);
    expect(found(H, "| **Roof** | $40 | | ✓ |", "| Spade | $30 | ✓ | ✓ |")).toEqual([]);
  });
  test("rows that cannot be told apart: not drawn, and the message says which", () => {
    const only = (...lines: string[]) => {
      const all = found(...lines);
      expect(all.map((f) => f.check)).toEqual(["question-table-not-drawn"]);
      expect(writtenCards(card(lines.join("\n"), LIST))[0]!.hasTable).toBe(false);
      return all[0]!.message;
    };
    expect(only(H, "| Spade | $3 | ✓ | |", "| Spade | $4 | | ✓ |")).toContain("two rows with a price are both called «Spade»: give each its own name");
    expect(only(H, "| Spade | $3 | ✓ | |", "| | $4 | | ✓ |")).toContain("a row with a price has no name in the first column");
    expect(only(H, "| Nothing | $3 | ✓ | |")).toContain("a row called «Nothing» reads as no row at all in a saved answer");
    expect(only("| A | B | Price |\n|---|---|---|", "| ✓ | | $4 |")).toContain("no first column that names them");
  });
});
