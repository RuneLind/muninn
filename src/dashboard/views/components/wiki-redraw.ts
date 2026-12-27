/// <reference lib="dom" />
/**
 * Draw markup again over a part that has been in use since it was drawn. The
 * part is compared as it was first drawn with as it is drawn now, and only the
 * difference is put into it. So what was added since, moved, opened, focused or
 * listened to stays, and nobody has to say which parts of the markup may differ.
 */

/** Same kind of element, whatever its text and its other attributes are. */
const kindOf = (n: Node) => (n instanceof Element ? `${n.tagName} ${n.id} ${n.className}` : String(n.nodeType));

/** Which child of `was` each child of `now` is, or -1 for a new one: the longest run of the same kinds. */
function pairs(was: Node[], now: Node[], keyOf: (n: Node) => string): number[] {
  const [a, b] = [was.map(keyOf), now.map(keyOf)];
  const same = a.map((x) => b.map((y) => x === y));
  const best = Array.from({ length: was.length + 1 }, () => new Array<number>(now.length + 1).fill(0));
  for (let i = was.length - 1; i >= 0; i--)
    for (let j = now.length - 1; j >= 0; j--) best[i]![j] = same[i]![j] ? best[i + 1]![j + 1]! + 1 : Math.max(best[i + 1]![j]!, best[i]![j + 1]!);
  const out = now.map(() => -1);
  for (let i = 0, j = 0; i < was.length && j < now.length; ) {
    if (same[i]![j]) out[j++] = i++;
    else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

/** Call when `root` is newly drawn, before anything is done to it. The answer
 *  takes the same markup drawn again and changes `root` where the two differ.
 *  `itemOf` names what an element of a list is about: two about different things are never the same one. */
export function holdDrawn(root: Element, itemOf: (el: Element) => string | null = () => null): (again: ParentNode) => void {
  const keyOf = (n: Node) => `${kindOf(n)} ${n instanceof Element ? (itemOf(n) ?? "") : ""}`;
  const drawn = root.cloneNode(true);
  const live = new Map<Node, Node>();
  const note = (a: Node, b: Node) => {
    live.set(a, b);
    a.childNodes.forEach((c, i) => note(c, b.childNodes[i]!));
  };
  note(drawn, root);

  const merge = (was: Node, now: Node) => {
    const el = live.get(was)!;
    if (was instanceof Element && now instanceof Element) {
      for (const { name, value } of now.attributes) if (was.getAttribute(name) !== value) (el as Element).setAttribute(name, value);
      for (const { name } of was.attributes) if (!now.hasAttribute(name)) (el as Element).removeAttribute(name);
    } else if (now.nodeValue !== null && was.nodeValue !== now.nodeValue) el.nodeValue = now.nodeValue;
    const before = [...was.childNodes], after = [...now.childNodes];
    const of = pairs(before, after, keyOf);
    before.forEach((c, i) => void (of.includes(i) || (live.get(c) as ChildNode).remove()));
    // A new one goes after the one it follows, wherever things were put in between.
    let last: Node | null = null;
    after.forEach((c, j) => {
      const at = of[j]! < 0 ? null : before[of[j]!]!;
      if (at) merge(at, c);
      else el.insertBefore(c, last ? last.nextSibling : el.firstChild);
      const stands = at ? live.get(at)! : c;
      if (stands.parentNode === el) last = stands;
    });
  };
  return (again) => merge(drawn, again);
}
