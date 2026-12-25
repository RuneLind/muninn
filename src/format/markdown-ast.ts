/**
 * Block-level markdown lexer shared by all platform formatters.
 *
 * Each platform (web HTML, telegram HTML, slack mrkdwn) walks the same
 * `Block[]` and emits its target output. The lexer detects code blocks,
 * horizontal rules, headings, blockquotes, lists, and tables; everything
 * else lands in `text` blocks that the platform renders with its own
 * inline rules (bold, italic, strike, links, inline code).
 *
 * Inline content is preserved as raw strings — platforms differ enough on
 * inline rendering (Slack converts HTML tags, Telegram has a tag whitelist,
 * web HTML-escapes everything) that a shared inline AST would force every
 * platform through unwanted abstractions.
 */

import { lineCodeSpanRanges } from "./code-spans.ts";
import { nextNeedle } from "./linear-scan.ts";
import {
  COMPONENT_ATTRS,
  COMPONENT_NAMES,
  INLINE_COMPONENT_NAMES,
  LANE_KINDS,
  SELF_CLOSING_ALLOWED,
  normalizeCalloutTone,
  normalizeFactVerdict,
  normalizeLaneKind,
  normalizeMeterTone,
  normalizePillTone,
  normalizeVerdictValue,
  parseLaneSince,
  parseMeterAttrs,
  parseResolvedDate,
  type ComponentName,
  type FactVerdict,
  type InlineComponentName,
  type LaneKind,
} from "./component-spec.ts";
import { ordinals } from "./block-renderer.ts";
import { observingComponentTags, reportComponentTag, type ObservedComponentTag } from "./component-observer.ts";
import { laneDefaultLabel, normalizeRoleKey, roleLaneLabel } from "./lane-roles.ts";
import type { QuestionLanguage } from "./question-labels.ts";

export {
  COMPONENT_NAMES,
  INLINE_COMPONENT_NAMES,
  LANE_KINDS,
  normalizeCalloutTone,
  normalizeFactVerdict,
  normalizeLaneKind,
  normalizeMeterTone,
  normalizePillTone,
  normalizeVerdictValue,
  parseLaneSince,
  parseMeterAttrs,
  parseResolvedDate,
};
export type { ComponentName, FactVerdict, InlineComponentName, LaneKind };
export { observeComponentTags, type ObservedComponentTag } from "./component-observer.ts";

export type Block =
  | CodeBlock
  | { type: "hr" }
  | { type: "heading"; level: number; content: string }
  | { type: "blockquote"; lines: string[] }
  | UlBlock
  | OlBlock
  | TableBlock
  | ComponentBlock
  | TextBlock;

/** A run of lines no other block claimed, blank lines included. The reader
 *  prints its lines joined by `\n`, so a blank line inside it ends one visible
 *  paragraph and starts the next. */
export interface TextBlock {
  type: "text";
  lines: string[];
}

/** `line` is the 0-based line of the header row in the text `parseBlocks` was
 *  given, as {@link ComponentBlock}'s is: a line linter skips the header row the
 *  reader renders as column labels by asking the parser, not by re-deciding
 *  where a table starts. */
export interface TableBlock {
  type: "table";
  headers: string[];
  rows: string[][];
  line?: number;
}

/** `line` is the 0-based line of the opening tag in the text `parseBlocks` was
 *  given, so a caller can name the tag's line from the block it walks. */
export interface ComponentBlock {
  type: "component";
  name: ComponentName;
  attrs: Record<string, string>;
  children: Block[];
  line?: number;
}

export interface CodeBlock {
  type: "code_block";
  lang: string;
  code: string;
}

/**
 * A list. `items[k]` is one item's text; a continuation line joins it after a
 * `\n`. `nested[k]` holds what sits under `items[k]` in source order: child
 * lists (one per run of a marker kind, so `- b` then `1. c` is two), fenced
 * code, and further paragraphs of the item. Absent when no item has any. `loose` is set when a blank line separated
 * two items, or an item from its nested content; the text platforms then keep a
 * blank line between items.
 */
export interface UlBlock {
  type: "ul";
  items: string[];
  nested?: (ListChild[] | undefined)[];
  loose?: true;
}
export interface OlBlock {
  type: "ol";
  items: string[];
  start: number;
  /** `values[k]` is `items[k]`'s source number where it does not count on from
   *  the item before (HTML's `<li value>`); later items count on from it. Set
   *  only on an item that does not directly follow the previous item's line —
   *  after a blank line, a continuation or nested content — which is where the
   *  parser used to split the list and restart at the source number. */
  values?: (number | undefined)[];
  nested?: (ListChild[] | undefined)[];
  loose?: true;
}
export type ListBlock = UlBlock | OlBlock;
/** A further paragraph of a list item: a non-item line indented to the item's
 *  content column after a blank line or a fence in the item. `text` joins its
 *  lines with `\n`, as an item's text does. */
export interface ListParagraph {
  type: "paragraph";
  text: string;
}
export type ListChild = ListBlock | CodeBlock | ListParagraph;

/** Each list's item source lines: `[k]` holds the 0-based lines, in the text
 *  `parseBlocks` was given, whose text `items[k]` joins (the item line and its
 *  continuation lines; nested content is not the item's text). A side table,
 *  not a field, so the AST and everything that compares it stay as they were. */
const LIST_ITEM_LINES = new WeakMap<ListBlock, number[][]>();

/** The source lines of each of `list`'s items ({@link LIST_ITEM_LINES}), or
 *  undefined for a list `parseBlocks` did not make. */
export function listItemLines(list: ListBlock): readonly (readonly number[])[] | undefined {
  return LIST_ITEM_LINES.get(list);
}

/** The source lines of a text block or an item paragraph, by the same
 *  convention as {@link LIST_ITEM_LINES}: `[k]` is the line `lines[k]` (a text
 *  block) or the `k`th line of `text` (an item paragraph) came from. */
const PARAGRAPH_LINES = new WeakMap<TextBlock | ListParagraph, number[]>();

/** The source lines of a text block or an item paragraph `parseBlocks` made
 *  ({@link PARAGRAPH_LINES}), or undefined for one it did not make. */
export function paragraphLines(block: TextBlock | ListParagraph): readonly number[] | undefined {
  return PARAGRAPH_LINES.get(block);
}

/** The 0-based source line of each heading `parseBlocks` made, by the same
 *  side-table convention as {@link LIST_ITEM_LINES}: the Walk-me-through route
 *  cuts a section out of the source at these lines. */
const HEADING_LINES = new WeakMap<Block, number>();

/** The source line of a heading block `parseBlocks` made, or undefined. */
export function headingLine(block: Block): number | undefined {
  return HEADING_LINES.get(block);
}

/** The 0-based source lines of each quote `parseBlocks` made, one per
 *  entry of its `lines`, by the same side-table convention. */
const QUOTE_LINES = new WeakMap<Block, number[]>();

/** The source lines of a quote block `parseBlocks` made, or undefined. */
export function quoteLines(block: Block): readonly number[] | undefined {
  return QUOTE_LINES.get(block);
}

function noteParagraphLine(block: TextBlock | ListParagraph, line: number | undefined): void {
  if (line === undefined) return;
  const all = PARAGRAPH_LINES.get(block) ?? [];
  PARAGRAPH_LINES.set(block, all);
  all.push(line);
}

function noteItemLine(list: ListBlock, line: number | undefined): void {
  if (line === undefined) return;
  const all = LIST_ITEM_LINES.get(list) ?? [];
  LIST_ITEM_LINES.set(list, all);
  const k = list.items.length - 1;
  (all[k] ??= []).push(line);
}

// ── Component blocks ────────────────────────────────────────────────────────
// A small, whitelisted vocabulary of presentational block components shared with
// mimir's MDX explainer set (`scripts/mdx-explainer/components.tsx`). A
// line-anchored `<Name …>`/`</Name>` (or self-closing `<Name …/>`) opens a
// component whose body is parsed recursively as blocks. Tags outside the
// whitelist are NOT components — they fall through to `text` and get escaped by
// the platform renderer, exactly as before this variant existed.

// The vocabulary itself — names, attributes, which may self-close or appear
// inline, and each attribute's parser — is `COMPONENT_SPEC` in
// `component-spec.ts`, which derives the constants this file reads from it.
const COMPONENT_NAME_SET: ReadonlySet<string> = new Set(COMPONENT_NAMES);

/** Max nesting of component blocks. Bodies are parsed as blocks only while the
 *  current depth is below this; at the cap, inner tags degrade to plain text.
 *
 *  3, not 2, since `Fold`: a fold wrapping a section costs every component in it
 *  one level, so at 2 a `<CodeTabs><Tab>` inside a fold would render as a
 *  fallback panel the same markup renders fine outside one. The cap exists for
 *  the chat's per-delta re-render, so the extra level was measured rather than
 *  assumed (`scripts/bench-component-depth.ts`, a plan-shaped page replayed as
 *  200 growing prefixes): the two caps land within a few percent of each other
 *  and the SIGN flips between replays, at ~0.1–0.25 ms per delta either way.
 *  Measured 2026-09-07 — no direction is claimed, because none held up. */
const MAX_COMPONENT_DEPTH = 3;

/**
 * Where a body sits relative to a `<NextMoves>` block: 0 — no block on the
 * path; 1 — directly in a block's body, where its `<Lane>`s are; 2 — inside a
 * lane, or anywhere deeper once a block is on the path.
 *
 * The `<NextMoves>`/`<Lane>` pair costs NO depth level, once per path: it is
 * one structure spelled as two tags, and charging it two levels made
 * `<Fold><Historic><NextMoves><Lane>` (and a `<Callout>` inside a lane under one
 * `<Fold>`) degrade to plain text. A second `<NextMoves>` on the path is not a
 * block at all (`tryParseComponent`), so the free pair cannot repeat and the cap
 * still bounds the parse.
 */
type NextMovesNesting = 0 | 1 | 2;

function childNesting(name: ComponentName, depth: number, nm: NextMovesNesting): { depth: number; nm: NextMovesNesting } {
  if (name === "NextMoves" && nm === 0) return { depth, nm: 1 };
  if (name === "Lane" && nm === 1) return { depth, nm: 2 };
  return { depth: depth + 1, nm: nm === 0 ? 0 : 2 };
}

// Anchored to the start of a (trimmed) line and gated on a leading `<`, so the
// common case (a line not starting with `<`) fails the match cheaply — the
// parser runs on every chat delta re-render, so this stays single-pass.
// Exported for the wiki linter, which locates a block's tag line by the same shape.
export const COMPONENT_OPEN_RE = /^<([A-Za-z][A-Za-z0-9]*)((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*(\/?)>(.*)$/;
/**
 * One double-quoted attribute of a component tag. **Global, so every caller
 * resets `lastIndex` before its own scan** — exported anyway, because the wiki
 * store's embed scan (`extractEmbedTargets`) has to read a tag's attributes
 * exactly as {@link parseAttrs} does: a second copy of this pattern is how the
 * scan comes to accept an attribute shape the parser drops, and then pairs a
 * page the reader only ever sees as a fallback line.
 */
export const ATTR_RE = /([A-Za-z][\w-]*)="([^"]*)"/g;

