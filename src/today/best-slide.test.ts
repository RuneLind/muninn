import { describe, expect, test } from "bun:test";
import type { SlideLine } from "../summaries/slide-text.ts";
import { bestSlide, countFigures, slideKind, slidePoints } from "./best-slide.ts";

const line = (text: string, height = 30, top = 100): SlideLine => [text, 50, top, 400, height];
/** `n` lines of plain words, after the ones given. */
const words = (n: number, first: SlideLine[] = [], height = 30) => [...first, ...Array.from({ length: n - first.length }, () => line("the tide turns", height))];
const code = (n: number) => Array.from({ length: n }, () => line("const crane = 1"));
const numbers = (n: number) => Array.from({ length: n }, (_, i) => line(`berth ${i + 10}`));

describe("a slide's kind", () => {
  test.each<[string, SlideLine[], string]>([
    ["3 lines are little, whatever they say", code(3), "little"],
    ["4 lines are not", words(4), "text"],
    ["4 lines of code are code", words(26, code(4)), "code"],
    ["SQL is code", words(26, Array.from({ length: 4 }, () => line("SELECT berth"))), "code"],
    ["3 lines of code are not", words(5, code(3)), "text"],
    ["code on 15% of the lines is not", words(40, code(6)), "text"],
    ["code comes before a full screen", words(40, code(7), 10), "code"],
    ["35 lines, most of them small, are a screen", words(35, [], 21), "screen"],
    ["34 are not", words(34, [], 21), "text"],
    ["small is lower than 22", words(35, [], 22), "text"],
    ["60% small is not enough", [...words(24, [], 10), ...words(16)], "text"],
    ["a screen comes before numbers", Array.from({ length: 40 }, () => line("berth 42", 10)), "screen"],
    ["5 numbers", words(17, numbers(5)), "numbers"],
    ["4 numbers", words(5, numbers(4)), "text"],
    ["5 numbers on too many lines", words(18, numbers(5)), "text"],
    ["a single digit is no number", Array.from({ length: 6 }, () => line("berth 4")), "text"],
  ])("%s", (_, lines, kind) => expect(slideKind(lines)).toBe(kind as ReturnType<typeof slideKind>));
});

describe("a slide's points", () => {
  const plain = (n: number, lines: SlideLine[] = []) => slidePoints([...lines, ...Array.from({ length: n - lines.length }, () => line("the tide turns", 0))]);
  test("by kind", () => {
    expect(slidePoints(words(5, numbers(5), 0).map(([t, l, top, w]) => [t, l, top, w, 0]))).toBe(3);
    expect(plain(5)).toBe(2);
    expect(plain(3)).toBe(0);
    expect(slidePoints(code(5).map(([t, l, top, w]) => [t, l, top, w, 0]))).toBe(0);
    expect(plain(40)).toBe(-2);
  });
  test("6 to 28 lines give 1.5", () => expect([5, 6, 28, 29].map((n) => plain(n))).toEqual([2, 3.5, 3.5, 2]));
  test("the tallest line of four letters in the upper part, at most 70", () => {
    const with1 = (l: SlideLine) => plain(5, [l]) - 2;
    expect(with1(line("Crane", 35, 519))).toBe(1);
    expect(with1(line("Crane", 140))).toBe(2);
    expect(with1(line("Crane", 35, 520))).toBe(0);
    expect(with1(line("Tid 2030", 35))).toBe(0);
  });
});

describe("the best slide", () => {
  test("has the most points, and the earliest wins a tie", () => {
    expect(bestSlide(new Map([[90, words(8)], [40, words(8)], [10, words(4)]]))).toBe(40);
  });
  test("a slide with no text is none, a screen is better than nothing", () => {
    expect(bestSlide(new Map([[10, []], [20, words(40, [], 5)]]))).toBe(20);
    expect(bestSlide(new Map([[10, []]]))).toBeNull();
    expect(bestSlide(new Map())).toBeNull();
  });
});

test("figures: different ones, with their unit, no year, no single digit, none from a link", () => {
  expect(countFigures("12 cranes, 12 ships and 12% of $12; 12 % again, 7 tugs")).toBe(3);
  expect(countFigures("40 trillion, 40 billion and 40.")).toBe(3);
  expect(countFigures("In 1899, 2027 and 1700")).toBe(1);
  expect(countFigures("see https://example.com/55/66")).toBe(0);
});
