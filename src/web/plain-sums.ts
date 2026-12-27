/**
 * Formula code in an answer as plain text: some models write a sum as
 * `$$3 \times 4 = \mathbf{12}$$`, and no surface here draws formulas.
 */
import { lineCodeSpanRanges } from "../format/code-spans.ts";
import { isSeparatorRow, isTableRow, listItemLines, paragraphLines, parseBlocks, readerFencedLines, type Block, type ListChild } from "../format/markdown-ast.ts";

const SYMBOLS: Record<string, string> = {
  times: "×", cdot: "·", div: "÷", approx: "≈", le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", pm: "±",
  rightarrow: "→", to: "→",
  "%": "%", ",": "\u202f", ";": "\u202f", ":": "\u202f", " ": " ", "!": "",
};

/** What makes the text between two dollar signs a formula, and not two prices. */
const SIGN_RE = /\\[A-Za-z%,;:! ]|\{,\}/;

const MAX_DEPTH = 8;
const LETTERS_RE = /\p{L}+/uy;

// These stand in the text while a formula is read; none of them can be in an answer.
/** Around a fraction: parentheses or nothing, when it is known what stands beside it. */
const OPEN = "\x01", CLOSE = "\x02";
/** Around letters that are factors, as in `xy`. Letters in \text are a word. */
const FACTOR = "\x03";
/** A `*` that means times, and not bold or italic. */
const STAR = "\x04";
const MARKS_RE = /[\x01-\x05]/g;

/** What needs no parentheses under a fraction's line: one number, one word or one letter, bold or not. */
const ONE_PART_RE = /^(\*\*)?(?:\d+(?:[.,]\d+|\u202f\d{3})*\s?%?|\p{L}+|\x03\p{L}\x03)\1$/u;

/** How much of the text beside a formula is read. */
const REACH = 200;
/** What ends the text beside a formula: the line, or in a table the cell. */
const LINE_END_RE = /\n|<br\s*\/?>/i;
const CELL_END_RE = /\n|<br\s*\/?>|\|/i;
const ROW_RE = /[\s>]*\|/y;
/** Spaces and bold or italic signs. */
const GAP_RE = /(?:[^\S\n]|[*_~])*/y;

const QUOTES = "\"'“”„‘’‚«»";
const UNIT = "(?:kr|[kcm]m|[km]g|[dcm]l)";
// What is known to be harmless beside a fraction. Anything else gives it parentheses.
/** Before it: nothing, a sign that takes all of it, an opening bracket, a quotation mark, a word. */
const BEFORE_RE = new RegExp(`(?:^\\s*(?:(?:#{1,6}|\\[[ xX]\\])\\s+)?|[=≈≠<>≤≥→×·⋅([{\\x01\\x04]\\s*|[${QUOTES}]|\\p{L}{2}\\s*[:,;.]?\\s*)$`, "u");
/** But a unit goes with the number before it: `12 / 3 kr`. */
const UNIT_BEFORE_RE = new RegExp(`(?:[\\d)\\]}%$/÷∕⁄\\x02\\x03]|(?<!\\p{L})\\p{L})(?:\\s*${UNIT})+\\s*[:,;.]?\\s*$`, "u");
/** A plus or minus, and what it can stand after. */
const SIGN_BEFORE_RE = /(?:[-−+±]\s*)+$/;
const TERM_RE = /[\p{L}\d%)\]}$\x02\x03]$/u;
/** After it, past a unit: nothing, a sign, a closing bracket, a quotation mark, a word, the end of a sentence. */
const UNIT_AFTER_RE = new RegExp(`^(?:\\s*(?:[%€£]|${UNIT}))+(?!\\p{L})`, "u");
const AFTER_RE = new RegExp(`^(?:[${QUOTES}]|\\s*(?:$|[-−+±=≈≠<>≤≥→×·⋅/÷∕⁄:)\\]}\\x04]|\\p{L}{2}|[.,;!?]+(?:[\\s)\\]}${QUOTES}]|$)))`, "u");
/** A division that goes on after a line break. A colon with no space before it there is a label: `Step 1:`. */
const GOES_ON_RE = /(?:[/÷∕⁄]|\s:)[-−+±\s]*$/;

/** Text that at the start of a line is a quote, a list or a heading. */
const BLOCK_RE = /^(?:>|(?:[*+]|\d{1,9}[.)]|#{1,6})\s)/;
/** The part of a line before its own text: quote and list markers. */
const LINE_START_RE = /^(?:\s|>|(?:[-*+]|\d{1,9}[.)])\s)*/;

