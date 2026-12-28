/**
 * No text under 11 px outside the wiki reader.
 *
 * What it cannot see: a size that code puts together (`${n}px`), one drawn on a
 * canvas or with a transform, and what an `em` or `%` comes to when the box
 * around it has its size from another file. Such a share is then taken of 16 px,
 * so it is named only when it is too small even there.
 */
import { expect, test } from "bun:test";
import { isWikiFile, styleSources } from "../../../test/style-source.ts";

const LEAST = 11, ROOT_PX = 16;

/** The rules that may be smaller, each with why. */
const SMALLER: Record<string, string> = {
  "src/dashboard/views/shared-styles.ts .caret 9px": "a triangle, no text",
  "src/dashboard/views/components/site-nav.ts .nav-caret 9px": "a triangle, no text",
};

const NAMED: Record<string, number> = { "xx-small": 9, "x-small": 10 };
const SIZE = /(?<![\w.#-])(\d*\.?\d+)(px|pt|rem|em|%)|\b(xx-small|x-small|smaller)\b/g;

/** Each size under 11 px in a file: the rule's selector, or «style» for one a script writes, and the size as written. */
function tooSmall(source: string): string[] {
  const css = source.replace(/\$\{[^{}]*\}/g, (x) => x.replace(/[^\n]/g, " "));
  const found = [...css.matchAll(/font(?:-size|Size)?\s*(?:[:=]|["'`]\s*,)\s*\\?["'`]?([^;"'`}\\]+)/g)].map((m) => {
    const before = css.slice(0, m.index), open = before.lastIndexOf("{");
    const inline = /style\s*=\s*\\?["'][^"'{}<>]*$/.test(before) || !/^font(-size)?\s*:/.test(m[0]) || before.lastIndexOf("}") > open;
    const selector = inline ? "style" : before.slice(0, open).split(/[{};`]/).at(-1)!.trim().replace(/\s+/g, " ");
    // An svg's own attribute has no unit.
    const value = m[1]!.trim(), sizes = /^font-size\s*=/.test(m[0]) ? [[Number.parseFloat(value), "px"] as const] : [...value.matchAll(SIZE)].map((s) => (s[3] ? (s[3] === "smaller" ? [5 / 6, "em"] as const : [NAMED[s[3]]!, "px"] as const) : [Number(s[1]), s[2]!] as const));
    // In `font`, what follows the size is a line height or a name.
    return { selector, value, sizes: /^font\s*:/.test(m[0]) ? sizes.slice(0, 1) : sizes };
  });
  const px = new Map(found.flatMap(({ selector, sizes }) => (sizes[0]?.[1] === "px" ? selector.split(",").map((s) => [s.trim(), sizes[0]![0]] as const) : [])));
  /** The size around a rule, where a rule for the start of its selector gives one. */
  const around = (selector: string) => {
    for (let s = selector.split(",").at(-1)!.trim(); s.includes(" ");) {
      s = s.slice(0, s.lastIndexOf(" ")).replace(/\s*[>+~]$/, "");
      if (px.has(s)) return px.get(s)!;
    }
    return ROOT_PX;
  };
  return found.filter(({ selector, sizes }) => sizes.some(([n, unit]) => {
    const by = { px: 1, pt: 4 / 3, rem: ROOT_PX, em: around(selector), "%": around(selector) / 100 }[unit]!;
    return n * by < LEAST;
  })).map(({ selector, value }) => `${selector} ${value}`);
}

test("no text under 11 px outside the wiki reader", async () => {
  const found: string[] = [];
  for (const [file, source] of await styleSources("src/dashboard/views", "src/chat/views")) {
    if (!isWikiFile(file)) found.push(...tooSmall(source).map((s) => `${file} ${s}`));
  }
  expect(found.sort()).toEqual(Object.keys(SMALLER).sort());
});

test("a small size is seen in each way to write it", () => {
  const cases: [string, string[]][] = [
    [".a {\n  color: red;\n  font-size:\n    10.5px;\n}", [".a 10.5px"]],
    ['html += \'<div class="x" style="color:red;font-size:10px">\' + n;', ["style 10px"]],
    ["if (x) { el.style.fontSize = '9px'; }", ["style 9px"]],
    ["el.style.setProperty('font-size', '9px')", ["style 9px"]],
    ['svg += \'<text font-size="8">\';', ["style 8"]],
    [".a { font: 600 10px/1.6 serif; }", [".a 600 10px/1.6 serif"]],
    [".a { font: 600 11px/8px serif; }", []],
    [".a { font-size: 0.6rem; }", [".a 0.6rem"]],
    [".a { font-size: 8pt; }", [".a 8pt"]],
    [".a { font-size: x-small; }", [".a x-small"]],
    [".a { font-size: clamp(9px, 2vw, 14px); }", [".a clamp(9px, 2vw, 14px)"]],
    [".a { font-size: 12px; } .a .b { font-size: 0.9em; }", [".a .b 0.9em"]],
    [".a { font-size: 12px; } .a > b { font-size: 90%; }", [".a > b 90%"]],
    [".a { font-size: 14px; } .a .b { font-size: 0.9em; }", []],
    [".a .b { font-size: 0.6em; }", [".a .b 0.6em"]],
    ["@media (max-width: 9px) { .a { font-size: 11px; } }", []],
  ];
  for (const [source, small] of cases) expect([source, tooSmall(source)]).toEqual([source, small]);
});
