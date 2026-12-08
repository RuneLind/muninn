/**
 * `<PageChain title="…">` (D5 in mimir plan muninn-wiki-effort-line-and-page-chain):
 * a hand-written chain of pages in reading order. The server renders it as a
 * titled ordered list (`web-format.ts`); the reader paints a path over it
 * (`views/components/wiki-page-chain.ts`) from {@link pageChainPathHtml}: one
 * dot per page coloured by that page's `plan_status` with the series bar's
 * tokens, the open page marked, and «page K of N · next: …» above.
 *
 * Pure and browser-safe: the words, the label split and the path's HTML.
 */

import { maskLineCodeSpans } from "./code-spans.ts";
import { readerFencedLines } from "./markdown-ast.ts";
import { escapeHtml } from "./markdown-core.ts";
import type { QuestionLanguage } from "./question-labels.ts";
import { HEAD_CARD_WORDS, planStateWord } from "./quiet-header.ts";

export const PC_CLASS = "page-chain";
export const PC_TITLE_CLASS = "pc-title";
export const PC_LIST_CLASS = "pc-list";
export const PC_ITEM_CLASS = "pc-item";
/** The painted path, and the class the section gets once it carries one
 *  (the CSS hides the list behind it). */
export const PC_PATH_CLASS = "pc-path";
export const PC_PAINTED_CLASS = "pc-painted";
/** The painter's chrome: a peek drops it and shows the list as written
 *  (`PEEK_PAGE_CHAIN_CHROME` in wiki-ref-links.ts, pinned equal by a test). */
export const PAGE_CHAIN_CHROME_CLASSES = [PC_PATH_CLASS] as const;

/** A trailing «, dd.mm» (or «, dd.mm.yyyy») on a link's text. */
const DATE_TAIL_RE = /,\s*(\d{1,2}\.\d{1,2}(?:\.\d{4})?)\s*$/;
/** A trailing «(denne siden)» / «(this page)»: how an author marks the page
 *  itself in a plain-text item. */
const THIS_PAGE_TAIL_RE = /\s*\((?:denne siden|this page)\)\s*$/i;

/** An item's text split at a trailing «, dd.mm»: «Jira-oppgavene, 29.09» →
 *  «Jira-oppgavene» and «29.09», a trailing «(denne siden)» dropped first. No
 *  tail (or nothing before it) ⇒ the whole text and no date. */
export function splitChainLabel(text: string): { label: string; date: string | null } {
  const t = text.replace(/\s+/g, " ").trim().replace(THIS_PAGE_TAIL_RE, "");
  const m = DATE_TAIL_RE.exec(t);
  const label = m ? t.slice(0, m.index).trim() : "";
  return m && label ? { label, date: m[1]! } : { label: t, date: null };
}

/** The text after an item's one link, when it is only what an item may carry
 *  beside its link: whitespace, a «, dd.mm» tail, a «(denne siden)» mark.
 *  `{ date }` (null without a tail) when it is; null when it holds anything
 *  else, which makes the item a text stop. */
const AFTER_LINK_RE = /^\s*(?:,\s*(\d{1,2}\.\d{1,2}(?:\.\d{4})?))?\s*(?:\((?:denne siden|this page)\))?\s*$/i;
export function chainTailAfterLink(text: string): { date: string | null } | null {
  const m = AFTER_LINK_RE.exec(text);
  return m ? { date: m[1] ?? null } : null;
}

/** How long a trailing «, dd.mm» and «(denne siden)» run at the end of
 *  `text` (0 when neither is there, or nothing comes before them in `before`
 *  and `text`): the part a
 *  text stop cuts off its inline content, the same split as {@link splitChainLabel}. */
export function chainTailLength(text: string, before = ""): number {
  const mark = THIS_PAGE_TAIL_RE.exec(text);
  const rest = mark ? text.slice(0, mark.index) : text;
  const m = DATE_TAIL_RE.exec(rest);
  const cut = m ? rest.slice(0, m.index) : rest;
  return cut.trim() || before.trim() ? text.length - cut.length : 0;
}

