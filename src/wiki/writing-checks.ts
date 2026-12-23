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
import { maskLineCodeSpans } from "../format/code-spans.ts";
import { listItemLines, paragraphLines, parseBlocks } from "../format/markdown-ast.ts";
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
/** Products named like a file: `Node.js` by its capital, others by name. */
const PRODUCT_JS_RE = /^(?:(?!App\.)[A-Z][A-Za-z0-9]*|alpine|chart|commonmark|d3|express|highlight|moment|next|node|nuxt|p5|postgres|react|socket|three|vue|xterm)\.js$/;
const isFile = (word: string) => FILE_RE.test(word) && !PRODUCT_JS_RE.test(word);
/** `load()`, or a call with something in it: `load(x)`, `mix(red, blue)`. */
const CALL_RE = /\(\)|^[a-z][\w$]+(?:\.[\w$]+)*\([^()]+\)$/;
/** A word with an optional ending in brackets, English or Norwegian: `file(s)`, `sak(er)`. */
const WORD_ENDING_RE = /\((?:s|es|d|ed|r|er|ers|ing|ren|ly|n|en|ne|ene|t|et|e|ar|te|de)\)$/;
const PATH_START_RE = /^(?:(?:~|\.{1,2})\/\.?\p{L}|\/\p{L}{2}|\.[a-z][\w-]*\/|@[a-z][\w.-]*\/[a-z])/u;
const FOLDER_RE = /(?:^|\/)(?:src|docs?|scripts|tests?|e2e|db|lib|bots|assets|plans|archive|blogs|projects|repos|flows)\/(?:.*\/)?$/;

/** A word joined by slashes is a path only when something besides the slash says
 *  so: how it starts, a `src` folder, a known folder in a path that ends with a
 *  slash (`docs/`), or a file name at the end. Other words joined by slashes,
 *  two or many, are nearly always a list or a choice (`input/output`,
 *  `low/medium/high`), and an owner and repo look the same. */
function isPath(word: string): boolean {
  if (!word.includes("/")) return false;
  const parts = word.split("/");
  return (PATH_START_RE.test(word) && !FILE_RE.test(`x${parts[0]}`)) || /(?:^|\/)src\//.test(word) || FOLDER_RE.test(word) || isFile(parts.at(-1)!);
}

/** The word without the marks around it: punctuation, emphasis and brackets it
 *  does not open or close itself, so `(load())` is `load()`. */
function bareWord(raw: string): string {
  let word = raw.replace(/^[*"'«“‘(\[]+/, "");
  for (let was = ""; was !== word; ) {
    was = word;
    word = word.replace(/[*"'»”’:;,.!?…]+$/, "");
    if (/[)\]]$/.test(word) && (word.match(/[)\]]/g)?.length ?? 0) > (word.match(/[(\[]/g)?.length ?? 0)) word = word.slice(0, -1);
  }
  // One underscore on a side is emphasis; the reader shows `__init__` as written.
  if (/^__\w+__$/.test(word)) return word;
  const inner = word.replace(/_+$/, "");
  return inner !== word || !inner.slice(1).includes("_") ? inner.replace(/^_+/, "") : inner;
}

/** The name in a word, without a line number or an ending after it: `lint.ts`
 *  for `lint.ts:40`, `lint.ts's` and `lint.ts-filen`; null when it holds none. */
function nameIn(raw: string): string | null {
  const word = bareWord(raw).replace(/['’]s$/, "").replace(/(\.[a-z]+):\d[\d,–-]*$/i, "$1");
  const isName = (w: string) => isFile(w) || CAMEL_RE.test(w) || (CALL_RE.test(w) && !WORD_ENDING_RE.test(w));
  const stem = word.replace(/-\p{Ll}+$/u, "");
  if (stem !== word && (isName(stem) || (stem.includes("/") && isFile(stem.split("/").at(-1)!)))) return stem;
  return isName(word) || isPath(word) || (/_/.test(word) && /\p{L}/u.test(word)) ? word : null;
}

/** The names from the code in a run of markdown: words in backticks, words with
 *  `_` or `()`, paths ({@link isPath}), file names, calls, and words like
 *  `renderInboxBody`. Links count by the text they show, a `[[page]]` with no
 *  label by its target; an address and the label of a `[text][label]` do not. */
export function codeNames(markdown: string): string[] {
  const out: string[] = [];
  // Code first, as the reader does, so nothing in it is read as a link. A slash
  // right after it joins it to the next word and opens no path.
  const prose = markdown
    .replace(/(`+)(?!`)([\s\S]*?[^`])\1(?!`)(?:\**\/)?/g, (_m, _t, code: string) => {
      if (code.trim()) out.push(code.trim());
      return " ";
    })
    .replace(WIKILINK_WITH_LABEL_RE, (_m, target: string, label?: string) => wikiLinkText(target, label))
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/^ {0,3}\[[^\]\n]+\]:\s.*$/gm, " ")
    .replace(/(?<![\w\])])\[([^\]\n]+)\]\[[^\]\n]*\]/g, "$1");
  // A call keeps the spaces between its arguments.
  for (const raw of prose.replace(/<[^<>\n]*>/g, " ").replace(/\bhttps?:\/\/\S+/g, " ").match(/(?:\w\([^\s(),]+(?:, [^\s(),]+)+\)|\S)+/g) ?? []) {
    const name = nameIn(raw);
    if (name !== null) out.push(name);
  }
  return [...new Set(out)];
}

