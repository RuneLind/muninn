/**
 * The notes on a wiki's pages that still wait for somebody: every callout
 * (`> [!type] Heading` and its lines) that holds the words a bot's `startPage`
 * block looks for (`openNote`). Each page's notes are kept until it changes.
 */
import { join } from "node:path";
import { sentenceEnd } from "../format/lead-sentence.ts";
import { trailingCheck } from "../format/check-trailing.ts";
import { firstCodeBlock, isTaskList, parseBlocks, parseChecklist, type Block, type ComponentBlock, type ListBlock, type ListChild } from "../format/markdown-ast.ts";
import { withoutSentinelDelimiters } from "../format/markdown-core.ts";
import { checkPageFileRef } from "../format/query-block.ts";
import { labelGridItems } from "../format/reader-shapes.ts";
import { gridLabelText, itemQuoteParts, laneBlocks, laneCardIds, readerCellText, SHAPE_TRANSPARENT } from "../web/web-format.ts";
import { displayTitleOf } from "./core/wiki-filter.ts";
import { WIKILINK_WITH_LABEL_RE, wikiLinksAsText } from "./decision-text.ts";
import { flattenBlockLine } from "./find-everywhere.ts";
import { splitFrontmatter } from "./page-text.ts";
import { CALLOUT_MARK_SOURCE } from "./render.ts";
import type { WikiIndex } from "./store.ts";

/** One page, and what each of its notes is about. */
export interface OpenNotePage {
  relPath: string;
  title: string;
  topics: string[];
}
export interface OpenNotes {
  notes: number;
  /** The page with most notes first. */
  pages: OpenNotePage[];
}

export const OPEN_NOTE_TOPIC_MAX = 80;

/** As the reader reads it: a link in the mark's place is no callout. */
const CALLOUT = new RegExp(String.raw`^${CALLOUT_MARK_SOURCE}(?!\([^)]+\))[+-]?[ \t]*(.*)$`);

const isList = (b: Block | ListChild): b is ListBlock => b.type === "ul" || b.type === "ol";

/** A page as the reader reads it: each `[[link]]` a sign, so its text is no markdown and no card's id. */
interface ReadPage {
  blocks: Block[];
  /** The links as they are written, and as they show. */
  links: string[];
  linkTexts: string[];
  /** The cards each waiting lane holds. */
  laneCards: ReadonlyMap<readonly Block[], readonly string[]>;
}
function readPage(raw: string): ReadPage {
  const links: string[] = [];
  const body = splitFrontmatter(withoutSentinelDelimiters(raw)).body.replace(WIKILINK_WITH_LABEL_RE, (link) => `\x00WIKIPAGELINK${links.push(link) - 1}\x00`);
  const blocks = parseBlocks(body);
  return { blocks, links, linkTexts: links.map(wikiLinksAsText), laneCards: laneCardIds(blocks) };
}

/** The blocks inside a component that the reader draws, without the list items
 *  that the component draws itself, where a quote is text. */
function drawnBlocks({ name, attrs, children }: ComponentBlock, page: ReadPage): readonly Block[] {
  if (name === "Diagram" || name === "Embed") return [];
  // Drawn from its steps, its code or its tabs alone, when it has them.
  if (name === "Checklist" && parseChecklist(children).length) return [];
  if (name === "Diff" && firstCodeBlock(children)) return [];
  if (name === "CodeTabs") {
    const tabs = children.filter((b) => b.type === "component" && b.name === "Tab");
    if (tabs.length) return tabs;
  }
  if (name === "RunChecklist") return children.filter((b) => !isList(b));
  if (name === "RuleTree") {
    const tree = children.find(isList);
    return children.filter((b) => b !== tree);
  }
  if (name === "NextMoves") {
    return children.map((b) => (b.type === "component" && b.name === "Lane" ? { ...b, children: laneBlocks(b.children, page.laneCards.get(b.children) ?? []).filter((c) => !isList(c) || !isTaskList(c)) } : b));
  }
  // Their own items, with ordinary lists under them.
  const ownItems = name === "Timeline" || name === "DecisionLog" || name === "PageChain" || name === "StatusRows";
  if (ownItems || (name === "Steps" && checkPageFileRef((attrs.src ?? "").trim(), ["diagram"]) === "ok")) {
    return children.flatMap((b): Block[] => (isList(b) ? (b.nested ?? []).flatMap((under) => (under ?? []).filter(isList)) : [b]));
  }
  return children;
}

