/**
 * `<Story>` read from its two tables: the first is the steps (step, who, what
 * happens), the second the cases (case, path, in short). Columns are read by
 * their place, never by their heading, so the page's language does not matter.
 * The reader's drawing (`story-view.ts`) and the lint (`lint-story.ts`) both
 * read a story through {@link readStory}, so a closed `<Story>` with each tag
 * on a line of its own has a drawing exactly when the lint has nothing to say
 * about it. An unclosed one is text, with its tables under it: no drawing, and
 * no word from the lint.
 */

import { codeSpanContent, lineCodeSpanRanges } from "./code-spans.ts";
import { isBlankOrCommentBlock } from "./decision-views.ts";
import { scanInlineComponents, type Block, type TableBlock } from "./markdown-ast.ts";
import { layoutStory, STORY_MAX, STORY_SMALL_PX, STORY_WIDTH, storyWordMax, type StoryCase, type StoryLayout, type StoryProblem, type StoryStep } from "./story-layout.ts";
import { HEAD_SEMIBOLD as BOLD, printedLength, textWidthPx } from "./system-map-view.ts";

/** Most letters in a case's «In short», and in all the cases' names together. */
const STORY_SHORT_MAX = 90;
const STORY_NAMES_MAX = 75;
/** A case button's border and padding on both sides, and the space between two. */
export const STORY_BUTTON_X = 18;
export const STORY_BUTTON_GAP = 6;
/** Font sizes tried, biggest first: the buttons and «In short» are one line each. */
const NAME_SIZES = [13, 12, 11];
const SHORT_SIZES = [14, 13, 12, 11];
/** Code and a pill in «In short», as `storyCss` draws them: the font size as a
 *  part of the line's (never under {@link STORY_SMALL_PX}), and px on the sides. */
export const STORY_CODE = { em: 0.85, x: 4 };
export const STORY_PILL = { em: 0.75, pad: 6, gap: 6 };
/** One character of a monospace font, on the wide side (Menlo and DejaVu Sans Mono are 0.602em). */
const MONO_EM = 0.61;

export interface Story {
  /** `says` and `short` are the cells as written, inline markdown. */
  steps: (StoryStep & { says: string })[];
  cases: (StoryCase & { short: string })[];
  layout: StoryLayout;
  /** Font sizes at which every button and every «In short» is one line. */
  namePx: number;
  shortPx: number;
  /** Where the two tables stand among the block's children. */
  at: [first: number, last: number];
  tables: [TableBlock, TableBlock];
}

/** Why a story has no drawing, in words its writer can act on. */
interface StoryFault {
  message: string;
  /** The row at fault, 0-based under the header, and its table. */
  table?: TableBlock;
  row?: number;
}

const COLUMNS = { steps: ["step", "who", "what happens"], cases: ["case", "path", "in short"] } as const;
/** Characters that show nothing inside a line. At its end U+00AD draws a hyphen
 *  and U+200B allows a break; U+2060 and U+FEFF forbid one. Two names that differ
 *  only in these read alike. U+200C and U+200D change how letters join, so they stay. */
const UNSEEN = /[\u00AD\u200B\u2060\uFEFF]/g;
/** `s` without them, and the spaces they stood between as one. */
const withoutUnseen = (s: string) => s.replace(UNSEEN, "").replace(/\s+/g, " ").normalize("NFC");
/** The steps a path's text names. */
const pathSteps = (cell: string) => cell.split("→").map((s) => s.trim());

/**
 * The story in a `<Story>` body, or everything that keeps it from being drawn.
 * `text` is a cell as the text the reader prints, its wikilinks as their text.
 */
