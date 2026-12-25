/**
 * Formula code in an answer as plain text: some models write a sum as
 * `$$3 \times 4 = \mathbf{12}$$`, and no surface here draws formulas.
 */
import { lineCodeSpanRanges } from "../format/code-spans.ts";
import { isSeparatorRow, isTableRow, readerFencedLines } from "../format/markdown-ast.ts";

const SYMBOLS: Record<string, string> = {
  times: "×", cdot: "·", div: "÷", approx: "≈", le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", pm: "±",
  rightarrow: "→", to: "→",
  "%": "%", ",": "\u202f", ";": "\u202f", ":": "\u202f", " ": " ", "!": "",
};

/** What makes the text between two dollar signs a formula, and not two prices. */
const SIGN_RE = /\\[A-Za-z%,;:! ]|\{,\}/;

const MAX_DEPTH = 8;

/** What can stand before a fraction, with a sign (`-`) between or not. */
const DIVIDES_RE = /[/÷:][-−+±]?$/;
const BEFORE_FRACTION_RE = /(?:^|[([=<>*×·≈≤≥≠→]|(?:^|[^\^_])[-−+±])$/;
/** What can stand right after one. */
const AFTER_FRACTION_RE = /[-−+±*×·/÷:=<>≈≤≥≠→)\].,;]/;

/** What needs no parentheses under a fraction's line: one number or one word, bold or not. */
const ONE_PART_RE = /^(\*\*)?(?:\d+(?:[.,]\d+|\u202f\d{3})*\s?%?|\p{L}+)\1$/u;

