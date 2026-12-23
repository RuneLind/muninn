/**
 * Five checks for the one who writes a page, each `severity: "info"`, page text
 * only. `scripts/wiki-check.ts` runs them; `lintWiki` and `checkPageText` do
 * not, so old pages stay quiet in the wiki's own lint.
 *
 * - `question-table-partial` — a table in a card names some of its answers, not all;
 * - `question-table-late`    — a table comes after the list of answers begins;
 * - `question-table-cells`   — a row has more cells than there are headings;
 * - `question-no-table`      — an open card has no table;
 * - `code-names`             — «In short», «What» or «How» uses a name from the
 *   code. A text test finds them only in part ({@link codeNames}).
 *
 * Nothing here knows whether a card has an answer, and a changed table marks a
 * saved answer as given to another wording, so the four about tables say in the
 * message when to act on them. `scripts/wiki-writing-count.ts` counts with the
 * same functions.
 */

import type { Block } from "../format/markdown-ast.ts";
import { parseBlocks, readerFencedLines } from "../format/markdown-ast.ts";
import { answerColumns, answerListAt, cardTables, hasOverlongRow, readQuestionTable, type CellText } from "../format/question-table.ts";
import { eachComponent, parseQuestionPage, type ParsedQuestion } from "../format/question.ts";
import { readerCellText } from "../web/web-format.ts";
import { WIKILINK_WITH_LABEL_RE, wikiLinkText } from "./decision-text.ts";
import { questionLines, questionTagLines, readerQuestionBody, type LintFinding, type PageTextRef } from "./lint.ts";
import { stripFrontmatter } from "./store.ts";

export const WRITING_CHECKS = ["question-table-partial", "question-table-late", "question-table-cells", "question-no-table", "code-names"] as const;
export type WritingCheck = (typeof WRITING_CHECKS)[number];
export type WritingFinding = Omit<LintFinding, "check" | "severity" | "fix"> & { check: WritingCheck; severity: "info" };

// ── Cards ───────────────────────────────────────────────────────────────────

export interface WrittenCard {
  question: ParsedQuestion;
  children: Block[];
  open: boolean;
  /** The reader finds a table with one column per answer in it. */
  hasTable: boolean;
  /** Markdown in the card as visible text, its parked links as theirs. */
  text: CellText;
  /** 1-based line of its tag, where it is certain. */
  line?: number;
}

/** The page's question cards as the reader parses them. */
export function writtenCards(content: string): WrittenCard[] {
  if (!content.includes("<Question")) return [];
  const { text, links } = readerQuestionBody(content);
  const blocks = parseBlocks(text);
  const page = parseQuestionPage(blocks);
  const bodies: Block[][] = [];
  eachComponent(blocks, (b) => {
    if (b.name === "Question") bodies.push(b.children);
  });
  const unpark = (s: string) => s.replace(/\x00WIKIPAGELINK(\d+)\x00/g, (m, i: string) => links[Number(i)] ?? m);
  // The reader's own text, its links parked through the render as the reader parks them.
  const visible: CellText = (raw) => {
    const texts: string[] = [];
    const parked = unpark(raw).replace(WIKILINK_WITH_LABEL_RE, (_w, t: string, l?: string) => `\x00WIKIPAGELINK${texts.push(wikiLinkText(t, l)) - 1}\x00`);
    return readerCellText(parked).replace(/\x00WIKIPAGELINK(\d+)\x00/g, (_m, i: string) => texts[Number(i)] ?? "").trim();
  };
  const all = content.split("\n");
  const body = text.split("\n");
  // A parked link never spans a line, so the body's lines are the page's.
  const lines = questionLines(page.questions, questionTagLines([...all.slice(0, all.length - body.length), ...body]));
  return page.questions.map((q, i) => {
    const line = lines[i];
    return {
      question: { ...q, id: q.id === null ? null : unpark(q.id), choices: q.choices.map(unpark) },
      children: bodies[i]!,
      open: q.id === null || (page.states.get(q.id)?.kind ?? "open") === "open",
      hasTable: readQuestionTable(bodies[i]!, q.choices, visible) !== null,
      text: visible,
      ...(line === undefined ? {} : { line }),
    };
  });
}

/** Added to every message about a table: what the script cannot see. */
const ONLY_NEW_CARDS = "Only add or change a table on a card you are writing now, never on one that may have been answered.";

