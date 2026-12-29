import { describe, expect, test } from "bun:test";
import { restsOnOthers } from "./other-sources.ts";

const cut = (head: string) => JSON.stringify({ _truncated: true, _originalBytes: 90_000, head });
const gave = (...outputs: string[]) => outputs.map((output) => ({ output }));

describe("an answer rests on another tool when it names something only that tool gave", () => {
  const OTHER = gave(
    "SHELF-12: Lend films\nhttps://issues.example/browse/SHELF-12\nMost members keep 45 films. See web.example/films, desk#31 and commit 4f2a9c1d77.",
    "LoanDesk calls findLoan with MAX_DAYS and HTTPClient, set in desk.yml, application.properties and loan.test.ts of desk-api. The state is WAITING.\nselect amount from dues",
  );
  const WIKI = gave("Fees are kept in feeTable for 14 days. SHELF-7 has the background, see https://issues.example/browse/SHELF-7, https://issues.example/browse/SHELF-123 and https://app.example/. A film is lent and the loan is waiting.");

  test.each([
    "Decided in SHELF-12.", "**SHELF-12** says so.", "See _SHELF-12_.", "It came with the SHELF-12-change.", "Two SHELF-12s.", "See shelf-12.",
    "See SHELF\u201112.", "See SHELF\u201312.", "See SHELF&#45;12.", "See SHELF\u00ad-12.",
    "The method findLoan does it.", "_LoanDesk_ does it.", "The LoanDesk-class does it.", "`LoanDesk.findLoan` does it.", "An HTTPClient asks.",
    "At most MAX_DAYS.", "At most MAX\\_DAYS.", "The MAX_DAYS-value.",
    "Set in desk.yml.", "Set in application.properties.", "Set in loan.test.ts:12.", "It is in desk-api.", "It is then WAITING.",
    "It is `amount`.", "It is ``amount``.", "It is `a\namount`.", "It is <code>amount</code>.", "```sql\nselect amount\n```", "```\nx ` amount\n```", "It is `amount",
    "Members keep 45 films.", "See web.example/films.", "[x](web.example/films)", "Fixed in #31.", "Fixed in commit 4f2a9c1.",
    "[the issue](https://issues.example/browse/SHELF-12)", "[no tool gave it](https://code.example/x)",
    "[a film](https://app.example/Film_(film))", "[a route](https://app.example/#/case/9)",
  ])("it does: %j", (answer) => expect(restsOnOthers(answer, OTHER, WIKI)).toBe(true));

  test.each([
    "Most members keep a film, and the loan is then waiting for an amount.", "Kept in feeTable, see SHELF-7.", "Kept in the feeTable-list for 14 days.", "Like LoanShelf.", "A film, e.g. a cartoon.",
    "[background](https://issues.example/browse/SHELF-7)", "[background](https://issues.example/browse/SHELF-7#top)", "[background](https://issues.example/browse/SHELF-7/)", "See https://issues.example/browse/SHELF-7.",
  ])("it does not: %j", (answer) => expect(restsOnOthers(answer, OTHER, WIKI)).toBe(false));

  test("a word counts only when it is written the same way", () => {
    const wiki = gave("The treatment of a loan. Nav decides, but not alone.");
    expect(restsOnOthers("The class `Treatment` does it.", gave("class Treatment {}"), wiki)).toBe(true);
    expect(restsOnOthers("The class `Treatment` does it.", gave("a treatment"), wiki)).toBe(false);
    expect(restsOnOthers("NAV decides, but NOT alone.", gave("Nav does not decide."), wiki)).toBe(false);
    expect(restsOnOthers("NAV decides.", gave("NAV does not decide."), wiki)).toBe(true);
    // The wiki has these in no spelling at all, so any spelling is the other tool's.
    expect(restsOnOthers("The column `amount` holds it.", gave("select AMOUNT from DUES"), wiki)).toBe(true);
    expect(restsOnOthers("It is then WAITING.", gave("status: waiting"), wiki)).toBe(true);
  });

  test("an address is the wiki's in another spelling too", () => {
    const wiki = gave("https://a.example/l\u00e5n?b=1&c=2");
    expect(restsOnOthers("[x](https://a.example/l%C3%A5n?b=1&amp;c=2)", OTHER, wiki)).toBe(false);
    expect(restsOnOthers("[x](https://a.example/%E0%A4%A)", OTHER, gave("https://a.example/%E0%A4%A"))).toBe(false);
  });

  test("text in JSON is read without its escapes, from either side", () => {
    const json = (text: string) => gave(JSON.stringify({ text }).replace("\u00e5", "\\u00e5").replaceAll("/", "\\/"));
    const found = "class:\nLoanDesk\n\tSHELF-12\nl\u00e5nStatus\nhttps://a.example/x";
    for (const answer of ["LoanDesk", "SHELF-12", "l\u00e5nStatus"]) {
      expect(restsOnOthers(answer, json(found), WIKI), answer).toBe(true);
      expect(restsOnOthers(answer, gave(found), json(found)), answer).toBe(false);
    }
    expect(restsOnOthers("https://a.example/x", OTHER, json(found))).toBe(false);
  });

  test("a word that a wiki search only says back is not the wiki's, one that another page gave is", () => {
    const echo = { input: '{"q":"SHELF-12"}', output: "No hits for \u00abSHELF-12\u00bb." };
    expect(restsOnOthers("SHELF-12 decides it.", OTHER, [echo])).toBe(true);
    expect(restsOnOthers("SHELF-12 decides it.", OTHER, [echo, { output: "SHELF-12 is old." }])).toBe(false);
  });

  test("when another tool's text was cut, a name the wiki did not give may be its", () => {
    expect(restsOnOthers("Like LoanShelf.", gave(cut("LoanDesk")), WIKI)).toBe(true);
    expect(restsOnOthers("Kept in feeTable.", gave(cut("LoanDesk")), WIKI)).toBe(false);
  });

  test("no text from the other tool: nobody can tell", () => expect(restsOnOthers("A film.", [{}], WIKI)).toBe(true));

  test("takes time in step with the length", () => {
    const signs = ["a", "aB", "A-", "a.", "_", "`", "`a", "``a`", "https://", "https://(", "https://a(", "https://a#", "(", "- ", "1-", "1a", "A1-1", "\\", "\\u", "\\n", "\\_", "&#", "&#1", "&amp;", "<code>", "</code>", "<", "#", "%", "\u2011", "\u00ad", "f1", "1", "\u0661", "\u00b2"];
    for (const sign of signs) {
      const long = sign.repeat(100_000 / sign.length);
      const started = performance.now();
      restsOnOthers(`\u2013 ${long}`, gave(`\u2013 ${long}`), gave(`\u2013 ${long}`));
      restsOnOthers(`https://a.example/${long}`, gave(long), gave(`https://a.example/${long}`));
      expect(performance.now() - started, sign).toBeLessThan(1_000);
    }
    const addresses = Array.from({ length: 4_000 }, (_, i) => `https://a.example/${i}`).join(" ");
    const started = performance.now();
    expect(restsOnOthers(addresses, OTHER, gave(`${"word ".repeat(100_000)}${addresses}`))).toBe(false);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
