/**
 * Six checks for the one who writes a page, each `severity: "info"`, page text
 * only. `scripts/wiki-check.ts` runs them; `lintWiki` and `checkPageText` do
 * not, so old pages stay quiet in the wiki's own lint.
 *
 * - `question-table-partial` — a table in a card names some of its answers, not all;
 * - `question-table-not-drawn` — a table is there for every answer, but the
 *   reader does not draw it: it is inside something else, a heading is not
 *   exactly the choice or is written twice, two columns name the state before,
 *   the answers are rows, or two choices look the same;
 * - `question-table-late`    — a table comes after the list of answers begins;
 * - `question-table-cells`   — a row has more cells than there are headings;
 * - `question-no-table`      — a card has no table for its answers;
 * - `code-names`             — «In short», «What» or «How» uses a name from the
 *   code. A text test finds them only in part ({@link codeNames}). A name that
 *   is a term in the page's `<Glossary>`, or that is in a `<Fold>`, is not one.
 *
 * The ones about tables read open cards only. Nothing here knows whether a card
 * has an answer, and a changed table marks a saved answer as given to another
 * wording, so they say in the message when to act on them. `scripts/wiki-writing-count.ts` counts with the
 * same functions.
 */

import type { Block, ListBlock, TableBlock } from "../format/markdown-ast.ts";
import { parseBlocks, readerFencedLines } from "../format/markdown-ast.ts";
import { glossaryTerms } from "../format/glossary.ts";
import { termPattern } from "../format/glossary-view.ts";
import { answerListAt, cardTables, hasOverlongRow, plain, readQuestionTable, tableFaults, type CellText } from "../format/question-table.ts";
import { eachComponent, parseQuestionPage, type ParsedQuestion } from "../format/question.ts";
import { readerCellText } from "../web/web-format.ts";
import { WIKILINK_WITH_LABEL_RE, wikiLinkText } from "./decision-text.ts";
import { questionLines, questionTagLines, readerQuestionBody, type LintFinding, type PageTextRef } from "./lint.ts";
import { pageGlossaries } from "./render.ts";
import { stripFrontmatter } from "./store.ts";

export const WRITING_CHECKS = ["question-table-partial", "question-table-not-drawn", "question-table-late", "question-table-cells", "question-no-table", "code-names"] as const;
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

/** A table anywhere in a card. `inside`: the innermost thing around it, null
 *  when it stands directly in the card, where the reader looks for it. */
interface FoundTable {
  table: TableBlock;
  inside: string | null;
}

/** Every table in the card, also those the parser leaves as text: one in a
 *  quote, and one that starts on a list item's own line. */
function tablesIn(blocks: readonly Block[], inside: string | null = null): FoundTable[] {
  return blocks.flatMap((b, i): FoundTable[] => {
    switch (b.type) {
      case "table":
        return [{ table: b, inside }];
      case "component":
        return b.name === "Question" ? [] : tablesIn(b.children, `<${b.name}>`);
      case "blockquote":
        return tablesIn(parseBlocks(b.lines.join("\n")), "a quote");
      case "ul":
      case "ol": {
        const next = blocks[i + 1];
        return tablesInList(b, next?.type === "text" ? next.lines : []);
      }
      default:
        return [];
    }
  });
}

/** `after`: the lines under the list, where the rest of such a table ends up. */
function tablesInList(list: ListBlock, after: readonly string[]): FoundTable[] {
  const under = list.items.flatMap((_, k) =>
    (list.nested?.[k] ?? []).flatMap((c) =>
      c.type === "paragraph" ? tablesIn(parseBlocks(c.text), "a list item") : c.type === "code_block" ? [] : tablesInList(c, after),
    ),
  );
  const last = list.items.at(-1) ?? "";
  return last.startsWith("|") ? [...under, ...tablesIn(parseBlocks([last, ...after].join("\n")), "a list item")] : under;
}

const OPTION_WORD_RE = /^(?:option|answer|choice|alternative|alternativ|svar|valg)\s+/i;
/** What sets a choice off from the words after it: `A — Keep`, `A: Keep`, `A (keep)`. */
const LABEL_AFTER_RE = /^(?:\s+[—–-]\s|[:.)](?=\s|$)|\s*\()/;
const labels = (long: string, short: string) => short !== "" && long.startsWith(short) && LABEL_AFTER_RE.test(long.slice(short.length));

/** A heading or cell that names the choice without being exactly it: `sure`
 *  for a label or another case, `maybe` for the choice as its first or last
 *  word, which only counts when every answer has one. */
function nearly(said: string, choice: string): "sure" | "maybe" | null {
  const bare = said.replace(OPTION_WORD_RE, "");
  if (bare.toLowerCase() === choice.toLowerCase() || labels(bare, choice) || labels(choice, said)) return "sure";
  const first = said.startsWith(choice) && !/^[\p{L}\p{N}_-]/u.test(said.slice(choice.length));
  const last = said.endsWith(choice) && !/[\p{L}\p{N}_-]$/u.test(said.slice(0, -choice.length));
  return first || last ? "maybe" : null;
}

