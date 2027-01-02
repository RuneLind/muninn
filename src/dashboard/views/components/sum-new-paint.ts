/// <reference lib="dom" />
/**
 * Draws the verdicts over the text of an open summary, and takes them off again. Nothing but
 * the page is changed. Everything added has a class that starts with `sum-new`, and none of
 * it is copied with a selection or printed (`sum-new.ts`).
 */
import { escHtml } from "./escape.ts";
import { findPoints, HEADINGS, NOT_COMPARED, textBlocks, wordPlaces, type FoundPoint, type TextBlock } from "./sum-new-find.ts";
import { foldText, olderWhen, type NewPoint, type OlderPointShown } from "./sum-new-words.ts";

type State = "had" | "part" | "new";
const SAID: Record<State, string> = { had: "You had this: ", part: "New in part: ", new: "New: " };

interface Marked {
  block: TextBlock;
  found: FoundPoint<NewPoint>[];
  state: State;
  /** It is a point the reader had, and holds nothing that is not compared. */
  folds: boolean;
}

export interface Painted {
  /** How many folds the text has, drawn or not. */
  folds: number;
  undo: () => void;
}

const isList = (el: Element) => el.localName === "ul" || el.localName === "ol";

export function summaryHref(o: OlderPointShown): string | null {
  return o.source && o.docId ? `/summaries?doc=${encodeURIComponent(o.docId)}&source=${encodeURIComponent(o.source)}` : null;
}

/** The older summary's title, as a link when it is still there. */
export function olderTitleHtml(o: OlderPointShown): string {
  const href = summaryHref(o);
  if (!href) return escHtml(o.title);
  return `<a class="sum-new-link" href="${escHtml(href)}" data-source="${escHtml(o.source!)}" data-doc-id="${escHtml(o.docId!)}">${escHtml(o.title)}</a>`;
}

const olderHtml = (o: OlderPointShown, state: State, open: boolean) =>
  `<details class="sum-new-was"${open ? " open" : ""}><summary>${state === "had" ? "You had this" : "You had the rest"}: ${escHtml(olderWhen(o))}</summary>` +
  `<div class="sum-new-old">${escHtml(o.text)}<div class="sum-new-src">${olderTitleHtml(o)} · ${escHtml(o.sourceName)}</div></div></details>`;

export function paint(roots: readonly Element[], points: readonly NewPoint[], fold: boolean): Painted {
  const undo: (() => void)[] = [];
  const found = findPoints(textBlocks(roots), points);
  const marked = new Map<Element, Marked>();
  for (const block of new Set(found.map((f) => f.block))) {
    const own = found.filter((f) => f.block === block && f.point.verdict !== "opens");
    if (!own.length) continue;
    const states = new Set(own.map((f) => f.point.verdict ?? "new"));
    const state = states.size === 1 ? ([...states][0] as State) : "part";
    // One mark for the whole block: with a line in it that was not compared, «you had this» is not true of it.
    if (state === "had" && own.length < block.lines.length) continue;
    const folds = state === "had" && !block.el.querySelector(`${NOT_COMPARED}, ${HEADINGS}`);
    marked.set(block.el, { block, found: own, state, folds });
  }

  // The folds are found before anything is added to the text. The lede stays: it is what the page is about.
  const all: HTMLElement[][] = [];
  for (const root of roots) if (!root.matches(".sum-tldr")) collectRuns(root, marked, all);
  const runs = fold ? all : [];

  for (const m of marked.values()) undo.push(...mark(m, runs.some((run) => run.some((el) => el.contains(m.block.el)))));
  for (const run of runs) undo.push(...foldRun(run, marked));
  undo.push(...sayOnHeadings(roots));
  return {
    folds: all.length,
    undo: () => {
      for (const u of undo.reverse()) u();
      for (const root of roots) root.normalize();
    },
  };
}

/** Can the whole of it go into a fold: a point the reader had, or a list of only such points? */
function folds(el: Element, marked: Map<Element, Marked>): boolean {
  const inside = [...el.children].filter((c) => isList(c) || c.localName === "li" || c.localName === "p");
  if (isList(el)) return inside.length > 0 && inside.every((c) => folds(c, marked));
  if (el.localName !== "li" && el.localName !== "p") return false;
  // The paragraph that is a bullet's own text is marked on the bullet.
  return !!marked.get(el)?.folds && inside.every((c, i) => (i === 0 && c.localName === "p" && !marked.has(c)) || folds(c, marked));
}

/** Neighbours that fold go into one run. A list that folds whole is a run inside itself when it stands alone. */
function collectRuns(parent: Element, marked: Map<Element, Marked>, runs: HTMLElement[][]): void {
  let run: HTMLElement[] = [];
  const end = () => {
    if (run.length === 1 && isList(run[0]!)) runs.push([...run[0]!.children] as HTMLElement[]);
    else if (run.length) runs.push(run);
    run = [];
  };
  for (const child of parent.childNodes) {
    if (child.nodeType !== 1) {
      if (child.textContent!.trim()) end();
      continue;
    }
    const el = child as HTMLElement;
    if (folds(el, marked)) {
      run.push(el);
      continue;
    }
    end();
    if (isList(el) || el.matches("li, section, div")) collectRuns(el, marked, runs);
  }
  end();
}

function add(html: string, put: (el: HTMLElement) => void, doc: Document): { el: HTMLElement; undo: () => void } {
  const box = doc.createElement("template");
  box.innerHTML = html;
  const el = box.content.firstElementChild as HTMLElement;
  put(el);
  return { el, undo: () => el.remove() };
}

