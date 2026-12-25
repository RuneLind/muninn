/**
 * Formula code in an answer as plain text: some models write a sum as
 * `$$3 \times 4 = \mathbf{12}$$`, and no surface here draws formulas.
 */
import { lineCodeSpanRanges } from "../format/code-spans.ts";
import { readerFencedLines } from "../format/markdown-ast.ts";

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

/** Text that at the start of a line is a quote, a list or a heading. */
const BLOCK_RE = /^(?:>|(?:[*+]|\d{1,9}[.)]|#{1,6})\s)/;
/** The part of a line before its own text: quote and list markers. */
const LINE_START_RE = /(?:[^\S\n]|>|(?:[-*+]|\d{1,9}[.)])[^\S\n])*/y;

/** A fence's first line, as the reader reads one. */
const FENCE_RE = /^ {0,3}`{3,}[^`]*$/;
/** A line that starts a new paragraph: an empty one, a list item, a heading, a table row. */
const NEW_PARAGRAPH_RE = /^[\s>]*(?:$|(?:[-*+]|\d{1,9}[.)]|#{1,6})\s|\|)/;

/** One formula as markdown, or null when it holds a sign not known here. */
function readFormula(source: string, bold: string): string | null {
  // Whole runs: `\s*\n` would start again at each space of a long one.
  const s = source.replace(/\s+/g, (run) => (run.includes("\n") ? " " : run));
  let pos = 0;
  // What stands beside a fraction, across braces: the last two characters, if
  // a space the reader sees came after them, and if a fraction did.
  let before = "";
  let gap = false;
  let afterFraction = false;

  /** Notes that `c` is written next. False when it cannot stand after a fraction. */
  const follows = (c: string): boolean => {
    if (afterFraction) {
      const decimal = (c === "." || c === ",") && /\d/.test(s[pos] ?? "");
      if (decimal || !(AFTER_FRACTION_RE.test(c) || (gap && /[\p{L}%€£]/u.test(c)))) return false;
    }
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
        else if (!follows(c)) return null;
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
        const fits = divides || BEFORE_FRACTION_RE.test(before) || (gap && /\p{L}$/u.test(before));
        if (afterFraction || !fits) return null;
        before = "";
        const top = group(depth + 1, mark, false);
        before = "";
        gap = afterFraction = false;
        const under = top === null ? null : group(depth + 1, mark, false);
        if (top === null || under === null) return null;
        gap = false;
        afterFraction = true;
        // Without its line a fraction of sums needs parentheses to mean the same.
        const part = (p: string, operators: RegExp) => (operators.test(p.trim()) ? `(${p.trim()})` : p.trim());
        const fraction = `${part(top, /.[-−+±]/)} / ${part(under, /.[-−+±*×·/÷:]/)}`;
        out += divides ? `(${fraction})` : fraction;
      } else return null;
    }
    return out;
  };

  const out = sequence(0, bold, false);
  return out === null || pos < s.length ? null : out.replace(/(^|\s)-(?=\s)/g, "$1−").trim();
}

/** `text` with its code blanked at the same length: a fence as empty lines, which end a paragraph.
 *  Code not closed yet, as in an answer still being written, is code too: a fence
 *  to the end of the text, a backtick to the end of its paragraph. */
function withoutCode(text: string): string {
  const fenced = readerFencedLines(text);
  let openFence = false;
  let openTick = false;
  return text
    .split("\n")
    .map((line, i) => {
      openFence ||= !fenced[i] && FENCE_RE.test(line);
      if (openFence || fenced[i]) {
        openTick = false;
        return " ".repeat(line.length);
      }
      if (NEW_PARAGRAPH_RE.test(line)) openTick = false;
      if (openTick) return "\0".repeat(line.length);
      let out = "";
      let from = 0;
      for (const r of lineCodeSpanRanges(line)) {
        out += line.slice(from, r.start) + "\0".repeat(r.end - r.start);
        from = r.end;
      }
      out += line.slice(from);
      // Its closed code is gone, so a backtick still here with no backslash before it is open.
      const tick = [...out.matchAll(/\\[\s\S]|`/g)].find((m) => m[0] === "`");
      if (!tick) return out;
      openTick = true;
      return out.slice(0, tick.index) + "\0".repeat(line.length - tick.index);
    })
    .join("\n");
}

/** Whether the text from `start` to `close` goes on into another paragraph, quote or table row. */
function leavesBlock(prose: string, start: number, close: number): boolean {
  const inner = prose.slice(start, close);
  if (!inner.includes("\n")) return false;
  if (/\n\s*(?:\n|>)/.test(inner)) return true;
  const end = prose.indexOf("\n", close);
  return prose.slice(prose.lastIndexOf("\n", start) + 1, end < 0 ? prose.length : end).includes("|");
}

/** `text` with each formula as plain text. A formula with a sign not known
 *  here, a price and anything in code stay as they are written. */
export function plainSums(text: string): string {
  if (!text.includes("$") || !SIGN_RE.test(text)) return text;
  const prose = withoutCode(text);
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
    if (plain === null) continue;
    if (BLOCK_RE.test(plain)) {
      if (markersOf !== lineStart) {
        LINE_START_RE.lastIndex = markersOf = lineStart;
        LINE_START_RE.test(prose);
        markersEnd = LINE_START_RE.lastIndex;
      }
      if (markersEnd === start) continue;
    }
    out += text.slice(from, start) + plain;
    from = close + size;
  }
  return out + text.slice(from);
}
