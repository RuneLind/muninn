/// <reference lib="dom" />
/**
 * Finds a claim's sentence on the page that the wiki reader shows in the
 * frame, marks it and brings it into view.
 *
 * The sentence is the page's text without markdown; the frame holds HTML. So
 * the two are compared sign by sign, without spaces, and only when that finds
 * nothing without emphasis signs and table bars too. A wrong mark is worse than
 * none: only the sections with the stored heading's name count while the page
 * still has one, and among equal places only the claim's own.
 */
import { LOOSE_SIGN, headingKey, inWord, isTitle, isWhole, looseSignsOf, placesIn, signsOf, type Searched } from "../../../answer-sources/same-words.ts";
import type { ShownPlace } from "../../../answer-sources/shown.ts";
import { NM_MOVED_ATTR, READER_ONLY_ATTR } from "../../../format/reader-lens.ts";
import { REVEAL_EVENT } from "../../../dashboard/views/components/wiki-hash-target.ts";

export const PLACE_MARK_CLASS = "src-place";

/** Not page text: controls, code for the browser, and what the reader adds. */
const NOT_TEXT = `button, script, style, svg, [${READER_ONLY_ATTR}]`;
const BLOCK = /^(?:ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BR|DD|DETAILS|DIV|DL|DT|FIGCAPTION|FIGURE|H[1-6]|HR|LI|OL|P|PRE|SECTION|SUMMARY|TABLE|TBODY|TD|TH|THEAD|TR|UL)$/;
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

function readText(root: Element): PageText {
  const letters: Letter[] = [];
  const opens = new Set<number>([0]);
  const visit = (node: Node): void => {
    if (node.nodeType === 3) {
      const data = (node as Text).data;
      // The reader prints a `<br>` as its letters; the sentence has a space there. In code both have the letters.
      const breaks = /<br/i.test(data) && !node.parentElement?.closest("code, pre") ? [...data.matchAll(/<br\s*\/?>/gi)] : [];
      for (const m of data.matchAll(/\P{M}\p{M}*/gu)) {
        if (m[0] === "\n") opens.add(letters.length);
        if (breaks.length && breaks.some((b) => m.index >= b.index && m.index < b.index + b[0].length)) continue;
        for (const char of m[0].length === 1 && m[0] <= "~" ? m[0] : m[0].normalize("NFC")) {
          if (!/\s/.test(char)) letters.push({ char, node: node as Text, start: m.index, end: m.index + m[0].length });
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
  return pageText(letters, (at) => opens.has(at));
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

const textOf = (el: Element): string => readText(el).signs.join("");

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

/** Every place on the page that says what `place` says, in the order of the page. Without `exact`, the loose signs do not count. */
function placesOf(page: PageText, place: ShownPlace, exact: boolean): { span: Span; whole: boolean; row: boolean }[] {
  const { page: text, from } = exact ? { page, from: null } : loose(page);
  const signs = exact ? signsOf : looseSignsOf;
  const { sentence } = place.around;
  const cells = place.row?.cells.map((c) => signs(c).join(""));
  const want = cells ? [...cells.join("")] : signs(sentence);
  if (!want.length) return [];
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
  /** Outside a table there are no cells to compare: a row can be drawn as something else. */
  const isRow = (at: number): boolean => {
    const own = cells && text.letters[at]!.node.parentElement?.closest("tr");
    if (!own) return true;
    const its = [...own.children].filter((c) => /^T[DH]$/.test(c.tagName)).map((c) => signs(textOf(c)).join(""));
    return its.length === cells.length && its.every((c, i) => c === cells[i]);
  };
  return found.map(({ at, length }) => ({
    span: from ? [from[at]!, from[at + length - 1]! + 1] : [at, at + length],
    whole: isWhole(text, at, length),
    row: isRow(at),
  }));
}

/** The stretch of text to mark, or null when the page no longer has it there. */
function placeOn(root: Element, page: PageText, place: ShownPlace): Span | null {
  const headings = [...root.querySelectorAll("h1, h2, h3, h4, h5, h6")].filter((h) => !h.closest(NOT_TEXT));
  const own = headingKey(place.heading);
  const sections = headings.flatMap((h, i) => (own && headingKey(textOf(h)) === own ? [between(page, h, headings[i + 1] ?? null)] : []));
  // The page's title is printed above the article, so its own part opens without a heading.
  const parts = !own || isTitle(place.heading, place.title) ? [between(page, null, headings[0] ?? null), ...sections] : sections;
  // Blocks that the reader draws in another place than the page has them: further up, so their words come last.
  const moved = [...root.querySelectorAll(`[${NM_MOVED_ATTR}]`)].map((el): Span => {
    const a = page.letters.findIndex((l) => el.contains(l.node));
    let z = a;
    while (z >= 0 && z < page.letters.length && el.contains(page.letters[z]!.node)) z++;
    return a < 0 ? [0, 0] : [a, z];
  });
  const isIn = (spans: readonly Span[]) => ({ span: [a, z] }: { span: Span }) => spans.some(([from, to]) => a >= from && z <= to);

  for (const exact of [true, false]) {
    const all = placesOf(page, place, exact);
    const here = [...all.filter((p) => isIn(parts)(p) && !isIn(moved)(p)), ...all.filter(isIn(moved))];
    // The heading has got another name. The words still count when they stand in one place only.
    if (!here.length && !sections.length && all.length) return all.length === 1 ? all[0]!.span : null;
    const whole = here.filter((p) => p.whole);
    const equal = [whole.filter((p) => p.row), whole, here].find((some) => some.length);
    // Fewer than there were: only the last one left can be the claim's.
    if (equal) return (equal[place.nth ?? 0] ?? (equal.length === 1 ? equal[0]! : null))?.span ?? null;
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

/** Marks the place inside `root`, the reader's article, and gives its marks: none when the page has changed. */
export function markPlace(root: Element, place: ShownPlace): HTMLElement[] {
  clearPlaceMarks(root);
  const page = readText(root);
  const span = placeOn(root, page, place);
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
