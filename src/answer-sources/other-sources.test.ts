import { describe, expect, test } from "bun:test";
import { restsOnOthers } from "./other-sources.ts";

const cut = (head: string) => JSON.stringify({ _truncated: true, _originalBytes: 90_000, head });

describe("an answer rests on another tool when it names something only that tool gave", () => {
  const OTHER = [
    "SHELF-12: Lend films\nhttps://issues.example/browse/SHELF-12",
    '{"file":"desk/src/LoanDesk.java","name":"findLoan","url":"https://code.example/desk/blob/abc/src/LoanDesk.java#L3-L9","state":"WAITING","rule":"MAX_DAYS","conf":"desk.yml"}',
  ];
  const WIKI = ["Fees are kept in feeTable. SHELF-7 has the background, see https://issues.example/browse/SHELF-7."];

  test.each([
    ["an issue's number", "Decided in SHELF-12."],
    ["a number in bold", "**SHELF-12** says so."],
    ["a link to it", "[the issue](https://issues.example/browse/SHELF-12)"],
    ["a name from the code", "The method findLoan does it."],
    ["a class", "It is in `LoanDesk`."],
    ["a method on a class", "`LoanDesk.findLoan` does it."],
    ["a constant", "At most MAX_DAYS."],
    ["a file", "Set in desk.yml."],
    ["a path", "Set in desk/src/LoanDesk.java:12."],
    ["a plain word written as code", "The loan is then `WAITING`."],
    ["an address no tool gave", "[code](https://code.example/desk/blob/abc/src/Other.java#L1)"],
  ])("%s: %s", (_, answer) => expect(restsOnOthers(answer, OTHER, WIKI)).toBe(true));

  test.each([
    ["nothing but prose", "A film is lent for one week, and the loan is then waiting."],
    ["a name the wiki gave", "Kept in feeTable, see SHELF-7."],
    ["an address the wiki gave", "[background](https://issues.example/browse/SHELF-7)"],
    ["the same address, to a place on the page", "[background](https://issues.example/browse/SHELF-7#top)"],
    ["a number that only begins like the other", "Decided in SHELF-1."],
    ["a name that no tool gave", "Like LoanShelf."],
    ["short forms with a point in them", "A film, e.g. a cartoon, i.e. a short one."],
  ])("not %s: %s", (_, answer) => expect(restsOnOthers(answer, [...OTHER, "e.g. i.e."], WIKI)).toBe(false));

  test("a name both gave is the wiki's", () => {
    expect(restsOnOthers("Kept in feeTable.", ["feeTable"], WIKI)).toBe(false);
    expect(restsOnOthers("Kept in feeTable.", ["feeTable"], [])).toBe(true);
  });

  test("when another tool's text was cut, a name the wiki did not give may be its", () => {
    expect(restsOnOthers("Like LoanShelf.", [cut("LoanDesk")], WIKI)).toBe(true);
    expect(restsOnOthers("Kept in feeTable for one week.", [cut("LoanDesk")], WIKI)).toBe(false);
  });

  test("no text from the other tool: nobody can tell", () => expect(restsOnOthers("One week.", [undefined], WIKI)).toBe(true));

  test("takes time in step with the length", () => {
    for (const sign of ["a", "aB", "A-", "a.", "_", "`", "`a", "https://", "- ", "1-", "A1-1"]) {
      const long = sign.repeat(100_000 / sign.length);
      const started = performance.now();
      restsOnOthers(long, [long], [long]);
      expect(performance.now() - started, sign).toBeLessThan(1_000);
    }
  });
});
