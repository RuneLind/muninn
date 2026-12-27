/**
 * Take every link to one page out of another page's text, for undo (`undo.ts`;
 * plan `muninn-gardener-auto-apply`, D7). Pure: text in, text out.
 *
 *  - An entry in a frontmatter list (`sources:`) is removed.
 *  - In a `See also` line, and in a list line of the root `index.md`, the page is
 *    an entry: the line goes, or only this link when the line lists more pages.
 *    A `## See also` section left empty goes too. Which lines go whole:
 *    `goesWhole`; any other is read as running text.
 *  - Anywhere else the link is running text and becomes bold, or plain text
 *    where it already is bold. Code is left alone.
 *
 * What an apply's wire stage added (`wire.ts`) is removed, and the text is what
 * it was before. Not to the byte where the See also section was empty, nests its
 * list or holds a fence, or where a page without one did not end in text and `\n`.
 */
import { maskLineCodeSpans } from "../format/code-spans.ts";
import { frontmatterBodyLine } from "../format/frontmatter-fence.ts";
import { readerFencedLines } from "../format/markdown-ast.ts";
import { normalizeRelPath } from "../wiki/rel-path.ts";
import { extractMarkdownLinks, resolveMarkdownTargets } from "../wiki/store.ts";
import { extractWikilinks, wikilinkTarget } from "../wiki/wikilinks.ts";

export interface UnlinkOptions {
  /** The page being edited, wiki-relative. */
  relPath: string;
  /** The page being removed, wiki-relative. */
  target: string;
  /** The page a `[[wikilink]]` target names, as the wiki's index resolves it. */
  resolve: (target: string) => string | undefined;
}

interface Link {
  start: number;
  end: number;
  hit: boolean;
  text: string;
}

