/**
 * The notes on a wiki's pages that still wait for somebody: every callout
 * (`> [!type] Heading` and its lines) that holds the words a bot's `startPage`
 * block looks for (`openNote`). Each page's notes are kept until it changes.
 */
import { join } from "node:path";
import { sentenceEnd } from "../format/lead-sentence.ts";
import { firstCodeBlock, parseBlocks, parseChecklist, type Block, type ComponentBlock } from "../format/markdown-ast.ts";
import { withoutSentinelDelimiters } from "../format/markdown-core.ts";
import { readerCellText } from "../web/web-format.ts";
import { displayTitleOf } from "./core/wiki-filter.ts";
import { wikiLinksAsText } from "./decision-text.ts";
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

/** The blocks inside a component that the reader draws. */
function drawnBlocks({ name, children }: ComponentBlock): readonly Block[] {
  if (name === "Diagram" || name === "Embed") return [];
  // Drawn from its steps, its code or its tabs alone, when it has them.
  if (name === "Checklist" && parseChecklist(children).length) return [];
  if (name === "Diff" && firstCodeBlock(children)) return [];
  if (name === "CodeTabs") {
    const tabs = children.filter((b) => b.type === "component" && b.name === "Tab");
    if (tabs.length) return tabs;
  }
  return children;
}

/** The `> [!type]` callouts the reader draws, in the page's order. */
function* calloutsIn(blocks: readonly Block[]): Generator<{ heading: string; body: string[] }> {
  for (const block of blocks) {
    if (block.type === "component") yield* calloutsIn(drawnBlocks(block));
    const opens = block.type === "blockquote" ? CALLOUT.exec(block.lines[0]!) : null;
    if (opens) yield { heading: opens[2]!, body: (block as { lines: string[] }).lines.slice(1) };
  }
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
  for (const { heading, body } of calloutsIn(parseBlocks(splitFrontmatter(withoutSentinelDelimiters(raw)).body))) {
    const head = shownText(heading);
    const lines = bodyText(body);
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
