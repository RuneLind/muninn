/// <reference lib="dom" />
/**
 * Finds a claim's sentence on the page that the wiki reader shows in the
 * frame, marks it and brings it into view.
 *
 * A wrong mark is worse than none. So nothing here weighs one place against
 * another: the check stored which of the page's equal places the claim rests
 * on and out of how many, and a mark is set only where as many are found.
 */
import { LOOSE_SIGN, inWord, isWhole, looseSignsOf, placesIn, signsOf, type Searched } from "../../../answer-sources/same-words.ts";
import type { ShownPlace } from "../../../answer-sources/shown.ts";
import { childrenInOrder, DISCUSS_TEXT_HIDDEN, movedBlock } from "../../../dashboard/views/components/wiki-discuss-text.ts";
import { REVEAL_EVENT } from "../../../dashboard/views/components/wiki-hash-target.ts";
import { WIKI_PAGE_HASH_ATTR } from "../../../dashboard/views/components/wiki-panel-mode.ts";
import { PEEK_CLASS } from "../../../dashboard/views/components/wiki-ref-dom.ts";

export const PLACE_MARK_CLASS = "src-place";

/** Not page text: controls, code for the browser, what the reader adds, and what
 *  it prints from a tag (a title, a label, a caption): no claim rests on a tag. */
const NOT_TEXT = `button, script, style, svg, summary, figcaption, .code-tab-label, .historic-stamp, .${PEEK_CLASS}, ${DISCUSS_TEXT_HIDDEN}`;
/** Nor is a block of code: no claim rests on one (`codeLines` in `pieces.ts`). A
 *  checklist's command only looks like one: the page has it on an item's line. */
const isCode = (el: Element): boolean => el.tagName === "PRE" && !el.closest(".rc-command");
const BLOCK = /^(?:ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BR|DD|DETAILS|DIV|DL|DT|FIGCAPTION|FIGURE|H[1-6]|HR|LI|OL|P|PRE|SECTION|SUMMARY|TABLE|TBODY|TD|TH|THEAD|TR|UL)$/;
/** What the reader draws in another place than the page has it, and does not say where that was. */
const OUT_OF_ORDER = ".nm-blocked, .nm-qcard, .nm-settled";
/** The id, the date or the label that opens an item, and the sign after it: the
 *  reader prints the first in a box of its own and leaves the sign out. A dash
 *  is left out only after an id or a date, and right before a digit it is a
 *  range, as in `src/format/genre-lists.ts`. */
const LEAD = /^(?:([a-z]{1,3}\d{1,4}|\d{4}-\d\d-\d\d(?: \d\d:\d\dZ?)?|\d{1,2}\.\d{1,2}(?:\.\d{4})?)\s*(?::|[—–-](?!\d))|((?=[^:]*\p{L})[^:]{1,40}):(?=\s))/iu;

/** One compared letter, and where it stands. `end` takes its accents along. */
interface Letter {
  char: string;
  node: Text;
  start: number;
  end: number;
}

interface PageText extends Searched {
  letters: Letter[];
}

/** From one letter up to another. */
type Span = [number, number];

/** A whole page, read once. */
interface ReadPage extends PageText {
  /** Each table row, and its cells. */
  rows: { span: Span; cells: Span[] }[];
}