/**
 * Regex SOURCE (not a compiled regex — callers pick their own flags/anchors) for
 * ANY whitelisted component tag: opening, closing, or self-closing, with its
 * attributes. This is the ONE place the tag shape lives; `src/wiki/similar.ts`
 * (query stripping) and `src/wiki/integrate-edits.ts` (exclusion-zone masking)
 * both derive from it rather than hand-rolling a third variant that drifts.
 *
 * Attributes are matched loosely (`[^>]*`) on purpose. This variant is NOT
 * given the single-line one's quote awareness below — not because that would
 * run away (measured: the loose tail already matches across lines up to the next
 * `>`, and the single-line tail ported here matches nothing on an unclosed
 * quote), but because its consumers (`similar.ts`, `store.ts`) strip tags for
 * search text where over-matching is harmless, and narrowing it is a separate
 * change with its own corpus sweep. {@link COMPONENT_OPEN_RE} requires
 * DOUBLE-QUOTED attrs because it also has to parse them; a masker only has to
 * find the tag's extent, and a stricter pattern would half-match
 * `<Callout tone={x}>` — masking the name but leaving `tone={x}>` editable prose,
 * which is exactly the corruption the mask exists to prevent.
 */
export const COMPONENT_TAG_SOURCE = componentTagSource("[^>]*");

/**
 * The single-line attribute tail: either a whole double-quoted value (which may
 * contain `>`, since {@link COMPONENT_OPEN_RE} admits any non-`"` there) or one
 * ordinary character that is neither `>`, `"` nor a newline.
 *
 * A plain `[^>\n]*` stopped at the first `>` whatever quoted it, so
 * `<Fold title="Before > after">` zoned only `<Fold title="Before >` and left
 * ` after">` as editable prose — an accepted edit could rewrite it and break the
 * tag. A line whose quote is never closed now fails the match entirely, which is
 * correct: it is not a component tag either, so it renders as escaped text and is
 * ordinary prose. The two branches are disjoint on their first character, so the
 * alternation cannot backtrack quadratically.
 */
const SINGLE_LINE_ATTR_TAIL = '(?:"[^"\\n]*"|[^>"\\n])*';

/**
 * Single-line variant of {@link COMPONENT_TAG_SOURCE}: the attribute tail may not
 * cross a newline. Required by any masker that must not let a MALFORMED tag (an
 * opening tag whose `>` is missing on its own line) swallow the prose below it up
 * to the next `>` anywhere in the document — `src/wiki/integrate-edits.ts` zones
 * whatever this matches, so a runaway match would silently mark editable prose
 * (and even a blockquote marker) uneditable.
 */
export const COMPONENT_TAG_SOURCE_SINGLE_LINE = componentTagSource(SINGLE_LINE_ATTR_TAIL);

/**
 * {@link COMPONENT_TAG_SOURCE_SINGLE_LINE} narrowed to a SUBSET of the
 * vocabulary. Exported so a caller that must exclude some names still derives
 * the TAG SHAPE from here rather than hand-rolling a fourth variant that drifts
 * — `src/wiki/integrate-edits.ts` builds its "did a person author a component on
 * this page?" probe from every name but the two the fact-check path writes.
 */
export function componentTagSourceSingleLine(names: readonly ComponentName[]): string {
  return componentTagSource(SINGLE_LINE_ATTR_TAIL, names);
}

function componentTagSource(attrTail: string, names: readonly string[] = COMPONENT_NAMES): string {
  return `</?(?:${names.join("|")})\\b${attrTail}>`;
}

/** The `✓ <date> · <title>` line a resolved `Callout` gets on the surfaces with
 *  no `<details>` (Slack, Telegram, email). The title is trimmed, and a blank one
 *  drops the separator. `formatTitle` receives the trimmed title and returns it
 *  escaped/styled for the target; without it the result is unescaped text. */
export function resolvedLeadText(
  resolved: string,
  title: string | undefined,
  formatTitle: (title: string) => string = (t) => t,
): string {
  const t = title?.trim();
  return `✓ ${resolved}${t ? ` · ${formatTitle(t)}` : ""}`;
}

/** The `(historic: <since> — <note>)` lead line a `Historic` block gets on the
 *  surfaces with no CSS to dim it (Slack, Telegram, email). Unescaped: each
 *  formatter escapes it for its own target. */
export function historicLeadText(attrs: Record<string, string>): string {
  const since = attrs.since?.trim();
  const note = attrs.note?.trim();
  return `(historic${since ? `: ${since}` : ""}${note ? ` — ${note}` : ""})`;
}

// ── NextMoves / Lane ────────────────────────────────────────────────────────

/** The label a lane shows when it carries neither `role` nor `who`, on every
 *  surface that knows no wiki (chat, Slack, Telegram, email) and on an English
 *  wiki. The reader words it in a Norwegian wiki's language
 *  (`laneDefaultLabel`). */
export const LANE_DEFAULT_LABEL: Record<LaneKind, string> = {
  you: "You",
  waiting: "Waiting",
  draft: "Draft, not sent",
  blocked: "Blocked",
};

/** One lane of a `NextMoves` block, as every surface reads it. */
export interface NextMovesLane {
  kind: LaneKind;
  /** False when the source `kind` was unknown or missing (read as `waiting`). */
  known: boolean;
  /** The label every surface shows (D15): from `role` when the lane has one
   *  (`roleLaneLabel`, in the wiki's language), else `who`, trimmed, else the
   *  kind's default. Unescaped. */
  label: string;
  /** `who` as authored (trimmed), or null when the lane has none. */
  who: string | null;
  /** `role` as a role key (`normalizeRoleKey`: trimmed, lower-cased), or null
   *  when the lane has none or it is not a key. */
  role: string | null;
  /** `since` as a `YYYY-MM-DD` calendar day (an ISO value, or the house
   *  `DD.MM.YYYY` normalised), else null. */
  since: string | null;
  /** `since` exactly as written (trimmed) when it is set but NOT a date — shown
   *  as given, with no age, so a typo never silently disappears. Else null. */
  sinceRaw: string | null;
  /** The lane's OPEN steps, each one's text with any `[ ]` marker stripped, in
   *  source order: every top-level list item that is not `[x]`, every
   *  unchecked top-level row of a `<Checklist>` directly in the lane, and every
   *  unchecked step of a `<RunChecklist>` (`runChecklistSteps`). Prose, a
   *  table or a callout is not a step — a lane holding only those counts 0 —
   *  and neither is an empty item. */
  items: string[];
  children: Block[];
}

/** The open steps of a lane's body (see `NextMovesLane.items`). */
function laneSteps(children: Block[]): string[] {
  const items: string[] = [];
  // An empty item (`- [ ]` with nothing after it) is no step to take.
  const push = (text: string) => {
    if (text.trim() !== "") items.push(text);
  };
  for (const b of children) {
    if (b.type === "ul" || b.type === "ol") {
      for (const item of b.items) {
        const m = CHECKLIST_MARK_RE.exec(item);
        if (!m) push(item);
        else if (m[1] === " ") push(m[2]!);
      }
    } else if (b.type === "component" && b.name === "Checklist") {
      for (const row of parseChecklist(b.children)) if (!row.checked) push(row.text);
    } else if (b.type === "component" && b.name === "RunChecklist") {
      // The header's own steps: an empty one with entries under it counts.
      for (const row of runChecklistSteps(b.children)) if (!row.checked) items.push(row.text);
    }
  }
  return items;
}

/** One lane as every surface reads it. `language` is the wiki's: it words a
 *  role lane's label («Venter på fag») and the default label of a lane with
 *  neither `role` nor `who` («Du»); a surface that knows no wiki reads `en`. */
export function laneFromAttrs(
  attrs: Record<string, string>,
  children: Block[],
  language?: QuestionLanguage,
): NextMovesLane {
  const { kind, known } = normalizeLaneKind(attrs.kind);
  const who = attrs.who?.trim() || null;
  const role = normalizeRoleKey(attrs.role);
  // A lane with no `role=` keeps its `who` label (D16).
  const label = role
    ? roleLaneLabel(kind, role, language)
    : (who ?? laneDefaultLabel(kind, language) ?? LANE_DEFAULT_LABEL[kind]);
  const since = parseLaneSince(attrs.since);
  const sinceRaw = since === null && attrs.since?.trim() ? attrs.since.trim() : null;
  return { kind, known, label, who, role, since, sinceRaw, items: laneSteps(children), children };
}

/** Does a lane list carry a task marker? The web renders such a list with the
 *  checklist marks instead of a literal `[x]`. */
export function isTaskList(list: ListBlock): boolean {
  return list.items.some((item) => CHECKLIST_MARK_RE.test(item));
}

/** A lane task list's rows. A top-level item with no marker is a plain row (an
 *  ordinary list item), not a todo: the `<Checklist>` rule for nested rows. */
export function taskListRows(list: ListBlock): ChecklistRow[] {
  return checklistRows(list, false);
}

/** The `Lane` blocks directly inside a `NextMoves` body, in source order. */
export function nextMovesLanes(children: Block[], language?: QuestionLanguage): NextMovesLane[] {
  const out: NextMovesLane[] = [];
  for (const b of children) {
    if (b.type === "component" && b.name === "Lane") out.push(laneFromAttrs(b.attrs, b.children, language));
  }
  return out;
}

/**
 * Is this block a SETTLED section — a `<Historic>` or a resolved `<Callout>`?
 * A `<NextMoves>` inside one still renders, but its steps are history and count
 * nowhere: not in the index (`src/wiki/next-moves.ts`), not in the reader's
 * pills. The reader's twin is `SETTLED_SECTION_SELECTOR` in
 * `wiki-report-blocks.ts`, matched against the markup the web renderer gives
 * these two blocks.
 */
export function isSettledSection(b: Block): boolean {
  return b.type === "component" && (b.name === "Historic" || (b.name === "Callout" && parseResolvedDate(b.attrs.resolved) !== null));
}

/** Every lane of every `<NextMoves>` block that COUNTS in `blocks`, at any
 *  depth: not quoted in code (the parser's rule) and not inside a settled
 *  section ({@link isSettledSection}). `found` is whether any block was seen at
 *  all, counted or not. The one walk the index and the board read. */
export function countedNextMovesLanes(
  blocks: Block[],
  language?: QuestionLanguage,
): { lanes: NextMovesLane[]; found: boolean } {
  const lanes: NextMovesLane[] = [];
  let found = false;
  const walk = (bs: Block[], settled: boolean) => {
    for (const b of bs) {
      if (b.type !== "component") continue;
      if (b.name === "NextMoves") {
        found = true;
        if (!settled) lanes.push(...nextMovesLanes(b.children, language));
        continue;
      }
      walk(b.children, settled || isSettledSection(b));
    }
  };
  walk(blocks, false);
  return { lanes, found };
}

/** `<label> — since <date>`: a lane's lead line on the surfaces with no grid
 *  (Slack, Telegram, email, a stray `Lane` on the web). `formatLabel` gets the
 *  label and returns it escaped/styled for the target; `escapeText` escapes the
 *  `since` text, which is free text when it is not a date. */
export function laneLeadText(
  lane: Pick<NextMovesLane, "label" | "since" | "sinceRaw">,
  formatLabel: (label: string) => string = (l) => l,
  escapeText: (text: string) => string = (t) => t,
): string {
  const since = lane.since ?? lane.sinceRaw;
  return `${formatLabel(lane.label)}${since ? ` — since ${escapeText(since)}` : ""}`;
}

/** Display vocabulary for a {@link FactVerdict} — the chip glyph and the word
 *  used in tooltips, the appendix summary strip and every plain-text fallback. */
