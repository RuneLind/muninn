/** The Your work board draws a card's table (`ParsedQuestion.drawBody`) wherever it stands. */
import { describe, expect, test } from "bun:test";
import { parseBlocks } from "../../format/markdown-ast.ts";
import { parseQuestions } from "../../format/question.ts";
import { renderInboxBody } from "./wiki-decision-inbox.ts";

const TABLE = "| What | A | B |\n|---|---|---|\n| Door | red | blue |";
const LIST = "- **A — Keep it:** why\n- **B — Change it:** why";
const REC = "**Recommendation: A.** why";
const inbox = (...parts: string[]) => {
  const [q] = parseQuestions(parseBlocks(`<Question id="O1" choices="A|B">\n\n**Paint the shed?**\n\n${parts.join("\n\n")}\n\n</Question>`));
  return renderInboxBody(q!.drawBody, q!.choices);
};
const tables = (html: string | undefined) => (html?.match(/<table>/g) ?? []).length;

describe("a table on the board", () => {
  test("before the answers and after the recommendation: a table and the answer rows", () => {
    const before = inbox(TABLE, LIST, REC);
    expect(before.question).toBe("Paint the shed?");
    expect(tables(before.structured?.context)).toBe(1);
    expect(before.structured?.rows.map((r) => r.letter)).toEqual(["A", "B"]);
    const after = inbox(LIST, REC, TABLE);
    expect(tables(after.structured?.recommendation?.why)).toBe(1);
    expect(after.structured?.rows).toHaveLength(2);
  });
  test("between them: a table, and no answer rows", () => {
    const between = inbox(LIST, TABLE, REC);
    expect(between.structured).toBeNull();
    expect(tables(between.bodyHtml)).toBe(1);
  });
  test("two tables stay two", () => {
    expect(tables(inbox(TABLE, TABLE, LIST).bodyHtml)).toBe(2);
    expect(tables(inbox(`<Fold title="More">\n\n${TABLE}\n\n</Fold>`, TABLE, LIST).bodyHtml)).toBe(2);
  });
});
