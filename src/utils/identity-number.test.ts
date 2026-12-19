import { expect, test } from "bun:test";
import { holdsIdentityNumber, maskIdentityNumber } from "./identity-number.ts";

// Every number here is synthetic: the check digits are right, and the first six
// digits are no date (day and month 00).
const VALID = "00000000191";

test("an 11-digit number with right check digits, anywhere in a text, in each way people write one", () => {
  const written = [
    VALID, "000000 00191", "000000  00191", "000000   \n 00191", "000000\u00a000191", "000000-00191", "000000 - 00191", "000000.00191", "000000\u000100191",
    "000000\u201300191", "000000 \u2013 00191", "000000\u201400191", "000000\u201100191", "000000\u221200191", "000000\u00ad00191", "000000\u200b00191", "0000\u200b00\u00ad 00191",
    "00.00.00 00191", "00 00 00 00191", "00.00.0000191", "00-00-00-00191", "00.00.00 001 91", "000000 001 91", "000000 00191", "００００００００１９１",
  ];
  for (const n of written) for (const text of [n, `sak ${n}, ny`, `**${n}**`, `(${n})`, `12345678901 ${n}`]) expect([text, holdsIdentityNumber(text)]).toEqual([text, true]);
});

test("a number split by markup, a character reference, a backslash or an underscore, or with a footnote mark", () => {
  const written = [
    "**000000** 00191", "000000 **00191**", "**000000**00191", "`000000` 00191", "~~000000~~ 00191", "_000000_ 00191", "__000000__ 00191", "***00**0000* 00191", "000000 [00191]",
    "000000<b>00191</b>", "<b>000000</b> <i class=\"x\">00191</i>", "000000<br/>00191", "000000<!-- x -->00191",
    "000000&nbsp;00191", "000000&NBSP;00191", "000000&nbsp 00191", "000000&nbsp10073", "000000&amp;nbsp;00191", "000000&#160;00191", "000000&#xA0;00191", "000000&#32 00191", "000000&ndash;00191", "000000&shy;00191", "000000&thinsp;00191", "&#48;00000 00191", "&#x30;00000 00191",
    "000000\\\n00191", "000000\\-00191", "000000\\_00191", "000000_00191", "000000__00191", "000000_-_00191", "00_00_00_00191",
    "00000000191²", "00000000191¹⁾", "00000000191<sup>2</sup>", "00000000191[^2]", "00000000191&sup2;", "0\u0301000000 0191".replace(" ", ""),
    // Markup that stands between the number and a digit beside it.
    "1<br>000000 00191", "1*00000000191*", "<a title=\"00000000191\">x</a>",
  ];
  for (const n of written) for (const text of [n, `sak ${n}, ny`, `000000 ${n}`]) expect([text, holdsIdentityNumber(text)]).toEqual([text, true]);
});

test("markup does not make one of digits that stand apart", () => {
  const not = [
    "`000000`, `00191`", "*000000* / *00191*", "| 000000 | 00191 |", "000000 a 00191", "000000&lt;00191", "000000&middot;00191", "`12345678901`", "**1**234567 8901", "2000-00-00_00191", "plans/2026_12_19_10234.md",
    "x² + 10² = 000000", "&#1234567;", "&#99999999;00", "<a href=\"/pull/104\">000000</a>, 00191", "1\\. 22334455 667",
  ];
  for (const text of not) expect([text, holdsIdentityNumber(text)]).toEqual([text, false]);
});

test("the mask hides every digit, whatever script or reference it is written in", () => {
  expect(maskIdentityNumber("Sak **０00000**&nbsp;00191² fra 2026")).toBe("Sak **######**&nbsp;###### fra ####");
  expect(maskIdentityNumber("Sak 12 fra 2026")).toBe("Sak 12 fra 2026");
});

test("300 KB of what could backtrack is read in well under a second", () => {
  const n = 300_000;
  for (const unit of ["0", "00 ", "00.", "<", "<a", "<!--", "&", "&#", "&#1", "*", "\\", "_", "a\u0301\u0316", "[", "0*", "000000 "]) {
    const started = performance.now();
    holdsIdentityNumber(unit.repeat(Math.ceil(n / unit.length)));
    expect([unit, performance.now() - started < 900]).toEqual([unit, true]);
  }
});

test("wrong check digits, another length, another grouping, or digits inside a longer run are not one", () => {
  const not = [
    "", "00000000190", "00000000181",
    // Only the second check digit fits, as in a bank account number.
    "00000000019", "0000000019", "00000 000191", "000000, 00191", "000000 / 00191", "000000\u00b700191",
    // Inside a longer run, also when the run goes on at the front of a date.
    `1${VALID}`, `${VALID}2`, "1000000 00191", "000000 001912", "2000-00-00 00191",
    // Dates beside counts and times.
    "19.12.26 10234 rader", "2026-12-19 10234", "191226 - 10235", "12.05.26 12.30", "2026-10-01-12345",
    // Commit ids, phone numbers and a number grouped as an account number.
    "commit 1234567890123", "9f12345678901ab", "+47 22 33 44 55", "22334455 667", "0000.00.00191",
  ];
  for (const text of not) expect([text, holdsIdentityNumber(text)]).toEqual([text, false]);
});
