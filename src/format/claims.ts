/**
 * An answer cut into claims: a paragraph, a list item, a quote or a sum each.
 * Built on `parseBlocks`, so a claim is a block the reader sees as one.
 */
import { codeSpanContent, lineCodeSpanRanges } from "./code-spans.ts";
import {
  headingLine,
  listItemLines,
  paragraphLines,
  parseBlocks,
  quoteLines,
  type Block,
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

const LINK_RE = /(!?)\[([^[\]]*)\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"]*")?\)/g;
const URL_RE = /https?:\/\/(?:[^\s()<>"]|\([^\s()<>"]*\))+/g;

/** Markdown as its reader sees it, on one line: links and wikilinks as their
 *  text, code as written, the signs for emphasis and the tags gone. `links`
 *  collects the addresses. */
export function plainText(markdown: string, links?: string[]): string {
  const kept: string[] = [];
  const keep = (text: string) => `\u0000${kept.push(text) - 1}\u0000`;
  const link = (url: string) => void (links && !links.includes(url) && links.push(url));

  const line = markdown.replace(/\u0000/g, "").replace(/\s+/g, " ").trim();
  let text = "";
  let at = 0;
  for (const span of lineCodeSpanRanges(line)) {
    text += line.slice(at, span.start) + keep(codeSpanContent(line, span));
    at = span.end;
  }
  text += line.slice(at);

  text = text
    .replace(/\\([\\`*_|~[\]<>])/g, (_, c: string) => keep(c))
    .replace(/!?\[\[(?:[^[\]|]*\|)?([^[\]|]*)\]\]/g, "$1")
    .replace(LINK_RE, (_, image: string, label: string, url: string) => {
      if (!image) link(url);
      return label;
    })
    .replace(/<(https?:\/\/[^\s<>|]+)(?:\|([^<>]*))?>/g, (_, url: string, label?: string) => {
      link(url);
      return label ?? keep(url);
    })
    .replace(URL_RE, (url) => {
      const address = url.replace(/[.,:;!?]+$/, "");
      link(address);
      return keep(address) + url.slice(address.length);
    })
    .replace(/<\/?[A-Za-z][^<>]*>/g, "")
    .replace(/\*\*|~~|__/g, "")
    // `*x*` and `_x_` are emphasis; `2 * 3`, `2*3` and `user_id` are text.
    .replace(/(?<![\p{L}\p{N}])[*_](?=\S)|(?<=\S)[*_](?![\p{L}\p{N}])/gu, "");
  return text.replace(/\u0000(\d+)\u0000/g, (_, k: string) => kept[+k]!).replace(/\s+/g, " ").trim();
}

/** «Kilder» or «Sources» on a line of its own, or with only links after it. */
function opensSourceList(line: string): boolean {
  const label = /^\s*(?:#{1,6}\s+)?\**(?:Kilder|Sources)\**\s*(:?)\**\s*(.*)$/i.exec(line);
  if (!label) return false;
  const rest = label[2]!.replace(LINK_RE, "");
  return !/[\p{L}\p{N}]/u.test(rest) && (label[2] === "" || label[1] === ":");
}

const opensList = (text: string) => text.endsWith(":") && text.length < LEAD_IN && !/\d/.test(text);
/** «25 + 9 = 34» is a claim, however short. */
const isSum = (text: string) => /[=≈]/.test(text) && /\d/.test(text);

/**
 * The claims of an answer, in reading order. Left out: headings, the badge at
 * the top and every other component, tables, code, the list of sources, and
 * short lines that say nothing or only open a list. A list item counts
 * however short it is.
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

  const add = (source: string, lastLine: number | undefined, isItem: boolean) => {
    const links: string[] = [];
    const text = plainText(source, links);
    if (lastLine === undefined || !text || opensList(text)) return;
    if (!isItem && text.length < SHORT && !isSum(text)) return;
    claims.push({ n: claims.length + 1, text, end: starts[lastLine]! + lines[lastLine]!.trimEnd().length, links });
  };

  const addList = (list: ListBlock) => {
    const from = listItemLines(list);
    list.items.forEach((item, k) => {
      add(item, from?.[k]?.at(-1), true);
      for (const child of list.nested?.[k] ?? []) {
        if (child.type === "paragraph") add(child.text, paragraphLines(child)?.at(-1), false);
        else if (child.type !== "code_block") addList(child);
      }
    });
  };

  let inSources = false;
  const addBlock = (block: Block) => {
    if (block.type === "heading") {
      inSources = opensSourceList(lines[headingLine(block) ?? -1] ?? "");
      return;
    }
    if (inSources) return;
    if (block.type === "ul" || block.type === "ol") addList(block);
    else if (block.type === "blockquote") {
      const last = block.lines.findLastIndex((l) => l.trim() !== "");
      add(block.lines.join("\n"), quoteLines(block)?.[last], false);
    } else if (block.type === "text") {
      const from = paragraphLines(block);
      let paragraph: string[] = [];
      const close = (next: number) => {
        if (paragraph.length) add(paragraph.join("\n"), from?.[next - 1], false);
        paragraph = [];
      };
      for (const [k, line] of block.lines.entries()) {
        const sources = opensSourceList(line);
        if (sources || line.trim() === "") close(k);
        else paragraph.push(line);
        if (sources) {
          inSources = true;
          return;
        }
      }
      close(block.lines.length);
    }
  };
  parseBlocks(markdown).forEach(addBlock);
  return claims;
}
