/**
 * An answer cut into claims: a paragraph, a list item, a quote or a sum each.
 * Built on `parseBlocks`, so a claim is a block the reader sees as one.
 */
import { codeSpanContent, lineCodeSpanRanges } from "./code-spans.ts";
import { normalizeVerdictValue } from "./component-spec.ts";
import { replaceAngleLinks, replaceAnglePipeLinks, replaceMarkdownLinks } from "./linear-scan.ts";
import {
  headingLine,
  listItemLines,
  paragraphLines,
  parseBlocks,
  quoteLines,
  scanInlineComponents,
  type ListBlock,
} from "./markdown-ast.ts";

/** Raised when the same answer would give other claims, so that a stored check
 *  says which cut its numbers belong to. */
export const CLAIMS_VERSION = 1;

export interface Claim {
  /** Counts from 1. */
  n: number;
  /** What the reader sees, on one line. */
  text: string;
  /** The offset in the markdown right after the claim's last character. */
  end: number;
  /** The addresses it links to. */
  links: string[];
}

/** Shorter than this, a paragraph or a quote says nothing to check. */
const SHORT = 25;
/** A line that ends in «:» and is shorter than this only opens a list. */
const LEAD_IN = 90;

const URL_RE = /https?:\/\/(?:[^\s()<>"\u0000]|\([^\s()<>"\u0000]*\))+/g;
/** An address found in text, without what comes after it there: the end of a
 *  sentence, a quote, a table cell, or bold or italic text. */
export function bareAddress(found: string): string {
  let end = found.search(/[|«»]|$/);
  // By hand: a pattern tied to the end starts over at every sign of a long run.
  while (end > 0 && ".,:;!?*_~\"'’”…\\".includes(found[end - 1]!)) end--;
  return found.slice(0, end);
}
/** A link's address with a pair of brackets inside it. */
const BRACKETED_ADDRESS_RE = /\]\((?:[^()\s]|\([^()\s]*\))+\)/g;

/**
 * Markdown as the chat shows it, on one line. The steps are those of
 * `renderInline` (`src/web/web-format.ts`), in its order and line by line, so
 * what the chat prints as written (`<maks 5000 kr>`, `\*`) stays. Not as the
 * chat, on purpose: `<br>` is a space, a wikilink is its text, a `<Fact>` has
 * no button, and an address with brackets in it leaves nothing behind.
 * `links` collects the addresses.
 */
