/**
 * Seven checks for the one who writes a page, each `severity: "info"`, page text
 * only. `scripts/wiki-check.ts` runs them; `lintWiki` and `checkPageText` do
 * not, so old pages stay quiet in the wiki's own lint.
 *
 * - `question-table-partial` — a table in a card has a column for some of its
 *   answers, not all, and besides them only one for the state before and a
 *   first column that names the rows;
 * - `question-table-not-drawn` — a table is there for every answer, but the
 *   reader does not draw it: it is inside something else, a heading is not
 *   exactly the choice or is written twice, two columns name the state before,
 *   two choices look the same, or the rows of a package have no names of their own;
 * - `question-table-prices`  — a table with ticks and a currency is not drawn as
 *   «Choose a package», so its prices are not added up; or it is, and a row with
 *   a tick is read as the total, so its price is not in the sum;
 * - `question-table-late`    — a table comes after the list of answers begins;
 * - `question-table-cells`   — a row has more cells than there are headings;
 * - `question-no-table`      — a card has no table for its answers, or one this
 *   cannot tell from an ordinary table;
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
import { chartTable, holdsCurrency, totalRows } from "../format/chart-block.ts";
import {
  answerListAt,
  BEFORE_HEADERS,
  cardTables,
  hasOverlongRow,
  isTick,
  meantPriceColumn,
  onlyTicks,
  plain,
  priceFaults,
  readQuestionTable,
  tableFaults,
  type CellText,
  type PriceFault,
  type QuestionTable,
  type RowFaults,
} from "../format/question-table.ts";
import { eachComponent, parseQuestionPage, type ParsedQuestion } from "../format/question.ts";
import { readerCellText } from "../web/web-format.ts";
import { WIKILINK_WITH_LABEL_RE, wikiLinkText } from "./decision-text.ts";
import { questionLines, questionTagLines, readerQuestionBody, type LintFinding, type PageTextRef } from "./lint.ts";
import { pageGlossaries } from "./render.ts";
import { stripFrontmatter } from "./store.ts";

export const WRITING_CHECKS = ["question-table-partial", "question-table-not-drawn", "question-table-prices", "question-table-late", "question-table-cells", "question-no-table", "code-names"] as const;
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

/** The components that only put a frame around their text. A table in any other
 *  one is not read as the answers': many draw it in their own way or give it a
 *  meaning of their own (`<Chart>`, `<StatusRows>`). */
const WRAPPERS: ReadonlySet<string> = new Set(["Callout", "ComparisonTable", "Figure", "Fold", "More"]);

/** The tables that may be meant for the answers: directly in the card, in one of
 *  the {@link WRAPPERS}, in a quote or on a list item's own line. The reader
 *  shows the last two as text. One in any other component is left out, also
 *  where the reader draws it as a table (`<Historic>`, `<Lane>`). */
