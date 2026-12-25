/**
 * A wiki page cut into numbered pieces, and which of them the bot had fetched.
 * The whole page is cut first, so a piece keeps its own heading and column
 * names, also when no tool returned those.
 */
import { plainText } from "../format/claims.ts";
import { COMPONENT_NAMES } from "../format/component-spec.ts";
import { isSeparatorRow } from "../format/markdown-ast.ts";
import type { ToolCall } from "../types.ts";

export interface TableCells {
  columns: string[];
  cells: string[];
}

export interface Piece {
  /** The words as the page has them, markdown and all. */
  text: string;
  /** The nearest heading above, as the page has it, or "". */
  heading: string;
  /** Set on a table row. */
  row?: TableCells;
  /** Index into the page's `runs`. */
  run: number;
  /** Lines of the page body, from 0; -1 where there is none. */
  line: number;
  headingLine: number;
  columnsLine: number;
}

/** A stretch of the page as its reader sees it. */
export interface Run {
  text: string;
  line: number;
  /** Set on a heading: 1 to 6. */
  level?: number;
  /** Set on a table line: its cells, as the page has them. */
  cells?: string[];
}

export interface CutPage {
  lines: string[];
  pieces: Piece[];
  runs: Run[];
}

export interface FetchedPiece {
  piece: Piece;
  /** What the prompts may say: "" for a heading that no tool returned. */
  heading: string;
  /** The words, with column names only when a tool returned those. */
  text: string;
}

/** A sentence longer than this stands alone; a shorter one joins the next. */
const SENTENCE_MIN = 40;
/** A line shorter than this is one piece, however many sentences it holds. */
const LINE_WHOLE = 160;
const SENTENCE_END = /(?<=[.!?:]["»)*]*)\s+(?=[A-ZÆØÅ«*[0-9])/;
/** Not the end of a sentence: «nr. 5», «art. 12», «3. mai». */
const ABBREVIATION = /(?:\b(?:nr|art|jf|bl\.a|f\.eks|pkt|kap|ca|evt|osv|mv|dvs|d\.v\.s|fvl|ftrl)|§|\d)\.$/i;
const TAG_LINE = /^<\/?[A-Z][\w-]*(?:\s[^>]*)?\/?>$/;

function sentencesOf(line: string): string[] {
  if (line.length < LINE_WHOLE) return [line];
  const out: string[] = [];
  let open = "";
  for (const part of line.split(SENTENCE_END)) {
    if (open.length > SENTENCE_MIN && !ABBREVIATION.test(open)) {
      out.push(open);
      open = part;
    } else open = open ? `${open} ${part}` : part;
  }
  if (open) out.push(open);
  return out;
}

/** A table line's cells. `\|` is a bar inside a cell, and so is the bar of a wikilink. */
function cellsOf(line: string): string[] {
  const parts = line
    .replace(/\\\|/g, "\u0000")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "[[$2]]")
    .split("|")
    .slice(1);
  if (parts.at(-1)?.trim() === "") parts.pop();
  return parts.map((c) => c.replace(/\u0000/g, "|").trim());
}

/** A row as text: each cell after its column's name. */
export const rowText = ({ columns, cells }: TableCells): string =>
  cells.map((c, i) => `${columns[i] || "–"}: ${c || "–"}`).join(" · ");

/** Which lines are code: a fence, its body and its end, at any indent. A fence
 *  that is never closed opens nothing, as in the reader. */
function codeLines(lines: readonly string[]): boolean[] {
  const code = lines.map(() => false);
  for (let i = 0; i < lines.length; i++) {
    const open = /^\s*(`{3,}|~{3,})([^`]*)$/.exec(lines[i]!);
    if (!open) continue;
    const sign = open[1]![0]!;
    const close = lines.findIndex((l, k) => {
      const t = l.trim();
      return k > i && t.length >= open[1]!.length && t === sign.repeat(t.length);
    });
    if (close < 0) continue;
    code.fill(true, i, close + 1);
    i = close;
  }
  return code;
}

/** The tag of a component whose text stands on the same line. */
const COMPONENT_TAG_RE = new RegExp(`^<(?:${COMPONENT_NAMES.join("|")})(?:\\s[^<>]*)?>|</(?:${COMPONENT_NAMES.join("|")})>$`, "g");

