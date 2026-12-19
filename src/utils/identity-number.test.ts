import { expect, test } from "bun:test";
import { holdsIdentityNumber, identityReadings, maskIdentityNumber } from "./identity-number.ts";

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
    "000000&nbsp;00191", "000000&NBSP;00191", "000000&emsp13;00191", "000000&frac12;00191", "000000&amp;nbsp;00191", "000000&#160;00191", "000000&#xA0;00191", "000000&#32 00191", "000000&ndash;00191", "000000&shy;00191", "0000&shy;00 00191", "000000&#xA0 00191", "000000&thinsp;00191", "&#48;00000 00191", "&#x30;00000 00191",
    "000000\\\n00191", "000000\\-00191", "000000\\_00191", "000000_00191", "000000__00191", "000000_-_00191", "00_00_00_00191",
    "00000000191²", "00000000191¹⁾", "00000000191<sup>2</sup>", "00000000191[^2]", "00000000191&sup2;", "0\u0301000000 0191".replace(" ", ""),
    // Markup that stands between the number and a digit beside it.
    "[000000](https://x.no/a_b) 00191", "[000000](x)[00191](y)", "[000000][ref] 00191", "000000 [[plans/a|00191]]", "[x](/sak/00000000191)", "000000{\" \"}00191", "{000000} '00191'", "«000000» “00191”",
    "<b>1</b>000000<i>00191</i><b>2</b>", "1\ufe0f\u20e300000000191", "1\ufe0f\u20e300000000191²", "&#00000000191", "00000000191&#50;", "0\ufe0f\u20e30000000191", "⁰⁰⁰⁰⁰⁰⁰⁰¹⁹¹",
    "1<br>000000 00191", "1*00000000191*", "<a title=\"00000000191\">x</a>",
  ];
  for (const n of written) for (const text of [n, `sak ${n}, ny`, `000000 ${n}`]) expect([text, holdsIdentityNumber(text)]).toEqual([text, true]);
});

test("markup does not make one of digits that stand apart", () => {
  const not = [
    "`000000`, `00191`", "*000000* / *00191*", "| 000000 | 00191 |", "000000 a 00191", "000000&lt;00191", "000000&middot;00191", "000000&comma;00191", "[000000](x), [00191](y)", "{000000: 00191}", "\"000000\", \"00191\"", "`12345678901`", "**1**234567 8901", "2000-00-00_00191", "plans/2026_12_19_10234.md",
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
  for (const unit of ["\uFDFA", "\uFDFA0", "](", "[[a", "&a", "{\" \"}", "²", "ﾞ", "0", "00 ", "00.", "<", "<a", "<!--", "&", "&#", "&#1", "*", "\\", "_", "a\u0301\u0316", "[", "0*", "000000 "]) {
    const started = performance.now();
    holdsIdentityNumber(unit.repeat(Math.ceil(n / unit.length)));
    expect([unit, performance.now() - started < 600]).toEqual([unit, true]);
  }
});

test("40,000 combining marks on one letter, or on a digit, are read in well under a second, and hide nothing after them", () => {
  for (const on of ["a", "0"]) {
    const started = performance.now();
    expect(holdsIdentityNumber(`${on}${"\u0301\u0316".repeat(20_000)} ${VALID}`)).toBe(true);
    expect(performance.now() - started < 600).toBe(true);
  }
});

/** The check before it had more than one reading (muninn 8ebd77b9), as it stood. */
function plainCheck(text: string): boolean {
  const GAP = String.raw`(?: ?[.\p{Pd}\u2212] ?| )`;
  const WRITTEN = new RegExp(String.raw`(?<!\d)(?=((?:\d{6}|\d\d${GAP}\d\d${GAP}\d\d)${GAP}?\d{3}${GAP}?\d\d)(?!\d))`, "gu");
  const check = (d: number[], w: number[]) => (11 - (w.reduce((sum, x, i) => sum + x * d[i]!, 0) % 11)) % 11;
  const read = text.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/[\s\p{Cc}]+/gu, " ");
  return [...read.matchAll(WRITTEN)].some((m) => {
    const d = m[1]!.replace(/\D/g, "").split("").map(Number);
    return check(d, [3, 7, 6, 1, 8, 9, 4, 5, 2]) === d[9] && check(d, [5, 4, 3, 2, 7, 6, 5, 4, 3, 2]) === d[10];
  });
}

test("what the plain reading finds is always found, whatever stands around the number", () => {
  let seed = 11;
  const pick = <T>(xs: readonly T[]): T => xs[(seed = (seed * 48_271) % 2_147_483_647) % xs.length]!;
  const PARTS = [
    "000000", "00191", VALID, "00.00.00", "00 00 00", "001 91", "⁰⁰⁰⁰⁰⁰", "００１９１", "1", "2", "²", "①", "½", " ", "  ", " ", "-", " - ", ".", "\u2013", "\u2212", "\u00ad", "\u200b", "\n", "\u0001", "_", "*", "**", "`", "~", "\\",
    "&#", "&#x", "&#32;", "&#50;", "&", ";", "&nbsp;", "&amp;", "&lt;", "&shy;", "&x;", "<b>", "</b>", "<a title=\"", "\">", "<", ">", "[", "]", "](", ")", "[[", "|", "{\" \"}", "\"", "'", "\u0301", "\ufe0f\u20e3", "a", "æ", "ﷺ", "㏠", "/", ",",
  ];
  let found = 0;
  for (let i = 0; i < 60_000; i++) {
    const text = Array.from({ length: 2 + (i % 7) }, () => pick(PARTS)).join("");
    if (!plainCheck(text)) continue;
    found++;
    expect([text, holdsIdentityNumber(text)]).toEqual([text, true]);
  }
  expect(found).toBeGreaterThan(2_000);
});

test("each reading finds a number no other one does", () => {
  // 00.00.00 00191 in pieces. Each choice puts an obstacle where only it gets past it:
  // between two pairs a space is needed beside the other dot, and in a pair nothing may be.
  const site = { before: "", first: "00", gap: "", third: "00", last: "00", one: "1", after: "", wrap: (n: string) => n };
  const REFERENCE_SITES = { "as they stand": { before: "&#" }, decoded: { first: "&#48;0" } };
  const MARKUP_SITES = { "tags kept": { wrap: (n: string) => `<a title="${n}">x</a>` }, "a space": { gap: "<br>" }, nothing: { last: "0**0" } };
  const MARK_SITES = { "as they stand": { one: "¹" }, "a space": { after: "²3" }, nothing: { third: "0\u03010" } };
  const made: string[] = [];
  for (const [references, a] of Object.entries(REFERENCE_SITES)) for (const [markup, b] of Object.entries(MARKUP_SITES)) for (const [marks, c] of Object.entries(MARK_SITES)) {
    const p = { ...site, ...a, ...b, ...c };
    const text = p.wrap(`${p.before}${p.first}${p.gap}00${p.gap && "."}${p.third} ${p.last}${p.one}91${p.after}`);
    const name = `references ${references}, markup ${markup}, marks ${marks}`;
    made.push(name);
    expect([text, [...identityReadings(text)].filter(([, read]) => plainCheck(read)).map(([n]) => n)]).toEqual([text, [name]]);
  }
  expect([...identityReadings("")].map(([name]) => name)).toEqual(made);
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