export const FACT_VERDICT_MARK: Record<FactVerdict, string> = {
  ok: "✓",
  warn: "⚠",
  bad: "✗",
  unknown: "?",
};
export const FACT_VERDICT_WORD: Record<FactVerdict, string> = {
  ok: "confirmed",
  warn: "needs care",
  bad: "corrected",
  unknown: "unverified",
};

/**
 * Wording for the `FactCheck` appendix's COUNT strip, which reads as a tally of
 * claims rather than a label on one passage. Only `unknown` differs from
 * {@link FACT_VERDICT_WORD}: "3 unverified" reads as a judgement the checker made,
 * while "3 not checked" is what actually happened (the run hit its deadline).
 */
export const FACT_COUNT_WORD: Record<FactVerdict, string> = {
  ok: "confirmed",
  warn: "needs care",
  bad: "corrected",
  unknown: "not checked",
};

/**
 * Regex SOURCE for a `Fact` tag alone (opening / closing / self-closing), the
 * newline-free attribute-tail variant for the same reason
 * {@link COMPONENT_TAG_SOURCE_SINGLE_LINE} exists.
 */
const FACT_TAG_SOURCE = `</?Fact\\b[^>\\n]*>`;
/** The OPENING tag alone — what {@link countFactWrappers} tallies. */
const FACT_OPEN_TAG_SOURCE = `<Fact\\b[^>\\n]*>`;

/**
 * ONE authority on "is this text a whole `<Fact>` wrapper?" — an opening tag at
 * the very start and a closing tag at the very end (an optional trailing newline
 * tolerated), covering both legal spellings from `factWrapperForms`.
 *
 * A bare `/^<Fact\b/` prefix test is NOT enough: prose that merely BEGINS with the
 * literal tag (a page documenting this feature, a model quoting the markup) would
 * then be classed as an annotation, forcing the apply route's mandatory-appendix
 * path — and its answer-or-400 — onto an ordinary edit.
 */
const FACT_WRAPPER_SHAPE_RE = new RegExp(
  `^${FACT_OPEN_TAG_SOURCE}[\\s\\S]*</Fact>\\r?\\n?$`,
);

/** Does `text` have the full shape of a `<Fact>` wrapper (open tag first, close tag
 *  last)? The shared predicate behind the payload-shape gates on the write path. */
export function isFactWrapperText(text: unknown): boolean {
  return typeof text === "string" && FACT_WRAPPER_SHAPE_RE.test(text);
}

/** A line whose ENTIRE content is one `Fact` tag — the legal BLOCK form emitted
 *  when a wrapped span covers a whole paragraph. Matched (and removed) with its
 *  newline: leaving the blank line behind would split the paragraph it wrapped.
 *
 *  Alternation, ONE pass: the line form is tried first at every line start (it
 *  swallows the newline), a bare tag anywhere else second. Two sequential
 *  `replace` passes would invalidate the protected-region offsets for the second.
 */
const FACT_TAG_SCAN_RE = new RegExp(
  `^[ \\t]*(?:${FACT_TAG_SOURCE})[ \\t]*\\r?\\n?|${FACT_TAG_SOURCE}`,
  "gm",
);
const FACT_OPEN_TAG_SCAN_RE = new RegExp(FACT_OPEN_TAG_SOURCE, "g");

/** A half-open `[start, end)` byte range of a body that is not prose. */
export interface ProtectedRegion {
  start: number;
  end: number;
}

const FRONTMATTER_BLOCK_RE = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

/** Push every inline code span (`` `x` ``, matched backtick runs) on one line. */
function pushInlineCodeSpans(line: string, base: number, out: ProtectedRegion[]): void {
  for (const r of lineCodeSpanRanges(line)) out.push({ start: base + r.start, end: base + r.end });
}

/**
 * The regions of a page body where a `<Fact …>` tag is CONTENT, not markup:
 * frontmatter, fenced code blocks, and inline backtick spans.
 *
 * Load-bearing, not cosmetic. The integrate apply transform WRITES the stripped
 * body back to disk, so a flat scan silently deletes the tags out of any page that
 * documents this very feature (mimir's plan page carries 26 of them) — the exact
 * corruption the strip exists to prevent on the prose side.
 *
 * Fence scanning mirrors `findExclusionZones` in `src/wiki/integrate-edits.ts`
 * (marker-matched, CommonMark closer-length rule, unterminated fence runs to EOF)
 * but stays here: `markdown-ast.ts` is the import-safe module every platform
 * formatter and the bundled reader client already depend on.
 */
function factProtectedRegions(body: string): ProtectedRegion[] {
  const fm = FRONTMATTER_BLOCK_RE.exec(body);
  const fmEnd = fm && fm.index === 0 ? fm[0].length : 0;
  const regions: ProtectedRegion[] = fmEnd > 0 ? [{ start: 0, end: fmEnd }] : [];
  regions.push(...markdownCodeRegions(body, fmEnd));
  return regions;
}

/**
 * The regions of a markdown body where text is CODE rather than prose: fenced
 * blocks (marker-matched, CommonMark closer-length rule, an unterminated fence
 * running to EOF) and inline backtick spans.
 *
 * Exported because every pass that rewrites markdown needs the same answer and a
 * second fence detector is how the two drift apart: the fact-check strip above
 * reads it, and so does the frame-quote pass in `src/summaries/visual-detail.ts`,
 * where a `![Slide …](/api/frames/…)` inside a fence is a documented example
 * rather than a picture to count, cap and copy. Offsets are into `body`, so a
 * caller that already knows a quote's index only has to ask
 * {@link inProtectedRegion}.
 *
 * `from` skips everything before that offset, which must be a LINE boundary —
 * the frontmatter block the caller has already claimed.
 */
