/// <reference lib="dom" />
/**
 * Finds a claim's sentence on the page that the wiki reader shows in the
 * frame, marks it and brings it into view.
 *
 * The sentence is the page's text without markdown; the frame holds HTML. So
 * the two are compared letter by letter, without spaces, emphasis signs and
 * table bars. A wrong mark is worse than none: only the stored heading's own
 * section counts while the page still has that heading.
 */
import type { ShownPlace } from "../../../answer-sources/shown.ts";
import { READER_ONLY_ATTR } from "../../../format/reader-lens.ts";
import { REVEAL_EVENT } from "../../../dashboard/views/components/wiki-hash-target.ts";

export const PLACE_MARK_CLASS = "src-place";

/** Not page text: controls, code for the browser, and what the reader adds. */
const NOT_TEXT = `button, script, style, svg, [${READER_ONLY_ATTR}]`;
const BLOCK = /^(?:ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BR|DD|DETAILS|DIV|DL|DT|FIGCAPTION|FIGURE|H[1-6]|HR|LI|OL|P|PRE|SECTION|SUMMARY|TABLE|TBODY|TD|TH|THEAD|TR|UL)$/;
/** Not compared: spaces, emphasis signs and table bars are written in several ways, and the
 *  reader leaves out the dash after the id of a decision. */
