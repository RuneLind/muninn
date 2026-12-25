/** Which texts with numbers in them the box on a wiki's first page keeps in the browser. */
import { describe, expect, test } from "bun:test";
import { hasLongNumber } from "./wiki-start-box-model.ts";

/** Nobody's: 31 December 2039, a made-up individual number for that century (500 or more), and the two control digits
 *  worked out from them. A day or a month past 40 is what the number's kind adds to it. */
const NUMBERS: [kind: string, number: string][] = [
  ["a birth number", "31123950057"],
  ["a D-number", "71123950040"],
  ["an H-number", "31523950110"],
  ["a synthetic one, month + 80", "31923950012"],
  ["a synthetic one, month + 65", "31773950086"],
  ["a synthetic D-number, month + 80", "71923950006"],
  ["a synthetic D-number, month + 65", "71773950150"],
];
/** Where people put signs: ddmmyy/nnnnn, dd/mm/yy/nnnnn, dd/mm/yy/nnn/nn, and between all. */
const GROUPS = [[6, 5], [2, 2, 2, 5], [2, 2, 2, 3, 2], Array<number>(11).fill(1)];
const SIGNS = ["", " ", ".", "-", "\u2013", "/", ",", "_", "|", "·", ":", ";", "(", ")", "*", "+", "\u00a0", "\u200b", ", "];
const written = (number: string, sign: string) =>
  GROUPS.map((group) => {
    let at = 0;
    return group.map((n) => number.slice(at, (at += n))).join(sign);
  });
const slashed = (number: string) => written(number, "/")[1]!;
const BIRTH = NUMBERS[0]![1];
/** The last digit one more than it should be. */
const wrongEnd = (number: string) => number.slice(0, -1) + ((Number(number.at(-1)) + 1) % 10);

describe("an identity number is held back", () => {
  test.each(NUMBERS)("%s, with any sign between its groups and other digits around it", (_, number) => {
    const passed: string[] = [];
    for (const sign of SIGNS) {
      for (const n of written(number, sign)) {
        for (const text of [n, `sak ${n}?`, `7/${n}`, `${n}/7`, `§ 2, 15/${n}, 3 (4)`]) if (!hasLongNumber(text)) passed.push(text);
      }
    }
    expect(passed).toEqual([]);
  });

  test.each([["wide", 0xff10], ["Arabic", 0x0660], ["Devanagari", 0x0966], ["mathematical, sans-serif", 0x1d7e2]])("in %s digits too", (_, zero) => {
    const other = (s: string) => s.replace(/\d/g, (d) => String.fromCodePoint(zero + Number(d)));
    expect(hasLongNumber(other(slashed(BIRTH)))).toBe(true);
    expect(hasLongNumber(other(slashed(wrongEnd(BIRTH))))).toBe(false);
  });

  test("the last day of a month, and 29 February", () => {
    expect([BIRTH, "29023650078"].map((n) => hasLongNumber(slashed(n)))).toEqual([true, true]);
  });
});

describe("a question with numbers goes through", () => {
  test.each([
    "Forskjellen på 883/2004, 987/2009", "883/2004 (987/2009)", "2023, 2024, 2025", "2023/2024, 2024/2025",
    "art. 11, 12, 13, 14, 15, 16", "artikkel 11.3, 12.1, 13.1, 16.1", "§§ 2-1, 2-5, 2-8, 2-9, 2-10", "kl. 10:30-11:45 (1/12)",
  ])("%s", (text) => expect(hasLongNumber(text)).toBe(false));

  test("every pair of these EU regulations, in any order", () => {
    const acts = ["883/2004", "987/2009", "1408/71", "574/72", "859/2003", "1231/2010", "465/2012"];
    const held: string[] = [];
    for (const a of acts) for (const b of acts) for (const text of [`${a}, ${b}`, `${a} (${b})?`]) if (hasLongNumber(text)) held.push(text);
    expect(held).toEqual([]);
  });

  test("one wrong digit anywhere, a first part that is no date, or a letter between", () => {
    for (let i = 0; i < BIRTH.length; i++) {
      const wrong = BIRTH.slice(0, i) + ((Number(BIRTH[i]) + 1) % 10) + BIRTH.slice(i + 1);
      expect([wrong, hasLongNumber(slashed(wrong))]).toEqual([wrong, false]);
    }
    // Right control digits, with day 00, 32, 72 and 81, 30 February, 31 April, and month 00, 13 and 99.
    for (const n of ["00019012441", "32019012432", "72019012426", "81019012468", "30029012454", "31049012473", "01009012490", "01139012409", "01999012414"]) expect([n, hasLongNumber(slashed(n))]).toEqual([n, false]);
    expect(hasLongNumber(`${BIRTH.slice(0, 2)}/${BIRTH.slice(2, 4)}/${BIRTH.slice(4, 6)} nr. ${BIRTH.slice(6)}`)).toBe(false);
  });
});

test("a long text of digits and signs is read fast", () => {
  const started = performance.now();
  expect(hasLongNumber("1/".repeat(100_000))).toBe(false);
  expect(performance.now() - started).toBeLessThan(600);
});
