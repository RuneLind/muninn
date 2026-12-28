/**
 * Labels, table heads and marks are written as words. Outside the wiki reader no
 * rule sets capitals or small capitals but the one below; the wiki's own files
 * are listed with how often. The list only gets shorter: a file with fewer needs
 * its number lowered here, one with more is refused.
 *
 * What it cannot see: capitals that a script makes (`toUpperCase()`), that are
 * written so or that a font feature gives (`"smcp"`), a value a script hands on in
 * a variable of its own, what stands after `//` in a text, and files outside the
 * two folders or that are no `.ts`.
 */
import { expect, test } from "bun:test";
import { isWikiFile, resolved, settings, styleSources, variables } from "../../../test/style-source.ts";

/** The rules that may set capitals, each with why. */
const ALLOWED: Record<string, string> = {
  "src/dashboard/views/shared-styles.ts .fence-lang": "the language of a block of code, also in the wiki",
};
const WIKI: Record<string, number> = {
  "components/wiki-discuss-tab-view.ts": 2,
  "components/wiki-find-view.ts": 1,
  "components/wiki-key-sheet.ts": 1,
  "components/wiki-key-trace-model.ts": 1,
  "components/wiki-page-marks.ts": 1,
  "components/wiki-quiz.ts": 5,
  "components/wiki-selection-menu-model.ts": 1,
  "components/wiki-stale-tab.ts": 2,
  "wiki-board-page.ts": 2,
  "wiki-page.ts": 28,
};
const WHAT_TO_DO = "Write the words as words. A rule that needs capitals goes on ALLOWED, with why; the numbers in WIKI only go down.";

/** The rule of each place in a file that sets capitals. */
const capitals = (code: string, names = variables([code])): string[] =>
  settings(code, "text-transform|font-variant|font-variant-caps|font")
    .filter(({ value }) => resolved(value, names).some((v) => /\buppercase\b|\b(?:small|petite)-caps\b/i.test(v))).map(({ rule }) => rule);

test("no more capitals than there were", async () => {
  const files = await styleSources("src/dashboard/views", "src/chat/views"), names = variables(files.values());
  const found = [...files].map(([file, code]) => [file, capitals(code, names)] as const).filter(([, rules]) => rules.length);
  expect(found.filter(([file]) => !isWikiFile(file)).flatMap(([file, rules]) => rules.map((rule) => `${file} ${rule}`)), WHAT_TO_DO).toEqual(Object.keys(ALLOWED));
  expect(Object.fromEntries(found.filter(([file]) => isWikiFile(file)).map(([file, rules]) => [file.replace("src/dashboard/views/", ""), rules.length])), WHAT_TO_DO).toEqual(WIKI);
});

test("capitals are seen in each way to write them", () => {
  const SEEN = [
    ".a { text-transform: uppercase; }", ".a { text-transform:\n      UPPERCASE; }", ".a { text-transform : full-width uppercase; }",
    ".a { font-variant: small-caps; }", ".a { font-variant-caps: all-small-caps; }", ".a { font-variant: all-petite-caps; }", ".a { font: small-caps 12px serif; }",
    ".b { --x: uppercase; } .a { text-transform: var(--x); }",
    'el.style.textTransform = "uppercase";', "el.style['textTransform'] = 'uppercase';", "el.style['text-transform'] = a ? 'none' : 'uppercase';",
    "el.style.setProperty('text-transform', 'uppercase');", "html += '<b style=\"text-transform:uppercase\">';",
  ];
  expect(SEEN.filter((code) => capitals(code).length !== 1)).toEqual([]);
  expect(capitals(".a { text-transform: none; font: 600 12px/1.4 serif; } .b { text-transform: capitalize; } .uppercase { color: red; }")).toEqual([]);
});
