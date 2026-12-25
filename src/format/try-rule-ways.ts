/**
 * The ways to read a sum where a sign stands after the second part of a choice:
 * `the lower of A and B + C`. Each is written with the brackets that leave one
 * reading. `parseSum` notes where the parts of a sum stand; this only puts them
 * together again, so a wording keeps the author's own text between brackets.
 */

/** A number, a name or a bracket at `from`–`to`, and where each choice that has it first in its second part begins. */
interface Item {
  open: number[];
  from: number;
  to: number;
}
/** The parts and signs of one row, one bracket, one first part of a choice, or what follows «at least» (`single`: one part and no more). */
export interface Slot {
  items: Item[];
  /** The choices opened before the next item. */
  open: number[];
  single: boolean;
}
export const newSlot = (single = false): Slot => ({ items: [], open: [], single });

/** Up to this many ways are all shown. */
const WAYS_MAX = 3;

/** What is read from an item on: up to and with item `last`. `head` and `end`: its last part, and what stands before that. */
interface Read {
  head: string;
  end: string;
  /** Whether `end` is a choice, which goes in brackets once a sign follows. */
  choice: boolean;
  signs: number;
  /** Whether + or − is among the signs: a × after it belongs to its last part. */
  added: boolean;
  last: number;
}

/** The ways of `slot` in turn. `soon`: a choice ends as early as it can in the first, else as late. `cut` gives a stretch of the text. */
function* waysOf(slot: Slot, first: number, cut: (from: number, to: number) => string, soon: boolean): Generator<string> {
  const { items } = slot;
  const start = (k: number, open = 0) => items[k]!.open[open] ?? items[k]!.from;
  const sign = (k: number) => cut(items[k - 1]!.to, start(k));
  const end = items.length - 1;
  function* part(k: number, open: number): Generator<Read> {
    const as = { head: "", signs: 0, added: false };
    if (open === items[k]!.open.length) return yield { ...as, end: cut(items[k]!.from, items[k]!.to), choice: false, last: k };
    const words = cut(start(k, open), start(k, open + 1));
    for (const b of sum(k, open + 1, false)) yield { ...as, end: `${words}${b.signs ? `(${b.head}${b.end})` : b.end}`, choice: true, last: b.last };
  }
  function* sum(k: number, open: number, whole: boolean): Generator<Read> {
    for (const a of part(k, open)) yield* onFrom(a, whole);
  }
  function* onFrom(a: Read, whole: boolean): Generator<Read> {
    if (a.last === end) return yield a;
    const next = sign(a.last + 1);
    const stops = !whole && !(a.added && /[×*/]/.test(next));
    if (stops && soon) yield a;
    for (const b of part(a.last + 1, 0)) {
      yield* onFrom({ head: `${a.head}${a.choice ? `(${a.end})` : a.end}${next}`, end: b.end, choice: b.choice, signs: a.signs + 1, added: a.added || /[-+−–]/.test(next), last: b.last }, whole);
    }
    if (stops) yield a;
  }
  for (const way of sum(first, 0, true)) yield slot.single && way.signs ? `(${way.head}${way.end})` : way.head + way.end;
}

/** Every way to read `text`, or two of them where there are `more` than three. Null when it reads in one way. */
export function waysToRead(text: string, slots: readonly Slot[]): { ways: string[]; more: boolean } | null {
  // From a slot's first choice on every sign can belong to it or not.
  const unsure = slots.flatMap((slot) => {
    const first = slot.items.findIndex((item) => item.open.length > 0);
    return first >= 0 && first < slot.items.length - 1 ? [{ slot, first, from: slot.items[first]!.open[0]!, to: slot.items.at(-1)!.to }] : [];
  });
  if (unsure.length === 0) return null;
  /** The text with one way in place of each unsure stretch inside it. */
  const cut = (soon: boolean) =>
    function piece(from: number, to: number): string {
      const inside = unsure.filter((u) => u.from >= from && u.to <= to);
      // Of two that begin at one place the outer comes first: `parseSum` opened it first.
      const [next] = inside.sort((a, b) => a.from - b.from);
      if (!next) return text.slice(from, to);
      return text.slice(from, next.from) + waysOf(next.slot, next.first, piece, soon).next().value! + piece(next.to, to);
    };
  if (unsure.length === 1) {
    const { slot, first } = unsure[0]!;
    const ways: string[] = [];
    for (const way of waysOf(slot, first, cut(false), false)) if (ways.push(way) > WAYS_MAX) break;
    if (ways.length <= WAYS_MAX) return { ways, more: false };
  }
  const all = unsure.find((u) => unsure.every((o) => u.from <= o.from && u.to >= o.to)) ?? { from: 0, to: text.length };
  return { ways: [cut(false), cut(true)].map((piece) => piece(all.from, all.to)), more: true };
}
