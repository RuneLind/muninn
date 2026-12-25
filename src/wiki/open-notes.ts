/**
 * The notes on a wiki's pages that still wait for somebody: every callout
 * (`> [!type] Heading` and its lines) that holds the words a bot's `startPage`
 * block looks for (`openNote`). Each page's notes are kept until it changes.
 */
import { join } from "node:path";
import { sentenceEnd } from "../format/lead-sentence.ts";
import { displayTitleOf } from "./core/wiki-filter.ts";
import { plainSnippet } from "./find-everywhere.ts";
import { splitFrontmatter } from "./page-text.ts";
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

const FENCE = /^\s*(?:>\s?)*(`{3,}|~{3,})/;
const CALLOUT = /^\s*>\s*\[![\w-]+\][+-]?[ \t]*(.*)$/;
const QUOTED = /^\s*>[ \t]?/;

/** The callouts of a page, outside its code blocks. */
function* calloutsOf(raw: string): Generator<{ heading: string; body: string }> {
  const lines = splitFrontmatter(raw.replace(/\r\n?/g, "\n")).body.split("\n");
  let fence = "";
  for (let i = 0; i < lines.length; i++) {
    const mark = FENCE.exec(lines[i]!)?.[1];
    if (mark && (!fence || (mark.startsWith(fence) && /^[\s>`~]*$/.test(lines[i]!)))) fence = fence ? "" : mark;
    const opens = fence ? null : CALLOUT.exec(lines[i]!);
    if (!opens) continue;
    const body: string[] = [];
    while (i + 1 < lines.length && QUOTED.test(lines[i + 1]!)) body.push(lines[++i]!.replace(QUOTED, ""));
    yield { heading: opens[1]!, body: body.join("\n") };
  }
}

const wordsLookedFor = (text: string) =>
  new RegExp(text.normalize("NFC").trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"), "giu");

/** A text without the words looked for, and without what then hangs at its ends. */
function without(words: RegExp, text: string): string {
  const cut = text.replace(words, " ");
  if (cut === text) return text;
  return cut
    .replace(/[(«"]\s*[)»"]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s—–:;,.\-)]+/, "")
    .replace(/[\s—–:;,.\-(]+$/, "")
    .replace(/\s+(?:er|is|are)$/i, "");
}
const saysSomething = (text: string) => /[\p{L}\p{N}]/u.test(text);

function topicOf(heading: string, body: string, words: RegExp, text: string): string {
  let topic = without(words, heading);
  for (let rest = body.trim(); !saysSomething(topic) && rest; ) {
    const end = sentenceEnd(rest);
    topic = without(words, end === -1 ? rest : rest.slice(0, end)).replace(/\.$/, "");
    rest = end === -1 ? "" : rest.slice(end).trim();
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
  for (const { heading, body } of calloutsOf(raw)) {
    // Something in front, so a heading that opens with «14. » keeps its number.
    const head = plainSnippet(`x ${heading}`, Infinity).slice(2).normalize("NFC");
    const lines = plainSnippet(body, Infinity).normalize("NFC");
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
