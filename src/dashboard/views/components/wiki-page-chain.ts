/// <reference lib="dom" />
/**
 * The reader's `<PageChain>` painter (D5 in mimir plan
 * muninn-wiki-effort-line-and-page-chain): reads each chain's rendered list
 * (`web-format.ts`: `ol.pc-list > li.pc-item`, each a page link or the
 * missing-link span) and draws the path beside it from the listing the rail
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
} from "../../../format/page-chain.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import { normalizeRel } from "./wiki-nav.ts";
import type { WikiListing } from "./wiki-filter.ts";

export interface PageChainInput {
  pages: readonly Pick<WikiListing, "relPath" | "plan_status">[];
  currentRelPath: string | null;
  lang: QuestionLanguage;
}

/** One chain's stops, read off its rendered list. */
export function chainStops(list: Element, input: PageChainInput): ChainStop[] {
  const status = new Map(input.pages.map((p) => [normalizeRel(p.relPath), p.plan_status?.trim() || null] as const));
  const open = input.currentRelPath ? normalizeRel(input.currentRelPath) : null;
  return Array.from(list.children)
    .filter((li) => li.classList.contains(PC_ITEM_CLASS))
    .map((li): ChainStop => {
      const a = li.querySelector("a.wiki-link[data-relpath]");
      const shown = a ?? li.querySelector(".wiki-link-missing") ?? li;
      const { label, date } = splitChainLabel(shown.textContent ?? "");
      const relPath = a?.getAttribute("data-relpath") ?? "";
      if (!a || !relPath) return { label, date, link: null, status: null, here: false };
      const key = normalizeRel(relPath);
      return {
        label,
        date,
        link: { href: a.getAttribute("href") ?? "", page: a.getAttribute("data-wiki-page") ?? "", relPath },
        status: status.get(key) ?? null,
        here: key === open,
      };
    });
}

/** Paint every `<PageChain>` under `root` (a peek card's copy is left as it is). */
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
