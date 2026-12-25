/// <reference lib="dom" />
/**
 * Finds a claim's sentence on the page that the wiki reader shows in the
 * frame, marks it and brings it into view.
 *
 * The sentence is the page's text without markdown; the frame holds HTML. So
 * the two are compared sign by sign, without spaces, and only when that finds
 * nothing without emphasis signs and table bars too. A wrong mark is worse than
 * none: only the sections with the stored heading's name count while the page
 * still has one, only those in the stored chapter when there is one, and among
 * equal places the one that stands in the text the check stored around it.
 */
import { LOOSE_SIGN, headingKey, inWord, isTitle, isWhole, looseSignsOf, placesIn, signsOf, type Searched } from "../../../answer-sources/same-words.ts";
import type { ShownPlace } from "../../../answer-sources/shown.ts";
import { NM_HOME_MARK, NM_MOVED_ATTR, READER_ONLY_ATTR } from "../../../format/reader-lens.ts";
import { REVEAL_EVENT } from "../../../dashboard/views/components/wiki-hash-target.ts";

export const PLACE_MARK_CLASS = "src-place";

/** Not page text: controls, code for the browser, and what the reader adds. The
 *  stamp prints the note of a `<Historic>` tag, which can say its first line again. */
const NOT_TEXT = `button, script, style, svg, .historic-stamp, [${READER_ONLY_ATTR}]`;
/** Nor is a block of code: no claim rests on one (`codeLines` in `pieces.ts`). A
 *  checklist's command only looks like one: the page has it on an item's line. */
const isCode = (el: Element): boolean => el.tagName === "PRE" && !el.closest(".rc-command");
const HEADING = /^H[1-6]$/;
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

/** A whole page, read once: also where its headings and moved blocks begin and end. */
interface ReadPage extends PageText {
  headings: { level: number; key: string; span: Span }[];
  /** `home` is where the page itself has the block. */
  moved: Span[];
  home?: number;
}