function cardFindings(card: WrittenCard): { check: WritingCheck; message: string }[] {
  const { question: q, children, text } = card;
  const name = q.id === null ? "a <Question> with no id" : `<Question id="${q.id}">`;
  const out: { check: WritingCheck; message: string }[] = [];
  const push = (check: WritingCheck, message: string) => out.push({ check, message: `${message}. ${ONLY_NEW_CARDS}` });
  const tables = cardTables(children);
  let named = false;
  for (const { table } of tables) {
    const columns = answerColumns(table, q.choices, text);
    const missing = q.choices.filter((_, i) => columns[i] === -1);
    if (missing.length < q.choices.length) named = true;
    if (missing.length > 0 && missing.length < q.choices.length && !card.hasTable) {
      push("question-table-partial", `${name} has a table with a column for some of its answers, but none for ${missing.join(", ")}, so the reader does not draw it as boxes: give each answer a column headed by its choice (${q.choices.join(", ")})`);
    }
    if (hasOverlongRow(table)) {
      push("question-table-cells", `${name} has a table row with more cells than headings, so its answers would stand in the wrong column and the reader draws no boxes: a cell cannot hold a | sign, \\| splits it too, and Slack drops the extra cell`);
    }
  }
  const list = answerListAt(children, q.choices, text);
  if (list >= 0 && tables.some((t) => t.at > list)) {
    push("question-table-late", `${name} has a table after its list of answers begins, so the Your work board cannot show the answers as rows: move it above the list`);
  }
  if (card.open && !named) {
    push(
      "question-no-table",
      q.choices.length > 0
        ? `open ${name} has no table with one column per answer (${q.choices.join(", ")}), so the reader has to picture what each answer leads to. A yes or no with nothing to compare needs none`
        : `open ${name} has no table, and no choices= for one to have columns for. A question with nothing to compare, such as a yes or no, needs none`,
    );
  }
  return out;
}

// ── Names from the code ─────────────────────────────────────────────────────

export type PartName = "In short" | "What" | "How";
export interface WrittenPart {
  part: PartName;
  /** Names from the code found in it, in order, each once. */
  names: string[];
  line?: number;
}

const FILE_RE = /^\.?[\w-]+(?:\.[\w-]+)*\.(?:tsx?|jsx?|mjs|cjs|jsonl?|ya?ml|sql|mdx?|html|css|kts?|java|py|sh|toml|csv|xml|svg|txt|gradle|properties)$/i;
const CAMEL_RE = /^[a-z]{2,}[a-z0-9]*[A-Z][a-z]\w*$/;
/** Slashes that are prose or numbers, not a path. */
const PROSE_SLASH_RE = /^(?:and\/or|og\/eller|either\/or|yes\/no|ja\/nei|n\/a|w\/o|[\d.,:%+-]+(?:\/[\d.,:%+-]+)+)$/i;

/** The names from the code in a run of markdown: words in backticks, words with
 *  `/`, `_` or `()`, file names, and words like `renderInboxBody`. Links count
 *  by the text they show; an address is no name. */