function tablesIn(blocks: readonly Block[], inside: string | null = null): FoundTable[] {
  return blocks.flatMap((b, i): FoundTable[] => {
    switch (b.type) {
      case "table":
        return [{ table: b, inside }];
      case "component":
        return WRAPPERS.has(b.name) ? tablesIn(b.children, `<${b.name}>`) : [];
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
/** What sets a choice off from the words after it: `A — Keep`, `A: Keep`. */
const LABEL_AFTER_RE = /^(?:\s+[—–-]|:)\s/;
const labels = (long: string, short: string) => long.startsWith(short) && LABEL_AFTER_RE.test(long.slice(short.length));

/** A heading that is the choice with a label or in another case, or the short
 *  form of a labelled choice. */
function nearly(heading: string, choice: string): boolean {
  const bare = heading.replace(OPTION_WORD_RE, "");
  return bare.toLowerCase() === choice.toLowerCase() || labels(bare, choice) || labels(choice, heading);
}

/** Per choice its column, or -1: the heading that is exactly it, else one that
 *  is {@link nearly} it. No column is given twice. */
function columnsOf(heads: readonly string[], choices: readonly string[]): number[] {
  const columns = choices.map((c) => heads.indexOf(c));
  choices.forEach((c, i) => {
    if (columns[i] === -1) columns[i] = heads.findIndex((h, at) => !columns.includes(at) && nearly(h, c));
  });
  return columns;
}

/** The table a card's writer meant for its answers, with its column per choice or -1. */
interface MeantTable extends FoundTable {
  heads: string[];
  columns: number[];
}

/** The table with a column for every answer: the one the reader stops at, then
 *  one directly in the card, then one inside something else. With none, a table
 *  directly in the card with a column for some answers, their headings exact,
 *  and besides them only the state before and a first column that names the
 *  rows: one label alone is as often about something else
 *  (`Room | A: area | Price`). Null when no table is clearly one of these. */
function meantTable(found: readonly FoundTable[], choices: readonly string[], text: CellText): MeantTable | null {
  if (choices.length === 0) return null;
  const read = found.map((t): MeantTable => {
    const heads = t.table.headers.map((h) => plain(text(h)));
    return { ...t, heads, columns: columnsOf(heads, choices) };
  });
  const direct = read.filter((t) => t.inside === null);
  const every = (t: MeantTable) => !t.columns.includes(-1);
  const onlyAnswers = ({ heads, columns }: MeantTable) =>
    columns.some((c) => c >= 0) && heads.every((h, i) => choices.includes(h) || (i === 0 ? !choices.some((c) => nearly(h, c)) : BEFORE_HEADERS.has(h.toLowerCase())));
  return direct.find((t) => choices.every((c) => t.heads.includes(c))) ?? direct.find(every) ?? read.find(every) ?? direct.find(onlyAnswers) ?? null;
}

/** What keeps a package's rows from being told apart, in words. */
function rowFaultWords(f: RowFaults): string[] {
  if (f.unnamed) return ["its rows have a price and ticks, and no first column that names them"];
  return [
    ...(f.empty > 0 ? ["a row with a price has no name in the first column"] : []),
    ...f.alike.map((n) => `two rows with a price are both called «${n}»: give each its own name`),
    ...(f.nothing !== null ? [`a row called «${f.nothing}» reads as no row at all in a saved answer: call it something else`] : []),
  ];
}

/** The spellings a price is often given that the reader does not read, put
 *  right: a hyphen in a range, `kr` before the number, and a dot for thousands
 *  before a decimal comma (`1.200,50`). */
const PRICE_FIXES: ((cell: string) => string)[] = [
  (c) => c.replace(/(\d)\s*-\s*(?=[\p{Sc}\d])/u, "$1–"),
  (c) => c.replace(/^(kr)\.?\s*(\d.*)$/iu, "$2 $1"),
  (c) => c.replace(/([1-9]\d{0,2})\.(?=\d{3},\d)/g, "$1 "),
];

/** `1.200` as `1,200` or `1 200`. Not `0.125` or `1 200.500`, which are no thousands. */
const withThousands = (cell: string, mark: string) => cell.replace(/(?<![\d.,]|\d\s)([1-9]\d{0,2})[.,](?=\d{3}(?![\d.,]))/g, `$1${mark}`);

/** A spelling of a price that puts its row right, and if it reads three digits
 *  after a mark as thousands. Undefined when there is none: each is put in the
 *  table and read there, and one that leaves a fault in its own row, or gives
 *  another row one, is not offered. */
function readableSpelling(table: TableBlock, row: number, column: number, cell: string, text: CellText): { write: string; thousands: boolean } | undefined {
  const before = priceFaults(table, column, text);
  const reads = (s: string) => {
    const rows = table.rows.map((r, i) => (i === row ? table.headers.map((_, c) => (c === column ? s : (r[c] ?? ""))) : r));
    return [...priceFaults({ ...table, rows }, column, text).keys()].every((i) => i !== row && before.has(i));
  };
  const spelled = [...PRICE_FIXES.map((fix) => fix(cell)), PRICE_FIXES.reduce((s, fix) => fix(s), cell)];
  const marks = /\$|\bUSD\b/i.test(cell) ? [",", " "] : [" "];
  return [
    ...spelled.map((write) => ({ write, thousands: false })),
    ...marks.flatMap((mark) => spelled.map((s) => ({ write: withThousands(s, mark), thousands: true }))),
  ].find((s) => reads(s.write));
}

/** Why a cell is no price, with a spelling to write where there is one. */
function priceFaultWords(fault: PriceFault, row: string, cell: string, spelling: ReturnType<typeof readableSpelling>): string {
  if (fault.why === "no-currency") return `row "${row}": ${cell} has no currency`;
  // Offering thousands alone would turn a fraction into a number a thousand times too big.
  const both = spelling?.thousands ? ` (write ${spelling.write} for thousands, or one or two decimals for a fraction)` : "";
  const digits = `row "${row}": ${cell} has three digits after its dot or comma`;
  if (fault.why === "ambiguous") {
    // Before the chart's own words: read as a fraction, `900–1.200 kr` ends below its start.
    if (both) return `${digits}, which can mean thousands or a fraction${both}`;
    return fault.says ?? `${digits} (write one or two decimals)`;
  }
  return `${fault.says}${both || (spelling ? ` (write ${spelling.write})` : "")}`;
}

/** Why the prices of a drawn table with ticks are not added up: a sentence for
 *  the column that stands as the price ({@link meantPriceColumn}, the reader's
 *  own choice), or with none, one per column with a currency in it. Null when no
 *  cell beside the ticks has a currency. */
function unreadPrices({ table, answers, what, before }: QuestionTable, text: CellText): string[] | null {
  const columns = answers.map((a) => a.column);
  const ticked = table.rows.some((r) => columns.some((c) => isTick(text(r[c] ?? ""))));
  if (!ticked || !onlyTicks(table, columns, text)) return null;
  const cells = chartTable(table, text).rows;
  const price = meantPriceColumn(table, columns, what, before, text);
  const money = price >= 0 ? [price] : table.headers.flatMap((_, c) => (!columns.includes(c) && cells.some((r) => holdsCurrency(r[c]!)) ? [c] : []));
  if (money.length === 0) return null;
  const beside = money.filter((c) => c !== what);
  if (beside.length === 0) return ["The only prices stand in the first column, which names the rows"];
  return beside.flatMap((c) => {
    const faults = priceFaults(table, c, text);
    // A row whose cell has a currency was meant as a price; one without may be a note.
    const rows = [...faults.keys()].sort((a, b) => Number(holdsCurrency(cells[b]![c]!)) - Number(holdsCurrency(cells[a]![c]!)) || a - b);
    if (rows.length === 0) return [];
    const [first] = rows as [number];
    const cell = cells[first]![c]!;
    const words = priceFaultWords(faults.get(first)!, cells[first]![0]!, cell, readableSpelling(table, first, c, cell, text));
    return [`Column «${plain(text(table.headers[c]!)) || c + 1}»: ${words}${rows.length > 1 ? `, and ${rows.length - 1} more of its rows cannot be added up` : ""}`];
  });
}

/** The names of a package's rows that have a tick and are read as totals, so
 *  they get no tick box and are in no sum. */
function tickedTotals({ table, answers, what }: QuestionTable, text: CellText): string[] {
  const totals = totalRows(chartTable(table, text).rawFirst);
  return table.rows.flatMap((r, i) => (totals[i] && answers.some((a) => isTick(text(r[a.column] ?? ""))) ? [plain(text(r[what]!))] : []));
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

  // Why the reader draws no boxes, or leaves prices out of the sum: one finding
  // for one table. A drawn table ranks first.
  let rowAlone: TableBlock | null = null;
  if (alike >= 0) {
    push(
      "question-table-not-drawn",
      `${name}: its choices «${q.choices[shown.indexOf(shown[alike]!)]}» and «${q.choices[alike]}» look the same on the page, so the reader cannot tell their columns apart and draws no table as boxes: give each answer its own wording`,
    );
  } else if (meant) {
    const { heads, columns } = meant;
    const missing = q.choices.filter((_, i) => columns[i] === -1);
    if (missing.length > 0) {
      push(
        "question-table-partial",
        `${name} has a table with a column for some of its answers, but none for ${missing.join(", ")}, so the reader does not draw it as boxes: give each answer a column headed by its choice (${q.choices.join(", ")})`,
      );
    } else {
      const why: string[] = [];
      if (meant.inside !== null) why.push(`it is inside ${meant.inside}, and must stand directly in the card${list >= 0 ? ", above the list of answers" : ""}`);
      const inexact = q.choices.flatMap((c, i) => (heads[columns[i]!] === shown[i] ? [] : [`«${c}», not «${heads[columns[i]!]}»`]));
      if (inexact.length > 0) why.push(`a heading must be exactly the choice: write ${inexact.join("; ")}`);
      // Read with the headings put right, so a second fault is said at once.
      const right = { ...meant.table, headers: meant.table.headers.map((h, i) => (columns.includes(i) ? q.choices[columns.indexOf(i)]! : h)) };
      const { twice, befores, overlong, rows } = tableFaults(right, q.choices, text);
      for (const h of twice) why.push(`the heading «${h}» is written twice: keep one`);
      if (befores.length > 0) why.push(`${befores.map((h) => `«${h}»`).join(" and ")} name the state before more than once: keep one`);
      if (rows) why.push(...rowFaultWords(rows));
      if (why.length > 0) push("question-table-not-drawn", `${name} has a table with a column for each answer, but the reader does not draw it as boxes: ${why.join("; and ")}`);
      else if (overlong) rowAlone = meant.table;
      else {
        const drawn = readQuestionTable(children, q.choices, text);
        const unread = drawn?.kind === "compare" ? unreadPrices(drawn, text) : null;
        const totals = drawn?.kind === "package" ? tickedTotals(drawn, text) : [];
        if (totals.length > 0) {
          const many = totals.length > 1;
          push(
            "question-table-prices",
            `${name} is drawn as rows to tick with the prices added up. ${totals.map((n) => `«${n}»`).join(" and ")} ${many ? "have a ✓, but their names are bold" : "has a ✓, but its name is bold"} at the end of the table, so the reader reads ${many ? "them as totals and leaves them" : "it as the total and leaves it"} out of the sum. If it is a thing to build, take the bold away; if it is the total, take the ✓ away`,
          );
        }
        if (unread) {
          push(
            "question-table-prices",
            `${name} has a table with ticks and a price, but the reader adds nothing up. The price is the first column besides the names with a currency in half of its rows or more, and the state before only when no other has. It needs a price in every row, all in one currency and with the low number first.${unread.map((u) => ` ${u}.`).join("")} If the rows are not parts with a price each, leave the table as it is`,
          );
        }
      }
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
        ? `open ${name} has no table directly in it with one column headed by each answer (${q.choices.join(", ")}), so the reader has to picture what each answer leads to. A yes or no with nothing to compare needs none`
        : `open ${name} has no choices=, so the reader draws no table in it as one box per answer. A question answered in words, or with nothing to compare, needs no choices and no table`,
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

const FILE_RE = /^\.?(?:[\p{L}\p{M}\w-]+\.)+(?:tsx?|jsx?|mjs|cjs|jsonl?|ya?ml|sql|mdx?|html|css|kts?|java|py|sh|toml|csv|xml|svg|txt|gradle|properties)$/iu;
const CAMEL_RE = /^[a-z]{2,}[a-z0-9]*[A-Z][a-z]\w*$/;
/** Products named like a file: `Node.js` by its capital, others by name. */
const PRODUCT_JS_RE = /^(?:(?!App\.)[A-Z][A-Za-z0-9]*|alpine|chart|commonmark|d3|express|highlight|moment|next|node|nuxt|p5|postgres|react|socket|three|vue|xterm)\.js$/;
const isFile = (word: string) => FILE_RE.test(word) && !PRODUCT_JS_RE.test(word);
/** A last bracket with something in it. It makes no word a call: `load(x)` looks
 *  the same as `part(ies)` and `note(1)`. */
const FILLED_BRACKET_RE = /(?<=\w)\((?!\))[^)]*\)*$/;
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

/** The name in a word, without a line number, a filled bracket or an ending
 *  after it: `lint.ts` for `lint.ts:40`, `lint.ts(40)`, `lint.ts's` and
 *  `lint.ts-filen`; null when it holds none. */
function nameIn(raw: string): string | null {
  const word = bareWord(raw).replace(/['’]s$/, "").replace(FILLED_BRACKET_RE, "").replace(/(\.[a-z]+):\d[\d,–-]*$/i, "$1");
  const isName = (w: string) => isFile(w) || CAMEL_RE.test(w) || w.includes("()");
  const stem = word.replace(/-\p{Ll}+$/u, "");
  if (stem !== word && (isName(stem) || (stem.includes("/") && isFile(stem.split("/").at(-1)!)))) return stem;
  return isName(word) || isPath(word) || (/_/.test(word) && /\p{L}/u.test(word)) ? word : null;
}

/** The names from the code in a run of markdown: words in backticks, words with
 *  `_` or `()`, paths ({@link isPath}), file names, and words like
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
    .replace(/(?<![\w\])])\[([^\]\n]+)\]\[[^\]\n]*\]/g, "$1")
    // `__two words__` is bold; `__init__` is a name.
    .replace(/(?<!\w)__(?!\w+__)((?:(?!__)[\s\S])+)__(?!\w)/g, "$1");
  for (const raw of prose.replace(/<[^<>\n]*>/g, " ").replace(/\bhttps?:\/\/\S+/g, " ").match(/\S+/g) ?? []) {
    const name = nameIn(raw);
    if (name !== null) out.push(name);
  }
  return [...new Set(out)];
}

const PART_WORD = "\\*\\*(what|how|hva|hvordan)";
const PART_MARK = "(?:\\s*[.:?—–]\\*\\*|\\*\\*\\s*[.:?—–])(?=[\\s.:]|$)";
/** The bold word that opens a paragraph or list item; there it needs no mark after it. */
const PART_LEAD_RE = new RegExp(`^${PART_WORD}(?:${PART_MARK}|\\*\\*(?=\\s|$))`, "i");
/** The same at the start of a later line, where a bare **how** is only stressed. */
const PART_LINE_RE = new RegExp(`^${PART_WORD}${PART_MARK}`, "i");
/** Inside a line only `**How.**`, `**How:**` and `**How**:`: a sentence may
 *  stress **how** and go on with a dash or a question mark. */
const PART_INNER_RE = /(?<=\s)\*\*(What|How|Hva|Hvordan)(?:[.:]\*\*|\*\*:)(?!\S)/g;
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
 *  written in backticks. `load()` is explained by «load»,
 *  and `sister:` by «sister»: the glossary reader cuts a term's last colon. */
function explainedNames(body: string): (name: string) => boolean {
  if (!body.includes("<Glossary")) return () => false;
  const terms = glossaryTerms(pageGlossaries(body)).map(termPattern);
  return (name) => {
    const n = name.normalize("NFC");
    return terms.some((re) => {
      re.lastIndex = 0;
      return re.test(n) && /^(?:\(\)|:)?$/.test(n.slice(re.lastIndex));
    });
  };
}

/**
 * The «In short» lead (the first `<Tldr>` without its `<More>`), and every
 * «What» and «How» part (Norwegian: «Hva», «Hvordan»). A part opens with that
 * bold word at the start of a paragraph, a line or a list item, or, written
 * `**How.**`, `**How:**` or `**How**:`, inside a line of a part that is open.
 * It runs to the next such word, a paragraph with a bold lead, a line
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
  /** A text block, a paragraph or the text an `item` begins with, where a bold
   *  word ends no part; `at[k]` is the source line of its line `k`. */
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
      const lead = (first ? PART_LEAD_RE : PART_LINE_RE).exec(marks.slice(indent));
      const inner = [...marks.matchAll(PART_INNER_RE)].filter((m) => m.index > indent);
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
        if (c.type === "paragraph") read(c.text, paragraphLines(c), folded, false);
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