/** Per choice, its place among `said` (headings, or the first cells of the
 *  rows), or -1; no place is given twice. */
function placesOf(said: readonly string[], choices: readonly string[], maybe: boolean): number[] {
  const places = choices.map((c) => said.indexOf(c));
  for (const want of maybe ? ["sure", "maybe"] : ["sure"]) {
    choices.forEach((c, i) => {
      if (places[i] === -1) places[i] = said.findIndex((s, at) => !places.includes(at) && nearly(s, c) === want);
    });
  }
  return places;
}

/** The table a card's writer meant for its answers, and how it is laid out. */
interface MeantTable extends FoundTable {
  /** `columns`: every answer has one; `rows`: every answer is a row; `some`: a column for some. */
  layout: "columns" | "rows" | "some";
  /** Per choice its column, or -1; all -1 when the answers are rows. */
  columns: number[];
}

function meantTable(found: readonly FoundTable[], choices: readonly string[], text: CellText): MeantTable | null {
  if (choices.length === 0) return null;
  const read = found.flatMap(({ table, inside }): (MeantTable & { rank: number })[] => {
    const heads = table.headers.map((h) => plain(text(h)));
    const all = placesOf(heads, choices, choices.length > 1);
    const some = placesOf(heads, choices, false);
    const direct = inside === null ? 0 : 1;
    if (!all.includes(-1)) {
      // The table the reader stops at comes first: direct, every heading exact.
      const exact = choices.every((c, i) => heads[all[i]!] === c);
      return [{ table, inside, layout: "columns", columns: all, rank: direct === 0 && exact ? 0 : 1 + direct }];
    }
    if (!placesOf(table.rows.map((r) => plain(text(r[0] ?? ""))), choices, false).includes(-1)) {
      return [{ table, inside, layout: "rows", columns: choices.map(() => -1), rank: 3 + direct }];
    }
    return some.some((c) => c >= 0) ? [{ table, inside, layout: "some", columns: some, rank: 5 + direct }] : [];
  });
  return read.sort((a, b) => a.rank - b.rank)[0] ?? null;
}

/** An open card's findings. A closed one is answered, so nobody writes a table
 *  on it now, and the reader has nothing left to choose. */
function cardFindings(card: WrittenCard): { check: WritingCheck; message: string }[] {
  const { question: q, children, text } = card;
  if (!card.open) return [];
  const name = q.id === null ? "a <Question> with no id" : `<Question id="${q.id}">`;
  const out: { check: WritingCheck; message: string }[] = [];
  const push = (check: WritingCheck, message: string) => out.push({ check, message: `${message}. ${ONLY_NEW_CARDS}` });
  const direct = cardTables(children);
  const found = tablesIn(children);
  const list = answerListAt(children, q.choices, text);
  const shown = q.choices.map((c) => plain(text(c)));
  const alike = q.choices.findIndex((_, i) => shown.indexOf(shown[i]!) !== i);
  const meant = meantTable(found, shown, text);

  // Why the reader draws no boxes: one finding for one table. A drawn table
  // ranks first and has none.
  let rowAlone: TableBlock | null = null;
  if (alike >= 0) {
    push(
      "question-table-not-drawn",
      `${name}: its choices «${q.choices[shown.indexOf(shown[alike]!)]}» and «${q.choices[alike]}» look the same on the page, so the reader cannot tell their columns apart and draws no table as boxes: give each answer its own wording`,
    );
  } else if (meant) {
    const heads = meant.table.headers.map((h) => plain(text(h)));
    const inexact = q.choices.flatMap((c, i) => (meant.columns[i] !== -1 && heads[meant.columns[i]!] !== shown[i] ? [`«${c}», not «${heads[meant.columns[i]!]}»`] : []));
    const why: string[] = [];
    if (meant.inside !== null) why.push(`it is inside ${meant.inside}, and must stand directly in the card${list >= 0 ? ", above the list of answers" : ""}`);
    if (inexact.length > 0) why.push(`a heading must be exactly the choice: write ${inexact.join("; ")}`);
    if (meant.layout === "some") {
      const missing = q.choices.filter((_, i) => meant.columns[i] === -1);
      push(
        "question-table-partial",
        `${name} has a table with a column for some of its answers, but none for ${missing.join(", ")}, so the reader does not draw it as boxes: give each answer a column headed by its choice (${q.choices.join(", ")})${why.map((w) => `. Also, ${w}`).join("")}`,
      );
    } else if (meant.layout === "rows") {
      push("question-table-not-drawn", `${name} has its answers as rows in a table, so the reader does not draw it as boxes: turn it round, with one column per answer, headed ${q.choices.join(", ")}${why.map((w) => `. Also, ${w}`).join("")}`);
    } else {
      // Read with the headings put right, so a second fault is said at once.
      const right = { ...meant.table, headers: meant.table.headers.map((h, i) => (meant.columns.includes(i) ? q.choices[meant.columns.indexOf(i)]! : h)) };
      const { twice, befores, overlong } = tableFaults(right, q.choices, text);
      for (const h of twice) why.push(`the heading «${h}» is written twice: keep one`);
      if (befores.length > 0) why.push(`${befores.map((h) => `«${h}»`).join(" and ")} name the state before more than once: keep one`);
      if (why.length > 0) push("question-table-not-drawn", `${name} has a table with a column for each answer, but the reader does not draw it as boxes: ${why.join("; and ")}`);
      else if (overlong) rowAlone = meant.table;
    }
  }

  for (const table of [...direct.map((t) => t.table), ...(meant && meant.inside !== null ? [meant.table] : [])]) {
    if (!hasOverlongRow(table)) continue;
    push(
      "question-table-cells",
      table === rowAlone
        ? `${name} has a table row with more cells than headings, so its answers would stand in the wrong column and the reader draws no boxes: a cell cannot hold a | sign, \\| splits it too, and Slack drops the extra cell`
        : `${name} has a table row with more cells than headings, and Slack drops the extra cell: a cell cannot hold a | sign, and \\| splits it too`,
    );
  }
  if (list >= 0 && direct.some((t) => t.at > list)) {
    push("question-table-late", `${name} has a table after its list of answers begins, so the Your work board cannot show the answers as rows: move it above the list`);
  }
  if (!meant) {
    push(
      "question-no-table",
      q.choices.length > 0
        ? `open ${name} has no table with one column per answer (${q.choices.join(", ")}), so the reader has to picture what each answer leads to. A yes or no with nothing to compare needs none`
        : found.length > 0
          ? `open ${name} has a table but no choices=, so the reader cannot tell which columns are answers and draws no boxes. A question that is answered in words needs no choices`
          : `open ${name} has no table, and no choices= for one to have columns for. A question with nothing to compare, such as a yes or no, needs none`,
    );
  }
  return out;
}