const readerLine = (line: string): string =>
  plainText(line.replace(COMPONENT_TAG_RE, "").replace(/^\s*(?:>\s?)*(?:\[![\w-]+\][+-]?\s*)?/, "").replace(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/, "")).normalize("NFC");

/** A sentence cut out of a line, with the bold or italic run that the cut broke
 *  made whole again, so that no lone sign is left in the reader's text. */
function wholeRuns(sentence: string): string {
  const bare = sentence.replace(/`[^`]*`/g, "x");
  let out = sentence;
  for (const [sign, any] of [["**", "\\*\\*"], ["~~", "~~"], ["*", "(?<!\\*)\\*(?!\\*)"], ["_", "_"]] as const) {
    const count = (re: string) => bare.match(new RegExp(re, "g"))?.length ?? 0;
    const opens = count(`(?<!\\w)${any}(?=\\S)`);
    const closes = count(`(?<=\\S)${any}(?!\\w)`);
    const all = sign.length === 2 ? count(any) : opens + closes;
    if (all % 2 && opens !== closes) out = opens > closes ? out + sign : sign + out;
  }
  return out;
}

/** `body` is the page without its frontmatter. */
export function cutPage(body: string): CutPage {
  const lines = body.split("\n");
  const code = codeLines(lines);
  const pieces: Piece[] = [];
  const runs: Run[] = [];
  let heading = "";
  let headingLine = -1;
  let columns: string[] | null = null;
  let columnsLine = -1;

  lines.forEach((raw, line) => {
    const text = raw.trim();
    const isRow = text.startsWith("|");
    if (!isRow) columns = null;
    if (code[line] || !text || isSeparatorRow(text) || TAG_LINE.test(text)) return;

    const title = /^(#{1,6})\s+(.*)/.exec(text);
    if (title) {
      heading = title[2]!;
      headingLine = line;
      runs.push({ text: plainText(heading).normalize("NFC"), line, level: title[1]!.length });
      return;
    }
    if (isRow) {
      const cells = cellsOf(text);
      runs.push({ text: cells.map((c) => plainText(c)).join(" · ").normalize("NFC"), line, cells });
      if (columns) pieces.push({ text, heading, row: { columns, cells }, run: runs.length - 1, line, headingLine, columnsLine });
      else {
        columns = cells;
        columnsLine = line;
      }
      return;
    }
    const sentences = sentencesOf(text);
    for (const sentence of sentences) {
      runs.push({ text: readerLine(sentences.length > 1 ? wholeRuns(sentence) : sentence), line });
      pieces.push({ text: sentence, heading, run: runs.length - 1, line, headingLine, columnsLine: -1 });
    }
  });
  return { lines, pieces, runs };
}

/** A tool's text. Over 16 KB it comes in an envelope (`src/ai/truncate-output.ts`):
 *  then its head, without the last line, which may be cut. */
export function returnedText(output: string): string {
  if (!output.startsWith('{"_truncated":true')) return output;
  try {
    const { head } = JSON.parse(output) as { head?: unknown };
    return typeof head === "string" ? head.slice(0, Math.max(0, head.lastIndexOf("\n"))) : "";
  } catch {
    return "";
  }
}

/** Whether a call only gave an error: such a call is no source. */
export function onlyGaveError(call: Pick<ToolCall, "output">): boolean {
  if (!call.output?.startsWith("{")) return false;
  try {
    const parsed = JSON.parse(call.output) as Record<string, unknown>;
    return typeof parsed.error === "string" && Object.keys(parsed).length === 1;
  } catch {
    return false;
  }
}

/**
 * The pieces the model may see: those whose whole line stands in a text that a
 * tool returned in the turn. A heading or a row of column names that no tool
 * returned is left out of `heading` and `text`; `piece` still has it, for the
 * card.
 */
export function fetchedPieces(page: CutPage, returned: readonly string[]): FetchedPiece[] {
  const all = returned.join("\n");
  const seen = new Map<number, boolean>();
  const fetched = (line: number): boolean => {
    let hit = seen.get(line);
    if (hit === undefined) {
      const text = page.lines[line]?.trim();
      seen.set(line, (hit = !!text && all.includes(text)));
    }
    return hit;
  };
  return page.pieces
    .filter((p) => fetched(p.line))
    .map((piece) => ({
      piece,
      heading: fetched(piece.headingLine) ? piece.heading : "",
      text: !piece.row ? piece.text : fetched(piece.columnsLine) ? rowText(piece.row) : piece.row.cells.join(" · "),
    }));
}