export function readStory(children: readonly Block[], text: (raw: string) => string): Story | { faults: StoryFault[] } {
  // U+FEFF counts as a space in JavaScript, and `text` makes one of it.
  const print = (raw: string) => withoutUnseen(text(raw.replaceAll("\uFEFF", "\u2060"))).trim();
  const tables = children.filter((b): b is TableBlock => b.type === "table");
  const [steps, cases] = tables;
  if (!steps || !cases || tables.length > 2) return { faults: [{ message: `needs two tables, first the steps and then the cases, and it has ${tables.length || "none"}${tables.length === 1 ? ": part the two with a blank line, and give each at least one row under its heading" : ""}` }] };
  if (areSwapped(steps, cases, print)) return { faults: [{ message: "has its two tables in the wrong order: the steps come first, then the cases", table: steps }] };
  const at: Story["at"] = [children.indexOf(steps), children.indexOf(cases)];
  const faults: StoryFault[] = [];
  if (!children.slice(at[0] + 1, at[1]).every(isBlankOrCommentBlock)) faults.push({ message: "has text between its two tables: put it before the first table or after the second", table: cases });
  faults.push(...tableFaults(steps, "steps", print), ...tableFaults(cases, "cases", print));
  if (faults.length) return { faults };

  const readSteps = steps.rows.map((r) => ({ name: print(r[0]!), who: print(r[1]!), says: r[2]! }));
  const readCases = cases.rows.map((r) => ({ name: print(r[0]!), path: pathSteps(print(r[1]!)), short: r[2]! }));
  readSteps.forEach((s, row) => {
    if (s.name.includes("→")) faults.push({ message: `the step «${s.name}» has an arrow in its name, and an arrow parts two steps in a path: write it in words`, table: steps, row });
  });
  readCases.forEach((c, row) => {
    if (readCases.findIndex((o) => o.name === c.name) !== row) faults.push({ message: `two cases are called «${c.name}»: give each its own name`, table: cases, row });
    if (c.path.includes("")) faults.push({ message: `the path of «${c.name}» has an arrow with no step on one side of it`, table: cases, row });
    const n = printedLength(print(c.short));
    if (n > STORY_SHORT_MAX) faults.push({ message: `the last cell of «${c.name}» has ${n} characters, and at most ${STORY_SHORT_MAX} fit on its line above the drawing`, table: cases, row });
  });
  const total = readCases.reduce((sum, c) => sum + printedLength(c.name), 0);
  if (total > STORY_NAMES_MAX) faults.push({ message: `the case names have ${total} characters together, and at most ${STORY_NAMES_MAX} fit on the line of buttons`, table: cases });
  if (faults.length) return { faults };

  const layout = layoutStory({ steps: readSteps, cases: readCases });
  if ("problems" in layout) return { faults: layoutFaults(layout.problems, steps, readSteps, cases, readCases) };

  const names = readCases.map((c) => c.name);
  const namePx = NAME_SIZES.find((px) => names.reduce((w, n) => w + textWidthPx(n, px) + STORY_BUTTON_X, 0) + (names.length - 1) * STORY_BUTTON_GAP <= STORY_WIDTH);
  const shortWidth = (raw: string, px: number) => shortWidthPx(raw, print(raw), px);
  const shortPx = SHORT_SIZES.find((px) => readCases.every((c) => shortWidth(c.short, px) <= STORY_WIDTH));
  if (!namePx) faults.push({ message: "the case names are too wide together for the line of buttons: shorten some, or use fewer capital letters", table: cases });
  if (!shortPx) {
    const row = readCases.findIndex((c) => shortWidth(c.short, SHORT_SIZES.at(-1)!) > STORY_WIDTH);
    faults.push({ message: `the last cell of «${names[row]}» is too wide for its line above the drawing: shorten it, or use fewer capital letters`, table: cases, row });
  }
  if (!namePx || !shortPx) return { faults };
  return { steps: readSteps, cases: readCases, layout, namePx, shortPx, at, tables: [steps, cases] };
}

/** The estimated width of an «In short»: `printed`, its text, with each code
 *  span and pill of `raw` at its own size and with its padding. */
function shortWidthPx(raw: string, printed: string, px: number): number {
  const text = (s: string) => textWidthPx(s, px) * (/\*\*|__|<Verdict/.test(raw) ? BOLD : 1);
  const size = (em: number) => Math.max(STORY_SMALL_PX, em * px);
  let width = text(printed);
  let shielded = raw;
  for (const r of lineCodeSpanRanges(raw)) {
    const code = withoutUnseen(codeSpanContent(raw, r));
    width += Math.max(textWidthPx(code, size(STORY_CODE.em)), printedLength(code) * MONO_EM * size(STORY_CODE.em)) + STORY_CODE.x - text(code);
    // A component's tag in code is text.
    shielded = shielded.slice(0, r.start) + "x".repeat(r.end - r.start) + shielded.slice(r.end);
  }
  for (const c of scanInlineComponents(shielded)) {
    if (c.kind !== "component" || c.name !== "Pill") continue;
    const pill = withoutUnseen(c.text);
    width += textWidthPx(pill, size(STORY_PILL.em)) * BOLD + 2 * (STORY_PILL.pad + 1) + STORY_PILL.gap - text(pill);
  }
  return width;
}

/** Whether the cases stand first: every path in the first table leads to rows of
 *  the second, and not every one in the second to rows of the first, which reads
 *  right as it stands. Swapped tables with a misspelt step or a wrong separator
 *  are not known as swapped: they get the ordinary faults. A right story with
 *  such a path is taken for swapped if every name in «who» is a case's. */
function areSwapped(first: TableBlock, second: TableBlock, print: (raw: string) => string): boolean {
  const leads = (from: TableBlock, to: TableBlock) => {
    const names = to.rows.map((r) => print(r[0] ?? ""));
    return from.rows.length > 0 && from.rows.every((r) => pathSteps(print(r[1] ?? "")).every((s) => s !== "" && names.includes(s)));
  };
  return leads(first, second) && !leads(second, first);
}