const IGNORED = /[\s|·*`_~\\–—]/;
const LETTER = /[\p{L}\p{N}]/u;

/** One compared letter, and where it stands. `end` takes its accents along. */
interface Letter {
  char: string;
  node: Text;
  start: number;
  end: number;
}

interface PageText {
  letters: Letter[];
  /** Indexes of letters that open a line, a cell or a block. */
  opens: Set<number>;
}

/** From one letter up to another. */
type Span = [number, number];

const compared = (text: string): string => [...text.normalize("NFC")].filter((c) => !IGNORED.test(c)).join("");

function readText(root: Element): PageText {
  const letters: Letter[] = [];
  const opens = new Set<number>([0]);
  const visit = (node: Node): void => {
    if (node.nodeType === 3) {
      const data = (node as Text).data;
      for (const m of data.matchAll(/\P{M}\p{M}*/gu)) {
        if (m[0] === "\n") opens.add(letters.length);
        for (const char of m[0].normalize("NFC")) {
          if (!IGNORED.test(char)) letters.push({ char, node: node as Text, start: m.index, end: m.index + m[0].length });
        }
      }
      return;
    }
    if (node.nodeType !== 1 || (node as Element).matches(NOT_TEXT)) return;
    const block = BLOCK.test((node as Element).tagName);
    if (block) opens.add(letters.length);
    node.childNodes.forEach(visit);
    if (block) opens.add(letters.length);
  };
  visit(root);
  return { letters, opens };
}

const textOf = (el: Element): string => readText(el).letters.map((l) => l.char).join("");

/** The letters after `from` and before `to`; null is the page's own start or end. */
function between(page: PageText, from: Element | null, to: Element | null): Span {
  const after = (el: Element, node: Node) => !!(el.compareDocumentPosition(node) & 4) && !el.contains(node);
  const first = (test: (node: Text) => boolean): number => {
    // Asked once for each text node: a long page has many thousand letters.
    let node: Text | undefined;
    const at = page.letters.findIndex((l) => l.node !== node && test((node = l.node)));
    return at < 0 ? page.letters.length : at;
  };
  return [from ? first((n) => after(from, n)) : 0, to ? first((n) => to.contains(n) || after(to, n)) : page.letters.length];
}

/** Every place that says `want`, whole words only. */
function hits(page: PageText, want: string): number[] {
  const found: number[] = [];
  const chars = [...want];
  outer: for (let i = 0; i + chars.length <= page.letters.length; i++) {
    for (let k = 0; k < chars.length; k++) if (page.letters[i + k]!.char !== chars[k]) continue outer;
    const touches = (a: Letter | undefined, b: Letter | undefined, at: number) =>
      !!a && !!b && a.node === b.node && a.end === b.start && !page.opens.has(at) && LETTER.test(a.char) && LETTER.test(b.char);
    if (touches(page.letters[i - 1], page.letters[i], i)) continue;
    const z = i + chars.length;
    if (touches(page.letters[z - 1], page.letters[z], z)) continue;
    found.push(i);
  }
  return found;
}

/** The first place, one that is a whole line or sentence before one inside a longer sentence. */
function best(page: PageText, found: readonly number[], length: number): number | undefined {
  const whole = (i: number) => {
    const z = i + length;
    const before = page.opens.has(i) || /[.!?:»"”)]/.test(page.letters[i - 1]?.char ?? "");
    const after = z >= page.letters.length || page.opens.has(z) || /[.!?:»"”)]/.test(page.letters[z - 1]!.char);
    return before && after;
  };
  return found.find(whole) ?? found[0];
}

/** A table row, by its cells: the rows beside it can hold the same words. */
function rowSpans(root: Element, page: PageText, place: ShownPlace, [from, to]: Span): Span[] | null {
  const cells = place.row!.cells.map(compared);
  for (const tr of root.querySelectorAll("tr")) {
    const own = [...tr.children].filter((c) => /^T[DH]$/.test(c.tagName));
    if (own.length !== cells.length || !own.every((c, i) => textOf(c) === cells[i])) continue;
    const spans = own.map((cell): Span => {
      const start = page.letters.findIndex((l) => cell.contains(l.node));
      if (start < 0) return [0, 0];
      let end = start;
      while (end < page.letters.length && cell.contains(page.letters[end]!.node)) end++;
      return [start, end];
    });
    const filled = spans.filter(([a, z]) => z > a);
    if (filled.length && filled[0]![0] >= from && filled.at(-1)![1] <= to) return filled;
  }
  return null;
}

/**
 * The stretches of text to mark, or null when the page no longer has them
 * there.
 */
function placeOn(root: Element, page: PageText, place: ShownPlace): Span[] | null {
  const want = compared(place.around.sentence);
  if (!want) return null;
  const search = (range: Span): Span[] | null => {
    if (place.row) {
      const row = rowSpans(root, page, place, range);
      if (row) return row;
    }
    const length = [...want].length;
    const at = best(page, hits(page, want).filter((i) => i >= range[0] && i + length <= range[1]), length);
    return at === undefined ? null : [[at, at + length]];
  };

  const headings = [...root.querySelectorAll("h1, h2, h3, h4, h5, h6")].filter((h) => !h.closest(NOT_TEXT));
  const own = compared(place.heading);
  const sections: Span[] = headings.flatMap((h, i) => (own && textOf(h) === own ? [between(page, h, headings[i + 1] ?? null)] : []));
  // The page's title is printed above the article, so its section opens without a heading.
  if (!sections.length && (!own || own === compared(place.title))) {
    const first = search(between(page, null, headings[0] ?? null));
    if (first) return first;
  }
  for (const section of sections) {
    const found = search(section);
    if (found) return found;
  }
  // A block that the reader draws in another place than the page has it.
  const moved = [...root.querySelectorAll("[data-nm-moved]")].map((el): Span => {
    const a = page.letters.findIndex((l) => el.contains(l.node));
    let z = a;
    while (z >= 0 && z < page.letters.length && el.contains(page.letters[z]!.node)) z++;
    return a < 0 ? [0, 0] : [a, z];
  });
  for (const block of moved) {
    const found = search(block);
    if (found) return found;
  }
  if (sections.length) return null;
  // The heading has got another name. The words still count when they stand in one place only.
  const all = hits(page, want);
  return all.length === 1 ? search([0, page.letters.length]) : null;
}

/** Takes the marks away again, and joins the text they had cut. */
export function clearPlaceMarks(root: Element): void {
  for (const mark of root.querySelectorAll(`mark.${PLACE_MARK_CLASS}`)) {
    const parent = mark.parentNode!;
    mark.replaceWith(...mark.childNodes);
    parent.normalize();
  }
}

/** Marks the place inside `root`, the reader's article, and gives its marks: none when the page has changed. */
export function markPlace(root: Element, place: ShownPlace): HTMLElement[] {
  clearPlaceMarks(root);
  const page = readText(root);
  const spans = placeOn(root, page, place);
  if (!spans) return [];
  const pieces = new Map<Text, [number, number]>();
  for (const [a, z] of spans) {
    for (const { node, start, end } of page.letters.slice(a, z)) {
      const piece = pieces.get(node);
      if (piece) piece[1] = end;
      else pieces.set(node, [start, end]);
    }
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