// ── Names from the code ─────────────────────────────────────────────────────

export type PartName = "In short" | "What" | "How";
export interface WrittenPart {
  part: PartName;
  /** Names from the code found in it, in order, each once: not the ones the
   *  page explains, and none when the part is in a `<Fold>`. */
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

/** What an «In short» box holds besides its lead: «More» and a fold are the
 *  longer text, and «Words on the page» is where a name is explained. */
const NOT_IN_SHORT: ReadonlySet<string> = new Set(["More", "Fold", "Glossary"]);

/** Whether a name is a term the page's `<Glossary>` explains, read and matched
 *  as the reader's marks are, but against the whole name and also for a term
 *  written in backticks. `load()` is explained by «load». */
function explainedNames(body: string): (name: string) => boolean {
  if (!body.includes("<Glossary")) return () => false;
  const terms = glossaryTerms(pageGlossaries(body)).map(termPattern);
  return (name) => {
    const n = name.normalize("NFC");
    return terms.some((re) => {
      re.lastIndex = 0;
      return re.test(n) && /^(?:\(\))?$/.test(n.slice(re.lastIndex));
    });
  };
}

/**
 * The «In short» lead (the first `<Tldr>` without its `<More>`), and every
 * «What» and «How» part (Norwegian: «Hva», «Hvordan»): a paragraph or list item
 * opening with that bold word, and what follows it up to the next paragraph
 * with a bold lead, a heading or a component. A part in a `<Fold>` is listed
 * with no names.
 */
export function writtenParts(content: string): WrittenPart[] {
  const body = stripFrontmatter(content);
  const found: { part: PartName; prose: string[]; folded: boolean }[] = [];
  const explained = explainedNames(body);
  let inShort = false;
  const walk = (blocks: readonly Block[], folded = false) => {
    let open: { prose: string[] } | null = null;
    for (const b of blocks) {
      if (b.type === "component") {
        open = null;
        if (b.name === "Tldr" && !inShort) {
          inShort = true;
          found.push({ part: "In short", prose: proseOf(b.children, NOT_IN_SHORT), folded });
        } else if (b.name !== "Tldr") walk(b.children, folded || b.name === "Fold");
      } else if (b.type === "heading" || b.type === "hr") {
        open = null;
      } else if (b.type === "text") {
        for (const paragraph of b.lines.join("\n").split(/\n\s*\n/)) {
          const part = partLead(paragraph);
          if (part) {
            const lead = { part, prose: [], folded };
            found.push(lead);
            open = lead;
          }
          else if (/^\s*\*\*[^*]/.test(paragraph)) open = null;
          open?.prose.push(paragraph);
        }
      } else if (open) {
        open.prose.push(...proseOf([b]));
      } else if (b.type === "ul" || b.type === "ol") {
        b.items.forEach((item, k) => {
          const part = partLead(item);
          if (part) found.push({ part, prose: [item, ...nestedProse(b.nested?.[k])], folded });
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
  return found.map(({ part, prose, folded }) => {
    const n = seen.get(part) ?? 0;
    seen.set(part, n + 1);
    const at = opens.get(part)!;
    const line = part === "In short" || at.length === total(part) ? at[n] : undefined;
    return { part, names: folded ? [] : [...new Set(prose.flatMap(codeNames))].filter((n) => !explained(n)), ...(line === undefined ? {} : { line }) };
  });
}

const SHOWN_NAMES = 6;

/** The six checks over one page. A culled page is not judged. */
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