/** The page's text, in the order the page itself has it: the reader draws one block further up and may turn a list around. */
function readText(root: Element): ReadPage {
  const letters: Letter[] = [];
  const rows: ReadPage["rows"] = [];
  const cells: Span[] = [];
  const opens = new Set<number>([0]);
  const moved = movedBlock(root);
  const visit = (node: Node, atHome = false): void => {
    if (node.nodeType === 3) {
      const data = (node as Text).data;
      // The reader prints a `<br>` as its letters; the sentence has a space there. In code both have the letters.
      const breaks = /<br/i.test(data) && !node.parentElement?.closest("code") ? [...data.matchAll(/<br\s*\/?>/gi)] : [];
      // The box of a task. The sentence is without it, as without the item's own sign.
      const box = node.parentElement?.tagName === "LI" && opens.has(letters.length) ? /^\s*\[[ xX]\]\s/.exec(data)?.[0].length ?? 0 : 0;
      for (const m of data.matchAll(/\P{M}\p{M}*/gu)) {
        if (m.index < box) continue;
        if (m[0] === "\n") opens.add(letters.length);
        if (breaks.length && breaks.some((b) => m.index >= b.index && m.index < b.index + b[0].length)) continue;
        for (const char of m[0].length === 1 && m[0] <= "~" ? m[0] : m[0].normalize("NFC")) {
          if (!/\s/.test(char)) letters.push({ char, node: node as Text, start: m.index, end: m.index + m[0].length });
        }
      }
      return;
    }
    if (moved && node === moved.home) return visit(moved.block, true);
    if (node.nodeType !== 1 || (node === moved?.block && !atHome)) return;
    if ((node as Element).matches(NOT_TEXT) || isCode(node as Element)) {
      if (moved && node.contains(moved.home)) visit(moved.block, true);
      return;
    }
    const { tagName } = node as Element;
    const block = BLOCK.test(tagName);
    const [start, firstCell] = [letters.length, cells.length];
    if (block) opens.add(start);
    childrenInOrder(node as Element).forEach((child) => visit(child));
    if (block) opens.add(letters.length);
    const span: Span = [start, letters.length];
    if (/^T[DH]$/.test(tagName)) cells.push(span);
    if (tagName === "TR") rows.push({ span, cells: cells.splice(firstCell) });
  };
  visit(root);
  return { ...pageText(letters, (at) => opens.has(at)), rows };
}

function pageText(letters: Letter[], opens: (at: number) => boolean): PageText {
  const joined = (at: number): boolean => {
    const [a, b] = [letters[at - 1], letters[at]];
    return !!a && !!b && a.node === b.node && a.end === b.start && !opens(at) && inWord(a.char, b.char);
  };
  return { letters, signs: letters.map((l) => l.char), opens, joined };
}

/** The page without the signs that count only at first, and where each letter stood. */
function loose(page: PageText): { page: PageText; from: number[] } {
  const from: number[] = [];
  const opens = new Set<number>();
  page.letters.forEach((l, i) => {
    if (page.opens(i)) opens.add(from.length);
    if (!LOOSE_SIGN.test(l.char)) from.push(i);
  });
  return { page: pageText(from.map((i) => page.letters[i]!), (at) => at === from.length || opens.has(at)), from };
}

/** Every place on the page that says what `place` says, in the order of the page. Without `exact`, the loose signs do not count. */
function placesOf(page: ReadPage, place: ShownPlace, exact: boolean): { rows: Span[]; places: { span: Span; whole: boolean; oneLine: boolean }[] } {
  const { page: text, from } = exact ? { page, from: null } : loose(page);
  const signs = exact ? signsOf : looseSignsOf;
  const { sentence } = place.around;
  const cells = place.row?.cells.map((c) => signs(c).join(""));
  const want = cells ? [...cells.join("")] : signs(sentence);
  if (!want.length) return { rows: [], places: [] };
  const found = placesIn(text, want).map((at) => ({ at, length: want.length }));
  const lead = cells ? null : LEAD.exec(sentence);
  if (lead) {
    const start = signs(lead[1] ?? lead[2]!);
    const without = [...start, ...signs(sentence.slice(lead[0].length))];
    const node = (at: number) => text.letters[at]?.node;
    const boxed = placesIn(text, without).filter((at) => text.opens(at) && node(at + start.length - 1) !== node(at + start.length));
    found.push(...boxed.map((at) => ({ at, length: without.length })));
    found.sort((a, b) => a.at - b.at);
  }
  const textOf = (span: Span) => signs(page.signs.slice(...span).join("")).join("");
  return {
    rows: cells ? page.rows.filter((r) => r.cells.length === cells.length && r.cells.every((c, i) => textOf(c) === cells[i])).map((r) => r.span) : [],
    places: found.map(({ at, length }) => ({
      span: from ? [from[at]!, from[at + length - 1]! + 1] : [at, at + length],
      whole: isWhole(text, at, length),
      oneLine: !Array.from({ length: length - 1 }, (_, k) => at + k + 1).some(text.opens),
    })),
  };
}