/** A fence's first line, as the reader reads one. */
const FENCE_RE = /^ {0,3}`{3,}[^`]*$/;
const QUOTED_RE = /^\s*(?:(?:[-*+]|\d{1,9}\.)\s+)?>/;
/** A row of a table without outer bars, and `***`, `___` or `- - -`: never part of a sum. */
const NO_SUM_RE = /\||^[\s>]*(?:[-*_]\s*){3,}$/;
/** What stands between two `$$` on lines of their own. */
const OWN_LINES_RE = /(?<=^[^\S\n]*\$\$[^\S\n]*\n)[^$]*\n[^\S\n]*(?=\$\$[^\S\n]*$)/gm;

/** One formula as markdown with its marks, or null when it holds a sign not known here. */
function readFormula(source: string, bold: string): string | null {
  const s = source.replace(/\s+/g, " ");
  let pos = 0;

  const group = (depth: number, mark: string, inText: boolean): string | null => {
    if (s[pos] !== "{" || depth > MAX_DEPTH) return null;
    pos++;
    const inner = sequence(depth, mark, inText);
    if (inner === null || s[pos] !== "}") return null;
    pos++;
    return inner;
  };

  const sequence = (depth: number, mark: string, inText: boolean): string | null => {
    let out = "";
    while (pos < s.length && s[pos] !== "}") {
      if (s.startsWith("{,}", pos)) {
        pos += 3;
        out += ",";
        continue;
      }
      // `~` is a space here, and `|` in an answer can be the edge of a table cell.
      if (/[{~|]/.test(s[pos]!)) return null;
      if (s[pos] !== "\\") {
        LETTERS_RE.lastIndex = pos;
        const run = LETTERS_RE.exec(s)?.[0] ?? s[pos]!;
        pos += run.length;
        if (run === "*") out += STAR;
        else out += inText || run === "kr" || !/\p{L}/u.test(run) ? run : FACTOR + run + FACTOR;
        continue;
      }
      const name = /^(?:[A-Za-z]+|.)/.exec(s.slice(pos + 1, pos + 20))?.[0] ?? "";
      pos += 1 + name.length;
      if (Object.hasOwn(SYMBOLS, name)) {
        out += SYMBOLS[name]!;
      } else if (name === "text" || name === "mathrm") {
        const inner = group(depth + 1, mark, true);
        if (inner === null) return null;
        out += inner;
      } else if (name === "textbf" || name === "mathbf") {
        const inner = group(depth + 1, "", name === "textbf");
        if (inner === null) return null;
        out += inner.trim() ? mark + inner + mark : inner;
      } else if (name === "frac") {
        const top = group(depth + 1, mark, false)?.trim();
        const under = top === undefined ? undefined : group(depth + 1, mark, false)?.trim();
        if (top === undefined || under === undefined) return null;
        // Without its line a fraction of sums needs parentheses to mean the same.
        const part = (p: string, bare: boolean) => (bare ? p : `(${p})`);
        out += `${OPEN}${part(top, !/[^\x01][-−+±]/.test(top))} / ${part(under, ONE_PART_RE.test(under))}${CLOSE}`;
      } else return null;
    }
    return out;
  };

  const out = sequence(0, bold, false);
  return pos < s.length ? null : out;
}

/** Whether a fraction right after `text` means the same without parentheses. */
function harmlessBefore(text: string): boolean {
  if (!SIGN_BEFORE_RE.test(text)) return BEFORE_RE.test(text) && !UNIT_BEFORE_RE.test(text);
  const term = text.replace(SIGN_BEFORE_RE, "").trimEnd();
  return TERM_RE.test(term) || harmlessBefore(term);
}

/** A formula with its marks replaced, between the text on its two sides. Null when a digit stands before a
 *  fraction: «2 ½» is two and a half, and `1 / 2` after a 2 does not say so. */
function withParentheses(formula: string, left: string, right: string): string | null {
  const line = left + formula + right;
  const beside = (from: number, to: number) => line.slice(Math.max(0, from), to).replaceAll("*", "");
  const kept = new Set<number>();
  const open: number[] = [];
  for (const { 0: mark, index } of formula.matchAll(/[\x01\x02]/g)) {
    if (mark === OPEN) {
      open.push(index);
      continue;
    }
    const at = open.pop()!;
    const before = beside(left.length + at - REACH, left.length + at);
    if (/\d\s*\$?\s*$/.test(before)) return null;
    const after = beside(left.length + index + 1, left.length + index + 1 + REACH);
    if (!harmlessBefore(before) || !AFTER_RE.test(after.replace(UNIT_AFTER_RE, ""))) kept.add(at).add(index);
  }
  return formula
    .replace(MARKS_RE, (mark, i: number) => (mark === STAR ? "*" : !kept.has(i) ? "" : mark === OPEN ? "(" : ")"))
    .replace(/(^|\s)-(?=\s)/g, "$1−")
    .trim();
}

/** A formula as plain text after `before` and in front of what stands in `prose` at `end`, or null when it
 *  would say something else there. In a `row` of a table only its own cell stands beside it. */
function besideText(formula: string, before: string, prose: string, end: number, row: boolean): string | null {
  const endRe = row ? CELL_END_RE : LINE_END_RE;
  const lines = before.split("\n");
  const line = lines.pop()!.replace(LINE_START_RE, "");
  const lefts = line.split(endRe);
  let left = lefts.pop()!;
  const above = lefts.pop() ?? lines.pop() ?? "";
  if (!/[^\s*_~]/.test(left) && GOES_ON_RE.test(above)) left = above + left;
  GAP_RE.lastIndex = end;
  const gap = GAP_RE.exec(prose)![0].replace(/\s+/g, " ");
  let right = (gap + prose.slice(GAP_RE.lastIndex, GAP_RE.lastIndex + REACH)).split(endRe)[0]!;

  // A `*` is a times sign with a space on both sides, or when it is the only one on the line.
  const both = `${left}\x05${right}`.replace(/\*\*|~~/g, "");
  const times = both.split("*").length === 2 ? /\*/g : /(?<=\s)\*(?=\s)/g;
  [left, right] = both.replace(times, STAR).replaceAll("*", "").split("\x05") as [string, string];
  // A `_` with no other on the other side makes an index.
  if (/_$/.test(left) ? !right.includes("_") : right.startsWith("_") && !left.includes("_")) return null;
  if (/[\p{L}\d^]_*$/u.test(left) || /^_*[\p{L}\d^]/u.test(right)) return null;

  const plain = withParentheses(formula, left.replace(/_+$/, ""), right.replace(/^_+/, ""));
  if (plain === null || (line === "" && BLOCK_RE.test(plain))) return null;
  // `1.` before `5` or `.5` after `4` would be one number.
  return (/\d[.,]$/.test(left) && /^\d/.test(plain)) || (/\d$/.test(plain) && /^[.,]\d/.test(right)) ? null : plain;
}

/**
 * `text` with its code blanked at the same length: a fence as empty lines, which end a paragraph.
 * In a finished answer, code is what the renderer shows as code: an opening line or a backtick
 * that nothing closes is prose. While the answer is being written it can still be closed, so there
 * it counts as code: a fence to the end of the text, a backtick to the end of its line or cell.
 */
function withoutCode(text: string, writing: boolean): string {
  const fenced = readerFencedLines(text);
  const lines = text.split("\n");
  let openFence = false;
  let table = false;
  return lines
    .map((line, i) => {
      // As the parser does: each row of lines with bars can be the first of a table.
      table = isTableRow(line) && (table || (isSeparatorRow(lines[i + 1] ?? "") && isTableRow(lines[i + 2] ?? "")));
      openFence ||= writing && !fenced[i] && FENCE_RE.test(line);
      if (openFence || fenced[i]) return " ".repeat(line.length);
      // The renderer pairs backticks cell by cell in a table. A row being written can be one, or a line.
      const cells = table || (writing && /^\s*\|/.test(line));
      const out = cells ? line.split("|").map((cell) => withoutSpans(cell, writing)).join("|") : withoutSpans(line, writing);
      return cells && !table ? blank(out, lineCodeSpanRanges(line)) : out;
    })
    .join("\n");
}

function blank(line: string, ranges: readonly { start: number; end: number }[]): string {
  let out = "";
  for (const r of ranges) out += line.slice(out.length, r.start) + "\0".repeat(r.end - r.start);
  return out + line.slice(out.length);
}

/** A line or a table cell with its inline code blanked. */
function withoutSpans(line: string, writing: boolean): string {
  const out = blank(line, lineCodeSpanRanges(line));
  // The closed code is gone, so a backtick still here with no backslash before it is open.
  const tick = writing ? [...out.matchAll(/\\[\s\S]|`/g)].find((m) => m[0] === "`") : undefined;
  return tick ? out.slice(0, tick.index) + "\0".repeat(line.length - tick.index) : out;
}

/** Whether the chat's parser has the text between two places in one paragraph, list item or quote. The places
 *  are asked for in order. Between `$$` on lines of their own, a line starts with a minus and not with a bullet. */
function sameBlock(text: string, prose: string): (from: number, to: number) => boolean {
  const owner: object[] = [];
  const own = (lines: readonly number[] | undefined) => {
    const block = {};
    for (const line of lines ?? []) owner[line] = block;
  };
  const walk = (blocks: readonly (Block | ListChild)[]) => {
    for (const b of blocks) {
      if (b.type === "text" || b.type === "paragraph") own(paragraphLines(b));
      else if (b.type === "component") walk(b.children);
      else if (b.type === "ul" || b.type === "ol") {
        listItemLines(b)?.forEach(own);
        b.nested?.forEach((children) => walk(children ?? []));
      }
    }
  };
  walk(parseBlocks(text.replace(OWN_LINES_RE, (lines) => lines.replace(/^([^\S\n]*)-(?=\s)/gm, "$1x"))));
  // Where a line starts that does not go on from the line above it.
  const starts: number[] = [];
  let at = 0;
  prose.split("\n").forEach((line, i, lines) => {
    const above = lines[i - 1] ?? "";
    // A quote has no line numbers in the parser, so its lines have no owner.
    const goesOn = owner[i] === owner[i - 1] && QUOTED_RE.test(line) === QUOTED_RE.test(above) && (owner[i] || QUOTED_RE.test(line));
    if (!goesOn || /^[\s>]*$/.test(line) || NO_SUM_RE.test(line)) starts.push(at);
    at += line.length + 1;
  });
  let next = 0;
  return (from, to) => {
    while (starts[next]! <= from) next++;
    return !(starts[next]! <= to);
  };
}

/** `text` with each formula as plain text. A formula with a sign not known here, or right
 *  beside a letter or a digit, a price and anything in code stay as they are written. `writing` is for an answer that is not finished: see {@link withoutCode}. */
export function plainSums(text: string, { writing = false } = {}): string {
  if (!text.includes("$") || !SIGN_RE.test(text) || text.search(MARKS_RE) >= 0) return text;
  const prose = withoutCode(text, writing);
  // A dollar sign with a backslash before it opens and closes nothing.
  const marks = [...prose.matchAll(/\\[\s\S]|(\$+)/g)].filter((m) => m[1]);
  let out = "";
  let from = 0;
  let inBold = false;
  // What stands before a formula, and how far `prose` is read into it.
  let before = "";
  let read = 0;
  let lineStart = 0;
  let row = false;
  let inOneBlock: ReturnType<typeof sameBlock> | undefined;
  for (let i = 0; i + 1 < marks.length; i++) {
    const size = marks[i]![0].length;
    const start = marks[i]!.index;
    const close = marks[i + 1]!.index;
    if (size > 2 || marks[i + 1]![0].length !== size) continue;
    const inner = prose.slice(start + size, close);
    if (inner.includes("\n") && !(inOneBlock ??= sameBlock(text, prose))(start, close)) continue;
    // Pandoc's rule for one dollar sign, which can also be a price: `$5 \times 3 = $15`.
    if (size === 1 && (/^\s|\s$/.test(inner) || /\d/.test(prose[close + 1] ?? ""))) continue;
    // A pair is used up also when it stays, so its second sign opens no other.
    i++;
    if (!SIGN_RE.test(inner) || inner.includes("\0") || (size === 1 && inner.includes("\n"))) continue;
    const passed = prose.slice(read, start);
    for (const m of passed.matchAll(/\n|\*\*/g)) {
      inBold = m[0] === "**" && !inBold;
      if (m[0] === "\n") lineStart = read + m.index + 1;
    }
    if (lineStart >= read) {
      ROW_RE.lastIndex = lineStart;
      row = ROW_RE.test(prose);
    }
    before = (before + passed.replace(/[^\S\n]+/g, " ")).slice(-REACH);
    read = start;
    const formula = readFormula(inner.replace(/\n\s*>/g, "\n"), inBold ? "" : "**");
    if (formula === null) continue;
    const plain = besideText(formula, before, prose, (read = close + size), row);
    before += formula;
    if (plain === null) continue;
    out += text.slice(from, start) + plain;
    from = read;
  }
  return out + text.slice(from);
}
