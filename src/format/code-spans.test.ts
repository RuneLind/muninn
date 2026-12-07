import { test, expect, describe } from "bun:test";
import { codeSpanContent, lineCodeSpanRanges } from "./code-spans.ts";

const content = (line: string) => lineCodeSpanRanges(line).map((r) => codeSpanContent(line, r));

describe("lineCodeSpanRanges", () => {
  test("ranges cover the delimiters and report the run length", () => {
    expect(lineCodeSpanRanges("a `b` c ``d`` e")).toEqual([
      { start: 2, end: 5, runLen: 1 },
      { start: 8, end: 13, runLen: 2 },
    ]);
  });

  test("a run of N closes only on exactly N", () => {
    expect(lineCodeSpanRanges("``a`b```c``")).toEqual([{ start: 0, end: 11, runLen: 2 }]);
  });

  test("an unmatched run is literal and the scan continues past it", () => {
    expect(lineCodeSpanRanges("``` x `y`")).toEqual([{ start: 6, end: 9, runLen: 1 }]);
    expect(lineCodeSpanRanges("a ` b")).toEqual([]);
  });

  test("a longer run inside a shorter span is content", () => {
    expect(lineCodeSpanRanges("` ``` `")).toEqual([{ start: 0, end: 7, runLen: 1 }]);
  });
});

describe("lineCodeSpanRanges — backslash escapes", () => {
  test("an escaped backtick cannot open; the rest of its run opens one shorter", () => {
    expect(content("\\`a`")).toEqual([]);
    expect(content("\\``a`")).toEqual(["a"]);
    expect(content("\\```a``")).toEqual(["a"]);
    expect(lineCodeSpanRanges("\\``a`")).toEqual([{ start: 2, end: 5, runLen: 1 }]);
  });

  test("an escaped backslash leaves the backtick free to open", () => {
    expect(content("\\\\`a`")).toEqual(["a"]);
    expect(content("\\\\\\`a`")).toEqual([]);
  });

  test("a closer ignores a backslash: inside a span it is literal", () => {
    expect(content("`a\\`b`")).toEqual(["a\\"]);
  });

  test("an escaped opener frees the next backtick to pair", () => {
    expect(content("Press \\` then `ls` there")).toEqual(["ls"]);
    expect(content("\\`a` b`")).toEqual([" b"]);
  });
});

describe("lineCodeSpanRanges is linear (A4 fix round 2)", () => {
  // Each unmatched opener scanned to the end of the line: 597 ms at ae0772b1
  // for `` \``a `` × 16k (each run escaped to a one-backtick opener, and no
  // one-backtick run closes it); runs of every length up to 360 took 15 ms.
  test("unmatched openers on one long line pair in well under 100 ms", () => {
    let growing = "";
    for (let n = 1; n <= 360; n++) growing += `${"`".repeat(n)}a`;
    for (const line of ["\\``a".repeat(16_384), growing, "`a` ".repeat(32_768)]) {
      const t0 = performance.now();
      lineCodeSpanRanges(line);
      expect(performance.now() - t0).toBeLessThan(100);
    }
  });
});
