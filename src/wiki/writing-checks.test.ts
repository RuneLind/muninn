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

describe("the four checks about a card's table", () => {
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
  test("an answer's heading twice, or two columns for the state before: no picture, and nothing false said", () => {
    for (const head of ["What | A | A | B", "What | Before | Today | A | B"]) {
      const n = head.split("|").length;
      const body = card(`| ${head} |\n|${"---|".repeat(n)}\n| ${Array(n).fill("x").join(" | ")} |`, LIST);
      expect(writtenCards(body)[0]!.hasTable).toBe(false);
      expect(run(body)).toEqual([]);
    }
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
    expect(parts("<Fold title=\"x\">\n\n**How.** `z`\n\n</Fold>\n\n**How.** ok\n\n## `h`\n\n`i`")).toEqual([["How", ["z"]], ["How", []]]);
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
