/**
 * Formula code in an answer as plain text: some models write a sum as
 * `$$3 \times 4 = \mathbf{12}$$`, and no surface here draws formulas.
 */
import { lineCodeSpanRanges } from "../format/code-spans.ts";
import { readerFencedLines } from "../format/markdown-ast.ts";

const SYMBOLS: Record<string, string> = {
  times: "×", cdot: "·", approx: "≈", le: "≤", ge: "≥", ne: "≠", pm: "±", rightarrow: "→",
  "%": "%", ",": "\u202f", ";": "\u202f", ":": "\u202f", " ": " ", "!": "",
};

/** What makes the text between two dollar signs a formula, and not two prices. */
const SIGN_RE = /\\[A-Za-z%,;:! ]|\{,\}/;

const MAX_DEPTH = 8;

/** One formula as markdown, or null when it holds a sign not known here. */
function readFormula(source: string, bold: string): string | null {
  const s = source.replace(/\s*\n\s*/g, " ");
  let pos = 0;

  const group = (depth: number, mark: string): string | null => {
    if (s[pos] !== "{" || depth > MAX_DEPTH) return null;
    pos++;
    const inner = sequence(depth, mark);
    if (inner === null || s[pos] !== "}") return null;
    pos++;
    return inner;
  };

  const sequence = (depth: number, mark: string): string | null => {
    let out = "";
    while (pos < s.length && s[pos] !== "}") {
      if (s.startsWith("{,}", pos)) {
        out += ",";
        pos += 3;
        continue;
      }
      if (s[pos] === "{") return null;
      if (s[pos] !== "\\") {
        out += s[pos++];
        continue;
      }
      const name = /^(?:[A-Za-z]+|.)/.exec(s.slice(pos + 1, pos + 20))?.[0] ?? "";
      pos += 1 + name.length;
      if (Object.hasOwn(SYMBOLS, name)) out += SYMBOLS[name];
      else if (name === "text" || name === "mathrm") {
        const inner = group(depth + 1, mark);
        if (inner === null) return null;
        out += inner;
      } else if (name === "textbf" || name === "mathbf") {
        const inner = group(depth + 1, "");
        if (inner === null) return null;
        out += inner.trim() ? mark + inner + mark : inner;
      } else if (name === "frac") {
        const top = group(depth + 1, mark);
        const under = top === null ? null : group(depth + 1, mark);
        if (top === null || under === null) return null;
        // Without its line a fraction of sums needs parentheses to mean the same.
        const part = (p: string, operators: RegExp) => (operators.test(p.trim()) ? `(${p.trim()})` : p.trim());
        out += `${part(top, /.[-+±]/)} / ${part(under, /.[-+±×·/]/)}`;
      } else return null;
    }
    return out;
  };

  const out = sequence(0, bold);
  return out === null || pos < s.length ? null : out.replace(/(^|\s)-(?=\s)/g, "$1−").trim();
}

/** `text` with its code blanked at the same length. */
function withoutCode(text: string): string {
  const fenced = readerFencedLines(text);
  return text
    .split("\n")
    .map((line, i) => {
      if (fenced[i]) return "\0".repeat(line.length);
      let out = "";
      let from = 0;
      for (const r of lineCodeSpanRanges(line)) {
        out += line.slice(from, r.start) + "\0".repeat(r.end - r.start);
        from = r.end;
      }
      return out + line.slice(from);
    })
    .join("\n");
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
  for (let i = 0; i + 1 < marks.length; i++) {
    const size = marks[i]![0].length;
    const start = marks[i]!.index;
    const close = marks[i + 1]!.index;
    if (size > 2 || marks[i + 1]![0].length !== size) continue;
    const inner = prose.slice(start + size, close);
    if (!SIGN_RE.test(inner) || inner.includes("\0") || /\n\s*(?:\n|>)/.test(inner)) continue;
    // One dollar sign can be a price: `$5 \times 3 = $15` is no formula.
    if (size === 1 && (inner.includes("\n") || /^\s/.test(inner) !== /\s$/.test(inner) || /\d/.test(prose[close + 1] ?? ""))) continue;
    i++;
    for (const m of prose.slice(boldFrom, start).matchAll(/\n|\*\*/g)) inBold = m[0] === "**" && !inBold;
    boldFrom = start;
    const plain = readFormula(inner, inBold ? "" : "**");
    if (plain === null) continue;
    out += text.slice(from, start) + plain;
    from = close + size;
  }
  return out + text.slice(from);
}