export const PAGE_CHAIN_WORDS: Record<
  QuestionLanguage,
  { at: (k: number, n: number, next: string) => string; last: (n: number) => string; pages: (n: number) => string; missing: string }
> = {
  no: {
    at: (k, n, next) => `siden er nr. ${k} av ${n} · neste: ${next}`,
    last: (n) => `nr. ${n} av ${n}`,
    pages: (n) => `${n} ${n === 1 ? "side" : "sider"}`,
    missing: "ingen side",
  },
  en: {
    at: (k, n, next) => `page ${k} of ${n} · next: ${next}`,
    last: (n) => `page ${n} of ${n}`,
    pages: (n) => `${n} ${n === 1 ? "page" : "pages"}`,
    missing: "no such page",
  },
};

/** What an item holds. An item that is one link and nothing more (bar a
 *  «, dd.mm» tail and a «(denne siden)» mark) is a page of this wiki, a page
 *  of another wiki (a cross-wiki path, `wiki-xlink`), an http(s) link out of
 *  the wiki, or a link that does not resolve (the missing span). Every other
 *  item (text, text with links in it, two links, a lone in-page anchor) is
 *  `text`. */
export type ChainStopKind = "page" | "cross" | "external" | "missing" | "text";

/** One stop of the chain as the reader reads it off the rendered list. */
export interface ChainStop {
  kind: ChainStopKind;
  /** The stop's text with its date tail split off: the one link's text, or
   *  for a `text` stop the whole item's. */
  label: string;
  /** A `text` stop's inline content as the server rendered it, its links
   *  kept and its date tail cut (`wiki-page-chain.ts`, read off the DOM, so
   *  already safe HTML). Drawn in place of the escaped label when set. */
  labelHtml?: string;
  date: string | null;
  /** `page`: the link into this wiki. `cross`: the link out (`page` is the
   *  other wiki's name, `relPath` empty). `external`: the http(s) href
   *  (`page` and `relPath` empty). Null for `missing` and `text`. */
  link: { href: string; page: string; relPath: string; title?: string } | null;
  /** The page's `plan_status` from the listing; null when it has none, and
   *  always for a stop that is no page of this wiki. */
  status: string | null;
  /** The open page, by relPath. */
  here: boolean;
}

/** The line above the path: «page K of N · next: <label>», «page N of N» on
 *  the last page, «N pages» on a page that is not in the chain. The first
 *  stop that is the open page counts. */
export function pageChainHead(stops: readonly ChainStop[], lang: QuestionLanguage): string {
  const w = PAGE_CHAIN_WORDS[lang];
  const k = stops.findIndex((s) => s.here);
  if (k < 0) return w.pages(stops.length);
  if (k === stops.length - 1) return w.last(stops.length);
  return w.at(k + 1, stops.length, stops[k + 1]!.label);
}

/** The class each kind adds to its stop; a page adds none. */
const KIND_CLASS: Record<ChainStopKind, string> = { page: "", cross: " pc-cross", external: " pc-ext", missing: " pc-missing", text: " pc-text" };

