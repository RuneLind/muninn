/**
 * An answer cut into claims: a paragraph, a list item, a quote or a sum each.
 * Built on `parseBlocks`, so a claim is a block the reader sees as one.
 */
import { codeSpanContent, lineCodeSpanRanges } from "./code-spans.ts";
import { normalizeVerdictValue } from "./component-spec.ts";
import { replaceAngleLinks, replaceAnglePipeLinks, replaceMarkdownLinks } from "./linear-scan.ts";
import {
  headingLine,
  isSeparatorRow,
  listItemLines,
  paragraphLines,
  parseBlocks,
  quoteLines,
  scanInlineComponents,
  type Block,
  type ListBlock,
  type ListChild,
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
export const bareAddress = (found: string): string => found.replace(/[|«»].*$/s, "").replace(/[.,:;!?*_~"'’”…\\]+$/, "");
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

const LINK_SIGN = "\u0001";
/** A line with one sign for each link. */
const withLinkSigns = (line: string) =>
  line.replace(
    /!?\[\[[^[\]]*\]\]|!?\[[^[\]]*\]\((?:[^()]|\([^()]*\))*\)|<https?:[^<>]*>|https?:\/\/[^\s<>]+/g,
    LINK_SIGN,
  );
/** Nothing but links, with «og», signs and a short bracket («(oppdatert 2025)») around them. */
const saysNothing = (signed: string) =>
  !/[\p{L}\p{N}]/u.test(signed.replace(/\([^()]{0,24}\)/g, "").replace(/(?<![\p{L}\p{N}])(?:og|and)(?![\p{L}\p{N}])/giu, ""));

/** «Kilder» or «Sources» on a line of its own, or with only links after it. */
function opensSourceList(line: string): boolean {
  const label = /^(?:\p{Extended_Pictographic}|[^\p{L}\p{Extended_Pictographic}\u0001])*(?:Kilder?|Sources?)(?![\p{L}\p{N}])(?:\s+(?:i|in)\s+(?:the\s+)?wiki(?:en)?(?!\p{L}))?(.*)$/iu.exec(withLinkSigns(line));
  return !!label && saysNothing(label[1]!);
}

const opensList = (text: string) => text.endsWith(":") && text.length < LEAD_IN && !/\d/.test(text);
/** One question and nothing before it. */
const isQuestion = (text: string) => text.endsWith("?") && !/[.!?]\s+\p{Lu}/u.test(text);
/** «25 + 9 = 34» is a claim, however short. */
const isSum = (text: string) => /[=≈]/.test(text) && /\d/.test(text);
const isShort = (text: string) => text.length < SHORT && !isSum(text);

/** A line of a block, and where it stands in the answer. */
interface Line {
  text: string;
  at: number;
}
const toLines = (texts: readonly string[], from: readonly number[] | undefined): Line[] =>
  texts.flatMap((text, k) => (from?.[k] === undefined ? [] : [{ text, at: from[k] }]));

/** Whether a line can stand in a list of sources: it is a link with anything
 *  after it, or has only a few words around one. */
function isSource(line: Line): boolean {
  const signed = withLinkSigns(line.text);
  if (!signed.includes(LINK_SIGN)) return false;
  return /^(?:\d+\.|[^\p{L}\p{N}\u0001])*\u0001/u.test(signed) || signed.replace(/[^\p{L}\p{N} ]/gu, "").trim().length < SHORT;
}
/** The same for the lines of one paragraph, where a short line may go with a link. */
const areSources = (lines: Line[]) => lines.some(isSource) && lines.every((l) => isSource(l) || isShort(plainText(l.text)));

function listIsSources(list: ListBlock): boolean {
  return list.items.every((item, k) => {
    const under = (list.nested?.[k] ?? []).filter((c) => c.type !== "code_block");
    const own = item.split("\n").map((text): Line => ({ text, at: 0 }));
    const name = under.length > 0 && isShort(plainText(item));
    return (areSources(own) || name) && under.every((c) => (c.type === "paragraph" ? areSources([{ text: c.text, at: 0 }]) : listIsSources(c)));
  });
}

/** Whether the lines being read stand under a label for sources. */
interface Sources {
  open: boolean;
}

/** `lines` without the list of sources in them, as the parts before and after it. */
function withoutSources(lines: Line[], sources: Sources): Line[][] {
  const label = lines.findIndex((l) => opensSourceList(l.text));
  const rest = (part: Line[]): Line[] => {
    if (!sources.open || !part.length) return part;
    if (areSources(part)) return [];
    sources.open = false;
    const first = part.findIndex((l) => !saysNothing(withLinkSigns(l.text)));
    return first < 0 ? [] : part.slice(first);
  };
  if (label < 0) return [rest(lines)];
  const before = rest(lines.slice(0, label));
  sources.open = true;
  return [before, rest(lines.slice(label + 1))];
}

const FENCE_RE = /^\s*(`{3,})([^`]*)$/;
/** The delimiter row of a table that need not have a bar at its ends. */
const isDelimiterRow = (line: string) => line.includes("|") && (isSeparatorRow(line) || /^\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(line));

/** The runs of ordinary text in `lines`: without blank lines, and without the
 *  tables and the code that the parser leaves as text (a table or a fence that
 *  was stopped, one in a quote). `openFence` is a fence still open at the end. */
function textRuns(lines: Line[]): { runs: Line[][]; openFence?: Line } {
  const runs: Line[][] = [[]];
  let fence = 0;
  let openFence: Line | undefined;
  let table = false;
  lines.forEach((line, k) => {
    const mark = FENCE_RE.exec(line.text);
    const wasOpen = fence > 0;
    if (mark && !wasOpen) [fence, openFence] = [mark[1]!.length, line];
    else if (mark && mark[1]!.length >= fence && !mark[2]!.trim()) [fence, openFence] = [0, undefined];
    table = line.text.includes("|") && (table || isDelimiterRow(lines[k + 1]?.text ?? ""));
    if (mark || wasOpen || table || line.text.trim() === "" || line.text.trim().startsWith("|")) runs.push([]);
    else runs.at(-1)!.push(line);
  });
  return { runs: runs.filter((r) => r.length), openFence };
}

/** The badge at the start of a line. */
const BADGE_RE = /^(\s*)<Verdict(?:\s+[A-Za-z][\w-]*="[^"]*")*\s*(?:\/>|>.*?<\/Verdict>)\s*/;

/**
 * The claims of an answer, in reading order. Left out: headings, a badge that
 * starts a line and every other component, tables, code, the list of sources,
 * short lines that say nothing or only open a list, and a question with its
 * answer under it. A list item counts however short it is, and a short answer
 * takes its question along.
 */
export function claimsOf(markdown: string): Claim[] {
  const lines = markdown.split("\n");
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const claims: Claim[] = [];

  const sourceOf = (part: Line[]) => part.map((l) => l.text.replace(BADGE_RE, "$1")).join("\n");
  const add = (part: Line[], isItem: boolean) => {
    const links: string[] = [];
    const text = plainText(sourceOf(part), links);
    if (!text || opensList(text) || (!isItem && isShort(text))) return;
    const last = part.at(-1)!.at;
    claims.push({ n: claims.length + 1, text, end: starts[last]! + lines[last]!.trimEnd().length, links });
  };

  // A question or a line that ends in «:», until we know what stands under it.
  let label: { part: Line[]; isItem: boolean } | undefined;
  /** The label had something else than a paragraph under it, or (`false`) nothing. */
  const closeLabel = (answered: boolean) => {
    if (label && !answered) add(label.part, label.isItem);
    label = undefined;
  };
  const addText = (part: Line[], isItem: boolean) => {
    if (!part.length) return;
    const text = plainText(sourceOf(part));
    if (!text) return;
    if (isQuestion(text) || opensList(text)) {
      closeLabel(false);
      label = { part, isItem };
    } else if (label && isShort(text)) {
      add([...label.part, ...part], true);
      label = undefined;
    } else {
      closeLabel(true);
      add(part, isItem);
    }
  };

  /** From a fence that never closes, all is code. */
  let inCode = false;
  const runsOf = (block: Line[]): Line[][] => {
    const { runs, openFence } = textRuns(block);
    if (openFence && /^ {0,3}`/.test(lines[openFence.at]!)) inCode = true;
    return runs;
  };

  const addList = (list: ListBlock, sources: Sources) => {
    const from = listItemLines(list);
    if (sources.open && listIsSources(list)) return;
    // Under a label, items that are only links say nothing, whatever follows them.
    let onlyLinks = sources.open;
    sources.open = false;
    list.items.forEach((item, k) => {
      const under: ListChild[] = list.nested?.[k] ?? [];
      const own = toLines(item.split("\n"), from?.[k]);
      onlyLinks &&= under.length === 0 && saysNothing(withLinkSigns(item));
      if (inCode || onlyLinks) return;
      const inItem: Sources = { open: false };
      for (const part of withoutSources(runsOf(own).flat(), inItem)) addText(part, true);
      if (own[0] && opensSourceList(own[0].text)) onlyLinks = true;
      for (const child of under) {
        if (inCode) break;
        if (child.type === "paragraph") {
          for (const run of runsOf(toLines(child.text.split("\n"), paragraphLines(child)))) {
            for (const part of withoutSources(run, inItem)) addText(part, true);
          }
        } else {
          closeLabel(true);
          if (child.type !== "code_block") addList(child, inItem);
        }
      }
      closeLabel(false);
    });
  };

  const sources: Sources = { open: false };
  const addBlock = (block: Block) => {
    if (inCode) return;
    if (block.type === "heading") {
      closeLabel(false);
      sources.open = opensSourceList(lines[headingLine(block) ?? -1] ?? "");
    } else if (block.type === "ul" || block.type === "ol") {
      closeLabel(true);
      addList(block, sources);
    } else if (block.type === "blockquote") {
      closeLabel(true);
      const quoted = runsOf(toLines(block.lines, quoteLines(block))).flat();
      for (const part of withoutSources(quoted, sources)) if (part.length) add(part, false);
    } else if (block.type === "text") {
      const all = toLines(block.lines, paragraphLines(block));
      for (const run of runsOf(all)) {
        for (const part of withoutSources(run, sources)) addText(part, false);
      }
    } else closeLabel(block.type === "table" || block.type === "code_block");
  };
  parseBlocks(markdown).forEach(addBlock);
  closeLabel(false);
  return claims;
}
