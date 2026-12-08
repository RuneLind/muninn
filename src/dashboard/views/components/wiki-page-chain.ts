/// <reference lib="dom" />
/**
 * The reader's `<PageChain>` painter (D5 in mimir plan
 * muninn-wiki-effort-line-and-page-chain): reads each chain's rendered list
 * (`web-format.ts`: `ol.pc-list > li.pc-item`) and draws the path beside it from the listing the rail
 * holds (`page-chain.ts`); the CSS hides the list once a path is drawn.
 *
 * Idempotent: a repaint replaces the path, read again off the list, which the
 * painter never changes. The shell paints after the article renders, and the
 * series controller's `repaintHeadCard` repaints when the listing lands or
 * refreshes after the article (`repaintPageChain`).
 */
import {
  PC_CLASS,
  PC_ITEM_CLASS,
  PC_LIST_CLASS,
  PC_PAINTED_CLASS,
  PC_PATH_CLASS,
  PC_TITLE_CLASS,
  pageChainPathHtml,
  splitChainLabel,
  type ChainStop,
  chainTailAfterLink,
  chainTailLength,
} from "../../../format/page-chain.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import { normalizeRel } from "./wiki-nav.ts";
import type { WikiListing } from "./wiki-filter.ts";

export interface PageChainInput {
  pages: readonly Pick<WikiListing, "relPath" | "plan_status">[];
  currentRelPath: string | null;
  lang: QuestionLanguage;
}

/** The item's one link, when the item is that link and nothing more but
 *  whitespace, a «, dd.mm» tail and a «(denne siden)» mark: the link (an
 *  anchor or the missing-link span) and the date the tail carries. Null for
 *  every other item, which is a text stop. */
function soleLink(li: Element): { el: Element; tailDate: string | null } | null {
  const elements = Array.from(li.children);
  if (elements.length !== 1) return null;
  const el = elements[0]!;
  if (!el.matches("a[href], .wiki-link-missing")) return null;
  let before = "";
  let after = "";
  let seen = false;
  for (const n of Array.from(li.childNodes)) {
    if (n === el) seen = true;
    else if (n.nodeType === 3) {
      if (seen) after += n.textContent ?? "";
      else before += n.textContent ?? "";
    }
  }
  if (before.trim()) return null;
  const tail = chainTailAfterLink(after);
  return tail ? { el, tailDate: tail.date } : null;
}

/** A text stop: the item's inline content as rendered, its links kept, its
 *  «, dd.mm» tail and «(denne siden)» mark cut where they sit in text after
 *  the last link (never inside a link's own text). */
function textStop(li: Element): ChainStop {
  const clone = li.cloneNode(true) as Element;
  const nodes: Text[] = [];
  const walk = (n: Node) => n.childNodes.forEach((c) => (c.nodeType === 3 ? nodes.push(c as Text) : walk(c)));
  walk(clone);
  // The text after the last link: the only place a tail is cut.
  let first = nodes.length;
  while (first > 0 && !nodes[first - 1]!.parentElement?.closest("a")) first--;
  const tail = nodes.slice(first);
  const tailText = tail.map((n) => n.data).join("");
  const lead = nodes.slice(0, first).map((n) => n.data).join("");
  let cut = chainTailLength(tailText, lead);
  const removed = tailText.slice(tailText.length - cut);
  for (let i = tail.length - 1; i >= 0 && cut > 0; i--) {
    const n = tail[i]!;
    const k = Math.min(cut, n.data.length);
    n.data = n.data.slice(0, n.data.length - k);
    cut -= k;
  }
  const date = /\d{1,2}\.\d{1,2}(?:\.\d{4})?/.exec(removed)?.[0] ?? null;
  const label = (clone.textContent ?? "").replace(/\s+/g, " ").trim();
  return { kind: "text", label, labelHtml: clone.innerHTML.trim(), date, link: null, status: null, here: false };
}

/** One chain's stops, read off its rendered list. An item that is one link
 *  (bar its tail) is a page link, a cross-wiki link (`wiki-xlink`,
 *  cross-wiki.ts), an http(s) link out, or the missing-link span, labelled by
 *  that link's own text; every other item is a text stop ({@link textStop}). */
export function chainStops(list: Element, input: PageChainInput): ChainStop[] {
  const status = new Map(input.pages.map((p) => [normalizeRel(p.relPath), p.plan_status?.trim() || null] as const));
  const open = input.currentRelPath ? normalizeRel(input.currentRelPath) : null;
  return Array.from(list.children)
    .filter((li) => li.classList.contains(PC_ITEM_CLASS))
    .map((li): ChainStop => {
      const sole = soleLink(li);
      if (!sole) return textStop(li);
      const a = sole.el;
      const own = splitChainLabel(a.textContent ?? "");
      const label = own.label;
      const date = sole.tailDate ?? own.date;
      const relPath = a.matches("a.wiki-link[data-relpath]") ? (a.getAttribute("data-relpath") ?? "") : "";
      if (relPath) {
        const key = normalizeRel(relPath);
        return {
          kind: "page",
          label,
          date,
          link: { href: a.getAttribute("href") ?? "", page: a.getAttribute("data-wiki-page") ?? "", relPath },
          status: status.get(key) ?? null,
          here: key === open,
        };
      }
      if (a.matches(".wiki-link-missing")) return { kind: "missing", label, date, link: null, status: null, here: false };
      if (a.matches("a.wiki-xlink[href]")) {
        const link = { href: a.getAttribute("href") ?? "", page: a.getAttribute("data-xwiki") ?? "", relPath: "", title: a.getAttribute("title") ?? undefined };
        return { kind: "cross", label, date, link, status: null, here: false };
      }
      // A link out of the wiki, as the server rendered it (http(s) only).
      if (a.matches("a[href^='http://'], a[href^='https://']"))
        return { kind: "external", label, date, link: { href: a.getAttribute("href") ?? "", page: "", relPath: "" }, status: null, here: false };
      // A lone in-page anchor is no stop of its own.
      return textStop(li);
    });
}

/** Paint every `<PageChain>` under `root`. A peek card's copy is skipped:
 *  `cloneBare` (wiki-ref-links.ts) has stripped it back to its list. */
export function paintPageChains(root: ParentNode, input: PageChainInput): void {
  root.querySelectorAll(`section.${PC_CLASS}`).forEach((section) => {
    if (section.closest(".wiki-ref-peek")) return;
    const list = section.querySelector(`:scope > ol.${PC_LIST_CLASS}`);
    if (!list) return;
    const html = pageChainPathHtml(chainStops(list, input), input.lang);
    section.querySelector(`:scope > .${PC_PATH_CLASS}`)?.remove();
    const title = section.querySelector(`:scope > .${PC_TITLE_CLASS}`);
    if (title) title.insertAdjacentHTML("afterend", html);
    else section.insertAdjacentHTML("afterbegin", html);
    section.classList.add(PC_PAINTED_CLASS);
  });
}
