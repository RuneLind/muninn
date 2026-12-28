/**
 * No text under 11 px outside the wiki reader.
 *
 * What it cannot see: a size that code puts together (`${n}px`, `9 + "px"`) or
 * hands on in a variable of its own (`const s = "9px"`), a drawing made smaller
 * (`zoom`, `transform`), a `<small>` with no rule, what stands after `//` in a
 * text, a file that is no `.ts` in these two folders, and what an `em` or `%`
 * comes to when the box around it has its size from another file or from a rule
 * that does not begin its selector. Such a share is then taken of 16 px, so it
 * is named only when it is too small even there.
 */
import { expect, test } from "bun:test";
import { isWikiFile, resolved, settings, styleSources, UNKNOWN, variables } from "../../../test/style-source.ts";

const LEAST = 11, ROOT_PX = 16;

/** The rules that may be smaller, each with why. */
const SMALLER: Record<string, string> = {
  "src/dashboard/views/shared-styles.ts .caret 9px": "a triangle, no text",
};
const WHAT_TO_DO = `Text is at least ${LEAST} px. A rule for a mark that is no text goes on SMALLER, with why.`;

/** In px; a hundredth of the window as on the narrowest phone. */
const UNIT: Record<string, number> = { px: 1, pt: 4 / 3, rem: ROOT_PX, vw: 3.2, vh: 3.2, vmin: 3.2, vmax: 3.2 };
const WORD: Record<string, string> = { "xx-small": "9px", "x-small": "10px", smaller: "0.83em" };
const WORDS = new RegExp(`\\b(?:${Object.keys(WORD).join("|")})\\b`, "i");
/** The size in `font: 600 12px/1.4 serif`. */
const IN_FONT = new RegExp(`(?:calc|min|max|clamp)\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\)|(?<![\\w.#-])\\d*\\.?\\d+(?:[a-z]+|%)|${WORDS.source}`, "i");

/** A size in px, worked out as the browser does; NaN when it cannot be. */
function px(size: string, around: number): number {
  const sum = size.toLowerCase().replace(WORDS, (w) => WORD[w]!)
    .replace(/(\d*\.?\d+)([a-z]+|%)/g, (_, n: string, unit: string) => `(${n}*${{ ...UNIT, em: around, "%": around / 100 }[unit]})`)
    .replace(/\bcalc\b/g, "");
  if (/[^\d\s.+*/(),-]/.test(sum.replace(/\b(?:min|max|clamp)\b/g, ""))) return NaN;
  try {
    return new Function("min", "max", "clamp", `return ${sum}`)(Math.min, Math.max, (a: number, b: number, c: number) => Math.max(a, Math.min(b, c)));
  } catch { return NaN; }
}

/** Each size in a file that is under 11 px, or that nobody can work out: the rule's selector, or «style» for one a script writes, and the value as written. */
function tooSmall(code: string, names = variables([code])): string[] {
  const sizes = ["font-size", "font"].flatMap((property) => settings(code, property).flatMap(({ rule, value }) => resolved(value, names).flatMap((v) => {
    const written = v.replace(/!important/i, "").trim(), size = property === "font" ? IN_FONT.exec(written)?.[0] : written;
    // An svg's own attribute has no unit.
    return size && !size.includes(UNKNOWN) && (/\d/.test(size) || WORDS.test(size)) ? [{ rule, value, size: /^[\d.]+$/.test(size) ? `${size}px` : size }] : [];
  })));
  const own = new Map(sizes.flatMap(({ rule, size }) => (/em|%|smaller/i.test(size.replace(/rem/gi, "")) ? [] : rule.split(",").map((s) => [s.trim(), px(size, ROOT_PX)] as const)))
    .sort((a, b) => b[1] - a[1]));
  /** The size around a rule, where a rule for the start of its selector gives one: the smallest. */
  const around = (rule: string) => {
    for (let s = rule.split(",").at(-1)!.trim(); s.includes(" ");) {
      s = s.slice(0, s.lastIndexOf(" ")).replace(/\s*[>+~]$/, "");
      if (own.has(s)) return own.get(s)!;
    }
    return ROOT_PX;
  };
  // A size of 0 hides the text.
  return [...new Set(sizes.filter(({ rule, size }) => { const n = px(size, around(rule)); return !(n >= LEAST || n === 0); }).map(({ rule, value }) => `${rule} ${value}`))];
}

test("no text under 11 px outside the wiki reader", async () => {
  const files = await styleSources("src/dashboard/views", "src/chat/views"), names = variables(files.values());
  const found = [...files].flatMap(([file, code]) => (isWikiFile(file) ? [] : tooSmall(code, names).map((s) => `${file} ${s}`)));
  expect(found.sort(), WHAT_TO_DO).toEqual(Object.keys(SMALLER).sort());
});

