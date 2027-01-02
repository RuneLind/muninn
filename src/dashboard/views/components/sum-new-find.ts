/// <reference lib="dom" />
/**
 * Finds the points of a summary in the text that is shown. A stored point is a line of the
 * source file, cleaned (`src/summaries/compare/points.ts`); the page holds it as markup. Both
 * are compared by their letters and digits alone: everything the cleaning or the markdown
 * takes away or adds (emphasis, emoji, escapes, a link's address) is neither.
 */

/** `MAX_POINT_CHARS` of `points.ts`, which cannot go into a browser bundle; a test holds the two together. */
export const CUT_AT = 600;

/** The place in the page of one UTF-16 unit of a line's key. */
interface Place {
  node: Text;
  from: number;
  to: number;
}

export interface TextLine {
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
/** What has lines of its own, or none that are points. */
const OTHER_BLOCK = `ul, ol, li, p, table, pre, blockquote, details, ${HEADINGS}`;
const LETTER = /[\p{L}\p{N}]/u;

function decoded(text: string, doc: Document): string {
  if (!text.includes("&")) return text;
  const area = doc.createElement("textarea");
  area.innerHTML = text.replaceAll("<", "&lt;");
  return area.value;
}

const keyOf = (text: string, doc: Document) => decoded(text, doc).replace(/[^\p{L}\p{N}]+/gu, "");

function ownLines(el: Element): TextLine[] {
  const lines: TextLine[] = [{ key: "", places: [] }];
  const read = (parent: Element) => {
    for (const child of parent.childNodes) {
      if (child.nodeType === 3) {
        const node = child as Text;
        let at = 0;
        for (const char of node.data) {
          const from = at;
          at += char.length;
          if (char === "\n") lines.push({ key: "", places: [] });
          if (!LETTER.test(char)) continue;
          const line = lines.at(-1)!;
          line.key += char;
          for (let i = 0; i < char.length; i++) line.places.push({ node, from, to: at });
        }
      } else if (child.nodeType === 1) {
        if ((child as Element).localName === "br") lines.push({ key: "", places: [] });
        else if (!(child as Element).matches(OTHER_BLOCK)) read(child as Element);
      }
    }
  };
  read(el);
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

/** The piece of each text node that holds `words` in the line, signs at the two ends («$», «%») with them. */
export function wordPlaces(line: TextLine, words: string): { node: Text; from: number; to: number }[] {
  const key = keyOf(words, line.places[0]!.node.ownerDocument);
  if (!key) return [];
  const edge = (at: number) => {
    const [a, b] = [line.places[at - 1], line.places[at]];
    return !a || !b || a.node !== b.node || a.to !== b.from;
  };
  let at = -1;
  for (let i = line.key.indexOf(key); i >= 0; i = line.key.indexOf(key, i + 1)) {
    if (at < 0) at = i;
    if (edge(i) && edge(i + key.length)) {
      at = i;
      break;
    }
  }
  if (at < 0) return [];
  const first = line.places[at]!;
  const last = line.places[at + key.length - 1]!;
  let { from } = first;
  let { to } = last;
  const before = words.match(/^[^\p{L}\p{N}]*/u)![0];
  const after = words.match(/[^\p{L}\p{N}]*$/u)![0];
  for (let i = before.length - 1; i >= 0 && first.node.data[from - 1] === before[i]; i--) from--;
  for (let i = 0; i < after.length && last.node.data[to] === after[i]; i++) to++;
  const nodes = [...new Set(line.places.slice(at, at + key.length).map((p) => p.node))];
  return nodes.map((node) => ({ node, from: node === first.node ? from : 0, to: node === last.node ? to : node.data.length }));
}
