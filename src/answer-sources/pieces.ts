/**
 * A wiki page cut into numbered pieces, and which of them the bot had fetched.
 * The whole page is cut first, so a piece keeps its own heading and column
 * names, also when no tool returned those.
 */
import { plainText } from "../format/claims.ts";
import { lineCodeSpanRanges } from "../format/code-spans.ts";
import { replaceMarkdownLinks } from "../format/linear-scan.ts";
import {
  isSeparatorRow,
  isTaskList,
  listItemLines,
  paragraphLines,
  parseBlocks,
  parseChecklistItem,
  quoteLines,
  readerFencedLines,
  type Block,
  type ListBlock,
} from "../format/markdown-ast.ts";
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
/** Read forwards: looked back for, a long run of closing signs is read again from each of them. */
const SENTENCE_END = /([.!?:]["»)*]*)(\s+)(?=[A-ZÆØÅ«*[0-9])/g;
/** Not the end of a sentence, whatever comes next: «nr. A1», «dr. Berg», «**§ 2.** Ledd», «3. mai». */
const ABBREVIATION =
  /(?:(?<![\p{L}\p{M}\p{N}])(?:nr|jf|bl\.a|f\.eks|kap|ca|evt|osv|mv|dvs|d\.v\.s|fvl|ftrl|dr|vs|mr|mrs|prof|st)|§|\d)\.[*_~]*$/iu;
/** Nor before a number: «kl. 20.00», «No. **5**», «jan. 2020». A word this short may
 *  also be a real end («for alle. 3 dager»): then the piece is a sentence longer. */
const SHORT_WORD = /(?<![\p{L}\p{M}\p{N}])\p{L}{1,4}\.[*_~]*$/u;
const NUMBER = /^[«*[_]*\d/;

/** Stands in a line where a sentence ends, while the whole line is made plain. */
const CUT = "\u0002";
/** Stands for each character that no cut may split. */
const HELD = "\u0000";
const held = (text: string) => HELD.repeat(text.length);

/** `line` with `HELD` for its code, links and tags, and for each stretch of bold
 *  or italic text that is no longer than a piece may be. */
function withHeld(line: string): string {
  let out = "";
  let at = 0;
  for (const { start, end } of lineCodeSpanRanges(line)) {
    out += line.slice(at, start) + HELD.repeat(end - start);
    at = end;
  }
  out = (out + line.slice(at)).replace(/!?\[\[[^[\]]*\]\]/g, held).replace(/<\/?[A-Za-z](?:"[^"]*"|[^<>"])*>/g, held);
  out = replaceMarkdownLinks(out, held);
  for (const run of [/(\*\*)(.+?)\*\*/g, /(?<!\w)(\*)([^*]+?)\*(?!\w)/g, /(?<!\w)(_)([^_]+?)_(?!\w)/g, /(~~)(.+?)~~/g]) {
    out = out.replace(run, (whole: string, sign: string, inner: string) => (whole.length <= LINE_WHOLE ? held(whole) : held(sign) + inner + held(sign)));
  }
  return out;
}

/** Where the sentences of a line end, as places in it. `from` and `to` are
 *  where its text stands, between a list sign or a tag before and a tag after. */
function cutsOf(line: string, from: number, to: number): number[] {
  if (line.length < LINE_WHOLE) return [];
  const cuts: number[] = [];
  const holds = withHeld(line);
  let start = 0;
  for (const { 1: end, 2: space, index: at } of line.matchAll(SENTENCE_END)) {
    const index = at + end!.length;
    if (index <= from || index >= to || index - start <= SENTENCE_MIN) continue;
    const before = line.slice(Math.max(start, index - 40), index);
    const next = index + space!.length;
    if (holds[index] === HELD || ABBREVIATION.test(before) || (SHORT_WORD.test(before) && NUMBER.test(line.slice(next, next + 10)))) continue;
    cuts.push(index);
    start = next;
  }
  return cuts;
}

const partsOf = (text: string, cuts: readonly number[]): string[] => [0, ...cuts].map((at, k) => text.slice(at, cuts[k]));

/** A line's sentences, as the page has them and as its reader sees them. The
 *  whole line is made plain at once, so that a cut inside a long bold text
 *  leaves no lone sign behind. */
function sentencesOf(line: string, text: string): { text: string; shown: string }[] {
  const from = line.lastIndexOf(text);
  const cuts = cutsOf(line, from, from + text.length);
  const shown = plainText(partsOf(text, cuts.map((c) => c - from)).join(CUT)).normalize("NFC").split(CUT);
  // A cut that the reader's text does not have is no cut: then the line stands whole.
  if (shown.length !== cuts.length + 1) return [{ text: line, shown: shown.join("") }];
  return partsOf(line, cuts).map((part, k) => ({ text: part.trim(), shown: shown[k]!.trim() }));
}

/** A table line's cells. `\|` is a bar inside a cell, and so is the bar of a wikilink. */
function cellsOf(line: string): string[] {
  const parts = line
    .replace(/\\\|/g, "\u0000")
    .replace(/\[\[[^[\]|]+\|([^[\]]+)\]\]/g, "[[$1]]")
    .split("|")
    .slice(1);
  if (parts.at(-1)?.trim() === "") parts.pop();
  return parts.map((c) => c.replace(/\u0000/g, "|").trim());
}

/** A row as text: each cell after its column's name. */
export const rowText = ({ columns, cells }: TableCells): string =>
  cells.map((c, i) => `${columns[i] || "–"}: ${c || "–"}`).join(" · ");

const HTML_NAMES =
  "a|article|aside|b|blockquote|br|center|code|col|colgroup|dd|del|details|div|dl|dt|em|figcaption|figure|font|footer|h[1-6]|header|hr|i|iframe|img|kbd|li|main|mark|nav|ol|p|picture|pre|s|section|small|source|span|strong|sub|summary|sup|svg|table|tbody|td|tfoot|th|thead|tr|u|ul|video|wbr";
const TAG = `</?(?:[A-Z][\\w-]*|(?:${HTML_NAMES})(?![\\w-]))(?:\\s+[A-Za-z_:][\\w:.-]*(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|\\{(?:[^{}]|\\{[^{}]*\\})*\\}|[^\\s"'{}<>=]+))?)*\\s*/?>`;
/** Lines with nothing but tags. One tag may stand over several of them. */
const TAG_LINES = new RegExp(`^[ \\t]*(?:${TAG}[ \\t]*)+$`, "gm");
const ONLY_TAGS = new RegExp(`^(?:${TAG}\\s*)+$`);

/** Which lines hold only tags. The reader prints those it does not know; they are no text all the same. */
function tagLines(text: string): Set<number> {
  const out = new Set<number>();
  let line = 0;
  let at = 0;
  for (const { 0: whole, index } of text.matchAll(TAG_LINES)) {
    line += text.slice(at, index).split("\n").length - 1;
    const last = line + whole.split("\n").length - 1;
    for (; line < last; line++) out.add(line);
    out.add(line);
    at = index + whole.length;
  }
  return out;
}

/** An item that begins with a month's name keeps its number, as that is most often a day
 *  («3. mai 2020»). Also when it is none («3. June 12, 2026»), but not in «2. May be lent». */
const MONTH =
  /^(?:jan(?:uary?)?|feb(?:ruary?)?|mar(?:s|ch)?|apr(?:il)?|mai|may(?!\s+\p{L})|june?|juni|july?|juli|aug(?:ust)?|sept?(?:ember)?|o[kc]t(?:ober)?|nov(?:ember)?|de[sc](?:ember)?)(?![\p{L}\p{M}\p{N}])/iu;

/** For each line with text: that text as the reader gets it, without the sign of
 *  its list or quote, and without the component that stands around it. */
function textOfLines(blocks: readonly Block[], source: readonly string[]): Map<number, string> {
  const out = new Map<number, string>();
  const add = (texts: readonly string[], lines: readonly number[] | undefined) => texts.forEach((t, k) => lines?.[k] !== undefined && out.set(lines[k], t.trim()));
  const addList = (list: ListBlock, boxes: boolean) =>
    list.items.forEach((item, k) => {
      add((boxes ? parseChecklistItem(item).text : item).split("\n"), listItemLines(list)?.[k]);
      const line = listItemLines(list)?.[k]?.[0];
      if (line !== undefined && MONTH.test(item)) {
        const text = out.get(line)!;
        const raw = source[line]!;
        const day = /\d{1,9}\.\s+$/.exec(raw.slice(0, raw.lastIndexOf(text)));
        out.set(line, (day?.[0] ?? "") + text);
      }
      for (const child of list.nested?.[k] ?? []) {
        if (child.type === "paragraph") add(child.text.split("\n"), paragraphLines(child));
        else if (child.type !== "code_block") addList(child, boxes);
      }
    });
  const walk = (inside: readonly Block[], parent: string) => {
    for (const block of inside) {
      if (block.type === "text") add(block.lines, paragraphLines(block));
      else if (block.type === "blockquote") add(block.lines.map((l, k) => (k ? l : l.replace(/^\[![a-zA-Z]+\]\s*/, ""))), quoteLines(block));
      // «[x]» is a box here, and text in any other list.
      else if (block.type === "ul" || block.type === "ol") addList(block, parent === "Checklist" || parent === "RunChecklist" || (parent === "Lane" && isTaskList(block)));
      else if (block.type === "component") walk(block.children, block.name);
    }
  };
  walk(blocks, "");
  return out;
}

/** `body` is the page without its frontmatter. */
export function cutPage(body: string): CutPage {
  const lines = body.split("\n");
  const text = body.replace(/[\u0000-\u0002]/g, "");
  const code = readerFencedLines(text);
  const tags = tagLines(text);
  const texts = textOfLines(parseBlocks(text), text.split("\n"));
  const pieces: Piece[] = [];
  const runs: Run[] = [];
  let heading = "";
  let headingLine = -1;
  let columns: string[] | null = null;
  let columnsLine = -1;

  text.split("\n").forEach((raw, line) => {
    const text = raw.trim();
    const isRow = text.startsWith("|");
    if (!isRow) columns = null;
    if (code[line] || !text || isSeparatorRow(text) || tags.has(line)) return;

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
    const own = texts.get(line);
    if (!own || ONLY_TAGS.test(own)) return;
    for (const sentence of sentencesOf(text, own)) {
      runs.push({ text: sentence.shown, line });
      pieces.push({ text: sentence.text, heading, run: runs.length - 1, line, headingLine, columnsLine: -1 });
    }
  });
  return { lines, pieces, runs };
}

/** Whether a tool's text was over 16 KB, so that we have its head only (`src/ai/truncate-output.ts`). */
export const wasCut = (output: string): boolean => output.startsWith('{"_truncated":true');

/** A tool's text. One that was cut comes in an envelope: then its head, without
 *  the last line, which may be cut. */
export function returnedText(output: string): string {
  if (!wasCut(output)) return output;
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
 * The pieces the model may see: those whose line stands in a text that a tool
 * returned in the turn, also as a part of another line there. A heading or a row of column names that no tool
 * returned is left out of `heading` and `text`; `piece` still has it, for the
 * card.
 */
export function fetchedPieces(page: CutPage, returned: readonly string[]): FetchedPiece[] {
  const all = returned.join("\n");
  // Most lines came back whole: those need no search through all of the text.
  const whole = new Set(all.split("\n").map((l) => l.trim()));
  const seen = new Map<number, boolean>();
  const fetched = (line: number): boolean => {
    let hit = seen.get(line);
    if (hit === undefined) {
      const text = page.lines[line]?.trim();
      seen.set(line, (hit = !!text && (whole.has(text) || all.includes(text))));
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