function mark({ block, found, state }: Marked, inFold: boolean): (() => void)[] {
  const { el } = block;
  const doc = el.ownerDocument;
  const undo: (() => void)[] = [];
  el.classList.add("sum-new-pt", `sum-new-${state}`);
  undo.push(() => {
    el.classList.remove("sum-new-pt", `sum-new-${state}`);
    if (!el.className) el.removeAttribute("class");
  });

  if (state === "part") {
    const places = found.flatMap(({ point, line }) => (point.verdict === "part" ? point.news.flatMap((w) => wordPlaces(line, w)) : []));
    // From the last to the first: cutting a text node leaves what stands before the cut in place.
    places.sort((a, b) => (a.node === b.node ? b.from - a.from : a.node.compareDocumentPosition(b.node) & 4 ? 1 : -1));
    const joined: typeof places = [];
    for (const place of places) {
      const last = joined.at(-1);
      if (last?.node === place.node && place.to >= last.from) Object.assign(last, { from: place.from, to: Math.max(place.to, last.to) });
      else joined.push(place);
    }
    for (const { node, from, to } of joined) {
      node.splitText(to);
      const words = doc.createElement("mark");
      words.className = "sum-new-words";
      words.innerHTML = '<span class="sum-new-sr">new: </span>';
      const piece = node.splitText(from);
      piece.replaceWith(words);
      words.append(piece);
      undo.push(() => words.replaceWith(piece));
    }
  }

  const first = el.firstElementChild;
  const text = first?.localName === "p" && first.contains(found[0]!.line.places[0]!.node) ? first : el;
  undo.push(add(`<span class="sum-new-sr">${SAID[state]}</span>`, (s) => text.prepend(s), doc).undo);

  const older = found.flatMap(({ point }) =>
    point.older && (point.verdict === "had" || point.verdict === "part") ? [olderHtml(point.older, point.verdict, inFold)] : [],
  );
  if (older.length) {
    const list = [...el.children].find(isList) ?? null;
    undo.push(add(`<div class="sum-new-under">${older.join("")}</div>`, (u) => (el.localName === "p" ? el.after(u) : el.insertBefore(u, list)), doc).undo);
  }
  return undo;
}

/** What is drawn under a paragraph folds with it. */
const withAdded = (el: HTMLElement) => (el.nextElementSibling?.matches(".sum-new-under") ? [el, el.nextElementSibling as HTMLElement] : [el]);

/**
 * Find in page sees what is hidden so, where the browser knows the value; elsewhere it is hidden
 * and no more. Its empty box is an empty bullet to a screen reader without the second attribute.
 */
export function setHidden(el: Element, hidden: boolean): void {
  for (const [name, value] of [["hidden", "until-found"], ["aria-hidden", "true"]] as const) {
    if (hidden) el.setAttribute(name, value);
    else el.removeAttribute(name);
  }
}

function foldRun(run: readonly HTMLElement[], marked: Map<Element, Marked>): (() => void)[] {
  const [first] = run as [HTMLElement];
  const doc = first.ownerDocument;
  const texts = [...marked.values()].filter((m) => run.some((el) => el.contains(m.block.el))).flatMap((m) => m.found.map((f) => f.point.text));
  const folded = run.flatMap(withAdded);
  const undo: (() => void)[] = [];
  const list = first.parentElement!;
  // A hidden bullet does not count in a numbered list in every browser: each keeps the number it had.
  if (list.localName === "ol") {
    let n = (list as HTMLOListElement).start;
    for (const li of list.querySelectorAll<HTMLLIElement>(":scope > li:not(.sum-new-fold)")) {
      if (li.hasAttribute("value")) n = li.value;
      else {
        li.value = n;
        undo.push(() => li.removeAttribute("value"));
      }
      n++;
    }
  }
  const tag = first.localName === "li" ? "li" : "div";
  const line = add(`<${tag} class="sum-new-fold"><button type="button" aria-expanded="false">${escHtml(foldText(texts))}</button></${tag}>`, (el) => first.before(el), doc);
  const button = line.el.querySelector("button")!;
  const show = (open: boolean) => {
    button.setAttribute("aria-expanded", String(open));
    for (const el of folded) {
      el.classList.toggle("sum-new-folded", !open);
      setHidden(el, !open);
    }
  };
  show(false);
  const found = () => show(true);
  for (const el of folded) el.addEventListener("beforematch", found);
  button.addEventListener("click", () => show(button.getAttribute("aria-expanded") === "false"));
  undo.push(line.undo, () => {
    show(true);
    for (const el of folded) {
      el.removeEventListener("beforematch", found);
      if (!el.className) el.removeAttribute("class");
    }
  });
  return undo;
}

/** A heading says it when its points are folded and nothing else is left under it, its parts with headings of their own included. */
function sayOnHeadings(roots: readonly Element[]): (() => void)[] {
  interface Over { el: HTMLElement; folds: boolean; left: boolean }
  const all: Over[] = [];
  let over: Over[] = [];
  const read = (parent: Element) => {
    for (const child of parent.childNodes) {
      const el = child.nodeType === 1 ? (child as HTMLElement) : null;
      if (el ? el.matches(NOT_COMPARED) : child.textContent!.trim()) for (const h of over) h.left = true;
      else if (el?.matches(HEADINGS)) {
        const heading = { el, folds: false, left: false };
        over = [...over.filter((h) => h.el.localName < el.localName), heading];
        all.push(heading);
      } else if (el?.matches(".sum-new-fold")) {
        if (over.length) over.at(-1)!.folds = true;
      } else if (el && !el.matches(".sum-new-folded")) read(el);
    }
  };
  for (const root of roots) {
    over = [];
    read(root);
  }
  return all.flatMap(({ el, folds, left }) => (folds && !left ? [add('<span class="sum-new-all"> · you had all of it</span>', (s) => el.append(s), el.ownerDocument).undo] : []));
}