interface Callout {
  heading: string;
  body: string[];
}

function* calloutOf(lines: readonly string[]): Generator<Callout> {
  const opens = CALLOUT.exec(lines[0]!);
  if (opens) yield { heading: opens[2]!, body: lines.slice(1) };
}

/** The `> [!type]` callouts the reader draws, in the page's order. `shapes`: a list here
 *  can be drawn as a label grid (`readerShapesOn`). */
function* calloutsIn(page: ReadPage, blocks: readonly Block[] = page.blocks, shapes = true): Generator<Callout> {
  for (const block of blocks) {
    if (block.type === "component") yield* calloutsIn(page, drawnBlocks(block, page), shapes && SHAPE_TRANSPARENT.has(block.name));
    else if (block.type === "blockquote") yield* calloutOf(block.lines);
    else if (isList(block)) yield* calloutsInList(page, block, shapes, true);
  }
}

/** Those in a list: each item's text, then what is under it. */
function* calloutsInList(page: ReadPage, list: ListBlock, shapes: boolean, top: boolean): Generator<Callout> {
  const marked = list.items.some((item) => item.includes("[!"));
  const texts = top && marked ? list.items.map((item) => trailingCheck(item)?.[0] ?? item) : list.items;
  // A label grid prints its items' own text as text.
  const grid =
    marked && top && shapes && list.type === "ul" &&
    labelGridItems(texts, (k) => (list.nested?.[k] ?? []).some(isList), (label) => gridLabelText(label, page.linkTexts)) !== null;
  for (const [k, text] of texts.entries()) {
    if (marked && !grid) yield* calloutsInItem(text, true);
    for (const under of list.nested?.[k] ?? []) {
      if (isList(under)) yield* calloutsInList(page, under, shapes, false);
      else if (under.type === "paragraph") yield* calloutsInItem(under.text, false);
    }
  }
}

function* calloutsInItem(text: string, own: boolean): Generator<Callout> {
  if (!text.includes("[!")) return;
  for (const part of itemQuoteParts(text, own)) if (part.quote) yield* calloutOf(part.lines);
}

/** Inline markdown as the words the reader shows, with no `**` left over from
 *  bold text that runs over two lines. */
const shownText = (md: string) => readerCellText(wikiLinksAsText(md)).replace(/\*\*|~~/g, "").normalize("NFC");

/** One line of a note as the words the reader shows: no list sign, no markup. */
export const shownLine = (line: string) => shownText(flattenBlockLine(line));

const FENCE_LINE = /^\s*(?:`{3,}|~{3,})[\w-]*\s*$/;
const bodyText = (lines: string[]) =>
  lines.map((l) => (FENCE_LINE.test(l) ? "" : shownLine(l))).filter(Boolean).join(" ");

/** The words as whole words, in any case, over any white space. */
const wordsLookedFor = (text: string) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${text.normalize("NFC").trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+")}(?![\\p{L}\\p{N}])`,
    "giu",
  );

/** A text without the words looked for, and without what then hangs at its ends. */
function without(words: RegExp, text: string): string {
  const cut = text.replace(words, " ");
  if (cut === text) return text;
  const left = cut
    .replace(/[(«"]\s*[)»"]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s—–:;,.\-)]+/, "");
  // By hand: a pattern tied to the end starts over at every sign of a long run.
  let end = left.length;
  while (end > 0 && " —–:;,.-(".includes(left[end - 1]!)) end--;
  return left.slice(0, end).replace(/ (?:er|is|are)$/i, "");
}
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const saysSomething = (text: string) => LETTER_OR_DIGIT.test(text);