/** Lines of code, and what is named in each. */
const cases = (all: [string, string[]][]) => { for (const [code, small] of all) expect([code, tooSmall(code)]).toEqual([code, small]); };

test("a small size is seen in each way to write it", () => cases([
  [".a {\n  color: red;\n  font-size:\n    10.5px;\n}", [".a 10.5px"]],
  [".a { font-size: 9px!important }", [".a 9px!important"]],
  [".a { font-size: 10PX; } .b { FONT-SIZE: 9px; }", [".a 10PX", ".b 9px"]],
  ["@media (max-width: 700px) { .a { font-size: 9.5px; } }", [".a 9.5px"]],
  [".a { font: 600 10px/1.6 serif; }", [".a 600 10px/1.6 serif"]],
  [".a { font: 600 calc(12px - 2px)/1.6 serif; }", [".a 600 calc(12px - 2px)/1.6 serif"]],
  [".a { font-size: 0.6rem; } .b { font-size: 8pt; } .c { font-size: x-small; }", [".a 0.6rem", ".b 8pt", ".c x-small"]],
  [".a { font-size: 12px; } .a .b { font-size: 0.9em; }", [".a .b 0.9em"]],
  [".a { font-size: 12px; } .a > b { font-size: 90%; }", [".a > b 90%"]],
  [".a { font-size: 12px; } .a b { font-size: smaller; }", [".a b smaller"]],
  [".a .b { font-size: 0.6em; }", [".a .b 0.6em"]],
  [".a { font-size: 12px; } @media (max-width: 700px) { .a { font-size: 14px; } } .a .b { font-size: 0.9em; }", [".a .b 0.9em"]],
  // Worked out as the browser does.
  [".a { font-size: calc(12px * 0.8); }", [".a calc(12px * 0.8)"]],
  [".a { font-size: clamp(9px, 2vw, 14px); }", [".a clamp(9px, 2vw, 14px)"]],
  [".a { font-size: min(12px, 3vw); }", [".a min(12px, 3vw)"]],
  [".a { font-size: 2mm; }", [".a 2mm"]],
  // Through a variable.
  [".a { --x: 9px; } .b { font-size: var(--x); }", [".b var(--x)"]],
  [".a { --x: 12px; --y: var(--x); } .b { font-size: calc(var(--y) * 0.8); }", [".b calc(var(--y) * 0.8)"]],
  [".a { font-size: var(--none, 9px); }", [".a var(--none, 9px)"]],
  // From a script.
  ['html += \'<div class="x" style="color:red;font-size:10px">\' + n;', ["style 10px"]],
  ["html += '<i style=\"font-size:' + (a ? '12px' : '9px') + '\">';", ["style 9px"]],
  ["html = `<i style=\"font-size: ${a ? '9px' : '12px'}\">`;", ["style 9px"]],
  ["if (x) { el.style.fontSize = '9px'; }", ["style 9px"]],
  ["el.style.fontSize = a\n  ? '12px'\n  : '9px';", ["style 9px"]],
  ["el.style['font-size'] = '9px'; b.style[\"fontSize\"] = '8px';", ["style 9px", "style 8px"]],
  ["el.style.setProperty('font-size', '9px')", ["style 9px"]],
  ["Object.assign(el.style, { fontSize: '9px', padding: '4px' });", ["style 9px"]],
  ["ctx.font = '9px sans-serif';", ["style 9px sans-serif"]],
  ['svg += \'<text x="4" font-size="8">\';', ["style 8"]],
  ["t.setAttribute('font-size', '9');", ["style 9"]],
]));

test("and what is large enough, or no size, is not", () => cases([
  [".a { font-size: 11px; font: 600 11px/8px serif; } @media (max-width: 9px) { .a { font-size: 11px; } }", []],
  [".a { font-size: 14px; } .a .b { font-size: 0.9em; }", []],
  [".a { font-size: 24px; } .a > .b .c { font-size: 50%; }", []],
  [".a { font-size: max(11px, 0.6em); } .b { font-size: calc(14px - 2px); } .c { font-size: min(100%, 14px); }", []],
  [".a { font-size: var(--none, 12px); }", []],
  ["Object.assign(el.style, { fontSize: '12px' }); el.style.padding = '4px';", []],
  [".a { font-size: 0; } .b { font-size: 0px; }", []],
  [".a { font-size: inherit; font: inherit; } .b { font-size-adjust: 0.5; --font: 9px; }", []],
  ["if (el.style.fontSize == '9px') return;", []],
]));
