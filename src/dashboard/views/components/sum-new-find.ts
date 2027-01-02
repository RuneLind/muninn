/// <reference lib="dom" />
/**
 * Finds the points of a summary in the text that is shown. A stored point is a line of the
 * source file, cleaned (`src/summaries/compare/points.ts`); the page holds it as markup. A line
 * is known by its letters and digits alone: everything the cleaning or the markdown
 * takes away or adds (emphasis, emoji, escapes, a link's address) is neither.
 */

/** `MAX_POINT_CHARS` of `points.ts`, which cannot go into a browser bundle; a test holds the two together. */
export const CUT_AT = 600;

/** The place in the page of one UTF-16 unit of a line's text. */
interface Place {
  node: Text;
  from: number;
  to: number;
}

export interface TextLine {
  /** As the stored point has it: no emoji or emphasis, and one space at a time. */
  text: string;
  /** Its letters and digits alone. */
  key: string;
  places: Place[];
}

/** An `li` or `p` with the lines of its own, in reading order. */
export interface TextBlock {
  el: HTMLElement;
  heading: HTMLElement | null;
  lines: TextLine[];
}

export const HEADINGS = "h1, h2, h3, h4, h5, h6";
/** What is never compared, and so never told as had. */
export const NOT_COMPARED = "img, table, pre, blockquote";
/** What has lines of its own, or none that are points. */
const OTHER_BLOCK = `ul, ol, li, p, table, pre, blockquote, details, ${HEADINGS}`;
const LETTER = /[\p{L}\p{N}]/u;
/** What the cleaning of a point takes away. */
const LEFT_OUT = /[\p{So}\p{Sk}\p{M}\p{Cf}*_]/u;

function decoded(text: string, doc: Document): string {
  if (!text.includes("&")) return text;
  const area = doc.createElement("textarea");
  area.innerHTML = text.replaceAll("<", "&lt;");
  return area.value;
}

const lettersOf = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, "");
const keyOf = (text: string, doc: Document) => lettersOf(decoded(text, doc));

function ownLines(el: Element): TextLine[] {
  const lines: TextLine[] = [{ text: "", key: "", places: [] }];
  const read = (parent: Element) => {
    for (const child of parent.childNodes) {
      if (child.nodeType === 3) {
        const node = child as Text;
        let at = 0;
        for (const char of node.data) {
          const from = at;
          at += char.length;
          if (char === "\n") lines.push({ text: "", key: "", places: [] });
          const line = lines.at(-1)!;
          const isSpace = /\s/.test(char);
          if (LEFT_OUT.test(char) || (isSpace && /^$| $/.test(line.text))) continue;
          line.text += isSpace ? " " : char;
          for (let i = 0; i < char.length; i++) line.places.push({ node, from, to: at });
        }
      } else if (child.nodeType === 1) {
        if ((child as Element).localName === "br") lines.push({ text: "", key: "", places: [] });
        else if (!(child as Element).matches(OTHER_BLOCK)) read(child as Element);
      }
    }
  };
  read(el);
  for (const line of lines) line.key = lettersOf(line.text);
  return lines.filter((l) => l.key);
}

export function textBlocks(roots: readonly Element[]): TextBlock[] {
  const blocks: TextBlock[] = [];
  for (const root of roots) {
    let heading: HTMLElement | null = null;
    for (const el of root.querySelectorAll<HTMLElement>(`${HEADINGS}, li, p`)) {
      if (el.closest("blockquote, table, pre")) continue;
      if (el.matches(HEADINGS)) {
        heading = el;
        continue;
      }
      const lines = ownLines(el);
      if (!lines.length) continue;
      // «- text» with an empty line after it is drawn as a paragraph in the bullet: the bullet has the point.
      const item = el.parentElement;
      const isItem = el.localName === "p" && item?.localName === "li" && item.firstElementChild === el && !ownLines(item).length;
      blocks.push({ el: isItem ? item : el, heading, lines });
    }
  }
  return blocks;
}

export interface FoundPoint<P> {
  block: TextBlock;
  line: TextLine;
  point: P;
}

/** Each line is used once: of two alike, the one under the point's own heading, else the first. */
export function findPoints<P extends { heading: string; text: string }>(blocks: readonly TextBlock[], points: readonly P[]): FoundPoint<P>[] {
  const doc = blocks[0]?.el.ownerDocument;
  if (!doc) return [];
  const free = blocks.flatMap((block) => block.lines.map((line) => ({ block, line, under: keyOf(block.heading?.textContent ?? "", doc) })));
  return points.flatMap((point) => {
    const key = keyOf(point.text, doc);
    if (!key) return [];
    const isCut = [...point.text].length >= CUT_AT;
    const alike = free.filter(({ line }) => line.key === key || (isCut && line.key.startsWith(key)));
    const under = keyOf(point.heading, doc);
    const one = alike.find((c) => c.under === under) ?? alike[0];
    if (!one) return [];
    free.splice(free.indexOf(one), 1);
    return [{ block: one.block, line: one.line, point }];
  });
}

/** Is `at` inside a word or a number? «1.5» and «1,500» are one number each. */
function isInside(text: string, at: number): boolean {
  const [before, after] = [text.slice(0, at), text.slice(at)];
  return (/[\p{L}\p{N}]$/u.test(before) && /^[\p{L}\p{N}]/u.test(after)) || (/\p{N}[.,]?$/u.test(before) && /^[.,]?\p{N}/u.test(after));
}

/** The piece of each text node that holds `words` in the line: the words as they are, else the same letters and digits; whole ones before a piece of another. */
export function wordPlaces({ text, key, places }: TextLine, words: string): { node: Text; from: number; to: number }[] {
  const exact = [...decoded(words, places[0]!.node.ownerDocument)].filter((c) => !LEFT_OUT.test(c)).join("").replace(/\s+/g, " ").trim();
  const wanted = lettersOf(exact);
  if (!wanted) return [];
  const all = (where: string, what: string) => {
    const at: number[] = [];
    for (let i = where.indexOf(what); i >= 0; i = where.indexOf(what, i + 1)) at.push(i);
    return at;
  };
  const letters = places.flatMap((p, i) => (LETTER.test(p.node.data.slice(p.from, p.to)) ? [i] : []));
  const asIs = all(text, exact).map((i) => [i, i + exact.length] as const);
  const alike = all(key, wanted).map((i) => [letters[i]!, letters[i + wanted.length - 1]! + 1] as const);
  const range = [...asIs, ...alike].find(([from, to]) => !isInside(text, from) && !isInside(text, to)) ?? asIs[0] ?? alike[0];
  if (!range) return [];
  const held = places.slice(...range);
  const nodes = [...new Set(held.map((p) => p.node))].map((node) => {
    const own = held.filter((p) => p.node === node);
    return { node, from: own[0]!.from, to: own.at(-1)!.to };
  });
  return nodes.filter(({ node, from, to }) => LETTER.test(node.data.slice(from, to)));
}
