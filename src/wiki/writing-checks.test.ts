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
    for (const head of ["What | A: Keep | B (change)", "What | Option A | Option B", "What | A. | B.", "What | A week | B week", "What | A | B — Change"]) {
      expect(only(table(head), LIST)[0]).toBe("question-table-not-drawn");
    }
    expect(only(table("What | A | B — Change"), LIST)[1]).not.toContain("«A»");
    const words = (choices: string, head: string) => run(card(table(head), "text").replace('"A|B"', `"${choices}"`));
    expect(words("Yes|No", "What | yes | no")[0]!.message).toContain("write «Yes», not «yes»");
    expect(words("A — Keep|B — Change", "What | A | B")[0]!.message).toContain("write «A — Keep», not «A»");
    // The longer answer keeps its own heading.
    expect(words("Keep|Keep later", "What | Keep: now | Keep later: x")[0]!.message).toContain("write «Keep», not «Keep: now»; «Keep later», not «Keep later: x»");
  });
  test("a label counts for one answer alone, a word that only fits does not", () => {
    const three = (head: string, choices = "A|B|C") => run(card(table(head), LIST).replace('"A|B"', `"${choices}"`));
    for (const said of ["A — Keep", "A: Keep", "A. Keep", "A (keep)", "Option A"]) {
      const found = three(`What | ${said}`);
      expect(found.map((f) => f.check)).toEqual(["question-table-partial"]);
      expect(found[0]!.message).toContain(`write «A», not «${said}»`);
    }
    for (const said of ["A week", "Plan A", "A-frame", "A.5"]) expect(three(`What | ${said}`).map((f) => f.check)).toEqual(["question-no-table"]);
    expect(only(table("What | Paint A | Paint B"), LIST)[1]).toContain("write «A», not «Paint A»");
    expect(three("What | A week", "A").map((f) => f.check)).toEqual(["question-no-table"]);
    expect(three("What | A: x", "A")[0]!.message).toContain("write «A», not «A: x»");
    // One heading is one answer's, and the closest one.
    expect(three("What | Keep later: x", "Keep|Keep later")[0]!.message).toContain("none for Keep,");
    expect(three("What | Keep later: x | Keep: now", "Keep|Keep later")[0]!.check).toBe("question-table-not-drawn");
    expect(three("What | Keep later: x | Keep: now", "Keep|Keep later")[0]!.message).toContain("write «Keep», not «Keep: now»; «Keep later», not «Keep later: x»");
    // An answer that is itself called «Today» is no second state before.
    const today = three("What | Before | today | After", "Today|After")[0]!.message;
    expect(today).toContain("write «Today», not «today»");
    expect(today).not.toContain("the state before");
  });
  test("several tables: the one the reader stops at, then the one that is nearest to right", () => {
    expect(only(table("What | A — Keep | B — Change"), "text", table("What | A | A | B"), LIST)[1]).toContain("written twice");
    expect(only(quoted(TABLE), "text", table("What | A — Keep | B — Change"), LIST)[1]).not.toContain("inside");
    expect(only(table("What | A"), quoted(TABLE), LIST)[1]).toContain("inside a quote");
    // Another card's table is that card's.
    expect(checks(card(`<Question id="O2" choices="A|B">\n\n${TABLE}\n\n</Question>`, LIST))).toEqual(["question-no-table"]);
  });
  test("two things wrong with one table: one message with both", () => {
    const [, message] = only(quoted(table("What | A — Keep | B — Change")), LIST);
    expect(message).toContain("inside a quote");
    expect(message).toContain("write «A», not «A — Keep»");
  });
  test("answers as rows", () => {
    for (const rows of [["A", "red"], ["**A — Keep**", "red"]].map(([a, x]) => [`${a} | ${x}`, "B | blue"])) {
      const [check, message] = only(table("Answer | Door", ...rows), LIST);
      expect(check).toBe("question-table-not-drawn");
      expect(message).toContain("has its answers as rows");
      expect(message).toContain("one column per answer, headed A, B");
    }
    expect(only(quoted(table("Answer | Door", "A | red", "B | blue")), LIST)[1]).toContain("inside a quote");
    expect(only(table("Answer | Door", "A red door | x", "B blue door | y"), LIST)[0]).toBe("question-no-table");
    // A heading about one answer is not told to be exact: it is no answer's column.
    expect(only(table("Answer | A: price", "A | red", "B | blue"), LIST)[1]).not.toContain("exactly the choice");
    expect(only(table("What | A"), "text", table("Answer | Door", "A | red", "B | blue"), LIST)[1]).toContain("as rows");
    // One answer's row is no answer table.
    expect(only(table("Answer | Door", "A | red", "C | blue"), LIST)[0]).toBe("question-no-table");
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
  test("a missing column and a heading that is not exact: one message", () => {
    const abc = (head: string) => run(card(table(head), LIST).replace('"A|B"', '"A|B|C"'));
    const found = abc("What | A | B — Change");
    expect(found.map((f) => f.check)).toEqual(["question-table-partial"]);
    expect(found[0]!.message).toContain("none for C,");
    expect(found[0]!.message).toContain("write «B», not «B — Change»");
    expect(abc("What | A — Keep").map((f) => f.check)).toEqual(["question-table-partial"]);
    // A word that only begins like the choice is no column of its own.
    expect(abc("What | A week").map((f) => f.check)).toEqual(["question-no-table"]);
    expect(abc("What | A | B")[0]!.message).not.toMatch(/Also|undefined/);
    // Two tables with an answer each are one fault.
    expect(only(table("What | A"), "text", table("What | B"), LIST)[0]).toBe("question-table-partial");
  });
  test("a table inside something else beside one that is drawn: nothing", () => {
    expect(run(card(TABLE, quoted(TABLE), `<Fold title="x">\n\n${table("What | A — Keep | B")}\n\n</Fold>`, LIST))).toEqual([]);
  });
  test("a closed card is left alone, whatever is wrong with its table", () => {
    const log = "\n<DecisionLog>\n\n- **D1** — Done.\n- **O1** — Paint? Closed 2026-10-08 (D1).\n\n</DecisionLog>\n";
    for (const parts of [[quoted(TABLE), LIST], [table("What | A | A | B"), LIST], [table("What | A"), LIST], [LIST, TABLE], [table("What | A | B", "x | y | z | w"), LIST]]) {
      expect(run(card(...parts))).toHaveLength(1);
      expect(checks(card(...parts) + log)).toEqual([]);
    }
  });
  test("a table on a card with no choices is not called missing", () => {
    const [f, ...rest] = run(card(TABLE).replace(' choices="A|B"', ""));
    expect(rest).toEqual([]);
    expect(f!.check).toBe("question-no-table");
    expect(f!.message).toContain("no choices=");
    expect(f!.message).not.toContain("has no table");
    expect(run(card(quoted(TABLE)).replace(' choices="A|B"', ""))[0]!.message).toContain("has a table but no choices=");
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
  test("not found in ordinary words", () => {
    expect(codeNames("Yes/no, and/or, og/eller, 24/7, 1/2 and https://example.com/a_b. GitHub, iPhone, eBay, e.g. **bold** _it_, Node.js?".replace("Node.js", "Node"))).toEqual([]);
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
