/// <reference lib="dom" />
/**
 * The source panel's elements. A sentence, a claim and the missing words come
 * from a page or a model: each is set as text, never as HTML.
 */
import { headingOf, pageUrl, type PanelAnswer, type SourceCard } from "./source-panel-model.ts";
import type { PanelTexts } from "./source-panel-texts.ts";

type Child = Node | string | null | undefined | false;

export function el(tag: string, className: string, ...children: Child[]): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter((c): c is Node | string => !!c));
  return node;
}

export function button(className: string, text: string, press: () => void): HTMLButtonElement {
  const node = el("button", className, text) as HTMLButtonElement;
  node.type = "button";
  node.addEventListener("click", press);
  return node;
}

/** A mark as it stands in the answer, for the key and the cards. */
export function sign(kind: "full" | "half" | "red" | "none", no?: number): HTMLElement {
  const node = el("span", `src-sign src-${kind}`);
  node.dataset.sign = String(no ?? (kind === "red" ? "!" : kind === "none" ? "?" : 1));
  node.setAttribute("aria-hidden", "true");
  return node;
}

export function keyOf(t: PanelTexts): HTMLElement {
  const entry = (kind: "full" | "half" | "red" | "none") => el("span", "", sign(kind), t[kind]);
  return el("div", "src-key", entry("full"), entry("half"), entry("red"), entry("none"), el("p", "", t.noMark));
}

/** The sentence with the page around it, or a table row by its cells. */
function quote(card: SourceCard): HTMLElement {
  const { around, row } = card.place;
  const box = el("div", "src-quote");
  if (!row) {
    box.append(
      around.moreBefore ? "… " : "", around.before,
      el("mark", "", around.sentence),
      around.after, around.moreAfter ? " …" : "",
    );
    return box;
  }
  const beside = (text: string, more: string) => text.trim() && el("p", "src-near", more, text.trim());
  const cells = el("dl", "src-row");
  row.cells.forEach((cell, i) => cells.append(el("div", "", el("dt", "", row.columns[i] ?? ""), el("dd", "", el("mark", "", cell)))));
  box.append(...[beside(around.before, around.moreBefore ? "… " : ""), cells, beside(around.after, "")].filter((c): c is HTMLElement => !!c));
  if (around.after.trim() && around.moreAfter) box.lastElementChild!.append(" …");
  return box;
}

/** What the answer says, on a red card, and the words the place lacks, on a half one. */
export function misfits(card: SourceCard, t: PanelTexts): HTMLElement[] {
  if (card.kind === "red") {
    return card.claims.map((c) => el("p", "src-says", el("b", "", t.answerSays), " ", el("span", "", c.text)));
  }
  return card.claims.filter((c) => c.mark === "half").map((c) => {
    const words = c.missing.map(t.quote);
    const said = words.length ? t.lacks(words.length > 1 ? words.slice(0, -1).join(", ") + t.and + words.at(-1) : words[0]!) : t.lacksSomething;
    // Which of the claims lacks them is only a question when there are several.
    return el("p", "src-lacks", said, card.claims.length > 1 && el("small", "", t.quote(c.text)));
  });
}

export interface CardHost {
  t: PanelTexts;
  /** What was learnt of the page when it was opened. */
  note: (card: SourceCard) => string;
  /** The page cannot be shown beside the answer: the card links to it. */
  refused: () => boolean;
  open: (card: SourceCard) => void;
}

/** `inline`: under the paragraph, on a narrow window. */
export function cardOf(card: SourceCard, { t, note, refused, open }: CardHost): HTMLElement {
  const { title } = card.place;
  const heading = headingOf(card.place);
  const node = el("article", `src-card${card.kind === "red" ? " is-red" : ""}`);
  node.tabIndex = -1;
  const no = card.no ? t.numbered(card.no, title) : t.redName(t.where(title, heading));
  node.setAttribute("aria-label", no);
  node.append(el("div", "src-h", sign(card.kind, card.no), el("div", "src-where", el("b", "", title), heading && el("small", "", heading))));
  const said = misfits(card, t);
  if (card.kind === "red") node.append(...said, el("p", "src-says", el("b", "", t.pageSays), " "));
  node.append(quote(card));
  if (card.kind !== "red") node.append(...said);
  const line = note(card);
  if (line) node.append(el("p", "src-note", line));
  if (refused()) node.append(newTabLink(card, t, "src-open"));
  else node.append(button("src-open", t.showPlace, () => open(card)));
  return node;
}

export function newTabLink(card: SourceCard, t: PanelTexts, className: string): HTMLElement {
  const link = el("a", className, t.newTab) as HTMLAnchorElement;
  link.href = pageUrl(card.place, false);
  link.target = "_blank";
  link.rel = "noopener";
  return link;
}

/** The claims the check found no source for. On a narrow window: the one that was pressed. */
export function withoutOf(claims: PanelAnswer["without"], t: PanelTexts): HTMLElement {
  const node = el("section", "src-without", el("h4", "", sign("none"), t.noSource), el("p", "", t.noSourceWhy));
  node.tabIndex = -1;
  node.setAttribute("aria-label", t.noSource);
  node.append(el("ul", "", ...claims.map((c) => {
    const item = el("li", "", c.text);
    item.dataset.claim = String(c.index);
    return item;
  })));
  return node;
}

/**
 * Puts `card` under the paragraph the mark stands in: under the item in a
 * list, under the whole table in a table. The answer has no `<p>`; its
 * paragraphs are lines of one text.
 */
export function putUnder(body: HTMLElement, slot: HTMLElement, card: HTMLElement): void {
  const table = slot.closest("table");
  const block = table ?? slot.closest<HTMLElement>("li, blockquote, h1, h2, h3, h4, h5, h6");
  if (block && body.contains(block)) {
    if (block.tagName === "LI") {
      const nested = [...block.children].find((c) => /^(?:UL|OL)$/.test(c.tagName) && slot.compareDocumentPosition(c) & 4);
      block.insertBefore(card, nested ?? null);
      return;
    }
    // Out of the box that scrolls a wide table sideways.
    let outer: HTMLElement = block;
    while (table && outer.parentElement !== body && outer.parentElement!.children.length === 1) outer = outer.parentElement!;
    outer.after(card);
    return;
  }
  let at: Node = slot;
  while (at.parentNode !== body && getComputedStyle(at.parentNode as Element).display.startsWith("inline")) at = at.parentNode!;
  let last = at;
  for (let next = at.nextSibling; next; next = next.nextSibling) {
    if (next.nodeType === 3) {
      const cut = (next as Text).data.indexOf("\n");
      if (cut >= 0) {
        (next as Text).splitText(cut + 1);
        last = next;
        break;
      }
    } else if (/^(?:UL|OL|TABLE|BLOCKQUOTE|PRE|DIV|HR|DETAILS|SECTION|H[1-6])$/.test((next as Element).tagName)) break;
    last = next;
  }
  last.parentNode!.insertBefore(card, last.nextSibling);
}