function readText(root: Element): ReadPage {
  const letters: Letter[] = [];
  const headings: ReadPage["headings"] = [];
  const moved: Span[] = [];
  let home: number | undefined;
  const opens = new Set<number>([0]);
  const visit = (node: Node): void => {
    if (node.nodeType === 3) {
      const data = (node as Text).data;
      // The reader prints a `<br>` as its letters; the sentence has a space there. In code both have the letters.
      const breaks = /<br/i.test(data) && !node.parentElement?.closest("code") ? [...data.matchAll(/<br\s*\/?>/gi)] : [];
      for (const m of data.matchAll(/\P{M}\p{M}*/gu)) {
        if (m[0] === "\n") opens.add(letters.length);
        if (breaks.length && breaks.some((b) => m.index >= b.index && m.index < b.index + b[0].length)) continue;
        for (const char of m[0].length === 1 && m[0] <= "~" ? m[0] : m[0].normalize("NFC")) {
          if (!/\s/.test(char)) letters.push({ char, node: node as Text, start: m.index, end: m.index + m[0].length });
        }
      }
      return;
    }
    if (node.nodeType === 8 && (node as Comment).data === NM_HOME_MARK) home = letters.length;
    if (node.nodeType !== 1 || (node as Element).matches(NOT_TEXT) || isCode(node as Element)) return;
    const { tagName } = node as Element;
    const block = BLOCK.test(tagName);
    const start = letters.length;
    if (block) opens.add(start);
    node.childNodes.forEach(visit);
    if (block) opens.add(letters.length);
    const span: Span = [start, letters.length];
    if (HEADING.test(tagName)) headings.push({ level: Number(tagName[1]), key: headingKey(letters.slice(...span).map((l) => l.char).join("")), span });
    if ((node as Element).hasAttribute(NM_MOVED_ATTR)) moved.push(span);
  };
  visit(root);
  return { ...pageText(letters, (at) => opens.has(at)), headings, moved, ...(home === undefined ? {} : { home }) };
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

/** Every place on the page that says what `place` says, in the order of the page. Without `exact`, the loose signs do not count. */
function placesOf(page: PageText, place: ShownPlace, exact: boolean): { span: Span; whole: boolean; row: boolean; oneLine: boolean }[] {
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
  const isRow = (at: number): boolean => {
    const own = cells && text.letters[at]!.node.parentElement?.closest("tr");
    if (!own) return !cells;
    const its = [...own.children].filter((c) => /^T[DH]$/.test(c.tagName)).map((c) => signs(textOf(c)).join(""));
    return its.length === cells.length && its.every((c, i) => c === cells[i]);
  };
  return found.map(({ at, length }) => ({
    span: from ? [from[at]!, from[at + length - 1]! + 1] : [at, at + length],
    whole: isWhole(text, at, length),
    oneLine: !Array.from({ length: length - 1 }, (_, k) => at + k + 1).some(text.opens),
    row: isRow(at),
  }));
}

/** Whether the heading stands in that chapter: right under it, a level up. */
function inChapter(headings: ReadPage["headings"], i: number, chapter: string): boolean {
  const { level } = headings[i]!;
  for (let k = i - 1; k >= 0; k--) {
    if (headings[k]!.level < level) return headings[k]!.key === chapter;
    // The reader draws the page's two lowest levels as one.
    if (level === 6 && headings[k]!.level === 6 && headings[k]!.key === chapter) return true;
  }
  return false;
}

/**
 * How well the text beside a place is the stored one, read outwards from it. A
 * letter they share counts one, and a letter that only one of them has takes
 * one away: the reader prints a tab's name in between, and leaves a sign out.
 */
function fitOf(want: readonly string[], has: readonly string[]): number {
  let best = 0;
  // `row[j]`: the best score of the letters so far against the first j of `has`. Kept flat: a page can say one thing a thousand times.
  const row = Int32Array.from({ length: has.length + 1 }, (_, j) => -j);
  for (let i = 0; i < want.length; i++) {
    let corner = row[0]!;
    row[0] = -i - 1;
    for (let j = 1; j <= has.length; j++) {
      const above = row[j]!;
      let score = Math.max(above, row[j - 1]!) - 1;
      if (has[j - 1] === want[i] && corner + 1 > score) score = corner + 1;
      corner = above;
      row[j] = score;
      if (score > best) best = score;
    }
  }
  return best;
}

/** How much the reader may add between a place and its neighbour. */
const ADDED = 60;

/** So many letters right beside a place are its neighbour's, and no chance. */
const NEAR = 8;

/** How well each place fits the text the check stored around the claim's own, and whether that text begins right beside it on both sides. */
function fitsOf(page: PageText, spans: readonly Span[], { before, after }: ShownPlace["around"]): { fit: number; near: boolean }[] {
  const side = (stored: string[], step: 1 | -1) => {
    const want = step > 0 ? stored : stored.reverse();
    const known = new Map<string, { fit: number; near: boolean }>();
    return (at: number) => {
      const has: string[] = [];
      for (let sign = page.signs[at]; want.length && sign !== undefined && has.length < want.length + ADDED; sign = page.signs[at += step]) if (!LOOSE_SIGN.test(sign)) has.push(sign);
      const key = has.join("");
      const fit = known.get(key) ?? { fit: fitOf(want, has), near: want.slice(0, NEAR).every((sign, i) => sign === has[i]) };
      known.set(key, fit);
      return fit;
    };
  };
  const [back, on] = [side(looseSignsOf(before), -1), side(looseSignsOf(after), 1)];
  return spans.map(([from, to]) => {
    const [b, a] = [back(from - 1), on(to)];
    return { fit: b.fit + a.fit, near: b.near && a.near };
  });
}

/** The stretch of text to mark, or null when the page no longer has it there. */
function placeOn(page: ReadPage, place: ShownPlace): Span | null {
  const { headings, moved, home } = page;
  const own = headingKey(place.heading);
  const sectionsOf = (test: (i: number) => boolean) =>
    headings.flatMap((h, i): Span[] => (own && h.key === own && test(i) ? [[h.span[1], headings[i + 1]?.span[0] ?? page.letters.length]] : []));
  const sections = sectionsOf(() => true);
  // The page's title is printed above the article, so its own part opens without a heading.
  const parts: Span[] = !own || isTitle(place.heading, place.title) ? [[0, headings[0]?.span[0] ?? page.letters.length], ...sections] : sections;
  const chapter = place.chapter ? sectionsOf((i) => inChapter(headings, i, headingKey(place.chapter!))) : null;
  if (chapter && !chapter.length) return null;
  const isIn = (spans: readonly Span[]) => ({ span: [a, z] }: { span: Span }) => spans.some(([from, to]) => a >= from && z <= to);
  // Blocks that the reader draws in another place than the page has them: further up, so their words come last.
  const isMoved = isIn(moved);
  const counts = (p: { span: Span }): boolean =>
    !chapter || (isMoved(p) ? home !== undefined && isIn(chapter)({ span: [home, home] }) : isIn(chapter)(p));

  for (const exact of [true, false]) {
    const all = placesOf(page, place, exact);
    const here = [...all.filter((p) => isIn(parts)(p) && !isMoved(p)), ...all.filter(isMoved)];
    // The heading has got another name. The words still count when they stand in one place only.
    if (!here.length && !sections.length && all.length) return all.length === 1 ? all[0]!.span : null;
    const whole = here.filter((p) => p.whole);
    // A row can be drawn as something else than a table's.
    const equal = [whole.filter((p) => p.row), whole, here].find((some) => some.some(counts));
    if (!equal) continue;
    const mine = equal.filter(counts);
    if (mine.length === 1) return mine[0]!.span;
    const fits = fitsOf(page, mine.map((p) => p.span), place.around);
    const most = fits.reduce((a, b) => Math.max(a, b.fit), 0);
    const best = mine.filter((_, i) => fits[i]!.fit === most);
    // Fewer than there were: the claim's own can be the one that is gone.
    if (best.length === 1) return equal.length > (place.nth ?? 0) || fits[mine.indexOf(best[0]!)]!.near ? best[0]!.span : null;
    // Nothing beside them tells them apart, as for a row: then the check's own count does. It counts line by line.
    return [equal.filter((p) => p.oneLine), equal].map((some) => some[place.nth ?? 0]).find((p) => p && best.includes(p))?.span ?? null;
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
  const span = placeOn(page, place);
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