export function codeNames(markdown: string): string[] {
  const out: string[] = [];
  const shown = markdown
    .replace(WIKILINK_WITH_LABEL_RE, (_m, _t: string, label?: string) => label ?? "")
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1");
  const prose = shown.replace(/(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g, (_m, _t, code: string) => {
    if (code.trim()) out.push(code.trim());
    return " ";
  });
  for (const raw of prose.replace(/<[^<>\n]*>/g, " ").replace(/\bhttps?:\/\/\S+/g, " ").split(/\s+/)) {
    const word = raw.replace(/^[*_"'«“‘(\[]+/, "").replace(/[*_"'»”’\]:;,.!?…]+$/, "").replace(/\)+$/, (m) => (raw.includes("()") ? m : ""));
    if (!/\p{L}/u.test(word) || PROSE_SLASH_RE.test(word)) continue;
    if (/[\p{L}\d]\/[\p{L}\d]|\/[\p{L}]|_|\(\)/u.test(word) || FILE_RE.test(word) || CAMEL_RE.test(word)) out.push(word);
  }
  return [...new Set(out)];
}

const PART_LEAD_RE = /^\*\*(what|how|hva|hvordan)(?:[.:]?\*\*|\*\*[.:])(?=[\s.:]|$)/i;
const PART_OF: Readonly<Record<string, PartName>> = { what: "What", hva: "What", how: "How", hvordan: "How" };
const partLead = (text: string): PartName | null => {
  const m = PART_LEAD_RE.exec(text.trimStart());
  return m ? PART_OF[m[1]!.toLowerCase()]! : null;
};

/** Every run of prose in a block and under it; code blocks are left out. */
function proseOf(blocks: readonly Block[], skip: ReadonlySet<string> = new Set()): string[] {
  return blocks.flatMap((b): string[] => {
    switch (b.type) {
      case "text":
      case "blockquote":
        return [b.lines.join("\n")];
      case "heading":
        return [b.content];
      case "ul":
      case "ol":
        return b.items.flatMap((item, k) => [item, ...nestedProse(b.nested?.[k])]);
      case "table":
        return [...b.headers, ...b.rows.flat()];
      case "component":
        return skip.has(b.name) ? [] : proseOf(b.children, skip);
      default:
        return [];
    }
  });
}

type Nested = NonNullable<Extract<Block, { type: "ul" }>["nested"]>[number];
function nestedProse(children: Nested | undefined): string[] {
  return (children ?? []).flatMap((c) => (c.type === "paragraph" ? [c.text] : c.type === "code_block" ? [] : proseOf([c])));
}

/** The lead and the glossary of an «In short» box are apart: «More» is the
 *  longer text, and «Words on the page» is where a name is explained. */
const NOT_IN_SHORT: ReadonlySet<string> = new Set(["More", "Glossary"]);

/**
 * The «In short» lead (the first `<Tldr>` without its `<More>`), and every
 * «What» and «How» part (Norwegian: «Hva», «Hvordan»): a paragraph or list item
 * opening with that bold word, and what follows it up to the next paragraph
 * with a bold lead, a heading or a component.
 */
export function writtenParts(content: string): WrittenPart[] {
  const body = stripFrontmatter(content);
  const found: { part: PartName; prose: string[] }[] = [];
  let inShort = false;
  const walk = (blocks: readonly Block[]) => {
    let open: { part: PartName; prose: string[] } | null = null;
    for (const b of blocks) {
      if (b.type === "component") {
        open = null;
        if (b.name === "Tldr" && !inShort) {
          inShort = true;
          found.push({ part: "In short", prose: proseOf(b.children, NOT_IN_SHORT) });
        } else if (b.name !== "Tldr") walk(b.children);
      } else if (b.type === "heading" || b.type === "hr") {
        open = null;
      } else if (b.type === "text") {
        for (const paragraph of b.lines.join("\n").split(/\n\s*\n/)) {
          const part = partLead(paragraph);
          if (part) found.push((open = { part, prose: [] }));
          else if (/^\s*\*\*[^*]/.test(paragraph)) open = null;
          open?.prose.push(paragraph);
        }
      } else if (open) {
        open.prose.push(...proseOf([b]));
      } else if (b.type === "ul" || b.type === "ol") {
        b.items.forEach((item, k) => {
          const part = partLead(item);
          if (part) found.push({ part, prose: [item, ...nestedProse(b.nested?.[k])] });
        });
      }
    }
  };
  walk(parseBlocks(body));
  // A part's line: the nth opening of its kind, when the page holds as many as were read.
  const lines = content.split("\n");
  const from = lines.length - body.split("\n").length;
  const fenced = readerFencedLines(body);
  const opens = new Map<PartName, number[]>([["In short", []], ["What", []], ["How", []]]);
  lines.slice(from).forEach((line, i) => {
    if (fenced[i]) return;
    const part = /^\s*<Tldr\b/.test(line) ? "In short" : partLead(line.replace(/^\s*(?:[-*]|\d+\.)\s+/, ""));
    if (part) opens.get(part)!.push(from + i + 1);
  });
  const seen = new Map<PartName, number>();
  const total = (part: PartName) => found.filter((f) => f.part === part).length;
  return found.map(({ part, prose }) => {
    const n = seen.get(part) ?? 0;
    seen.set(part, n + 1);
    const at = opens.get(part)!;
    const line = part === "In short" || at.length === total(part) ? at[n] : undefined;
    return { part, names: [...new Set(prose.flatMap(codeNames))], ...(line === undefined ? {} : { line }) };
  });
}

const SHOWN_NAMES = 6;

/** The five checks over one page. A culled page is not judged. */
export function checkWriting(page: PageTextRef, content: string): WritingFinding[] {
  if (page.culled || !page.relPath.toLowerCase().endsWith(".mdx")) return [];
  const finding = (check: WritingCheck, message: string, line: number | undefined): WritingFinding => ({
    check,
    relPath: page.relPath,
    message,
    severity: "info",
    ...(line === undefined ? {} : { line }),
  });
  const cards = writtenCards(content).flatMap((card) => cardFindings(card).map((f) => finding(f.check, f.message, card.line)));
  const parts = writtenParts(content).flatMap((p) => {
    if (p.names.length === 0) return [];
    const more = p.names.length > SHOWN_NAMES ? ` and ${p.names.length - SHOWN_NAMES} more` : "";
    const names = p.names.slice(0, SHOWN_NAMES).map((n) => `«${n}»`).join(", ");
    return [finding("code-names", `«${p.part}» uses names from the code: ${names}${more}. Say it in words a reader who has not seen the code knows, explain the name under «Words on the page», or move it into a fold`, p.line)];
  });
  return [...cards, ...parts];
}
