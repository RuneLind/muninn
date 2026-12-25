/** Which texts with numbers in them the box on a wiki's first page keeps in the browser. */
import { describe, expect, test } from "bun:test";
import { hasLongNumber } from "./wiki-start-box-model.ts";

/** No person's: a made-up date and individual number, and the two control digits worked out from them. A day or a
 *  month past 40 is what the number's kind adds to it. */
const NUMBERS: [kind: string, number: string][] = [
  ["a birth number", "01019012480"],
  ["a D-number", "41019012393"],
  ["an H-number", "01419012382"],
  ["a synthetic one, month + 80", "01819012365"],
  ["a synthetic one, month + 65", "01669012329"],
  ["a synthetic D-number, month + 80", "41819012359"],
  ["a synthetic D-number, month + 65", "41669012312"],
];
/** Where people put signs: 010190/12480, 01/01/90/124/80, and between all. */
const GROUPS = [[6, 5], [2, 2, 2, 5], [2, 2, 2, 3, 2], Array<number>(11).fill(1)];
const SIGNS = ["", " ", ".", "-", "\u2013", "/", ",", "_", "|", "·", ":", ";", "(", ")", "*", "+", "\u00a0", "\u200b", ", "];
const written = (number: string, sign: string) =>
  GROUPS.map((group) => {
    let at = 0;
    return group.map((n) => number.slice(at, (at += n))).join(sign);
  });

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
    expect(hasLongNumber(other("01/01/90/12480"))).toBe(true);
    expect(hasLongNumber(other("01/01/90/12481"))).toBe(false);
  });

  test("the last day of a month, and 29 February", () => {
    expect(["31/12/90/12431", "29/02/90/12405"].map(hasLongNumber)).toEqual([true, true]);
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
    const number = "01019012480";
    const slashed = (n: string) => written(n, "/")[1]!;
    for (let i = 0; i < number.length; i++) {
      const wrong = number.slice(0, i) + ((Number(number[i]) + 1) % 10) + number.slice(i + 1);
      expect([wrong, hasLongNumber(slashed(wrong))]).toEqual([wrong, false]);
    }
    // Right control digits, with day 00, 32, 72 and 81, 30 February, 31 April, and month 00, 13 and 99.
    for (const n of ["00019012441", "32019012432", "72019012426", "81019012468", "30029012454", "31049012473", "01009012490", "01139012409", "01999012414"]) expect([n, hasLongNumber(slashed(n))]).toEqual([n, false]);
    expect(hasLongNumber("01/01/90 nr. 12480")).toBe(false);
  });
});

test("a long text of digits and signs is read fast", () => {
  const started = performance.now();
  expect(hasLongNumber("1/".repeat(100_000))).toBe(false);
  expect(performance.now() - started).toBeLessThan(600);
});