/** What can stand right outside a formula, past bold and italic signs. */
const LEFT_RE = /[\s([{"'“”„‘’«»]/;
const RIGHT_RE = /[*_]*(?:$|[\s)\]}"'“”„‘’«»]|[.,;!?]+[*_)\]}"'“”„‘’«»]*(?:\s|$))/y;
/** Signs that would take only the nearest part of a formula beside them. */
const BINDS_RE = /[/÷×·^]/;

/** Text that at the start of a line is a quote, a list or a heading. */
const BLOCK_RE = /^(?:>|(?:[*+]|\d{1,9}[.)]|#{1,6})\s)/;
/** The part of a line before its own text: quote and list markers. */
const LINE_START_RE = /(?:[^\S\n]|>|(?:[-*+]|\d{1,9}[.)])[^\S\n])*/y;

/** A fence's first line, as the reader reads one. */
const FENCE_RE = /^ {0,3}`{3,}[^`]*$/;
/** A line that starts a new paragraph: an empty one, a list item, a heading, a table row, a line across. */
const NEW_PARAGRAPH_RE = /^[\s>]*(?:$|-{3,}\s*$|(?:[-*+]|\d{1,9}[.)]|#{1,6})\s|\|)/;

/** A formula as markdown, and whether a fraction is the first and the last thing in it. */
type Plain = { text: string; begins: boolean; ends: boolean };

/** One formula as markdown, or null when it holds a sign not known here. */
function readFormula(source: string, bold: string): Plain | null {
  // Whole runs: `\s*\n` would start again at each space of a long one.
  const s = source.replace(/\s+/g, (run) => (run.includes("\n") ? " " : run));
  let pos = 0;
  // What stands beside a fraction, across braces: the last two characters, if
  // a space the reader sees came after them, and if a fraction did.
  let before = "";
  let gap = false;
  let afterFraction = false;
  let afterText = false;
  let empty = true;
  let begins = false;

  /** Notes that `c` is written next. False when it cannot stand after a fraction. */
  const follows = (c: string, inText = false): boolean => {
    if (afterFraction) {
      const decimal = (c === "." || c === ",") && /\d/.test(s[pos] ?? "");
      // Any other letter is a factor, which would seem to stand under the line.
      const unit = /[%€£]/.test(c) || (inText ? /\p{L}/u.test(c) : c === "k" && /^r(?!\p{L})/u.test(s.slice(pos, pos + 2)));
      if (decimal || !(AFTER_FRACTION_RE.test(c) || (gap && unit))) return false;
    }
    afterText = inText;
    empty = false;
    before = (before + c).slice(-2);
    gap = afterFraction = false;
    return true;
  };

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
        if (!follows(",")) return null;
        out += ",";
        continue;
      }
      // `~` is a space here, and `|` in an answer can be the edge of a table cell.
      if (/[{~|]/.test(s[pos]!)) return null;
      if (s[pos] !== "\\") {
        const c = s[pos++]!;
        // Outside \text a space in the source is not shown.
        if (/\s/.test(c)) gap ||= inText;
        else if (!follows(c, inText)) return null;
        out += c;
        continue;
      }
      const name = /^(?:[A-Za-z]+|.)/.exec(s.slice(pos + 1, pos + 20))?.[0] ?? "";
      pos += 1 + name.length;
      if (Object.hasOwn(SYMBOLS, name)) {
        const c = SYMBOLS[name]!;
        if (/\s/.test(c)) gap = true;
        else if (c && !follows(c)) return null;
        out += c;
      } else if (name === "text" || name === "mathrm") {
        const inner = group(depth + 1, mark, name === "text");
        if (inner === null) return null;
        out += inner;
      } else if (name === "textbf" || name === "mathbf") {
        const inner = group(depth + 1, "", name === "textbf");
        if (inner === null) return null;
        out += inner.trim() ? mark + inner + mark : inner;
      } else if (name === "frac") {
        const divides = DIVIDES_RE.test(before);
        const fits = divides || BEFORE_FRACTION_RE.test(before) || (gap && afterText && /\p{L}$/u.test(before));
        if (afterFraction || !fits) return null;
        begins ||= empty;
        empty = false;
        before = "";
        const top = group(depth + 1, mark, false);
        before = "";
        gap = afterFraction = false;
        const under = top === null ? null : group(depth + 1, mark, false);
        if (top === null || under === null) return null;
        gap = false;
        afterFraction = true;
        // Without its line a fraction of sums needs parentheses to mean the same.
        const part = (p: string, bare: boolean) => (bare ? p : `(${p})`);
        const fraction = `${part(top.trim(), !/.[-−+±]/.test(top.trim()))} / ${part(under.trim(), ONE_PART_RE.test(under.trim()))}`;
        out += divides ? `(${fraction})` : fraction;
      } else return null;
    }
    return out;
  };

  const out = sequence(0, bold, false);
  if (out === null || pos < s.length) return null;
  return { text: out.replace(/(^|\s)-(?=\s)/g, "$1−").trim(), begins, ends: afterFraction };
}

/** The first place from `at`, going `step` at a time, with a character that is not in `skip`. */
function past(prose: string, at: number, step: 1 | -1, skip: RegExp): number {
  while (at >= 0 && at < prose.length && skip.test(prose[at]!)) at += step;
  return at;
}

/** Whether the formula from `start` to `end` means the same without its dollar signs, beside what stands around it. */
function standsAlone(prose: string, start: number, end: number, plain: Plain): boolean {
  RIGHT_RE.lastIndex = end;
  if (!LEFT_RE.test(prose[past(prose, start - 1, -1, /[*_]/)] ?? "\n") || !RIGHT_RE.test(prose)) return false;
  const left = past(prose, start - 1, -1, /[\s*]/);
  const right = past(prose, end, 1, /[\s*]/);
  // A digit or a colon on another line is not beside the fraction.
  const touches = (at: number, between: string) => /[\d:_$]/.test(prose[at] ?? "") && !between.includes("\n");
  if (plain.begins && touches(left, prose.slice(left + 1, start))) return false;
  if (plain.ends && touches(right, prose.slice(end, right))) return false;
  const signed = /[-−+±]/.test(prose[left] ?? "") ? past(prose, left - 1, -1, /[\s*]/) : left;
  return !BINDS_RE.test(prose[signed] ?? "") && !BINDS_RE.test(prose[right] ?? "");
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
  // Whether the rows this line stands among are a table; undefined outside rows.
  let table: boolean | undefined;
  return lines
    .map((line, i) => {
      if (!isTableRow(line)) table = undefined;
      else table ??= isSeparatorRow(lines[i + 1] ?? "") && isTableRow(lines[i + 2] ?? "");
      openFence ||= writing && !fenced[i] && FENCE_RE.test(line);
      if (openFence || fenced[i]) return " ".repeat(line.length);
      // The renderer pairs backticks cell by cell in a table; a row being written has no last `|` yet.
      const cells = (writing ? /^\s*\|/.test(line) : table) ? line.split("|") : [line];
      return cells.map((cell) => withoutSpans(cell, writing)).join("|");
    })
    .join("\n");
}

/** A line or a table cell with its inline code blanked. */
function withoutSpans(line: string, writing: boolean): string {
  let out = "";
  let from = 0;
  for (const r of lineCodeSpanRanges(line)) {
    out += line.slice(from, r.start) + "\0".repeat(r.end - r.start);
    from = r.end;
  }
  out += line.slice(from);
  // The closed code is gone, so a backtick still here with no backslash before it is open.
  const tick = writing ? [...out.matchAll(/\\[\s\S]|`/g)].find((m) => m[0] === "`") : undefined;
  return tick ? out.slice(0, tick.index) + "\0".repeat(line.length - tick.index) : out;
}

/** Whether the text from `start` to `close` goes on into another paragraph, list item, heading, quote or table row. */
function leavesBlock(prose: string, start: number, close: number): boolean {
  if (!prose.slice(start, close).includes("\n")) return false;
  const end = prose.indexOf("\n", close);
  const lines = prose.slice(prose.lastIndexOf("\n", start) + 1, end < 0 ? prose.length : end).split("\n");
  // Between dollar signs on lines of their own, a line starts with a minus and not with a bullet.
  const ownLines = lines[0]!.trim() === "$$" && lines.at(-1)!.trim() === "$$";
  return lines.some((line, i) => {
    if (line.includes("|")) return true;
    const rest = ownLines ? line.replace(/^\s*[-+]\s/, "") : line;
    return i > 0 && (/^\s*>/.test(rest) || NEW_PARAGRAPH_RE.test(rest));
  });
}

/** `text` with each formula as plain text. A formula with a sign not known
 *  here or with a sum going on outside it, a price and anything in code stay as
 *  they are written. `writing` is for an answer that is not finished: see {@link withoutCode}. */
export function plainSums(text: string, { writing = false } = {}): string {
  if (!text.includes("$") || !SIGN_RE.test(text)) return text;
  const prose = withoutCode(text, writing);
  // A dollar sign with a backslash before it opens and closes nothing.
  const marks = [...prose.matchAll(/\\[\s\S]|(\$+)/g)].filter((m) => m[1]);
  let out = "";
  let from = 0;
  let inBold = false;
  let boldFrom = 0;
  let lineStart = 0;
  // Where the markers of the line at `markersOf` end: read once, not for each formula on it.
  let markersOf = -1;
  let markersEnd = 0;
  for (let i = 0; i + 1 < marks.length; i++) {
    const size = marks[i]![0].length;
    const start = marks[i]!.index;
    const close = marks[i + 1]!.index;
    if (size > 2 || marks[i + 1]![0].length !== size) continue;
    const inner = prose.slice(start + size, close);
    if (leavesBlock(prose, start, close)) continue;
    // Pandoc's rule for one dollar sign, which can also be a price: `$5 \times 3 = $15`.
    if (size === 1 && (/^\s|\s$/.test(inner) || /\d/.test(prose[close + 1] ?? ""))) continue;
    // A pair is used up also when it stays, so its second sign opens no other.
    i++;
    if (!SIGN_RE.test(inner) || inner.includes("\0") || (size === 1 && inner.includes("\n"))) continue;
    for (const m of prose.slice(boldFrom, start).matchAll(/\n|\*\*/g)) {
      inBold = m[0] === "**" && !inBold;
      if (m[0] === "\n") lineStart = boldFrom + m.index + 1;
    }
    boldFrom = start;
    const plain = readFormula(inner, inBold ? "" : "**");
    if (plain === null || !standsAlone(prose, start, close + size, plain)) continue;
    if (BLOCK_RE.test(plain.text)) {
      if (markersOf !== lineStart) {
        LINE_START_RE.lastIndex = markersOf = lineStart;
        LINE_START_RE.test(prose);
        markersEnd = LINE_START_RE.lastIndex;
      }
      if (markersEnd === start) continue;
    }
    out += text.slice(from, start) + plain.text;
    from = close + size;
  }
  return out + text.slice(from);
}