/** What keeps a table's rows from being read: its number of columns or cells, or an empty cell. */
function tableFaults(table: TableBlock, kind: keyof typeof COLUMNS, print: (raw: string) => string): StoryFault[] {
  const columns = COLUMNS[kind];
  const which = kind === "steps" ? "the first table, the steps," : "the second table, the cases,";
  if (table.headers.length !== 3) return [{ message: `${which} has ${table.headers.length} column${table.headers.length === 1 ? "" : "s"}, and it needs three: ${columns.join(", ")}`, table }];
  if (table.rows.length === 0) return [{ message: `${which} has no rows`, table }];
  return table.rows.flatMap((r, row): StoryFault[] => {
    const where = `row ${row + 1} of ${which.replace(/,$/, "")}`;
    if (r.length !== 3) return [{ message: `${where}, has ${r.length === 1 ? "1 cell" : `${r.length} cells`}, and it needs three (a | inside a cell starts a new one)`, table, row }];
    return columns.flatMap((c, i) => (print(r[i]!) === "" ? [{ message: `${where}, has nothing in its column ${i + 1}, ${c}`, table, row }] : []));
  });
}

/** The layout's problems in words, each on the row or rows it is about. */
function layoutFaults(problems: readonly StoryProblem[], stepTable: TableBlock, steps: readonly StoryStep[], caseTable: TableBlock, cases: readonly StoryCase[]): StoryFault[] {
  const inSteps = (message: string, is: (s: StoryStep) => boolean): StoryFault => ({ message, table: stepTable, row: steps.findIndex(is) });
  /** One fault per case it is true of. */
  const perCase = (is: (c: StoryCase) => boolean, message: (c: StoryCase) => string): StoryFault[] =>
    cases.flatMap((c, row) => (is(c) ? [{ message: message(c), table: caseTable, row }] : []));
  // A path that is not read may hold the step it seems to leave out.
  const unread = problems.some((p) => p.code === "unknown-step");
  const all = problems.filter((p) => !(unread && p.code === "unused-step")).flatMap(({ code, subject }): StoryFault[] => {
    switch (code) {
      case "empty":
        return [{ message: `has no ${subject}` }];
      case "too-many-steps":
        return [{ message: `has ${subject} steps, and at most ${STORY_MAX.steps} fit: join two that always follow each other`, table: stepTable }];
      case "too-many-cases":
        return [{ message: `has ${subject} cases, and at most ${STORY_MAX.cases} fit`, table: caseTable }];
      case "too-many-lanes":
        return [{ message: `needs ${subject} rows in the drawing, and at most ${STORY_MAX.lanes} fit: each name in the second column takes one, and two steps of one name that stand at the same point take one more`, table: stepTable }];
      case "duplicate-step":
        return [{ message: `two steps are called «${subject}»: give each its own name`, table: stepTable, row: steps.findLastIndex((s) => s.name === subject) }];
      case "unknown-step":
        return perCase((c) => c.path.includes(subject), (c) => `the path of «${c.name}» names «${subject}», which is no step in the first table: write the step's name letter for letter, with → between two steps`);
      case "repeated-step":
        return perCase((c) => c.path.indexOf(subject) !== c.path.lastIndexOf(subject), (c) => `the path of «${c.name}» goes through «${subject}» more than once`);
      case "unused-step":
        return [inSteps(`no case goes through the step «${subject}»: add it to a path or take it out`, (s) => s.name === subject)];
      case "cycle":
        return [{ message: `the paths go in a circle, ${circle(cases).join(" → ")}, so the steps have no order: every case must take the steps they share in the same order`, table: caseTable }];
      case "long-word":
        return [inSteps(`the word «${subject}» in a step's name is too long for its box: at most ${storyWordMax(5)} letters with up to five steps after each other, ${storyWordMax(6)} with six, ${storyWordMax(7)} with seven and ${storyWordMax(8)} with eight`, (s) => s.name.split(/\s+/).includes(subject))];
      case "name-too-wide":
        return [inSteps(`the name «${subject}» in the second column is wider than the drawing`, (s) => s.who === subject)];
      case "step-too-wide":
        return [inSteps(`the step's name «${subject}» is too wide for the drawing, even on two lines: shorten it`, (s) => s.name === subject)];
      case "names-too-wide-together":
        return [{ message: `the step names are too wide together: shorten some of ${subject}`, table: stepTable }];
      default: {
        const other: never = code;
        return other;
      }
    }
  });
  return all.filter((f, i) => all.findIndex((o) => o.message === f.message) === i);
}

/** Steps that lead back to the first of them, over every case's path. */
function circle(cases: readonly StoryCase[]): string[] {
  const next = new Map<string, Set<string>>();
  for (const c of cases) c.path.slice(1).forEach((to, i) => next.set(c.path[i]!, (next.get(c.path[i]!) ?? new Set()).add(to)));
  const walk = (seen: string[]): string[] | null => {
    for (const to of next.get(seen.at(-1)!) ?? []) {
      if (seen.includes(to)) return [...seen.slice(seen.indexOf(to)), to];
      const found = walk([...seen, to]);
      if (found) return found;
    }
    return null;
  };
  for (const from of next.keys()) {
    const found = walk([from]);
    if (found) return found;
  }
  return [];
}