function stopHtml(s: ChainStop, lang: QuestionLanguage): string {
  const hc = HEAD_CARD_WORDS[lang];
  const page = s.kind === "page" && s.link ? s.link : null;
  // «ingen side» is the missing link's word alone; a stop that is no page of
  // this wiki has a neutral dot and no status.
  const word = page ? (planStateWord(s.status, lang) ?? hc.noStatus) : s.kind === "missing" ? PAGE_CHAIN_WORDS[lang].missing : hc.noStatus;
  const state = page ? s.status?.trim() || "none" : "none";
  const label = escapeHtml(s.label);
  let name: string;
  if (page && !s.here)
    name = `<a class="wiki-link pc-label" href="${escapeHtml(page.href)}" data-wiki-page="${escapeHtml(page.page)}" data-relpath="${escapeHtml(page.relPath)}">${label}</a>`;
  // The open page is no link: a link back to it is the one useless answer.
  else if (page) name = `<span class="pc-label" aria-current="page">${label}</span>`;
  // Out to the other wiki as the item linked, never a `wiki-link`: the shell
  // reads those as pages of the wiki on screen (cross-wiki.ts).
  else if (s.kind === "cross" && s.link)
    name = `<a class="wiki-xlink pc-label" href="${escapeHtml(s.link.href)}" data-xwiki="${escapeHtml(s.link.page)}"${s.link.title ? ` title="${escapeHtml(s.link.title)}"` : ""}>${label}</a>`;
  // Out of the wiki as every external link in the reader opens (web-format.ts),
  // and only http(s): the safe-href rule.
  else if (s.kind === "external" && s.link && /^https?:\/\//i.test(s.link.href))
    name = `<a class="pc-label" href="${escapeHtml(s.link.href)}" target="_blank" rel="noopener">${label}</a>`;
  else if (s.kind === "missing") name = `<span class="pc-label wiki-link-missing">${label}</span>`;
  // A text stop shows the item as written, every link in it kept.
  else name = `<span class="pc-label">${s.kind === "text" && s.labelHtml !== undefined ? s.labelHtml : label}</span>`;
  return (
    `<li class="pc-stop pc-s-${escapeHtml(state)}${s.here ? " here" : ""}${KIND_CLASS[s.kind]}">` +
    `<span class="pc-dot" role="img" aria-label="${escapeHtml(word)}" title="${escapeHtml(`${s.label} — ${word}`)}"></span>` +
    name +
    (s.date ? `<span class="pc-date">${escapeHtml(s.date)}</span>` : "") +
    (s.here ? `<span class="pc-here">${escapeHtml(hc.thisPage)}</span>` : "") +
    `</li>`
  );
}

/** The painted path: the head line, then one stop per page in order. */
export function pageChainPathHtml(stops: readonly ChainStop[], lang: QuestionLanguage): string {
  return (
    `<div class="${PC_PATH_CLASS}"><div class="pc-head">${escapeHtml(pageChainHead(stops, lang))}</div>` +
    `<ol class="pc-track">${stops.map((s) => stopHtml(s, lang)).join("")}</ol></div>`
  );
}

/** A `<PageChain>` opener or closer that owns its line, as a block component's does. */
const PAGE_CHAIN_OPEN_RE = /^[ \t]*<PageChain(?:[ \t]+(?:[^>"']|"[^"\n]*"|'[^'\n]*')*)?>[ \t]*\r?$/;
const PAGE_CHAIN_CLOSE_RE = /^[ \t]*<\/PageChain>[ \t]*\r?$/;
/** A markdown link, not an image: its label and its target as written. */
const PATH_LINK_RE = /(?<!!)\[([^\]\n|]+)\]\(([^()\n]*)\)/g;

/** One `[label](href)` inside a `<PageChain>` block: where it sits in the text. */
export interface ChainLinkSpan {
  start: number;
  end: number;
  label: string;
  href: string;
}

/**
 * Every `[label](href)` on the lines of a real `<PageChain>` block: the opener
 * and closer each own a line outside a code fence (the reader's fences,
 * `readerFencedLines`), and a link inside an inline code span or a fenced line
 * is none. `renderWikiHtml` resolves each relative to the page, as the index
 * graph reads every markdown link; the link's source stays the literal, so code
 * shows the bytes on disk.
 */
export function pageChainLinkSpans(markdown: string): ChainLinkSpan[] {
  if (!markdown.includes("<PageChain")) return [];
  const lines = markdown.split("\n");
  const fenced = readerFencedLines(markdown);
  const out: ChainLinkSpan[] = [];
  let inBlock = false;
  let offset = 0;
  for (const [k, line] of lines.entries()) {
    const at = offset;
    offset += line.length + 1;
    if (fenced[k]) continue;
    if (!inBlock) {
      inBlock = PAGE_CHAIN_OPEN_RE.test(line);
      continue;
    }
    if (PAGE_CHAIN_CLOSE_RE.test(line)) {
      inBlock = false;
      continue;
    }
    for (const m of maskLineCodeSpans(line).matchAll(PATH_LINK_RE))
      out.push({ start: at + m.index, end: at + m.index + m[0].length, label: m[1]!, href: m[2]!.trim() });
  }
  return out;
}