/** Whether `root` shows the page's text as it was when the answer was checked. */
export const isPageOf = (root: Element, place: ShownPlace): boolean => root.getAttribute(WIKI_PAGE_HASH_ATTR) === place.hash;

/** The stretch of text to mark, or null when it is not certain which it is. */
function placeOn(page: ReadPage, place: ShownPlace, asItWas: boolean): Span | null {
  if (!asItWas) {
    // The words stood in one place then, and stand in one now: also as a part of a line, or without the loose signs.
    if (place.of) return null;
    const { rows, places } = placesOf(page, place, false);
    const [only, ...more] = place.row ? rows : places.map((p) => (p.whole ? p.span : null));
    return more.length ? null : only ?? null;
  }
  for (const exact of [true, false]) {
    const { rows, places } = placesOf(page, place, exact);
    const whole = places.filter((p) => p.whole);
    const readings = [rows, ...[whole.filter((p) => p.oneLine), whole, places].map((some) => some.map((p) => p.span))];
    const found = readings.find((some) => some.length === (place.of ?? 1));
    if (!found) continue;
    if (found.length > 1 && found.some(([at]) => page.letters[at]!.node.parentElement?.closest(OUT_OF_ORDER))) return null;
    return found[place.nth ?? 0]!;
  }
  return null;
}

/** Takes the marks away again, and joins the text they had cut. */
export function clearPlaceMarks(root: Element): void {
  for (const mark of root.querySelectorAll(`mark.${PLACE_MARK_CLASS}`)) {
    const parent = mark.parentNode!;
    mark.replaceWith(...mark.childNodes);
    parent.normalize();
  }
}

/** Marks the place inside `root`, the reader's article, and gives its marks: none when it is not certain where it stands. */
export function markPlace(root: Element, place: ShownPlace): HTMLElement[] {
  clearPlaceMarks(root);
  const page = readText(root);
  const span = placeOn(page, place, isPageOf(root, place));
  if (!span) return [];
  const pieces = new Map<Text, [number, number]>();
  for (const { node, start, end } of page.letters.slice(...span)) {
    const piece = pieces.get(node);
    if (piece) piece[1] = end;
    else pieces.set(node, [start, end]);
  }
  const doc = root.ownerDocument;
  return [...pieces].map(([node, [start, end]]) => {
    const text = node.splitText(start);
    text.splitText(end - start);
    const mark = doc.createElement("mark");
    mark.className = PLACE_MARK_CLASS;
    text.replaceWith(mark);
    mark.append(text);
    return mark;
  });
}

/** Opens the folds around the mark, and takes a drawing that covers its table away. */
export function uncoverPlace(mark: HTMLElement): void {
  const { defaultView } = mark.ownerDocument;
  if (defaultView) mark.dispatchEvent(new defaultView.CustomEvent(REVEAL_EVENT, { bubbles: true }));
  for (let el: Element | null = mark; el; el = el.parentElement) {
    if (el.tagName === "DETAILS") (el as HTMLDetailsElement).open = true;
  }
  // The Story answers the event itself. A chart's table comes with the button.
  const covered = mark.closest(".vc-table")?.parentElement;
  if (covered && !covered.classList.contains("vc-mode-table")) covered.querySelector<HTMLElement>('button[data-vc-mode="table"]')?.click();
}

/**
 * Scrolls what lies around the mark inside its own document. Not
 * `scrollIntoView`: from a frame it also moves the page around the frame.
 */
export function scrollToPlace(mark: HTMLElement): void {
  for (let el = mark.parentElement; el; el = el.parentElement) {
    const style = el.ownerDocument.defaultView!.getComputedStyle(el);
    const at = mark.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    if (/auto|scroll/.test(style.overflowY) && el.scrollHeight > el.clientHeight) {
      el.scrollTop += at.top - box.top - Math.max(0, Math.min(el.clientHeight / 3, (el.clientHeight - at.height) / 2));
    }
    if (/auto|scroll/.test(style.overflowX) && el.scrollWidth > el.clientWidth && (at.left < box.left || at.right > box.right)) {
      el.scrollLeft += at.left - box.left - 8;
    }
  }
}