/** `text` without the sentences in front that hold signs only («. . . Bread»),
 *  so a long run of them is read once. */
function fromFirstWord(text: string): string {
  const first = text.search(LETTER_OR_DIGIT);
  if (first === -1) return "";
  const signs = text.slice(0, first);
  return text.slice(Math.max(...[". ", "! ", "? "].map((end) => signs.lastIndexOf(end))) + 1).trim();
}

function topicOf(heading: string, body: string, words: RegExp, text: string): string {
  let topic = without(words, heading);
  for (let rest = fromFirstWord(body); !saysSomething(topic) && rest; ) {
    const end = sentenceEnd(rest);
    topic = without(words, end === -1 ? rest : rest.slice(0, end)).replace(/\.$/, "");
    rest = end === -1 ? "" : fromFirstWord(rest.slice(end));
  }
  if (!saysSomething(topic)) topic = text;
  // A heading shown as it was written may open with a code name («feeId»).
  const chars = [...(topic === heading ? topic : topic.charAt(0).toUpperCase() + topic.slice(1))];
  if (chars.length <= OPEN_NOTE_TOPIC_MAX) return chars.join("");
  return `${chars.slice(0, OPEN_NOTE_TOPIC_MAX - 1).join("").replace(/\s+\S*$/, "")}…`;
}

/** What each note on a page is about, in the page's order. */
export function openNoteTopics(raw: string, text: string): string[] {
  const words = wordsLookedFor(text);
  const topics: string[] = [];
  if (!raw.includes("[!")) return topics;
  const page = readPage(raw);
  const asWritten = (md: string) => md.replace(/\x00WIKIPAGELINK(\d+)\x00/g, (_sign, i: string) => page.links[Number(i)]!);
  for (const { heading, body } of calloutsIn(page)) {
    const head = shownText(asWritten(heading));
    const lines = bodyText(body.map(asWritten));
    if (`${head} ${lines}`.search(words) === -1) continue;
    topics.push(topicOf(head, lines, words, text));
  }
  return topics;
}

interface Held {
  text: string;
  pages: Map<string, { mtimeMs: number | undefined; topics: string[] }>;
}
const byRoot = new Map<string, Held>();

/** Every page with such a note. Only a page that changed since last time is read. */
export async function openNotesOf(index: Pick<WikiIndex, "root" | "pages">, text: string): Promise<OpenNotes> {
  const before = byRoot.get(index.root);
  const known = before?.text === text ? before.pages : undefined;
  const held: Held = { text, pages: new Map() };
  const pages: OpenNotePage[] = [];
  for (const page of index.pages) {
    if (page.culled || !/\.mdx?$/i.test(page.relPath)) continue;
    let own = known?.get(page.relPath);
    if (!own || own.mtimeMs === undefined || own.mtimeMs !== page.mtimeMs) {
      own = { mtimeMs: page.mtimeMs, topics: openNoteTopics(await rawPage(join(index.root, page.relPath)), text).map(ownCopy) };
    }
    held.pages.set(page.relPath, own);
    if (own.topics.length) pages.push({ relPath: page.relPath, title: displayTitleOf(page), topics: own.topics });
  }
  byRoot.set(index.root, held);
  pages.sort((a, b) => b.topics.length - a.topics.length || a.title.localeCompare(b.title, "nb"));
  return { notes: pages.reduce((n, p) => n + p.topics.length, 0), pages };
}

/** A piece cut from a string keeps the whole page in memory; a copy does not. */
const ownCopy = (s: string) => Buffer.from(s).toString();

/** The page's text, or nothing when it was deleted since the wiki was listed. */
async function rawPage(file: string): Promise<string> {
  try {
    return await Bun.file(file).text();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw err;
  }
}

/** Tests only. */
export function __forgetOpenNotesForTest(): void {
  byRoot.clear();
}