export function plainText(markdown: string, links?: string[]): string {
  return markdown
    .replace(/[\u0000\u0001]/g, "")
    .split("\n")
    .map((line) => plainLine(line, links))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function plainLine(line: string, links?: string[]): string {
  const kept: string[] = [];
  const restore = (text: string) => text.replace(/\u0000(\d+)\u0000/g, (_, k: string) => kept[+k]!);
  const keep = (text: string) => `\u0000${kept.push(restore(text)) - 1}\u0000`;
  const link = (url: string) => void (links && !links.includes(url) && links.push(url));

  let text = "";
  let at = 0;
  for (const span of lineCodeSpanRanges(line)) {
    text += line.slice(at, span.start) + keep(codeSpanContent(line, span));
    at = span.end;
  }
  text += line.slice(at);

  text = scanInlineComponents(text)
    .map((seg) => {
      if (seg.kind === "text" || seg.name === "Check" || seg.name === "Fact") return seg.text;
      const empty = seg.name === "Verdict" ? (normalizeVerdictValue(seg.attrs.value) === "yes" ? "Yes" : "No") : "";
      return keep(seg.text.trim() || empty);
    })
    .join("")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/!?\[\[(?:[^[\]|]*\|)?([^[\]|]*)\]\]/g, "$1");

  const angle = (whole: string, url: string, label = url) => (url.includes("\u0000") ? whole : `[${label}](${url})`);
  text = replaceAnglePipeLinks(text, angle);
  text = replaceAngleLinks(text, (whole, url) => angle(whole, url));

  text = text.replace(BRACKETED_ADDRESS_RE, (whole) => `${whole.slice(0, -1).replaceAll(")", "\u0001")})`);
  text = text.replace(/!\[([^[\]]+)\]\([^()]+\)/g, "!$1"); // a picture's address is no link
  text = replaceMarkdownLinks(text, (whole, label, target) => {
    if (target.includes("\u0000") && /^https?:/.test(target)) return whole;
    link(restore(target.replaceAll("\u0001", ")")).replace(/\s+"[^"]*"$/, ""));
    // An empty sign for the tag that stands there in the chat, which has none for a relative address.
    const tag = /^(?:https?:\/\/|#)/.test(target) ? keep("") : "";
    return tag + label + tag;
  }).replaceAll("\u0001", ")");
  if (links) for (const [url] of text.matchAll(URL_RE)) link(bareAddress(url));

  return restore(
    text
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/(?<!\w)\*([^*]+?)\*(?!\w)/g, "$1")
      .replace(/(?<!\w)_([^_]+?)_(?!\w)/g, "$1")
      .replace(/~~(.+?)~~/g, "$1"),
  );
}

const endsSentence = (text: string) => /[.!?…]["”»)]?$/.test(text);
const LINK_RE = /!?\[\[[^[\]]*\]\]|!?\[[^[\]]*\]\((?:[^()]|\([^()]*\))*\)|<https?:[^<>]*>|https?:\/\/[^\s<>]+/g;
/** Under a label, a link with at most this much text beside it names a source. */
const DESCRIPTION = 40;
/** A link's own text that is longer than this, or ends as a sentence, says something. */
const TITLE = 60;

/** «Kilder», «Sources» and the like at the start of a line, with what comes after the word. */
const LABEL_RE = /^(?:\p{Extended_Pictographic}|\d+[.)]|(?!\p{Extended_Pictographic})[^\p{L}\p{N}\u0001])*(?:Kilder?|Kildene|Kildeliste|Sources?)(?![\p{L}\p{N}]|[-‑][\p{L}\p{N}])(.*)$/iu;
/** A few words that go on with the label («i fagwikien», «used»), and then a sign,
 *  a link or the end. A line that ends as a sentence is one. */
const LABEL_REST_RE = /^(?:\s+(?:og|and|i|in|fra|from|på|on|brukt|used|som|jeg|we)(?: [\p{L}\p{N}]+){0,4})?(?=[^\p{L}\p{N}.!?]*(?:\u0001|$)|\s*[:–—(|-])/iu;

interface Said {
  hasLink: boolean;
  /** A link whose own text is a sentence. */
  inLink: boolean;
  /** Begins with the label, with little more than links after it. */
  label: boolean;
  /** The label has its sources beside it, as links or by name («Kilde: lånereglene»). */
  named: boolean;
  /** How much stands beside the links, without signs, «og» and «se». */
  length: number;
  /** A link, and a sign after it: «[Loans] – how long you may keep a book». */
  describes: boolean;
}

function said(line: string): Said {
  let inLink = false;
  const signed = line.replace(LINK_RE, (link) => {
    const title = /^!?\[([^[\]]*)\]/.exec(link)?.[1] ?? "";
    inLink ||= title.length > TITLE || endsSentence(title);
    return "\u0001";
  });
  const hasLink = signed.includes("\u0001");
  const words = signed
    .replace(/\([^()]{0,24}\)/g, " ")
    .replace(/(?<![\p{L}\p{N}])(?:og|and|se|see)(?![\p{L}\p{N}])/giu, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  const rest = LABEL_RE.exec(signed)?.[1];
  const more = rest === undefined ? null : LABEL_REST_RE.exec(rest);
  const after = more ? rest!.slice(more[0].length) : "";
  return {
    hasLink,
    inLink,
    label: !!more && words.length < DESCRIPTION,
    named: hasLink || (/[\p{L}\p{N}]/u.test(after) && !after.trimStart().startsWith("(")),
    length: words.length,
    describes: /^(?:\d+[.)]|[^\p{L}\p{N}\u0001])*\u0001[^\p{L}\p{N}\u0001]*[:–—(,-]/u.test(signed),
  };
}

/** What the lines above say about the next: `sources` under a label alone,
 *  `links` under one with its sources beside it. */
type Under = false | "links" | "sources";

/** Whether a line with no label only names sources: links and nothing else, or
 *  under a label alone a link with a few words about it. An item that is only a link
 *  is a claim («You can borrow:», «- [Films]»), except in a list under a label. */
function isSource(s: Said, under: Under, isItem: boolean, inList: boolean): boolean {
  if (!s.hasLink || (!under && s.inLink)) return false;
  if (s.length === 0) return !isItem || !!under || inList;
  return under === "sources" && s.length < (isItem || s.describes ? DESCRIPTION : SHORT);
}

const opensList = (text: string) => text.endsWith(":") && text.length < LEAD_IN && !/\d/.test(text);
/** «Nei, du får ikke gebyr så lenge …:» is the answer, also with a list under it. */
const ANSWER_RE = /^(?:Ja|Nei|Yes|No)(?![\p{L}\p{N}])/u;
/** A statement with a question at its end: «…, right?», «…, ikke sant?». */
const TAG_RE = /,\s*(?!(?:hv|wh|how|når))\p{L}+(?:['’]\p{L}+)?(?: \p{L}+)?\?$/iu;
/** One question and nothing before it. */
const isQuestion = (text: string) => text.endsWith("?") && !/[.!?]\s+[^\p{L}\p{N}]{0,8}\p{Lu}/u.test(text) && !TAG_RE.test(text);
/** «25 + 9 = 34» is a claim, however short. */
const isSum = (text: string) => /[=≈]/.test(text) && /\d/.test(text);
const isShort = (text: string) => text.length < SHORT && !isSum(text);

/** A line of a block, and where it stands in the answer. */
interface Line {
  text: string;
  at: number;
  /** How many characters of code were taken from its end. */
  taken?: number;
}
const toLines = (texts: readonly string[], from: readonly number[] | undefined): Line[] =>
  texts.flatMap((text, k) => (from?.[k] === undefined ? [] : [{ text, at: from[k] }]));

/** A fence's first line, with what stands before it in a list item («Run: ```sh»).
 *  «```card --new``` makes a card» is no fence. */
const FENCE_RE = /^(?:\s*`{3,}(?!`)(?!.*`{3})(.*)|(.*[^\s`])\s*`{3,}[\w+#.-]*\s*)$/;
const isBareFence = (line: string) => /^\s*`{3,}\s*$/.test(line);

/**
 * The parts of one block or list item with the code left out that the parser took
 * for text: a fence in a quote, after an item's marker, or cut off. A fence never
 * reaches into the next block or item, so no line there is lost by it. `cut`: one
 * that names its language is not closed here.
 */
function withoutCode(parts: Line[][]): { parts: Line[][]; cut: boolean } {
  const all = parts.flatMap((lines, part) => lines.map((line) => ({ ...line, part })));
  let left = all.filter((l) => FENCE_RE.test(l.text)).length;
  if (!left) return { parts, cut: false };
  const lastBare = all.findLastIndex((l) => isBareFence(l.text));
  let from = -1;
  const blank = (to: number) => {
    const first = all[from]!;
    const before = FENCE_RE.exec(first.text)![2] ?? "";
    first.taken = first.text.trimEnd().length - before.length;
    first.text = before;
    for (let k = from + 1; k <= to; k++) all[k]!.text = "";
    from = -1;
  };
  all.forEach(({ text }, k) => {
    const fence = FENCE_RE.exec(text);
    if (!fence) return;
    left--;
    if (from >= 0) {
      if (isBareFence(text)) blank(k);
    } else if (isBareFence(text) ? left % 2 === 1 : !fence[2] || lastBare > k) from = k;
    // One bare fence too many: the end of code that began in another block.
    else if (isBareFence(text)) all[k]!.text = "";
  });
  const cut = from >= 0;
  if (cut) blank(all.findLastIndex((l) => l.part === all[from]!.part));
  const out: Line[][] = parts.map(() => []);
  for (const line of all) out[line.part]!.push(line);
  return { parts: out, cut };
}

/** The delimiter row of a table that need not have a bar at its ends. */
const isDelimiterRow = (line: string) => line.includes("|") && /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/.test(line.trim());

/** The paragraphs in one part, without the rows of a table that was cut off or stands in a quote. */
function paragraphs(lines: Line[], afterTable = false): Line[][] {
  const out: Line[][] = [[]];
  let inTable = afterTable && !!lines[0]?.text.trim().startsWith("|");
  lines.forEach((line, k) => {
    const row = line.text.trim();
    inTable = row.includes("|") && (inTable || isDelimiterRow(lines[k + 1]?.text ?? "") || /^\|\s.*\|$/.test(row));
    if (inTable || !row) out.push([]);
    else out.at(-1)!.push(line);
  });
  return out.filter((p) => p.length);
}

const BADGE_RE = /^(\s*)<Verdict(?:\s+[A-Za-z][\w-]*="[^"]*")*\s*(?:\/>|>.*?<\/Verdict>)\s*/;

/**
 * The claims of an answer, in reading order. When in doubt a line is a claim: one
 * that is lost is never checked, and nobody is told. Left out: headings, a badge that
 * starts a claim and every other component, tables, code, lines that only name
 * sources, short lines that say nothing or only open a list, and a question
 * with its answer under it. A list item counts however short it is, and a short
 * answer takes its question along.
 */
export function claimsOf(markdown: string): Claim[] {
  const starts: number[] = [];
  let offset = 0;
  const lines = markdown.split("\n").map((line) => {
    starts.push(offset);
    offset += line.length + 1;
    return line.trimEnd();
  });
  const claims: Claim[] = [];

  const read = (part: Line[]) => {
    const source = part.map((l) => l.text).join("\n");
    const links: string[] = [];
    const text = plainText(source.replace(BADGE_RE, "$1"), links);
    // The badge still counts here: it can be the «Nei».
    const answers = !isShort(text) && ANSWER_RE.test(plainText(source));
    return { text, links, opens: opensList(text) && !answers, asks: isQuestion(text) && !answers };
  };
  /** Returns whether it made a claim. */
  const add = (part: Line[], isItem: boolean): boolean => {
    const { text, links, opens } = read(part);
    if (!text || opens || (!isItem && isShort(text))) return false;
    const last = part.at(-1)!;
    claims.push({ n: claims.length + 1, text, end: starts[last.at]! + lines[last.at]!.length - (last.taken ?? 0), links });
    return true;
  };

  // A question or a line that ends in «:», until we know what stands under it.
  let label: { part: Line[]; isItem: boolean } | undefined;
  /** The label had something else than a paragraph under it, or (`false`) nothing. */
  const closeLabel = (answered: boolean) => {
    if (label && !answered) add(label.part, label.isItem);
    label = undefined;
  };

  /** One paragraph, without its lines that only name sources. Returns what
   *  the lines after it stand under. */
  const addParagraph = (part: Line[], isItem: boolean, above: Under, inList = false): Under => {
    const each = part.map((l) => said(l.text));
    // Outside a list of sources, links over several lines are judged as one.
    if (!above && isSource(said(part.map((l) => l.text).join(" ")), above, isItem, inList)) return above;
    let under = above;
    let rest: Line[] = [];
    const flush = () => {
      if (rest.length && addText(rest, isItem)) under = false;
      rest = [];
    };
    part.forEach((line, k) => {
      const s = each[k]!;
      if (s.label) {
        flush();
        under = s.named ? "links" : "sources";
        return;
      }
      const before = rest.length ? plainText(rest.at(-1)!.text) : undefined;
      // «…, and you can read more in» goes on with the link on its next line.
      const goesOn = before === undefined ? !under : under !== "sources" && !endsSentence(before);
      if (!goesOn && isSource(s, under, isItem, inList)) return;
      rest.push(line);
      if (under !== "sources") return;
      const text = plainText(line.text);
      if (!isShort(text) && !opensList(text)) under = "links";
    });
    flush();
    return under;
  };

  const addText = (part: Line[], isItem: boolean): boolean => {
    const { text, opens, asks } = read(part);
    if (!text) return false;
    if (asks || opens) {
      closeLabel(false);
      label = { part, isItem };
      return false;
    }
    if (label && isShort(text)) {
      const both = [...label.part, ...part];
      label = undefined;
      return add(both, true);
    }
    closeLabel(true);
    return add(part, isItem);
  };

  const addList = (list: ListBlock, above: Under): Under => {
    const from = listItemLines(list);
    let under = above;
    list.items.forEach((item, k) => {
      const children = list.nested?.[k] ?? [];
      const own = [toLines(item.split("\n"), from?.[k]), ...children.map((c) => (c.type === "paragraph" ? toLines(c.text.split("\n"), paragraphLines(c)) : []))];
      const [first, ...rest] = withoutCode(own).parts;
      const addPart = (part: Line[], start: Under) => paragraphs(part).reduce((u, lines) => addParagraph(lines, true, u, !!above), start);
      const after = addPart(first!, under);
      let inItem = after;
      children.forEach((child, c) => {
        if (child.type === "paragraph") inItem = addPart(rest[c]!, inItem);
        else {
          closeLabel(true);
          if (child.type !== "code_block") inItem = addList(child, inItem);
        }
      });
      closeLabel(false);
      if (!after || !inItem) under = false;
      // What a label opens in an item with more under it ends with that item.
      else if (!children.length) under = after;
    });
    return under;
  };

  const lastFence = lines.findLastIndex((l) => FENCE_RE.test(l));
  let under: Under = false;
  let afterTable = false;
  for (const block of parseBlocks(markdown)) {
    if (block.type === "heading") {
      closeLabel(false);
      const s = said(lines[headingLine(block) ?? -1] ?? "");
      under = s.label && !s.named ? "sources" : false;
    } else if (block.type === "ul" || block.type === "ol") {
      closeLabel(true);
      under = addList(block, under);
    } else if (block.type === "blockquote") {
      const quoted = paragraphs(withoutCode([toLines(block.lines, quoteLines(block))]).parts[0]!).flat();
      if (quoted.length) under = addParagraph(quoted, false, under);
      else closeLabel(true);
    } else if (block.type === "text") {
      const all = toLines(block.lines, paragraphLines(block));
      const { parts, cut } = withoutCode([all]);
      for (const part of paragraphs(parts[0]!, afterTable)) under = addParagraph(part, false, under);
      // The answer was cut off inside its last code block: all after it is code.
      if (cut && lastFence <= (all.at(-1)?.at ?? -1)) break;
    } else closeLabel(block.type === "table" || block.type === "code_block");
    afterTable = block.type === "table";
  }
  closeLabel(false);
  return claims;
}
