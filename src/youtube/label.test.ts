/**
 * The font-free label renderer, over the bytes it actually produces.
 *
 * There is no image library and no ffmpeg here on purpose: the whole point of
 * `label.ts` is that a cell caption is arithmetic over a glyph table, so the
 * test is arithmetic too — an inked pixel is 255, a background pixel is 0, and
 * the PGM header is three lines of ASCII.
 */
import { test, expect, describe } from "bun:test";
import {
  GLYPHS,
  GLYPH_GAP,
  GLYPH_HEIGHT,
  GLYPH_WIDTH,
  assertGlyphTable,
  renderLabelStrip,
  renderTextBitmap,
  textBitmapWidth,
  toPgm,
} from "./label.ts";

/** The bitmap as `#`/`.` rows, which is the shape the glyph table is written in. */
function rowsOf(bitmap: { width: number; height: number; pixels: Uint8Array }): string[] {
  const out: string[] = [];
  for (let y = 0; y < bitmap.height; y++) {
    let row = "";
    for (let x = 0; x < bitmap.width; x++) row += bitmap.pixels[y * bitmap.width + x] === 255 ? "#" : ".";
    out.push(row);
  }
  return out;
}

describe("the glyph table", () => {

  test("every glyph renders as the exact rows it is drawn from", () => {
    // The `renderTextBitmap` case above spells out ONE glyph. With only that
    // one spelled out, a BLANKED `":"` or a garbled `"3"` ships and every test
    // still passes: the coverage case asks `toBeDefined()`, `assertGlyphTable`
    // counts rows and columns, and the `"7"` case reads a different key. A
    // garbled digit is a wrong second under a cell, which is the whole failure
    // this module exists to remove — so the shipped table is RETYPED here
    // rather than read back out of `GLYPHS`, which would be a tautology any
    // garble survives.
    const expected: Record<string, string[]> = {
      "0": [".###.", "#...#", "#..##", "#.#.#", "##..#", "#...#", ".###."],
      "1": ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
      "2": [".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"],
      "3": ["#####", "...#.", "..#..", "...#.", "....#", "#...#", ".###."],
      "4": ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
      "5": ["#####", "#....", "####.", "....#", "....#", "#...#", ".###."],
      "6": ["..##.", ".#...", "#....", "####.", "#...#", "#...#", ".###."],
      "7": ["#####", "....#", "...#.", "..#..", ".#...", ".#...", ".#..."],
      "8": [".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."],
      "9": [".###.", "#...#", "#...#", ".####", "....#", "...#.", ".##.."],
      ":": [".....", "..#..", "..#..", ".....", "..#..", "..#..", "....."],
      "#": [".#.#.", ".#.#.", "#####", ".#.#.", ".#.#.", "#####", ".#.#."],
      " ": [".....", ".....", ".....", ".....", ".....", ".....", "....."],
    };
    for (const [ch, rows] of Object.entries(expected)) {
      expect({ [ch]: rowsOf(renderTextBitmap(ch, 1)) }).toEqual({ [ch]: rows });
    }
    // The space is the ONLY glyph that renders blank, over the SHIPPED table
    // rather than over the literal above: a blanked digit or `:` is not merely
    // unreadable, it renders as a space, so the label loses a character and the
    // ones either side of it close no gap.
    const blank = Object.keys(GLYPHS).filter((ch) =>
      rowsOf(renderTextBitmap(ch, 1)).every((row) => !row.includes("#")),
    );
    expect(blank).toEqual([" "]);
    // …and the table holds nothing this case did not spell out.
    expect(Object.keys(GLYPHS).sort()).toEqual(Object.keys(expected).sort());
  });
});

describe("toPgm", () => {
  test("a binary P5 header followed by the plane verbatim", () => {
    const bitmap = renderTextBitmap("1", 1);
    const pgm = toPgm(bitmap);
    const header = `P5\n${GLYPH_WIDTH} ${GLYPH_HEIGHT}\n255\n`;
    expect(new TextDecoder().decode(pgm.subarray(0, header.length))).toBe(header);
    expect(pgm).toHaveLength(header.length + GLYPH_WIDTH * GLYPH_HEIGHT);
    expect([...pgm.subarray(header.length)]).toEqual([...bitmap.pixels]);
  });

  test("a plane whose byte count disagrees with its size is refused", () => {
    expect(() => toPgm({ width: 4, height: 4, pixels: new Uint8Array(15) })).toThrow(/16 bytes; got 15/);
  });
});
