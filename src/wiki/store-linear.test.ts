import { describe, expect, test } from "bun:test";
import { extractDesc, extractMarkdownLinks, flattenLinks, flattenWikiLinks, markdownLinkSpans, proseWordCount } from "./store.ts";

/** 40,000 of each on one page. The regexes these functions ran took 3.9 to 12 s for each on a
 *  laptop, and four times that for twice as many; now it is under 0.05 s, so 1 s leaves a slow
 *  runner room. That the matches are the same: `src/format/linear-scan.test.ts`. */
const LIMIT_MS = 1_000;
const page = (token: string) => `x ${token.repeat(40_000)}`;
const OPENERS: [string, string][] = [["[ in text", "ord [ mer "], ["![", "ord ![a "], ["[[", "[[a "], ["[[ with a label", "[[a|"]];
const READERS: [string, (s: string) => unknown, [string, string][]][] = [
  ["markdownLinkSpans", markdownLinkSpans, [...OPENERS, ["]( without )", "[a](b\n"]]],
  ["extractMarkdownLinks", extractMarkdownLinks, OPENERS],
  ["proseWordCount", proseWordCount, OPENERS],
  ["flattenWikiLinks", flattenWikiLinks, [...OPENERS, ["]( without )", "[a](b\n"]]],
  ["flattenLinks", flattenLinks, OPENERS],
  ["extractDesc", extractDesc, OPENERS],
];

describe("reading a page takes time in step with its length", () => {
  const took = (read: (s: string) => unknown, text: string) => {
    const start = performance.now();
    read(text);
    return performance.now() - start;
  };
  for (const [name, read, tokens] of READERS) {
    test.each(tokens)(`${name}: a long run of %s that never closes`, (_, token) => {
      expect(took(read, page(token))).toBeLessThan(LIMIT_MS);
    }, 60_000);
  }

  test("flattenLinks: a long run of * and _ inside a word", () => {
    expect(took(flattenLinks, `x${"*_".repeat(40_000)}a`)).toBeLessThan(LIMIT_MS);
  }, 60_000);
});

test("emphasis signs go at the edge of a word and stay inside it", () => {
  expect(flattenLinks("*en* _to_ a_b_c x*_*_y slutt*_* *_")).toBe("en to a_b_c x*_*_y slutt ");
});

test("a link's place says whether it is an image", () => {
  expect(markdownLinkSpans("[a](b.md) ![c](d.png)")).toEqual([{ start: 0, end: 9, image: false }, { start: 10, end: 21, image: true }]);
});

test("a label loses the spaces around it, and one of only spaces gives way to the target", () => {
  expect(flattenWikiLinks("x[[ Side A | en side ]]x[[ Side B |  ]]x[ tekst ](side.md)x")).toBe("xen sidexSide Bxtekstx");
  expect(flattenLinks("x[ tekst ](side.md)x![ bilde ](b.png)x[[Side A| en side ]]x")).toBe("xtekstxbildexen sidex");
});
