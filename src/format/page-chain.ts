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

/** A trailing «, dd.mm» (or «, dd.mm.yyyy») on a link's text. */
const DATE_TAIL_RE = /,\s*(\d{1,2}\.\d{1,2}(?:\.\d{4})?)\s*$/;

/** A link's text split at a trailing «, dd.mm»: «Jira-oppgavene, 29.09» →
 *  «Jira-oppgavene» and «29.09». No tail (or nothing before it) ⇒ the whole
 *  text and no date. */
export function splitChainLabel(text: string): { label: string; date: string | null } {
  const t = text.replace(/\s+/g, " ").trim();
  const m = DATE_TAIL_RE.exec(t);
  const label = m ? t.slice(0, m.index).trim() : "";
  return m && label ? { label, date: m[1]! } : { label: t, date: null };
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

/** One page of the chain as the reader reads it off the rendered list. */
export interface ChainStop {
  /** The link's text with its date tail split off. */
  label: string;
  date: string | null;
  /** The link, or null when the item's link does not resolve (the missing
   *  span) or the item holds no link: a grey dot and no link. */
  link: { href: string; page: string; relPath: string } | null;
  /** The page's `plan_status` from the listing; null when it has none. */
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

function stopHtml(s: ChainStop, lang: QuestionLanguage): string {
  const hc = HEAD_CARD_WORDS[lang];
  const word = s.link ? (planStateWord(s.status, lang) ?? hc.noStatus) : PAGE_CHAIN_WORDS[lang].missing;
  const state = s.link ? s.status?.trim() || "none" : "none";
  const label = escapeHtml(s.label);
  // The open page is no link: a link back to it is the one useless answer.
  const name =
    s.link && !s.here
      ? `<a class="wiki-link pc-label" href="${escapeHtml(s.link.href)}" data-wiki-page="${escapeHtml(s.link.page)}" data-relpath="${escapeHtml(s.link.relPath)}">${label}</a>`
      : s.link
        ? `<span class="pc-label" aria-current="page">${label}</span>`
        : `<span class="pc-label wiki-link-missing">${label}</span>`;
  return (
    `<li class="pc-stop pc-s-${escapeHtml(state)}${s.here ? " here" : ""}${s.link ? "" : " pc-missing"}">` +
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
