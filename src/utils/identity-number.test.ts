import { expect, test } from "bun:test";
import { holdsIdentityNumber } from "./identity-number.ts";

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