const WIKILINK = /!?\[\[([^[\]|\n]+)(?:\|([^[\]\n]*))?\]\]/g;
const MD_LINK = /!?\[([^\]\n]*)\]\([^)\n]+\)/g;
const LIST_MARKER = /^\s*[-*+]\s+/;
const SEE_ALSO_HEADING = /^##\s+(?:see also|se også)\s*$/i;
/** `See also: `, `**Se også:** `, with or without a list marker before it. */
const SEE_ALSO_LEAD = /^\s*(?:[-*+]\s+)?(?:\*\*|\*|_)?(?:see also|se også)\s*:?(?:\*\*|\*|_)?\s*:?\s*/i;
/** Between two entries of one line: `, `, ` · `, ` / `, ` + `, ` and `, `, and `. */
const SEPARATOR = /^(?:\s*[,;·/+&]\s*(?:(?:and|og)\s+)?|\s+(?:and|og)\s+)$/i;
/** After a line's only entry: nothing, or words about it. */
const NOTHING = /^\s*\.?\s*$/;
const DESCRIPTION = /^\s*(?:[—–(:]|-\s)/;
/** The lines muninn adds (`wire.ts`): `- [[Title]]`, and in the root index also
 *  `- [[Title]] — words`. */
const MUNINN_LINE = /^- \[\[[^[\]|]+\]\]\r?$/;
const MUNINN_CATALOG_LINE = /^- \[\[[^[\]|]+\]\](?: — .*)?\r?$/;

function linksOn(line: string, o: UnlinkOptions): Link[] {
  // A link that starts inside a code span is code; code in a link's label is not.
  const masked = maskLineCodeSpans(line);
  const links: Link[] = [];
  for (const m of line.matchAll(WIKILINK)) {
    if (masked[m.index] !== line[m.index]) continue;
    const name = wikilinkTarget(m[1]!);
    links.push({
      start: m.index,
      end: m.index + m[0].length,
      hit: name !== undefined && o.resolve(name) === o.target,
      text: m[2]?.trim() || name || m[1]!,
    });
  }
  for (const m of line.matchAll(MD_LINK)) {
    if (masked[m.index] !== line[m.index]) continue;
    const hit = resolveMarkdownTargets(o.relPath, extractMarkdownLinks(m[0])).includes(normalizeRelPath(o.target));
    if (hit) links.push({ start: m.index, end: m.index + m[0].length, hit, text: m[1]!.trim() || o.target });
  }
  return links.sort((a, b) => a.start - b.start);
}

/** Every link to the page on this line as bold or plain text. */
function toText(line: string, o: UnlinkOptions, plain = false): string {
  let out = "";
  let from = 0;
  for (const l of linksOn(line, o)) {
    if (!l.hit) continue;
    const before = maskLineCodeSpans(line.slice(0, l.start));
    const inBold = plain || /^#{1,6}\s/.test(line) || (before.split("**").length - 1) % 2 === 1;
    out += line.slice(from, l.start) + (inBold || l.text.includes("**") ? l.text : `**${l.text}**`);
    from = l.end;
  }
  return out + line.slice(from);
}

/** A line whose links are entries. Null when the whole line goes: `isWhole` says
 *  if what follows its only entry may go with it. */
function dropEntry(line: string, lead: number, o: UnlinkOptions, isWhole: (rest: string) => boolean): string | null {
  const links = linksOn(line, o);
  if (links[0]?.start !== lead) return toText(line, o);
  // The run of entries the line opens with.
  let last = 0;
  while (last + 1 < links.length && SEPARATOR.test(line.slice(links[last]!.end, links[last + 1]!.start))) last++;
  const run = links.slice(0, last + 1);
  const rest = line.slice(run[last]!.end);
  const kept = run.filter((l) => !l.hit);
  if (kept.length === 0) return isWhole(rest) ? null : toText(line, o);
  // Each kept entry keeps the separator in front of it, except the first.
  const entries = kept.map((l, i) => (i === 0 ? "" : line.slice(run[run.indexOf(l) - 1]!.end, l.start)) + line.slice(l.start, l.end));
  return toText(line.slice(0, lead) + entries.join("") + rest, o);
}

const indent = (line: string) => line.length - line.trimStart().length;

/** Can line `i` go on below it? Yes for deeper text, after an empty line too, and
 *  for anything right below but a list item or a heading. */
function goesOnBelow(lines: string[], i: number): boolean {
  const next = lines.slice(i + 1).find((l) => l.trim());
  if (next === undefined) return false;
  return indent(next) > indent(lines[i]!) || (next === lines[i + 1] && !LIST_MARKER.test(next) && !/^#{1,6}\s/.test(next));
}

/** May line `i`, whose only entries are the page, go with the `rest` after them?
 *  The whole table is in `unlink.test.ts`, «which lines go whole». */
function goesWhole(lines: string[], i: number, rest: string, isEntry: boolean, isIndex: boolean): boolean {
  if (isIndex && MUNINN_CATALOG_LINE.test(lines[i]!)) return true;
  // What is below muninn's line was there before it. A deeper list item right
  // below is read as a person's: `wire.ts` puts its line after the last `-` item.
  if (MUNINN_LINE.test(lines[i]!)) {
    const next = lines[i + 1] ?? "";
    return !(LIST_MARKER.test(next) && indent(next) > 0);
  }
  // A person's line: not when it goes on below, or its words hold another link.
  if (goesOnBelow(lines, i)) return false;
  return NOTHING.test(rest) || (isEntry && DESCRIPTION.test(rest) && !/\[|:\/\//.test(rest));
}

/** A frontmatter line without its entries for the page. Null when the line goes. */
function dropFromFrontmatter(line: string, o: UnlinkOptions): string | null {
  if (!linksOn(line, o).some((l) => l.hit)) return line;
  const isEntry = (item: string) => {
    const t = item.trim();
    const bare = /^(["']).*\1$/.test(t) ? t.slice(1, -1).trim() : t;
    const [l, more] = linksOn(bare, o);
    return !!l && !more && l.hit && l.start === 0 && l.end === bare.length;
  };
  const array = line.match(/^(\s*[^\s:]+:\s*\[)(.*)(\]\s*)$/);
  if (array) {
    const items = splitItems(array[2]!);
    const kept = items.filter((i) => !isEntry(i));
    if (kept.length < items.length) return toText(array[1]! + kept.join(",").trimStart() + array[3]!, o, true);
  }
  const item = line.match(/^\s*-\s+(.*)$/);
  return item && isEntry(item[1]!) ? null : toText(line, o, true);
}

/** The items of an inline array, bytes kept: a comma inside quotes is no cut. */
function splitItems(body: string): string[] {
  const items: string[] = [];
  let from = 0;
  let quote = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"') i++;
      else if (ch === quote) quote = "";
    } else if ((ch === '"' || ch === "'") && !body.slice(from, i).trim()) quote = ch;
    else if (ch === ",") {
      items.push(body.slice(from, i));
      from = i + 1;
    }
  }
  items.push(body.slice(from));
  return items;
}

/** Does the text still link to the page, outside code? Read the way the wiki's
 *  index reads links, over whole paragraphs, so a form missed above shows. */
export function linksTo(content: string, o: UnlinkOptions): boolean {
  const fenced = readerFencedLines(content);
  const lines = content.split("\n");
  const text = lines
    .map((l, i) => (fenced[i] ? "" : maskLineCodeSpans(l)))
    .join("\n");
  return (
    extractWikilinks(text).some((name) => o.resolve(name) === o.target) ||
    resolveMarkdownTargets(o.relPath, extractMarkdownLinks(text)).includes(normalizeRelPath(o.target)) ||
    // A link with code in its label, which the mask above cuts.
    lines.some((l, i) => !fenced[i] && linksOn(l, o).some((link) => link.hit))
  );
}

/** The page's text with no link to `target` left, or the same text when it had none. */
export function removeLinksTo(content: string, o: UnlinkOptions): string {
  const lines = content.split("\n");
  const bodyFrom = frontmatterBodyLine(content);
  const fenced = readerFencedLines(content);
  const isIndex = o.relPath === "index.md";
  const out: string[] = [];
  /** Where the open `See also` section starts in `out`, and whether it lost a line. */
  let section = -1;
  let lost = false;

  const closeSection = (atEnd: boolean) => {
    if (section !== -1 && lost && out.slice(section + 1).every((l) => !l.trim())) {
      out.length = section;
      if (atEnd && out[out.length - 1]) out.push(""); // the final newline
    }
    section = -1;
    lost = false;
  };

  lines.forEach((line, i) => {
    if (i < bodyFrom) {
      const kept = dropFromFrontmatter(line, o);
      if (kept !== null) return void out.push(kept);
      // A block list left with no item reads as null; `[]` keeps it a list.
      const key = out[out.length - 1]!;
      if (/^\s*[^\s:]+:\s*$/.test(key) && !/^\s*-\s/.test(lines[i + 1] ?? "")) out[out.length - 1] = `${key.trimEnd()} []`;
      return;
    }
    if (fenced[i]) return void out.push(line);
    if (/^#{1,6}\s/.test(line)) {
      closeSection(false);
      if (SEE_ALSO_HEADING.test(line.trimEnd())) section = out.length;
    }
    if (!linksOn(line, o).some((l) => l.hit)) return void out.push(line);
    const seeAlso = line.match(SEE_ALSO_LEAD)?.[0].length;
    const item = line.match(LIST_MARKER)?.[0].length;
    const lead = seeAlso ?? (section !== -1 || isIndex ? (item ?? (section !== -1 ? 0 : -1)) : -1);
    const isEntry = item !== undefined && seeAlso === undefined;
    const kept = lead === -1 ? toText(line, o) : dropEntry(line, lead, o, (rest) => goesWhole(lines, i, rest, isEntry, isIndex));
    if (kept === null) lost = true;
    else out.push(kept);
  });
  closeSection(true);
  return out.join("\n");
}
