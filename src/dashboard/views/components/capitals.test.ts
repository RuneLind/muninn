/**
 * Labels, table heads and marks are written as words. Outside the wiki reader no
 * rule sets capitals or small capitals but the one below; the wiki's own files
 * are listed with how often. The list only gets shorter: a file with fewer needs
 * its number lowered here, one with more is refused.
 */
import { expect, test } from "bun:test";
import { styleSources } from "../../../test/style-source.ts";

const LEFT: Record<string, number> = {
  // `.fence-lang`: the language of a block of code, also in the wiki.
  "dashboard/views/shared-styles.ts": 1,
  "dashboard/views/components/wiki-discuss-tab-view.ts": 2,
  "dashboard/views/components/wiki-find-view.ts": 1,
  "dashboard/views/components/wiki-key-sheet.ts": 1,
  "dashboard/views/components/wiki-key-trace-model.ts": 1,
  "dashboard/views/components/wiki-page-marks.ts": 1,
  "dashboard/views/components/wiki-quiz.ts": 5,
  "dashboard/views/components/wiki-selection-menu-model.ts": 1,
  "dashboard/views/components/wiki-stale-tab.ts": 2,
  "dashboard/views/wiki-board-page.ts": 2,
  "dashboard/views/wiki-page.ts": 28,
};

const capitals = (css: string): number =>
  css.match(/text-transform\s*:\s*uppercase|font-variant(-caps)?\s*:[^;"'`}]*small-caps|\bfont\s*:[^;"'`}]*small-caps|textTransform\s*[=:]\s*["'`]uppercase/g)?.length ?? 0;

test("no more capitals than there were", async () => {
  const found: Record<string, number> = {};
  for (const [file, css] of await styleSources("src/dashboard/views", "src/chat/views")) {
    const n = capitals(css);
    if (n) found[file.replace(/^src\//, "")] = n;
  }
  expect(found).toEqual(LEFT);
});

test("capitals are seen in each way to write them", () => {
  for (const css of ["text-transform: uppercase", "text-transform : uppercase", "font-variant: small-caps", "font-variant-caps: all-small-caps", "font: small-caps 12px serif", 'el.style.textTransform = "uppercase"']) {
    expect([css, capitals(`.a { ${css}; }`)]).toEqual([css, 1]);
  }
  expect(capitals(".a { text-transform: none; font: 600 12px/1.4 serif; }")).toBe(0);
});