const PART_WORD = "\\*\\*(what|how|hva|hvordan)";
const PART_MARK = "(?:\\s*[.:?—–]\\*\\*|\\*\\*\\s*[.:?—–])(?=[\\s.:]|$)";
/** The bold word that opens a paragraph or list item; there it needs no mark after it. */
const PART_LEAD_RE = new RegExp(`^${PART_WORD}(?:${PART_MARK}|\\*\\*(?=\\s|$))`, "i");
/** The same further into the text, where a bare **how** is only stressed. */
const PART_INNER_RE = new RegExp(`(?<=^|\\s)${PART_WORD}${PART_MARK}`, "gi");
/** Another bold label on a line of its own: `**Why.**`, `**Later:**`. */
const LABEL_RE = /^\s*\*\*[^*\n]+(?:[.:?!]\*\*|\*\*[.:])/;
const PART_OF: Readonly<Record<string, PartName>> = { what: "What", hva: "What", how: "How", hvordan: "How" };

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
 * «What» and «How» part (Norwegian: «Hva», «Hvordan»). A part opens with that
 * bold word at the start of a paragraph, a line or a list item, or, with its
 * full stop, colon, question mark or dash, anywhere in the text of a part that
 * is open. It runs to the next such word, a paragraph with a bold lead, a line
 * with another bold label, a heading or a component; one opened in a list item
 * ends with the item. A part in a `<Fold>` is listed with no names.
 *
 * Not read: a part in a quote or a table, and a heading (`### How`, `## How it
 * works`), which names a section of the page and not the short part this check
 * is about. A quote or a table under an open part belongs to that part.
 */
export function writtenParts(content: string): WrittenPart[] {
  const body = stripFrontmatter(content);
  const from = content.split("\n").length - body.split("\n").length;
  const found: { part: PartName; prose: string[]; folded: boolean; line: number | undefined }[] = [];
  const explained = explainedNames(body);
  let inShort = false;
  let open: { prose: string[] } | null = null;
  const add = (...prose: string[]) => void open?.prose.push(...prose);
  const start = (part: PartName, folded: boolean, at: number | undefined) => {
    const lead = { part, prose: [], folded, line: at === undefined ? undefined : from + at + 1 };
    found.push(lead);
    open = lead;
  };
  /** A text block or an item's text; `at[k]` is the source line of its line `k`. */
  const read = (text: string, at: readonly number[] | undefined, folded: boolean, item: boolean) => {
    const lines = text.split("\n");
    let run: string[] = [];
    const flush = () => {
      if (run.length > 0) add(run.join("\n"));
      run = [];
    };
    lines.forEach((line, k) => {
      const first = k === 0 || lines[k - 1]!.trim() === "";
      const indent = line.length - line.trimStart().length;
      // Its code spans blanked, so a lead written as code is none.
      const marks = maskLineCodeSpans(line);
      const lead = first ? PART_LEAD_RE.exec(marks.slice(indent)) : null;
      const inner = [...marks.matchAll(PART_INNER_RE)].filter((m) => m.index > indent || lead === null);
      const leads = [...(lead ? [{ at: indent, word: lead[1]! }] : []), ...inner.map((m) => ({ at: m.index, word: m[1]! }))];
      if (first ? !item && /^\s*\*\*[^*]/.test(marks) : LABEL_RE.test(marks)) {
        flush();
        open = null;
      }
      let done = 0;
      for (const { at: col, word } of leads) {
        if (col !== indent && open === null) continue;
        run.push(line.slice(done, col));
        flush();
        start(PART_OF[word.toLowerCase()]!, folded, at?.[k]);
        done = col;
      }
      run.push(line.slice(done));
    });
    flush();
  };
  const readList = (list: ListBlock, folded: boolean) => {
    const at = listItemLines(list);
    list.items.forEach((text, k) => {
      const before = found.length;
      read(text, at?.[k], folded, true);
      for (const c of list.nested?.[k] ?? []) {
        if (c.type === "paragraph") read(c.text, paragraphLines(c), folded, true);
        else if (c.type !== "code_block") readList(c, folded);
      }
      if (found.length > before) open = null;
    });
  };
  const walk = (blocks: readonly Block[], folded = false) => {
    open = null;
    for (const b of blocks) {
      if (b.type === "component") {
        if (b.name === "Tldr" && !inShort) {
          inShort = true;
          found.push({ part: "In short", prose: proseOf(b.children, NOT_IN_SHORT), folded, line: b.line === undefined ? undefined : from + b.line + 1 });
        } else if (b.name !== "Tldr") walk(b.children, folded || b.name === "Fold");
        open = null;
      } else if (b.type === "heading" || b.type === "hr") open = null;
      else if (b.type === "text") read(b.lines.join("\n"), paragraphLines(b), folded, false);
      else if (b.type === "ul" || b.type === "ol") readList(b, folded);
      else add(...proseOf([b]));
    }
  };
  walk(parseBlocks(body));
  return found.map(({ part, prose, folded, line }) => ({
    part,
    names: folded ? [] : [...new Set(prose.flatMap(codeNames))].filter((n) => !explained(n)),
    ...(line === undefined ? {} : { line }),
  }));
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