export function markdownCodeRegions(body: string, from = 0): ProtectedRegion[] {
  const regions: ProtectedRegion[] = [];
  let offset = 0;
  let fenceStart = -1;
  let fenceMarker = "";
  let fenceRun = 0;
  for (const line of body.split("\n")) {
    const lineStart = offset;
    offset += line.length + 1;
    if (lineStart < from) continue;
    const m = /^\s*(`{3,}|~{3,})/.exec(line);
    if (m) {
      const run = m[1]!;
      const marker = run[0]!;
      if (fenceStart < 0) {
        fenceStart = lineStart;
        fenceMarker = marker;
        fenceRun = run.length;
        continue;
      }
      if (marker === fenceMarker && run.length >= fenceRun) {
        regions.push({ start: fenceStart, end: lineStart + line.length });
        fenceStart = -1;
        fenceMarker = "";
        fenceRun = 0;
      }
      continue;
    }
    // Inline code spans matter only OUTSIDE a fence (inside, the whole block is
    // already protected) — and a fence line itself can carry no code span.
    if (fenceStart < 0) pushInlineCodeSpans(line, lineStart, regions);
  }
  if (fenceStart >= 0) regions.push({ start: fenceStart, end: body.length });
  return regions;
}

/** One piece of a page's markup, as {@link markdownMarkup} reads it. */
export interface MarkupToken {
  kind: "frontmatter" | "fence" | "tag" | "sentinel";
  start: number;
  /** The token's source: the whole frontmatter block, one fence line, or one tag (a multi-line opener whole). */
  text: string;
  /** A tag's component name. */
  name?: string;
  /**
   * Where a tag stands, which decides whether the reader renders it: `lead` is
   * `line` when only white space is before it on its line (a block tag must
   * start its line: a list or quote marker or prose there leaves it literal),
   * `rest` is `line` when only white space follows it (a multi-line opener
   * owns its line), and `gap` is `inline` when no line break lies between the
   * previous tag (or the frontmatter) and this one, else `line` (an inline
   * component's tags must share a line; a blank line before a block tag
   * changes nothing the reader renders). Frontmatter and fence lines carry
   * none: the whole line is their text.
   */
  lead?: "line" | "text";
  rest?: "line" | "text";
  gap?: "inline" | "line";
}

/** Any known component's tag in the parser's own attribute grammar
 *  ({@link COMPONENT_OPEN_RE}, `INLINE_COMPONENT_OPEN_RE`): double-quoted values and
 *  white space between them, line breaks included, so a multi-line opener is
 *  one token. A failed match stops at the first character the grammar rejects,
 *  except an open quote, which runs to the next `"`. */
const MARKUP_TAG_SOURCE = `</?(${COMPONENT_NAMES.join("|")})\\b(?:\\s+[A-Za-z][\\w-]*="[^"]*")*\\s*/?>`;

/**
 * The page's markup, in source order, read as the reader renders it: the
 * frontmatter block, every fence line the reader renders ({@link readerFences}:
 * backticks, at most 3 spaces of indent, an opener with no closer stays prose)
 * and every known component tag outside frontmatter, those fences and inline
 * code spans, each with where it stands (`lead`, `rest`, `gap`). Two texts with
 * the same tokens at the same offsets have the same markup; the Discuss Apply
 * guard (`src/wiki/discuss-apply.ts`) compares a page before and after an edit
 * this way. A tag the reader prints as text (a multi-line opener, a tag after a
 * list marker) is still a token, so an edit that makes it live changes a token.
 * Linear in the body's length, apart from `readerFences`, whose
 * `extractFences` keeps a quadratic residual.
 */
export function markdownMarkup(body: string): MarkupToken[] {
  const out: MarkupToken[] = [];
  const fm = FRONTMATTER_BLOCK_RE.exec(body);
  const fmEnd = fm && fm.index === 0 ? fm[0].length : 0;
  if (fm && fmEnd > 0) out.push({ kind: "frontmatter", start: 0, text: fm[0] });
  const lines = body.slice(fmEnd).split("\n");
  const lineStart: number[] = [];
  let off = fmEnd;
  for (const l of lines) {
    lineStart.push(off);
    off += l.length + 1;
  }
  const code: ProtectedRegion[] = [];
  const fenced = new Array<boolean>(lines.length).fill(false);
  for (const f of readerFences(lines.join("\n"))) {
    for (const k of [f.opener, f.closer]) out.push({ kind: "fence", start: lineStart[k]!, text: lines[k]! });
    for (let k = f.opener; k <= f.closer; k++) fenced[k] = true;
    code.push({ start: lineStart[f.opener]!, end: lineStart[f.closer]! + lines[f.closer]!.length });
  }
  lines.forEach((l, k) => {
    if (!fenced[k]) pushInlineCodeSpans(l, lineStart[k]!, code);
  });
  code.sort((a, b) => a.start - b.start);
  let r = 0;
  let prevEnd = fmEnd;
  // One forward cursor (tags come in order), so a line of many tags stays linear:
  // the last line break and the last non-space character before it.
  let scan = fmEnd;
  let lastNl = fmEnd - 1;
  let lastInk = -1;
  const restRe = /[^\S\n]*(?:\n|$)/y;
  const re = new RegExp(MARKUP_TAG_SOURCE, "g");
  re.lastIndex = fmEnd;
  for (let m = re.exec(body); m !== null; m = re.exec(body)) {
    const at = m.index;
    while (r < code.length && code[r]!.end <= at) r++;
    if (r < code.length && code[r]!.start <= at) continue;
    for (; scan < at; scan++) {
      const c = body[scan]!;
      if (c === "\n") lastNl = scan;
      else if (!/\s/.test(c)) lastInk = scan;
    }
    const end = at + m[0].length;
    restRe.lastIndex = end;
    out.push({
      kind: "tag",
      start: at,
      text: m[0],
      name: m[1]!,
      lead: lastInk <= lastNl ? "line" : "text",
      rest: restRe.test(body) ? "line" : "text",
      gap: lastNl >= prevEnd ? "line" : "inline",
    });
    prevEnd = end;
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Whether this offset falls inside any of the regions {@link markdownCodeRegions} returned. */
export function inProtectedRegion(pos: number, regions: readonly ProtectedRegion[]): boolean {
  return regions.some((r) => pos >= r.start && pos < r.end);
}

/**
 * Drop every `<Fact …>` / `</Fact>` wrapper from a page body, keeping the wrapped
 * prose byte-for-byte.
 *
 * This is the **strip** of the fact-check annotation write path's
 * strip → resolve → splice shape, and it is what makes the write IDEMPOTENT: a
 * re-annotation resolves its anchors against a body with no wrappers in it, so
 * offsets agree with the prompt the model saw and a second run cannot nest
 * `<Fact>` inside `<Fact>`. Every consumer that reads a page body as PROSE —
 * claim extraction, the selection locator, the integrate resolver — strips first.
 *
 * BOTH forms are handled, and the block form's tag LINES are removed whole (tag
 * plus its newline). Removing only the tag would leave an empty line where the
 * opening tag stood, splitting the wrapped paragraph in two.
 *
 * ZONE-AWARE: a tag inside frontmatter, a fenced code block or an inline backtick
 * span is DOCUMENTATION and survives untouched (see {@link factProtectedRegions}).
 */
export function stripFactWrappers(body: string): string {
  // Bare-name scan, not `"<Fact"`: an orphan `</Fact>` (a hand-edit, a truncated
  // write) must still strip, and `</Fact>` does not contain `<Fact`.
  if (!body || body.indexOf("Fact") === -1) return body;
  const regions = factProtectedRegions(body);
  return body.replace(FACT_TAG_SCAN_RE, (match, offset: number) =>
    inProtectedRegion(offset, regions) ? match : "",
  );
}

/**
 * {@link stripFactWrappers} with an offset map: `map[i]` is the offset in `body`
 * of `text[i]`, so a position found in the stripped text maps back to the file.
 * Removes exactly what the strip removes (the same scan and protected regions);
 * `text` equals `stripFactWrappers(body)`, which a test pins.
 */
export function stripFactWrappersWithMap(body: string): { text: string; map: number[] } {
  const identity = (): { text: string; map: number[] } => ({ text: body, map: Array.from({ length: body.length }, (_, i) => i) });
  if (!body || body.indexOf("Fact") === -1) return identity();
  const regions = factProtectedRegions(body);
  const parts: string[] = [];
  const map: number[] = [];
  let at = 0;
  for (const m of body.matchAll(FACT_TAG_SCAN_RE)) {
    const start = m.index!;
    if (inProtectedRegion(start, regions)) continue;
    for (let i = at; i < start; i++) map.push(i);
    parts.push(body.slice(at, start));
    at = start + m[0].length;
  }
  for (let i = at; i < body.length; i++) map.push(i);
  parts.push(body.slice(at));
  return { text: parts.join(""), map };
}

/** How many `<Fact …>` OPENING tags a body carries — i.e. how many inline marks a
 *  re-annotation is about to supersede. Reported to the reviewer rather than left
 *  as a silent deletion. Counts only what {@link stripFactWrappers} would remove,
 *  so a page documenting the tag doesn't report phantom marks. */
export function countFactWrappers(body: string): number {
  if (!body || body.indexOf("<Fact") === -1) return 0;
  const regions = factProtectedRegions(body);
  let n = 0;
  for (const m of body.matchAll(FACT_OPEN_TAG_SCAN_RE)) {
    if (m.index !== undefined && !inProtectedRegion(m.index, regions)) n++;
  }
  return n;
}

/**
 * A `Fact`/claim index from an untrusted attr — a positive integer, or null.
 * Null is a legitimate outcome (an anchor whose claim number was lost), and
 * renders a verdict chip with no claim link rather than `data-fact="NaN"`.
 *
 * DIGITS-ONLY on purpose: `Number` accepts JS numeric literals, so a bare
 * `Number()` read `n="0x10"` as 16 and `n="1e2"` as 100 — a chip silently linked
 * to someone else's claim section. Only a plain decimal string is a claim index.
 */
export function factClaimIndex(value: string | undefined): number | null {
  if (!value) return null;
  const raw = value.trim();
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n < 1000 ? n : null;
}

/**
 * The claim number in a `FactCheck` appendix heading (`### ✅ Claim 4/8 — …`), or
 * null when the heading is not a claim heading.
 *
 * Deliberately LOOSER than `CLAIM_HEADING_RE` in
 * `src/wiki/core/wiki-integrate.ts` (which owns the strict prompt
 * contract used to derive edits): this one only decides whether to open a
 * `<section id="fc-claim-N">` wrapper, so over-matching costs an unused id and
 * under-matching costs a card the client can't find. A shared strict regex would
 * mean importing a dashboard view into the platform formatter — an inverted
 * layering for no benefit.
 */
export function factClaimNumberFromHeading(content: string): number | null {
  const m = content.match(/\bClaim\s+(\d+)\s*(?:\/\s*\d+)?/i);
  return m ? factClaimIndex(m[1]) : null;
}

/**
 * First fenced code block among a component's raw children, or `null`. Shared by
 * the blocks whose body is "one fence" (Diff, FileTree, AnnotatedCode) — they
 * introspect the fence's raw source rather than its already-escaped render.
 */
export function firstCodeBlock(children: Block[]): { lang: string; code: string } | null {
  for (const c of children) {
    if (c.type === "code_block") return { lang: c.lang, code: c.code };
  }
  return null;
}

/** Classify one line of a unified diff for per-line styling. Linear, no regex:
 *  a leading `+`/`-` (but not the `+++`/`---` file headers) marks add/del; every
 *  other line — context, `@@` hunks, headers — is context. */
export function diffLineClass(line: string): "add" | "del" | "ctx" {
  if (line.startsWith("+") && !line.startsWith("+++")) return "add";
  if (line.startsWith("-") && !line.startsWith("---")) return "del";
  return "ctx";
}

const CHECKLIST_MARK_RE = /^\[([ xX])\][ \t]*([\s\S]*)$/;

/** Parse one Checklist list item's leading `[x]`/`[ ]` marker. Anchored, linear:
 *  an unmarked item is treated as unchecked with its full text. */
export function parseChecklistItem(item: string): { checked: boolean; text: string } {
  const m = item.match(CHECKLIST_MARK_RE);
  if (m) return { checked: m[1] !== " ", text: m[2]! };
  return { checked: false, text: item };
}

/** One Checklist row. A top-level row always renders a mark (an unmarked one as
 *  a todo); a NESTED row without `[ ]`/`[x]` has `plain: true` and renders as an
 *  ordinary list item. `children` is what sits under the row, in source order. */
export interface ChecklistRow {
  checked: boolean;
  text: string;
  plain?: true;
  children?: ChecklistChild[];
}
/** A list nested under a Checklist row, ordered lists keeping their numbers. */
export interface ChecklistList {
  type: "checklist";
  ordered: boolean;
  start: number;
  /** As `OlBlock.values`. */
  values?: (number | undefined)[];
  rows: ChecklistRow[];
}
export type ChecklistChild = ChecklistList | CodeBlock | ListParagraph;

/** Extract a Checklist's rows from its raw children — the first `ul` block's
 *  items, each parsed for its task marker, with nested lists and code as
 *  `children`. Empty when the body has no list. */
export function parseChecklist(children: Block[]): ChecklistRow[] {
  const ul = children.find((c) => c.type === "ul");
  if (!ul || ul.type !== "ul") return [];
  return checklistRows(ul, true);
}

/** A `RunChecklist` body in source order: every direct-child list (`ul` or
 *  `ol`) is a step list of top-level rows, an ordered one keeping its numbers;
 *  any other block stays a block, rendered in place. A row with no text and
 *  nothing under it (`- [ ]`) is dropped; the rows after it keep their source
 *  numbers. */
export type RunChecklistPart = { kind: "steps"; list: ChecklistList } | { kind: "block"; block: Block };

export function runChecklistBody(children: Block[]): RunChecklistPart[] {
  return children.map((b): RunChecklistPart => {
    if (b.type !== "ul" && b.type !== "ol") return { kind: "block", block: b };
    const all = checklistRows(b, true);
    const kept = all.flatMap((r, k) => (r.text.trim() !== "" || r.children?.length ? [k] : []));
    const rows = kept.map((k) => all[k]!);
    if (b.type === "ul") return { kind: "steps", list: { type: "checklist", ordered: false, start: 1, rows } };
    const nums = ordinals(b.start, all.length, b.values);
    const values = kept.map((k) => nums[k]!);
    return { kind: "steps", list: { type: "checklist", ordered: true, start: values[0] ?? b.start, values, rows } };
  });
}

/** A `RunChecklist`'s steps: the top-level rows of every step list. The header
 *  count and a NextMoves lane's open steps both read this. */
export function runChecklistSteps(children: Block[]): ChecklistRow[] {
  return runChecklistBody(children).flatMap((p) => (p.kind === "steps" ? p.list.rows : []));
}

function checklistRows(list: ListBlock, top: boolean): ChecklistRow[] {
  return list.items.map((item, k) => {
    const row: ChecklistRow = parseChecklistItem(item);
    if (!top && !CHECKLIST_MARK_RE.test(item)) row.plain = true;
    const nested = list.nested?.[k];
    if (nested?.length) {
      row.children = nested.map((c): ChecklistChild =>
        c.type === "code_block" || c.type === "paragraph"
          ? c
          : {
              type: "checklist",
              ordered: c.type === "ol",
              start: c.type === "ol" ? c.start : 1,
              ...(c.type === "ol" && c.values ? { values: c.values } : {}),
              rows: checklistRows(c, false),
            },
      );
    }
    return row;
  });
}

/**
 * A fenced-code DELIMITER line: up to 3 leading spaces, a run of >= 3 backticks,
 * then the rest of the line (an info string on an opener, nothing on a closer).
 *
 * The 0-3 space bound is CommonMark's, and is the same bound
 * `src/wiki/core/wiki-integrate.ts` uses in its own
 * `FENCE_SHAPE_RE`. The two agree on INDENT and disagree on MARKER: that file
 * accepts `~~~` and this parser does not, so a tilde block is code to the
 * fact-check line mask and markdown here. Narrower than the earlier spelling of
 * this sentence, which claimed the two "agree about which lines are delimiters"
 * — refuted by the tilde row in the `extractFences` docblock below it.
 *
 * Where this parser diverges from CommonMark is a >= 4-space-indented
 * ```` ``` ````: CommonMark calls it indented code, and this AST has no
 * indented-code block at all, so it degrades to a paragraph. Every such
 * property is TABULATED rather than described — "the fence grammar, tabulated"
 * in markdown-ast.test.ts is the authority this comment defers to.
 */
const FENCE_LINE_RE = /^( {0,3})(`{3,})(.*)$/;

/**
 * The language taken off a fence's info string: its leading run of characters
 * that are safe in an HTML attribute and a CSS class.
 *
 * Narrow ON PURPOSE, and the narrowness is load-bearing rather than tidy:
 * `telegram-format.ts` interpolates `block.lang` into `class="language-${lang}"`
 * with NO escaping, so a lang that could contain a quote would be an injection
 * through every Telegram message. Pinned from the other end by the
 * "lang can never break an HTML attribute" test, which runs hostile info
 * strings through `parseBlocks` and checks the rendered Telegram output.
 *
 * It is wider than the `\w*` this replaced (which matched `objective` out of
 * ```` ```objective-c ````) and, unlike it, a NON-matching info string no longer
 * disqualifies the fence: ```` ```ts title="x" ```` is a `ts` fence now, where
 * before it was not a fence at all and its body rendered as prose.
 *
 * Read off the TRIMMED info string, per CommonMark — ```` ``` ts ```` names `ts`,
 * and without the trim it silently named nothing, losing the highlight and the
 * `language-*` class the mermaid enhancer selects on.
 */
const FENCE_LANG_RE = /^[A-Za-z0-9_+#.-]*/;

/**
 * A placeholder, ANYWHERE in the text — used to read the ids the input already
 * spells, so this parse can avoid them.
 *
 * ⚠️ **The scan does NOT see every occurrence, and the anchored restore is what
 * makes that safe.** `matchAll` consumes each match's trailing `\x00`, so an
 * occurrence starting on it is skipped: `\x00CB1\x00CB2\x00` yields id 1 alone,
 * while `\x00CB2\x00` really does occur at offset 4 — and id 2 is then handed to
 * a fence. (An earlier revision of this comment claimed the scan and the anchor
 * were "individually redundant", i.e. that every occurrence lands in `taken`.
 * That is false, and it is the third stated reason in this file's history to be
 * wrong; measured, not argued.)
 *
 * The property that actually holds is narrower: **the LEFTMOST
 * placeholder-shaped occurrence on a line is always in `taken`** — nothing
 * starts earlier, so nothing can have consumed its opening `\x00` — and the
 * restore uses `String.match` with no `/g`, which returns the leftmost. An
 * overlap-hidden occurrence therefore always has the previous match's digits
 * immediately before it, is never leftmost on its line, and is never restored.
 *
 * So the two are JOINTLY load-bearing, not redundant: unanchor the restore and
 * the overlap case becomes live forgery. Pinned by "an OVERLAPPING placeholder
 * pair cannot forge a block", and the pair-mutant is killed by the suite even
 * though each half survives alone.
 */
const CODE_ID_SCAN_RE = /\x00CB(\d+)\x00/g;

/** A placeholder that is the WHOLE line — the only shape the walker restores.
 *  See the note on {@link CODE_ID_SCAN_RE} for why the anchors stay. */
const CODE_PLACEHOLDER_RE = /^\x00CB(\d+)\x00$/;

/**
 * The ids a placeholder in THIS input already spells, by VALUE.
 *
 * By value, not by spelling: the restore reads the digits with `parseInt`, so a
 * forged `\x00CB007\x00` and an allocated `\x00CB7\x00` are the same slot.
 * Comparing the strings would let the leading-zero form through.
 */
function takenCodeIds(text: string): Set<number> {
  const taken = new Set<number>();
  for (const m of text.matchAll(CODE_ID_SCAN_RE)) taken.add(parseInt(m[1]!, 10));
  return taken;
}

/**
 * The store threaded through the recursive parse: the extracted blocks, keyed by
 * the id their placeholder carries, plus the allocator that skips ids the input
 * already spells.
 *
 * ⚠️ **This is the fourth design for one problem, and the first three are the
 * reason it looks like this.** U+0000 is not typable prose, but a page's bytes
 * can hold it — the live jarvis `log.md` does — and a `\x00CB<n>\x00` in the
 * INPUT used to deref slot `n` no fence ever wrote and THROW, taking down the
 * shared renderer for chat, Telegram, Slack and email at once. Then:
 *
 *  1. a one-pass sanitiser — a NESTED spelling reassembles a live placeholder
 *     out of what is left either side of the removal (`\x00C` + `\x00CB0\x00` +
 *     `B0\x00` strips to `\x00CB0\x00`), so the pass MANUFACTURED the thing it
 *     existed to remove, and threw;
 *  2. the same loop, bounded at 10 — at nesting depth 10 it stops early and
 *     leaves a raw NUL, or, beside any real fence, a FORGED DUPLICATE of that
 *     fence's block;
 *  3. unbounded — terminates, but each pass is a full scan and the nesting peels
 *     one level per pass, so it is quadratic in TIME (4.8 s on 320 KB, blocking
 *     the process, per streaming delta);
 *  4. a per-parse MARKER (one more `~` than the longest run the input carried)
 *     compiled into a per-parse regex — unforgeable, but the pattern grew with
 *     the input and JavaScriptCore caps a pattern at 2^20: a 1.05 MB page threw
 *     `regular expression too large` out of ALL SIX entry points -- web, wiki,
 *     ask, Telegram, Slack and EMAIL (`format/email-format.ts`, the one an
 *     earlier count of "five renderers" left out, and it threw like the rest).
 *     Measured to the character: 1 048 558 tildes parse, 1 048 559 throw.
 *
 * Every one of those defends a FORGEABLE namespace, three by rewriting the input
 * and one by growing the pattern. This design makes the namespace disjoint
 * instead: one linear scan reads the ids the input already spells, and the
 * allocator never issues one of them. So a forged placeholder names a slot that
 * was never filled, `store.blocks.get(id)` is `undefined`, and the walker leaves
 * the line as the text it always was. Nothing is rewritten, no pattern is built
 * from input, the placeholder is a constant six-or-so characters, and the total
 * deref below is no longer defensive — it is the mechanism, and it is reachable
 * from a one-line page.
 */
interface FenceStore {
  /** `indent` is the opener's indent, which a list uses to decide whether the
   *  fence sits inside one of its items. */
  blocks: Map<number, { lang: string; code: string; indent: number }>;
  /** Ids the input already spells; never allocated. */
  taken: Set<number>;
  /** Next candidate id. Monotone, so allocation is amortised O(1). */
  next: number;
  /** `srcLine[k]` is the input line that fence-extracted line `k` came from
   *  (a placeholder maps to its opener). Filled by `extractFences`. */
  srcLine: number[];
}

/**
 * Reserve the next id no placeholder in the input spells.
 *
 * `next` is monotone across the whole parse, so the skip loop costs O(taken) in
 * total, not per fence. Measured residual, stated because the round-4 commit
 * claimed the design was "flat in input size" and that is only true of the
 * shapes it measured: on NUL-DENSE input this is the slowest of the three
 * designs — 200 000 placeholder-shaped ids plus a fence cost 0.41 ms before this
 * PR and 19.2 ms now. Linear in input, no cliff, and 130 NULs across the two
 * wikis' 1571 pages, so it is a residual and not a regression worth a mechanism.
 */
function allocateCodeId(store: FenceStore): number {
  while (store.taken.has(store.next)) store.next++;
  return store.next++;
}

const HR_RE = /^---+$/;
const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const BLOCKQUOTE_RE = /^>\s?(.*)$/;
/** A list item line: leading whitespace, marker (`-`/`*`/`+`, or 1–9 digits and
 *  `.`, CommonMark's bound), the whitespace after it, content. */
const LIST_ITEM_RE = /^([ \t]*)([-*+]|\d{1,9}\.)([ \t]+)(.*)$/;

/** A thematic break spelled with list markers — `* * *`, `- - -`. Never an
 *  item; a spaced one (which the item pattern would match) indented at most 3
 *  is a rule, and `***` stays the text it was. */
const MARKER_BREAK_RE = /^[ \t]*([-*])(?:[ \t]*\1){2,}[ \t]*$/;

/** Levels a list may nest to. A line indented deeper than the last level's
 *  child column joins that last list as a sibling. */
const MAX_LIST_DEPTH = 4;

interface ListLine {
  indent: number;
  kind: "ul" | "ol";
  marker: string;
  /** The column the item's content starts at. */
  contentCol: number;
  content: string;
}

/** The column after `ws` when it starts at column `col`: a tab advances to the
 *  next multiple of 4 (CommonMark's tab stop), anything else by one. */
function advanceColumns(ws: string, col: number): number {
  for (const ch of ws) col = ch === "\t" ? col + 4 - (col % 4) : col + 1;
  return col;
}

/** The indent of a line, in columns. */
function lineIndent(line: string): number {
  return advanceColumns(line.match(/^[ \t]*/)![0], 0);
}

function matchListLine(line: string): ListLine | null {
  const m = line.match(LIST_ITEM_RE);
  if (!m || MARKER_BREAK_RE.test(line)) return null;
  const indent = advanceColumns(m[1]!, 0);
  const marker = m[2]!;
  const markerEnd = indent + marker.length;
  const gap = advanceColumns(m[3]!, markerEnd) - markerEnd;
  return {
    indent,
    kind: /\d/.test(marker) ? "ol" : "ul",
    marker,
    // 5+ columns after the marker: the content column is one past it (CommonMark).
    contentCol: markerEnd + (gap >= 5 ? 1 : gap),
    content: m[4]!,
  };
}

/** Whether a CHILD list may open directly under an item's text — CommonMark's
 *  paragraph-interruption rule: a `-`/`*` bullet, or an ordered list starting
 *  at 1. A top-level list needs no such rule here: an indented opener under a
 *  line of prose is refused by the block-start rule in {@link parseList}, and a
 *  column-0 one opens a list whatever its number. */
function canInterrupt(line: ListLine): boolean {
  return line.kind === "ul" ? line.marker !== "+" : parseInt(line.marker, 10) === 1;
}

/** One open list while nesting: the block, plus its LAST item's line, which is
 *  what a deeper line would hang under. */
interface ListLevel {
  block: ListBlock;
  last: ListLine;
  /** The number the next item of an ordered list shows when it counts on. */
  next: number;
}

function openLevel(line: ListLine): ListLevel {
  const block = newList(line);
  return { block, last: line, next: (block.type === "ol" ? block.start : 0) + 1 };
}

/** The indent at which a line belongs inside `level`'s last item: two spaces
 *  past a bullet, the content column of an ordered item (CommonMark). */
function childIndent(level: ListLevel): number {
  return level.last.kind === "ul" ? level.last.indent + 2 : level.last.contentCol;
}

function newList(line: ListLine): ListBlock {
  return line.kind === "ul"
    ? { type: "ul", items: [line.content] }
    : { type: "ol", items: [line.content], start: parseInt(line.marker, 10) };
}

/** Append `child` under `level`'s last item. */
function nestUnder(level: ListLevel, child: ListChild): void {
  const nested = (level.block.nested ??= []);
  (nested[level.block.items.length - 1] ??= []).push(child);
}

/** A line that must end a list even when indented like a continuation: the
 *  block parser reads a table row or a component tag at ANY indent, and a
 *  continuation would swallow it into the item text. */
function isIndentedBlockLine(line: string): boolean {
  const t = line.trim();
  return isTableRow(line) || COMPONENT_OPEN_RE.test(t) || /^<\/[A-Za-z]/.test(t);
}

/** What the next list line does to the open levels. */
type ListStep =
  | { kind: "child"; line: ListLine }
  | { kind: "item"; level: number; line: ListLine }
  | { kind: "sublist"; level: number; line: ListLine }
  | { kind: "text"; text: string }
  | { kind: "para"; level: number; text: string }
  | { kind: "code"; level: number; code: CodeBlock };

/**
 * A list starting at `lines[i]`, or null when the line does not open one.
 *
 * Opening (see `parseBlocksInner` for `atBlockStart`): a `-`, `*` or `N.` item
 * indented at most 3 spaces (`+` never opens a top-level list). An INDENTED one
 * opens only at a block start — so an indented block under a line of text
 * (unfenced YAML, a wrapped `   2024.` line) stays text. A column-0 item opens a
 * list under prose too, whatever its number: `**Label**` then `4. …` is a list.
 *
 * Inside the list, each line is placed by {@link listStep}: nested items,
 * continuation text, fenced code and further paragraphs in an item, and —
 * across a run of blank lines — whatever the next non-blank line continues.
 * Anything else ends the list, the blank lines before it staying outside.
 */
function parseList(
  lines: string[],
  i: number,
  store: FenceStore,
  atBlockStart: boolean,
  base: number,
): { block: ListBlock; next: number } | null {
  const first = matchListLine(lines[i]!);
  if (!first || first.indent > 3 || first.marker === "+") return null;
  if (first.indent > 0 && !atBlockStart) return null;
  const stack: ListLevel[] = [openLevel(first)];
  const root = stack[0]!.block;
  noteItemLine(root, store.srcLine[base + i]);
  let afterCode = false;
  /** The item paragraph the last line went into, which a lazy line continues. */
  let para: ListParagraph | undefined;
  /** The level whose item line was the last line consumed, if it was one. */
  let lastItemAt: ListLevel | undefined = stack[0];
  let j = i + 1;
  while (j < lines.length) {
    let k = j;
    while (k < lines.length && lines[k]!.trim() === "") k++;
    if (k === lines.length) break;
    const afterBlank = k > j;
    const step = listStep(lines[k]!, stack, store, afterBlank, afterCode);
    if (!step) break;
    // A blank line between two items, or between an item and what it holds,
    // makes the list holding that item loose. (After a blank, a non-item line is
    // a paragraph step, never a text step.)
    if (afterBlank && step.kind !== "text") {
      const at =
        step.kind === "item" || step.kind === "para"
          ? step.level
          : step.kind === "child"
            ? stack.length - 1
            : step.level - 1;
      stack[at]!.block.loose = true;
    }
    if (step.kind === "text" && para) {
      para.text += "\n" + step.text;
      noteParagraphLine(para, store.srcLine[base + k]);
    } else {
      para = applyListStep(step, stack, afterBlank ? undefined : lastItemAt);
      if (para) noteParagraphLine(para, store.srcLine[base + k]);
      if (step.kind === "child" || step.kind === "item" || step.kind === "sublist" || step.kind === "text") {
        noteItemLine(stack[stack.length - 1]!.block, store.srcLine[base + k]);
      }
    }
    afterCode = step.kind === "code";
    lastItemAt = step.kind === "text" || step.kind === "code" || step.kind === "para" ? undefined : stack[stack.length - 1];
    j = k + 1;
  }
  return { block: root, next: j };
}

/**
 * Place one line in the open list, or null when it ends the list.
 *
 *  - An item line indented to the deepest item's child column opens a child
 *    list under it — directly under that item's text only when it may
 *    interrupt a paragraph (a `+`, or `2.`, there is a wrapped line), and
 *    never past {@link MAX_LIST_DEPTH}, where it joins the deepest list.
 *  - A shallower item line closes levels back to the one it belongs to: the
 *    same kind is the next item; the other kind starts a new sublist under the
 *    same parent item (at the top level it ends the list).
 *  - A non-item line directly under item text, indented into the top-level
 *    item, is continuation text of the deepest item (or of the item paragraph
 *    it follows).
 *  - After a blank line or a fence, a non-item line indented to an open item's
 *    content column is a new paragraph of the deepest such item; the list goes
 *    on after it. Less indented, it ends the list.
 *  - A fence placeholder whose opener was indented into an item is code in the
 *    deepest item it fits (openers indent at most 3, so in practice a
 *    top-level item).
 */
function listStep(
  raw: string,
  stack: ListLevel[],
  store: FenceStore,
  afterBlank: boolean,
  afterCode: boolean,
): ListStep | null {
  const top = stack[stack.length - 1]!;
  const ph = raw.match(CODE_PLACEHOLDER_RE);
  const fence = ph ? store.blocks.get(parseInt(ph[1]!, 10)) : undefined;
  if (fence) {
    for (let level = stack.length - 1; level >= 0; level--) {
      if (fence.indent >= childIndent(stack[level]!)) {
        return { kind: "code", level: level + 1, code: { type: "code_block", lang: fence.lang, code: fence.code } };
      }
    }
    return null;
  }

  const line = matchListLine(raw);
  if (line) {
    if (line.indent >= childIndent(top)) {
      if (stack.length >= MAX_LIST_DEPTH) return { kind: "item", level: stack.length - 1, line };
      if (afterBlank || afterCode || canInterrupt(line)) return { kind: "child", line };
      return { kind: "text", text: continuationText(raw, top) };
    }
    let level = stack.length - 1;
    while (level > 0 && line.indent < childIndent(stack[level - 1]!)) level--;
    const at = stack[level]!;
    if (line.kind === at.block.type && !(level === 0 && line.marker === "+")) return { kind: "item", level, line };
    return level > 0 ? { kind: "sublist", level, line } : null;
  }

  if (MARKER_BREAK_RE.test(raw) || isIndentedBlockLine(raw)) return null;
  const indent = lineIndent(raw);
  if (afterBlank || afterCode) {
    for (let level = stack.length - 1; level >= 0; level--) {
      const last = stack[level]!.last;
      if (indent >= last.contentCol) {
        return { kind: "para", level, text: " ".repeat(indent - last.contentCol) + raw.trim() };
      }
    }
    return null;
  }
  if (indent < childIndent(stack[0]!)) return null;
  return { kind: "text", text: continuationText(raw, top) };
}

/** A continuation line's text: trimmed to the deepest item's content column,
 *  any deeper indent kept so the text platforms can show it. */
function continuationText(raw: string, top: ListLevel): string {
  const extra = Math.max(0, lineIndent(raw) - top.last.contentCol);
  return " ".repeat(extra) + raw.trim();
}

/** Apply one step, returning the item paragraph it opened, if any.
 *  `prevItemAt` is the level whose item line directly precedes this line, if
 *  any: an ordered item that does not directly follow its previous sibling
 *  keeps its source number when that differs. */
function applyListStep(
  step: ListStep,
  stack: ListLevel[],
  prevItemAt: ListLevel | undefined,
): ListParagraph | undefined {
  switch (step.kind) {
    case "child": {
      const level = openLevel(step.line);
      nestUnder(stack[stack.length - 1]!, level.block);
      stack.push(level);
      return;
    }
    case "item": {
      stack.length = step.level + 1;
      const at = stack[step.level]!;
      const block = at.block;
      block.items.push(step.line.content);
      if (block.type === "ol") {
        const n = parseInt(step.line.marker, 10);
        if (prevItemAt !== at && n !== at.next) {
          (block.values ??= [])[block.items.length - 1] = n;
          at.next = n;
        }
        at.next++;
      }
      at.last = step.line;
      return;
    }
    case "sublist": {
      stack.length = step.level;
      const level = openLevel(step.line);
      nestUnder(stack[step.level - 1]!, level.block);
      stack.push(level);
      return;
    }
    case "text": {
      const items = stack[stack.length - 1]!.block.items;
      items[items.length - 1] += "\n" + step.text;
      return;
    }
    case "para": {
      stack.length = step.level + 1;
      const para: ListParagraph = { type: "paragraph", text: step.text };
      nestUnder(stack[step.level]!, para);
      return para;
    }
    case "code": {
      stack.length = step.level;
      nestUnder(stack[step.level - 1]!, step.code);
      return;
    }
  }
}

/**
 * Which lines of `text` the reader shows as fenced code: `true` for a fence's
 * opener, body and closer. Read off {@link extractFences} itself, so the rule is
 * the reader's: backticks only, and an opener with no closer stays a prose line,
 * as do the lines after it. `fencedLineMask` (`wiki-integrate.ts`) is the
 * fact-check walk and takes `~~~` and an unclosed opener to the end; a line
 * linter that judges what the reader SHOWS reads this one. CRLF is folded first.
 */
export function readerFencedLines(text: string): boolean[] {
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const store: FenceStore = { blocks: new Map(), taken: takenCodeIds(normalized), next: 0, srcLine: [] };
  const out = extractFences(normalized, store).split("\n");
  const fenced = new Array<boolean>(lines.length).fill(true);
  // A line the walk passed through verbatim is not code. A placeholder never
  // equals an input line: its id is one no line of the input spells.
  out.forEach((line, k) => {
    const src = store.srcLine[k]!;
    if (line === lines[src]) fenced[src] = false;
  });
  return fenced;
}

/** One code fence the reader renders: 0-based opener and closer lines of the
 *  input, and the language the reader reads off the info string. */
export interface ReaderFence {
  opener: number;
  closer: number;
  lang: string;
}

/**
 * The code fences the reader renders, read off {@link extractFences} like
 * {@link readerFencedLines}: backticks only, an unclosed opener stays prose,
 * CRLF folded first. A line linter that needs each fence's info string and
 * body, not only the mask, reads this one.
 */
export function readerFences(text: string): ReaderFence[] {
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const store: FenceStore = { blocks: new Map(), taken: takenCodeIds(normalized), next: 0, srcLine: [] };
  const out = extractFences(normalized, store).split("\n");
  const fences: ReaderFence[] = [];
  out.forEach((line, k) => {
    const opener = store.srcLine[k]!;
    if (line === lines[opener]) return;
    // The walk resumes on the line after the closer.
    const closer = k + 1 < out.length ? store.srcLine[k + 1]! - 1 : lines.length - 1;
    const id = Number(line.slice(3, -1));
    fences.push({ opener, closer, lang: store.blocks.get(id)!.lang });
  });
  return fences;
}

export function parseBlocks(text: string): Block[] {
  const normalized = text.replace(/\r\n/g, "\n");

  // Extract code blocks first; their content must not be parsed as markdown.
  // The extraction happens ONCE against `store`, before any further
  // line-splitting; the SAME store is threaded through the recursive
  // component-body parse, so a placeholder inside a component derefs the slots
  // this parse filled and no other. `taken` is read from the NORMALIZED text,
  // which is the text the extractor also scans — CRLF collapse only deletes
  // `\r` and leaves the `\n`, so it can neither create nor destroy a
  // placeholder-shaped run between the two.
  const store: FenceStore = { blocks: new Map(), taken: takenCodeIds(normalized), next: 0, srcLine: [] };
  const protectedText = extractFences(normalized, store);

  return parseBlocksInner(protectedText, store, 0);
}

/**
 * Replace every fenced code block in `text` with a `\x00CB{idx}\x00` placeholder
 * ON A LINE OF ITS OWN, filing the block in `store.blocks` under the id the
 * placeholder carries.
 *
 * This is a LINE WALKER, and that is the whole fix. The regex it replaced --
 * ```` /```(\w*)\n([\s\S]*?)```/g ```` -- matched a fence opener ANYWHERE,
 * while the restore that turns a placeholder back into a block is anchored
 * (`CODE_PLACEHOLDER_RE`). Anything left on the placeholder's line therefore
 * broke the restore and served the raw U+0000 to the browser, losing the code
 * block outright. Two shapes did that, both ordinary and both measured across
 * the two wikis on 2026-08-30: every `.md`/`.mdx` under `mimir/` and under
 * `huginn/huginn-jarvis/data/wiki/`, excluding `.git` and `node_modules`, is
 * 1571 pages, 42 of them leaking 130 NULs. Both are LIVE working trees and most
 * of the jarvis wiki is untracked, so the count drifts by a page or two a day —
 * mimir `d7b6cdb` / huginn `7d69031` name the moment, not a checkout anyone can
 * restore:
 *
 *  - **An indented fence** -- the "code block inside a numbered list" shape.
 *    The opener's leading spaces stayed on the placeholder's line.
 *  - **A fence delimiter starting mid-line** -- ``` text ```ts ``` --  which
 *    joined the prose either side onto the placeholder's line AND, in the wiki
 *    reader, silently ate a `[[wikilink]]` in the fence body.
 *
 * So CommonMark's fence grammar is what is implemented here, not just a laxer
 * placeholder test: an opener owns its line (<= 3 spaces of indent), a closer is
 * a bare run of the same character at least as long, and the body is dedented by
 * the opener's own indent. Four deliberate consequences, each with a row in the
 * grammar table:
 *
 *  - A ```` ```` ````-long fence closes only on >= 4 backticks, so a 4-backtick
 *    fence is a real block instead of the `<code>`-wrapped placeholder it used
 *    to render as (the old regex started its match one backtick in).
 *  - A closer may not carry trailing text, per CommonMark. ```` ```js ````
 *    ... ```` ``` and more ```` is now an UNCLOSED fence.
 *  - A closer obeys the opener's <= 3-space indent bound too, so a closer
 *    indented 4+ spaces closes nothing.
 *  - An unclosed fence is not extracted, which is the pre-existing behaviour
 *    (the old regex needed a closer to match at all). Note what that does NOT
 *    mean: an earlier spelling of this line said "stays literal text" and
 *    claimed it stopped a half-streamed chat delta flickering into a code
 *    block. Both false. The lines go to the ordinary block parser, so a
 *    heading, a list or a `<Callout>` inside an unclosed fence RENDERS -- and
 *    a streaming delta therefore flickers as headings and callouts instead.
 *    Pinned by "what an UNCLOSED fence actually does". CommonMark would run it
 *    to EOF as code; that is a separate change with its own corpus diff, and
 *    exactly one page in 1571 carries an unclosed fence.
 *
 * Tildes (`~~~`) are NOT fences here. They were not before either, and neither
 * wiki contains one (measured, same sweep) -- adding them is a separate change
 * with its own corpus diff, not a free ride on this one.
 */
function extractFences(text: string, store: FenceStore): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let i = 0;

  // Memo of scan futility, the same idiom `parseBlocksInner` uses for component
  // opens and for the same reason: this parser re-runs on every streaming chat
  // delta, so an opener that re-scans the tail is a hot-path cost. Once a scan
  // for a closer of run length >= r finds nothing, no LATER opener whose run is
  // >= r can find one either — the search range only shrinks, and a closer long
  // enough for the longer run would have been long enough for r. So one scalar
  // suffices: no position is needed, and openers with a SHORTER run still scan
  // (a 3-backtick closer can close them while it could not close the 5-backtick
  // opener that failed). Without it, 24k lines of never-closing fences took
  // 9.8 s; the test that pins this carries the whole measured curve.
  //
  // One scalar is not the same as "linear in every case": k openers with
  // STRICTLY DECREASING run lengths still cost k full scans (measured, 4k such
  // lines: 3.1 s). Writing that input costs O(n^2) bytes and no real document
  // has it — runs are 3 to 5 — so it is a stated residual, not a fix.
  let noCloserAtRunAtLeast = Number.POSITIVE_INFINITY;

  while (i < lines.length) {
    const open = lines[i]!.match(FENCE_LINE_RE);
    const info = open?.[3] ?? "";
    // A BACKTICK in the info string refuses the opener, per CommonMark: an
    // ordinary prose line that opens with inline code -- ```` ```x``` ```` -- is
    // not a fence. Without this, such a line opened a fence that swallowed the
    // page up to the next bare delimiter.
    //
    // ⚠️ Refusing is EXPENSIVE, which is why nothing else refuses here. A
    // refused opener does not leave "just that line as prose": the fence's own
    // CLOSING delimiter stays in the line stream, and a lone ```` ``` ```` line
    // is itself an opener, so the rest of the document re-pairs one delimiter
    // over. Round 1 of review on this change added a second refusal -- an info
    // string holding a parked `\x00` wikilink sentinel, to save the link from
    // being discarded with the rest of the info string -- and that is exactly
    // what happened: the following prose and the NEXT code block were swallowed
    // into one lang-less block. Reverted. Everything past the lang token is
    // discarded, sentinel included; that is CommonMark's rule, the same one
    // that drops `title="x"` from ```` ```ts title="x" ````. Both halves are
    // pinned in `wiki/render.test.ts` -- the discard, and the swallowing not
    // coming back.
    if (!open || info.includes("`")) {
      store.srcLine.push(i);
      out.push(lines[i]!);
      i++;
      continue;
    }

    const indent = open[1]!.length;
    const runLen = open[2]!.length;
    let close = -1;
    if (runLen < noCloserAtRunAtLeast) {
      for (let j = i + 1; j < lines.length; j++) {
        const c = lines[j]!.match(FENCE_LINE_RE);
        if (c && c[2]!.length >= runLen && c[3]!.trim() === "") {
          close = j;
          break;
        }
      }
    }
    if (close === -1) {
      noCloserAtRunAtLeast = Math.min(noCloserAtRunAtLeast, runLen);
      store.srcLine.push(i);
      out.push(lines[i]!);
      i++;
      continue;
    }

    const body = lines.slice(i + 1, close).map((l) => dedentFenceLine(l, indent));
    const id = allocateCodeId(store);
    store.blocks.set(id, {
      lang: info.trim().match(FENCE_LANG_RE)![0],
      code: body.join("\n").trimEnd(),
      indent,
    });
    store.srcLine.push(i);
    out.push(`\x00CB${id}\x00`);
    i = close + 1;
  }

  return out.join("\n");
}

/** Strip up to `indent` leading SPACES from a fence body line -- CommonMark's
 *  rule, so an indented fence's code is not shifted right by its own indent.
 *  Up to, not exactly: a body line indented less than its opener keeps what it
 *  has rather than losing a non-space character. */
function dedentFenceLine(line: string, indent: number): string {
  let n = 0;
  while (n < indent && line[n] === " ") n++;
  return line.slice(n);
}

/** Parse already-fence-extracted text into blocks. `store` is the shared
 *  placeholder store; `depth` is the current component-nesting level; `base`
 *  is the fence-extracted line index of `protectedText`'s first line. */
function parseBlocksInner(
  protectedText: string,
  store: FenceStore,
  depth: number,
  nm: NextMovesNesting = 0,
  base = 0,
): Block[] {
  const lines = protectedText.split("\n");
  const blocks: Block[] = [];
  let textBuffer: string[] = [];
  /** `textBuffer[k]`'s source line, for {@link PARAGRAPH_LINES}. */
  let textSrc: (number | undefined)[] = [];
  let i = 0;

  // Per-parse memo of scan futility: once a multi-line scan for `<Name>` runs to
  // EOF without seeing a single `</Name>` line, no close can exist at or after
  // that point, so every later open of the same name skips the (identical,
  // futile) EOF scan. Without this, a page of thousands of bare open tags is
  // O(n²) — each open re-scans the whole tail — which this parser can't afford
  // since it re-runs on every streaming chat/wiki-Ask delta. Keyed to THIS
  // `lines` array; recursion into component bodies gets its own memo.
  const noCloseFrom = new Map<string, number>();

  function flushText() {
    if (textBuffer.length > 0) {
      const block: TextBlock = { type: "text", lines: textBuffer };
      for (const l of textSrc) noteParagraphLine(block, l);
      blocks.push(block);
      textBuffer = [];
      textSrc = [];
    }
  }

  while (i < lines.length) {
    const line = lines[i]!;

    if (depth < MAX_COMPONENT_DEPTH) {
      const comp = tryParseComponent(lines, i, store, depth, noCloseFrom, nm, base);
      if (comp) {
        flushText();
        blocks.push(comp.block);
        i = comp.next;
        continue;
      }
    }

    const cbMatch = line.match(CODE_PLACEHOLDER_RE);
    // Total, not `store.blocks.get(n)!`: a slot that was never filled falls
    // through to text instead of throwing.
    //
    // This is the MECHANISM, not a backstop, and it is reachable from a one-line
    // page: the allocator never issues an id the input already spells, so a
    // forged `\x00CB0\x00` names an empty slot and lands here. Two earlier
    // revisions of this comment argued it was unreachable-by-construction — from
    // a sanitiser's fixed point, and then from a per-parse marker. The first of
    // those was false when written (depth-10 nesting reached this deref and
    // threw) and the second was true only until the pattern hit JavaScriptCore's
    // size cap. Pinned by "an id the input spells is never allocated" and the
    // leading-zero case beside it.
    const cb = cbMatch ? store.blocks.get(parseInt(cbMatch[1]!, 10)) : undefined;
    if (cb) {
      flushText();
      blocks.push({ type: "code_block", lang: cb.lang, code: cb.code });
      i++;
      continue;
    }

    if (HR_RE.test(line) || (MARKER_BREAK_RE.test(line) && LIST_ITEM_RE.test(line) && lineIndent(line) <= 3)) {
      flushText();
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    const hMatch = line.match(HEADING_RE);
    if (hMatch) {
      flushText();
      const heading: Block = { type: "heading", level: hMatch[1]!.length, content: hMatch[2]! };
      const src = store.srcLine[base + i];
      if (src !== undefined) HEADING_LINES.set(heading, src);
      blocks.push(heading);
      i++;
      continue;
    }

    if (BLOCKQUOTE_RE.test(line)) {
      flushText();
      const quoted: string[] = [];
      const src: number[] = [];
      while (i < lines.length) {
        const m = lines[i]!.match(BLOCKQUOTE_RE);
        if (!m) break;
        quoted.push(m[1]!);
        const at = store.srcLine[base + i];
        if (at !== undefined) src.push(at);
        i++;
      }
      const quote: Block = { type: "blockquote", lines: quoted };
      QUOTE_LINES.set(quote, src);
      blocks.push(quote);
      continue;
    }

    // `lines[i - 1]` is the last buffered text line whenever the buffer is
    // non-empty: every other block flushes it.
    const prev = i > 0 ? lines[i - 1]! : "";
    const atBlockStart =
      i === 0 || prev.trim() === "" || CODE_PLACEHOLDER_RE.test(prev) || HEADING_RE.test(prev);
    const list = parseList(lines, i, store, atBlockStart, base);
    if (list) {
      flushText();
      blocks.push(list.block);
      i = list.next;
      continue;
    }

    if (isTableRow(line)) {
      const tableLines: string[] = [];
      let j = i;
      while (j < lines.length && isTableRow(lines[j]!)) {
        tableLines.push(lines[j]!);
        j++;
      }
      if (tableLines.length >= 3 && isSeparatorRow(tableLines[1]!)) {
        flushText();
        const headers = parsePipeCells(tableLines[0]!).map((c) => c.trim());
        const rows = tableLines
          .slice(2)
          .filter((l) => !isSeparatorRow(l))
          .map((l) => parsePipeCells(l).map((c) => c.trim()));
        blocks.push({ type: "table", headers, rows, line: store.srcLine[base + i] });
        i = j;
        continue;
      }
    }

    textBuffer.push(line);
    textSrc.push(store.srcLine[base + i]);
    i++;
  }
  flushText();

  return blocks;
}

/** A block tag as the author check sees it: a `Lane` says whether it is a lane
 *  of a `NextMoves` block (its body's direct child), the only place its `kind`
 *  picks a lane's look. */
function observedBlockTag(name: ComponentName, rawAttrs: string, nm: NextMovesNesting): ObservedComponentTag {
  return name === "Lane" && nm === 1 ? { name, rawAttrs, inline: false, inNextMoves: true } : { name, rawAttrs, inline: false };
}

/**
 * Attempt to parse a component block starting at `lines[i]`. Returns the parsed
 * block plus the index of the first unconsumed line, or `null` when the line is
 * not a clean, whitelisted, closed component (in which case the caller lets it
 * fall through to normal block/text handling — today's behavior for `<foo>`).
 */
function tryParseComponent(
  lines: string[],
  i: number,
  store: FenceStore,
  depth: number,
  noCloseFrom: Map<string, number>,
  nm: NextMovesNesting,
  base: number,
): { block: Block; next: number } | null {
  const m = lines[i]!.trim().match(COMPONENT_OPEN_RE);
  if (!m) return null;

  const name = m[1]!;
  if (!COMPONENT_NAME_SET.has(name)) return null; // unknown tag → not a component
  // A `<NextMoves>` inside another, at any depth, is not a block: its tag lines
  // stay literal text and its lanes render as stray lanes. Two levels of lanes
  // would put inner lanes in the outer block's count on one surface and not on
  // another; one block per path keeps the reader's pills and the index equal.
  if (name === "NextMoves" && nm !== 0) return null;
  const cname = name as ComponentName;
  const attrs = parseAttrs(m[2]!, cname);
  const selfClosing = m[3] === "/";
  const rest = m[4]!;
  const closeTag = `</${name}>`;
  const line = store.srcLine[base + i];

  if (selfClosing) {
    // Only a subset may self-close, and the tag must own the whole line.
    if (!SELF_CLOSING_ALLOWED.has(cname) || rest.trim() !== "") return null;
    if (observingComponentTags()) reportComponentTag(observedBlockTag(cname, m[2]!, nm));
    return { block: { type: "component", name: cname, attrs, children: [], line }, next: i + 1 };
  }

  // Single-line form: `<Name …>content</Name>` all on one line.
  const inlineClose = rest.indexOf(closeTag);
  if (inlineClose !== -1) {
    if (rest.slice(inlineClose + closeTag.length).trim() !== "") return null; // trailing junk
    // Reported before the children are parsed, so a nested tag follows its parent.
    if (observingComponentTags()) reportComponentTag(observedBlockTag(cname, m[2]!, nm));
    const content = rest.slice(0, inlineClose);
    const inner = childNesting(cname, depth, nm);
    const children = parseBlocksInner(content, store, inner.depth, inner.nm, base + i);
    return { block: { type: "component", name: cname, attrs, children, line }, next: i + 1 };
  }

  // Multi-line form: the open tag must own its line, then scan for the matching
  // close, honoring same-name nesting so an inner `<Callout>` doesn't close the
  // outer one early.
  if (rest.trim() !== "") return null;

  // Known-futile: a prior scan already proved no `</name>` line exists at or
  // after `known`, so this open (at index >= known - 1) can never close. Skip
  // the identical EOF scan — same null result, but O(1) instead of O(tail).
  const known = noCloseFrom.get(name);
  if (known !== undefined && i + 1 >= known) return null;

  let nesting = 1;
  let j = i + 1;
  let sawClose = false;
  const body: string[] = [];
  while (j < lines.length) {
    const trimmed = lines[j]!.trim();
    if (trimmed === closeTag) {
      sawClose = true;
      nesting--;
      if (nesting === 0) break;
      body.push(lines[j]!);
    } else {
      if (isUnclosedComponentOpenOf(trimmed, name)) nesting++;
      body.push(lines[j]!);
    }
    j++;
  }
  if (nesting !== 0) {
    // Reached EOF unclosed. If we never saw a single `</name>` line, then no
    // close exists anywhere in [i+1, EOF) — record it so later same-name opens
    // (all at a >= index) skip this scan. Only safe when sawClose is false: a
    // seen-but-unbalanced close means a later open could still match it.
    if (!sawClose) noCloseFrom.set(name, i + 1);
    return null; // unclosed → fall through as text
  }

  if (observingComponentTags()) reportComponentTag(observedBlockTag(cname, m[2]!, nm));
  const inner = childNesting(cname, depth, nm);
  const children = parseBlocksInner(body.join("\n"), store, inner.depth, inner.nm, base + i + 1);
  return { block: { type: "component", name: cname, attrs, children, line }, next: j + 1 };
}

// ── Inline components ───────────────────────────────────────────────────────
// A strict subset of the block vocabulary may ALSO appear inline — embedded
// mid-sentence, mid-heading, in a list item, blockquote line, or table cell —
// not just as an own-line block. `scanInlineComponents` splits one inline string
// into literal text runs and component tokens for exactly these names, using the
// same attr whitelist + escape contract as the block parser. Each platform's
// `renderInline` calls it at its top and routes component tokens through the
// renderer's `inlineComponent` method.
//
// Dual behavior is deliberate: a component that owns its whole (trimmed) line is
// still claimed by the BLOCK parser first (`tryParseComponent` runs before any
// line-render), so a `<Verdict>` alone on a line is a block; only leftover
// mid-text occurrences ever reach a `renderInline` string and take this path.
// Unclosed / malformed tags stay literal text — the same degradation contract as
// blocks (the platform renderer then escapes them).

export type InlineSegment =
  | { kind: "text"; text: string }
  | { kind: "component"; name: InlineComponentName; attrs: Record<string, string>; text: string };

// `<Name …>text</Name>` or `<Name …/>` for the inline whitelist only. Attr shape
// mirrors COMPONENT_OPEN_RE (double-quoted values). The regex matches the OPEN
// tag only; the paired form's close is found by a memoized `indexOf`, the FIRST
// matching close winning — the old single regex's lazy `([\s\S]*?)</\1>` rescanned
// to the end of the text from every unclosed opener (F30: quadratic). Built from
// the name list so the whitelist lives in one place. Global — callers reset lastIndex.
const INLINE_COMPONENT_OPEN_RE = new RegExp(
  `<(${INLINE_COMPONENT_NAMES.join("|")})((?:\\s+[A-Za-z][\\w-]*="[^"]*")*)\\s*(\\/>|>)`,
  "g",
);

/**
 * Split an inline string into literal-text runs and inline-component tokens.
 * Linear in input length (one global-regex sweep for the open tags, and one
 * memoized close search per name), so a page of thousands of inline components
 * — or of unclosed open tags — stays single-pass; this runs on every streaming
 * delta the same way the block parser does. A string with no `<` short-circuits
 * to a single text run.
 */
export function scanInlineComponents(text: string): InlineSegment[] {
  if (text.indexOf("<") === -1) return [{ kind: "text", text }];

  const segments: InlineSegment[] = [];
  const closes = new Map<string, (from: number) => number>();
  const re = INLINE_COMPONENT_OPEN_RE;
  re.lastIndex = 0;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const name = m[1] as InlineComponentName;
    const openEnd = re.lastIndex;
    let inner = "";
    let end = openEnd;
    if (m[3] === ">") {
      const close = `</${name}>`;
      let next = closes.get(name);
      if (!next) closes.set(name, (next = nextNeedle(text, close)));
      const at = next(openEnd);
      if (at < 0) {
        // Unclosed: literal text, and the scan resumes one character on, as the
        // single regex did.
        re.lastIndex = m.index + 1;
        continue;
      }
      inner = text.slice(openEnd, at);
      end = at + close.length;
    }
    if (m.index > last) segments.push({ kind: "text", text: text.slice(last, m.index) });
    if (observingComponentTags()) reportComponentTag({ name, rawAttrs: m[2] ?? "", inline: true });
    const attrs = parseAttrs(m[2] ?? "", name);
    // Self-closing → empty inner text.
    segments.push({ kind: "component", name, attrs, text: inner });
    last = end;
    re.lastIndex = end;
  }
  if (segments.length === 0) return [{ kind: "text", text }];
  if (last < text.length) segments.push({ kind: "text", text: text.slice(last) });
  return segments;
}

/** Extract whitelisted double-quoted attributes for `name`; drop the rest. */
export function parseAttrs(attrStr: string, name: ComponentName): Record<string, string> {
  const allowed = COMPONENT_ATTRS[name];
  const out: Record<string, string> = {};
  if (allowed.length === 0) return out;
  ATTR_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ATTR_RE.exec(attrStr)) !== null) {
    const key = m[1]!;
    if (allowed.includes(key)) out[key] = m[2]!;
  }
  return out;
}

/** True when `line` opens a component named `name` that is neither self-closing
 *  nor closed inline on the same line (i.e. it increases nesting depth). */
function isUnclosedComponentOpenOf(line: string, name: string): boolean {
  const m = line.match(COMPONENT_OPEN_RE);
  if (!m || m[1] !== name) return false;
  if (m[3] === "/") return false; // self-closing
  return !m[4]!.includes(`</${name}>`); // inline-closed opens don't nest
}

/**
 * The block parser's own table-row test, EXPORTED so the fact-check annotator can
 * ask which lines it must trim to a cell rather than re-spell the predicate.
 *
 * It is deliberately the loose one the parser uses: a lone `| a | b |` line with no
 * delimiter row under it answers `true` here and renders as ordinary text, because
 * the real table test also needs `tableLines.length >= 3` and `isSeparatorRow` on
 * the second line — state a single line does not carry. For the annotator that
 * over-reach is the safe direction (it trims a mark that could have been wider),
 * and it is strictly narrower than the `body[s] === "|"` test it replaced.
 */
export function isTableRow(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.length > 1;
}

/**
 * The block parser's delimiter-row test, EXPORTED beside {@link isTableRow} for the
 * same reason: `isTableRow` alone answers `true` for a LONE `| a | b |` line, which
 * this parser renders as an ordinary paragraph. A caller that needs "is this line
 * part of a rendered TABLE" needs both — a run of row lines, length ≥ 3, whose
 * SECOND line is a separator. That is the rule `parseBlocks` applies a few lines
 * above; exporting the two predicates is what keeps a caller from re-spelling it.
 */
export function isSeparatorRow(line: string): boolean {
  return /^\|[\s\-:|]+\|$/.test(line.trim());
}

function parsePipeCells(line: string): string[] {
  const trimmed = line.trim();
  const inner = trimmed.startsWith("|") ? trimmed.slice(1) : trimmed;
  const withoutEnd = inner.endsWith("|") ? inner.slice(0, -1) : inner;
  return withoutEnd.split("|");
}

/** Every `name` component in `blocks` and in the component bodies under them,
 *  in source order (a list item opens no component block). */
export function componentBlocks(blocks: readonly Block[], name: ComponentName): ComponentBlock[] {
  const out: ComponentBlock[] = [];
  const walk = (bs: readonly Block[]) => {
    for (const b of bs) {
      if (b.type !== "component") continue;
      if (b.name === name) out.push(b);
      walk(b.children);
    }
  };
  walk(blocks);
  return out;
}
